import { z } from 'zod'

import {
  API_VERSION,
  CONFIGURED_OBSERVATION_LIMIT,
  OPEN_SAVED_REPLAY_HELP,
  RUST_TEST_API,
  RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
  RUST_TEST_HISTORY_API,
  RUST_TEST_PROFILE,
  RUST_TEST_RUN_TIMEOUT_MS,
  RUST_BUILD_SILENCE_TIMEOUT_MS,
  RUST_BUILD_TIMEOUT_MS,
  RUST_CARGO_OPTIONS_API,
  RUST_WHOLE_RUN_TIMEOUT_MS,
} from './constants'
import { ERROR_RECOVERY } from './errors'
import { rustCargoHelp } from './rustCargoHelp'
import { rustTestConfigSchema } from './rustTestConfigSchemas'
import { citableEventsHelp } from './utils/citableEventsHelp'

/**
 * Builds the `save` section of `codebook://help/rust-test`: what a Rust test replay records, when it is complete or partial and why, what its replay shows, and the route that saves the chat's explanation through `codebook_explain_node_history`.
 * Called by {@link rustTestHelp}; kept in the style of the script save help.
 * @returns The JSON-serializable section.
 * @example rustTestSaveHelp().example.tool // => 'codebook_explain_node_history'
 */
function rustTestSaveHelp() {
  return {
    summary:
      'A rust-test run is saved as a Rust test replay: Codebook records it from before Cargo builds until the run ends and seals the history then, the chat saves the question, summary and sequence of its explanation through codebook_explain_node_history, and the learner keeps the replay with Save learning replay. Opening the replay never builds or runs the test again.',
    requires: `codebook_status reports API ${RUST_TEST_HISTORY_API} or later (compare the number after the dot as a whole number); on API ${RUST_TEST_API} a Rust test is explained live only and nothing of it is saved.`,
    recorded: [
      "What Cargo resolved: the package and target it built; and the versions of `cargo`, `rustc` and `lldb-dap` as `codebook_status` lists them (for `cargo` and `rustc` the default toolchain's, also when the repository pins another one).",
      "Each output line the test wrote, judged as the chat's output tail judges it (secrets masked, private folders hidden, color and other terminal sequences left out, the same `[masked]` and `[line not shown: …]` lines) but without the tail's escaping and its `[stderr] ` mark: a backslash, a control character or a text-direction mark is kept as the test wrote it, and each line keeps its channel.",
      "At each declared stop: the executed `.rs` source (the text Codebook checked against its hash before the build), up to 16 frames of the stack, and every local of the stopped function as the debugger listed it, with the fields the declared values opened. A value the chat did not declare shows its summary as the debugger wrote it during the run (nested at most three levels when Codebook could limit the toolchain's formatters, see stops) and cannot be opened further in the replay (it reads `Not opened during the run.`). Caller frames carry their function name and place, and no values.",
      "Recording sends the debugger no request of its own: the stack and the values are those the stop's own reads gave. A function with more than 256 locals records none of them, a value longer than 4,096 characters reads `[value not shown: longer than 4,096 characters]`, and a Locals list that did not answer in time reads `The locals of this function were not listed in time.` and leaves the replay partial, as a declared value whose read did not answer in time after the list answered does with `A declared value of this function was not read in time, so none of its locals were recorded.` When another stack frame is selected while Codebook reads a stop's locals, Codebook records none of them and leaves the replay partial with `Another stack frame was selected while reading the locals of this function, so none were recorded.`",
      "The end: libtest's verdict with its exit code, or that the run was stopped before the test ended, or that the run failed (its error code and reason word only, never the error's message).",
    ],
    complete:
      "A replay is complete when Cargo's target was recorded, every declared stop was reached with its source and its values, and the test exited with a verdict libtest confirmed. A failing test is complete too: its failure is the observed result.",
    partial: [
      'The run was stopped before the test ended (RUST_TEST_HISTORY_RUN_STOPPED).',
      'The run failed, or reached its whole-run limit, before the test ended (RUST_TEST_HISTORY_RUN_FAILED, with the error code and reason word).',
      "libtest's output did not confirm the test's result (RUST_TEST_HISTORY_VERDICT_UNVERIFIED).",
      'A declared stop was never reached, so nothing was recorded there (RUST_TEST_HISTORY_STOP_NOT_REACHED); an ignored test reads so for every stop.',
      "A stop's locals were not listed in time, numbered more than 256, or were skipped because another stack frame was selected while reading them, a read of a declared value did not answer in time, or its source could not be checked (RUST_TEST_HISTORY_SNAPSHOT_MISSING, RUST_TEST_HISTORY_SOURCE_UNAVAILABLE).",
      'A declared value could not be read at a stop (RUST_TEST_HISTORY_VALUE_UNAVAILABLE).',
      "Cargo's resolved target was not recorded (RUST_TEST_HISTORY_TARGET_MISSING).",
      'The recording stopped taking entries: a write failed, a size limit was reached, or the output was cut (RUST_TEST_HISTORY_APPEND_FAILED, RUST_TEST_HISTORY_SIZE_LIMIT, RUST_TEST_HISTORY_OUTPUT_TRUNCATED).',
      'The window closed before the recording ended: the Learning Library lists it as interrupted (RUST_TEST_HISTORY_END_MISSING).',
    ],
    replay:
      "The replay opens on the first recorded stop: the recorded `.rs` source at the stop's line, the recorded stack in Call Stack and the stopped function's values in Variables (the declared values under Recorded inspections), and the output the test had written up to that moment; the end shows the verdict once the playhead reaches it. A caller frame shows no values (`Values were recorded for the stopped function only.`), and a stack deeper than 16 frames ends with `The stack below these frames was not recorded.`",
    route: [
      'Explain each stop in the chat as before; the history is sealed once the run reads ended, stopped or failed.',
      'Read rustTest.history: unavailable or failed saves nothing, so say why and keep the explanation in the chat.',
      citableEventsHelp('rustTest.historyUri', 'every stop and the end'),
      'Call codebook_explain_node_history with expectedRevision 0 (or the current revision) and steps that cite every stop you explained (with its sourceHash), the end, and the output you rely on (with its channel). Cite only entries these lists name; a step citing anything else is refused with INVALID_REFERENCE.',
      "Claim a saved replay only when rustTest.learningCoverage is complete and rustTest.captureMissing is empty; otherwise name each missing part in the learner's words. The save stores your explanation only and never marks the learner's understanding.",
      "A Rust test run writes no study file, so the run resource's studyOutcome and recordedStudyOutcome never read demonstrated for it (pending while the run is open, not-demonstrated once it is stopped or failed): read whether its replay is kept from rustTest.history (sealed) with rustTest.learningCoverage and rustTest.captureMissing, not from those two fields.",
      `Tell the learner that Save learning replay in the status bar keeps the replay. ${OPEN_SAVED_REPLAY_HELP}`,
    ],
    example: {
      tool: 'codebook_explain_node_history',
      arguments: {
        studyId: '<the id at the end of rustTest.historyUri>',
        expectedRevision: 0,
      },
    },
  }
}

/**
 * Builds the `codebook://help/rust-test` help resource: what a `rust-test` run compiles and runs, how its stops bind and pause, the steps a chat follows, how the run is saved as a Rust test replay, the limits and the recovery of each refusal code.
 *
 * Why it exists: keeps `SKILL.md` thin by putting exact `rust-test` configuration contracts, worked examples, and error recovery anchors in the public MCP help resource.
 * Called by `readResource` for `codebook://help/rust-test`.
 *
 * @returns JSON-serializable help object covering the live run and its saved replay.
 *
 * @example
 * ```ts
 * rustTestHelp().profile // => 'rust-test'
 * ```
 */
export function rustTestHelp() {
  return {
    apiVersion: API_VERSION,
    sinceApi: RUST_TEST_API,
    profile: RUST_TEST_PROFILE,
    adapter: 'cargo-test',
    configurationSchema: z.toJSONSchema(rustTestConfigSchema, { io: 'input' }),
    summary:
      "Compiles the one Cargo test target that holds the declared test (`cargo test --no-run`), checks that the binary lists exactly `testName`, and runs that test alone (`--exact <testName> --nocapture --test-threads=1`) under Codebook's own `codebook-lldb` debugger (the system `lldb-dap`), with the environment and working folder Cargo itself gives the test. It pauses at the declared `.rs` lines with the test's live values in the editor's Variables and Call Stack views, writes the test's output to the Codebook · Test output terminal in the left editor column, and reports libtest's verdict. The run is recorded from before Cargo builds until it ends: the chat saves its explanation of the recorded run through `codebook_explain_node_history`, the learner keeps it with **Save learning replay** and opens it from the Learning Library as a Rust test replay (see save).",
    prerequisites: [
      '`cargo` and `rustc` on PATH or in `~/.cargo/bin`.',
      '`lldb-dap` (macOS: the Xcode Command Line Tools; Linux: LLVM `lldb-dap`). No debugger extension is needed.',
      'On macOS, Developer Mode enabled (`DevToolsSecurity -status`); when it is disabled the run is refused before Cargo runs.',
      `A trusted workspace with a root \`Cargo.toml\`, or with one in a folder below it that the declaration names as \`cargoFolder\` (API ${RUST_CARGO_OPTIONS_API}, see cargo).`,
      '`codebook_status` reports all of these for the `rust-test` profile without running a Cargo command of the workspace.',
      'A workspace that sets its own Cargo test `runner` for this machine does not run in this version. Status cannot see that: the start finds it after the build and answers `RUST_TEST_BUILD_FAILED` with `details.reason: "workspace-runner"`.',
    ],
    cargo: rustCargoHelp('rust-test'),
    stops: [
      'A stop belongs to its line: the debugger binds the first statement of that line, and `column` is the citation column only. A line holds one stop: two declared stops on one line of a file are refused before any Cargo command runs (`RUST_TEST_SOURCE_REFUSED` with `details.reason: "stop-file"`), so declare the line once with the inspections of both.',
      'Each stop pauses once, the first time the test reaches its line; a line inside a loop does not pause again.',
      'All stops are armed together and reached in the order the test executes them, which can differ from the declared order: a stop inside a called function pauses before a stop on the calling `assert_eq!` line. Read `rustTest.pause.stopIndex`, never the position in the declaration.',
      'A line the compiled test holds no code for (a comment, a signature, code compiled out) refuses the run with `RUST_TEST_FAILED` and `details.reason: "breakpoint-unbound"` before the test runs; `details.stops` names each such stop, with `boundLine` when the debugger bound another line. The same refusal comes when a stop\'s breakpoint was removed or disabled before the test started, and for every stop while the editor\'s breakpoints are deactivated: ask the learner to activate breakpoints in the Run and Debug view, then start one new run.',
      'A line with code that this test never executes binds and never pauses: once the test ended, `rustTest.stopsNotReached` lists such a stop by its index. It also lists a stop whose pause went to the learner (their own breakpoint was on that line and the run read `learner-paused`, or they continued or stepped before Codebook had read the pause), because Codebook captured nothing at it. Say that Codebook observed nothing at a listed stop, most often because the test did not execute that line; never explain it as observed.',
      'For a question about library code, put a stop in the function the test calls, in any member package of the workspace or in a path dependency inside the repository (see cargo); Codebook compiles each package that holds the test file or a stop with full debug information and strips none of it (`--config profile.test.package.<name>.debug=true` with `strip="none"`, and on macOS `split-debuginfo="unpacked"`), also when the repository turns it off or strips it for tests.',
      'Require a value that exists before the line runs. A number, a `String`, a `&str`, an `Option` or a field reads as its value; a whole array, slice or struct can read as a size or an address.',
      "Prefer a stop in a small function that receives the value you need: in a function that holds very large values (a whole syntax tree, a module graph) the debugger can need more than 20 seconds to list the variables. The stop then pauses with no value read: `rustTest.pause.unavailable` names every required inspection and `rustTest.pause.unavailableReason` says that the values of this stop could not be read in time. Tell the learner so, and that the editor's Variables view may still fill; explain the line without values, then continue. The debugger may still be answering the variables read when the continue arrives: a continue it does not acknowledge within 10 seconds still fails the run (`RUST_TEST_FAILED` with `details.reason: \"pause-failed\"`). Codebook limits how deeply the toolchain's formatters nest a struct's summary when the formatters load and their `lldb_providers.aggregate_field_summary` is a generator function: a value nested below three levels reads `…` in a summary, and the learner can open it in the Variables view; otherwise (the formatters do not load, they have no such function, or it is no generator function) a summary reads as the debugger writes it, with no limit.",
      'Of a name the function binds again (`let input = input.trim();`) Codebook gives the binding made last before the stopped line: the debugger lists one entry per binding, each with its line. When a binding of the name stands on the stopped line itself, or a macro of another file makes one, the name reads unavailable; put the stop on a later line then.',
      "A value is masked by its name too, by the names the **Masked values** section of Codebook's README lists for every run (for example a name whose last word is `token`, `tokens`, `password` or `session`, or `api_key`): it reads `[masked]` whatever it holds, a lexer's `tokens` and a `min_tokens` count included. For such code require a neighbouring value under another name (a length, an index, a result), and say that the masked value was not observed.",
    ],
    walkthrough: [
      '1. Read the repository `.rs` files with `codebook_source` and publish an immutable source-only article first.',
      `2. Call \`codebook_start\` with \`profile: "rust-test"\` and a configuration of \`version: 1\`, \`adapter: "cargo-test"\`, the article \`book\` selection, \`testFile\`, \`testHash\`, \`testName\` (the test's path inside its target, read from the source: module path and function name joined by \`::\`; do not run Cargo yourself to list tests, a wrong name is refused with close candidates), the \`source\` stop (\`.rs\` path, SHA-256 hash, 1-based line) and concrete \`inspections\` (a local or argument, or a field below it: up to four Rust names joined by dots, such as \`order.customer\`; a name like \`export\` or \`class\` is an ordinary Rust name, and a tuple field such as \`pair.0\` cannot be required); add \`package\` and \`target\` only when Cargo cannot infer them from \`testFile\` (a declared \`target\` is taken as given unless \`testFile\` is the root file of another target, which \`target-not-found\` names in \`details.candidates\`; the compiled target's own test list checks that \`testName\` exists, not that it is the test written in \`testFile\`, so take the module path from that file: a test of the same name path elsewhere in the target would run instead; a stop in code that target does not compile refuses the run before the test starts), and up to ${CONFIGURED_OBSERVATION_LIMIT - 1} \`additionalStops\` (each with its own \`anchorIndex\` and \`inspections\`) for later stops in declared order. Every stop's line must lie inside the lines its article anchor cites (the \`book\` selection's anchor for \`source\`, the stop's own \`anchorIndex\` for an additional stop): cite each stop's code in the article before you start.`,
      "3. Read the run until `rustTest.pause`, `rustTest.verdict` or the run's `error`, with `waitSeconds: 45`, which answers as soon as the test pauses, ends or fails; never wait with a sleep command. While it reads `building`, `rustTest.buildState` says how far a first build of minutes is (`Compiling 143 of 390`): tell the learner and read again (see cargo). Read the events of the run (`eventsUri`) when the run first reads `rustTest.pause`, `rustTest.verdict` or its `error` (the terminal is placed after the first Cargo call of the run, so a read right after the start can miss the event): an event of type `node-server.output-surface-unavailable` means the **Codebook · Test output** terminal could not be placed in the left editor column, and its `cause` says why (an unfocused window, for example); the run goes on, `rustTest.outputTail` holds the output, and the terminal opens with it once the window has the focus, so tell the learner that cause and ask them to click into the editor window.",
      "4. At a pause, read `rustTest.pause` (`stopIndex`, `path`, `line`, `function`, the captured `facts`, in whose `display` a `\\n` or `\\t` is a line break or a tab the value holds and a `\\\\` one backslash, `unavailable` for a required value that could not be read, and `unavailableReason` when the debugger did not answer in time and no value of the stop was read) and the editor's Variables and Call Stack, and explain the stop in the chat from those facts before you continue: the learner is looking at the paused line and its values now, and a continue takes that pause away. Then call `codebook_continue` with `rustTest.continueArguments` exactly as given.",
      '5. When the run reads `learner-paused`, the learner holds the pause in the native debugger (`rustTest.heldPause.reason`): ask them to continue there and read the run again. Codebook never resumes that pause.',
      "6. When the run reads `ended`, `rustTest.verdict.outcome` is `passed`, `failed`, `ignored` or `unverified`, with the exit code; `rustTest.outputTail` holds the last lines the test wrote, as it wrote them, with secrets masked, private folders shown as `<workspace>` or `~`, color and other terminal sequences left out (a colored line that shows a secret reads `[masked]` as a whole), backslashes and control characters escaped; no line is cut: a line longer than 4,096 characters reads `[line not shown: longer than 4,096 characters]`, and a line the run was stopped or failed in reads `[line not shown: unfinished when the run ended]`. A failed test is the test failing, not an error of the run. `unverified` means the output did not confirm the test's own result.",
      '7. After the verdict (or once the run reads `stopped` or `failed`), read `rustTest.history` and `rustTest.historyIssue` in the run resource: `unavailable` or `failed` means nothing of this run was saved, so tell the learner the cause and keep the explanation in the chat. Otherwise read the recorded run at `rustTest.historyUri`: its `citableEvents` list every stop and the end, its `/events` also the output, and `/events/<sequence>` gives one entry in full.',
      "8. Explain the recorded run with `codebook_explain_node_history` (see save): its steps cite only what the history lists, each stop you explained with its `sourceHash`, the output lines you rely on with their `channel`, and the end. Then read the run again: claim a saved replay only when `rustTest.learningCoverage` is `complete` and `rustTest.captureMissing` is empty, and otherwise name each missing part in the learner's words. Never mark or claim the learner's understanding.",
      '9. Tell the learner that **Save learning replay** in the status bar keeps the replay, and how they open it (see save). Then call `codebook_stop`: it ends the run, and the output stays in its terminal until the next run or a replay takes the column. Do not call `codebook_explain` for this run.',
    ],
    save: rustTestSaveHelp(),
    configurationExample: {
      version: 1,
      adapter: 'cargo-test',
      book: {
        bookId: '<bookId>',
        nodeId: '<nodeId>',
        revision: 1,
        anchorIndex: 0,
      },
      package: 'fallow-core',
      target: { kind: 'lib' },
      testFile: 'crates/core/src/lib.rs',
      testHash: '<64-hex-sha256>',
      testName: 'tests::parses_workspace',
      source: {
        path: 'crates/core/src/lib.rs',
        hash: '<64-hex-sha256>',
        line: 42,
        column: 1,
      },
      inspections: [{ path: 'config', mode: 'value', required: true }],
    },
    limits: {
      buildTimeoutMs: RUST_BUILD_TIMEOUT_MS,
      buildSilenceTimeoutMs: RUST_BUILD_SILENCE_TIMEOUT_MS,
      runningTimeoutMs: RUST_TEST_RUN_TIMEOUT_MS,
      runTimeoutMs: RUST_WHOLE_RUN_TIMEOUT_MS,
      environmentCaptureTimeoutMs: RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
      stops: CONFIGURED_OBSERVATION_LIMIT,
      recording: `Saved as a Rust test replay since API ${RUST_TEST_HISTORY_API} (see save), with no application video; values are recorded for the stopped function only.`,
      inspectionScopes:
        "Codebook lists the paused function's locals as the debugger gives them, for the replay, and opens only the declared paths; globals, registers and any other scope are never read, and secret names and values are masked.",
      notRun:
        'Rust binaries (`cargo run`) and examples use the `rust-bin` profile (`codebook://help/rust-bin`); doc tests, benches and tests behind a project\'s own Cargo runner do not run in this version; neither does any of this on Windows. A test target that sets `harness = false` in its package\'s `Cargo.toml` runs its own `main` instead of libtest: the start is refused with `RUST_TEST_SOURCE_REFUSED` and `details.reason: "harness-false"` before anything of that target is built or run, and a `Cargo.toml` Codebook cannot read is refused the same way with `manifest-unreadable`. Codebook checks that `Cargo.toml` again after the build and after the environment capture, and checks the compiled binary\'s hash before `--list`; a manifest refusal after the build carries `details.sideEffects: "partial"` (the target was built; nothing of it was run).',
    },
    anchors: {
      RUST_TEST_SOURCE_REFUSED: ERROR_RECOVERY.RUST_TEST_SOURCE_REFUSED,
      RUST_TEST_BUILD_FAILED: ERROR_RECOVERY.RUST_TEST_BUILD_FAILED,
      RUST_TEST_NOT_FOUND: ERROR_RECOVERY.RUST_TEST_NOT_FOUND,
      RUST_TEST_FAILED: ERROR_RECOVERY.RUST_TEST_FAILED,
    },
  }
}
