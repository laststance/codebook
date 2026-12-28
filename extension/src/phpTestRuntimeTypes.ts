import type { ConfiguredDescriptor } from './configuredStudySchemas'
import type { PHPUNIT_RUNNERS } from './constants'
import type { RunId, StopIndex } from './domainTypes'
import type {
  ConfirmedLldbRunState,
  DebuggedRunEnd,
  DebuggedRunHistorySink,
  DebuggedRunRuntime,
  DebuggedRunViewFields,
  LldbRunEndStops,
} from './lldbRunTypes'
import type { PhpTestConfiguration } from './phpTestConfigSchemas'
import type { FoundValueMask } from './utils/createFoundValueMaskStage'
import type { KnownValueMask } from './utils/createKnownValueMaskStage'
import type { CauseRoots } from './utils/sanitizeCause'

/** The states of a `php-test` run; nothing is built, so none is `building`. */
export type PhpTestState = Exclude<ConfirmedLldbRunState, 'building'>

/** The states in which a `php-test` run is over, for Save and the seal of its history. */
export const PHP_TEST_ENDED_STATES: ReadonlySet<PhpTestState> = new Set([
  'ended',
  'stopped',
  'failed',
])

/** What the learner is asked before the test starts. */
export type PhpTestRunQuestion = {
  runId: RunId
  /** The PHP that runs it: its version, and its path with the private folders hidden. */
  phpVersion: string
  phpPath: string
  xdebugVersion: string
  /** The class with its namespace; absent for a test of Pest. */
  testClass?: string
  /** The method, or the name by which Pest reports a test of its own. */
  testName: string
  testFile: string
  packageRoot: string
}

/** Opens the editor's confirmation dialog; resolves `true` only when the learner confirms while the run still waits. */
export type PhpTestRunAsker = (
  question: PhpTestRunQuestion,
  signal: AbortSignal,
) => Promise<boolean>

/** What ran the test, told to its history once PHP reached the debugger. */
export type PhpTestTargetFacts = {
  /** As PHP names itself: `8.5.13`. */
  phpVersion: string
  xdebugVersion: string
  /** Absent when the project's PHPUnit does not say its version where every release does. */
  phpunitVersion?: string
  /** Where Pest starts the test. */
  pestVersion?: string
  runner: (typeof PHPUNIT_RUNNERS)[number]
  /** The class with its namespace; absent for a test of Pest, which has none that the project wrote. */
  testClass?: string
}

/**
 * The one mask of a run: private folders, the secrets of the `.env` files and of the PHPUnit configuration, and the token of the run's connections.
 *
 * Why it exists: the values, the output, the errors, the names of data sets and the history have to hide the same texts; a second mask would forget one.
 * Built before the learner is asked, and once more before the test starts, when only new secrets are added.
 */
export type PhpRunMask = {
  /** Hides everything the mask knows, and texts of a known credential shape. */
  hide(text: string): string
  /** Hides the private folders alone, for paths, which a short secret must not break. */
  hidePath(text: string): string
  /** The known secrets for the output, where two chunks can divide one. */
  readonly knownOutput: KnownValueMask | FoundValueMask
}

/** How often the program ran over a declared stop outside the chosen test (a bootstrap file, a data provider, a forked or another PHP process); it went on each time. */
export type PhpPassedStop = {
  /** Zero-based index of the declared stop. */
  stopIndex: StopIndex
  count: number
}

/** The declared stops of a run at its end. */
type PhpTestEndStops = LldbRunEndStops & {
  /** The stops the program also ran over outside the chosen test; absent when it ran over none. */
  stopsPassed?: PhpPassedStop[]
  /** PHP ended without telling its debugger (killed, crashed), so a stop may have been run over unseen. */
  isEndUnseen?: true
}

/** How a run ended, as it tells its history. PHPUnit's exit code is a result: 1 for a failed test, 2 for an error, 255 for a fatal error of PHP. */
export type PhpTestEnd = DebuggedRunEnd<PhpTestEndStops>

/** Through which a live run feeds its history; started after the learner confirmed. */
export interface PhpTestHistorySink extends DebuggedRunHistorySink<
  PhpTestTargetFacts,
  PhpTestEnd
> {}

/** What a live `php-test` run shows the service; a plain snapshot. */
export type PhpTestView = DebuggedRunViewFields<PhpTestState> & {
  testFile: string
  testName: string
  packageRoot: string
  /** Known once the declaration was checked, before the learner is asked. */
  target?: PhpTestTargetFacts
  /** So far; empty when none was passed. */
  stopsPassed: PhpPassedStop[]
  /** See the run's end: a stop may have been run over unseen. */
  isEndUnseen?: true
}

/** The `php-test` run the service drives; created by `StudyEnvironment.createPhpTestRun`. */
export type PhpTestRuntime = DebuggedRunRuntime<PhpTestView>

/** What the service gives the environment to create a `php-test` run; the environment adds the debugger, the dialog and the output terminal's place. */
export type PhpTestRunInput = {
  runId: RunId
  configuration: PhpTestConfiguration
  citedSources: ConfiguredDescriptor['sources']
  privateRoots?: CauseRoots
  record?: (type: string, detail?: unknown) => unknown
  /**
   * Called once the learner confirmed; starts the run's history, so a declined run leaves none.
   * @param mask - The run's one mask; the history hides with it and with no other.
   */
  onConfirmed?: (mask: PhpRunMask) => Promise<PhpTestHistorySink | undefined>
}
