import type { StopIndex } from '../domainTypes'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

import { type ConfiguredStop, configuredStops } from './configuredStops'

/** A PHP stop of a page's run with its place among all declared stops. */
export type DeclaredPhpStop = {
  declaredIndex: StopIndex
} & ConfiguredStop

/**
 * Lists the stops of a `laravel-dev` run that lie in PHP.
 *
 * Why it exists: the page's stops and PHP's are declared in one list, and both debuggers, the judge of a hit and the saved study name a stop by its place in it.
 * Called by {@link planLaravelRun}, which hands the place to PHP's debugger, and by {@link PhpStops}, which gets it back with each hit: neither may count the PHP stops alone.
 * @param configuration - The declaration; none for the server of a saved session.
 * @returns The stops in declared order; empty for a run with page stops only.
 * @example declaredPhpStopsOf(configuration).map(({ declaredIndex }) => declaredIndex) // => [1] for a page stop, then one in a controller
 */
export function declaredPhpStopsOf(
  configuration: RetainedRepositoryConfiguration | undefined,
): DeclaredPhpStop[] {
  if (!configuration) return []
  return configuredStops(configuration)
    .map((stop, declaredIndex) => ({ ...stop, declaredIndex }))
    .filter(({ participant }) => participant === 'server')
}
