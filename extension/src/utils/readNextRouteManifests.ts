import { setTimeout as delay } from 'node:timers/promises'

import { z } from 'zod'

import {
  NEXT_MANIFEST_POLL_INTERVAL_MS,
  NEXT_MANIFEST_POLL_MS,
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
} from '../constants'

import { compareNextRouterMatches } from './compareNextRouterMatches'
import { findNextPagesSource } from './findNextPagesSource'
import { findNextRouteFolder } from './findNextRouteFolder'
import { hasNextAppPageSource } from './hasNextAppPageSource'
import { nextManifestError, parseNextManifest } from './parseNextManifest'
import { readRepositoryBuildText } from './readRepositoryBuildText'
import {
  ownAppPagesOf,
  resolveNextClientManifest,
} from './resolveNextClientManifest'
import { rootNextPackage, type ResolvedNextPackage } from './resolveNextPackage'
import {
  compiledPagesOf,
  resolveNextPagesRoute,
  type NextPagesRoute,
  type NextPagesRouteResolution,
} from './resolveNextPagesRoute'

/** The App and Pages route manifests, in the development build's folder. */
const APP_PATHS_MANIFEST = 'server/app-paths-manifest.json'
const PAGES_MANIFEST = 'server/pages-manifest.json'

const routeManifestSchema = z.record(z.string(), z.string())

/** What {@link readNextRouteManifests} found for the entry path. */
export type NextRouteManifests =
  | { kind: 'app'; route: ReturnType<typeof resolveNextClientManifest> }
  | ({ kind: 'pages' } & NextPagesRoute)
  | {
      kind: 'conflict'
      appKey: string
      pagesRoute: string
      /** The Pages manifest value of the route, e.g. `pages/index.js`, so the conflict can ask whether the Pages source still exists. */
      pagesCompiledPath: string
    }
  | { kind: 'unresolved'; manifests: { pages: boolean; app: boolean } }

/** What {@link contestedWinnerOf} decided for an entry path both route manifests match. */
type ContestedWinner = 'app' | 'pages' | 'equal'

/**
 * Reads one manifest's text for {@link readNextRouteManifests}.
 * @returns The text, or `undefined` when the file does not exist (yet).
 */
type NextManifestTextReader = (
  path: string,
  limitBytes: number,
  signal?: AbortSignal,
) => Promise<string | undefined>

/** What {@link readNextRouteManifests} needs; `now`, `sleep` and `readText` are seams that default to the real clock, timer and bounded workspace reader. */
type NextRouteManifestsRequest = {
  /** The package root of a root app. Read only through {@link NextRouteManifestsRequest.nextPackage} when that is given. */
  workspace: string
  /** The Next app the run resolved: its package root, build folder and page extensions. Absent for a root app with Next's defaults. */
  nextPackage?: ResolvedNextPackage
  /** The configured entry path the readiness GET asked for. */
  entryPath: string
  signal?: AbortSignal
  now?: () => number
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>
  readText?: NextManifestTextReader
}

/** One manifest as one round of the poll read it. */
type ManifestRead<Value> =
  | { state: 'read'; value: Value }
  | { state: 'absent' }
  | { state: 'failed'; error: Error }

/** What one round of the poll read, with the entry path resolved in each router's manifest. */
type ManifestRound = {
  app: ManifestRead<Record<string, string>>
  pages: ManifestRead<Record<string, string>>
  appRoute?: ReturnType<typeof resolveNextClientManifest>
  pagesRoute: NextPagesRouteResolution
}

/**
 * Reads Next's route manifests after the readiness GET of the entry path and says which router serves it, waiting for a cold compile to write them.
 * Called by the Next run between the readiness GET and sealing, so the run takes the App path, the Pages path or a refusal. It reads `server/app-paths-manifest.json` (absent in a project without App routes) and `server/pages-manifest.json` of the development build, again every {@link NEXT_MANIFEST_POLL_INTERVAL_MS} until the entry path resolves or {@link NEXT_MANIFEST_POLL_MS} passes. In a project with both an App and a Pages folder it waits until both manifests are readable, then judges a conflict once, at the end.
 * @param request - The workspace, entry path, abort signal and test seams.
 * @returns `app`, `pages`, `conflict` or `unresolved` (with which manifests were readable).
 * @throws {@link nextManifestError} when a manifest is still unreadable or unparsable when the poll ends; the abort reason when the signal aborts.
 * @example
 * await readNextRouteManifests({ workspace: '/repo', entryPath: '/' })
 * // => { kind: 'pages', route: '/', compiledPath: 'pages/index.js' }
 */
export async function readNextRouteManifests(
  request: NextRouteManifestsRequest,
): Promise<NextRouteManifests> {
  const now = request.now ?? (() => performance.now())
  const sleep =
    request.sleep ??
    ((milliseconds: number, signal?: AbortSignal) =>
      delay(milliseconds, undefined, { signal }))
  const nextPackage = request.nextPackage ?? rootNextPackage(request.workspace)
  const { packageRoot, buildFolder } = nextPackage
  const readText = request.readText ?? workspaceManifestReader(packageRoot)
  const routers = {
    app: (await findNextRouteFolder(packageRoot, 'app')) !== undefined,
    pages: (await findNextRouteFolder(packageRoot, 'pages')) !== undefined,
  }
  const deadline = now() + NEXT_MANIFEST_POLL_MS
  for (;;) {
    request.signal?.throwIfAborted()
    const round = await readManifestRound(
      readText,
      buildFolder,
      request.entryPath,
      request.signal,
    )
    if (isSettledRound(round, routers) || now() >= deadline) {
      throwFailedRead(round)
      return classifyRound(
        round,
        await contestedWinnerOf(
          round,
          request.entryPath,
          nextPackage,
          request.signal,
        ),
      )
    }
    await sleep(
      Math.min(NEXT_MANIFEST_POLL_INTERVAL_MS, Math.max(0, deadline - now())),
      request.signal,
    )
  }
}

/**
 * Builds the production reader of {@link readNextRouteManifests}: bounded, contained, link-refusing reads inside the workspace ({@link readRepositoryBuildText}), with an absent file as `undefined`.
 * @param workspace - The package root.
 * @returns The reader.
 * @example
 * await workspaceManifestReader('/repo')('.next/dev/server/pages-manifest.json', 1024) // => '{"/":"pages/index.js"}'
 */
function workspaceManifestReader(workspace: string): NextManifestTextReader {
  return (path, limitBytes, signal) =>
    readRepositoryBuildText(workspace, path, limitBytes, signal).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined
        throw error
      },
    )
}

/**
 * Reads the two manifests once and resolves the entry path in the App and Pages ones; one round of {@link readNextRouteManifests}.
 * @param readText - The manifest reader.
 * @param buildFolder - The development build's folder.
 * @param entryPath - The configured entry path.
 * @param signal - Aborts the reads.
 * @returns What the round read and resolved.
 * @example
 * (await readManifestRound(readText, '.next/dev', '/', signal)).pagesRoute // => { kind: 'matched', route: '/', compiledPath: 'pages/index.js' }
 */
async function readManifestRound(
  readText: NextManifestTextReader,
  buildFolder: string,
  entryPath: string,
  signal?: AbortSignal,
): Promise<ManifestRound> {
  const app = await readManifest(
      readText,
      `${buildFolder}/${APP_PATHS_MANIFEST}`,
      routeManifestSchema,
      signal,
    ),
    pages = await readManifest(
      readText,
      `${buildFolder}/${PAGES_MANIFEST}`,
      routeManifestSchema,
      signal,
    )
  const appRoute =
      app.state === 'read' ? appRouteOf(app.value, entryPath) : undefined,
    pagesRoute: NextPagesRouteResolution =
      pages.state === 'read'
        ? resolveNextPagesRoute(pages.value, entryPath)
        : { kind: 'unmatched' }
  return {
    app,
    pages,
    // A route that matches the path is the page; only a path that no route matches was answered by another one.
    ...(appRoute || pagesRoute.kind === 'matched'
      ? { appRoute, pagesRoute }
      : onlyCompiledPageOf(
          app.state === 'read' ? app.value : {},
          pages.state === 'read' ? pages.value : {},
        )),
  }
}

/**
 * Finds the page that answered an entry path no route matches: the only page of both routers that Next compiled so far ({@link servedNextPageOf} says why that is the one).
 * Called by {@link readManifestRound}.
 * @param appRoutes - The App paths manifest; empty when there is none.
 * @param pagesRoutes - The Pages manifest; empty when there is none.
 * @returns The page in its router's form; neither when no page or more than one is compiled.
 * @example
 * onlyCompiledPageOf({}, { '/_app': 'pages/_app.js', '/[locale]': 'pages/[locale].js' }).pagesRoute // => { kind: 'matched', route: '/[locale]', compiledPath: 'pages/[locale].js' }
 */
function onlyCompiledPageOf(
  appRoutes: Record<string, string>,
  pagesRoutes: Record<string, string>,
): Pick<ManifestRound, 'appRoute' | 'pagesRoute'> {
  const appPages = ownAppPagesOf(appRoutes),
    // An API route answers the page's own request and is no page.
    pages = compiledPagesOf(pagesRoutes).filter(
      ({ route }) => !route.startsWith('/api/'),
    )
  if (appPages.length + pages.length !== 1)
    return { pagesRoute: { kind: 'unmatched' } }
  const [page] = pages
  return page
    ? { pagesRoute: { kind: 'matched', ...page } }
    : { appRoute: appPages[0], pagesRoute: { kind: 'unmatched' } }
}

/**
 * Reads and parses one manifest for a round of the poll, keeping a failure as a result: a cold compile may be writing the file, and the next round may read it whole.
 * @param readText - The manifest reader.
 * @param file - The manifest's package-relative path.
 * @param schema - The fields read from it.
 * @param signal - Aborts the read; an abort is thrown, never kept.
 * @returns The parsed manifest, `absent`, or the failure as a {@link nextManifestError}.
 * @example
 * await readManifest(readText, PAGES_MANIFEST, routeManifestSchema) // => { state: 'read', value: { '/': 'pages/index.js' } }
 */
async function readManifest<Schema extends z.ZodType>(
  readText: NextManifestTextReader,
  file: string,
  schema: Schema,
  signal?: AbortSignal,
): Promise<ManifestRead<z.infer<Schema>>> {
  let text: string | undefined
  try {
    text = await readText(file, REPOSITORY_JAVASCRIPT_LIMIT_BYTES, signal)
  } catch (error) {
    signal?.throwIfAborted()
    return {
      state: 'failed',
      error: nextManifestError(
        file,
        error instanceof Error ? error.message : String(error),
      ),
    }
  }
  if (text === undefined) return { state: 'absent' }
  try {
    return { state: 'read', value: parseNextManifest(file, text, schema) }
  } catch (error) {
    // parseNextManifest throws only its own error, which already names the file.
    return {
      state: 'failed',
      error:
        error instanceof Error ? error : nextManifestError(file, String(error)),
    }
  }
}

/**
 * Resolves the entry path among the App routes with the App matcher, which chooses the route Next serves by segment precedence and whose refusal of no unique page means no App route; called by {@link readManifestRound}.
 * @param routes - The parsed App paths manifest.
 * @param entryPath - The configured entry path.
 * @returns The App route, or `undefined` when none matches uniquely.
 * @example
 * appRouteOf({ '/page': 'app/page.js' }, '/') // => { key: '/page', path: 'server/app/page_client-reference-manifest.js' }
 */
function appRouteOf(
  routes: Record<string, string>,
  entryPath: string,
): ReturnType<typeof resolveNextClientManifest> | undefined {
  try {
    return resolveNextClientManifest(routes, entryPath)
  } catch {
    return undefined
  }
}

/**
 * Says whether the poll may stop after a round: every manifest read without failure, the entry path resolved, and, in a project with both routers, both route manifests readable. Called by {@link readNextRouteManifests}.
 * @param round - What the round read.
 * @param routers - Which router folders the project has.
 * @returns Whether the round settles the answer.
 * @example
 * isSettledRound(round, { app: false, pages: true }) // => true once the Pages manifest lists the entry path
 */
function isSettledRound(
  round: ManifestRound,
  routers: { app: boolean; pages: boolean },
): boolean {
  if (round.app.state === 'failed' || round.pages.state === 'failed')
    return false
  if (!round.appRoute && round.pagesRoute.kind !== 'matched') return false
  // With both routers a stale listing in the other manifest decides a conflict, so both must be read first.
  return (
    !(routers.app && routers.pages) ||
    (round.app.state === 'read' && round.pages.state === 'read')
  )
}

/**
 * Throws the first manifest failure the last round of the poll still has, so a failed read ends the poll before the router contest looks up any source file; called by {@link readNextRouteManifests} before {@link contestedWinnerOf}.
 * @param round - The last round.
 * @throws The first failed read's error ({@link nextManifestError}), the App one before the Pages one.
 * @example
 * throwFailedRead(round) // throws 'Next route manifest .next/dev/server/pages-manifest.json could not be read: it is not valid JSON' when that read failed
 */
function throwFailedRead(round: ManifestRound): void {
  for (const read of [round.app, round.pages])
    if (read.state === 'failed') throw read.error
}

/**
 * Decides which router serves an entry path both route manifests match, for {@link classifyRound}: the more specific route as Next decides ({@link compareNextRouterMatches}), but only while its source still exists, so a stale listing left in the build folder stays a conflict whose refusal names it as stale.
 * @param round - The last round.
 * @param entryPath - The configured entry path.
 * @param nextPackage - The Next app, where the winning source is looked up.
 * @param signal - Ends the source lookups with the abort reason when the run is cancelled.
 * @returns
 * - `undefined` when at most one router matches
 * - `'app'` or `'pages'` for the more specific route whose source exists
 * - `'equal'` for an equally specific pair, or a more specific route whose source is gone
 * @example
 * await contestedWinnerOf(round, '/about', nextPackage) // => 'app' for app/about/page.tsx beside pages/[...slug].tsx
 */
async function contestedWinnerOf(
  round: ManifestRound,
  entryPath: string,
  nextPackage: ResolvedNextPackage,
  signal?: AbortSignal,
): Promise<ContestedWinner | undefined> {
  const { appRoute, pagesRoute } = round
  if (!appRoute || pagesRoute.kind !== 'matched') return undefined
  const winner = compareNextRouterMatches(
    appRoute.key,
    pagesRoute.route,
    entryPath,
  )
  const { packageRoot, pageExtensions } = nextPackage
  if (winner === 'app')
    return (await hasNextAppPageSource(
      packageRoot,
      appRoute.key,
      signal,
      pageExtensions,
    ))
      ? 'app'
      : 'equal'
  if (winner === 'pages') {
    const lookup = await findNextPagesSource(
      packageRoot,
      pagesRoute.compiledPath,
      signal,
      pageExtensions,
    )
    return lookup.kind === 'found' ? 'pages' : 'equal'
  }
  return winner
}

/**
 * Turns the last round of the poll, every read of it whole ({@link throwFailedRead}), into the answer, judging a conflict once, here; called by {@link readNextRouteManifests}.
 * When both routers match, the route {@link contestedWinnerOf} names serves the entry path; an equally specific pair, or a winner whose source is gone, is a conflict.
 * @param round - The last round.
 * @param winner - What {@link contestedWinnerOf} decided for a path both routers match.
 * @returns What the manifests say about the entry path.
 * @example
 * classifyRound(round, 'equal') // => { kind: 'conflict', appKey: '/page', pagesRoute: '/', pagesCompiledPath: 'pages/index.js' } when both list `/`
 */
function classifyRound(
  round: ManifestRound,
  winner: ContestedWinner | undefined,
): NextRouteManifests {
  const { appRoute, pagesRoute } = round
  if (appRoute && pagesRoute.kind === 'matched' && winner === 'equal')
    return {
      kind: 'conflict',
      appKey: appRoute.key,
      pagesRoute: pagesRoute.route,
      pagesCompiledPath: pagesRoute.compiledPath,
    }
  if (appRoute && winner !== 'pages') return { kind: 'app', route: appRoute }
  if (pagesRoute.kind === 'matched')
    return {
      kind: 'pages',
      route: pagesRoute.route,
      compiledPath: pagesRoute.compiledPath,
    }
  return {
    kind: 'unresolved',
    manifests: {
      pages: round.pages.state === 'read',
      app: round.app.state === 'read',
    },
  }
}
