import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { LIST_FILE, pageStopsRun } from './utils/pageStopsRunHarness'
import { publishedPause } from './utils/routeHandlerRunHarness'
import {
  SERVER_FILE,
  sendPageRequest,
  viteServerHit,
} from './utils/viteServerRunHarness'

const SUBMIT = 'button[type=submit]'
const OPEN_ORDERS: RepositoryOperation = {
  kind: 'open',
  title: 'Open the orders',
  path: '/orders',
}

/** Answers each opened address when the test says so, with a loader of its own. */
function visits() {
  const opened: string[] = []
  const answers: (() => void)[] = []
  return {
    opened,
    openedAddress: (url: string): Promise<object> => {
      opened.push(url)
      return new Promise((resolve) => {
        answers.push(() =>
          resolve({ frameId: 'main', loaderId: `opened-${answers.length}` }),
        )
      })
    },
    answer: (): void => answers.at(-1)?.(),
  }
}

const viewOf = (run: Awaited<ReturnType<typeof pageStopsRun>>) => run.run.view()

/** Waits until an operation is done or the run has failed. */
const settled = (
  run: Awaited<ReturnType<typeof pageStopsRun>>,
  operation: number,
): Promise<unknown> =>
  waitUntil(
    () =>
      viewOf(run).status === 'failed' ||
      viewOf(run).operations![operation - 1]!.state === 'done',
    `operation ${operation} was judged`,
  )

// Value: protects=a sign-in or a saved entry is not cut off by the visit after it, which would report a signed-in visitor as sent away; fails_when=the address is opened while the answer of the operation before it is owed
test('an address is opened only once the server action before it was answered', async (context) => {
  // Arrange
  const { opened, openedAddress } = visits()
  const run = await pageStopsRun(
    context,
    {
      operations: [
        { kind: 'click', title: 'Sign in', selector: SUBMIT },
        OPEN_ORDERS,
      ],
      stopOperations: [2],
      stopPages: ['/orders'],
    },
    { entryPath: '/sign-in', openedAddress },
  )
  await run.operate()
  const action = run.sendAction('1', '/sign-in')
  await settled(run, 1)

  // Act
  // The stop is set once the wait before it is over.
  const pressed = run.press()
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  const whileOwed = [...opened]
  action.answer()
  run.emitPageEvent('Network.loadingFinished', { requestId: '1' })
  await pressed
  await waitUntil(() => opened.length > 0, 'the address was opened')

  // Assert
  assert.deepEqual(whileOwed, [])
  assert.equal(opened.length, 1)
})

// Value: protects=a sign-in that the page begins by itself while Codebook places the stops of the visit; fails_when=the page is asked only before that, and the visit cuts the sign-in off
test('an address waits also for a server action that begins while its stops are placed', async (context) => {
  // Arrange
  const { opened, openedAddress } = visits()
  let beginAction = (): void => undefined
  const run = await pageStopsRun(
    context,
    { operations: [OPEN_ORDERS], stopOperations: [1], stopPages: ['/orders'] },
    { entryPath: '/sign-in', openedAddress },
    [],
    [],
    (harness) => {
      const acknowledge = harness.acknowledgeOwnedBreakpointsInPage
      harness.acknowledgeOwnedBreakpointsInPage = (options) => {
        beginAction()
        return acknowledge(options)
      }
    },
  )
  let action: ReturnType<typeof run.sendAction> | undefined
  beginAction = (): void => {
    action = run.sendAction('1', '/sign-in')
  }

  // Act
  await run.press()
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  const whileOwed = [...opened]
  action?.answer()
  run.emitPageEvent('Network.loadingFinished', { requestId: '1' })
  await waitUntil(() => opened.length > 0, 'the address was opened')

  // Assert
  assert.deepEqual(whileOwed, [])
  assert.equal(opened.length, 1)
})

// Value: protects=a sign-in form of several fields at the page where the guard sent the visitor; fails_when=only the operation that names the page may act there
test('further operations on the declared sign-in page go on without naming it again', async (context) => {
  // Arrange
  const { openedAddress, answer } = visits()
  const run = await pageStopsRun(
    context,
    {
      operations: [
        OPEN_ORDERS,
        {
          kind: 'click',
          title: 'First field',
          selector: SUBMIT,
          page: '/sign-in',
        },
        { kind: 'click', title: 'Second field', selector: SUBMIT },
        { kind: 'click', title: 'Sign in', selector: SUBMIT },
      ],
      stopOperations: [4],
      stopPages: ['/orders'],
      signInPaths: ['/sign-in'],
    },
    { entryPath: '/', openedAddress },
  )
  await run.operate()
  run.landOn('/sign-in', 'document', 'opened-1')
  answer()
  await settled(run, 1)

  // Act
  await run.press()
  await settled(run, 2)
  await run.press()
  await settled(run, 3)

  // Assert
  assert.deepEqual([...viewOf(run).failures], [])
  assert.equal(viewOf(run).operations![2]!.state, 'done')
})

// Value: protects=a run whose layout holds a stop goes on through the sign-in page; fails_when=the landing is taken for the end of the page's judgement, so the file that the new page loads again reads as a changed one
test('a sign-in page that belongs to the path is a new document like any other', async (context) => {
  // Arrange
  const { openedAddress, answer } = visits()
  const run = await pageStopsRun(
    context,
    {
      operations: [
        OPEN_ORDERS,
        { kind: 'click', title: 'Go on', selector: SUBMIT, page: '/sign-in' },
      ],
      stopOperations: [2],
      signInPaths: ['/sign-in'],
    },
    { entryPath: '/', openedAddress },
    [],
    [],
    // The entry page loads the stop's file, as a layout does.
    (harness) => {
      harness.withholdStopModules = (): void => undefined
    },
  )
  await run.operate()

  // Act
  run.landOn('/sign-in', 'document', 'opened-1')
  answer()
  await settled(run, 1)
  run.announceSealedModule('second')
  await run.press()

  // Assert
  assert.deepEqual([...viewOf(run).failures], [])
  assert.equal(run.journaled('page.navigated-between-operations').length, 1)
})

// Value: protects=the replay names the page whose code the server runs, also for a stop that names none; fails_when=the page that still stands in the browser is told as certain; Critical finding of the review of Cycle 0204 part 2
test('a server stop of the entry page is named by the page that was opened, not by the one that stands', async (context) => {
  // Arrange
  const { opened, openedAddress, answer } = visits()
  const run = await pageStopsRun(
    context,
    {
      operations: [
        { ...OPEN_ORDERS, title: 'Look elsewhere', path: '/orders/new' },
        OPEN_ORDERS,
      ],
      stopOperations: [2],
      stopParticipants: ['server'],
    },
    {
      entryPath: '/orders',
      sourcePath: LIST_FILE,
      participant: 'server',
      serverRuntime: {},
      openedAddress,
    },
  )
  await run.press()
  await waitUntil(() => opened.length === 1, 'the first address was opened')
  run.landOn('/orders/new', 'document', 'opened-1')
  answer()
  await settled(run, 1)
  await run.press()
  await waitUntil(() => opened.length === 2, 'the second address was opened')
  run.openDocument('8', '/orders')

  // Act
  await run.pauseInServer(LIST_FILE, 'rsc', '/orders')
  const { page } = await run.pauseOf('server')

  // Assert
  assert.equal(
    JSON.stringify(page),
    '{"path":"/orders","route":"/orders","basis":"navigation"}',
  )
})

// Value: protects=a page that the browser fetches ahead is not told as the one the visitor went to; fails_when=the last visit vouches for every page the server draws meanwhile; hosted finding of pull request 552
test('a server stop is told as unconfirmed while the browser also fetches a page ahead', async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    {
      operations: [OPEN_ORDERS],
      stopOperations: [1],
      stopParticipants: ['server'],
    },
    {
      entryPath: '/orders',
      sourcePath: LIST_FILE,
      participant: 'server',
      serverRuntime: {},
      openedAddress: () => new Promise(() => undefined),
    },
  )
  await run.operate()
  run.openDocument('7', '/orders/new')
  run.emitPageEvent('Network.requestWillBeSent', {
    requestId: '8',
    frameId: 'main',
    type: 'Fetch',
    request: {
      url: 'http://localhost:4321/orders?_rsc=1',
      method: 'GET',
      headers: { rsc: '1', 'next-router-segment-prefetch': '/_tree' },
    },
  })

  // Act
  await run.pauseInServer(LIST_FILE, 'rsc', '/orders')
  const { page } = await run.pauseOf('server')

  // Assert
  assert.equal(page?.basis, 'unconfirmed')
})

/** A run that presses a button on /orders and pauses in the server's code of that press, before it opens another page. */
async function pressedRun(
  context: TestContext,
  extra: Parameters<typeof pageStopsRun>[2] = {},
) {
  const run = await pageStopsRun(
    context,
    {
      operations: [
        { kind: 'click', title: 'Add to the cart', selector: SUBMIT },
        OPEN_ORDERS,
      ],
      stopOperations: [1],
      stopParticipants: ['server'],
    },
    {
      entryPath: '/orders',
      sourcePath: LIST_FILE,
      participant: 'server',
      serverRuntime: {},
      openedAddress: () => new Promise(() => undefined),
      ...extra,
    },
  )
  await run.operate()
  return run
}

// Value: protects=the visitor's session is hidden at every stop of the server, not only in the proxy, while what the application notes in its own cookie stays the learner's to read; fails_when=only a stop in the proxy asks for the cookies, or every cookie is hidden
test('a stop of the server hides the session and leaves what else the browser keeps', async (context) => {
  // Arrange
  const run = await pressedRun(context, {
    cookies: [
      { name: 'sid', value: 'made-up-session-0001', httpOnly: true },
      { name: 'cart', value: 'blue-bicycle-and-a-bell', httpOnly: false },
      // Supabase keeps the session where the page's script can read it, a long one in numbered pieces.
      {
        name: 'sb-made-up-auth-token.0',
        value: 'made-up-piece-of-a-session',
        httpOnly: false,
      },
      // Codebook's own Chrome holds the sign-in provider's, too.
      {
        name: 'provider',
        value: 'made-up-provider-0001',
        httpOnly: true,
        domain: 'provider.example.test',
      },
    ],
    entryPath: '/orders',
  })

  // Act
  await run.pauseInServer(LIST_FILE, 'rsc', '/orders')
  await run.pauseOf('server')

  // Assert
  assert.deepEqual(
    [...run.run.learnerSecrets],
    ['made-up-session-0001', 'made-up-piece-of-a-session'],
  )
})

/** The control of a run whose limits no test here reaches. */
function wideControl(
  context: TestContext,
): Parameters<typeof configuredRuntimeHarness>[1] {
  const abort = new AbortController()
  context.after(() => abort.abort())
  const nowMs = Date.now()
  return {
    signal: abort.signal,
    deadlineAt: nowMs + 600_000,
    preparationDeadlineAt: nowMs + 300_000,
    runId: 'guarded-visit-path',
  }
}

// Value: protects=the same in the Vite dev server's process, whose stops may not name a page; fails_when=the page before is told as certain beside the request that names the new one
test('server code of a Vite app that serves an opened address is named by that address', async (context) => {
  // Arrange
  let served: unknown
  const base = await configuredRuntimeHarness(
    context,
    wideControl(context),
    [],
    {
      participant: 'server',
      adapter: 'vite-dev',
      serverRuntime: { route: null },
      entryPath: '/',
      realSourceRoot: true,
      sourcePath: SERVER_FILE,
      inspectionScope: { __codebookViteRequest: () => served },
      openedAddress: () => new Promise(() => undefined),
      operations: {
        operations: [{ ...OPEN_ORDERS, path: '/notes' }],
        stopOperations: [1],
        stopParticipants: ['server'],
      },
    },
  )
  const harness = {
    ...base,
    serves: (stamp: string | undefined): void => {
      served = stamp
    },
  }
  await harness.run.prepare()
  harness.run.action('op-1', 'repository-operation')
  await waitUntil(() => harness.inputsSeen() === 1, 'the address was opened')
  harness.serves(
    await sendPageRequest(harness, '9', 'GET', '/notes', { type: 'Document' }),
  )

  // Act
  await viteServerHit(harness, {
    hit: {
      generated: { line: 3, column: 0 },
      source: {
        line: 1,
        column: 1,
        path: join(realpathSync(harness.directory), SERVER_FILE),
      },
      hitBreakpoints: ['owned-breakpoint'],
    },
  })
  const { page } = await publishedPause(harness)

  // Assert
  assert.equal(JSON.stringify(page), '{"path":"/notes","basis":"navigation"}')
})
