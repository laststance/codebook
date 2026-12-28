import type {
  LARAVEL_ADAPTER,
  OPERATIONS_REPOSITORY_BROWSER_ADAPTERS,
  ViteSetupStep,
} from './constants'
import type { DevServerDeclaration } from './devServerDeclarationSchema'
import type { BundleSource } from './repositoryBundle'
import type { RepositoryConfiguration } from './repositoryConfigSchemas'
import type { PortCheckOptions } from './utils/assertDevelopmentPortFree'
import type { DevelopmentLockIdentity } from './utils/assertDevelopmentWorkspace'
import type { NextPagesDiscoveryCache } from './utils/createNextPagesDiscoveryCache'
import type { launchDevelopmentServer } from './utils/launchDevelopmentServer'
import type {
  FrozenLibraryBuild,
  WorkspaceLibrary,
} from './utils/libraryBuildStop'
import type { LoadedModuleName } from './utils/moduleLoadedInOtherCase'
import type { DeclaredDevelopmentPort } from './utils/readDeclaredDevelopmentPort'
import type { DevelopmentServerLayer } from './utils/readDevelopmentBundle'
import type {
  ResolvedNextPackage,
  ResolvedPackage,
} from './utils/resolveNextPackage'
import type { ResolvedVitePackage } from './utils/resolveVitePackage'
import type { ReactScriptsLibraryStopInput } from './utils/sealReactScriptsLibraryStop'
import type { ViteLibraryModuleSource } from './utils/selectViteLibraryCandidate'
import type { PackedLibraryFiles } from './utils/servePackedLibraryFile'
import type { ViteLibraryModules } from './utils/viteLibraryModules'
import type { ViteImportRewriteVerifier } from './utils/viteModuleTransformEvidence'
import type {
  ViteLauncherLibraryOptions,
  ViteLibraryModulesCommand,
} from './viteLauncherProtocol'
import type { ViteLibraryPackedFacts } from './viteLibraryRefusals'

/** The name a repository-browser configuration gives its development server (`adapter`), the one key of {@link DevelopmentServerAdapter}. */
export type DevelopmentServerAdapterName =
  | (typeof OPERATIONS_REPOSITORY_BROWSER_ADAPTERS)[number]
  | typeof LARAVEL_ADAPTER

/** The owned development server a run started: the handle {@link ConfiguredBrowserRun} waits on, inspects and closes. */
export type DevelopmentApp = ReturnType<typeof launchDevelopmentServer>

/** What {@link DevelopmentServerAdapter.start} needs from the run that starts the server. */
export type DevelopmentServerStart = {
  /** The app's package root (the opened repository root for a root app; the canonical `packageRoot` folder for a nested Next or Vite app). */
  workspace: string
  /** The package a Next run resolved ({@link resolveNextPackage}): the launch runs its verified executable with `workspace` as its working folder. Absent for a Vite run. */
  nextPackage?: ResolvedNextPackage
  /** The Vite app a nested Vite run resolved ({@link resolveVitePackage}), or the application of a `laravel-dev` run ({@link resolveLaravelPackage}): the launcher runs with `workspace` (the app folder) as its root and working folder. Absent for a root Vite run and for a Next run. */
  vitePackage?: ResolvedVitePackage
  /** The react-scripts app a `react-scripts-dev` run resolved ({@link resolveReactScriptsPackage}): the server runs with `workspace` (the app folder) as its working folder. Absent for every other run. */
  reactScriptsPackage?: ResolvedPackage
  /** The Expo app an `expo-web-dev` run resolved ({@link resolveExpoWebPackage}): the CLI runs with `workspace` (the app folder) as its working folder. Absent for every other run. */
  expoWebPackage?: ResolvedPackage
  /** The page folder a `static-page` run resolved ({@link resolveStaticPagePackage}): the static server serves it. Absent for every other run. */
  staticPagePackage?: ResolvedPackage
  /** The checked-out library a Vite run serves from its packed copy (the library route): the owned launcher redirects the app's imports of it, and the run's private Vite cache (`<privateFolder>/vite-cache`) passes the settings check. Absent for every other run. */
  viteLibrary?: ViteLauncherLibraryOptions
  /** A `react-scripts-dev` run that declares `library` (API 1.35): the generated preload the owned `start.js` runs with `node --require`, written into the run's private folder before the server starts. Absent for every other run. */
  reactScriptsLibrary?: { preloadPath: string }
  /** A `next-dev-webpack` run that declares `library` (API 1.36): the generated preload the owned Next server runs with `node --require`, written into the run's private folder before the server starts. Absent for every other run. */
  nextLibrary?: { preloadPath: string }
  /** A `next-dev-webpack` run that declares `reverseProxy` (API 1.40): the port to start on instead of the dev script's, and the identity preload and secret the proof relies on ({@link NextLaunchOptions.identity}). Absent for every other run. */
  reverseProxy?: {
    upstreamPort: number
    identity: { preloadPath: string; secret: string }
  }
  /** A library run only: builds and packs the checked-out library into the run's private folder and writes the anchor file. The Vite launcher calls it between the facts and the listen, after the blockers were found absent; it throws the build's own `LIBRARY_BUILD_*` error. The optional signal ends when the launcher exits during the build, so the build is cancelled. */
  prepareLibrary?: (signal?: AbortSignal) => Promise<void>
  /** What the run declares about its own start (API 1.63; `vite-dev` and `react-scripts-dev` only): the command that stands in for a wrapping start script, and environment variables. */
  devServer?: DevServerDeclaration
  /** The configured entry path of the run (`/` when none): an `expo-web-dev` run asks Metro's entry page there to find the bundle. */
  entryPath?: string
  /** The Node executable of the run (`Codebook: Node Executable`). */
  node: string
  /** Appends to the run's evidence journal. */
  record: (type: string, detail?: unknown) => unknown
  /** Whether the native server inspector is requested (Next server stops only). */
  inspectServer: boolean
  /** Ends the start when the run is cancelled. */
  signal: AbortSignal
  /** Throws when the run is no longer alive; called between steps, as the run does. */
  alive: () => void
  /** Refuses the start when the declared port is taken ({@link assertDevelopmentPortFree}); `refuse` words the refusal for an adapter other than Next. */
  assertPortFree: (
    declared: DeclaredDevelopmentPort,
    refuse?: PortCheckOptions['refuse'],
  ) => Promise<void>
  /** Names the setup step reached (`resolving the Vite config`, `starting Vite`), so a setup-deadline refusal can say where it stopped. */
  onStep: (step: ViteSetupStep) => void
  /** Reports where the port was declared, once known, for the run resource. */
  onDeclaredPort: (declared: DeclaredDevelopmentPort) => void
  /** Reports how the start differs from the project's own start script ({@link describeDevServerStart}), before the server exists, so a failed start says it too. */
  onStartNotes?: (notes: readonly string[]) => void
  /** Hands the started server to the run the moment it exists, so cleanup closes it even when a later step fails. */
  onApp: (app: DevelopmentApp) => void
  /** Masks values the shared redaction leaves in the server output the run journals and quotes (cookie, query and secret-named values); a Next run in a workspace with a Pages folder passes {@link maskNextServerOutput}. The Vite adapter has its own mask and ignores it. */
  outputMask?: (text: string) => string
}

/** What a react-scripts library stop is sealed through: the library (its package name, real checked-out folder and repository-relative folder), its real packed copy and the Example's folder, which a refusal names. */
export type ReactScriptsLibraryStopSeal = ReactScriptsLibraryStopInput & {
  /** The checked-out library's real folder; the stop is read below it. */
  libraryRoot: string
  /** The library's repository-relative folder (`"."` for the repository root). */
  libraryRootRelative: string
}

/** What a `static-page` library stop is sealed through: the library, the Example's page folder, the packed copy and the files the redirect serves from it. */
export type StaticPageLibraryStopSeal = {
  packageName: string
  examplePackageRoot: string
  packedRoot: string
  /** The checked-out library's real folder; the stop is read below it. */
  libraryRoot: string
  /** The library's repository-relative folder (`"."` for the repository root). */
  libraryRootRelative: string
  files: PackedLibraryFiles
}

/** What {@link DevelopmentServerAdapter.readBundle} needs to seal one declared stop. */
export type DevelopmentBundleRequest = {
  /** The opened repository's root (stop files and recorded sources are relative to it). */
  workspace: string
  /** The Next app the run resolved: its readers read the package root and match the stop by its package-relative path. Absent for a Vite run and for a caller with only a root app. */
  nextPackage?: ResolvedNextPackage
  /** The nested Vite app or the Laravel application the run resolved: the seal reads the stop in the app folder under the stop's package-relative path. Absent for a root Vite run and for a Next run. */
  vitePackage?: ResolvedVitePackage
  /** The react-scripts app a `react-scripts-dev` run resolved: the seal reads the stop in the app folder under the stop's package-relative path. Absent for every other run. */
  reactScriptsPackage?: ResolvedPackage
  /** The Expo app an `expo-web-dev` run resolved: the seal reads the stop in the app folder under the stop's package-relative path. Absent for every other run. */
  expoWebPackage?: ResolvedPackage
  /** The page folder a `static-page` run resolved: the seal reads the stop in it under the stop's package-relative path. Absent for every other run. */
  staticPagePackage?: ResolvedPackage
  /** Set for a browser stop of a `static-page` library run whose file lies in the checked-out library: the stop is sealed against the packed build the redirect serves ({@link sealStaticPageLibraryStop}). Absent for every other stop. */
  staticPageLibraryStop?: StaticPageLibraryStopSeal
  /** Set for a browser stop of a react-scripts library run whose file lies in the checked-out library outside the app: the stop is sealed through the packed build ({@link sealReactScriptsLibraryStop}) instead of being refused as outside the app. Absent for every other stop. */
  reactScriptsLibraryStop?: ReactScriptsLibraryStopSeal
  source: RepositoryConfiguration['source']
  /** The last line of the stop's citation, up to which a stop declared on a line with no mapped position is requested at the first mapped position after it ({@link resolveArmedPlace}); a Pages server stop's seal checks that line's client mapping too ({@link sealPagesServerStop}). */
  citationEndLine: number
  signal: AbortSignal
  entryPath: string
  /** `server-action` is a Next server stop (sealed as the `(action-browser)` module, else the `(rsc)` module of the entry route's server chunk; in a workspace library of a nested App Router app as the library's `(rsc)` module in source terms; in a Pages run as the `(pages-dir-node)` module of the page's server compile or its server chunks); a browser stop is sealed from the code the page loads. */
  execution: 'browser' | 'server-action'
  /** The owned origin the ready server reported (`http://127.0.0.1:<port>`). */
  ownedOrigin: string
  /** Appends to the run's evidence journal. */
  record: (type: string, detail?: unknown) => unknown
  /** The Pages route a Next run on the Pages path resolved, its entry page's own source (workspace-relative), and the run's one discovery cache; a browser stop is then sealed from the page's entry chunks ({@link readPagesDevelopmentBundle}) and a server stop from the page's server build ({@link sealPagesServerStop}). Absent for every other run. */
  nextRoute?: {
    route: string
    entrySource: string
    cache: NextPagesDiscoveryCache
  }
  /** Set for a server stop in a workspace library: the frozen build the stop is sealed through ({@link sealLibraryStop}) instead of the stop file's own module. Absent for every other stop. */
  library?: LibraryStopSealInput
  /** Set for a browser stop of a nested Vite run in a workspace library the app reaches: the library and the page generation's served modules the stop is sealed through ({@link sealViteLibraryStop}) instead of the app's own module. Absent for every other stop. */
  viteLibrary?: ViteLibraryStopSealInput
  /** Launcher IPC verifier for `vite-dev` direct plain-JS import-rewrite sealing; absent for every other adapter. */
  verifyViteImportRewrite?: ViteImportRewriteVerifier
  /** The name the page loaded the stop's file under when it differs from the file's own in letter case ({@link moduleLoadedInOtherCase}); absent for every other seal. */
  viteLoadedAs?: LoadedModuleName
}

/** What the Vite library seal needs besides the stop: the detected library and the generation's module source. */
type ViteLibraryStopSealInput = {
  library: WorkspaceLibrary
  /** Set for a stop in the checked-out library of a run that built and packed it: the library's `realFolder` is then the packed copy, and a refusal names the packed build. */
  packed?: ViteLibraryPackedFacts
  /** The launcher's walk and the served modules of this library for the current page generation. */
  moduleSource: ViteLibraryModuleSource
  /** True when a standalone `appType: "custom"` Vite readiness GET already ran custom middleware before sealing. */
  customEntryRan?: boolean
}

/** What the library seal needs besides the stop: the frozen build, the app's package root (repository-relative) and the real repository root. */
export type LibraryStopSealInput = {
  frozen: FrozenLibraryBuild
  packageRootRelative: string
  /** The real (symlink-free) repository root the built files are named below. */
  realRoot: string
  /** Set for a stop (browser or server) of a nested App Router app: the stop is sealed in source terms ({@link sealAppLibraryStop}), from the client chunks for a browser stop and the `(rsc)` modules of the server compile for a server stop. Absent for a Pages stop. */
  appBrowser?: AppBrowserLibrarySealInput
}

/** What the App Router library seal (either participant) needs beyond the frozen build. */
export type AppBrowserLibrarySealInput = {
  /** For each frozen build flavour's built path, the paths the app's map may name for the stop file ({@link appResolvedPathsOf}). */
  appResolvedPaths: Readonly<Record<string, readonly string[]>>
  /** The checked-out stop file's absolute real path, which the sealed bundle and the browser's map override lead to. */
  sourceRealPath: string
  /** The checked-out stop file's text, equal to the accepted hash. */
  sourceText: string
  /** The run's discovery cache for App Router library seals. */
  cache: NextPagesDiscoveryCache
}

/** The sealed module of one stop with what the discovery measured, as {@link readDevelopmentBundle} returns it. */
export type DevelopmentBundle = {
  bundle: BundleSource
  discovery: unknown
  /** The webpack layer a Next server stop was sealed from (`action-browser` first, else `rsc`; `pages-dir-node` in a Pages run); absent for a browser stop and for a Vite run. */
  layer?: DevelopmentServerLayer
  /** What the seal could not establish and accepted anyway, journaled as `seal.evidence`: `client-mapping-unverified` for a server stop on a line of the entry page's own module whose client mapping the scan could not read to its end. Absent otherwise. */
  evidence?: 'client-mapping-unverified'
  /** Set for a library stop: the repository-relative built file whose module the bundle holds (the bundle is in built terms). */
  libraryBuiltPath?: string
}

/** The js-debug launch fields that depend on how the development server serves its modules. */
type BrowserDebugFields = {
  webRoot: string
  sourceMaps: true
  sourceMapPathOverrides?: Record<string, string>
  perScriptSourcemaps?: 'yes'
  /** Maps a URL prefix the server serves to a folder on disk (`/@fs/` to `/` for a Vite workspace library served outside the app's root). */
  pathMapping?: Record<string, string>
}

/**
 * How one development server starts, is sealed and is debugged: a concrete record per adapter, not a plugin system.
 *
 * Why it exists: {@link ConfiguredBrowserRun} serves every `adapter` value of a repository-browser configuration through the same preparation, and only these steps differ between a Next webpack server and a Vite server.
 * Called by {@link ConfiguredBrowserRun} during preparation and parsed-script matching; selected by the configuration's `adapter`.
 */
export interface DevelopmentServerAdapter {
  readonly name: DevelopmentServerAdapterName
  /** Refuses a workspace that lacks the adapter's prerequisites, before any process starts. */
  assertWorkspace(
    workspace: string,
    node: string,
    signal: AbortSignal,
    nextPackage?: ResolvedNextPackage,
    vitePackage?: ResolvedVitePackage,
    reactScriptsPackage?: ResolvedPackage,
    expoWebPackage?: ResolvedPackage,
    staticPagePackage?: ResolvedPackage,
    entryPath?: string,
    devServer?: DevServerDeclaration,
  ): Promise<void>
  /** Starts the owned server on the project's own port and returns it with that port. */
  start(request: DevelopmentServerStart): Promise<{
    app: DevelopmentApp
    port: number
    /** Where the page is opened when another server than this one serves it: a `laravel-dev` run's PHP, while `port` stays the one its modules come from. Absent when the started server serves both. */
    page?: { origin: string }
    /** The Vite version the launcher reported from the resolved `vite/package.json` (Vite only). */
    viteVersion?: string
    /** The Expo SDK version the CLI reported from the resolved `expo/package.json` (Expo only). */
    expoVersion?: string
    /** True when the started Vite server resolved `appType: "custom"`, so readiness runs custom middleware via GET `entryPath`. Vite only. */
    customAppType?: boolean
    /** Masks the values the start learned (dev-script assignments and env-file values) in text the run keeps, such as a sealed module; the mask reads its values at call time. Vite only. */
    maskText?: (text: string) => string
    /** Masks only the env-file and script values, with no secret-shape redaction, in the sealed module text and map a run keeps: project code can hold credential-shaped literals that are not env values. Vite only. */
    maskModuleText?: (text: string) => string
  }>
  /** Reads the identity of the dev lock the started server owns, in the build folder of `nextPackage`; only Next has one. */
  readOwnedLock(
    workspace: string,
    nextPackage?: ResolvedNextPackage,
  ): Promise<DevelopmentLockIdentity | undefined>
  /**
   * Waits until the server has finished work that would reload the page by itself (Vite's dependency optimizer); Next has none and returns at once.
   * Called by the run before each quiet window of the page, bounded by `timeoutMs` and `signal`.
   */
  waitForServerSettled(
    app: DevelopmentApp,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<void>
  /** Seals the module one declared stop runs in. */
  readBundle(request: DevelopmentBundleRequest): Promise<DevelopmentBundle>
  /**
   * Asks the owned server which modules of one library folder the page reaches from its entry modules (Vite's client graph, inside the launcher); only Vite has it.
   * Called by the run once per page generation for a library stop.
   */
  walkLibraryModules?(
    app: DevelopmentApp,
    request: Omit<ViteLibraryModulesCommand, 'type' | 'requestId'>,
    signal: AbortSignal,
  ): Promise<ViteLibraryModules>
  /** The js-debug launch fields of the browser that opens the app; `libraryOverrides` are exact `sourceMapPathOverrides` entries for browser stops in workspace libraries of a nested App Router app (the Next adapter adds them, others ignore them). */
  browserDebugFields(
    workspace: string,
    libraryOverrides?: Readonly<Record<string, string>>,
  ): BrowserDebugFields
  /** Tells whether a script URL a runtime announced is the sealed module's address. */
  isScriptOfModule(sealedUrl: string, announcedUrl: string): boolean
}
