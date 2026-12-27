import { z } from 'zod'

import type { DebugSessionId, DebugThreadId } from '../domainTypes'

import { RESUME_COMMANDS } from './constants'
import type { debugStopOf } from './utils/debugStopOf'

/** A stop as the adapter's `stopped` event reported it ({@link debugStopOf}). */
type DebugStop = NonNullable<ReturnType<typeof debugStopOf>>

/** The editor the reader runs in, whose handling of an `invalidated` event {@link StoredDebugStops.stopHandledAgainOf} follows. */
type DebugStopsEditor = 'VS Code' | 'Cursor'

const resumeRequestSchema = z.object({
  type: z.literal('request'),
  seq: z.number(),
  command: z.string(),
  arguments: z.object({ threadId: z.number().optional() }).optional(),
})

const resumeResponseSchema = z.object({
  type: z.literal('response'),
  request_seq: z.number(),
  success: z.boolean(),
  body: z.object({ allThreadsContinued: z.boolean().optional() }).nullish(),
})

const continuedEventSchema = z.object({
  type: z.literal('event'),
  event: z.literal('continued'),
  body: z.object({
    threadId: z.number().optional(),
    allThreadsContinued: z.boolean().optional(),
  }),
})

/** The editor's resume or step request that waits for the adapter's answer. */
interface PendingResume {
  command: string
  threadId: DebugThreadId | undefined
}

/**
 * The stops each debug session's adapter reported, kept as both editors keep their details for their stop handling: every stop in the order it came, until its thread goes on (VS Code 1.142.0 and Cursor 3.23.23 `stoppedDetails` of their debug sessions). An `invalidated` event makes the editor handle stored stops again, so the reader notes the stop that editor handles again ({@link stopHandledAgainOf}; Cycle 0046 R5, Q8).
 * A stored stop is dropped as the editors drop it (Cycle 0046 AD12):
 * - the adapter's `continued` event drops its thread's stop, or every stop of the session unless it says `allThreadsContinued: false`;
 * - the editor's resume or step request ({@link RESUME_COMMANDS}) drops its thread's stop once the adapter answered it with success, and a `continue` drops every stop of the session while the adapter has not said that not all threads go on (the editor's remembered `allThreadsContinued`, true at first);
 * - a request the adapter refused drops nothing, and neither does one answered after a new stop of the session (the editors send no simulated `continued` then: `stoppedSinceLastStep`).
 * Owned by {@link StudyWorkspace}, which feeds it the `stopped` events and every message of a followed session's tracker in both directions, and forgets a session that ended.
 * @example
 * const stops = new StoredDebugStops()
 * stops.noteStop('learner-node', { reason: 'breakpoint', keepsFocus: true, threadId: 1 })
 * stops.readAdaptersMessage('learner-node', { type: 'event', event: 'continued', body: { threadId: 2, allThreadsContinued: false } })
 * stops.stopHandledAgainOf('learner-node', 'Cursor') // => { reason: 'breakpoint', keepsFocus: true, threadId: 1 }
 */
export class StoredDebugStops {
  /** Each session's stored stops in the order the adapter reported them, the latest last, as the editors' `stoppedDetails` hold them. */
  private readonly stops = new Map<DebugSessionId, DebugStop[]>()
  /** Each session's pending resume and step requests by sequence number. */
  private readonly pending = new Map<
    DebugSessionId,
    Map<number, PendingResume>
  >()
  /** The sessions whose adapter said that not all threads go on, which the editor remembers for its later `continue` answers. */
  private readonly notAllThreadsContinue = new Set<DebugSessionId>()

  /**
   * Stores a stop the adapter reported after the stops stored before, as the editors' stop handling adds it to `stoppedDetails`.
   * @param sessionId - The session that stopped.
   * @param stop - What the adapter's `stopped` event said.
   * @example stops.noteStop('learner-node', { reason: 'step', keepsFocus: false, threadId: 1 })
   */
  noteStop(sessionId: DebugSessionId, stop: DebugStop): void {
    this.stops.set(sessionId, [...(this.stops.get(sessionId) ?? []), stop])
    // A request answered after a new stop drops nothing: the editors simulate no `continued` for it.
    this.pending.delete(sessionId)
  }

  /**
   * Names the stop the session's adapter reported last among those still stored.
   * @param sessionId - The session.
   * @returns The stop; `undefined` when none is stored.
   * @example stops.lastStopOf('learner-node') // => { reason: 'breakpoint', keepsFocus: true, threadId: 1 }
   */
  lastStopOf(sessionId: DebugSessionId): DebugStop | undefined {
    return this.stops.get(sessionId)?.at(-1)
  }

  /**
   * Names the stop an `invalidated` event of the session makes the editor handle again, for the reader's note of it (Cycle 0046 Q8), and keeps what that editor keeps:
   * - VS Code handles every stored stop again (1.142.0 `onDidInvalidated`: `stoppedDetails.slice()`, then `handleStop` for each), and each stop without the adapter's preserveFocusHint focuses its frame, which opens its paused file: the latest such stop stands for them, else the latest stop, and every stop stays stored.
   * - Cursor handles only its oldest stored stop again (3.23.23 `onDidInvalidated`: `stoppedDetails.length = 1`, then `handleStop` for it) and keeps only that one.
   * @param sessionId - The session whose stacks the adapter declared invalid.
   * @param editor - The editor the reader runs in.
   * @returns The stop the editor handles again; `undefined` when none is stored.
   * @example stops.stopHandledAgainOf('learner-node', 'VS Code') // => { reason: 'breakpoint', keepsFocus: false, threadId: 1 } while thread 2's later stop keeps the focus
   */
  stopHandledAgainOf(
    sessionId: DebugSessionId,
    editor: DebugStopsEditor,
  ): DebugStop | undefined {
    const stored = this.stops.get(sessionId) ?? []
    // Cursor handles its oldest stop again and stores it alone.
    if (editor === 'Cursor') {
      const oldest = stored[0]
      if (oldest) this.stops.set(sessionId, [oldest])
      return oldest
    }
    return (
      stored.findLast((stop) => !stop.keepsFocus) ?? this.lastStopOf(sessionId)
    )
  }

  /**
   * Notes the editor's resume or step request to the session's adapter, whose answer decides what it drops.
   * @param sessionId - The session the message goes to.
   * @param message - The message as the tracker receives it.
   * @example stops.readEditorsMessage('learner-node', { type: 'request', seq: 9, command: 'next', arguments: { threadId: 1 } })
   */
  readEditorsMessage(sessionId: DebugSessionId, message: unknown): void {
    const request = resumeRequestSchema.safeParse(message)
    if (!request.success || !RESUME_COMMANDS.has(request.data.command)) return
    const requests = this.pending.get(sessionId) ?? new Map()
    requests.set(request.data.seq, {
      command: request.data.command,
      threadId: request.data.arguments?.threadId,
    })
    this.pending.set(sessionId, requests)
  }

  /**
   * Drops the stops the adapter's `continued` event or its answer to a noted request ends.
   * @param sessionId - The session the message comes from.
   * @param message - The message as the tracker receives it.
   * @example stops.readAdaptersMessage('learner-node', { type: 'response', request_seq: 9, success: true, command: 'next' })
   */
  readAdaptersMessage(sessionId: DebugSessionId, message: unknown): void {
    const continued = continuedEventSchema.safeParse(message)
    if (continued.success) {
      const allThreads = continued.data.body.allThreadsContinued !== false
      // The editor remembers the adapter's last word on all threads for its later `continue` answers.
      if (allThreads) this.notAllThreadsContinue.delete(sessionId)
      else this.notAllThreadsContinue.add(sessionId)
      this.drop(sessionId, allThreads, continued.data.body.threadId)
      return
    }
    const response = resumeResponseSchema.safeParse(message)
    const request =
      response.success &&
      this.pending.get(sessionId)?.get(response.data.request_seq)
    if (!response.success || !request) return
    this.pending.get(sessionId)?.delete(response.data.request_seq)
    // A refused request leaves every stop stored.
    if (!response.data.success) return
    if (request.command !== 'continue') {
      this.drop(sessionId, false, request.threadId)
      return
    }
    const said = response.data.body?.allThreadsContinued
    if (said === true) this.notAllThreadsContinue.delete(sessionId)
    if (said === false) this.notAllThreadsContinue.add(sessionId)
    this.drop(
      sessionId,
      !this.notAllThreadsContinue.has(sessionId),
      request.threadId,
    )
  }

  /**
   * Forgets everything of a session that ended.
   * @param sessionId - The session.
   * @example stops.forget('learner-node')
   */
  forget(sessionId: DebugSessionId): void {
    this.stops.delete(sessionId)
    this.pending.delete(sessionId)
    this.notAllThreadsContinue.delete(sessionId)
  }

  /**
   * Drops every stop of a session, or one thread's.
   * @param sessionId - The session.
   * @param allThreads - Whether every thread of it goes on.
   * @param threadId - The thread that goes on otherwise.
   * @example this.drop('learner-node', false, 2)
   */
  private drop(
    sessionId: DebugSessionId,
    allThreads: boolean,
    threadId: DebugThreadId | undefined,
  ): void {
    const stored = this.stops.get(sessionId)
    if (!stored) return
    // As the editors do: every stop of the session, or every stored stop of that thread.
    if (allThreads) this.stops.delete(sessionId)
    else
      this.stops.set(
        sessionId,
        stored.filter((stop) => stop.threadId !== threadId),
      )
  }
}
