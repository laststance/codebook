import type { ConfiguredBrowserRun } from '../configuredBrowserRun'

import type { StopBinding } from './stopBinding'

/**
 * What {@link PauseBinding} reads and calls on the run it was cut out of.
 *
 * Every member forwards to the live {@link ConfiguredBrowserRun} member at call time, so a test that replaces a member of the run is seen by the part. It has no setter: the run alone writes its fields. Built by {@link createPauseBindingHost}.
 */
export interface PauseBindingHost {
  readonly stopBinding: StopBinding
  readonly abort: ConfiguredBrowserRun['abort']
  readonly evidence: ConfiguredBrowserRun['evidence']
  readonly isAdaptersPagePause: ConfiguredBrowserRun['isAdaptersPagePause']
  readonly isPageEntryPause: ConfiguredBrowserRun['isPageEntryPause']
  readonly participants: ConfiguredBrowserRun['participants']
  readonly pauseTarget: ConfiguredBrowserRun['pauseTarget']
  readonly placeOf: ConfiguredBrowserRun['placeOf']
  readonly runtimePauses: ConfiguredBrowserRun['runtimePauses']
  readonly stopIndex: ConfiguredBrowserRun['stopIndex']
}

/**
 * Gives {@link PauseBinding} live access to the run's members it does not own.
 *
 * Called once by the run's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param run - The run the part belongs to.
 * @returns A host whose members read and call the run's members by name.
 * @example
 * private readonly pauseBinding = new PauseBinding(createPauseBindingHost(this))
 */
export function createPauseBindingHost(
  run: ConfiguredBrowserRun,
): PauseBindingHost {
  return {
    get stopBinding() {
      return run['stopBinding']
    },
    get abort() {
      return run['abort']
    },
    get evidence() {
      return run['evidence']
    },
    isAdaptersPagePause: (...args) => run['isAdaptersPagePause'](...args),
    isPageEntryPause: (...args) => run['isPageEntryPause'](...args),
    get participants() {
      return run['participants']
    },
    pauseTarget: (...args) => run['pauseTarget'](...args),
    placeOf: (...args) => run['placeOf'](...args),
    get runtimePauses() {
      return run['runtimePauses']
    },
    get stopIndex() {
      return run['stopIndex']
    },
  }
}
