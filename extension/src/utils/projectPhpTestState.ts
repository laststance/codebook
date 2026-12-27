import type { PhpTestView } from '../phpTestRuntimeTypes'

import {
  describePhpStopsNotReached,
  describePhpStopsPassed,
} from './describePhpTestEnd'
import { projectRustCommonState } from './rustProjectionShared'

/** What {@link projectPhpTestState} reads of the service's record of the run. */
type PhpTestProjectionInput = Omit<
  Parameters<typeof projectRustCommonState>[0],
  'view' | 'hasNaturalEnd'
> & { view: PhpTestView | undefined }

/**
 * Projects a `php-test` run into the fields the run resource and `codebook_status` show.
 * Called by `StudyService.state`.
 * @param input - The service's record of the run.
 * @returns `state`, `nextActions`, `participant` and the `phpTest` block, which is absent before the run exists.
 * @example projectPhpTestState({ ...input, view }).state // => 'paused'
 */
export function projectPhpTestState(input: PhpTestProjectionInput) {
  const { view } = input
  const { commonBlock, ...common } = projectRustCommonState({
    ...input,
    hasNaturalEnd: Boolean(view?.result),
  })
  if (!view || !commonBlock) return { ...common, phpTest: undefined }
  const { testFile, testName, packageRoot, target, result, stoppedBy } = view
  const hasMissedStop =
    result !== undefined && view.stopsReached.length < view.stops.length
  return {
    ...common,
    phpTest: {
      ...commonBlock,
      testFile,
      testName,
      packageRoot,
      /** The class with its namespace, and what runs it: known once the declaration was checked, before the learner is asked. */
      ...target,
      result,
      /** Who stopped the run: the learner in the debugger, or Codebook. */
      stoppedBy,
      /** The stops the program ran over where Codebook does not pause. */
      stopsPassedNote: describePhpStopsPassed(view),
      /** Why a stop can stay unreached, once one did. */
      stopsNotReachedNote: hasMissedStop
        ? describePhpStopsNotReached(view)
        : undefined,
      /** PHP ended without telling its debugger, so a stop may have been run over unseen. */
      isEndUnseen: view.isEndUnseen,
    },
  }
}
