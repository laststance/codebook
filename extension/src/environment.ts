import { execFile } from 'node:child_process'
import { constants as filesystemConstants } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'

import * as vscode from 'vscode'
import { z } from 'zod'

import type { ChromeExtensionViewportFactory } from './chromeExtensionContracts'
import {
  ConfiguredBrowserRun,
  developmentServerAdapterOf,
} from './configuredBrowserRun'
import type { LaravelRunParts } from './configuredBrowserRun/laravelRunParts'
import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  CHROME_LINUX_EXECUTABLE_NAMES,
  CONFIRM_SAVED_SESSION_OPERATIONS_SETTING,
  LARAVEL_ADAPTER,
  PREREQUISITE_TIMEOUT_MS,
  REVIEW_AGAIN_LABEL,
  RUST_TOOLCHAIN_STATUS_WAIT_MS,
  WSL_REMOTE_NAME,
} from './constants'
import type { RuntimeId, RunId } from './domainTypes'
import { StudyError } from './errors'
import { LldbDebugAdapterHost } from './lldbDebugAdapter'
import { loadLaravelRunParts } from './loadLaravelRunParts'
import type { NodeScriptConfiguration } from './nodeScriptConfigSchemas'
import type { NodeScriptHistorySink } from './nodeScriptHistorySink'
import type { NodeServerConfiguration } from './nodeServerConfigSchemas'
import type { NodeServerHistorySink } from './nodeServerHistorySink'
import type { NodeTestConfiguration } from './nodeTestConfigSchemas'
import type { PrepareOutputTerminalPlace } from './nodeTestOutputTerminal'
import { loadPhpTestRunParts } from './phpTestRunParts'
import type { ReverseProxyDeclaration } from './reverseProxyDeclarationSchema'
import type {
  ChromeExtensionRunInput,
  NodeTestPreparationControl,
  RuntimeControl,
  RuntimeDefinition,
  RuntimeSnapshot,
  StudyEnvironment,
  StudyRuntime,
} from './runtime'
import type { BrowserViewportFactory } from './runtimeSupport/browserViewport'
import type { HostConfiguration } from './runtimeSupport/hostBrowser'
import type {
  SavedSessionStorePort,
  SignInRequiredReason,
} from './runtimeSupport/savedSessionTypes'
import { assertSupportedChromeVersion } from './runtimeSupport/utils/assertSupportedChromeVersion'
import { managedProfileRoot } from './runtimeSupport/utils/managedProfileRoot'
import type { RustTestHistorySink } from './rustTestHistorySink'
import type { RustToolchainStatus } from './rustTestRuntimeTypes'
import { startSavedSessionServer } from './savedSessionServer'
import type { SwiftToolchainStatus } from './swiftTestRuntimeTypes'
import {
  createStateChangingRequestAsker,
  type ShowModalQuestion,
} from './utils/askToSendStateChangingRequest'
import { askWhenBack, type RunQuestionAsker } from './utils/askWhenBack'
import { assertBunTestPreparationActive } from './utils/assertBunTestPreparationActive'
import { assertConfiguredSourceDocuments } from './utils/assertConfiguredSourceDocuments'
import {
  assertDevelopmentWorkspace,
  type DevelopmentLockIdentity,
} from './utils/assertDevelopmentWorkspace'
import { causeRootsFor } from './utils/causeRootsFor'
import { checkNodeTestFiles } from './utils/checkNodeTestFiles'
import { chromeExtensionPrerequisiteGaps } from './utils/chromeExtensionPrerequisiteGaps'
import { composeAdapterReadiness } from './utils/composeAdapterReadiness'
import { composeLaravelReadiness } from './utils/composeLaravelReadiness'
import { createBashScriptRunAsker } from './utils/createBashScriptRunAsker'
import { createBunTestReadinessCheck } from './utils/createBunTestReadinessCheck'
import { createChromeExecutableLookup } from './utils/createChromeExecutableLookup'
import { createLaravelRunAsker } from './utils/createLaravelRunAsker'
import { createLearnerSecretAsker } from './utils/createLearnerSecretAsker'
import { createMemoryOrphanStore } from './utils/createMemoryOrphanStore'
import { createNodeScriptRunAsker } from './utils/createNodeScriptRunAsker'
import { createNodeServerRunUtilities } from './utils/createNodeServerRunUtilities'
import { createPhpStatusCheck } from './utils/createPhpStatusCheck'
import { createPhpTestRunAsker } from './utils/createPhpTestRunAsker'
import { createRustBinRunAsker } from './utils/createRustBinRunAsker'
import { createRustToolchainStatusCheck } from './utils/createRustToolchainStatusCheck'
import { createSavedSessionOperationsAsker } from './utils/createSavedSessionOperationsAsker'
import { createSwiftTestRunAsker } from './utils/createSwiftTestRunAsker'
import { createToolchainStatusCheck } from './utils/createToolchainStatusCheck'
import { createViteLibraryRunAsker } from './utils/createViteLibraryRunAsker'
import { declaredStopOfSnapshot } from './utils/declaredStopOfSnapshot'
import { describeOperationsConfirmationNotice } from './utils/describeOperationsConfirmationNotice'
import { describeRepositoryPackageManager } from './utils/describeRepositoryPackageManager'
import { editorHost } from './utils/editorHost'
import { isPackageTestRunner } from './utils/isPackageTestRunner'
import { listVitestForRootClaim } from './utils/listVitestForRootClaim'
import {
  MANAGED_RUN_PREPARING_MESSAGE,
  MANAGED_RUN_RELEASING_MESSAGE,
} from './utils/managedRunStateMessages'
import { missingVitestOf } from './utils/missingVitestOf'
import { nodeServerMachineGaps } from './utils/nodeServerMachineGaps'
import type { NodeServerOrphanStore } from './utils/nodeServerOrphanRecords'
import { nodeTestVitestFailure } from './utils/nodeTestVitestFailure'
import { planBunTestExecution } from './utils/planBunTestExecution'
import { planNodeNativeTestExecution } from './utils/planNodeNativeTestExecution'
import {
  planNodeTestExecution,
  type NodeTestRunPlan,
} from './utils/planNodeTestExecution'
import { planPackageTestExecution } from './utils/planPackageTestExecution'
import { readChromeVersion } from './utils/readChromeVersion'
import { readLaravelReadiness } from './utils/readLaravelReadiness'
import { readRepositoryAdapterReadiness } from './utils/readRepositoryAdapterReadiness'
import { readStatusAdapterReadiness } from './utils/readStatusAdapterReadiness'
import { readWxtProjectStatus } from './utils/readWxtProjectStatus'
import { bunTestPlatformGaps } from './utils/requireBunTestRuntime'
import { runBunProgram } from './utils/resolveBunRuntime'
import {
  resolveExternalNode,
  resolveExternalNodeExecutable,
} from './utils/resolveExternalNodeExecutable'
import { probeRustToolchain } from './utils/resolveRustToolchain'
import { probeSwiftToolchain } from './utils/resolveSwiftToolchain'
import { createRootHider, sanitizeCause } from './utils/sanitizeCause'
import type { CauseRoots } from './utils/sanitizeCause'
import { savedSessionPortOf } from './utils/savedSessionPortOf'
import { searchRepositoryTestRunners } from './utils/searchRepositoryTestRunners'
import { searchRepositoryVitest } from './utils/searchRepositoryVitest'
import { showPlainNotice } from './utils/showPlainNotice'
import { REAL_DEADLINE_TIMERS } from './utils/slotDeadline'

export interface StudyPresentation {
  createViewport: BrowserViewportFactory
  /** The leased Application view of a chrome-extension run ({@link ChromeExtensionViewport}); absent where no editor shows one (tests), and the run goes on without a view. */
  createChromeExtensionViewport?: ChromeExtensionViewportFactory
  /** Reserves the left editor column (Application view's place) for a non-page run's live read-only output terminal; absent where no editor presentation is wired (plain-Node tests). */
  prepareOutputTerminalPlace?: PrepareOutputTerminalPlace
  revealSource(snapshot: RuntimeSnapshot, path: string): Promise<boolean>
}

/** What the learner does after an `adapter: "node-native"` start ended before its launch, in place of the general `RUNTIME_FAILED` recovery, which is worded for a browser click. */
const NODE_NATIVE_TEST_PREPARATION_ENDED_RECOVERY =
  "Codebook ended the run before it launched Node's built-in test runner (`node --test`); no test ran, no stop was recorded and no learning was saved. If external Node answers slowly, check that `node --version` answers quickly in a terminal. Then start a new run deliberately with a new key; never retry automatically."

/** Ends an `adapter: "node-native"` start that was stopped or passed its preparation deadline before the run's history begins. */
function assertNodeNativeTestPreparationActive(
  control: Pick<NodeTestPreparationControl, 'signal' | 'deadlineAt' | 'now'>,
  testFile: string,
): void {
  const stopped = control.signal.aborted
  if (!stopped && control.now() < control.deadlineAt) return
  throw new StudyError(
    'RUNTIME_FAILED',
    "The node-test run ended before its first stop: its preparation ended before Codebook launched Node's built-in test runner.",
    stopped
      ? `node-test's start of ${testFile} was stopped before Codebook launched node --test.`
      : `node-test's preparation deadline passed before Codebook could plan ${testFile} on node --test.`,
    NODE_NATIVE_TEST_PREPARATION_ENDED_RECOVERY,
  )
}

/** Builds optional left-column output-terminal dependencies when editor presentation is wired; called by {@link createEnvironment} for non-page Node runs. */
function outputTerminalOptions(presentation?: StudyPresentation): {
  prepareOutputTerminalPlace?: StudyPresentation['prepareOutputTerminalPlace']
  outputTerminalEditor?: typeof vscode
} {
  if (!presentation || !presentation.prepareOutputTerminalPlace) return {}
  return {
    prepareOutputTerminalPlace: presentation.prepareOutputTerminalPlace,
    outputTerminalEditor: vscode,
  }
}

const executeFile = promisify(execFile)
const buildSchema = z.object({
  revision: z.string(),
  dirty: z.boolean(),
  sourceHash: z.string(),
})
const productSchema = z.object({
  version: z.string(),
  commit: z.string(),
  vscodeVersion: z.string().optional(),
})

/**
 * Rejects unsupported execution contexts even when extension trust support is manually overridden.
 * A WSL remote is accepted: the extension (a `workspace` kind) then runs in the WSL extension host, where the folder is a `file` URI and every path, process and Chrome is the Linux one.
 * @example requireWorkspace()
 */
export function requireWorkspace(): string {
  const folder = vscode.workspace.workspaceFolders?.[0]
  if (!vscode.workspace.isTrusted)
    throw new StudyError(
      'PREREQUISITE_MISSING',
      'Trust this workspace before starting the agent server.',
    )
  // Only a local window or a WSL remote host owns its files and processes like a local one; SSH, containers, tunnels and virtual folders do not.
  if (
    !folder ||
    folder.uri.scheme !== 'file' ||
    (vscode.env.remoteName && vscode.env.remoteName !== WSL_REMOTE_NAME)
  )
    throw new StudyError(
      'PREREQUISITE_MISSING',
      'Open a trusted file workspace on this machine or in WSL; other remote and virtual workspaces are not supported.',
    )
  return folder.uri.fsPath
}

/**
 * Lists what the editor itself lacks for a study, before any executable is looked for; called first by the prerequisite check of {@link createEnvironment}, behind every status read and run start.
 * @param workspace - The workspace folder the agent server was started for.
 * @returns The sentences of the missing prerequisites, in the order they are reported: the workspace's identity (or why no workspace can be used), then the bundled JavaScript Debugger. Empty when both hold.
 * @example
 * editorPrerequisiteGaps('/repo') // => [] in the trusted window that still has /repo open
 */
function editorPrerequisiteGaps(workspace: string): string[] {
  return [
    ...workspaceIdentityGaps(workspace),
    ...(vscode.extensions.getExtension('ms-vscode.js-debug')
      ? []
      : ['Enable the bundled JavaScript Debugger (ms-vscode.js-debug).']),
  ]
}

/**
 * Names why the window's workspace can no longer serve the agent server it was started for: it changed, or it can no longer be used; the part of the editor's prerequisites every profile shares, and the only one a rust-test run needs (it runs no JavaScript debugger).
 * @param workspace - The workspace folder the agent server was started for.
 * @returns One sentence when the workspace changed or cannot be used; empty while the window still has it open.
 * @example workspaceIdentityGaps('/repo') // => [] in the trusted window that still has /repo open
 */
function workspaceIdentityGaps(workspace: string): string[] {
  try {
    return requireWorkspace() === workspace
      ? []
      : ['Workspace identity changed; restart the agent server.']
  } catch (error) {
    return [String(error)]
  }
}

/**
 * Words what the passive Rust toolchain probe found as the rust-test readiness: the workspace's gap and the toolchain's, with the versions and machine facts the probe read and never its resolved program paths.
 * Called by the environment's `prerequisites` for `codebook_status` and by its `rustTestStartPrerequisites` for a start.
 * @param workspaceGaps - What {@link workspaceIdentityGaps} named.
 * @param toolchain - What the probe found.
 * @returns `ready` and `missing`, and `rustToolchain` with the versions, `hasCargoManifest` and `developerMode`.
 * @example rustTestReadinessOf([], { ready: true, missing: [], hasCargoManifest: true, executables: { cargo: '/Users/ada/.cargo/bin/cargo' } }).rustToolchain // => { hasCargoManifest: true, … } with no `executables`
 */
function rustTestReadinessOf(
  workspaceGaps: string[],
  toolchain: RustToolchainStatus,
) {
  const missing = [...workspaceGaps, ...toolchain.missing]
  return {
    ready: missing.length === 0,
    missing,
    // Picked field by field: the resolved programs stay private.
    rustToolchain: {
      cargoVersion: toolchain.cargoVersion,
      rustcVersion: toolchain.rustcVersion,
      lldbDapVersion: toolchain.lldbDapVersion,
      hasCargoManifest: toolchain.hasCargoManifest,
      developerMode: toolchain.developerMode,
    },
  }
}

/**
 * Words whether a Bash script can run and be paused on this machine. Which Bash it needs is known only from its first line, so {@link planBashScriptExecution} looks for that one when a run starts.
 * Called by the environment's `prerequisites` and its `bashScriptStartPrerequisites`.
 * @param workspaceGaps - What {@link workspaceIdentityGaps} named.
 * @param platform - The system the extension runs on.
 * @returns `ready` and `missing`.
 * @example bashScriptReadinessOf([], 'darwin') // => { ready: true, missing: [] }
 */
function bashScriptReadinessOf(
  workspaceGaps: string[],
  platform = process.platform,
): { ready: boolean; missing: string[] } {
  const missing = [
    ...workspaceGaps,
    ...(platform === 'darwin' || platform === 'linux'
      ? []
      : ['Bash scripts run on macOS and Linux only in this version.']),
  ]
  return { ready: missing.length === 0, missing }
}

/**
 * Words what the passive check of PHP found as the php-test readiness, with the versions and never a path.
 * Called by the environment's `prerequisites` for `codebook_status`.
 * @param workspaceGaps - What {@link workspaceIdentityGaps} named.
 * @param status - What the check found.
 * @returns `ready` and `missing`, and `phpToolchain` with the versions and whether the root has a `composer.json`.
 * @example phpTestReadinessOf([], { ready: true, missing: [], phpVersion: '8.5.13', xdebugVersion: '3.5.3', hasComposerFile: true }).phpToolchain.phpVersion // => '8.5.13'
 */
function phpTestReadinessOf(
  workspaceGaps: string[],
  {
    missing: phpGaps,
    phpVersion,
    xdebugVersion,
    hasComposerFile,
  }: Awaited<ReturnType<ReturnType<typeof createPhpStatusCheck>>>,
) {
  const missing = [...workspaceGaps, ...phpGaps]
  return {
    ready: missing.length === 0,
    missing,
    phpToolchain: { phpVersion, xdebugVersion, hasComposerFile },
  }
}

/**
 * Words what the passive check of Apple's developer tools found as the swift-test readiness, without the tools' paths.
 * Called by the environment's `prerequisites` and its `swiftTestStartPrerequisites`.
 * @param workspaceGaps - What {@link workspaceIdentityGaps} named.
 * @param toolchain - What the check found.
 * @returns `ready` and `missing`, and `swiftToolchain` with the versions and machine facts.
 * @example swiftTestReadinessOf([], status).swiftToolchain.swiftVersion // => 'Apple Swift version 6.4.4 (…)'
 */
function swiftTestReadinessOf(
  workspaceGaps: string[],
  {
    missing: toolGaps,
    swiftVersion,
    lldbDapVersion,
    hasSwiftSources,
    developerMode,
  }: SwiftToolchainStatus,
) {
  const missing = [...workspaceGaps, ...toolGaps]
  return {
    ready: missing.length === 0,
    missing,
    swiftToolchain: {
      swiftVersion,
      lldbDapVersion,
      hasSwiftSources,
      developerMode,
    },
  }
}

/**
 * Words the missing Chrome for the platform, when the prerequisite check of {@link createEnvironment} found no executable.
 * @param platform - The platform of the extension host.
 * @returns On Linux the names that were looked for on PATH and the install remedy; elsewhere the request to configure an installed Chrome.
 * @example
 * missingChromeText('darwin') // => 'codebook.chromeExecutable: configure an installed executable Chrome.'
 */
function missingChromeText(platform: NodeJS.Platform): string {
  // An unset setting on Linux that found nothing on PATH gets the Linux remedy, not the generic one.
  return platform === 'linux'
    ? `codebook.chromeExecutable: no ${CHROME_LINUX_EXECUTABLE_NAMES.slice(0, -1).join(', ')} or ${CHROME_LINUX_EXECUTABLE_NAMES.at(-1)} is on PATH. Install Google Chrome for Linux (or Chromium), or set codebook.chromeExecutable to its executable path.`
    : 'codebook.chromeExecutable: configure an installed executable Chrome.'
}

/** How often the status asks a Chrome or a Node that does not answer in time: the chat reads the status again. */
const PROGRAM_STATUS_ATTEMPTS = 1
/** How often a start does before it refuses: a first answer slowed by a cold disk comes at the second. */
const CHROME_START_ATTEMPTS = 2

/** Says whether the user may reach a path in the mode given; called for the Chrome executable. @example await isAccessible('/usr/bin/google-chrome', constants.X_OK) // => true */
function isAccessible(path: string, mode: number): Promise<boolean> {
  return access(path, mode).then(
    () => true,
    () => false,
  )
}

/** Says how often a slow Chrome is asked by a caller of {@link StudyEnvironment.prerequisites}: only the status looks for packages. @example chromeAttemptsOf({ discoverPackages: true }) // => 1 */
function chromeAttemptsOf(options?: { discoverPackages?: boolean }): number {
  return options?.discoverPackages
    ? PROGRAM_STATUS_ATTEMPTS
    : CHROME_START_ATTEMPTS
}

/** What the owned run of a Bun plan gets for the external Node it never runs: `OwnedNodeTestRun` reads its Node only to list and run Vitest, and Node's spawn refuses an empty path at once, so a Bun run can never start a Node by mistake. */
const BUN_RUN_NODE_EXECUTABLE = ''

/** Installs tracking before creating any runtime; commands retain these observers until owned teardown completes. @example const environment = await createEnvironment(context) */
export async function createEnvironment(
  context: Pick<vscode.ExtensionContext, 'extensionPath'> & {
    /** Where a node-server run keeps its process record for the next activation's orphan check; without it the record lives only in memory. */
    workspaceState?: NodeServerOrphanStore
    /** The saved-session store; absent in tests and in editors that never set one up. */
    savedSessions?: SavedSessionStorePort
    /** Shows the notice that a run needs a saved session, with a button for Set Up Saved Session…. */
    showSignInRequired?: (
      reason: SignInRequiredReason,
      reverseProxy?: ReverseProxyDeclaration,
    ) => void
    /** Writes one line to the window's Output channel; absent in tests. */
    logLine?: (line: string) => void
  },
  presentation?: StudyPresentation,
): Promise<StudyEnvironment & { dispose(): void }> {
  const workspace = requireWorkspace(),
    runs = new Map<RuntimeId, ConfiguredBrowserRun>()
  const orphanStore = context.workspaceState ?? createMemoryOrphanStore()
  const product = productSchema.parse(
    JSON.parse(
      await readFile(join(vscode.env.appRoot, 'product.json'), 'utf8'),
    ),
  )
  const editor = editorHost(vscode.env)
  const host: HostConfiguration = {
    // Devin Desktop and Antigravity run on VS Code's browser and layout paths, so only Cursor has a row of its own here; `editor` names the editor to the agent.
    id: editor === 'cursor' ? 'cursor' : 'vscode',
    editor,
    productVersion: product.version,
    apiVersion: vscode.version,
    commit: product.commit,
    browserBackend: 'managed',
  }
  const build = buildSchema.parse(
    JSON.parse(
      await readFile(join(context.extensionPath, 'dist/build.json'), 'utf8'),
    ),
  )
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory('*', {
    createDebugAdapterTracker(session) {
      const run = [...runs.values()].find((candidate) =>
        candidate.owner(session),
      )
      if (!run) return
      run.addSession(session)
      return {
        onWillReceiveMessage: (message): void => {
          if (message.type === 'request') run.onRequest(session, message)
        },
        onDidSendMessage: (message): void => {
          if (message.type === 'event') run.onEvent(session, message)
          if (message.type === 'response' && 'onResponse' in run)
            run.onResponse(session, message)
        },
        onError: (error): void =>
          run.adapterFailed(session, `Debug adapter error: ${error.message}`),
      }
    },
  })
  const termination = vscode.debug.onDidTerminateDebugSession((session) => {
    for (const run of runs.values())
      if (run.owner(session)) run.terminated(session)
  })
  // One host for the window's environment: it registers the codebook-lldb adapter, so a launch.json entry of that type meets its refusal, and it is disposed with the environment.
  const lldbAdapterHost = new LldbDebugAdapterHost(vscode)
  // One passive toolchain check for the window's life: status polls and starts reuse its answer for a short time.
  const checkRustToolchain = createRustToolchainStatusCheck({
    probe: () => probeRustToolchain(workspace),
  })
  /** What a Rust start lacks. The shared check includes the root's `Cargo.toml`, which a start with a declared folder does not need. */
  const rustStartPrerequisites = async (cargoFolder?: string) => {
    const checkToolchain =
      cargoFolder === undefined
        ? checkRustToolchain
        : createRustToolchainStatusCheck({
            probe: () =>
              probeRustToolchain(workspace, undefined, { cargoFolder }),
          })
    const { ready, missing } = rustTestReadinessOf(
      workspaceIdentityGaps(workspace),
      await checkToolchain(),
    )
    return { ready, missing }
  }
  // The same for Swift: a JavaScript repository costs one `git ls-files`.
  const checkSwiftToolchain = createToolchainStatusCheck<SwiftToolchainStatus>({
    probe: () => probeSwiftToolchain(workspace),
    words: {
      toolchain: 'Swift toolchain',
      tools: '`swiftc`, `lldb-dap`, macOS Developer Mode',
    },
    notReady: (missing) => ({ ready: false, missing: [missing] }),
  })
  // PHP is asked only beside a composer.json: another repository costs no process.
  const checkPhp = createPhpStatusCheck({
    workspace,
    hidePaths: createRootHider(causeRootsFor([], workspace)),
  })
  const focus = vscode.debug.onDidChangeActiveDebugSession((session) => {
    // Closed history must not grow with unrelated future editor activity.
    for (const run of runs.values())
      if (!run.view().cleaned && run.activeSessions.size)
        run.evidence.record('focus.changed', { sessionId: session?.id })
  })
  // One lookup for the window's life: it remembers the last PATH search between prerequisite checks.
  const lookUpChromeExecutable = createChromeExecutableLookup()
  // One Bun check for the window's life: it remembers a usable Bun between status calls and runs one probe at a time.
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: runBunProgram,
    // The window's own system: native Windows reads not ready without a Bun probe.
    platform: process.platform,
  })
  const configuredNodeExecutable = (attempts?: number) =>
    resolveExternalNodeExecutable(
      vscode.workspace
        .getConfiguration('codebook')
        .get<string>('nodeExecutable', 'node'),
      attempts,
    )
  // What a Node run (a vitest-node test, a server, a script) needs of the editor and the machine: the workspace, the bundled debugger and the external Node, without Chrome.
  const resolveNodePrerequisites = async (attempts?: number) => {
    const editorMissing = editorPrerequisiteGaps(workspace)
    const nodeMissing = [...editorMissing]
    let nodeExecutable: string | undefined
    try {
      nodeExecutable = await configuredNodeExecutable(attempts)
    } catch (error) {
      nodeMissing.push(
        // A Node that is there and slow asks for no setting.
        error instanceof StudyError
          ? error.message
          : 'codebook.nodeExecutable: configure an executable external Node.js >=24.',
      )
    }
    return { nodeMissing, nodeExecutable, editorMissing }
  }
  /**
   * Refuses a Node run whose editor prerequisites or external Node are missing, or whose window's workspace changed, before anything is created; called by the node-server and node-script run factories, the saved-session setup, and for a Vitest plan by {@link requireNodeTestRunPrerequisites}.
   * @param runName - How the run is named in the stale-workspace refusal (`the Node test`, `the Node server run`).
   * @returns The configured external Node executable.
   * @throws `PREREQUISITE_MISSING` naming every gap; `STALE_INSTANCE` after a workspace change.
   * @example await requireNodeRunPrerequisites('the Node test') // => '/usr/local/bin/node'
   */
  const requireNodeRunPrerequisites = async (
    runName: string,
  ): Promise<string> => {
    const prerequisites = await resolveNodePrerequisites()
    if (prerequisites.nodeMissing.length || !prerequisites.nodeExecutable)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        prerequisites.nodeMissing.join('; '),
      )
    if (requireWorkspace() !== workspace)
      throw new StudyError(
        'STALE_INSTANCE',
        `Workspace identity changed before ${runName}.`,
      )
    return prerequisites.nodeExecutable
  }
  /**
   * Refuses a node-test run whose prerequisites for its plan are missing, or whose window's workspace changed, before anything is created; called by the node-test run factory.
   * Every plan but Bun's needs the editor's prerequisites and the external Node ({@link requireNodeRunPrerequisites}). A Bun plan runs on the learner's Bun, which its pre-history check found, and needs the editor's prerequisites alone: no Node is looked up.
   * @param plan - The run's plan from its pre-history check.
   * @returns The Node executable the owned run gets: the external Node, or {@link BUN_RUN_NODE_EXECUTABLE} for a Bun plan.
   * @throws `PREREQUISITE_MISSING` naming every gap (the workspace's identity among the editor's); `STALE_INSTANCE` after a workspace change during the Node lookup.
   * @example await requireNodeTestRunPrerequisites(bunPlan) // => '' in the trusted window that still has the workspace open
   */
  const requireNodeTestRunPrerequisites = async (
    plan: NodeTestRunPlan,
  ): Promise<string> => {
    if (plan.runner !== 'bun-test')
      return requireNodeRunPrerequisites('the Node test')
    const editorMissing = editorPrerequisiteGaps(workspace)
    if (editorMissing.length)
      throw new StudyError('PREREQUISITE_MISSING', editorMissing.join('; '))
    return BUN_RUN_NODE_EXECUTABLE
  }
  /**
   * Looks Chrome up on this machine apart from Node, so a chrome-extension start never waits on the Node lookup.
   * Called by {@link resolvePrerequisites} and the chrome-extension run factory and start hook.
   * @param attempts - How often a Chrome that does not answer in time is asked: once for the status, which the chat reads again, and twice for a start, which would refuse.
   * @returns The Chrome executable with its version text when found ({@link readChromeVersion}), and the gaps the lookup itself found.
   * @example await resolveChrome(CHROME_START_ATTEMPTS) // => { chromeMissing: [], chrome: { binary: '/usr/bin/google-chrome', version: 'Google Chrome 156.0.8078.74' } }
   */
  const resolveChrome = async (attempts: number) => {
    const chromeMissing: string[] = []
    let chrome: HostConfiguration['chrome']
    const configuration = vscode.workspace.getConfiguration('codebook')
    const binary = await lookUpChromeExecutable(
      configuration.get<string>('chromeExecutable', ''),
      process.platform,
      process.env.PATH,
      (path) => isAccessible(path, filesystemConstants.X_OK),
    )
    if (!binary) chromeMissing.push(missingChromeText(process.platform))
    else {
      const read = await readChromeVersion(binary, {
        platform: process.platform,
        exists: (path) => isAccessible(path, filesystemConstants.F_OK),
        isExecutable: (path) => isAccessible(path, filesystemConstants.X_OK),
        readText: (path) => readFile(path, 'utf8'),
        runVersion: async (path) =>
          (
            await executeFile(path, ['--version'], {
              timeout: PREREQUISITE_TIMEOUT_MS,
            })
          ).stdout,
        attempts,
      })
      if ('version' in read) chrome = { binary, version: read.version }
      else chromeMissing.push(read.missing)
    }
    return { chromeMissing, chrome }
  }
  /**
   * Joins the editor's gaps with the chrome-extension profile's own (system, Chrome, version) for status and for the start's wait.
   * @param editorMissing - The editor gaps (js-debug, workspace identity).
   * @param chromeMissing - What the Chrome lookup found missing.
   * @param chrome - The found Chrome, when any.
   * @returns Every sentence that keeps the profile from running; empty when it can.
   */
  const chromeExtensionGaps = (
    editorMissing: readonly string[],
    chromeMissing: readonly string[],
    chrome: HostConfiguration['chrome'],
  ) => [
    ...editorMissing,
    ...chromeExtensionPrerequisiteGaps({
      platform: process.platform,
      chromeMissing,
      chromeVersion: chrome?.version,
    }),
  ]
  const resolvePrerequisites = async (attempts: number) => {
    const { nodeMissing, nodeExecutable, editorMissing } =
      await resolveNodePrerequisites(attempts)
    const { chromeMissing, chrome } = await resolveChrome(attempts)
    const missing = [...nodeMissing, ...chromeMissing]
    return {
      ready: missing.length === 0,
      missing,
      nodeMissing,
      editorMissing,
      chromeMissing,
      nodeExecutable,
      chrome,
    }
  }
  /** Makes one of a run's questions: the editor's native modal, raised once the learner is back in this window. Every question of a run is made here, so none can come up behind another program. */
  const askInModal = <Question, Rest extends unknown[]>(
    createAsker: (show: ShowModalQuestion) => RunQuestionAsker<Question, Rest>,
  ): RunQuestionAsker<Question, Rest> =>
    askWhenBack(
      createAsker((message, detail, ...items) =>
        vscode.window.showWarningMessage(
          message,
          { modal: true, detail },
          ...items,
        ),
      ),
      vscode.window,
    )
  // One asker for the window's life, so a retry joins a modal still on screen.
  const askToSendStateChangingRequest = askInModal(
    createStateChangingRequestAsker,
  )
  // One asker for the window's life: an answer to a dialog whose run already ended only shows a notice.
  const confirmNodeScriptRun = askInModal((show) =>
    createNodeScriptRunAsker(
      show,
      (shortRunId) =>
        void showPlainNotice(
          vscode.window,
          'information',
          `Codebook did not run the script: run ${shortRunId} already ended before the question was answered. Ask the chat to start a new run if you still want it.`,
        ),
    ),
  )
  // One asker for the window's life: a rust-bin run asks before Cargo compiles or executes the binary.
  const confirmRustBinRun = askInModal((show) =>
    createRustBinRunAsker(
      show,
      (shortRunId) =>
        void showPlainNotice(
          vscode.window,
          'information',
          `Codebook did not build or run the Rust binary: run ${shortRunId} already ended before the question was answered. Ask the chat to start a new run if you still want it.`,
        ),
    ),
  )
  // One asker for the window's life: a swift-test run asks before the project's command starts.
  const confirmSwiftTestRun = askInModal((show) =>
    createSwiftTestRunAsker(
      show,
      (shortRunId) =>
        void showPlainNotice(
          vscode.window,
          'information',
          `Codebook did not build or run the Swift test: run ${shortRunId} already ended before the question was answered. Ask the chat to start a new run if you still want it.`,
        ),
    ),
  )
  // One asker for the window's life: a bash-script run asks before the script starts.
  const confirmBashScriptRun = askInModal((show) =>
    createBashScriptRunAsker(
      show,
      (shortRunId) =>
        void showPlainNotice(
          vscode.window,
          'information',
          `Codebook did not run the Bash script: run ${shortRunId} already ended before the question was answered. Ask the chat to start a new run if you still want it.`,
        ),
    ),
  )
  // One asker for the window's life: a php-test run asks before PHPUnit starts.
  const confirmPhpTestRun = askInModal((show) =>
    createPhpTestRunAsker(
      show,
      (shortRunId) =>
        void showPlainNotice(
          vscode.window,
          'information',
          `Codebook did not run the PHP test: run ${shortRunId} already ended before the question was answered. Ask the chat to start a new run if you still want it.`,
        ),
    ),
  )
  // One asker for the window's life: the run of a Laravel page asks before the application starts.
  const confirmLaravelRun = askInModal((show) =>
    createLaravelRunAsker(
      show,
      (shortRunId) =>
        void showPlainNotice(
          vscode.window,
          'information',
          `Codebook did not start the Laravel application: run ${shortRunId} already ended before the question was answered. Ask the chat to start a new run if you still want it.`,
        ),
    ),
  )
  // One asker for the window's life: a Vite library run asks before it builds anything.
  const confirmViteLibraryRun = askInModal((show) =>
    createViteLibraryRunAsker(
      show,
      (shortRunId) =>
        void showPlainNotice(
          vscode.window,
          'information',
          `Codebook did not build or run the Example: run ${shortRunId} already ended before the question was answered. Ask the chat to start a new run if you still want it.`,
        ),
    ),
  )
  /** Makes Laravel's side for the run of a Laravel page; a run of another adapter has none. */
  const laravelPartsOf = async (
    { configuration }: RuntimeDefinition,
    control: RuntimeControl | undefined,
  ): Promise<LaravelRunParts | undefined> =>
    configuration.adapter === LARAVEL_ADAPTER
      ? loadLaravelRunParts({
          adapterHost: lldbAdapterHost,
          confirmRun: confirmLaravelRun,
          privateRoots: control?.privateRoots,
          runClock: {
            now: () => performance.now(),
            set: REAL_DEADLINE_TIMERS.set,
          },
          logLine: context.logLine,
        })
      : undefined
  // Each ask of the saved-session operations question is its own native modal (ENG-6).
  const confirmSavedSessionOperations = askInModal(
    createSavedSessionOperationsAsker,
  )
  // The learner types an ask-learner secret into the editor's own masked input box, never into the chat.
  const askLearnerSecret = createLearnerSecretAsker(
    (options, token: vscode.CancellationToken) =>
      vscode.window.showInputBox(options, token),
    () => {
      const source = new vscode.CancellationTokenSource()
      return {
        token: source.token,
        cancel: (): void => source.cancel(),
        dispose: (): void => source.dispose(),
      }
    },
  )
  return {
    workspace,
    host,
    remoteName: vscode.env.remoteName,
    build,
    assertWorkspace(): void {
      if (requireWorkspace() !== workspace)
        throw new StudyError(
          'STALE_INSTANCE',
          'Workspace identity changed; reconnect before reading or publishing repository content.',
        )
    },
    prerequisites: async (options) => {
      let ownedConfiguredLock: DevelopmentLockIdentity | undefined
      let preparingConfiguredRun = false,
        releasingConfiguredRun = false
      // Only one live configured run may own this workspace lock; status still checks the surrounding build.
      for (const run of runs.values()) {
        if (run instanceof ConfiguredBrowserRun) {
          preparingConfiguredRun ||= run.view().status === 'preparing'
          releasingConfiguredRun ||= run.isCleaning()
          ownedConfiguredLock = run.ownsDevelopmentLock()
        }
        if (ownedConfiguredLock) break
      }
      const [
        {
          ready,
          missing,
          nodeMissing,
          editorMissing,
          chromeMissing,
          chrome,
          nodeExecutable,
        },
        checkedConfigured,
        vitestSearch,
        testRunners,
        machineMissing,
        scriptMachineMissing,
        rustToolchain,
        swiftToolchain,
        phpStatus,
      ] = await Promise.all([
        resolvePrerequisites(chromeAttemptsOf(options)),
        // Even during a run, recheck dependencies and directories; only its exact live lock is permitted.
        assertDevelopmentWorkspace(
          workspace,
          new AbortController().signal,
          ownedConfiguredLock,
        ).then(
          () => [],
          (error) => [String(error)],
        ),
        // A usable Vitest anywhere in the repository is named before any start; a start checks its test's own.
        searchRepositoryVitest(workspace).catch((error: unknown) => ({
          vitestSearch: 'incomplete' as const,
          // The reason reaches the agent in codebook_status, so it names no private path (F10).
          missing: `node-test could not finish looking for Vitest in the repository: ${sanitizeCause(error, causeRootsFor([], workspace))}. A start still checks the cited test's own package.`,
        })),
        // Jest, Mocha and the runners whose test file Node runs by itself; a failed search names none, and a start looks for itself.
        searchRepositoryTestRunners(workspace).catch(() => ({})),
        // The machine's part of node-server: a supported system, a listener tool and ps.
        nodeServerMachineGaps(),
        // The machine's part of node-script: the same system and ps, but no listener tool.
        nodeServerMachineGaps({ profile: 'node-script' }),
        // The machine's part of rust-test: the passive toolchain probe, never a Cargo command of the workspace; a probe slower than the wait reads as still running, and its answer serves the next call.
        checkRustToolchain({ waitMs: RUST_TOOLCHAIN_STATUS_WAIT_MS }),
        checkSwiftToolchain({ waitMs: RUST_TOOLCHAIN_STATUS_WAIT_MS }),
        checkPhp(RUST_TOOLCHAIN_STATUS_WAIT_MS),
      ])
      // WXT projects the chrome-extension profile can build (read without running any config); the external Node is reported only when one is listed.
      const wxtStatus = await readWxtProjectStatus(
        workspace,
        async () =>
          (
            await resolveExternalNode(
              vscode.workspace
                .getConfiguration('codebook')
                .get<string>('nodeExecutable', 'node'),
              PROGRAM_STATUS_ATTEMPTS,
            )
          ).version,
      )
      // The package manager the library route would build with; only a run that declares `library` needs it, so it never changes readiness.
      // A failed read only omits the status; it must not fail the whole readiness report.
      const repositoryPackageManager = await describeRepositoryPackageManager(
        workspace,
        nodeExecutable,
      ).catch(() => undefined)
      // A managed run that is preparing or releasing blocks a new start under either adapter.
      const managedRunState = releasingConfiguredRun
        ? [MANAGED_RUN_RELEASING_MESSAGE]
        : preparingConfiguredRun
          ? [MANAGED_RUN_PREPARING_MESSAGE]
          : []
      // A preparing run may have created its lock before it has sealed ownership; never label that interval foreign.
      const configured = managedRunState.length
        ? [
            ...checkedConfigured.filter(
              (message) => !message.includes('Next development build lock'),
            ),
            ...managedRunState,
          ]
        : checkedConfigured
      const check = (specific: string[]) => ({
        ready: ready && specific.length === 0,
        missing: [...missing, ...specific],
      })
      // Only the status answer pays for the discovery of Next apps below the root; a start judges its own package.
      const found = options?.discoverPackages
        ? await readStatusAdapterReadiness(
            workspace,
            nodeExecutable,
            new AbortController().signal,
            // The run's own live lock is not foreign at its own package.
            { discovery: { ownedLock: ownedConfiguredLock } },
          )
        : await readRepositoryAdapterReadiness(
            workspace,
            nodeExecutable,
            new AbortController().signal,
          )
      const adapters = await readLaravelReadiness(workspace, found, phpStatus)
      return {
        ready,
        missing,
        profiles: {
          'repository-browser': {
            ...check(configured),
            adapters: {
              // A next-dev-webpack start needs the shared prerequisites, Next's own workspace checks and no other managed run, as the profile does; the adapter's own gaps join them once.
              'next-dev-webpack': {
                ...adapters['next-dev-webpack'],
                ...check([
                  ...new Set([
                    ...adapters['next-dev-webpack'].missing,
                    ...configured,
                  ]),
                ]),
                // Each nested app is ready for a start only with the shared prerequisites and no managed run in the way, as the root is.
                ...(adapters['next-dev-webpack'].packages
                  ? {
                      packages: adapters['next-dev-webpack'].packages.map(
                        (entry) => ({
                          ...entry,
                          ...check([...entry.missing, ...managedRunState]),
                        }),
                      ),
                    }
                  : {}),
              },
              // A vite-dev start needs the shared prerequisites, Vite's own gates and no other managed run; Next's workspace checks do not apply to it, so a Vite app without Next can start.
              'vite-dev': composeAdapterReadiness(
                adapters['vite-dev'],
                check,
                managedRunState,
              ),
              // A react-scripts-dev start composes like vite-dev: the shared prerequisites, the app's own gaps (readReactScriptsPackageReadiness) and no other managed run, for the adapter and each listed app.
              'react-scripts-dev': composeAdapterReadiness(
                adapters['react-scripts-dev'],
                check,
                managedRunState,
              ),
              // An expo-web-dev start composes the same way: the shared prerequisites, the app's own gaps (readExpoWebPackageReadiness) and no other managed run.
              'expo-web-dev': composeAdapterReadiness(
                adapters['expo-web-dev'],
                check,
                managedRunState,
              ),
              // A static-page start composes the same way: the shared prerequisites, the page's own gaps (readStaticPageReadiness) and no other managed run.
              'static-page': composeAdapterReadiness(
                adapters['static-page'],
                check,
                managedRunState,
              ),
              // Listed only in a repository that holds a Laravel application; it composes the same way.
              ...composeLaravelReadiness(adapters, check, managedRunState),
            },
          },
          'node-test': {
            ready:
              nodeMissing.length === 0 &&
              vitestSearch.vitestSearch === 'usable',
            missing: [
              ...nodeMissing,
              ...missingVitestOf(vitestSearch, testRunners),
            ],
            vitestSearch: vitestSearch.vitestSearch,
            testRunners,
          },
          'node-server': {
            ready: nodeMissing.length === 0 && machineMissing.length === 0,
            missing: [...nodeMissing, ...machineMissing],
          },
          'node-script': {
            ready:
              nodeMissing.length === 0 && scriptMachineMissing.length === 0,
            missing: [...nodeMissing, ...scriptMachineMissing],
            repositoryPackageManager,
          },
          'rust-test': rustTestReadinessOf(
            workspaceIdentityGaps(workspace),
            rustToolchain,
          ),
          'rust-bin': rustTestReadinessOf(
            workspaceIdentityGaps(workspace),
            rustToolchain,
          ),
          'swift-test': swiftTestReadinessOf(
            workspaceIdentityGaps(workspace),
            swiftToolchain,
          ),
          'bash-script': bashScriptReadinessOf(
            workspaceIdentityGaps(workspace),
          ),
          'php-test': phpTestReadinessOf(
            workspaceIdentityGaps(workspace),
            phpStatus,
          ),
          'chrome-extension': (() => {
            // The editor's gaps (a disabled js-debug, a workspace mismatch) count; the Node executable does not.
            const gaps = chromeExtensionGaps(
              editorMissing,
              chromeMissing,
              chrome,
            )
            return {
              ready: gaps.length === 0,
              missing: gaps,
              ...wxtStatus,
            }
          })(),
        },
      }
    },
    async createRuntime(
      directory: string,
      profile: RuntimeDefinition,
      control?: RuntimeControl,
    ): Promise<StudyRuntime> {
      const prerequisites = await resolvePrerequisites(CHROME_START_ATTEMPTS)
      if (
        !prerequisites.ready ||
        !prerequisites.nodeExecutable ||
        !prerequisites.chrome
      )
        throw new StudyError(
          'PREREQUISITE_MISSING',
          prerequisites.missing.join('; '),
        )
      const laravel = await laravelPartsOf(profile, control)
      control?.signal.throwIfAborted()
      // A released run gets no further debugger events; keeping it would hold its journal and script maps for the window's life.
      for (const [id, released] of runs)
        if (released.view().cleaned) runs.delete(id)
      const run = new ConfiguredBrowserRun({
        directory,
        workspace,
        definition: profile,
        control,
        node: prerequisites.nodeExecutable,
        host: { ...host, chrome: prerequisites.chrome },
        assertWorkspace() {
          if (requireWorkspace() !== workspace)
            throw new StudyError(
              'STALE_INSTANCE',
              'Workspace identity changed during the configured study.',
            )
        },
        createViewport: presentation?.createViewport,
        laravel,
        // Only a version 3 run reads the store; the run decides, and versions 1 and 2 never call it.
        savedSession: savedSessionPortOf(context.savedSessions, workspace),
        onSignInRequired: ({ reason, reverseProxy }) =>
          context.showSignInRequired?.(reason, reverseProxy),
        viteLibrary: {
          confirm: confirmViteLibraryRun,
          resolveNode: () => resolveExternalNode(prerequisites.nodeExecutable!),
        },
        revealSource: async (snapshot) => {
          // A render may pause its stops out of declared order, so the snapshot's declared stop is looked up by its declaredIndex.
          const stop = declaredStopOfSnapshot(
            profile.configuration,
            run.view().snapshots,
            snapshot.id,
          )?.stop
          if (!stop)
            throw new StudyError(
              'EVIDENCE_UNAVAILABLE',
              'Captured source stop is unavailable.',
            )
          if (
            !(await presentation?.revealSource(
              snapshot,
              join(workspace, stop.source.path),
            ))
          )
            throw new StudyError(
              'EVIDENCE_UNAVAILABLE',
              'Open the Study reader to inspect this immutable captured source.',
            )
        },
      })
      runs.set(run.id, run)
      return run
    },
    async nodeServerStartPrerequisites() {
      const [{ nodeMissing }, machineMissing] = await Promise.all([
        resolveNodePrerequisites(),
        nodeServerMachineGaps(),
      ])
      const missing = [...nodeMissing, ...machineMissing]
      return { ready: missing.length === 0, missing }
    },
    async nodeScriptStartPrerequisites() {
      const [{ nodeMissing }, machineMissing] = await Promise.all([
        resolveNodePrerequisites(),
        nodeServerMachineGaps({ profile: 'node-script' }),
      ])
      const missing = [...nodeMissing, ...machineMissing]
      return { ready: missing.length === 0, missing }
    },
    rustTestStartPrerequisites: rustStartPrerequisites,
    rustBinStartPrerequisites: rustStartPrerequisites,
    async swiftTestStartPrerequisites() {
      const { ready, missing } = swiftTestReadinessOf(
        workspaceIdentityGaps(workspace),
        await checkSwiftToolchain(),
      )
      return { ready, missing }
    },
    async bashScriptStartPrerequisites() {
      return bashScriptReadinessOf(workspaceIdentityGaps(workspace))
    },
    async phpTestStartPrerequisites() {
      // PHP is asked by the run's plan alone, in the test's own folder, where a version manager can name another one than in the root.
      const missing = workspaceIdentityGaps(workspace)
      return { ready: missing.length === 0, missing }
    },
    async nodeTestStartPrerequisites(adapter) {
      // A bun-test start runs on the learner's Bun alone, which its pre-history check looks for: the external Node does not hold it, the editor's own gaps and native Windows (whose attach and cleanup cannot work yet) do.
      if (adapter === 'bun-test') {
        const missing = [
          ...editorPrerequisiteGaps(workspace),
          ...bunTestPlatformGaps(process.platform),
        ]
        return { ready: missing.length === 0, missing }
      }
      const { nodeMissing } = await resolveNodePrerequisites()
      return { ready: nodeMissing.length === 0, missing: nodeMissing }
    },
    // Bun is looked for where a `loader: "bun"` start looks (findBunRuntime): the extension host's own PATH, then the learner's home.
    bunTestReadiness: () => checkBunTest(process.env.PATH, homedir()),
    async checkNodeTestFiles(
      configuration: NodeTestConfiguration,
      citedSources: ConfiguredDescriptor['sources'],
      control: NodeTestPreparationControl,
    ) {
      // The owned run's own checks, made before the history begins: a refusal leaves no zero-entry history behind (F57).
      assertConfiguredSourceDocuments(
        workspace,
        citedSources,
        vscode.workspace.textDocuments,
      )
      const { root, testFile } = await checkNodeTestFiles(
        workspace,
        configuration,
      )
      // A Bun test has no Vitest search, root claim or listing: it runs in its package's folder on the learner's Bun, which is looked up here, before the history.
      if (configuration.adapter === 'bun-test') {
        // A start stopped or past its preparation deadline asks no Bun, and one that came to either while Bun answered ends here, before its history, as a Vitest root listing that outlived its deadline does.
        assertBunTestPreparationActive(control, configuration.testFile)
        // A Stop ends the plan's walk for the working folder and its read of the bunfig.toml at once, so a stalled look or a slow or huge file does not keep the start's slot taken.
        const plan = await planBunTestExecution({
          root,
          testFile,
          signal: control.signal,
        }).catch((error: unknown) => {
          // A plan that failed once the start was stopped or past its deadline is refused as that end, as a plan that answered then is; a failure in time (no usable Bun) is the plan's own refusal.
          assertBunTestPreparationActive(control, configuration.testFile)
          throw error
        })
        assertBunTestPreparationActive(control, configuration.testFile)
        return plan
      }
      // The project's own Jest or Mocha is asked how it runs the file.
      const { adapter } = configuration
      if (isPackageTestRunner(adapter))
        return planPackageTestExecution({
          root,
          testFile,
          configuration: { ...configuration, adapter },
          readNode: configuredNodeExecutable,
          control,
        })
      // A node-native test runs on the external Node 24+ in its nearest package working folder, with no Vitest search or Bun lookup.
      if (configuration.adapter === 'node-native') {
        assertNodeNativeTestPreparationActive(control, configuration.testFile)
        const plan = await planNodeNativeTestExecution({
          root,
          testFile,
          ...(configuration.nodeOptions
            ? {
                nodeOptions: {
                  declared: configuration.nodeOptions,
                  readNode: configuredNodeExecutable,
                },
              }
            : {}),
          signal: control.signal,
        }).catch((error: unknown) => {
          assertNodeNativeTestPreparationActive(control, configuration.testFile)
          throw error
        })
        assertNodeNativeTestPreparationActive(control, configuration.testFile)
        return plan
      }
      return planNodeTestExecution({
        root,
        testFile,
        declaredTestFile: configuration.testFile,
        ...(configuration.config !== undefined
          ? { config: configuration.config }
          : {}),
        ...(configuration.project !== undefined
          ? { project: configuration.project }
          : {}),
        ...(configuration.packageRoot !== undefined
          ? { packageRoot: configuration.packageRoot }
          : {}),
        // The Node executable is looked up only when a root claim lists from the root.
        listRootClaim: async (request) =>
          listVitestForRootClaim(request, {
            node: await configuredNodeExecutable(),
            cancellation: control.signal,
            deadlineAt: control.deadlineAt,
            now: control.now,
            onReleaseFailed: control.onListingNotReleased,
          }),
      }).catch((failure: unknown) => {
        // A Vitest listing that failed or passed its deadline before any run exists gets the test-run recovery, not the general RUNTIME_FAILED one worded for a browser click.
        throw nodeTestVitestFailure(failure)
      })
    },
    async createNodeTestRun(
      configuration: NodeTestConfiguration,
      record: (type: string, detail?: unknown) => unknown,
      citedSources: ConfiguredDescriptor['sources'],
      plan: NodeTestRunPlan | undefined,
      privateRoots?: CauseRoots,
    ) {
      if (!plan)
        throw new StudyError(
          'PREREQUISITE_MISSING',
          'The node-test run has no execution plan from its preparation check.',
        )
      const nodeExecutable = await requireNodeTestRunPrerequisites(plan)
      // Load the VS Code-backed owner only after a caller selects this profile; environment unit tests run in plain Node.
      const { OwnedNodeTestRun } = await import('./ownedNodeTestRun.js')
      return new OwnedNodeTestRun(
        workspace,
        configuration,
        nodeExecutable,
        record,
        citedSources,
        plan,
        privateRoots,
        presentation?.prepareOutputTerminalPlace,
      )
    },
    async createNodeServerRun(
      configuration: NodeServerConfiguration,
      record: (type: string, detail?: unknown) => unknown,
      citedSources: ConfiguredDescriptor['sources'],
      runId: RunId,
      history?: NodeServerHistorySink,
      privateRoots?: CauseRoots,
      registerLearnerSecrets?: (values: Iterable<string>) => Promise<number>,
    ) {
      const node = await resolveExternalNode(
        await requireNodeRunPrerequisites('the Node server run'),
      )
      // Load the VS Code-backed run only after a caller selects this profile; environment unit tests run in plain Node.
      const [
        { createOwnedNodeServerRun },
        { createProductNodeServerRunDependencies },
      ] = await Promise.all([
        import('./ownedNodeServerRun.js'),
        import('./nodeServerRunDependencies.js'),
      ])
      return createOwnedNodeServerRun({
        workspace,
        configuration,
        record,
        citedSources,
        runId,
        history,
        ...(privateRoots ? { privateRoots } : {}),
        ...(registerLearnerSecrets ? { registerLearnerSecrets } : {}),
        ...outputTerminalOptions(presentation),
        dependencies: createProductNodeServerRunDependencies({
          node,
          utilities: createNodeServerRunUtilities(orphanStore),
        }),
      })
    },
    async createNodeScriptRun(
      configuration: NodeScriptConfiguration,
      record: (type: string, detail?: unknown) => unknown,
      citedSources: ConfiguredDescriptor['sources'],
      runId: RunId,
      history?: NodeScriptHistorySink,
      privateRoots?: CauseRoots,
      traceUri?: string,
      onConfirmed?: () =>
        | Promise<NodeScriptHistorySink | undefined>
        | NodeScriptHistorySink
        | undefined,
    ) {
      const node = await resolveExternalNode(
        await requireNodeRunPrerequisites('the Node script run'),
      )
      // Load the VS Code-backed run only after a caller selects this profile; environment unit tests run in plain Node.
      const [
        { createOwnedNodeScriptRun },
        { createProductNodeScriptRunDependencies },
      ] = await Promise.all([
        import('./ownedNodeScriptRun.js'),
        import('./nodeScriptRunDependencies.js'),
      ])
      return createOwnedNodeScriptRun({
        workspace,
        configuration,
        record,
        citedSources,
        runId,
        history,
        onConfirmed,
        traceUri,
        ...(privateRoots ? { privateRoots } : {}),
        ...outputTerminalOptions(presentation),
        dependencies: createProductNodeScriptRunDependencies({
          workspace,
          node,
          orphanStore,
          confirmRun: confirmNodeScriptRun,
        }),
      })
    },
    async createRustTestRun(
      configuration,
      record,
      citedSources,
      runId,
      privateRoots,
      // The history the service started for the run, if any; the run tells it what happened and with it the debugger keeps each stop's reads for its replay.
      history?: RustTestHistorySink,
    ) {
      if (requireWorkspace() !== workspace)
        throw new StudyError(
          'STALE_INSTANCE',
          'Workspace identity changed before the Rust test run.',
        )
      // Load the VS Code-backed run and debugger only after a caller selects this profile; environment unit tests run in plain Node.
      const [{ OwnedRustTestRun }, { VscodeRustLldbDebugger }] =
        await Promise.all([
          import('./ownedRustTestRun.js'),
          import('./vscodeRustLldbDebugger.js'),
        ])
      return new OwnedRustTestRun({
        runId,
        workspace,
        configuration,
        citedSources,
        record,
        debugger: new VscodeRustLldbDebugger(lldbAdapterHost),
        editor: vscode,
        prepareOutputTerminalPlace: presentation?.prepareOutputTerminalPlace,
        // Both are optional for the run: it reads an absent one and an undefined one alike.
        privateRoots,
        history,
        runClock: {
          now: () => performance.now(),
          set: REAL_DEADLINE_TIMERS.set,
        },
      })
    },
    async createRustBinRun(
      configuration,
      record,
      citedSources,
      runId,
      privateRoots,
      onConfirmed,
    ) {
      if (requireWorkspace() !== workspace)
        throw new StudyError(
          'STALE_INSTANCE',
          'Workspace identity changed before the Rust binary run.',
        )
      const [{ OwnedRustBinRun }, { VscodeRustLldbDebugger }] =
        await Promise.all([
          import('./ownedRustBinRun.js'),
          import('./vscodeRustLldbDebugger.js'),
        ])
      // Re-check workspace identity after dynamic import so a workspace switch mid-import never starts a build in the old workspace.
      if (requireWorkspace() !== workspace)
        throw new StudyError(
          'STALE_INSTANCE',
          'Workspace identity changed before the Rust binary run.',
        )
      return new OwnedRustBinRun({
        runId,
        workspace,
        configuration,
        citedSources,
        record,
        confirmRun: confirmRustBinRun,
        onConfirmed,
        debugger: new VscodeRustLldbDebugger(lldbAdapterHost),
        editor: vscode,
        prepareOutputTerminalPlace: presentation?.prepareOutputTerminalPlace,
        privateRoots,
        runClock: {
          now: () => performance.now(),
          set: REAL_DEADLINE_TIMERS.set,
        },
      })
    },
    async createSwiftTestRun(input) {
      const [{ OwnedSwiftTestRun }, { VscodeRustLldbDebugger }] =
        await Promise.all([
          import('./ownedSwiftTestRun.js'),
          import('./vscodeRustLldbDebugger.js'),
        ])
      // After the import, so a workspace switch meanwhile never starts a build in the old workspace.
      if (requireWorkspace() !== workspace)
        throw new StudyError(
          'STALE_INSTANCE',
          'Workspace identity changed before the Swift test run.',
        )
      return new OwnedSwiftTestRun({
        ...input,
        workspace,
        confirmRun: confirmSwiftTestRun,
        debugger: new VscodeRustLldbDebugger(lldbAdapterHost),
        editor: vscode,
        prepareOutputTerminalPlace: presentation?.prepareOutputTerminalPlace,
        runClock: {
          now: () => performance.now(),
          set: REAL_DEADLINE_TIMERS.set,
        },
      })
    },
    async createBashScriptRun(input) {
      const [{ OwnedBashScriptRun }, { VscodeRustLldbDebugger }] =
        await Promise.all([
          import('./ownedBashScriptRun.js'),
          import('./vscodeRustLldbDebugger.js'),
        ])
      // After the import, so a workspace switch meanwhile never starts a script in the old workspace.
      if (requireWorkspace() !== workspace)
        throw new StudyError(
          'STALE_INSTANCE',
          'Workspace identity changed before the Bash script run.',
        )
      return new OwnedBashScriptRun({
        ...input,
        workspace,
        confirmRun: confirmBashScriptRun,
        debugger: new VscodeRustLldbDebugger(lldbAdapterHost),
        editor: vscode,
        prepareOutputTerminalPlace: presentation?.prepareOutputTerminalPlace,
        runClock: {
          now: () => performance.now(),
          set: REAL_DEADLINE_TIMERS.set,
        },
      })
    },
    async createPhpTestRun(input) {
      const [{ OwnedPhpTestRun }, { VscodeRustLldbDebugger }, parts] =
        await Promise.all([
          import('./ownedPhpTestRun.js'),
          import('./vscodeRustLldbDebugger.js'),
          loadPhpTestRunParts(),
        ])
      // After the import, so a workspace switch meanwhile never starts a test in the old workspace.
      if (requireWorkspace() !== workspace)
        throw new StudyError(
          'STALE_INSTANCE',
          'Workspace identity changed before the PHP test run.',
        )
      return new OwnedPhpTestRun({
        ...input,
        ...parts,
        workspace,
        confirmRun: confirmPhpTestRun,
        debugger: new VscodeRustLldbDebugger(lldbAdapterHost),
        editor: vscode,
        prepareOutputTerminalPlace: presentation?.prepareOutputTerminalPlace,
        runClock: {
          now: () => performance.now(),
          set: REAL_DEADLINE_TIMERS.set,
        },
        logLine: context.logLine,
      })
    },
    async chromeExtensionStartPrerequisites() {
      const { chromeMissing, chrome } = await resolveChrome(
        CHROME_START_ATTEMPTS,
      )
      const missing = chromeExtensionGaps(
        editorPrerequisiteGaps(workspace),
        chromeMissing,
        chrome,
      )
      return { ready: missing.length === 0, missing }
    },
    async createChromeExtensionRun(input: ChromeExtensionRunInput) {
      const { chrome, chromeMissing } = await resolveChrome(
        CHROME_START_ATTEMPTS,
      )
      const gaps = chromeExtensionPrerequisiteGaps({
        platform: process.platform,
        chromeMissing,
        chromeVersion: chrome?.version,
      })
      // An unsupported system or a missing Chrome stays PREREQUISITE_MISSING; a found but too old Chrome has its own code and sentence.
      if (chrome === undefined || process.platform === 'win32')
        throw new StudyError(
          'PREREQUISITE_MISSING',
          gaps.join('; ') || 'Chrome is not installed.',
        )
      assertSupportedChromeVersion(chrome.version)
      if (requireWorkspace() !== workspace)
        throw new StudyError(
          'STALE_INSTANCE',
          'Workspace identity changed before the extension run.',
        )
      // Load the VS Code-backed run only after a caller selects this profile; environment unit tests run in plain Node.
      const [
        { createOwnedChromeExtensionRun },
        { createProductChromeExtensionRunDependencies },
      ] = await Promise.all([
        import('./ownedChromeExtensionRun.js'),
        import('./chromeExtensionRunDependencies.js'),
      ])
      const createExtensionViewport =
        presentation?.createChromeExtensionViewport
      return createOwnedChromeExtensionRun({
        ...input,
        workspace,
        chromeVersion: chrome.version,
        createViewport:
          createExtensionViewport &&
          ((runId, signal, observer) =>
            createExtensionViewport(
              runId,
              signal,
              observer,
              input.onWindowAwaited,
            )),
        dependencies: createProductChromeExtensionRunDependencies({
          workspace,
          chromeExecutable: chrome.binary,
          server: {
            ...createNodeServerRunUtilities(orphanStore),
            resolveNode: async () =>
              resolveExternalNode(
                await requireNodeRunPrerequisites("the extension's server"),
              ),
          },
          // The build's Node is the one node-test and node-server runs use; none found reads as a refusal by name (`node-version`), never a crash, and one that is slow to answer as what it is.
          resolveBuildNode: () =>
            resolveExternalNode(
              vscode.workspace
                .getConfiguration('codebook')
                .get<string>('nodeExecutable', 'node'),
            ).catch((error: unknown) => {
              if (error instanceof StudyError) throw error
              return undefined
            }),
          profileRoot: managedProfileRoot(process.platform, {
            environment: process.env,
            homeDirectory: homedir,
          }),
        }),
      })
    },
    confirmStateChangingRequest: askToSendStateChangingRequest,
    askLearnerSecret,
    confirmSavedSessionOperations,
    savedSessionConfirmationEnabled(): boolean {
      // Only the learner's user setting counts: a workspace or folder value (a file the chat's repository can carry) is ignored.
      return (
        vscode.workspace
          .getConfiguration('codebook')
          .inspect<boolean>(CONFIRM_SAVED_SESSION_OPERATIONS_SETTING)
          ?.globalValue !== false
      )
    },
    async noticeOperationsConfirmation(notice) {
      const { severity, message, actions } =
        describeOperationsConfirmationNotice(notice)
      const choice = await showPlainNotice(
        vscode.window,
        severity,
        message,
        ...actions,
      )
      return choice === REVIEW_AGAIN_LABEL ? 'review-again' : undefined
    },
    async savedSessionSetupInputs() {
      // A live run of this window holds the development port and may hold the saved session: setup waits for it.
      for (const run of runs.values())
        if (run instanceof ConfiguredBrowserRun && !run.view().cleaned)
          return {
            ready: false,
            missing: [
              `A Codebook run is using ${basename(workspace)}; stop it before setup.`,
            ],
          }
      const prerequisites = await resolvePrerequisites(CHROME_START_ATTEMPTS)
      if (
        !prerequisites.ready ||
        !prerequisites.nodeExecutable ||
        !prerequisites.chrome
      )
        return { ready: false, missing: prerequisites.missing }
      return {
        ready: true,
        node: prerequisites.nodeExecutable,
        chrome: prerequisites.chrome,
        adapters: await readLaravelReadiness(
          workspace,
          await readRepositoryAdapterReadiness(
            workspace,
            prerequisites.nodeExecutable,
            new AbortController().signal,
          ),
          await checkPhp(RUST_TOOLCHAIN_STATUS_WAIT_MS),
        ),
      }
    },
    async startSavedSessionServer(adapter, signInPath, signal, reverseProxy) {
      const node = await requireNodeRunPrerequisites('the saved session setup')
      // A setup at a declared origin starts the throwaway browser check with the same Chrome the setup browser uses.
      const { chrome, chromeMissing } = reverseProxy
        ? await resolveChrome(CHROME_START_ATTEMPTS)
        : { chrome: undefined, chromeMissing: [] }
      // The lookup's own sentence says whether no binary was found or its --version failed.
      if (reverseProxy && !chrome)
        throw new StudyError(
          'PREREQUISITE_MISSING',
          chromeMissing.join('; ') || missingChromeText(process.platform),
        )
      return startSavedSessionServer(developmentServerAdapterOf(adapter), {
        workspace,
        node,
        signInPath,
        signal,
        ...(reverseProxy && chrome
          ? {
              reverseProxy: {
                declaration: reverseProxy,
                chromeBinary: chrome.binary,
              },
            }
          : {}),
      })
    },
    dispose(): void {
      tracker.dispose()
      termination.dispose()
      focus.dispose()
      lldbAdapterHost.dispose()
    },
  }
}
