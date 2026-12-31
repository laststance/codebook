import { z } from 'zod'

import {
  EXTENSION_REPLAY_OBSERVED_LIMIT_CHARS,
  REDACTION_MASK,
} from '../constants'

import type { ExtensionReplayModel } from './buildExtensionReplayModel'
import { cutTextToLength } from './cutTextToLength'
import { maskSavedFacts } from './maskSavedFacts'
import { stripTerminalControls } from './stripTerminalControls'

/** The result of an extension run, as its journal holds it. */
type RecordedResult = NonNullable<ExtensionReplayModel['result']>

/** One read as a history holds it: a value, nothing there, or a read that failed. */
const recordedReadSchema = z.union([
  z.object({ missing: z.literal(true) }),
  z.object({ unavailable: z.literal(true), cause: z.string().optional() }),
  z.object({ value: z.json(), truncated: z.boolean().optional() }),
])

/** What the recorded comparison says. It was made on the values themselves. */
const COMPARISON_WORDS: Record<RecordedResult['outcome'], string> = {
  changed: 'The value changed.',
  unchanged: 'The value did not change.',
  // The read itself says that nothing was there.
  missing: '',
  unavailable: 'The two were not compared.',
}

/** Said of two values that differ and read alike here: what differs is hidden, or stands behind the part that was kept or is shown. */
const CHANGED_OUT_OF_SIGHT =
  'The value changed, in a part that does not show here.'

/**
 * Words one value as it was recorded: JSON as JSON, so that an empty text, a number and `null` are told apart.
 * @param value - The recorded value.
 * @param wasCut - Whether the run kept only its beginning, which is then a text whatever the value was.
 * @example wordValue('', false) // => '""'
 */
function wordValue(
  value: z.infer<ReturnType<typeof z.json>>,
  wasCut: boolean,
): string {
  if (value === REDACTION_MASK) return 'a value that Codebook hides'
  const isBeginning = wasCut && typeof value === 'string'
  const text = stripTerminalControls(
    isBeginning ? value : JSON.stringify(value),
  )
  const shown = cutTextToLength(text, EXTENSION_REPLAY_OBSERVED_LIMIT_CHARS)
  if (wasCut) return `${shown}… (only its beginning was recorded)`
  return shown === text ? text : `${shown}… (only its beginning is shown)`
}

/**
 * Words one read of the observed element or stored value.
 * @param read - The read as the journal holds it.
 * @example wordRead({ missing: true }) // => 'nothing (the element or the stored key was missing)'
 */
function wordRead(read: RecordedResult['before']): string {
  const recorded = recordedReadSchema.safeParse(
    maskSavedFacts(read ?? null),
  ).data
  if (!recorded) return 'not recorded'
  if ('missing' in recorded)
    return 'nothing (the element or the stored key was missing)'
  if ('unavailable' in recorded)
    return recorded.cause === undefined
      ? 'not readable'
      : `not readable (${stripTerminalControls(recorded.cause)})`
  return wordValue(recorded.value, recorded.truncated === true)
}

/**
 * Words what a run observed before and after its operations, with the comparison that the run made.
 *
 * Why it exists: the result of a replay said that something changed and not what; a run in which nothing paused has little else to show.
 * Called by {@link projectExtensionReplayViews} at the result, and by {@link describeExtensionEventRow} for its row.
 * @param result - The recorded result; absent for a history without one.
 * @returns
 * - Both reads and the comparison, one a line
 * - A run that ended before its result was read: that, with its cause
 * - An empty text without a result
 * @example describeExtensionObservedChange({ outcome: 'changed', before: { value: 1 }, after: { value: 2 }, … }) // => 'Observed before: 1\nObserved after: 2\nThe value changed.'
 */
export function describeExtensionObservedChange(
  result: ExtensionReplayModel['result'],
): string {
  if (!result) return ''
  const { before, after, cause, outcome } = result
  if (before === undefined && after === undefined)
    return stripTerminalControls(cause ?? '')
  const wordsBefore = wordRead(before)
  const wordsAfter = wordRead(after)
  const isOutOfSight = outcome === 'changed' && wordsBefore === wordsAfter
  return [
    `Observed before: ${wordsBefore}`,
    `Observed after: ${wordsAfter}`,
    isOutOfSight ? CHANGED_OUT_OF_SIGHT : COMPARISON_WORDS[outcome],
  ]
    .filter(Boolean)
    .join('\n')
}
