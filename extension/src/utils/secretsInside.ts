import { isSecretPhpName } from './isSecretPhpName'
import { percentDecodedText } from './percentDecodedText'

/** The password of an address: what stands between the `:` after the user's name and the `@` before the host. A setting can hold several addresses. */
const LOGIN_PASSWORD = /[a-z][\w+.-]*:\/\/[^\s/?#:@]*:([^\s/?#]*)@/gi
/** A parameter of an address: `auth=s3cret` of `redis://localhost?auth=s3cret`. */
const PARAMETER = /[?&]([\w.-]+)=([^&#\s"')]*)/g

/** What Laravel writes before a key in Base64, and takes away before it decodes the key. */
const KEY_PREFIX = /^["']?base64:([^"']+)/

/**
 * Lists the secrets that a setting holds beside other text, as they are written and decoded: the password of an address, and the key of a Laravel application without its `base64:`.
 *
 * Why it exists: a Symfony project keeps the password of its database in `DATABASE_URL` alone. The program takes the address apart, and the password then stands by itself in a variable or in the text of an exception, where no mask of the whole setting finds it.
 * Called by {@link secretSettingValues} for each setting that is hidden.
 *
 * @param value - The setting's value.
 * @returns The secrets; empty for a value that is a secret as a whole, or none.
 * @example secretsInside('redis://localhost?auth=p%40ss') // => ['p%40ss', 'p@ss']
 * @example secretsInside('base64:q1w2=') // => ['q1w2=']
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
  const key = KEY_PREFIX.exec(value)?.[1]
  return [
    ...(key === undefined ? [] : [key]),
    ...[...passwords, ...parameters]
      .filter((text) => text !== '')
      .flatMap((text) => [text, percentDecodedText(text)]),
  ]
}
