import type { KnownValueMask } from './createKnownValueMaskStage'

/** Says how many characters a stage holds back for the values a run knows by now. */
function holdbackOf(knownValues: KnownValueMask): number {
  const holdback = knownValues.holdback()
  if (holdback !== Number.POSITIVE_INFINITY) return holdback
  const forms = knownValues.forms?.()
  return forms
    ? forms.reduce((longest, { length }) => Math.max(longest, length), 0)
    : Number.MAX_SAFE_INTEGER
}

/**
 * Gives a run's mask as it stands by now, also while an answer is awaited that may name another value.
 *
 * Why it exists: a stage with the run's own mask keeps everything back until that answer. Where a text waits for the answer before the stages, or the run learns no more, a stage holds back only what may still become a value the run knows. Called by {@link ArrivalOrderedOutput} for its stages, and by the node-server run for its waiting history ({@link HeldServerHistory}).
 * @param knownValues - The run's mask; every member is still read at call time.
 * @returns The mask with a holdback that is never infinite.
 * @example masksKnownSoFar({ ...known, holdback: () => Infinity, forms: () => ['hunter2'] }).holdback() // => 7
 */
export function masksKnownSoFar(knownValues: KnownValueMask): KnownValueMask {
  return { ...knownValues, holdback: () => holdbackOf(knownValues) }
}
