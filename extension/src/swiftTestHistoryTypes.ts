import type {
  NodeScriptLearningMaterial,
  NodeScriptLearningMaterialContent,
} from './nodeScriptLearningSchemas'
import type { RustBinHistorySummary } from './rustBinHistoryTypes'
import type {
  SwiftTestEndEntry,
  SwiftTestHistoryEntry,
  SwiftTestHistoryHeader,
  SwiftTestHistorySeal,
} from './swiftTestHistorySchemas'
import type { SwiftTestHistoryWriter } from './swiftTestHistoryWriter'
import type { NodeServerJournalProgress } from './utils/nodeServerJournalRules'

/**
 * Summary of one `swift-test` history as Saved studies, the history resources and Save read it: the fields every `codebook-lldb` history shares, and the test's own.
 * Built by {@link swiftTestStorageDescriptor}'s `summarize`.
 */
export type SwiftTestHistorySummary = Omit<
  RustBinHistorySummary,
  'profile' | 'packageName' | 'binName' | 'cwd' | 'argCount' | 'endKind'
> & {
  profile: 'swift-test'
  /** The project's command, repository-relative. */
  command: string
  testFile: string
  testName: string
  endKind?: SwiftTestEndEntry['kind']
  /** Whether the program reached the declared test, when it exited by itself. */
  testReached?: boolean
}

/** The types the swift-test profile fixes for `NodeHistoryStore`, through {@link swiftTestStorageDescriptor}. */
export type SwiftTestHistoryTypes = {
  Header: SwiftTestHistoryHeader
  Entry: SwiftTestHistoryEntry
  Seal: SwiftTestHistorySeal
  Progress: NodeServerJournalProgress
  Summary: SwiftTestHistorySummary
  Material: NodeScriptLearningMaterial
  MaterialContent: NodeScriptLearningMaterialContent
  Writer: SwiftTestHistoryWriter
}
