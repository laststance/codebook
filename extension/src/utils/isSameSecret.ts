import { timingSafeEqual } from 'node:crypto'

/**
 * Compares a secret without telling by its time how much of it was right.
 * Called for each connection to a debugger of Codebook's own ({@link BashDebugServer}, {@link PhpProcesses}): any program of the machine can connect, and only the run's own knows the secret.
 * @param given - What the connection named.
 * @param expected - The run's secret.
 * @returns `true` only for the very same text.
 * @example isSameSecret('4f1c', '4f1d') // => false
 */
export function isSameSecret(given: string, expected: string): boolean {
  const givenBytes = Buffer.from(given)
  const expectedBytes = Buffer.from(expected)
  return (
    givenBytes.length === expectedBytes.length &&
    timingSafeEqual(givenBytes, expectedBytes)
  )
}
