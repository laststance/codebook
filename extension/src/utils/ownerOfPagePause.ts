import type { SourcePlace } from '../domainTypes'

/** A page stop that can pause now in the file where the page stands, with what is known of its breakpoint's place. */
type StandingPageStop<Stop> = {
  stop: Stop
  /** Where the debugger has the breakpoint, as the editor and the adapter say at this moment; empty when neither says it. For a breakpoint that the run has taken back: where it stood. */
  places: readonly SourcePlace[]
  /** Whether the run has taken the breakpoint back, so that nobody can say any more whether the debugger had moved it. */
  isTakenBack: boolean
  /** Whether the columns of its built file are not stable, as in a library, so only the lines are compared. */
  isLineOnly: boolean
}

/**
 * Decides whose a pause of the page is when the debugger names only breakpoints of server stops for it, in a file in which a page stop can pause too.
 *
 * Why it exists: the editor sets a server stop's breakpoint in the page as well, and the debugger can put it and a page stop's at one place, also later, when it moves one along its line. It then names the one it set first. So the ids decide nothing, nor does the order of the events or a place that was read earlier: only the place of the pause, compared with where the breakpoints stand at this moment.
 * Called by {@link PagePauses} for each such `stopped` of the page.
 * @param place - Where the page stands, in the file; `undefined` when nobody said it.
 * @param pageStops - The page stops that can pause now in that file.
 * @param serverPlaces - Where the page's debugger has the breakpoints that it named.
 * @returns
 * - The page stop whose breakpoint stands where the page does, whatever else stands there; also one on that line which nothing rules out
 * - `server` for a hit of the server stop's breakpoint, which is nobody's pause
 * - `unknown` when nothing says where the page stands, or where a page stop's breakpoint does: the pause is the learner's then, and is never let go on
 * @example
 * ownerOfPagePause({ line: 3, column: 15 }, [{ stop, places: [{ line: 3, column: 15 }], isTakenBack: false, isLineOnly: false }], [{ line: 3, column: 15 }]) // => stop
 * ownerOfPagePause({ line: 5, column: 1 }, [{ stop, places: [{ line: 3, column: 15 }], isTakenBack: false, isLineOnly: false }], [{ line: 5, column: 1 }])  // => 'server'
 */
export function ownerOfPagePause<Stop>(
  place: SourcePlace | undefined,
  pageStops: readonly StandingPageStop<Stop>[],
  serverPlaces: readonly SourcePlace[],
): Stop | 'server' | 'unknown' {
  if (!place) return 'unknown'
  const isHere = ({ line, column }: SourcePlace, isLineOnly = false): boolean =>
    line === place.line && (isLineOnly || column === place.column)
  const standing = pageStops.find(({ places, isLineOnly }) =>
    places.some((each) => isHere(each, isLineOnly)),
  )
  if (standing) return standing.stop
  const isAtServerStop = serverPlaces.some((each) => isHere(each))
  // The debugger can name a breakpoint and the frame that stands at it by two columns of one line, so a page stop of that line is ruled out only where a server stop's is exactly here.
  const onLine = pageStops.find(
    ({ places, isTakenBack }) =>
      (isTakenBack || !isAtServerStop) &&
      places.some(({ line }) => line === place.line),
  )
  if (onLine) return onLine.stop
  return pageStops.some(({ places }) => places.length === 0)
    ? 'unknown'
    : 'server'
}
