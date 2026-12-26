import { NODE_SERVER_HELD_HISTORY_OUTPUT_LIMIT_CHARS } from '../constants'
import type { NodeServerHistorySink } from '../nodeServerHistorySink'

/** One report the run made to its history. */
type Report = (sink: NodeServerHistorySink) => void

/** Hide the values the run knows by the time a report is written. */
type RunMasks = {
  text: (text: string) => string
  data: <Value>(value: Value) => Value
}

/**
 * The history of a run that may still learn a value to mask: it waits, and is written once.
 *
 * Why it exists: a request may create the very cookie or token that a later answer gives, or renew the session of a run that signed in. A stop can show it long before, also a stop of an earlier request; nobody knows then that it is one, and a journal is never rewritten. So every report waits here, in memory and in its order, until no answer can teach the run another value or the run ends. Created by the node-server run when it signs in or a request carries something ({@link CarriedValues}).
 * @example
 * const history = new HeldServerHistory(sink, { text: maskText, data: maskData })
 * history.stop(…) // nothing is written yet
 * history.release() // the stop is masked and written, and every later report at once
 */
export class HeldServerHistory implements NodeServerHistorySink {
  /** The reports that wait; undefined once they were written. */
  private waiting?: Report[] = []
  private waitingOutputChars = 0

  constructor(
    private readonly sink: NodeServerHistorySink,
    private readonly masks: RunMasks,
  ) {}

  /** Writes what waits, in its order; every later report is written at once. A second call changes nothing. @example history.release() */
  release(): void {
    const { waiting } = this
    this.waiting = undefined
    for (const report of waiting ?? []) report(this.sink)
  }

  private report(report: Report): void {
    if (this.waiting) this.waiting.push(report)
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

  output: NodeServerHistorySink['output'] = (elapsedMs, channel, text) => {
    // The history keeps far less output than this and says that it was cut, so the rest need not wait.
    if (
      this.waiting &&
      this.waitingOutputChars > NODE_SERVER_HELD_HISTORY_OUTPUT_LIMIT_CHARS
    )
      return
    this.waitingOutputChars += text.length
    this.report((sink) =>
      sink.output(elapsedMs, channel, this.masks.text(text)),
    )
  }

  stop: NodeServerHistorySink['stop'] = (
    elapsedMs,
    pause,
    generation,
    read,
    cause,
  ) =>
    this.report((sink) =>
      sink.stop(elapsedMs, pause, generation, this.masks.data(read), cause),
    )

  startResponse: NodeServerHistorySink['startResponse'] = (
    elapsedMs,
    head,
    ...rest
  ) =>
    this.report((sink) =>
      sink.startResponse(elapsedMs, this.masks.data(head), ...rest),
    )

  response: NodeServerHistorySink['response'] = (
    elapsedMs,
    response,
    ...rest
  ) =>
    this.report((sink) =>
      sink.response(elapsedMs, this.masks.data(response), ...rest),
    )

  failRequest: NodeServerHistorySink['failRequest'] = (
    elapsedMs,
    code,
    message,
    ...rest
  ) =>
    this.report((sink) =>
      sink.failRequest(elapsedMs, code, this.masks.text(message), ...rest),
    )

  markCaptureBudgetExhausted: NodeServerHistorySink['markCaptureBudgetExhausted'] =
    () => this.report((sink) => sink.markCaptureBudgetExhausted())
}
