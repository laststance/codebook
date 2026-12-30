import { execFile } from 'node:child_process'
import { constants, type BigIntStats } from 'node:fs'
import { type FileHandle, lstat, open, realpath } from 'node:fs/promises'
import { devNull } from 'node:os'
import { dirname, join, posix, relative, sep } from 'node:path'
import { promisify } from 'node:util'

import {
  BOOK_MAX_SOURCES,
  BOOK_PREPARE_TIMEOUT_MS,
  BOOK_SOURCE_CONCURRENCY,
  GIT_CONFIGURATION_IN_OPENED_FOLDER,
  GIT_GENERATED_FILES,
  MILLISECONDS_PER_SECOND,
  REPOSITORY_GIT_LIMIT_BYTES,
  REPOSITORY_LISTING_TIMEOUT_MS,
  REPOSITORY_MAX_TRACKED_FILES,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  REPOSITORY_SOURCE_PAGE_SIZE,
} from './constants'
import { StudyError } from './errors'
import type { RepositorySource } from './repositorySchemas'
import { sha256 } from './runtimeSupport/utils/sha256'
import type { BookAnchor } from './sourceSchemas'
import { describeNestedWorkspaceRefusal } from './utils/describeNestedWorkspace'
import { foldersWithVendor } from './utils/foldersWithVendor'
import { generatedMarkLineOf } from './utils/generatedMarkLineOf'
import { gitEnvironmentWithoutInherited } from './utils/gitEnvironmentWithoutInherited'
import { gitExecutablePath } from './utils/gitExecutablePath'
import { sourceExclusion } from './utils/sourceExclusion'
import { unchangedSource } from './utils/unchangedSource'

const executeFile = promisify(execFile)
type AcquisitionControl = { deadlineAt: number; signal?: AbortSignal }
type SourceCatalog = {
  root: string
  rootIdentity: BigIntStats
  gitIdentity: BigIntStats
  indexPath: string
  indexIdentity?: BigIntStats
  /** Git's list of the tracked names, each between two NULs; it is taken apart only for a page of names ({@link judgedNames}). */
  listing: string
  /** The same of those that the repository's Git attributes call generated. */
  generated: string
  /** Names what keeps a tracked file from being a source. */
  exclusionOf: (path: string) => string | undefined
}

/** Tells whether Git tracks a path. One search in the text answers a read; the names of a large repository would take a second to take apart. Called by {@link assertCitablePath} and {@link exclusionOfTracked}. @example isListed('\0a.ts\0', 'a.ts') // => true */
const isListed = (listing: string, path: string): boolean =>
  listing.includes(`\0${path}\0`)

/**
 * Makes the judgement of tracked names: what a path alone tells ({@link sourceExclusion}), the packages Composer installed beside a tracked `composer.json`, and the files Git's attributes call generated.
 * Called by {@link RepositorySourceService.catalog}.
 * @param listing - Git's list of the tracked names.
 * @param generated - The same of those that the attributes call generated.
 * @example exclusionOfTracked('\0composer.json\0vendor/a.php\0', '\0')('vendor/a.php') // => 'generated-or-dependency'
 */
function exclusionOfTracked(
  listing: string,
  generated: string,
): SourceCatalog['exclusionOf'] {
  const generatedPaths = new Set(generated.split('\0'))
  const hasComposer = new Map<string, boolean>()
  const isComposerFolder = (folder: string): boolean => {
    const known =
      hasComposer.get(folder) ??
      isListed(listing, posix.join(folder, 'composer.json'))
    hasComposer.set(folder, known)
    return known
  }
  return (path) =>
    generatedPaths.has(path) || foldersWithVendor(path).some(isComposerFolder)
      ? 'generated-or-dependency'
      : sourceExclusion(path)
}

/**
 * Sorts the tracked names into the sources, in Git's order, and a count of the others by reason.
 * Called by {@link RepositorySourceService.list}.
 * @throws `LIMIT_EXCEEDED` above {@link REPOSITORY_MAX_TRACKED_FILES}.
 * @example judgedNames({ ...catalog, listing: '\0a.ts\0yarn.lock\0' }) // => { paths: ['a.ts'], excluded: { lockfile: 1 }, trackedCount: 2 }
 */
function judgedNames({ listing, exclusionOf }: SourceCatalog): {
  paths: string[]
  excluded: Record<string, number>
  trackedCount: number
} {
  const tracked = listing.split('\0').slice(1, -1)
  if (tracked.length > REPOSITORY_MAX_TRACKED_FILES)
    throw new StudyError(
      'LIMIT_EXCEEDED',
      `Repository contains more than ${REPOSITORY_MAX_TRACKED_FILES} tracked files, more than one source list holds, so no part of it was returned. codebook_source still reads each file by its path: find the path with your own search.`,
    )
  const excluded: Record<string, number> = {}
  const paths: string[] = []
  for (const path of tracked) {
    const reason = exclusionOf(path)
    if (reason !== undefined) excluded[reason] = (excluded[reason] ?? 0) + 1
    // A file in a merge conflict stands in the index up to three times in a row and is one source.
    else if (path !== paths.at(-1)) paths.push(path)
  }
  return { paths, excluded, trackedCount: tracked.length }
}

/**
 * Words a Git command that crossed one of its limits, so nobody looks for a missing Git.
 * Called by {@link RepositorySourceService.catalog} for every Git command.
 * @param error - What the command threw.
 * @param timeoutMs - How long it was given.
 * @returns The refusal; `undefined` for any other failure.
 * @example gitLimitRefusal({ killed: true }, 30_000)?.message // => 'Git did not answer within 30 seconds, …'
 */
function gitLimitRefusal(
  error: unknown,
  timeoutMs: number,
): StudyError | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  if ('code' in error && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
    return new StudyError(
      'LIMIT_EXCEEDED',
      `Repository's tracked file listing is larger than ${REPOSITORY_GIT_LIMIT_BYTES} bytes, more than Codebook holds in memory, so its files cannot be read or cited here. Tell the learner, and explain from your own reading.`,
    )
  // Node marks a program it ended for the time limit as killed; a cancelled one ends with the signal's own error.
  if (!('killed' in error) || error.killed !== true) return undefined
  const seconds = Math.ceil(timeoutMs / MILLISECONDS_PER_SECOND)
  const next =
    'Call the tool once more. If the time passes again, tell the learner that Git is slow in this folder; "git status" in a terminal there shows it.'
  return new StudyError(
    'LIMIT_EXCEEDED',
    `Git did not answer within ${seconds} seconds, for example because the disk is slow or busy, so the repository's files are not known. Nothing was changed. ${next}`,
    undefined,
    next,
  )
}

/** Refuses a path no article may cite: no path of a repository, an excluded kind of file, or one Git does not track here. */
function assertCitablePath(catalog: SourceCatalog, path: string): void {
  const exclusion = catalog.exclusionOf(path)
  if (exclusion === undefined && isListed(catalog.listing, path)) return
  throw new StudyError(
    'SOURCE_UNAVAILABLE',
    exclusion === undefined
      ? `Source is not in this workspace's eligible tracked set: ${path}`
      : `Source path is unavailable: ${exclusion}.`,
  )
}

/** Refuses an opened source that is another file than the one inspected before, or a file above {@link REPOSITORY_SOURCE_LIMIT_BYTES}. */
function assertReadable(
  path: string,
  before: BigIntStats,
  opened: BigIntStats,
): void {
  if (!opened.isFile() || !unchangedSource(before, opened))
    throw new StudyError(
      'SOURCE_CHANGED',
      `Source identity changed before reading: ${path}`,
    )
  if (opened.size > BigInt(REPOSITORY_SOURCE_LIMIT_BYTES))
    throw new StudyError(
      'SOURCE_UNAVAILABLE',
      `Source exceeds ${REPOSITORY_SOURCE_LIMIT_BYTES} bytes: ${path}`,
    )
}

/** Refuses a source that says itself that a tool wrote it ({@link generatedMarkLineOf}). */
function assertWrittenByHand(path: string, text: string): void {
  const markLine = generatedMarkLineOf(text)
  if (markLine !== undefined)
    throw new StudyError(
      'SOURCE_UNAVAILABLE',
      `Source says in line ${markLine} that a tool generated it: ${path}. Cite the file it was generated from, or the code that uses it.`,
    )
}

/** Decodes a source whose text gives back its exact bytes. */
function losslessSourceText(path: string, content: Buffer): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      content,
    )
  } catch {
    throw new StudyError(
      'SOURCE_UNAVAILABLE',
      `Source is not valid UTF-8: ${path}`,
    )
  }
  if (text.includes('\0') || !Buffer.from(text).equals(content))
    throw new StudyError(
      'SOURCE_UNAVAILABLE',
      `Source is not lossless UTF-8 text: ${path}`,
    )
  return text
}

/** Exposes tracked local text to authoring without executing repository code; the extension supplies its trusted root. @example await new RepositorySourceService(root).read('src/main.ts') */
export class RepositorySourceService {
  constructor(
    readonly workspace: string,
    private readonly now = Date.now,
  ) {}

  /** Latest receipt time handed out, so receipts never run backward when the wall clock does. */
  private lastReceiptMs = Number.NEGATIVE_INFINITY

  /**
   * Stamps an acquisition receipt that never precedes an earlier one of this service.
   *
   * Date.now follows the wall clock, which an NTP step or manual change can move backward between a
   * prepared source and its final revalidation; the stored receipt must then still satisfy acquiredAt <= checkedAt.
   * Called by {@link RepositorySourceService.acquire} for every source read.
   *
   * @returns An ISO time not earlier than any receipt time returned before.
   * @example const checkedAt = this.receiptTime()
   */
  private receiptTime(): string {
    // Clamp to the latest stamp: a backward clock step repeats the last time instead of preceding it.
    this.lastReceiptMs = Math.max(this.lastReceiptMs, this.now())
    return new Date(this.lastReceiptMs).toISOString()
  }

  /** Lists a stable bounded path snapshot for MCP discovery; changed pagination requires explicit rediscovery. @example await sources.list() */
  async list(cursor?: string) {
    const catalog = await this.catalog(),
      names = judgedNames(catalog),
      // The names themselves would be copied twice more to be hashed as JSON.
      catalogHash = sha256(
        JSON.stringify([
          catalog.root,
          sha256(catalog.listing),
          sha256(catalog.generated),
        ]),
      )
    const [expectedHash, offsetText] = cursor?.split(':') ?? []
    const offset = offsetText === undefined ? 0 : Number(offsetText)
    if (
      cursor !== undefined &&
      (!/^[a-f0-9]{64}:(0|[1-9]\d*)$/.test(cursor) ||
        expectedHash !== catalogHash ||
        !Number.isSafeInteger(offset) ||
        offset >= names.paths.length ||
        offset % REPOSITORY_SOURCE_PAGE_SIZE !== 0)
    )
      throw new StudyError(
        'STALE_SOURCE_CATALOG',
        'Source catalog cursor is invalid or names a changed tracked path set.',
      )
    const files = names.paths.slice(
      offset,
      offset + REPOSITORY_SOURCE_PAGE_SIZE,
    )
    return {
      catalogHash,
      files,
      excluded: names.excluded,
      trackedCount: names.trackedCount,
      eligibleCount: names.paths.length,
      nextCursor:
        offset + files.length < names.paths.length
          ? `${catalogHash}:${offset + files.length}`
          : undefined,
      qualification:
        'Tracked eligible names only. Each read separately verifies regular-file ownership, size, UTF-8 text without a mark that a tool generated it, and current bytes.',
      limits: {
        pageSize: REPOSITORY_SOURCE_PAGE_SIZE,
        trackedFiles: REPOSITORY_MAX_TRACKED_FILES,
        sourceBytes: REPOSITORY_SOURCE_LIMIT_BYTES,
      },
    }
  }

  /** Acquires one exact current source for agent reading/publication, checking tracking and file identity before returning bytes. @example await sources.read('src/main.ts', previousHash) */
  async read(path: string, expectedHash?: string): Promise<RepositorySource> {
    const catalog = await this.catalog(),
      acquired = await this.acquire(catalog, path, expectedHash)
    await this.verifyCatalog(catalog)
    return acquired.source
  }

  /** Reports current citation availability without replacing retained bytes; reader refreshes acquire one bounded catalog. @example await sources.inspect(revision.sources) */
  async inspect(sources: readonly Pick<RepositorySource, 'path' | 'hash'>[]) {
    if (sources.length > BOOK_MAX_SOURCES)
      throw new StudyError(
        'LIMIT_EXCEEDED',
        'Too many source statuses requested.',
      )
    const control = { deadlineAt: this.now() + BOOK_PREPARE_TIMEOUT_MS }
    let catalog: SourceCatalog
    try {
      catalog = await this.catalog(control)
    } catch (error) {
      return sources.map((source) => ({
        path: source.path,
        hash: source.hash,
        status: 'unavailable' as const,
        currentHash: undefined,
        reason: String(error),
      }))
    }
    const states: {
      path: string
      hash: string
      status: 'current' | 'changed' | 'unavailable'
      currentHash?: string
      reason?: string
    }[] = []
    // A failed citation stays unverified without hiding the other retained sources.
    for (
      let offset = 0;
      offset < sources.length;
      offset += BOOK_SOURCE_CONCURRENCY
    ) {
      const batch = await Promise.all(
        sources
          .slice(offset, offset + BOOK_SOURCE_CONCURRENCY)
          .map(async (source) => {
            try {
              const current = await this.acquire(
                catalog,
                source.path,
                undefined,
                control,
              )
              return {
                path: source.path,
                hash: source.hash,
                status:
                  current.source.hash === source.hash
                    ? ('current' as const)
                    : ('changed' as const),
                currentHash: current.source.hash,
              }
            } catch (error) {
              return {
                path: source.path,
                hash: source.hash,
                status: 'unavailable' as const,
                reason: String(error),
              }
            }
          }),
      )
      states.push(...batch)
    }
    try {
      await this.verifyCatalog(catalog)
    } catch (error) {
      return sources.map((source) => ({
        path: source.path,
        hash: source.hash,
        status: 'unavailable' as const,
        currentHash: undefined,
        reason: String(error),
      }))
    }
    return states
  }

  /** Prepares deduplicated citations outside the writer queue for {@link RepositoryBookStore}; final revalidation never invokes Git. @example const prepared = await sources.prepare(node.anchors) */
  async prepare(
    anchors: readonly Pick<BookAnchor, 'path' | 'hash'>[],
    options: Partial<AcquisitionControl> = {},
  ) {
    const ownDeadlineAt = this.now() + BOOK_PREPARE_TIMEOUT_MS
    const control: AcquisitionControl = {
      // Read at each check: the end of a run moves while its development server works.
      get deadlineAt(): number {
        return options.deadlineAt ?? ownDeadlineAt
      },
      signal: options.signal,
    }
    this.assertActive(control)
    const unique = new Map<string, string>()
    // One path cannot describe different current bytes in the same publication.
    for (const anchor of anchors) {
      const previous = unique.get(anchor.path)
      if (previous !== undefined && previous !== anchor.hash)
        throw new StudyError(
          'SOURCE_CHANGED',
          `Conflicting citation hashes for ${anchor.path}.`,
        )
      unique.set(anchor.path, anchor.hash)
    }
    if (unique.size > BOOK_MAX_SOURCES)
      throw new StudyError(
        'LIMIT_EXCEEDED',
        `A book revision may cite at most ${BOOK_MAX_SOURCES} distinct sources.`,
      )
    const catalog = await this.catalog(control),
      requests = [...unique].map(([path, hash]) => ({ path, hash }))
    const acquired = await this.acquireBatch(catalog, requests, control)
    await this.verifyCatalog(catalog)
    this.assertActive(control)
    return {
      sources: acquired.map((value) => value.source),
      checks: acquired.map((value) => ({
        path: value.source.path,
        hash: value.source.hash,
        acquiredAt: value.checkedAt,
        checkedAt: value.checkedAt,
      })),
      verifyIdentities: async (): Promise<void> => {
        this.assertActive(control)
        await this.verifyCatalog(catalog)
        // Catch edits during checkpoint validation without repeating Git enumeration or source allocation.
        for (const value of acquired)
          if (
            !unchangedSource(
              value.identity,
              await this.verifyPath(catalog.root, value.source.path),
            )
          )
            throw new StudyError(
              'SOURCE_CHANGED',
              `Prepared source changed before commit: ${value.source.path}`,
            )
        this.assertActive(control)
      },
      revalidate: async () => {
        this.assertActive(control)
        await this.verifyCatalog(catalog)
        const checked = await this.acquireBatch(catalog, requests, control)
        // Even an identical-byte replacement changes the prepared file ownership.
        for (const [index, value] of checked.entries())
          if (!unchangedSource(acquired[index]!.identity, value.identity))
            throw new StudyError(
              'SOURCE_CHANGED',
              `Prepared source identity changed: ${value.source.path}`,
            )
        await this.verifyCatalog(catalog)
        this.assertActive(control)
        return checked.map((value, index) => ({
          path: value.source.path,
          hash: value.source.hash,
          acquiredAt: acquired[index]!.checkedAt,
          checkedAt: value.checkedAt,
        }))
      },
    }
  }

  /** Bounds descriptor work per publication and drains every accepted read before rejection. @example await this.acquireBatch(catalog, requests, control) */
  private async acquireBatch(
    catalog: SourceCatalog,
    requests: { path: string; hash: string }[],
    control: AcquisitionControl,
  ) {
    const acquired: Awaited<ReturnType<RepositorySourceService['acquire']>>[] =
      []
    // Sequential batches keep at most four reads active without leaving failed siblings unowned.
    for (
      let offset = 0;
      offset < requests.length;
      offset += BOOK_SOURCE_CONCURRENCY
    ) {
      this.assertActive(control)
      const results = await Promise.allSettled(
        requests
          .slice(offset, offset + BOOK_SOURCE_CONCURRENCY)
          .map((request) =>
            this.acquire(catalog, request.path, request.hash, control),
          ),
      )
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason
        acquired.push(result.value)
      }
    }
    return acquired
  }

  /** Reads unchanged exact bytes against an already acquired catalog; used by single reads and bounded publication batches. @example await this.acquire(catalog, 'src/main.ts', hash) */
  private async acquire(
    catalog: SourceCatalog,
    path: string,
    expectedHash?: string,
    control?: AcquisitionControl,
  ) {
    this.assertActive(control)
    assertCitablePath(catalog, path)
    const fullPath = join(catalog.root, path)
    try {
      const before = await this.verifyPath(catalog.root, path)
      // No-follow/nonblocking avoids symlink or FIFO replacement between inspection and open.
      const handle = await open(
        fullPath,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      )
      try {
        const opened = await handle.stat({ bigint: true })
        assertReadable(path, before, opened)
        const content = await this.readBytes(
          handle,
          Number(opened.size),
          control,
        )
        const after = await handle.stat({ bigint: true }),
          final = await this.verifyPath(catalog.root, path)
        if (
          content.length !== Number(opened.size) ||
          !unchangedSource(opened, after) ||
          !unchangedSource(after, final)
        )
          throw new StudyError(
            'SOURCE_CHANGED',
            `Source changed while reading: ${path}`,
          )
        const text = losslessSourceText(path, content)
        assertWrittenByHand(path, text)
        const hash = sha256(content)
        if (expectedHash !== undefined && expectedHash !== hash)
          throw new StudyError(
            'SOURCE_CHANGED',
            `Source hash changed for ${path}; expected ${expectedHash}, current ${hash}.`,
            'Read codebook_source again before publishing a revised citation. Retained cited source remains available.',
          )
        this.assertActive(control)
        return {
          source: {
            path,
            hash,
            text,
            lineCount: text.split(/\r\n|\r|\n/).length,
          },
          identity: after,
          checkedAt: this.receiptTime(),
        }
      } finally {
        await handle.close()
      }
    } catch (error) {
      if (error instanceof StudyError) throw error
      throw new StudyError(
        'SOURCE_UNAVAILABLE',
        `Cannot acquire regular tracked source: ${path}`,
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  /**
   * Reads an open source from its start.
   * @param handle - The open file.
   * @param size - Its size when it was opened.
   * @param control - Ends the read when the acquisition is over.
   * @returns The bytes; one more than `size` for a file that grew meanwhile.
   */
  private async readBytes(
    handle: FileHandle,
    size: number,
    control?: AcquisitionControl,
  ): Promise<Buffer> {
    const bytes = Buffer.alloc(size + 1)
    let offset = 0
    // Partial descriptor reads are legal; one extra byte detects growth without unbounded allocation.
    while (offset < bytes.length) {
      this.assertActive(control)
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      )
      if (bytesRead === 0) break
      offset += bytesRead
    }
    return bytes.subarray(0, offset)
  }

  /** Reads only Git index names with fixed arguments and isolated Git overrides; invoked once per explicit list/acquisition. @example await this.catalog() */
  private async catalog(control?: AcquisitionControl): Promise<SourceCatalog> {
    this.assertActive(control)
    const environment = gitEnvironmentWithoutInherited()
    try {
      const root = await realpath(this.workspace),
        rootIdentity = await lstat(root, { bigint: true })
      // Git is started by its absolute path from PATH alone, never found in the opened folder that is its working folder; no Git found fails as a Git that cannot start.
      const gitProgram = await gitExecutablePath()
      const options = {
        cwd: root,
        maxBuffer: REPOSITORY_GIT_LIMIT_BYTES,
        env: {
          ...environment,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: devNull,
        },
        encoding: 'utf8' as const,
        signal: control?.signal,
      }
      const git = (arguments_: string[]) => {
        this.assertActive(control)
        const timeout = Math.min(
          REPOSITORY_LISTING_TIMEOUT_MS,
          control
            ? Math.max(1, control.deadlineAt - this.now())
            : REPOSITORY_LISTING_TIMEOUT_MS,
        )
        return executeFile(
          gitProgram,
          [...GIT_CONFIGURATION_IN_OPENED_FOLDER, ...arguments_],
          { ...options, timeout },
        ).catch((error: unknown) => {
          throw gitLimitRefusal(error, timeout) ?? error
        })
      }
      const top = await git(['rev-parse', '--show-toplevel'])
      const gitRoot = await realpath(top.stdout.replace(/\n$/, ''))
      // Adapter-aware refusal naming the Git root's folder and the exact packageRoot (DX-13).
      if (gitRoot !== root) throw describeNestedWorkspaceRefusal(gitRoot, root)
      this.assertActive(control)
      const index = await git([
        'rev-parse',
        '--path-format=absolute',
        '--git-path',
        'index',
      ])
      const indexPath = index.stdout.replace(/\n$/, ''),
        gitIdentity = await lstat(join(root, '.git'), { bigint: true }),
        indexIdentity = await this.indexIdentity(indexPath)
      if (!gitIdentity.isDirectory() && !gitIdentity.isFile())
        throw new StudyError(
          'PREREQUISITE_MISSING',
          'Git metadata must be a regular directory or worktree pointer.',
        )
      this.assertActive(control)
      const [listing, generated] = await Promise.all(
        [[], GIT_GENERATED_FILES].map(
          async (pathspecs) =>
            `\0${(await git(['ls-files', '--cached', '-z', '--', ...pathspecs])).stdout}`,
        ),
      )
      const catalog = {
        root,
        rootIdentity,
        gitIdentity,
        indexPath,
        indexIdentity,
        listing: listing!,
        generated: generated!,
        exclusionOf: exclusionOfTracked(listing!, generated!),
      }
      await this.verifyCatalog(catalog)
      this.assertActive(control)
      return catalog
    } catch (error) {
      if (error instanceof StudyError) throw error
      // A cancelled command says nothing about Git.
      this.assertActive(control)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'Repository source discovery requires Git, a working-tree root and a bounded readable index.',
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  /** Verifies prepared root/index ownership without a Git subprocess while the publication lock is held. @example await this.verifyCatalog(catalog) */
  private async verifyCatalog(catalog: SourceCatalog): Promise<void> {
    try {
      const root = await realpath(this.workspace),
        identity = await lstat(root, { bigint: true }),
        gitIdentity = await lstat(join(root, '.git'), { bigint: true }),
        indexIdentity = await this.indexIdentity(catalog.indexPath)
      const sameRoot =
        root === catalog.root &&
        identity.dev === catalog.rootIdentity.dev &&
        identity.ino === catalog.rootIdentity.ino
      const sameGit =
        gitIdentity.dev === catalog.gitIdentity.dev &&
        gitIdentity.ino === catalog.gitIdentity.ino &&
        (gitIdentity.isDirectory() ||
          unchangedSource(gitIdentity, catalog.gitIdentity))
      const sameIndex =
        indexIdentity && catalog.indexIdentity
          ? unchangedSource(indexIdentity, catalog.indexIdentity)
          : indexIdentity === catalog.indexIdentity
      if (!sameRoot || !sameGit || !sameIndex)
        throw new Error('Workspace root or tracked index changed.')
    } catch (error) {
      throw new StudyError(
        'SOURCE_CHANGED',
        'Repository identity or tracked set changed during source acquisition.',
        String(error),
      )
    }
  }

  /**
   * Distinguishes an empty new Git index from replaced metadata for acquisition guards; called by {@link catalog} for the path Git names as its index, and by {@link verifyCatalog} for the same path later.
   * @param path - The index's path as `git rev-parse --git-path index` answers it. Git resolves a link at the index's own path before it answers, so a link to a regular file arrives here as that file.
   * @returns The status of the regular file at the path, or undefined when nothing is there (a new repository has no index yet).
   * @throws `PREREQUISITE_MISSING` for a path that holds no regular file (a folder, a link that leads to one, a pipe): no source tool can answer until a regular index stands there, so the refusal carries the code whose recovery says to fix the named prerequisite, as the check of `.git` in {@link catalog} does. `SOURCE_UNAVAILABLE` would send the agent to `codebook_sources`, which answers the same refusal.
   * @example await this.indexIdentity(indexPath)
   */
  private async indexIdentity(path: string): Promise<BigIntStats | undefined> {
    const identity = await lstat(path, { bigint: true }).catch((error) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (identity && !identity.isFile())
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'Git index must be a regular file.',
      )
    return identity
  }

  /** Rejects expired/cancelled preparation before more reads or a later publication can start. @example this.assertActive(control) */
  private assertActive(control?: AcquisitionControl): void {
    if (
      control &&
      (control.signal?.aborted || this.now() >= control.deadlineAt)
    )
      throw new StudyError(
        'BOOK_UNAVAILABLE',
        'Source preparation expired or was cancelled; no publication was started.',
      )
  }

  /** Rejects linked ancestors and escaped/replaced paths before/after descriptor reads. @example await this.verifyPath(root, 'src/main.ts') */
  private async verifyPath(root: string, path: string): Promise<BigIntStats> {
    let current = root
    for (const component of path.split('/')) {
      current = join(current, component)
      if ((await lstat(current)).isSymbolicLink())
        throw new StudyError(
          'SOURCE_UNAVAILABLE',
          `Symbolic source paths are excluded: ${path}`,
        )
    }
    const canonical = await realpath(current),
      contained = relative(root, canonical)
    if (
      contained === '..' ||
      contained.startsWith(`..${sep}`) ||
      dirname(canonical) === canonical ||
      canonical !== current
    )
      throw new StudyError(
        'SOURCE_UNAVAILABLE',
        `Source escaped its canonical workspace path: ${path}`,
      )
    const stat = await lstat(current, { bigint: true })
    if (!stat.isFile())
      throw new StudyError(
        'SOURCE_UNAVAILABLE',
        `Source is not a regular file: ${path}`,
      )
    return stat
  }
}
