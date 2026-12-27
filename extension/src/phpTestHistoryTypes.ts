import type {
  NodeScriptLearningMaterial,
  NodeScriptLearningMaterialContent,
} from './nodeScriptLearningSchemas'
import type {
  PhpTestEndEntry,
  PhpTestHistoryEntry,
  PhpTestHistoryHeader,
  PhpTestHistorySeal,
} from './phpTestHistorySchemas'
import type { PhpTestHistoryWriter } from './phpTestHistoryWriter'
import type { RustBinHistorySummary } from './rustBinHistoryTypes'
import type { NodeServerJournalProgress } from './utils/nodeServerJournalRules'

/** A header before the store stamps its `formatVersion`. */
export type PhpTestHistoryHeaderDraft = Omit<
  PhpTestHistoryHeader,
  'formatVersion'
>

/** An entry before the writer numbers it. */
export type PhpTestHistoryEntryInput = PhpTestHistoryEntry extends infer Entry
  ? Entry extends PhpTestHistoryEntry
    ? Omit<Entry, 'sequence'>
    : never
  : never

/** The one `end` of a run, as the sink hands it to the writer. */
export type PhpTestEndInput = Omit<PhpTestEndEntry, 'type' | 'sequence'>

/**
 * Summary of one `php-test` history as Saved studies, the history resources and Save read it: the fields every confirmed run of a program shares, and the test's own.
 * Built by {@link phpTestStorageDescriptor}'s `summarize`.
 */
export type PhpTestHistorySummary = Omit<
  RustBinHistorySummary,
  'profile' | 'packageName' | 'binName' | 'cwd' | 'argCount' | 'endKind'
> & {
  profile: 'php-test'
  /** The test's file, repository-relative. */
  testFile: string
  testName: string
  packageRoot: string
  expectedExitCode: number
  endKind?: PhpTestEndEntry['kind']
}

/** The types the php-test profile fixes for `NodeHistoryStore`, through {@link phpTestStorageDescriptor}. */
export type PhpTestHistoryTypes = {
  Header: PhpTestHistoryHeader
  Entry: PhpTestHistoryEntry
  Seal: PhpTestHistorySeal
  Progress: NodeServerJournalProgress
  Summary: PhpTestHistorySummary
  Material: NodeScriptLearningMaterial
  MaterialContent: NodeScriptLearningMaterialContent
  Writer: PhpTestHistoryWriter
}
