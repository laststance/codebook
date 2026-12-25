import { sha256 } from '../runtimeSupport/utils/sha256'

/**
 * Computes the public `configurationHash` of a declaration without the values of its command line arguments, of which only the number counts.
 *
 * Why it exists: the run resource, the manifest and a saved history show the hash, and a short secret among the arguments could be guessed from it.
 * Called when a `rust-bin` or `bash-script` run is prepared.
 *
 * @param configuration - The parsed declaration.
 * @returns The SHA-256 of the other fields and `argCount`.
 * @example hashWithoutArguments({ script: 'scripts/check', args: ['--token', 'x'] }) // => the hash of { script: 'scripts/check', argCount: 2 }
 */
export function hashWithoutArguments<
  Configuration extends { args: readonly string[] },
>(configuration: Configuration): string {
  const { args, ...publicFields } = configuration
  return sha256(JSON.stringify({ ...publicFields, argCount: args.length }))
}
