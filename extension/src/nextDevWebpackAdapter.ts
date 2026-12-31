import { lstat } from 'node:fs/promises'
import { join } from 'node:path'

import {
  NEXT_BROWSER_SOURCE_MAP_LOCATIONS,
  NEXT_DEBUG_IMPORT_URL,
  NEXT_MODULE_SOURCE_PATTERN,
  REVERSE_PROXY_PORT_SOURCE,
  NAME_THE_PAGE_RULE,
} from './constants'
import type {
  DevelopmentBundle,
  DevelopmentBundleRequest,
  DevelopmentServerAdapter,
} from './developmentServerAdapter'
import { nextRefusal, PAGES_STOP_REFUSAL_DETAILS } from './nextRefusals'
import { assertDevelopmentWorkspace } from './utils/assertDevelopmentWorkspace'
import { refuseViteMisroute } from './utils/assessViteWorkspace'
import { isAnnouncedScriptOf } from './utils/isAnnouncedScriptOf'
import { launchDevelopmentServer } from './utils/launchDevelopmentServer'
import { nextBundlerOfApp } from './utils/nextBundlerOf'
import { nextServedChunkFetcher } from './utils/nextServedChunkFetcher'
import { readDeclaredDevelopmentPort } from './utils/readDeclaredDevelopmentPort'
import { readDevelopmentBundle } from './utils/readDevelopmentBundle'
import { readPagesDevelopmentBundle } from './utils/readPagesDevelopmentBundle'
import { readNextInstallation } from './utils/readRepositoryAdapterReadiness'
import { redactNextEntryPath } from './utils/redactNextEntryPath'
import {
  assertNextPackageUnchanged,
  rootNextPackage,
} from './utils/resolveNextPackage'
import { sealAppLibraryStop } from './utils/sealAppLibraryStop'
import { sealLibraryStop } from './utils/sealLibraryStop'
import { sealPagesServerStop } from './utils/sealPagesServerStop'

/**
 * Seals one browser stop of a Next Pages run from the chunks the page loads at start, before the browser opens, so the debugger binds it when the page's scripts are parsed.
 *
 * Why it exists: a Pages page has no App client-reference manifest, so the App seal ({@link readDevelopmentBundle}) cannot find its modules; the page's and `_app`'s entry chunks hold them. Called by the Next adapter's `readBundle` when the request carries the Pages route; the run's one discovery cache is shared by its stops, and a listed chunk with no file is read from the owned server ({@link nextServedChunkFetcher}).
 * @param request - The stop's seal request.
 * @param nextRoute - The resolved Pages route and the run's discovery cache.
 * @returns The sealed module and what its discovery measured.
 * @throws `NEXT_STOP_NOT_SEALED` when no entry chunk holds the module (a module loaded later, for example through `next/dynamic`); the seal's own failures unchanged.
 * @example
 * await readNextPagesStopBundle(request, { route: '/', cache }) // => { bundle: { scriptUrl: 'webpack-internal:///(pages-dir-browser)/./src/pages/index.tsx', … }, discovery: { … } }
 */
async function readNextPagesStopBundle(
  request: DevelopmentBundleRequest,
  nextRoute: NonNullable<DevelopmentBundleRequest['nextRoute']>,
): Promise<DevelopmentBundle> {
  const sealed = await readPagesDevelopmentBundle({
    workspace: request.workspace,
    nextPackage: request.nextPackage,
    selected: request.source,
    route: nextRoute.route,
    signal: request.signal,
    cache: nextRoute.cache,
    fetchChunk: nextServedChunkFetcher(request.ownedOrigin),
  })
  if (sealed.kind === 'sealed')
    return { bundle: sealed.bundle, discovery: sealed.discovery }
  throw nextRefusal(
    'NEXT_STOP_NOT_SEALED',
    `${request.source.path} is not in the code the page ${redactNextEntryPath(sealed.route)} loads at start; a module loaded later (for example through next/dynamic) cannot be sealed before input. ${NAME_THE_PAGE_RULE}`,
    { details: PAGES_STOP_REFUSAL_DETAILS },
  )
}

/** Seals a workspace-library stop of a nested Next App Router or Pages Router run when `request.library` and `request.nextPackage` apply; returns `undefined` for ordinary app stops. */
function readNextLibraryStopBundle(
  request: DevelopmentBundleRequest,
): Promise<DevelopmentBundle> | undefined {
  const { nextRoute, library, nextPackage } = request
  if (!library || !nextPackage) return undefined
  if (!nextRoute) {
    if (!library.appBrowser) return undefined
    return sealAppLibraryStop({
      layer: request.execution === 'browser' ? 'app-pages-browser' : 'rsc',
      nextPackage,
      library,
      appBrowser: library.appBrowser,
      entryPath: request.entryPath ?? '/',
      signal: request.signal,
    })
  }
  return sealLibraryStop({
    nextPackage,
    library,
    route: nextRoute.route,
    layer:
      request.execution === 'browser' ? 'pages-dir-browser' : 'pages-dir-node',
    fetchChunk: nextServedChunkFetcher(request.ownedOrigin),
    signal: request.signal,
    cache: nextRoute.cache,
  })
}

/** Seals an ordinary (non-library) Next Pages server-action, Pages browser, or App Router stop. */
function readNextOrdinaryStopBundle(
  request: DevelopmentBundleRequest,
): Promise<DevelopmentBundle> {
  const { nextRoute } = request
  if (nextRoute && request.execution === 'server-action')
    return sealPagesServerStop({
      workspace: request.workspace,
      nextPackage: request.nextPackage,
      selected: request.source,
      citationEndLine: request.citationEndLine,
      route: nextRoute.route,
      entrySource: nextRoute.entrySource,
      signal: request.signal,
      cache: nextRoute.cache,
      fetchChunk: nextServedChunkFetcher(request.ownedOrigin),
    })
  return nextRoute
    ? readNextPagesStopBundle(request, nextRoute)
    : readDevelopmentBundle(
        request.workspace,
        request.source,
        request.signal,
        request.entryPath,
        request.execution,
        request.nextPackage,
      )
}

/**
 * The Next development server behind {@link DevelopmentServerAdapter}: workspace check, port reading, launch, sealing from the development build and webpack source-map paths; a browser stop of a Pages run is sealed from the page's entry chunks ({@link readNextPagesStopBundle}) and a server stop of a Pages run from the page's server build ({@link sealPagesServerStop}).
 * Selected by `developmentServerAdapterOf` for `adapter: "next-dev-webpack"`.
 */
export const NEXT_DEV_WEBPACK_ADAPTER: DevelopmentServerAdapter = {
  name: 'next-dev-webpack',
  async assertWorkspace(workspace, _node, signal, nextPackage) {
    try {
      await assertDevelopmentWorkspace(
        workspace,
        signal,
        undefined,
        nextPackage?.nextFolder,
        nextPackage?.buildFolder,
      )
    } catch (error) {
      // A Vite app without Next is told which adapter to use instead of "install Next".
      await refuseViteMisroute(workspace)
      throw error
    }
  },
  async start(request) {
    // A saved session's server has no resolved package; its Next is the workspace's own.
    const nextPackage =
      request.nextPackage ?? rootNextPackage(request.workspace)
    // The launch re-checks the package root and the executable by real path: the folder may have changed since the preflight.
    if (!nextPackage.isRoot) await assertNextPackageUnchanged(nextPackage)
    // A run settled its bundler before; a sign-in declares no run, so it takes the one of the application.
    const { option } =
      nextPackage.nextBundler ??
      (await nextBundlerOfApp(
        nextPackage,
        (
          await readNextInstallation(
            nextPackage.packageRoot,
            nextPackage.nextFolder,
          )
        ).version,
      ))
    // A `reverseProxy` run starts the server on the declared upstream port; every other run reads the project's own port.
    const declaredPort = request.reverseProxy
      ? {
          port: request.reverseProxy.upstreamPort,
          source: REVERSE_PROXY_PORT_SOURCE,
        }
      : await readDeclaredDevelopmentPort(request.workspace)
    request.onDeclaredPort(declaredPort)
    await request.assertPortFree(declaredPort)
    request.alive()
    const app = launchDevelopmentServer(
      request.workspace,
      request.node,
      request.record,
      request.inspectServer,
      declaredPort.port,
      undefined,
      request.outputMask,
      nextPackage.nextExecutable,
      {
        // A server a debugger attaches to opens its inspector and runs with V8's baseline compiler off, so a stop inside a callback pauses; a server nobody debugs starts as the learner's own does.
        debugImport: request.inspectServer ? NEXT_DEBUG_IMPORT_URL : undefined,
        bundlerOption: option,
        ...(request.nextLibrary
          ? { preloadPath: request.nextLibrary.preloadPath }
          : {}),
        ...(request.reverseProxy
          ? { identity: request.reverseProxy.identity }
          : {}),
      },
    )
    request.onApp(app)
    return { app, port: declaredPort.port }
  },
  // Next has no dependency optimizer that reloads the page by itself.
  waitForServerSettled: async () => undefined,
  async readOwnedLock(workspace, nextPackage) {
    const buildFolder =
      nextPackage?.buildFolder ?? rootNextPackage(workspace).buildFolder
    // The lock's identity is read with exact numbers: a file id can be larger than a number holds exactly. An earlier Next writes none.
    const path = join(workspace, buildFolder, 'lock')
    const developmentLock = await lstat(path, { bigint: true }).catch(
      (error) => {
        if (error.code === 'ENOENT') return undefined
        throw error
      },
    )
    if (developmentLock?.isFile() && !developmentLock.isSymbolicLink())
      return { path, dev: developmentLock.dev, ino: developmentLock.ino }
    return undefined
  },
  readBundle: (request) =>
    readNextLibraryStopBundle(request) ?? readNextOrdinaryStopBundle(request),
  browserDebugFields: (workspace, libraryOverrides = {}) => ({
    webRoot: workspace,
    sourceMaps: true,
    // Exact keys only: one per library stop file of an App Router app, beside the app's own wildcard.
    sourceMapPathOverrides: {
      [NEXT_MODULE_SOURCE_PATTERN]: `${workspace}/*`,
      ...libraryOverrides,
    },
    // React's copies of Server Components stay unmapped in the page: their maps come from the server a server stop holds (F2).
    resolveSourceMapLocations: [...NEXT_BROWSER_SOURCE_MAP_LOCATIONS],
  }),
  // The page's debugger announces a library module with its dot segments resolved, which drops the layer and the climb out of the app.
  isScriptOfModule: (sealedUrl, announcedUrl) =>
    isAnnouncedScriptOf(sealedUrl, announcedUrl),
}
