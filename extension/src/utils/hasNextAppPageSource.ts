import { NEXT_DEFAULT_PAGE_EXTENSIONS } from '../constants'

import { findNextRouteFolder } from './findNextRouteFolder'
import { isUnlinkedRegularFile } from './isUnlinkedRegularFile'

/**
 * Says whether the App Router page an App paths manifest key names still has its source.
 *
 * Why it exists: a listing can outlive its page in the build folder, and a stale one must not win the entry path. Called by the router contest of {@link readNextRouteManifests} and by the Pages run's conflict refusal ({@link resolveNextPagesEntry}).
 * The key is untrusted manifest data: only a key of plain segments (no empty, `.` or `..` segment, no backslash or NUL) is looked up, in the App folder Next reads ({@link findNextRouteFolder}), with the project's page extensions and without following any link ({@link isUnlinkedRegularFile}).
 * @param workspace - The package root (the Next project root; the repository root for a root app).
 * @param appKey - The App paths manifest key, e.g. `/page` or `/(shop)/cart/page`.
 * @param signal - Ends the lookup with the abort reason when the run is cancelled.
 * @param pageExtensions - The extensions the project's Next reads pages with ({@link ResolvedNextPackage.pageExtensions}).
 * @returns `true` when `<app folder><appKey>.<ext>` exists for one of them; `false` when none does, the project has no App folder, or the key is not a plain path.
 * @throws The abort reason when `signal` aborts before or while a candidate is looked up.
 * @example
 * await hasNextAppPageSource('/repo', '/page') // => true in a project with app/page.tsx
 */
export async function hasNextAppPageSource(
  workspace: string,
  appKey: string,
  signal?: AbortSignal,
  pageExtensions: readonly string[] = NEXT_DEFAULT_PAGE_EXTENSIONS,
): Promise<boolean> {
  const segments = appKey.split('/').slice(1)
  if (
    !appKey.startsWith('/') ||
    /[\\\0]/.test(appKey) ||
    segments.some((segment) => !segment || segment === '.' || segment === '..')
  )
    return false
  const folder = await findNextRouteFolder(workspace, 'app')
  if (!folder) return false
  for (const extension of pageExtensions) {
    signal?.throwIfAborted()
    const isFound = await isUnlinkedRegularFile(
      workspace,
      `${folder}${appKey}.${extension}`,
    )
    // A run cancelled while the candidate was looked up ends with its abort reason, not with an answer.
    signal?.throwIfAborted()
    if (isFound) return true
  }
  return false
}
