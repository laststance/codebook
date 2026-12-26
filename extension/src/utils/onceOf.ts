/**
 * Makes a function that works something out at its first call and answers the same afterwards.
 * Called by {@link readFigureSource}, whose readings are slow and seldom all needed.
 * @param work - What to work out.
 * @returns A function that answers the result.
 * @example
 * const total = onceOf(() => sum(rows))
 * total() // sums
 * total() // does not sum again
 */
export function onceOf<Result>(work: () => Result): () => Result {
  let done: { result: Result } | undefined
  return () => (done ??= { result: work() }).result
}
