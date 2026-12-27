/** Whole characters of UTF-8, or one byte that belongs to none. */
const UTF8_OR_BYTE =
  /((?:[\0-\x7f]|[\xc2-\xdf][\x80-\xbf]|\xe0[\xa0-\xbf][\x80-\xbf]|[\xe1-\xec\xee\xef][\x80-\xbf]{2}|\xed[\x80-\x9f][\x80-\xbf]|\xf0[\x90-\xbf][\x80-\xbf]{2}|[\xf1-\xf3][\x80-\xbf]{3}|\xf4[\x80-\x8f][\x80-\xbf]{2})+)|[^]/g
/** Where the stand-ins of single bytes begin: `\udc80` to `\udcff`, which no text of UTF-8 holds. */
const BYTE_STAND_INS_START = 0xdc_00

/**
 * Reads the bytes of a PHP string as a text, and keeps each byte that is no UTF-8.
 *
 * Why it exists: PHP does not know in which encoding a string is, so the reader sends bytes. The usual decoding turns every wrong byte into the same sign, and a learner who looks for a broken encoding could not see which one it is.
 * Called for every text of the reader's answers, before anything is hidden in it; {@link writtenPhpText} writes such a byte as `\xff`.
 * @param base64 - The bytes, as the reader sends them.
 * @returns The text; a byte outside of UTF-8 stands in it as one of `\udc80` to `\udcff`.
 * @example decodePhpBytes('dGVh') // => 'tea'
 * @example decodePhpBytes('Yf8=') // => 'a\udcff'
 */
export function decodePhpBytes(base64: string): string {
  return Buffer.from(base64, 'base64')
    .toString('latin1')
    .replace(UTF8_OR_BYTE, (found, characters?: string) =>
      characters === undefined
        ? String.fromCharCode(BYTE_STAND_INS_START + found.charCodeAt(0))
        : Buffer.from(characters, 'latin1').toString('utf8'),
    )
}
