import { createHash } from 'node:crypto'

/** How many characters of a text are hashed at once: the runtime sets three bytes aside for each of them, 600 MB for a build file of 200 MB. */
const TEXT_PART_CHARS = 1_048_576

/** Cuts a text into parts that encode to the same bytes as the whole: a pair of surrogates stays in one part. Called by {@link sha256}. @example [...partsOf('ab')] // => ['ab'] */
function* partsOf(text: string): Generator<string> {
  for (let start = 0; start < text.length;) {
    const end = start + TEXT_PART_CHARS
    const isPairCut = /[\uD800-\uDBFF]/.test(text.charAt(end - 1))
    const part = text.slice(start, isPairCut ? end + 1 : end)
    yield part
    start += part.length
  }
}

/** Fingerprints captured bytes when the runner or extension seals evidence. @example sha256('a').length // 64 */
export function sha256(contents: string | Buffer): string {
  const hash = createHash('sha256')
  if (typeof contents !== 'string') return hash.update(contents).digest('hex')
  for (const part of partsOf(contents)) hash.update(part)
  return hash.digest('hex')
}
