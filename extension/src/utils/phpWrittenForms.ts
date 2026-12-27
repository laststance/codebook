/** Which signs one call of `json_encode` writes as an escape, by its flags. */
type JsonFlags = {
  /** Unless `JSON_UNESCAPED_SLASHES` is set. */
  slashes: boolean
  /** Unless `JSON_UNESCAPED_UNICODE` is set. */
  unicode: boolean
  /** With `JSON_HEX_TAG`, `JSON_HEX_AMP`, `JSON_HEX_APOS` and `JSON_HEX_QUOT`, which Symfony's `JsonResponse` and Laravel's `Js::from` set together. */
  signs: boolean
}

/** What `json_encode` can write otherwise than it stands; the two line separators are escaped with every flag. */
const JSON_CHARACTER = /[\0-\x1f"\\/<>&'\u0080-\uffff]/g
const LINE_SEPARATOR = /[\u2028\u2029]/
const HEX_SIGN = /[<>&'"]/
const YES_OR_NO = [true, false]
const EVERY_FLAG: readonly JsonFlags[] = YES_OR_NO.flatMap((slashes) =>
  YES_OR_NO.flatMap((unicode) =>
    YES_OR_NO.map((signs) => ({ slashes, unicode, signs })),
  ),
)
/** `json_encode` without a flag. */
const NO_FLAG: JsonFlags = { slashes: true, unicode: true, signs: false }

/** What `htmlspecialchars` and Laravel's `e()` write; `&` first, so that the others keep their own. */
const HTML_SIGNS: ReadonlyArray<readonly [string, string]> = [
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#039;'],
]

const hexOf = (character: string): string =>
  character.charCodeAt(0).toString(16).padStart(4, '0')

/** Writes one character as `json_encode` does. Called by {@link asJson}. @example jsonCharacter('/', NO_FLAG) // => '\\/' */
function jsonCharacter(character: string, flags: JsonFlags): string {
  if (character === '/') return flags.slashes ? String.raw`\/` : character
  if (HEX_SIGN.test(character) && flags.signs)
    return `\\u${hexOf(character).toUpperCase()}`
  if (character >= '\u0080')
    return flags.unicode || LINE_SEPARATOR.test(character)
      ? `\\u${hexOf(character)}`
      : character
  return JSON.stringify(character).slice(1, -1)
}

const asJson = (text: string, flags: JsonFlags): string =>
  text.replace(JSON_CHARACTER, (character) => jsonCharacter(character, flags))

const asHtml = (text: string): string =>
  HTML_SIGNS.reduce(
    (written, [sign, escaped]) => written.replaceAll(sign, escaped),
    text,
  )

/** Writes a text as `var_export` and PHPUnit do between single quotes. */
const inQuotes = (text: string): string =>
  text.replaceAll(/[\\']/g, String.raw`\$&`)

/** Writes a text as `rawurlencode` does. Called by {@link phpWrittenForms}. @example inUrl('a*b') // => 'a%2Ab' */
const inUrl = (text: string): string =>
  Array.from(Buffer.from(text), (byte) => {
    const character = String.fromCharCode(byte)
    return /[\w.~-]/.test(character)
      ? character
      : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }).join('')

/**
 * Lists the texts by which PHP can write a value: as it stands, as JSON, in HTML, between quotes, in an address, and JSON again in each of these.
 *
 * Why it exists: `json_encode` writes `/` as `\/`, so the Base64 key of a Laravel application and every `DATABASE_URL` stood readable in the JSON of a response, though the same value was hidden everywhere else. The forms that all languages share are in {@link expandLearnerSecretForms}.
 * Called by {@link PhpRunSecrets} for each secret of a run.
 *
 * @param value - The secret.
 * @returns The forms, each once, the value itself first.
 * @example phpWrittenForms('q1w2/3r4t') // => ['q1w2/3r4t', 'q1w2\\/3r4t', 'q1w2\\\\/3r4t', 'q1w2\\\\\\/3r4t', 'q1w2%2F3r4t']
 */
export function phpWrittenForms(value: string): string[] {
  const asJsonTexts = EVERY_FLAG.map((flags) => asJson(value, flags))
  const texts = [...new Set([value, ...asJsonTexts])]
  const url = inUrl(value)
  return [
    ...new Set([
      ...texts,
      ...texts.map(inQuotes),
      ...texts.map(asHtml),
      // A text that is JSON already, inside of another one.
      ...texts.map((text) => asJson(text, NO_FLAG)),
      url,
      // `urlencode` and `http_build_query`.
      url.replaceAll('%20', '+').replaceAll('~', '%7E'),
    ]),
  ]
}
