import type { Protocol } from 'devtools-protocol'

import {
  EXTENSION_REQUEST_HOST_LIMIT_CHARS,
  MILLISECONDS_PER_SECOND,
  PAGE_REQUEST_FACT_LIMIT,
  REDACTION_MASK,
} from '../constants'
import type { CdpSessionId } from '../domainTypes'

import { answerSourceOf } from './answerSourceOf'
import { describeExtensionRequests } from './describeExtensionRequests'
import type {
  ExtensionRequest,
  ExtensionRequestsFact,
} from './extensionRequestsFact'
import { isKeepableRequestMethod } from './isKeepableRequestMethod'
import { isListableResponseStatus } from './isListableResponseStatus'
import { keptRequestPathOf, type TextMasker } from './keptRequestPathOf'
import { operationWindowOf } from './operationWindowOf'

/** The resource types that count as a request of the extension's code. */
const REQUEST_TYPES = new Map<string, ExtensionRequest['type']>([
  ['Document', 'document'],
  ['XHR', 'xhr'],
  ['Fetch', 'fetch'],
])

/** What the log reads of an answer. */
type AnswerFacts = Pick<
  Protocol.Network.Response,
  'status' | 'fromDiskCache' | 'fromPrefetchCache' | 'fromServiceWorker'
>

/** What the log reads of a request as it leaves. */
export type LeavingRequest = Pick<
  Protocol.Network.RequestWillBeSentEvent,
  'requestId' | 'type' | 'wallTime' | 'timestamp'
> & {
  request: Pick<Protocol.Network.Request, 'url' | 'method'>
  redirectResponse?: AnswerFacts
}

/** The names under which a server of this computer is reached. */
const OWN_COMPUTER = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** A request with the times that place its answer before or after a pause. */
type KeptRequest = ExtensionRequest & {
  sentAtMs: number
  /** How far Chrome's own clock stands behind the wall clock, so an answer's time can be compared with a pause. */
  clockOffsetMs: number
  /** When its answer or its failure came. */
  endedAtMs?: number
}

/** The requests of one operation. */
type OperationRequests = { accepted: number; kept: KeptRequest[] }

/** Names a request within its sender's session. */
function keyOf(sessionId: CdpSessionId, requestId: string): string {
  return `${sessionId}:${requestId}`
}

/** Copies a request as a fact lists it, as far as it had come at a time. */
function requestAt(kept: KeptRequest, atMs: number): ExtensionRequest {
  const { sentAtMs, clockOffsetMs, endedAtMs, ...request } = kept
  if (endedAtMs !== undefined && endedAtMs <= atMs) return request
  const { status, answeredBy, ...open } = request
  return { ...open, state: 'unanswered' }
}

/**
 * Keeps what the popup or the page of an extension and its service worker send, operation by operation.
 *
 * Why it exists: at a stop a learner asks whether the request has gone out, and who sent it; a source line proves neither. Created by {@link OwnedChromeExtensionRun} for a popup or an extension page, fed by {@link ExtensionRequestWatch} and by the run's operations, and asked at every pause and at the result. It keeps a method and a host, and a path only for a server on this computer, never a query, a header or a body; the first {@link PAGE_REQUEST_FACT_LIMIT} requests of an operation are kept, later ones counted.
 * @example
 * const log = new ExtensionRequestLog({ surface: 'popup', maskers: [redactSecretText] })
 * log.noteOperation(0, Date.now())
 * log.factAtPause(Date.now(), true).sentence // => 'No request of the extension was observed between the start of the opening and this pause.'
 */
export class ExtensionRequestLog {
  /** When each operation began, by its number; 0 is the opening. */
  private readonly beganAtMs: number[] = []
  private readonly operations = new Map<number, OperationRequests>()
  /** The kept request behind each request of a session, so its answer reaches it. */
  private readonly keptByKey = new Map<string, KeptRequest>()

  constructor(
    private readonly options: {
      surface: 'popup' | 'page'
      /** The run's masks: a path that any of them would change is not kept, nor is such a host. */
      maskers: readonly TextMasker[]
    },
  ) {}

  /** Notes that an operation begins, right before its first input; 0 is the opening. @example log.noteOperation(1, Date.now()) */
  noteOperation(operation: number, atMs: number): void {
    this.beganAtMs[operation] ??= atMs
  }

  /** Notes a request as it leaves. A redirect is a request of its own and answers the one before it. */
  start(
    sentBy: ExtensionRequest['sentBy'],
    sessionId: CdpSessionId,
    event: LeavingRequest,
  ): void {
    const key = keyOf(sessionId, event.requestId)
    if (event.redirectResponse)
      this.answered(sessionId, {
        ...event,
        response: event.redirectResponse,
      })
    this.keptByKey.delete(key)
    const listable = listableRequestOf(event)
    // Before the opening began nothing is the extension's own doing.
    if (listable === undefined || this.beganAtMs.length === 0) return
    const { type, url, method } = listable
    const sentAtMs = event.wallTime * MILLISECONDS_PER_SECOND
    const operation = this.operationAt(sentAtMs)
    const requests = this.operations.get(operation) ?? { accepted: 0, kept: [] }
    this.operations.set(operation, requests)
    requests.accepted += 1
    // The first requests of an operation are the ones listed; later ones are only counted.
    if (requests.kept.length >= PAGE_REQUEST_FACT_LIMIT) return
    const kept: KeptRequest = {
      sentBy,
      method,
      host: this.hostOf(url),
      ...(OWN_COMPUTER.has(url.hostname)
        ? {
            path: keptRequestPathOf(url, {
              maskers: this.options.maskers,
              learnerSecrets: [],
            }),
          }
        : {}),
      type,
      sentAfterMs: Math.max(
        0,
        Math.round(sentAtMs - (this.beganAtMs[operation] ?? sentAtMs)),
      ),
      state: 'unanswered',
      sentAtMs,
      clockOffsetMs: sentAtMs - event.timestamp * MILLISECONDS_PER_SECOND,
    }
    requests.kept.push(kept)
    this.keptByKey.set(key, kept)
  }

  /** Notes that a request's status line arrived. */
  answered(
    sessionId: CdpSessionId,
    event: Pick<
      Protocol.Network.ResponseReceivedEvent,
      'requestId' | 'timestamp'
    > & { response: AnswerFacts },
  ): void {
    const request = this.openRequestOf(sessionId, event.requestId)
    if (request === undefined) return
    const { response } = event
    request.state = 'answered'
    request.endedAtMs = endOf(request, event.timestamp)
    if (isListableResponseStatus(response.status))
      request.status = response.status
    const source = answerSourceOf(response)
    if (source !== undefined) request.answeredBy = source
  }

  /** Notes that the browser's memory answers a request, which Chrome says before the answer. */
  servedFromCache(sessionId: CdpSessionId, requestId: string): void {
    const request = this.openRequestOf(sessionId, requestId)
    if (request !== undefined) request.answeredBy = 'browser-cache'
  }

  /** Notes that a request failed or was cancelled. */
  failed(
    sessionId: CdpSessionId,
    event: Pick<Protocol.Network.LoadingFailedEvent, 'requestId' | 'timestamp'>,
  ): void {
    const request = this.openRequestOf(sessionId, event.requestId)
    if (request === undefined) return
    request.state = 'failed'
    request.endedAtMs = endOf(request, event.timestamp)
    delete request.answeredBy
  }

  /**
   * Tells what was sent up to a pause, in the pause's operation, and how far each request had come then.
   * @param pausedAtMs - When the run first heard of the pause.
   * @param settled - Whether every part of the extension confirmed that its events have arrived.
   * @example log.factAtPause(pause.pausedAtMs, true).requests[0]?.state // => 'unanswered'
   */
  factAtPause(pausedAtMs: number, settled: boolean): ExtensionRequestsFact {
    const operation = this.operationAt(pausedAtMs)
    return this.factOf(operation, pausedAtMs, settled, 'pause')
  }

  /**
   * Tells what each operation sent, the opening included; an operation that sent nothing is left out.
   * @param settled - Whether every part of the extension confirmed that its events have arrived.
   * @example log.factsOfOperations(true).map(({ operation }) => operation) // => [0, 2]
   */
  factsOfOperations(settled: boolean): ExtensionRequestsFact[] {
    return [...this.operations.keys()]
      .toSorted((left, right) => left - right)
      .map((operation) =>
        this.factOf(operation, Number.POSITIVE_INFINITY, settled, 'end'),
      )
  }

  private factOf(
    operation: number,
    atMs: number,
    settled: boolean,
    until: 'pause' | 'end',
  ): ExtensionRequestsFact {
    const { accepted = 0, kept = [] } = this.operations.get(operation) ?? {}
    // Two sessions tell their events side by side; the learner reads them in the order of sending.
    const requests = kept
      .filter(({ sentAtMs }) => Math.floor(sentAtMs) <= atMs)
      .toSorted((left, right) => left.sentAtMs - right.sentAtMs)
      .map((request) => requestAt(request, atMs))
    // When a kept one was sent after the pause, so was every later one that is only counted.
    const omitted = requests.length === kept.length ? accepted - kept.length : 0
    const fact = { operation, requests, omitted, settled }
    return {
      ...fact,
      sentence: describeExtensionRequests({
        ...fact,
        surface: this.options.surface,
        until,
      }),
    }
  }

  /** The operation that ran at a time: the last one that began at or before it. */
  private operationAt(atMs: number): number {
    const inputs = this.beganAtMs.slice(1)
    return operationWindowOf(inputs, inputs.length, atMs)
  }

  private openRequestOf(
    sessionId: CdpSessionId,
    requestId: string,
  ): KeptRequest | undefined {
    const request = this.keptByKey.get(keyOf(sessionId, requestId))
    return request?.state === 'unanswered' ? request : undefined
  }

  /** The host with its port, or the mask when one of the run's masks would change it. */
  private hostOf({ host }: URL): string {
    const isPlain =
      host.length <= EXTENSION_REQUEST_HOST_LIMIT_CHARS &&
      this.options.maskers.every((mask) => mask(host) === host)
    return isPlain ? host : REDACTION_MASK
  }
}

/** Reads what a fact lists of a request; `undefined` for one it never lists: a file of the extension, an image or a style, or one with an unreadable method. */
function listableRequestOf({
  type: resourceType,
  request,
}: LeavingRequest):
  { type: ExtensionRequest['type']; url: URL; method: string } | undefined {
  const type = REQUEST_TYPES.get(resourceType ?? '')
  const url = webUrlOf(request.url)
  const method = request.method.toUpperCase()
  return type && url && isKeepableRequestMethod(method)
    ? { type, url, method }
    : undefined
}

/** When a request's end came, on the wall clock. */
function endOf({ clockOffsetMs }: KeptRequest, timestamp: number): number {
  return timestamp * MILLISECONDS_PER_SECOND + clockOffsetMs
}

/** Parses the address of a request that goes over the network; `undefined` for one inside the extension. */
function webUrlOf(text: string): URL | undefined {
  if (!URL.canParse(text)) return undefined
  const url = new URL(text)
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined
}
