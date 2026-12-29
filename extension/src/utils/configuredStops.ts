import { OPERATIONS_CONFIG_VERSION } from '../constants'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

/**
 * One declared stop of a page's run, whatever version its configuration has.
 * Made by {@link configuredStops}: the configuration's own `source` first, then its `additionalStops`.
 * @example { participant: 'server', anchorIndex: 0, source: { path: 'app/page.tsx', hash: '9f86d081…', line: 12, column: 9 }, inspections: [], afterOperation: 1 }
 */
export type ConfiguredStop = ReturnType<typeof configuredStops>[number]

/** Expands frozen stop intent for runtime and history validators without changing old configuration hashes. @example configuredStops(configuration)[0]?.source.line // original selected line */
export function configuredStops(
  configuration: RetainedRepositoryConfiguration,
) {
  // A version 3 stop declares the operation it follows (1-based); the stops of versions 1 and 2 belong to the one action.
  if (configuration.version === OPERATIONS_CONFIG_VERSION)
    return [
      {
        participant: configuration.participant,
        anchorIndex: configuration.book.anchorIndex,
        source: configuration.source,
        inspections: configuration.inspections,
        afterOperation: configuration.afterOperation,
        // Omitted when undeclared so a stop without `hold` keeps its old shape and configuration hash.
        ...(configuration.hold ? { hold: configuration.hold } : {}),
        // The same holds for the page a stop belongs to.
        ...(configuration.page === undefined
          ? {}
          : { page: configuration.page }),
        // And for the copy of its file that the project's proxy runs.
        ...(configuration.runsIn === undefined
          ? {}
          : { runsIn: configuration.runsIn }),
      },
      ...(configuration.additionalStops ?? []),
    ]
  if (configuration.version === 2)
    return [
      {
        participant: configuration.participant,
        anchorIndex: configuration.book.anchorIndex,
        source: configuration.source,
        inspections: configuration.inspections,
      },
      ...(configuration.additionalStops ?? []),
    ]
  return [
    {
      participant: 'browser' as const,
      anchorIndex: configuration.book.anchorIndex,
      source: configuration.source,
      inspections: configuration.inspections,
    },
    ...(configuration.additionalStops ?? []).map((stop) => ({
      participant: 'browser' as const,
      anchorIndex: configuration.book.anchorIndex,
      source: { ...configuration.source, line: stop.line, column: stop.column },
      inspections: stop.inspections,
    })),
  ]
}
