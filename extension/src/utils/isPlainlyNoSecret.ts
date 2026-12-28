import { isKnownWord } from './isKnownWord'
import { isWordForSecrets } from './isWordForSecrets'
import { looksLikeCredential } from './looksLikeCredential'
import { splitNameIntoWords } from './splitNameIntoWords'

/** A text of so few characters is a sign or a letter, and no secret. */
const SECRET_MIN_CHARS = 3
/** A text of more characters is hidden without a closer look. */
const JUDGED_MAX_CHARS = 2_000
/** Words that identifiers of a secret are made of: `access_token`, `X-Api-Key`, `newPassword`, `your-api-key`. */
const IDENTIFIER_WORDS: ReadonlySet<string> = new Set(
  'a access api app application auth authorization bearer client confirm confirmation cookie cookies credential credentials csrf current db default field header here http https id input insert jwt key keys name new old param pass password passwords passwd private public pwd refresh repeat replace request reset secret secrets session sessions sid signing string text the token tokens type user value values x xsrf your'.split(
    ' ',
  ),
)
/** Words that switch something or name a kind of value: those of settings, of schemas and of the texts beside a field. */
const SETTING_WORD =
  /^(?:yes|no|on|off|read|write|enabled?|disabled?|confirmed|hashed|encrypted|filled|sometimes|allow|deny|always|inherit|include|some|int|integer|float|char|varchar|uuid|date|bytes?|buffer|blob|nil|nullable|unique|optional|required|missing|invalid|expired|empty|example|sample|change-?me|redacted|masked|x{3,}[x-]*)$/i
/** The rules a form is checked by: `required|string|min:8`, `max:255`. */
const FORM_RULES =
  /^(?:[a-z_]+(?::[\w,]+)?\|)*(?:required|nullable|sometimes|present|string|confirmed|(?:min|max|size|between|digits):[\d,]+)(?:\|[a-z_]+(?::[\w,]+)?)*$/
/** What stands where a value will be put: `${token}`, `{{ token }}`, `#{token}`, `\(token)`, `%(token)s`, `<token>`, `{token}`, `$TOKEN`, `%s`, `[TOKEN]`. */
const PLACEHOLDER =
  /[$#]?\{[^{}\n]*\}|\{%[^%]*%\}|\\\([^)]*\)|\$\([^)]*\)|%\([^)]*\)[a-z]|<%?[^<>]+>|\$[A-Za-z_]\w*(?![\w=!$])|%[a-z]\b|\[(?:[A-Z_ ]+|[a-z]+)\]/g
/** How deep braces of placeholders are taken off: a template can hold templates. */
const PLACEHOLDER_DEPTH = 4
/** What can stand around placeholders beside words: the signs of paths, addresses and sentences. */
const AROUND_PLACEHOLDERS = /^(?:[\w\s./:?&=,;@!'"`()#-]*|[^\p{L}\d]*)$/u
/** A path of several folders, a relative one, an address, a module or a file: `/api/login`, `./token`, `https://…`, `src/token.ts`. One folder alone, or one with a digit, can be a password that begins with a slash. */
const PATH =
  /^(?:\.{1,2}\/|~\/|@[\w-]+\/|[a-z][a-z\d+.-]*:\/\/|\/?[a-z_:.[\]-]+(?:\/[a-z_:.[\]-]+)+\/?$|[\w./-]+\.[a-z]{2,5}$)/i
/** A date, a version with its range, a measure, a colour. */
const MEASURE =
  /^(?:\d{4}-\d\d-\d\d\S*|[v^~<>=]*\d+(?:\.\d+)+\S*|-?\d*\.?\d+\s?(?:[a-z]{1,2}|rem|%)|#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8}))$/i
/** The name of a member, a constant or a header, and a call: `form.password`, `USER_TOKEN`, `X-Shop-Token`, `readToken()`. */
const CODE_NAME =
  /^(?:[A-Za-z_$][\w$]*(?:(?:\.|\?\.|::|->)[A-Za-z_$][\w$]*)+|[A-Z]+(?:_[A-Z]+)+|[Xx](?:-[A-Za-z]+)+|[\w$.-]+\(.*\))$/
/** A word whose letters no key is written with. */
const OTHER_SCRIPT = /[^\p{Script=Latin}\P{L}]/u
/** A word that mixes letters and digits, which no sentence of an interface holds. */
const MIXED_WORD = /(?=\S*\p{L})(?=\S*\d)\S{4,}/u

/** Whether a text is an identifier made of the words every secret is called by and those of its own name. Called by {@link isPlainlyNoSecret}. @example isSecretIdentifier('X-Api-Key', '') // => true */
function isSecretIdentifier(text: string, name: string): boolean {
  if (!/^[\w$ .:/[\]'"-]+$/.test(text)) return false
  const words = splitNameIntoWords(text)
  const nameWords = splitNameIntoWords(name)
  return (
    IDENTIFIER_WORDS.has(words.at(-1) ?? '') &&
    words.every(
      (word) => IDENTIFIER_WORDS.has(word) || nameWords.includes(word),
    )
  )
}

/** Whether a text is a sentence or a label of an interface: several words that begin with a capital letter, end as a sentence does, or speak of the secret itself. Called by {@link isPlainlyNoSecret}. @example isSentence('Enter your password') // => true */
function isSentence(text: string): boolean {
  if (OTHER_SCRIPT.test(text)) return true
  if (!/\S\s+\S/.test(text) || MIXED_WORD.test(text)) return false
  return (
    /^[\s"'([]*\p{Lu}/u.test(text) ||
    /[.!?:,…]\s*$/.test(text) ||
    text.split(/[^\p{L}]+/u).some(isWordForSecrets)
  )
}

/** Whether a text is made of placeholders with words, signs and paths around them. Called by {@link isPlainlyNoSecret}. @example isTemplate('Bearer ${token}') // => true */
function isTemplate(text: string): boolean {
  let rest = text
  for (let depth = 0; depth < PLACEHOLDER_DEPTH; depth++)
    rest = rest.replace(PLACEHOLDER, ' ')
  if (rest === text || !AROUND_PLACEHOLDERS.test(rest)) return false
  return !rest
    .split(/[\s/:?&=,;@]+/)
    .some((part) => MIXED_WORD.test(part) || looksLikeCredential(part))
}

/**
 * Tells whether a text that the name of a secret gives is plainly no secret: empty, a word for a secret or a kind of value, an identifier, a path, a date, a measure, a colour, a template of placeholders, or a sentence of an interface.
 *
 * Why a list of what is none, and not of what is one: a password can be any word, so everything else is hidden.
 * Called by {@link SecretTextReader}, {@link writtenSecretRangesOf} and {@link yamlSecretRangesOf} for each value of such a name.
 *
 * @param text - The value without its quote marks.
 * @param name - The name that gives it, whose own words are none: `EXPIRED_TOKEN = 'expired_token'`.
 * @returns Whether it can be shown.
 * @example isPlainlyNoSecret('Enter your password') // => true
 * @example isPlainlyNoSecret('hunter2')             // => false
 */
export function isPlainlyNoSecret(text: string, name = ''): boolean {
  const written = text.trim()
  if (written.length < SECRET_MIN_CHARS || !/[\p{L}\d]/u.test(written))
    return true
  if (written.length > JUDGED_MAX_CHARS || looksLikeCredential(written))
    return false
  return (
    isKnownWord(written) ||
    [SETTING_WORD, FORM_RULES, PATH, MEASURE, CODE_NAME].some((known) =>
      known.test(written),
    ) ||
    isSecretIdentifier(written, name) ||
    isTemplate(written) ||
    isSentence(written)
  )
}
