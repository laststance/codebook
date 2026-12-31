import { basename } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

/** How many failed files of one check get a second look: more than these fail for a reason of their own, not for the load. */
const MAX_FILES_ALONE = 10

/**
 * Runs each test file that failed beside all the others once more, alone, and says whether its check passes by that.
 *
 * Why: a test with a limit of time fails when the machine is busy, and passes a moment later; the owner's rule is that such a test counts as passed. A file the branch wrote or changed gets no such credit: its own limit may be the fault. Nor does a file that left out other tests alone than beside the others: one of them may be the one that failed.
 * Called by `gate.mjs` for the suite and for the script tests when tests of theirs failed, after every other check has ended.
 * @param input.failed - The failed files, as {@link readTestFileResults} answers them.
 * @param input.sourceOf - The source of a test file, from the repository's root.
 * @param input.changedFiles - The paths the branch changed against `origin/main`, from the repository's root; `undefined` when there is no merge base.
 * @param input.runAlone - Runs one test file and answers `{ code, files }`: the runner's exit code and the file's one result.
 * @returns `{ passed, notes }`: `passed` when every file passed alone and none was changed; `notes` says what came of each file, `passed alone: <file>` for one that counts.
 * @example
 * await runFailedFilesAlone({ failed: [{ file: 'dist/tests/amount.test.js', counts: { passed: 2, failed: 1, … }, leftOut: [] }], sourceOf, changedFiles: [], runAlone })
 * // => { passed: true, notes: ['passed alone: amount.test.ts'] }
 */
export async function runFailedFilesAlone({
  failed,
  sourceOf,
  changedFiles,
  runAlone,
}) {
  const noSecondLook = (reason) => ({
    passed: false,
    notes: [`no second look: ${reason}.`],
  })
  if (failed.length > MAX_FILES_ALONE)
    return noSecondLook(
      `${failed.length} files failed, more than ${MAX_FILES_ALONE}`,
    )
  if (changedFiles === undefined)
    return noSecondLook('this branch has no merge base with origin/main')
  let passed = true
  const notes = []
  // One after another: beside each other they would load the machine again.
  for (const before of failed) {
    const { code, files } = await runAlone(before.file)
    const source = sourceOf(before.file)
    const objection =
      describeFailureAlone(before, code, files[0]) ??
      (changedFiles.includes(source)
        ? 'changed by this branch, so it has to pass beside the others'
        : undefined)
    notes.push(`${objection ?? 'passed alone'}: ${basename(source)}`)
    passed &&= objection === undefined
  }
  return { passed, notes }
}

/** Says why the run alone does not make up for the failure beside the others, or answers `undefined`: every test that passed or failed there has to pass now, and the same ones have to be left out. @example describeFailureAlone({ counts: { passed: 1, failed: 1 }, leftOut: [] }, 0, { hasPassed: true, counts: { passed: 1 }, leftOut: [] }) // => 'passed 1 tests alone, but ran 2 beside the others' */
function describeFailureAlone(before, code, alone) {
  if (alone.unsettled !== undefined) return `${alone.unsettled}, alone`
  if (code !== 0 || !alone.hasPassed) return 'failed alone too'
  const ranBefore = before.counts.passed + before.counts.failed
  if (alone.counts.passed !== ranBefore)
    return `passed ${alone.counts.passed} tests alone, but ran ${ranBefore} beside the others`
  // Their numbers can be the same while the test that failed is now the skipped one.
  if (!isDeepStrictEqual(alone.leftOut, before.leftOut))
    return 'skipped other tests alone than beside the others'
  return undefined
}
