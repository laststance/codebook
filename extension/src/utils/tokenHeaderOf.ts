/** What a declaration says about the header a carried token stands in. */
type TokenHeaderDeclaration = {
  header?: string | undefined
  scheme?: string | undefined
}

/** The header a token goes in when the declaration names none, and the word before it there. */
const DEFAULT_TOKEN_HEADER = 'authorization'
const DEFAULT_TOKEN_SCHEME = 'Bearer'

/**
 * Names the header a carried token is sent in, and the word before the token.
 *
 * Why it exists: most APIs read `Authorization: Bearer <token>`, so a declaration that says only where the answer holds the token means that; another header (`x-csrf-token`) carries the bare token. Called by {@link CarriedValues} when a request goes out, and by the rules of {@link nodeServerConfigSchema} for a header named twice.
 * @param token - The declared token.
 * @returns The header's name in lower case, and the scheme, `''` for the bare token.
 * @example tokenHeaderOf({}) // => { header: 'authorization', scheme: 'Bearer' }
 * @example tokenHeaderOf({ header: 'X-CSRF-Token' }) // => { header: 'x-csrf-token', scheme: '' }
 */
export function tokenHeaderOf(token: TokenHeaderDeclaration): {
  header: string
  scheme: string
} {
  const header = (token.header ?? DEFAULT_TOKEN_HEADER).toLowerCase()
  return {
    header,
    scheme:
      token.scheme ??
      (header === DEFAULT_TOKEN_HEADER ? DEFAULT_TOKEN_SCHEME : ''),
  }
}
