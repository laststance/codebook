import {
  NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT,
  NODE_SERVER_HELD_HISTORY_OUTPUT_LIMIT_CHARS,
  NODE_SERVER_HELD_HISTORY_PART_ENTRIES,
} from '../constants'
import type { NodeServerHistorySink } from '../nodeServerHistorySink'

import { isHeldOutput, joinHeldOutput, type HeldOutput } from './joinHeldOutput'
import { maskHeldOutput } from './maskHeldOutput'
import { maskStopCaptureText } from './maskStopCaptureText'
import { StopsFirstQueue } from './stopsFirstQueue'
import type { TextStage } from './trackedStage'

/** One report the run made to its history; an answer is written behind the stops `after` stands for, while they are still being read. */
type Report = (sink: NodeServerHistorySink, after?: Promise<void>) => void

/** What waits: output, which may be joined, or another report. */
type HeldEntry = HeldOutput | Report

/** Hide the values the run knows by the time a report is written. */
type RunMasks = {
  text: (text: string) => string
  data: <Value>(value: Value) => Value
  /** Hides what a request took into its path; the declaration's own words stay ({@link maskTakenIntoPath}). */
  path: (path: string, requestNumber: number | undefined) => string
  /** Makes the stage that masks what one output channel printed, also a value that lies across two chunks. */
  outputStage: () => TextStage
}

/** Whether more output waits than the seal of a run that ends now would have time for. */
function hasMoreThanASealWrites(entries: readonly HeldEntry[]): boolean {
  return (
    entries.filter(isHeldOutput).length >
    NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT
  )
}

/**
 * The history of a run that may still learn a value to mask: it waits, and is written once.
 *
 * Why it exists: a request may create the very cookie or token that a later answer gives, or renew the session of a run that signed in. A stop can show it long before, also a stop of an earlier request; nobody knows then that it is one, and a journal is never rewritten. So every report waits here, in memory and in the order and with the time it happened, until no answer can teach the run another value or the run ends. Created by the node-server run when it signs in or a request carries something ({@link CarriedValues}).
 * @example
 * const history = new HeldServerHistory(sink, { text: maskText, data: maskData, path: maskPath, outputStage })
 * history.stop(…) // nothing is written yet
 * history.startWriting() // the last answer came: the stop is masked and written
 * history.release() // the run ends: whatever still waits is written now
 */
export class HeldServerHistory implements NodeServerHistorySink {
  /** The reports that wait, in the order they are written; undefined once they were. */
  private waiting?: HeldEntry[] = []
  private waitingOutputChars = 0
  /** Whether what waits is being written, a part at a time. */
  private isWriting = false
  /** The answers that wait for the stops that arrived before them, and the output behind these answers. Their order is settled here, when the stops are read, and not when everything is written at once. */
  private readonly behindStops = new StopsFirstQueue<{
    entry: HeldEntry
    after?: Promise<void> | undefined
  }>(({ entry }) => this.waiting?.push(entry))

  /**
   * @param sink - Where the history is written.
   * @param masks - Hide the values the run knows.
   * @param inOrder - Runs a report behind the server's output that arrived before it: that output comes here once it is masked, up to a second later. Every report but the output itself goes through it, with the time it happened at.
   */
  constructor(
    private readonly sink: NodeServerHistorySink,
    private readonly masks: RunMasks,
    private readonly inOrder: (report: () => void) => void = (report) =>
      report(),
  ) {}

  /**
   * Begins to write what waits, once no answer can name another value and while the run goes on. At once when it is little; else a part at a time, each once the one before it is on the disk, so a run that is stopped meanwhile never leaves its seal more than it has time for. What is reported meanwhile waits behind it.
   * Called by the node-server run at each answer after which nothing more is learned; a second call changes nothing.
   * @example history.startWriting()
   */
  startWriting(): void {
    if (!this.waiting || this.isWriting) return
    this.isWriting = true
    this.waiting = joinHeldOutput(this.masked(this.waiting))
    void this.writeInParts()
  }

  private async writeInParts(): Promise<void> {
    while (this.waiting && hasMoreThanASealWrites(this.waiting)) {
      for (const entry of this.waiting.splice(
        0,
        NODE_SERVER_HELD_HISTORY_PART_ENTRIES,
      ))
        this.write(entry)
      await this.sink.whenWritten()
    }
    this.release()
  }

  /** Masks the output among what waits, each channel as one text. */
  private masked(entries: readonly HeldEntry[]): HeldEntry[] {
    return maskHeldOutput(entries, this.masks.outputStage)
  }

  /** Writes all that waits, in its order; every later report is written at once. Called when the run ends, so it writes no more output than the seal has time for. A second call changes nothing. @example history.release() */
  release(): void {
    const { waiting } = this
    if (!waiting) return
    this.waiting = undefined
    let outputs = 0
    for (const entry of joinHeldOutput(this.masked(waiting))) {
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
    this.inOrder(() => this.accept(report))
  }

  /** Keeps a report whose turn it is, or writes it. */
  private accept(report: Report): void {
    if (this.waiting) this.waiting.push(report)
    else report(this.sink)
  }

  /** Takes a report about an answer, which stands behind the stops that arrived before it. */
  private answer(report: Report, after: Promise<void> | undefined): void {
    // A stop that was read takes its place behind the output too, so the answer waits until it was reported there.
    const reported = after?.then(this.whenReported, this.whenReported)
    this.inOrder(() => {
      if (this.waiting)
        this.behindStops.add({ entry: report, after: reported }, reported)
      else report(this.sink, reported)
    })
  }

  /** Settles once every report made so far has come through the order of arrival. */
  private readonly whenReported = (): Promise<void> =>
    new Promise((resolve) => this.inOrder(resolve))

  signIn: NodeServerHistorySink['signIn'] = (...input) =>
    this.report((sink) => sink.signIn(...input))

  openRequest: NodeServerHistorySink['openRequest'] = (elapsedMs, request) =>
    this.inOrder(() => {
      // An answer of an earlier request that still waits belongs before the next request.
      this.behindStops.flush()
      this.accept((sink) =>
        sink.openRequest(elapsedMs, this.maskedRequest(request)),
      )
    })

  /** Masks what a request took into its path and names as its values: a later answer may name one of them a secret. The rest of the path and the property a value came from are the declaration's own words, and the journal's rules compare the property. */
  private maskedRequest(
    request: Parameters<NodeServerHistorySink['openRequest']>[1],
  ): Parameters<NodeServerHistorySink['openRequest']>[1] {
    const { path, requestNumber, carriedValues } = request
    return {
      ...request,
      path: this.masks.path(path, requestNumber),
      ...(carriedValues
        ? {
            carriedValues: carriedValues.map((carried) => ({
              ...carried,
              value: this.masks.data(carried.value),
            })),
          }
        : {}),
    }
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
      sink.stop(
        elapsedMs,
        pause,
        generation,
        maskStopCaptureText(read, this.masks.text),
        cause,
      ),
    )

  /** The end of a hold takes its place behind an answer that came before it and still waits for another stop. */
  stopHeld: NodeServerHistorySink['stopHeld'] = (...input) =>
    this.inOrder(() => {
      const entry: Report = (sink) => sink.stopHeld(...input)
      if (this.waiting) this.behindStops.add({ entry })
      else entry(this.sink)
    })

  whenWritten: NodeServerHistorySink['whenWritten'] = () =>
    this.sink.whenWritten()

  /** What waits here is written into the same history, so its end is the end of both. */
  takesNothing: NodeServerHistorySink['takesNothing'] = () =>
    this.sink.takesNothing()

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
    heldMs,
  ) =>
    this.answer(
      (sink, stillRead) =>
        sink.failRequest(
          elapsedMs,
          code,
          this.masks.text(message),
          stillRead,
          requestNumber,
          heldMs,
        ),
      after,
    )

  markCaptureBudgetExhausted: NodeServerHistorySink['markCaptureBudgetExhausted'] =
    () => this.report((sink) => sink.markCaptureBudgetExhausted())
}
