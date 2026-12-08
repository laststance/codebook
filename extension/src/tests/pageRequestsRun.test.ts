import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  apiServerHit,
  apiServerRunHarness,
  sendApiRequest,
} from './utils/apiServerRunHarness'
import {
  configuredRuntimeHarness,
  type ConfiguredRuntimeHarness,
} from './utils/configuredRuntimeHarness'
import {
  armedServerThenBrowser,
  serverThenBrowserHarness,
} from './utils/entryBrowserStopHarness'
import {
  armedEntry,
  entryControl,
  entryRenderHarness,
} from './utils/entryRenderHarness'
import {
  ADD,
  APP_ORIGIN,
  ROUTE_FILE,
  publishedPause,
  routeHandlerHit,
  routeHandlerRunHarness,
  sendOperation,
  sendRequest,
  type RouteHandlerRunHarness,
} from './utils/routeHandlerRunHarness'

const OPERATION_ACTION = 'repository-operation'

/** The one operation of the browser-only runs: a click whose stop pauses inside the page's click handler, before the page sends anything. */
const SEARCH: RepositoryOperation = {
  kind: 'click',
  title: 'Search',
  selector: 'button[type=submit]',
}

/** The fact of a browser pause in operation 1's handler, before the page sent any request, as the chat reads it. */
const NOTHING_OBSERVED_SINCE_OPERATION_1 = {
  available: true,
  sinceOperation: 1,
  requests: [],
  omitted: 0,
  settled: true,
  basis: 'observed',
  sentence:
    "No request of the page to the application was observed between operation 1's input and this pause.",
}

/** The harness options of an entry-render run with the saved session whose entry is behind sign-in: Codebook's own request is redirected to `/login`, so the run loads the entry once to warm it up (its navigation held until the test answers it) before the real entry load, whose render the server stop pauses (as moduleEvaluationStops.test.ts opens it). */
const SAVED_SESSION_WARM_UP: Parameters<typeof entryRenderHarness>[1] = {
  realSourceRoot: true,
  holdNavigation: true,
  savedSession: { admission: 'saved' },
  entryAnswer: { status: 307, location: '/login' },
  navigationLandings: ['/dashboard', '/dashboard'],
  documentReadyState: 'complete',
  loadingFromNavigation: 2,
  operations: {
    operations: [],
    stopOperations: [0],
    stopParticipants: ['server'],
    signInPaths: ['/login'],
  },
}

/** Copies a value out of the run module's realm, whose objects a strict deep comparison would not take for this realm's. @example plain(snapshot.pageRequests) */
function plain<Value>(value: Value): Value {
  // An absent field stays absent, so a missing fact fails the assertion that reads it.
  return value === undefined ? value : JSON.parse(JSON.stringify(value))
}

/** Lists the journal events of one type, in order. @example journaled(harness, 'page.request-sent') */
function journaled(
  harness: Pick<ConfiguredRuntimeHarness, 'run'>,
  type: string,
): ReturnType<ConfiguredRuntimeHarness['run']['view']>['events'] {
  return harness.run.view().events.filter((event) => event.type === type)
}

/** The wall time, in epoch milliseconds, of the run's first `dap.stopped`: no earlier than the first receipt of that pause's `stopped` event, which cuts its fact off. @example pausedAtMs(harness) */
function pausedAtMs(harness: Pick<ConfiguredRuntimeHarness, 'run'>): number {
  return Date.parse(journaled(harness, 'dap.stopped')[0]!.wallTime)
}

/**
 * Opens and prepares a version 3 run with one click, whose browser stop pauses inside the click's handler, before the page sends any request.
 * @param context - The test.
 * @param extra - Further harness options (a refused flush, a browser close that fails once).
 * @returns The prepared harness; no operation sent yet.
 * @example const harness = await browserStopRun(context)
 */
async function browserStopRun(
  context: TestContext,
  extra: Partial<Parameters<typeof configuredRuntimeHarness>[3]> = {},
): Promise<ConfiguredRuntimeHarness> {
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    ...extra,
    operations: { operations: [SEARCH], stopOperations: [1] },
  })
  await harness.run.prepare()
  return harness
}

/**
 * Opens and prepares a version 3 run of two clicks whose browser stop (the client code before the request) and route-handler stop (the server code the request reaches) both follow operation 2, and sends operation 1, which has no stop.
 * @param context - The test.
 * @param extra - Further harness options (a refused `Network.enable`).
 * @returns The prepared harness, ready for operation 2.
 * @example const harness = await browserThenServerRun(context)
 */
async function browserThenServerRun(
  context: TestContext,
  extra: Partial<Parameters<typeof configuredRuntimeHarness>[3]> = {},
): Promise<RouteHandlerRunHarness> {
  const harness = await routeHandlerRunHarness(context, {
    stopOperations: [2, 2],
    stopParticipants: ['browser', 'server'],
    operations: [
      { kind: 'click', title: 'Focus', selector: 'button[type=submit]' },
      { ...ADD, title: 'Add' },
    ],
    additionalStops: [
      {
        line: 1,
        // A column apart from the browser stop's, since this stand-in editor reports every breakpoint with each file's replacement.
        column: 7,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
    extra: {
      participant: 'browser',
      sourcePath: 'components/TodoListCache.tsx',
      additionalStopFile: ROUTE_FILE,
      ...extra,
    },
  })
  await harness.run.prepare()
  harness.run.action('op-1', OPERATION_ACTION)
  await waitUntil(
    () => harness.run.view().status === 'ready',
    'operation 1 done',
  )
  return harness
}

/**
 * Sends the route handler's hit with the route file's own script and map, as the server does once the page's POST reached it, and waits for the published server pause.
 * @param harness - A run of {@link browserThenServerRun} whose browser stop was continued.
 * @returns The server pause's snapshot.
 * @example const serverPause = await pauseInRouteHandler(harness)
 */
async function pauseInRouteHandler(harness: RouteHandlerRunHarness) {
  const server = harness.server!
  const routeUrl = `webpack-internal:///(rsc)/./${ROUTE_FILE}`
  const routePath = join(await realpath(harness.directory), ROUTE_FILE)
  const routeText = await readFile(routePath, 'utf8')
  const routeMap = JSON.stringify({
    version: 3,
    sources: [routePath],
    sourcesContent: [routeText],
    names: [],
    mappings: ';AAAA,MAAM',
  })
  server.announceScript('route-script', routeUrl)
  server.setScriptText(
    'route-script',
    `"use strict";\n${routeText}\n//# sourceURL=${routeUrl}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(routeMap).toString('base64')}`,
  )
  routeHandlerHit(harness, {
    scriptId: 'route-script',
    generated: { line: 1, column: 6 },
    source: { line: 1, column: 7 },
  })
  return publishedPause(harness)
}

/** Waits for the committed browser pause. @example const pause = await browserPause(harness) */
function browserPause(harness: Pick<ConfiguredRuntimeHarness, 'run'>) {
  return waitUntil(
    () => harness.run.view().participants.browser.snapshot,
    'the committed browser pause',
  )
}

// Value: protects=AC 3 a browser pause in the client code before the page's request tells the chat that no request was observed since operation 1, so it can say "no request was observed yet" at a stop before sending; fails_when=the pause carries no pageRequests, names another window, lists a request, is not settled, words another sentence, or lists the request the page sent after the pause's own time while the pause was being read; no_claim=a real page and editor (the harness stands in for both; Task 4 checks them natively) or the real order of one connection's events
test('a browser pause before the page sends its request reports that no request was observed since operation 1, also when one is sent while the pause is read', async (context) => {
  // Arrange
  const harness = await browserStopRun(context)
  const releaseRead = harness.holdCallFrameEvaluations()
  // Act: operation 1's click pauses in the page's handler; while the pause is read, the page sends its request
  harness.run.action('op-1', OPERATION_ACTION)
  await waitUntil(
    () => harness.callFrameEvaluations() > 0,
    'the browser pause is being read',
  )
  harness.pageRequest.start(
    '9',
    `${APP_ORIGIN}/dashboard/invoices`,
    'Fetch',
    'main',
    'GET',
    (pausedAtMs(harness) + 5) / 1000,
  )
  releaseRead()
  const pause = await browserPause(harness)
  // Assert: the request was accepted into operation 1's window, and the pause's own time keeps it out of this fact
  assert.deepEqual(
    plain(pause.pageRequests),
    NOTHING_OBSERVED_SINCE_OPERATION_1,
  )
  assert.deepEqual(
    journaled(harness, 'page.request-sent').map((event) => {
      const { method, path, type, window } = plain(event.detail) as Record<
        string,
        unknown
      >
      return [method, path, type, window]
    }),
    [['GET', '/dashboard/invoices', 'fetch', 1]],
  )
})

// Value: protects=AC 4 the server pause after the continue cites the request the page was observed to send, so the chat can name it at the stop after sending, while the browser pause before it still lists nothing; fails_when=the server pause carries no pageRequests, misses the POST, gives it another method, path or state, its sentence does not name it, or the browser pause lists the POST the page sent after it; no_claim=the milliseconds after the input (the pure log's tests pin that arithmetic; here it follows the wall clock) and a real page and server (the harness stands in for both)
test('the server pause after the continue lists the POST the page sent, unanswered, and its sentence names it', async (context) => {
  // Arrange
  const harness = await browserThenServerRun(context)
  harness.run.action('op-2', OPERATION_ACTION)
  const browser = await browserPause(harness)
  // Act: the learner continues; the page sends its POST, and the route handler pauses
  await harness.run.continue('browser', browser.pause)
  sendRequest(harness, '9', 'POST', '/api/todos', (Date.now() - 1) / 1000)
  const serverPause = await pauseInRouteHandler(harness)
  // Assert
  assert.deepEqual(plain(browser.pageRequests), {
    available: true,
    sinceOperation: 2,
    requests: [],
    omitted: 0,
    settled: true,
    basis: 'observed',
    sentence:
      "No request of the page to the application was observed between operation 2's input and this pause.",
  })
  const fact = plain(serverPause.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    {
      sinceOperation: fact.sinceOperation,
      requests: fact.requests.map((request) => [
        request.method,
        request.path,
        request.type,
        request.state,
      ]),
      omitted: fact.omitted,
      settled: fact.settled,
    },
    {
      sinceOperation: 2,
      requests: [['POST', '/api/todos', 'fetch', 'unanswered']],
      omitted: 0,
      settled: true,
    },
  )
  assert.match(
    fact.sentence,
    /^Between operation 2's input and this pause, Codebook observed the page send 1 request to the application: POST \/api\/todos \(\d+ ms after the input, no answer yet\)\.$/,
  )
})

// Value: protects=the page's own answers reach the pause's list: at the server pause after the continue, a request whose response arrived reads answered with its status code, one whose load failed reads failed and one with no end reads unanswered, and the sentence words each as observed, so the chat can tell a request still waiting from one that got a status or was lost; fails_when=the run reads the wrong field of Network.responseReceived or Network.loadingFailed, or drops either subscription, so every listed request stays unanswered with "no answer yet"; why_new=the pure log's tests call answered() and failed() directly and every run test lists only unanswered requests, so nothing proves that the run hands the browser's two end events to the log; seam=none; no_claim=a real browser's event fields and order (the harness sends the events by hand) and that a status means the response finished
test('the server pause lists the page’s requests with the status that arrived, the failure and the one still waiting', async (context) => {
  // Arrange
  const harness = await browserThenServerRun(context)
  harness.run.action('op-2', OPERATION_ACTION)
  const browser = await browserPause(harness)
  // Act: the learner continues; the page sends three requests, the first gets its response, the second fails, and the route handler pauses for the POST
  await harness.run.continue('browser', browser.pause)
  const sentAtSeconds = (Date.now() - 1) / 1000
  sendRequest(harness, '7', 'GET', '/api/profile', sentAtSeconds)
  sendRequest(harness, '8', 'GET', '/api/health', sentAtSeconds)
  sendRequest(harness, '9', 'POST', '/api/todos', sentAtSeconds)
  harness.pageRequest.finish('7', 200)
  harness.emitPageEvent('Network.loadingFailed', {
    requestId: '8',
    timestamp: 1,
    errorText: 'net::ERR_ABORTED',
    canceled: true,
  })
  const serverPause = await pauseInRouteHandler(harness)
  // Assert
  const fact = plain(serverPause.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    fact.requests.map((request) => [
      request.method,
      request.path,
      request.state,
      request.status,
    ]),
    [
      ['GET', '/api/profile', 'answered', 200],
      ['GET', '/api/health', 'failed', undefined],
      ['POST', '/api/todos', 'unanswered', undefined],
    ],
  )
  assert.match(
    fact.sentence,
    /^Between operation 2's input and this pause, Codebook observed the page send 3 requests to the application: GET \/api\/profile \(\d+ ms after the input, status 200 received\); GET \/api\/health \(\d+ ms after the input, failed or cancelled\); POST \/api\/todos \(\d+ ms after the input, no answer yet\)\.$/,
  )
})

// Value: protects=a redirect the page's request took reaches the pause's list as two requests: the hop the redirect left reads answered with the redirect's status code, and its target is a request of its own that is still waiting; fails_when=the run does not hand the redirect's response (redirectResponse.status of the second Network.requestWillBeSent) to the log, so the hop the redirect left stays "no answer yet" beside its target; why_new=the pure log's redirect test passes redirectStatus by hand, and no run test sends a redirect hop, so the run's reading of the event's redirectResponse is unproven; seam=none; no_claim=a real redirect (the harness sends the two events by hand) and the redirect's own response headers
test('the server pause lists the hop a redirect left as answered with the redirect status, and its target as a request of its own', async (context) => {
  // Arrange
  const harness = await browserThenServerRun(context)
  harness.run.action('op-2', OPERATION_ACTION)
  const browser = await browserPause(harness)
  // Act: the learner continues; the page's POST is redirected by the server and its target reaches the route handler
  await harness.run.continue('browser', browser.pause)
  const sentAtSeconds = (Date.now() - 1) / 1000
  sendRequest(harness, '9', 'POST', '/api/legacy-todos', sentAtSeconds)
  harness.emitPageEvent('Network.requestWillBeSent', {
    requestId: '9',
    frameId: 'main',
    request: { url: `${APP_ORIGIN}/api/todos`, method: 'POST' },
    type: 'Fetch',
    wallTime: sentAtSeconds,
    redirectResponse: { status: 307 },
  })
  const serverPause = await pauseInRouteHandler(harness)
  // Assert
  const fact = plain(serverPause.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    fact.requests.map((request) => [
      request.method,
      request.path,
      request.state,
      request.status,
    ]),
    [
      ['POST', '/api/legacy-todos', 'answered', 307],
      ['POST', '/api/todos', 'unanswered', undefined],
    ],
  )
  assert.match(
    fact.sentence,
    /^Between operation 2's input and this pause, Codebook observed the page send 2 requests to the application: POST \/api\/legacy-todos \(\d+ ms after the input, status 307 received\); POST \/api\/todos \(\d+ ms after the input, no answer yet\)\.$/,
  )
})

// Value: protects=AC 5 a page connection that does not answer the flush within its bound leaves the list unconfirmed and the pause committed; fails_when=the pause fails or never commits, the fact reads settled, the sentence omits "may be incomplete", or the flush asks for another bound than 1,000 ms; no_claim=the real timer of the CDP client (the stand-in page fails the flush with the client's timeout error at once, as the client does at the bound)
test('a flush the page does not answer within its bound leaves the browser pause committed with an unconfirmed list', async (context) => {
  // Arrange
  const harness = await browserStopRun(context, {
    pageRequestFlush: 'timed-out',
  })
  // Act
  harness.run.action('op-1', OPERATION_ACTION)
  const pause = await browserPause(harness)
  // Assert
  assert.deepEqual(plain(pause.pageRequests), {
    ...NOTHING_OBSERVED_SINCE_OPERATION_1,
    settled: false,
    sentence:
      "No request of the page to the application was observed between operation 1's input and this pause. The page's connection did not confirm in time, so this list may be incomplete.",
  })
  assert.equal(harness.run.view().status, 'paused-browser')
  assert.deepEqual(harness.pageRequestFlushTimeouts, [1_000])
})

// Value: protects=AC 5 a page connection that refuses the flush leaves the list unconfirmed and the pause committed; fails_when=the refusal fails the pause or the run, or the fact reads settled; no_claim=which refusals a real page answers (the stand-in page answers one error)
test('a flush the page refuses leaves the browser pause committed with an unconfirmed list', async (context) => {
  // Arrange
  const harness = await browserStopRun(context, { pageRequestFlush: 'refused' })
  // Act
  harness.run.action('op-1', OPERATION_ACTION)
  const pause = await browserPause(harness)
  // Assert
  assert.deepEqual(plain(pause.pageRequests), {
    ...NOTHING_OBSERVED_SINCE_OPERATION_1,
    settled: false,
    sentence:
      "No request of the page to the application was observed between operation 1's input and this pause. The page's connection did not confirm in time, so this list may be incomplete.",
  })
  assert.equal(harness.run.view().status, 'paused-browser')
  assert.deepEqual([...harness.run.view().failures], [])
})

// Value: protects=AC 5 a server stop of the entry render, whose held response keeps the page's navigation waiting, still confirms its list: the fact names the page's own document request as unanswered with settled true, so the chat is not told "may be incomplete" at every page-load stop; fails_when=the flush is a command Chrome holds for the renderer's main thread until the navigation commits (Runtime.evaluate, as first built), so the fact reads settled false one second later, or the document request is missing from the entry window; no_claim=Chrome itself (the seam navigationHoldsRendererCommands stands in for Chrome 154 holding Runtime and Debugger commands outside its IO channel list, as Cycle 0158 Task 24 saw natively) and the milliseconds after the entry load's start
test('a server pause that holds the entry page’s navigation confirms its list and names the page’s document request as unanswered', async (context) => {
  // Arrange: the page's navigation waits for the server's response, and the page holds its renderer's commands meanwhile
  const harness = await serverThenBrowserHarness(
    context,
    entryControl(context),
    { holdNavigation: true, navigationHoldsRendererCommands: true },
  )
  const prepared = harness.run.prepare().catch((error: unknown) => error)
  await armedServerThenBrowser(harness)
  harness.pageRequest.start(
    '1',
    `${APP_ORIGIN}/dashboard`,
    'Document',
    'main',
    'GET',
    Date.now() / 1000,
  )
  // Act: the server's render pauses before it answers the page
  harness.server!.hit({ route: '/dashboard' })
  const serverPause = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the published server pause',
  )
  const fact = plain(serverPause.pageRequests)
  await harness.run.stop()
  await prepared
  // Assert
  assert.ok(fact?.available)
  assert.deepEqual(
    {
      sinceOperation: fact.sinceOperation,
      requests: fact.requests.map((request) => [
        request.method,
        request.path,
        request.type,
        request.state,
      ]),
      omitted: fact.omitted,
      settled: fact.settled,
    },
    {
      sinceOperation: 0,
      requests: [['GET', '/dashboard', 'document', 'unanswered']],
      omitted: 0,
      settled: true,
    },
  )
  assert.match(
    fact.sentence,
    /^Between the start of the entry load and this pause, Codebook observed the page send 1 request to the application: GET \/dashboard \(\d+ ms after the start of the entry load, no answer yet\)\.$/,
  )
  assert.deepEqual(harness.pageRequestFlushTimeouts, [1_000])
})

// Value: protects=AC 6 an editor whose page refuses Network.enable makes every pause say that Codebook could not observe the page's requests, and no pause claims that none was observed; fails_when=a pause carries an available fact or no fact, the refusal is journaled more or less than once, a sentence says "No request … was observed", or a flush is still sent; no_claim=which editors refuse the domain (Task 4 settles that natively; the stand-in page refuses with a set message)
test('a refused Network.enable makes the browser and the server pause say that the page requests could not be observed', async (context) => {
  // Arrange
  const harness = await browserThenServerRun(context, {
    networkEnableRefusal: "Network.enable: 'Network.enable' wasn't found",
  })
  harness.run.action('op-2', OPERATION_ACTION)
  const browser = await browserPause(harness)
  // Act
  await harness.run.continue('browser', browser.pause)
  sendRequest(harness, '9', 'POST', '/api/todos', (Date.now() - 1) / 1000)
  await pauseInRouteHandler(harness)
  // Assert
  const unavailable = {
    available: false,
    basis: 'observed',
    sentence:
      "Codebook could not observe the page's requests in this editor (Network.enable: 'Network.enable' wasn't found), so it cannot tell whether the page sent one.",
  }
  assert.deepEqual(
    plain(
      harness.run.view().snapshots.map((snapshot) => snapshot.pageRequests),
    ),
    [unavailable, unavailable],
  )
  assert.deepEqual(
    journaled(harness, 'page.requests-unavailable').map((event) =>
      plain(event.detail),
    ),
    [{ reason: "Network.enable: 'Network.enable' wasn't found" }],
  )
  assert.doesNotMatch(
    JSON.stringify(harness.run.view().snapshots),
    /No request of the page/,
  )
  assert.deepEqual(harness.pageRequestFlushTimeouts, [])
})

// Value: protects=AC 9 the journal bound: a page that keeps sending requests journals only the first 40 as page.request-sent and one summary that counts all of them; fails_when=more or fewer than 40 page.request-sent lines, no summary, or a summary with other counts; no_claim=the per-window bound of the fact (the pure log's tests pin it) and real request events
test('a run whose page sends 60 requests journals 40 of them and a summary counting 60 accepted and 40 journaled', async (context) => {
  // Arrange
  const harness = await browserStopRun(context)
  harness.run.action('op-1', OPERATION_ACTION)
  await browserPause(harness)
  // Act
  for (let index = 1; index <= 60; index++)
    harness.pageRequest.start(
      `poll-${index}`,
      `${APP_ORIGIN}/api/poll`,
      'Fetch',
      'main',
      'GET',
      Date.now() / 1000,
    )
  await harness.run.stop()
  // Assert
  assert.equal(journaled(harness, 'page.request-sent').length, 40)
  assert.deepEqual(
    journaled(harness, 'page.requests-summary').map((event) =>
      plain(event.detail),
    ),
    [{ accepted: 60, journaled: 40 }],
  )
})

// Value: protects=the summary is journaled once per run, also when the cleanup is retried after a browser close that failed; fails_when=the retried cleanup journals a second summary, or none is journaled; no_claim=a real Chrome close (the stand-in browser fails its first close)
test('a cleanup retried after a failed browser close journals the page requests summary once', async (context) => {
  // Arrange
  const harness = await browserStopRun(context, { closeFailsOnce: true })
  harness.run.action('op-1', OPERATION_ACTION)
  await browserPause(harness)
  harness.pageRequest.start(
    'poll-1',
    `${APP_ORIGIN}/api/poll`,
    'Fetch',
    'main',
    'GET',
    Date.now() / 1000,
  )
  // Act
  const firstStop = await harness.run.stop().then(
    () => 'stopped',
    () => 'failed',
  )
  await harness.run.stop()
  // Assert
  assert.equal(firstStop, 'failed')
  assert.deepEqual(
    journaled(harness, 'page.requests-summary').map((event) =>
      plain(event.detail),
    ),
    [{ accepted: 1, journaled: 1 }],
  )
})

// Value: protects=AC 10 a run without an operations configuration keeps its behavior: it subscribes none of the log's three request events, sends no Network.enable and carries no pageRequests; fails_when=a version 1 run creates a log, subscribes a Network event, enables the Network domain or puts pageRequests on its snapshot; no_claim=new behavior (it pins unchanged behavior, shown red with a mutant that creates the log for every run)
test('a run without operations subscribes no request event, enables no Network domain and carries no pageRequests', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context)
  await harness.run.prepare()
  // Act
  harness.run.action('one', 'repository-click')
  const pause = await browserPause(harness)
  // Assert
  assert.equal('pageRequests' in pause, false)
  assert.deepEqual(
    harness.pageSubscriptions.filter((event) => event.startsWith('Network.')),
    [],
  )
  assert.equal(harness.networkEnableRequests(), 0)
  assert.deepEqual(harness.pageRequestFlushTimeouts, [])
})

// Value: protects=the pause's own time is the first receipt of its stopped event (Cycle 0166 review, CodeRabbit Major): a server stop whose adapter stopped arrives before its inspector pause waits for its classification while the page runs on, and a request the page sends meanwhile is not listed at that pause; fails_when=the cut-off is the moment the stop was accepted (its dap.stopped journal time), so a request sent after the run first observed the pause is listed as sent before it; no_claim=a real adapter's delay between its two channels (the harness sends the inspector pause at least 20 ms after the stopped)
test('a request the page sends while a server stop waits for its classification is not listed at that pause', async (context) => {
  // Arrange
  const harness = await entryRenderHarness(context)
  const prepared = harness.run.prepare().catch((error: unknown) => error)
  await armedEntry(harness)
  // Act: the adapter's stopped comes first; the page sends a request before the inspector's pause lets the run accept the stop
  harness.server!.stopDap()
  const stoppedSentAtMs = Date.now()
  harness.pageRequest.start(
    'late',
    `${APP_ORIGIN}/dashboard/invoices`,
    'Fetch',
    'main',
    'GET',
    (stoppedSentAtMs + 1) / 1000,
  )
  await waitUntil(
    () => Date.now() > stoppedSentAtMs + 20,
    'the stop waited for its classification',
  )
  harness.server!.pauseCdp({ route: '/dashboard' })
  const serverPause = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the published server pause',
  )
  const fact = plain(serverPause.pageRequests)
  await harness.run.stop()
  await prepared
  // Assert: the request was accepted into the entry load's window, and the first receipt of the stopped keeps it out of this fact
  assert.deepEqual(fact, {
    available: true,
    sinceOperation: 0,
    requests: [],
    omitted: 0,
    settled: true,
    basis: 'observed',
    sentence:
      'No request of the page to the application was observed between the start of the entry load and this pause.',
  })
  assert.deepEqual(
    journaled(harness, 'page.request-sent').map((event) => {
      const { method, path, window } = plain(event.detail) as Record<
        string,
        unknown
      >
      return [method, path, window]
    }),
    [['GET', '/dashboard/invoices', 0]],
  )
})

// Value: protects=the saved-session warm-up load (Codebook loads an entry behind sign-in once before the real load) starts no list of the real entry load: at the entry render's server stop the fact names only the real load's document request (Cycle 0166 review, OCR lens 1 High); fails_when=the real load's entry request only moves the window's time base, so the warm-up's answered document request is listed as this load's, or takes one of its eight slots; no_claim=a real Next route behind a real sign-in (the harness stands in for the redirect and both loads)
test('at the entry render after a saved-session warm-up load, the fact lists only the real entry load’s request', async (context) => {
  // Arrange
  const harness = await entryRenderHarness(context, SAVED_SESSION_WARM_UP)
  const prepared = harness.run.prepare()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the warm-up navigation started',
  )
  harness.pageRequest.start(
    'warm',
    `${APP_ORIGIN}/dashboard`,
    'Document',
    'main',
    'GET',
    Date.now() / 1000,
  )
  harness.pageRequest.finish('warm', 200)
  harness.answerNavigation()
  await waitUntil(
    () => harness.navigations.length >= 2,
    'the entry navigation started',
  )
  // Act: the real load sends its document request, and the server's render pauses before it answers
  harness.pageRequest.start(
    'entry',
    `${APP_ORIGIN}/dashboard`,
    'Document',
    'main',
    'GET',
    Date.now() / 1000,
  )
  harness.server!.hit({ route: '/dashboard' })
  const entryPause = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the published entry-render pause',
  )
  const fact = plain(entryPause.pageRequests)
  await harness.run.continue('server', entryPause.pause)
  harness.answerNavigation()
  harness.setDocumentReadyState('complete')
  await prepared
  // Assert
  assert.ok(fact?.available)
  assert.deepEqual(
    {
      attribution: entryPause.attribution,
      sinceOperation: fact.sinceOperation,
      requests: fact.requests.map((request) => [
        request.method,
        request.path,
        request.type,
        request.state,
      ]),
      omitted: fact.omitted,
    },
    {
      attribution: 'entry-load',
      sinceOperation: 0,
      requests: [['GET', '/dashboard', 'document', 'unanswered']],
      omitted: 0,
    },
  )
})

// Value: protects=the run hands the log each request's loader id (Cycle 0166 ship fixing cycle 2, red team), so a request of the saved-session warm-up document whose event arrives after the real entry load was requested is told by its loader and is no request of the real load; fails_when=the run does not pass event.loaderId, so the warm-up page's late fetch is listed at the entry render as a request of the real load; why_new=the pure log's loader rows hand the id by hand, so the run's reading of the event is unproven; seam=none; pins=the late request is stamped 5 s before the entry request, so 295e5db38's clock rule dropped it too and this test is green there, and it is red when the run hands the log no loaderId; no_claim=a real browser's loader ids or clocks (the harness sends the events by hand)
test('at the entry render after a saved-session warm-up load, a late request of the warm-up document is not listed', async (context) => {
  // Arrange
  const harness = await entryRenderHarness(context, SAVED_SESSION_WARM_UP)
  const prepared = harness.run.prepare()
  /** Sends one `Network.requestWillBeSent` of a document load, as the page's channel does. */
  const sendOfLoader = (
    requestId: string,
    path: string,
    type: 'Document' | 'Fetch',
    loaderId: string,
    wallTimeSeconds: number,
  ): void =>
    harness.emitPageEvent('Network.requestWillBeSent', {
      requestId,
      frameId: 'main',
      request: { url: `${APP_ORIGIN}${path}`, method: 'GET' },
      type,
      loaderId,
      wallTime: wallTimeSeconds,
    })
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the warm-up navigation started',
  )
  sendOfLoader(
    'warm',
    '/dashboard',
    'Document',
    'warm-loader',
    Date.now() / 1000,
  )
  harness.pageRequest.finish('warm', 200)
  harness.answerNavigation()
  await waitUntil(
    () => harness.navigations.length >= 2,
    'the entry navigation started',
  )
  // Act: the warm-up page's last fetch arrives after the real load was requested, then the real entry document; the server's render pauses
  sendOfLoader(
    'warm-late',
    '/api/warm',
    'Fetch',
    'warm-loader',
    Date.now() / 1000 - 5,
  )
  sendOfLoader(
    'entry',
    '/dashboard',
    'Document',
    'entry-loader',
    Date.now() / 1000,
  )
  harness.server!.hit({ route: '/dashboard' })
  const entryPause = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the published entry-render pause',
  )
  const fact = plain(entryPause.pageRequests)
  await harness.run.continue('server', entryPause.pause)
  harness.answerNavigation()
  harness.setDocumentReadyState('complete')
  await prepared
  // Assert
  assert.ok(fact?.available)
  assert.deepEqual(
    [
      fact.requests.map((request) => [request.method, request.path]),
      fact.omitted,
    ],
    [[['GET', '/dashboard']], 0],
  )
})

// Value: protects=a pause during Codebook's own readiness request, before the browser opens and before the entry load was requested, carries no pageRequests, so the chat is not told about an entry load or a page connection that do not exist (Cycle 0166 review, OCR lenses 1, 3 and 4); fails_when=that pause carries an available fact whose sentence names the start of the entry load and a page connection that did not confirm; no_claim=a real Next server's module evaluation (the harness sends the recorded stack)
test('a server pause in the readiness request, before the browser opens, carries no pageRequests', async (context) => {
  // Arrange
  const harness = await entryRenderHarness(context, {
    holdReadiness: true,
    realSourceRoot: true,
  })
  const prepared = harness.run.prepare()
  await waitUntil(
    () =>
      harness.readinessRequestHeld() &&
      harness.server!.breakpointsAcknowledged() > 0 &&
      harness.run
        .view()
        .events.some((event) => event.type === 'preparation.window-opened'),
    'the readiness request sent with the provisional breakpoints registered',
  )
  // Act: Next evaluates the stop's module for Codebook's own readiness request
  const server = harness.server!
  server.setScriptText('server', server.instanceText(';AAAA', server.sealedUrl))
  server.hit({ stack: 'evaluation', generated: { line: 1, column: 0 } })
  const pause = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the published readiness pause',
  )
  const navigationsAtPause = harness.navigations.length
  await harness.run.continue('server', pause.pause)
  harness.releaseReadiness()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the entry navigation started',
  )
  harness.setDocumentReadyState('complete')
  await prepared
  // Assert
  assert.deepEqual(
    [pause.preparationRequest, navigationsAtPause, 'pageRequests' in pause],
    ['readiness', 0, false],
  )
})

// Value: protects=a run with an apiServer lists the page's request to the API server's own origin, so the API pause's pageRequests agrees with its apiRequest sentence instead of saying no request was observed (Cycle 0166 review, OCR lens 4); fails_when=the log keeps only the page's own origin, so the page's POST to the API port is missing from the fact; no_claim=a vite-dev run's proxied requests (they go to the page's own origin and are listed as before) and a real Expo page
test('the API pause of a run with an apiServer lists the page’s request to the API origin', async (context) => {
  // Arrange
  const harness = await apiServerRunHarness(context)
  await harness.run.prepare()
  await sendOperation(harness, 1)
  await waitUntil(
    () => harness.run['operationDispatchedAtMs'].get(1) !== undefined,
    'the dispatch record of operation 1',
  )
  sendApiRequest(harness, {
    id: '7',
    method: 'POST',
    path: '/api/rpc/switches/switchTo?activity=3',
    type: 'Fetch',
  })
  // Act
  await apiServerHit(harness)
  const snapshot = await publishedPause(harness)
  // Assert
  const fact = plain(snapshot.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    {
      sinceOperation: fact.sinceOperation,
      requests: fact.requests.map((request) => [
        request.method,
        request.path,
        request.type,
        request.state,
      ]),
      omitted: fact.omitted,
      apiRequestState: snapshot.apiRequest?.state,
    },
    {
      sinceOperation: 1,
      requests: [['POST', '/api/rpc/switches/switchTo', 'fetch', 'unanswered']],
      omitted: 0,
      apiRequestState: 'attributed',
    },
  )
})

// Value: protects=nothing is accepted or journaled once the run's cleanup began, so the page.requests-summary stays the run's final count and no page.request-sent follows it (Cycle 0166 review, OCR lens 1); fails_when=a request the page sends during cleanup's awaits is journaled after the summary; no_claim=a real page polling during a real close (the harness sends one event while the cleanup runs)
test('a request the page sends after the run began its cleanup is not journaled after the summary', async (context) => {
  // Arrange
  const harness = await browserStopRun(context)
  harness.run.action('op-1', OPERATION_ACTION)
  await browserPause(harness)
  // Act: the page polls once more while the run cleans up
  const stopping = harness.run.stop()
  harness.pageRequest.start(
    'poll-late',
    `${APP_ORIGIN}/api/poll`,
    'Fetch',
    'main',
    'GET',
    Date.now() / 1000,
  )
  await stopping
  // Assert
  assert.deepEqual(
    harness.run
      .view()
      .events.filter((event) => event.type.startsWith('page.'))
      .map((event) => [event.type, plain(event.detail)]),
    [['page.requests-summary', { accepted: 0, journaled: 0 }]],
  )
})

// Value: protects=a request event that carries no wallTime is timed at its receipt, so it is still listed and counted (Cycle 0166 review, OCR lens 3); fails_when=the missing wallTime becomes NaN, so the request is journaled but never listed, and the route handler's pause says no request was observed; no_claim=that Chrome ever omits wallTime (an older event or a bridge that drops it does)
test('the server pause lists the POST whose request event carried no wall time', async (context) => {
  // Arrange
  const harness = await browserThenServerRun(context)
  harness.run.action('op-2', OPERATION_ACTION)
  const browser = await browserPause(harness)
  // Act: the learner continues; the page's POST arrives without its own send time, and the route handler pauses
  await harness.run.continue('browser', browser.pause)
  sendRequest(harness, '9', 'POST', '/api/todos')
  const serverPause = await pauseInRouteHandler(harness)
  // Assert
  const fact = plain(serverPause.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    {
      sinceOperation: fact.sinceOperation,
      requests: fact.requests.map((request) => [
        request.method,
        request.path,
        request.state,
      ]),
      omitted: fact.omitted,
    },
    {
      sinceOperation: 2,
      requests: [['POST', '/api/todos', 'unanswered']],
      omitted: 0,
    },
  )
})

// Value: protects=AC 5 the fact is read only after the flush answered: a request the page sent at operation 1's input, whose event arrives while the flush waits, is listed at the browser pause with settled true (Cycle 0166 review, OCR lens 3); fails_when=the log is read before or beside the flush (a fact built before the await, with only settled taken after it), so the browser pause says no request was observed although the page's connection had confirmed one; no_claim=the real order of one connection's events (the harness holds the flush's answer and sends the event meanwhile)
test('a request event that arrives while the flush is held is listed at the browser pause', async (context) => {
  // Arrange
  const harness = await browserStopRun(context)
  const releaseFlush = harness.holdPageRequestFlush()
  // Act: operation 1's click pauses; while the flush waits, the event of a request the page sent at the input arrives
  harness.run.action('op-1', OPERATION_ACTION)
  await waitUntil(
    () => harness.pageRequestFlushTimeouts.length > 0,
    'the flush before the fact was sent',
  )
  const inputDispatchedAtMs = Date.parse(
    journaled(harness, 'input.dispatched')[0]!.wallTime,
  )
  harness.pageRequest.start(
    '9',
    `${APP_ORIGIN}/dashboard/invoices`,
    'Fetch',
    'main',
    'GET',
    inputDispatchedAtMs / 1000,
  )
  releaseFlush()
  const pause = await browserPause(harness)
  // Assert
  const fact = plain(pause.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    {
      sinceOperation: fact.sinceOperation,
      requests: fact.requests.map((request) => [
        request.method,
        request.path,
        request.type,
        request.state,
      ]),
      omitted: fact.omitted,
      settled: fact.settled,
    },
    {
      sinceOperation: 1,
      requests: [['GET', '/dashboard/invoices', 'fetch', 'unanswered']],
      omitted: 0,
      settled: true,
    },
  )
})

/**
 * Builds a made-up token in the three-part shape the product's credential redaction knows (a JSON header, a JSON payload and a signature), so no such literal stands in this file.
 * @returns The token, as a server would put it in a reset link's path.
 * @example madeUpToken().split('.').length // => 3
 */
function madeUpToken(): string {
  const part = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url')
  return [
    part({ alg: 'HS256', typ: 'JWT' }),
    part({ sub: 'learner-1', purpose: 'reset' }),
    'signature',
  ].join('.')
}

/**
 * Sends operation 1 of a prepared run whose stop pauses inside that operation and, while the flush before the pause's fact is held, lets a test deliver the page's events, timed at the operation's input.
 * @param harness - The prepared run.
 * @param deliver - Sends the page's events; it gets the wall time, in seconds, of operation 1's input.
 * @param learnerSecret - The value the learner types, for a run whose operation 1 asks for one.
 * @returns The committed browser pause.
 * @example const pause = await pauseWithEventsAtInput(harness, (inputSentAt) => harness.pageRequest.start('9', url, 'Fetch', 'main', 'GET', inputSentAt))
 */
async function pauseWithEventsAtInput(
  harness: ConfiguredRuntimeHarness,
  deliver: (inputSentAtSeconds: number) => void,
  learnerSecret?: string,
) {
  const releaseFlush = harness.holdPageRequestFlush()
  harness.run.action(
    'op-1',
    OPERATION_ACTION,
    learnerSecret === undefined ? undefined : { learnerSecret },
  )
  await waitUntil(
    () => harness.pageRequestFlushTimeouts.length > 0,
    'the flush before the fact was sent',
  )
  deliver(
    Date.parse(journaled(harness, 'input.dispatched')[0]!.wallTime) / 1000,
  )
  releaseFlush()
  return browserPause(harness)
}

// Value: protects=a credential-shaped token in a request path of a Next run leaves nothing of the path in the fact, its sentence and the journal's page.request-sent (Cycle 0166 ship review, outside voice High, structured P0; Cycle 0167 ship review pass 3, D19: a path any mask touches reads `/[masked]` whole): the run passes the product's own credential redaction as one of its masks on every adapter; fails_when=the log masks only the learner's secrets, which is all a Next run's text mask does, so a reset link's token reaches the chat and the evidence journal, or a part of the path is kept as before D19 (`/reset/[masked]`); no_claim=a secret of no known shape (only the learner's secrets and the credential shapes are masked)
test('a token in a request path of a Next run leaves nothing of the path in the fact, its sentence and the journal', async (context) => {
  // Arrange
  const harness = await browserStopRun(context)
  const token = madeUpToken()
  // Act
  const pause = await pauseWithEventsAtInput(harness, (inputSentAt) =>
    harness.pageRequest.start(
      'reset',
      `${APP_ORIGIN}/reset/${token}`,
      'Fetch',
      'main',
      'GET',
      inputSentAt,
    ),
  )
  // Assert
  const fact = plain(pause.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    fact.requests.map((request) => request.path),
    ['/[masked]'],
  )
  assert.match(
    fact.sentence,
    /^Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: GET \/\[masked\] \(\d+ ms after the input, no answer yet\)\.$/,
  )
  assert.deepEqual(
    journaled(harness, 'page.request-sent').map(
      (event) => (plain(event.detail) as { path: string }).path,
    ),
    ['/[masked]'],
  )
})

// Value: protects=a learner secret the learner typed for the run leaves nothing of the page request's path, and the fact, its sentence and the journal agree (Cycle 0166 ship fixing cycle 2; Cycle 0167 ship review pass 3, D19: any cut hides the whole path): the run hands the log the URL with the fragment the protocol gives apart (request.urlFragment) and reads its learner secrets live, so a secret holding `#` is found whole, and a request with the secret escaped in a middle segment keeps nothing of its path (`/[masked]`, Cycle 0167 ship review pass 2 redesign: a path with an escape is never kept); fails_when=the run passes request.url alone, so `/search/correct` (the secret's first part) reaches the fact, or hands the log no secrets, or a part of a path is kept (`/search/[masked]` before D19, or `/users` or `/edit` of the escaped path) in the path, the sentence or the journal; no_claim=a real browser's split of the URL (the harness sends the two fields by hand)
test('a learner secret typed for the run leaves nothing of the path of a page request in the fact, its sentence and the journal alike', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [
        {
          kind: 'text',
          title: 'Password',
          selector: '#password',
          secret: 'ask-learner',
        },
      ],
      stopOperations: [1],
      controls: { '#password': { tagName: 'input', type: 'password' } },
    },
  })
  await harness.run.prepare()
  // Act
  const pause = await pauseWithEventsAtInput(
    harness,
    (inputSentAt) => {
      harness.emitPageEvent('Network.requestWillBeSent', {
        requestId: 'search',
        frameId: 'main',
        request: {
          url: `${APP_ORIGIN}/search/correct`,
          urlFragment: '#horse',
          method: 'GET',
        },
        type: 'Fetch',
        wallTime: inputSentAt,
      })
      harness.emitPageEvent('Network.requestWillBeSent', {
        requestId: 'profile',
        frameId: 'main',
        request: {
          url: `${APP_ORIGIN}/users/correct%23horse/edit?page=2`,
          method: 'GET',
        },
        type: 'Fetch',
        wallTime: inputSentAt,
      })
    },
    'correct#horse',
  )
  // Assert
  const fact = plain(pause.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    fact.requests.map((request) => request.path),
    ['/[masked]', '/[masked]'],
  )
  assert.match(
    fact.sentence,
    /^Between operation 1's input and this pause, Codebook observed the page send 2 requests to the application: GET \/\[masked\] \(\d+ ms after the input, no answer yet\); GET \/\[masked\] \(\d+ ms after the input, no answer yet\)\.$/,
  )
  assert.deepEqual(
    journaled(harness, 'page.request-sent').map(
      (event) => (plain(event.detail) as { path: string }).path,
    ),
    ['/[masked]', '/[masked]'],
  )
})

// Value: protects=the run hands the log where a redirect hop's own response came from (Cycle 0166 ship fixing cycle 2): a redirect the browser's disk cache gave reads answeredBy on the hop it ended and in its sentence; fails_when=the run passes only the redirect's status, so a cached permanent redirect reads `status 301 received` as if the server had answered it; no_claim=a real browser's redirect cache (the harness sends the events by hand)
test('the browser pause lists a redirect hop that the browser’s cache gave with where its answer came from', async (context) => {
  // Arrange
  const harness = await browserStopRun(context)
  // Act
  const pause = await pauseWithEventsAtInput(harness, (inputSentAt) => {
    harness.pageRequest.start(
      'moved',
      `${APP_ORIGIN}/old`,
      'Document',
      'main',
      'GET',
      inputSentAt,
    )
    harness.emitPageEvent('Network.requestWillBeSent', {
      requestId: 'moved',
      frameId: 'main',
      request: { url: `${APP_ORIGIN}/new`, method: 'GET' },
      type: 'Document',
      wallTime: inputSentAt,
      redirectResponse: { status: 301, fromDiskCache: true },
    })
  })
  // Assert
  const fact = plain(pause.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    fact.requests.map((request) => [
      request.path,
      request.state,
      request.status,
      request.answeredBy,
    ]),
    [
      ['/old', 'answered', 301, 'browser-cache'],
      ['/new', 'unanswered', undefined, undefined],
    ],
  )
  assert.match(
    fact.sentence,
    /GET \/old \(\d+ ms after the input, status 301 received from the browser's cache\); GET \/new \(\d+ ms after the input, no answer yet\)\.$/,
  )
})

// Value: protects=the run hands the log where each answer came from (Cycle 0166 ship review, outside voice High, structured P1): Network.requestServedFromCache, a response from the disk or the prefetch cache and one of a service worker list their request with answeredBy, a network answer without it, and the run subscribes the cache event with the others; fails_when=the run reads only the response's status or does not subscribe Network.requestServedFromCache, so a cached answer reads as the server's; no_claim=a real browser's cache (the harness sends the events by hand)
test('the browser pause lists answers of the browser’s cache and of a service worker with where they came from', async (context) => {
  // Arrange
  const harness = await browserStopRun(context)
  const requestIds = ['memory', 'disk', 'prefetch', 'worker', 'network']
  // Act
  const pause = await pauseWithEventsAtInput(harness, (inputSentAt) => {
    for (const requestId of requestIds)
      harness.pageRequest.start(
        requestId,
        `${APP_ORIGIN}/api/${requestId}`,
        'Fetch',
        'main',
        'GET',
        inputSentAt,
      )
    harness.emitPageEvent('Network.requestServedFromCache', {
      requestId: 'memory',
    })
    for (const [requestId, source] of [
      ['memory', {}],
      ['disk', { fromDiskCache: true }],
      ['prefetch', { fromPrefetchCache: true }],
      ['worker', { fromServiceWorker: true }],
      ['network', {}],
    ] as const)
      harness.emitPageEvent('Network.responseReceived', {
        requestId,
        response: { status: 200, ...source },
      })
  })
  // Assert
  const fact = plain(pause.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    fact.requests.map((request) => [
      request.path,
      request.state,
      request.answeredBy,
    ]),
    [
      ['/api/memory', 'answered', 'browser-cache'],
      ['/api/disk', 'answered', 'browser-cache'],
      ['/api/prefetch', 'answered', 'browser-cache'],
      ['/api/worker', 'answered', 'service-worker'],
      ['/api/network', 'answered', undefined],
    ],
  )
  assert.match(
    fact.sentence,
    /GET \/api\/worker \(\d+ ms after the input, status 200 received from a service worker\); GET \/api\/network \(\d+ ms after the input, status 200 received\)\.$/,
  )
  assert.equal(
    harness.pageSubscriptions.includes('Network.requestServedFromCache'),
    true,
  )
})

// Value: protects=the pause's own time is the earlier receipt of its two channels (Cycle 0166 ship review, outside voice High): a server pause the inspector reports before the adapter's stopped arrives lists no request the page sent between the two; fails_when=the cut-off is the receipt of the adapter's stopped alone, so a request sent while the server already stood still is listed as sent before the pause; no_claim=a real adapter's delay between its two channels (the harness sends the stopped at least 20 ms after the inspector's pause)
test('a request the page sends after the inspector reported a server pause and before the adapter’s stopped is not listed at that pause', async (context) => {
  // Arrange
  const harness = await entryRenderHarness(context)
  const prepared = harness.run.prepare().catch((error: unknown) => error)
  await armedEntry(harness)
  // Act: the inspector's pause comes first; the page sends a request before the adapter's stopped arrives
  harness.server!.pauseCdp({ route: '/dashboard' })
  const inspectorPausedByMs = Date.now()
  harness.pageRequest.start(
    'late',
    `${APP_ORIGIN}/dashboard/invoices`,
    'Fetch',
    'main',
    'GET',
    (inspectorPausedByMs + 5) / 1000,
  )
  await waitUntil(
    () => Date.now() > inspectorPausedByMs + 20,
    'the adapter’s stopped is late',
  )
  harness.server!.stopDap()
  const serverPause = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the published server pause',
  )
  const fact = plain(serverPause.pageRequests)
  await harness.run.stop()
  await prepared
  // Assert: the request was accepted into the entry load's window, and the inspector's earlier receipt keeps it out of this fact
  assert.deepEqual(fact, {
    available: true,
    sinceOperation: 0,
    requests: [],
    omitted: 0,
    settled: true,
    basis: 'observed',
    sentence:
      'No request of the page to the application was observed between the start of the entry load and this pause.',
  })
  assert.deepEqual(
    journaled(harness, 'page.request-sent').map((event) => {
      const { path, window } = plain(event.detail) as Record<string, unknown>
      return [path, window]
    }),
    [['/dashboard/invoices', 0]],
  )
})

// Value: protects=the fact's window follows the pause's own time (Cycle 0166 ship review, red team and adversarial): when the next operation's input is sent while a pause is still being read, the fact keeps the pause's own window and its request; fails_when=the run reads the window from the operations sent when the fact is built, so the fact names operation 2's window, lists nothing and hides the request the page sent after operation 1's input; seam=operation 2's input is sent through the run's own beforeInput hook while the browser pause is read, as the chat's next operation does during a server pause the run still reads as ready (the harness cannot reach that state through action()); no_claim=how often a chat sends an operation during a pause's inspection
test('a pause whose fact is built after the next operation’s input was sent keeps its own window and lists its request', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [SEARCH, { ...SEARCH, title: 'Next page' }],
      stopOperations: [1],
    },
  })
  await harness.run.prepare()
  const releaseRead = harness.holdCallFrameEvaluations()
  // Act: operation 1's click pauses; while the pause is read, the page's request of operation 1 arrives and operation 2's input is sent
  harness.run.action('op-1', OPERATION_ACTION)
  await waitUntil(
    () => harness.callFrameEvaluations() > 0,
    'the browser pause is being read',
  )
  harness.pageRequest.start(
    '9',
    `${APP_ORIGIN}/dashboard/invoices`,
    'Fetch',
    'main',
    'GET',
    Date.parse(journaled(harness, 'input.dispatched')[0]!.wallTime) / 1000,
  )
  await waitUntil(
    () => Date.now() > pausedAtMs(harness) + 5,
    'the pause’s own time has passed',
  )
  harness.run['operationHooks'](2, SEARCH).beforeInput()
  releaseRead()
  const pause = await browserPause(harness)
  // Assert
  const fact = plain(pause.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    {
      sinceOperation: fact.sinceOperation,
      requests: fact.requests.map((request) => [request.method, request.path]),
      dispatched: journaled(harness, 'input.dispatched').map(
        (event) =>
          (plain(event.detail) as { operationIndex: number }).operationIndex,
      ),
    },
    {
      sinceOperation: 1,
      requests: [['GET', '/dashboard/invoices']],
      dispatched: [1, 2],
    },
  )
})
