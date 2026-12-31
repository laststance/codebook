import type { ConfiguredBrowserRun } from '../configuredBrowserRun'

/**
 * What {@link PageResumes} reads and calls on the run it was cut out of.
 *
 * Every member forwards to the live {@link ConfiguredBrowserRun} member at call time, so a test that replaces a member of the run is seen by the part. It has no setter: the run alone writes its fields. Built by {@link createPageResumesHost}.
 */
export interface PageResumesHost {
  readonly abort: ConfiguredBrowserRun['abort']
  readonly evidence: ConfiguredBrowserRun['evidence']
  readonly isPageCopyOfStopModule: ConfiguredBrowserRun['isPageCopyOfStopModule']
  readonly openPagePause: ConfiguredBrowserRun['openPagePause']
  readonly operation: ConfiguredBrowserRun['operation']
  readonly pageScriptUrlOf: ConfiguredBrowserRun['pageScriptUrlOf']
  readonly participants: ConfiguredBrowserRun['participants']
  readonly placeOf: ConfiguredBrowserRun['placeOf']
  readonly stopBinding: ConfiguredBrowserRun['stopBinding']
  readonly transientBrowserPause: ConfiguredBrowserRun['transientBrowserPause']
}

/**
 * Gives {@link PageResumes} live access to the run's members it does not own.
 *
 * Called once by the run's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param run - The run the part belongs to.
 * @returns A host whose members read and call the run's members by name.
 * @example
 * private readonly pageResumes = new PageResumes(createPageResumesHost(this))
 */
export function createPageResumesHost(
  run: ConfiguredBrowserRun,
): PageResumesHost {
  return {
    get abort() {
      return run['abort']
    },
    get evidence() {
      return run['evidence']
    },
    isPageCopyOfStopModule: (...args) => run['isPageCopyOfStopModule'](...args),
    openPagePause: (...args) => run['openPagePause'](...args),
    get operation() {
      return run['operation']
    },
    pageScriptUrlOf: (...args) => run['pageScriptUrlOf'](...args),
    get participants() {
      return run['participants']
    },
    placeOf: (...args) => run['placeOf'](...args),
    get stopBinding() {
      return run['stopBinding']
    },
    get transientBrowserPause() {
      return run['transientBrowserPause']
    },
  }
}
