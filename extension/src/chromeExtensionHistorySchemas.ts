import { z } from 'zod'

import {
  CHROME_EXTENSION_HISTORY_HEADER_FORMATS,
  CHROME_EXTENSION_HISTORY_NEWEST_FORMAT,
  CHROME_EXTENSION_HISTORY_SEAL_VERSION,
  CHROME_EXTENSION_PROFILE,
  EXTENSION_CLICK_LIMIT,
  EXTENSION_HISTORY_EARLY_STOP_LIMIT,
  EXTENSION_HISTORY_FORMAT_NEWER_TEXT,
  EXTENSION_HISTORY_KNOWN_CONTEXTS,
  EXTENSION_HISTORY_MAX_ENTRIES,
  EXTENSION_HISTORY_OPERATION_KINDS,
  EXTENSION_HISTORY_OPERATION_TITLE_LIMIT_CHARS,
  EXTENSION_HISTORY_REASON_CODES,
  EXTENSION_HISTORY_TEXT_LIMIT_CHARS,
  EXTENSION_HISTORY_VALUE_NOTE_LIMIT,
  EXTENSION_SERVER_CONTEXT,
  EXTENSION_STOP_LIMIT,
  EXTENSION_TAB_TITLE_LIMIT_CHARS,
  MAX_EXPLANATION_CHARS,
  REPOSITORY_PATH_LIMIT_CHARS,
} from './constants'
import type { OneBasedLine, OperationNumber, StopNumber } from './domainTypes'
import type { historySealReasonSchema } from './historySealSchemas'
import { buildStructuredHistorySealSchema } from './historySealSchemas'
import { studyIdSchema } from './legacyStudySchemas'
import { replayDebugSnapshotSchema } from './replayDebugSchemas'
import type { PageSize } from './runtimeSupport/utils/pageMetricsOf'
import { repositoryHashSchema } from './sourceSchemas'
import { extensionRequestsFactSchema } from './utils/extensionRequestsFact'
import { servedRequestFactSchema } from './utils/servedRequestFact'
import { viewportDeclarationSchema } from './viewportDeclarationSchema'

const base = {
  sequence: z.number().int().positive().max(EXTENSION_HISTORY_MAX_ENTRIES),
  /** The host's monotonic run clock when the writer accepted the entry; never a Chrome timestamp. */
  elapsedMs: z.number().finite().nonnegative(),
}
const text = z.string().min(1).max(EXTENSION_HISTORY_TEXT_LIMIT_CHARS)
const repositoryPath = z.string().min(1).max(REPOSITORY_PATH_LIMIT_CHARS)
/** An open string set: this build reads `page`, `service-worker`, `content-script` and `api-server`; {@link assertKnownExtensionContext} refuses any other on read so a later context needs no format bump. */
const context = z.string().min(1).max(64)
const pauseId = z.string().min(1).max(256)
const stopIndex: z.ZodType<StopNumber, StopNumber> = z
  .number()
  .int()
  .min(1)
  .max(EXTENSION_STOP_LIMIT)
const operationIndex: z.ZodType<OperationNumber, OperationNumber> = z
  .number()
  .int()
  .min(1)
  .max(EXTENSION_CLICK_LIMIT)

/** The fields every header format carries; `formatVersion`, `surface`, `declaredStops`, and `build` are constrained per format. */
const extensionHistoryHeaderCommon = {
  profile: z.literal(CHROME_EXTENSION_PROFILE),
  workspaceKey: repositoryHashSchema,
  studyId: studyIdSchema,
  instanceId: z.uuid(),
  runId: z.uuid(),
  createdAt: z.iso.datetime(),
  question: z.string().min(1).max(MAX_EXPLANATION_CHARS),
  extension: z.strictObject({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(256),
    version: z.string().min(1).max(64),
  }),
  repositoryRevision: z.strictObject({
    revision: z.string().min(1).max(1_024),
    dirty: z.boolean(),
  }),
  chrome: z.strictObject({ version: z.string().min(1).max(128) }),
}

/** Surface and stop contexts allowed in formats 1 and 2 (popup or extension page). */
const extensionPageSurfaceShape = {
  surface: z.strictObject({
    kind: z.enum(['popup', 'page']),
    path: repositoryPath,
  }),
  declaredStops: z
    .array(
      z.strictObject({
        index: stopIndex,
        path: repositoryPath,
        line: z.number().int().positive(),
        context: z.enum(['page', 'service-worker']),
      }),
    )
    .min(1)
    .max(EXTENSION_HISTORY_EARLY_STOP_LIMIT),
}

/** Surface and stop contexts allowed in format 3 (content-script host page). */
const contentScriptSurfaceShape = {
  surface: z.strictObject({
    kind: z.literal('content-script'),
    path: repositoryPath,
  }),
  declaredStops: z
    .array(
      z.strictObject({
        index: stopIndex,
        path: repositoryPath,
        line: z.number().int().positive(),
        context: z.enum(['content-script', 'service-worker']),
      }),
    )
    .min(1)
    .max(EXTENSION_HISTORY_EARLY_STOP_LIMIT),
}

/** Surface and stop contexts of format 4: any surface with any of the known contexts, up to today's stop limit. */
const generalSurfaceShape = {
  surface: z.strictObject({
    kind: z.enum(['popup', 'page', 'content-script']),
    path: repositoryPath,
  }),
  declaredStops: z
    .array(
      z.strictObject({
        index: stopIndex,
        path: repositoryPath,
        line: z.number().int().positive(),
        context: z.enum(['page', 'service-worker', 'content-script']),
      }),
    )
    .min(1)
    .max(EXTENSION_STOP_LIMIT),
}

/** The operation whose code a stop is in, 0 for the opening. */
const afterClick = z.number().int().min(0).max(EXTENSION_CLICK_LIMIT).optional()

/** Surface and stops of format 5: as format 4, with the operation a stop names and the page that a popup opened over. */
const operationsShape = {
  ...generalSurfaceShape,
  declaredStops: z
    .array(
      z.strictObject({
        index: stopIndex,
        path: repositoryPath,
        line: z.number().int().positive(),
        context: z.enum(['page', 'service-worker', 'content-script']),
        afterClick,
      }),
    )
    .min(1)
    .max(EXTENSION_STOP_LIMIT),
  tab: z
    .strictObject({
      /** The title of the page that Codebook made. */
      title: z.string().min(1).max(EXTENSION_TAB_TITLE_LIMIT_CHARS).optional(),
      /** The page's file below the repository. */
      path: repositoryPath.optional(),
    })
    .optional(),
}

/** Stops of format 6: as format 5, also in the extension's own server, which the header names. */
const serverShape = {
  ...operationsShape,
  declaredStops: z
    .array(
      z.strictObject({
        index: stopIndex,
        path: repositoryPath,
        line: z.number().int().positive(),
        context: z.enum(['page', 'service-worker', EXTENSION_SERVER_CONTEXT]),
        afterClick,
      }),
    )
    .min(1)
    .max(EXTENSION_STOP_LIMIT),
  apiServer: z.strictObject({
    /** The server's folder and its entry below that, as the run declared them. */
    packageRoot: repositoryPath,
    entry: repositoryPath,
    port: z.number().int().positive().max(65_535),
  }),
}

/** Surface and stops of format 7: whatever a run can declare, with a server or without one. */
const operationEntriesShape = {
  ...operationsShape,
  declaredStops: z
    .array(
      z.strictObject({
        index: stopIndex,
        path: repositoryPath,
        line: z.number().int().positive(),
        context: z.enum([
          'page',
          'service-worker',
          'content-script',
          EXTENSION_SERVER_CONTEXT,
        ]),
        afterClick,
      }),
    )
    .min(1)
    .max(EXTENSION_STOP_LIMIT),
  apiServer: serverShape.apiServer.optional(),
}

/** What format 8 adds to format 7: the size that the run declared for its page. A popup has none. */
const declaredPageSizeShape = {
  ...operationEntriesShape,
  surface: z.strictObject({
    kind: z.enum(['page', 'content-script']),
    path: repositoryPath,
  }),
  viewport: viewportDeclarationSchema,
}

/** The build a `wxt-build` run made, recorded by header format 2 (required) and format 3 (optional): the tool and the version it resolved from the project. */
const extensionHistoryBuildSchema = z.strictObject({
  tool: z.literal('wxt'),
  version: z.string().min(1).max(64),
})
/** The build a `project-build` run loaded, recorded by header format 4: the folder, and the script that wrote it when the run started one. */
const projectHistoryBuildSchema = z.strictObject({
  tool: z.literal('project'),
  folder: repositoryPath,
  script: z.string().min(1).max(REPOSITORY_PATH_LIMIT_CHARS).optional(),
})

/** Either build, for the formats that hold any run. */
const anyHistoryBuildSchema = z.discriminatedUnion('tool', [
  extensionHistoryBuildSchema,
  projectHistoryBuildSchema,
])

/**
 * The header of a chrome-extension history: the run's identity, its question, the extension (name and version from its manifest), the surface it opened, the declared stops, the repository revision and the Chrome that ran it.
 * Format 1 (unpacked popup/page) forbids `build`; format 2 (`wxt-build` popup/page) requires `build`; format 3 (`content-script` surface, unpacked or WXT) allows optional `build`; format 4 holds a `project-build` run and any run with more stops than the others hold; format 5 adds the operation a stop names and the page behind a popup, and its entries hold what the extension sent; format 6 is a run with the extension's own server, whose stops name the request they served; format 7 holds any of these runs, with its operations as entries; format 8 is format 7 with the size that the run declared for its page (`viewport`).
 * @example extensionHistoryHeaderSchema.parse({ formatVersion: 1, profile: 'chrome-extension', … })
 */
const extensionHistoryHeaderSchema = z
  .discriminatedUnion('formatVersion', [
    z.strictObject({
      formatVersion: z.literal(
        CHROME_EXTENSION_HISTORY_HEADER_FORMATS.unpacked,
      ),
      ...extensionHistoryHeaderCommon,
      ...extensionPageSurfaceShape,
    }),
    z.strictObject({
      formatVersion: z.literal(
        CHROME_EXTENSION_HISTORY_HEADER_FORMATS.wxtBuild,
      ),
      ...extensionHistoryHeaderCommon,
      ...extensionPageSurfaceShape,
      build: extensionHistoryBuildSchema,
    }),
    z.strictObject({
      formatVersion: z.literal(
        CHROME_EXTENSION_HISTORY_HEADER_FORMATS.contentScript,
      ),
      ...extensionHistoryHeaderCommon,
      ...contentScriptSurfaceShape,
      build: extensionHistoryBuildSchema.optional(),
    }),
    z.strictObject({
      formatVersion: z.literal(CHROME_EXTENSION_HISTORY_HEADER_FORMATS.general),
      ...extensionHistoryHeaderCommon,
      ...generalSurfaceShape,
      build: anyHistoryBuildSchema.optional(),
    }),
    z.strictObject({
      formatVersion: z.literal(
        CHROME_EXTENSION_HISTORY_HEADER_FORMATS.operations,
      ),
      ...extensionHistoryHeaderCommon,
      ...operationsShape,
      build: anyHistoryBuildSchema.optional(),
    }),
    z.strictObject({
      formatVersion: z.literal(CHROME_EXTENSION_HISTORY_HEADER_FORMATS.server),
      ...extensionHistoryHeaderCommon,
      ...serverShape,
      build: anyHistoryBuildSchema.optional(),
    }),
    z.strictObject({
      formatVersion: z.literal(
        CHROME_EXTENSION_HISTORY_HEADER_FORMATS.operationEntries,
      ),
      ...extensionHistoryHeaderCommon,
      ...operationEntriesShape,
      build: anyHistoryBuildSchema.optional(),
    }),
    z.strictObject({
      formatVersion: z.literal(
        CHROME_EXTENSION_HISTORY_HEADER_FORMATS.declaredPageSize,
      ),
      ...extensionHistoryHeaderCommon,
      ...declaredPageSizeShape,
      build: anyHistoryBuildSchema.optional(),
    }),
  ])
  .refine(
    (value) => value.studyId === `${value.instanceId}_${value.runId}`,
    'Chrome extension history identity differs from its run.',
  )
  .refine(
    (value) =>
      ('apiServer' in value && value.apiServer !== undefined) ||
      value.declaredStops.every(
        (stop) => stop.context !== EXTENSION_SERVER_CONTEXT,
      ),
    'Chrome extension history declares a stop in a server that it does not name.',
  )

/** Why a pause ended: the learner or chat continued it, its worker went away, the surface closed or the run ended. */
const EXTENSION_PAUSE_CLOSE_REASONS = [
  'continue',
  'worker-lost',
  'surface-lost',
  'run-ended',
  /** The extension's own server ended by itself (format 6). */
  'server-ended',
] as const

/** How an operation's own work ended. */
const EXTENSION_OPERATION_OUTCOMES = ['done', 'failed'] as const

/** One entry of a chrome-extension journal; each carries its journal `sequence` and `elapsedMs` on the run clock. */
const extensionHistoryEntrySchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('pause-open'),
    ...base,
    pauseId,
    /** The debugger's pause generation. */
    generation: z.number().int().nonnegative(),
    context,
    stopIndex,
    /** A page stop's URL is the surface URL; a worker stop's is derived from the manifest's worker path. */
    targetUrl: text,
    /** Incremented for each new worker child session; 0 for page and content-script stops. */
    workerGeneration: z.number().int().nonnegative(),
    /** Optional host-page document generation (format 3): increments on reload so replay never pairs a pre-reload frame onto a post-reload pause. */
    documentGeneration: z.number().int().positive().optional(),
  }),
  z.strictObject({
    type: z.literal('capture'),
    ...base,
    pauseId,
    path: repositoryPath,
    line: z.number().int().positive(),
    sourceHash: repositoryHashSchema,
    /** The byte length of the executed file the snapshot's top frame carries. */
    sourceBytes: z.number().int().nonnegative(),
    debuggerSnapshot: replayDebugSnapshotSchema,
    facts: z.record(z.string(), z.json()),
  }),
  z.strictObject({
    type: z.literal('pause-close'),
    ...base,
    pauseId,
    reason: z.enum(EXTENSION_PAUSE_CLOSE_REASONS),
    /** When the pause left the debugger's open set, on the run clock, for a close journaled later (a Continue pressed in the editor's toolbar is learned at the next pause-set change). At most `elapsedMs` and not before the pause opened; the replay ends the stop here. Absent: the stop ended when the entry was appended. */
    endedAtMs: z.number().finite().nonnegative().optional(),
    /** What the extension had sent in the pause's operation up to it (format 5); known a moment after the values, so it stands here and not in the capture. */
    requests: extensionRequestsFactSchema.optional(),
    /** Which request of the extension its server was answering (format 6). */
    servesRequest: servedRequestFactSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('frame'),
    ...base,
    /** `stream` is a sampled screencast frame; `pin` is the screenshot taken at a pause (it names that pause). */
    kind: z.enum(['stream', 'pin']),
    pauseId: pauseId.optional(),
    /** The SHA-256 of the PNG; the blob is `frames/<hash>.png` in the history's folder. */
    hash: repositoryHashSchema,
    byteLength: z.number().int().positive(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    /** When the frame was received, on the run clock; at most `elapsedMs`, because the entry is appended after its blob is durable. This is the frame's place on the timeline. */
    capturedAtMs: z.number().finite().nonnegative(),
    /** Optional host-page document generation (format 3): pairs stream frames only with pauses of the same document. */
    documentGeneration: z.number().int().positive().optional(),
  }),
  z.strictObject({
    /** An operation began: its first input is about to be sent (format 7). */
    type: z.literal('operation'),
    ...base,
    index: operationIndex,
    kind: z.enum(EXTENSION_HISTORY_OPERATION_KINDS),
    /** The declared title, without what nobody may read. */
    title: z.string().min(1).max(EXTENSION_HISTORY_OPERATION_TITLE_LIMIT_CHARS),
    /** The host page's document that the operation was sent to; a `content-script` surface only. */
    documentGeneration: z.number().int().positive().optional(),
  }),
  z.strictObject({
    /** An operation's own work ended (format 7); an operation without this entry was not seen to end. */
    type: z.literal('operation-end'),
    ...base,
    index: operationIndex,
    outcome: z.enum(EXTENSION_OPERATION_OUTCOMES),
    /** The title as it may be shown now, when it reads otherwise than at the beginning: a text that the operation typed is hidden there until its field was looked at. */
    title: z
      .string()
      .min(1)
      .max(EXTENSION_HISTORY_OPERATION_TITLE_LIMIT_CHARS)
      .optional(),
  }),
  z.strictObject({
    type: z.literal('result'),
    ...base,
    outcome: z.enum(['changed', 'unchanged', 'missing', 'unavailable']),
    /** The observation before the first click and after the last, masked as the run resource reports them. */
    before: z.json().optional(),
    after: z.json().optional(),
    cause: z.string().max(EXTENSION_HISTORY_TEXT_LIMIT_CHARS).optional(),
    /** What each operation sent, the opening (operation 0) included and one that sent nothing left out (format 5). */
    requests: z
      .array(extensionRequestsFactSchema)
      .max(EXTENSION_CLICK_LIMIT + 1)
      .optional(),
    /** The declared stops the run went without, and what is known of their lines (format 5). */
    stopsMissed: z
      .array(
        z.strictObject({
          stop: stopIndex,
          reason: z.enum([
            'ran-before-its-operation',
            'ran-after-its-operation',
            'operation-not-performed',
            'not-seen',
            'server-ended',
          ]),
        }),
      )
      .max(EXTENSION_STOP_LIMIT)
      .optional(),
    /** How the extension's own server ended by itself before the result was read (format 6). */
    serverEnded: z
      .strictObject({
        exitCode: z.number().int().nullable(),
        signal: z.string().min(1).max(32).nullable(),
      })
      .optional(),
    /** What the controls made of the operations where that is not what was sent, one sentence each (format 7). */
    valueNotes: z
      .array(text)
      .max(EXTENSION_HISTORY_VALUE_NOTE_LIMIT)
      .optional(),
    /** Optional host-page document generation (format 3): clears pre-reload stream frames on the result moment even if no post-reload frame or pause was recorded. */
    documentGeneration: z.number().int().positive().optional(),
  }),
])

/** The seal of a chrome-extension history: status, every reason uncut and the journal's hash. `interrupted` is never persisted: it is read when a history has no seal and no live writer. */
export const extensionHistorySealSchema = buildStructuredHistorySealSchema(
  CHROME_EXTENSION_HISTORY_SEAL_VERSION,
  EXTENSION_HISTORY_MAX_ENTRIES,
)

/** A stored header of any format, kept as one shape so `Omit<ExtensionHistoryHeader, 'formatVersion'>` preserves optional `build` and all surface/context unions while {@link extensionHistoryHeaderSchema} enforces each format's exact rules at runtime. */
export type ExtensionHistoryHeader = Omit<
  Extract<z.infer<typeof extensionHistoryHeaderSchema>, { formatVersion: 1 }>,
  'formatVersion' | 'surface' | 'declaredStops'
> & {
  formatVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
  surface: { kind: 'popup' | 'page' | 'content-script'; path: string }
  declaredStops: {
    index: number
    path: string
    line: OneBasedLine
    context: string
    afterClick?: number
  }[]
  tab?: { title?: string; path?: string }
  apiServer?: { packageRoot: string; entry: string; port: number }
  /** The declared size of the page; absent when the run declared none. */
  viewport?: PageSize
  build?:
    | z.infer<typeof extensionHistoryBuildSchema>
    | z.infer<typeof projectHistoryBuildSchema>
}
export type ExtensionHistoryEntry = z.infer<typeof extensionHistoryEntrySchema>
export type ExtensionHistorySeal = z.infer<typeof extensionHistorySealSchema>
export type ExtensionHistorySealReason = z.infer<typeof historySealReasonSchema>
/** One entry of the given `type`. */
export type ExtensionHistoryEntryOf<
  Type extends ExtensionHistoryEntry['type'],
> = Extract<ExtensionHistoryEntry, { type: Type }>
/** What an operation did, as the declaration of the run names it. */
export type ExtensionHistoryOperationKind =
  (typeof EXTENSION_HISTORY_OPERATION_KINDS)[number]
/** How an operation's own work ended. */
export type ExtensionOperationOutcome =
  (typeof EXTENSION_OPERATION_OUTCOMES)[number]
/** Why a pause closed. */
export type ExtensionPauseCloseReason =
  (typeof EXTENSION_PAUSE_CLOSE_REASONS)[number]
/** An entry before its sequence and run-clock time are assigned, as the writer's typed methods build it. */
export type ExtensionHistoryEntryInput =
  ExtensionHistoryEntry extends infer Entry
    ? Entry extends ExtensionHistoryEntry
      ? Omit<Entry, 'sequence' | 'elapsedMs'>
      : never
    : never

/**
 * Refuses a context this build does not read, with the format-newer code, so a history a later Codebook recorded lists as unavailable instead of replaying wrongly.
 * Called by {@link parseExtensionHistoryHeader} and {@link parseExtensionHistoryEntry} before the schema runs.
 * @param value - The context text of a header's declared stop or a pause-open entry.
 * @throws An error that starts with `EXTENSION_HISTORY_FORMAT_NEWER` for any context outside `page`, `service-worker`, `content-script` and `api-server`.
 * @example assertKnownExtensionContext('future-context') // throws 'EXTENSION_HISTORY_FORMAT_NEWER: Recorded by a newer Codebook; …'
 */
function assertKnownExtensionContext(value: unknown): void {
  if (
    typeof value === 'string' &&
    !EXTENSION_HISTORY_KNOWN_CONTEXTS.includes(value)
  )
    throw new Error(
      `${EXTENSION_HISTORY_REASON_CODES.formatNewer}: ${EXTENSION_HISTORY_FORMAT_NEWER_TEXT}`,
    )
}

/**
 * Refuses a header format above the newest this build reads, with the format-newer code, so a history a later Codebook recorded lists as unavailable and is never deleted.
 * Called by {@link parseExtensionHistoryHeader} before the schema runs.
 * @param value - The `formatVersion` of a stored header.
 * @throws An error that starts with `EXTENSION_HISTORY_FORMAT_NEWER` for a number above the newest format.
 * @example assertKnownHeaderFormat(9) // throws 'EXTENSION_HISTORY_FORMAT_NEWER: Recorded by a newer Codebook; …'
 */
function assertKnownHeaderFormat(value: unknown): void {
  if (
    typeof value === 'number' &&
    value > CHROME_EXTENSION_HISTORY_NEWEST_FORMAT
  )
    throw new Error(
      `${EXTENSION_HISTORY_REASON_CODES.formatNewer}: ${EXTENSION_HISTORY_FORMAT_NEWER_TEXT}`,
    )
}

/**
 * Parses a stored header; the one reader behind the descriptor, so a header with an unknown declared context is refused (and its history never opened or deleted).
 * @param value - The parsed JSON of a header file.
 * @returns The header.
 * @throws The format-newer error for a header format above the newest or an unknown context; the schema's error otherwise.
 * @example parseExtensionHistoryHeader(JSON.parse(text)).extension.name // => 'Notes'
 */
export function parseExtensionHistoryHeader(
  value: unknown,
): ExtensionHistoryHeader {
  if (typeof value === 'object' && value !== null) {
    assertKnownHeaderFormat(Reflect.get(value, 'formatVersion'))
    const stops: unknown = Reflect.get(value, 'declaredStops')
    if (Array.isArray(stops))
      for (const stop of stops)
        if (typeof stop === 'object' && stop !== null)
          assertKnownExtensionContext(Reflect.get(stop, 'context'))
  }
  return extensionHistoryHeaderSchema.parse(value)
}

/**
 * Parses one stored journal entry; the one reader behind the writer, the scan and the full read.
 * @param value - The parsed JSON of a journal line.
 * @returns The entry.
 * @throws The format-newer error for a `pause-open` of an unknown context; the schema's error otherwise.
 * @example parseExtensionHistoryEntry({ type: 'pause-close', sequence: 3, elapsedMs: 40, pauseId: 'p', reason: 'continue' }).type // => 'pause-close'
 */
export function parseExtensionHistoryEntry(
  value: unknown,
): ExtensionHistoryEntry {
  if (
    typeof value === 'object' &&
    value !== null &&
    Reflect.get(value, 'type') === 'pause-open'
  )
    assertKnownExtensionContext(Reflect.get(value, 'context'))
  return extensionHistoryEntrySchema.parse(value)
}

/** What a list shows of a history that a later Codebook saved: whose it is, and what it calls itself. */
const newerExtensionHistoryHeaderSchema = z.looseObject({
  workspaceKey: repositoryHashSchema,
  studyId: studyIdSchema,
  createdAt: z.iso.datetime(),
  question: extensionHistoryHeaderCommon.question,
  extension: z.looseObject({
    name: extensionHistoryHeaderCommon.extension.shape.name,
    version: extensionHistoryHeaderCommon.extension.shape.version,
  }),
  surface: z.looseObject({ kind: z.string().min(1).max(64) }),
  declaredStops: z.array(z.unknown()),
})

/**
 * Reads what a header of a later Codebook says of itself, and nothing that this one could misread.
 *
 * Why it exists: {@link parseExtensionHistoryHeader} refuses such a header whole, and a history that nothing reads would vanish from the list although its files are kept.
 * Called by the storage descriptor for a header that did not parse.
 * @param value - The parsed JSON of a header file.
 * @returns The few fields a list shows; `undefined` for a header of this Codebook's own formats, broken or not, and for one that lacks a field.
 * @example parseNewerExtensionHistoryHeader({ ...header, formatVersion: 9 })?.extension.name // => 'Notes'
 */
export function parseNewerExtensionHistoryHeader(
  value: unknown,
): z.infer<typeof newerExtensionHistoryHeaderSchema> | undefined {
  try {
    parseExtensionHistoryHeader(value)
    return undefined
  } catch (error) {
    const isNewer =
      error instanceof Error &&
      error.message.startsWith(EXTENSION_HISTORY_REASON_CODES.formatNewer)
    return isNewer
      ? newerExtensionHistoryHeaderSchema.safeParse(value).data
      : undefined
  }
}
