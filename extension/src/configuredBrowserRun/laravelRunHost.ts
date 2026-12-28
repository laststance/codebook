import type { ConfiguredBrowserRun } from '../configuredBrowserRun'

/**
 * What {@link LaravelRun} reads and calls on the run it stands in.
 *
 * Every member forwards to the live {@link ConfiguredBrowserRun} member at call time, as {@link StopBindingHost} does. It has no setter: the run alone writes its fields. Built by {@link createLaravelRunHost}.
 */
export interface LaravelRunHost {
  readonly abort: ConfiguredBrowserRun['abort']
  readonly alive: ConfiguredBrowserRun['alive']
  readonly definition: ConfiguredBrowserRun['definition']
  readonly evidence: ConfiguredBrowserRun['evidence']
  readonly fail: ConfiguredBrowserRun['fail']
  readonly freshSignInReason: ConfiguredBrowserRun['freshSignInReason']
  readonly hideInRecorded: ConfiguredBrowserRun['hideInRecorded']
  readonly id: ConfiguredBrowserRun['id']
  readonly isOwned: ConfiguredBrowserRun['isOwned']
  readonly maskRunText: ConfiguredBrowserRun['maskRunText']
  readonly needsPhpOutput: ConfiguredBrowserRun['needsPhpOutput']
  readonly options: ConfiguredBrowserRun['options']
  readonly refuseEntryBehindSignIn: ConfiguredBrowserRun['refuseEntryBehindSignIn']
  readonly secretFrameGate: ConfiguredBrowserRun['secretFrameGate']
  readonly session: ConfiguredBrowserRun['session']
  readonly snapshots: ConfiguredBrowserRun['snapshots']
  readonly status: ConfiguredBrowserRun['status']
  readonly unmetDeclarations: ConfiguredBrowserRun['unmetDeclarations']
  readonly windowLearnerSecrets: ConfiguredBrowserRun['windowLearnerSecrets']
  readonly withSetupBudgetPaused: ConfiguredBrowserRun['withSetupBudgetPaused']
}

/**
 * Gives {@link LaravelRun} live access to the run's members it does not own.
 *
 * Called once by the run's constructor; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param run - The run the part belongs to.
 * @returns A host whose members read and call the run's members by name.
 * @example new LaravelRun(createLaravelRunHost(run), createPhpStopsHost(run), parts)
 */
export function createLaravelRunHost(
  run: ConfiguredBrowserRun,
): LaravelRunHost {
  return {
    get abort() {
      return run['abort']
    },
    alive: (...args): void => run['alive'](...args),
    get definition() {
      return run['definition']
    },
    get evidence() {
      return run['evidence']
    },
    fail: (...args): void => run['fail'](...args),
    get freshSignInReason() {
      return run['freshSignInReason']
    },
    hideInRecorded: (...args): void => run['hideInRecorded'](...args),
    get id() {
      return run['id']
    },
    isOwned: (...args): boolean => run['isOwned'](...args),
    maskRunText: (...args): string => run['maskRunText'](...args),
    needsPhpOutput: (...args): boolean => run['needsPhpOutput'](...args),
    get options() {
      return run['options']
    },
    refuseEntryBehindSignIn: (...args): void =>
      run['refuseEntryBehindSignIn'](...args),
    get secretFrameGate() {
      return run['secretFrameGate']
    },
    get session() {
      return run['session']
    },
    get snapshots() {
      return run['snapshots']
    },
    get status() {
      return run['status']
    },
    get unmetDeclarations() {
      return run['unmetDeclarations']
    },
    windowLearnerSecrets: (...args) => run['windowLearnerSecrets'](...args),
    withSetupBudgetPaused: (...args) => run['withSetupBudgetPaused'](...args),
  }
}
