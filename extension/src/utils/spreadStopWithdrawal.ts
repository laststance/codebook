import type { CitableEvent } from './recordingJournalScan'

/**
 * Attributes every stop of a history without a seal to no test once one of its stops carries the run's journaled withdrawal, with the first such sentence: from that pause on the run could not tell which test any of its stops paused in, the earlier ones too (F3).
 *
 * Why it exists: a Bun run journals its withdrawal only with the stops it captures from the pause that showed it on (an unread test window, or a second test Bun entered), while a step may cite an earlier stop; a seal, once written, marks every stop itself and decides alone, so a report that confirmed the cited test can end a second test's withdrawal.
 * Called by {@link NodeHistoryStore.citableEventsOf} for a history without a seal, and by the store's summary of a history still recording.
 *
 * @param events - The history's citable events by sequence, as the journal's rules give them.
 * @returns `events` itself when no stop carries a withdrawal; otherwise a new map in which every stop is `unattributed` with the first stop's withdrawal (`events` is not changed).
 * @example
 * ```ts
 * spreadStopWithdrawal(new Map([[2, { type: 'stop', … }], [3, { type: 'stop', …, journaledWithdrawal: 'Bun had entered 2 tests of …' }]]))
 * // => Map { 2 => { type: 'stop', …, unattributed: 'Bun had entered 2 tests of …' }, 3 => { type: 'stop', …, unattributed: 'Bun had entered 2 tests of …', journaledWithdrawal: '…' } }
 * ```
 */
export function spreadStopWithdrawal(
  events: Map<number, CitableEvent>,
): Map<number, CitableEvent> {
  let withdrawal: string | undefined
  // The first stop that carries a withdrawal names it for the run; a recording's summary reads this at every refresh, so nothing is copied before one is found.
  for (const event of events.values())
    if (event.type === 'stop' && event.journaledWithdrawal !== undefined) {
      withdrawal = event.journaledWithdrawal
      break
    }
  // A journal whose stops carry no withdrawal keeps its events as they are.
  if (withdrawal === undefined) return events
  const spread = new Map<number, CitableEvent>()
  for (const [sequence, event] of events)
    spread.set(
      sequence,
      event.type === 'stop' ? { ...event, unattributed: withdrawal } : event,
    )
  return spread
}
