import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { ERROR_RECOVERY } from '../errors'
import { rustTestHelp } from '../rustTestHelp'

/**
 * Reads a file the extension package ships; tests run from `dist/tests`.
 * @param segments - The path below the package root.
 * @returns The file's text.
 * @example await readPackaged('README.md')
 */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

// Value: protects=the README tells a learner what a Rust crate test run needs, compiles and runs, where it pauses and what it leaves alone; fails_when=a later edit drops the prerequisites, the debug-information sentence, the pause rule or the live-only limit; no_claim=that the product does what the sentences say (rustTestService, ownedRustTestRun and native checks)
test('the README describes what a Rust crate test run needs, compiles, pauses at and leaves unsaved', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const missing = [
    '## Run a Rust crate test',
    "The `rust-test` profile (Codebook 0.2.172.0, MCP API 1.52) compiles one test of the opened Cargo workspace and runs it under Codebook's own debugger",
    'it does not save it as a learning replay yet',
    'Codebook contributes its own debug type, `codebook-lldb`, which works the same in VS Code, Cursor, Devin Desktop and Antigravity',
    'On macOS, Developer Mode must be on (`DevToolsSecurity -status`)',
    'with the environment and working folder Cargo itself would give it',
    '`--config profile.test.package.<name>.debug=true`',
    'it pauses once, the first time the test reaches the line, and the stops are reached in the order the test executes them',
    'refuses the run with `breakpoint-unbound` before the test runs',
    'the **Codebook · Test output** terminal on the left',
    'the run reads `learner-paused` and Codebook does not resume it',
    '`passed`, `failed`, `ignored`, or `unverified`',
    'A `launch.json` entry of type `codebook-lldb` is refused',
  ].filter((phrase) => !readme.includes(phrase))
  // Assert
  assert.deepEqual(missing, [])
})

// Value: protects=the README's recovery table names each rust-test refusal code, so a learner who reads a code in the chat finds what it means; fails_when=a code is added to the product and not to the table, or a row is dropped
test('the README recovery table names every rust-test refusal code', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const codes = Object.keys(ERROR_RECOVERY).filter((code) =>
    code.startsWith('RUST_TEST_'),
  )
  // Act
  const missing = codes.filter((code) => !readme.includes(`| \`${code}\``))
  // Assert
  assert.deepEqual(codes, [
    'RUST_TEST_SOURCE_REFUSED',
    'RUST_TEST_BUILD_FAILED',
    'RUST_TEST_NOT_FOUND',
    'RUST_TEST_FAILED',
  ])
  assert.deepEqual(missing, [])
})

// Value: protects=the help a chat reads before a rust-test start says how stops bind and pause and that nothing is saved, in words that never name an internal work item; fails_when=the help loses a stop rule, tells the chat to save a Rust run, or leaks a cycle or part name into text a learner's chat quotes
test('the rust-test help states the stop rules and the live-only limit without naming internal work items', () => {
  // Arrange / Act
  const help = rustTestHelp()
  const text = JSON.stringify(help)
  // Assert
  assert.equal(help.stops.length, 6)
  assert.match(
    help.stops[1] ?? '',
    /^Each stop pauses once, the first time the test reaches its line/,
  )
  assert.match(
    help.stops[2] ?? '',
    /reached in the order the test executes them, which can differ from the declared order/,
  )
  assert.match(help.stops[3] ?? '', /"breakpoint-unbound"/)
  assert.equal(
    help.limits.recording,
    'Live explanation only: API 1.52 saves no study and no learning replay of a Rust test run.',
  )
  assert.equal(help.anchors.RUST_TEST_FAILED, ERROR_RECOVERY.RUST_TEST_FAILED)
  assert.doesNotMatch(text, /Cycle \d|Part 2|rust-tests\.v1/)
})
