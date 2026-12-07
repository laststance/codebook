import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { nodeTestBunHelp } from '../nodeTestBunHelp'

/**
 * Reads a file the extension package ships; tests run from `dist/tests`.
 * @param segments - The path below the package root.
 * @returns The file's text.
 * @example await readPackaged('README.md')
 */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

/**
 * Gives the README's section on Bun's test runner, from its heading to the next heading of the same level.
 * @param readme - The packaged README's text.
 * @returns The section's text, or an empty string when the heading is missing.
 * @example bunTestSectionOf('#### Tests on Bun\'s test runner (MCP API 1.47)\n…\n#### Terms') // => '#### Tests on Bun\'s test runner (MCP API 1.47)\n…' // pregate-literal: API_VERSION=1.47 the README heading names the API that added the bun-test adapter, not the current API
 */
function bunTestSectionOf(readme: string): string {
  // pregate-literal: API_VERSION=1.47 the README heading names the API that added the bun-test adapter, not the current API
  const start = readme.indexOf("#### Tests on Bun's test runner (MCP API 1.47)")
  if (start < 0) return ''
  const end = readme.indexOf('\n#### ', start + 1)
  return readme.slice(start, end < 0 ? undefined : end)
}

// Value: protects=the README tells a learner how a test on Bun's test runner is declared, where it runs, what Codebook starts and what status reports, in the help's own words; fails_when=the section, the adapter, the working folder, the command or the bunTest status field is dropped from the README; no_claim=that the run behaves this way (the run's tests and the native checks show that)
test("the README explains how a test on Bun's test runner is declared, where it runs and what Codebook starts", async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const section = bunTestSectionOf(readme)
  const missing = [
    'when the chat declares `adapter: "bun-test"`',
    // pregate-literal: API_VERSION=1.47 the README sentence names the API that added the bun-test adapter, not the current API
    'only when `codebook_status` reports MCP API 1.47 or later and Bun ready for `node-test`',
    'Install Bun 1.4.4 or later',
    '`bunTest` (`ready`, `missing`, `version`) beside `vitestSearch`',
    'the nearest folder at or above the test file, inside the repository, that holds a `package.json` (the repository root when none does)',
    "It starts only `bun test --no-install --preload <Codebook's test bootstrap> --timeout=600000 --reporter=junit",
    '`runner` `bun-test`, `workingFolder`',
    'header version 3',
    '`Bun test · test/core/redirect.test.ts › Redirect › handles redirect with explicit status`',
  ].filter((phrase) => !section.includes(phrase))
  // Assert
  assert.deepEqual(missing, [])
})

// Value: protects=every sentence Bun's report can refuse a run with, as the help quotes it, also stands in the README a learner reads; fails_when=a refusal the help lists (and the run prints) is missing from, or worded differently in, the README section; why_new=Cycle 0156's README section on Bun's test runner; why_changed=crf#48 (Cycle 0156 /gstack-ship final-range CodeRabbit CLI pass): the help now quotes a tenth refusal, the no-report sentence of a run whose working folder holds a bunfig.toml; seam=none; no_claim=that the reader raises these sentences (verifyBunTestResult's tests do)
test("the README quotes every report refusal the node-test help lists for Bun's test runner", async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const [reportResults] = nodeTestBunHelp().results
  // Act
  const quoted = [...(reportResults ?? '').matchAll(/"([^"]+)"/g)].map(
    ([, sentence]) => sentence ?? '',
  )
  const section = bunTestSectionOf(readme)
  const missing = quoted.filter((sentence) => !section.includes(sentence))
  // Assert
  assert.equal(quoted.length, 10)
  assert.deepEqual(missing, [])
})

// Value: protects=the README tells a learner which Bun pauses count: a pause at a declared stop only while the cited test runs (from Bun's beforeEach to its afterEach), a hook's pause resumed unless the learner's own breakpoint or step made it too, the events that show it and the fields they keep, the stop the test never reaches ending at its exit, and the event an unreadable window journals (its attribution: the test below); fails_when=the README still reads as if every pause at a declared stop were the test's (a learner then takes a beforeAll or afterAll hook's values for the test's), or drops the event names the run journals or the fields its events list keeps of them; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice): the run now counts a Bun pause only inside the cited test's window; seam=none; why_new=Cycle 0156 /gstack-ship pass 2 (specialist api-contract): the run's events list now keeps the fields of both events, which the README names; seam=none; why_new=Cycle 0156 /gstack-ship pass 3 (p3/red-team#2): a bunfig.toml test preload's beforeEach runs before the bootstrap's mark opens and its afterEach inside it, so the README names that preload's beforeEach among the places outside the test (the run's outside-test reason says the same); seam=none; why_changed=Cycle 0157 (crf#08): the work of a timer that the running test did not set is outside the test too, and a pause of the run's own first stop before the release holds nothing back, so the README names both; seam=none; no_claim=that the run behaves this way (the run's harness tests and the real-Bun tests show it)
test('the README says a Bun pause at a declared stop counts only while the cited test runs, and names the events of the other pauses', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const section = bunTestSectionOf(readme)
  const missing = [
    "A pause at a declared stop counts only while the cited test runs: the bootstrap marks the test from Bun's `beforeEach` to its `afterEach`",
    "(the test file's own `beforeEach` and `afterEach` run inside, and so does the `afterEach` of a `bunfig.toml` test preload, while that preload's `beforeEach` runs before the mark opens: Bun loads the preload first)",
    "so a pause there in a `beforeAll` or `afterAll` hook, or in a `bunfig.toml` test preload's `beforeEach`, is not the test's observation. Neither is a pause there in the work of a timer that the running test did not set, such as one that the test file set while it loaded, also when that work runs while the test runs (see Limits). Codebook resumes such a pause (one that your own breakpoint or step made too stays yours), the run's events show `node-test.stop-outside-test` with the stop's `index`, `testsEntered` (how many tests Bun had entered) and `resumed` (whether Codebook resumed the pause)",
    "ends the run at the test's exit, saying that the stop paused only outside the cited test.",
    "`node-test.test-window-unconfirmed` with the stop's `index` and the `reason`",
    "A pause that the first stop's own breakpoint alone makes before that release (a timer that the file set while it loaded runs the stop's line) holds nothing back: Codebook releases the test at it and resumes it, as outside the test. The hold is released only while the test file Bun loaded still has its `testHash` at the cited path once no pause of yours holds the test",
  ].filter((phrase) => !section.includes(phrase))
  // Assert
  assert.deepEqual(missing, [])
})

// Value: protects=crf#08 in the README: a learner reads which timers' work is not the cited test's though it runs while the test runs (set while the file loaded or by a beforeAll hook, past its awaits, in the timers it sets and in what it opens), which timers stay the test's, which other work Codebook cannot tell apart and counts as the test's, and when it attributes no stop instead; fails_when=the README still says that a load-time or beforeAll timer's work counts as the test's, leaves out the promises, I/O callbacks and early-taken timer functions it still counts, or does not say when the window cannot tell; why_new=Cycle 0157 tells another timer's work apart on Bun; why_changed=/gstack-ship pass 1 (F1-B, F1-E): the window cannot tell work inside another timer's callback after it ran the event loop, and keeps none beside a bunfig.toml preload that imported bun:test or made one of the functions the bootstrap replaces irreplaceable, so the README names both; why_changed=/gstack-ship pass 2 (A3, A4): the window keeps none beside a bunfig.toml preload, or a module it loads, that names bun:test or Bun.jest or uses Bun's test functions as globals (a preload that reads bun:test with require no longer keeps it), keeps it beside one whose modules do neither, and cannot tell a test that began inside a timer's callback that fired before it, once that callback ran the event loop, so the README names them; why_changed=/gstack-ship pass 3 (S1, S2, S3): the window keeps none beside such a module that names jest while one of them names Bun or the bun module, or that cannot be read, and Codebook reads no file that Bun loads as data unless a loader setting can run it as code, so the README names them (bunTestPreloadScan.test.ts pins the clause too); seam=none; no_claim=that the run tells the work apart this way (the real-Bun window tests and the run's harness tests show it)
test('the README says whose timers’ work counts as the cited Bun test’s, and which work Codebook cannot tell apart', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const section = bunTestSectionOf(readme)
  const missing = [
    "The work of a timer that the running test did not set is not the test's, also when it runs while the test runs: a timer that the test file set while it loaded, or that a `beforeAll` hook set, for example.",
    "A callback of `setTimeout`, `setInterval` or `setImmediate` (also of `node:timers`) that fires while the test runs counts by who set it, past its `await`s, in the timers it sets in turn and in what it starts or calls meanwhile (a server's or a socket's handlers, a listener of the test that it emits to, the `afterEach` hooks of a test that it ends with `done(error)`).",
    "A timer that the cited test, its `beforeEach` or its `afterEach` set stays the test's, and so does a timer that Bun's fake clock holds and the test fires (`jest.advanceTimersByTime`).",
    "Codebook cannot tell other work that began before the test apart, and counts it as the test's when it runs while the test runs, with the timers it sets: a promise that was already being waited for (an `await` or a `.then` of the test file, of a hook or of a timer's callback that fired before the test, also of `node:timers/promises` or `Bun.sleep`), an I/O or event callback (of a server or a connection opened before the test, for example), what another timer's callback runs bound to an earlier async context (`AsyncLocalStorage.snapshot`) past an `await`, the top level of a module that such a callback imports (`import()`), a timer that a `bunfig.toml` test preload set before the bootstrap loaded, and a timer set through a function that such a preload took then (a named import of a `node:timers` that it loaded first included) or that the test file put in its place (a third-party fake clock, for example).",
    "When the window cannot be read, or cannot tell the test's work from another timer's (the test's next attempt began inside that timer's callback, which failed the earlier attempt; or the work runs inside such a callback after it ran the event loop, as Bun's `expect(promise).resolves` does, where the test's own code after an `await` can run too, or in a timer set there; or the test began inside the callback of a timer that fired before it, once that callback ran the event loop, as a `beforeAll` hook's timer can), and when a `bunfig.toml` test preload made a timer function, or `onTestFinished`, `beforeAll` or `afterAll` of `bun:test`, irreplaceable, or when that preload, or a module it loads, names `bun:test` (an import declaration, `require('bun:test')` or `import()`), or names `jest` while one of these modules names `Bun` or the `bun` module (Bun's `jest` hands out the same functions under any name, as in `const { jest: api } = Bun` or `import { jest } from 'bun'`), or cannot be read, or uses Bun's test functions as globals without importing them (it runs before Codebook's test bootstrap, so it could keep Bun's own functions, which Codebook's do not reach; a preload whose modules do none of this, such as one that only registers happy-dom's globals, keeps the window, and Codebook does not read a file that Bun loads as data, such as a `package.json` with a script named `bun:test` or a TOML, YAML, text or WebAssembly file, unless the working folder's `bunfig.toml` names a loader, or a module names a code loader in an import attribute or a plugin, such as `with { type: 'ts' }`, which can run such a file as code), the pause at a declared stop is still captured",
    "the pause may have come from a `beforeAll` or `afterAll` hook or from another timer's work, which Bun's report cannot show",
  ].filter((phrase) => !section.includes(phrase))
  // Assert
  assert.deepEqual(missing, [])
  assert.ok(!section.includes('not by who started the work'))
  assert.ok(
    !section.includes(
      "a preload that reads it with `require('bun:test')` keeps the window",
    ),
  )
})

// Value: protects=the README tells a learner why Codebook's own frames can show in the native debugger's Call Stack of a Bun test, that the test replay shows none of them, and that the callbacks the bootstrap runs keep the learner's AsyncLocalStorage values; fails_when=the README says nothing of them, promises a live Call Stack without them, or drops the AsyncLocalStorage sentence; why_new=Cycle 0157: the test bootstrap runs the callbacks of the test's timers; why_changed=/gstack-ship pass 1 (F1-A): the bootstrap no longer empties the learner's stores in a callback it runs unmarked, so the README says so; why_changed=/gstack-ship pass 2 (A2): an onTestFinished callback registered in another timer's work, or in the test's own timer that fires inside it, keeps the values it was registered with, and Bun ends one without a done there also when the test registered it inside a context of its own, where Bun alone waits for that done, so the README says both; why_changed=/gstack-ship pass 3 (F1): Codebook registers such a callback apart, so the run attributes no stop to the cited test and the history seals partial with the run's sentence, which the README now says instead (its own pin: bunTestCallbackApart.test.ts); seam=none; no_claim=the editor's own words for skipped frames, and that Bun keeps the values (the real-Bun poller and onTestFinished tests show it)
test('the README says where the test bootstrap’s frames show, and that the test replay leaves them out', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const section = bunTestSectionOf(readme)
  // Assert
  assert.ok(
    section.includes(
      "Codebook's test bootstrap runs the callbacks of the test's timers, so the native debugger's Call Stack can show its frames between the test's own, greyed out as skipped. The test replay's Call Stack leaves them out. The stack of an error thrown in such a callback names them, also in the test's output. The bootstrap runs each callback with the `AsyncLocalStorage` values that Bun gives it without Codebook, and so does an `onTestFinished` callback that the test registers in another timer's work or in its own timer that fires inside such work: Codebook registers such a callback outside the test's async context, so Bun ends it also when it takes no `done`, where Bun alone could wait for that `done` and fail the test by its timeout (when the test registered it inside an `AsyncLocalStorage` context of its own), and the run then attributes no stop to the cited test, as after a refused report: the history seals partial even when the test passed, with `Codebook registered an onTestFinished callback that the cited test of <testFile> registered in another timer's work, … (…)`.",
    ),
  )
})

// Value: protects=the README tells a learner that a Bun test ending right after its last stop still reads its result although Bun exited before the debugger answered Codebook's final Continue, and when such a refusal still fails the run; fails_when=the README says nothing of the refused final Continue (a learner then cannot tell why a passing short test once failed with the debugger's refusal and now reads its result) or drops the 2-second wait for the test process's exit that decides it; why_new=Cycle 0157 (OCR delegate 2): the run takes a refused final Continue for an accepted one once the test process ended; seam=none; no_claim=that the run behaves this way (ownedNodeTestRunBun's tests show it)
test('the README says a Bun test that exits before the debugger answers the final Continue still reads its result', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const section = bunTestSectionOf(readme)
  // Assert
  assert.ok(
    section.includes(
      "A test that ends right after its last stop can let Bun exit before the debugger answers Codebook's final Continue: the run then takes the debugger's refusal of that Continue for an accepted one and reads the result from Bun's report, and only a refusal while the test process still runs 2 seconds later fails the run.",
    ),
  )
})

// Value: protects=F2-K (Cycle 0157 /gstack-ship pass 1, native adversarial Low): the README's node-test paragraph tells a learner that a refused final Continue after the test process ended is taken for an accepted one for a Vitest test as for a Bun test, that the run's events show node-test.final-continue-refused with the debugger's words as its reason (private paths hidden) and its elapsedMs, and that a stop during the 2 seconds the run waits for the exit stops the run without that event; fails_when=the README describes that behavior for Bun alone (a Vitest run then takes a refusal for a Continue without a word), names no event for it, says nothing of what the event holds, or lets a learner read the event after a stop as a refusal the run accepted; why_new=the run takes such a refusal for an accepted one for every runner and now journals it; why_changed=B4 and B5 (Cycle 0157 /gstack-ship pass 2): the events list now shows the event's reason and elapsedMs, and a stop during that wait journals no such event; seam=none; no_claim=that the run and the service behave this way (the ownedNodeTestRunBun and nodeTestBunReportRefusal tests show it)
test('the README says a Vitest or Bun test whose final Continue the debugger refuses after its process ended still reads its result, and names the event, what it holds and the stop that leaves it out', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const hasSentence = readme.includes(
    "A test that ends right after its last stop can let its process exit before the debugger answers Codebook's final Continue, a Vitest test as a Bun test: the run then takes the debugger's refusal of that Continue for an accepted one and reads the result from the test runner's report, the run's events show `node-test.final-continue-refused` with the debugger's words as its `reason` (private paths hidden) and its `elapsedMs`, and only a refusal while the test process still runs 2 seconds later fails the run; a stop during those 2 seconds stops the run without that event.",
  )
  // Assert
  assert.equal(hasSentence, true)
})

// Value: protects=p1/outside-voice#3 in the README: a run saved or stopped at a pause read after Bun started a second test has its stops attributed to no test before Bun's report, with the run's own sentence, until the report confirms the cited test, while a pause of the first test Bun entered keeps them citable; fails_when=the README still says every run saved before its report keeps its stops citable (a learner then claims a second test's stop as the cited test's), or drops the retry and repeats case the report tells apart; why_new=the run now withdraws the stops' attribution at such a pause; seam=none; why_new=Cycle 0156 /gstack-ship pass 3 (p3/adversarial-native#1): a confirming report ends that withdrawal only when every stop paused in the test's last attempt, so the sentence names that and points to Limits; seam=none; why_new=Cycle 0156 /gstack-ship final-range pass (crf#21): the confirming report ends the withdrawal only when Codebook could also read how many times Bun ran the cited test, so the sentence names that; seam=none; no_claim=that the run and the seal behave this way (ownedNodeTestRunBun and nodeTestBunReportRefusal tests)
test('the README says a pause after Bun started a second test withdraws the stops’ attribution before Bun’s report', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const section = bunTestSectionOf(readme)
  const missing = [
    'and, before the report, from a pause at a declared stop after Bun has started a second test, caught at run time once that test starts',
    'or the cited test ran again through its `retry` or `repeats` option, so a run saved or stopped at such a pause has its stops attributed to no test too',
    "`Bun had entered <N> tests of <testFile> when declared stop <K> paused (…)`. Bun's report, once read, tells which, and the stops stay attributed to no test either way (see Limits).",
    'Otherwise only a report that was read and refused does this: a run saved or stopped at a pause of the first test Bun entered',
  ].filter((phrase) => !section.includes(phrase))
  // Assert
  assert.deepEqual(missing, [])
})

// Value: protects=p3/adversarial-native#1 in the README, widened by Cycle 0157's review round: a test that Bun runs more than once through its retry or repeats option is one test case whose last attempt's result Bun's report shows, and an earlier attempt's work can run on in a later one, so every run in which Bun ran the cited test more than once, or whose count Codebook could not read, has its stops attributed to no test for good, also when the last attempt passed, while a test whose first attempt passes keeps them; fails_when=the README still says that stops of the last attempt stay citable (a learner then takes an earlier attempt's leftover work for the passing attempt's), or drops the retry and repeats limit; why_changed=two CodeRabbit passes of Cycle 0157's review round: an earlier attempt's callback that awaits across the attempts reaches a stop in the last one; why_changed=/gstack-ship pass 1 (F1-C): a window that a failed afterEach hook left open closes at the file's next beforeAll or afterAll hook, where a pause reads outside the cited test, so the README says so instead of an open window through afterAll; seam=none; no_claim=that the run withdraws the stops after a retry (ownedNodeTestRunBun's retry tests show it)
test('the README says a Bun test that its retry or repeats option ran again has its stops attributed to no test for good', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const section = bunTestSectionOf(readme)
  const missing = [
    "- A test that Bun runs more than once through its `retry` or `repeats` option is one test case in Bun's report, which shows only its last attempt's result, and what an earlier attempt left behind can run on in a later one",
    "so when Bun ran the cited test more than once, the run's stops are attributed to no test for good, also when the last attempt passed, and the history seals partial",
    '`Bun ran the cited test of <testFile> <M> times (its retry or repeats option ran it again), and work of an earlier attempt can run on in a later one, …`',
    '`Codebook could not read how many times Bun ran the cited test of <testFile> (…)`',
    "also after an `afterEach` hook of the file failed: Bun then runs no more of them and none of the test's `onTestFinished` callbacks, so the bootstrap writes no count, and the test's window stays open until the next `beforeAll` or `afterAll` hook of the test file or of a `describe` begins, where a pause reads outside the cited test.",
    'A test whose first attempt passes keeps its stops, also with a `retry` option.',
  ].filter((phrase) => !section.includes(phrase))
  // Assert
  assert.deepEqual(missing, [])
})

// Value: protects=/gstack-ship pass 2 in the README: a pause at a declared stop whose test window Codebook could not read is still captured, but the run's stops are attributed to no test with the run's own sentence, which a report that confirms the cited test does not undo (the history seals partial even when the test passed), and either withdrawal, and a refused report's sentence, is journaled as soon as the run sees it (also with no stop after it) and reaches every stop until the seal, so a save, the learning-material resource and the history resource while the run records and a history interrupted when its window closed keep it, the run's finalOutcome reading partial while it stands (/gstack-ship pass 3), while a pause of the first test Bun entered whose window Codebook read keeps the stops citable; fails_when=the README still says an unreadable window's pause counts as before (a learner then takes a beforeAll hook's values for the test's), says a confirming report makes those stops citable again, says the withdrawal waits for the seal or for a stop captured after it, or promises demonstrated for a passing run whose stops no test owns; why_new=the run now withdraws the stops at an unread window and journals every withdrawal with its stop; why_new=/gstack-ship pass 3: the run journals a withdrawal at once, and the live outcome reads it; seam=none; no_claim=that the run, the writer and the store behave this way (ownedNodeTestRunBun, nodeTestBunReportRefusal and nodeTestHistoryUnattributedStops tests)
test('the README says an unread test window attributes a Bun run’s stops to no test for good, and the journal keeps a withdrawal from its pause on', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const section = bunTestSectionOf(readme)
  const missing = [
    "the pause at a declared stop is still captured and the run's events show `node-test.test-window-unconfirmed` with the stop's `index` and the `reason`, but the run's stops are attributed to no test, as after a refused report",
    '`Codebook could not read whether the cited test of <testFile> was running when declared stop <K> paused (…)`',
    "which Bun's report cannot show, so a report that confirms the cited test leaves them so, and the history seals partial even when the test passed.",
    'A pause at a declared stop whose test window Codebook could not read does the same for good (see Limits).',
    'The run journals either withdrawal in the history as soon as it sees it, also when it captures no stop after that pause, and the sentence of a report that was read and refused as soon as it read the report; until the history is sealed, the withdrawal reaches every stop of the run: while the run still records, `codebook_explain_node_history` refuses a step that cites one, the learning-material resource lists an earlier step that cites one in `withdrawnCitations`, and the history resource asks no explanation step for those stops and lists `{kind: stop-attribution, reason}` in `captureMissing`; a history interrupted when its window closed keeps the withdrawal.',
    "While the stops are attributed to no test, the run's `finalOutcome` reads `partial`, never `demonstrated`, even when the test passed (`nodeTest.testResult` still reads `passed`).",
    'a run saved or stopped at a pause of the first test Bun entered whose window Codebook read, or while its report is read',
  ].filter((phrase) => !section.includes(phrase))
  // Assert
  assert.deepEqual(missing, [])
})

// Value: protects=crf#32 in the README: the chat's refused save of a step that cites a Bun stop attributed to no test names the stop as one Codebook could not attribute to the cited test, beside the report's sentence, as codebook_explain_node_history words it; fails_when=the README keeps describing the refusal as naming only the stop and the report, so a learner reading an unread window's refusal looks for a report problem; why_new=the refusal now says Codebook could not attribute the stop to the cited test, since a run's withdrawal also stands beside a report that confirmed the cited test; seam=none; no_claim=the refusal's own sentence (nodeTestBunReportRefusal tests)
test('the README says a refused Bun stop citation names the stop as one Codebook could not attribute to the cited test', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const section = bunTestSectionOf(readme)
  const hasRefusalClause = section.includes(
    "(`codebook_explain_node_history` refuses it as `INVALID_REFERENCE`, naming the stop, which Codebook could not attribute to the cited test, and the report's sentence, also when the chat sent the save while the run recorded",
  )
  // Assert
  assert.equal(hasRefusalClause, true)
})

// Value: protects=crf#10 in the README: the node-test paragraph says nodeTest.captureMissing lists {kind: stop-attribution, reason} for a Bun test run whose stops Codebook could not attribute to the cited test, whatever its report says; fails_when=the README still names only a run whose report could not confirm the cited test, so a learner reading a passing run's partially saved Save looks for a report problem, or a chat cites its stops; why_new=the clause was worded when only a refused report withdrew a run's stops; seam=none; no_claim=that the run and the history list it so (nodeTestBunReportRefusal tests)
test('the README says captureMissing lists stop-attribution for a Bun run whose stops Codebook could not attribute to the cited test, whatever its report says', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const hasCaptureClause = readme.includes(
    'or, for a Bun test run whose stops Codebook could not attribute to the cited test, whatever its report says, stops attributed to the cited test: `{kind: stop-attribution, reason}`',
  )
  // Assert
  assert.equal(hasCaptureClause, true)
})

// Value: protects=the README keeps the sentence of the API that added the bun-test adapter; fails_when=that sentence leaves the README or omits the bun-test adapter; no_claim=where the sentence stands (its place in the API paragraph, after the newer API's sentence, is not checked) and the value of API_VERSION (the API pins test it)
test('the README keeps the sentence of the API that added the bun-test adapter', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const hasApiSentence = readme.includes(
    // pregate-literal: API_VERSION=1.47 the README sentence names the API that added the bun-test adapter, not the current API
    'API 1.47 is additive: it lets a `node-test` declaration name `adapter: "bun-test"`',
  )
  // Assert
  assert.equal(hasApiSentence, true)
})
