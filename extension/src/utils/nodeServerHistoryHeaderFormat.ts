import {
  NODE_SERVER_HISTORY_BUN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_BUN_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_NODE_START_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_NODE_START_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_SIGN_IN_HEADER_FORMAT_VERSION,
} from '../constants'
import { TYPESCRIPT_ENTRY_EXTENSION } from '../nodeLaunchSchemas'

/**
 * Names the header format a node-server run's history is written with.
 *
 * Why it exists: an older Codebook must list a replay it cannot read as saved by a newer Codebook, so a run that declares `signIn`, `loader: "bun"`, `nodeOptions` or `loader: "node"` for a TypeScript entry gets a format an older build does not know instead of a header its strict schema rejects as corrupt.
 * Called by the node-server storage descriptor's `stampHeader` and by the header schema's format rule.
 *
 * @param configuration - The parsed node-server configuration the header stores.
 * @returns 2 for a plain run; 3 for `signIn`; 4 for Bun; 5 for Bun with `signIn`; 6 for Node options or a TypeScript entry on plain Node; 7 for those with `signIn`.
 * @example nodeServerHistoryHeaderFormatOf({ entry: 'src/index.ts', loader: 'bun', signIn: undefined }) // => 4
 * @example nodeServerHistoryHeaderFormatOf({ entry: 'server.ts', loader: 'node' }) // => 6
 */
export function nodeServerHistoryHeaderFormatOf(configuration: {
  entry: string
  loader: string
  signIn?: unknown
  nodeOptions?: unknown
}): number {
  const hasSignIn = configuration.signIn !== undefined
  if (configuration.loader === 'bun')
    return hasSignIn
      ? NODE_SERVER_HISTORY_BUN_SIGN_IN_HEADER_FORMAT_VERSION
      : NODE_SERVER_HISTORY_BUN_HEADER_FORMAT_VERSION
  // An older strict schema refuses both declarations.
  if (
    configuration.nodeOptions !== undefined ||
    (configuration.loader === 'node' &&
      TYPESCRIPT_ENTRY_EXTENSION.test(configuration.entry))
  )
    return hasSignIn
      ? NODE_SERVER_HISTORY_NODE_START_SIGN_IN_HEADER_FORMAT_VERSION
      : NODE_SERVER_HISTORY_NODE_START_HEADER_FORMAT_VERSION
  return hasSignIn
    ? NODE_SERVER_HISTORY_SIGN_IN_HEADER_FORMAT_VERSION
    : NODE_SERVER_HISTORY_HEADER_FORMAT_VERSION
}

/**
 * Says whether a header format belongs to a run that declared `signIn`, so its journal may hold a `sign-in` entry.
 * Called by the node-server journal rules.
 * @param formatVersion - The header's format.
 * @returns `true` for formats 3, 5 and 7.
 * @example headerFormatHasSignIn(5) // => true
 */
export function headerFormatHasSignIn(
  formatVersion: number | undefined,
): boolean {
  return (
    formatVersion === NODE_SERVER_HISTORY_SIGN_IN_HEADER_FORMAT_VERSION ||
    formatVersion === NODE_SERVER_HISTORY_BUN_SIGN_IN_HEADER_FORMAT_VERSION ||
    formatVersion ===
      NODE_SERVER_HISTORY_NODE_START_SIGN_IN_HEADER_FORMAT_VERSION
  )
}
