import type { NodeServerRequestContext } from '../nodeServerDebugger'

import { codebookRequestHeaderValue } from './codebookRequestHeaderValue'

/** What the request context says about a declared stop of a server run: the declared request's own work reached it, the sign-in's work did, or work no request of the run started did. */
export type RequestContextVerdict = 'declared' | 'sign-in' | 'outside'

/**
 * Tells which request's handling reached a declared stop of a node-server run, from the request-context read on its paused frame (Issue 388, O1).
 * Why it exists: inside the declared request's window, work that the sign-in, a timer or a background job started reaches a declared line too; the request window cannot tell them apart, the request's own async context can.
 * Called by the run's classification ({@link NodeProcessRun}) and by the editor's debugger, which records whether a stop is Codebook's.
 * @param answer - The read's answer; `undefined` when nothing answered.
 * @param runId - The run whose requests the stop is judged against.
 * @returns
 * - `'declared'` when the stopped work runs in the declared request's context
 * - `'sign-in'` when it runs in the sign-in request's context
 * - `'outside'` when it runs in no request of this run while the process has met a request of this run
 * - `undefined` when the answer cannot decide (no answer, no context in the process, or no request of this run met yet: the server's requests bypass the preload, or the declared request's headers are not read yet), so the request window decides as before
 * @example
 * requestContextVerdict({ kind: 'read', context: 'run-1/sign-in', seen: ['run-1/sign-in', 'run-1/declared'] }, 'run-1') // => 'sign-in'
 * requestContextVerdict({ kind: 'read', context: null, seen: ['run-1/declared'] }, 'run-1') // => 'outside'
 * requestContextVerdict({ kind: 'read', context: null, seen: [] }, 'run-1') // => undefined
 */
export function requestContextVerdict(
  answer: NodeServerRequestContext | undefined,
  runId: string,
): RequestContextVerdict | undefined {
  if (answer?.kind !== 'read') return undefined
  const declared = codebookRequestHeaderValue(runId, 'declared')
  const signIn = codebookRequestHeaderValue(runId, 'sign-in')
  if (answer.context === declared) return 'declared'
  if (answer.context === signIn) return 'sign-in'
  // Work outside every request of the run counts as outside only once the process has met one: otherwise its requests may not pass the preload at all.
  return answer.seen.some((value) => value === declared || value === signIn)
    ? 'outside'
    : undefined
}
