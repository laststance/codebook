import type { ConfiguredBrowserRun } from '../configuredBrowserRun'

/**
 * What {@link RuntimePauses} reads and calls on the run it belongs to.
 *
 * Every member forwards to the live {@link ConfiguredBrowserRun} member at call time, so a test that replaces a member of the run is seen by the part. Built by {@link createRuntimePausesHost}.
 */
export interface RuntimePausesHost {
  readonly abort: ConfiguredBrowserRun['abort']
  readonly continuedCount: ConfiguredBrowserRun['continuedCount']
  readonly evidence: ConfiguredBrowserRun['evidence']
  readonly fail: ConfiguredBrowserRun['fail']
  readonly isDebuggersOwnPause: ConfiguredBrowserRun['isDebuggersOwnPause']
  readonly isGoingOn: ConfiguredBrowserRun['isGoingOn']
  readonly leaveOut: ConfiguredBrowserRun['leaveOut']
  readonly startBound: ConfiguredBrowserRun['startBound']
}

/**
 * Gives {@link RuntimePauses} live access to the run's members it does not own.
 *
 * Called once by the run's field initialiser.
 *
 * @param run - The run the part belongs to.
 * @returns A host whose members read and call the run's members by name.
 * @example
 * private readonly runtimePauses = new RuntimePauses(createRuntimePausesHost(this))
 */
export function createRuntimePausesHost(
  run: ConfiguredBrowserRun,
): RuntimePausesHost {
  return {
    get abort() {
      return run['abort']
    },
    continuedCount: (...args) => run['continuedCount'](...args),
    get evidence() {
      return run['evidence']
    },
    fail: (...args): void => run['fail'](...args),
    isDebuggersOwnPause: (...args) => run['isDebuggersOwnPause'](...args),
    isGoingOn: (...args) => run['isGoingOn'](...args),
    leaveOut: (...args): void => run['leaveOut'](...args),
    startBound: (...args) => run['startBound'](...args),
  }
}
