import {
  PHP_MASKED_COOKIE_MIN_CHARS,
  PHP_MASKED_VALUE_MIN_CHARS,
} from '../constants'

import { isSecretPhpName } from './isSecretPhpName'
import type { OpenedPhpRequest, PhpRequestText } from './openPhpRequest'
import { percentDecodedText } from './percentDecodedText'

/** All cookies in one text; each of them is judged by itself. */
const COOKIE_HEADER = 'HTTP_COOKIE'
/** The password of many a demo account. Hidden wherever it stands, it would take the name of every `$password` with it. */
const DEMO_PASSWORD = 'password'
/** The headers whose text begins with the way of signing in; the first word of any other belongs to its secret, as in a password of two words (`PHP_AUTH_PW`). */
const HEADERS_WITH_SCHEME = ['HTTP_AUTHORIZATION', 'HTTP_PROXY_AUTHORIZATION']
/** The word before a credential: `Bearer`, `Basic`. */
const SCHEME = /^[A-Za-z][\w-]*[ \t]+/

/** Tells whether a name on the way to a text calls it a secret. Called by {@link secretsOfPhpRequest}. */
const isNamedSecret = ({ names }: PhpRequestText): boolean =>
  names.some(isSecretPhpName)

/**
 * Lists what a header with a secret name holds: the credential without its scheme, which the program cuts off, and a text of an address also as it reads decoded.
 * PHP was asked for texts of some length only; what is left of one is measured again, since a credential of one character would blank every date and price.
 * Called by {@link secretsOfPhpRequest}.
 * @example credentialsOf({ names: ['HTTP_AUTHORIZATION'], text: 'Bearer tok-1234' }) // => ['tok-1234', 'tok-1234']
 */
function credentialsOf({ names, text }: PhpRequestText): string[] {
  const hasScheme = names.some((name) => HEADERS_WITH_SCHEME.includes(name))
  const credential = hasScheme ? text.replace(SCHEME, '') : text
  return [credential, percentDecodedText(credential)].filter(
    // PHP counts bytes, too.
    (secret) => Buffer.byteLength(secret) >= PHP_MASKED_VALUE_MIN_CHARS,
  )
}

/**
 * Lists the texts of a request that its page's run has to hide wherever they turn up: its stamp, its cookies, and what a header, a member of the query, of a form or of a JSON body brings under a secret name (`_token`, `password`, `X-Api-Key`).
 *
 * Why it exists: the program hands a token on under any name (`$sent = $request->input('_token')`), quotes it in an exception and logs it. Its value alone is the same everywhere, and only in the request a name says what it is.
 * Called by {@link PhpRequestDebugServer} for each request, before the program's first statement.
 *
 * @param request - What PHP told of the request.
 * @returns The texts, for {@link PhpRunSecrets.add}; a short cookie (`theme=dark`), a short credential and the password `password` are ordinary words and not among them.
 * @example secretsOfPhpRequest({ sapi: 'cli-server', brought: { cookies: [], headers: [], members: [{ names: ['_token'], text: 'ObXSegB8' }, { names: ['title'], text: 'Tea at noon' }] } }) // => ['ObXSegB8']
 */
export function secretsOfPhpRequest({
  stamp,
  brought: { cookies, headers, members },
}: OpenedPhpRequest): string[] {
  return [
    ...(stamp === undefined ? [] : [stamp]),
    ...cookies
      .map(({ text }) => text)
      .filter((text) => text.length >= PHP_MASKED_COOKIE_MIN_CHARS),
    ...headers
      .filter(({ names }) => !names.includes(COOKIE_HEADER))
      .filter(isNamedSecret)
      .flatMap(credentialsOf),
    ...members.filter(isNamedSecret).map(({ text }) => text),
  ].filter((text) => text !== DEMO_PASSWORD)
}
