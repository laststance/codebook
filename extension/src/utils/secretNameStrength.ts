import { isSecretName } from './isSecretName'
import { isSecretPhpName } from './isSecretPhpName'
import { splitNameIntoWords } from './splitNameIntoWords'

/**
 * How surely a name says that what it is given is a secret:
 * - `each`: it names several, and each value below it is one: `apiKeys`, `passwords`
 * - `certain`: what it is given is one, whatever it looks like: `password`, `API_KEY`
 * - `likely`: it is as often given something else, so its value has to look like a secret: `session`, `key`, `tokens`
 */
export type SecretNameStrength = 'each' | 'certain' | 'likely'

/** What a name of any strength holds; every other name is passed over with one look. */
const SECRET_WORD =
  /pass|pwd|jwt|sid|secret|token|auth|cookie|credential|key|session/i
/** Names in the plural whose entries are secrets under any key. The `tokens` of a language or of a design are none. */
const EACH = /^(?:passwords|passphrases|secrets)$/
/** First words of what does something with secrets, and gives none: `ListAccessKeys`, `hasSecrets`. */
const DOES =
  /^(?:list|get|create|delete|remove|update|rotate|read|load|fetch|find|has|is|with|without)$/
/** Last words that say little by themselves. */
const LIKELY: ReadonlySet<string> = new Set([
  'auth',
  'cookie',
  'cookies',
  'id',
  'key',
  'keys',
  'session',
  'sessions',
  'sessionid',
  'sid',
  'tokens',
])
/** The key that Rails and Phoenix sign their cookies with. */
const KEY_BASE = /secret_?key_?base$/i
const PHP_PATH = /\.php$/i
/** How many judged names are remembered, and how long one may be: a file names the same few again and again, and a list of made-up ones takes no more room than this. */
const REMEMBERED_NAMES = 1_000,
  REMEMBERED_NAME_CHARS = 200
/** The names judged last, each with what it says; those of PHP stand apart. Read by {@link secretNameStrength}. */
const judgedNames = new Map<string, SecretNameStrength | undefined>()

/** Whether a name holds a secret by the words of its language. Called by {@link secretNameStrength}. @example isNamedForSecret('app.key', 'config/app.php') // => true */
const isNamedForSecret = (name: string, path: string): boolean =>
  // In PHP `$this->appKey` counts by its last word, the setting `app.key` as a whole.
  PHP_PATH.test(path)
    ? [name, /[^.>]*$/.exec(name)![0]].some(isSecretPhpName)
    : isSecretName(name)

/** The strength of a name whose last word says little by itself. Called by {@link secretNameStrength}. @example strengthOfWeak(['public', 'key'], false) // => undefined */
const strengthOfWeak = (
  words: readonly string[],
  isNamed: boolean,
): 'likely' | undefined => {
  const isOpen = words.at(-1) === 'id' || words.at(-2) === 'public'
  return isOpen && !isNamed ? undefined : 'likely'
}

/** Judges a name that holds a word for a secret. Called by {@link secretNameStrength} for one it does not remember. */
function judge(name: string, path: string): SecretNameStrength | undefined {
  if (KEY_BASE.test(name)) return 'certain'
  const words = splitNameIntoWords(name)
  const last = words.at(-1) ?? ''
  const isNamed = isNamedForSecret(name, path)
  // `apiKey` is a key of a secret kind, `key` alone is any.
  const isKindOfKey = isNamed && last.startsWith('key')
  if (LIKELY.has(last) && !isKindOfKey) return strengthOfWeak(words, isNamed)
  if (!isNamed) return undefined
  const isPlural = EACH.test(last) || last === 'keys'
  return isPlural && !DOES.test(words[0]!) ? 'each' : 'certain'
}

/**
 * Tells how surely a name says that it holds a secret.
 *
 * Why more than yes or no: `password = 'plum'` tells a password whatever it looks like, while `session = 'plum'` and `key: 'plum'` stand in every program and tell nothing.
 * Called by {@link SecretTextReader} for the names of code and by {@link writtenSecretRangesOf} for those of settings, comments and documents.
 *
 * @param name - A variable, a property, a header, a key in quotes or a function.
 * @param path - The file it stands in: PHP has names of its own ({@link isSecretPhpName}).
 * @returns The strength; `undefined` for a name of anything else.
 * @example
 * secretNameStrength('dbPassword')  // => 'certain'
 * secretNameStrength('session')     // => 'likely'
 * secretNameStrength('tokenCount')  // => undefined
 */
export function secretNameStrength(
  name: string,
  path = '',
): SecretNameStrength | undefined {
  if (!SECRET_WORD.test(name)) return undefined
  const key = `${PHP_PATH.test(path) ? 'php' : ''}:${name}`
  if (judgedNames.has(key)) return judgedNames.get(key)
  const strength = judge(name, path)
  if (judgedNames.size >= REMEMBERED_NAMES) judgedNames.clear()
  if (name.length <= REMEMBERED_NAME_CHARS) judgedNames.set(key, strength)
  return strength
}
