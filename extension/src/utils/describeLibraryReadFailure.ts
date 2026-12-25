/** The name of a failed system call, such as `EACCES`; the codes of Codebook's own errors have underscores. */
const SYSTEM_ERROR_NAME = /^E[A-Z0-9]+$/

/**
 * Finds the system call's error name in an error or in what caused it, since the stores wrap a failed read in an error of their own.
 * @param error - Whatever the read threw.
 * @returns The name, or `undefined` for a failure of another kind.
 * @example systemErrorNameOf(new Error('The library is not readable.', { cause: eaccesError })) // => 'EACCES'
 */
function systemErrorNameOf(error: unknown): string | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code: unknown = Reflect.get(current, 'code')
    if (typeof code === 'string' && SYSTEM_ERROR_NAME.test(code)) return code
  }
  return undefined
}

/**
 * Words why the saved replays could not be read, for the Learning Library's row, its hover text and the Quick Pick of saved replays; {@link SavedReplays} writes the technical cause to Output › Codebook beside it.
 * @param error - What the listing threw.
 * @param described - The failure in Codebook's own words, which stand for every failure that is not a system call's.
 * @returns What the learner can do about it.
 * @example describeLibraryReadFailure(eaccesError, "EACCES: permission denied, scandir '<storage>'") // => 'This account may not read the folder that holds them. …'
 */
export function describeLibraryReadFailure(
  error: unknown,
  described: string,
): string {
  const name = systemErrorNameOf(error)
  if (!name) return described
  return name === 'EACCES' || name === 'EPERM'
    ? 'This account may not read the folder that holds them. Allow it to read the folder again, then retry. Output › Codebook has the details.'
    : `The folder that holds them did not answer (${name}). Check that its disk is connected and has room, then retry. Output › Codebook has the details.`
}
