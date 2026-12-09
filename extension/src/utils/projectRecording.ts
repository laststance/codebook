import type {
  RecordingContext,
  RecordingFrame,
  RecordingIndex,
} from '../recordingSchemas'

/**
 * When an explanation that the replay shows before its own saved time was saved, measured against the selected stop's recorded pause.
 * {@link projectRecording} sets it and the Study pane turns it into a sentence with {@link savedLaterNote}.
 */
export type ExplanationSavedLater =
  'while-pause-held' | 'after-pause-ended' | 'after-recording-ended'

/** One saved explanation as the replay shows it at the selected time. `savedLater` is present when it is shown before the time it was saved and the recording tells when that was; it is absent for an explanation shown from its saved time on, and for one saved within the recording at a stop whose pause the recording did not seal. */
export type ShownInterpretation =
  RecordingContext['study']['observations'][number]['interpretations'][number] & {
    savedLater?: ExplanationSavedLater
  }

/**
 * Gives why a stop's own image was never taken, to show instead of what the film carried into the stop's pause from before that pause began.
 * Why it exists: the recording keeps showing the last frame through a stop whose image is missing, so a server stop whose page had drawn nothing showed the page of an earlier moment beside the new stop's values (Cycle 0170, `/gstack-ship` pass 1); but the browser can go on drawing while the server is paused, and a frame recorded during the pause is the page at that time, so time decides, not the image's status (pass 2). The cutoff is when the run first received the stop's pause (`pausedMs`), which a context of Codebook 0.2.167 or later keeps on such a phase: a frame recorded between the pause and the image request (the stop's inspection, about 300 ms in Cursor run d79bd917) is the paused page too (Cycle 0171, Task 2). A context of 0.2.166 or older keeps no pause time, so its cutoff is when the run asked for the stop's image (`requestedMs`), and a frame of the inspection is still replaced there; for a capture with neither, the stop's commit, which comes after the image's 3 s wait (a frame recorded during that wait showed, then vanished at the commit: Cycle 0170, pass 3, outside voice). Called by {@link projectRecording} for the stop whose own recorded pause holds the playhead.
 * @param context - The saved study with its receipt times, or `undefined` for the film alone.
 * @param stop - The stop whose recorded pause holds the playhead, with its commit time; `undefined` when none does.
 * @param shownSinceMs - When the frame or gap the film shows at the playhead was recorded; `undefined` when it shows nothing yet.
 * @returns
 * - The reason of that stop's capture, when it has one and no pixels and the film shows something recorded before the cutoff (the pause; for a context without a pause time, the image request; for a capture with neither, the stop's commit), or nothing
 * - `undefined` when no stop's pause holds the playhead, the stop's image is not missing for a reason, or the film shows a frame or gap recorded at or after the cutoff
 * @example
 * // A stop first received at 700 ms, its image asked for at 1,000 ms and missed, committed at 4,100 ms; a frame recorded at 500 ms and another at 900 ms:
 * missingStopImageReason(context, { id: 'server-session:1', elapsedMs: 4100 }, 500) // => 'The browser had not drawn the requested page yet: …'
 * missingStopImageReason(context, { id: 'server-session:1', elapsedMs: 4100 }, 900) // => undefined; without pausedMs in the context, the reason, since 900 ms is before the request
 */
function missingStopImageReason(
  context: RecordingContext | undefined,
  stop: { id: string; elapsedMs: number } | undefined,
  shownSinceMs: number | undefined,
): string | undefined {
  if (!stop) return undefined
  const missedImage = context?.phases.find(
    (phase) =>
      phase.snapshotId === stop.id &&
      phase.hash === undefined &&
      phase.reason !== undefined,
  )
  if (!missedImage) return undefined
  // What the film recorded once the stop paused is that moment's page, shown as usual; a context without the pause's time cuts off at the image request, then at the commit.
  const cutoffMs =
    missedImage.pausedMs ?? missedImage.requestedMs ?? stop.elapsedMs
  if (shownSinceMs !== undefined && shownSinceMs >= cutoffMs) return undefined
  return missedImage.reason
}

/**
 * Selects what the replay shows at one recorded time, for {@link PlaybackController}, the Study workspace and the article links of {@link RepositoryBookStore}.
 *
 * Recorded facts (frame, source, debugger state, phases, confirmations) appear only from their own time. An explanation appears from the time it was saved, with one exception: while the playhead stands in a stop's own recorded pause (its commit time, or inside its sealed paused interval), that stop shows every explanation saved before the pause ended and its first saved explanation (the first of its saved list, which is kept in the order of saving) whenever that was saved. Such an explanation carries `savedLater`, with one exception: at a stop whose pause the recording did not seal (no entry in `pausedIntervals`: a stop without native debugger state, or a pause whose end was not observed), a first explanation saved within the recording is shown without `savedLater`, because the recording does not say whether the pause was still held then. Every other explanation later than the playhead stays in `laterInterpretations`.
 *
 * @param index - The verified recording journal.
 * @param context - The saved study with its receipt times; `undefined` projects the film alone.
 * @param positionMs - The selected recorded time, in milliseconds of the recording's clock.
 * @returns
 * - `observation`: the stop selected at that time with the explanations shown there, or `undefined` when no stop is selected
 * - `laterInterpretations`: the last committed stop's explanations that are later than the playhead and not shown, each with `availableMs` (`null` when it was saved after the recording ended)
 * - `frame`, `missing`, `debugger`, `pauseConfirmed`, `rendererConfirmed`, `contextStatus`: the recorded facts at that time; inside the recorded pause of a stop whose own image was never taken, a frame or gap recorded before that stop's pause began (in a context of Codebook 0.2.166 or older, which keeps no pause time: before the run asked for that image) is replaced by no `frame` and that stop's reason in `missing`, and one recorded at or after that moment is shown as usual
 * @throws When the position is outside the verified range, or the context belongs to another recording.
 * @example
 * // A stop committed at 500 ms and held until 900 ms, explained at 700 ms:
 * projectRecording(index, context, 500).observation?.interpretations[0]?.savedLater // => 'while-pause-held'
 * projectRecording(index, context, 700).observation?.interpretations[0]?.savedLater // => undefined
 */
export function projectRecording(
  index: RecordingIndex,
  context: RecordingContext | undefined,
  positionMs: number,
) {
  const recordingEndMs = index.endMs ?? index.lastVerifiedMs
  if (
    !Number.isFinite(positionMs) ||
    positionMs < index.header.startedMs ||
    positionMs > recordingEndMs
  )
    throw new Error(
      'Playback position is outside the verified recording range.',
    )
  if (
    context &&
    (context.version !== index.header.version ||
      context.studyId !== index.header.studyId ||
      context.workspaceKey !== index.header.workspaceKey ||
      context.study.profile !== index.header.profile)
  )
    throw new Error('Playback context belongs to another recording.')
  let frame: RecordingFrame | undefined,
    missing: string | undefined,
    shownSinceMs: number | undefined
  for (const entry of index.entries) {
    if (entry.elapsedMs > positionMs) break
    if (entry.type === 'frame') {
      frame = entry
      missing = undefined
      shownSinceMs = entry.elapsedMs
    }
    if (entry.type === 'gap') {
      missing = entry.reason
      frame = undefined
      shownSinceMs = entry.elapsedMs
    }
  }
  const observed = context?.study.observations
    .filter((value) => value.elapsedMs <= positionMs)
    .sort((left, right) => left.elapsedMs - right.elapsedMs)
    .at(-1)
  const interval = context?.pausedIntervals?.find(
    (value) =>
      value.snapshotId === observed?.id && value.startMs === observed.elapsedMs,
  )
  const hasHistoricalState = Boolean(
    observed &&
    (positionMs === observed.elapsedMs ||
      (interval &&
        positionMs >= interval.startMs &&
        positionMs < interval.endMs)),
  )
  // At a stop whose own image was never taken the replay says why there instead of what was recorded before its pause began, as the Study pane does at that stop.
  const missingStopImage = missingStopImageReason(
    context,
    hasHistoricalState ? observed : undefined,
    shownSinceMs,
  )
  if (missingStopImage !== undefined) {
    frame = undefined
    missing = missingStopImage
  }
  const currentObservation =
    observed?.debugger && !hasHistoricalState ? undefined : observed
  const available = (id: string) =>
    context?.interpretationAvailability.find((value) => value.id === id)
      ?.elapsedMs
  // An explanation without a receipt in the journal was saved after the recording ended.
  const savedMs = (value: { id: string }) =>
    available(value.id) ?? Number.POSITIVE_INFINITY
  // In a stop's own recorded pause that stop shows what was saved until the pause ended; everywhere else only what was saved by the playhead.
  const shownUntilMs =
    hasHistoricalState && interval ? interval.endMs : positionMs
  const isShown = (value: { id: string }, order: number) =>
    savedMs(value) <= shownUntilMs || (hasHistoricalState && order === 0)
  const savedLater = (savedAtMs: number): ExplanationSavedLater | undefined => {
    if (savedAtMs > recordingEndMs) return 'after-recording-ended'
    // Without a sealed interval the recording does not say whether the pause was still held at that time.
    if (!interval) return undefined
    return savedAtMs <= interval.endMs
      ? 'while-pause-held'
      : 'after-pause-ended'
  }
  // Keep interpretation availability bound to the selected recorded source.
  const observation = currentObservation && {
    ...currentObservation,
    interpretations: currentObservation.interpretations
      .filter(isShown)
      .map((value): ShownInterpretation => {
        // An explanation shown ahead of the time it was saved at says when that was.
        const saved =
          savedMs(value) > positionMs ? savedLater(savedMs(value)) : undefined
        return saved ? { ...value, savedLater: saved } : value
      }),
  }
  const shownIds = new Set(
    observation?.interpretations.map((value) => value.id),
  )
  const laterInterpretations =
    observed?.interpretations
      .filter((value) => savedMs(value) > positionMs && !shownIds.has(value.id))
      .map((value) => ({
        ...value,
        availableMs: available(value.id) ?? null,
      })) ?? []
  const phase =
    frame?.kind === 'phase'
      ? context?.phases.findLast(
          (phase) =>
            phase.phase === frame.phase &&
            phase.hash === frame.hash &&
            (phase.pixelsMs === undefined || phase.pixelsMs <= positionMs) &&
            (!observation ||
              !phase.snapshotId ||
              phase.snapshotId === observation.id),
        )
      : undefined
  // No sealed pause interval means only the exact receipt point establishes debugger correspondence.
  const debuggerSnapshot = hasHistoricalState ? observed?.debugger : undefined
  return {
    positionMs,
    frame,
    missing:
      missing ??
      (!frame
        ? 'No application frame was received at this position.'
        : undefined),
    observation,
    debugger: debuggerSnapshot,
    laterInterpretations,
    pauseConfirmed: Boolean(
      phase?.pauseVerifiedMs !== undefined &&
      phase.pauseVerifiedMs <= positionMs &&
      phase.snapshotId === observation?.id,
    ),
    rendererConfirmed: Boolean(
      phase?.rendererConfirmedMs !== undefined &&
      phase.rendererConfirmedMs <= positionMs &&
      (!phase.snapshotId ||
        context?.study.observations.some(
          (value) =>
            value.id === phase.snapshotId && value.elapsedMs <= positionMs,
        )),
    ),
    contextStatus: context ? ('available' as const) : ('unavailable' as const),
  }
}
