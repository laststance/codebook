import { momentBeforeBets } from '../replayFigures/heldExplanation'
import type { SavedFigure } from '../replayFigures/resolveExplainer'

/** What the opening position needs of a verified recording journal. */
interface RecordingSpan {
  readonly header: { readonly startedMs: number }
  readonly entries: readonly {
    readonly type: string
    readonly elapsedMs: number
  }[]
  readonly endMs?: number
  readonly lastVerifiedMs: number
}

/** Finds the time of the first stop inside a recording. Called by {@link openingPlaybackPosition}. @example firstStopOf(index, [{ elapsedMs: 2_400 }, { elapsedMs: 900 }]) // => 900 */
function firstStopOf(
  index: RecordingSpan,
  stops: readonly { elapsedMs: number }[] = [],
): number | undefined {
  const endMs = index.endMs ?? index.lastVerifiedMs
  return stops
    .map(({ elapsedMs }) => elapsedMs)
    .filter((ms) => ms >= index.header.startedMs && ms <= endMs)
    .sort((left, right) => left - right)[0]
}

/**
 * Chooses the moment a browser replay opens at when the learner has not moved it in this window; {@link ReplayOpening.loadPlayback} hands it to the playback controller with the recording.
 * Why: every other replay opens at its first stop, and a recording's first milliseconds hold neither a frame nor a stop, so it opened on an empty pane with "No application frame was received at this position." (seen natively).
 * @param index - The verified recording journal, for its range and its first frame.
 * @param stops - The saved study's stops, in any order; `undefined` without a readable study.
 * @param savedMs - Where the learner left this replay; `undefined` for one they never moved.
 * @returns
 * - The saved position, unless nothing was recorded by then
 * - Otherwise the first stop inside the recording, else its first frame
 * - The saved position, or `undefined`, for a recording without either
 * @example openingPlaybackPosition(index, [{ elapsedMs: 2_400 }], undefined) // => 2_400
 * @example openingPlaybackPosition(index, [{ elapsedMs: 2_400 }], 700) // => 700, when the first frame came before
 */
export function openingPlaybackPosition(
  index: RecordingSpan,
  stops: readonly { elapsedMs: number }[] | undefined,
  savedMs: number | undefined,
): number | undefined {
  const firstStopMs = firstStopOf(index, stops)
  const firstFrameMs = index.entries.find(
    ({ type }) => type === 'frame',
  )?.elapsedMs
  const firstMomentMs = Math.min(
    firstStopMs ?? Number.POSITIVE_INFINITY,
    firstFrameMs ?? Number.POSITIVE_INFINITY,
  )
  // A place before the first frame and the first stop shows nothing; earlier versions saved 0.00 s for every replay they opened.
  if (savedMs !== undefined && savedMs >= firstMomentMs) return savedMs
  return firstStopMs ?? firstFrameMs ?? savedMs
}

/** Where a browser replay stood last, as {@link openingOfRecording} reads it. */
interface SavedPlace {
  readonly positionMs: number
  /** Whether the learner went there; `false` for the place Codebook opened the replay at itself. */
  readonly isOfLearner: boolean
}

/**
 * Chooses the moment a browser replay opens at, and says who chose it; {@link ReplayOpening.loadPlayback} asks it for every open.
 * @param recording.index - The verified recording journal.
 * @param recording.stops - The saved study's stops.
 * @param recording.saved - Where this replay stood last; `undefined` when another replay was watched last.
 * @param recording.figures - The figures of its explanation.
 * @returns
 * - The place the learner left, also behind an answer: whoever was there has seen it
 * - Else {@link openingPlaybackPosition}'s moment, or the last one before the first answer when the explanation asks for a guess ({@link momentBeforeBets}), with `isOwnOpening`
 * @example openingOfRecording({ index, stops: [{ elapsedMs: 2_400 }], saved: undefined, figures: [betOnThatStop] }) // => { positionMs: 900, isOwnOpening: true }, the last frame before the stop
 */
export function openingOfRecording({
  index,
  stops = [],
  saved,
  figures,
}: {
  index: RecordingSpan
  stops: readonly { elapsedMs: number }[] | undefined
  saved: SavedPlace | undefined
  figures: readonly SavedFigure[] | undefined
}): { positionMs: number | undefined; isOwnOpening: boolean } {
  const usual = openingPlaybackPosition(index, stops, undefined)
  // A place at which nothing was recorded yet is none.
  if (
    saved?.isOfLearner &&
    openingPlaybackPosition(index, stops, saved.positionMs) === saved.positionMs
  )
    return { positionMs: saved.positionMs, isOwnOpening: false }
  const moments = [
    index.header.startedMs,
    ...index.entries
      .filter(({ type }) => type === 'frame')
      .map(({ elapsedMs }) => elapsedMs),
    ...stops.map(({ elapsedMs }) => elapsedMs),
  ].sort((one, other) => one - other)
  return {
    positionMs: momentBeforeBets(figures, moments, usual),
    isOwnOpening: true,
  }
}
