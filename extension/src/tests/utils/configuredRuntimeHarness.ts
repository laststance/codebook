import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, posix, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'

import type { DebugSession, DebugSessionOptions } from 'vscode'

import type { ConfiguredBrowserRun } from '../../configuredBrowserRun'
import type { LaravelRunParts } from '../../configuredBrowserRun/laravelRunParts'
import { configuredDefinitionSchema } from '../../configuredStudySchemas'
import {
  CROSS_RUNTIME_CONFIG_VERSION,
  PAGE_PAINT_ENTRIES_EXPRESSION,
  SECRET_FRAME_OBSERVER_GLOBAL,
  REPOSITORY_LITERAL_LIMIT_CHARS,
} from '../../constants'
import type { DevelopmentServerAdapter } from '../../developmentServerAdapter'
import { StudyError } from '../../errors'
import type * as OwnedRepositoryBreakpointModule from '../../ownedRepositoryBreakpoint'
import type { BundleSource } from '../../repositoryBundle'
import type {
  RepositoryConfiguration,
  RepositoryOperation,
} from '../../repositoryConfigSchemas'
import type { ReverseProxyDependencies } from '../../reverseProxyGate'
import type { Participant, RuntimeControl } from '../../runtime'
import type { ViewportRecordingObserver } from '../../runtimeSupport/browserViewport'
import type { ProfileLeft } from '../../runtimeSupport/hostBrowser'
import type {
  AppCookieKind,
  SavedSessionRunLease,
  SignInRequiredReason,
} from '../../runtimeSupport/savedSessionTypes'
import {
  WITHHOLD_REASON_OF_VERDICT,
  type SecretFrameGate,
  type SecretFrameVerdict,
  type SecretFrameWithholdReason,
} from '../../runtimeSupport/secretFrameGate'
import { CdpRequestTimeoutError } from '../../runtimeSupport/utils/cdpRequestTimeoutError'
import { describeWithheldImage } from '../../runtimeSupport/utils/describeWithheldImage'
import type { PageSize } from '../../runtimeSupport/utils/pageMetricsOf'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { UnpaintedApplicationError } from '../../runtimeSupport/utils/unpaintedApplicationError'
import { WaitTimeoutError } from '../../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import { citationContext } from '../../utils/citationContext'
import { clientComponentRefusal } from '../../utils/clientComponentRefusal'
import { configuredDomExpression } from '../../utils/configuredDomExpression'
import { configuredScrollExpression } from '../../utils/configuredScrollExpression'
import {
  createBundleVerifier,
  isChangedOriginalError,
} from '../../utils/createBundleVerifier'
import type { NextPagesDiscoveryCache } from '../../utils/createNextPagesDiscoveryCache'
import {
  describeNextEntryResponse,
  type NextEntryResponse,
} from '../../utils/describeNextEntryResponse'
import type { PressFocusDescription } from '../../utils/describePressFocus'
import { maskEnvValues, maskKnownValues } from '../../utils/maskKnownValues'
import {
  readinessOutcomeOfError,
  type ReadinessObserver,
} from '../../utils/readinessEntryRecord'
import { NEXT_PAGES_STATE_EXPRESSION } from '../../utils/readNextPagesState'
import { readPagesDevelopmentBundle } from '../../utils/readPagesDevelopmentBundle'
import type { startIpv6LoopbackForwarder } from '../../utils/startIpv6LoopbackForwarder'
import * as viteDevAdapter from '../../viteDevAdapter'
import type { ViteLibraryRouteDependencies } from '../../viteLibraryRoute'

import {
  answerBreakLocationRequest,
  type BreakLocationRange,
  type GeneratedPlace,
  type ScriptPlace,
} from './breakLocationsInRange'
import { commandAsWritten } from './commandAsWritten'
import { createConfiguredStudy } from './createConfiguredStudy'
import { createManualClock } from './createManualClock'
import { createSourceBoundWaitHold } from './createSourceBoundWaitHold'
import { debuggerPausedEvent } from './debuggerPausedEvent'
import { defer } from './defer'
import { fakePageContext, type FakePageElement } from './fakePageContext'
import type { libraryFixture } from './libraryBuildHarness'
import { loadBrowserRun } from './loadBrowserRun'
import {
  loadConstantsWith,
  type RuntimeConstantOverrides,
} from './loadConstantsWith'
import { loadModule } from './loadModule'
import { writeDecoyNextApp, writeNestedPackage } from './nestedNextWorkspace'
import {
  NESTED_VITE_LIBRARY_BUILT_PATH,
  servedViteLibraryModule,
  writeNestedViteLibrary,
  writeNestedVitePackage,
} from './nestedViteWorkspace'
import {
  writeNextPagesWorkspace,
  type NextPagesHarnessOptions,
  type NextPagesPageState,
} from './nextPagesWorkspace'
import { repositoryHarness } from './repositoryHarness'
import { createServerParticipant } from './serverRenderParticipant'
import { sourceBreakpointRequest } from './sourceBreakpointRequest'
import { startViteLibraryServer } from './viteLibraryServer'
import { withExpoStandIns } from './withExpoStandIns'

/** What the owned page reports for a condition that does not hold; `textDifference` is left open so a test can send a value the run must refuse. */
interface BeforeFailure {
  conditionIndex?: number
  reason: string
  textDifference?: string
  /** The page's control counts, sent with a missing click target. */
  candidates?: { button: number; link: number; field: number }
}

/**
 * Names the webpack layer a scripted server stop is sealed at: `rsc`, `api-node` (a Pages API route) or `action-browser` (the default).
 * @param seal - The harness option `serverSeal`.
 * @returns The layer in the module address `webpack-internal:///(<layer>)/./<path>`.
 * @example serverLayerOf('api-node') // => 'api-node'
 */
function serverLayerOf(seal: string | undefined): string {
  return seal === 'rsc' || seal === 'api-node' ? seal : 'action-browser'
}

/** What the stand-in page reports of one control a version 3 operation names; a control without an entry is an ordinary text input. */
export interface FakeControl {
  tagName?: 'input' | 'textarea' | 'select'
  /** The `<input type>`; `text` by default. */
  type?: string
  /** The type the secret frame gate's in-page observer finds on the control, when it differs from `type`. */
  observedType?: string
  name?: string
  id?: string
  autocomplete?: string
  /** A `<select multiple>`. */
  multiple?: boolean
  /** The options of a select. */
  options?: { value: string; disabled?: boolean }[]
}

/**
 * Writes the workspace library of a Vite library stop and starts the loopback server that serves it, for {@link configuredRuntimeHarness}.
 * @param input - The repository and app folders, the library source text and whether the app's link to the library is left out.
 * @returns The server, the served module text, and the served path of the library module (without a query).
 * @example const library = await stageViteLibrary({ repositoryDirectory, packageDirectory, sourceText })
 */
async function stageViteLibrary(input: {
  repositoryDirectory: string
  packageDirectory: string
  sourceText: string
  mappings: string
  unlinked?: boolean
}) {
  const servedModule = servedViteLibraryModule(
    input.sourceText,
    'const nextTheme = "dark";',
    input.mappings,
  )
  await writeNestedViteLibrary({
    repositoryDirectory: input.repositoryDirectory,
    packageDirectory: input.packageDirectory,
    sourceText: input.sourceText,
    servedModule,
    linked: !input.unlinked,
  })
  const realRepository = await realpath(input.repositoryDirectory)
  const moduleRoute = `/@fs${realRepository}/${NESTED_VITE_LIBRARY_BUILT_PATH}`
  const server = await startViteLibraryServer(moduleRoute, servedModule)
  return { server, servedModule, moduleRoute }
}

/** What a run answers itself on `[::1]`, by the path of a request. */
type AnswerOfListener = NonNullable<
  NonNullable<Parameters<typeof startIpv6LoopbackForwarder>[1]>['answerOf']
>

/** What the stand-in page reports of a key's recipient unless a test says otherwise: the focused body, which is no text entry. */
const DEFAULT_PRESS_FOCUS: PressFocusDescription = {
  ready: true,
  tagName: 'body',
  type: '',
  name: '',
  id: '',
  autocomplete: '',
  isTextEntry: false,
  isInFrame: false,
  isFocused: true,
}
/** The source of a fixture that gives none: one statement on line 1 and an empty line 2, declared with `var` so that the stop on line 1, which requires value:nextTheme, stays on its declared line. */
const FIXTURE_SOURCE = 'var nextTheme = "dark";\n'
/** The commands Chrome sends a page's renderer on its IO channel (`ShouldSendOnIO`, content/browser/devtools/devtools_session.cc): the only renderer commands it answers while a document navigation waits for its response. */
const CHROME_IO_CHANNEL_METHODS = new Set([
  'Debugger.getPossibleBreakpoints',
  'Debugger.getScriptSource',
  'Debugger.getStackTrace',
  'Debugger.pause',
  'Debugger.removeBreakpoint',
  'Debugger.resume',
  'Debugger.setBreakpoint',
  'Debugger.setBreakpointByUrl',
  'Debugger.setBreakpointsActive',
  'Emulation.setScriptExecutionDisabled',
  'Page.crash',
  'Performance.getMetrics',
  'Runtime.terminateExecution',
])

/**
 * Moves the first cited source of a configured study, and the stop declared in it, to another workspace-relative path, keeping its text and hash.
 * @param reference - The study {@link createConfiguredStudy} made; changed in place.
 * @param path - The new path, such as `src/pages/api/hello.ts`.
 * @example relocateFirstSource(reference, 'src/pages/_document.tsx')
 */
function relocateFirstSource(
  reference: ReturnType<typeof createConfiguredStudy>,
  path: string,
): void {
  const descriptor = reference.descriptor!
  reference.configuration.source.path = path
  descriptor.anchors[0]!.path = path
  descriptor.sources[0]!.path = path
  descriptor.citationContext = citationContext(descriptor.anchors)
}

/**
 * Moves every cited source of a configured study into a package folder below the repository root, keeping text and hash, as the repository-relative paths of a nested Next app read.
 * @param reference - The study {@link createConfiguredStudy} made; changed in place.
 * @param packageRoot - The repository-relative package folder.
 * @example nestSources(reference, 'examples/web') // src/theme.ts becomes examples/web/src/theme.ts
 */
function nestSources(
  reference: ReturnType<typeof createConfiguredStudy>,
  packageRoot: string,
): void {
  const descriptor = reference.descriptor!
  reference.configuration.source.path = `${packageRoot}/${reference.configuration.source.path}`
  for (const anchor of descriptor.anchors)
    anchor.path = `${packageRoot}/${anchor.path}`
  for (const source of descriptor.sources)
    source.path = `${packageRoot}/${source.path}`
  descriptor.citationContext = citationContext(descriptor.anchors)
}

/** The harness {@link configuredRuntimeHarness} builds. @example const harness: ConfiguredRuntimeHarness = await configuredRuntimeHarness(context) */
export type ConfiguredRuntimeHarness = Awaited<
  ReturnType<typeof configuredRuntimeHarness>
>

/** Drives the product coordinator with real Git/source/evidence and controlled native protocol events, never claiming actual-editor proof. @example const harness = await configuredRuntimeHarness(context); await harness.run.prepare() */
export async function configuredRuntimeHarness(
  context: TestContext,
  control?: RuntimeControl,
  additionalStops: RepositoryConfiguration['additionalStops'] = [],
  options: {
    /** Declares the size of the run's page. */
    viewport?: PageSize
    /** Replaces the sealed map; by default generated 0:0 maps to source 1:1, and with additional stops generated 0:6 maps to 1:7 as well. */
    mappings?: string
    /** Replaces the declared before conditions, so a test can make a text or attribute condition the one that fails. */
    before?: RepositoryConfiguration['action']['before']
    /** Replaces the declared run-level after conditions, so a test can run the shape a quick start declares. */
    after?: RepositoryConfiguration['action']['after']
    /** Opts into a source the debugger can bind on another line than declared: the executed module is then the source text itself, so generated line n is source line n + 1 under a map such as 'AAAA;AACA'. */
    fixture?: {
      /** Replaces the one-statement source; its default (`var nextTheme = "dark";`) already has an empty line 2. */
      source?: string
      /** Last line of the first citation instead of line 1. */
      citationEndLine?: number
      /** Line the first stop is declared on instead of line 1. */
      declaredLine?: number
      /** Column the first stop is declared at instead of column 1. */
      declaredColumn?: number
    }
    /** Replaces runtime bounds in the run's own module and in the constants it reads ({@link loadConstantsWith}), so a test can make two bounds equal and see what depends on their values. The modules the run requires (the owned breakpoint, `waitUntil`) keep the real bounds. */
    runtimeConstants?: RuntimeConstantOverrides
    /** The stand-in browser closes without a failure and then names this profile folder as one it could not remove, as the real adapter does. */
    browserProfileLeft?: ProfileLeft
    /** How the stand-in `[::1]` forwarder starts: its own (default), absent on a host without IPv6 loopback, or refused because another process holds `[::1]`. */
    ipv6Loopback?: 'owned' | 'absent' | 'held'
    /** Makes the mocked port check refuse as a taken declared port does, so a test can prove what happens before it. */
    declaredPortTaken?: boolean
    /** Runs the configuration on the Vite adapter: its stand-in starts the stub server, serves the sealed module at its owned address and loads the entry page once. */
    adapter?: 'vite-dev' | 'expo-web-dev' | 'laravel-dev'
    /** Laravel's side of a `laravel-dev` run, made from the stand-in Vite adapter of this harness, and the origin PHP serves the page at; the page's modules stay at the stand-in Vite's. */
    laravel?: {
      pageOrigin: string
      partsOf: (vite: DevelopmentServerAdapter) => LaravelRunParts
      /** The status with which the application answers the browser's own load of the entry page; 200 by default. */
      pageStatus?: number
      /** Where the entry page sends the run's browser, when nobody answers there; the browser then shows its own error page. */
      pageLeadsTo?: string
      /** The value of the cookie that the browser sends with that load; none by default. */
      pageCookie?: string
    }
    /**
     * A version 3 `expo-web-dev` or `vite-dev` run that declares `apiServer` (Cycle 0099, 0100): the declaration retained in the configuration and the stand-in of the `ownedApiServer` module the run loads, so no API process starts ({@link apiServerRunHarness}). Only with `packageRoot`. The optional `vite` knob serves the Vite stand-in: the dev script's `--port` (`scriptPort`), the port the stand-in server listens on (`port`) and, when `declared` is set, the facts the launcher reports before Vite's own port check.
     */
    apiServer?: {
      declaration: {
        packageRoot: string
        entry: string
        port: number
        proxyPaths?: string[]
      }
      module: unknown
      vite?: {
        scriptPort?: number
        port?: number
        declared?: { port: number; source: string }
        /** Makes the mocked port check find the declared Vite port taken by this occupant, so the run's `refuse` path runs (the real check refuses only for a real listener). */
        occupant?: { reason: 'in-use' | 'not-permitted' }
        /** Makes the Vite stand-in's start throw this error after the facts, as an unsupported config, a config-load failure or a listen-time port race does. */
        startFailure?: Error
      }
    }
    /** Called with the scripted participant right after the run started the server debug session and before it selected it, so a test sends the API's entry pause at that moment. */
    onServerDebuggingStarted?: (
      participant: ReturnType<typeof createServerParticipant>,
    ) => void
    /** Called when the stand-in adapter starts the app, so a test orders the app's start against the API's. */
    onApplicationStart?: () => void
    /** Called when the Vite stand-in asserts the workspace, after the run read the stop sources and before the `apiServer` checks, so a test changes the repository at the one point a symbolic link can appear between the two (Cycle 0100). */
    onWorkspaceAsserted?: () => void | Promise<void>
    /** Makes the stand-in adapter's start fail with this message, as an app that cannot start does. */
    applicationStartFails?: string
    // pregate-literal: API_VERSION=1.34 the Vite library route was added at API 1.34 (its minimum), not the current API
    /** A nested Vite run that declares `library` (API 1.34): the declared folder and the route's seams (confirmation, checks, build, private folder), which a test fakes. The stand-in start then runs the build between the facts and the listen, as the real launcher start does. */
    libraryRoute?: {
      declared: string
      dependencies: ViteLibraryRouteDependencies
    }
    /** Makes the Vite stand-in refuse to seal with this sentence, as a missing served module does. */
    sealFailure?: string
    /** Gives the editor window a focus that `bringWindowToFront` changes, and starts it behind another window; the run then shows its page in the editor. */
    startsBehindAnotherWindow?: boolean
    /** The bundler that the application's own `dev` script names; webpack without it. On Turbopack nothing is sealed before the browser opens, and a test sends the scripts itself ({@link turbopackPageRun}). */
    bundler?: 'webpack' | 'turbopack'
    /** Makes the stand-in seal (the Vite served-module read, or the Next `.next/dev` read) never finish, as a server that stops answering does while a stop is sealed. */
    sealHangs?: boolean
    /** Makes the stand-in server seal answer as {@link readDevelopmentBundle} does for a Next server stop: the layer it sealed (`action-browser` or `rsc`), or the client-component refusal of a `'use client'` file's reference stub. */
    serverSeal?: 'action-browser' | 'rsc' | 'client-component' | 'api-node'
    /**
     * Gives a version 3 run its scripted Node participant (`harness.server`, see {@link createServerParticipant}): the stand-in server offers an inspector, the run attaches a `pwa-node` session and a second CDP channel, acknowledges the server stops' registrations, and a test sends the server's hits itself. Server stops are sealed at `(<serverSeal ?? 'action-browser'>)/./<path>`; `route` is the route the work store answers by default (`null`: unreadable). Without it a server stop's preparation ends after the seal, as before.
     */
    serverRuntime?: {
      route?: string | null
      /** The App paths manifest written to `.next/dev/server/app-paths-manifest.json` (manifest key to compiled page); by default one page for the entry path, such as `/reception/page`. */
      appPaths?: Record<string, string>
    }
    /**
     * Keeps the answer of every `Page.navigate` back, and the main frame's commit with it, until a test calls {@link answerNavigation}, as a pause before the response headers does (spike s05-preshell: answer and commit came after the continue). Only for a run opened with `serverRuntime`.
     */
    holdNavigation?: boolean
    /** Answers the `Page.navigate` of an operation that opens an address, once the test reported what the browser would. */
    openedAddress?(url: string): Promise<{
      frameId?: string
      loaderId?: string
      errorText?: string
      isDownload?: boolean
    }>
    /** Whether the declared result stands on the page before any input, as an entry that was made earlier does. */
    resultStands?: boolean
    /** The cookies the page's browser holds; the application's, unless one names another domain. */
    cookies?: {
      name: string
      value: string
      httpOnly?: boolean
      domain?: string
    }[]
    /**
     * With {@link holdNavigation}: while a `Page.navigate` is held, the page's channel also holds each `Runtime` and `Debugger` command Chrome sends to the renderer's main thread (every one outside {@link CHROME_IO_CHANNEL_METHODS}), and the renderer's `Page.getFrameTree` and `Page.createIsolatedWorld`, until the navigation is answered, as Chrome 154 does while a document navigation waits for its response (Cycle 0158 Task 24).
     */
    navigationHoldsRendererCommands?: boolean
    /**
     * Makes the main frame commit each `Page.navigate`'s document at once (its frame tree names the new loader) while what reports the commit reaches the run only when a test calls {@link reportLateCommit}: `'event'` answers the navigation at once with the frame and loader Chrome's answer names, and keeps the main frame's `Page.frameNavigated` back, as Cursor's page channel delivered it after the server's pause (Cycle 0170, run d79bd917: answered at 22,055 ms, paused at 22,069 ms); `'answer-and-event'` keeps the answer back too. Only for a run opened with `serverRuntime`.
     */
    lateCommitReport?: 'event' | 'answer-and-event'
    /** Gives the run module the test's own `Date` instead of its context's, so a test that mocks `Date.now` steps the wall clock the run reads too. */
    sharedDate?: boolean
    /** The path the main frame lands on after the nth `Page.navigate` of a saved-session run (zero-based), when it differs from `navigationLandsOn`; later navigations use `navigationLandsOn`. */
    navigationLandings?: string[]
    /** Replaces the declared inspections (default: the value of `nextTheme`), so a test can inspect a local such as a `cookies()` result. */
    inspections?: RepositoryConfiguration['inspections']
    /** Further locals the stand-in debugger holds at a stop beside `nextTheme`, by name, as the app's scope would (an object reads as the marker `{ type: 'object' }`, as in a real frame). */
    inspectionScope?: Record<string, unknown>
    /** Makes `document.readyState` read `loading` from the nth `Page.navigate` on (one-based), so the warm-up load of a saved-session run, which waits for `complete`, finishes before the armed entry load starts loading. */
    loadingFromNavigation?: number
    /** Called whenever the stand-in page is asked for a screenshot, so a test changes what the page shows between a capture and the re-read that follows it. */
    onScreenshot?: () => void
    /** What `document.readyState` answers from the start (default `complete`); an entry-render test starts with `loading` and calls `setDocumentReadyState('complete')` once the page may load. */
    documentReadyState?: 'loading' | 'complete'
    /** The executed module's text instead of the default one-statement module, such as a Vite module with an inlined env value. */
    moduleJavascript?: string
    /** Ends the executed server module's text with the `//# sourceURL=` comment webpack gives an evaluated module, so a script the run never saw parsed can be recognised by it at its first pause. */
    serverModuleSourceUrl?: boolean
    /** Seals the stop the way a real adapter does instead of returning the harness's own bundle: the stand-in `readBundle` returns what this returns, announces the sealed bundle's address and serves its JavaScript to the debugger. A sealed bundle's `limits` reach the run's verifier and source resources as they do for a real adapter. */
    sealBundle?: (
      request: Parameters<typeof viteDevAdapter.VITE_DEV_ADAPTER.readBundle>[0],
    ) => ReturnType<typeof viteDevAdapter.VITE_DEV_ADAPTER.readBundle>
    /** Makes the Vite stand-in report these values as the ones it masks in kept module text, as the launcher's env-file values are. */
    maskedValues?: string[]
    /** Names the executed module's source map lists (its `names`), such as an env value an inlined constant carries. */
    sourceMapNames?: string[]
    /** The variables of each scope of the paused page frame, innermost first, as V8 lists them (the first one is the paused function's own); a pause has no scopes without it. */
    pausedScopes?: readonly (readonly string[])[]
    /** The text the debugger reports for `nextTheme` (its variable and the declared inspection) instead of `dark`. */
    capturedValue?: string | number | boolean
    /** Further variables the debugger reports at a stop beside `nextTheme`, by name (such as a secret-named `sessionToken`), as the app's scope would hold. */
    extraVariables?: Record<string, string>
    /** Makes the Vite stand-in reload the page, serving changed module bytes, right after the entry page was requested and before the run waits for the page to settle. */
    reloadDuringEntryLoad?: boolean
    /** Runs the Next configuration in a workspace with a Pages folder: the stand-in server answers the structured entry check, the `.next/dev` build is written around the cited source, and the page reports `window.next.router` ({@link NextPagesHarnessOptions}). */
    nextPages?: NextPagesHarnessOptions
    /**
     * Stages a server stop in a workspace library ({@link libraryFixture}): called with the repository after it exists, it writes the library and its builds and gives the eval modules of the server compile. The debugger's frames, breakpoint file and script then name the built file, as js-debug reports Next's eval map (the built file's own map is not chained).
     */
    libraryStop?: ReturnType<typeof libraryFixture>
    /**
     * How the page announces a browser library stop's module. `resolved` (the default) is what js-debug's CDP channel sends a run (native C79-1 journal): the module address with its dot segments resolved, so `(pages-dir-browser)/../../packages/lib/build/modern/core.js` arrives as `packages/lib/build/modern/core.js`. `as-written` is the address the build wrote, as a direct CDP connection to Chrome reports it (E1).
     */
    browserLibraryAnnouncement?: 'resolved' | 'as-written'
    /** Moves the first cited source, and the stop declared in it, to this repository-relative path (such as a file under `src/pages`; with `packageRoot` a file inside that folder). */
    sourcePath?: string
    /**
     * Runs a nested Next app at this repository-relative folder (Issue 192), the one way to declare a nested package in this harness: the version 3 configuration (with `operations`) declares `packageRoot` last, the folder gets a `package.json` and a Next installation, the first cited source moves below it (unless `sourcePath` names one, which must then lie inside it), and with `nextPages` the Pages project (`.next/dev`, chunks) is written under it instead of at the repository root. Module ids Next prints name the package-relative path; stops keep their repository-relative path.
     */
    packageRoot?: string
    /**
     * Stages a workspace library a nested Vite app reaches (Cycle 0078): the first cited source moves to `packages/core/src/a.ts` outside the app, the library gets a build mapped to it and a link from the app, and a loopback server serves the entry page and the library module under `/@fs/`. A library stop is then sealed by the real Vite adapter from that server, while the debugger stays scripted; the stand-in launcher's walk lists the library module. Only with `adapter: "vite-dev"` and `packageRoot`.
     */
    viteLibrary?: {
      /** Leaves the page's scripts unannounced for the library module, as a module that only the operation loads (`import()` in a click handler) is. */
      lazy?: boolean
      /** Leaves the app's `node_modules` link to the library out, so the app does not reach it. */
      unlinked?: boolean
      /** Makes the stand-in launcher's walk list the library module twice (two served addresses with the same text), as a page that loads two copies of the file does. */
      listTwice?: boolean
    }
    /** Variations of the nested app declared by `packageRoot`. */
    packageApp?: {
      /** Writes a different Next app at the repository root: `pages/`, `app/`, `package.json` (another port and `dev` script), `node_modules/next` and `.next` whose contents differ from the package's, so a read of the wrong root yields another value. */
      decoyRoot?: boolean
      /** Where `node_modules/next` is installed: in the package folder (default) or hoisted to the repository root, as a workspace install does. */
      next?: 'package' | 'hoisted'
      /** Declares this value instead of `packageRoot` while the app lives in `packageRoot` (a symlinked alias inside the repository points at it). */
      declared?: string
      /** Leaves the cited sources at their repository-relative path outside the package folder, as a stop in a shared workspace package is. */
      stopsOutside?: boolean
      /** For a nested Vite app (`adapter: "vite-dev"`): the text of the app folder's `.env`. */
      envText?: string
    }
    /** Declares the first stop for this participant in a version 2 (cross-runtime) configuration, as a start that names `participant` does, or in a version 3 configuration when `operations` is given; only without additional stops in the version 2 form, whose form differs. */
    participant?: 'browser' | 'server'
    /** The configuration's initial inputs; the stand-in page has one editable control for each selector. */
    initialInputs?: RepositoryConfiguration['initialInputs']
    /** What the focus phase of an initial input reports about its control, by selector: type, name, id and autocomplete. */
    preparedControls?: Record<
      string,
      { type?: string; name?: string; id?: string; autocomplete?: string }
    >
    /** Makes the stand-in page never answer the text insert of an initial input, as a page whose reply is lost. */
    holdInputInsert?: boolean
    /** Makes the stand-in browser's end of the recording history wait until {@link releaseRecordingHistoryEnd} is called, as a drain of queued image verdicts that takes its whole bound. */
    holdRecordingHistoryEnd?: boolean
    /** Makes the stand-in browser's `recordCapture` ask the run's secret frame gate for its verdict, as the real browser does; a withheld image becomes a recording gap. Without it the stand-in keeps every image ('pass'). */
    consultSecretFrameGate?: boolean
    /** Says whether the stand-in page leaves the questions of the run's secret frame gate without an answer now, as Chrome does while the main frame waits for its next document; the question then fails as one that ran out of time. */
    isGateUnanswered?: () => boolean
    /** Makes the stand-in server's readiness check (`ready` and `readyEntry`) reject with this message, as a server that exits before it listens does. */
    launchFailure?: string
    /** Makes the stand-in server's `listening` wait take this long, as a Next start that listens late after the spawn. */
    listeningAfterMs?: number
    /** Makes the stand-in server's `assertRunning` throw this message, as a process that exited early with its output tail. */
    exitedWith?: string
    /** Says how the stand-in server ended by itself (`ownEnding`), read at each question; it still runs without it. */
    serverEnding?: () => string | undefined | Promise<string | undefined>
    /** Makes the stand-in server's structured entry check (`readyEntry`) never answer until the run is cancelled, as a first compile that is still running does. */
    entryHangs?: boolean
    /** Keeps the stand-in server's readiness request (`ready` and `readyEntry`) open after it was sent until a test calls `releaseReadiness`, as a request whose server code is paused at a module's first evaluation. */
    holdReadiness?: boolean
    /** Gives what the stand-in server has printed so far, read at each look. */
    serverOutput?: () => string
    /** Names the stop file by its real path (no symlink in it), as the preparation window and the seal of a real run do, so a macOS temporary folder under `/var` matches the `/private/var` path the run reads. */
    realSourceRoot?: boolean
    /** The HTTP status the stand-in server answers to the App readiness check (`ready`), 200 by default; any other status closes the readiness record with it and rejects with the launcher's own sentence, as `ready` does for an answer that is not OK. */
    readyAnswer?: number
    /**
     * Binds a stand-in saved-session store to the run, as `createRuntime` does for a version 3 run: `admission` is what the store answers (the saved session with a lease, or a fresh profile with the reason), `refuse` makes it throw a coded refusal instead, `refuseAtLaunch` makes the lease's last check at the launch throw one (a Chrome that took the folder meanwhile), and `appCookies` is the lease's cookie kind.
     * The stand-in browser then takes the lease like the real one (`prepareForLaunch` at launch, `recordBrowser` after it), and the page reports its navigations.
     */
    savedSession?: {
      admission: 'saved' | 'no-saved-session' | 'setup-not-finished'
      refuse?: StudyError
      refuseAtLaunch?: StudyError
      appCookies?: AppCookieKind
    }
    /** The structured answer of the stand-in server's entry check (`readyEntry`) for a version 3 run: the status and the `Location` it redirects to. */
    entryAnswer?: { status: number; location?: string }
    /** The origin the stand-in server reports as its own (default `http://127.0.0.1:4321`). */
    serverOrigin?: string
    /**
     * A version 3 `next-dev-webpack` run that declares `reverseProxy` (API 1.40; needs `operations`): the declaration retained in the configuration and the stand-ins of the gate's dependencies. By default the host resolves to `127.0.0.1`, the system certificates read, the proof and the browser check pass and the answering process is the stand-in server's; a test replaces any of them. The page then reports the declared origin as its own.
     */
    reverseProxy?: {
      declaration: { origin: string; upstreamPort: number }
      dependencies?: Partial<ReverseProxyDependencies>
    }
    /**
     * Moves the cited source `src/mode.ts` (the study's second anchor) to this repository-relative path and makes every additional stop declare that file, so one run can hold a stop in the first file and stops in a second one (such as a library browser stop beside a server stop in the app's own page). Only in a version 3 run with `operations`; by default every additional stop stays in the first file.
     */
    additionalStopFile?: string
    /** With `additionalStopFile`: that file's text, so stops can lie on lines of their own; the second source's single line by default. */
    additionalStopFileText?: string
    /** With `additionalStopFile`: the additional stops (0-based) declared in that file; the others stay in the first file. Default: every additional stop. */
    additionalStopFileStops?: number[]
    /** With `additionalStopFile` in a run of the Vite stand-in: the page has not loaded that file, as one that runs on the server only. It is sealed under an address of its own, which no script carries until {@link loadStopFile} is called. */
    isStopFileUnloaded?: boolean
    /** In a run of the Vite stand-in with `realSourceRoot`: the page loads the first stop's file under this repository-relative path, the file's own in other letters. As js-debug does, the stand-in adapter then names the page's frames by that path and binds a breakpoint set under it only (measured on macOS, js-debug 1.151). */
    pageLoadsFirstFileAs?: string
    /** The configuration's entry path (default: none, so `/`). */
    entryPath?: string
    /** Makes the stand-in browser's first `close` fail, as a close that could not confirm Chrome's exit does; the second succeeds. */
    closeFailsOnce?: boolean
    /** Makes the stand-in owned application's first `close` fail, as a server whose stop could not be confirmed; the second succeeds. */
    applicationCloseFailsOnce?: boolean
    /** Makes the stand-in page's first `Page.close` wait for this promise and then fail, as a page close that outlasts the close bound before it fails; later closes succeed. */
    firstCloseFailsAfter?: Promise<void>
    /** With `firstCloseFailsAfter`: called when the stand-in page's first `Page.close` starts, so a test waits for the close itself instead of for real time. */
    onFirstCloseStarted?: () => void
    /** Makes the stand-in page acknowledge `Page.close` but never report it detached, as a target Chrome keeps listed past the close bound. */
    pageStaysAfterClose?: boolean
    /** Makes the stand-in page acknowledge `Page.close`, report no detach and end the browser participant's debug session a turn later, as js-debug 1.140 does in a native run. */
    pageCloseEndsSession?: boolean
    /** Makes the stand-in browser's `close` settle only after the run stopped its debuggers, as a managed Chrome does: it exits only when the debugger session stops. */
    browserCloseWaitsForDebuggerStop?: boolean
    /** The path the stand-in page lands on after each `Page.navigate` of a saved-session run (default: the path asked for). */
    navigationLandsOn?: string
    /** How the application answers the saved session's browser: the status of the document, and its path when that is not the one the page then stands on. */
    entryDocument?: { status: number; path?: string }
    /** Makes the stand-in server's App verdict (`confirmAppEntry`) record its answer and then never settle until the run is cancelled, as a redirected root whose second request does not answer. */
    appEntryConfirmationHangs?: boolean
    /** Makes the stand-in page never answer a screenshot until the run is cancelled, so the run stays at the end of its setup, after the inputs were written. */
    holdScreenshot?: boolean
    /** The screenshot requests (counted from 1 over the run) the stand-in page leaves unanswered until the request's bound, as a page paused in the middle of a frame does: each fails with the client's timeout error. */
    timedOutScreenshots?: readonly number[]
    /** What the page drew last, with the time it arrived; nothing without it. */
    lastPicture?: () => { data: string; atMs: number }
    /** The capture phases whose picture the Application pane does not paint in time, as while the editor window is minimized. */
    unpaintedPhases?: readonly string[]
    /** What the stand-in page answers for its paint entries ({@link PAGE_PAINT_ENTRIES_EXPRESSION}): `[]` for a page that has drawn nothing yet, `'refused'` for a read that fails, `'unanswered'` for a read the page never answers (it fails at the client's bound). Unset, the read gets the answer of any other expression, which is no list. */
    pagePaints?: readonly string[] | 'refused' | 'unanswered'
    /** What becomes of the document a server stop's paint read is bound to: `'new-document'` makes the main frame hold another document from the first timed-out screenshot on, while the isolated world made before it still answers (so only the second identity read can tell); `'committed-before-first-read'` makes the main frame hold another document from the first `Page.getFrameTree` on, whose commit event has not reached the run yet, as a document whose response headers were in transit when the server paused commits during the inspection (so every later read names it); `'world-lost'` makes every read in an isolated world fail, as a world whose document went away does; `'world-refused'` makes `Page.createIsolatedWorld` fail; `'world-without-id'` makes `Page.createIsolatedWorld` answer without an `executionContextId`, as an incomplete answer of a debugger's proxy does; `'frame-tree-without-frame'` makes `Page.getFrameTree` answer `{}`, as another incomplete answer does. Unset, the document stays and its world answers. */
    paintReadDocument?:
      | 'new-document'
      | 'committed-before-first-read'
      | 'world-lost'
      | 'world-refused'
      | 'world-without-id'
      | 'frame-tree-without-frame'
    /** The form that the page answers with after a moment when it is asked for one that its news left out (`Network.getRequestPostData`); without it the page has none. */
    longFormBody?: string
    /** The body of every answer the page got (`Network.getResponseBody`); without it the page has none any more. */
    responseBody?: string
    /** Makes the stand-in page refuse `Network.enable` with this message, as an editor's page channel without the Network domain does; by default the page enables it. */
    networkEnableRefusal?: string
    /** How the stand-in page answers the flush before a pause's `pageRequests` fact (the run's only quiet `Performance.getMetrics`): `timed-out` fails it with the client's timeout error, as an answer later than its bound does; `refused` fails it with an error answer. By default it answers at once. */
    pageRequestFlush?: 'timed-out' | 'refused'
    /**
     * Runs a version 3 configuration of ordered operations instead of the single action: the first stop and each of `additionalStops` follow the operation `stopOperations` names (the first stop first). A stop's pause is reported inside the input of its operation, which the page answers only once the operation's last stop was continued, as a handler paused in the debugger does.
     */
    operations?: {
      /** The operations; an empty list omits the field from the configuration (allowed when every stop declares `afterOperation: 0`). */
      operations: RepositoryOperation[]
      stopOperations: number[]
      /** The `hold` each stop declares, the first stop first; a missing or undefined entry declares nothing (API 1.43). */
      stopHolds?: Array<'explain' | 'record' | undefined>
      /** The `page` each stop declares, the first stop first; a missing or undefined entry declares nothing (API 1.76). */
      stopPages?: Array<string | undefined>
      /** Whether the first stop declares the copy of its file that the project's proxy runs (API 1.77). */
      firstStopRunsIn?: 'proxy'
      /** The participant of each stop, the first stop first; by default the first is `options.participant ?? 'browser'` and every other stop is a browser stop. */
      stopParticipants?: Participant[]
      /** The controls the stand-in page reports, by selector. */
      controls?: Record<string, FakeControl>
      /** Selectors of text and choose operations that match nothing on the stand-in page, as a guessed one does. */
      missingControls?: readonly string[]
      /** Selectors whose text the page reads back differently after the insert, as a control that rewrites its value does. */
      failValueCheck?: string[]
      /** The reason the page gives when a text's value check fails, in place of the default; a page may quote what it holds. */
      failValueCheckReason?: string
      /** Selectors of native-value controls (number, select) whose page call applies nothing, as a select without the declared option does. */
      unappliedNativeValue?: string[]
      /** Makes the page's answer to resolving a control throw an error with this message, as a transport failure that quotes text does. */
      selectControlFailsWith?: string
      /**
       * How the stand-in page treats the keys of the version 3 `press` operations.
       * `holdOn` (default `keyUp`) keeps the answer of that key event open until the stop that follows was continued; `effectOn` is the event after which the press's own `after` conditions hold (default `keyup`, as the app listens); `dropKeys` makes the page ignore every key, so the `after` never holds; `focus` is what the page reports of the key's recipient (default: the body).
       */
      press?: {
        holdOn?: 'keyDown' | 'keyUp'
        effectOn?: 'keydown' | 'keyup'
        dropKeys?: boolean
        /** Makes the press's own `after` hold from the start, as a result that is already on the page. */
        afterHoldsFromStart?: boolean
        /** Makes the press's own `after` hold once the send-time focus read ran (`focus: true`), as a focus handler that opens the declared UI. */
        afterHoldsAfterFocus?: boolean
        /** Makes the page pause over CDP only (no debugger `stopped`) as the key down is answered, as a handler paused by the adapter before its event arrives. */
        pausesAfterKeyDown?: boolean
        focus?: PressFocusDescription
      }
      /**
       * How the stand-in page takes the one text of the run that is typed key by key, whose stop pauses it at the key `pausesAtKey` (default 1, one-based).
       * `pausesFromTimer` pauses it from a timer just before that key arrives, so the key is acknowledged and lost; `losesFocusAfterKey` moves the focus away after that many keys.
       */
      typing?: {
        pausesAtKey?: number
        pausesFromTimer?: boolean
        losesFocusAfterKey?: number
      }
      /** The configuration's `signInPaths`. */
      signInPaths?: string[]
      /** The configuration's `session: "fresh"`. */
      session?: 'fresh'
      /** The configuration's `initialStorage`. */
      initialStorage?: { key: string; value: string }[]
    }
  } = {},
) {
  let owned: ConfiguredBrowserRun | undefined
  let releaseHistoryEnd: () => void = () => {}
  const historyEndReleased = new Promise<void>((resolve) => {
    releaseHistoryEnd = resolve
  })
  context.after(async () => {
    releaseHistoryEnd()
    await owned?.stop()
  })
  const repository = await repositoryHarness(context),
    fixture = options.fixture,
    // A fixture without its own source declares the stop's binding with `var`, which the run reads where it was declared: a `const` on the stop's own line would make the run request the stop on the next mapped line, as it does for an agent's declaration.
    reference = createConfiguredStudy(
      fixture ? (fixture.source ?? FIXTURE_SOURCE) : undefined,
      fixture?.citationEndLine,
    )
  // A version 1 configuration names two adapters only; the version 3 shape built below takes the Expo one from the same field.
  if (options.adapter)
    Object.assign(reference.configuration, { adapter: options.adapter })
  if (additionalStops.length)
    reference.configuration.additionalStops = additionalStops
  if (options.inspections)
    reference.configuration.inspections = options.inspections
  if (options.before) reference.configuration.action.before = options.before
  if (options.after) reference.configuration.action.after = options.after
  if (fixture?.declaredLine)
    reference.configuration.source.line = fixture.declaredLine
  if (fixture?.declaredColumn)
    reference.configuration.source.column = fixture.declaredColumn
  if (options.sourcePath) relocateFirstSource(reference, options.sourcePath)
  if (options.additionalStopFile) {
    // The second anchor and source move together, so the descriptor still holds the stop file's text and hash.
    const descriptor = reference.descriptor!
    descriptor.anchors[1]!.path = options.additionalStopFile
    descriptor.sources[1]!.path = options.additionalStopFile
    if (options.additionalStopFileText !== undefined) {
      const text = options.additionalStopFileText
      const hash = sha256(text)
      const lineCount = text.split('\n').length
      Object.assign(descriptor.sources[1]!, { text, hash, lineCount })
      Object.assign(descriptor.anchors[1]!, { hash, endLine: lineCount })
    }
    descriptor.citationContext = citationContext(descriptor.anchors)
  }
  // A nested Next app: the stops keep repository-relative paths, the package-relative path is what Next prints.
  const packageFolder = options.packageRoot
  const packageRootDeclared = packageFolder
    ? (options.packageApp?.declared ?? packageFolder)
    : undefined
  let packageSourcePath = reference.configuration.source.path
  if (packageFolder && !options.packageApp?.stopsOutside) {
    // A named source already lies inside the package; the default one moves below it.
    if (options.sourcePath) {
      // Next module ids and script URLs are POSIX paths on every OS, so the logical path is taken with posix.
      packageSourcePath = posix.relative(packageFolder, options.sourcePath)
      if (
        packageSourcePath === '..' ||
        packageSourcePath.startsWith('../') ||
        posix.isAbsolute(packageSourcePath)
      )
        throw new Error(
          `sourcePath ${options.sourcePath} must lie inside packageRoot ${packageFolder}.`,
        )
    } else nestSources(reference, packageFolder)
  }
  if (options.entryPath ?? options.nextPages?.entryPath)
    reference.configuration.entryPath =
      options.entryPath ?? options.nextPages?.entryPath
  if (options.initialInputs)
    reference.configuration.initialInputs = options.initialInputs
  // A version 2 configuration names the first stop's participant; its other fields are the version 1 ones.
  const isInStopFile = (index: number): boolean =>
    Boolean(options.additionalStopFile) &&
    (options.additionalStopFileStops?.includes(index) ?? true)
  const unnestedConfiguration = options.operations
    ? {
        version: 3 as const,
        adapter: reference.configuration.adapter,
        book: reference.configuration.book,
        source: reference.configuration.source,
        participant:
          options.operations.stopParticipants?.[0] ??
          options.participant ??
          ('browser' as const),
        afterOperation: options.operations.stopOperations[0]!,
        ...(options.operations.stopHolds?.[0]
          ? { hold: options.operations.stopHolds[0] }
          : {}),
        ...(options.operations.stopPages?.[0]
          ? { page: options.operations.stopPages[0] }
          : {}),
        ...(options.operations.firstStopRunsIn
          ? { runsIn: options.operations.firstStopRunsIn }
          : {}),
        before: reference.configuration.action.before,
        after: reference.configuration.action.after,
        ...(options.operations.operations.length
          ? { operations: options.operations.operations }
          : {}),
        inspections: reference.configuration.inspections,
        additionalStops: additionalStops.map((stop, index) => ({
          participant:
            options.operations!.stopParticipants?.[index + 1] ??
            ('browser' as const),
          source: {
            ...reference.configuration.source,
            ...(isInStopFile(index)
              ? {
                  path: options.additionalStopFile,
                  hash: reference.descriptor!.sources[1]!.hash,
                }
              : {}),
            line: stop.line,
            column: stop.column,
          },
          anchorIndex: isInStopFile(index)
            ? 1
            : reference.configuration.book.anchorIndex,
          inspections: stop.inspections,
          afterOperation: options.operations!.stopOperations[index + 1]!,
          ...(options.operations!.stopHolds?.[index + 1]
            ? { hold: options.operations!.stopHolds[index + 1] }
            : {}),
          ...(options.operations!.stopPages?.[index + 1]
            ? { page: options.operations!.stopPages[index + 1] }
            : {}),
        })),
        ...(reference.configuration.entryPath
          ? { entryPath: reference.configuration.entryPath }
          : {}),
        // The schema's key order, which the intent hash reads: initialStorage before signInPaths and session.
        ...(options.operations.initialStorage
          ? { initialStorage: options.operations.initialStorage }
          : {}),
        ...(options.operations.signInPaths
          ? { signInPaths: options.operations.signInPaths }
          : {}),
        ...(options.operations.session
          ? { session: options.operations.session }
          : {}),
      }
    : options.participant
      ? {
          ...reference.configuration,
          version: CROSS_RUNTIME_CONFIG_VERSION,
          participant: options.participant,
        }
      : reference.configuration
  // A nested app declares its folder; the field exists only in a version 3 configuration.
  if (packageRootDeclared && unnestedConfiguration.version !== 3)
    throw new Error('A nested Next app needs a version 3 configuration')
  const configuration = (
    packageRootDeclared
      ? {
          ...unnestedConfiguration,
          packageRoot: packageRootDeclared,
          ...(options.libraryRoute
            ? { library: { packageRoot: options.libraryRoute.declared } }
            : {}),
        }
      : // A library declared without a nested app is a root app that declares `library`, which the run refuses.
        options.libraryRoute && unnestedConfiguration.version === 3
        ? {
            ...unnestedConfiguration,
            library: { packageRoot: options.libraryRoute.declared },
          }
        : unnestedConfiguration
  ) as typeof unnestedConfiguration
  // The app's own API declaration is the schema's last key, so appending it keeps the parsed key order the intent hash reads.
  if (options.apiServer)
    Object.assign(configuration, { apiServer: options.apiServer.declaration })
  // The reverse-proxy declaration is the schema's last key too (it never coexists with apiServer).
  if (options.reverseProxy)
    Object.assign(configuration, {
      reverseProxy: options.reverseProxy.declaration,
    })
  // The page's size is the schema's very last key.
  if (options.viewport)
    Object.assign(configuration, { viewport: options.viewport })
  // Each of these changes makes the frozen intent hash stale.
  if (
    options.viewport ||
    options.apiServer ||
    options.reverseProxy ||
    packageFolder ||
    additionalStops.length ||
    options.before ||
    options.after ||
    fixture ||
    options.adapter ||
    options.sourcePath ||
    options.nextPages?.entryPath ||
    options.entryPath ||
    options.initialInputs ||
    options.inspections ||
    options.participant ||
    options.libraryRoute ||
    options.operations
  )
    reference.configurationHash = sha256(JSON.stringify(configuration))
  for (const source of reference.descriptor!.sources)
    await repository.track(source.path, source.text)
  // This harness stands for a Next application that its author starts with webpack, unless the test says otherwise. Versions 1 and 2 of the configuration need no word of it.
  if (
    options.operations &&
    !options.adapter &&
    !packageFolder &&
    !options.nextPages
  )
    await writeFile(
      join(repository.directory, 'package.json'),
      JSON.stringify({
        scripts: { dev: `next dev --${options.bundler ?? 'webpack'}` },
      }),
      { flag: 'wx' },
    ).catch(() => undefined)
  // A Pages project around the cited source: its Pages folder, Next, the `.next/dev` build and the module the page executes.
  // The package folder holds the app's own files: the Next app of a nested run is written there, the root keeps a decoy.
  const packageDirectory = packageFolder
    ? join(repository.directory, packageFolder)
    : repository.directory
  // A nested Vite app brings its own decoy root (another Vite app); a Next run keeps the Next decoy.
  if (options.packageApp?.decoyRoot && options.adapter !== 'vite-dev')
    await writeDecoyNextApp(
      repository.directory,
      options.packageApp?.next !== 'hoisted',
    )
  // The package-relative path of the first cited source: the module id Next prints and the seal compares.
  const nextCited = {
    path: packageSourcePath,
    text: reference.descriptor!.sources[0]!.text,
  }
  // A library stop: the writer lays out the workspace library (sources' builds, link) and gives the eval modules the page's server compile holds.
  const library = options.libraryStop
    ? await options.libraryStop({
        directory: repository.directory,
        realRoot: await realpath(repository.directory),
      })
    : undefined
  const pagesBuild = options.nextPages
    ? await writeNextPagesWorkspace(
        packageDirectory,
        nextCited,
        library
          ? {
              ...options.nextPages,
              citedInPageChunk: false,
              serverCompile: {
                ...(typeof options.nextPages.serverCompile === 'object'
                  ? options.nextPages.serverCompile
                  : {}),
                holdsCited: false,
                extraModules: library.serverModules,
              },
              extraBrowserModules: library.browserModules,
              extraAppModules: library.browserAppModules,
            }
          : options.nextPages,
      )
    : undefined
  if (packageFolder && options.adapter === 'expo-web-dev') {
    await mkdir(packageDirectory, { recursive: true })
    await writeFile(
      join(packageDirectory, 'package.json'),
      JSON.stringify({ name: 'app', dependencies: { expo: '57.0.0' } }),
    )
  } else if (packageFolder && options.adapter === 'vite-dev')
    await writeNestedVitePackage({
      repositoryDirectory: repository.directory,
      packageDirectory,
      decoyRoot: options.packageApp?.decoyRoot,
      envText: options.packageApp?.envText,
    })
  else if (packageFolder)
    await writeNestedPackage({
      repositoryDirectory: repository.directory,
      packageDirectory,
      withNext: !options.nextPages,
      next: options.packageApp?.next ?? 'package',
    })
  // A Vite library stop: the library, its build and the loopback server the real seal fetches from.
  const viteLibrary = options.viteLibrary
    ? await stageViteLibrary({
        repositoryDirectory: repository.directory,
        packageDirectory,
        sourceText: reference.descriptor!.sources[0]!.text,
        mappings: additionalStops.length ? 'AAAA,MAAM' : 'AAAA',
        unlinked: options.viteLibrary.unlinked,
      })
    : undefined
  if (viteLibrary) context.after(() => viteLibrary.server.close())
  // A declared alias is a link inside the repository that points at the folder holding the app.
  if (packageFolder && packageRootDeclared !== packageFolder) {
    await mkdir(dirname(join(repository.directory, packageRootDeclared!)), {
      recursive: true,
    })
    await symlink(
      join(repository.directory, packageFolder),
      join(repository.directory, packageRootDeclared!),
    )
  }
  const definition = configuredDefinitionSchema.parse({
    configuration,
    configurationHash: reference.configurationHash,
    descriptor: reference.descriptor,
  })
  // A version 3 configuration has no one click target; its run-level after conditions stand for the action's.
  const declaredAction =
    'action' in definition.configuration
      ? definition.configuration.action
      : { after: definition.configuration.after, selector: '#unused' }
  const afterExpression = configuredDomExpression(declaredAction.after)
  // The same conditions read by their HTML attributes, once what a field holds met them before the input.
  const afterAttributesExpression = configuredDomExpression(
    declaredAction.after,
    undefined,
    'attributes',
  )
  const isAfterExpression = (
    expression: string | undefined,
  ): expression is string =>
    expression === afterExpression || expression === afterAttributesExpression
  const scrollExpression = configuredScrollExpression(declaredAction.selector)
  // A Pages server stop is sealed from the build's real path (its maps name the canonical workspace), so the editor's breakpoints and the debugger's frames name that path too. A library stop with a server (`serverRuntime`) is covered by that; a browser-only library stop names it as well; no other caller passes `library`.
  const sourceRoot =
    (options.nextPages && options.serverRuntime) ||
    options.realSourceRoot ||
    viteLibrary ||
    (library && options.participant === 'browser') ||
    // An App Router server library stop runs in the checked-out source, named by its real path.
    (library?.appRouterServer && options.serverRuntime)
      ? await realpath(repository.directory)
      : repository.directory
  // A browser library stop of a Next Pages run: the page executes the library's `(pages-dir-browser)` module, and the debugger reports its built line.
  const browserLibrary =
    library && options.participant === 'browser' ? library : undefined
  /** Gives the address the page announces for its stop module: a browser library module's address resolved as js-debug sends it, every other address as the build wrote it. */
  const announcedPageUrlOf = (scriptUrl: string): string =>
    browserLibrary && options.browserLibraryAnnouncement !== 'as-written'
      ? new URL(scriptUrl).href
      : scriptUrl
  const browserLibraryHit =
    browserLibrary && fixture?.declaredLine
      ? browserLibrary.hitAt(fixture.declaredLine, 'pages-dir-browser')
      : undefined
  const sourcePath = library
      ? join(sourceRoot, library.frameFile ?? library.builtPath)
      : join(sourceRoot, definition.configuration.source.path),
    source = reference.descriptor!.sources[0]!.text,
    // With a fixture the executed module mirrors the source line for line, so a pause can be placed on any of its lines; a Pages page executes the eval module of its chunk.
    baseJavascript =
      options.moduleJavascript ??
      viteLibrary?.servedModule ??
      browserLibrary?.browserModuleJavascript ??
      pagesBuild?.moduleJavascript ??
      (fixture ? source : 'const nextTheme = "dark";'),
    javascript = options.serverModuleSourceUrl
      ? `${baseJavascript}\n//# sourceURL=webpack-internal:///(${serverLayerOf(options.serverSeal)})/./${packageSourcePath}`
      : baseJavascript
  // The path the page's debugger names the first stop's file by.
  const pageSourcePath = options.pageLoadsFirstFileAs
    ? join(sourceRoot, options.pageLoadsFirstFileAs)
    : sourcePath
  const bundle: BundleSource = {
    sourcePath,
    source,
    javascript,
    sourceMap: JSON.stringify({
      version: 3,
      sources: [sourcePath],
      sourcesContent: [source],
      names: options.sourceMapNames ?? [],
      mappings:
        options.mappings ?? (additionalStops.length ? 'AAAA,MAAM' : 'AAAA'),
    }),
    mapSource: sourcePath,
    scriptUrl: viteLibrary
      ? `${viteLibrary.server.origin}${viteLibrary.moduleRoute}?v=v1`
      : browserLibrary
        ? browserLibrary.browserAddress
        : options.adapter
          ? 'http://127.0.0.1:4321/src/theme.ts'
          : options.nextPages
            ? `webpack-internal:///(pages-dir-browser)/./${packageSourcePath}`
            : `webpack-internal:///(app-pages-browser)/./${packageSourcePath}`,
    chunkPath: join(packageDirectory, '.next/dev/chunk.js'),
    chunkHash: '0'.repeat(64),
  }
  // The sealed module of a stop file the page has not loaded: its own address, and its own text.
  const unloadedStopBundle = (): BundleSource => {
    const { path, text } = reference.descriptor!.sources[1]!
    const absolutePath = join(sourceRoot, path)
    return {
      ...bundle,
      sourcePath: absolutePath,
      source: text,
      javascript: text,
      sourceMap: JSON.stringify({
        version: 3,
        sources: [absolutePath],
        sourcesContent: [text],
        names: [],
        mappings: 'AAAA,MAAM',
      }),
      mapSource: absolutePath,
      scriptUrl: `http://127.0.0.1:4321/${path}`,
    }
  }
  /** The texts of the scripts that {@link loadStopFile} announced, by script id. */
  const laterScriptTexts = new Map<string, string>()
  // The folder each Next reader of the mocked seam received, so a nested run proves the package root reached it.
  const developmentBundleRoots: string[] = [],
    assertedWorkspaceRoots: string[] = [],
    declaredPortRoots: string[] = [],
    launchRequests: unknown[] = []
  // What the Vite stand-in received, so a nested Vite run proves the app folder reached the workspace check, the start and the seal.
  /** The page's requests the run let go on after the browser held them, with the headers it gave them. */
  const continuedRequests: {
    requestId?: string
    headers?: { name: string; value: string }[]
  }[] = []
  const viteRequests: {
    assertedWorkspace: { workspace: string; packageRoot?: string }[]
    started: { workspace: string; packageRoot?: string; library?: unknown }[]
    sealed: { workspace: string; packageRoot?: string; sourcePath: string }[]
    /** The origin each stop's module was read from. */
    sealedFrom: string[]
  } = { assertedWorkspace: [], started: [], sealed: [], sealedFrom: [] }
  const releases: string[] = [],
    mouse: { type?: string; timeout?: number }[] = [],
    keys: { type?: string; key?: string }[] = [],
    commands: string[] = [],
    listeners = new Map<string, (event: unknown) => void>()
  const clock = createManualClock()
  let requestSequence = 0
  const bindingWaitBudgetsMs: (number | undefined)[] = [],
    moduleWaitBudgetsMs: (number | undefined)[] = []
  let areStopModulesWithheld = false
  let heldBindingWait: Promise<void> | undefined
  const navigations: string[] = []
  /** The size the run gave the page, and the one that each of its loads found. */
  let pageSize: PageSize | undefined
  const pageSizesOfLoads: (PageSize | undefined)[] = []
  // Every expression the run evaluated in the owned page, in order.
  const evaluatedExpressions: string[] = []
  const launchConfigurations: DebugSession['configuration'][] = []
  const setupSteps: string[] = []
  // The text of the module the Vite stand-in serves now; {@link serveChangedModule} replaces it, as a dependency-optimizer reload does.
  let servedJavascript = javascript
  // The walks the Vite stand-in launcher answered for a library stop, and the `?v=` hash its listing names now ({@link setLibraryVersion}).
  const libraryWalks: { entries: string[]; libraryFolder: string }[] = []
  let libraryVersion = 'v1'
  // The seal refusal the Vite stand-in gives from now on; {@link refuseLaterSeals} sets it.
  let laterSealRefusal: string | undefined
  // How many times the run asked the Vite stand-in whether the server is settled, and the hold on its answer.
  let settledQuestions = 0
  // How many times the run read a stop module from the Vite stand-in.
  let sealReads = 0
  let optimizerHold: Promise<void> | undefined
  // The wait bounds the run passed to the stand-in, and the way to end a wait as the launcher's own wait does at its bound.
  const settledTimeoutsMs: number[] = []
  let expireOptimizerWait = (): void => {}
  // The router states the Pages page reports, one per read, the last repeating; {@link setPagesState} replaces them.
  let pagesStates: NextPagesPageState[] = options.nextPages?.pageStates ?? [
    {
      pathname: options.nextPages?.entryPath ?? '/',
      routerSeen: true,
      isReady: true,
      route: '/',
    },
  ]
  let pagesStateReads = 0
  // How many times the run asked the scripted route-manifest reader.
  let manifestReads = 0
  /** Answers one read of the Pages router state: the next scripted state, the last one repeating. */
  const nextPagesState = (): NextPagesPageState => {
    const state =
      pagesStates[Math.min(pagesStateReads, pagesStates.length - 1)]!
    pagesStateReads += 1
    return state
  }
  // Every Pages seal the run asked for, with the run's discovery cache and the bytes it had read before and after.
  const pagesSeals: {
    cache: NextPagesDiscoveryCache
    readBytesBefore: number
    readBytesAfter?: number
  }[] = []
  // The entry path of each structured entry check the run asked the stand-in server for.
  const entryChecks: string[] = []
  // How many times the run launched the development server (`launchDevelopmentServer`), so a refusal that comes before the server starts can say none was.
  let developmentServerLaunches = 0
  // Every argument list the run gave `launchDevelopmentServer`, so a test reads the inspector flag and the library options.
  const developmentServerLaunchArguments: unknown[][] = []
  // The text of each initial input the run sent to the page, in order.
  const insertedTexts: string[] = []
  // The method of every `Input.*` CDP request the run sent to the page, in order (no parameters, so no typed value is kept).
  const inputRequests: string[] = []
  // The source of every script the run registered for each new document of the page (`initialStorage`'s writes), in order.
  const newDocumentScripts: string[] = []
  const endedDocumentScripts: string[] = []
  const dialogAnswers: boolean[] = []
  // The calls the run made to the stand-in saved-session store and its lease, in order, and the folders the stand-in browser was told to open.
  const savedSessionCalls: string[] = []
  const savedProfileFolders: string[] = []
  const signInNotices: SignInRequiredReason[] = []
  // The declaration each notice handed the editor (API 1.40), in order; absent for a run without `reverseProxy`.
  const signInDeclarations: unknown[] = []
  // What the reverse-proxy check and the readiness requests did, in call order, so a test reads that the proof precedes every request.
  const reverseProxyOrder: string[] = []
  // The `declaredOrigin` argument of each readiness call (`ready`, `readyEntry`, `confirmAppEntry`), in order.
  const declaredOriginsSeen: (string | undefined)[] = []
  // The host pin rules the stand-in browser was given, in order.
  const pinnedHostRules: string[] = []
  // The pathname the stand-in page reports; a landing replaces it.
  let pagePathname = options.entryPath ?? '/'
  // How many `document.readyState` reads the run started, whether the next one rejects, and the promise a held read waits on.
  let readyStateReadsStarted = 0
  let rejectNextReadyStateRead = false
  let readyStateHold: Promise<void> | undefined
  // How many paused-frame evaluations the run started, and the promise a held one waits on.
  let callFrameEvaluationsStarted = 0
  let callFrameEvaluationHold: Promise<void> | undefined
  let documentReadyState: 'loading' | 'complete' =
    options.documentReadyState ?? 'complete'
  let navigationCount = 0
  /** The `Page.navigate` requests whose answer is held, oldest first ({@link holdNavigation}). */
  const heldNavigations: {
    url: string
    answer: () => void
    reject: (error: Error) => void
  }[] = []
  /** What reports each committed navigation to the run, held until a test calls `reportLateCommit` ({@link lateCommitReport}), oldest first. */
  const lateCommitReports: {
    report: () => void
    reject?: (error: Error) => void
  }[] = []
  /** The page's commands held until the held navigation is answered ({@link navigationHoldsRendererCommands}), oldest first. */
  const commandsHeldByNavigation: {
    release: () => void
    reject: (error: Error) => void
  }[] = []
  /** The timeout each `Page.navigate` request asked for (`undefined`: the channel's own default). */
  const navigateTimeouts: (number | undefined)[] = []
  /** The events the run subscribed on the page's channel, in order. */
  const pageSubscriptions: string[] = []
  /** The timeout each flush before a `pageRequests` fact asked for, in order. */
  const pageRequestFlushTimeouts: (number | undefined)[] = []
  /** Each isolated world the run made, in order: its frame, its name, the context it got and how many screenshots the page was asked for before it. */
  const isolatedWorlds: {
    frameId: string | undefined
    worldName: string | undefined
    contextId: number
    screenshotsBefore: number
  }[] = []
  /** Each request that binds a server stop's paint read to a document (`Page.createIsolatedWorld`, `Page.getFrameTree`), in the order the run sent them, with its bound and when it was sent (wall time, in epoch milliseconds); recorded before the page holds it. */
  const documentReads: {
    method: 'Page.createIsolatedWorld' | 'Page.getFrameTree'
    timeoutMs: number | undefined
    sentAtMs: number
  }[] = []
  /** When each screenshot was asked for (wall time, in epoch milliseconds), in order. */
  const screenshotsSentAtMs: number[] = []
  /** Each read of the paint entries, in order: the context it asked for (`undefined`: the page's own world) and its bound. */
  const paintReads: {
    contextId: number | undefined
    timeoutMs: number | undefined
  }[] = []
  /** Holds the answer of the next flush until a test releases it ({@link holdPageRequestFlush}); `undefined` while no flush is to be held. */
  let pageRequestFlushHold: Promise<void> | undefined
  let networkEnableRequests = 0
  let closeAttempts = 0
  let applicationCloseAttempts = 0
  let pageCloseAttempts = 0
  let debuggersHaveStopped: () => void = () => undefined
  const debuggersStopped = new Promise<void>((resolve) => {
    debuggersHaveStopped = resolve
  })
  const serverOrigin =
    viteLibrary?.server.origin ??
    options.serverOrigin ??
    'http://127.0.0.1:4321'
  // The loopback name the browser opens the owned server by; a Vite library stop's server listens on a free port.
  const localhostOrigin = options.laravel
    ? options.laravel.pageOrigin
    : options.reverseProxy
      ? options.reverseProxy.declaration.origin
      : viteLibrary
        ? `http://localhost:${new URL(serverOrigin).port}`
        : 'http://localhost:4321'
  const savedLease: SavedSessionRunLease = {
    profile: '/stand-in/Application Support/sign-in-profiles/0123abcd',
    setupAt: '2026-11-02T00:00:00.000Z',
    appCookies: options.savedSession?.appCookies ?? 'persistent',
    recordBrowser: async () => {
      savedSessionCalls.push('recordBrowser')
    },
    prepareForLaunch: async () => {
      savedSessionCalls.push('prepare')
      if (options.savedSession?.refuseAtLaunch)
        throw options.savedSession.refuseAtLaunch
    },
    release: async () => {
      savedSessionCalls.push('release')
      releases.push('saved session')
    },
  }
  // The store bound to the repository, as `createRuntime` hands it to a version 3 run.
  const savedSessionPort = options.savedSession
    ? {
        repositoryName: 'shop',
        acquire: async (runId: string, session: string) => {
          savedSessionCalls.push(`acquire:${runId}:${session}`)
          // The order against the server's start is what a test reads.
          releases.push('saved session acquired')
          if (options.savedSession?.refuse) throw options.savedSession.refuse
          const { admission } = options.savedSession!
          return admission === 'saved'
            ? ({ session: 'saved', lease: savedLease } as const)
            : ({ session: 'fresh', signInRequiredReason: admission } as const)
        },
        rememberSignInPaths: async (): Promise<void> => {
          savedSessionCalls.push('remember')
        },
      }
    : undefined
  let screenshotCount = 0
  // Ends a held insert of an initial input when the page's transport closes.
  let rejectHeldInsert = (_error: Error): void => {}
  let rejectHeldScreenshot = (_error: Error): void => {}
  // The answers an App replay of the structured entry check was asked to judge.
  const appEntryConfirmations: NextEntryResponse[] = []
  let emitInputPause = true,
    // Whether the debugger reports `stopped` for the pause of a version 3 input; without it the runtime's pause stays unannounced.
    announceInputPause = true,
    emitPreparationResume = false,
    stopAtStartupBreakpoint = false,
    removedAck = true,
    bound = false,
    rejectBinding = false,
    pageOrigin =
      options.laravel?.pageOrigin ??
      options.reverseProxy?.declaration.origin ??
      viteLibrary?.server.origin ??
      'http://127.0.0.1:4321',
    executedScriptSource: string | undefined,
    ready = true,
    beforeFailure: BeforeFailure = { conditionIndex: 0, reason: 'not-visible' },
    afterFailure: BeforeFailure | undefined,
    afterReadCount = 0,
    // The elements the page shows after the input, each with its text; when set, the after conditions are evaluated on them by the real page expression.
    afterPageElements: FakePageElement[] | undefined,
    // What the page shows before the input; when set, the after conditions read just before the last operation are evaluated on it by the real page expression.
    beforePageElements: FakePageElement[] | undefined,
    inputResolve = (): void => {},
    inputReject = (_error: Error): void => {},
    onClose = (): void => {},
    heldPhase: string | undefined,
    releaseCapture = (): void => {},
    captureEntered = (): void => {}
  const applicationPageOrigin = pageOrigin
  let run: ConfiguredBrowserRun
  let currentColumn = 1,
    currentLine = 1,
    currentPath: string | undefined,
    stopCount = 0,
    breakpointCount = 0
  // Where the adapter reports the first stop's verified binding when it differs from the requested position.
  let firstStopBinding: { line: number; column: number } | undefined,
    emitNextPause = true
  // Where the adapter reports every later stop's verified binding when it differs from the requested position.
  let laterStopBinding: { line: number; column: number } | undefined
  // A held wait for an accepted stop's own pause does not end after 3 s of real time.
  const sourceBoundWait = createSourceBoundWaitHold()
  // The failure the adapter answers a binding lookup with, as a session that ended does.
  let bindingLookupFailure: string | undefined
  // Whether the adapter leaves the next binding lookup of an owned breakpoint without an answer.
  let isNextBindingLookupUnanswered = false
  // Whether the editor answers an owned breakpoint's binding verified with its line only, as both editors do once the adapter sent news about a breakpoint requested at column 1.
  let isBindingAnsweredWithoutColumn = false
  // The sentence the wait for the before conditions words its timeout with instead of its own.
  let beforeTimeoutSentence: string | undefined
  // Whether the wait for before conditions that do not hold keeps reading until the run is cancelled, as the real 20 s wait does when a bound that started before it ends the run first.
  let isBeforeWaitHeld = false
  // The source lines the adapter verifies a breakpoint on; a request on any other line stays unverified, as a debugger leaves one on a line without a mapped position.
  let verifiableLines: number[] | undefined
  let recordingObserver = (): ViewportRecordingObserver | undefined => undefined
  const pictureSteps: string[] = []
  // The generated places the adapter lists as break locations of the module; without them it cannot answer.
  let possibleBreakLocations: GeneratedPlace[] | undefined
  // Every scan of a sealed map the run asked its verifiers for, in order.
  const mapScans: { startLine: number; endLine: number }[] = []
  // Every range the run asked break locations for, in order, as it sent them.
  const breakLocationRequests: BreakLocationRange[] = []
  // The bound the run gave each of those requests, in the same order; `undefined` for a request left to the default.
  const breakLocationRequestTimeoutsMs: (number | undefined)[] = []
  let rejectedCapture: string | undefined,
    requiredValueUnavailable = false,
    requiredValueObject = false,
    requiredValueUndefined = false
  let hideViewportAtPause = false,
    viewportReady = true
  let secretVisibleSince: number | null = null
  /** The stand-in page's record of a drawn frame from another origin: when it appeared (page clock) and the closed intervals. */
  let crossOriginDrawnSince: number | null = null
  const crossOriginClosed: [number, number][] = []
  /** The run's secret frame gate, kept when {@link consultSecretFrameGate} is set. */
  let consultedGate: SecretFrameGate | undefined
  let controlledContinuation = false,
    continuationEntered = (): void => {},
    acknowledgeContinuation = (): void => {},
    rejectContinuation = (_error: Error): void => {}
  type TestBreakpoint = {
    id: string
    location: {
      uri: { fsPath: string }
      range: { start: { line: number; character: number } }
    }
  }
  const userBreakpoint: TestBreakpoint = {
    id: 'learner-owned',
    location: {
      uri: { fsPath: sourcePath },
      range: { start: { line: 10, character: 0 } },
    },
  }
  /** The list the extension host shows (`vscode.debug.breakpoints`): every breakpoint that was added and not removed. */
  const breakpoints: TestBreakpoint[] = [userBreakpoint]
  /** What the editor keeps and sends to the debuggers: one breakpoint for each file, line and column. One added at a taken place is dropped without a word and does not come back when the other one goes, as in VS Code (`DebugModel.sortAndDeDup`). */
  const keptBreakpoints: TestBreakpoint[] = [userBreakpoint]
  /** Adds a breakpoint to {@link keptBreakpoints} unless its place is taken. @example keepUnlessTaken(second) // dropped at the place of the first */
  const keepUnlessTaken = (added: TestBreakpoint): void => {
    const placeOf = ({ location: { uri, range } }: TestBreakpoint): string =>
      JSON.stringify([uri?.fsPath, range.start.line, range.start.character])
    if (!keptBreakpoints.some((kept) => placeOf(kept) === placeOf(added)))
      keptBreakpoints.push(added)
  }
  /**
   * Gives the id the stand-in browser adapter numbers an editor breakpoint with. A run that stages an App Router server compile numbers them by the breakpoint's own count (`owned-breakpoint` is 1, `owned-breakpoint-2` is 2), so a pause can name one stop's breakpoint and not another's; every other run keeps the single id 1.
   * @param breakpointId - The editor breakpoint's id in this harness.
   * @returns The adapter's id.
   * @example browserAdapterIdOf('owned-breakpoint-2') // 2 in an App Router server run, else 1
   */
  const browserAdapterIdOf = (breakpointId: string): number => {
    if (!library?.appRouterServer) return 1
    // `owned-breakpoint` is 1; a suffixed id carries its number. Any other id would silently share id 1 with an owned breakpoint.
    if (breakpointId === 'owned-breakpoint') return 1
    const suffix = /^owned-breakpoint-(\d+)$/.exec(breakpointId)?.[1]
    if (suffix === undefined)
      throw new Error(
        `browserAdapterIdOf: ${breakpointId} is no owned breakpoint of an App Router server run`,
      )
    return Number(suffix)
  }
  /** Sends the page session's `setBreakpoints` request and the adapter's answer for the editor's breakpoints in the library file, as the page's adapter acknowledges them. */
  const acknowledgeBrowserBreakpoints = (): void => {
    const owned = keptBreakpoints.filter((breakpoint) =>
      breakpoint.id.startsWith('owned-breakpoint'),
    )
    const sequence = ++requestSequence
    run.onRequest(selected, {
      seq: sequence,
      type: 'request',
      command: 'setBreakpoints',
      arguments: {
        source: { path: sourcePath },
        breakpoints: owned.map((breakpoint) =>
          sourceBreakpointRequest(breakpoint.location.range.start),
        ),
      },
    })
    run.onResponse(selected, {
      seq: ++requestSequence,
      type: 'response',
      command: 'setBreakpoints',
      request_seq: sequence,
      success: true,
      body: {
        breakpoints: owned.map((breakpoint) => ({
          id: browserAdapterIdOf(breakpoint.id),
          verified: true,
          line: breakpoint.location.range.start.line + 1,
          column: breakpoint.location.range.start.character + 1,
        })),
      },
    })
  }
  const root: DebugSession = {
    id: 'owned-root',
    type: 'pwa-chrome',
    name: 'owned',
    workspaceFolder: undefined,
    configuration: { type: 'pwa-chrome', name: 'owned', request: 'launch' },
    customRequest: async () => undefined,
    getDebugProtocolBreakpoint: async () => undefined,
  }
  const selected: DebugSession = {
    ...root,
    id: 'browser-session',
    parentSession: root,
    customRequest: async (command, arguments_) => {
      commands.push(command)
      if (command === 'requestCDPProxy')
        return { host: 'localhost', port: 1234, path: '/owned' }
      if (command === 'stackTrace')
        return {
          stackFrames: [
            {
              id: 1,
              name: 'configured',
              source: { path: currentPath ?? pageSourcePath },
              line: currentLine,
              column: currentColumn,
            },
          ],
        }
      if (command === 'scopes')
        return { scopes: [{ name: 'Local', variablesReference: 501 }] }
      if (command === 'variables')
        return {
          variables: [
            {
              name: 'nextTheme',
              value: requiredValueUndefined
                ? 'undefined'
                : String(options.capturedValue ?? 'dark'),
              type: requiredValueUndefined ? 'undefined' : 'string',
              variablesReference: 0,
            },
            ...Object.entries(options.extraVariables ?? {}).map(
              ([name, value]) => ({
                name,
                value: JSON.stringify(value),
                type: 'string',
                variablesReference: 0,
              }),
            ),
          ],
        }
      if (command === 'continue') {
        run.onRequest(selected, {
          type: 'request',
          seq: ++requestSequence,
          command,
          arguments: arguments_,
        })
        // Controlled cases deliver response, DAP, CDP and input receipts independently.
        if (controlledContinuation) {
          const response = new Promise<void>((resolve, reject) => {
            acknowledgeContinuation = resolve
            rejectContinuation = reject
          })
          continuationEntered()
          await response
          return {}
        }
        run.onEvent(selected, {
          type: 'event',
          seq: ++requestSequence,
          event: 'continued',
          body: { threadId: 1 },
        })
        listeners.get('Debugger.resumed')?.({})
        const next = additionalStops[stopCount - 1]
        // A version 3 stop pauses only inside the input of its own operation.
        const nextBelongsToLatestInput =
          !operationsOption ||
          operationsOption.stopOperations[stopCount] === inputsSeen
        // A server stop never pauses the page's handler: the page's answer goes on after the last browser stop was continued.
        const nextPausesPage =
          (operationsOption?.stopParticipants?.[stopCount] ?? 'browser') ===
          'browser'
        if (next && nextBelongsToLatestInput && nextPausesPage) {
          // A debugger that verifies only some lines pauses a later stop where its breakpoint was requested.
          const requestedLater = verifiableLines
            ? keptBreakpoints.find((candidate) =>
                candidate.id.startsWith('owned-breakpoint-'),
              )?.location.range.start
            : undefined
          // A line that ran only before its breakpoint existed never pauses again.
          if (emitNextPause)
            emitPause(
              laterStopBinding?.column ??
                (requestedLater ? requestedLater.character + 1 : next.column),
              laterStopBinding?.line ??
                (requestedLater ? requestedLater.line + 1 : undefined),
            )
          // A version 3 input that runs past the line is answered at once, as after {@link suppressInputPause}.
          else if (operationsOption) inputResolve()
        } else inputResolve()
        return {}
      }
      throw new Error(`Unexpected DAP command: ${command}`)
    },
    getDebugProtocolBreakpoint: async (breakpoint) => {
      const owned = keptBreakpoints.find(
        (candidate) => candidate.id === breakpoint.id,
      )
      if (owned && bindingLookupFailure) throw new Error(bindingLookupFailure)
      // An adapter that does not answer: the lookup stays pending for as long as its caller waits.
      if (owned && isNextBindingLookupUnanswered) {
        isNextBindingLookupUnanswered = false
        return new Promise<never>(() => {})
      }
      // The first stop and every later one can each be reported at another position than requested; the learner's own breakpoint never is.
      let reported: { line: number; column: number } | undefined
      if (owned?.id === 'owned-breakpoint') reported = firstStopBinding
      else if (owned?.id.startsWith('owned-breakpoint-'))
        reported = laterStopBinding
      if (
        owned &&
        verifiableLines &&
        !verifiableLines.includes(owned.location.range.start.line + 1)
      )
        return undefined
      // js-debug keeps breakpoints by path, letter for letter.
      const isBoundUnderPath =
        !options.pageLoadsFirstFileAs ||
        owned?.location.uri.fsPath === pageSourcePath
      return bound && !rejectBinding && owned && isBoundUnderPath
        ? {
            id: browserAdapterIdOf(owned.id),
            verified: true,
            line: reported?.line ?? owned.location.range.start.line + 1,
            ...(isBindingAnsweredWithoutColumn
              ? {}
              : {
                  column:
                    reported?.column ??
                    owned.location.range.start.character + 1,
                }),
          }
        : undefined
    },
  }
  /** The id the page's document gave the stop module when it parsed it last, which a page pause names. */
  let pageScriptId = 'actual'
  const emitCdpPause = (): void => {
    const event = debuggerPausedEvent({
      callFrameId: 'selected-frame',
      scriptId: pageScriptId,
      lineNumber: browserLibraryHit
        ? browserLibraryHit.generated.line
        : currentLine - 1,
      columnNumber: browserLibraryHit
        ? browserLibraryHit.generated.column
        : currentColumn - 1,
      hitBreakpoints: ['mapped-source'],
    })
    if (options.pausedScopes)
      Object.assign(event.callFrames[0]!, {
        scopeChain: options.pausedScopes.map((_names, index) => ({
          type: index === 0 ? 'local' : 'closure',
          object: { type: 'object', objectId: `paused-scope-${index}` },
        })),
      })
    listeners.get('Debugger.paused')?.(event)
  }
  const emitPause = (column = 1, line = 1, announced = true): void => {
    // A browser library stop pauses on the built line the library's stop translates to.
    currentColumn = browserLibraryHit?.source.column ?? column
    currentLine = browserLibraryHit?.source.line ?? line
    stopCount++
    // A real debugger may reveal an existing source tab over the leased application panel.
    if (hideViewportAtPause) viewportReady = false
    emitCdpPause()
    // A debugger that never announces the pause sends no `stopped` for it; the runtime stays paused all the same.
    if (!announced) return
    run.onEvent(selected, {
      seq: ++requestSequence,
      type: 'event',
      event: 'stopped',
      body: { threadId: 1, reason: 'breakpoint' },
    })
  }
  // Whether the page answers held conditions without a click point, and whether the click step's scroll answers that it scrolled; {@link answerWithoutClickPoint} sets both.
  let clickTargetWithoutPoint = false
  let clickTargetScrolled = false
  let screenshot =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRFEAAAAASUVORK5CYII='
  // The read expression of an operation's own after conditions, by expression, with the failure the page answers while a test keeps them from holding.
  const operationAfterFailures = new Map<string, BeforeFailure>()
  // What happens in the page when it is first asked for such conditions ({@link failOperationAfterWith}).
  let whenOperationAfterIsRead: (() => void) | undefined
  // The same for the run's own result conditions ({@link failAfterWith}).
  let whenAfterIsRead: (() => void) | undefined
  // The version 3 operations the stand-in page received an input for, and the stops it reported.
  let inputsSeen = 0
  const operationsOption = options.operations
  // The operations (1-based) whose key events the page acted on, by event.
  const pressEffects = { keydown: new Set<number>(), keyup: new Set<number>() }
  /** Whether the stand-in page's JavaScript is paused in the debugger, from the last `Debugger.paused` or `Debugger.resumed` the run's listener received. */
  let isPageDebuggerPaused = false
  /** The key events (`{ type, key }`) the page received while it was paused: a real page loses them, so they have no effect. */
  const lostKeys: { type?: string; key?: string }[] = []
  /** The own `after` read expression of each press operation, by its 1-based operation index. */
  const pressAfterExpressions = new Map<number, string>(
    (operationsOption?.operations ?? []).flatMap((operation, position) =>
      operation.kind === 'press' && operation.after
        ? [[position + 1, configuredDomExpression(operation.after)] as const]
        : [],
    ),
  )
  /** Finds the 1-based operation an `after` read now belongs to: the one whose input was last sent, or the next one once that one is done (the pre-send read of the next press). */
  const operationOfAfterRead = (): number => {
    const lastDone =
      inputsSeen > 0 &&
      run.view().operations?.[inputsSeen - 1]?.state === 'done'
    return lastDone ? inputsSeen + 1 : Math.max(inputsSeen, 1)
  }
  /** Whether the page received the send-time focus read of a press. */
  let isPressFocusApplied = false
  /** Answers a press operation's own `after` read: not ready until the page saw the declared event, never when keys are dropped; `undefined` for any other expression. */
  const pressAfterAnswer = (expression: string | undefined): unknown => {
    const operationIndex = operationOfAfterRead()
    if (
      expression === undefined ||
      pressAfterExpressions.get(operationIndex) !== expression
    )
      return undefined
    const press = operationsOption?.press
    const seen = pressEffects[press?.effectOn ?? 'keyup'].has(operationIndex)
    return press?.afterHoldsFromStart ||
      (press?.afterHoldsAfterFocus && isPressFocusApplied) ||
      (!press?.dropKeys && seen)
      ? { ready: true }
      : { ready: false, failure: { conditionIndex: 0, reason: 'not-visible' } }
  }
  /** The page's counters of the trusted key events it handled, as `performance.eventCounts` keeps them. */
  const typedEvents = { keydown: 0, keyup: 0, beforeinput: 0 }
  let hasTypingPaused = false
  /** Answers one key event of a text typed key by key: the first key down counts as the operation's input, a paused page drops the event, and the stop pauses once, inside the handler of its key or just before the key arrives. */
  const answerTypedKey = async (
    type: string,
    key: string | undefined,
  ): Promise<unknown> => {
    if (typedEvents.keydown === 0 && type === 'keyDown' && !hasTypingPaused)
      inputsSeen++
    const typing = operationsOption?.typing
    const isStopKey =
      type === 'keyDown' &&
      typedEvents.keydown + 1 === (typing?.pausesAtKey ?? 1) &&
      !hasTypingPaused &&
      stopPausesLatestInput()
    if (isStopKey) hasTypingPaused = true
    if (isStopKey && typing?.pausesFromTimer) emitFirstStopOfLatestInput()
    if (isPageDebuggerPaused || (isStopKey && typing?.pausesFromTimer)) {
      lostKeys.push({ type, key })
      return {}
    }
    typedEvents[type === 'keyDown' ? 'keydown' : 'keyup'] += 1
    if (isStopKey) {
      emitFirstStopOfLatestInput()
      await holdInputUntilContinued()
    }
    return {}
  }
  /** Answers one key event of a press: a keyDown counts as the operation's input; the event named by `holdOn` pauses inside the page's handler when a stop follows. */
  const answerKeyEvent = async (
    type: string,
    key: string | undefined,
  ): Promise<unknown> => {
    if (type === 'keyDown') inputsSeen++
    // A key that reaches a paused page is acknowledged and lost: no handler runs, so it has no effect.
    if (isPageDebuggerPaused) {
      lostKeys.push({ type, key })
      return {}
    }
    const held =
      (operationsOption?.press?.holdOn ?? 'keyUp') === type &&
      stopPausesLatestInput()
    if (held) {
      emitFirstStopOfLatestInput()
      await holdInputUntilContinued()
    }
    // The page's handlers ran once the event was answered.
    pressEffects[type === 'keyDown' ? 'keydown' : 'keyup'].add(inputsSeen)
    // The adapter's pause reaches the run over CDP before any `stopped` event.
    if (type === 'keyDown' && operationsOption?.press?.pausesAfterKeyDown)
      emitPause(1, 1, false)
    return {}
  }
  /** Tells whether the result of the action is visible: the single input was sent, or the last operation of a version 3 run was acknowledged. */
  const isResultVisible = (): boolean => {
    if (options.resultStands) return true
    // A run with no operation shows its result once the entry page loaded: there is no input to wait for.
    if (operationsOption && operationsOption.operations.length === 0)
      return true
    const view = run.view()
    return view.operations
      ? view.operations.at(-1)?.ack === 'yes'
      : Boolean(view.operation?.inputDispatched)
  }
  /** Tells whether a declared stop follows the operation the page just received an input for and pauses its handler; after {@link suppressInputPause} the input runs past that stop's line and is answered at once. */
  const stopPausesLatestInput = (): boolean =>
    emitInputPause && indexOfFirstBrowserStopOf(inputsSeen) >= 0
  /** Finds the first browser stop that follows an operation: a server stop never pauses the page's handler, the server renders on its own. */
  function indexOfFirstBrowserStopOf(operationIndex: number): number {
    return (
      operationsOption?.stopOperations.findIndex(
        (stopOperation, index) =>
          stopOperation === operationIndex &&
          (operationsOption.stopParticipants?.[index] ??
            (index === 0 ? (options.participant ?? 'browser') : 'browser')) ===
            'browser',
      ) ?? -1
    )
  }
  /** Keeps the page's answer to an input open until the last stop of its operation was continued. */
  const holdInputUntilContinued = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      inputResolve = resolve
      inputReject = reject
    })
  /** Reports the first stop that follows the operation the page just received an input for. */
  const emitFirstStopOfLatestInput = (): void => {
    const index = indexOfFirstBrowserStopOf(inputsSeen)
    emitPause(
      index === 0 ? 1 : additionalStops[index - 1]!.column,
      index === 0 ? 1 : additionalStops[index - 1]!.line,
      announceInputPause,
    )
  }
  /** Answers one call of a function in a control the run resolved. */
  const answerFunctionCall = (parameters: {
    objectId?: string
    functionDeclaration?: string
    arguments?: { value?: Record<string, unknown> }[]
  }): unknown => {
    const declaration = parameters.functionDeclaration ?? ''
    const argument = parameters.arguments?.[0]?.value ?? {}
    const selector = parameters.objectId?.startsWith('control:')
      ? parameters.objectId.slice('control:'.length)
      : String(argument.selector ?? '')
    const control = operationsOption?.controls?.[selector]
    if (declaration.includes('describeOperationControl'))
      return {
        ready: true,
        tagName: control?.tagName ?? 'input',
        type: control?.type ?? (control?.tagName === 'select' ? '' : 'text'),
        name: control?.name ?? '',
        id: control?.id ?? '',
        autocomplete: control?.autocomplete ?? '',
        multiple: control?.multiple ?? false,
        isContentEditable: false,
        isFocused: true,
      }
    if (declaration.includes('readTypingTarget'))
      return {
        isFocused:
          typedEvents.keydown <
          (operationsOption?.typing?.losesFocusAfterKey ?? Infinity),
        type: control?.type ?? 'text',
        name: control?.name ?? '',
        id: control?.id ?? '',
        autocomplete: control?.autocomplete ?? '',
        counts: { ...typedEvents },
      }
    if (declaration.includes('checkSelectOption')) {
      const option = control?.options?.find(
        (candidate) => candidate.value === argument.value,
      )
      return {
        state: !option ? 'missing' : option.disabled ? 'disabled' : 'available',
      }
    }
    if (declaration.includes('applyNativeValue')) {
      if (operationsOption?.unappliedNativeValue?.includes(selector))
        return { applied: false, reason: 'option-missing' }
      return { applied: true, holdsValue: true }
    }
    if (
      argument.phase === 'verify' &&
      operationsOption?.failValueCheck?.includes(String(argument.selector))
    )
      return {
        ready: false,
        reason:
          operationsOption?.failValueCheckReason ?? 'input-result-changed',
      }
    // A prepared input's focus phase reports the control its selector resolved to; a selector without a declared control reports none.
    const preparedControl =
      typeof argument.selector === 'string' && argument.phase === 'focus'
        ? options.preparedControls?.[argument.selector]
        : undefined
    return { ready: true, ...(preparedControl && { control: preparedControl }) }
  }
  /** Answers what the page evaluates: its location, and the configured DOM conditions, of which the after conditions hold only once the input was sent. */
  const pageEvaluation = (expression: string | undefined): unknown => {
    if (expression === NEXT_PAGES_STATE_EXPRESSION) return nextPagesState()
    if (
      expression === PAGE_PAINT_ENTRIES_EXPRESSION &&
      Array.isArray(options.pagePaints)
    )
      return [...options.pagePaints]
    if (expression === 'document.readyState') return documentReadyState
    if (expression === 'location.href') return 'about:blank'
    if (expression === 'location.pathname') return pagePathname
    if (expression === '[location.origin,location.pathname]')
      return [pageOrigin, pagePathname]
    if (expression === 'location.origin') return pageOrigin
    if (expression === scrollExpression)
      return { scrolled: clickTargetScrolled }
    if (expression?.includes('describePressFocus')) {
      if (expression.includes('"focus":true')) isPressFocusApplied = true
      return operationsOption?.press?.focus ?? DEFAULT_PRESS_FOCUS
    }
    const pressAnswer = pressAfterAnswer(expression)
    if (pressAnswer) return pressAnswer
    // An operation's own after conditions that a test chose never to hold.
    const operationAfterAnswer = operationAfterFailures.get(expression ?? '')
    if (operationAfterAnswer) {
      const happens = whenOperationAfterIsRead
      whenOperationAfterIsRead = undefined
      happens?.()
      return { ready: false, failure: operationAfterAnswer }
    }
    if (
      isAfterExpression(expression) &&
      !isResultVisible() &&
      beforePageElements
    )
      return JSON.parse(
        JSON.stringify(
          runInNewContext(expression, fakePageContext(beforePageElements)),
        ),
      )
    if (isAfterExpression(expression) && !isResultVisible())
      return {
        ready: false,
        failure: { conditionIndex: 0, reason: 'not-visible' },
      }
    if (!ready) return { ready: false, failure: beforeFailure }
    return clickTargetWithoutPoint
      ? { ready: true }
      : { ready: true, x: 12, y: 18 }
  }
  /** Gives the required inspection's path its value at the pause: a theme name, or what a test asked for instead. */
  const requiredInspectionValue = (): unknown => {
    if (requiredValueUnavailable)
      return 'x'.repeat(REPOSITORY_LITERAL_LIMIT_CHARS + 1)
    if (requiredValueObject) return { email: 'learner@example.com' }
    return requiredValueUndefined
      ? undefined
      : (options.capturedValue ?? 'dark')
  }
  /** Evaluates a declared inspection's expression against the scope the stand-in debugger shows at a pause (page and server alike). */
  const evaluateInspection = (expression: string | undefined): unknown =>
    runInNewContext(expression ?? '', {
      nextTheme: requiredInspectionValue(),
      ...options.inspectionScope,
      setTheme() {},
      enabled: false,
      selection: null,
    })
  const proxy = {
    closed: false,
    get onClose() {
      return onClose
    },
    set onClose(listener: () => void) {
      onClose = listener
    },
    on(event: string, listener: (value: unknown) => void): void {
      // The page's pause state follows every pause and resume the run's listener sees, whichever emitter sent it.
      if (event === 'Debugger.paused')
        listeners.set(event, (value) => {
          isPageDebuggerPaused = true
          listener(value)
        })
      else if (event === 'Debugger.resumed')
        listeners.set(event, (value) => {
          isPageDebuggerPaused = false
          listener(value)
        })
      // Several request trackers of one run listen to the same Network event, and the page's channel delivers it to each of them.
      else if (event.startsWith('Network.')) {
        const earlier = listeners.get(event)
        listeners.set(
          event,
          earlier
            ? (value): void => {
                earlier(value)
                listener(value)
              }
            : listener,
        )
      } else listeners.set(event, listener)
    },
    async subscribe(events: string[]): Promise<void> {
      pageSubscriptions.push(...events)
    },
    aggregateScreencastTelemetry(): void {},
    async leaveWorkerThreads(): Promise<void> {},
    close(): void {
      if (this.closed) return
      this.closed = true
      releases.push('cdp')
      inputReject(new Error('CDP disconnected'))
      rejectHeldInsert(new Error('CDP disconnected'))
      rejectHeldScreenshot(new Error('CDP disconnected'))
      rejectContinuation(new Error('DAP disconnected'))
      // A request the channel never answered fails with it, as the real channel's pending requests do.
      for (const held of heldNavigations.splice(0))
        held.reject(new Error('CDP disconnected'))
      for (const late of lateCommitReports.splice(0))
        late.reject?.(new Error('CDP disconnected'))
      for (const held of commandsHeldByNavigation.splice(0))
        held.reject(new Error('CDP disconnected'))
      onClose()
    },
    async request(
      method: string,
      sent?: {
        expression?: string
        url?: string
        type?: string
        key?: string
        start?: ScriptPlace
        end?: ScriptPlace
        scriptId?: string
        urlRegex?: string
        lineNumber?: number
        columnNumber?: number
        text?: string
        objectId?: string
        functionDeclaration?: string
        arguments?: { value?: Record<string, unknown> }[]
        source?: string
        identifier?: string
        accept?: boolean
        contextId?: number
        frameId?: string
        worldName?: string
        requestId?: string
        headers?: { name: string; value: string }[]
        width?: number
        height?: number
      },
      timeout?: number,
    ) {
      const parameters = commandAsWritten(sent)
      if (method.startsWith('Input.')) inputRequests.push(method)
      if (method === 'Emulation.setDeviceMetricsOverride') {
        const { width = 0, height = 0 } = parameters ?? {}
        pageSize = { width, height }
        return {}
      }
      if (method === 'Fetch.enable' || method === 'Fetch.disable') return {}
      if (method === 'Fetch.continueRequest') {
        continuedRequests.push({
          requestId: parameters?.requestId,
          headers: parameters?.headers,
        })
        return {}
      }
      if (
        method === 'Page.getFrameTree' ||
        method === 'Page.createIsolatedWorld'
      )
        documentReads.push({ method, timeoutMs: timeout, sentAtMs: Date.now() })
      // Chrome sends the renderer's main thread a command only once the document navigation that waits for its response commits; the commands of the renderer's IO channel are answered meanwhile.
      if (
        options.navigationHoldsRendererCommands &&
        heldNavigations.length > 0 &&
        /^(?:Runtime\.|Debugger\.|Page\.getFrameTree$|Page\.createIsolatedWorld$)/.test(
          method,
        ) &&
        !CHROME_IO_CHANNEL_METHODS.has(method)
      )
        await new Promise<void>((release, reject) => {
          // A command sent with its own bound fails at that bound, as the real channel's timer ends a command Chrome holds.
          const bound =
            timeout === undefined
              ? undefined
              : setTimeout(
                  () => reject(new CdpRequestTimeoutError(method)),
                  timeout,
                )
          // Either end of the hold clears the bound, so a disconnect leaves no timer behind.
          commandsHeldByNavigation.push({
            release: () => {
              clearTimeout(bound)
              release()
            },
            reject: (error: Error) => {
              clearTimeout(bound)
              reject(error)
            },
          })
        })
      // The page close the Vite library route asks for: acknowledged, then the page is detached (unless it stays listed).
      if (method === 'Page.close') {
        if (options.firstCloseFailsAfter && pageCloseAttempts++ === 0) {
          options.onFirstCloseStarted?.()
          await options.firstCloseFailsAfter
          throw new Error('The page close failed late')
        }
        releases.push('page')
        // js-debug reports no detach on its page proxy: it ends the page's debug session instead.
        if (options.pageCloseEndsSession)
          setImmediate(() => run.terminated(selected))
        else if (!options.pageStaysAfterClose)
          listeners.get('Inspector.detached')?.({ reason: 'target_closed' })
        return {}
      }
      if (method === 'Runtime.evaluate')
        evaluatedExpressions.push(parameters?.expression ?? '')
      // The main frame's document: its loader is the one the last commit named.
      if (method === 'Page.getFrameTree') {
        // An incomplete answer of a debugger's proxy: no frame tree at all.
        if (options.paintReadDocument === 'frame-tree-without-frame') return {}
        // A document that committed after the server paused, before this first read reached the page; its commit event has not reached the run.
        if (
          options.paintReadDocument === 'committed-before-first-read' &&
          documentReads.filter((read) => read.method === 'Page.getFrameTree')
            .length === 1
        )
          navigationCount++
        return {
          frameTree: {
            frame: { id: 'main', loaderId: `loader-${navigationCount}` },
          },
        }
      }
      // An isolated world made in the main frame's document, unless a test makes the page refuse it.
      if (method === 'Page.createIsolatedWorld') {
        if (options.paintReadDocument === 'world-refused')
          throw new Error('No frame for given id found')
        // An answer without the world's context: a read sent with it would run in the page's own world.
        if (options.paintReadDocument === 'world-without-id') return {}
        const contextId = isolatedWorlds.length + 1
        isolatedWorlds.push({
          frameId: parameters?.frameId,
          worldName: parameters?.worldName,
          contextId,
          screenshotsBefore: screenshotCount,
        })
        return { executionContextId: contextId }
      }
      if (
        method === 'Runtime.evaluate' &&
        parameters?.expression === PAGE_PAINT_ENTRIES_EXPRESSION
      ) {
        paintReads.push({ contextId: parameters.contextId, timeoutMs: timeout })
        // A read of the paint entries a test makes fail, as a page whose document is gone fails it; a read in a world a test made lose its document fails the same way.
        if (
          options.pagePaints === 'refused' ||
          (parameters.contextId !== undefined &&
            options.paintReadDocument === 'world-lost')
        )
          throw new Error('Cannot find context with specified id')
        // A read the page never answers fails at the client's bound, as the real channel's timer ends it.
        if (options.pagePaints === 'unanswered')
          return new Promise<never>((_resolve, reject) => {
            setTimeout(
              () => reject(new CdpRequestTimeoutError(method)),
              timeout ?? 0,
            )
          })
      }
      // The page enables its Network domain unless a test makes it refuse, as an editor without the domain does.
      if (method === 'Network.enable') {
        networkEnableRequests++
        if (options.networkEnableRefusal !== undefined)
          throw new Error(options.networkEnableRefusal)
        return {}
      }
      // After the input, the after conditions answer the failure a test chose, and every read of them is counted.
      if (
        method === 'Runtime.evaluate' &&
        isAfterExpression(parameters?.expression) &&
        isResultVisible()
      ) {
        afterReadCount++
        if (afterFailure) {
          const happens = whenAfterIsRead
          whenAfterIsRead = undefined
          happens?.()
          return { result: { value: { ready: false, failure: afterFailure } } }
        }
        if (afterPageElements) {
          const shown = afterPageElements
          return {
            result: {
              value: JSON.parse(
                JSON.stringify(
                  runInNewContext(
                    parameters.expression,
                    fakePageContext(shown),
                  ),
                ),
              ),
            },
          }
        }
      }
      // The initial inputs: one editable control per selector, focused and verified, whose insert answers unless it is held.
      if (
        method === 'Runtime.evaluate' &&
        parameters?.expression?.startsWith('(function selectInput')
      )
        return { result: { subtype: 'node', objectId: 'input-control' } }
      // A version 3 operation's control: its selector travels in the object id, so a later call on it knows which control it is.
      if (
        method === 'Runtime.evaluate' &&
        parameters?.expression?.startsWith('(function selectControl')
      ) {
        if (operationsOption?.selectControlFailsWith)
          throw new Error(operationsOption.selectControlFailsWith)
        const quoted = /\)\(("(?:[^"\\]|\\.)*"),\[/.exec(
          parameters.expression,
        )?.[1]
        const selector: string = quoted ? JSON.parse(quoted) : ''
        if (operationsOption?.missingControls?.includes(selector))
          return { result: { type: 'undefined' } }
        return {
          result: { subtype: 'node', objectId: `control:${selector}` },
        }
      }
      if (
        method === 'Runtime.callFunctionOn' &&
        parameters?.objectId !== 'document'
      ) {
        const answer = {
          result: { value: answerFunctionCall(parameters ?? {}) },
        }
        // A number or select value is the operation's input: its stop, if any, pauses inside the page's handlers.
        if (parameters?.functionDeclaration?.includes('applyNativeValue')) {
          inputsSeen++
          if (stopPausesLatestInput()) {
            emitFirstStopOfLatestInput()
            await holdInputUntilContinued()
          }
        }
        return answer
      }
      if (method === 'Runtime.releaseObject') return {}
      if (method === 'Input.insertText') {
        insertedTexts.push(String(parameters?.text))
        if (operationsOption) {
          inputsSeen++
          if (stopPausesLatestInput()) {
            emitFirstStopOfLatestInput()
            await holdInputUntilContinued()
          }
          return {}
        }
        // A held insert is answered only by the transport closing, as a lost reply is.
        if (options.holdInputInsert)
          return new Promise<never>((_resolve, reject) => {
            rejectHeldInsert = reject
          })
        return {}
      }
      // The document that stands, looked at before a typed value goes to it.
      if (parameters?.expression?.startsWith('globalThis\n'))
        return { result: { objectId: 'document' } }
      const askedInDocument =
        method === 'Runtime.callFunctionOn'
          ? String(parameters?.functionDeclaration)
          : undefined
      if (askedInDocument?.includes('location.href'))
        return { result: { value: [`${pageOrigin}/`, pageOrigin] } }
      const gateExpression =
        askedInDocument ??
        (method === 'Runtime.evaluate' ? parameters?.expression : undefined)
      // The secret frame gate's in-page observer: installed on a password control, it reports the time a script made the control draw its text.
      if (gateExpression?.includes(SECRET_FRAME_OBSERVER_GLOBAL)) {
        if (options.isGateUnanswered?.())
          throw new CdpRequestTimeoutError(method)
        const expression = gateExpression
        if (expression.startsWith('window['))
          return {
            result: {
              value: {
                now: Date.now(),
                open: secretVisibleSince,
                unsafe: [],
                crossOriginOpen: crossOriginDrawnSince,
                crossOrigin: [...crossOriginClosed],
                ...(secretVisibleSince !== null && {
                  reason: 'control-not-password',
                }),
              },
            },
          }
        const quoted = /\)\(("(?:[^"\\]|\\.)*"),/.exec(expression)?.[1]
        const observedSelector = quoted ? JSON.parse(quoted) : ''
        // A version 1 or 2 prepared control is described by `preparedControls`; an operation's by its own controls.
        const control =
          operationsOption?.controls?.[observedSelector] ??
          options.preparedControls?.[observedSelector]
        // A prepared input whose control the test never described is no secret control the stand-in observer could dispute: it reads as a safe password control.
        const undescribedPreparedInput =
          control === undefined &&
          options.initialInputs?.some(
            (input) => input.selector === observedSelector,
          ) === true
        return {
          result: {
            value:
              undescribedPreparedInput ||
              ((control && 'observedType' in control
                ? control.observedType
                : undefined) ?? control?.type) === 'password'
                ? { ok: true, origin: 1 }
                : { ok: false, reason: 'control-not-password' },
          },
        }
      }
      if (
        method === 'Runtime.evaluate' &&
        parameters?.expression === 'document.readyState'
      ) {
        readyStateReadsStarted++
        if (rejectNextReadyStateRead) {
          rejectNextReadyStateRead = false
          throw new Error('Execution context was destroyed.')
        }
        // A held read answers only after the test releases it, as a read does while the page's JS is paused.
        if (readyStateHold) {
          await readyStateHold
          return { result: { value: pageEvaluation(parameters.expression) } }
        }
      }
      const counter = /^performance\.eventCounts\.get\("(\w+)"\)$/.exec(
        parameters?.expression ?? '',
      )?.[1]
      if (counter === 'keydown' || counter === 'beforeinput')
        return { result: { value: typedEvents[counter] } }
      if (method === 'Runtime.evaluate')
        return { result: { value: pageEvaluation(parameters?.expression) } }
      if (method === 'Storage.getCookies')
        return {
          cookies: (options.cookies ?? []).map((cookie) => ({
            domain: 'localhost',
            ...cookie,
          })),
        }
      if (method === 'Page.navigate') {
        navigations.push(String(parameters?.url))
        pageSizesOfLoads.push(pageSize)
        navigateTimeouts.push(timeout)
        // The test sends what the browser reports of an address that an operation opens.
        if (navigations.length > 1 && options.openedAddress) {
          inputsSeen++
          // A closed page answers what it was still asked for with a refusal, as the held navigations below.
          const closed = new Promise<never>((_, reject) => {
            heldNavigations.push({
              url: String(parameters?.url),
              reject,
              answer: () => undefined,
            })
          })
          return Promise.race([
            options.openedAddress(String(parameters?.url)),
            closed,
          ])
        }
        if (options.loadingFromNavigation === navigations.length)
          documentReadyState = 'loading'
        // What follows the entry document's commit: the page's breakpoints bind and its module is parsed.
        const settleCommittedDocument = (): void => {
          bound = !rejectBinding
          // VS Code can surface a bound source stop during hydration when Codebook arms its breakpoint too early.
          if (
            stopAtStartupBreakpoint &&
            keptBreakpoints.some(
              (breakpoint) => breakpoint.id === 'owned-breakpoint',
            )
          ) {
            run.onEvent(selected, {
              seq: ++requestSequence,
              type: 'event',
              event: 'stopped',
              body: { threadId: 1, reason: 'breakpoint' },
            })
          }
          // js-debug can resume internal source-map stops without exposing a DAP stop.
          if (emitPreparationResume) emitCdpPause()
          // A library module that only the operation loads is not parsed with the page, and neither is a file a test keeps from it.
          if (!options.viteLibrary?.lazy && !areStopModulesWithheld)
            listeners.get('Debugger.scriptParsed')?.({
              scriptId: 'actual',
              url: options.pageLoadsFirstFileAs
                ? new URL(`/${options.pageLoadsFirstFileAs}`, bundle.scriptUrl)
                    .href
                : announcedPageUrlOf(bundle.scriptUrl),
              executionContextId: 1,
            })
          if (emitPreparationResume) {
            listeners.get('Debugger.resumed')?.({})
            emitCdpPause()
            listeners.get('Debugger.resumed')?.({})
          }
        }
        if (options.holdNavigation && options.serverRuntime) {
          const url = String(parameters?.url)
          return new Promise<object>((resolve, reject) => {
            heldNavigations.push({
              url,
              reject,
              answer: () => {
                listeners.get('Page.frameNavigated')?.({
                  frame: {
                    id: 'main',
                    url,
                    loaderId: `loader-${++navigationCount}`,
                  },
                })
                // The held document is parsed once it commits, as an answered navigation's is.
                settleCommittedDocument()
                resolve({})
              },
            })
          })
        }
        // PHP answers the document before the browser commits it.
        if (options.laravel?.pageLeadsTo) {
          // Nobody answers there, so the redirect is the last the browser tells of this document.
          listeners.get('Network.requestWillBeSent')?.({
            requestId: 'entry-document',
            type: 'Document',
            request: { url: options.laravel.pageLeadsTo, method: 'GET' },
            redirectResponse: { status: 302, url: String(parameters?.url) },
          })
        } else if (options.laravel) {
          const requestId = 'entry-document'
          const { pageCookie } = options.laravel
          listeners.get('Network.requestWillBeSentExtraInfo')?.({
            requestId,
            headers: {},
            associatedCookies: pageCookie
              ? [{ blockedReasons: [], cookie: { value: pageCookie } }]
              : [],
          })
          listeners.get('Network.responseReceived')?.({
            requestId,
            loaderId: requestId,
            type: 'Document',
            response: {
              status: options.laravel.pageStatus ?? 200,
              url: String(parameters?.url),
              mimeType: 'text/html',
            },
          })
          listeners.get('Network.loadingFinished')?.({ requestId })
        }
        // The page commits now; the commit event, and with 'answer-and-event' the answer too, reach the run only when the test reports them.
        if (options.lateCommitReport && options.serverRuntime) {
          const url = String(parameters?.url)
          const answer = {
            frameId: 'main',
            loaderId: `loader-${++navigationCount}`,
          }
          settleCommittedDocument()
          const reportEvent = (): void =>
            listeners.get('Page.frameNavigated')?.({
              frame: { id: 'main', url, loaderId: answer.loaderId },
            })
          if (options.lateCommitReport === 'event') {
            lateCommitReports.push({ report: reportEvent })
            return answer
          }
          return new Promise<object>((resolve, reject) => {
            lateCommitReports.push({
              report: () => {
                reportEvent()
                resolve(answer)
              },
              reject,
            })
          })
        }
        // A saved-session run's page reports the document it commits: the path asked for, or the one a test chose it lands on.
        if (options.savedSession) {
          // The landing may carry a query, as a redirect to sign-in carries its callback; the page's pathname has none.
          const landing =
            options.navigationLandings?.[navigations.length - 1] ??
            options.navigationLandsOn ??
            new URL(String(parameters?.url)).pathname
          pagePathname = landing.split('?')[0]!
          if (options.entryDocument)
            listeners.get('Network.responseReceived')?.({
              requestId: 'entry-document',
              frameId: 'main',
              type: 'Document',
              response: {
                status: options.entryDocument.status,
                url: `${localhostOrigin}${options.entryDocument.path ?? landing}`,
              },
            })
          listeners.get('Page.frameNavigated')?.({
            frame: {
              id: 'main',
              url: `${localhostOrigin}${landing}`,
              loaderId: `loader-${++navigationCount}`,
            },
          })
        }
        // A run with a scripted server commits the entry document for the main frame's loader, as the entry-load phase waits for.
        else if (options.serverRuntime)
          listeners.get('Page.frameNavigated')?.({
            frame: {
              id: 'main',
              url: String(parameters?.url),
              loaderId: `loader-${++navigationCount}`,
            },
          })
        if (options.adapter)
          listeners.get('Page.frameNavigated')?.({
            frame: { id: 'main', url: String(parameters?.url) },
          })
        // A dependency-optimizer reload that lands while the entry page is still loading, with new bytes served.
        if (options.adapter && options.reloadDuringEntryLoad) {
          servedJavascript = `${javascript}\n// ?v=late-reload`
          listeners.get('Page.frameNavigated')?.({
            frame: { id: 'main', url: String(parameters?.url) },
          })
        }
        settleCommittedDocument()
        return {}
      }
      if (method === 'Debugger.getScriptSource')
        return {
          scriptSource:
            laterScriptTexts.get(parameters?.scriptId ?? '') ??
            executedScriptSource ??
            servedJavascript,
        }
      if (method === 'Runtime.getProperties') {
        const index = Number(parameters?.objectId?.replace('paused-scope-', ''))
        const names = options.pausedScopes?.[index] ?? []
        return { result: names.map((name) => ({ name })) }
      }
      if (method === 'Debugger.evaluateOnCallFrame') {
        callFrameEvaluationsStarted++
        // A held evaluation answers only after the test releases it: the pause is accepted but its observation is not committed yet.
        if (callFrameEvaluationHold) await callFrameEvaluationHold
        try {
          return {
            result: { value: evaluateInspection(parameters?.expression) },
          }
        } catch (error) {
          // V8 answers what the evaluation threw with its class and message: an EvalError stands in for its side-effect refusal under throwOnSideEffect, and a name the scope does not hold throws its ReferenceError (`revenue is not defined`). That error comes from the evaluation's own context, so its shape is read, not its class.
          const thrown =
            typeof error === 'object' &&
            error !== null &&
            'name' in error &&
            'message' in error
              ? {
                  className: String(error.name),
                  message: String(error.message),
                }
              : undefined
          return {
            result: { type: 'undefined' },
            exceptionDetails: {
              exceptionId: 1,
              text: 'Unavailable test local',
              lineNumber: 0,
              columnNumber: currentColumn - 1,
              ...(thrown
                ? {
                    exception: {
                      type: 'object' as const,
                      subtype: 'error' as const,
                      className: thrown.className,
                      description: `${thrown.className}: ${thrown.message}`,
                    },
                  }
                : {}),
            },
          }
        }
      }
      if (method === 'Network.getRequestPostData') {
        if (options.longFormBody === undefined)
          throw new Error('No post data available for the request')
        await new Promise((resolve) => setTimeout(resolve, 300))
        return { postData: options.longFormBody }
      }
      if (method === 'Network.getResponseBody') {
        if (options.responseBody === undefined)
          throw new Error('No resource with given identifier found')
        return { body: options.responseBody, base64Encoded: false }
      }
      if (method === 'Page.captureScreenshot') {
        screenshotCount += 1
        screenshotsSentAtMs.push(Date.now())
        options.onScreenshot?.()
        // A held capture is answered only by the transport closing, as a lost reply is.
        if (options.holdScreenshot)
          return new Promise<never>((_resolve, reject) => {
            rejectHeldScreenshot = reject
          })
        // A request the page never answers fails as the client's bound ends it.
        if (options.timedOutScreenshots?.includes(screenshotCount)) {
          // Another document commits while the screenshot waits: the frame tree names its loader from now on.
          if (options.paintReadDocument === 'new-document') navigationCount++
          throw new CdpRequestTimeoutError(method)
        }
        return { data: screenshot }
      }
      if (method === 'Input.dispatchKeyEvent') {
        keys.push({ type: parameters?.type, key: parameters?.key })
        return operationsOption?.typing
          ? answerTypedKey(String(parameters?.type), parameters?.key)
          : answerKeyEvent(String(parameters?.type), parameters?.key)
      }
      if (method === 'Input.dispatchMouseEvent') {
        mouse.push({ type: parameters?.type, timeout })
        if (parameters?.type === 'mousePressed') return {}
        // A version 3 click: answered at once unless a stop follows it and pauses inside the click's handler.
        if (operationsOption) {
          inputsSeen++
          if (!stopPausesLatestInput()) return {}
          emitFirstStopOfLatestInput()
          return holdInputUntilContinued().then(() => ({}))
        }
        const pending = new Promise<void>((resolve, reject) => {
          inputResolve = resolve
          inputReject = reject
        })
        // A debugger that verifies only some lines pauses where the first stop's breakpoint was requested.
        const requested = verifiableLines
          ? keptBreakpoints.find(
              (candidate) => candidate.id === 'owned-breakpoint',
            )?.location.range.start
          : undefined
        // A first stop that was requested a second time has a later owned breakpoint; it pauses where that one is bound.
        const requestedAgain = stopCount
          ? undefined
          : keptBreakpoints.find((candidate) =>
              candidate.id.startsWith('owned-breakpoint-'),
            )?.location.range.start
        if (emitInputPause && requestedAgain)
          emitPause(
            laterStopBinding?.column ?? requestedAgain.character + 1,
            laterStopBinding?.line ?? requestedAgain.line + 1,
          )
        else if (emitInputPause)
          emitPause(
            firstStopBinding?.column ??
              (requested ? requested.character + 1 : undefined),
            firstStopBinding?.line ??
              (requested ? requested.line + 1 : undefined) ??
              fixture?.declaredLine,
          )
        return pending
      }
      if (method === 'Page.addScriptToEvaluateOnNewDocument') {
        newDocumentScripts.push(parameters?.source ?? '')
        return { identifier: `document-script-${newDocumentScripts.length}` }
      }
      if (method === 'Page.removeScriptToEvaluateOnNewDocument') {
        endedDocumentScripts.push(parameters?.identifier ?? '')
        return {}
      }
      if (method === 'Page.handleJavaScriptDialog') {
        dialogAnswers.push(parameters?.accept === true)
        return {}
      }
      // The runtime names a breakpoint set by a pattern with that pattern.
      if (method === 'Debugger.setBreakpointByUrl')
        return {
          breakpointId: `br:2:${parameters?.lineNumber}:${parameters?.columnNumber}:${parameters?.urlRegex}`,
          locations: [],
        }
      if (
        method === 'Debugger.getPossibleBreakpoints' &&
        possibleBreakLocations &&
        parameters?.start
      ) {
        const { range, answer } = answerBreakLocationRequest(
          possibleBreakLocations,
          'actual',
          { start: parameters.start, end: parameters.end },
        )
        breakLocationRequests.push(range)
        breakLocationRequestTimeoutsMs.push(timeout)
        return answer
      }
      // Chrome answers an empty list while the page's `Performance` domain is not enabled.
      if (method === 'Performance.getMetrics') return { metrics: [] }
      throw new Error(`Unexpected CDP request: ${method}`)
    },
    /** The quiet path answers as the journaled one does; only the real Cdp differs in what it journals. */
    requestQuietly(
      method: string,
      parameters?: Record<string, unknown>,
      timeout?: number,
    ) {
      const answer = (): Promise<unknown> =>
        (
          this as unknown as {
            request(m: string, p?: unknown, t?: number): Promise<unknown>
          }
        ).request(method, parameters, timeout)
      // The run's only quiet `Performance.getMetrics` is the flush before a pause's request fact: answered as any other, held until a test releases it, or failed as a test chose.
      if (method === 'Performance.getMetrics') {
        pageRequestFlushTimeouts.push(timeout)
        if (options.pageRequestFlush === 'timed-out')
          return Promise.reject(new CdpRequestTimeoutError(method))
        if (options.pageRequestFlush === 'refused')
          return Promise.reject(
            new Error("'Performance.getMetrics' wasn't found"),
          )
        const hold = pageRequestFlushHold
        pageRequestFlushHold = undefined
        if (hold) return hold.then(answer)
      }
      return answer()
    },
  }
  const documents = [
    {
      uri: { scheme: 'file', fsPath: sourcePath },
      isDirty: false,
      text: source,
      getText() {
        return this.text
      },
    },
  ]
  // The scripted Node participant of a run that declares server stops (opt in with `serverRuntime`).
  // A Pages run seals its server stops from the page's server compile, so the Next server executes that `(pages-dir-node)` module.
  // An API-route run is a Pages run whose server stop is sealed at its pause, from the `(api-node)` layer, not from the page's server compile.
  const isPagesServer = Boolean(
    options.nextPages &&
    options.serverRuntime &&
    options.serverSeal !== 'api-node',
  )
  const serverScriptUrl = options.apiServer
    ? // The API's modules are plain files the Node process loads: the debugger announces their file URL.
      pathToFileURL(sourcePath).href
    : isPagesServer
      ? library
        ? `webpack-internal:///(pages-dir-node)/${library.runtimePath}`
        : `webpack-internal:///(pages-dir-node)/./${packageSourcePath}`
      : library?.appRouterServer
        ? library.appRouterServer.rscAddress
        : `webpack-internal:///(${serverLayerOf(options.serverSeal)})/./${packageSourcePath}`
  const serverParticipant = options.serverRuntime
    ? createServerParticipant({
        run: () => run,
        sourcePath,
        javascript:
          library?.moduleJavascript ??
          pagesBuild?.serverModuleJavascript ??
          javascript,
        scriptUrl: serverScriptUrl,
        sourceMap: library?.moduleMap ?? bundle.sourceMap,
        workspace: packageDirectory,
        defaultRoute: options.serverRuntime.route ?? null,
        evaluateOnCallFrame: evaluateInspection,
        breakpoints: keptBreakpoints,
        released: (name) => releases.push(name),
      })
    : undefined
  const serverLaunches: DebugSession['configuration'][] = []
  // The compiled App paths manifest the run reads to know the entry route's pattern; a Pages run reads the Pages manifest the build harness wrote.
  if (options.serverRuntime && !isPagesServer && !options.nextPages) {
    const entryPathname = (options.entryPath ?? '/').split(/[?#]/)[0]!
    const stem = entryPathname === '/' ? '' : entryPathname.replace(/\/$/, '')
    const manifestPath = join(
      packageDirectory,
      '.next/dev/server/app-paths-manifest.json',
    )
    await mkdir(dirname(manifestPath), { recursive: true })
    await writeFile(
      manifestPath,
      JSON.stringify(
        options.serverRuntime.appPaths ?? {
          [`${stem}/page`]: `app${stem}/page.js`,
        },
      ),
    )
  }
  const windowState = { focused: !options.startsBehindAnotherWindow }
  const focusListeners = new Set<(state: { focused: boolean }) => void>()
  const vscode = {
    ...(options.startsBehindAnotherWindow
      ? {
          window: {
            state: windowState,
            onDidChangeWindowState: (
              listener: (state: { focused: boolean }) => void,
            ): { dispose(): void } => {
              focusListeners.add(listener)
              return { dispose: () => void focusListeners.delete(listener) }
            },
          },
        }
      : {}),
    workspace: {
      textDocuments: documents,
      getWorkspaceFolder: () => undefined,
    },
    debug: {
      breakpoints,
      addBreakpoints(added: TestBreakpoint[]): void {
        breakpoints.push(...added)
        for (const breakpoint of added) keepUnlessTaken(breakpoint)
        // An adapter answers one file at a time: the file of the breakpoint just added.
        if (serverParticipant)
          queueMicrotask(() =>
            serverParticipant.acknowledgeBreakpoints(
              added[0]?.location.uri?.fsPath,
            ),
          )
        // The editor sends every breakpoint to the page's session too; an App Router server run's page numbers them ({@link browserAdapterIdOf}).
        if (library?.appRouterServer)
          queueMicrotask(() => acknowledgeBrowserBreakpoints())
      },
      async startDebugging(
        _folder: unknown,
        config: DebugSession['configuration'],
        _startOptions?: DebugSessionOptions,
      ): Promise<boolean> {
        if (!serverParticipant) throw new Error('No server participant')
        serverLaunches.push(config)
        Object.assign(serverParticipant.rootSession.configuration, config)
        Object.assign(serverParticipant.session.configuration, config)
        // js-debug announces its silent root first; the server's target session is its child.
        run.addSession(serverParticipant.rootSession)
        run.addSession(serverParticipant.session)
        options.onServerDebuggingStarted?.(serverParticipant)
        return true
      },
      removeBreakpoints(removed: TestBreakpoint[]): void {
        for (const list of [breakpoints, keptBreakpoints])
          for (const breakpoint of removed) {
            const index = list.findIndex(
              (candidate) => candidate.id === breakpoint.id,
            )
            if (index >= 0) list.splice(index, 1)
          }
        releases.push('owned breakpoint')
        const sequence = ++requestSequence
        run.onRequest(selected, {
          seq: sequence,
          type: 'request',
          command: 'setBreakpoints',
          arguments: {
            // A provisional breakpoint is placed in the real path of its file; the sealed bundle's path is the harness's.
            source: { path: removed[0]?.location.uri?.fsPath ?? sourcePath },
            breakpoints: keptBreakpoints.map((breakpoint) =>
              sourceBreakpointRequest(breakpoint.location.range.start),
            ),
          },
        })
        if (serverParticipant)
          queueMicrotask(() =>
            serverParticipant.acknowledgeBreakpoints(
              removed[0]?.location.uri?.fsPath,
            ),
          )
        if (removedAck)
          queueMicrotask(() =>
            run.onResponse(selected, {
              seq: ++requestSequence,
              type: 'response',
              command: 'setBreakpoints',
              request_seq: sequence,
              success: true,
              body: {
                breakpoints: keptBreakpoints.map((breakpoint) => ({
                  line: breakpoint.location.range.start.line + 1,
                  column: breakpoint.location.range.start.character + 1,
                })),
              },
            }),
          )
      },
      stopDebugging: async (): Promise<void> => {
        releases.push('debugger')
        debuggersHaveStopped()
        run.terminated(root)
        run.terminated(selected)
        if (serverParticipant) {
          run.terminated(serverParticipant.session)
          run.terminated(serverParticipant.rootSession)
        }
      },
    },
    Uri: { file: (path: string) => ({ scheme: 'file', fsPath: path }) },
    Position: class {
      constructor(
        readonly line: number,
        readonly character: number,
      ) {}
    },
    Location: class {
      readonly range
      constructor(
        readonly uri: unknown,
        position: unknown,
      ) {
        this.range = { start: position }
      }
    },
    SourceBreakpoint: class {
      readonly id =
        ++breakpointCount === 1
          ? 'owned-breakpoint'
          : `owned-breakpoint-${breakpointCount}`
      constructor(readonly location: unknown) {}
    },
  }
  // The entry path the run passed to each readiness check of the stand-in server, in order.
  const readyEntryPaths: (string | undefined)[] = []
  /**
   * Plays the launcher's readiness request for the run's record: it is sent, then it ends with the scripted answer or without one (`readinessFailure`).
   * @param observer - The run's record, as the launcher gets it.
   * @param status - The status the stand-in server answers.
   * @throws The error a request that ended without an answer rejects with.
   */
  const playReadinessRequest = (
    observer: ReadinessObserver | undefined,
    status: number,
  ): void => {
    observer?.sent()
    const failure = options.nextPages?.readinessFailure
    if (!failure) {
      observer?.closed({ status })
      return
    }
    observer?.closed({ outcome: failure })
    const error = new Error(
      failure === 'timeout'
        ? 'The operation was aborted due to timeout'
        : 'fetch failed',
    )
    if (failure === 'timeout') error.name = 'TimeoutError'
    throw error
  }
  /**
   * Plays a readiness request that was sent and gets no answer (`nextPages.readinessUnanswered`): it ends only when the run is cancelled, and its record closes with the outcome the real launcher names for that rejection.
   * @param observer - The run's record, as the launcher gets it.
   * @param signal - The run's stop signal, which the request carries.
   * @throws The signal's reason once the run is cancelled.
   */
  const holdReadinessRequestUnanswered = (
    observer: ReadinessObserver | undefined,
    signal: AbortSignal,
  ): Promise<never> => {
    observer?.sent()
    return new Promise<never>((_resolve, reject) =>
      signal.addEventListener('abort', () => {
        observer?.closed({
          outcome: readinessOutcomeOfError(signal.reason, signal),
        })
        reject(signal.reason)
      }),
    )
  }
  const readinessGate = defer<void>()
  let readinessRequestHeld = false
  /** Sends the readiness request and keeps it open until {@link readinessGate} is released, when the options hold it. */
  const holdReadinessRequest = async (
    observer: ReadinessObserver | undefined,
    signal: AbortSignal,
  ): Promise<void> => {
    if (!options.holdReadiness) return
    observer?.sent()
    readinessRequestHeld = true
    // The run's stop ends the request, as it ends a real one; the request is no longer held either way.
    try {
      await Promise.race([
        readinessGate.promise,
        new Promise<never>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          }),
        ),
      ])
    } finally {
      readinessRequestHeld = false
    }
  }
  let applicationRunning = true
  let answerOfListener: AnswerOfListener | undefined
  const serverOutput = (): string =>
    options.serverOutput?.() ?? options.nextPages?.outputTail ?? ''
  const fakeApplication = {
    // The spawned CLI's process id and liveness, which the reverse-proxy gate binds its proof to.
    pid: 5150,
    isRunning: (): boolean => applicationRunning,
    listening: async (signal: AbortSignal): Promise<string> => {
      reverseProxyOrder.push('listening')
      if (options.listeningAfterMs)
        await new Promise((resolveWait) =>
          setTimeout(resolveWait, options.listeningAfterMs),
        )
      signal.throwIfAborted()
      return serverOrigin
    },
    assertRunning: (): void => {
      if (options.exitedWith) throw new Error(options.exitedWith)
    },
    ownEnding: async (): Promise<Error | undefined> => {
      const ending = await options.serverEnding?.()
      return ending === undefined ? undefined : new Error(ending)
    },
    ready: async (
      signal: AbortSignal,
      entryPath?: string,
      observer?: ReadinessObserver,
      declaredOrigin?: string,
    ) => {
      reverseProxyOrder.push('ready')
      declaredOriginsSeen.push(declaredOrigin)
      readyEntryPaths.push(entryPath)
      if (options.launchFailure) throw new Error(options.launchFailure)
      releases.push('application acquired')
      await holdReadinessRequest(observer, signal)
      const status = options.readyAnswer ?? 200
      playReadinessRequest(observer, status)
      // An answer that is not OK rejects with the launcher's own sentence, after the record closed with its status.
      if (status !== 200)
        throw new Error(
          entryPath === undefined || entryPath === '/'
            ? `Application root failed: ${status}: ${options.nextPages?.outputTail ?? ''}`
            : `Selected application page failed or redirected: ${status}. Select the actual entry path and prerequisites.`,
        )
      return serverOrigin
    },
    // The structured entry check of a Pages-capable run: the scripted answer, described by the real code, never fetched.
    readyEntry: async (
      signal: AbortSignal,
      entryPath: string,
      signInPaths?: readonly string[],
      observer?: ReadinessObserver,
      declaredOrigin?: string,
    ) => {
      reverseProxyOrder.push('readyEntry')
      declaredOriginsSeen.push(declaredOrigin)
      entryChecks.push(entryPath)
      // A data function that hangs keeps the sent request unanswered until the run is cancelled.
      if (options.nextPages?.readinessUnanswered)
        await holdReadinessRequestUnanswered(observer, signal)
      // A first compile that has not finished answers only when the run is cancelled.
      if (options.entryHangs)
        await new Promise<never>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        )
      if (options.launchFailure) throw new Error(options.launchFailure)
      releases.push('application acquired')
      await holdReadinessRequest(observer, signal)
      const origin = serverOrigin,
        answer = options.entryAnswer ??
          options.nextPages?.entry ?? { status: 200 }
      playReadinessRequest(observer, answer.status)
      return {
        origin,
        entry: describeNextEntryResponse(
          answer.status,
          answer.location ?? null,
          `${origin}${entryPath}`,
          origin,
          signInPaths,
          declaredOrigin,
        ),
      }
    },
    confirmAppEntry: async (
      signal: AbortSignal,
      _entryPath: string,
      entry: NextEntryResponse,
      _observer?: ReadinessObserver,
      declaredOrigin?: string,
    ): Promise<void> => {
      reverseProxyOrder.push('confirmAppEntry')
      declaredOriginsSeen.push(declaredOrigin)
      appEntryConfirmations.push(entry)
      // A root request that does not answer settles only when the run is cancelled.
      if (options.appEntryConfirmationHangs)
        await new Promise<never>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        )
    },
    outputTail: () => serverOutput(),
    printedBytes: (): number => Buffer.byteLength(serverOutput()),
    judgeRawOutput: <Verdict>(
      judge: (output: string) => Verdict,
      fromByte = 0,
    ): Verdict =>
      judge(Buffer.from(serverOutput()).subarray(fromByte).toString('utf8')),
    ...serverParticipant?.application,
    close: async (): Promise<void> => {
      // A server whose stop failed once is still running, as the run must assume.
      if (options.applicationCloseFailsOnce && applicationCloseAttempts++ === 0)
        throw new Error('The owned server did not confirm its exit')
      applicationRunning = false
      releases.push('application')
    },
  }
  // The gate's dependencies for a `reverseProxy` run: a test's own stand-in, else one that lets the check pass; each call is journaled in `reverseProxyOrder`.
  const proxyDependencies = options.reverseProxy?.dependencies
  const reverseProxyStandIns: Partial<ReverseProxyDependencies> = {
    lookup: (hostname, lookupOptions) => {
      reverseProxyOrder.push('lookup')
      return (
        proxyDependencies?.lookup?.(hostname, lookupOptions) ??
        Promise.resolve([{ address: '127.0.0.1', family: 4 }])
      )
    },
    readSystemCertificates: (input, signal) => {
      reverseProxyOrder.push('certificates')
      return (
        proxyDependencies?.readSystemCertificates?.(input, signal) ??
        Promise.resolve({ ok: true as const, certificates: ['stand-in'] })
      )
    },
    prove: (input, signal) => {
      reverseProxyOrder.push('prove')
      return (
        proxyDependencies?.prove?.(input, signal) ??
        Promise.resolve({ ok: true as const, serverPid: 5151 })
      )
    },
    probe: (input, signal) => {
      reverseProxyOrder.push('probe')
      return (
        proxyDependencies?.probe?.(input, signal) ??
        Promise.resolve({
          ok: true as const,
          address: input.expectedAddress,
          port: input.expectedPort,
          cleanupConfirmed: true,
        })
      )
    },
    // The answering process is a child of the stand-in server's group.
    processGroupOf:
      proxyDependencies?.processGroupOf ??
      ((): Promise<number | undefined> => Promise.resolve(5150)),
    isProcessAlive:
      proxyDependencies?.isProcessAlive ?? ((): boolean => applicationRunning),
  }
  const breakpointModule = await loadModule<
    typeof OwnedRepositoryBreakpointModule
  >(resolve(__dirname, '../../ownedRepositoryBreakpoint.js'), { vscode })
  // The stand-in Vite, which a `laravel-dev` run gets through Laravel's side.
  let viteAdapter: object = {}
  const runtimeModule = await loadBrowserRun(
    withExpoStandIns(options, {
      vscode,
      ...(options.runtimeConstants
        ? await loadConstantsWith(options.runtimeConstants)
        : {}),
      './ownedRepositoryBreakpoint': breakpointModule,
      './runtimeSupport/hostBrowser': {
        HostBrowser: class {
          profileLeft?: ProfileLeft
          private lease?: SavedSessionRunLease
          pinHost(rule: string): void {
            reverseProxyOrder.push('pin')
            pinnedHostRules.push(rule)
          }
          useSavedProfile(lease: SavedSessionRunLease): void {
            this.lease = lease
            savedProfileFolders.push(lease.profile)
          }
          async recordSavedBrowser(): Promise<void> {
            await this.lease?.recordBrowser({ executable: 'chrome', pid: 4242 })
          }
          async launch(
            configuration: DebugSession['configuration'],
          ): Promise<void> {
            reverseProxyOrder.push('browser launch')
            // The real browser asks the lease to clear stale Chrome locks right before it launches.
            await this.lease?.prepareForLaunch()
            launchConfigurations.push(configuration)
            root.configuration.name = configuration.name
            run.addSession(root)
            run.addSession(selected)
          }
          async attachViewport(): Promise<void> {}
          setSecretFrameGate(gate: SecretFrameGate): void {
            if (options.consultSecretFrameGate) consultedGate = gate
          }
          async reveal(): Promise<void> {
            viewportReady = true
          }
          resumeViewport(): void {}
          drawAgain(): void {
            pictureSteps.push('drawn again')
          }
          lastPicture(): { data: string; atMs: number } | undefined {
            return options.lastPicture?.()
          }
          declareGap(reason: SecretFrameWithholdReason): void {
            pictureSteps.push(`gap: ${describeWithheldImage(reason)}`)
            const observer = recordingObserver()
            observer?.gap?.({
              elapsedMs: observer.elapsedMs(),
              reason: describeWithheldImage(reason),
            })
          }
          async endRecordingHistory(): Promise<void> {
            if (options.holdRecordingHistoryEnd) await historyEndReleased
          }
          async recordCapture(
            data: string,
            phase: string,
            requestedAtMs: number,
          ): Promise<SecretFrameVerdict> {
            const observer = recordingObserver()
            const verdict = consultedGate
              ? await consultedGate.admitCapture(requestedAtMs, Date.now())
              : 'pass'
            if (verdict === 'pass')
              observer?.frame({
                data,
                phase,
                kind: 'phase',
                elapsedMs: observer.elapsedMs(),
              })
            else
              observer?.gap?.({
                elapsedMs: observer.elapsedMs(),
                reason: describeWithheldImage(
                  WITHHOLD_REASON_OF_VERDICT[verdict],
                ),
              })
            return verdict
          }
          async presentCapture(data: string, phase: string) {
            if (!viewportReady) throw new Error('Webview is not ready')
            if (phase === heldPhase) {
              captureEntered()
              await new Promise<void>((resolve) => {
                releaseCapture = resolve
              })
            }
            if (options.unpaintedPhases?.includes(phase))
              throw new UnpaintedApplicationError(3)
            if (phase === rejectedCapture) return undefined
            return {
              epoch: 'test',
              id: 1,
              hash: sha256(Buffer.from(data, 'base64')),
            }
          }
          async drainAcquisitions(): Promise<void> {
            releases.push('acquisitions')
          }
          async close(): Promise<void> {
            // A managed Chrome exits only when the debugger session stops, so its close cannot settle before that.
            if (options.browserCloseWaitsForDebuggerStop) await debuggersStopped
            // A close that cannot confirm Chrome's exit throws once, as the real one does for a failed process listing.
            if (options.closeFailsOnce && closeAttempts++ === 0)
              throw new Error(
                'The saved-session Chrome exit could not be confirmed',
              )
            releases.push('browser')
            this.profileLeft = options.browserProfileLeft
          }
        },
      },
      './runtimeSupport/cdp': {
        Cdp: {
          connect: async (url: string) =>
            serverParticipant && url.endsWith('/server')
              ? serverParticipant.proxy
              : proxy,
        },
      },
      './utils/createBundleVerifier': {
        isChangedOriginalError,
        // The real verifier, with every scan of its sealed map recorded.
        createBundleVerifier: (sealed: BundleSource) => {
          const verifier = createBundleVerifier(sealed)
          return {
            ...verifier,
            mappedPositions: (startLine: number, endLine: number) => {
              mapScans.push({ startLine, endLine })
              return verifier.mappedPositions(startLine, endLine)
            },
          }
        },
      },
      './utils/readDevelopmentBundle': {
        readDevelopmentBundle: async (
          workspaceRoot: string,
          source: Parameters<typeof clientComponentRefusal>[0],
          signal: AbortSignal,
          _entryPath?: string,
          execution?: string,
          nextPackage?: { packageRoot: string },
        ) => {
          // A nested app is read below its package root; the first argument stays the repository root.
          developmentBundleRoots.push(nextPackage?.packageRoot ?? workspaceRoot)
          // The setup deadline may have expired during the preceding lock read.
          if (options.sealHangs) {
            signal.throwIfAborted()
            await new Promise<never>((_resolve, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), {
                once: true,
              }),
            )
          }
          if (options.serverSeal === 'client-component')
            throw clientComponentRefusal(source)
          // A server stop of a run with a scripted server is sealed at the address of the layer it is sealed from.
          const isServerStop =
            serverParticipant && execution === 'server-action'
          return {
            bundle: isServerStop
              ? { ...bundle, scriptUrl: serverScriptUrl }
              : bundle,
            discovery: {},
            ...(serverParticipant
              ? { layer: options.serverSeal ?? 'action-browser' }
              : options.serverSeal
                ? { layer: options.serverSeal }
                : {}),
          }
        },
      },
      // The real Pages seal over the written build, with every request and its cache's bytes recorded.
      './utils/readPagesDevelopmentBundle': {
        readPagesDevelopmentBundle: async (
          request: Parameters<typeof readPagesDevelopmentBundle>[0],
        ) => {
          const seal: (typeof pagesSeals)[number] = {
            cache: request.cache,
            readBytesBefore: request.cache.readBytes,
          }
          pagesSeals.push(seal)
          const result = await readPagesDevelopmentBundle(request)
          seal.readBytesAfter = request.cache.readBytes
          return result
        },
      },
      // A scripted manifest answer or failure replaces the reader's poll; without one the real reader reads the written manifests.
      ...(options.nextPages?.manifests || options.nextPages?.manifestFailure
        ? {
            './utils/readNextRouteManifests': {
              readNextRouteManifests: async (request: {
                signal?: AbortSignal
              }) => {
                manifestReads += 1
                // A poll still waiting for a cold compile answers only when the run is cancelled.
                if (options.nextPages?.manifestsHang)
                  await new Promise<never>((_resolve, reject) =>
                    request.signal?.addEventListener('abort', () =>
                      reject(request.signal?.reason),
                    ),
                  )
                const failure = options.nextPages?.manifestFailure
                if (failure) throw new Error(failure)
                return options.nextPages?.manifests
              },
            },
          }
        : {}),
      './utils/assertDevelopmentWorkspace': {
        assertDevelopmentWorkspace: async (workspaceRoot: string) => {
          assertedWorkspaceRoots.push(workspaceRoot)
        },
      },
      './utils/readDeclaredDevelopmentPort': {
        readDeclaredDevelopmentPort: async (workspaceRoot: string) => {
          declaredPortRoots.push(workspaceRoot)
          return { port: 4321, source: 'the dev script in package.json' }
        },
      },
      './utils/assertDevelopmentPortFree': {
        assertDevelopmentPortFree: async (
          declared: { port: number },
          check?: { refuse?: (refusal: unknown) => Error },
        ) => {
          const occupant = options.apiServer?.vite?.occupant
          // The real check hands the occupant to the caller's wording; the run's wrapper then words it.
          if (occupant && check?.refuse)
            throw check.refuse({ port: declared.port, ...occupant })
          if (options.declaredPortTaken)
            throw new StudyError(
              'PREREQUISITE_MISSING',
              'Port 4321 is in use on this machine',
            )
        },
      },
      './utils/startIpv6LoopbackForwarder': {
        startIpv6LoopbackForwarder: async (
          port: number,
          { answerOf }: { answerOf?: AnswerOfListener } = {},
        ) => {
          answerOfListener = answerOf
          if (options.ipv6Loopback === 'absent') return undefined
          if (options.ipv6Loopback === 'held')
            throw new StudyError(
              'PREREQUISITE_MISSING',
              `Port ${port} is in use on this machine at [::1]`,
            )
          releases.push('ipv6 forwarder started')
          return {
            close: async (): Promise<void> => {
              releases.push('ipv6 forwarder')
            },
          }
        },
      },
      './utils/launchDevelopmentServer': {
        launchDevelopmentServer: (...launchArguments: unknown[]) => {
          launchRequests.push(launchArguments[0])
          developmentServerLaunchArguments.push(launchArguments)
          developmentServerLaunches += 1
          options.onApplicationStart?.()
          return fakeApplication
        },
      },
      './viteDevAdapter': {
        VITE_DEV_ADAPTER: (viteAdapter = {
          ...viteDevAdapter.VITE_DEV_ADAPTER,
          assertWorkspace: async (
            workspace: string,
            _node: string,
            _signal: AbortSignal,
            _nextPackage?: unknown,
            vitePackage?: { packageRoot: string },
          ): Promise<void> => {
            viteRequests.assertedWorkspace.push({
              workspace,
              packageRoot: vitePackage?.packageRoot,
            })
            await options.onWorkspaceAsserted?.()
          },
          start: async (request: {
            workspace: string
            vitePackage?: { packageRoot: string }
            viteLibrary?: unknown
            prepareLibrary?: () => Promise<void>
            onApp(app: typeof fakeApplication): void
            onStep(step: string): void
            onDeclaredPort(declared: { port: number; source: string }): void
            assertPortFree(
              declared: { port: number; source: string },
              refuse?: (refusal: unknown) => Error,
            ): Promise<void>
          }) => {
            viteRequests.started.push({
              workspace: request.workspace,
              packageRoot: request.vitePackage?.packageRoot,
              ...(request.viteLibrary === undefined
                ? {}
                : { library: request.viteLibrary }),
            })
            // The real start builds the library between the facts and the listen.
            if (request.viteLibrary) {
              request.onApp(fakeApplication)
              await request.prepareLibrary?.()
            }
            // The real launcher reports the port its config resolved and checks it before it listens; an `apiServer` test scripts those facts.
            const declared = options.apiServer?.vite?.declared
            if (declared) {
              request.onDeclaredPort(declared)
              // The real launcher words a taken port itself; the run's wrapper replaces this for an `apiServer` run.
              await request.assertPortFree(
                declared,
                () => new StudyError('VITE_PORT_UNAVAILABLE', 'Port is taken'),
              )
            }
            if (options.apiServer?.vite?.startFailure)
              throw options.apiServer.vite.startFailure
            request.onStep('starting Vite')
            setupSteps.push('starting Vite')
            request.onApp(fakeApplication)
            options.onApplicationStart?.()
            if (options.applicationStartFails)
              throw new Error(options.applicationStartFails)
            return {
              app: fakeApplication,
              port: options.apiServer?.vite?.port ?? 4321,
              viteVersion: '8.3.5',
              ...(options.maskedValues
                ? {
                    maskText: (text: string) =>
                      maskKnownValues(text, options.maskedValues ?? []),
                    maskModuleText: (text: string) =>
                      maskEnvValues(text, options.maskedValues ?? []),
                  }
                : {}),
            }
          },
          // The stand-in launcher lists the one library module the server serves, under the hash of the moment.
          walkLibraryModules: async (
            _app: unknown,
            request: { entries: string[]; libraryFolder: string },
          ) => {
            libraryWalks.push(request)
            return {
              modules: viteLibrary
                ? [
                    `${viteLibrary.moduleRoute}?v=${libraryVersion}`,
                    ...(options.viteLibrary?.listTwice
                      ? [
                          `${viteLibrary.moduleRoute}?v=${libraryVersion}&copy=2`,
                        ]
                      : []),
                  ]
                : [],
              optimizedLibrary: false,
            }
          },
          waitForServerSettled: async (
            _app: unknown,
            timeoutMs: number,
          ): Promise<void> => {
            settledQuestions += 1
            settledTimeoutsMs.push(timeoutMs)
            await Promise.race([
              optimizerHold,
              // The launcher's wait ends with the uncoded wait timeout when its bound passes.
              new Promise<never>((_resolve, reject) => {
                expireOptimizerWait = (): void =>
                  reject(
                    new WaitTimeoutError(
                      'Timed out waiting for a message of the owned launcher',
                    ),
                  )
              }),
            ])
          },
          readBundle: async (
            request: Parameters<
              typeof viteDevAdapter.VITE_DEV_ADAPTER.readBundle
            >[0],
          ) => {
            viteRequests.sealed.push({
              workspace: request.workspace,
              packageRoot: request.vitePackage?.packageRoot,
              sourcePath: request.source.path,
            })
            viteRequests.sealedFrom.push(request.ownedOrigin)
            sealReads += 1
            // A library stop is sealed by the real adapter from the loopback server; the page then announces the module under its sealed address.
            if (request.viteLibrary) {
              const sealed =
                await viteDevAdapter.VITE_DEV_ADAPTER.readBundle(request)
              bundle.scriptUrl = sealed.bundle.scriptUrl
              return sealed
            }
            if (options.sealBundle) {
              const sealed = await options.sealBundle(request)
              // The page announces the sealed address and the debugger serves the sealed bytes.
              bundle.scriptUrl = sealed.bundle.scriptUrl
              servedJavascript = sealed.bundle.javascript
              return sealed
            }
            if (options.sealFailure) throw new Error(options.sealFailure)
            if (laterSealRefusal !== undefined)
              throw new StudyError(
                'VITE_SEAL_FAILED',
                laterSealRefusal,
                laterSealRefusal,
              )
            // A hung server read ends only when the run is cancelled.
            if (options.sealHangs)
              await new Promise<never>((_resolve, reject) =>
                request.signal.addEventListener('abort', () =>
                  reject(request.signal.reason),
                ),
              )
            if (
              options.isStopFileUnloaded &&
              request.source.path === options.additionalStopFile
            )
              return { bundle: unloadedStopBundle(), discovery: {} }
            return {
              bundle: { ...bundle, javascript: servedJavascript },
              discovery: {},
            }
          },
        }),
      },
      './runtimeSupport/utils/waitUntil': {
        waitUntil: async <Value>(
          read: () => Value | Promise<Value>,
          description: string,
          timeoutMs?: number,
          signal?: AbortSignal,
        ) => {
          // A deliberately disabled readiness condition is stable; inspect it once, then use the real timeout contract.
          if (
            !ready &&
            description.startsWith('configured before conditions')
          ) {
            signal?.throwIfAborted()
            const value = await read()
            signal?.throwIfAborted()
            if (value) return value
            // A wait is free to word its timeout; the run must know it by its type.
            if (beforeTimeoutSentence)
              throw new WaitTimeoutError(beforeTimeoutSentence)
            // The real wait looks for its whole bound; a deadline of the run that started first ends it, so only the run cancelling it ends it here.
            while (isBeforeWaitHeld) {
              await new Promise<void>((resolve) => {
                setImmediate(resolve)
              })
              signal?.throwIfAborted()
              const heldValue = await read()
              signal?.throwIfAborted()
              if (heldValue) return heldValue
            }
            return waitUntil(read, description, 0, signal)
          }
          if (
            rejectBinding &&
            description.startsWith('a verified binding of declared stop')
          ) {
            // The wait ends at once here, so the budget the run asked for is kept for the test to read.
            bindingWaitBudgetsMs.push(timeoutMs)
            // A test that holds the wait lets the run's own time pass first.
            if (heldBindingWait) await heldBindingWait
            signal?.throwIfAborted()
            await read()
            signal?.throwIfAborted()
            return waitUntil(read, description, 0, signal)
          }
          // The wait for a file the page has not loaded ends at once here too, and the budget the run asked for is kept.
          if (
            options.isStopFileUnloaded &&
            description.startsWith('the loaded module of declared stop')
          ) {
            moduleWaitBudgetsMs.push(timeoutMs)
            // A wait without a budget never looks, as the real one.
            const value = timeoutMs === 0 ? undefined : await read()
            return value || waitUntil(read, description, 0, signal)
          }
          // A test that lets an operation's own after conditions never hold does not wait the real 20 s for it: the wait reads once and then times out by the real contract.
          if (
            operationAfterFailures.size > 0 &&
            description.startsWith("the operation's after conditions")
          ) {
            const value = await read()
            return value || waitUntil(read, description, 0, signal)
          }
          // The same for the result conditions of a run with operations, which ends without them instead of at its deadline.
          if (
            afterFailure &&
            operationsOption?.operations.length &&
            description.startsWith('configured after conditions')
          ) {
            const value = await read()
            return value || waitUntil(read, description, 0, signal)
          }
          if (sourceBoundWait.holds(description))
            return sourceBoundWait.wait(read, description, signal)
          return waitUntil(read, description, timeoutMs, signal)
        },
      },
    }),
    {
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      // The run reads the test's own Date, so a test that mocks Date.now steps the wall clock the run reads too.
      ...(options.sharedDate ? { Date } : {}),
    },
    {
      // Load the extracted Next adapter in the same context so its workspace, port, launch, and bundle reads share this harness's stubs.
      './nextDevWebpackAdapter': resolve(
        __dirname,
        '../../nextDevWebpackAdapter.js',
      ),
    },
  )
  run = owned = new runtimeModule.ConfiguredBrowserRun({
    directory: join(repository.directory, '.runtime'),
    workspace: repository.directory,
    node: process.execPath,
    host: {
      id: 'vscode',
      productVersion: 'test',
      apiVersion: 'test',
      commit: 'test',
      chrome: { binary: '/stand-in/chrome', version: '' },
      ...(options.startsBehindAnotherWindow
        ? { browserBackend: 'managed' as const }
        : {}),
    },
    ...(options.startsBehindAnotherWindow
      ? {
          createViewport: () =>
            Promise.reject(new Error('the stand-in browser has no pane')),
        }
      : {}),
    definition,
    control,
    assertWorkspace() {},
    savedSession: savedSessionPort,
    onSignInRequired: ({ reason, reverseProxy }) => {
      signInNotices.push(reason)
      signInDeclarations.push(reverseProxy)
    },
    ...(options.reverseProxy ? { reverseProxy: reverseProxyStandIns } : {}),
    ...(options.laravel
      ? {
          laravel: options.laravel.partsOf(
            viteAdapter as DevelopmentServerAdapter,
          ),
        }
      : {}),
    ...(options.libraryRoute
      ? { viteLibrary: options.libraryRoute.dependencies }
      : {}),
    revealSource: async () => {
      releases.push('captured source')
    },
  })
  // Counts the run's reads of its own browser pause state: the press's release wait polls it, so a test waits on a number of polls instead of a fixed delay.
  let pagePausedReadCount = 0
  const readPagePaused: unknown = Reflect.get(owned, 'browserIsPaused')
  if (typeof readPagePaused === 'function')
    Reflect.set(owned, 'browserIsPaused', (): unknown => {
      pagePausedReadCount++
      return readPagePaused.call(owned)
    })
  return {
    ...repository,
    run,
    definition: { ...definition, configuration },
    documents,
    breakpoints,
    /** Says whether the editor holds a breakpoint of the run on a source line now, without which no debugger pauses there. @example harness.isLineWatched(3) // false once the only stop on line 3 was shown */
    isLineWatched: (line: number): boolean =>
      keptBreakpoints.some(
        ({ id, location }) =>
          id.startsWith('owned-breakpoint') &&
          location.range.start.line === line - 1,
      ),
    userBreakpoint,
    mouse,
    /** The `Input.dispatchKeyEvent` requests the run sent, in order, as `{ type, key }`. */
    keys,
    /** The key events (`{ type, key }`) the stand-in page received while paused and lost, in order. */
    lostKeys,
    commands,
    /** Every expression the run evaluated in the owned page, in order. */
    evaluatedExpressions,
    releases,
    emitPause,
    emitCdpPause,
    /** Sends the browser's CDP `Debugger.resumed`, as the page running again after a pause that no `stopped` announced. */
    emitCdpResume: (): void => {
      listeners.get('Debugger.resumed')?.({})
    },
    /** How many times the run has read its browser pause state so far (its press release polls it every 50 ms while the page is paused). */
    pagePausedReads: (): number => pagePausedReadCount,
    /** The scripted Node participant of a run opened with `serverRuntime` (see {@link createServerParticipant}); `undefined` otherwise. */
    server: serverParticipant?.api,
    /** The folder each mocked Next reader received: `readDevelopmentBundle`, `assertDevelopmentWorkspace`, `readDeclaredDevelopmentPort` and the first argument of each `launchDevelopmentServer` call. */
    readerRoots: {
      developmentBundle: developmentBundleRoots,
      assertedWorkspace: assertedWorkspaceRoots,
      declaredPort: declaredPortRoots,
      launchRequests,
    },
    /** What the Vite stand-in received from the run: the workspace check's and the start's folder, and each sealed stop's repository root, package root and declared path. */
    viteRequests,
    /** The page's debug session, for a test that scripts its adapter's own requests and answers. */
    pageSession: selected,
    /** The held page requests the run let go on, in order, with their headers (`Fetch.continueRequest`). */
    continuedRequests,
    /** The configuration of each server debug session the run started, in order. */
    serverLaunches,
    /** The scripted server's inspector channel, whose `subscribe` a test may replace to act while the run subscribes. */
    serverProxy: serverParticipant?.proxy,
    /** Delivers a CDP event of the owned page to the run's listener, as the browser's own channel does (`Network.requestWillBeSent`, `Network.loadingFinished`). @example harness.emitPageEvent('Network.loadingFinished', { requestId: '9', timestamp: 12 }) */
    emitPageEvent(event: string, parameters: unknown): void {
      listeners.get(event)?.(parameters)
    },
    /** Changes what `document.readyState` answers from now on, so a test lets the entry page finish loading once its server stops were continued. @example harness.setDocumentReadyState('complete') */
    setDocumentReadyState(state: 'loading' | 'complete'): void {
      documentReadyState = state
    },
    /** How many `document.readyState` reads the run started so far. @example harness.readyStateReads() */
    readyStateReads: (): number => readyStateReadsStarted,
    /** Makes the next `document.readyState` read reject, as one does when the execution context is gone in a commit. @example harness.rejectNextReadyStateRead() */
    rejectNextReadyStateRead(): void {
      rejectNextReadyStateRead = true
    },
    /** How many paused-frame evaluations (the stop's inspections) the run started so far. @example harness.callFrameEvaluations() */
    callFrameEvaluations: (): number => callFrameEvaluationsStarted,
    /** Holds every later paused-frame evaluation unanswered until the returned function is called, so an accepted pause stays uninspected (status not yet `paused-*`) while the page answers other reads. @returns The release. @example const release = harness.holdCallFrameEvaluations() */
    holdCallFrameEvaluations(): () => void {
      let release = (): void => {}
      callFrameEvaluationHold = new Promise<void>((resolve) => {
        release = resolve
      })
      return (): void => {
        callFrameEvaluationHold = undefined
        release()
      }
    },
    /** Holds every later `document.readyState` read unanswered until the returned function is called, as a paused page does. @returns The release. @example const release = harness.holdReadyStateReads() */
    holdReadyStateReads(): () => void {
      let release = (): void => {}
      readyStateHold = new Promise<void>((resolve) => {
        release = resolve
      })
      return (): void => {
        readyStateHold = undefined
        release()
      }
    },
    /** How many operation inputs the stand-in page received (version 3 runs). */
    inputsSeen: (): number => inputsSeen,
    /** How many owned stop breakpoints the run has requested so far (a retired one still counts), so a test sees whether a stop was armed yet. */
    ownedBreakpointsRequested: (): number => breakpointCount,
    /** Sets the source position the debugger reports as the paused top frame, for a pause a test sends in parts. */
    setPausedFrame(column: number, line = 1): void {
      currentColumn = column
      currentLine = line
    },
    /**
     * Sends the page session's `setBreakpoints` for the editor's owned breakpoints, each at its own file, and the adapter's verified answer, as the editor sends every breakpoint to the page's session too; the page's adapter numbers them from 101.
     * @param options - `withoutPlace` acknowledges each registration as pending, with its id and no line or column.
     * @returns The page adapter's ids of the owned breakpoints, in the editor's order.
     * @example const ids = harness.acknowledgeOwnedBreakpointsInPage() // [101]
     */
    acknowledgeOwnedBreakpointsInPage(
      options: { withoutPlace?: boolean } = {},
    ): number[] {
      const owned = keptBreakpoints.filter((breakpoint) =>
        breakpoint.id.startsWith('owned-breakpoint'),
      )
      const ids: number[] = []
      for (const path of new Set(
        owned.map((entry) => entry.location.uri.fsPath),
      )) {
        const inFile = owned.filter(
          (entry) => entry.location.uri.fsPath === path,
        )
        const fileIds = inFile.map((_entry, index) => 101 + ids.length + index)
        const sequence = ++requestSequence
        run.onRequest(selected, {
          seq: sequence,
          type: 'request',
          command: 'setBreakpoints',
          arguments: {
            source: { path },
            breakpoints: inFile.map((entry) =>
              sourceBreakpointRequest(entry.location.range.start),
            ),
          },
        })
        run.onResponse(selected, {
          seq: ++requestSequence,
          type: 'response',
          command: 'setBreakpoints',
          request_seq: sequence,
          success: true,
          body: {
            breakpoints: inFile.map((entry, index) => ({
              id: fileIds[index],
              // An adapter that acknowledges the registration as pending and names no place, as one does for a module it has not parsed.
              verified: !options.withoutPlace,
              ...(options.withoutPlace
                ? {}
                : {
                    line: entry.location.range.start.line + 1,
                    column: entry.location.range.start.character + 1,
                  }),
            })),
          },
        })
        ids.push(...fileIds)
      }
      return ids
    },
    /** Sends the debugger's `stopped` alone, for a pause the runtime reported earlier; `hitBreakpointIds` are the adapter's ids of the breakpoints it names, and `source` is the place its stack frame reports, in the first stop's file unless it names another `path`. @example harness.emitStopped({ hitBreakpointIds: [12], source: { line: 3, column: 1 } }) */
    emitStopped(options?: {
      hitBreakpointIds?: number[]
      source?: { line: number; column: number; path?: string }
    }): void {
      if (options?.source) {
        currentLine = options.source.line
        currentPath = options.source.path
        currentColumn = options.source.column
      }
      const hitBreakpointIds = options?.hitBreakpointIds
      run.onEvent(selected, {
        seq: ++requestSequence,
        type: 'event',
        event: 'stopped',
        body: {
          threadId: 1,
          reason: 'breakpoint',
          ...(hitBreakpointIds ? { hitBreakpointIds } : {}),
        },
      })
    },
    /** Announces a script of the owned page, as the debugger does for every module it parses. */
    announceScript(scriptId: string, url: string, hash?: string): void {
      listeners.get('Debugger.scriptParsed')?.({
        scriptId,
        url,
        executionContextId: 1,
        ...(hash === undefined ? {} : { hash }),
      })
    },
    /** Reports a pause at a chosen generated place with no DAP stop, as a pause the adapter makes for itself arrives. */
    emitCdpPauseAt(place: {
      scriptId: string
      lineNumber: number
      columnNumber: number
      functionName: string
      hitBreakpoints: string[]
    }): void {
      listeners.get('Debugger.paused')?.(
        debuggerPausedEvent({ callFrameId: 'adapter-frame', ...place }),
      )
    },
    /**
     * Shows or hides a frame from another origin on the stand-in page, as the observer would report it.
     * @returns The page time (ms since the epoch) it recorded.
     */
    setCrossOriginFrameDrawn(drawn: boolean): number {
      const now = Date.now()
      if (drawn) crossOriginDrawnSince ??= now
      else if (crossOriginDrawnSince !== null) {
        crossOriginClosed.push([crossOriginDrawnSince, now])
        crossOriginDrawnSince = null
      }
      return now
    },
    /** Makes the stand-in page draw the secret control's text from now on, as a show-password toggle does; `false` restores the dots. */
    setSecretVisible(visible: boolean): void {
      secretVisibleSince = visible ? Date.now() : null
    },
    setScreenshot(base64: string): void {
      screenshot = base64
    },
    /** Lets a held end of the recording history finish. @example harness.releaseRecordingHistoryEnd() */
    releaseRecordingHistoryEnd: (): void => releaseHistoryEnd(),
    /** Makes the page report this `location.origin`, as after a redirect to another loopback name. @example harness.setPageOrigin('http://localhost:4321') */
    setPageOrigin(origin: string): void {
      pageOrigin = origin
    },
    /** Every URL the run navigated the page to, in order. */
    navigations,
    /** The size that the page had at each of these navigations; `undefined` for one that had none yet. */
    pageSizesOfLoads,
    /** Whether the readiness request is open and held ({@link holdReadiness}). */
    readinessRequestHeld: (): boolean => readinessRequestHeld,
    /** Lets the held readiness request end with its scripted answer. @example harness.releaseReadiness() */
    releaseReadiness(): void {
      readinessGate.resolve()
    },
    /** The entry path the run passed to each readiness check of the stand-in server (`app.ready`), in order. */
    readyEntryPaths,
    /** The entry path of each structured entry check (`app.readyEntry`) of a Pages-capable run, in order. */
    entryChecks,
    /** What the run's listener on `[::1]` answers in place of the server, by the path of a request; nothing in a run that answers none itself. @example await harness.answerOfListener()?.('/_next/static/chunks/page.js.map') */
    answerOfListener: (): AnswerOfListener | undefined => answerOfListener,
    /** How many times the run launched the development server (the Next adapter calls `launchDevelopmentServer`); 0 for a run refused before its server starts. */
    developmentServerLaunches: (): number => developmentServerLaunches,
    /** The arguments of each `launchDevelopmentServer` call, in order: the folder, the Node executable, the journal writer, whether the server inspector was requested, the port, and so on. */
    developmentServerLaunchArguments,
    /** The text of each initial input the run sent to the page (`Input.insertText`), in order. */
    insertedTexts,
    /** The method of every `Input.*` request the run sent to the page (`Input.insertText`, `Input.dispatchMouseEvent`, …), in order; the saved-session lanes assert that a refusal or a facts read sends none. */
    inputRequests,
    /** The source of every script the run registered for each new document of the page (`Page.addScriptToEvaluateOnNewDocument`), in order; `initialStorage` is written by one. */
    newDocumentScripts,
    /** The names of the scripts of {@link newDocumentScripts} that no later document runs any more, in order. */
    endedDocumentScripts,
    /** What the run answered the page's dialogs, in order: `true` for one it accepted. */
    dialogAnswers,
    /** The calls the run made to the stand-in saved-session store and its lease, in order: `acquire:<runId>`, `remember`, `prepare`, `recordBrowser`, `release`. */
    savedSessionCalls,
    /** The folders the stand-in browser was told to open as the saved session. */
    savedProfileFolders,
    /** The reasons of the notices the run asked the editor to show. */
    signInNotices,
    /** The declaration each notice handed the editor (API 1.40), in order; `undefined` for a run without `reverseProxy`. */
    signInDeclarations,
    /** What the reverse-proxy check and the readiness requests did, in call order: `lookup`, `listening`, `certificates`, `prove`, `probe`, `pin`, `ready`, `readyEntry`, `confirmAppEntry`, `browser launch`. */
    reverseProxyOrder,
    /** The `declaredOrigin` argument of each readiness call (`ready`, `readyEntry`, `confirmAppEntry`), in order. */
    declaredOriginsSeen,
    /** The host pin rules the stand-in browser was given, in order. */
    pinnedHostRules,
    /** The stand-in lease's folder, which no journal record or error may name. */
    savedProfileFolder: savedLease.profile,
    /** Reports that the page reached this path of the run's origin, or this absolute URL on its own origin (an external sign-in page, Chrome's error page), as a redirect does: a full document load, with its loader where a test names one, or a client-side navigation inside the document. @example harness.landOn('/login', 'document') */
    landOn(
      path: string,
      kind: 'document' | 'within-document',
      loaderId?: string,
      unreachableUrl?: string,
    ): void {
      const onRunOrigin = path.startsWith('/')
      const url = onRunOrigin ? `${localhostOrigin}${path}` : path
      // The page's pathname has no query; the event's URL keeps it, as a redirect to sign-in carries a callback.
      pagePathname = new URL(url).pathname
      // Back from another site the page answers with the application's own origin again.
      pageOrigin = onRunOrigin ? applicationPageOrigin : new URL(url).origin
      if (kind === 'document')
        listeners.get('Page.frameNavigated')?.({
          frame: {
            id: 'main',
            url,
            ...(loaderId && { loaderId }),
            ...(unreachableUrl && { unreachableUrl }),
          },
        })
      else
        listeners.get('Page.navigatedWithinDocument')?.({
          frameId: 'main',
          url,
        })
    },
    /** How many screenshots the run asked the stand-in page for. */
    screenshotRequests: () => screenshotCount,
    /** Reports the page's network events for the requests a Pages hit may be working for, as the browser does; a request comes from the main frame (`main`) unless a test names the frame. @example harness.pageRequest.start('7', 'http://localhost:4321/_next/data/build/index.json?page=2', 'Fetch') */
    pageRequest: {
      start(
        requestId: string,
        url: string,
        type = 'Document',
        frameId = 'main',
        method = 'GET',
        wallTime?: number,
      ): void {
        listeners.get('Network.requestWillBeSent')?.({
          requestId,
          frameId,
          request: { url, method, headers: {} },
          type,
          // The browser's own start of the request, in seconds since the epoch; absent as an older event.
          ...(wallTime === undefined ? {} : { wallTime }),
        })
      },
      /** Reports that the page attached an iframe under its main frame, as `Page.frameAttached` does. @example harness.pageRequest.attachChildFrame('child-1') */
      attachChildFrame(frameId: string): void {
        listeners.get('Page.frameAttached')?.({
          frameId,
          parentFrameId: 'main',
        })
      },
      /** Reports the request's response, as `Network.responseReceived` does with its status code. */
      finish(requestId: string, status = 200): void {
        listeners.get('Network.responseReceived')?.({
          requestId,
          response: { status },
        })
      },
    },
    /** The answers the run asked the stand-in server to judge the App way (`app.confirmAppEntry`), in order. */
    appEntryConfirmations,
    /** Every Pages seal the run asked for, with its discovery cache and the bytes read before and after. */
    pagesSeals,
    /** The `.next/dev/build-manifest.json` text written for a Pages run. */
    pagesBuildManifest: pagesBuild?.buildManifest,
    /** How many times the run read the Pages router state. */
    pagesStateReads: (): number => pagesStateReads,
    /** How many times the run asked the scripted route-manifest reader (`nextPages.manifests`). */
    manifestReads: (): number => manifestReads,
    /** Makes every later read of the Pages router state answer this state, as a client redirect or a late router does. @example harness.setPagesState({ pathname: '/login', routerSeen: true, isReady: true, route: '/login' }) */
    setPagesState(state: NextPagesPageState): void {
      pagesStates = [state]
    },
    /** The configuration of each browser the run launched, in order. */
    launchConfigurations,
    /** Brings the editor window to the front, for a run that `startsBehindAnotherWindow`. */
    bringWindowToFront: (): void => {
      windowState.focused = true
      for (const listener of focusListeners) listener({ focused: true })
    },
    /** How many waits for the window's focus are open. */
    windowWaits: (): number => focusListeners.size,
    /** Reports another main-frame page load, as a Vite dependency-optimizer reload or a click's navigation does. @example harness.reloadPage() */
    reloadPage(): void {
      listeners.get('Page.frameNavigated')?.({
        frame: { id: 'main', url: `${localhostOrigin}/` },
      })
    },
    /** The timeout each `Page.navigate` request asked for, in order (`undefined`: the channel's own default). */
    navigateTimeouts,
    /** Every event the run subscribed on the page's channel, in order. */
    pageSubscriptions,
    /** The timeout each flush before a pause's `pageRequests` fact asked for, in order. */
    pageRequestFlushTimeouts,
    /** Each isolated world the run made, in order, with the screenshots asked for before it. */
    isolatedWorlds,
    /** Each read of the paint entries, in order: the context it asked for and its bound. */
    paintReads,
    /** Each request that binds a server stop's paint read to a document, in the order sent, with its bound and when it was sent. */
    documentReads,
    /** When each screenshot was asked for (wall time, in epoch milliseconds), in order. */
    screenshotsSentAtMs,
    /** Keeps the answer of the next flush before a pause's `pageRequests` fact back until the returned function is called, as a page connection still delivering its earlier events does. @example const releaseFlush = harness.holdPageRequestFlush() */
    holdPageRequestFlush(): () => void {
      let release = (): void => {}
      pageRequestFlushHold = new Promise<void>((resolve) => {
        release = resolve
      })
      return release
    },
    /** How many times the run asked the page to enable its Network domain. */
    networkEnableRequests: (): number => networkEnableRequests,
    /** How many `Page.navigate` requests are still unanswered ({@link holdNavigation}). */
    heldNavigationCount: (): number => heldNavigations.length,
    /** Answers the oldest held `Page.navigate` and commits the main frame's document for it, as the browser does once the response headers arrive. @example harness.answerNavigation() */
    answerNavigation(): void {
      heldNavigations.shift()?.answer()
      // The commit sends the page the commands it held, in the order they were sent.
      if (heldNavigations.length === 0)
        for (const held of commandsHeldByNavigation.splice(0)) held.release()
    },
    /** Reports to the run each navigation the page committed whose report was held ({@link lateCommitReport}): its `Page.frameNavigated`, and its answer when that was held too. @example harness.reportLateCommit() */
    reportLateCommit(): void {
      for (const late of lateCommitReports.splice(0)) late.report()
    },
    /** Commits another main-frame document with a new loader, as a redirect or a script's `location.replace` does, and says the page is now on this path. @example harness.commitMainFrame('/login') */
    commitMainFrame(path: string): void {
      pagePathname = path.split('?')[0]!
      listeners.get('Page.frameNavigated')?.({
        frame: {
          id: 'main',
          url: `${localhostOrigin}${path}`,
          loaderId: `loader-${++navigationCount}`,
        },
      })
    },
    /** Reports the page's inspector channel as lost, as Chrome crashing or closing does. */
    disconnectPage(): void {
      proxy.close()
    },
    /** Reports a page load inside a frame other than the main one. */
    loadSubframe(): void {
      listeners.get('Page.frameNavigated')?.({
        frame: {
          id: 'child',
          parentId: 'main',
          url: `${localhostOrigin}/x`,
        },
      })
    },
    /** Makes the Vite stand-in serve this text for the stop module from now on, and the page execute it, as a dependency-optimizer reload does with new import hashes. @example harness.serveChangedModule('const nextTheme = "dark";\n// ?v=2') */
    serveChangedModule(changedJavascript: string): void {
      servedJavascript = changedJavascript
    },
    /** Makes every later seal read of the Vite stand-in refuse with `VITE_SEAL_FAILED` and this sentence, as a module read during a reload can. @example harness.refuseLaterSeals('Declared stop src/theme.ts:1 cannot be sealed: no source map.') */
    refuseLaterSeals(sentence: string): void {
      laterSealRefusal = sentence
    },
    /** Keeps the Vite stand-in's dependency optimizer busy until the returned function is called. @example const release = harness.holdOptimizer() */
    holdOptimizer(): () => void {
      let release = (): void => {}
      optimizerHold = new Promise<void>((resolve) => {
        release = resolve
      })
      return release
    },
    /** The bounds (milliseconds) the run gave each wait for the optimizer to be idle. */
    settledTimeoutsMs(): readonly number[] {
      return settledTimeoutsMs
    },
    /** Ends the pending optimizer wait as the launcher's own wait does when its bound passes: with the uncoded wait timeout. @example harness.expireOptimizerWait() */
    expireOptimizerWait(): void {
      expireOptimizerWait()
    },
    /** The Vite library stop's stand-in launcher and server (Cycle 0078); absent without the `viteLibrary` option. */
    viteLibrary: viteLibrary && {
      /** Every walk the run asked the stand-in launcher for, in order. */
      walks: libraryWalks,
      /** Makes the stand-in launcher list the library module under this `?v=` hash from now on, as a dependency-optimizer reload does. @example harness.viteLibrary?.setVersion('v2') */
      setVersion(version: string): void {
        libraryVersion = version
      },
      /** Serves this module text from the loopback server from now on (a rebuild). @example harness.viteLibrary?.setModuleText('…') */
      setModuleText(text: string): void {
        viteLibrary.server.setModuleText(text)
      },
      /** The served module text the harness started with. */
      servedModule: viteLibrary.servedModule,
      /** The module's served address under the hash the stand-in launcher lists now. */
      moduleAddress: (version = libraryVersion): string =>
        `${viteLibrary.server.origin}${viteLibrary.moduleRoute}?v=${version}`,
    },
    /** How many times the run read a stop module from the Vite stand-in. */
    sealReadCount(): number {
      return sealReads
    },
    /** How many times the run asked whether the server was settled (the dependency optimizer idle). */
    settledQuestionCount(): number {
      return settledQuestions
    },
    /** The id the stand-in browser adapter gives an editor breakpoint (see {@link browserAdapterIdOf}). @example harness.browserAdapterIdOf('owned-breakpoint') // 1 */
    browserAdapterIdOf,
    /**
     * Pauses the page in a script at a generated place and reports the DAP `stopped` of that pause, as the adapter does for a breakpoint hit in the page's copy of a library module; the stack the run reads then names this source place.
     * @param pause - The script, its generated place, the source place of the DAP frame and the adapter ids of the breakpoints hit (none when omitted).
     * @example harness.pauseBrowserInLibrary({ scriptId: 'browser-lib', generated: { line: 11, column: 2 }, source: { line: 2, column: 1 }, hitBreakpointIds: [1] })
     */
    pauseBrowserInLibrary(pause: {
      scriptId: string
      generated: { line: number; column: number }
      source: { line: number; column: number }
      hitBreakpointIds?: number[]
    }): void {
      currentLine = pause.source.line
      currentColumn = pause.source.column
      listeners.get('Debugger.paused')?.(
        debuggerPausedEvent({
          callFrameId: 'selected-frame',
          scriptId: pause.scriptId,
          lineNumber: pause.generated.line,
          columnNumber: pause.generated.column,
          hitBreakpoints: ['mapped-source'],
        }),
      )
      run.onEvent(selected, {
        seq: ++requestSequence,
        type: 'event',
        event: 'stopped',
        body: {
          threadId: 1,
          reason: 'breakpoint',
          ...(pause.hitBreakpointIds
            ? { hitBreakpointIds: pause.hitBreakpointIds }
            : {}),
        },
      })
    },
    /**
     * Loads the next document in the main frame, as a followed link or a sent form does: Chrome names why the page asked for it, commits it and parses the stop module under a new id, which every later page pause names.
     * @param reason - Chrome's word for the request; none for a load the page did not ask for.
     * @param scriptId - The id the new document gives the stop module.
     * @example harness.loadNextPage('formSubmissionPost', 'second')
     */
    loadNextPage(reason: string | undefined, scriptId: string): void {
      const url = `${localhostOrigin}/`
      if (reason)
        listeners.get('Page.frameRequestedNavigation')?.({
          frameId: 'main',
          reason,
          url,
          disposition: 'currentTab',
        })
      listeners.get('Page.frameNavigated')?.({ frame: { id: 'main', url } })
      pageScriptId = scriptId
      listeners.get('Debugger.scriptParsed')?.({
        scriptId,
        url: announcedPageUrlOf(bundle.scriptUrl),
        executionContextId: 1,
      })
    },
    /** Re-announces the sealed module the way the new page generation parses it. @example harness.announceSealedModule('second') */
    announceSealedModule(scriptId: string): void {
      listeners.get('Debugger.scriptParsed')?.({
        scriptId,
        url: announcedPageUrlOf(bundle.scriptUrl),
        executionContextId: 1,
      })
    },
    rejectBreakpointBinding(): void {
      rejectBinding = true
    },
    /** Keeps each binding wait that {@link rejectBreakpointBinding} ends open until the returned function is called, so a test can let the run's time pass while the debugger still has not placed the stop. @example const endWait = harness.holdBindingWait(); harness.advance(20_000); endWait() */
    holdBindingWait(): () => void {
      let endWait = (): void => undefined
      heldBindingWait = new Promise<void>((resolve) => {
        endWait = resolve
      })
      return endWait
    },
    /** Makes the editor answer every owned breakpoint's binding verified with its line and no column. @example harness.answerBindingWithoutColumn() */
    answerBindingWithoutColumn(): void {
      isBindingAnsweredWithoutColumn = true
    },
    /** The budget the run gave each binding wait that {@link rejectBreakpointBinding} ended at once, in milliseconds. */
    bindingWaitBudgetsMs,
    /** The budget the run gave each wait for the module of a stop file the page has not loaded (`isStopFileUnloaded`), in milliseconds. */
    moduleWaitBudgetsMs,
    /** Keeps the entry page from loading the file of any declared stop. @example harness.withholdStopModules(); await harness.run.prepare() // rejects for a stop of the first operation */
    withholdStopModules(): void {
      areStopModulesWithheld = true
    },
    /** Makes the page load the stop file it had not loaded, as a lazy chunk or a new document does. @example harness.loadStopFile('late') */
    loadStopFile(scriptId: string): void {
      laterScriptTexts.set(scriptId, unloadedStopBundle().javascript)
      listeners.get('Debugger.scriptParsed')?.({
        scriptId,
        url: unloadedStopBundle().scriptUrl,
        executionContextId: 1,
      })
    },
    /** Makes the page report other executed bytes for the selected module than the sealed bundle holds, as a rebuild between sealing and arming does. */
    replaceExecutedModule(scriptSource: string): void {
      executedScriptSource = scriptSource
    },
    /** Makes the adapter verify a breakpoint only when it is requested on one of these source lines, and pause every stop where its breakpoint was requested: a request on a line without a mapped position is never verified, as natively. @example harness.verifyBreakpointsOnlyOnLines([2]) */
    verifyBreakpointsOnlyOnLines(lines: number[]): void {
      verifiableLines = lines
    },
    /** Reports the first stop's verified binding, and its pause, at this position instead of the requested one. */
    bindFirstStopAt(line: number, column: number): void {
      firstStopBinding = { line, column }
    },
    /** Makes the adapter answer `Debugger.getPossibleBreakpoints` with a location at column 0 of each of these zero-based generated lines, within the range the run asks for. */
    listPossibleBreakLines(lines: number[]): void {
      possibleBreakLocations = lines.map((lineNumber) => ({
        lineNumber,
        columnNumber: 0,
      }))
    },
    /** Makes the adapter answer `Debugger.getPossibleBreakpoints` with these zero-based generated places, within the range the run asks for. @example harness.listPossibleBreakLocations([{ lineNumber: 0, columnNumber: 6 }]) */
    listPossibleBreakLocations(locations: GeneratedPlace[]): void {
      possibleBreakLocations = locations
    },
    /** Every `Debugger.getPossibleBreakpoints` range the run asked for, in order, as the run sent it. */
    breakLocationRequests,
    /** The bound in milliseconds the run gave each of those requests, in the same order; `undefined` where the run left the request to its default bound. */
    breakLocationRequestTimeoutsMs,
    /** Every scan of a sealed map the run made, by its line range, in order: preparation scans once per stop, and a binding failure scans the citation for its hints. */
    mapScans,
    /** Reports every later stop's verified binding, and its pause, at this position instead of the requested one. */
    bindLaterStopsAt(line: number, column: number): void {
      laterStopBinding = { line, column }
    },
    /** Keeps the run's wait for an accepted stop's own pause open instead of ending it after 3 s, so a test can tell a pause admitted at once from one adopted when that wait ends. @example harness.holdSourceBoundWait() */
    holdSourceBoundWait: sourceBoundWait.hold,
    /** Lets a continuation run on without the next declared stop ever pausing. */
    suppressNextPause(): void {
      emitNextPause = false
    },
    /** Makes the adapter answer every binding lookup of an owned breakpoint with this failure instead of a binding. */
    failBindingLookup(message: string): void {
      bindingLookupFailure = message
    },
    /** Makes the adapter leave the next binding lookup of an owned breakpoint without an answer, as an adapter that is busy does; every later lookup is answered again. @example harness.leaveNextBindingLookupUnanswered() */
    leaveNextBindingLookupUnanswered(): void {
      isNextBindingLookupUnanswered = true
    },
    /** What the run told the recording beside its pictures: a declared gap by its sentence, and `drawn again`, in order. */
    pictureSteps,
    observeRecording(
      observer: () => ViewportRecordingObserver | undefined,
    ): void {
      recordingObserver = observer
    },
    rejectCapture(phase: string): void {
      rejectedCapture = phase
    },
    requireUnavailableValue(): void {
      requiredValueUnavailable = true
    },
    useUndefinedValue(): void {
      requiredValueUndefined = true
    },
    /** Makes the required inspection's path an application object, whose members the capture does not bound. */
    useObjectValue(): void {
      requiredValueObject = true
    },
    /** Lets the input run past its declared stop's line without a pause, as a handler that skips that line does: a version 1 or 2 click stays unanswered, a version 3 input is answered at once. @example harness.suppressInputPause() */
    suppressInputPause(): void {
      emitInputPause = false
    },
    /** Lets later inputs pause at their declared stop again after {@link suppressInputPause}, past the stops the page ran by meanwhile. @example harness.allowInputPause(1) */
    allowInputPause(stopsRunPast: number): void {
      emitInputPause = true
      stopCount += stopsRunPast
    },
    /** Makes the pause of a version 3 input at its declared stop reach the run from the runtime alone, with no debugger `stopped`, as a debugger that never announces that stop does; the input stays unanswered. @example harness.withholdInputStopAnnouncement() */
    withholdInputStopAnnouncement(): void {
      announceInputPause = false
    },
    resumeDuringPreparation(): void {
      emitPreparationResume = true
    },
    stopOnStartupWhenOwnedBreakpointPresent(): void {
      stopAtStartupBreakpoint = true
    },
    hideViewportOnPause(): void {
      hideViewportAtPause = true
    },
    /** Sends another event of the browser session's adapter, such as its news that a breakpoint moved. @example harness.emitDap('breakpoint', { reason: 'changed', breakpoint: { id: 101, verified: true, line: 9 } }) */
    emitDap(event: string, body: object): void {
      run.onEvent(selected, {
        type: 'event',
        seq: ++requestSequence,
        event,
        body,
      })
    },
    /** Reports a debugger `stopped` event of the browser session with no runtime pause, as a breakpoint of the learner's own does. @example harness.emitDapStopOnly() */
    emitDapStopOnly(threadId = 1): void {
      run.onEvent(selected, {
        seq: ++requestSequence,
        type: 'event',
        event: 'stopped',
        body: { threadId, reason: 'breakpoint' },
      })
    },
    manualResume(): void {
      listeners.get('Debugger.resumed')?.({})
    },
    holdContinuation() {
      controlledContinuation = true
      const started = new Promise<void>((resolve) => {
        continuationEntered = resolve
      })
      return {
        started,
        response: (): void => acknowledgeContinuation(),
        input: (): void => inputResolve(),
        dap: (threadId = 1): void =>
          run.onEvent(selected, {
            type: 'event',
            seq: ++requestSequence,
            event: 'continued',
            body: { threadId },
          }),
        cdp: () => listeners.get('Debugger.resumed')?.({}),
      }
    },
    setReady(value: boolean): void {
      ready = value
    },
    /** Makes every later DOM read answer that the conditions hold without a click point, as the owned page does for a click target outside the viewport, and the click step's scroll answer `{ scrolled }`: by default it scrolled and the target stayed outside; `{ scrolled: false }` stands for a target the scroll found inside the viewport and that left it before the read. @example harness.answerWithoutClickPoint({ scrolled: false }) */
    answerWithoutClickPoint({
      scrolled = true,
    }: { scrolled?: boolean } = {}): void {
      clickTargetWithoutPoint = true
      clickTargetScrolled = scrolled
    },
    /** Makes every later DOM read answer this failure, as the owned page would for a before condition that never holds. */
    failBeforeWith(failure: BeforeFailure): void {
      ready = false
      beforeFailure = failure
    },
    /** Makes the wait for before conditions that do not hold keep reading until the run is cancelled, as the real wait does for its whole 20 s while a deadline of the run that started before it ends the run first; without it that wait ends after its first read. @example harness.holdBeforeConditionsWait() */
    holdBeforeConditionsWait(): void {
      isBeforeWaitHeld = true
    },
    /** Makes the wait for before conditions that do not hold end with a timeout of the wait's error type worded as this sentence, instead of the wait's own wording. @example harness.wordBeforeTimeoutAs('The page was not ready in time') */
    wordBeforeTimeoutAs(sentence: string): void {
      beforeTimeoutSentence = sentence
    },
    /** Makes the page show these elements after the input, so the run's own after-condition expression reads them: each element answers the selector it is listed under, with its text. @example harness.showAfterPage([{ selector: 'label', textContent: 'Dark' }]) */
    showAfterPage(elements: FakePageElement[]): void {
      afterPageElements = elements
    },
    /** Makes the page show these elements before the input, so the run's own after-condition expression is read on them just before the last operation: a condition they satisfy makes the run refuse the operation. @example harness.showBeforePage([{ selector: 'h1', textContent: 'Bookings' }]) */
    showBeforePage(elements: FakePageElement[]): void {
      beforePageElements = elements
    },
    /** Makes the after conditions answer this failure on every read after the input, as an owned page whose result never appears does. */
    failAfterWith(failure: BeforeFailure, whenRead?: () => void): void {
      afterFailure = failure
      whenAfterIsRead = whenRead
    },
    /** Makes the own `after` conditions of a version 3 operation answer this failure on every read, as an owned page whose result never appears does; `whenRead` happens once, while the page is first asked for them. @example harness.failOperationAfterWith(1, { conditionIndex: 1, reason: 'not-visible' }) */
    failOperationAfterWith(
      operationIndex: number,
      failure: BeforeFailure,
      whenRead?: () => void,
    ): void {
      const conditions = operationsOption?.operations[operationIndex - 1]?.after
      if (!conditions) throw new Error('The operation declares no after')
      operationAfterFailures.set(configuredDomExpression(conditions), failure)
      whenOperationAfterIsRead = whenRead
    },
    /** How many times the run read the after conditions after the input. */
    afterReads(): number {
      return afterReadCount
    },
    suppressRetirementAck(): void {
      removedAck = false
    },
    holdCapture(phase: string) {
      heldPhase = phase
      const started = new Promise<void>((resolve) => {
        captureEntered = resolve
      })
      return {
        started,
        release: (): void => {
          heldPhase = undefined
          releaseCapture()
        },
      }
    },
    /** Moves the run's manual clock forward and fires its due timers in the order they fall due. @example harness.advance(20_000) */
    advance: clock.advance,
  }
}
