import {
  OPEN_REPLAY_RESULT_WAIT_MS,
  REPLAY_SAVE_WAIT_MS,
  REPOSITORY_BROWSER_PROFILE,
  STUDY_REFRESH_INTERVAL_MS,
} from '../constants'
import { StudyError } from '../errors'
import type { PlaybackRequest } from '../playbackSchemas'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyRecord, StudyService } from '../service'

import { sanitizeCause } from './sanitizeCause'

/** What an open reads and sends. */
type ReplayService = Pick<
  StudyService,
  | 'causeRoots'
  | 'instanceId'
  | 'playback'
  | 'playbackController'
  | 'records'
  | 'state'
>

/** Ends a wait whose time is over without an error: what stands then is the answer. @example await waitUntil(read, 'the replay', 100).catch(goOnAfterTimeout) */
function goOnAfterTimeout(error: unknown): void {
  if (!(error instanceof WaitTimeoutError)) throw error
}

/** Refuses an open that a newer choice took the place of; the learner's replay stays. @example throw replacedOpen(instanceId) */
function replacedOpen(instanceId: string): StudyError {
  return new StudyError(
    'STALE_PLAYBACK',
    'Another replay was opened, or this one was closed, before it stood on the screen.',
    undefined,
    `Leave it as it is and tell the learner. codebook://${instanceId}/playback says what stands now. Send the open again only when they still want this replay.`,
  )
}

/** Whether the editor still writes the study or the recording of an ended page run. @example isBeingSaved(service, record) // => true for a moment after codebook_stop */
function isBeingSaved(service: ReplayService, record: StudyRecord): boolean {
  if (record.profile !== REPOSITORY_BROWSER_PROFILE || !record.stopped)
    return false
  const { historyOutcome, recording } = service.state(record)
  return (
    historyOutcome.status === 'pending' || recording.contextStatus === 'pending'
  )
}

/**
 * Waits for the editor to write what an ended run recorded; called by {@link openReplayForChat} before the open.
 * The study and the recording follow the end of a run by a moment. An open in between failed, or showed the run without its end.
 * @param service - Knows the run and the playback.
 * @param runId - The run the open names. A saved study, a run that has not ended and one with nothing left to write are not waited for.
 * @param signal - Ends the wait when the chat takes its call back.
 * @returns Once it is written or could not be; after {@link REPLAY_SAVE_WAIT_MS} in any case, and the open then shows what is stored.
 * @throws `STALE_PLAYBACK` when the learner opened another replay meanwhile: that is the newer choice.
 * @example await runSaved(service, runId, signal)
 */
async function runSaved(
  service: ReplayService,
  runId: string | undefined,
  signal: AbortSignal | undefined,
): Promise<void> {
  const record = runId === undefined ? undefined : service.records.get(runId)
  if (!record || !isBeingSaved(service, record)) return
  const studyBefore = service.playbackController?.state().studyId
  await waitUntil(
    () => !isBeingSaved(service, record),
    'the recording',
    REPLAY_SAVE_WAIT_MS,
    signal,
    STUDY_REFRESH_INTERVAL_MS,
  ).catch(goOnAfterTimeout)
  const studyNow = service.playbackController?.state().studyId
  const ownStudy = `${service.instanceId}_${record.id}`
  if (![undefined, studyBefore, ownStudy].includes(studyNow))
    throw replacedOpen(service.instanceId)
}

/** Whether an open of `studyId` came to its end: its replay stands, its load failed, or another choice took its place. A load that the editor cancelled for a covered pane begins again by itself, so it is no end. @example isSettled(service, studyId) // => false while the recording loads */
function isSettled(service: ReplayService, studyId?: string): boolean {
  const state = service.playbackController?.state()
  return (
    state?.studyId !== studyId ||
    state?.readiness === 'ready' ||
    state?.readiness === 'failed'
  )
}

/**
 * Opens a replay for a chat with one call, whose answer says whether the chat can tell the learner that the replay is open.
 *
 * Why it exists: a chat asked to open the replay of its run read the help, the whole library and the playback state first, and then told the learner that the replay was open before it was. Called by `codebook_playback` for every `open`.
 * @param service - Knows the runs and the playback.
 * @param request - The open: the run or the study it names.
 * @param signal - Ends the waits when the chat takes its call back; a load that began goes on.
 * @param resultWaitMs - The longest wait for the replay to stand on the screen; tests shorten it.
 * @returns The playback state: ready, or, with a `nextStep`, one whose replay is not on the screen after that wait.
 * @throws What {@link StudyService.playback} refuses; `PLAYBACK_UNAVAILABLE` with the reason of a load that failed; `STALE_PLAYBACK` when the learner opened another replay or closed this one meanwhile.
 * @example await openReplayForChat(service, { instanceId, runId, action: 'open' }) // => { readiness: 'ready', … }
 */
export async function openReplayForChat(
  service: ReplayService,
  request: Extract<PlaybackRequest, { action: 'open' }>,
  signal?: AbortSignal,
  resultWaitMs = OPEN_REPLAY_RESULT_WAIT_MS,
) {
  await runSaved(service, request.runId, signal)
  const { studyId, uri } = service.playback(request)
  await waitUntil(
    () => isSettled(service, studyId),
    'the replay',
    resultWaitMs,
    signal,
  ).catch(goOnAfterTimeout)
  const state = service.playbackController?.state()
  if (state?.studyId !== studyId) throw replacedOpen(service.instanceId)
  if (state?.readiness === 'failed')
    throw new StudyError(
      'PLAYBACK_UNAVAILABLE',
      sanitizeCause(
        state.reason ?? 'The recording did not open.',
        service.causeRoots,
      ),
      undefined,
      'Tell the learner that the replay did not open, and why. No application input was sent.',
    )
  return {
    ...state,
    uri,
    nextStep:
      state?.readiness === 'ready'
        ? undefined
        : `The replay is not on the screen yet. Ask the learner to bring this window and its Application pane to the front, then read ${uri}: only readiness ready means that the replay is open.`,
  }
}
