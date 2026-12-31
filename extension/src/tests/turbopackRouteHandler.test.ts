import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { OPEN } from './utils/pageStopsRunHarness'
import { DRAWING, HANDLER, turbopackPageRun } from './utils/turbopackPageRun'

const ROUTE_FILE = 'app/api/orders/route.ts'

/** A run whose one press sends a request to the route handler in which its only stop stands. */
async function pressThatPosts(context: TestContext) {
  const run = await turbopackPageRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1],
      stopParticipants: ['server'],
    },
    { participant: 'server', serverRuntime: {}, sourcePath: ROUTE_FILE },
  )
  await run.operate()
  return {
    ...run,
    /** The page sends its request. */
    post: (id: string): void =>
      run.pageRequest.start(
        id,
        'http://localhost:4321/api/orders',
        'Fetch',
        'main',
        'POST',
      ),
  }
}

// Value: protects=a question about the server's answer to a press is shown on Turbopack too: the handler pauses in the first request that builds it, with its method, route and values; fails_when=the hit is taken for nobody's because the script's address names no file, or the script runs on before the debugger placed the stop; no_claim=what a real debugger sends
test('a route handler pauses on Turbopack in the request that the page sent after the press', async (context) => {
  // Arrange
  const run = await pressThatPosts(context)
  run.post('31')
  const chunk = await run.loadInServer('[root-of-the-server]__orders._.js', [
    await run.moduleOf('app/orders/page.tsx', 'app-rsc'),
    await run.moduleOf(ROUTE_FILE, 'app-route'),
  ])

  // Act
  run.standAtStart(chunk)
  await run.placeInServer(ROUTE_FILE)
  await run.untilJournaled('page-stop.chunk-held')
  await run.pauseInServer(chunk, ROUTE_FILE, 'const nextTheme', {
    next: HANDLER('/api/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  const [held] = run.journaled('page-stop.chunk-held')
  assert.deepEqual(held?.declaredIndexes, [0])
  assert.equal(pause.execution, 'route-handler')
  assert.deepEqual(
    { ...pause.routeHandler },
    { method: 'POST', route: '/api/orders', path: '/api/orders' },
  )
  assert.equal(pause.values['value:nextTheme'], 'dark')
  assert.deepEqual([...run.run.view().failures], [])
  const [published] = run.journaled('route-handler.published')
  assert.equal(
    published?.module,
    '[project]/app/api/orders/route.ts [app-route] (ecmascript)',
  )
  // Nothing waits any more, so no further script is held.
  assert.deepEqual(run.server!.runtimeBreakpoints(), [])
})

// Value: protects=a handler that awaits first, as most do: Next's caller then stands on the async stack alone; fails_when=only the frames of the moment are read, and the hit goes on as nobody's
test('a route handler pauses on Turbopack behind an await', async (context) => {
  // Arrange
  const run = await pressThatPosts(context)
  run.post('31')
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(ROUTE_FILE, 'app-route'),
  ])

  // Act
  await run.pauseInServer(chunk, ROUTE_FILE, 'const nextTheme', {
    next: { ...HANDLER('/api/orders'), isAfterAwait: true },
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.execution, 'route-handler')
  assert.equal(pause.routeHandler?.method, 'POST')
  // Its script was there before the press, so nothing but the pause says that no script has to be held any more.
  await waitUntil(
    () => run.server!.runtimeBreakpoints().length === 0,
    'the server is held at no script any more',
  )
})

// Value: protects=a handler that reads a streamed request part by part pauses on Turbopack behind the loop; fails_when=its caller has to stand on a stack of which the debugger keeps 32 across an await; seam=measured with 50 parts in Next 16.5.3, 2027-01-01
test('a route handler pauses on Turbopack behind more awaits than the debugger keeps', async (context) => {
  // Arrange
  const run = await pressThatPosts(context)
  run.post('31')
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(ROUTE_FILE, 'app-route'),
  ])

  // Act
  await run.pauseInServer(chunk, ROUTE_FILE, 'const nextTheme', {
    next: { ...HANDLER('/api/orders'), callers: [], isCallerLost: true },
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(
    { ...pause.routeHandler },
    { method: 'POST', route: '/api/orders', path: '/api/orders' },
  )
})

// Value: protects=a handler that the learner edits during the run costs its stop and not the run, and the miss says that the file changed; fails_when=a hit that nothing proves is published, and the run ends with "The paused script does not hold the declared module"
test('a route handler that was edited during the run goes on, and the miss says so', async (context) => {
  // Arrange
  const run = await pressThatPosts(context)
  run.post('31')
  const handler = await run.moduleOf(ROUTE_FILE, 'app-route')
  const chunk = await run.loadInServer('_orders._.js', [
    {
      ...handler,
      source: {
        ...handler.source!,
        text: `${handler.source!.text}\nconst added = 1\n`,
      },
    },
  ])

  // Act
  await run.pauseInServer(chunk, ROUTE_FILE, 'const nextTheme', {
    next: HANDLER('/api/orders'),
  })
  await run.untilJournaled('breakpoint.route-handler-resumed')
  run.advance(20_000)
  const [stop] = await waitUntil(
    () => run.run.view().stopsNotReached,
    'the stop was given up',
  )

  // Assert
  assert.deepEqual([...run.run.view().failures], [])
  assert.match(
    stop?.reason ?? '',
    /\(source-changed\)\. The file changed during the run/,
  )
})

// Value: protects=a page that calls a function of the handler's file is not shown as the handler, and the learner reads that the page ran the line; fails_when=the first run of the line takes the stop, or the miss names possible causes alone; seam=Turbopack compiles the file once more for the page
test('a line of a route handler’s file that a page runs is no pause of the handler, and the miss says so', async (context) => {
  // Arrange
  const run = await pressThatPosts(context)
  const chunk = await run.loadInServer('_page._.js', [
    await run.moduleOf(ROUTE_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, ROUTE_FILE, 'const nextTheme', {
    next: DRAWING('/orders'),
  })
  await run.untilJournaled('breakpoint.route-handler-resumed')
  run.advance(20_000)
  const [stop] = await waitUntil(
    () => run.run.view().stopsNotReached,
    'the stop was given up',
  )

  // Assert
  assert.deepEqual(run.journaled('page-stop.unproven'), [
    { declaredIndex: 0, reason: 'page-code', detail: '/orders' },
  ])
  assert.match(
    stop?.reason ?? '',
    /Codebook let its breakpoint go on 1 time \(page-code\)\. A page ran the line, and the stop belongs to the route handler: declare it in the handler's own function\./,
  )
  assert.deepEqual(run.server!.runtimeBreakpoints(), [])
})

// Value: protects=the learner's window while the server is held at a script: no tab with the text of a build file, no lost preview, the keyboard stays; and the stop itself still opens its file; fails_when=the hold reaches the editor as any other pause, or the hint is set on the learner's own stop, too; seam=VS Code 1.151.1, Cursor 3.37.9 and Devin 3.18.13 open the file of a pause unless its `stopped` says preserveFocusHint, read in their bundles 2027-01-01
for (const order of ['cdp-first', 'dap-first'] as const)
  test(`the editor opens no file while the server is held at a script, and opens the one of the stop (${order})`, async (context) => {
    // Arrange
    const run = await pressThatPosts(context)
    run.post('31')
    const chunk = await run.loadInServer('_orders._.js', [
      await run.moduleOf(ROUTE_FILE, 'app-route'),
    ])

    // Act
    run.standAtStart(chunk, order)
    await run.placeInServer(ROUTE_FILE)
    await run.untilJournaled('page-stop.chunk-held')
    await run.pauseInServer(chunk, ROUTE_FILE, 'const nextTheme', {
      next: HANDLER('/api/orders'),
    })
    await run.pauseOf('server')

    // Assert
    assert.deepEqual(
      run.server!.stoppedBodies().map((body) => body.preserveFocusHint),
      [true, undefined],
    )
  })

// Value: protects=the learner sees the code of the stop although scripts are held still, whichever word on the pause comes first; fails_when=every pause of the server counts as a hold while the runtime's own report is on its way, and the editor shows no file at the stop
test('the editor opens the file of a stop that the debugger tells before the runtime does', async (context) => {
  // Arrange
  const run = await pressThatPosts(context)
  run.post('31')
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(ROUTE_FILE, 'app-route'),
  ])
  const isHeld = run.server!.runtimeBreakpoints().length > 0

  // Act
  await run.pauseInServer(chunk, ROUTE_FILE, 'const nextTheme', {
    next: HANDLER('/api/orders'),
    order: 'dap-first',
  })
  await run.pauseOf('server')

  // Assert
  assert.equal(isHeld, true)
  assert.deepEqual(
    run.server!.stoppedBodies().map((body) => body.preserveFocusHint),
    [undefined],
  )
})
