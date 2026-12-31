import { BYTES_PER_MIB } from '../constants'

/** Words a size as the learner sees it in a file list, rounded up so that a file above a limit never reads as equal to it. @example mebibytesOf(51_275_366) // => '49 MiB' */
const mebibytesOf = (bytes: number): string =>
  `${Math.ceil(bytes / BYTES_PER_MIB)} MiB`

/**
 * The refusal of a file that is larger than Codebook reads of its kind, with the file, both sizes and what to do.
 * Why it exists: a limit protects the editor's own process, and the learner meets it with an application that works; so the sentence is theirs. Thrown by {@link readRepositoryBuildText} and by the readers of a chunk that the application's server sends. Callers match on this class, not on the message.
 * @example throw new BuildFileTooLargeError('.next/dev/static/chunks/app/page.js', 200_000_000, 134_217_728)
 */
export class BuildFileTooLargeError extends Error {
  constructor(
    /** The file, relative to the folder that was read. */
    file: string,
    /** Its size; `undefined` when the server sent more than the limit and the rest was not read. */
    readonly sizeBytes: number | undefined,
    limitBytes: number,
  ) {
    const size =
      sizeBytes === undefined ? 'is larger' : `has ${mebibytesOf(sizeBytes)}`
    super(
      `The file ${file} ${size}, and Codebook reads such a file up to ${mebibytesOf(limitBytes)}. Put the stop in code that a smaller file holds, such as a page that loads less, or explain the code from its source and say that it was not observed.`,
    )
    this.name = 'BuildFileTooLargeError'
  }
}
