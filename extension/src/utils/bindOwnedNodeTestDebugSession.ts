import type * as vscode from 'vscode'
import { z } from 'zod'

import { DEBUG_PROXY_ANSWER_TIMEOUT_MS, TCP_PORT_MAX } from '../constants'
import type { DebugSessionId, RunId, RuntimeId } from '../domainTypes'
import { Cdp } from '../runtimeSupport/cdp'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'

import { verifyNodeTestInspectorOwnership } from './verifyNodeTestInspectorOwnership'

/**
 * A debug session proven to be this run's: the editor's session, a protocol connection of Codebook's own to the same process, and that process's identity.
 * Made by {@link bindOwnedNodeTestDebugSession}; whoever keeps it closes `cdp`.
 * @example bound.session.id // the debug session of the process that runs the test
 */
export type BoundNodeTestSession = Awaited<
  ReturnType<typeof bindOwnedNodeTestDebugSession>
>

const proxySchema = z.strictObject({
  host: z.enum(['127.0.0.1', 'localhost', '::1']),
  port: z.number().int().min(1).max(TCP_PORT_MAX),
  path: z.string().startsWith('/').max(512),
})

/** The proxy to a session's target that js-debug names in its answer to `requestCDPProxy`. */
type DebugProxy = z.infer<typeof proxySchema>

/**
 * Each tracked session's `requestCDPProxy` requests that have not failed, oldest first, until a binding of the session takes an answer.
 * A request whose bound passed stays here: js-debug never answers a request that reached the session before its target was attached, and a busy js-debug answers after the bound, which still binds the session at its binding's next attempt. Weakly held, so an ended session's requests go with the session.
 */
const eligibleProxyRequests = new WeakMap<
  vscode.DebugSession,
  Array<Promise<DebugProxy>>
>()

/**
 * Sends the session one more `requestCDPProxy` and waits up to {@link DEBUG_PROXY_ANSWER_TIMEOUT_MS} for the first valid answer of any of the session's eligible requests, this one included.
 * Called by {@link bindOwnedNodeTestDebugSession} on each attempt of its caller's wait: the bound only lets that wait ask again (and look at its other sessions and at the process's exit), while each request already sent may still answer a later attempt, within the attach budget of that wait. Every timer and abort listener of the wait ends with the attempt.
 * @param session - The tracked session to ask.
 * @param signal - The run's cancellation.
 * @returns The proxy of the first valid answer; the session's requests are then forgotten, so a later binding of the session asks again.
 * @throws A {@link WaitTimeoutError} when no request answered within the bound (each stays eligible), the newest request's failure when every eligible request failed (a refusal, or an answer that names no proxy), or the cancellation when the signal aborted.
 * @example await nextDebugProxyAnswer(session, signal) // => { host: '127.0.0.1', port: 53122, path: '/3c6a…' }
 */
async function nextDebugProxyAnswer(
  session: vscode.DebugSession,
  signal: AbortSignal,
): Promise<DebugProxy> {
  const requests = eligibleProxyRequests.get(session) ?? []
  eligibleProxyRequests.set(session, requests)
  const request = Promise.resolve(
    session.customRequest('requestCDPProxy'),
  ).then((answer) => proxySchema.parse(answer))
  requests.push(request)
  // A request that failed can no longer answer: no later attempt waits for it.
  request.catch((): void => {
    const index = requests.indexOf(request)
    if (index >= 0) requests.splice(index, 1)
  })
  try {
    const proxy = await awaitResponse(
      Promise.any(requests),
      'owned Node test debugger proxy',
      signal,
      DEBUG_PROXY_ANSWER_TIMEOUT_MS,
    )
    // The answer is this binding's: a later binding of the session asks again, as this one did.
    eligibleProxyRequests.delete(session)
    return proxy
  } catch (error) {
    // Every eligible request failed: the newest one's failure says why, as a lone request's did.
    throw error instanceof AggregateError ? error.errors.at(-1) : error
  }
}

/**
 * Binds a tracked native JavaScript debug session to this run's live process (a Vitest worker, a Bun test, a Node server) before accepting its DAP state: the session must descend from the run's own attach, and its inspector, reached through js-debug's proxy, must belong to the owned launch. The debugger then leaves the process's worker threads alone ({@link Cdp.leaveWorkerThreads}).
 * Called by {@link OwnedNodeTestRun}'s attach and by the node-server debugger's attach once per session on each round of their wait, after the owned attach started and its session was observed. A request for the proxy that is not answered within {@link DEBUG_PROXY_ANSWER_TIMEOUT_MS} ends the attempt, so the wait asks again; the request stays eligible, and its late answer binds the session at a later attempt ({@link nextDebugProxyAnswer}).
 * @param session - Tracker-observed root or descendant session.
 * @param runId - Current Codebook run identity.
 * @param workingDirectory - Canonical folder the owned process was started in (a Vitest root, a Bun test's working folder, a server's package root).
 * @param processGroup - Owned launch group.
 * @param signal - Run cancellation.
 * @param assertActive - Rejects a terminated or foreign session.
 * @param sessionName - The name of the root attach session this run started; a Node test run keeps its default `codebook node test <runId>`, a node-server run passes `codebook node server <runId>`.
 * @returns The session, its CDP connection (the caller closes it) and the process's identity.
 * @throws When the session does not descend from the run's attach, the run was cancelled, the session ended, no proxy answer came within the bound ({@link WaitTimeoutError}), or the inspector does not belong to the owned launch.
 * @example const bound = await bindOwnedNodeTestDebugSession(session, runId, launch.vitestRoot, group, signal, assertActive); bound.cdp.close()
 */
export async function bindOwnedNodeTestDebugSession(
  session: vscode.DebugSession,
  runId: RunId | RuntimeId,
  workingDirectory: string,
  processGroup: number,
  signal: AbortSignal,
  assertActive: (sessionId: DebugSessionId) => void,
  sessionName = `codebook node test ${runId}`,
): Promise<{
  session: vscode.DebugSession
  cdp: Cdp
  identity: Awaited<ReturnType<typeof verifyNodeTestInspectorOwnership>>
}> {
  const rootName = sessionName
  let ownedRoot = false
  for (
    let ancestor: vscode.DebugSession | undefined = session;
    ancestor;
    ancestor = ancestor.parentSession
  ) {
    if (
      ancestor.configuration.name === rootName &&
      ancestor.configuration.type === 'pwa-node' &&
      ancestor.configuration.request === 'attach'
    )
      ownedRoot = true
  }
  if (!ownedRoot)
    throw new Error('Node test debugger session does not belong to this run.')
  signal.throwIfAborted()
  assertActive(session.id)
  const proxy = await nextDebugProxyAnswer(session, signal)
  signal.throwIfAborted()
  assertActive(session.id)
  const host = proxy.host === '::1' ? '[::1]' : proxy.host
  const cdp = await Cdp.connect(
    `ws://${host}:${proxy.port}${proxy.path}`,
    () => undefined,
  )
  try {
    const identity = await verifyNodeTestInspectorOwnership(
      cdp,
      workingDirectory,
      processGroup,
      signal,
      () => assertActive(session.id),
    )
    await cdp.leaveWorkerThreads(DEBUG_PROXY_ANSWER_TIMEOUT_MS)
    return { session, cdp, identity }
  } catch (error) {
    cdp.close()
    throw error
  }
}
