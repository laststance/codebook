import { realpath } from 'node:fs/promises'
import { join, posix } from 'node:path'

import {
  NEXT_PACKAGE_DISCOVERY_APP_LIMIT,
  NEXT_PACKAGE_DISCOVERY_CONCURRENCY,
  NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
  NEXT_PACKAGE_DISCOVERY_MANIFEST_BYTES,
  NEXT_PACKAGE_DISCOVERY_MANIFEST_LIMIT,
  NEXT_PACKAGE_SUGGESTION_LIMIT,
  NEXT_PACKAGE_SUGGESTION_TIMEOUT_MS,
  REPOSITORY_GIT_TIMEOUT_MS,
} from '../constants'

import { listRepositoryFiles } from './listRepositoryFiles'
import { manifestDeclaresExpo } from './manifestDeclaresPackage'
import { manifestNamesNext } from './nextManifest'
import { manifestDeclaresReactScripts } from './reactScriptsManifest'
import { readRepositoryBuildText } from './readRepositoryBuildText'
import { sanitizeDeclaredPath, type PackageAppKind } from './resolveNextPackage'
import { isViteAppManifest } from './viteAppManifest'

/** Why a discovered list is incomplete, as `codebook_status` reports it in `packagesTruncatedReason`. */
export type NextPackageTruncationReason =
  'limit' | 'manifest-cap' | 'deadline' | 'skipped-path' | 'git-failed'

/** An app the scan found (Next or Vite): its repository-relative folder, the exact value to declare as `packageRoot`. */
type ScannedNextApp = { packageRoot: string }

/** Turns a found app into an item; it gets the signal that ends when the deadline passes, and a throw skips the app. */
type ScanVisit<Item> = (
  app: ScannedNextApp,
  signal: AbortSignal,
) => Promise<Item>

/** What {@link scanNextPackages} returns: what `visit` produced for each listed app, shallow-first then by path, and why the list is incomplete when it is. */
export type NextPackageScan<Item> = {
  items: Item[]
  truncation?: NextPackageTruncationReason
}

/** The kinds of app one pass of {@link scanPackages} classifies each tracked manifest as. */
type ScanKind = PackageAppKind

/** Every kind {@link scanPackages} can classify. */
const SCAN_KINDS: readonly ScanKind[] = [
  'next',
  'vite',
  'reactScripts',
  'expoWeb',
]

/** The bounds {@link scanNextPackages} applies; each defaults to the constant of the same meaning. */
type NextPackageScanLimits = {
  apps: number
  manifests: number
  concurrency: number
  /** The output cap of `git ls-files`, in bytes. */
  gitBytes: number
}

/** The options of {@link scanNextPackages}; the clock and limits are injectable for tests. */
export type ScanNextPackagesOptions = {
  /** The clock the deadline is judged by; defaults to `Date.now`. */
  now?: () => number
  /** The one deadline covering Git, the manifest reads and every `visit`; defaults to {@link REPOSITORY_GIT_TIMEOUT_MS}. */
  timeoutMs?: number
  /** Ends the scan when the caller gives up. */
  signal?: AbortSignal
  limits?: Partial<NextPackageScanLimits>
}

/** Strongest first: when several reasons apply, the one the chat can act on most is reported. */
const REASON_STRENGTH: readonly NextPackageTruncationReason[] = [
  'git-failed',
  'deadline',
  'limit',
  'manifest-cap',
  'skipped-path',
]

/**
 * Keeps the strongest of two truncation reasons.
 * @param current - The reason held so far, if any.
 * @param next - A reason that just applied.
 * @returns The one that comes first in {@link REASON_STRENGTH}.
 * @example strongerReason('skipped-path', 'deadline') // => 'deadline'
 */
function strongerReason(
  current: NextPackageTruncationReason | undefined,
  next: NextPackageTruncationReason,
): NextPackageTruncationReason {
  if (current === undefined) return next
  return REASON_STRENGTH.indexOf(next) < REASON_STRENGTH.indexOf(current)
    ? next
    : current
}

/** Says whether a failed read means the file is simply not there (a tracked file deleted from the working tree). */
function isMissingFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  )
}

/**
 * Reads one manifest safely and says which kinds of app it is, in the one pass every kind shares.
 * @param root - The repository's real path.
 * @param folder - The repository-relative folder of the manifest.
 * @param kinds - The kinds the caller lists; a kind not asked for costs no check.
 * @param signal - Ends the read.
 * @returns
 * - `apps` with the kinds the manifest is: `next` when it names `next`, `vite` when it is a Vite app ({@link isViteAppManifest}); a manifest of no asked kind reads as `none`
 * - `none` when it is no app of an asked kind, is not JSON, or is gone from the working tree
 * - `skipped` when it could not be read safely: a link, a FIFO or other non-regular file, over the byte cap, or unreadable
 * @example await readManifestKinds('/repo', 'apps/web', ['next', 'vite'], signal) // => { kind: 'apps', kinds: ['next'] }
 */
async function readManifestKinds(
  root: string,
  folder: string,
  kinds: readonly ScanKind[],
  signal: AbortSignal,
): Promise<
  { kind: 'apps'; kinds: ScanKind[] } | { kind: 'none' } | { kind: 'skipped' }
> {
  let text: string
  try {
    text = await readRepositoryBuildText(
      root,
      `${folder}/package.json`,
      NEXT_PACKAGE_DISCOVERY_MANIFEST_BYTES,
      signal,
    )
  } catch (error) {
    return isMissingFile(error) ? { kind: 'none' } : { kind: 'skipped' }
  }
  let manifest: unknown
  try {
    manifest = JSON.parse(text)
  } catch {
    return { kind: 'none' }
  }
  const found: ScanKind[] = []
  if (kinds.includes('next') && manifestNamesNext(manifest)) found.push('next')
  if (
    kinds.includes('vite') &&
    (await isViteAppManifest(manifest, join(root, folder)))
  )
    found.push('vite')
  // A react-scripts app is any manifest that declares `react-scripts`; its start script and install are judged by the visitor, so a refused script is still listed.
  if (kinds.includes('reactScripts') && manifestDeclaresReactScripts(manifest))
    found.push('reactScripts')
  // An Expo app is any manifest that declares `expo`; its SDK, config and web script are judged by the visitor, so a refused app is still listed.
  if (kinds.includes('expoWeb') && manifestDeclaresExpo(manifest))
    found.push('expoWeb')
  return found.length > 0 ? { kind: 'apps', kinds: found } : { kind: 'none' }
}

/** What one folder of a chunk became: the item of each kind it is an app of, a folder that is none, or one that could not be read safely. `failed` marks a `visit` that threw (that app is skipped, the others stay). */
type ChunkResult<NextItem, ViteItem, ReactScriptsItem, ExpoWebItem> =
  | {
      kind: 'apps'
      next?: { item: NextItem }
      vite?: { item: ViteItem }
      reactScripts?: { item: ReactScriptsItem }
      expoWeb?: { item: ExpoWebItem }
      failed: boolean
    }
  | { kind: 'none' }
  | { kind: 'skipped' }

/**
 * Runs one kind's visitor for one app, keeping a throw to that kind.
 * Called by {@link visitChunk} once per kind.
 * @param visit - The kind's visitor; absent when the kind is not asked for.
 * @param isApp - Whether the manifest is an app of this kind.
 * @param app - The found app.
 * @param signal - Ends the visit.
 * @returns `{ item }` for a finished visit, `{ failed: true }` for one that threw, `undefined` when nothing was visited.
 * @example await visitKind(async (app) => app.packageRoot, true, { packageRoot: 'a' }, signal) // => { item: 'a' }
 */
async function visitKind<Item>(
  visit: ScanVisit<Item> | undefined,
  isApp: boolean,
  app: ScannedNextApp,
  signal: AbortSignal,
): Promise<{ item: Item } | { failed: true } | undefined> {
  if (!visit || !isApp) return undefined
  try {
    return { item: await visit(app, signal) }
  } catch {
    // A visit that throws skips its own app only; the other kinds' items are kept.
    return { failed: true }
  }
}

/** One kind's visit outcome, as {@link visitKind} answers it. */
type KindVisit<Item> = { item: Item } | { failed: true } | undefined

/**
 * Keeps a finished visit and drops a failed or absent one.
 * Called by {@link appChunkResult} for each kind.
 * @param visit - The kind's visit outcome.
 * @returns The `{ item }` of a finished visit, else `undefined`.
 * @example finishedVisit({ item: 'a' }) // => { item: 'a' }
 */
function finishedVisit<Item>(
  visit: KindVisit<Item>,
): { item: Item } | undefined {
  return visit !== undefined && 'item' in visit ? visit : undefined
}

/**
 * Builds one app's chunk result from its four kinds' visits.
 *
 * Why it exists: keeps {@link visitChunk}'s per-folder callback small enough to measure. Called by that callback once per app folder.
 * @param next - The Next visit.
 * @param vite - The Vite visit.
 * @param reactScripts - The react-scripts visit.
 * @param expoWeb - The Expo web visit.
 * @returns An `apps` result with one item per finished visit, `failed` when any visit threw.
 * @example appChunkResult({ item: 'a' }, undefined, undefined, { failed: true }) // => { kind: 'apps', failed: true, next: { item: 'a' } }
 */
function appChunkResult<NextItem, ViteItem, ReactScriptsItem, ExpoWebItem>(
  next: KindVisit<NextItem>,
  vite: KindVisit<ViteItem>,
  reactScripts: KindVisit<ReactScriptsItem>,
  expoWeb: KindVisit<ExpoWebItem>,
): ChunkResult<NextItem, ViteItem, ReactScriptsItem, ExpoWebItem> {
  const nextItem = finishedVisit(next)
  const viteItem = finishedVisit(vite)
  const reactScriptsItem = finishedVisit(reactScripts)
  const expoWebItem = finishedVisit(expoWeb)
  return {
    kind: 'apps',
    failed: [next, vite, reactScripts, expoWeb].some(
      (visited) => visited !== undefined && 'failed' in visited,
    ),
    ...(nextItem ? { next: nextItem } : {}),
    ...(viteItem ? { vite: viteItem } : {}),
    ...(reactScriptsItem ? { reactScripts: reactScriptsItem } : {}),
    ...(expoWebItem ? { expoWeb: expoWebItem } : {}),
  }
}

/**
 * Reads and visits one chunk of manifest folders at once.
 * @param root - The repository's real path.
 * @param chunk - The folders of this chunk.
 * @param visitors - Turns an app of each asked kind into an item; a throw skips that app.
 * @param signal - Ends the reads.
 * @returns One result per folder, in order.
 * @example await visitChunk('/repo', ['apps/web'], { next: async (app) => app.packageRoot }, signal) // => [{ kind: 'apps', next: { item: 'apps/web' }, failed: false }]
 */
async function visitChunk<NextItem, ViteItem, ReactScriptsItem, ExpoWebItem>(
  root: string,
  chunk: readonly string[],
  visitors: ScanVisitors<NextItem, ViteItem, ReactScriptsItem, ExpoWebItem>,
  signal: AbortSignal,
): Promise<ChunkResult<NextItem, ViteItem, ReactScriptsItem, ExpoWebItem>[]> {
  const asked = SCAN_KINDS.filter((kind) => visitors[kind] !== undefined)
  return Promise.all(
    chunk.map(
      async (
        folder,
      ): Promise<
        ChunkResult<NextItem, ViteItem, ReactScriptsItem, ExpoWebItem>
      > => {
        const read = await readManifestKinds(root, folder, asked, signal)
        if (read.kind !== 'apps') return read
        const app = { packageRoot: folder }
        const [next, vite, reactScripts, expoWeb] = await Promise.all([
          visitKind(visitors.next, read.kinds.includes('next'), app, signal),
          visitKind(visitors.vite, read.kinds.includes('vite'), app, signal),
          visitKind(
            visitors.reactScripts,
            read.kinds.includes('reactScripts'),
            app,
            signal,
          ),
          visitKind(
            visitors.expoWeb,
            read.kinds.includes('expoWeb'),
            app,
            signal,
          ),
        ])
        return appChunkResult(next, vite, reactScripts, expoWeb)
      },
    ),
  )
}

/**
 * Drops the visitor of every kind that reached its app limit.
 *
 * Why it exists: an app of a full kind is discarded, so reading its readiness is wasted work. Called by {@link scanPackages} before each chunk.
 *
 * @param visitors - The visitors the scan was asked for.
 * @param limitReached - Which kinds already hold their maximum of apps.
 * @returns The visitors of the kinds that can still take an app.
 * @example visitorsOfOpenKinds({ next: nextVisit, vite: viteVisit }, { next: false, vite: true, reactScripts: false }) // => { next: nextVisit }
 */
function visitorsOfOpenKinds<NextItem, ViteItem, ReactScriptsItem, ExpoWebItem>(
  visitors: ScanVisitors<NextItem, ViteItem, ReactScriptsItem, ExpoWebItem>,
  limitReached: Record<ScanKind, boolean>,
): ScanVisitors<NextItem, ViteItem, ReactScriptsItem, ExpoWebItem> {
  return {
    ...(limitReached.next ? {} : { next: visitors.next }),
    ...(limitReached.vite ? {} : { vite: visitors.vite }),
    ...(limitReached.reactScripts
      ? {}
      : { reactScripts: visitors.reactScripts }),
    ...(limitReached.expoWeb ? {} : { expoWeb: visitors.expoWeb }),
  }
}

/** The `visit` of each kind of app one pass of {@link scanPackages} lists; a kind without a visitor is not classified. */
type ScanVisitors<
  NextItem,
  ViteItem,
  ReactScriptsItem = never,
  ExpoWebItem = never,
> = {
  next?: ScanVisit<NextItem>
  vite?: ScanVisit<ViteItem>
  reactScripts?: ScanVisit<ReactScriptsItem>
  expoWeb?: ScanVisit<ExpoWebItem>
}

/**
 * Finds the Next apps below the repository root from tracked `package.json` files only, within one deadline, and hands each to `visit`.
 *
 * Why it exists: the Next-only view of {@link scanPackages}, for the refusal suggestions and the Next discovery. Called by {@link discoverNextPackages} and {@link suggestNextPackageRoots}.
 *
 * @param repositoryRoot - The opened repository's root (the Git top level).
 * @param visit - Turns a found app into an item; it gets the signal that ends when the deadline passes.
 * @param options - Clock, deadline, cancellation and limits.
 * @returns The finished items in folder order, and a `truncation` reason when the list is incomplete (see {@link scanPackages}).
 * @example
 * await scanNextPackages('/repo', async (app) => app.packageRoot) // => { items: ['apps/shop'] }
 */
export async function scanNextPackages<Item>(
  repositoryRoot: string,
  visit: ScanVisit<Item>,
  options: ScanNextPackagesOptions = {},
): Promise<NextPackageScan<Item>> {
  return (await scanPackages(repositoryRoot, { next: visit }, options)).next
}

/**
 * Finds the Vite apps below the repository root, the Vite-only view of {@link scanPackages}.
 * Called by {@link suggestVitePackageRoots} for the refusals of a Vite `packageRoot`.
 * @param repositoryRoot - The opened repository's root.
 * @param visit - Turns a found Vite app into an item.
 * @param options - Clock, deadline, cancellation and limits.
 * @returns The finished items and the truncation reason, as {@link scanNextPackages}.
 * @example await scanVitePackages('/repo', async (app) => app.packageRoot) // => { items: ['apps/admin'] }
 */
export async function scanVitePackages<Item>(
  repositoryRoot: string,
  visit: ScanVisit<Item>,
  options: ScanNextPackagesOptions = {},
): Promise<NextPackageScan<Item>> {
  return (await scanPackages(repositoryRoot, { vite: visit }, options)).vite
}

/**
 * Finds the apps below the repository root in one pass over its `package.json` files, within one deadline, and hands each to the `visit` of its kind.
 *
 * Why it exists: `codebook_status` lists the apps a chat can start with `packageRoot`, and refusals suggest them, from one listing ({@link listRepositoryFiles}), one read of each manifest ({@link readRepositoryBuildText}: no link, no FIFO) and one deadline. Apps count at any depth, those nearest to the root first; when the deadline passes, what was finished is returned.
 * Called by {@link scanNextPackages}, {@link scanVitePackages} and {@link discoverPackages}.
 *
 * @param repositoryRoot - The opened repository's root (the Git top level).
 * @param visitors - Turns a found app of each kind into an item; a kind without a visitor is not classified.
 * @param options - Clock, deadline, cancellation and limits.
 * @returns One scan per kind: the finished items in folder order, and a `truncation` reason when that list is incomplete: `git-failed` (Git could not list the files), `deadline`, `limit` (more apps of that kind than {@link NEXT_PACKAGE_DISCOVERY_APP_LIMIT}), `manifest-cap` (more manifests than {@link NEXT_PACKAGE_DISCOVERY_MANIFEST_LIMIT}), `skipped-path` (a path or manifest that could not be read safely). The reasons other than `limit` hold for every list.
 * @example
 * await scanPackages('/repo', { next: async (app) => app.packageRoot, vite: async (app) => app.packageRoot }) // => { next: { items: ['apps/shop'] }, vite: { items: ['apps/admin'] } }
 */
export async function scanPackages<
  NextItem,
  ViteItem,
  ReactScriptsItem = never,
  ExpoWebItem = never,
>(
  repositoryRoot: string,
  visitors: ScanVisitors<NextItem, ViteItem, ReactScriptsItem, ExpoWebItem>,
  options: ScanNextPackagesOptions = {},
): Promise<{
  next: NextPackageScan<NextItem>
  vite: NextPackageScan<ViteItem>
  reactScripts: NextPackageScan<ReactScriptsItem>
  expoWeb: NextPackageScan<ExpoWebItem>
}> {
  const now = options.now ?? Date.now
  const timeoutMs = options.timeoutMs ?? REPOSITORY_GIT_TIMEOUT_MS
  const limits: NextPackageScanLimits = {
    apps: NEXT_PACKAGE_DISCOVERY_APP_LIMIT,
    manifests: NEXT_PACKAGE_DISCOVERY_MANIFEST_LIMIT,
    concurrency: NEXT_PACKAGE_DISCOVERY_CONCURRENCY,
    gitBytes: NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
    ...options.limits,
  }
  const deadlineAt = now() + timeoutMs
  const stop = new AbortController()
  const onCallerAbort = (): void => stop.abort()
  // An already-aborted signal never fires its event, so it is read first.
  if (options.signal?.aborted)
    return {
      next: { items: [] },
      vite: { items: [] },
      reactScripts: { items: [] },
      expoWeb: { items: [] },
    }
  options.signal?.addEventListener('abort', onCallerAbort, { once: true })
  const nextItems: NextItem[] = []
  const viteItems: ViteItem[] = []
  const reactScriptsItems: ReactScriptsItem[] = []
  const expoWebItems: ExpoWebItem[] = []
  // `limit` is per kind; every other reason holds for every list.
  const limitReached: Record<ScanKind, boolean> = {
    next: false,
    vite: false,
    reactScripts: false,
    expoWeb: false,
  }
  let reason: NextPackageTruncationReason | undefined
  const note = (next: NextPackageTruncationReason): void => {
    reason = strongerReason(reason, next)
  }

  /** Adds one app's item to its kind's list, or marks the kind's limit reached when the list is full. */
  const take = <Item>(
    kind: ScanKind,
    items: Item[],
    entry: { item: Item } | undefined,
  ): void => {
    if (!entry) return
    if (items.length >= limits.apps) limitReached[kind] = true
    else items.push(entry.item)
  }
  /** Says whether every asked kind has reached the app limit, so the scan stops reading manifests. */
  const isFinished = (): boolean =>
    SCAN_KINDS.every((kind) => !visitors[kind] || limitReached[kind])

  /** Takes a chunk's results in order; false when every asked kind has reached the app limit, which ends the scan. */
  const absorb = (
    results: readonly ChunkResult<
      NextItem,
      ViteItem,
      ReactScriptsItem,
      ExpoWebItem
    >[],
  ): boolean => {
    for (const result of results) {
      if (result.kind === 'skipped') note('skipped-path')
      if (result.kind !== 'apps') continue
      if (result.failed) note('skipped-path')
      take('next', nextItems, result.next)
      take('vite', viteItems, result.vite)
      take('reactScripts', reactScriptsItems, result.reactScripts)
      take('expoWeb', expoWebItems, result.expoWeb)
      if (isFinished()) return false
    }
    return true
  }

  const collect = async (): Promise<void> => {
    const real = await realpath(repositoryRoot).catch(() => undefined)
    if (real === undefined) {
      note('git-failed')
      return
    }
    const listed = await listRepositoryFiles(real, ['package.json'], {
      timeoutMs: Math.max(1, deadlineAt - now()),
      maxBuffer: limits.gitBytes,
      signal: stop.signal,
      isPastDeadline: () => now() >= deadlineAt,
    })
    if (listed.cut) note(listed.cut)
    const folders = listed.paths
      .map((path) => posix.dirname(path))
      // The root has its own readiness and its own `packageRoot: "."`.
      .filter((folder) => folder !== '.')
    if (folders.length > limits.manifests) note('manifest-cap')
    const readable = folders.slice(0, limits.manifests)
    for (let start = 0; start < readable.length; start += limits.concurrency) {
      // The clock is judged between chunks; the timer below ends a chunk that hangs.
      if (stop.signal.aborted) return
      if (now() >= deadlineAt) {
        note('deadline')
        return
      }
      const results = await visitChunk(
        real,
        readable.slice(start, start + limits.concurrency),
        visitorsOfOpenKinds(visitors, limitReached),
        stop.signal,
      )
      // A chunk that finished after the deadline ended the scan is dropped.
      if (stop.signal.aborted || !absorb(results)) return
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const expiry = new Promise<'expired'>((resolve) => {
    timer = setTimeout(
      () => resolve('expired'),
      Math.max(0, deadlineAt - now()),
    )
  })
  let outcome: 'done' | 'expired'
  try {
    outcome = await Promise.race([
      collect().then(() => 'done' as const),
      expiry,
    ])
  } finally {
    // The caller's signal can outlive the scan, so the listener must not.
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onCallerAbort)
  }
  if (outcome === 'expired') {
    stop.abort()
    note('deadline')
  }
  const truncationOf = (
    didReachLimit: boolean,
  ): { truncation?: NextPackageTruncationReason } => {
    const kindReason = didReachLimit ? strongerReason(reason, 'limit') : reason
    return kindReason ? { truncation: kindReason } : {}
  }
  return {
    next: {
      items: [...nextItems],
      ...truncationOf(limitReached.next),
    },
    vite: {
      items: [...viteItems],
      ...truncationOf(limitReached.vite),
    },
    reactScripts: {
      items: [...reactScriptsItems],
      ...truncationOf(limitReached.reactScripts),
    },
    expoWeb: {
      items: [...expoWebItems],
      ...truncationOf(limitReached.expoWeb),
    },
  }
}

/**
 * Lists up to five discovered `packageRoot` values for a refusal's `details.suggestions`.
 *
 * Called as the `suggest` option of {@link resolveNextPackage} by the configured run and by the start preflight, so a wrong or missing `packageRoot` names real apps. It waits at most 2 s and never throws: no Git or no apps gives an empty list.
 *
 * @param repositoryRoot - The opened repository's root.
 * @param options - Clock and cancellation; the deadline is {@link NEXT_PACKAGE_SUGGESTION_TIMEOUT_MS}.
 * @returns The first five Next-app folders whose names can be declared exactly, shallow-first then by path.
 * @example await suggestNextPackageRoots('/repo') // => ['apps/shop']
 */
export async function suggestNextPackageRoots(
  repositoryRoot: string,
  options: Omit<ScanNextPackagesOptions, 'timeoutMs' | 'limits'> = {},
): Promise<string[]> {
  const scan = await scanNextPackages(repositoryRoot, suggestionOf, {
    ...options,
    ...SUGGESTION_SCAN_OPTIONS,
  })
  return scan.items
}

/**
 * Lists up to five discovered Vite app folders for a refusal's `details.suggestions`, as {@link suggestNextPackageRoots} does for Next.
 *
 * Called as the `suggest` option of {@link resolveVitePackage} by the configured run and by the start preflight. It waits at most 2 s and never throws: no Git or no apps gives an empty list.
 *
 * @param repositoryRoot - The opened repository's root.
 * @param options - Clock and cancellation; the deadline is {@link NEXT_PACKAGE_SUGGESTION_TIMEOUT_MS}.
 * @returns The first five Vite-app folders whose names can be declared exactly, shallow-first then by path.
 * @example await suggestVitePackageRoots('/repo') // => ['apps/admin']
 */
export async function suggestVitePackageRoots(
  repositoryRoot: string,
  options: Omit<ScanNextPackagesOptions, 'timeoutMs' | 'limits'> = {},
): Promise<string[]> {
  const scan = await scanVitePackages(repositoryRoot, suggestionOf, {
    ...options,
    ...SUGGESTION_SCAN_OPTIONS,
  })
  return scan.items
}

/** The deadline and app limit a refusal's suggestion scan uses. */
const SUGGESTION_SCAN_OPTIONS = {
  timeoutMs: NEXT_PACKAGE_SUGGESTION_TIMEOUT_MS,
  limits: { apps: NEXT_PACKAGE_SUGGESTION_LIMIT },
}

/** Turns a found app into its suggestion; a folder the declaration cut would shorten fails when declared, so it is never suggested. */
async function suggestionOf(app: ScannedNextApp): Promise<string> {
  if (sanitizeDeclaredPath(app.packageRoot) !== app.packageRoot)
    throw new Error('The folder name is too long to declare.')
  return app.packageRoot
}
