import { REPOSITORY_SOURCE_LIMIT_BYTES } from '../constants'
import { sha256 } from '../runtimeSupport/utils/sha256'

/**
 * Tells whether a retained source is still what was cited: within the size of a source, with the cited hash and line count.
 * Called by {@link validateRepositoryBook} for an article's sources and by {@link assertCitedSourceStops} for a run's.
 * @param source - The retained source.
 * @returns `false` once a byte of it changed.
 * @example isIntactSource({ path: 'a.ts', text: 'a', hash: sha256('b'), lineCount: 1 }) // => false
 */
export function isIntactSource(source: {
  path: string
  text: string
  hash: string
  lineCount: number
}): boolean {
  return (
    Buffer.byteLength(source.text) <= REPOSITORY_SOURCE_LIMIT_BYTES &&
    sha256(source.text) === source.hash &&
    source.text.split(/\r\n|\r|\n/).length === source.lineCount
  )
}
