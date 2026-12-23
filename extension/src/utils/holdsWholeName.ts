/** A letter, digit or underscore: beside a name it makes another name (`U15` in `U152`). */
const WORD_CHARACTER = /[\p{L}\p{N}_]/u

/** Says whether two characters that touch are parts of one word. */
function areOneWord(before: string, after: string): boolean {
  return WORD_CHARACTER.test(before) && WORD_CHARACTER.test(after)
}

/**
 * Says whether a text holds a name on its own at an offset, not as a part of a longer one. A name that itself ends in a sign (`adds(_:)`) needs no gap there.
 * Called by {@link holdsWholeName} and by {@link swiftTestNameProblem}.
 * @param text - The text.
 * @param name - The name.
 * @param at - Where the name would begin.
 * @returns `true` for the whole name at that place.
 * @example isWholeNameAt('U152 keeps', 'U15', 0) // => false
 */
export function isWholeNameAt(text: string, name: string, at: number): boolean {
  return (
    text.startsWith(name, at) &&
    !areOneWord(text.slice(0, at).at(-1) ?? '', name.at(0) ?? '') &&
    !areOneWord(name.at(-1) ?? '', text.charAt(at + name.length))
  )
}

/**
 * Says whether a text holds a name on its own, not only as a part of a longer one.
 * Called by {@link createSwiftTestLineFinder} for each output line and by {@link swiftTestNameProblem} for the text before a block.
 * @param text - The text.
 * @param name - The name.
 * @returns `true` when the name stands in it.
 * @example holdsWholeName('ok U15 keeps the price', 'U15') // => true
 */
export function holdsWholeName(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1))
    if (isWholeNameAt(text, name, at)) return true
  return false
}
