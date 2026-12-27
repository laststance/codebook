import type { HistorySealStatus } from './historyStorageDescriptor'
import { NodeRunHistoryWriter } from './nodeRunHistoryWriter'
import {
  NodeRunWriterRules,
  type NodeRunRuleProfile,
  type NodeRunTypes,
} from './nodeRunWriterRules'
import type { NodeRunEvidenceEntryInput } from './nodeServerHistorySchemas'
import { describeRustHistoryWriteFailure } from './utils/rustHistoryShared'

/**
 * Shared base writer for `rust-test` and `rust-bin` histories (`rust-tests.v1/` and `rust-bins.v1/`): queues validated entries, appends the single monotonic `end` entry, and shares one in-flight `seal()` across exit, stop, Save, deadline, and dispose.
 * Subclassed by `RustTestHistoryWriter` and `RustBinHistoryWriter`.
 */
export abstract class RustRunHistoryWriterBase<
  TTypes extends NodeRunTypes & {
    Header: NodeRunTypes['Header'] & { declaredStops: readonly unknown[] }
    Entry: NodeRunTypes['Entry'] & { elapsedMs: number }
  },
  TEntryInput extends Omit<TTypes['Entry'], 'sequence'> & { elapsedMs: number },
  TEndInput extends { elapsedMs: number },
  TCause,
> extends NodeRunHistoryWriter<TTypes> {
  protected constructor(
    directory: string,
    protected readonly rustHeader: TTypes['Header'],
    onClosed: () => void,
    ruleProfile: NodeRunRuleProfile<TTypes>,
  ) {
    super(
      directory,
      rustHeader,
      onClosed,
      new NodeRunWriterRules(
        rustHeader,
        describeRustHistoryWriteFailure,
        ruleProfile,
      ),
    )
  }

  /**
   * Queues one validated entry with monotonic sequence assignment.
   *
   * @param input - Journal entry payload without `sequence` (assigned atomically in append order).
   * @returns Resolves once the entry is durably written or recorded as a write failure.
   * @example await writer.appendEntry({ type: 'target', elapsedMs: 12, ... })
   */
  appendEntry(input: TEntryInput): Promise<void> {
    return this.appendCounted(input, () => this.append(input))
  }

  protected override queueEvidence(
    input: NodeRunEvidenceEntryInput,
  ): Promise<void> {
    return this.appendEntry(input as unknown as TEntryInput)
  }

  /**
   * Queues the single `end` entry and closes the writer to new appends.
   *
   * @param end - Profile-specific terminal entry payload without `type` or `sequence`.
   * @returns Resolves once the `end` entry settles on disk.
   * @example await writer.appendEnd({ elapsedMs: 420, kind: 'exited', exitCode: 0, stopsReached: [0], stopsNotReached: [] })
   */
  appendEnd(end: TEndInput): Promise<void> {
    return this.queueEnd(() =>
      this.append({
        type: 'end',
        ...end,
        elapsedMs: this.endTime(end.elapsedMs),
      } as unknown as Omit<TTypes['Entry'], 'sequence'>),
    )
  }

  /**
   * Ends and seals the history once, deriving a `failed` or `stopped` end when the run reported no own end.
   *
   * @param cause - Optional profile-specific seal cause when sealing without a run-reported `end`.
   * @returns The sealed journal hash, or `undefined` when an empty history folder was removed.
   * @example const sealHash = await writer.seal()
   */
  seal(cause?: TCause): Promise<string | undefined> {
    return this.sealOnce(() => this.appendEnd(this.derivedEnd(cause)))
  }

  override finish(
    _status?: HistorySealStatus,
    _reason?: string,
  ): Promise<string | undefined> {
    return this.seal()
  }

  /** Builds the shared stop-reach timing envelope for a derived `end` entry. */
  protected derivedEndStops(): {
    elapsedMs: number
    stopsReached: number[]
    stopsNotReached: number[]
  } {
    const stopsReached = [...this.offeredStops].sort((a, b) => a - b)
    const stopsNotReached = this.rustHeader.declaredStops.flatMap(
      (_stop, index) => (this.offeredStops.has(index) ? [] : [index]),
    )
    return {
      elapsedMs: this.endTime(this.runRules.lastElapsedMs),
      stopsReached,
      stopsNotReached,
    }
  }

  /** Builds the derived `failed` or `stopped` end entry when sealing without a run-reported end. */
  protected abstract derivedEnd(cause: TCause | undefined): TEndInput
}
