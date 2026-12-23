import { VITEST_WORKER_CALL_DEADLINE_MS } from '../constants'

/** The most 60-second timers one call of {@link VITEST_WORKER_CALL_RELEASE_EXPRESSION}'s function looks at, so a test that sets very many of its own never holds the pause. */
const TIMERS_READ_LIMIT = 10_000

/**
 * Whether a Vitest gives each call of its test worker to its main process 60 seconds, so that a debugger pause can fail the run: Vitest 3 does, and Vitest 4 and later wait without a limit (`timeout: -1`).
 * Called by {@link prepareNodeTestLaunch} when it seals a launch.
 * @param major - The major version of the Vitest that runs the test.
 * @returns Whether the run must end those limits at each pause ({@link VITEST_WORKER_CALL_RELEASE_EXPRESSION}).
 * @example hasVitestWorkerCallDeadlines(3) // => true
 */
export const hasVitestWorkerCallDeadlines = (major: number): boolean =>
  major < 4

/**
 * V8 expression evaluated once over CDP in a Vitest 3 worker, before the test file runs. It gives a function that ends the time limit of the calls the worker waits on and returns their number, or `undefined` when Node's timers cannot be read; the run calls it at each pause.
 *
 * Why it exists: Vitest 3 fails a call from its worker to its main process (`onTaskUpdate`, `fetch`) after 60 seconds. A pause stops the worker, not that clock, so a learner who read for a minute got `[vitest-worker]: Timeout calling "onTaskUpdate"` and exit code 1 although the test passed (Cycle 0191 native check, `drizzle-orm` on Vitest 3.1.4). The answer is still read when the test runs on, as in Vitest 4, which sets no limit.
 * How it finds them: Node keeps timers of one duration in one linked list, so a timer of the same length, set and cleared here, leads to the others. A timer counts only when the text of its callback is that of Vitest 3's call library (`birpc`, the same three phrases in 3.0.0 to 3.2.7) and it does not repeat; every other timer of the test stays.
 * Why it is prepared before the test file runs: it keeps the realm's own functions then, so a test that replaces or watches them (`vi.useFakeTimers`, `vi.spyOn`) neither changes the read nor sees a call of Codebook's.
 * Used by {@link OwnedNodeTestRun.prepareWorkerCallRelease}.
 */
export const VITEST_WORKER_CALL_RELEASE_EXPRESSION = `(() => {
  const { setTimeout, clearTimeout } = globalThis;
  const { apply } = Reflect;
  const { toString } = Function.prototype;
  const { includes } = String.prototype;
  const phrases = ['options.onTimeoutError', '[birpc] timeout on calling', 'rpcPromiseMap.delete(id)'];
  const isWaitingCall = (timer) => {
    const callback = timer._onTimeout;
    // The list's own head has no callback, and Vitest's limit never repeats.
    if (typeof callback !== 'function' || timer._repeat !== null) return false;
    const text = apply(toString, callback, []);
    for (let index = 0; index < 3; index += 1)
      if (!apply(includes, text, [phrases[index]])) return false;
    return true;
  };
  return () => {
    const probe = setTimeout(() => {}, ${VITEST_WORKER_CALL_DEADLINE_MS});
    let timer = probe._idleNext;
    if (!timer) return undefined;
    let released = 0;
    for (let seen = 0; timer && timer !== probe && seen < ${TIMERS_READ_LIMIT}; seen += 1) {
      const next = timer._idleNext;
      if (isWaitingCall(timer)) {
        clearTimeout(timer);
        released += 1;
      }
      timer = next;
    }
    clearTimeout(probe);
    return released;
  };
})()`
