import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  RUST_TEST_END_FAILURE_CODES,
  RUST_TEST_FAILURE_REASONS,
} from '../constants'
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

// Value: protects=the README tells a learner what a Rust crate test run needs, compiles and runs, where it pauses, what it leaves alone, and what its Rust test replay records, saves and shows; fails_when=a later edit drops the prerequisites, the debug-information sentence, the pause rule, the recording, the run resource's history fields, save-node-learning or the replay's limits, states the three-level summary limit without its condition, or brings back the live-only sentence; no_claim=that the product does what the sentences say (rustTestService, rustTestServiceHistory, ownedRustTestRun and native checks)
test('the README describes what a Rust crate test run needs, compiles, pauses at, records and saves as a Rust test replay', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const missing = [
    '## Run a Rust crate test',
    // pregate-literal: API_VERSION=1.52 names API 1.52, the API that introduced the rust-test profile, which stays 1.52 after the current API moved on
    "The `rust-test` profile (Codebook 0.2.172.0, MCP API 1.52) compiles one test of the opened Cargo workspace and runs it under Codebook's own debugger",
    'since MCP API 1.53 Codebook records it, so the chat saves its explanation and you keep it as a Rust test replay',
    '- **What is recorded.** From before Cargo builds until the run ends, Codebook records the run in your learning storage',
    'every local of the stopped function as the debugger listed it, with the fields the declared values opened',
    'A function with more than 256 locals records none of them, a value longer than 4,096 characters reads `[value not shown: longer than 4,096 characters]`',
    "as a stop whose locals were listed but whose declared value's read did not answer in time does with `A declared value of this function was not read in time, so none of its locals were recorded.`",
    'of which only its error code and reason word are kept, never its message',
    'The history is sealed as soon as the test exits (the output terminal stays open), when the run fails or is stopped, and at the whole-run limit, where it ends as failed with `run-deadline` even when the test exits a moment later',
    'the run goes on unrecorded and `rustTest.history` reads `unavailable` with the cause',
    "reads `failed` (`HISTORY_SEAL_FAILED`) and never holds the run's stop or a new start",
    '`Recording finished · Save learning replay`',
    'Save on a test that exited asks nothing; it keeps the replay and closes the output terminal',
    'The chat saves its explanation of the recorded run through `codebook_explain_node_history`',
    "The run resource's `rustTest` block reads `history` (`recording`, `unavailable`, `failed` or `sealed`), `historyUri`, `historyIssue`, and once sealed `learningCoverage`, `learningMissing`, `captureMissing` and `materialRevision`",
    '`nextActions` offers `save-node-learning` while the explanation does not yet cover every reached stop and the end',
    'The Learning Library lists the run as a Rust test replay',
    'a failing test is complete too, because its failure is what was observed',
    'values were recorded for the stopped function only, so a caller frame shows none (`Values were recorded for the stopped function only.`); a value the chat did not declare shows its summary as the debugger wrote it during the run (nested at most three levels when Codebook could limit the formatters, see **Where it pauses**) and cannot be opened further (`Not opened during the run.`)',
    '- **Rust test replay**: the learning replay of a Rust crate test run',
    'Codebook contributes its own debug type, `codebook-lldb`, which works the same in VS Code, Cursor, Devin Desktop and Antigravity',
    'On macOS, Developer Mode must be on (`DevToolsSecurity -status`)',
    'with the environment and working folder Cargo itself would give it',
    '`--config profile.test.package.<name>.debug=true`',
    'it pauses once, the first time the test reaches the line, and the stops are reached in the order the test executes them',
    'refuses the run with `breakpoint-unbound` before the test runs',
    'once the test ended, the run lists such a stop in `rustTest.stopsNotReached`',
    '**Restart** in the debug toolbar is refused',
    'and to 10 minutes in all with its build and its pauses',
    'records what Cargo would execute and executes nothing',
    '`.rs` and `.toml` files count as repository sources in every workspace',
    'the **Codebook · Test output** terminal on the left',
    'the run reads `learner-paused` and Codebook does not resume it',
    '`passed`, `failed`, `ignored`, or `unverified`',
    'A `launch.json` entry of type `codebook-lldb` is refused',
    "the debug session's configuration, which other extensions can read, names only the session",
    'Starting the debugger saves none of your modified editors',
    'goes to the Debug Console, not into a notification',
    'Secrets are masked there, also when the test prints one across two writes',
    'the terminal shows a word once a blank or a line break ends it, or once the test ends',
    'a token whose color changes partway through can show in the terminal (never in what the chat receives)',
    'a line longer than 4,096 characters reads `[line not shown: longer than 4,096 characters]`',
    'a line the run was stopped or failed in reads `[line not shown: unfinished when the run ended]`',
    'A colored output line that shows a secret reads `[masked]` as a whole',
    'a name that is a word of JavaScript (`export`, `import`, `class`) is an ordinary Rust name here',
    'the run goes on without the terminal: its events name the cause',
    'a stop whose variables the debugger does not list within 20 seconds is no failure: it reads as reached with its values unavailable',
    "Codebook limits how deeply the toolchain's formatters nest a struct's summary to three levels, when those formatters load and include the function it limits (`lldb_providers.aggregate_field_summary`)",
    "When the formatters do not load, or the toolchain's formatters have no such function, a summary reads as the debugger writes it, with no limit.",
    'A line holds one stop: two declared stops on one line of a file',
    'names the system error code (for example `EACCES`) and no path',
    'If you continue or step from a pause before Codebook has read it, Codebook reports nothing of that pause',
    'is refused the same way, naming every stop: activate them and start again',
    'the start is refused (`RUST_TEST_SOURCE_REFUSED`, `harness-false`) before anything of that target is built or run',
    'a captured string shows its line breaks and tabs as Rust writes them',
    '`rustTest.cleanupUnconfirmable` names the test binary by its path so you can look for it',
    "`cleanupConfirmed: true` covers the test, `lldb-dap` and the run's Cargo commands",
    'a new run can start once the run is released, which the run resource shows',
    'a declared `target` when the test file is the root file of another target (`target-not-found` with `details.path`)',
    'says the check is still running and names no version',
  ].filter((phrase) => !readme.includes(phrase))
  // Assert
  assert.deepEqual(missing, [])
  assert.equal(readme.includes('saves no learning replay'), false)
  assert.equal(readme.includes('Saving the run as a learning replay'), false)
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

// Value: protects=the help a chat reads before a rust-test start says how stops bind and pause and that the run is saved as a Rust test replay, and the RUST_TEST_FAILED recovery the run resource serves says that a run-deadline run's history is kept and explained, in words that never name an internal work item; fails_when=the help loses a stop rule, the help or the recovery still says nothing is saved, or a cycle or part name leaks into text a learner's chat quotes
test('the rust-test help states the stop rules and the saved replay without naming internal work items', () => {
  // Arrange / Act
  const help = rustTestHelp()
  const text = JSON.stringify(help)
  // Assert
  assert.equal(help.stops.length, 9)
  assert.match(
    help.stops[1] ?? '',
    /^Each stop pauses once, the first time the test reaches its line/,
  )
  assert.match(
    help.stops[2] ?? '',
    /reached in the order the test executes them, which can differ from the declared order/,
  )
  assert.match(help.stops[3] ?? '', /"breakpoint-unbound"/)
  assert.match(
    help.stops[4] ?? '',
    /`rustTest\.stopsNotReached` lists such a stop by its index/,
  )
  assert.equal(help.limits.runTimeoutMs, 600_000)
  assert.equal(
    help.limits.recording,
    'Saved as a Rust test replay since API 1.53 (see save), with no application video; values are recorded for the stopped function only.',
  )
  assert.doesNotMatch(text, /Nothing is saved|live only: this version/)
  assert.equal(help.anchors.RUST_TEST_FAILED, ERROR_RECOVERY.RUST_TEST_FAILED)
  // The run resource serves this recovery as error.recovery, so its run-deadline clause names the history the deadline seals.
  assert.ok(
    ERROR_RECOVERY.RUST_TEST_FAILED.includes(
      "run-deadline means the run reached its whole-run limit before the test exited; Codebook ends the test and the debugger, and the run's history, when one records, ends as failed with run-deadline and its explanation is saved as codebook://help/rust-test (section save) says.",
    ),
  )
  assert.doesNotMatch(
    ERROR_RECOVERY.RUST_TEST_FAILED,
    /nothing (?:was|is) saved/i,
  )
  assert.doesNotMatch(text, /Cycle \d|Part 2|rust-tests\.v1/)
  // A run whose output terminal could not be placed says so only in its events: the help sends the chat there.
  assert.match(
    help.walkthrough[2] ?? '',
    /an event of type `node-server\.output-surface-unavailable` means the \*\*Codebook · Test output\*\* terminal could not be placed/,
  )
})

// Value: protects=the rules a real chat run showed are stated where the chat and the learner read them: explain a stop before continuing, cite each stop's code in the article, a name bound twice reads unavailable, and that a `harness = false` target is refused and not retried; and the learner reads that the macOS library path reaches the test through a recorder the repository's `rustc` builds, and the chat what a recorder compile failure asks; and that the three-level summary limit holds only when the toolchain's formatters load and include the function Codebook limits; fails_when=one of those sentences leaves the help, the skill reference, the recovery text or the README; no_claim=that a chat follows them (the native checks show that)
test('the help, the skill reference and the README state the stop rules, how the macOS library path is recorded and the harness = false refusal', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const reference = await readPackaged(
    'skills',
    'codebook',
    'references',
    'test-extension-script-runs.md',
  )
  const help = rustTestHelp()
  // Act
  const missing = [
    {
      where: 'help',
      text: help.walkthrough[3] ?? '',
      phrase:
        'explain the stop in the chat from those facts before you continue',
    },
    {
      where: 'help',
      text: help.walkthrough[1] ?? '',
      phrase:
        "Every stop's line must lie inside the lines its article anchor cites",
    },
    {
      where: 'help',
      text: help.stops.join('\n'),
      phrase: 'Require a name the function binds once',
    },
    {
      where: 'help',
      text: help.stops.join('\n'),
      phrase:
        "When the toolchain's formatters load and include the function Codebook limits (`lldb_providers.aggregate_field_summary`), Codebook limits how deeply they nest a struct's summary",
    },
    {
      where: 'help',
      text: help.stops.join('\n'),
      phrase:
        'otherwise a summary reads as the debugger writes it, with no limit',
    },
    {
      where: 'help',
      text: help.stops.join('\n'),
      phrase:
        'a name whose last word is `token`, `tokens`, `secret`, `password`, `cookie`, `session` or `credential` reads `[masked]` whatever it holds',
    },
    {
      where: 'help',
      text: help.walkthrough[1] ?? '',
      phrase: 'do not run Cargo yourself to list tests',
    },
    {
      where: 'reference',
      text: reference,
      phrase:
        'do not run Cargo yourself to list or build tests, which compiles the workspace a second time outside Codebook',
    },
    {
      where: 'README',
      text: readme,
      phrase:
        "reads `[masked]` to the chat whatever it holds, a lexer's `tokens` count included, while the editor's own Variables view still shows it to you",
    },
    {
      where: 'recovery',
      text: ERROR_RECOVERY.RUST_TEST_BUILD_FAILED,
      phrase:
        "environment-capture-failed means Codebook could not compile its small environment recorder with the workspace's `rustc` (details.step recorder-compile: the test did not run and Cargo was not started for it",
    },
    {
      where: 'reference',
      text: reference,
      phrase: 'explain in chat from `rustTest.pause.facts` before you continue',
    },
    {
      where: 'reference',
      text: reference,
      phrase:
        "a stop's line must lie inside the lines its own article anchor cites",
    },
    {
      where: 'README',
      text: readme,
      phrase:
        'Because your own toolchain built the recorder, macOS gives it the dynamic library path Cargo sets (`DYLD_FALLBACK_LIBRARY_PATH`), which System Integrity Protection hides from the system',
    },
    {
      where: 'README',
      text: readme,
      phrase:
        'A name the function binds more than once (`let input = input.trim();`) reads unavailable to the chat',
    },
    {
      where: 'README',
      text: readme,
      phrase:
        "the `cargo` and `rustc` versions it lists are your default toolchain's",
    },
    {
      where: 'help',
      text: help.limits.notRun,
      phrase:
        "A test target that sets `harness = false` in its package's `Cargo.toml` runs its own `main` instead of libtest",
    },
    {
      where: 'reference',
      text: reference,
      phrase:
        "Neither does a test target that sets `harness = false` in its package's `Cargo.toml`",
    },
  ]
    .filter(({ text, phrase }) => !text.includes(phrase))
    .map(({ where, phrase }) => `${where}: ${phrase}`)
  // Assert
  assert.deepEqual(missing, [])
})

/** The compiled modules of the Rust test run, whose `details.reason` words the recovery texts name. */
const RUST_RUN_MODULES = [
  'lldbDebugAdapter.js',
  'vscodeRustLldbDebugger.js',
  'ownedRustTestRun.js',
  'utils/planRustTestExecution.js',
  'utils/buildRustTestBinary.js',
  'utils/captureRustTestEnvironment.js',
  'utils/resolveRustToolchain.js',
  'utils/runRustCommand.js',
]

/**
 * Reads the reason words a recovery text lists in its `(details.reason: a, b, or c)` clause.
 * @param recovery - One `ERROR_RECOVERY` text of a rust-test code.
 * @returns The listed words, in the text's order; none for a text without the clause.
 * @example reasonWordsOf('… (details.reason: timeout, or cancelled). …') // => ['timeout', 'cancelled']
 */
function reasonWordsOf(recovery: string): string[] {
  const clause = /\(details\.reason: ([^)]+)\)/.exec(recovery)?.[1] ?? ''
  return clause
    .split(/,\s*(?:or\s+)?/)
    .map((word) => word.trim())
    .filter((word) => word.length > 0)
}

// Value: protects=a chat that reads a recovery text is told only reason words a Rust run can really report, every reason a Rust run module writes as `reason: '…'` has its recovery sentence, and a Rust test history keeps exactly those words and codes of a failure (so a failure's reason is never dropped from the replay, and nothing else reaches it); fails_when=a recovery keeps a word no module produces (as `cargo-manifest-missing` once did), a module gains a `reason` literal no recovery names, or RUST_TEST_FAILURE_REASONS or RUST_TEST_END_FAILURE_CODES drifts from the words and codes the recoveries name; no_claim=reasons a module passes through a helper's argument instead of a `reason:` literal (the first direction still catches a word nothing produces)
test('the rust-test recovery texts name exactly reason words the run modules produce', async () => {
  // Arrange
  const moduleTexts = await Promise.all(
    RUST_RUN_MODULES.map((file) =>
      readFile(join(__dirname, '..', file), 'utf8'),
    ),
  )
  const serviceText = await readFile(
    join(__dirname, '..', 'service.js'),
    'utf8',
  )
  const producedText = [...moduleTexts, serviceText].join('\n')
  const recoveries = [
    ERROR_RECOVERY.RUST_TEST_SOURCE_REFUSED,
    ERROR_RECOVERY.RUST_TEST_BUILD_FAILED,
    ERROR_RECOVERY.RUST_TEST_NOT_FOUND,
    ERROR_RECOVERY.RUST_TEST_FAILED,
  ]
  const namedWords = new Set(recoveries.flatMap(reasonWordsOf))

  // Act
  const namedButNeverProduced = [...namedWords].filter(
    (word) => !producedText.includes(`'${word}'`),
  )
  const producedButNeverNamed = [
    ...new Set(
      moduleTexts.flatMap((text) =>
        [...text.matchAll(/\breason: '([a-z]+(?:-[a-z]+)*)'/g)].map(
          (match) => match[1] ?? '',
        ),
      ),
    ),
  ].filter((word) => !namedWords.has(word))

  // Assert
  assert.equal(namedWords.size, 27)
  assert.deepEqual(namedButNeverProduced, [])
  assert.deepEqual(producedButNeverNamed, [])
  assert.deepEqual(
    [...RUST_TEST_FAILURE_REASONS].sort(),
    [...namedWords].sort(),
  )
  assert.deepEqual(
    [...RUST_TEST_END_FAILURE_CODES],
    Object.keys(ERROR_RECOVERY).filter((code) => code.startsWith('RUST_TEST_')),
  )
})
