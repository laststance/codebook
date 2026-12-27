import { z } from 'zod'

import {
  MAX_EXPLANATION_CHARS,
  NODE_SERVER_HISTORY_CODE_LIMIT_CHARS,
  NODE_SERVER_HISTORY_CONTENT_TYPE_LIMIT_CHARS,
  NODE_SERVER_HISTORY_FRAME_NAME_LIMIT_CHARS,
  NODE_SERVER_HISTORY_LOCATION_LIMIT_CHARS,
  NODE_SERVER_HISTORY_MESSAGE_LIMIT_CHARS,
  NODE_SERVER_HISTORY_UNAVAILABLE_PATH_LIMIT_CHARS,
  NODE_SERVER_HISTORY_FORMAT_VERSION,
  NODE_SERVER_HISTORY_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_API_1_72_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_API_1_72_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
  NODE_SERVER_HISTORY_MAX_STOPS,
  NODE_SERVER_HISTORY_BUN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_BUN_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_NODE_START_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_NODE_START_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_REQUESTS_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_REQUESTS_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_CARRIED_VALUE_LIMIT,
  NODE_SERVER_OUTPUT_TEXT_LIMIT_CHARS,
  NODE_SERVER_PROFILE,
  NODE_SERVER_REQUEST_HEADER_VALUE_LIMIT_CHARS,
  NODE_SERVER_REQUEST_LIMIT,
  NODE_SERVER_RESPONSE_BODY_LIMIT_CHARS,
  NODE_SERVER_SHOWN_VALUE_LIMIT_CHARS,
  NODE_SERVER_TOKEN_FIELD_LIMIT_CHARS,
  BASH_SCRIPT_SOURCE_LIMIT_BYTES,
  NODE_SERVER_STOP_UNAVAILABLE_LIMIT,
  REPOSITORY_PATH_LIMIT_CHARS,
} from './constants'
import type { historySealReasonSchema } from './historySealSchemas'
import { buildStructuredHistorySealSchema } from './historySealSchemas'
import { studyIdSchema } from './legacyStudySchemas'
import { nodeServerConfigSchema } from './nodeServerConfigSchemas'
import { replayDebugSnapshotSchema } from './replayDebugSchemas'
import { sha256 } from './runtimeSupport/utils/sha256'
import { repositoryHashSchema } from './sourceSchemas'
import {
  api172FormatOf,
  nodeServerHistoryHeaderFormatOf,
} from './utils/nodeServerHistoryHeaderFormat'
import { SHOWN_RESPONSE_HEADERS } from './utils/shownResponseHeadersOf'

/** The fields every entry of a node run's journal (server or script) carries: its consecutive `sequence` and the `elapsedMs` since launch. */
export const nodeRunEntryBase = {
  sequence: z.number().int().positive().max(NODE_SERVER_HISTORY_MAX_ENTRIES),
  elapsedMs: z.number().finite().nonnegative(),
}
const base = nodeRunEntryBase
const attempt = z.number().int().positive()
/** Which declared request an entry belongs to, from 1; written only in the journals whose header format names requests ({@link headerNamesRequests}), where every request, answer and failure has it. */
const requestNumber = z
  .number()
  .int()
  .min(1)
  .max(NODE_SERVER_REQUEST_LIMIT)
  .optional()
const repositoryPath = z.string().min(1).max(REPOSITORY_PATH_LIMIT_CHARS)

/** The declared stops a node run's header lists (server or script): a repository path and a line, at least one and at most the run's capture limit. */
export const nodeRunDeclaredStopsSchema = z
  .array(
    z.strictObject({
      path: repositoryPath,
      line: z.number().int().positive(),
    }),
  )
  .min(1)
  .max(NODE_SERVER_HISTORY_MAX_STOPS)

/** The repository revision a node run's header pins. */
export const nodeRunRepositoryRevisionSchema = z.strictObject({
  revision: z.string().min(1).max(1_024),
  dirty: z.boolean(),
})

/** The hashes of the declared sources a node run's header lists. */
export const nodeRunSourceHashesSchema = z
  .array(z.strictObject({ path: repositoryPath, hash: repositoryHashSchema }))
  .max(NODE_SERVER_HISTORY_MAX_STOPS)

/**
 * The header of a node-server history: the run's identity, its question, the declaration it ran (secret-named values masked; {@link maskNodeServerConfiguration}), the declared request and stops, the repository revision and the hashes of the declared sources.
 * `configurationHash` is the SHA-256 of the original declaration: identity only, never reversible.
 * @example nodeServerHistoryHeaderSchema.parse({ formatVersion: 1, profile: 'node-server', … })
 */
export const nodeServerHistoryHeaderSchema = z
  .strictObject({
    // Header 1 is a history saved before recorded caller locations; all are read, new ones write 2, 3 when the run declared `signIn`, 4 for `loader: "bun"` and 5 for both, 6 for `nodeOptions` or a TypeScript entry on plain Node and 7 for that with `signIn`, 8 for request headers, `env` or several requests and 9 for those with `signIn`, 10 for `hold: "record"` on a stop or values of earlier answers in a request and 11 for those with `signIn`; a header of any other run is raised to 10 or 11 by the first entry that tells a long hold.
    formatVersion: z.union([
      z.literal(NODE_SERVER_HISTORY_FORMAT_VERSION),
      z.literal(NODE_SERVER_HISTORY_HEADER_FORMAT_VERSION),
      z.literal(NODE_SERVER_HISTORY_SIGN_IN_HEADER_FORMAT_VERSION),
      z.literal(NODE_SERVER_HISTORY_BUN_HEADER_FORMAT_VERSION),
      z.literal(NODE_SERVER_HISTORY_BUN_SIGN_IN_HEADER_FORMAT_VERSION),
      z.literal(NODE_SERVER_HISTORY_NODE_START_HEADER_FORMAT_VERSION),
      z.literal(NODE_SERVER_HISTORY_NODE_START_SIGN_IN_HEADER_FORMAT_VERSION),
      z.literal(NODE_SERVER_HISTORY_REQUESTS_HEADER_FORMAT_VERSION),
      z.literal(NODE_SERVER_HISTORY_REQUESTS_SIGN_IN_HEADER_FORMAT_VERSION),
      z.literal(NODE_SERVER_HISTORY_API_1_72_HEADER_FORMAT_VERSION),
      z.literal(NODE_SERVER_HISTORY_API_1_72_SIGN_IN_HEADER_FORMAT_VERSION),
    ]),
    profile: z.literal(NODE_SERVER_PROFILE),
    workspaceKey: repositoryHashSchema,
    studyId: studyIdSchema,
    instanceId: z.uuid(),
    runId: z.uuid(),
    createdAt: z.iso.datetime(),
    question: z.string().min(1).max(MAX_EXPLANATION_CHARS),
    configurationHash: repositoryHashSchema,
    configuration: nodeServerConfigSchema,
    declaredRequest: z.strictObject({
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
      path: z.string().min(1).max(2_048),
    }),
    declaredStops: nodeRunDeclaredStopsSchema,
    repositoryRevision: nodeRunRepositoryRevisionSchema,
    sourceHashes: nodeRunSourceHashesSchema,
  })
  .refine(
    (value) => value.studyId === `${value.instanceId}_${value.runId}`,
    'Node server history identity differs from its run.',
  )
  .refine(
    (value) =>
      // The format follows the configuration; a plain run may also keep the first format.
      value.formatVersion ===
        nodeServerHistoryHeaderFormatOf(value.configuration) ||
      value.formatVersion === api172FormatOf(value.configuration) ||
      (value.formatVersion === NODE_SERVER_HISTORY_FORMAT_VERSION &&
        nodeServerHistoryHeaderFormatOf(value.configuration) ===
          NODE_SERVER_HISTORY_HEADER_FORMAT_VERSION),
    'Node server history format 3 belongs to a configuration with signIn, 4 to one with loader bun and 5 to both, 6 to one with nodeOptions or a TypeScript entry on plain Node and 7 to that with signIn, 8 to one with request headers, env or several requests and 9 to that with signIn, and only to them; 10 belongs to any without signIn and 11 to any with it.',
  )

const stopSource = z.strictObject({
  path: repositoryPath,
  hash: repositoryHashSchema,
  line: z.number().int().positive(),
  column: z.number().int().positive(),
})

/** An output entry of a node run's journal (server or script): one redacted chunk of stdout or stderr. */
export const nodeRunOutputEntrySchema = z.strictObject({
  type: z.literal('output'),
  ...base,
  channel: z.enum(['stdout', 'stderr']),
  text: z.string().min(1).max(NODE_SERVER_OUTPUT_TEXT_LIMIT_CHARS),
})

/** A source entry of a node run's journal: the text of an executed file once per hash, or its hash with the reason the text is unavailable. */
export const nodeRunSourceEntrySchema = z
  .strictObject({
    type: z.literal('source'),
    ...base,
    path: repositoryPath,
    hash: repositoryHashSchema,
    // The bound of a Bash or PHP file; {@link appendStopEvidence} holds each text to the bound of its own language.
    text: z.string().max(BASH_SCRIPT_SOURCE_LIMIT_BYTES).optional(),
    sourceUnavailable: z.enum(['too large', 'not captured']).optional(),
  })
  .refine(
    (entry) =>
      entry.text === undefined
        ? entry.sourceUnavailable !== undefined
        : entry.sourceUnavailable === undefined &&
          sha256(entry.text) === entry.hash,
    'A source entry holds hash-verified text, or its hash with the reason its text is unavailable.',
  )

/** A stop entry of a node run's journal: one captured hit of a declared stop with its redacted debugger snapshot. */
export const nodeRunStopEntrySchema = z.strictObject({
  type: z.literal('stop'),
  ...base,
  declaredStopIndex: z
    .number()
    .int()
    .nonnegative()
    .max(NODE_SERVER_HISTORY_MAX_STOPS - 1),
  hit: z.number().int().positive(),
  generation: z.number().int().nonnegative(),
  source: stopSource,
  frame: z.strictObject({
    name: z.string().max(NODE_SERVER_HISTORY_FRAME_NAME_LIMIT_CHARS),
  }),
  facts: z.record(z.string(), z.json()),
  // One entry per inspection the declaration allows; every one becomes an uncut seal reason.
  unavailable: z
    .array(
      z.strictObject({
        path: z.string().max(NODE_SERVER_HISTORY_UNAVAILABLE_PATH_LIMIT_CHARS),
        reason: z.string().max(1_024),
      }),
    )
    .max(NODE_SERVER_STOP_UNAVAILABLE_LIMIT),
  debuggerSnapshot: replayDebugSnapshotSchema,
})

/** A stop entry of a server's journal: a node run's, and in a journal that names requests which one the hit belongs to, or which ones were out when nobody can tell. */
const nodeServerStopEntrySchema = nodeRunStopEntrySchema.extend({
  attribution: z.enum(['request', 'timing']).optional(),
  requestNumber,
  openRequests: z
    .array(z.number().int().min(1).max(NODE_SERVER_REQUEST_LIMIT))
    .min(2)
    .max(NODE_SERVER_REQUEST_LIMIT)
    .optional(),
})

/** How long stops held the server while a request was out, on its answer or failure; only in a journal that tells holds ({@link headerFormatIsOfApi172}). */
const heldMs = z.number().finite().positive().optional()

/**
 * The entry that says how long a stop held the server, and what ended it. It follows its stop, which is written before anything continues, and names it by its generation.
 * - `went-on`: a stop with `hold: "record"` that Codebook let go on by itself
 * - `continued`: the chat or the learner continued or stepped
 * - `run-ended`: the run ended while the server stood there; a run that ended while a Continue was on its way writes no entry, because nobody knows
 */
const nodeServerStopHeldEntrySchema = z.strictObject({
  type: z.literal('stop-held'),
  ...base,
  generation: z.number().int().nonnegative(),
  heldMs: z.number().finite().nonnegative(),
  until: z.enum(['went-on', 'continued', 'run-ended']),
})

/** The entry that says the output budget was spent: later output was not recorded. */
export const nodeRunOutputTruncatedEntrySchema = z.strictObject({
  type: z.literal('output-truncated'),
  ...base,
  limit: z.enum(['entries', 'bytes', 'queue']),
})

/**
 * The entry that records the sign-in exchange of a run that declared `signIn`: the path, the HTTP status (or null when none arrived), whether it signed in, the failure code and the duration. It carries no body, no header and no value, so no cookie or secret can reach the file.
 * @example nodeServerSignInEntrySchema.parse({ type: 'sign-in', sequence: 1, elapsedMs: 5, path: '/api/auth/sign-in/email', status: 200, outcome: 'signed-in', durationMs: 4 })
 */
const nodeServerSignInEntrySchema = z
  .strictObject({
    type: z.literal('sign-in'),
    ...base,
    path: z.string().min(1).max(NODE_SERVER_HISTORY_LOCATION_LIMIT_CHARS),
    status: z.number().int().min(100).max(599).nullable(),
    outcome: z.enum(['signed-in', 'failed']),
    code: z
      .string()
      .min(1)
      .max(NODE_SERVER_HISTORY_CODE_LIMIT_CHARS)
      .optional(),
    durationMs: z.number().finite().nonnegative(),
  })
  .refine(
    (entry) => (entry.outcome === 'failed') === (entry.code !== undefined),
    'A sign-in entry names a code when it failed, and only then.',
  )

/** What a response says before its body: its status, its type and, in a journal that names requests, the headers that answer a question by themselves. */
const responseHead = {
  headers: z
    .partialRecord(
      z.enum(SHOWN_RESPONSE_HEADERS),
      z.string().max(NODE_SERVER_REQUEST_HEADER_VALUE_LIMIT_CHARS),
    )
    .optional(),
  status: z.number().int().min(100).max(599),
  contentType: z
    .string()
    .max(NODE_SERVER_HISTORY_CONTENT_TYPE_LIMIT_CHARS)
    .nullable(),
}

/** One entry of a node-server journal; each carries its journal `sequence` and `elapsedMs` since launch. */
export const nodeServerHistoryEntrySchema = z.discriminatedUnion('type', [
  nodeRunOutputEntrySchema,
  z.strictObject({
    type: z.literal('request'),
    ...base,
    attempt,
    requestNumber,
    // What the request took from earlier answers, never with a value; only in a journal that names requests.
    carried: z
      .array(z.enum(['cookies', 'token']))
      .min(1)
      .max(2)
      .optional(),
    // The plain values it took, each with the request and the property it came from; only from format 10 on.
    carriedValues: z
      .array(
        z.strictObject({
          request: z.number().int().min(1).max(NODE_SERVER_REQUEST_LIMIT),
          field: z.string().min(1).max(NODE_SERVER_TOKEN_FIELD_LIMIT_CHARS),
          value: z.string().max(NODE_SERVER_SHOWN_VALUE_LIMIT_CHARS),
        }),
      )
      .min(1)
      .max(NODE_SERVER_CARRIED_VALUE_LIMIT)
      .optional(),
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    path: z.string().min(1).max(NODE_SERVER_HISTORY_LOCATION_LIMIT_CHARS),
    bodyBytes: z.number().int().nonnegative(),
  }),
  nodeServerSignInEntrySchema,
  z.strictObject({
    type: z.literal('request-withdrawn'),
    ...base,
    attempt,
    code: z.string().min(1).max(NODE_SERVER_HISTORY_CODE_LIMIT_CHARS),
  }),
  z.strictObject({ type: z.literal('request-sent'), ...base, attempt }),
  nodeRunSourceEntrySchema,
  nodeServerStopEntrySchema,
  nodeServerStopHeldEntrySchema,
  // The moment the status and headers arrived, before the body is over; only in a journal that names requests.
  z.strictObject({
    type: z.literal('response-started'),
    ...base,
    requestNumber: z.number().int().min(1).max(NODE_SERVER_REQUEST_LIMIT),
    ...responseHead,
  }),
  z.strictObject({
    type: z.literal('response'),
    ...base,
    requestNumber,
    ...responseHead,
    // The run ended before the server ended the response; only in a journal that names requests.
    stillOpen: z.literal(true).optional(),
    body: z.string().max(NODE_SERVER_RESPONSE_BODY_LIMIT_CHARS),
    bodyBytes: z.number().int().nonnegative(),
    readCut: z.boolean(),
    location: z
      .string()
      .max(NODE_SERVER_HISTORY_LOCATION_LIMIT_CHARS)
      .nullable(),
    requestDurationMs: z.number().finite().nonnegative(),
    heldMs,
  }),
  z.strictObject({
    type: z.literal('request-failed'),
    ...base,
    requestNumber,
    heldMs,
    code: z.string().min(1).max(NODE_SERVER_HISTORY_CODE_LIMIT_CHARS),
    message: z.string().max(NODE_SERVER_HISTORY_MESSAGE_LIMIT_CHARS),
  }),
  nodeRunOutputTruncatedEntrySchema,
  z.strictObject({
    type: z.literal('end'),
    ...base,
    reason: z.enum(['stopped', 'closed', 'failed']),
    code: z.string().max(128).optional(),
    exitCode: z.number().int().nullable().optional(),
    signal: z.string().max(32).nullable().optional(),
  }),
])

/** The seal of a node-server history: its status, every reason uncut, the capture outcome and the journal's hash. */
export const nodeServerHistorySealSchema = buildStructuredHistorySealSchema(
  NODE_SERVER_HISTORY_FORMAT_VERSION,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
)

export type NodeServerHistoryHeader = z.infer<
  typeof nodeServerHistoryHeaderSchema
>
export type NodeServerHistoryEntry = z.infer<
  typeof nodeServerHistoryEntrySchema
>
export type NodeServerHistorySeal = z.infer<typeof nodeServerHistorySealSchema>
export type NodeServerSealReason = z.infer<typeof historySealReasonSchema>
/** One `stop` entry of a node-server journal. */
export type NodeServerStopEntry = Extract<
  NodeServerHistoryEntry,
  { type: 'stop' }
>
/** How long a stop held the server, and what ended it, as a `stop-held` entry keeps it. */
export type NodeServerStopHold = Pick<
  z.infer<typeof nodeServerStopHeldEntrySchema>,
  'generation' | 'heldMs' | 'until'
>
/** One `source` entry of a node-server journal. */
export type NodeServerSourceEntry = Extract<
  NodeServerHistoryEntry,
  { type: 'source' }
>
/** The entries every node run's journal (server or script) holds apart from its own: output, executed sources, stops and the output cut, before their sequence is assigned. */
export type NodeRunEvidenceEntryInput =
  | Omit<z.infer<typeof nodeRunOutputEntrySchema>, 'sequence'>
  | Omit<z.infer<typeof nodeRunSourceEntrySchema>, 'sequence'>
  | (Omit<z.infer<typeof nodeServerStopEntrySchema>, 'sequence'> & {
      /** The data set of a test the stop was reached in; only the `stop` entry of a php-test journal takes it. */
      dataSet?: string
    })
  | Omit<z.infer<typeof nodeRunOutputTruncatedEntrySchema>, 'sequence'>
/** A journal entry before its sequence is assigned, as the writer accepts it. */
export type NodeServerHistoryEntryInput =
  NodeServerHistoryEntry extends infer Entry
    ? Entry extends NodeServerHistoryEntry
      ? Omit<Entry, 'sequence'>
      : never
    : never
