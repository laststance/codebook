/**
 * The debug sessions of a run that are paused now, with the time each spent paused, so a wait can count only the time its test could run.
 *
 * Why it exists: a learner's own breakpoint can hold a Bun test while its file loads, and a wait that samples the pause state at each look counts as running time a pause that began and ended between two looks, or while the wait awaited an answer. The pause and resume transitions themselves say when running time stops and starts.
 * Called by {@link OwnedNodeTestRun}: its debug adapter tracker reports each pause ({@link PausedSessions.pause}) and each resume, step or session end ({@link PausedSessions.resume}), and its wait for a Bun test's hold reads {@link PausedSessions.runningClockMs}.
 * @example
 * const paused = new PausedSessions()
 * paused.pause('session-1') // a `stopped` event
 * paused.resume('session-1') // the learner's Continue, 2 s later
 * paused.runningClockMs('session-1') // => performance.now() less the 2 s the session was paused
 */
export class PausedSessions {
  /** When each paused session's current pause began. */
  private readonly pausedSinceMs = new Map<string, number>()
  /** How long each session's ended pauses lasted together. */
  private readonly endedPausesMs = new Map<string, number>()

  /**
   * @param now - The monotonic clock in milliseconds; `performance.now()` unless a test moves time by hand.
   */
  constructor(private readonly now: () => number = () => performance.now()) {}

  /**
   * Marks a session paused from now on, for a `stopped` event; a session that is paused already keeps the time its pause began.
   * @param sessionId - The debug session that stopped.
   * @example paused.pause('session-1')
   */
  pause(sessionId: string): void {
    if (!this.pausedSinceMs.has(sessionId))
      this.pausedSinceMs.set(sessionId, this.now())
  }

  /**
   * Marks a session running from now on, for a resume or step request, a `continued` event or the session's end, and banks the time its pause lasted.
   * @param sessionId - The debug session that runs again or ended.
   * @example paused.resume('session-1')
   */
  resume(sessionId: string): void {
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
   * Tells whether a session is paused now.
   * @param sessionId - The debug session.
   * @returns `true` between its pause and its resume.
   * @example paused.has('session-1') // => true after a `stopped` event and before the next resume
   */
  has(sessionId: string): boolean {
    return this.pausedSinceMs.has(sessionId)
  }

  /**
   * Reads a clock that stands still while the session is paused: the time now less every pause of the session, the current one included, so the difference of two readings is the time the session could run between them.
   * @param sessionId - The debug session.
   * @returns The clock's reading, in milliseconds.
   * @example
   * const startedMs = paused.runningClockMs('session-1')
   * paused.runningClockMs('session-1') - startedMs // => 300 after 2.3 s of which 2 s were paused
   */
  runningClockMs(sessionId: string): number {
    const nowMs = this.now(),
      sinceMs = this.pausedSinceMs.get(sessionId)
    const currentPauseMs = sinceMs === undefined ? 0 : nowMs - sinceMs
    return nowMs - (this.endedPausesMs.get(sessionId) ?? 0) - currentPauseMs
  }
}
