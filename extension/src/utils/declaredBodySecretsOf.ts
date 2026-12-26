import { REDACTION_MASK } from '../constants'
import type { NodeServerConfiguration } from '../nodeServerConfigSchemas'
import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'

import type { LearnedValues } from './carriedValues'
import { cookieMaskValues, wordLikeCookieValues } from './cookieMaskValues'
import { bodyFamilyOf, effectiveContentTypeOf } from './effectiveContentTypeOf'
import { isSecretName } from './isSecretName'

/** A value that is only the word for a secret (`password`): as a mask it would hide the names of fields. */
const LETTERS_ONLY = /^[a-z]+$/i

/** Lists every text inside parsed JSON. Called by {@link secretTextsIn} for what a secret's name holds. @example textsIn({ a: 'x', b: ['y'] }) // => ['x', 'y'] */
function textsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  return value !== null && typeof value === 'object'
    ? Object.values(value).flatMap(textsIn)
    : []
}

/** Lists the texts that parsed JSON gives to the name of a secret, at any depth. Called by {@link secretFieldsOf}. @example secretTextsIn({ user: 'a', password: 'b' }) // => ['b'] */
function secretTextsIn(value: unknown): string[] {
  if (value === null || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([name, entry]) =>
    isSecretName(name) ? textsIn(entry) : secretTextsIn(entry),
  )
}

/** Lists the values that a declared body gives to fields named like a secret. Called by {@link declaredBodySecretsOf}. @returns None for a body whose fields cannot be read; such a body is not saved either. @example secretFieldsOf({ method: 'POST', path: '/login', contentType: 'application/json', body: '{"password":"k3J9xQ2mV8aZ"}' }) // => ['k3J9xQ2mV8aZ'] */
function secretFieldsOf(request: NodeServerRequestDeclaration): string[] {
  const contentType = effectiveContentTypeOf(request)
  const family =
    contentType === undefined ? undefined : bodyFamilyOf(contentType)
  if (request.body === undefined) return []
  if (family === 'application/x-www-form-urlencoded')
    return [...new URLSearchParams(request.body)].flatMap(([name, value]) =>
      isSecretName(name) ? [value] : [],
    )
  if (family !== 'application/json') return []
  try {
    return secretTextsIn(JSON.parse(request.body))
  } catch {
    // The body is sent as it is; its text is masked by shape alone.
    return []
  }
}

/**
 * Lists the secrets that the requests of a node-server declaration hold in their bodies, by their value.
 *
 * Why it exists: a chat makes up the password of an account that the run itself registers and sends it as an ordinary body. A field's name hides one place; the same value stands in `password_confirmation`, in a variable of another name and in what the server prints.
 * Called by the node-server run before the server starts, and by {@link maskNodeServerConfiguration} for the saved declaration.
 * @param configuration - The declaration's requests.
 * @returns The values by how far they are masked, as those of an answer are ({@link LearnedValues}); one under 8 characters is not among them.
 * @example declaredBodySecretsOf({ request }).secrets // => ['k3J9xQ2mV8aZ']
 */
export function declaredBodySecretsOf({
  request,
  additionalRequests = [],
}: Pick<
  NodeServerConfiguration,
  'request' | 'additionalRequests'
>): LearnedValues {
  const values = [request, ...(additionalRequests ?? [])]
    .flatMap(secretFieldsOf)
    .filter(
      (value) =>
        value !== REDACTION_MASK &&
        !(LETTERS_ONLY.test(value) && isSecretName(value)),
    )
  return {
    secrets: cookieMaskValues(values),
    words: wordLikeCookieValues(values),
  }
}
