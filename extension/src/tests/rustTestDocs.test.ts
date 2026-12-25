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
    // pregate-literal: API_VERSION=1.53 names API 1.53, the API that added Rust test replays, which stays 1.53 after the current API moved on
    'since MCP API 1.53 Codebook records it, so the chat saves its explanation and you keep it as a Rust test replay',
    '- **What is recorded.** From before Cargo builds until the run ends, Codebook records the run in your learning storage',
    'every local of the stopped function as the debugger listed it, with the fields the declared values opened',
    'A function with more than 256 locals records none of them and leaves the replay partial with `This function had more than 256 locals, so none were recorded.`, a value longer than 4,096 characters reads `[value not shown: longer than 4,096 characters]`',
    "as a stop whose locals were listed but whose declared value's read did not answer in time does with `A declared value of this function was not read in time, so none of its locals were recorded.`",
    "When another stack frame is selected while Codebook reads a stop's locals, Codebook records none of that stop's values (leaving the live values unavailable and the replay partial with `Another stack frame was selected while reading the locals of this function, so none were recorded.`) rather than recording the other frame's locals.",
    'of which only its error code and reason word are kept, never its message',
    'The history is sealed as soon as the test exits (the output terminal stays open), when the run fails or is stopped, and at the whole-run limit, where it ends as failed with `run-deadline` even when the test exits a moment later',
    'When storage is unavailable or full as the run starts, the run goes on unrecorded and `rustTest.history` reads `unavailable` with the cause',
    "reads `failed` (`HISTORY_SEAL_FAILED`) and never holds the run's stop or a new start",
    '`Recording finished · Save learning replay`',
    'Save on a test that exited asks nothing; it keeps the replay, and the output terminal stays',
    'The chat saves its explanation of the recorded run through `codebook_explain_node_history`',
    "The run resource's `rustTest` block reads `history` (`recording`, `unavailable`, `failed` or `sealed`), `historyUri`, `historyIssue`, and once sealed `learningCoverage`, `learningMissing`, `captureMissing` and `materialRevision`",
    '`nextActions` offers `save-node-learning` while the explanation does not yet cover every reached stop and the end',
    'The Learning Library lists the run as a Rust test replay',
    'a failing test is complete too, because its failure is what was observed',
    'values were recorded for the stopped function only, so a caller frame shows none (`Values were recorded for the stopped function only.`); a value the chat did not declare shows its summary as the debugger wrote it during the run (nested at most three levels when the formatters load and their `lldb_providers.aggregate_field_summary` is a generator function, see **Where it pauses**) and cannot be opened further (`Not opened during the run.`)',
    '- **Rust test replay**: the learning replay of a Rust crate test run',
    'Codebook contributes its own debug type, `codebook-lldb`, which works the same in VS Code, Cursor, Devin Desktop and Antigravity',
    'On macOS, Developer Mode must be on (`DevToolsSecurity -status`)',
    'with the environment and working folder Cargo itself would give it',
    '`--config profile.test.package.<name>.debug=true`',
    'it pauses once, the first time the test reaches the line, and the stops are reached in the order the test executes them',
    'refuses the run with `breakpoint-unbound` before the test runs',
    'once the test ended, the run lists such a stop in `rustTest.stopsNotReached`',
    '**Restart** in the debug toolbar is refused',
    'and to 30 minutes in all with its build and its pauses',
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
    "Codebook limits how deeply the toolchain's formatters nest a struct's summary to three levels, when the formatters load and their `lldb_providers.aggregate_field_summary` is a generator function",
    'Otherwise (the formatters do not load, they have no such function, or it is no generator function), a summary reads as the debugger writes it, with no limit.',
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
  assert.equal(help.stops.length, 10)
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
  assert.equal(help.limits.buildTimeoutMs, 1_200_000)
  assert.equal(help.limits.buildSilenceTimeoutMs, 300_000)
  assert.equal(help.limits.runTimeoutMs, 1_800_000)
  assert.equal(
    help.limits.recording,
    // pregate-literal: API_VERSION=1.53 names API 1.53, the API that added Rust test replays, which stays 1.53 after the current API moved on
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

// Value: protects=the rules a real chat run showed are stated where the chat and the learner read them: explain a stop before continuing, cite each stop's code in the article, of a name bound twice the binding made last before the stop is read, and that a `harness = false` target is refused and not retried; and the learner reads that the macOS library path reaches the test through a recorder the repository's `rustc` builds, and the chat what a recorder compile failure asks; and that the three-level summary limit holds only when the toolchain's formatters load and their `aggregate_field_summary` is a generator function; fails_when=one of those sentences leaves the help, the skill reference, the recovery text or the README; no_claim=that a chat follows them (the native checks show that)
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
      phrase: 'Codebook gives the binding made last before the stopped line',
    },
    {
      where: 'help',
      text: help.stops.join('\n'),
      phrase:
        "Codebook limits how deeply the toolchain's formatters nest a struct's summary when the formatters load and their `lldb_providers.aggregate_field_summary` is a generator function",
    },
    {
      where: 'help',
      text: help.stops.join('\n'),
      phrase:
        'otherwise (the formatters do not load, they have no such function, or it is no generator function) a summary reads as the debugger writes it, with no limit',
    },
    {
      where: 'help',
      text: help.stops.join('\n'),
      phrase:
        "by the names the **Masked values** section of Codebook's README lists for every run (for example a name whose last word is `token`, `tokens`, `password` or `session`, or `api_key`): it reads `[masked]` whatever it holds",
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
        'Of a name the function binds more than once (`let input = input.trim();`) the chat gets the binding made last before the stopped line',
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
  'ownedLldbRunBase.js',
  'ownedRustRunBase.js',
  'ownedRustTestRun.js',
  'utils/planRustTestExecution.js',
  'utils/buildRustTestBinary.js',
  'utils/resolveCargoFolder.js',
  'utils/assertStopDependenciesCompiled.js',
  'utils/rustCargoShared.js',
  'utils/rustFileOwners.js',
  'utils/captureRustTestEnvironment.js',
  'utils/resolveRustToolchain.js',
  'utils/runRustCommand.js',
  'utils/rustRunShared.js',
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
  assert.equal(namedWords.size, 29)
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

/**
 * Reads one bullet of the README's "Run a Rust crate test" section by its bold title, so a pin checks the sentence where a learner reads it and not a same-named bullet of another profile (the script section has a **Where it pauses** and a **How it ends** too).
 * @param readme - The packaged README's text.
 * @param title - The bullet's bold title without its closing period.
 * @returns The bullet's line; an empty string when the section has no such bullet.
 * @example rustBullet(readme, 'How it ends').startsWith('- **How it ends.**') // => true
 */
function rustBullet(readme: string, title: string): string {
  const section = readme.slice(readme.indexOf('## Run a Rust crate test'))
  const sectionEnd = section.indexOf('\n## ', 1)
  const lines = (
    sectionEnd === -1 ? section : section.slice(0, sectionEnd)
  ).split('\n')
  return (
    lines.find(
      (line) =>
        line.startsWith(`- **${title}.**`) ||
        line.startsWith(`- **${title}** `),
    ) ?? ''
  )
}

// Value: protects=the three-level summary limit is stated with the one condition the bound checks (the formatters load and their aggregate_field_summary is a generator function, RUST_SUMMARY_BOUND_SOURCE), in the same words wherever a learner or a chat reads it; fails_when=one place still names only the function's presence, drops the generator condition, or words it differently from the others; no_claim=that the bound leaves a non-generator function alone (rustSummaryBound.test.ts)
test('the README and the help state the three-level summary limit with the same condition the bound checks', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const helpStops = rustTestHelp().stops.join('\n')
  const condition =
    'when the formatters load and their `lldb_providers.aggregate_field_summary` is a generator function'
  const otherwise =
    '(the formatters do not load, they have no such function, or it is no generator function)'

  // Act
  const places = {
    whereItPauses: rustBullet(readme, 'Where it pauses'),
    readingAReplay: rustBullet(readme, 'Reading a Rust test replay'),
    helpStops,
  }
  const withoutCondition = Object.entries(places)
    .filter(([, text]) => !text.includes(condition))
    .map(([where]) => where)

  // Assert
  assert.deepEqual(withoutCondition, [])
  assert.equal(places.whereItPauses.includes(otherwise), true)
  assert.equal(places.helpStops.includes(otherwise), true)
  assert.doesNotMatch(
    readme,
    /include the function it limits|when Codebook could limit the formatters/,
  )
  assert.doesNotMatch(helpStops, /include the function Codebook limits/)
})

// Value: protects=the learner and the chat read that the history keeps each output line judged as the chat's output tail judges it, but without the tail's escaping (createRustOutputTail hands onJudgedLine the line before formatRustTextForChat); fails_when=a sentence says again that the history keeps the line as the chat receives it, or drops what is the same or what differs; no_claim=what the writer stores (ownedRustTestRunHistory tests)
test('the README and the help say a recorded output line is judged as for the chat but kept without the chat escaping', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const help = rustTestHelp()

  // Act
  const missing = [
    {
      where: 'README What is recorded',
      text: rustBullet(readme, 'What is recorded'),
      phrase:
        "each output line the test wrote, judged as for the chat (secrets masked, your private folders hidden, color and other terminal sequences left out, and the same `[masked]` and `[line not shown: …]` lines) but without the chat's escaping, so a backslash, a control character or a text-direction mark is kept as the test wrote it",
    },
    {
      where: 'help save.recorded',
      text: help.save.recorded[1] ?? '',
      phrase:
        "judged as the chat's output tail judges it (secrets masked, private folders hidden, color and other terminal sequences left out, the same `[masked]` and `[line not shown: …]` lines) but without the tail's escaping and its `[stderr] ` mark: a backslash, a control character or a text-direction mark is kept as the test wrote it, and each line keeps its channel.",
    },
  ]
    .filter(({ text, phrase }) => !text.includes(phrase))
    .map(({ where }) => where)

  // Assert
  assert.deepEqual(missing, [])
  assert.equal(
    readme.includes('as the chat receives it (secrets masked'),
    false,
  )
  assert.equal(
    JSON.stringify(help).includes("as the chat's output tail reads it"),
    false,
  )
})

// Value: protects=the learner, the chat and the schema's reader know that the target entry's cargo and rustc versions are the default toolchain's, from the probe codebook_status reports, which runs in a temporary folder outside the repository (probeRustToolchain), also where rust-toolchain.toml pins another toolchain; fails_when=a sentence says again that they are the versions of the tools the run started; no_claim=which versions the probe reads (resolveRustToolchain tests)
test('the README, the help and the history schema say the recorded cargo and rustc versions are the default toolchain', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const schema = await readPackaged('src', 'rustTestHistorySchemas.ts')
  const help = rustTestHelp()

  // Act
  const missing = [
    {
      where: 'README What is recorded',
      text: rustBullet(readme, 'What is recorded'),
      phrase:
        "what Cargo resolved (the package and the target) and the versions of `cargo`, `rustc` and `lldb-dap` as `codebook_status` lists them (for `cargo` and `rustc` your default toolchain's, also when the repository pins another one for its own builds)",
    },
    {
      where: 'help save.recorded',
      text: help.save.recorded[0] ?? '',
      phrase:
        "the versions of `cargo`, `rustc` and `lldb-dap` as `codebook_status` lists them (for `cargo` and `rustc` the default toolchain's, also when the repository pins another one).",
    },
    {
      where: 'schema target entry',
      text: schema,
      phrase:
        "The versions are those read by the toolchain probe that `codebook_status` reports ({@link probeRustToolchain}), which runs outside the repository: `cargoVersion` and `rustcVersion` name the default toolchain's, also where the repository pins another toolchain for its builds.",
    },
  ]
    .filter(({ text, phrase }) => !text.includes(phrase))
    .map(({ where }) => where)

  // Assert
  assert.deepEqual(missing, [])
  assert.equal(
    readme.includes('the versions of the tools the run started'),
    false,
  )
  assert.equal(
    JSON.stringify(help).includes('the versions of the tools the run started'),
    false,
  )
})

// Value: protects=the learner reads that a stop in a function with more than 256 locals records none of them and leaves the replay partial, in What is recorded and in the list of what makes a replay partial (buildRustStopSnapshot's too-many sentence, which the evaluator counts as a missing snapshot); fails_when=the README names the 256 limit without its sentence or its partial replay, or the partial list leaves it out; no_claim=that the snapshot says so (rustStopSnapshot tests)
test('the README says a stop in a function with more than 256 locals leaves the Rust test replay partial', async () => {
  // Arrange
  const readme = await readPackaged('README.md')

  // Act
  const recorded = rustBullet(readme, 'What is recorded')
  const save = rustBullet(readme, 'Save it as a Rust test replay')

  // Assert
  assert.equal(
    recorded.includes(
      'A function with more than 256 locals records none of them and leaves the replay partial with `This function had more than 256 locals, so none were recorded.`',
    ),
    true,
  )
  assert.equal(
    save.includes(
      'a stop whose values the debugger did not list in time or whose function had more than 256 locals, a value it could not read',
    ),
    true,
  )
})

// Value: protects=the learner reads that storage unavailable or full when the run starts reads unavailable, while a write that fails or the size limit later in the run seals the history partial with its reason and shows partial states in the status bar (projectNodeServerHistory, describeExtensionStatus); fails_when=the README says again that a full store always reads unavailable, drops the partial seal and its two codes, or drops the partial status-bar labels; no_claim=that the writer seals so (rustTestHistory and rustTestLearningSave tests)
test('the README tells storage unavailable at the start from a write that fails during the run', async () => {
  // Arrange
  const readme = await readPackaged('README.md')

  // Act
  const recorded = rustBullet(readme, 'What is recorded')
  const statusBar = rustBullet(readme, 'The status bar')

  // Assert
  assert.equal(
    recorded.includes(
      'When storage is unavailable or full as the run starts, the run goes on unrecorded and `rustTest.history` reads `unavailable` with the cause; when a write fails or the history reaches its size limit later in the run (a disk that fills, for example), the run goes on and the history, which keeps what it recorded until then, is sealed partial with that reason (`RUST_TEST_HISTORY_APPEND_FAILED` or `RUST_TEST_HISTORY_SIZE_LIMIT`)',
    ),
    true,
  )
  assert.equal(
    recorded.includes('When storage is unavailable or full, the run'),
    false,
  )
  assert.equal(
    statusBar.includes(
      'or `Learning replay will be partial` when a write fails during the run',
    ),
    true,
  )
  assert.equal(
    statusBar.includes(
      '`Learning saved · Open replay` or `Learning partially saved · Open replay` after the save',
    ),
    true,
  )
})

// Value: protects=the learner reads which runs leave no history by the writer's own rule (RUST_TEST_RULE_PROFILE.holdsNothingToReplay: no stop and no observed result, which only the test's output or its exit gives), so a run refused after Cargo resolved its target is not expected in the Learning Library; fails_when=the README says again that only a run that failed before anything was recorded leaves nothing; no_claim=that the seal removes such a folder (rustTestServiceHistory tests)
test('the README states which Rust test runs leave no history, by the rule the history writer applies', async () => {
  // Arrange
  const readme = await readPackaged('README.md')

  // Act
  const recorded = rustBullet(readme, 'What is recorded')

  // Assert
  assert.equal(
    recorded.includes(
      'A run that recorded no stop, no output line of the test and no exit of the test leaves nothing, whatever ended it: a build error, `breakpoint-unbound`, `binary-changed` or a launch that failed, for example.',
    ),
    true,
  )
  assert.equal(
    recorded.includes('A run that failed before anything was recorded'),
    false,
  )
})

// Value: protects=the learner and the chat are pointed to the whole list of names whose values read [masked] (isSecretName, which the README's Masked values section states), not told seven words that leave out `api_key`, `pwd` or `jwt`; fails_when=the Rust section or the help names the seven words again as if they were the list; no_claim=which names isSecretName masks (secret name tests)
test('the README and the help point to the Masked values list for the names a Rust run masks', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const maskedByName = rustTestHelp().stops[9] ?? ''
  const sevenWords =
    '`token`, `tokens`, `secret`, `password`, `cookie`, `session` or `credential`'

  // Act
  const whatYouSee = rustBullet(readme, 'What you see')

  // Assert
  assert.equal(
    whatYouSee.includes(
      'A value is masked by its name as well: one with a name that the **Masked by name** list of [Masked values](#masked-values) covers reads `[masked]` to the chat whatever it holds',
    ),
    true,
  )
  assert.equal(
    maskedByName.includes(
      "A value is masked by its name too, by the names the **Masked values** section of Codebook's README lists for every run",
    ),
    true,
  )
  assert.equal(whatYouSee.includes(sevenWords), false)
  assert.equal(maskedByName.includes(sevenWords), false)
})

// Value: protects=the chat tells the learner that continuing a stop whose values were not listed in time can still fail the run, because a continue the debugger does not acknowledge within RUST_LLDB_CONTINUE_ACK_TIMEOUT_MS fails it with pause-failed (VscodeRustLldbDebugger.sendContinue); fails_when=the help or RUST_TEST_FAILED recovery says again to continue as usual; no_claim=that the debugger queues the continue (native check, Issue 443 Task 4b)
test('the help and recovery say a continue after a stop whose values were not listed in time can still fail the run', () => {
  // Arrange / Act
  const requireValue = rustTestHelp().stops[7] ?? ''
  const recovery = ERROR_RECOVERY.RUST_TEST_FAILED

  // Assert
  assert.equal(
    requireValue.includes(
      'explain the line without values, then continue. The debugger may still be answering the variables read when the continue arrives: a continue it does not acknowledge within 10 seconds still fails the run (`RUST_TEST_FAILED` with `details.reason: "pause-failed"`).',
    ),
    true,
  )
  assert.equal(requireValue.includes('continue as usual'), false)
  assert.equal(
    recovery.includes(
      'explain what the paused line does without values, then continue (the debugger may still be answering the variables read when the continue arrives: a continue it does not acknowledge within 10 seconds still fails the run with pause-failed).',
    ),
    true,
  )
  assert.equal(recovery.includes('continue as usual'), false)
})

// Value: protects=a client author reading the current API's note learns the rust-test answers the version changed, not only its additions: harness-false and manifest-unreadable under RUST_TEST_SOURCE_REFUSED, a variables timeout published with unavailableReason where it failed the run, the environment recorder's details.step words and binary-changed's new occasions (the diff of errors.ts in the range); fails_when=the note again lists only the replay additions; no_claim=that the code answers so (rustHarnessRefusal, rustLaunchAndPause and rustEnvironmentRecorder tests)
test('the current API note names the rust-test answers the version changed', async () => {
  // Arrange
  const constants = await readPackaged('src', 'constants.ts')

  // Act
  const missing = [
    "It also changes these `rust-test` answers: a test target that sets `harness = false` in its package's `Cargo.toml` is refused with `RUST_TEST_SOURCE_REFUSED` and `details.reason` `harness-false` before anything of it is built or run",
    'is refused the same way with `manifest-unreadable`',
    'a stop whose variables the debugger does not list within 20 s is published with its values unavailable and `rustTest.pause.unavailableReason`',
    'while a stack the debugger does not give within 20 s still fails it that way',
    "`RUST_TEST_BUILD_FAILED` with `environment-capture-failed` names `details.step` `recorder-compile` when Codebook's environment recorder did not compile and `private-folder` when its folder in Cargo's target directory could not be created",
    '`RUST_TEST_FAILED` with `binary-changed` also comes when the test binary changed while Codebook hashed it, or after the debugger started and before the test was let start.',
  ].filter((phrase) => !constants.includes(phrase))

  // Assert
  assert.deepEqual(missing, [])
})

// Value: protects=the owner decision of Issue 443 that the verdict's limit is stated: libtest's header, the test's status line, the summary and the exit code must agree (parseRustTestOutput), so a test that prints those lines itself and exits 0 can read passed; fails_when=the How it ends bullet loses that sentence; no_claim=how the parser judges such output (parseRustTestOutput tests)
test('the README states that a test printing libtest lines itself and exiting with code 0 can still read passed', async () => {
  // Arrange
  const readme = await readPackaged('README.md')

  // Act
  const howItEnds = rustBullet(readme, 'How it ends')

  // Assert
  assert.equal(
    howItEnds.includes(
      "The verdict needs libtest's header, the test's status line, the summary and the exit code to agree; a test body that prints those lines itself and ends its own process with code 0 can still read `passed`.",
    ),
    true,
  )
})

// Value: protects=the chat and client authors do not doubt a saved Rust test replay when studyOutcome and recordedStudyOutcome read pending while open or not-demonstrated after codebook_stop (service.ts rustTestMaterial writes no study file); fails_when=the help save route or the README drops that note or stops naming rustTest.history, rustTest.learningCoverage and rustTest.captureMissing as the replay status fields; no_claim=the service's projection values (rustTestServiceHistory tests)
test('the help and the README say studyOutcome and recordedStudyOutcome never read demonstrated for a Rust test run', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const route = rustTestHelp().save.route

  // Act
  const saveBullet = rustBullet(readme, 'Save it as a Rust test replay')

  // Assert
  assert.equal(
    route.includes(
      "A Rust test run writes no study file, so the run resource's studyOutcome and recordedStudyOutcome never read demonstrated for it (pending while the run is open, not-demonstrated once it is stopped or failed): read whether its replay is kept from rustTest.history (sealed) with rustTest.learningCoverage and rustTest.captureMissing, not from those two fields.",
    ),
    true,
  )
  assert.equal(
    saveBullet.includes(
      "A Rust test run writes no study file, so the run resource's `studyOutcome` and `recordedStudyOutcome` never read `demonstrated` (`pending` while the run is open, `not-demonstrated` once it is stopped or failed): whether the replay is kept is read from `rustTest.history` (`sealed`), `rustTest.learningCoverage` and `rustTest.captureMissing`.",
    ),
    true,
  )
})

// Value: protects=the README, help and error recovery all state the post-build Cargo.toml harness recheck, the binary hash check before --list, Rust tuple/sequence secret masking, and the 4,096 code-unit escape-sequence retention cap; fails_when=any of those sentences drifts or disappears from the packaged README, rustTestHelp or ERROR_RECOVERY; no_claim=the runtime behavior itself (rustHarnessRefusal, inspectRustVariables, outputRedactorSequences tests)
test('the README, help and recovery state the post-build harness recheck, tuple masking and escape-sequence retention cap', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const help = rustTestHelp()

  // Act
  const whatRuns = rustBullet(readme, 'What runs')
  const whatYouSee = rustBullet(readme, 'What you see')

  // Assert
  assert.equal(
    whatRuns.includes(
      'Codebook checks that `Cargo.toml` again after the build and after the environment capture, and checks the compiled binary\'s hash before `--list`, so a manifest or binary changed during preparation never runs a custom `main` (a manifest refusal after the build carries `details.sideEffects: "partial"` because the target was built, though nothing of it ran).',
    ),
    true,
  )
  assert.equal(
    help.limits.notRun.includes(
      'Codebook checks that `Cargo.toml` again after the build and after the environment capture, and checks the compiled binary\'s hash before `--list`; a manifest refusal after the build carries `details.sideEffects: "partial"` (the target was built; nothing of it was run).',
    ),
    true,
  )
  assert.equal(
    ERROR_RECOVERY.RUST_TEST_SOURCE_REFUSED.includes(
      'when details.sideEffects is partial the manifest changed after planning so the target was built and nothing of it was run',
    ),
    true,
  )
  assert.equal(
    whatYouSee.includes(
      'A Rust tuple or sequence summary that pairs a quoted secret name with another element (for example `("api_key", value)`) reads `[masked]` whole, and in its opened fields every sibling positional field beside that secret name reads `[masked]`.',
    ),
    true,
  )
  assert.equal(
    readme.includes(
      'When a write or the 8 KiB limit cuts an unfinished terminal escape sequence longer than 4,096 code units, the redactor keeps at most 4,096 code units before the cut (up to 4,112 across the 8 KiB overflow carry), including the introducer, and drops the characters between the introducer and that tail.',
    ),
    true,
  )
})
