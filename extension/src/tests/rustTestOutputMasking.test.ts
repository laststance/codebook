import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { RUST_TEST_RUN_TIMEOUT_MS } from '../constants'
import {
  OwnedRustTestRun,
  type OwnedRustTestRunDependencies,
} from '../ownedRustTestRun'
import type { RustTestCapture, RustTestView } from '../rustTestRuntimeTypes'
import type { NodeTestFact } from '../utils/inspectNodeTestVariables'
import { inspectRustVariables } from '../utils/inspectRustVariables'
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
 * What the debugger hands the run at the first declared stop, with the given facts.
 * @param facts - The facts the inspector read.
 * @returns The capture of stop 0.
 */
function captureWith(facts: NodeTestFact[]): RustTestCapture {
  return {
    stopIndex: 0,
    source: {
      path: 'crates/types/src/levenshtein.rs',
      hash: 'a'.repeat(64),
      line: 18,
      column: 9,
    },
    frame: { name: 'closest_match_finds_typo', line: 18, column: 9 },
    facts,
    unavailableFacts: [],
    capturedAtMs: 0,
  }
}

/** The pause identity of the run's first stop. */
const FIRST_PAUSE = { sessionId: 'lldb-session-1', threadId: 1, generation: 1 }

/** The frame scopes lldb-dap offers: Locals only, reference 1. */
const LOCALS_SCOPE: DebugProtocol.Scope[] = [
  { name: 'Locals', variablesReference: 1, expensive: false },
]

/**
 * Reads one `&str` local named `source` through the Rust inspector, as the debugger does at a stop.
 * @param value - The value lldb-dap's formatter gives, quotes included.
 * @param hideRoots - The run's root hider, which the debugger hands on; none by default.
 * @returns The facts the inspector keeps.
 */
async function inspectSource(
  value: string,
  hideRoots?: (text: string) => string,
): Promise<NodeTestFact[]> {
  const locals: DebugProtocol.Variable[] = [
    { name: 'source', value, type: '&str', variablesReference: 0 },
  ]
  const inspected = await inspectRustVariables(
    async (reference) => (reference === 1 ? locals : []),
    LOCALS_SCOPE,
    [{ path: 'source', mode: 'value', required: true }],
    new AbortController().signal,
    hideRoots,
  )
  return inspected.facts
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

// protects=output the redactor still holds when the run fails (here at its running-time limit) reaches the terminal, masked, before the run reads failed, while the tail names the unfinished line without its text, since the line's rest never came and a part of it could be a part of a secret; fails_when=a failure leaves the redactors' held text behind, so the last thing the test wrote never shows in the terminal, or the tail shows the unfinished line's text; no_claim=the release of the terminal after the failure
test('output the redactor still holds when the run fails reaches the terminal, and the tail shows the unfinished line as a marker', async (context) => {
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
  assert.deepEqual(view.outputTail, [
    '[line not shown: unfinished when the run ended]',
  ])
  assert.equal(terminalText(harness).includes('step=3 reached'), true)
})

// protects=output the redactor still holds when the chat stops a live run reaches the terminal before it closes, while the tail names the unfinished line without its text; fails_when=a stop leaves the redactors' held text behind, or the tail shows the text of a line whose rest never came; no_claim=a stop of a run that had already ended (its output was finished then)
test('output the redactor still holds when the run is stopped reaches the terminal, and the tail shows the unfinished line as a marker', async (context) => {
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
  assert.deepEqual(view.outputTail, [
    '[line not shown: unfinished when the run ended]',
  ])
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

// protects=the output tail hides the run's private folders and keeps everything else of a line as the test wrote it: a leading `Error: `, indentation and repeated spaces stay; fails_when=the tail keeps the workspace path, or a cause's rewording reaches it; no_claim=a line longer than the 4,096-character bound (it reads as a marker line)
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

// protects=a captured string that holds a real line break, a tab and two spaces in a row reaches rustTest.pause.facts and rustTest.captures[].facts with `\n` and `\t` written as Rust writes them and both spaces kept, from the debugger's value through the inspector, the run and the projection (a Cursor run showed a next-line suppression's line break as a space); fails_when=a step on the way turns a control character into a space, drops it, or collapses repeated spaces; no_claim=how lldb-dap's formatter writes a backslash the value itself holds
test('a captured string keeps its line break, tab and repeated spaces in the run resource, written as Rust escapes them', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  const facts = await inspectSource(
    '"// fallow-ignore-next-line unused-export\nexport const foo = 1;\n\tx  y"',
  )
  harness.debug.input?.onDeclaredStop(FIRST_PAUSE, captureWith(facts))
  const projected = projectRustTestState({
    instanceId: 'instance',
    runId: 'rust-run-1',
    view: harness.run.view(),
    itemId: undefined,
    controllable: true,
    stopped: false,
    ending: false,
    hasError: false,
    sanitize: (text) => sanitizeCause(text, { storage: [] }),
  })

  // Assert
  const shown =
    '"// fallow-ignore-next-line unused-export\\nexport const foo = 1;\\n\\tx  y"'
  assert.equal(projected.rustTest?.pause?.facts[0]?.display, shown)
  assert.equal(projected.rustTest?.captures[0]?.facts[0]?.display, shown)
})

// protects=a captured value's carriage return and terminal escape character read as Rust escapes them (`\r`, `\u{1b}`), so no control character reaches the chat and none is lost; fails_when=a control character is kept raw, dropped or turned into a space; no_claim=the bidirectional controls, which take the same `\u{…}` path
test('a carriage return and an escape character in a captured value read as Rust escapes them', async () => {
  // Act
  const facts = await inspectSource('"done\rred \u001b[31mtext"')

  // Assert
  assert.deepEqual(facts, [
    {
      path: 'source',
      mode: 'value',
      display: '"done\\rred \\u{1b}[31mtext"',
      type: '&str',
    },
  ])
})

// protects=the window's private folders in each captured value are hidden with the run's root hider, which the run hands to the debugger's inspector, and the rest of the value stays as the debugger read it, for the current pause and every capture; fails_when=a captured value keeps the workspace path, or its repeated spaces collapse on the way; no_claim=a root cut by the inspector's display limit (such a value is left out whole)
test('the run hides private folders in captured values and keeps the rest of each value', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = harnessWithPrivateRoots(workspace)
  await harness.run.prepare()

  // Act
  const facts = await inspectSource(
    `"${workspace.root}/Cargo.toml  (read)"`,
    harness.debug.input?.hideRoots,
  )
  harness.debug.input?.onDeclaredStop(FIRST_PAUSE, captureWith(facts))

  // Assert
  assert.deepEqual(harness.run.view().captures[0]?.facts, [
    {
      path: 'source',
      mode: 'value',
      display: '"<workspace>/Cargo.toml  (read)"',
      type: '&str',
    },
  ])
})

/** A line a test colors with an ANSI sequence, with a tab and a right-to-left override in it. */
const COLORED_LINE = 'status \u001b[31mFAILED\u001b[0m\tby \u{202E}rorre'

// protects=a tail line leaves out an ANSI color sequence and shows a tab and a right-to-left override as Rust escapes them, so the chat reads the text the test colored and no reordering can hide text from it; fails_when=the tail keeps the color sequence, or keeps a control or bidirectional formatting character raw, drops it or turns it into a space; no_claim=what the terminal shows (its own test)
test('a tail line leaves out an ANSI color sequence and shows a right-to-left override as Rust escapes it', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`${COLORED_LINE}\r\n`)

  // Assert
  assert.deepEqual(harness.run.view().outputTail, [
    'status FAILED\\tby \\u{202e}rorre',
  ])
})

// protects=the output terminal receives the test's colors as the test wrote them (masked only), while the tail leaves them out; fails_when=the tail's removal or escaping reaches the terminal, so the learner sees `\u{1b}[31m` instead of red text; no_claim=how the editor's terminal renders the sequence
test('the output terminal receives the color sequence as the test wrote it', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`${COLORED_LINE}\r\n`)

  // Assert
  assert.equal(
    terminalText(harness).includes('\u001b[31mFAILED\u001b[0m'),
    true,
  )
  assert.equal(terminalText(harness).includes('\\u{1b}'), false)
})

// protects=a captured value holding a right-to-left override reads it as `\u{202e}`, so the value cannot reorder what the chat shows after it; fails_when=the inspector escapes control characters only and keeps the bidirectional formatting character raw; no_claim=the other bidirectional characters, which take the same path
test('a captured value holding a right-to-left override reads it escaped', async () => {
  // Act
  const facts = await inspectSource('"abc\u{202E}def"')

  // Assert
  assert.deepEqual(facts, [
    {
      path: 'source',
      mode: 'value',
      display: '"abc\\u{202e}def"',
      type: '&str',
    },
  ])
})
