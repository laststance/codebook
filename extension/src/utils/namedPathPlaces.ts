/** The characters that go on a name or a path. A letter with an accent is one; Japanese stands beside a path without a space (`queue.tsは`). */
const GOES_ON =
  /[\w/\-\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}]/u
/** Whether a character before a path belongs to it. Called by {@link isNamedPathStart}. @example isJoined('.') // => true */
const isJoined = (character: string): boolean =>
  character === '.' || GOES_ON.test(character)

/** Whether the character before `from` allows a standalone path match (non-path boundary or token-leading `./`). Called by {@link namedPathPlaces}. */
function isNamedPathStart(lowerText: string, from: number): boolean {
  const before = lowerText[from - 1]
  if (before === undefined || !isJoined(before)) return true
  if (before !== '/' || lowerText[from - 2] !== '.') return false
  const beforeDot = lowerText[from - 3]
  return beforeDot === undefined || !isJoined(beforeDot)
}

/** Whether the character after `end` ends a standalone path match (allowing sentence-ending periods while rejecting continued path segments or extended filenames such as `.snap`). Called by {@link namedPathPlaces}. */
function isNamedPathEnd(lowerText: string, end: number): boolean {
  const after = lowerText[end]
  if (after === undefined) return true
  if (GOES_ON.test(after)) return false
  return after !== '.' || !/\w/.test(lowerText[end + 1] ?? '')
}

/**
 * Lists the places where a question names a path on its own (accepting token-leading `./` and a sentence-ending `.`), never inside `crates/a/src/lib.rs`, `src/lib.rs.snap` or `build_project`.
 * Called by the Wiki's question path for the sources a question names, and by {@link questionIdentifiersOf}, which leaves those places out.
 * @param lowerText - The question in lower case.
 * @param lowerPath - The path in lower case.
 * @returns The start of each place, in order.
 * @example
 * namedPathPlaces('explain ./src/lib.rs.', 'src/lib.rs')     // => [10]
 * namedPathPlaces('what is build_project in ./build?', 'build') // => [27]
 */
export function namedPathPlaces(
  lowerText: string,
  lowerPath: string,
): number[] {
  const places: number[] = []
  if (!lowerPath) return places
  for (
    let from = lowerText.indexOf(lowerPath);
    from >= 0;
    from = lowerText.indexOf(lowerPath, from + 1)
  )
    if (
      isNamedPathStart(lowerText, from) &&
      isNamedPathEnd(lowerText, from + lowerPath.length)
    )
      places.push(from)
  return places
}
