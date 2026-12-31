/**
 * Gives a JSON-like value with every string in it changed; its keys, numbers and shape stay.
 * Called by {@link maskAllStringsInValue} and by {@link StudyService.explainNodeHistory} for what a chat wrote.
 * @param value - A JSON-like value.
 * @param change - Gives the text that stands in place of each one.
 * @returns A copy, in the form in which the value is written.
 * @example changeEveryString({ title: 'It keeps hunter2', steps: 2 }, (text) => text.replace('hunter2', '[masked]')) // => { title: 'It keeps [masked]', steps: 2 }
 */
export function changeEveryString<T>(
  value: T,
  change: (text: string) => string,
): T {
  const walk = (entry: unknown): unknown => {
    if (typeof entry === 'string') return change(entry)
    if (Array.isArray(entry)) return entry.map(walk)
    if (entry !== null && typeof entry === 'object')
      return Object.fromEntries(
        Object.entries(entry).map(([key, item]) => [key, walk(item)]),
      )
    return entry
  }
  // Written once first, so that a value with a method such as `toJSON` is changed in the form in which it is kept.
  return walk(JSON.parse(JSON.stringify(value))) as T
}
