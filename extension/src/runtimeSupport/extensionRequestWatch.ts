import type { Protocol } from 'devtools-protocol'

import type { FlatCdpConnection } from '../chromeExtensionContracts'
import { PAGE_REQUEST_FLUSH_TIMEOUT_MS } from '../constants'
import type { CdpSessionId } from '../domainTypes'
import type { ExtensionRequestLog } from '../utils/extensionRequestLog'
import type { ExtensionRequest } from '../utils/extensionRequestsFact'

/**
 * Hears the requests of an extension's popup or page with its own workers, of its service workers and of its offscreen document, and tells the run's {@link ExtensionRequestLog}.
 *
 * Why it exists: a request and a pause arrive on different connections, and a service worker is a target of its own that comes and goes. The watch attaches to each part of the extension as it starts; a service worker waits then for js-debug ({@link WorkerStartRules}), so it sends nothing before the watch listens.
 * Started by {@link OwnedChromeExtensionRun} before the surface goes to its own page, and ended in the run's cleanup.
 * @example
 * const watch = new ExtensionRequestWatch({ cdp, extensionId, surfaceSessionId, log })
 * await watch.start()
 * const isSettled = await watch.settle()
 * await watch.release()
 */
export class ExtensionRequestWatch {
  private readonly senders = new Map<CdpSessionId, ExtensionRequest['sentBy']>()
  /** The browser's own session in which documents without a window are held until they are heard. */
  private documentsSession: CdpSessionId | undefined
  /** The documents whose own workers cannot be heard, so a request of theirs can be missing. */
  private readonly unheard = new Set<CdpSessionId>()
  /** Documents without a window that have not said yet whose they are. */
  private readonly unnamed = new Set<CdpSessionId>()
  private readonly listeners: (() => void)[] = []
  /** The address of each WebSocket that is being opened, by its session and its request. */
  private readonly socketUrls = new Map<string, string>()

  constructor(
    private readonly options: {
      cdp: Pick<FlatCdpConnection, 'request' | 'on'>
      extensionId: string
      surfaceSessionId: CdpSessionId
      log: ExtensionRequestLog
    },
  ) {}

  /** Listens to the surface, and to every other part of the extension that starts from now on. */
  async start(): Promise<void> {
    const { cdp, surfaceSessionId, log } = this.options
    this.listeners.push(
      cdp.on('Network.requestWillBeSent', ({ documentURL }, sessionId) => {
        // The first request of a document is for itself.
        if (sessionId === undefined || !this.unnamed.delete(sessionId)) return
        if (this.isOwnAddress(documentURL))
          void this.hearFrom(sessionId, 'offscreen-document')
      }),
    )
    this.hear('Network.requestWillBeSent', (event, sessionId, sentBy) =>
      log.start(sentBy, sessionId, event),
    )
    this.hear('Network.responseReceived', (event, sessionId) =>
      log.answered(sessionId, event),
    )
    this.hear('Network.requestServedFromCache', (event, sessionId) =>
      log.servedFromCache(sessionId, event.requestId),
    )
    this.hear('Network.loadingFinished', (event, sessionId) =>
      log.finished(sessionId, event),
    )
    this.hear('Network.loadingFailed', (event, sessionId) =>
      log.failed(sessionId, event),
    )
    this.hearSockets()
    this.listeners.push(
      cdp.on('Target.attachedToTarget', (params, parentSessionId) => {
        const { sessionId, targetInfo } = params
        if (typeof sessionId !== 'string') return
        const sentBy = this.senderOf(targetInfo, parentSessionId)
        if (sentBy === 'unnamed') this.unnamed.add(sessionId)
        else if (sentBy) void this.hearFrom(sessionId, sentBy)
        const isHeard = sentBy ? this.listenTo(sessionId) : undefined
        // Whatever came of it, nothing stays held.
        if (params.waitingForDebugger === true)
          void Promise.resolve(isHeard).then(() => this.letGo(sessionId))
      }),
      cdp.on('Target.detachedFromTarget', ({ sessionId }) => {
        if (typeof sessionId !== 'string') return
        log.gone(sessionId)
        this.senders.delete(sessionId)
        this.unheard.delete(sessionId)
        this.unnamed.delete(sessionId)
      }),
    )
    await this.hearFrom(surfaceSessionId, 'surface')
    await this.listenTo(surfaceSessionId)
    await this.attachToWorkers(true)
    await this.attachToDocuments()
  }

  /**
   * Waits until every part of the extension has told what it sent so far.
   * @returns `false` when one did not answer in time or went away meanwhile, or when a part cannot be heard, so a request can be missing.
   */
  async settle(): Promise<boolean> {
    const asked = new Set<CdpSessionId>()
    const endAt = performance.now() + PAGE_REQUEST_FLUSH_TIMEOUT_MS
    let hasAnswered = true
    // A part that comes while the others answer is asked as well, but an extension that starts one worker after another does not hold the run.
    for (;;) {
      const next = [...this.senders.keys()].filter((id) => !asked.has(id))
      if (next.length === 0) return hasAnswered && this.unheard.size === 0
      if (asked.size > 0 && performance.now() >= endAt) return false
      for (const id of next) asked.add(id)
      const answers = await Promise.all(next.map((id) => this.listenTo(id)))
      hasAnswered &&= answers.every(Boolean)
    }
  }

  /** Stops listening. A second call changes nothing. */
  async release(): Promise<void> {
    if (this.listeners.length === 0) return
    for (const stopListening of this.listeners.splice(0)) stopListening()
    this.senders.clear()
    await this.attachToWorkers(false).catch(() => undefined)
    if (this.documentsSession)
      await this.options.cdp
        .request(
          'Target.detachFromTarget',
          { sessionId: this.documentsSession },
          undefined,
          PAGE_REQUEST_FLUSH_TIMEOUT_MS,
        )
        .catch(() => undefined)
  }

  /** Switches a session's network events on. Chrome answers after the events it had already sent, so a second call tells that those have arrived. */
  private listenTo(sessionId: CdpSessionId): Promise<boolean> {
    return this.options.cdp
      .request('Network.enable', {}, sessionId, PAGE_REQUEST_FLUSH_TIMEOUT_MS)
      .then(
        () => true,
        () => false,
      )
  }

  /** Takes a session as a part of the extension, with the workers that a document starts for itself (`new Worker(…)`): their requests are the document's. */
  private async hearFrom(
    sessionId: CdpSessionId,
    sentBy: ExtensionRequest['sentBy'],
  ): Promise<void> {
    this.senders.set(sessionId, sentBy)
    if (sentBy === 'service-worker') return
    await this.options.cdp
      .request(
        'Target.setAutoAttach',
        {
          autoAttach: true,
          waitForDebuggerOnStart: true,
          flatten: true,
          filter: [{ type: 'worker' }],
        },
        sessionId,
        PAGE_REQUEST_FLUSH_TIMEOUT_MS,
      )
      .catch(() => {
        // A document that is gone already has no workers.
        if (this.senders.has(sessionId)) this.unheard.add(sessionId)
      })
  }

  /** Lets a target run that was held until it was heard. */
  private async letGo(sessionId: CdpSessionId): Promise<void> {
    await this.options.cdp
      .request('Runtime.runIfWaitingForDebugger', {}, sessionId)
      .catch(() => undefined)
  }

  /**
   * Attaches to each document without a window, an offscreen document among them, and holds it until it is heard.
   *
   * Why it exists: Chrome tells such a document before it has an address, and its first statement can send. It has a session of its own, since the workers next to it must not be held by this client.
   */
  private async attachToDocuments(): Promise<void> {
    const { cdp } = this.options
    const { sessionId } = await cdp.request('Target.attachToBrowserTarget', {})
    if (typeof sessionId !== 'string') return
    this.documentsSession = sessionId
    await cdp.request(
      'Target.setAutoAttach',
      {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
        // Chrome lists an offscreen document as a background page, and as something else until it has its address.
        filter: [{ type: 'background_page' }, { type: 'other' }],
      },
      sessionId,
    )
  }

  private async attachToWorkers(isAttaching: boolean): Promise<void> {
    await this.options.cdp.request(
      'Target.setAutoAttach',
      {
        autoAttach: isAttaching,
        // js-debug alone decides when a worker runs.
        waitForDebuggerOnStart: false,
        flatten: true,
        ...(isAttaching ? { filter: [{ type: 'service_worker' }] } : {}),
      },
      undefined,
      // The end of a run waits for no browser that does not answer.
      isAttaching ? undefined : PAGE_REQUEST_FLUSH_TIMEOUT_MS,
    )
  }

  /** Hears the opening of each WebSocket, which Chrome tells by events of their own; what goes through it is not heard. */
  private hearSockets(): void {
    const { log } = this.options
    this.hear('Network.webSocketCreated', ({ requestId, url }, sessionId) =>
      this.socketUrls.set(`${sessionId}:${requestId}`, url),
    )
    this.hear(
      'Network.webSocketWillSendHandshakeRequest',
      ({ requestId, wallTime, timestamp }, sessionId, sentBy) => {
        const key = `${sessionId}:${requestId}`
        const url = this.socketUrls.get(key)
        this.socketUrls.delete(key)
        if (url === undefined) return
        const request = { url, method: 'GET' }
        log.start(sentBy, sessionId, {
          requestId,
          type: 'WebSocket',
          request,
          wallTime,
          timestamp,
        })
      },
    )
    this.hear(
      'Network.webSocketHandshakeResponseReceived',
      ({ requestId, timestamp, response: { status } }, sessionId) =>
        log.answered(sessionId, { requestId, timestamp, response: { status } }),
    )
    // Only one that never opened is still without an answer when it closes.
    this.hear('Network.webSocketClosed', (event, sessionId) =>
      log.failed(sessionId, event),
    )
  }

  /** Hears one network event of the sessions that belong to the extension. */
  private hear<Name extends keyof NetworkEvents>(
    method: Name,
    listener: (
      event: NetworkEvents[Name],
      sessionId: CdpSessionId,
      sentBy: ExtensionRequest['sentBy'],
    ) => unknown,
  ): void {
    this.listeners.push(
      this.options.cdp.on(method, (params, sessionId) => {
        const sentBy = sessionId && this.senders.get(sessionId)
        // The connection gives every event as a plain record; its method says which one it is.
        if (sessionId && sentBy)
          listener(params as unknown as NetworkEvents[Name], sessionId, sentBy)
      }),
    )
  }

  /** Which part of the extension a new target is; `unnamed` for a document that has no address yet, `undefined` for a target of anything else. */
  private senderOf(
    target: unknown,
    parentSessionId: CdpSessionId | undefined,
  ): ExtensionRequest['sentBy'] | 'unnamed' | undefined {
    if (typeof target !== 'object' || target === null) return undefined
    const type: unknown = Reflect.get(target, 'type')
    // A document's own worker sends for the document, whatever address it was made from.
    if (type === 'worker')
      return parentSessionId && this.senders.get(parentSessionId)
    if (type === 'other') return 'unnamed'
    return this.isOwnAddress(Reflect.get(target, 'url'))
      ? PARTS_BY_TARGET_TYPE.get(type)
      : undefined
  }

  private isOwnAddress(address: unknown): boolean {
    return (
      typeof address === 'string' &&
      address.startsWith(`chrome-extension://${this.options.extensionId}/`)
    )
  }
}

/** The parts of an extension that Chrome lists as targets of their own. */
const PARTS_BY_TARGET_TYPE = new Map<unknown, ExtensionRequest['sentBy']>([
  ['service_worker', 'service-worker'],
  ['background_page', 'offscreen-document'],
])

/** The events the watch hears, as the protocol gives them. */
type NetworkEvents = {
  'Network.requestWillBeSent': Protocol.Network.RequestWillBeSentEvent
  'Network.responseReceived': Protocol.Network.ResponseReceivedEvent
  'Network.requestServedFromCache': Protocol.Network.RequestServedFromCacheEvent
  'Network.loadingFinished': Protocol.Network.LoadingFinishedEvent
  'Network.loadingFailed': Protocol.Network.LoadingFailedEvent
  'Network.webSocketCreated': Protocol.Network.WebSocketCreatedEvent
  'Network.webSocketWillSendHandshakeRequest': Protocol.Network.WebSocketWillSendHandshakeRequestEvent
  'Network.webSocketHandshakeResponseReceived': Protocol.Network.WebSocketHandshakeResponseReceivedEvent
  'Network.webSocketClosed': Protocol.Network.WebSocketClosedEvent
}
