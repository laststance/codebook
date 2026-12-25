/** The letters `$'…'` gives a control character for. */
const CONTROL: Readonly<Record<string, string>> = {
  a: '\u0007',
  b: '\b',
  e: '\u001B',
  E: '\u001B',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
}

const ESCAPE =
  /\\(?:([abeEfnrtv\\'"?])|([0-7]{1,3})|x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|c([\s\S]))/g

/** The bytes one escape stands for. */
function bytesOf([
  ,
  letter,
  octal,
  hex,
  short,
  long,
  control = '@',
]: RegExpExecArray): Buffer {
  if (letter !== undefined) return Buffer.from(CONTROL[letter] ?? letter)
  if (octal !== undefined) return Buffer.from([Number.parseInt(octal, 8) % 256])
  if (hex !== undefined) return Buffer.from([Number.parseInt(hex, 16)])
  const code = short ?? long
  if (code === undefined)
    return Buffer.from([(control.toUpperCase().codePointAt(0) ?? 64) ^ 64])
  const point = Number.parseInt(code, 16)
  return Buffer.from(point <= 0x10_ff_ff ? String.fromCodePoint(point) : '')
}

/**
 * Gives the text Bash makes of the inside of `$'…'`.
 *
 * Why it exists: a script says `$'a\tb'`, and Bash prints the command with the tab itself, so the two are the same only once the escapes are replaced.
 * Called by {@link readBashCommands} for every such text.
 *
 * @param quoted - What stands between the quotes.
 * @returns The text; an escape Bash does not know stays as it is written.
 * @example decodeAnsiCString(String.raw`a\tb\x21`) // => 'a\tb!'
 */
export function decodeAnsiCString(quoted: string): string {
  // A character may be written byte by byte, as in `\\xe2\\x97\\x8e`.
  const pieces: Buffer[] = []
  let end = 0
  for (const match of quoted.matchAll(ESCAPE)) {
    pieces.push(Buffer.from(quoted.slice(end, match.index)), bytesOf(match))
    end = match.index + match[0].length
  }
  const text = Buffer.concat([...pieces, Buffer.from(quoted.slice(end))])
  // No Bash text holds NUL: it ends there.
  const [kept = ''] = text.toString().split('\0')
  return kept
}
