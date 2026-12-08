/**
 * Puts a text on one line, each line break read as one space; serialized into the Study pane, whose selected-observation text keeps line breaks (`white-space: pre-line`) so the page request line stands on a row of its own.
 * The pane calls it on the line that names the selected moment, so a saved word that holds a line break (the operation title the API request note quotes, the route a pause name holds) never draws a row Codebook did not write.
 * It reads nothing outside its argument, because the pane runs its source text.
 * @param text - The line that names the selected moment, with the saved words it quotes.
 * @returns The text with each line break as one space: the breaks Unicode line breaking forces (line feed, carriage return, next line, line tabulation, form feed, line and paragraph separators), a carriage return and line feed pair as one.
 * @example oneLineText('sent after operation 4 "Add\ninvoice"') // => 'sent after operation 4 "Add invoice"'
 */
export function oneLineText(text: string): string {
  // The pattern stays inside the function: the pane receives this function's source text alone.
  return text.replace(/\r\n|[\n\v\f\r\u{85}\u{2028}\u{2029}]/gu, ' ')
}
