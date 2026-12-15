import { statSync } from 'node:fs'

/** A file as the file system identifies it at one moment: its device and inode, its size, and its modification time in nanoseconds. Another file written over the path (a new inode) or the same file rewritten (a new size or time) reads as another identity. */
export type FileIdentity = {
  readonly dev: bigint
  readonly ino: bigint
  readonly size: bigint
  readonly mtimeNs: bigint
}

/**
 * Reads the identity of the file a path names now, following links as a program that opens the path does.
 *
 * Why it exists: Codebook checks a Rust test binary's hash before the debugger starts it, and another build can write the binary in between; the identity read where the hash is checked is compared again where the debugger's launch is let go ({@link LldbSessionGate}).
 * Called by {@link verifyRustBinaryForLaunch} around the hash check and by {@link isUnchangedFile} at the launch decision. Synchronous, so the launch decision stays one synchronous step.
 *
 * @param path - The path to read.
 * @returns The identity, or `undefined` when the path cannot be read.
 * @example readFileIdentity('/repo/target/debug/deps/fallow_core-1a2b3c') // => { dev: 16777232n, ino: 9157224n, size: 48122880n, mtimeNs: 1797066449673000000n }
 */
export function readFileIdentity(path: string): FileIdentity | undefined {
  try {
    const status = statSync(path, { bigint: true })
    return {
      dev: status.dev,
      ino: status.ino,
      size: status.size,
      mtimeNs: status.mtimeNs,
    }
  } catch {
    return undefined
  }
}
