/** Finds the first character that is no space or tab. Called by the parts of {@link maskSecretSourceValues} that read a source sign by sign. @example skipBlanks('a  =', 1) // => 3 */
export function skipBlanks(text: string, from: number): number {
  let index = from
  while (text[index] === ' ' || text[index] === '\t') index++
  return index
}
