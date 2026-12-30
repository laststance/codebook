import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import type * as vscode from 'vscode'

import * as constants from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type * as BindModule from '../utils/bindOwnedNodeTestDebugSession'

import { bindingWithStandIns } from './utils/bindingWithStandIns'
import { defer } from './utils/defer'
import { loadModule } from './utils/loadModule'

/** The run that the session's root attach belongs to. */
const RUN_ID = '0f3c9a1e'

/**
 * A tracked session of the run's root attach, whose adapter answers the session's `requestCDPProxy` number n (from 1) as `answer(n)` does.
 * @param answer - The adapter's answer to the request of that number.
 * @returns The session, and every request it received, in order.
 */
function ownedSession(answer: (requestNumber: number) => Promise<unknown>) {
  const requests: string[] = []
  const session = {
    id: 'owned-session',
    configuration: {
      type: 'pwa-node',
      name: `codebook node test ${RUN_ID}`,
      request: 'attach',
    },
    customRequest: (command: string): Promise<unknown> => {
      requests.push(command)
      return answer(requests.length)
    },
  }
  return { session: session as unknown as vscode.DebugSession, requests }
}

/**
 * The proxy js-debug names in its answer to a session's `requestCDPProxy` of this number: each answer names its own path, so a test sees which request's answer was connected to.
 * @param requestNumber - The request's number, from 1.
 * @returns A valid `requestCDPProxy` answer.
 */
function proxyAnswer(requestNumber: number) {
  return { host: '127.0.0.1', port: 9229, path: `/proxy-${requestNumber}` }
}

/**
 * Asks the binding again until it binds, as both runs' waits do ({@link waitUntil} with its default pause, a refused attempt asked again).
 * @param binding - The binding of {@link bindingWithStandIns}.
 * @param session - The session to bind.
 * @param signal - The run's cancellation.
 * @param budgetMs - The wait's budget, which stands for the run's attach budget.
 * @returns The bound session, its connection and the process's identity.
 */
function bindAsTheRunWaits(
  binding: Awaited<ReturnType<typeof bindingWithStandIns>>,
  session: vscode.DebugSession,
  signal: AbortSignal,
  budgetMs: number,
) {
  return waitUntil(
    () =>
      binding
        .bindOwnedNodeTestDebugSession(
          session,
          RUN_ID,
          '/repo/packages/app',
          4343,
          signal,
          () => undefined,
        )
        .catch(() => undefined),
    'owned native Node test debugger',
    budgetMs,
    signal,
  )
}

/**
 * Counts the timers that keep the process alive (`process.getActiveResourcesInfo()` names each `Timeout`; an unreferenced one is left out).
 * @returns The number of such timers now.
 */
function referencedTimerCount(): number {
  return process
    .getActiveResourcesInfo()
    .filter((resource) => resource === 'Timeout').length
}

// Value: protects=a run binds its debugger within seconds also when its first request for the session's inspector proxy reaches js-debug before the session's target is attached, which js-debug leaves unanswered (3 of 12 headless runs, Cycle 0157): the request ends at its own short bound, so the binding's wait asks again; fails_when=that request waits the 20 s active bound, so the learner's run stands still that long before it goes on; no_claim=how often an editor's poll meets that moment, and the caller's wait, which asks again (ownedNodeTestRunBun.test.ts: a failed identity read is asked again).
test('a request for the debugger’s proxy that js-debug never answers ends at its short bound', async () => {
  // Arrange
  const { bindOwnedNodeTestDebugSession } = await loadModule<typeof BindModule>(
    resolve(__dirname, '../utils/bindOwnedNodeTestDebugSession.js'),
    {
      '../constants': { ...constants, DEBUG_PROXY_ANSWER_TIMEOUT_MS: 50 },
    },
  )
  const requests: string[] = []
  const session = {
    id: 'early-session',
    configuration: {
      type: 'pwa-node',
      name: `codebook node test ${RUN_ID}`,
      request: 'attach',
    },
    customRequest: (command: string): Promise<never> => {
      requests.push(command)
      return new Promise(() => {})
    },
  }

  // Act
  const refusal = await bindOwnedNodeTestDebugSession(
    session as unknown as vscode.DebugSession,
    RUN_ID,
    '/repo/packages/app',
    4343,
    // The run's cancellation, which ends a request without a bound of its own.
    AbortSignal.timeout(5_000),
    () => undefined,
  ).then(
    () => 'bound',
    (error: unknown) =>
      typeof error === 'object' && error !== null
        ? Reflect.get(error, 'message')
        : error,
  )

  // Assert
  assert.equal(refusal, 'Timed out waiting for owned Node test debugger proxy')
  assert.deepEqual(requests, ['requestCDPProxy'])
})

// Value: protects=a run binds its debugger through the binding's next request when js-debug never answers its first request for the session's inspector proxy (one that reached the session before its target was attached), and the binding leaves no timer and no abort listener behind once it bound, the first request still unanswered; fails_when=the binding waits on the first request for good, connects anywhere but the second answer's proxy, sends a third request, or keeps a timer or an abort listener running for the unanswered request after it bound; why_new=Cycle 0157 /gstack-ship pass 1 (F3-F): a request now stays eligible after its own bound, and the retry that the bound exists for must still reach the attached target; seam=none; no_claim=js-debug's real timing, or that its drop of an early request is the only way a request goes unanswered.
test('a run binds its debugger through its second proxy request when js-debug never answers the first, and leaves no timer or listener behind', async () => {
  // Arrange
  const binding = await bindingWithStandIns(50)
  const { session, requests } = ownedSession((requestNumber) =>
    requestNumber === 1
      ? new Promise(() => {})
      : Promise.resolve(proxyAnswer(requestNumber)),
  )
  const cancellation = new AbortController()
  const timersBefore = referencedTimerCount()

  // Act
  const bound = await bindAsTheRunWaits(
    binding,
    session,
    cancellation.signal,
    5_000,
  )

  // Assert
  assert.equal(bound.identity.processGroup, 4343)
  assert.deepEqual(binding.connections, ['ws://127.0.0.1:9229/proxy-2'])
  assert.deepEqual(requests, ['requestCDPProxy', 'requestCDPProxy'])
  assert.equal(getEventListeners(cancellation.signal, 'abort').length, 0)
  assert.equal(referencedTimerCount(), timersBefore)
})

// Value: protects=a run binds its debugger while js-debug answers each request for the session's inspector proxy only after that request's own bound passed (a busy js-debug: 2.5 s against the 2 s bound): the late answer of the first request binds the session at the binding's next attempt, through one connection; fails_when=an answer that came after its request's bound is dropped, so every attempt ends at its bound, asks again and is answered too late again, and the run never binds within its attach budget (two valid answers and no connection in the outside voice's stub), or the binding connects more than once; why_new=Cycle 0157 /gstack-ship pass 1 (F3-F, Critical): the 2 s bound this cycle added dropped every late answer, for Bun tests, Vitest runs and node-server runs alike; seam=none; no_claim=js-debug's real latency with large source maps, or a real attach's timing.
test('a run binds its debugger when js-debug answers every proxy request only after the request’s own bound', async () => {
  // Arrange
  const binding = await bindingWithStandIns(100)
  const { session, requests } = ownedSession(async (requestNumber) => {
    await delay(125)
    return proxyAnswer(requestNumber)
  })

  // Act
  const outcome = await bindAsTheRunWaits(
    binding,
    session,
    AbortSignal.timeout(5_000),
    2_000,
  ).then(
    (bound) => `bound to process group ${bound.identity.processGroup}`,
    (error: unknown) => String(error),
  )

  // Assert
  assert.equal(outcome, 'bound to process group 4343')
  assert.deepEqual(binding.connections, ['ws://127.0.0.1:9229/proxy-1'])
  assert.deepEqual(requests, ['requestCDPProxy', 'requestCDPProxy'])
})

// Value: protects=a request for the session's inspector proxy that js-debug refuses (an ended session answers its open requests with "canceled") ends the binding's attempt at once with js-debug's own words, so the run's wait asks again or explains the end without waiting out the bound: the attempt settles although its bound never passes; fails_when=the attempt waits the whole bound for a refused request before it gives the same refusal, or its refusal names the combined failure of the eligible requests ("All promises were rejected") instead of js-debug's words; why_changed=Cycle 0157 /gstack-ship pass 2 (C3): the bound ran on the real clock, so an attempt that waited it out before refusing passed too, five seconds late; seam=node:test's faked global setTimeout, on which the attempt's bound starts and which never moves (the wait for the answer runs on the real clock); no_claim=the words a real js-debug or editor gives a refusal.
test('a proxy request that js-debug refuses ends the binding’s attempt at once with js-debug’s own words', async (context) => {
  // Arrange
  const binding = await bindingWithStandIns(5_000)
  const { session, requests } = ownedSession(() =>
    Promise.reject(new Error('canceled')),
  )
  let refusal: string | undefined
  context.mock.timers.enable({ apis: ['setTimeout'] })

  // Act
  void binding
    .bindOwnedNodeTestDebugSession(
      session,
      RUN_ID,
      '/repo/packages/app',
      4343,
      AbortSignal.timeout(10_000),
      () => undefined,
    )
    .then(
      () => {
        refusal = 'bound'
      },
      (error: unknown) => {
        refusal = String(error)
      },
    )
  // The attempt's bound started on the faked clock, which never moves; the wait for its answer runs on the real one.
  context.mock.timers.reset()
  const refusalBeforeTheBound = await waitUntil(
    () => refusal,
    'the refused attempt, whose bound never passes',
    2_000,
  )

  // Assert
  assert.equal(refusalBeforeTheBound, 'Error: canceled')
  assert.deepEqual(requests, ['requestCDPProxy'])
  assert.deepEqual(binding.connections, [])
})

// Value: protects=the answer to a proxy request whose bound already passed binds the run's debugger when it arrives while the binding's next request waits (2.1 s against the 2 s bound, the next request asked at 2.05 s): every request already sent stays eligible, and the first valid answer of any of them is the one connected to; fails_when=the next attempt waits on its own request alone, so the earlier answer is dropped and the attempt ends at its bound, or the binding connects to the proxy of a request that has not answered; why_new=Cycle 0157 /gstack-ship pass 1 (F3-F, Critical); seam=none; no_claim=js-debug's real latency, or which request a real js-debug answers first.
test('an earlier proxy request that js-debug answers while the next request waits binds the run’s debugger', async () => {
  // Arrange
  const binding = await bindingWithStandIns(100)
  const answers = [defer<unknown>(), defer<unknown>()]
  const { session, requests } = ownedSession(
    (requestNumber) => answers[requestNumber - 1]!.promise,
  )
  const signal = AbortSignal.timeout(5_000)
  const bind = () =>
    binding.bindOwnedNodeTestDebugSession(
      session,
      RUN_ID,
      '/repo/packages/app',
      4343,
      signal,
      () => undefined,
    )
  const firstRefusal = await bind().then(
    () => 'bound',
    (error: unknown) => String(error),
  )

  // Act
  const secondAttempt = bind()
  await waitUntil(
    () => requests.length === 2,
    'the second proxy request',
    2_000,
    signal,
  )
  answers[0]!.resolve(proxyAnswer(1))
  const outcome = await secondAttempt.then(
    (bound) => `bound to process group ${bound.identity.processGroup}`,
    (error: unknown) => String(error),
  )

  // Assert
  assert.equal(
    firstRefusal,
    'Error: Timed out waiting for owned Node test debugger proxy',
  )
  assert.equal(outcome, 'bound to process group 4343')
  assert.deepEqual(binding.connections, ['ws://127.0.0.1:9229/proxy-1'])
  assert.deepEqual(requests, ['requestCDPProxy', 'requestCDPProxy'])
})

// Value: protects=a server, script or test that starts worker threads runs on under Codebook in Cursor and Devin Desktop, whose js-debug attaches to each thread also when it is told not to, and then crashes Node now and then (SIGSEGV, 2 of 6 drives, Cycle 0214); fails_when=the binding hands the session on without cutting that attachment, or cuts it for a process that is not the run's; seam=the binding's own connection; no_claim=that js-debug forwards the request (tools/drive, extension-server-ts-node)
test('a bound process has its worker threads left alone by the debugger', async () => {
  // Arrange
  const binding = await bindingWithStandIns(1_000)
  const { session } = ownedSession(async (requestNumber) =>
    proxyAnswer(requestNumber),
  )
  // Act
  await binding.bindOwnedNodeTestDebugSession(
    session,
    RUN_ID,
    '/repo/packages/app',
    4343,
    AbortSignal.timeout(5_000),
    () => undefined,
  )
  // Assert
  assert.deepEqual(binding.leftAlone, ['ws://127.0.0.1:9229/proxy-1'])
})
