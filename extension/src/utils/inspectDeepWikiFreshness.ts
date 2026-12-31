import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'

import {
  GIT_CONFIGURATION_IN_OPENED_FOLDER,
  REPOSITORY_GIT_LIMIT_BYTES,
  REPOSITORY_LISTING_TIMEOUT_MS,
  WIKI_FRESHNESS_HASH_CONCURRENCY,
} from '../constants'

import type { WikiIncludedSource } from './answerDeepWikiQuestion'
import { createLoopPause } from './createLoopPause'
import { fullCommitHash } from './fullCommitHash'
import { generatedByAttributes } from './generatedByAttributes'
import { gitExecutablePath } from './gitExecutablePath'
import { hashFileSha256 } from './hashFileSha256'
import { isAddedWikiSource } from './isAddedWikiSource'
import { isWikiSourceCandidate } from './isWikiSourceCandidate'
import { mapWithConcurrencyLimit } from './mapWithConcurrencyLimit'
import { systemErrorCode } from './systemErrorCode'
import { areWikiExclusionsReadable } from './wikiGlob'
import { wikiSourceExtensionsOf } from './wikiSourceExtensionsOf'

const runGit = promisify(execFile)

/** Why a freshness check could not decide: an indexed source it could not compare, a manifest without a usable Git revision or with exclusions that cannot be read ({@link areWikiExclusionsReadable}), or a Git check that did not run to its end. */
export type WikiFreshnessUnknownCause =
  | 'unchecked-source'
  | 'no-revision'
  | 'unread-exclusions'
  | 'git-missing'
  | 'git-timeout'
  | 'git-output-limit'
  | 'git-failed'

export type WikiFreshness = {
  status: 'current' | 'changed' | 'unknown'
  changedPaths: string[]
  addedPaths: string[]
  reason?: string
  /** First indexed source that could not be compared (a manifest entry without a usable path or hash, a path outside the project, a file that cannot be read or is not a regular file); set only for `unknown`. */
  uncheckedPath?: string
  /** What kept the check from deciding, so the caller can name a remedy that fits; set only for `unknown`. */
  unknownCause?: WikiFreshnessUnknownCause
  /** Set on every status when the project has no Git repository: files added since the generation could not be looked for, and `current` covers the indexed sources only. */
  addedFilesUnchecked?: true
}

/** The causes that stop the look for added files, as opposed to an indexed source that could not be compared. */
type AdditionCheckFailure = Exclude<
  WikiFreshnessUnknownCause,
  'unchecked-source'
>

/** What looking for source files added since the generation gave: the uncovered ones, no repository to ask, or the cause that stopped Git. */
type AdditionCheck =
  | { kind: 'checked'; addedPaths: string[] }
  | { kind: 'no-repository' }
  | { kind: 'unverified'; cause: AdditionCheckFailure }

/** The sentence each cause of an undecided check is reported with. */
const UNKNOWN_REASONS: Record<AdditionCheckFailure, string> = {
  'no-revision':
    'Added source files could not be checked against the generated revision.',
  'unread-exclusions':
    'The Wiki leaves files out in a form that Codebook does not read, so added source files could not be checked.',
  'git-missing':
    'Git is not installed, so added source files could not be checked.',
  'git-timeout':
    'Git did not answer in time, so added source files could not be checked.',
  'git-output-limit':
    'Git listed more files than Codebook reads, so added source files could not be checked.',
  'git-failed': 'Git could not list the added source files.',
}

/**
 * Names the failure of a Git command that never ran to its end by the error's code; called by {@link gitFailureCause} first.
 * @param error - What the Git command threw.
 * @returns
 * - `git-missing` when the binary was not found (`ENOENT`)
 * - `git-output-limit` when Git listed more than the output bound
 * - `undefined` for an error without a code and for any other code
 * @example
 * causeOfGitErrorCode({ code: 'ENOENT' }) // => 'git-missing'
 * causeOfGitErrorCode({ code: 128 })      // => undefined
 */
function causeOfGitErrorCode(
  error: object,
):
  | Extract<AdditionCheckFailure, 'git-missing' | 'git-output-limit'>
  | undefined {
  const code = 'code' in error ? error.code : undefined
  if (code === 'ENOENT') return 'git-missing'
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'git-output-limit'
  return undefined
}

/**
 * Says whether Git's own words name a folder that is in no repository; called by {@link causeOfEndedGit}.
 * @param error - What the Git command threw.
 * @returns Whether the error carries Git's error output and that output says "not a git repository".
 * @example
 * saysNotARepository({ stderr: 'fatal: not a git repository (or any of the parent directories): .git' }) // => true
 * saysNotARepository({ stderr: 'fatal: bad object 0f9e8d7c' })                                           // => false
 */
function saysNotARepository(error: object): boolean {
  return (
    'stderr' in error &&
    typeof error.stderr === 'string' &&
    /not a git repository/i.test(error.stderr)
  )
}

/**
 * Names the failure of a Git command whose error code tells nothing; called by {@link gitFailureCause} after {@link causeOfGitErrorCode}.
 * @param error - What the Git command threw.
 * @returns
 * - `git-timeout` when the process was killed at the time bound
 * - `no-repository` when Git says the folder is in no repository
 * - `git-failed` for anything else
 * @example
 * causeOfEndedGit({ killed: true }) // => 'git-timeout'
 * causeOfEndedGit({ code: 128 })    // => 'git-failed'
 */
function causeOfEndedGit(
  error: object,
):
  | Extract<AdditionCheckFailure, 'git-timeout' | 'git-failed'>
  | 'no-repository' {
  if ('killed' in error && error.killed === true) return 'git-timeout'
  if (saysNotARepository(error)) return 'no-repository'
  return 'git-failed'
}

/**
 * Names why a Git command failed: the binary is missing, the time or output bound was hit, the folder is in no repository, or anything else; called by {@link repositoryFailure} and {@link listingFailure}.
 * @param error - What the Git command threw.
 * @returns The cause; `git-failed` for a thrown value that is no object.
 * @example
 * gitFailureCause({ code: 'ENOENT' }) // => 'git-missing'
 * gitFailureCause('boom')             // => 'git-failed'
 */
function gitFailureCause(
  error: unknown,
): AdditionCheckFailure | 'no-repository' {
  if (typeof error !== 'object' || error === null) return 'git-failed'
  return causeOfGitErrorCode(error) ?? causeOfEndedGit(error)
}

/**
 * Turns the failure of the question "is this folder in a repository" into the check's answer; called by {@link findAddedSources} when `git rev-parse` fails.
 * @param error - What the Git command threw.
 * @returns
 * - `no-repository` when Git says so: there is nothing to ask for added files
 * - `unverified` with the cause otherwise
 * @example
 * repositoryFailure({ code: 'ENOENT' }) // => { kind: 'unverified', cause: 'git-missing' }
 */
function repositoryFailure(error: unknown): AdditionCheck {
  const cause = gitFailureCause(error)
  return cause === 'no-repository'
    ? { kind: 'no-repository' }
    : { kind: 'unverified', cause }
}

/**
 * Turns the failure of listing the added files into the check's answer; called by {@link findAddedSources} when a listing command fails or its answer cannot be read.
 * @param error - What was thrown.
 * @returns `unverified` with the cause; the repository answered a moment ago, so "no repository" now is reported as `git-failed`.
 * @example
 * listingFailure({ killed: true }) // => { kind: 'unverified', cause: 'git-timeout' }
 */
function listingFailure(error: unknown): AdditionCheck {
  const cause = gitFailureCause(error)
  // The repository answered a moment ago, so a refusal now is about the revision or the command.
  return {
    kind: 'unverified',
    cause: cause === 'no-repository' ? 'git-failed' : cause,
  }
}

/**
 * Picks, from the paths Git listed, the source files the Wiki neither indexes nor excludes; called by {@link findAddedSources} with the answers of its three listing commands.
 * @param committedListing - Git's NUL-separated answer for the files the index holds and the generated revision does not (committed or staged since).
 * @param deletedListing - Git's NUL-separated answer for the files of the index the working tree no longer holds, which are no added source.
 * @param untrackedListing - Git's NUL-separated answer for the untracked files.
 * @param projectRoot - Canonical opened folder, which the listed paths are relative to.
 * @param includedSources - The sources the Wiki indexes.
 * @param excludedPaths - Manifest exclusions.
 * @param sourceExtensions - The extensions of this Wiki's source ({@link wikiSourceExtensionsOf}).
 * @param outputDirectory - Resolved Wiki output folder, whose own files are no added source; `undefined` when the caller named none.
 * @returns The uncovered paths, each once, sorted.
 * @example
 * await uncoveredAddedPaths('src/new.ts\0src/gone.ts\0', 'src/gone.ts\0', '', '/repo', [], [], wikiSourceExtensionsOf([]), '/repo/.codebook/wiki') // => ['src/new.ts']
 */
async function uncoveredAddedPaths(
  committedListing: string,
  deletedListing: string,
  untrackedListing: string,
  projectRoot: string,
  includedSources: WikiIncludedSource[],
  excludedPaths: string[],
  sourceExtensions: ReadonlySet<string>,
  outputDirectory: string | undefined,
): Promise<string[]> {
  const indexedPaths = new Set(includedSources.map((source) => source.path))
  const outputPath =
    outputDirectory === undefined
      ? ''
      : relative(projectRoot, outputDirectory).split(sep).join('/')
  const deletedPaths = new Set(deletedListing.split('\0'))
  const listedPaths = new Set([
    // A file of the index the working tree no longer holds was added and removed again: no source of the folder.
    ...committedListing.split('\0').filter((path) => !deletedPaths.has(path)),
    ...untrackedListing.split('\0'),
  ])
  const uncoveredPaths: string[] = []
  const letOthersRun = createLoopPause()
  // Many files against many exclusions take a while, on the thread of every extension of the window.
  for (const path of listedPaths) {
    await letOthersRun()
    if (
      path &&
      !indexedPaths.has(path) &&
      isWikiSourceCandidate(path, outputPath, excludedPaths, sourceExtensions)
    )
      uncoveredPaths.push(path)
  }
  return uncoveredPaths.sort()
}

/**
 * Looks for source files added since the generated revision that the Wiki neither indexes nor excludes, inside the opened folder only; called by {@link inspectDeepWikiFreshness} beside the comparison of the indexed sources.
 * @param projectRoot - Canonical opened folder; it may be a subfolder of a Git repository.
 * @param includedSources - The sources the Wiki indexes.
 * @param generatedRevision - Git commit captured during generation.
 * @param excludedPaths - Manifest exclusions.
 * @param outputDirectory - Resolved Wiki output folder.
 * @param indexedKinds - The extensions the manifest says its index was made by.
 * @returns
 * - `checked` with the uncovered added paths, sorted
 * - `no-repository` when the folder is in no Git repository
 * - `unverified` with the cause when Git is missing, did not finish, or the manifest has no full commit hash or exclusions that cannot be read
 * @example
 * await findAddedSources('/repo', [], commit, [], '/repo/.codebook/wiki') // => { kind: 'checked', addedPaths: ['src/new.ts'] }
 */
async function findAddedSources(
  projectRoot: string,
  includedSources: WikiIncludedSource[],
  generatedRevision: string | undefined,
  excludedPaths: string[],
  outputDirectory: string | undefined,
  indexedKinds: readonly string[] | undefined,
): Promise<AdditionCheck> {
  const options = {
    cwd: projectRoot,
    timeout: REPOSITORY_LISTING_TIMEOUT_MS,
    maxBuffer: REPOSITORY_GIT_LIMIT_BYTES,
    // Git's own words decide "no repository", so they must not be translated.
    env: { ...process.env, LC_ALL: 'C' },
  }
  // Git is started by its absolute path from PATH alone, never found in the opened folder; no Git found answers as a Git that cannot start.
  let git: string
  /** Runs one Git command in the opened folder, with the configuration that keeps the repository's own config from starting a program there. */
  const gitInFolder = (gitArguments: string[]) =>
    runGit(
      git,
      [...GIT_CONFIGURATION_IN_OPENED_FOLDER, ...gitArguments],
      options,
    )
  try {
    git = await gitExecutablePath()
    await gitInFolder(['rev-parse', '--show-toplevel'])
  } catch (error) {
    return repositoryFailure(error)
  }
  // An exclusion that nobody can read may cover any added file.
  if (!areWikiExclusionsReadable(excludedPaths))
    return { kind: 'unverified', cause: 'unread-exclusions' }
  const revision = fullCommitHash(generatedRevision)
  if (!revision) return { kind: 'unverified', cause: 'no-revision' }
  try {
    // The commands run in the opened folder and answer paths relative to it, so a subfolder of a monorepo is checked against its own files.
    const [committed, deleted, untracked] = await Promise.all([
      // The index against the revision: no file of the working tree is read, so no filter, external diff or textconv driver of the repository's own config or attributes runs.
      gitInFolder([
        'diff-index',
        '--cached',
        '--name-only',
        '--diff-filter=A',
        // A file moved in from a place the Wiki does not index is a rename to Git, which the filter would drop: without rename detection it is an added file.
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        '--relative',
        '-z',
        revision,
        '--',
      ]),
      // What the working tree no longer holds, by a look at each path alone.
      gitInFolder(['ls-files', '--deleted', '-z']),
      gitInFolder(['ls-files', '--others', '--exclude-standard', '-z']),
    ])
    const sourceExtensions = wikiSourceExtensionsOf(
      includedSources.map((source) => source.path),
      indexedKinds,
    )
    const candidatePaths = await uncoveredAddedPaths(
      committed.stdout,
      deleted.stdout,
      untracked.stdout,
      projectRoot,
      includedSources,
      excludedPaths,
      sourceExtensions,
      outputDirectory,
    )
    const generated = await generatedByAttributes(projectRoot, candidatePaths)
    const isAdded = await mapWithConcurrencyLimit(
      candidatePaths,
      WIKI_FRESHNESS_HASH_CONCURRENCY,
      async (path) =>
        !generated.has(path) &&
        isAddedWikiSource(projectRoot, path, excludedPaths, sourceExtensions),
    )
    const addedPaths = candidatePaths.filter((_path, index) => isAdded[index])
    return { kind: 'checked', addedPaths }
  } catch (error) {
    return listingFailure(error)
  }
}

/**
 * Says whether a manifest entry can be compared at all; called by {@link checkSource} in {@link inspectDeepWikiFreshness} before the file is touched.
 * @param source - One indexed source of the manifest.
 * @returns Whether the entry has a path and a full SHA-256 in hexadecimal digits.
 * @example
 * isComparableSource({ path: 'src/a.ts', sha256: 'not a hash' }) // => false
 */
function isComparableSource(source: WikiIncludedSource): boolean {
  return Boolean(source.path) && /^[a-f0-9]{64}$/i.test(source.sha256)
}

/**
 * Says whether a file's canonical place lies outside the opened folder; called by {@link checkSource} in {@link inspectDeepWikiFreshness} so that a link out of the project is never hashed.
 * @param pathWithinProject - The canonical file relative to the project root.
 * @returns `true` for the root itself, its parent, anything under the parent and a file on another drive (on Windows the relative path to it is absolute); `false` for a path inside the project.
 * @example
 * isOutsideProject('../other/a.ts') // => true
 * isOutsideProject('src/a.ts')      // => false
 */
function isOutsideProject(pathWithinProject: string): boolean {
  return (
    !pathWithinProject ||
    pathWithinProject === '..' ||
    pathWithinProject.startsWith(`..${sep}`) ||
    // On Windows no relative path leads to another drive, so `relative` answers the absolute one.
    isAbsolute(pathWithinProject)
  )
}

/**
 * Names what a file's hash says about an indexed source; called by {@link checkSource} in {@link inspectDeepWikiFreshness} with the hash it has just read.
 * @param fileSha256 - The hash of the file on disk, in lower-case hexadecimal digits.
 * @param recordedSha256 - The hash the manifest records, in either case.
 * @returns `matches` when the file's hash is the recorded one, `changed` when it differs.
 * @example
 * sourceCheckOfHash('0f9e…', '0F9E…') // => 'matches'
 */
function sourceCheckOfHash(
  fileSha256: string,
  recordedSha256: string,
): 'matches' | 'changed' {
  return fileSha256 === recordedSha256.toLowerCase() ? 'matches' : 'changed'
}

/**
 * Names what a failed read says about an indexed source; called by {@link checkSource} in {@link inspectDeepWikiFreshness} with what resolving or hashing the file threw.
 * @param error - What was thrown.
 * @returns `changed` for a file that is gone (the system error `ENOENT`, read by {@link systemErrorCode}), `unchecked` for a file that is there and cannot be read.
 * @example
 * sourceCheckOfFailure(Object.assign(new Error('no such file'), { code: 'ENOENT' }))     // => 'changed'
 * sourceCheckOfFailure(Object.assign(new Error('permission denied'), { code: 'EACCES' })) // => 'unchecked'
 */
function sourceCheckOfFailure(error: unknown): 'changed' | 'unchecked' {
  return systemErrorCode(error) === 'ENOENT' ? 'changed' : 'unchecked'
}

/**
 * Words, for a freshness answer, that added files could not be looked for; called by {@link inspectDeepWikiFreshness} once per check, so every status it answers in a folder without a Git repository carries the note.
 * @param additions - What looking for added source files gave.
 * @returns
 * - No repository to ask: `{ addedFilesUnchecked: true }`
 * - Otherwise: an empty object, so the answer gains no field
 * @example
 * noRepositoryNote({ kind: 'no-repository' })                // => { addedFilesUnchecked: true }
 * noRepositoryNote({ kind: 'checked', addedPaths: [] })      // => {}
 */
function noRepositoryNote(
  additions: AdditionCheck,
): Pick<WikiFreshness, 'addedFilesUnchecked'> {
  return additions.kind === 'no-repository' ? { addedFilesUnchecked: true } : {}
}

/**
 * Checks a Wiki's indexed files and the files added since its generation against the opened project, including dirty source trees.
 *
 * Why: the reader's freshness label and the result of an update both rest on it: "current" must mean that every indexed source matches and that no source file was added that the Wiki neither indexes nor excludes.
 * Trigger: the browser reader calls it for its freshness label, and the extension when an update starts and when a run ends.
 *
 * @param projectRoot - Canonical opened folder; it may be a subfolder of a Git repository.
 * @param includedSources - Source hashes saved during generation.
 * @param generatedRevision - Git commit captured during generation.
 * @param excludedPaths - Manifest exclusions for new source detection.
 * @param options.outputDirectory - Resolved Wiki output folder; files under it, under the backups the publisher keeps beside it and under its candidates are not counted as added source.
 * @param options.indexedKinds - The extensions the manifest says its index was made by ({@link wikiSourceExtensionsOf}), so that a project's first document of an indexed kind counts as added; none for a Wiki of an earlier version.
 * @param options.hashFile - Hashes one indexed source; a test passes its own to observe how many run at once.
 * @returns
 * - `changed`: indexed sources that differ or are gone (`changedPaths`, in the manifest's order) and uncovered added files (`addedPaths`, sorted)
 * - `unknown`: an indexed source could not be compared (`uncheckedPath`, the first in the manifest's order), or the Git check did not finish; `unknownCause` says which and `reason` is its sentence
 * - `current`: everything matches
 * - In a folder without a Git repository every one of these answers carries `addedFilesUnchecked`: added files were not looked for
 *
 * @example
 * ```ts
 * await inspectDeepWikiFreshness('/repo', [{ path: 'src/a.ts', sha256: hash }], commit, [], { outputDirectory: '/repo/docs/wiki' })
 * // => { status: 'current', changedPaths: [], addedPaths: [] }
 * ```
 */
export async function inspectDeepWikiFreshness(
  projectRoot: string,
  includedSources: WikiIncludedSource[],
  generatedRevision: string | undefined,
  excludedPaths: string[],
  options: {
    outputDirectory?: string
    indexedKinds?: readonly string[]
    hashFile?: (filePath: string) => Promise<string>
  } = {},
): Promise<WikiFreshness> {
  const hashFile = options.hashFile ?? hashFileSha256
  /** The hash of each file by its canonical path: names that differ only in case, or links, can lead a manifest's many names to one file. */
  const hashByFile = new Map<string, Promise<string>>()
  /**
   * Compares one indexed source with the file on disk; run for every indexed source by {@link mapWithConcurrencyLimit}.
   * @param source - One indexed source of the manifest.
   * @returns
   * - `matches` or `changed` by the file's hash; a file that is gone is `changed`
   * - `unchecked` for an entry without a usable path or hash, a file outside the project, and a file that cannot be read
   * @example
   * await checkSource({ path: 'src/a.ts', sha256: hash }) // => 'matches'
   */
  const checkSource = async (
    source: WikiIncludedSource,
  ): Promise<'matches' | 'changed' | 'unchecked'> => {
    if (!isComparableSource(source)) return 'unchecked'
    try {
      const canonicalFile = await realpath(join(projectRoot, source.path))
      if (isOutsideProject(relative(projectRoot, canonicalFile)))
        return 'unchecked'
      // A source of any size is compared: the question composer's size limit is no reason to call a large lockfile or image unchecked.
      const hash = hashByFile.get(canonicalFile) ?? hashFile(canonicalFile)
      hashByFile.set(canonicalFile, hash)
      return sourceCheckOfHash(await hash, source.sha256)
    } catch (error) {
      return sourceCheckOfFailure(error)
    }
  }
  const [sourceChecks, additions] = await Promise.all([
    mapWithConcurrencyLimit(
      includedSources,
      WIKI_FRESHNESS_HASH_CONCURRENCY,
      checkSource,
    ),
    findAddedSources(
      projectRoot,
      includedSources,
      generatedRevision,
      excludedPaths,
      options.outputDirectory,
      options.indexedKinds,
    ),
  ])
  // The results are in the manifest's order, whatever order the files were read in.
  const changedPaths = includedSources
    .filter((_, index) => sourceChecks[index] === 'changed')
    .map((source) => source.path)
  const firstUnchecked = includedSources.find(
    (_, index) => sourceChecks[index] === 'unchecked',
  )
  const addedPaths = additions.kind === 'checked' ? additions.addedPaths : []
  // Every answer says when there was no repository to ask: the request of an update is worded by it, whatever the indexed sources gave.
  const repositoryNote = noRepositoryNote(additions)
  if (changedPaths.length || addedPaths.length)
    return { status: 'changed', changedPaths, addedPaths, ...repositoryNote }
  if (firstUnchecked) {
    const uncheckedPath = firstUnchecked.path || '(an entry without a path)'
    return {
      status: 'unknown',
      changedPaths,
      addedPaths,
      reason: `An indexed source could not be checked: ${uncheckedPath}.`,
      uncheckedPath,
      unknownCause: 'unchecked-source',
      ...repositoryNote,
    }
  }
  if (additions.kind === 'unverified')
    return {
      status: 'unknown',
      changedPaths,
      addedPaths,
      reason: UNKNOWN_REASONS[additions.cause],
      unknownCause: additions.cause,
    }
  return { status: 'current', changedPaths, addedPaths, ...repositoryNote }
}
