import { LARAVEL_ADAPTER, OPERATIONS_CONFIG_VERSION } from '../constants'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

/**
 * Says whether a run opens a page that a Laravel application serves, which alone decides that its study is saved in format 33.
 * Called by {@link studyFormatOfConfiguration}, {@link studyFormatOfEvidence} and the readers of format 33.
 * @param configuration - The run's configuration, of any version.
 * @returns `true` for a version 3 configuration of the `laravel-dev` adapter, with a stop in PHP or without one.
 * @example declaresLaravelPage({ version: 3, adapter: 'laravel-dev', … }) // => true
 */
export function declaresLaravelPage(
  configuration: Pick<RetainedRepositoryConfiguration, 'version' | 'adapter'>,
): boolean {
  return (
    configuration.version === OPERATIONS_CONFIG_VERSION &&
    configuration.adapter === LARAVEL_ADAPTER
  )
}
