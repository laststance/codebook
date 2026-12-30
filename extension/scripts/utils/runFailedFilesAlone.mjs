import { basename } from 'node:path'

import { readRunSummary } from './readRunSummary.mjs'

/** How many failed files of one check get a second look: more than these fail for a reason of their own, not for the load. */
const MAX_FILES_ALONE = 10
/** The heading of the list the test runner's spec reporter ends a failed run with. */
const FAILED_TESTS_HEADING = '\n✖ failing tests:\n'
/** One entry of that list: where the test stands, then its mark. An error's own text is indented, so only the runner writes such a line at column 0. `⚠` marks a `todo` test, which fails no run. */
const FAILED_TEST = /^test at (.+):\d+:\d+\n([✖⚠]) /gm

/**
 * Reads which test files failed from the output of one run of the test runner.
 * Called by {@link runFailedFilesAlone} for each run.
 * @param log - The whole output of one `node --test` call with the spec reporter.
 * @returns `{ files }`, the failed files as the runner names them, each once and in its order; or `{ unclear }`, a sentence that says why the output does not tell all of them.
 * @example
 * readFailedFiles('…ℹ fail 1\n\n✖ failing tests:\n\ntest at dist/tests/amount.test.js:4:1\n✖ adds (2ms)\n') // => { files: ['dist/tests/amount.test.js'] }
 * readFailedFiles('ℹ tests 3') // => { unclear: 'its log holds no summary of a test run' }
 */
function readFailedFiles(log) {
  const summary = readRunSummary(log)
  if (summary === undefined)
    return { unclear: 'its log holds no summary of a test run' }
  if ((summary.cancelled ?? 0) > 0)
    return { unclear: `the run cancelled ${summary.cancelled} of its tests` }
  const heading = log.lastIndexOf(FAILED_TESTS_HEADING)
  if (heading === -1)
    return { unclear: 'its log holds no list of the failed tests' }
  const failed = [...log.slice(heading).matchAll(FAILED_TEST)].filter(
    ([, , mark]) => mark === '✖',
  )
  // A test whose own subtests failed is counted, but not listed: such a list is short too, and names no file for sure.
  if (failed.length === 0 || failed.length < summary.fail)
    return {
      unclear: `the runner counts ${summary.fail} failed tests and lists ${failed.length}`,
    }
  return { files: [...new Set(failed.map(([, file]) => file))] }
}

/**
 * Runs each test file that failed beside all the others once more, alone, and says whether its check passes by that.
 *
 * Why: a test with a limit of time fails when the machine is busy, and passes a moment later; the owner's rule is that such a test counts as passed. A file the branch wrote or changed gets no such credit: its own limit may be the fault. Whatever is unclear fails, as the first run did.
 * Called by `gate.mjs` for the suite and for the script tests when tests of theirs failed, after every other check has ended.
 * @param input.logs - The output of each failed run of the test runner; every one has to name its failed files.
 * @param input.sourceOf - The source of a test file as the runner names it, from the repository's root; `undefined` for a file that is no test of the check.
 * @param input.changedFiles - The paths the branch changed against `origin/main`, from the repository's root; `undefined` when there is no merge base.
 * @param input.isSource - Says whether a path from the repository's root is a file.
 * @param input.runAlone - Runs one test file, named as the runner named it, and answers its exit code.
 * @returns `{ passed, lines }`: `passed` when every failed file passed alone and none was changed; `lines` says what came of each file, `passed alone: <file>` for one that counts.
 * @example
 * await runFailedFilesAlone({ logs: [log], sourceOf, changedFiles: [], isSource: () => true, runAlone: async () => 0 })
 * // => { passed: true, lines: ['passed alone: amount.test.ts'] }
 */
export async function runFailedFilesAlone({
  logs,
  sourceOf,
  changedFiles,
  isSource,
  runAlone,
}) {
  const noSecondLook = (reason) => ({
    passed: false,
    lines: [`no second look: ${reason}.`],
  })
  const runs = logs.map(readFailedFiles)
  const unclearRun = runs.find(({ unclear }) => unclear !== undefined)
  if (unclearRun !== undefined) return noSecondLook(unclearRun.unclear)
  const files = runs.flatMap((run) => run.files)
  if (files.length > MAX_FILES_ALONE)
    return noSecondLook(
      `${files.length} files failed, more than ${MAX_FILES_ALONE}`,
    )
  const foreign = files.find((file) => {
    const source = sourceOf(file)
    return source === undefined || !isSource(source)
  })
  if (foreign !== undefined)
    return noSecondLook(`${foreign} is no test file of this check`)
  if (changedFiles === undefined)
    return noSecondLook('this branch has no merge base with origin/main')
  let passed = true
  const lines = []
  // One after another: beside each other they would load the machine again.
  for (const file of files) {
    const code = await runAlone(file)
    const source = sourceOf(file)
    const isChanged = changedFiles.includes(source)
    if (code !== 0) lines.push(`failed alone too: ${basename(source)}`)
    else if (isChanged)
      lines.push(
        `changed by this branch, so it has to pass beside the others: ${basename(source)}`,
      )
    else lines.push(`passed alone: ${basename(source)}`)
    passed &&= code === 0 && !isChanged
  }
  // Runs that name no file at all prove nothing.
  return { passed: passed && files.length > 0, lines }
}
