import assert from 'node:assert/strict'
import { test } from 'node:test'

import { z } from 'zod'

import { readResource } from '../resources'

import { createHarness } from './helpers'

/** The served help's `bunTest` section, as an agent reads it. */
const bunTestSectionSchema = z.object({
  declare: z.string(),
  workingFolder: z.string(),
  prerequisite: z.string(),
  command: z.string(),
  titlePattern: z.string(),
  refusals: z.array(
    z.object({ code: z.string(), when: z.string(), message: z.string() }),
  ),
  results: z.array(z.string()),
  limits: z.array(z.string()),
})

/** Reads the served node-test help's `bunTest` section. */
async function servedBunTestHelp() {
  const harness = await createHarness()
  try {
    const resource = await readResource(
      harness.service,
      'codebook://help/node-test',
    )
    assert.ok('text' in resource)
    const help: unknown = JSON.parse(resource.text)
    return bunTestSectionSchema.parse(
      typeof help === 'object' && help !== null
        ? Reflect.get(help, 'bunTest')
        : undefined,
    )
  } finally {
    await harness.close()
  }
}

// protects=AC 6's bunTest help section and Task 4's declaration rule: an agent learns from codebook://help/node-test when to declare adapter "bun-test" (the test file imports bun:test or the package's test script runs bun test, on API 1.47 or later), where the test runs (the nearest folder with a package.json, which reads bunfig.toml) and how testTitles become one anchored pattern whose double match is rejected after the run with its stops attributed to no test (F3: the help no longer promises "none of its captures claimable", which nothing enforced); fails_when=the section is missing, names no API, lets the agent expect detection, names another working folder, hides that a pattern matching two tests runs both, or says nothing of what becomes of that run's stops; no_claim=that the agent follows it (the native checks), and the attribution itself (nodeTestHistoryUnattributedStops tests)
test('the node-test help’s bunTest section says when to declare bun-test, where the test runs and how its titles match', async () => {
  // Arrange / Act
  const section = await servedBunTestHelp()

  // Assert
  assert.equal(
    section.declare,
    'Declare adapter "bun-test" (API 1.47 or later) when the test file imports bun:test or the package\'s test script runs bun test; a Vitest test keeps adapter "vitest-node". The adapter is declared, never detected: bun test also runs node:test and globals-only files, so a file\'s imports cannot choose it.',
  )
  assert.equal(
    section.workingFolder,
    "The test runs in its working folder: the nearest folder at or above the test file, inside the repository, that holds a package.json (the repository root when none does). That is where the package's own bun test runs and reads bunfig.toml. The run manifest names runner bun-test, workingFolder (repository-relative, . at the root), workingFolderHasBunfig and bunVersion, and not where Bun is installed.",
  )
  assert.equal(
    section.titlePattern,
    'testTitles are the titles as bun test names them: every enclosing describe title, outermost first, then the test title. Codebook joins them with one space, escapes every regular-expression character and anchors the pattern at both ends (^…$), because bun test matches --test-name-pattern against the titles joined by one space. Two tests whose titles join to the same text (they differ only in how they nest) both match one pattern: Bun has no listing, so both run, and the run is rejected after the fact from Bun\'s report ("The title pattern matched <N> tests in <testFile>: <their title paths>; Codebook requires exactly the cited test."), with its stops attributed to no test (results says what that changes).',
  )
})

// Value: protects=AC 3's refusals as the help states them: each refusal a bun-test start can meet is listed with its code and the exact sentence the run prints (the import mismatch both ways, a native Windows window, a missing, older, silent or unreadable Bun, a plan that changed before the launch, an unbound stop, a test process that changed its working folder while its file loaded); fails_when=a refusal's sentence in the help differs from the run's, a code is wrong (a missing Bun as NODE_SERVER_SOURCE_REFUSED), or a refusal is missing (the plan-changed one was, and the native Windows one); why_new=the native Windows refusal is new (outside voice finding 6), and so is the refusal of a Bun test whose process moved to another folder while its file loaded (p1 red team); seam=none; no_claim=that the run raises each of them (the run's own tests do)
test('the node-test help’s bunTest refusals carry the codes and sentences the run refuses with', async () => {
  // Arrange / Act
  const section = await servedBunTestHelp()

  // Assert
  assert.deepEqual(
    section.refusals.map(({ code, message }) => ({ code, message })),
    [
      {
        code: 'INVALID_CONFIGURATION',
        message:
          'node-test preparation refused: testFile <testFile> calls require(\'vitest\'), which Bun\'s test runner cannot load (it runs an import of vitest as bun:test, but not a require), but the configuration declares adapter "bun-test". Declare adapter "vitest-node" and start with a new key.',
      },
      {
        code: 'INVALID_CONFIGURATION',
        message:
          'node-test preparation refused: testFile <testFile> imports bun:test, Bun\'s test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API 1.47 or later) and start with a new key.',
      },
      {
        code: 'PREREQUISITE_MISSING',
        message:
          'node-test\'s adapter "bun-test" needs macOS, Linux or WSL; native Windows is not supported yet.',
      },
      {
        code: 'PREREQUISITE_MISSING',
        message:
          'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and no bun was found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun), so nothing was launched.',
      },
      {
        code: 'PREREQUISITE_MISSING',
        message:
          'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) is <version>, so nothing was launched.',
      },
      {
        code: 'PREREQUISITE_MISSING',
        message:
          'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) <how it failed, for example: did not answer `bun -e` within 5 s>, so nothing was launched.',
      },
      {
        code: 'PREREQUISITE_MISSING',
        message:
          'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the release of the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) could not be read, so nothing was launched.',
      },
      {
        code: 'INVALID_CONFIGURATION',
        message:
          "node-test's plan for <testFile> changed while the run was preparing (<what changed>); start the test again.",
      },
      {
        code: 'RUNTIME_FAILED',
        message:
          "Declared stop 1 at src/slug.ts:3 did not bind on Bun: the debugger verified no breakpoint on that line once the test file had loaded, so the test was not run on. On Bun the first line a module can pause at (in a module that only declares functions, the first statement of its first function) holds the debugger's own module-entry breakpoint, and code that is not loaded yet (a module the test loads later) cannot be armed. Declare the stop on another line of the same function, or in code the test file loads, then start the test again with a new key.",
      },
      {
        code: 'RUNTIME_FAILED',
        message:
          "The Bun test's process changed its working folder while the test file loaded (process.chdir() in the test file, in a module it imports or in a bunfig.toml preload): it runs in <folder> instead of its working folder <workingFolder>, so Codebook cannot confirm that the debugger belongs to this run and did not run the test. Cite a test that keeps its working folder while its file loads, and start it with a new key.",
      },
    ],
  )
})

// Value: protects=the limits the help promises for bun-test: no pause in code that runs while the file loads (a stop there either never verifies and is refused while it is armed, or verifies and is never reached, each with the sentence the run prints: F21) or in modules loaded later, a pause at a declared stop counting only while the cited test runs (a hook's pause resumed or left to the learner, the events that show it and the fields they keep, another timer's work outside it and the work Codebook cannot tell apart inside it, an unreadable window's pause captured with the run's stops attributed to no test for good), only declared inspections saved, a test's own shorter timeout still failing it during a pause, and the package test script's options unused; fails_when=a limit is missing, the help says a load-time stop is always reached at the test's exit (an unverified one is refused before the test runs on), says nothing of a hook's pause (an agent then explains a beforeAll or afterAll hook's values as the test's, or waits at a pause Codebook resumed), names those events without the fields the agent reads in them, still says an unreadable window's pause counts as the test's, promises the learner the whole scope in the replay, or expects the script's --env-file; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice): the run now counts a Bun pause only inside the cited test's window; why_new=/gstack-ship pass 2 (Codex structured review, outside voice): an unreadable window no longer leaves the stops citable; seam=none; why_new=Cycle 0156 /gstack-ship pass 2 (specialist api-contract): the run's events list now keeps the fields of node-test.stop-outside-test and node-test.test-window-unconfirmed, and the help names them; seam=none; why_new=Cycle 0156 /gstack-ship pass 3 (p3/adversarial-native#1): a stop that paused in an earlier attempt of a test Bun ran again through its retry or repeats option, or a count of the attempts Codebook could not read, now keeps the run's stops attributed to no test after a confirming report, and the help names both sentences; seam=none; why_new=Cycle 0156 /gstack-ship pass 3 (p3/red-team#2): a bunfig.toml test preload's beforeEach runs before the window opens and its afterEach inside it, so the window's limit names that preload's beforeEach among the outside places; seam=none; why_new=Cycle 0156 /gstack-ship final-range pass (crf#08): the window counts any work that runs while the test runs, also work the test file started before the test, such as a timer it set while it loaded, which the run cannot yet tell from the test's own (that behavior is carried to the next cycle), so the limit names it; seam=none; no_claim=Bun's behavior itself (the real-Bun tests show the top-level limit and the window) and which load-time lines verify (the debugger decides); why_changed=Cycle 0157 (crf#08): the work of a timer that the running test did not set is told apart, so the help no longer counts it as the test's and names the work it cannot tell apart
test('the node-test help’s bunTest limits name load-time code, the cited test’s window, saved inspections, a test’s own timeout and the script’s options', async () => {
  // Arrange / Act
  const section = await servedBunTestHelp()

  // Assert
  assert.deepEqual(section.limits, [
    'No pause in code that runs while the file loads (module top level, describe callbacks, bunfig.toml preloads): Codebook arms a stop only once the file has loaded, so such a stop either never verifies and is refused while it is armed ("Declared stop <N> at <path>:<line> did not bind on Bun: …"), or verifies and is never reached, and the run ends at the test’s exit ("Owned Node test exited with code <n> before declared stop <N>. …"). No pause either in a module the test loads later: its stop never verifies and is refused the same way.',
    "A pause at a declared stop counts only while the cited test runs: the test bootstrap marks the test from Bun's beforeEach to its afterEach (the test file's own beforeEach and afterEach run inside, and so does a bunfig.toml test preload's afterEach, while that preload's beforeEach runs before the mark opens: Bun loads the preload first), so a pause at the stop in a beforeAll or afterAll hook (of the test file or of a describe), or in a bunfig.toml test preload's beforeEach, is not the test's observation. Codebook resumes such a pause when its own breakpoint alone made it (one that a breakpoint or step of the learner made too stays the learner's, as node-test.learner-paused), the run events show node-test.stop-outside-test with the stop's index, testsEntered (how many tests Bun had entered) and resumed (whether Codebook resumed the pause), and a stop the test itself never reaches ends the run at the test's exit with the reason results gives. A pause that the first stop's own breakpoint alone makes while the hold still keeps the tests waiting (a timer that the file set while it loaded runs the stop's line) holds nothing back: Codebook releases the test at it and resumes it, as outside the test. The work of a timer that the running test did not set is not the test's either, also when it runs while the test runs: a timer that the test file set while it loaded, or that a beforeAll hook set, for example. A callback of setTimeout, setInterval or setImmediate (also of node:timers) that fires while the test runs counts by who set it, past its awaits, in the timers it sets in turn and in what it starts or calls meanwhile (a server's or a socket's handlers, a listener of the test that it emits to, the afterEach hooks of a test that it ends with done(error)). A timer that the cited test, its beforeEach or its afterEach set stays the test's, and so does a timer that Bun's fake clock holds and the test fires (jest.advanceTimersByTime). Codebook cannot tell other work that began before the test apart, and counts it as the test's when it runs while the test runs, with the timers it sets: a promise that was already being waited for (an await or a .then of the test file, of a hook or of a timer's callback that fired before the test, also of node:timers/promises or Bun.sleep), an I/O or event callback (of a server or a connection opened before the test, for example), what another timer's callback runs bound to an earlier async context (AsyncLocalStorage.snapshot) past an await, the top level of a module that such a callback imports (import()), a timer that a bunfig.toml test preload set before the bootstrap loaded, and a timer set through a function that such a preload took then (a named import of a node:timers that it loaded first included) or that the test file put in its place (a third-party fake clock, for example). When the window cannot be read, or cannot tell the test's work from another timer's (the test's next attempt began inside that timer's callback, which failed the earlier attempt; or a bunfig.toml preload made a timer function irreplaceable), the pause is still captured and the run events show node-test.test-window-unconfirmed with the stop's index and the reason, but the run's stops are attributed to no test for good (results): the pause may have come from a beforeAll or afterAll hook or from another timer's work, which Bun's report cannot show.",
    "Only the declared inspections are saved: Bun shows a paused function's own variables as Closure (<function>) scopes, like an enclosing function's and the module's, so the replay keeps no automatic copy of the stop's scopes.",
    "Codebook raises only Bun's default test timeout (--timeout=600000): a test's own shorter timeout (test(name, fn, { timeout })) still fails that test while it is paused at a stop.",
    "A test that Bun runs more than once through its retry or repeats option (test(name, fn, { retry }) or { repeats }) is one test case in Bun's report, which shows only its last attempt's result, and what an earlier attempt left behind can run on in a later one (a promise it was waiting for when its own shorter timeout failed it, for example), where nothing tells it from that attempt's work. The test bootstrap counts the attempts and writes the count once the tests ended, so when Bun ran the cited test more than once, the run's stops are attributed to no test for good, also when the last attempt passed, and the history seals partial (\"Bun ran the cited test of <testFile> <M> times (its retry or repeats option ran it again), and work of an earlier attempt can run on in a later one, while Bun's report shows only the last attempt's result, so no stop of the run can be attributed to the cited test; Codebook requires a cited test that Bun ran once.\"); so are they when Codebook could not read the count once the test ended (\"Codebook could not read how many times Bun ran the cited test of <testFile> (its retry or repeats option can run it again, and Bun's report shows only the last attempt's result), so no stop of the run can be attributed to the cited test; Codebook requires a cited test that Bun ran once.\"), also after an afterEach hook of the file failed: Bun then runs no more of them, so the test's window stays open through afterAll and the bootstrap writes no count. A test whose first attempt passes keeps its stops, also with a retry option.",
    "The options of the package's test script (--env-file and others) are not used: Codebook runs its own fixed command and environment; the working folder's bunfig.toml still applies.",
  ])
})

// Value: protects=AC 3's result sentences as the help states them for bun-test: the report must show exactly the cited test, a failing report reads failed also beside Bun's exit code 0 (both facts kept, also as reportStatus failed in the run's node-test.result event and in the history's events list), a passing report with a non-zero exit reads failed with that exit code (as for Vitest), and every refusal of Bun's report is quoted with its sentence; a verified stop the test never reached ends at the test's exit with the early-exit sentence and the load-time reason, or the outside-the-test reason when the stop paused only outside the cited test, while an unverified one is refused while it is armed with the unbound sentence (F21); and a run whose report could not confirm the cited test has its stops attributed to no test, with what that changes for captureMissing, the learning asked for, codebook_explain_node_history (also for a save sent at a pause and written after the seal), the learning-material resource of a material saved at a pause, and the replay (F3), as is a run saved before its report at a pause read after Bun had started a second test, with the run's own sentence until the report decides (p1/outside-voice#3), and, whatever the report says, a run whose stop paused with its test window unread, both kept with the stop in the history's journal before the seal and after a crash (/gstack-ship pass 2), journaled as soon as the run sees them with no stop after them, as a refused report's sentence is, asked for by no history resource before the seal, and with the run's finalOutcome partial while they stand (/gstack-ship pass 3), while a run that ends before its report is read at a pause of the first test Bun entered whose window Codebook read, or is stopped while it is read, keeps citable stops, named as the limit owner decision O10 accepts; fails_when=the help promises a pass for a run Bun exited non-zero, says nothing of a failed test Bun exited 0 or of the field its events carry for it, omits a refusal the run can end with (the hook failure, another file, a different test), words one otherwise than the reader prints it, merges an unverified stop with an unreached one, words the reason of a stop that paused only in a hook as the load-time one, lets an agent cite a refused run's stops as the cited test's observations, leaves an agent without the revision of a material its seal withdrew a step of, still says every run saved before its report keeps citable stops, lets a confirming report make an unread window's stops citable, or hides which runs keep citable stops without a report; why_new=/gstack-ship pass 2 (Codex structured review, outside voice): an unread window withdraws the stops for good and the journal keeps a withdrawal before the seal; why_new=/gstack-ship pass 3 (Codex structured review, outside voice): the run journals every withdrawal at once, the history resource of an unsealed history reads it and the live outcome never reads demonstrated while it stands; why_new=/gstack-ship pass 1 found a save checked while the run recorded and written after the seal (outside voice, Codex structured review) and a material saved at a pause that the help called no longer read although the agent needs its revision (specialist api-contract, native adversarial), and the help now says both; seam=none; why_new=Cycle 0156 /gstack-ship pass 1 (Codex structured P2 and native adversarial Low) changed what a failed test Bun exited 0 and a stop during the report's read record; seam=none; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice): an unreached stop that paused only outside the cited test now ends with its own reason, and a pause after a second test started now withdraws the stops before the report; seam=none; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice): the run's result event and the history's events list now carry a failed test's reportStatus beside Bun's exit code 0, and the help names the field; seam=none; why_new=Cycle 0156 /gstack-ship pass 3 (p3/adversarial-native#1): a confirming report no longer makes a second test's withdrawal citable again when a stop paused in an earlier attempt of the cited test, and the results sentence points to the limit that says so; seam=none; why_new=Cycle 0156 /gstack-ship pass 3 (p3/red-team#2): the outside-the-test reason now names a bunfig.toml test preload's beforeEach as an outside place and its afterEach as inside, which Bun's hook order makes so; seam=none; why_changed=crf#48 (Cycle 0156 /gstack-ship final-range CodeRabbit CLI pass): a run without a report whose working folder holds a bunfig.toml now names that file's own JUnit path as a cause, and the help quotes that refusal beside the bare one; seam=none; why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): codebook_explain_node_history now names a refused stop as one Codebook could not attribute to the cited test, never as one of a run whose report could not confirm it, and the help says so; seam=none; why_new=Cycle 0156 /gstack-ship final-range pass (crf#21): a confirming report makes a second test's withdrawal citable again only when Codebook could read the attempt count, every stop paused in the last attempt and no stop paused with its test window unread, which the help said only in part, so an agent could cite a stop the history still refuses; seam=none; no_claim=the reader's rules themselves (verifyBunTestResult's own tests) and the attribution's own code (nodeTestHistoryUnattributedStops tests)
test('the node-test help’s bunTest results quote every refusal of Bun’s report and the exit-code rule', async () => {
  // Arrange / Act
  const section = await servedBunTestHelp()

  // Assert
  assert.deepEqual(section.results, [
    'The result is read from Bun\'s JUnit report, which must show exactly the cited test executed in the cited file; a test that ran and failed reads failed, never passed, also when Bun exits with code 0: the result then keeps both facts (nodeTest.testResult failed, Test failed · exit code 0), and the run\'s node-test.result event and the result in the history\'s events list hold reportStatus failed beside exitCode 0. An exit code 0 whose report cannot confirm the cited test still fails the run, and a report that shows the cited test passed while Bun exits with another code (a timer error in a beforeAll hook, or another describe block that threw, for example) reads failed with that exit code, as for Vitest. The report\'s refusals: "Bun wrote no test report, so Codebook cannot confirm that the cited test ran." (Bun ended before it wrote one, for example when the test file failed to load), "Bun wrote no test report, so Codebook cannot confirm that the cited test ran. If the working folder\'s bunfig.toml sets a junit path under [test.reporter], Bun wrote its report to that path instead, which Codebook does not read." (instead, when the working folder holds a bunfig.toml: with such a setting Bun 1.4.5 writes its report only to that path, not to the one Codebook gives it), "The title pattern matched no test in <testFile>.", "Bun reported an error between tests while it loaded <testFile> (a describe callback threw), so the cited test did not run.", "The title pattern matched <N> tests in <testFile>: <their title paths>; Codebook requires exactly the cited test.", "Bun ran a different test instead of the cited test: <its title path>.", "Bun reported another test file, <file>, beside the cited one.", "A beforeAll or afterAll hook failed or timed out while Bun ran <testFile>, so Bun reported an unnamed failure for it; Codebook cannot confirm the cited test\'s result.", "Bun wrote an unreadable test report." and "Bun\'s test report is larger than 1 MiB.".',
    "A stop the debugger verified but the test never reached (the test ended before it) ends the run as for Vitest, at the test's exit: \"Owned Node test exited with code <n> before declared stop <N>. …\", followed by the report's sentence when the report shows that the cited test did not run alone, otherwise by: On Bun, Codebook arms a declared stop once the test file has loaded, so a line that runs only while a file loads (module top level, describe callbacks, bunfig.toml preloads) is never reached: declare a line the test itself runs. When the stop paused only outside the cited test (limits), that last sentence reads instead: On Bun, a declared stop counts only while the cited test runs, from the test file's beforeEach hooks to its afterEach hooks, a bunfig.toml test preload's afterEach hooks included and its beforeEach hooks not; this stop paused only outside it (in a beforeAll or afterAll hook of the test file or of a describe, in a beforeEach hook of a bunfig.toml test preload, or in the work of a timer that the running test did not set, for example), so no such pause was kept as the test's observation: declare a line the test itself runs. A stop the debugger never verified does not get that far: it is refused while it is armed, before the test runs on, with \"Declared stop <N> at <path>:<line> did not bind on Bun: …\" (refusals).",
    "When Bun's report cannot confirm that exactly the cited test ran (any of its refusals above, at the test's end or after an early exit), the run's stops are attributed to no test: none of them counts as the cited test's observation, since a stop names no test and two matched tests both ran. The history seals partial and its seal holds unattributedStops with the report's sentence as reason; nodeTest.captureMissing lists {kind: stop-attribution, reason}, so saved learning cannot be claimed; the learning asks no step for those stops (nodeTest.learningMissing names none of them, and they never count as explained); codebook_explain_node_history refuses a step that cites one with INVALID_REFERENCE, naming the stop, which Codebook could not attribute to the cited test, and the report's sentence (cite an output or the result instead, or give the step evidence unknown and no reference), also when the save was sent while the run recorded and is written only after the seal, since a save is checked against the history as it stands right before it is written, and learning saved while the run recorded that cites one no longer counts once the history is sealed: the test replay does not show it, while its learning-material resource still answers its revision, which counts as no learning, and lists each such step in withdrawnCitations (stepId, sequence and why), so save the material again with that revision as expectedRevision; the test replay's capture line shows the run's error, which names the report's sentence. Before the report is read, a pause at a declared stop after Bun had started a second test marks them too, caught at run time once that test starts (\"Bun had entered <N> tests of <testFile> when declared stop <K> paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test.\"): the pattern's second matched test reached the stop, or the cited test ran again through its retry or repeats option. Bun's report, once read, tells which, and the stops stay attributed to no test either way (limits). So does a pause at a declared stop whose test window Codebook could not read (\"Codebook could not read whether the cited test of <testFile> was running when declared stop <K> paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.\", limits), and no report undoes that, since Bun's report shows which test ran, never where a pause came from: the history seals partial even when the test passed. While the run attributes its stops to no test, its finalOutcome reads partial, never demonstrated, also when the test passed (nodeTest.testResult still reads passed). The run journals either withdrawal in the history as soon as it sees it, also when it captures no stop after that pause, and the sentence of a report that was read and refused as soon as it read the report; until the history is sealed, the withdrawal reaches every stop of the run: while the run records, codebook_explain_node_history refuses a step that cites one, the learning-material resource lists an earlier step that cites one in withdrawnCitations, and the history resource asks no step for those stops (learningMissing names none of them) and lists {kind: stop-attribution, reason} in captureMissing; a history interrupted when its window closed keeps the withdrawal. Otherwise only a report that was read and refused marks the stops: a run that ends before Bun's report is read (a Save or a stop at a pause of the first test Bun entered whose window Codebook read, the run's deadline, a continuation that failed before the test ended, or a window that closed and left its history interrupted), or that is stopped while the report is read, keeps its stops citable, since only a title path that joins like another test's makes them ambiguous, and nodeTest.captureMissing lists {kind: execution} instead, which already blocks a claim of saved learning.",
  ])
})

// Value: protects=F21: the help tells an unverified Bun stop (the debugger never verifies its line while it is armed, or no longer does right before the test is released to the first stop or resumed to a later one, so it is refused before the test runs on) apart from a verified stop the test never reaches (it ends the run at the test's exit), where the RUNTIME_FAILED refusal is listed; fails_when=the refusal's condition reads as if every load-time stop ended at the test's exit, says nothing of a later stop armed during the previous pause or checked again before the resume, or leaves out the first stop's check right before the hold's release; why_new=Cycle 0156 /gstack-ship pass 2 (Codex structured review): the first stop is now checked again right before the release, so the condition names that moment too; seam=none; no_claim=the refusal's sentence itself (the refusals test pins it) and which lines Bun's debugger verifies
test('the node-test help’s bunTest refusal of an unbound stop tells an unverified stop from an unreached one', async () => {
  // Arrange / Act
  const section = await servedBunTestHelp()
  const unbound = section.refusals.find(
    (refusal) => refusal.code === 'RUNTIME_FAILED',
  )

  // Assert
  assert.equal(
    unbound?.when,
    'the debugger never verifies a declared stop on its line while the stop is armed, once the test file has loaded for the first stop or during the previous pause for a later one (code the test loads later, or the line that holds the debugger’s own module-entry breakpoint), or no longer verifies the first stop right before the test is released to it, or a later stop right before the test is resumed to it: such an unverified stop is refused before the test runs on, unlike a verified stop the test never reaches, which ends the run at the test’s exit (results); for example the first stop at src/slug.ts:3',
  )
})
