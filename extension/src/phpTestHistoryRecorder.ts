import {
  NodeRunHistoryRecorder,
  type NodeRunHistoryBeginInput,
} from './nodeRunHistoryRecorder'
import {
  PhpTestHistorySinkImpl,
  type PhpTestHistorySinkInput,
} from './phpTestHistorySink'
import type { PhpTestHistorySummary } from './phpTestHistoryTypes'
import type {
  PhpTestHistoryWriter,
  PhpTestSealCause,
} from './phpTestHistoryWriter'
import type { PhpTestEnd } from './phpTestRuntimeTypes'

type SinkOptions = Omit<PhpTestHistorySinkInput, 'writer'>

/** How the start of a `php-test` history ended. */
export type PhpTestHistoryBegun =
  { recorder: PhpTestHistoryRecorder } | { unavailable: string }

/**
 * Owns one live `php-test` run's history from its start to its one seal.
 * Created by {@link startPhpTestHistory} once the learner confirmed.
 */
export class PhpTestHistoryRecorder extends NodeRunHistoryRecorder<
  PhpTestHistoryWriter,
  PhpTestHistorySinkImpl,
  PhpTestHistorySummary,
  PhpTestSealCause | undefined,
  SinkOptions
> {
  /** Starts the history within its bound; a storage that fails answers `unavailable` and the run goes on. */
  static begin(
    input: NodeRunHistoryBeginInput<
      PhpTestHistoryWriter,
      SinkOptions,
      PhpTestHistorySummary
    >,
  ): Promise<PhpTestHistoryBegun> {
    return NodeRunHistoryRecorder.beginWith(
      input,
      (writer) => {
        const sink = new PhpTestHistorySinkImpl({ ...input.sink, writer })
        return new PhpTestHistoryRecorder(writer, sink, input)
      },
      (late) => late.seal(),
    )
  }

  /** Settles the `end` entry at once when the service accepts the whole-run deadline. */
  // Called by StudyService.
  // fallow-ignore-next-line unused-class-member
  settleEnd(end: PhpTestEnd): void {
    this.sink.end(0, end)
  }
}
