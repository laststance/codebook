/** A text as it is searched for hidden values: without what only joins or writes its characters, each character left with its place in the text. */
export type LooseText = {
  /** The text with every escaped character as the character it means. */
  decoded: string
  /** For each character of `decoded`, where it stands in the text; one more for the end. */
  places: readonly number[]
  /** `decoded` without blanks, quote marks and what joins two texts. */
  joined: string
  /** For each character of `joined`, its place in `decoded`. */
  joinedPlaces: readonly number[]
}

/** A character that is written with others: `\u0023`, `\x23`, `\n`, `%23`, `&#35;`, `&amp;`. */
const WRITTEN_CHARACTER =
  /\\u\{[\da-f]{1,6}\}|\\u[\da-f]{4}|\\x[\da-f]{2}|\\[^\n]|(?:%[\da-f]{2})+|&#x[\da-f]{1,6};|&#\d{1,7};|&(?:amp|lt|gt|quot|apos|nbsp);/gi
/** What a name stands for between `&` and `;`. */
const NAMED_CHARACTERS: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}
/** How often a text is decoded: an address in a text of JSON is written twice. */
const DECODINGS = 3
/** What stands between two texts that are joined, or around a text inside a template: `' + '`, `' . '`, `${'`, `'}`. */
const JOINT =
  /["'`]\s*(?:[+.&~]|\.\.|\|\|)\s*(?=["'`])|\$\{\s*(?=["'`])|(?<=["'`])\s*\}|[\s"'`+\\,\p{Cf}]+/gu

/** The character with a number, or nothing for a number no character has. Called by {@link meantBy}. @example characterOf('23', 16) // => '#' */
function characterOf(digits: string, base: number): string {
  const code = Number.parseInt(digits, base)
  return code <= 0x10ffff ? String.fromCodePoint(code) : ''
}

/** What bytes written as `%C3%A9` mean, or the text itself where they are no characters. Called by {@link meantBy}. @example bytesOf('%23') // => '#' */
function bytesOf(written: string): string {
  try {
    return decodeURIComponent(written)
  } catch {
    return written
  }
}

/** The character `&#35;`, `&#x23;` or `&amp;` stands for. Called by {@link meantBy}. */
function entityOf(written: string): string {
  const [, hex, digits] = /^&#(x?)([\da-f]+);$/i.exec(written) ?? []
  return digits === undefined
    ? NAMED_CHARACTERS[written.slice(1, -1).toLowerCase()]!
    : characterOf(digits, hex ? 16 : 10)
}

/** The character `\u0023`, `\x23` or `\n` stands for: a blank for one nobody sees. Called by {@link meantBy}. */
function escapedOf(written: string): string {
  const digits = /^\\[ux]\{?([\da-f]+)\}?$/i.exec(written)?.[1]
  if (digits !== undefined) return characterOf(digits, 16)
  const sign = written.slice(1)
  return 'nrtbfv0'.includes(sign) ? ' ' : sign
}

/** The character a match of {@link WRITTEN_CHARACTER} stands for. Called by {@link decodedOnce}. @example meantBy('&#35;') // => '#' */
function meantBy(written: string): string {
  if (written.startsWith('%')) return bytesOf(written)
  return written.startsWith('&') ? entityOf(written) : escapedOf(written)
}

/** Decodes a text once, keeping where each character came from. Called by {@link looseTextOf}. @example decodedOnce('a%23', [0, 1, 2, 3, 4]).decoded // => 'a#' */
function decodedOnce(
  text: string,
  places: readonly number[],
): Pick<LooseText, 'decoded' | 'places'> {
  const pieces: string[] = []
  const kept: number[] = []
  let read = 0
  const keep = (end: number): void => {
    pieces.push(text.slice(read, end))
    for (let at = read; at < end; at++) kept.push(places[at]!)
  }
  for (const found of text.matchAll(WRITTEN_CHARACTER)) {
    keep(found.index)
    const meant = meantBy(found[0])
    pieces.push(meant)
    for (let at = 0; at < meant.length; at++) kept.push(places[found.index]!)
    read = found.index + found[0].length
  }
  keep(text.length)
  kept.push(places[text.length]!)
  return { decoded: pieces.join(''), places: kept }
}

/**
 * Reads a text the way a hidden value is looked for in it: `'winter-' + 'lake-77'`, `winter\u002dlake-77` and `winter%2Dlake-77` all hold `winter-lake-77`.
 *
 * Why: a value that is hidden at one place can stand at another one in pieces, over two lines, in an address or in a text of JSON. Compared letter by letter it would be shown there. Signs that belong to a value (`#`, `=`, `&`, `-`) stay, so `#1234` is not `1234`.
 * Called by {@link createHiddenGate} for every text it judges and by {@link hiddenValuesOf} for every value.
 *
 * @param text - A line, a source, a value or a sentence.
 * @returns The two readings with their places.
 * @example
 * looseTextOf("'winter-' + 'lake'").joined // => 'winter-lake'
 * looseTextOf('a%23b').decoded             // => 'a#b'
 */
export function looseTextOf(text: string): LooseText {
  let decoded = text
  let places: readonly number[] = Array.from(
    { length: text.length + 1 },
    (_no, index) => index,
  )
  for (let round = 0; round < DECODINGS && /[\\%&]/.test(decoded); round++)
    ({ decoded, places } = decodedOnce(decoded, places))
  const pieces: string[] = []
  const joinedPlaces: number[] = []
  let read = 0
  const keep = (end: number): void => {
    pieces.push(decoded.slice(read, end))
    for (let at = read; at < end; at++) joinedPlaces.push(at)
  }
  for (const found of decoded.matchAll(JOINT)) {
    keep(found.index)
    read = found.index + found[0].length
  }
  keep(decoded.length)
  return { decoded, places, joined: pieces.join(''), joinedPlaces }
}
