/**
 * C0 and C1 control characters, DEL, and the Unicode bidirectional formatting characters that reorder what a reader sees (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069).
 * Written as `\u{…}` escapes with the `u` flag: the formatter rewrites a `\uXXXX` escape of a printable character into the raw character, which would put invisible characters in this source.
 */
const ESCAPED_CHARACTER =
  /[\u{0}-\u{1F}\u{7F}-\u{9F}\u{61C}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu

/** The control characters Rust source writes with a one-letter escape. */
const SHORT_ESCAPES: Readonly<Record<string, string>> = {
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
}

/** The base Rust writes a `\u{…}` escape's code point in. */
const HEXADECIMAL_RADIX = 16

/**
 * Writes each control character and each bidirectional formatting character of a text a Rust test produced as Rust source escapes it: `\n`, `\r` and `\t`, any other as `\u{…}` with its code point in lowercase hexadecimal. Every other character, repeated spaces included, stays as it is.
 * Why: a string's line breaks arrive as real characters, a colored line carries a terminal escape sequence, and a right-to-left override reorders what follows it; written out, each stays visible in the chat, never becomes a space or vanishes, and no terminal sequence or reordering can hide text from the reader. Called by {@link inspectRustVariables} for each fact's display and by {@link createRustOutputTail} for each kept output line, after secrets are masked.
 * @param text - A display as the debugger read it, or an output line as the test wrote it.
 * @returns The text with no control or bidirectional formatting character left in it.
 * @example
 * escapeRustControlCharacters('"a\nb\tc  d"') // => '"a\\nb\\tc  d"'
 * escapeRustControlCharacters('\u001b[31mFAILED\u001b[0m') // => '\\u{1b}[31mFAILED\\u{1b}[0m'
 * escapeRustControlCharacters('abc\u{202E}def') // => 'abc\\u{202e}def'
 */
export function escapeRustControlCharacters(text: string): string {
  return text.replace(
    ESCAPED_CHARACTER,
    (character) =>
      SHORT_ESCAPES[character] ??
      `\\u{${(character.codePointAt(0) ?? 0).toString(HEXADECIMAL_RADIX)}}`,
  )
}
