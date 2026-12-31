import { relative } from 'node:path'

/**
 * A reporter of Node's test runner that writes what came of each test file, one JSON line per event.
 *
 * Why: the readable report leaves out what no test of a file says: an exception after its tests, a file that ended before its tests did, one that never ran. The runner's events name the file for each.
 * Started by the test runner beside its own `spec` reporter for each run of `gate.mjs`; {@link readTestFileResults} reads the lines.
 * @param source - The runner's events.
 * @returns Lines about each file, in any order, the file named from the runner's folder: `endedWell`, how its process ended; `succeeded` with `counts`, which a file sends only after its last test; and `leftOut` for each test or suite that was skipped or is a `todo`.
 * @example
 * // node --test --test-reporter=./testFileReporter.mjs --test-reporter-destination=events.jsonl dist/tests/amount.test.js
 * // => {"file":"dist/tests/amount.test.js","endedWell":true}
 * // => {"file":"dist/tests/amount.test.js","succeeded":true,"counts":{"tests":3,"passed":2,"skipped":1,…}}
 * // => {"file":"dist/tests/amount.test.js","leftOut":"skipped 9:1 rounds"}
 */
export default async function* testFileReporter(source) {
  for await (const { type, data } of source) {
    // The runner's own test of a file, which stands for its process, has no `entryFile`; everything from inside the file has one.
    if (
      type === 'test:complete' &&
      data.nesting === 0 &&
      data.entryFile === undefined
    )
      yield lineOf(data.file, { endedWell: data.details.passed })
    if (type === 'test:summary' && data.entryFile !== undefined)
      yield lineOf(data.entryFile, {
        succeeded: data.success,
        counts: data.counts,
      })
    // Such a test may have failed without failing its file, so a second look asks which ones they are.
    if (type === 'test:pass' || type === 'test:fail') {
      const { entryFile, line, column, name, skip, todo } = data
      if (skip !== undefined || todo !== undefined)
        yield lineOf(entryFile, {
          leftOut: `${skip === undefined ? 'todo' : 'skipped'} ${line}:${column} ${name}`,
        })
    }
  }
}

/** Writes one line about a file. @example lineOf('/work/extension/dist/tests/amount.test.js', { endedWell: true }) // => '{"file":"dist/tests/amount.test.js","endedWell":true}\n' */
function lineOf(file, facts) {
  return `${JSON.stringify({ file: relative(process.cwd(), file), ...facts })}\n`
}
