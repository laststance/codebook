import type { ConfiguredOperationRecord } from '../configuredStudySchemas'

/** How far a run got with one of its operations; {@link operationMomentOf} says what each allows beside the record. */
type OperationMoment = 'ahead' | 'next' | 'sent' | 'acknowledged'

/**
 * Says how far a run had got with an operation when it wrote a study, which decides what may stand beside that operation's record.
 *
 * Why it exists: a study is saved at every moment of a run, not only at its end, and Stop or a failure can make each of these moments the last one. So a rule about what a run went on without asks for the moment, never for the state `done`. Called by {@link assertUnmetDeclarations} for unreached stops and unmet `after` conditions, and by {@link unmetNoteOf} for the words about a corrected target.
 *
 * @param records - The study's operation records, in declared order.
 * @param index - The operation (1-based).
 * @returns
 * - `ahead`: an operation before it is not done, or there is no such record. The run wrote nothing about it.
 * - `next`: its turn came and nothing of it reached the page: not run, refused unsent, being prepared, or failed before its input. The run may already have given up a stop the debugger could not place, and may be preparing it for a corrected target.
 * - `sent`: its input went out and the browser has not answered. A stop may stay unreached and characters may be counted.
 * - `acknowledged`: the browser took the input, so what its `after` or the declared result did not show can be told, whatever comes next: the last picture, Stop, a failure or the end.
 * @example
 * operationMomentOf([{ ...record, index: 1, state: 'not-run' }], 1) // => 'next'
 * operationMomentOf([{ ...record, index: 1, state: 'failed', ack: 'yes' }], 1) // => 'acknowledged'
 */
export function operationMomentOf(
  records: readonly ConfiguredOperationRecord[] | undefined,
  index: number,
): OperationMoment {
  const record = records?.[index - 1]
  if (
    !record ||
    records.slice(0, index - 1).some(({ state }) => state !== 'done')
  )
    return 'ahead'
  if (record.ack === 'yes') return 'acknowledged'
  return record.atMs === undefined ? 'next' : 'sent'
}
