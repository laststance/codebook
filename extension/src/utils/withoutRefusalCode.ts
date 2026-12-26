/**
 * Drops the code a coded failure text begins with, keeping its sentences.
 * Why it exists: the same sentences explain a stop the run went on without, where nothing was refused. Called by {@link ConfiguredBrowserRun} for a server stop its operation did not reach.
 * @param text - The text, as {@link formatRefusalFailure} writes it.
 * @returns The text without `<CODE>: ` or `<CODE>(<variant>): `; a text without a code as it is.
 * @example withoutRefusalCode('SERVER_STOP_NOT_REACHED: Declared stop a.ts:3 was not reached.') // => 'Declared stop a.ts:3 was not reached.'
 */
export function withoutRefusalCode(text: string): string {
  return text.replace(/^[A-Z][A-Z_]+(?:\([^)]*\))?: /, '')
}
