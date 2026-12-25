import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { NodeServerRequestContext } from '../nodeServerDebugger'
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
  assert.deepEqual(view.response, OPEN_STREAM)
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
