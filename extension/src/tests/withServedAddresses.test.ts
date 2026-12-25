import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import {
  MessageChannel,
  type MessagePort,
  receiveMessageOnPort,
  Worker,
} from 'node:worker_threads'

import type * as Parse5 from 'parse5' with { 'resolution-mode': 'import' }

import { addressAsBrowserReads } from '../utils/addressAsBrowserReads'
import { browserAttributeText } from '../utils/browserAttributeText'
import { readHtmlStartTags } from '../utils/readHtmlStartTags'
import { withServedAddresses } from '../utils/withServedAddresses'

import {
  measureServingTurns,
  shortestTimesInTurns,
} from './utils/shortestTimesInTurns'

// The pinned parser alone reads a select by the rules before 2025; Node 24 loads this ESM package synchronously.
const parse5: typeof Parse5 = require('parse5')

/** How many times as long as {@link ORDINARY_PAGE} the reader may take for one crafted page of the timing tests. Measured again on 2026-10-19, after Cycle 0047 row 2 made the filter read every page with a select twice (by the select rules of 2025 and by those before), on a WSL2 host (16 CPUs, Node 24.21), this test file run alone, three times plain and twice under c8: the slowest crafted page of each test took 1.37 to 1.54 times the ordinary page's time for the pages built to make every < slow (svgStyles; 0.93 to 0.95 under c8), 1.73 to 1.95 for deep nesting with unmatched ends (inputsAfterAClosedSelectAndDeepNesting, which holds a select; 1.47 to 1.58 under c8), 1.60 to 1.78 for select pairs after deep nesting (1.70 to 1.74 under c8) and 2.06 to 2.13 for the pages of the rebinding (numberedIds; 1.99 to 2.08 under c8), while a reading that rescans a deep stack took many times as long. A fixed bound in milliseconds measured only the speed of the host: the full HTML parser of row 1058 took 111 to 135 ms for the ordinary page alone there, and 439 to 482 ms under coverage. */
const CRAFTED_PAGE_BOUND_RATIO = 4
/** How many times as long as {@link ORDINARY_PAGE} the reader may take, both served with the reader's tag, for a page with a select and a noscript whose svg Chrome's reading closes before the tag's place: the filter then reads the page under the three other readings up to the place as well ({@link withServedAddresses}). By the filter's count, the ordinary page takes two readings by Chrome's rules (the tag goes at its end, and the page is read again with it), such a page with a body end seven (Chrome's, the three up to the place, the round of the three others) and one without a body end eight (Chrome's once more, with the tag in it), so four times the ordinary page's time at most; the bound gives that half as much again. On the development host (16 CPUs, Node 24.21), in five runs of the rows alone (three plain, two under c8) and three runs of this test file, the rows took 3.14 to 3.75 times the ordinary page with a body end and 3.46 to 4.25 without one, while time that grows faster than the page took many times as long in the earlier rows. */
const CLOSED_SVG_PAGE_BOUND_RATIO = 6
/** How many times as long as its first half the whole {@link ORDINARY_PAGE} may take in the growth test: time that grows with the page gives about two, time that grows with its square about four. On the development host (16 CPUs, Node 24) the ratio was 1.97 to 2.29 plain and 2.01 to 2.03 under c8. */
const ORDINARY_PAGE_GROWTH_BOUND_RATIO = 3
/** How many times as much as the HTML parser alone the reader may slow down when its select pairs stand under deep nesting instead of before it. A reader that walks the open elements at a select slows down with the depth, which the pinned parser (parse5 8.1.1) does not. The reader's time was compared with the parser's before, against the same bound: the reader's own work per tag alone makes that 1.5 to 2.5 times on GitHub's runners (4 CPUs, Node 24.23), whatever the nesting, so an unchanged reader failed (Issue #493). Compared with itself, that work cancels out: 504 samples on six processor models of those runners, alone, two at once and six at once, gave 0.75 to 1.36, and 20 samples of a reader that walks the open elements at each select's end 7.3 to 11.8. */
const SELECT_PAIRS_SLOWDOWN_BOUND_RATIO = 2
/** How many runs of each page the select-pairs timing test times, in turns ({@link shortestTimesInTurns}); the shortest of each counts. Five still caught the compiler at work in some samples on GitHub's runners (up to 2.1 against the bound of 2); ten and more stayed below 1.4. */
const SELECT_PAIRS_TIMED_RUNS = 15
/** How long the timing test waits for worker startup and each ordinary-page calibration before marking the remaining work unfinished, in milliseconds; a two-core CI runner under coverage takes several times as long as the development host. */
const FILTER_DEADLINE_MS = 30_000
/** How much worker CPU time one measured call may spend relative to its same-turn ordinary page. This exceeds the largest wall-time acceptance ratio ({@link CLOSED_SVG_PAGE_BOUND_RATIO}). The independent wall watchdog uses the larger of this budget and {@link FILTER_DEADLINE_MS}, so a descheduled or blocked worker cannot keep a test open indefinitely. */
const PAGE_DEADLINE_RATIO = 10
/** An ordinary Wiki page of more than 1 MB, sections of a heading, text, a link and code; each crafted page of the timing tests is compared with it. */
const ORDINARY_PAGE =
  '<section><h2 id="s">Title</h2><p>Some text with <a href="https://example.com/x">a link</a> and <code>code</code>.</p></section>'.repeat(
    9_000,
  )
/** A small page the worker serves first, so that compiling the reader is not counted in the time of the ordinary page. */
const WARM_UP_PAGE = '<p><a href="x">warm</a></p>'.repeat(2_000)
/** The reader's script tag as {@link servedWikiPageHtml} hands it to the filter for a page served without a publication. */
const READER_SCRIPT_TAG = '<script src="/w/t/codebook-qa.js"></script>'

/** Shortest elapsed times and the paired measurements retained by the serving worker for diagnosis. */
type ServedInTurns = ReturnType<typeof measureServingTurns>

/**
 * Marks unfinished or over-budget page measurements for the timing tests' failure lists.
 * @param ratio - The page family's existing acceptance limit relative to an ordinary page.
 * @example
 * exceedsServingBound({page: 70, ordinary: 10}, 6) // true
 */
function exceedsServingBound(
  time: Pick<ServedInTurns, 'page' | 'ordinary'> | 'unfinished',
  ratio: number,
): boolean {
  return time === 'unfinished' || time.page > ratio * time.ordinary
}

/** Start of a worker calibration or measured call, stamped on the process's monotonic clock. */
type ServingPhase = {
  startedAt: number
  ordinaryMs?: number
  cpuAtStart?: NodeJS.CpuUsage
}

/**
 * Arms the serving worker's watchdog for startup, each calibration, and each measured call.
 * The parent owns the timer so it can stop the worker even while a serving call is synchronous.
 * @param stop - Terminates the worker when the current step exhausts its budget.
 * @param updates - The worker's calibration port. A queued update supersedes the expired interval even when its event has not been dispatched.
 * @param now - Monotonic clock shared by the parent and worker; tests can supply a virtual clock.
 * @param cpuElapsed - CPU milliseconds used by the worker since its measured call began. Wall-clock samples still decide every ratio.
 * @returns Controls for starting the next step and clearing the timer on worker exit.
 * @example
 * const deadline = servingDeadline(() => void worker.terminate())
 * deadline.arm(150)
 * deadline.clear()
 */
function servingDeadline(
  stop: () => void,
  updates?: MessagePort,
  now: () => number = () => performance.now(),
  cpuElapsed?: (start: NodeJS.CpuUsage) => Promise<number>,
) {
  let active: ServingPhase | undefined
  let wallTimer: NodeJS.Timeout | undefined
  let cpuTimer: NodeJS.Timeout | undefined
  function disarm(): void {
    active = undefined
    clearTimeout(wallTimer)
    clearTimeout(cpuTimer)
  }
  // The worker may already have started a later turn while the parent's timer or CPU query was pending.
  function takeLatest(first: ServingPhase): void {
    let latest = first
    let next = updates && receiveMessageOnPort(updates)
    while (next) {
      latest = next.message as ServingPhase
      next = updates && receiveMessageOnPort(updates)
    }
    start(latest)
  }
  function superseded(phase: ServingPhase): boolean {
    if (active !== phase) return true
    const queued = updates && receiveMessageOnPort(updates)
    if (!queued) return false
    takeLatest(queued.message as ServingPhase)
    return true
  }
  function expire(phase: ServingPhase): void {
    if (superseded(phase)) return
    disarm()
    stop()
  }
  function start(phase: ServingPhase): void {
    disarm()
    active = phase
    const age = now() - phase.startedAt
    const budget =
      phase.ordinaryMs === undefined
        ? FILTER_DEADLINE_MS
        : PAGE_DEADLINE_RATIO * phase.ordinaryMs
    const cpuAtStart = phase.cpuAtStart
    // An unscheduled worker spends wall time without spending its compute budget. Keep the existing absolute calibration bound for such waits.
    const hardLimit = cpuAtStart ? Math.max(FILTER_DEADLINE_MS, budget) : budget
    if (age >= hardLimit) {
      expire(phase)
      return
    }
    wallTimer = setTimeout(() => expire(phase), Math.ceil(hardLimit - age))
    if (!cpuAtStart || !cpuElapsed || hardLimit === budget) return
    const readCpu = () => cpuElapsed(cpuAtStart)
    async function checkCpu(): Promise<void> {
      if (superseded(phase)) return
      const used = await readCpu().catch(() => Number.POSITIVE_INFINITY)
      if (superseded(phase)) return
      if (!Number.isFinite(used) || used < 0 || used >= budget) expire(phase)
      else
        cpuTimer = setTimeout(() => void checkCpu(), Math.ceil(budget - used))
    }
    cpuTimer = setTimeout(
      () => void checkCpu(),
      Math.max(0, Math.ceil(budget - age)),
    )
  }
  const arm = (ordinaryMs?: number, cpuAtStart?: NodeJS.CpuUsage): void =>
    start({ startedAt: now(), ordinaryMs, cpuAtStart })
  arm()
  updates?.on('message', takeLatest)
  return {
    arm,
    clear(): void {
      disarm()
      updates?.close()
    },
  }
}

/**
 * Times the pages in a worker so the test runner can stop a synchronous serving call.
 * Each ordinary-page calibration gets {@link FILTER_DEADLINE_MS}. Its duration sets the next call's watchdog
 * before that call starts. The shortest ordinary and tested-page times across the alternating pairs are reported.
 * An expired watchdog leaves every unfinished page marked as such.
 * @param moduleName - The compiled module under `dist/utils`, without `.js`.
 * @param exportName - The function it exports.
 * @param pages - The crafted pages, by name.
 * @param tagAtBodyEnd - The tag the function puts at the body's end of every page, the ordinary page's included, as the reader hands its script tag to the filter ({@link servedWikiPageHtml}); none when left out.
 * @param confirmationRatio - Elapsed-time limit above which the initial two turns require three confirmation pairs.
 * @returns For each crafted page, its time and the time of the ordinary page served in turns with it, in milliseconds, or `unfinished`.
 * @example
 * await servingTimes('withServedAddresses', 'withServedAddresses', { small: '<a href="x">x</a>' }) // => { small: { page: 0.1, ordinary: 128 } }
 * await servingTimes('withServedAddresses', 'withServedAddresses', { small: '<body></body>' }, READER_SCRIPT_TAG) // => { small: { page: 0.1, ordinary: 210 } }
 */
async function servingTimes(
  moduleName: string,
  exportName: string,
  pages: Record<string, string>,
  tagAtBodyEnd?: string,
  confirmationRatio = CRAFTED_PAGE_BOUND_RATIO,
): Promise<Record<string, ServedInTurns | 'unfinished'>> {
  const times: Record<string, ServedInTurns | 'unfinished'> =
    Object.fromEntries(Object.keys(pages).map((name) => [name, 'unfinished']))
  const { port1, port2 } = new MessageChannel()
  const worker = new Worker(
    `const { parentPort, workerData } = require('node:worker_threads')
const serve = require(workerData.module)[workerData.exportName]
const { measureServingTurns, threadCpuSnapshot } = require(workerData.timing)
const serveOnce = (page) => {
  if (workerData.tagAtBodyEnd === undefined) serve(page, 'cursor')
  else serve(page, 'cursor', workerData.tagAtBodyEnd)
}
const reportTurn = (ordinaryMs) => workerData.calibrations.postMessage({
  startedAt: performance.now(), ordinaryMs,
  cpuAtStart: ordinaryMs === undefined ? undefined : threadCpuSnapshot(),
})
serveOnce(workerData.warmUp)
for (const [name, page] of Object.entries(workerData.pages)) {
  const timings = measureServingTurns(
    () => serveOnce(workerData.ordinary),
    () => serveOnce(page),
    workerData.confirmationRatio,
    reportTurn,
  )
  reportTurn(undefined)
  parentPort.postMessage({ name, timings })
}
workerData.calibrations.close()`,
    {
      eval: true,
      transferList: [port2],
      workerData: {
        calibrations: port2,
        module: join(__dirname, '..', 'utils', `${moduleName}.js`),
        exportName,
        timing: join(__dirname, 'utils', 'shortestTimesInTurns.js'),
        warmUp: WARM_UP_PAGE,
        ordinary: ORDINARY_PAGE,
        pages,
        tagAtBodyEnd,
        confirmationRatio,
      },
    },
  )
  await new Promise<void>((resolve) => {
    const deadline = servingDeadline(
      () => {
        void worker.terminate()
      },
      port1,
      undefined,
      // Node 24.0–24.5 can stamp the worker's starting CPU time but cannot sample it from the parent.
      typeof worker.cpuUsage === 'function'
        ? async (start) => {
            const { user, system } = await worker.cpuUsage(start)
            return (user + system) / 1_000
          }
        : undefined,
    )
    worker.on(
      'message',
      (message: { name: string; timings: ServedInTurns }) => {
        times[message.name] = message.timings
      },
    )
    worker.once('exit', () => {
      deadline.clear()
      resolve()
    })
  })
  return times
}

// Value: protects=the timing-ratio tests of this file, which compare the reader's time with a baseline's only when both sides were timed in the same moments of the machine; fails_when=the timing helper times every run of one side before the other side's (the order under which a busy moment of the parallel suite fell on all of the reader's runs, Discussion 354), or answers a side's first, last or mean time instead of its shortest; why_new=Discussion 354 (option 1, owner-approved): the timing tests passed alone and failed under the parallel suite, so nothing else pins the order; seam=a scripted clock in place of performance.now and runs that write down their turn; no_claim=that a real machine's load falls on both sides alike, or the reader's speed (the timing tests' own runs)
test('the timing-ratio tests time the measured run and its baseline in turns and compare the shortest time of each', () => {
  // Arrange: a clock that answers scripted readings, so the measured run takes 30, 40 and 20 ms and the baseline 60, 50 and 80 ms, and runs that write down their turn.
  const turns: string[] = []
  const readingsMs = [0, 30, 30, 90, 100, 140, 140, 190, 200, 220, 220, 300]
  const scriptedNow = (): number => {
    const readingMs = readingsMs.shift()
    if (readingMs === undefined)
      throw new Error('the clock was read more often than scripted')
    return readingMs
  }

  // Act
  const times = shortestTimesInTurns(
    () => turns.push('measured'),
    () => turns.push('baseline'),
    3,
    scriptedNow,
  )

  // Assert: the sides took turns from the measured run on, every reading was used, and each side's shortest time is answered.
  assert.deepEqual(turns, [
    'measured',
    'baseline',
    'measured',
    'baseline',
    'measured',
    'baseline',
  ])
  assert.deepEqual(readingsMs, [])
  assert.deepEqual(times, { measured: 20, baseline: 50 })
})

test('a two-turn elapsed overrun gets exactly three confirmation pairs and preserves the fastest original baseline', () => {
  // Arrange: the second scenario slows both sides in the confirmation. The third has a persistent wall-only delay.
  for (const [limit, ordinaryMs, pageMs, expectedTimes, overLimit] of [
    [4, [88, 90, 85, 86, 90], [492, 500, 125, 128, 135], [85, 125], false],
    [4, [88, 90, 200, 200, 200], [492, 500, 490, 496, 510], [88, 490], true],
    [6, [20, 20, 20, 20, 20], [145, 145, 145, 145, 145], [20, 145], true],
  ] as const) {
    let clock = 0
    let turn = 0
    // Act: the scripted wall times advance independently of the real CPU consumed by these additions.
    const result = measureServingTurns(
      () => {
        clock += ordinaryMs[turn] ?? Number.NaN
      },
      () => {
        clock += pageMs[turn++] ?? Number.NaN
      },
      limit,
      undefined,
      () => clock,
    )
    // Assert
    assert.equal(turn, 5)
    assert.deepEqual([result.ordinary, result.page], expectedTimes)
    assert.equal(exceedsServingBound(result, limit), overLimit)
    assert.deepEqual(
      result.turns.map(({ ordinary, page }) => [ordinary.wallMs, page.wallMs]),
      ordinaryMs.map((ordinary, i) => [ordinary, pageMs[i]]),
    )
  }
})

test('wall-clock comparisons work without thread CPU counters and wall-only callers never read them', (context) => {
  // Arrange
  const unavailable = context.mock.method(process, 'threadCpuUsage', () => {
    throw new Error('CPU counter unavailable')
  })
  let clock = 0
  const work = (): void => {
    clock += 10
  }
  // Act
  const wallOnly = shortestTimesInTurns(work, work, 2, () => clock)
  const readsAfterWallOnly = unavailable.mock.callCount()
  const serving = measureServingTurns(work, work, 4, undefined, () => clock)
  // Assert
  assert.deepEqual(wallOnly, { measured: 10, baseline: 10 })
  assert.equal(readsAfterWallOnly, 0)
  assert.deepEqual(serving.turns, [
    {
      ordinary: { wallMs: 10, cpuMs: null },
      page: { wallMs: 10, cpuMs: null },
    },
    {
      ordinary: { wallMs: 10, cpuMs: null },
      page: { wallMs: 10, cpuMs: null },
    },
  ])
})

// Value: protects=current-turn calibration and the measured worker deadline; fails_when=a slower valid turn expires against the previous ordinary sample; seam=ordinary arithmetic, scripted elapsed time and the parent's fake timers; no_claim=real reader throughput.
test('a slower Wiki timing turn finishes within its own ordinary-page budget and a stalled turn still stops', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let nowMs = 0
  let timedOut = false
  const deadline = servingDeadline(() => {
    timedOut = true
  })
  const advance = (ms: number): void => {
    nowMs += ms
    context.mock.timers.tick(ms)
  }
  let turn = 0
  const stoppedDuringPage: boolean[] = []
  deadline.arm(5)
  // Act: both sides slow together on the second turn; no HTML or real waits are involved.
  const sample = shortestTimesInTurns(
    () => advance(turn === 0 ? 5 : 100),
    () => {
      advance(turn === 0 ? 10 : 300)
      stoppedDuringPage.push(timedOut)
      turn += 1
    },
    2,
    () => nowMs,
    deadline.arm,
  )
  // A slower page can fail its acceptance ratio and still deliver both measured values.
  const overRatio = shortestTimesInTurns(
    () => advance(10),
    () => advance(70),
    1,
    () => nowMs,
    deadline.arm,
  )
  // A stalled call after a 40 ms ordinary sample has exactly its 400 ms budget.
  let beforeDeadline = false
  let afterDeadline = false
  shortestTimesInTurns(
    () => advance(40),
    () => {
      advance(399)
      beforeDeadline = timedOut
      advance(1)
      afterDeadline = timedOut
    },
    1,
    () => nowMs,
    deadline.arm,
  )
  deadline.clear()

  // Assert
  assert.deepEqual(stoppedDuringPage, [false, false])
  assert.deepEqual(sample, { measured: 5, baseline: 10 })
  assert.deepEqual(overRatio, { measured: 10, baseline: 70 })
  assert.equal(
    exceedsServingBound(
      { page: overRatio.baseline, ordinary: overRatio.measured },
      CLOSED_SVG_PAGE_BOUND_RATIO,
    ),
    true,
  )
  assert.equal(beforeDeadline, false)
  assert.equal(afterDeadline, true)
})

// Value: protects=a bounded ordinary-page calibration and clean worker exit; fails_when=calibration can wait forever or a stopped worker's timer fires later; seam=the parent's fake timers; no_claim=any reader ratio.
test('the Wiki timing worker stops a stuck ordinary-page calibration and clears its timer on exit', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let stops = 0
  const deadline = servingDeadline(() => {
    stops += 1
  })

  // Act
  deadline.arm(5)
  deadline.arm()
  context.mock.timers.tick(29_999)
  const beforeLimit = stops
  context.mock.timers.tick(1)
  const atLimit = stops
  deadline.arm(5)
  deadline.clear()
  context.mock.timers.tick(30_000)

  // Assert
  assert.equal(beforeLimit, 0)
  assert.equal(atLimit, 1)
  assert.equal(stops, 1)
})

// Value: protects=a healthy worker when the parent event loop is busy; fails_when=an expired timer ignores the next phase already in its port; seam=one real message channel and a scripted parent clock; no_claim=real reader throughput.
test('a delayed Wiki worker update keeps only the time remaining on the latest call', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  const { port1, port2 } = new MessageChannel()
  let stops = 0
  const deadline = servingDeadline(
    () => {
      stops += 1
    },
    port1,
    Date.now,
  )
  context.after(() => {
    deadline.clear()
    port2.close()
  })

  // Act: the first queued phase has expired before the old timer fires. The last phase started at 10 ms and has 400 ms in total.
  deadline.arm(35)
  port2.postMessage({ startedAt: 0, ordinaryMs: 5 })
  context.mock.timers.tick(10)
  port2.postMessage({ startedAt: 10, ordinaryMs: 40 })
  context.mock.timers.tick(340)
  const stopsAtPreviousDeadline = stops
  context.mock.timers.tick(59)
  const stopsBeforeCurrentDeadline = stops
  context.mock.timers.tick(1)

  // Assert
  assert.equal(stopsAtPreviousDeadline, 0)
  assert.equal(stopsBeforeCurrentDeadline, 0)
  assert.equal(stops, 1)
})

// Value: protects=a descheduled worker gets its two measured turns, a CPU-bound call stops at its calibrated limit, and a blocked call still has a wall deadline.
test('the Wiki worker can resume a descheduled turn but still stops a CPU overrun or a blocked call', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  const cpuAtStart = { user: 7_000, system: 3_000 }
  let used = 10
  const stops: number[] = []
  const deadline = servingDeadline(
    () => stops.push(Date.now()),
    undefined,
    Date.now,
    async (start) => {
      assert.equal(start, cpuAtStart)
      return used
    },
  )
  context.after(() => deadline.clear())

  // Act: after 100 ms of wall time, the worker has used only 10 of its 100 ms CPU budget.
  deadline.arm(10, cpuAtStart)
  context.mock.timers.tick(100)
  await new Promise<void>((resolve) => setImmediate(resolve))
  const afterDeschedule = [...stops]
  used = 100
  context.mock.timers.tick(90)
  await new Promise<void>((resolve) => setImmediate(resolve))
  const afterCpuOverrun = [...stops]

  // A second turn blocks completely. Its hard wall clock still expires while the CPU check is pending.
  used = 0
  deadline.arm(10, cpuAtStart)
  context.mock.timers.tick(29_999)
  const beforeWallLimit = [...stops]
  context.mock.timers.tick(1)
  await new Promise<void>((resolve) => setImmediate(resolve))

  // Assert
  assert.deepEqual(afterDeschedule, [])
  assert.deepEqual(afterCpuOverrun, [190])
  assert.deepEqual(beforeWallLimit, [190])
  assert.deepEqual(stops, [190, 30_190])
})

// Value: protects=Node 24.0–24.5 can finish an interrupted measured turn and still stop a stuck one.
test('without parent-side worker CPU sampling, a measured Wiki turn stays open until its hard wall deadline', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  const stops: number[] = []
  const deadline = servingDeadline(
    () => stops.push(Date.now()),
    undefined,
    Date.now,
  )
  context.after(() => deadline.clear())

  // Act: an ordinary 10 ms call would trigger a CPU check after 100 ms on a newer Node.
  deadline.arm(10, { user: 10_000, system: 0 })
  context.mock.timers.tick(29_999)
  const beforeWallLimit = [...stops]
  context.mock.timers.tick(1)

  // Assert
  assert.deepEqual(beforeWallLimit, [])
  assert.deepEqual(stops, [30_000])
})

// Value: protects=missing worker CPU telemetry cannot extend a synchronous call indefinitely.
test('an unavailable Wiki worker CPU reading expires the current measured call', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  let stops = 0
  const deadline = servingDeadline(
    () => {
      stops++
    },
    undefined,
    Date.now,
    async () => {
      throw new Error('Worker CPU reading unavailable')
    },
  )
  context.after(() => deadline.clear())

  // Act
  deadline.arm(10, { user: 0, system: 0 })
  context.mock.timers.tick(100)
  await new Promise<void>((resolve) => setImmediate(resolve))

  // Assert
  assert.equal(stops, 1)
})

// Value: protects=an old worker CPU reading cannot terminate a new calibration while the parent awaits the reading.
test('a delayed CPU result for the previous Wiki worker turn cannot stop the next ordinary calibration', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  let complete!: (used: number) => void
  const reading = new Promise<number>((resolve) => {
    complete = resolve
  })
  let stops = 0
  const deadline = servingDeadline(
    () => {
      stops++
    },
    undefined,
    Date.now,
    () => reading,
  )
  context.after(() => deadline.clear())

  // Act
  deadline.arm(10, { user: 0, system: 0 })
  context.mock.timers.tick(100)
  deadline.arm()
  complete(500)
  await new Promise<void>((resolve) => setImmediate(resolve))
  context.mock.timers.tick(29_999)
  const beforeCalibrationLimit = stops
  context.mock.timers.tick(1)

  // Assert
  assert.equal(beforeCalibrationLimit, 0)
  assert.equal(stops, 1)
})

// Value: protects=delivery of calibrated timings through the real worker channel; fails_when=a valid small page remains unfinished or the worker omits its ordinary-page sample; seam=benign static Wiki content and the compiled serving function; no_claim=worst-case parser throughput.
test('the Wiki timing worker reports a completed ordinary link through its real message channel', async () => {
  // Arrange
  const pages = {
    introduction: '<p><a href="#overview">Project overview</a></p>',
  }

  // Act
  const { introduction } = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
  )

  // Assert
  assert.ok(introduction && introduction !== 'unfinished')
  assert.ok(Number.isFinite(introduction.page) && introduction.page >= 0)
  assert.ok(Number.isFinite(introduction.ordinary) && introduction.ordinary > 0)
  assert.ok([2, 5].includes(introduction.turns.length))
  for (const { ordinary, page } of introduction.turns) {
    assert.ok(
      ordinary.wallMs > 0 && (ordinary.cpuMs === null || ordinary.cpuMs >= 0),
    )
    assert.ok(page.wallMs >= 0 && (page.cpuMs === null || page.cpuMs >= 0))
  }
})

// Value: protects=the extension host from seconds of synchronous Wiki filtering; fails_when=tags or unmatched ends rescan a deep stack, including after formatting adoption changes it, so a crafted page takes many times as long as an ordinary page of its size served in turns with it; why_new=W1 and row1044 plus row1058's observed non-top insertion callback, and a closed camelCase svg name (clipPath) whose end the open-name index must lower; row1058's full parser exceeds a fixed 400 ms on any page of 1 MB under coverage; seam=none; no_claim=native editor responsiveness (reader runs in an isolated test worker); serving each crafted page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader filters a page of more than 1 MB built to make a reading from every < slow within four times the time of an ordinary page of that size', async () => {
  // Arrange: large values and links, SVG markup, and absent or already closed names after deep foreign nesting.
  const pages = {
    nestedTagStarts: `<p title="${'<b '.repeat(350_000)}">x</p>`,
    openingQuotes: `<a b="'${'<a b=\'"'.repeat(150_000)}`,
    refusedLinks: '<a href="vscode://file/x">x</a>'.repeat(35_000),
    internalAddressSpaces: (
      '<a href="x' +
      ' '.repeat(40_000) +
      'y">x</a>'
    ).padEnd(1_000_001, ' '),
    svgStyles: '<svg><style><a href="javascript:x">'.repeat(30_000),
    unmatchedForeignEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    closedForeignName: (
      '<svg><x></x>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    closedRepeatedForeignName: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</g>'.repeat(20_000) +
      '<x>'.repeat(20_000) +
      '</g>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    formattingAdoptionForeignEnds: (
      '<b><p><g></b></g></p><svg>' +
      '<x>'.repeat(20_000) +
      '</g>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedKnownForeignEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</span>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    closedCamelCaseForeignName: (
      '<svg><clipPath></clipPath>' +
      '<g>'.repeat(20_000) +
      '</clippath>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
  }

  // Act
  const times = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
  )

  // Assert: every page is over 1 MB, and each crafted page was filtered within the bound of the time of the ordinary page served in turns with it.
  assert.deepEqual(
    Object.values(pages).map((page) => page.length > 1_000_000),
    [true, true, true, true, true, true, true, true, true, true, true],
  )
  assert.deepEqual(
    Object.entries(times).filter(([, time]) =>
      exceedsServingBound(time, CRAFTED_PAGE_BOUND_RATIO),
    ),
    [],
  )
})

// Value: protects=the extension host, which filters every served Wiki page synchronously, from seconds of filtering per crafted page; fails_when=an end tag whose name no open element has walks the open elements again in plain HTML, in a table, caption, table body, row or cell, or for a formatting, heading, form, template, select, table or table-section name, so each end costs as much as the nesting is deep, or each input scans the stack for an open select, also a hidden input in a table that leaves the select open; why_new=Cycle 0046 second /ship performance review PERF1 measured 1.5 to 6 s for these pages against 150 to 220 ms for the ordinary page; seam=a worker thread, so the deadline can stop a filtering that does not end; no_claim=native editor responsiveness (reader runs in an isolated test worker); serving each crafted page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader filters a page of more than 1 MB of deep plain, table-held or foreign nesting with unmatched ends of any name within four times the time of an ordinary page', async () => {
  // Arrange: 20,000 open elements, then 20,000 ends of a name none of them has, in each insertion mode the reader skips such ends in; a row's implied tbody is open, so its absent section is tfoot. Last, inputs after a closed select and deep nesting, and hidden inputs that a table's rule takes inside an open select, each of which the reader checks for an open select.
  const pages = {
    unmatchedHtmlEnds: ('<x>'.repeat(20_000) + '</y>'.repeat(20_000)).padEnd(
      1_000_001,
      ' ',
    ),
    unmatchedEndsInKnownElements: (
      '<span>'.repeat(20_000) + '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedHtmlEndsInCell: (
      '<table><tr><td>' +
      '<x>'.repeat(20_000) +
      '</y>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignEndsInCell: (
      '<table><tr><td><svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignEndsInCaption: (
      '<table><caption><svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignEndsInFosteredTable: (
      '<table><svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignEndsInTableBody: (
      '<table><tbody><svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignEndsInRow: (
      '<table><tr><svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignSectionEndsInRow: (
      '<table><tr><svg>' +
      '<g>'.repeat(20_000) +
      '</tfoot>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignFormattingEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</b>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignCodeEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</code>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    formattingEndsAfterTheirEntryLeft: (
      '<svg><foreignObject><div><b></div></b><svg>' +
      '<g>'.repeat(20_000) +
      '</b>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    formattingEndsAfterACellClosedItsEntry: (
      '<table><tr><td><b></td><svg>' +
      '<g>'.repeat(20_000) +
      '</b>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignHeadingEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</h1>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    formEndsAfterAFormLeftInATable: (
      '<table><form></table><svg>' +
      '<g>'.repeat(20_000) +
      '</form>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    formEndsInATemplateAfterAFormLeftInATable: (
      '<table><form></table><template><svg>' +
      '<g>'.repeat(20_000) +
      '</form>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignTemplateEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</template>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignSelectEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</select>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignTableEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</table>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    inputsAfterAClosedSelectAndDeepNesting: (
      '<select></select>' +
      '<x>'.repeat(20_000) +
      '<input>'.repeat(130_000)
    ).padEnd(1_000_001, ' '),
    hiddenInputsInAnOpenSelectOfATable: (
      '<table><select>' +
      '<x>'.repeat(20_000) +
      '<input type=hidden>'.repeat(49_000)
    ).padEnd(1_000_001, ' '),
  }

  // Act
  const times = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
  )

  // Assert: every page is over 1 MB, and each crafted page was filtered within the bound of the time of the ordinary page served in turns with it.
  assert.deepEqual(
    Object.values(pages).map((page) => page.length > 1_000_000),
    [
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ],
  )
  assert.deepEqual(
    Object.entries(times).filter(([, time]) =>
      exceedsServingBound(time, CRAFTED_PAGE_BOUND_RATIO),
    ),
    [],
  )
})

// Value: protects=the extension host against the filter's reading of a page by the select rules before 2025, which it takes for every page with a select; fails_when=that reading sets the mode at each select end by the pinned reset, which walks the stack as deep as the nesting, so select pairs after deep nesting take many times as long as an ordinary page served in turns with them (619 ms against 57 ms for 270 kB before the fix); why_new=Cycle 0047 row 2 (S11-F1) added that reading; seam=a worker thread, so the deadline can stop a filtering that does not end; no_claim=native editor responsiveness (reader runs in an isolated test worker); serving the page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader filters a page of more than 1 MB of select pairs after deep nesting, which it also reads by the select rules before 2025, within four times the time of an ordinary page', async () => {
  // Arrange: 5,000 open elements, then 58,000 select pairs.
  const pages = {
    selectPairsAfterDeepNesting: (
      '<x>'.repeat(5_000) + '<select></select>'.repeat(58_000)
    ).padEnd(1_000_001, ' '),
  }

  // Act
  const times = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
  )

  // Assert: the page is over 1 MB and was filtered within the bound of the time of the ordinary page served in turns with it.
  assert.equal(pages.selectPairsAfterDeepNesting.length > 1_000_000, true)
  const crafted = times.selectPairsAfterDeepNesting
  assert.ok(
    typeof crafted === 'object' &&
      // gstack-timing-ok: the bound is a ratio to the ordinary page timed in turns with it in the same worker, not a time; this page measured 1.60 to 1.78 times it (1.70 to 1.74 under c8) and the slowest crafted page of the timing tests 2.13 times (Cycle 0047 row 73), against the bound 4
      crafted.page <= CRAFTED_PAGE_BOUND_RATIO * crafted.ordinary,
    `the page and the ordinary page served in turns with it took ${JSON.stringify(crafted)} ms`,
  )
})

// Value: protects=the extension host against a reader whose cost per select grows with the nesting above it; fails_when=a select start or end walks the open elements, for example to find the insertion mode, so the reader slows down under deep nesting many times as much as the HTML parser does (7.3 to 11.8 times for a walk at each select's end); why_new=Cycle 0046 second /ship PERF1 residual, point 7 of its brief; seam=a worker thread that times two pages of the same characters, the select pairs under the nesting and before it, in turns (under, before, under, before …), the shortest of fifteen runs each after a warm-up, first by the reader and then by the parser alone, on the thread's own processor time, which stands still while a loaded machine runs other work; no_claim=the parser's own slowdown, which only the Wiki reader's deadline bounds, and the reader's work per tag at any depth, which the test above bounds by the ordinary page's
test('select pairs under deep nesting slow the reader down at most twice as much as they slow the HTML parser alone', async () => {
  // Arrange: 5,000 elements that stay open and 15,000 select pairs, once under the open elements and once before them.
  const nesting = '<x>'.repeat(5_000)
  const selectPairs = '<select></select>'.repeat(15_000)

  // Act: in a worker, the processor time of the reader and of the parser for both pages, timed in turns.
  const worker = new Worker(
    `const { parentPort, workerData } = require('node:worker_threads')
const { readHtmlStartTags } = require(workerData.reader)
const { parse } = require(workerData.parser)
const { shortestTimesInTurns, threadCpuMs } = require(workerData.timing)
const parseAlone = (html) => parse(html, { sourceCodeLocationInfo: true, scriptingEnabled: true })
readHtmlStartTags(workerData.warmUp)
parseAlone(workerData.warmUp)
const timesOf = (read) => {
  const { measured, baseline } = shortestTimesInTurns(() => read(workerData.underNesting), () => read(workerData.beforeNesting), workerData.runs, threadCpuMs)
  return { underNesting: measured, beforeNesting: baseline }
}
parentPort.postMessage({ reader: timesOf(readHtmlStartTags), parser: timesOf(parseAlone) })`,
    {
      eval: true,
      workerData: {
        reader: join(__dirname, '..', 'utils', 'readHtmlStartTags.js'),
        parser: require.resolve('parse5'),
        timing: join(__dirname, 'utils', 'shortestTimesInTurns.js'),
        warmUp: WARM_UP_PAGE,
        underNesting: nesting + selectPairs,
        beforeNesting: selectPairs + nesting,
        runs: SELECT_PAIRS_TIMED_RUNS,
      },
    },
  )
  type SelectPairsTimes = { underNesting: number; beforeNesting: number }
  const times = await new Promise<
    { reader: SelectPairsTimes; parser: SelectPairsTimes } | 'unfinished'
  >((resolve, reject) => {
    const deadline = setTimeout(() => {
      void worker.terminate().then(() => resolve('unfinished'))
    }, FILTER_DEADLINE_MS)
    worker.once('error', (error) => {
      clearTimeout(deadline)
      reject(error)
    })
    worker.once(
      'message',
      (message: { reader: SelectPairsTimes; parser: SelectPairsTimes }) => {
        clearTimeout(deadline)
        void worker.terminate()
        resolve(message)
      },
    )
  })

  // Assert
  if (times === 'unfinished')
    assert.fail('the pages were not read before the deadline')
  const readerSlowdown = times.reader.underNesting / times.reader.beforeNesting
  const parserSlowdown = times.parser.underNesting / times.parser.beforeNesting
  assert.ok(
    readerSlowdown <= SELECT_PAIRS_SLOWDOWN_BOUND_RATIO * parserSlowdown,
    `the nesting slowed the reader down ${readerSlowdown} times and the parser alone ${parserSlowdown} times: ${JSON.stringify(times)} ms`,
  )
})

// Value: protects=the extension host against a reader whose time per page grows faster than the page, which the ratio tests pass when it slows every page alike; fails_when=filtering the ordinary page of more than 1 MB takes more than three times as long as filtering its first half (linear time gives about two), so the time to serve a page grows with its square; why_new=Cycle 0046 second /ship testing review TEST6 (the only absolute limit was the 30 s deadline); seam=a worker thread, the shortest of six runs of each size, the half and the whole page served in turns (half, whole, half, whole …) after a warm-up; no_claim=a bound in milliseconds (the host's speed is not measured); serving the half and the whole page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one size while the other ran before or after it (Discussion 354), not a load that covers every run of one size, which still fails the test
test('the reader filters an ordinary page of more than 1 MB within three times the time of its first half', async () => {
  // Arrange: the first half of the ordinary page, 4,500 of its 9,000 sections, three times, each served in turns with the whole page.
  const half = ORDINARY_PAGE.slice(0, ORDINARY_PAGE.length / 2)
  const pages = {
    firstHalf: half,
    secondHalf: half,
    thirdHalf: half,
  }

  // Act
  const times = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
  )

  // Assert: the half page holds exactly half of the sections, every run finished, and the whole page took at most three times as long.
  assert.equal(half.length * 2, ORDINARY_PAGE.length)
  const halvesInTurns = [
    times.firstHalf,
    times.secondHalf,
    times.thirdHalf,
  ].filter((time) => typeof time === 'object')
  assert.equal(
    halvesInTurns.length,
    3,
    'the pages were not filtered before the deadline',
  )
  const halfTime = Math.min(...halvesInTurns.map((time) => time.page))
  const wholeTime = Math.min(...halvesInTurns.map((time) => time.ordinary))
  assert.ok(
    wholeTime <= ORDINARY_PAGE_GROWTH_BOUND_RATIO * halfTime,
    `the whole page took ${wholeTime} ms and its half ${halfTime} ms`,
  )
})

// Value: protects=the extension host's page workers against the filter's cost on the path the reader takes for every page: the reader hands its script tag to the filter (servedWikiPageHtml), which puts it at the body's end or the page's end, after a meta where svg content is open there, reads the page again with them in it, and reads a page with a select and a noscript under all four readings, again after each round that renamed an attribute; fails_when=the pass with the reader's tag, the meta or the rounds take time that grows faster than the page, or read the page more often than the filter's docstring counts, so a page of 1 MB with a select, a noscript and an svg before its end takes more than four times as long as the ordinary page served the same way (these rows took 2.4 to 2.7 times it plain and 2.4 to 2.5 under c8 on the development host, 16 CPUs, Node 24.21); why_new=Cycle 0047 row 191 (S2PERF-2 = S2TEST-4): every timing test called the filter without the reader's tag, so this path was never timed; seam=a worker thread, so the deadline can stop a filtering that does not end; no_claim=native editor responsiveness; serving each page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader filters a page of more than 1 MB with a select, a noscript and an svg open before its body end, or before its end without a body end, with its script tag put in as the reader serves it, within four times the time of an ordinary page served the same way', async () => {
  // Arrange: a select, a noscript, the ordinary page's sections or refused links, and an svg left open, with a body end and without one.
  const start =
    '<body><select><option>a</option></select><noscript><p>n</p></noscript>'
  const refusedLinks = '<a href="vscode://file/x">x</a>'.repeat(35_000)
  const pages = {
    sectionsBeforeAnOpenSvgAtTheBodyEnd: `${start}${ORDINARY_PAGE}<svg><g></body>`,
    sectionsBeforeAnOpenSvgWithoutABodyEnd: `${start}${ORDINARY_PAGE}<svg><g>`,
    refusedLinksBeforeAnOpenSvgAtTheBodyEnd: `${start}${refusedLinks}<svg><g></body>`,
    refusedLinksBeforeAnOpenSvgWithoutABodyEnd: `${start}${refusedLinks}<svg><g>`,
  }

  // Act
  const times = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
    READER_SCRIPT_TAG,
  )

  // Assert: every page is over 1 MB, and each was filtered within the bound of the time of the ordinary page served in turns with it.
  assert.deepEqual(
    Object.values(pages).map((page) => page.length > 1_000_000),
    [true, true, true, true],
  )
  assert.deepEqual(
    Object.entries(times).filter(([, time]) =>
      exceedsServingBound(time, CRAFTED_PAGE_BOUND_RATIO),
    ),
    [],
  )
})

// Value: protects=the extension host's page workers against the filter's cost on a page with a select and a noscript whose svg Chrome's reading closes before the reader's tag: the filter reads such a page under the three other readings up to the tag's place, to tell whether one of them leaves the svg open there, besides Chrome's reading and the round of the three others, and once more by Chrome's rules with the tag in it when the tag goes at the page's end; fails_when=that check, the reading with the tag or the rounds take time that grows faster than the page, or read the page more often than the filter's docstring counts by more than half again, so such a page of more than 1 MB takes more than six times as long as the ordinary page served the same way (these rows took 3.14 to 3.75 times it with a body end and 3.46 to 4.25 without one on the development host, 16 CPUs, Node 24.21, plain and under c8); why_new=Cycle 0047 row 205 (found while fixing row 191): the timing test of row 191 left this shape out, as its count of readings (seven with a body end and eight without, against the ordinary page's two) puts it at that test's bound of four; seam=a worker thread, so the deadline can stop a filtering that does not end; no_claim=a page whose rounds rename attributes in a reading beside Chrome's, which every reading then reads again (the rounds' own tests), and native editor responsiveness; serving each page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader filters a page of more than 1 MB with a select, a noscript and an svg closed before its body end, or before its end without a body end, with its script tag put in as the reader serves it, within six times the time of an ordinary page served the same way', async (context) => {
  // Arrange: a select, a noscript and a closed svg, then the ordinary page's sections or refused links, with a body end and without one.
  const start =
    '<body><select><option>a</option></select><noscript><p>n</p></noscript><svg><g></g></svg>'
  const refusedLinks = '<a href="vscode://file/x">x</a>'.repeat(35_000)
  const pages = {
    sectionsAfterAClosedSvgAtTheBodyEnd: `${start}${ORDINARY_PAGE}</body>`,
    sectionsAfterAClosedSvgWithoutABodyEnd: `${start}${ORDINARY_PAGE}`,
    refusedLinksAfterAClosedSvgAtTheBodyEnd: `${start}${refusedLinks}</body>`,
    refusedLinksAfterAClosedSvgWithoutABodyEnd: `${start}${refusedLinks}`,
  }

  // Act
  const times = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
    READER_SCRIPT_TAG,
    CLOSED_SVG_PAGE_BOUND_RATIO,
  )

  // Assert: every page is over 1 MB, and each was filtered within the bound of the time of the ordinary page served in turns with it.
  assert.deepEqual(
    Object.values(pages).map((page) => page.length > 1_000_000),
    [true, true, true, true],
  )
  // The run's ratios stand in the test's output, so a runner's log shows how near the bound they came.
  context.diagnostic(
    Object.entries(times)
      .map(([name, time]) =>
        time === 'unfinished'
          ? `${name} unfinished`
          : `${name} ${(time.page / time.ordinary).toFixed(2)}`,
      )
      .join(', '),
  )
  assert.deepEqual(
    Object.entries(times).filter(([, time]) =>
      exceedsServingBound(time, CLOSED_SVG_PAGE_BOUND_RATIO),
    ),
    [],
  )
})

// Value: protects=the learner against an editor link far into a long page with CRLF line ends, which the reader finds at the offsets the parser reports after its input buffer dropped the first 64 KiB it read; fails_when=the start offsets drift from the page after the buffer's waterline or at a CR LF, so a refused link is read at the wrong place and served live, or text beside it is renamed; why_new=Cycle 0046 second /ship testing review TEST5 (every output test page was under 1 KB); seam=none
test('a refused link past the first 64 KiB of a page with CRLF line ends loses its link at its own place', () => {
  // Arrange: 5,000 paragraphs with a CR LF in their text and a refused link after each, about 215 KB.
  const page = '<p>x\r\ny</p><a href="vscode://file/x">x</a>\r\n'.repeat(5_000)

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(page.length > 65_536, true)
  assert.equal(
    served,
    '<p>x\r\ny</p><a data-codebook-unlinked="vscode://file/x">x</a>\r\n'.repeat(
      5_000,
    ),
  )
})

// Value: protects=the URL parser's exact edge character set and internal whitespace; fails_when=a generic trim removes Unicode space or keeps a C0 control at an edge; why_new=row 1052 replaces the trim algorithm; seam=none
test('browser addresses trim every C0 control and ASCII space only at their ends and keep other spaces', () => {
  // Arrange
  const controls = String.fromCharCode(
    ...Array.from({ length: 32 }, (_unused, index) => index + 1),
  )
  const addresses = [
    controls + 'vs\tcode://laststance.codebook/source?x=a b' + controls,
    '\u0000devin://laststance.codebook/source?path=.env',
    '\u0000antigravity-ide://laststance.codebook/source?path=.env',
    '\u0085\u00a0\u1680\u2000\u2028\u3000\ufeffx\ufeff\u3000\u2028\u2000\u1680\u00a0\u0085',
    ' x\v\fy ',
    controls,
    '',
  ]

  // Act
  const read = addresses.map(addressAsBrowserReads)

  // Assert
  assert.deepEqual(read, [
    'vscode://laststance.codebook/source?x=a b',
    '\uFFFDdevin://laststance.codebook/source?path=.env',
    '\uFFFDantigravity-ide://laststance.codebook/source?path=.env',
    '\u0085\u00a0\u1680\u2000\u2028\u3000\ufeffx\ufeff\u3000\u2028\u2000\u1680\u00a0\u0085',
    'x\v\fy',
    '',
    '',
  ])
  assert.equal(
    withServedAddresses(
      '<a href="\u0000antigravity-ide://laststance.codebook/source?path=.env">x</a>',
      'antigravity-ide',
    ),
    '<a data-codebook-unlinked="\u0000antigravity-ide://laststance.codebook/source?path=.env">x</a>',
  )
})

// Value: protects=the reading of an attribute value the filter judges, as a browser reads it; fails_when=a number of the C1 range is read as the replacement character instead of the Windows-1252 character a browser gives it, or a named reference of a character outside ASCII (with or without its semicolon) is left as written, so the reader's text of the value is not the browser's; why_new=S1 (the hand-written decoder gave way to the HTML standard's, `decodeHTMLAttribute` of entities; each expected text is Chrome 151's DOMParser reading of the value); seam=none; no_claim=the filter's judgment of these values, which a character outside ASCII does not change
test('an attribute value with a C1 number or a reference to a character outside ASCII is read as Chrome reads it', () => {
  // Arrange: two C1 numbers, decimal and hexadecimal, a no-break space with its semicolon and an e acute without it.
  const written = ['&#128;', '&#x96;', 'a&nbsp;b', '&eacute']

  // Act
  const read = written.map(browserAttributeText)

  // Assert
  assert.deepEqual(read, ['\u20ac', '\u2013', 'a\u00a0b', '\u00e9'])
})

// Value: protects=unknown character references in a source link when the reader binds it to the serving editor; fails_when=inherited Object properties replace unknown references with function text; why_new=the named-reference cases cover known names and numbers, not inherited property names; seam=none; no_claim=browser navigation (pure reader output)
test('a source link keeps unknown character references when it is bound to the serving editor', () => {
  // Arrange
  const written = '&constructor &toString &hasOwnProperty &constructor; &amp;'
  const page =
    '<a href="vscode&#58;//laststance.codebook/source?root=%2Fr&path=src/math&constructor">source</a>'

  // Act
  const decoded = browserAttributeText(written)
  const served = withServedAddresses(page, 'cursor')

  // Assert
  assert.equal(
    decoded,
    '&constructor &toString &hasOwnProperty &constructor; &',
  )
  assert.equal(
    served,
    '<a href="cursor://laststance.codebook/source?root=%2Fr&amp;path=src/math&amp;constructor">source</a>',
  )
})

// Value: protects=reading an ordinary unknown HTML element while filtering the addresses inside it; fails_when=a tag named constructor reads an inherited property as a text-content rule and throws; why_new=the parser cases use standard elements and do not cover a table prototype name; seam=none; no_claim=browser navigation (pure reader output)
test('an unknown constructor element stays readable and its refused link loses its effect', () => {
  // Arrange
  const page = '<constructor><a href="vscode://file/x">source</a></constructor>'

  // Act
  const served = withServedAddresses(page, 'cursor')

  // Assert
  assert.equal(
    served,
    '<constructor><a data-codebook-unlinked="vscode://file/x">source</a></constructor>',
  )
})

// Value: protects=the editor's extension host, which rewrites every page the Wiki reader serves synchronously, Codebook's addresses and the rail's entry included; fails_when=the rebinding of Codebook's addresses reads the page by a pattern that backtracks over quotes and slashes, or the entry's description id is looked for once per number in the whole page, so a page of 1 MB stalls the host for minutes, many times as long as an ordinary page served in turns with it; why_new=Cycle 0046 /ship third review W1 and W5 (the rebinding joins the filter's single pass); seam=a worker thread, so the deadline can stop a rewrite that does not end; no_claim=native editor responsiveness (the rewrite runs in an isolated test worker); serving each crafted page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader serves a page of more than 1 MB built to make a pattern of its tags or its ids slow, Codebook’s addresses and the rail’s entry included, within four times the time of an ordinary page of that size', async () => {
  // Arrange: values that run into slashes, quotes that open values, and a page whose headings carry the numbered ids of the entry's description, with an entry of 0.2.29.0 that needs one.
  const pages = {
    slashValues: '<x/href=<x/href='.repeat(70_000),
    openingQuotes: `<a b="'${'<a b=\'"'.repeat(150_000)}`,
    numberedIds:
      '<p class="open-in-editor"><a href="vscode://laststance.codebook/source?root=%2Fr&amp;path=a.ts&amp;line=1">Open in VS Code</a></p>' +
      Array.from(
        { length: 40_000 },
        (_unused, index) => `<h2 id="codebook-open-target-${index + 2}">h</h2>`,
      ).join(''),
  }

  // Act
  const times = await servingTimes(
    'rebindDeepWikiEditorLinks',
    'rebindDeepWikiEditorLinks',
    pages,
  )

  // Assert: every page is over 1 MB, and each crafted page was served within the bound of the time of the ordinary page served in turns with it.
  assert.deepEqual(
    Object.values(pages).map((page) => page.length > 1_000_000),
    [true, true, true],
  )
  assert.deepEqual(
    Object.entries(times).filter(([, time]) =>
      exceedsServingBound(time, CRAFTED_PAGE_BOUND_RATIO),
    ),
    [],
  )
})

// Value: protects=a page that the publisher let through and the reader serves: both tell its comments, start tags and attribute values apart from its text, the publisher to judge and rename ids and the reader to judge and rebind addresses; fails_when=the reader's single reading and the publisher's reading part on a page the publisher accepts, so the reader passes over an attribute the publisher read, or reads one in what the publisher took for text, unseen; why_new=Cycle 0046 row 241 held the two copies of one pattern in step; third review W1 and W5 gave the reader a tokenizer of its own, so the test now holds what both read; seam=none (the shipped publisher's reading and the compiled reader)
test('the reader reads the same attributes and values as the shipped publisher in pages the publisher accepts, with comments, quoted brackets, bare values and escaped code', async () => {
  // Arrange: the publisher's reading of a page's attributes, and pages of the forms the publisher reads exactly.
  const { withAttributeValues, unreadMarkupOf } = (await import(
    pathToFileURL(
      join(
        __dirname,
        '..',
        '..',
        'skills',
        'codebook',
        'render-wiki-diagrams.mjs',
      ),
    ).href
  )) as {
    withAttributeValues: (
      html: string,
      rewrite: (name: string, text: string) => string,
    ) => string
    unreadMarkupOf: (html: string) => string | undefined
  }
  const pages = [
    '<h2 id="flow" class="a b">Flow</h2><p title="a > b" data-x=bare>t</p>',
    '<!-- <a href="javascript:x"> --><p id="after-comment">a</p><!-- x --!><p id="after-bang">b</p><!--><p id="after-short">c</p>',
    '<p title="<b>">quoted bracket</p><p title=\'it said "x"\' lang=en>q</p>',
    '<pre><code>&lt;a href="vscode://file/x"&gt;</code></pre><p class="code-note">e</p>',
    '<a href="pages/a&amp;b.html#start" title="A &amp; B">l</a><img src="flow.png" alt="" width=10>',
  ]

  // Act: the name and the value of every attribute with a value, as each reads them.
  const readings = pages.map((page) => {
    const publisher: string[] = []
    withAttributeValues(page, (name, text) => {
      publisher.push(`${name}=${text}`)
      return text
    })
    const reader = readHtmlStartTags(page).flatMap(({ attributes }) =>
      attributes
        .filter((attribute) => attribute.written !== undefined)
        .map(
          (attribute) =>
            `${attribute.name}=${browserAttributeText(attribute.written ?? '')}`,
        ),
    )
    return { accepted: unreadMarkupOf(page) === undefined, publisher, reader }
  })

  // Assert: the publisher reads each page exactly, and the two readings agree.
  assert.deepEqual(
    readings.map(({ accepted }) => accepted),
    [true, true, true, true, true],
  )
  assert.deepEqual(
    readings.map(({ reader }) => reader),
    readings.map(({ publisher }) => publisher),
  )
  assert.deepEqual(
    readings.map(({ reader }) => reader.length),
    [4, 3, 3, 1, 5],
  )
})

// Value: protects=the reader's handling of links after foreign/HTML tree boundaries; fails_when=an ignored outer end hides a real anchor; why_new=row1058 inert Chromium comparison; seam=none; no_claim=native editor or visual acceptance
test('an ignored outer SVG end does not hide a link after an HTML child closes', () => {
  // Arrange: the div keeps the outer SVG end from closing foreignObject.
  const page =
    '<svg><foreignObject><div></svg></div></foreignObject>' +
    '<style><p><a href="vscode://file/example">marker</a></p></style>'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert: Chromium reads the anchor after p leaves the SVG style element.
  assert.equal(
    served,
    '<svg><foreignObject><div></svg></div></foreignObject>' +
      '<style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style>',
  )
})

// Value: protects=a served page's editor link after an svg element closes while another of its name stays open; fails_when=the reader's count of open names drops a name when one of two elements of that name closes, so a later end of that name is skipped and a live link in svg is served as written, or style text is renamed; why_new=the timing pages repeat names but compare times only, and no reader test closes one of two same-named svg elements; seam=none; no_claim=native editor or visual acceptance (Chrome 151's DOMParser fixed the expected pages)
test('an end tag still closes an svg element after an inner one of the same name closed, so the link after it is judged where a browser reads it', () => {
  // Arrange: the second </g> closes the outer g, so its style is svg markup; the second </svg> closes the outer svg, so its style holds text.
  const outerGroupEnd =
    '<svg><g><g></g><foreignObject></g><style><a href="vscode://file/etc/hosts">hosts</a></style>'
  const outerSvgEnd =
    '<svg><svg></svg><g></svg><style><a href="vscode://file/example">marker</a></style>'

  // Act
  const servedAfterGroup = withServedAddresses(outerGroupEnd, 'vscode')
  const servedAfterSvg = withServedAddresses(outerSvgEnd, 'vscode')

  // Assert
  assert.equal(
    servedAfterGroup,
    '<svg><g><g></g><foreignObject></g><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
  )
  assert.equal(
    servedAfterSvg,
    '<svg><svg></svg><g></svg><style><a href="vscode://file/example">marker</a></style>',
  )
})

// Value: protects=the learner against an editor link after an end tag written in svg content with the name of an svg element that svg writes in mixed case, while an HTML element of that name in lower case is open below the svg; fails_when=the reader hands the end to the HTML rules under its lower-case name, so it closes the HTML element with the svg inside it, a later plaintext ends the reading, and the link after it is served live while Chrome, which first writes the end's name in svg case and so matches no HTML element, keeps the svg open and shows the link; why_new=Cycle 0046 second /ship pass 2 testing review P2T1 (one row for each of the 36 names of the svg case table); seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('an end tag in svg content with a name svg writes in mixed case leaves an HTML element of the lower-case name open, so the link after a plaintext in the svg loses its link', () => {
  // Arrange: an HTML element of each name, an svg in it, the name's end, and a plaintext in the svg that a browser reads as an svg element.
  const pages = [
    '<article><altglyph><svg></altglyph><plaintext></plaintext></svg></altglyph><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><altglyphdef><svg></altglyphdef><plaintext></plaintext></svg></altglyphdef><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><altglyphitem><svg></altglyphitem><plaintext></plaintext></svg></altglyphitem><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><animatecolor><svg></animatecolor><plaintext></plaintext></svg></animatecolor><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><animatemotion><svg></animatemotion><plaintext></plaintext></svg></animatemotion><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><animatetransform><svg></animatetransform><plaintext></plaintext></svg></animatetransform><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><clippath><svg></clippath><plaintext></plaintext></svg></clippath><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feblend><svg></feblend><plaintext></plaintext></svg></feblend><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fecolormatrix><svg></fecolormatrix><plaintext></plaintext></svg></fecolormatrix><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fecomponenttransfer><svg></fecomponenttransfer><plaintext></plaintext></svg></fecomponenttransfer><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fecomposite><svg></fecomposite><plaintext></plaintext></svg></fecomposite><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feconvolvematrix><svg></feconvolvematrix><plaintext></plaintext></svg></feconvolvematrix><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fediffuselighting><svg></fediffuselighting><plaintext></plaintext></svg></fediffuselighting><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fedisplacementmap><svg></fedisplacementmap><plaintext></plaintext></svg></fedisplacementmap><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fedistantlight><svg></fedistantlight><plaintext></plaintext></svg></fedistantlight><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feflood><svg></feflood><plaintext></plaintext></svg></feflood><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fefunca><svg></fefunca><plaintext></plaintext></svg></fefunca><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fefuncb><svg></fefuncb><plaintext></plaintext></svg></fefuncb><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fefuncg><svg></fefuncg><plaintext></plaintext></svg></fefuncg><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fefuncr><svg></fefuncr><plaintext></plaintext></svg></fefuncr><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fegaussianblur><svg></fegaussianblur><plaintext></plaintext></svg></fegaussianblur><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feimage><svg></feimage><plaintext></plaintext></svg></feimage><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><femerge><svg></femerge><plaintext></plaintext></svg></femerge><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><femergenode><svg></femergenode><plaintext></plaintext></svg></femergenode><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><femorphology><svg></femorphology><plaintext></plaintext></svg></femorphology><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feoffset><svg></feoffset><plaintext></plaintext></svg></feoffset><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fepointlight><svg></fepointlight><plaintext></plaintext></svg></fepointlight><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fespecularlighting><svg></fespecularlighting><plaintext></plaintext></svg></fespecularlighting><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fespotlight><svg></fespotlight><plaintext></plaintext></svg></fespotlight><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fetile><svg></fetile><plaintext></plaintext></svg></fetile><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feturbulence><svg></feturbulence><plaintext></plaintext></svg></feturbulence><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><foreignobject><svg></foreignobject><plaintext></plaintext></svg></foreignobject><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><glyphref><svg></glyphref><plaintext></plaintext></svg></glyphref><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><lineargradient><svg></lineargradient><plaintext></plaintext></svg></lineargradient><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><radialgradient><svg></radialgradient><plaintext></plaintext></svg></radialgradient><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><textpath><svg></textpath><plaintext></plaintext></svg></textpath><a href="vscode://file/etc/hosts">Open the source</a></article>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<article><altglyph><svg></altglyph><plaintext></plaintext></svg></altglyph><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><altglyphdef><svg></altglyphdef><plaintext></plaintext></svg></altglyphdef><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><altglyphitem><svg></altglyphitem><plaintext></plaintext></svg></altglyphitem><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><animatecolor><svg></animatecolor><plaintext></plaintext></svg></animatecolor><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><animatemotion><svg></animatemotion><plaintext></plaintext></svg></animatemotion><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><animatetransform><svg></animatetransform><plaintext></plaintext></svg></animatetransform><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><clippath><svg></clippath><plaintext></plaintext></svg></clippath><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feblend><svg></feblend><plaintext></plaintext></svg></feblend><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fecolormatrix><svg></fecolormatrix><plaintext></plaintext></svg></fecolormatrix><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fecomponenttransfer><svg></fecomponenttransfer><plaintext></plaintext></svg></fecomponenttransfer><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fecomposite><svg></fecomposite><plaintext></plaintext></svg></fecomposite><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feconvolvematrix><svg></feconvolvematrix><plaintext></plaintext></svg></feconvolvematrix><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fediffuselighting><svg></fediffuselighting><plaintext></plaintext></svg></fediffuselighting><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fedisplacementmap><svg></fedisplacementmap><plaintext></plaintext></svg></fedisplacementmap><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fedistantlight><svg></fedistantlight><plaintext></plaintext></svg></fedistantlight><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feflood><svg></feflood><plaintext></plaintext></svg></feflood><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fefunca><svg></fefunca><plaintext></plaintext></svg></fefunca><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fefuncb><svg></fefuncb><plaintext></plaintext></svg></fefuncb><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fefuncg><svg></fefuncg><plaintext></plaintext></svg></fefuncg><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fefuncr><svg></fefuncr><plaintext></plaintext></svg></fefuncr><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fegaussianblur><svg></fegaussianblur><plaintext></plaintext></svg></fegaussianblur><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feimage><svg></feimage><plaintext></plaintext></svg></feimage><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><femerge><svg></femerge><plaintext></plaintext></svg></femerge><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><femergenode><svg></femergenode><plaintext></plaintext></svg></femergenode><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><femorphology><svg></femorphology><plaintext></plaintext></svg></femorphology><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feoffset><svg></feoffset><plaintext></plaintext></svg></feoffset><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fepointlight><svg></fepointlight><plaintext></plaintext></svg></fepointlight><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fespecularlighting><svg></fespecularlighting><plaintext></plaintext></svg></fespecularlighting><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fespotlight><svg></fespotlight><plaintext></plaintext></svg></fespotlight><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fetile><svg></fetile><plaintext></plaintext></svg></fetile><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><feturbulence><svg></feturbulence><plaintext></plaintext></svg></feturbulence><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><foreignobject><svg></foreignobject><plaintext></plaintext></svg></foreignobject><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><glyphref><svg></glyphref><plaintext></plaintext></svg></glyphref><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><lineargradient><svg></lineargradient><plaintext></plaintext></svg></lineargradient><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><radialgradient><svg></radialgradient><plaintext></plaintext></svg></radialgradient><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><textpath><svg></textpath><plaintext></plaintext></svg></textpath><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
  ])
})

// Value: protects=the learner against an editor link after a feDropShadow start or end in svg content, the one name of the HTML standard's svg case table (37 names, as Chrome has it) that parse5 8.1.0's table (36) lacks; fails_when=the reader leaves fedropshadow in lower case, so an end in svg content closes an HTML fedropshadow element with the svg in it and a plaintext hides a live link, or an svg feDropShadow element keeps a lower-case name, so its end in svg content no longer closes it and a CDATA start in the svg title hides a live link, or a lower-case end in MathML content closes it and a plaintext's text is renamed; why_new=Cycle 0046 second /ship pass 2 fixing cycle finding FX-A-3 (the parent's Chrome oracle on the P2T1 fix); seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('a feDropShadow start or end in svg content is written in svg case as Chrome writes it, so the link after a plaintext or in a CDATA start is judged where a browser reads it', () => {
  // Arrange: an HTML fedropshadow element with an svg in it and the end in lower and in svg case; an svg feDropShadow with an svg title and the end in svg content; an svg feDropShadow and a lower-case end in MathML text.
  const pages = [
    '<article><fedropshadow><svg></fedropshadow><plaintext></plaintext></svg></fedropshadow><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fedropshadow><svg></feDropShadow><plaintext></plaintext></svg></fedropshadow><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<svg><fedropshadow><title><svg></fedropshadow></svg><![CDATA[ x ><a href="vscode://file/etc/hosts">Open the source</a> ]]>',
    '<svg><feDropShadow><foreignObject><math><mtext></fedropshadow><plaintext><a href="vscode://file/etc/hosts">Open the source</a>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<article><fedropshadow><svg></fedropshadow><plaintext></plaintext></svg></fedropshadow><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><fedropshadow><svg></feDropShadow><plaintext></plaintext></svg></fedropshadow><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<svg><fedropshadow><title><svg></fedropshadow></svg><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a> ]]>',
    '<svg><feDropShadow><foreignObject><math><mtext></fedropshadow><plaintext><a href="vscode://file/etc/hosts">Open the source</a>',
  ])
})

// Value: protects=a served page's text after an end tag written in MathML content with the lower-case name of an svg element that svg writes in mixed case and that is open further down; fails_when=the reader compares the end's name with the element's name lowered, so it closes the svg element and the MathML above it, and a plaintext or xmp that a browser reads as raw text inside the MathML text is read as an svg element, so the text after it is read as tags and renamed; why_new=Cycle 0046 second /ship pass 2 testing review P2T1 (Chrome compares the element's own name with the end's, which only svg content writes in svg case); seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('an end tag in MathML content leaves open an svg element whose name svg writes in mixed case, so a plaintext or xmp after it holds text as a browser reads it', () => {
  // Arrange: an svg clipPath, foreignObject or linearGradient, MathML text inside it, and the svg element's end in lower case.
  const pages = [
    '<svg><clipPath><foreignObject><math><mtext></clippath><plaintext><a href="vscode://file/etc/hosts">hosts</a>',
    '<svg><foreignObject><math><mi></foreignobject><plaintext><a href="vscode://file/etc/hosts">hosts</a>',
    '<svg><linearGradient><foreignObject><math><mtext></lineargradient><xmp><a href="vscode://file/etc/hosts">hosts</a></xmp>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<svg><clipPath><foreignObject><math><mtext></clippath><plaintext><a href="vscode://file/etc/hosts">hosts</a>',
    '<svg><foreignObject><math><mi></foreignobject><plaintext><a href="vscode://file/etc/hosts">hosts</a>',
    '<svg><linearGradient><foreignObject><math><mtext></lineargradient><xmp><a href="vscode://file/etc/hosts">hosts</a></xmp>',
  ])
})

// Value: protects=the learner against an editor link after an end tag that names an svg element with a letter outside ASCII, which a browser matches by lowering A to Z only; fails_when=the foreign end rule lowers every letter of the element's name as the pinned parser does, so `</gÀ>` misses an open `gÀ` and the style after it is read as text while a browser serves its live `vscode://file` link, or `</gk>` closes a `gK` written with a Kelvin sign that a browser leaves open; why_new=found by the Chrome comparison of Cycle 0046 second /ship PERF1's differential; seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('an end tag closes an svg element whose name holds a letter outside ASCII only when the names match with A to Z lowered, so the link after it is judged where a browser reads it', () => {
  // Arrange: the first two ends close gÀ and gK (Kelvin sign) with the title in them, so the style is svg markup; the last two ends match no element, so the title and the svg stay open.
  const pages = [
    '<svg><g\u00c0><title></g\u00c0><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><g\u212a><title></g\u212a><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><g\u212a><title></gk><style><a href="vscode://file/example">marker</a></style>',
    '<table><tr><td><svg><g\u212a><title><svg><g></gk></svg><style></style></title><style><a href="vscode://file/etc/hosts">hosts</a></style>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<svg><g\u00c0><title></g\u00c0><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><g\u212a><title></g\u212a><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><g\u212a><title></gk><style><a href="vscode://file/example">marker</a></style>',
    '<table><tr><td><svg><g\u212a><title><svg><g></gk></svg><style></style></title><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
  ])
})

// Value: protects=served Wiki links after HTML tree recovery; fails_when=full tree construction retains the marker across implicit and non-top closes is lost; why_new=row1058 browser comparisons; seam=none; no_claim=native or visual acceptance
test('HTML form, button, heading, table and formatting rules keep later foreign links visible', () => {
  // Arrange: each expected result is fixed by the inert-browser comparison.
  const cases: readonly [string, string][] = [
    [
      '<svg><foreignObject><form><form></form></foreignObject><style><p><a href="vscode://file/example">marker</a></p></style>',
      '<svg><foreignObject><form><form></form></foreignObject><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style>',
    ],
    [
      '<svg><foreignObject><button><button></button></foreignObject><style><p><a href="vscode://file/example">marker</a></p></style>',
      '<svg><foreignObject><button><button></button></foreignObject><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style>',
    ],
    [
      '<svg><foreignObject><h1><h2></h2></foreignObject><style><p><a href="vscode://file/example">marker</a></p></style>',
      '<svg><foreignObject><h1><h2></h2></foreignObject><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style>',
    ],
    [
      '<svg><foreignObject><table><tr><td></table></foreignObject><style><p><a href="vscode://file/example">marker</a></p></style>',
      '<svg><foreignObject><table><tr><td></table></foreignObject><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style>',
    ],
    [
      '<svg><foreignObject><b><p><i>x</b></i></p></foreignObject><style><p><a href="vscode://file/example">marker</a></p></style></svg>',
      '<svg><foreignObject><b><p><i>x</b></i></p></foreignObject><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style></svg>',
    ],
    [
      '<svg><foreignObject><form><div></form></div></foreignObject><style><p><a href="vscode://file/example">marker</a></p></style></svg>',
      '<svg><foreignObject><form><div></form></div></foreignObject><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style></svg>',
    ],
  ]

  // Act / Assert
  for (const [page, expected] of cases)
    assert.equal(withServedAddresses(page, 'vscode'), expected, page)
})

// Value: protects=served Wiki links after HTML tree recovery; fails_when=select compatibility stays in HTML dispatch and survives insertion-mode resets is lost, or a nested select or a select end no longer closes the open select, or an outer select past the cell counts as open; why_new=row1058 browser comparisons; the last four rows came from the /ship coverage audit, where each kept the reader green while one select adapter was removed; seam=none; no_claim=native or visual acceptance
test('current select rules keep foreign elements, end tags, table resets and templates', () => {
  // Arrange: each expected result is fixed by the inert-browser comparison; the last six by Chrome 151's DOMParser.
  const cases: readonly [string, string][] = [
    [
      '<select><svg><style><p><a href="vscode://file/example">marker</a></p></style></svg></select>',
      '<select><svg><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style></svg></select>',
    ],
    [
      '<select><svg><select><style><p><a href="vscode://file/example">marker</a></p></style></select></svg></select>',
      '<select><svg><select><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style></select></svg></select>',
    ],
    [
      '<select><svg><select></select><style><p><a href="vscode://file/example">marker</a></p></style></svg></select>',
      '<select><svg><select></select><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style></svg></select>',
    ],
    [
      '<select><div></select><svg><style><p><a href="vscode://file/example">marker</a></p></style></svg>',
      '<select><div></select><svg><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style></svg>',
    ],
    [
      '<select><table><tr><td>x</td></tr></table><svg><style><p><a href="vscode://file/example">marker</a></p></style></svg></select>',
      '<select><table><tr><td>x</td></tr></table><svg><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style></svg></select>',
    ],
    [
      '<select><template><svg><style><p><a href="vscode://file/example">marker</a></p></style></svg></template></select>',
      '<select><template><svg><style><p><a data-codebook-unlinked="vscode://file/example">marker</a></p></style></svg></template></select>',
    ],
    // A nested select closes the select of its cell, so the later section end closes the svg and the style holds text.
    [
      '<table><tr><td><select><select><svg><g></tbody><style><a href="vscode://file/example">marker</a></style>',
      '<table><tr><td><select><select><svg><g></tbody><style><a href="vscode://file/example">marker</a></style>',
    ],
    // A closed select gives its cell back the table's rules, so the section end closes the svg.
    [
      '<table><tr><td><select></select><svg><g></tbody><style><a href="vscode://file/example">marker</a></style>',
      '<table><tr><td><select></select><svg><g></tbody><style><a href="vscode://file/example">marker</a></style>',
    ],
    // The outer select is outside the cell's scope, so the inner select closes alone and Chrome reads the style as text; the select rules before 2025 ignore the table in the outer select, so the inner one closes it, the style is svg markup and the link loses its link.
    [
      '<select><table><tr><td><select></select><svg><g></tbody><style><a href="vscode://file/example">marker</a></style>',
      '<select><table><tr><td><select></select><svg><g></tbody><style><a data-codebook-unlinked="vscode://file/example">marker</a></style>',
    ],
    // After a select inside foreignObject closes, the outer select's children are read as in body, so a later svg is foreign.
    [
      '<select><svg><foreignObject><select></select><svg><style><a href="vscode://file/example">marker</a></style>',
      '<select><svg><foreignObject><select></select><svg><style><a data-codebook-unlinked="vscode://file/example">marker</a></style>',
    ],
    // A nested select closes the open one and is ignored, so the select end finds no select and the svg keeps a live link.
    [
      '<select><select><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
      '<select><select><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    ],
    // A select end closes the select with the svg inside it, so the style holds text.
    [
      '<select><div><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
      '<select><div><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    ],
  ]

  // Act
  const served = cases.map(([page]) => withServedAddresses(page, 'vscode'))

  // Assert: the served pages, and the links Chrome itself reads as tags, which hold its select rules where the served page also takes a link another reading follows.
  assert.deepEqual(
    served,
    cases.map(([, expected]) => expected),
  )
  assert.deepEqual(
    cases.map(([page]) => chromeLinkAddresses(page)),
    [
      ['vscode://file/example'],
      ['vscode://file/example'],
      ['vscode://file/example'],
      ['vscode://file/example'],
      ['vscode://file/example'],
      ['vscode://file/example'],
      [],
      [],
      [],
      ['vscode://file/example'],
      ['vscode://file/etc/hosts'],
      [],
    ],
  )
})

// Value: protects=the learner against an editor link after a select that Chromium closes at a table row, a new cell or an input; fails_when=the reader keeps the select open in body rules, so its end closes the svg and a live `vscode://file` link in svg's style is served as written; why_new=the /ship coverage audit found the three pages; the select table covers a select's own children, not the tokens that close it; seam=none; no_claim=native editor or visual acceptance (Chrome 151's DOMParser fixed the expected pages)
test('an editor link after a select that a table row, a new cell or an input closes loses its link where Chromium reads it', () => {
  // Arrange: in each page Chromium closes the select first, so </select> is ignored and the style stays svg markup with a live link.
  const pages = [
    '<table><select><tr><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tr><td><select><td><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<select><input><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><select><td><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><select></table><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tr><td><select></td><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><colgroup><select><tr><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<table><select><tr><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tr><td><select><td><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<select><input><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><select><td><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><select></table><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tr><td><select></td><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><colgroup><select><tr><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
  ])
})

// Value: protects=the learner against an editor link after a select that a hidden input closes only where Chromium's body rule takes the input; fails_when=Chrome's reading lets every input close an open select, so a hidden input in a table makes its style svg markup, or lets none do so, so a hidden input in a caption leaves a live `vscode://file` link served; why_new=row 1064; Cycle 0047 row 2 (S11-F1) also takes the table's link, which the select rules before 2025 follow (any input closes the select there), so Chrome's reading is held by its own start tags; Chrome 151 DOMParser on the same pages; seam=none; no_claim=native editor (browser result from headless Chromium's DOMParser)
test('a hidden input closes an open select in a table caption but not in the table itself, as Chromium reads them', () => {
  // Arrange: in a table the table rule takes a hidden input and leaves the select open; in a caption the body rule closes the select.
  const inTable =
    '<table><select><input type=hidden><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>'
  const inCaption =
    '<table><caption><select><input type=hidden><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>'

  // Act
  const servedInTable = withServedAddresses(inTable, 'vscode')
  const servedInCaption = withServedAddresses(inCaption, 'vscode')

  // Assert: in Chrome's reading the table's select end closes the svg, so its anchor is style text, and the caption's svg stays open with a live link; a browser of the select rules before 2025 closes the table's select at the input, so both links lose their link.
  assert.equal(
    servedInTable,
    '<table><select><input type=hidden><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
  )
  assert.equal(
    servedInCaption,
    '<table><caption><select><input type=hidden><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
  )
  assert.deepEqual(
    [chromeLinkAddresses(inTable), chromeLinkAddresses(inCaption)],
    [[], ['vscode://file/etc/hosts']],
  )
})

// Value: protects=Chrome's reading of the text after a select inside svg markup whose elements bear table or frameset names (an svg colgroup or frameset), which a browser reads as svg elements; fails_when=the reader sets the mode after a select starts, ends or a table in it closes by the pinned reset, which reads an svg colgroup as a column group and an svg frameset as a frameset, so a later style is dropped and its text read as tags; why_new=Cycle 0046 second /ship PERF1 residual, point 7 of its brief (the select reset also walked the stack); Cycle 0047 row 2 (S11-F1) renames the link of an open select's style, as the select rules before 2025 read that link as a start tag (one the parser then ignores), so Chrome's reading is held by its own start tags; found by the differential of that change, where 58 of 59 differing pages agreed with Chrome only after it; seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('a select inside svg markup with a column group or frameset keeps the mode it came in, open, closed or after a table in it, so Chrome reads a later style as text, and the link in it loses its link where the older select rules read it as a tag', () => {
  // Arrange: in each page the select keeps the body rules, so the style is raw text.
  const pages = [
    '<svg><colgroup><foreignObject><select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><frameset><foreignObject><select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><colgroup><foreignObject><select></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><colgroup><foreignObject><select><table></table><style><a href="vscode://file/etc/hosts">hosts</a></style>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert: Chrome reads no link in any page; the older select rules read the link of an open select's style as a start tag, so it is renamed, and a closed select gives that style its text in both.
  assert.deepEqual(served, [
    '<svg><colgroup><foreignObject><select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><frameset><foreignObject><select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><colgroup><foreignObject><select></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><colgroup><foreignObject><select><table></table><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
  ])
  assert.deepEqual(pages.map(chromeLinkAddresses), [[], [], [], []])
})

// Value: protects=the learner's page and its editor links where svg or MathML markup holds an element with a table cell's name (an svg td or a MathML th) and a template or a table inside its integration point closes; fails_when=the reader's insertion-mode reset reads such an element as an HTML cell, as the pinned parser's does, so the table end pops the whole stack and the parser throws (the reader then refuses the page, while Chrome shows it with a live link); why_new=Cycle 0046 second /ship fixer A's finding FX-A-2 (a grid of 209,304 pages made plain parse5 throw on 318 and the reader on 108); seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('a template or a table that closes inside svg or MathML markup with a table cell’s name leaves the table’s mode as a browser reads it, so the page is read without a throw and the link after the table loses its link', () => {
  // Arrange: an svg or MathML td or th that the HTML standard does not read as a cell, an integration point in it, a template or table that opens and closes there, and the table's end; after it a style with text and a refused link.
  const pages = [
    '<table><svg><td><foreignObject><template></template></table><style><a href="vscode://file/example">marker</a></style><a href="vscode://file/etc/hosts">hosts</a>',
    '<table><tbody><svg><th><desc><template></template></tbody><style><a href="vscode://file/example">marker</a></style><a href="vscode://file/etc/hosts">hosts</a>',
    '<table><tr><svg><td><title><template></template></tr><style><a href="vscode://file/example">marker</a></style><a href="vscode://file/etc/hosts">hosts</a>',
    '<table><caption><svg><td><foreignObject><table></table></table><style><a href="vscode://file/example">marker</a></style><a href="vscode://file/etc/hosts">hosts</a>',
    '<table><math><th><mtext><template></template></table><style><a href="vscode://file/example">marker</a></style><a href="vscode://file/etc/hosts">hosts</a>',
    '<table><caption><math><td><annotation-xml encoding="text/html"><table></table></table><style><a href="vscode://file/example">marker</a></style><a href="vscode://file/etc/hosts">hosts</a>',
  ]

  // Act: each page as served, or the error the filter threw.
  const served = pages.map((page) => {
    try {
      return withServedAddresses(page, 'vscode')
    } catch (error) {
      return String(error)
    }
  })

  // Assert: the style holds text and the link after the table loses its link.
  assert.deepEqual(served, [
    '<table><svg><td><foreignObject><template></template></table><style><a href="vscode://file/example">marker</a></style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a>',
    '<table><tbody><svg><th><desc><template></template></tbody><style><a href="vscode://file/example">marker</a></style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a>',
    '<table><tr><svg><td><title><template></template></tr><style><a href="vscode://file/example">marker</a></style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a>',
    '<table><caption><svg><td><foreignObject><table></table></table><style><a href="vscode://file/example">marker</a></style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a>',
    '<table><math><th><mtext><template></template></table><style><a href="vscode://file/example">marker</a></style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a>',
    '<table><caption><math><td><annotation-xml encoding="text/html"><table></table></table><style><a href="vscode://file/example">marker</a></style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a>',
  ])
})

// Value: protects=the learner against an editor link after an end tag inside an open select that names an element opened before the select, which Chrome ignores because an open select ends the scope of what lies below it; fails_when=the reader gives such an end the body rules, so it closes the element with the select and the svg or MathML inside it, and a plaintext or xmp there hides the link from the filter while Chrome, still in the svg or MathML, shows it live; why_new=Cycle 0046 second /ship pass 2 testing review P2T2 (11 of 16 fuzz misses in 40,000 random pages; one row per element name of those cases), and the list item row from the Step 7 pass 3 coverage audit G4, where the list item scope's end at a select was untested; seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('an end tag inside an open select that names an element opened before it is ignored, so a link after a plaintext or in an xmp of the svg or MathML in the select loses its link', () => {
  // Arrange: each element opened before the select, an svg or MathML element in the select, the element's end, and a plaintext or xmp a browser reads as foreign markup.
  const pages = [
    '<article><b><select><svg></b><plaintext></plaintext></svg></select></b><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><div><select><math></div><xmp><a href="vscode://file/etc/hosts">Open the source</a></xmp></math></select></div></article>',
    '<article><h1><select><svg></h1><xmp><a href="vscode://file/etc/hosts">Open the source</a></xmp></svg></select></h1></article>',
    '<article><h2><select><math></h2><plaintext></plaintext></math></select></h2><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><h3><select><svg></h3><plaintext></plaintext></svg></select></h3><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><h4><select><math></h4><xmp><a href="vscode://file/etc/hosts">Open the source</a></xmp></math></select></h4></article>',
    '<article><h5><select><svg></h5><xmp><a href="vscode://file/etc/hosts">Open the source</a></xmp></svg></select></h5></article>',
    '<article><h6><select><math></h6><plaintext></plaintext></math></select></h6><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><code><select><svg></code><plaintext></plaintext></svg></select></code><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><em><select><math></em><xmp><a href="vscode://file/etc/hosts">Open the source</a></xmp></math></select></em></article>',
    '<article><ul><select><svg></ul><xmp><a href="vscode://file/etc/hosts">Open the source</a></xmp></svg></select></ul></article>',
    '<article><object><select><math></object><plaintext></plaintext></math></select></object><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><font><select><svg></font><plaintext></plaintext></svg></select></font><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><li><select><svg></li><plaintext></plaintext></svg></select></li><a href="vscode://file/etc/hosts">Open the source</a></article>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<article><b><select><svg></b><plaintext></plaintext></svg></select></b><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><div><select><math></div><xmp><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></xmp></math></select></div></article>',
    '<article><h1><select><svg></h1><xmp><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></xmp></svg></select></h1></article>',
    '<article><h2><select><math></h2><plaintext></plaintext></math></select></h2><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><h3><select><svg></h3><plaintext></plaintext></svg></select></h3><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><h4><select><math></h4><xmp><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></xmp></math></select></h4></article>',
    '<article><h5><select><svg></h5><xmp><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></xmp></svg></select></h5></article>',
    '<article><h6><select><math></h6><plaintext></plaintext></math></select></h6><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><code><select><svg></code><plaintext></plaintext></svg></select></code><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><em><select><math></em><xmp><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></xmp></math></select></em></article>',
    '<article><ul><select><svg></ul><xmp><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></xmp></svg></select></ul></article>',
    '<article><object><select><math></object><plaintext></plaintext></math></select></object><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><font><select><svg></font><plaintext></plaintext></svg></select></font><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><li><select><svg></li><plaintext></plaintext></svg></select></li><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
  ])
})

// Value: protects=the learner against an editor link after an end inside an svg or MathML integration point in an open select, which ends the scope there as Chrome 151 does; fails_when=the select's scope walk passes the integration points, so </div> pops the svg or math Chrome keeps open and a plaintext hides a live link; why_new=Cycle 0046 second /ship Step 7 pass 3 coverage audit G5 (no row put an integration point between the end and its element in a select); seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('an end inside an svg or MathML integration point in an open select that names an element opened outside the point is ignored, so the link after a plaintext loses its link', () => {
  // Arrange: a div opened in the select, an svg foreignObject or a MathML mi in it, and the div's end inside the integration point.
  const pages = [
    '<article><select><div><svg><foreignObject></div></foreignObject><plaintext></plaintext></svg></div></select><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><select><div><math><mi></div></mi><plaintext></plaintext></math></div></select><a href="vscode://file/etc/hosts">Open the source</a></article>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<article><select><div><svg><foreignObject></div></foreignObject><plaintext></plaintext></svg></div></select><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><select><div><math><mi></div></mi><plaintext></plaintext></math></div></select><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
  ])
})

// Value: protects=Chrome's reading of the text after the ends Chrome does act on inside an open select: its own end, an end of an element opened inside it, a cell's end by the table rules, and a paragraph end that first leaves the svg; fails_when=the select's scope also hides these ends, so the svg stays open and a plaintext's text is read as tags; why_new=Cycle 0046 second /ship pass 2 testing review P2T2 (the table of ends Chrome acts on, pinned before the fix); Cycle 0047 row 2 (S11-F1) takes the link after an ignored svg, div and plaintext in a select, which the select rules before 2025 follow, so Chrome's reading is held by its own start tags; seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('the select end, an end of an element opened inside the select, a cell end and a paragraph end still close the svg in an open select, so Chrome reads a plaintext after them as text, and the link after the select loses its link where the older select rules follow it', () => {
  // Arrange
  const pages = [
    '<article><select><svg></select><plaintext></plaintext></svg><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><select><div><svg></div><plaintext></plaintext></svg></select><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<table><tr><td><select><svg></td><plaintext></plaintext></svg></select><a href="vscode://file/etc/hosts">Open the source</a></table>',
    '<article><p><select><svg></p><plaintext></plaintext></svg></select></p><a href="vscode://file/etc/hosts">Open the source</a></article>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert: Chrome reads every link as plaintext; the select rules before 2025 ignore the svg, the div and the plaintext in the select, so the link after the select's end is a tag there and loses its link, while a plaintext after a closed select holds it as text in both.
  assert.deepEqual(served, [
    '<article><select><svg></select><plaintext></plaintext></svg><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><select><div><svg></div><plaintext></plaintext></svg></select><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<table><tr><td><select><svg></td><plaintext></plaintext></svg></select><a href="vscode://file/etc/hosts">Open the source</a></table>',
    '<article><p><select><svg></p><plaintext></plaintext></svg></select></p><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
  ])
  assert.deepEqual(pages.map(chromeLinkAddresses), [[], [], [], []])
})

// Value: protects=the learner against an editor link after a start tag inside an open select that would close a paragraph or a list item opened before the select; fails_when=the start tag closes the outer paragraph or list item with the select, so a later formatting end pops the svg that Chrome keeps open, and a plaintext or xmp there hides a live link from the filter; why_new=Cycle 0046 second /ship pass 2 testing review P2T2 (an open select ends every scope but the table scope, for start tags too); seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('a block or list item start inside an open select leaves the paragraph or list item opened before the select open, so a link in the svg after a formatting end loses its link', () => {
  // Arrange
  const pages = [
    '<article><b><p><select><div><svg></b><plaintext></plaintext></svg></div></select><a href="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><b><li><select><li><svg></b><xmp><a href="vscode://file/etc/hosts">Open the source</a></xmp></svg></li></select></article>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<article><b><p><select><div><svg></b><plaintext></plaintext></svg></div></select><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></article>',
    '<article><b><li><select><li><svg></b><xmp><a data-codebook-unlinked="vscode://file/etc/hosts">Open the source</a></xmp></svg></li></select></article>',
  ])
})

// Value: protects=the learner against an editor link in a CDATA start after an end tag that names the MathML or svg integration point an HTML element is open in (mi, mo, mn, ms, mtext, annotation-xml, desc, title); fails_when=the body rules' end of an unknown name matches the integration point by its tag id whatever its namespace, as parse5 8.0.1's did, so the end closes it, the CDATA start is read as a CDATA section in MathML or svg and the link in it is hidden from the filter, while Chrome stops at the special foreign element, keeps the HTML element current, reads a bogus comment that ends at the first > and shows the link; why_new=Cycle 0046 second /ship pass 2 P2T2's random differential against Chrome (the one miss left in 35,115 pages); seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('an end tag that names the MathML or svg integration point an HTML element is open in is ignored, so the link in a CDATA start after it loses its link', () => {
  // Arrange
  const pages = [
    '<math><mi><span></mi><![CDATA[ x ><a href="vscode://file/etc/hosts">hosts</a> ]]>',
    '<math><mo><span></mo><![CDATA[ x ><a href="vscode://file/etc/hosts">hosts</a> ]]>',
    '<math><mn><span></mn><![CDATA[ x ><a href="vscode://file/etc/hosts">hosts</a> ]]>',
    '<math><ms><span></ms><![CDATA[ x ><a href="vscode://file/etc/hosts">hosts</a> ]]>',
    '<math><mtext><span></mtext><![CDATA[ x ><a href="vscode://file/etc/hosts">hosts</a> ]]>',
    '<math><annotation-xml encoding="text/html"><span></annotation-xml><![CDATA[ x ><a href="vscode://file/etc/hosts">hosts</a> ]]>',
    '<svg><desc><span></desc><![CDATA[ x ><a href="vscode://file/etc/hosts">hosts</a> ]]>',
    '<svg><title><span></title><![CDATA[ x ><a href="vscode://file/etc/hosts">hosts</a> ]]>',
    '<table><tr><td><svg><desc><span></desc><![CDATA[ x ><a href="vscode://file/etc/hosts">hosts</a> ]]>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<math><mi><span></mi><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a> ]]>',
    '<math><mo><span></mo><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a> ]]>',
    '<math><mn><span></mn><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a> ]]>',
    '<math><ms><span></ms><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a> ]]>',
    '<math><mtext><span></mtext><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a> ]]>',
    '<math><annotation-xml encoding="text/html"><span></annotation-xml><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a> ]]>',
    '<svg><desc><span></desc><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a> ]]>',
    '<svg><title><span></title><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a> ]]>',
    '<table><tr><td><svg><desc><span></desc><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a> ]]>',
  ])
})

// Value: protects=Chrome's reading of the text after a select that a hidden input leaves open in a table body or a row, or whose type is written in capitals; fails_when=HTML_PARSER_HIDDEN_INPUT_TABLE_MODES misses the table-body or the row mode, or the type is compared without ASCII case folding, so the input closes the select, the select end leaves the svg open and the style text is read as tags; why_new=Cycle 0046 second /ship testing review TEST3 (only the table mode and a lower-case type were pinned); Cycle 0047 row 2 (S11-F1) takes the style's link, which the select rules before 2025 follow (any input closes the select there), so Chrome's reading is held by its own start tags; seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('a hidden input in a table body or a row, or written HIDDEN, leaves an open select open, so Chrome reads the style after the select as text, and its link loses its link where the older select rules follow it', () => {
  // Arrange: in Chrome's reading the table rule takes each input, so </select> closes the select with the svg in it and the style holds text.
  const pages = [
    '<table><tbody><select><input type=hidden><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tr><select><input type=hidden><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><select><input type=HIDDEN><svg><g></select><style><a href="vscode://file/etc/hosts">hosts</a></style>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert: Chrome reads each link as style text; the select rules before 2025 close the select at the input, the svg stays open and the link is a tag there, so it loses its link.
  assert.deepEqual(served, [
    '<table><tbody><select><input type=hidden><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tr><select><input type=hidden><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><select><input type=HIDDEN><svg><g></select><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
  ])
  assert.deepEqual(pages.map(chromeLinkAddresses), [[], [], []])
})

// Value: protects=a live editor link after a noscript that a browser with scripting reads as raw text, and one inside the noscript that a browser without scripting reads as a link; fails_when=the filter reads the page only with scripting disabled, so the noscript's style swallows the link after it, or only with scripting enabled, so the link inside the noscript is served live to a browser with JavaScript off; why_new=no reader test wrote noscript (/ship coverage audit); Cycle 0047 row 2 (S11-F1) added the reading without scripting, so the inner link now loses its link (Chrome 151's DOMParser, which reads with scripting off, follows it); seam=none; no_claim=native editor (Chrome 151 iframe srcdoc with scripting gave the result for the link after the noscript)
test('a link after a noscript is judged as a browser with scripting reads it, and a link inside the noscript, which a browser without scripting follows, loses its link too', () => {
  // Arrange: with scripting a noscript holds raw text up to its end tag; without scripting it holds markup.
  const afterNoscript =
    '<noscript><style></noscript><a href="vscode://file/etc/hosts">x</a>'
  const insideNoscript =
    '<noscript><a href="vscode://file/example">x</a></noscript>'

  // Act
  const servedAfter = withServedAddresses(afterNoscript, 'vscode')
  const servedInside = withServedAddresses(insideNoscript, 'vscode')

  // Assert
  assert.equal(
    servedAfter,
    '<noscript><style></noscript><a data-codebook-unlinked="vscode://file/etc/hosts">x</a>',
  )
  assert.equal(
    servedInside,
    '<noscript><a data-codebook-unlinked="vscode://file/example">x</a></noscript>',
  )
  assert.deepEqual(
    [chromeLinkAddresses(afterNoscript), chromeLinkAddresses(insideNoscript)],
    [['vscode://file/etc/hosts'], []],
  )
})

// Value: protects=literal text after a heading-family end from foreign content; fails_when=the no-match shortcut discards an h2 end while h1 is open; why_new=row1058 browser capture054; seam=none
test('a heading-family end from a foreign child restores HTML style text', () => {
  // Arrange
  const page =
    '<svg><foreignObject><h1><svg><g></h2><style><a href="vscode://file/example">marker</a></style>'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert: the apparent anchor is raw text after h2 closes the open h1.
  assert.equal(
    served,
    '<svg><foreignObject><h1><svg><g></h2><style><a href="vscode://file/example">marker</a></style>',
  )
})

// Value: protects=the learner against an editor link after a `</p>` or `</br>` that leaves svg, and a served page's text after a heading end that closes an open heading of another level, though no element of the end's name is open; fails_when=the reader skips such an end as one that changes nothing (p or br missing from HTML_PARSER_ABSENT_END_BODY_NAMES, a level missing from HTML_PARSER_HEADING_NAMES), so a CDATA section hides a live `vscode://file` link or style text is renamed; why_new=Cycle 0046 second /ship testing review TEST1, after PERF1 skips absent ends in every mode; seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('a </p> or </br> leaves svg and a heading end closes an open heading of any other level, so what follows is judged where a browser reads it', () => {
  // Arrange: after </p> or </br> the CDATA start is a bogus comment that ends at its first >, so the link is a tag; each heading end closes the open heading and the svg in it, so the style holds text.
  const pages = [
    '<svg><g></p><![CDATA[ x ><a href="vscode://file/etc/hosts">hosts</a> ]]>',
    '<svg><g></br><![CDATA[ x ><a href="vscode://file/etc/hosts">hosts</a> ]]>',
    '<svg><foreignObject><h2><svg><g></h1><style><a href="vscode://file/example">marker</a></style>',
    '<svg><foreignObject><h3><svg><g></h2><style><a href="vscode://file/example">marker</a></style>',
    '<svg><foreignObject><h4><svg><g></h3><style><a href="vscode://file/example">marker</a></style>',
    '<svg><foreignObject><h5><svg><g></h4><style><a href="vscode://file/example">marker</a></style>',
    '<svg><foreignObject><h6><svg><g></h5><style><a href="vscode://file/example">marker</a></style>',
    '<svg><foreignObject><h1><svg><g></h6><style><a href="vscode://file/example">marker</a></style>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<svg><g></p><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a> ]]>',
    '<svg><g></br><![CDATA[ x ><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a> ]]>',
    '<svg><foreignObject><h2><svg><g></h1><style><a href="vscode://file/example">marker</a></style>',
    '<svg><foreignObject><h3><svg><g></h2><style><a href="vscode://file/example">marker</a></style>',
    '<svg><foreignObject><h4><svg><g></h3><style><a href="vscode://file/example">marker</a></style>',
    '<svg><foreignObject><h5><svg><g></h4><style><a href="vscode://file/example">marker</a></style>',
    '<svg><foreignObject><h6><svg><g></h5><style><a href="vscode://file/example">marker</a></style>',
    '<svg><foreignObject><h1><svg><g></h6><style><a href="vscode://file/example">marker</a></style>',
  ])
})

// Value: protects=the learner against an editor link after a `</table>` in a template's content, where no table is open but the end still closes the open caption, table section or row; fails_when=the reader skips `</table>` there as an absent end ('table' missing from a mode's set in HTML_PARSER_ABSENT_END_MODE_TABLE_NAMES), so the later section or row end closes the svg and a live `vscode://file` link in svg's style is served as written; why_new=Cycle 0046 second /ship PERF1 skips absent ends in the table modes; seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages, reading the template's content)
test('a </table> in a template closes the open caption, table section or row though no table is open, so a link in a later svg style loses its link', () => {
  // Arrange: </table> closes the caption, tbody or tr with its svg; the next svg is fostered into the template, and the caption, tbody or tr end is then ignored.
  const pages = [
    '<template><caption><svg><g></table><svg></caption><style><a href="vscode://file/etc/hosts">hosts</a></style></template>',
    '<template><tbody><svg><g></table><svg></tbody><style><a href="vscode://file/etc/hosts">hosts</a></style></template>',
    '<template><tr><svg><g></table><svg></tr><style><a href="vscode://file/etc/hosts">hosts</a></style></template>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<template><caption><svg><g></table><svg></caption><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style></template>',
    '<template><tbody><svg><g></table><svg></tbody><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style></template>',
    '<template><tr><svg><g></table><svg></tr><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style></template>',
  ])
})

// Value: protects=the learner against an editor link after a formatting end that removes the entry of a formatting element closed earlier, also once a caption or a cell closed after it, or a form end that forgets a form left in a table, though no element of the end's name is open; fails_when=the reader's count of the active formatting list's names misses an entry (a pushed one, or one the adoption agency inserts after its bookmark), a caption's or a cell's end takes off the count an entry listed before its marker, or the form end is skipped while the form pointer is set, so a later end closes the svg and a live `vscode://file` link in svg's style is served as written; why_new=Cycle 0046 second /ship testing review TEST1 and PERF1's list index; the caption and cell pages came from the second Step 7 audit, where the reader stayed green with the clear's count running past the marker; seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the first two and the last expected page; the caption and cell pages were fixed by the pinned parse5's own tree)
test('a formatting end removes the entry of a formatting element closed earlier, also after a caption or a cell closed, and a form end forgets a form left in a table, so a link in a later svg style loses its link', () => {
  // Arrange: in the first four pages the second </b> removes the entry of a b that </div> closed, so the next svg is not put in a b again and the last </b> leaves it open; in the third and fourth a caption or a cell opened and closed in between, whose end clears the list only back to its own marker; in the last page </form> clears the pointer, so the later form is inserted and stops </x> before the svg.
  const pages = [
    '<svg><foreignObject><div><b><svg><g></div></b><svg><g></b><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><foreignObject><div><b><address><address><address><address><address><address><address><address><address>x</b><svg><g></div></b><svg><g></b><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><foreignObject><div><b><svg><g></div><table><caption></caption></table></b><svg><g></b><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><foreignObject><div><b><svg><g></div><table><tr><td></td></tr></table></b><svg><g></b><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><form></table></form><x><form><svg><g></x><style><a href="vscode://file/etc/hosts">hosts</a></style>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<svg><foreignObject><div><b><svg><g></div></b><svg><g></b><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><foreignObject><div><b><address><address><address><address><address><address><address><address><address>x</b><svg><g></div></b><svg><g></b><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><foreignObject><div><b><svg><g></div><table><caption></caption></table></b><svg><g></b><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<svg><foreignObject><div><b><svg><g></div><table><tr><td></td></tr></table></b><svg><g></b><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><form></table></form><x><form><svg><g></x><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
  ])
})

// Value: protects=active Wiki links after an unmatched table-section end; fails_when=the parser closes a row because tr alone is in scope, or the row's guard also refuses a matching section that has no row; why_new=row1058 inert Chromium captures055/056; the section without a row came from the /ship coverage audit, where the reader stayed green with the guard in every insertion mode; seam=none; no_claim=native editor or visual acceptance
test('an absent table section cannot hide a foreign link while a matching section restores style text', () => {
  // Arrange: the implicit section is tbody; thead is absent.
  const unmatched =
    '<table><tr><svg><g></thead><style><a href="vscode://file/example">marker</a></style>'
  const matched =
    '<table><tr><svg><g></tbody><style><a href="vscode://file/example">marker</a></style>'
  // A thead written without a row: its end closes it although no tr is open (Chrome 151's DOMParser).
  const matchedWithoutRow =
    '<table><thead><svg><g></thead><style><a href="vscode://file/example">marker</a></style>'

  // Act
  const unmatchedResult = withServedAddresses(unmatched, 'vscode')
  const matchedResult = withServedAddresses(matched, 'vscode')
  const matchedWithoutRowResult = withServedAddresses(
    matchedWithoutRow,
    'vscode',
  )

  // Assert: only the unmatched end leaves an active SVG anchor to filter.
  assert.equal(
    unmatchedResult,
    '<table><tr><svg><g></thead><style><a data-codebook-unlinked="vscode://file/example">marker</a></style>',
  )
  assert.equal(
    matchedResult,
    '<table><tr><svg><g></tbody><style><a href="vscode://file/example">marker</a></style>',
  )
  assert.equal(
    matchedWithoutRowResult,
    '<table><thead><svg><g></thead><style><a href="vscode://file/example">marker</a></style>',
  )
})

// Value: protects=the learner against an editor link after a table-section end in a row that a browser ignores: the section is open nowhere, or only in an outer table, out of table scope; fails_when=a section name is missing from HTML_PARSER_TABLE_SECTION_NAMES, so the pinned parser closes the inner row because a tr is in scope, or an absent section end is no longer skipped as one that changes nothing, and the svg closes with it, so a live `vscode://file` link in svg's style is served as written; why_new=Cycle 0046 second /ship testing review TEST2 (only thead was pinned) and PERF1, after which an absent section end in a row is skipped before the guard; seam=none; no_claim=native editor (Chrome 151's DOMParser fixed the expected pages)
test('a tbody, tfoot or thead end in a row whose section is absent, or open only in an outer table, cannot close the row, so a link in a later svg style loses its link', () => {
  // Arrange: in the first two pages the section is open nowhere; in the last three only the outer table has it, outside the inner table's scope.
  const pages = [
    '<table><thead><tr><svg><g></tbody><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tr><svg><g></tfoot><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tbody><tr><td><table><thead><tr><svg><g></tbody><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tfoot><tr><td><table><tr><svg><g></tfoot><style><a href="vscode://file/etc/hosts">hosts</a></style>',
    '<table><thead><tr><td><table><tr><svg><g></thead><style><a href="vscode://file/etc/hosts">hosts</a></style>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<table><thead><tr><svg><g></tbody><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tr><svg><g></tfoot><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tbody><tr><td><table><thead><tr><svg><g></tbody><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><tfoot><tr><td><table><tr><svg><g></tfoot><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
    '<table><thead><tr><td><table><tr><svg><g></thead><style><a data-codebook-unlinked="vscode://file/etc/hosts">hosts</a></style>',
  ])
})

// Value: protects=the browser from promoting a duplicate href after the first is renamed; fails_when=only parse5's first normalized attribute is kept; why_new=row1058 original-offset contract; seam=none
test('all original duplicate URL attributes lose their effects', () => {
  // Arrange
  const page =
    '<a href="vscode://file/first" HREF="vscode://file/second">marker</a>'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert: changing the first name cannot activate an unedited second href.
  assert.equal(
    served,
    '<a data-codebook-unlinked="vscode://file/first" data-codebook-unlinked="vscode://file/second">marker</a>',
  )
})

/**
 * The addresses of the links Chrome 151 with scripting reads as start tags in a page, as written, so that a test of a page with a select or a noscript holds Chrome's own reading beside the served page, which also takes the links other readings follow; called by those tests and by {@link followedEditorAddresses}.
 * @param page - The page as published.
 * @returns The written `href` values of the start tags Chrome reads, in page order.
 * @example
 * chromeLinkAddresses('<a href="x">x</a><style><a href="y"></style>') // => ['x']
 */
function chromeLinkAddresses(page: string): string[] {
  return readHtmlStartTags(page)
    .flatMap(({ attributes }) => attributes)
    .filter((attribute) => attribute.name === 'href')
    .map((attribute) => attribute.written ?? '')
}

/** The editor address the cross-reading tests put in a link: another extension's address, which the filter refuses. */
const OTHER_EDITOR_ADDRESS = 'vscode://file/x'

/**
 * The addresses of the links the pinned parser alone puts in its tree of a page, a template's content included: those a browser of the select rules before 2025 follows, with scripting on or off; called by {@link followedEditorAddresses} and the differential of the older select rules.
 * @param page - The page.
 * @param scriptingEnabled - Whether the parser reads it with scripting, so that a noscript holds text.
 * @returns The `href` values of the tree's elements, in tree order.
 * @example
 * pinnedParserLinkAddresses('<select><style></select><a href="y">', true) // => ['y']
 */
function pinnedParserLinkAddresses(
  page: string,
  scriptingEnabled: boolean,
): string[] {
  const found: string[] = []
  const visit = (node: Parse5.DefaultTreeAdapterMap['node']): void => {
    if ('attrs' in node)
      for (const attribute of node.attrs)
        if (attribute.name === 'href') found.push(attribute.value)
    if ('childNodes' in node) for (const child of node.childNodes) visit(child)
    if ('content' in node) visit(node.content)
  }
  visit(parse5.parse(page, { scriptingEnabled }))
  return found
}

/**
 * The editor addresses a browser would follow in a page, under each reading the cross-reading tests compare: Chrome 151's with scripting (the reader's own reading of start tags) and the pinned parser alone with scripting on and off, whose select rules are those before 2025; called by the cross-reading tests.
 * @param page - The page as served.
 * @returns For each reading, the `href` values of its links that name {@link OTHER_EDITOR_ADDRESS}.
 * @example
 * followedEditorAddresses('<p>text</p>') // => { chrome: [], beforeSelectRulesOf2025: [], withoutScripting: [] }
 */
function followedEditorAddresses(page: string): Record<string, string[]> {
  const isOtherEditorAddress = (address: string): boolean =>
    address === OTHER_EDITOR_ADDRESS
  return {
    chrome: chromeLinkAddresses(page).filter(isOtherEditorAddress),
    beforeSelectRulesOf2025: pinnedParserLinkAddresses(page, true).filter(
      isOtherEditorAddress,
    ),
    withoutScripting: pinnedParserLinkAddresses(page, false).filter(
      isOtherEditorAddress,
    ),
  }
}

/**
 * A page of the cross-reading tests: an opening that Chrome 151 with scripting reads as the start of text (a select with a raw-text element, a CDATA section, a noscript), a link to {@link OTHER_EDITOR_ADDRESS}, and a closing; built from its parts so that each shape keeps its name.
 * @param opening - The markup before the link.
 * @param closing - The markup after it.
 * @param linkAttribute - The link's attribute name: `href` as published, or the filter's rename.
 * @returns The page.
 * @example
 * shapePage('<p>', '</p>', 'href') // => '<p><a href="vscode://file/x">x</a></p>'
 */
function shapePage(
  opening: string,
  closing: string,
  linkAttribute: 'href' | 'data-codebook-unlinked',
): string {
  return `${opening}<a ${linkAttribute}="${OTHER_EDITOR_ADDRESS}">x</a>${closing}`
}

/** The shapes of Cycle 0046's adversarial review S11-F1, by name: in each one Chrome 151 with scripting reads the link as text, and a browser of the select rules before 2025, or one without scripting for the noscript, reads it as a link. */
const CROSS_READING_SHAPES: Readonly<Record<string, [string, string]>> = {
  'select-style': ['<select><style></select>', '</style>'],
  'table-td-select-style': ['<table><td><select><style></td>', ''],
  'select-iframe': ['<select><iframe></select>', '</iframe>'],
  'select-xmp': ['<select><xmp></select>', '</xmp>'],
  'select-plaintext': ['<select><plaintext></select>', ''],
  'select-title': ['<select><title></select>', '</title>'],
  'select-cdata': ['<select><svg><![CDATA[x></select>', ']]>'],
  'select-div-style': ['<select><div><style></div></select>', ''],
  noscript: ['<noscript>', '</noscript>'],
}

// Value: protects=the learner whose default browser (the reader opens in it) reads a select by the HTML standard's rules before 2025 or runs without scripting, against another extension's editor link that Chrome 151 with scripting reads as text; fails_when=the filter judges a page only as Chrome 151 with scripting reads it, so a link it reads in a style, iframe, xmp, plaintext, title or CDATA section opened in a select, or in a noscript, is served live and such a browser follows it (the pinned parser alone, whose select rules are those before 2025, reads each link live before the fix); why_new=Cycle 0047 row 2 (S11-F1, Claude adversarial, High); seam=none (the pinned parser alone stands for a browser of the older select rules, and with scripting off for one without scripting); no_claim=which Firefox or Safari versions read a select by the older rules (neither browser ran here)
test('an editor link that Chrome reads as text in a raw-text element opened in a select, in a CDATA section there or in a noscript loses its link, so no browser reading follows it', () => {
  // Arrange: each named shape with a link to another extension's address.
  const pages = Object.entries(CROSS_READING_SHAPES).map(
    ([name, [opening, closing]]) => [name, shapePage(opening, closing, 'href')],
  )

  // Act
  const served = pages.map(([name = '', page = '']) => [
    name,
    withServedAddresses(page, 'vscode'),
  ])

  // Assert: each link is renamed with its text kept, no reading follows the address, and a second filtering changes nothing.
  assert.deepEqual(
    served,
    Object.entries(CROSS_READING_SHAPES).map(([name, [opening, closing]]) => [
      name,
      shapePage(opening, closing, 'data-codebook-unlinked'),
    ]),
  )
  assert.deepEqual(
    served.map(([name = '', page = '']) => [
      name,
      followedEditorAddresses(page),
    ]),
    Object.keys(CROSS_READING_SHAPES).map((name) => [
      name,
      { chrome: [], beforeSelectRulesOf2025: [], withoutScripting: [] },
    ]),
  )
  assert.deepEqual(
    served.map(([, page = '']) => withServedAddresses(page, 'vscode')),
    served.map(([, page]) => page),
  )
})

// Value: protects=Chrome's reading of a style inside a select as raw text, and the learner whose browser keeps the select rules before 2025, which ignore that style and follow the link after the select's end; fails_when=Chrome's reading drops the style in a select, or the filter serves that link live; why_new=Cycle 0047 row 2 (S11-F1) turned the served value (the link was served live before); seam=none; no_claim=native editor
test('a style inside a select is text in Chrome’s reading, and the link in it loses its link, as the older select rules read it as a link', () => {
  // Arrange: current Chromium treats style as HTML raw text inside select; the older rules ignore it.
  const page =
    '<select><style></select><a href="vscode://file/example">marker</a>'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert: Chrome reads the apparent anchor as style text, and the served page takes its link.
  assert.equal(
    served,
    '<select><style></select><a data-codebook-unlinked="vscode://file/example">marker</a>',
  )
  assert.deepEqual(chromeLinkAddresses(page), [])
})

// Value: protects=the learner whose Chrome reads a page the filter changed for another reading, against an editor link that only that change lets Chrome read; fails_when=withNoLinkAnyReadingRefuses stops after its first round, so the rename of a link the older select rules read turns Chrome's end of an element named href into the end of another name, the svg that end closed stays open, and the script after it is an svg script whose link Chrome follows; why_new=Cycle 0047 row 71 (S7-G1), the second round had no test; seam=none (the reader's reading of Chrome 151 stands for Chrome, the pinned parser for a browser of the older select rules); no_claim=native editor (no browser ran)
test('when renaming a link the older select rules read leaves an svg open in Chrome’s reading, the filter reads the page again, and the link Chrome then reads in an svg script loses its link too', () => {
  // Arrange: Chrome reads a style in a select as text, which the older rules ignore; those rules read a tag whose quoted value holds Chrome's end of the style, an element named href and an svg; what Chrome reads as the end of that element, which closes the svg, the older rules read as a link; and a script's text holds a link, which an svg script would hold as a tag.
  const styleInSelect = '<select><style>'
  const tagOfTheOlderRules = '<a title="</style><href><svg>" '
  const hrefEndOrLink = `</href =${OTHER_EDITOR_ADDRESS}>`
  const scriptWithLink = `<script><a href=${OTHER_EDITOR_ADDRESS}></script></select>`
  const page =
    styleInSelect + tagOfTheOlderRules + hrefEndOrLink + scriptWithLink
  const afterTheFirstRound =
    styleInSelect +
    tagOfTheOlderRules +
    `</data-codebook-unlinked =${OTHER_EDITOR_ADDRESS}>` +
    scriptWithLink

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert: Chrome reads no link in the page as published, but reads the script's link once the first rename left the svg open; the served page takes both links, no reading follows the address, and a second filtering changes nothing.
  assert.deepEqual(chromeLinkAddresses(page), [])
  assert.deepEqual(chromeLinkAddresses(afterTheFirstRound), [
    OTHER_EDITOR_ADDRESS,
  ])
  assert.equal(
    served,
    '<select><style><a title="</style><href><svg>" </data-codebook-unlinked =vscode://file/x><script><a data-codebook-unlinked=vscode://file/x></script></select>',
  )
  assert.deepEqual(followedEditorAddresses(served), {
    chrome: [],
    beforeSelectRulesOf2025: [],
    withoutScripting: [],
  })
  assert.equal(withServedAddresses(served, 'vscode'), served)
})

/** Where the select corpus of the older select rules puts its select: in the body, in each part of a table, in a template and a template's cell, in svg's and MathML's integration points, and nested in each other, a template in a select among them. */
const SELECT_PLACES: Readonly<Record<string, string>> = {
  body: '',
  table: '<table>',
  'table body': '<table><tbody>',
  row: '<table><tr>',
  cell: '<table><tr><td>',
  caption: '<table><caption>',
  template: '<template>',
  'template cell': '<template><td>',
  'svg foreignObject': '<svg><foreignObject>',
  'MathML mi': '<math><mi>',
  'template in a cell': '<table><tr><td><template>',
  'cell in a template': '<template><table><tr><td>',
  'caption in a cell': '<table><tr><td><table><caption>',
  'caption in svg foreignObject': '<svg><foreignObject><table><caption>',
  'svg foreignObject in a cell': '<table><tr><td><svg><foreignObject>',
  'template in a select': '<select><template>',
  'template cell in a select': '<select><template><td>',
}
/** What the select corpus puts in its select: nothing, an option, an option group, svg markup with a style, which the older select rules ignore, and a template with a link. */
const SELECT_CONTENTS: Readonly<Record<string, string>> = {
  nothing: '',
  option: '<option>o',
  'option group': '<optgroup><option>o',
  'svg style': '<svg><style>s',
  'template with a link': '<template><a href="in-template">t</a></template>',
}
/** The tokens that close the corpus's select under the older select rules: its end, a select, an input, a keygen and a textarea anywhere, and the table's tokens where the select is in a table. */
const SELECT_CLOSERS: Readonly<Record<string, string>> = {
  'select end': '</select>',
  select: '<select>',
  input: '<input>',
  keygen: '<keygen>',
  textarea: '<textarea></textarea>',
  table: '<table>',
  cell: '<td>',
  row: '<tr>',
  caption: '<caption>',
  'table body': '<tbody>',
  'table end': '</table>',
  'cell end': '</td>',
  'caption end': '</caption>',
}
/** What follows the closed select in the corpus: markup whose reading turns on the mode the select leaves (a style in svg content holds markup, an HTML one text), each with links of its own. */
const AFTER_SELECT: Readonly<Record<string, string>> = {
  'svg style': '<svg><style><a href="svg-style">x</a></style></svg>',
  'svg style after a template':
    '<svg><template></template><style><a href="svg-style-after-template">x</a></style></svg>',
  xmp: '<xmp><a href="in-xmp"></xmp><a href="after-xmp">x</a>',
  'svg CDATA':
    '<svg><![CDATA[x><a href="in-cdata">]]></svg><a href="after-cdata">x</a>',
  'svg style in a new cell':
    '<td><svg><style><a href="svg-style-in-cell">x</a></style></svg>',
}

// Value: protects=the learner whose browser reads a select by the HTML standard's rules before 2025, against a link that browser follows after a select closed and the filter's reading of those rules takes for text; fails_when=that reading gives the place of a closed select a mode other than the one it came in (restoreModeOfClosedSelect keeps the select's own mode), so svg content after it is ignored, a later style is read as raw text and its link as text, while such a browser keeps the link; why_new=Cycle 0047 row 70 (TEST-6), the restore of row 2 had only a timing test; seam=none (the pinned parser alone stands for a browser of the older select rules); no_claim=a wrong mode that makes the reading take more tags than such a browser (it then judges more, and no link stays live), and the restore's speed, which the timing test of select pairs holds
test('after a select in a table part, a template, svg or MathML, nested or not, closes by its end, an input, a keygen, a textarea or a table token, the reading by the older select rules takes as a tag every link a browser of those rules keeps', () => {
  // Arrange: every combination of the corpus's places, contents, closers and what follows.
  const pages = Object.entries(SELECT_PLACES).flatMap(([place, opening]) =>
    Object.entries(SELECT_CONTENTS).flatMap(([content, inside]) =>
      Object.entries(SELECT_CLOSERS).flatMap(([closer, closing]) =>
        Object.entries(AFTER_SELECT).map(([after, following]) => ({
          name: `${place} | ${content} | ${closer} | ${after}`,
          page: `${opening}<select>${inside}${closing}${following}`,
        })),
      ),
    ),
  )

  // Act
  const results = pages.map(({ name, page }) => {
    const takenAsTags = readHtmlStartTags(page, {
      selectRules: 'before-2025',
      scriptingEnabled: true,
    })
      .flatMap(({ attributes }) => attributes)
      .filter((attribute) => attribute.name === 'href')
      .map((attribute) => attribute.written)
    const kept = pinnedParserLinkAddresses(page, true)
    return {
      name,
      keptCount: kept.length,
      missed: kept.filter((address) => !takenAsTags.includes(address)),
    }
  })

  // Assert: the corpus holds 5,525 pages whose trees keep 5,046 links, and the reading takes each of them as a tag.
  assert.equal(results.length, 5_525)
  assert.equal(
    results.reduce((sum, { keptCount }) => sum + keptCount, 0),
    5_046,
  )
  assert.deepEqual(
    results.filter(({ missed }) => missed.length > 0),
    [],
  )
})

// Value: protects=the text of a served page that shows markup (a comment, a style's or a script's text, an attribute's quoted value) and the reader's own script, whose hash its policy names; fails_when=the filter reads a tag inside what a browser reads as text and renames text there, or loses its place after such text and leaves a tag after it unjudged; why_new=Cycle 0046 /ship third review W1 (the page is read once, as a browser reads it); seam=none, the served page is compared as text
test('markup a browser reads as a comment, as a style’s or a script’s text or inside a quoted value is served as written, and a link after each is still judged', () => {
  // Arrange
  const page =
    '<!-- <a href="javascript:a"> -->' +
    '<style>a::after { content: "<a href=javascript:b>" }</style>' +
    '<script>const link = \'<a href="javascript:c">\'</script>' +
    '<p title="<a href=javascript:d>">t</p>' +
    '<textarea><a href="javascript:e"></textarea>' +
    '<a href="javascript:f">f</a>'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(
    served,
    '<!-- <a href="javascript:a"> -->' +
      '<style>a::after { content: "<a href=javascript:b>" }</style>' +
      '<script>const link = \'<a href="javascript:c">\'</script>' +
      '<p title="<a href=javascript:d>">t</p>' +
      '<textarea><a href="javascript:e"></textarea>' +
      '<a data-codebook-unlinked="javascript:f">f</a>',
  )
})

// Value: protects=the learner against a link inside svg or MathML, where a browser reads a style's and a script's content as markup, and after a script whose text a browser ends later than its first end tag; fails_when=the filter takes the content of svg's style or script for text, or ends a script's text at an end tag inside `<!--<script>`, so the link stays; why_new=Cycle 0046 /ship third review W1 (the reading follows svg and MathML content and a script's three states); seam=none, the served page is compared as text
test('a link inside svg’s style or script, inside MathML’s text after it, and after a script whose text holds <!--<script> … </script> is judged where a browser reads it', () => {
  // Arrange
  const page =
    '<svg><style><a href="javascript:a">a</a></style><script><a href="javascript:b">b</a></script></svg>' +
    '<math><mi><style><a href="javascript:c"></style></mi></math>' +
    '<script><!--<script></script><a href="javascript:d"></script>' +
    '<a href="javascript:e">e</a>'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert: inside MathML's mi a style holds text again; the script's text ends at its second end tag.
  assert.equal(
    served,
    '<svg><style><a data-codebook-unlinked="javascript:a">a</a></style><script><a data-codebook-unlinked="javascript:b">b</a></script></svg>' +
      '<math><mi><style><a href="javascript:c"></style></mi></math>' +
      '<script><!--<script></script><a href="javascript:d"></script>' +
      '<a data-codebook-unlinked="javascript:e">e</a>',
  )
})

// Value: protects=the learner against a link a browser reads in a tag the filter could misread; fails_when=the filter needs white space before an attribute after a quoted value, takes an end tag's quoted value for the end of the tag, or reads the end of a comment differently from a browser (`--!>`, `<!-->`); why_new=Cycle 0046 /ship third review W1 (the browser's tokenizer, not a pattern); seam=none, the served page is compared as text
test('a link right after a quoted value, after an end tag whose value holds >, and after the less usual ends of a comment is judged', () => {
  // Arrange
  const page =
    '<a title="t"href="javascript:a">a</a>' +
    '</p title=">"><a href="javascript:b">b</a>' +
    '<!-- x --!><a href="javascript:c">c</a>' +
    '<!--><a href="javascript:d">d</a>' +
    '<!--!> <a href="javascript:e">e</a> -->'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert: `<!--!>` does not end its comment, so the last link is text.
  assert.equal(
    served,
    '<a title="t"data-codebook-unlinked="javascript:a">a</a>' +
      '</p title=">"><a data-codebook-unlinked="javascript:b">b</a>' +
      '<!-- x --!><a data-codebook-unlinked="javascript:c">c</a>' +
      '<!--><a data-codebook-unlinked="javascript:d">d</a>' +
      '<!--!> <a href="javascript:e">e</a> -->',
  )
})

// Value: protects=the learner whose served page carries a refresh written with references, which moves the page to an editor address without a click (security probed `&#114efresh` to vscode://file/etc/hosts in real Chromium); fails_when=the filter reads a numeric reference only with its semicolon, or compares the keyword in one case, so the refresh survives, or it takes the effect from the shell's own meta elements; why_new=Cycle 0046 /ship third review W2; seam=none, the served page is compared as text
test('a refresh written with references with or without their semicolon, or in capitals, loses its effect, and the shell’s charset, viewport and Content-Security-Policy stay', () => {
  // Arrange
  const page =
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<meta http-equiv="Content-Security-Policy" content="script-src \'self\'">' +
    '<meta http-equiv="&#114efresh" content="0;url=vscode://file/etc/hosts">' +
    '<meta http-equiv="&#x52;efresh" content="0;url=a.html">' +
    '<meta http-equiv="re&#102;resh" content="0;url=b.html">' +
    '<meta http-equiv=REFRESH content="0;url=c.html">'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(
    served,
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
      '<meta http-equiv="Content-Security-Policy" content="script-src \'self\'">' +
      '<meta data-codebook-unlinked="&#114efresh" content="0;url=vscode://file/etc/hosts">' +
      '<meta data-codebook-unlinked="&#x52;efresh" content="0;url=a.html">' +
      '<meta data-codebook-unlinked="re&#102;resh" content="0;url=b.html">' +
      '<meta data-codebook-unlinked=REFRESH content="0;url=c.html">',
  )
})

// Value: protects=the learner whose served page carries a frame with a page of its own, whose links the filter never reads (probed: a clickable editor link from escaped markup in `srcdoc`); fails_when=the filter judges `srcdoc` as text, so the frame's page and its links stand; why_new=Cycle 0046 /ship third review W2; seam=none, the served page is compared as text
test('a frame’s srcdoc loses its effect, whatever it holds and in any case of its name', () => {
  // Arrange
  const page =
    '<iframe srcdoc="&lt;a href=&quot;vscode://file/etc/hosts&quot;&gt;x&lt;/a&gt;"></iframe>' +
    "<iframe SRCDOC='<p>plain</p>'></iframe>"

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(
    served,
    '<iframe data-codebook-unlinked="&lt;a href=&quot;vscode://file/etc/hosts&quot;&gt;x&lt;/a&gt;"></iframe>' +
      "<iframe data-codebook-unlinked='<p>plain</p>'></iframe>",
  )
})

// Value: protects=the learner whose served page animates an svg link's address to an editor address after the filter judged it (probed: `<set attributeName="href" to="vscode://…">` gives a clickable link); fails_when=the filter judges only the link's own href, so the animation sets the address; why_new=Cycle 0046 /ship third review W2; seam=none, the served page is compared as text
test('an svg animation of href or xlink:href loses its attributeName, written plainly or with references, and an animation of anything else stays', () => {
  // Arrange
  const page =
    '<svg><a href="#x"><set attributeName="href" to="vscode://file/etc/hosts"/><text>a</text></a>' +
    '<a><animate attributeName="xlink:href" values="vscode://file/a;vscode://file/b"/></a>' +
    '<a><animate attributeName="&#104;ref" by="x"/></a>' +
    '<rect><animate attributeName="opacity" to="0"/></rect></svg>'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(
    served,
    '<svg><a href="#x"><set data-codebook-unlinked="href" to="vscode://file/etc/hosts"/><text>a</text></a>' +
      '<a><animate data-codebook-unlinked="xlink:href" values="vscode://file/a;vscode://file/b"/></a>' +
      '<a><animate data-codebook-unlinked="&#104;ref" by="x"/></a>' +
      '<rect><animate attributeName="opacity" to="0"/></rect></svg>',
  )
})

// Value: protects=the learner whose served page holds an address that a browser reads as a network path or another scheme only once it reads the references in it; fails_when=the filter reads only the five names the publisher writes, so `/&sol;host/x`, `/&bsol;host/x` and `/&NewLine;/host/x` (a browser reads `//host/x`, which a page opened from disk on Windows fetches from another computer) keep their effect; why_new=Cycle 0046 /ship third review W2 and OCR review W18; seam=none, the served page is compared as text
test('an address that a browser reads as a network path or another scheme once it reads its references loses its effect, and a path with an escaped ampersand stays', () => {
  // Arrange
  const page =
    '<img src="/&sol;host/x.png" alt="a">' +
    '<img src="/&bsol;host/x.png" alt="b">' +
    '<a href="/&NewLine;/host/x">c</a>' +
    '<a href="&#x6A;avascript:run()">d</a>' +
    '<a href="pages/a&amp;b.html">e</a>'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(
    served,
    '<img data-codebook-unlinked="/&sol;host/x.png" alt="a">' +
      '<img data-codebook-unlinked="/&bsol;host/x.png" alt="b">' +
      '<a data-codebook-unlinked="/&NewLine;/host/x">c</a>' +
      '<a data-codebook-unlinked="&#x6A;avascript:run()">d</a>' +
      '<a href="pages/a&amp;b.html">e</a>',
  )
})

// Value: protects=a page published before the publisher held a quote's source to its schemes, which the reader serves beside pages published today; fails_when=the reader leaves `cite` out of its address attributes, so a quote, an inline quote or an edit serves a `javascript:`, editor or network-path source the publisher refuses today; why_new=Cycle 0046 second /ship MAINT2 (W4 added `cite` to the publisher's address attributes alone); seam=none, the served page is compared as text; no_claim=a browser follows `cite` without a script
test('a quote, an inline quote and an edit whose cite names another scheme or a network path lose that address, as the publisher refuses it, and a cite of the web stays', () => {
  // Arrange
  const page =
    '<blockquote cite="javascript:run()"><p>a</p></blockquote>' +
    '<q cite="vscode://file/etc/hosts">b</q>' +
    '<del cite="//host/x">c</del>' +
    '<ins cite="https://example.com/why">d</ins>'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(
    served,
    '<blockquote data-codebook-unlinked="javascript:run()"><p>a</p></blockquote>' +
      '<q data-codebook-unlinked="vscode://file/etc/hosts">b</q>' +
      '<del data-codebook-unlinked="//host/x">c</del>' +
      '<ins cite="https://example.com/why">d</ins>',
  )
})

// Value: protects=the parity of the reader's and the publisher's address rules, so a page reads alike published today and served; fails_when=one of the two copies of the address attributes gains or loses an attribute and the other does not, as `cite` drifted unseen; why_new=Cycle 0046 second /ship MAINT2 (no test held the two sets together); seam=none (the shipped publisher and the compiled reader); no_claim=attributes outside the listed address-valued ones of HTML and SVG
test('the reader takes the effect from an address of another scheme in exactly the attributes in which the shipped publisher refuses it', async () => {
  // Arrange: the publisher's refusal of a page's content, and every attribute HTML or SVG reads as an address.
  const { scriptingClauseOf } = (await import(
    pathToFileURL(
      join(
        __dirname,
        '..',
        '..',
        'skills',
        'codebook',
        'render-wiki-diagrams.mjs',
      ),
    ).href
  )) as { scriptingClauseOf: (html: string) => string | undefined }
  const addressValuedNames = [
    'action',
    'archive',
    'attributionsrc',
    'background',
    'cite',
    'classid',
    'codebase',
    'data',
    'dynsrc',
    'formaction',
    'href',
    'icon',
    'imagesrcset',
    'itemid',
    'itemtype',
    'longdesc',
    'lowsrc',
    'manifest',
    'ping',
    'poster',
    'profile',
    'src',
    'srcset',
    'usemap',
    'xlink:href',
  ]

  // Act: the attributes whose `javascript:` address each side judges as an address.
  const publisherRefuses = addressValuedNames.filter(
    (name) =>
      scriptingClauseOf(`<p ${name}="javascript:run()">x</p>`)?.startsWith(
        'must link only to',
      ) === true,
  )
  const readerUnlinks = addressValuedNames.filter((name) =>
    withServedAddresses(
      `<p ${name}="javascript:run()">x</p>`,
      'vscode',
    ).includes('data-codebook-unlinked'),
  )

  // Assert
  assert.deepEqual(readerUnlinks, publisherRefuses)
  assert.deepEqual(publisherRefuses, [
    'action',
    'cite',
    'formaction',
    'href',
    'src',
    'srcset',
    'xlink:href',
  ])
})

// Value: protects=the learner against a link that a comment's end lets out where an earlier attribute's quoted value seems to hold it; fails_when=the filter reads the comment's end differently from a browser, so the live `vscode://file` link after `-->` is served as written, or it renames the text after it; why_new=Cycle 0046 /ship third testing review TT23 (the order of renames across tag starts; the single reading's equivalent is where the comment ends); seam=none, the served page is compared as text
test('a link that a comment’s end lets out of what looks like a quoted value loses its link, and the text after it stays', () => {
  // Arrange: a browser ends the comment at `-->`, inside what looks like the title's value, so the second link is live and the rest is text.
  const page =
    '<!-- <a title="--><a href=\'vscode://file/etc/hosts\'>x</a>" href="javascript:y">'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(
    served,
    '<!-- <a title="--><a data-codebook-unlinked=\'vscode://file/etc/hosts\'>x</a>" href="javascript:y">',
  )
})

// Value: protects=the learner whose served page writes a refresh with spaces around its keyword, which a browser may still act on; fails_when=the filter compares the keyword without trimming it, so ` refresh ` keeps its effect; why_new=Cycle 0046 /ship third testing review TT24 (the trim had no test); seam=none, the served page is compared as text
test('a refresh written with spaces around its keyword loses its effect', () => {
  // Arrange
  const page =
    '<meta http-equiv=" refresh " content="0;url=vscode://file/etc/hosts">'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(
    served,
    '<meta data-codebook-unlinked=" refresh " content="0;url=vscode://file/etc/hosts">',
  )
})

// Value: protects=the reader's private path token, which is in the address of every page it serves: a page a cloned repository crafted could send that address as the Referer to another site by a `referrerpolicy` of `unsafe-url` on a link, which overrides the reader's `Referrer-Policy: no-referrer` header for that link; fails_when=the filter keeps a `referrerpolicy` attribute on a link, an area, an image, a frame, a link element or a script, in any case; why_new=Cycle 0048 task 6 (S11-N3); seam=none, the served page is compared as text; no_claim=that a browser sends no Referer (a real browser was not run)
test('a referrerpolicy attribute loses its effect on every element, in any case', () => {
  // Arrange
  const page =
    '<a href="https://other.example" referrerpolicy="unsafe-url">a</a>' +
    '<area href="https://other.example" REFERRERPOLICY=unsafe-url>' +
    '<img src="x.png" referrerpolicy=unsafe-url>' +
    '<iframe referrerpolicy="origin"></iframe>'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(
    served,
    '<a href="https://other.example" data-codebook-unlinked="unsafe-url">a</a>' +
      '<area href="https://other.example" data-codebook-unlinked=unsafe-url>' +
      '<img src="x.png" data-codebook-unlinked=unsafe-url>' +
      '<iframe data-codebook-unlinked="origin"></iframe>',
  )
})

// Value: protects=the reader's private path token, which is in the address of every page it serves: a page a cloned repository crafted could set the whole page's referrer policy to `unsafe-url` by `<meta name="referrer">`, which overrides the reader's `Referrer-Policy: no-referrer` header for every link and request of the page; fails_when=the filter keeps a meta element's `name="referrer"` in any case, with spaces or written with references, or takes the effect from the shell's viewport and Content-Security-Policy metas or from a form field named `referrer`; why_new=Cycle 0048 task 6 (S11-N3); seam=none, the served page is compared as text; no_claim=that a browser sends no Referer (a real browser was not run)
test('a meta element that sets the referrer policy loses its effect, in any case, while the shell’s other metas and a field named referrer stay', () => {
  // Arrange
  const page =
    '<meta name="viewport" content="width=device-width">' +
    '<meta http-equiv="Content-Security-Policy" content="script-src \'self\'">' +
    '<meta name="referrer" content="unsafe-url">' +
    '<meta NAME=Referrer content="origin">' +
    '<meta name=" referrer " content="unsafe-url">' +
    '<meta name="refer&#114;er" content="unsafe-url">' +
    '<input name="referrer">'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(
    served,
    '<meta name="viewport" content="width=device-width">' +
      '<meta http-equiv="Content-Security-Policy" content="script-src \'self\'">' +
      '<meta data-codebook-unlinked="referrer" content="unsafe-url">' +
      '<meta data-codebook-unlinked=Referrer content="origin">' +
      '<meta data-codebook-unlinked=" referrer " content="unsafe-url">' +
      '<meta data-codebook-unlinked="refer&#114;er" content="unsafe-url">' +
      '<input name="referrer">',
  )
})

// Value: protects=the learner against a link whose attribute follows a slash right after the tag's name, which a browser reads as a separator; fails_when=the filter reads `/href` as one name, or stops at the slash, so `<a/href="vscode://file/…">` is served as a live link; why_new=Cycle 0046 /ship third testing review TT25; seam=none, the served page is compared as text
test('an attribute after a slash right after the tag’s name is judged', () => {
  // Arrange
  const page = '<a/href="vscode://file/etc/hosts">hosts</a>'

  // Act
  const served = withServedAddresses(page, 'vscode')

  // Assert
  assert.equal(
    served,
    '<a/data-codebook-unlinked="vscode://file/etc/hosts">hosts</a>',
  )
})

// Value: protects=the learner against a link whose href follows an attribute name that starts with `=`, which a browser reads as the name's first character; fails_when=the reader scans a name from its first character, so `=` ends an empty name, `href=…` is read as its value and the live `vscode://file` link is served, or text in a value is renamed; why_new=the /ship coverage audit: no test writes `=` first in a name; seam=none; no_claim=native editor or visual acceptance (Chrome 151's DOMParser fixed the expected pages)
test('an href after an attribute name that starts with = is judged, and an href inside the value of a name = is served as written', () => {
  // Arrange: a browser reads `=` as a name of its own before ` href`, and `==` as the name `=` whose value is `href="…"`.
  const pages = [
    '<a = href="vscode://file/etc/hosts">hosts</a>',
    '<a == href="vscode://file/etc/hosts">hosts</a>',
  ]

  // Act
  const served = pages.map((page) => withServedAddresses(page, 'vscode'))

  // Assert
  assert.deepEqual(served, [
    '<a = data-codebook-unlinked="vscode://file/etc/hosts">hosts</a>',
    '<a == href="vscode://file/etc/hosts">hosts</a>',
  ])
})

// Value: protects=the served page's text and the reader's answer to a page whose tag holds what looks like another tag's start, or a number past the last code point; fails_when=the filter reads a tag again from a `<` inside it and renames one name twice, which garbles the page, or it reads `&#1114112;` as a character and throws, so the reader answers the page with a 500; why_new=Cycle 0046 /ship third testing review TT26; seam=none, the served page is compared as text
test('a name inside a tag that looks like another tag’s start is renamed once, and a reference past the last code point is read as the replacement character', () => {
  // Arrange
  const pages = [
    '<a <b href=javascript:x>t</a>',
    '<a href="&#1114112;x">u</a><a href="&#x110000;y">v</a>',
  ]

  // Act: each page as served, or the error the filter threw.
  const served = pages.map((page) => {
    try {
      return withServedAddresses(page, 'vscode')
    } catch (error) {
      return String(error)
    }
  })

  // Assert: a relative address that starts with the replacement character stays a link.
  assert.deepEqual(served, [
    '<a <b data-codebook-unlinked=javascript:x>t</a>',
    '<a href="&#1114112;x">u</a><a href="&#x110000;y">v</a>',
  ])
})
