import type { OneBasedColumn, OneBasedLine } from '../domainTypes'

import {
  assertOneStopPerLine,
  checkDeclaredSourceFile,
  type SourceRefusal,
} from './checkDeclaredSourceFile'
import type { CheckedRustStop } from './planRustTestExecution'
import { resolveRustDeclaredStops } from './rustCargoShared'

/** A declared place with the values it asks for. */
type DeclaredPlace = {
  path: string
  hash: string
  line: OneBasedLine
  column: OneBasedColumn
}

/**
 * Checks every stop of a declaration: a file of the repository with the cited bytes, and one stop per line.
 * Called by {@link planSwiftTestExecution} and {@link planBashScriptExecution} before the learner is asked.
 * @param root - The canonical repository root.
 * @param configuration - The declaration's first stop with its inspections, and the others.
 * @param signal - Ends the checks when the run is stopped.
 * @param refuse - Builds the profile's refusal of a stop's file.
 * @returns The stops in declared order.
 * @example (await checkDeclaredStops('/repo', configuration, signal, refuse))[0]?.line // => 12
 */
export async function checkDeclaredStops(
  root: string,
  configuration: {
    source: DeclaredPlace
    inspections: CheckedRustStop['inspections']
    additionalStops?: ReadonlyArray<
      DeclaredPlace & Pick<CheckedRustStop, 'inspections'>
    >
  },
  signal: AbortSignal,
  refuse: SourceRefusal,
): Promise<CheckedRustStop[]> {
  const stops = await resolveRustDeclaredStops(
    root,
    [
      { ...configuration.source, inspections: configuration.inspections },
      ...(configuration.additionalStops ?? []),
    ],
    signal,
    (stopRoot, path, hash, index) =>
      checkDeclaredSourceFile(
        stopRoot,
        { path, hash },
        `Stop ${index} source`,
        refuse,
      ),
  )
  assertOneStopPerLine(stops, refuse)
  return stops
}
