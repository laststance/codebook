import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import type { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { pageStopsRun } from './utils/pageStopsRunHarness'

const ORIGIN = 'http://localhost:4321'
const PROXY = 'proxy.ts'
/** The visit of the guarded page, as a learner types its address. */
const VISIT: RepositoryOperation = {
  kind: 'open',
  title: 'Open the orders',
  path: '/orders?tab=open',
}
/** What Next tells of the request that the visit led to. */
const VISITED = {
  address: `${ORIGIN}/orders?tab=open`,
  isPrefetch: false,
  cookies: '',
}
/** The loader of the document that answers the visit. */
const LOADER = 'opened-1'

/** What Chrome answers a visit with; by default the frame and the new document's loader. */
type VisitAnswer = { errorText?: string; isDownload?: boolean }

/**
 * A run that stands on the sign-in page and opens an address: the browser asks for its document, and answers once the test lets it.
 * @returns The run, with `opened` for the visits so far and `answer` for the end of the latest one.
 */
async function visitRun(
  context: TestContext,
  operations: RepositoryOperation[],
  {
    stopFile = PROXY,
    firstStopRunsIn,
    signInPaths,
    ...extra
  }: {
    stopFile?: string
    firstStopRunsIn?: 'proxy'
    signInPaths?: string[]
  } & Partial<Parameters<typeof configuredRuntimeHarness>[3]> = {},
) {
  const opened: string[] = []
  let answer = (_answer: VisitAnswer = {}): void => {
    throw new Error('Nothing was opened.')
  }
  const run = await pageStopsRun(
    context,
    {
      operations,
      stopOperations: [1],
      stopParticipants: ['server'],
      stopPages: ['/orders'],
      firstStopRunsIn,
      signInPaths,
    },
    {
      entryPath: '/sign-in',
      sourcePath: stopFile,
      participant: 'server',
      serverRuntime: {},
      openedAddress: (url) => {
        opened.push(url)
        return new Promise((resolve) => {
          answer = (value = {}): void =>
            resolve({ frameId: 'main', loaderId: LOADER, ...value })
        })
      },
      ...extra,
    },
  )
  return {
    run,
    opened,
    answer: (value?: VisitAnswer): void => answer(value),
    /** Sends the visit and waits until the browser was asked for the address. */
    async visit(): Promise<void> {
      const before = opened.length
      await run.press()
      await waitUntil(() => opened.length > before, 'the address was opened')
    },
  }
}

const viewOf = (run: Awaited<ReturnType<typeof visitRun>>['run']) =>
  run.run.view()

// Value: protects=the question who is let in: the visit without a sign-in pauses in the project's proxy, and the run says where the application sent the visitor; fails_when=the pause is refused, named by another page, taken for a render, or the redirect is not told
test('opening a guarded page pauses in the proxy, and the redirect to the sign-in page is told as observed', async (context) => {
  // Arrange
  const { run, answer, visit, opened } = await visitRun(context, [VISIT])

  // Act
  await visit()
  const document = run.openDocument('7', '/orders?tab=open')
  await run.pauseInProxy(PROXY, VISITED)
  const { pause } = await run.pauseOf('server')
  const paused = viewOf(run).snapshots.at(-1)!
  const whilePaused = viewOf(run).operations![0]!.redirects
  await run.run.continue('server', pause)
  document.redirect('/sign-in?from=%2Forders')
  run.landOn('/sign-in?from=%2Forders', 'document', LOADER)
  answer()
  await waitUntil(() => viewOf(run).status === 'completed', 'the run completed')

  // Assert
  // The stand-in page stands on the loopback address of its server.
  assert.deepEqual(opened, ['http://127.0.0.1:4321/orders?tab=open'])
  assert.deepEqual(
    JSON.parse(
      JSON.stringify({
        execution: paused.execution,
        attribution: paused.attribution,
        operationIndex: paused.operationIndex,
        page: paused.page,
      }),
    ),
    {
      execution: 'proxy',
      attribution: 'after-operation',
      operationIndex: 1,
      page: { path: '/orders', route: '/orders', basis: 'navigation' },
    },
  )
  assert.equal(whilePaused, undefined)
  assert.equal(
    JSON.stringify(viewOf(run).operations![0]!.redirects),
    '[{"status":307,"from":"/orders","to":"/sign-in"}]',
  )
  assert.equal(viewOf(run).resultPage, '/sign-in')
})

for (const { says, guarded, reason } of [
  {
    says: 'the sign-in page, which the proxy looks at too',
    guarded: {
      address: `${ORIGIN}/sign-in`,
      isPrefetch: false,
      cookies: '',
    },
    reason: 'other-page',
  },
  {
    says: 'a prefetch of the page',
    guarded: { address: `${ORIGIN}/orders`, isPrefetch: true, cookies: '' },
    reason: 'no-visit',
  },
  {
    says: 'a request that Next names nowhere, whose cookies nobody knows',
    guarded: {},
    reason: 'unread-request',
  },
])
  // Value: protects=the pause belongs to the visit and to nothing else that passes the proxy; fails_when=the first request that runs the line is shown
  test(`a pause in the proxy for ${says} is let go on`, async (context) => {
    // Arrange
    const { run, visit } = await visitRun(context, [VISIT])
    await visit()
    run.openDocument('7', '/orders?tab=open')

    // Act
    await run.pauseInProxy(PROXY, guarded)
    await waitUntil(
      () => run.journaled('breakpoint.page-stop-resumed').length === 1,
      'the hit was let go on',
    )
    await run.pauseInProxy(PROXY, VISITED)
    await run.pauseOf('server')

    // Assert
    assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
      { reason, declaredIndex: 0 },
    ])
    assert.equal(viewOf(run).snapshots.length, 1)
  })

for (const { says, adapterPauseMs } of [
  { says: 'for a moment', adapterPauseMs: 50 },
  { says: 'longer than a stop is looked for', adapterPauseMs: 1_300 },
])
  // Value: protects=a stop in the middleware of an application on the Edge runtime, which compiles WebAssembly while that code runs; fails_when=the debugger's own pause there is taken for the one it announced, so the stop is let go on; seen once in four drives of Next 14.2.35
  test(`a pause that the debugger holds for itself ${says} does not cost the stop`, async (context) => {
    // Arrange
    const { run, visit } = await visitRun(context, [VISIT])
    await visit()
    run.openDocument('7', '/orders?tab=open')
    const hit = await run.readyInServer(PROXY, 'middleware', '', {
      guarded: VISITED,
      adapterPauseMs,
    })

    // Act
    hit()
    await run.pauseOf('server')

    // Assert
    assert.equal(viewOf(run).snapshots.at(-1)?.execution, 'proxy')
    assert.deepEqual(run.journaled('breakpoint.react-copy'), [])
  })

// Value: protects=the visitor's session where the learner's own breakpoint keeps the proxy paused for a request that is not the stop's; fails_when=only a published pause hides the cookies; hosted finding of pull request 552
test('the cookies of a hit that is let go on are hidden, too, where it stays paused for the learner', async (context) => {
  // Arrange
  const { run, visit } = await visitRun(context, [VISIT])
  await visit()
  run.openDocument('7', '/orders?tab=open')
  const hit = await run.readyInServer(PROXY, 'middleware', '', {
    guarded: {
      address: `${ORIGIN}/help`,
      isPrefetch: false,
      cookies: 'sid=made-up-session-0009',
    },
    learnersBreakpoint: 'the-learners-own',
  })

  // Act
  hit()
  await waitUntil(
    () => run.run.learnerSecrets.size > 0,
    'the cookies of the request are hidden',
  )

  // Assert
  assert.deepEqual([...run.run.learnerSecrets], ['made-up-session-0009'])
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [])
})

// Value: protects=a helper that pages use too is shown where the proxy runs it, and only there; fails_when=runsIn is not read, or the copy of the page counts
test('a stop in a file the proxy imports waits for the copy that the proxy runs', async (context) => {
  // Arrange
  const { run, visit } = await visitRun(context, [VISIT], {
    stopFile: 'lib/session.ts',
    firstStopRunsIn: 'proxy',
  })
  await visit()
  run.openDocument('7', '/orders?tab=open')

  // Act
  await run.pauseInServer('lib/session.ts', 'rsc', '/orders')
  await waitUntil(
    () => run.journaled('breakpoint.page-stop-resumed').length === 1,
    'the hit was let go on',
  )
  await run.pauseInProxy('lib/session.ts', VISITED)
  await run.pauseOf('server')

  // Assert
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'outside-guard', declaredIndex: 0 },
  ])
  assert.equal(viewOf(run).snapshots.at(-1)?.execution, 'proxy')
})

// Value: protects=the learner's session never stands in a recording, whatever the proxy calls the cookie, also a new one that Next's server passes on before the browser has it; fails_when=only the browser is asked, or after the pause was read, or nobody
test('the cookies of the request and of the page are secrets before a pause in the proxy is shown', async (context) => {
  // Arrange
  const { run, visit } = await visitRun(context, [VISIT], {
    cookies: [
      { name: 'sid', value: 'made-up-session-0001' },
      { name: 'theme', value: 'dark' },
      // The page to go on to, which the run itself opens.
      { name: 'after', value: '%2Forders%3Ftab%3Dopen' },
    ],
  })
  await visit()
  run.openDocument('7', '/orders?tab=open')

  // Act
  await run.pauseInProxy(PROXY, {
    ...VISITED,
    cookies: 'theme=dark; new=made-up-session%3D0002',
  })
  await run.pauseOf('server')

  // Assert
  assert.deepEqual([...run.run.learnerSecrets].sort(), [
    'made-up-session%3D0002',
    'made-up-session-0001',
    'made-up-session=0002',
  ])
})

// Value: protects=the question whether an entry survives a reload; fails_when=the result that stands before the page is opened refuses the operation, or is read in the page before
test('a page is opened again although its result stands already, and the result is read in the new page', async (context) => {
  // Arrange
  const { run, answer, visit } = await visitRun(context, [VISIT], {
    resultStands: true,
  })

  // Act
  await visit()
  run.openDocument('7', '/orders?tab=open')
  await run.pauseInProxy(PROXY, VISITED)
  const { pause } = await run.pauseOf('server')
  await run.run.continue('server', pause)
  const beforeTheAnswer = { ...viewOf(run).operations![0]! }
  run.landOn('/orders?tab=open', 'document', LOADER)
  answer()
  await waitUntil(() => viewOf(run).status === 'completed', 'the run completed')

  // Assert
  assert.deepEqual(
    { ack: beforeTheAnswer.ack, effect: beforeTheAnswer.effect },
    { ack: 'pending', effect: 'pending' },
  )
  assert.equal(viewOf(run).operations![0]!.effect, 'after-verified')
  assert.equal(viewOf(run).resultPage, '/orders')
})

// Value: protects=the learner hears that the address showed no page, and the run never asks for it twice; fails_when=a download counts as the page that came, or the address is opened again
test('an address that shows no page ends the run and says so', async (context) => {
  // Arrange
  const { run, answer, visit, opened } = await visitRun(context, [VISIT])
  await visit()

  // Act
  answer({ errorText: 'net::ERR_ABORTED' })
  await waitUntil(() => viewOf(run).status === 'failed', 'the run ended')

  // Assert
  assert.equal(
    viewOf(run).failures[0],
    'OPERATION_ADDRESS_NOT_OPENED: Operation 1 (Open the orders) opened /orders?tab=open, and the browser showed no new page (net::ERR_ABORTED). The address may be a download, answer without a page, or the server ended; Codebook does not open it again.',
  )
  assert.equal(opened.length, 1)
})

// Value: protects=an opened page is not kept back by a page that asks whether it may be left, and no other question of a page is answered for the learner; fails_when=the visit waits for good, or an alert or a page that leaves by itself is answered
test('a page that asks before it is left is left for an opened address alone', async (context) => {
  // Arrange
  const { run, visit, answer } = await visitRun(context, [VISIT])
  const ask = (type: string): void =>
    run.emitPageEvent('Page.javascriptDialogOpening', { type })
  ask('beforeunload')

  // Act
  await visit()
  ask('alert')
  ask('beforeunload')
  run.landOn('/orders?tab=open', 'document', LOADER)
  answer()
  await waitUntil(
    () => viewOf(run).operations![0]!.ack === 'yes',
    'the visit was answered',
  )
  ask('beforeunload')

  // Assert
  assert.deepEqual(run.dialogAnswers, [true])
})

for (const { says, page, ends } of [
  {
    says: 'goes on when the next operation names it',
    page: '/sign-in',
    ends: false,
  },
  {
    says: 'ends the run when the next operation names another page',
    page: '/orders',
    ends: true,
  },
])
  // Value: protects=signing in at the guard is a part of the path that the learner asked about, and a session that is over is still told; fails_when=every landing there ends the run, or none does
  test(`a visit that lands on a declared sign-in page ${says}`, async (context) => {
    // Arrange
    const { run, visit, answer } = await visitRun(
      context,
      [VISIT, { kind: 'click', title: 'Go on', selector: '#go', page }],
      { entryPath: '/', signInPaths: ['/sign-in'], stopFile: PROXY },
    )

    // Act
    await visit()
    run.landOn('/sign-in', 'document', LOADER)
    answer()
    await waitUntil(
      () =>
        viewOf(run).status === 'failed' ||
        viewOf(run).operations![0]!.ack === 'yes',
      'the visit was judged',
    )

    // Assert
    assert.deepEqual(
      [
        // Copied into an array of this realm, which the comparison asks for.
        [...viewOf(run).failures].map((failure) => failure.split(':')[0]),
        viewOf(run).operations![0]!.ack === 'yes',
      ],
      ends ? [['SIGN_IN_REQUIRED(no-saved-session)'], false] : [[], true],
    )
  })

// Value: protects=the same question in a Vite application: the page that was opened is the result, and not a reload Vite made by itself; fails_when=the load ends the run
test('a Vite page is opened again as the last operation of its run', async (context) => {
  // Arrange
  let answer = (_answer: object): void => undefined
  const run = await pageStopsRun(
    context,
    {
      operations: [{ kind: 'open', title: 'Load it again', path: '/' }],
      stopOperations: [1],
    },
    {
      adapter: 'vite-dev',
      entryPath: '/',
      resultStands: true,
      openedAddress: () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    },
  )

  // Act
  await run.operate()
  run.landOn('/', 'document', LOADER)
  answer({ frameId: 'main', loaderId: LOADER })
  await waitUntil(
    () => viewOf(run).operations![0]!.ack === 'yes' || viewOf(run).failures[0],
    'the page was opened',
  )

  // Assert
  assert.deepEqual([...viewOf(run).failures], [])
  assert.equal(viewOf(run).operations![0]!.ack, 'yes')
})
