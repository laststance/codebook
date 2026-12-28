import { LARAVEL_ADAPTER } from '../constants'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

import { configuredStops } from './configuredStops'
import { declaresViteServerStop } from './declaresViteServerStop'

/**
 * Tells whether a configuration declares a stop whose pause names the page's request by the stamp the request carries: server code in the Vite dev server's own process, or the PHP of a `laravel-dev` run.
 *
 * Why it exists: only such a run holds the page's requests for a moment to stamp them ({@link PageRequestStamps}) and keeps the browser's record of each. Called by {@link ConfiguredBrowserRun}; the format of the saved study asks {@link declaresViteServerStop} alone.
 * @param configuration - A configuration of any version.
 * @returns `true` for a run with a server stop of one of the two kinds.
 * @example
 * declaresServedRequestStop({ version: 3, adapter: 'laravel-dev', participant: 'server', … }) // => true
 * declaresServedRequestStop({ version: 3, adapter: 'laravel-dev', participant: 'browser', … }) // => false
 */
export function declaresServedRequestStop(
  configuration: RetainedRepositoryConfiguration,
): boolean {
  if (declaresViteServerStop(configuration)) return true
  return (
    configuration.version === 3 &&
    configuration.adapter === LARAVEL_ADAPTER &&
    configuredStops(configuration).some((stop) => stop.participant === 'server')
  )
}
