import type {
  NodeServerDebuggerPause,
  NodeServerRequestContext,
} from '../nodeServerDebugger'

import { codebookRequestHeaderValue } from './codebookRequestHeaderValue'

/** What the request context says about a declared stop of a server run: the declared request's own work reached it, the sign-in's work did, or work no request of the run started did. */
export type RequestContextVerdict = 'declared' | 'sign-in' | 'outside'

/**
 * Tells which request's handling reached a declared stop of a node-server run, from the request-context read on its paused frame and the request that was out when the stop arrived (Issue 388, O1).
 * Why it exists: inside the declared request's window, work that the sign-in, a timer or a background job started reaches a declared line too; the request window cannot tell them apart, the request's own async context can.
 * Called by the run's classification ({@link NodeProcessRun}) and by the editor's debugger, which records whether a stop is Codebook's, so both judge a stop alike.
 * @param answer - The read's answer; `undefined` when nothing answered.
 * @param runId - The run whose requests the stop is judged against.
 * @param arrival - Whether the stop arrived while the run's sign-in request was out ({@link NodeServerDebuggerPause.inSignInAtStop}); absent or `undefined` for a stop that did not. Codebook sends the declared request only after the sign-in's response, so the declared request's value during the sign-in contradicts the sender's own state.
 * @returns
 * - `'declared'` when the stopped work runs in the declared request's context and the stop did not arrive during the sign-in
 * - `'sign-in'` when it runs in the sign-in request's context
 * - `'outside'` when it runs in the declared request's context while the sign-in was out (held, so nothing is captured before the sign-in's response gave the masker the session cookie), or in no request while the process has met a request of this run
 * - `undefined` when the answer cannot decide (no answer, no context in the process, or no request of this run met yet: the server's requests bypass the preload, or the declared request's headers are not read yet), so the request window decides as before
 * @example
 * requestContextVerdict({ kind: 'read', context: 'run-1/sign-in', seen: ['run-1/sign-in', 'run-1/declared'] }, 'run-1') // => 'sign-in'
 * requestContextVerdict({ kind: 'read', context: 'run-1/declared', seen: ['run-1/sign-in', 'run-1/declared'] }, 'run-1', { inSignInAtStop: true }) // => 'outside'
 * requestContextVerdict({ kind: 'read', context: null, seen: ['run-1/declared'] }, 'run-1') // => 'outside'
 * requestContextVerdict({ kind: 'read', context: null, seen: [] }, 'run-1') // => undefined
 */
export function requestContextVerdict(
  answer: NodeServerRequestContext | undefined,
  runId: string,
  arrival: Pick<NodeServerDebuggerPause, 'inSignInAtStop'> = {},
): RequestContextVerdict | undefined {
  if (answer?.kind !== 'read') return undefined
  const declared = codebookRequestHeaderValue(runId, 'declared')
  const signIn = codebookRequestHeaderValue(runId, 'sign-in')
  // Codebook has not sent the declared request while the sign-in is out: its value then is no work of that request, so the stop is held outside it.
  if (answer.context === declared)
    return arrival.inSignInAtStop ? 'outside' : 'declared'
  if (answer.context === signIn) return 'sign-in'
  // Work outside every request of the run counts as outside only once the process has met one: otherwise its requests may not pass the preload at all.
  return answer.seen.some((value) => value === declared || value === signIn)
    ? 'outside'
    : undefined
}
