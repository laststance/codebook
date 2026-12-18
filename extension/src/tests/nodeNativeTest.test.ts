import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import { StudyError } from '../errors'
import {
  nodeTestConfigSchema,
  type NodeTestConfiguration,
} from '../nodeTestConfigSchemas'
import { nodeTestHistoryHeaderSchema } from '../nodeTestHistorySchemas'
import {
  NODE_NATIVE_TEST_BOOTSTRAP,
  NODE_NATIVE_TEST_BOOTSTRAP_URL,
  NODE_NATIVE_TEST_CALLSITE_SYMBOL,
  NODE_NATIVE_TEST_OUTSIDE_TEST_STOP_TEXT,
  NODE_NATIVE_TEST_REPORTER_URL,
  NODE_NATIVE_TEST_REPORT_LIMIT_BYTES,
  NODE_NATIVE_TEST_UNREACHED_STOP_TEXT,
  NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE,
  NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION,
  NODE_TEST_NODE_NATIVE_FAILED_RECOVERY,
  nodeNativeTestGlobPathRefusalText,
  nodeNativeTestWindowExpression,
  severalNodeNativeTestsEnteredText,
  unconfirmedNodeNativeTestWindowText,
  type NodeNativeCallSite,
  type NodeNativeCallSiteRegistry,
  type NodeNativeTestWindow,
} from '../nodeTestNativeConstants'
import { nodeTestNativeHelp } from '../nodeTestNativeHelp'
import type * as OwnedNodeTestRunModule from '../ownedNodeTestRun'
import { BASELINE_TIER_OFF_PRELOAD } from '../runtimeSupport/baselineTierOffPath'
import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import {
  assertTestFileFitsAdapter,
  testFileAdapterMismatchText,
} from '../utils/assertTestFileFitsAdapter'
import { checkNodeTestFiles } from '../utils/checkNodeTestFiles'
import { escapeRegExp } from '../utils/escapeRegExp'
import { isProcessGone } from '../utils/isProcessGone'
import type * as LaunchNodeTestModule from '../utils/launchNodeTest'
import {
  launchNodeTest,
  type NodeTestOutputEvent,
} from '../utils/launchNodeTest'
import { nodeTestHistoryHeaderVersionOf } from '../utils/nodeTestHistoryHeaderVersion'
import { nodeTestPlanChangedText } from '../utils/nodeTestPlanChangedText'
import type * as PlanNodeNativeTestExecutionModule from '../utils/planNodeNativeTestExecution'
import {
  findNodeNativeTestWorkingFolder,
  planNodeNativeTestExecution,
  type NodeNativeTestExecutionPlan,
} from '../utils/planNodeNativeTestExecution'
import * as prepareNodeNativeTestLaunchModule from '../utils/prepareNodeNativeTestLaunch'
import {
  buildNodeNativeTestArgs,
  prepareNodeNativeTestLaunch,
  verifyNodeNativeTestFile,
  verifyNodeNativeTestWorkingFolder,
  type PreparedNodeNativeTestLaunch,
} from '../utils/prepareNodeNativeTestLaunch'
import {
  NODE_NATIVE_REPORT_REFUSAL,
  verifyNodeNativeTestResult,
} from '../utils/verifyNodeNativeTestResult'

import { bunTestHistoryHeader } from './utils/bunTestHistoryFixture'
import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { endProcessesAfter } from './utils/endProcessesAfter'
import { loadModule } from './utils/loadModule'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { removeTestFolder } from './utils/removeTestFolder'

/** Maximum timeout for real Node 24 subprocess + CDP cases. */
const NODE_CASE_TIMEOUT_MS = 45_000
/** Wait timeout for individual inspector/pause/exit transitions. */
const NODE_STEP_TIMEOUT_MS = 15_000
const WORKSPACE_KEY = sha256('node-native-test-workspace')
const OWNED_BREAKPOINT_ID = 11

/**
 * Creates a disposable canonical repository root removed after the test completes.
 *
 * @param context - Test context owning cleanup.
 * @param prefix - Temp folder prefix.
 * @returns Canonical real path of the new repository root.
 * @example const root = await createTempRepo(context)
 */
async function createTempRepo(
  context: TestContext,
  prefix = 'codebook-node-native-',
): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  context.after(() => removeTestFolder(root))
  return root
}

/**
 * Writes a file inside a repository root, creating parent directories.
 *
 * @param root - Repository root.
 * @param relativePath - Relative path inside `root`.
 * @param text - File contents.
 * @returns Absolute path written.
 * @example await writeRepoFile(root, 'scripts/rate.test.mts', testCode)
 */
async function writeRepoFile(
  root: string,
  relativePath: string,
  text: string,
): Promise<string> {
  const fullPath = join(root, relativePath)
  await mkdir(dirname(fullPath), { recursive: true })
  await writeFile(fullPath, text)
  return fullPath
}

/**
 * Builds a valid `adapter: "node-native"` configuration object for a repository fixture.
 *
 * @param options - Paths, contents, stop position, and title path.
 * @returns Parsed {@link NodeTestConfiguration}.
 * @example buildNodeNativeConfig({ testFile: 'scripts/a.test.mjs', testText, sourceFile: 'scripts/a.test.mjs', sourceText: testText, line: 1, testTitles: ['A', 'B'] })
 */
function buildNodeNativeConfig(options: {
  testFile: string
  testText: string
  sourceFile: string
  sourceText: string
  line: number
  column?: number
  testTitles: string[]
}): NodeTestConfiguration {
  return nodeTestConfigSchema.parse({
    version: 1,
    adapter: 'node-native',
    book: {
      bookId: 'node-native-study',
      revision: 1,
      nodeId: 'step-1',
      anchorIndex: 0,
    },
    testFile: options.testFile,
    testHash: createHash('sha256').update(options.testText).digest('hex'),
    testTitles: options.testTitles,
    source: {
      path: options.sourceFile,
      hash: createHash('sha256').update(options.sourceText).digest('hex'),
      line: options.line,
      column: options.column ?? 1,
    },
    inspections: [{ path: 'value', mode: 'value', required: true }],
  })
}

/**
 * Prepares and launches a real Node 24 `node --test` process via Codebook's production planner, sealer, and launcher, registering cleanup hooks automatically.
 *
 * @param context - Test context owning process and folder cleanup.
 * @param options - Fixture root, files, title path, optional custom report path.
 * @returns Sealed launch, owned running process handle, and recorded journal events.
 * @example const { launch, owned } = await launchRealNodeNativeTest(context, { ... })
 */
async function launchRealNodeNativeTest(
  context: TestContext,
  options: {
    root: string
    testFile: string
    testText: string
    testTitles: string[]
    sourceFile?: string
    sourceText?: string
    line?: number
    reportFile?: string
  },
) {
  const sourceFile = options.sourceFile ?? options.testFile
  const sourceText = options.sourceText ?? options.testText
  const configuration = buildNodeNativeConfig({
    testFile: options.testFile,
    testText: options.testText,
    sourceFile,
    sourceText,
    line: options.line ?? 1,
    testTitles: options.testTitles,
  })
  const canonicalTestFile = await realpath(join(options.root, options.testFile))
  const plan = await planNodeNativeTestExecution({
    root: options.root,
    testFile: canonicalTestFile,
  })
  const prepared = await prepareNodeNativeTestLaunch(
    options.root,
    configuration,
    plan,
  )
  context.after(() => removeTestFolder(prepared.report.directory))
  // Allow a test to verify spaces/punctuation in `--test-reporter-destination=`.
  const launch: PreparedNodeNativeTestLaunch = options.reportFile
    ? {
        ...prepared,
        report: {
          directory: dirname(options.reportFile),
          file: options.reportFile,
        },
        args: buildNodeNativeTestArgs(
          plan.testPath,
          prepared.testTitles,
          options.reportFile,
        ),
      }
    : prepared
  const journal: Array<{ type: string; detail: unknown }> = []
  let activeCdp: Cdp | undefined
  let waitingForDisconnect = false
  const owned = await launchNodeTest(
    {
      ...launch,
      onDebuggerDisconnectNotice: () => {
        waitingForDisconnect = true
        activeCdp?.close()
      },
    },
    process.execPath,
    (type, detail) => {
      journal.push({ type, detail })
    },
  )
  endProcessesAfter(
    context,
    () => (owned.processGroup === undefined ? [] : [owned.processGroup]),
    { group: true },
  )
  context.after(async () => {
    await owned.close().catch(() => undefined)
  })
  const bindCdpForDisconnect = (cdp: Cdp): void => {
    activeCdp = cdp
    if (waitingForDisconnect) cdp.close()
  }
  return { configuration, plan, launch, owned, journal, bindCdpForDisconnect }
}

/**
 * Resumes a `--inspect-brk` Node 24 test immediately via CDP so the test runs to completion without breakpoints, and waits for its exit result.
 *
 * @param context - Test context owning CDP cleanup.
 * @param owned - Running owned test handle.
 * @param bindCdpForDisconnect - Hooks CDP closure when Node prints `Waiting for the debugger to disconnect`.
 * @returns Process exit result (`exitCode`, `signal`, `output`).
 * @example const result = await runInspectBrkToCompletion(context, owned, bindCdpForDisconnect)
 */
async function runInspectBrkToCompletion(
  context: TestContext,
  owned: Awaited<ReturnType<typeof launchNodeTest>>,
  bindCdpForDisconnect: (cdp: Cdp) => void,
) {
  const signal = new AbortController().signal
  const endpoint = await owned.inspectorEndpoint(signal)
  const cdp = await Cdp.connect(endpoint, () => undefined)
  context.after(() => cdp.close())
  bindCdpForDisconnect(cdp)
  await cdp.request('Debugger.enable', {})
  await cdp.request('Runtime.enable', undefined)
  cdp.on('Debugger.paused', () => {
    cdp.request('Debugger.resume', {}).catch(() => undefined)
  })
  cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  return owned.result(signal)
}

/**
 * Drives a real Node 24 `--inspect-brk` test with a breakpoint on a 1-based line number, recording the synchronous `nodeNativeTestWindowExpression` and an optional local expression at every hit on that line.
 *
 * @param context - Test context owning CDP cleanup.
 * @param owned - Running owned test handle.
 * @param launch - Sealed `node-native` launch.
 * @param bindCdpForDisconnect - Hooks CDP closure when Node prints `Waiting for the debugger to disconnect`.
 * @param targetFile - Canonical file path containing the breakpoint line.
 * @param oneBasedLine - 1-based line number to pause on.
 * @param localExpression - Optional local variable expression evaluated on the paused call frame.
 * @returns Ordered observed pauses plus the process exit result.
 * @example const { observations, result } = await captureCdpWindowObservations(context, owned, launch, bindCdpForDisconnect, file, 6, 'tag')
 */
async function captureCdpWindowObservations(
  context: TestContext,
  owned: Awaited<ReturnType<typeof launchNodeTest>>,
  launch: PreparedNodeNativeTestLaunch,
  bindCdpForDisconnect: (cdp: Cdp) => void,
  targetFile: string,
  oneBasedLine: number,
  localExpression?: string,
) {
  const signal = new AbortController().signal
  const endpoint = await owned.inspectorEndpoint(signal)
  const cdp = await Cdp.connect(endpoint, () => undefined)
  context.after(() => cdp.close())
  bindCdpForDisconnect(cdp)
  const observations: Array<{
    window: NodeNativeTestWindow
    frameValue: unknown
  }> = []
  let pauseChain = Promise.resolve()
  const targetZeroBased = oneBasedLine - 1
  const targetUrl = pathToFileURL(targetFile).href
  const scriptUrls = new Map<string, string>()

  cdp.on('Debugger.scriptParsed', (params) => {
    scriptUrls.set(params.scriptId, params.url)
  })

  cdp.on('Debugger.paused', (params) => {
    pauseChain = pauseChain.then(async () => {
      const top = params.callFrames[0]
      const url = top ? (scriptUrls.get(top.location.scriptId) ?? top.url) : ''
      const atTarget =
        top !== undefined &&
        top.location.lineNumber === targetZeroBased &&
        (url === targetUrl || url === targetFile)
      if (atTarget && top) {
        const winReply = await cdp.request('Runtime.evaluate', {
          expression: nodeNativeTestWindowExpression(launch.windowToken),
          returnByValue: true,
        })
        const localReply =
          localExpression !== undefined
            ? await cdp.request('Debugger.evaluateOnCallFrame', {
                callFrameId: top.callFrameId,
                expression: localExpression,
                returnByValue: true,
              })
            : undefined
        observations.push({
          window: winReply.result.value as NodeNativeTestWindow,
          frameValue: localReply?.result.value,
        })
      }
      await cdp.request('Debugger.resume', {}).catch(() => undefined)
    })
  })

  await cdp.request('Debugger.enable', {})
  await cdp.request('Runtime.enable', undefined)
  // Match both exact encoded file:// URL (ESM, including spaces as %20) and exact raw fs path (CJS) in Node 24.
  await cdp.request('Debugger.setBreakpointByUrl', {
    urlRegex: `^(?:${escapeRegExp(targetFile)}|${escapeRegExp(targetUrl)})$`,
    lineNumber: targetZeroBased,
  })
  cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  const result = await owned.result(signal)
  await pauseChain
  return { observations, result }
}

/**
 * Builds a complete `node-native` history header input (without `version`) for schema tests.
 *
 * @returns Header object carrying `adapter: 'node-native'` and version 4.
 * @example nodeNativeHistoryHeader()
 */
function nodeNativeHistoryHeader() {
  const base = nodeTestHistoryHeader(WORKSPACE_KEY)
  return {
    ...base,
    version: NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION,
    configuration: {
      ...base.configuration,
      adapter: 'node-native' as const,
      testFile: 'scripts/rate.test.mts',
    },
  }
}

/**
 * Creates a mocked `OwnedNodeTestRun` configured for `adapter: "node-native"` where each breakpoint pause answers the synchronous CDP window expression from `windowAnswers` in order.
 *
 * @param context - Test context owning cleanup.
 * @param windowAnswers - Ordered answers returned to `Runtime.evaluate(nodeNativeTestWindowExpression(...))`.
 * @param verifyOutcome - Outcome returned by mocked `verifyNodeNativeTestResult`.
 * @returns The `OwnedNodeTestRun`, recorded journal events, and total DAP `continue` calls.
 * @example const { run, events } = await createMockedNodeNativeRun(context, [beforeEachWindow, testWindow])
 */
async function createMockedNodeNativeRun(
  context: TestContext,
  windowAnswers: unknown[],
  verifyOutcome: 'passed' | 'failed' = 'passed',
  options: {
    extraStackFrames?: DebugProtocol.StackFrame[]
    exitBeforeFirstStop?: boolean
    verifyError?: Error
    rejectLivenessProbe?: boolean
  } = {},
) {
  const directory = await createTempRepo(context, 'codebook-owned-native-')
  const reportDirectory = await createTempRepo(
    context,
    'codebook-owned-native-report-',
  )
  const libraryText =
    'export function compute(input: number): number {\n  const doubled = input * 2\n  return doubled\n}\n'
  const testText =
    "import { describe, it } from 'node:test'\nimport { compute } from '../src/compute.mts'\ndescribe('A', () => { it('B', () => { compute(2) }) })\n"
  const sourceFile = await writeRepoFile(
    directory,
    'src/compute.mts',
    libraryText,
  )
  const testFile = await writeRepoFile(
    directory,
    'scripts/compute.test.mts',
    testText,
  )
  await writeRepoFile(directory, 'package.json', '{"name":"demo"}\n')
  const stop = {
    path: 'src/compute.mts',
    hash: sha256(libraryText),
    line: 2,
    column: 3,
  }
  const testTitles = ['A', 'B']
  const windowToken = 'ab12'.repeat(8)
  const launch: PreparedNodeNativeTestLaunch = {
    runner: 'node-native',
    workspace: directory,
    workingFolder: directory,
    execution: { runner: 'node-native', workingFolder: '.' },
    testFile,
    testTitles,
    stops: [{ file: sourceFile, source: stop, inspections: [] }],
    args: buildNodeNativeTestArgs(
      './scripts/compute.test.mts',
      testTitles,
      join(reportDirectory, 'node-native-report.ndjson'),
    ),
    report: {
      directory: reportDirectory,
      file: join(reportDirectory, 'node-native-report.ndjson'),
    },
    windowToken,
  }
  const events: Array<{ type: string; detail: unknown }> = []
  let tracker: vscode.DebugAdapterTracker | undefined
  let trackerFactory: vscode.DebugAdapterTrackerFactory | undefined
  let onTerminate: ((session: vscode.DebugSession) => void) | undefined
  let pauseIndex = 0
  let continueCount = 0
  let cdpClosed = 0
  let capturedSnapshotStack:
    DebugProtocol.StackTraceResponse['body'] | undefined
  const requestedStackLevels: number[] = []
  const stopDebuggingCalls: string[] = []
  let disconnectNoticeCallback: (() => void) | undefined
  let exitCode: number | null = null

  const emitStop = (): void => {
    tracker?.onDidSendMessage?.({
      type: 'event',
      event: 'stopped',
      body: {
        threadId: 1,
        reason: 'breakpoint',
        hitBreakpointIds: [OWNED_BREAKPOINT_ID],
      },
    })
  }
  const emitEntryPause = (): void => {
    tracker?.onDidSendMessage?.({
      type: 'event',
      event: 'stopped',
      body: { threadId: 1, reason: 'entry' },
    })
  }
  const emitContinued = (): void => {
    tracker?.onDidSendMessage?.({
      type: 'event',
      event: 'continued',
      body: { threadId: 1 },
    })
  }

  const rootSession = {
    id: 'owned-native-root',
    type: 'pwa-node',
    name: '',
    parentSession: undefined,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    customRequest: (): Promise<never> => new Promise(() => {}),
  }
  const session = {
    id: 'owned-native-child',
    type: 'pwa-node',
    name: '',
    parentSession: rootSession,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    async customRequest(
      command: string,
      requested: { levels?: number } = {},
    ): Promise<unknown> {
      if (command === 'continue') {
        continueCount += 1
        if (options.exitBeforeFirstStop) {
          exitCode = 0
          queueMicrotask(() => {
            onTerminate?.(session as unknown as vscode.DebugSession)
            onTerminate?.(rootSession as unknown as vscode.DebugSession)
          })
          return {}
        }
        // First continue releases entry pause to first breakpoint; subsequent continues deliver next queued window pause or finish.
        if (pauseIndex < windowAnswers.length) queueMicrotask(emitStop)
        else exitCode = verifyOutcome === 'passed' ? 0 : 1
        return {}
      }
      if (command === 'stackTrace') {
        if (requested.levels !== undefined)
          requestedStackLevels.push(requested.levels)
        const stackFrames: DebugProtocol.StackFrame[] = [
          {
            id: 1,
            name: 'compute',
            line: stop.line,
            column: stop.column,
            source: { path: sourceFile },
          },
          ...(options.extraStackFrames ?? []),
        ]
        return {
          stackFrames: stackFrames.slice(0, requested.levels),
          totalFrames: stackFrames.length,
        }
      }
      if (command === 'scopes')
        return {
          scopes: [{ name: 'Local', variablesReference: 1, expensive: false }],
        }
      throw new Error(`Unexpected DAP request ${command}`)
    },
  }

  class SourceBreakpoint {
    readonly enabled = true
    constructor(
      readonly id: string,
      readonly location: {
        uri: { fsPath: string }
        range: { start: { line: number; character: number } }
      },
      readonly logMessage?: string,
    ) {}
  }
  class Breakpoint {
    readonly breakpoint = { id: 'owned-bp-native' }
    private boundAt?: { line: number; column: number }
    constructor(_file: string, line: number) {
      setTimeout(() => {
        this.boundAt = { line, column: stop.column }
      }, 0)
    }
    async registered() {
      return { status: 'pending', breakpointId: OWNED_BREAKPOINT_ID }
    }
    boundPlace() {
      return this.boundAt
    }
    verifiedPlace() {
      return this.boundAt
    }
    async assertBoundAsDeclared(): Promise<void> {}
    async retire(): Promise<void> {}
    remove(): void {}
    onRequest(): void {}
    onResponse(): void {}
    onEvent(): void {}
    refusedPlace() {
      return undefined
    }
  }
  class OutputTerminal {
    readonly terminal = { name: 'Codebook · Test output' }
    async ready(): Promise<void> {}
    write(): void {}
    reveal(): void {}
    dispose(): void {}
  }
  const editor = {
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    SourceBreakpoint,
    workspace: { getWorkspaceFolder: () => undefined, textDocuments: [] },
    debug: {
      breakpoints: [],
      registerDebugAdapterTrackerFactory(
        _type: string,
        factory: vscode.DebugAdapterTrackerFactory,
      ) {
        trackerFactory = factory
        return { dispose: () => undefined }
      },
      onDidTerminateDebugSession(
        listener: (session: vscode.DebugSession) => void,
      ) {
        onTerminate = listener
        return { dispose: () => undefined }
      },
      async startDebugging(
        _folder: unknown,
        configuration: vscode.DebugConfiguration,
      ) {
        for (const each of [rootSession, session])
          each.configuration = {
            ...each.configuration,
            name: configuration.name,
          }
        await trackerFactory?.createDebugAdapterTracker(
          rootSession as unknown as vscode.DebugSession,
        )
        tracker =
          (await trackerFactory?.createDebugAdapterTracker(
            session as unknown as vscode.DebugSession,
          )) ?? undefined
        queueMicrotask(emitEntryPause)
        return true
      },
      async stopDebugging(target?: vscode.DebugSession): Promise<void> {
        stopDebuggingCalls.push(target?.id ?? 'unknown')
      },
    },
  }

  const module = await loadModule<typeof OwnedNodeTestRunModule>(
    resolve(__dirname, '../ownedNodeTestRun.js'),
    {
      vscode: editor,
      './ownedRepositoryBreakpoint': {
        OwnedRepositoryBreakpoint: Breakpoint,
        OwnedBreakpointMovedError: class extends Error {},
      },
      './nodeTestOutputTerminal': { NodeTestOutputTerminal: OutputTerminal },
      './utils/prepareNodeNativeTestLaunch': {
        ...prepareNodeNativeTestLaunchModule,
        prepareNodeNativeTestLaunch: async () => launch,
      },
      './utils/launchNodeTest': {
        launchNodeTest: async (request: {
          onDebuggerDisconnectNotice?: () => void
        }) => {
          disconnectNoticeCallback = request.onDebuggerDisconnectNotice
          return {
            processGroup: 7272,
            inspectorEndpoint: async () => 'ws://127.0.0.1:52199/native',
            elapsedMs: () => 12,
            output: () => 'ok 1 - B\n',
            async result() {
              return {
                exitCode: exitCode ?? 0,
                signal: null,
                output: 'ok 1 - B\n',
              }
            },
            async waitForExit() {
              return exitCode === null ? undefined : { exitCode, signal: null }
            },
            async close(): Promise<void> {},
          }
        },
      },
      './utils/bindOwnedNodeTestDebugSession': {
        bindOwnedNodeTestDebugSession: async (
          value: vscode.DebugSession,
          _runId: string,
          workingDirectory: string,
        ) => ({
          session: value,
          identity: {
            pid: 7272,
            processGroup: 7272,
            workspace: workingDirectory,
          },
          cdp: {
            close(): void {
              cdpClosed += 1
            },
            request: async (
              _method: string,
              parameters: { expression: string },
            ) => {
              if (
                parameters.expression.includes(
                  '__codebookNodeNativeTestWindow_',
                )
              ) {
                const answer = windowAnswers[pauseIndex]
                pauseIndex += 1
                return { result: { type: 'object', value: answer } }
              }
              if (options.rejectLivenessProbe && parameters.expression === '1')
                throw new Error('Cannot find context with specified id')
              return { result: { type: 'undefined' } }
            },
          },
        }),
      },
      './utils/inspectNodeTestVariables': {
        inspectNodeTestVariables: async () => ({
          variables: [],
          facts: [],
          unavailable: [],
        }),
      },
      './utils/captureReplayDebugSnapshot': {
        captureReplayDebugSnapshot: async (input: {
          stack: DebugProtocol.StackTraceResponse['body']
        }) => {
          capturedSnapshotStack = input.stack
          return {
            version: 1,
            frames: [],
            variables: [],
            limitations: [],
          }
        },
      },
      './utils/verifyNodeNativeTestResult': {
        verifyNodeNativeTestResult: async () => {
          if (options.verifyError) throw options.verifyError
          return verifyOutcome
        },
      },
    },
  )

  const configuration = buildNodeNativeConfig({
    testFile: 'scripts/compute.test.mts',
    testText,
    sourceFile: 'src/compute.mts',
    sourceText: libraryText,
    line: 2,
    column: 3,
    testTitles,
  })
  const plan: NodeNativeTestExecutionPlan = {
    runner: 'node-native',
    workingFolder: directory,
    testPath: './scripts/compute.test.mts',
    testFile,
    summary: { runner: 'node-native', workingFolder: '.' },
  }
  const run = new module.OwnedNodeTestRun(
    directory,
    configuration,
    process.execPath,
    (type, detail) => {
      events.push({
        type,
        detail:
          detail === undefined ? undefined : JSON.parse(JSON.stringify(detail)),
      })
    },
    [{ path: stop.path, hash: stop.hash, text: libraryText, lineCount: 4 }],
    plan,
  )
  return {
    run,
    events,
    getContinueCount: () => continueCount,
    getCdpClosed: () => cdpClosed,
    getStopDebuggingCalls: () => [...stopDebuggingCalls],
    getCapturedSnapshotStack: () => capturedSnapshotStack,
    getRequestedStackLevels: () => [...requestedStackLevels],
    emitContinued,
    fireDisconnectNotice: () => disconnectNoticeCallback?.(),
  }
}

test('schema accepts node-native on non-JSX JS/TS test files and rejects JSX/TSX, relaxed names, and Vitest-only options', () => {
  // Arrange
  const browser = createConfiguredStudy().configuration
  const base = {
    version: 1,
    adapter: 'node-native',
    book: browser.book,
    testHash: 'a'.repeat(64),
    testTitles: ['suite', 'works'],
    source: browser.source,
    inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
  }

  // Act / Assert
  for (const accepted of [
    'scripts/rate.test.js',
    'scripts/rate.test.mjs',
    'scripts/rate.test.cjs',
    'scripts/rate.test.ts',
    'scripts/rate.test.mts',
    'scripts/rate.test.cts',
    'scripts/rate.spec.mjs',
    'scripts/rate.spec.mts',
  ]) {
    assert.equal(
      nodeTestConfigSchema.safeParse({ ...base, testFile: accepted }).success,
      true,
      accepted,
    )
  }
  for (const rejected of [
    'scripts/rate.test.jsx',
    'scripts/rate.test.tsx',
    'scripts/rate.spec.tsx',
    'scripts/test.ts',
    'scripts/test-ssr.ts',
    'scripts/plain.mts',
  ]) {
    assert.equal(
      nodeTestConfigSchema.safeParse({ ...base, testFile: rejected }).success,
      false,
      rejected,
    )
  }
})

test('history header version 4 belongs strictly to node-native while keeping v1 through v3 backward-compatible', () => {
  // Arrange
  const vitestHeader = nodeTestHistoryHeader(WORKSPACE_KEY)
  const bunHeader = bunTestHistoryHeader(WORKSPACE_KEY)
  const nativeHeader = nodeNativeHistoryHeader()

  // Act / Assert
  assert.equal(nodeTestHistoryHeaderVersionOf({ adapter: 'vitest-node' }), 2)
  assert.equal(nodeTestHistoryHeaderVersionOf({ adapter: 'bun-test' }), 3)
  assert.equal(nodeTestHistoryHeaderVersionOf({ adapter: 'node-native' }), 4)
  assert.equal(
    nodeTestHistoryHeaderSchema.safeParse({ ...nativeHeader, version: 4 })
      .success,
    true,
  )
  for (const wrongVersion of [1, 2, 3, 5]) {
    assert.equal(
      nodeTestHistoryHeaderSchema.safeParse({
        ...nativeHeader,
        version: wrongVersion,
      }).success,
      false,
      `node-native must reject header version ${wrongVersion}`,
    )
  }
  assert.equal(
    nodeTestHistoryHeaderSchema.safeParse({ ...vitestHeader, version: 1 })
      .success,
    true,
  )
  assert.equal(
    nodeTestHistoryHeaderSchema.safeParse({ ...vitestHeader, version: 2 })
      .success,
    true,
  )
  assert.equal(
    nodeTestHistoryHeaderSchema.safeParse({ ...vitestHeader, version: 4 })
      .success,
    false,
  )
  assert.equal(
    nodeTestHistoryHeaderSchema.safeParse({ ...bunHeader, version: 3 }).success,
    true,
  )
  assert.equal(
    nodeTestHistoryHeaderSchema.safeParse({ ...bunHeader, version: 4 }).success,
    false,
  )
})

test('assertTestFileFitsAdapter allows node:test, refuses unconditional bun:test or vitest loads, and preserves type-only and conditional distinctions', async (context) => {
  // Arrange
  const root = await createTempRepo(context)
  const sourceText = 'export const ok = true\n'
  await writeRepoFile(root, 'src/ok.ts', sourceText)

  // Act / Assert — valid node:test (ESM & CJS)
  assert.doesNotThrow(() =>
    assertTestFileFitsAdapter(
      { adapter: 'node-native', testFile: 'scripts/a.test.mts' },
      "import { describe, it } from 'node:test'\ndescribe('A', () => it('B', () => {}))\n",
    ),
  )
  assert.doesNotThrow(() =>
    assertTestFileFitsAdapter(
      { adapter: 'node-native', testFile: 'scripts/a.test.cjs' },
      "const { test } = require('node:test')\ntest('A', () => {})\n",
    ),
  )

  // Act / Assert — refuses unconditional bun:test & vitest (static import, require, dynamic import)
  for (const [text, expectedRunner] of [
    ["import { test } from 'bun:test'\n", 'bun:test'],
    ["const { test } = require('bun:test')\n", 'bun:test'],
    ["await import('bun:test')\n", 'bun:test'],
    ["import { describe, it } from 'vitest'\n", 'vitest'],
    ["const { it } = require('vitest')\n", 'vitest'],
    ["await import('vitest')\n", 'vitest'],
  ] as const) {
    assert.throws(
      () =>
        assertTestFileFitsAdapter(
          { adapter: 'node-native', testFile: 'scripts/a.test.mts' },
          text,
        ),
      (error: unknown) =>
        error instanceof StudyError &&
        error.code === 'INVALID_CONFIGURATION' &&
        error.message ===
          testFileAdapterMismatchText(
            'node-native',
            'scripts/a.test.mts',
            expectedRunner,
          ),
      text,
    )
  }

  // Act / Assert — preserves type-only imports and conditional runtime loads beside node:test
  assert.doesNotThrow(() =>
    assertTestFileFitsAdapter(
      { adapter: 'node-native', testFile: 'scripts/types.test.mts' },
      [
        "import { test } from 'node:test'",
        "import type { Mock } from 'vitest'",
        "type BunMod = typeof import('bun:test')",
        'import type V = require("vitest")',
        'const refs: Array<Mock | BunMod | V.Mock | undefined> = []',
        "test('works', () => console.log(refs.length))",
      ].join('\n'),
    ),
  )
  assert.doesNotThrow(() =>
    assertTestFileFitsAdapter(
      { adapter: 'node-native', testFile: 'scripts/dual.test.cjs' },
      [
        "const runner = typeof Bun !== 'undefined' ? require('bun:test') : require('node:test')",
        "runner.test('works', () => {})",
      ].join('\n'),
    ),
  )

  // Act / Assert — refuses JSX/TSX and bare test.ts even when bypassing schema
  assert.throws(
    () =>
      assertTestFileFitsAdapter(
        { adapter: 'node-native', testFile: 'scripts/a.test.tsx' },
        "import { test } from 'node:test'\n",
      ),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'INVALID_CONFIGURATION',
  )
  const testText = "import { test } from 'node:test'\ntest('ok', () => {})\n"
  await writeRepoFile(root, 'scripts/ok.test.mts', testText)
  const checked = await checkNodeTestFiles(
    root,
    buildNodeNativeConfig({
      testFile: 'scripts/ok.test.mts',
      testText,
      sourceFile: 'src/ok.ts',
      sourceText,
      line: 1,
      testTitles: ['ok'],
    }),
  )
  assert.equal(checked.testFile, join(root, 'scripts/ok.test.mts'))
})

test('nodeTestNativeHelp quotes exact runtime refusal sentences', () => {
  // Arrange / Act
  const help = nodeTestNativeHelp()

  // Assert
  assert.equal(
    help.refusals[0]?.message,
    testFileAdapterMismatchText('node-native', '<testFile>', 'bun:test'),
  )
  assert.equal(
    help.refusals[1]?.message,
    testFileAdapterMismatchText('node-native', '<testFile>', 'vitest'),
  )
  assert.equal(
    help.refusals[2]?.message,
    nodeTestPlanChangedText('<testFile>', '<what changed>'),
  )
  assert.equal(
    help.refusals[3]?.message,
    nodeNativeTestGlobPathRefusalText('./<testPath>'),
  )
  assert.ok(help.command.includes('./<testPath>'))
  const resultsJoined = help.results.join('\n')
  assert.ok(resultsJoined.includes(NODE_NATIVE_REPORT_REFUSAL.noReport))
  assert.ok(resultsJoined.includes(NODE_NATIVE_REPORT_REFUSAL.incomplete))
  assert.ok(
    resultsJoined.includes(NODE_NATIVE_REPORT_REFUSAL.noMatch('<testFile>')),
  )
  assert.ok(
    resultsJoined.includes(
      NODE_NATIVE_REPORT_REFUSAL.tooLarge(NODE_NATIVE_TEST_REPORT_LIMIT_BYTES),
    ),
  )
  assert.ok(resultsJoined.includes(NODE_NATIVE_TEST_OUTSIDE_TEST_STOP_TEXT))
  assert.ok(resultsJoined.includes(NODE_NATIVE_TEST_UNREACHED_STOP_TEXT))
  assert.ok(
    resultsJoined.includes(
      severalNodeNativeTestsEnteredText('<N>', '<testFile>', '<K>'),
    ),
  )
  assert.ok(
    resultsJoined.includes(
      unconfirmedNodeNativeTestWindowText('<testFile>', '<K>'),
    ),
  )
})

test('planNodeNativeTestExecution and prepareNodeNativeTestLaunch freeze nearest package.json, private 0700 report, space-joined pattern, and TOCTOU checks', async (context) => {
  // Arrange
  const root = await createTempRepo(context)
  const testText =
    "import { describe, it } from 'node:test'\ndescribe('suite (a)', () => { it('leaf [b].', () => {}) })\n"
  await writeRepoFile(root, 'packages/pkg/package.json', '{"name":"pkg"}\n')
  const testPath = await writeRepoFile(
    root,
    'packages/pkg/scripts/rate.test.mts',
    testText,
  )
  const configuration = buildNodeNativeConfig({
    testFile: 'packages/pkg/scripts/rate.test.mts',
    testText,
    sourceFile: 'packages/pkg/scripts/rate.test.mts',
    sourceText: testText,
    line: 2,
    testTitles: ['suite (a)', 'leaf [b].'],
  })

  // Act
  const plan = await planNodeNativeTestExecution({ root, testFile: testPath })
  const launch = await prepareNodeNativeTestLaunch(root, configuration, plan)
  context.after(() => removeTestFolder(launch.report.directory))

  // Assert
  assert.equal(plan.workingFolder, join(root, 'packages/pkg'))
  assert.equal(plan.testPath, './scripts/rate.test.mts')
  assert.deepEqual(plan.summary, {
    runner: 'node-native',
    workingFolder: 'packages/pkg',
  })
  assert.equal((await stat(launch.report.directory)).mode & 0o777, 0o700)
  assert.match(launch.windowToken, /^[0-9a-f]{32}$/)
  assert.deepEqual(launch.args, [
    '--inspect-brk=127.0.0.1:0',
    '--require',
    BASELINE_TIER_OFF_PRELOAD,
    '--import',
    NODE_NATIVE_TEST_BOOTSTRAP_URL,
    '--test',
    '--test-isolation=none',
    '--test-name-pattern=^suite \\(a\\) leaf \\[b\\]\\.$',
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    `--test-reporter=${NODE_NATIVE_TEST_REPORTER_URL}`,
    `--test-reporter-destination=${launch.report.file}`,
    './scripts/rate.test.mts',
  ])

  // Act / Assert — TOCTOU detection on nearest package.json and testFile bytes
  await writeRepoFile(
    root,
    'packages/pkg/scripts/package.json',
    '{"name":"inner"}\n',
  )
  await assert.rejects(
    verifyNodeNativeTestWorkingFolder(launch),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      /nearest package\.json/.test(error.message),
  )
  await writeRepoFile(
    root,
    'packages/pkg/scripts/rate.test.mts',
    `${testText}// mutated\n`,
  )
  await assert.rejects(
    verifyNodeNativeTestFile(launch, configuration),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      /SHA-256/.test(error.message),
  )
})

test(
  'real Node 24 ESM .mts async beforeEach/it/afterEach reports exact synchronous ALS window phases, V8 CallSite lines, and deleted/masked env token',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const testLines = [
      "import { afterEach, beforeEach, describe, it } from 'node:test'",
      "import assert from 'node:assert/strict'",
      "import { setTimeout as delay } from 'node:timers/promises'",
      'function touch(tag: string): string {',
      '  const value = tag',
      '  return value',
      '}',
      "touch('module-init')",
      "describe('A', () => {",
      '  beforeEach(async () => {',
      '    await delay(10)',
      "    touch('beforeEach-async')",
      '  })',
      '  afterEach(async () => {',
      '    await delay(10)',
      "    touch('afterEach-async')",
      '  })',
      "  it('B', async () => {",
      '    await delay(10)',
      "    touch('target-body-async')",
      `    assert.equal(process.env[${JSON.stringify(NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE)}], undefined)`,
      '    assert.equal(process.execArgv.some((arg) => arg.includes("nodeNativeTestBootstrap") || arg.includes("baselineTierOff")), false)',
      `    console.log('leak-check:' + ${JSON.stringify(NODE_NATIVE_TEST_BOOTSTRAP)})`,
      '  })',
      "  it('sibling', () => { throw new Error('sibling must not run') })",
      '})',
      "describe('Other', () => {",
      "  it('B', () => { throw new Error('other suite must not run') })",
      '})',
      '',
    ]
    const testText = testLines.join('\n')
    const testPath = await writeRepoFile(
      root,
      'scripts/async.test.mts',
      testText,
    )
    const { launch, owned, journal, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/async.test.mts',
        testText,
        testTitles: ['A', 'B'],
        line: 5,
      })

    // Act — breakpoint on `const value = tag` (1-based line 5)
    const { observations, result } = await captureCdpWindowObservations(
      context,
      owned,
      launch,
      bindCdpForDisconnect,
      testPath,
      5,
      'tag',
    )
    const verdict = await verifyNodeNativeTestResult({
      reportFile: launch.report.file,
      testFile: launch.testFile,
      citedFile: 'scripts/async.test.mts',
      testTitles: ['A', 'B'],
    })
    const ndjsonLines = (await readFile(launch.report.file, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)

    // Assert — exit, verdict, and exact 4 pause phases across awaits
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(verdict, 'passed')
    assert.deepEqual(
      observations.map((entry) => ({
        frameValue: entry.frameValue,
        phase: entry.window.phase,
        titlePath: entry.window.titlePath,
        untracked: entry.window.untracked,
      })),
      [
        {
          frameValue: 'module-init',
          phase: 'outside',
          titlePath: null,
          untracked: false,
        },
        {
          frameValue: 'beforeEach-async',
          phase: 'beforeEach',
          titlePath: ['A'],
          untracked: false,
        },
        {
          frameValue: 'target-body-async',
          phase: 'test',
          titlePath: ['A', 'B'],
          untracked: false,
        },
        {
          frameValue: 'afterEach-async',
          phase: 'afterEach',
          titlePath: ['A'],
          untracked: false,
        },
      ],
    )
    assert.ok(observations[2]!.window.registrationsCount >= 2)
    assert.equal(observations[2]!.window.testsEntered, 1)

    // Assert — V8 CallSite recovered exact user file & 1-based lines (not bootstrap path)
    const leafPass = ndjsonLines.find(
      (record) => record.type === 'test:pass' && record.isSuite === false,
    )
    const suitePass = ndjsonLines.find(
      (record) => record.type === 'test:pass' && record.isSuite === true,
    )
    assert.equal(leafPass?.file, testPath)
    assert.equal(leafPass?.line, 18)
    assert.deepEqual(leafPass?.titlePath, ['A', 'B'])
    assert.equal(suitePass?.file, testPath)
    assert.equal(suitePass?.line, 9)
    assert.deepEqual(suitePass?.titlePath, ['A'])

    // Assert — token never appears in journal and bootstrap path is masked in output
    const journalText = JSON.stringify(journal)
    assert.equal(journalText.includes(launch.windowToken), false)
    assert.equal(result.output.includes(NODE_NATIVE_TEST_BOOTSTRAP), false)
    assert.equal(result.output.includes(launch.windowToken), false)
    assert.match(result.output, /leak-check:\[masked\]/)
  },
)

test(
  'real Node 24 CJS .cjs async beforeEach/it/afterEach intercepts require("node:test") with exact ALS window phases and V8 CallSite lines',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const testLines = [
      "const { afterEach, beforeEach, describe, it } = require('node:test')",
      "const { setTimeout: delay } = require('node:timers/promises')",
      'function touch(tag) {',
      '  const value = tag',
      '  return value',
      '}',
      "describe('CJS Suite', () => {",
      '  beforeEach(async () => {',
      '    await delay(10)',
      "    touch('cjs-beforeEach')",
      '  })',
      '  afterEach(async () => {',
      '    await delay(10)',
      "    touch('cjs-afterEach')",
      '  })',
      "  it('runs cjs body', async () => {",
      '    await delay(10)',
      "    touch('cjs-body')",
      '  })',
      '})',
      '',
    ]
    const testText = testLines.join('\n')
    const testPath = await writeRepoFile(
      root,
      'scripts/sample.test.cjs',
      testText,
    )
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/sample.test.cjs',
        testText,
        testTitles: ['CJS Suite', 'runs cjs body'],
        line: 4,
      })

    // Act
    const { observations, result } = await captureCdpWindowObservations(
      context,
      owned,
      launch,
      bindCdpForDisconnect,
      testPath,
      4,
      'tag',
    )
    const verdict = await verifyNodeNativeTestResult({
      reportFile: launch.report.file,
      testFile: launch.testFile,
      citedFile: 'scripts/sample.test.cjs',
      testTitles: ['CJS Suite', 'runs cjs body'],
    })
    const ndjsonLines = (await readFile(launch.report.file, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)

    // Assert
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(verdict, 'passed')
    assert.deepEqual(
      observations.map((entry) => ({
        frameValue: entry.frameValue,
        phase: entry.window.phase,
        titlePath: entry.window.titlePath,
        untracked: entry.window.untracked,
      })),
      [
        {
          frameValue: 'cjs-beforeEach',
          phase: 'beforeEach',
          titlePath: ['CJS Suite'],
          untracked: false,
        },
        {
          frameValue: 'cjs-body',
          phase: 'test',
          titlePath: ['CJS Suite', 'runs cjs body'],
          untracked: false,
        },
        {
          frameValue: 'cjs-afterEach',
          phase: 'afterEach',
          titlePath: ['CJS Suite'],
          untracked: false,
        },
      ],
    )
    const leafPass = ndjsonLines.find(
      (record) => record.type === 'test:pass' && record.isSuite === false,
    )
    assert.equal(leafPass?.file, testPath)
    assert.equal(leafPass?.line, 16)
  },
)

test(
  'real Node 24 test bypassing import/require via process.getBuiltinModule("node:test") reports untracked window with registrationsCount 0',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const testLines = [
      "const builtinTest = process.getBuiltinModule('node:test')",
      'function touch(label) {',
      '  const value = label',
      '  return value',
      '}',
      "builtinTest.it('bypassed', () => {",
      "  touch('inside-bypass')",
      '})',
      '',
    ]
    const testText = testLines.join('\n')
    const testPath = await writeRepoFile(
      root,
      'scripts/bypass.test.mjs',
      testText,
    )
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/bypass.test.mjs',
        testText,
        testTitles: ['bypassed'],
        line: 3,
      })

    // Act
    const { observations, result } = await captureCdpWindowObservations(
      context,
      owned,
      launch,
      bindCdpForDisconnect,
      testPath,
      3,
      'label',
    )

    // Assert
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(observations.length, 1)
    assert.equal(observations[0]?.frameValue, 'inside-bypass')
    assert.equal(observations[0]?.window.registrationsCount, 0)
    assert.equal(observations[0]?.window.untracked, true)
  },
)

test(
  'real Node 24 collision between describe("A") > it("B") and top-level it("A B") is rejected with both titlePaths named',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const testText = [
      "import { describe, it } from 'node:test'",
      "describe('A', () => { it('B', () => {}) })",
      "it('A B', () => {})",
      '',
    ].join('\n')
    await writeRepoFile(root, 'scripts/collide.test.mjs', testText)
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/collide.test.mjs',
        testText,
        testTitles: ['A', 'B'],
      })

    // Act
    const result = await runInspectBrkToCompletion(
      context,
      owned,
      bindCdpForDisconnect,
    )

    // Assert
    assert.equal(result.exitCode, 0, result.output)
    await assert.rejects(
      verifyNodeNativeTestResult({
        reportFile: launch.report.file,
        testFile: launch.testFile,
        citedFile: 'scripts/collide.test.mjs',
        testTitles: ['A', 'B'],
      }),
      (error: Error) =>
        error.message.includes('matched 2 tests in scripts/collide.test.mjs') &&
        error.message.includes('["A","B"]') &&
        error.message.includes('["A B"]'),
    )
  },
)

test(
  'real Node 24 imperative t.test() subtest returns 0 matches under ^A B$ and rejects with actionable guidance',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const testText = [
      "import { test } from 'node:test'",
      "test('A', async (t) => { await t.test('B', () => {}) })",
      '',
    ].join('\n')
    await writeRepoFile(root, 'scripts/imperative.test.mjs', testText)
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/imperative.test.mjs',
        testText,
        testTitles: ['A', 'B'],
      })

    // Act
    const result = await runInspectBrkToCompletion(
      context,
      owned,
      bindCdpForDisconnect,
    )

    // Assert
    assert.equal(result.exitCode, 0, result.output)
    await assert.rejects(
      verifyNodeNativeTestResult({
        reportFile: launch.report.file,
        testFile: launch.testFile,
        citedFile: 'scripts/imperative.test.mjs',
        testTitles: ['A', 'B'],
      }),
      {
        message: NODE_NATIVE_REPORT_REFUSAL.noMatch(
          'scripts/imperative.test.mjs',
        ),
      },
    )
  },
)

test(
  'real Node 24 dual reporters handle spaces and punctuation in private report path and isolate stdout NDJSON spoofing',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const privateBase = await createTempRepo(context, 'codebook-spaced-')
    const spacedDir = join(privateBase, 'report dir (v1.55) [probe]')
    await mkdir(spacedDir, { recursive: true })
    const spacedReport = join(spacedDir, 'mjs report.ndjson')
    const spoofedComplete = JSON.stringify({
      type: 'test:complete',
      success: true,
      counts: {
        tests: 1,
        failed: 0,
        passed: 1,
        cancelled: 0,
        skipped: 0,
        todo: 0,
        topLevel: 1,
        suites: 0,
      },
    })
    const testText = [
      "import { it } from 'node:test'",
      "import assert from 'node:assert/strict'",
      "it('spoofs stdout then fails', () => {",
      `  console.log(${JSON.stringify(JSON.stringify({ type: 'test:pass', name: 'SPOOFED', nesting: 0, titlePath: ['spoofs stdout then fails'], isSuite: false, hasChildren: false, file: '/fake', line: 1, column: 1 }))})`,
      `  console.log(${JSON.stringify(spoofedComplete)})`,
      '  assert.equal(1, 2)',
      '})',
      '',
    ].join('\n')
    await writeRepoFile(root, 'scripts/spoof.test.mjs', testText)
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/spoof.test.mjs',
        testText,
        testTitles: ['spoofs stdout then fails'],
        reportFile: spacedReport,
      })

    // Act
    const result = await runInspectBrkToCompletion(
      context,
      owned,
      bindCdpForDisconnect,
    )
    const verdict = await verifyNodeNativeTestResult({
      reportFile: spacedReport,
      testFile: launch.testFile,
      citedFile: 'scripts/spoof.test.mjs',
      testTitles: ['spoofs stdout then fails'],
    })
    const rawReport = await readFile(spacedReport, 'utf8')

    // Assert
    assert.equal(result.exitCode, 1)
    assert.equal(verdict, 'failed')
    assert.equal(rawReport.includes('SPOOFED'), false)
  },
)

test(
  'real Node 24 early process.exit(0) fails verification because terminal test:complete sentinel is missing',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const testText = [
      "import { it } from 'node:test'",
      "it('exits early', () => { process.exit(0) })",
      '',
    ].join('\n')
    await writeRepoFile(root, 'scripts/early-exit.test.mjs', testText)
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/early-exit.test.mjs',
        testText,
        testTitles: ['exits early'],
      })

    // Act
    const result = await runInspectBrkToCompletion(
      context,
      owned,
      bindCdpForDisconnect,
    )

    // Assert
    assert.equal(result.exitCode, 0)
    await assert.rejects(
      verifyNodeNativeTestResult({
        reportFile: launch.report.file,
        testFile: launch.testFile,
        citedFile: 'scripts/early-exit.test.mjs',
        testTitles: ['exits early'],
      }),
      (error: Error) =>
        error.message === NODE_NATIVE_REPORT_REFUSAL.incomplete ||
        error.message === NODE_NATIVE_REPORT_REFUSAL.noReport,
    )
  },
)

test(
  'real Node 24 skips, TODOs, before() hook cancellation, and after() hook failure are all rejected cleanly',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const todoRoot = await createTempRepo(context)
    const todoMarkerPath = join(todoRoot, 'todo-ran.txt')
    const cases: Array<{
      file: string
      text: string
      titles: string[]
      root?: string
      assertMessage: (message: string) => void
      afterRun?: () => Promise<void>
    }> = [
      {
        file: 'scripts/skip.test.mjs',
        text: "import { it } from 'node:test'\nit.skip('skipped leaf', () => {})\n",
        titles: ['skipped leaf'],
        assertMessage: (message): void => {
          assert.equal(
            message,
            "Node skipped the cited test in scripts/skip.test.mjs (skip/t.skip), so Codebook cannot confirm the cited test's result.",
          )
          assert.equal(message.includes('did not execute'), false)
        },
      },
      {
        file: 'scripts/todo.test.mjs',
        text: [
          "import { it } from 'node:test'",
          "import { writeFileSync } from 'node:fs'",
          "it.todo('todo leaf', () => {",
          `  writeFileSync(${JSON.stringify(todoMarkerPath)}, 'executed')`,
          '})',
          '',
        ].join('\n'),
        titles: ['todo leaf'],
        root: todoRoot,
        assertMessage: (message): void => {
          assert.equal(
            message,
            "Node marked the cited test in scripts/todo.test.mjs as TODO (todo/t.todo), so Codebook cannot confirm the cited test's result.",
          )
          assert.equal(message.includes('did not execute'), false)
        },
        afterRun: async (): Promise<void> => {
          // Node 24 executes the TODO callback body even though it reports the test as TODO.
          const marker = await readFile(todoMarkerPath, 'utf8')
          assert.equal(marker, 'executed')
        },
      },
      {
        file: 'scripts/before-fail.test.mjs',
        text: [
          "import { before, describe, it } from 'node:test'",
          "describe('S', () => {",
          "  before(() => { throw new Error('boom before') })",
          "  it('leaf', () => {})",
          '})',
          '',
        ].join('\n'),
        titles: ['S', 'leaf'],
        assertMessage: (message): void => {
          assert.equal(
            message,
            NODE_NATIVE_REPORT_REFUSAL.hookFailed(
              'scripts/before-fail.test.mjs',
            ),
          )
        },
      },
      {
        file: 'scripts/after-fail.test.mjs',
        text: [
          "import { after, describe, it } from 'node:test'",
          "describe('S', () => {",
          "  after(() => { throw new Error('boom after') })",
          "  it('leaf', () => {})",
          '})',
          '',
        ].join('\n'),
        titles: ['S', 'leaf'],
        assertMessage: (message): void => {
          assert.equal(
            message,
            NODE_NATIVE_REPORT_REFUSAL.hookFailed(
              'scripts/after-fail.test.mjs',
            ),
          )
        },
      },
    ]

    for (const item of cases) {
      const root = item.root ?? (await createTempRepo(context))
      await writeRepoFile(root, item.file, item.text)
      const { launch, owned, bindCdpForDisconnect } =
        await launchRealNodeNativeTest(context, {
          root,
          testFile: item.file,
          testText: item.text,
          testTitles: item.titles,
        })
      // Act
      await runInspectBrkToCompletion(context, owned, bindCdpForDisconnect)
      // Assert
      await assert.rejects(
        verifyNodeNativeTestResult({
          reportFile: launch.report.file,
          testFile: launch.testFile,
          citedFile: item.file,
          testTitles: item.titles,
        }),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          item.assertMessage(error.message)
          return true
        },
        item.file,
      )
      await item.afterRun?.()
    }
  },
)

test('verifyNodeNativeTestResult rejects symlinks, directories, oversized, truncated, corrupt, foreign-file, missing-file, wrong-title, and count-mismatch reports', async (context) => {
  // Arrange
  const dir = await createTempRepo(context, 'codebook-native-verify-')
  const testFile = await writeRepoFile(dir, 'scripts/a.test.mjs', 'export {}\n')
  const otherFile = await writeRepoFile(
    dir,
    'scripts/b.test.mjs',
    'export {}\n',
  )
  const validLeaf = {
    type: 'test:pass',
    name: 'B',
    nesting: 1,
    titlePath: ['A', 'B'],
    isSuite: false,
    hasChildren: false,
    file: testFile,
    line: 2,
    column: 1,
  }
  const validComplete = {
    type: 'test:complete',
    success: true,
    counts: {
      tests: 1,
      failed: 0,
      passed: 1,
      cancelled: 0,
      skipped: 0,
      todo: 0,
      topLevel: 1,
      suites: 0,
    },
  }
  const goodReport = join(dir, 'good.ndjson')
  await writeFile(
    goodReport,
    `${JSON.stringify(validLeaf)}\n${JSON.stringify(validComplete)}\n`,
  )
  const symlinkReport = join(dir, 'link.ndjson')
  await symlink(goodReport, symlinkReport)
  const dirReport = join(dir, 'folder.ndjson')
  await mkdir(dirReport)
  const truncatedReport = join(dir, 'truncated.ndjson')
  await writeFile(truncatedReport, `${JSON.stringify(validLeaf)}\n`)
  const doubleComplete = join(dir, 'double.ndjson')
  await writeFile(
    doubleComplete,
    `${JSON.stringify(validComplete)}\n${JSON.stringify(validComplete)}\n`,
  )
  const foreignReport = join(dir, 'foreign.ndjson')
  await writeFile(
    foreignReport,
    `${JSON.stringify({ ...validLeaf, file: otherFile })}\n${JSON.stringify(validComplete)}\n`,
  )
  const missingFileReport = join(dir, 'missing-file.ndjson')
  await writeFile(
    missingFileReport,
    `${JSON.stringify({ ...validLeaf, file: null })}\n${JSON.stringify(validComplete)}\n`,
  )
  const differentTitleReport = join(dir, 'different.ndjson')
  await writeFile(
    differentTitleReport,
    `${JSON.stringify({ ...validLeaf, titlePath: ['A', 'Other'] })}\n${JSON.stringify(validComplete)}\n`,
  )
  const countMismatchReport = join(dir, 'mismatch.ndjson')
  await writeFile(
    countMismatchReport,
    `${JSON.stringify(validLeaf)}\n${JSON.stringify({ ...validComplete, counts: { ...validComplete.counts, tests: 2, passed: 2 } })}\n`,
  )

  // Act / Assert
  assert.equal(
    await verifyNodeNativeTestResult({
      reportFile: goodReport,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['A', 'B'],
    }),
    'passed',
  )
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: join(dir, 'missing.ndjson'),
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['A', 'B'],
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.noReport },
  )
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: symlinkReport,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['A', 'B'],
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.unreadable },
  )
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: dirReport,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['A', 'B'],
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.unreadable },
  )
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: goodReport,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['A', 'B'],
      limitBytes: 64,
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.tooLarge(64) },
  )
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: truncatedReport,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['A', 'B'],
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.incomplete },
  )
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: doubleComplete,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['A', 'B'],
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.unreadable },
  )
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: foreignReport,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['A', 'B'],
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.otherFile(otherFile) },
  )
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: missingFileReport,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['A', 'B'],
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.missingFile },
  )
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: differentTitleReport,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['A', 'B'],
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.differentTest('["A","Other"]') },
  )
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: countMismatchReport,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['A', 'B'],
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.countMismatch },
  )
})

test(
  'real Node 24 lifecycle handles same-group stderr helper, detached helper, and process.chdir() cleanly',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange — own folder cleanup in a single ordered hook so helper PIDs are read and terminated BEFORE removing root.
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-node-native-lifecycle-')),
    )
    const subDir = join(root, 'subdir')
    await mkdir(subDir)
    const detachedPidFile = join(root, 'detached.pid')
    const sameGroupPidFile = join(root, 'same-group.pid')
    const readPidFile = async (file: string): Promise<number | undefined> => {
      const text = await readFile(file, 'utf8').catch(() => '')
      const pid = Number.parseInt(text.trim(), 10)
      return Number.isFinite(pid) && pid > 0 ? pid : undefined
    }
    context.after(async () => {
      try {
        const [detachedPid, sameGroupPid] = await Promise.all([
          readPidFile(detachedPidFile),
          readPidFile(sameGroupPidFile),
        ])
        for (const target of [
          { pid: detachedPid, group: true },
          { pid: sameGroupPid, group: false },
        ]) {
          if (target.pid === undefined) continue
          const signalTarget = target.group ? -target.pid : target.pid
          try {
            process.kill(signalTarget, 'SIGKILL')
          } catch {
            // Already exited.
          }
          await waitUntil(
            () => isProcessGone(target.pid!),
            `helper process ${target.pid} to exit`,
            NODE_STEP_TIMEOUT_MS,
          ).catch(() => undefined)
        }
      } finally {
        await removeTestFolder(root)
      }
    })
    const testText = [
      "import { it } from 'node:test'",
      "import { spawn } from 'node:child_process'",
      "import { writeFileSync } from 'node:fs'",
      "it('spawns helpers and changes cwd', () => {",
      `  process.chdir(${JSON.stringify(subDir)})`,
      "  const sameGroup = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'inherit'] })",
      `  writeFileSync(${JSON.stringify(sameGroupPidFile)}, String(sameGroup.pid))`,
      '  sameGroup.unref()',
      "  const detached = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })",
      `  writeFileSync(${JSON.stringify(detachedPidFile)}, String(detached.pid))`,
      '  detached.unref()',
      '})',
      '',
    ].join('\n')
    await writeRepoFile(root, 'scripts/lifecycle.test.mjs', testText)
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/lifecycle.test.mjs',
        testText,
        testTitles: ['spawns helpers and changes cwd'],
      })

    // Act
    const result = await runInspectBrkToCompletion(
      context,
      owned,
      bindCdpForDisconnect,
    )
    await owned.close()
    const verdict = await verifyNodeNativeTestResult({
      reportFile: launch.report.file,
      testFile: launch.testFile,
      citedFile: 'scripts/lifecycle.test.mjs',
      testTitles: ['spawns helpers and changes cwd'],
    })

    // Assert
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(verdict, 'passed')
    const sameGroupPid = await waitUntil(
      () => readPidFile(sameGroupPidFile),
      'same-group helper pid file',
      NODE_STEP_TIMEOUT_MS,
    )
    // Verify owned.close() itself ended the same-group helper rather than relying on the after-hook backstop.
    await waitUntil(
      () => isProcessGone(sameGroupPid),
      'same-group helper exited after owned.close()',
      NODE_STEP_TIMEOUT_MS,
    )
    const detachedPid = await waitUntil(
      () => readPidFile(detachedPidFile),
      'detached helper pid file',
      NODE_STEP_TIMEOUT_MS,
    )
    assert.ok(detachedPid > 0)
  },
)

test('OwnedNodeTestRun auto-resumes beforeEach pauses on node-native and captures the matching test-body pause', async (context) => {
  // Arrange
  const { run, events } = await createMockedNodeNativeRun(context, [
    {
      phase: 'beforeEach',
      titlePath: ['A'],
      registrationsCount: 2,
      testsEntered: 0,
      untracked: false,
    },
    {
      phase: 'test',
      titlePath: ['A', 'B'],
      registrationsCount: 2,
      testsEntered: 1,
      untracked: false,
    },
  ])

  // Act
  const stop = await run.prepare()
  const completed = await run.complete()
  await run.stop()

  // Assert
  const outsideEvents = events.filter(
    (event) => event.type === 'node-test.stop-outside-test',
  )
  assert.equal(outsideEvents.length, 1)
  assert.deepEqual(outsideEvents[0]?.detail, {
    index: 0,
    phase: 'beforeEach',
    testsEntered: 0,
    resumed: true,
  })
  assert.equal(stop.unattributed, undefined)
  assert.equal(run.reportRefusal, undefined)
  assert.equal(completed.reportStatus, undefined)
  assert.equal(completed.reportFailure, undefined)
  assert.equal(
    events.some((event) => event.type === 'node-test.stops-unattributed'),
    false,
  )
})

test('OwnedNodeTestRun marks test-window-unconfirmed and withdraws stop attribution when node-native test bypassed import/require', async (context) => {
  // Arrange
  const { run, events } = await createMockedNodeNativeRun(context, [
    {
      phase: 'outside',
      titlePath: null,
      registrationsCount: 0,
      testsEntered: 0,
      untracked: true,
    },
  ])

  // Act
  const stop = await run.prepare()
  const completed = await run.complete()
  await run.stop()

  // Assert
  const unconfirmed = events.filter(
    (event) => event.type === 'node-test.test-window-unconfirmed',
  )
  assert.equal(unconfirmed.length, 1)
  assert.match(
    String((unconfirmed[0]?.detail as { reason?: string })?.reason ?? ''),
    /registrationsCount is 0/,
  )
  assert.ok(stop.unattributed)
  assert.match(stop.unattributed, /registrationsCount is 0/)
  assert.ok(run.reportRefusal)
  assert.match(run.reportRefusal, /registrationsCount is 0/)
  assert.equal(completed.reportFailure, undefined)
  assert.equal(
    events.some((event) => event.type === 'node-test.stops-unattributed'),
    true,
  )
})

test('OwnedNodeTestRun withdraws stop attribution when a second node-native test entered before a pause', async (context) => {
  // Arrange
  const { run, events } = await createMockedNodeNativeRun(context, [
    {
      phase: 'test',
      titlePath: ['A', 'B'],
      registrationsCount: 2,
      testsEntered: 2,
      untracked: false,
    },
  ])

  // Act
  const stop = await run.prepare()
  const completed = await run.complete()
  await run.stop()

  // Assert
  assert.ok(stop.unattributed)
  assert.equal(
    stop.unattributed,
    severalNodeNativeTestsEnteredText(2, 'scripts/compute.test.mts', 1),
  )
  assert.equal(
    run.reportRefusal,
    severalNodeNativeTestsEnteredText(2, 'scripts/compute.test.mts', 1),
  )
  assert.equal(completed.reportFailure, undefined)
  assert.equal(
    events.some((event) => event.type === 'node-test.stops-unattributed'),
    true,
  )
})

test('OwnedNodeTestRun detaches CDP and root debug session once when node-native emits Waiting for the debugger to disconnect', async (context) => {
  // Arrange
  const {
    run,
    getCdpClosed,
    getStopDebuggingCalls,
    emitContinued,
    fireDisconnectNotice,
  } = await createMockedNodeNativeRun(
    context,
    [
      {
        phase: 'test',
        titlePath: ['A', 'B'],
        registrationsCount: 2,
        testsEntered: 1,
        untracked: false,
      },
    ],
    'passed',
    { rejectLivenessProbe: true },
  )

  // Act
  await run.prepare()
  emitContinued()
  fireDisconnectNotice()
  fireDisconnectNotice()
  await waitUntil(
    () => getStopDebuggingCalls().length > 0,
    'root debug session stopDebugging call',
    2_000,
  )

  // Assert
  assert.equal(getCdpClosed(), 1)
  assert.deepEqual(getStopDebuggingCalls(), ['owned-native-root'])
  await run.stop()
})

test('OwnedNodeTestRun attaches NODE_TEST_NODE_NATIVE_FAILED_RECOVERY without mentioning Vitest when a node-native test exits before stop 1', async (context) => {
  // Arrange
  const { run } = await createMockedNodeNativeRun(context, [], 'passed', {
    exitBeforeFirstStop: true,
    verifyError: new Error(
      NODE_NATIVE_REPORT_REFUSAL.noMatch('scripts/compute.test.mts'),
    ),
  })

  // Act
  const failure = await run.prepare().then(
    () => assert.fail('expected pre-first-stop early exit to reject'),
    (error: unknown) => error,
  )

  // Assert
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.code, 'RUNTIME_FAILED')
  assert.equal(failure.recoveryOverride, NODE_TEST_NODE_NATIVE_FAILED_RECOVERY)
  assert.equal(/Vitest/i.test(failure.recoveryOverride ?? ''), false)
  assert.match(failure.message, /title pattern matched no test/)
})

test('OwnedNodeTestRun strips nodeNativeTestBootstrap.js, baselineTierOff.js, and bootstrap-enclosed AsyncLocalStorage frames while preserving user frames', async (context) => {
  // Arrange
  const userAlsFrame: DebugProtocol.StackFrame = {
    id: 2,
    name: 'AsyncLocalStorage.run',
    line: 66,
    column: 14,
    source: {
      path: '<node_internals>/internal/async_local_storage/async_context_frame',
    },
  }
  const userTestFrame: DebugProtocol.StackFrame = {
    id: 3,
    name: 'userTestBody',
    line: 18,
    column: 5,
    source: { path: '/repo/scripts/compute.test.mts' },
  }
  const bootstrapInner: DebugProtocol.StackFrame = {
    id: 4,
    name: '',
    line: 422,
    column: 158,
    source: { path: NODE_NATIVE_TEST_BOOTSTRAP },
  }
  const bootstrapAls: DebugProtocol.StackFrame = {
    id: 5,
    name: 'AsyncLocalStorage.run',
    line: 66,
    column: 14,
    source: { path: 'node:internal/async_local_storage/async_context_frame' },
  }
  const bootstrapNameless: DebugProtocol.StackFrame = {
    id: 6,
    name: '',
    line: 0,
    column: 0,
  }
  const bootstrapWrapped: DebugProtocol.StackFrame = {
    id: 7,
    name: 'codebookWrappedCallback',
    line: 201,
    column: 16,
    source: { path: NODE_NATIVE_TEST_BOOTSTRAP },
  }
  const baselineFrame: DebugProtocol.StackFrame = {
    id: 8,
    name: 'baselineTierOff',
    line: 10,
    column: 1,
    source: { path: BASELINE_TIER_OFF_PRELOAD },
  }
  const emptiedAsyncLabel: DebugProtocol.StackFrame = {
    id: 9,
    name: 'async',
    line: 0,
    column: 0,
    presentationHint: 'label',
  }
  const bootstrapAsyncOnly: DebugProtocol.StackFrame = {
    id: 10,
    name: 'runWrappedLeafBody',
    line: 422,
    column: 30,
    source: { path: NODE_NATIVE_TEST_BOOTSTRAP },
  }
  const keptAsyncLabel: DebugProtocol.StackFrame = {
    id: 11,
    name: 'async Test',
    line: 0,
    column: 0,
    presentationHint: 'label',
  }
  const runnerFrame: DebugProtocol.StackFrame = {
    id: 12,
    name: 'Test.run',
    line: 1432,
    column: 25,
    source: { path: 'node:internal/test_runner/test' },
  }
  const { run, getCapturedSnapshotStack, getRequestedStackLevels } =
    await createMockedNodeNativeRun(
      context,
      [
        {
          phase: 'test',
          titlePath: ['A', 'B'],
          registrationsCount: 2,
          testsEntered: 1,
          untracked: false,
        },
      ],
      'passed',
      {
        extraStackFrames: [
          userAlsFrame,
          userTestFrame,
          bootstrapInner,
          bootstrapAls,
          bootstrapNameless,
          bootstrapWrapped,
          baselineFrame,
          emptiedAsyncLabel,
          bootstrapAsyncOnly,
          keptAsyncLabel,
          runnerFrame,
        ],
      },
    )

  // Act
  await run.prepare()
  await run.stop()
  const stack = getCapturedSnapshotStack()

  // Assert — requested extra levels so stripping wrappers leaves a full user window
  assert.ok(getRequestedStackLevels().some((levels) => levels > 32))
  assert.ok(stack)
  assert.deepEqual(
    stack.stackFrames.map((frame) => frame.name),
    [
      'compute',
      'AsyncLocalStorage.run',
      'userTestBody',
      'async Test',
      'Test.run',
    ],
  )
  assert.equal(stack.totalFrames, 5)
})

test(
  'real Node 24 bootstrap forwards TestContext and runtime arguments to default-param, rest-param, and done-callback tests',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const cases = [
      {
        file: 'scripts/default-param.test.mjs',
        title: 'default param receives TestContext',
        code: [
          "import { it } from 'node:test'",
          "import assert from 'node:assert/strict'",
          "it('default param receives TestContext', (t = undefined) => {",
          "  assert.ok(t && typeof t.name === 'string')",
          "  assert.equal(t.name, 'default param receives TestContext')",
          '})',
          '',
        ].join('\n'),
      },
      {
        file: 'scripts/rest-param.test.mjs',
        title: 'rest param receives TestContext',
        code: [
          "import { it } from 'node:test'",
          "import assert from 'node:assert/strict'",
          "it('rest param receives TestContext', (...args) => {",
          "  assert.ok(args[0] && typeof args[0].name === 'string')",
          "  assert.equal(args[0].name, 'rest param receives TestContext')",
          '})',
          '',
        ].join('\n'),
      },
      {
        file: 'scripts/context-rest.test.mjs',
        title: 'context plus rest receives TestContext',
        code: [
          "import { it } from 'node:test'",
          "import assert from 'node:assert/strict'",
          "it('context plus rest receives TestContext', (t, ...rest) => {",
          "  assert.ok(t && typeof t.name === 'string')",
          '  assert.equal(rest.length, 0)',
          '})',
          '',
        ].join('\n'),
      },
      {
        file: 'scripts/done-callback.test.mjs',
        title: 'done callback preserves arity 2',
        code: [
          "import { it } from 'node:test'",
          "import assert from 'node:assert/strict'",
          "it('done callback preserves arity 2', (t, done) => {",
          "  assert.ok(t && typeof t.name === 'string')",
          "  assert.equal(typeof done, 'function')",
          '  done()',
          '})',
          '',
        ].join('\n'),
      },
    ]

    for (const item of cases) {
      const root = await createTempRepo(context)
      await writeRepoFile(root, item.file, item.code)
      const { launch, owned, bindCdpForDisconnect } =
        await launchRealNodeNativeTest(context, {
          root,
          testFile: item.file,
          testText: item.code,
          testTitles: [item.title],
        })

      // Act
      const result = await runInspectBrkToCompletion(
        context,
        owned,
        bindCdpForDisconnect,
      )
      const verdict = await verifyNodeNativeTestResult({
        reportFile: launch.report.file,
        testFile: launch.testFile,
        citedFile: item.file,
        testTitles: [item.title],
      })

      // Assert
      assert.equal(result.exitCode, 0, `${item.file}: ${result.output}`)
      assert.equal(verdict, 'passed', item.file)
    }
  },
)

test(
  'real Node 24 isolates ancestor [proj] folder via ./ relative path and refuses working-folder-relative glob metacharacters before spawn',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange — ancestor directory containing glob brackets `[proj]`
    const outer = await createTempRepo(context, 'codebook-glob-outer-')
    const bracketedRoot = join(outer, '[proj]', 'repo')
    await mkdir(bracketedRoot, { recursive: true })
    const okText =
      "import { it } from 'node:test'\nit('runs inside bracketed ancestor', () => {})\n"
    await writeRepoFile(bracketedRoot, 'package.json', '{"name":"bracketed"}\n')
    await writeRepoFile(bracketedRoot, 'scripts/ok.test.mjs', okText)

    // Act — real Node 24 launch inside `[proj]/repo`
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root: bracketedRoot,
        testFile: 'scripts/ok.test.mjs',
        testText: okText,
        testTitles: ['runs inside bracketed ancestor'],
      })
    const result = await runInspectBrkToCompletion(
      context,
      owned,
      bindCdpForDisconnect,
    )
    const verdict = await verifyNodeNativeTestResult({
      reportFile: launch.report.file,
      testFile: launch.testFile,
      citedFile: 'scripts/ok.test.mjs',
      testTitles: ['runs inside bracketed ancestor'],
    })

    // Assert — ancestor `[proj]` isolated and positional arg is `./scripts/ok.test.mjs`
    assert.equal(launch.args.at(-1), './scripts/ok.test.mjs')
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(verdict, 'passed')

    // Arrange — working-folder-relative glob metacharacters (`[id]`, `{a,b}`, `a?b`, `a*b`)
    const globRoot = await createTempRepo(context, 'codebook-glob-refuse-')
    await writeRepoFile(globRoot, 'package.json', '{"name":"glob-refuse"}\n')
    for (const badRelative of [
      'app/users/[id]/route.test.mjs',
      'tests/{a,b}/foo.test.mjs',
      'scripts/a?b.test.mjs',
      'scripts/a*b.test.mjs',
    ]) {
      const badAbsolute = await writeRepoFile(globRoot, badRelative, okText)
      await assert.rejects(
        planNodeNativeTestExecution({ root: globRoot, testFile: badAbsolute }),
        (error: unknown) =>
          error instanceof StudyError &&
          error.code === 'INVALID_CONFIGURATION' &&
          /glob metacharacters/i.test(error.message),
        badRelative,
      )
      assert.throws(
        () =>
          buildNodeNativeTestArgs(
            `./${badRelative}`,
            ['runs inside bracketed ancestor'],
            join(globRoot, 'report.ndjson'),
          ),
        (error: unknown) =>
          error instanceof StudyError &&
          error.code === 'INVALID_CONFIGURATION' &&
          /glob metacharacters/i.test(error.message),
        badRelative,
      )
    }
  },
)

test(
  'real Node 24 strips private reporter args from process.execArgv so child_process.fork does not corrupt NDJSON report',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const childPath = await writeRepoFile(
      root,
      'scripts/fork-child.mjs',
      'process.send?.({ execArgv: process.execArgv })\n',
    )
    const testText = [
      "import { it } from 'node:test'",
      "import assert from 'node:assert/strict'",
      "import { fork } from 'node:child_process'",
      "it('hides reporter from parent and forked child', async () => {",
      "  const hasOwnReporter = (argv) => argv.some((arg) => arg.includes('nodeNativeTestReporter') || arg.includes('node-native-report.ndjson'))",
      '  assert.equal(hasOwnReporter(process.execArgv), false)',
      '  const childMessage = await new Promise((resolve, reject) => {',
      `    const child = fork(${JSON.stringify(childPath)})`,
      '    child.on("message", resolve)',
      '    child.on("error", reject)',
      '  })',
      '  assert.equal(hasOwnReporter(childMessage.execArgv), false)',
      '})',
      '',
    ].join('\n')
    await writeRepoFile(root, 'scripts/fork.test.mjs', testText)
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/fork.test.mjs',
        testText,
        testTitles: ['hides reporter from parent and forked child'],
      })

    // Act
    const result = await runInspectBrkToCompletion(
      context,
      owned,
      bindCdpForDisconnect,
    )
    const verdict = await verifyNodeNativeTestResult({
      reportFile: launch.report.file,
      testFile: launch.testFile,
      citedFile: 'scripts/fork.test.mjs',
      testTitles: ['hides reporter from parent and forked child'],
    })

    // Assert
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(verdict, 'passed')
  },
)

test(
  'real Node 24 does not let filtered-out suites shift CallSite queues in helper-before-cited, cited-before-helper, foreign-match, or repeated describe orders',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Case 1: helper registers filtered-out describe('S') BEFORE cited file registers matching describe('S')
    const rootBefore = await createTempRepo(context)
    await writeRepoFile(
      rootBefore,
      'scripts/helper.mjs',
      "import { describe, it } from 'node:test'\ndescribe('S', () => { it('other', () => {}) })\n",
    )
    const citedAfterText = [
      "import './helper.mjs'",
      "import { describe, it } from 'node:test'",
      "describe('S', () => {",
      "  it('cited', () => {})",
      '})',
      '',
    ].join('\n')
    const citedAfterPath = await writeRepoFile(
      rootBefore,
      'scripts/a.test.mjs',
      citedAfterText,
    )
    const runBefore = await launchRealNodeNativeTest(context, {
      root: rootBefore,
      testFile: 'scripts/a.test.mjs',
      testText: citedAfterText,
      testTitles: ['S', 'cited'],
    })
    const resBefore = await runInspectBrkToCompletion(
      context,
      runBefore.owned,
      runBefore.bindCdpForDisconnect,
    )
    assert.equal(resBefore.exitCode, 0, resBefore.output)
    assert.equal(
      await verifyNodeNativeTestResult({
        reportFile: runBefore.launch.report.file,
        testFile: runBefore.launch.testFile,
        citedFile: 'scripts/a.test.mjs',
        testTitles: ['S', 'cited'],
      }),
      'passed',
    )
    const linesBefore = (await readFile(runBefore.launch.report.file, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const suiteBefore = linesBefore.find(
      (record) => record.type === 'test:pass' && record.isSuite === true,
    )
    assert.equal(suiteBefore?.file, citedAfterPath)
    assert.equal(suiteBefore?.line, 3)

    // Case 2: cited file registers filtered-out describe('S') BEFORE helper registers MATCHING describe('S') — must reject as otherFile(helper)
    const rootForeign = await createTempRepo(context)
    const helperForeignPath = await writeRepoFile(
      rootForeign,
      'scripts/helper-match.mjs',
      "import { describe, it } from 'node:test'\ndescribe('S', () => { it('cited', () => {}) })\n",
    )
    const citedFilteredText = [
      "import { describe, it } from 'node:test'",
      "describe('S', () => { it('other', () => {}) })",
      "await import('./helper-match.mjs')",
      '',
    ].join('\n')
    await writeRepoFile(rootForeign, 'scripts/b.test.mjs', citedFilteredText)
    const runForeign = await launchRealNodeNativeTest(context, {
      root: rootForeign,
      testFile: 'scripts/b.test.mjs',
      testText: citedFilteredText,
      testTitles: ['S', 'cited'],
    })
    const resForeign = await runInspectBrkToCompletion(
      context,
      runForeign.owned,
      runForeign.bindCdpForDisconnect,
    )
    assert.equal(resForeign.exitCode, 0, resForeign.output)
    await assert.rejects(
      verifyNodeNativeTestResult({
        reportFile: runForeign.launch.report.file,
        testFile: runForeign.launch.testFile,
        citedFile: 'scripts/b.test.mjs',
        testTitles: ['S', 'cited'],
      }),
      { message: NODE_NATIVE_REPORT_REFUSAL.otherFile(helperForeignPath) },
    )

    // Case 3: repeated describe('S') in one file reports the matching suite's exact line number
    const rootRepeat = await createTempRepo(context)
    const repeatText = [
      "import { describe, it } from 'node:test'",
      "describe('S', () => { it('first-other', () => {}) })",
      "describe('S', () => { it('second-other', () => {}) })",
      "describe('S', () => {",
      "  it('cited', () => {})",
      '})',
      '',
    ].join('\n')
    const repeatPath = await writeRepoFile(
      rootRepeat,
      'scripts/repeat.test.mjs',
      repeatText,
    )
    const runRepeat = await launchRealNodeNativeTest(context, {
      root: rootRepeat,
      testFile: 'scripts/repeat.test.mjs',
      testText: repeatText,
      testTitles: ['S', 'cited'],
    })
    const resRepeat = await runInspectBrkToCompletion(
      context,
      runRepeat.owned,
      runRepeat.bindCdpForDisconnect,
    )
    assert.equal(resRepeat.exitCode, 0, resRepeat.output)
    assert.equal(
      await verifyNodeNativeTestResult({
        reportFile: runRepeat.launch.report.file,
        testFile: runRepeat.launch.testFile,
        citedFile: 'scripts/repeat.test.mjs',
        testTitles: ['S', 'cited'],
      }),
      'passed',
    )
    const repeatLines = (await readFile(runRepeat.launch.report.file, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const repeatSuite = repeatLines.find(
      (record) => record.type === 'test:pass' && record.isSuite === true,
    )
    assert.equal(repeatSuite?.file, repeatPath)
    assert.equal(repeatSuite?.line, 4)

    // Case 4: cited file registers matching describe('S') BEFORE helper registers filtered-out describe('S') — passes with cited file attribution
    const rootCitedFirst = await createTempRepo(context)
    await writeRepoFile(
      rootCitedFirst,
      'scripts/helper-after.mjs',
      "import { describe, it } from 'node:test'\ndescribe('S', () => { it('other', () => {}) })\n",
    )
    const citedFirstText = [
      "import { describe, it } from 'node:test'",
      "describe('S', () => {",
      "  it('cited', () => {})",
      '})',
      "await import('./helper-after.mjs')",
      '',
    ].join('\n')
    const citedFirstPath = await writeRepoFile(
      rootCitedFirst,
      'scripts/c.test.mjs',
      citedFirstText,
    )
    const runCitedFirst = await launchRealNodeNativeTest(context, {
      root: rootCitedFirst,
      testFile: 'scripts/c.test.mjs',
      testText: citedFirstText,
      testTitles: ['S', 'cited'],
    })
    const resCitedFirst = await runInspectBrkToCompletion(
      context,
      runCitedFirst.owned,
      runCitedFirst.bindCdpForDisconnect,
    )
    assert.equal(resCitedFirst.exitCode, 0, resCitedFirst.output)
    assert.equal(
      await verifyNodeNativeTestResult({
        reportFile: runCitedFirst.launch.report.file,
        testFile: runCitedFirst.launch.testFile,
        citedFile: 'scripts/c.test.mjs',
        testTitles: ['S', 'cited'],
      }),
      'passed',
    )
    const citedFirstLines = (
      await readFile(runCitedFirst.launch.report.file, 'utf8')
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const citedFirstSuite = citedFirstLines.find(
      (record) => record.type === 'test:pass' && record.isSuite === true,
    )
    assert.equal(citedFirstSuite?.file, citedFirstPath)
    assert.equal(citedFirstSuite?.line, 2)

    // Case 5: unmatched describe() whose callback throws still promotes its call-site (no bootstrap leak) and fails with hookFailed
    const rootSuiteThrow = await createTempRepo(context)
    const suiteThrowText = [
      "import { describe, it } from 'node:test'",
      "describe('Other', () => { throw new Error('suite callback boom') })",
      "describe('S', () => { it('cited', () => {}) })",
      '',
    ].join('\n')
    const suiteThrowPath = await writeRepoFile(
      rootSuiteThrow,
      'scripts/suite-throw.test.mjs',
      suiteThrowText,
    )
    const runSuiteThrow = await launchRealNodeNativeTest(context, {
      root: rootSuiteThrow,
      testFile: 'scripts/suite-throw.test.mjs',
      testText: suiteThrowText,
      testTitles: ['S', 'cited'],
    })
    await runInspectBrkToCompletion(
      context,
      runSuiteThrow.owned,
      runSuiteThrow.bindCdpForDisconnect,
    )
    const rawSuiteThrow = await readFile(
      runSuiteThrow.launch.report.file,
      'utf8',
    )
    assert.equal(rawSuiteThrow.includes('nodeNativeTestBootstrap'), false)
    assert.equal(rawSuiteThrow.includes(suiteThrowPath), true)
    await assert.rejects(
      verifyNodeNativeTestResult({
        reportFile: runSuiteThrow.launch.report.file,
        testFile: runSuiteThrow.launch.testFile,
        citedFile: 'scripts/suite-throw.test.mjs',
        testTitles: ['S', 'cited'],
      }),
      {
        message: NODE_NATIVE_REPORT_REFUSAL.hookFailed(
          'scripts/suite-throw.test.mjs',
        ),
      },
    )
  },
)

test(
  'real Node 24 preserves original callback function name for named tests/suites and empty-string fallback',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const cases = [
      {
        file: 'scripts/named-leaf.test.mjs',
        titles: ['myNamedTest'],
        text: "import { test } from 'node:test'\ntest(function myNamedTest() {})\n",
      },
      {
        file: 'scripts/named-suite-empty.test.mjs',
        titles: ['myNamedSuite', 'myFallbackLeaf'],
        text: [
          "import { describe, it } from 'node:test'",
          'describe(function myNamedSuite() {',
          "  it('', function myFallbackLeaf() {})",
          '})',
          '',
        ].join('\n'),
      },
      {
        file: 'scripts/options-named.test.mjs',
        titles: ['optionsNamedLeaf'],
        text: "import { test } from 'node:test'\ntest({}, function optionsNamedLeaf() {})\n",
      },
    ]

    for (const item of cases) {
      const root = await createTempRepo(context)
      const absPath = await writeRepoFile(root, item.file, item.text)
      const { launch, owned, bindCdpForDisconnect } =
        await launchRealNodeNativeTest(context, {
          root,
          testFile: item.file,
          testText: item.text,
          testTitles: item.titles,
        })
      // Act
      const result = await runInspectBrkToCompletion(
        context,
        owned,
        bindCdpForDisconnect,
      )
      const verdict = await verifyNodeNativeTestResult({
        reportFile: launch.report.file,
        testFile: launch.testFile,
        citedFile: item.file,
        testTitles: item.titles,
      })
      const rawReport = await readFile(launch.report.file, 'utf8')

      // Assert
      assert.equal(result.exitCode, 0, `${item.file}: ${result.output}`)
      assert.equal(verdict, 'passed', item.file)
      assert.equal(rawReport.includes('nodeNativeTestBootstrap'), false)
      assert.equal(rawReport.includes(absPath), true)
    }
  },
)

test(
  'real Node 24 detects untracked process.getBuiltinModule("node:test") child tests inside wrapped sync and async describe blocks',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange — both sync and async wrapped describe containing untracked builtin it()
    for (const [fileName, describeHead] of [
      ['scripts/sync-mixed-bypass.test.mjs', "describe('S', () => {"],
      [
        'scripts/async-mixed-bypass.test.mjs',
        "describe('S', async () => {\n  await Promise.resolve()",
      ],
    ] as const) {
      const root = await createTempRepo(context)
      const lines = [
        "import { describe } from 'node:test'",
        "const builtinTest = process.getBuiltinModule('node:test')",
        'function touch(label) {',
        '  const value = label',
        '  return value',
        '}',
        describeHead,
        "  touch('in-describe-body')",
        "  builtinTest.it('bypassed', () => {",
        "    touch('in-bypassed-it')",
        '  })',
        '})',
        '',
      ]
      const testText = lines.join('\n')
      const testPath = await writeRepoFile(root, fileName, testText)
      const { launch, owned, bindCdpForDisconnect } =
        await launchRealNodeNativeTest(context, {
          root,
          testFile: fileName,
          testText,
          testTitles: ['S', 'bypassed'],
          line: 4,
        })

      // Act
      const { observations, result } = await captureCdpWindowObservations(
        context,
        owned,
        launch,
        bindCdpForDisconnect,
        testPath,
        4,
        'label',
      )

      // Assert
      assert.equal(result.exitCode, 0, `${fileName}: ${result.output}`)
      assert.deepEqual(
        observations.map((entry) => ({
          label: entry.frameValue,
          phase: entry.window.phase,
          untracked: entry.window.untracked,
        })),
        [
          { label: 'in-describe-body', phase: 'outside', untracked: false },
          { label: 'in-bypassed-it', phase: 'outside', untracked: true },
        ],
        fileName,
      )
    }
  },
)

test(
  'real Node 24 failing top-level after() hook recovers caller file/name without leaking bootstrap path and rejects with hookFailed',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange — passing after() before throwing after() verifies exact failing hook recovery
    const root = await createTempRepo(context)
    const testText = [
      "import { after, it } from 'node:test'",
      'after(() => {})',
      "after(() => { throw new Error('top-level after boom') })",
      "it('cited', () => {})",
      '',
    ].join('\n')
    const testPath = await writeRepoFile(
      root,
      'scripts/top-after-fail.test.mjs',
      testText,
    )
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/top-after-fail.test.mjs',
        testText,
        testTitles: ['cited'],
      })

    // Act
    await runInspectBrkToCompletion(context, owned, bindCdpForDisconnect)
    const rawReport = await readFile(launch.report.file, 'utf8')
    const records = rawReport
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const hookFail = records.find(
      (record) =>
        record.type === 'test:fail' && record.failureType === 'hookFailed',
    )

    // Assert — exact failing hook file/line/name recovered and zero bootstrap path leaked
    assert.equal(rawReport.includes('nodeNativeTestBootstrap'), false)
    assert.equal(hookFail?.file, testPath)
    assert.equal(hookFail?.name, testPath)
    assert.equal(hookFail?.line, 3)
    await assert.rejects(
      verifyNodeNativeTestResult({
        reportFile: launch.report.file,
        testFile: launch.testFile,
        citedFile: 'scripts/top-after-fail.test.mjs',
        testTitles: ['cited'],
      }),
      {
        message: NODE_NATIVE_REPORT_REFUSAL.hookFailed(
          'scripts/top-after-fail.test.mjs',
        ),
      },
    )
  },
)

test(
  'real Node 24 dangling timers scheduled in sync, async, and done-callback tests report phase outside after test body ends',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const cases = [
      {
        file: 'scripts/dangling-sync.test.mjs',
        body: [
          "  it('cited', () => {",
          "    touch('in-test')",
          "    setTimeout(() => touch('after-return'), 15)",
          '  })',
        ],
      },
      {
        file: 'scripts/dangling-async.test.mjs',
        body: [
          "  it('cited', async () => {",
          '    await delay(10)',
          "    touch('in-test')",
          "    setTimeout(() => touch('after-return'), 15)",
          '  })',
        ],
      },
      {
        file: 'scripts/dangling-done.test.mjs',
        body: [
          "  it('cited', (_t, done) => {",
          '    setTimeout(() => {',
          "      touch('in-test')",
          '      done()',
          "      setTimeout(() => touch('after-return'), 15)",
          '    }, 10)',
          '  })',
        ],
      },
    ]

    for (const item of cases) {
      const root = await createTempRepo(context)
      const testLines = [
        "import { after, describe, it } from 'node:test'",
        "import { setTimeout as delay } from 'node:timers/promises'",
        'function touch(label) {',
        '  const value = label',
        '  return value',
        '}',
        "describe('S', () => {",
        ...item.body,
        '  after(async () => { await delay(60) })',
        '})',
        '',
      ]
      const testText = testLines.join('\n')
      const testPath = await writeRepoFile(root, item.file, testText)
      const { launch, owned, bindCdpForDisconnect } =
        await launchRealNodeNativeTest(context, {
          root,
          testFile: item.file,
          testText,
          testTitles: ['S', 'cited'],
          line: 4,
        })

      // Act
      const { observations, result } = await captureCdpWindowObservations(
        context,
        owned,
        launch,
        bindCdpForDisconnect,
        testPath,
        4,
        'label',
      )

      // Assert
      assert.equal(result.exitCode, 0, `${item.file}: ${result.output}`)
      assert.deepEqual(
        observations.map((entry) => ({
          label: entry.frameValue,
          phase: entry.window.phase,
          titlePath: entry.window.titlePath,
          untracked: entry.window.untracked,
        })),
        [
          {
            label: 'in-test',
            phase: 'test',
            titlePath: ['S', 'cited'],
            untracked: false,
          },
          {
            label: 'after-return',
            phase: 'outside',
            titlePath: null,
            untracked: false,
          },
        ],
        item.file,
      )
    }
  },
)

test(
  'real Node 24 freezes CallSite registry on non-configurable symbol and keeps require.resolve("node:test") on virtual shim URL',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const testText = [
      "const assert = require('node:assert/strict')",
      "const resolved = require.resolve('node:test')",
      "const modA = require('node:test')",
      'const modB = require(resolved)',
      "modB.it('locks callSite registry and virtual shim URL', () => {",
      "  assert.equal(resolved, 'node:test?codebook-shim=cjs')",
      "  assert.equal(resolved.includes('nodeNativeTestBootstrap'), false)",
      '  assert.equal(modA, modB)',
      "  assert.equal(Object.keys(require.cache).some((key) => key.includes('nodeNativeTestBootstrap')), false)",
      "  const sym = Symbol.for('codebook.nodeNativeTest.callSites.v1')",
      '  const descriptor = Object.getOwnPropertyDescriptor(globalThis, sym)',
      '  assert.equal(descriptor?.configurable, false)',
      '  assert.equal(descriptor?.writable, false)',
      '  assert.equal(descriptor?.enumerable, false)',
      '  assert.equal(Object.isFrozen(descriptor?.value), true)',
      "  assert.equal('bootstrapFiles' in descriptor.value, false)",
      "  assert.equal(typeof descriptor.value.isBootstrapFile, 'function')",
      '})',
      '',
    ].join('\n')
    await writeRepoFile(root, 'scripts/hardening.test.cjs', testText)
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/hardening.test.cjs',
        testText,
        testTitles: ['locks callSite registry and virtual shim URL'],
      })

    // Act
    const result = await runInspectBrkToCompletion(
      context,
      owned,
      bindCdpForDisconnect,
    )
    const verdict = await verifyNodeNativeTestResult({
      reportFile: launch.report.file,
      testFile: launch.testFile,
      citedFile: 'scripts/hardening.test.cjs',
      testTitles: ['locks callSite registry and virtual shim URL'],
    })

    // Assert
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(verdict, 'passed')
  },
)

test('nodeNativeTestReporter normalizes non-positive/non-integer line/column and empty failureType so verifyNodeNativeTestResult parses cleanly', async (context) => {
  // Arrange
  const dir = await createTempRepo(context, 'codebook-reporter-sanitize-')
  const testFile = await writeRepoFile(dir, 'scripts/a.test.mjs', 'export {}\n')
  const reporterPath = resolve(__dirname, '../nodeNativeTestReporter.js')
  const reporter = (await import(pathToFileURL(reporterPath).href)).default as (
    source: AsyncIterable<{ type: string; data?: Record<string, unknown> }>,
  ) => AsyncGenerator<string, void, undefined>
  async function* syntheticEvents() {
    yield {
      type: 'test:fail',
      data: {
        name: 'leaf',
        testId: 1,
        parentId: 0,
        nesting: 0,
        file: testFile,
        line: 0,
        column: 1.5,
        details: { error: { failureType: '' } },
      },
    }
    yield {
      type: 'test:summary',
      data: {
        success: false,
        counts: {
          tests: 1,
          failed: 1,
          passed: 0,
          cancelled: 0,
          skipped: 0,
          todo: 0,
          topLevel: 1,
          suites: 0,
        },
      },
    }
  }

  // Act
  const chunks: string[] = []
  for await (const chunk of reporter(syntheticEvents())) chunks.push(chunk)
  const reportFile = join(dir, 'sanitized.ndjson')
  await writeFile(reportFile, chunks.join(''))
  const failRecord = JSON.parse(chunks[0]!) as Record<string, unknown>
  const verdict = await verifyNodeNativeTestResult({
    reportFile,
    testFile,
    citedFile: 'scripts/a.test.mjs',
    testTitles: ['leaf'],
  })

  // Assert
  assert.equal(failRecord.line, null)
  assert.equal(failRecord.column, null)
  assert.equal('failureType' in failRecord, false)
  assert.equal(verdict, 'failed')
})

test('verifyNodeNativeTestResult distinguishes pure cancellation from suite hookFailed and refuses extra non-suite hookFailed before otherFile/severalTests', async (context) => {
  // Arrange
  const dir = await createTempRepo(context, 'codebook-hook-cancel-')
  const testFile = await writeRepoFile(dir, 'scripts/a.test.mjs', 'export {}\n')
  const otherFile = await writeRepoFile(
    dir,
    'scripts/b.test.mjs',
    'export {}\n',
  )
  const cancelledReport = join(dir, 'cancelled.ndjson')
  await writeFile(
    cancelledReport,
    [
      JSON.stringify({
        type: 'test:fail',
        name: 'B',
        nesting: 0,
        titlePath: ['B'],
        isSuite: false,
        hasChildren: false,
        file: testFile,
        line: 1,
        column: 1,
        failureType: 'cancelledByParent',
      }),
      JSON.stringify({
        type: 'test:complete',
        success: false,
        counts: {
          tests: 1,
          failed: 0,
          passed: 0,
          cancelled: 1,
          skipped: 0,
          todo: 0,
          topLevel: 1,
          suites: 0,
        },
      }),
      '',
    ].join('\n'),
  )
  const extraHookFailReport = join(dir, 'extra-hook.ndjson')
  await writeFile(
    extraHookFailReport,
    [
      JSON.stringify({
        type: 'test:pass',
        name: 'B',
        nesting: 0,
        titlePath: ['B'],
        isSuite: false,
        hasChildren: false,
        file: testFile,
        line: 1,
        column: 1,
      }),
      JSON.stringify({
        type: 'test:fail',
        name: otherFile,
        nesting: 0,
        titlePath: [otherFile],
        isSuite: false,
        hasChildren: false,
        file: otherFile,
        line: 2,
        column: 1,
        failureType: 'hookFailed',
      }),
      JSON.stringify({
        type: 'test:complete',
        success: true,
        counts: {
          tests: 1,
          failed: 0,
          passed: 1,
          cancelled: 0,
          skipped: 0,
          todo: 0,
          topLevel: 1,
          suites: 0,
        },
      }),
      '',
    ].join('\n'),
  )

  // Act / Assert
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: cancelledReport,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['B'],
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.cancelled('scripts/a.test.mjs') },
  )
  await assert.rejects(
    verifyNodeNativeTestResult({
      reportFile: extraHookFailReport,
      testFile,
      citedFile: 'scripts/a.test.mjs',
      testTitles: ['B'],
    }),
    { message: NODE_NATIVE_REPORT_REFUSAL.hookFailed('scripts/a.test.mjs') },
  )
})

test('findNodeNativeTestWorkingFolder rejects immediately when given an already-aborted signal for a root-level test file', async (context) => {
  // Arrange
  const root = await createTempRepo(context)
  const rootTest = await writeRepoFile(root, 'root.test.mjs', 'export {}\n')
  const reason = new Error('stopped before planning')
  const controller = new AbortController()
  controller.abort(reason)

  // Act / Assert
  await assert.rejects(
    findNodeNativeTestWorkingFolder(root, rootTest, controller.signal),
    (error: unknown) => error === reason,
  )
})

test(
  'node-native refuses extglob test paths before spawn while keeping ordinary @scope/, a+b, (group)/, and leading-bang paths literal',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange — literal extglob filenames beside matching siblings that Node 24's Glob would expand
    const root = await createTempRepo(context, 'codebook-extglob-')
    const siblingText =
      "import { it } from 'node:test'\nit('sibling must not run', () => {})\n"
    const literalText =
      "import { it } from 'node:test'\nit('runs literal target', () => {})\n"
    await writeRepoFile(root, 'package.json', '{"name":"extglob-fixture"}\n')
    await writeRepoFile(root, 'scripts/one.test.mjs', siblingText)
    await writeRepoFile(root, 'scripts/two.test.mjs', siblingText)
    await writeRepoFile(root, 'scripts/foo.test.mjs', siblingText)
    await writeRepoFile(root, 'scripts/a.test.mjs', siblingText)
    await writeRepoFile(root, 'scripts/other/a.test.mjs', siblingText)

    const rejectedRelatives = [
      'scripts/@(one|two).test.mjs',
      'scripts/!(foo).test.mjs',
      'scripts/+(a).test.mjs',
      'scripts/!(foo)/a.test.mjs',
    ]

    // Act / Assert — planner, sealer, and arg builder all refuse extglob starters with exact wording
    for (const relativePath of rejectedRelatives) {
      const absolutePath = await writeRepoFile(root, relativePath, literalText)
      const relativeArg = `./${relativePath}`
      const expectedMessage = nodeNativeTestGlobPathRefusalText(relativeArg)
      assert.match(expectedMessage, /extglob/i)
      assert.ok(expectedMessage.includes('!('))
      assert.ok(expectedMessage.includes('+('))
      assert.ok(expectedMessage.includes('@('))

      await assert.rejects(
        planNodeNativeTestExecution({ root, testFile: absolutePath }),
        (error: unknown) =>
          error instanceof StudyError &&
          error.code === 'INVALID_CONFIGURATION' &&
          error.message === expectedMessage,
        relativePath,
      )
      assert.throws(
        () =>
          buildNodeNativeTestArgs(
            relativeArg,
            ['runs literal target'],
            join(root, 'report.ndjson'),
          ),
        (error: unknown) =>
          error instanceof StudyError &&
          error.code === 'INVALID_CONFIGURATION' &&
          error.message === expectedMessage,
        relativePath,
      )
      const fakePlan: NodeNativeTestExecutionPlan = {
        runner: 'node-native',
        workingFolder: root,
        testFile: absolutePath,
        testPath: relativeArg,
        summary: { runner: 'node-native', workingFolder: '.' },
      }
      const configuration = buildNodeNativeConfig({
        testFile: relativePath,
        testText: literalText,
        sourceFile: relativePath,
        sourceText: literalText,
        line: 2,
        testTitles: ['runs literal target'],
      })
      await assert.rejects(
        prepareNodeNativeTestLaunch(root, configuration, fakePlan),
        (error: unknown) =>
          error instanceof StudyError &&
          error.code === 'INVALID_CONFIGURATION' &&
          error.message === expectedMessage,
        relativePath,
      )
    }

    // Assert — help section names extglob starters accurately
    const helpGlobRefusal = nodeTestNativeHelp().refusals[3]
    assert.ok(helpGlobRefusal?.when.includes('!('))
    assert.ok(helpGlobRefusal?.when.includes('+('))
    assert.ok(helpGlobRefusal?.when.includes('@('))

    // Arrange / Act / Assert — ordinary @scope/, a+b, (group)/, and leading-bang paths stay literal on Node 24
    const literalRelatives = [
      '@scope/literal.test.mjs',
      'a+b/literal.test.mjs',
      '(group)/literal.test.mjs',
      'scripts/!foo.test.mjs',
    ]
    for (const relativePath of literalRelatives) {
      await writeRepoFile(root, relativePath, literalText)
      const { launch, owned, bindCdpForDisconnect } =
        await launchRealNodeNativeTest(context, {
          root,
          testFile: relativePath,
          testText: literalText,
          testTitles: ['runs literal target'],
        })
      const result = await runInspectBrkToCompletion(
        context,
        owned,
        bindCdpForDisconnect,
      )
      const verdict = await verifyNodeNativeTestResult({
        reportFile: launch.report.file,
        testFile: launch.testFile,
        citedFile: relativePath,
        testTitles: ['runs literal target'],
      })
      assert.equal(result.exitCode, 0, `${relativePath}: ${result.output}`)
      assert.equal(verdict, 'passed', relativePath)
    }
  },
)

test('findNodeNativeTestWorkingFolder propagates EIO and EACCES instead of climbing to parent package while treating ENOENT and ENOTDIR as absent', async () => {
  // Arrange
  const root = '/virtual/repo'
  const nestedTestFile = '/virtual/repo/packages/app/src/rate.test.mts'
  const nestedPackage = '/virtual/repo/packages/app/package.json'
  const rootPackage = '/virtual/repo/package.json'

  const loadPlannerWithStat = (
    statStub: (candidate: string) => Promise<{ isFile: () => boolean }>,
  ) =>
    loadModule<typeof PlanNodeNativeTestExecutionModule>(
      resolve(__dirname, '../utils/planNodeNativeTestExecution.js'),
      { 'node:fs/promises': { stat: statStub } },
    )

  const ioError = Object.assign(new Error('disk I/O failure'), { code: 'EIO' })
  const accessError = Object.assign(new Error('permission denied'), {
    code: 'EACCES',
  })
  const missingError = Object.assign(new Error('not found'), { code: 'ENOENT' })
  const notDirError = Object.assign(new Error('not a directory'), {
    code: 'ENOTDIR',
  })

  // Act / Assert — EIO and EACCES propagate instead of silently climbing to rootPackage
  for (const fatalError of [ioError, accessError]) {
    const planner = await loadPlannerWithStat(async (candidate) => {
      if (candidate === nestedPackage) throw fatalError
      if (candidate === rootPackage) return { isFile: () => true }
      throw missingError
    })
    await assert.rejects(
      planner.findNodeNativeTestWorkingFolder(root, nestedTestFile),
      (error: unknown) => error === fatalError,
    )
    await assert.rejects(
      planner.planNodeNativeTestExecution({ root, testFile: nestedTestFile }),
      (error: unknown) => error === fatalError,
    )
  }

  // Act / Assert — ENOENT and ENOTDIR still treat the candidate as absent and climb to parent package
  const plannerMissing = await loadPlannerWithStat(async (candidate) => {
    if (candidate === nestedPackage) throw notDirError
    if (candidate === '/virtual/repo/packages/package.json')
      return { isFile: () => true }
    throw missingError
  })
  const resolvedFolder = await plannerMissing.findNodeNativeTestWorkingFolder(
    root,
    nestedTestFile,
  )
  assert.equal(resolvedFolder, '/virtual/repo/packages')
})

test('nodeNativeTestReporter recovers bootstrap CallSite locations and isSuite/hasChildren when Node 24 events omit testId and parentId', async (context) => {
  // Arrange — synthetic Node 24 stream without testId/parentId using a strict one-shot bootstrap registry
  const dir = await createTempRepo(context, 'codebook-reporter-no-testid-')
  const testFile = await writeRepoFile(
    dir,
    'scripts/nested.test.mjs',
    'export {}\n',
  )
  const bootstrapFile = '/virtual/extension/dist/nodeNativeTestBootstrap.js'
  const reporterPath = resolve(__dirname, '../nodeNativeTestReporter.js')
  const reporter = (await import(pathToFileURL(reporterPath).href)).default as (
    source: AsyncIterable<{ type: string; data?: Record<string, unknown> }>,
  ) => AsyncGenerator<string, void, undefined>

  const consumeCounts = new Map<string, number>()
  const runStreamWithRegistry = async (
    callSites: Map<string, NodeNativeCallSite[]>,
    events: Array<{ type: string; data?: Record<string, unknown> }>,
  ): Promise<Record<string, unknown>[]> => {
    const previousDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      NODE_NATIVE_TEST_CALLSITE_SYMBOL,
    )
    const registry: NodeNativeCallSiteRegistry = {
      isBootstrapFile: (file) => file === bootstrapFile,
      consume: (titlePath) => {
        const key = JSON.stringify(titlePath)
        consumeCounts.set(key, (consumeCounts.get(key) ?? 0) + 1)
        const queue = callSites.get(key)
        return queue?.shift()
      },
      consumeHookFailure: () => undefined,
    }
    Reflect.set(globalThis, NODE_NATIVE_TEST_CALLSITE_SYMBOL, registry)
    try {
      async function* stream() {
        for (const event of events) yield event
      }
      const lines: string[] = []
      for await (const chunk of reporter(stream())) lines.push(chunk)
      return lines.map((line) => JSON.parse(line) as Record<string, unknown>)
    } finally {
      if (previousDescriptor)
        Object.defineProperty(
          globalThis,
          NODE_NATIVE_TEST_CALLSITE_SYMBOL,
          previousDescriptor,
        )
      else Reflect.deleteProperty(globalThis, NODE_NATIVE_TEST_CALLSITE_SYMBOL)
    }
  }

  // Act — passing nested describe('A') > it('B') stream without testId/parentId
  const passRecords = await runStreamWithRegistry(
    new Map<string, NodeNativeCallSite[]>([
      ['["A"]', [{ file: testFile, line: 5, column: 1 }]],
      ['["A","B"]', [{ file: testFile, line: 6, column: 3 }]],
    ]),
    [
      {
        type: 'test:enqueue',
        data: {
          name: 'A',
          nesting: 0,
          type: 'suite',
          file: bootstrapFile,
          line: 90,
          column: 1,
        },
      },
      {
        type: 'test:enqueue',
        data: {
          name: 'B',
          nesting: 1,
          type: 'test',
          file: bootstrapFile,
          line: 91,
          column: 1,
        },
      },
      {
        type: 'test:complete',
        data: {
          name: 'B',
          nesting: 1,
          details: { type: 'test', passed: true },
          file: bootstrapFile,
          line: 91,
          column: 1,
        },
      },
      {
        type: 'test:start',
        data: {
          name: 'A',
          nesting: 0,
          file: bootstrapFile,
          line: 90,
          column: 1,
        },
      },
      {
        type: 'test:start',
        data: {
          name: 'B',
          nesting: 1,
          file: bootstrapFile,
          line: 91,
          column: 1,
        },
      },
      {
        type: 'test:pass',
        data: {
          name: 'B',
          nesting: 1,
          details: { type: 'test' },
          file: bootstrapFile,
          line: 91,
          column: 1,
        },
      },
      {
        type: 'test:complete',
        data: {
          name: 'A',
          nesting: 0,
          details: { type: 'suite', passed: true },
          file: bootstrapFile,
          line: 90,
          column: 1,
        },
      },
      {
        type: 'test:pass',
        data: {
          name: 'A',
          nesting: 0,
          details: { type: 'suite' },
          file: bootstrapFile,
          line: 90,
          column: 1,
        },
      },
      {
        type: 'test:summary',
        data: {
          success: true,
          counts: {
            tests: 1,
            failed: 0,
            passed: 1,
            cancelled: 0,
            skipped: 0,
            todo: 0,
            topLevel: 1,
            suites: 1,
          },
        },
      },
    ],
  )
  const passReportFile = join(dir, 'idless-pass.ndjson')
  await writeFile(
    passReportFile,
    `${passRecords.map((record) => JSON.stringify(record)).join('\n')}\n`,
  )
  const passVerdict = await verifyNodeNativeTestResult({
    reportFile: passReportFile,
    testFile,
    citedFile: 'scripts/nested.test.mjs',
    testTitles: ['A', 'B'],
  })

  // Assert — registry consumed once per node; exact file/line/column, isSuite, hasChildren preserved
  assert.equal(consumeCounts.get('["A"]'), 1)
  assert.equal(consumeCounts.get('["A","B"]'), 1)
  assert.equal(passVerdict, 'passed')
  const suiteStart = passRecords.find(
    (record) => record.type === 'test:start' && record.name === 'A',
  )
  const leafStart = passRecords.find(
    (record) => record.type === 'test:start' && record.name === 'B',
  )
  const leafPass = passRecords.find(
    (record) => record.type === 'test:pass' && record.name === 'B',
  )
  const suitePass = passRecords.find(
    (record) => record.type === 'test:pass' && record.name === 'A',
  )
  assert.deepEqual(suiteStart, {
    type: 'test:start',
    name: 'A',
    nesting: 0,
    titlePath: ['A'],
    isSuite: true,
    file: testFile,
    line: 5,
    column: 1,
  })
  assert.deepEqual(leafStart, {
    type: 'test:start',
    name: 'B',
    nesting: 1,
    titlePath: ['A', 'B'],
    isSuite: false,
    file: testFile,
    line: 6,
    column: 3,
  })
  assert.deepEqual(leafPass, {
    type: 'test:pass',
    name: 'B',
    nesting: 1,
    titlePath: ['A', 'B'],
    isSuite: false,
    hasChildren: false,
    file: testFile,
    line: 6,
    column: 3,
  })
  assert.deepEqual(suitePass, {
    type: 'test:pass',
    name: 'A',
    nesting: 0,
    titlePath: ['A'],
    isSuite: true,
    hasChildren: true,
    file: testFile,
    line: 5,
    column: 1,
  })

  // Act — id-less stream where test:enqueue omits type:'suite' and test:fail updates isSuite from payload
  const failRecords = await runStreamWithRegistry(
    new Map<string, NodeNativeCallSite[]>([
      ['["A"]', [{ file: testFile, line: 10, column: 1 }]],
      ['["A","B"]', [{ file: testFile, line: 11, column: 3 }]],
    ]),
    [
      {
        type: 'test:enqueue',
        data: { name: 'A', nesting: 0, file: bootstrapFile },
      },
      {
        type: 'test:enqueue',
        data: { name: 'B', nesting: 1, file: bootstrapFile },
      },
      {
        type: 'test:start',
        data: { name: 'A', nesting: 0, file: bootstrapFile },
      },
      {
        type: 'test:start',
        data: { name: 'B', nesting: 1, file: bootstrapFile },
      },
      {
        type: 'test:fail',
        data: {
          name: 'B',
          nesting: 1,
          details: { type: 'test', error: { failureType: 'testCodeFailure' } },
          file: bootstrapFile,
        },
      },
      {
        type: 'test:fail',
        data: {
          name: 'A',
          nesting: 0,
          details: { type: 'suite', error: { failureType: 'subtestsFailed' } },
          file: bootstrapFile,
        },
      },
      {
        type: 'test:summary',
        data: {
          success: false,
          counts: {
            tests: 1,
            failed: 1,
            passed: 0,
            cancelled: 0,
            skipped: 0,
            todo: 0,
            topLevel: 1,
            suites: 1,
          },
        },
      },
    ],
  )
  const failReportFile = join(dir, 'idless-fail.ndjson')
  await writeFile(
    failReportFile,
    `${failRecords.map((record) => JSON.stringify(record)).join('\n')}\n`,
  )
  const failVerdict = await verifyNodeNativeTestResult({
    reportFile: failReportFile,
    testFile,
    citedFile: 'scripts/nested.test.mjs',
    testTitles: ['A', 'B'],
  })

  // Assert — suite test:fail promotes isSuite from details.type and retains recovered CallSite + hasChildren
  assert.equal(failVerdict, 'failed')
  const suiteFail = failRecords.find(
    (record) => record.type === 'test:fail' && record.name === 'A',
  )
  assert.equal(suiteFail?.isSuite, true)
  assert.equal(suiteFail?.hasChildren, true)
  assert.equal(suiteFail?.file, testFile)
  assert.equal(suiteFail?.line, 10)
})

test(
  'launchNodeTest masks private report directory and file paths for node-native when process.report commandLine prints them',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context, 'codebook-mask-report-')
    const testText = [
      "import { it } from 'node:test'",
      "it('prints diagnostic commandLine', () => {",
      '  const commandLine = process.report.getReport().header.commandLine ?? []',
      "  console.log('cmd:' + JSON.stringify(commandLine))",
      '})',
      '',
    ].join('\n')
    await writeRepoFile(root, 'scripts/report-mask.test.mjs', testText)
    const canonicalTestFile = await realpath(
      join(root, 'scripts/report-mask.test.mjs'),
    )
    const configuration = buildNodeNativeConfig({
      testFile: 'scripts/report-mask.test.mjs',
      testText,
      sourceFile: 'scripts/report-mask.test.mjs',
      sourceText: testText,
      line: 3,
      testTitles: ['prints diagnostic commandLine'],
    })
    const plan = await planNodeNativeTestExecution({
      root,
      testFile: canonicalTestFile,
    })
    const launch = await prepareNodeNativeTestLaunch(root, configuration, plan)
    context.after(() => removeTestFolder(launch.report.directory))

    const delivered: NodeTestOutputEvent[] = []
    let activeCdp: Cdp | undefined
    let waitingForDisconnect = false
    const owned = await launchNodeTest(
      {
        ...launch,
        onDebuggerDisconnectNotice: () => {
          waitingForDisconnect = true
          activeCdp?.close()
        },
      },
      process.execPath,
      () => undefined,
      (event) => {
        delivered.push(event)
      },
    )
    endProcessesAfter(
      context,
      () => (owned.processGroup === undefined ? [] : [owned.processGroup]),
      { group: true },
    )
    context.after(async () => {
      await owned.close().catch(() => undefined)
    })

    // Act
    const result = await runInspectBrkToCompletion(context, owned, (cdp) => {
      activeCdp = cdp
      if (waitingForDisconnect) cdp.close()
    })
    const combinedDelivered = delivered.map((event) => event.text).join('')

    // Assert — neither captured tail nor delivered output events leak report directory or report file, and delivered stream carries masked diagnostic line
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(result.output.includes(launch.report.file), false)
    assert.equal(result.output.includes(launch.report.directory), false)
    assert.equal(combinedDelivered.includes(launch.report.file), false)
    assert.equal(combinedDelivered.includes(launch.report.directory), false)
    assert.match(result.output, /--test-reporter-destination=\[masked\]/)
    assert.match(combinedDelivered, /cmd:/)
    assert.match(combinedDelivered, /--test-reporter-destination=\[masked\]/)
  },
)

test('prepareNodeNativeTestLaunch removes the newly created temporary report directory when chmod fails', async (context) => {
  // Arrange
  const root = await createTempRepo(context, 'codebook-chmod-cleanup-')
  const testText = "import { it } from 'node:test'\nit('ok', () => {})\n"
  const canonicalTestFile = await writeRepoFile(
    root,
    'scripts/ok.test.mjs',
    testText,
  )
  await writeRepoFile(root, 'package.json', '{"name":"chmod-cleanup"}\n')
  const configuration = buildNodeNativeConfig({
    testFile: 'scripts/ok.test.mjs',
    testText,
    sourceFile: 'scripts/ok.test.mjs',
    sourceText: testText,
    line: 2,
    testTitles: ['ok'],
  })
  const plan = await planNodeNativeTestExecution({
    root,
    testFile: canonicalTestFile,
  })

  let createdReportDirectory: string | undefined
  const chmodError = Object.assign(new Error('chmod refused'), {
    code: 'EPERM',
  })
  const prepareModule = await loadModule<
    typeof prepareNodeNativeTestLaunchModule
  >(resolve(__dirname, '../utils/prepareNodeNativeTestLaunch.js'), {
    'node:fs/promises': {
      mkdtemp: async (prefix: string) => {
        createdReportDirectory = await mkdtemp(prefix)
        return createdReportDirectory
      },
      chmod: async () => {
        throw chmodError
      },
      readFile,
      rm,
    },
  })
  context.after(async () => {
    if (createdReportDirectory)
      await removeTestFolder(createdReportDirectory).catch(() => undefined)
  })

  // Act / Assert — chmod failure propagates AND removes the created temp report directory
  await assert.rejects(
    prepareModule.prepareNodeNativeTestLaunch(root, configuration, plan),
    (error: unknown) => error === chmodError,
  )
  assert.ok(createdReportDirectory, 'expected mkdtemp to create a directory')
  await assert.rejects(stat(createdReportDirectory), { code: 'ENOENT' })
})

test(
  'real Node 24 callback with length >= 3 stays synchronous instead of waiting for an uncalled done callback',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const testText = [
      "import assert from 'node:assert/strict'",
      "import { it } from 'node:test'",
      "it('picked', function check(t, unused, alsoUnused) {",
      "  const observedName = t.name + String(unused ?? '') + String(alsoUnused ?? '')",
      "  assert.equal(observedName, 'picked')",
      '})',
      '',
    ].join('\n')
    const testPath = await writeRepoFile(
      root,
      'scripts/arity3.test.mjs',
      testText,
    )
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/arity3.test.mjs',
        testText,
        testTitles: ['picked'],
        line: 5,
      })

    // Act
    const { observations, result } = await captureCdpWindowObservations(
      context,
      owned,
      launch,
      bindCdpForDisconnect,
      testPath,
      5,
      'observedName',
    )
    const verdict = await verifyNodeNativeTestResult({
      reportFile: launch.report.file,
      testFile: launch.testFile,
      citedFile: 'scripts/arity3.test.mjs',
      testTitles: ['picked'],
    })

    // Assert
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(verdict, 'passed')
    assert.equal(observations.length, 1)
    assert.equal(observations[0]?.frameValue, 'picked')
    assert.equal(observations[0]?.window.phase, 'test')
    assert.deepEqual(observations[0]?.window.titlePath, ['picked'])
  },
)

test(
  'real Node 24 bootstrap reads custom thenable .then getter only once so one-shot getters settle cleanly',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const testText = [
      "import assert from 'node:assert/strict'",
      "import { it } from 'node:test'",
      'let thenReads = 0',
      "it('one-shot thenable', () => {",
      '  return {',
      '    get then() {',
      '      thenReads += 1',
      "      if (thenReads > 1) throw new Error('then read twice')",
      '      return (resolve) => setTimeout(() => { resolve(undefined) }, 5)',
      '    },',
      '  }',
      '})',
      '',
    ].join('\n')
    await writeRepoFile(root, 'scripts/thenable.test.mjs', testText)
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/thenable.test.mjs',
        testText,
        testTitles: ['one-shot thenable'],
        line: 9,
      })

    // Act
    const result = await runInspectBrkToCompletion(
      context,
      owned,
      bindCdpForDisconnect,
    )
    const verdict = await verifyNodeNativeTestResult({
      reportFile: launch.report.file,
      testFile: launch.testFile,
      citedFile: 'scripts/thenable.test.mjs',
      testTitles: ['one-shot thenable'],
    })

    // Assert
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(verdict, 'passed')
  },
)

test(
  'real Node 24 without getTestContext() marks untracked process.getBuiltinModule("node:test") pauses as untracked',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange — delete getTestContext on the built-in node:test module to simulate Node 24.0–24.18.
    const root = await createTempRepo(context)
    const testText = [
      'const builtinTest = process.getBuiltinModule("node:test")',
      'delete builtinTest.getTestContext',
      'function touch(label) {',
      '  return label',
      '}',
      "builtinTest.it('bypassed-no-ctx', () => {",
      "  touch('inside-bypass-24-18')",
      '})',
      '',
    ].join('\n')
    const testPath = await writeRepoFile(
      root,
      'scripts/bypass-no-ctx.test.mjs',
      testText,
    )
    const { launch, owned, bindCdpForDisconnect } =
      await launchRealNodeNativeTest(context, {
        root,
        testFile: 'scripts/bypass-no-ctx.test.mjs',
        testText,
        testTitles: ['bypassed-no-ctx'],
        line: 4,
      })

    // Act
    const { observations, result } = await captureCdpWindowObservations(
      context,
      owned,
      launch,
      bindCdpForDisconnect,
      testPath,
      4,
      'label',
    )

    // Assert
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(observations.length, 1)
    assert.equal(observations[0]?.frameValue, 'inside-bypass-24-18')
    assert.equal(observations[0]?.window.registrationsCount, 0)
    assert.equal(observations[0]?.window.untracked, true)
  },
)

test('launchNodeTest aborts before spawn when signal cancels during async inspector port reservation', async (context) => {
  // Arrange
  const root = await createTempRepo(context, 'codebook-launch-abort-')
  const testText = "import { it } from 'node:test'\nit('ok', () => {})\n"
  const canonicalTestFile = await writeRepoFile(
    root,
    'scripts/ok.test.mjs',
    testText,
  )
  await writeRepoFile(root, 'package.json', '{"name":"abort-check"}\n')
  const configuration = buildNodeNativeConfig({
    testFile: 'scripts/ok.test.mjs',
    testText,
    sourceFile: 'scripts/ok.test.mjs',
    sourceText: testText,
    line: 2,
    testTitles: ['ok'],
  })
  const plan = await planNodeNativeTestExecution({
    root,
    testFile: canonicalTestFile,
  })
  const launch = await prepareNodeNativeTestLaunch(root, configuration, plan)
  context.after(() => removeTestFolder(launch.report.directory))

  const controller = new AbortController()
  let spawnCalls = 0
  const launchModule = await loadModule<typeof LaunchNodeTestModule>(
    resolve(__dirname, '../utils/launchNodeTest.js'),
    {
      'node:child_process': {
        spawn: () => {
          spawnCalls += 1
          throw new Error('spawn must never run after cancellation')
        },
      },
      'node:net': {
        createServer: () => ({
          once: () => undefined,
          listen: (_port: number, _host: string, cb: () => void): void => {
            controller.abort(new Error('stopped during port reservation'))
            queueMicrotask(cb)
          },
          address: () => ({ port: 54321 }),
          close: (cb: (err?: Error) => void): void => {
            queueMicrotask(() => cb())
          },
        }),
      },
    },
  )

  // Act / Assert
  await assert.rejects(
    launchModule.launchNodeTest(
      launch,
      process.execPath,
      () => undefined,
      undefined,
      controller.signal,
    ),
    { message: 'stopped during port reservation' },
  )
  assert.equal(spawnCalls, 0)
})
