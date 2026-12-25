import type { TextRange } from './maskedSource'

/** What is written as a value where nothing is code: a text in quotes or backticks, one whose quote never closes, and a number. An apostrophe inside a word opens nothing. */
const WRITTEN_LITERAL =
  /"(?:\\.|[^"\\])*(?:"|$)|`[^`]*(?:`|$)|“[^”]*(?:”|$)|(?<!\w)(?:[rbuf]{1,2})?'[^']*(?:'|$)|(?<!\w)\d[\w.,:]*/g

/**
 * Lists the values a document or a file of settings writes on one line: texts in quotes and numbers.
 * Called by {@link settingValueRangesOf} for what stands before a name of a secret, and by {@link maskSecretSourceValues} for a document.
 * @param text - The source.
 * @param part - The part of one line to look at.
 * @returns The values with their quotes, in order.
 * @example literalsOfWriting('lasts 15 minutes, as "x" says', { start: 0, end: 29 }).length // => 2
 */
export function literalsOfWriting(text: string, part: TextRange): TextRange[] {
  return Array.from(
    text.slice(part.start, part.end).matchAll(WRITTEN_LITERAL),
    (match) => ({
      start: part.start + match.index,
      end: part.start + match.index + match[0].length,
    }),
  )
}
