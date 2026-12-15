import {
  NodeRunHistoryRecorder,
  type NodeRunHistoryBeginInput,
} from './nodeRunHistoryRecorder'
import type { RustTestEnd } from './rustTestHistorySchemas'
import {
  RustTestHistorySinkImpl,
  type RustTestHistorySinkInput,
} from './rustTestHistorySink'
import type { RustTestHistorySummary } from './rustTestHistoryTypes'
import type {
  RustTestHistoryWriter,
  RustTestSealCause,
} from './rustTestHistoryWriter'

/** What {@link RustTestHistoryRecorder.begin} needs from the service. */
type RustTestHistoryBeginInput = NodeRunHistoryBeginInput<
  RustTestHistoryWriter,
  Omit<RustTestHistorySinkInput, 'writer'>,
  RustTestHistorySummary
>

/** The outcome of a start: the recorder, or why this run has no history (the live run goes on either way); returned by {@link startRustTestHistory}. @example if ('recorder' in begun) state.history = begun.recorder; else state.historyUnavailable = begun.unavailable */
export type RustTestHistoryBegun =
  { recorder: RustTestHistoryRecorder } | { unavailable: string }

/**
 * Owns one live rust-test run's history from its start to its seal (see {@link NodeRunHistoryRecorder}).
 * The run feeds `recorder.sink`; the service's seal calls {@link RustTestHistoryRecorder.seal} with the run's failure as the cause or `undefined`, and the whole-run deadline settles the end at once with {@link RustTestHistoryRecorder.settleEnd}.
 * @example
 * const begun = await RustTestHistoryRecorder.begin(input)
 * if ('recorder' in begun) await begun.recorder.seal(undefined, 10_000)
 */
export class RustTestHistoryRecorder extends NodeRunHistoryRecorder<
  RustTestHistoryWriter,
  RustTestHistorySinkImpl,
  RustTestHistorySummary,
  RustTestSealCause | undefined,
  Omit<RustTestHistorySinkInput, 'writer'>
> {
  /**
   * Starts the history within its bound.
   * @param input - How to start, word and read the history.
   * @returns The recorder, or the cause for a run that goes on without a history.
   * @example const begun = await RustTestHistoryRecorder.begin(input) // => { recorder } | { unavailable: 'storage is full' }
   */
  static begin(
    input: RustTestHistoryBeginInput,
  ): Promise<RustTestHistoryBegun> {
    return NodeRunHistoryRecorder.beginWith(
      input,
      (writer) =>
        new RustTestHistoryRecorder(
          writer,
          new RustTestHistorySinkImpl({ ...input.sink, writer }),
          input,
        ),
      (late) => late.seal(),
    )
  }

  /**
   * Settles the history's end now, before the run reports its own: the service calls it when it accepts the whole-run deadline, with the `failed` end of code `RUST_TEST_FAILED` and reason `run-deadline`. A later end from the run (an exit that arrives after the deadline was accepted) is dropped by the sink without an append failure, and the later seal joins this end.
   * The end carries the latest time the history recorded.
   * @param end - The end the service decided.
   * @example recorder.settleEnd({ kind: 'failed', failure: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' }, stopsReached: [0], stopsNotReached: [1] })
   */
  // Called by the service when it accepts the whole-run deadline, as the base's seal is called by it.
  // fallow-ignore-next-line unused-class-member
  settleEnd(end: RustTestEnd): void {
    this.sink.end(0, end)
  }
}
