import type { ConfiguredFactValue } from '../configuredStudySchemas'

/**
 * Writes a value that a page's run inspected as the debugger of its stop writes it, so that a reader tells the text `"120"` from the number `120`.
 *
 * Why it exists: a value of JavaScript is recorded as itself and gets its quotation marks here. A value of PHP is recorded as PHP writes it (`'120'`, `120`, `array(2)`), so it is shown as it stands: a second pair of marks would make it another text.
 * Called by {@link recordedInspectionsOfObservation} for the replay's debugger and by {@link recordedStopsOfStudy} for its figures.
 * @param value - The recorded value.
 * @param isPhp - Whether the stop paused in PHP.
 * @returns The text; `undefined` for an object or a function of JavaScript, of which the inspection kept nothing but its kind.
 * @example shownFactValue('120', false) // => '"120"'
 * @example shownFactValue("'120'", true) // => "'120'"
 */
export function shownFactValue(
  value: ConfiguredFactValue,
  isPhp: boolean,
): string | undefined {
  if (typeof value === 'string' && isPhp) return value
  if (typeof value !== 'object' || value === null) return JSON.stringify(value)
  return value.type === 'undefined' ? value.type : undefined
}
