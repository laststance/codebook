import type { RepositoryInspection } from '../repositoryConfigSchemas'

/** The part of a Node profile's declaration that holds its stops' inspections: the first stop's own and those of each additional stop. */
export type DeclaredStopInspections = {
  inspections: readonly RepositoryInspection[]
  additionalStops?: readonly { inspections: readonly RepositoryInspection[] }[]
}

/**
 * Lists the declared inspections of every stop of a Node profile's declaration, the first stop's first, so a stop's index finds its own.
 * Called by {@link addStopInspectionIssues}, {@link unreadNodeTestFacts} and {@link StudyService.unreadRequiredFacts}.
 * @param configuration - The declaration.
 * @returns One list per declared stop, in order.
 * @example declaredInspectionsByStop({ inspections: [v], additionalStops: [{ inspections: [w] }] }) // => [[v], [w]]
 */
export function declaredInspectionsByStop(
  configuration: DeclaredStopInspections,
): (readonly RepositoryInspection[])[] {
  return [
    configuration.inspections,
    ...(configuration.additionalStops ?? []).map((stop) => stop.inspections),
  ]
}
