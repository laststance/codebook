import { RUST_TEST_HISTORY_SEAL_VERSION } from './constants'
import { NodeRunHistoryWriter } from './nodeRunHistoryWriter'
import {
  NodeRunWriterRules,
  type NodeRunRuleProfile,
} from './nodeRunWriterRules'
import type { NodeRunEvidenceEntryInput } from './nodeServerHistorySchemas'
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

/**
 * Words a failed write for the seal's append reason by its error code only (`ENOSPC`), so no message of the failure reaches `sealed.json`.
 * @param error - What refused or failed the write.
 * @returns The file-system code, or a fixed phrase for a failure without one.
 * @example describeRustHistoryWriteFailure(Object.assign(new Error('no space'), { code: 'ENOSPC' })) // => 'ENOSPC'
 */
function describeRustHistoryWriteFailure(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : undefined
  return typeof code === 'string' && /^E[A-Z0-9]{2,31}$/.test(code)
    ? code
    : 'the write was refused'
}

/**
 * What a seal without the run's own end is told by the service: the run's failure (the whole-run deadline's, for example), so the derived end reads `failed` instead of `stopped`.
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
export class RustTestHistoryWriter extends NodeRunHistoryWriter<RustTestHistoryTypes> {
  /**
   * @param directory - The history's folder.
   * @param rustHeader - The history's header.
   * @param onClosed - Told when the writer closed.
   * @param _describeCause - The store's describer of a failure; unused, because the seal words a failed write by its code only.
   */
  constructor(
    directory: string,
    private readonly rustHeader: RustTestHistoryHeader,
    onClosed: () => void,
    _describeCause: (error: unknown) => string,
  ) {
    super(
      directory,
      rustHeader,
      onClosed,
      new NodeRunWriterRules(
        rustHeader,
        describeRustHistoryWriteFailure,
        RUST_TEST_RULE_PROFILE,
      ),
    )
  }

  /**
   * Queues one entry exactly as given; the low-level door the typed methods use, public so a test can offer an entry the typed methods would never build.
   * @param input - The entry without its sequence.
   * @returns Settles when the entry is durable; rejects when the rules or the disk refuse it.
   * @example await writer.appendEntry({ type: 'output', elapsedMs: 3, channel: 'stdout', text: 'running 1 test\n' })
   */
  appendEntry(input: RustTestHistoryEntryInput): Promise<void> {
    return this.appendCounted(input, () => this.append(input))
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

  protected override queueEvidence(
    input: NodeRunEvidenceEntryInput,
  ): Promise<void> {
    return this.appendEntry(input)
  }

  /**
   * Queues the one `end` of the run and closes the writer to new appends: anything offered later is dropped and is no failure. `end` is written once, behind every entry accepted before it, carrying the largest accepted time.
   * @param end - How the run ended, its failure already reduced to known words.
   * @returns Settles when the `end` is durable or could not be written (the seal then reads partial).
   * @example await writer.appendEnd({ elapsedMs: 900, kind: 'exited', verdict, stopsReached: [0], stopsNotReached: [] })
   */
  appendEnd(end: RustTestEndInput): Promise<void> {
    return this.queueEnd(() =>
      this.append({
        type: 'end',
        ...end,
        elapsedMs: this.endTime(end.elapsedMs),
      }),
    )
  }

  /**
   * Ends and seals the history: the `end` is queued (the run's own, already queued; else a `failed` end for `cause`; else a `stopped` end, each with the stops offered so far), the accepted entries are written, then `sealed.json`. Stop, Save, the deadline, dispose and the window's close all call it and share one seal.
   * @param cause - The run's failure the service holds when the run gave no end of its own.
   * @returns The sealed journal's hash; `undefined` for a writer abandoned before the call.
   * @throws When the seal cannot be written or the writer is abandoned while the seal is in flight.
   * @example await writer.seal({ failure: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' } })
   */
  seal(cause?: RustTestSealCause): Promise<string | undefined> {
    return this.sealOnce(() => this.appendEnd(this.derivedEnd(cause)))
  }

  /**
   * Seals through {@link seal}, so no rust-test `sealed.json` is ever written without its `end`. The status and reason are decided by the evidence, so both arguments are ignored.
   * @returns The sealed journal's hash; `undefined` for a writer abandoned before the call.
   * @throws When the seal cannot be written or the writer is abandoned while it is in flight.
   * @example await writer.finish('partial')
   */
  override finish(
    _status?: 'complete' | 'partial',
    _reason?: string,
  ): Promise<string | undefined> {
    return this.seal()
  }

  /** The end of a run sealed without its own: `failed` for a cause, else `stopped`, with the stops offered so far. */
  private derivedEnd(cause: RustTestSealCause | undefined): RustTestEndInput {
    const stopsReached = [...this.offeredStops].sort((a, b) => a - b)
    const stopsNotReached = this.rustHeader.declaredStops.flatMap(
      (_stop, index) => (this.offeredStops.has(index) ? [] : [index]),
    )
    const stops = {
      elapsedMs: this.endTime(this.runRules.lastElapsedMs),
      stopsReached,
      stopsNotReached,
    }
    return cause
      ? {
          ...stops,
          kind: 'failed',
          failure: recordRustTestFailure(cause.failure),
        }
      : { ...stops, kind: 'stopped' }
  }
}
