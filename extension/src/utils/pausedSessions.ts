import type { DebugSessionId } from '../domainTypes'

/**
 * The debug sessions of a run that are paused now, with the time each spent paused, so a wait can count only the time its test could run.
 *
 * Why it exists: a learner's own breakpoint can hold a Bun test while its file loads, and a wait that samples the pause state at each look counts as running time a pause that began and ended between two looks, or while the wait awaited an answer. The pause and resume transitions themselves say when running time stops and starts, and only the adapter's answer says whether a resume or step took place: one it refuses leaves the test paused.
 * Called by {@link OwnedNodeTestRun}: its debug adapter tracker reports each pause ({@link PausedSessions.pause}), each resume or step request ({@link PausedSessions.requestResume}) with the adapter's answer to it ({@link PausedSessions.settleResume}), and each `continued` event or session end ({@link PausedSessions.resume}); its wait for a Bun test's hold reads {@link PausedSessions.has} and {@link PausedSessions.runningClockMs}, its waits for a declared stop and before the hold's release read {@link PausedSessions.remainsPaused} (the stop's budget stands still while it holds), its wait for a declared stop looks at a pause only while {@link PausedSessions.has}, and its continuation checks read {@link PausedSessions.has}.
 * @example
 * const paused = new PausedSessions()
 * paused.pause('session-1') // a `stopped` event
 * paused.requestResume('session-1', 7) // the learner's Continue, 2 s later
 * paused.settleResume('session-1', 7, true) // the adapter accepts it
 * paused.runningClockMs('session-1') // => performance.now() less the 2 s the session was paused
 */
export class PausedSessions {
  /** When each paused session's current pause began; a pause whose resume or step waits for the adapter's answer is still under way. */
  private readonly pausedSinceMs = new Map<DebugSessionId, number>()
  /** How long each session's ended pauses lasted together. */
  private readonly endedPausesMs = new Map<DebugSessionId, number>()
  /** The sequence numbers of each paused session's resume and step requests that wait for the adapter's answer. */
  private readonly unansweredResumes = new Map<DebugSessionId, Set<number>>()

  /**
   * @param now - The monotonic clock in milliseconds; `performance.now()` unless a test moves time by hand.
   */
  constructor(private readonly now: () => number = () => performance.now()) {}

  /**
   * Marks a session paused from now on, for a `stopped` event; a session that is paused already keeps the time its pause began. A resume or step that still waits for its answer is overtaken: its answer ends no pause that began after it was sent.
   * @param sessionId - The debug session that stopped.
   * @example paused.pause('session-1')
   */
  pause(sessionId: DebugSessionId): void {
    this.unansweredResumes.delete(sessionId)
    if (!this.pausedSinceMs.has(sessionId))
      this.pausedSinceMs.set(sessionId, this.now())
  }

  /**
   * Notes a resume or step request the editor sent to a paused session: from then on the session counts as asked to run on ({@link has} answers `false`), while its clock stands still until the adapter accepts the request ({@link settleResume}).
   * @param sessionId - The debug session the request was sent to.
   * @param requestSeq - The request's sequence number, which the adapter's answer names as its `request_seq`.
   * @example paused.requestResume('session-1', 7) // the editor sent `continue` with seq 7
   */
  requestResume(sessionId: DebugSessionId, requestSeq: number): void {
    // Only a paused session can be resumed or stepped.
    if (!this.pausedSinceMs.has(sessionId)) return
    const unanswered =
      this.unansweredResumes.get(sessionId) ?? new Set<number>()
    unanswered.add(requestSeq)
    this.unansweredResumes.set(sessionId, unanswered)
  }

  /**
   * Settles a resume or step request with the adapter's answer: an accepted one ends the pause now ({@link resume}); a refused one leaves the session paused, as if it had not been asked, once no other request of it waits for an answer.
   * @param sessionId - The debug session that answered.
   * @param requestSeq - The `request_seq` of the answer.
   * @param accepted - Whether the adapter answered with success.
   * @example paused.settleResume('session-1', 7, false) // the adapter refused the Continue: the session is paused again and its clock never moved
   */
  settleResume(
    sessionId: DebugSessionId,
    requestSeq: number,
    accepted: boolean,
  ): void {
    const unanswered = this.unansweredResumes.get(sessionId)
    // An answer to any other request, or to a resume a later pause overtook, changes nothing.
    if (!unanswered?.delete(requestSeq)) return
    if (accepted) this.resume(sessionId)
    // A refused request leaves the pause as it was once no other request waits.
    else if (unanswered.size === 0) this.unansweredResumes.delete(sessionId)
  }

  /**
   * Marks a session running from now on, for a `continued` event, an accepted resume or step ({@link settleResume}) or the session's end, and banks the time its pause lasted; the answer to a request that still waits then changes nothing.
   * @param sessionId - The debug session that runs again or ended.
   * @example paused.resume('session-1')
   */
  resume(sessionId: DebugSessionId): void {
    this.unansweredResumes.delete(sessionId)
    const sinceMs = this.pausedSinceMs.get(sessionId)
    // A session that is not paused has no pause to end.
    if (sinceMs === undefined) return
    this.pausedSinceMs.delete(sessionId)
    this.endedPausesMs.set(
      sessionId,
      (this.endedPausesMs.get(sessionId) ?? 0) + this.now() - sinceMs,
    )
  }

  /**
   * Tells whether a session is paused now and was not asked to run on, for a caller that must not send a resume or step of its own once one was asked for (a second Continue); {@link remainsPaused} tells whether the pause has ended.
   * @param sessionId - The debug session.
   * @returns `true` between its pause and the next resume or step request (again once the adapter refused that request), `continued` event or end.
   * @example paused.has('session-1') // => true after a `stopped` event and before the next resume or step request
   */
  has(sessionId: DebugSessionId): boolean {
    return (
      this.pausedSinceMs.has(sessionId) &&
      !this.unansweredResumes.has(sessionId)
    )
  }

  /**
   * Tells whether a session's pause has not ended yet, also while a resume or step of it waits for the adapter's answer: only an accepted answer ({@link settleResume}), a `continued` event or the session's end ({@link resume}) ends it, and a refused request leaves it as it was.
   *
   * Why it exists: a wait that lets a test run on only once a pause ended must not take a Continue the adapter has not answered for a resume, since the adapter can still refuse it and leave the test paused where it was; {@link has} answers `false` from the request on instead.
   * Called by {@link OwnedNodeTestRun}'s wait before a Bun test's hold is released, and by its wait for a declared stop, whose budget stands still while it holds.
   * @param sessionId - The debug session.
   * @returns `true` from its pause to an accepted resume or step, a `continued` event or its end, whatever request still waits for an answer.
   * @example
   * paused.pause('session-1')
   * paused.requestResume('session-1', 7) // the learner's Continue, not answered yet
   * paused.remainsPaused('session-1') // => true, while paused.has('session-1') => false
   */
  remainsPaused(sessionId: DebugSessionId): boolean {
    return this.pausedSinceMs.has(sessionId)
  }

  /**
   * Reads a clock that stands still while the session is paused, also while a resume or step of it waits for the adapter's answer: the time now less every pause of the session, the current one included, so the difference of two readings is the time the session could run between them.
   * @param sessionId - The debug session.
   * @returns The clock's reading, in milliseconds.
   * @example
   * const startedMs = paused.runningClockMs('session-1')
   * paused.runningClockMs('session-1') - startedMs // => 300 after 2.3 s of which 2 s were paused
   */
  runningClockMs(sessionId: DebugSessionId): number {
    const nowMs = this.now(),
      sinceMs = this.pausedSinceMs.get(sessionId)
    const currentPauseMs = sinceMs === undefined ? 0 : nowMs - sinceMs
    return nowMs - (this.endedPausesMs.get(sessionId) ?? 0) - currentPauseMs
  }
}
