/**
 * Keeps the times of which no image may be stored, whatever the page would say of them.
 *
 * Why it exists: an image arrives after it was taken, so one of such a time can come once that time is over. The secret frame gate has two of them: while an error page of the application may be on screen, and while the page may show another site.
 * Held by {@link SecretFrameGate}, which asks for every image before it asks the page.
 * @example
 * const times = new WithheldTimes({ beforeMs: 0, afterMs: 0 })
 * times.begin()
 * times.covers(Date.now(), Date.now()) // => true, also for this image after times.end()
 */
export class WithheldTimes {
  private sinceMs?: number
  private readonly closed: [fromMs: number, toMs: number][] = []

  /**
   * @param margins - What counts beside the time itself.
   * @param margins.beforeMs - How much later than the page the host can hear that such a time began.
   * @param margins.afterMs - How much later than its end an image can still show it.
   */
  constructor(
    private readonly margins: { beforeMs: number; afterMs: number },
  ) {}

  /** Whether such a time lasts now. */
  get isOpen(): boolean {
    return this.sinceMs !== undefined
  }

  /** Whether there was such a time at all. */
  get hasBeen(): boolean {
    return this.isOpen || this.closed.length > 0
  }

  /** Begins one (host clock); a second begin changes nothing. */
  begin(): void {
    this.sinceMs ??= Date.now()
  }

  /** Ends the one that lasts. */
  end(): void {
    if (this.sinceMs === undefined) return
    const { beforeMs, afterMs } = this.margins
    this.closed.push([this.sinceMs - beforeMs, Date.now() + afterMs])
    this.sinceMs = undefined
  }

  /** Whether an image taken between two moments may be of such a time: every one while it lasts, afterwards those that touch it. */
  covers(fromMs: number, toMs: number): boolean {
    return (
      this.isOpen ||
      this.closed.some(([start, end]) => fromMs <= end && toMs >= start)
    )
  }
}
