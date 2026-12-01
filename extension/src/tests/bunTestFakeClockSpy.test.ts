import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import {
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

/** The lines every fixture test file starts with: Bun's test API with its fake clock and spies, the library, and a promise the work outside the test settles once it called the library, which the test awaits. */
const FIXTURE_HEAD = [
  "import { beforeAll, expect, jest, spyOn, test } from 'bun:test'",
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

/** A pause the fixture's library made: who called it, and the cited test's window as the run reads it there. */
type ObservedPause = { origin: unknown; window: unknown }

/** The window a pause of the cited test's own work reads: the test runs, and it is the first test Bun entered. */
const INSIDE_CITED_TEST = { insideTest: true, testsEntered: 1 }
/** The window a pause reads in work scheduled outside the cited test that runs while the test runs. */
const OUTSIDE_CITED_TEST = { insideTest: false, testsEntered: 1 }

/**
 * Runs one fixture test file under a real `bun test` launched as the run launches it (the test bootstrap, its hold and its window), and reads at each pause of the library who called it and the cited test's window, through the expression and the CDP read the run uses.
 * @param t - The test; its end removes the folders and ends Bun.
 * @param testText - The fixture's test file, one test titled `cited`.
 * @returns Bun's exit, its output, the pauses in order, and what failed while a pause was read.
 */
async function pausesOfCitedTest(t: TestContext, testText: string) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-fake-clock-spy-')),
  )
  t.after(() => removeTestFolder(root))
  await mkdir(join(root, 'src'))
  await mkdir(join(root, 'test'))
  await writeFile(
    join(root, 'package.json'),
    '{ "name": "bun-fake-clock-spy-fixture", "private": true }\n',
  )
  await writeFile(join(root, 'src', 'lib.ts'), LIBRARY_TEXT)
  await writeFile(join(root, 'test', 'cited.test.ts'), testText)
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: { bookId: 'clock', revision: 1, nodeId: 'clock', anchorIndex: 0 },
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
        pauses.push({
          origin: origin.result.value,
          // The run reads the window with a global evaluate through its CDP connection.
          window: await evaluate(bunTestWindowExpression(launch.holdToken)),
        })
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
  await waitUntil(
    async () =>
      (await evaluate(bunTestHoldReachedExpression(launch.holdToken))) === true,
    'the Bun test hold',
    BUN_STEP_TIMEOUT_MS,
  )
  // Once released, Bun can exit before its inspector answers the release; the result wait decides.
  evaluate(bunTestHoldReleaseExpression(launch.holdToken)).catch(
    () => undefined,
  )
  const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))
  return { result, pauses, failures }
}

// Value: protects=a timer that the test did not set reads outside it after the test file used Bun's fake clock beside a spy on a real bun test (/gstack-ship pass 3, Codex outside voice, C1): a beforeAll hook enables fake timers, spies on setTimeout and restores real timers, then sets a real interval that calls the library while the cited test runs, and its pause reads outside the cited test, as without the spy; fails_when=the marks read Bun's fake clock from the clock property, which jest.useRealTimers() deleted from the spy and left on Bun's own setTimeout, so the real interval passes unmarked and its pause counts as the test's stop (387d9270); why_new=the fake-clock tests of the review round never spied on setTimeout; seam=none; no_claim=the run's journal and resume of such a pause (ownedNodeTestRunBun.test.ts).
test(
  'a pause in a real interval that a beforeAll hook set after faking, spying on and restoring the clock reads outside the cited test',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'beforeAll(() => {',
      '  jest.useFakeTimers()',
      "  spyOn(globalThis, 'setTimeout')",
      '  jest.useRealTimers()',
      '  expect(jest.isFakeTimers()).toBe(false)',
      '  const poll = setInterval(() => {',
      '    if (!citedTestRuns()) return',
      '    clearInterval(poll)',
      "    touch('beforeAll interval')",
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
    assert.deepEqual(pauses, [
      { origin: 'beforeAll interval', window: OUTSIDE_CITED_TEST },
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=a node:timers timer that the test file set while it loaded reads outside the cited test after the file faked, spied on, restored and unspied the clock on a real bun test (C1): once the spy is restored, Bun's own setTimeout is back on the global object with the stale clock property, yet the timer set then, which keeps rescheduling itself through node:timers until the test runs, reads outside it; fails_when=the marks read the clock property, of the setTimeout taken at preload (387d9270) or of the one the global object holds when the timer is set, which both still carry it; why_new=no test faked the clock while the test file loaded, nor set the timer through node:timers after the fake clock; seam=none; no_claim=a third-party fake clock, whose timers the marks never see.
test(
  'a pause in a node:timers timer that the test file set after faking, spying on and restoring the clock reads outside the cited test',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import * as nodeTimers from 'node:timers'",
      ...FIXTURE_HEAD,
      'jest.useFakeTimers()',
      "const spy = spyOn(globalThis, 'setTimeout')",
      'jest.useRealTimers()',
      'spy.mockRestore()',
      "expect(Object.hasOwn(setTimeout, 'clock')).toBe(true)",
      'function pollUntilTheTestRuns(): void {',
      '  if (!citedTestRuns()) {',
      '    nodeTimers.setTimeout(pollUntilTheTestRuns, 5)',
      '    return',
      '  }',
      "  touch('load-time timer')",
      '  outsideWorkRan()',
      '}',
      'nodeTimers.setTimeout(pollUntilTheTestRuns, 5)',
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
    assert.deepEqual(pauses, [
      { origin: 'load-time timer', window: OUTSIDE_CITED_TEST },
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=a timer that Bun's fake clock holds stays the work of the test that advances the clock when the learner's spy wraps setTimeout on a real bun test (C1): a beforeAll hook enables fake timers, spies on setTimeout and sets a timer through the spy, the cited test advances the clock, and the pause in the timer's callback reads inside the cited test; fails_when=the marks read the fake clock from the clock property of the setTimeout that the global object holds when the timer is set, which the spy lacks, so the faked timer is marked by who set it and the poll the test drives is never captured; why_new=the review round's fake-clock test set its timer through Bun's own setTimeout; seam=none; no_claim=a fake clock that other work than the cited test advances.
test(
  'a pause in a fake timer set through the learner’s spy reads inside the cited test that advances the clock',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'let ticks = 0',
      'beforeAll(() => {',
      '  jest.useFakeTimers()',
      "  spyOn(globalThis, 'setTimeout')",
      '  setTimeout(() => {',
      '    ticks += 1',
      "    touch('fake timer')",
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
    assert.deepEqual(pauses, [
      { origin: 'fake timer', window: INSIDE_CITED_TEST },
    ])
  },
)

// Value: protects=the marks' read of Bun's fake clock adds no call to a spy of the cited test on a real bun test (C1): a test that spies on jest.isFakeTimers, sets timers and counts the spy's calls passes, with the pause between them; fails_when=the marks look jest.isFakeTimers up each time a timer is set, so the learner's spy counts calls the test never made and the passing test fails only under Codebook; why_new=the marks did not read Bun's fake clock through bun:test before; seam=none; no_claim=a jest.isFakeTimers that a bunfig.toml preload replaced before the bootstrap loaded.
test(
  'the marks’ read of the fake clock adds no call to a spy of jest.isFakeTimers in the cited test',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      "test('cited', async () => {",
      "  const isFakeTimers = spyOn(jest, 'isFakeTimers')",
      '  await new Promise<void>((resolve) => {',
      '    setTimeout(resolve, 1)',
      '  })',
      '  await new Promise<void>((resolve) => {',
      '    const interval = setInterval(() => {',
      '      clearInterval(interval)',
      '      resolve()',
      '    }, 1)',
      '  })',
      "  touch('cited test')",
      '  expect(isFakeTimers).toHaveBeenCalledTimes(0)',
      '  isFakeTimers.mockRestore()',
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
    assert.deepEqual(pauses, [
      { origin: 'cited test', window: INSIDE_CITED_TEST },
    ])
  },
)
