import { type FileIdentity, readFileIdentity } from './readFileIdentity'

/**
 * Says whether a path still names the file of a recorded identity: the same device, inode, size and modification time.
 *
 * Why it exists: the launch gate lets a Rust test start only while its binary is the one Codebook checked; a path that cannot be read any more is no file Codebook can vouch for (fail closed).
 * Called by {@link LldbSessionGate.launchVerdict} while it holds the editor's `configurationDone`.
 *
 * @param path - The path the debugger was given.
 * @param identity - The identity recorded where the binary's hash was checked.
 * @returns `true` only when all four fields read the same now.
 * @example isUnchangedFile('/repo/target/debug/deps/fallow_core-1a2b3c', identity) // => false once another build wrote the binary
 */
export function isUnchangedFile(path: string, identity: FileIdentity): boolean {
  const current = readFileIdentity(path)
  return (
    current !== undefined &&
    current.dev === identity.dev &&
    current.ino === identity.ino &&
    current.size === identity.size &&
    current.mtimeNs === identity.mtimeNs
  )
}
