import {
  NodeRunHistoryRecorder,
  type NodeRunHistoryBeginInput,
} from './nodeRunHistoryRecorder'
import {
  RustBinHistorySinkImpl,
  type RustBinHistorySinkInput,
} from './rustBinHistorySink'
import type { RustBinHistorySummary } from './rustBinHistoryTypes'
import type {
  RustBinHistoryWriter,
  RustBinSealCause,
} from './rustBinHistoryWriter'
import type { RustBinEnd } from './rustBinRuntimeTypes'

type RustBinHistoryBeginInput = NodeRunHistoryBeginInput<
  RustBinHistoryWriter,
  Omit<RustBinHistorySinkInput, 'writer'>,
  RustBinHistorySummary
>

/** Result of starting a `rust-bin` history after learner confirmation. */
export type RustBinHistoryBegun =
  { recorder: RustBinHistoryRecorder } | { unavailable: string }

/**
 * Owns one live `rust-bin` run's durable history from post-confirmation start through its single seal.
 * Created by `startRustBinHistory` only after learner confirmation.
 */
export class RustBinHistoryRecorder extends NodeRunHistoryRecorder<
  RustBinHistoryWriter,
  RustBinHistorySinkImpl,
  RustBinHistorySummary,
  RustBinSealCause | undefined,
  Omit<RustBinHistorySinkInput, 'writer'>
> {
  /** Starts the `rust-bin` history within its start bound, returning `{ unavailable }` if storage fails. */
  static begin(input: RustBinHistoryBeginInput): Promise<RustBinHistoryBegun> {
    return NodeRunHistoryRecorder.beginWith(
      input,
      (writer) =>
        new RustBinHistoryRecorder(
          writer,
          new RustBinHistorySinkImpl({ ...input.sink, writer }),
          input,
        ),
      (late) => late.seal(),
    )
  }

  /** Settles the history's `end` entry immediately when the service enforces the whole-run deadline. */
  // Called by StudyService when accepting the whole-run deadline.
  // fallow-ignore-next-line unused-class-member
  settleEnd(end: RustBinEnd): void {
    this.sink.end(0, end)
  }
}
