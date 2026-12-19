import { realpath } from 'node:fs/promises'
import { dirname, join, posix, relative, resolve } from 'node:path'

import type { ChromeExtensionConfiguration } from './chromeExtensionConfigSchemas'
import type {
  ResolvedExtensionClick,
  ResolvedExtensionDeclaration,
  ResolvedExtensionHostPage,
  ResolvedExtensionStop,
} from './chromeExtensionContracts'
import { CONTENT_SCRIPT_BUILTIN_HOST_PATH } from './constants'
import { StudyError } from './errors'
import {
  prepareExtensionSource,
  type ExtensionSource,
  type ExtensionStopEnvironment,
} from './extensionSource'
import { sha256 } from './runtimeSupport/utils/sha256'
import { assertExtensionLinksInside } from './utils/assertExtensionLinksInside'
import {
  chromeExtensionIdFromKey,
  chromeExtensionIdFromPath,
} from './utils/chromeExtensionId'
import { matchingContentScriptEntries } from './utils/chromeMatchPattern'
import { extensionFileUrl } from './utils/extensionFileUrl'
import { extensionPermissionsNeedingAcknowledgement } from './utils/extensionPermissionsNeedingAcknowledgement'
import { isInsideFolder } from './utils/isInsideFolder'
import {
  readExtensionManifest,
  type ExtensionContentScriptEntry,
  type ExtensionManifest,
} from './utils/readExtensionManifest'
import { readFileOrRefuse } from './utils/readFileOrRefuse'
import { resolveExtensionFile } from './utils/resolveExtensionFile'
import { hasDotSegment } from './utils/startStaticPageServer'

/**
 * Refuses two stops that resolve to the same real file, line and context although they were written differently (a link alias or a case variant).
 * @throws `STOP_DUPLICATE` with the declared 1-based indexes.
 */
function assertNoDuplicateResolvedStops(
  stops: readonly ResolvedExtensionStop[],
): void {
  const firstSeen = new Map<string, number>()
  for (const stop of stops) {
    const key = `${stop.context}\u0000${stop.line}\u0000${stop.absolutePath}`
    const earlier = firstSeen.get(key)
    if (earlier !== undefined)
      throw new StudyError(
        'STOP_DUPLICATE',
        `Stops ${earlier} and ${stop.index} are the same.`,
      )
    firstSeen.set(key, stop.index)
  }
}

/**
 * Refuses a manifest that lacks what the declared surface or stops need.
 * @throws `MANIFEST_SURFACE_MISSING` for a popup surface without `action.default_popup`, or a service-worker stop without `background.service_worker`.
 */
function assertManifestDeclaresSurfaces(
  configuration: ChromeExtensionConfiguration,
  manifest: ExtensionManifest,
): void {
  if (
    configuration.surface.kind === 'popup' &&
    manifest.popupPath === undefined
  )
    throw new StudyError(
      'MANIFEST_SURFACE_MISSING',
      'The manifest declares no popup.',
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
 * Refuses a manifest whose reaching-out permissions are not acknowledged exactly (ER5).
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

/** Resolves the surface page's real path from the configuration or the manifest's popup. */
async function resolveSurfacePage(
  configuration: ChromeExtensionConfiguration,
  manifest: ExtensionManifest,
  extensionRoot: string,
): Promise<{ kind: 'popup' | 'page'; path: string; absolutePath: string }> {
  const { surface } = configuration
  const isPage = surface.kind === 'page'
  const path = isPage ? surface.path : (manifest.popupPath ?? '')
  const absolutePath = await resolveExtensionFile({
    extensionRoot,
    relativePath: path,
    field: isPage
      ? 'configuration.surface.path'
      : "The manifest's action.default_popup",
    code: isPage ? 'INVALID_CONFIGURATION' : 'MANIFEST_SURFACE_MISSING',
  })
  return {
    kind: isPage ? 'page' : 'popup',
    path: posix.normalize(path),
    absolutePath,
  }
}

/** Adds the 1-based index and the click kind default to each declared action. */
function resolveClicks(
  configuration: ChromeExtensionConfiguration,
): ResolvedExtensionClick[] {
  return configuration.clicks.map((click, position): ResolvedExtensionClick => {
    if (click.kind === 'reload') {
      return {
        index: position + 1,
        title: click.title,
        kind: 'reload',
        ...(click.dialog === undefined ? {} : { dialog: click.dialog }),
        inputs: [],
      }
    }
    return {
      index: position + 1,
      title: click.title,
      selector: click.selector,
      kind: click.kind,
      ...(click.dialog === undefined ? {} : { dialog: click.dialog }),
      inputs: click.inputs ?? [],
    }
  })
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
      'configuration.surface.pagePath must be a repository-relative path without dot segments.',
    )
  }
  const canonicalRepo = await realpath(repositoryRoot).catch(
    () => repositoryRoot,
  )
  const absolutePath = await resolveExtensionFile({
    extensionRoot: canonicalRepo,
    relativePath: normalized,
    field: 'configuration.surface.pagePath',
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
      'configuration.surface.pagePath must resolve inside its declared repository directory without hidden dot segments.',
    )
  }
  const bytes = await readFileOrRefuse(
    absolutePath,
    normalized,
    'configuration.surface.pagePath',
  )
  return {
    surfacePath: normalized,
    pathname: encodeHostPathname(normalized),
    pageRoot: declaredDir,
    absolutePath,
    bytes,
  }
}

/** Finds loopback hosts (`127.0.0.1`, then `localhost`) whose matching content-script entries inject into `pathname`. */
function matchingLoopbackCandidates(
  manifest: ExtensionManifest,
  pathname: string,
): {
  hostname: '127.0.0.1' | 'localhost'
  entries: ExtensionContentScriptEntry[]
}[] {
  const candidates: {
    hostname: '127.0.0.1' | 'localhost'
    entries: ExtensionContentScriptEntry[]
  }[] = []
  for (const hostname of ['127.0.0.1', 'localhost'] as const) {
    const entries = matchingContentScriptEntries(
      manifest.contentScripts,
      new URL(`http://${hostname}:1${pathname}`),
      'ephemeral',
    )
    if (entries.length > 0) candidates.push({ hostname, entries })
  }
  return candidates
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
  for (const [position, stop] of options.configuration.stops.entries())
    stops.push(await options.source.resolveStop(stop, position, environment))
  return stops
}

/** Prefers specific refusals (`world: "MAIN"`, `all_frames`, bundled, conflicting map) over an unrelated host's plain `STOP_FILE_NOT_LOADED`. */
function isSpecificCandidateError(error: unknown): boolean {
  if (!(error instanceof StudyError)) return false
  if (error.code !== 'STOP_FILE_NOT_LOADED') return true
  const reason = error.details?.reason ?? error.details?.cause
  return reason !== undefined && reason !== 'not-listed'
}

/** Checks whether every declared stop resolves against `entries` without mutating state. */
async function stopsResolveWithEntries(options: {
  configuration: ChromeExtensionConfiguration
  source: ExtensionSource
  manifest: ExtensionManifest
  extensionId: string
  entries: readonly ExtensionContentScriptEntry[]
}): Promise<boolean> {
  if (options.entries.length === 0) return false
  const environment: ExtensionStopEnvironment = {
    extensionId: options.extensionId,
    manifest: options.manifest,
    contentScriptPaths: [...new Set(options.entries.flatMap((e) => e.js))],
  }
  try {
    for (const [position, stop] of options.configuration.stops.entries())
      await options.source.resolveStop(stop, position, environment)
    return true
  } catch {
    return false
  }
}

/** Identifies the subset of preflight-matched entries required so a port-specific optional entry (e.g. `include_globs` on one dev port) does not block binding another ephemeral port. */
async function findRequiredContentScriptEntries(options: {
  configuration: ChromeExtensionConfiguration
  source: ExtensionSource
  manifest: ExtensionManifest
  extensionId: string
  entries: readonly ExtensionContentScriptEntry[]
}): Promise<ExtensionContentScriptEntry[]> {
  if (options.entries.length <= 1) return [...options.entries]
  const required: ExtensionContentScriptEntry[] = []
  for (const entry of options.entries) {
    // Entries without globs match every ephemeral port of the selected host unconditionally.
    if (entry.includeGlobs.length === 0 && entry.excludeGlobs.length === 0)
      continue
    const without = options.entries.filter((candidate) => candidate !== entry)
    if (!(await stopsResolveWithEntries({ ...options, entries: without })))
      required.push(entry)
  }
  return required
}

/** Builds the resolved host page descriptor and extra pinned hashes for one selected loopback candidate. */
function buildContentScriptHostResult(
  hostname: '127.0.0.1' | 'localhost',
  pathname: string,
  entries: readonly ExtensionContentScriptEntry[],
  requiredEntries: readonly ExtensionContentScriptEntry[],
  allEntries: readonly ExtensionContentScriptEntry[],
  custom: Awaited<ReturnType<typeof resolveCustomHostPage>> | undefined,
  stops: ResolvedExtensionStop[],
): {
  surfacePath: string
  hostPage: ResolvedExtensionHostPage
  stops: ResolvedExtensionStop[]
  extraPinnedHashes: Record<string, string>
} {
  const verifiedSet = new Set(entries)
  // Validate the actual bound URL against preflight-verified supported entries and required stop entries, without requiring optional port-specific dev entries to match.
  const matchesBoundUrl = (url: URL): boolean => {
    const matched = matchingContentScriptEntries(allEntries, url, 'exact')
    return (
      matched.length > 0 &&
      matched.every((entry) => verifiedSet.has(entry)) &&
      requiredEntries.every((entry) => matched.includes(entry))
    )
  }
  if (!custom) {
    return {
      surfacePath: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      hostPage: { kind: 'built-in', hostname, pathname, matchesBoundUrl },
      stops,
      extraPinnedHashes: {},
    }
  }
  return {
    surfacePath: custom.surfacePath,
    hostPage: {
      kind: 'file',
      hostname,
      pathname,
      pageRoot: custom.pageRoot,
      absolutePath: custom.absolutePath,
      bytes: custom.bytes,
      matchesBoundUrl,
    },
    stops,
    extraPinnedHashes: { [custom.absolutePath]: sha256(custom.bytes) },
  }
}

/** Keeps the first candidate error unless a later candidate raised a specific refusal (e.g. `world: "MAIN"`) over a plain `STOP_FILE_NOT_LOADED`. */
function pickCandidateError(current: unknown, next: unknown): unknown {
  if (current === undefined) return next
  if (!isSpecificCandidateError(current) && isSpecificCandidateError(next))
    return next
  return current
}

/** Tries each matching loopback candidate in order and returns the first that resolves every declared stop. */
async function resolveLoopbackCandidates(options: {
  candidates: readonly {
    hostname: '127.0.0.1' | 'localhost'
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
  hostPage: ResolvedExtensionHostPage
  stops: ResolvedExtensionStop[]
  extraPinnedHashes: Record<string, string>
}> {
  let bestError: unknown
  for (const candidate of options.candidates) {
    try {
      const stops = await resolveCandidateStops({
        configuration: options.configuration,
        source: options.source,
        manifest: options.manifest,
        extensionId: options.extensionId,
        entries: candidate.entries,
      })
      const requiredEntries = await findRequiredContentScriptEntries({
        configuration: options.configuration,
        source: options.source,
        manifest: options.manifest,
        extensionId: options.extensionId,
        entries: candidate.entries,
      })
      return buildContentScriptHostResult(
        candidate.hostname,
        options.pathname,
        candidate.entries,
        requiredEntries,
        options.manifest.contentScripts,
        options.custom,
        stops,
      )
    } catch (error) {
      bestError = pickCandidateError(bestError, error)
    }
  }
  throw bestError
}

/** Evaluates `127.0.0.1` then `localhost` against the full stop list, picking the first loopback host whose matching content-script entries resolve every declared stop. */
async function resolveContentScriptSurfaceAndStops(options: {
  repositoryRoot: string
  configuration: ChromeExtensionConfiguration
  source: ExtensionSource
  manifest: ExtensionManifest
  extensionId: string
}): Promise<{
  surfacePath: string
  hostPage: ResolvedExtensionHostPage
  stops: ResolvedExtensionStop[]
  extraPinnedHashes: Record<string, string>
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
        )
  const pathname = custom?.pathname ?? '/index.html'
  const candidates = matchingLoopbackCandidates(manifest, pathname)
  if (candidates.length === 0) {
    throw new StudyError(
      'MANIFEST_SURFACE_MISSING',
      'The manifest declares no content script that matches a local loopback page (http://127.0.0.1/* or http://localhost/*) on an ephemeral port.',
    )
  }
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

/**
 * Runs every pre-launch check of a chrome-extension run in a fixed order and returns what the launch, the debugger and the executor need.
 * Order: the extension source (duplicate stops, extension root and, for `wxt-build`, the build), link walk (ER6), manifest (readable, V3), declared surfaces, permissions (ER5), surface page, then each stop in declaration order, checked by the source (confinement, line, static load or source map, inline script, bundled rule). The first refusal is thrown. Pins the SHA-256 of the manifest, the surface page and every stop file (ER20).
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
export async function resolveChromeExtensionRun(options: {
  repositoryRoot: string
  configuration: ChromeExtensionConfiguration
  source?: ExtensionSource
}): Promise<ResolvedExtensionDeclaration> {
  const { repositoryRoot, configuration } = options
  const source =
    options.source ??
    (await prepareExtensionSource({ repositoryRoot, configuration }))
  const root = source.loadRoot
  // The walk's confinement is the load root: nothing Chrome serves may link out of it (for an unpacked extension it is the repository, as before).
  await assertExtensionLinksInside(
    source.adapter === 'wxt-build' ? root : repositoryRoot,
    root,
  )
  const manifest = await readExtensionManifest(root)
  assertManifestDeclaresSurfaces(configuration, manifest)
  assertPermissionsAcknowledged(manifest, configuration.acknowledgedPermissions)
  // A manifest key decides the id; otherwise Chrome derives it from the canonical path.
  const extensionId =
    manifest.key === undefined
      ? chromeExtensionIdFromPath(root)
      : chromeExtensionIdFromKey(manifest.key)
  if (configuration.surface.kind === 'content-script') {
    const resolved = await resolveContentScriptSurfaceAndStops({
      repositoryRoot,
      configuration,
      source,
      manifest,
      extensionId,
    })
    assertNoDuplicateResolvedStops(resolved.stops)
    return {
      root,
      ...(source.build === undefined ? {} : { build: source.build }),
      extensionId,
      manifestName: manifest.name,
      manifestVersion: manifest.version,
      permissions: manifest.permissions,
      hostPermissions: manifest.hostPermissions,
      surface: { kind: 'content-script', path: resolved.surfacePath },
      hostPage: resolved.hostPage,
      ...(manifest.workerPath === undefined
        ? {}
        : { workerPath: manifest.workerPath }),
      stops: resolved.stops,
      clicks: resolveClicks(configuration),
      seed: {
        bookmarks: configuration.seed.bookmarks ?? [],
        storage: configuration.seed.storage ?? {},
      },
      observe: configuration.observe,
      pinnedHashes: {
        [join(root, 'manifest.json')]: manifest.sha256,
        ...resolved.extraPinnedHashes,
        ...Object.fromEntries(
          resolved.stops.map((stop) => [stop.absolutePath, stop.sha256]),
        ),
      },
    }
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
  for (const [position, stop] of configuration.stops.entries())
    stops.push(await source.resolveStop(stop, position, environment))
  // The names may differ while the files are the same (link alias, case variant): compare the resolved paths.
  assertNoDuplicateResolvedStops(stops)
  return {
    root,
    ...(source.build === undefined ? {} : { build: source.build }),
    extensionId,
    manifestName: manifest.name,
    manifestVersion: manifest.version,
    permissions: manifest.permissions,
    hostPermissions: manifest.hostPermissions,
    surface: { kind: surface.kind, path: surface.path },
    surfaceUrl: extensionFileUrl(surface.path, extensionId).href,
    ...(manifest.workerPath === undefined
      ? {}
      : { workerPath: manifest.workerPath }),
    stops,
    clicks: resolveClicks(configuration),
    seed: {
      bookmarks: configuration.seed.bookmarks ?? [],
      storage: configuration.seed.storage ?? {},
    },
    observe: configuration.observe,
    pinnedHashes: {
      [join(root, 'manifest.json')]: manifest.sha256,
      [surface.absolutePath]: sha256(surfaceBytes),
      ...Object.fromEntries(
        stops.map((stop) => [stop.absolutePath, stop.sha256]),
      ),
    },
  }
}
