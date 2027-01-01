import type { ConfiguredBrowserRun } from '../configuredBrowserRun'

/**
 * What {@link PagePauses} reads and calls on the run it was cut out of.
 *
 * Every member forwards to the live {@link ConfiguredBrowserRun} member at call time, so a test that replaces a member of the run is seen by the part. It has no setter: the run alone writes its fields. Built by {@link createPagePausesHost}.
 */
export interface PagePausesHost {
  readonly abort: ConfiguredBrowserRun['abort']
  readonly announcedPause: ConfiguredBrowserRun['announcedPause']
  readonly browserHoldsOwnPause: ConfiguredBrowserRun['browserHoldsOwnPause']
  readonly cleaning: ConfiguredBrowserRun['cleaning']
  readonly continuedCount: ConfiguredBrowserRun['continuedCount']
  readonly evidence: ConfiguredBrowserRun['evidence']
  readonly expectedStops: ConfiguredBrowserRun['expectedStops']
  readonly isAppLibraryServerStop: ConfiguredBrowserRun['isAppLibraryServerStop']
  readonly judgeStop: ConfiguredBrowserRun['judgeStop']
  readonly keepReceipt: ConfiguredBrowserRun['keepReceipt']
  readonly journalResumedHit: ConfiguredBrowserRun['journalResumedHit']
  readonly journalScriptUrlOf: ConfiguredBrowserRun['journalScriptUrlOf']
  readonly lastBrowserPause: ConfiguredBrowserRun['lastBrowserPause']
  readonly moduleStops: ConfiguredBrowserRun['moduleStops']
  readonly onEvent: ConfiguredBrowserRun['onEvent']
  readonly openPagePause: ConfiguredBrowserRun['openPagePause']
  readonly pageScriptUrlOf: ConfiguredBrowserRun['pageScriptUrlOf']
  readonly participantName: ConfiguredBrowserRun['participantName']
  readonly participants: ConfiguredBrowserRun['participants']
  readonly pendingCdpStops: ConfiguredBrowserRun['pendingCdpStops']
  readonly preparationWindow: ConfiguredBrowserRun['preparationWindow']
  readonly retiredProvisionalIds: ConfiguredBrowserRun['retiredProvisionalIds']
  readonly retiredServerCopyIds: ConfiguredBrowserRun['retiredServerCopyIds']
  readonly runtimePauses: ConfiguredBrowserRun['runtimePauses']
  readonly settledStops: ConfiguredBrowserRun['settledStops']
  readonly stopBinding: ConfiguredBrowserRun['stopBinding']
  readonly transientBrowserPause: ConfiguredBrowserRun['transientBrowserPause']
  readonly waitingPageStops: ConfiguredBrowserRun['waitingPageStops']
  readonly waitingServerStops: ConfiguredBrowserRun['waitingServerStops']
  isPauseOfStop(
    ...args: Parameters<ConfiguredBrowserRun['isPauseOfStop']>
  ): boolean
}

/**
 * Gives {@link PagePauses} live access to the run's members it does not own.
 *
 * Called once by the run's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param run - The run the part belongs to.
 * @returns A host whose members read and call the run's members by name.
 * @example
 * private readonly pagePauses = new PagePauses(createPagePausesHost(this))
 */
export function createPagePausesHost(
  run: ConfiguredBrowserRun,
): PagePausesHost {
  return {
    get abort() {
      return run['abort']
    },
    announcedPause: (...args) => run['announcedPause'](...args),
    browserHoldsOwnPause: (...args) => run['browserHoldsOwnPause'](...args),
    get cleaning() {
      return run['cleaning']
    },
    continuedCount: (...args) => run['continuedCount'](...args),
    get evidence() {
      return run['evidence']
    },
    expectedStops: (...args) => run['expectedStops'](...args),
    isAppLibraryServerStop: (...args) => run['isAppLibraryServerStop'](...args),
    isPauseOfStop: (...args) => run['isPauseOfStop'](...args),
    judgeStop: (...args): void => run['judgeStop'](...args),
    keepReceipt: (...args): void => run['keepReceipt'](...args),
    journalResumedHit: (...args): void => run['journalResumedHit'](...args),
    journalScriptUrlOf: (...args) => run['journalScriptUrlOf'](...args),
    get lastBrowserPause() {
      return run['lastBrowserPause']
    },
    get moduleStops() {
      return run['moduleStops']
    },
    onEvent: (...args): void => run['onEvent'](...args),
    openPagePause: (...args) => run['openPagePause'](...args),
    pageScriptUrlOf: (...args) => run['pageScriptUrlOf'](...args),
    participantName: (...args) => run['participantName'](...args),
    get participants() {
      return run['participants']
    },
    get pendingCdpStops() {
      return run['pendingCdpStops']
    },
    get preparationWindow() {
      return run['preparationWindow']
    },
    get retiredProvisionalIds() {
      return run['retiredProvisionalIds']
    },
    get retiredServerCopyIds() {
      return run['retiredServerCopyIds']
    },
    get runtimePauses() {
      return run['runtimePauses']
    },
    get settledStops() {
      return run['settledStops']
    },
    get stopBinding() {
      return run['stopBinding']
    },
    get transientBrowserPause() {
      return run['transientBrowserPause']
    },
    waitingPageStops: (...args) => run['waitingPageStops'](...args),
    waitingServerStops: (...args) => run['waitingServerStops'](...args),
  }
}
