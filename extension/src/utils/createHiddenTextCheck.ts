import { WIKI_HIDDEN_VALUE_MIN_CHARS } from '../constants'
import type { OneBasedLine } from '../domainTypes'

import { createValueSearch } from './createValueSearch'
import type { HiddenValue } from './hiddenValuesOf'
import { isInPieces } from './isInPieces'

/**
 * Makes the search for the hidden line of a source that a text written about it repeats.
 *
 * Why: a figure hides a value where it shows the source, but its author reads the file itself and can write the value into a sentence, an id or a field's name. A value of a few characters stands in any sentence by chance.
 * Called by {@link readFigureSource} once for a source, before anything of a figure is drawn or refused.
 *
 * @param values - What the source hides ({@link hiddenValuesOf}).
 * @returns The search: it takes a text and answers the number of the first line it repeats, or `undefined`.
 * @example
 * const hiddenLineOf = createHiddenTextCheck([{ written: 'low-entropy', line: 1, reach: 'everywhere' }])
 * hiddenLineOf('It signs in with low-entropy.') // => 1
 * hiddenLineOf('It signs in with a token.')     // => undefined
 */
export function createHiddenTextCheck(
  values: readonly HiddenValue[],
): (written: string) => OneBasedLine | undefined {
  const search = createValueSearch(
    values.filter(
      ({ written }) => written.length >= WIKI_HIDDEN_VALUE_MIN_CHARS,
    ),
  )
  // The first line of them all is the one the refusal names.
  return (written) =>
    search(written)
      .filter((found) => !isInPieces(written, found))
      .map(({ value }) => value.line)
      .toSorted((one, other) => one - other)[0]
}
