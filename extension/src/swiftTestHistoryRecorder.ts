import {
  NodeRunHistoryRecorder,
  type NodeRunHistoryBeginInput,
} from './nodeRunHistoryRecorder'
import {
  SwiftTestHistorySinkImpl,
  type SwiftTestHistorySinkInput,
} from './swiftTestHistorySink'
import type { SwiftTestHistorySummary } from './swiftTestHistoryTypes'
import type {
  SwiftTestHistoryWriter,
  SwiftTestSealCause,
} from './swiftTestHistoryWriter'
import type { SwiftTestEnd } from './swiftTestRuntimeTypes'

type SinkOptions = Omit<SwiftTestHistorySinkInput, 'writer'>

/** How the start of a `swift-test` history ended. */
export type SwiftTestHistoryBegun =
  { recorder: SwiftTestHistoryRecorder } | { unavailable: string }

/**
 * Owns one live `swift-test` run's history from its start to its one seal.
 * Created by {@link startSwiftTestHistory} once the learner confirmed.
 */
export class SwiftTestHistoryRecorder extends NodeRunHistoryRecorder<
  SwiftTestHistoryWriter,
  SwiftTestHistorySinkImpl,
  SwiftTestHistorySummary,
  SwiftTestSealCause | undefined,
  SinkOptions
> {
  /** Starts the history within its bound; a storage that fails answers `unavailable` and the run goes on. */
  static begin(
    input: NodeRunHistoryBeginInput<
      SwiftTestHistoryWriter,
      SinkOptions,
      SwiftTestHistorySummary
    >,
  ): Promise<SwiftTestHistoryBegun> {
    return NodeRunHistoryRecorder.beginWith(
      input,
      (writer) => {
        const sink = new SwiftTestHistorySinkImpl({ ...input.sink, writer })
        return new SwiftTestHistoryRecorder(writer, sink, input)
      },
      (late) => late.seal(),
    )
  }

  /** Settles the `end` entry at once when the service accepts the whole-run deadline. */
  // Called by StudyService.
  // fallow-ignore-next-line unused-class-member
  settleEnd(end: SwiftTestEnd): void {
    this.sink.end(0, end)
  }
}
