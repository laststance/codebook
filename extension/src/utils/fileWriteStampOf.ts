import { stat } from 'node:fs/promises'

/**
 * Reads when a file was last written and which file it is, as one comparable text.
 *
 * Why: two reads of a file that was changed and put back give the same bytes; its write time still tells that somebody saved it in between. A change of its rights or its attributes alone does not count.
 * Called by the editor's Node debugger for the file of each declared stop, at its attach and at each capture.
 *
 * @param file - The file's real path.
 * @returns The stamp, or `undefined` for a file that cannot be read now.
 * @example await fileWriteStampOf('/repo/src/job.ts') // => '1766707200123456789:4242'
 */
export async function fileWriteStampOf(
  file: string,
): Promise<string | undefined> {
  const status = await stat(file, { bigint: true }).catch(() => undefined)
  return status && `${status.mtimeNs}:${status.ino}`
}
