import {
  OPEN_REPLAY_RESULT_WAIT_MS,
  REPLAY_SAVE_WAIT_MS,
  STUDY_REFRESH_INTERVAL_MS,
} from '../constants'
import type { InstanceId, StudyId } from '../domainTypes'
import { StudyError } from '../errors'
import { LearningLibrary } from '../learningLibrary'
import type { PlaybackController } from '../playbackController'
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
  | 'presentationController'
  | 'recordings'
  | 'replayToOpen'
  | 'state'
>

/** Ends a wait whose time is over without an error: what stands then is the answer. @example await waitUntil(read, 'the replay', 100).catch(goOnAfterTimeout) */
function goOnAfterTimeout(error: unknown): void {
  if (!(error instanceof WaitTimeoutError)) throw error
}

/** Refuses an open that a newer choice took the place of; the learner's replay stays. @example throw replacedOpen(instanceId) */
function replacedOpen(instanceId: InstanceId): StudyError {
  return new StudyError(
    'STALE_PLAYBACK',
    'Another replay was opened, or this one was closed, before it stood on the screen.',
    undefined,
    `Leave it as it is and tell the learner. codebook://${instanceId}/playback says what stands now. Send the open again only when they still want this replay.`,
  )
}

/** Refuses an open whose replay cannot be shown, with the reason in the learner's words. @example throw unavailableReplay(service, error, 'Tell the learner …') */
function unavailableReplay(
  { causeRoots }: ReplayService,
  reason: unknown,
  next: string,
): StudyError {
  return new StudyError(
    'PLAYBACK_UNAVAILABLE',
    sanitizeCause(String(reason), causeRoots),
    undefined,
    next,
  )
}

/** Whether the editor still writes the study or the recording of an ended page run. @example isBeingSaved(service, record) // => true for a moment after codebook_stop */
function isBeingSaved(service: ReplayService, record: StudyRecord): boolean {
  const { historyOutcome, recording } = service.state(record)
  return (
    historyOutcome.status === 'pending' || recording.contextStatus === 'pending'
  )
}

/**
 * Waits for the editor to write what an ended run recorded; called by {@link prepareReplay} before the open.
 * The study and the recording follow the end of a run by a moment. An open in between failed, or showed the run without its end.
 * @param service - Knows the run.
 * @param record - The ended run whose replay opens; a run with nothing left to write is not waited for.
 * @param signal - Ends the wait when the chat takes its call back.
 * @returns Once it is written or could not be; after {@link REPLAY_SAVE_WAIT_MS} in any case, and the open then shows what is stored.
 * @example await runSaved(service, record, signal)
 */
async function runSaved(
  service: ReplayService,
  record: StudyRecord,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!isBeingSaved(service, record)) return
  await waitUntil(
    () => !isBeingSaved(service, record),
    'the recording',
    REPLAY_SAVE_WAIT_MS,
    signal,
    STUDY_REFRESH_INTERVAL_MS,
  ).catch(goOnAfterTimeout)
}

/**
 * Refuses an open of a study without a stored replay: one whose recording never began or was deleted, and one without its context and its archive, which hold the source and the values a replay shows. Called by {@link prepareReplay}.
 * Why before the open: the player lets go of the replay it shows as it takes the next one, so an open that failed later left the learner a failure where their replay stood. The recorded journal itself is verified by the load, because that reads every picture.
 * @param service - Holds the recordings; one without a store is refused by the player itself.
 * @param studyId - The study the open names.
 * @throws `PLAYBACK_UNAVAILABLE` with the reason.
 * @example await assertReplayStored(service, studyId)
 */
async function assertReplayStored(
  service: ReplayService,
  studyId: StudyId,
): Promise<void> {
  const { recordings } = service
  if (!recordings) return
  try {
    await recordings.header(studyId)
    await recordings.readContext(studyId).catch(() =>
      // The replay opens with the archive's own source and values then.
      new LearningLibrary(
        recordings.learningDirectory,
        recordings.workspaceKey,
      ).readStudy(studyId),
    )
  } catch (error) {
    throw unavailableReplay(
      service,
      error,
      'Tell the learner that this replay does not open, and why. What they look at stayed as it was.',
    )
  }
}

/** Names the replays that stand now: the recording the player holds, and the one the reader shows or opens, of any kind. @example standingReplays(service) // => ['0f…_7c…', '0f…_7c…'] */
function standingReplays({
  playbackController,
  presentationController,
}: ReplayService): (string | undefined)[] {
  return [
    playbackController?.state().studyId,
    presentationController?.shownReplayStudyId(),
  ]
}

/**
 * Does what an open needs before the replay on the screen may give way: waits for the run's recording to be written and finds the replay stored. Called by {@link openReplayForChat}.
 * @param service - Knows the runs, the recordings and what stands.
 * @param request - The open.
 * @param signal - Ends the wait when the chat takes its call back.
 * @returns The study whose replay opens; the player can go on naming the one that stands until the learner allowed this one.
 * @throws What {@link StudyService.replayToOpen} and {@link assertReplayStored} refuse; `STALE_PLAYBACK` when the learner opened another replay meanwhile, of whatever kind: that is the newer choice.
 * @example const studyId = await prepareReplay(service, request, signal)
 */
async function prepareReplay(
  service: ReplayService,
  request: Extract<PlaybackRequest, { action: 'open' }>,
  signal: AbortSignal | undefined,
): Promise<string> {
  const { studyId, record } = service.replayToOpen(request)
  const knownReplays = [undefined, studyId, ...standingReplays(service)]
  if (record) await runSaved(service, record, signal)
  await assertReplayStored(service, studyId)
  signal?.throwIfAborted()
  if (standingReplays(service).some((replay) => !knownReplays.includes(replay)))
    throw replacedOpen(service.instanceId)
  return studyId
}

/** Whether the player shows this study's replay in its pane; a replay whose pane a file covers, or was closed, stays ready and shows nothing. @example isOnScreen(controller.state(), studyId) // => false while a file covers the Application pane, and while another replay stands */
function isOnScreen(
  state: ReturnType<PlaybackController['state']>,
  studyId: StudyId,
): boolean {
  return (
    state.studyId === studyId && state.readiness === 'ready' && !state.cleared
  )
}

/**
 * Finds why an open came to nothing; asked by {@link openReplayForChat} while it waits and once the wait is over.
 * @param state - The player since the open.
 * @param studyId - The study the open named.
 * @returns
 * - `{ reason }` when the learner refused it, or its load failed
 * - `'replaced'` when a newer choice took its place
 * - `undefined` for a replay that stands or still comes, also while its open waits for the learner and another replay stands
 * @example endOfOpen(controller.state(), studyId) // => 'replaced' after the learner opened another replay
 */
function endOfOpen(
  state: ReturnType<PlaybackController['state']>,
  studyId: StudyId,
): { reason: string } | 'replaced' | undefined {
  const { waitingOpen, withdrawnOpen } = state
  if (waitingOpen?.studyId === studyId) return undefined
  if (withdrawnOpen && withdrawnOpen.studyId === studyId)
    return withdrawnOpen.reason === undefined
      ? 'replaced'
      : { reason: withdrawnOpen.reason }
  if (state.studyId !== studyId) return 'replaced'
  return state.readiness === 'failed'
    ? { reason: state.reason ?? 'The recording did not open.' }
    : undefined
}

/** Whether an open of `studyId` came to its end: its replay stands, or it came to nothing ({@link endOfOpen}). A load that the editor cancelled for a covered pane begins again by itself, so it is no end. @example isSettled(service, studyId) // => false while the recording loads */
function isSettled(service: ReplayService, studyId: StudyId): boolean {
  const state = service.playbackController?.state()
  return (
    !state ||
    isOnScreen(state, studyId) ||
    endOfOpen(state, studyId) !== undefined
  )
}

/**
 * Tells the chat what the learner has to do before the replay stands on the screen; asked by {@link openReplayForChat} once its wait is over.
 * @param isPressAwaited - Whether Codebook asks the learner for the press on Open Replay now. It asks only in the front window, so a learner elsewhere comes back first.
 * @param uri - The playback resource.
 * @returns The next step.
 * @example nextStepOfOpen(true, uri) // => 'The replay does not load now: it waits for the learner. …'
 */
function nextStepOfOpen(isPressAwaited: boolean, uri: string): string {
  const need = isPressAwaited
    ? 'The replay does not load now: it waits for the learner. Placing it takes their keyboard for a moment, so Codebook asks them to press Open Replay, in a notice, in its panes and in the status bar. Ask them to press it when they are ready.'
    : 'The replay is not on the screen yet. Ask the learner to bring this window and its Application pane to the front. Codebook may ask them there to press Open Replay, because placing the replay takes their keyboard for a moment.'
  return `${need} The replay then opens by itself, so send no other open. Read ${uri} after that: only readiness ready with cleared false and no waitingOpen means that the replay is open.`
}

/**
 * Opens a replay for a chat with one call, whose answer says whether the chat can tell the learner that the replay is open.
 *
 * Why it exists: a chat asked to open the replay of its run read the help, the whole library and the playback state first, and then told the learner that the replay was open before it was. Called by `codebook_playback` for every `open`.
 * @param service - Knows the runs and the playback.
 * @param request - The open: the run or the study it names.
 * @param signal - Ends the waits when the chat takes its call back; a load that began goes on.
 * @param resultWaitMs - The longest wait for the replay to stand on the screen; tests shorten it.
 * @returns The playback state: ready, or, with a `nextStep`, one whose replay is not on the screen after that wait. Such an open goes on: the replay comes once the learner is back at its window and its pane ({@link ReplayOpening.windowWaitMs}).
 * @throws What {@link prepareReplay} and {@link StudyService.playback} refuse; `PLAYBACK_UNAVAILABLE` with the reason of a load that failed; `STALE_PLAYBACK` when the learner opened another replay or closed this one meanwhile.
 * @example await openReplayForChat(service, { instanceId, runId, action: 'open' }) // => { readiness: 'ready', … }
 */
export async function openReplayForChat(
  service: ReplayService,
  request: Extract<PlaybackRequest, { action: 'open' }>,
  signal?: AbortSignal,
  resultWaitMs = OPEN_REPLAY_RESULT_WAIT_MS,
) {
  const studyId = await prepareReplay(service, request, signal),
    { uri } = service.playback(request)
  await waitUntil(
    () => isSettled(service, studyId),
    'the replay',
    resultWaitMs,
    signal,
  ).catch(goOnAfterTimeout)
  const state = service.playbackController?.state(),
    end = state ? endOfOpen(state, studyId) : 'replaced'
  if (end === 'replaced') throw replacedOpen(service.instanceId)
  if (end)
    throw unavailableReplay(
      service,
      end.reason,
      'Tell the learner that the replay did not open, and why. No application input was sent.',
    )
  return {
    ...state,
    uri,
    nextStep:
      state && isOnScreen(state, studyId)
        ? undefined
        : nextStepOfOpen(state?.waitsForPress?.studyId === studyId, uri),
  }
}
