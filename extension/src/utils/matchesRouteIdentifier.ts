/** One character that may continue a JavaScript or TypeScript identifier: a Unicode identifier-continue character (letters, digits and `_` of any script), `$`, or a zero-width joiner or non-joiner. Cycle 0124 review round: `πget` is one name, so `get` does not match in it. */
const IDENTIFIER_CHARACTER = /[\p{ID_Continue}$\u200C\u200D]/u

/**
 * Tells whether a lowercased source line holds a route identifier as a whole identifier, not inside a longer name.
 * Why: Cycle 0124 (F3, Issue #318) — `get`, the last part of `chrome.bookmarks.get`, matched 178 lines of P06's `fullpage.js` as a substring (`getElementById`, `targetId`) but only 14 as an identifier, and the functions whose names hold `get` filled a Wiki question's excerpt.
 * The identifier's own dots stay part of it, so `state.clipboard` matches in `this.state.clipboard.id`.
 * Identifier characters are those JavaScript allows in a name ({@link IDENTIFIER_CHARACTER}), any script included, read as whole characters: `𐐨get` is one name too, although `𐐨` takes two UTF-16 code units.
 * Called by {@link selectWikiSourceLines}'s line scores, kept lines and route anchors, and by the distinct-identifier count of {@link longFunctionWindowsOf}.
 * @param lowercasedLine - One source line, lowercased.
 * @param term - A lowercased route identifier (letters, digits, `_`, `$` and dots), as `routeTermsOf` returns it.
 * @returns `true` when the identifier occurs with no identifier character right before or right after it; `false` otherwise, and for an empty identifier.
 * @example
 * matchesRouteIdentifier('const [node] = await chrome.bookmarks.get(id)', 'get') // => true
 * matchesRouteIdentifier('document.getelementbyid(x)', 'get') // => false
 * matchesRouteIdentifier('if (this.state.clipboard.id) {', 'state.clipboard') // => true
 */
export function matchesRouteIdentifier(
  lowercasedLine: string,
  term: string,
): boolean {
  return routeIdentifierPlace(lowercasedLine, term) >= 0
}

/**
 * Finds the next place where a line holds a route identifier as a whole identifier, by the rule of {@link matchesRouteIdentifier}.
 * Called by {@link excerptLineOf} to cut a long line around the identifier it was chosen for.
 * @param lowercasedLine - One source line, lowercased.
 * @param term - A lowercased route identifier.
 * @param from - Where the search begins.
 * @returns The place's index, or `-1` when there is none.
 * @example routeIdentifierPlace('targetid.get(x)', 'get') // => 9
 */
export function routeIdentifierPlace(
  lowercasedLine: string,
  term: string,
  from = 0,
): number {
  if (!term) return -1
  // Every occurrence is checked: an embedded one (`targetId`) may come before a whole one (`.get(`).
  for (
    let start = lowercasedLine.indexOf(term, from);
    start !== -1;
    start = lowercasedLine.indexOf(term, start + 1)
  ) {
    // Whole characters, not UTF-16 halves: a character outside the Basic Multilingual Plane is two code units (Cycle 0124 /ship review).
    const before = Array.from(
      lowercasedLine.slice(Math.max(0, start - 2), start),
    ).at(-1)
    const afterCodePoint = lowercasedLine.codePointAt(start + term.length)
    const after =
      afterCodePoint === undefined
        ? undefined
        : String.fromCodePoint(afterCodePoint)
    if (
      (before === undefined || !IDENTIFIER_CHARACTER.test(before)) &&
      (after === undefined || !IDENTIFIER_CHARACTER.test(after))
    )
      return start
  }
  return -1
}
