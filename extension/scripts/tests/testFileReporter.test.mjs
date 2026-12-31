import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { plainOutputEnvironment } from '../utils/plainOutputEnvironment.mjs'
import { readRunSummary } from '../utils/readRunSummary.mjs'
import { readTestFileResults } from '../utils/readTestFileResults.mjs'

/** The reporter as `gate.mjs` hands it to the runner. */
const REPORTER = new URL('../utils/testFileReporter.mjs', import.meta.url).href

/**
 * Runs made-up test files with the readable report and the reporter beside each other, as the gate does.
 * @param context - The test context; the files are removed after the test.
 * @param files - Each file's source by its name; `test` and `describe` are there already.
 * @returns `{ status, report, results }`: the runner's exit code, its readable report and {@link readTestFileResults}'s answer for the files.
 * @example const { results } = await runFiles(context, { 'amount.test.mjs': `test('adds', () => {})` })
 */
async function runFiles(context, files) {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-reporter-'))
  context.after(() => rm(folder, { recursive: true, force: true }))
  for (const [name, source] of Object.entries(files))
    await writeFile(
      join(folder, name),
      `import { describe, test } from 'node:test'\n${source}\n`,
    )
  const names = Object.keys(files)
  // The context of the runner that runs this test would keep the one started here from running anything.
  const { NODE_TEST_CONTEXT, ...environment } = plainOutputEnvironment(
    process.env,
  )
  const { status, stdout } = spawnSync(
    process.execPath,
    [
      '--test',
      '--test-timeout=60000',
      '--test-reporter=spec',
      '--test-reporter-destination=stdout',
      `--test-reporter=${REPORTER}`,
      '--test-reporter-destination=events.jsonl',
      ...names,
    ],
    { cwd: folder, encoding: 'utf8', env: environment },
  )
  const events = await readFile(join(folder, 'events.jsonl'), 'utf8')
  return {
    status,
    report: stdout,
    results: readTestFileResults(events, names),
  }
}

// Value: protects=the counts of a file that ran all its tests: they are the runner's own, with subtests, a skipped test and a failing `todo` test, which fails no run; fails_when=a suite counts as a test, a `todo` test fails its file, or the counts differ from the readable report; no_claim=files that run beside many others
test('a file that ran all its tests passes with the counts of the readable report', async (context) => {
  // Act
  const { status, report, results } = await runFiles(context, {
    'amount.test.mjs': `
test('adds', async (own) => { await own.test('small numbers', () => {}) })
describe('amounts', () => { test('subtracts', () => {}) })
test('rounds', { skip: true }, () => {})
test('will divide', { todo: true }, () => { throw new Error('not yet') })`,
  })

  // Assert
  assert.equal(status, 0, report)
  assert.deepEqual(results, [
    {
      file: 'amount.test.mjs',
      hasPassed: true,
      unsettled: undefined,
      counts: {
        tests: 5,
        failed: 0,
        passed: 3,
        cancelled: 0,
        skipped: 1,
        todo: 1,
        topLevel: 4,
        suites: 1,
      },
      leftOut: ['skipped 5:1 rounds', 'todo 6:1 will divide'],
    },
  ])
  const { tests, pass, skipped, todo } = readRunSummary(report)
  assert.deepEqual(
    { tests, pass, skipped, todo },
    { tests: 5, pass: 3, skipped: 1, todo: 1 },
  )
})

// Value: protects=a file whose only suite is skipped, as on a system it does not stand on: Node counts no test of it, yet it is as settled as a file with a skipped test; fails_when=it counts as a file that ran no test, so the gate fails on it every time; no_claim=a file without any test, which stays a failure (the test below)
test('a file whose suite is skipped as a whole passes', async (context) => {
  // Act
  const { status, results } = await runFiles(context, {
    'windows.test.mjs': `describe.skip('on Windows', () => { test('locks', () => {}) })`,
  })

  // Assert
  assert.equal(status, 0)
  assert.equal(results[0].unsettled, undefined)
  assert.equal(results[0].hasPassed, true)
  assert.deepEqual(results[0].leftOut, ['skipped 2:10 on Windows'])
})

// Value: protects=every file that did not show all its tests passing, each by its own name in one run: failed tests, an exception after the last test (which the readable report hangs on no file), a process that ends with 0 before its tests, a file without tests, a time that ran out, and a name the runner reads as a pattern; fails_when=one of them counts as passed, or is told as a plain failure although some of its tests never ran; no_claim=other ways a process can end
test('a file that failed, and one whose tests did not all run, are told apart by their names', async (context) => {
  // Act
  const { status, results } = await runFiles(context, {
    'cut.test.mjs': `
test('first', () => process.exit(0))
test('second', () => { throw new Error('never reached') })`,
    'empty.test.mjs': '',
    'failed.test.mjs': `test('adds', () => { throw new Error('no answer') })`,
    'late.test.mjs': `
test('will divide', { todo: true }, () => { throw new Error('not yet') })
test('adds', () => {})
setTimeout(() => { throw new Error('late') }, 100)`,
    'route[id].test.mjs': `test('opens', () => {})`,
    'slow.test.mjs': `
test('waits', { timeout: 100 }, () => new Promise((resolve) => setTimeout(resolve, 1_000)))`,
  })

  // Assert
  assert.equal(status, 1)
  assert.deepEqual(
    results.map(({ file, hasPassed, unsettled }) => [
      file,
      hasPassed,
      unsettled,
    ]),
    [
      ['cut.test.mjs', false, 'ended before its tests did'],
      ['empty.test.mjs', false, 'ended before its tests did'],
      ['failed.test.mjs', false, undefined],
      ['late.test.mjs', false, undefined],
      ['route[id].test.mjs', false, 'did not run'],
      ['slow.test.mjs', false, 'cancelled 1 of its tests'],
    ],
  )
})

// Value: protects=the events of a runner that was ended in the middle of a line: what stands there whole counts, and the file of the broken line is not settled; fails_when=the broken line ends the gate, or its file passes; no_claim=where a runner is ended
test('a last line that was cut off settles nothing', () => {
  // Arrange
  const events =
    '{"file":"amount.test.js","endedWell":true}\n{"file":"amount.test.js","succeeded":true,"cou'

  // Act
  const results = readTestFileResults(events, ['amount.test.js'])

  // Assert
  assert.deepEqual(results, [
    {
      file: 'amount.test.js',
      hasPassed: false,
      unsettled: 'ended before its tests did',
      counts: undefined,
      leftOut: [],
    },
  ])
})
