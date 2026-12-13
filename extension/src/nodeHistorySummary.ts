import type { ExtensionHistorySummary } from './chromeExtensionHistoryTypes'
import type { NodeScriptHistorySummary } from './nodeScriptHistoryTypes'
import type { NodeServerHistorySummary } from './nodeServerHistoryTypes'
import type { NodeTestHistorySummary } from './nodeTestHistoryTypes'
import type { RustTestHistorySummary } from './rustTestHistoryTypes'

/**
 * One saved history as Saved studies, the history resources and Save read it, whatever its profile (test, server, chrome-extension, script or rust-test), told apart by `profile`.
 * Produced by {@link NodeHistoryRepository.list}; the Study workspace words each row through the profile's UI adapter.
 */
export type NodeHistorySummary =
  | NodeTestHistorySummary
  | NodeServerHistorySummary
  | ExtensionHistorySummary
  | NodeScriptHistorySummary
  | RustTestHistorySummary
