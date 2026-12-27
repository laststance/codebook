import { isSecretPhpName } from './isSecretPhpName'
import { percentDecodedText } from './percentDecodedText'

/** The password of an address: what stands between the `:` after the user's name and the `@` before the host. A setting can hold several addresses. */
const LOGIN_PASSWORD = /[a-z][\w+.-]*:\/\/[^\s/?#:@]*:([^\s/?#]*)@/gi
/** A parameter of an address: `auth=s3cret` of `redis://localhost?auth=s3cret`. */
const PARAMETER = /[?&]([\w.-]+)=([^&#\s"')]*)/g

/** A key of a Laravel application: `base64:` stands before it, which Laravel takes away before it decodes the key. `APP_PREVIOUS_KEYS` holds several, divided by commas. */
const PREFIXED_KEY = /base64:([^"',\s]+)/g

/**
 * Lists the secrets that a setting holds beside other text, as they are written and decoded: the password of an address, and each key of a Laravel application with and without its `base64:`.
 *
 * Why it exists: a Symfony project keeps the password of its database in `DATABASE_URL` alone. The program takes the address apart, and the password then stands by itself in a variable or in the text of an exception, where no mask of the whole setting finds it.
 * Called by {@link secretSettingValues} for each setting that is hidden.
 *
 * @param value - The setting's value.
 * @returns The secrets; empty for a value that is a secret as a whole, or none.
 * @example secretsInside('redis://localhost?auth=p%40ss') // => ['p%40ss', 'p@ss', 'p@ss']
 * @example secretsInside('base64:q1w2=,base64:e3r4=') // => ['base64:q1w2=', 'q1w2=', 'base64:e3r4=', 'e3r4=']
 */
export function secretsInside(value: string): string[] {
  const passwords = Array.from(
    value.matchAll(LOGIN_PASSWORD),
    ([, password = '']) => password,
  )
  const parameters = Array.from(
    value.matchAll(PARAMETER),
    ([, name = '', text = '']) =>
      name === 'auth' || isSecretPhpName(name) ? text : '',
  )
  const keys = Array.from(value.matchAll(PREFIXED_KEY), ([...key]) => key)
  return [
    ...keys.flat(),
    ...passwords.flatMap((text) => [text, percentDecodedText(text)]),
    ...parameters.flatMap((text) => [
      text,
      percentDecodedText(text),
      // `parse_str`, by which PHP takes parameters apart, reads a plus sign as a blank.
      percentDecodedText(text.replaceAll('+', ' ')),
    ]),
  ].filter((text) => text !== '')
}
