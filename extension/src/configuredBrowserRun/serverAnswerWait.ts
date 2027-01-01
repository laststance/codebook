import { PAGE_ANSWER_POLL_MS, SERVER_ANSWER_LIMIT_MS } from '../constants'

/** What {@link ServerAnswerWait} asks the run. */
type ServerAnswerWaitOptions = {
  /** Moves the ends of the preparation and of the whole run by a time, back for a negative one. */
  moveDeadlines(milliseconds: number): void
  /** Tells how many bytes the server has printed so far. */
  printedBytes(): number
}

/**
 * Follows how long the project's server works on what the run asked of it: the entry page, or the first bundle.
 *
 * Why it exists: a development server compiles a page before it answers, which takes seconds to minutes. The run's own limits are for the learner and for Codebook's work, so they stand still meanwhile, and one limit of its own ({@link SERVER_ANSWER_LIMIT_MS}) ends the wait for a server that never answers. A pause at which the learner reads counts for nothing here: the server stands still then.
 * While the server works the run's limits stand later by the whole limit; at a pause and at the answer the part that was not needed is given back, so the end of the run that the learner reads at a pause is the true one.
 * Created once by {@link ConfiguredBrowserRun}, which begins a wait with each request and ends it with the answer; at most one is open.
 * @example
 * const wait = new ServerAnswerWait({ moveDeadlines, printedBytes })
 * wait.begin() // both deadlines move 900 s on
 * wait.end()   // after 40 s: they move back by the 860 s that were not needed
 */
export class ServerAnswerWait {
  private open?: {
    startedAtMs: number
    /** How much the server had printed when it began this work, or went on with it after a pause. */
    printedBefore: number
  }
  private endedAtMs?: number
  /** Since when the program stands at a pause, whether or not the server owes something: the browser can tell of its request after the debugger told of the pause that the request led to. */
  private heldSinceMs?: number

  constructor(private readonly options: ServerAnswerWaitOptions) {}

  /** Whether the server owes an answer. */
  get isOpen(): boolean {
    return this.open !== undefined
  }

  /** Whether the server owes an answer and has used up its limit for it. */
  get isOverdue(): boolean {
    return this.open !== undefined && this.leftMs() <= 0
  }

  /** How many bytes the server had printed before the work it does now: what it said of a compile by then is over. */
  get printedBefore(): number {
    return this.open?.printedBefore ?? this.options.printedBytes()
  }

  /** The moment from which the seconds of the open wait count, moved on by the time at pauses; `undefined` while none is open. */
  get startedAtMs(): number | undefined {
    if (!this.open) return undefined
    const heldMs =
      this.heldSinceMs === undefined ? 0 : Date.now() - this.heldSinceMs
    return this.open.startedAtMs + heldMs
  }

  /** Begins the wait, right before the request; a request that follows from the same one (a redirect) changes nothing. At a pause it begins standing still, and its time is given when the pause is continued. @example wait.begin() */
  begin(): void {
    if (this.open) return
    this.open = {
      startedAtMs: Date.now(),
      printedBefore: this.options.printedBytes(),
    }
    // What the pause had lasted before is no part of this wait.
    if (this.heldSinceMs !== undefined) this.heldSinceMs = Date.now()
    else this.options.moveDeadlines(SERVER_ANSWER_LIMIT_MS)
  }

  /** Stops the clock and gives back the time that was not needed so far: the learner reads at a pause. A second call while it stands still does nothing. @example wait.hold() */
  hold(): void {
    if (this.heldSinceMs !== undefined) return
    const leftMs = this.leftMs()
    this.heldSinceMs = Date.now()
    if (this.open) this.options.moveDeadlines(-leftMs)
  }

  /** Starts the clock again with the time that was left, when the pause is continued. @example wait.release() */
  release(): void {
    if (this.heldSinceMs === undefined) return
    const heldMs = Date.now() - this.heldSinceMs
    this.heldSinceMs = undefined
    if (!this.open) return
    this.open.startedAtMs += heldMs
    // Code of the page ran up to the pause, so what was compiled for it is compiled.
    this.open.printedBefore = this.options.printedBytes()
    this.options.moveDeadlines(this.leftMs())
  }

  /** Ends the wait and gives back the time that was not needed, unless a pause did already. @example wait.end() */
  end(): void {
    if (!this.open) return
    if (this.heldSinceMs === undefined)
      this.options.moveDeadlines(-this.leftMs())
    this.open = undefined
    this.endedAtMs = Date.now()
  }

  /** Forgets that an answer came, so {@link restMs} and {@link wasAnsweredFor} speak of what follows alone. Called when the browser is sent to the entry page and when a stop is continued, whose time counts from there. @example wait.forgetAnswer() */
  forgetAnswer(): void {
    this.endedAtMs = undefined
  }

  /** Leaves a time out of what counts since the answer: the program stood in it, and the run waited to hear where. Called by {@link ConfiguredBrowserRun.leaveOut}. @example wait.leaveOut(19_000) // restMs(20_000) is 19 s longer */
  leaveOut(milliseconds: number): void {
    if (this.endedAtMs !== undefined)
      this.endedAtMs = Math.min(Date.now(), this.endedAtMs + milliseconds)
  }

  /** Tells whether nothing is owed and the last answer came that long ago, for a failure that names what its time counted from. @example wait.wasAnsweredFor(20_000) // => true once the page had 20 s after its answer */
  wasAnsweredFor(milliseconds: number): boolean {
    return (
      this.open === undefined &&
      this.endedAtMs !== undefined &&
      Date.now() - this.endedAtMs >= milliseconds
    )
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
