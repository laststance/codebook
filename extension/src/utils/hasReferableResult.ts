import type { RuntimeView } from '../runtime'

import { hasObservedOperationResult } from './hasObservedOperationResult'

/**
 * Says whether a released run's result can be explained and cited: its result conditions held, whether or not something else of the run is missing.
 * Why it exists: a run that went on without a value, an operation's `after`, a stop or a picture still observed its result, so the learner keeps the summary of it although the outcome is `partial` (API 1.68). Called by {@link StudyService.state} for `terminalReference` and the learning-summary step, and by {@link StudyService.explain} for a step that cites the result; both also ask for the result's own picture before they cite it.
 * @param runtime - The run's view.
 * @returns `true` for a `demonstrated` run and for a `partial` one, whose gaps `unmetDeclarations` and `captures` name.
 * @example hasReferableResult({ finalOutcome: 'partial', operation: { ...operation, afterVerified: true } }) // => true
 */
export function hasReferableResult(
  runtime: Pick<RuntimeView, 'finalOutcome' | 'operation'>,
): boolean {
  return (
    (runtime.finalOutcome === 'demonstrated' ||
      runtime.finalOutcome === 'partial') &&
    hasObservedOperationResult(runtime.operation)
  )
}
