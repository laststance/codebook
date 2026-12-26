import type { NodeServerHistorySink } from '../nodeServerHistorySink'

/** One report the run made to its history. */
type Report = (sink: NodeServerHistorySink) => void

/**
 * A run's history that can wait before it writes.
 *
 * Why it exists: a request may create the very cookie or token a later request carries, or renew the session of a run that signed in. At a stop before its answer nobody knows that value yet, so no mask can hide it, and a journal is never rewritten. While such an answer is awaited the reports wait here, in memory and in their order, and are written once the value is on the run's mask list. Created by the node-server run when it signs in or a request carries something ({@link CarriedValues}).
 * @example
 * const history = new HeldServerHistory(sink, (read) => maskLearnerSecretData(read, secrets))
 * history.hold()
 * history.stop(…) // nothing is written yet
 * history.release() // the stop is masked and written
 */
export class HeldServerHistory implements NodeServerHistorySink {
  private isHeld = false
  private readonly waiting: Report[] = []

  constructor(
    private readonly sink: NodeServerHistorySink,
    /** Masks the values the run knows by the time a report is written. */
    private readonly mask: <Value>(value: Value) => Value,
  ) {}

  /** From now on every report waits. @example history.hold() */
  hold(): void {
    this.isHeld = true
  }

  /** Writes what waits, in its order, and every later report at once. @example history.release() */
  release(): void {
    this.isHeld = false
    for (const report of this.waiting.splice(0)) report(this.sink)
  }

  private report(report: Report): void {
    if (this.isHeld) this.waiting.push(report)
    else report(this.sink)
  }

  signIn: NodeServerHistorySink['signIn'] = (...input) =>
    this.report((sink) => sink.signIn(...input))

  openRequest: NodeServerHistorySink['openRequest'] = (...input) =>
    this.report((sink) => sink.openRequest(...input))

  withdrawRequest: NodeServerHistorySink['withdrawRequest'] = (...input) =>
    this.report((sink) => sink.withdrawRequest(...input))

  markRequestSent: NodeServerHistorySink['markRequestSent'] = (...input) =>
    this.report((sink) => sink.markRequestSent(...input))

  output: NodeServerHistorySink['output'] = (...input) =>
    this.report((sink) => sink.output(...input))

  stop: NodeServerHistorySink['stop'] = (
    elapsedMs,
    pause,
    generation,
    read,
    cause,
  ) =>
    this.report((sink) =>
      sink.stop(elapsedMs, pause, generation, this.mask(read), cause),
    )

  startResponse: NodeServerHistorySink['startResponse'] = (
    elapsedMs,
    head,
    ...rest
  ) =>
    // The headers of an answer are reported before its body says which token it holds.
    this.report((sink) =>
      sink.startResponse(elapsedMs, this.mask(head), ...rest),
    )

  response: NodeServerHistorySink['response'] = (
    elapsedMs,
    response,
    ...rest
  ) =>
    this.report((sink) =>
      sink.response(elapsedMs, this.mask(response), ...rest),
    )

  failRequest: NodeServerHistorySink['failRequest'] = (...input) =>
    this.report((sink) => sink.failRequest(...input))

  markCaptureBudgetExhausted: NodeServerHistorySink['markCaptureBudgetExhausted'] =
    () => this.report((sink) => sink.markCaptureBudgetExhausted())
}
