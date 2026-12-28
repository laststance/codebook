import { isAbsolute, resolve } from 'node:path'

import type { ChromeExtensionConfiguration } from '../chromeExtensionConfigSchemas'

import { createExtensionBuildError } from './createExtensionBuildError'
import { isInsideFolder } from './isInsideFolder'

/**
 * Refuses, before any build starts, a stop of a built extension whose path leaves the repository by name (an absolute path or too many `..`). A source of another package of the repository (`../shared/src/a.ts`) is accepted: the build's maps decide whether it ran.
 * Called by the extension source of both adapters that build, after the project root resolved; a path that merely lies in `node_modules` was refused by the configuration schema already.
 * @param repositoryRoot - The repository's canonical path.
 * @param projectRoot - The project folder's real path, which the stops' paths are relative to.
 * @param stops - The declared stops.
 * @throws `EXTENSION_BUILD_UNSUPPORTED` with reason `stop-outside-project`, `details.field` naming `configuration.stops[i].path`; nothing started.
 * @example
 * assertBuiltStopsInsideRepository('/repo', '/repo/ext', [{ path: '../../other/a.ts', line: 1, context: 'page' }]) // throws
 */
export function assertBuiltStopsInsideRepository(
  repositoryRoot: string,
  projectRoot: string,
  stops: ChromeExtensionConfiguration['stops'],
): void {
  stops.forEach((stop, position) => {
    const lexical = resolve(projectRoot, stop.path)
    if (!isAbsolute(stop.path) && isInsideFolder(repositoryRoot, lexical))
      return
    const field = `configuration.stops[${position}].path`
    throw createExtensionBuildError(
      'EXTENSION_BUILD_UNSUPPORTED',
      'stop-outside-project',
      `${field} must be a source file inside the repository, outside node_modules.`,
      { field },
    )
  })
}
