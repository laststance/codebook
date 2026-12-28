import {
  SOURCE_RANGE_MAX_LINES,
  SOURCE_WHOLE_ANSWER_LIMIT_BYTES,
} from '../constants'
import type { OneBasedLine } from '../domainTypes'
import { StudyError } from '../errors'
import type { RepositorySource } from '../repositorySchemas'

/**
 * Decides which lines of a source one answer gives.
 *
 * Why it exists: a file of several hundred kilobytes is more than a chat can take in one answer; its hash and line count still belong to the whole file, so a citation checks as any other.
 * Called by {@link StudyService.source}, and by `codebook_read_resource` for a source that an article cites, without a range.
 *
 * @param source - The source as read.
 * @param asked - The lines the chat asked for.
 * @returns The range, or `undefined` for the whole file.
 * @throws `LIMIT_EXCEEDED` for a long file without a range and for too many lines; `INVALID_REFERENCE` for a range that begins behind the file's last line or ends before it begins.
 * @example sourceRangeOf(source, { startLine: 40 }) // => { startLine: 40, endLine: 2039 }
 * @example sourceRangeOf(sourceOf61Lines, { startLine: 1, endLine: 200 }) // => { startLine: 1, endLine: 61 }
 */
export function sourceRangeOf(
  source: Pick<RepositorySource, 'path' | 'text' | 'lineCount'>,
  asked: { startLine?: OneBasedLine; endLine?: OneBasedLine },
): { startLine: OneBasedLine; endLine: OneBasedLine } | undefined {
  const { path, text, lineCount } = source
  if (asked.startLine === undefined && asked.endLine === undefined) {
    const bytes = Buffer.byteLength(text)
    if (bytes <= SOURCE_WHOLE_ANSWER_LIMIT_BYTES) return undefined
    throw new StudyError(
      'LIMIT_EXCEEDED',
      `${path} has ${bytes} bytes in ${lineCount} lines, more than one answer gives. Find the lines you need with your own search, then read them with codebook_source, startLine and endLine (at most ${SOURCE_RANGE_MAX_LINES} lines).`,
    )
  }
  const startLine = asked.startLine ?? 1
  // A chat asks for a file it has not seen by a round number of lines; the answer names the last line it gives.
  const endLine = Math.min(
    lineCount,
    asked.endLine ?? startLine + SOURCE_RANGE_MAX_LINES - 1,
  )
  if (startLine > endLine)
    throw new StudyError(
      'INVALID_REFERENCE',
      `${path} has ${lineCount} lines, so it has no lines ${startLine} to ${asked.endLine ?? startLine}.`,
    )
  if (endLine - startLine >= SOURCE_RANGE_MAX_LINES)
    throw new StudyError(
      'LIMIT_EXCEEDED',
      `Lines ${startLine} to ${endLine} are more than the ${SOURCE_RANGE_MAX_LINES} one answer gives. Read them in parts.`,
    )
  return { startLine, endLine }
}
