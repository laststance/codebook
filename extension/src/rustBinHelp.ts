import { z } from 'zod'

import {
  API_VERSION,
  CONFIGURED_OBSERVATION_LIMIT,
  OPEN_SAVED_REPLAY_HELP,
  RUST_BIN_API,
  RUST_BIN_MAX_ARGS,
  RUST_BIN_PROFILE,
  PROGRAM_RUNNING_TIMEOUT_MS,
  RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
  RUST_BUILD_SILENCE_TIMEOUT_MS,
  RUST_BUILD_TIMEOUT_MS,
  RUST_CARGO_OPTIONS_API,
  RUST_WHOLE_RUN_TIMEOUT_MS,
} from './constants'
import { ERROR_RECOVERY } from './errors'
import { rustBinConfigSchema } from './rustBinConfigSchemas'
import { rustCargoHelp } from './rustCargoHelp'
import { citableEventsHelp } from './utils/citableEventsHelp'
import { keptReplayHelp } from './utils/keptReplayHelp'

/** Builds the `save` section of `codebook://help/rust-bin`. */
function rustBinSaveHelp() {
  return {
    summary:
      'A confirmed rust-bin run is saved as a Rust binary replay: Codebook starts recording in learning storage only after the learner confirms the native dialog, seals the history when the binary exits (0 or non-zero), fails or is stopped, the chat saves its explanation through codebook_explain_node_history, and the learner keeps it with Save learning replay. Opening the replay never rebuilds or reruns the binary.',
    requires: `codebook_status reports API ${RUST_BIN_API} or later.`,
    recorded: [
      'What Cargo resolved: the workspace package, binary target name, working directory (`cwd`), argument count (`argCount`, never the arguments themselves), and the default toolchain versions of `cargo`, `rustc` and `lldb-dap` as `codebook_status` reports them.',
      'Each output line the binary wrote, with secrets masked, private folders hidden as `<workspace>` or `~`, terminal escape sequences stripped, and each line keeping its stdout/stderr channel.',
      'At each declared stop: the verified executed `.rs` source, up to 16 stack frames, and every local of the stopped function with declared fields opened (summaries nested at most three levels when toolchain formatters support it). Caller frames carry their function name and location with no values.',
      "The end: natural nonnegative exit code from DAP `exited` (`0` or non-zero; a missing code, LLDB's `-1` connection-loss sentinel, or session termination without `exited` fails the run as `debugger-exited`), or that the run was stopped or failed (allowlisted error code and reason word only).",
    ],
    complete:
      'A replay is complete when Cargo target metadata was recorded, every declared stop was reached with its verified source and locals snapshot, the binary exited naturally (both exit 0 and non-zero exit codes count as complete observed results), and rustBin.captureMissing is empty.',
    partial: [
      'The run was stopped before the binary exited (RUST_BIN_HISTORY_RUN_STOPPED).',
      'The run failed or reached its whole-run deadline before the binary exited (RUST_BIN_HISTORY_RUN_FAILED).',
      'A declared stop was never reached (RUST_BIN_HISTORY_STOP_NOT_REACHED).',
      'A stop snapshot or source was unavailable or skipped due to timeout, >256 locals, or frame switch (RUST_BIN_HISTORY_SNAPSHOT_MISSING, RUST_BIN_HISTORY_SOURCE_UNAVAILABLE).',
      'A declared inspection value could not be read (RUST_BIN_HISTORY_VALUE_UNAVAILABLE).',
      'Cargo resolved target metadata was missing (RUST_BIN_HISTORY_TARGET_MISSING).',
      'Recording hit a write failure, size limit, or output truncation (RUST_BIN_HISTORY_APPEND_FAILED, RUST_BIN_HISTORY_SIZE_LIMIT, RUST_BIN_HISTORY_OUTPUT_TRUNCATED).',
      'The window closed before sealing: listed as interrupted (RUST_BIN_HISTORY_END_MISSING).',
    ],
    replay:
      'The replay opens on the first recorded stop showing the recorded `.rs` source, historical Call Stack and Variables, and recorded output up to that moment; the end region shows the exit code once reached. Unrecorded intervals show Not recorded at this moment without carrying forward stale values.',
    route: [
      'Explain each stop in the chat while the binary stands there; history seals automatically when the binary exits, fails, or stops.',
      'Read rustBin.history: unavailable or failed saves nothing (a declined or timed-out confirmation creates no history on disk).',
      citableEventsHelp('rustBin.historyUri', 'every stop and the end'),
      'Call codebook_explain_node_history with expectedRevision 0 (or the current revision) and steps that answer the question. Each observed step cites the recorded entry it rests on: a stop (with sourceHash), a line of the output (with channel) or the end.',
      keptReplayHelp('rustBin'),
      "Never mark the learner's understanding.",
      "A Rust binary run writes no study file, so the run resource's studyOutcome and recordedStudyOutcome never read demonstrated for it (pending while the run is open, not-demonstrated once it is stopped or failed): read whether its replay is kept from rustBin.history (sealed) and what it lacks from rustBin.captureMissing, not from those two fields.",
      `Tell the learner that Save learning replay in the status bar keeps the replay. ${OPEN_SAVED_REPLAY_HELP}`,
    ],
    example: {
      tool: 'codebook_explain_node_history',
      arguments: {
        studyId: '<the id at the end of rustBin.historyUri>',
        expectedRevision: 0,
        content: {
          question: "<the learner's question>",
          title: '<the answer in a few words>',
          summary:
            '<what this part of the program is for, then how it gets to its result in this run>',
          participants: [
            { id: 'caller', label: '<the part that asks>' },
            { id: 'worker', label: '<the part that does the work>' },
          ],
          steps: [
            {
              id: 'step-1',
              from: 'caller',
              to: 'worker',
              label: '<what this step does, in the words of the question>',
              explanation:
                '<why the program does this here, what would go wrong without it, and the recorded value that decided>',
              evidence: 'observed',
              reference: {
                type: 'stop',
                sequence: 2,
                sourceHash: '<64-hex-sha256 from stop event>',
              },
            },
            {
              id: 'step-2',
              from: 'worker',
              to: 'caller',
              label: '<what comes out of it>',
              explanation:
                '<what this result means for the one who called the program; leave the step out when the question does not turn on the end>',
              evidence: 'observed',
              reference: {
                type: 'end',
                sequence: 3,
              },
            },
          ],
        },
      },
    },
  }
}

/**
 * Builds the `codebook://help/rust-bin` MCP help resource covering configuration schema, confirmation gate, build/run limits, walkthrough, save/replay contract, and error recovery anchors.
 * Called by `readResource` for `codebook://help/rust-bin`.
 *
 * @returns JSON-serializable help payload.
 * @example rustBinHelp().profile // => 'rust-bin'
 */
export function rustBinHelp() {
  return {
    apiVersion: API_VERSION,
    sinceApi: RUST_BIN_API,
    profile: RUST_BIN_PROFILE,
    adapter: 'cargo-bin',
    configurationSchema: z.toJSONSchema(rustBinConfigSchema, { io: 'input' }),
    summary:
      "Resolves one Cargo workspace binary (`[[bin]]`) or declared example, asks the learner to confirm the resolved package, binary name, working directory and redacted arguments before compiling or running (`confirming` state; cancel or timeout refuses with `RUST_BIN_NOT_CONFIRMED` and zero side effects), builds the binary with `cargo build --package <pkg> --bin <name> --message-format=json` and full unstripped debug info for stop packages, captures Cargo's runtime environment, and launches the binary directly under Codebook's built-in `codebook-lldb` debugger (`lldb-dap`). Pauses at declared `.rs` lines with live Rust values in native Variables and Call Stack, streams redacted output to the left-column **Codebook · Binary output** terminal with the bottom panel closed, records the run in learning storage after confirmation, and opens offline synchronized Rust binary replays in `codebook-replay`.",
    prerequisites: [
      '`cargo` and `rustc` on PATH or in `~/.cargo/bin`.',
      '`lldb-dap` (macOS: Xcode Command Line Tools; Linux: LLVM `lldb-dap`). No external debugger extension is required.',
      'On macOS, Developer Mode enabled (`DevToolsSecurity -status`).',
      `A trusted workspace with a root \`Cargo.toml\`, or with one in a folder below it that the declaration names as \`cargoFolder\` (API ${RUST_CARGO_OPTIONS_API}, see cargo), whose package or members provide a binary target (via \`src/main.rs\`, \`src/bin/\`, or \`[[bin]]\`) or an example.`,
      'No custom `[target.<triple>].runner` and no non-host `build.target` in the Cargo config hierarchy (refused before building or running).',
    ],
    cargo: rustCargoHelp('rust-bin'),
    confirmation: [
      'Before `cargo build` or binary launch, Codebook asks the learner in a native editor modal naming the resolved Cargo package, binary or example, working directory (`cwd`), declared `cargoFolder` and features, and redacted CLI arguments.',
      'While waiting, the run resource reads `state: "confirming"` and starting another run is refused with `BUSY` (`reason: "awaiting-confirmation"`). Tell the learner to confirm or cancel in the editor; the chat AI cannot confirm it.',
      'After the answer Codebook builds only what was asked about: when the folder Cargo runs in, or the `Cargo.toml` of that folder, of its workspace, of the package or of another package with a stop has changed, the run is refused with `cargo-folder-changed`. Sources, build scripts and the rest of `.cargo/config.toml` are read as they stand at the build.',
      'Declining or letting the confirmation time out fails the run with `RUST_BIN_NOT_CONFIRMED` (`sideEffects: "none"`) and creates no history folder on disk.',
    ],
    stops: [
      'Put stops on executable `.rs` lines inside the binary crate, any workspace library crate it calls, or a path dependency inside the repository (see cargo). Codebook compiles packages holding stops with full unstripped debug info and without optimization (`profile.dev.package.<pkg>.debug=true`, `strip="none"`, `opt-level=0`, macOS `split-debuginfo="unpacked"`).',
      'Each declared line holds at most one stop and pauses once (the first hit). All stops arm together and pause in execution order; always read `rustBin.pause.stopIndex`.',
      'Unbound stops refuse the run before the binary runs (`RUST_BIN_FAILED`, `reason: "breakpoint-unbound"`, listing `details.stops`).',
      'Prefer stops in focused functions with concrete local/argument inspections; very large aggregates may exceed the 20 s inspection budget (leaving `unavailable` / `unavailableReason` set while keeping the pause explorable).',
      'Raw CLI arguments stay in memory for the sealed debugger launch only: `rustBin.argCount` reports how many arguments were passed, and the list itself is never written to `header.json`, `manifest`, or replay summaries. An argument reads plainly in the confirmation, values, call stack, output and replay, unless it says that it is a secret: by the name of its flag or variable (`--token abc`, `--password=abc`, `--otp 123456`, `PGPASSWORD=abc`), also inside an argument that holds a whole command (`run -- --token abc`), or by its shape (a known key form, a long random run of letters and digits); such a value reads `[masked]` everywhere.',
    ],
    walkthrough: [
      '1. Read the relevant `.rs` files with `codebook_source` and publish an article that cites every stop line; one short sentence of text is enough.',
      `2. Call \`codebook_start\` with \`instanceId\`, \`key\`, \`profile: "rust-bin"\`, and \`configuration: { version: 1, adapter: "cargo-bin", book, source, inspections, ... }\` — plus optional \`package\` and \`bin\` (required when ambiguous across workspace/package binaries) or \`example\`, optional \`cargoFolder\` and features (see cargo), optional \`args\` (up to ${RUST_BIN_MAX_ARGS} strings, no control chars, passed verbatim with no shell), optional \`cwd\` (\`"."\` or a relative folder inside the workspace), and optional \`additionalStops\`.`,
      '3. Read the run resource with `waitSeconds: 45`: it answers as soon as the editor asks the learner, the binary pauses, or the run ends. When `state` is `confirming`, tell the learner to confirm the modal in the editor and read again the same way. While it is `building`, `rustBin.buildState` says how far a first build of minutes is (`Compiling <n> of <total>`): tell the learner and read again. Do not wait with a sleep command. Read the run events (`eventsUri`) when the run first reads `rustBin.pause`, `rustBin.outcome` or its `error`: an event of type `node-server.output-surface-unavailable` means the **Codebook · Binary output** terminal could not be placed in the left editor column and names why.',
      '4. At each `paused` stop, read `rustBin.pause` (`stopIndex`, `path`, `line`, `function`, `facts`, `unavailable`) and say in the chat what this place is for in the learner\'s question and which value decides what happens next, before you call `codebook_continue` with `rustBin.continueArguments` (`answer: "next"`).',
      '5. If `state` reads `learner-paused`, ask the learner to continue in the native debugger and read the run again.',
      '6. When `state` reads `ended`, read `rustBin.outcome.exitCode` (0 or non-zero) and `rustBin.outputTail`. A non-zero CLI exit code is an observed result of the binary, not a Codebook error.',
      '7. Read `rustBin.history` and the `citableEvents` at `rustBin.historyUri`, call `codebook_explain_node_history` with steps that answer the question and cite the recorded entries they rest on, then read the run again and tell the learner what `rustBin.captureMissing` names.',
      '8. Tell the learner that **Save learning replay** keeps the replay, and how they open it (see save); call `codebook_stop` when done. The output stays in its terminal until the next run or a replay takes the column.',
    ],
    save: rustBinSaveHelp(),
    configurationExample: {
      version: 1,
      adapter: 'cargo-bin',
      book: {
        bookId: '<bookId>',
        nodeId: '<nodeId>',
        revision: 1,
        anchorIndex: 0,
      },
      package: 'my-cli',
      bin: 'my-cli',
      args: ['list', '--format', 'json'],
      cwd: '.',
      source: {
        path: 'crates/cli/src/main.rs',
        hash: '<64-hex-sha256>',
        line: 42,
        column: 1,
      },
      inspections: [{ path: 'opts', mode: 'value', required: true }],
    },
    limits: {
      buildTimeoutMs: RUST_BUILD_TIMEOUT_MS,
      buildSilenceTimeoutMs: RUST_BUILD_SILENCE_TIMEOUT_MS,
      runningTimeoutMs: PROGRAM_RUNNING_TIMEOUT_MS,
      runTimeoutMs: RUST_WHOLE_RUN_TIMEOUT_MS,
      environmentCaptureTimeoutMs: RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
      maxArgs: RUST_BIN_MAX_ARGS,
      stops: CONFIGURED_OBSERVATION_LIMIT,
      recording: `Saved as a Rust binary replay since API ${RUST_BIN_API} (see save), with no application video; values are recorded for the stopped function only and the list of CLI arguments is omitted from disk.`,
      notRun:
        'Workspaces with custom Cargo `target.*.runner` or non-host `build.target`, interactive stdin binaries, and Windows native hosts do not run in this version.',
    },
    anchors: {
      RUST_BIN_SOURCE_REFUSED: ERROR_RECOVERY.RUST_BIN_SOURCE_REFUSED,
      RUST_BIN_NOT_CONFIRMED: ERROR_RECOVERY.RUST_BIN_NOT_CONFIRMED,
      RUST_BIN_BUILD_FAILED: ERROR_RECOVERY.RUST_BIN_BUILD_FAILED,
      RUST_BIN_FAILED: ERROR_RECOVERY.RUST_BIN_FAILED,
    },
  }
}
