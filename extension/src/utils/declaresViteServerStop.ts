import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

import { configuredStops } from './configuredStops'

/**
 * Tells whether a configuration declares a stop in server code that the Vite dev server runs in its own process: a server stop of a `vite-dev` run without `apiServer`.
 *
 * Why it exists: such a run is debugged in two processes Codebook owns (the page and Vite's), is matched to the page's request inside the server, and is saved as format 30, which an older Codebook lists as saved by a newer one. Called by the run ({@link ConfiguredBrowserRun}), the study format rules and {@link validateConfiguredStudyEvidence}. With `apiServer` a server stop lies in the app's own API process instead.
 * @param configuration - A configuration of any version.
 * @returns `true` for a version 3 `vite-dev` configuration with a server stop and no `apiServer`.
 * @example
 * declaresViteServerStop({ version: 3, adapter: 'vite-dev', participant: 'server', … }) // => true
 * declaresViteServerStop({ version: 3, adapter: 'vite-dev', participant: 'browser', … }) // => false
 */
export function declaresViteServerStop(
  configuration: RetainedRepositoryConfiguration,
): boolean {
  return (
    configuration.version === 3 &&
    configuration.adapter === 'vite-dev' &&
    configuration.apiServer === undefined &&
    configuredStops(configuration).some((stop) => stop.participant === 'server')
  )
}
