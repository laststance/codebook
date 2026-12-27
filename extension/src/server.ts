import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'

import {
  API_VERSION,
  DYNAMIC_PORT,
  HTTP_HEADER_LIMIT_BYTES,
  HTTP_READ_TIMEOUT_MS,
  LOOPBACK_ADDRESS,
  MAINTENANCE_INTERVAL_MS,
  SESSION_IDLE_TIMEOUT_MS,
  TOKEN_BYTES,
} from './constants'
import type { InstanceId } from './domainTypes'
import { McpRequests } from './mcpRequests'
import { McpSessions } from './mcpSessions'
import type { StudyService } from './service'

export interface ConnectionDescriptor {
  url: string
  token: string
  instanceId: InstanceId
  workspace: string
  apiVersion: string
}

/**
 * Hosts authenticated SDK sessions separately from application runs; editor commands own its lifetime.
 * @param service - The study service the sessions talk to.
 * @param now - The clock; tests replace it.
 * @param isDevinChatEnabled - Tells whether this window's Devin AI chat mark is on; a request that carries the Devin bridge header is refused with 403 while it says `false`. Left out, no request is refused for its header (Cursor's window, tests).
 * @param onBodyChunk - Test seam: called whenever a request body chunk arrives.
 * @example const endpoint = await startServer(service)
 */
export async function startServer(
  service: StudyService,
  now = Date.now,
  isDevinChatEnabled?: () => boolean,
  onBodyChunk?: () => void,
) {
  let token = randomBytes(TOKEN_BYTES).toString('hex')
  let expected = Buffer.from(`Bearer ${token}`)
  let generation = 0
  const sessions = new McpSessions()
  const requests = new McpRequests({
    service,
    sessions,
    // Compares against the token current now: a rotation committed while a body was read changes the answer.
    hasCurrentToken: (authorization) => {
      const supplied = Buffer.from(authorization ?? '')
      return (
        supplied.length === expected.length &&
        timingSafeEqual(supplied, expected)
      )
    },
    now,
    isDevinChatEnabled,
    onBodyChunk,
  })
  // HTTP session close -> release transport. Only service.shutdown() releases application runs.
  const server = createServer(
    {
      maxHeaderSize: HTTP_HEADER_LIMIT_BYTES,
      headersTimeout: HTTP_READ_TIMEOUT_MS,
      requestTimeout: HTTP_READ_TIMEOUT_MS,
      connectionsCheckingInterval: MAINTENANCE_INTERVAL_MS,
    },
    (request, response) => {
      void requests.answer(request, response)
    },
  )
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(DYNAMIC_PORT, LOOPBACK_ADDRESS, () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('Missing loopback address')
  const origin = `http://${LOOPBACK_ADDRESS}:${address.port}`
  requests.origin = origin
  const expire = async (): Promise<void> => {
    await Promise.allSettled(
      sessions
        .idleSince(now() - SESSION_IDLE_TIMEOUT_MS)
        .map((session) => session.protocol.close()),
    )
  }
  const timer = setInterval(() => {
    void expire()
  }, MAINTENANCE_INTERVAL_MS)
  timer.unref()
  const descriptor: ConnectionDescriptor = {
    url: `${origin}/mcp`,
    token,
    instanceId: service.instanceId,
    workspace: service.environment.workspace,
    apiVersion: API_VERSION,
  }
  let closePromise: Promise<void> | undefined
  return {
    descriptor,
    expire,
    /**
     * Prepares the next bearer token without switching to it, so the caller can write it into the connection descriptor first and switch only once that write carried it; called by the extension when a failed Devin Desktop setup is taken back, because a bridge of an earlier build sends no Devin header and only the token can stop it.
     * `commit` makes the server refuse the old token with 401 and accept the new one, and counts one more {@link tokenGeneration}; a prepared token that is never committed changes nothing.
     * @returns The next token and the `commit` that switches to it.
     * @example const next = endpoint.prepareTokenRotation(); await writeIt(next.token); next.commit()
     */
    prepareTokenRotation(): { token: string; commit: () => void } {
      const nextToken = randomBytes(TOKEN_BYTES).toString('hex')
      return {
        token: nextToken,
        commit: (): void => {
          token = nextToken
          expected = Buffer.from(`Bearer ${token}`)
          descriptor.token = token
          generation += 1
        },
      }
    },
    /** How many times the bearer token was switched; the VS Code MCP definition's version includes it, so a client re-resolves the definition (and its bearer) after a switch. Never the token or a hash of it. */
    get tokenGeneration(): number {
      return generation
    },
    get listening(): boolean {
      return server.listening && !requests.stopping
    },
    get resourcesReleased(): boolean {
      return service.resourcesReleased
    },
    /** Closes transport independently of owned cleanup failures; editor commands can retry service release. @example await endpoint.close() */
    async close(): Promise<void> {
      requests.stopping = true
      clearInterval(timer)
      const attempt = (closePromise ??= (async () => {
        const results = await Promise.allSettled([
          service.shutdown(),
          ...sessions.all().map((session) => session.protocol.close()),
        ])
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        })
        const failures = results.flatMap((result) =>
          result.status === 'rejected' ? [String(result.reason)] : [],
        )
        if (failures.length) throw new Error(failures.join('; '))
      })())
      try {
        await attempt
      } catch (error) {
        closePromise = undefined
        throw error
      }
    },
  }
}
