import { NODE_SERVER_STATE_CHANGING_METHODS } from '../constants'

/** The headers by which a client asks a server to treat a request as one of another method. */
const METHOD_OVERRIDE_HEADERS: ReadonlySet<string> = new Set([
  'x-http-method',
  'x-http-method-override',
  'x-method-override',
])

/**
 * Says whether a declared request may change the repository's data, so the learner confirms it before it is sent.
 *
 * Why it exists: the method decides, and a server that honors a method override runs a GET as the method its header names. Called for the question before a run's requests ({@link nodeServerQuestionsOf}) and for the marks of the list it shows ({@link describeRequestList}).
 * @param request - The declared request.
 * @returns `true` for POST, PUT, PATCH and DELETE, as the method or as the value of a method-override header.
 * @example mayChangeData({ method: 'GET', headers: { 'X-HTTP-Method-Override': 'delete' } }) // => true
 */
export function mayChangeData(request: {
  method: string
  headers?: Readonly<Record<string, string>> | undefined
}): boolean {
  const overrides = Object.entries(request.headers ?? {}).flatMap(
    ([name, value]) =>
      METHOD_OVERRIDE_HEADERS.has(name.toLowerCase()) ? [value] : [],
  )
  return [request.method, ...overrides].some((method) =>
    NODE_SERVER_STATE_CHANGING_METHODS.includes(method.trim().toUpperCase()),
  )
}
