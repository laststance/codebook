import type {
  ResolvedExtensionServerStop,
  ResolvedExtensionStop,
} from '../chromeExtensionContracts'
import { StudyError } from '../errors'

/**
 * Refuses two stops that resolve to the same real file, line and context although they were written differently (a link alias or a case variant).
 * @throws `STOP_DUPLICATE` with the declared 1-based indexes.
 */
export function assertNoDuplicateResolvedStops(
  stops: readonly Pick<
    ResolvedExtensionStop | ResolvedExtensionServerStop,
    'index' | 'context' | 'line' | 'absolutePath'
  >[],
): void {
  const firstSeen = new Map<string, number>()
  for (const stop of stops) {
    const key = `${stop.context}\u0000${stop.line}\u0000${stop.absolutePath}`
    const earlier = firstSeen.get(key)
    if (earlier !== undefined)
      throw new StudyError(
        'STOP_DUPLICATE',
        `Stops ${earlier} and ${stop.index} are the same.`,
      )
    firstSeen.set(key, stop.index)
  }
}
