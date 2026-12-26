import {
  NODE_SERVER_REQUEST_BODY_LIMIT_BYTES,
  NODE_SERVER_REQUEST_PATH_LIMIT_CHARS,
  REDACTION_MASK,
} from '../constants'
import type { NodeServerConfiguration } from '../nodeServerConfigSchemas'
import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'

import { cutTextToLength } from './cutTextToLength'
import { cutTextToUtf8Bytes } from './cutTextToUtf8Bytes'
import { declaredBodySecretsOf } from './declaredBodySecretsOf'
import { bodyFamilyOf, effectiveContentTypeOf } from './effectiveContentTypeOf'
import { maskLearnerSecretData } from './maskLearnerSecretData'
import { maskNodeServerRequestBody } from './maskNodeServerRequestBody'
import { maskSecretQueryValues } from './maskSecretQueryValues'

/** Masks a path's secret query values, then cuts it to the bound the declaration has. @example maskedPath('/api?token=x') // => '/api?token=[masked]' */
function maskedPath(path: string): string {
  return cutTextToLength(
    maskSecretQueryValues(path),
    NODE_SERVER_REQUEST_PATH_LIMIT_CHARS,
  )
}

/**
 * Masks a declared body by the family of the content type it is sent with; a body of a type whose fields cannot be read is not saved.
 * Called by {@link maskRequest}. A type declared as `contentType` is always one of the readable families, so its body is saved as before.
 * @param body - The declared body.
 * @param contentType - The type it is sent with.
 * @returns The masked body within its bound, or the redaction mask.
 * @example maskedBody('--x…name="password"…', 'multipart/form-data; boundary=x') // => '[masked]'
 */
function maskedBody(body: string, contentType: string | undefined): string {
  const family =
    contentType === undefined ? undefined : bodyFamilyOf(contentType)
  if (contentType !== undefined && family === undefined) return REDACTION_MASK
  return cutTextToUtf8Bytes(
    maskNodeServerRequestBody(body, family),
    NODE_SERVER_REQUEST_BODY_LIMIT_BYTES,
  )
}

/**
 * Masks one declared request: its path and its body. Its headers are saved as declared, since a declaration that names a credential among them is refused.
 * Called by {@link maskNodeServerConfiguration} for `request` and each of `additionalRequests`.
 * @param request - The declared request.
 * @returns The request as it may stand in a saved history.
 * @example maskRequest({ method: 'GET', path: '/api?token=x' }) // => { method: 'GET', path: '/api?token=[masked]' }
 */
function maskRequest(
  request: NodeServerRequestDeclaration,
): NodeServerRequestDeclaration {
  return {
    ...request,
    path: maskedPath(request.path),
    ...(request.body === undefined
      ? {}
      : { body: maskedBody(request.body, effectiveContentTypeOf(request)) }),
  }
}

/**
 * Masks the secrets a node-server declaration can carry, its requests' path and sign-in path's query values and its request bodies' secret-named fields, so the history header stores a declaration that is safe at rest.
 * Called by {@link buildNodeServerHistoryHeader} when it builds the history header, and by {@link maskSavedServerHeader} when it serves a saved one; the SHA-256 of the original declaration is kept beside it as identity.
 * Why the cut: a mask can lengthen a value (`code=x` reads `code=[masked]`), and the header schema bounds the path ({@link NODE_SERVER_REQUEST_PATH_LIMIT_CHARS} characters) and the body ({@link NODE_SERVER_REQUEST_BODY_LIMIT_BYTES} bytes) the declaration itself is bounded by, so a request that fit the declaration would otherwise leave the run with no history. The cut comes after the mask, never before, so no cut leaves a fragment of a secret; only the stored copy is masked and cut, never the request sent.
 * @param configuration - The validated declaration.
 * @returns A copy with the request's path and body and the sign-in path (when declared) masked and, when the mask lengthened them past their bounds, cut to those bounds; everything else unchanged.
 * @example maskNodeServerConfiguration(configuration).request.path // => '/api?token=[masked]'
 */
export function maskNodeServerConfiguration(
  configuration: NodeServerConfiguration,
): NodeServerConfiguration {
  const { request, signIn, additionalRequests } = configuration
  const { secrets, words } = declaredBodySecretsOf(configuration)
  // The value of a secret field is hidden in every field of every request: a confirmation repeats it under a name that says nothing.
  const values = new Set([...secrets, ...words])
  return {
    ...configuration,
    // The sign-in route may carry a query too (`/api/login?token=…`); it is masked and cut like the request path.
    ...(signIn === undefined
      ? {}
      : { signIn: { ...signIn, path: maskedPath(signIn.path) } }),
    request: maskLearnerSecretData(maskRequest(request), values),
    ...(additionalRequests === undefined
      ? {}
      : {
          additionalRequests: maskLearnerSecretData(
            additionalRequests.map(maskRequest),
            values,
          ),
        }),
  }
}
