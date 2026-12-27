import {
  NodeRunHistorySinkBase,
  type NodeRunHistoryWriterPort,
} from './nodeRunHistorySink'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type { RustTestCapture } from './rustTestRuntimeTypes'
import { recordedPath } from './utils/recordedPath'
import { MISSING_RUST_SNAPSHOT } from './utils/rustHistoryShared'

/**
 * Shared base sink for `rust-test` and `rust-bin` histories: enforces single-end idempotency, guards late writes, and routes captured stops into `NodeRunHistorySinkBase.captureStop` on one monotonic clock.
 * Subclassed by `RustTestHistorySinkImpl` and `RustBinHistorySinkImpl`.
 */
export abstract class RustRunHistorySinkBase<
  TWriter extends NodeRunHistoryWriterPort & {
    appendEnd(end: TEndInput): Promise<void>
  },
  TEnd,
  TEndInput,
> extends NodeRunHistorySinkBase<TWriter> {
  protected ended = false

  /**
   * Records one reached declared stop with its verified source and debugger snapshot, dropping late hits after `end`.
   *
   * @param elapsedMs - Milliseconds since debugger launch on the run clock.
   * @param generation - Monotonic pause generation reported by the debugger.
   * @param capture - Verified source location, frame, and inspected facts for the stop.
   * @param snapshot - Captured debugger snapshot, or `undefined` when unavailable.
   * @example sink.stop(120, 1, capture, snapshot)
   */
  stop(
    elapsedMs: number,
    generation: number,
    capture: RustTestCapture,
    snapshot: ReplayDebugSnapshot | undefined,
  ): void {
    this.guard(() => {
      // A capture that finishes after the end was recorded is a late hit, not a fault: it is not written and the history stays whole.
      if (this.ended) return
      return this.captureStop(
        this.structural(elapsedMs),
        { declaredStopIndex: capture.stopIndex },
        generation,
        {
          path: recordedPath(
            capture.source.path,
            this.input.hidePathRoots ?? this.input.sanitize,
          ),
          line: capture.source.line,
          sourceHash: capture.source.hash,
          column: capture.source.column,
          frameName: capture.frame.name,
          facts: capture.facts,
          unavailable: capture.unavailableFacts,
          factsNotSet: capture.factsNotSet,
          dataSet: capture.dataSet,
          snapshot: snapshot ?? MISSING_RUST_SNAPSHOT,
        },
      )
    })
  }

  /**
   * Records the single closing `end` entry once and drops any duplicate late end reports.
   *
   * @param elapsedMs - Milliseconds since debugger launch on the run clock.
   * @param end - Profile-specific terminal outcome (`exited`, `failed`, or `stopped`).
   * @example sink.end(450, { kind: 'exited', exitCode: 0, stopsReached: [0], stopsNotReached: [] })
   */
  end(elapsedMs: number, end: TEnd): void {
    this.guard(() => {
      // A second end (a late exit after the deadline settled the end) is dropped, never a fault.
      if (this.ended) return
      this.ended = true
      return this.input.writer.appendEnd(
        this.recordedEnd(this.structural(elapsedMs), end),
      )
    })
  }

  /** Shapes the profile-specific `end` report into the validated journal `end` entry input. */
  protected abstract recordedEnd(at: number, end: TEnd): TEndInput
}
