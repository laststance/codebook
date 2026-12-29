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
  ['EventSource', 'eventsource'],
  ['Ping', 'ping'],
  ['WebSocket', 'websocket'],
])
/** The browser's own question before a request to another origin; it is no request of the extension. */
const PREFLIGHT_TYPE = 'Preflight'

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

/** What goes over the network. */
const WEB_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:'])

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

/** The requests of one operation: the listed ones, and the times of those that are only counted. */
type OperationRequests = {
  kept: KeptRequest[]
  countedAtMs: number[]
  resourcesAtMs: number[]
}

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
  /** The operation of each request without an answer that its code could wait for, also of one that is only counted. */
  private readonly awaited = new Map<string, number>()

  constructor(
    private readonly options: {
      surface: 'popup' | 'page'
      /** The run's masks: a path that any of them would change is not kept, nor is such a host. */
      maskers: readonly TextMasker[]
      /** The texts that the run typed into secret fields so far; none of them stands in a path or a host that is kept. */
      typedSecrets?: () => readonly string[]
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
    this.awaited.delete(key)
    const listable = listableRequestOf(event)
    // Before the opening began nothing is the extension's own doing.
    if (listable === undefined || this.beganAtMs.length === 0) return
    const { type, url, method } = listable
    const sentAtMs = event.wallTime * MILLISECONDS_PER_SECOND
    const operation = this.operationAt(sentAtMs)
    const requests = this.requestsOf(operation)
    if (type === undefined) return void requests.resourcesAtMs.push(sentAtMs)
    // A beacon's answer reaches no code.
    if (type !== 'ping') this.awaited.set(key, operation)
    // The first requests of an operation are the ones listed; later ones are only counted.
    if (requests.kept.length >= PAGE_REQUEST_FACT_LIMIT)
      return void requests.countedAtMs.push(sentAtMs)
    const kept: KeptRequest = {
      sentBy,
      method,
      host: this.hostOf(url),
      ...this.pathOf(url),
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

  /** Whether a request of an operation, listed or only counted, has no answer yet that its code could wait for. @example log.hasUnanswered(0) // => true */
  hasUnanswered(operation: number): boolean {
    return [...this.awaited.values()].includes(operation)
  }

  /** Notes that a request's status line arrived. */
  answered(
    sessionId: CdpSessionId,
    event: Pick<
      Protocol.Network.ResponseReceivedEvent,
      'requestId' | 'timestamp'
    > & { response: AnswerFacts },
  ): void {
    this.awaited.delete(keyOf(sessionId, event.requestId))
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
    this.awaited.delete(keyOf(sessionId, event.requestId))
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
    const {
      kept = [],
      countedAtMs = [],
      resourcesAtMs = [],
    } = this.operations.get(operation) ?? {}
    const hadLeft = (sentAtMs: number): boolean => Math.floor(sentAtMs) <= atMs
    // Two sessions tell their events side by side; the learner reads them in the order of sending.
    const requests = kept
      .filter(({ sentAtMs }) => hadLeft(sentAtMs))
      .toSorted((left, right) => left.sentAtMs - right.sentAtMs)
      .map((request) => requestAt(request, atMs))
    const fact = {
      operation,
      requests,
      omitted: countedAtMs.filter(hadLeft).length,
      resources: resourcesAtMs.filter(hadLeft).length,
      settled,
    }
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

  /** What is kept of an operation's requests so far. */
  private requestsOf(operation: number): OperationRequests {
    const requests = this.operations.get(operation) ?? {
      kept: [],
      countedAtMs: [],
      resourcesAtMs: [],
    }
    this.operations.set(operation, requests)
    return requests
  }

  /** The masked path of a request to a server on this computer; nothing for one elsewhere. */
  private pathOf(url: URL): Pick<ExtensionRequest, 'path'> {
    if (!OWN_COMPUTER.has(url.hostname)) return {}
    return {
      path: keptRequestPathOf(url, {
        maskers: this.options.maskers,
        learnerSecrets: this.typedSecrets(),
      }),
    }
  }

  /** The host with its port, or the mask when one of the run's masks would change it, or a typed secret holds it or stands in it. */
  private hostOf({ host, hostname, origin }: URL): string {
    const isPlain =
      host.length <= EXTENSION_REQUEST_HOST_LIMIT_CHARS &&
      this.options.maskers.every(
        (mask) => mask(host) === host && mask(origin) === origin,
      ) &&
      // The browser writes a host in small letters, and a letter outside ASCII in its own spelling, whatever was typed.
      !this.typedSecrets().some((secret) => {
        const typed = secret.trim().toLowerCase()
        return (
          typed !== '' &&
          (typed.includes(hostname) ||
            host.includes(typed) ||
            (URL.canParse(typed) && new URL(typed).hostname === hostname))
        )
      })
    return isPlain ? host : REDACTION_MASK
  }

  private typedSecrets(): readonly string[] {
    return this.options.typedSecrets?.() ?? []
  }
}

/** Reads what a fact holds of a request, without a type for one that is only counted; `undefined` for one it never holds: a file of the extension, the browser's own question before another request, or one with an unreadable method. */
function listableRequestOf({
  type: resourceType,
  request,
}: LeavingRequest):
  { type?: ExtensionRequest['type']; url: URL; method: string } | undefined {
  const type = REQUEST_TYPES.get(resourceType ?? '')
  const url = webUrlOf(request.url)
  const method = request.method.toUpperCase()
  return url &&
    resourceType !== PREFLIGHT_TYPE &&
    isKeepableRequestMethod(method)
    ? { ...(type && { type }), url, method }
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
  return WEB_PROTOCOLS.has(url.protocol) ? url : undefined
}
