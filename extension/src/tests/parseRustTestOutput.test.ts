import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseRustTestOutput } from '../utils/parseRustTestOutput'

const TEST_NAME = 'levenshtein::tests::closest_match_finds_typo'

// protects=a test libtest ran once and reported ok with exit code 0 reads passed; fails_when=the passed branch is broken or requires something libtest does not print; no_claim=libtest's exact summary format of other versions
test('one test reported ok with exit code 0 reads passed', () => {
  // Arrange
  const stdoutLines = [
    '',
    'running 1 test',
    `test ${TEST_NAME} ... ok`,
    '',
    'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.00s',
    '',
  ]

  // Act
  const verdict = parseRustTestOutput({
    stdoutLines,
    testName: TEST_NAME,
    exitCode: 0,
    truncated: false,
  })

  // Assert
  assert.deepEqual(verdict, {
    outcome: 'passed',
    exitCode: 0,
    passed: 1,
    failed: 0,
    ignored: 0,
    ranCount: 1,
  })
})

// protects=a failing assertion (libtest FAILED, exit 101) reads failed with the exit code, not unverified; fails_when=the failed branch is removed; no_claim=the panic message
test('one test reported FAILED with exit code 101 reads failed', () => {
  // Arrange
  const stdoutLines = [
    'running 1 test',
    `test ${TEST_NAME} ... FAILED`,
    'failures:',
    `    ${TEST_NAME}`,
    'test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.01s',
  ]

  // Act
  const verdict = parseRustTestOutput({
    stdoutLines,
    testName: TEST_NAME,
    exitCode: 101,
    truncated: false,
  })

  // Assert
  assert.equal(verdict.outcome, 'failed')
  assert.equal(verdict.reason, `Test "${TEST_NAME}" failed with exit code 101.`)
})

// protects=an #[ignore] test that never executed reads ignored, never passed; fails_when=the ignored branch is removed and ok+exit 0 reads passed; no_claim=`--include-ignored`
test('a test marked ignore reads ignored, not passed', () => {
  // Arrange
  const stdoutLines = [
    'running 1 test',
    `test ${TEST_NAME} ... ignored`,
    'test result: ok. 0 passed; 0 failed; 1 ignored; 0 measured; 41 filtered out; finished in 0.00s',
  ]

  // Act
  const verdict = parseRustTestOutput({
    stdoutLines,
    testName: TEST_NAME,
    exitCode: 0,
    truncated: false,
  })

  // Assert
  assert.equal(verdict.outcome, 'ignored')
})

// protects=output that ends before libtest's summary (a crash, a killed process) never reads passed, even with exit code 0; fails_when=a missing summary is accepted; no_claim=why the summary is missing
test('output without the summary line reads unverified', () => {
  // Arrange
  const stdoutLines = ['running 1 test', `test ${TEST_NAME} ... ok`]

  // Act
  const verdict = parseRustTestOutput({
    stdoutLines,
    testName: TEST_NAME,
    exitCode: 0,
    truncated: false,
  })

  // Assert
  assert.equal(verdict.outcome, 'unverified')
  assert.equal(
    verdict.reason,
    `libtest printed no result summary for "${TEST_NAME}", so its outcome is unknown.`,
  )
})

// protects=with --nocapture the test's own println! lands between `test … ...` and `ok`, and the run still reads passed; fails_when=the per-test line must end in ok on the same line; no_claim=output interleaved from other threads (one thread runs)
test('the test printing between its name and ok still reads passed', () => {
  // Arrange
  const stdoutLines = [
    'running 1 test',
    `test ${TEST_NAME} ... distance=1`,
    'closest=length',
    'ok',
    'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.00s',
  ]

  // Act
  const verdict = parseRustTestOutput({
    stdoutLines,
    testName: TEST_NAME,
    exitCode: 0,
    truncated: false,
  })

  // Assert
  assert.equal(verdict.outcome, 'passed')
})

// protects=a session that ended without an exit code (terminated without exited) never reads passed, whatever the output says; fails_when=a null exit code is taken as 0; no_claim=why the adapter sent no exit code
test('a missing exit code never reads passed', () => {
  // Arrange
  const stdoutLines = [
    'running 1 test',
    `test ${TEST_NAME} ... ok`,
    'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.00s',
  ]

  // Act
  const verdict = parseRustTestOutput({
    stdoutLines,
    testName: TEST_NAME,
    exitCode: null,
    truncated: false,
  })

  // Assert
  assert.equal(verdict.outcome, 'unverified')
  assert.equal(
    verdict.reason,
    'The Rust test process ended without reporting an exit code.',
  )
})

// protects=output cut at the capture bound reads unverified, since a fake summary printed by the test could stand in for the real one; fails_when=truncated output is judged; no_claim=the bound's size
test('truncated output reads unverified', () => {
  // Arrange
  const stdoutLines = [
    'running 1 test',
    `test ${TEST_NAME} ... ok`,
    'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.00s',
  ]

  // Act
  const verdict = parseRustTestOutput({
    stdoutLines,
    testName: TEST_NAME,
    exitCode: 0,
    truncated: true,
  })

  // Assert
  assert.equal(verdict.outcome, 'unverified')
  assert.equal(
    verdict.reason,
    'Rust test output exceeded the capture limit before the summary could be verified.',
  )
})
