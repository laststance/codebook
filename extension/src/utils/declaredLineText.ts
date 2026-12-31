import type { OneBasedLine } from '../domainTypes'

/**
 * Words the line a recorded stop was declared on, for the event list of a replay, where the debugger put the stop on a later line of its statement.
 * Called by {@link describeServerEventRow} and {@link describeExtensionEventRow}; the list of a test replay, whose page code imports nothing, words it the same way.
 * @param stop - What {@link declaredLineIfMoved} gave for the stop.
 * @returns The words with a space before them; an empty text for a stop that stood where it was declared.
 * @example declaredLineText({ declaredLine: 46 }) // => ' (declared on line 46)'
 */
export function declaredLineText({
  declaredLine,
}: {
  declaredLine?: OneBasedLine
}): string {
  return declaredLine === undefined ? '' : ` (declared on line ${declaredLine})`
}
