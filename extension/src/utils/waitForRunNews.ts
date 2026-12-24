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
/** The state, or the phase of a library's build, in which the editor asks the learner whether the run may go on. */
const ASKING = 'confirming'
/** What a run offers a chat that can only look again: an action of a Chrome extension run is under way. */
const LOOK_AGAIN_ACTION = 'read-run'
/** The address of a run itself, without anything below it. */
const RUN_ADDRESS = /^codebook:\/\/([0-9a-f-]+)\/runs\/([0-9a-f-]+)$/

/** What the wait looks at of a run's resource. */
type RunView = {
  state: string
  nextActions?: readonly string[]
  libraryPhase?: string
  /** A stop that did not end everything: it goes on only when somebody asks for the stop again. */
  cleanupError?: unknown
}

/** For each chat's connection, the runs whose open question a waiting read already told it about. */
const toldQuestions = new WeakMap<object, WeakSet<object>>()

/** The runs whose open question this connection knows of. */
function questionsToldTo(reader: object): WeakSet<object> {
  const told = toldQuestions.get(reader) ?? new WeakSet()
  toldQuestions.set(reader, told)
  return told
}

/** Whether the editor asks the learner something. */
function isAsking({ state, libraryPhase }: RunView): boolean {
  return state === ASKING || libraryPhase === ASKING
}

/** Whether the run goes on by itself, and the chat has nothing to do. */
function isBusy({ state, nextActions, cleanupError }: RunView): boolean {
  return (
    cleanupError === undefined &&
    (BUSY_STATES.has(state) ||
      nextActions?.includes(LOOK_AGAIN_ACTION) === true)
  )
}

/**
 * Waits until a run has something for the chat: a pause, its end, a page that is ready, a stop that failed, or a question the editor asks the learner.
 *
 * Why it exists: a chat waits with a `sleep` command of a length it guesses. The run then stands at a pause nobody explains, or, when the chat sends the command and its next read together, the read answers what was so before the wait and the chat ends its turn although the run goes on (Claude Code, 2026-12-24).
 * Called by `codebook_read_resource` with `waitSeconds`, before the run is read. A build that begins or a program that starts is no news. A question is news once for each chat: its next read waits until it is answered and something came of it.
 *
 * @param service - Knows the run.
 * @param uri - The resource the chat reads; anything but a run is not waited for.
 * @param options.waitSeconds - The longest wait.
 * @param options.signal - Ends the wait when the chat takes its request back.
 * @param options.reader - The chat's connection: two chats that wait on one run are both told about its question.
 * @returns Once there is news or the time is over; at once when the run is not busy.
 * @throws What {@link StudyService.record} says about an unknown run.
 * @example await waitForRunNews(service, 'codebook://<instance>/runs/<run>', { waitSeconds: 45, signal, reader: server })
 */
export async function waitForRunNews(
  service: Pick<StudyService, 'record' | 'state'>,
  uri: string,
  {
    waitSeconds,
    signal,
    reader,
  }: { waitSeconds: number; signal: AbortSignal; reader: object },
): Promise<void> {
  const [, instanceId, runId] = RUN_ADDRESS.exec(uri) ?? []
  if (!instanceId || !runId) return
  const endAtMs = performance.now() + waitSeconds * MILLISECONDS_PER_SECOND
  const told = questionsToldTo(reader)
  for (;;) {
    const record = service.record({ instanceId, runId })
    const view: RunView = service.state(record)
    // Nobody hears the answer to a request that was taken back, so it tells nothing.
    if (signal.aborted) return
    const isAsked = isAsking(view)
    const isNews = isAsked ? !told.has(record) : !isBusy(view)
    if (isAsked) told.add(record)
    else told.delete(record)
    const leftMs = endAtMs - performance.now()
    if (isNews || leftMs <= 0) return
    // A wait that ends early is no error: the run is read as it is then.
    await delay(Math.min(RUN_NEWS_POLL_MS, leftMs), undefined, {
      signal,
    }).catch(() => undefined)
  }
}
