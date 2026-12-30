import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runFailedFilesAlone } from '../utils/runFailedFilesAlone.mjs'

/**
 * Writes the end of a test run as Node's spec reporter prints it: the counts, then the list of the failed tests.
 * @param failed - Where each listed test stands and its mark: `✖`, or `⚠` for a `todo` test.
 * @param counts - Counts that differ from the ones the list gives.
 * @returns The text.
 * @example runEnd([['dist/tests/amount.test.js:4:1', '✖']]) // => 'ℹ tests 9\n…\n✖ failing tests:\n\ntest at dist/tests/amount.test.js:4:1\n✖ …'
 */
function runEnd(failed, counts = {}) {
  const { fail, cancelled } = {
    fail: failed.filter(([, mark]) => mark === '✖').length,
    cancelled: 0,
    ...counts,
  }
  const list = failed.map(
    ([place, mark]) =>
      `test at ${place}\n${mark} a test (12.5ms)\n  Error: no answer within 10 s\n  test at dist/tests/quoted.test.js:1:1\n  ✖ an indented line of the error\n`,
  )
  return `✔ another test (1ms)\nℹ tests 9\nℹ suites 0\nℹ pass 3\nℹ fail ${fail}\nℹ cancelled ${cancelled}\nℹ skipped 0\nℹ todo 1\nℹ duration_ms 900.5\n\n✖ failing tests:\n\n${list.join('\n')}`
}

/**
 * Takes the second look with a runner of the test.
 * @param logs - The output of each failed run.
 * @param options - The exit code of files that fail alone too, by their name for the runner, the paths the branch changed, and the sources that are no file.
 * @returns The answer, with `ran`, the files that ran alone in their order.
 * @example await lookAgainAt([runEnd([['dist/tests/amount.test.js:4:1', '✖']])]) // => { passed: true, lines: ['passed alone: amount.test.ts'], ran: ['dist/tests/amount.test.js'] }
 */
async function lookAgainAt(
  logs,
  { codes = {}, changedFiles = [], missingSources = [] } = {},
) {
  const ran = []
  let running = 0
  const answer = await runFailedFilesAlone({
    logs,
    sourceOf: (file) => {
      const name = /^dist\/tests\/(\w+)\.test\.js$/.exec(file)?.[1]
      return name && `extension/src/tests/${name}.test.ts`
    },
    changedFiles,
    isSource: (path) => !missingSources.includes(path),
    runAlone: async (file) => {
      ran.push(file)
      running += 1
      // Another file that started meanwhile would be counted here.
      await Promise.resolve()
      assert.equal(running, 1, 'a file ran beside another one')
      running -= 1
      return codes[file] ?? 0
    },
  })
  return { ...answer, ran }
}

// protects=each failed file, and no other, runs once more and alone: a file with two failed tests once, a file of a `todo` test (which fails no run) and a place an error's own text names not at all; fails_when=a file is left out, runs twice or beside another, or the todo tests of the suite make eleven files of three; no_claim=what the runner prints for other kinds of failures
test('each file with a failed test runs once more, one after another, and passing there passes the check', async () => {
  // Arrange
  const log = runEnd([
    ['dist/tests/amount.test.js:4:1', '✖'],
    ['dist/tests/later.test.js:7:1', '⚠'],
    ['dist/tests/amount.test.js:9:1', '✖'],
    ['dist/tests/page.test.js:2:3', '✖'],
  ])

  // Act
  const answer = await lookAgainAt([log])

  // Assert
  assert.deepEqual(answer, {
    passed: true,
    lines: ['passed alone: amount.test.ts', 'passed alone: page.test.ts'],
    ran: ['dist/tests/amount.test.js', 'dist/tests/page.test.js'],
  })
})

// protects=a check of two runs of the test runner: the failed files of both run alone, and one whose output names no file ends the look; fails_when=only one of the runs is read; no_claim=how the gate cuts one log into runs
test('the failed files of every run of a check are looked at, and one run that names none ends the look', async () => {
  // Arrange
  const first = runEnd([['dist/tests/amount.test.js:4:1', '✖']])
  const second = runEnd([['dist/tests/page.test.js:2:3', '✖']])
  const cutOff = '✔ another test (1ms)\n'

  // Act
  const both = await lookAgainAt([first, second])
  const oneCutOff = await lookAgainAt([first, cutOff])

  // Assert
  assert.deepEqual(both, {
    passed: true,
    lines: ['passed alone: amount.test.ts', 'passed alone: page.test.ts'],
    ran: ['dist/tests/amount.test.js', 'dist/tests/page.test.js'],
  })
  assert.deepEqual(oneCutOff, {
    passed: false,
    lines: ['no second look: its log holds no summary of a test run.'],
    ran: [],
  })
})

// protects=a real failure stays one, and the other files still get their answer; fails_when=one file that passes alone passes the check for all; no_claim=none beyond protects
test('a file that fails alone too fails the check, and the others are still looked at', async () => {
  // Arrange
  const log = runEnd([
    ['dist/tests/amount.test.js:4:1', '✖'],
    ['dist/tests/page.test.js:2:3', '✖'],
  ])

  // Act
  const answer = await lookAgainAt([log], {
    codes: { 'dist/tests/amount.test.js': 1 },
  })

  // Assert
  assert.deepEqual(answer, {
    passed: false,
    lines: ['failed alone too: amount.test.ts', 'passed alone: page.test.ts'],
    ran: ['dist/tests/amount.test.js', 'dist/tests/page.test.js'],
  })
})

// protects=a test the branch wrote or changed has to pass beside the others; fails_when=its pass alone counts; no_claim=a harness the branch changed
test('a file the branch changed fails the check although it passes alone', async () => {
  // Arrange
  const log = runEnd([['dist/tests/amount.test.js:4:1', '✖']])

  // Act
  const answer = await lookAgainAt([log], {
    changedFiles: [
      'extension/src/amount.ts',
      'extension/src/tests/amount.test.ts',
    ],
  })

  // Assert
  assert.deepEqual(answer, {
    passed: false,
    lines: [
      'changed by this branch, so it has to pass beside the others: amount.test.ts',
    ],
    ran: ['dist/tests/amount.test.js'],
  })
})

// protects=many failures at once are a fault and not the load: ten files get the look, eleven do not; fails_when=the bound moves or counts tests instead of files; no_claim=none beyond protects
test('ten failed files get a second look, and eleven get none', async () => {
  // Arrange
  const placesOf = (count) =>
    Array.from({ length: count }, (_, index) => [
      `dist/tests/file${index}.test.js:1:1`,
      '✖',
    ])

  // Act
  const ten = await lookAgainAt([runEnd(placesOf(10))])
  const eleven = await lookAgainAt([runEnd(placesOf(11))])

  // Assert
  assert.equal(ten.passed, true)
  assert.equal(ten.ran.length, 10)
  assert.deepEqual(eleven, {
    passed: false,
    lines: ['no second look: 11 files failed, more than 10.'],
    ran: [],
  })
})

const ONE_FAILED = runEnd([['dist/tests/amount.test.js:4:1', '✖']])
for (const [situation, log, options, line] of [
  [
    'cancelled a test',
    runEnd([['dist/tests/amount.test.js:4:1', '✖']], { cancelled: 1 }),
    {},
    'no second look: the run cancelled 1 of its tests.',
  ],
  [
    'ends before the list of its failed tests',
    ONE_FAILED.slice(0, ONE_FAILED.indexOf('✖ failing tests:')),
    {},
    'no second look: its log holds no list of the failed tests.',
  ],
  [
    'counts more failed tests than it lists',
    runEnd([['dist/tests/amount.test.js:4:1', '✖']], { fail: 2 }),
    {},
    'no second look: the runner counts 2 failed tests and lists 1.',
  ],
  [
    'names a place that is no test file',
    runEnd([['dist/tests/utils/harness.js:4:1', '✖']]),
    {},
    'no second look: dist/tests/utils/harness.js is no test file of this check.',
  ],
  [
    'names a test file without a source',
    ONE_FAILED,
    { missingSources: ['extension/src/tests/amount.test.ts'] },
    'no second look: dist/tests/amount.test.js is no test file of this check.',
  ],
  [
    'belongs to a branch without a merge base',
    ONE_FAILED,
    { changedFiles: null },
    'no second look: this branch has no merge base with origin/main.',
  ],
])
  // protects=whatever is unclear stays a failure: nothing runs alone, and the summary says why; fails_when=a file that failed is not known and the others pass the check; no_claim=other ways a log can be cut
  test(`a run that ${situation} gets no second look and fails the check`, async () => {
    // Arrange
    const changedFiles = options.changedFiles === null ? undefined : []

    // Act
    const answer = await runFailedFilesAlone({
      logs: [log],
      sourceOf: (file) =>
        file === 'dist/tests/amount.test.js'
          ? 'extension/src/tests/amount.test.ts'
          : undefined,
      changedFiles,
      isSource: (path) => !options.missingSources?.includes(path),
      runAlone: async () => assert.fail('nothing may run'),
    })

    // Assert
    assert.deepEqual(answer, { passed: false, lines: [line] })
  })
