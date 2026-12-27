import {
  NODE_SERVER_HISTORY_API_1_72_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_API_1_72_SIGN_IN_HEADER_FORMAT_VERSION,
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

/** What a stop may declare beside its place and its values. */
type StopFields = { afterRequest?: unknown; hold?: unknown }

/** The fields of a node-server configuration that API 1.70 and later added, which an older strict schema refuses. */
type RequestFields = {
  env?: unknown
  additionalRequests?:
    readonly { carries?: { values?: unknown } | undefined }[] | undefined
  request?: { headers?: unknown }
  source?: StopFields
  additionalStops?: readonly StopFields[]
}

/** What the format reads of a history's header. */
type FormatHeader = {
  formatVersion?: number
  configuration?: RequestFields & SignInFields
}

/** What the format reads of a declared sign-in: whether it names a token, which API 1.70 added too. */
type SignInFields = { signIn?: { token?: unknown } | undefined }

/** Whether one of a configuration's stops declares a field. */
function hasStopWith(
  { source, additionalStops = [] }: RequestFields,
  field: keyof StopFields,
): boolean {
  return [source, ...additionalStops].some(
    (stop) => stop?.[field] !== undefined,
  )
}

/**
 * Says whether a configuration declares request headers, `env`, several requests, a stop of one of them or one that says whether it holds, or a sign-in that answers a token.
 *
 * Why it exists: such a run is told apart everywhere by one question: its history names the request of each entry ({@link headerNamesRequests}), and the learner reads what goes out before each send. Called by {@link nodeServerHistoryHeaderFormatOf} and by the run.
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
    hasStopWith(configuration, 'afterRequest') ||
    hasStopWith(configuration, 'hold')
  )
}

/** Says whether a configuration declares what API 1.72 added: a stop that says whether it holds (`hold`), or a request that takes plain values of earlier answers. Called by {@link nodeServerHistoryHeaderFormatOf}. */
function declaresApi172Fields(configuration: RequestFields): boolean {
  const { additionalRequests = [] } = configuration
  return (
    hasStopWith(configuration, 'hold') ||
    additionalRequests.some(({ carries }) => carries?.values !== undefined)
  )
}

/**
 * Names the header format a node-server run's history is written with.
 *
 * Why it exists: an older Codebook must say of a replay it cannot read that a newer Codebook recorded it, so a run that declares `signIn`, `loader: "bun"`, `nodeOptions`, `loader: "node"` for a TypeScript entry, `hold: "record"` or `carries.values` gets a format an older build does not know instead of a header its strict schema rejects as corrupt.
 * Called by the node-server storage descriptor's `stampHeader` and by the header schema's format rule.
 *
 * @param configuration - The parsed node-server configuration the header stores.
 * @returns 2 for a plain run; 3 for `signIn`; 4 for Bun; 5 for Bun with `signIn`; 6 for Node options or a TypeScript entry on plain Node; 7 for those with `signIn`; 8 for request headers, `env` or several requests, whatever the loader; 9 for those with `signIn`; 10 for `hold: "record"` on a stop or a request that takes values of earlier answers, whatever else is declared; 11 for those with `signIn`.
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
  if (declaresApi172Fields(configuration)) return api172FormatOf(configuration)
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

/** The formats of runs that declared `signIn`. */
const SIGN_IN_FORMATS: ReadonlySet<number | undefined> = new Set([
  NODE_SERVER_HISTORY_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_BUN_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_NODE_START_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_REQUESTS_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_API_1_72_SIGN_IN_HEADER_FORMAT_VERSION,
])

/**
 * Names the format of a history that holds what API 1.72 records.
 * Called for a configuration that declares it, by the header schema and before an entry that needs it ({@link nodeServerHeaderNeededBy}).
 * @param configuration - The configuration the header stores.
 * @returns 10, or 11 with `signIn`.
 * @example api172FormatOf({ signIn: undefined }) // => 10
 */
export function api172FormatOf({
  signIn,
}: {
  signIn?: unknown
}):
  | typeof NODE_SERVER_HISTORY_API_1_72_HEADER_FORMAT_VERSION
  | typeof NODE_SERVER_HISTORY_API_1_72_SIGN_IN_HEADER_FORMAT_VERSION {
  return signIn === undefined
    ? NODE_SERVER_HISTORY_API_1_72_HEADER_FORMAT_VERSION
    : NODE_SERVER_HISTORY_API_1_72_SIGN_IN_HEADER_FORMAT_VERSION
}

/**
 * Says whether the journal of a header format may hold what API 1.72 records: how long stops held the server, and which plain values of earlier answers a request took.
 * Called by the node-server journal rules, the header schema and the writer, so a format an older Codebook reads never holds a field it refuses.
 * @param formatVersion - The header's format.
 * @returns `true` for formats 10 and 11.
 * @example headerFormatIsOfApi172(8) // => false
 */
export function headerFormatIsOfApi172(
  formatVersion: number | undefined,
): boolean {
  return (
    formatVersion === NODE_SERVER_HISTORY_API_1_72_HEADER_FORMAT_VERSION ||
    formatVersion === NODE_SERVER_HISTORY_API_1_72_SIGN_IN_HEADER_FORMAT_VERSION
  )
}

/**
 * Says whether a header format belongs to a run that declared `signIn`, so its journal may hold a `sign-in` entry.
 * Called by the node-server journal rules.
 * @param formatVersion - The header's format.
 * @returns `true` for formats 3, 5, 7, 9 and 11.
 * @example headerFormatHasSignIn(5) // => true
 */
export function headerFormatHasSignIn(
  formatVersion: number | undefined,
): boolean {
  return SIGN_IN_FORMATS.has(formatVersion)
}

/**
 * Says whether the journal of a header names the request of every request, answer and stop entry.
 * Called by the node-server journal rules and the history writer.
 * @param header - The history's header.
 * @returns `true` for formats 8 and 9; for 10 and 11 when the configuration is one that would name them, because the header of a plain run is raised to those in the middle of its journal.
 * @example headerNamesRequests({ formatVersion: 8 }) // => true
 */
export function headerNamesRequests({
  formatVersion,
  configuration = {},
}: FormatHeader): boolean {
  return (
    formatVersion === NODE_SERVER_HISTORY_REQUESTS_HEADER_FORMAT_VERSION ||
    formatVersion ===
      NODE_SERVER_HISTORY_REQUESTS_SIGN_IN_HEADER_FORMAT_VERSION ||
    (headerFormatIsOfApi172(formatVersion) &&
      declaresRequestFields(configuration))
  )
}
