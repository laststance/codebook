import type { StudyId } from './domainTypes'
import type {
  HistorySummaryStatus,
  HistoryVerification,
} from './historyStorageDescriptor'
import type {
  NodeScriptLearningMaterial,
  NodeScriptLearningMaterialContent,
} from './nodeScriptLearningSchemas'
import type { NodeServerSealReason } from './nodeServerHistorySchemas'
import type {
  RustBinEndEntry,
  RustBinHistoryEntry,
  RustBinHistoryHeader,
  RustBinHistorySeal,
} from './rustBinHistorySchemas'
import type { RustBinHistoryWriter } from './rustBinHistoryWriter'
import type { NodeScriptLearningPart } from './utils/evaluateNodeScriptLearning'
import type { NodeServerLearningCoverage } from './utils/evaluateNodeServerLearning'
import type { NodeServerJournalProgress } from './utils/nodeServerJournalRules'

/**
 * Summary of one `rust-bin` history as Learning Library, history resources, and Save read it.
 * Built by {@link rustBinStorageDescriptor}'s `summarize`.
 */
export type RustBinHistorySummary = {
  studyId: StudyId
  createdAt: string
  profile: 'rust-bin'
  status: HistorySummaryStatus
  reason?: string
  verification: HistoryVerification
  question: string
  /** Saved learning title, absent until the chat calls `codebook_explain_node_history`. */
  title?: string
  /** Declared or resolved Cargo package name. */
  packageName?: string
  /** Declared or resolved Cargo binary name; an example's name too, once the journal holds its target. */
  binName?: string
  /** The declared example, for a run of one. */
  exampleName?: string
  /** Repository-relative working directory (`"."` or subpath). */
  cwd: string
  /** Number of positional CLI arguments passed in memory (raw values are never persisted). */
  argCount: number
  /** How the run ended, absent while recording or when the journal has no `end`. */
  endKind?: RustBinEndEntry['kind']
  /** Process exit code from DAP `exited`, when the binary exited naturally (`null` when unreported). */
  exitCode?: number | null
  declaredStopCount: number
  /** Distinct declared stops with a recorded hit. */
  reachedStopCount: number
  /** Recorded stop hits. */
  stopCount: number
  /** True when the seal or evaluator found zero capture gaps. */
  captureComplete: boolean
  captureMissing: NodeServerSealReason[]
  captureMissingCount: number
  learningCoverage: NodeServerLearningCoverage
  learningMissing: NodeScriptLearningPart[]
  learningMissingCount: number
  materialRevision: number
}

/** Type bundle supplied to `NodeHistoryStore` through {@link rustBinStorageDescriptor}. */
export type RustBinHistoryTypes = {
  Header: RustBinHistoryHeader
  Entry: RustBinHistoryEntry
  Seal: RustBinHistorySeal
  Progress: NodeServerJournalProgress
  Summary: RustBinHistorySummary
  Material: NodeScriptLearningMaterial
  MaterialContent: NodeScriptLearningMaterialContent
  Writer: RustBinHistoryWriter
}
