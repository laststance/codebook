import { PHP_TEST_HISTORY_SEAL_VERSION } from './constants'
import type { NodeRunRuleProfile } from './nodeRunWriterRules'
import {
  phpTestHistoryEntrySchema,
  type PhpTestHistoryHeader,
  phpTestHistorySealSchema,
  type PhpTestTargetEntry,
} from './phpTestHistorySchemas'
import type {
  PhpTestEndInput,
  PhpTestHistoryEntryInput,
  PhpTestHistoryTypes,
} from './phpTestHistoryTypes'
import { RustRunHistoryWriterBase } from './rustRunHistoryWriterBase'
import { describeLastNodeServerEntry } from './utils/evaluateNodeServerCapture'
import { evaluatePhpTestCapture } from './utils/evaluatePhpTestCapture'
import { acceptPhpTestEntry } from './utils/nodeServerJournalRules'
import { recordPhpTestFailure } from './utils/recordPhpTestFailure'

/** What {@link NodeRunWriterRules} needs to know of the php-test profile. */
const PHP_TEST_RULE_PROFILE: NodeRunRuleProfile<PhpTestHistoryTypes> = {
  sealVersion: PHP_TEST_HISTORY_SEAL_VERSION,
  parseEntry: (value) => phpTestHistoryEntrySchema.parse(value),
  parseSeal: (value) => phpTestHistorySealSchema.parse(value),
  accept: acceptPhpTestEntry,
  evaluate: evaluatePhpTestCapture,
  describeEntry: describeLastNodeServerEntry,
  holdsNothingToReplay: (progress) =>
    progress.stopCount === 0 && !progress.hasObservedResult,
}

/** The failure the service names when it seals a history whose run gave no end. */
export type PhpTestSealCause = { failure: { code: string; reason?: string } }

/**
 * Writes a `php-test` run's journal and seal (`php-tests.v1/<studyId>/`).
 * Created by {@link phpTestStorageDescriptor} once the learner confirmed the run; fed through {@link PhpTestHistorySink}.
 */
export class PhpTestHistoryWriter extends RustRunHistoryWriterBase<
  PhpTestHistoryTypes,
  PhpTestHistoryEntryInput,
  PhpTestEndInput,
  PhpTestSealCause
> {
  constructor(
    directory: string,
    header: PhpTestHistoryHeader,
    onClosed: () => void,
  ) {
    super(directory, header, onClosed, PHP_TEST_RULE_PROFILE)
  }

  /** Appends what runs the test, before its first statement. */
  // Called through the sink's writer port.
  // fallow-ignore-next-line unused-class-member
  appendTarget(
    facts: Omit<PhpTestTargetEntry, 'type' | 'sequence'>,
  ): Promise<void> {
    return this.appendEntry({ type: 'target', ...facts })
  }

  protected override derivedEnd(
    cause: PhpTestSealCause | undefined,
  ): PhpTestEndInput {
    const stops = this.derivedEndStops()
    return cause
      ? {
          ...stops,
          kind: 'failed',
          failure: recordPhpTestFailure(cause.failure),
        }
      : { ...stops, kind: 'stopped', stoppedBy: 'codebook' }
  }
}
