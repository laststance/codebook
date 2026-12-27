import type { OutputChannel } from '../domainTypes'

import type { KnownValueMask } from './createKnownValueMaskStage'
import type { CauseRoots } from './sanitizeCause'

/** One stamped chunk of an owned process's output, already redacted: its order, its time since the launch, its channel and its text (at most {@link PROCESS_OUTPUT_EVENT_LIMIT_CHARS} characters). */
export type ProcessOutputEvent = {
  sequence: number
  elapsedMs: number
  channel: OutputChannel
  text: string
}

/** The way a process's text takes from its two pipes to its events: {@link createStreamedOutput}, or {@link ArrivalOrderedOutput} for a run that hides values and keeps the order of arrival. */
export type OutputFlow = {
  /** Opens a channel: `write` takes each decoded text, `end` is called once, behind the last one. */
  channel(name: ProcessOutputEvent['channel']): {
    write(text: string): void
    end(): void
  }
  /** Publishes what was held for a value to mask and is settled now; nothing while the run may still learn one. */
  release(): void
  /** Withholds what is held for a value to mask. */
  drop(): void
  /** Runs a report of the run in its place: behind the output that arrived before it, as far as this way keeps an order. */
  report(report: () => void): void
}

/** What the stages of a process's output hide ({@link createStreamedOutput}, {@link ArrivalOrderedOutput}). */
export type OutputMasks = {
  /** The window's private roots; when given, every channel hides them statefully before anything is redacted, cut, delivered or kept, so a root split over two chunks is still hidden. The raw announcement is unaffected. */
  privateRoots?: CauseRoots
  /** The run's known secret values; when given, every channel masks them statefully after the roots are hidden and before anything is redacted, cut, delivered or kept, so a value split over two chunks is still masked. Read at call time; absent, output is unchanged. */
  knownValues?: KnownValueMask
  /** Values the launch handed the process itself, fixed for the run: a Bun launch's hold token, which a `Bun.spawn` child or a `Worker` the test starts still finds in its environment, and the path of a node or tsx launch's baseline switch, which the process's command line keeps after the switch erased it from `process.execArgv`. When given, every channel masks each one exactly ({@link createFixedValueMaskStage}), also where a write boundary splits it, before the inspector filter, the roots, the known values and the redactor see the text; only an ending that may still begin one waits, for the channel's next text or its end. The raw announcement and `onRawText` see the text as written. */
  fixedValues?: readonly string[]
  /** When set, standard error leaves the inspector's own lines out ({@link createInspectorLineStage}: the live debugger's `ws://` address, the help line, `Debugger attached.`) before roots are hidden and before anything is redacted, cut, delivered or kept, also where a chunk boundary splits one and where one begins after text another writer left on its line without a line feed, which stays; the raw announcement keeps them for the attach. Absent, standard error is unchanged. */
  dropInspectorLines?: boolean
}
