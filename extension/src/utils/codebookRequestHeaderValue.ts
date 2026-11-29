/** Which request of a node-server run one request is: the sign-in that precedes the declared request, or the declared request itself. */
export type CodebookRequestRole = 'sign-in' | 'declared'

/**
 * Builds the `x-codebook-request` value of one request a node-server run sends: the run id and the request's role.
 * Why it exists: the two requests of a run with sign-in carry the same `x-codebook-run`, so the server's request context needs a value of its own per request to tell the sign-in's work from the declared request's (Issue 388, O1).
 * Called by {@link sendDeclaredRequest} for the header, and by {@link requestContextVerdict} to read the context a stop's work runs in.
 * @param runId - The service's run id.
 * @param role - The request's role in the run.
 * @returns `<runId>/sign-in` or `<runId>/declared`.
 * @example codebookRequestHeaderValue('run-1', 'declared') // => 'run-1/declared'
 */
export function codebookRequestHeaderValue(
  runId: string,
  role: CodebookRequestRole,
): `${string}/${CodebookRequestRole}` {
  return `${runId}/${role}`
}
