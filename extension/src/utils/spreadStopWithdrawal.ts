import type { CitableEvent } from './recordingJournalScan'

/**
 * Attributes every stop of a history without a seal to no test once its journal withdrew their attribution, with the first such sentence: from that pause, or from that report, on the run could not tell which test any of its stops paused in, the earlier ones too (F3).
 *
 * Why it exists: a Bun run journals its withdrawal as soon as it sees why (an unread test window, a second test Bun entered, or Bun's report that refused the cited test), in a storage-only entry and with the stops it captures from then on, while a step may cite an earlier stop; a seal, once written, marks every stop itself and decides alone, so a report that confirmed the cited test can end a second test's withdrawal.
 * Called by {@link NodeHistoryStore.citableEventsOf} for a history without a seal, and by the store's summary of a history still recording, each with the withdrawal the history's entries hold ({@link journaledStopWithdrawal}).
 *
 * @param events - The history's citable events by sequence, as the journal's rules give them.
 * @param journaled - The sentence the history's entries withdrew the stops with, when the caller read it; without it, the first stop event that carries one names it.
 * @returns `events` itself when nothing withdrew the stops; otherwise a new map in which every stop is `unattributed` with that sentence (`events` is not changed).
 * @example
 * ```ts
 * spreadStopWithdrawal(new Map([[2, { type: 'stop', … }], [3, { type: 'stop', …, journaledWithdrawal: 'Bun had entered 2 tests of …' }]]))
 * // => Map { 2 => { type: 'stop', …, unattributed: 'Bun had entered 2 tests of …' }, 3 => { type: 'stop', …, unattributed: 'Bun had entered 2 tests of …', journaledWithdrawal: '…' } }
 * spreadStopWithdrawal(new Map([[2, { type: 'stop', … }]]), 'The title pattern matched 2 tests in …')
 * // => Map { 2 => { type: 'stop', …, unattributed: 'The title pattern matched 2 tests in …' } }
 * ```
 */
export function spreadStopWithdrawal(
  events: Map<number, CitableEvent>,
  journaled?: string,
): Map<number, CitableEvent> {
  let withdrawal = journaled
  // Without the entries' sentence, the first stop that carries a withdrawal names it for the run; a recording's summary reads this at every refresh, so nothing is copied before one is found.
  if (withdrawal === undefined)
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
