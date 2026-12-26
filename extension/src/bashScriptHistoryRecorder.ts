import {
  BashScriptHistorySinkImpl,
  type BashScriptHistorySinkInput,
} from './bashScriptHistorySink'
import type { BashScriptHistorySummary } from './bashScriptHistoryTypes'
import type {
  BashScriptHistoryWriter,
  BashScriptSealCause,
} from './bashScriptHistoryWriter'
import type { BashScriptEnd } from './bashScriptRuntimeTypes'
import {
  NodeRunHistoryRecorder,
  type NodeRunHistoryBeginInput,
} from './nodeRunHistoryRecorder'

type SinkOptions = Omit<BashScriptHistorySinkInput, 'writer'>

/** How the start of a `bash-script` history ended. */
export type BashScriptHistoryBegun =
  { recorder: BashScriptHistoryRecorder } | { unavailable: string }

/**
 * Owns one live `bash-script` run's history from its start to its one seal.
 * Created by {@link startBashScriptHistory} once the learner confirmed.
 */
export class BashScriptHistoryRecorder extends NodeRunHistoryRecorder<
  BashScriptHistoryWriter,
  BashScriptHistorySinkImpl,
  BashScriptHistorySummary,
  BashScriptSealCause | undefined,
  SinkOptions
> {
  /** Starts the history within its bound; a storage that fails answers `unavailable` and the run goes on. */
  static begin(
    input: NodeRunHistoryBeginInput<
      BashScriptHistoryWriter,
      SinkOptions,
      BashScriptHistorySummary
    >,
  ): Promise<BashScriptHistoryBegun> {
    return NodeRunHistoryRecorder.beginWith(
      input,
      (writer) => {
        const sink = new BashScriptHistorySinkImpl({ ...input.sink, writer })
        return new BashScriptHistoryRecorder(writer, sink, input)
      },
      (late) => late.seal(),
    )
  }

  /** Settles the `end` entry at once when the service accepts the whole-run deadline. */
  // Called by StudyService.
  // fallow-ignore-next-line unused-class-member
  settleEnd(end: BashScriptEnd): void {
    this.sink.end(0, end)
  }
}
