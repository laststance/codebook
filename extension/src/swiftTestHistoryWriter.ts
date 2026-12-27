import { SWIFT_TEST_HISTORY_SEAL_VERSION } from './constants'
import type { StopIndex } from './domainTypes'
import type { NodeRunRuleProfile } from './nodeRunWriterRules'
import { RustRunHistoryWriterBase } from './rustRunHistoryWriterBase'
import {
  swiftTestHistoryEntrySchema,
  swiftTestHistorySealSchema,
  type SwiftTestEndInput,
  type SwiftTestHistoryEntryInput,
  type SwiftTestHistoryHeader,
  type SwiftTestTargetEntry,
} from './swiftTestHistorySchemas'
import type { SwiftTestHistoryTypes } from './swiftTestHistoryTypes'
import { describeLastNodeServerEntry } from './utils/evaluateNodeServerCapture'
import { evaluateSwiftTestCapture } from './utils/evaluateSwiftTestCapture'
import { acceptSwiftTestEntry } from './utils/nodeServerJournalRules'
import { recordSwiftTestFailure } from './utils/recordSwiftTestFailure'
import { SwiftHitCounter } from './utils/swiftHitCounter'

/** What {@link NodeRunWriterRules} needs to know of the swift-test profile. */
const SWIFT_TEST_RULE_PROFILE: NodeRunRuleProfile<SwiftTestHistoryTypes> = {
  sealVersion: SWIFT_TEST_HISTORY_SEAL_VERSION,
  parseEntry: (value) => swiftTestHistoryEntrySchema.parse(value),
  parseSeal: (value) => swiftTestHistorySealSchema.parse(value),
  accept: acceptSwiftTestEntry,
  evaluate: evaluateSwiftTestCapture,
  describeEntry: describeLastNodeServerEntry,
  holdsNothingToReplay: (progress) =>
    progress.stopCount === 0 && !progress.hasObservedResult,
}

/** The failure the service names when it seals a history whose run gave no end. */
export type SwiftTestSealCause = { failure: { code: string; reason?: string } }

/**
 * Writes a `swift-test` run's journal and seal (`swift-tests.v1/<studyId>/`).
 * Created by {@link swiftTestStorageDescriptor} once the learner confirmed the run; fed through {@link SwiftTestHistorySink}.
 */
export class SwiftTestHistoryWriter extends RustRunHistoryWriterBase<
  SwiftTestHistoryTypes,
  SwiftTestHistoryEntryInput,
  SwiftTestEndInput,
  SwiftTestSealCause
> {
  /** Hits of declared stops that Codebook could not call the test's. */
  private readonly unattributedHits = new SwiftHitCounter()

  constructor(
    directory: string,
    header: SwiftTestHistoryHeader,
    onClosed: () => void,
  ) {
    super(directory, header, onClosed, SWIFT_TEST_RULE_PROFILE)
  }

  /** Appends what the build used, right before the program starts. */
  // Called through the sink's writer port.
  // fallow-ignore-next-line unused-class-member
  appendTarget(
    facts: Omit<SwiftTestTargetEntry, 'type' | 'sequence'>,
  ): Promise<void> {
    return this.appendEntry({ type: 'target', ...facts })
  }

  /** Counts one hit nobody can call the test's; the end names it, whatever ends the run. */
  // Called through the sink's writer port.
  // fallow-ignore-next-line unused-class-member
  countUnattributedHit(stopIndex: StopIndex): void {
    this.unattributedHits.add(stopIndex)
  }

  override appendEnd(end: SwiftTestEndInput): Promise<void> {
    return super.appendEnd({ ...end, ...this.unattributedHits.fields() })
  }

  protected override derivedEnd(
    cause: SwiftTestSealCause | undefined,
  ): SwiftTestEndInput {
    const stops = this.derivedEndStops()
    if (!cause) return { ...stops, kind: 'stopped' }
    const failure = recordSwiftTestFailure(cause.failure)
    return { ...stops, kind: 'failed', failure }
  }
}
