import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { OPEN, pageStopsRun } from './utils/pageStopsRunHarness'

/** A run of two presses: the second one acts on the page that the first one opens, when `page` names it. */
function twoPresses(context: TestContext, page?: string) {
  return pageStopsRun(context, {
    operations: [OPEN, { ...OPEN, title: 'Create', page }],
    stopOperations: [2],
    stopPages: ['/orders/new'],
  })
}

/** Waits until the run offers the next operation. */
const untilReady = (run: Awaited<ReturnType<typeof twoPresses>>) =>
  waitUntil(
    () => run.run.view().status === 'ready',
    'the run is ready for the next operation',
  )

// Value: protects=a path that a plain link or form crosses stays one run; fails_when=the load ends the run, or the next press goes into the page before
test('a page that loads anew between two operations is part of the run when the next operation names it', async (context) => {
  // Arrange
  const run = await twoPresses(context, '/orders/new')
  await run.operate()
  await untilReady(run)

  // Act
  run.commitMainFrame('/orders/new')
  await run.operate()
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(pause.page)), {
    path: '/orders/new',
    route: '/orders/new',
    basis: 'address',
  })
  assert.deepEqual(run.journaled('page.navigated-between-operations'), [
    { operationIndex: 1 },
  ])
  assert.deepEqual(
    [...run.run.view().operations!].map(({ page }) => page),
    ['/orders', '/orders/new'],
  )
})

// Value: protects=an input never lands in a page the chat did not mean, and the chat reads which field makes the load a part of the path; fails_when=the run goes on in the new page, or the refusal names no way out
test('a page that loads anew before an operation that names no page ends the run and names the field', async (context) => {
  // Arrange
  const run = await twoPresses(context)
  await run.operate()
  await untilReady(run)

  // Act
  run.commitMainFrame('/orders/new')
  await waitUntil(() => run.run.view().status === 'failed', 'the run ended')

  // Assert
  assert.equal(run.inputsSeen(), 1)
  assert.equal(
    run.run.view().failures[0],
    'NAVIGATION_BEFORE_LAST_OPERATION: The page loaded a new document after operation 1 and before operation 2 could be sent, so the next operation would act on another page. When that page is part of the path, declare it as operations[1].page.',
  )
})

// Value: protects=nobody follows a page that Chrome does not tell of: without its requests the first picture of another site could be kept; fails_when=the declared page lets any document pass
test("another site ends the run when Chrome tells nothing of the page's requests, whatever page the next operation names", async (context) => {
  // Arrange
  const run = await twoPresses(context, '/orders/new')
  await run.operate()
  await untilReady(run)

  // Act
  run.landOn('https://pay.example.test/checkout?order=7', 'document')
  await waitUntil(() => run.run.view().status === 'failed', 'the run ended')

  // Assert
  assert.equal(run.inputsSeen(), 1)
  assert.equal(
    run.run.view().failures[0],
    'NAVIGATION_BEFORE_LAST_OPERATION: The page went to another site after operation 1 and before operation 2 could be sent. Codebook follows no path over another site here: end the run with operation 1, or declare a path that stays in the application.',
  )
  assert.doesNotMatch(
    JSON.stringify(run.run.view().failures),
    /pay\.example\.test/,
  )
})

// Value: protects=the App Router shows the next page a while after the press: the second input waits for it; fails_when=the input goes to the page that still stands
test('an operation waits until the page it names is shown', async (context) => {
  // Arrange
  const run = await twoPresses(context, '/orders/new')
  await run.operate()
  await untilReady(run)

  // Act
  const pressed = run.operate()
  await waitUntil(() => run.readyStateReads() > 2, 'the wait looked twice')
  const inputsWhileWaiting = run.inputsSeen()
  run.landOn('/orders/new', 'within-document')
  await pressed

  // Assert
  assert.equal(inputsWhileWaiting, 1)
  assert.equal(run.run.view().operations?.[1]?.page, '/orders/new')
})

// Value: protects=a refused form stays on its page: the chat reads where the browser stands and nothing was sent; fails_when=the input is sent anyway, or the wait ends without a word of the page
test('an operation whose page never comes is refused with the path that stands there', async (context) => {
  // Arrange
  const run = await twoPresses(context, '/orders/[id]')
  await run.operate()
  await untilReady(run)

  // Act: the form page is no page of the route beside it.
  run.landOn('/orders/new', 'within-document')
  run.run.action('op-2', 'repository-operation')
  await waitUntil(
    () => run.run.view().operationFailure,
    'the operation was refused',
    15_000,
  )

  // Assert
  assert.equal(run.inputsSeen(), 1)
  assert.equal(
    run.run.view().failures[0],
    'OPERATION_PAGE_NOT_SHOWN: Operation 2 was not sent: it declares the page /orders/[id], and after 10 s the browser still shows /orders/new.',
  )
  assert.equal(run.run.view().operationFailure?.path, 'operations[1].page')
})

// Value: protects=a page can load anew after the button was found and before the press: the same place of the new page is another button; fails_when=the press is sent into the new document
test('a page that loads anew after the control was found gets no input', async (context) => {
  // Arrange: the first operation, before which a load is nobody's result.
  const run = await pageStopsRun(context, {
    operations: [{ ...OPEN, page: '/orders' }],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  run.commitMainFrame('/orders')
  // The last step before the input waits for the page once more; meanwhile the page is replaced.
  const steps = run.run as unknown as {
    armSecretGateIfRequired(...steps: unknown[]): Promise<void>
  }
  const arm = steps.armSecretGateIfRequired.bind(run.run)
  steps.armSecretGateIfRequired = async (...given): Promise<void> => {
    await arm(...given)
    run.commitMainFrame('/orders')
  }

  // Act
  await run.press()
  await waitUntil(
    () => run.run.view().operationFailure,
    'the operation was refused',
  )

  // Assert
  assert.equal(run.inputsSeen(), 0)
  assert.equal(
    run.run.view().failures[0],
    'OPERATION_DOCUMENT_CHANGED: Operation 1 (Open) was not sent: the page changed after its control was found.',
  )
})

// Value: protects=a page of a Vite application that a link or a form loads anew is part of the path, and the reload Vite makes by itself stays a failure; fails_when=the load ends the run, or a reload passes
for (const [reason, outcome] of [
  ['anchorClick', 'goes on'],
  ['reload', 'ends'],
] as const)
  test(`a Vite run whose next operation names its page ${outcome} when the page loads for ${reason}`, async (context) => {
    // Arrange
    const run = await pageStopsRun(
      context,
      {
        operations: [OPEN, { ...OPEN, title: 'Create', page: '/' }],
        stopOperations: [2],
      },
      { adapter: 'vite-dev', entryPath: '/' },
    )
    await run.operate()
    await untilReady(run)

    // Act
    run.loadNextPage(reason, 'second')
    if (outcome === 'goes on') await run.operate()
    else
      await waitUntil(() => run.run.view().status === 'failed', 'the run ended')

    // Assert
    assert.equal(run.inputsSeen(), outcome === 'goes on' ? 2 : 1)
    assert.equal(
      /^VITE_PAGE_RELOADED/.test(run.run.view().failures[0] ?? ''),
      outcome === 'ends',
    )
  })

// Value: protects=the chat of a Vite application reads which field keeps a followed link in the path, and not that Vite reloaded the page; fails_when=every load of a Vite page is told as a reload
test('a link of a Vite page that loads anew before an operation without a page ends the run and names the field', async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    { operations: [OPEN, { ...OPEN, title: 'Create' }], stopOperations: [2] },
    { adapter: 'vite-dev', entryPath: '/' },
  )
  await run.operate()
  await untilReady(run)

  // Act
  run.loadNextPage('anchorClick', 'second')
  await waitUntil(() => run.run.view().status === 'failed', 'the run ended')

  // Assert
  assert.equal(run.inputsSeen(), 1)
  assert.equal(
    run.run.view().failures[0],
    'NAVIGATION_BEFORE_LAST_OPERATION: The page loaded a new document after operation 1 and before operation 2 could be sent, so the next operation would act on another page. When that page is part of the path, declare it as operations[1].page.',
  )
})

// Value: protects=the replay tells on which page the result stands, which no pause shows; fails_when=the result is left on the page of the last stop
test('a finished run tells the page its result was seen on', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  await run.operate()
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm()
  const { pause } = await run.pauseOf('browser')
  const whilePaused = run.run.view().resultPage
  run.landOn('/orders/new', 'within-document')

  // Act
  await run.run.continue('browser', pause)
  await waitUntil(
    () => run.run.view().status === 'completed',
    'the run completed',
  )

  // Assert
  assert.equal(whilePaused, undefined)
  assert.equal(run.run.view().resultPage, '/orders/new')
})

// Value: protects=the replay never names a page beside a picture that shows another one; fails_when=the address that stands after the picture was saved is taken for the picture's
test('a result whose page goes on while its picture is taken names no page', async (context) => {
  // Arrange
  let isResultTaken = false
  const run: Awaited<ReturnType<typeof pageStopsRun>> = await pageStopsRun(
    context,
    { operations: [OPEN], stopOperations: [1], stopPages: ['/orders/new'] },
    {
      onScreenshot: () => {
        if (isResultTaken) run.landOn('/orders', 'within-document')
      },
    },
  )
  await run.operate()
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm()
  const { pause } = await run.pauseOf('browser')
  run.landOn('/orders/new', 'within-document')
  isResultTaken = true

  // Act
  await run.run.continue('browser', pause)
  await waitUntil(
    () => run.run.view().status === 'completed',
    'the run completed',
  )

  // Assert
  assert.equal(run.run.view().resultPage, undefined)
})

// Value: protects=the same button stands on the record before and on the one that comes, and an approval is never pressed on the wrong one; fails_when=the address that still stands is enough for the input
test('an operation is not sent into the page before while the next page of the same route is asked for', async (context) => {
  // Arrange: "Next order" leads from one order to another, and both have the button.
  const run = await pageStopsRun(
    context,
    {
      operations: [OPEN, { ...OPEN, title: 'Approve', page: '/orders/[id]' }],
      stopOperations: [2],
      stopPages: ['/orders/[id]'],
    },
    { entryPath: '/orders/17' },
  )
  await run.operate()
  const next = run.follow('18', '/orders/18')
  await untilReady(run)

  // Act
  const pressed = run.operate()
  await sleep(1_500)
  const inputsWhileAsked = run.inputsSeen()
  next.answer()
  run.landOn('/orders/18', 'within-document')
  await pressed

  // Assert
  assert.equal(inputsWhileAsked, 1)
  assert.equal(run.run.view().operations?.[1]?.page, '/orders/18')
})

// Value: protects=the chat sends the next operation at once, and its stop stands in code that the page also runs when it is first drawn; fails_when=that drawing ends the run, or is shown as what the input led to
test('the first drawing of a page does not hit the stop of the operation that waits for it', async (context) => {
  // Arrange
  const run = await twoPresses(context, '/orders/new')
  await run.operate()
  await untilReady(run)

  // Act
  const page = run.follow('22', '/orders/new')
  const pressed = run.operate()
  await sleep(700)
  const requestedBeforeThePage = run.ownedBreakpointsRequested()
  page.answer()
  run.landOn('/orders/new', 'within-document')
  await pressed
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.equal(requestedBeforeThePage, 0)
  assert.equal(pause.page?.path, '/orders/new')
})

// Value: protects=a press on a page that still loads its scripts: a drive of Cycle 0204 part 3 saw the debugger step on through Next's bundle without end, because it took its own pause at the start of a module for somebody's; fails_when=the stops of an operation are placed while the page loads; no_claim=the debugger's own race
test('the stops of an operation are placed once the page has loaded', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  run.setDocumentReadyState('loading')

  // Act
  const pressed = run.operate()
  await sleep(700)
  const placedWhileLoading = run.ownedBreakpointsRequested()
  const inputsWhileLoading = run.inputsSeen()
  run.setDocumentReadyState('complete')
  await pressed

  // Assert
  assert.deepEqual([placedWhileLoading, inputsWhileLoading], [0, 0])
  assert.equal(run.ownedBreakpointsRequested(), 1)
  assert.equal(run.inputsSeen(), 1)
})
