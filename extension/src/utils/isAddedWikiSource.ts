import { WIKI_FIRST_LINE_LIMIT_BYTES } from '../constants'

import { isScriptFirstLine } from './isScriptFirstLine'
import { openWithoutFollowing } from './openWithoutFollowing'
import { systemErrorCode } from './systemErrorCode'
import { wikiSourceAt } from './wikiSourceAt'
import { wikiSourceKindOf } from './wikiSourceKindOf'

/**
 * Tells whether an added file is source the Wiki would have to index, by its real place and, for a file without an extension, its first {@link WIKI_FIRST_LINE_LIMIT_BYTES} bytes.
 *
 * Why: the freshness check sees only paths, and a link out of the project, a link to a hidden file, a submodule folder named `llama.cpp` or a `LICENSE` can never be indexed, so counting one would keep the Wiki outdated for good.
 * Called by {@link inspectDeepWikiFreshness} for each added path and by the reader's file watch for a changed file without an extension.
 *
 * @param projectRoot - Canonical opened folder.
 * @param path - Project-relative path that {@link isWikiSourceCandidate} let through.
 * @returns
 * - `true` for a regular file with a known extension, and for a script without one
 * - `true` also for a file with a known extension that cannot be opened: it is there, and the check must not call the Wiki current
 * - `false` for everything else, a file that is gone included
 * @example
 * await isAddedWikiSource('/repo', 'hud/New.swift')   // => true
 * await isAddedWikiSource('/repo', 'scripts/new-check') // => true for a `#!` script
 * await isAddedWikiSource('/repo', 'LICENSE')           // => false
 */
export async function isAddedWikiSource(
  projectRoot: string,
  path: string,
): Promise<boolean> {
  try {
    const place = await wikiSourceAt(projectRoot, path)
    if (!place || place.kind === 'excluded') return false
    const file = await openWithoutFollowing(place.filePath)
    try {
      if (!(await file.stat()).isFile()) return false
      if (place.kind === 'source') return true
      const { buffer, bytesRead } = await file.read(
        Buffer.alloc(WIKI_FIRST_LINE_LIMIT_BYTES),
        0,
        WIKI_FIRST_LINE_LIMIT_BYTES,
        0,
      )
      const head = buffer.subarray(0, bytesRead)
      // A NUL in the first bytes marks a binary that only begins like a script, such as a Python zip application.
      return (
        !head.includes(0) &&
        isScriptFirstLine(head.toString('utf8').split('\n', 1)[0] ?? '')
      )
    } finally {
      await file.close()
    }
  } catch (error) {
    return (
      wikiSourceKindOf(path) === 'source' && systemErrorCode(error) !== 'ENOENT'
    )
  }
}
