import {
  NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT,
  NODE_SERVER_HELD_HISTORY_OUTPUT_LIMIT_CHARS,
} from '../constants'
import type { NodeServerHistorySink } from '../nodeServerHistorySink'

import { joinHeldOutput, type HeldOutput } from './joinHeldOutput'
import { StopsFirstQueue } from './stopsFirstQueue'

/** One report the run made to its history; an answer is written behind the stops `after` stands for, while they are still being read. */
type Report = (sink: NodeServerHistorySink, after?: Promise<void>) => void

/** What waits: output, which may be joined, or another report. */
type HeldEntry = HeldOutput | Report

/** Hide the values the run knows by the time a report is written. */
type RunMasks = {
  text: (text: string) => string
  data: <Value>(value: Value) => Value
}

/**
 * The history of a run that may still learn a value to mask: it waits, and is written once.
 *
 * Why it exists: a request may create the very cookie or token that a later answer gives, or renew the session of a run that signed in. A stop can show it long before, also a stop of an earlier request; nobody knows then that it is one, and a journal is never rewritten. So every report waits here, in memory and in the order and with the time it happened, until no answer can teach the run another value or the run ends. Created by the node-server run when it signs in or a request carries something ({@link CarriedValues}).
 * @example
 * const history = new HeldServerHistory(sink, { text: maskText, data: maskData })
 * history.stop(…) // nothing is written yet
 * history.release() // the stop is masked and written, and every later report at once
 */
export class HeldServerHistory implements NodeServerHistorySink {
  /** The reports that wait, in the order they are written; undefined once they were. */
  private waiting?: HeldEntry[] = []
  private waitingOutputChars = 0
  /** The answers that wait for the stops that arrived before them, and the output behind these answers. Their order is settled here, when the stops are read, and not when everything is written at once. */
  private readonly behindStops = new StopsFirstQueue<{
    entry: HeldEntry
    after?: Promise<void> | undefined
  }>(({ entry }) => this.waiting?.push(entry))

  constructor(
    private readonly sink: NodeServerHistorySink,
    private readonly masks: RunMasks,
  ) {}

  /** Writes what waits, in its order; every later report is written at once. A second call changes nothing. @example history.release() */
  release(): void {
    const { waiting } = this
    if (!waiting) return
    this.waiting = undefined
    let outputs = 0
    for (const entry of joinHeldOutput(waiting)) {
      if (typeof entry !== 'function') outputs += 1
      if (
        typeof entry === 'function' ||
        outputs <= NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT
      )
        this.write(entry)
      // The seal has no time for more: the history says once that its output was cut, and takes none after it.
      else if (outputs === NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT + 1)
        this.sink.cutOutput(entry.elapsedMs)
    }
    // A stop is still being read: the sink goes on waiting for it, and its flush writes them anyway.
    for (const { entry, after } of this.behindStops.takeAll())
      this.write(entry, after)
  }

  private write(entry: HeldEntry, after?: Promise<void>): void {
    if (typeof entry === 'function') entry(this.sink, after)
    else
      this.sink.output(
        entry.elapsedMs,
        entry.channel,
        this.masks.text(entry.text),
      )
  }

  private report(report: Report): void {
    if (this.waiting) this.waiting.push(report)
    else report(this.sink)
  }

  /** Takes a report about an answer, which stands behind the stops that arrived before it. */
  private answer(report: Report, after: Promise<void> | undefined): void {
    if (this.waiting) this.behindStops.add({ entry: report, after }, after)
    else report(this.sink, after)
  }

  signIn: NodeServerHistorySink['signIn'] = (...input) =>
    this.report((sink) => sink.signIn(...input))

  openRequest: NodeServerHistorySink['openRequest'] = (...input) => {
    // An answer of an earlier request that still waits belongs before the next request.
    this.behindStops.flush()
    this.report((sink) => sink.openRequest(...input))
  }

  withdrawRequest: NodeServerHistorySink['withdrawRequest'] = (...input) =>
    this.report((sink) => sink.withdrawRequest(...input))

  markRequestSent: NodeServerHistorySink['markRequestSent'] = (...input) =>
    this.report((sink) => sink.markRequestSent(...input))

  output: NodeServerHistorySink['output'] = (elapsedMs, channel, text) => {
    const entry = { elapsedMs, channel, text }
    if (!this.waiting) {
      this.write(entry)
      return
    }
    // The history keeps far less output than this and says that it was cut, so the rest need not wait.
    if (this.waitingOutputChars > NODE_SERVER_HELD_HISTORY_OUTPUT_LIMIT_CHARS)
      return
    this.waitingOutputChars += text.length
    this.behindStops.add({ entry })
  }

  cutOutput: NodeServerHistorySink['cutOutput'] = (elapsedMs) =>
    this.report((sink) => sink.cutOutput(elapsedMs))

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
    after,
    requestNumber,
  ) =>
    this.answer(
      (sink, stillRead) =>
        sink.startResponse(
          elapsedMs,
          this.masks.data(head),
          stillRead,
          requestNumber,
        ),
      after,
    )

  response: NodeServerHistorySink['response'] = (
    elapsedMs,
    response,
    after,
    requestNumber,
  ) =>
    this.answer(
      (sink, stillRead) =>
        sink.response(
          elapsedMs,
          this.masks.data(response),
          stillRead,
          requestNumber,
        ),
      after,
    )

  failRequest: NodeServerHistorySink['failRequest'] = (
    elapsedMs,
    code,
    message,
    after,
    requestNumber,
  ) =>
    this.answer(
      (sink, stillRead) =>
        sink.failRequest(
          elapsedMs,
          code,
          this.masks.text(message),
          stillRead,
          requestNumber,
        ),
      after,
    )

  markCaptureBudgetExhausted: NodeServerHistorySink['markCaptureBudgetExhausted'] =
    () => this.report((sink) => sink.markCaptureBudgetExhausted())
}
