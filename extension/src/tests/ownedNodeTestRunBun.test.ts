import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import { BUN_TEST_BOOTSTRAP } from '../bunTestBootstrapPath'
import * as constants from '../constants'
import { NODE_TEST_BUN_FAILED_RECOVERY, StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import type * as OwnedNodeTestRunModule from '../ownedNodeTestRun'
import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { describeNodeTestResult } from '../utils/describeNodeTestResult'
import { nodeTestResultKind } from '../utils/nodeTestResultKind'
import type { BunTestExecutionPlan } from '../utils/planBunTestExecution'
import * as prepareBunTestLaunchModule from '../utils/prepareBunTestLaunch'
import { verifyNodeTestInspectorOwnership } from '../utils/verifyNodeTestInspectorOwnership'

import { defer } from './utils/defer'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { within } from './utils/within'

/** The adapter's DAP id for Codebook's own breakpoint. */
const OWNED_BREAKPOINT_ID = 7
/** The adapter's DAP id for a breakpoint the learner set in the editor. */
const LEARNER_BREAKPOINT_ID = 12
/** The run's hold token, as the sealed launch carries it. */
const HOLD_ID = '0f3c'.repeat(8)
/** The library the stops are declared in: `slugify`'s body, below an import of the module it calls. */
const LIBRARY_TEXT =
  'import { lower } from "./lower"\nexport function slugify(title: string, separator: string): string {\n  const words = lower(title).split(" ")\n  return words.join(separator)\n}\n'
/** The same library with the value of `slugify`'s first statement on the line below its name, where the debugger puts a stop declared on line 3 ({@link VALUE_PLACE}). */
const LIBRARY_WITH_VALUE_BELOW_TEXT =
  'import { lower } from "./lower"\nexport function slugify(title: string, separator: string): string {\n  const words =\n    lower(title).split(" ")\n  return words.join(separator)\n}\n'
/** Where that value begins. */
const VALUE_PLACE = { line: 4, column: 5 }
/** The cited test file as the launch's checks verified it, whose SHA-256 the configuration declares as its testHash: the `slug` suite's `joins lowercase words` test. */
const TEST_TEXT =
  "import { describe, expect, test } from 'bun:test'\nimport { slugify } from '../src/slug'\n\ndescribe('slug', () => {\n  test('joins lowercase words', () => {\n    expect(slugify('A B', '-')).toBe('a-b')\n  })\n})\n"
/** The same test file saved with another expectation: its path and titles stay, what it asserts does not. */
const SAVED_TEST_TEXT =
  "import { describe, expect, test } from 'bun:test'\nimport { slugify } from '../src/slug'\n\ndescribe('slug', () => {\n  test('joins lowercase words', () => {\n    expect(slugify('A B', '_')).toBe('a_b')\n  })\n})\n"
/** The first declared stop: `slugify`'s first statement, line 3 at column 3. */
const STOP = {
  path: 'packages/app/src/slug.ts',
  hash: sha256(LIBRARY_TEXT),
  line: 3,
  column: 3,
}
/** The second declared stop of a two-stop run: `slugify`'s return, line 4 at column 3. */
const SECOND_STOP = { ...STOP, line: 4 }
/** Where the adapter's news moves a verified breakpoint to: a line the run refuses for a stop declared on another. */
const MOVED_PLACE = { line: 6, column: 3 }
/** Where the learner's own breakpoint holds the test while its file loads: the body of `lower`, in `src/lower.ts` of the working folder, which the library imports. */
const LOAD_PAUSE = { name: 'lower', line: 2, column: 3 }
/** Where the learner's own breakpoint holds the test once it reached the hold, while the run arms the first stop: the body of `lower` again, called by a timer the test file set while it loaded. */
const ARMING_PAUSE = { name: 'lower', line: 2, column: 3 }
/** Where the learner's own breakpoint holds the test after the learner continued its pause outside the cited test: the body of `lower` once more, which the `afterAll` hook calls after the declared stop's line. */
const HOOK_PAUSE = { name: 'lower', line: 2, column: 3 }
/** How long a test lets the run look at a pause that still holds the test, so that a second report of one pause would show. */
const LOOKS_AT_A_HELD_PAUSE_MS = 300
/** How long the learner leaves their pause held after the adapter refused their Continue: twice the 1 s hold budget of the test that uses it, so a run that counted the held pause as running time ends meanwhile. */
const HOLDS_A_REFUSED_PAUSE_MS = 2_000
/** How long the learner leaves their pause while the test loads before continuing it: long enough for the run to look at the pause again after a failed read of its stack. */
const CONTINUES_A_LOAD_PAUSE_AFTER_MS = 1_000
/** How long the adapter leaves the learner's Continue unanswered: twice the 1 s stop budget of the test that uses it, so a run that counted the unanswered Continue as running time ends meanwhile. */
const LEAVES_A_CONTINUE_UNANSWERED_MS = 2_000

/** What one harness run does: when its owned breakpoints verify, whether the test reaches the hold, how the test goes on after the release, and what Bun's report says. */
type BunRunSteps = {
  /** The owned breakpoint verifies this long after it is armed; it never verifies without a value. */
  bindsAfterMs?: number
  /** The test never reaches the bootstrap's hold (its file still loads). */
  holdNeverReached?: boolean
  /** After the release the test process exits with this code instead of pausing at the stop. */
  exitsAfterRelease?: number
  /** The pauses at the declared stops name no hit ids, as js-debug reports a Bun module's first pause. */
  pauseWithoutIds?: boolean
  /** The column the first stop is declared at on line 3; the debugger binds and pauses at column 3 whatever is declared. */
  declaredColumn?: number
  /** The debugger verifies a breakpoint's line without naming a column, so only the line of its place is known. */
  bindsAtLineOnly?: boolean
  /** The first stop's statement has its value on the next line ({@link LIBRARY_WITH_VALUE_BELOW_TEXT}), where the debugger puts the stop and the test pauses. */
  stopMovesToNextLine?: boolean
  /** What Bun's report check throws, instead of answering the status. */
  reportProblem?: Error
  /** What Bun's report check answers. */
  reportStatus?: 'passed' | 'failed'
  /** The exit code the test process ends with after the final continuation; 0 unless named. */
  exitCodeAtEnd?: number
  /** The adapter refuses the final continuation, as js-debug answers "Unable to resume" when the inspector does not answer the resume: the test process ended meanwhile (`process-ended`, with {@link BunRunSteps.exitCodeAtEnd}), still runs (`process-runs`), or still runs until the run's release ends it with SIGTERM, as the learner's Stop does while the run waits for the process's exit (`process-ends-at-stop`): that wait holds until then, and {@link bunRunHarness}'s `exitWaitBegun` settles once it began. */
  finalContinueRefused?:
    'process-ended' | 'process-runs' | 'process-ends-at-stop'
  /** Replaces the time of one debugger step and of the test's own running, so an end by time is reached quickly. */
  budgetMs?: number
  /** Replaces the active bound of one answer of the test process (20 s), so that bound is reached quickly. */
  answerBoundMs?: number
  /** The run declares a second stop, at {@link SECOND_STOP}; the test pauses there when it is continued from the first. */
  declaresSecondStop?: boolean
  /** The debugger never verifies the second stop's breakpoint. */
  secondStopNeverBinds?: boolean
  /** When the second stop's breakpoint verifies, js-debug re-announces the pause at the first stop (a stack refresh), and while the run reads that pause's frame again the adapter's news moves the second breakpoint to {@link MOVED_PLACE} (`moved`) or calls it unverified (`withdrawn`). */
  newsWhileRefreshedPauseIsRead?: 'moved' | 'withdrawn'
  /** The learner's own breakpoint pauses the test while its file loads, at the run's first read of the hold ({@link LOAD_PAUSE}): `holdsBackRead` leaves that read unanswered until the learner continues, `continuesAfterMs` has the learner continue that long after the pause, and `continuesWhileStackIsRead` has the learner continue while the run reads the paused stack, which the adapter then answers with an error; without either the test continues for the learner ({@link bunRunHarness}'s `learnerContinues`). */
  learnerPausesWhileLoading?: {
    holdsBackRead?: boolean
    continuesAfterMs?: number
    continuesWhileStackIsRead?: boolean
  }
  /** The run's reads of the hold get no answer while the test runs. */
  holdReadsUnanswered?: boolean
  /** The test process exits with this code while the debugger attaches, and both sessions end before either binds, as when the test file fails at once. */
  exitsDuringAttach?: number
  /** The learner types this text into the cited source, without saving, when the run arms the first stop. */
  typedWhileArming?: string
  /** The editor lists an enabled breakpoint of the learner on the first stop's line, and the first pause after the release is that breakpoint's, at this column of the line, naming no hit id; the test continues it for the learner. */
  learnerPausesFirstOnStopLineAtColumn?: number
  /** The editor lists an enabled breakpoint of the learner on the first stop's line, as {@link BunRunSteps.learnerPausesFirstOnStopLineAtColumn} does, while the test pauses where the other steps say. */
  learnerBreakpointOnStopLine?: boolean
  /** The line on which that breakpoint of the learner stands, where it is not the first stop's ({@link BunRunSteps.learnerBreakpointOnStopLine}). */
  learnerBreakpointLine?: number
  /** The editor lists an enabled logpoint of the learner on the first stop's line: a breakpoint with a log message, which logs that message instead of pausing, so no pause is ever its. */
  learnerLogpointOnStopLine?: boolean
  /** How the editor names the file of that breakpoint of the learner ({@link BunRunSteps.learnerPausesFirstOnStopLineAtColumn}, {@link BunRunSteps.learnerBreakpointOnStopLine}), while the run's stops keep the repository's real path: through a symbolic link to the repository, as in a workspace the learner opened through one, or with other letter case than the disk has, as in a folder opened so on a volume that ignores case; by the real path without it. */
  learnerBreakpointSpelling?: 'through-link' | 'other-case'
  /** The editor lists the run's own breakpoint among its source breakpoints, at its file and line, as {@link OwnedRepositoryBreakpoint} adds it to the editor; without it the editor lists the learner's breakpoints alone. */
  editorListsOwnedBreakpoint?: boolean
  /** The binding reads the test process's identity through the product's ownership check ({@link verifyNodeTestInspectorOwnership}), this test process standing in for the Bun process and its process group, and the test process answers that it runs in this folder, written from the repository's root (`..` names the folder above it, outside the repository), which the harness creates: its file changed the folder while it loaded (a top-level `process.chdir()`). */
  answersWorkingFolder?: string
  /** The binding reads the test process's identity through the product's ownership check, as with {@link BunRunSteps.answersWorkingFolder}, and the first read fails, as js-debug's connection answers before the test's execution context exists; every later read finds the test in its working folder. */
  firstIdentityReadFails?: boolean
  /** The learner saves the test file with this text while the run waits for its output terminal: after the launch's checks, before Bun starts and loads it. */
  testFileSavedWhileTheTerminalOpens?: string
  /** The working folder holds a `bunfig.toml` with this text when the run is planned, so the sealed launch names it: `workingFolderHasBunfig` and the SHA-256 of its bytes. */
  bunfigWhenPlanned?: string
  /** The learner saves this file of the working folder (`path` from there) with `text` while the run waits for its output terminal: after the launch's checks and its second Bun lookup, right before Bun starts and reads the working folder's `bunfig.toml`. */
  savedInWorkingFolderWhileTheTerminalOpens?: { path: string; text: string }
  /** The learner replaces the test file's folder with a link to the same folder of another checkout of the repository while the run waits for its output terminal: that folder holds the other checkout's own version of the test and no `package.json`, so a walk up from the test file through the link still meets the planned package folder and its `bunfig.toml`. */
  testFolderLinkedToAnotherCheckoutWhileTheTerminalOpens?: boolean
  /** The learner closes the Codebook test output while the run compares the working folder and its `bunfig.toml` once more, right before Bun starts: the output's close ends the run's preparation while that check runs. */
  outputClosedDuringFolderCheck?: boolean
  /** The learner's own breakpoint pauses the test when the run arms the first stop, after the hold was reached ({@link ARMING_PAUSE}), and the learner continues it `continuesAfterMs` after; without it the test continues for the learner ({@link bunRunHarness}'s `learnerContinues`). A release sent meanwhile lets the test run on to the first stop only once it is continued. */
  learnerPausesWhileArming?: { continuesAfterMs?: number }
  /** A timer the test file set while it loaded runs the first declared stop's line once the debugger verified its breakpoint, while the hold still keeps the tests waiting: the run's own breakpoint pauses the test there, outside the cited test, naming its id (none with {@link BunRunSteps.pauseWithoutIds}), and the learner's beside it with `namesLearnerBreakpoint` (a breakpoint of the learner lies at the stop's place too); a continuation lets the timer's callback end, and the test waits in the hold again. */
  firstStopRunsWhileHeld?: { namesLearnerBreakpoint?: boolean }
  /** The pause at the first declared stop's place while the hold keeps the tests waiting ({@link BunRunSteps.firstStopRunsWhileHeld}) is no breakpoint's: the learner's step lands there in the timer's callback, and the adapter names this reason and no hit id; the learner continues it. */
  heldPauseReason?: 'step'
  /** How many times the timer runs the first declared stop's line while the hold keeps the tests waiting ({@link BunRunSteps.firstStopRunsWhileHeld}), as a loop in its callback does: each continuation of its pause lets it run the line again at once, and the last one lets the callback end; 1 unless named. */
  heldPauses?: number
  /** The timer runs the first declared stop's line again right after each continuation of its pause until the hold is released ({@link BunRunSteps.firstStopRunsWhileHeld}), as one with a short interval does, so a look between two of its pauses never finds the test running. */
  heldPausesUntilRelease?: boolean
  /** While the run compares the test file right before the release, the learner's own breakpoint pauses the test ({@link ARMING_PAUSE}); the test continues it for the learner ({@link bunRunHarness}'s `learnerContinues`). */
  learnerPausesWhileTestFileIsCompared?: boolean
  /** The adapter answers the run's first read of a paused stack with an error while the test stays paused, as a passing adapter failure does; every later read is answered. */
  firstStackReadFails?: boolean
  /** The binding reads the test process's identity through the product's ownership check and finds it in its working folder, but once the test reached the hold the process answers that it runs in this folder, written from the repository's root, which the harness creates: its file awaited an initialization that let the debugger bind, then called process.chdir() before it finished loading. */
  changesFolderAfterBind?: string
  /** Once the run's read at the hold found the test process in its working folder, a timer the test file set while it loaded calls process.chdir() into this folder, written from the repository's root, which the harness creates, while the run arms the first stop: the release's own read of the folder finds the process there. */
  changesFolderWhileArming?: string
  /** While the run reads the cited test's window at the first pause at a declared stop's place, the learner presses Continue at that pause, and the adapter refuses that Continue only once the run had the read's answer, as js-debug answers "Unable to resume" when the inspector does not resume: the pause still holds the test where it was. */
  learnerContinueRefusedWhileWindowIsRead?: boolean
  /** The continuation from the first stop lets the test process exit with this code before it reaches the second stop ({@link SECOND_STOP}): its session ends with it. */
  exitsBeforeSecondStop?: number
  /** Each read of Bun's report waits until the test lets it end ({@link bunRunHarness}'s `finishReportRead`), and reads the report on disk then: a report folder removed meanwhile reads as no report, as Bun's reader answers a missing report file. */
  holdsReportRead?: boolean
  /** After the release the test first pauses at the first declared stop outside the cited test, where the test bootstrap's window reads closed: in a `beforeAll` hook, before the test began (`beforeAll`: continued, the test body pauses at the stop), or only in an `afterAll` hook, after the test body ran without reaching the stop (`afterAll`: continued, the test exits with code 0 and its session ends). */
  pausesOutsideTest?: 'beforeAll' | 'afterAll'
  /** The pause outside the cited test names the learner's breakpoint beside the run's own, as when a breakpoint of the learner lies at the stop's place; the learner continues it. */
  outsidePauseNamesLearnerBreakpoint?: boolean
  /** The pause outside the cited test is no breakpoint's: the learner's step lands on the stop's place in the hook, and the adapter names this reason and no hit id; the learner continues it. */
  outsidePauseReason?: 'step'
  /** The learner steps onto the stop's place outside the cited test: the editor sends the adapter their Step Over before the pause there, which the adapter reports as the run's own breakpoint's, as js-debug reports a step that lands on a breakpoint; the learner continues it. Only the first pause there follows a step ({@link BunRunSteps.outsidePauses}). */
  learnerStepsToOutsidePause?: boolean
  /** While the run reads the cited test's window at the pause outside the cited test, the learner continues that pause in the native debugger, and the hook runs on to the learner's own breakpoint ({@link HOOK_PAUSE}), where the test pauses again on the same thread: `reaches-own-breakpoint` has the adapter accept the Continue and the test pause there before the read is answered, `answered-after-read` has the adapter answer the Continue only after the run had the read's answer, and the test pause there then. A Continue of that pause runs the test on from the hook, as one of the pause outside the cited test does. `reaches-the-stop` has the adapter accept the Continue and the test run on from its `beforeAll` hook into the cited test, which pauses at the first declared stop before the read is answered, so the answer describes that later pause. */
  learnerContinuesOutsidePauseWhileWindowIsRead?:
    'reaches-own-breakpoint' | 'answered-after-read' | 'reaches-the-stop'
  /** The read of the cited test's window during which the learner continues the pause outside the cited test ({@link BunRunSteps.learnerContinuesOutsidePauseWhileWindowIsRead}) gets no answer, so it ends at its bound; the run's later reads are answered. */
  overtakenWindowReadUnanswered?: boolean
  /** What the run's read of the cited test's window answers instead of the window the test is in (`null`: the bootstrap keeps no window). */
  windowAnswer?: unknown
  /** The run's reads of the cited test's window get no answer. */
  windowReadUnanswered?: boolean
  /** Replaces the bound of one read of the cited test's window (2 s), so that bound is reached quickly. */
  windowReadBoundMs?: number
  /** Each read of the test process's elapsed time answers this many milliseconds more than the one before, from 10 ms, as a real clock moves on while the run waits; without it every read answers 10 ms. */
  clockAdvancesMs?: number
  /** How many times the hook that pauses at the first declared stop's place outside the cited test ({@link BunRunSteps.pausesOutsideTest}) runs that line, as a loop in it does (one that seeds fixtures through the cited function): each continuation runs the hook on to its next pause there, and the last one runs the test on as {@link BunRunSteps.pausesOutsideTest} says; 1 unless named. */
  outsidePauses?: number
  /** A continuation of the hook's pause lets the hook pause at the stop's place again ({@link BunRunSteps.outsidePauses}) only this long later, after the adapter announced that the test runs on (`continued`), as a real debugger reports the next pause; without it the hook pauses there again at once, and the run is not told that the test ran on. */
  outsidePauseAgainAfterMs?: number
  /** Which attempt of the cited test each declared stop pauses in, as the test bootstrap's window counts the tests Bun entered: a test that failed after its first stop and that its `retry` option ran again pauses at the second stop in its second attempt; 1 for each stop unless named. */
  attemptsOfStops?: number[]
  /** How many tests Bun had entered when the test process ended, as the test bootstrap's `afterAll` writes it into the file the run's release named: more than at the last stop when the cited test's `retry` or `repeats` option ran it again after that stop; `unwritten` when the bootstrap wrote no count; without it, as many as the test's window last showed. */
  testsEnteredAtEnd?: number | 'unwritten'
  /** A timer that the test file set while it loaded runs the line of the declared stop with this index while the cited test runs, right before the test itself reaches it: the owned breakpoint pauses the timer's work there, which the test bootstrap's window reads as outside the test; continued, the test reaches the stop. */
  otherTimerReachesStopFirst?: number
  /** The paused stack is that of a stop the test reaches through a chain of its own timers: below the stop's frame, each of the ten timers shows three frames of Codebook's test bootstrap and the test's callback that set it ({@link TIMER_CHAIN_LENGTH}). */
  stackShowsBootstrap?: boolean
  /** Once the hook's pauses at the stop's place outside the cited test are done ({@link BunRunSteps.outsidePauses}), the hook calls `lower`, where the learner's own breakpoint holds the test ({@link HOOK_PAUSE}); the learner continues it, and the test runs on from the hook as {@link BunRunSteps.pausesOutsideTest} says. */
  learnerPausesAfterOutsidePauses?: boolean
  /** The adapter answers the learner's step onto the stop's place ({@link BunRunSteps.learnerStepsToOutsidePause}, {@link BunRunSteps.learnerStepsToHeldPause}) only after the pause it led to arrived, and accepts it then, as an adapter may send the `stopped` event before the step's response. */
  learnerStepAnsweredAfterPause?: boolean
  /** Once the adapter accepted the learner's step onto the stop's place outside the cited test ({@link BunRunSteps.learnerStepsToOutsidePause}), a second Continue reaches the adapter while the thread still steps, and the adapter refuses it: before the step lands (`before-the-pause`), or only after the step's pause arrived (`after-the-pause`). */
  continueRefusedWhileStepping?: 'before-the-pause' | 'after-the-pause'
  /** As the adapter accepts Codebook's Continue of the first pause outside the cited test, which reaches it through the run's tracker, the learner presses Step at that pause, and the adapter refuses the step because the thread runs again: before the hook's next pause at the stop's place ({@link BunRunSteps.outsidePauses}) arrives (`before-the-next-pause`), or only after it (`after-the-next-pause`). */
  learnerStepRefusedAtCodebookContinue?:
    'before-the-next-pause' | 'after-the-next-pause'
  /** The learner steps onto the first stop's place while the hold keeps the tests waiting ({@link BunRunSteps.firstStopRunsWhileHeld}): the editor sends the adapter their Step Over, which it accepts, before the pause there, which the adapter reports as the run's own breakpoint's, as js-debug reports a step that lands on a breakpoint; the learner continues it. */
  learnerStepsToHeldPause?: boolean
  /** The learner saves the test file with this text while the run's own breakpoint's pause holds the test before the release ({@link BunRunSteps.firstStopRunsWhileHeld}): the run's comparison of the test file right before the release reads it. */
  testFileSavedWhileHeldPauseHolds?: string
  /** While the run reads the stack of the pause the test was released at ({@link BunRunSteps.firstStopRunsWhileHeld}), the learner continues that pause, and the test runs on into the cited test, which pauses at the first stop before the read is answered. */
  learnerContinuesReleasedPauseWhileStackIsRead?: boolean
  /** The paused stack of a pause in `lower` shows the frame of `slugify` below it, which calls `lower` on the first stop's line ({@link LOWER_CALL}), as a real stack does. */
  lowerCalledFromStopLine?: boolean
  /** Before the learner's step onto the stop's place outside the cited test ({@link BunRunSteps.learnerStepsToOutsidePause}), the learner's Continue of an earlier pause reached the adapter, which ran the test on to the learner's own breakpoint in the hook ({@link HOOK_PAUSE}) before it answered that Continue; the learner steps from there, the adapter accepts the step, and accepts that older Continue only after its answer to the step (`after-the-step`) or before it (`before-the-step`). */
  olderContinueAnswered?: 'after-the-step' | 'before-the-step'
  /** Before the hook's pause at the stop's place outside the cited test ({@link BunRunSteps.pausesOutsideTest}), the learner's Step Over of an earlier pause of theirs (sequence number 90) lands on their own breakpoint in the hook ({@link HOOK_PAUSE}) before the adapter answers it, and the learner presses Continue there (91), which the adapter accepts at once: the hook runs on to the stop's place, where the run's own breakpoint pauses it (`own-breakpoint-pauses`), or, with `learner-steps-again`, to that breakpoint of the learner's once more, from which the learner steps (92) onto the stop's place, which the adapter reports as the run's own breakpoint's pause before it answers that step. The adapter accepts each step only once the pause at the stop's place arrived. */
  stepUnansweredAtLearnerContinue?:
    'own-breakpoint-pauses' | 'learner-steps-again'
  /** While the run reads the stack of the run's own pause at the first stop's place before the release ({@link BunRunSteps.firstStopRunsWhileHeld}), the learner continues that pause: the adapter accepts the Continue, answers the read with the pause's frames, and the test waits in the hold again. */
  learnerContinuesHeldPauseWhileStackIsRead?: boolean
  /** While the run compares the test file right before the release, the learner continues the run's own pause at the first stop's place ({@link BunRunSteps.firstStopRunsWhileHeld}), which the run told apart already: the adapter accepts the Continue, and the test waits in the hold again. */
  learnerContinuesHeldPauseWhileTestFileIsCompared?: boolean
  /** The learner continues the pause the test is released at ({@link BunRunSteps.firstStopRunsWhileHeld}) as soon as the release reached the test process, and the adapter accepts the Continue before the run reads the release's answer; the test runs on into the cited test, which pauses at the first stop before that answer (`stop-pauses-first`), or only after the run's first look for the stop found the test running (`test-runs-on`). */
  learnerContinuesReleasedPauseBeforeReleaseAnswer?:
    'stop-pauses-first' | 'test-runs-on'
  /** While the run reads the stack of the pause the test was released at ({@link BunRunSteps.firstStopRunsWhileHeld}), the learner presses Continue at that pause, and the adapter refuses that Continue only once the run had the read's answer: the pause still holds the test where it was. */
  learnerContinueOfReleasedPauseRefusedWhileStackIsRead?: boolean
  /** While the run reads the stack of the pause the test was released at ({@link BunRunSteps.firstStopRunsWhileHeld}), the learner continues that pause and the adapter accepts the Continue before it answers the read: with `refused` it refuses the read of a thread that runs, and the test pauses at the first stop only afterwards; with `learner-breakpoint` the timer's call of `slugify` pauses at the learner's own breakpoint on line 4 ({@link TIMER_LEARNER_PAUSE}) first, so the read answers that pause's frames, and a Continue there lets the test run on to the first stop. */
  releasedPauseStackReadAfterLearnerContinue?: 'refused' | 'learner-breakpoint'
  /** While the run reads the stack of the learner's own pause while the first stop is armed ({@link BunRunSteps.learnerPausesWhileArming}), the learner continues that pause, and the timer's call of `slugify` pauses at the first stop's place at the run's own breakpoint before the adapter answers the read, so the read answers that later pause's frames; as soon as the run had the read's answer the learner continues that pause too, and the test waits in the hold again. */
  armingPauseStackReadAfterLearnerContinue?: boolean
  /** The adapter refuses the run's read of a declared stop's call stack (a read of more than the top frame while the test pauses at a declared stop), as a passing adapter failure does: with `while-paused` the test stays paused at the stop; with `after-learner-continue` the learner continued that pause meanwhile, which the adapter accepted, so the test no longer pauses there and the read meets a thread that runs. A look at a pause, which reads its top frame alone, is answered. */
  stopStackReadRefused?: 'while-paused' | 'after-learner-continue'
  /** While the run reads the callers of the learner's pause in `lower` ({@link BunRunSteps.learnerPausesAfterOutsidePauses}: a read of more than its top frame), the learner presses Continue at that pause: with `accepted` the adapter accepts it before it answers the read, and the test runs on from the hook into the cited test, which pauses at the first stop, so the read answers that later pause's frames; with `refused-after-read` the adapter refuses it only once the run had the read's answer, and the pause still holds the test where it was. */
  learnerContinuesWhileCallersAreRead?: 'accepted' | 'refused-after-read'
}

/** Where `slugify` calls `lower` in the library: line 3, the first stop's line, at column 17. */
const LOWER_CALL = { line: 3, column: 17 }

/** Where the learner's own breakpoint holds the timer's call of `slugify` once the learner continued its pause at the first stop's place: `slugify`'s return, line 4 at column 3, which that call reaches before the test begins. */
const TIMER_LEARNER_PAUSE = { name: 'slugify', line: 4, column: 3 }

/** How many of the test's own timers the stack of {@link BunRunSteps.stackShowsBootstrap} shows below the stop's frame. */
const TIMER_CHAIN_LENGTH = 10

/**
 * The frames one timer of the test shows in a paused Bun stack: three of Codebook's test bootstrap, and the test's callback that set it.
 * @param timer - The timer's place in the chain, from 0 at the stop.
 * @param testFile - The cited test file.
 * @returns The four frames, top first.
 * @example timerFrames(0, '/repo/test/slug.test.ts').map(({ name }) => name) // => ['runTimerCallback', 'runFlagged', '<anonymous>', 'timer 1 of the test']
 */
function timerFrames(
  timer: number,
  testFile: string,
): DebugProtocol.StackFrame[] {
  const firstId = 2 + 4 * timer
  return [
    ...['runTimerCallback', 'runFlagged', '<anonymous>'].map((name, index) => ({
      id: firstId + index,
      name,
      line: 90,
      column: 9,
      source: { path: BUN_TEST_BOOTSTRAP },
    })),
    {
      id: firstId + 3,
      name: `timer ${timer + 1} of the test`,
      line: 6,
      column: 5,
      source: { path: testFile },
    },
  ]
}

/**
 * Reads this test process's own process group, which stands in for the Bun test process's group when a harness run binds through the product's ownership check.
 * @returns The group `ps` names for this process.
 */
function processGroupOfThisProcess(): number {
  return Number(
    execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], {
      encoding: 'utf8',
    }).trim(),
  )
}

/**
 * Drives one `adapter: "bun-test"` owned run through fake editor, debugger and process ports, recording the order of the hold, the arming, the release and the continuations.
 * The fake test process holds in the bootstrap's `beforeAll` until the run evaluates the release expression through the bound session's CDP connection; then it pauses at the first declared stop (or exits, as a step names), and each continuation runs it to the next declared stop or to its end.
 * @param t - The test; its end removes the folders.
 * @param steps - What the run's test does ({@link BunRunSteps}).
 * @returns The run, what the fakes observed, the learner's Continue, which the adapter accepts, refuses (`learnerContinueRefused`) or leaves unanswered until the test lets it refuse it (`learnerContinueAwaitingAnswer`), and the debugger's withdrawal of the latest owned breakpoint's binding (`debuggerWithdrawsBinding`).
 */
async function bunRunHarness(t: TestContext, steps: BunRunSteps = {}) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-owned-bun-run-')),
  )
  const reportDirectory = await mkdtemp(
    join(tmpdir(), 'codebook-owned-bun-report-'),
  )
  t.after(async () => {
    await removeTestFolder(directory)
    await removeTestFolder(reportDirectory)
  })
  const workingFolder = join(directory, 'packages', 'app')
  const sourceFile = join(workingFolder, 'src', 'slug.ts')
  const testFile = join(workingFolder, 'test', 'slug.test.ts')
  await mkdir(join(workingFolder, 'src'), { recursive: true })
  await mkdir(join(workingFolder, 'test'))
  // The working folder is the package folder the plan found: the nearest folder above the test that holds a package.json.
  await writeFile(
    join(workingFolder, 'package.json'),
    '{ "name": "app", "private": true }\n',
  )
  if (steps.bunfigWhenPlanned !== undefined)
    await writeFile(join(workingFolder, 'bunfig.toml'), steps.bunfigWhenPlanned)
  const libraryText = steps.stopMovesToNextLine
    ? LIBRARY_WITH_VALUE_BELOW_TEXT
    : LIBRARY_TEXT
  await writeFile(sourceFile, libraryText)
  await writeFile(testFile, TEST_TEXT)
  /** The folder the test process answers that it runs in when the binding reads its identity: the one a step names (created, so its real path can be read), else the working folder it was started in. */
  const answeredFolder =
    steps.answersWorkingFolder === undefined
      ? workingFolder
      : resolve(directory, steps.answersWorkingFolder)
  await mkdir(answeredFolder, { recursive: true })
  /** The folder the test process answers that it runs in once it reached the hold: the one a step names (created, so its real path can be read), else the folder it answered the binding with. */
  const folderAtHold =
    steps.changesFolderAfterBind === undefined
      ? answeredFolder
      : resolve(directory, steps.changesFolderAfterBind)
  await mkdir(folderAtHold, { recursive: true })
  /** The folder a timer of the test file moves the test process into while the run arms the first stop ({@link BunRunSteps.changesFolderWhileArming}), created so its real path can be read. */
  const folderWhileArming =
    steps.changesFolderWhileArming === undefined
      ? undefined
      : resolve(directory, steps.changesFolderWhileArming)
  if (folderWhileArming !== undefined)
    await mkdir(folderWhileArming, { recursive: true })
  /** The folder the test process runs in from the hold on: {@link folderAtHold}, until a timer of the test file moves it while the first stop is armed. */
  let folderNow = folderAtHold
  const testTitles = ['slug', 'joins lowercase words']
  const source = {
    ...STOP,
    hash: sha256(libraryText),
    column: steps.declaredColumn ?? STOP.column,
  }
  // Where the test pauses for each declared stop: the debugger binds and pauses at column 3 of the stop's line, or where the first stop's value begins.
  const firstPlace = steps.stopMovesToNextLine ? VALUE_PLACE : STOP
  const stopPlaces = steps.declaresSecondStop
    ? [firstPlace, SECOND_STOP]
    : [firstPlace]
  const launch = {
    runner: 'bun-test' as const,
    workspace: directory,
    workingFolder,
    execution: {
      runner: 'bun-test' as const,
      workingFolder: 'packages/app',
      workingFolderHasBunfig: steps.bunfigWhenPlanned !== undefined,
      bunVersion: '1.4.5',
    },
    bunfigIdentity:
      steps.bunfigWhenPlanned === undefined
        ? undefined
        : sha256(steps.bunfigWhenPlanned),
    testFile,
    testTitles,
    stops: [
      { file: sourceFile, source, inspections: [] },
      ...(steps.declaresSecondStop
        ? [{ file: sourceFile, source: SECOND_STOP, inspections: [] }]
        : []),
    ],
    program: '/Users/learner/.bun/bin/bun',
    args: ['test'],
    report: {
      directory: reportDirectory,
      file: join(reportDirectory, 'bun-report.xml'),
    },
    holdToken: HOLD_ID,
  }
  /** The order of what the run did: `hold-asked` (a read of the hold before it was reached), `hold-reached`, `arm`, `bound`, `release`, `continue`, `close`, `stop-debugging`. */
  const calls: string[] = []
  /** The run's journal, each detail copied into this realm. */
  const events: Array<{ type: string; detail: unknown }> = []
  /** How many times the run read the test process's elapsed time ({@link BunRunSteps.clockAdvancesMs}). */
  let elapsedReads = 0
  /** The id of each session the run asked the editor to stop, one entry for each request. */
  const stoppedSessionIds: string[] = []
  const attachConfigurations: vscode.DebugConfiguration[] = []
  const boundDirectories: string[] = []
  /** What each read of the test process's identity by the binding got, one entry for each read: `failed`, or the folder the test answered. */
  const identityReads: string[] = []
  const verifiedReports: unknown[] = []
  const snapshotInputs: Array<Record<string, unknown>> = []
  const inspectedImports: unknown[] = []
  /** The program of each test process the run started, one entry for each start. */
  const startedPrograms: string[] = []
  /** Closes the Codebook test output as the editor does when the learner closes its terminal: the run's own handler, which ends its preparation. */
  let closeOutput: (() => void) | undefined
  let tracker: vscode.DebugAdapterTracker | undefined
  let trackerFactory: vscode.DebugAdapterTrackerFactory | undefined
  let terminate: ((session: vscode.DebugSession) => void) | undefined
  let exitCode: number | null = null
  let holdReached = false
  /** The frame the paused test's stack shows, and the declared stop it pauses at (-1 before the first). */
  let pausedFrame = {
    name: 'slugify',
    line: STOP.line,
    column: STOP.column,
    path: sourceFile,
  }
  let pausedAtStop = -1
  /** Whether js-debug re-announced the pause at the first stop, and whether the adapter's news about the second breakpoint came since. */
  let pauseRefreshed = false,
    newsSent = false
  /** Whether the adapter already failed a read of the paused stack ({@link BunRunSteps.firstStackReadFails}). */
  let stackReadFailed = false
  /** Whether the learner already pressed Continue while the run read the callers of their pause in `lower` ({@link BunRunSteps.learnerContinuesWhileCallersAreRead}). */
  let learnerContinuedWhileCallersWereRead = false
  /** Whether the learner's pause while the test loads has not begun, holds the test, or ended; it ends when the learner continues. */
  let loadPause: 'none' | 'held' | 'ended' = 'none'
  const loadPauseEnded = defer<void>()
  /** Whether the learner's pause while the first stop is armed has not begun, holds the test, or ended, and whether the run released the hold while it held the test. */
  let armingPause: 'none' | 'held' | 'ended' = 'none',
    releasedDuringArmingPause = false
  /** Whether the run's own breakpoint has not paused the test while the hold keeps the tests waiting ({@link BunRunSteps.firstStopRunsWhileHeld}), holds it there, or let the timer's callback end. */
  let heldStopPause: 'none' | 'held' | 'ended' = 'none'
  /** How many more times the timer runs the first stop's line after its current pause while the tests are held ({@link BunRunSteps.heldPauses}). */
  let heldPausesLeft = (steps.heldPauses ?? 1) - 1
  /** Whether the run released the hold while its own breakpoint's pause held the test; the test runs on from the hold only once the timer's callback ended. */
  let releasedDuringHeldPause = false
  /** Whether the adapter already refused the learner's Continue of the pause the test was released at ({@link BunRunSteps.learnerContinueOfReleasedPauseRefusedWhileStackIsRead}). */
  let learnerContinueOfReleasedPauseRefused = false
  /** Whether the adapter refused the final continuation while the test process runs on until the run's release ends it ({@link BunRunSteps.finalContinueRefused} `process-ends-at-stop`). */
  let finalContinueRefusedWhileRunning = false
  /** The signal that ended the test process: SIGTERM once the run's release ended it ({@link BunRunSteps.finalContinueRefused} `process-ends-at-stop`), none otherwise. */
  let endedBySignal: NodeJS.Signals | null = null
  /** Settles once the run waits for the test process's exit after the adapter refused its final continuation while the process ran ({@link BunRunSteps.finalContinueRefused} `process-ends-at-stop`). */
  const exitWaitBegun = defer<void>()
  /** Settles once the run's release ended the test process that still ran. */
  const endedByRelease = defer<void>()
  /** Each folder the run's reads of the test process's working folder were answered with, in order. */
  const folderReads: string[] = []
  /** Each folder a release of the run found the test process in instead of the one it named, so it released nothing, in order. */
  const refusedReleases: string[] = []
  /** Whether the learner already pressed Continue while the run read a pause's window ({@link BunRunSteps.learnerContinueRefusedWhileWindowIsRead}). */
  let learnerContinuedWhileWindowWasRead = false
  /** A held read of Bun's report ({@link BunRunSteps.holdsReportRead}): begun once the run asks for the report, ended once the test lets it. */
  const reportReadBegun = defer<void>()
  const reportReadMayEnd = defer<void>()
  /** Whether the report folder was still on disk when the held read ended; unknown before it ended. */
  let reportOnDiskWhenReadEnded: boolean | undefined
  /** The hook the test pauses in at the stop's place outside the cited test, while it does; a continuation runs the test on from there. */
  let outsidePause: 'beforeAll' | 'afterAll' | 'timer' | undefined
  /** Whether the timer of the test file already paused at the stop's place ({@link BunRunSteps.otherTimerReachesStopFirst}). */
  let otherTimerPaused = false
  /** The cited test's window as the test bootstrap keeps it: closed until the test body runs. */
  let testWindow = { insideTest: false, testsEntered: 0 }
  /** Each value the run's reads of the cited test's window were answered with, in order. */
  const windowReads: unknown[] = []
  /** The file the run's release named for the count of the tests Bun entered, as the test bootstrap keeps it from its release on; none before the release, or when the release named none. */
  let entriesFileNamedAtRelease: string | undefined
  /** Whether the fake bootstrap's `afterAll` ran: it runs once, when the test process ended. */
  let testsEnteredWritten = false
  /** The fake bootstrap's `afterAll`, once the test process ended: it writes how many tests Bun had entered ({@link BunRunSteps.testsEnteredAtEnd}) into the file the release named, as the test bootstrap does, and writes nothing when no release named one. */
  const writeTestsEnteredAtEnd = async (): Promise<void> => {
    if (testsEnteredWritten || entriesFileNamedAtRelease === undefined) return
    testsEnteredWritten = true
    if (steps.testsEnteredAtEnd === 'unwritten') return
    const answered: unknown =
      typeof steps.windowAnswer === 'object' && steps.windowAnswer !== null
        ? Reflect.get(steps.windowAnswer, 'testsEntered')
        : undefined
    const testsEntered =
      steps.testsEnteredAtEnd ??
      (typeof answered === 'number' ? answered : testWindow.testsEntered)
    // A release removes the report folder, and the bootstrap's write then fails as the real one does: the run reads no count.
    await writeFile(entriesFileNamedAtRelease, String(testsEntered)).catch(
      () => undefined,
    )
  }
  /** The test pauses at a place: its stack shows it, and the adapter announces the pause with its reason (a breakpoint's unless named) and the hit ids it names. */
  const pauseAt = (
    frame: typeof pausedFrame,
    hitBreakpointIds?: number[],
    reason = 'breakpoint',
  ): void => {
    pausedFrame = frame
    tracker?.onDidSendMessage?.({
      type: 'event',
      event: 'stopped',
      body: {
        threadId: 1,
        reason,
        ...(hitBreakpointIds ? { hitBreakpointIds } : {}),
      },
    })
  }
  /** The frame of a declared stop's place. */
  const stopFrame = (index: number): typeof pausedFrame => ({
    name: 'slugify',
    line: stopPlaces[index]!.line,
    column: stopPlaces[index]!.column,
    path: sourceFile,
  })
  /** The test pauses at a declared stop in its body, at the owned breakpoint, which names its id unless js-debug drops it. */
  const pauseAtStop = (index: number): void => {
    // Another timer's work reaches the stop's line first, when a step says so.
    if (steps.otherTimerReachesStopFirst === index && !otherTimerPaused) {
      otherTimerPaused = true
      outsidePause = 'timer'
      testWindow = { insideTest: false, testsEntered: 1 }
      pauseAt(
        stopFrame(index),
        steps.pauseWithoutIds ? undefined : [OWNED_BREAKPOINT_ID],
      )
      return
    }
    pausedAtStop = index
    testWindow = {
      insideTest: true,
      testsEntered: steps.attemptsOfStops?.[index] ?? 1,
    }
    pauseAt(
      stopFrame(index),
      steps.pauseWithoutIds ? undefined : [OWNED_BREAKPOINT_ID],
    )
  }
  /** A hook of the test file runs the first declared stop's line outside the cited test: the owned breakpoint pauses there (the learner's too, when a step says so), or the learner's step lands there, while the window reads closed. */
  const pauseOutsideTest = (hook: 'beforeAll' | 'afterAll'): void => {
    outsidePause = hook
    testWindow = {
      insideTest: false,
      testsEntered: hook === 'beforeAll' ? 0 : 1,
    }
    // A step names no hit id.
    if (steps.outsidePauseReason !== undefined) {
      pauseAt(stopFrame(0), undefined, steps.outsidePauseReason)
      return
    }
    // A step that lands on the run's own breakpoint is reported as that breakpoint's pause; a Continue the learner sent while an earlier step still waited for its answer runs the hook on to it, when a step says so.
    const continuedWhileStepUnanswered = steps.stepUnansweredAtLearnerContinue
    const answerAfterPause =
      steps.learnerStepsToOutsidePause && !learnerStepped
        ? learnerStepsBeforePause()
        : continuedWhileStepUnanswered !== undefined && !learnerStepped
          ? learnerContinuesWhileStepUnanswered(continuedWhileStepUnanswered)
          : undefined
    const ownedHit = steps.pauseWithoutIds ? [] : [OWNED_BREAKPOINT_ID]
    pauseAt(
      stopFrame(0),
      steps.outsidePauseNamesLearnerBreakpoint
        ? [...ownedHit, LEARNER_BREAKPOINT_ID]
        : steps.pauseWithoutIds
          ? undefined
          : ownedHit,
    )
    answerAfterPause?.()
  }
  /** How many more times the hook pauses at the stop's place after its current pause outside the cited test ({@link BunRunSteps.outsidePauses}). */
  let outsidePausesLeft = (steps.outsidePauses ?? 1) - 1
  /** Whether the hook reached the learner's own breakpoint after its pauses at the stop's place ({@link BunRunSteps.learnerPausesAfterOutsidePauses}). */
  let learnerPausedAfterOutsidePauses = false
  /** The test runs on from its pause outside the cited test: a hook that runs the stop's line in a loop to its next pause there ({@link BunRunSteps.outsidePauses}); else from the `beforeAll` hook into the test body, which pauses at the first stop, or from the `afterAll` hook to its end, where the process exits with code 0 and its session ends. */
  const runOnFromOutsidePause = (): void => {
    const hook = outsidePause
    outsidePause = undefined
    // The other timer's work ends, and the test reaches the stop itself.
    if (hook === 'timer') {
      pauseAtStop(steps.otherTimerReachesStopFirst ?? 0)
      return
    }
    // A hook that runs the stop's line in a loop pauses there again: at once, or a while after the adapter announced that the test runs on.
    if (hook !== undefined && outsidePausesLeft > 0) {
      outsidePausesLeft--
      if (steps.outsidePauseAgainAfterMs === undefined) {
        pauseOutsideTest(hook)
        return
      }
      tracker?.onDidSendMessage?.({
        type: 'event',
        event: 'continued',
        body: { threadId: 1 },
      })
      setTimeout(() => pauseOutsideTest(hook), steps.outsidePauseAgainAfterMs)
      return
    }
    // Its pauses at the stop's place done, the hook reaches the learner's own breakpoint once, when a step says so; a Continue there runs the hook on.
    if (
      hook !== undefined &&
      steps.learnerPausesAfterOutsidePauses &&
      !learnerPausedAfterOutsidePauses
    ) {
      learnerPausedAfterOutsidePauses = true
      outsidePause = hook
      pauseAt({ ...HOOK_PAUSE, path: join(workingFolder, 'src', 'lower.ts') }, [
        LEARNER_BREAKPOINT_ID,
      ])
      return
    }
    if (hook === 'beforeAll') {
      pauseAtStop(0)
      return
    }
    exitCode = 0
    terminate?.(session as unknown as vscode.DebugSession)
  }
  /** js-debug refreshes the paused test's stack (Toggle Skipping this File, for example): it re-announces the same pause, with no client resume. */
  const refreshPause = (): void => {
    pauseRefreshed = true
    tracker?.onDidSendMessage?.({
      type: 'event',
      event: 'continued',
      body: { threadId: 1 },
    })
    pauseAt(pausedFrame)
  }
  const rootSession = {
    id: 'owned-bun-root-session',
    type: 'pwa-node',
    name: '',
    parentSession: undefined,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    customRequest: (): Promise<never> => new Promise(() => {}),
  }
  const session = {
    id: 'owned-bun-session',
    type: 'pwa-node',
    name: '',
    parentSession: rootSession,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    async customRequest(
      command: string,
      requested: { levels?: number } = {},
    ): Promise<unknown> {
      if (command === 'continue') {
        calls.push('continue')
        // Codebook continues the pause its own breakpoint made while the tests were held: the editor hands that request to the adapter through the run's tracker, as it hands every request, and the adapter accepts it; the timer's callback ends, and the test waits in the hold again, or runs on once released.
        if (heldStopPause === 'held') {
          heldStopPause = 'ended'
          answerContinue(sendContinueRequest(), true)
          // The timer runs the stop's line again at once, in a loop in its callback or at its next interval, when a step says so.
          if (
            heldPausesLeft > 0 ||
            (steps.heldPausesUntilRelease && !releasedDuringHeldPause)
          ) {
            heldPausesLeft--
            queueMicrotask(pauseAtStopWhileHeld)
          } else if (releasedDuringHeldPause) queueMicrotask(runAfterRelease)
          return {}
        }
        // A continuation of a pause outside the cited test runs the test on from its hook.
        if (outsidePause !== undefined) {
          // The learner presses Step as the adapter accepts this Continue, when a step says so.
          const refusesStep = steps.learnerStepRefusedAtCodebookContinue
          if (refusesStep !== undefined && !learnerStepRefusedAtContinue) {
            learnerStepRefusedAtContinue = true
            refuseLearnerStepAtCodebookContinue(refusesStep)
            return {}
          }
          queueMicrotask(runOnFromOutsidePause)
          return {}
        }
        // A continuation from a stop with a next one runs the test to that stop; the final one lets the test finish.
        if (pausedAtStop + 1 < stopPlaces.length) {
          // The test exits before its next stop when a step says so: its process ends, and its session with it.
          if (steps.exitsBeforeSecondStop !== undefined) {
            exitCode = steps.exitsBeforeSecondStop
            queueMicrotask(() =>
              terminate?.(session as unknown as vscode.DebugSession),
            )
            return {}
          }
          const next = pausedAtStop + 1
          queueMicrotask(() => pauseAtStop(next))
          return {}
        }
        // The test process ended, and the adapter cannot say that the test ran on, when a step says so.
        if (steps.finalContinueRefused !== undefined) {
          if (steps.finalContinueRefused === 'process-ended')
            exitCode = steps.exitCodeAtEnd ?? 0
          // The process runs on until the run's release ends it, when a step says so.
          finalContinueRefusedWhileRunning =
            steps.finalContinueRefused === 'process-ends-at-stop'
          throw new Error('Unable to resume')
        }
        exitCode = steps.exitCodeAtEnd ?? 0
        return {}
      }
      if (command === 'stackTrace') {
        // The learner continues the pause that holds the loading test while the run reads its stack: the adapter answers that the thread no longer pauses.
        if (
          steps.learnerPausesWhileLoading?.continuesWhileStackIsRead &&
          loadPause === 'held'
        ) {
          learnerContinues()
          throw new Error('Unable to find thread for evaluation')
        }
        // The adapter fails the run's first read of the paused stack while the test stays paused, when a step says so.
        if (steps.firstStackReadFails && !stackReadFailed) {
          stackReadFailed = true
          throw new Error('Unable to retrieve the stack trace')
        }
        // A read of more than the top frame: a stop's call stack, or the callers of a pause away from the declared source.
        const readsBelowTop = (requested.levels ?? 1) > 1
        // The adapter refuses the read of a declared stop's call stack, when a step says so: with the test still paused there, or once the learner's accepted Continue let it run on.
        if (
          steps.stopStackReadRefused !== undefined &&
          readsBelowTop &&
          pausedAtStop >= 0
        ) {
          if (steps.stopStackReadRefused === 'after-learner-continue')
            sendLearnerContinue(true)
          throw new Error('Unable to retrieve the stack trace')
        }
        // The learner presses Continue at their pause in lower while the run reads its callers, when a step says so.
        if (
          steps.learnerContinuesWhileCallersAreRead !== undefined &&
          readsBelowTop &&
          pausedFrame.name === 'lower' &&
          !learnerContinuedWhileCallersWereRead
        ) {
          learnerContinuedWhileCallersWereRead = true
          continueWhileCallersAreRead(steps.learnerContinuesWhileCallersAreRead)
        }
        // The learner continues the pause the test was released at while the run reads its stack, when a step says so: the test runs on to its first stop.
        if (
          steps.learnerContinuesReleasedPauseWhileStackIsRead &&
          releasedDuringHeldPause &&
          heldStopPause === 'held'
        )
          learnerContinues()
        // The learner continues the run's own pause while the run reads its stack before the release, when a step says so: the test waits in the hold again.
        if (
          steps.learnerContinuesHeldPauseWhileStackIsRead &&
          !releasedDuringHeldPause &&
          heldStopPause === 'held'
        )
          learnerContinues()
        // The learner continues their pause while the first stop is armed as the run reads its stack, and the timer's call of slugify pauses at the run's own breakpoint before the read is answered, when a step says so.
        if (
          steps.armingPauseStackReadAfterLearnerContinue &&
          armingPause === 'held'
        )
          learnerContinuesArmingPauseDuringRead()
        // The learner presses Continue at the pause the test was released at while the run reads its stack, and the adapter refuses it only once the run had the read's answer, when a step says so.
        if (
          steps.learnerContinueOfReleasedPauseRefusedWhileStackIsRead &&
          releasedDuringHeldPause &&
          heldStopPause === 'held' &&
          !learnerContinueOfReleasedPauseRefused
        ) {
          learnerContinueOfReleasedPauseRefused = true
          const answerLearnerContinue = sendLearnerContinueRequest()
          // A timer runs only once the promise reactions to the read's answer ran, so the run has acted on that answer by then.
          setTimeout(() => answerLearnerContinue(false), 0)
        }
        // The learner continues the pause the test was released at while the run reads its stack, and the read meets a thread that runs on, when a step says so.
        const afterContinue = steps.releasedPauseStackReadAfterLearnerContinue
        if (
          afterContinue !== undefined &&
          releasedDuringHeldPause &&
          heldStopPause === 'held'
        )
          learnerContinuesReleasedPauseDuringRead(afterContinue)
        // The adapter's news about the second breakpoint arrives while the run reads the refreshed pause's frame again.
        if (
          pauseRefreshed &&
          !newsSent &&
          steps.newsWhileRefreshedPauseIsRead
        ) {
          newsSent = true
          latestBreakpoint?.takeNews(steps.newsWhileRefreshedPauseIsRead)
        }
        const stackFrames: DebugProtocol.StackFrame[] = [
          {
            id: 1,
            name: pausedFrame.name,
            line: pausedFrame.line,
            column: pausedFrame.column,
            source: { path: pausedFrame.path },
          },
          // A pause in lower shows slugify, which called it, below it, when a step says so.
          ...(steps.lowerCalledFromStopLine && pausedFrame.name === 'lower'
            ? [
                {
                  id: 2,
                  name: 'slugify',
                  ...LOWER_CALL,
                  source: { path: sourceFile },
                },
              ]
            : []),
          ...(steps.stackShowsBootstrap
            ? Array.from({ length: TIMER_CHAIN_LENGTH }, (_, timer) =>
                timerFrames(timer, testFile),
              ).flat()
            : []),
        ]
        // The adapter answers as many frames as it was asked for.
        return {
          stackFrames: stackFrames.slice(0, requested.levels),
          totalFrames: stackFrames.length,
        } satisfies DebugProtocol.StackTraceResponse['body']
      }
      if (command === 'scopes')
        return {
          scopes: [
            {
              name: 'Closure (slugify)',
              variablesReference: 1,
              expensive: false,
            },
          ],
        } satisfies DebugProtocol.ScopesResponse['body']
      throw new Error(`Unexpected request ${command}`)
    },
  }
  /** The sequence number of the learner's next request to the adapter. */
  let learnerRequestSeq = 90
  /** Whether the learner stepped onto the stop's place already ({@link BunRunSteps.learnerStepsToOutsidePause}, {@link BunRunSteps.learnerStepsToHeldPause}), or continued while an earlier step waited for its answer ({@link BunRunSteps.stepUnansweredAtLearnerContinue}): only the first pause there follows such requests. */
  let learnerStepped = false
  /** Whether the learner pressed Step as the adapter accepted Codebook's Continue ({@link BunRunSteps.learnerStepRefusedAtCodebookContinue}): only at the first pause outside the cited test. */
  let learnerStepRefusedAtContinue = false
  /**
   * The editor sends the learner's Step Over to the adapter, which answers it only when the returned function is called: until then the step waits for its answer.
   * @returns Gives the adapter's answer: an accepted step runs the test on to the step's pause, a refused one leaves it where it was.
   */
  const sendLearnerStepRequest = (): ((accepted: boolean) => void) => {
    const seq = learnerRequestSeq++
    tracker?.onWillReceiveMessage?.({
      type: 'request',
      seq,
      command: 'next',
      arguments: { threadId: 1 },
    })
    return (accepted) =>
      tracker?.onDidSendMessage?.({
        type: 'response',
        seq: seq + 1_000,
        request_seq: seq,
        command: 'next',
        success: accepted,
      })
  }
  /**
   * The learner presses Step Over at an earlier pause of theirs, before the pause it leads to: the editor sends it to the adapter, which accepts it at once unless {@link BunRunSteps.learnerStepAnsweredAfterPause}; with {@link BunRunSteps.olderContinueAnswered}, that earlier pause is the one an older Continue led to, which the adapter answers around the step's answer; with {@link BunRunSteps.continueRefusedWhileStepping}, a second Continue that the adapter refuses follows it while the thread steps.
   * @returns Gives the adapter's answers that come only once the step's pause arrived.
   */
  const learnerStepsBeforePause = (): (() => void) => {
    learnerStepped = true
    const olderContinue = steps.olderContinueAnswered
    // The learner's Continue of an earlier pause ran the test on to the pause they step from before the adapter answered it, when a step says so.
    const answerOlderContinue =
      olderContinue === undefined ? undefined : continueToHookPauseUnanswered()
    const answerStep = sendLearnerStepRequest()
    if (olderContinue === 'before-the-step') answerOlderContinue?.(true)
    if (!steps.learnerStepAnsweredAfterPause) answerStep(true)
    if (olderContinue === 'after-the-step') answerOlderContinue?.(true)
    const refusal = steps.continueRefusedWhileStepping
    const answerSecondContinue =
      refusal === undefined ? undefined : sendLearnerContinueRequest()
    if (refusal === 'before-the-pause') answerSecondContinue?.(false)
    return (): void => {
      if (steps.learnerStepAnsweredAfterPause) answerStep(true)
      if (refusal === 'after-the-pause') answerSecondContinue?.(false)
    }
  }
  /**
   * The learner's Step Over of an earlier pause of theirs lands on their own breakpoint in the hook ({@link HOOK_PAUSE}) before the adapter answers it, and the learner presses Continue there, which the adapter accepts at once ({@link BunRunSteps.stepUnansweredAtLearnerContinue}); with `learner-steps-again` the hook reaches that breakpoint once more, and the learner steps from there onto the stop's place.
   * @param after - Where the accepted Continue runs the hook on to: the stop's place, or that breakpoint of the learner's once more.
   * @returns Gives the adapter's answers to the steps, which come only once the pause at the stop's place arrived.
   */
  const learnerContinuesWhileStepUnanswered = (
    after: NonNullable<BunRunSteps['stepUnansweredAtLearnerContinue']>,
  ): (() => void) => {
    learnerStepped = true
    const hookPause = {
      ...HOOK_PAUSE,
      path: join(workingFolder, 'src', 'lower.ts'),
    }
    const answerFirstStep = sendLearnerStepRequest()
    pauseAt(hookPause, [LEARNER_BREAKPOINT_ID])
    sendLearnerContinue(true)
    if (after === 'own-breakpoint-pauses')
      return (): void => answerFirstStep(true)
    // The hook reaches the learner's breakpoint once more, and the learner steps from there onto the stop's place.
    pauseAt(hookPause, [LEARNER_BREAKPOINT_ID])
    const answerSecondStep = sendLearnerStepRequest()
    return (): void => {
      answerSecondStep(true)
      answerFirstStep(true)
    }
  }
  /**
   * Codebook's Continue of the first pause outside the cited test reaches the adapter through the run's tracker, as the editor hands it every request, and the learner presses Step at that pause meanwhile: the adapter accepts the Continue and refuses the step, since the thread runs again, and the hook runs on to its next pause at the stop's place.
   * @param refused - Whether the adapter refuses the step before that next pause arrives, or only after it.
   */
  const refuseLearnerStepAtCodebookContinue = (
    refused: NonNullable<BunRunSteps['learnerStepRefusedAtCodebookContinue']>,
  ): void => {
    const codebookContinue = sendContinueRequest()
    const answerStep = sendLearnerStepRequest()
    answerContinue(codebookContinue, true)
    if (refused === 'before-the-next-pause') answerStep(false)
    queueMicrotask(() => {
      runOnFromOutsidePause()
      if (refused === 'after-the-next-pause') answerStep(false)
    })
  }
  /**
   * The editor sends the learner's Continue to the adapter, which answers it only when the returned function is called: until then the Continue waits for its answer.
   * @returns Gives the adapter's answer: an accepted Continue lets the test run on, a refused one leaves it paused.
   */
  const sendLearnerContinueRequest = (): ((accepted: boolean) => void) => {
    const seq = learnerRequestSeq++
    tracker?.onWillReceiveMessage?.({
      type: 'request',
      seq,
      command: 'continue',
      arguments: { threadId: 1 },
    })
    return (accepted) =>
      tracker?.onDidSendMessage?.({
        type: 'response',
        seq: seq + 1_000,
        request_seq: seq,
        command: 'continue',
        success: accepted,
        ...(accepted
          ? { body: { allThreadsContinued: false } }
          : { message: 'Unable to resume' }),
      })
  }
  /**
   * The editor sends the learner's Continue to the adapter, which answers it at once: an accepted one lets the test run on, a refused one leaves it paused.
   * @param accepted - Whether the adapter accepts the Continue.
   */
  const sendLearnerContinue = (accepted: boolean): void => {
    sendLearnerContinueRequest()(accepted)
  }
  /** The learner presses Continue at their own pause and the adapter refuses it, as js-debug answers "Unable to resume" when the inspector does not resume: the test stays paused where it is. */
  const learnerContinueRefused = (): void => {
    sendLearnerContinue(false)
  }
  /**
   * The editor hands a `continue` to the adapter through the run's tracker, as it hands every request, the learner's and Codebook's own alike; the adapter answers it later ({@link answerContinue}).
   * @returns The request's sequence number, which the answer names.
   */
  const sendContinueRequest = (): number => {
    const seq = learnerRequestSeq++
    tracker?.onWillReceiveMessage?.({
      type: 'request',
      seq,
      command: 'continue',
      arguments: { threadId: 1 },
    })
    return seq
  }
  /**
   * The adapter answers a `continue` the editor handed it ({@link sendContinueRequest}): an accepted one lets the test run on, a refused one leaves it paused.
   * @param seq - The request's sequence number.
   * @param accepted - Whether the adapter accepts it.
   */
  const answerContinue = (seq: number, accepted: boolean): void => {
    tracker?.onDidSendMessage?.({
      type: 'response',
      seq: seq + 1_000,
      request_seq: seq,
      command: 'continue',
      success: accepted,
      ...(accepted
        ? { body: { allThreadsContinued: false } }
        : { message: 'Unable to resume' }),
    })
  }
  /**
   * The learner presses Continue at their own pause and the adapter has not answered yet: the editor sent the request, and the test stays paused where it is until the adapter answers.
   * @returns Lets the adapter refuse that Continue, as js-debug answers "Unable to resume" when the inspector does not resume.
   */
  const learnerContinueAwaitingAnswer = (): (() => void) => {
    const seq = sendContinueRequest()
    return (): void => answerContinue(seq, false)
  }
  /** js-debug calls the latest owned breakpoint unverified, as its news does when it withdraws a binding. */
  const debuggerWithdrawsBinding = (): void => {
    latestBreakpoint?.takeNews('withdrawn')
  }
  /** The learner continues their own pause in the native debugger: the editor sends `continue`, the adapter accepts it, and the test runs on, to the hold after a pause while its file loads, back to the hold or, once released, to the first stop after a pause while that stop is armed, to the first stop after a pause on that stop's line. */
  const learnerContinues = (): void => {
    sendLearnerContinue(true)
    if (loadPause === 'held') {
      loadPause = 'ended'
      loadPauseEnded.resolve()
      return
    }
    if (armingPause === 'held') {
      armingPause = 'ended'
      // A release the run sent while the pause held the test lets it run on now.
      if (releasedDuringArmingPause) pauseAtStop(0)
      return
    }
    // A pause at the first stop's place while the tests are held: the timer's callback ends, and the test waits in the hold again, or runs on once released.
    if (heldStopPause === 'held') {
      heldStopPause = 'ended'
      if (releasedDuringHeldPause) runAfterRelease()
      return
    }
    if (outsidePause !== undefined) {
      runOnFromOutsidePause()
      return
    }
    pauseAtStop(0)
  }
  /**
   * The learner continues the pause the test was released at while the run reads its stack, and the adapter accepts that Continue before it answers the read ({@link BunRunSteps.releasedPauseStackReadAfterLearnerContinue}).
   * @param after - What the read then meets: a thread that runs, which the adapter refuses to read, the test pausing at the first stop only afterwards; or the learner's own breakpoint on line 4 in the timer's call of `slugify`, whose frames the read answers.
   * @throws The adapter's refusal of the read, for a thread that runs.
   */
  const learnerContinuesReleasedPauseDuringRead = (
    after: NonNullable<
      BunRunSteps['releasedPauseStackReadAfterLearnerContinue']
    >,
  ): void => {
    sendLearnerContinue(true)
    heldStopPause = 'ended'
    if (after === 'learner-breakpoint') {
      pauseAt({ ...TIMER_LEARNER_PAUSE, path: sourceFile }, [
        LEARNER_BREAKPOINT_ID,
      ])
      return
    }
    // The timer's callback ends, and the test reaches the first stop, only after the adapter refused the read.
    setTimeout(runAfterRelease, 0)
    throw new Error('Thread is not paused')
  }
  /** The learner continues their pause while the first stop is armed as the run reads its stack, and the timer's call of `slugify` pauses at the first stop's place at the run's own breakpoint before the adapter answers the read ({@link BunRunSteps.armingPauseStackReadAfterLearnerContinue}); the learner continues that pause too once the run had the read's answer, and the test waits in the hold again. */
  const learnerContinuesArmingPauseDuringRead = (): void => {
    learnerContinues()
    pauseAtStopWhileHeld()
    // A timer runs only once the promise reactions to the read's answer ran, so the run has acted on that answer by then.
    setTimeout(learnerContinues, 0)
  }
  /**
   * The learner presses Continue at their pause in `lower` while the run reads its callers ({@link BunRunSteps.learnerContinuesWhileCallersAreRead}).
   * @param answer - Whether the adapter accepts that Continue before it answers the read, so the test runs on from the hook to the first stop, or refuses it only once the run had the read's answer, so the pause still holds the test where it was.
   */
  const continueWhileCallersAreRead = (
    answer: NonNullable<BunRunSteps['learnerContinuesWhileCallersAreRead']>,
  ): void => {
    if (answer === 'accepted') {
      learnerContinues()
      return
    }
    const answerLearnerContinue = sendLearnerContinueRequest()
    // A timer runs only once the promise reactions to the read's answer ran, so the run has acted on that answer by then.
    setTimeout(() => answerLearnerContinue(false), 0)
  }
  /**
   * The learner continues the pause the test is released at as soon as the release reached the test process, and the adapter accepts that Continue before the run reads the release's answer ({@link BunRunSteps.learnerContinuesReleasedPauseBeforeReleaseAnswer}).
   * @param order - Whether the test pauses at the first stop before that answer, or only after the run's first look for the stop found it running.
   */
  const learnerContinuesReleasedPauseAtRelease = (
    order: NonNullable<
      BunRunSteps['learnerContinuesReleasedPauseBeforeReleaseAnswer']
    >,
  ): void => {
    if (order === 'stop-pauses-first') {
      learnerContinues()
      return
    }
    sendLearnerContinue(true)
    heldStopPause = 'ended'
    // A timer runs only once the promise reactions to the release's answer ran, so the run's first look for the stop comes before this pause.
    setTimeout(runAfterRelease, 0)
  }
  /**
   * The learner's Continue of an earlier pause reaches the adapter, which runs the test on to the learner's own breakpoint in the hook ({@link HOOK_PAUSE}) before it answers that Continue ({@link BunRunSteps.olderContinueAnswered}).
   * @returns Gives the adapter's late answer to that Continue.
   */
  const continueToHookPauseUnanswered = (): ((accepted: boolean) => void) => {
    const answerOlderContinue = sendLearnerContinueRequest()
    pauseAt({ ...HOOK_PAUSE, path: join(workingFolder, 'src', 'lower.ts') }, [
      LEARNER_BREAKPOINT_ID,
    ])
    return answerOlderContinue
  }
  /** The learner's own breakpoint pauses the test once it reached the hold, while the run arms the first stop; the learner continues it after a while, unless the test does it for them. */
  const pauseWhileArming = (continuesAfterMs: number | undefined): void => {
    armingPause = 'held'
    pauseAt({ ...ARMING_PAUSE, path: join(workingFolder, 'src', 'lower.ts') }, [
      LEARNER_BREAKPOINT_ID,
    ])
    if (continuesAfterMs !== undefined)
      setTimeout(learnerContinues, continuesAfterMs)
  }
  /** A timer the test file set runs the first declared stop's line while the hold keeps the tests waiting ({@link BunRunSteps.firstStopRunsWhileHeld}): the run's own breakpoint pauses the test there, outside the cited test, beside the learner's when a step says so, naming no hit id when js-debug drops them; or the learner's step lands there. */
  const pauseAtStopWhileHeld = (): void => {
    heldStopPause = 'held'
    // A step names no hit id.
    if (steps.heldPauseReason !== undefined) {
      pauseAt(stopFrame(0), undefined, steps.heldPauseReason)
      return
    }
    // A step of the learner's that lands on the run's own breakpoint is reported as that breakpoint's pause.
    const answerAfterPause =
      steps.learnerStepsToHeldPause && !learnerStepped
        ? learnerStepsBeforePause()
        : undefined
    const hitBreakpointIds = steps.firstStopRunsWhileHeld
      ?.namesLearnerBreakpoint
      ? [OWNED_BREAKPOINT_ID, LEARNER_BREAKPOINT_ID]
      : [OWNED_BREAKPOINT_ID]
    pauseAt(stopFrame(0), steps.pauseWithoutIds ? undefined : hitBreakpointIds)
    answerAfterPause?.()
  }
  /** Whether the learner continued the pause outside the cited test while the run read its window ({@link BunRunSteps.learnerContinuesOutsidePauseWhileWindowIsRead}). */
  let learnerContinuedOutsidePause = false
  /**
   * The learner continues the pause outside the cited test while the run reads its window, and the hook runs on to the learner's own breakpoint, where the test pauses again on the same thread; a Continue of that pause runs the test on from the hook.
   * @param answer - Whether the adapter accepts the Continue before the read is answered, or answers it only after the run had the read's answer.
   */
  const learnerContinuesOutsidePause = (
    answer: NonNullable<
      BunRunSteps['learnerContinuesOutsidePauseWhileWindowIsRead']
    >,
  ): void => {
    learnerContinuedOutsidePause = true
    const answerContinue = sendLearnerContinueRequest()
    // The test runs on from the hook into the cited test, which pauses at the first stop before the read is answered.
    if (answer === 'reaches-the-stop') {
      answerContinue(true)
      runOnFromOutsidePause()
      return
    }
    const runOnToLearnerBreakpoint = (): void => {
      answerContinue(true)
      // The hook reaches the learner's breakpoint unless another Continue already ran the test to its end.
      if (outsidePause !== undefined)
        pauseAt(
          { ...HOOK_PAUSE, path: join(workingFolder, 'src', 'lower.ts') },
          [LEARNER_BREAKPOINT_ID],
        )
    }
    if (answer === 'reaches-own-breakpoint') {
      runOnToLearnerBreakpoint()
      return
    }
    // A timer runs only once the promise reactions to the read's answer ran, so the run has acted on that answer by then.
    setTimeout(runOnToLearnerBreakpoint, 0)
  }
  /** The learner's own breakpoint pauses the test while its file loads; the learner continues it after a while, unless the test does it for them. */
  const pauseWhileLoading = (): void => {
    loadPause = 'held'
    pauseAt({ ...LOAD_PAUSE, path: join(workingFolder, 'src', 'lower.ts') }, [
      LEARNER_BREAKPOINT_ID,
    ])
    const continuesAfterMs = steps.learnerPausesWhileLoading?.continuesAfterMs
    if (continuesAfterMs !== undefined)
      setTimeout(learnerContinues, continuesAfterMs)
  }
  /** The test runs on after the release: it pauses at the first declared stop (first at the learner's breakpoint on its line, or in a hook outside the cited test, when a step says so), or its process exits; a learner's pause that still holds it lets it run on only once continued. */
  const runAfterRelease = (): void => {
    if (armingPause === 'held') {
      releasedDuringArmingPause = true
      return
    }
    if (steps.exitsAfterRelease !== undefined) {
      exitCode = steps.exitsAfterRelease
      terminate?.(session as unknown as vscode.DebugSession)
      return
    }
    if (steps.pausesOutsideTest !== undefined) {
      pauseOutsideTest(steps.pausesOutsideTest)
      return
    }
    if (steps.learnerPausesFirstOnStopLineAtColumn !== undefined) {
      pauseAt({
        ...stopFrame(0),
        column: steps.learnerPausesFirstOnStopLineAtColumn,
      })
      return
    }
    pauseAtStop(0)
  }
  /** Answers one `Runtime.evaluate` of the run as the test bootstrap's hold does. */
  const evaluateInTest = (expression: string): unknown => {
    if (expression.includes('.release(')) {
      calls.push('release')
      // The bootstrap keeps the file the release names, where its afterAll writes the count of the tests Bun entered.
      const named = /\.release\(("(?:[^"\\]|\\.)*")\)/.exec(expression)?.[1]
      entriesFileNamedAtRelease =
        named === undefined ? undefined : String(JSON.parse(named))
      // Nothing runs while a pause holds the test process: the test begins once the paused callback ended.
      if (heldStopPause === 'held') {
        releasedDuringHeldPause = true
        // The learner continues that pause before the release's answer, when a step says so: the test runs on to its first stop.
        const order = steps.learnerContinuesReleasedPauseBeforeReleaseAnswer
        if (order !== undefined) learnerContinuesReleasedPauseAtRelease(order)
      } else queueMicrotask(runAfterRelease)
      return true
    }
    // A test the learner's breakpoint holds while its file loads has not reached the hold.
    if (loadPause === 'held') {
      calls.push('hold-asked')
      return false
    }
    // The hold is reached shortly after the attach, unless the test file never finishes loading.
    if (!holdReached && !steps.holdNeverReached && calls.includes('hold-asked'))
      holdReached = true
    if (!holdReached) {
      calls.push('hold-asked')
      return false
    }
    if (!calls.includes('hold-reached')) calls.push('hold-reached')
    return true
  }
  /** Answers one `Runtime.evaluate` over the CDP connection: the read of the cited test's window as the test bootstrap keeps it, the release of the hold, which compares the folder it names with {@link folderNow} first, and the read of the working folder with {@link folderNow}; for the hold, a pause the learner makes while the file loads begins at the run's first read of the hold and may hold that read's answer back. */
  const answerEvaluate = async (expression: string): Promise<unknown> => {
    // The run's read of the cited test's window, at a pause.
    if (expression.includes('.testWindow')) {
      if (steps.windowReadUnanswered) return new Promise(() => {})
      // The learner continues the pause outside the cited test while this read waits for its answer, when a step says so.
      if (
        steps.learnerContinuesOutsidePauseWhileWindowIsRead !== undefined &&
        outsidePause !== undefined &&
        !learnerContinuedOutsidePause
      ) {
        learnerContinuesOutsidePause(
          steps.learnerContinuesOutsidePauseWhileWindowIsRead,
        )
        // The read that the learner's Continue overtook gets no answer, when a step says so.
        if (steps.overtakenWindowReadUnanswered) return new Promise(() => {})
      }
      // The learner presses Continue at the pause while this read waits for its answer, and the adapter refuses it once the run had the answer, when a step says so.
      if (
        steps.learnerContinueRefusedWhileWindowIsRead &&
        !learnerContinuedWhileWindowWasRead
      ) {
        learnerContinuedWhileWindowWasRead = true
        const answerLearnerContinue = sendLearnerContinueRequest()
        // A timer runs only once the promise reactions to the read's answer ran, so the run has acted on that answer by then.
        setTimeout(() => answerLearnerContinue(false), 0)
      }
      const value =
        steps.windowAnswer === undefined ? testWindow : steps.windowAnswer
      windowReads.push(value)
      return { result: { type: 'object', value } }
    }
    // The run's release of the hold, evaluated as the test bootstrap's expression is: one that names a folder releases nothing while the test process runs in another, and answers that folder.
    if (expression.includes('.release(')) {
      const namedFolder = /workingFolder !== ("(?:[^"\\]|\\.)*")/.exec(
        expression,
      )?.[1]
      if (
        namedFolder !== undefined &&
        String(JSON.parse(namedFolder)) !== folderNow
      ) {
        refusedReleases.push(folderNow)
        return { result: { type: 'string', value: folderNow } }
      }
      return { result: { type: 'boolean', value: evaluateInTest(expression) } }
    }
    // The run's read of the test process's working folder, once it reached the hold.
    if (expression.includes('process.cwd()')) {
      folderReads.push(folderNow)
      return { result: { type: 'string', value: folderNow } }
    }
    // A test process whose reads of the hold get no answer while it runs.
    if (steps.holdReadsUnanswered) return new Promise(() => {})
    const value = evaluateInTest(expression)
    if (steps.learnerPausesWhileLoading && loadPause === 'none') {
      pauseWhileLoading()
      // A paused test answers this read only once the learner continued.
      if (steps.learnerPausesWhileLoading.holdsBackRead)
        await loadPauseEnded.promise
    }
    return { result: { type: 'boolean', value } }
  }
  /** Whether the binding reads the test process's identity through the product's ownership check, as a step asks ({@link BunRunSteps.answersWorkingFolder}, {@link BunRunSteps.firstIdentityReadFails}, {@link BunRunSteps.changesFolderAfterBind}). */
  const readsIdentity =
    steps.answersWorkingFolder !== undefined ||
    steps.firstIdentityReadFails === true ||
    steps.changesFolderAfterBind !== undefined
  /** Answers one read of the test process's identity (its `process.pid` and `process.cwd()`) as the wire message's fields: the first read fails when a step says so, every other names this test process and {@link answeredFolder}. */
  const answerIdentity = (): object => {
    if (steps.firstIdentityReadFails && identityReads.length === 0) {
      identityReads.push('failed')
      return { error: { message: 'Cannot find default execution context' } }
    }
    identityReads.push(answeredFolder)
    return {
      result: {
        result: {
          type: 'object',
          value: { pid: process.pid, cwd: answeredFolder },
        },
      },
    }
  }
  /** The test process's end of the debugger's connection, as js-debug's proxy gives the binding one: each `Runtime.evaluate` is answered as the test process evaluates it, the read of its identity included. */
  class TestProcessSocket extends EventTarget {
    send(message: string): void {
      const request: { id: number; params: { expression: string } } =
        JSON.parse(message)
      const reply = (fields: object): void => {
        this.dispatchEvent(
          new MessageEvent('message', {
            data: JSON.stringify({ id: request.id, ...fields }),
          }),
        )
      }
      // The identity read asks for the process's id beside its working folder; every other evaluation (the hold, the folder once the hold is reached, the window) is answered as the test process evaluates it.
      if (request.params.expression.includes('process.pid'))
        reply(answerIdentity())
      else
        void answerEvaluate(request.params.expression).then((result) =>
          reply({ result }),
        )
    }
    close(): void {
      this.dispatchEvent(new Event('close'))
    }
  }
  const textDocuments: Array<{
    uri: { scheme: string; fsPath: string }
    isDirty: boolean
    getText: () => string
  }> = []
  /** The learner types into the cited source and does not save: the editor holds its document with that text. */
  const typeIntoCitedSource = (text: string): void => {
    textDocuments.push({
      uri: { scheme: 'file', fsPath: sourceFile },
      isDirty: true,
      getText: () => text,
    })
  }
  /** A source breakpoint of the editor: the learner's, and the stand-in's own only when a step lists it ({@link BunRunSteps.editorListsOwnedBreakpoint}); a logpoint carries the message it logs. */
  class SourceBreakpoint {
    readonly enabled = true
    constructor(
      readonly id: string,
      readonly location: {
        uri: { fsPath: string }
        range: { start: { line: number; character: number } }
      },
      readonly logMessage?: string,
    ) {}
  }
  /** The path the editor names the learner's breakpoint by: the cited source's real path unless a step spells it otherwise ({@link BunRunSteps.learnerBreakpointSpelling}). */
  let learnerBreakpointFile = sourceFile
  if (steps.learnerBreakpointSpelling === 'through-link') {
    const linkFolder = await mkdtemp(join(tmpdir(), 'codebook-owned-bun-link-'))
    t.after(() => removeTestFolder(linkFolder))
    const repositoryLink = join(linkFolder, 'repository')
    await symlink(directory, repositoryLink)
    learnerBreakpointFile = join(
      repositoryLink,
      'packages',
      'app',
      'src',
      'slug.ts',
    )
  }
  if (steps.learnerBreakpointSpelling === 'other-case')
    learnerBreakpointFile = join(directory, 'Packages', 'App', 'src', 'slug.ts')
  /** The editor's source breakpoints, as `vscode.debug.breakpoints` lists them. */
  const editorBreakpoints: SourceBreakpoint[] =
    steps.learnerPausesFirstOnStopLineAtColumn === undefined &&
    !steps.learnerBreakpointOnStopLine
      ? []
      : [
          new SourceBreakpoint('learner-breakpoint', {
            uri: { fsPath: learnerBreakpointFile },
            range: {
              start: {
                line: (steps.learnerBreakpointLine ?? STOP.line) - 1,
                character: 0,
              },
            },
          }),
        ]
  // The learner's logpoint on the first stop's line, when a step lists one.
  if (steps.learnerLogpointOnStopLine)
    editorBreakpoints.push(
      new SourceBreakpoint(
        'learner-logpoint',
        {
          uri: { fsPath: learnerBreakpointFile },
          range: { start: { line: STOP.line - 1, character: 0 } },
        },
        'slugify {title}',
      ),
    )
  let arms = 0
  let latestBreakpoint: Breakpoint | undefined
  class Breakpoint {
    /** The stand-in's editor breakpoint: the run tells the learner's breakpoints from it by its id. */
    readonly breakpoint: { id: string }
    private boundAt?: { line: number; column?: number }
    private refusedAt?: { line: number; column: number }
    constructor(file: string, line: number) {
      const armIndex = arms++
      this.breakpoint = { id: `owned-breakpoint-${armIndex + 1}` }
      latestBreakpoint = this
      calls.push('arm')
      // The editor lists the owned breakpoint from its arming on, as OwnedRepositoryBreakpoint adds it, when a step says so.
      if (steps.editorListsOwnedBreakpoint)
        editorBreakpoints.push(
          new SourceBreakpoint(this.breakpoint.id, {
            uri: { fsPath: file },
            range: { start: { line: line - 1, character: 0 } },
          }),
        )
      if (armIndex === 0 && steps.typedWhileArming !== undefined)
        typeIntoCitedSource(steps.typedWhileArming)
      if (armIndex === 0 && steps.learnerPausesWhileArming !== undefined)
        pauseWhileArming(steps.learnerPausesWhileArming.continuesAfterMs)
      // A timer of the test file moves the test process to another folder while the first stop is armed, when a step says so.
      if (armIndex === 0 && folderWhileArming !== undefined)
        folderNow = folderWhileArming
      // The debugger verifies the breakpoint once the loaded script is mapped, unless it never does.
      if (
        steps.bindsAfterMs === undefined ||
        (armIndex === 1 && steps.secondStopNeverBinds)
      )
        return
      setTimeout(() => {
        calls.push('bound')
        const place =
          armIndex === 0 ? firstPlace : { line, column: STOP.column }
        this.boundAt = steps.bindsAtLineOnly ? { line: place.line } : place
        // A timer the test file set runs the first stop's line once it verified, while the hold keeps the tests waiting.
        if (armIndex === 0 && steps.firstStopRunsWhileHeld)
          pauseAtStopWhileHeld()
        // js-debug refreshes the paused stack once the second stop verified.
        if (armIndex === 1 && steps.newsWhileRefreshedPauseIsRead)
          refreshPause()
      }, steps.bindsAfterMs)
    }
    /** The adapter's later news about this breakpoint: it moved to {@link MOVED_PLACE}, which its owner refuses, or it is unverified now. */
    takeNews(news: 'moved' | 'withdrawn'): void {
      this.boundAt = undefined
      if (news === 'moved') this.refusedAt = MOVED_PLACE
    }
    async registered() {
      return { status: 'pending', breakpointId: OWNED_BREAKPOINT_ID }
    }
    boundPlace() {
      return this.boundAt
    }
    // A whole position only: a binding the adapter named by its line alone has none.
    verifiedPlace() {
      return this.boundAt?.column === undefined ? undefined : this.boundAt
    }
    async assertBoundAsDeclared(): Promise<void> {}
    /** The editor no longer lists the owned breakpoint once it is retired or removed, as OwnedRepositoryBreakpoint removes it. */
    private unlist(): void {
      const listed = editorBreakpoints.findIndex(
        (candidate) => candidate.id === this.breakpoint.id,
      )
      if (listed >= 0) editorBreakpoints.splice(listed, 1)
    }
    async retire(): Promise<void> {
      this.unlist()
    }
    remove(): void {
      this.unlist()
    }
    onRequest(): void {}
    onResponse(): void {}
    onEvent(): void {}
    refusedPlace() {
      return this.refusedAt
    }
  }
  class OutputTerminal {
    readonly terminal = { name: 'Codebook · Test output' }
    /** Keeps the run's handler of an unexpected close, which the learner's close of the terminal calls ({@link BunRunSteps.outputClosedDuringFolderCheck}). */
    constructor(
      _runId: string,
      _editor: unknown,
      onUnexpectedClose?: () => void,
    ) {
      closeOutput = onUnexpectedClose
    }
    /** The run waits for its terminal after the launch's checks and before Bun starts: the learner saves the test file, or a file of the working folder, or replaces the test file's folder with a link to another checkout's, meanwhile when a step says so. */
    async ready(): Promise<void> {
      if (steps.testFileSavedWhileTheTerminalOpens !== undefined)
        await writeFile(testFile, steps.testFileSavedWhileTheTerminalOpens)
      const saved = steps.savedInWorkingFolderWhileTheTerminalOpens
      if (saved !== undefined)
        await writeFile(join(workingFolder, saved.path), saved.text)
      if (steps.testFolderLinkedToAnotherCheckoutWhileTheTerminalOpens) {
        const otherCheckout = await realpath(
          await mkdtemp(join(tmpdir(), 'codebook-owned-bun-other-checkout-')),
        )
        t.after(() => removeTestFolder(otherCheckout))
        const otherTestFolder = join(otherCheckout, 'packages', 'app', 'test')
        await mkdir(otherTestFolder, { recursive: true })
        await writeFile(join(otherTestFolder, 'slug.test.ts'), SAVED_TEST_TEXT)
        // not cleanup: the step replaces the package's test folder with a link to another checkout while the terminal opens.
        await rm(join(workingFolder, 'test'), { recursive: true })
        await symlink(otherTestFolder, join(workingFolder, 'test'))
      }
    }
    write(): void {}
    reveal(): void {}
    dispose(): void {}
  }
  const editor = {
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    SourceBreakpoint,
    workspace: { getWorkspaceFolder: () => undefined, textDocuments },
    debug: {
      breakpoints: editorBreakpoints,
      registerDebugAdapterTrackerFactory(
        _type: string,
        factory: vscode.DebugAdapterTrackerFactory,
      ) {
        trackerFactory = factory
        return { dispose: () => undefined }
      },
      onDidTerminateDebugSession(
        listener: (ended: vscode.DebugSession) => void,
      ) {
        terminate = listener
        return { dispose: () => undefined }
      },
      async startDebugging(
        _folder: unknown,
        configuration: vscode.DebugConfiguration,
      ) {
        attachConfigurations.push(configuration)
        for (const each of [rootSession, session])
          each.configuration = {
            ...each.configuration,
            name: configuration.name,
          }
        await trackerFactory?.createDebugAdapterTracker(
          rootSession as unknown as vscode.DebugSession,
        )
        tracker =
          (await trackerFactory?.createDebugAdapterTracker(
            session as unknown as vscode.DebugSession,
          )) ?? undefined
        // The test file fails at once: Bun exits while the debugger attaches, and both sessions end before either binds.
        if (steps.exitsDuringAttach !== undefined) {
          exitCode = steps.exitsDuringAttach
          terminate?.(session as unknown as vscode.DebugSession)
          terminate?.(rootSession as unknown as vscode.DebugSession)
        }
        return true
      },
      async stopDebugging(stopped?: { id: string }): Promise<void> {
        calls.push('stop-debugging')
        stoppedSessionIds.push(stopped?.id ?? 'no session named')
      },
    },
  }
  const module = await loadModule<typeof OwnedNodeTestRunModule>(
    resolve(__dirname, '../ownedNodeTestRun.js'),
    {
      vscode: editor,
      './constants': {
        ...constants,
        NODE_TEST_ATTACH_TIMEOUT_MS:
          steps.budgetMs ?? constants.NODE_TEST_ATTACH_TIMEOUT_MS,
        PROGRAM_RUNNING_TIMEOUT_MS:
          steps.budgetMs ?? constants.PROGRAM_RUNNING_TIMEOUT_MS,
        ACTIVE_TIMEOUT_MS: steps.answerBoundMs ?? constants.ACTIVE_TIMEOUT_MS,
        BUN_TEST_WINDOW_READ_TIMEOUT_MS:
          steps.windowReadBoundMs ?? constants.BUN_TEST_WINDOW_READ_TIMEOUT_MS,
      },
      './ownedRepositoryBreakpoint': {
        OwnedRepositoryBreakpoint: Breakpoint,
        OwnedBreakpointMovedError: class extends Error {},
      },
      './nodeTestOutputTerminal': { NodeTestOutputTerminal: OutputTerminal },
      // Only the sealing is replaced: the module's other checks run on the real test file.
      './utils/prepareBunTestLaunch': {
        ...prepareBunTestLaunchModule,
        prepareBunTestLaunch: async () => launch,
        // The real comparison; the learner's breakpoint pauses the test while the one at the hold runs, or the learner saved the test file before it, when a step says so.
        verifyBunTestFile: async (
          ...compared: Parameters<
            typeof prepareBunTestLaunchModule.verifyBunTestFile
          >
        ): Promise<void> => {
          if (
            steps.learnerPausesWhileTestFileIsCompared &&
            holdReached &&
            armingPause === 'none'
          )
            pauseWhileArming(undefined)
          // The learner continues the run's own breakpoint's pause while the test file is compared, when a step says so.
          if (
            steps.learnerContinuesHeldPauseWhileTestFileIsCompared &&
            heldStopPause === 'held' &&
            !releasedDuringHeldPause
          )
            learnerContinues()
          // The learner saved the test file while the run's own breakpoint's pause held the test, when a step says so.
          const savedText = steps.testFileSavedWhileHeldPauseHolds
          if (savedText !== undefined && heldStopPause === 'held')
            await writeFile(testFile, savedText)
          await prepareBunTestLaunchModule.verifyBunTestFile(...compared)
        },
        // The real check; the learner closes the test output while it runs when a step says so.
        verifyBunTestWorkingFolder: (
          ...checked: Parameters<
            typeof prepareBunTestLaunchModule.verifyBunTestWorkingFolder
          >
        ): Promise<void> => {
          const checking =
            prepareBunTestLaunchModule.verifyBunTestWorkingFolder(...checked)
          if (steps.outputClosedDuringFolderCheck) closeOutput?.()
          return checking
        },
      },
      './utils/launchNodeTest': {
        launchNodeTest: async (started: { program: string }) => {
          startedPrograms.push(started.program)
          return {
            processGroup: 4343,
            inspectorEndpoint: async () => 'ws://127.0.0.1:51182/owned',
            // A step that moves the clock answers each read later than the one before.
            elapsedMs: () => 10 + (steps.clockAdvancesMs ?? 0) * elapsedReads++,
            output: () => 'Ran 1 test across 1 file.',
            async result() {
              // The bootstrap's afterAll wrote its count before the process ended.
              await writeTestsEnteredAtEnd()
              return { exitCode, signal: endedBySignal, output: ' 1 pass\n' }
            },
            async waitForExit() {
              // A process that runs on after the adapter refused the final continuation exits only once the run's release ends it, when a step says so.
              if (finalContinueRefusedWhileRunning) {
                exitWaitBegun.resolve()
                await endedByRelease.promise
              }
              if (exitCode === null && endedBySignal === null) return undefined
              await writeTestsEnteredAtEnd()
              return { exitCode, signal: endedBySignal }
            },
            async close(): Promise<void> {
              calls.push('close')
              // The release ends a test process that still runs with SIGTERM, when a step says so.
              if (finalContinueRefusedWhileRunning) {
                endedBySignal = 'SIGTERM'
                endedByRelease.resolve()
              }
            },
          }
        },
      },
      './utils/bindOwnedNodeTestDebugSession': {
        bindOwnedNodeTestDebugSession: async (
          value: vscode.DebugSession,
          _runId: string,
          workingDirectory: string,
          _processGroup: number,
          signal: AbortSignal,
          assertActive: (sessionId: string) => void,
        ) => {
          boundDirectories.push(workingDirectory)
          // A step that reads the identity binds as the product's binding does: the ownership check reads it over the connection, which a refusal closes.
          if (readsIdentity) {
            const cdp = new Cdp(new TestProcessSocket(), () => undefined)
            try {
              const identity = await verifyNodeTestInspectorOwnership(
                cdp,
                workingDirectory,
                processGroupOfThisProcess(),
                signal,
                () => assertActive(value.id),
              )
              return { session: value, identity, cdp }
            } catch (error) {
              cdp.close()
              throw error
            }
          }
          return {
            session: value,
            identity: {
              pid: 4343,
              processGroup: 4343,
              workspace: workingDirectory,
            },
            cdp: {
              close(): void {},
              request: (_method: string, parameters: { expression: string }) =>
                answerEvaluate(parameters.expression),
            },
          }
        },
      },
      './utils/inspectNodeTestVariables': {
        inspectNodeTestVariables: async (
          _session: unknown,
          _scopes: unknown,
          _inspections: unknown,
          sourceImports: {
            declarations: readonly unknown[]
            names: ReadonlyMap<string, unknown>
          },
        ) => {
          // Counted here: the run's module lives in a context of its own, whose arrays and maps are not this realm's.
          inspectedImports.push({
            declarations: sourceImports.declarations.length,
            names: sourceImports.names.size,
          })
          return { variables: [], facts: [], unavailable: [] }
        },
      },
      './utils/captureReplayDebugSnapshot': {
        captureReplayDebugSnapshot: async (input: Record<string, unknown>) => {
          snapshotInputs.push(input)
          return { version: 1, frames: [], variables: [], limitations: [] }
        },
      },
      './utils/verifyBunTestResult': {
        verifyBunTestResult: async (input: unknown) => {
          // Copied into this realm, so the test compares the values the run passed, not the context they were made in.
          verifiedReports.push(JSON.parse(JSON.stringify(input)))
          // A held read reads the report on disk when it ends: a folder the release removed meanwhile holds no report.
          if (steps.holdsReportRead) {
            reportReadBegun.resolve()
            await reportReadMayEnd.promise
            reportOnDiskWhenReadEnded = await stat(reportDirectory).then(
              () => true,
              () => false,
            )
            if (!reportOnDiskWhenReadEnded)
              throw new Error(
                'Bun wrote no test report, so Codebook cannot confirm that the cited test ran.',
              )
          }
          if (steps.reportProblem) throw steps.reportProblem
          return steps.reportStatus ?? 'passed'
        },
      },
    },
  )
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: { bookId: 'slug', revision: 1, nodeId: 'slugify', anchorIndex: 0 },
    testFile: 'packages/app/test/slug.test.ts',
    testTitles,
    testHash: sha256(TEST_TEXT),
    source,
    inspections: [],
  }
  const plan: BunTestExecutionPlan = {
    runner: 'bun-test',
    workingFolder,
    testPath: './test/slug.test.ts',
    bunfigIdentity: launch.bunfigIdentity,
    bun: { executable: '/Users/learner/.bun/bin/bun', version: '1.4.5' },
    summary: launch.execution,
  }
  const run = new module.OwnedNodeTestRun(
    directory,
    configuration,
    // A Bun plan's run gets no external Node, as the run factory gives it none: only a Vitest run's listing and launch read the Node path.
    '',
    (type, detail) => {
      // Copied into this realm, so a test compares the values the run journaled, not the context they were made in.
      events.push({
        type,
        detail:
          detail === undefined ? undefined : JSON.parse(JSON.stringify(detail)),
      })
    },
    [
      {
        path: STOP.path,
        hash: source.hash,
        text: libraryText,
        lineCount: libraryText.split('\n').length,
      },
    ],
    plan,
  )
  return {
    run,
    calls,
    events,
    stoppedSessionIds,
    attachConfigurations,
    boundDirectories,
    identityReads,
    verifiedReports,
    snapshotInputs,
    inspectedImports,
    startedPrograms,
    directory,
    workingFolder,
    testFile,
    launch,
    learnerContinues,
    learnerContinueRefused,
    learnerContinueAwaitingAnswer,
    debuggerWithdrawsBinding,
    folderReads,
    refusedReleases,
    /** Settles once a held read of Bun's report began ({@link BunRunSteps.holdsReportRead}). */
    reportReadBegun: reportReadBegun.promise,
    /** Lets a held read of Bun's report end. */
    finishReportRead: (): void => reportReadMayEnd.resolve(),
    /** Whether the report folder was still on disk when the held read ended; `undefined` before it ended. */
    reportOnDiskWhenReadEnded: (): boolean | undefined =>
      reportOnDiskWhenReadEnded,
    windowReads,
    /** Settles once the run waits for the test process's exit after the adapter refused its final continuation while the process ran ({@link BunRunSteps.finalContinueRefused} `process-ends-at-stop`). */
    exitWaitBegun: exitWaitBegun.promise,
  }
}

/**
 * Gives the journal entries of one event type, as a test compares them.
 * @param events - The run's journal ({@link bunRunHarness}'s `events`).
 * @param type - The event type.
 * @returns The entries of that type, in order.
 */
function eventsOf(
  events: Array<{ type: string; detail: unknown }>,
  type: string,
): Array<{ type: string; detail: unknown }> {
  return events.filter((event) => event.type === type)
}

/**
 * Gives the run's journal entries the way the service keeps a run's events: its first {@link constants.MAX_EVENTS}, every later one dropped (with no truncation marker once that many are kept).
 * @param events - The run's journal ({@link bunRunHarness}'s `events`).
 * @returns The entries the service keeps, in order.
 */
function eventsTheServiceKeeps(
  events: Array<{ type: string; detail: unknown }>,
): Array<{ type: string; detail: unknown }> {
  return events.slice(0, constants.MAX_EVENTS)
}

/**
 * Reads an error's message across realms: the run's module runs in a context of its own, whose errors are not this realm's `Error`.
 * @param error - What a step rejected with.
 * @returns Its message, or `undefined` for a value that has none.
 */
function messageOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null
    ? Reflect.get(error, 'message')
    : undefined
}

/**
 * Reads the withdrawal a captured stop carries for the history's journal: the run's sentence when it could not attribute its stops to the cited test by that stop.
 * @param stop - A stop the run captured.
 * @returns The sentence, or `undefined` for a stop that carries none.
 */
function journaledWithdrawalOf(stop: object): unknown {
  return Reflect.get(stop, 'unattributed')
}

/**
 * Awaits a run's step and returns what it rejected with, failing the test when it resolves instead.
 * @param step - The step.
 * @returns The rejection.
 */
async function rejectionOf(step: Promise<unknown>): Promise<unknown> {
  const outcome = await step.then(
    () => ({ resolved: true as const }),
    (error: unknown) => ({ resolved: false as const, error }),
  )
  assert.equal(outcome.resolved, false, 'expected the step to fail')
  return outcome.resolved ? undefined : outcome.error
}

/**
 * Awaits a run's step that should reach a declared stop and says how it ended, so a test compares a failure's words with the stop it expected.
 * @param step - The step: a preparation or an advance.
 * @returns `{ stop }` with the stop's index, line and column, or `{ failure }` with the message the step rejected with.
 */
async function stopOrFailureOf(
  step: Promise<OwnedNodeTestRunModule.NodeTestSourceStop>,
): Promise<
  | { stop: { index: number; line: number; column: number } }
  | { failure: unknown }
> {
  return step.then(
    (stop) => ({
      stop: {
        index: stop.index,
        line: stop.frame.line,
        column: stop.frame.column,
      },
    }),
    (error: unknown) => ({ failure: messageOf(error) }),
  )
}

// protects=the attach of a Bun test as E1 proved it: pwa-node by the announced websocket, Codebook's test bootstrap skipped beside Node's internals, both source-map overrides (the working folder for Bun's `/src/…` names, the repository root kept for absolute ones), the attach's cwd at the opened checkout and the worker bound in the working folder; fails_when=the attach lacks the second override (a library outside the working folder then pauses without hit ids), the bootstrap's hold shows in the Call Stack, or the binding checks the worker against the checkout instead of the folder bun test runs in; no_claim=js-debug's reading of the options (the native check shows it)
test('a Bun test attaches with the bootstrap skipped and both source-map overrides, and binds its worker in the working folder', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, { bindsAfterMs: 0 })

  // Act
  await harness.run.prepare()
  await harness.run.stop()

  // Assert
  const [attach] = harness.attachConfigurations
  assert.equal(attach?.type, 'pwa-node')
  assert.equal(attach?.request, 'attach')
  assert.equal(attach?.websocketAddress, 'ws://127.0.0.1:51182/owned')
  assert.equal(attach?.cwd, harness.directory)
  assert.equal(attach?.continueOnAttach, false)
  assert.deepEqual(attach?.skipFiles, [
    '<node_internals>/**',
    join(resolve(__dirname, '..'), 'bunTestBootstrap.js'),
  ])
  assert.deepEqual(attach?.sourceMapPathOverrides, {
    '/*': `${harness.workingFolder}/*`,
    [`${harness.directory}/*`]: `${harness.directory}/./*`,
  })
  assert.deepEqual(harness.boundDirectories, [harness.workingFolder])
})

// protects=the hold handshake of a Bun test: the run waits until the test bootstrap's hold is reached (the test file has loaded), then arms the first stop, waits until the debugger verified it, and only then releases the hold, so the stop is bound before the test runs; fails_when=the stop is armed before the hold (Bun then may never pause: "Breakpoint for given location already exists"), the hold is released while the stop is still pending, or the stop is captured from a pause before the release; no_claim=Bun's own hold (the real-Bun tests release the compiled bootstrap's hold)
test('a Bun test is released from its hold only after its first declared stop verified', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, { bindsAfterMs: 150 })

  // Act
  const stop = await harness.run.prepare()
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    harness.calls.filter((call) => call !== 'hold-asked'),
    [
      'hold-reached',
      'arm',
      'bound',
      'release',
      'stop-debugging',
      'stop-debugging',
      'close',
    ],
  )
  assert.equal(stop.index, 0)
  assert.deepEqual(
    { line: stop.frame.line, column: stop.frame.column },
    { line: 3, column: 3 },
  )
})

// protects=a Bun stop the debugger never verifies once the test file loaded is refused with the test version of the unbound-stop sentence, and the test is never released to run past it; fails_when=the run releases the hold with an unbound stop (the test then runs without the promised pause), waits forever, or words the refusal as a server run's ("once the server listened, so the request was not sent"); no_claim=why js-debug leaves a given line unverified (the help names the module-entry breakpoint and code loaded later)
test('a Bun test whose first stop never verifies is refused with the unbound-stop sentence and is never released', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, { budgetMs: 300 })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.equal(
    messageOf(failure),
    "Declared stop 1 at packages/app/src/slug.ts:3 did not bind on Bun: the debugger verified no breakpoint on that line once the test file had loaded, so the test was not run on. On Bun the first line a module can pause at (in a module that only declares functions, the first statement of its first function) holds the debugger's own module-entry breakpoint, and code that is not loaded yet (a module the test loads later) cannot be armed. Declare the stop on another line of the same function, or in code the test file loads, then start the test again with a new key.",
  )
  assert.equal(harness.calls.includes('release'), false)
  assert.equal(harness.calls.includes('close'), true)
})

// protects=a learner's stop of a Bun test that is still loading (its hold not reached yet, for good) releases the run at once, well before the hold's 45 s budget: the stop completes within 5 s, the test process group is closed and the debug sessions stopped, and nothing is armed or released; fails_when=the stop waits for the hold or its budget (a run whose budget's end closes the process would otherwise still pass), leaves the process running, or arms a stop on a run that ended; no_claim=the service's slot bookkeeping (nodeTestRunLifecycle tests)
test('a learner stop while a Bun test still loads releases the run without arming or releasing anything', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    holdNeverReached: true,
  })
  const preparation = harness.run.prepare()
  await waitUntil(
    () => harness.calls.includes('hold-asked'),
    'the run asking for the hold',
    5_000,
  )

  // Act
  const stopped = await within(
    harness.run.stop().then(() => 'stopped' as const),
    5_000,
  )
  await rejectionOf(preparation)

  // Assert
  assert.equal(stopped, 'stopped')
  assert.equal(harness.calls.includes('arm'), false)
  assert.equal(harness.calls.includes('release'), false)
  assert.equal(harness.calls.includes('close'), true)
  assert.equal(harness.calls.includes('stop-debugging'), true)
})

// protects=a learner's stop at a Bun test's first stop releases its process group, each of its two debug sessions (js-debug's attach root and the worker's) once, and its private report folder; fails_when=the run keeps the paused Bun process, a session (also when it stops the other one twice) or Bun's report after the stop; no_claim=what the history records (the service's tests)
test('a learner stop at a Bun test’s first stop releases its process, its sessions and its report folder', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, { bindsAfterMs: 0 })
  await harness.run.prepare()

  // Act
  await harness.run.stop()

  // Assert
  assert.equal(harness.calls.includes('close'), true)
  assert.deepEqual([...harness.stoppedSessionIds].sort(), [
    'owned-bun-root-session',
    'owned-bun-session',
  ])
  await assert.rejects(stat(harness.launch.report.directory), {
    code: 'ENOENT',
  })
})

// protects=the Bun limit for a stop the test never reaches (module top level, describe callbacks, bunfig.toml preloads): the run ends the way a node-test run ends for an unreached stop, naming the exit and the stop, then why on Bun, with the Bun recovery; Bun's report confirmed that exactly the cited test ran, so the sentence does not send the agent to testTitles; fails_when=the run waits for the stop until its budget, says Vitest or Bun skipped the test, carries the Vitest recovery, or does not say that load-time code is never reached on Bun; no_claim=that a top-level stop binds on Bun (the real-Bun test shows it)
test('a Bun test that exits after its release without reaching its stop ends naming the exit and why on Bun', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    exitsAfterRelease: 0,
  })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUNTIME_FAILED')
  assert.equal(
    failure.message,
    'Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. On Bun, Codebook arms a declared stop once the test file has loaded, so a line that runs only while a file loads (module top level, describe callbacks, bunfig.toml preloads) is never reached: declare a line the test itself runs. See codebook://help/node-test.',
  )
  assert.equal(failure.recoveryOverride, NODE_TEST_BUN_FAILED_RECOVERY)
})

// protects=AC 3's zero-match sentence before the first stop: a Bun test whose title pattern matched no test exits before its stop, and the run names Bun's report's own sentence, never the generic reach advice; fails_when=the run blames the stop's line for a pattern that matched nothing, or loses the report's sentence; no_claim=how the report is read (verifyBunTestResult's own tests)
test('a Bun test that ran no test ends before its first stop with the sentence of Bun’s report', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    exitsAfterRelease: 1,
    reportProblem: new Error(
      'The title pattern matched no test in packages/app/test/slug.test.ts.',
    ),
  })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(
    failure.message,
    'Owned Node test exited with code 1 before declared stop 1. The title pattern matched no test in packages/app/test/slug.test.ts. Its output is in the Codebook test output; see codebook://help/node-test.',
  )
})

// protects=F3's source of truth: a Bun run whose report, read at the test's end, refuses the cited test (two tests matched its pattern) keeps the report's sentence as its refusal, which the service seals as stops attributed to no test; fails_when=the run keeps no refusal (its stops then stay citable as the cited test's observations) or keeps another sentence than the report's; no_claim=what the history records (nodeTestBunReportRefusal tests)
test('a Bun run whose report refuses the cited test at its end keeps the report’s sentence as its refusal', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    exitCodeAtEnd: 1,
    reportProblem: new Error(
      'The title pattern matched 2 tests in packages/app/test/slug.test.ts: ["slug","joins lowercase words"], ["slug joins","lowercase words"]; Codebook requires exactly the cited test.',
    ),
  })
  await harness.run.prepare()

  // Act
  const result = await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.equal(
    harness.run.reportRefusal,
    'The title pattern matched 2 tests in packages/app/test/slug.test.ts: ["slug","joins lowercase words"], ["slug joins","lowercase words"]; Codebook requires exactly the cited test.',
  )
  assert.equal(result.reportFailure, harness.run.reportRefusal)
})

// protects=F3: a Bun run whose report confirms the cited test keeps no refusal, also when that test failed, so its stops stay the cited test's observations; fails_when=a failing cited test, which the report names, marks the run's stops as attributed to no test; no_claim=the failing verdict itself (the exit-code tests above)
test('a Bun run whose report confirms the cited test failed keeps no refusal', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    exitCodeAtEnd: 1,
    reportStatus: 'failed',
  })
  await harness.run.prepare()

  // Act
  await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.equal(harness.run.reportRefusal, undefined)
})

// protects=F3 after an early exit: a Bun run that ends before a declared stop and whose report shows that the cited test did not run alone keeps the report's sentence as its refusal, so the stops it reached before are sealed as attributed to no test; fails_when=only the final continuation records a refusal, so the stops of a run that ended early under a refusing report stay citable; no_claim=the early-exit sentence itself (the zero-match test above)
test('a Bun run that exits before its first stop under a refusing report keeps the report’s sentence as its refusal', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    exitsAfterRelease: 1,
    reportProblem: new Error(
      'Bun ran a different test instead of the cited test: ["slug joins","lowercase words"].',
    ),
  })

  // Act
  await rejectionOf(harness.run.prepare())

  // Assert
  assert.equal(
    harness.run.reportRefusal,
    'Bun ran a different test instead of the cited test: ["slug joins","lowercase words"].',
  )
})

// Value: protects=F3's rule that a stopped run keeps its stops citable, for a Stop (codebook_stop, the status item's Stop or the run's deadline) that lands while a Bun test that ended before its next declared stop has its report read: the release removes the private report only once that read ended, and a refusal the read then gives is not kept, so the seal attributes no stop of the stopped run to no test; fails_when=the release removes the report folder under the read, which then reads no report, and the run keeps that refusal, so markUnattributedStops takes the stopped run's captured stop away from citation; why_new=Cycle 0156 /gstack-ship pass 1 (native adversarial review, Low): no early-exit test stopped the run during the report's read; seam=none; no_claim=what the seal writes for a kept refusal (nodeTestBunReportRefusal tests), a Stop before the early exit was noticed (the run then reads no report)
test('a stop while a Bun test that ended before its next stop has its report read leaves the run’s stops citable', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    declaresSecondStop: true,
    exitsBeforeSecondStop: 0,
    holdsReportRead: true,
    reportProblem: new Error(
      'The title pattern matched 2 tests in packages/app/test/slug.test.ts: ["slug","joins lowercase words"], ["slug joins","lowercase words"]; Codebook requires exactly the cited test.',
    ),
  })
  await harness.run.prepare()
  const advancing = rejectionOf(harness.run.advance())
  await harness.reportReadBegun

  // Act
  const stopping = harness.run.stop()
  await waitUntil(
    () => harness.calls.includes('close'),
    'the release reaching the test process',
    5_000,
  )
  // The release goes on as far as it can while the read is held.
  await delay(LOOKS_AT_A_HELD_PAUSE_MS)
  harness.finishReportRead()
  await advancing
  await stopping

  // Assert
  assert.deepEqual(
    {
      reportOnDiskWhenReadEnded: harness.reportOnDiskWhenReadEnded(),
      reportRefusal: harness.run.reportRefusal,
    },
    { reportOnDiskWhenReadEnded: true, reportRefusal: undefined },
  )
  await assert.rejects(stat(harness.launch.report.directory), {
    code: 'ENOENT',
  })
})

// Value: protects=a Bun pause that names no hit ids (js-debug drops them for a Bun module's first pause) on the line the debugger verified, which named no column, is the declared stop at the column it paused at, judged by its place as the Bun server route judges it, also while the editor lists the run's own breakpoint on that line (as it does once OwnedRepositoryBreakpoint adds it), and its capture saves no scope copy and reads no Vitest import binding; fails_when=the id-less pause at another column than declared fails the run as a moved stop ("stopped at 3:3 instead of declared 3:1"), the run's own breakpoint counts among the learner's, so the declared stop's pause is reported as the learner's and the run waits for good for a continuation nobody makes, the capture copies Bun's Closure scopes (which mix the function's own variables with the enclosing ones), or Vitest's module-binding names are looked for on Bun; why_new=Cycle 0156 /gstack-ship Step 7 coverage audit: the harness never listed the run's own breakpoint, so no test reached learnerBreakpointsNow's exclusion of it; seam=none; no_claim=what the snapshot holds (captureReplayDebugSnapshotBun tests), and whether js-debug verifies a given Bun breakpoint without a column
test('an id-less Bun pause on the verified line is the declared stop although the editor lists the run’s own breakpoint there, captured without scope copies or import bindings', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    bindsAtLineOnly: true,
    declaredColumn: 1,
    pauseWithoutIds: true,
    editorListsOwnedBreakpoint: true,
  })

  // Act
  // Bounded: a pause taken for the learner's is left to the learner, so a run that takes its own stop for one would wait for good.
  const stop = await within(harness.run.prepare(), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    harness.events.filter((event) => event.type === 'node-test.learner-paused'),
    [],
  )
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.equal(harness.snapshotInputs[0]?.savesNoScopeValues, true)
  assert.deepEqual(harness.inspectedImports, [{ declarations: 0, names: 0 }])
})

// Value: protects=AC 3's result of a Bun test: the final continuation reads Bun's JUnit report with the contract's input (the report file, the real working folder and test file, the cited file, the title path, the run's output, and the plan's fact that the working folder holds a bunfig.toml) and answers the process's exit; fails_when=the run reads Vitest's report on Bun, names the folder or the file from another root, passes no output for Bun's own zero-match line, or does not pass the plan's bunfig fact, so a run beside a bunfig.toml that names its own JUnit path ends with the bare no-report sentence; why_new=AC 3 (the run's report check on Bun); why_changed=crf#48 (Cycle 0156 /gstack-ship final-range CodeRabbit CLI pass): the check now also takes the plan's bunfig fact, so the run is planned beside a bunfig.toml, whose fact a run that passes none or a fixed false would get wrong; seam=none; no_claim=the report's rules (verifyBunTestResult's own tests)
test('the final continuation of a Bun test reads Bun’s report with the run’s folder, test file and titles', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    bunfigWhenPlanned: '[test.reporter]\njunit = "learner-report.xml"\n',
  })
  await harness.run.prepare()

  // Act
  const result = await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.deepEqual(harness.verifiedReports, [
    {
      reportFile: harness.launch.report.file,
      workingFolder: harness.workingFolder,
      testFile: harness.launch.testFile,
      citedFile: 'packages/app/test/slug.test.ts',
      testTitles: ['slug', 'joins lowercase words'],
      output: ' 1 pass\n',
      workingFolderHasBunfig: true,
    },
  ])
  assert.deepEqual(
    { exitCode: result.exitCode, signal: result.signal },
    { exitCode: 0, signal: null },
  )
})

// Value: protects=a Bun test that ends right after its last stop is recorded with its result also when Bun exits before its debugger answers the resume: the adapter refuses the final Continue ("Unable to resume", 6 of 90 runs of a short test on Bun 1.4.5, OCR delegate 2), the process ended with code 0, and Bun's report shows the test passed; the run's events keep the refusal it took for an accepted Continue as node-test.final-continue-refused with the adapter's words; fails_when=the refused Continue fails the run although the test passed, so the learner reads an error and the replay seals partial, or the run swallows the refusal without a record; why_changed=F2-K (Cycle 0157 /gstack-ship pass 1, native adversarial Low): the accepted refusal left no event; seam=none; no_claim=how often a real Bun loses that answer.
test('a Bun test whose final Continue the adapter refuses because the process already ended is recorded with its result, and its events show the refusal', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    finalContinueRefused: 'process-ended',
  })
  await within(harness.run.prepare(), 5_000)

  // Act
  const result = await within(harness.run.complete(), 5_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof result === 'object', 'the run recorded a result')
  assert.deepEqual(
    { exitCode: result.exitCode, signal: result.signal },
    { exitCode: 0, signal: null },
  )
  assert.equal(harness.verifiedReports.length, 1)
  assert.equal(eventsOf(harness.events, 'node-test.result').length, 1)
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.final-continue-refused'),
    [
      {
        type: 'node-test.final-continue-refused',
        detail: { reason: 'Unable to resume', elapsedMs: 10 },
      },
    ],
  )
})

// Value: protects=a final Continue that the adapter refuses while the test process still runs fails the run with the adapter's words, since the test is still paused at its stop, and is not journaled as a refusal the run took for an accepted Continue; fails_when=every refused Continue is taken for an accepted one, so the run waits for the end of a test nobody resumed, until its deadline, or the events show node-test.final-continue-refused for a refusal that failed the run; why_changed=F2-K (Cycle 0157 /gstack-ship pass 1) added that event; seam=none; no_claim=why an adapter refuses a Continue of a running process.
test('a final Continue the adapter refuses while the test process still runs fails the run with the adapter’s words', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    finalContinueRefused: 'process-runs',
  })
  await within(harness.run.prepare(), 5_000)

  // Act
  const refusal = await rejectionOf(within(harness.run.complete(), 5_000))
  await harness.run.stop()

  // Assert
  assert.equal(messageOf(refusal), 'Unable to resume')
  assert.deepEqual(harness.verifiedReports, [])
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.final-continue-refused'),
    [],
  )
})

// Value: protects=B4 (Cycle 0157 /gstack-ship pass 2, Codex structured review, P2): a Stop while the run waits for a Bun test's exit after the adapter refused its final Continue journals no node-test.final-continue-refused, since the Stop's release ended the process itself, and the final continuation fails with the adapter's words, without a result; fails_when=the run takes the exit the Stop caused for the test's own end, journals the refusal as one it took for an accepted Continue, and reads a result, or the continuation settles before the run begins that exit wait (a refusal rethrown at once), or the wait never begins, so the Stop comes after the continuation and interrupts no wait; why_new=every harness refusal came with a process that had already ended, or that ran on with no Stop; why_changed=/gstack-ship pass 3, final-range CodeRabbit CLI (item 10): the case ignored the bounded wait's 'still waiting', so a continuation that rethrew the refusal at once passed alike; seam=none; no_claim=how soon a real process ends after the Stop's SIGTERM
test('a Stop while the run waits for a Bun test’s exit after the adapter refused its final Continue journals no accepted refusal, and the continuation fails with the adapter’s words', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    finalContinueRefused: 'process-ends-at-stop',
  })
  await harness.run.prepare()
  const completion = harness.run.complete()
  // Observed at once, so a continuation that fails before the Stop fails at its assertions below, not as an unhandled rejection.
  completion.catch(() => undefined)
  // Whichever comes first: the run's wait for the exit, which the Stop must interrupt, or the continuation's end without it.
  const beforeTheStop = await within(
    Promise.race([
      harness.exitWaitBegun.then(() => 'the exit wait began'),
      completion.then(
        () => 'the continuation completed',
        () => 'the continuation failed',
      ),
    ]),
    5_000,
  )

  // Act
  await harness.run.stop()
  const refusal = await within(
    completion.then(
      () => undefined,
      (error: unknown) => error,
    ),
    5_000,
  )

  // Assert
  assert.equal(beforeTheStop, 'the exit wait began')
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.final-continue-refused'),
    [],
  )
  assert.equal(messageOf(refusal), 'Unable to resume')
  assert.deepEqual(eventsOf(harness.events, 'node-test.result'), [])
})

// Value: protects=a Bun test whose JUnit report shows the cited test failed while Bun exited 0 keeps both facts in its result, the actual exit code 0 and the report's failed verdict, so its history, its replay and nodeTest.testResult read failed with exit code 0 and nothing claims a pass, and the report's confirmation of the cited test leaves the stops citable; fails_when=the run throws the result away (the history then holds no result entry and testResult reads none although the report named the cited test and its failure), or keeps exit code 0 alone, which reads passed; why_new=Cycle 0156 /gstack-ship pass 1 (Codex structured P2): the earlier test pinned the run's refusal, which dropped the confirmed result; seam=none; no_claim=why Bun exited 0 (a test can reset process.exitCode), what the history store writes (nodeTestBunReportRefusal tests)
test('an exit 0 whose Bun report shows the cited test failed is recorded as failed with exit code 0', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    reportStatus: 'failed',
  })
  await harness.run.prepare()

  // Act
  const result = await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    {
      exitCode: result.exitCode,
      signal: result.signal,
      reportFailure: result.reportFailure,
    },
    { exitCode: 0, signal: null, reportFailure: undefined },
  )
  assert.equal(nodeTestResultKind(result), 'failed')
  assert.equal(describeNodeTestResult(result), 'Test failed · exit code 0')
  assert.equal(harness.run.reportRefusal, undefined)
})

// Value: protects=the run's own node-test.result event of a Bun test whose JUnit report shows the cited test failed while Bun exited 0 holds the report's verdict beside that exit, so a consumer of the run's events tells Test failed · exit code 0 from a pass; fails_when=the event holds exit code 0 and signal null alone, which reads as a pass; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice): complete() answered the verdict but journaled its result event without it, and the earlier test read only complete()'s answer; seam=none; no_claim=what the service publishes of the event (nodeTestBunReportRefusal tests) and what the saved history's events list answers (nodeTestHistoryLeanEvents tests)
test('an exit 0 whose Bun report shows the cited test failed journals its result event with reportStatus failed beside exit code 0', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    reportStatus: 'failed',
  })
  await harness.run.prepare()

  // Act
  await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.result'), [
    {
      type: 'node-test.result',
      detail: {
        exitCode: 0,
        signal: null,
        elapsedMs: 10,
        output: ' 1 pass\n',
        reportStatus: 'failed',
      },
    },
  ])
})

// protects=a Bun test whose report reads passed while Bun exits non-zero (a timer error fired in a beforeAll, or another describe block that threw while Bun loaded the file: Bun prints "1 error" and exits 1) is recorded as the failed run it is, with its exit code, exactly as a Vitest run with a passing report and a non-zero exit is: the result keeps the exit, which decides testResult and the learner's verdict; fails_when=the run takes the report's pass for the result (a clean pass with a failing exit), throws the result away, or names no exit code; no_claim=Bun's own exit for a hook's timer error (verifyBunTestResult's tests pin the report it writes)
test('a Bun test whose report reads passed while Bun exits 1 is recorded as failed with exit code 1', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    reportStatus: 'passed',
    exitCodeAtEnd: 1,
  })
  await harness.run.prepare()

  // Act
  const result = await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    {
      exitCode: result.exitCode,
      signal: result.signal,
      reportFailure: result.reportFailure,
    },
    { exitCode: 1, signal: null, reportFailure: undefined },
  )
  assert.equal(nodeTestResultKind(result), 'failed')
  assert.equal(describeNodeTestResult(result), 'Test failed · exit code 1')
})

// protects=a Bun test's next declared stop whose breakpoint the adapter's news moves to another line while the run reads a refreshed pause's frame again, after the stop verified, is left out before Codebook resumes the test, naming both places; fails_when=the run sends continue on the verification it read before that wait, so the move is refused only after the test ran on past the previous stop; no_claim=when js-debug sends such news (a reloaded script, for example)
test('a Bun test’s next stop that the debugger moves while a refreshed pause is read again is left out before the test is resumed', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    declaresSecondStop: true,
    newsWhileRefreshedPauseIsRead: 'moved',
  })
  await harness.run.prepare()

  // Act
  const next = await harness.run.advance()

  // Assert
  assert.equal(next, undefined)
  assert.deepEqual(structuredClone(harness.run.stopsNotReached), [
    {
      declaredIndex: 1,
      stop: 'packages/app/src/slug.ts:4',
      reason:
        'The debugger could not place this stop, so the run went on without it. Declared breakpoint 4:3 is bound at 6:3; this stop is captured only in its own statement, so declare 6:3 or another statement.',
    },
  ])
  assert.equal(harness.calls.includes('continue'), false)
})

// protects=a Bun test's next declared stop whose verified breakpoint the adapter's news withdraws while the run reads a refreshed pause's frame again is left out with the unbound-stop sentence of a later stop before Codebook resumes the test; fails_when=the run resumes the test on a stop the debugger no longer verifies (on Bun it never binds again, so the test runs past it without the promised pause); no_claim=why js-debug withdraws a binding
test('a Bun test’s next stop whose binding the debugger withdraws while a refreshed pause is read again is left out as unbound, without a resume', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    declaresSecondStop: true,
    newsWhileRefreshedPauseIsRead: 'withdrawn',
  })
  await harness.run.prepare()

  // Act
  const next = await harness.run.advance()

  // Assert
  assert.equal(next, undefined)
  assert.deepEqual(structuredClone(harness.run.stopsNotReached), [
    {
      declaredIndex: 1,
      stop: 'packages/app/src/slug.ts:4',
      reason:
        "The debugger could not place this stop, so the run went on without it. Declared stop 2 at packages/app/src/slug.ts:4 did not bind on Bun: the debugger verified no breakpoint on that line while the test was paused at an earlier declared stop. On Bun the first line a module can pause at (in a module that only declares functions, the first statement of its first function) holds the debugger's own module-entry breakpoint, and code that is not loaded yet (a module the test loads later) cannot be armed. Declare the stop on another line of the same function, or in code the test file loads.",
    },
  ])
  assert.equal(harness.calls.includes('continue'), false)
})

// protects=a Bun test's second declared stop that the debugger never verifies while the test is paused at the first is left out with the test sentence that names that moment (an earlier stop's pause, when later stops are armed), and the test still stands there; fails_when=the sentence says the stop was armed once the test file had loaded, which is only the first stop's moment, or the run resumes the test past the first stop; no_claim=why js-debug leaves a line unverified (the help names the module-entry breakpoint and code loaded later)
test('a Bun test’s second stop that never verifies during the first stop’s pause is left out, naming that moment', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    declaresSecondStop: true,
    secondStopNeverBinds: true,
    budgetMs: 300,
  })
  await harness.run.prepare()

  // Act
  const next = await harness.run.advance()

  // Assert
  assert.equal(next, undefined)
  assert.deepEqual(structuredClone(harness.run.stopsNotReached), [
    {
      declaredIndex: 1,
      stop: 'packages/app/src/slug.ts:4',
      reason:
        "The debugger could not place this stop, so the run went on without it. Declared stop 2 at packages/app/src/slug.ts:4 did not bind on Bun: the debugger verified no breakpoint on that line while the test was paused at an earlier declared stop. On Bun the first line a module can pause at (in a module that only declares functions, the first statement of its first function) holds the debugger's own module-entry breakpoint, and code that is not loaded yet (a module the test loads later) cannot be armed. Declare the stop on another line of the same function, or in code the test file loads.",
    },
  ])
  assert.equal(harness.calls.includes('continue'), false)
})

// protects=a learner's own breakpoint that holds a Bun test while its file loads, longer than the run's budget for the hold and while the run's read of the hold waits for its answer, does not count against that budget or that answer's bound: once the learner continues, the run reaches the hold and pauses at the first declared stop; fails_when=the wait counts the paused interval as running time (it sampled the pause state at each look, so a pause that began and ended while a read was pending was added whole) and fails with "Timed out waiting for the Bun test hold", or a read the pause holds back fails at its answer's bound; no_claim=whether a real paused Bun answers Runtime.evaluate at once or only after the resume (the run serves both)
test('a learner’s pause while a Bun test loads, longer than the hold’s budget and holding back the run’s read, still lets the test reach its first stop', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    budgetMs: 500,
    answerBoundMs: 500,
    learnerPausesWhileLoading: { holdsBackRead: true, continuesAfterMs: 1_200 },
  })

  // Act
  const stop = await harness.run.prepare()
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(
    harness.calls.filter((call) => call !== 'hold-asked'),
    [
      'hold-reached',
      'arm',
      'bound',
      'release',
      'stop-debugging',
      'stop-debugging',
      'close',
    ],
  )
})

// protects=the answer bound of a read of a Bun test's hold still holds while the test runs: a read the running test never answers ends the run at that bound, before anything is armed, though a pause no longer counts against it; fails_when=the pause-aware read waits for an answer without a bound, so a test process that stops answering holds the run for its whole budget or for good; no_claim=the bound's production length (ACTIVE_TIMEOUT_MS, 20 s); a guard of the bound the pause-aware read keeps, not a red test of an earlier defect
test('a read of a Bun test’s hold that the running test never answers ends the run at the answer’s bound', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    holdReadsUnanswered: true,
    answerBoundMs: 300,
  })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.equal(messageOf(failure), 'Timed out waiting for the Bun test hold')
  assert.equal(harness.calls.includes('arm'), false)
})

// Value: protects=the hold's own budget: a Bun test that keeps running without ever reaching the test bootstrap's hold (its file never finishes loading) ends the run once it has run for that budget, before any stop is armed or the hold is released; fails_when=the hold's wait counts no running time (its budget check is dropped, or compares a clock reading that stands still), so a test stuck while its file loads holds the run until its overall deadline or a learner's stop; why_new=Cycle 0156 /gstack-ship Step 7 coverage audit: the hold tests show that a learner's pause does not count against the budget and that an unanswered read ends at its own bound, but none lets a running test reach the budget itself; seam=none; no_claim=the budget's production length and what makes a real Bun test file's load hang
test('a Bun test whose file never finishes loading ends the run at the hold’s budget, before any stop is armed', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    holdNeverReached: true,
    // The budget bounds the attach too, so it leaves the attach room on a loaded machine.
    budgetMs: 1_000,
  })

  // Act
  const failure = await within(rejectionOf(harness.run.prepare()), 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(
    messageOf(failure),
    'The test file did not finish loading within 1 seconds, its pauses left out.',
  )
  assert.equal(harness.calls.includes('arm'), false)
  assert.equal(harness.calls.includes('release'), false)
})

// protects=a learner's own breakpoint that holds a Bun test while its file loads is reported once as node-test.learner-paused with its repository path, line, column and reason, as a pause before a declared stop is, so the agent can ask the learner to continue it; Codebook never resumes it, and once the learner continues the run reaches its first stop; fails_when=the hold's wait records nothing (the agent cannot tell the learner to continue in the native debugger), records the pause again at each look, or resumes it itself; no_claim=what the agent says to the learner (the node-test help's sentence)
test('a learner’s pause while a Bun test loads is reported once as a learner pause and is left for the learner to continue', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    learnerPausesWhileLoading: {},
  })
  const preparation = harness.run.prepare()
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )
  // The run looks at the pause several more times while it still holds the test.
  await delay(LOOKS_AT_A_HELD_PAUSE_MS)

  // Act
  harness.learnerContinues()
  const stop = await preparation
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    harness.events.filter((event) => event.type === 'node-test.learner-paused'),
    [
      {
        type: 'node-test.learner-paused',
        detail: {
          index: 0,
          path: 'packages/app/src/lower.ts',
          line: 2,
          column: 3,
          reason: 'breakpoint',
        },
      },
    ],
  )
  assert.equal(harness.calls.includes('continue'), false)
  assert.equal(stop.index, 0)
})

// Value: protects=a learner who continues their own breakpoint while a Bun test loads, at the moment the run reads that pause's stack (the adapter then answers the read with an error), does not end the run: the continued pause names no place, so no learner pause is reported, Codebook resumes nothing, and the test goes on to the hold and its first declared stop; fails_when=the failed read of the paused stack escapes the hold's wait, so the run ends with the adapter's error although the learner only pressed Continue; why_new=Cycle 0156 /gstack-ship Step 7 coverage audit: the load-pause tests always answer the stack read, so reportLoadPause's handling of a read that fails was never reached; seam=none; no_claim=the error text js-debug answers for a thread that resumed (the fake answers "Unable to find thread for evaluation")
test('a learner’s pause while a Bun test loads that the learner continues while its stack is read still lets the test reach its first stop', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    learnerPausesWhileLoading: { continuesWhileStackIsRead: true },
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the test reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(
    harness.events.filter((event) => event.type === 'node-test.learner-paused'),
    [],
  )
  assert.equal(harness.calls.includes('continue'), false)
})

// Value: protects=p3/adversarial-native#3 while the file loads: a learner's pause while a Bun test loads whose first stack read fails while the pause still holds the test is read again at the next look and reported then, once, as node-test.learner-paused with its place, and once the learner continued, the test reaches its first stop; fails_when=the pause is marked reported before its stack is read, so the failed read leaves it unreported for good and the agent is never told to ask the learner to continue it; why_new=every harness read of a load pause's stack was answered, or failed only once the learner had continued the pause; seam=none; no_claim=which errors js-debug answers for a stack read of a paused thread, and a read that fails at every look (the pause then stays unreported while it holds the test)
test('a learner’s pause while a Bun test loads whose stack read fails once is reported as the learner’s once its stack is read', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    learnerPausesWhileLoading: {
      continuesAfterMs: CONTINUES_A_LOAD_PAUSE_AFTER_MS,
    },
    firstStackReadFails: true,
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/lower.ts',
        line: 2,
        column: 3,
        reason: 'breakpoint',
      },
    },
  ])
  assert.ok(typeof stop === 'object', 'the test reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=a learner's Continue that the adapter refuses while a Bun test loads leaves the test paused at the learner's breakpoint: the hold's budget counts none of the time it stays held there, the run asks the paused test nothing and resumes nothing, and once a later Continue of the learner is accepted the test reaches the hold and pauses at its first declared stop; fails_when=the editor's resume request alone ends the pause, so after the refused Continue the run takes the still-paused test for a running one, reads the hold again and again and ends the valid run with "Timed out waiting for the Bun test hold"; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice): the harness's adapter never answered the learner's Continue, so no test let it refuse one; seam=none; no_claim=when js-debug refuses a Continue (it answers "Unable to resume" when the inspector does not resume), and a refused Continue at a declared stop (the run's continuation checks read the request itself there)
test('a learner’s Continue that the adapter refuses while a Bun test loads leaves the test paused, so the hold’s budget waits for the learner’s next Continue', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    // The budget bounds the attach too, so it leaves the attach room on a loaded machine.
    budgetMs: 1_000,
    learnerPausesWhileLoading: {},
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  harness.learnerContinueRefused()
  await delay(HOLDS_A_REFUSED_PAUSE_MS)
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the test reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(harness.calls, [
    'hold-asked',
    'hold-reached',
    'arm',
    'bound',
    'release',
    'stop-debugging',
    'stop-debugging',
    'close',
  ])
  assert.equal(
    harness.events.filter((event) => event.type === 'node-test.learner-paused')
      .length,
    1,
  )
})

// protects=a Bun test whose file fails at once (a missing package under --no-install, a syntax error), so its process exits while the debugger attaches, ends the run at once with the early-exit explanation from Bun's report and the Bun recovery, well before the attach budget; fails_when=the binding wait polls the ended sessions until its 45 s budget and only then explains the exit; no_claim=how fast js-debug ends the sessions of an exited process
test('a Bun test that exits while the debugger attaches ends the run at once, naming the exit and Bun’s report', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    exitsDuringAttach: 1,
    reportProblem: new Error(
      'Bun wrote no test report, so Codebook cannot confirm that the cited test ran.',
    ),
  })

  // Act
  const outcome = await within(
    harness.run.prepare().then(
      () => 'prepared' as const,
      (error: unknown) => error,
    ),
    5_000,
  )
  await harness.run.stop()

  // Assert
  assert.ok(outcome instanceof StudyError)
  assert.equal(
    outcome.message,
    'Owned Node test exited with code 1 before declared stop 1. Bun wrote no test report, so Codebook cannot confirm that the cited test ran. Its output is in the Codebook test output; see codebook://help/node-test.',
  )
  assert.equal(outcome.recoveryOverride, NODE_TEST_BUN_FAILED_RECOVERY)
})

// Value: protects=a Bun test whose process moved to another folder of the repository while its file loaded (a top-level process.chdir() in the test file, a module it imports or a bunfig.toml preload) ends at the binding's first read of its identity, well within the attach's 45 s budget, with the sentence that names the cause and the folder, and with nothing armed or released; fails_when=the binding swallows the ownership check's folder refusal and asks again until the budget passed, so the run ends 45 s later with "Timed out waiting for owned native Node test debugger", which names neither the cause nor the fix; why_new=p1 red team: the harness's binding was a stand-in that never read the test process's folder, so no case gave the binding a folder answer; seam=none; no_claim=how often js-debug binds before Bun runs a top-level process.chdir() (a race only a native run shows)
test('a Bun test whose process moved to another folder while its file loaded ends at the first identity read, naming that folder', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    answersWorkingFolder: 'packages/app/test/fixtures',
  })

  // Act
  const outcome = await within(
    harness.run.prepare().then(
      () => 'prepared' as const,
      (error: unknown) => error,
    ),
    5_000,
  )
  await harness.run.stop()

  // Assert
  assert.equal(
    messageOf(outcome),
    "The Bun test's process changed its working folder while the test file loaded (process.chdir() in the test file, in a module it imports or in a bunfig.toml preload): it runs in packages/app/test/fixtures instead of its working folder packages/app, so Codebook cannot confirm that the debugger belongs to this run and did not run the test. Cite a test that keeps its working folder while its file loads, and start it with a new key.",
  )
  assert.deepEqual(harness.identityReads, [
    join(harness.directory, 'packages', 'app', 'test', 'fixtures'),
  ])
  assert.equal(harness.calls.includes('arm'), false)
  assert.equal(harness.calls.includes('release'), false)
  assert.equal(harness.calls.includes('close'), true)
})

// Value: protects=the refusal of a Bun test whose process moved out of the repository while its file loaded names that folder only as outside the repository, since its path can name the learner's home, and still ends the run at the first read of its identity; fails_when=the sentence names the folder's absolute path or a path that climbs out of the repository (..), or the run asks again until the attach's budget passed; why_new=p1 red team: no case gave the binding a folder answer at all; seam=none; no_claim=which folder a real test moves to
test('a Bun test whose process moved out of the repository while its file loaded is refused without naming that folder', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    answersWorkingFolder: '..',
  })

  // Act
  const outcome = await within(
    harness.run.prepare().then(
      () => 'prepared' as const,
      (error: unknown) => error,
    ),
    5_000,
  )
  await harness.run.stop()

  // Assert
  assert.equal(
    messageOf(outcome),
    "The Bun test's process changed its working folder while the test file loaded (process.chdir() in the test file, in a module it imports or in a bunfig.toml preload): it runs in a folder outside the repository instead of its working folder packages/app, so Codebook cannot confirm that the debugger belongs to this run and did not run the test. Cite a test that keeps its working folder while its file loads, and start it with a new key.",
  )
  assert.equal(harness.identityReads.length, 1)
  assert.equal(harness.calls.includes('release'), false)
})

// Value: protects=a read of a Bun test's identity that fails (js-debug's connection answers before the test's execution context exists) is asked again, and the next read, which finds the test in its working folder, binds it, so the test still reaches its first stop; fails_when=the binding ends the run at any failed read of the identity instead of only at a definite answer of another folder, so a Bun test whose connection is not ready at the first read never reaches a stop; why_new=a guard of the retry the folder refusal keeps for every other failure (p1 red team), not a red test of an earlier defect; seam=none; no_claim=which failures a real Bun process's connection gives before it is ready
test('a failed identity read of a Bun test is asked again, and the test still reaches its first stop', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstIdentityReadFails: true,
  })

  // Act
  const stop = await harness.run.prepare()
  await harness.run.stop()

  // Assert
  assert.deepEqual(harness.identityReads, ['failed', harness.workingFolder])
  assert.equal(stop.index, 0)
  assert.deepEqual(
    { line: stop.frame.line, column: stop.frame.column },
    { line: 3, column: 3 },
  )
})

// protects=on a Bun test whose stop the debugger verified by its line alone (no column), an id-less pause of the learner's own breakpoint on that line at another column is not taken for the declared stop: it is reported as the learner's pause and left to the learner, and the owned breakpoint's own pause at the declared place is captured once the learner continues, as the Bun server route judges an id-less pause; fails_when=any column of the verified line counts as the owned breakpoint's place, so the learner's pause at 3:7 is captured as the declared stop with another statement's values; no_claim=whether js-debug names hit ids for a given Bun pause (Cycle 0152 N0 shows it can drop them)
test('an id-less pause of the learner’s breakpoint on a Bun stop’s line, verified without a column, stays the learner’s and is not captured', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    bindsAtLineOnly: true,
    pauseWithoutIds: true,
    learnerPausesFirstOnStopLineAtColumn: 7,
  })
  const preparation = harness.run.prepare()
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await preparation
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    harness.events.filter((event) => event.type === 'node-test.learner-paused'),
    [
      {
        type: 'node-test.learner-paused',
        detail: {
          index: 0,
          path: 'packages/app/src/slug.ts',
          line: 3,
          column: 7,
          reason: 'breakpoint',
        },
      },
    ],
  )
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=in a workspace the learner opened through a symbolic link, the learner's breakpoint on a Bun stop's line, which the editor names by the link's path, still keeps an id-less pause at another column of that line the learner's: it is reported as node-test.learner-paused, left to the learner and not captured, and the owned breakpoint's pause at 3:3 is captured once the learner continues; fails_when=the learner's breakpoint is told from the stop's file by its spelling, so the link's path never matches the real path the run resolved, and the learner's pause at 3:7 is captured as the declared stop (Codebook later resumes the learner's pause); why_new=Cycle 0156 /gstack-ship pass 1 (native adversarial, red team): the harness named every breakpoint by the real path the run resolves; seam=none; no_claim=Windows, where a folder link needs a privilege, and the Bun server route's own comparison (vscodeNodeServerDebugger)
test(
  'a learner’s breakpoint that the editor names through a symlinked workspace keeps an id-less pause on a Bun stop’s line the learner’s',
  // A folder symlink needs a privilege Windows grants only to administrators or in developer mode.
  { skip: process.platform === 'win32' },
  async (t) => {
    // Arrange
    const harness = await bunRunHarness(t, {
      bindsAfterMs: 0,
      bindsAtLineOnly: true,
      pauseWithoutIds: true,
      learnerPausesFirstOnStopLineAtColumn: 7,
      learnerBreakpointSpelling: 'through-link',
    })
    const preparation = harness.run.prepare()
    await waitUntil(
      () =>
        harness.events.some(
          (event) => event.type === 'node-test.learner-paused',
        ),
      'the learner pause the run reports',
      5_000,
    )

    // Act
    harness.learnerContinues()
    // Bounded: a run that takes the owned breakpoint's pause for the learner's waits for good.
    const stop = await within(preparation, 5_000)
    await harness.run.stop()

    // Assert
    assert.deepEqual(
      harness.events.filter(
        (event) => event.type === 'node-test.learner-paused',
      ),
      [
        {
          type: 'node-test.learner-paused',
          detail: {
            index: 0,
            path: 'packages/app/src/slug.ts',
            line: 3,
            column: 7,
            reason: 'breakpoint',
          },
        },
      ],
    )
    assert.ok(typeof stop === 'object', 'the run captured its first stop')
    assert.deepEqual(
      { index: stop.index, line: stop.frame.line, column: stop.frame.column },
      { index: 0, line: 3, column: 3 },
    )
  },
)

// Value: protects=on a volume that ignores letter case (macOS and Windows by default), the learner's breakpoint on a Bun stop's line, which the editor names with other letter case than the disk has (a folder opened so), still keeps an id-less pause at another column of that line the learner's, and the owned breakpoint's pause at 3:3 is captured once the learner continues; fails_when=the learner's breakpoint is told from the stop's file by a case-sensitive comparison, so the learner's pause at 3:7 is captured as the declared stop; why_new=Cycle 0156 /gstack-ship pass 1 (red team): the harness named every breakpoint with the disk's own letter case; seam=none; no_claim=a case-sensitive volume on macOS (Codebook compares without case on macOS and Windows), and Linux, where other letter case names another file
test(
  'a learner’s breakpoint that the editor names with other letter case keeps an id-less pause on a Bun stop’s line the learner’s',
  // Only macOS and Windows volumes ignore letter case by default.
  { skip: process.platform !== 'darwin' && process.platform !== 'win32' },
  async (t) => {
    // Arrange
    const harness = await bunRunHarness(t, {
      bindsAfterMs: 0,
      bindsAtLineOnly: true,
      pauseWithoutIds: true,
      learnerPausesFirstOnStopLineAtColumn: 7,
      learnerBreakpointSpelling: 'other-case',
    })
    const preparation = harness.run.prepare()
    await waitUntil(
      () =>
        harness.events.some(
          (event) => event.type === 'node-test.learner-paused',
        ),
      'the learner pause the run reports',
      5_000,
    )

    // Act
    harness.learnerContinues()
    // Bounded: a run that takes the owned breakpoint's pause for the learner's waits for good.
    const stop = await within(preparation, 5_000)
    await harness.run.stop()

    // Assert
    assert.deepEqual(
      harness.events.filter(
        (event) => event.type === 'node-test.learner-paused',
      ),
      [
        {
          type: 'node-test.learner-paused',
          detail: {
            index: 0,
            path: 'packages/app/src/slug.ts',
            line: 3,
            column: 7,
            reason: 'breakpoint',
          },
        },
      ],
    )
    assert.ok(typeof stop === 'object', 'the run captured its first stop')
    assert.deepEqual(
      { index: stop.index, line: stop.frame.line, column: stop.frame.column },
      { index: 0, line: 3, column: 3 },
    )
  },
)

// Value: protects=p3/adversarial-native#5 at the stop: on a Bun test whose stop the debugger verified by its line alone and that is declared at another column, a learner's logpoint on that line leaves the run's own id-less pause at 3:3 the declared stop: it is captured there and no learner pause is reported; fails_when=the logpoint counts as a breakpoint of the learner that could have made the pause, so isAtBoundPlace refuses the bound place, the run reports its own stop as node-test.learner-paused and waits for a Continue that runs the test past the stop; why_new=the harness's editor listed no logpoint, so learnerBreakpointsNow never met one; seam=none; no_claim=whether js-debug verifies a given Bun breakpoint without a column
test('a learner’s logpoint on a Bun stop’s line verified without a column leaves the id-less pause at the stop the declared stop', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    bindsAtLineOnly: true,
    declaredColumn: 1,
    pauseWithoutIds: true,
    learnerLogpointOnStopLine: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that waits for good fails at its assertions below, not as an unhandled rejection.
  preparation.catch(() => undefined)

  // Act
  // Bounded: a pause taken for the learner's is left to the learner, so a run that takes its own stop for one would wait for good.
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=on a Bun test whose stop is declared at column 1 and whose breakpoint the debugger verified at 3:3, an id-less pause at 3:3 (js-debug drops a Bun module's hit ids) is the declared stop, captured at the column the debugger bound; fails_when=the column the debugger named is not taken for the owned breakpoint's place (isAtBoundPlace answers false there), so the run reports its own stop as the learner's pause and waits for good for a Continue nobody makes; why_new=Cycle 0156 /gstack-ship pass 1 (specialist testing): every id-less test verified the breakpoint without a column, so isAtBoundPlace's named-column branch was never reached; seam=none; no_claim=whether js-debug names a column for a given Bun binding
test('an id-less Bun pause at the column the debugger verified on the stop’s line is the declared stop although another column was declared', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    declaredColumn: 1,
    pauseWithoutIds: true,
  })

  // Act
  // Bounded: a pause taken for the learner's is left to the learner, so a run that takes its own stop for one would wait for good.
  const stop = await within(harness.run.prepare(), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    harness.events.filter((event) => event.type === 'node-test.learner-paused'),
    [],
  )
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=on a Bun test whose stop is declared at column 1 and whose breakpoint the debugger verified at 3:3, an id-less pause of the learner's own breakpoint at 3:7 of that line, which comes first, is reported as node-test.learner-paused, left to the learner and not captured, and the owned breakpoint's pause at 3:3 is captured once the learner continues; fails_when=any column of a stop line the debugger verified at a column counts as the owned breakpoint's place (isAtBoundPlace answers true for the named column), so the learner's pause at 3:7 is captured as the declared stop with another statement's values; why_new=Cycle 0156 /gstack-ship pass 1 (specialist testing): the only test of a learner's id-less pause on the stop's line verified the breakpoint without a column, so a mutation of the named-column comparison survived the suite; seam=none; no_claim=whether js-debug names hit ids for a given Bun pause (Cycle 0152 N0 shows it can drop them)
test('an id-less pause of the learner’s breakpoint at another column of a Bun stop’s line verified at a column stays the learner’s and is not captured', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    declaredColumn: 1,
    pauseWithoutIds: true,
    learnerPausesFirstOnStopLineAtColumn: 7,
  })
  const preparation = harness.run.prepare()
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  harness.learnerContinues()
  // Bounded: a run that takes the owned breakpoint's pause for the learner's waits for good.
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    harness.events.filter((event) => event.type === 'node-test.learner-paused'),
    [
      {
        type: 'node-test.learner-paused',
        detail: {
          index: 0,
          path: 'packages/app/src/slug.ts',
          line: 3,
          column: 7,
          reason: 'breakpoint',
        },
      },
    ],
  )
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// protects=a cited source that the learner changes in the editor without saving while a Bun test's first stop is armed refuses the run with SOURCE_CHANGED before the hold is released, as a Vitest test is not resumed on such a source, so the test never runs on to the stop; fails_when=the run releases the hold on the changed source and refuses only at the stop, after the test ran on; no_claim=the refusal's wording (assertConfiguredSourceDocuments' own tests)
test('a cited source changed in the editor while a Bun test’s first stop is armed refuses the run before the hold is released', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    typedWhileArming: 'export function slugify() {}\n',
  })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'SOURCE_CHANGED')
  assert.equal(harness.calls.includes('release'), false)
})

// Value: protects=a Bun test whose test file the learner saves with other content after the launch's checks, while the output terminal opens, is refused as a changed plan naming the test file and both hashes before Bun starts, so Bun never loads the saved file, none of its code runs (its top level included) and no history seals the declared testHash for other bytes; fails_when=the last check before the spawn compares only the working folder and its bunfig.toml, so Bun starts, loads the saved file and runs its top level before the hold's check refuses it; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice High, Codex P1) added the hold's check, which this test pinned with the refusal at the hold, after Bun had loaded the file; pass 3 (Codex structured review) compares the test file right before Bun starts too, so this test now expects the refusal before Bun starts (a file saved once Bun started still meets the hold's check: the learner-pause test below); seam=none; no_claim=which bytes a real Bun loads, or a module the test file imports
test('a test file saved with other content while a Bun run’s output terminal opens refuses the run as a changed plan before Bun starts', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    testFileSavedWhileTheTerminalOpens: SAVED_TEST_TEXT,
  })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(
    { code: failure.code, message: failure.message },
    {
      code: 'INVALID_CONFIGURATION',
      message:
        "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the test file now has SHA-256 0c6261e6e421a9ea48bc2e8b773c968fad6f4a18ff6b90bed911fbd209c69509, not its testHash abb81d732cb4681c9e7d9810610cbaf7b300e860d97edf37780d961ea6ae5d19); start the test again.",
    },
  )
  // Bun never started: no test process to close, no debugger to attach, no hold to release.
  assert.deepEqual(harness.startedPrograms, [])
  assert.deepEqual(harness.calls, [])
  assert.equal(harness.attachConfigurations.length, 0)
})

// Value: protects=extension/src/ownedNodeTestRun.ts:400:prespawn-check-stale-path: a Bun test whose folder the learner replaces with a link to the same folder of another checkout while the output terminal opens is refused as a changed plan naming the cited test path before Bun starts, so the other checkout's test file never loads and its top level never runs; fails_when=the last check before the spawn walks up from the test path the launch's checks resolved, meets the same package folder and bunfig.toml through the link and lets Bun start, so Bun loads the other checkout's test before the hold's check refuses it; why_new=Cycle 0156 /gstack-ship pass 3 (Codex structured review): the checks right before Bun starts compared the working folder and its bunfig.toml only, and no test moved the test file's folder after the launch's checks; seam=none; no_claim=a folder replaced once Bun started (the hold's check refuses it), or a module the test file imports from another folder
test('a Bun test whose folder is replaced by a link to another checkout while its output terminal opens is refused as a changed plan before Bun starts', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    testFolderLinkedToAnotherCheckoutWhileTheTerminalOpens: true,
  })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(
    { code: failure.code, message: failure.message },
    {
      code: 'INVALID_CONFIGURATION',
      message:
        "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the test file path packages/app/test/slug.test.ts no longer leads to ./test/slug.test.ts from packages/app); start the test again.",
    },
  )
  // Bun never started: no test process to close, no debugger to attach, no hold to release.
  assert.deepEqual(harness.startedPrograms, [])
  assert.deepEqual(harness.calls, [])
  assert.equal(harness.attachConfigurations.length, 0)
})

// Value: protects=p3/outside-voice#4 and extension/src/ownedNodeTestRun.ts:401:spawn-after-cancel: a learner who closes the Codebook test output while the run compares the working folder and its bunfig.toml once more, right before Bun starts, ends the run before Bun starts: no test process, no debugger attach, and the preparation rejects with the closed output's reason; fails_when=the run goes on from that check straight to the spawn and looks at its cancellation only once Bun started, so a cancelled run still starts Bun, and its bunfig.toml preloads and the test file's top level run; why_new=Cycle 0156 /gstack-ship pass 3 (outside voice, Codex structured review): the cancellation tests of a Bun run stop it while the test loads or at its stops, none during the checks right before Bun starts; seam=none; no_claim=the attach budget's end during those checks (the same signal, which this harness cannot pass at that moment), or a cancellation once Bun started (the attach's and the hold's waits end that run)
test('a Bun run whose test output the learner closes while its working folder is compared right before Bun starts never starts Bun', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    outputClosedDuringFolderCheck: true,
  })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.equal(
    messageOf(failure),
    'Owned Node test output surface closed during capture.',
  )
  assert.deepEqual(harness.startedPrograms, [])
  assert.equal(harness.attachConfigurations.length, 0)
  assert.deepEqual(harness.calls, [])
})

// Value: protects=p3/outside-voice#5: a Bun test whose test file the learner saves with other content while their own pause holds the test after it reached the hold (a pause no budget bounds) is refused as a changed plan naming the test file and both hashes once they continue, and the hold is never released, so Bun never runs the bytes it loaded while the learner reads the saved assertions and no history seals the testHash for them; fails_when=the hold's check of the test file comes before the wait for the learner's pause, so after the pause only the cited sources open in the editor are compared and the test is released on a file whose bytes no longer match its testHash; why_new=Cycle 0156 /gstack-ship pass 3 (outside voice): the test-file tests save the file before Bun starts, none while a pause holds the test before its release; seam=none; no_claim=whether a real Bun reads the test file again (it runs the bytes it loaded), or a module the test file imports
test('a test file saved with other content while the learner’s pause holds a Bun test before its release refuses the run, and the hold is never released', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    learnerPausesWhileArming: {},
  })
  const preparation = rejectionOf(harness.run.prepare())
  // Observed at once, so a run that is released after all fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  await writeFile(harness.testFile, SAVED_TEST_TEXT)
  harness.learnerContinues()
  const failure = await within(preparation, 5_000)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(
    { code: failure.code, message: failure.message },
    {
      code: 'INVALID_CONFIGURATION',
      message:
        "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the test file now has SHA-256 0c6261e6e421a9ea48bc2e8b773c968fad6f4a18ff6b90bed911fbd209c69509, not its testHash abb81d732cb4681c9e7d9810610cbaf7b300e860d97edf37780d961ea6ae5d19); start the test again.",
    },
  )
  assert.equal(harness.calls.includes('release'), false)
  assert.equal(harness.calls.includes('close'), true)
})

// Value: protects=the bunfig.toml Bun reads when it starts is the one the plan saw: a working folder's bunfig.toml the learner saves with another test preload after the launch's checks (here while the output terminal opens, after the second Bun lookup) refuses the run as a changed plan naming that bunfig.toml before Bun starts, so no test runs under a setup the plan did not approve; fails_when=the last look at the bunfig.toml comes before the second Bun lookup and the output terminal's wait, so Bun starts with the edited preload while the run keeps the planned bunfig.toml's facts, or Bun starts before that look refuses the run, also when the run keeps no handle of the started process; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice, Codex P2): the bunfig.toml tests change it before the launch's checks, and after them only the test file was compared again; the final-range pass (crf#25) added the launcher's starts, since a Bun started without the run keeping its handle leaves the run's calls and attaches empty; seam=none; no_claim=a bunfig.toml saved once Bun started (Bun has read it by then), or a file the bunfig.toml preloads (only its own bytes are compared)
test('a bunfig.toml saved with another preload while a Bun run’s output terminal opens refuses the run as a changed plan before Bun starts', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    bunfigWhenPlanned: '[test]\npreload = ["./test/setup.ts"]\n',
    savedInWorkingFolderWhileTheTerminalOpens: {
      path: 'bunfig.toml',
      text: '[test]\npreload = ["./test/other-setup.ts"]\n',
    },
  })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(
    { code: failure.code, message: failure.message },
    {
      code: 'INVALID_CONFIGURATION',
      message:
        "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the bunfig.toml of packages/app now has other content); start the test again.",
    },
  )
  // Bun never started: no test process to close, no debugger to attach, no stop to arm.
  assert.deepEqual(harness.startedPrograms, [])
  assert.deepEqual(harness.calls, [])
  assert.equal(harness.attachConfigurations.length, 0)
})

// Value: protects=the folder Bun starts in is the package folder the plan found: a package.json the learner adds beside the test file after the launch's checks (here while the output terminal opens, after the second Bun lookup) refuses the run as a changed plan naming the new nearest package.json before Bun starts; fails_when=the last walk to the nearest package.json comes before the second Bun lookup and the output terminal's wait, so Bun starts in the planned folder although the test's package now begins closer to it, or Bun starts before that walk refuses the run, also when the run keeps no handle of the started process; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice, Codex P2): the moved-package.json test changes the repository before the launch's checks, never after them; the final-range pass (crf#25) added the launcher's starts, since a Bun started without the run keeping its handle leaves the run's calls and attaches empty; seam=none; no_claim=a package.json added once Bun started (Bun reads its folder at its start)
test('a package.json added beside a Bun test while its output terminal opens refuses the run as a changed plan before Bun starts', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    savedInWorkingFolderWhileTheTerminalOpens: {
      path: 'test/package.json',
      text: '{ "name": "app-tests", "private": true }\n',
    },
  })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(
    { code: failure.code, message: failure.message },
    {
      code: 'INVALID_CONFIGURATION',
      message:
        "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the nearest package.json is now in packages/app/test, not packages/app); start the test again.",
    },
  )
  // Bun never started: no test process to close, no debugger to attach, no stop to arm.
  assert.deepEqual(harness.startedPrograms, [])
  assert.deepEqual(harness.calls, [])
  assert.equal(harness.attachConfigurations.length, 0)
})

// Value: protects=a learner's own pause that begins once a Bun test reached its hold, while the run arms the first stop (a timer the loaded file set hits the learner's breakpoint, for example), held longer than the stop's budget, is reported once as node-test.learner-paused with its place, Codebook resumes nothing, and the test is released to its first stop and captured there once the learner continued; fails_when=the pause arrives before the pauses the stop's wait looks at, so nothing reports it, its hold counts as running time and the run ends with "Timed out waiting for checked Node source stop" while the learner's pause still holds the test; why_new=Cycle 0156 /gstack-ship pass 1 (red team): the load-pause tests pause the test before the hold is reached, none after it and before the release; seam=none; no_claim=whether a real Bun runs a loaded file's timers while its tests are held, or what a pause by the Pause button reports as its reason
test('a learner’s pause that begins while a Bun test’s first stop is armed is reported once, does not count against the stop’s budget, and the test still reaches its first stop', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    budgetMs: 500,
    learnerPausesWhileArming: { continuesAfterMs: 1_200 },
  })

  // Act
  const stop = await harness.run.prepare()
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    harness.events.filter((event) => event.type === 'node-test.learner-paused'),
    [
      {
        type: 'node-test.learner-paused',
        detail: {
          index: 0,
          path: 'packages/app/src/lower.ts',
          line: 2,
          column: 3,
          reason: 'breakpoint',
        },
      },
    ],
  )
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.equal(harness.calls.includes('continue'), false)
})

// Value: protects=a Bun test whose declared stop runs only in the test file's afterAll hook, after the cited test passed without reaching it, is not captured as the cited test's observation: Codebook resumes that pause (its own breakpoint alone made it), journals node-test.stop-outside-test with the one test Bun had entered, and the run ends at the test's exit with the early-exit sentence and the Bun reason that the stop paused only outside the cited test; fails_when=the run captures the hook's pause by its place, so Bun's report confirms one passing test and the replay presents the hook's values as the cited test's (Cycle 0156 /gstack-ship pass 1, outside voice), waits at the hook's pause for a continuation nobody makes, or ends with the load-time reason; why_new=every harness pause at a declared stop was inside the cited test, and the run read no test window; seam=none; no_claim=that Bun runs the file's afterAll after the preload's afterEach (the real-Bun test shows it)
test('a Bun test whose declared stop runs only in an afterAll hook is resumed there and ends saying the stop paused only outside the cited test', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'afterAll',
  })

  // Act
  const failure = await within(rejectionOf(harness.run.prepare()), 5_000)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(
    failure.message,
    "Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. On Bun, a declared stop counts only while the cited test runs, from the test file's beforeEach hooks to its afterEach hooks, a bunfig.toml test preload's afterEach hooks included and its beforeEach hooks not; this stop paused only outside it (in a beforeAll or afterAll hook of the test file or of a describe, in a beforeEach hook of a bunfig.toml test preload, or in the work of a timer that the running test did not set, for example), so no such pause was kept as the test's observation: declare a line the test itself runs. See codebook://help/node-test.",
  )
  assert.equal(failure.recoveryOverride, NODE_TEST_BUN_FAILED_RECOVERY)
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 1, resumed: true },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.source-stopped'), [])
  assert.deepEqual(
    harness.calls.filter((call) => call === 'continue'),
    ['continue'],
  )
})

// Value: protects=a Bun test whose declared stop runs first in a beforeAll hook, before the cited test began, then in the test body: the hook's pause, which names no hit id (as js-debug reports a Bun module's first pause), is resumed and journaled as node-test.stop-outside-test with no test entered yet, and the body's pause, read inside the cited test, is the stop captured; fails_when=the run captures the hook's pause, the first at the stop's place, so the replay shows the hook's values as the test's, or leaves the hook's pause for a continuation nobody makes; why_new=every harness pause at a declared stop was inside the cited test, and the run read no test window; seam=none; no_claim=which values each pause holds (the fake's two frames are alike)
test('a Bun test whose declared stop runs first in a beforeAll hook is captured where the cited test reaches it, after Codebook resumed the hook’s pause', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    pauseWithoutIds: true,
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(harness.windowReads, [
    { insideTest: false, testsEntered: 0 },
    { insideTest: true, testsEntered: 1 },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: true },
    },
  ])
  assert.deepEqual(
    harness.calls.filter((call) => call === 'continue'),
    ['continue'],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
})

// Value: protects=a declared stop that a beforeAll hook runs 1,000 times (a loop that seeds fixtures through the cited function) before the cited test reaches it is still captured where the cited test reaches it, soon: Codebook resumes each of the hook's pauses and examines the next one at once, and journals node-test.stop-outside-test once for all of them; fails_when=each of the hook's pauses waits a poll interval (50 ms) before it is looked at, so 1,000 of them take about 50 s with each look counted as running time against the stop's budget (p2/red-team#2), or each pause adds its own node-test.stop-outside-test to the events the service keeps; why_new=every test paused outside the cited test once; seam=none; no_claim=how long a real js-debug and Bun take per pause, or Bun's own hook timeout (5 s by default), which a real loop of 1,000 pauses may reach first
test('a declared stop that a beforeAll hook reaches 1,000 times is still captured where the cited test reaches it, soon and with one stop-outside-test event', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    outsidePauses: 1_000,
  })

  // Act
  // Generous: a run that waits a poll interval at each of the hook's pauses needs about 50 s.
  const stop = await within(harness.run.prepare(), 20_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.equal(
    harness.calls.filter((call) => call === 'continue').length,
    1_000,
  )
  assert.deepEqual(harness.windowReads.at(-1), {
    insideTest: true,
    testsEntered: 1,
  })
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: true },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
})

// Value: protects=a beforeAll hook that pauses at the declared stop 30 times, each pause coming a while after Codebook's Continue (once the adapter announced that the test runs on, as a real debugger reports the next pause), spends none of the stop's 1 s budget on those waits: the stop is captured where the cited test reaches it, and node-test.stop-outside-test is journaled once for the hook's 30 pauses; fails_when=the wait between Codebook's Continue and the hook's next pause counts as running time (a poll interval each, about 1.5 s for 30 pauses), so the run ends with "Timed out waiting for checked Node source stop" naming neither cause (p2/red-team#2), or each of the hook's pauses adds its own node-test.stop-outside-test until the service's 10,000 events are spent; why_new=no test had the run told that its test ran on between two pauses outside the cited test; seam=none; no_claim=a hook that runs longer between two pauses than one poll interval (that time counts as running time), or how a real debugger announces a resume
test('the wait between Codebook’s Continue of a Bun pause outside the cited test and the next such pause spends none of the stop’s budget, and the pauses are journaled once', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    outsidePauses: 30,
    outsidePauseAgainAfterMs: 30,
    budgetMs: 1_000,
  })

  // Act
  const stop = await within(harness.run.prepare(), 20_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.equal(harness.calls.filter((call) => call === 'continue').length, 30)
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: true },
    },
  ])
})

// Value: protects=p3/red-team#1: a beforeAll hook that runs the declared line 6,000 times before the cited test (each of its pauses one that Codebook resumes outside the cited test) and then reaches the learner's own breakpoint leaves that learner pause among the events the service keeps (a run's first 10,000): a pause Codebook resumes as a repeat of the journaled node-test.stop-outside-test record keeps no node-test.dap-stopped or node-test.frame-checked of its own, so node-test.learner-paused still shows where the learner's breakpoint holds the test, and the stop is captured where the cited test reaches it once the learner continued; fails_when=every repeated hook pause still journals its node-test.dap-stopped and node-test.frame-checked, so after about 5,000 hits the service's cap drops every later event, the learner pause included, and no truncation marker tells the agent that a learner pause holds the run; why_new=the 1,000-hit test counted the run's raw records, not the events the service keeps; seam=none (the service's count cap applied to the run's records); no_claim=the service's byte budget for events (4 MiB), and how long a real Bun takes per hook pause
test('a beforeAll hook that pauses at a Bun stop 6,000 times outside the cited test still leaves the learner’s later pause among the events the service keeps', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    outsidePauses: 6_000,
    learnerPausesAfterOutsidePauses: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Generous: the run examines and resumes each of the hook's 6,000 pauses in turn.
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    30_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  const keptEvents = eventsTheServiceKeeps(harness.events)
  assert.deepEqual(eventsOf(keptEvents, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/lower.ts',
        line: 2,
        column: 3,
        reason: 'breakpoint',
      },
    },
  ])
  assert.deepEqual(eventsOf(keptEvents, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: true },
    },
  ])
  // The hook's first pause, the learner's pause and the stop's pause keep their arrival and frame check; the hook's 5,999 repeats keep none.
  assert.equal(eventsOf(keptEvents, 'node-test.dap-stopped').length, 3)
  assert.equal(eventsOf(keptEvents, 'node-test.frame-checked').length, 3)
  assert.equal(
    harness.calls.filter((call) => call === 'continue').length,
    6_000,
  )
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=F2-L (Cycle 0157 /gstack-ship pass 1, testing specialist and native adversarial Low): the learner's pause in lower(), which slugify calls on the declared line, journals a node-test.frame-checked that names that calling frame of the declared source (observed 3:17, same source, not exact), beside the exact records of the pauses at the declared stop's place; fails_when=the look at a pause reads its top frame alone for every pause, so a learner's pause below the declared source journals sameSource false and no observed line, and the agent cannot tell that the learner paused inside a call of the cited line; why_new=the harness's stack of a pause in lower() showed no caller; seam=none; no_claim=how many frames js-debug answers for a real Bun stack, the cost of the extra read on a real debugger, or the speed of the one-frame look at the declared stop's place (the 1,000-pause test pins that)
test('a learner’s pause in a function the declared source calls journals the calling frame of the declared source in its frame check', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerPausesAfterOutsidePauses: true,
    lowerCalledFromStopLine: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  harness.learnerContinues()
  await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  // The hook's pause at the stop, the learner's pause in lower() and the test's own pause at the stop, in that order.
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.frame-checked').map(
      ({ detail }) => detail,
    ),
    [
      {
        index: 0,
        requestedLine: 3,
        requestedColumn: 3,
        observedLine: 3,
        observedColumn: 3,
        sameSource: true,
        exact: true,
        elapsedMs: 10,
      },
      {
        index: 0,
        requestedLine: 3,
        requestedColumn: 3,
        observedLine: 3,
        observedColumn: 17,
        sameSource: true,
        exact: false,
        elapsedMs: 10,
      },
      {
        index: 0,
        requestedLine: 3,
        requestedColumn: 3,
        observedLine: 3,
        observedColumn: 3,
        sameSource: true,
        exact: true,
        elapsedMs: 10,
      },
    ],
  )
})

// Value: protects=crf#08 in the run: a timer that the test file set while it loaded runs the declared stop's line while the cited test runs, right before the test reaches it, and the window reads that pause as outside the test: Codebook resumes it, journals it as node-test.stop-outside-test with the one test Bun had entered, and captures the stop at the test's own pause, with the run's stops still the cited test's once the report confirms it, so its history can seal complete; fails_when=the timer's pause is captured as stop 1 (its values are then replayed as the test's), is left paused, or withdraws the run's attribution; no_claim=how the window tells the timer's work apart on a real bun test (bunTestOutsideWork.test.ts).
test('a Bun pause in a load-time timer’s work while the cited test runs is resumed, and the stop is captured at the test’s own pause', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    otherTimerReachesStopFirst: 0,
    reportStatus: 'passed',
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  const result = await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(harness.windowReads, [
    { insideTest: false, testsEntered: 1 },
    { insideTest: true, testsEntered: 1 },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 1, resumed: true },
    },
  ])
  assert.equal(eventsOf(harness.events, 'node-test.source-stopped').length, 1)
  assert.equal(describeNodeTestResult(result), 'Test passed · exit code 0')
  assert.equal(harness.run.reportRefusal, undefined)
})

// Value: protects=AC3 c in the run: with stop 1 captured from the cited test's own work, a load-time timer's work reaches stop 2's line while the test runs: that pause is resumed and journaled for stop 2, stop 2 is captured at the test's own pause after it, and stop 1 keeps its attribution; fails_when=the timer's pause becomes stop 2, or a pause outside the test withdraws the stops already captured; no_claim=how the window tells the timer's work apart on a real bun test (bunTestOutsideWork.test.ts).
test('a Bun pause in a load-time timer’s work at the second stop’s line is resumed, and both stops stay the cited test’s', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    declaresSecondStop: true,
    otherTimerReachesStopFirst: 1,
    reportStatus: 'passed',
  })

  // Act
  const firstStop = await within(harness.run.prepare(), 5_000)
  const secondStop = await within(harness.run.advance(), 5_000)
  await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.ok(typeof firstStop === 'object', 'the run captured its first stop')
  assert.ok(typeof secondStop === 'object', 'the run captured its second stop')
  assert.deepEqual(
    [firstStop, secondStop].map((stop) => ({
      index: stop.index,
      line: stop.frame.line,
      withdrawal: journaledWithdrawalOf(stop),
    })),
    [
      { index: 0, line: 3, withdrawal: undefined },
      { index: 1, line: 4, withdrawal: undefined },
    ],
  )
  assert.deepEqual(harness.windowReads, [
    { insideTest: true, testsEntered: 1 },
    { insideTest: false, testsEntered: 1 },
    { insideTest: true, testsEntered: 1 },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 1, testsEntered: 1, resumed: true },
    },
  ])
  assert.equal(harness.run.reportRefusal, undefined)
})

// Value: protects=the replay of a Bun stop that the test reached through a chain of its own timers records the test's call stack without Codebook's test bootstrap, whose frames the debugger shows between the test's own, and still has the eight frames a replay keeps; fails_when=the capture is handed the bootstrap's frames, so the replay's Call Stack shows Codebook's runTimerCallback to the learner, or the run asks the debugger for so few frames that the bootstrap's use up the test's (OCR delegate 4, finding 9); no_claim=which frames a real Bun shows for a timer.
test('a Bun stop’s call stack is captured without the test bootstrap’s frames, and with the eight frames of the test’s that a replay keeps', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    stackShowsBootstrap: true,
  })

  // Act
  await within(harness.run.prepare(), 5_000)
  await harness.run.stop()

  // Assert
  const [snapshotInput] = harness.snapshotInputs
  assert.ok(snapshotInput, 'the run captured its first stop')
  const stack = snapshotInput[
    'stack'
  ] as DebugProtocol.StackTraceResponse['body']
  assert.deepEqual(
    stack.stackFrames.map(({ name }) => name),
    [
      'slugify',
      'timer 1 of the test',
      'timer 2 of the test',
      'timer 3 of the test',
      'timer 4 of the test',
      'timer 5 of the test',
      'timer 6 of the test',
      'timer 7 of the test',
    ],
  )
})

// Value: protects=a pause outside the cited test at the stop's place that the learner's own breakpoint made beside the run's stays the learner's: Codebook does not resume it, journals it as node-test.learner-paused with its place (and node-test.stop-outside-test, not resumed), captures nothing there, and once the learner continues and the test ends, the run names the outside reason; fails_when=Codebook resumes a pause the learner's breakpoint holds (the learner loses that pause), or captures it as the cited test's stop; why_new=no Codebook continuation of a pause before its stop existed, so none could resume the learner's; seam=none; no_claim=how js-debug names the hit ids of two breakpoints at one place
test('a pause outside the cited test that the learner’s breakpoint made too stays the learner’s and is not captured', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'afterAll',
    outsidePauseNamesLearnerBreakpoint: true,
  })
  const preparation = rejectionOf(harness.run.prepare())
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const failure = await within(preparation, 5_000)

  // Assert
  assert.equal(harness.calls.includes('continue'), false)
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'breakpoint',
      },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 1, resumed: false },
    },
  ])
  assert.equal(
    messageOf(failure),
    "Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. On Bun, a declared stop counts only while the cited test runs, from the test file's beforeEach hooks to its afterEach hooks, a bunfig.toml test preload's afterEach hooks included and its beforeEach hooks not; this stop paused only outside it (in a beforeAll or afterAll hook of the test file or of a describe, in a beforeEach hook of a bunfig.toml test preload, or in the work of a timer that the running test did not set, for example), so no such pause was kept as the test's observation: declare a line the test itself runs. See codebook://help/node-test.",
  )
})

// Value: protects=a Bun pause outside the cited test that the learner continues while the run reads its window, reaching their own breakpoint on the same thread before the read is answered, gets no Continue from Codebook: the learner's new pause holds the test and is reported as node-test.learner-paused with its place, node-test.stop-outside-test says resumed false, and once the learner continues it the test ends with the reason that the stop paused only outside the cited test; fails_when=Codebook sends its automatic Continue for the pause it read, with that pause's thread, so the Continue resumes the learner's new pause and the learner never sees it hold the test (p2/outside-voice#3); why_new=every pause outside the cited test stayed current until the run resumed it, so no test changed the pause while its window was read; seam=none; no_claim=how soon a real learner can press Continue after a pause, or how js-debug orders two Continues of one thread
test('Codebook does not resume a Bun pause outside the cited test that the learner continued to their own breakpoint while its window was read, and reports that new pause as the learner’s', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'afterAll',
    learnerContinuesOutsidePauseWhileWindowIsRead: 'reaches-own-breakpoint',
  })
  const preparation = rejectionOf(harness.run.prepare())
  // Bounded either way: a run that resumes the learner's new pause never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const failure = await within(preparation, 5_000)

  // Assert
  assert.deepEqual(
    harness.calls.filter((call) => call === 'continue'),
    [],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/lower.ts',
        line: 2,
        column: 3,
        reason: 'breakpoint',
      },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 1, resumed: false },
    },
  ])
  assert.equal(
    messageOf(failure),
    "Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. On Bun, a declared stop counts only while the cited test runs, from the test file's beforeEach hooks to its afterEach hooks, a bunfig.toml test preload's afterEach hooks included and its beforeEach hooks not; this stop paused only outside it (in a beforeAll or afterAll hook of the test file or of a describe, in a beforeEach hook of a bunfig.toml test preload, or in the work of a timer that the running test did not set, for example), so no such pause was kept as the test's observation: declare a line the test itself runs. See codebook://help/node-test.",
  )
})

// Value: protects=a Bun pause outside the cited test that the learner continues while the run reads its window, whose Continue the adapter answers only after the run had the read's answer, gets no second Continue from Codebook: the learner's own breakpoint, which the hook reaches once that Continue is answered, holds the test and is reported as node-test.learner-paused, and node-test.stop-outside-test says resumed false; fails_when=Codebook sends its automatic Continue while the learner's Continue of that pause still waits for its answer, so the test runs on past the learner's own breakpoint (extension/src/ownedNodeTestRun.ts:1489:continue-resumes-newer-pause); why_new=no test had a Continue of the learner's wait for its answer while the run judged a pause outside the cited test; seam=none; no_claim=what js-debug answers to a second Continue of a thread that already runs
test('Codebook sends no Continue for a Bun pause outside the cited test while the learner’s own Continue of it still waits for its answer', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'afterAll',
    learnerContinuesOutsidePauseWhileWindowIsRead: 'answered-after-read',
  })
  const preparation = rejectionOf(harness.run.prepare())
  // Bounded either way: a run that sends its own Continue runs the test past the learner's breakpoint, which it then never reports.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const failure = await within(preparation, 5_000)

  // Assert
  assert.deepEqual(
    harness.calls.filter((call) => call === 'continue'),
    [],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/lower.ts',
        line: 2,
        column: 3,
        reason: 'breakpoint',
      },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 1, resumed: false },
    },
  ])
  assert.equal(
    messageOf(failure),
    "Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. On Bun, a declared stop counts only while the cited test runs, from the test file's beforeEach hooks to its afterEach hooks, a bunfig.toml test preload's afterEach hooks included and its beforeEach hooks not; this stop paused only outside it (in a beforeAll or afterAll hook of the test file or of a describe, in a beforeEach hook of a bunfig.toml test preload, or in the work of a timer that the running test did not set, for example), so no such pause was kept as the test's observation: declare a line the test itself runs. See codebook://help/node-test.",
  )
})

// Value: protects=extension/src/ownedNodeTestRun.ts:1641:window-answer-for-replaced-pause: a Bun pause at the stop's place in a beforeAll hook that the learner continues while the run reads its test window, the test reaching its first declared stop inside the cited test before the read is answered, is not taken for that stop: the answer, which describes the later pause, makes no stop of the hook's pause and no stop-outside-test record, Codebook sends no Continue, and the stop is captured at its own pause, whose window the run reads again; fails_when=the answer is accepted for the pause it was read for although that pause no longer holds the test, so the capture runs on the hook's frame and ends the run with "Owned Node source pause changed during historical debugger capture."; why_new=the tests of a pause continued during its window read had the learner reach their own breakpoint outside the cited test, so the answer still read the window closed; seam=none; no_claim=what a real Bun answers to a window read that a Continue overtook
test('a Bun pause in a beforeAll hook that the learner continues to the stop inside the cited test while its window is read is not taken for that stop, which is captured at its own pause', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerContinuesOutsidePauseWhileWindowIsRead: 'reaches-the-stop',
  })

  // Act
  const outcome = await within(
    harness.run.prepare().then(
      (stop) => ({ stop, failure: undefined }),
      (error: unknown) => ({ stop: undefined, failure: messageOf(error) }),
    ),
    5_000,
  )
  await harness.run.stop()

  // Assert
  assert.ok(typeof outcome === 'object', 'the run settled')
  assert.equal(outcome.failure, undefined)
  assert.deepEqual(
    {
      index: outcome.stop?.index,
      line: outcome.stop?.frame.line,
      column: outcome.stop?.frame.column,
    },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(harness.windowReads, [
    { insideTest: true, testsEntered: 1 },
    { insideTest: true, testsEntered: 1 },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [])
  assert.deepEqual(
    harness.calls.filter((call) => call === 'continue'),
    [],
  )
})

// Value: protects=extension/src/ownedNodeTestRun.ts:1641:window-answer-for-replaced-pause, its timeout: a window read that ends at its bound after the learner continued the beforeAll hook's pause to the stop inside the cited test withdraws no attribution: the run reads the window again at the stop's own pause and captures it, and neither the run nor the stop names the unread-window withdrawal; the stale read is still journaled as node-test.test-window-unconfirmed; fails_when=the timed-out read, made for a pause that no longer held the test, attributes the run's stops to no test for good ("Codebook could not read whether the cited test …") and the capture runs on the hook's frame and fails; why_new=every unanswered window read in the tests was made for a pause that still held the test; seam=none; no_claim=the bound's production length (BUN_TEST_WINDOW_READ_TIMEOUT_MS, 2 s)
test('a window read that times out after the learner continued a Bun hook pause to the stop inside the cited test withdraws no attribution, and the stop is captured at its own pause', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerContinuesOutsidePauseWhileWindowIsRead: 'reaches-the-stop',
    overtakenWindowReadUnanswered: true,
    windowReadBoundMs: 200,
  })

  // Act
  const outcome = await within(
    harness.run.prepare().then(
      (stop) => ({ stop, failure: undefined }),
      (error: unknown) => ({ stop: undefined, failure: messageOf(error) }),
    ),
    5_000,
  )
  const refusalAtPause = harness.run.reportRefusal
  await harness.run.stop()

  // Assert
  assert.ok(typeof outcome === 'object', 'the run settled')
  assert.equal(outcome.failure, undefined)
  assert.equal(refusalAtPause, undefined)
  assert.equal(
    outcome.stop === undefined
      ? 'no stop'
      : journaledWithdrawalOf(outcome.stop),
    undefined,
  )
  assert.deepEqual(
    {
      index: outcome.stop?.index,
      line: outcome.stop?.frame.line,
      column: outcome.stop?.frame.column,
    },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(harness.windowReads, [{ insideTest: true, testsEntered: 1 }])
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.test-window-unconfirmed'),
    [
      {
        type: 'node-test.test-window-unconfirmed',
        detail: {
          index: 0,
          reason: "Timed out waiting for the cited test's window",
        },
      },
    ],
  )
})

// Value: protects=extension/src/ownedNodeTestRun.ts:1541:pause-skipped-after-refused-continue (crf#11): a Bun pause at the declared stop inside the cited test, whose window the run reads while the learner's Continue of it waits for its answer, is looked at again once the adapter refused that Continue and captured as the stop, its window read again, with no Continue of Codebook's; fails_when=the pause, passed over while the Continue waited, stays among the pauses looked at already, so the run never captures the stop that still holds the test and waits for good; why_new=the tests of a Continue during the window read had the adapter accept it (the test ran on to another pause), none had it refuse one; seam=none; no_claim=how often js-debug refuses a Continue, or how soon a learner presses one
test('a Bun stop whose window is read while the learner’s Continue of it waits for its answer is captured once the adapter refused that Continue', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    learnerContinueRefusedWhileWindowIsRead: true,
  })

  // Act
  const outcome = await within(
    harness.run.prepare().then(
      (stop) => ({ stop, failure: undefined }),
      (error: unknown) => ({ stop: undefined, failure: messageOf(error) }),
    ),
    5_000,
  )
  await harness.run.stop()

  // Assert
  assert.ok(typeof outcome === 'object', 'the run settled')
  assert.equal(outcome.failure, undefined)
  assert.deepEqual(
    {
      index: outcome.stop?.index,
      line: outcome.stop?.frame.line,
      column: outcome.stop?.frame.column,
    },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(harness.windowReads, [
    { insideTest: true, testsEntered: 1 },
    { insideTest: true, testsEntered: 1 },
  ])
  assert.deepEqual(
    harness.calls.filter((call) => call === 'continue'),
    [],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
})

// Value: protects=crf#11 for a pause outside the cited test: a Bun pause at the stop's place in a beforeAll hook, which the run's own breakpoint alone made and whose window the run reads while the learner's Continue of it waits for its answer, is looked at again once the adapter refused that Continue: Codebook resumes it then, node-test.stop-outside-test journals the second look's resumed true after the first look's resumed false, and the stop is captured where the cited test reaches it; fails_when=the pause stays among the pauses looked at already, so Codebook neither resumes it nor reports it as the learner's, and the run waits for good at a hook's pause nobody is told of; why_new=the tests of a Continue during the window read had the adapter accept it, none had it refuse one; seam=none; no_claim=how js-debug orders a refused Continue's answer and the next stopped event
test('a Bun hook pause outside the cited test whose window is read while the learner’s Continue of it waits for its answer is resumed by Codebook once the adapter refused that Continue', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerContinueRefusedWhileWindowIsRead: true,
  })

  // Act
  const outcome = await within(
    harness.run.prepare().then(
      (stop) => ({ stop, failure: undefined }),
      (error: unknown) => ({ stop: undefined, failure: messageOf(error) }),
    ),
    5_000,
  )
  await harness.run.stop()

  // Assert
  assert.ok(typeof outcome === 'object', 'the run settled')
  assert.equal(outcome.failure, undefined)
  assert.deepEqual(
    {
      index: outcome.stop?.index,
      line: outcome.stop?.frame.line,
      column: outcome.stop?.frame.column,
    },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: false },
    },
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: true },
    },
  ])
  assert.deepEqual(
    harness.calls.filter((call) => call === 'continue'),
    ['continue'],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
})

// Value: protects=an id-less Bun pause at the stop's place outside the cited test, while the learner's breakpoint lay on the stop's line (named by the real path the run resolved), stays the learner's: Codebook does not resume it, journals node-test.learner-paused with its place and node-test.stop-outside-test with resumed false, and once the learner continues it the test ends with the reason that the stop paused only outside the cited test; fails_when=an id-less pause outside the cited test counts as the owned breakpoint's alone whatever breakpoint of the learner lay on the line, so Codebook resumes the learner's pause and the learner loses it; why_new=p2/specialist-batched#1 (state machines): the only id-less pause outside the cited test (the beforeAll test) had no breakpoint of the learner listed, and the test of the learner's breakpoint outside it named hit ids; seam=none; no_claim=how js-debug names a Bun pause that two breakpoints on one line made
test('an id-less Bun pause outside the cited test while the learner’s breakpoint lies on the stop’s line stays the learner’s, so Codebook does not resume it', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'afterAll',
    pauseWithoutIds: true,
    learnerBreakpointOnStopLine: true,
  })
  const preparation = rejectionOf(harness.run.prepare())
  // Bounded either way: a run that resumes the learner's pause never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const failure = await within(preparation, 5_000)

  // Assert
  assert.deepEqual(
    harness.calls.filter((call) => call === 'continue'),
    [],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'breakpoint',
      },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 1, resumed: false },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.source-stopped'), [])
  assert.equal(
    messageOf(failure),
    "Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. On Bun, a declared stop counts only while the cited test runs, from the test file's beforeEach hooks to its afterEach hooks, a bunfig.toml test preload's afterEach hooks included and its beforeEach hooks not; this stop paused only outside it (in a beforeAll or afterAll hook of the test file or of a describe, in a beforeEach hook of a bunfig.toml test preload, or in the work of a timer that the running test did not set, for example), so no such pause was kept as the test's observation: declare a line the test itself runs. See codebook://help/node-test.",
  )
})

// Value: protects=in a workspace the learner opened through a symbolic link, the learner's breakpoint on a Bun stop's line, which the editor names by the link's path, keeps an id-less pause at the stop's place outside the cited test the learner's: Codebook does not resume it, journals node-test.learner-paused with its place and node-test.stop-outside-test with resumed false, and once the learner continues it the test ends with the reason that the stop paused only outside the cited test; fails_when=the learner's breakpoint is told from the stop's file by its spelling, so the link's path never matches the real path the run resolved, and Codebook resumes the learner's pause as its own breakpoint's alone (p2/outside-voice#8, p2/specialist-batched#2); why_new=the only id-less pause outside the cited test (the beforeAll test) had no breakpoint of the learner listed, and the symlinked-workspace tests paused inside the cited test, where the place check already compared one form of the paths; seam=none; no_claim=Windows, where a folder link needs a privilege, and the Bun server route's own comparison (vscodeNodeServerDebugger)
test(
  'a learner’s breakpoint that the editor names through a symlinked workspace keeps an id-less Bun pause outside the cited test on the stop’s line the learner’s, so Codebook does not resume it',
  // A folder symlink needs a privilege Windows grants only to administrators or in developer mode.
  { skip: process.platform === 'win32' },
  async (t) => {
    // Arrange
    const harness = await bunRunHarness(t, {
      bindsAfterMs: 0,
      pausesOutsideTest: 'afterAll',
      pauseWithoutIds: true,
      learnerBreakpointOnStopLine: true,
      learnerBreakpointSpelling: 'through-link',
    })
    const preparation = rejectionOf(harness.run.prepare())
    // Bounded either way: a run that resumes the learner's pause never reports it.
    await waitUntil(
      () =>
        harness.calls.includes('continue') ||
        harness.events.some(
          (event) => event.type === 'node-test.learner-paused',
        ),
      'the learner pause the run reports, or a Continue the run sends',
      5_000,
    )

    // Act
    harness.learnerContinues()
    const failure = await within(preparation, 5_000)

    // Assert
    assert.deepEqual(
      harness.calls.filter((call) => call === 'continue'),
      [],
    )
    assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
      {
        type: 'node-test.learner-paused',
        detail: {
          index: 0,
          path: 'packages/app/src/slug.ts',
          line: 3,
          column: 3,
          reason: 'breakpoint',
        },
      },
    ])
    assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
      {
        type: 'node-test.stop-outside-test',
        detail: { index: 0, testsEntered: 1, resumed: false },
      },
    ])
    assert.deepEqual(eventsOf(harness.events, 'node-test.source-stopped'), [])
    assert.equal(
      messageOf(failure),
      "Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. On Bun, a declared stop counts only while the cited test runs, from the test file's beforeEach hooks to its afterEach hooks, a bunfig.toml test preload's afterEach hooks included and its beforeEach hooks not; this stop paused only outside it (in a beforeAll or afterAll hook of the test file or of a describe, in a beforeEach hook of a bunfig.toml test preload, or in the work of a timer that the running test did not set, for example), so no such pause was kept as the test's observation: declare a line the test itself runs. See codebook://help/node-test.",
    )
  },
)

// Value: protects=on a volume that ignores letter case (macOS and Windows by default), the learner's breakpoint on a Bun stop's line, which the editor names with other letter case than the disk has (a folder opened so), keeps an id-less pause at the stop's place outside the cited test the learner's: Codebook does not resume it, and journals node-test.learner-paused with its place and node-test.stop-outside-test with resumed false; fails_when=the learner's breakpoint is told from the stop's file by a case-sensitive comparison, so Codebook resumes the learner's pause as its own breakpoint's alone (p2/specialist-batched#2); why_new=the other-letter-case test of the learner's breakpoint paused inside the cited test, where the place check already compared one form of the paths; seam=none; no_claim=a case-sensitive volume on macOS (Codebook compares without case on macOS and Windows), and Linux, where other letter case names another file
test(
  'a learner’s breakpoint that the editor names with other letter case keeps an id-less Bun pause outside the cited test on the stop’s line the learner’s, so Codebook does not resume it',
  // Only macOS and Windows volumes ignore letter case by default.
  { skip: process.platform !== 'darwin' && process.platform !== 'win32' },
  async (t) => {
    // Arrange
    const harness = await bunRunHarness(t, {
      bindsAfterMs: 0,
      pausesOutsideTest: 'afterAll',
      pauseWithoutIds: true,
      learnerBreakpointOnStopLine: true,
      learnerBreakpointSpelling: 'other-case',
    })
    const preparation = rejectionOf(harness.run.prepare())
    // Bounded either way: a run that resumes the learner's pause never reports it.
    await waitUntil(
      () =>
        harness.calls.includes('continue') ||
        harness.events.some(
          (event) => event.type === 'node-test.learner-paused',
        ),
      'the learner pause the run reports, or a Continue the run sends',
      5_000,
    )

    // Act
    harness.learnerContinues()
    const failure = await within(preparation, 5_000)

    // Assert
    assert.deepEqual(
      harness.calls.filter((call) => call === 'continue'),
      [],
    )
    assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
      {
        type: 'node-test.learner-paused',
        detail: {
          index: 0,
          path: 'packages/app/src/slug.ts',
          line: 3,
          column: 3,
          reason: 'breakpoint',
        },
      },
    ])
    assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
      {
        type: 'node-test.stop-outside-test',
        detail: { index: 0, testsEntered: 1, resumed: false },
      },
    ])
    assert.deepEqual(eventsOf(harness.events, 'node-test.source-stopped'), [])
    assert.equal(
      messageOf(failure),
      "Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. On Bun, a declared stop counts only while the cited test runs, from the test file's beforeEach hooks to its afterEach hooks, a bunfig.toml test preload's afterEach hooks included and its beforeEach hooks not; this stop paused only outside it (in a beforeAll or afterAll hook of the test file or of a describe, in a beforeEach hook of a bunfig.toml test preload, or in the work of a timer that the running test did not set, for example), so no such pause was kept as the test's observation: declare a line the test itself runs. See codebook://help/node-test.",
    )
  },
)

// Value: protects=p3/adversarial-native#5: a learner's logpoint on a Bun stop's line, which logs instead of pausing, leaves an id-less pause of the run's own breakpoint there in a beforeAll hook, outside the cited test, Codebook's to resume: node-test.stop-outside-test says resumed true, no learner pause is reported, and the stop is captured where the cited test reaches it; fails_when=the logpoint counts among the learner's breakpoints that may have made an id-less pause, so Codebook leaves its own pause to the learner, reports it as node-test.learner-paused and the run waits for a Continue that only runs the test past its hook; why_new=the harness's editor listed no logpoint, so learnerBreakpointsNow never met one; seam=none; no_claim=which hit ids js-debug names for a Bun pause on a line that also holds a logpoint, and the Bun server route's own reading of the learner's breakpoints (vscodeNodeServerDebugger)
test('a learner’s logpoint on a Bun stop’s line leaves an id-less pause of Codebook’s own breakpoint in a beforeAll hook Codebook’s to resume, and the stop is captured where the cited test reaches it', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    pauseWithoutIds: true,
    learnerLogpointOnStopLine: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that waits for good fails at its assertions below, not as an unhandled rejection.
  preparation.catch(() => undefined)

  // Act
  // Bounded: a run that takes its own pause for the learner's waits for good.
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: true },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.deepEqual(
    harness.calls.filter((call) => call === 'continue'),
    ['continue'],
  )
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=extension/src/ownedNodeTestRun.ts:1400:pending-continue-spends-budget: a learner's Continue at their own pause before a Bun test's declared stop (their breakpoint at the stop's place in a beforeAll hook) that the adapter leaves unanswered for twice the stop's budget, then refuses, spends none of that budget: the test stays paused there, and once the learner's next Continue is accepted the stop is captured where the cited test reaches it; fails_when=the stop's wait counts the time from the Continue's request on as running time (it read PausedSessions.has, which turns false at the request), so a slow answer ends the run with "Timed out waiting for checked Node source stop" while the learner holds the test; why_new=the stop's wait met only Continues the adapter answered at once; seam=none; no_claim=how long js-debug takes to answer a Continue, or when it refuses one
test('a learner’s Continue the adapter leaves unanswered at their pause before a Bun test’s stop spends none of the stop’s budget, and the stop is captured once the learner continues again', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    // The budget bounds the attach too, so it leaves the attach room on a loaded machine.
    budgetMs: 1_000,
    pausesOutsideTest: 'beforeAll',
    outsidePauseNamesLearnerBreakpoint: true,
  })
  const preparation = harness.run.prepare().then(
    (stop) => ({ stop, failure: undefined }),
    (error: unknown) => ({ stop: undefined, failure: messageOf(error) }),
  )
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  const refuseContinue = harness.learnerContinueAwaitingAnswer()
  await delay(LEAVES_A_CONTINUE_UNANSWERED_MS)
  refuseContinue()
  harness.learnerContinues()
  const outcome = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof outcome === 'object', 'the run settled')
  assert.equal(outcome.failure, undefined)
  assert.deepEqual(
    {
      index: outcome.stop?.index,
      line: outcome.stop?.frame.line,
      column: outcome.stop?.frame.column,
    },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=a learner's step that lands on the run's own breakpoint outside the cited test stays the learner's (OCR delegate 2, R2-7): the adapter reports it as that breakpoint's pause, naming its id alone, and Codebook sends no Continue, journals node-test.stop-outside-test with resumed false and node-test.learner-paused, and captures the stop once the learner continued; fails_when=a pause counts as the run's own whenever it names the run's breakpoint alone, so Codebook runs the learner's step away under them, against the README's "one that your own breakpoint or step made too stays yours"; no_claim=a step that js-debug reports with the reason step (the test below).
test('a learner’s step that lands on the run’s own breakpoint in a beforeAll hook stays the learner’s, and the stop is captured where the cited test reaches it', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerStepsToOutsidePause: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that resumes the learner's step never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(harness.calls.includes('continue'), false)
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: false },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'breakpoint',
      },
    },
  ])
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=only the pause that a step of the learner's led to is the learner's: once the learner continued it, the next pause that the run's own breakpoint alone makes outside the cited test is Codebook's to resume again; fails_when=one step of the learner's makes every later pause of the run's own breakpoint the learner's, so a hook that runs the declared line in a loop waits for a Continue nobody has a reason to press; no_claim=a step the adapter refused.
test('a Bun pause outside the cited test after the learner continued the one they stepped to is Codebook’s to resume', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerStepsToOutsidePause: true,
    outsidePauses: 2,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [
      { index: 0, testsEntered: 0, resumed: false },
      { index: 0, testsEntered: 0, resumed: true },
    ],
  )
  assert.equal(eventsOf(harness.events, 'node-test.learner-paused').length, 1)
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=F2-D (Cycle 0157 /gstack-ship pass 1, Codex structured P1): a learner's Step Over that the adapter accepted stays the learner's step although a second Continue, which the adapter refused before the step landed, reached it while the thread still stepped: the step's pause on the run's own breakpoint in a beforeAll hook gets no Continue from Codebook, journals node-test.stop-outside-test with resumed false and node-test.learner-paused, and the stop is captured once the learner continued; fails_when=the step flag follows requests rather than the adapter's answers, so the refused Continue cleared it, the pause reads as the run's own breakpoint's alone, and Codebook resumes it under the learner, who loses their pause; why_new=every harness request of the learner's was answered at once and accepted; seam=none; no_claim=when js-debug refuses a Continue while a step runs
test('a learner’s step onto the run’s own breakpoint in a beforeAll hook stays the learner’s although the adapter refused a Continue sent while it stepped', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerStepsToOutsidePause: true,
    continueRefusedWhileStepping: 'before-the-pause',
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that resumes the learner's step never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(harness.calls.includes('continue'), false)
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.learner-paused').map(
      ({ detail }) => detail,
    ),
    [
      {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'breakpoint',
      },
    ],
  )
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=F2-D in the other order: the learner's accepted Step Over stays theirs when the second Continue sent while it stepped is refused only after the step's pause on the run's own breakpoint in a beforeAll hook arrived (an unanswered Continue at the pause changes nothing): no Continue from Codebook, node-test.stop-outside-test with resumed false and node-test.learner-paused, and the stop is captured once the learner continued; fails_when=the Continue's request alone clears the learner's step, so the pause that arrives before its refusal reads as the run's own breakpoint's alone and Codebook resumes it; why_new=no harness Continue was still unanswered when a step's pause arrived; seam=none; no_claim=how often js-debug sends a stopped event before the response of a request sent earlier
test('a learner’s step onto the run’s own breakpoint in a beforeAll hook stays the learner’s when a Continue sent while it stepped is refused only after its pause', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerStepsToOutsidePause: true,
    continueRefusedWhileStepping: 'after-the-pause',
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that resumes the learner's step never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(harness.calls.includes('continue'), false)
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  assert.equal(eventsOf(harness.events, 'node-test.learner-paused').length, 1)
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=F2-D's fail-closed rule: a pause on the run's own breakpoint in a beforeAll hook that arrives while the learner's Step Over still waits for the adapter's answer (accepted only after the pause) counts as the step's: no Continue from Codebook, node-test.stop-outside-test with resumed false and node-test.learner-paused, and the stop is captured once the learner continued; fails_when=only an accepted step counts and a step whose answer comes after its pause is overlooked, so Codebook resumes the learner's step; why_new=the step flag now follows the adapter's answers, and every harness step was answered before its pause (a guard: 7ba2b0f3 already counts this pause as the step's, by the request alone); seam=none; no_claim=how often js-debug answers a step after its stopped event
test('a pause that arrives while the learner’s step still waits for the adapter’s answer stays the learner’s', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerStepsToOutsidePause: true,
    learnerStepAnsweredAfterPause: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that resumes the learner's step never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(harness.calls.includes('continue'), false)
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  assert.equal(eventsOf(harness.events, 'node-test.learner-paused').length, 1)
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=F2-D's sibling (Cycle 0157 /gstack-ship pass 1, native adversarial Low): a Step the learner presses as the adapter accepts Codebook's Continue of a pause outside the cited test, which the adapter refuses since the thread runs again, changes nothing: the hook's next pause on the run's own breakpoint is Codebook's to resume as well, so the run journals one node-test.stop-outside-test with resumed true, reports no learner pause and captures the stop where the cited test reaches it; fails_when=the refused step's request still marks the session as stepped, so the next own-breakpoint pause outside the cited test is reported as node-test.learner-paused and holds the test until a Continue nobody has a reason to press; why_new=no harness step of the learner's was refused, and Codebook's Continue of a pause outside the cited test never passed through the run's tracker; seam=none; no_claim=when js-debug refuses a step of a running thread
test('a learner’s step that the adapter refuses as Codebook’s Continue runs the test on leaves the hook’s next pause on the run’s own breakpoint Codebook’s to resume', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    outsidePauses: 2,
    learnerStepRefusedAtCodebookContinue: 'before-the-next-pause',
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that waits for the learner fails at its assertions below, not as an unhandled rejection.
  preparation.catch(() => undefined)

  // Act
  // Bounded either way: a run that takes the hook's next pause for the learner's reports it and waits.
  await waitUntil(
    () =>
      harness.events.some(
        (event) =>
          event.type === 'node-test.source-stopped' ||
          event.type === 'node-test.learner-paused',
      ),
    'the stop the run captures, or the learner pause it reports',
    5_000,
  )
  await harness.run.stop()

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: true }],
  )
  assert.equal(harness.calls.filter((call) => call === 'continue').length, 2)
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.source-stopped').map(
      ({ detail }) => detail,
    ),
    [
      {
        index: 0,
        sessionId: 'owned-bun-session',
        threadId: 1,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        variableNames: [],
      },
    ],
  )
})

// Value: protects=F2-D's fail-closed rule for a refused step: a hook's next pause on the run's own breakpoint that arrives while the learner's Step, pressed as Codebook's Continue ran the test on, still waits for the adapter's answer (refused only after that pause) counts as the step's: Codebook leaves it to the learner as node-test.learner-paused with node-test.stop-outside-test resumed false, and captures the stop once the learner continued; fails_when=a step that waits for its answer is overlooked at the pause, so Codebook resumes a pause that the learner's step may have made; why_new=the step flag now follows the adapter's answers (a guard: 7ba2b0f3 already counts this pause as the step's, by the request alone); seam=none; no_claim=how often js-debug answers a refused step after a stopped event
test('a hook’s pause that arrives while the learner’s step at Codebook’s Continue still waits for its refusal stays the learner’s', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    outsidePauses: 2,
    learnerStepRefusedAtCodebookContinue: 'after-the-next-pause',
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that resumes the hook's next pause never reports it.
  await waitUntil(
    () =>
      harness.events.some(
        (event) =>
          event.type === 'node-test.learner-paused' ||
          event.type === 'node-test.source-stopped',
      ),
    'the learner pause the run reports, or the stop it captures',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [
      { index: 0, testsEntered: 0, resumed: true },
      { index: 0, testsEntered: 0, resumed: false },
    ],
  )
  assert.equal(eventsOf(harness.events, 'node-test.learner-paused').length, 1)
  assert.equal(harness.calls.filter((call) => call === 'continue').length, 1)
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=B1 (Cycle 0157 /gstack-ship pass 2, outside voice and Codex structured review, CRITICAL): a learner's Step Over onto the run's own breakpoint in a beforeAll hook stays the learner's although the adapter accepts the learner's older Continue, which ran the test on to the pause they stepped from, only after it accepted the step: Codebook sends no Continue, journals node-test.stop-outside-test with resumed false and node-test.learner-paused, and captures the stop once the learner continued; fails_when=the older Continue's late answer clears the accepted step, so the step's pause reads as the run's own breakpoint's alone and Codebook resumes it under the learner, who loses their pause; why_new=every harness request of the learner's was answered before their next one was sent; seam=none; no_claim=how often js-debug answers a Continue only after a later step's answer
test('a learner’s step onto the run’s own breakpoint in a beforeAll hook stays the learner’s when the adapter accepts their older Continue only after the step', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerStepsToOutsidePause: true,
    olderContinueAnswered: 'after-the-step',
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that resumes the learner's step never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(harness.calls.includes('continue'), false)
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.learner-paused').map(
      ({ detail }) => detail,
    ),
    [
      {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'breakpoint',
      },
    ],
  )
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=B1 in the other answer order: a learner's Step Over onto the run's own breakpoint in a beforeAll hook stays the learner's when the adapter accepts the learner's older Continue, which ran the test on to the pause they stepped from, before it accepts the step: Codebook sends no Continue, journals node-test.stop-outside-test with resumed false and node-test.learner-paused, and captures the stop once the learner continued; fails_when=the request order rule lets the older Continue's answer, which came first, decide the step's pause, so Codebook resumes it under the learner; why_new=B1 asks for both answer orders (a guard: 9ade2276 already settles this order so); seam=none; no_claim=how often js-debug answers a Continue only after a later step was sent
test('a learner’s step onto the run’s own breakpoint in a beforeAll hook stays the learner’s when the adapter accepts their older Continue before the step', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerStepsToOutsidePause: true,
    olderContinueAnswered: 'before-the-step',
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that resumes the learner's step never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(harness.calls.includes('continue'), false)
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  assert.equal(eventsOf(harness.events, 'node-test.learner-paused').length, 1)
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=R1 (Cycle 0157 /gstack-ship pass 3, outside voice and Codex structured review P1): the learner's Step Over (sequence number 90) that led to a pause before the adapter answered it stops counting once the adapter accepted the learner's newer Continue (91) at that pause, so the hook's next pause on the run's own breakpoint at the stop's place in a beforeAll hook is Codebook's to resume: the run journals node-test.stop-outside-test with resumed true, reports no learner pause and captures the stop where the cited test reaches it, also though the step's late answer comes after that pause; fails_when=a step that waits for its answer counts whatever request the adapter accepted after it, so the hook's pause reads as the learner's step's, is reported as node-test.learner-paused and holds the test until a Continue nobody has a reason to press; why_new=no harness Continue of the learner's was accepted while an older step of theirs still waited for its answer; seam=none; no_claim=how often js-debug answers a step only after a Continue sent at the step's pause
test('the run’s own breakpoint pause in a beforeAll hook after the learner’s accepted Continue is Codebook’s to resume although an older step of theirs still waits for its answer', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    stepUnansweredAtLearnerContinue: 'own-breakpoint-pauses',
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that waits for the learner fails at its assertions below, not as an unhandled rejection.
  preparation.catch(() => undefined)

  // Act
  // Bounded either way: a run that takes the hook's pause for the learner's reports it and waits.
  await waitUntil(
    () =>
      harness.events.some(
        (event) =>
          event.type === 'node-test.source-stopped' ||
          event.type === 'node-test.learner-paused',
      ),
    'the stop the run captures, or the learner pause it reports',
    5_000,
  )
  await harness.run.stop()

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: true }],
  )
  assert.equal(harness.calls.filter((call) => call === 'continue').length, 1)
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.source-stopped').map(
      ({ detail }) => detail,
    ),
    [
      {
        index: 0,
        sessionId: 'owned-bun-session',
        threadId: 1,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        variableNames: [],
      },
    ],
  )
})

// Value: protects=R1's fail-closed half: after the adapter accepted the learner's Continue (91) while their older Step Over (90) still waited for its answer, a newer Step Over (92) from their breakpoint in the beforeAll hook still makes the pause it leads to theirs while it waits for its answer: the pause on the run's own breakpoint at the stop's place gets no Continue from Codebook, node-test.stop-outside-test journals resumed false and node-test.learner-paused its place, and the stop is captured once the learner continued; fails_when=a pending step stops counting as soon as the adapter accepted any newer request, or the pending steps are judged by the oldest one, so Codebook resumes the learner's newer step under them, who loses their pause; why_new=R1 drops pending steps older than the newest accepted request, and no test had a pending step newer than an accepted Continue (a guard: 387d9270 already keeps this pause the learner's, as it counted every pending step); seam=none; no_claim=how often js-debug answers a step after the pause it led to
test('a learner’s newer step onto the run’s own breakpoint in a beforeAll hook stays the learner’s while it waits for its answer after their accepted Continue', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    stepUnansweredAtLearnerContinue: 'learner-steps-again',
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that resumes the learner's step never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(harness.calls.includes('continue'), false)
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.learner-paused').map(
      ({ detail }) => detail,
    ),
    [
      {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'breakpoint',
      },
    ],
  )
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=a learner's step that lands on a Bun stop's place in a beforeAll hook, outside the cited test, stays the learner's: Codebook neither resumes nor captures it, journals node-test.learner-paused with its place and reason step and node-test.stop-outside-test with resumed false, and the test's own pause at the stop, once the learner continued, is captured as the stop; fails_when=a pause outside the cited test that no breakpoint made counts as the owned breakpoint's alone, so Codebook resumes the learner's step and the learner loses it, or the step is captured as the cited test's stop; why_new=p2/specialist-batched#3 (state machines): every pause outside the cited test in the tests was a breakpoint's; seam=none; no_claim=what reason js-debug gives a Bun pause made by the Pause button
test('a learner’s step onto a Bun stop’s line in a beforeAll hook stays the learner’s, and the stop is captured where the cited test reaches it', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    outsidePauseReason: 'step',
  })
  const preparation = harness.run.prepare()
  // Bounded either way: a run that resumes the learner's step never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    harness.calls.filter((call) => call === 'continue'),
    [],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'step',
      },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: false },
    },
  ])
  assert.deepEqual(harness.windowReads, [
    { insideTest: false, testsEntered: 0 },
    { insideTest: true, testsEntered: 1 },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.source-stopped'), [
    {
      type: 'node-test.source-stopped',
      detail: {
        index: 0,
        sessionId: 'owned-bun-session',
        threadId: 1,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        variableNames: [],
      },
    },
  ])
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=/gstack-ship pass 2 unconfirmed-window-attributed: a pause at a Bun test's declared stop whose test window the bootstrap does not answer (it keeps none) is still captured as the stop and journaled as node-test.test-window-unconfirmed with why, but the run attributes its stops to no test at once: reportRefusal gives the unconfirmed-window sentence and the captured stop carries it for the history's journal; fails_when=an unreadable window keeps the pause as the cited test's observation (a beforeAll hook that alone reached the line then replays as the test), drops the stop, or the run says nothing of the window it could not confirm; why_new=this pass 1 test expected the unanswered window to leave the stop citable, the defect the Codex structured review found, so it now expects the withdrawal; seam=none; no_claim=when a real Bun answers no window (under bun test the bootstrap keeps one), and the seal and the store reading the withdrawal (nodeTestBunReportRefusal, nodeTestHistoryUnattributedStops tests)
test('a pause at a Bun test’s declared stop whose test window is not answered is captured with the run’s stops attributed to no test, and journaled as unconfirmed', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    windowAnswer: null,
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  const refusalAtPause = harness.run.reportRefusal
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.equal(stop.index, 0)
  assert.equal(
    refusalAtPause,
    "Codebook could not read whether the cited test of packages/app/test/slug.test.ts was running when declared stop 1 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.",
  )
  assert.equal(
    journaledWithdrawalOf(stop),
    "Codebook could not read whether the cited test of packages/app/test/slug.test.ts was running when declared stop 1 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.",
  )
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.test-window-unconfirmed'),
    [
      {
        type: 'node-test.test-window-unconfirmed',
        detail: {
          index: 0,
          reason: 'The test bootstrap answered no test window.',
        },
      },
    ],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [])
})

// Value: protects=/gstack-ship pass 2 outside voice (a debugger timeout turning a hook-only observation into a fully attributed test replay): Bun's report shows which test ran, never where a pause came from, so a run whose stop paused with its test window unread keeps its stops attributed to no test after the report, read at the test's end, confirms the cited test passed, and its history cannot seal complete with a hook's values as the test's; fails_when=the confirming report clears the unread window's withdrawal as it clears a second test's, or the run kept none, so the replay seals complete although no read placed the pause inside the cited test; why_new=the run kept no withdrawal for an unread window before; seam=none; no_claim=the seal's status and reason (nodeTestBunReportRefusal tests) and how a real Bun reports the test
test('a Bun run whose stop paused with its test window unread keeps its stops attributed to no test after Bun’s report confirms the cited test', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    windowAnswer: null,
    reportStatus: 'passed',
  })
  await harness.run.prepare()

  // Act
  const result = await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.equal(result.exitCode, 0)
  assert.equal(harness.verifiedReports.length, 1)
  assert.equal(
    harness.run.reportRefusal,
    "Codebook could not read whether the cited test of packages/app/test/slug.test.ts was running when declared stop 1 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.",
  )
})

// Value: protects=/gstack-ship pass 2 second-test-withdrawal-in-memory at its source: the stop captured at a pause read after Bun had entered a second test carries the run's withdrawal for the history's journal, so a save or a learning-material read before the seal, and a journal recovered after the extension host exited, see it; fails_when=the withdrawal lives only in the run's memory (reportRefusal), so the journal keeps the second test's stop citable until the seal and loses the withdrawal when the window ends first; why_new=pass 1 kept the withdrawal in the run's memory only; seam=none; no_claim=the writer and the store reading it (nodeTestHistoryUnattributedStops, nodeTestBunReportRefusal tests)
test('a Bun stop captured after Bun entered a second test carries the run’s withdrawal for the history’s journal', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    windowAnswer: { insideTest: true, testsEntered: 2 },
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.equal(stop.index, 0)
  assert.equal(
    journaledWithdrawalOf(stop),
    "Bun had entered 2 tests of packages/app/test/slug.test.ts when declared stop 1 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test.",
  )
})

// Value: protects=the journal's withdrawal stays off a stop the run can still attribute: a Bun stop whose window shows the first test Bun entered running carries none, so owner decision O10 keeps such a stop citable until the report; fails_when=every Bun stop is journaled as attributed to no test, so no Bun replay can ever be explained by its stops; why_new=the stop gained the withdrawal it carries for the journal in /gstack-ship pass 2; seam=none; no_claim=a stop after a second test or with an unread window (the tests above)
test('a Bun stop whose window shows the cited test running carries no withdrawal for the history’s journal', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, { bindsAfterMs: 0 })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  const refusalAtPause = harness.run.reportRefusal
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.equal(stop.index, 0)
  assert.equal(journaledWithdrawalOf(stop), undefined)
  assert.equal(refusalAtPause, undefined)
})

// Value: protects=p1/outside-voice#3: a Bun pause at a declared stop read after Bun had entered a second test (two tests whose titles join alike both matched the anchored pattern, and the second reached the stop) attributes the run's stops to no test at once, before Bun's report is read, so a save at that pause no longer keeps the stop citable as the cited test's; the stop itself is still captured; fails_when=only the report read at the test's end refuses the run, so a run saved at the second test's pause keeps that stop citable as the cited test's observation; why_new=the run had no run-time sign of a second test before the test window counted the tests Bun entered; seam=none; no_claim=a pause during the first matched test (owner decision O10 keeps its stops citable until the report) and the seal's own marking (nodeTestBunReportRefusal tests)
test('a Bun pause at a declared stop after Bun entered a second test attributes the run’s stops to no test before Bun’s report is read', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    windowAnswer: { insideTest: true, testsEntered: 2 },
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  const refusalAtPause = harness.run.reportRefusal
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.equal(stop.index, 0)
  assert.equal(
    refusalAtPause,
    "Bun had entered 2 tests of packages/app/test/slug.test.ts when declared stop 1 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test.",
  )
  assert.deepEqual(harness.verifiedReports, [])
})

// Value: protects=Cycle 0157's review round (two CodeRabbit passes): a Bun run whose stop paused in its cited test's second attempt (the retry option ran it again before the stop) keeps its stops attributed to no test once Bun's report, read at the test's end, confirms the cited test passed, since work that the first attempt left behind (a callback that was waiting when the attempt failed) can have reached the stop in the second attempt's window; fails_when=a stop of the last attempt becomes citable when the report confirms the test, so an earlier attempt's values are replayed beside the last attempt's pass; why_changed=the confirming report made such stops the cited test's again; seam=none; no_claim=how a real Bun runs an earlier attempt's leftover work (bunTestOutsideWork.test.ts)
test('a Bun run whose stop paused in its cited test’s second attempt keeps its stops attributed to no test once Bun’s report confirms it passed', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    windowAnswer: { insideTest: true, testsEntered: 2 },
    reportStatus: 'passed',
  })
  await harness.run.prepare()
  const refusalAtPause = harness.run.reportRefusal

  // Act
  const result = await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.equal(
    refusalAtPause,
    "Bun had entered 2 tests of packages/app/test/slug.test.ts when declared stop 1 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test.",
  )
  assert.equal(describeNodeTestResult(result), 'Test passed · exit code 0')
  assert.equal(
    harness.run.reportRefusal,
    "Bun ran the cited test of packages/app/test/slug.test.ts 2 times (its retry or repeats option ran it again), and work of an earlier attempt can run on in a later one, while Bun's report shows only the last attempt's result, so no stop of the run can be attributed to the cited test; Codebook requires a cited test that Bun ran once.",
  )
})

// Value: protects=p3/adversarial-native#1: a Bun test that its retry option ran again after its only stop paused (the test failed after the stop, by its own short timeout too, and the second attempt passed) keeps its stops attributed to no test once Bun's report confirms the cited test passed, so its history cannot seal complete with the first attempt's values beside the last attempt's pass; fails_when=the run accepts the confirming report alone, so the replay shows attempt 1's values followed by "Test passed · exit code 0" from attempt 2; why_new=the run read the test window only at pauses and never learned how many times Bun ran the cited test; seam=none; no_claim=the seal's status and reason (the service seals a passing Bun run's reportRefusal as partial, as for an unread window: nodeTestBunReportRefusal tests), and that the real bootstrap writes the count (bunTestBootstrap tests)
test('a Bun test that its retry ran again after its stop keeps its stops attributed to no test once Bun’s report confirms it passed', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    reportStatus: 'passed',
    testsEnteredAtEnd: 2,
  })
  await harness.run.prepare()

  // Act
  const result = await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.equal(describeNodeTestResult(result), 'Test passed · exit code 0')
  assert.equal(
    harness.run.reportRefusal,
    "Bun ran the cited test of packages/app/test/slug.test.ts 2 times (its retry or repeats option ran it again), and work of an earlier attempt can run on in a later one, while Bun's report shows only the last attempt's result, so no stop of the run can be attributed to the cited test; Codebook requires a cited test that Bun ran once.",
  )
})

// Value: protects=p3/adversarial-native#1 with several stops: a Bun test whose first stop paused in its first attempt and whose second stop paused in the attempt its retry option ran next keeps the second test's withdrawal past Bun's confirming report, now as a withdrawal the report cannot clear, so stops from two attempts are never joined into one execution; fails_when=the confirming report clears the withdrawal of the stop paused after Bun entered the test a second time, so the history seals complete with stop 1 from attempt 1 and stop 2 from attempt 2; why_new=the confirming report cleared every second-test withdrawal; seam=none; no_claim=how a real Bun retries (the probe: one test case, its last attempt's result, Bun 1.4.5)
test('a Bun test whose two stops paused in different attempts keeps its stops attributed to no test once Bun’s report confirms it passed', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    declaresSecondStop: true,
    attemptsOfStops: [1, 2],
    reportStatus: 'passed',
  })
  await harness.run.prepare()
  await harness.run.advance()
  const refusalAtSecondStop = harness.run.reportRefusal

  // Act
  await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.equal(
    refusalAtSecondStop,
    "Bun had entered 2 tests of packages/app/test/slug.test.ts when declared stop 2 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test.",
  )
  assert.equal(
    harness.run.reportRefusal,
    "Bun ran the cited test of packages/app/test/slug.test.ts 2 times (its retry or repeats option ran it again), and work of an earlier attempt can run on in a later one, while Bun's report shows only the last attempt's result, so no stop of the run can be attributed to the cited test; Codebook requires a cited test that Bun ran once.",
  )
})

// Value: protects=p3/adversarial-native#1 fail-closed: a Bun run whose test bootstrap left no count of the tests Bun entered (its write failed, or Bun ended before its afterAll) keeps its stops attributed to no test once Bun's report confirms the cited test passed, since only that count tells whether Bun ran the test again after a stop; fails_when=a missing count is taken for a single attempt, so a retried test's stops seal complete; why_new=the run never read such a count before; seam=none; no_claim=when a real bootstrap fails to write it (its write is a synchronous write into the run's private folder)
test('a Bun run whose count of the tests Bun entered cannot be read keeps its stops attributed to no test once Bun’s report confirms it passed', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    reportStatus: 'passed',
    testsEnteredAtEnd: 'unwritten',
  })
  await harness.run.prepare()

  // Act
  await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.equal(
    harness.run.reportRefusal,
    "Codebook could not read how many times Bun ran the cited test of packages/app/test/slug.test.ts (its retry or repeats option can run it again, and Bun's report shows only the last attempt's result), so no stop of the run can be attributed to the cited test; Codebook requires a cited test that Bun ran once.",
  )
})

// Value: protects=/gstack-ship pass 2 specialist-batched#4 (state-machines, untested cell): a pause at a declared stop outside the cited test's window after Bun had entered a second test (an afterAll hook of the file reached the line once both matched tests ran) is settled as its outside kind, resumed by Codebook and journaled as node-test.stop-outside-test with testsEntered 2, and the second test's withdrawal holds from that pause until Bun's report is read: while the early exit's report read is under way reportRefusal gives the second-test sentence, and the report that confirms the cited test then clears it, so the run ends with the outside-test reason; fails_when=a pause outside the window after a second test withdraws nothing (only a pause inside it would), is captured or held as the learner's, or its withdrawal outlives the confirming report; why_new=the tests counted 2 or more tests entered only beside insideTest true (a guard of a cell the reviewed head already settled so, not a red test); seam=none (the report read is held, as the run's other early-exit test holds it); no_claim=a second test's own pause inside its window (the tests above), and the journal entry for this withdrawal (the next test: /gstack-ship pass 3 found that an outside pause, captured as no stop, left it to the run's memory and its seal alone)
test('a hook pause after Bun entered a second test is resumed as outside the cited test, and the run’s withdrawal holds until Bun’s report is read', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'afterAll',
    windowAnswer: { insideTest: false, testsEntered: 2 },
    holdsReportRead: true,
  })
  const preparation = rejectionOf(harness.run.prepare())
  await within(harness.reportReadBegun, 5_000)

  // Act
  const refusalWhileReportIsRead = harness.run.reportRefusal
  harness.finishReportRead()
  const failure = await within(preparation, 5_000)

  // Assert
  assert.equal(
    refusalWhileReportIsRead,
    "Bun had entered 2 tests of packages/app/test/slug.test.ts when declared stop 1 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test.",
  )
  assert.equal(harness.run.reportRefusal, undefined)
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 2, resumed: true },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.source-stopped'), [])
  assert.equal(
    messageOf(failure),
    "Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. On Bun, a declared stop counts only while the cited test runs, from the test file's beforeEach hooks to its afterEach hooks, a bunfig.toml test preload's afterEach hooks included and its beforeEach hooks not; this stop paused only outside it (in a beforeAll or afterAll hook of the test file or of a describe, in a beforeEach hook of a bunfig.toml test preload, or in the work of a timer that the running test did not set, for example), so no such pause was kept as the test's observation: declare a line the test itself runs. See codebook://help/node-test.",
  )
})

// Value: protects=/gstack-ship pass 3 outside-withdrawal-lost-on-recovery at its source: a Bun pause at a declared stop outside the cited test's window after Bun had entered a second test (an afterAll hook reached the line twice once both matched tests ran) journals the run's withdrawal for the history at once, as one node-test.stops-unattributed event with the run's sentence and the run's time, though Codebook resumes those pauses and captures no stop after them, and Bun's report then confirms the cited test; fails_when=only a stop captured after the withdrawal carries it into the journal, so a stop captured before such a pause stays citable until the seal, and for good when the window closes first; why_new=pass 2 journaled the withdrawal only with the stops captured after it, and its test of this pause (above) claimed no journal entry; seam=none; no_claim=the service writing the event into the history's journal and the store reading it (nodeTestBunReportRefusal, nodeTestHistoryUnattributedStops tests)
test('a hook pause after Bun entered a second test journals the run’s withdrawal for the history at once, though no stop is captured after it', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'afterAll',
    outsidePauses: 2,
    windowAnswer: { insideTest: false, testsEntered: 2 },
  })

  // Act
  await rejectionOf(harness.run.prepare())

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.stops-unattributed'), [
    {
      type: 'node-test.stops-unattributed',
      detail: {
        reason:
          "Bun had entered 2 tests of packages/app/test/slug.test.ts when declared stop 1 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test.",
        elapsedMs: 10,
      },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.source-stopped'), [])
})

// Value: protects=/gstack-ship pass 3 at its source for the other run-time withdrawal: a pause at a Bun test's declared stop whose test window the bootstrap does not answer journals the run's withdrawal for the history as node-test.stops-unattributed, with the unread window's sentence and the run's time, as soon as the run sees it, before the stop it captures at that pause; fails_when=only the captured stop carries the withdrawal into the journal, so a capture that fails after that pause (a cited source changed, the session ended) leaves the run's earlier stops citable in its journal; why_new=pass 2 journaled the withdrawal only with the stops captured after it; seam=none; no_claim=the service and the store (nodeTestBunReportRefusal, nodeTestHistoryUnattributedStops tests)
test('a pause whose Bun test window is not answered journals the run’s withdrawal for the history before its stop is captured', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    windowAnswer: null,
  })

  // Act
  await within(harness.run.prepare(), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.stops-unattributed'), [
    {
      type: 'node-test.stops-unattributed',
      detail: {
        reason:
          "Codebook could not read whether the cited test of packages/app/test/slug.test.ts was running when declared stop 1 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.",
        elapsedMs: 10,
      },
    },
  ])
  assert.deepEqual(
    harness.events
      .map((event) => event.type)
      .filter(
        (type) =>
          type === 'node-test.stops-unattributed' ||
          type === 'node-test.source-stopped',
      ),
    ['node-test.stops-unattributed', 'node-test.source-stopped'],
  )
})

// Value: protects=/gstack-ship pass 3 report-refusal-only-in-memory at its source: a Bun run whose report, read at the test's end, refuses the cited test (two tests matched its pattern) journals the report's sentence for the history as node-test.stops-unattributed when the read ends, stamped with the time of the test's exit, the time its result carries, and before its node-test.result event, so a journal interrupted before the seal still refuses the stop the run captured; fails_when=the report's refusal lives only in the run's memory until the seal (a failed cleanup or a closed window then leaves a recoverable journal whose stop reads as the cited test's), or is stamped after the result's time, so the history's journal refuses the result the service writes after it as time moving backward; why_new=the report's refusal reached the history only with the seal; seam=none (the test process's clock moves on at each read); no_claim=the service writing the event and the store reading it (nodeTestBunReportRefusal, nodeTestHistoryUnattributedStops tests)
test('a Bun run whose report refuses the cited test at its end journals the report’s sentence for the history before its result, at the result’s time', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    exitCodeAtEnd: 1,
    clockAdvancesMs: 5,
    reportProblem: new Error(
      'The title pattern matched 2 tests in packages/app/test/slug.test.ts: ["slug","joins lowercase words"], ["slug joins","lowercase words"]; Codebook requires exactly the cited test.',
    ),
  })
  await harness.run.prepare()

  // Act
  await harness.run.complete()
  await harness.run.stop()

  // Assert
  const resultTimes = eventsOf(harness.events, 'node-test.result').map(
    (event) => Reflect.get(Object(event.detail), 'elapsedMs'),
  )
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stops-unattributed').map((event) => ({
      reason: Reflect.get(Object(event.detail), 'reason'),
      elapsedMs: Reflect.get(Object(event.detail), 'elapsedMs'),
    })),
    [
      {
        reason:
          'The title pattern matched 2 tests in packages/app/test/slug.test.ts: ["slug","joins lowercase words"], ["slug joins","lowercase words"]; Codebook requires exactly the cited test.',
        elapsedMs: resultTimes[0],
      },
    ],
  )
  assert.deepEqual(
    harness.events
      .map((event) => event.type)
      .filter(
        (type) =>
          type === 'node-test.stops-unattributed' ||
          type === 'node-test.result',
      ),
    ['node-test.stops-unattributed', 'node-test.result'],
  )
})

// Value: protects=/gstack-ship pass 3 report-refusal-only-in-memory after an early exit: a Bun run whose test exits after its first stop, before its second, under a refusing report journals the report's sentence for the history as node-test.stops-unattributed when the read ends, so the first stop is no citable observation in a journal interrupted before the seal; fails_when=only the final continuation's report read journals its refusal, so the stop of a run that ended early under the same report stays citable once its window closed before the seal; why_new=the report's refusal reached the history only with the seal; seam=none; no_claim=the early-exit sentence itself (the zero-match test above)
test('a Bun run that exits before its second stop under a refusing report journals the report’s sentence for the history', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    declaresSecondStop: true,
    exitsBeforeSecondStop: 1,
    reportProblem: new Error(
      'Bun ran a different test instead of the cited test: ["slug joins","lowercase words"].',
    ),
  })
  await within(harness.run.prepare(), 5_000)

  // Act
  await rejectionOf(harness.run.advance())

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.stops-unattributed'), [
    {
      type: 'node-test.stops-unattributed',
      detail: {
        reason:
          'Bun ran a different test instead of the cited test: ["slug joins","lowercase words"].',
        elapsedMs: 10,
      },
    },
  ])
})

// Value: protects=a read of a Bun test's window that the paused test never answers ends at its own bound, and the pause is then captured as the stop with node-test.test-window-unconfirmed naming the timeout, its window unconfirmed: the run attributes its stops to no test (/gstack-ship pass 2 outside voice: a timed-out read can no longer turn a hook's pause into the cited test's observation); fails_when=the read waits for its answer without a bound, so a Bun that does not answer while paused holds the stop for good, the timeout drops the stop, or the timed-out read leaves the stop citable as the cited test's; why_new=this pass 1 test expected the unanswered read to leave the stop citable, the defect the outside voice found, so it now expects the withdrawal; seam=none; no_claim=the bound's production length (BUN_TEST_WINDOW_READ_TIMEOUT_MS, 2 s)
test('a read of a Bun test’s window that gets no answer ends at its bound, and the pause is captured with the run’s stops attributed to no test', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    windowReadUnanswered: true,
    windowReadBoundMs: 200,
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  const refusalAtPause = harness.run.reportRefusal
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.equal(stop.index, 0)
  assert.equal(
    refusalAtPause,
    "Codebook could not read whether the cited test of packages/app/test/slug.test.ts was running when declared stop 1 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.",
  )
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.test-window-unconfirmed'),
    [
      {
        type: 'node-test.test-window-unconfirmed',
        detail: {
          index: 0,
          reason: "Timed out waiting for the cited test's window",
        },
      },
    ],
  )
})

// Value: protects=p2/outside-voice#7: a pause the run's own first-stop breakpoint alone makes once the debugger verified it, while the hold still keeps the tests waiting (a timer the loaded test file set runs the stop's line), is not taken for the learner's: Codebook releases the hold at it and resumes it, journals node-test.stop-outside-test with no test entered, reports no learner pause, and captures the stop where the cited test reaches it; fails_when=the wait before the release takes every pause for the learner's, so it reports this one as node-test.learner-paused and waits for a Continue nobody has a reason to press, and the run never reaches its first stop although the learner set no breakpoint; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice): the arming-pause test pauses the test at a learner's breakpoint in another file, and no harness pause hit the run's own breakpoint before the release; why_changed=Cycle 0157 review round (OCR delegate 2, R2-2): the hold is released while that pause holds the test, before the Continue, since a timer with a short interval leaves no moment without a pause; seam=none; no_claim=whether a real Bun runs a loaded file's timers while its tests are held, or which hit ids js-debug names for such a pause
test('a pause the run’s own first stop makes while a Bun test’s tests are held is resumed as outside the cited test, and the test still reaches that stop', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that waits for good fails at its assertions below, not as an unhandled rejection.
  preparation.catch(() => undefined)

  // Act
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: true },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.deepEqual(
    harness.calls.filter((call) => call !== 'hold-asked'),
    [
      'hold-reached',
      'arm',
      'bound',
      'release',
      'continue',
      'stop-debugging',
      'stop-debugging',
      'close',
    ],
  )
})

// Value: protects=p3/red-team#1 before the release: a timer that runs a Bun test's first stop 20 times while its tests are held (a loop in its callback) journals the arrival of its first pause only: Codebook releases the hold at the first and resumes each as outside the cited test, a pause it resumes as a repeat of the journaled node-test.stop-outside-test record keeps no node-test.dap-stopped of its own, and the stop is captured once the timer's callback ended; fails_when=each repeated pause of that callback journals its own node-test.dap-stopped, so a timer that runs the line in a loop spends the events the service keeps (a run's first 10,000) and pushes the learner's later events out; why_new=the harness's timer ran the stop's line once; seam=none; no_claim=whether a real Bun runs a loaded file's timers while its tests are held
test('a timer that runs a Bun test’s first stop 20 times while its tests are held journals only its first pause’s arrival, and the stop is captured after the release', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    heldPauses: 20,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that waits for good fails at its assertions below, not as an unhandled rejection.
  preparation.catch(() => undefined)

  // Act
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  // The timer's first pause and the stop's pause keep their arrival; the timer's 19 repeats keep none.
  assert.equal(eventsOf(harness.events, 'node-test.dap-stopped').length, 2)
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: true },
    },
  ])
  assert.equal(harness.calls.filter((call) => call === 'continue').length, 20)
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=OCR delegate 2, R2-2: a Bun test whose file set a timer that runs the first declared stop's line at a short interval, so that a pause of the run's own breakpoint follows each Continue at once, is released at the first such pause and reaches its stop; fails_when=the run resumes such a pause and waits for a look at which no pause holds the test, which never comes, so the hold is never released and the run ends at its ten-minute deadline without a word about the timer; no_claim=that a release evaluated at a pause starts the test only once the paused callback ended (bunTestOutsideWork.test.ts).
test('a timer that pauses a Bun test at its first stop again right after each Continue does not keep the test from its release', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    heldPausesUntilRelease: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that waits for good fails at its assertions below, not as an unhandled rejection.
  preparation.catch(() => undefined)

  // Act
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: true },
    },
  ])
})

// Value: protects=the pause a Bun test is released at is never taken for its stop, also when its test window cannot be read (the bootstrap keeps none): it began while the hold kept every test waiting, so Codebook resumes it, and the stop is captured at the test's own pause, with the run's stops attributed to no test because that pause's window cannot be read; fails_when=the pause before the release is judged by its window like one after it, so an unread window makes a timer's values the run's first stop; no_claim=why the window cannot be read (bunTestOutsideWork.test.ts).
test('the pause a Bun test is released at is resumed, not captured, also when its test window cannot be read', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    windowAnswer: null,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that waits for good fails at its assertions below, not as an unhandled rejection.
  preparation.catch(() => undefined)

  // Act
  const stop = await within(preparation, 5_000)
  const refusal = harness.run.reportRefusal
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    ['release', 'continue'],
  )
  // Only the test's own pause is read, and its window is the one that cannot be.
  assert.deepEqual(harness.windowReads, [null])
  assert.equal(
    refusal,
    "Codebook could not read whether the cited test of packages/app/test/slug.test.ts was running when declared stop 1 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.",
  )
})

// Value: protects=F2-G (Cycle 0157 /gstack-ship pass 1, outside voice, Codex structured P2), narrowed by R2 (pass 3): a pause of the run's own first stop before a Bun test's release whose release a test file saved with other content then refuses journals no node-test.stop-outside-test at all, since a run that ends while the pause still holds the test journals no record of it, neither resumed true nor resumed false: the run ends with the plan-changed refusal, sends no Continue and releases nothing; fails_when=the hold's wait journals resumed true as soon as it tells the pause apart, before the test file's hash, the stop's binding and the editor's text are compared, so the events claim a resume that Codebook never sent, or the refused run journals resumed false for a pause that still held the test when it ended; why_new=every harness release at the run's own pause went through, so no test read the record of a refused one; seam=none; no_claim=whether a real Bun runs a loaded file's timers while its tests are held, or a Stop at that pause (the docs' other case, read from the code)
test('a Bun test whose file is saved while the run’s own first-stop pause holds it before the release journals no resume of that pause', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    testFileSavedWhileHeldPauseHolds: SAVED_TEST_TEXT,
  })

  // Act
  const failure = await within(rejectionOf(harness.run.prepare()), 5_000)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(
    { code: failure.code, message: failure.message },
    {
      code: 'INVALID_CONFIGURATION',
      message:
        "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the test file now has SHA-256 0c6261e6e421a9ea48bc2e8b773c968fad6f4a18ff6b90bed911fbd209c69509, not its testHash abb81d732cb4681c9e7d9810610cbaf7b300e860d97edf37780d961ea6ae5d19); start the test again.",
    },
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [])
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    [],
  )
})

// Value: protects=F2-G (Cycle 0157 /gstack-ship pass 1, native adversarial Low): the pause a Bun test was released at, which the learner continues while the run reads its stack, gets one node-test.stop-outside-test, with resumed false, and no Continue from Codebook, and the stop is captured at the test's own pause; fails_when=the hold's wait journals resumed true for the pause when it tells it apart and the capture journals resumed false for the same pause, so the events say both that Codebook resumed it and that it did not; why_new=no harness learner continued the pause the test was released at; seam=none; no_claim=how soon a real learner can continue that pause
test('the pause a Bun test was released at that the learner continues while its stack is read journals one record that Codebook did not resume it', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    learnerContinuesReleasedPauseWhileStackIsRead: true,
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: false },
    },
  ])
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    ['release'],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=R3's rule in the order of pass 2's first B2 test (Cycle 0157 /gstack-ship pass 3, native adversarial review): a stack read of the run's own first-stop pause before a Bun test's release that the adapter answers once it accepted the learner's Continue of that pause tells the pause apart from nothing, since the answer may describe a later pause on its thread: the run journals no node-test.stop-outside-test and no node-test.learner-paused for it, sends no Continue, releases the hold once no pause holds the test and captures the stop at the test's own pause; fails_when=the hold's wait judges the pause by an answer that came once the pause no longer held its session as read, and journals and counts what that answer shows, while the stop's wait discards such answers since pass 2; why_new=pass 2's test of this order asserted one record with resumed false, which came from that answer (B2's record before the release stays pinned by the next test); seam=none; no_claim=whether js-debug answers a stack read sent before a Continue with the frames of the pause it was sent for or of a later one
test('an own first-stop pause before a Bun test’s release that the learner continues while its stack is read journals no record of it, and the hold is released once no pause holds the test', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    learnerContinuesHeldPauseWhileStackIsRead: true,
  })

  // Act
  const outcome = await within(stopOrFailureOf(harness.run.prepare()), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    ['release'],
  )
  assert.deepEqual(outcome, { stop: { index: 0, line: 3, column: 3 } })
})

// Value: protects=B2's record before the release (Cycle 0157 /gstack-ship pass 2, red team path 1), kept tested once R3 (pass 3) stopped telling a pause apart by a stack answer that came after the learner's Continue: a pause of the run's own first stop before a Bun test's release that the hold's wait told apart as the run's own, and that the learner continues while the run compares the test file right before the release, journals one node-test.stop-outside-test, with resumed false, before the release; Codebook sends no Continue and captures the stop at the test's own pause; fails_when=the record of the run's own pause waits for the stop's wait to examine it, which never happens once the learner continued it before the release, so the run counts a stop that paused outside the cited test (an early exit names it) while its events show none; why_new=pass 2's test of this record continued the pause while its stack was read, an order in which R3 tells the pause apart from nothing (a guard: 387d9270 already journals this record); seam=none; no_claim=how long a real comparison of the test file takes
test('an own first-stop pause before a Bun test’s release that the learner continues while the test file is compared journals one record before the release that Codebook did not resume it', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    learnerContinuesHeldPauseWhileTestFileIsCompared: true,
  })

  // Act
  const outcome = await within(stopOrFailureOf(harness.run.prepare()), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  // Journaled before the release, as the pause it records came before it.
  assert.deepEqual(
    harness.events
      .map(({ type }) => type)
      .filter(
        (type) =>
          type === 'node-test.stop-outside-test' ||
          type === 'node-test.bun-hold-released',
      ),
    ['node-test.stop-outside-test', 'node-test.bun-hold-released'],
  )
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    ['release'],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.deepEqual(outcome, { stop: { index: 0, line: 3, column: 3 } })
})

// Value: protects=B2 (Cycle 0157 /gstack-ship pass 2, outside voice; red team path 2; state-machines specialist, cell own-alone x learner-continue-before-capture-look): the pause a Bun test is released at, which the learner continues as soon as the release reached the test process, while the test runs on into the cited test and pauses at the first stop before the run reads the release's answer, journals one node-test.stop-outside-test with resumed false; Codebook sends no Continue and captures the stop at the test's own pause; fails_when=only the stop's wait's look at the released pause journals its record, and that wait's first look examines only the newer pause, so the events show no record of the pause the test was released at; why_new=no harness learner continued the released pause before the release's answer; seam=none; no_claim=how often a real release's answer comes after the learner's Continue and the test's next pause
test('the pause a Bun test is released at that the learner continues before the release’s answer journals one record that Codebook did not resume it', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    learnerContinuesReleasedPauseBeforeReleaseAnswer: 'stop-pauses-first',
  })

  // Act
  const outcome = await within(stopOrFailureOf(harness.run.prepare()), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    ['release'],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.deepEqual(outcome, { stop: { index: 0, line: 3, column: 3 } })
})

// Value: protects=B2 (Cycle 0157 /gstack-ship pass 2, red team path 2: the stop's wait breaks on a pause that no longer holds the test): the pause a Bun test is released at, which the learner continues before the run reads the release's answer, while the test still runs when the stop's wait first looks and pauses at the first stop only later, journals one node-test.stop-outside-test with resumed false; Codebook sends no Continue and captures the stop at the test's own pause; fails_when=the stop's wait passes over a released pause that no longer holds the test without journaling it, so the events show no record of it; why_new=the sibling test's newer pause replaced the released pause before the wait's first look, which is the other way the wait passed it over; seam=none; no_claim=how long a real test runs between the learner's Continue and its next pause
test('the pause a Bun test is released at that the learner continues before the release’s answer journals one record also when the test still runs at the first look for its stop', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    learnerContinuesReleasedPauseBeforeReleaseAnswer: 'test-runs-on',
  })

  // Act
  const outcome = await within(stopOrFailureOf(harness.run.prepare()), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    ['release'],
  )
  assert.deepEqual(outcome, { stop: { index: 0, line: 3, column: 3 } })
})

// Value: protects=B2's once in every order (Cycle 0157 /gstack-ship pass 2, outside voice): the pause a Bun test was released at, whose stack the run reads while the learner's Continue of it waits for the adapter's answer, which then refuses it, journals one node-test.stop-outside-test, with resumed true, once Codebook resumes it after the refusal, and the stop is captured at the test's own pause; fails_when=the look at which the learner's Continue still waited journals resumed false, and the look after the refusal journals resumed true too, so the events say both that Codebook resumed the pause and that it did not; why_new=no harness Continue of the released pause was refused; seam=none; no_claim=when js-debug refuses a Continue of a paused Bun thread
test('the pause a Bun test was released at whose stack is read while the learner’s Continue of it waits for its refusal journals one record that Codebook resumed it', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    learnerContinueOfReleasedPauseRefusedWhileStackIsRead: true,
  })

  // Act
  const outcome = await within(stopOrFailureOf(harness.run.prepare()), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: true }],
  )
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    ['release', 'continue'],
  )
  assert.deepEqual(outcome, { stop: { index: 0, line: 3, column: 3 } })
})

// Value: protects=B3 (Cycle 0157 /gstack-ship pass 2, Codex structured review, P1): a stack read of the pause a Bun test was released at, which the adapter refuses because the learner continued that pause while the run read it (the thread runs), ends nothing: the next look examines the test's own pause at the first stop, which is captured, the released pause journals one node-test.stop-outside-test with resumed false, and Codebook sends no Continue; fails_when=the read's rejection escapes the stop's wait and ends the run before the cited test reaches its stop; why_new=the race test of /gstack-ship pass 1 answered that read; seam=none; no_claim=which words js-debug refuses a stack read of a running thread with
test('a stack read of the pause a Bun test was released at that the adapter refuses after the learner’s Continue ends nothing, and the stop is captured at the test’s own pause', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    releasedPauseStackReadAfterLearnerContinue: 'refused',
  })

  // Act
  const outcome = await within(stopOrFailureOf(harness.run.prepare()), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(outcome, { stop: { index: 0, line: 3, column: 3 } })
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    ['release'],
  )
})

// Value: protects=B3's other half (Cycle 0157 /gstack-ship pass 2, Codex structured review): a stack read of the pause a Bun test was released at that the adapter answers once the learner continued that pause and the timer's call of slugify paused at their own breakpoint on line 4 judges nothing with the released pause's breakpoint ids: the next look reports the learner's pause as node-test.learner-paused at 4:3, the released pause journals one node-test.stop-outside-test with resumed false, Codebook sends no Continue, and the stop is captured once the learner continued; fails_when=the look judges the later pause's frames with the released pause's hit ids, which name only the run's own breakpoint, and ends the run with "Native Node debugger stopped at 4:3 instead of declared 3:3."; why_new=the harness's stale stack reads answered frames at the stop's place; seam=none; no_claim=whether js-debug answers a stack read sent before a Continue with the frames of the pause after it
test('a stack read of the pause a Bun test was released at that the adapter answers once the learner continued to their own breakpoint ends nothing, and that breakpoint’s pause stays theirs', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    releasedPauseStackReadAfterLearnerContinue: 'learner-breakpoint',
  })
  const preparation = stopOrFailureOf(harness.run.prepare())
  let prepared = false
  void preparation.then(() => {
    prepared = true
  })
  // Bounded either way: a run that ends at the stale read never reports the learner's pause.
  await waitUntil(
    () =>
      prepared ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or the end of its preparation',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const outcome = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(outcome, { stop: { index: 0, line: 3, column: 3 } })
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.learner-paused').map(
      ({ detail }) => detail,
    ),
    [
      {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 4,
        column: 3,
        reason: 'breakpoint',
      },
    ],
  )
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    ['release'],
  )
})

// Value: protects=R3 (Cycle 0157 /gstack-ship pass 3, native adversarial review, Low): a stack read of the learner's own pause before a Bun test's release that the adapter answers once the learner continued that pause and the timer's call of slugify paused at the run's own breakpoint at the first stop's place tells the learner's pause apart from nothing: the run journals no node-test.stop-outside-test and no node-test.learner-paused for it and does not count it as a stop that paused outside the cited test, so the test's exit after the release ends the run with the load-time sentence, and Codebook releases the hold once no pause holds the test; fails_when=the hold's wait judges the learner's pause with the later pause's frame, journals it as node-test.stop-outside-test and node-test.learner-paused at 3:3 and counts it, so the early exit says that the stop paused only outside the cited test; why_new=every harness stack read before the release was answered with the frames of the pause it was sent for, or of that pause after the learner's Continue; seam=none; no_claim=whether js-debug answers a stack read sent before a Continue with the frames of the pause after it, or how soon a real learner continues two pauses
test('a stack answer that comes for a later pause before a Bun test’s release journals and counts nothing for the learner’s pause it was read for', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    learnerPausesWhileArming: {},
    armingPauseStackReadAfterLearnerContinue: true,
    exitsAfterRelease: 0,
  })

  // Act
  const failure = await within(rejectionOf(harness.run.prepare()), 5_000)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(
    failure.message,
    'Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. On Bun, Codebook arms a declared stop once the test file has loaded, so a line that runs only while a file loads (module top level, describe callbacks, bunfig.toml preloads) is never reached: declare a line the test itself runs. See codebook://help/node-test.',
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    ['release'],
  )
})

// Value: protects=a learner's pause that begins while the run compares the test file right before the release keeps the hold: Codebook reports it as the learner's and releases the test only once the learner continued; fails_when=the run releases the hold once the file was compared although a pause began meanwhile, so the test runs to its stop from under the learner's pause, or the file the learner saves during that pause is never compared; no_claim=how long the real comparison takes.
test('a learner’s pause that begins while a Bun test’s file is compared right before the release keeps the hold until the learner continues', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    learnerPausesWhileTestFileIsCompared: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that releases the test under the pause never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('release') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a release the run sends',
    5_000,
  )
  const releasedUnderThePause = harness.calls.includes('release')

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(releasedUnderThePause, false)
  assert.equal(harness.calls.includes('release'), true)
  assert.equal(harness.calls.includes('continue'), false)
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=p2/outside-voice#7's limit: a pause at the first stop's place before a Bun test's release that the learner's own breakpoint made beside the run's stays the learner's, as such a pause in a beforeAll hook does: Codebook resumes nothing, journals node-test.stop-outside-test as not resumed and node-test.learner-paused with its place, and once the learner continued, the hold is released and the stop captured; fails_when=Codebook resumes a pause the learner's breakpoint holds (the learner loses it), or journals no node-test.stop-outside-test for a pause at a declared stop outside the cited test, which the README says the run's events show; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice): no harness pause at the stop's place came before the release; seam=none; no_claim=how js-debug names the hit ids of two breakpoints at one place
test('a pause at a Bun test’s first stop before its release that the learner’s breakpoint made too stays the learner’s', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: { namesLearnerBreakpoint: true },
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: false },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'breakpoint',
      },
    },
  ])
  assert.equal(harness.calls.includes('continue'), false)
})

// Value: protects=the state-machines specialist's untested cell learner-made x release-refused (Cycle 0157 /gstack-ship pass 2): a pause at a Bun test's first stop before its release that the learner's breakpoint made beside the run's, while which the learner saves the test file with other content, journals one node-test.stop-outside-test with resumed false and node-test.learner-paused, and once the learner continued, the run is refused as a changed plan, sends no Continue and never releases the hold; fails_when=the learner's Continue lets the run release the hold without comparing the test file again, so Bun runs a test whose hash the history does not name, or the refusal drops the pause's record; why_new=the saved-file tests covered a learner's pause elsewhere (while the stop is armed) and the run's own pause at the stop, never a learner's pause at the stop (a guard: 9ade2276 already settles this cell so); seam=none; no_claim=how js-debug names the hit ids of two breakpoints at one place
test('a test file saved while a pause the learner’s breakpoint made at a Bun test’s first stop holds it before the release refuses the run after their Continue, and the hold is never released', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: { namesLearnerBreakpoint: true },
  })
  const preparation = rejectionOf(harness.run.prepare())
  // Observed at once, so a run that is released after all fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  await writeFile(harness.testFile, SAVED_TEST_TEXT)
  harness.learnerContinues()
  const failure = await within(preparation, 5_000)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(
    { code: failure.code, message: failure.message },
    {
      code: 'INVALID_CONFIGURATION',
      message:
        "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the test file now has SHA-256 0c6261e6e421a9ea48bc2e8b773c968fad6f4a18ff6b90bed911fbd209c69509, not its testHash abb81d732cb4681c9e7d9810610cbaf7b300e860d97edf37780d961ea6ae5d19); start the test again.",
    },
  )
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.stop-outside-test').map(
      ({ detail }) => detail,
    ),
    [{ index: 0, testsEntered: 0, resumed: false }],
  )
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.learner-paused').map(
      ({ detail }) => detail,
    ),
    [
      {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'breakpoint',
      },
    ],
  )
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    [],
  )
})

// Value: protects=p3/adversarial-native#3: a pause of the run's own first stop before a Bun test's release whose first stack read fails while the pause still holds the test (an adapter error) is read again at the next look, told apart then and resumed by Codebook: node-test.stop-outside-test with resumed true, no learner pause, and the stop is captured once the hold is released; fails_when=the failed read is taken for a pause continued meanwhile and cached as the learner's for good, so Codebook never resumes its own pause, reports nothing, and the run holds without a budget until its deadline while nothing tells the agent that a Continue is needed; why_new=every harness read of a held pause's stack was answered; seam=none; no_claim=which errors js-debug answers for a stack read of a paused thread, and a read that fails at every look (the run then holds until its deadline, as before)
test('a pause of the run’s own first stop before a Bun test’s release whose stack read fails once is read again and resumed, and the test reaches that stop', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    firstStackReadFails: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that waits for good fails at its assertions below, not as an unhandled rejection.
  preparation.catch(() => undefined)

  // Act
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: true },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=p3/specialist-batched#1 (state machines, untested cell held-idless-no-learner-breakpoint): a pause that names no hit id, which the run's own first stop makes before a Bun test's release (a timer the loaded file set runs the stop's line, and js-debug drops the hit ids of a Bun module's first pause, Cycle 0152 N0) while no breakpoint of the learner is listed, is resumed by Codebook as outside the cited test: node-test.stop-outside-test with no test entered and resumed true, no learner pause, and the stop is captured once the hold is released; fails_when=an id-less pause before the release is taken for the learner's, so the run waits for good for a Continue nobody has a reason to press, or it is captured although the hold keeps every test waiting; why_new=the harness's pause before the release always named the run's own breakpoint, so no test let classifyHoldPause judge an id-less one by its place (a guard: the reviewed head already settles this cell so, not a red test); seam=none; no_claim=whether a real Bun runs a loaded file's timers while its tests are held, or which hit ids js-debug names then
test('an id-less pause the run’s own first stop makes before a Bun test’s release is resumed as outside the cited test, and the stop is captured after the release', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    pauseWithoutIds: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that waits for good fails at its assertions below, not as an unhandled rejection.
  preparation.catch(() => undefined)

  // Act
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: true },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.deepEqual(
    harness.calls.filter((call) => call !== 'hold-asked'),
    [
      'hold-reached',
      'arm',
      'bound',
      'release',
      'continue',
      'stop-debugging',
      'stop-debugging',
      'close',
    ],
  )
})

// Value: protects=p3/specialist-batched#2 (state machines, untested cell held-idless-learner-breakpoint-on-line): a pause that names no hit id at a Bun test's first stop before its release, while the learner's breakpoint lies on the stop's line, stays the learner's: Codebook sends no Continue, journals node-test.stop-outside-test with resumed false and node-test.learner-paused with its place, and once the learner continued, the hold is released and the stop captured; fails_when=an id-less pause before the release counts as the owned breakpoint's alone whatever breakpoint of the learner lies on the line, so Codebook resumes the learner's pause and the learner loses it; why_new=only the twin after the release had tests (an id-less pause in an afterAll hook), and the harness's pause before the release always named hit ids (a guard: the reviewed head already settles this cell so, not a red test); seam=none; no_claim=how js-debug names a Bun pause that two breakpoints on one line made
test('an id-less pause at a Bun test’s first stop before its release stays the learner’s while their breakpoint lies on the stop’s line', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    pauseWithoutIds: true,
    learnerBreakpointOnStopLine: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that resumes the learner's pause never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(harness.calls.includes('continue'), false)
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: false },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'breakpoint',
      },
    },
  ])
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=p3/specialist-batched#2 through a link: in a workspace the learner opened through a symbolic link, the learner's breakpoint on a Bun stop's line, which the editor names by the link's path, keeps an id-less pause at the first stop before the test's release the learner's: Codebook sends no Continue, journals node-test.stop-outside-test with resumed false and node-test.learner-paused, and the stop is captured once the learner continued; fails_when=the learner's breakpoint is told from the stop's file by its spelling before the release, so the link's path never matches the real path the run resolved and Codebook resumes the learner's pause as its own breakpoint's alone; why_new=the symlinked-workspace tests paused after the release only (a guard: the reviewed head already settles this cell so, not a red test); seam=none; no_claim=Windows, where a folder link needs a privilege
test(
  'a learner’s breakpoint that the editor names through a symlinked workspace keeps an id-less pause at a Bun test’s first stop before its release the learner’s',
  // A folder symlink needs a privilege Windows grants only to administrators or in developer mode.
  { skip: process.platform === 'win32' },
  async (t) => {
    // Arrange
    const harness = await bunRunHarness(t, {
      bindsAfterMs: 0,
      firstStopRunsWhileHeld: {},
      pauseWithoutIds: true,
      learnerBreakpointOnStopLine: true,
      learnerBreakpointSpelling: 'through-link',
    })
    const preparation = harness.run.prepare()
    // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
    preparation.catch(() => undefined)
    // Bounded either way: a run that resumes the learner's pause never reports it.
    await waitUntil(
      () =>
        harness.calls.includes('continue') ||
        harness.events.some(
          (event) => event.type === 'node-test.learner-paused',
        ),
      'the learner pause the run reports, or a Continue the run sends',
      5_000,
    )

    // Act
    harness.learnerContinues()
    const stop = await within(preparation, 5_000)
    await harness.run.stop()

    // Assert
    assert.equal(harness.calls.includes('continue'), false)
    assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
      {
        type: 'node-test.stop-outside-test',
        detail: { index: 0, testsEntered: 0, resumed: false },
      },
    ])
    assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
      {
        type: 'node-test.learner-paused',
        detail: {
          index: 0,
          path: 'packages/app/src/slug.ts',
          line: 3,
          column: 3,
          reason: 'breakpoint',
        },
      },
    ])
    assert.ok(typeof stop === 'object', 'the run reached its first stop')
    assert.deepEqual(
      { index: stop.index, line: stop.frame.line, column: stop.frame.column },
      { index: 0, line: 3, column: 3 },
    )
  },
)

// Value: protects=p3/specialist-batched#3 (state machines, untested cell held-not-breakpoint-reason): a learner's step that lands on a Bun test's first stop while the hold keeps the tests waiting stays the learner's: Codebook sends no Continue, journals node-test.stop-outside-test with resumed false and node-test.learner-paused with the step's reason, and once the learner continued, the hold is released and the stop captured; fails_when=a pause at the stop's place before the release that no breakpoint made counts as the owned breakpoint's alone, so Codebook resumes the learner's step and the learner loses it; why_new=only the twin after the release (a step in a beforeAll hook) had a test, and the harness's pause before the release was always a breakpoint's (a guard: the reviewed head already settles this cell so, not a red test); seam=none; no_claim=what reason js-debug gives a Bun pause made by the Pause button
test('a learner’s step onto a Bun test’s first stop before its release stays the learner’s, and the stop is captured after the release', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    heldPauseReason: 'step',
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that resumes the learner's step never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(harness.calls.includes('continue'), false)
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: false },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'step',
      },
    },
  ])
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=F2-N (Cycle 0157 /gstack-ship pass 1, state-machines specialist, untested cell learner-step-as-breakpoint x release): a learner's step that lands on a Bun test's first stop while the hold keeps the tests waiting, which the adapter reports as the run's own breakpoint's pause, naming its id alone, stays the learner's: Codebook sends no Continue, journals node-test.stop-outside-test with resumed false and node-test.learner-paused with the breakpoint reason, releases the hold only after the learner's Continue, and captures the stop then; fails_when=the hold's wait takes a pause that names the run's breakpoint alone for its own whatever step led to it, so Codebook releases the test at the learner's step and resumes it under them; why_new=the step check before the release was tested only through a pause with the step reason, and after the release only (a guard: 7ba2b0f3 already settles this cell so, not a red test); seam=none; no_claim=how js-debug reports a step that lands on a breakpoint while Bun's tests are held
test('a learner’s step that lands on the run’s own breakpoint at a Bun test’s first stop before its release stays the learner’s, and the hold is released only after their Continue', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    firstStopRunsWhileHeld: {},
    learnerStepsToHeldPause: true,
  })
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  // Bounded either way: a run that resumes the learner's step never reports it.
  await waitUntil(
    () =>
      harness.calls.includes('continue') ||
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports, or a Continue the run sends',
    5_000,
  )
  const releasedBeforeTheLearnerContinued = harness.calls.includes('release')

  // Act
  harness.learnerContinues()
  const stop = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(releasedBeforeTheLearnerContinued, false)
  assert.deepEqual(
    harness.calls.filter((call) => call === 'release' || call === 'continue'),
    ['release'],
  )
  assert.deepEqual(eventsOf(harness.events, 'node-test.stop-outside-test'), [
    {
      type: 'node-test.stop-outside-test',
      detail: { index: 0, testsEntered: 0, resumed: false },
    },
  ])
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/slug.ts',
        line: 3,
        column: 3,
        reason: 'breakpoint',
      },
    },
  ])
  assert.ok(typeof stop === 'object', 'the run reached its first stop')
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=extension/src/ownedNodeTestRun.ts:693:first-stop-unverified-at-release: a Bun test's first stop whose verified binding the debugger withdraws while a learner's pause holds the test before the release is refused with the unbound-stop sentence once the learner continued, and the hold is never released, as a later stop is not resumed to on a withdrawn binding; fails_when=the run checks the first stop's binding only while it arms it, so after the learner's pause it releases the hold on a stop the debugger no longer verifies, and the test can run past it without the promised pause; why_new=Cycle 0156 /gstack-ship pass 2 (Codex structured review): the withdrawn-binding test covers a later stop's continuation, and no harness news came while the first stop waited for its release; seam=none; no_claim=why js-debug withdraws a binding
test('a Bun test’s first stop whose binding the debugger withdraws while a learner’s pause holds the test is refused as unbound, and the hold is never released', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    learnerPausesWhileArming: {},
  })
  const preparation = rejectionOf(harness.run.prepare())
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  harness.debuggerWithdrawsBinding()
  harness.learnerContinues()
  const failure = await within(preparation, 5_000)

  // Assert
  assert.equal(
    messageOf(failure),
    "Declared stop 1 at packages/app/src/slug.ts:3 did not bind on Bun: the debugger verified no breakpoint on that line once the test file had loaded, so the test was not run on. On Bun the first line a module can pause at (in a module that only declares functions, the first statement of its first function) holds the debugger's own module-entry breakpoint, and code that is not loaded yet (a module the test loads later) cannot be armed. Declare the stop on another line of the same function, or in code the test file loads, then start the test again with a new key.",
  )
  assert.equal(harness.calls.includes('release'), false)
  assert.equal(harness.calls.includes('close'), true)
})

// Value: protects=extension/src/utils/pausedSessions.ts:94:pending-continue-counted-resumed: a learner's Continue at their own pause before a Bun test's release that the adapter has not answered yet keeps the hold, the adapter's refusal of it leaves the pause holding the test, and only the learner's next Continue, which the adapter accepts, lets the run release the hold, so the test still reaches its first stop; fails_when=the wait before the release takes the Continue's request for the end of the pause, releases the hold while the adapter can still refuse it, and from then on counts the pause that still holds the test as the first stop's running time, ending the run with "Timed out waiting for checked Node source stop"; why_new=Cycle 0156 /gstack-ship pass 2 (Codex structured review): the harness answered every Continue of the learner at once, so no test left one unanswered before the release; seam=none; no_claim=how long js-debug takes to answer a Continue, or when it refuses one
test('a learner’s Continue the adapter has not answered keeps a Bun test’s hold, and after its refusal the test is released only at the next accepted Continue', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    // The budget bounds the attach too, so it leaves the attach room on a loaded machine.
    budgetMs: 1_000,
    learnerPausesWhileArming: {},
  })
  const preparation = harness.run.prepare().then(
    (stop) => ({ stop, failure: undefined }),
    (error: unknown) => ({ stop: undefined, failure: messageOf(error) }),
  )
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )

  // Act
  const refuseContinue = harness.learnerContinueAwaitingAnswer()
  // The run looks at the pause several times while the adapter has not answered.
  await delay(LOOKS_AT_A_HELD_PAUSE_MS)
  const releasedWhileUnanswered = harness.calls.includes('release')
  refuseContinue()
  await delay(HOLDS_A_REFUSED_PAUSE_MS)
  harness.learnerContinues()
  const outcome = await within(preparation, 5_000)
  await harness.run.stop()

  // Assert
  assert.equal(releasedWhileUnanswered, false)
  assert.ok(typeof outcome === 'object', 'the run settled')
  assert.equal(outcome.failure, undefined)
  assert.deepEqual(
    {
      index: outcome.stop?.index,
      line: outcome.stop?.frame.line,
      column: outcome.stop?.frame.column,
    },
    { index: 0, line: 3, column: 3 },
  )
})

// Value: protects=extension/src/ownedNodeTestRun.ts:656:chdir-after-bind: a Bun test whose process the binding confirmed in its working folder, and that then changed its folder before its file finished loading (an awaited initialization let the debugger bind first, then process.chdir() ran), is refused once it reached the hold with the sentence that names the cause and the folder, before any stop is armed or the hold released; fails_when=the folder is checked only when the debugger binds, so the test runs in another folder than the run's manifest names, with other relative paths; why_new=Cycle 0156 /gstack-ship pass 2 (Codex structured review): the folder tests change the folder before the binding's first read, and nothing read the folder again; seam=none; no_claim=how often a real test file changes its folder after the debugger bound (a race only a native run shows)
test('a Bun test whose process changed its working folder after the debugger bound is refused at its hold, naming that folder, before any stop is armed', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    changesFolderAfterBind: 'packages/app/test/fixtures',
  })

  // Act
  const failure = await within(rejectionOf(harness.run.prepare()), 5_000)

  // Assert
  assert.equal(
    messageOf(failure),
    "The Bun test's process changed its working folder while the test file loaded (process.chdir() in the test file, in a module it imports or in a bunfig.toml preload): it runs in packages/app/test/fixtures instead of its working folder packages/app, so Codebook cannot confirm that the debugger belongs to this run and did not run the test. Cite a test that keeps its working folder while its file loads, and start it with a new key.",
  )
  assert.deepEqual(harness.identityReads, [harness.workingFolder])
  assert.deepEqual(harness.folderReads, [
    join(harness.directory, 'packages', 'app', 'test', 'fixtures'),
  ])
  assert.equal(harness.calls.includes('arm'), false)
  assert.equal(harness.calls.includes('release'), false)
  assert.equal(harness.calls.includes('close'), true)
})

// Value: protects=extension/src/ownedNodeTestRun.ts:828:release-folder-check (crf#07): a Bun test whose process a timer of its loaded file moves to another folder after the hold's read of the folder, while the first stop is armed, is refused at the release with the folder sentence naming that folder, and its tests are never released, since the release compares the folder in the evaluation that releases them; fails_when=the release frees the tests without reading the folder again, so the test runs in another folder than the run's manifest names, with other relative paths; why_new=the folder tests move the process before the binding's read or before the hold's read, none after the hold's read and before the release; seam=none; no_claim=what a real Bun's process.cwd() answers once process.chdir() ran (the real-Bun release test in launchNodeTestBun shows it)
test('a Bun test whose process a timer moves to another folder while its first stop is armed is refused at the release, naming that folder, and its tests are never released', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    changesFolderWhileArming: 'packages/app/test/fixtures',
  })

  // Act
  const failure = await within(rejectionOf(harness.run.prepare()), 5_000)

  // Assert
  assert.equal(
    messageOf(failure),
    "The Bun test's process changed its working folder while the test file loaded (process.chdir() in the test file, in a module it imports or in a bunfig.toml preload): it runs in packages/app/test/fixtures instead of its working folder packages/app, so Codebook cannot confirm that the debugger belongs to this run and did not run the test. Cite a test that keeps its working folder while its file loads, and start it with a new key.",
  )
  assert.deepEqual(harness.folderReads, [harness.workingFolder])
  assert.deepEqual(harness.refusedReleases, [
    join(harness.directory, 'packages', 'app', 'test', 'fixtures'),
  ])
  assert.equal(harness.calls.includes('arm'), true)
  assert.equal(harness.calls.includes('release'), false)
  assert.equal(harness.calls.includes('close'), true)
})

// Value: protects=final-range CLI pass item 1 (Cycle 0157 /gstack-ship pass 3): a Bun stop whose call-stack read the adapter refuses while the test stays paused there is still captured, from the top frame its look checked, and the replay is handed that frame with a total above it, so it says "Call stack is truncated."; fails_when=the refused read ends the capture after the stop's source and declared values were checked, so the run fails at its first stop instead of keeping it; why_new=the look reads the top frame alone since the review round, and the stop's own read of 32 frames had no fallback; seam=none; no_claim=what js-debug answers for a real Bun stack, or the replay's sentence itself (withoutBunTestBootstrapFrames.test.ts pins that a total above the frames kept reads as truncated)
test('a Bun stop whose call stack the adapter refuses to read while the test stays paused there is still captured, and its replay keeps the checked top frame as a truncated stack', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    stopStackReadRefused: 'while-paused',
  })

  // Act
  const outcome = await within(stopOrFailureOf(harness.run.prepare()), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(outcome, { stop: { index: 0, line: 3, column: 3 } })
  assert.deepEqual(
    harness.snapshotInputs.map((input): unknown =>
      JSON.parse(JSON.stringify(input['stack'])),
    ),
    [
      {
        stackFrames: [
          {
            id: 1,
            name: 'slugify',
            line: 3,
            column: 3,
            source: { path: join(harness.workingFolder, 'src', 'slug.ts') },
          },
        ],
        totalFrames: 2,
      },
    ],
  )
})

// Value: protects=the guard beside final-range CLI pass item 1 (Cycle 0157 /gstack-ship pass 3): a Bun stop whose pause the learner continued while its call stack was read, which the adapter then refuses for a thread that runs, still fails its capture with that refusal, as before, and hands the replay nothing; fails_when=the fallback keeps the checked top frame also for a pause that no longer holds the test, so the capture goes on with a pause that ended and fails with another sentence than the read's refusal; why_new=the fallback for a refused read reads whether the pause still holds the test; seam=none; no_claim=a cancelled run or a spent capture budget during that read, whose failure is the read's own too
test('a Bun stop whose call stack the adapter refuses to read once the learner continued its pause still fails its capture with that refusal', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    stopStackReadRefused: 'after-learner-continue',
  })

  // Act
  const outcome = await within(stopOrFailureOf(harness.run.prepare()), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(outcome, { failure: 'Unable to retrieve the stack trace' })
  assert.deepEqual(harness.snapshotInputs, [])
})

// Value: protects=final-range CLI pass item 3 (Cycle 0157 /gstack-ship pass 3): a learner's pause in lower(), which the declared source calls, that the learner continues while the run reads its callers (the adapter accepts the Continue, and the test runs on to the stop) is not reported as node-test.learner-paused and journals no frame check of its own, and the stop is captured where the cited test reaches it; fails_when=the look discards the stale caller read but classifies the pause by its top frame's check, so the agent is told to have the learner continue a pause that already ended; why_new=the caller read rechecked the pause only to pick which check to keep; seam=none; no_claim=whether js-debug answers a stack read that a Continue overtook with the later pause's frames or refuses it
test('a learner’s pause in a function the declared source calls that the learner continues while its callers are read is not reported as theirs to continue', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerPausesAfterOutsidePauses: true,
    lowerCalledFromStopLine: true,
    learnerContinuesWhileCallersAreRead: 'accepted',
  })

  // Act
  const outcome = await within(stopOrFailureOf(harness.run.prepare()), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(outcome, { stop: { index: 0, line: 3, column: 3 } })
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [])
  // The hook's pause at the stop and the test's own pause at the stop, in that order: the continued pause in lower() has none.
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.frame-checked').map(
      ({ detail }) => detail,
    ),
    [
      {
        index: 0,
        requestedLine: 3,
        requestedColumn: 3,
        observedLine: 3,
        observedColumn: 3,
        sameSource: true,
        exact: true,
        elapsedMs: 10,
      },
      {
        index: 0,
        requestedLine: 3,
        requestedColumn: 3,
        observedLine: 3,
        observedColumn: 3,
        sameSource: true,
        exact: true,
        elapsedMs: 10,
      },
    ],
  )
})

// Value: protects=final-range CLI pass item 3 with a refused Continue (Cycle 0157 /gstack-ship pass 3): a learner's pause in lower() whose Continue, pressed while the run reads its callers, the adapter refuses only once the run had the read's answer is looked at again while it holds the test: its frame check then names the calling frame of the declared source (3:17), and it is reported once as node-test.learner-paused; fails_when=the look classifies the pause by its top frame's check while that Continue waits for its answer (sameSource false, no observed line) and never looks at it again; why_new=the caller read rechecked the pause only to pick which check to keep; seam=none; no_claim=how long js-debug takes to refuse a Continue
test('a learner’s pause whose Continue the adapter refuses after its callers were read is looked at again and journals the calling frame of the declared source', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    pausesOutsideTest: 'beforeAll',
    learnerPausesAfterOutsidePauses: true,
    lowerCalledFromStopLine: true,
    learnerContinuesWhileCallersAreRead: 'refused-after-read',
  })

  // Act
  const preparation = harness.run.prepare()
  // Observed at once, so a run that ends while the learner holds the test fails at its await below, not as an unhandled rejection.
  preparation.catch(() => undefined)
  await waitUntil(
    () =>
      harness.events.some((event) => event.type === 'node-test.learner-paused'),
    'the learner pause the run reports',
    5_000,
  )
  harness.learnerContinues()
  const outcome = await within(stopOrFailureOf(preparation), 5_000)
  await harness.run.stop()

  // Assert
  assert.deepEqual(outcome, { stop: { index: 0, line: 3, column: 3 } })
  assert.deepEqual(eventsOf(harness.events, 'node-test.learner-paused'), [
    {
      type: 'node-test.learner-paused',
      detail: {
        index: 0,
        path: 'packages/app/src/lower.ts',
        line: 2,
        column: 3,
        reason: 'breakpoint',
      },
    },
  ])
  // The hook's pause at the stop, the learner's pause in lower() as its second look read it, and the test's own pause at the stop, in that order.
  assert.deepEqual(
    eventsOf(harness.events, 'node-test.frame-checked').map(
      ({ detail }) => detail,
    ),
    [
      {
        index: 0,
        requestedLine: 3,
        requestedColumn: 3,
        observedLine: 3,
        observedColumn: 3,
        sameSource: true,
        exact: true,
        elapsedMs: 10,
      },
      {
        index: 0,
        requestedLine: 3,
        requestedColumn: 3,
        observedLine: 3,
        observedColumn: 17,
        sameSource: true,
        exact: false,
        elapsedMs: 10,
      },
      {
        index: 0,
        requestedLine: 3,
        requestedColumn: 3,
        observedLine: 3,
        observedColumn: 3,
        sameSource: true,
        exact: true,
        elapsedMs: 10,
      },
    ],
  )
})

// Value: protects=a learner who asks to see a Bun test run: a stop on `const words =` pauses where its value begins, on the next line, and the journal names both lines; fails_when=the stop is refused as bound elsewhere, or its pause, which names no breakpoint on Bun, is taken for the learner's; why_new=a Bun test took its declared line alone, as every test did; seam=the harness's debugger; no_claim=where js-debug puts a stop on Bun
test('a Bun test’s stop that the debugger moves to the next line of its statement is captured there, also when the pause names no breakpoint', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    stopMovesToNextLine: true,
    pauseWithoutIds: true,
  })

  // Act
  const stop = await within(harness.run.prepare(), 5_000)
  await harness.run.stop()

  // Assert
  assert.ok(typeof stop === 'object', 'the run captured its first stop')
  assert.deepEqual(
    [stop.source.line, stop.frame.line, stop.frame.column],
    [3, 4, 5],
  )
  const [stopped] = eventsOf(harness.events, 'node-test.source-stopped')
  assert.ok(typeof stopped?.detail === 'object' && stopped.detail !== null)
  assert.deepEqual(
    [
      Reflect.get(stopped.detail, 'line'),
      Reflect.get(stopped.detail, 'declaredLine'),
    ],
    [4, 3],
  )
})

for (const [place, learnerBreakpointLine] of [
  ['on the declared line, which the debugger moves as well', 3],
  ['on the line where it was moved to', 4],
] as const)
  // Value: protects=the learner's own breakpoint on either line of a moved stop: a pause outside the cited test that names no breakpoint can be theirs, so Codebook leaves it to them; fails_when=one of the two lines is not compared with their breakpoints, so Codebook continues their pause; why_new=a stop has a second line now; seam=the harness's debugger and editor list
  test(`an id-less Bun pause at a moved stop stays the learner’s while their breakpoint stands ${place}`, async (t) => {
    // Arrange
    const harness = await bunRunHarness(t, {
      bindsAfterMs: 0,
      stopMovesToNextLine: true,
      pausesOutsideTest: 'afterAll',
      pauseWithoutIds: true,
      learnerBreakpointOnStopLine: true,
      learnerBreakpointLine,
    })
    const preparation = rejectionOf(harness.run.prepare())

    // Act
    // Bounded either way: a run that continues the learner's pause never reports it.
    await waitUntil(
      () =>
        harness.calls.includes('continue') ||
        harness.events.some(
          (event) => event.type === 'node-test.learner-paused',
        ),
      'the learner pause the run reports, or a Continue the run sends',
      5_000,
    )
    const continuedByCodebook = harness.calls.includes('continue')
    harness.learnerContinues()
    const ending = await within(preparation, 5_000)

    // Assert
    assert.equal(continuedByCodebook, false)
    assert.notEqual(ending, 'still waiting')
  })
