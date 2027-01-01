import type { ConfiguredBrowserRun } from '../configuredBrowserRun'
import type { OperationFailure } from '../runtime'

import type { EntryStarts } from './entryStarts'
import type { OpenRequests } from './openRequests'
import type { ServerAnswerWait } from './serverAnswerWait'

/**
 * What {@link EntryLoad} reads and calls on the run it was cut out of.
 *
 * Every member forwards to the live {@link ConfiguredBrowserRun} member at call time, so a test that replaces a member of the run is seen by the part. It has no setter: the run alone writes its fields, some of them at a word of this part. Built by {@link createEntryLoadHost}.
 */
export interface EntryLoadHost {
  readonly abort: ConfiguredBrowserRun['abort']
  readonly acceptedStop: ConfiguredBrowserRun['acceptedStop']
  readonly alive: ConfiguredBrowserRun['alive']
  readonly armSetupDeadline: ConfiguredBrowserRun['armSetupDeadline']
  readonly armedStops: ConfiguredBrowserRun['armedStops']
  readonly cleaning: ConfiguredBrowserRun['cleaning']
  readonly definition: ConfiguredBrowserRun['definition']
  readonly entryStarts: EntryStarts
  readonly nextModulePathOf: ConfiguredBrowserRun['nextModulePathOf']
  readonly openRequests: OpenRequests
  readonly endExpiredWait: ConfiguredBrowserRun['endExpiredWait']
  readonly holdingPause: ConfiguredBrowserRun['holdingPause']
  readonly isJudgingPause: ConfiguredBrowserRun['isJudgingPause']
  readonly isNothingPaused: ConfiguredBrowserRun['isNothingPaused']
  readonly isPagesServerStop: ConfiguredBrowserRun['isPagesServerStop']
  /** The id of the structured Output > Codebook line of a failure before the first operation. */
  readonly logIdOfStart: string
  readonly maskRunText: ConfiguredBrowserRun['maskRunText']
  readonly moveBehindContinuedStop: ConfiguredBrowserRun['moveBehindContinuedStop']
  readonly navigateToEntry: ConfiguredBrowserRun['navigateToEntry']
  /** Records the fields of a failure, unless one is recorded already. */
  noteOperationFailure(failure: OperationFailure): void
  /** Has the run show that only the page still loads, where a stop of the load had paused before. */
  noteStopsOfLoadPassed(): void
  readonly openCausalWindow: ConfiguredBrowserRun['openCausalWindow']
  readonly openCausalWindowOfStop: ConfiguredBrowserRun['openCausalWindowOfStop']
  readonly pageStops: ConfiguredBrowserRun['pageStops']
  readonly pagesFailureFacts: ConfiguredBrowserRun['pagesFailureFacts']
  readonly pagesLedger: ConfiguredBrowserRun['pagesLedger']
  readonly pagesRun: ConfiguredBrowserRun['pagesRun']
  readonly preparationCoveredStops: ConfiguredBrowserRun['preparationCoveredStops']
  readonly progressDeadline: ConfiguredBrowserRun['progressDeadline']
  readonly requireCdp: ConfiguredBrowserRun['requireCdp']
  readonly serverAnswer: ServerAnswerWait
  readonly status: ConfiguredBrowserRun['status']
  readonly stopBinding: ConfiguredBrowserRun['stopBinding']
  readonly stopIndex: ConfiguredBrowserRun['stopIndex']
  readonly stopRelease: ConfiguredBrowserRun['stopRelease']
  readonly stops: ConfiguredBrowserRun['stops']
  readonly stopsPausedSoFar: ConfiguredBrowserRun['stopsPausedSoFar']
  readonly track: ConfiguredBrowserRun['track']
  readonly unansweredServerWords: ConfiguredBrowserRun['unansweredServerWords']
  readonly viteCustomEntryRan: ConfiguredBrowserRun['viteCustomEntryRan']
  readonly withServerFacts: ConfiguredBrowserRun['withServerFacts']
}

/**
 * Gives {@link EntryLoad} live access to the run's members it does not own.
 *
 * Called once by the run's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param run - The run the part belongs to.
 * @returns A host whose members read and call the run's members by name.
 * @example
 * private readonly entryLoad = new EntryLoad(createEntryLoadHost(this))
 */
export function createEntryLoadHost(run: ConfiguredBrowserRun): EntryLoadHost {
  return {
    get abort() {
      return run['abort']
    },
    get acceptedStop() {
      return run['acceptedStop']
    },
    alive: (...args): void => run['alive'](...args),
    armSetupDeadline: (...args): void => run['armSetupDeadline'](...args),
    get armedStops() {
      return run['armedStops']
    },
    get cleaning() {
      return run['cleaning']
    },
    get definition() {
      return run['definition']
    },
    get entryStarts() {
      return run['entryStarts']
    },
    nextModulePathOf: (...args) => run['nextModulePathOf'](...args),
    get openRequests() {
      return run['openRequests']
    },
    endExpiredWait: (...args): void => run['endExpiredWait'](...args),
    get holdingPause() {
      return run['holdingPause']
    },
    isJudgingPause: (...args) => run['isJudgingPause'](...args),
    isNothingPaused: (...args) => run['isNothingPaused'](...args),
    isPagesServerStop: (...args) => run['isPagesServerStop'](...args),
    get logIdOfStart() {
      return `${run['options'].control?.runId ?? run['id']}#start`
    },
    maskRunText: (...args) => run['maskRunText'](...args),
    moveBehindContinuedStop: (...args): void =>
      run['moveBehindContinuedStop'](...args),
    navigateToEntry: (...args): Promise<void> =>
      run['navigateToEntry'](...args),
    noteOperationFailure: (failure): void => {
      run['operationFailure'] ??= failure
    },
    noteStopsOfLoadPassed: (): void => {
      if (run['status'] === 'acting') run['status'] = 'resuming'
    },
    openCausalWindow: (...args): void => run['openCausalWindow'](...args),
    openCausalWindowOfStop: (...args): void =>
      run['openCausalWindowOfStop'](...args),
    get pageStops() {
      return run['pageStops']
    },
    pagesFailureFacts: (...args) => run['pagesFailureFacts'](...args),
    get pagesLedger() {
      return run['pagesLedger']
    },
    get pagesRun() {
      return run['pagesRun']
    },
    get preparationCoveredStops() {
      return run['preparationCoveredStops']
    },
    progressDeadline: (...args): void => run['progressDeadline'](...args),
    requireCdp: (...args) => run['requireCdp'](...args),
    get serverAnswer() {
      return run['serverAnswer']
    },
    get status() {
      return run['status']
    },
    get stopBinding() {
      return run['stopBinding']
    },
    get stopIndex() {
      return run['stopIndex']
    },
    get stopRelease() {
      return run['stopRelease']
    },
    get stops() {
      return run['stops']
    },
    stopsPausedSoFar: (...args) => run['stopsPausedSoFar'](...args),
    track: (...args): void => run['track'](...args),
    unansweredServerWords: (...args) => run['unansweredServerWords'](...args),
    get viteCustomEntryRan() {
      return run['viteCustomEntryRan']
    },
    withServerFacts: (...args) => run['withServerFacts'](...args),
  }
}
