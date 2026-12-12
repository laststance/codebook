import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  OwnedRustTestRun,
  type OwnedRustTestRunDependencies,
} from '../ownedRustTestRun'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestCapture } from '../rustTestRuntimeTypes'
import type { NodeTestFact } from '../utils/inspectNodeTestVariables'
import { inspectRustVariables } from '../utils/inspectRustVariables'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import { projectRustTestState } from '../utils/projectRustTestState'
import { createRootHider, sanitizeCause } from '../utils/sanitizeCause'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import { fakeLldbEditor } from './utils/fakeLldbDap'
import { rustTestRunHarness } from './utils/rustTestRunHarness'
import {
  createRustWorkspace,
  RUST_TEST_NAME,
  type RustWorkspace,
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

/** The pause identity of the run's first stop. */
const FIRST_PAUSE = { sessionId: 'lldb-session-1', threadId: 1, generation: 1 }

/** The frame scopes lldb-dap offers: Locals only, reference 1. */
const LOCALS_SCOPE: DebugProtocol.Scope[] = [
  { name: 'Locals', variablesReference: 1, expensive: false },
]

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
 * Reads one `String` local named `source` through the Rust inspector, as the debugger does at a stop.
 * @param value - The value lldb-dap's formatter gives, quotes included.
 * @param hideRoots - The hider the debugger hands on from the run, if any.
 * @returns The facts the inspector keeps.
 */
async function inspectSource(
  value: string,
  hideRoots?: (text: string) => string,
): Promise<NodeTestFact[]> {
  const locals: DebugProtocol.Variable[] = [
    {
      name: 'source',
      value,
      type: 'alloc::string::String',
      variablesReference: 0,
    },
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

/** The file the real debugger's declared stop lies in (paths are canonical as given: its canonicalizer is the identity here). */
const STOP_FILE = '/repo/crates/types/src/levenshtein.rs'

/** The real debugger's one declared stop: line 18, reading the `report` local. */
const REPORT_STOP: CheckedRustStop = {
  index: 0,
  declaredPath: 'crates/types/src/levenshtein.rs',
  realPath: STOP_FILE,
  hash: 'a'.repeat(64),
  line: 18,
  column: 9,
  inspections: [{ path: 'report', mode: 'value', required: true }],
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

// protects=a private folder right after a line break and right after a tab in a captured value reaches rustTest.pause.facts and rustTest.captures[].facts hidden, with the line break and the tab still written as Rust escapes them: the run hands its root hider to the debugger, whose inspector hides the folders before it escapes; fails_when=the value is escaped before its folders are hidden (an escaped `\n` puts the letter `n` before the path, which no root pattern matches after), or the run keeps its hider to itself; no_claim=the debugger's own handing on of the hider (the next test)
test('a private folder right after a line break or a tab in a captured value reaches the run resource hidden', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = harnessWithPrivateRoots(workspace)
  await harness.run.prepare()

  // Act
  const facts = await inspectSource(
    `"found:\n${workspace.root}/crates/a\n\t/Users/learner/notes.txt"`,
    harness.debug.input?.hideRoots,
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
  const shown = '"found:\\n<workspace>/crates/a\\n\\t~/notes.txt"'
  assert.equal(projected.rustTest?.pause?.facts[0]?.display, shown)
  assert.equal(projected.rustTest?.captures[0]?.facts[0]?.display, shown)
})

// protects=the real debugger hands the root hider of its launch input to the inspector at a declared stop, so a captured String whose private folders follow a line break and a tab reaches the run hidden and escaped; fails_when=the debugger reads the frame's values without the hider, so the folders stay in full; no_claim=how lldb-dap's formatter writes a String (the fake answers it with real control characters, as the Cursor run showed)
test('the debugger hides private folders in a captured value with the hider of its launch input', async () => {
  // Arrange
  const fake = await fakeLldbEditor({
    scopes: LOCALS_SCOPE,
    variables: {
      1: [
        {
          name: 'report',
          value: '"found:\n/repo/crates/a\n\t/Users/learner/notes.txt"',
          type: 'alloc::string::String',
          variablesReference: 0,
        },
      ],
    },
  })
  // Left unannotated, so a probe field the debugger no longer reads does not stop this file from compiling.
  const dependencies = {
    canonicalizePath: async (path: string) => path,
    processProbe: {
      isProcessGone: () => true,
      readStart: async () => undefined,
      listChildren: async () => [],
    },
    launchTimeoutMs: 5_000,
  }
  const debug = new fake.debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    dependencies,
  )
  const captures: RustTestCapture[] = []
  const input: RustLldbLaunchInput = {
    runId: 'rust-run-1',
    workspace: '/repo',
    cwd: '/repo/crates/types',
    environment: { PATH: '/usr/bin:/bin' },
    adapterEnvironment: { PATH: '/usr/bin:/bin' },
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    executable: '/repo/target/debug/deps/fallow_types-1a2b3c',
    testName: RUST_TEST_NAME,
    stops: [REPORT_STOP],
    initCommands: [],
    citedSources: [],
    hideRoots: createRootHider({
      storage: [],
      workspace: '/repo',
      home: '/Users/learner',
    }),
    onOutput: () => undefined,
    onDeclaredStop: (_identity, capture) => captures.push(capture),
    onLearnerPause: () => undefined,
    onResumed: () => undefined,
    onEnded: () => undefined,
    onFailed: () => undefined,
  }
  await debug.launch(input, new AbortController().signal)
  const [dap] = fake.adapters
  assert.ok(dap, 'no lldb-dap was spawned')

  // Act
  dap.stop(
    {
      path: STOP_FILE,
      line: REPORT_STOP.line,
      column: 9,
      name: 'fallow_types::levenshtein::tests::closest_match_finds_typo',
    },
    'breakpoint',
    [dap.breakpointId(STOP_FILE, REPORT_STOP.line)],
  )
  await waitUntil(() => captures.length > 0, 'the declared stop was captured')

  // Assert
  assert.equal(
    captures[0]?.facts[0]?.display,
    '"found:\\n<workspace>/crates/a\\n\\t~/notes.txt"',
  )
})

// protects=a backslash a captured value holds reads doubled, so `\n` in a display is always a line break the value holds and `\\n` a backslash and an `n` (a lexer test's input), as Rust's own escaping writes them; fails_when=the backslash is left as it is, so both values read `\n`; no_claim=how lldb-dap's formatter writes a backslash (taken here as the raw character)
test('a backslash a captured value holds reads doubled, apart from a line break it holds', async () => {
  // Act
  const facts = await inspectSource('"a\\nb\nc"')

  // Assert
  assert.deepEqual(facts, [
    {
      path: 'source',
      mode: 'value',
      display: '"a\\\\nb\\nc"',
      type: 'alloc::string::String',
    },
  ])
})

// protects=a backslash in an output line reads doubled in rustTest.outputTail, so a written-out control character (`\u{1b}`) never reads like text the test printed; fails_when=the tail leaves a backslash as it is; no_claim=what the terminal shows (the test's own text, masked only)
test('a backslash in an output line reads doubled in the output tail', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output('wrote C:\\temp\\new and \\u{1b}\r\n')

  // Assert
  assert.deepEqual(harness.run.view().outputTail, [
    'wrote C:\\\\temp\\\\new and \\\\u{1b}',
  ])
})
