import { sha256 } from '../runtimeSupport/utils/sha256'

import { sourceLimitBytesOf } from './isShellSource'

/**
 * Tells whether a retained source is still what was cited: within its language's bound, with the cited hash and line count.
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
    Buffer.byteLength(source.text) <= sourceLimitBytesOf(source.path) &&
    sha256(source.text) === source.hash &&
    source.text.split(/\r\n|\r|\n/).length === source.lineCount
  )
}
