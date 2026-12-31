import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'

/** A place a test's stop was declared at. */
type DeclaredTestStop = Pick<NodeTestConfiguration['source'], 'path' | 'line'>

/**
 * Lists the declared stops of a test's configuration in their order, the first stop's first, so that a stop's index finds its own.
 *
 * Why it exists: a saved test holds where each stop stood, and only its configuration says where it was declared.
 * Called by {@link readTestEventsPage}, {@link readTestEntryDetail} and {@link testReplayHistoryOf}.
 *
 * @param configuration - The configuration of the test's history.
 * @returns The declared places.
 * @example declaredTestStops(history.header.configuration)[1]?.line // => 46
 */
export function declaredTestStops({
  source,
  additionalStops = [],
}: Pick<
  NodeTestConfiguration,
  'source' | 'additionalStops'
>): DeclaredTestStop[] {
  return [source, ...additionalStops]
}
