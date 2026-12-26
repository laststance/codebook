import type { ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

import {
  NODE_SERVER_OUTPUT_ROOT_HOLD_MS,
  PROCESS_OUTPUT_EVENT_LIMIT_CHARS,
  PROCESS_OUTPUT_LIMIT_BYTES,
} from '../constants'
import { NANOSECONDS_PER_MILLISECOND } from '../runtimeSupport/constants'

import { createFixedValueMaskStage } from './createFixedValueMaskStage'
import { createInspectorLineStage } from './createInspectorLineStage'
import type { InspectorLineStage } from './createInspectorLineStage'
import { createKnownValueMaskStage } from './createKnownValueMaskStage'
import type { KnownValueMask } from './createKnownValueMaskStage'
import { createOutputRedactor } from './createOutputRedactor'
import { createRootHidingStage } from './createRootHidingStage'
import type { RootHoldTimer } from './createRootHidingStage'
import { keepUtf8Tail } from './keepUtf8Tail'
import type { CauseRoots } from './sanitizeCause'

/** One stamped chunk of an owned process's output, already redacted: its order, its time since the launch, its channel and its text (at most {@link PROCESS_OUTPUT_EVENT_LIMIT_CHARS} characters). */
export type ProcessOutputEvent = {
  sequence: number
  elapsedMs: number
  channel: 'stdout' | 'stderr'
  text: string
}

export type { KnownValueMask } from './createKnownValueMaskStage'

/** How {@link captureProcessOutput} stamps, delivers and bounds an owned process's output. */
export type ProcessOutputOptions = {
  /** `process.hrtime.bigint()` at the launch; each event's `elapsedMs` counts from it. */
  startedAt: bigint
  /** Receives each stamped chunk at once, in arrival order; its promise settles when the chunk is durable. */
  onOutput?: (event: ProcessOutputEvent) => void | Promise<void>
  /** The most bytes delivered but not yet settled; beyond it the capture fails with `overflowMessage` instead of buffering. */
  pendingLimitBytes: number
  /** The failure's message when undelivered output passes `pendingLimitBytes`. */
  overflowMessage: string
  /** The failure message's start when a delivery rejects, before its cause. */
  failurePrefix: string
  /** The window's private roots; when given, every channel hides them statefully before anything is redacted, cut, delivered or kept, so a root split over two chunks is still hidden. The raw announcement is unaffected. */
  privateRoots?: CauseRoots
  /** Runs a callback once after a delay and returns its canceller; the timed release of text held for a possible root uses it. Defaults to an unref'd real timer; tests inject a hand-driven one. */
  scheduleRootRelease?: RootHoldTimer['schedule']
  /** The run's known secret values; when given, every channel masks them statefully after the roots are hidden and before anything is redacted, cut, delivered or kept, so a value split over two chunks is still masked. Read at call time; absent, output is unchanged. */
  knownValues?: KnownValueMask
  /** Values the launch handed the process itself, fixed for the run: a Bun launch's hold token, which a `Bun.spawn` child or a `Worker` the test starts still finds in its environment, and the path of a node or tsx launch's baseline switch, which the process's command line keeps after the switch erased it from `process.execArgv`. When given, every channel masks each one exactly ({@link createFixedValueMaskStage}), also where a write boundary splits it, before the inspector filter, the roots, the known values and the redactor see the text; only an ending that may still begin one waits, for the channel's next text or its end. The raw announcement and `onRawText` see the text as written. */
  fixedValues?: readonly string[]
  /** Sees each channel's decoded text exactly as the process wrote it, before roots are hidden or values masked; only for a caller that reads a fixed notice of the runtime itself (the API's debugger-disconnect line) and publishes none of it. */
  onRawText?: (channel: ProcessOutputEvent['channel'], text: string) => void
  /** When set, standard error leaves the inspector's own lines out ({@link createInspectorLineStage}: the live debugger's `ws://` address, the help line, `Debugger attached.`) before roots are hidden and before anything is redacted, cut, delivered or kept, also where a chunk boundary splits one and where one begins after text another writer left on its line without a line feed, which stays; the raw announcement keeps them for the attach. Absent, standard error is unchanged. */
  dropInspectorLines?: boolean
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

/**
 * Gives one channel its inspector line filter: standard error of a capture whose caller asks for it ({@link ProcessOutputOptions.dropInspectorLines}), where Node and Bun print those lines; standard output, and every channel of another caller, keeps its text as written.
 * Called by {@link captureProcessOutput} once per channel.
 * @param channel - The channel being captured.
 * @param options - The capture's options.
 * @returns A fresh {@link InspectorLineStage}, or `undefined` for a channel without one.
 * @example inspectorLineStageFor('stdout', { …, dropInspectorLines: true }) // => undefined
 */
function inspectorLineStageFor(
  channel: ProcessOutputEvent['channel'],
  options: Pick<ProcessOutputOptions, 'dropInspectorLines'>,
): InspectorLineStage | undefined {
  return options.dropInspectorLines && channel === 'stderr'
    ? createInspectorLineStage()
    : undefined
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
  /** Discards every channel's held text, reporting its bytes through {@link KnownValueMask.onWithheld}. */
  dropHeld(): void
}

/**
 * Captures an owned process's stdout and stderr: each channel is decoded as UTF-8 and redacted statefully ({@link createOutputRedactor}) before anything is cut, then kept as a bounded tail and handed over as stamped events of at most {@link PROCESS_OUTPUT_EVENT_LIMIT_CHARS} characters, in arrival order.
 * With `knownValues`, a mask stage between the root hiding and the redactor masks the run's secret values ({@link createKnownValueMaskStage}); with `dropInspectorLines`, standard error leaves the inspector's own lines out before the root hiding ({@link createInspectorLineStage}); with `fixedValues`, each channel masks those values before any other stage sees its text ({@link createFixedValueMaskStage}).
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
  let announcement = '',
    tail = '',
    failure: Error | undefined,
    sequence = 0,
    pendingBytes = 0,
    deliveries = Promise.resolve()
  const enqueue = (
    channel: ProcessOutputEvent['channel'],
    text: string,
  ): void => {
    const deliver = options.onOutput
    if (!deliver) return
    const bytes = Buffer.byteLength(text)
    // Output beyond what may wait for delivery fails the capture instead of buffering it behind slow deliveries.
    if (pendingBytes + bytes > options.pendingLimitBytes) {
      failure ??= new Error(options.overflowMessage)
      return
    }
    pendingBytes += bytes
    const event = {
      sequence: ++sequence,
      elapsedMs:
        Number(process.hrtime.bigint() - options.startedAt) /
        NANOSECONDS_PER_MILLISECOND,
      channel,
      text,
    }
    // Hand the chunk over in the step that stamps it, so a later event cannot overtake it.
    let delivery: Promise<void>
    try {
      delivery = Promise.resolve(deliver(event))
    } catch (cause) {
      delivery = Promise.reject(cause)
    }
    const settled = delivery
      .catch((cause: unknown) => {
        failure ??= new Error(`${options.failurePrefix}: ${String(cause)}`)
      })
      .finally(() => {
        pendingBytes -= bytes
      })
    deliveries = deliveries.then(() => settled)
  }
  const acceptRedacted = (
    channel: ProcessOutputEvent['channel'],
    text: string,
  ): void => {
    if (!text) return
    tail = keepUtf8Tail(tail + text, PROCESS_OUTPUT_LIMIT_BYTES)
    let part = ''
    // Events are cut by characters, never inside a code point.
    for (const character of text) {
      if (failure) return
      if (part.length + character.length > PROCESS_OUTPUT_EVENT_LIMIT_CHARS) {
        enqueue(channel, part)
        part = ''
      }
      part += character
    }
    if (part && !failure) enqueue(channel, part)
  }
  // Per channel, what releases or drops that channel's held known-value text; filled below.
  const heldControls: Array<{ release(): void; drop(): void }> = []
  // One set for both channels; each channel holds its own unfinished ending.
  const fixedValues = options.fixedValues
    ? new Set(options.fixedValues)
    : undefined
  for (const [channel, stream] of [
    ['stdout', child.stdout],
    ['stderr', child.stderr],
  ] as const) {
    if (!stream) continue
    const decoder = new StringDecoder('utf8')
    const redactor = createOutputRedactor()
    // Set once the channel's output is finished (end or close), so a late timed release delivers nothing after the capture settled.
    let channelEnded = false
    const known = options.knownValues
    const maskStage = known
      ? createKnownValueMaskStage(known, {
          holdMs: NODE_SERVER_OUTPUT_ROOT_HOLD_MS,
          schedule: options.scheduleRootRelease ?? scheduleWithRealTimer,
          // Held text released by time is already masked and follows the redactor like any settled text.
          release: (text) => {
            if (!channelEnded) acceptRedacted(channel, redactor.write(text))
          },
        })
      : undefined
    const rootStage = options.privateRoots
      ? createRootHidingStage(options.privateRoots, {
          holdMs: NODE_SERVER_OUTPUT_ROOT_HOLD_MS,
          schedule: options.scheduleRootRelease ?? scheduleWithRealTimer,
          // A held start released by time follows the same path as any root-hidden text.
          release: (text) => {
            if (!channelEnded)
              acceptRedacted(
                channel,
                redactor.write(maskStage ? maskStage.write(text) : text),
              )
          },
        })
      : undefined
    // For a caller that asks, the inspector's own lines leave standard error before the root stage, the mask and the redactor see its text.
    const inspectorStage = inspectorLineStageFor(channel, options)
    // The launch's fixed values are masked before any other stage sees the text, so no event and no kept tail ever holds one.
    const fixedValueStage = fixedValues
      ? createFixedValueMaskStage(fixedValues)
      : undefined
    /** Passes text the inspector filter let through on to the root stage, the mask and the redactor. */
    const acceptShown = (shown: string): void => {
      // Roots are hidden over a held tail first, then known values are masked, so the secret redactor and the event split only ever see hidden, masked text.
      const rootHidden = rootStage ? rootStage.write(shown) : shown
      acceptRedacted(
        channel,
        redactor.write(maskStage ? maskStage.write(rootHidden) : rootHidden),
      )
    }
    const accept = (text: string): void => {
      if (text) options.onRawText?.(channel, text)
      if (text && Buffer.byteLength(announcement) < PROCESS_OUTPUT_LIMIT_BYTES)
        announcement = Buffer.from(announcement + text)
          .subarray(0, PROCESS_OUTPUT_LIMIT_BYTES)
          .toString('utf8')
      const masked = fixedValueStage ? fixedValueStage.write(text) : text
      acceptShown(inspectorStage ? inspectorStage.write(masked) : masked)
    }
    if (maskStage)
      heldControls.push({
        release: () => {
          if (!channelEnded)
            acceptRedacted(channel, redactor.write(maskStage.release()))
        },
        drop: () => maskStage.drop(),
      })
    stream.on('data', (chunk: Buffer) => {
      if (!channelEnded) accept(decoder.write(chunk))
    })
    // The channel's output is over at `end`; a stream destroyed or closed without `end` is over at `close`. Either way what is held is released once, hidden, so a held root start never stays behind and its timer never fires later.
    const finishChannel = (): void => {
      if (channelEnded) return
      channelEnded = true
      accept(decoder.end())
      // A fixed value's start that the fixed-value mask held can no longer be completed: it goes on as written, through the inspector filter like any text.
      const fixedTail = fixedValueStage ? fixedValueStage.end() : ''
      if (fixedTail)
        acceptShown(
          inspectorStage ? inspectorStage.write(fixedTail) : fixedTail,
        )
      // The end of the unfinished last line the inspector filter held goes on like any text it let through (without the whole inspector line it may be), before the root stage's own end.
      if (inspectorStage) acceptShown(inspectorStage.end())
      // What the root stage held back for a possible root is released, hidden, before the redactor's own end.
      const rootTail = rootStage ? rootStage.end() : ''
      // What the mask stage holds is published masked, or dropped under an infinite holdback, after the root stage's last text passed through it.
      const maskedTail = maskStage
        ? maskStage.write(rootTail) + maskStage.end()
        : rootTail
      if (rootStage || maskStage)
        acceptRedacted(channel, redactor.write(maskedTail))
      // What the redactor held back for a possibly incomplete secret is released, redacted, at the channel's end.
      acceptRedacted(channel, redactor.end())
    }
    stream.on('end', finishChannel)
    stream.on('close', finishChannel)
  }
  return {
    announcement: () => announcement,
    tail: () => tail,
    settled: (): Promise<void> => deliveries,
    failure: () => failure,
    releaseHeld: (): void => {
      for (const control of heldControls) control.release()
    },
    dropHeld: (): void => {
      for (const control of heldControls) control.drop()
    },
  }
}
