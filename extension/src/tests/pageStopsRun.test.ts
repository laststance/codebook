import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import type { ConfiguredRuntimeHarness } from './utils/configuredRuntimeHarness'
import {
  FORM_FILE,
  LIST_FILE,
  OPEN,
  pageStopsRun,
} from './utils/pageStopsRunHarness'

// Value: protects=the goal's own example, a form two pages on: its component pauses in the same run, named by its page while the address still reads the list; fails_when=the stop is refused, the pause is taken for an unowned one, or the page before is named
test('a stop in the page a link opens pauses while that page is drawn, and the pause names it', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  await run.operate()

  // Act
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(pause.page)), {
    path: '/orders/new',
    route: '/orders/new',
    basis: 'navigation',
  })
  assert.equal(pause.execution, 'browser')
  assert.equal(pause.values['value:nextTheme'], 'dark')
})

// Value: protects=a stop in the code of the page that the press leads to, at whose place the debugger has a server stop's breakpoint of the same file too and names only that one; fails_when=the pause is taken for the page's hit of the server's breakpoint and let go on, and the learner loses the stop without a word; no_claim=which breakpoint a real debugger names
test("a stop in the next page is shown also when the debugger names a server stop's breakpoint at its place", async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1, 1],
      stopParticipants: ['browser', 'server'],
      stopPages: ['/orders/new', '/orders/new'],
    },
    {
      serverSeal: 'rsc',
      serverRuntime: { route: '/orders/new' },
      entryPath: '/sign-in',
      fixture: {
        source: 'setTheme(nextTheme);\nsetTheme(nextTheme);\n',
        citationEndLine: 2,
      },
    },
    [
      {
        line: 2,
        column: 1,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
  )
  await run.operate()

  // Act
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm('form', { named: 1 })
  const pause = await run.pauseOf('browser')

  // Assert
  assert.equal(pause.declaredIndex, 0)
  assert.equal(pause.page?.path, '/orders/new')
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=a component both pages draw: the list's drawing is let go on and counted, and the form's is shown; fails_when=the first hit is taken, or the resumed one ends the run
test('a pause for the page before is let go on, and the next one, for the declared page, is shown', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  run.announceScript(
    'old',
    'webpack-internal:///(app-pages-browser)/components/order-form.tsx',
  )
  await run.operate()

  // Act
  await run.pauseInForm('old')
  await waitUntil(
    () => run.journaled('breakpoint.page-stop-resumed').length === 1,
    'the first hit was let go on',
  )
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'other-page', declaredIndex: 0 },
  ])
  assert.equal(pause.page?.path, '/orders/new')
  assert.equal(run.run.view().snapshots.length, 1)
})

/** The second stop of a run: in the server's list page, at the column {@link pageStopsRun} asks for. */
const SECOND_STOP = [
  {
    line: 1,
    column: 7,
    inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
  },
] satisfies Parameters<typeof pageStopsRun>[3]

/** The options of a run whose only stop lies in the server's list page, reached by a sign-in. */
const LIST = {
  participant: 'server',
  serverSeal: 'rsc',
  serverRuntime: { route: '/orders' },
  entryPath: '/sign-in',
  sourcePath: LIST_FILE,
} satisfies Parameters<typeof pageStopsRun>[2]

/** The options of a run whose first stop lies in the form's component and whose second one in the server's list page. */
const FORM_AND_LIST = {
  serverSeal: 'rsc',
  serverRuntime: { route: '/orders' },
  entryPath: '/sign-in',
  additionalStopFile: LIST_FILE,
} satisfies Parameters<typeof pageStopsRun>[2]
/** Both stops follow the one press. */
const ONE_PRESS_TWO_STOPS: Parameters<typeof pageStopsRun>[1] = {
  operations: [OPEN],
  stopOperations: [1, 1],
  stopParticipants: ['browser', 'server'],
  stopPages: ['/orders/new', '/orders'],
}

// Value: protects=signing in shows the server code of the page that opens next, which the browser never asked for; fails_when=the render of the next page inside the action's request is taken for the sign-in page's, or no page is named
test('the server code of the page a sign-in leads to pauses inside the action, known by its route', async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1],
      stopParticipants: ['server'],
      stopPages: ['/orders'],
    },
    LIST,
  )
  await run.operate()

  // Act
  run.sendAction('18', '/sign-in')
  await run.pauseInServer(LIST_FILE, 'rsc', '/orders')
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(pause.page)), {
    route: '/orders',
    basis: 'route',
  })
  assert.equal(pause.execution, 'server-render')
  assert.equal(pause.attribution, 'after-operation')
})

// Value: protects=Next draws the form on the server for the first answer of a full page load, and the learner's stop is the page's own; fails_when=the server's copy is shown, or its pause ends the run
test("the server's drawing of a client component is let go on, and the page's own pause is shown", async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    ONE_PRESS_TWO_STOPS,
    FORM_AND_LIST,
    SECOND_STOP,
  )
  await run.operate()

  // Act
  await run.pauseInServer(FORM_FILE, 'ssr', '/orders/new')
  await waitUntil(
    () => run.journaled('breakpoint.page-stop-resumed').length === 1,
    "the server's drawing was let go on",
  )
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'server-copy', declaredIndex: 0 },
  ])
  assert.equal(pause.page?.path, '/orders/new')
})

// Value: protects=the page and the server stand at two stops at once: both are shown, in the order in which they happened, and the second one keeps its page although the address changed meanwhile; fails_when=the second hit ends the run, is lost, or takes the first one's place
test('two pauses of one operation, one in the server and one in the page, are shown one after the other', async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    ONE_PRESS_TWO_STOPS,
    FORM_AND_LIST,
    SECOND_STOP,
  )
  await run.operate()

  // Act: the server pauses first, against the declared order, then the page, whose address changes while the learner reads.
  run.sendAction('18', '/sign-in')
  await run.pauseInServer(LIST_FILE, 'rsc', '/orders')
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm()
  const first = await run.pauseOf('server')
  run.landOn('/orders/new', 'within-document')
  const whileHeld = run.run.view().snapshots.length
  await run.run.continue('server', first.pause)
  const second = await run.pauseOf('browser')

  // Assert
  assert.equal(whileHeld, 1)
  assert.deepEqual(
    [...run.run.view().snapshots].map(
      ({ participant, page, declaredIndex, executionIndex }) => [
        participant,
        page?.path ?? page?.route,
        declaredIndex,
        executionIndex,
      ],
    ),
    [
      ['server', '/orders', 1, 0],
      ['browser', '/orders/new', 0, 1],
    ],
  )
  assert.equal(second.page?.basis, 'navigation')
})

// Value: protects=Cancel while a second runtime waits for its turn leaves nothing paused and nothing running; fails_when=the waiting hit keeps the run, or is published after the end
test('a run that is stopped while a second pause waits for its turn releases both runtimes', async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    ONE_PRESS_TWO_STOPS,
    FORM_AND_LIST,
    SECOND_STOP,
  )
  await run.operate()
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm()
  run.sendAction('18', '/sign-in')
  await run.pauseInServer(LIST_FILE, 'rsc', '/orders')
  await run.pauseOf('browser')

  // Act
  await run.run.stop()

  // Assert
  assert.deepEqual(run.journaled('cleanup.completed'), [
    { released: true, failures: [] },
  ])
  assert.equal(run.run.view().snapshots.length, 1)
  assert.deepEqual(
    run.breakpoints.filter(({ id }) => id.startsWith('owned-breakpoint')),
    [],
  )
})

// Value: protects=a page the router takes from its cache shows its component although nobody asked for a page: the pause is shown and says that its page is not certain; fails_when=it is shown as certain, or lost
test('a pause in a file that came with the press, while no page was asked for, is shown as unconfirmed', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  await run.operate()

  // Act
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(pause.page)), {
    path: '/orders',
    route: '/orders/new',
    basis: 'unconfirmed',
  })
})

// Value: protects=a stop whose page never came leaves the run going, and the learner reads what ran instead and where the browser stands; fails_when=the run ends, or the reason names no page
test('a stop whose page never came is named with what ran instead, and the run goes on', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  run.announceScript(
    'old',
    'webpack-internal:///(app-pages-browser)/components/order-form.tsx',
  )
  await run.operate()
  await run.pauseInForm('old')
  await waitUntil(
    () => run.journaled('breakpoint.page-stop-resumed').length === 1,
    'the hit was let go on',
  )

  // Act
  run.advance(20_000)
  const [stop] = await waitUntil(
    () => run.run.view().stopsNotReached,
    'the stop was given up',
  )

  // Assert
  assert.equal(
    stop?.reason,
    'Declared stop components/order-form.tsx:1 of the page /orders/new was not reached in the 20 s after operation 1. Its line ran 1 time for another page, where Codebook let it go on. The browser shows /orders.',
  )
})

// Value: protects=a page that ran before is compiled already, and the debugger can place the breakpoint past the cited lines at once: the operations so far are not lost for one stop; fails_when=the run ends with the adapter's answer, or the input is not sent
test('a stop the debugger places past its cited lines is given up before the input, with the lines to cite', async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1],
      stopParticipants: ['server'],
      stopPages: ['/orders'],
    },
    LIST,
  )
  run.server!.moveRegistration(1, 9)

  // Act
  await run.operate()
  const [stop] = await waitUntil(
    () => run.run.view().stopsNotReached,
    'the stop was given up',
  )

  // Assert
  assert.equal(
    stop?.reason,
    'The debugger could not place this stop, so the run went on without it. The first place from app/orders/page.tsx:1 on where the debugger can pause is line 9, and the citation of the stop ends at line 1: cite the lines up to 9, or declare the stop on line 9.',
  )
  assert.equal(run.inputsSeen(), 1)
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=the same for a page compiled just now, whose breakpoint moves when the module loads: the program is let go on, and nobody waits 20 s for the stop; fails_when=the pause is shown as the declared stop, stays, or ends the run
test('a stop whose breakpoint moves past its cited lines while the page is compiled is let go on and given up', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  await run.operate()

  // Act
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm('form', { movedToLine: 9 })
  const [stop] = await waitUntil(
    () => run.run.view().stopsNotReached,
    'the stop was given up',
  )

  // Assert
  assert.match(
    stop!.reason,
    /can pause is line 9, and the citation of the stop ends at line 1: cite the lines up to 9, or declare the stop on line 9\.$/,
  )
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'outside-citation', declaredIndex: 0 },
  ])
  assert.equal(run.run.view().snapshots.length, 0)
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=a page that a large application compiles for longer than 20 s still shows its stop; fails_when=the stop is given up while the server has not answered the page
test('a stop is not given up while the server has not answered its page', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  await run.operate()
  const page = run.follow('22', '/orders/new')

  // Act
  run.advance(20_000)
  const whileCompiling = run.run.view().stopsNotReached
  page.answer()
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.equal(whileCompiling, undefined)
  assert.equal(pause.page?.path, '/orders/new')
})

// Value: protects=the 20 s of a stop begin again once the late page is there; fails_when=the short looks at the server become the time the page has, and the stop is given up a second after the answer
test('a stop has its whole time after a late answer', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  await run.operate()
  const page = run.follow('22', '/orders/new')
  run.advance(20_000)

  // Act: the answer comes, and the page needs some seconds more to run its code.
  page.answer()
  page.end()
  run.advance(1_000)
  run.advance(5_000)
  const secondsLater = run.run.view().stopsNotReached
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.equal(secondsLater, undefined)
  assert.equal(pause.page?.path, '/orders/new')
})

for (const { says, page, file, code, message } of [
  {
    says: 'a page the application has no file for',
    page: '/order',
    file: FORM_FILE,
    code: 'NEXT_PAGE_NOT_FOUND',
    message:
      'configuration.page is /order, and no page file of the application answers it. Its pages are /, /orders, /orders/[id], /orders/new, /sign-in.',
  },
  {
    says: 'a page of a stop in a route handler',
    page: '/orders/new',
    file: 'app/api/items/route.ts',
    code: 'NEXT_STOP_NOT_SEALED',
    message:
      'Declared stop app/api/items/route.ts:1 stands in a request handler, which answers requests of any page, and configuration.page names one; omit the field.',
  },
])
  // Value: protects=a chat learns before anything starts which page it can name; fails_when=the server starts first, or the refusal names no page
  test(`a run refuses ${says} before anything starts`, async (context) => {
    // Arrange
    let harness: ConfiguredRuntimeHarness | undefined

    // Act
    const refused = pageStopsRun(
      context,
      {
        operations: [OPEN],
        stopOperations: [1],
        stopParticipants: [file === FORM_FILE ? 'browser' : 'server'],
        stopPages: [page],
      },
      { sourcePath: file },
      [],
      [],
      (created) => {
        harness = created
      },
    )

    // Assert
    await assert.rejects(refused, (error: Error & { code?: string }) => {
      assert.equal(error.code, code)
      assert.equal(error.message, message)
      return true
    })
    assert.equal(harness?.developmentServerLaunches(), 0)
  })

// Value: protects=an address can hold a secret of the learner, and a page without a known route is saved by its masked path alone; fails_when=the declared path is saved as the route, where no mask looks
test('in an application with more pages than Codebook reads, a declared path is not saved as a route', async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1],
      stopPages: ['/orders/new'],
    },
    {},
    [],
    Array.from({ length: 5_001 }, (_, index) => `app/p${index}/page.tsx`),
  )
  await run.operate()

  // Act
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(pause.page)), {
    path: '/orders/new',
    basis: 'navigation',
  })
})
