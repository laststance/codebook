/**
 * Where one attempt to send a declared request of a node-server run stands. The live run, the saved history and its replay use these words and no others:
 * - `prepared`: its window is open and its connection is checked; no byte has left
 * - `written`: its bytes were handed to the socket, and no answer has come
 * - `headers`: the server answered with its status and headers, and the response is not over
 * - `ended`: the response came whole (or was cut at the read limit)
 * - `broken`: it failed: no connection, no answer in time, or a connection that closed before the response was over
 * - `withdrawn`: it was refused before its first byte, so the same request may be tried again
 */
export type RequestAttemptState =
  'prepared' | 'written' | 'headers' | 'ended' | 'broken' | 'withdrawn'

/** The states each state may go to. A response may end without a separate word of its headers, as in a history that does not record them; an outcome is final. */
const NEXT_STATES: Readonly<
  Record<RequestAttemptState, readonly RequestAttemptState[]>
> = {
  prepared: ['written', 'broken', 'withdrawn'],
  written: ['headers', 'ended', 'broken'],
  headers: ['ended', 'broken'],
  ended: [],
  broken: [],
  withdrawn: [],
}

/**
 * Says whether an attempt may go from one state to another.
 * Called by the live exchange ({@link RequestExchange}), the history sink and the journal rules, so all three follow one table.
 * @param from - The attempt's state.
 * @param to - The state a report asks for.
 * @returns `false` for a late or repeated report, which changes nothing.
 * @example canBecome('prepared', 'headers') // => false
 */
export function canBecome(
  from: RequestAttemptState,
  to: RequestAttemptState,
): boolean {
  return NEXT_STATES[from].includes(to)
}

/**
 * Says whether a request is out: the server has it and has not finished answering, so work in the server may be its work.
 * Called by the run for the requests a stop may belong to, and by the replay for the requests that were still open at a moment.
 * @param state - The attempt's state; `undefined` for one that does not exist yet.
 * @returns `true` for `written` and `headers`.
 * @example isAttemptOut('prepared') // => false
 */
export function isAttemptOut(state: RequestAttemptState | undefined): boolean {
  return state === 'written' || state === 'headers'
}

/**
 * Says whether an attempt has its outcome.
 * Called by the run and the history, which wait for nothing more of such an attempt.
 * @param state - The attempt's state.
 * @returns `true` for `ended`, `broken` and `withdrawn`.
 * @example isAttemptOver('headers') // => false
 */
export function isAttemptOver(state: RequestAttemptState): boolean {
  return NEXT_STATES[state].length === 0
}
