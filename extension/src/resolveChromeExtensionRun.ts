import { realpath, stat } from 'node:fs/promises'
import { dirname, join, posix, relative, resolve } from 'node:path'

import type {
  ChromeExtensionConfiguration,
  DeclaredBrowserStop,
} from './chromeExtensionConfigSchemas'
import type {
  LoopbackHostname,
  ResolvedExtensionClick,
  ResolvedExtensionDeclaration,
  ResolvedExtensionHostCandidate,
  ResolvedExtensionHostPage,
  ResolvedExtensionServer,
  ResolvedExtensionStop,
  ResolvedPopupTab,
} from './chromeExtensionContracts'
import {
  BROWSER_PAGE_EXTENSIONS,
  CONTENT_SCRIPT_BUILTIN_HOST_PATH,
  EXTENSION_TAB_DEFAULT_TITLE,
  EXTENSION_SERVER_CONTEXT,
  LOOPBACK_ADDRESS,
} from './constants'
import { StudyError } from './errors'
import {
  prepareExtensionSource,
  type ExtensionSource,
  type ExtensionStopEnvironment,
} from './extensionSource'
import { sha256 } from './runtimeSupport/utils/sha256'
import { assertExtensionLinksInside } from './utils/assertExtensionLinksInside'
import { assertNoDuplicateResolvedStops } from './utils/assertNoDuplicateResolvedStops'
import {
  chromeExtensionIdFromKey,
  chromeExtensionIdFromPath,
} from './utils/chromeExtensionId'
import {
  matchesEveryEphemeralPort,
  matchingContentScriptEntries,
} from './utils/chromeMatchPattern'
import { extensionFileUrl } from './utils/extensionFileUrl'
import { extensionPermissionsNeedingAcknowledgement } from './utils/extensionPermissionsNeedingAcknowledgement'
import { extensionSeedCalls } from './utils/extensionSeedCalls'
import { isInsideFolder } from './utils/isInsideFolder'
import { pinHashes } from './utils/pinHashes'
import {
  readExtensionManifest,
  type ExtensionContentScriptEntry,
  type ExtensionManifest,
} from './utils/readExtensionManifest'
import { readFileOrRefuse } from './utils/readFileOrRefuse'
import { resolveExtensionFile } from './utils/resolveExtensionFile'
import { splitExtensionPageAddress } from './utils/splitExtensionPageAddress'
import { hasDotSegment } from './utils/startStaticPageServer'

/**
 * Refuses a manifest that lacks what the declared surface, actions or stops need.
 * @throws `MANIFEST_SURFACE_MISSING` for a popup surface without `action.default_popup`, a `toolbar` action without `action`, or a service-worker stop without `background.service_worker`.
 */
function assertManifestDeclaresSurfaces(
  configuration: ChromeExtensionConfiguration,
  manifest: ExtensionManifest,
): void {
  if (
    configuration.surface.kind === 'popup' &&
    configuration.surface.path === undefined &&
    manifest.popupPath === undefined
  )
    throw new StudyError(
      'MANIFEST_SURFACE_MISSING',
      'The manifest declares no popup.',
    )
  // A popup of the manifest is no reason to refuse the button: the extension can take it away as it runs, which only a look right before the press shows.
  if (
    configuration.clicks.some(({ kind }) => kind === 'toolbar') &&
    !manifest.hasAction
  )
    throw new StudyError(
      'MANIFEST_SURFACE_MISSING',
      'The manifest declares no button in the toolbar (action).',
    )
  const needsWorker = configuration.stops.some(
    (stop) => stop.context === 'service-worker',
  )
  if (needsWorker && manifest.workerPath === undefined)
    throw new StudyError(
      'MANIFEST_SURFACE_MISSING',
      'The manifest declares no service worker.',
    )
}

/**
 * Refuses a manifest whose reaching-out permissions are not acknowledged exactly.
 * @throws `PERMISSIONS_NEED_ACKNOWLEDGEMENT` listing the entries, unless `acknowledged` holds exactly them (order and repeats ignored).
 */
function assertPermissionsAcknowledged(
  manifest: ExtensionManifest,
  acknowledged: readonly string[] | undefined,
): void {
  const needing = extensionPermissionsNeedingAcknowledgement(
    [...manifest.permissions, ...manifest.optionalPermissions],
    [...manifest.hostPermissions, ...manifest.optionalHostPermissions],
    manifest.contentScripts.flatMap((entry) => entry.matches),
  )
  if (needing.length === 0) return
  const wanted = [...new Set(needing)].sort()
  const given = [...new Set(acknowledged ?? [])].sort()
  if (
    wanted.length === given.length &&
    wanted.every((entry, i) => entry === given[i])
  )
    return
  throw new StudyError(
    'PERMISSIONS_NEED_ACKNOWLEDGEMENT',
    `The manifest declares permissions that reach outside the test profile: ${needing.join(', ')}. Pass them in acknowledgedPermissions after telling the learner.`,
  )
}

/** Resolves the surface page's real path from the configuration, or from the manifest for a popup without one; `suffix` is the query and fragment the page is opened with. */
async function resolveSurfacePage(
  configuration: ChromeExtensionConfiguration,
  manifest: ExtensionManifest,
  extensionRoot: string,
): Promise<{
  kind: 'popup' | 'page'
  path: string
  suffix: string
  absolutePath: string
}> {
  const { surface } = configuration
  const isPage = surface.kind === 'page'
  const declared = surface.kind === 'content-script' ? undefined : surface.path
  const { path, suffix } = splitExtensionPageAddress(
    declared ?? manifest.popupPath ?? '',
  )
  const absolutePath = await resolveExtensionFile({
    extensionRoot,
    relativePath: path,
    field: declared
      ? 'configuration.surface.path'
      : "The manifest's action.default_popup",
    code: declared ? 'INVALID_CONFIGURATION' : 'MANIFEST_SURFACE_MISSING',
  })
  return {
    kind: isPage ? 'page' : 'popup',
    path: posix.normalize(path),
    suffix,
    absolutePath,
  }
}

/** Adds the 1-based index and the empty inputs default to each declared action. */
function resolveClicks(
  configuration: ChromeExtensionConfiguration,
): ResolvedExtensionClick[] {
  return configuration.clicks.map((click, position): ResolvedExtensionClick => {
    const index = position + 1
    // Only a pointer click may type inputs before it.
    return click.kind === 'click' || click.kind === 'dblclick'
      ? { ...click, index, inputs: click.inputs ?? [] }
      : { ...click, index, inputs: [] }
  })
}

/**
 * Tells the debugger where the sources lie that a bundler counts from its own folder: each stop's exact name, and every other `webpack://` name below the project folder, where such a build runs.
 * @returns js-debug's `sourceMapPathOverrides`; `undefined` when every stop's map names files.
 */
function sourceMapPathOverridesOf(
  source: ExtensionSource,
  stops: readonly ResolvedExtensionStop[],
): Record<string, string> | undefined {
  const named = stops.flatMap((stop) =>
    stop.mapSource === undefined ? [] : [[stop.mapSource, stop.absolutePath]],
  )
  if (named.length === 0) return undefined
  return {
    'webpack:///*': `${source.projectRoot}/*`,
    'webpack://?:*/*': `${source.projectRoot}/*`,
    ...Object.fromEntries(named),
  }
}

/** The fields of a resolved run that come from its source and its manifest, the same for every surface. */
function resolvedCommon(
  configuration: ChromeExtensionConfiguration,
  source: ExtensionSource,
  manifest: ExtensionManifest,
  extensionId: string,
  stops: readonly ResolvedExtensionStop[],
) {
  const sourceMapPathOverrides = sourceMapPathOverridesOf(source, stops)
  return {
    root: source.loadRoot,
    ...(source.build === undefined ? {} : { build: source.build }),
    ...(sourceMapPathOverrides === undefined ? {} : { sourceMapPathOverrides }),
    extensionId,
    manifestName: manifest.name,
    manifestVersion: manifest.version,
    permissions: manifest.permissions,
    hostPermissions: manifest.hostPermissions,
    ...(manifest.workerPath === undefined
      ? {}
      : { workerPath: manifest.workerPath }),
    stops,
    clicks: resolveClicks(configuration),
    seed: extensionSeedCalls(configuration.seed),
    observe: configuration.observe,
    ...(configuration.viewport && { viewport: configuration.viewport }),
  }
}

/** Encodes a normalized repository-relative path into a root-anchored HTTP pathname (`/dir/host.html`). */
function encodeHostPathname(normalizedRelativePath: string): string {
  const encoded = normalizedRelativePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `/${encoded}`
}

/** Refuses `all_frames: true` and `world: 'MAIN'` on matched content-script entries (or any other manifest entry sharing one of their scripts) so every captured stop proves top-frame isolated-world attribution. */
function assertSupportedContentScriptEntries(
  entries: readonly ExtensionContentScriptEntry[],
  allEntries: readonly ExtensionContentScriptEntry[],
): void {
  const matchedScripts = new Set(entries.flatMap((entry) => entry.js))
  const relevant = [
    ...entries,
    ...allEntries.filter(
      (entry) =>
        !entries.includes(entry) &&
        entry.js.some((script) => matchedScripts.has(script)),
    ),
  ]
  if (relevant.some((entry) => entry.world === 'MAIN')) {
    throw new StudyError(
      'INVALID_CONFIGURATION',
      'Content scripts with world "MAIN" are not supported in this version; only isolated-world ("ISOLATED") content scripts can be debugged.',
    )
  }
  if (relevant.some((entry) => entry.allFrames)) {
    throw new StudyError(
      'INVALID_CONFIGURATION',
      'Content scripts with all_frames: true are not supported in this version because subframe executions cannot be attributed separately.',
    )
  }
}

/** Verifies that a custom host page and its declared directory stay inside `canonicalRepo` without hidden dot segments or symlink escapes. */
function isConfinedCustomHostPage(
  canonicalRepo: string,
  declaredDir: string | undefined,
  absolutePath: string,
): declaredDir is string {
  if (declaredDir === undefined) return false
  const isRepoRoot = declaredDir === canonicalRepo
  if (!isRepoRoot && !isInsideFolder(canonicalRepo, declaredDir)) return false
  if (!isRepoRoot && hasDotSegment(relative(canonicalRepo, declaredDir)))
    return false
  return (
    !hasDotSegment(relative(canonicalRepo, absolutePath)) &&
    isInsideFolder(declaredDir, absolutePath)
  )
}

/** Resolves an optional custom `pagePath` confined inside `repositoryRoot` (with canonical dotfile and parent-directory confinement) and pins its exact bytes. */
async function resolveCustomHostPage(
  repositoryRoot: string,
  pagePath: string,
  field: 'configuration.surface.pagePath' | 'configuration.tab.pagePath',
): Promise<{
  surfacePath: string
  pathname: string
  pageRoot: string
  absolutePath: string
  bytes: Buffer
}> {
  const normalized = posix.normalize(pagePath.replace(/\\/g, '/'))
  if (normalized.startsWith('/') || hasDotSegment(normalized)) {
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `${field} must be a repository-relative path without dot segments.`,
    )
  }
  const canonicalRepo = await realpath(repositoryRoot).catch(
    () => repositoryRoot,
  )
  const absolutePath = await resolveExtensionFile({
    extensionRoot: canonicalRepo,
    relativePath: normalized,
    field,
    code: 'INVALID_CONFIGURATION',
    rootLabel: 'repository',
  })
  // Enforce dot-segment and parent-folder confinement after realpath so symlinks cannot expose `.git`, dotfiles, or parent directories.
  const declaredDir = await realpath(
    dirname(resolve(canonicalRepo, normalized)),
  ).catch(() => undefined)
  if (!isConfinedCustomHostPage(canonicalRepo, declaredDir, absolutePath)) {
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `${field} must resolve inside its declared repository directory without hidden dot segments.`,
    )
  }
  // Refuse non-regular files (such as FIFOs or devices) before reading so preparation can never hang.
  const pageInfo = await stat(absolutePath).catch(() => undefined)
  if (!pageInfo?.isFile()) {
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `${field} must name a regular file.`,
    )
  }
  const bytes = await readFileOrRefuse(absolutePath, normalized, field)
  return {
    surfacePath: normalized,
    pathname: encodeHostPathname(normalized),
    pageRoot: declaredDir,
    absolutePath,
    bytes,
  }
}

/** Resolves the page that a popup opens over, under the rules of a content script's own page. Called by {@link resolveChromeExtensionRun}. @returns `undefined` for a declaration without `tab` */
async function resolvePopupTab(
  repositoryRoot: string,
  { tab }: ChromeExtensionConfiguration,
): Promise<ResolvedPopupTab | undefined> {
  if (tab === undefined) return undefined
  const { pagePath, title = EXTENSION_TAB_DEFAULT_TITLE } = tab
  if (pagePath === undefined)
    return {
      hostPage: {
        kind: 'built-in',
        hostname: LOOPBACK_ADDRESS,
        pathname: '/index.html',
        title,
      },
      title,
    }
  const { path, suffix } = splitExtensionPageAddress(
    pagePath,
    BROWSER_PAGE_EXTENSIONS,
  )
  const { surfacePath, ...page } = await resolveCustomHostPage(
    repositoryRoot,
    path,
    'configuration.tab.pagePath',
  )
  return {
    hostPage: { kind: 'file', hostname: LOOPBACK_ADDRESS, ...page },
    path: surfacePath,
    suffix,
  }
}

/** Splits matched entries into preflight-checked entries: keeps all supported entries plus any unsupported entry that matches every ephemeral port (or when no supported entries exist); port-scoped unsupported entries stay out of `verifiedSet` so `matchesBoundUrl` refuses only ports that activate them. */
function selectPreflightEntries(
  entries: readonly ExtensionContentScriptEntry[],
  url: URL,
): ExtensionContentScriptEntry[] {
  const supported = entries.filter(
    (entry) => entry.world !== 'MAIN' && !entry.allFrames,
  )
  if (supported.length === 0) return [...entries]
  const alwaysActiveUnsupported = entries.filter(
    (entry) =>
      (entry.world === 'MAIN' || entry.allFrames) &&
      matchesEveryEphemeralPort(entry, url),
  )
  return [...supported, ...alwaysActiveUnsupported]
}

/** Finds loopback hosts (`127.0.0.1`, then `localhost`) whose matching content-script entries inject into `pathname`. */
function matchingLoopbackCandidates(
  manifest: ExtensionManifest,
  pathname: string,
): {
  hostname: LoopbackHostname
  entries: ExtensionContentScriptEntry[]
}[] {
  const candidates: {
    hostname: LoopbackHostname
    entries: ExtensionContentScriptEntry[]
  }[] = []
  for (const hostname of ['127.0.0.1', 'localhost'] as const) {
    const probeUrl = new URL(`http://${hostname}:1${pathname}`)
    const matched = matchingContentScriptEntries(
      manifest.contentScripts,
      probeUrl,
      'ephemeral',
    )
    if (matched.length > 0)
      candidates.push({
        hostname,
        entries: selectPreflightEntries(matched, probeUrl),
      })
  }
  return candidates
}

/**
 * Lists the local hosts whose page the run can open: those where a content script of the manifest runs, and for a press of the extension's button {@link LOOPBACK_ADDRESS} also without one.
 *
 * Why it exists: an extension with a button and no popup often has no page and no content script at all; what the press does then comes from its worker, and the page is only what the button is pressed over.
 * Called by {@link resolveContentScriptSurfaceAndStops}.
 * @returns The hosts in the order in which they are tried; one without entries for a page that no content script runs in.
 * @throws `MANIFEST_SURFACE_MISSING` when no content script runs in such a page and the declaration needs one: it presses no button, or has a stop in a content script.
 * @example hostPageCandidates({ ...manifest, contentScripts: [] }, '/index.html', { clicks: [{ kind: 'toolbar', … }], … }) // => [{ hostname: '127.0.0.1', entries: [] }]
 */
function hostPageCandidates(
  manifest: ExtensionManifest,
  pathname: string,
  { clicks, stops }: ChromeExtensionConfiguration,
): ReturnType<typeof matchingLoopbackCandidates> {
  const matching = matchingLoopbackCandidates(manifest, pathname)
  if (matching.length > 0) return matching
  const needsContentScript =
    clicks.every(({ kind }) => kind !== 'toolbar') ||
    stops.some(({ context }) => context === 'content-script')
  if (needsContentScript)
    throw new StudyError(
      'MANIFEST_SURFACE_MISSING',
      'The manifest declares no content script that matches a local loopback page (http://127.0.0.1/* or http://localhost/*) on an ephemeral port.',
    )
  return [{ hostname: LOOPBACK_ADDRESS, entries: [] }]
}

/** Resolves every declared stop against one candidate host's matching content-script entries and verifies each matched JS entry exists inside `loadRoot`. */
async function resolveCandidateStops(options: {
  configuration: ChromeExtensionConfiguration
  source: ExtensionSource
  manifest: ExtensionManifest
  extensionId: string
  entries: readonly ExtensionContentScriptEntry[]
}): Promise<ResolvedExtensionStop[]> {
  assertSupportedContentScriptEntries(
    options.entries,
    options.manifest.contentScripts,
  )
  const contentScriptPaths = [
    ...new Set(options.entries.flatMap((entry) => entry.js)),
  ]
  for (const scriptPath of contentScriptPaths) {
    await resolveExtensionFile({
      extensionRoot: options.source.loadRoot,
      relativePath: scriptPath,
      field: "The manifest's content_scripts[].js",
      code: 'MANIFEST_SURFACE_MISSING',
    })
  }
  const environment: ExtensionStopEnvironment = {
    extensionId: options.extensionId,
    manifest: options.manifest,
    contentScriptPaths,
  }
  const stops: ResolvedExtensionStop[] = []
  for (const { stop, position } of browserStopsOf(options.configuration))
    stops.push(await options.source.resolveStop(stop, position, environment))
  return stops
}

/** The declared stops that the test browser runs, each with its place in the declaration. */
function browserStopsOf({ stops }: ChromeExtensionConfiguration): {
  stop: DeclaredBrowserStop
  position: number
}[] {
  return stops.flatMap(({ context, ...stop }, position) =>
    context === EXTENSION_SERVER_CONTEXT
      ? []
      : [{ stop: { ...stop, context }, position }],
  )
}

/** Prefers specific refusals (`world: "MAIN"`, `all_frames`, bundled, conflicting map) over an unrelated host's plain `STOP_FILE_NOT_LOADED`. */
function isSpecificCandidateError(error: unknown): boolean {
  if (!(error instanceof StudyError)) return false
  if (error.code !== 'STOP_FILE_NOT_LOADED') return true
  const reason = error.details?.reason ?? error.details?.cause
  return reason !== undefined && reason !== 'not-listed'
}

/** Checks whether one declared stop resolves against a single content-script entry's `js` files. */
async function stopResolvesWithEntry(options: {
  stop: DeclaredBrowserStop
  position: number
  source: ExtensionSource
  manifest: ExtensionManifest
  extensionId: string
  entry: ExtensionContentScriptEntry
}): Promise<boolean> {
  const environment: ExtensionStopEnvironment = {
    extensionId: options.extensionId,
    manifest: options.manifest,
    contentScriptPaths: [...options.entry.js],
  }
  try {
    await options.source.resolveStop(
      options.stop,
      options.position,
      environment,
    )
    return true
  } catch {
    return false
  }
}

/** For every declared `content-script` stop, lists the candidate entries that load its file so `matchesBoundUrl` requires at least one provider per stop on the bound port. */
async function findStopProviderEntries(options: {
  configuration: ChromeExtensionConfiguration
  source: ExtensionSource
  manifest: ExtensionManifest
  extensionId: string
  entries: readonly ExtensionContentScriptEntry[]
}): Promise<ExtensionContentScriptEntry[][]> {
  const groups: ExtensionContentScriptEntry[][] = []
  for (const { stop, position } of browserStopsOf(options.configuration)) {
    if (stop.context !== 'content-script') continue
    const providers: ExtensionContentScriptEntry[] = []
    for (const entry of options.entries) {
      if (
        await stopResolvesWithEntry({
          stop,
          position,
          source: options.source,
          manifest: options.manifest,
          extensionId: options.extensionId,
          entry,
        })
      )
        providers.push(entry)
    }
    groups.push(providers.length > 0 ? providers : [...options.entries])
  }
  return groups
}

/** The real path and the hash of a served page of the repository, for {@link pinHashes}; nothing for Codebook's own page. */
const pageHashes = (
  page: { absolutePath: string; bytes: Buffer } | undefined,
): (readonly [string, string])[] =>
  page ? [[page.absolutePath, sha256(page.bytes)]] : []

/** The real path and the hash of each stop's file, for {@link pinHashes}. */
const stopHashes = (
  stops: readonly Pick<ResolvedExtensionStop, 'absolutePath' | 'sha256'>[],
): (readonly [string, string])[] =>
  stops.map(({ absolutePath, sha256: hash }) => [absolutePath, hash])

/** Builds one resolved loopback host candidate (`hostPage`, `stops`, and `pinnedHashes`) for a validated loopback host. */
function buildContentScriptHostCandidate(
  hostname: LoopbackHostname,
  pathname: string,
  entries: readonly ExtensionContentScriptEntry[],
  stopProviderGroups: readonly (readonly ExtensionContentScriptEntry[])[],
  allEntries: readonly ExtensionContentScriptEntry[],
  custom: Awaited<ReturnType<typeof resolveCustomHostPage>> | undefined,
  stops: ResolvedExtensionStop[],
  root: string,
  manifestSha256: string,
): {
  surfacePath: string
  candidate: ResolvedExtensionHostCandidate
} {
  const verifiedSet = new Set(entries)
  // Validate the actual bound URL against preflight-verified supported entries and require at least one matched provider entry for every declared content-script stop.
  const matchesBoundUrl = (url: URL): boolean => {
    const matched = matchingContentScriptEntries(allEntries, url, 'exact')
    return (
      // A page that is only there for the button has no script on any port.
      matched.length > 0 === verifiedSet.size > 0 &&
      matched.every((entry) => verifiedSet.has(entry)) &&
      stopProviderGroups.every((providers) =>
        providers.some((entry) => matched.includes(entry)),
      )
    )
  }
  const pinnedHashes = pinHashes([
    [join(root, 'manifest.json'), manifestSha256],
    ...pageHashes(custom),
    ...stopHashes(stops),
  ])
  const hostPage: ResolvedExtensionHostPage = custom
    ? {
        kind: 'file',
        hostname,
        pathname,
        pageRoot: custom.pageRoot,
        absolutePath: custom.absolutePath,
        bytes: custom.bytes,
        matchesBoundUrl,
      }
    : { kind: 'built-in', hostname, pathname, matchesBoundUrl }
  return {
    surfacePath: custom?.surfacePath ?? CONTENT_SCRIPT_BUILTIN_HOST_PATH,
    candidate: { hostPage, stops, pinnedHashes },
  }
}

/** Keeps the first candidate error unless a later candidate raised a specific refusal (e.g. `world: "MAIN"`) over a plain `STOP_FILE_NOT_LOADED`. */
function pickCandidateError(current: unknown, next: unknown): unknown {
  if (current === undefined) return next
  if (!isSpecificCandidateError(current) && isSpecificCandidateError(next))
    return next
  return current
}

/** Tries each matching loopback candidate in order and returns every candidate that resolves all declared stops so binding can fall back to the next host if a candidate cannot bind an eligible port. */
async function resolveLoopbackCandidates(options: {
  candidates: readonly {
    hostname: LoopbackHostname
    entries: ExtensionContentScriptEntry[]
  }[]
  pathname: string
  custom: Awaited<ReturnType<typeof resolveCustomHostPage>> | undefined
  configuration: ChromeExtensionConfiguration
  source: ExtensionSource
  manifest: ExtensionManifest
  extensionId: string
}): Promise<{
  surfacePath: string
  candidates: ResolvedExtensionHostCandidate[]
}> {
  let bestError: unknown
  let surfacePath =
    options.custom?.surfacePath ?? CONTENT_SCRIPT_BUILTIN_HOST_PATH
  const resolvedCandidates: ResolvedExtensionHostCandidate[] = []
  for (const candidate of options.candidates) {
    try {
      const stops = await resolveCandidateStops({
        configuration: options.configuration,
        source: options.source,
        manifest: options.manifest,
        extensionId: options.extensionId,
        entries: candidate.entries,
      })
      assertNoDuplicateResolvedStops(stops)
      const stopProviderGroups = await findStopProviderEntries({
        configuration: options.configuration,
        source: options.source,
        manifest: options.manifest,
        extensionId: options.extensionId,
        entries: candidate.entries,
      })
      const built = buildContentScriptHostCandidate(
        candidate.hostname,
        options.pathname,
        candidate.entries,
        stopProviderGroups,
        options.manifest.contentScripts,
        options.custom,
        stops,
        options.source.loadRoot,
        options.manifest.sha256,
      )
      surfacePath = built.surfacePath
      resolvedCandidates.push(built.candidate)
    } catch (error) {
      bestError = pickCandidateError(bestError, error)
    }
  }
  if (resolvedCandidates.length > 0)
    return { surfacePath, candidates: resolvedCandidates }
  throw bestError
}

/** Evaluates `127.0.0.1` then `localhost` against the full stop list, keeping every valid loopback candidate in priority order so bind-time fallback can advance to the next host if needed. */
async function resolveContentScriptSurfaceAndStops(options: {
  repositoryRoot: string
  configuration: ChromeExtensionConfiguration
  source: ExtensionSource
  manifest: ExtensionManifest
  extensionId: string
}): Promise<{
  surfacePath: string
  candidates: ResolvedExtensionHostCandidate[]
}> {
  const { repositoryRoot, configuration, source, manifest, extensionId } =
    options
  if (configuration.surface.kind !== 'content-script')
    throw new StudyError(
      'INVALID_CONFIGURATION',
      'Expected content-script surface.',
    )
  const custom =
    configuration.surface.pagePath === undefined
      ? undefined
      : await resolveCustomHostPage(
          repositoryRoot,
          configuration.surface.pagePath,
          'configuration.surface.pagePath',
        )
  const pathname = custom?.pathname ?? '/index.html'
  const candidates = hostPageCandidates(manifest, pathname, configuration)
  return resolveLoopbackCandidates({
    candidates,
    pathname,
    custom,
    configuration,
    source,
    manifest,
    extensionId,
  })
}

/** Builds the finalized declaration for a `content-script` surface from its resolved loopback candidates. */
async function resolveContentScriptDeclaration(options: {
  repositoryRoot: string
  configuration: ChromeExtensionConfiguration
  source: ExtensionSource
  manifest: ExtensionManifest
  extensionId: string
}): Promise<ResolvedExtensionDeclaration> {
  const { configuration, source, manifest, extensionId } = options
  const resolved = await resolveContentScriptSurfaceAndStops(options)
  const primary = resolved.candidates[0]!
  return {
    ...resolvedCommon(
      configuration,
      source,
      manifest,
      extensionId,
      primary.stops,
    ),
    surface: { kind: 'content-script', path: resolved.surfacePath },
    hostPage: primary.hostPage,
    ...(resolved.candidates.length > 1
      ? { hostCandidates: resolved.candidates }
      : {}),
    pinnedHashes: primary.pinnedHashes,
  }
}

/**
 * Runs every pre-launch check of a chrome-extension run in a fixed order and returns what the launch, the debugger and the executor need.
 * Order: the extension source (duplicate stops, extension root and, for an adapter that builds, the build), link walk, manifest (readable, V3), declared surfaces, permissions, surface page, then each stop in declaration order, checked by the source (confinement, line, static load or source map, inline script, bundled rule). The first refusal is thrown. Pins the SHA-256 of the manifest, the surface page and every stop file.
 * The manifest, the surface, the static loads and the link walk run on the source's load root; the stops resolve through the source; the repository identity stays on the repository root.
 * Called by the chrome-extension start after {@link parseChromeExtensionConfiguration}.
 * @param options.repositoryRoot - The opened repository's canonical path.
 * @param options.configuration - The parsed configuration.
 * @param options.source - The prepared extension source; the run passes one it built before arming its preparation bound. Absent, {@link prepareExtensionSource} makes it (an unpacked extension needs nothing else).
 * @returns The resolved run (see {@link ResolvedExtensionRun}); indexes are 1-based.
 * @throws `StudyError` with `STOP_DUPLICATE`, `INVALID_CONFIGURATION`, `EXTENSION_BUILD_UNSUPPORTED`, `EXTENSION_BUILD_FAILED`, `EXTENSION_LINK_OUTSIDE`, `MANIFEST_UNREADABLE`, `MANIFEST_NOT_V3`, `MANIFEST_SURFACE_MISSING`, `PERMISSIONS_NEED_ACKNOWLEDGEMENT`, `STOP_FILE_NOT_LOADED` or `BUNDLED_EXTENSION_UNSUPPORTED`.
 * @example
 * const run = await resolveChromeExtensionRun({ repositoryRoot: '/repo', configuration })
 * run.surfaceUrl // => 'chrome-extension://kgdak…/popup/popup.html'
 */
export async function resolveChromeExtensionRun({
  server,
  ...options
}: ExtensionToResolve & {
  /** The extension's own server, checked before a build ({@link resolveExtensionServer}). */
  server?: ResolvedExtensionServer
}): Promise<ResolvedExtensionDeclaration> {
  const declaration = await resolveExtensionItself(options)
  if (server === undefined) return declaration
  // A file that both sides load has one breakpoint on a line, and only one side can show it.
  for (const stop of server.stops)
    for (const other of declaration.stops)
      if (other.absolutePath === stop.absolutePath && other.line === stop.line)
        throw new StudyError(
          'STOP_DUPLICATE',
          `Stops ${other.index} and ${stop.index} are one line that the extension and its server both run; a second run shows the other side.`,
        )
  return {
    ...declaration,
    server,
    pinnedHashes: {
      ...declaration.pinnedHashes,
      ...pinHashes(stopHashes(server.stops)),
    },
  }
}

/** What {@link resolveExtensionItself} looks at. */
type ExtensionToResolve = {
  repositoryRoot: string
  configuration: ChromeExtensionConfiguration
  source?: ExtensionSource
}

/** The id that Chrome gives the extension: its manifest's key decides it, otherwise the folder's canonical path. @example extensionIdOf({ ...manifest, key: undefined }, '/repo/ext') // => 'abcdefghijklmnopabcdefghijklmnop' */
function extensionIdOf(
  { key }: Awaited<ReturnType<typeof readExtensionManifest>>,
  root: string,
): string {
  return key === undefined
    ? chromeExtensionIdFromPath(root)
    : chromeExtensionIdFromKey(key)
}

/** Checks everything of a declaration that belongs to the extension; its server is checked by itself. Called by {@link resolveChromeExtensionRun}. */
async function resolveExtensionItself(
  options: ExtensionToResolve,
): Promise<ResolvedExtensionDeclaration> {
  const { repositoryRoot, configuration } = options
  const source =
    options.source ??
    (await prepareExtensionSource({ repositoryRoot, configuration }))
  const root = source.loadRoot
  // Nothing Chrome serves may link out of the repository; WXT's build lies outside it, in the run's private folder, and may not link out of itself.
  await assertExtensionLinksInside(
    source.adapter === 'wxt-build' ? root : repositoryRoot,
    root,
  )
  const manifest = await readExtensionManifest(root)
  assertManifestDeclaresSurfaces(configuration, manifest)
  assertPermissionsAcknowledged(manifest, configuration.acknowledgedPermissions)
  const extensionId = extensionIdOf(manifest, root)
  if (configuration.surface.kind === 'content-script') {
    return resolveContentScriptDeclaration({
      repositoryRoot,
      configuration,
      source,
      manifest,
      extensionId,
    })
  }
  const surface = await resolveSurfacePage(configuration, manifest, root)
  const environment: ExtensionStopEnvironment = {
    extensionId,
    manifest,
    surfaceHtml: surface.absolutePath,
  }
  // Read before the stops, so an unreadable surface is named before a stop that depends on it.
  const surfaceBytes = await readFileOrRefuse(
    surface.absolutePath,
    surface.path,
    'configuration.surface.path',
  )
  const stops: ResolvedExtensionStop[] = []
  // Sequential, so the first failing stop is always the same one.
  for (const { stop, position } of browserStopsOf(configuration))
    stops.push(await source.resolveStop(stop, position, environment))
  // The names may differ while the files are the same (link alias, case variant): compare the resolved paths.
  assertNoDuplicateResolvedStops(stops)
  const tab = await resolvePopupTab(repositoryRoot, configuration)
  return {
    ...resolvedCommon(configuration, source, manifest, extensionId, stops),
    ...(tab === undefined ? {} : { tab }),
    surface: { kind: surface.kind, path: surface.path },
    // Written as Chrome writes it, since the run finds its page by this address.
    surfaceUrl: new URL(
      surface.suffix,
      extensionFileUrl(surface.path, extensionId),
    ).href,
    pinnedHashes: pinHashes([
      [join(root, 'manifest.json'), manifest.sha256],
      [surface.absolutePath, sha256(surfaceBytes)],
      ...stopHashes(stops),
      ...(tab?.hostPage.kind === 'file' ? pageHashes(tab.hostPage) : []),
    ]),
  }
}
