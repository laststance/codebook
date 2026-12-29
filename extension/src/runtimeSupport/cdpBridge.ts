import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'

import { WebSocket, WebSocketServer } from 'ws'

import type { CdpSessionId } from '../domainTypes'

import {
  ACTIVE_TIMEOUT_MS,
  CDP_BRIDGE_PAYLOAD_LIMIT_BYTES,
  CDP_BRIDGE_PENDING_LIMIT,
} from './constants'

/** What the browser tells of a target. */
export interface CdpBridgeTarget {
  targetId: string
  type: string
  url: string
  [key: string]: unknown
}

/** A request, an answer or an event as it crosses the bridge. */
export interface CdpMessage {
  id?: number
  method?: string
  sessionId?: CdpSessionId
  params?: {
    targetId?: string
    sessionId?: CdpSessionId
    targetInfo?: CdpBridgeTarget
    [key: string]: unknown
  }
  result?: {
    sessionId?: CdpSessionId
    targetInfo?: CdpBridgeTarget
    targetInfos?: CdpBridgeTarget[]
    [key: string]: unknown
  }
  error?: { code: number; message: string }
}

/**
 * Whether a request was sent to this computer by its own name, as Chrome's debugging port asks too: a website whose name was pointed at 127.0.0.1 sends its own. js-debug names `localhost` without a port.
 * @example namesThisComputer('localhost') // => true; namesThisComputer('evil.example:4230') // => false
 */
function namesThisComputer(host = ''): boolean {
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)
}

/** Decides, message by message, what one debugger connection asks and reads. */
export interface CdpBridgeRules {
  /**
   * Reads a message of the debugger.
   * @returns What the browser gets, or what the debugger gets in place of the browser's answer.
   */
  fromDebugger(
    message: CdpMessage,
  ): { toBrowser: CdpMessage } | { toDebugger: CdpMessage }
  /**
   * Reads a message of the browser.
   * @returns What the debugger gets; `undefined` for a message that is not for it.
   */
  fromBrowser(message: CdpMessage): CdpMessage | undefined
  /** Hears that the connection is gone. */
  end?(): void
}

/**
 * A loopback endpoint between js-debug and a browser, for what js-debug has no setting for.
 *
 * Why it exists: js-debug takes the address of a browser's debugging endpoint. One that passes its messages on can change the few that matter, and js-debug stays the only debugger.
 * Made by {@link CursorCdpBridge} for the editor's own browser and by {@link launchOwnedExtensionBrowser} for the browser of an extension run.
 * @example
 * const bridge = new CdpBridge(endpoint, (toBrowser) => new WorkerStartRules(extensionId, toBrowser))
 * const port = await bridge.listen() // the port of js-debug's attach configuration
 * await bridge.close()
 */
export class CdpBridge {
  private readonly server = createServer((request, response) => {
    const isKnown = request.url === '/json/version'
    if (!isKnown || !namesThisComputer(request.headers.host)) {
      response.writeHead(isKnown ? 403 : 404)
      response.end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        webSocketDebuggerUrl: `ws://127.0.0.1:${this.port}/${this.secretPath}`,
      }),
    )
  })
  private readonly sockets: WebSocketServer
  private readonly upstreams = new Set<WebSocket>()
  private readonly secretPath = randomUUID()
  port = 0

  /**
   * @param upstreamUrl - The browser's own debugging address.
   * @param openRules - Makes the rules of one debugger connection; it gets a way to send the browser a message of its own.
   * @param payloadLimitBytes - The largest message that passes; a larger one ends the connection.
   */
  constructor(
    private readonly upstreamUrl: string,
    private readonly openRules: (
      toBrowser: (message: CdpMessage) => void,
    ) => CdpBridgeRules,
    private readonly payloadLimitBytes = CDP_BRIDGE_PAYLOAD_LIMIT_BYTES,
  ) {
    this.sockets = new WebSocketServer({
      noServer: true,
      maxPayload: payloadLimitBytes,
      perMessageDeflate: false,
    })
    this.server.on('upgrade', (request, socket, head) => {
      // A page of a website always names its origin; js-debug names none.
      if (
        request.url !== `/${this.secretPath}` ||
        request.headers.origin !== undefined ||
        !namesThisComputer(request.headers.host)
      ) {
        socket.destroy()
        return
      }
      this.sockets.handleUpgrade(request, socket, head, (client) =>
        this.connect(client),
      )
    })
  }

  /** Binds an ephemeral loopback endpoint used only by the owned DAP attach configuration. @example const port = await bridge.listen() */
  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', resolve)
    })
    const address = this.server.address()
    if (!address || typeof address === 'string')
      throw new Error('CDP bridge did not bind')
    // The bridge serves a browser of this process; alone it keeps no process alive.
    this.server.unref()
    this.port = address.port
    return this.port
  }

  /** Closes both transport directions so pending attach cannot outlive owned-run cleanup. @example await bridge.close() */
  async close(): Promise<void> {
    for (const socket of this.upstreams) socket.terminate()
    for (const socket of this.sockets.clients) socket.terminate()
    this.sockets.close()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  /** Relays the messages of one debugger under its own rules. @example this.connect(ownedSocket) */
  private connect(client: WebSocket): void {
    const upstream = new WebSocket(this.upstreamUrl, {
      maxPayload: this.payloadLimitBytes,
      handshakeTimeout: ACTIVE_TIMEOUT_MS,
    })
    this.upstreams.add(upstream)
    const pending: CdpMessage[] = []
    const sendBrowser = (message: CdpMessage): void => {
      if (upstream.readyState === WebSocket.OPEN)
        upstream.send(JSON.stringify(message))
    }
    const sendDebugger = (message: CdpMessage): void => {
      if (client.readyState === WebSocket.OPEN)
        client.send(JSON.stringify(message))
    }
    const rules = this.openRules(sendBrowser)
    const close = (): void => {
      rules.end?.()
      this.upstreams.delete(upstream)
      upstream.terminate()
      client.terminate()
    }
    const relay = (message: CdpMessage): void => {
      const passed = rules.fromDebugger(message)
      if ('toBrowser' in passed) sendBrowser(passed.toBrowser)
      else sendDebugger(passed.toDebugger)
    }
    client.on('message', (bytes) => {
      try {
        const message: CdpMessage = JSON.parse(bytes.toString())
        if (upstream.readyState === WebSocket.OPEN) relay(message)
        else if (pending.length < CDP_BRIDGE_PENDING_LIMIT)
          pending.push(message)
        else close()
      } catch {
        close()
      }
    })
    upstream.on('open', () => {
      for (const message of pending.splice(0)) relay(message)
    })
    upstream.on('message', (bytes) => {
      try {
        const message = rules.fromBrowser(JSON.parse(bytes.toString()))
        if (message) sendDebugger(message)
      } catch {
        close()
      }
    })
    client.on('close', close)
    client.on('error', close)
    upstream.on('close', close)
    upstream.on('error', close)
  }
}
