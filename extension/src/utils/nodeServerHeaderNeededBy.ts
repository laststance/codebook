import type {
  NodeServerHistoryEntry,
  NodeServerHistoryHeader,
} from '../nodeServerHistorySchemas'

import {
  headerFormatIsOfApi172,
  api172FormatOf,
} from './nodeServerHistoryHeaderFormat'

/**
 * Gives the header a server history needs before an entry that tells how long stops held the server, when its present one is of an older format.
 *
 * Why it exists: every run can end in a failure after its stops held it for long, and only then the replay has to say so. Such a history alone needs a newer Codebook; every other one keeps the format its declaration has. Called by the writer rules of the node-server profile ({@link NodeRunWriterRules.headerFor}) for each entry.
 * @param entry - The entry about to be written.
 * @param header - The history's present header.
 * @returns The header with its format raised; `undefined` when the present one may stay.
 * @example nodeServerHeaderNeededBy({ type: 'response', status: 500, heldMs: 14_900, … }, plainHeader)?.formatVersion // => 10
 */
export function nodeServerHeaderNeededBy(
  entry: NodeServerHistoryEntry,
  header: NodeServerHistoryHeader,
): NodeServerHistoryHeader | undefined {
  if (!('heldMs' in entry) || headerFormatIsOfApi172(header.formatVersion))
    return undefined
  return { ...header, formatVersion: api172FormatOf(header.configuration) }
}
