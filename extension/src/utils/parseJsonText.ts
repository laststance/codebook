/**
 * Reads text that another program wrote as JSON.
 * Called where a text that is no JSON is an ordinary answer: a test runner's listing, a `package.json` or a configuration file on its way to a schema.
 *
 * @param text - The text.
 * @returns The value; `undefined` for a text that is no JSON.
 * @example parseJsonText('{"a":1}') // => { a: 1 }
 * @example parseJsonText('not JSON') // => undefined
 */
export function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
