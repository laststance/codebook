/** C0 and C1 control characters, DEL, and the bidirectional controls that can reorder what a reader sees: the characters {@link sanitizeCause} turns into spaces. */
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F؜‎‏‪-‮⁦-⁩]/g

/** The control characters Rust source writes with a one-letter escape. */
const SHORT_ESCAPES: Readonly<Record<string, string>> = {
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
}

/** The base Rust writes a `\u{…}` escape's code point in. */
const HEXADECIMAL_RADIX = 16

/**
 * Writes each control character of a captured Rust value as Rust source escapes it: `\n`, `\r` and `\t`, any other as `\u{…}` with its code point in lowercase hexadecimal. Every other character, repeated spaces included, stays as it is.
 * Why: the toolchain's formatter gives a string's line breaks as real characters inside the quotes; written out, they stay visible in the chat and never become a space or vanish on the way. Called by {@link inspectRustVariables} for each fact's display, after its secrets are masked.
 * @param text - A display as the debugger read it.
 * @returns The display with no control character left in it.
 * @example
 * escapeRustControlCharacters('"a\nb\tc  d"') // => '"a\\nb\\tc  d"'
 * escapeRustControlCharacters('"\u001b[0m"') // => '"\\u{1b}[0m"'
 */
export function escapeRustControlCharacters(text: string): string {
  return text.replace(
    CONTROL_CHARACTER,
    (character) =>
      SHORT_ESCAPES[character] ??
      `\\u{${(character.codePointAt(0) ?? 0).toString(HEXADECIMAL_RADIX)}}`,
  )
}
