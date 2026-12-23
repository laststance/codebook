import { realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

import { isInsideFolder } from './isInsideFolder'
import { wikiSourceKindOf, type WikiSourceKind } from './wikiSourceKindOf'

/** Where a project path really leads and what it is to the Wiki there. */
type WikiSourcePlace = {
  filePath: string
  /** The real place, project-relative with `/` separators. */
  realPath: string
  kind: WikiSourceKind
}

/**
 * Finds the real place of a project path and what a file there is to the Wiki, so a link never lends its own name to an excluded or outside file.
 * Called before a file is opened: by {@link readWikiQuestionSource} for an indexed source, by {@link isAddedWikiSource} for an added file, and by {@link withoutExcludedSources}.
 * @param projectRoot - Canonical opened folder.
 * @param path - Project-relative path.
 * @returns The place, or `undefined` for a path that leads out of the folder.
 * @throws When the path does not resolve (`ENOENT` for a missing file).
 * @example
 * await wikiSourceAt('/repo', 'src/env.sh') // => { filePath: '/repo/.env', realPath: '.env', kind: 'excluded' } for a link to .env
 */
export async function wikiSourceAt(
  projectRoot: string,
  path: string,
): Promise<WikiSourcePlace | undefined> {
  const filePath = await realpath(join(projectRoot, path))
  if (!isInsideFolder(projectRoot, filePath)) return undefined
  const realPath = relative(projectRoot, filePath).split(sep).join('/')
  return { filePath, realPath, kind: wikiSourceKindOf(realPath) }
}
