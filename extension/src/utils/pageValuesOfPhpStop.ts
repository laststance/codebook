import { MAX_UI_TEXT_CHARS, REPOSITORY_LITERAL_LIMIT_CHARS } from '../constants'
import type { LldbRunCapture } from '../lldbRunTypes'
import type { ConfiguredRuntimeSnapshot } from '../runtime'

import type { ConfiguredStop } from './configuredStops'
import { cutTextToLength } from './cutTextToLength'
import { canonicalInspectionKey } from './format28Fields'

type Inspections = ConfiguredStop['inspections']

/** What a stop in PHP read, as the pause of a page's run keeps it. */
type PageValues = Pick<
  ConfiguredRuntimeSnapshot,
  'values' | 'unavailableValues'
>

/** Cuts a value to what an observation holds and says that something is missing, as PHP's own values are cut at their end. */
const shownValue = (display: string): string =>
  display.length <= REPOSITORY_LITERAL_LIMIT_CHARS
    ? display
    : `${cutTextToLength(display, REPOSITORY_LITERAL_LIMIT_CHARS - 1)}…`

/**
 * Says why a declared inspection has no value. Called by {@link pageValuesOfPhpStop}.
 * @param inspection - The inspection without a value.
 * @param capture - What the debugger told of the stop.
 * @param inspections - All that the stop declares: the debugger's reason can name some of them, and is then no reason for the others.
 * @returns The sentences.
 * @example missingReasonOf(title, { factsNotSet: ["value:$data['title']"] }, [title]) // => "Required inspection value:$data['title'] was not set at this stop."
 */
function missingReasonOf(
  inspection: Inspections[number],
  capture: Pick<LldbRunCapture, 'factsNotSet' | 'unavailableReason'>,
  inspections: Inspections,
): string {
  const key = canonicalInspectionKey(inspection)
  const named = `${inspection.required ? 'Required inspection' : 'Inspection'} ${key}`
  // PHP had not set it: the chat then chooses a later line, which another reason does not tell it to do.
  if (capture.factsNotSet?.includes(key))
    return `${named} was not set at this stop.`
  const { unavailableReason: reason = '' } = capture
  const isOwn =
    reason.includes(key) ||
    !inspections.some((other) => reason.includes(canonicalInspectionKey(other)))
  return `${named} could not be read at this stop. ${isOwn ? reason : ''}`.trimEnd()
}

/**
 * Turns what PHP's debugger read at a declared stop into the values of a page's pause.
 *
 * Why it exists: a pause of the page keeps its values by `<mode>:<path>` and names each declared one it lacks, and both kinds of stop stand in one replay. A value is the text PHP writes for it, quotes included, because `'2'` and `2` are two values in PHP.
 * Called by {@link PhpStops} for each pause.
 * @param capture - What the debugger read, its secrets hidden.
 * @param inspections - What the stop declares.
 * @param mask - Hides what the learner typed in any run of this window.
 * @returns The values, and the declared inspections without one, each with its reason.
 * @example pageValuesOfPhpStop(capture, stop.inspections, mask).values // => { "value:$data['title']": "'お茶の時間'" }
 */
export function pageValuesOfPhpStop(
  capture: Pick<LldbRunCapture, 'facts' | 'factsNotSet' | 'unavailableReason'>,
  inspections: Inspections,
  mask: (text: string) => string,
): PageValues {
  const read = new Map(
    capture.facts.map((fact) => [canonicalInspectionKey(fact), fact.display]),
  )
  const values: PageValues['values'] = {}
  const unavailableValues: PageValues['unavailableValues'] = []
  for (const inspection of inspections) {
    const key = canonicalInspectionKey(inspection)
    const display = read.get(key)
    if (display === undefined)
      unavailableValues.push({
        path: key,
        reason: cutTextToLength(
          mask(missingReasonOf(inspection, capture, inspections)),
          MAX_UI_TEXT_CHARS,
        ),
      })
    else values[key] = shownValue(mask(display))
  }
  return { values, unavailableValues }
}
