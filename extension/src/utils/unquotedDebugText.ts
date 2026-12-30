/** The quote characters a debugger may wrap a string result in. */
const QUOTES = new Set(["'", '"', '`'])

/**
 * Removes the one layer of quotes a debugger may render a string result with, and the backslashes it escaped inside them.
 * Why it exists: js-debug answers a DAP `evaluate` of a string as `'…'` (or `"…"` or `` `…` `` when the text holds the first quote), escaping that quote and backslashes; a direct inspector read (`returnByValue`) gives the raw text.
 * @param text - The trimmed result.
 * @returns The text inside matching outer quotes, unescaped; the text itself otherwise.
 * @example unquotedDebugText(`'{"context":null,"seen":[]}'`) // => '{"context":null,"seen":[]}'
 */
export function unquotedDebugText(text: string): string {
  const quote = text[0]
  // Only a text that starts and ends with the same quote is a quoted rendering.
  if (text.length < 2 || !quote || !QUOTES.has(quote) || !text.endsWith(quote))
    return text
  return text.slice(1, -1).replace(/\\(.)/gs, '$1')
}
