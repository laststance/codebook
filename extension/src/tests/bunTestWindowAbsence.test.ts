import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { runInNewContext } from 'node:vm'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import { nodeTestBunHelp } from '../nodeTestBunHelp'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import type * as OwnedNodeTestRunModule from '../ownedNodeTestRun'
import {
  bunTestHoldGlobalName,
  bunTestWindowExpression,
} from '../runtimeSupport/bunTestHold'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { bunTestWindowOf } from '../utils/bunTestWindowOf'
import type { BunTestExecutionPlan } from '../utils/planBunTestExecution'
import * as prepareBunTestLaunchModule from '../utils/prepareBunTestLaunch'
import { unconfirmedBunTestWindowText } from '../utils/unconfirmedBunTestWindowText'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { within } from './utils/within'

/** The adapter's DAP id for Codebook's own breakpoint. */
const OWNED_BREAKPOINT_ID = 7
/** The run's hold token, as the sealed launch carries it. */
const HOLD_ID = '0f3c'.repeat(8)
/** The library the stop is declared in: `slugify`'s body, below an import of the module it calls. */
const LIBRARY_TEXT =
  'import { lower } from "./lower"\nexport function slugify(title: string, separator: string): string {\n  const words = lower(title).split(" ")\n  return words.join(separator)\n}\n'
/** The cited test file as the launch's checks verify it: the `slug` suite's `joins lowercase words` test. */
const TEST_TEXT =
  "import { describe, expect, test } from 'bun:test'\nimport { slugify } from '../src/slug'\n\ndescribe('slug', () => {\n  test('joins lowercase words', () => {\n    expect(slugify('A B', '-')).toBe('a-b')\n  })\n})\n"
/** The declared stop: `slugify`'s first statement, line 3 at column 3. */
const STOP = {
  path: 'packages/app/src/slug.ts',
  hash: sha256(LIBRARY_TEXT),
  line: 3,
  column: 3,
}

/**
 * Evaluates the run's read of the cited test's window ({@link bunTestWindowExpression}) in a stand-in of the test process's global object, and returns its value as the inspector returns it by value (copied through JSON, into this realm).
 * @param hold - What the bootstrap keeps under the run's global name; `undefined` for a process that holds no hold of the run.
 * @returns The read's value.
 * @example windowReadWith({ reached: true, testWindowAbsence: 'a hook was refused' }) // => { absence: 'a hook was refused' }
 */
function windowReadWith(hold: object | undefined): unknown {
  const testProcessGlobal =
    hold === undefined ? {} : { [bunTestHoldGlobalName(HOLD_ID)]: hold }
  const value: unknown = runInNewContext(
    bunTestWindowExpression(HOLD_ID),
    testProcessGlobal,
  )
  return JSON.parse(JSON.stringify(value))
}

/**
 * Drives one `adapter: "bun-test"` owned run through fake editor, debugger and process ports to its first declared stop: the test reaches the bootstrap's hold at the run's second read of it, the debugger verifies the stop at once, and the release lets the test pause at the stop, where the run's read of the cited test's window gets `windowAnswer`.
 * The happy path of `bunRunHarness` in `ownedNodeTestRunBun.test.ts`, which that file keeps to itself: importing a test file would run its tests here too.
 * @param t - The test; its end removes the folders.
 * @param windowAnswer - What the run's read of the cited test's window answers at the pause.
 * @returns The run, and its journal with each detail copied into this realm.
 * @example const { run, events } = await bunRunWithWindowAnswer(t, { absence: 'a hook was refused' })
 */
async function bunRunWithWindowAnswer(t: TestContext, windowAnswer: unknown) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-window-absence-')),
  )
  const reportDirectory = await mkdtemp(
    join(tmpdir(), 'codebook-bun-window-absence-report-'),
  )
  t.after(async () => {
    await removeTestFolder(directory)
    await removeTestFolder(reportDirectory)
  })
  const workingFolder = join(directory, 'packages', 'app')
  const sourceFile = join(workingFolder, 'src', 'slug.ts')
  const testFile = join(workingFolder, 'test', 'slug.test.ts')
  await mkdir(join(workingFolder, 'src'), { recursive: true })
  await mkdir(join(workingFolder, 'test'))
  // The working folder is the package folder the plan found: the nearest folder above the test that holds a package.json.
  await writeFile(
    join(workingFolder, 'package.json'),
    '{ "name": "app", "private": true }\n',
  )
  await writeFile(sourceFile, LIBRARY_TEXT)
  await writeFile(testFile, TEST_TEXT)
  const testTitles = ['slug', 'joins lowercase words']
  const launch = {
    runner: 'bun-test' as const,
    workspace: directory,
    workingFolder,
    execution: {
      runner: 'bun-test' as const,
      workingFolder: 'packages/app',
      workingFolderHasBunfig: false,
      bunVersion: '1.4.5',
    },
    bunfigIdentity: undefined,
    testFile,
    testTitles,
    stops: [{ file: sourceFile, source: STOP, inspections: [] }],
    program: '/Users/learner/.bun/bin/bun',
    args: ['test'],
    report: {
      directory: reportDirectory,
      file: join(reportDirectory, 'bun-report.xml'),
    },
    holdToken: HOLD_ID,
  }
  /** The run's journal, each detail copied into this realm. */
  const events: Array<{ type: string; detail: unknown }> = []
  let tracker: vscode.DebugAdapterTracker | undefined
  let trackerFactory: vscode.DebugAdapterTrackerFactory | undefined
  /** Whether the run already read the hold once: the test reaches it right after the attach. */
  let holdAsked = false
  let exitCode: number | null = null
  /** The released test pauses at the declared stop, at the owned breakpoint, which names its id. */
  const pauseAtStop = (): void => {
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
  /** Answers one `Runtime.evaluate` over the CDP connection as the test process would: the window read, the release, the working folder's read, and the read of the hold. */
  const answerEvaluate = async (expression: string): Promise<unknown> => {
    // The run's read of the cited test's window, at the pause.
    if (expression.includes('.testWindow'))
      return { result: { type: 'object', value: windowAnswer } }
    // The release lets the test run on to the declared stop.
    if (expression.includes('.release(')) {
      queueMicrotask(pauseAtStop)
      return { result: { type: 'boolean', value: true } }
    }
    // The run's read of the test process's working folder, once the hold is reached.
    if (expression.includes('process.cwd()'))
      return { result: { type: 'string', value: workingFolder } }
    const isReached = holdAsked
    holdAsked = true
    return { result: { type: 'boolean', value: isReached } }
  }
  const rootSession = {
    id: 'owned-bun-root-session',
    type: 'pwa-node',
    name: '',
    parentSession: undefined,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    customRequest: (): Promise<never> => new Promise(() => {}),
  }
  const session = {
    id: 'owned-bun-session',
    type: 'pwa-node',
    name: '',
    parentSession: rootSession,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    async customRequest(
      command: string,
      requested: { levels?: number } = {},
    ): Promise<unknown> {
      // The final continuation lets the test finish.
      if (command === 'continue') {
        exitCode = 0
        return {}
      }
      if (command === 'stackTrace') {
        const stackFrames: DebugProtocol.StackFrame[] = [
          {
            id: 1,
            name: 'slugify',
            line: STOP.line,
            column: STOP.column,
            source: { path: sourceFile },
          },
        ]
        return {
          stackFrames: stackFrames.slice(0, requested.levels),
          totalFrames: stackFrames.length,
        } satisfies DebugProtocol.StackTraceResponse['body']
      }
      if (command === 'scopes')
        return {
          scopes: [
            {
              name: 'Closure (slugify)',
              variablesReference: 1,
              expensive: false,
            },
          ],
        } satisfies DebugProtocol.ScopesResponse['body']
      throw new Error(`Unexpected request ${command}`)
    },
  }
  /** A source breakpoint of the editor, as `vscode.SourceBreakpoint` makes one. */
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
  /** The run's own breakpoint, which the debugger verifies at its declared place right after it is armed. */
  class Breakpoint {
    readonly breakpoint = { id: 'owned-breakpoint-1' }
    private boundAt?: { line: number; column: number }
    constructor(_file: string, line: number) {
      setTimeout(() => {
        this.boundAt = { line, column: STOP.column }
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
  /** The Codebook test output, ready at once. */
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
      onDidTerminateDebugSession() {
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
        return true
      },
      async stopDebugging(): Promise<void> {},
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
      // Only the sealing is replaced: the module's other checks run on the real test file.
      './utils/prepareBunTestLaunch': {
        ...prepareBunTestLaunchModule,
        prepareBunTestLaunch: async () => launch,
      },
      './utils/launchNodeTest': {
        launchNodeTest: async () => ({
          processGroup: 4343,
          inspectorEndpoint: async () => 'ws://127.0.0.1:51182/owned',
          elapsedMs: () => 10,
          output: () => 'Ran 1 test across 1 file.',
          async result() {
            return { exitCode, signal: null, output: ' 1 pass\n' }
          },
          async waitForExit() {
            return exitCode === null ? undefined : { exitCode, signal: null }
          },
          async close(): Promise<void> {},
        }),
      },
      './utils/bindOwnedNodeTestDebugSession': {
        bindOwnedNodeTestDebugSession: async (
          value: vscode.DebugSession,
          _runId: string,
          workingDirectory: string,
        ) => ({
          session: value,
          identity: {
            pid: 4343,
            processGroup: 4343,
            workspace: workingDirectory,
          },
          cdp: {
            close(): void {},
            request: (_method: string, parameters: { expression: string }) =>
              answerEvaluate(parameters.expression),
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
      './utils/verifyBunTestResult': {
        verifyBunTestResult: async () => 'passed',
      },
    },
  )
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: { bookId: 'slug', revision: 1, nodeId: 'slugify', anchorIndex: 0 },
    testFile: 'packages/app/test/slug.test.ts',
    testTitles,
    testHash: sha256(TEST_TEXT),
    source: STOP,
    inspections: [],
  }
  const plan: BunTestExecutionPlan = {
    runner: 'bun-test',
    workingFolder,
    testPath: './test/slug.test.ts',
    bunfigIdentity: undefined,
    bun: { executable: '/Users/learner/.bun/bin/bun', version: '1.4.5' },
    summary: launch.execution,
  }
  const run = new module.OwnedNodeTestRun(
    directory,
    configuration,
    // A Bun plan's run gets no external Node.
    '',
    (type, detail) => {
      events.push({
        type,
        detail:
          detail === undefined ? undefined : JSON.parse(JSON.stringify(detail)),
      })
    },
    [{ path: STOP.path, hash: STOP.hash, text: LIBRARY_TEXT, lineCount: 6 }],
    plan,
  )
  return { run, events }
}

/**
 * Gives the journal entries of one event type, as a test compares them.
 * @param events - The run's journal ({@link bunRunWithWindowAnswer}'s `events`).
 * @param type - The event type.
 * @returns The entries of that type, in order.
 */
function eventsOf(
  events: Array<{ type: string; detail: unknown }>,
  type: string,
): Array<{ type: string; detail: unknown }> {
  return events.filter((event) => event.type === type)
}

/**
 * Gives the README's section on Bun's test runner, from its heading to the next heading of the same level.
 * @param readme - The packaged README's text.
 * @returns The section's text, or an empty string when the heading is missing.
 */
function bunTestSectionOf(readme: string): string {
  const start = readme.indexOf("#### Tests on Bun's test runner (MCP API 1.47)")
  if (start < 0) return ''
  const end = readme.indexOf('\n#### ', start + 1)
  return readme.slice(start, end < 0 ? undefined : end)
}

// Value: protects=A1 (/gstack-ship pass 3, red team): the run reads the test bootstrap's reason for keeping no window from the window read's answer, so it can name that cause, up to the bound of the event's reason; fails_when=the reader drops { absence } as an unread answer, so every bootstrap that keeps no window reads like one that answered nothing (387d9270); why_new=the window read now answers the hold's reason while no window is kept; seam=none; no_claim=what a real bootstrap answers (bunTestOutsideWork's preload tests) and how the run words it (the run tests below)
test('a Bun window read that answers the test bootstrap’s reason for keeping no window reads as that reason', () => {
  // Arrange
  const answers = [
    { absence: 'a module loaded before the bootstrap names bun:test' },
    { absence: 'x'.repeat(1_024) },
  ]

  // Act
  const reads = answers.map((answer) => bunTestWindowOf(answer))

  // Assert
  assert.deepEqual(reads, [
    { absence: 'a module loaded before the bootstrap names bun:test' },
    { absence: 'x'.repeat(1_024) },
  ])
})

// Value: protects=the run never echoes an unexpected text of the learner's test process: an answer that is neither a window nor one line of reason reads as an unread window; fails_when=the reader accepts a number, a bare text, a reason that is no text, an empty reason, a reason longer than the event's reason keeps, a reason with a line break, a reason beside other fields, or another field name, so such a text reaches the run's withdrawal sentence and the history; why_new=the reader now accepts { absence }; seam=none; no_claim=the bootstrap's own reasons (bunTestOutsideWork's preload tests)
test('a Bun window read of any other shape reads as an unread window, so its text never reaches the run’s sentence', () => {
  // Arrange
  const answers = [
    42,
    'a hook was refused',
    { absence: 42 },
    { absence: '' },
    { absence: 'x'.repeat(1_025) },
    { absence: 'a hook was refused\nBun confirmed the cited test.' },
    { absence: 'a hook was refused', insideTest: true, testsEntered: 1 },
    { reason: 'a hook was refused' },
  ]

  // Act
  const reads = answers.map((answer) => bunTestWindowOf(answer))

  // Assert
  assert.deepEqual(reads, [
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ])
})

// Value: protects=final-range CodeRabbit CLI item 13: a reason that holds a Unicode line separator (U+2028) or paragraph separator (U+2029), which JavaScript counts as line terminators, reads as an unread window, as a reason with a line feed does, while a one-line reason still reads as that reason; fails_when=the reader accepts a reason split by U+2028 or U+2029, so a second line of the learner's test process's text reaches the run's event and its withdrawal sentence (6150b718); why_new=the reader refused only C0 control characters and DEL; seam=none; no_claim=other Unicode format characters, such as bidirectional controls, which no line-terminator rule covers
test('a Bun window read whose reason holds a Unicode line or paragraph separator reads as an unread window, while a one-line reason still reads as that reason', () => {
  // Arrange
  const answers = [
    { absence: 'a hook was refused\u2028Bun confirmed the cited test.' },
    { absence: 'a hook was refused\u2029Bun confirmed the cited test.' },
    { absence: 'a hook was refused' },
  ]

  // Act
  const reads = answers.map((answer) => bunTestWindowOf(answer))

  // Assert
  assert.deepEqual(reads, [
    undefined,
    undefined,
    { absence: 'a hook was refused' },
  ])
})

// Value: protects=a window the bootstrap keeps still reads as that window beside the reason the read may now answer; fails_when=the reader takes a window for an unread answer or for a reason, so a pause inside the cited test withdraws the run's stops; why_new=the reader's schema became a union of the window and the reason; seam=none; no_claim=the window's own meaning (the real-Bun window tests)
test('a Bun window read that answers the cited test’s window still reads as that window', () => {
  // Arrange
  const answer = { insideTest: true, testsEntered: 1 }

  // Act
  const read = bunTestWindowOf(answer)

  // Assert
  assert.deepEqual(read, { insideTest: true, testsEntered: 1 })
})

// Value: protects=A1 at its source: the window read answers the hold's reason, as { absence }, while the test bootstrap keeps no window, a kept window's own answer otherwise (null where it cannot tell the paused work apart, also beside a reason), and null without a hold or with a reason that is no text; fails_when=the read answers null for a bootstrap that recorded why it keeps no window (387d9270), or a kept window's unclear answer turns into a reason; why_new=the expression now reads the hold's testWindowAbsence; seam=none; no_claim=that the real bootstrap records these reasons (bunTestOutsideWork's preload tests on a real bun test)
test('the Bun window read answers the hold’s reason while the test bootstrap keeps no window, and a kept window’s answer otherwise', () => {
  // Arrange
  const release = (): void => undefined
  const holds = [
    { reached: true, release, testWindowAbsence: 'a hook was refused' },
    {
      reached: true,
      release,
      testWindow: {
        insideTest: true,
        testsEntered: 1,
        read: () => ({ insideTest: true, testsEntered: 1 }),
      },
    },
    {
      reached: true,
      release,
      testWindow: {
        insideTest: true,
        testsEntered: 1,
        read: () => undefined,
      },
      testWindowAbsence: 'a hook was refused',
    },
    { reached: true, release, testWindowAbsence: 42 },
    undefined,
  ]

  // Act
  const reads = holds.map((hold) => windowReadWith(hold))

  // Assert
  assert.deepEqual(reads, [
    { absence: 'a hook was refused' },
    { insideTest: true, testsEntered: 1 },
    null,
    null,
    null,
  ])
})

// Value: protects=A1 (/gstack-ship pass 3, red team): a Bun pause whose test bootstrap kept no window journals node-test.test-window-unconfirmed with the bootstrap's own reason, so the agent reading the run's events learns that the bootstrap kept no window and why (a bunfig.toml test preload that names bun:test); fails_when=the run journals 'The test bootstrap answered no test window.' for every cause (387d9270), which points the agent at hooks and timers; why_new=the window read now answers the hold's reason; seam=none; no_claim=what a real bootstrap answers (bunTestOutsideWork's preload tests) and the events list's masking and bound (nodeTestBunReportRefusal tests)
test('a Bun pause whose test bootstrap kept no window journals the bootstrap’s reason as why the window is unconfirmed', async (t) => {
  // Arrange
  const harness = await bunRunWithWindowAnswer(t, {
    absence: 'a module loaded before the bootstrap names bun:test',
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.test-window-unconfirmed'),
    [
      {
        type: 'node-test.test-window-unconfirmed',
        detail: {
          index: 0,
          reason:
            'The test bootstrap kept no test window: a module loaded before the bootstrap names bun:test.',
        },
      },
    ],
  )
})

// Value: protects=A1 (/gstack-ship pass 3, red team): the sentence that attributes the run's stops to no test names that Codebook's test bootstrap kept no test window and why, wherever it stands (the run's reportRefusal, the stop captured at the pause, the history journal's node-test.stops-unattributed entry), and the run still attributes no stop to the cited test (fail closed, only the words change); fails_when=the sentence blames only a beforeAll or afterAll hook or a timer's work (387d9270), so the learner looks for a hook while their bunfig.toml test preload is the cause, or the reason leaves the stop citable; why_new=the run now forwards the bootstrap's reason to its withdrawal; seam=none; no_claim=the seal and the store reading the withdrawal (nodeTestBunReportRefusal, nodeTestHistoryUnattributedStops tests), and a confirming report leaving it (ownedNodeTestRunBun's unread-window tests)
test('a Bun run whose test bootstrap kept no window attributes its stops to no test with a sentence that names the bootstrap’s reason', async (t) => {
  // Arrange
  const harness = await bunRunWithWindowAnswer(t, {
    absence: 'a timer function could not be replaced',
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  const refusalAtPause = harness.run.reportRefusal
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.equal(stop.index, 0)
  assert.equal(
    refusalAtPause,
    "Codebook could not read whether the cited test of packages/app/test/slug.test.ts was running when declared stop 1 paused, since Codebook's test bootstrap kept no test window (a timer function could not be replaced): a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show, so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.",
  )
  assert.equal(
    Reflect.get(stop, 'unattributed'),
    "Codebook could not read whether the cited test of packages/app/test/slug.test.ts was running when declared stop 1 paused, since Codebook's test bootstrap kept no test window (a timer function could not be replaced): a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show, so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.",
  )
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stops-unattributed').map(({ detail }) =>
      Reflect.get(Object(detail), 'reason'),
    ),
    [
      "Codebook could not read whether the cited test of packages/app/test/slug.test.ts was running when declared stop 1 paused, since Codebook's test bootstrap kept no test window (a timer function could not be replaced): a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show, so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.",
    ],
  )
})

// Value: protects=the run never echoes an unexpected text of the test process: a reason that the reader refuses (one with a line break) reads as an unread window, with the generic reason and the generic sentence, and the stops are still attributed to no test; fails_when=the run puts any answer's text into its event or its withdrawal sentence, or drops the withdrawal for an answer it cannot read; why_new=the run now forwards a reason it reads; seam=none; no_claim=every refused shape (the reader's test above)
test('a Bun pause whose window read answers a reason of another shape keeps the unread window’s reason and sentence', async (t) => {
  // Arrange
  const harness = await bunRunWithWindowAnswer(t, {
    absence: 'a hook was refused\nBun confirmed the cited test.',
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  const refusalAtPause = harness.run.reportRefusal
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.equal(
    refusalAtPause,
    "Codebook could not read whether the cited test of packages/app/test/slug.test.ts was running when declared stop 1 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.",
  )
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.test-window-unconfirmed'),
    [
      {
        type: 'node-test.test-window-unconfirmed',
        detail: {
          index: 0,
          reason: 'The test bootstrap answered no test window.',
        },
      },
    ],
  )
})

// Value: protects=A1 in the README: a learner reads that when Codebook's test bootstrap kept no test window (beside one of the bunfig.toml test preloads the limit names), the unconfirmed window's reason and the run's sentence name the bootstrap's own cause, in the words the run prints; fails_when=the README describes only the generic sentence, or quotes a sentence the run does not print; why_new=the run now names the bootstrap's reason; seam=none; no_claim=that the run prints it (the run tests above)
test('the README says the run names why Codebook’s test bootstrap kept no test window, in the reason and in the sentence', async () => {
  // Arrange
  const readme = await readFile(
    join(__dirname, '..', '..', 'README.md'),
    'utf8',
  )

  // Act
  const section = bunTestSectionOf(readme)
  const runSentence = unconfirmedBunTestWindowText('<testFile>', '<K>', '<why>')

  // Assert
  assert.ok(
    section.includes(
      "When Codebook's test bootstrap kept no test window at all, as beside each of those `bunfig.toml` test preloads, the `reason` names the bootstrap's own cause, as `The test bootstrap kept no test window: <why>.`, and so does the sentence: `Codebook could not read whether the cited test of <testFile> was running when declared stop <K> paused, since Codebook's test bootstrap kept no test window (<why>): …`.",
    ),
  )
  assert.ok(
    runSentence.startsWith(
      "Codebook could not read whether the cited test of <testFile> was running when declared stop <K> paused, since Codebook's test bootstrap kept no test window (<why>): ",
    ),
  )
})

// Value: protects=A1 in codebook://help/node-test: the agent reads, in the limit of the cited test's window, the reason and the full sentence of a run whose test bootstrap kept no test window, as the run words them; fails_when=the help names only the generic case, or quotes a sentence the run does not print; why_new=the run now names the bootstrap's reason; seam=none; no_claim=that the run prints it (the run tests above)
test('the node-test help’s bunTest limits quote the reason and the sentence of a run whose test bootstrap kept no window', () => {
  // Arrange
  const windowLimit =
    nodeTestBunHelp().limits.find((limit) =>
      limit.startsWith(
        'A pause at a declared stop counts only while the cited test runs',
      ),
    ) ?? ''

  // Act
  const runSentence = unconfirmedBunTestWindowText('<testFile>', '<K>', '<why>')

  // Assert
  assert.ok(
    windowLimit.endsWith(
      "When the test bootstrap kept no test window at all, as beside each of those bunfig.toml test preloads, the reason names the bootstrap's own cause (\"The test bootstrap kept no test window: <why>.\"), and so does the run's sentence (\"Codebook could not read whether the cited test of <testFile> was running when declared stop <K> paused, since Codebook's test bootstrap kept no test window (<why>): a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show, so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.\").",
    ),
  )
  assert.equal(
    runSentence,
    "Codebook could not read whether the cited test of <testFile> was running when declared stop <K> paused, since Codebook's test bootstrap kept no test window (<why>): a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show, so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.",
  )
})
