import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { presentServerHistory } from '../utils/presentServerHistory'

import { untilView } from './utils/realNodeServerDependencies'
import { viewAt } from './utils/serverReplayModelOf'
import { severalRequestsRun } from './utils/severalRequestsRun'

const PROCESS_TEST_TIMEOUT_MS = 60_000

// protects=the application's own answer while its stops are recorded, against a real process whose request may last 2 s: rename an activity that does not exist answered 500 TIMEOUT only because two stops held it (native run of 2026-12-26); fails_when=a recorded stop waits for the chat, the run reads paused, or a value, its place or its order is missing in the run or in the saved replay; no_claim=the editor's own debugger, whose stand-in here is a direct inspector connection
test(
  'a request with a limit of its own gives its real answer when its three stops are recorded, and the replay holds their values',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await severalRequestsRun(t, {
      server: 'limitedServer',
      limitMs: 2_000,
      request: { method: 'GET', path: '/order' },
      stops: [
        { at: 'pen', hold: 'record' },
        { at: 'paper', hold: 'record' },
        { at: 'total', hold: 'record' },
      ],
    })
    const states = new Set<string>()
    run.onDidChange(() => states.add(run.view().state))
    await run.prepare()

    // Act
    await run.sendRequest('key-1')
    const answered = await untilView(
      run,
      // The debugger may confirm that the server went on a moment after its answer arrived.
      (view) =>
        view.state === 'request-failed' ||
        (view.state === 'responded' &&
          view.recordedStops?.at(-1)?.heldMs !== undefined),
    )
    const { history, summary } = await sealAndRead()

    // Assert
    assert.equal(answered.response?.status, 200)
    assert.equal(answered.response?.body, '{"total":8}')
    assert.equal(answered.response?.heldNotice, undefined)
    assert.equal(states.has('paused'), false)
    assert.deepEqual(
      answered.recordedStops?.map(({ stopNumber, facts }) => [
        stopNumber,
        facts,
      ]),
      [
        [1, { 'value:pen': '3' }],
        [2, { 'value:paper': '5' }],
        [3, { 'value:total': '8' }],
      ],
    )
    assert.deepEqual(
      history.entries.flatMap((entry) => {
        if (entry.type === 'stop') return [Object.values(entry.facts)[0]]
        return entry.type === 'stop-held' ? [entry.until] : []
      }),
      ['3', 'went-on', '5', 'went-on', '8', 'went-on'],
    )
    assert.equal(history.status, 'complete')
    assert.equal(summary?.captureComplete, true)
  },
)

// protects=the reason a failure of the stops' own making is not taken for the application's: the run, its history and its replay say how long the stops held the request, and what lets it run on; fails_when=the sentence is missing, names another time than the run measured, or names a cause; no_claim=how a chat words it
test(
  'the same request with stops that hold ends as the application own failure, and the run and the replay say how long they held it',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await severalRequestsRun(t, {
      server: 'limitedServer',
      limitMs: 2_000,
      request: { method: 'GET', path: '/order' },
      stops: [{ at: 'pen' }],
    })
    await run.prepare()
    await run.sendRequest('key-1')
    const paused = await untilView(run, (view) => view.state === 'paused')
    const pausedAtMs = performance.now()

    // Act: the chat takes longer to explain the stop than the request may last.
    await waitUntil(
      () => performance.now() - pausedAtMs > 3_000,
      'a stop held for longer than 3 s',
      10_000,
    )
    assert.ok(paused.pause)
    await run.continue(paused.pause)
    const answered = await untilView(run, (view) => view.state === 'responded')
    const { history, summary } = await sealAndRead()

    // Assert
    const { response } = answered
    assert.equal(response?.status, 500)
    assert.equal(response?.body, '{"error":"TIMEOUT"}')
    assert.ok(response.heldMs)
    assert.ok(response.heldMs >= 3_000 && response.heldMs <= response.elapsedMs)
    const seconds = (response.heldMs / 1_000).toFixed(1)
    assert.equal(
      response.heldNotice,
      `Stops held the server for ${seconds} s of this request, and the application's own limits (timeouts, deadlines) went on meanwhile; Codebook cannot tell whether that changed the outcome. A stop with hold: "record" is recorded and lets the server run on.`,
    )
    const recorded = history.entries.find((entry) => entry.type === 'response')
    assert.equal(recorded?.heldMs, response.heldMs)
    assert.ok(summary)
    const { model } = presentServerHistory(history, summary)
    const last = model.events.at(-1)
    assert.ok(last)
    assert.equal(
      viewAt(model, last.sequence).response?.note,
      `Stops held the server for ${seconds} s of this request, and the application's own limits (timeouts, deadlines) went on meanwhile; Codebook cannot tell whether that changed the outcome.`,
    )
  },
)
