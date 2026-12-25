import { z } from 'zod'

import {
  API_VERSION,
  CONFIGURED_OBSERVATION_LIMIT,
  LLDB_TEST_SCOPE_MAX_UNATTRIBUTED_HITS,
  OPEN_SAVED_REPLAY_HELP,
  REPOSITORY_RUN_TIMEOUT_MS,
  SWIFT_COMMAND_RECORD_TIMEOUT_MS,
  SWIFT_REPLAY_MAX_ELEMENTS,
  SWIFT_TEST_API,
  SWIFT_TEST_BUILD_TIMEOUT_MS,
  SWIFT_TEST_NAME_SEARCH_LINES,
  SWIFT_TEST_PROFILE,
  SWIFT_TEST_RUN_TIMEOUT_MS,
} from './constants'
import { ERROR_RECOVERY } from './errors'
import { swiftTestConfigSchema } from './swiftTestConfigSchemas'
import { citableEventsHelp } from './utils/citableEventsHelp'

/** Builds the `save` section: what is recorded, when a replay is complete, and how the chat saves its explanation. */
function swiftTestSaveHelp() {
  return {
    summary:
      'A confirmed swift-test run is saved as a Swift test replay: recording starts after the learner confirmed, the history seals when the program ends, fails or is stopped, the chat saves its explanation through codebook_explain_node_history, and the learner keeps it with Save learning replay. Opening the replay builds and runs nothing.',
    requires: `codebook_status reports API ${SWIFT_TEST_API} or later.`,
    recorded: [
      "The project's command, the test's name, file and line, the number of Swift files compiled, and the versions of Swift and lldb-dap.",
      'Each output line of the program, with secrets masked, private folders hidden and terminal colors left out. The debugger hands over standard error together with standard output, so a line reads as standard output.',
      `At each declared stop: the executed source, up to 16 stack frames, and the locals of the stopped function with the fields of structs, classes and enums and the first ${SWIFT_REPLAY_MAX_ELEMENTS} elements of collections. A caller keeps its name and place, no values. A required value the debugger answers with \`<error: …>\` counts as unavailable.`,
      "The end: whether the test was reached, in which function, the program's exit code and the output lines that hold the test's name; or that the run was stopped or failed.",
    ],
    complete:
      'A replay is complete when the test was reached, every declared stop was reached with its source and values, the program exited by itself, and swiftTest.captureMissing is empty. An exit code other than 0 is an observed result.',
    route: [
      'Explain each stop in the chat while the run is paused there.',
      'Once the run reads ended, stopped or failed, read swiftTest.history: unavailable or failed saves nothing.',
      citableEventsHelp('swiftTest.historyUri', 'every stop and the end'),
      'Call codebook_explain_node_history with expectedRevision 0 (or the current revision), citing every explained stop (with its sourceHash), the end, and any output you rely on (with its channel).',
      "Say that the replay is saved only when swiftTest.learningCoverage is complete and swiftTest.captureMissing is empty; else name each missing part. Never mark the learner's understanding.",
      `Tell the learner that Save learning replay in the status bar keeps the replay. ${OPEN_SAVED_REPLAY_HELP}`,
    ],
  }
}

/**
 * Builds the `codebook://help/swift-test` resource.
 * Called by `readResource`.
 * @returns The help as data.
 * @example swiftTestHelp().profile // => 'swift-test'
 */
export function swiftTestHelp() {
  return {
    apiVersion: API_VERSION,
    sinceApi: SWIFT_TEST_API,
    profile: SWIFT_TEST_PROFILE,
    adapter: 'swiftc-command',
    configurationSchema: z.toJSONSchema(swiftTestConfigSchema, { io: 'input' }),
    summary:
      "Runs one Swift test of a program that holds its own tests, built by a command of the project that calls bare `swiftc`. After the learner confirms, Codebook starts that command with its own recorder in place of `swiftc`, reads the files, flags, arguments and variables, ends the command where it would start its program, compiles the same files once with `-g -Onone` in a private folder, and runs the program under its `codebook-lldb` debugger. The program runs all its tests; the declared stops pause only while the declared test's body runs. Nothing is written into the repository by Codebook.",
    prerequisites: [
      'macOS with Xcode or its Command Line Tools: `swiftc`, `clang` and `lldb-dap` of the developer directory `xcode-select -p` names. No debugger extension is needed.',
      'macOS Developer Mode enabled (`DevToolsSecurity -status`). The learner turns it on; never run that command for them.',
      'A trusted workspace that tracks `.swift` files.',
    ],
    command: [
      'Declare the executable file with which the project itself builds and runs its tests. Read it first: it must call `swiftc` by that name once, without optimization, and write the program outside the repository (for example into `mktemp -d`), then start it.',
      'The command runs up to the start of its program, so what it does before that happens for real. Nothing after that point runs, and it takes no arguments in this version.',
      'Not supported in this version: `swift test` and `swift build` (SwiftPM), XCTest, `xcodebuild`, `-O` builds, more than one `swiftc` call, and tests that open windows. Tell the learner, explain the code as source reasoning, and do not write a new build script into their project for this.',
    ],
    test: [
      "`testLine` is the first statement inside the test's body, not the line that opens the closure or function. When the compiler left no code for it (a constant such as `let side = 258`), Codebook waits on the next line with code, up to the next `{` of the body; it refuses the run and names that line when a declared stop stands on it. The program pauses there unseen, and Codebook reads which function holds it: `swiftTest.testFunction` in the run resource. It is the proof of the test that paused; tell the learner its name.",
      `\`testName\` is copied from the source, from where the test that holds \`testLine\` begins, at most ${SWIFT_TEST_NAME_SEARCH_LINES} lines above it; the name of another test is refused before the learner is asked. Prefer the id the program prints: \`swiftTest.result.testLines\` quotes the output lines that hold it.`,
      "A declared stop is the test's only when that function is on the stopped thread's own stack, below the stopped line. A stop only other tests reach reads as not reached.",
      `Work the test hands to another thread (a dispatch queue, a \`Task\`, an operation queue) runs without that function on its stack, and so does another test that runs at the same time; the debugger cannot tell them apart. Such a hit is passed without a pause and without values, and counted in \`swiftTest.unattributedHits\` (\`stopIndex\`, \`hits\`); the replay's end names it too, however the run ended. After ${LLDB_TEST_SCOPE_MAX_UNATTRIBUTED_HITS} of them the declared stops are taken back. Tell the learner, and put a stop where the test itself calls the code or reads the outcome.`,
      'An `async` test is followed up to its first `await`; what it runs after that is not.',
    ],
    confirmation: [
      'Before the command starts, the learner is asked in an editor dialog that names the command and the test. The run reads `confirming`; tell the learner to answer there. The chat cannot answer it, and another start is refused with `BUSY` meanwhile.',
      'A declined or unanswered dialog fails the run with `SWIFT_TEST_NOT_CONFIRMED`; nothing was built, run or recorded.',
    ],
    stops: [
      'Put a stop on a line with a statement of a `.swift` file the command compiles: the test itself or the code it calls. A line without code refuses the run before the program starts (`breakpoint-unbound`).',
      'Each stop pauses once, at its first hit in the test. The stops pause in the order the code runs: read `swiftTest.pause.stopIndex`.',
      'Values read as Swift writes them (`nil`, `true`, `some "x"`). A struct or class reads as its type and a collection as its count, so inspect their properties and elements.',
    ],
    walkthrough: [
      "1. Read the command, the test and the code it calls, and publish an article that cites every stop's line.",
      '2. Call `codebook_start` with `profile: "swift-test"` and the configuration below. Tell the learner first that the command and all tests of the program run.',
      '3. Read the run resource with `waitSeconds: 45`: it answers as soon as the editor asks the learner, the test pauses, or the run ends. At `confirming` ask the learner to answer the dialog and read again the same way; do not end your turn there and do not wait with a sleep command. A build takes seconds to minutes.',
      '4. At each `paused` stop read `swiftTest.pause` and explain it in the chat, then call `codebook_continue` with `swiftTest.continueArguments` (`answer: "next"`).',
      '5. At `learner-paused` ask the learner to continue in the debugger, then read the run again.',
      '6. At `ended` read `swiftTest.result`: `testReached`, `testLines` and `exitCode`. The exit code covers every test of the program; say what the program printed about the declared test, and do not call it passed or failed on the exit code alone.',
      '7. Save the explanation (section save), then call `codebook_stop`. The output stays in its terminal until the next run or a replay takes the column.',
    ],
    save: swiftTestSaveHelp(),
    configurationExample: {
      version: 1,
      adapter: 'swiftc-command',
      book: {
        bookId: '<bookId>',
        nodeId: '<nodeId>',
        revision: '<revision>',
        anchorIndex: 0,
      },
      command: 'scripts/unit-tests',
      testFile: 'Tests/PriceTests.swift',
      testHash: '<64-hex-sha256>',
      testName: 'P7',
      testLine: 41,
      source: {
        path: 'Sources/Price.swift',
        hash: '<64-hex-sha256>',
        line: 18,
        column: 5,
      },
      inspections: [{ path: 'price.amount', mode: 'value', required: true }],
    },
    limits: {
      commandTimeoutMs: SWIFT_COMMAND_RECORD_TIMEOUT_MS,
      buildTimeoutMs: SWIFT_TEST_BUILD_TIMEOUT_MS,
      runningTimeoutMs: SWIFT_TEST_RUN_TIMEOUT_MS,
      runTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
      stops: CONFIGURED_OBSERVATION_LIMIT,
    },
    anchors: {
      SWIFT_TEST_SOURCE_REFUSED: ERROR_RECOVERY.SWIFT_TEST_SOURCE_REFUSED,
      SWIFT_TEST_NOT_CONFIRMED: ERROR_RECOVERY.SWIFT_TEST_NOT_CONFIRMED,
      SWIFT_TEST_BUILD_FAILED: ERROR_RECOVERY.SWIFT_TEST_BUILD_FAILED,
      SWIFT_TEST_FAILED: ERROR_RECOVERY.SWIFT_TEST_FAILED,
    },
  }
}
