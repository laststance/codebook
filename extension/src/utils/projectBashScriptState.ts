import {
  BASH_SCRIPT_ENDED_STATES,
  type BashScriptView,
} from '../bashScriptRuntimeTypes'

import { BASH_STOP_NOT_REACHED_NOTE } from './describeBashScriptEnd'
import { describeBashStopDoubt } from './describeBashStopDoubt'
import { projectRustCommonState } from './rustProjectionShared'

/** What {@link projectBashScriptState} reads of the service's record of the run. */
type BashScriptProjectionInput = Omit<
  Parameters<typeof projectRustCommonState>[0],
  'view' | 'hasNaturalEnd'
> & { view: BashScriptView | undefined }

/**
 * Projects a `bash-script` run into the fields the run resource and `codebook_status` show.
 * Called by `StudyService.state`.
 * @param input - The service's record of the run.
 * @returns `state`, `nextActions`, `participant` and the `bashScript` block, which is absent before the run exists.
 * @example projectBashScriptState({ ...input, view }).state // => 'paused'
 */
export function projectBashScriptState(input: BashScriptProjectionInput) {
  const { view } = input
  const { commonBlock, ...common } = projectRustCommonState({
    ...input,
    hasNaturalEnd: Boolean(view?.result),
  })
  if (!view || !commonBlock) return { ...common, bashScript: undefined }
  const { script, cwd, argCount, bashVersion, result, exitTrap } = view
  const { stoppedBy } = view
  // While the script runs, a declined stop can still be shown.
  const stopsDeclined = BASH_SCRIPT_ENDED_STATES.has(view.state)
    ? view.stopsDeclined
    : []
  const hasMissedStop =
    result &&
    view.stopsReached.length + stopsDeclined.length < view.stops.length
  return {
    ...common,
    bashScript: {
      ...commonBlock,
      script,
      cwd,
      argCount,
      bashVersion,
      result,
      /** Who stopped the run: the learner in the debugger, or Codebook. */
      stoppedBy,
      /** Once the run is over: the stops that could not be shown for certain, each with why. */
      stopsDeclined:
        stopsDeclined.length > 0
          ? stopsDeclined.map(({ stopIndex, doubt }) => ({
              stopIndex,
              note: describeBashStopDoubt(`Stop ${stopIndex + 1}`, doubt),
            }))
          : undefined,
      /** Why a stop can stay unreached, once one did. */
      stopsNotReachedNote: hasMissedStop
        ? BASH_STOP_NOT_REACHED_NOTE
        : undefined,
      /** After a stop: that nobody knows how far the script's `EXIT` trap came. */
      exitTrapNote:
        exitTrap === 'unconfirmed'
          ? 'The script did not end when it was asked to, so Codebook killed it. Whether its EXIT trap ran to the end is not known: what the trap cleans up may still be there.'
          : undefined,
    },
  }
}
