import { PHP_ESCAPE_LAYERS_MAX } from '../constants'

/** What an escape stands for, and where it ends. */
export type PhpEscape = {
  /** The character, one half of it, or for a byte beyond ASCII its stand-in as in {@link decodePhpBytes}; -1 for one that only its name tells. */
  code: number
  /** The name of an HTML entity: `eacute`. */
  name?: string
  end: number
}

const BACKSLASH = 0x5c
const PERCENT = 0x25
const AMPERSAND = 0x26
/** A byte that is no character by itself stands as this and its value. */
const BYTE_STAND_IN = 0xdc00
/** The longest escape that is still judged as cut by the end of a text: `&CounterClockwiseContourIntegral;`. */
const ESCAPE_MAX_CHARS = 40

/** What can follow a backslash: `u00e9`, `u{e9}`, `xC3`, `303`, `n`, or a sign that keeps its meaning (`\/`). A letter that is no escape, as in `App\Kernel`, is none. */
const AFTER_BACKSLASH =
  /u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]{1,6})\}|x([0-9a-fA-F]{2})|([0-3][0-7]{2})|([nrtfveab0])|([^A-Za-z0-9])/uy
const AFTER_PERCENT = /[0-9a-fA-F]{2}/y
/** The two other signs of an HTML entity: as they stand, in an address, in HTML again, or in a regular expression. */
const HASH = String.raw`(?:\\?#|%(?:25)*23|&num;)`
const SEMICOLON = '(?:;|%(?:25)*3[bB]|&semi;)'
/** What can follow an ampersand: `#233;`, `#xe9;` or `eacute;`. */
const AFTER_AMPERSAND = new RegExp(
  `${HASH}(?:[xX]([0-9a-fA-F]{1,6})|([0-9]{1,7}))${SEMICOLON}|([A-Za-z][A-Za-z0-9]{0,31})${SEMICOLON}`,
  'y',
)

const CONTROL_LETTERS: Readonly<Record<string, number>> = {
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  f: 0x0c,
  v: 0x0b,
  e: 0x1b,
  a: 0x07,
  b: 0x08,
  0: 0,
}
/** The names of the signs that can begin another escape. Every other name is read as "a sign", so no table of names has to be complete. */
const NAMED_SIGNS: Readonly<Record<string, number>> = {
  amp: AMPERSAND,
  bsol: BACKSLASH,
  percnt: PERCENT,
}

/** The beginnings of an escape, by its first sign. */
const CUT_AFTER: Readonly<Record<number, RegExp>> = {
  [BACKSLASH]:
    /^(?:u(?:[0-9a-fA-F]{0,3}|\{[0-9a-fA-F]{0,6})|x[0-9a-fA-F]?|[0-3][0-7]?)?$/,
  [PERCENT]: /^[0-9a-fA-F]?$/,
  [AMPERSAND]: /^[#%&\\A-Za-z0-9]*$/,
}

const byteCode = (byte: number): number =>
  byte < 0x80 ? byte : BYTE_STAND_IN + byte

/** Runs a sticky pattern at one place. */
function matchAt(
  pattern: RegExp,
  text: string,
  at: number,
): RegExpExecArray | null {
  pattern.lastIndex = at
  return pattern.exec(text)
}

/** Reads what stands behind a backslash. Called by {@link phpEscapesAt}. @example afterBackslash('\\u00e9', 1) // => { code: 0xe9, end: 6 } */
function afterBackslash(text: string, at: number): PhpEscape | undefined {
  // JSON in JSON doubles each one, so whole runs of them are usual.
  if (text.charCodeAt(at) === BACKSLASH) return { code: BACKSLASH, end: at + 1 }
  const found = matchAt(AFTER_BACKSLASH, text, at)
  if (!found) return undefined
  const [written, half, point, byte, octal, letter] = found
  const end = at + written.length
  const hex = half ?? point
  if (hex !== undefined) return { code: Number.parseInt(hex, 16), end }
  if (byte !== undefined)
    return { code: byteCode(Number.parseInt(byte, 16)), end }
  if (octal !== undefined)
    return { code: byteCode(Number.parseInt(octal, 8)), end }
  return {
    code:
      letter === undefined ? written.codePointAt(0)! : CONTROL_LETTERS[letter]!,
    end,
  }
}

/** Reads the byte behind a percent sign. Called by {@link phpEscapesAt}. */
function afterPercent(text: string, at: number): PhpEscape | undefined {
  const hex = matchAt(AFTER_PERCENT, text, at)?.[0]
  return hex === undefined
    ? undefined
    : { code: byteCode(Number.parseInt(hex, 16)), end: at + 2 }
}

/** Reads the rest of an HTML entity. Called by {@link phpEscapesAt}. */
function afterAmpersand(text: string, at: number): PhpEscape | undefined {
  const found = matchAt(AFTER_AMPERSAND, text, at)
  if (!found) return undefined
  const [written, hex, decimal, name] = found
  const end = at + written.length
  if (name === undefined)
    return {
      code: hex === undefined ? Number(decimal) : Number.parseInt(hex, 16),
      end,
    }
  const code = NAMED_SIGNS[name]
  return code === undefined ? { code: -1, name, end } : { code, end }
}

const READ_AFTER: Readonly<
  Record<number, (text: string, at: number) => PhpEscape | undefined>
> = {
  [BACKSLASH]: afterBackslash,
  [PERCENT]: afterPercent,
  [AMPERSAND]: afterAmpersand,
}

/** Tells whether a character can begin an escape. @example beginsPhpEscape('&'.charCodeAt(0)) // => true */
export const beginsPhpEscape = (code: number): boolean =>
  code === BACKSLASH || code === PERCENT || code === AMPERSAND

/**
 * Reads the escapes that begin at a place, layer by layer: what one escape stands for can begin the next, as in `\\u00e9` (JSON in JSON), `%5C%2F` (JSON in an address) or `\u0026lt;` (HTML in JSON).
 *
 * Why it exists: PHP has a dozen functions that write a text otherwise than it stands, most with flags of their own, and programs put them into each other. So no form is listed: whatever wrote a character, this reads it back.
 * Called by {@link readPhpSecretAt} and {@link PhpSecretFinder} where one of the three signs stands.
 *
 * @param text - The text.
 * @param at - The place of a backslash, a percent sign or an ampersand.
 * @returns `escapes`: what the place can stand for, the deepest layer last; empty when nothing begins there. `isCut`: whether the text ends inside of one.
 * @example phpEscapesAt('%26lt;', 0) // => { escapes: [{ code: 0x26, end: 3 }, { code: -1, name: 'lt', end: 6 }], isCut: false }
 */
export function phpEscapesAt(
  text: string,
  at: number,
): { escapes: PhpEscape[]; isCut: boolean } {
  const escapes: PhpEscape[] = []
  let sign = text.charCodeAt(at)
  let end = at + 1
  while (escapes.length < PHP_ESCAPE_LAYERS_MAX) {
    const next = READ_AFTER[sign]?.(text, end)
    if (!next) {
      const isNearEnd = text.length - end <= ESCAPE_MAX_CHARS
      return {
        escapes,
        isCut: isNearEnd && (CUT_AFTER[sign]?.test(text.slice(end)) ?? false),
      }
    }
    escapes.push(next)
    sign = next.code
    end = next.end
  }
  return { escapes, isCut: false }
}
