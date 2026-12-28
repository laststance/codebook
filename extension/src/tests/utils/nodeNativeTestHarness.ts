// Fixtures of the `node-native` test files (`nodeNativeTest*.test.ts`): real `node --test` processes read over CDP, and an owned run over a stand-in debugger.
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import {
  nodeTestConfigSchema,
  type NodeTestConfiguration,
} from '../../nodeTestConfigSchemas'
import {
  NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION,
  nodeNativeTestWindowExpression,
  type NodeNativeTestWindow,
} from '../../nodeTestNativeConstants'
import type * as OwnedNodeTestRunModule from '../../ownedNodeTestRun'
import type { PackageTestRunner } from '../../packageTestRunnerConstants'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import { Cdp } from '../../runtimeSupport/cdp'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { escapeRegExp } from '../../utils/escapeRegExp'
import type * as InspectNodeTestVariablesModule from '../../utils/inspectNodeTestVariables'
import { launchNodeTest } from '../../utils/launchNodeTest'
import {
  planNodeNativeTestExecution,
  type NodeNativeTestExecutionPlan,
} from '../../utils/planNodeNativeTestExecution'
import type { PackageTestExecutionPlan } from '../../utils/planPackageTestExecution'
import * as prepareNodeNativeTestLaunchModule from '../../utils/prepareNodeNativeTestLaunch'
import {
  buildNodeNativeTestArgs,
  prepareNodeNativeTestLaunch,
  type PreparedNodeNativeTestLaunch,
} from '../../utils/prepareNodeNativeTestLaunch'
import * as preparePackageTestLaunchModule from '../../utils/preparePackageTestLaunch'
import type { PreparedPackageTestLaunch } from '../../utils/preparePackageTestLaunch'

import { endProcessesAfter } from './endProcessesAfter'
import { loadModule } from './loadModule'
import { nodeTestHistoryHeader } from './nodeTestHistoryFixture'
import { removeTestFolder } from './removeTestFolder'

/** Maximum timeout for real Node 24 subprocess + CDP cases. */
export const NODE_CASE_TIMEOUT_MS = 45_000
/** Wait timeout for individual inspector/pause/exit transitions. */
export const NODE_STEP_TIMEOUT_MS = 15_000
export const WORKSPACE_KEY = sha256('node-native-test-workspace')
export const OWNED_BREAKPOINT_ID = 11

/**
 * Creates a disposable canonical repository root removed after the test completes.
 *
 * @param context - Test context owning cleanup.
 * @param prefix - Temp folder prefix.
 * @returns Canonical real path of the new repository root.
 * @example const root = await createTempRepo(context)
 */
export async function createTempRepo(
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
export async function writeRepoFile(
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
export function buildNodeNativeConfig(options: {
  testFile: string
  testText: string
  sourceFile: string
  sourceText: string
  line: number
  column?: number
  testTitles: string[]
  nodeOptions?: NodeTestConfiguration['nodeOptions']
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
    ...(options.nodeOptions === undefined
      ? {}
      : { nodeOptions: options.nodeOptions }),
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
export async function launchRealNodeNativeTest(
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
    nodeOptions?: NodeTestConfiguration['nodeOptions']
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
    ...(options.nodeOptions === undefined
      ? {}
      : { nodeOptions: options.nodeOptions }),
  })
  const canonicalTestFile = await realpath(join(options.root, options.testFile))
  const plan = await planNodeNativeTestExecution({
    root: options.root,
    testFile: canonicalTestFile,
    ...(options.nodeOptions === undefined
      ? {}
      : {
          nodeOptions: {
            declared: options.nodeOptions,
            readNode: async () => process.execPath,
          },
        }),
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
export async function runInspectBrkToCompletion(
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
export async function captureCdpWindowObservations(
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
export function nodeNativeHistoryHeader() {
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
 * @param windowAnswers - Ordered answers returned to `Runtime.evaluate(nodeNativeTestWindowExpression(...))`; a function is called with the harness's events and gives the answer.
 * @param verifyOutcome - Outcome returned by mocked `verifyNodeNativeTestResult`.
 * @returns The `OwnedNodeTestRun`, recorded journal events, and total DAP `continue` calls.
 * @example const { run, events } = await createMockedNodeNativeRun(context, [beforeEachWindow, testWindow])
 */
export async function createMockedNodeNativeRun(
  context: TestContext,
  windowAnswers: unknown[],
  verifyOutcome: 'passed' | 'failed' = 'passed',
  options: {
    extraStackFrames?: DebugProtocol.StackFrame[]
    exitBeforeFirstStop?: boolean
    verifyError?: Error
    rejectLivenessProbe?: boolean
    /** Runs the same test as a Jest or Mocha run, whose process Codebook follows in the same way. */
    packageRunner?: PackageTestRunner
    /** What the stop's declared inspections read, and the debugger's state saved with them; nothing by default. */
    captured?: {
      inspected: Awaited<
        ReturnType<
          typeof InspectNodeTestVariablesModule.inspectNodeTestVariables
        >
      >
      snapshot: ReplayDebugSnapshot
    }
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
  const { packageRunner } = options
  const packageLaunch: PreparedPackageTestLaunch | undefined =
    packageRunner && {
      ...launch,
      runner: packageRunner,
      execution: {
        runner: packageRunner,
        runnerVersion: '30.1.0',
        workingFolder: '.',
      },
      environment: {},
      readFiles: [],
    }
  const events: Array<{ type: string; detail: unknown }> = []
  let attached: vscode.DebugConfiguration | undefined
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
        attached = configuration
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
    resolve(__dirname, '../../ownedNodeTestRun.js'),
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
      './utils/preparePackageTestLaunch': {
        ...preparePackageTestLaunchModule,
        preparePackageTestLaunch: async () => packageLaunch,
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
                return {
                  result: {
                    type: 'object',
                    value:
                      typeof answer === 'function'
                        ? answer({ emitContinued, emitStop })
                        : answer,
                  },
                }
              }
              if (options.rejectLivenessProbe && parameters.expression === '1')
                throw new Error('Cannot find context with specified id')
              return { result: { type: 'undefined' } }
            },
          },
        }),
      },
      './utils/inspectNodeTestVariables': {
        inspectNodeTestVariables: async () =>
          options.captured?.inspected ?? {
            variables: [],
            facts: [],
            unavailable: [],
          },
      },
      './utils/captureReplayDebugSnapshot': {
        captureReplayDebugSnapshot: async (input: {
          stack: DebugProtocol.StackTraceResponse['body']
        }) => {
          capturedSnapshotStack = input.stack
          return (
            options.captured?.snapshot ?? {
              version: 1,
              frames: [],
              variables: [],
              limitations: [],
            }
          )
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
  const plan: NodeNativeTestExecutionPlan | PackageTestExecutionPlan =
    packageLaunch
      ? {
          runner: packageLaunch.runner,
          workingFolder: directory,
          testFile,
          nodeArguments: [],
          command: [],
          environment: {},
          runnerModule: '',
          readFiles: [],
          summary: packageLaunch.execution,
        }
      : {
          runner: 'node-native',
          workingFolder: directory,
          testPath: './scripts/compute.test.mts',
          testFile,
          summary: { runner: 'node-native', workingFolder: '.' },
        }
  const run = new module.OwnedNodeTestRun(
    directory,
    packageRunner
      ? { ...configuration, adapter: packageRunner }
      : configuration,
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
    getAttachedConfiguration: () => attached,
    getContinueCount: () => continueCount,
    getCdpClosed: () => cdpClosed,
    getStopDebuggingCalls: () => [...stopDebuggingCalls],
    getCapturedSnapshotStack: () => capturedSnapshotStack,
    getRequestedStackLevels: () => [...requestedStackLevels],
    emitContinued,
    fireDisconnectNotice: () => disconnectNoticeCallback?.(),
  }
}
