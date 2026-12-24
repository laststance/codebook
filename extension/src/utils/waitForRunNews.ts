import { setTimeout as delay } from 'node:timers/promises'

import { MILLISECONDS_PER_SECOND, RUN_NEWS_POLL_MS } from '../constants'
import type { StudyService } from '../service'

/** The states of a run in which nothing is asked of the chat: Codebook, the application or the learner's test is at work. */
const BUSY_STATES: ReadonlySet<string> = new Set([
  'preparing',
  'building',
  'running',
  'request-in-flight',
  'acting',
  'resuming',
  'advancing',
  'stopping',
])
/** The state in which the editor asks the learner whether the run may start. */
const ASKING_STATE = 'confirming'
/** The address of a run itself, without anything below it. */
const RUN_ADDRESS = /^codebook:\/\/([0-9a-f-]+)\/runs\/([0-9a-f-]+)$/

/**
 * Waits until a run has something for the chat: a pause, its end, a page that is ready, or a question the editor asks the learner.
 *
 * Why it exists: a chat waits with a `sleep` command of a length it guesses. The run then stands at a pause nobody explains, or, when the chat sends the command and its next read together, the read answers what was so before the wait and the chat ends its turn although the run goes on (Claude Code, 2026-12-24).
 * Called by `codebook_read_resource` with `waitSeconds`, before the run is read. A build that begins or a program that starts is no news; neither is a question that was already open when the wait began, until it is answered and something came of it.
 *
 * @param service - Knows the run.
 * @param uri - The resource the chat reads; anything but a run is not waited for.
 * @param waitSeconds - The longest wait.
 * @param signal - Ends the wait when the chat takes its request back.
 * @returns Once there is news or the time is over; at once when the run is not busy.
 * @throws What {@link StudyService.record} says about an unknown run.
 * @example await waitForRunNews(service, 'codebook://<instance>/runs/<run>', 45, signal)
 */
export async function waitForRunNews(
  service: Pick<StudyService, 'record' | 'state'>,
  uri: string,
  waitSeconds: number,
  signal: AbortSignal,
): Promise<void> {
  const [, instanceId, runId] = RUN_ADDRESS.exec(uri) ?? []
  if (!instanceId || !runId) return
  const stateNow = (): string =>
    service.state(service.record({ instanceId, runId })).state
  const wasAsking = stateNow() === ASKING_STATE
  const hasNews = (state: string): boolean =>
    state === ASKING_STATE ? !wasAsking : !BUSY_STATES.has(state)
  const endAtMs = performance.now() + waitSeconds * MILLISECONDS_PER_SECOND
  while (!hasNews(stateNow()) && performance.now() < endAtMs && !signal.aborted)
    // A wait that ends early is no error: the run is read as it is then.
    await delay(RUN_NEWS_POLL_MS, undefined, { signal }).catch(() => undefined)
}
