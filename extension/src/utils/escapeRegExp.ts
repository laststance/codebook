/**
 * Escapes a text for use inside a regular expression, so every character of it matches only itself.
 *
 * Why it exists: a test title or a declared name is the learner's text, and a `.` or `(` in it would otherwise widen the pattern it is put in.
 * Called by `prepareNodeTestLaunch` and `prepareBunTestLaunch` for the anchored title pattern they pass to the test runner, and by `declaresPriorityTerm` for a declared name.
 * @param text - Any text.
 * @returns The text with every regular expression metacharacter escaped.
 * @example
 * escapeRegExp('a.b') // => 'a\\.b'
 * escapeRegExp('adds (x).') // => 'adds \\(x\\)\\.'
 */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
