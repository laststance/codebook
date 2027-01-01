import type { ConfiguredBrowserRun } from '../configuredBrowserRun'

import type { PagePauses } from './pagePauses'
import type { PageResumes } from './pageResumes'

/**
 * What {@link StopBinding} reads and calls on the run it was cut out of.
 *
 * Every member forwards to the live {@link ConfiguredBrowserRun} member at call time, so a test that replaces a member of the run is seen by the part. It has no setter: the run alone writes its fields. Built by {@link createStopBindingHost}.
 */
export interface StopBindingHost {
  readonly abort: ConfiguredBrowserRun['abort']
  readonly adapter: ConfiguredBrowserRun['adapter']
  readonly admitPauseHeldFor: ConfiguredBrowserRun['admitPauseHeldFor']
  readonly afterOperationNotReachedText: ConfiguredBrowserRun['afterOperationNotReachedText']
  readonly alive: ConfiguredBrowserRun['alive']
  readonly assertExecutedModuleSealed: ConfiguredBrowserRun['assertExecutedModuleSealed']
  readonly assertLibraryPlace: ConfiguredBrowserRun['assertLibraryPlace']
  readonly citationOf: ConfiguredBrowserRun['citationOf']
  readonly definition: ConfiguredBrowserRun['definition']
  readonly evidence: ConfiguredBrowserRun['evidence']
  readonly givenUpBreakpoints: ConfiguredBrowserRun['givenUpBreakpoints']
  readonly judgeHeldBrowserStopsOf: PagePauses['judgeHeldBrowserStopsOf']
  readonly openPageResume: PageResumes['openPageResume']
  readonly operation: ConfiguredBrowserRun['operation']
  readonly participants: ConfiguredBrowserRun['participants']
  readonly placeOf: ConfiguredBrowserRun['placeOf']
  readonly refuseLazyLibraryModule: ConfiguredBrowserRun['refuseLazyLibraryModule']
  readonly rememberServerCopyId: ConfiguredBrowserRun['rememberServerCopyId']
  readonly takeBack: ConfiguredBrowserRun['takeBack']
  readonly stops: ConfiguredBrowserRun['stops']
  readonly track: ConfiguredBrowserRun['track']
  readonly untilModuleIsLoaded: ConfiguredBrowserRun['untilModuleIsLoaded']
  readonly verifySources: ConfiguredBrowserRun['verifySources']
}

/**
 * Gives {@link StopBinding} live access to the run's members it does not own.
 *
 * Called once by the run's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param run - The run the part belongs to.
 * @returns A host whose members read and call the run's members by name.
 * @example
 * private readonly stopBinding = new StopBinding(createStopBindingHost(this))
 */
export function createStopBindingHost(
  run: ConfiguredBrowserRun,
): StopBindingHost {
  return {
    get abort() {
      return run['abort']
    },
    get adapter() {
      return run['adapter']
    },
    admitPauseHeldFor: (...args): void => run['admitPauseHeldFor'](...args),
    afterOperationNotReachedText: (...args) =>
      run['afterOperationNotReachedText'](...args),
    alive: (...args): void => run['alive'](...args),
    assertExecutedModuleSealed: (...args): Promise<void> =>
      run['assertExecutedModuleSealed'](...args),
    assertLibraryPlace: (...args) => run['assertLibraryPlace'](...args),
    citationOf: (...args) => run['citationOf'](...args),
    get definition() {
      return run['definition']
    },
    get evidence() {
      return run['evidence']
    },
    get givenUpBreakpoints() {
      return run['givenUpBreakpoints']
    },
    judgeHeldBrowserStopsOf: (...args): Promise<void> =>
      run['pagePauses'].judgeHeldBrowserStopsOf(...args),
    openPageResume: (...args) => run['pageResumes'].openPageResume(...args),
    get operation() {
      return run['operation']
    },
    get participants() {
      return run['participants']
    },
    placeOf: (...args) => run['placeOf'](...args),
    refuseLazyLibraryModule: (...args): void =>
      run['refuseLazyLibraryModule'](...args),
    rememberServerCopyId: (...args): void =>
      run['rememberServerCopyId'](...args),
    takeBack: (...args): Promise<void> => run['takeBack'](...args),
    get stops() {
      return run['stops']
    },
    track: (...args): void => run['track'](...args),
    untilModuleIsLoaded: (...args): Promise<void> =>
      run['untilModuleIsLoaded'](...args),
    verifySources: (...args): Promise<void> => run['verifySources'](...args),
  }
}
