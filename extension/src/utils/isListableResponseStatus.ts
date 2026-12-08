import { PAGE_REQUEST_STATUS_MAX, PAGE_REQUEST_STATUS_MIN } from '../constants'

/**
 * Says whether a response's status code is one a listed page request may name: a whole number from 100 to 999.
 * Why it exists: a `pageRequests` fact is saved with the study under a strict schema, so the log keeps no status that schema refuses and a server's unusual answer can never fail a save. Called by {@link PageRequestLog.answered}.
 * @param status - The status code of `Network.responseReceived`.
 * @returns
 * - `true` for a whole number from {@link PAGE_REQUEST_STATUS_MIN} to {@link PAGE_REQUEST_STATUS_MAX}
 * - `false` for anything else; the request then reads `answered` without a status
 * @example
 * isListableResponseStatus(999) // => true
 * isListableResponseStatus(1000) // => false
 * isListableResponseStatus(200.5) // => false
 */
export function isListableResponseStatus(status: number): boolean {
  return (
    Number.isInteger(status) &&
    status >= PAGE_REQUEST_STATUS_MIN &&
    status <= PAGE_REQUEST_STATUS_MAX
  )
}
