import { createHash } from 'node:crypto'

import type { Protocol } from 'devtools-protocol'

import {
  EXTENSION_REQUEST_HOST_LIMIT_CHARS,
  EXTENSION_ANSWER_BODY_WAIT_MS,
  EXTENSION_SENT_REQUEST_LIMIT,
  MILLISECONDS_PER_SECOND,
  PAGE_REQUEST_FACT_LIMIT,
  REDACTION_MASK,
} from '../constants'
import type { CdpSessionId } from '../domainTypes'

import { answerSourceOf } from './answerSourceOf'
import { describeExtensionRequests } from './describeExtensionRequests'
import { describeServedRequest } from './describeServedRequest'
import type {
  ExtensionRequest,
  ExtensionRequestsFact,
} from './extensionRequestsFact'
import { isKeepableRequestMethod } from './isKeepableRequestMethod'
import { isListableResponseStatus } from './isListableResponseStatus'
import { keptRequestPathOf, type TextMasker } from './keptRequestPathOf'
import { operationWindowOf } from './operationWindowOf'
import type { ServedRequestAnswer } from './servedRequestAnswerOf'
import type { ServedRequestFact, UnservedReason } from './servedRequestFact'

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

/** The names under which a server of this computer is reached; read too where a page that an extension opened is named ({@link tellOpenedPages}). */
export const OWN_COMPUTER: ReadonlySet<string> = new Set([
  '127.0.0.1',
  'localhost',
  '[::1]',
])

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

/** A request to a server of this computer, by what that server knows of it as well. */
type SentRequest = {
  sentBy: ExtensionRequest['sentBy']
  operation: number
  port: string
  method: string
  /** The hash of the path and the query; the address itself is kept nowhere. */
  hash: string
  path: string
  sentAtMs: number
  /** How far Chrome's own clock stands behind the wall clock. */
  clockOffsetMs: number
  /** When its answer began to arrive, or its failure came. */
  endedAtMs?: number
  /** When the whole answer was there, or its failure came. */
  finishedAtMs?: number
}

/** A request as the server that handles it names it. */
type AnsweredRequest = Extract<
  ServedRequestAnswer,
  { kind: 'request' }
>['request']

/** What {@link ExtensionRequestLog.servedBy} is asked. */
type ServedQuestion = {
  answer: ServedRequestAnswer
  /** The port that the server listens on. */
  port: number
  /** `chrome-extension://<id>`, which the browser writes into a request of the extension. */
  extensionOrigin: string
  pausedAtMs: number
  /** Whether every part of the extension confirmed that its events have arrived. */
  settled: boolean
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
  /** The operation of each request whose answer its code could still wait for, also of one that is only counted; whether that answer is over with its first line, as that of an event stream; and when that line came. */
  private readonly awaited = new Map<
    string,
    { operation: number; isStream: boolean; answeredAtMs?: number }
  >()
  /** Every request to a server of this computer, also one that is only counted, oldest first. */
  private readonly sent = new Map<string, SentRequest>()
  /** How many requests of {@link sent} a redirect has followed, which gives each of them an id of its own. */
  private redirected = 0

  /** When the extension or its server stood at a stop, oldest first; the last span has no end while it still stands. */
  private readonly stops: { fromMs: number; toMs?: number }[] = []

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

  /**
   * Notes whether anything of the run stands at a stop from now on.
   * Why: a learner reads for a minute at a stop, and that minute is no time of the code; {@link ExtensionRequest.sentAfterMs} leaves it out.
   * @example log.noteStop(true, Date.now())
   */
  noteStop(isStopped: boolean, atMs: number): void {
    const last = this.stops.at(-1)
    const isOpen = last !== undefined && last.toMs === undefined
    if (isStopped === isOpen) return
    if (isOpen) last.toMs = atMs
    else this.stops.push({ fromMs: atMs })
  }

  /** The time between two moments without the stops in it, in whole milliseconds. */
  private runningMsBetween(fromMs: number, toMs: number): number {
    const stoppedMs = this.stops.reduce((sum, stop) => {
      const from = Math.max(fromMs, stop.fromMs)
      const to = Math.min(toMs, stop.toMs ?? toMs)
      return sum + Math.max(0, to - from)
    }, 0)
    return Math.max(0, Math.round(toMs - fromMs - stoppedMs))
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
    this.noteSent(key, {
      sentBy,
      operation,
      method,
      url,
      address: event.request.url,
      sentAtMs,
      clockOffsetMs: sentAtMs - event.timestamp * MILLISECONDS_PER_SECOND,
    })
    const requests = this.requestsOf(operation)
    if (type === undefined) return void requests.resourcesAtMs.push(sentAtMs)
    this.noteAwaited(key, operation, type)
    // The first requests of an operation are the ones listed; later ones are only counted.
    if (requests.kept.length >= PAGE_REQUEST_FACT_LIMIT)
      return void requests.countedAtMs.push(sentAtMs)
    const kept: KeptRequest = {
      sentBy,
      method,
      host: this.hostOf(url),
      ...this.pathOf(url),
      type,
      sentAfterMs: this.runningMsBetween(
        this.beganAtMs[operation] ?? sentAtMs,
        sentAtMs,
      ),
      state: 'unanswered',
      sentAtMs,
      clockOffsetMs: sentAtMs - event.timestamp * MILLISECONDS_PER_SECOND,
    }
    requests.kept.push(kept)
    this.keptByKey.set(key, kept)
  }

  /** Notes that code can wait for the answer of a request; that of a beacon reaches none. */
  private noteAwaited(
    key: string,
    operation: number,
    type: ExtensionRequest['type'],
  ): void {
    if (type === 'ping') return
    const isStream = type === 'eventsource' || type === 'websocket'
    this.awaited.set(key, { operation, isStream })
  }

  /** Notes that the answer of a request has begun; the code behind a stream goes on with that. */
  private noteFirstLine(key: string): void {
    const awaited = this.awaited.get(key)
    if (awaited?.isStream) this.awaited.delete(key)
    else if (awaited) awaited.answeredAtMs ??= Date.now()
  }

  /** Whether the code of an operation could still wait for an answer, also for {@link EXTENSION_ANSWER_BODY_WAIT_MS}, without the time at stops, for the rest of one whose first line is there: `await response.json()` goes on only behind the whole body. @example log.hasUnanswered(0) // => true */
  hasUnanswered(operation: number, nowMs = Date.now()): boolean {
    return [...this.awaited.values()].some(
      ({ operation: sentIn, answeredAtMs = nowMs }) =>
        sentIn === operation &&
        this.runningMsBetween(answeredAtMs, nowMs) <
          EXTENSION_ANSWER_BODY_WAIT_MS,
    )
  }

  /** Notes that the whole answer of a request has arrived. */
  finished(
    sessionId: CdpSessionId,
    event: { requestId: string; timestamp: number },
  ): void {
    const key = keyOf(sessionId, event.requestId)
    this.awaited.delete(key)
    const sent = this.sent.get(key)
    if (sent) sent.finishedAtMs ??= endOf(sent, event.timestamp)
  }

  /** Notes that a part of the extension is gone: none of its code waits for an answer any more. */
  gone(sessionId: CdpSessionId): void {
    for (const key of [...this.awaited.keys()])
      if (key.startsWith(keyOf(sessionId, ''))) this.awaited.delete(key)
  }

  /** Notes that a request's status line arrived; its body can still be on its way. */
  answered(
    sessionId: CdpSessionId,
    event: Pick<
      Protocol.Network.ResponseReceivedEvent,
      'requestId' | 'timestamp'
    > & { response: AnswerFacts },
  ): void {
    this.noteEnd(sessionId, event)
    this.noteFirstLine(keyOf(sessionId, event.requestId))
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
    this.noteEnd(sessionId, event)
    this.finished(sessionId, event)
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

  /**
   * Tells which request of the extension the paused code of its server works for.
   *
   * Why not by time: while a popup asks its server again and again, the one request that is open at a pause need not be the one the server is answering. The server says the method and the address, and the extension's requests say who sent that; time decides only between several alike.
   * Called by {@link ExtensionRequestRecorder.servedBy} for each hit of a stop in the server.
   * @param question - What the server said, and when it paused.
   * @returns The request, or why none is named.
   * @example log.servedBy({ answer: { kind: 'none' }, port: 4100, extensionOrigin, pausedAtMs, settled: true }) // => { state: 'cannot-tell', reason: 'outside-a-request', sentence: 'This code of the server runs for no request …' }
   */
  servedBy({
    answer,
    port,
    extensionOrigin,
    pausedAtMs,
    settled,
  }: ServedQuestion): ServedRequestFact {
    if (answer.kind === 'none') return this.unserved('outside-a-request')
    if (answer.kind === 'unknown') return this.unserved('not-observed')
    const { method, path, isAnswered } = answer.request
    const address = new URL(`http://127.0.0.1:${port}`)
    // Set as a path: resolved as an address, one that begins with two slashes would name a host.
    address.pathname = path
    const said = {
      ...(isKeepableRequestMethod(method) ? { method } : {}),
      path: this.maskedPathOf(address),
    }
    const served = this.requestBehind(answer.request, {
      port: String(port),
      extensionOrigin,
      pausedAtMs,
      settled,
    })
    if (typeof served === 'string') return this.unserved(served, said)
    const fact = {
      state: 'named' as const,
      sentBy: served.sentBy,
      operation: served.operation,
      method: served.method,
      path: served.path,
      ...(isAnswered ? { isAnswered: true as const } : {}),
    }
    return {
      ...fact,
      sentence: describeServedRequest(fact, this.options.surface),
    }
  }

  /** Finds the request of the extension behind what a server said, or why none can be named; {@link ExtensionRequestLog.servedBy} words either. */
  private requestBehind(
    request: AnsweredRequest,
    {
      port,
      extensionOrigin,
      pausedAtMs,
      settled,
    }: Omit<ServedQuestion, 'answer' | 'port'> & { port: string },
  ): SentRequest | UnservedReason {
    if (request.asksFirst) return 'browser-asks-first'
    if ((request.origin ?? extensionOrigin) !== extensionOrigin)
      return 'not-seen'
    if (!settled) return 'not-observed'
    const served = this.sentAs(request, port, pausedAtMs)
    if (typeof served === 'string') return served
    // A callback of a kept database connection runs under the request that opened it: while another request waits, the answered one is no proof.
    return request.isAnswered && this.isAnotherWaiting(served, pausedAtMs)
      ? 'answered-already'
      : served
  }

  /** What had been sent to a server up to a time; what came later has nothing to do with a pause at that time. */
  private sentUpTo(port: string, atMs: number): SentRequest[] {
    return [...this.sent.values()].filter(
      (request) =>
        request.port === port && Math.floor(request.sentAtMs) <= atMs,
    )
  }

  /** Finds the request of the extension that a server names by method and address, or why it cannot be told; of several alike it is the one that is answered as far as the server says it is. */
  private sentAs(
    { method, hash, isAnswered }: AnsweredRequest,
    port: string,
    pausedAtMs: number,
  ): SentRequest | 'not-seen' | 'several' {
    const alike = this.sentUpTo(port, pausedAtMs).filter(
      (request) => request.method === method && request.hash === hash,
    )
    const [first] = alike
    if (first === undefined) return 'not-seen'
    if (alike.length === 1) return first
    // The server counts a request as answered once it has written all of it; its first line reaches the browser earlier.
    const [fitting, ...others] = alike.filter((request) =>
      isAnswered
        ? !isUnansweredAt(request, pausedAtMs)
        : (request.finishedAtMs ?? Number.POSITIVE_INFINITY) > pausedAtMs,
    )
    return fitting === undefined || others.length > 0 ? 'several' : fitting
  }

  /** Whether the same server still owed the extension the answer to another request. */
  private isAnotherWaiting(served: SentRequest, atMs: number): boolean {
    return this.sentUpTo(served.port, atMs).some(
      (request) => request !== served && isUnansweredAt(request, atMs),
    )
  }

  /** Says why no request of the extension is named for a pause of its server. */
  private unserved(
    reason: UnservedReason,
    said: { method?: string; path?: string } = {},
  ): ServedRequestFact {
    const fact = { state: 'cannot-tell' as const, reason, ...said }
    return {
      ...fact,
      sentence: describeServedRequest(fact, this.options.surface),
    }
  }

  /** Keeps a request to a server of this computer for {@link ExtensionRequestLog.servedBy}. */
  private noteSent(
    key: string,
    {
      url,
      address,
      ...request
    }: Pick<
      SentRequest,
      'sentBy' | 'operation' | 'method' | 'sentAtMs' | 'clockOffsetMs'
    > & { url: URL; address: string },
  ): void {
    if (!OWN_COMPUTER.has(url.hostname)) return
    // A redirect goes on under the id of the request before it; the one that goes on is the newest, and the oldest is given up first.
    const earlier = this.sent.get(key)
    if (earlier) {
      this.sent.delete(key)
      this.redirected += 1
      this.sent.set(`${key}:${this.redirected}`, earlier)
    }
    this.sent.set(key, {
      ...request,
      port: url.port || '80',
      hash: createHash('sha256').update(targetOf(address)).digest('hex'),
      path: this.maskedPathOf(url),
    })
    const oldest = this.sent.keys().next().value
    if (this.sent.size > EXTENSION_SENT_REQUEST_LIMIT && oldest !== undefined)
      this.sent.delete(oldest)
  }

  /** Notes that the answer of a request, or its failure, has come. */
  private noteEnd(
    sessionId: CdpSessionId,
    event: { requestId: string; timestamp: number },
  ): void {
    const sent = this.sent.get(keyOf(sessionId, event.requestId))
    if (sent) sent.endedAtMs ??= endOf(sent, event.timestamp)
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
    return OWN_COMPUTER.has(url.hostname)
      ? { path: this.maskedPathOf(url) }
      : {}
  }

  /** The path of an address as a fact keeps it. */
  private maskedPathOf(url: URL): string {
    return keptRequestPathOf(url, {
      maskers: this.options.maskers,
      learnerSecrets: this.typedSecrets(),
    })
  }

  /** The host with its port, or the mask when one of the run's masks would change it, or a typed secret holds it or stands in it. This computer's own name is no secret, although an `.env` file of the server often holds it. */
  private hostOf({ host, hostname, origin }: URL): string {
    if (OWN_COMPUTER.has(hostname)) return host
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

/** Whether a request had no answer yet at a time. @example isUnansweredAt({ ...request, endedAtMs: 40 }, 30) // => true */
function isUnansweredAt(
  { endedAtMs = Number.POSITIVE_INFINITY }: SentRequest,
  atMs: number,
): boolean {
  return endedAtMs > atMs
}

/** What a server receives as a request's address: all behind the origin, as the browser sent it, an empty query (`/links?`) included. @example targetOf('http://localhost:4100/links?#top') // => '/links?' */
function targetOf(address: string): string {
  const target = address
    .replace(/^[a-z]+:\/\/[^/?#]*/i, '')
    .replace(/#.*$/s, '')
  return target.startsWith('/') ? target : `/${target}`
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
function endOf(
  { clockOffsetMs }: { clockOffsetMs: number },
  timestamp: number,
): number {
  return timestamp * MILLISECONDS_PER_SECOND + clockOffsetMs
}

/** Parses the address of a request that goes over the network; `undefined` for one inside the extension. */
function webUrlOf(text: string): URL | undefined {
  if (!URL.canParse(text)) return undefined
  const url = new URL(text)
  return WEB_PROTOCOLS.has(url.protocol) ? url : undefined
}
