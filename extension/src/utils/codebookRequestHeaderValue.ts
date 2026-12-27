import { NODE_SERVER_REQUEST_LIMIT } from '../constants'
import type { RunId } from '../domainTypes'

/** Which request of a node-server run one request is: the sign-in that precedes the declared request, the declared request itself, or one of the requests declared after it (`declared-2` is the first of them). */
export type CodebookRequestRole = 'sign-in' | 'declared' | `declared-${number}`

/**
 * Names the role of a declared request by its number.
 * Called by the node-server run before it sends the request, and by {@link declaredRequestNumberOf}.
 * @param requestNumber - The request's place in the declaration, from 1.
 * @returns `declared` for the first one, as every run with one request has always sent it, else `declared-<number>`.
 * @example declaredRequestRole(2) // => 'declared-2'
 */
export function declaredRequestRole(
  requestNumber: number,
): CodebookRequestRole {
  return requestNumber === 1 ? 'declared' : `declared-${requestNumber}`
}

/**
 * Builds the `x-codebook-request` value of one request a node-server run sends: the run id and the request's role.
 * Why it exists: the requests of one run carry the same `x-codebook-run`, so the server's request context needs a value of its own per request to tell the work of one from the work of another (Issue 388, O1).
 * Called by {@link sendDeclaredRequest} for the header, and by {@link requestContextVerdict} to read the context a stop's work runs in.
 * @param runId - The service's run id.
 * @param role - The request's role in the run.
 * @returns `<runId>/<role>`.
 * @example codebookRequestHeaderValue('run-1', 'declared') // => 'run-1/declared'
 */
export function codebookRequestHeaderValue(
  runId: RunId,
  role: CodebookRequestRole,
): `${string}/${CodebookRequestRole}` {
  return `${runId}/${role}`
}

/**
 * Reads which declared request of a run an `x-codebook-request` value names.
 * Why it exists: with two requests open, only the context in which a stop's work runs says whose work it is. Called by {@link requestContextVerdict} and by the run's classification of a stop.
 * @param value - A value the server process kept, or `null` for work in no request.
 * @param runId - The run whose requests are meant.
 * @returns The request's number from 1; `undefined` for the sign-in, another run's request or no request.
 * @example declaredRequestNumberOf('run-1/declared-2', 'run-1') // => 2
 */
export function declaredRequestNumberOf(
  value: string | null,
  runId: RunId,
): number | undefined {
  for (let number = 1; number <= NODE_SERVER_REQUEST_LIMIT; number += 1)
    if (
      value === codebookRequestHeaderValue(runId, declaredRequestRole(number))
    )
      return number
  return undefined
}
