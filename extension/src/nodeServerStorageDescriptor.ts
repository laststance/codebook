import {
  NODE_SERVER_HISTORY_DIRECTORY,
  NODE_SERVER_HISTORY_LIMIT_BYTES,
  NODE_SERVER_HISTORY_API_1_72_SIGN_IN_HEADER_FORMAT_VERSION,
  NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
} from './constants'
import type { HistoryStorageDescriptor } from './historyStorageDescriptor'
import {
  buildNodeRunLearningCodec,
  citableRunEvidenceEvent,
  citedSequencesOf,
  summarizeRunEvidence,
  verifyRunSeal,
} from './nodeRunStorageParts'
import {
  nodeServerHistoryEntrySchema,
  nodeServerHistoryHeaderSchema,
  nodeServerHistorySealSchema,
  type NodeServerHistoryEntry,
  type NodeServerHistoryHeader,
} from './nodeServerHistorySchemas'
import type {
  NodeServerHistorySummary,
  NodeServerHistoryTypes,
} from './nodeServerHistoryTypes'
import { NodeServerHistoryWriter } from './nodeServerHistoryWriter'
import {
  nodeServerLearningMaterialContentSchema,
  nodeServerLearningMaterialSchema,
} from './nodeServerLearningSchemas'
import { assertKnownHistoryFormat } from './utils/assertKnownHistoryFormat'
import { evaluateNodeServerCapture } from './utils/evaluateNodeServerCapture'
import { evaluateNodeServerLearning } from './utils/evaluateNodeServerLearning'
import { isResponseStillOpen } from './utils/isResponseStillOpen'
import { maskSecretQueryValues } from './utils/maskSecretQueryValues'
import { nodeServerHistoryHeaderFormatOf } from './utils/nodeServerHistoryHeaderFormat'
import {
  acceptNodeServerEntry,
  newNodeServerJournalProgress,
} from './utils/nodeServerJournalRules'
import {
  attemptStateAt,
  latestAttemptOf,
  readRequestAttempts,
  type RecordedAttempt,
} from './utils/readRequestAttempts'
import { recordedRequestLine } from './utils/recordedRequestLine'
import type { CitableEvent } from './utils/recordingJournalScan'

/**
 * Reduces a server entry to what a learning step may cite: the sign-in, the request, a stop (by its source hash), an output (by its channel), the response or the request failure; the storage-only entries (`source`, `end`, the send marks) are never citable.
 * @param entry - A journal entry.
 * @returns The citable form, or `undefined` for an entry no step may cite.
 * @example citableServerEvent(outputEntry) // => { type: 'output', channel: 'stdout' }
 */
function citableServerEvent(
  entry: NodeServerHistoryEntry,
): CitableEvent | undefined {
  switch (entry.type) {
    case 'stop':
    case 'output':
      return citableRunEvidenceEvent(entry)
    case 'sign-in':
    case 'request':
    case 'response':
    case 'request-failed':
      return { type: entry.type }
    default:
      return undefined
  }
}

/**
 * Words the recorded sign-in as one line for the summary: where it signed in and with which status, or where it failed and why. Never holds a value, cookie or secret.
 * @param entry - The history's `sign-in` entry.
 * @returns `Signed in at /login (HTTP 200)` or `Sign-in failed at /login (SIGN_IN_REJECTED)`.
 * @example describeSignInLine(signedInEntry) // => 'Signed in at /login (HTTP 200)'
 */
function describeSignInLine(
  entry: Extract<NodeServerHistoryEntry, { type: 'sign-in' }>,
): string {
  if (entry.outcome === 'signed-in')
    return `Signed in at ${entry.path} (HTTP ${entry.status ?? 'unknown'})`
  return `Sign-in failed at ${entry.path} (${entry.code ?? 'unknown'})`
}

/**
 * Lists the declared requests of a history of several, each with its recorded answer in words.
 * Called by the summary of {@link nodeServerStorageDescriptor}.
 * @param header - The history's header.
 * @param entries - The journal's entries.
 * @returns The `requests` field; nothing for a history of one request.
 * @example summarizeRequests(header, entries).requests // => [{ requestLine: 'GET /', answer: '200, still open' }, { requestLine: 'GET /', answer: '503' }]
 */
function summarizeRequests(
  header: NodeServerHistoryHeader,
  entries: readonly NodeServerHistoryEntry[],
): Pick<NodeServerHistorySummary, 'requests'> {
  const { request, additionalRequests } = header.configuration
  if (additionalRequests === undefined) return {}
  const attempts = readRequestAttempts(entries)
  return {
    requests: [request, ...additionalRequests].map((declared, index) => ({
      requestLine: maskSecretQueryValues(
        recordedRequestLine(entries, index + 1, declared),
      ),
      answer: describeRecordedAnswer(
        entries,
        latestAttemptOf(attempts, index + 1),
      ),
    })),
  }
}

/** Words what became of one request: its recorded answer, its failure's code, or that it has none. @example describeRecordedAnswer(entries, attempt) // => '200, still open' */
function describeRecordedAnswer(
  entries: readonly NodeServerHistoryEntry[],
  attempt: RecordedAttempt | undefined,
): string {
  const state = attemptStateAt(attempt)
  if (state === undefined || state === 'prepared' || state === 'withdrawn')
    return 'not sent'
  const outcome = entries.find(
    ({ sequence }) => sequence === attempt?.outcomeAt,
  )
  if (outcome?.type === 'request-failed') return outcome.code
  if (outcome?.type !== 'response') return 'no response'
  return `${outcome.status}${state === 'headers' ? ', still open' : ''}`
}

/**
 * Starts a server history's summary from its header, with nothing counted yet; the store fills in what the verified journal says, and an unavailable history keeps these values.
 * @param header - The history's header.
 * @returns A summary with the header's identity, question and request line, and no evidence.
 * @example emptyNodeServerSummary(header).requestLine // => 'POST /api/x'
 */
function emptyNodeServerSummary(
  header: NodeServerHistoryHeader,
): NodeServerHistorySummary {
  return {
    studyId: header.studyId,
    createdAt: header.createdAt,
    profile: 'node-server',
    status: 'partial',
    verification: 'unavailable',
    question: header.question,
    // Masked again: a header saved before `code` was masked kept the callback code in its declared request path, and the catalog and the Saved studies row show this line.
    requestLine: `${header.declaredRequest.method} ${maskSecretQueryValues(header.declaredRequest.path)}`,
    declaredStopCount: header.declaredStops.length,
    reachedStopCount: 0,
    stopCount: 0,
    captureComplete: false,
    captureMissing: [],
    captureMissingCount: 0,
    learningCoverage: 'none',
    learningMissing: [],
    learningMissingCount: 0,
    materialRevision: 0,
  }
}

/**
 * The node-server profile's storage descriptor: `node-servers.v1/`, the server header and entries, the structured seal and the shared journal rules. Give it to a {@link NodeHistoryStore} to read, write, list and delete server histories; no live code produces one yet.
 * @example new NodeHistoryStore(nodeServerStorageDescriptor, learningDirectory, workspaceKey, capacity, savedStudyCount)
 */
export const nodeServerStorageDescriptor: HistoryStorageDescriptor<NodeServerHistoryTypes> =
  {
    profile: 'node-server',
    directoryName: NODE_SERVER_HISTORY_DIRECTORY,
    removable: true,
    journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
    sealLimitBytes: NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
    words: {
      interruptedPrefix:
        'Interrupted Node server history after its verified prefix:',
      noSeal: 'Node server history has no verified final seal.',
      subject: 'Node server history',
    },
    learningMaterial: buildNodeRunLearningCodec<NodeServerHistoryTypes>(
      nodeServerLearningMaterialSchema,
      nodeServerLearningMaterialContentSchema,
    ),
    stampHeader: (input) => ({
      ...input,
      // The format follows the configuration: 3 for signIn, 4 for Bun, 5 for both, 8 for the request fields of API 1.70 (9 with signIn), 10 for a stop with hold or carries.values (11 with signIn), else 2; an older Codebook does not list a newer one and keeps its files.
      formatVersion: nodeServerHistoryHeaderFormatOf(input.configuration),
    }),
    parseHeader: (value) => {
      assertKnownHistoryFormat(
        value,
        NODE_SERVER_HISTORY_API_1_72_SIGN_IN_HEADER_FORMAT_VERSION,
      )
      return nodeServerHistoryHeaderSchema.parse(value)
    },
    parseSeal: (value) => nodeServerHistorySealSchema.parse(value),
    parseIndex: (value) => value,
    scanRules: {
      journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
      parseEntry: (value) => nodeServerHistoryEntrySchema.parse(value),
      start: newNodeServerJournalProgress,
      accept: acceptNodeServerEntry,
      citableOf: citableServerEvent,
      // A recording keeps what a summary counts: everything but output and the storage-only source texts; a source entry stays only when its text was not stored, so the summary words it like the seal.
      keeps: (entry: NodeServerHistoryEntry) =>
        entry.type === 'source'
          ? entry.sourceUnavailable !== undefined
          : entry.type !== 'output',
    },
    createWriter: (directory, header, onClosed, describeCause) =>
      new NodeServerHistoryWriter(directory, header, onClosed, describeCause),
    verifySeal: ({ seal, entries, progress, hasIncompleteLine }) =>
      // A complete seal needs the whole story: the request closed by its terminal entry and the run's end.
      verifyRunSeal('Node server history', {
        seal,
        entries,
        hasIncompleteLine,
        storyIsWhole: progress.hasEnd && progress.hasTerminal,
      }),
    emptySummary: emptyNodeServerSummary,
    summarize: ({ history, materialContent, materialRevision }) => {
      const { header, entries, seal } = history
      const response = entries.find((entry) => entry.type === 'response')
      const failure = entries.find((entry) => entry.type === 'request-failed')
      const signIn = entries.find((entry) => entry.type === 'sign-in')
      const summary: NodeServerHistorySummary = {
        ...emptyNodeServerSummary(header),
        ...summarizeRunEvidence({
          status: history.status,
          reason: history.reason,
          entries,
          // A sealed history keeps its reasons as sealed (identical after a restart); any other is judged from its journal now.
          reasons:
            seal?.reasons ??
            evaluateNodeServerCapture(header, entries, {
              interrupted: history.status === 'interrupted',
            }),
          learning: evaluateNodeServerLearning(
            entries,
            materialContent ? citedSequencesOf(materialContent) : undefined,
          ),
          materialContent,
          materialRevision,
        }),
        ...(response ? { responseStatus: response.status } : {}),
        ...(response && isResponseStillOpen(response)
          ? { responseStillOpen: true as const }
          : {}),
        ...summarizeRequests(header, entries),
        ...(failure ? { requestFailureCode: failure.code } : {}),
        ...(signIn ? { signInLine: describeSignInLine(signIn) } : {}),
      }
      return { summary }
    },
  }
