import type { ConfiguredBrowserRun } from '../configuredBrowserRun'

/**
 * What {@link PhpStops} reads and calls on the run it stands in.
 *
 * Every member forwards to the live {@link ConfiguredBrowserRun} member at call time, as {@link StopBindingHost} does. It has no setter: the run alone writes its fields. Built by {@link createPhpStopsHost}.
 */
export interface PhpStopsHost {
  readonly abort: ConfiguredBrowserRun['abort']
  readonly acceptPhpPause: ConfiguredBrowserRun['acceptPhpPause']
  readonly adoptRouteHandlerPause: ConfiguredBrowserRun['adoptRouteHandlerPause']
  readonly alive: ConfiguredBrowserRun['alive']
  readonly beginAfter: ConfiguredBrowserRun['beginAfter']
  readonly capture: ConfiguredBrowserRun['capture']
  readonly commitObservation: ConfiguredBrowserRun['commitObservation']
  readonly definition: ConfiguredBrowserRun['definition']
  readonly evidence: ConfiguredBrowserRun['evidence']
  readonly failPendingImage: ConfiguredBrowserRun['failPendingImage']
  readonly firstReceiptOf: ConfiguredBrowserRun['firstReceiptOf']
  readonly isOverForServer: ConfiguredBrowserRun['isOverForServer']
  readonly operationsDispatched: ConfiguredBrowserRun['operationsDispatched']
  readonly pageRequestOfStamp: ConfiguredBrowserRun['pageRequestOfStamp']
  readonly pageRequestStamps: ConfiguredBrowserRun['pageRequestStamps']
  readonly pageRequestsAt: ConfiguredBrowserRun['pageRequestsAt']
  readonly participants: ConfiguredBrowserRun['participants']
  readonly requestFactContextOf: ConfiguredBrowserRun['requestFactContextOf']
  readonly routeHandlerRequests: ConfiguredBrowserRun['routeHandlerRequests']
  readonly sentBackHidden: ConfiguredBrowserRun['sentBackHidden']
  readonly snapshots: ConfiguredBrowserRun['snapshots']
  readonly track: ConfiguredBrowserRun['track']
  readonly typedCharactersAt: ConfiguredBrowserRun['typedCharactersAt']
  readonly undrawnPageFact: ConfiguredBrowserRun['undrawnPageFact']
  readonly verifySources: ConfiguredBrowserRun['verifySources']
  readonly waitBehindHeldStop: ConfiguredBrowserRun['waitBehindHeldStop']
  readonly windowLearnerSecrets: ConfiguredBrowserRun['windowLearnerSecrets']
}

/**
 * Gives {@link PhpStops} live access to the run's members it does not own.
 *
 * Called once by the run's constructor; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param run - The run the part belongs to.
 * @returns A host whose members read and call the run's members by name.
 * @example new LaravelRun(createLaravelRunHost(run), createPhpStopsHost(run), parts)
 */
export function createPhpStopsHost(run: ConfiguredBrowserRun): PhpStopsHost {
  return {
    get abort() {
      return run['abort']
    },
    acceptPhpPause: (...args): void => run['acceptPhpPause'](...args),
    adoptRouteHandlerPause: (...args): void =>
      run['adoptRouteHandlerPause'](...args),
    alive: (...args): void => run['alive'](...args),
    beginAfter: (...args): void => run['beginAfter'](...args),
    capture: (...args): Promise<void> => run['capture'](...args),
    commitObservation: (...args): Promise<void> =>
      run['commitObservation'](...args),
    get definition() {
      return run['definition']
    },
    get evidence() {
      return run['evidence']
    },
    failPendingImage: (...args): void => run['failPendingImage'](...args),
    firstReceiptOf: (...args) => run['firstReceiptOf'](...args),
    isOverForServer: (...args) => run['isOverForServer'](...args),
    get operationsDispatched() {
      return run['operationsDispatched']
    },
    pageRequestOfStamp: (...args) => run['pageRequestOfStamp'](...args),
    get pageRequestStamps() {
      return run['pageRequestStamps']
    },
    pageRequestsAt: (...args) => run['pageRequestsAt'](...args),
    get participants() {
      return run['participants']
    },
    requestFactContextOf: (...args) => run['requestFactContextOf'](...args),
    get routeHandlerRequests() {
      return run['routeHandlerRequests']
    },
    get sentBackHidden() {
      return run['sentBackHidden']
    },
    get snapshots() {
      return run['snapshots']
    },
    track: (...args): void => run['track'](...args),
    typedCharactersAt: (...args) => run['typedCharactersAt'](...args),
    undrawnPageFact: (...args) => run['undrawnPageFact'](...args),
    verifySources: (...args): Promise<void> => run['verifySources'](...args),
    waitBehindHeldStop: (...args) => run['waitBehindHeldStop'](...args),
    windowLearnerSecrets: (...args) => run['windowLearnerSecrets'](...args),
  }
}
