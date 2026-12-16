import { RUST_TEST_HISTORY_SEAL_VERSION } from './constants'
import type { NodeRunRuleProfile } from './nodeRunWriterRules'
import { RustRunHistoryWriterBase } from './rustRunHistoryWriterBase'
import {
  rustTestHistoryEntrySchema,
  rustTestHistorySealSchema,
  type RustTestEndInput,
  type RustTestFailureReport,
  type RustTestHistoryEntryInput,
  type RustTestHistoryHeader,
  type RustTestTargetEntry,
} from './rustTestHistorySchemas'
import type { RustTestHistoryTypes } from './rustTestHistoryTypes'
import { describeLastNodeServerEntry } from './utils/evaluateNodeServerCapture'
import { evaluateRustTestCapture } from './utils/evaluateRustTestCapture'
import { acceptRustTestEntry } from './utils/nodeServerJournalRules'
import { recordRustTestFailure } from './utils/recordRustTestFailure'

/** What differs between the rust-test writer's rules and the other node run writers'. */
const RUST_TEST_RULE_PROFILE: NodeRunRuleProfile<RustTestHistoryTypes> = {
  sealVersion: RUST_TEST_HISTORY_SEAL_VERSION,
  parseEntry: (value) => rustTestHistoryEntrySchema.parse(value),
  parseSeal: (value) => rustTestHistorySealSchema.parse(value),
  accept: acceptRustTestEntry,
  evaluate: evaluateRustTestCapture,
  describeEntry: describeLastNodeServerEntry,
  // A test that ended before its first stop still has an observed result (its output, its exit): kept, with the missing stops named. A run that failed or was stopped before the test did anything holds nothing to replay.
  holdsNothingToReplay: (progress) =>
    progress.stopCount === 0 && !progress.hasObservedResult,
}

/** What a seal without the run's own end is told by the service: the run's failure (the whole-run deadline's, for example), so the derived end reads `failed` instead of `stopped`.
 * Passed to {@link RustTestHistoryRecorder.seal} by the service's seal.
 * @example await recorder.seal({ failure: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' } }, 10_000)
 */
export type RustTestSealCause = { failure: RustTestFailureReport }

/**
 * Writes a rust-test run's evidence as it happens: what Cargo resolved, output, executed sources, stops and the one `end`, in the verified order every reader checks.
 * Source text is stored once per `(path, hash)` just before the first stop that needs it; output has its own budget, so a chatty test never crowds out the stops or the end. The seal's append reason names a failed write by its error code only.
 * Built by {@link rustTestStorageDescriptor} when the store reserves a history; the run feeds it through {@link RustTestHistorySink}.
 * @example const writer = await repository.rustTestHistories.start(header); await writer.seal()
 */
export class RustTestHistoryWriter extends RustRunHistoryWriterBase<
  RustTestHistoryTypes,
  RustTestHistoryEntryInput,
  RustTestEndInput,
  RustTestSealCause
> {
  /**
   * @param directory - The history's folder.
   * @param rustHeader - The history's header.
   * @param onClosed - Told when the writer closed.
   * @param _describeCause - The store's describer of a failure; unused, because the seal words a failed write by its code only.
   */
  constructor(
    directory: string,
    rustHeader: RustTestHistoryHeader,
    onClosed: () => void,
    _describeCause: (error: unknown) => string,
  ) {
    super(directory, rustHeader, onClosed, RUST_TEST_RULE_PROFILE)
  }

  /**
   * Queues the `target` entry: what Cargo resolved and the run used. Written once, before the test is launched and before any source, stop or output.
   * @param facts - The resolved package, target, tool versions and formatter state, with their time since launch.
   * @returns Settles when the entry is durable; rejects when the rules or the disk refuse it; settles at once when the writer is already closed by `end`.
   * @example await writer.appendTarget({ elapsedMs: 0, packageName: 'fallow-types', target: { kind: 'lib', name: 'fallow_types' }, toolchain: { cargoVersion: '1.100.0' }, prettyPrintersLoaded: true })
   */
  // Called by the Rust sink through its writer port, which static analysis cannot trace to this class.
  // fallow-ignore-next-line unused-class-member
  appendTarget(
    facts: Omit<RustTestTargetEntry, 'type' | 'sequence'>,
  ): Promise<void> {
    return this.appendEntry({ type: 'target', ...facts })
  }

  /** The end of a run sealed without its own: `failed` for a cause, else `stopped`, with the stops offered so far. */
  protected override derivedEnd(
    cause: RustTestSealCause | undefined,
  ): RustTestEndInput {
    const stops = this.derivedEndStops()
    return cause
      ? {
          ...stops,
          kind: 'failed',
          failure: recordRustTestFailure(cause.failure),
        }
      : { ...stops, kind: 'stopped' }
  }
}
