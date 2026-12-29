import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  FORM_FILE,
  LIST_FILE,
  OPEN,
  pageStopsRun,
} from './utils/pageStopsRunHarness'

/** One press with a stop in the form's component, in the browser, and one in the server's list page. */
function formAndList(context: TestContext) {
  return pageStopsRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1, 1],
      stopParticipants: ['browser', 'server'],
      stopPages: ['/orders/new', '/orders'],
    },
    {
      serverSeal: 'rsc',
      serverRuntime: { route: '/orders' },
      entryPath: '/sign-in',
      additionalStopFile: LIST_FILE,
    },
    [
      {
        line: 1,
        column: 7,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
  )
}
type Run = Awaited<ReturnType<typeof formAndList>>

/** The run stands at the form's stop: the learner reads it. */
async function atTheForm(run: Run) {
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm()
  return run.pauseOf('browser')
}

/** Waits until the server was let go on once more, and gives what the run says of itself. */
async function onceServerWentOn(run: Run, times = 1) {
  await waitUntil(
    () => run.server!.continues.length === times,
    `the server went on ${times} times`,
  )
  return {
    failures: [...run.run.view().failures],
    snapshots: run.run.view().snapshots.length,
  }
}

// Value: protects=the application goes on although React's own copy of a file stops at the breakpoint while the learner reads another stop; fails_when=such a pause waits for a turn it never gets, and the server hangs until the run ends
test("a pause in React's copy of a file is let go on while the learner reads another stop", async (context) => {
  // Arrange
  const run = await formAndList(context)
  await run.operate()
  const hit = await run.readyInServer(LIST_FILE, 'react-copy', '/orders')
  await atTheForm(run)

  // Act
  hit()
  run.advance(1_100)

  // Assert
  assert.deepEqual(await onceServerWentOn(run), { failures: [], snapshots: 1 })
})

for (const moment of ['before', 'after'] as const)
  // Value: protects=Next draws a client component on the server once more below a Suspense boundary, just when the page's own stop is taken; fails_when=the late drawing is taken for a stop out of turn and ends the run
  test(`the server's drawing of a component that comes right ${moment} the page's own stop is shown is let go on`, async (context) => {
    // Arrange
    const run = await formAndList(context)
    await run.operate()
    const hit = await run.readyInServer(FORM_FILE, 'ssr', '/orders/new')

    // Act
    run.follow('22', '/orders/new').answer()
    await run.pauseInForm()
    if (moment === 'after')
      await waitUntil(
        () => run.journaled('page-stop.published').length === 1,
        'the stop was taken',
      )
    hit()
    const pause = await run.pauseOf('browser')
    await run.run.continue('browser', pause.pause)

    // Assert
    assert.deepEqual(await onceServerWentOn(run), {
      failures: [],
      snapshots: 1,
    })
  })

// Value: protects=React draws a component twice in development, and the second drawing comes 7 ms after the first one was let go on; fails_when=the hit of a stop that was given up ends the run
test('a stop given up for its place lets the second drawing go on, too', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  await run.operate()
  run.follow('22', '/orders/new').answer()

  // Act
  await run.pauseInForm('form', { movedToLine: 9 })
  await waitUntil(
    () => run.journaled('breakpoint.page-stop-resumed').length === 1,
    'the first drawing was let go on',
  )
  run.emitCdpPauseAt({
    scriptId: 'form',
    lineNumber: 1,
    columnNumber: 0,
    functionName: 'OrderForm',
    hitBreakpoints: ['form'],
  })
  run.emitStopped({ hitBreakpointIds: [101], source: { line: 9, column: 1 } })
  await waitUntil(
    () => run.journaled('breakpoint.repeat-hit').length === 1,
    'the second drawing was let go on',
  )

  // Assert
  assert.deepEqual([...run.run.view().failures], [])
  assert.equal(run.run.view().stopsNotReached?.length, 1)
})

// Value: protects=a line that only the browser runs has no place in the server's build of the file, which says nothing about the browser; fails_when=the server's place gives up the page's stop
test("the server's place of a breakpoint does not give up a stop of the page", async (context) => {
  // Arrange
  const run = await formAndList(context)
  await run.operate()
  const hit = await run.readyInServer(FORM_FILE, 'ssr', '/orders/new', {
    movedToLine: 9,
  })

  // Act
  hit()
  await onceServerWentOn(run)
  const pause = await atTheForm(run)

  // Assert
  assert.equal(pause.page?.path, '/orders/new')
  assert.equal(run.run.view().stopsNotReached, undefined)
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'server-copy', declaredIndex: 0 },
  ])
})

// Value: protects=the debugger pauses a moment for itself at the first line of every script that has the name of a stop's file, here page.js, and reads its source map there; fails_when=that pause has 250 ms and ends the run
test("the debugger's own pause in a script named like a later page's file is given its time", async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1],
      stopParticipants: ['server'],
      stopPages: ['/orders'],
    },
    {
      participant: 'server',
      serverSeal: 'rsc',
      serverRuntime: { route: '/orders' },
      entryPath: '/sign-in',
      sourcePath: LIST_FILE,
    },
  )
  await run.operate()

  // Act
  run.announceScript(
    'chunk',
    'http://localhost:4321/_next/static/chunks/app/orders/page.js',
  )
  run.emitCdpPauseAt({
    scriptId: 'chunk',
    lineNumber: 0,
    columnNumber: 0,
    functionName: '',
    hitBreakpoints: ['br:2:0:0:page'],
  })
  run.advance(300)
  await sleep(200)

  // Assert
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=a chat learns before any input that one line cannot be two stops at once; fails_when=the run ends while it arms them, after earlier operations were sent
test('a run refuses two stops at one place after one operation before anything starts', async (context) => {
  // Act
  const refused = pageStopsRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1, 1],
      stopParticipants: ['browser', 'server'],
      stopPages: ['/orders', '/orders'],
    },
    {
      serverSeal: 'rsc',
      serverRuntime: { route: '/orders' },
      entryPath: '/sign-in',
      sourcePath: 'lib/price.ts',
    },
    [
      {
        line: 1,
        column: 1,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
  )

  // Assert
  await assert.rejects(refused, {
    code: 'NEXT_STOP_NOT_SEALED',
    message:
      'Declared stops 1 and 2 both stand at lib/price.ts:1 after operation 1. One place takes one stop for each operation.',
  })
})

// Value: protects=the learner reads a server stop while the page draws, and React's copy of the same file stops there under the breakpoint the editor also gave the page; fails_when=the shown stop is forgotten, and the page's pause ends the run
test("a pause of the page in React's copy of a server stop's file is let go on after that stop was shown", async (context) => {
  // Arrange
  const run = await formAndList(context)
  await run.operate()
  run.sendAction('18', '/sign-in')
  const [, listId] = run.acknowledgeOwnedBreakpointsInPage()
  await run.pauseInServer(LIST_FILE, 'rsc', '/orders')
  const pause = await run.pauseOf('server')

  // Act
  run.announceScript(
    'copy',
    `about://React/Server/webpack-internal:///(rsc)/${LIST_FILE}?14`,
  )
  run.emitCdpPauseAt({
    scriptId: 'copy',
    lineNumber: 1,
    columnNumber: 0,
    functionName: 'OrdersPage',
    hitBreakpoints: ['4:1:0:copy'],
  })
  run.emitStopped({
    hitBreakpointIds: [listId!],
    source: { line: 1, column: 7 },
  })
  await waitUntil(
    () => run.journaled('breakpoint.react-copy').length === 1,
    'the copy was let go on',
  )

  // Assert
  assert.equal(pause.page?.route, '/orders')
  assert.deepEqual([...run.run.view().failures], [])
})
