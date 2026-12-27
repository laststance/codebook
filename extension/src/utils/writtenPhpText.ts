/** Control characters, and the stand-ins of bytes that are no UTF-8 ({@link decodePhpBytes}); PHP writes both in double quotes alone. */
const NEEDS_DOUBLE_QUOTES = /[\p{Cc}\udc80-\udcff]/u
const EACH_OF_THEM = new RegExp(NEEDS_DOUBLE_QUOTES, 'gu')
/** What has to be written out between double quotes. */
const ESCAPED_IN_DOUBLE_QUOTES = /[\\"$\p{Cc}\udc80-\udcff]/gu
/** The short escapes of PHP. */
const SHORT_ESCAPES: Readonly<Record<string, string>> = {
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\v': '\\v',
  '\f': '\\f',
  '\x1b': '\\e',
  '\\': '\\\\',
  '"': '\\"',
  $: '\\$',
}

/** A name PHP code can write behind `$` and `->` as it is. */
const PLAIN_NAME = /^[A-Za-z_\u{80}-\u{10ffff}][\w\u{80}-\u{10ffff}]*$/u

/** Writes one character as PHP's double quotes do. Called by {@link writtenPhpText} and {@link onOneLine}. @example escaped('\0') // => '\\x00' */
function escaped(character: string): string {
  const short = SHORT_ESCAPES[character]
  if (short !== undefined) return short
  const code = character.charCodeAt(0)
  // A control character beyond ASCII has two bytes in UTF-8, which only this form names.
  return code >= 0x80 && code < 0xa0
    ? `\\u{${code.toString(16)}}`
    : `\\x${(code & 0xff).toString(16).padStart(2, '0')}`
}

/**
 * Writes a text as PHP code writes it: in single quotes, or in double ones when it holds a control character or a byte that is no UTF-8.
 * Called for each text and each key that Codebook shows of a paused PHP, after its secrets were hidden.
 * @param text - The text ({@link decodePhpBytes}).
 * @returns The text with its quotes, on one line.
 * @example writtenPhpText("it's") // => "'it\\'s'"
 * @example writtenPhpText('a\nb') // => '"a\\nb"'
 */
export function writtenPhpText(text: string): string {
  return NEEDS_DOUBLE_QUOTES.test(text)
    ? `"${text.replace(ESCAPED_IN_DOUBLE_QUOTES, escaped)}"`
    : `'${text.replace(/['\\]/g, '\\$&')}'`
}

/**
 * Writes the name of a variable or a property as PHP code writes it behind `$` or `->`, with braces around one that is no word.
 * Called by {@link PhpValueReader} for a variable and by {@link phpMemberLabel} for a property.
 * @example writtenPhpName('total') // => 'total'
 * @example writtenPhpName('odd name') // => "{'odd name'}"
 */
export function writtenPhpName(name: string): string {
  return PLAIN_NAME.test(name) && !NEEDS_DOUBLE_QUOTES.test(name)
    ? name
    : `{${writtenPhpText(name)}}`
}

/**
 * Writes out what a line of text cannot hold, and changes nothing else.
 * Called by {@link PhpValueReader} for the name of a data set, which PHPUnit prints without PHP's escapes.
 * @example onOneLine('one\ntea') // => 'one\\ntea'
 */
export function onOneLine(text: string): string {
  return text.replace(EACH_OF_THEM, escaped)
}
