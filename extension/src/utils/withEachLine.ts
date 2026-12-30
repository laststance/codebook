import { VITE_MASKED_VALUE_MIN_CHARS } from '../constants'

/**
 * Adds to the values a mask hides each line of a value of several lines, since a program prints such a value line by line.
 * Called by the product's parts of an extension's own server, whose `.env` files can hold a key or a note of several lines.
 * @param values - The values a mask hides, as written.
 * @returns The values, then each added line of {@link VITE_MASKED_VALUE_MIN_CHARS} characters or more, each once.
 * @example withEachLine(['owner: ada\nplan: two']) // => ['owner: ada\nplan: two', 'owner: ada', 'plan: two']
 */
export function withEachLine(values: readonly string[]): string[] {
  const lines = values.flatMap((value) => value.split(/\r?\n/))
  return [
    ...new Set([
      ...values,
      ...lines
        .map((line) => line.trim())
        .filter((line) => line.length >= VITE_MASKED_VALUE_MIN_CHARS),
    ]),
  ]
}
