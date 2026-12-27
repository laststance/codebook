import type { RunClock } from './runningTimeLimit'

/**
 * Counts how long pauses held the server while one request was out; pauses that overlap count once.
 *
 * Why it exists: the application's own limits go on while a stop holds the server, so the run, its history and the replay tell how long that was. Used by {@link RequestExchange}, which hears of every hold of the run.
 * @example
 * const held = new HeldTime(clock)
 * held.start(); held.hold(); clock.advance(400); held.release()
 * held.settledMs // => 400
 */
export class HeldTime {
  private holds = 0
  private sinceMs?: number
  private endedMs = 0
  private counts = false

  constructor(private readonly clock: Pick<RunClock, 'now'>) {}

  /** Counts from now on, and from zero: the first byte of the request leaves. A hold that already stands counts from now. @example held.start() */
  start(): void {
    this.counts = true
    this.endedMs = 0
    this.sinceMs = this.holds > 0 ? this.clock.now() : undefined
  }

  /** A pause begins. @example held.hold() */
  hold(): void {
    this.holds += 1
    if (this.counts) this.sinceMs ??= this.clock.now()
  }

  /** A pause ends; the time counts once none is left. @example held.release() */
  release(): void {
    this.holds = Math.max(0, this.holds - 1)
    if (this.holds > 0 || this.sinceMs === undefined) return
    this.endedMs += this.clock.now() - this.sinceMs
    this.sinceMs = undefined
  }

  /** The time of the holds that are over, in whole milliseconds; it stands still while a pause goes on. @example held.settledMs // => 400 */
  get settledMs(): number {
    return Math.round(this.endedMs)
  }

  /** The time until now, with the hold that still goes on. @example held.totalMs // => 650 */
  get totalMs(): number {
    const openMs =
      this.sinceMs === undefined ? 0 : this.clock.now() - this.sinceMs
    return Math.round(this.endedMs + openMs)
  }
}
