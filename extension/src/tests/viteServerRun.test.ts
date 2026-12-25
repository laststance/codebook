import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { ACTIVE_TIMEOUT_MS } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { describeServerRenderFailureDetails } from '../utils/describeServerRenderFailureDetails'

import {
  APP_ORIGIN,
  publishedPause,
  sendOperation,
} from './utils/routeHandlerRunHarness'
import {
  PAGE_FILE,
  SERVER_FILE,
  sendPageRequest,
  viteServerHit,
  viteServerRunHarness,
  type ViteServerRunHarness,
} from './utils/viteServerRunHarness'

/** Clicks and continues the page stop, so the page may send its request. */
async function clickAndLeavePageStop(
  harness: ViteServerRunHarness,
): Promise<void> {
  await sendOperation(harness, 1)
  const pause = await waitUntil(
    () => harness.run.view().participants.browser?.snapshot,
    'the page stop paused',
  )
  await harness.run.continue('browser', pause.pause)
}

/** Waits until the run resumed this many hits of the server side by itself. */
function resumedHits(harness: ViteServerRunHarness, count: number) {
  return waitUntil(
    () => harness.server!.continues.length === count,
    `${count} resumed server hits`,
  )
}

// Protects from: a question about a click whose answer stops at the network, because the run never attaches to the dev server's own process.
test('one click pauses in the page and then in the server code it reached, which names the request it serves', async (context) => {
  // Arrange
  const harness = await viteServerRunHarness(context)
  await clickAndLeavePageStop(harness)
  harness.serves(
    await sendPageRequest(harness, '9', 'POST', '/api/notes?draft=1'),
  )
  // Act
  await viteServerHit(harness)
  const pause = await publishedPause(harness)
  // Assert
  assert.deepEqual(
    [...harness.run.view().snapshots].map(({ participant, execution }) => [
      participant,
      execution,
    ]),
    [
      ['browser', 'browser'],
      ['server', 'server-action'],
    ],
  )
  assert.deepEqual(
    { ...pause.apiRequest },
    {
      state: 'attributed',
      method: 'POST',
      path: '/api/notes',
      operation: 1,
      basis: 'server-request',
      sentence:
        'This server code was serving the page\'s POST /api/notes, sent after operation 1 "Add", when it paused here; Codebook read the request inside the Vite dev server.',
    },
  )
  assert.equal(
    harness.run.view().renderMessage,
    'This server code was serving the page\'s POST /api/notes, sent after operation 1 "Add", when it paused here; Codebook read the request inside the Vite dev server. The paused server code holds the page\'s request; continue to let it answer, or stop it with codebook_stop.',
  )
  assert.deepEqual([...harness.run.view().failures], [])
})

// Protects from: a slow poll that was sent before the click and reaches the line after it, with the method and the address of the click's own request, being told as the click.
test('a request the page sent before the click is resumed although the click sent the same one, and the click keeps its own pause', async (context) => {
  // Arrange
  const harness = await viteServerRunHarness(context)
  const poll = await sendPageRequest(harness, '5', 'GET', '/api/notes')
  await clickAndLeavePageStop(harness)
  const click = await sendPageRequest(harness, '9', 'GET', '/api/notes')
  // Act
  harness.serves(poll)
  await viteServerHit(harness)
  await resumedHits(harness, 1)
  harness.serves(click)
  await viteServerHit(harness)
  const pause = await publishedPause(harness)
  // Assert
  assert.equal(pause.apiRequest?.state, 'attributed')
  assert.deepEqual(
    harness.run
      .view()
      .events.filter(({ type }) => type === 'breakpoint.route-handler-resumed')
      .map(({ detail }) => JSON.parse(JSON.stringify(detail)).reason),
    ['before-operation'],
  )
  assert.equal(harness.run.view().snapshots.length, 2)
})

// Protects from: a poll that started before the click and is reported and held only after it, told as the click because it was judged by when Codebook heard of it.
test('a request is placed by when it started, not by when it was held or reported', async (context) => {
  // Arrange
  const harness = await viteServerRunHarness(context)
  const beforeClickMs = Date.now()
  await clickAndLeavePageStop(harness)
  const poll = await sendPageRequest(harness, '5', 'GET', '/api/notes', {
    startedAtMs: beforeClickMs,
    report: 'after-hold',
  })
  // Act
  harness.serves(poll)
  await viteServerHit(harness)
  await resumedHits(harness, 1)
  // Assert
  assert.deepEqual(
    harness.run
      .view()
      .events.filter(({ type }) => type === 'breakpoint.route-handler-resumed')
      .map(({ detail }) => JSON.parse(JSON.stringify(detail)).reason),
    ['before-operation'],
  )
  assert.equal(harness.run.view().snapshots.length, 1)
})

// Protects from: a request whose start nobody knows being told as sent after the click.
test('a request whose start the browser never reported is shown as matched by time only', async (context) => {
  // Arrange
  const harness = await viteServerRunHarness(context)
  await clickAndLeavePageStop(harness)
  harness.serves(
    await sendPageRequest(harness, '9', 'POST', '/api/notes', {
      report: 'never',
    }),
  )
  // Act
  await viteServerHit(harness)
  const pause = await publishedPause(harness)
  // Assert
  assert.equal(pause.apiRequest?.state, 'unattributed')
})

// Protects from: another tab with the same browser, a timer or a service worker being told to the learner as the request of the click.
test('server code that serves no request the page is known to have sent is shown as matched by time only', async (context) => {
  // Arrange
  const harness = await viteServerRunHarness(context)
  await clickAndLeavePageStop(harness)
  await sendPageRequest(harness, '9', 'POST', '/api/notes')
  harness.serves('a stamp this run never gave')
  // Act
  await viteServerHit(harness)
  const pause = await publishedPause(harness)
  // Assert
  assert.deepEqual(
    { ...pause.apiRequest },
    {
      state: 'unattributed',
      reason: 'none',
      count: 0,
      basis: 'timing',
      sentence:
        'This server code paused after operation 1 was sent, and only the time ties the two together: Codebook could not tie the pause to one request of the page, so it does not say that this operation made the code run.',
    },
  )
  assert.equal(
    harness.run
      .view()
      .renderMessage?.endsWith(
        'Continue to let the server code run on, or stop it with codebook_stop.',
      ),
    true,
  )
})

// Protects from: values shown beside a file the server did not run.
test('server code whose executed text is another version of the file ends the run with VITE_SEAL_FAILED and shows no pause', async (context) => {
  // Arrange
  const harness = await viteServerRunHarness(context)
  await clickAndLeavePageStop(harness)
  harness.serves(await sendPageRequest(harness, '9', 'POST', '/api/notes'))
  // Act
  await viteServerHit(harness, { retained: 'var nextTheme = "light";\n' })
  await waitUntil(
    () => harness.run.view().failures.length > 0,
    'the refused seal',
  )
  // Assert
  assert.deepEqual(
    [...harness.run.view().failures],
    [
      'VITE_SEAL_FAILED(vite-server-seal:source-drift:src%2Fserver%2Fnotes.ts): The Vite dev server ran a different version of src/server/notes.ts than the stop declares (the source its map carries is not the declared file), so the stop was not shown.',
    ],
  )
  assert.equal(harness.run.view().participants.server?.snapshot, undefined)
})

// Protects from: a file that the page and the server both load, where the breakpoint of the page stop pauses the server and fails the run as an unexpected stop.
test("the server's own copy of a page stop's file is resumed and the page stop stays the learner's", async (context) => {
  // Arrange
  const harness = await viteServerRunHarness(context)
  await sendOperation(harness, 1)
  const pagePause = await waitUntil(
    () => harness.run.view().participants.browser?.snapshot,
    'the page stop paused',
  )
  // Act
  await viteServerHit(harness, { file: PAGE_FILE })
  await resumedHits(harness, 1)
  // Assert
  assert.deepEqual([...harness.run.view().failures], [])
  assert.equal(
    harness.run.view().participants.browser?.snapshot?.pause.generation,
    pagePause.pause.generation,
  )
  assert.equal(harness.run.view().participants.server?.snapshot, undefined)
})

/** How late the page's adapter answers in the test below: longer than the 250 ms a page pause nobody owns may last. */
const LATE_ANSWER_MS = 400

// Protects from: a file with a server function that the page loads too: the page pauses at the server stop's breakpoint before its adapter has named it, and the run ends for an unowned stop.
test("a page pause at the waiting server stop's breakpoint is held until the page has answered its registration, then resumed", async (context) => {
  // Arrange
  const harness = await viteServerRunHarness(context)
  await clickAndLeavePageStop(harness)
  const { run, pageSession } = harness
  const path = join(await realpath(harness.directory), SERVER_FILE)
  const pageContinues = (): number =>
    harness.commands.filter((command) => command === 'continue').length
  const continuesBefore = pageContinues()
  run.onRequest(pageSession, {
    type: 'request',
    seq: 9001,
    command: 'setBreakpoints',
    arguments: { source: { path }, breakpoints: [{ line: 1, column: 7 }] },
  })
  harness.announceScript('page-copy', `${APP_ORIGIN}/${SERVER_FILE}`)
  // Act
  harness.pauseBrowserInLibrary({
    scriptId: 'page-copy',
    generated: { line: 0, column: 0 },
    source: { line: 1, column: 7 },
    hitBreakpointIds: [77],
  })
  // gstack-timing-ok: real time must pass the 250 ms bound of a page pause nobody owns while the answer is missing; a late timer only delays a failure the assertions still read
  await new Promise((resolve) => setTimeout(resolve, LATE_ANSWER_MS))
  const failuresBeforeAnswer = [...run.view().failures]
  run.onResponse(pageSession, {
    type: 'response',
    seq: 9002,
    request_seq: 9001,
    command: 'setBreakpoints',
    success: true,
    body: { breakpoints: [{ id: 77, verified: true, line: 1, column: 7 }] },
  })
  await waitUntil(
    () => pageContinues() > continuesBefore || run.view().failures.length > 0,
    'the page ran on',
  )
  harness.serves(await sendPageRequest(harness, '9', 'POST', '/api/notes'))
  await viteServerHit(harness)
  const pause = await publishedPause(harness)
  // Assert
  assert.deepEqual(failuresBeforeAnswer, [])
  assert.deepEqual([...run.view().failures], [])
  assert.equal(pause.apiRequest?.state, 'attributed')
  assert.equal(run.view().snapshots.length, 2)
})

// Protects from: a run that waits without end, or one that blames the learner's app, when the click never reached the declared line.
test('a server stop that only a request from before the click reached ends the run after the wait and says why its hit was resumed', async (context) => {
  // Arrange
  const harness = await viteServerRunHarness(context)
  harness.serves(await sendPageRequest(harness, '5', 'GET', '/api/notes'))
  await clickAndLeavePageStop(harness)
  await viteServerHit(harness)
  await resumedHits(harness, 1)
  // Act
  harness.advance(ACTIVE_TIMEOUT_MS)
  await waitUntil(
    () => harness.run.view().failures.length > 0,
    'the run failed',
  )
  // Assert
  const failure = JSON.parse(
    JSON.stringify(harness.run.view().operationFailure),
  )
  assert.deepEqual(
    {
      code: failure.code,
      stop: failure.serverRender.stop,
      viteServer: failure.serverRender.viteServer,
      details: describeServerRenderFailureDetails(failure).resumedHits,
      sent: failure.sent,
    },
    {
      code: 'SERVER_STOP_NOT_REACHED',
      stop: 'src/server/notes.ts:1',
      viteServer: {
        resumedHits: [{ reason: 'before-operation', count: 1 }],
      },
      details: [{ reason: 'before-operation', count: 1 }],
      sent: 'sent',
    },
  )
  assert.match(
    harness.run.view().failures[0]!,
    /For a stop in the Vite dev server's own process these are possibilities, never the established cause/,
  )
})

// Protects from: a page-only run that attaches a debugger to the dev server.
test('a run with a server stop attaches to one Node process and reads source maps of the repository only', async (context) => {
  // Arrange / Act
  const harness = await viteServerRunHarness(context)
  // Assert
  assert.deepEqual(
    harness.serverLaunches.map(({ type, request }) => [type, request]),
    [['pwa-node', 'attach']],
  )
  assert.equal(
    harness.serverLaunches[0]!.resolveSourceMapLocations.at(-1),
    '!**/node_modules/**',
  )
})
