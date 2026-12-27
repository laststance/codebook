import type { StopIndex } from '../domainTypes'
import {
  operationsRepositoryConfigSchema,
  type RetainedRepositoryConfiguration,
} from '../repositoryConfigSchemas'

/**
 * Says why a page stop has no place when the page has not loaded its file, for a run that goes on without it.
 *
 * Why it exists: a chat takes a component that only the server renders for page code, and a run that ended there explained nothing (Solid's todos-server, 2026-12-26). The sentence claims only what Codebook knows at that moment, so it stays true when the page loads the file later. Called by {@link ConfiguredBrowserRun} when its wait for the file is over.
 *
 * @param stop - The declared stop: its place as the run names it, and its position among the declared stops.
 * @param configuration - The run's configuration.
 * @param moment - Until when the page had not loaded the file, such as `when operation 2 was sent`.
 * @returns The sentences, with the declaration that would be right for server code when the configuration accepts one.
 * @example moduleNotLoadedReason({ place: 'src/app.tsx:22', declaredIndex: 1 }, configuration, 'when operation 2 was sent') // => 'The page had not loaded the file of declared stop src/app.tsx:22 when operation 2 was sent, so …'
 */
export function moduleNotLoadedReason(
  stop: { place: string; declaredIndex: StopIndex },
  configuration: RetainedRepositoryConfiguration,
  moment: string,
): string {
  const reason = `The page had not loaded the file of declared stop ${stop.place} ${moment}, so no breakpoint could stand there: the file may run on the server only, or the page may load it later.`
  if (!acceptsServerStop(configuration, stop.declaredIndex)) return reason
  const field =
    stop.declaredIndex === 0
      ? 'configuration.participant'
      : `configuration.additionalStops[${stop.declaredIndex - 1}].participant`
  return `${reason} For a line that runs on the server, declare participant "server" in ${field}.`
}

/**
 * Tells whether the same configuration may declare one of its stops in server code; it asks the rules every start goes through, so the advice never names a declaration they refuse (an adapter without server code, a `.svelte` file, a run with `library`).
 * @param configuration - The run's configuration.
 * @param declaredIndex - The stop's position among the declared stops.
 * @returns `true` when the configuration stays valid with that stop on the server.
 * @example acceptsServerStop(viteConfiguration, 1) // => true for a stop in src/app.tsx after an operation
 */
function acceptsServerStop(
  configuration: RetainedRepositoryConfiguration,
  declaredIndex: StopIndex,
): boolean {
  if (configuration.version !== 3) return false
  const participant = 'server' as const
  return operationsRepositoryConfigSchema.safeParse(
    declaredIndex === 0
      ? { ...configuration, participant }
      : {
          ...configuration,
          additionalStops: configuration.additionalStops?.map(
            (stop, position) =>
              position === declaredIndex - 1 ? { ...stop, participant } : stop,
          ),
        },
  ).success
}
