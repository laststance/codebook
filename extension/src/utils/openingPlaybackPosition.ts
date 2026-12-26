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

/**
 * Chooses the moment a browser replay opens at when its explanation asks for a guess, before the first stop that holds an answer ({@link momentBeforeBets}); {@link ReplayOpening.loadPlayback} asks it for every open.
 * @param index - The verified recording journal.
 * @param stops - The saved study's stops.
 * @param savedMs - Where the learner left this replay.
 * @param figures - The figures of its explanation.
 * @returns
 * - {@link openingPlaybackPosition}'s moment, when that shows no answer, and always without a question
 * - Else the first stop, when it stands before the answers
 * - Else the last frame before them, or the start of the recording
 * @example openingPositionBeforeBets(index, [{ elapsedMs: 2_400 }], undefined, [betOnThatStop]) // => 900, the last frame before the stop
 */
export function openingPositionBeforeBets(
  index: RecordingSpan,
  stops: readonly { elapsedMs: number }[] | undefined,
  savedMs: number | undefined,
  figures: readonly SavedFigure[] | undefined,
): number | undefined {
  const wished = [savedMs, undefined].map((leftAtMs) =>
    openingPlaybackPosition(index, stops, leftAtMs),
  )
  const moments = [
    index.header.startedMs,
    ...index.entries
      .filter(({ type }) => type === 'frame')
      .map(({ elapsedMs }) => elapsedMs),
    ...(stops ?? []).map(({ elapsedMs }) => elapsedMs),
    ...wished.filter((ms) => ms !== undefined),
  ].sort((one, other) => one - other)
  return momentBeforeBets(figures, moments, wished)
}
