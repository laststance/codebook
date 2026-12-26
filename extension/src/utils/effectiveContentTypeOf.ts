/** Media types whose text the history can search for secret-named fields, by the family a declared type belongs to. */
const JSON_TYPE = /^[^;]*[/+]json\s*(?:;|$)/i
const FORM_TYPE = /^application\/x-www-form-urlencoded\s*(?:;|$)/i
const PLAIN_TYPE = /^text\/plain\s*(?:;|$)/i

/** A request's own words for its body: the enumerated `contentType`, or a `content-type` among its headers. */
type BodyDeclaration = {
  contentType?: string | undefined
  headers?: Readonly<Record<string, string>> | undefined
}

/**
 * Reads the content type a declared request sends with its body.
 *
 * Why it exists: a declaration names it as `contentType`, or, for a type outside that short list (`application/merge-patch+json`), as the header `content-type`; the sender, the confirmation and the body rules need one answer. Called by {@link nodeServerRequestSchema}, {@link StudyService} and {@link maskNodeServerConfiguration}.
 * @param request - The declared request.
 * @returns The content type as it is sent, or `undefined` for a request that names none.
 * @example effectiveContentTypeOf({ headers: { 'Content-Type': 'application/merge-patch+json' } }) // => 'application/merge-patch+json'
 */
export function effectiveContentTypeOf(
  request: BodyDeclaration,
): string | undefined {
  const declared = Object.entries(request.headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'content-type',
  )
  return declared?.[1] ?? request.contentType
}

/**
 * Names the family by which a body of this type is masked before it is saved.
 *
 * Why it exists: the history masks secret-named fields of JSON and form bodies; a body of a type whose fields it cannot read must not be saved at all. Called by {@link maskNodeServerConfiguration}.
 * @param contentType - The type as it is sent.
 * @returns `application/json`, `application/x-www-form-urlencoded` or `text/plain`; `undefined` for a type whose fields cannot be read.
 * @example bodyFamilyOf('application/merge-patch+json; charset=utf-8') // => 'application/json'
 * @example bodyFamilyOf('multipart/form-data; boundary=x') // => undefined
 */
export function bodyFamilyOf(
  contentType: string,
):
  | 'application/json'
  | 'application/x-www-form-urlencoded'
  | 'text/plain'
  | undefined {
  if (JSON_TYPE.test(contentType)) return 'application/json'
  if (FORM_TYPE.test(contentType)) return 'application/x-www-form-urlencoded'
  return PLAIN_TYPE.test(contentType) ? 'text/plain' : undefined
}
