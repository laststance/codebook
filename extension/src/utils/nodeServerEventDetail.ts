import {
  NODE_SERVER_EVENT_BODY_LIMIT_BYTES,
  NODE_SERVER_EVENT_PATH_LIMIT_CHARS,
  NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
  NODE_SERVER_FAILURE_CAUSE_LIMIT_CHARS,
  NODE_SERVER_REQUEST_PATH_LIMIT_CHARS,
  PROCESS_OUTPUT_EVENT_LIMIT_CHARS,
} from '../constants'

import { cutTextToFit } from './cutTextToFit'
import {
  boundedText,
  integerField,
  sanitizedEventFields,
} from './eventFieldReaders'
import { redactSecretText } from './redactSecretText'

type EventFields = Record<string, unknown>

/** The HTTP methods a declared request may use. */
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

/**
 * Reads a response body for its event: masked, then cut between characters so the event stays small whatever the escaping makes of it.
 * @param value - The raw field.
 * @returns The body text fitting {@link NODE_SERVER_EVENT_BODY_LIMIT_BYTES} in UTF-8; `null` for a field that is no text.
 * @example bodyField('{"ok":true}') // => '{"ok":true}'
 */
function bodyField(value: unknown): string | null {
  return typeof value === 'string'
    ? cutTextToFit(
        redactSecretText(value),
        (candidate) =>
          Buffer.byteLength(candidate) <= NODE_SERVER_EVENT_BODY_LIMIT_BYTES,
      )
    : null
}

/** The request an event belongs to, in a run with several; nothing for a run with one. @example requestNumberField({ requestNumber: 2 }) // => { requestNumber: 2 } */
function requestNumberField(input: EventFields): EventFields {
  return input.requestNumber === undefined
    ? {}
    : { requestNumber: integerField(input.requestNumber) }
}

/**
 * Reads a list of words of the run's own declaration, which its schema bounds in number and length.
 * @param name - The field the event publishes them under.
 * @param value - The raw field.
 * @returns The field with each word bounded; nothing for a field that is no list.
 * @example declaredWords('declaredVariables', ['LIMIT']) // => { declaredVariables: ['LIMIT'] }
 */
function declaredWords(name: string, value: unknown): EventFields {
  return Array.isArray(value)
    ? {
        [name]: value.map((word) =>
          boundedText(word, NODE_SERVER_EVENT_PATH_LIMIT_CHARS),
        ),
      }
    : {}
}

/** The plain values a request took from earlier answers, each with the request and the property it came from; nothing for a request that took none. @example carriedValuesField({ carriedValues: [{ request: 1, field: 'id', value: '42' }] }) // => the same */
function carriedValuesField({ carriedValues }: EventFields): EventFields {
  if (!Array.isArray(carriedValues)) return {}
  return {
    carriedValues: carriedValues.map((carried: EventFields) => ({
      request: integerField(carried.request),
      field: boundedText(
        carried.field,
        NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
      ),
      value: boundedText(
        carried.value,
        NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
      ),
    })),
  }
}

/** What each `node-server.*` event publishes, field by field; a field a run's event carries beyond these never leaves the run (paths, argument lists, environment names). One row per type: a new event type is a new row, and every type without one reads `{ omitted: true }`. */
const NODE_SERVER_EVENT_FIELDS: Record<
  string,
  (input: EventFields) => EventFields
> = {
  'node-server.output': (input) => ({
    sequence: integerField(input.sequence),
    elapsedMs: integerField(input.elapsedMs),
    channel: input.channel === 'stderr' ? 'stderr' : 'stdout',
    text: boundedText(input.text, PROCESS_OUTPUT_EVENT_LIMIT_CHARS) ?? '',
  }),
  'node-server.request': (input) => ({
    ...requestNumberField(input),
    method: METHODS.includes(String(input.method)) ? input.method : null,
    path: boundedText(input.path, NODE_SERVER_REQUEST_PATH_LIMIT_CHARS),
    // Words of Codebook's own (`cookies`, `token`), never a value.
    ...declaredWords('carried', input.carried),
    ...carriedValuesField(input),
    bodyBytes: integerField(input.bodyBytes),
    address: boundedText(
      input.address,
      NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
    ),
  }),
  'node-server.response-open': (input) => ({
    ...requestNumberField(input),
    status: integerField(input.status),
    contentType: boundedText(
      input.contentType,
      NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
    ),
    bodyBytes: integerField(input.bodyBytes),
    elapsedMs: integerField(input.elapsedMs),
  }),
  'node-server.response': (input) => ({
    ...requestNumberField(input),
    ...(input.stillOpen === true ? { stillOpen: true } : {}),
    status: integerField(input.status),
    contentType: boundedText(
      input.contentType,
      NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
    ),
    body: bodyField(input.body),
    bodyBytes: integerField(input.bodyBytes),
    readCut: input.readCut === true,
    location: boundedText(input.location, NODE_SERVER_EVENT_PATH_LIMIT_CHARS),
    elapsedMs: integerField(input.elapsedMs),
    ...(input.heldMs === undefined
      ? {}
      : { heldMs: integerField(input.heldMs) }),
  }),
  'node-server.learner-paused': (input) => ({
    kind: input.kind === 'unattributed' ? 'unattributed' : 'learner',
    declaredStopIndex: integerField(input.declaredStopIndex),
    path: boundedText(input.path, NODE_SERVER_EVENT_PATH_LIMIT_CHARS),
    line: integerField(input.line),
    reason:
      boundedText(input.reason, NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS) ??
      'paused',
  }),
  'node-server.learner-resumed': (input) => ({
    declaredStopIndex: integerField(input.declaredStopIndex),
  }),
  'node-server.failure': (input) => ({
    ...requestNumberField(input),
    code: boundedText(input.code, NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS),
    cause: boundedText(input.cause, NODE_SERVER_FAILURE_CAUSE_LIMIT_CHARS),
  }),
  // The launch journal's paths and variable names stay in the run; the chat reads what ran and with which release (`nodeVersion` for node and tsx, `bunVersion` for Bun), plus `scriptArgCount` when non-empty.
  'node-server.started': (input) => {
    const scriptArgCount = integerField(input.scriptArgCount)
    const countField = {
      ...(scriptArgCount !== null && scriptArgCount > 0
        ? { scriptArgCount }
        : {}),
      // Names only: the run's manifest holds the declared values.
      ...declaredWords('declaredVariables', input.declaredVariables),
    }
    return input.loader === 'bun'
      ? {
          pid: integerField(input.pid),
          loader: 'bun',
          bunVersion: boundedText(
            input.bunVersion,
            NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
          ),
          ...countField,
        }
      : {
          pid: integerField(input.pid),
          // Any other value (a loader path included) reads as the tsx loader.
          loader: input.loader === 'node' ? 'node' : 'tsx',
          nodeVersion: boundedText(
            input.nodeVersion,
            NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
          ),
          ...countField,
          ...declaredWords('nodeOptions', input.nodeOptions),
        }
  },
  'node-server.ready': (input) => ({
    host: input.host === '::1' ? '::1' : '127.0.0.1',
    port: integerField(input.port),
  }),
  'node-server.stop-hit-at-start': (input) => ({
    declaredStopIndex: integerField(input.declaredStopIndex),
  }),
  'node-server.stop-hit-by-other-request': (input) => ({
    declaredStopIndex: integerField(input.declaredStopIndex),
  }),
  'node-server.pause': (input) => ({
    declaredStopIndex: integerField(input.declaredStopIndex),
    stopNumber: integerField(input.stopNumber),
    pauseGeneration: integerField(input.pauseGeneration),
  }),
  // A recorded stop that went on by itself, and one that waits for somebody all the same.
  'node-server.stop-recorded': (input) => ({
    declaredStopIndex: integerField(input.declaredStopIndex),
    stopNumber: integerField(input.stopNumber),
    heldMs: integerField(input.heldMs),
  }),
  'node-server.recorded-stop-kept': (input) => ({
    declaredStopIndex: integerField(input.declaredStopIndex),
    cause: boundedText(input.cause, NODE_SERVER_FAILURE_CAUSE_LIMIT_CHARS),
  }),
  'node-server.capture-budget-exhausted': (input) => ({
    limit: integerField(input.limit),
  }),
  'node-server.port-held-by-other': (input) => ({
    port: integerField(input.port),
    pid: integerField(input.pid),
    command: boundedText(
      input.command,
      NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
    ),
  }),
  'node-server.attached': (input) => ({ pid: integerField(input.pid) }),
  'node-server.late-pause-killed': (input) => ({
    pid: integerField(input.pid),
  }),
  'node-server.stopped': (input) => ({ pid: integerField(input.pid) }),
  'node-server.closed': (input) => ({
    pid: integerField(input.pid),
    exitCode: integerField(input.exitCode),
    signal: boundedText(input.signal, NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS),
  }),
  'node-server.output-surface-closed': () => ({}),
  'node-server.output-surface-unavailable': (input) => ({
    cause: boundedText(input.cause, NODE_SERVER_FAILURE_CAUSE_LIMIT_CHARS),
  }),
}

/**
 * Publishes only what the learning evidence of a node-server run needs from one of its events, so no host path, argument list or environment name reaches the run's events resource.
 * Called by {@link createNodeServerJournal} for each event a run records.
 * @param type - The event type, `node-server.<name>`.
 * @param detail - What the run recorded with it.
 * @param sanitize - Replaces the private roots of a text ({@link StudyService.causeRoots}); applied to every text field before it is masked and cut. Identity when left out.
 * @returns The event's whitelisted fields (text masked and bounded); `{ omitted: true }` for a type without a row in {@link NODE_SERVER_EVENT_FIELDS}.
 * @example
 * nodeServerEventDetail('node-server.request', { method: 'GET', path: '/api/healthz', bodyBytes: 0, address: '127.0.0.1:4100', cwd: '/Users/ada/repo' })
 * // => { method: 'GET', path: '/api/healthz', bodyBytes: 0, address: '127.0.0.1:4100' }
 * nodeServerEventDetail('node-server.surprise', { secret: 'x' }) // => { omitted: true }
 */
export function nodeServerEventDetail(
  type: string,
  detail: unknown,
  sanitize: (text: string) => string = (text) => text,
): EventFields {
  const fields = Object.hasOwn(NODE_SERVER_EVENT_FIELDS, type)
    ? NODE_SERVER_EVENT_FIELDS[type]
    : undefined
  if (!fields) return { omitted: true }
  // Private roots go before any cut, so a path at a cut can never survive as a fragment.
  return fields(sanitizedEventFields(detail, sanitize))
}
