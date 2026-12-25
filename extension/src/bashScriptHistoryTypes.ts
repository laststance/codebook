import type {
  BashScriptEndEntry,
  BashScriptHistoryEntry,
  BashScriptHistoryHeader,
  BashScriptHistorySeal,
} from './bashScriptHistorySchemas'
import type { BashScriptHistoryWriter } from './bashScriptHistoryWriter'
import type {
  NodeScriptLearningMaterial,
  NodeScriptLearningMaterialContent,
} from './nodeScriptLearningSchemas'
import type { RustBinHistorySummary } from './rustBinHistoryTypes'
import type { NodeServerJournalProgress } from './utils/nodeServerJournalRules'

/**
 * Summary of one `bash-script` history as Saved studies, the history resources and Save read it: the fields every confirmed run of a program shares, and the script's own.
 * Built by {@link bashScriptStorageDescriptor}'s `summarize`.
 */
export type BashScriptHistorySummary = Omit<
  RustBinHistorySummary,
  'profile' | 'packageName' | 'binName' | 'endKind'
> & {
  profile: 'bash-script'
  /** The script, repository-relative. */
  script: string
  expectedExitCode: number
  endKind?: BashScriptEndEntry['kind']
}

/** The types the bash-script profile fixes for `NodeHistoryStore`, through {@link bashScriptStorageDescriptor}. */
export type BashScriptHistoryTypes = {
  Header: BashScriptHistoryHeader
  Entry: BashScriptHistoryEntry
  Seal: BashScriptHistorySeal
  Progress: NodeServerJournalProgress
  Summary: BashScriptHistorySummary
  Material: NodeScriptLearningMaterial
  MaterialContent: NodeScriptLearningMaterialContent
  Writer: BashScriptHistoryWriter
}
