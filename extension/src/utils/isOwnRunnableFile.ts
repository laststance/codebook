import { lstat } from 'node:fs/promises'

/**
 * Says whether a path is a regular file, not a link, that its owner may run: a compiler's exit 0 proves nothing about its output.
 * Called by {@link compileRustEnvironmentRecorder} and {@link compileSwiftCommandRecorder} for the recorder they built.
 * @param path - The program's path.
 * @returns `false` also when nothing is there.
 * @example await isOwnRunnableFile('/repo/target/.codebook-rust-environment-x/codebook-rust-recorder') // => true
 */
export async function isOwnRunnableFile(path: string): Promise<boolean> {
  const status = await lstat(path).catch(() => undefined)
  return Boolean(status?.isFile() && (status.mode & 0o100) !== 0)
}
