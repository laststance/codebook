import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { LIST_FILE, OPEN, pageStopsRun } from './utils/pageStopsRunHarness'

const OTHER = 'http://127.0.0.1:4555'
/** Everything of the other site that must stand nowhere. */
const TRACES = /127\.0\.0\.1:4555|authorize|client=shop|widget/

const GO_ON: RepositoryOperation = {
  ...OPEN,
  title: 'Create',
  page: '/orders/new',
}

type Run = Awaited<ReturnType<typeof pageStopsRun>>

const viewOf = (run: Run) => run.run.view()

/** The page asks for the other site's sign-in and shows it. */
function leave(run: Run): void {
  run.openDocument('7', '/start').redirect(`${OTHER}/authorize?client=shop`)
  run.landOn(`${OTHER}/authorize?client=shop`, 'document', 'loader-7')
}

/** The other site leads back, and the application's page stands. */
function comeBack(run: Run, path: string): void {
  run.openDocument('8', '/callback?code=made-up-code-0001')
  run.landOn(path, 'document', 'loader-8')
}

/** A run of two presses whose first one leads over another site. */
function twoPresses(context: TestContext, second = GO_ON) {
  return pageStopsRun(context, {
    operations: [{ ...OPEN, title: 'Sign in elsewhere' }, second],
    stopOperations: [2],
    stopPages: ['/orders/new'],
  })
}

const untilReady = (run: Run) =>
  waitUntil(
    () => viewOf(run).status === 'ready',
    'the run is ready for the next operation',
  )

// Value: protects=one question about a sign-in at a service that knows the visitor is one run: it goes on with the application's next page and tells nothing of the service; fails_when=the other site ends the run, or its address stands in the journal or the run
test('a path over another site that leads back goes on, and nothing of that site is told', async (context) => {
  // Arrange
  const run = await twoPresses(context)
  await run.operate()
  await untilReady(run)

  // Act
  leave(run)
  run.announceScript('widget', `${OTHER}/widget.js`)
  const pressed = run.press()
  await new Promise((resolve) => setTimeout(resolve, 1_200))
  const inputsWhileAway = run.inputsSeen()
  comeBack(run, '/orders/new')
  await pressed
  await waitUntil(() => run.inputsSeen() === 2, 'the second press was sent')
  await run.pauseInForm()
  const { page } = await run.pauseOf('browser')

  // Assert
  assert.equal(inputsWhileAway, 1)
  assert.equal(page?.path, '/orders/new')
  assert.deepEqual([...viewOf(run).failures], [])
  assert.deepEqual(run.journaled('page.on-another-site'), [
    { operationIndex: 1 },
  ])
  assert.equal(run.journaled('page.back-from-another-site').length, 1)
  // The replay says why the time has no picture, and the page that stands still is drawn once more.
  assert.deepEqual(run.pictureSteps, [
    'gap: The page was on another site, of which Codebook keeps no picture.',
    'drawn again',
  ])
  assert.doesNotMatch(JSON.stringify(viewOf(run)), TRACES)
})

// Value: protects=the learner reads why nothing goes on when the service waits for a person, and what to do; fails_when=the wait ends without a code, or names the address
test('a page that does not come back from another site keeps the next operation from being sent', async (context) => {
  // Arrange
  const run = await twoPresses(context)
  await run.operate()
  await untilReady(run)
  leave(run)

  // Act
  run.run.action('op-2', 'repository-operation')
  await waitUntil(
    () => viewOf(run).failures.length > 0,
    'the wait was over',
    15_000,
  )

  // Assert
  assert.equal(run.inputsSeen(), 1)
  assert.match(
    viewOf(run).failures[0]!,
    /^OPERATION_PAGE_NOT_SHOWN: Operation 2 was not sent: after 1\d s the page is still on another site, where Codebook sends nothing\. When that site waits for somebody to sign in, do that once with Codebook: Set Up Saved Session…, and start again\.$/,
  )
  assert.doesNotMatch(JSON.stringify(viewOf(run)), TRACES)
})

// Value: protects=the chat reads which field makes such a way a part of the path; fails_when=it is told that no path leads over another site
test('another site before an operation without a page ends the run and names the field', async (context) => {
  // Arrange
  const run = await twoPresses(context, { ...OPEN, title: 'Create' })
  await run.operate()
  await untilReady(run)

  // Act
  leave(run)
  await waitUntil(() => viewOf(run).status === 'failed', 'the run ended')

  // Assert
  assert.equal(
    viewOf(run).failures[0],
    'NAVIGATION_BEFORE_LAST_OPERATION: The page went to another site after operation 1 and before operation 2 could be sent. When that site leads back by itself, as a sign-in service does that knows the visitor, declare the page it leads back to as operations[1].page.',
  )
})

// Value: protects=a site with an anti-debugger statement ends the run with its reason; fails_when=the pause is taken for one of the application's, or its place is told
test('a site that stops the debugger ends the run and is told by no address', async (context) => {
  // Arrange
  const run = await twoPresses(context)
  await run.operate()
  await untilReady(run)
  leave(run)

  // Act
  run.announceScript('widget', `${OTHER}/widget.js`)
  run.emitCdpPauseAt({
    scriptId: 'widget',
    lineNumber: 3,
    columnNumber: 0,
    functionName: 'widgetTrap',
    hitBreakpoints: [],
  })
  run.emitStopped({ source: { line: 4, column: 1 } })
  await waitUntil(() => viewOf(run).status === 'failed', 'the run ended')

  // Assert
  assert.equal(
    viewOf(run).failures[0],
    'The page was on another site, and that site stopped the debugger, so the run cannot go on. Codebook keeps nothing of that site.',
  )
  assert.doesNotMatch(JSON.stringify(viewOf(run)), TRACES)
})

/** A run whose first press leads over another site, with a stop in the application's server code after it. */
async function callbackRun(context: TestContext) {
  const run = await pageStopsRun(
    context,
    {
      operations: [{ ...OPEN, title: 'Sign in elsewhere' }, GO_ON],
      stopOperations: [1],
      stopParticipants: ['server'],
      stopPages: ['/orders'],
    },
    {
      entryPath: '/',
      sourcePath: LIST_FILE,
      participant: 'server',
      serverRuntime: {},
    },
  )
  await run.operate()
  leave(run)
  return run
}

// Value: protects=the code of the sign-in stands in no recording under the name the callback gives it, and the pause says why it has no picture; fails_when=only cookies are hidden, the page there is asked for a picture, or the pause waits for the page
test('the server can pause for the way back while the other site still stands', async (context) => {
  // Arrange
  const run = await callbackRun(context)
  const picturesBefore = run.screenshotRequests()

  // Act
  const { redirect } = run.openDocument('8', '/orders?code=made-up-code-0001')
  await run.pauseInServer(LIST_FILE, 'rsc', '/orders')
  const { page } = await run.pauseOf('server')

  // Assert
  assert.equal(
    JSON.stringify(page),
    '{"path":"/orders","route":"/orders","basis":"route"}',
  )
  assert.deepEqual([...run.run.learnerSecrets], ['made-up-code-0001'])
  // The answer to the way back comes once its code is hidden, and still names the address it answers.
  redirect('/orders/new', 303)
  assert.equal(
    JSON.stringify(viewOf(run).operations?.[0]?.redirects),
    '[{"status":307,"from":"/start"},{"status":303,"from":"/orders","to":"/orders/new"}]',
  )
  assert.equal(run.screenshotRequests(), picturesBefore)
  assert.deepEqual(
    run
      .journaled('capture.withheld')
      .map(({ phase, reason }) => [phase, reason]),
    [['paused-server', 'another-site']],
  )
  assert.doesNotMatch(JSON.stringify(viewOf(run)), TRACES)
})

for (const { says, way } of [
  { says: 'in its query', way: '/orders/new?code=made-up-code-0001' },
  { says: 'behind the #', way: '/orders/new#access_token=made-up-code-0001' },
])
  // Value: protects=an application that takes the visitor back in the page, as every Vite application does: the code stands in no recording, whatever the page names it; fails_when=only a stop of the server hides it, or a token behind the # is not known
  test(`a stop in the page that another site leads back to hides the code ${says}`, async (context) => {
    // Arrange
    const run = await pageStopsRun(context, {
      operations: [{ ...OPEN, title: 'Sign in elsewhere' }],
      stopOperations: [1],
      stopPages: ['/orders/new'],
    })
    await run.operate()
    leave(run)
    // The window's register of secrets can take its time: the pause has to wait for it.
    const steps = run.run as unknown as {
      registerSecrets(secrets: readonly string[]): Promise<void>
    }
    const register = steps.registerSecrets.bind(run.run)
    steps.registerSecrets = async (secrets): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 600))
      await register(secrets)
    }

    // Act
    run.openDocument('8', way)
    run.landOn('/orders/new', 'document', 'loader-8')
    await run.pauseInForm()
    await run.pauseOf('browser')

    // Assert
    assert.deepEqual([...run.run.learnerSecrets], ['made-up-code-0001'])
  })

// Value: protects=the learner reads that the service could not be reached, and not that a person has to sign in there or a field is missing; fails_when=Chrome's own page counts as a new page of the application, or its address is told
test('another site that Chrome cannot reach is told as such', async (context) => {
  // Arrange
  const run = await twoPresses(context)
  await run.operate()
  await untilReady(run)

  // Act
  const address = `${OTHER}/authorize?client=shop`
  run.openDocument('7', '/start').redirect(address)
  run.emitPageEvent('Network.loadingFailed', {
    requestId: '7',
    errorText: 'net::ERR_CONNECTION_REFUSED',
  })
  run.landOn('chrome-error://chromewebdata/', 'document', 'loader-7', address)
  run.run.action('op-2', 'repository-operation')
  await waitUntil(
    () => viewOf(run).failures.length > 0,
    'the wait was over',
    15_000,
  )

  // Assert
  assert.match(
    viewOf(run).failures[0]!,
    /^OPERATION_PAGE_NOT_SHOWN: Operation 2 was not sent: after 1\d s Chrome could not reach the other site that the page went to\. Check the address the application is set up with, and the network, and start again\.$/,
  )
  assert.doesNotMatch(JSON.stringify(viewOf(run)), TRACES)
})

// Value: protects=no click lands in the page of a sign-in service that the page asked for in the very moment of the click; fails_when=only the document that stands is compared
test('a page that asks for another site after the control was found gets no input', async (context) => {
  // Arrange
  const run = await twoPresses(context, { ...OPEN, title: 'Create' })
  await run.operate()
  await untilReady(run)
  const steps = run.run as unknown as {
    armSecretGateIfRequired(...steps: unknown[]): Promise<void>
  }
  const arm = steps.armSecretGateIfRequired.bind(run.run)
  steps.armSecretGateIfRequired = async (...given): Promise<void> => {
    await arm(...given)
    run.openDocument('7', '/start').redirect(`${OTHER}/authorize?client=shop`)
  }

  // Act
  await run.press()
  await waitUntil(
    () => viewOf(run).failures.length > 0,
    'the operation was refused',
    15_000,
  )

  // Assert
  assert.equal(run.inputsSeen(), 1)
  assert.match(viewOf(run).failures[0]!, /^OPERATION_DOCUMENT_CHANGED: /)
})

for (const { says, step } of [
  { says: 'before its result is looked at', step: 'waitForDom' },
  {
    says: 'while the picture of its result is taken',
    step: 'captureResult',
  },
] as const)
  // Value: protects=the result of the last operation is seen after a page renewed its sign-in over another site; fails_when=the first look at that site ends the run as failed, though every input was sent
  test(`a page that passes another site ${says} is waited for`, async (context) => {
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
    run.landOn('/orders/new', 'within-document')
    const steps = run.run as unknown as Record<
      typeof step,
      (...given: unknown[]) => Promise<void>
    >
    const take = steps[step].bind(run.run)
    let hasLeft = false
    steps[step] = async (...given): Promise<void> => {
      if (!hasLeft) {
        hasLeft = true
        leave(run)
        setTimeout(() => comeBack(run, '/orders/new'), 700)
      }
      await take(...given)
    }

    // Act
    await run.run.continue('browser', pause)
    await waitUntil(
      () => ['completed', 'failed'].includes(viewOf(run).status),
      'the end of the run',
      15_000,
    )

    // Assert
    assert.deepEqual([...viewOf(run).failures], [])
    assert.equal(viewOf(run).status, 'completed')
    assert.equal(run.journaled('page.back-from-another-site').length, 1)
    assert.doesNotMatch(JSON.stringify(viewOf(run)), TRACES)
  })

// Value: protects=the path of a Vite application goes on after a sign-in service, also when that service loads itself anew before it leads back; fails_when=the way back is taken for a reload by Vite
test('a Vite run goes on after another site that loaded itself anew', async (context) => {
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
  const askFor = (reason: string): void =>
    run.emitPageEvent('Page.frameRequestedNavigation', {
      frameId: 'main',
      reason,
      url: `${OTHER}/authorize`,
    })

  // Act
  askFor('anchorClick')
  leave(run)
  askFor('reload')
  comeBack(run, '/')
  run.announceSealedModule('second')
  await run.operate()

  // Assert
  assert.deepEqual([...viewOf(run).failures], [])
  assert.equal(run.inputsSeen(), 2)
})

// Value: protects=a code that the service also writes into the path of the way back stands in no line of the journal, whose line about the request is the first to be written; fails_when=the request is journaled before what it brings is hidden
test('the line about the way back holds no code of it', async (context) => {
  // Arrange
  const run = await twoPresses(context)
  await run.operate()
  await untilReady(run)
  leave(run)

  // Act
  const address = '/callback/made-up-code-0001?code=made-up-code-0001'
  run.pageRequest.start('8', `http://localhost:4321${address}`, 'Document')

  // Assert
  assert.equal(run.journaled('page.request-sent').at(-1)?.path, '/[masked]')
  assert.doesNotMatch(JSON.stringify(viewOf(run)), /made-up-code-0001/)
})

// Value: protects=a run that cannot see what another site sends back does not go on there, also after its last operation; fails_when=the run waits for the way back and reads the page behind it with nothing hidden
test('another site ends a run in which Chrome tells no requests', async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    { operations: [OPEN], stopOperations: [1], stopPages: ['/orders/new'] },
    { networkEnableRefusal: "'Network.enable' wasn't found" },
  )
  await run.operate()

  // Act
  run.landOn(`${OTHER}/authorize?client=shop`, 'document', 'loader-7')
  await waitUntil(() => viewOf(run).status === 'failed', 'the run ended')

  // Assert
  assert.equal(
    viewOf(run).failures[0],
    "The page went to another site, and Chrome tells nothing of the page's requests in this run, so Codebook cannot follow it there. Start the run again.",
  )
  assert.doesNotMatch(JSON.stringify(viewOf(run)), TRACES)
})

// Value: protects=a stop in the callback waits until the values of a long form are read and hidden; fails_when=the pause is shown while Chrome still looks for them
test('a stop in the page that a long form leads back to waits for its values', async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    {
      operations: [{ ...OPEN, title: 'Sign in elsewhere' }],
      stopOperations: [1],
      stopPages: ['/orders/new'],
    },
    { longFormBody: 'code=made-up-code-0001&note=short' },
  )
  await run.operate()
  leave(run)

  // Act
  run.emitPageEvent('Network.requestWillBeSent', {
    requestId: '8',
    frameId: 'main',
    loaderId: 'loader-8',
    type: 'Document',
    request: {
      url: 'http://localhost:4321/orders/new',
      method: 'POST',
      headers: {},
      hasPostData: true,
    },
  })
  run.landOn('/orders/new', 'document', 'loader-8')
  await run.pauseInForm()
  await run.pauseOf('browser')

  // Assert
  assert.deepEqual([...run.run.learnerSecrets], ['made-up-code-0001'])
})
