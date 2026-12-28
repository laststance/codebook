import { z } from 'zod'

import {
  API_VERSION,
  CONFIGURED_OBSERVATION_LIMIT,
  EXPLAIN_A_STOP,
  LLDB_TEST_SCOPE_MAX_UNATTRIBUTED_HITS,
  OPEN_SAVED_REPLAY_HELP,
  SWIFT_COMMAND_RECORD_TIMEOUT_MS,
  SWIFT_PACKAGE_BUILD_SILENCE_TIMEOUT_MS,
  SWIFT_PACKAGE_BUILD_TIMEOUT_MS,
  SWIFT_REPLAY_MAX_ELEMENTS,
  SWIFT_TEST_API,
  SWIFT_TEST_BUILD_TIMEOUT_MS,
  SWIFT_TEST_NAME_SEARCH_LINES,
  SWIFT_TEST_PROFILE,
  PROGRAM_RUNNING_TIMEOUT_MS,
  SWIFT_WHOLE_RUN_TIMEOUT_MS,
} from './constants'
import { ERROR_RECOVERY } from './errors'
import { swiftTestConfigSchema } from './swiftTestConfigSchemas'
import { citableEventsHelp } from './utils/citableEventsHelp'
import { keptReplayHelp } from './utils/keptReplayHelp'

/** Builds the `save` section: what is recorded, when a replay is complete, and how the chat saves its explanation. */
function swiftTestSaveHelp() {
  return {
    summary:
      'A confirmed swift-test run is saved as a Swift test replay: recording starts after the learner confirmed, the history seals when the program ends, fails or is stopped, the chat saves its explanation through codebook_explain_node_history, and the learner keeps it with Save learning replay. Opening the replay builds and runs nothing.',
    requires: `codebook_status reports API ${SWIFT_TEST_API} or later.`,
    recorded: [
      "The test's name with the package's folder, or with the project's command, the test's file and line and the number of Swift files compiled; and the versions of Swift and lldb-dap.",
      'Each output line of the program, with secrets masked, private folders hidden and terminal colors left out. The debugger hands over standard error together with standard output, so a line reads as standard output.',
      `At each declared stop: the executed source, up to 16 stack frames, and the locals of the stopped function with the fields of structs, classes and enums and the first ${SWIFT_REPLAY_MAX_ELEMENTS} elements of collections. A caller keeps its name and place, no values. A required value the debugger answers with \`<error: …>\` counts as unavailable.`,
      "The end: whether the test was reached, in which function (swiftc-command), the program's exit code and the output lines that speak of the test; or that the run was stopped or failed.",
    ],
    complete:
      'A replay is complete when the test was reached, every declared stop was reached with its source and values, the program exited by itself, and swiftTest.captureMissing is empty. An exit code other than 0 is an observed result.',
    route: [
      'Explain each stop in the chat while the run is paused there.',
      'Once the run reads ended, stopped or failed, read swiftTest.history: unavailable or failed saves nothing.',
      citableEventsHelp('swiftTest.historyUri', 'every stop and the end'),
      'Call codebook_explain_node_history with expectedRevision 0 (or the current revision) and steps that answer the question. Each observed step cites the recorded entry it rests on: a stop (with its sourceHash), a line of the output (with its channel) or the end.',
      keptReplayHelp('swiftTest'),
      "Never mark the learner's understanding.",
      `Tell the learner that Save learning replay in the status bar keeps the replay. ${OPEN_SAVED_REPLAY_HELP}`,
    ],
  }
}

/** The article a declaration cites, as both examples name it. */
const EXAMPLE_BOOK = {
  bookId: '<bookId>',
  nodeId: '<nodeId>',
  revision: 1,
  anchorIndex: 0,
}

/** The stop of both examples. */
const EXAMPLE_STOP = {
  source: {
    path: 'Sources/Pricing/Price.swift',
    hash: '<64-hex-sha256>',
    line: 18,
    column: 5,
  },
  inspections: [{ path: 'price.amount', mode: 'value', required: true }],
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
    adapters: {
      'swift-package':
        'A test of a Swift package (a folder with a `Package.swift`), written with XCTest or Swift Testing: what `swift test` runs. Take this one whenever the repository has a package. Section package.',
      'swiftc-command':
        'A test of a program that holds its own tests and that an executable file of the repository builds with bare `swiftc`. Sections command and test.',
    },
    configurationSchema: z.toJSONSchema(swiftTestConfigSchema, { io: 'input' }),
    summary:
      "Runs one Swift test of the repository under Codebook's `codebook-lldb` debugger, after the learner confirms, and pauses at the declared stops. swift-package: Codebook runs `swift build --build-tests` in the package, looks the test up in `swift test list`, and starts the runner that `swift test` starts, for this one test. swiftc-command: Codebook starts the project's command with its own recorder in place of `swiftc`, ends it where it would start its program, compiles the same files once with `-g -Onone` in a private folder and runs that program, which runs all its tests; the declared stops pause only while the declared test's body runs.",
    prerequisites: [
      'macOS with Xcode, selected with `xcode-select` (`xcode-select -p` names it). The Command Line Tools alone have no XCTest and may not find Swift Testing; `swift test` fails with them in the same way. For swiftc-command they are enough. No debugger extension is needed.',
      'macOS Developer Mode enabled (`DevToolsSecurity -status`). The learner turns it on; never run that command for them.',
      'A trusted workspace that tracks `.swift` files.',
    ],
    package: [
      '`packageRoot` is the folder that holds the `Package.swift`: "." or a folder such as "packages/pricing". Every path of the declaration stays relative to the repository root.',
      "`testName` is the test's whole name as `swift test list` prints it: `<test target>.<class>/<method>` for XCTest, such as `PricingTests.DiscountTests/testCutsPrice`; `<test target>.<suite>/<function>(<labels>)` for Swift Testing, such as `PricingTests.DiscountSuite/cutsPrice()`, `PricingTests.cutsPrice(percent:)` for a function outside a suite, `PricingTests.Outer/Inner/deep()` in nested suites. Where two files declare a test of one name, the test's place in its source stands behind it: `PricingTests.cutsPrice()/Sales.swift:4:2`. A function's own name counts, not the title in `@Test(\"…\")`; a `-` in the target's name reads `_`. Write it from the source, without running the command.",
      'Only this test runs, so every declared stop is its own, also on another thread, in a `Task` and after an `await`. A test with several arguments runs them all, some at the same time; a stop pauses at its first hit, and the values there say for which argument.',
      'The build is the one of `swift test`: it runs the manifest, macros and plugins of the package, writes to its `.build` folder, reuses what the learner built there, and downloads dependencies that are missing (it may write or change `Package.resolved`). The learner sees its lines in the Codebook terminal. A first build can take minutes.',
      'A package made for iOS, watchOS, tvOS or visionOS alone runs only when its tests also compile for macOS (`platform-unsupported` otherwise): nothing runs in a simulator or on a device. An Xcode project without a `Package.swift` is not supported in this version, nor is `swift run`: tell the learner, and explain the code as source reasoning.',
    ],
    command: [
      'For swiftc-command. Declare the executable file with which the project itself builds and runs its tests. Read it first: it must call `swiftc` by that name once, without optimization, and write the program outside the repository (for example into `mktemp -d`), then start it.',
      'The command runs up to the start of its program, so what it does before that happens for real. Nothing after that point runs, and it takes no arguments in this version.',
      'Not supported in this version: `xcodebuild`, `-O` builds, more than one `swiftc` call, and tests that open windows. A command that calls `swift test` or `swift build` belongs to a package: declare the package. Else tell the learner, explain the code as source reasoning, and do not write a new build script into their project for this.',
    ],
    test: [
      "For swiftc-command. `testLine` is the first statement inside the test's body, not the line that opens the closure or function. When the compiler left no code for it (a constant such as `let limit = 10`), Codebook waits on the next line with code, up to the next `{` of the body; it refuses the run and names that line when a declared stop stands on it. The program pauses there unseen, and Codebook reads which function holds it: `swiftTest.testFunction` in the run resource. It is the proof of the test that paused; tell the learner its name.",
      `\`testName\` is copied from the source, from where the test that holds \`testLine\` begins, at most ${SWIFT_TEST_NAME_SEARCH_LINES} lines above it; the name of another test is refused before the learner is asked. Prefer the name the program prints: \`swiftTest.result.testLines\` quotes the output lines that hold it.`,
      "A declared stop is the test's only when that function is on the stopped thread's own stack, below the stopped line. A stop only other tests reach reads as not reached.",
      `Work the test hands to another thread (a dispatch queue, a \`Task\`, an operation queue) runs without that function on its stack, and so does another test that runs at the same time; the debugger cannot tell them apart. Such a hit is passed without a pause and without values, and counted in \`swiftTest.unattributedHits\` (\`stopIndex\`, \`hits\`); the replay's end names it too, however the run ended. After ${LLDB_TEST_SCOPE_MAX_UNATTRIBUTED_HITS} of them the declared stops are taken back. Tell the learner, and put a stop where the test itself calls the code or reads the outcome.`,
      'An `async` test is followed up to its first `await`; what it runs after that is not.',
    ],
    confirmation: [
      'Before anything of the project runs, the learner is asked in an editor dialog that names the test and the package or the command. The run reads `confirming`; tell the learner to answer there. The chat cannot answer it, and another start is refused with `BUSY` meanwhile.',
      'A declined or unanswered dialog fails the run with `SWIFT_TEST_NOT_CONFIRMED`; nothing was built, run or recorded.',
    ],
    stops: [
      'Put a stop on a line with a statement of a `.swift` file that is compiled into the test: the test itself or the code it calls. A line without code refuses the run before the test starts (`breakpoint-unbound`).',
      "A line that begins with a macro (`#expect(…)`, `#require(…)`) is refused in the same way: its code is the macro's, without the test's variables. Stop on the line before it, or in the code it calls.",
      'Each stop pauses once, at its first hit in the test. The stops pause in the order the code runs: read `swiftTest.pause.stopIndex`.',
      'Values read as Swift writes them (`nil`, `true`, `some "x"`). A struct or class reads as its type and a collection as its count, so inspect their properties and elements.',
    ],
    walkthrough: [
      "1. Read the test and the code it calls (for swiftc-command the command too), and publish an article that cites every stop's line; one short sentence of text is enough.",
      '2. Call `codebook_start` with `profile: "swift-test"` and a configuration: `configurationExample` for a package, `commandExample` for a program that a script builds. Tell the learner first what will be built and run.',
      '3. Read the run resource with `waitSeconds: 45`: it answers as soon as the editor asks the learner, the test pauses, or the run ends. At `confirming` ask the learner to answer the dialog and read again the same way; do not end your turn there and do not wait with a sleep command. A build takes seconds to minutes.',
      `4. At each \`paused\` stop read \`swiftTest.pause\` and ${EXPLAIN_A_STOP}. Then call \`codebook_continue\` with \`swiftTest.continueArguments\` (\`answer: "next"\`).`,
      '5. At `learner-paused` ask the learner to continue in the debugger, then read the run again.',
      "6. At `ended` read `swiftTest.result`: `testReached`, `testLines` and `exitCode`. Say what `testLines` says about the test; a package's runner writes there whether it passed, failed or was skipped. With swiftc-command the exit code covers every test of the program, so do not call the test passed or failed on the exit code alone.",
      '7. Save the explanation (section save), then call `codebook_stop`. The output stays in its terminal until the next run or a replay takes the column.',
    ],
    save: swiftTestSaveHelp(),
    configurationExample: {
      version: 1,
      adapter: 'swift-package',
      book: EXAMPLE_BOOK,
      packageRoot: '.',
      testName: 'PricingTests.DiscountTests/testCutsPrice',
      ...EXAMPLE_STOP,
    },
    commandExample: {
      version: 1,
      adapter: 'swiftc-command',
      book: EXAMPLE_BOOK,
      command: 'scripts/run-tests',
      testFile: 'Tests/PriceTests.swift',
      testHash: '<64-hex-sha256>',
      testName: 'testRoundsUp',
      testLine: 41,
      ...EXAMPLE_STOP,
    },
    limits: {
      packageBuildTimeoutMs: SWIFT_PACKAGE_BUILD_TIMEOUT_MS,
      packageBuildSilenceTimeoutMs: SWIFT_PACKAGE_BUILD_SILENCE_TIMEOUT_MS,
      commandTimeoutMs: SWIFT_COMMAND_RECORD_TIMEOUT_MS,
      buildTimeoutMs: SWIFT_TEST_BUILD_TIMEOUT_MS,
      runningTimeoutMs: PROGRAM_RUNNING_TIMEOUT_MS,
      runTimeoutMs: SWIFT_WHOLE_RUN_TIMEOUT_MS,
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
