import { isWordForSecrets } from './createHiddenTextCheck'
import { isSecretName } from './isSecretName'

/** Words that stand for a kind of value, or for none, in code, settings and forms. */
const COMMON_WORDS: ReadonlySet<string> = new Set(
  'any array auto basic bearer boolean default disabled email enabled false function hidden include never none null number object omit optional required same-origin string submit text true undefined unknown username void'.split(
    ' ',
  ),
)
/** The name of an algorithm, an encoding or a version of a language: `sha256`, `utf-8`, `base64url`, `HS256`, `aes-256-gcm`, `ES2022`. */
const TECHNICAL_WORD =
  /^(?:(?:sha|md|hs|rs|es|ps|utf|ucs|base|latin|ed|rc|blake|argon|scrypt|x|p|h|http)[-_]?\d{1,4}(?:id|le|be|url|[bsi])?|aes[-_]?\d{3}(?:[-_][a-z]{3})?|pbkdf2|oauth2|bcrypt)$/i
/** One sign again and again, as a form shows a password. */
const FILLED_IN = /^([^\p{N}])\1*$/u
/** The address of a site alone, and the name of a flag or of a variable of a style. */
const PUBLIC_NAME =
  /^(?:https?:\/\/[\w.-]+(?::\d+)?\/?|--[a-z][a-z-]*(?:-\d+)?)$/i
/** What stands where a value will be put: `$DB_PASSWORD`, `${{ secrets.TOKEN }}`, `%s\n`. */
const PLACEHOLDER = /^(?:\$\{?[A-Z_][A-Z\d_]*\}?|\$\{\{.*|%s(?:\\n)?)$/
/** A name as code or an environment writes it: `accessToken`, `ACCESS_TOKEN`. */
const WRITTEN_NAME = /^(?:[a-z]+(?:[A-Z][a-z]+)+|[A-Z]+(?:_[A-Z]+)+)$/

/**
 * Whether a text that a source hides is a word everybody knows: one for a kind of value, for an algorithm or for a secret (`password`, `ACCESS_TOKEN`), the address of a site, a variable, or the points of a form. It can stand anywhere and says nothing of a secret.
 * Called by {@link hiddenValuesOf}.
 * @param text - The text without its quote marks.
 * @returns Whether it is such a word.
 * @example isKnownWord('sha256') // => true
 */
export const isKnownWord = (text: string): boolean =>
  COMMON_WORDS.has(text.toLowerCase()) ||
  isWordForSecrets(text) ||
  (WRITTEN_NAME.test(text) && isSecretName(text)) ||
  [TECHNICAL_WORD, FILLED_IN, PUBLIC_NAME, PLACEHOLDER].some((known) =>
    known.test(text),
  )
