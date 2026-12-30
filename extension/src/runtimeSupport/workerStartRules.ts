import {
  EXTENSION_WAKE_BOUND_MS,
  EXTENSION_WORKER_SETUP_BOUND_MS,
} from '../constants'
import type { CdpSessionId } from '../domainTypes'

import type { CdpBridgeRules, CdpBridgeTarget, CdpMessage } from './cdpBridge'

/** The id of the rules' own messages; js-debug counts its own up from 1000. */
const OWN_MESSAGE_ID = 2_000_000_000
const LET_RUN = 'Runtime.runIfWaitingForDebugger'

/** A service worker that Chrome started and that waits for its debugger. */
type WaitingWorker = { hasDebugger: boolean; limit: NodeJS.Timeout }

/**
 * Lets a starting service worker of the extension run only once js-debug set its stops in it.
 *
 * Why it exists: js-debug lets a service worker run as soon as it attached to it (its browserTargetManager.ts, for Chromium issue 1281013) and a second time once the editor's breakpoints are set (its binder.ts), so the first statements of a worker ran past every stop. These rules answer the first of the two themselves; a worker is known to have its debugger by the `Debugger.enable` between them.
 * Used by {@link CdpBridge} for each debugger connection of an extension run. A worker that never gets its debugger runs after {@link EXTENSION_WAKE_BOUND_MS}, and one whose debugger never finishes its setup after {@link EXTENSION_WORKER_SETUP_BOUND_MS} more, so no page waits for it forever.
 * @example
 * const rules = new WorkerStartRules('abcdefghijklmnopabcdefghijklmnop', toBrowser)
 * rules.fromDebugger({ id: 7, sessionId: 'worker', method: 'Runtime.runIfWaitingForDebugger' })
 * // => { toDebugger: { id: 7, sessionId: 'worker', result: {} } } right after the attachment
 */
export class WorkerStartRules implements CdpBridgeRules {
  private readonly waiting = new Map<CdpSessionId, WaitingWorker>()

  constructor(
    private readonly extensionId: string,
    private readonly toBrowser: (message: CdpMessage) => void,
  ) {}

  /** Keeps the message that would let a worker run too early. @example rules.fromDebugger({ id: 8, sessionId: 'worker', method: 'Debugger.enable' }) // => { toBrowser: … }, and the next let-run message passes */
  fromDebugger(
    message: CdpMessage,
  ): { toBrowser: CdpMessage } | { toDebugger: CdpMessage } {
    const { id, sessionId, method } = message
    const worker = sessionId && this.waiting.get(sessionId)
    if (!sessionId || !worker) return { toBrowser: message }
    if (method === 'Debugger.enable') {
      worker.hasDebugger = true
      // From here on js-debug sets the stops; it lets the worker run itself.
      clearTimeout(worker.limit)
      worker.limit = this.letRunAfter(
        EXTENSION_WORKER_SETUP_BOUND_MS,
        sessionId,
      )
    }
    if (method === LET_RUN) {
      if (!worker.hasDebugger)
        return { toDebugger: { id, sessionId, result: {} } }
      this.forget(sessionId)
    }
    return { toBrowser: message }
  }

  /** Notes a worker that starts or goes; every message but the answers to the rules' own reaches the debugger. @example rules.fromBrowser({ method: 'Target.attachedToTarget', params: { … } }) */
  fromBrowser(message: CdpMessage): CdpMessage | undefined {
    if (message.id === OWN_MESSAGE_ID) return undefined
    const { method, params } = message
    if (!params?.sessionId) return message
    if (method === 'Target.detachedFromTarget') this.forget(params.sessionId)
    if (
      method === 'Target.attachedToTarget' &&
      params.waitingForDebugger === true &&
      this.isOwnWorker(params.targetInfo)
    )
      this.expectDebugger(params.sessionId)
    return message
  }

  /** Drops what waits; Chrome lets its workers run when the connection ends. */
  end(): void {
    for (const sessionId of [...this.waiting.keys()]) this.forget(sessionId)
  }

  private isOwnWorker(target: CdpBridgeTarget | undefined): boolean {
    return (
      target?.type === 'service_worker' &&
      target.url.startsWith(`chrome-extension://${this.extensionId}/`)
    )
  }

  private expectDebugger(sessionId: CdpSessionId): void {
    const limit = this.letRunAfter(EXTENSION_WAKE_BOUND_MS, sessionId)
    this.waiting.set(sessionId, { hasDebugger: false, limit })
  }

  private letRunAfter(
    boundMs: number,
    sessionId: CdpSessionId,
  ): NodeJS.Timeout {
    return setTimeout(() => {
      this.waiting.delete(sessionId)
      this.toBrowser({ id: OWN_MESSAGE_ID, sessionId, method: LET_RUN })
    }, boundMs)
  }

  private forget(sessionId: CdpSessionId): void {
    clearTimeout(this.waiting.get(sessionId)?.limit)
    this.waiting.delete(sessionId)
  }
}
