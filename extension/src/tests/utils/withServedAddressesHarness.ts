import { join } from 'node:path'
import {
  MessageChannel,
  type MessagePort,
  receiveMessageOnPort,
  Worker,
} from 'node:worker_threads'

import type { measureServingTurns } from './shortestTimesInTurns'

/** How many times as long as {@link ORDINARY_PAGE} the reader may take for one crafted page of the timing tests. Measured again on 2026-10-19, after Cycle 0047 row 2 made the filter read every page with a select twice (by the select rules of 2025 and by those before), on a WSL2 host (16 CPUs, Node 24.21), this test file run alone, three times plain and twice under c8: the slowest crafted page of each test took 1.37 to 1.54 times the ordinary page's time for the pages built to make every < slow (svgStyles; 0.93 to 0.95 under c8), 1.73 to 1.95 for deep nesting with unmatched ends (inputsAfterAClosedSelectAndDeepNesting, which holds a select; 1.47 to 1.58 under c8), 1.60 to 1.78 for select pairs after deep nesting (1.70 to 1.74 under c8) and 2.06 to 2.13 for the pages of the rebinding (numberedIds; 1.99 to 2.08 under c8), while a reading that rescans a deep stack took many times as long. A fixed bound in milliseconds measured only the speed of the host: the full HTML parser of row 1058 took 111 to 135 ms for the ordinary page alone there, and 439 to 482 ms under coverage. */
export const CRAFTED_PAGE_BOUND_RATIO = 4
/** How many times as long as {@link ORDINARY_PAGE} the reader may take, both served with the reader's tag, for a page with a select and a noscript whose svg Chrome's reading closes before the tag's place: the filter then reads the page under the three other readings up to the place as well ({@link withServedAddresses}). By the filter's count, the ordinary page takes two readings by Chrome's rules (the tag goes at its end, and the page is read again with it), such a page with a body end seven (Chrome's, the three up to the place, the round of the three others) and one without a body end eight (Chrome's once more, with the tag in it), so four times the ordinary page's time at most; the bound gives that half as much again. On the development host (16 CPUs, Node 24.21), in five runs of the rows alone (three plain, two under c8) and three runs of this test file, the rows took 3.14 to 3.75 times the ordinary page with a body end and 3.46 to 4.25 without one, while time that grows faster than the page took many times as long in the earlier rows. */
export const CLOSED_SVG_PAGE_BOUND_RATIO = 6
/** How long the timing test waits for worker startup and each ordinary-page calibration before marking the remaining work unfinished, in milliseconds; a two-core CI runner under coverage takes several times as long as the development host. */
export const FILTER_DEADLINE_MS = 30_000
/** How much worker CPU time one measured call may spend relative to its same-turn ordinary page. This exceeds the largest wall-time acceptance ratio ({@link CLOSED_SVG_PAGE_BOUND_RATIO}). The independent wall watchdog uses the larger of this budget and {@link FILTER_DEADLINE_MS}, so a descheduled or blocked worker cannot keep a test open indefinitely. */
const PAGE_DEADLINE_RATIO = 10
/** An ordinary Wiki page of more than 1 MB, sections of a heading, text, a link and code; each crafted page of the timing tests is compared with it. */
export const ORDINARY_PAGE =
  '<section><h2 id="s">Title</h2><p>Some text with <a href="https://example.com/x">a link</a> and <code>code</code>.</p></section>'.repeat(
    9_000,
  )
/** A small page the worker serves first, so that compiling the reader is not counted in the time of the ordinary page. */
export const WARM_UP_PAGE = '<p><a href="x">warm</a></p>'.repeat(2_000)
/** The reader's script tag as {@link servedWikiPageHtml} hands it to the filter for a page served without a publication. */
export const READER_SCRIPT_TAG = '<script src="/w/t/codebook-qa.js"></script>'

/** Shortest elapsed times and the paired measurements retained by the serving worker for diagnosis. */
type ServedInTurns = ReturnType<typeof measureServingTurns>

/**
 * Marks unfinished or over-budget page measurements for the timing tests' failure lists.
 * @param ratio - The page family's existing acceptance limit relative to an ordinary page.
 * @example
 * exceedsServingBound({page: 70, ordinary: 10}, 6) // true
 */
export function exceedsServingBound(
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
export function servingDeadline(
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
export async function servingTimes(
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
        module: join(__dirname, '..', '..', 'utils', `${moduleName}.js`),
        exportName,
        timing: join(__dirname, 'shortestTimesInTurns.js'),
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
