/**
 * Says for each test file that a run was given what came of it, from the lines of {@link testFileReporter}.
 *
 * Why: a run passes only by what each file says of itself. The exit code and the readable report pass over a file that never ran, or whose process ended with 0 before its tests did.
 * Called by `gate.mjs` after each run of the test runner.
 * @param events - The text the reporter wrote; a last line that was cut off counts for nothing.
 * @param files - The files the run was given, as the runner names them.
 * @returns For each file, in this order, `{ file, hasPassed, unsettled, counts }`: `unsettled` says why nobody knows whether all its tests ran, and is `undefined` when they did; `counts` are the runner's for the file, missing when it sent none.
 * @example
 * readTestFileResults('{"file":"a.test.js","endedWell":true}\n{"file":"a.test.js","succeeded":true,"counts":{"tests":1,…}}\n', ['a.test.js', 'b.test.js'])
 * // => [{ file: 'a.test.js', hasPassed: true, unsettled: undefined, counts: { tests: 1, … } }, { file: 'b.test.js', hasPassed: false, unsettled: 'did not run', counts: undefined }]
 */
export function readTestFileResults(events, files) {
  const known = new Map()
  for (const line of events.split('\n').slice(0, -1)) {
    const { file, ...facts } = JSON.parse(line)
    known.set(file, { ...known.get(file), ...facts })
  }
  return files.map((file) => {
    const facts = known.get(file)
    const unsettled = describeUnsettled(facts)
    return {
      file,
      hasPassed: unsettled === undefined && facts.endedWell && facts.succeeded,
      unsettled,
      counts: facts?.counts,
    }
  })
}

/** Says why the facts of a file do not tell what came of all its tests, or answers `undefined`. @example describeUnsettled({ endedWell: true }) // => 'ended before its tests did' */
function describeUnsettled(facts) {
  if (facts === undefined) return 'did not run'
  // A file sends its counts after its last test; without them, or without its end, some of its tests may be missing.
  if (facts.endedWell === undefined || facts.counts === undefined)
    return 'ended before its tests did'
  if (facts.counts.tests === 0) return 'ran no test'
  if (facts.counts.cancelled > 0)
    return `cancelled ${facts.counts.cancelled} of its tests`
  return undefined
}
