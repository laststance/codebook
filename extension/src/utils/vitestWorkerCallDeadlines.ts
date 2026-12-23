import { VITEST_WORKER_CALL_DEADLINE_MS } from '../constants'

/** The most 60-second timers one read of {@link VITEST_WORKER_CALL_RELEASE_EXPRESSION} looks at, so a test that sets very many of its own never holds the pause. */
const TIMERS_READ_LIMIT = 10_000

/**
 * Whether a Vitest gives each call of its test worker to its main process 60 seconds, so that a debugger pause can fail the run: Vitest 3 does, and Vitest 4 and later wait without a limit (`timeout: -1`).
 * Called by {@link prepareNodeTestLaunch} when it seals a launch.
 * @param major - The major version of the Vitest that runs the test.
 * @returns Whether {@link VITEST_WORKER_CALL_RELEASE_EXPRESSION} is needed at each pause.
 * @example hasVitestWorkerCallDeadlines(3) // => true
 */
export const hasVitestWorkerCallDeadlines = (major: number): boolean =>
  major < 4

/**
 * V8 expression evaluated over CDP at each pause of a Vitest 3 test: ends the time limit of the calls the test worker is waiting on, and gives their number.
 *
 * Why it exists: Vitest 3 fails a call from its worker to its main process (`onTaskUpdate`, `fetch`) after 60 seconds. A pause stops the worker, not that clock, so a learner who read for a minute got `[vitest-worker]: Timeout calling "onTaskUpdate"` and exit code 1 although the test passed (Cycle 0191 native check, `drizzle-orm` on Vitest 3.1.4). The answer is still read when the test runs on, as in Vitest 4, which sets no limit.
 * How it finds them: Node keeps timers of one duration in one linked list, so a timer of the same length, set and cleared here, leads to the others. Only a timer whose callback is that of Vitest's call library is ended (its text names `onTimeoutError`); the test's own 60-second timers stay. Vitest keeps the real timer functions for itself, which serve while the test uses fake ones.
 * Used by {@link OwnedNodeTestRun.releaseWorkerCallDeadlines}.
 */
export const VITEST_WORKER_CALL_RELEASE_EXPRESSION = `(() => {
  let timers = globalThis;
  const symbols = Object.getOwnPropertySymbols(globalThis);
  for (let index = 0; index < symbols.length; index += 1)
    if (symbols[index].description === 'vitest:SAFE_TIMERS') timers = globalThis[symbols[index]];
  const probe = timers.setTimeout(() => {}, ${VITEST_WORKER_CALL_DEADLINE_MS});
  let released = 0;
  try {
    let timer = probe._idleNext;
    for (let seen = 0; timer && timer !== probe && seen < ${TIMERS_READ_LIMIT}; seen += 1) {
      const next = timer._idleNext;
      const callback = timer._onTimeout;
      // The list's own head has no callback.
      if (typeof callback === 'function' && Function.prototype.toString.call(callback).includes('onTimeoutError')) {
        timers.clearTimeout(timer);
        released += 1;
      }
      timer = next;
    }
  } finally {
    timers.clearTimeout(probe);
  }
  return released;
})()`
