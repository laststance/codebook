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
  const endMs = index.endMs ?? index.lastVerifiedMs
  const firstStopMs = stops
    ?.map(({ elapsedMs }) => elapsedMs)
    .filter((ms) => ms >= index.header.startedMs && ms <= endMs)
    .sort((left, right) => left - right)[0]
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
