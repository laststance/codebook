import {
  bashScriptHistoryEntrySchema,
  bashScriptHistorySealSchema,
  type BashScriptEndInput,
  type BashScriptHistoryEntryInput,
  type BashScriptHistoryHeader,
  type BashScriptTargetEntry,
} from './bashScriptHistorySchemas'
import type { BashScriptHistoryTypes } from './bashScriptHistoryTypes'
import { BASH_SCRIPT_HISTORY_SEAL_VERSION } from './constants'
import type { NodeRunRuleProfile } from './nodeRunWriterRules'
import { RustRunHistoryWriterBase } from './rustRunHistoryWriterBase'
import { evaluateBashScriptCapture } from './utils/evaluateBashScriptCapture'
import { describeLastNodeServerEntry } from './utils/evaluateNodeServerCapture'
import { acceptBashScriptEntry } from './utils/nodeServerJournalRules'
import { recordBashScriptFailure } from './utils/recordBashScriptFailure'

/** What {@link NodeRunWriterRules} needs to know of the bash-script profile. */
const BASH_SCRIPT_RULE_PROFILE: NodeRunRuleProfile<BashScriptHistoryTypes> = {
  sealVersion: BASH_SCRIPT_HISTORY_SEAL_VERSION,
  parseEntry: (value) => bashScriptHistoryEntrySchema.parse(value),
  parseSeal: (value) => bashScriptHistorySealSchema.parse(value),
  accept: acceptBashScriptEntry,
  evaluate: evaluateBashScriptCapture,
  describeEntry: describeLastNodeServerEntry,
  holdsNothingToReplay: (progress) =>
    progress.stopCount === 0 && !progress.hasObservedResult,
}

/** The failure the service names when it seals a history whose run gave no end. */
export type BashScriptSealCause = { failure: { code: string; reason?: string } }

/**
 * Writes a `bash-script` run's journal and seal (`bash-scripts.v1/<studyId>/`).
 * Created by {@link bashScriptStorageDescriptor} once the learner confirmed the run; fed through {@link BashScriptHistorySink}.
 */
export class BashScriptHistoryWriter extends RustRunHistoryWriterBase<
  BashScriptHistoryTypes,
  BashScriptHistoryEntryInput,
  BashScriptEndInput,
  BashScriptSealCause
> {
  constructor(
    directory: string,
    header: BashScriptHistoryHeader,
    onClosed: () => void,
  ) {
    super(directory, header, onClosed, BASH_SCRIPT_RULE_PROFILE)
  }

  /** Appends which Bash runs the script, before its first line. */
  // Called through the sink's writer port.
  // fallow-ignore-next-line unused-class-member
  appendTarget(
    facts: Omit<BashScriptTargetEntry, 'type' | 'sequence'>,
  ): Promise<void> {
    return this.appendEntry({ type: 'target', ...facts })
  }

  protected override derivedEnd(
    cause: BashScriptSealCause | undefined,
  ): BashScriptEndInput {
    const stops = this.derivedEndStops()
    if (!cause) return { ...stops, kind: 'stopped', stoppedBy: 'codebook' }
    const failure = recordBashScriptFailure(cause.failure)
    return { ...stops, kind: 'failed', failure }
  }
}
