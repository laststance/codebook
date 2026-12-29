import type { OperationsRepositoryConfiguration } from '../repositoryConfigSchemas'

import { configuredStops } from './configuredStops'
import { declaredOperationsOf } from './declaredOperationsOf'
import { percentDecodedText } from './percentDecodedText'

/**
 * Lists the addresses that the chat wrote into a run's configuration: the entry, the addresses it opens and the pages it names.
 *
 * Why it exists: an application can keep the page a visitor came for in a cookie (`redirectTo=/dashboard/settings`). Hidden as a session's value, that page would lose its name everywhere, and what the chat itself wrote is no secret.
 * Called by {@link ConfiguredBrowserRun} before it hides the cookies of a run.
 * @param configuration - The declared run.
 * @returns Each address once, percent-decoded, as the cookie is compared.
 * @example declaredPathsOf(configuration) // => Set { '/sign-in', '/dashboard/settings' }
 */
export function declaredPathsOf(
  configuration: OperationsRepositoryConfiguration,
): ReadonlySet<string> {
  const operations = declaredOperationsOf(configuration).flatMap(
    (operation) => [
      operation.kind === 'open' ? operation.path : undefined,
      'page' in operation ? operation.page : undefined,
    ],
  )
  const stops = configuredStops(configuration).map((stop) =>
    'page' in stop ? stop.page : undefined,
  )
  return new Set(
    [configuration.entryPath, ...operations, ...stops]
      .filter((path) => typeof path === 'string')
      .map(percentDecodedText),
  )
}
