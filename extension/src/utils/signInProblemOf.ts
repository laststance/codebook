/** Why a sign-in gave no session: the reason a chat branches on, and the words that follow `The sign-in to <path>`. */
type SignInProblem = {
  reason: 'rejected' | 'no-session-cookie' | 'no-token'
  words: string
}

/**
 * Judges the sign-in response: signed in only when it succeeded and gave something to send.
 *
 * Why it exists: a 2xx without a session cookie (or without the declared token) signs nobody in, and a redirect or error means the server refused.
 * Called by the node-server run after the sign-in response arrives.
 *
 * @param status - The HTTP status of the sign-in response.
 * @param missing - What a successful answer still lacks ({@link CarriedValues.missingSession}).
 * @returns The problem, `rejected` for every status but 2xx (3xx included); `undefined` when the session is there.
 * @example
 * signInProblemOf(302, undefined) // => { reason: 'rejected', words: 'was refused with HTTP 302' }
 */
export function signInProblemOf(
  status: number,
  missing:
    { reason: 'no-session-cookie' | 'no-token'; what: string } | undefined,
): SignInProblem | undefined {
  if (status < 200 || status > 299)
    return { reason: 'rejected', words: `was refused with HTTP ${status}` }
  return (
    missing && {
      reason: missing.reason,
      words: `answered HTTP ${status} ${missing.what}`,
    }
  )
}
