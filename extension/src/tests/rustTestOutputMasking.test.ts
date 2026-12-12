import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RUST_TEST_RUN_TIMEOUT_MS } from '../constants'
import {
  OwnedRustTestRun,
  type OwnedRustTestRunDependencies,
} from '../ownedRustTestRun'
import type { RustTestView } from '../rustTestRuntimeTypes'
import { projectRustTestState } from '../utils/projectRustTestState'
import { sanitizeCause } from '../utils/sanitizeCause'

import { rustTestRunHarness } from './utils/rustTestRunHarness'
import {
  createRustWorkspace,
  RUST_TEST_NAME,
  type RustWorkspace,
} from './utils/rustWorkspaceFixture'

// Credential-shaped fixtures are joined at run time, so this file holds no literal a secret scanner takes for a real credential.
const PEM_HEADER = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')
const PEM_FOOTER = ['-----END', 'PRIVATE KEY-----'].join(' ')
/** A low-entropy key body of 30 base64 lines, about 2 KiB: longer than one 1 KiB read of lldb-dap, so the block always arrives in pieces. */
const PEM_BODY = Array.from({ length: 30 }, () => 'QUJD'.repeat(16)).join('\n')
/** A GitHub-shaped token: the prefix and 24 characters, long enough for the token rule. */
const GITHUB_TOKEN = ['ghp', 'pw'.repeat(12)].join('_')
/** An `Authorization: Basic` value: `pw:pw` in base64. */
const BASIC_CREDENTIAL = Buffer.from('pw:pw').toString('base64')

/** The libtest output of the fixture's test passing. */
const PASSING_OUTPUT = `running 1 test\r\ntest ${RUST_TEST_NAME} ... ok\r\n\r\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.00s\r\n\r\n`

/** libtest's summary line of the fixture's test passing. */
const PASSED_SUMMARY =
  'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.00s'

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

/**
 * A run over the fixture workspace as the service creates it, with the window's private roots: the workspace, and `/Users/learner` as home.
 * @param workspace - The fixture workspace.
 * @returns The run's harness.
 */
function harnessWithPrivateRoots(workspace: RustWorkspace) {
  /** The run with the window's private roots. */
  class RunWithPrivateRoots extends OwnedRustTestRun {
    constructor(dependencies: OwnedRustTestRunDependencies) {
      super({
        ...dependencies,
        privateRoots: {
          storage: [],
          workspace: workspace.root,
          home: '/Users/learner',
        },
      })
    }
  }
  return rustTestRunHarness(workspace, { runClass: RunWithPrivateRoots })
}

/**
 * Everything the run wrote to its output terminal, in one text.
 * @param harness - The run's harness.
 * @returns The terminal's written text.
 */
function terminalText(harness: ReturnType<typeof rustTestRunHarness>): string {
  return harness.terminals[0]?.written.join('') ?? ''
}

// protects=a private-key block that lldb-dap hands over in 1 KiB pieces is masked whole: no line of its body reaches the output tail the chat reads or the output terminal, and the line after the block shows; fails_when=each output event is masked alone, so the pieces after the BEGIN line pass unmasked; no_claim=a key block longer than the redactor's 8 KiB hold (createOutputRedactor's own tests)
test('a private key split across output events reaches neither the output tail nor the terminal', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  const printed = `${PEM_HEADER}\n${PEM_BODY}\n${PEM_FOOTER}\nafter the key\r\n`

  // Act
  for (const piece of piecesOf(printed, 1024)) harness.debug.output(piece)

  // Assert
  assert.deepEqual(harness.run.view().outputTail, ['[masked]', 'after the key'])
  assert.equal(terminalText(harness).includes('QUJD'), false)
  assert.equal(terminalText(harness).includes('after the key'), true)
})

// protects=a token cut between two output events is masked in the output tail and the terminal; fails_when=each event is masked alone, so neither half is long enough to read as a token and the joined line shows it; no_claim=token shapes the shared redactor does not know
test('a token split across two output events is masked in the output tail and the terminal', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`using token ${GITHUB_TOKEN.slice(0, 8)}`)
  harness.debug.output(`${GITHUB_TOKEN.slice(8)} accepted\r\n`)

  // Assert
  assert.deepEqual(harness.run.view().outputTail, [
    'using token [masked] accepted',
  ])
  assert.equal(terminalText(harness).includes('pwpwpw'), false)
  assert.equal(terminalText(harness).includes('using token [masked]'), true)
})

// protects=an Authorization Basic line, a Cookie line and a secret-named assignment the test prints are masked in the output tail and the terminal, as every other run's output is; fails_when=the output goes through the value patterns alone, which know none of these three shapes; no_claim=a plain value printed under a name that reads as no secret
test('Authorization, Cookie and secret-named lines are masked in the output tail and the terminal', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(
    `Authorization: Basic ${BASIC_CREDENTIAL}\r\nCookie: sid=pw\r\nDATABASE_PASSWORD=pw\r\n`,
  )

  // Assert
  // The expected lines are compared joined, so no line of this file starts with a header name and its value.
  assert.equal(
    harness.run.view().outputTail.join('\n'),
    'Authorization: [masked]\nCookie: [masked]\nDATABASE_PASSWORD=[masked]',
  )
  assert.equal(terminalText(harness).includes(BASIC_CREDENTIAL), false)
  assert.equal(terminalText(harness).includes('=pw'), false)
})

// protects=libtest's header, status line and summary pass the masking unchanged even when they arrive in 7-character pieces, so the tail shows them as written and the verdict reads passed; fails_when=the masking eats or rewrites a libtest line (the summary's `;` or the status line's `...`), so the verdict reads unverified; no_claim=libtest's output of other versions
test('libtest lines written in small pieces pass the masking whole and the verdict reads passed', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  for (const piece of piecesOf(PASSING_OUTPUT, 7)) harness.debug.output(piece)
  harness.debug.end(0)

  // Assert
  const view = harness.run.view()
  assert.deepEqual(view.outputTail, [
    'running 1 test',
    `test ${RUST_TEST_NAME} ... ok`,
    '',
    PASSED_SUMMARY,
    '',
  ])
  assert.deepEqual(view.verdict, {
    outcome: 'passed',
    exitCode: 0,
    passed: 1,
    failed: 0,
    ignored: 0,
    ranCount: 1,
  })
})

// protects=a last line without its line break, which the redactor holds because it may still become a credential (the summary's `;`), reaches the tail and the verdict once the test exits; fails_when=the test's end reads the verdict without ending the redactors, so the summary is lost and the verdict reads unverified; no_claim=output that arrives after the debugger reported the exit
test('a last line the redactor still holds when the test exits reaches the tail and the verdict', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(
    `running 1 test\r\ntest ${RUST_TEST_NAME} ... ok\r\n\r\n${PASSED_SUMMARY}`,
  )
  harness.debug.end(0)

  // Assert
  const view = harness.run.view()
  assert.equal(view.outputTail.at(-1), PASSED_SUMMARY)
  assert.equal(view.verdict?.outcome, 'passed')
  assert.equal(terminalText(harness).endsWith(PASSED_SUMMARY), true)
})

// protects=output the redactor still holds when the run fails (here at its running-time limit) reaches the output tail and the terminal, masked, before the run reads failed; fails_when=a failure leaves the redactors' held text behind, so the last thing the test wrote never shows; no_claim=the release of the terminal after the failure
test('output the redactor still holds when the run fails reaches the tail and the terminal', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.output('step=3 reached')

  // Act
  harness.clock.advance(RUST_TEST_RUN_TIMEOUT_MS)

  // Assert
  const view = harness.run.view()
  assert.equal(view.state, 'failed')
  assert.deepEqual(view.outputTail, ['step=3 reached'])
  assert.equal(terminalText(harness).includes('step=3 reached'), true)
})

// protects=output the redactor still holds when the chat stops a live run reaches the output tail and the terminal before the terminal closes; fails_when=a stop leaves the redactors' held text behind; no_claim=a stop of a run that had already ended (its output was finished then)
test('output the redactor still holds when the run is stopped reaches the tail and the terminal', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.output('last words; still running')

  // Act
  await harness.run.stop()

  // Assert
  const view = harness.run.view()
  assert.equal(view.state, 'stopped')
  assert.deepEqual(view.outputTail, ['last words; still running'])
  assert.equal(
    terminalText(harness).includes('last words; still running'),
    true,
  )
})

// protects=an output event holding more lines than a call can take as arguments (200,000 empty lines, within the 256 KiB verdict bound) is kept line by line, so recording it throws nothing and the verdict is still read; fails_when=the verdict's input appends the lines as spread arguments and throws RangeError inside the debugger's output callback; no_claim=whether lldb-dap ever sends an event that large
test('an output event of more lines than a call takes as arguments keeps the run and its verdict', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  let thrown: unknown
  try {
    harness.debug.output('\n'.repeat(200_000))
  } catch (error) {
    thrown = error
  }
  harness.debug.output(PASSING_OUTPUT)
  harness.debug.end(0)

  // Assert
  assert.equal(thrown, undefined)
  const view = harness.run.view()
  assert.equal(view.outputTruncated, false)
  assert.equal(view.verdict?.outcome, 'passed')
})

// protects=the output tail hides the run's private folders and keeps everything else of a line as the test wrote it: a leading `Error: `, indentation and repeated spaces stay; fails_when=the tail keeps the workspace path, or a cause's rewording reaches it; no_claim=a root cut by the 4,096-character line bound
test('the output tail hides private folders and keeps each line as the test wrote it', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = harnessWithPrivateRoots(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(
    `Error: could not read ${workspace.root}/crates/types/data.json\r\n  left:   1\r\n`,
  )
  harness.debug.output(
    'thread main panicked at /Users/learner/.cargo/registry/x.rs\n',
    'stderr',
  )

  // Assert
  assert.deepEqual(harness.run.view().outputTail, [
    'Error: could not read <workspace>/crates/types/data.json',
    '  left:   1',
    '[stderr] thread main panicked at ~/.cargo/registry/x.rs',
  ])
})

// protects=a stderr line that arrives in two output events reads as one line of the tail, as the test wrote it; fails_when=each stderr piece becomes a line of its own; no_claim=the order of a stdout line and a stderr line that both stay unfinished
test('a stderr line split across two output events reads as one tail line', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output('thread main panicked at src/lib', 'stderr')
  harness.debug.output('.rs:5:9\nnote: run with backtrace\n', 'stderr')

  // Assert
  assert.deepEqual(harness.run.view().outputTail, [
    '[stderr] thread main panicked at src/lib.rs:5:9',
    '[stderr] note: run with backtrace',
  ])
})

// protects=the run-timeout failure says what the limit counts: the test's running time in all, its pauses left out; fails_when=the message says the test ran that long without pausing, which a test that paused between two shorter runs never did; no_claim=the 60 s value itself
test('the run-timeout failure says the test ran 60 seconds in all outside its pauses', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.clock.advance(40_000)
  const identity = harness.debug.hit(0)
  await harness.run.continue(identity)

  // Act
  harness.clock.advance(20_000)

  // Assert
  const failure = harness.run.view().runFailure
  assert.equal(failure?.details?.reason, 'run-timeout')
  assert.equal(
    failure?.message,
    'The Rust test ran for 60 seconds in all, outside its pauses, without ending.',
  )
})

// protects=the run resource quotes the output tail exactly as the run kept it: no leading `Error: ` dropped, no spaces collapsed, no line trimmed; fails_when=the projection passes each tail line through the service's cause sanitizer; no_claim=the run's own masking (the tests above)
test('the projection quotes the output tail as the run kept it, with no cause rewording', () => {
  // Arrange
  const view: RustTestView = {
    state: 'ended',
    testFile: 'crates/types/src/levenshtein.rs',
    testName: RUST_TEST_NAME,
    prettyPrintersLoaded: true,
    stops: [],
    stopsReached: [],
    pauseGeneration: 0,
    captures: [],
    outputTail: [
      'Error: ParseIntError { kind: InvalidDigit }',
      '  left:   1',
      '[stderr] thread main panicked at <workspace>/src/lib.rs:5:9',
    ],
    outputTruncated: false,
  }

  // Act
  const projected = projectRustTestState({
    instanceId: 'instance',
    runId: 'run',
    view,
    itemId: undefined,
    controllable: false,
    stopped: false,
    ending: false,
    hasError: false,
    sanitize: (text) => sanitizeCause(text, { storage: [] }),
  })

  // Assert
  assert.deepEqual(projected.rustTest?.outputTail, [
    'Error: ParseIntError { kind: InvalidDigit }',
    '  left:   1',
    '[stderr] thread main panicked at <workspace>/src/lib.rs:5:9',
  ])
})
