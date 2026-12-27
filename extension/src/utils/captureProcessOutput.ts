import type { ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

import { PROCESS_OUTPUT_LIMIT_BYTES } from '../constants'
import { NANOSECONDS_PER_MILLISECOND } from '../runtimeSupport/constants'

import { ArrivalOrderedOutput } from './arrivalOrderedOutput'
import {
  createOutputDelivery,
  type OutputDelivery,
  type OutputDeliveryOptions,
} from './createOutputDelivery'
import type { RootHoldTimer } from './createRootHidingStage'
import { createStreamedOutput } from './createStreamedOutput'
import type { OutputFlow, OutputMasks, ProcessOutputEvent } from './outputFlow'

export type { KnownValueMask } from './createKnownValueMaskStage'
export type { ProcessOutputEvent } from './outputFlow'

/** How {@link captureProcessOutput} stamps, hides, delivers and bounds an owned process's output. */
export type ProcessOutputOptions = OutputDeliveryOptions &
  OutputMasks & {
    /** `process.hrtime.bigint()` at the launch; each event's `elapsedMs` counts from it. */
    startedAt: bigint
    /** Runs a callback once after a delay and returns its canceller; the timed release of held text uses it. Defaults to an unref'd real timer; tests inject a hand-driven one. */
    scheduleRootRelease?: RootHoldTimer['schedule']
    /** Sees each channel's decoded text exactly as the process wrote it, before roots are hidden or values masked; only for a caller that reads a fixed notice of the runtime itself (the API's debugger-disconnect line) and publishes none of it. */
    onRawText?: (channel: ProcessOutputEvent['channel'], text: string) => void
    /** Keeps the order and the times in which the output arrived, across both channels and the run's own reports ({@link ArrivalOrderedOutput}), for a run with `knownValues` that saves its answers beside its output. Without it, or without values to hide, each channel is shown as soon as its stages let it go. */
    keepsArrivalOrder?: boolean
  }

/** Real-timer {@link RootHoldTimer}`.schedule`: unref'd so a pending release never keeps the process alive. */
export const scheduleWithRealTimer: RootHoldTimer['schedule'] = (
  callback,
  delayMs,
) => {
  const timeout = setTimeout(callback, delayMs)
  timeout.unref()
  return (): void => clearTimeout(timeout)
}

/** The captured output of one owned process. */
export type ProcessOutputCapture = {
  /** The first {@link PROCESS_OUTPUT_LIMIT_BYTES} of raw output, where the inspector announces itself; never published. */
  announcement(): string
  /** The last {@link PROCESS_OUTPUT_LIMIT_BYTES} of redacted output. */
  tail(): string
  /** Settles once every delivered chunk settled. */
  settled(): Promise<void>
  /** The capture's first failure, if any. */
  failure(): Error | undefined
  /** Re-runs every channel's held text through the current mask and holdback now and publishes what is settled (nothing under an infinite holdback). */
  releaseHeld(): void
  /** Discards every channel's held text, reporting its bytes through {@link KnownValueMask.onWithheld}; in a capture that keeps the order of arrival a mask stands in its place. */
  dropHeld(): void
  /** Runs a report of the run in its place behind the output that arrived before it: at once, or as soon as that output was shown or withheld, in a capture that keeps the order of arrival ({@link ProcessOutputOptions.keepsArrivalOrder}). */
  reportInOrder(report: () => void): void
}

/** Chooses the way the text takes: in the order of arrival for a run that asks for it and hides values, else each channel as it gets ready. */
function outputFlowOf(
  options: ProcessOutputOptions,
  elapsedMs: () => number,
  delivery: OutputDelivery,
): OutputFlow {
  const schedule = options.scheduleRootRelease ?? scheduleWithRealTimer
  const { knownValues } = options
  return options.keepsArrivalOrder && knownValues
    ? new ArrivalOrderedOutput({
        masks: options,
        knownValues,
        elapsedMs,
        schedule,
        delivery,
      })
    : createStreamedOutput(options, schedule, delivery)
}

/**
 * Captures an owned process's stdout and stderr: each channel is decoded as UTF-8 and redacted statefully ({@link createOutputRedactor}) before anything is cut, then kept as a bounded tail and handed over as stamped events of at most {@link PROCESS_OUTPUT_EVENT_LIMIT_CHARS} characters.
 * With `knownValues`, a mask stage between the root hiding and the redactor masks the run's secret values ({@link createKnownValueMaskStage}); with `dropInspectorLines`, standard error leaves the inspector's own lines out before the root hiding ({@link createInspectorLineStage}); with `fixedValues`, each channel masks those values before any other stage sees its text ({@link createFixedValueMaskStage}). With `keepsArrivalOrder`, a run that hides values gets its events in the order and with the times of arrival ({@link ArrivalOrderedOutput}).
 * The raw start of the output is kept apart, only to read the inspector's announcement.
 * Called by {@link watchOwnedProcess} for the test or server an owned launcher spawned.
 * @param child - The spawned process's output streams.
 * @param options - Stamping, delivery and bounds ({@link ProcessOutputOptions}).
 * @returns The capture's announcement, tail, settlement and failure ({@link ProcessOutputCapture}).
 * @example
 * const capture = captureProcessOutput(child, { startedAt: process.hrtime.bigint(), onOutput, pendingLimitBytes: 1_048_576, overflowMessage: 'Node server output capture failed: output outpaced its delivery.', failurePrefix: 'Node server output capture failed' })
 * capture.tail() // => 'fixture listening on 127.0.0.1:4100\n'
 */
export function captureProcessOutput(
  child: Pick<ChildProcess, 'stdout' | 'stderr'>,
  options: ProcessOutputOptions,
): ProcessOutputCapture {
  let announcement = ''
  const elapsedMs = (): number =>
    Number(process.hrtime.bigint() - options.startedAt) /
    NANOSECONDS_PER_MILLISECOND
  const delivery = createOutputDelivery(options, elapsedMs)
  const flow = outputFlowOf(options, elapsedMs, delivery)
  for (const [name, stream] of [
    ['stdout', child.stdout],
    ['stderr', child.stderr],
  ] as const) {
    if (!stream) continue
    const channel = flow.channel(name)
    const decoder = new StringDecoder('utf8')
    let hasEnded = false
    const accept = (text: string): void => {
      if (text) options.onRawText?.(name, text)
      if (text && Buffer.byteLength(announcement) < PROCESS_OUTPUT_LIMIT_BYTES)
        announcement = Buffer.from(announcement + text)
          .subarray(0, PROCESS_OUTPUT_LIMIT_BYTES)
          .toString('utf8')
      channel.write(text)
    }
    stream.on('data', (chunk: Buffer) => {
      if (!hasEnded) accept(decoder.write(chunk))
    })
    // The channel's output is over at `end`; a stream destroyed or closed without `end` is over at `close`. Either way what is held is released once, hidden, so a held root start never stays behind and its timer never fires later.
    const finishChannel = (): void => {
      if (hasEnded) return
      hasEnded = true
      accept(decoder.end())
      channel.end()
    }
    stream.on('end', finishChannel)
    stream.on('close', finishChannel)
  }
  return {
    announcement: () => announcement,
    tail: delivery.tail,
    settled: delivery.settled,
    failure: delivery.failure,
    releaseHeld: (): void => flow.release(),
    dropHeld: (): void => flow.drop(),
    reportInOrder: (report): void => flow.report(report),
  }
}
