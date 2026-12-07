import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  configuredRuntimeHarness,
  type ConfiguredRuntimeHarness,
} from './utils/configuredRuntimeHarness'
import {
  armedServerThenBrowser,
  serverThenBrowserHarness,
} from './utils/entryBrowserStopHarness'
import { entryControl } from './utils/entryRenderHarness'
import {
  ADD,
  APP_ORIGIN,
  ROUTE_FILE,
  publishedPause,
  routeHandlerHit,
  routeHandlerRunHarness,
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

/** The wall time, in epoch milliseconds, at which the run first observed its first pause: the time of its `dap.stopped`. @example pausedAtMs(harness) */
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
