import type {
  InstanceId,
  LearningStepId,
  RunId,
  StudyId,
  WorkspaceKey,
} from './domainTypes'
import type { CitationReference } from './utils/assertNodeLearningCitations'
import type { NodeLearningNeeds } from './utils/listMissingNodeExplanations'
import type { CitableEvent } from './utils/recordingJournalScan'

/** The fields every history header has, whatever its profile. */
export type HistoryHeaderBase = {
  profile: string
  workspaceKey: WorkspaceKey
  studyId: StudyId
  instanceId: InstanceId
  runId: RunId
  createdAt: string
}

/** The fields every journal entry has, whatever its profile. */
export type HistoryEntryBase = {
  type: string
  sequence: number
  elapsedMs: number
}

/**
 * How a history was closed: `complete` when it holds everything of its run and the run went well, else `partial`; a failed test is `partial` even with every stop recorded.
 * Asked for by {@link StudyService} at a run's end. The profile's writer decides: a test's refuses a `complete` its journal does not prove ({@link HistoryWriterRules.assertSealable}), and a server's reads the status from what it recorded.
 * @example 'partial' // the learner stopped the run
 */
export type HistorySealStatus = 'complete' | 'partial'

/**
 * What a reader finds of a history: its seal's {@link HistorySealStatus} (`partial` for one that cannot be read, whatever its seal says), `recording` while a window still writes it, or `interrupted` when it has no seal and nobody writes it any more.
 * Made by the store that reads the history's folder.
 * @example 'interrupted' // the window that recorded it crashed
 */
export type HistorySummaryStatus =
  'recording' | 'complete' | 'partial' | 'interrupted'

/**
 * Whether a history's files could be read and match their seal; an `unavailable` one stands in the list with its reason and cannot be opened.
 * Made by the store when it lists its histories.
 * @example 'verified'
 */
export type HistoryVerification = 'verified' | 'unavailable'

/** The fields every seal has, whatever its profile. */
export type HistorySealBase = {
  studyId: StudyId
  entryCount: number
  journalBytes: number
  journalHash: string
  status: HistorySealStatus
  endedAt: string
  reason?: string
}

/** The fields every summary has, whatever its profile. */
export type HistorySummaryBase = {
  studyId: StudyId
  createdAt: string
  profile: string
  status: HistorySummaryStatus
  reason?: string
  verification: HistoryVerification
}

/** The fields every saved learning material has, whatever its profile. */
type HistoryMaterialBase = {
  studyId: StudyId
  revision: number
  updatedAt: string
  content: { steps: readonly { id: string; reference?: CitationReference }[] }
}

/** The types one profile fixes: what a store with its descriptor reads and writes. */
export type HistoryTypes = {
  Header: HistoryHeaderBase
  Entry: HistoryEntryBase
  Seal: HistorySealBase
  Progress: unknown
  Summary: HistorySummaryBase
  /** The learning material the chat saves for a history of this profile. */
  Material: HistoryMaterialBase
  /** The content of that material, as the save route offers it. */
  MaterialContent: HistoryMaterialBase['content']
  /** The writer class a store of this profile hands to its caller. */
  Writer: object
}

/** A verified history as a store returns it. */
export type HistoryIndexOf<Types extends HistoryTypes> = {
  header: Types['Header']
  entries: Types['Entry'][]
  seal?: Types['Seal']
  status: HistorySummaryStatus
  reason?: string
}

/** What the writer asks of a profile's rules, one instance per writer, holding that writer's state. */
export type HistoryWriterRules<Types extends HistoryTypes> = {
  /** The largest journal this profile writes. */
  readonly journalLimitBytes: number
  readonly maxEntries: number
  /** The room kept free of this entry for the profile's closing entries (pauses ending, the result); an entry that would use it is refused without ending the timeline. Absent or undefined: the entry has no reserve, so its refusal ends the timeline. */
  reserveFor?(
    entry: Types['Entry'],
  ): { bytes: number; entries: number } | undefined
  /** Parses a numbered entry the writer is about to write. */
  parseEntry(value: unknown): Types['Entry']
  /** Gives the header the history needs before this entry is written, when its present one is too old for the entry; absent or undefined keeps the header. */
  headerFor?(
    entry: Types['Entry'],
    header: Types['Header'],
  ): Types['Header'] | undefined
  /** Refuses an entry that breaks the profile's order rules; changes nothing. @throws The refusal. */
  check(entry: Types['Entry']): void
  /** Records an entry whose line is durable. */
  commit(entry: Types['Entry']): void
  /** Whether the journal holds nothing to replay, so the folder is removed at the seal. */
  holdsNothingToReplay(entryCount: number): boolean
  /** Refuses a seal the profile cannot honestly make, before the journal is read. @throws The refusal. */
  assertSealable(status: HistorySealStatus, failed: boolean): void
  /** Builds and validates the seal from the journal as written. */
  buildSeal(input: {
    studyId: StudyId
    status: HistorySealStatus
    reason?: string
    journal: Buffer
    entryCount: number
    endedAt: string
    /** The first failed append, when one ended the timeline. */
    appendFailure?: Error
    /** Whether an entry or byte bound refused an entry. */
    limitReached: boolean
  }): Types['Seal']
  readonly sealLimitBytes: number
}

/** What the incremental scan of a history another window records asks of a profile. */
export type HistoryScanRules<Types extends HistoryTypes> = {
  readonly journalLimitBytes: number
  parseEntry(value: unknown): Types['Entry']
  start(): Types['Progress']
  accept(
    progress: Types['Progress'],
    entry: Types['Entry'],
    header: Types['Header'],
  ): void
  /** `progress` is what the entries up to and including this one established, for a profile whose citable event needs an earlier entry (an extension capture takes its context from its pause); `seal` is the sealed history's seal (absent while it records), for a profile whose seal withdraws events from citation (a Bun test history's stops attributed to no test). */
  citableOf(
    entry: Types['Entry'],
    progress: Types['Progress'],
    seal?: Types['Seal'],
  ): CitableEvent | undefined
  /** Whether a scan keeps the whole entry (a recording keeps only what a summary counts). */
  keeps(entry: Types['Entry']): boolean
}

/** What a store asks of a profile to keep the chat's learning material beside its journal. */
export type HistoryLearningMaterialCodec<Types extends HistoryTypes> = {
  /** Parses a saved material file. @throws When it does not parse. */
  parseMaterial(value: unknown): Types['Material']
  /** Parses the content an agent offers. @throws When it does not parse; the refusal names the offending element. */
  parseContent(value: unknown): Types['MaterialContent']
  /** Builds the saved material of a content at its revision. */
  buildMaterial(input: {
    studyId: StudyId
    revision: number
    updatedAt: string
    content: Types['MaterialContent']
  }): Types['Material']
  /** Refuses a content whose step cites what the journal does not hold. @throws An `INVALID_REFERENCE` error. */
  assertCitations(
    content: Types['MaterialContent'],
    citable: ReadonlyMap<number, CitableEvent>,
    lead?: (stepId: LearningStepId) => string,
  ): void
}

/**
 * One storage descriptor per history profile: its folder, codec and validation, order rules, journal-scan rules, seal evaluator and summary. The store is generic over it, so a later execution form adds a descriptor instead of branches. It never imports UI: the UI adapter of a profile (text catalog, learner events, accessible words) is separate.
 * Passed to {@link NodeTestHistoryStore}; the default is {@link nodeTestStorageDescriptor}.
 */
export type HistoryStorageDescriptor<Types extends HistoryTypes> = {
  readonly profile: Types['Header']['profile']
  /** The folder under the learning directory. */
  readonly directoryName: string
  /** Whether the store may remove a history of this profile ({@link NodeHistoryStore.removeHistory}); enabled across all six non-browser history profiles. */
  readonly removable?: boolean
  readonly journalLimitBytes: number
  readonly sealLimitBytes: number
  /** What the store words when it meets a journal that does not verify. */
  readonly words: { interruptedPrefix: string; noSeal: string; subject: string }
  /** Adds the profile's version field to a header the caller built. */
  stampHeader(
    input: Omit<Types['Header'], 'version' | 'formatVersion'>,
  ): unknown
  parseHeader(value: unknown): Types['Header']
  parseSeal(value: unknown): Types['Seal']
  parseIndex(value: HistoryIndexOf<Types>): HistoryIndexOf<Types>
  scanRules: HistoryScanRules<Types>
  /** Gives the sentence with which a history without a seal withdrew its stops' attribution, from its entries in journal order, so {@link NodeHistoryStore.citableEventsOf} refuses every stop the summary asks no step for; only the test profile has it (a Bun test run's journaled withdrawal). */
  unsealedStopWithdrawal?(
    entries: readonly Types['Entry'][],
  ): string | undefined
  /** Removes the leftovers of a writer that is gone (a temporary frame blob); called when the store reads a history that has no seal and no live writer. Never rejects. */
  discardInterruptedLeftovers?(directory: string): Promise<void>
  /** Makes the writer of a reserved history; `describeCause` words a failure without private paths. */
  createWriter(
    directory: string,
    header: Types['Header'],
    onClosed: () => void,
    describeCause: (error: unknown) => string,
  ): Types['Writer']
  /** Refuses a sealed journal whose seal contradicts what the entries establish. @throws The refusal. */
  verifySeal(input: {
    seal: Types['Seal']
    header: Types['Header']
    entries: Types['Entry'][]
    progress: Types['Progress']
    hasIncompleteLine: boolean
  }): void
  /** How this profile's learning material is parsed, built and checked against the journal. */
  readonly learningMaterial: HistoryLearningMaterialCodec<Types>
  emptySummary(header: Types['Header']): Types['Summary']
  /** Says of a header that a later Codebook wrote whose it is and what a list shows of it; nothing for any other header. A profile without it lists no such history. */
  summarizeNewer?(
    value: unknown,
  ): { workspaceKey: WorkspaceKey; summary: Types['Summary'] } | undefined
  /** Counts a verified history into a summary. */
  summarize(input: {
    history: Pick<
      HistoryIndexOf<Types>,
      'header' | 'entries' | 'status' | 'reason' | 'seal'
    >
    materialContent?: Types['MaterialContent']
    materialRevision?: number
  }): { summary: Types['Summary']; needs?: NodeLearningNeeds }
  /** Re-counts a summary against a changed learning material without reading the journal; only a profile that keeps learning material has it. */
  applyMaterial?(input: {
    summary: Types['Summary']
    needs: NodeLearningNeeds
    materialContent?: Types['MaterialContent']
    materialRevision: number
  }): Types['Summary']
}
