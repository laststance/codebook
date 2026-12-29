/** What a debugger puts where it took the middle out of a long text. */
const CUT_SIGN = '…'
/** The shortest piece of a secret beside a cut that is hidden; a shorter one is met by chance. */
const PIECE_MIN_CHARS = 8

/**
 * Finds what is left of a secret that a debugger cut in the middle: `eyJhbGciOi…x3Kq9A`.
 *
 * Why it exists: js-debug shows a long text by its start and its end, about 1,000 characters of a value and 90 of a member in an object's one line. The mask that looks for the whole secret misses both ends of a session cookie of that length.
 * Called by {@link maskLearnerSecretText}, beside the search for the whole secrets.
 * @param text - Any text that may hold such a piece.
 * @param secrets - The secrets, in every form they may stand in.
 * @returns The place of each piece of {@link PIECE_MIN_CHARS} characters or more that ends or begins at a cut, in order.
 * @example cutSecretRangesIn("sid = 'made-up-ses…sion-0001'", new Set(['made-up-session-and-more-session-0001'])) // => [{ start: 7, end: 18 }, { start: 19, end: 28 }]
 */
export function cutSecretRangesIn(
  text: string,
  secrets: ReadonlySet<string>,
): { start: number; end: number }[] {
  if (!text.includes(CUT_SIGN)) return []
  const long = [...secrets].filter(({ length }) => length > 2 * PIECE_MIN_CHARS)
  const pieces: { start: number; end: number }[] = []
  let cut = text.indexOf(CUT_SIGN)
  while (cut !== -1) {
    const after = cut + CUT_SIGN.length
    const head = Math.max(
      0,
      ...long.map((secret) => headLengthOf(text, cut, secret)),
    )
    const tail = Math.max(
      0,
      ...long.map((secret) => tailLengthOf(text, after, secret)),
    )
    // A piece can end one cut and begin the next one.
    const previousEnd = pieces.at(-1)?.end ?? 0
    const start = Math.max(previousEnd, cut - head)
    if (start < cut) pieces.push({ start, end: cut })
    if (tail > 0) pieces.push({ start: after, end: after + tail })
    cut = text.indexOf(CUT_SIGN, after)
  }
  return pieces
}

/** Measures the start of a secret that ends at a cut; of several secrets the longest piece counts. Called by {@link cutSecretRangesIn}. @example headLengthOf('made-up-s…', 9, 'made-up-session') // => 9 */
function headLengthOf(text: string, cut: number, secret: string): number {
  const opening = secret.slice(0, PIECE_MIN_CHARS)
  // The longest piece starts first.
  let start = text.indexOf(opening, Math.max(0, cut - secret.length))
  while (start !== -1 && start <= cut - PIECE_MIN_CHARS) {
    if (secret.startsWith(text.slice(start, cut))) return cut - start
    start = text.indexOf(opening, start + 1)
  }
  return 0
}

/** Measures the end of a secret that begins at a cut. Called by {@link cutSecretRangesIn}. @example tailLengthOf('…up-session', 1, 'made-up-session') // => 10 */
function tailLengthOf(text: string, after: number, secret: string): number {
  const opening = text.slice(after, after + PIECE_MIN_CHARS)
  if (opening.length < PIECE_MIN_CHARS) return 0
  let start = secret.indexOf(opening)
  while (start !== -1) {
    if (text.startsWith(secret.slice(start), after))
      return secret.length - start
    start = secret.indexOf(opening, start + 1)
  }
  return 0
}
