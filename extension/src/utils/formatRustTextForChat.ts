/**
 * A backslash, the C0 and C1 control characters, DEL, and the Unicode bidirectional formatting characters that reorder what a reader sees (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069).
 * Written as `\u{…}` escapes with the `u` flag: the formatter rewrites a `\uXXXX` escape of a printable character into the raw character, which would put invisible characters in this source.
 */
const ESCAPED_CHARACTER =
  /[\\\u{0}-\u{1F}\u{7F}-\u{9F}\u{61C}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu

/** The characters Rust source writes with a one-letter escape, the backslash among them, so a written-out line break never reads like a backslash and an `n` the text holds. */
const SHORT_ESCAPES: Readonly<Record<string, string>> = {
  '\\': '\\\\',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
}

/** The base Rust writes a `\u{…}` escape's code point in. */
const HEXADECIMAL_RADIX = 16

/**
 * Writes each backslash, control character and bidirectional formatting character of a text as Rust source escapes it (`\\`, `\n`, `\r`, `\t`, any other as `\u{…}` with its code point in lowercase hexadecimal); every other character stays as it is.
 * Why it is exported: a learner secret the chat must not read is matched in every form a display may carry it, this one included, so {@link expandLearnerSecretForms} passes each secret through it, and the mask of a Rust run's output and values needs no knowledge of who escaped them.
 * Called by {@link formatRustTextForChat}, last, and by {@link expandLearnerSecretForms}.
 * @param text - Any text.
 * @returns The text with no backslash, control or bidirectional formatting character left unescaped.
 * @example
 * escapeRustText('C:\\temp\n') // => 'C:\\\\temp\\n'
 * escapeRustText('\u001b[31m') // => '\\u{1b}[31m'
 */
export function escapeRustText(text: string): string {
  return text.replace(
    ESCAPED_CHARACTER,
    (character) =>
      SHORT_ESCAPES[character] ??
      `\\u{${(character.codePointAt(0) ?? 0).toString(HEXADECIMAL_RADIX)}}`,
  )
}

/**
 * Gives a text a Rust test produced (a captured value, an output line) as the chat receives it: the window's private folders hidden first, on the whole text, then the text cut to its first `maxChars` characters, then escaped ({@link escapeRustText}).
 * Why: the folders are matched on the whole text as written, since a cut can split a folder's path so no root pattern matches its first part, and an escaped line break (`\n`) puts a letter right before a path that a raw line break does not, so hiding after escaping would leave that path in full; the cut comes before the escaping, so it never splits an escape. Doing all three here, in this order, leaves no caller a way to do them in another. Escaping keeps each line break and tab visible in the chat instead of a space, keeps a terminal sequence or a reordering from hiding text, and a doubled backslash keeps a written-out line break apart from a backslash and an `n` the text holds.
 * Called, after the text's secrets are masked, by {@link inspectRustVariables} for each fact's display and by {@link createRustOutputTail} for each kept output line.
 * @param text - A display as the debugger read it, or an output line as the test wrote it, its secrets already masked.
 * @param hideRoots - Hides the window's private folders ({@link createRootHider}); the identity hides none.
 * @param maxChars - How many characters of the text, its folders hidden, are kept before escaping; the whole text by default.
 * @returns The text without private folders, at most `maxChars` characters of it, with no backslash, control or bidirectional formatting character left unescaped.
 * @example
 * const hideRoots = createRootHider({ storage: [], home: '/Users/ada' })
 * formatRustTextForChat('"found:\n/Users/ada/a.rs\tx  y"', hideRoots) // => '"found:\\n~/a.rs\\tx  y"'
 * formatRustTextForChat('"a\\nb"', hideRoots) // => '"a\\\\nb"'
 * formatRustTextForChat('\u001b[31mFAILED\u001b[0m by \u{202E}x', hideRoots) // => '\\u{1b}[31mFAILED\\u{1b}[0m by \\u{202e}x'
 * formatRustTextForChat('xx /Users/ada/notes.txt', hideRoots, 8) // => 'xx ~/not'
 */
export function formatRustTextForChat(
  text: string,
  hideRoots: (text: string) => string,
  maxChars = Number.POSITIVE_INFINITY,
): string {
  return escapeRustText(hideRoots(text).slice(0, maxChars))
}
