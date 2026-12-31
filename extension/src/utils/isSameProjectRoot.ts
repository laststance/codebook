import { statSync } from 'node:fs'

/**
 * Tells whether a project root that a chat wrote names the opened project.
 *
 * Why not by comparing the texts: macOS keeps a folder's name as it was made, often with an accent as a character of its own, and a chat writes the same name in one character. The texts differ, the folder does not. Linux can hold both names side by side, so a folder that stands at the written root decides.
 * Called by {@link isWikiManifestOf}, {@link readDeepWikiManifest}, {@link withMovedWikiRoot} and {@link isLinkOfProject}; the bundled publisher compares the same way.
 *
 * @param writtenRoot - The root as a Wiki's manifest or a link of a page holds it.
 * @param projectRoot - Canonical opened folder.
 * @returns Whether both name the same folder.
 * @example isSameProjectRoot('/work/caf\u00e9', '/work/cafe\u0301') // => true, unless another folder stands at the first one
 */
export function isSameProjectRoot(
  writtenRoot: unknown,
  projectRoot: string,
): boolean {
  if (writtenRoot === projectRoot) return true
  return (
    typeof writtenRoot === 'string' &&
    writtenRoot.normalize('NFC') === projectRoot.normalize('NFC') &&
    !isAnotherFolder(writtenRoot, projectRoot)
  )
}

/**
 * Tells whether something else than the project stands at a root that a chat or an older Codebook wrote.
 * Called by {@link isSameProjectRoot} and {@link isLinkOfProject} before they take a root that differs in its text for the project's.
 * @param writtenRoot - The root as it was written.
 * @param projectRoot - Canonical opened folder.
 * @returns `false` when nothing is there, or the project itself; `true` for a place that cannot be looked at.
 * @example isAnotherFolder('/work/a+b', '/work/a b') // => true while a folder `a+b` exists
 */
export function isAnotherFolder(
  writtenRoot: string,
  projectRoot: string,
): boolean {
  try {
    const written = folderIdentityOf(writtenRoot)
    return written !== undefined && written !== folderIdentityOf(projectRoot)
  } catch {
    return true
  }
}

/** Names the folder that a path leads to by its place on the disk, whatever the path's text is; undefined where nothing stands. Called by {@link isAnotherFolder}. @example folderIdentityOf('/work/gone') // => undefined */
function folderIdentityOf(path: string): string | undefined {
  const found = statSync(path, { bigint: true, throwIfNoEntry: false })
  return found && `${found.dev}:${found.ino}`
}
