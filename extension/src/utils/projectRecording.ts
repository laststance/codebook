import type {
  RecordingContext,
  RecordingEntry,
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
 * Gives why a stop's own image was never taken, to show instead of what the film carried into the stop's pause from before the run asked for that image.
 * Why it exists: the recording keeps showing the last frame through a stop whose image is missing, so a server stop whose page had drawn nothing showed the page of an earlier moment beside the new stop's values (Cycle 0170, `/gstack-ship` pass 1); but the browser can go on drawing while the server is paused, and a frame recorded during the pause is the page at that time, so time decides, not the image's status (pass 2). The cutoff is when the run asked for the stop's image (`requestedMs`), not the stop's commit, which comes after the image's 3 s wait: a frame recorded during that wait showed, then vanished at the commit (pass 3, outside voice). The saved study keeps no earlier moment of the pause, so a frame recorded between the pause and that request (the stop's inspection, about 300 ms in Cursor run d79bd917) is still replaced. Called by {@link projectRecording} for the stop whose own recorded pause holds the playhead.
 * @param context - The saved study with its receipt times, or `undefined` for the film alone.
 * @param stop - The stop whose recorded pause holds the playhead, with its commit time; `undefined` when none does.
 * @param shownSinceMs - When the frame or gap the film shows at the playhead was recorded; `undefined` when it shows nothing yet.
 * @returns
 * - The reason of that stop's capture, when it has one and no pixels and the film shows something recorded before the run asked for the stop's image (before the stop's commit, for a capture with no request time), or nothing
 * - `undefined` when no stop's pause holds the playhead, the stop's image is not missing for a reason, or the film shows a frame or gap recorded at or after that request
 * @example
 * // A stop whose image was asked for at 1,000 ms, without an image, committed at 4,100 ms; a frame recorded at 900 ms and another at 2,800 ms:
 * missingStopImageReason(context, { id: 'server-session:1', elapsedMs: 4100 }, 900) // => 'The browser had not drawn the requested page yet: …'
 * missingStopImageReason(context, { id: 'server-session:1', elapsedMs: 4100 }, 2800) // => undefined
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
  // What the film recorded once the run asked for the stop's image is that moment's page, shown as usual.
  const cutoffMs = missedImage.requestedMs ?? stop.elapsedMs
  if (shownSinceMs !== undefined && shownSinceMs >= cutoffMs) return undefined
  return missedImage.reason
}

/** What the film shows at the playhead: its last frame or gap up to then, and when that was recorded. */
interface ShownFilm {
  frame: RecordingFrame | undefined
  missing: string | undefined
  shownSinceMs: number | undefined
}

/** The stop the replay stands at: the last one committed up to the playhead, the pause the recording sealed for it, and whether the playhead stands inside that pause or at its commit. */
interface StandingStop {
  observed: RecordingContext['study']['observations'][number] | undefined
  interval: NonNullable<RecordingContext['pausedIntervals']>[number] | undefined
  isInOwnPause: boolean
}

/**
 * Refuses a time or a saved study that does not belong to the recording; called by {@link projectRecording} first.
 * @param index - The verified recording journal.
 * @param context - The saved study, if any.
 * @param positionMs - The selected recorded time.
 * @param recordingEndMs - The last time the journal vouches for.
 * @throws When the time lies outside the verified range, or the study was recorded in another recording.
 * @example assertOfRecording(index, context, -1, 900) // throws 'Playback position is outside the verified recording range.'
 */
function assertOfRecording(
  { header }: RecordingIndex,
  context: RecordingContext | undefined,
  positionMs: number,
  recordingEndMs: number,
): void {
  if (
    !Number.isFinite(positionMs) ||
    positionMs < header.startedMs ||
    positionMs > recordingEndMs
  )
    throw new Error(
      'Playback position is outside the verified recording range.',
    )
  if (
    context &&
    (context.version !== header.version ||
      context.studyId !== header.studyId ||
      context.workspaceKey !== header.workspaceKey ||
      context.study.profile !== header.profile)
  )
    throw new Error('Playback context belongs to another recording.')
}

/**
 * Gives what the film shows at a time; called by {@link projectRecording}.
 * @param entries - The journal's entries in recorded order.
 * @param positionMs - The selected recorded time.
 * @returns The last frame, or the last gap's reason, up to then; nothing before the first of either.
 * @example filmAt([{ type: 'gap', sequence: 1, elapsedMs: 100, reason: 'hidden' }], 200) // => { frame: undefined, missing: 'hidden', shownSinceMs: 100 }
 */
function filmAt(
  entries: RecordingIndex['entries'],
  positionMs: number,
): ShownFilm {
  let shown: Exclude<RecordingEntry, { type: 'end' }> | undefined
  for (const entry of entries) {
    if (entry.elapsedMs > positionMs) break
    if (entry.type !== 'end') shown = entry
  }
  return {
    frame: shown?.type === 'frame' ? shown : undefined,
    missing: shown?.type === 'gap' ? shown.reason : undefined,
    shownSinceMs: shown?.elapsedMs,
  }
}

/**
 * Finds the stop the replay stands at; called by {@link projectRecording}.
 * @param context - The saved study, if any.
 * @param positionMs - The selected recorded time.
 * @returns The last stop committed up to then with its sealed pause; no stop before the first commit.
 * @example standingStopAt(context, 500).isInOwnPause // => true at the commit time of a stop
 */
function standingStopAt(
  context: RecordingContext | undefined,
  positionMs: number,
): StandingStop {
  const observed = context?.study.observations
    .filter((value) => value.elapsedMs <= positionMs)
    .sort((left, right) => left.elapsedMs - right.elapsedMs)
    .at(-1)
  if (!observed) return { observed, interval: undefined, isInOwnPause: false }
  const interval = context?.pausedIntervals?.find(
    (value) =>
      value.snapshotId === observed.id && value.startMs === observed.elapsedMs,
  )
  const isInInterval =
    interval !== undefined &&
    positionMs >= interval.startMs &&
    positionMs < interval.endMs
  return {
    observed,
    interval,
    isInOwnPause: positionMs === observed.elapsedMs || isInInterval,
  }
}

/**
 * Divides the standing stop's explanations into those the replay shows at the playhead and those it lists for later; called by {@link projectRecording}, whose description gives the rule.
 * @param context - The saved study, if any.
 * @param stop - The stop the replay stands at ({@link standingStopAt}).
 * @param positionMs - The selected recorded time.
 * @param recordingEndMs - The last time the journal vouches for.
 * @returns `observation`: the stop with its shown explanations, `undefined` once a stop with a debugger state was left; `laterInterpretations`: the others, each with the time it was saved.
 * @example explanationsAt(context, stop, 500, 900).laterInterpretations // => [{ id: '…', availableMs: 700, … }]
 */
function explanationsAt(
  context: RecordingContext | undefined,
  { observed, interval, isInOwnPause }: StandingStop,
  positionMs: number,
  recordingEndMs: number,
) {
  const available = (id: string) =>
    context?.interpretationAvailability.find((value) => value.id === id)
      ?.elapsedMs
  // An explanation without a receipt in the journal was saved after the recording ended.
  const savedMs = (value: { id: string }) =>
    available(value.id) ?? Number.POSITIVE_INFINITY
  // In a stop's own recorded pause that stop shows what was saved until the pause ended; everywhere else only what was saved by the playhead.
  const shownUntilMs = isInOwnPause && interval ? interval.endMs : positionMs
  const isShown = (value: { id: string }, order: number) =>
    savedMs(value) <= shownUntilMs || (isInOwnPause && order === 0)
  const savedLater = (savedAtMs: number): ExplanationSavedLater | undefined => {
    if (savedAtMs > recordingEndMs) return 'after-recording-ended'
    // Without a sealed interval the recording does not say whether the pause was still held at that time.
    if (!interval) return undefined
    return savedAtMs <= interval.endMs
      ? 'while-pause-held'
      : 'after-pause-ended'
  }
  // A stop with a debugger's state is on screen only while its own pause is; keep interpretation availability bound to that stop.
  const currentObservation =
    observed?.debugger && !isInOwnPause ? undefined : observed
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
  return { observation, laterInterpretations }
}

/**
 * Says what the recording had confirmed by the playhead about an image phase on screen; called by {@link projectRecording}.
 * @param context - The saved study, if any.
 * @param frame - The frame the film shows.
 * @param stopId - The stop on screen, if any.
 * @param positionMs - The selected recorded time.
 * @returns Whether the frame was the page while the stop's pause held, and whether the browser had finished drawing it; both `false` for a frame of the stream.
 * @example confirmationsAt(context, undefined, undefined, 500) // => { pauseConfirmed: false, rendererConfirmed: false }
 */
function confirmationsAt(
  context: RecordingContext | undefined,
  frame: RecordingFrame | undefined,
  stopId: string | undefined,
  positionMs: number,
): { pauseConfirmed: boolean; rendererConfirmed: boolean } {
  const hasPassed = (timeMs: number | undefined): boolean =>
    timeMs !== undefined && timeMs <= positionMs
  const phase =
    frame?.kind === 'phase'
      ? context?.phases.findLast(
          (phase) =>
            phase.phase === frame.phase &&
            phase.hash === frame.hash &&
            (phase.pixelsMs === undefined || phase.pixelsMs <= positionMs) &&
            (stopId === undefined ||
              !phase.snapshotId ||
              phase.snapshotId === stopId),
        )
      : undefined
  if (!phase) return { pauseConfirmed: false, rendererConfirmed: false }
  return {
    pauseConfirmed:
      hasPassed(phase.pauseVerifiedMs) && phase.snapshotId === stopId,
    rendererConfirmed:
      hasPassed(phase.rendererConfirmedMs) &&
      (!phase.snapshotId ||
        Boolean(
          context?.study.observations.some(
            (value) =>
              value.id === phase.snapshotId && value.elapsedMs <= positionMs,
          ),
        )),
  }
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
 * - `frame`, `missing`, `debugger`, `pauseConfirmed`, `rendererConfirmed`, `contextStatus`: the recorded facts at that time; inside the recorded pause of a stop whose own image was never taken, a frame or gap recorded before the run asked for that image is replaced by no `frame` and that stop's reason in `missing`, and one recorded at or after that request is shown as usual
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
  assertOfRecording(index, context, positionMs, recordingEndMs)
  const film = filmAt(index.entries, positionMs)
  const stop = standingStopAt(context, positionMs)
  const { observed, isInOwnPause } = stop
  // At a stop whose own image was never taken the replay says why there instead of what was recorded before its pause began, as the Study pane does at that stop.
  const missingStopImage = missingStopImageReason(
    context,
    isInOwnPause ? observed : undefined,
    film.shownSinceMs,
  )
  const frame = missingStopImage === undefined ? film.frame : undefined
  const { observation, laterInterpretations } = explanationsAt(
    context,
    stop,
    positionMs,
    recordingEndMs,
  )
  return {
    positionMs,
    frame,
    missing:
      missingStopImage ??
      film.missing ??
      (!frame
        ? 'No application frame was received at this position.'
        : undefined),
    observation,
    // No sealed pause interval means only the exact receipt point establishes debugger correspondence.
    debugger: isInOwnPause ? observed?.debugger : undefined,
    laterInterpretations,
    ...confirmationsAt(context, frame, observation?.id, positionMs),
    contextStatus: context ? ('available' as const) : ('unavailable' as const),
  }
}
