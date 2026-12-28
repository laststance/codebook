import { PROJECT_BUILD_TIMEOUT_MS } from '../constants'

/** The adapters that build a browser extension before they load it. */
const EXTENSION_BUILD_ADAPTERS: readonly unknown[] = [
  'wxt-build',
  'project-build',
]

/**
 * Gives the time a run has on top of its whole-run limit for a build of the project's own.
 *
 * Why it exists: a build may take minutes, and the learner needs as long at the stops of such a run as at those of any other. Called where the limit of a whole run is set: by the service, a script run and a browser-extension run.
 * @param configuration - The run's declaration.
 * @returns The longest such a build may take, for a run that builds a library or a browser extension first; 0 for every other run.
 * @example
 * projectBuildAllowanceMs({ library: { packageRoot: 'packages/lib' } }) // => 1_200_000
 * projectBuildAllowanceMs({ adapter: 'vite-dev' }) // => 0
 */
export function projectBuildAllowanceMs(configuration: object): number {
  const buildsLibrary =
    'library' in configuration && configuration.library !== undefined
  const buildsExtension =
    'adapter' in configuration &&
    EXTENSION_BUILD_ADAPTERS.includes(configuration.adapter)
  return buildsLibrary || buildsExtension ? PROJECT_BUILD_TIMEOUT_MS : 0
}
