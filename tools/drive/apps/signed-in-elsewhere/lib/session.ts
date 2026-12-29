/** The name of the cookie that a signed-in visitor carries. */
export const SESSION = 'visitor'

/** Exchanges what the other site sent back for a session. */
export function sessionFor(proof: string | null): string {
  const isProven = proof !== null && proof.startsWith('made-up-code-')
  return isProven ? 'made-up-session-0001' : ''
}
