import { PAGE_ANSWER_POLL_MS, SERVER_ANSWER_LIMIT_MS } from '../constants'

/** What {@link ServerAnswerWait} asks the run. */
type ServerAnswerWaitOptions = {
  /** Moves the ends of the preparation and of the whole run by a time, back for a negative one. */
  moveDeadlines(milliseconds: number): void
}

/**
 * Follows how long the project's server works on what the run asked of it: the entry page, or the first bundle.
 *
 * Why it exists: a development server compiles a page before it answers, which takes seconds to minutes. The run's own limits are for the learner and for Codebook's work, so they stand still meanwhile, and one limit of its own ({@link SERVER_ANSWER_LIMIT_MS}) ends the wait for a server that never answers. A pause at which the learner reads counts for nothing here: the server stands still then.
 * Created once by {@link ConfiguredBrowserRun}, which begins a wait with each request and ends it with the answer; at most one is open.
 * @example
 * const wait = new ServerAnswerWait({ moveDeadlines })
 * wait.begin() // both deadlines move 900 s on
 * wait.end()   // after 40 s: they move back by the 860 s that were not needed
 */
export class ServerAnswerWait {
  private open?: { startedAtMs: number; heldSinceMs?: number }
  private endedAtMs?: number

  constructor(private readonly options: ServerAnswerWaitOptions) {}

  /** Whether the server owes an answer. */
  get isOpen(): boolean {
    return this.open !== undefined
  }

  /** The moment from which the seconds of the open wait count, moved on by the time at pauses; `undefined` while none is open. */
  get startedAtMs(): number | undefined {
    if (!this.open) return undefined
    const { startedAtMs, heldSinceMs } = this.open
    return heldSinceMs === undefined
      ? startedAtMs
      : startedAtMs + Date.now() - heldSinceMs
  }

  /** Begins the wait, right before the request; a request that follows from the same one (a redirect) changes nothing. @example wait.begin() */
  begin(): void {
    if (this.open) return
    this.open = { startedAtMs: Date.now() }
    this.options.moveDeadlines(SERVER_ANSWER_LIMIT_MS)
  }

  /** Stops the clock: the learner reads at a pause. A second call while it stands still does nothing. @example wait.hold() */
  hold(): void {
    if (this.open) this.open.heldSinceMs ??= Date.now()
  }

  /** Starts the clock again, when the pause is continued. @example wait.release() */
  release(): void {
    if (this.open?.heldSinceMs === undefined) return
    this.open.startedAtMs += Date.now() - this.open.heldSinceMs
    this.open.heldSinceMs = undefined
  }

  /** Ends the wait and gives back the time that was not needed. @example wait.end() */
  end(): void {
    if (!this.open) return
    const leftMs = this.leftMs()
    this.open = undefined
    this.endedAtMs = Date.now()
    this.options.moveDeadlines(-leftMs)
  }

  /** Forgets that an answer came, so {@link restMs} speaks of the next request alone. Called when the browser is sent to the entry page. @example wait.forgetAnswer() */
  forgetAnswer(): void {
    this.endedAtMs = undefined
  }

  /** Gives what is left of the limit; below 0 once it has passed, and 0 while no wait is open. @example wait.leftMs() // => 860_000 after 40 s */
  leftMs(): number {
    if (this.startedAtMs === undefined) return 0
    return SERVER_ANSWER_LIMIT_MS - (Date.now() - this.startedAtMs)
  }

  /**
   * Tells how much longer to wait for something that the answer shall bring, once its time is over: a page that the server still works on is late, not missing.
   * Called when a deadline of the entry load has run out, as {@link PageWay.answerRestMs} is for the page of an operation.
   * @param boundMs - The time that the page has once its answer is there.
   * @returns The milliseconds until the next look while the answer is owed, or what is left of `boundMs` since it came; `0` when there is nothing to wait for.
   * @example wait.restMs(20_000) // => 1000 while the server still renders the page
   */
  restMs(boundMs: number): number {
    if (this.open)
      return Math.max(0, Math.min(PAGE_ANSWER_POLL_MS, this.leftMs()))
    if (this.endedAtMs === undefined) return 0
    return Math.max(0, this.endedAtMs + boundMs - Date.now())
  }
}
