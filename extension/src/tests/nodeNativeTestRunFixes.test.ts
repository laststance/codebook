import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import type * as vscode from 'vscode'

import { nodeTestConfigSchema } from '../nodeTestConfigSchemas'
import type * as OwnedNodeTestRunModule from '../ownedNodeTestRun'
import { CdpRequestTimeoutError } from '../runtimeSupport/utils/cdpRequestTimeoutError'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { NodeNativeTestExecutionPlan } from '../utils/planNodeNativeTestExecution'
import * as prepareNodeNativeTestLaunchModule from '../utils/prepareNodeNativeTestLaunch'
import {
  buildNodeNativeTestArgs,
  type PreparedNodeNativeTestLaunch,
} from '../utils/prepareNodeNativeTestLaunch'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

const OWNED_BREAKPOINT_ID = 17
const TEST_WINDOW_TOKEN = 'cd34'.repeat(8)

/** Yields one event-loop turn so settled probe microtasks and `finally` blocks run deterministically without fixed sleeps. */
const flushAsyncTurn = (): Promise<void> =>
  new Promise((resolveTurn) => setImmediate(resolveTurn))

type PauseSpec = {
  reason?: string
  hitBreakpointIds?: number[]
  windowAnswer?: unknown
  windowError?: Error | ((workspace: string) => Error)
  onWindowRead?: () => Promise<void> | void
}

type HarnessOptions = {
  pauses: PauseSpec[]
  learnerBreakpointLines?: number[]
  onDisconnectProbe?: () => Promise<unknown>
  onInspectorEndpoint?: (fireNotice: () => void) => Promise<void> | void
}

/**
 * Builds an isolated mocked `OwnedNodeTestRun` harness for `adapter: "node-native"` regression tests (disconnect-notice liveness probing, id-less learner breakpoint preservation, stale-pause window attribution, and error sanitization).
 *
 * @param context - Test context owning temp-directory cleanup.
 * @param options - Ordered pause specs, optional learner breakpoints, and CDP probe hooks.
 * @returns The `OwnedNodeTestRun` plus event, CDP, and session-control helpers.
 * @example const harness = await createNativeRunHarness(context, { pauses: [...] })
 */
async function createNativeRunHarness(
  context: TestContext,
  options: HarnessOptions,
) {
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-native-fix-')),
  )
  const reportDirectory = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-native-fix-report-')),
  )
  context.after(() => removeTestFolder(workspace))
  context.after(() => removeTestFolder(reportDirectory))

  const sourceText =
    'export function doubleValue(n: number): number {\n  const out = n * 2\n  return out\n}\n'
  const testText =
    "import { describe, it } from 'node:test'\nimport { doubleValue } from '../src/double.mts'\ndescribe('A', () => { it('B', () => { doubleValue(3) }) })\n"
  const sourceFile = join(workspace, 'src/double.mts')
  const testFile = join(workspace, 'scripts/double.test.mts')
  await mkdir(dirname(sourceFile), { recursive: true })
  await mkdir(dirname(testFile), { recursive: true })
  await writeFile(sourceFile, sourceText)
  await writeFile(testFile, testText)
  await writeFile(join(workspace, 'package.json'), '{"name":"fix-demo"}\n')

  const stop = {
    path: 'src/double.mts',
    hash: sha256(sourceText),
    line: 2,
    column: 3,
  }
  const testTitles = ['A', 'B']
  const reportFile = join(reportDirectory, 'report.ndjson')
  const launch: PreparedNodeNativeTestLaunch = {
    runner: 'node-native',
    workspace,
    workingFolder: workspace,
    execution: { runner: 'node-native', workingFolder: '.' },
    testFile,
    testTitles,
    stops: [{ file: sourceFile, source: stop, inspections: [] }],
    args: buildNodeNativeTestArgs(
      './scripts/double.test.mts',
      testTitles,
      reportFile,
    ),
    report: { directory: reportDirectory, file: reportFile },
    windowToken: TEST_WINDOW_TOKEN,
  }

  const events: Array<{ type: string; detail: unknown }> = []
  let trackerFactory: vscode.DebugAdapterTrackerFactory | undefined
  let tracker: vscode.DebugAdapterTracker | undefined
  let disconnectNoticeCallback: (() => void) | undefined
  let nextPauseIndex = 0
  let nextWindowIndex = 0
  let continueCount = 0
  let cdpClosedCount = 0
  let disconnectProbeCount = 0
  let activeProbeHandler = options.onDisconnectProbe
  const stopDebuggingCalls: string[] = []

  class FakeSourceBreakpoint {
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

  const editorBreakpoints: FakeSourceBreakpoint[] = (
    options.learnerBreakpointLines ?? []
  ).map(
    (line, idx) =>
      new FakeSourceBreakpoint(`learner-bp-${idx}`, {
        uri: { fsPath: sourceFile },
        range: { start: { line: line - 1, character: 0 } },
      }),
  )

  const emitContinued = (): void => {
    tracker?.onDidSendMessage?.({
      type: 'event',
      event: 'continued',
      body: { threadId: 1 },
    })
  }
  const emitNextPause = (): void => {
    const spec = options.pauses[nextPauseIndex]
    if (!spec) return
    nextPauseIndex += 1
    tracker?.onDidSendMessage?.({
      type: 'event',
      event: 'stopped',
      body: {
        threadId: 1,
        reason: spec.reason ?? 'breakpoint',
        ...(spec.hitBreakpointIds !== undefined
          ? { hitBreakpointIds: spec.hitBreakpointIds }
          : {}),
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

  const rootSession = {
    id: 'owned-native-root',
    type: 'pwa-node',
    name: '',
    parentSession: undefined,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    customRequest: (): Promise<never> => new Promise(() => {}),
  }
  const childSession = {
    id: 'owned-native-child',
    type: 'pwa-node',
    name: '',
    parentSession: rootSession,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    async customRequest(command: string): Promise<unknown> {
      if (command === 'continue') {
        continueCount += 1
        emitContinued()
        queueMicrotask(emitNextPause)
        return {}
      }
      if (command === 'stackTrace')
        return {
          stackFrames: [
            {
              id: 1,
              name: 'doubleValue',
              line: stop.line,
              column: stop.column,
              source: { path: sourceFile },
            },
          ],
          totalFrames: 1,
        }
      if (command === 'scopes')
        return {
          scopes: [{ name: 'Local', variablesReference: 1, expensive: false }],
        }
      throw new Error(`Unexpected DAP request ${command}`)
    },
  }

  class FakeOwnedBreakpoint {
    readonly breakpoint = { id: 'owned-bp-fix' }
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
  class FakeOutputTerminal {
    readonly terminal = { name: 'Codebook · Test output' }
    async ready(): Promise<void> {}
    write(): void {}
    reveal(): void {}
    dispose(): void {}
  }

  const editor = {
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    SourceBreakpoint: FakeSourceBreakpoint,
    workspace: { getWorkspaceFolder: () => undefined, textDocuments: [] },
    debug: {
      get breakpoints() {
        return editorBreakpoints
      },
      registerDebugAdapterTrackerFactory(
        _type: string,
        factory: vscode.DebugAdapterTrackerFactory,
      ) {
        trackerFactory = factory
        return { dispose: () => undefined }
      },
      onDidTerminateDebugSession() {
        return { dispose: () => undefined }
      },
      async startDebugging(
        _folder: unknown,
        configuration: vscode.DebugConfiguration,
      ) {
        for (const each of [rootSession, childSession])
          each.configuration = {
            ...each.configuration,
            name: configuration.name,
          }
        await trackerFactory?.createDebugAdapterTracker(
          rootSession as unknown as vscode.DebugSession,
        )
        tracker =
          (await trackerFactory?.createDebugAdapterTracker(
            childSession as unknown as vscode.DebugSession,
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
        OwnedRepositoryBreakpoint: FakeOwnedBreakpoint,
        OwnedBreakpointMovedError: class extends Error {},
      },
      './nodeTestOutputTerminal': {
        NodeTestOutputTerminal: FakeOutputTerminal,
      },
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
            processGroup: 8383,
            inspectorEndpoint: async () => {
              await options.onInspectorEndpoint?.(() =>
                disconnectNoticeCallback?.(),
              )
              return 'ws://127.0.0.1:52199/native'
            },
            elapsedMs: () => 15,
            output: () => 'ok 1 - B\n',
            async result() {
              return { exitCode: 0, signal: null, output: 'ok 1 - B\n' }
            },
            async waitForExit() {
              return { exitCode: 0, signal: null }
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
            pid: 8383,
            processGroup: 8383,
            workspace: workingDirectory,
          },
          cdp: {
            close(): void {
              cdpClosedCount += 1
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
                const spec = options.pauses[nextWindowIndex]
                nextWindowIndex += 1
                await spec?.onWindowRead?.()
                if (spec?.windowError)
                  throw typeof spec.windowError === 'function'
                    ? spec.windowError(workspace)
                    : spec.windowError
                return { result: { type: 'object', value: spec?.windowAnswer } }
              }
              if (parameters.expression === '1') {
                disconnectProbeCount += 1
                if (activeProbeHandler) return activeProbeHandler()
                return { result: { type: 'number', value: 1 } }
              }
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
        captureReplayDebugSnapshot: async () => ({
          version: 1,
          frames: [],
          variables: [],
          limitations: [],
        }),
      },
      './utils/verifyNodeNativeTestResult': {
        verifyNodeNativeTestResult: async () => 'passed',
      },
    },
  )

  const configuration = nodeTestConfigSchema.parse({
    version: 1,
    adapter: 'node-native',
    book: {
      bookId: 'native-fix-study',
      revision: 1,
      nodeId: 'step-1',
      anchorIndex: 0,
    },
    testFile: 'scripts/double.test.mts',
    testHash: sha256(testText),
    testTitles,
    source: stop,
    inspections: [{ path: 'out', mode: 'value', required: true }],
  })
  const plan: NodeNativeTestExecutionPlan = {
    runner: 'node-native',
    workingFolder: workspace,
    testPath: './scripts/double.test.mts',
    testFile,
    summary: { runner: 'node-native', workingFolder: '.' },
  }
  const run = new module.OwnedNodeTestRun(
    workspace,
    configuration,
    process.execPath,
    (type, detail) => {
      events.push({
        type,
        detail:
          detail === undefined ? undefined : JSON.parse(JSON.stringify(detail)),
      })
    },
    [{ path: stop.path, hash: stop.hash, text: sourceText, lineCount: 4 }],
    plan,
  )

  return {
    run,
    workspace,
    events,
    clearLearnerBreakpoints: (): void => {
      editorBreakpoints.length = 0
    },
    setDisconnectProbeHandler: (handler: () => Promise<unknown>): void => {
      activeProbeHandler = handler
    },
    emitContinued,
    emitNextPause,
    fireDisconnectNotice: () => disconnectNoticeCallback?.(),
    getContinueCount: () => continueCount,
    getCdpClosedCount: () => cdpClosedCount,
    getDisconnectProbeCount: () => disconnectProbeCount,
    getStopDebuggingCalls: () => [...stopDebuggingCalls],
  }
}

test('disconnect notice skips before bind, while paused, and while V8 context is live without latching, then detaches once when context has ended', async (context) => {
  // Arrange
  let earlyNoticeFired = false
  const harness = await createNativeRunHarness(context, {
    onInspectorEndpoint: (fireNotice) => {
      // Notice arrives before bound/active are populated (Case a).
      fireNotice()
      earlyNoticeFired = true
    },
    pauses: [
      {
        hitBreakpointIds: [OWNED_BREAKPOINT_ID],
        windowAnswer: {
          phase: 'test',
          titlePath: ['A', 'B'],
          registrationsCount: 2,
          testsEntered: 1,
          untracked: false,
        },
      },
    ],
  })

  // Act — 1) Notice before bind + notice while paused at stop 1
  await harness.run.prepare()
  assert.equal(earlyNoticeFired, true)
  harness.fireDisconnectNotice()
  await flushAsyncTurn()

  // Assert — still paused: zero CDP probes, zero detaches
  assert.equal(harness.getDisconnectProbeCount(), 0)
  assert.equal(harness.getCdpClosedCount(), 0)
  assert.deepEqual(harness.getStopDebuggingCalls(), [])

  // Act — 2) Unpaused but live V8 context (spurious stderr line resolves `1`)
  harness.emitContinued()
  harness.fireDisconnectNotice()
  await waitUntil(
    () => harness.getDisconnectProbeCount() === 1,
    'live V8 liveness probe',
    2_000,
  )
  await flushAsyncTurn()

  // Assert — live context must neither detach nor latch detachedForDisconnectNotice
  assert.equal(harness.getCdpClosedCount(), 0)
  assert.deepEqual(harness.getStopDebuggingCalls(), [])

  // Act — 3) Genuine Node 24 disconnect wait (probe rejects) with two concurrent notices
  let resolveFirstProbe!: () => void
  const firstProbeGate = new Promise<void>((resolveGate) => {
    resolveFirstProbe = resolveGate
  })
  harness.setDisconnectProbeHandler(async () => {
    await firstProbeGate
    throw new Error('Runtime.evaluate: Cannot find context with specified id')
  })
  harness.fireDisconnectNotice()
  harness.fireDisconnectNotice()
  resolveFirstProbe()
  await waitUntil(
    () => harness.getStopDebuggingCalls().length > 0,
    'disconnect detach after context ended',
    2_000,
  )

  // Assert — exactly one detach and one extra probe despite two concurrent notices
  assert.equal(harness.getDisconnectProbeCount(), 2)
  assert.equal(harness.getCdpClosedCount(), 1)
  assert.deepEqual(harness.getStopDebuggingCalls(), ['owned-native-root'])
  await harness.run.stop()
})

test('disconnect notice does not detach when liveness probe times out or session pauses mid-probe, and rechecks a notice queued behind a live probe', async (context) => {
  // Arrange
  const harness = await createNativeRunHarness(context, {
    pauses: [
      {
        hitBreakpointIds: [OWNED_BREAKPOINT_ID],
        windowAnswer: {
          phase: 'test',
          titlePath: ['A', 'B'],
          registrationsCount: 2,
          testsEntered: 1,
          untracked: false,
        },
      },
      {
        hitBreakpointIds: [OWNED_BREAKPOINT_ID],
      },
    ],
  })
  await harness.run.prepare()
  harness.emitContinued()

  // Act — 1) Probe times out (CdpRequestTimeoutError AND hanging probe hitting bounded 500 ms timer) -> inconclusive, never detach
  harness.setDisconnectProbeHandler(async () => {
    throw new CdpRequestTimeoutError('Runtime.evaluate')
  })
  harness.fireDisconnectNotice()
  await waitUntil(
    () => harness.getDisconnectProbeCount() === 1,
    'timed out probe',
    2_000,
  )
  await flushAsyncTurn()
  assert.equal(harness.getCdpClosedCount(), 0)
  assert.deepEqual(harness.getStopDebuggingCalls(), [])

  // Hanging probe (never settles) hits the 500 ms bounded timer and then runs the queued recheck without detaching or latching
  let hangingCall = 0
  harness.setDisconnectProbeHandler(() => {
    hangingCall += 1
    if (hangingCall === 1) return new Promise(() => {})
    return Promise.resolve({ result: { type: 'number', value: 1 } })
  })
  harness.fireDisconnectNotice()
  await waitUntil(
    () => harness.getDisconnectProbeCount() === 2,
    'hanging probe started',
    2_000,
  )
  harness.fireDisconnectNotice()
  await waitUntil(
    () => harness.getDisconnectProbeCount() === 3,
    'bounded timer expired and triggered queued recheck',
    2_000,
  )
  await flushAsyncTurn()
  assert.equal(harness.getCdpClosedCount(), 0)
  assert.deepEqual(harness.getStopDebuggingCalls(), [])

  // Act — 2) Session pauses while probe is in flight -> recheck guard prevents detaching paused session
  let releaseRejectingProbe!: () => void
  const pauseGate = new Promise<void>((resolveGate) => {
    releaseRejectingProbe = resolveGate
  })
  harness.setDisconnectProbeHandler(async () => {
    await pauseGate
    throw new Error('Runtime.evaluate: Cannot find context with specified id')
  })
  harness.fireDisconnectNotice()
  await waitUntil(
    () => harness.getDisconnectProbeCount() === 4,
    'in-flight probe before pause',
    2_000,
  )
  harness.emitNextPause()
  releaseRejectingProbe()
  await flushAsyncTurn()
  assert.equal(harness.getCdpClosedCount(), 0)
  assert.deepEqual(harness.getStopDebuggingCalls(), [])

  // Act — 3) Real notice arrives while a spurious live probe is in flight -> follow-up recheck detaches cleanly
  harness.emitContinued()
  let releaseLiveProbe!: () => void
  const liveGate = new Promise<void>((resolveGate) => {
    releaseLiveProbe = resolveGate
  })
  let callIndex = 0
  harness.setDisconnectProbeHandler(async () => {
    callIndex += 1
    if (callIndex === 1) {
      await liveGate
      return { result: { type: 'number', value: 1 } }
    }
    throw new Error('Runtime.evaluate: Cannot find context with specified id')
  })
  harness.fireDisconnectNotice()
  await waitUntil(
    () => harness.getDisconnectProbeCount() === 5,
    'spurious probe started',
    2_000,
  )
  harness.fireDisconnectNotice()
  releaseLiveProbe()
  await waitUntil(
    () => harness.getStopDebuggingCalls().length > 0,
    'follow-up recheck detach',
    2_000,
  )

  // Assert
  assert.equal(harness.getCdpClosedCount(), 1)
  assert.deepEqual(harness.getStopDebuggingCalls(), ['owned-native-root'])
  await harness.run.stop()
})

test('node-native snapshots learnerBreakpoints on outside-test id-less pauses so learner breakpoints are never auto-resumed', async (context) => {
  // Arrange — learner has an enabled source breakpoint on the declared stop line 2, and removes it while the window read runs
  let clearBreakpoints!: () => void
  const harness = await createNativeRunHarness(context, {
    learnerBreakpointLines: [2],
    pauses: [
      {
        reason: 'breakpoint',
        hitBreakpointIds: [],
        onWindowRead: (): void => {
          clearBreakpoints()
        },
        windowAnswer: {
          phase: 'beforeEach',
          titlePath: ['A'],
          registrationsCount: 2,
          testsEntered: 0,
          untracked: false,
        },
      },
      {
        reason: 'breakpoint',
        hitBreakpointIds: [OWNED_BREAKPOINT_ID],
        windowAnswer: {
          phase: 'test',
          titlePath: ['A', 'B'],
          registrationsCount: 2,
          testsEntered: 1,
          untracked: false,
        },
      },
    ],
  })
  clearBreakpoints = harness.clearLearnerBreakpoints

  // Act — start prepare(); outside-test id-less pause must stay handed to the learner (no auto-continue)
  const preparing = harness.run.prepare()
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'learner-paused event on node-native outside-test id-less pause',
    2_000,
  )
  const continuesWhileLearnerHeld = harness.getContinueCount()
  // Learner manually continues to the cited test body pause
  harness.emitContinued()
  harness.emitNextPause()
  const stop = await preparing
  await harness.run.stop()

  // Assert — only the entry-pause continue ran automatically (count === 1), never auto-resuming past learner's breakpoint
  assert.equal(continuesWhileLearnerHeld, 1)
  const outsideEvents = harness.events.filter(
    (event) => event.type === 'node-test.stop-outside-test',
  )
  assert.equal(outsideEvents.length, 1)
  assert.deepEqual(outsideEvents[0]?.detail, {
    index: 0,
    phase: 'beforeEach',
    testsEntered: 0,
    resumed: false,
  })
  assert.equal(stop.unattributed, undefined)
})

test('node-native auto-resumes outside-test id-less pauses when learnerBreakpoints snapshot is empty', async (context) => {
  // Arrange — no learner breakpoints on the declared stop line
  const harness = await createNativeRunHarness(context, {
    learnerBreakpointLines: [],
    pauses: [
      {
        reason: 'breakpoint',
        hitBreakpointIds: [],
        windowAnswer: {
          phase: 'beforeEach',
          titlePath: ['A'],
          registrationsCount: 2,
          testsEntered: 0,
          untracked: false,
        },
      },
      {
        reason: 'breakpoint',
        hitBreakpointIds: [OWNED_BREAKPOINT_ID],
        windowAnswer: {
          phase: 'test',
          titlePath: ['A', 'B'],
          registrationsCount: 2,
          testsEntered: 1,
          untracked: false,
        },
      },
    ],
  })

  // Act
  const stop = await harness.run.prepare()
  await harness.run.stop()

  // Assert — auto-resumed entry pause + outside-test id-less pause (2 continues total)
  assert.equal(harness.getContinueCount(), 2)
  const outsideEvents = harness.events.filter(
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
})

test('isOwnedBreakpointPauseAlone fails closed when learnerBreakpoints snapshot is undefined on an id-less pause', async (context) => {
  // Arrange
  const harness = await createNativeRunHarness(context, { pauses: [] })
  const check = (
    harness.run as unknown as {
      isOwnedBreakpointPauseAlone: (
        pause: {
          sessionId: string
          threadId: number
          reason: string
          afterClientResume: boolean
          afterLearnerStep: boolean
          hitBreakpointIds?: number[]
          learnerBreakpoints?: Array<{ file: string; line: number }>
        },
        selected: { file: string; source: { line: number } },
      ) => boolean
    }
  ).isOwnedBreakpointPauseAlone.bind(harness.run)

  // Act
  const missingSnapshot = check(
    {
      sessionId: 'owned-native-child',
      threadId: 1,
      reason: 'breakpoint',
      afterClientResume: false,
      afterLearnerStep: false,
      hitBreakpointIds: [],
    },
    { file: join(harness.workspace, 'src/double.mts'), source: { line: 2 } },
  )
  const emptySnapshot = check(
    {
      sessionId: 'owned-native-child',
      threadId: 1,
      reason: 'breakpoint',
      afterClientResume: false,
      afterLearnerStep: false,
      hitBreakpointIds: [],
      learnerBreakpoints: [],
    },
    { file: join(harness.workspace, 'src/double.mts'), source: { line: 2 } },
  )
  await harness.run.stop()

  // Assert
  assert.equal(missingSnapshot, false)
  assert.equal(emptySnapshot, true)
})

test('stale late window read from a non-matching first test never bypasses isCurrentPause or poisons attribution', async (context) => {
  // Arrange — learner continues pause 0 while its window read is in flight; late read returns phase 'test' for ['other'] with testsEntered: 1
  let continueAndMoveToCited!: () => void
  const harness = await createNativeRunHarness(context, {
    pauses: [
      {
        hitBreakpointIds: [OWNED_BREAKPOINT_ID],
        onWindowRead: (): void => {
          continueAndMoveToCited()
        },
        windowAnswer: {
          phase: 'test',
          titlePath: ['other'],
          registrationsCount: 2,
          testsEntered: 1,
          untracked: false,
        },
      },
      {
        hitBreakpointIds: [OWNED_BREAKPOINT_ID],
        windowAnswer: {
          phase: 'test',
          titlePath: ['A', 'B'],
          registrationsCount: 2,
          testsEntered: 1,
          untracked: false,
        },
      },
    ],
  })
  continueAndMoveToCited = (): void => {
    harness.emitContinued()
    harness.emitNextPause()
  }

  // Act
  const stop = await harness.run.prepare()
  await harness.run.stop()

  // Assert — stale pause did not withdraw attribution or record stop-outside-test
  assert.equal(stop.unattributed, undefined)
  assert.equal(harness.run.reportRefusal, undefined)
  assert.equal(
    harness.events.some(
      (event) => event.type === 'node-test.stops-unattributed',
    ),
    false,
  )
  assert.equal(
    harness.events.some(
      (event) => event.type === 'node-test.stop-outside-test',
    ),
    false,
  )
})

test('current pause inside a single non-matching node-native test records accurate wording without fabricating count 2', async (context) => {
  // Arrange — pause 0 is current inside non-matching test (testsEntered: 1), then resumes to pause 1 in cited test
  const harness = await createNativeRunHarness(context, {
    pauses: [
      {
        hitBreakpointIds: [OWNED_BREAKPOINT_ID],
        windowAnswer: {
          phase: 'test',
          titlePath: ['other'],
          registrationsCount: 2,
          testsEntered: 1,
          untracked: false,
        },
      },
      {
        hitBreakpointIds: [OWNED_BREAKPOINT_ID],
        windowAnswer: {
          phase: 'test',
          titlePath: ['A', 'B'],
          registrationsCount: 2,
          testsEntered: 1,
          untracked: false,
        },
      },
    ],
  })

  // Act
  const stop = await harness.run.prepare()
  await harness.run.stop()

  // Assert
  const unattributedEvents = harness.events.filter(
    (event) => event.type === 'node-test.stops-unattributed',
  )
  assert.equal(unattributedEvents.length, 1)
  const reason = String(
    (unattributedEvents[0]?.detail as { reason?: string })?.reason ?? '',
  )
  assert.equal(/entered 2 tests/.test(reason), false, reason)
  assert.match(reason, /another test of scripts\/double\.test\.mts/)
  assert.equal(stop.unattributed, reason)
  assert.equal(harness.run.reportRefusal, reason)
})

test('caught evaluateInTest errors in readNodeNativeTestWindow sanitize private paths, ws URLs, secrets, and window tokens before journaling', async (context) => {
  // Arrange
  const bearerSample = 'example-bearer-value'
  const harness = await createNativeRunHarness(context, {
    pauses: [
      {
        hitBreakpointIds: [OWNED_BREAKPOINT_ID],
        windowError: (workspace) =>
          new Error(
            `CDP failed at ${workspace}/private/sub.mts via ws://127.0.0.1:52199/native-uuid and ws://[::1]:52199/v6-uuid with Authorization: Bearer ${bearerSample} token=${TEST_WINDOW_TOKEN}`,
          ),
      },
    ],
  })

  // Act
  const stop = await harness.run.prepare()
  await harness.run.stop()

  // Assert
  const unconfirmed = harness.events.find(
    (event) => event.type === 'node-test.test-window-unconfirmed',
  )
  const unattributedEvent = harness.events.find(
    (event) => event.type === 'node-test.stops-unattributed',
  )
  const texts = [
    String((unconfirmed?.detail as { reason?: string })?.reason ?? ''),
    String((unattributedEvent?.detail as { reason?: string })?.reason ?? ''),
    stop.unattributed ?? '',
    harness.run.reportRefusal ?? '',
  ]
  for (const text of texts) {
    assert.ok(text.length > 0)
    assert.equal(
      text.includes(harness.workspace),
      false,
      `leaked workspace path: ${text}`,
    )
    assert.match(text, /<workspace>\/private\/sub\.mts/)
    assert.equal(text.includes('ws://'), false, `leaked ws URL: ${text}`)
    assert.equal(
      text.includes('52199'),
      false,
      `leaked inspector port: ${text}`,
    )
    assert.equal(
      text.includes(bearerSample),
      false,
      `leaked bearer secret: ${text}`,
    )
    assert.equal(
      text.includes(TEST_WINDOW_TOKEN),
      false,
      `leaked window token: ${text}`,
    )
    assert.match(text, /\[masked\]/)
  }
})
