import {
  BUN_MINIMUM_VERSION,
  BUN_TEST_API,
  BUN_TEST_BUNFIG_HASH_LIMIT_BYTES,
  BUN_TEST_LOAD_TIME_STOP_TEXT,
  BUN_TEST_OUTSIDE_TEST_STOP_TEXT,
  BUN_TEST_REPORT_LIMIT_BYTES,
  BUN_VERSION_READ_TIMEOUT_MS,
  BYTES_PER_MIB,
  MILLISECONDS_PER_SECOND,
  REPOSITORY_RUN_TIMEOUT_MS,
} from './constants'
import { testFileAdapterMismatchText } from './utils/assertTestFileFitsAdapter'
import { bunTestFolderChangedText } from './utils/bunTestFolderChangedText'
import { bunTestRanAgainText } from './utils/bunTestRanAgainText'
import { nodeTestPlanChangedText } from './utils/nodeTestPlanChangedText'
import {
  BUN_TEST_NATIVE_WINDOWS_TEXT,
  bunTestRefusalOf,
} from './utils/requireBunTestRuntime'
import { BUN_LOOKUP_DESCRIPTION } from './utils/resolveBunRuntime'
import { severalBunTestsEnteredText } from './utils/severalBunTestsEnteredText'
import { unboundBunStopText } from './utils/unboundBunStopText'
import { unconfirmedBunTestWindowText } from './utils/unconfirmedBunTestWindowText'
import { BUN_REPORT_REFUSAL } from './utils/verifyBunTestResult'

/**
 * The `bunTest` section of `codebook://help/node-test`: when an agent declares `adapter: "bun-test"`, where and how Codebook runs the test, the title pattern, the refusals and failures with their exact sentences, and the limits.
 *
 * Why it exists: the rest of the node-test help is worded for Vitest (`vitest-node`), and a Bun test differs in its working folder, its title pattern (no listing, so a pattern that matches two tests is rejected after the run), its late arming and what a pause can save.
 * Called by {@link readResource} for `codebook://help/node-test`; the refusal sentences it lists, the start's (`refusals`) and those of Bun's report (`results`: {@link BUN_REPORT_REFUSAL}, at the reader's limit {@link BUN_TEST_REPORT_LIMIT_BYTES}), come from the same builders the run uses, so the help and the run cannot word them apart.
 * @returns The section, as JSON-serializable text.
 * @example nodeTestBunHelp().declare // => 'Declare adapter "bun-test" (API 1.47 or later) when the test file imports bun:test …'
 */
export function nodeTestBunHelp() {
  return {
    declare: `Declare adapter "bun-test" (API ${BUN_TEST_API} or later) when the test file imports bun:test or the package's test script runs bun test; a Vitest test keeps adapter "vitest-node". The adapter is declared, never detected: bun test also runs node:test and globals-only files, so a file's imports cannot choose it.`,
    workingFolder:
      "The test runs in its working folder: the nearest folder at or above the test file, inside the repository, that holds a package.json (the repository root when none does). That is where the package's own bun test runs and reads bunfig.toml. The run manifest names runner bun-test, workingFolder (repository-relative, . at the root), workingFolderHasBunfig and bunVersion, and not where Bun is installed.",
    prerequisite: `Bun ${BUN_MINIMUM_VERSION} or later, found as ${BUN_LOOKUP_DESCRIPTION}; the start checks it before the run's history begins. No external Node is needed: codebook.nodeExecutable names the Node that runs Vitest, and its missing entry in codebook_status holds a vitest-node start only. The editor must run on macOS, Linux or WSL (a window connected to WSL runs on Linux): on native Windows bunTest reads not ready without asking Bun, and a start is refused before anything is launched (refusals).`,
    command: `Codebook runs bun test --no-install --preload <its test bootstrap> --timeout=${REPOSITORY_RUN_TIMEOUT_MS} --reporter=junit --reporter-outfile=<a private report> --test-name-pattern=<the title pattern> ./<the test file from the working folder>, with Codebook's fixed environment (CI=true, NODE_ENV=test), in a process group of its own. The bootstrap opens the native debugger's endpoint and holds the tests in a beforeAll until Codebook armed the first declared stop; each later stop is armed during the previous pause.`,
    titlePattern: `testTitles are the titles as bun test names them: every enclosing describe title, outermost first, then the test title. Codebook joins them with one space, escapes every regular-expression character and anchors the pattern at both ends (^…$), because bun test matches --test-name-pattern against the titles joined by one space. Two tests whose titles join to the same text (they differ only in how they nest) both match one pattern: Bun has no listing, so both run, and the run is rejected after the fact from Bun's report ("${BUN_REPORT_REFUSAL.severalTests('<N>', '<testFile>', '<their title paths>')}"), with its stops attributed to no test (results says what that changes).`,
    refusals: [
      {
        code: 'INVALID_CONFIGURATION',
        when: "adapter bun-test, and the test file calls require('vitest') and loads no bun:test. A test file that also loads bun:test, by an import declaration or a require('bun:test') or import('bun:test') call, is not refused: the check cannot see whether a condition skips its require('vitest') (typeof Bun !== 'undefined' ? require('bun:test') : require('vitest')), and a require('vitest') that does run fails the run after it started. A test file that imports vitest (an import declaration, or import('vitest')) is not refused: Bun's test runner runs it as bun:test",
        message: testFileAdapterMismatchText('bun-test', '<testFile>'),
      },
      {
        code: 'INVALID_CONFIGURATION',
        when: "adapter vitest-node, and the test file imports bun:test with an import declaration, or loads it with a literal import('bun:test') or require('bun:test') and loads no vitest. An import declaration of bun:test is refused even beside vitest, since it loads bun:test before any of the file's code runs. A test file that also loads vitest, by an import declaration or a call, is not refused for an import('bun:test') or require('bun:test') call: the check cannot see whether a condition skips it (if (typeof Bun !== 'undefined') require('bun:test'), or an optional import('bun:test') whose failure the test catches), and a call of bun:test that does run fails the run after it started",
        message: testFileAdapterMismatchText('vitest-node', '<testFile>'),
      },
      {
        code: 'PREREQUISITE_MISSING',
        when: 'the editor runs on native Windows, where Codebook cannot yet check or end the Bun it would launch (a window connected to WSL runs on Linux and is not refused); nothing is launched and no Bun is asked',
        message: BUN_TEST_NATIVE_WINDOWS_TEXT,
      },
      {
        code: 'PREREQUISITE_MISSING',
        when: 'no Bun is found',
        message: bunTestRefusalOf({ state: 'none' }).message,
      },
      {
        code: 'PREREQUISITE_MISSING',
        when: `the Bun found is older than ${BUN_MINIMUM_VERSION}`,
        message: bunTestRefusalOf({ state: 'too-old', version: '<version>' })
          .message,
      },
      {
        code: 'PREREQUISITE_MISSING',
        when: 'the Bun found does not answer bun -e',
        message: bunTestRefusalOf({
          state: 'not-answering',
          failure: `<how it failed, for example: did not answer \`bun -e\` within ${BUN_VERSION_READ_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s>`,
        }).message,
      },
      {
        code: 'PREREQUISITE_MISSING',
        when: 'the release of the Bun found cannot be read',
        message: bunTestRefusalOf({ state: 'unreadable-identity' }).message,
      },
      {
        code: 'INVALID_CONFIGURATION',
        when: `the plan the start checked no longer holds at the launch: the working folder changed, a bunfig.toml appeared in it, its bunfig.toml is gone or holds other bytes (Codebook compares the SHA-256 of the bunfig.toml itself, not of a file it preloads; one larger than ${BUN_TEST_BUNFIG_HASH_LIMIT_BYTES / BYTES_PER_MIB} MiB is compared by its size, modification time and file id, and never read), the test file's path now leads to another file (a link moved), or the Bun found is another release or executable (Bun was updated, for example); nothing runs. The working folder, its bunfig.toml and the test file's path and SHA-256 are compared once more right before Bun starts, after Codebook looked for Bun again and opened the test output, so a bunfig.toml saved, a package.json added nearer the test, or a test file saved with other content or moved (a folder of its path replaced by a link to another checkout, for example) in the meantime is refused the same way, and Bun never starts, as it never does when the run is stopped or the test output is closed during these checks. The test file's path and SHA-256 are compared once more when Bun has loaded the file and no pause of the learner's holds the test, right before its first test is released: a test file saved with other content or moved since Bun started, also while a pause of the learner's held the test, is refused the same way (its top level has run by then, none of its tests)`,
        message: nodeTestPlanChangedText('<testFile>', '<what changed>'),
      },
      {
        code: 'RUNTIME_FAILED',
        when: 'the debugger never verifies a declared stop on its line while the stop is armed, once the test file has loaded for the first stop or during the previous pause for a later one (code the test loads later, or the line that holds the debugger’s own module-entry breakpoint), or no longer verifies the first stop right before the test is released to it, or a later stop right before the test is resumed to it: such an unverified stop is refused before the test runs on, unlike a verified stop the test never reaches, which ends the run at the test’s exit (results); for example the first stop at src/slug.ts:3',
        message: unboundBunStopText(
          { declaredStopIndex: 0, path: 'src/slug.ts', line: 3 },
          'test',
        ),
      },
      {
        code: 'RUNTIME_FAILED',
        when: 'the test process, in the run’s process group, runs in another folder than its working folder when the debugger is bound: Bun loads the test file while the debugger attaches, so a process.chdir() in the test file, in a module it imports or in a bunfig.toml preload moves it first; the run ends at once, before the test runs, instead of at the end of the attach’s wait. The folder is read once more when the test file has loaded, before the first stop is armed, so a process.chdir() that runs after the debugger was bound (behind an awaited initialization, for example) is refused the same way, and compared again in the step that releases the first test, so a process.chdir() that a timer of the test file runs while the first stop is armed or a pause holds the test is refused too, before any test runs. <folder> is the folder’s repository-relative path, or reads a folder outside the repository',
        message: bunTestFolderChangedText('<folder>', '<workingFolder>'),
      },
    ],
    results: [
      `The result is read from Bun's JUnit report, which must show exactly the cited test executed in the cited file; a test that ran and failed reads failed, never passed, also when Bun exits with code 0: the result then keeps both facts (nodeTest.testResult failed, Test failed · exit code 0), and the run's node-test.result event and the result in the history's events list hold reportStatus failed beside exitCode 0. An exit code 0 whose report cannot confirm the cited test still fails the run, and a report that shows the cited test passed while Bun exits with another code (a timer error in a beforeAll hook, or another describe block that threw, for example) reads failed with that exit code, as for Vitest. The report's refusals: "${BUN_REPORT_REFUSAL.noReport}" (Bun ended before it wrote one, for example when the test file failed to load), "${BUN_REPORT_REFUSAL.noReportBesideBunfig}" (instead, when the working folder holds a bunfig.toml: with such a setting Bun 1.4.5 writes its report only to that path, not to the one Codebook gives it), "${BUN_REPORT_REFUSAL.noMatch('<testFile>')}", "${BUN_REPORT_REFUSAL.errorBetweenTests('<testFile>')}", "${BUN_REPORT_REFUSAL.severalTests('<N>', '<testFile>', '<their title paths>')}", "${BUN_REPORT_REFUSAL.differentTest('<its title path>')}", "${BUN_REPORT_REFUSAL.otherFile('<file>')}", "${BUN_REPORT_REFUSAL.hookFailed('<testFile>')}", "${BUN_REPORT_REFUSAL.unreadable}" and "${BUN_REPORT_REFUSAL.tooLarge(BUN_TEST_REPORT_LIMIT_BYTES)}".`,
      `A stop the debugger verified but the test never reached (the test ended before it) ends the run as for Vitest, at the test's exit: "Owned Node test exited with code <n> before declared stop <N>. …", followed by the report's sentence when the report shows that the cited test did not run alone, otherwise by: ${BUN_TEST_LOAD_TIME_STOP_TEXT} When the stop paused only outside the cited test (limits), that last sentence reads instead: ${BUN_TEST_OUTSIDE_TEST_STOP_TEXT} A stop the debugger never verified does not get that far: it is refused while it is armed, before the test runs on, with "Declared stop <N> at <path>:<line> did not bind on Bun: …" (refusals).`,
      `When Bun's report cannot confirm that exactly the cited test ran (any of its refusals above, at the test's end or after an early exit), the run's stops are attributed to no test: none of them counts as the cited test's observation, since a stop names no test and two matched tests both ran. The history seals partial and its seal holds unattributedStops with the report's sentence as reason; nodeTest.captureMissing lists {kind: stop-attribution, reason}, so saved learning cannot be claimed; the learning asks no step for those stops (nodeTest.learningMissing names none of them, and they never count as explained); codebook_explain_node_history refuses a step that cites one with INVALID_REFERENCE, naming the stop, which Codebook could not attribute to the cited test, and the report's sentence (cite an output or the result instead, or give the step evidence unknown and no reference), also when the save was sent while the run recorded and is written only after the seal, since a save is checked against the history as it stands right before it is written, and learning saved while the run recorded that cites one no longer counts once the history is sealed: the test replay does not show it, while its learning-material resource still answers its revision, which counts as no learning, and lists each such step in withdrawnCitations (stepId, sequence and why), so save the material again with that revision as expectedRevision; the test replay's capture line shows the run's error, which names the report's sentence. Before the report is read, a pause at a declared stop after Bun had started a second test marks them too, caught at run time once that test starts ("${severalBunTestsEnteredText('<N>', '<testFile>', '<K>')}"): the pattern's second matched test reached the stop, or the cited test ran again through its retry or repeats option. Bun's report, once read, tells which, and the stops stay attributed to no test either way (limits). So does a pause at a declared stop whose test window Codebook could not read ("${unconfirmedBunTestWindowText('<testFile>', '<K>')}", limits), and no report undoes that, since Bun's report shows which test ran, never where a pause came from: the history seals partial even when the test passed. While the run attributes its stops to no test, its finalOutcome reads partial, never demonstrated, also when the test passed (nodeTest.testResult still reads passed). The run journals either withdrawal in the history as soon as it sees it, also when it captures no stop after that pause, and the sentence of a report that was read and refused as soon as it read the report; until the history is sealed, the withdrawal reaches every stop of the run: while the run records, codebook_explain_node_history refuses a step that cites one, the learning-material resource lists an earlier step that cites one in withdrawnCitations, and the history resource asks no step for those stops (learningMissing names none of them) and lists {kind: stop-attribution, reason} in captureMissing; a history interrupted when its window closed keeps the withdrawal. Otherwise only a report that was read and refused marks the stops: a run that ends before Bun's report is read (a Save or a stop at a pause of the first test Bun entered whose window Codebook read, the run's deadline, a continuation that failed before the test ended, or a window that closed and left its history interrupted), or that is stopped while the report is read, keeps its stops citable, since only a title path that joins like another test's makes them ambiguous, and nodeTest.captureMissing lists {kind: execution} instead, which already blocks a claim of saved learning.`,
    ],
    limits: [
      'No pause in code that runs while the file loads (module top level, describe callbacks, bunfig.toml preloads): Codebook arms a stop only once the file has loaded, so such a stop either never verifies and is refused while it is armed ("Declared stop <N> at <path>:<line> did not bind on Bun: …"), or verifies and is never reached, and the run ends at the test’s exit ("Owned Node test exited with code <n> before declared stop <N>. …"). No pause either in a module the test loads later: its stop never verifies and is refused the same way.',
      "A pause at a declared stop counts only while the cited test runs: the test bootstrap marks the test from Bun's beforeEach to its afterEach (the test file's own beforeEach and afterEach run inside, and so does a bunfig.toml test preload's afterEach, while that preload's beforeEach runs before the mark opens: Bun loads the preload first), so a pause at the stop in a beforeAll or afterAll hook (of the test file or of a describe), or in a bunfig.toml test preload's beforeEach, is not the test's observation. Codebook resumes such a pause when its own breakpoint alone made it (one that a breakpoint or step of the learner made too stays the learner's, as node-test.learner-paused), the run events show node-test.stop-outside-test with the stop's index, testsEntered (how many tests Bun had entered) and resumed (whether Codebook resumed the pause), and a stop the test itself never reaches ends the run at the test's exit with the reason results gives. A pause that the first stop's own breakpoint alone makes while the hold still keeps the tests waiting (a timer that the file set while it loaded runs the stop's line) holds nothing back: Codebook releases the test at it and resumes it, as outside the test. The work of a timer that the running test did not set is not the test's either, also when it runs while the test runs: a timer that the test file set while it loaded, or that a beforeAll hook set, for example. A callback of setTimeout, setInterval or setImmediate (also of node:timers) that fires while the test runs counts by who set it, past its awaits, in the timers it sets in turn and in what it starts or calls meanwhile (a server's or a socket's handlers, a listener of the test that it emits to, the afterEach hooks of a test that it ends with done(error)). A timer that the cited test, its beforeEach or its afterEach set stays the test's, and so does a timer that Bun's fake clock holds and the test fires (jest.advanceTimersByTime). Codebook cannot tell other work that began before the test apart, and counts it as the test's when it runs while the test runs, with the timers it sets: a promise that was already being waited for (an await or a .then of the test file, of a hook or of a timer's callback that fired before the test, also of node:timers/promises or Bun.sleep), an I/O or event callback (of a server or a connection opened before the test, for example), what another timer's callback runs bound to an earlier async context (AsyncLocalStorage.snapshot) past an await, the top level of a module that such a callback imports (import()), a timer that a bunfig.toml test preload set before the bootstrap loaded, and a timer set through a function that such a preload took then (a named import of a node:timers that it loaded first included) or that the test file put in its place (a third-party fake clock, for example). When the window cannot be read, or cannot tell the test's work from another timer's (the test's next attempt began inside that timer's callback, which failed the earlier attempt; or the work runs inside such a callback after it ran the event loop, as Bun's expect(promise).resolves does, where the test's own code after an await can run too, or in a timer set there), and when a bunfig.toml test preload made a timer function, or onTestFinished, beforeAll or afterAll of bun:test, irreplaceable, or imported bun:test with an import declaration or import() (Bun then hands the test file its own functions instead of Codebook's; a preload that reads it with require('bun:test') keeps the window), the pause is still captured and the run events show node-test.test-window-unconfirmed with the stop's index and the reason, but the run's stops are attributed to no test for good (results): the pause may have come from a beforeAll or afterAll hook or from another timer's work, which Bun's report cannot show.",
      "Only the declared inspections are saved: Bun shows a paused function's own variables as Closure (<function>) scopes, like an enclosing function's and the module's, so the replay keeps no automatic copy of the stop's scopes.",
      `Codebook raises only Bun's default test timeout (--timeout=${REPOSITORY_RUN_TIMEOUT_MS}): a test's own shorter timeout (test(name, fn, { timeout })) still fails that test while it is paused at a stop.`,
      `A test that Bun runs more than once through its retry or repeats option (test(name, fn, { retry }) or { repeats }) is one test case in Bun's report, which shows only its last attempt's result, and what an earlier attempt left behind can run on in a later one (a promise it was waiting for when its own shorter timeout failed it, for example), where nothing tells it from that attempt's work. The test bootstrap counts the attempts and writes the count once the tests ended, so when Bun ran the cited test more than once, the run's stops are attributed to no test for good, also when the last attempt passed, and the history seals partial ("${bunTestRanAgainText('<testFile>', '<M>')}"); so are they when Codebook could not read the count once the test ended ("${bunTestRanAgainText('<testFile>', undefined)}"), also after an afterEach hook of the file failed: Bun then runs no more of them and none of the test's onTestFinished callbacks, so the bootstrap writes no count, and the test's window stays open until the next beforeAll or afterAll hook of the test file or of a describe begins, where a pause reads outside the cited test. A test whose first attempt passes keeps its stops, also with a retry option.`,
      "The options of the package's test script (--env-file and others) are not used: Codebook runs its own fixed command and environment; the working folder's bunfig.toml still applies.",
    ],
  }
}
