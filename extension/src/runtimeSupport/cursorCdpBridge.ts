import type { CdpSessionId } from '../domainTypes'

import {
  CdpBridge,
  type CdpBridgeRules,
  type CdpBridgeTarget,
  type CdpMessage,
} from './cdpBridge'

type Log = (type: string, detail?: unknown) => unknown
const BROWSER_METHODS = new Set([
  'Target.attachToBrowserTarget',
  'Target.setDiscoverTargets',
  'Target.getTargets',
  'Target.getTargetInfo',
  'Target.attachToTarget',
  'Target.detachFromTarget',
  'Browser.getVersion',
])

/** Answers a debugger's request that would leave the owned target; sent by {@link CursorCdpBridge} for a refused request and for an answer about another target. @example outsideTargetAnswer({ id: 4 }) // => { id: 4, sessionId: undefined, error: { code: -32601, … } } */
function outsideTargetAnswer(message: CdpMessage): CdpMessage {
  return {
    id: message.id,
    sessionId: message.sessionId,
    error: { code: -32601, message: 'Outside owned application target' },
  }
}

/** Shows the editor's webview target to js-debug as the page target it can debug; used by {@link OwnedTargetScope} for every target it passes on. @example asPageTarget({ targetId: 'a', type: 'webview', url: 'http://127.0.0.1:4100/' }).type // => 'page' */
function asPageTarget(target: CdpBridgeTarget): CdpBridgeTarget {
  return { ...target, type: target.type === 'webview' ? 'page' : target.type }
}

/**
 * Knows which CDP sessions one debugger connection opened, and by them what it may ask and read: one is made by {@link CursorCdpBridge} for each connection.
 * @example
 * const scope = new OwnedTargetScope('owned-target', log)
 * scope.fromDebugger({ id: 1, method: 'Target.getTargets' }) // => { toBrowser: … }
 * scope.fromDebugger({ id: 2, method: 'Browser.close' }) // => { toDebugger: a refusal }
 */
class OwnedTargetScope implements CdpBridgeRules {
  /** The method of each unanswered request, by session and id: an answer names neither. */
  private readonly requestMethods = new Map<string, string>()
  private readonly browserSessions = new Set<CdpSessionId>()
  private readonly pageSessions = new Set<CdpSessionId>()

  constructor(
    private readonly targetId: string,
    private readonly log: Log,
  ) {}

  /** Passes a request that stays inside the owned target, and refuses every other one. @example scope.fromDebugger({ id: 2, method: 'Browser.close' }) // => { toDebugger: { id: 2, sessionId: undefined, error: { code: -32601, … } } } */
  fromDebugger(
    message: CdpMessage,
  ): { toBrowser: CdpMessage } | { toDebugger: CdpMessage } {
    if (!this.admits(message)) {
      this.log('bridge.rejected', {
        method: message.method,
        sessionId: message.sessionId,
        targetId: message.params?.targetId,
      })
      return { toDebugger: outsideTargetAnswer(message) }
    }
    this.noteRequest(message)
    return { toBrowser: message }
  }

  /** Says whether a debugger's request stays inside the owned target: browser-wide mutation and unrelated runtime sessions never reach the real editor browser. @example scope.admits({ id: 3, sessionId: 'page', method: 'Debugger.enable' }) // => true once that page session was attached */
  private admits(message: CdpMessage): boolean {
    return (
      !this.namesForeignTarget(message) &&
      !this.namesForeignSession(message) &&
      !this.mutatesBrowser(message) &&
      (this.isInPage(message) || this.isBrowserQuery(message))
    )
  }

  /** Remembers an admitted request until its answer comes ({@link noteAnswer}). @example scope.noteRequest({ id: 5, method: 'Target.attachToTarget' }) */
  private noteRequest(message: CdpMessage): void {
    if (message.id !== undefined && message.method)
      this.requestMethods.set(this.requestKey(message), message.method)
  }

  /**
   * Gives what the debugger reads of one message of the browser, after noting the sessions it opens.
   * @param message - An answer or an event of the browser.
   * @returns
   * - The message, its targets reduced to the owned one and shown as a page
   * - A refusal in place of an answer about another target
   * - `undefined` for an event about another target
   * @example scope.fromBrowser({ method: 'Target.targetCreated', params: { targetInfo: foreign } }) // => undefined
   */
  fromBrowser(message: CdpMessage): CdpMessage | undefined {
    this.noteAnswer(message)
    const answered = message.result?.targetInfo
    if (answered && answered.targetId !== this.targetId)
      return outsideTargetAnswer(message)
    const announced = message.params?.targetInfo
    if (announced && announced.targetId !== this.targetId) return undefined
    this.noteAttachedPage(message)
    if (this.namesForeignTarget(message)) return undefined
    return this.withOwnedTargets(message)
  }

  /** Names a request within its session. @example this.requestKey({ id: 7 }) // => 'root:7' */
  private requestKey(message: CdpMessage): string {
    return `${message.sessionId ?? 'root'}:${message.id}`
  }

  /** Says whether a message belongs to a page session this connection opened. @example this.isInPage({ sessionId: 'page' }) // => true once that session was attached */
  private isInPage(message: CdpMessage): boolean {
    return (
      message.sessionId !== undefined &&
      this.pageSessions.has(message.sessionId)
    )
  }

  /** Says whether a request is one of the browser-level queries js-debug needs, on the root or on a browser session. @example this.isBrowserQuery({ method: 'Browser.getVersion' }) // => true */
  private isBrowserQuery(message: CdpMessage): boolean {
    const isInBrowser =
      !message.sessionId || this.browserSessions.has(message.sessionId)
    return isInBrowser && BROWSER_METHODS.has(message.method ?? '')
  }

  /** Says whether a message names a target other than the owned one. @example this.namesForeignTarget({ params: { targetId: 'unrelated' } }) // => true */
  private namesForeignTarget(message: CdpMessage): boolean {
    const named = message.params?.targetId
    return Boolean(named) && named !== this.targetId
  }

  /** Says whether a message names a session this connection did not open. @example this.namesForeignSession({ params: { sessionId: 'unknown' } }) // => true */
  private namesForeignSession(message: CdpMessage): boolean {
    const named = message.params?.sessionId
    if (!named) return false
    return !this.pageSessions.has(named) && !this.browserSessions.has(named)
  }

  /** Says whether a request changes the browser or its targets; a page session may only attach to its own children. @example this.mutatesBrowser({ method: 'Target.closeTarget' }) // => true */
  private mutatesBrowser(message: CdpMessage): boolean {
    const method = message.method ?? ''
    if (method.startsWith('Browser.')) return method !== 'Browser.getVersion'
    if (!method.startsWith('Target.') || BROWSER_METHODS.has(method))
      return false
    return !(this.isInPage(message) && method === 'Target.setAutoAttach')
  }

  /** Keeps the session an answered attach request opened, by the kind of its request; called by {@link fromBrowser} first. @example this.noteAnswer({ id: 5, result: { sessionId: 'page' } }) */
  private noteAnswer(message: CdpMessage): void {
    if (message.id === undefined) return
    const requestKey = this.requestKey(message),
      method = this.requestMethods.get(requestKey),
      opened = message.result?.sessionId
    this.requestMethods.delete(requestKey)
    if (!opened) return
    if (method === 'Target.attachToBrowserTarget')
      this.browserSessions.add(opened)
    if (method === 'Target.attachToTarget') this.pageSessions.add(opened)
  }

  /** Keeps the session of the owned target's own attachment event; called by {@link fromBrowser} once the event is known to be about the owned target. @example this.noteAttachedPage({ method: 'Target.attachedToTarget', params: { sessionId: 'page', targetInfo: owned } }) */
  private noteAttachedPage(message: CdpMessage): void {
    if (
      message.method === 'Target.attachedToTarget' &&
      message.params?.targetInfo &&
      message.params.sessionId
    )
      this.pageSessions.add(message.params.sessionId)
  }

  /** Leaves only the owned target in a message, shown as a page. @example this.withOwnedTargets({ result: { targetInfos: [owned, foreign] } }).result?.targetInfos?.length // => 1 */
  private withOwnedTargets(message: CdpMessage): CdpMessage {
    const { result, params } = message
    if (result?.targetInfos)
      result.targetInfos = result.targetInfos
        .filter((target) => target.targetId === this.targetId)
        .map(asPageTarget)
    if (result?.targetInfo) result.targetInfo = asPageTarget(result.targetInfo)
    if (params?.targetInfo) params.targetInfo = asPageTarget(params.targetInfo)
    return message
  }
}

/** Restricts an experimental js-debug connection to one native target and normalizes only its webview metadata. @example const bridge = new CursorCdpBridge(upstream, targetId, log); await bridge.listen() */
export class CursorCdpBridge extends CdpBridge {
  constructor(
    upstreamUrl: string,
    private readonly targetId: string,
    private readonly log: Log,
  ) {
    super(upstreamUrl, () => new OwnedTargetScope(targetId, log))
  }

  /** Binds the endpoint of the owned DAP attach configuration and journals it. @example const port = await bridge.listen() */
  override async listen(): Promise<number> {
    const port = await super.listen()
    this.log('bridge.listening', {
      targetId: this.targetId,
      originalType: 'webview',
      debuggerType: 'page',
    })
    return port
  }

  /** Ends the endpoint and journals it. @example await bridge.close() */
  override async close(): Promise<void> {
    await super.close()
    this.log('bridge.closed')
  }
}
