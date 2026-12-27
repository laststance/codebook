import {
  PROCESS_OUTPUT_EVENT_LIMIT_CHARS,
  PROCESS_OUTPUT_LIMIT_BYTES,
} from '../constants'

import { keepUtf8Tail } from './keepUtf8Tail'
import type { ProcessOutputEvent } from './outputFlow'

/** Who receives a process's output, and its bounds ({@link createOutputDelivery}). */
export type OutputDeliveryOptions = {
  /** Receives each stamped chunk at once, in the order of the events; its promise settles when the chunk is durable. */
  onOutput?: (event: ProcessOutputEvent) => void | Promise<void>
  /** The most bytes delivered but not yet settled; beyond it the capture fails with `overflowMessage` instead of buffering. */
  pendingLimitBytes: number
  /** The failure's message when undelivered output passes `pendingLimitBytes`. */
  overflowMessage: string
  /** The failure message's start when a delivery rejects, before its cause. */
  failurePrefix: string
}

/** Takes a process's text once it may be shown, and hands it over as events. */
export type OutputDelivery = {
  /** Keeps a text in the tail and hands it over in events of at most {@link PROCESS_OUTPUT_EVENT_LIMIT_CHARS} characters, at the time it is given, else now. */
  deliver(
    channel: ProcessOutputEvent['channel'],
    text: string,
    elapsedMs?: number,
  ): void
  /** Runs a step of the owner; a throw fails the capture as a failed delivery does. */
  attempt(step: () => void): void
  /** The last {@link PROCESS_OUTPUT_LIMIT_BYTES} of what was delivered. */
  tail(): string
  /** Settles once every event handed over has settled. */
  settled(): Promise<void>
  /** The first failure, if any. */
  failure(): Error | undefined
}

/** Cuts a text into parts of at most {@link PROCESS_OUTPUT_EVENT_LIMIT_CHARS} characters, never inside a code point. */
function eventTextsOf(text: string): string[] {
  const texts: string[] = []
  let part = ''
  for (const character of text) {
    if (part.length + character.length > PROCESS_OUTPUT_EVENT_LIMIT_CHARS) {
      texts.push(part)
      part = ''
    }
    part += character
  }
  return [...texts, part]
}

/**
 * Makes the last step of a process's output: it cuts events, bounds what was handed over and has not settled, and keeps the tail and the first failure.
 * Called by {@link captureProcessOutput}, once per process, whatever way the text took through its stages.
 * @param options - Who receives the events, the bound and the words of a failure.
 * @param elapsedMs - The milliseconds since the launch.
 * @returns The delivery ({@link OutputDelivery}).
 * @example
 * const delivery = createOutputDelivery(options, () => 120)
 * delivery.deliver('stdout', 'ready\n') // onOutput gets { sequence: 1, elapsedMs: 120, channel: 'stdout', text: 'ready\n' }
 */
export function createOutputDelivery(
  options: OutputDeliveryOptions,
  elapsedMs: () => number,
): OutputDelivery {
  let tail = '',
    failure: Error | undefined,
    sequence = 0,
    pendingBytes = 0,
    deliveries = Promise.resolve()
  const fail = (cause: unknown): void => {
    failure ??= new Error(`${options.failurePrefix}: ${String(cause)}`)
  }
  const enqueue = (
    channel: ProcessOutputEvent['channel'],
    text: string,
    at: number,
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
    const event = { sequence: ++sequence, elapsedMs: at, channel, text }
    // Hand the chunk over in the step that stamps it, so a later event cannot overtake it.
    let delivery: Promise<void>
    try {
      delivery = Promise.resolve(deliver(event))
    } catch (cause) {
      delivery = Promise.reject(cause)
    }
    const settled = delivery.catch(fail).finally(() => {
      pendingBytes -= bytes
    })
    deliveries = deliveries.then(() => settled)
  }
  return {
    deliver: (channel, text, at): void => {
      if (!text) return
      tail = keepUtf8Tail(tail + text, PROCESS_OUTPUT_LIMIT_BYTES)
      for (const part of eventTextsOf(text)) {
        if (failure) return
        enqueue(channel, part, at ?? elapsedMs())
      }
    },
    attempt: (step): void => {
      try {
        step()
      } catch (cause) {
        fail(cause)
      }
    },
    tail: () => tail,
    settled: (): Promise<void> => deliveries,
    failure: () => failure,
  }
}
