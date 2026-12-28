import type { ConfiguredObservation } from '../configuredStudySchemas'

import { isHiddenFurther } from './isHiddenFurther'

/**
 * Says whether a later checkpoint keeps an observation as an earlier one saved it, its explanations aside.
 * Why it exists: a study that moves to format 31 names the declared stop of every observation, also of those an earlier format saved without it; nothing else of a captured observation may change. Called by {@link assertStudyCheckpoint}.
 * @param prior - The observation of the kept checkpoint.
 * @param next - The same observation in the checkpoint being saved.
 * @param mayHideMore - Whether the later one may hide a secret that became known since then, as the study of a Laravel page does.
 * @returns `true` when both hold the same facts, or differ only in a `declaredIndex` the later one added and in what it may hide.
 * @example isSameCapturedObservation(observation, { ...observation, declaredIndex: 0 }) // => true
 */
export function isSameCapturedObservation(
  prior: ConfiguredObservation,
  next: ConfiguredObservation,
  mayHideMore = false,
): boolean {
  const factsOf = (observation: ConfiguredObservation): string => {
    const { declaredIndex, interpretations: _, ...facts } = observation
    return JSON.stringify([
      facts,
      // An index the earlier checkpoint did not have is an addition, not a change.
      prior.declaredIndex === undefined ? null : declaredIndex,
    ])
  }
  const [kept, saved] = [factsOf(prior), factsOf(next)]
  return (
    kept === saved ||
    (mayHideMore && isHiddenFurther(JSON.parse(kept), JSON.parse(saved)))
  )
}
