import { realpath } from 'node:fs/promises'

import { isSameWrittenRoot } from './isSameProjectRoot'
import { isWikiManifestOf } from './isWikiManifestOf'
import { isWikiMovedWithProject } from './isWikiMovedWithProject'
import { readWikiPublication } from './readWikiPublication'

/**
 * Parses the manifest of a Wiki folder when the Wiki there is the opened project's.
 *
 * Why: a published Wiki holds the absolute path of its project. It is this project's when its manifest names the opened folder, and also when it came here with the project, which was renamed, moved or cloned: its publication record, which has to name the same folder as the manifest, says where it stood ({@link isWikiMovedWithProject}). A Wiki outside the project and one without a record belong to the project the manifest names alone.
 * Trigger: {@link readDeepWikiManifest} before the reader serves or answers anything, and the extension before the browser entry or an update uses a Wiki folder.
 *
 * @param manifestBytes - The manifest file's bytes ({@link readWikiFileToOpen}).
 * @param outputDirectory - Resolved Wiki folder.
 * @param projectRoot - Canonical opened project.
 * @returns
 * - The Wiki is this project's: its manifest, whose `repositoryRoot` is the folder that the links of its pages name; the opened one unless the project moved since
 * - The Wiki of another project, or no manifest of this schema: `undefined`
 * @throws For a manifest that is no JSON; what the file system throws for a Wiki folder whose real path cannot be named.
 * @example
 * ```ts
 * await manifestOfProjectWiki(manifestBytes, '/work/new/.codebook/wiki', '/work/new') // => { schemaVersion: 1, repositoryRoot: '/work/old', pages: […], … }
 * await manifestOfProjectWiki(manifestBytes, '/shared/wiki', '/repo')                 // => undefined while the manifest names another project
 * ```
 */
export async function manifestOfProjectWiki(
  manifestBytes: Buffer,
  outputDirectory: string,
  projectRoot: string,
): Promise<{ schemaVersion: 1; repositoryRoot: string } | undefined> {
  const manifest: unknown = JSON.parse(manifestBytes.toString('utf8'))
  if (isWikiManifestOf(manifest, projectRoot)) return manifest
  const place = (await readWikiPublication(outputDirectory))?.place
  // The record says where the Wiki stood only when manifest and record name one project.
  if (
    !place ||
    !isWikiManifestOf(manifest, place.repositoryRoot, isSameWrittenRoot)
  )
    return undefined
  const realOutput = await realpath(outputDirectory)
  return isWikiMovedWithProject(place, projectRoot, realOutput)
    ? manifest
    : undefined
}
