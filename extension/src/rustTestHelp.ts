import { z } from 'zod'

import {
  API_VERSION,
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_RUN_TIMEOUT_MS,
  RUST_TEST_API,
  RUST_TEST_BUILD_TIMEOUT_MS,
  RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
  RUST_TEST_PROFILE,
  RUST_TEST_RUN_TIMEOUT_MS,
} from './constants'
import { ERROR_RECOVERY } from './errors'
import { rustTestConfigSchema } from './rustTestConfigSchemas'

/**
 * Builds the `codebook://help/rust-test` help resource: what a `rust-test` run compiles and runs, how its stops bind and pause, the steps a chat follows, the limits and the recovery of each refusal code.
 *
 * Why it exists: keeps `SKILL.md` thin by putting exact `rust-test` configuration contracts, worked examples, and error recovery anchors in the public MCP help resource.
 * Called by `readResource` for `codebook://help/rust-test`.
 *
 * @returns JSON-serializable help object covering only live API 1.52 capabilities.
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
      "Compiles the one Cargo test target that holds the declared test (`cargo test --no-run`), checks that the binary lists exactly `testName`, and runs that test alone (`--exact <testName> --nocapture --test-threads=1`) under Codebook's own `codebook-lldb` debugger (the system `lldb-dap`), with the environment and working folder Cargo itself gives the test. It pauses at the declared `.rs` lines with the test's live values in the editor's Variables and Call Stack views, writes the test's output to the Codebook · Test output terminal in the left editor column, and reports libtest's verdict. The run is live only: this version saves no study of it.",
    prerequisites: [
      '`cargo` and `rustc` on PATH or in `~/.cargo/bin`.',
      '`lldb-dap` (macOS: the Xcode Command Line Tools; Linux: LLVM `lldb-dap`). No debugger extension is needed.',
      'On macOS, Developer Mode enabled (`DevToolsSecurity -status`); when it is disabled the run is refused before Cargo runs.',
      'A trusted workspace with a root `Cargo.toml`.',
      '`codebook_status` reports all of these for the `rust-test` profile without running a Cargo command of the workspace.',
      'A workspace that sets its own Cargo test `runner` for this machine does not run in this version. Status cannot see that: the start finds it after the build and answers `RUST_TEST_BUILD_FAILED` with `details.reason: "workspace-runner"`.',
    ],
    stops: [
      'A stop belongs to its line: the debugger binds the first statement of that line, and `column` is the citation column only. A line holds one stop: two declared stops on one line of a file are refused before any Cargo command runs (`RUST_TEST_SOURCE_REFUSED` with `details.reason: "stop-file"`), so declare the line once with the inspections of both.',
      'Each stop pauses once, the first time the test reaches its line; a line inside a loop does not pause again.',
      'All stops are armed together and reached in the order the test executes them, which can differ from the declared order: a stop inside a called function pauses before a stop on the calling `assert_eq!` line. Read `rustTest.pause.stopIndex`, never the position in the declaration.',
      'A line the compiled test holds no code for (a comment, a signature, code compiled out) refuses the run with `RUST_TEST_FAILED` and `details.reason: "breakpoint-unbound"` before the test runs; `details.stops` names each such stop, with `boundLine` when the debugger bound another line. The same refusal comes when a stop\'s breakpoint was removed or disabled before the test started, and for every stop while the editor\'s breakpoints are deactivated: ask the learner to activate breakpoints in the Run and Debug view, then start one new run.',
      'A line with code that this test never executes binds and never pauses: once the test ended, `rustTest.stopsNotReached` lists such a stop by its index. It also lists a stop whose pause went to the learner (their own breakpoint was on that line and the run read `learner-paused`, or they continued or stepped before Codebook had read the pause), because Codebook captured nothing at it. Say that Codebook observed nothing at a listed stop, most often because the test did not execute that line; never explain it as observed.',
      'For a question about library code, put a stop in the function the test calls, in any member package of the workspace; Codebook compiles each package that holds the test file or a stop with full debug information and strips none of it (`--config profile.test.package.<name>.debug=true` with `strip="none"`, and on macOS `split-debuginfo="unpacked"`), also when the repository turns it off or strips it for tests.',
      "Require a value that exists before the line runs. A number, a `String`, a `&str`, an `Option` or a field reads as its value; a whole array, slice or struct can read as a size or an address. Prefer a stop in a small function that receives the value you need: in a function that holds very large values (a whole syntax tree, a module graph) the debugger can need more than 20 seconds to list the variables. The stop then pauses with no value read: `rustTest.pause.unavailable` names every required inspection and `rustTest.pause.unavailableReason` says that the values of this stop could not be read in time. Tell the learner so, and that the editor's Variables view may still fill; explain the line without values, then continue as usual. Codebook limits how deeply the toolchain's formatters nest a struct's summary: a value nested below three levels reads `…` in a summary, and the learner can open it in the Variables view.",
      'Require a name the function binds once. A name it binds again (`let input = input.trim();`) reads unavailable: the debugger lists one entry per binding, each with its line, and Codebook takes none of them for the declared name.',
      "A value is masked by its name too: a name whose last word is `token`, `tokens`, `secret`, `password`, `cookie`, `session` or `credential` reads `[masked]` whatever it holds, a lexer's `tokens` and a `min_tokens` count included. For such code require a neighbouring value under another name (a length, an index, a result), and say that the masked value was not observed.",
    ],
    walkthrough: [
      '1. Read the repository `.rs` files with `codebook_source` and publish an immutable source-only article first.',
      `2. Call \`codebook_start\` with \`profile: "rust-test"\` and a configuration of \`version: 1\`, \`adapter: "cargo-test"\`, the article \`book\` selection, \`testFile\`, \`testHash\`, \`testName\` (the test's path inside its target, read from the source: module path and function name joined by \`::\`; do not run Cargo yourself to list tests, a wrong name is refused with close candidates), the \`source\` stop (\`.rs\` path, SHA-256 hash, 1-based line) and concrete \`inspections\` (a local or argument, or a field below it: up to four Rust names joined by dots, such as \`order.customer\`; a name like \`export\` or \`class\` is an ordinary Rust name, and a tuple field such as \`pair.0\` cannot be required); add \`package\` and \`target\` only when Cargo cannot infer them from \`testFile\` (a declared \`target\` is taken as given unless \`testFile\` is the root file of another target, which \`target-not-found\` names in \`details.candidates\`; the compiled target's own test list checks that \`testName\` exists, not that it is the test written in \`testFile\`, so take the module path from that file: a test of the same name path elsewhere in the target would run instead; a stop in code that target does not compile refuses the run before the test starts), and up to ${CONFIGURED_OBSERVATION_LIMIT - 1} \`additionalStops\` (each with its own \`anchorIndex\` and \`inspections\`) for later stops in declared order. Every stop's line must lie inside the lines its article anchor cites (the \`book\` selection's anchor for \`source\`, the stop's own \`anchorIndex\` for an additional stop): cite each stop's code in the article before you start.`,
      '3. Read the run until `rustTest.pause`, `rustTest.verdict` or the run\'s `error`. The first build of a package can take minutes; a run that reads `building` is compiling: wait about 20 seconds between two reads of it, since a read every few seconds uses up your steps and shows the learner nothing new. A build that reaches its time limit answers `RUST_TEST_BUILD_FAILED` with `details.reason: "timeout"`; Cargo keeps what it compiled, so one new run continues the build. Read the events of the run (`eventsUri`) when the run first reads `rustTest.pause`, `rustTest.verdict` or its `error` (the terminal is placed after the first Cargo call of the run, so a read right after the start can miss the event): an event of type `node-server.output-surface-unavailable` means the **Codebook · Test output** terminal could not be placed in the left editor column, and its `cause` says why (an empty editor group in the first column, an unfocused window); the run goes on without the terminal and `rustTest.outputTail` still holds the output, so tell the learner that cause and what it asks them to do before the next run.',
      "4. At a pause, read `rustTest.pause` (`stopIndex`, `path`, `line`, `function`, the captured `facts`, in whose `display` a `\\n` or `\\t` is a line break or a tab the value holds and a `\\\\` one backslash, `unavailable` for a required value that could not be read, and `unavailableReason` when the debugger did not answer in time and no value of the stop was read) and the editor's Variables and Call Stack, and explain the stop in the chat from those facts before you continue: the learner is looking at the paused line and its values now, and a continue takes that pause away. Then call `codebook_continue` with `rustTest.continueArguments` exactly as given.",
      '5. When the run reads `learner-paused`, the learner holds the pause in the native debugger (`rustTest.heldPause.reason`): ask them to continue there and read the run again. Codebook never resumes that pause.',
      "6. When the run reads `ended`, `rustTest.verdict.outcome` is `passed`, `failed`, `ignored` or `unverified`, with the exit code; `rustTest.outputTail` holds the last lines the test wrote, as it wrote them, with secrets masked, private folders shown as `<workspace>` or `~`, color and other terminal sequences left out (a colored line that shows a secret reads `[masked]` as a whole), backslashes and control characters escaped; no line is cut: a line longer than 4,096 characters reads `[line not shown: longer than 4,096 characters]`, and a line the run was stopped or failed in reads `[line not shown: unfinished when the run ended]`. A failed test is the test failing, not an error of the run. `unverified` means the output did not confirm the test's own result.",
      '7. The output stays in the terminal until the run is stopped: call `codebook_stop` once the learner has read it or asks something else. Nothing is saved, so do not call `codebook_explain` or `codebook_explain_node_history` for this run.',
    ],
    configurationExample: {
      version: 1,
      adapter: 'cargo-test',
      book: {
        bookId: '<bookId>',
        nodeId: '<nodeId>',
        revision: '<revision>',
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
      buildTimeoutMs: RUST_TEST_BUILD_TIMEOUT_MS,
      runningTimeoutMs: RUST_TEST_RUN_TIMEOUT_MS,
      runTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
      environmentCaptureTimeoutMs: RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
      stops: CONFIGURED_OBSERVATION_LIMIT,
      recording:
        'Live explanation only: API 1.52 saves no study and no learning replay of a Rust test run.',
      inspectionScopes:
        "Codebook reads only the declared paths in the paused function's locals and arguments; globals, registers and any other scope are never read, and secret names and values are masked.",
      notRun:
        'Rust binaries (`cargo run`), doc tests, benches, examples and tests behind a project\'s own Cargo runner do not run in this version; neither does any of this on Windows. A test target that sets `harness = false` in its package\'s `Cargo.toml` runs its own `main` instead of libtest: the start is refused with `RUST_TEST_SOURCE_REFUSED` and `details.reason: "harness-false"` before anything of that target is built or run, and a `Cargo.toml` Codebook cannot read is refused the same way with `manifest-unreadable`.',
    },
    anchors: {
      RUST_TEST_SOURCE_REFUSED: ERROR_RECOVERY.RUST_TEST_SOURCE_REFUSED,
      RUST_TEST_BUILD_FAILED: ERROR_RECOVERY.RUST_TEST_BUILD_FAILED,
      RUST_TEST_NOT_FOUND: ERROR_RECOVERY.RUST_TEST_NOT_FOUND,
      RUST_TEST_FAILED: ERROR_RECOVERY.RUST_TEST_FAILED,
    },
  }
}
