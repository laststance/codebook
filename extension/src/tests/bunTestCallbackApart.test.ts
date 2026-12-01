import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import type * as vscode from 'vscode'

import { nodeTestBunHelp } from '../nodeTestBunHelp'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import type * as OwnedNodeTestRunModule from '../ownedNodeTestRun'
import {
  bunTestHoldReachedExpression,
  bunTestHoldReleaseExpression,
  type BunTestWindow,
} from '../runtimeSupport/bunTestHold'
import { markOtherTimersWork } from '../runtimeSupport/bunTestTimers'
import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { describeNodeTestResult } from '../utils/describeNodeTestResult'
import { launchNodeTest } from '../utils/launchNodeTest'
import {
  planBunTestExecution,
  type BunTestExecutionPlan,
} from '../utils/planBunTestExecution'
import * as prepareBunTestLaunchModule from '../utils/prepareBunTestLaunch'
import { readBunTestEntries } from '../utils/readBunTestEntries'
import { verifyBunTestResult } from '../utils/verifyBunTestResult'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

/** How long one real Bun case may take before the test fails, a slow runner's cold Bun start included. */
const BUN_CASE_TIMEOUT_MS = 60_000
/** How long a wait on the real Bun (its inspector announcement, the hold, its exit) may take. */
const BUN_STEP_TIMEOUT_MS = 20_000

/** The fixture test file: a timer that the file sets while it loads fires while the cited test runs and registers an `onTestFinished` callback without a `done` parameter there, which the test waits for. */
const LOAD_TIME_TIMER_TEST_TEXT = [
  "import { expect, onTestFinished, setDefaultTimeout, test } from 'bun:test'",
  '',
  '// A callback Bun waits for would otherwise hold the case for Codebook’s whole --timeout.',
  'setDefaultTimeout(5_000)',
  'let citedTestRuns = false',
  'let outsideWorkRan: () => void = () => undefined',
  'const outsideWorkDone = new Promise<void>((resolve) => {',
  '  outsideWorkRan = resolve',
  '})',
  'const poll = setInterval(() => {',
  '  if (!citedTestRuns) return',
  '  clearInterval(poll)',
  '  onTestFinished(() => {',
  "    console.log('finished callback ran')",
  '  })',
  '  outsideWorkRan()',
  '}, 5)',
  '',
  "test('cited', async () => {",
  '  citedTestRuns = true',
  '  await outsideWorkDone',
  '  expect(1).toBe(1)',
  '})',
  '',
].join('\n')

/** The same fixture, whose timer registers the callback inside an `AsyncLocalStorage` context of the learner's own, where Bun alone waits for a `done` the callback never calls and fails the test by its timeout (probed on Bun 1.4.5). */
const LEARNER_CONTEXT_TEST_TEXT = [
  "import { expect, onTestFinished, setDefaultTimeout, test } from 'bun:test'",
  "import { AsyncLocalStorage } from 'node:async_hooks'",
  '',
  '// A callback Bun waits for would otherwise hold the case for Codebook’s whole --timeout.',
  'setDefaultTimeout(5_000)',
  'const tenant = new AsyncLocalStorage<string>()',
  'let citedTestRuns = false',
  'let outsideWorkRan: () => void = () => undefined',
  'const outsideWorkDone = new Promise<void>((resolve) => {',
  '  outsideWorkRan = resolve',
  '})',
  'const poll = setInterval(() => {',
  '  if (!citedTestRuns) return',
  '  clearInterval(poll)',
  "  tenant.run('tenantA', () => {",
  '    onTestFinished(() => {',
  '      console.log(`finished callback read ${tenant.getStore()}`)',
  '    })',
  '  })',
  '  outsideWorkRan()',
  '}, 5)',
  '',
  "test('cited', async () => {",
  '  citedTestRuns = true',
  '  await outsideWorkDone',
  '  expect(1).toBe(1)',
  '})',
  '',
].join('\n')

/** The fixture test file whose cited test registers its `onTestFinished` callbacks in its own body, one inside an `AsyncLocalStorage` context of its own, where no timer's work runs. */
const OWN_BODY_TEST_TEXT = [
  "import { expect, onTestFinished, test } from 'bun:test'",
  "import { AsyncLocalStorage } from 'node:async_hooks'",
  '',
  'const tenant = new AsyncLocalStorage<string>()',
  '',
  "test('cited', () => {",
  '  onTestFinished(() => {',
  "    console.log('finished callback ran')",
  '  })',
  "  tenant.run('tenantA', () => {",
  '    onTestFinished(async () => {',
  '      console.log(`async finished callback read ${tenant.getStore()}`)',
  '    })',
  '  })',
  '  expect(1).toBe(1)',
  '})',
  '',
].join('\n')

/**
 * Evaluates one of the hold's expressions in the test process, as the run does through the debugger's connection.
 * @param inspector - The connection.
 * @param expression - The hold expression.
 * @returns The value it evaluated to.
 */
async function evaluate(inspector: Cdp, expression: string): Promise<unknown> {
  const answer = await inspector.request('Runtime.evaluate', {
    expression,
    returnByValue: true,
  })
  return answer.result.value
}

/**
 * Runs one fixture test file, one test titled `cited`, under a real `bun test` launched as the run launches it (the test bootstrap and its hold), releases the hold with the file the run names for the count, and reads that file once Bun exited.
 * @param t - The test; its end removes the folders and ends Bun.
 * @param testText - The fixture's test file.
 * @returns Bun's exit and output, what its JUnit report says of the cited test, and what the bootstrap wrote into the count's file (`no count written` when it wrote nothing).
 */
async function countFileOfRealRun(t: TestContext, testText: string) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-callback-apart-')),
  )
  t.after(() => removeTestFolder(root))
  await mkdir(join(root, 'test'))
  await writeFile(
    join(root, 'package.json'),
    '{ "name": "bun-callback-apart-fixture", "private": true }\n',
  )
  await writeFile(join(root, 'test', 'cited.test.ts'), testText)
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: { bookId: 'apart', revision: 1, nodeId: 'apart', anchorIndex: 0 },
    testFile: 'test/cited.test.ts',
    testHash: sha256(testText),
    testTitles: ['cited'],
    source: {
      path: 'test/cited.test.ts',
      hash: sha256(testText),
      line: 1,
      column: 1,
    },
    inspections: [],
  }
  const plan = await planBunTestExecution({
    root,
    testFile: join(root, configuration.testFile),
  })
  const launch = await prepareBunTestLaunchModule.prepareBunTestLaunch(
    root,
    configuration,
    plan,
  )
  const entriesFile = join(launch.report.directory, 'tests-entered')
  const owned = await launchNodeTest(launch, process.execPath, () => undefined)
  let inspector: Cdp | undefined
  t.after(async () => {
    inspector?.close()
    await owned.close().catch(() => undefined)
    await removeTestFolder(launch.report.directory)
  })
  const endpoint = await owned.inspectorEndpoint(
    AbortSignal.timeout(BUN_STEP_TIMEOUT_MS),
  )
  const connected = await Cdp.connect(endpoint, () => undefined)
  inspector = connected
  await connected.request('Runtime.runIfWaitingForDebugger', undefined)
  await waitUntil(
    async () =>
      (await evaluate(
        connected,
        bunTestHoldReachedExpression(launch.holdToken),
      )) === true,
    'the Bun test hold',
    BUN_STEP_TIMEOUT_MS,
  )
  // Once released, Bun can exit before its inspector answers the release; the result wait decides.
  evaluate(
    connected,
    bunTestHoldReleaseExpression(launch.holdToken, entriesFile),
  ).catch(() => undefined)
  const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))
  const verdict = await verifyBunTestResult({
    reportFile: launch.report.file,
    workingFolder: launch.workingFolder,
    testFile: launch.testFile,
    citedFile: configuration.testFile,
    testTitles: launch.testTitles,
    output: result.output,
  }).catch((error: unknown) => `no verdict: ${String(error)}`)
  const written = await readFile(entriesFile, 'utf8').catch(
    () => 'no count written',
  )
  return {
    exitCode: result.exitCode,
    signal: result.signal,
    output: result.output,
    verdict,
    written,
  }
}

// Value: protects=/gstack-ship pass 3 F1 (Codex structured review P1) on a real bun test: a timer that the test file set while it loaded fires while the cited test runs and registers an onTestFinished callback without a done parameter there, which the test bootstrap registers apart; the test still passes, as Bun's report says, and the count's file holds the bootstrap's marker instead of the count, so the run withdraws its stops; fails_when=the bootstrap writes the count 1 as for a test that registered nothing apart (387d9270), so the run keeps the stops of a result that Bun alone might not give, or the registration apart no longer ends the callback and the test hangs; why_new=the bootstrap marked nothing when it registered a callback apart; seam=none; no_claim=the run's sentence for the marker (the run test below), and that Bun alone passes this test too (probed: it does, since no context of the learner's is open there; the marks cannot tell that apart)
test(
  'a load-time timer’s onTestFinished callback registered while the cited test runs lets the test pass, and the bootstrap writes its marker instead of the count',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = LOAD_TIME_TIMER_TEST_TEXT

    // Act
    const run = await countFileOfRealRun(t, testText)

    // Assert
    assert.deepEqual(
      {
        exitCode: run.exitCode,
        signal: run.signal,
        verdict: run.verdict,
        written: run.written,
      },
      {
        exitCode: 0,
        signal: null,
        verdict: 'passed',
        written: 'callback-apart',
      },
      run.output,
    )
    assert.match(run.output, /finished callback ran/)
  },
)

// Value: protects=/gstack-ship pass 3 F1 (Codex structured review P1), the reviewer's own case on a real bun test: the load-time timer registers the zero-argument onTestFinished callback inside the learner's own AsyncLocalStorage.run, where plain Bun 1.4.5 waits for a done and fails the test by its timeout (probed: exit 1); under Codebook the test passes, the callback reads the learner's store, and the count's file holds the bootstrap's marker, from which the run withdraws its stops; fails_when=the count 1 is written (387d9270), so a replay presents a pass that Bun alone would not give, or the bootstrap starts waiting for that done as Bun does and the learner's passing test hangs only under Codebook; why_new=the bootstrap marked nothing when it registered a callback apart; seam=none; no_claim=a way to reproduce Bun's own timeout (the marks' context cannot be told from the learner's on Bun 1.4.5)
test(
  'an onTestFinished callback that a load-time timer registers inside the learner’s AsyncLocalStorage context lets the test pass with the learner’s value, and the bootstrap writes its marker',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = LEARNER_CONTEXT_TEST_TEXT

    // Act
    const run = await countFileOfRealRun(t, testText)

    // Assert
    assert.deepEqual(
      {
        exitCode: run.exitCode,
        signal: run.signal,
        verdict: run.verdict,
        written: run.written,
      },
      {
        exitCode: 0,
        signal: null,
        verdict: 'passed',
        written: 'callback-apart',
      },
      run.output,
    )
    assert.match(run.output, /finished callback read tenantA/)
  },
)

// Value: protects=the marker stays off where Codebook changes nothing, on a real bun test: the cited test registers its onTestFinished callbacks in its own body, one inside its own AsyncLocalStorage context, so the bootstrap hands them to Bun as given and writes the count 1, and the run keeps the stops of a test that Bun ran once; fails_when=every onTestFinished registration writes the marker, so every Bun run whose test cleans up with onTestFinished seals partial; why_new=guard beside the marker, green on 387d9270 too; seam=none; no_claim=a callback registered in another timer's work (the two tests above)
test(
  'onTestFinished callbacks that the cited test registers in its own body leave the count of the tests Bun entered',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = OWN_BODY_TEST_TEXT

    // Act
    const run = await countFileOfRealRun(t, testText)

    // Assert
    assert.deepEqual(
      {
        exitCode: run.exitCode,
        signal: run.signal,
        verdict: run.verdict,
        written: run.written,
      },
      { exitCode: 0, signal: null, verdict: 'passed', written: '1' },
      run.output,
    )
    assert.match(run.output, /async finished callback read tenantA/)
  },
)

/** The timer functions an owner holds. */
type Timers = Record<'setTimeout' | 'setInterval' | 'setImmediate', unknown>

/**
 * Timer functions that fire only when a test says so, in place of Bun's.
 * @returns The functions as the global object holds them, and `fireLatest`, which runs the callback that was set last.
 */
function timersOnDemand() {
  let latestCallback: (() => unknown) | undefined
  const set = (callback: () => unknown): string => {
    latestCallback = callback
    return 'a timer'
  }
  return {
    timers: {
      setTimeout: set,
      setInterval: set,
      setImmediate: set,
    } satisfies Timers,
    fireLatest: (): unknown => latestCallback?.(),
  }
}

/**
 * Sets a timer through the `setTimeout` the owner holds now (the marks' replacement), as the test's code sets one.
 * @param timers - The owner.
 * @param callback - The timer's callback.
 */
function setTimerOf(timers: Timers, callback: () => unknown): void {
  const setTimeoutNow = timers.setTimeout
  assert.ok(typeof setTimeoutNow === 'function')
  Reflect.apply(setTimeoutNow, undefined, [callback])
}

// Value: protects=/gstack-ship pass 3 F1 at the marks: a callback that the test registers in its own work reaches Bun as given and is not noted, while one registered in another timer's work while the test runs is registered apart and noted, so the bootstrap writes its marker only for the latter; fails_when=the marks note nothing (the count is written, 387d9270), or note a registration as given too, so every test that registers an onTestFinished callback seals partial; why_new=the marks kept no note of a registration apart; seam=none; no_claim=Bun's own reading of the registration (the real-Bun tests above)
test('the marks note an onTestFinished callback registered apart, and none registered as given', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fireLatest } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const notes: unknown[] = []
  setTimerOf(timers, () => {
    marks?.registerOutsideMarks([() => undefined], () => undefined)
    notes.push([
      'registered in another timer’s work',
      marks?.hasRegisteredApart(),
    ])
  })
  testWindow.insideTest = true
  testWindow.testsEntered = 1

  // Act
  marks?.registerOutsideMarks([() => undefined], () => undefined)
  notes.push(['registered in the test’s own work', marks?.hasRegisteredApart()])
  fireLatest()

  // Assert
  assert.deepEqual(notes, [
    ['registered in the test’s own work', false],
    ['registered in another timer’s work', true],
  ])
})

// Value: protects=/gstack-ship pass 3 F1 at the marks: a registration apart that Bun refuses (it throws, in its own words) reaches the test as Bun's throw and is not noted, since Bun keeps no callback it could end differently; fails_when=a refused registration is noted, so a test whose refused registration Bun reports itself loses its stops for a callback Bun never ran, or the refusal is swallowed; why_new=the marks note a registration apart only once Bun accepted it; seam=none; no_claim=which registrations real Bun refuses
test('a registration apart that Bun refuses is not noted, and the refusal reaches the test', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fireLatest } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const refusals: unknown[] = []
  setTimerOf(timers, () => {
    try {
      marks?.registerOutsideMarks([() => undefined], () => {
        throw new Error('Bun refused the registration')
      })
    } catch (error) {
      refusals.push(error instanceof Error ? error.message : error)
    }
  })
  testWindow.insideTest = true
  testWindow.testsEntered = 1

  // Act
  fireLatest()

  // Assert
  assert.deepEqual(
    { refusals, hasRegisteredApart: marks?.hasRegisteredApart() },
    { refusals: ['Bun refused the registration'], hasRegisteredApart: false },
  )
})

/**
 * Writes one text into a count's file in a new folder, as the test bootstrap's `afterAll` writes it.
 * @param t - The test; its end removes the folder.
 * @param text - What the file holds.
 * @returns The file's path.
 */
async function countFileHolding(t: TestContext, text: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-bun-entries-'))
  t.after(() => removeTestFolder(folder))
  const file = join(folder, 'tests-entered')
  await writeFile(file, text)
  return file
}

// Value: protects=/gstack-ship pass 3 F1 at the read of the count's file: the bootstrap's marker of a callback registered apart reads as itself, so the run can word that cause; fails_when=the marker reads as no count (387d9270), so the run gives the generic unread-count sentence, which names the wrong cause; why_new=the reader knew only counts; seam=none; no_claim=the run's use of it (the run test below)
test('the count file read gives the bootstrap’s marker of a callback registered apart', async (t) => {
  // Arrange
  const file = await countFileHolding(t, 'callback-apart')

  // Act
  const read = await readBunTestEntries(file)

  // Assert
  assert.equal(read, 'callback-apart')
})

// Value: protects=the read of the count's file stays as strict as before beside the marker: only the marker exactly as the bootstrap writes it, or a whole number, is read; any other text in the file that the learner's test process can reach reads as no count; fails_when=a text near the marker (a line break, a space, other letter case, a part of it) or a malformed number is taken for the marker or a count; why_new=the reader now reads the marker; seam=none; no_claim=a link, a pipe or a file over the size limit (the reader refuses them before it reads text)
test('the count file read takes no other text for the marker, and still reads a whole number', async (t) => {
  // Arrange
  const texts = [
    'callback-apart\n',
    ' callback-apart',
    'Callback-apart',
    'callback',
    'callback-apart2',
    '',
    '01',
    '+1',
    '2',
  ]

  // Act
  const reads: unknown[] = []
  for (const text of texts)
    reads.push(await readBunTestEntries(await countFileHolding(t, text)))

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
    2,
  ])
})

/** The adapter's DAP id for Codebook's own breakpoint. */
const OWNED_BREAKPOINT_ID = 7
/** The run's hold token, as the sealed launch carries it. */
const HOLD_ID = '0f3c'.repeat(8)
/** The library the stop is declared in: `slugify`'s body, below an import of the module it calls. */
const LIBRARY_TEXT =
  'import { lower } from "./lower"\nexport function slugify(title: string, separator: string): string {\n  const words = lower(title).split(" ")\n  return words.join(separator)\n}\n'
/** The cited test file as the launch's checks verified it, whose SHA-256 the configuration declares as its testHash: the `slug` suite's `joins lowercase words` test. */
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
 * Drives one `adapter: "bun-test"` owned run through fake editor, debugger and process ports to one captured stop and the test's end, as the fake-debugger harness of `ownedNodeTestRunBun.test.ts` does on its default path (its harness is local to that file, and importing a test file would run its tests): the hold is reached at once, the stop verifies at once, the test pauses there inside the cited test's window in its first attempt, and the final continuation lets it pass, Bun's report confirming it.
 * @param t - The test; its end removes the folders.
 * @param countFileText - What the fake bootstrap's `afterAll` writes into the file the release named once the test process ended.
 * @returns The run, and its journal, each detail copied into this realm.
 */
async function bunRunWithCountFile(t: TestContext, countFileText: string) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-owned-bun-apart-run-')),
  )
  const reportDirectory = await mkdtemp(
    join(tmpdir(), 'codebook-owned-bun-apart-report-'),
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
    program: '/opt/bun/bin/bun',
    args: ['test'],
    report: {
      directory: reportDirectory,
      file: join(reportDirectory, 'bun-report.xml'),
    },
    holdToken: HOLD_ID,
  }
  const events: Array<{ type: string; detail: unknown }> = []
  let tracker: vscode.DebugAdapterTracker | undefined
  let trackerFactory: vscode.DebugAdapterTrackerFactory | undefined
  let exitCode: number | null = null
  /** The cited test's window as the test bootstrap keeps it: closed until the test body runs. */
  let testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  /** The file the run's release named for the count, as the test bootstrap keeps it from its release on. */
  let entriesFileNamedAtRelease: string | undefined
  /** The fake bootstrap's `afterAll`, once the test process ended: it writes the text the test names into the file the release named; a release that removed the report folder makes the write fail, as the real one's does. */
  const writeCountFileAtEnd = async (): Promise<void> => {
    if (entriesFileNamedAtRelease === undefined) return
    await writeFile(entriesFileNamedAtRelease, countFileText).catch(
      () => undefined,
    )
  }
  /** The test pauses at the declared stop in its first attempt, at the owned breakpoint, which names its id. */
  const pauseAtStop = (): void => {
    testWindow = { insideTest: true, testsEntered: 1 }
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
  /** Answers one `Runtime.evaluate` over the CDP connection as the test bootstrap does: the cited test's window, the release of the hold (which keeps the count's file and lets the test run on to the stop), the working folder, and the hold, which the test reached. */
  const answerEvaluate = async (expression: string): Promise<unknown> => {
    if (expression.includes('.testWindow'))
      return { result: { type: 'object', value: testWindow } }
    if (expression.includes('.release(')) {
      const named = /\.release\(("(?:[^"\\]|\\.)*")\)/.exec(expression)?.[1]
      entriesFileNamedAtRelease =
        named === undefined ? undefined : String(JSON.parse(named))
      queueMicrotask(pauseAtStop)
      return { result: { type: 'boolean', value: true } }
    }
    if (expression.includes('process.cwd()'))
      return { result: { type: 'string', value: workingFolder } }
    return { result: { type: 'boolean', value: true } }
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
      // The final continuation lets the test finish: its process exits with code 0.
      if (command === 'continue') {
        exitCode = 0
        return {}
      }
      if (command === 'stackTrace') {
        const stackFrames = [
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
        }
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
        }
      throw new Error(`Unexpected request ${command}`)
    },
  }
  /** The run's owned breakpoint: the debugger verifies it at once, on its declared line and column. */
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
  class OutputTerminal {
    readonly terminal = { name: 'Codebook · Test output' }
    async ready(): Promise<void> {}
    write(): void {}
    reveal(): void {}
    dispose(): void {}
  }
  const editor = {
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    SourceBreakpoint: class {},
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
            // The bootstrap's afterAll wrote its file before the process ended.
            await writeCountFileAtEnd()
            return { exitCode, signal: null, output: ' 1 pass\n' }
          },
          async waitForExit() {
            if (exitCode === null) return undefined
            await writeCountFileAtEnd()
            return { exitCode, signal: null }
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
    bun: { executable: '/opt/bun/bin/bun', version: '1.4.5' },
    summary: launch.execution,
  }
  const run = new module.OwnedNodeTestRun(
    directory,
    configuration,
    // A Bun plan's run gets no external Node, as the run factory gives it none.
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

// Value: protects=/gstack-ship pass 3 F1 at the run: a Bun run that captured its stop inside the cited test, and whose count's file holds the bootstrap's marker of an onTestFinished callback registered apart once the test ended, attributes no stop to the cited test though Bun's report confirms the test passed: reportRefusal, which the history's seal reads as partial, and the journal's node-test.stops-unattributed name that cause; fails_when=the marker reads as an unread count, so the run gives the generic "Codebook could not read how many times Bun ran the cited test" sentence (387d9270), which points the learner at retries instead of the callback, or reads as one attempt, so the stops stay citable beside a pass Bun alone might not give; why_new=the run knew no such marker; seam=none (the harness reproduces ownedNodeTestRunBun.test.ts's default path, whose harness that file keeps local); no_claim=the service's seal of a refused Bun run as partial (nodeTestBunReportRefusal tests), and that the real bootstrap writes the marker (the real-Bun tests above)
test('a Bun run whose bootstrap marked an onTestFinished callback registered apart attributes its stops to no test with that cause once Bun’s report confirms the test passed', async (t) => {
  // Arrange
  const { run, events } = await bunRunWithCountFile(t, 'callback-apart')
  await run.prepare()

  // Act
  const result = await run.complete()
  await run.stop()

  // Assert
  assert.equal(describeNodeTestResult(result), 'Test passed · exit code 0')
  assert.equal(
    run.reportRefusal,
    "Codebook registered an onTestFinished callback that the cited test of packages/app/test/slug.test.ts registered in another timer's work, or in its own timer that fired inside such work, outside the test's async context (Bun ends such a callback without a done call, where Bun alone could wait for one and fail the test by its timeout, so Bun's report may not show the result Bun alone gives), so no stop of the run can be attributed to the cited test; Codebook requires a cited test whose onTestFinished callbacks Bun runs as without Codebook.",
  )
  assert.deepEqual(
    events.filter((event) => event.type === 'node-test.stops-unattributed'),
    [
      {
        type: 'node-test.stops-unattributed',
        detail: {
          reason:
            "Codebook registered an onTestFinished callback that the cited test of packages/app/test/slug.test.ts registered in another timer's work, or in its own timer that fired inside such work, outside the test's async context (Bun ends such a callback without a done call, where Bun alone could wait for one and fail the test by its timeout, so Bun's report may not show the result Bun alone gives), so no stop of the run can be attributed to the cited test; Codebook requires a cited test whose onTestFinished callbacks Bun runs as without Codebook.",
          elapsedMs: 10,
        },
      },
    ],
  )
})

// Value: protects=the run test above changes nothing for a count: the same harness run whose count's file holds 1 keeps its stops attributed to the cited test once Bun's report confirms it passed, so the marker, not the harness, makes the withdrawal; fails_when=the reduced harness withdraws the stops of every run (then the test above proves nothing about the marker); why_new=guard of the reduced harness, green on 387d9270 too; seam=none; no_claim=a count above 1 (ownedNodeTestRunBun.test.ts's retry tests)
test('the same Bun run whose count file holds 1 keeps its stops once Bun’s report confirms the test passed', async (t) => {
  // Arrange
  const { run, events } = await bunRunWithCountFile(t, '1')
  await run.prepare()

  // Act
  const result = await run.complete()
  await run.stop()

  // Assert
  assert.equal(describeNodeTestResult(result), 'Test passed · exit code 0')
  assert.equal(run.reportRefusal, undefined)
  assert.deepEqual(
    events.filter((event) => event.type === 'node-test.stops-unattributed'),
    [],
  )
})

/**
 * Reads the packaged README's section on Bun's test runner, from its heading to the next heading of the same level; tests run from `dist/tests`.
 * @returns The section's text, or an empty string when the heading is missing.
 */
async function readmeBunTestSection(): Promise<string> {
  const readme = await readFile(
    join(__dirname, '..', '..', 'README.md'),
    'utf8',
  )
  const start = readme.indexOf("#### Tests on Bun's test runner (MCP API 1.47)")
  if (start < 0) return ''
  const end = readme.indexOf('\n#### ', start + 1)
  return readme.slice(start, end < 0 ? undefined : end)
}

// Value: protects=/gstack-ship pass 3 F1 in the README: an onTestFinished callback that the test registers in another timer's work, or in its own timer that fires inside such work, is one that Codebook registers outside the test's async context, which Bun ends also without a done where Bun alone could wait for it and fail the test by its timeout, so the run attributes no stop to the cited test and the history seals partial even when the test passed, with the run's sentence; fails_when=the README still says only that Bun ends such a callback (a learner then takes the replayed pass for the result Bun alone gives), or drops the sentence a learner sees; why_new=the run now withdraws the stops beside a callback registered apart; seam=none; no_claim=that the run behaves this way (the run test above)
test('the README says a Bun run whose onTestFinished callback Codebook registered apart has its stops attributed to no test', async () => {
  // Arrange
  const section = await readmeBunTestSection()

  // Act
  const missing = [
    "The bootstrap runs each callback with the `AsyncLocalStorage` values that Bun gives it without Codebook, and so does an `onTestFinished` callback that the test registers in another timer's work or in its own timer that fires inside such work: Codebook registers such a callback outside the test's async context, so Bun ends it also when it takes no `done`, where Bun alone could wait for that `done` and fail the test by its timeout (when the test registered it inside an `AsyncLocalStorage` context of its own), and the run then attributes no stop to the cited test, as after a refused report: the history seals partial even when the test passed, with `Codebook registered an onTestFinished callback that the cited test of <testFile> registered in another timer's work, … (…)`.",
  ].filter((phrase) => !section.includes(phrase))

  // Assert
  assert.deepEqual(missing, [])
})

// Value: protects=/gstack-ship pass 3 F1 in the node-test help: beside the ran-again sentence, the help says the bootstrap writes a marker instead of the count for an onTestFinished callback that it registered outside the test's async context, and quotes the run's sentence with its placeholder, so an agent reading captureMissing's reason can tell this cause from a retry; fails_when=the help quotes only the ran-again and unread-count sentences, so the agent asks the learner about retries; why_new=the run now gives this sentence; seam=none; no_claim=the README's wording (the test above)
test('the node-test help quotes the sentence of an onTestFinished callback registered apart beside the ran-again one', () => {
  // Arrange
  const { limits } = nodeTestBunHelp()

  // Act
  const ranAgainLimit = limits.find((limit) =>
    limit.startsWith(
      'A test that Bun runs more than once through its retry or repeats option',
    ),
  )

  // Assert
  assert.ok(
    ranAgainLimit?.endsWith(
      "A test whose first attempt passes keeps its stops, also with a retry option. The bootstrap writes a marker instead of the count when it registered an onTestFinished callback that the test registers in another timer's work, or in its own timer that fires inside such work, outside the test's async context, where Bun ends it also when it takes no done, while Bun alone could wait for that done and fail the test by its timeout (when the test registered it inside an AsyncLocalStorage context of its own): the run's stops are then attributed to no test for good, also when the test passed, and the history seals partial (\"Codebook registered an onTestFinished callback that the cited test of <testFile> registered in another timer's work, or in its own timer that fired inside such work, outside the test's async context (Bun ends such a callback without a done call, where Bun alone could wait for one and fail the test by its timeout, so Bun's report may not show the result Bun alone gives), so no stop of the run can be attributed to the cited test; Codebook requires a cited test whose onTestFinished callbacks Bun runs as without Codebook.\").",
    ),
    ranAgainLimit,
  )
})
