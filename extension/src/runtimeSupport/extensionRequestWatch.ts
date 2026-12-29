import type { Protocol } from 'devtools-protocol'

import type { FlatCdpConnection } from '../chromeExtensionContracts'
import { PAGE_REQUEST_FLUSH_TIMEOUT_MS } from '../constants'
import type { CdpSessionId } from '../domainTypes'
import type { ExtensionRequestLog } from '../utils/extensionRequestLog'
import type { ExtensionRequest } from '../utils/extensionRequestsFact'

/**
 * Hears the requests of an extension's popup or page and of its service workers, from the first one on, and tells the run's {@link ExtensionRequestLog}.
 *
 * Why it exists: a request and a pause arrive on different connections, and a service worker is a target of its own that comes and goes. The watch attaches to each worker of the extension as it starts; the worker waits then for js-debug ({@link WorkerStartRules}), so nothing is sent before the watch listens.
 * Started by {@link OwnedChromeExtensionRun} before the surface goes to its own page, and ended in the run's cleanup.
 * @example
 * const watch = new ExtensionRequestWatch({ cdp, extensionId, surfaceSessionId, log })
 * await watch.start()
 * const isSettled = await watch.settle()
 * await watch.release()
 */
export class ExtensionRequestWatch {
  private readonly senders = new Map<CdpSessionId, ExtensionRequest['sentBy']>()
  private readonly listeners: (() => void)[] = []

  constructor(
    private readonly options: {
      cdp: Pick<FlatCdpConnection, 'request' | 'on'>
      extensionId: string
      surfaceSessionId: CdpSessionId
      log: ExtensionRequestLog
    },
  ) {}

  /** Listens to the surface, and to every worker of the extension that starts from now on. */
  async start(): Promise<void> {
    const { cdp, surfaceSessionId, log } = this.options
    this.hear('Network.requestWillBeSent', (event, sessionId, sentBy) =>
      log.start(sentBy, sessionId, event),
    )
    this.hear('Network.responseReceived', (event, sessionId) =>
      log.answered(sessionId, event),
    )
    this.hear('Network.requestServedFromCache', (event, sessionId) =>
      log.servedFromCache(sessionId, event.requestId),
    )
    this.hear('Network.loadingFailed', (event, sessionId) =>
      log.failed(sessionId, event),
    )
    this.listeners.push(
      cdp.on('Target.attachedToTarget', (params, parentSessionId) => {
        // Another session's own children are none of this one's.
        if (parentSessionId !== undefined) return
        const { sessionId, targetInfo } = params
        if (typeof sessionId !== 'string' || !this.isOwnWorker(targetInfo))
          return
        this.senders.set(sessionId, 'service-worker')
        void this.listenTo(sessionId)
      }),
      cdp.on('Target.detachedFromTarget', ({ sessionId }) => {
        if (typeof sessionId === 'string') this.senders.delete(sessionId)
      }),
    )
    this.senders.set(surfaceSessionId, 'surface')
    await this.listenTo(surfaceSessionId)
    await this.attachToWorkers(true)
  }

  /**
   * Waits until every part of the extension has told what it sent so far.
   * @returns `false` when one did not answer in time or went away meanwhile, so a request can be missing.
   */
  async settle(): Promise<boolean> {
    const answers = await Promise.all(
      [...this.senders.keys()].map((sessionId) => this.listenTo(sessionId)),
    )
    return answers.every(Boolean)
  }

  /** Stops listening. A second call changes nothing. */
  async release(): Promise<void> {
    if (this.listeners.length === 0) return
    for (const stopListening of this.listeners.splice(0)) stopListening()
    this.senders.clear()
    await this.attachToWorkers(false).catch(() => undefined)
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

  private async attachToWorkers(isAttaching: boolean): Promise<void> {
    await this.options.cdp.request('Target.setAutoAttach', {
      autoAttach: isAttaching,
      // js-debug alone decides when a worker runs.
      waitForDebuggerOnStart: false,
      flatten: true,
      ...(isAttaching ? { filter: [{ type: 'service_worker' }] } : {}),
    })
  }

  /** Hears one network event of the sessions that belong to the extension. */
  private hear<Name extends keyof NetworkEvents>(
    method: Name,
    listener: (
      event: NetworkEvents[Name],
      sessionId: CdpSessionId,
      sentBy: ExtensionRequest['sentBy'],
    ) => void,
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

  private isOwnWorker(target: unknown): boolean {
    if (typeof target !== 'object' || target === null) return false
    const url: unknown = Reflect.get(target, 'url')
    return (
      Reflect.get(target, 'type') === 'service_worker' &&
      typeof url === 'string' &&
      url.startsWith(`chrome-extension://${this.options.extensionId}/`)
    )
  }
}

/** The events the watch hears, as the protocol gives them. */
type NetworkEvents = {
  'Network.requestWillBeSent': Protocol.Network.RequestWillBeSentEvent
  'Network.responseReceived': Protocol.Network.ResponseReceivedEvent
  'Network.requestServedFromCache': Protocol.Network.RequestServedFromCacheEvent
  'Network.loadingFailed': Protocol.Network.LoadingFailedEvent
}
