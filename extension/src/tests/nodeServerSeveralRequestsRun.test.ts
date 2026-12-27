import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { NodeServerRequestContext } from '../nodeServerDebugger'
import type { NodeServerHistorySink } from '../nodeServerHistorySink'
import type { NodeServerResponse } from '../runtime'

import { defer } from './utils/defer'
import {
  readyHarness,
  RESPONSE_200,
  sendRequest,
  until,
  type Harness,
  type HarnessOptions,
} from './utils/nodeServerRunHarness'

const SECOND_REQUEST = [{ method: 'GET', path: '/api/users/8' }] as const

/** What the sender has of a stream while it is open. */
const OPEN_STREAM: NodeServerResponse = {
  status: 200,
  contentType: 'text/event-stream',
  body: 'data: 1\n\n (still open)',
  bodyBytes: 9,
  readCut: true,
  stillOpen: true,
  elapsedMs: 4,
}

/** The answer of a server process whose requests do not pass Codebook's preload: it cannot say whose work a stop is. */
const NO_CONTEXT: NodeServerRequestContext = { kind: 'no-store' }

/** A hit of the first declared stop inside the open window, as the editor's debugger reports it. */
function hitWith(harness: Harness, requestContext: NodeServerRequestContext) {
  return harness.debug.pause({
    declaredStopIndex: 0,
    location: { path: 'src/routes/users.ts', line: 14 },
    inRequestWindowAtStop: harness.debug.requestWindowOpen,
    inSignInAtStop: false,
    requestContext,
  })
}

/** Lets the headers of one request's response arrive while its body stays open. */
function openResponse(harness: Harness, index: number): void {
  const exchange = harness.sender.exchanges[index]
  assert.ok(exchange?.onHead)
  exchange.soFar = OPEN_STREAM
  exchange.onHead({ status: 200, contentType: 'text/event-stream' })
}

// protects=what nobody can prove: with two requests out and no context in the server, a stop names neither as its cause; fails_when=the newest or oldest request is claimed for it; no_claim=a server with the context
test('a stop nobody can tie to one of two open requests names both and claims neither', async () => {
  // Arrange
  const harness = await readyHarness({
    additionalRequests: [...SECOND_REQUEST],
  })
  await sendRequest(harness, 'first')
  await sendRequest(harness, 'second')
  // Act
  hitWith(harness, NO_CONTEXT)
  const view = await until(harness, (current) => current.state === 'paused')
  // Assert
  assert.equal(view.captures[0]?.attribution, 'timing')
  assert.equal(view.captures[0]?.requestNumber, undefined)
  assert.deepEqual(view.captures[0]?.openRequests, [1, 2])
})

// protects=the honest cause between two requests of a run: work whose origin is unknown belongs to no request; fails_when=it counts as the answered request's by timing; no_claim=work whose context names a request (the real-server test)
test('a stop of unknown origin between two requests is held for the learner and not captured', async () => {
  // Arrange
  const harness = await readyHarness({
    additionalRequests: [...SECOND_REQUEST],
  })
  await sendRequest(harness, 'first')
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (current) => current.state === 'responded')
  // Act
  hitWith(harness, NO_CONTEXT)
  const view = await until(
    harness,
    (current) => current.state === 'unattributed',
  )
  // Assert
  assert.deepEqual(view.captures, [])
  assert.equal(harness.debug.retireCount, 0)
})

// protects=a stop that belongs to the second request is passed by the first one's work also when only timing says whose it is; fails_when=it pauses for the first request, or the stop of both open requests is passed; no_claim=the debugger's own resume
test('a stop of the second request is passed while only the first is out, and pauses once both are', async () => {
  // Arrange
  const harness = await readyHarness({
    additionalRequests: [...SECOND_REQUEST],
    afterRequests: [2],
  })
  await sendRequest(harness, 'first')
  // Act
  hitWith(harness, NO_CONTEXT)
  const whileFirstIsOut = harness.run.view()
  await sendRequest(harness, 'second')
  hitWith(harness, NO_CONTEXT)
  const whileBothAreOut = await until(
    harness,
    (current) => current.state === 'paused',
  )
  // Assert
  assert.deepEqual(whileFirstIsOut.stopsHitByOtherRequests, [0])
  assert.deepEqual(whileFirstIsOut.captures, [])
  assert.deepEqual(harness.debug.resumed, [1])
  assert.equal(whileBothAreOut.captures.length, 1)
})

// protects=a stream is reported after two seconds in which the server could run, whatever time the learner spent at a stop; fails_when=a pause counts, so a chat reads half an answer, or the answer waits for the 30 s limit; no_claim=the time of a real server
test('a response that stays open is reported after 2 s of running time, and a pause does not count', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  openResponse(harness, 0)
  harness.clock.advance(1_000)
  const token = harness.debug.hit(0)
  await until(harness, (view) => view.state === 'paused')
  harness.clock.advance(100_000)
  harness.debug.nativeContinue(token)
  // Act
  harness.clock.advance(999)
  const justBefore = harness.run.view()
  harness.clock.advance(1)
  const view = harness.run.view()
  // Assert
  assert.equal(justBefore.state, 'request-in-flight')
  assert.equal(justBefore.response, undefined)
  assert.equal(view.state, 'responded')
  assert.deepEqual(view.response, { ...OPEN_STREAM, heldMs: 100_000 })
})

// protects=the end of the wait for stops of a stream: after 30 s of running time the run retires its stops and the connection stays; fails_when=the stream fails with REQUEST_TIMEOUT, its connection is cut, or a tick keeps pausing the learner for the whole run; no_claim=the learner's own breakpoints
test('a stream past 30 s of running time stays open, keeps its answer and pauses the server no more', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  openResponse(harness, 0)
  // Act
  harness.clock.advance(30_000)
  const overtime = harness.run.view()
  const isConnected = harness.sender.calls[0]?.signal?.aborted === false
  harness.sender.response.resolve(RESPONSE_200)
  const ended = await until(harness, (view) => !view.response?.stillOpen)
  // Assert
  assert.equal(overtime.state, 'responded')
  assert.equal(overtime.requestFailure, undefined)
  assert.equal(isConnected, true)
  assert.equal(harness.debug.requestWindowOpen, false)
  assert.equal(harness.debug.retireCount, 1)
  assert.equal(ended.response?.status, 200)
  assert.equal(ended.response?.body, '{"id":7}')
})

// protects=a stream that breaks after its status was reported; fails_when=the failure says no response came; no_claim=which side closed a real connection
test('a stream whose connection breaks reads request-failed and still names the status it had', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  openResponse(harness, 0)
  harness.clock.advance(2_000)
  // Act
  harness.sender.response.reject(new StudyError('REQUEST_FAILED', 'closed'))
  const view = await until(
    harness,
    (current) => current.state === 'request-failed',
  )
  // Assert
  assert.equal(
    view.requestFailure?.message,
    'The server answered with HTTP 200 and then closed the connection before the response was complete.',
  )
})

// protects=a run whose first request never gets an answer still sends the second, as a question about a lock or a full queue needs; fails_when=one timeout ends the run's requests or retires the stops the second needs; no_claim=a real queue
test('a request without an answer times out alone and the next one still goes out with its stops', async () => {
  // Arrange
  const harness = await readyHarness({
    additionalRequests: [...SECOND_REQUEST],
  })
  await sendRequest(harness, 'first')
  // Act
  harness.clock.advance(30_000)
  const timedOut = harness.run.view()
  await sendRequest(harness, 'second')
  harness.sender.response.resolve(RESPONSE_200)
  const view = await until(harness, (current) => current.state === 'responded')
  // Assert
  assert.equal(timedOut.requestFailure?.code, 'REQUEST_TIMEOUT')
  assert.equal(timedOut.nextRequest?.number, 2)
  assert.deepEqual(
    view.requests?.map(({ state }) => state),
    ['broken', 'ended'],
  )
  assert.deepEqual(
    harness.sender.exchanges.map(({ requestRole }) => requestRole),
    ['declared', 'declared-2'],
  )
  assert.equal(harness.debug.retireCount, 1)
})

// protects=a second request refused before its first byte can be sent again and takes nothing from the first; fails_when=it counts as sent, its number is skipped, or the first request loses its window; no_claim=who held the real connection
test('a refused second request leaves the open first one alone and can be sent again', async () => {
  // Arrange
  const holders = [4242]
  const harness = await readyHarness({
    additionalRequests: [...SECOND_REQUEST],
    connectionHolders: holders,
  })
  await sendRequest(harness, 'first')
  // Act
  holders[0] = 999
  const refusal = await sendRequest(harness, 'second').catch(
    (error: unknown) => error,
  )
  const afterRefusal = harness.run.view()
  holders[0] = 4242
  await sendRequest(harness, 'second')
  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'LISTENER_NOT_OWNED')
  assert.equal(afterRefusal.state, 'request-in-flight')
  assert.equal(afterRefusal.nextRequest?.number, 2)
  assert.equal(harness.debug.requestWindowOpen, true)
  assert.deepEqual(
    harness.run.view().requests?.map(({ state }) => state),
    ['written', 'written'],
  )
})

// protects=a request is never written into a server that stands still: an earlier request reached a stop while the next one's connection was checked; fails_when=the second request goes out while the server is paused, or the stop is given to a request whose first byte had not left; no_claim=the time a real check takes
test('a stop reached while the next connection is checked keeps that request back and belongs to the first', async () => {
  // Arrange
  const gate = defer<void>()
  const options: HarnessOptions = { additionalRequests: [...SECOND_REQUEST] }
  const harness = await readyHarness(options)
  await sendRequest(harness, 'first')
  options.peerCheckGate = gate.promise
  const second = sendRequest(harness, 'second').then(
    () => 'sent',
    (error: StudyError) => error.code,
  )
  const whileChecked = harness.run.view()
  // Act
  hitWith(harness, NO_CONTEXT)
  const paused = await until(harness, (view) => view.state === 'paused')
  gate.resolve()
  const answer = await second
  const after = harness.run.view()
  // Assert
  assert.deepEqual(
    whileChecked.requests?.map(({ state }) => state),
    ['written', 'prepared'],
  )
  assert.equal(paused.captures[0]?.openRequests, undefined)
  assert.equal(paused.captures[0]?.requestNumber, 1)
  assert.equal(answer, 'RUN_NOT_READY')
  assert.equal(harness.sender.bytesWritten, 1)
  assert.equal(after.nextRequest?.number, 2)
  assert.deepEqual(
    after.requests?.map(({ state }) => state),
    ['written', 'not-sent'],
  )
})

// protects=the honest cause while a connection is only being checked: no request is out, so the stop is nobody's; fails_when=the stop is captured as the work of the request whose first byte had not left, or that request goes out into the paused server; no_claim=work whose context names a request
test('a stop of unknown origin while only the next connection is checked is held, and nothing is sent', async () => {
  // Arrange
  const gate = defer<void>()
  const options: HarnessOptions = { additionalRequests: [...SECOND_REQUEST] }
  const harness = await readyHarness(options)
  await sendRequest(harness, 'first')
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.state === 'responded')
  options.peerCheckGate = gate.promise
  const second = sendRequest(harness, 'second').then(
    () => 'sent',
    (error: StudyError) => error.code,
  )
  // Act
  hitWith(harness, NO_CONTEXT)
  const held = await until(harness, (view) => view.state === 'unattributed')
  gate.resolve()
  const answer = await second
  // Assert
  assert.deepEqual(held.captures, [])
  assert.equal(answer, 'LEARNER_PAUSED')
  assert.equal(harness.sender.bytesWritten, 1)
})

// protects=a run goes on after a request whose connection never came about; fails_when=the failed first request holds up the second for good, or it reads as sent; no_claim=why a server refuses a connection
test('a request that failed before its first byte lets the next one go out', async () => {
  // Arrange
  const options: HarnessOptions = {
    additionalRequests: [...SECOND_REQUEST],
    connectFails: new Error('connect ECONNREFUSED 127.0.0.1'),
  }
  const harness = await readyHarness(options)
  // Act
  await sendRequest(harness, 'first')
  const failed = await until(harness, (view) => view.state === 'request-failed')
  options.connectFails = undefined
  await sendRequest(harness, 'second')
  const view = harness.run.view()
  // Assert
  assert.equal(failed.requestFailure?.code, 'REQUEST_FAILED')
  assert.equal(failed.nextRequest?.number, 2)
  assert.equal(harness.sender.bytesWritten, 1)
  assert.deepEqual(
    view.requests?.map(({ state }) => state),
    ['broken', 'written'],
  )
})

// protects=a stream whose server exits is a broken answer, not an open one; fails_when=the end of the run records it as still open; no_claim=the words of the saved replay (the real-server test)
test('a stream whose server exits is not reported as still open', async () => {
  // Arrange
  const harness = await readyHarness({
    additionalRequests: [...SECOND_REQUEST],
  })
  await sendRequest(harness, 'first')
  openResponse(harness, 0)
  harness.clock.advance(2_000)
  const open = harness.run.view()
  // Act
  harness.server.exitNow({ exitCode: 1, signal: null })
  const ended = await until(
    harness,
    (view) => view.requests?.[0]?.state !== 'headers',
  )
  // Assert
  assert.equal(open.requests?.[0]?.state, 'headers')
  assert.equal(open.response?.stillOpen, true)
  assert.equal(ended.requests?.[0]?.state, 'broken')
  assert.equal(ended.response, undefined)
})

// protects=the declared path as the chat and the learner read it; fails_when=a code or token in the query of any declared request stands in the run resource; no_claim=the bytes on the wire, which stay as declared
test('a code in the query of any declared request is masked wherever the run shows it', async () => {
  // Arrange
  const harness = await readyHarness({
    request: { method: 'GET', path: '/first?code=example' },
    additionalRequests: [{ method: 'GET', path: '/next?code=example' }],
  })
  // Act
  const ready = harness.run.view()
  await sendRequest(harness, 'first')
  const sent = harness.run.view()
  // Assert
  assert.equal(JSON.stringify([ready, sent]).includes('example'), false)
  assert.equal(sent.request?.path, '/first?code=[masked]')
  assert.equal(sent.requests?.[1]?.path, '/next?code=[masked]')
  assert.equal(harness.sender.exchanges[0]?.request.path, '/first?code=example')
})

// protects=one plain request keeps the run resource it always had; fails_when=a run without the new fields shows a list of requests or what goes out next; no_claim=the saved format (its own tests)
test('a run with one plain request shows neither a list of requests nor a next one', async () => {
  // Arrange
  const harness = await readyHarness()
  const ready = harness.run.view()
  // Act
  await sendRequest(harness)
  harness.debug.hit(0)
  const paused = await until(harness, (view) => view.state === 'paused')
  // Assert
  assert.equal('nextRequest' in ready, false)
  assert.equal('requests' in paused, false)
  assert.equal('stopsHitByOtherRequests' in paused, false)
  assert.equal('requestNumber' in (paused.captures[0] ?? {}), false)
})

const CART = 'cartValue1234'
/** A value without a known shape, so only the run's own list masks it. */
const OPAQUE_VALUE = 'opaque-value-77'
/** A list whose second request carries what the first one's answer gives. */
const CARRIES_COOKIES = [
  { method: 'GET', path: '/cart', carries: { cookies: true } },
] as const
const CARRIES_TOKEN = [
  {
    method: 'GET',
    path: '/me',
    carries: { token: { request: 1, field: 'token' } },
  },
] as const

/** A history sink that keeps the name of each report, and what each stop held when it was written. */
function namedReports() {
  const reports: string[] = []
  const stops: unknown[] = []
  const sink = new Proxy({} as NodeServerHistorySink, {
    get:
      (_target, name) =>
      (...input: unknown[]): void => {
        reports.push(String(name))
        if (name === 'stop') stops.push(input[3])
      },
  })
  return { sink, reports, stops }
}

// protects=a stop may show the very value a later request carries before the answer says that it is one: nothing of that stretch is saved until it can be masked; fails_when=the stop is written at once, stays unwritten after the answer, or the order changes; no_claim=what the chat reads at that stop
test('a stop before the answer that gives a carried cookie is saved after it, with the value masked', async () => {
  // Arrange
  const { sink, reports, stops } = namedReports()
  const harness = await readyHarness({
    additionalRequests: [...CARRIES_COOKIES],
    history: sink,
    capture: () => ({
      path: 'src/routes/users.ts',
      line: 14,
      sourceHash: 'cited-hash',
      facts: [{ path: 'cartId', mode: 'value', display: CART }],
      unavailable: [],
      snapshot: {
        version: 1,
        frames: [],
        variables: [{ name: 'cartId', value: `'${CART}'`, children: [] }],
        limitations: [],
      },
    }),
  })
  await sendRequest(harness, 'first')
  hitWith(harness, NO_CONTEXT)
  await until(harness, (view) => view.state === 'paused')
  const beforeTheAnswer = [...reports]
  // Act
  harness.sender.exchanges[0]?.onSetCookie?.([`cart=${CART}; Path=/`])
  // Assert
  assert.deepEqual(beforeTheAnswer, [])
  assert.deepEqual(reports, [
    'output',
    'openRequest',
    'markRequestSent',
    'stop',
  ])
  assert.match(JSON.stringify(stops), /"display":"\[masked\]"/)
  assert.equal(JSON.stringify(stops).includes(CART), false)
})

// protects=an answer whose headers repeat the token its body gives (an etag, for example): the headers are reported before anybody knows the token; fails_when=the saved head of that answer holds it; no_claim=a header the run never shows
test('the head of an answer that repeats its own token is saved with the token masked', async () => {
  // Arrange
  const heads: unknown[] = []
  const history = new Proxy({} as NodeServerHistorySink, {
    get:
      (_target, name) =>
      (...input: unknown[]): void => {
        if (name === 'startResponse') heads.push(input[1])
      },
  })
  const harness = await readyHarness({
    additionalRequests: [...CARRIES_TOKEN],
    history,
  })
  await sendRequest(harness, 'first')
  const first = harness.sender.exchanges[0]
  assert.ok(first?.onHead && first.onBody)
  // Act
  first.onSetCookie?.([])
  first.onHead({ status: 200, headers: { etag: `"${OPAQUE_VALUE}"` } })
  first.onBody(Buffer.from(JSON.stringify({ token: OPAQUE_VALUE })))
  // Assert
  assert.deepEqual(heads, [{ status: 200, headers: { etag: '"[masked]"' } }])
})

// protects=output that names a value before anybody knows that it is a secret, such as a log line of the request that makes it; fails_when=the saved output holds it, or the request behind the teaching one no longer lets the history be written; no_claim=a value cut in two by the server's own writes
test('output printed two requests before the answer that gives a token is saved with the token masked', async () => {
  // Arrange
  const saved: unknown[] = []
  const history = new Proxy({} as NodeServerHistorySink, {
    get:
      (_target, name) =>
      (...input: unknown[]): void => {
        if (name === 'output') saved.push(input[2])
      },
  })
  const harness = await readyHarness({
    additionalRequests: [
      { method: 'POST', path: '/login' },
      {
        method: 'GET',
        path: '/me',
        carries: { token: { request: 2, field: 'token' } },
      },
    ],
    history,
  })
  await sendRequest(harness, 'register')
  await harness.emitOutput(`account made with ${OPAQUE_VALUE}\n`)
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.state === 'responded')
  const afterTheFirstAnswer = [...saved]
  await sendRequest(harness, 'login')
  // Act
  harness.sender.exchanges[1]?.onSetCookie?.([])
  harness.sender.exchanges[1]?.onBody?.(
    Buffer.from(JSON.stringify({ token: OPAQUE_VALUE })),
  )
  // Assert
  assert.deepEqual(afterTheFirstAnswer, [])
  assert.ok(saved.includes('account made with [masked]\n'))
  assert.equal(JSON.stringify(saved).includes(OPAQUE_VALUE), false)
})

// protects=a run that is stopped before the answer still saves what it recorded; fails_when=the held stop is lost with the run; no_claim=a value the answer never gave
test('a run stopped before a carried cookie was answered saves the stop it held back', async () => {
  // Arrange
  const { sink, reports } = namedReports()
  const harness = await readyHarness({
    additionalRequests: [...CARRIES_COOKIES],
    history: sink,
  })
  await sendRequest(harness, 'first')
  hitWith(harness, NO_CONTEXT)
  await until(harness, (view) => view.state === 'paused')
  // Act
  await harness.run.stop()
  // Assert
  assert.ok(reports.includes('stop'))
})

// protects=an answer that is read while it arrives shows no token before the run knows it; fails_when=the open body of the request a token comes from is shown, or it stays hidden once the token is known; no_claim=an answer no request takes a token from
test('the open answer a token comes from shows nothing until the token can be masked', async () => {
  // Arrange
  const harness = await readyHarness({ additionalRequests: [...CARRIES_TOKEN] })
  await sendRequest(harness, 'first')
  const first = harness.sender.exchanges[0]
  assert.ok(first?.settledPart && first.onBody)
  const body = `{"token":"${OPAQUE_VALUE}"}\n\n`
  // Act
  first.onSetCookie?.([])
  const whileOpen = first.settledPart(body)
  first.onBody(Buffer.from(body))
  const onceKnown = first.settledPart(body)
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.state === 'responded')
  await sendRequest(harness, 'second')
  // Assert
  assert.equal(whileOpen, '')
  assert.match(onceKnown, /token.*\[masked\]/)
  assert.equal(onceKnown.includes(OPAQUE_VALUE), false)
  assert.deepEqual(
    Object.entries(harness.sender.exchanges[1]?.tokenHeaders ?? {}),
    [['authorization', `Bearer ${OPAQUE_VALUE}`]],
  )
})

// protects=what a server printed before an early request failed is what the learner needs then; fails_when=the output held for a carried cookie is dropped when the answer never comes; no_claim=a run that signs in, whose output may hold a session
test('output held for a carried cookie is shown when the request fails without an answer', async () => {
  // Arrange
  const harness = await readyHarness({
    additionalRequests: [...CARRIES_COOKIES],
  })
  await sendRequest(harness, 'first')
  // Act
  harness.clock.advance(30_000)
  const view = harness.run.view()
  // Assert
  assert.equal(view.requestFailure?.code, 'REQUEST_TIMEOUT')
  assert.equal(harness.server.releasedHeld, 1)
  assert.equal(harness.server.droppedHeld, 0)
  assert.equal(view.nextRequest?.waitsForRequest, undefined)
})

// protects=a list never blocks itself: a long poll that waits for the next request does not hold that request back once one answer is there; fails_when=a request that carries cookies waits for every earlier answer; no_claim=which answer set the cookie
test('a request that carries cookies goes out while a later-sent long poll still waits', async () => {
  // Arrange
  const harness = await readyHarness({
    additionalRequests: [
      { method: 'GET', path: '/poll' },
      { method: 'POST', path: '/message', carries: { cookies: true } },
    ],
  })
  await sendRequest(harness, 'first')
  const beforeAnyAnswer = harness.run.view().nextRequest
  openResponse(harness, 0)
  harness.sender.exchanges[0]?.onSetCookie?.([`cart=${CART}; Path=/`])
  await sendRequest(harness, 'poll')
  // Act
  const besideThePoll = harness.run.view().nextRequest
  await sendRequest(harness, 'message')
  // Assert
  assert.equal(beforeAnyAnswer?.waitsForRequest, undefined)
  assert.equal(besideThePoll?.waitsForRequest, undefined)
  assert.equal(harness.sender.exchanges[2]?.cookie, `cart=${CART}`)
})

// protects=a sign-in among the declared requests: a request that carries the session waits for the login that sets it, and the chat reads for which one; fails_when=it goes out as soon as any earlier answer is there, and the chat explains a client that was never signed in; no_claim=a login that sets no cookie
test('a request that carries cookies waits for the login that is still under way', async () => {
  // Arrange
  const harness = await readyHarness({
    additionalRequests: [
      { method: 'POST', path: '/login' },
      { method: 'GET', path: '/me', carries: { cookies: true } },
    ],
  })
  await sendRequest(harness, 'home')
  harness.sender.exchanges[0]?.onSetCookie?.([])
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.state === 'responded')
  await sendRequest(harness, 'login')
  // Act
  const whileSigningIn = harness.run.view().nextRequest
  const early = await harness.run
    .sendRequest('me')
    .catch((error: StudyError) => error.code)
  harness.sender.exchanges[1]?.onSetCookie?.([`sid=${CART}; Path=/`])
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.state === 'responded')
  const onceSignedIn = harness.run.view().nextRequest
  await sendRequest(harness, 'me')
  // Assert
  assert.equal(whileSigningIn?.waitsForRequest, 2)
  assert.equal(early, 'RUN_NOT_READY')
  assert.equal(onceSignedIn?.waitsForRequest, undefined)
  assert.equal(harness.sender.exchanges[2]?.cookie, `sid=${CART}`)
})

// protects=a long poll behind a session: the poll and the message that ends it both carry the cookie, and the message names the login as the answer it needs; fails_when=the message waits for the poll, which waits for the message; no_claim=a message that carries every cookie, which waits
test('a request that names the login goes out beside a long poll that carries the session too', async () => {
  // Arrange
  const harness = await readyHarness({
    request: { method: 'POST', path: '/login' },
    additionalRequests: [
      { method: 'GET', path: '/poll', carries: { cookies: true } },
      { method: 'POST', path: '/message', carries: { cookies: 1 } },
    ],
  })
  await sendRequest(harness, 'login')
  const besideTheLogin = harness.run.view().nextRequest
  harness.sender.exchanges[0]?.onSetCookie?.([`sid=${CART}; Path=/`])
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.state === 'responded')
  await sendRequest(harness, 'poll')
  // Act
  const besideThePoll = harness.run.view().nextRequest
  await sendRequest(harness, 'message')
  // Assert
  assert.equal(besideTheLogin?.waitsForRequest, 1)
  assert.equal(besideThePoll?.waitsForRequest, undefined)
  assert.equal(harness.sender.exchanges[2]?.cookie, `sid=${CART}`)
})

// protects=the session of the run when a request in between goes out as another client: a server gives that one a guest session of its own; fails_when=the later requests carry the guest's session, and the chat explains a sign-in that was lost; no_claim=a server that ends the first session itself
test('the session another client is given does not take the place of the one the login set', async () => {
  // Arrange
  const harness = await readyHarness({
    request: { method: 'POST', path: '/login' },
    additionalRequests: [
      { method: 'GET', path: '/me' },
      { method: 'GET', path: '/me', carries: { cookies: true } },
    ],
  })
  await sendRequest(harness, 'login')
  harness.sender.exchanges[0]?.onSetCookie?.(['sid=loginSession77; Path=/'])
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.state === 'responded')
  await sendRequest(harness, 'guest')
  harness.sender.exchanges[1]?.onSetCookie?.(['sid=guestSession88; Path=/'])
  harness.sender.response.resolve({
    ...RESPONSE_200,
    body: harness.sender.exchanges[1]?.sanitize?.('sid=guestSession88') ?? '',
  })
  await until(harness, (view) => view.requests?.[1]?.state === 'ended')
  const guestAnswer = harness.run.view().response?.body
  // Act
  await sendRequest(harness, 'me')
  // Assert
  assert.deepEqual(
    harness.sender.exchanges.map(({ cookie }) => cookie),
    [undefined, undefined, 'sid=loginSession77'],
  )
  assert.equal(guestAnswer, 'sid=[masked]')
})

// protects=an answer that holds two tokens, such as an access and a CSRF token: each request sends the one it names; fails_when=both send the property the first request named, so one goes out in the wrong header; no_claim=tokens of two answers
test('two requests that name different properties of one answer each send their own token', async () => {
  // Arrange
  const harness = await readyHarness({
    additionalRequests: [
      {
        method: 'POST',
        path: '/order',
        carries: {
          token: { request: 1, field: 'csrfToken', header: 'x-csrf-token' },
        },
      },
      {
        method: 'GET',
        path: '/me',
        carries: { token: { request: 1, field: 'data.accessToken' } },
      },
    ],
  })
  await sendRequest(harness, 'login')
  harness.sender.exchanges[0]?.onBody?.(
    Buffer.from(
      '{"csrfToken":"csrf-value-11","data":{"accessToken":"access-value-22"}}',
    ),
  )
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.state === 'responded')
  // Act
  await sendRequest(harness, 'order')
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.requests?.[1]?.state === 'ended')
  await sendRequest(harness, 'me')
  // Assert
  assert.deepEqual(
    harness.sender.exchanges.map(({ tokenHeaders }) => tokenHeaders),
    [
      undefined,
      { 'x-csrf-token': 'csrf-value-11' },
      { authorization: 'Bearer access-value-22' },
    ],
  )
})

// protects=what a stream said before the next request went out, which the chat has read already; fails_when=it vanishes while another answer is awaited, or text that arrives meanwhile is shown before that answer said which value to mask; no_claim=the body the saved replay holds (nodeServerSeveralRequests.test.ts)
test('an open stream keeps what it showed while another answer is awaited, and holds back what arrives then', async () => {
  // Arrange
  const harness = await readyHarness({
    additionalRequests: [
      { method: 'POST', path: '/cart' },
      { method: 'GET', path: '/cart', carries: { cookies: true } },
    ],
  })
  await sendRequest(harness, 'stream')
  const stream = harness.sender.exchanges[0]
  assert.ok(stream?.settledPart)
  stream.onSetCookie?.([])
  openResponse(harness, 0)
  const before = stream.settledPart('data: 1\n\n')
  await sendRequest(harness, 'cart')
  // Act
  const meanwhile = stream.settledPart(`data: 1\n\ndata: cart ${CART}\n\n`)
  harness.sender.exchanges[1]?.onSetCookie?.([`cart=${CART}; Path=/`])
  const afterwards = stream.settledPart(`data: 1\n\ndata: cart ${CART}\n\n`)
  // Assert
  assert.equal(before, 'data: 1\n\n')
  assert.equal(meanwhile, 'data: 1\n\n')
  assert.equal(afterwards, 'data: 1\n\ndata: cart [masked]\n\n')
})

// protects=the order and the times of a saved run whose history waited for an answer: an answer that came while a stop was being read stands behind that stop and before the next one; fails_when=a later stop is saved before the answer, or the answer takes the later stop's time; no_claim=how long the debugger reads a stop
test('an answer that arrived while a stop was read is saved between that stop and the next one, at its own time', async () => {
  // Arrange
  const written: [string, number][] = []
  const history = new Proxy({} as NodeServerHistorySink, {
    get:
      (_target, name) =>
      (elapsedMs: number): void => {
        written.push([String(name), elapsedMs])
      },
  })
  const harness = await readyHarness({
    additionalRequests: [...SECOND_REQUEST, ...CARRIES_COOKIES],
    history,
  })
  let elapsedMs = 10
  harness.server.elapsedMs = () => elapsedMs
  await sendRequest(harness, 'first')
  const read = defer<void>()
  harness.debug.captureGate = read.promise
  hitWith(harness, NO_CONTEXT)
  elapsedMs = 60
  harness.sender.exchanges[0]?.onHead?.({ status: 200 })
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.requests?.[0]?.state === 'ended')
  read.resolve()
  const paused = await until(harness, (view) => view.state === 'paused')
  await harness.run.continue(paused.pause!)
  // The server ran on for seconds: everything the first stop started has settled.
  await new Promise((resolve) => setImmediate(resolve))
  elapsedMs = 5_000
  hitWith(harness, {
    kind: 'read',
    context: 'run-1/declared',
    seen: ['run-1/declared'],
  })
  await until(harness, (view) => view.pause?.generation === 2)
  // Act
  await harness.run.stop()
  // Assert
  assert.deepEqual(
    written.filter(([name]) => name !== 'output'),
    [
      ['openRequest', 10],
      ['markRequestSent', 10],
      ['stop', 60],
      ['startResponse', 60],
      ['response', 60],
      // The answer came while the stop still stood, so the end of the hold is behind it.
      ['stopHeld', 60],
      ['stop', 5_000],
      ['stopHeld', 5_000],
    ],
  )
})

// protects=a second request never overtakes the sign-in: it waits until the first declared one left; fails_when=it goes out while the sign-in is under way, or the first request reads as sent then; no_claim=the password box
test('no further request goes out while the sign-in is under way', async () => {
  // Arrange
  const harness = await readyHarness({
    additionalRequests: [...SECOND_REQUEST],
    signIn: {
      path: '/login',
      fields: { email: 'learner@example.test' },
      secretField: 'password',
      secret: 'ask-learner',
    },
  })
  await harness.run.sendRequest('first', { secret: 'learner-password' })
  // Act
  const whileSigningIn = harness.run.view()
  const early = await harness.run
    .sendRequest('second')
    .catch((error: StudyError) => error.code)
  // Assert
  assert.equal(whileSigningIn.signIn?.state, 'signing-in')
  assert.deepEqual(
    whileSigningIn.requests?.map(({ state }) => state),
    ['not-sent', 'not-sent'],
  )
  assert.equal(whileSigningIn.nextRequest?.waitsForRequest, 1)
  assert.equal(early, 'RUN_NOT_READY')
  assert.equal(harness.sender.exchanges.length, 1)
})

// protects=a token stands in the body, so its headers alone let no request go; fails_when=the request goes out once the status is there and fails for want of the token; no_claim=how long a body takes
test('a request that carries a token waits until the answer that holds it is whole', async () => {
  // Arrange
  const harness = await readyHarness({ additionalRequests: [...CARRIES_TOKEN] })
  await sendRequest(harness, 'first')
  openResponse(harness, 0)
  // Act
  const withHeadersOnly = harness.run.view().nextRequest
  const early = await harness.run
    .sendRequest('second')
    .catch((error: StudyError) => error.code)
  // Assert
  assert.equal(withHeadersOnly?.waitsForRequest, 1)
  assert.equal(early, 'RUN_NOT_READY')
  assert.equal(harness.sender.exchanges.length, 1)
})

// protects=a cookie goes where a browser would send it: below the folder of the request that set it; fails_when=it goes along to every path, or to none; no_claim=a cookie that names its own path
test('a cookie without a path of its own goes only below the path of the request that set it', async () => {
  // Arrange
  const harness = await readyHarness({
    request: { method: 'POST', path: '/cart/items' },
    additionalRequests: [
      { method: 'GET', path: '/cart/list', carries: { cookies: true } },
      { method: 'GET', path: '/profile', carries: { cookies: true } },
    ],
  })
  await sendRequest(harness, 'first')
  harness.sender.exchanges[0]?.onSetCookie?.([`cart=${CART}`])
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.state === 'responded')
  // Act
  await sendRequest(harness, 'second')
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.requests?.[1]?.state === 'ended')
  await sendRequest(harness, 'third')
  // Assert
  assert.deepEqual(
    harness.sender.exchanges.map(({ cookie }) => cookie),
    [undefined, `cart=${CART}`, undefined],
  )
  assert.equal(harness.run.view().request?.carried, undefined)
})
