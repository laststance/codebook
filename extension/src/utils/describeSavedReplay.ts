import type { ExplainedStops } from './explainedStopsOf'
import { formatSavedTime } from './formatSavedTime'

/** What the learner marked as understood in one saved replay. */
export type UnderstandingMarks = {
  /** The check of the whole replay; a browser replay has none. */
  isReplayUnderstood?: boolean
  /** The checks of its steps; absent for a replay without saved steps. */
  steps?: { understood: number; total: number }
}

/** What a saved replay's hover text says beside its label. */
export type SavedReplayFacts = {
  question?: string
  savedAt: string
  /** The kind with its result and capture, in the words of its Saved studies row. */
  result: string
  /** What the run went on without, or why a test's capture is partial; absent when nothing is missing. */
  gaps?: string
  /** Absent when the result words count the explained stops already. */
  stops?: ExplainedStops
  /** `unreadable` when a file that holds the marks could not be read. */
  understanding: UnderstandingMarks | 'unreadable'
}

/**
 * Words the understanding marks of a saved replay; only the learner's own checks count, never the run's success.
 * @param marks - What the learner marked.
 * @returns One line.
 * @example understandingLine({ steps: { understood: 2, total: 5 } }) // => 'You marked 2 of 5 steps as understood'
 */
function understandingLine(marks: SavedReplayFacts['understanding']): string {
  if (marks === 'unreadable')
    return 'Your understanding marks could not be read'
  if (marks.isReplayUnderstood) return 'You marked this replay as understood'
  if (marks.steps?.understood)
    return `You marked ${marks.steps.understood} of ${marks.steps.total} steps as understood`
  return 'Not marked as understood yet'
}

/**
 * Words how many stops of a saved replay are explained.
 * @param stops - The counts.
 * @returns One line.
 * @example stopsLine({ total: 2, explained: 1 }) // => '1 of 2 stops explained'
 */
function stopsLine({ total, explained }: ExplainedStops): string {
  return explained === undefined
    ? `Some of ${total} stops explained`
    : `${explained} of ${total} stops explained`
}

/**
 * Writes the hover text of a saved replay in the Learning Library; called by {@link SavedReplays.details} once the pointer rests on a row.
 * It is plain text, not Markdown: the question and the title come from a chat.
 * @param label - The row's label, shown when no question was saved.
 * @param facts - What was read of the replay.
 * @returns The question, a blank line, then one fact a line.
 * @example
 * describeSavedReplay('Adding an invoice', { question: 'How is an invoice added?', savedAt, result: 'Browser replay · demonstrated · capture complete', stops: { total: 2, explained: 2 }, understanding: {} })
 * // => 'How is an invoice added?\n\nBrowser replay · demonstrated · capture complete\n2 of 2 stops explained\nNot marked as understood yet\nSaved Dec 23, 2026, 2:20 PM'
 */
export function describeSavedReplay(
  label: string,
  facts: SavedReplayFacts,
): string {
  return [
    facts.question ?? label,
    '',
    facts.result,
    ...(facts.gaps ? [facts.gaps] : []),
    ...(facts.stops ? [stopsLine(facts.stops)] : []),
    understandingLine(facts.understanding),
    `Saved ${formatSavedTime(facts.savedAt)}`,
  ].join('\n')
}
