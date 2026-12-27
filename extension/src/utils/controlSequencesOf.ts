/** A control sequence (a color code and the like): introducer, parameters, intermediates and final character. It carries no text of its own, so it can stay next to a mask. */
const CONTROL_SEQUENCE = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/g

/**
 * Takes the complete control sequences out of a text that is not shown.
 *
 * Why it exists: a mask takes the place of words; the color code that ends behind them hides nothing, and without it the terminal goes on in that color. Called by {@link createOutputRedactor} for the masked end of a channel, and by {@link ArrivalOrderedOutput} for a text it gives up.
 * @param text - The text that is not shown.
 * @returns Its control sequences in their order, joined; an empty string when it has none.
 * @example controlSequencesOf('\u001b[32mghp_abc\u001b[0m') // => '\u001b[32m\u001b[0m'
 */
export function controlSequencesOf(text: string): string {
  return (text.match(CONTROL_SEQUENCE) ?? []).join('')
}
