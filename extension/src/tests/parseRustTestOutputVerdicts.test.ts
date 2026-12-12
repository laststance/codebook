import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseRustTestOutput } from '../utils/parseRustTestOutput'

const TEST_NAME = 'levenshtein::tests::closest_match_finds_typo'

// protects=a FAILED summary from a process that still exits with 0 reads unverified with both facts named, never failed; fails_when=the failed branch stops requiring a nonzero exit code; no_claim=how a process can exit 0 after libtest reported a failure
test('a FAILED summary from a test process that exits with 0 reads unverified', () => {
  // Arrange
  const stdoutLines = [
    'running 1 test',
    `test ${TEST_NAME} ... FAILED`,
    'test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.01s',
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
    outcome: 'unverified',
    reason: 'libtest summary (FAILED) conflicted with exit code 0.',
    exitCode: 0,
    passed: 0,
    failed: 1,
    ignored: 0,
    ranCount: 1,
  })
})

// protects=a selection that ran no test (`running 0 tests`) reads unverified and says so, even with an ok summary and exit code 0; fails_when=a zero header is accepted, so a test that never ran reads passed or ignored; no_claim=why Cargo selected no test
test('a run of zero tests reads unverified', () => {
  // Arrange
  const stdoutLines = [
    'running 0 tests',
    'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 42 filtered out; finished in 0.00s',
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
    outcome: 'unverified',
    reason: `Cargo test ran 0 tests for "${TEST_NAME}".`,
    exitCode: 0,
    passed: 0,
    failed: 0,
    ignored: 0,
    ranCount: 0,
  })
})

// protects=a run whose header counts two tests reads unverified and names the count, even when both passed with exit code 0; fails_when=the header's count is not checked, so the verdict of two tests stands for the declared one; no_claim=how `--exact` could select two tests
test('a run of two tests reads unverified', () => {
  // Arrange
  const stdoutLines = [
    'running 2 tests',
    `test ${TEST_NAME} ... ok`,
    `test ${TEST_NAME}_twice ... ok`,
    'test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 40 filtered out; finished in 0.00s',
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
    outcome: 'unverified',
    reason: `Expected libtest to report exactly 1 test for "${TEST_NAME}" (observed 2).`,
    exitCode: 0,
    passed: 2,
    failed: 0,
    ignored: 0,
    ranCount: 2,
  })
})

// protects=a summary whose counts add up to more than one test reads unverified and names the sum, though the header says one test; fails_when=the summary's counts are not summed, so `2 passed` under `running 1 test` reads passed; no_claim=which output makes libtest print such a summary
test('a summary counting more than one test under a one-test header reads unverified', () => {
  // Arrange
  const stdoutLines = [
    'running 1 test',
    `test ${TEST_NAME} ... ok`,
    'test result: ok. 1 passed; 0 failed; 1 ignored; 0 measured; 40 filtered out; finished in 0.00s',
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
    outcome: 'unverified',
    reason: 'libtest summary counts (2) did not match a single test execution.',
    exitCode: 0,
    passed: 1,
    failed: 0,
    ignored: 1,
    ranCount: 1,
  })
})

// protects=an ignored test whose process still exits with a failure code reads unverified, never ignored: an ignored test runs nothing, so a failure code means the process did something else; fails_when=the ignored branch reads the summary's count alone and leaves out the exit code; no_claim=what the process did after libtest's summary
test('an ignored test from a process that exits with a failure code reads unverified', () => {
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
    exitCode: 101,
    truncated: false,
  })

  // Assert
  assert.deepEqual(verdict, {
    outcome: 'unverified',
    reason: 'libtest summary (ok) conflicted with exit code 101.',
    exitCode: 101,
    passed: 0,
    failed: 0,
    ignored: 1,
    ranCount: 1,
  })
})

// protects=today's reading of a test that prints a libtest-shaped report itself and then exits the process with 0 before libtest reports it: the printed report joins libtest's own status line, so the last summary is the printed one and the run reads passed, as Cargo itself reads exit code 0 as a pass; fails_when=the parser changes how it picks the header, the status line or the last summary; no_claim=that the outer test passed (nothing tells its own result apart from the printed one)
test('a test that prints a libtest report itself and exits with 0 reads passed, as Cargo reads its exit code', () => {
  // Arrange
  const stdoutLines = [
    'running 1 test',
    `test ${TEST_NAME} ... running 1 test`,
    `test ${TEST_NAME} ... ok`,
    '',
    'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s',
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
