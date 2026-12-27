import { createValueSearch } from './createValueSearch'
import type { HiddenValue } from './hiddenValuesOf'

/**
 * Makes the search for a hidden value of a source in a line of another version of it.
 *
 * Why beside {@link createFigureGate}, which keeps values from every line of a page: where two versions of a file stand beside each other, also a common word tells what is behind the mask. `mode = 'test'` in one and `password = [masked]` in the other do.
 * Called by {@link readFigureSource} once for a source.
 *
 * @param values - What the source hides ({@link hiddenValuesOf}).
 * @returns The search: whether a line repeats a hidden value.
 * @example
 * const isInLine = createHiddenLineCheck([{ written: 'winter lake 77', line: 1, reach: 'everywhere' }])
 * isInLine("connect('admin', 'winter lake 77')") // => true
 * isInLine('connect(settings)')                  // => false
 */
export function createHiddenLineCheck(
  values: readonly HiddenValue[],
): (line: string) => boolean {
  const search = createValueSearch(values)
  return (line) => search(line).length > 0
}
