import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type { NodeServerRuntime, NodeServerView } from '../runtime'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import {
  describeServerAnswers,
  describeServerReplayRow,
  describeServerStepAction,
} from '../utils/describeNodeServerReplay'
import { presentServerHistory } from '../utils/presentServerHistory'
import { projectNodeHistoryTimeline } from '../utils/projectNodeHistoryTimeline'

import { untilView } from './utils/realNodeServerDependencies'
import { viewAt } from './utils/serverReplayModelOf'
import { severalRequestsRun } from './utils/severalRequestsRun'

/** How long one real-process test may run, its server's start, a stream's settle time and the stop included. */
const PROCESS_TEST_TIMEOUT_MS = 60_000

/** Continues the pause the run stands at, once it stands at one. */
async function continueNextPause(
  run: NodeServerRuntime,
): Promise<NodeServerView> {
  const paused = await untilView(run, (view) => view.state === 'paused')
  assert.ok(paused.pause)
  await run.continue(paused.pause)
  return paused
}

/** Sends a request of the fixture that the run itself does not declare, to read what the server received. */
async function received(port: number): Promise<string[]> {
  const answer = await fetch(`http://127.0.0.1:${port}/received`)
  const body = (await answer.json()) as { received: string[] }
  return body.received
}

/** Runs one stream request until the run reports its answer. */
async function openStream(
  t: TestContext,
  options: Pick<
    Parameters<typeof severalRequestsRun>[1],
    'additionalRequests' | 'env' | 'stops'
  >,
) {
  const started = await severalRequestsRun(t, {
    request: { method: 'GET', path: '/stream' },
    ...options,
  })
  await started.run.prepare()
  await started.run.sendRequest('first')
  return started
}

// protects=the request a question about Accept-Language needs; fails_when=the declared header does not reach the handler, the answer's language is not shown, a cookie is, or the saved replay loses either; no_claim=the editor's debugger
test(
  'a declared Accept-Language reaches the handler, and the replay shows it with the language of the answer',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await severalRequestsRun(t, {
      request: {
        method: 'GET',
        path: '/language',
        headers: { 'accept-language': 'xx, yy;q=0.5' },
      },
      stops: [{ at: 'language' }],
    })
    await run.prepare()
    const next = run.view().nextRequest

    // Act
    await run.sendRequest('first')
    await continueNextPause(run)
    const answered = await untilView(run, (view) => view.state === 'responded')
    const { history, summary } = await sealAndRead()

    // Assert
    assert.deepEqual(next, {
      number: 1,
      of: 1,
      method: 'GET',
      path: '/language',
      headers: { 'accept-language': 'xx, yy;q=0.5' },
      bodyBytes: 0,
    })
    assert.equal(answered.captures[0]?.facts['value:header'], 'xx, yy;q=0.5')
    assert.equal(answered.response?.body, 'hello in en')
    assert.deepEqual(answered.response?.headers, { 'content-language': 'en' })
    assert.equal(history.header.formatVersion, 8)
    assert.equal(summary?.captureComplete, true)
    const { model } = presentServerHistory(history, summary)
    const response = model.events.at(-1)
    assert.ok(response)
    const shown = viewAt(model, response.sequence)
    assert.equal(
      shown.request?.claim,
      'Request sent by Codebook · accept-language: xx, yy;q=0.5',
    )
    assert.equal(shown.response?.note, 'content-language: en')
  },
)

// protects=the full state of a server that counts open streams; fails_when=the variable does not reach the process, the second request waits for the first or closes it, a stop names the wrong request, or the replay drops the open stream, a tick or the request a step opens; no_claim=the editor's debugger
test(
  'a second request meets the full server while the first stream is still open, and each stop names its own request',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await openStream(t, {
      env: { STREAM_LIMIT: '1' },
      additionalRequests: [{ method: 'GET', path: '/stream' }],
      stops: [{ at: 'stream' }],
    })
    await continueNextPause(run)
    const first = await untilView(run, (view) => view.state === 'responded')

    // Act
    await run.sendRequest('second')
    await continueNextPause(run)
    const second = await untilView(run, (view) => view.state === 'responded')
    const { history, summary } = await sealAndRead()

    // Assert
    assert.equal(first.response?.status, 200)
    assert.equal(first.response?.stillOpen, true)
    assert.equal(first.response?.body, 'data: welcome\n\n (still open)')
    assert.equal(first.nextRequest?.number, 2)
    assert.equal(second.response?.status, 503)
    assert.deepEqual(second.response?.headers, { 'retry-after': '5' })
    assert.deepEqual(
      second.requests?.map(({ number, state }) => [number, state]),
      [
        [1, 'headers'],
        [2, 'ended'],
      ],
    )
    assert.deepEqual(
      second.captures.map(({ requestNumber, attribution, facts }) => [
        requestNumber,
        attribution,
        facts['value:openCount'],
      ]),
      [
        [1, 'request', '0'],
        [2, 'request', '1'],
      ],
    )
    assert.equal(history.status, 'complete')
    assert.ok(summary)
    assert.match(
      describeServerReplayRow(summary),
      /Server replay · GET \/stream → 200, still open · GET \/stream → 503 · /,
    )
    const replay = presentServerHistory(history, summary)
    const { model } = replay
    const secondStop = model.events.findLast((event) => event.type === 'stop')
    assert.ok(secondStop)
    // The timeline has a tick for the stop of each request, and a step that opens one names its request.
    const timeline = projectNodeHistoryTimeline(replay.history, model.endedAtMs)
    assert.deepEqual(
      timeline?.recordedPoints,
      model.events
        .filter((event) => event.type === 'stop')
        .map(({ elapsedMs }) => elapsedMs),
    )
    assert.equal(timeline?.recordedPoints.length, 2)
    assert.match(
      describeServerStepAction(secondStop, model),
      /^Inspect Stop 1 · hit 2 · request 2 · /,
    )
    const atSecondStop = viewAt(model, secondStop.sequence)
    assert.equal(atSecondStop.request?.line, 'GET /stream · request 2 of 2')
    assert.equal(
      atSecondStop.request?.claim,
      'Request sent by Codebook · request 1 still open',
    )
    assert.match(atSecondStop.name, /GET \/stream and 1 more · STREAM_LIMIT=1$/)
  },
)

// protects=the native run of a live stream that ended with REQUEST_TIMEOUT and recorded no status; fails_when=a plain declaration's stream is reported as a failure, waits for the 30 s limit, or needs a format an older Codebook does not read; no_claim=the time a given stream takes
test(
  'one plain request to a stream is answered with its status while it is open, and is saved in the format every version reads',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await openStream(t, {
      stops: [{ at: 'stream' }],
    })

    // Act
    await continueNextPause(run)
    const answered = await untilView(
      run,
      (view) => view.state === 'responded' || view.state === 'request-failed',
    )
    const { history, summary } = await sealAndRead()

    // Assert
    assert.equal(answered.state, 'responded')
    assert.equal(answered.response?.status, 200)
    assert.equal(answered.response?.contentType, 'text/event-stream')
    assert.equal(answered.response?.stillOpen, true)
    assert.equal('requests' in answered, false)
    assert.equal(history.header.formatVersion, 2)
    assert.equal(history.status, 'complete')
    const response = history.entries.find((entry) => entry.type === 'response')
    assert.ok(response)
    const {
      sequence,
      elapsedMs: _elapsedMs,
      requestDurationMs: _requestDurationMs,
      ...recorded
    } = response
    assert.deepEqual(recorded, {
      type: 'response',
      status: 200,
      contentType: 'text/event-stream',
      body: 'data: welcome\n\n (still open)',
      bodyBytes: 15,
      readCut: true,
      location: null,
    })
    const { model } = presentServerHistory(history, summary)
    assert.equal(
      viewAt(model, sequence).response?.state,
      'Response 200 · text/event-stream · still open',
    )
  },
)

// protects=how a message reaches another client: the stream of the first request shows what the second one caused; fails_when=an open response is frozen when it is first shown; no_claim=when a given event arrived
test(
  'a message the second request posts arrives in the open stream of the first',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await openStream(t, {
      additionalRequests: [
        {
          method: 'POST',
          path: '/message',
          contentType: 'text/plain',
          body: 'hello both',
        },
      ],
      stops: [{ at: 'message', afterRequest: 2 }],
    })
    await untilView(run, (view) => view.state === 'responded')

    // Act
    await run.sendRequest('second')
    await continueNextPause(run)
    await untilView(run, (view) => view.requests?.[1]?.state === 'ended')
    // The stream's event travels on another connection than the second answer.
    await waitUntil(
      () => run.view().requests?.[0]?.response?.bodyBytes === 33,
      'the message to arrive in the open stream',
      5_000,
    )
    const { history } = await sealAndRead()

    // Assert
    const stream = history.entries.find(
      (entry) => entry.type === 'response' && entry.requestNumber === 1,
    )
    assert.ok(stream?.type === 'response')
    assert.equal(
      stream.body,
      'data: welcome\n\ndata: hello both\n\n (still open)',
    )
  },
)

// protects=a stop that belongs to one request; fails_when=the other request's work pauses there, or its own does not; no_claim=stops whose request nobody can tell
test(
  'a stop of the second request lets the first one pass and is listed as passed',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run } = await openStream(t, {
      additionalRequests: [{ method: 'GET', path: '/stream' }],
      stops: [{ at: 'stream', afterRequest: 2 }],
    })

    // Act
    const first = await untilView(run, (view) => view.state === 'responded')
    await run.sendRequest('second')
    const second = await continueNextPause(run)

    // Assert
    assert.deepEqual(first.stopsHitByOtherRequests, [0])
    assert.deepEqual(first.captures, [])
    assert.equal(second.captures[0]?.requestNumber, 2)
  },
)

// protects=the honest cause of work that goes on after an answer: it is the first request's although no request is out; fails_when=it is held as nobody's and the learner has to free the server, or it counts as the next request's; no_claim=work a server starts outside every request
test(
  'work the first request left behind pauses as its own between two requests',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await severalRequestsRun(t, {
      request: { method: 'GET', path: '/late' },
      additionalRequests: [{ method: 'GET', path: '/language' }],
      stops: [{ at: 'late' }],
    })
    await run.prepare()

    // Act
    await run.sendRequest('first')
    const late = await continueNextPause(run)
    await run.sendRequest('second')
    await untilView(run, (view) => view.requests?.[1]?.state === 'ended')
    const { history } = await sealAndRead()

    // Assert
    assert.equal(late.requests?.[0]?.state, 'ended')
    assert.equal(late.captures[0]?.requestNumber, 1)
    assert.equal(late.captures[0]?.attribution, 'request')
    assert.equal(history.status, 'complete')
  },
)

// protects=the saved story of a stream whose server dies; fails_when=the replay says the stream was still open at the end, or loses the status it had; no_claim=the exit's own words
test(
  'a stream that breaks because the server dies is saved as broken, with the status it had until then',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await openStream(t, {
      additionalRequests: [{ method: 'GET', path: '/die' }],
      stops: [{ at: 'message' }],
    })
    await untilView(run, (view) => view.state === 'responded')

    // Act
    // A refused send would leave the server alive: it must read as that, not as a stream that did not break.
    const send = await run.sendRequest('second').then(
      () => 'sent',
      (error: { code: string }) => error.code,
    )
    assert.equal(send, 'sent')
    await waitUntil(
      () => run.view().requests?.[0]?.state === 'broken',
      'the stream to break',
      10_000,
    )
    const { history, summary } = await sealAndRead()

    // Assert
    assert.deepEqual(
      summary?.requests?.map(({ answer }) => answer),
      ['REQUEST_FAILED', 'no response'],
    )
    const { model } = presentServerHistory(history, summary)
    const second = model.events.findLast((event) => event.type === 'request')
    assert.ok(second)
    const atSecond = viewAt(model, second.sequence)
    assert.equal(
      atSecond.request?.claim,
      'Request opened by Codebook; not sent yet at this moment.',
    )
    const first = model.attempts[0]
    assert.deepEqual(
      first?.states.map(({ state }) => state),
      ['prepared', 'written', 'headers', 'broken'],
    )
    assert.equal(first?.head?.status, 200)
  },
)

// protects=a list whose server ends before its last request: the learner reads which one was never sent and why; fails_when=the row, the status line or the pane says only that it has no response, or the advice is to send it before the stop; no_claim=why the server ended
test(
  'a request that was never sent because the server ended says so in the row, the status line and the pane',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await severalRequestsRun(t, {
      request: { method: 'GET', path: '/language' },
      additionalRequests: [
        { method: 'GET', path: '/die' },
        { method: 'GET', path: '/language' },
      ],
      stops: [{ at: 'language' }],
    })
    await run.prepare()
    await run.sendRequest('first')
    await continueNextPause(run)
    await untilView(run, (view) => view.state === 'responded')

    // Act
    await run.sendRequest('second')
    await untilView(run, (view) => view.state === 'stopped')
    const { history, summary } = await sealAndRead('closed')

    // Assert
    const unsent =
      'Request 3 (GET /language) was not sent: the server exited (signal SIGKILL) first.'
    assert.ok(summary)
    assert.deepEqual(
      summary.captureMissing.map(({ code, text }) => [code, text]),
      [
        [
          'SERVER_HISTORY_NO_RESPONSE_EXITED',
          'Request 2 (GET /die): No response was recorded: the server exited (signal SIGKILL) before it answered.',
        ],
        ['SERVER_HISTORY_NO_RESPONSE_EXITED', unsent],
      ],
    )
    assert.match(
      describeServerReplayRow(summary),
      /GET \/language → not sent .*the server exited \(signal SIGKILL\)/,
    )
    const { model, requestReasons } = presentServerHistory(history, summary)
    assert.equal(
      describeServerAnswers(model),
      'Request 1: Response 200; request 2: No response recorded; request 3: not sent, the server exited (signal SIGKILL)',
    )
    const last = model.events.at(-1)
    assert.ok(last)
    assert.equal(
      viewAt(model, last.sequence, undefined, requestReasons).end,
      `Recording ended before the server answered. ${unsent}`,
    )
  },
)

// protects=what a stream had sent, in a run that is stopped while another answer is awaited for a cookie; fails_when=the saved body is only a count of bytes, although the chat read the text before; no_claim=a run that signs in, which keeps what was shown before the wait
test(
  'a stream is saved with what it sent when the run stops while another request waits for its answer',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await openStream(t, {
      additionalRequests: [
        { method: 'GET', path: '/silent' },
        { method: 'GET', path: '/language', carries: { cookies: true } },
      ],
      stops: [{ at: 'message' }],
    })
    await untilView(run, (view) => view.state === 'responded')
    await run.sendRequest('second')
    await untilView(run, (view) => view.requests?.[1]?.state === 'written')

    // Act
    const { history } = await sealAndRead()

    // Assert
    const saved = history.entries.find((entry) => entry.type === 'response')
    assert.equal(
      saved?.type === 'response' && saved.body,
      'data: welcome\n\n (still open)',
    )
  },
)

// protects=a credential that arrives in two parts: the first part never stands alone, live or in the saved history; fails_when=the shown part of an open body ends inside it, also when the run is stopped there; no_claim=a secret without a known shape or value
test(
  'an open stream that stops in the middle of a credential shows nothing of it, live and saved',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await severalRequestsRun(t, {
      request: { method: 'GET', path: '/stream/split' },
      stops: [{ at: 'message' }],
    })
    await run.prepare()
    await run.sendRequest('first')

    // Act
    const open = await untilView(
      run,
      (view) => (view.response?.bodyBytes ?? 0) > 20,
    )
    const { history } = await sealAndRead()

    // Assert
    const saved = history.entries.find((entry) => entry.type === 'response')
    assert.ok(saved?.type === 'response')
    for (const body of [open.response?.body, saved.body])
      assert.equal(
        body,
        'data: welcome\n\ndata:  … at least 15 more bytes (still open)',
      )
  },
)

// protects=that nothing is sent twice or into a server that stands still; fails_when=a request goes out while the server is paused, a repeat or a third call sends another one, or the server receives one twice; no_claim=the learner's own clients
test(
  'each declared request reaches the server once: none while it stands at a stop, none after the last',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, port } = await openStream(t, {
      additionalRequests: [{ method: 'GET', path: '/stream' }],
      stops: [{ at: 'stream' }],
    })
    await untilView(run, (view) => view.state === 'paused')

    // Act
    const whilePaused = await run
      .sendRequest('second')
      .catch((error: { code: string }) => error.code)
    await continueNextPause(run)
    await untilView(run, (view) => view.state === 'responded')
    await run.sendRequest('second')
    await continueNextPause(run)
    await untilView(run, (view) => view.state === 'responded')
    const afterTheLast = await run
      .sendRequest('third')
      .catch((error: { code: string }) => error.code)

    // Assert
    assert.equal(whilePaused, 'RUN_NOT_READY')
    assert.equal(afterTheLast, 'REQUEST_ALREADY_SENT')
    assert.deepEqual(await received(port), ['streamed', 'streamed'])
  },
)
