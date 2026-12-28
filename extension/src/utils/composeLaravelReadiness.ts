import { composeAdapterReadiness } from './composeAdapterReadiness'
import type {
  LaravelAdapterReadiness,
  RepositoryAdapterReadiness,
} from './readRepositoryAdapterReadiness'

/**
 * Folds the shared prerequisites into the readiness of `laravel-dev`, which the status lists only in a repository that holds a Laravel application.
 *
 * Why it stands apart from {@link composeAdapterReadiness}: that one composes an adapter every repository lists.
 * Called by `createEnvironment` for `codebook_status`.
 * @param adapters - What was found, with `laravel-dev` only beside an application.
 * @param check - Adds what every page run needs to an adapter's own gaps.
 * @param managedRunState - The run that is in the way, if any.
 * @returns The one member `laravel-dev`, or none.
 * @example composeLaravelReadiness(await readLaravelReadiness('/repo', adapters, php), check, [])['laravel-dev']?.ready // => true
 */
export function composeLaravelReadiness(
  { 'laravel-dev': laravel }: RepositoryAdapterReadiness,
  check: (specific: string[]) => { ready: boolean; missing: string[] },
  managedRunState: string[],
): { 'laravel-dev'?: LaravelAdapterReadiness } {
  if (!laravel) return {}
  return {
    'laravel-dev': composeAdapterReadiness(laravel, check, managedRunState),
  }
}
