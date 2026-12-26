/**
 * Runs each test file without a recorded time once and keeps the ones that end in time.
 *
 * Why: a new test may take longer than the whole run has for one change. A pull request with many new tests must still leave its time to the changes, so no first run gets more than what is left, and none starts without any.
 * Called by `scripts/run-mutation.mjs` between the choice of the tests and the run. A file with a failing test stays: Fallow leaves that test out by itself.
 * @param options.tests - The chosen test files.
 * @param options.recordedMs - Answers the recorded duration of a test file, or `undefined` for one without a record.
 * @param options.processes - How many first runs go on at once.
 * @param options.limitMs - The longest first run that keeps a test.
 * @param options.msLeft - Answers the time left for first runs.
 * @param options.runTrial - Runs a test file within a limit and answers `{ timedOut }`.
 * @returns `{ kept, slow, untried }`: the test files that may run, in their order; those that passed the limit; and those the time did not reach, or not for the whole limit.
 * @example
 * await dropSlowTests({ tests: ['src/tests/new.test.ts'], recordedMs: () => undefined, processes: 4, limitMs: 2_000, msLeft: () => 300_000, runTrial: async () => ({ timedOut: false }) })
 * // => { kept: ['src/tests/new.test.ts'], slow: [], untried: [] }
 */
export async function dropSlowTests({
  tests,
  recordedMs,
  processes,
  limitMs,
  msLeft,
  runTrial,
}) {
  const slow = []
  const untried = []
  const queue = tests.filter((test) => recordedMs(test) === undefined)
  await Promise.all(
    Array.from({ length: processes }, async () => {
      for (let test = queue.shift(); test !== undefined; test = queue.shift()) {
        const ownLimitMs = Math.min(limitMs, msLeft())
        // Without time, or cut off before the whole limit, nobody knows how long the test takes.
        if (ownLimitMs <= 0) untried.push(test)
        else if ((await runTrial(test, ownLimitMs)).timedOut)
          (ownLimitMs < limitMs ? untried : slow).push(test)
      }
    }),
  )
  const dropped = new Set([...slow, ...untried])
  return { kept: tests.filter((test) => !dropped.has(test)), slow, untried }
}
