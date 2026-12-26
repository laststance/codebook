import { isSecretName } from './isSecretName'
import { splitNameIntoWords } from './splitNameIntoWords'

/** Last words that say secret when they name an argument. A variable of the program can mean something else by them (a `pin` on a map, an `auth` object), so {@link isSecretName} leaves them out. */
const ARGUMENT_SECRET_WORDS: ReadonlySet<string> = new Set([
  'otp',
  'totp',
  'hotp',
  'pin',
  'auth',
  'pw',
])

/** The word before a last `code` that makes it a code for signing in: `one-time-code`, `2fa-code`; an `exit-code` or a `zip-code` is none. */
const SIGN_IN_CODE_WORDS: ReadonlySet<string> = new Set([
  'time',
  'otp',
  'totp',
  '2fa',
  // `2FA` in capitals is read as two words.
  'fa',
  'mfa',
  'sms',
  'auth',
  'access',
  'security',
  'verification',
  'recovery',
])

/** How a last word ends that joins its parts, as environment names do: `PGPASSWORD`, `SSHPASS`, `GITHUBPAT`. The ordinary words with such an ending are no secrets: compass, bypass, trespass, surpass, overpass, underpass, compat, expat. */
const JOINED_SECRET_ENDING =
  /(?:password|passwd|passphrase|passcode|secret|token|apikey|(?<!com|by|tres|sur|over|under)pass|(?<!com|ex)pat)$/

/**
 * Says whether the name of a flag or of an environment variable announces a secret: by the rule for every name, or by the words and endings that say so only where a program is given a value.
 * Called by {@link secretArgumentValues} for the arguments of `rust-bin`, `node-script` and `bash-script`, never for the variables a debugger lists.
 * @param name - The name without the dashes of a flag.
 * @example isSecretArgumentName('PGPASSWORD') // => true
 * @example isSecretArgumentName('one-time-code') // => true
 * @example isSecretArgumentName('compass') // => false
 */
export function isSecretArgumentName(name: string): boolean {
  if (isSecretName(name)) return true
  const words = splitNameIntoWords(name)
  const lastWord = words.at(-1) ?? ''
  return (
    ARGUMENT_SECRET_WORDS.has(lastWord) ||
    JOINED_SECRET_ENDING.test(lastWord) ||
    (lastWord === 'code' && SIGN_IN_CODE_WORDS.has(words.at(-2) ?? ''))
  )
}
