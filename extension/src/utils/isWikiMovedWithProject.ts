import * as path from 'node:path'

import { isInsideFolder } from './isInsideFolder'

/** The place a published Wiki was written for, as its publication record names it: the project's folder and the Wiki folder, each in the form of the system that published. */
export type WikiPublicationPlace = { repositoryRoot: string; output: string }

/**
 * Names where a folder stands in its project, for the paths of any system: a colleague's record may come from Windows. A folder that macOS keeps as `cafe` with an accent of its own comes out of a clone in one character, so the place is given in one Unicode form.
 * Called by {@link isWikiMovedWithProject} for the place of the record and for the one of now.
 * @param projectRoot - The project's absolute folder.
 * @param folder - The absolute folder of the Wiki.
 * @returns Its path from the project with `/` separators; `undefined` for the project itself and for a folder outside it.
 * @example
 * folderInProject('C:\\work\\app', 'C:\\work\\app\\.codebook\\wiki') // => '.codebook/wiki'
 * folderInProject('/repo', '/shared/wiki')                              // => undefined
 */
function folderInProject(
  projectRoot: string,
  folder: string,
): string | undefined {
  const system = projectRoot.startsWith('/') ? path.posix : path.win32
  return isInsideFolder(projectRoot, folder, system)
    ? system
        .relative(projectRoot, folder)
        .split(system.sep)
        .join('/')
        .normalize('NFC')
    : undefined
}

/**
 * Says whether a published Wiki came here with its project, which was renamed, moved or cloned: its folder stands at the same place in the opened project as in the project its record names.
 *
 * Why the place and not the folder alone: a Wiki of a checkout nested in this project, or one that somebody copied to another folder of it, lies inside the project too and belongs to somebody else. The bundled publisher draws the same line (`isMovedWithProject` of `skills/codebook/publish-wiki.mjs`).
 * Called by {@link manifestOfProjectWiki} for a Wiki whose manifest names another folder than the opened one.
 *
 * @param place - The place its publication record names.
 * @param projectRoot - Canonical opened project.
 * @param outputDirectory - The Wiki folder at its real path, so a folder behind a link is judged where it lies.
 * @returns `true` at the same place inside the project; `false` at another place and for a folder outside the project.
 * @example
 * isWikiMovedWithProject({ repositoryRoot: '/old', output: '/old/.codebook/wiki' }, '/new', '/new/.codebook/wiki')         // => true
 * isWikiMovedWithProject({ repositoryRoot: '/new/app', output: '/new/app/.codebook/wiki' }, '/new', '/new/app/.codebook/wiki') // => false
 */
export function isWikiMovedWithProject(
  place: WikiPublicationPlace,
  projectRoot: string,
  outputDirectory: string,
): boolean {
  const folder = folderInProject(projectRoot, outputDirectory)
  return (
    folder !== undefined &&
    folder === folderInProject(place.repositoryRoot, place.output)
  )
}
