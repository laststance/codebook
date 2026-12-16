import type { NodeRunHistorySinkInput } from './nodeRunHistorySink'
import type { RustBinEndInput } from './rustBinHistorySchemas'
import type { RustBinHistoryWriter } from './rustBinHistoryWriter'
import type {
  RustBinEnd,
  RustBinHistorySink,
  RustBinTargetFacts,
} from './rustBinRuntimeTypes'
import { RustRunHistorySinkBase } from './rustRunHistorySinkBase'
import { recordRustBinFailure } from './utils/recordRustBinFailure'
import { recordedRustToolchain } from './utils/rustHistoryShared'

/** Dependencies injected into {@link RustBinHistorySinkImpl} by `startRustBinHistory`. */
export type RustBinHistorySinkInput =
  NodeRunHistorySinkInput<RustBinHistoryWriter>

/**
 * Bridges synchronous live `OwnedRustBinRun` notifications (`target`, `output`, `stop`, `end`) into `RustBinHistoryWriter` entries on one monotonic clock.
 * Created by {@link RustBinHistoryRecorder.begin} after learner confirmation.
 */
export class RustBinHistorySinkImpl
  extends RustRunHistorySinkBase<
    RustBinHistoryWriter,
    RustBinEnd,
    RustBinEndInput
  >
  implements RustBinHistorySink
{
  target(elapsedMs: number, facts: RustBinTargetFacts): void {
    this.guard(() => {
      if (this.ended) return
      return this.input.writer.appendTarget({
        packageName: facts.packageName,
        binName: facts.binName,
        cwd: facts.cwd,
        toolchain: recordedRustToolchain(facts.toolchain),
        prettyPrintersLoaded: facts.prettyPrintersLoaded,
        elapsedMs: this.structural(elapsedMs),
      })
    })
  }

  protected override recordedEnd(at: number, end: RustBinEnd): RustBinEndInput {
    const stops = {
      elapsedMs: at,
      stopsReached: end.stopsReached,
      stopsNotReached: end.stopsNotReached,
    }
    if (end.kind === 'failed')
      return {
        ...stops,
        kind: 'failed',
        failure: recordRustBinFailure(end.failure),
      }
    if (end.kind === 'stopped') return { ...stops, kind: 'stopped' }
    return {
      ...stops,
      kind: 'exited',
      exitCode: end.exitCode,
    }
  }
}
