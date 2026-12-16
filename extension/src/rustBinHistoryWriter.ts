import { RUST_BIN_HISTORY_SEAL_VERSION } from './constants'
import type { NodeRunRuleProfile } from './nodeRunWriterRules'
import {
  rustBinHistoryEntrySchema,
  rustBinHistorySealSchema,
  type RustBinEndInput,
  type RustBinHistoryEntryInput,
  type RustBinHistoryHeader,
  type RustBinTargetEntry,
} from './rustBinHistorySchemas'
import type { RustBinHistoryTypes } from './rustBinHistoryTypes'
import type { RustBinFailureReport } from './rustBinRuntimeTypes'
import { RustRunHistoryWriterBase } from './rustRunHistoryWriterBase'
import { describeLastNodeServerEntry } from './utils/evaluateNodeServerCapture'
import { evaluateRustBinCapture } from './utils/evaluateRustBinCapture'
import { acceptRustBinEntry } from './utils/nodeServerJournalRules'
import { recordRustBinFailure } from './utils/recordRustBinFailure'

/** Rule profile connecting `RustBinHistoryWriter` to `NodeRunWriterRules`. */
const RUST_BIN_RULE_PROFILE: NodeRunRuleProfile<RustBinHistoryTypes> = {
  sealVersion: RUST_BIN_HISTORY_SEAL_VERSION,
  parseEntry: (value) => rustBinHistoryEntrySchema.parse(value),
  parseSeal: (value) => rustBinHistorySealSchema.parse(value),
  accept: acceptRustBinEntry,
  evaluate: evaluateRustBinCapture,
  describeEntry: describeLastNodeServerEntry,
  holdsNothingToReplay: (progress) =>
    progress.stopCount === 0 && !progress.hasObservedResult,
}

/** Optional failure cause passed by the service when sealing a `rust-bin` history that has no own `end` entry yet. */
export type RustBinSealCause = { failure: RustBinFailureReport }

/**
 * Writes a `rust-bin` run's durable journal (`rust-bins.v1/<studyId>/events.jsonl`) and `sealed.json` in verified sequence order.
 * Created by {@link rustBinStorageDescriptor} once the learner confirms the run; fed through {@link RustBinHistorySink}.
 */
export class RustBinHistoryWriter extends RustRunHistoryWriterBase<
  RustBinHistoryTypes,
  RustBinHistoryEntryInput,
  RustBinEndInput,
  RustBinSealCause
> {
  constructor(
    directory: string,
    rustHeader: RustBinHistoryHeader,
    onClosed: () => void,
    _describeCause: (error: unknown) => string,
  ) {
    super(directory, rustHeader, onClosed, RUST_BIN_RULE_PROFILE)
  }

  /** Appends the resolved Cargo binary target and toolchain versions right before debugger launch. */
  // Called via the sink's writer port.
  // fallow-ignore-next-line unused-class-member
  appendTarget(
    facts: Omit<RustBinTargetEntry, 'type' | 'sequence'>,
  ): Promise<void> {
    return this.appendEntry({ type: 'target', ...facts })
  }

  protected override derivedEnd(
    cause: RustBinSealCause | undefined,
  ): RustBinEndInput {
    const stops = this.derivedEndStops()
    return cause
      ? {
          ...stops,
          kind: 'failed',
          failure: recordRustBinFailure(cause.failure),
        }
      : { ...stops, kind: 'stopped' }
  }
}
