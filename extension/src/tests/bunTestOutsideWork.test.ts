import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import {
  bunTestHoldGlobalName,
  bunTestHoldReachedExpression,
  bunTestHoldReleaseExpression,
  bunTestWindowExpression,
} from '../runtimeSupport/bunTestHold'
import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { launchNodeTest } from '../utils/launchNodeTest'
import { planBunTestExecution } from '../utils/planBunTestExecution'
import { prepareBunTestLaunch } from '../utils/prepareBunTestLaunch'

import { removeTestFolder } from './utils/removeTestFolder'

/** How long one real Bun case may take before the test fails, a slow runner's cold Bun start included. */
const BUN_CASE_TIMEOUT_MS = 60_000
/** How long a wait on the real Bun (its inspector announcement, the hold, its exit) may take. */
const BUN_STEP_TIMEOUT_MS = 20_000

/** The library every fixture test calls: each call pauses at its `debugger` statement with the caller's `origin`, which names the work that called it. */
const LIBRARY_TEXT = [
  'export function touch(origin: string): number {',
  '  debugger',
  '  return origin.length',
  '}',
  '',
].join('\n')

/** The lines every fixture test file starts with: Bun's test API, the library, and a promise the work outside the test settles once it called the library, which the test awaits. */
const FIXTURE_HEAD = [
  "import { beforeAll, expect, test } from 'bun:test'",
  "import { touch } from '../src/lib'",
  '',
  'let outsideWorkRan: () => void = () => undefined',
  'const outsideWorkDone = new Promise<void>((resolve) => {',
  '  outsideWorkRan = resolve',
  '})',
  "const citedTestRuns = (): boolean => Reflect.get(globalThis, 'citedTestRuns') === true",
  'void beforeAll',
  '',
]

/** The compiled files whose frames are Codebook's: the test bootstrap and the marks of the timers' work it loads. */
const BOOTSTRAP_FILES = new Set(['bunTestBootstrap.js', 'bunTestTimers.js'])

/** A pause the fixture's library made: who called it, the cited test's window as the run reads it there, why the bootstrap keeps no window (the hold's `testWindowAbsence`, `null` while it keeps one), and how many frames of Codebook's bootstrap its call stack shows. */
type ObservedPause = {
  origin: unknown
  window: unknown
  absence: unknown
  bootstrapFrames: number
}

/** What a case changes besides its test file. */
type CaseOptions = {
  /** The text of a test preload that the fixture's `bunfig.toml` names, which Bun loads before the test bootstrap. */
  bunfigPreload?: string
  /** More files of the fixture, by their path from its root (a module that the preload imports, for example). */
  files?: Record<string, string>
  /** The hold is released while the first pause after it was reached holds the test process, as the run releases it at a pause of its own breakpoint; the window is then read once more at that pause, whose second reading is named `once released`. */
  releasesAtPause?: boolean
}

/**
 * Runs one fixture test file under a real `bun test` launched as the run launches it (the test bootstrap, its hold and its window), and reads at each pause of the library who called it and the cited test's window, through the expression and the CDP read the run uses.
 * @param t - The test; its end removes the folders and ends Bun.
 * @param testText - The fixture's test file, one test titled `cited`.
 * @param options - What the case changes besides its test file ({@link CaseOptions}).
 * @returns Bun's exit, its output, the pauses in order, and what failed while a pause was read.
 */
async function pausesOfCitedTest(
  t: TestContext,
  testText: string,
  options: CaseOptions = {},
) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-outside-work-')),
  )
  t.after(() => removeTestFolder(root))
  await mkdir(join(root, 'src'))
  await mkdir(join(root, 'test'))
  await writeFile(
    join(root, 'package.json'),
    '{ "name": "bun-outside-work-fixture", "private": true }\n',
  )
  if (options.bunfigPreload !== undefined) {
    await writeFile(
      join(root, 'bunfig.toml'),
      '[test]\npreload = ["./preload.ts"]\n',
    )
    await writeFile(join(root, 'preload.ts'), options.bunfigPreload)
  }
  for (const [path, text] of Object.entries(options.files ?? {}))
    await writeFile(join(root, path), text)
  await writeFile(join(root, 'src', 'lib.ts'), LIBRARY_TEXT)
  await writeFile(join(root, 'test', 'cited.test.ts'), testText)
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: { bookId: 'outside', revision: 1, nodeId: 'outside', anchorIndex: 0 },
    testFile: 'test/cited.test.ts',
    testHash: sha256(testText),
    testTitles: ['cited'],
    source: {
      path: 'src/lib.ts',
      hash: sha256(LIBRARY_TEXT),
      line: 3,
      column: 3,
    },
    inspections: [{ path: 'origin', mode: 'value', required: true }],
  }
  const plan = await planBunTestExecution({
    root,
    testFile: join(root, configuration.testFile),
  })
  const launch = await prepareBunTestLaunch(root, configuration, plan)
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
  /** Evaluates one expression in the test process, as the run reads the hold and the window. */
  const evaluate = async (expression: string): Promise<unknown> =>
    (
      await connected.request('Runtime.evaluate', {
        expression,
        returnByValue: true,
      })
    ).result.value
  const pauses: ObservedPause[] = []
  /** Reads why the bootstrap keeps no window, as the hold records it. */
  const absenceExpression = `globalThis[${JSON.stringify(bunTestHoldGlobalName(launch.holdToken))}]?.testWindowAbsence ?? null`
  /** What failed while a pause was read, named in the assertions instead of rejecting unhandled. */
  const failures: string[] = []
  connected.on('Debugger.paused', (event) => {
    const [frame] = event.callFrames
    if (!frame) return
    void (async () => {
      try {
        const origin = await connected.request('Debugger.evaluateOnCallFrame', {
          callFrameId: frame.callFrameId,
          expression: 'origin',
          returnByValue: true,
        })
        const bootstrapFrames = event.callFrames.filter(({ url }) =>
          BOOTSTRAP_FILES.has(basename(url)),
        ).length
        pauses.push({
          origin: origin.result.value,
          // The run reads the window with a global evaluate through its CDP connection.
          window: await evaluate(bunTestWindowExpression(launch.holdToken)),
          absence: await evaluate(absenceExpression),
          bootstrapFrames,
        })
        // The first pause after the hold was reached releases it, when the case says so.
        if (
          options.releasesAtPause &&
          !pauses.some(({ origin: called }) => called === 'once released') &&
          (await evaluate(bunTestHoldReachedExpression(launch.holdToken))) ===
            true
        ) {
          await evaluate(bunTestHoldReleaseExpression(launch.holdToken))
          pauses.push({
            origin: 'once released',
            window: await evaluate(bunTestWindowExpression(launch.holdToken)),
            absence: await evaluate(absenceExpression),
            bootstrapFrames,
          })
        }
      } catch (error) {
        failures.push(`reading a pause: ${String(error)}`)
      } finally {
        // The pause runs on whatever its reads gave, so a failed read never holds the test until its timeout. Resumed from its last pause, Bun can exit before its inspector answers the resume; the result wait decides.
        await connected.request('Debugger.resume', {}).catch(() => undefined)
      }
    })()
  })
  await connected.request('Debugger.enable', {})
  await connected.request('Runtime.runIfWaitingForDebugger', undefined)
  // A case that releases the hold at a pause waits for the result alone: its test can end, and Bun with it, before a read of the hold here.
  if (!options.releasesAtPause) {
    await waitUntil(
      async () =>
        (await evaluate(bunTestHoldReachedExpression(launch.holdToken))) ===
        true,
      'the Bun test hold',
      BUN_STEP_TIMEOUT_MS,
    )
    // Once released, Bun can exit before its inspector answers the release; the result wait decides.
    evaluate(bunTestHoldReleaseExpression(launch.holdToken)).catch(
      () => undefined,
    )
  }
  const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))
  return { result, pauses, failures }
}

/**
 * The pauses of a case as most tests compare them: who called the library, and the window read there.
 * @param pauses - The pauses observed.
 * @returns Each pause's origin and window, in order.
 */
function originsAndWindows(
  pauses: ObservedPause[],
): Array<Pick<ObservedPause, 'origin' | 'window'>> {
  return pauses.map(({ origin, window }) => ({ origin, window }))
}

/**
 * The pauses of a case that keeps no window, as its tests compare them: who called the library, the window read there, and why the bootstrap keeps none.
 * @param pauses - The pauses observed.
 * @returns Each pause's origin, window and absence reason, in order.
 */
function originsWindowsAndAbsences(
  pauses: ObservedPause[],
): Array<Pick<ObservedPause, 'origin' | 'window' | 'absence'>> {
  return pauses.map(({ origin, window, absence }) => ({
    origin,
    window,
    absence,
  }))
}

/** The window a pause of the cited test's own work reads: the test runs, and it is the first test Bun entered. */
const INSIDE_CITED_TEST = { insideTest: true, testsEntered: 1 }
/** The window a pause reads in work scheduled outside the cited test that runs while the test runs. */
const OUTSIDE_CITED_TEST = { insideTest: false, testsEntered: 1 }

// Value: protects=crf#08 on a real bun test: a setTimeout that the test file scheduled while it loaded, and that keeps rescheduling itself, calls the library while the cited test runs, and its pause reads outside the cited test, so the run journals it as node-test.stop-outside-test instead of capturing it as the test's stop; the test's own call still reads inside; fails_when=the window reads only whether a test runs, so the load-time timer's pause counts as the cited test's (8bc12f15); no_claim=the run's journal and resume of such a pause (ownedNodeTestRunBun.test.ts).
test(
  'a pause in a timer that the test file set while it loaded reads outside the cited test, though the test runs',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'function pollUntilTheTestRuns(): void {',
      '  if (!citedTestRuns()) {',
      '    setTimeout(pollUntilTheTestRuns, 5)',
      '    return',
      '  }',
      "  touch('load-time timer')",
      '  outsideWorkRan()',
      '}',
      'setTimeout(pollUntilTheTestRuns, 5)',
      '',
      "test('cited', async () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'load-time timer', window: OUTSIDE_CITED_TEST },
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=crf#08 for a beforeAll hook on a real bun test: a setInterval that the test file's beforeAll scheduled, before the cited test's window opened, calls the library while the test runs, and its pause reads outside the cited test; fails_when=the beforeAll timer's pause counts as the cited test's (8bc12f15); no_claim=a describe's beforeAll, which Bun runs the same way.
test(
  'a pause in a timer that a beforeAll hook set reads outside the cited test, though the test runs',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'beforeAll(() => {',
      '  const poll = setInterval(() => {',
      '    if (!citedTestRuns()) return',
      '    clearInterval(poll)',
      "    touch('beforeAll timer')",
      '    outsideWorkRan()',
      '  }, 5)',
      '})',
      '',
      "test('cited', async () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'beforeAll timer', window: OUTSIDE_CITED_TEST },
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=what the README counts as another timer's work on a real bun test (OCR delegate 4, finding 11): a load-time setImmediate that keeps rescheduling itself calls the library while the cited test runs, and so do a setImmediate and a setTimeout that another timer's callback sets in turn, and each pause reads outside the cited test; fails_when=setImmediate's callbacks are not marked, or the timers that marked work sets count as the running test's; no_claim=a timer set past an I/O callback of such work.
test(
  'a pause in a load-time setImmediate, or in a timer that another timer set in turn, reads outside the cited test',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'let calls = 0',
      'const called = (): void => {',
      '  calls += 1',
      '  if (calls === 3) outsideWorkRan()',
      '}',
      'function pollUntilTheTestRuns(): void {',
      '  if (!citedTestRuns()) {',
      '    setImmediate(pollUntilTheTestRuns)',
      '    return',
      '  }',
      "  touch('load-time setImmediate')",
      '  called()',
      '  setImmediate(() => {',
      "    touch('setImmediate in turn')",
      '    called()',
      '    setTimeout(() => {',
      "      touch('setTimeout in turn')",
      '      called()',
      '    }, 1)',
      '  })',
      '}',
      'setImmediate(pollUntilTheTestRuns)',
      '',
      "test('cited', async () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'load-time setImmediate', window: OUTSIDE_CITED_TEST },
      { origin: 'setImmediate in turn', window: OUTSIDE_CITED_TEST },
      { origin: 'setTimeout in turn', window: OUTSIDE_CITED_TEST },
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=the timers that the cited test's own beforeEach and afterEach set stay the test's on a real bun test, as the README says (OCR delegate 4, finding 11): a timer of the file's beforeEach that fires in the test's body, and one that its afterEach waits for, pause inside the cited test; fails_when=a timer counts as the test's only when the test's own function set it, so a stop the test reaches through its set-up is resumed as another timer's; no_claim=a bunfig.toml preload's beforeEach, which runs before the window opens.
test(
  'a pause in a timer that the cited test’s beforeEach or afterEach set reads inside it',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { afterEach, beforeEach } from 'bun:test'",
      ...FIXTURE_HEAD,
      'let setUpRan: () => void = () => undefined',
      'const setUpDone = new Promise<void>((resolve) => {',
      '  setUpRan = resolve',
      '})',
      'beforeEach(() => {',
      '  setTimeout(() => {',
      "    touch('timer of beforeEach')",
      '    setUpRan()',
      '  }, 5)',
      '})',
      'afterEach(async () => {',
      '  await new Promise<void>((resolve) => {',
      '    setTimeout(() => {',
      "      touch('timer of afterEach')",
      '      resolve()',
      '    }, 5)',
      '  })',
      '})',
      '',
      "test('cited', async () => {",
      '  await setUpDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'timer of beforeEach', window: INSIDE_CITED_TEST },
      { origin: 'cited test', window: INSIDE_CITED_TEST },
      { origin: 'timer of afterEach', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=what the run's release at a pause of its own breakpoint relies on, on a real bun test (OCR delegate 2, R2-2): a load-time timer that keeps calling the library pauses the test process while its tests are held, the hold is released at that pause, no test has begun at the same pause then, and the cited test runs once the paused callback ended and reads its own pause inside; fails_when=Bun runs the released test inside the paused callback, so the test's pauses would come before the run resumed the timer's, or a release at a pause starts no test; why_changed=A5 (/gstack-ship pass 2, Codex structured review): the flag that tells the callback ended was set by every earlier call and never cleared, so the test passed on an earlier call's flag even if the cited test began inside the call that released the hold; each call now clears it right before its pause; seam=none; no_claim=the run's own release (ownedNodeTestRunBun.test.ts), and a callback that runs the event loop after the release (the next test).
test(
  'a hold released at a pause of a load-time timer starts the cited test only once that timer’s callback ended',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'function keepCalling(): void {',
      '  if (citedTestRuns()) return',
      "  Reflect.set(globalThis, 'callbackEnded', false)",
      "  touch('load-time timer')",
      "  Reflect.set(globalThis, 'callbackEnded', true)",
      '  setTimeout(keepCalling, 1)',
      '}',
      'setTimeout(keepCalling, 1)',
      '',
      "test('cited', () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      "  expect(Reflect.get(globalThis, 'callbackEnded')).toBe(true)",
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText, {
      releasesAtPause: true,
    })

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    const observed = originsAndWindows(pauses)
    assert.deepEqual(
      observed.filter(({ origin }) => origin !== 'load-time timer'),
      [
        {
          origin: 'once released',
          window: { insideTest: false, testsEntered: 0 },
        },
        { origin: 'cited test', window: INSIDE_CITED_TEST },
      ],
    )
    // However often the timer paused before the test began, none of its pauses is the test's.
    assert.ok(
      observed
        .filter(({ origin }) => origin === 'load-time timer')
        .every(
          ({ window }) =>
            typeof window === 'object' &&
            window !== null &&
            Reflect.get(window, 'insideTest') === false,
        ),
    )
  },
)

// Value: protects=A5 and A4 (/gstack-ship pass 2, Codex structured review) on a real bun test: a load-time timer's call in which the run releases the hold at a pause goes on to run the event loop (Bun's expect(promise).resolves), so Bun begins the cited test inside that call; the test's own pause then reads no window, from which the run withdraws its stops' attribution, since nothing tells the test's work from that call's there; fails_when=the test that began inside the call reads inside the cited test, so a pause of the timer's work after its event loop ran would count as the test's (9ade2276); why_new=the release-order test never ran the event loop after the release; seam=none; no_claim=the run's withdrawal sentence (ownedNodeTestRunBun.test.ts), and a callback that awaits instead, whose continuation stays the stated limit.
test(
  'the cited test that a released load-time timer’s call begins inside its event loop reads no window',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'function keepCalling(): void {',
      '  if (citedTestRuns()) return',
      "  Reflect.set(globalThis, 'callbackEnded', false)",
      "  touch('load-time timer')",
      '  expect(Bun.sleep(30)).resolves.toBeUndefined()',
      "  Reflect.set(globalThis, 'callbackEnded', true)",
      '  setTimeout(keepCalling, 1)',
      '}',
      'setTimeout(keepCalling, 1)',
      '',
      "test('cited', () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      "  const where = Reflect.get(globalThis, 'callbackEnded') === true ? 'after the call' : 'inside the call'",
      '  touch(`cited test ${where}`)',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText, {
      releasesAtPause: true,
    })

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(
      originsAndWindows(pauses).filter(
        ({ origin }) => origin !== 'load-time timer',
      ),
      [
        {
          origin: 'once released',
          window: { insideTest: false, testsEntered: 0 },
        },
        { origin: 'cited test inside the call', window: null },
      ],
    )
  },
)

// Value: protects=AC3 c on a real bun test: the cited test's own calls before and after a load-time timer's pause read inside it, while the timer's pause between them reads outside, so a stop captured from the test's own work keeps its attribution; fails_when=the timer's pause between the test's own pauses reads inside the cited test (8bc12f15); no_claim=the run's two-stop journal (ownedNodeTestRunBun.test.ts).
test(
  'the cited test’s own pauses before and after a load-time timer’s pause read inside it, and the timer’s pause outside',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'const poll = setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  clearInterval(poll)',
      "  touch('load-time timer')",
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      "  touch('cited test before')",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  touch('cited test after')",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'cited test before', window: INSIDE_CITED_TEST },
      { origin: 'load-time timer', window: OUTSIDE_CITED_TEST },
      { origin: 'cited test after', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=the cited test's own timer stays its work on a real bun test: a setTimeout that the test itself scheduled calls the library, and its pause reads inside the cited test; fails_when=the bootstrap marks every timer callback as outside work, so a stop the test reaches through its own timer is never captured; no_claim=a timer that a file beforeEach scheduled, which the window counts as the test's too.
test(
  'a pause in a timer that the cited test set reads inside it',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      "test('cited', async () => {",
      '  await new Promise<void>((resolve) => {',
      '    setTimeout(() => {',
      "      touch('cited test timer')",
      '      resolve()',
      '    }, 5)',
      '  })',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'cited test timer', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=case (v) of Issue 396's E1 on a real bun test: an async callback of a load-time setInterval awaits once, then calls the library while the cited test runs, and its pause still reads outside the cited test, because the mark follows the callback past its await; fails_when=the mark lasts only while the callback runs synchronously, or the window reads only whether a test runs (8bc12f15); no_claim=a promise continuation that the test file attached while it loaded, which stays the stated limit.
test(
  'a pause in a load-time timer’s async callback after an await reads outside the cited test',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'let fired = false',
      'const poll = setInterval(async () => {',
      '  if (fired || !citedTestRuns()) return',
      '  fired = true',
      '  clearInterval(poll)',
      '  await new Promise<void>((resolve) => setTimeout(resolve, 5))',
      "  touch('load-time timer after await')",
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'load-time timer after await', window: OUTSIDE_CITED_TEST },
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=the node:timers functions are marked too on a real bun test: a setInterval that the test file imported from node:timers and scheduled while it loaded calls the library while the cited test runs, and its pause reads outside the cited test; fails_when=node:timers hands a library timer functions that the marks do not reach (the module reads the global functions when it is first loaded, after the bootstrap replaced them); no_claim=a node:timers loaded before the bootstrap (the next test), and node:timers/promises, whose promise continuations stay the stated limit.
test(
  'a pause in a load-time timer from node:timers reads outside the cited test',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { setInterval as everyFewMilliseconds, clearInterval as stopPolling } from 'node:timers'",
      ...FIXTURE_HEAD,
      'const poll = everyFewMilliseconds(() => {',
      '  if (!citedTestRuns()) return',
      '  stopPolling(poll)',
      "  touch('node:timers timer')",
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'node:timers timer', window: OUTSIDE_CITED_TEST },
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=the functions of a node:timers module that a bunfig.toml test preload loaded before the test bootstrap are marked too on a real bun test: a setInterval that the test file reads from that module and schedules while it loads calls the library while the cited test runs, and its pause reads outside the cited test; fails_when=only the global timer functions are replaced, which a module Bun already made does not read again; no_claim=a timer function that the preload itself took, or a named import of such a module, which stay the stated limit.
test(
  'a pause in a load-time timer from a node:timers module that a bunfig.toml preload loaded reads outside the cited test',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      "const nodeTimers = require('node:timers')",
      'const poll = nodeTimers.setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  nodeTimers.clearInterval(poll)',
      "  touch('node:timers timer')",
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText, {
      bunfigPreload: "require('node:timers')\n",
    })

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'node:timers timer', window: OUTSIDE_CITED_TEST },
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=a timer that the cited test's first attempt left behind is not the second attempt's work on a real bun test: the first attempt sets a setInterval and fails, its retry runs the test again, and the interval then calls the library; its pause reads outside the attempt that runs, whose own call still reads inside; fails_when=a timer counts as the test's whenever some attempt of it set the timer, so the replay shows the failed attempt's values as the attempt's that Bun's report shows (8bc12f15); no_claim=a promise continuation of the earlier attempt, which stays the stated limit.
test(
  'a pause in a timer that an earlier attempt of the cited test left behind reads outside the attempt that runs',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'let attempts = 0',
      'test(',
      "  'cited',",
      '  async () => {',
      '    attempts += 1',
      '    if (attempts === 1) {',
      '      const poll = setInterval(() => {',
      '        if (attempts < 2) return',
      '        clearInterval(poll)',
      "        touch('timer of attempt 1')",
      '        outsideWorkRan()',
      '      }, 5)',
      "      throw new Error('attempt 1 fails')",
      '    }',
      '    await outsideWorkDone',
      "    expect(touch('attempt 2')).toBe(9)",
      '  },',
      '  { retry: 1 },',
      ')',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      {
        origin: 'timer of attempt 1',
        window: { insideTest: false, testsEntered: 2 },
      },
      { origin: 'attempt 2', window: { insideTest: true, testsEntered: 2 } },
    ])
  },
)

// Value: protects=why the run attributes no stop of a test that Bun ran more than once: on a real bun test a callback of the first attempt's own timer is waiting when the attempt fails, goes on in the second attempt and calls the library, and its pause reads as the second attempt's work, which nothing at the pause can tell; fails_when=such a pause reads outside or reads no window: then the run could attribute the stops of a retried test's last attempt, and its rule (bunTestRanAgainText.ts) would be stricter than it needs to be; no_claim=the run's rule itself (ownedNodeTestRunBun.test.ts).
test(
  'work that an earlier attempt of the cited test left waiting reads as the attempt that runs',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'let attempts = 0',
      'let secondAttemptBegan: () => void = () => undefined',
      'const secondAttemptBegins = new Promise<void>((resolve) => {',
      '  secondAttemptBegan = resolve',
      '})',
      'test(',
      "  'cited',",
      '  async () => {',
      '    attempts += 1',
      '    if (attempts === 1) {',
      '      await new Promise<void>((resolve) => {',
      '        setTimeout(async () => {',
      '          resolve()',
      '          await secondAttemptBegins',
      "          touch('left by attempt 1')",
      '          outsideWorkRan()',
      '        }, 5)',
      '      })',
      "      throw new Error('attempt 1 fails')",
      '    }',
      '    secondAttemptBegan()',
      '    await outsideWorkDone',
      "    expect(touch('attempt 2')).toBe(9)",
      '  },',
      '  { retry: 1 },',
      ')',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      {
        origin: 'left by attempt 1',
        window: { insideTest: true, testsEntered: 2 },
      },
      { origin: 'attempt 2', window: { insideTest: true, testsEntered: 2 } },
    ])
  },
)

// Value: protects=the running test's own callbacks run in no context of Codebook's on a real bun test: the first attempt's own timer calls its done with an error, Bun enters the second attempt within that call, and the second attempt's pause still reads inside it; fails_when=the marks run the test's own timers in an async context, which Bun then runs the next attempt in, so every stop of that attempt reads outside the test and is never captured; no_claim=an attempt that another timer's done(error) began (the next test).
test(
  'a pause of the attempt that the cited test’s own timer began through done(error) reads inside it',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'let attempts = 0',
      'test(',
      "  'cited',",
      '  (done: (error?: Error) => void) => {',
      '    attempts += 1',
      '    if (attempts === 1) {',
      "      setTimeout(() => done(new Error('attempt 1 fails')), 5)",
      '      return',
      '    }',
      "    expect(touch('attempt 2')).toBe(9)",
      '    done()',
      '  },',
      '  { retry: 1 },',
      ')',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'attempt 2', window: { insideTest: true, testsEntered: 2 } },
    ])
  },
)

// Value: protects=an attempt that began in another timer's work is never guessed at on a real bun test: a timer that the test file set while it loaded calls the first attempt's done with an error, Bun enters the second attempt within that call, so the second attempt's own work cannot be told from the timer's, and its pause reads no window, from which the run withdraws its stops' attribution; fails_when=that attempt's pauses read inside the test (work that cannot be told apart is then claimed) or outside it (a stop of the test is then resumed as another timer's); no_claim=the withdrawal's sentence and journal (ownedNodeTestRunBun.test.ts).
test(
  'a pause of an attempt that another timer began through done(error) reads no window',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'let attempts = 0',
      'let finishAttempt: ((error?: Error) => void) | undefined',
      'const poll = setInterval(() => {',
      '  if (finishAttempt === undefined) return',
      '  clearInterval(poll)',
      "  finishAttempt(new Error('attempt 1 fails'))",
      '}, 5)',
      'test(',
      "  'cited',",
      '  (done: (error?: Error) => void) => {',
      '    attempts += 1',
      '    if (attempts === 1) {',
      '      finishAttempt = done',
      '      return',
      '    }',
      "    expect(touch('attempt 2')).toBe(9)",
      '    done()',
      '  },',
      '  { retry: 1 },',
      ')',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'attempt 2', window: null },
    ])
  },
)

// Value: protects=the marks leave the registration of the file's tests alone on a real bun test: a file that waits for a timer at its top level and registers its test in that timer's callback runs the test to its end, and the test's pause reads inside it; fails_when=a callback that fires while the file loads runs in an async context, in which Bun 1.4.5 takes the test for one with a done parameter that is never called, so the learner's passing test times out under Codebook; no_claim=a test registered after the file loaded, which Bun refuses.
test(
  'a test that the file registers in a timer’s callback while it loads runs to its end, and its pause reads inside it',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'await new Promise<void>((resolve) => {',
      '  setTimeout(() => {',
      "    test('cited', () => {",
      "      expect(touch('cited test')).toBe(10)",
      '    })',
      '    resolve()',
      '  }, 5)',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=the marks leave the cited test's own callbacks alone on a real bun test: an onTestFinished callback that the test registers in its own timer's callback runs and lets the test end; fails_when=the test's own timer callbacks run in an async context, in which Bun 1.4.5 takes the onTestFinished callback for one with a done parameter that is never called, so the learner's passing test times out under Codebook; no_claim=an onTestFinished callback registered in another timer's callback.
test(
  'an onTestFinished callback that the cited test registers in its own timer’s callback lets the test end',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { onTestFinished } from 'bun:test'",
      ...FIXTURE_HEAD,
      "test('cited', async () => {",
      '  await new Promise<void>((resolve) => {',
      '    setTimeout(() => {',
      '      onTestFinished(() => undefined)',
      "      touch('cited test timer')",
      '      resolve()',
      '    }, 5)',
      '  })',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'cited test timer', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=a server that a load-time timer's callback opens before the test serves the test's own requests on a real bun test (OCR delegate 1, finding 3): the pause in its handler reads inside the cited test; fails_when=a callback that fires before the test runs in an async context, which Bun keeps for every handler of what it opened, so the stop of the test's own request is resumed as another timer's and never captured; no_claim=a server opened in another timer's callback while the test runs, which the README names.
test(
  'a pause in the handler of a server that a load-time timer opened reads inside the cited test that requests it',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import http from 'node:http'",
      ...FIXTURE_HEAD,
      'const server = http.createServer((request, response) => {',
      "  touch('request handler')",
      "  response.end('ok')",
      '})',
      'const listening = new Promise<void>((resolve) => {',
      '  setTimeout(() => {',
      "    server.listen(0, '127.0.0.1', resolve)",
      '  }, 5)',
      '})',
      'beforeAll(() => listening)',
      '',
      "test('cited', async () => {",
      '  const address = server.address()',
      "  const port = typeof address === 'object' ? address?.port : 0",
      '  const response = await fetch(`http://127.0.0.1:${port}`)',
      "  expect(await response.text()).toBe('ok')",
      '  server.close()',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'request handler', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=a callback that a load-time timer was given bound to an earlier async context (AsyncResource.bind) is still another timer's work on a real bun test (OCR delegate 1, finding 4): its pause reads outside the cited test; fails_when=the mark is only the context's value, which the bound callback replaces with the one it was bound in, so the pause reads as the test's; no_claim=the asynchronous rest of such a callback.
test(
  'a pause in a load-time timer’s callback that is bound to an earlier async context reads outside the cited test',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { AsyncResource } from 'node:async_hooks'",
      ...FIXTURE_HEAD,
      'const poll = setInterval(',
      '  AsyncResource.bind(() => {',
      '    if (!citedTestRuns()) return',
      '    clearInterval(poll)',
      "    touch('bound load-time timer')",
      '    outsideWorkRan()',
      '  }),',
      '  5,',
      ')',
      '',
      "test('cited', async () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'bound load-time timer', window: OUTSIDE_CITED_TEST },
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=a library's timer that the test drives with Bun's fake clock is the test's work on a real bun test (OCR delegate 1, finding 7): a beforeAll hook installs fake timers and sets an interval, the test advances the clock, and the pause in the interval's callback reads inside the cited test; fails_when=a fake timer is marked by who set it, so the poll the test drives is never captured; no_claim=a third-party fake clock that other work advances.
test(
  'a pause in a fake timer that the cited test fires by advancing the clock reads inside it, whoever set it',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { jest } from 'bun:test'",
      ...FIXTURE_HEAD,
      'let ticks = 0',
      'beforeAll(() => {',
      '  jest.useFakeTimers()',
      '  setInterval(() => {',
      '    ticks += 1',
      "    touch('poller tick')",
      '  }, 1_000)',
      '})',
      '',
      "test('cited', () => {",
      '  jest.advanceTimersByTime(1_000)',
      '  expect(ticks).toBe(1)',
      '  jest.useRealTimers()',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'poller tick', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=the debugger's read of the window calls nothing of the test's on a real bun test (OCR delegate 1, finding 1): a test that spies on AsyncLocalStorage's getStore and counts its calls passes, with the read at its pause between them; fails_when=the read looks getStore up, so the learner's spy counts a call more than the test made and the passing test fails only under Codebook; no_claim=a spy on a function that Bun itself calls at a pause.
test(
  'the read of the window at a pause adds no call to a spy of the cited test',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { AsyncLocalStorage } from 'node:async_hooks'",
      "import { spyOn } from 'bun:test'",
      ...FIXTURE_HEAD,
      'const session = new AsyncLocalStorage<string>()',
      "test('cited', () => {",
      "  const getStore = spyOn(AsyncLocalStorage.prototype, 'getStore')",
      "  const user = session.run('ada', () => {",
      "    touch('cited test')",
      '    return session.getStore()',
      '  })',
      "  expect(user).toBe('ada')",
      '  expect(getStore).toHaveBeenCalledTimes(1)',
      '  getStore.mockRestore()',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=a test that mocks AsyncLocalStorage's getStore does not turn another timer's work into its own on a real bun test (OCR delegate 1, finding 1): with getStore answering a value of the test's, a load-time timer's pause still reads outside and the test's own inside; fails_when=the marks look getStore up, so the mocked answer stands for theirs; no_claim=a mock that a bunfig.toml preload installed before the bootstrap loaded.
test(
  'a getStore that the cited test mocks leaves a load-time timer’s pause outside it',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { AsyncLocalStorage } from 'node:async_hooks'",
      "import { jest, spyOn } from 'bun:test'",
      ...FIXTURE_HEAD,
      'const poll = setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  clearInterval(poll)',
      "  touch('load-time timer')",
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      "  spyOn(AsyncLocalStorage.prototype, 'getStore').mockReturnValue({ user: 'ada' })",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '  jest.restoreAllMocks()',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'load-time timer', window: OUTSIDE_CITED_TEST },
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=an onTestFinished callback that the cited test registers in another timer's work lets the test end on a real bun test (OCR delegate 1, finding 2): a listener of the test that a beforeAll interval calls registers it, and the test passes; fails_when=the callback is registered in the marks' async context, in which Bun 1.4.5 takes it for one with a done parameter that is never called, so the learner's passing test hangs only under Codebook; no_claim=the other functions of bun:test, which Bun does not read that way.
test(
  'an onTestFinished callback registered in another timer’s work lets the cited test end',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { EventEmitter } from 'node:events'",
      "import { onTestFinished } from 'bun:test'",
      ...FIXTURE_HEAD,
      'const bus = new EventEmitter()',
      'beforeAll(() => {',
      '  const poll = setInterval(() => {',
      '    if (!citedTestRuns()) return',
      '    clearInterval(poll)',
      "    bus.emit('tick')",
      '    outsideWorkRan()',
      '  }, 5)',
      '})',
      '',
      "test('cited', async () => {",
      "  bus.once('tick', () => onTestFinished(() => undefined))",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=the cited test's own timer stays its work also when it fires inside another timer's callback on a real bun test (OCR delegate 1, finding 10): a load-time timer's callback awaits a promise with expect().resolves, which runs the event loop, and the test's timer fires in it, as the flag that callback holds around its wait shows at the pause; its pause reads inside the cited test; fails_when=the mark of the callback around it reaches the test's own callback, or the own timer fires before or after that wait, which reads inside the test without the nested path; why_changed=/gstack-ship pass 3, final-range CodeRabbit CLI (item 8): the window alone read the same for an own timer that fired before the other timer's wait; seam=none; no_claim=a promise continuation of the test that such a callback drains, which reads outside.
test(
  'a pause in the cited test’s own timer that fires while another timer’s callback runs the event loop reads inside it',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      '// Whether the other timer’s callback is inside its wait, which runs the event loop: the own timer’s pause names it.',
      'let otherTimerWaits = false',
      'const poll = setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  clearInterval(poll)',
      '  const slow = new Promise<string>((resolve) => {',
      "    setTimeout(() => resolve('done'), 40)",
      '  })',
      '  otherTimerWaits = true',
      "  void expect(slow).resolves.toBe('done')",
      '  otherTimerWaits = false',
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      '  setTimeout(() => {',
      '    touch(`own timer, other timer waiting: ${otherTimerWaits}`)',
      '  }, 20)',
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      {
        origin: 'own timer, other timer waiting: true',
        window: INSIDE_CITED_TEST,
      },
    ])
  },
)

// Value: protects=a pause after the cited test reads outside it also when its last attempt began in another timer's work on a real bun test (OCR delegate 1, finding 9): the window is closed in the file's afterAll, whatever the attempt began in; fails_when=the read answers no window there, so the run captures an afterAll hook's pause (unattributed) instead of resuming it; no_claim=a pause in that attempt itself, which reads no window (the test above).
test(
  'a pause in an afterAll hook after an attempt that another timer began reads outside the cited test',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { afterAll } from 'bun:test'",
      ...FIXTURE_HEAD,
      'let attempts = 0',
      'let finishAttempt: ((error?: Error) => void) | undefined',
      'const poll = setInterval(() => {',
      '  if (finishAttempt === undefined) return',
      '  clearInterval(poll)',
      "  finishAttempt(new Error('attempt 1 fails'))",
      '}, 5)',
      'afterAll(() => {',
      "  touch('afterAll hook')",
      '})',
      'test(',
      "  'cited',",
      '  (done: (error?: Error) => void) => {',
      '    attempts += 1',
      '    if (attempts === 1) {',
      '      finishAttempt = done',
      '      return',
      '    }',
      '    done()',
      '  },',
      '  { retry: 1 },',
      ')',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      {
        origin: 'afterAll hook',
        window: { insideTest: false, testsEntered: 2 },
      },
    ])
  },
)

// Value: protects=a test sees Bun's own timer functions under Codebook on a real bun test: the promisify form, a callback's this and arguments, the callback a spy sees, the clock property Bun's fake timers set and test libraries look for, the refusal of a call without a function, and node:timers sharing the global functions; fails_when=the replaced timer functions lose a property, change an argument or a callback, or stop being the ones node:timers exports, so the learner's passing test fails only under Codebook; no_claim=String(setTimeout), which names the proxy.
test(
  'the timer functions behave as Bun’s own in a test run by the test bootstrap',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { jest, spyOn } from 'bun:test'",
      "import * as nodeTimers from 'node:timers'",
      "import { promisify } from 'node:util'",
      ...FIXTURE_HEAD,
      "test('cited', async () => {",
      "  expect(await promisify(setTimeout)(1, 'a value')).toBe('a value')",
      "  expect(await promisify(setImmediate)('a value')).toBe('a value')",
      '  const seen = await new Promise<unknown[]>((resolve) => {',
      '    const timer = setTimeout(',
      '      function (this: unknown, ...args: unknown[]) {',
      '        resolve([this === timer, ...args])',
      '      },',
      '      1,',
      "      'first',",
      "      'second',",
      '    )',
      '  })',
      "  expect(seen).toEqual([true, 'first', 'second'])",
      "  const spy = spyOn(globalThis, 'setTimeout')",
      '  const callback = (): void => undefined',
      '  clearTimeout(setTimeout(callback, 5))',
      '  expect(spy).toHaveBeenCalledWith(callback, 5)',
      '  spy.mockRestore()',
      '  expect(nodeTimers.setTimeout).toBe(globalThis.setTimeout)',
      '  expect(nodeTimers.setImmediate).toBe(globalThis.setImmediate)',
      "  expect(() => Reflect.apply(setImmediate, undefined, [])).toThrow('setImmediate requires 1 argument (a function)')",
      "  expect([setTimeout.name, setTimeout.length]).toEqual(['setTimeout', 1])",
      '  jest.useFakeTimers()',
      "  expect(Object.hasOwn(setTimeout, 'clock')).toBe(true)",
      '  let fired = 0',
      '  setTimeout(() => {',
      '    fired += 1',
      '  }, 1_000)',
      '  jest.advanceTimersByTime(1_000)',
      '  expect(fired).toBe(1)',
      '  jest.useRealTimers()',
      "  expect(Object.hasOwn(setTimeout, 'clock')).toBe(false)",
      "  touch('cited test')",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=the run never attributes a pause it could not tell apart on a real bun test: a bunfig.toml test preload that made setTimeout a property nobody can replace leaves the test bootstrap without the marks, so it keeps no window, says why on the hold, and a pause of the cited test reads none, from which the run withdraws its stops' attribution; fails_when=the bootstrap keeps a window without the marks, so a load-time timer's pause counts as the cited test's again; why_changed=/gstack-ship pass 2 (red team, informational): the hold records why it keeps no window; why_changed=/gstack-ship pass 3 (A1): the window read answers the hold's reason while no window is kept, so the pause reads { absence } with it instead of null; seam=none; no_claim=the withdrawal's sentence and journal (ownedNodeTestRunBun.test.ts).
test(
  'a pause reads no window when a bunfig.toml preload made a timer function irreplaceable',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      "test('cited', () => {",
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText, {
      bunfigPreload:
        "Object.defineProperty(globalThis, 'setTimeout', { value: setTimeout, writable: false, configurable: false })\n",
    })

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsWindowsAndAbsences(pauses), [
      {
        origin: 'cited test',
        window: { absence: 'a timer function could not be replaced' },
        absence: 'a timer function could not be replaced',
      },
    ])
  },
)

// Value: protects=a test process whose bunfig.toml preload deleted a timer function still runs its test on a real bun test (OCR delegate 3, finding 5): Bun then cannot make its node:timers, the bootstrap keeps no window, says why on the hold, and the pause reads none, from which the run withdraws its stops' attribution; fails_when=the bootstrap ends with that error before the tests start, and the learner reads that Bun wrote no report; why_changed=/gstack-ship pass 2 (red team, informational): the hold records why it keeps no window; why_changed=/gstack-ship pass 3 (A1): the window read answers the hold's reason while no window is kept, so the pause reads { absence } with it instead of null; seam=none; no_claim=the withdrawal's sentence (ownedNodeTestRunBun.test.ts).
test(
  'a pause reads no window when a bunfig.toml preload deleted a timer function',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      "test('cited', () => {",
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText, {
      bunfigPreload: "Reflect.deleteProperty(globalThis, 'setImmediate')\n",
    })

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsWindowsAndAbsences(pauses), [
      {
        origin: 'cited test',
        window: { absence: 'a timer function could not be replaced' },
        absence: 'a timer function could not be replaced',
      },
    ])
  },
)

// Value: protects=the call stack of a pause in the cited test's own body on a real bun test: the test registers an onTestFinished callback, sets a timer, waits for its own timer, for another timer's work and for a timer that other work set, and calls the library after each, and no frame of Codebook's bootstrap shows below any of those pauses; fails_when=the onTestFinished registration, a replaced timer function, the test's own callback or the calls down to another timer's callback run in tail position, whose dropped frame Bun's debugger then shows below the test's later, unrelated calls; why_changed=F1-T (/gstack-ship pass 1, red team): the bootstrap's onTestFinished registration ran in tail position, so its frame showed below the test's next pause; seam=none; no_claim=a pause inside a timer's callback, which the bootstrap runs, so its frame shows there and is left out of the replay (withoutBunTestBootstrapFrames.test.ts).
test(
  'a pause in the cited test’s own body after timers ran shows no frame of the test bootstrap',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { onTestFinished } from 'bun:test'",
      ...FIXTURE_HEAD,
      'let chainedWorkRan: () => void = () => undefined',
      'const chainedWorkDone = new Promise<void>((resolve) => {',
      '  chainedWorkRan = resolve',
      '})',
      'const poll = setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  clearInterval(poll)',
      '  outsideWorkRan()',
      '  setTimeout(() => chainedWorkRan(), 5)',
      '}, 5)',
      '',
      "test('cited', async () => {",
      '  onTestFinished(() => undefined)',
      "  touch('after onTestFinished')",
      '  setTimeout(() => undefined, 5)',
      "  touch('after the timer was set')",
      '  await new Promise<void>((resolve) => {',
      '    setTimeout(() => resolve(), 5)',
      '  })',
      "  touch('after its own timer')",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  touch('after another timer')",
      '  await chainedWorkDone',
      "  touch('after a timer that another timer set')",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(
      pauses.map(({ origin, bootstrapFrames }) => ({
        origin,
        bootstrapFrames,
      })),
      [
        { origin: 'after onTestFinished', bootstrapFrames: 0 },
        { origin: 'after the timer was set', bootstrapFrames: 0 },
        { origin: 'after its own timer', bootstrapFrames: 0 },
        { origin: 'after another timer', bootstrapFrames: 0 },
        {
          origin: 'after a timer that another timer set',
          bootstrapFrames: 0,
        },
      ],
    )
  },
)

// Value: protects=F1-A (/gstack-ship pass 1) on a real bun test: a poller that the test file starts while it loads, inside its own AsyncLocalStorage context, reads that context in every poll while the cited test runs and after it, so the file's afterAll check passes as it does without Codebook; fails_when=the marks run a callback that another timer's work set, once no test runs, in the context the bootstrap loaded in (AsyncLocalStorage.snapshot), which empties every store of the test process, so the polls after the test read null and the learner's passing file fails only under Codebook; why_new=no real-Bun case read a learner's store; seam=none; no_claim=a store that the test sets itself inside another timer's work.
test(
  'a load-time poller keeps the learner’s AsyncLocalStorage value while the cited test runs and after it',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { afterAll } from 'bun:test'",
      "import { AsyncLocalStorage } from 'node:async_hooks'",
      ...FIXTURE_HEAD,
      'const tenant = new AsyncLocalStorage<string>()',
      'const seen: unknown[] = []',
      'let pollerStopped: () => void = () => undefined',
      'const pollerDone = new Promise<void>((resolve) => {',
      '  pollerStopped = resolve',
      '})',
      "tenant.run('acme', () => {",
      '  const poll = (): void => {',
      '    if (citedTestRuns()) seen.push(tenant.getStore() ?? null)',
      '    if (seen.length === 2) outsideWorkRan()',
      '    if (seen.length < 6) setTimeout(poll, 5)',
      '    else pollerStopped()',
      '  }',
      '  setTimeout(poll, 5)',
      '})',
      'afterAll(async () => {',
      '  await pollerDone',
      "  expect(seen).toEqual(['acme', 'acme', 'acme', 'acme', 'acme', 'acme'])",
      '})',
      '',
      "test('cited', async () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=F1-B (/gstack-ship pass 1) on a real bun test: a load-time timer resolves what the cited test awaits and then runs the event loop (expect(promise).resolves), so Bun runs the test's continuation inside that timer's callback; its pause, and the pause of a timer the continuation sets there, read no window instead of outside the test, so the run captures the stop (attributed to no test) instead of resuming the test's own work as another timer's; fails_when=the marks read the callback's mark there, so the run resumes the test's stop as outside the cited test and can end saying the test never reached it; why_new=no case ran the test's own continuation inside another timer's event loop; seam=none; no_claim=that such a pause is the test's (the marks cannot tell), and the run's withdrawal sentence (ownedNodeTestRunBun.test.ts).
test(
  'the cited test’s continuation that another timer’s callback runs inside its event loop reads no window, and so does a timer it sets there',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'const poll = setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  clearInterval(poll)',
      '  outsideWorkRan()',
      '  expect(Bun.sleep(35)).resolves.toBeUndefined()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  touch('continuation inside the timer')",
      '  await new Promise<void>((resolve) => {',
      '    setTimeout(() => {',
      "      touch('timer set there')",
      '      resolve()',
      '    }, 60)',
      '  })',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'continuation inside the timer', window: null },
      { origin: 'timer set there', window: null },
    ])
  },
)

// Value: protects=the cited test's own timer that fires inside another timer's event loop runs outside the marks' context altogether when it registers an onTestFinished callback, so the test ends, and its pause reads inside the test and names that the other timer's callback was inside its wait then; fails_when=the marks clear only their value there (AsyncLocalStorage exit), which leaves an async context in which Bun 1.4.5 takes the callback for one with a done parameter that is never called, so the learner's passing test fails only under Codebook (F1-A's fix as first proposed, /gstack-ship pass 1), or the own timer registers the callback before or after that wait, outside the nested path; why_new=the marks now run such a callback in the learner's own context; why_changed=/gstack-ship pass 3, final-range CodeRabbit CLI (item 8): an own timer that fired before the other timer's wait registered the callback in the test's own context and passed alike; seam=none; no_claim=an onTestFinished callback that the learner registers inside their own AsyncLocalStorage context, which Bun never ends without Codebook either.
test(
  'an onTestFinished callback that the cited test’s own timer registers inside another timer’s event loop lets the test end',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { onTestFinished, setDefaultTimeout } from 'bun:test'",
      ...FIXTURE_HEAD,
      '// A callback Bun waits for would otherwise hold the case for Codebook’s whole --timeout.',
      'setDefaultTimeout(5_000)',
      '// Whether the other timer’s callback is inside its wait, which runs the event loop: the own timer’s pause names it.',
      'let otherTimerWaits = false',
      'const poll = setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  clearInterval(poll)',
      '  otherTimerWaits = true',
      '  expect(Bun.sleep(40)).resolves.toBeUndefined()',
      '  otherTimerWaits = false',
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      '  setTimeout(() => {',
      '    onTestFinished(() => undefined)',
      '    touch(`own timer, other timer waiting: ${otherTimerWaits}`)',
      '  }, 15)',
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      {
        origin: 'own timer, other timer waiting: true',
        window: INSIDE_CITED_TEST,
      },
    ])
  },
)

// Value: protects=F1-E (/gstack-ship pass 1, outside voice) on a real bun test: a bunfig.toml test preload that imports bun:test with an import declaration hands the test file Bun's own onTestFinished, so the bootstrap keeps no window and says why on the hold: the cited test that registers an onTestFinished callback in another timer's work ends, and its pause reads no window, from which the run withdraws its stops' attribution; fails_when=the marks stay on, so that callback is registered in their async context, Bun waits for a done call that never comes, and the learner's passing test fails only under Codebook; why_new=the bootstrap compares the test file's import of bun:test with its replacements; why_changed=A3 (/gstack-ship pass 2): the bootstrap now finds bun:test named in a module that ran before it and keeps no window from the preload on, before it marks anything; why_changed=/gstack-ship pass 3 (A1): the window read answers the hold's reason while no window is kept, so the pause reads { absence } with it instead of null; seam=none; no_claim=a preload that reads bun:test with require (the A3 tests below), and the withdrawal's sentence (ownedNodeTestRunBun.test.ts).
test(
  'a bunfig.toml preload that imports bun:test leaves no window, and the cited test that registers an onTestFinished callback in another timer’s work ends',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { EventEmitter } from 'node:events'",
      "import { onTestFinished, setDefaultTimeout } from 'bun:test'",
      ...FIXTURE_HEAD,
      '// A callback Bun waits for would otherwise hold the case for Codebook’s whole --timeout.',
      'setDefaultTimeout(5_000)',
      'const bus = new EventEmitter()',
      'beforeAll(() => {',
      '  const poll = setInterval(() => {',
      '    if (!citedTestRuns()) return',
      '    clearInterval(poll)',
      "    bus.emit('tick')",
      '    outsideWorkRan()',
      '  }, 5)',
      '})',
      '',
      "test('cited', async () => {",
      "  bus.once('tick', () => onTestFinished(() => undefined))",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText, {
      bunfigPreload: "import { expect } from 'bun:test'\nvoid expect\n",
    })

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsWindowsAndAbsences(pauses), [
      {
        origin: 'cited test',
        window: {
          absence: 'a module loaded before the bootstrap names bun:test',
        },
        absence: 'a module loaded before the bootstrap names bun:test',
      },
    ])
  },
)

// Value: protects=F1-E (/gstack-ship pass 1, structured review) on a real bun test: a bunfig.toml test preload that made bun:test's onTestFinished a property nobody can replace leaves the bootstrap without the marks and without a window, and the hold says why: the cited test that registers an onTestFinished callback in another timer's work ends, and its pause reads no window; fails_when=the bootstrap ignores the refused replacement and keeps marking, so that callback is registered in the marks' async context and the learner's passing test fails only under Codebook; why_new=the bootstrap checks each replacement of bun:test's functions; why_changed=A3 (/gstack-ship pass 2): a preload that names bun:test now leaves no window before any replacement is tried, so this preload reads the module under a computed name, which the bootstrap's look at earlier modules cannot see, to reach the refused replacement; why_changed=/gstack-ship pass 3 (A1): the window read answers the hold's reason while no window is kept, so the pause reads { absence } with it instead of null; seam=none; no_claim=the withdrawal's sentence (ownedNodeTestRunBun.test.ts).
test(
  'a bunfig.toml preload that made onTestFinished irreplaceable leaves no window, and the cited test that registers an onTestFinished callback in another timer’s work ends',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { EventEmitter } from 'node:events'",
      "import { onTestFinished, setDefaultTimeout } from 'bun:test'",
      ...FIXTURE_HEAD,
      '// A callback Bun waits for would otherwise hold the case for Codebook’s whole --timeout.',
      'setDefaultTimeout(5_000)',
      'const bus = new EventEmitter()',
      'beforeAll(() => {',
      '  const poll = setInterval(() => {',
      '    if (!citedTestRuns()) return',
      '    clearInterval(poll)',
      "    bus.emit('tick')",
      '    outsideWorkRan()',
      '  }, 5)',
      '})',
      '',
      "test('cited', async () => {",
      "  bus.once('tick', () => onTestFinished(() => undefined))",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText, {
      bunfigPreload: [
        "const bunTest = process.getBuiltinModule(['bun', 'test'].join(':'))",
        "Object.defineProperty(bunTest, 'onTestFinished', { value: bunTest.onTestFinished, writable: false })",
        '',
      ].join('\n'),
    })

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsWindowsAndAbsences(pauses), [
      {
        origin: 'cited test',
        window: { absence: 'a bun:test function could not be replaced' },
        absence: 'a bun:test function could not be replaced',
      },
    ])
  },
)

// Value: protects=A1 (/gstack-ship pass 2, Codex outside voice and structured review) on a real bun test: a beforeAll and an afterAll hook that the test file registers inside its own AsyncLocalStorage context run, one with a done parameter and one without (async), reading that context's value, and the cited test runs and ends; fails_when=the bootstrap registers its guard (a function without a done parameter) in the test file's context, where Bun 1.4.5 waits for a done call the guard never makes, so the hooks time out and the learner's passing file fails only under Codebook (9ade2276); why_new=no case registered a hook inside the learner's context; seam=none; no_claim=a synchronous hook without a done parameter registered in such a context, which plain Bun 1.4.5 times out itself (probed), and the window a failed afterEach left open (bunTestBootstrap.test.ts).
test(
  'a beforeAll and an afterAll hook that the test file registers inside its own AsyncLocalStorage context run, with and without a done parameter',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { afterAll, setDefaultTimeout } from 'bun:test'",
      "import { AsyncLocalStorage } from 'node:async_hooks'",
      ...FIXTURE_HEAD,
      '// A hook Bun waits for would otherwise hold the case for Codebook’s whole --timeout.',
      'setDefaultTimeout(5_000)',
      'const tenant = new AsyncLocalStorage<string>()',
      'const seen: string[] = []',
      "tenant.run('acme', () => {",
      '  beforeAll((done: () => void) => {',
      '    seen.push(`beforeAll with done: ${tenant.getStore()}`)',
      '    done()',
      '  })',
      '  beforeAll(async () => {',
      '    seen.push(`beforeAll without done: ${tenant.getStore()}`)',
      '  })',
      '  afterAll((done: () => void) => {',
      '    touch(`afterAll with done: ${tenant.getStore()}`)',
      '    done()',
      '  })',
      '  afterAll(async () => {',
      '    touch(`afterAll without done: ${tenant.getStore()}`)',
      '  })',
      '})',
      '',
      "test('cited', () => {",
      "  expect(seen).toEqual(['beforeAll with done: acme', 'beforeAll without done: acme'])",
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'cited test', window: INSIDE_CITED_TEST },
      {
        origin: 'afterAll with done: acme',
        window: { insideTest: false, testsEntered: 1 },
      },
      {
        origin: 'afterAll without done: acme',
        window: { insideTest: false, testsEntered: 1 },
      },
    ])
  },
)

// Value: protects=A2 (/gstack-ship pass 2) where the marks never ran, on a real bun test: onTestFinished callbacks that the cited test registers inside its own AsyncLocalStorage context, one with a done parameter and one async, read that context's value when Bun runs them after the test, and the test ends; fails_when=the bootstrap registers them outside the test's own context, so they read undefined where Codebook changes nothing; why_new=no case read a learner's store in an onTestFinished callback; seam=none; no_claim=a synchronous callback without a done parameter registered there, which plain Bun 1.4.5 times out itself (probed) and the bootstrap leaves to Bun.
test(
  'onTestFinished callbacks that the cited test registers inside its own AsyncLocalStorage context read its value',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { onTestFinished, setDefaultTimeout } from 'bun:test'",
      "import { AsyncLocalStorage } from 'node:async_hooks'",
      ...FIXTURE_HEAD,
      '// A callback Bun waits for would otherwise hold the case for Codebook’s whole --timeout.',
      'setDefaultTimeout(5_000)',
      'const tenant = new AsyncLocalStorage<string>()',
      "test('cited', () => {",
      "  tenant.run('acme', () => {",
      '    onTestFinished((done: () => void) => {',
      '      touch(`with done: ${tenant.getStore()}`)',
      '      done()',
      '    })',
      '    onTestFinished(async () => {',
      '      await Promise.resolve()',
      '      touch(`async: ${tenant.getStore()}`)',
      '    })',
      '  })',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      { origin: 'cited test', window: INSIDE_CITED_TEST },
      {
        origin: 'with done: acme',
        window: { insideTest: false, testsEntered: 1 },
      },
      {
        origin: 'async: acme',
        window: { insideTest: false, testsEntered: 1 },
      },
    ])
  },
)

// Value: protects=A2 (/gstack-ship pass 2, Codex outside voice and structured review) on a real bun test: the cited test's own timer fires inside another timer's event loop, as the flag that callback holds around its wait shows at the own timer's pause, and registers onTestFinished callbacks inside the test's AsyncLocalStorage context (one without a done parameter, one with, one async), and each reads that context's value when Bun runs it after the test, and the test ends; fails_when=the bootstrap registers them in the context it loaded in, which empties every store, so they read undefined (9ade2276), or in the marks' context, where Bun 1.4.5 waits for a done the first never calls, or the own timer registers them before or after that wait, outside the nested path; why_new=no case read a learner's store in an onTestFinished callback registered where the marks ran work; why_changed=/gstack-ship pass 3, final-range CodeRabbit CLI (item 8): an own timer that fired before the other timer's wait registered them in the test's own context and passed alike; seam=none; no_claim=plain Bun 1.4.5 never ends the first callback (registered inside a context of the learner's, it waits for a done, probed): Codebook's registration ends it.
test(
  'onTestFinished callbacks that the cited test’s own timer registers inside another timer’s event loop read the test’s AsyncLocalStorage value',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { onTestFinished, setDefaultTimeout } from 'bun:test'",
      "import { AsyncLocalStorage } from 'node:async_hooks'",
      ...FIXTURE_HEAD,
      '// A callback Bun waits for would otherwise hold the case for Codebook’s whole --timeout.',
      'setDefaultTimeout(5_000)',
      'const tenant = new AsyncLocalStorage<string>()',
      '// Whether the other timer’s callback is inside its wait, which runs the event loop: the own timer’s pause names it.',
      'let otherTimerWaits = false',
      'const poll = setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  clearInterval(poll)',
      '  otherTimerWaits = true',
      '  expect(Bun.sleep(40)).resolves.toBeUndefined()',
      '  otherTimerWaits = false',
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      '  setTimeout(() => {',
      "    tenant.run('tenantA', () => {",
      '      onTestFinished(() => {',
      '        touch(`without done: ${tenant.getStore()}`)',
      '      })',
      '      onTestFinished((done: () => void) => {',
      '        touch(`with done: ${tenant.getStore()}`)',
      '        done()',
      '      })',
      '      onTestFinished(async () => {',
      '        await Promise.resolve()',
      '        touch(`async: ${tenant.getStore()}`)',
      '      })',
      '    })',
      '    touch(`own timer, other timer waiting: ${otherTimerWaits}`)',
      '  }, 15)',
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      {
        origin: 'own timer, other timer waiting: true',
        window: INSIDE_CITED_TEST,
      },
      {
        origin: 'without done: tenantA',
        window: { insideTest: false, testsEntered: 1 },
      },
      {
        origin: 'with done: tenantA',
        window: { insideTest: false, testsEntered: 1 },
      },
      {
        origin: 'async: tenantA',
        window: { insideTest: false, testsEntered: 1 },
      },
    ])
  },
)

// Value: protects=A3 (/gstack-ship pass 2, Codex outside voice and structured review) on a real bun test: a bunfig.toml test preload that took Bun's own onTestFinished with require('bun:test') and keeps it for a helper leaves no window, and the hold says why: the cited test that registers a callback through that helper from its own timer, while another timer's callback runs the event loop, ends, and its pause reads no window; fails_when=the bootstrap keeps the window and marks the work, so the helper registers the callback in the marks' async context, where Bun 1.4.5 waits for a done call that never comes, and the learner's passing test times out only under Codebook (9ade2276); why_new=the bootstrap's check of the test file's imports cannot see a function a preload took with require; why_changed=/gstack-ship pass 3 (A1): the window read answers the hold's reason while no window is kept, so the pause reads { absence } with it instead of null; seam=none; no_claim=a preload that reads bun:test under a computed name, which the bootstrap's look at earlier modules cannot see, and the withdrawal's sentence (ownedNodeTestRunBun.test.ts).
test(
  'a bunfig.toml preload that keeps Bun’s own onTestFinished from require leaves no window, and the cited test that registers a callback through it ends',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { setDefaultTimeout } from 'bun:test'",
      ...FIXTURE_HEAD,
      '// A callback Bun waits for would otherwise hold the case for Codebook’s whole --timeout.',
      'setDefaultTimeout(5_000)',
      "const cleanUpLater: (callback: () => void) => void = Reflect.get(globalThis, 'cleanUpLater')",
      'const poll = setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  clearInterval(poll)',
      '  expect(Bun.sleep(40)).resolves.toBeUndefined()',
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      '  setTimeout(() => {',
      '    cleanUpLater(() => undefined)',
      "    touch('own timer')",
      '  }, 15)',
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText, {
      bunfigPreload: [
        "const { onTestFinished } = require('bun:test')",
        "Reflect.set(globalThis, 'cleanUpLater', (callback: () => void) => onTestFinished(callback))",
        '',
      ].join('\n'),
    })

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsWindowsAndAbsences(pauses), [
      {
        origin: 'own timer',
        window: {
          absence: 'a module loaded before the bootstrap names bun:test',
        },
        absence: 'a module loaded before the bootstrap names bun:test',
      },
    ])
  },
)

// Value: protects=A3 (/gstack-ship pass 2, Codex structured review) on a real bun test: a module that a bunfig.toml test preload loads took Bun's own afterAll with require('bun:test'), and the test file registers its afterAll hook through it; after the file's afterEach hook fails, a pause in that afterAll reads no window instead of inside the cited test; fails_when=the bootstrap keeps the window, so the hook registered through Bun's own afterAll has no guard and its pause reads inside the cited test, citable as the test's at a Save (9ade2276); why_new=no case registered a hook through a function a preload kept; why_changed=/gstack-ship pass 3 (A1): the window read answers the hold's reason while no window is kept, so each pause reads { absence } with it instead of null; seam=none; no_claim=what the run does after the failed afterEach (ownedNodeTestRunBun.test.ts).
test(
  'a hook registered through Bun’s own afterAll that a preload’s module kept reads no window after a failed afterEach',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { afterEach } from 'bun:test'",
      ...FIXTURE_HEAD,
      "const afterAllKept: (hook: () => void) => void = Reflect.get(globalThis, 'afterAllKept')",
      'afterEach(() => {',
      "  throw new Error('the hook fails')",
      '})',
      'afterAllKept(() => {',
      "  touch('kept afterAll')",
      '})',
      "test('cited', () => {",
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText, {
      bunfigPreload: "import './hooks.cjs'\n",
      files: {
        'hooks.cjs': [
          "const { afterAll } = require('bun:test')",
          "Reflect.set(globalThis, 'afterAllKept', afterAll)",
          '',
        ].join('\n'),
      },
    })

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 1, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsWindowsAndAbsences(pauses), [
      {
        origin: 'cited test',
        window: {
          absence: 'a module loaded before the bootstrap names bun:test',
        },
        absence: 'a module loaded before the bootstrap names bun:test',
      },
      {
        origin: 'kept afterAll',
        window: {
          absence: 'a module loaded before the bootstrap names bun:test',
        },
        absence: 'a module loaded before the bootstrap names bun:test',
      },
    ])
  },
)

// Value: protects=A3 (/gstack-ship pass 2, owner direction through the driving agent) on a real bun test: a bunfig.toml test preload that never names bun:test (it loads a module that registers globals, as happy-dom's registration does) keeps the window: a load-time timer's pause reads outside the cited test and the test's own inside; fails_when=the bootstrap drops the window beside any bunfig.toml test preload, so every run of such a project loses its stops' attribution; why_new=the bootstrap now reads the modules that ran before it; seam=none; no_claim=a preload module that names bun:test (the tests above).
test(
  'a bunfig.toml preload whose modules never name bun:test keeps the window',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'const poll = setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  clearInterval(poll)',
      "  touch('load-time timer')",
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      "  expect(Reflect.get(globalThis, 'registeredGlobals')).toBe(true)",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText, {
      bunfigPreload:
        "import { registerGlobals } from './register-globals'\nregisterGlobals()\n",
      files: {
        'register-globals.ts':
          "export const registerGlobals = (): void => {\n  Reflect.set(globalThis, 'registeredGlobals', true)\n}\n",
      },
    })

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsWindowsAndAbsences(pauses), [
      { origin: 'load-time timer', window: OUTSIDE_CITED_TEST, absence: null },
      { origin: 'cited test', window: INSIDE_CITED_TEST, absence: null },
    ])
  },
)

// Value: protects=A3's other half on a real bun test: a bunfig.toml test preload that uses Bun's test functions as globals without naming bun:test (afterEach, as Testing Library's cleanup does) makes Bun import bun:test for it before the bootstrap, so the test file gets Bun's own functions: the bootstrap keeps no window and says why on the hold, and the cited test that registers an onTestFinished callback in another timer's work ends; fails_when=the bootstrap keeps the window because no earlier module names bun:test, so that callback is registered in the marks' context and the learner's passing test times out only under Codebook; why_new=the README now names this case; why_changed=/gstack-ship pass 3 (A1): the window read answers the hold's reason while no window is kept, so the pause reads { absence } with it instead of null; seam=none; no_claim=the withdrawal's sentence (ownedNodeTestRunBun.test.ts).
test(
  'a bunfig.toml preload that uses Bun’s test functions as globals leaves no window, and the cited test that registers an onTestFinished callback in another timer’s work ends',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { EventEmitter } from 'node:events'",
      "import { onTestFinished, setDefaultTimeout } from 'bun:test'",
      ...FIXTURE_HEAD,
      '// A callback Bun waits for would otherwise hold the case for Codebook’s whole --timeout.',
      'setDefaultTimeout(5_000)',
      'const bus = new EventEmitter()',
      'beforeAll(() => {',
      '  const poll = setInterval(() => {',
      '    if (!citedTestRuns()) return',
      '    clearInterval(poll)',
      "    bus.emit('tick')",
      '    outsideWorkRan()',
      '  }, 5)',
      '})',
      '',
      "test('cited', async () => {",
      "  bus.once('tick', () => onTestFinished(() => undefined))",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText, {
      bunfigPreload: 'afterEach(() => undefined)\n',
    })

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsWindowsAndAbsences(pauses), [
      {
        origin: 'cited test',
        window: { absence: 'bun:test imported before the bootstrap' },
        absence: 'bun:test imported before the bootstrap',
      },
    ])
  },
)

// Value: protects=A4 (/gstack-ship pass 2, Codex structured review) on a real bun test: a beforeAll hook's timer fires before the test, resolves the hook's promise and runs the event loop (Bun's expect(promise).resolves), so Bun begins the cited test inside that callback; the test's own pause, and the callback's call after its event loop ran while the test still runs, read no window, from which the run withdraws its stops' attribution, while the callback's call before it reads outside the test; fails_when=the callback that fired before the test acquires the test's window midway, so its call after the event loop reads inside the cited test, which Bun's report (one passing test) cannot correct (9ade2276); why_new=no case began the test inside a callback that fired before it; seam=none; no_claim=an async callback that fired before the test and awaits, whose continuation stays the stated limit.
test(
  'a test that Bun begins inside a beforeAll timer’s event loop reads no window, nor does that timer’s work after it',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'beforeAll(async () => {',
      '  await new Promise<void>((resolve) => {',
      '    setTimeout(() => {',
      "      touch('setup timer before its event loop')",
      '      resolve()',
      '      expect(Bun.sleep(20)).resolves.toBeUndefined()',
      "      touch('setup timer after its event loop')",
      '    }, 5)',
      '  })',
      '})',
      '',
      "test('cited', async () => {",
      "  touch('cited test')",
      '  await Bun.sleep(80)',
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesOfCitedTest(t, testText)

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(originsAndWindows(pauses), [
      {
        origin: 'setup timer before its event loop',
        window: { insideTest: false, testsEntered: 0 },
      },
      { origin: 'cited test', window: null },
      { origin: 'setup timer after its event loop', window: null },
    ])
  },
)
