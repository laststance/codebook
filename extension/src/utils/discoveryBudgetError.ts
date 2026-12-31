import {
  BYTES_PER_MIB,
  MILLISECONDS_PER_SECOND,
  REPOSITORY_DISCOVERY_LIMIT_BYTES,
  REPOSITORY_DISCOVERY_TIMEOUT_MS,
} from '../constants'

/**
 * The failure of a Next build discovery whose run budget (bytes read or time) is spent, thrown by {@link readDevelopmentBundle}, {@link spendNextPagesDiscovery} and {@link readNextServerOnlyReason}.
 * {@link readNextServerOnlyReason} tells it from every other failure of a server compile read by this type, never by its message, so an unrelated error that carries the same words establishes nothing instead of ending the run; it rethrows it, and throws a new one when another failure of that read ends past the step's deadline. The name stays `Error`, so `String(error)` reads as before.
 * @example
 * try {
 *   await spendNextPagesDiscovery(cache, '/repo', signal, readStep)
 * } catch (error) {
 *   if (error instanceof DiscoveryBudgetError) String(error) // => 'Error: The files that Next built for this page have more than …'
 * }
 */
export class DiscoveryBudgetError extends Error {
  constructor() {
    super(
      `The files that Next built for this page have more than ${REPOSITORY_DISCOVERY_LIMIT_BYTES / BYTES_PER_MIB} MiB together, or searching them for the stops took longer than ${REPOSITORY_DISCOVERY_TIMEOUT_MS / MILLISECONDS_PER_SECOND} seconds. Start the run at a page that loads less, or explain the code from its source and say that it was not observed.`,
    )
  }
}
