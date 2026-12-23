import { realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

import { WIKI_FIRST_LINE_LIMIT_BYTES } from '../constants'

import { isInsideFolder } from './isInsideFolder'
import { isScriptFirstLine } from './isScriptFirstLine'
import { openWithoutFollowing } from './openWithoutFollowing'
import { wikiSourceKindOf } from './wikiSourceKindOf'

/**
 * Tells whether a file without an extension is a script, from its first {@link WIKI_FIRST_LINE_LIMIT_BYTES} bytes.
 *
 * Why: the freshness check sees only paths, and `scripts/new-check` is code while `LICENSE` is not ({@link wikiSourceKindOf} answers `needs-first-line` for both).
 * Called by {@link inspectDeepWikiFreshness} for each added file without an extension.
 *
 * @param projectRoot - Canonical opened folder.
 * @param path - Project-relative path of the file.
 * @returns `true` for a regular file inside the folder whose first line marks a script; `false` for every other file, a link out of the folder or into an excluded place, and one that cannot be read.
 * @example
 * await isScriptFile('/repo', 'scripts/new-check') // => true
 */
export async function isScriptFile(
  projectRoot: string,
  path: string,
): Promise<boolean> {
  try {
    const filePath = await realpath(join(projectRoot, path))
    if (!isInsideFolder(projectRoot, filePath)) return false
    const realKind = wikiSourceKindOf(
      relative(projectRoot, filePath).split(sep).join('/'),
    )
    if (realKind === 'excluded') return false
    const file = await openWithoutFollowing(filePath)
    try {
      if (!(await file.stat()).isFile()) return false
      const { buffer, bytesRead } = await file.read(
        Buffer.alloc(WIKI_FIRST_LINE_LIMIT_BYTES),
        0,
        WIKI_FIRST_LINE_LIMIT_BYTES,
        0,
      )
      const head = buffer.subarray(0, bytesRead).toString('utf8')
      return isScriptFirstLine(head.split('\n', 1)[0] ?? '')
    } finally {
      await file.close()
    }
  } catch {
    return false
  }
}
