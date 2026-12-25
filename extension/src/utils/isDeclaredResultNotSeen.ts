import type { OperationRecord } from '../runtime'

/**
 * Says whether a run went to its end without its declared result: every operation was sent, and the result conditions after the last one did not hold.
 * Why it exists: such a run is `completed`, so every place that names its end, to the chat and in the replay, must say that the result was not seen (API 1.68). Called by {@link StudyService.endedRunState} and by {@link StudyWorkspace} for a saved study.
 * @param run - The live run's view or the saved study.
 * @returns `true` when the last operation is done and keeps what did not hold.
 * @example isDeclaredResultNotSeen({ operations: [{ ...record, state: 'done', afterNotMet: '…' }] }) // => true
 */
export function isDeclaredResultNotSeen(run: {
  operations?: readonly Pick<OperationRecord, 'state' | 'afterNotMet'>[]
}): boolean {
  const last = run.operations?.at(-1)
  return last?.state === 'done' && last.afterNotMet !== undefined
}
