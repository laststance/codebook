import assert from 'node:assert/strict'
import { test } from 'node:test'

import { rustTestRunHarness } from './utils/rustTestRunHarness'
import {
  createRustWorkspace,
  RUST_TEST_NAME,
} from './utils/rustWorkspaceFixture'

// Credential-shaped fixtures are joined at run time, so this file holds no literal a secret scanner takes for a real credential.
const PEM_HEADER = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')
/** A GitHub-shaped token: the prefix and 24 characters, long enough for the token rule. */
const GITHUB_TOKEN = ['ghp', 'pw'.repeat(12)].join('_')

/** libtest's summary line of the fixture's test passing. */
const PASSED_SUMMARY =
  'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.00s'

/** The libtest output of the fixture's test passing. */
const PASSING_OUTPUT = `running 1 test\r\ntest ${RUST_TEST_NAME} ... ok\r\n\r\n${PASSED_SUMMARY}\r\n\r\n`

/**
 * Cuts a text into pieces of a fixed size, as lldb-dap hands the test's output over in fixed-size reads.
 * @param text - The whole output.
 * @param size - The characters of each piece.
 * @returns The pieces in order.
 */
function piecesOf(text: string, size: number): string[] {
  const pieces: string[] = []
  for (let start = 0; start < text.length; start += size)
    pieces.push(text.slice(start, start + size))
  return pieces
}

// protects=a token the stream redactor releases in two parts because an output event ends right after its first character (`using g` + `hp_…`) reaches rustTest.outputTail masked, since the tail masks each whole line once more; fails_when=the tail keeps the redactor's output as released, so the joined line shows the whole token; no_claim=the output terminal, which still shows such a token (the shared redactor holds a possible start only from two characters)
test('a token cut right after its first character reaches the output tail masked', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output('using g')
  harness.debug.output(`${GITHUB_TOKEN.slice(1)} accepted\r\n`)

  // Assert
  assert.deepEqual(harness.run.view().outputTail, ['using [masked] accepted'])
})

// protects=a test that prints a private-key header with no END line (a test of malformed PEM) and then passes reads passed, since the verdict reads the test's stdout as written; the tail still masks from the header on; fails_when=the verdict reads the masked stream, whose redactor holds and masks everything after the open header, libtest's summary with it, so the verdict reads unverified; no_claim=a header printed inside libtest's own status line
test('an unterminated private-key header the test prints leaves a passing test passed', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(
    `running 1 test\r\n${PEM_HEADER}\r\ntest ${RUST_TEST_NAME} ... ok\r\n\r\n${PASSED_SUMMARY}\r\n\r\n`,
  )
  harness.debug.end(0)

  // Assert
  const view = harness.run.view()
  assert.deepEqual(view.verdict, {
    outcome: 'passed',
    exitCode: 0,
    passed: 1,
    failed: 0,
    ignored: 0,
    ranCount: 1,
  })
  assert.deepEqual(view.outputTail, ['running 1 test', '[masked]'])
})

// protects=a test that writes more than the 256 KiB verdict bound reads unverified even when masking shortens what it wrote to a few characters (a 300 KiB token-shaped line on stderr becomes `[masked]`), since the bound counts the bytes the test wrote; fails_when=the bound counts bytes after masking, so the masked line fits and libtest's summary reads passed; no_claim=the 256 KiB value
test('more than 256 KiB of output reads unverified even when masking shortens it', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  const longToken = ['ghp', 'pw'.repeat(150 * 1024)].join('_')

  // Act
  for (const piece of piecesOf(`${longToken}\n`, 1024))
    harness.debug.output(piece, 'stderr')
  harness.debug.output(PASSING_OUTPUT)
  harness.debug.end(0)

  // Assert
  const view = harness.run.view()
  assert.equal(view.outputTruncated, true)
  assert.equal(view.verdict?.outcome, 'unverified')
  assert.equal(view.outputTail[0], '[stderr] [masked]')
})
