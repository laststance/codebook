import { splitNameIntoWords } from './splitNameIntoWords'

/** Tells whether a name holds a secret in the language of a text: {@link isSecretName}, or {@link isSecretPhpName} in a PHP program. */
export type SecretNameTest = (name: string) => boolean

/**
 * Final words that make a name secret: `accessToken`, `db_passwd`, `set-cookie`, `dbPass`, `jwt`; `apikey`, `privatekey`, `secretkey` and `accesskey` are the one-word spellings.
 * The last six are the one-word session and CSRF cookie names that no hump or separator splits (`JSESSIONID`, `PHPSESSID`, `csrftoken`); the camelCase and snake_case spellings (`sessionId`, `csrf_token`) already end in a secret word.
 */
export const SECRET_FINAL_WORDS: ReadonlySet<string> = new Set([
  'password',
  'passwords',
  'passwd',
  'passphrase',
  'passphrases',
  'pwd',
  'pass',
  'jwt',
  'sid',
  'secret',
  'secrets',
  'token',
  'tokens',
  'authorization',
  'cookie',
  'cookies',
  'credential',
  'credentials',
  'session',
  'sessions',
  'apikey',
  'privatekey',
  'secretkey',
  'accesskey',
  'sessionid',
  'jsessionid',
  'sessid',
  'phpsessid',
  'csrftoken',
  'xsrftoken',
])

/** Words that, before a final `key` or `keys`, make a name secret: `apiKey`, `private_key`, `AWS_SECRET_ACCESS_KEY`, `signingKey`; `publicKey`, `primaryKey`, `sortKey` and `cacheKey` stay visible. */
export const SECRET_KEY_QUALIFIERS: ReadonlySet<string> = new Set([
  'api',
  'private',
  'secret',
  'access',
  'signing',
  'encryption',
  'master',
  'client',
  'auth',
  'session',
])

/**
 * Tells whether a variable, property or header name holds a secret by its words, so the redaction contract masks its value and its whole subtree.
 * Why: `tokenCount`, `sortKey` and `publicKey` must stay readable while `accessToken`, `AWS_SECRET_ACCESS_KEY` and `sessionId` must not; called by {@link isSecretPath} and the snapshot capture ({@link captureReplayDebugSnapshot}).
 * @param name - One name, in camelCase, snake_case, kebab-case or dotted form.
 * @returns `true` when the final word is a secret word or a one-word session cookie name (`JSESSIONID`, `PHPSESSID`, `csrftoken`), the name ends in a key named for a secret use (`api key`, `secret access key`, `signing key`), or in `session id`.
 * @example
 * isSecretName('accessToken') // => true
 * isSecretName('JSESSIONID') // => true
 * isSecretName('tokenCount') // => false
 */
export function isSecretName(name: string): boolean {
  return endsInSecretWord(
    splitNameIntoWords(name),
    SECRET_FINAL_WORDS,
    SECRET_KEY_QUALIFIERS,
  )
}

/**
 * Applies the rule of {@link isSecretName} to a name's words. It uses only its parameters, because {@link secretControlExpression} also sends it into the owned page with `toString()`.
 * @param words - The name's words, lowercase.
 * @param finalWords - {@link SECRET_FINAL_WORDS}.
 * @param keyQualifiers - {@link SECRET_KEY_QUALIFIERS}.
 * @returns Whether the words name a secret.
 * @example endsInSecretWord(['api', 'key'], SECRET_FINAL_WORDS, SECRET_KEY_QUALIFIERS) // => true
 */
export function endsInSecretWord(
  words: readonly string[],
  finalWords: ReadonlySet<string>,
  keyQualifiers: ReadonlySet<string>,
): boolean {
  const finalWord = words.at(-1)
  if (finalWord === undefined) return false
  // `ASPSESSIONID` carries a random suffix.
  if (finalWords.has(finalWord) || finalWord.startsWith('aspsessionid'))
    return true
  const qualifier = words.at(-2)
  if (qualifier === undefined) return false
  // A key named for its secret use (`apiKey`, `secretAccessKey`), and a session's id, hold credentials.
  if (finalWord === 'key' || finalWord === 'keys')
    return keyQualifiers.has(qualifier)
  return finalWord === 'id' && qualifier === 'session'
}
