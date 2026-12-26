import { EXTENSION_HISTORY_FORMAT_NEWER_TEXT } from '../constants'

/**
 * Refuses the header of a history that a later Codebook saved, in one sentence instead of a page of schema issues.
 *
 * Why it exists: a learner with an older Codebook in a second editor opens a replay the newer one saved; its files stay as they are, and the sentence says what to do. Called by the storage descriptors before they parse a header.
 * @param header - The parsed JSON of a header file.
 * @param newestFormat - The highest `formatVersion` this Codebook reads for the profile.
 * @throws The sentence, for a format above it.
 * @example assertKnownHistoryFormat({ formatVersion: 10 }, 9) // throws 'Recorded by a newer Codebook; update Codebook to open it.'
 */
export function assertKnownHistoryFormat(
  header: unknown,
  newestFormat: number,
): void {
  const format: unknown = Reflect.get(Object(header), 'formatVersion')
  if (typeof format === 'number' && format > newestFormat)
    throw new Error(EXTENSION_HISTORY_FORMAT_NEWER_TEXT)
}
