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
  RustTestEndEntry,
  RustTestHistoryEntry,
  RustTestHistoryHeader,
  RustTestHistorySeal,
  RustTestTargetEntry,
} from './rustTestHistorySchemas'
import type { RustTestHistoryWriter } from './rustTestHistoryWriter'
import type { NodeScriptLearningPart } from './utils/evaluateNodeScriptLearning'
import type { NodeServerLearningCoverage } from './utils/evaluateNodeServerLearning'
import type { NodeServerJournalProgress } from './utils/nodeServerJournalRules'

/**
 * One rust-test history as the library and the history resources read it: the test, what Cargo resolved, how the run ended, the stops, and the three verdicts. A history whose journal does not verify reads `unavailable` with its header's identity and the reason.
 * Built by {@link rustTestStorageDescriptor}'s `summarize`; the lists are capped for an answer ({@link capMissingList}), the seal keeps every reason.
 * @example (await repository.rustTestHistories.summarize(studyId))?.outcome // => 'passed'
 */
export type RustTestHistorySummary = {
  studyId: StudyId
  createdAt: string
  profile: 'rust-test'
  status: HistorySummaryStatus
  reason?: string
  verification: HistoryVerification
  question: string
  /** The saved learning title, absent before the chat saved its explanation. */
  title?: string
  /** The `.rs` file that defines the test, repository-relative. */
  testFile: string
  /** The exact libtest path of the test. */
  testName: string
  /** The Cargo package the run built, from the `target` entry; absent until Cargo resolved it. */
  packageName?: string
  /** The Cargo target the run built, from the `target` entry; absent until Cargo resolved it. */
  target?: RustTestTargetEntry['target']
  /** How the run ended, absent while it records or when the journal has no `end`. */
  endKind?: RustTestEndEntry['kind']
  /** libtest's outcome, when the test exited. */
  outcome?: NonNullable<RustTestEndEntry['verdict']>['outcome']
  /** The test process's exit code, when the test exited; `null` when it was not reported. */
  exitCode?: number | null
  declaredStopCount: number
  /** The distinct declared stops with a recorded hit. */
  reachedStopCount: number
  /** Recorded stop hits. */
  stopCount: number
  /** Whether the capture is complete: no partial reason. */
  captureComplete: boolean
  captureMissing: NodeServerSealReason[]
  captureMissingCount: number
  learningCoverage: NodeServerLearningCoverage
  learningMissing: NodeScriptLearningPart[]
  learningMissingCount: number
  materialRevision: number
}

/**
 * The types the rust-test profile fixes: its header, entries, seal and summary, the script's learning material (a step cites a stop, an output or the end) and its writer.
 * Given to {@link NodeHistoryStore} through {@link rustTestStorageDescriptor}.
 * @example const store: NodeHistoryStore<RustTestHistoryTypes> = repository.rustTestHistories
 */
export type RustTestHistoryTypes = {
  Header: RustTestHistoryHeader
  Entry: RustTestHistoryEntry
  Seal: RustTestHistorySeal
  Progress: NodeServerJournalProgress
  Summary: RustTestHistorySummary
  Material: NodeScriptLearningMaterial
  MaterialContent: NodeScriptLearningMaterialContent
  Writer: RustTestHistoryWriter
}
