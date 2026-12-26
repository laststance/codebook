import type { ConfiguredObservation } from '../configuredStudySchemas'

import {
  canonicalInspectionKey,
  type DeclaredInspectionSpec,
} from './format28Fields'

/**
 * Lists the required inspections of a stop that its observation lists as unavailable, with the reason the observation keeps.
 * Why it exists: the run goes on without such a value, so every place that says what the run did not get asks here. Called by {@link ConfiguredBrowserRun}, {@link holdsUnmetDeclarations} and {@link unmetDeclarationNoteOf}.
 * @param observation - The observation, live or saved; a saved one may name an inspection by its index (`inspection:0`).
 * @param inspections - The stop's declared inspections.
 * @returns The missing ones in declared order, as `<mode>:<path>` with their reasons; empty when every required value was read.
 * @example unreadRequiredInspections({ unavailableValues: [{ path: 'value:todos.length', reason: '…' }] }, stop.inspections) // => [{ label: 'value:todos.length', reason: '…' }]
 */
export function unreadRequiredInspections(
  observation: Pick<ConfiguredObservation, 'unavailableValues'>,
  inspections: readonly (DeclaredInspectionSpec & { required: boolean })[],
): { label: string; reason: string }[] {
  return inspections.flatMap((inspection, index) => {
    if (!inspection.required) return []
    const label = canonicalInspectionKey(inspection)
    const missing = observation.unavailableValues.find(
      ({ path }) => path === label || path === `inspection:${index}`,
    )
    return missing ? [{ label, reason: missing.reason }] : []
  })
}
