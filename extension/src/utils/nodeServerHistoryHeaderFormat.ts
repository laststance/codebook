import {
  NODE_SERVER_HISTORY_BUN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_BUN_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_NODE_START_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_NODE_START_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_REQUESTS_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_REQUESTS_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_SIGN_IN_HEADER_FORMAT_VERSION,
} from '../constants'
import { TYPESCRIPT_ENTRY_EXTENSION } from '../nodeLaunchSchemas'

/** The fields of a node-server configuration that API 1.70 added, which an older strict schema refuses. */
type RequestFields = {
  env?: unknown
  additionalRequests?: unknown
  request?: { headers?: unknown }
  source?: { afterRequest?: unknown }
  additionalStops?: readonly { afterRequest?: unknown }[]
}

/** What the format reads of a declared sign-in: whether it names a token, which API 1.70 added too. */
type SignInFields = { signIn?: { token?: unknown } | undefined }

/**
 * Says whether a configuration declares request headers, `env`, several requests, a stop of one of them, or a sign-in that answers a token.
 *
 * Why it exists: such a run is told apart everywhere by one question: its history names the request of each entry ({@link headerFormatNamesRequests}), and the learner reads what goes out before each send. Called by {@link nodeServerHistoryHeaderFormatOf} and by the run.
 * @param configuration - The parsed node-server configuration.
 * @returns `true` when one of those fields is declared.
 * @example declaresRequestFields({ request: { headers: { origin: 'https://a.example' } } }) // => true
 */
export function declaresRequestFields(
  configuration: RequestFields & SignInFields,
): boolean {
  return (
    configuration.env !== undefined ||
    configuration.additionalRequests !== undefined ||
    configuration.request?.headers !== undefined ||
    configuration.signIn?.token !== undefined ||
    [configuration.source, ...(configuration.additionalStops ?? [])].some(
      (stop) => stop?.afterRequest !== undefined,
    )
  )
}

/**
 * Names the header format a node-server run's history is written with.
 *
 * Why it exists: an older Codebook must list a replay it cannot read as saved by a newer Codebook, so a run that declares `signIn`, `loader: "bun"`, `nodeOptions` or `loader: "node"` for a TypeScript entry gets a format an older build does not know instead of a header its strict schema rejects as corrupt.
 * Called by the node-server storage descriptor's `stampHeader` and by the header schema's format rule.
 *
 * @param configuration - The parsed node-server configuration the header stores.
 * @returns 2 for a plain run; 3 for `signIn`; 4 for Bun; 5 for Bun with `signIn`; 6 for Node options or a TypeScript entry on plain Node; 7 for those with `signIn`; 8 for request headers, `env` or several requests, whatever the loader; 9 for those with `signIn`.
 * @example nodeServerHistoryHeaderFormatOf({ entry: 'src/index.ts', loader: 'bun', signIn: undefined }) // => 4
 * @example nodeServerHistoryHeaderFormatOf({ entry: 'server.ts', loader: 'node' }) // => 6
 */
export function nodeServerHistoryHeaderFormatOf(
  configuration: {
    entry: string
    loader: string
    nodeOptions?: unknown
  } & RequestFields &
    SignInFields,
): number {
  const hasSignIn = configuration.signIn !== undefined
  if (declaresRequestFields(configuration))
    return hasSignIn
      ? NODE_SERVER_HISTORY_REQUESTS_SIGN_IN_HEADER_FORMAT_VERSION
      : NODE_SERVER_HISTORY_REQUESTS_HEADER_FORMAT_VERSION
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
 * @returns `true` for formats 3, 5, 7 and 9.
 * @example headerFormatHasSignIn(5) // => true
 */
export function headerFormatHasSignIn(
  formatVersion: number | undefined,
): boolean {
  return (
    formatVersion === NODE_SERVER_HISTORY_SIGN_IN_HEADER_FORMAT_VERSION ||
    formatVersion === NODE_SERVER_HISTORY_BUN_SIGN_IN_HEADER_FORMAT_VERSION ||
    formatVersion ===
      NODE_SERVER_HISTORY_NODE_START_SIGN_IN_HEADER_FORMAT_VERSION ||
    formatVersion === NODE_SERVER_HISTORY_REQUESTS_SIGN_IN_HEADER_FORMAT_VERSION
  )
}

/**
 * Says whether the journal of a header format names the request of every request, answer and stop entry.
 * Called by the node-server journal rules, the capture evaluator and the history sink.
 * @param formatVersion - The header's format.
 * @returns `true` for formats 8 and 9.
 * @example headerFormatNamesRequests(8) // => true
 */
export function headerFormatNamesRequests(
  formatVersion: number | undefined,
): boolean {
  return (
    formatVersion === NODE_SERVER_HISTORY_REQUESTS_HEADER_FORMAT_VERSION ||
    formatVersion === NODE_SERVER_HISTORY_REQUESTS_SIGN_IN_HEADER_FORMAT_VERSION
  )
}
