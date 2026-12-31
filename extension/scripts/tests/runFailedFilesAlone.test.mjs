import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runFailedFilesAlone } from '../utils/runFailedFilesAlone.mjs'

/**
 * One test file's result, as `readTestFileResults` answers it.
 * @param name - The file's name without `dist/tests/` and `.test.js`.
 * @param result - What differs from a file whose two tests passed.
 * @returns The result.
 * @example resultOf('amount') // => { file: 'dist/tests/amount.test.js', hasPassed: true, unsettled: undefined, counts: { passed: 2, failed: 0 }, leftOut: [] }
 */
function resultOf(name, result = {}) {
  return {
    file: `dist/tests/${name}.test.js`,
    hasPassed: true,
    unsettled: undefined,
    counts: { passed: 2, failed: 0 },
    leftOut: [],
    ...result,
  }
}

/**
 * Takes the second look with a runner of the test.
 * @param names - The files that failed beside the others, each with one test that passed and one that failed.
 * @param options.alone - What the run alone answers for a file, by its name, when it does not pass: the runner's exit code and what differs in its result.
 * @param options.changedFiles - The paths the branch changed; `null` for a branch without a merge base.
 * @returns The answer, with `ran`, the names of the files that ran alone in their order.
 * @example await lookAgainAt(['amount']) // => { passed: true, notes: ['passed alone: amount.test.ts'], ran: ['amount'] }
 */
async function lookAgainAt(names, { alone = {}, changedFiles = [] } = {}) {
  const ran = []
  let running = 0
  const answer = await runFailedFilesAlone({
    failed: names.map((name) =>
      resultOf(name, { hasPassed: false, counts: { passed: 1, failed: 1 } }),
    ),
    sourceOf: (file) => file.replace(/^dist\/(.+)\.js$/, 'extension/src/$1.ts'),
    changedFiles: changedFiles ?? undefined,
    runAlone: async (file) => {
      const name = /(\w+)\.test\.js$/.exec(file)[1]
      ran.push(name)
      running += 1
      // Another file that started meanwhile would be counted here.
      await Promise.resolve()
      assert.equal(running, 1, 'a file ran beside another one')
      running -= 1
      const { code = 0, ...result } = alone[name] ?? {}
      return { code, files: [resultOf(name, result)] }
    },
  })
  return { ...answer, ran }
}

// protects=each failed file runs once more and alone; fails_when=a file is left out or runs beside another; no_claim=which files failed (testFileReporter.test.mjs)
test('each failed file runs once more, one after another, and passing there passes the check', async () => {
  // Act
  const answer = await lookAgainAt(['amount', 'page'])

  // Assert
  assert.deepEqual(answer, {
    passed: true,
    notes: ['passed alone: amount.test.ts', 'passed alone: page.test.ts'],
    ran: ['amount', 'page'],
  })
})

for (const [situation, amountAlone, note] of [
  [
    'fails alone too',
    { code: 1, hasPassed: false },
    'failed alone too: amount.test.ts',
  ],
  [
    'passes by its events while the runner exits with 1',
    { code: 1 },
    'failed alone too: amount.test.ts',
  ],
  [
    'ends before its tests did, with exit 0',
    {
      hasPassed: false,
      unsettled: 'ended before its tests did',
      counts: undefined,
    },
    'ended before its tests did, alone: amount.test.ts',
  ],
  [
    'passes without one of the tests that ran beside the others',
    { counts: { passed: 1, failed: 0 }, leftOut: ['todo 4:1 adds'] },
    'passed 1 tests alone, but ran 2 beside the others: amount.test.ts',
  ],
  [
    'passes as many tests as before while it skips another one',
    { leftOut: ['skipped 4:1 adds'] },
    'skipped other tests alone than beside the others: amount.test.ts',
  ],
])
  // Value: protects=a failure from a run alone that does not show the failed test passing: it stays one, and the other files still get their answer; fails_when=the exit code alone, or the pass of another file, passes the check; no_claim=how a file comes to such an end (gateProof.test.mjs)
  test(`a file that ${situation} fails the check, and the others are still looked at`, async () => {
    // Act
    const answer = await lookAgainAt(['amount', 'page'], {
      alone: { amount: amountAlone },
    })

    // Assert
    assert.deepEqual(answer, {
      passed: false,
      notes: [note, 'passed alone: page.test.ts'],
      ran: ['amount', 'page'],
    })
  })

// protects=a test the branch wrote or changed has to pass beside the others; fails_when=its pass alone counts; no_claim=a harness the branch changed
test('a file the branch changed fails the check although it passes alone', async () => {
  // Act
  const answer = await lookAgainAt(['amount'], {
    changedFiles: [
      'extension/src/amount.ts',
      'extension/src/tests/amount.test.ts',
    ],
  })

  // Assert
  assert.deepEqual(answer, {
    passed: false,
    notes: [
      'changed by this branch, so it has to pass beside the others: amount.test.ts',
    ],
    ran: ['amount'],
  })
})

// protects=many failures at once are a fault and not the load: ten files get the look, eleven do not; fails_when=the bound moves; no_claim=none beyond protects
test('ten failed files get a second look, and eleven get none', async () => {
  // Arrange
  const namesOf = (count) =>
    Array.from({ length: count }, (_, index) => `file${index}`)

  // Act
  const ten = await lookAgainAt(namesOf(10))
  const eleven = await lookAgainAt(namesOf(11))

  // Assert
  assert.equal(ten.passed, true)
  assert.equal(ten.ran.length, 10)
  assert.deepEqual(eleven, {
    passed: false,
    notes: ['no second look: 11 files failed, more than 10.'],
    ran: [],
  })
})

// protects=a branch whose changed files are not known gets no credit for a pass alone; fails_when=its files count as unchanged; no_claim=how the merge base is found
test('a branch without a merge base gets no second look', async () => {
  // Act
  const answer = await lookAgainAt(['amount'], { changedFiles: null })

  // Assert
  assert.deepEqual(answer, {
    passed: false,
    notes: ['no second look: this branch has no merge base with origin/main.'],
    ran: [],
  })
})
