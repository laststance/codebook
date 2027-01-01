import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { LearningLibrary } from '../learningLibrary'
import { codebookStopLedger } from '../runtimeSupport/codebookStopLedger'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { captureStudy } from '../utils/captureStudy'

import { serviceHosting } from './utils/entryRenderService'
import { placeOf } from './utils/madeTurbopackChunk'
import { FORM_FILE, LIST_FILE, OPEN } from './utils/pageStopsRunHarness'
import {
  frameAt,
  LOADED_BY,
  PAGE_TEXT,
  TABLES_FILE,
  turbopackEntryRun,
} from './utils/turbopackEntryRun'
import { ACTION, DRAWING } from './utils/turbopackPageRun'

const PAUSED_AT = 'nextTheme = "dark"'
/** Where these words stand in a file of one line. */
const AT_THE_NAME = { line: 1, column: 5 }

/** The page's name in Next's route manifest. */
const ORDERS_ROUTE = '/orders/page'

// Value: protects=the goal: a learner asks what the server does while a page first appears, and its component pauses in the project's own source as the page is loaded; fails_when=the run goes back to webpack, is refused, or names the pause after an operation; no_claim=what a real debugger sends
test('a server component of the entry page pauses while the page loads on Turbopack', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  await run.untilPageAsked()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  const pause = await run.read('server')
  run.showPage()
  run.endLoad()
  await run.prepared

  // Assert
  assert.deepEqual(
    [
      pause.execution,
      pause.attribution,
      pause.operationIndex,
      pause.scope,
      pause.source.scriptUrl,
    ],
    [
      'server-render',
      'entry-load',
      undefined,
      undefined,
      '.next/dev/server/chunks/ssr/_orders._.js',
    ],
  )
  assert.equal(run.run.view().nextBundler?.bundler, 'turbopack')
  // No line of the file runs as it is loaded, so Codebook's own request is watched for nothing.
  assert.deepEqual(run.journaled('preparation.window-opened'), [])
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=the first server stop of a load comes before the browser has any page: Chrome commits the document only with the server's answer, which the stop holds back; fails_when=the page's request counts as one of another frame, so the pause waits a second and names no page, or the run ends for an empty address
test('a server component of the entry page pauses before the browser shows any page', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'], {
    lateCommitReport: 'answer-and-event',
  })
  await run.untilPageAsked()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(
    [pause.execution, pause.attribution, { ...pause.page }],
    [
      'server-render',
      'entry-load',
      { path: '/orders', route: '/orders', basis: 'route' },
    ],
  )
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=code that runs once, as the server loads its file: it runs in Codebook's own first request, before any page is asked for, and the pause says so; fails_when=the stop is armed only for the page, the server is not held until the debugger placed it, or the pause is called the load of the page; seam=frames measured with Next 16.5.3
test('a line that runs as its file is loaded pauses in the request Codebook makes itself, and says so', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdReadiness: true,
  })
  await run.untilOwnRequest()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])

  // Act
  run.standAtStart(chunk)
  await run.placeInServer(TABLES_FILE)
  await run.untilJournaled('page-stop.chunk-held')
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: LOADED_BY(),
  })
  const pause = await run.pauseOf('server')
  const askedForPage = run.navigations.length
  await run.run.continue('server', pause.pause)
  run.releaseReadiness()
  await run.untilPageAsked().catch(() => undefined)
  run.showPage()
  run.endLoad()
  await run.prepared

  // Assert
  assert.deepEqual(
    {
      execution: pause.execution,
      attribution: pause.attribution,
      scope: pause.scope,
      preparationRequest: pause.preparationRequest,
      page: { ...pause.page },
      askedForPage,
    },
    {
      execution: 'server-render',
      attribution: 'preparation',
      scope: 'module',
      preparationRequest: 'readiness',
      page: { path: '/orders', route: '/orders', basis: 'navigation' },
      askedForPage: 0,
    },
  )
  // The run says that its stops are proven at their pause, whichever of them came first.
  assert.equal(run.run.view().manifest?.sealedAtPause, 'page')
  assert.deepEqual(run.journaled('preparation.window-opened'), [
    { stops: [{ declaredIndex: 0, requestedLine: 1 }] },
  ])
  assert.deepEqual(run.journaled('preparation.window-closed'), [
    { paused: [0] },
  ])
  assert.deepEqual(run.server!.runtimeBreakpoints(), [])
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=an application that still has pages of the older router beside its App Router; fails_when=its first runs are passed as on webpack, whose run cannot tell them there
test('the first run of a file pauses also in an application with a Pages folder beside its App Router', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdReadiness: true,
    nextPages: {
      withAppFolder: true,
      entryPath: '/orders',
      manifests: {
        kind: 'app',
        route: {
          key: ORDERS_ROUTE,
          path: '.next/dev/server/app/orders/page_client-reference-manifest.js',
        },
      },
    },
  })
  await run.untilOwnRequest()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: LOADED_BY(),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(
    [pause.attribution, pause.preparationRequest, pause.scope],
    ['preparation', 'readiness', 'module'],
  )
})

// Value: protects=a file that the server loads only for the learner's page, as one behind a sign-in or a condition: its first run is the page's; fails_when=the first run counts in Codebook's own request alone, or reads as the drawing of the page
test('a file that the server loads only for the page pauses as a part of its load', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'])
  await run.untilPageAsked()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: LOADED_BY(),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(
    [pause.execution, pause.attribution, pause.scope, pause.preparationRequest],
    ['server-render', 'entry-load', 'module', undefined],
  )
})

// Value: protects=the learner's page is the one that counts: what Codebook's own request draws goes on, and the same line pauses once the page is loaded; fails_when=that request uses the stop up, or the breakpoint of that time is not set anew for the page
test('a line that Codebook’s own request runs too pauses for the page of the learner', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdReadiness: true,
  })
  await run.untilOwnRequest()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: DRAWING('/orders'),
  })
  const resumed = await run.untilJournaled('breakpoint.page-stop-resumed')
  const shownBefore = run.run.view().snapshots.length
  run.releaseReadiness()
  await run.untilPageAsked()
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: DRAWING('/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(resumed, [{ reason: 'preparation', declaredIndex: 0 }])
  assert.equal(shownBefore, 0)
  assert.deepEqual(
    [pause.attribution, pause.scope, pause.preparationRequest],
    ['entry-load', undefined, undefined],
  )
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=the learner reads why a line that another file calls as it is loaded did not pause, and what to declare; fails_when=such a call counts as the first run of the stop's own file, or the miss names only what might have been
test('a function that another file calls as that one is loaded goes on, and the miss says so', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdReadiness: true,
  })
  await run.untilOwnRequest()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
    {
      name: '[project]/lib/other.ts [app-rsc] (ecmascript)',
      code: 'const other = tablesOf()',
    },
  ])

  // Act
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: LOADED_BY(frameAt(chunk, 'const other')),
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  run.releaseReadiness()
  await run.untilPageAsked()
  run.showPage()
  run.endLoad()
  await run.prepared

  // Assert
  assert.deepEqual(run.misses(), [
    'The page finished without reaching declared stop lib/tables.ts:1. Its line ran in a request that Codebook made itself to prepare the page, which counts for no stop, and not again for the page: Next can keep the result in a cache, and what runs as a file is loaded runs once. Declare the stop inside the component or function that runs on every render, or on the line of the call where another file calls its function as that file is loaded.',
  ])
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(run.run.view().stopsNotReached?.[0]?.serverRender),
    ),
    {
      phase: 'entry-render',
      stop: 'lib/tables.ts:1',
      pausedStops: [],
      notReachedStops: ['lib/tables.ts:1'],
    },
  )
})

// Value: protects=a question about client code of the first page: the component pauses in the page itself, and not in Next's drawing of it on the server before; fails_when=the server's drawing is shown or ends the run, or the pause waits for an operation
test('a component pauses in the page while it loads, after the server drew it', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'component'])
  await run.untilPageAsked()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  const drawing = await run.loadInServer('_drawn._.js', [
    await run.moduleOf(FORM_FILE, 'app-ssr'),
  ])

  // Act
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  const server = await run.read('server')
  await run.pauseInServer(drawing, FORM_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: DRAWING('/orders'),
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  run.showPage()
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])
  run.pauseInPageOf(inPage, FORM_FILE, PAUSED_AT)
  const component = await run.read('browser')
  run.endLoad()
  await run.prepared

  // Assert
  assert.deepEqual(
    [server, component].map((pause) => [
      pause.execution,
      pause.attribution,
      pause.declaredIndex,
      pause.executionIndex,
      { ...pause.page },
    ]),
    [
      [
        'server-render',
        'entry-load',
        0,
        0,
        { path: '/orders', route: '/orders', basis: 'route' },
      ],
      [
        'browser',
        'entry-load',
        1,
        1,
        { path: '/orders', route: '/orders', basis: 'address' },
      ],
    ],
  )
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'server-copy', declaredIndex: 1 },
  ])
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=the order in which the program ran: a part of the page that the server sends late comes after the component that the page showed meanwhile, whatever was declared first; fails_when=the server's stops are taken first as on webpack, or the pause that waits is lost
test('a late part of the server’s answer pauses after the component that ran before it', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'component'])
  await run.untilPageAsked()
  run.showPage()
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  run.pauseInPageOf(inPage, FORM_FILE, PAUSED_AT)
  const first = await run.pauseOf('browser')
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  await run.run.continue('browser', first.pause)
  const second = await run.read('server')
  run.endLoad()
  await run.prepared

  // Assert
  assert.deepEqual(
    [first, second].map(({ execution, executionIndex }) => [
      execution,
      executionIndex,
    ]),
    [
      ['browser', 0],
      ['server-render', 1],
    ],
  )
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=two server stops of one load: after the first the chat reads that the run waits for the second, and one that never comes is given up 20 s later with its name, while the page loads on; fails_when=the first continuation ends the pauses of the load, so the second one reads as an additional stop or as a page that does not load
test('after the first server stop of the load the run waits for the second one, and names it when it does not come', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'first-run'])
  await run.untilPageAsked()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  const pause = await run.pauseOf('server')
  const messageAtPause = run.run.view().renderMessage

  // Act
  await run.run.continue('server', pause.pause)
  const messageAfter = await waitUntil(
    () => run.run.view().renderMessage,
    'the run says what it waits for',
  )
  const shownMeanwhile = run.run.view().participants.server?.snapshot
  run.answerPage()
  run.pass(20)
  await waitUntil(() => run.misses().length > 0, 'the stop was given up')
  run.showPage()
  run.endLoad()
  await run.prepared

  // Assert
  assert.equal(shownMeanwhile, undefined)
  assert.equal(
    messageAtPause,
    'The server render of the entry page is paused; the page finishes loading after you continue. Stop it with codebook_stop if you do not continue.',
  )
  assert.equal(
    messageAfter,
    'Waiting for the next stop of the page load (2 of 2).',
  )
  assert.deepEqual(run.misses(), [
    "The page did not reach declared stop lib/tables.ts:1 within 20 s of the server's answer. The server loaded no script with this file while the page loaded, and the debugger found no code of the line in those from before. It may stand in a branch that this render did not take, the entry route may not import its module, or it may have run only while Codebook prepared the page (a module Next evaluated before the stop could be armed, a call by another module as that one loaded, or a cached result). To see it run, check that the entry route imports the module and that the line runs when the module loads, declare the stop on the line of that call, or declare it inside the component or function that runs on every render.",
  ])
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(run.run.view().stopsNotReached?.[0]?.serverRender),
    ),
    {
      phase: 'entry-render',
      stop: 'lib/tables.ts:1',
      pausedStops: ['app/orders/page.tsx:2'],
      notReachedStops: ['lib/tables.ts:1'],
    },
  )
})

// Value: protects=a stop that the page passes without running it: the run waits 20 s after the page has loaded, then goes on and says what the debugger knew of it; fails_when=the stop is given up as the document is complete, the run waits for ever or ends, or it names only what to declare
test('a component the page never runs is given up 20 s after the load, with what was seen of it', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['component'])
  await run.untilPageAsked()
  run.showPage()
  run.answerPage()
  run.endLoad()
  const readsBefore = run.readyStateReads()
  await waitUntil(
    () => run.readyStateReads() > readsBefore + 1,
    'the run saw the page complete',
  )
  const missedAtLoad = run.misses()

  // Act
  run.pass(20)
  await run.prepared

  // Assert
  assert.deepEqual(missedAtLoad, [])
  assert.deepEqual(run.misses(), [
    'The entry load reached no verified pause at the declared browser stop components/order-form.tsx:1 within 20 s after the page finished loading. The debugger found no code of the line in the scripts that the page loaded. It may stand in a branch that was not taken. To see it run, move the stop to a line that runs while the page loads (code that runs on mount, such as an effect), or declare it with afterOperation 1 or more after an operation that runs it.',
  ])
})

for (const { says, next } of [
  { says: 'all stacks below it', next: { callers: [] } },
  {
    says: 'the stacks behind its first await',
    next: {
      callers: [{ functionName: 'runNextTicks', url: 'node:internal/timers' }],
      isAfterAwait: true,
    },
  },
])
  // Value: protects=a slow part of the page pauses although the learner read other stops for a minute: the server has made so many stacks meanwhile that V8 threw away the one with Next in it; fails_when=the part goes on, and the run ends with a stop that was not reached; seam=seen in VS Code with Next 16.5.3, forms measured with Node 24.24
  test(`a late part of the page of which the debugger lost ${says} pauses, and is shown as not confirmed`, async (context) => {
    // Arrange
    const run = await turbopackEntryRun(context, ['page'])
    await run.untilPageAsked()
    const list = await run.loadInServer('_orders._.js', [
      await run.moduleOf(LIST_FILE, 'app-rsc'),
    ])

    // Act
    await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
      source: { line: 2, column: 7 },
      next: { ...next, store: 'request render /orders' },
    })
    const pause = await run.pauseOf('server')

    // Assert
    assert.deepEqual(
      [pause.execution, pause.attribution, { ...pause.page }],
      [
        'server-render',
        'unconfirmed',
        { path: '/orders', route: '/orders', basis: 'unconfirmed' },
      ],
    )
  })

// Value: protects=a run that let a hit of the page go on for want of a proof says so: the chat would else tell the learner that the page never ran the line; fails_when=the words of Codebook's own request, "and not again for the page", are told, or those of another page stand first
test('a miss names first the hit of the page that nothing proved', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  await run.untilPageAsked()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  const source = { line: 2, column: 7 }

  // Act
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source,
    next: DRAWING('/orders'),
    sender: 'codebook',
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source,
    next: DRAWING('/orders/new'),
  })
  await run.untilJournaled('breakpoint.page-stop-resumed', 2)
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source,
    next: {
      callers: [{ functionName: 'listOnTimeout', url: 'node:internal/timers' }],
      store: 'request render /orders',
    },
  })
  await run.untilJournaled('page-stop.unproven')
  run.showPage()
  run.endLoad()
  await run.prepared

  // Assert
  assert.deepEqual(run.misses(), [
    'The page finished without reaching declared stop app/orders/page.tsx:2. Codebook let its breakpoint go on 1 time (caller-unknown). Nothing that Next keeps beside a request tells that the line ran for the drawing of a page, a Server Action or a route handler. Its line ran 1 time for another page, where Codebook let it go on.',
  ])
})

// Value: protects=the chat reads what was seen of a missed stop and no more: the page can have run the line before its breakpoint came; fails_when=the drawing on the server is told as the only run
test('a component that only the server was seen to draw is missed with what was seen', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'component'])
  await run.untilPageAsked()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  const drawing = await run.loadInServer('_drawn._.js', [
    await run.moduleOf(FORM_FILE, 'app-ssr'),
  ])
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  await run.read('server')
  await run.pauseInServer(drawing, FORM_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: DRAWING('/orders'),
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  run.showPage()
  run.answerPage()
  run.endLoad()
  const readsBefore = run.readyStateReads()
  await waitUntil(
    () => run.readyStateReads() > readsBefore + 1,
    'the run saw the page complete',
  )

  // Act
  run.pass(20)
  await run.prepared

  // Assert
  assert.deepEqual(run.misses(), [
    'The entry load reached no verified pause at the declared browser stop components/order-form.tsx:1 within 20 s after the page finished loading. The server ran the line as Next drew the component there, and no run of it in the page was seen. It may stand in a branch that was not taken. To see it run, move the stop to a line that runs while the page loads (code that runs on mount, such as an effect), or declare it with afterOperation 1 or more after an operation that runs it.',
  ])
})

// Value: protects=a stop that the chat declared for the server in a client component: the reason names what to declare, and nothing that might have been; fails_when=the drawing on the server is shown as the page's own code, or the miss offers causes that are known to be wrong; no_claim=the refusal before the start that webpack gives
test('a server stop that only Next’s drawing of a component runs is missed with what to declare', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  await run.untilPageAsked()
  const drawing = await run.loadInServer('_drawn._.js', [
    await run.moduleOf(LIST_FILE, 'app-ssr'),
  ])

  // Act
  await run.pauseInServer(drawing, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  run.showPage()
  run.endLoad()
  await run.prepared

  // Assert
  assert.deepEqual(run.misses(), [
    'The page finished without reaching declared stop app/orders/page.tsx:2. Only client components ran the line, as Next drew them on the server: declare participant "browser" for it.',
  ])
})

// Value: protects=a stop on a line without code: nothing was sent yet, so the run ends with the line to declare instead of going on without the stop; fails_when=the pause at another line is shown, or the learner waits for the whole load; no_claim=a refusal before the start
test('a stop of the load that the debugger can only place past its citation ends the run with the line to declare', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  await run.untilPageAsked()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.placeInServer(LIST_FILE, { line: 3 })
  await run.pauseInServer(list, LIST_FILE, 'return nextTheme', {
    source: { line: 3, column: 3 },
    next: DRAWING('/orders'),
  })
  await run.prepared.catch(() => undefined)

  // Assert
  assert.deepEqual(
    [...run.run.view().failures],
    [
      'Error: The first place from app/orders/page.tsx:2 on where the debugger can pause is line 3, and the citation of the stop ends at line 2: cite the lines up to 3, or declare the stop on line 3.',
    ],
  )
  assert.equal(run.run.view().snapshots.length, 0)
})

// Value: protects=the entry load comes before the operations: a stop of the first press waits until the page stands and the press is sent, though the page runs its line while it loads; fails_when=the later stop pauses the load, or the run offers the press before the stops of the load are over
test('a stop of the first operation waits until the entry load is over', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'component'], {
    operations: {
      operations: [OPEN],
      stopOperations: [0, 1],
      stopParticipants: ['server', 'browser'],
    },
  })
  await waitUntil(
    () => run.navigations.length > 0,
    'the entry page was asked for',
  )
  run.askForPage('/orders')
  const armedForLoad = run.journaled('page-stop.armed')
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  const ofLoad = await run.read('server')
  run.showPage()
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])
  run.endLoad()
  await run.prepared
  const statusAfterLoad = run.run.view().status
  run.run.action('op-1', 'repository-operation')
  await waitUntil(
    () => run.journaled('page-stop.armed').length === 1,
    'the stop of the load was armed alone',
  )
  await waitUntil(() => run.ownedBreakpointsRequested() > 1, 'the second stop')
  run.acknowledgeOwnedBreakpointsInPage({ withoutPlace: true })
  await waitUntil(() => run.inputsSeen() === 1, 'the press was sent')
  run.pauseInPageOf(inPage, FORM_FILE, PAUSED_AT)
  const ofPress = await run.pauseOf('browser')

  // Assert
  assert.deepEqual(
    armedForLoad.map(({ declaredIndex }) => declaredIndex),
    [0],
  )
  assert.equal(statusAfterLoad, 'ready')
  assert.deepEqual(
    [ofLoad, ofPress].map(({ attribution, operationIndex }) => [
      attribution,
      operationIndex,
    ]),
    [
      ['entry-load', undefined],
      [undefined, undefined],
    ],
  )
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=a page behind a sign-in: Codebook's own request is sent away, so the file is loaded by the first load with the learner's session, and its first run pauses there; fails_when=only the first request is watched, or a pause of the page at the same breakpoint ends the run
test('behind a sign-in the first run of a file pauses in the load that prepares the page', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdNavigation: true,
    savedSession: { admission: 'saved' },
    entryAnswer: { status: 307, location: '/login' },
    navigationLandings: ['/orders', '/orders'],
    documentReadyState: 'complete',
    loadingFromNavigation: 2,
    operations: {
      operations: [],
      stopOperations: [0],
      stopParticipants: ['server'],
      signInPaths: ['/login'],
    },
  })
  await waitUntil(
    () => run.navigations.length > 0,
    'the page is loaded once ahead',
  )
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])

  // Act
  // The editor sets the breakpoint in the page too, where React's copy of a server file can stop at it.
  run.emitStopped({
    hitBreakpointIds: run.acknowledgeOwnedBreakpointsInPage(),
  })
  await run.untilJournaled('breakpoint.preparation-hit-resumed')
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: LOADED_BY(),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(
    [pause.attribution, pause.preparationRequest, pause.scope],
    ['preparation', 'warm-load', 'module'],
  )
  assert.equal(run.run.view().snapshotCaptures?.[pause.id]?.status, 'absent')
})

// Value: protects=the time a learner reads at a pause of Codebook's own request: it costs neither the request nor the setup; fails_when=the request's limit or the setup's runs on while the pause is held, and the run ends under the learner
test('a pause in Codebook’s own request can be read for longer than the setup may take', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run', 'component'], {
    holdReadiness: true,
  })
  await run.untilOwnRequest()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: LOADED_BY(),
  })
  const pause = await run.pauseOf('server')

  // Act
  run.pass(100)
  await run.run.continue('server', pause.pause)
  run.releaseReadiness()
  await run.untilPageAsked()
  run.showPage()
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])
  run.pauseInPageOf(inPage, FORM_FILE, PAUSED_AT)
  await run.read('browser')
  run.endLoad()
  await run.prepared

  // Assert
  assert.deepEqual([...run.run.view().failures], [])
  assert.equal(run.run.view().preparationHeldMs, 100_000)
})

// Value: protects=whatever else pauses Codebook's own request goes on; fails_when=the server stands there for good, or the run ends for a stop nobody declared
test('a pause at no stop goes on in Codebook’s own request', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdReadiness: true,
  })
  await run.untilOwnRequest()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, { hitBreakpoints: [] })
  await run.untilJournaled('breakpoint.preparation-hit-resumed')

  // Assert
  assert.equal(run.run.view().status, 'preparing')
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=a breakpoint that the learner set is never passed over in silence, whoever sent the request; fails_when=the server goes on from it with a line in the journal alone
test('a breakpoint of the learner’s in Codebook’s own request is handled as at every other time', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdReadiness: true,
  })
  await run.untilOwnRequest()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    hitBreakpoints: ['the learner’s'],
  })
  await waitUntil(() => run.run.view().failures.length > 0, 'the run ended')
  await run.prepared.catch(() => undefined)

  // Assert
  assert.deepEqual(
    [...run.run.view().failures],
    ['Unexpected or additional server stop invalidated the declared operation'],
  )
  assert.deepEqual(run.journaled('breakpoint.preparation-hit-resumed'), [])
})

// Value: protects=an entry path that a proxy or a rewrite answers from another page: that page's render is the entry load; fails_when=the address has to match the route, and the hit reads as another page's
test('the render of a page that a rewrite leads to belongs to the entry load', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'], {
    entryPath: '/welcome',
    serverRuntime: {
      appPaths: { '/[lang]/orders/page': 'app/[lang]/orders/page.js' },
    },
  })
  await waitUntil(() => run.navigations.length > 0, 'the page is asked for')
  run.askForPage('/welcome')
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/[lang]/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(
    [pause.attribution, { ...pause.page }],
    [
      'entry-load',
      { path: '/welcome', route: '/[lang]/orders', basis: 'route' },
    ],
  )
})

// Value: protects=a page that goes on to another address by itself as it loads: its component pauses, and the pause names the address that stood; fails_when=the hit reads as another page's and the stop is missed; seam=the App Router changes the address without a new document
test('a component pauses also where the page has moved to another address while it loads', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['component'])
  await run.untilPageAsked()
  run.showPage()
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])

  // Act
  run.landOn('/orders/new', 'within-document')
  run.pauseInPageOf(inPage, FORM_FILE, PAUSED_AT)
  const pause = await run.pauseOf('browser')

  // Assert
  assert.deepEqual(
    [pause.attribution, { ...pause.page }],
    [
      'entry-load',
      { path: '/orders/new', route: '/orders/new', basis: 'address' },
    ],
  )
})

// Value: protects=the moment between Codebook's own request and the page's: what its last render still runs is nobody's; fails_when=a pause that was on its way as the breakpoint was taken back counts for the page, which was not asked for yet, ends the run as an unexpected stop, or the server is held at each script although no stop is set
test('a pause that comes late from Codebook’s own request goes on, and the page pauses anew', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdReadiness: true,
    startsBehindAnotherWindow: true,
  })
  await run.untilOwnRequest()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])
  const hit = { source: AT_THE_NAME, next: DRAWING('/orders') }

  // Act
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    ...hit,
    order: 'cdp-only',
  })
  run.releaseReadiness()
  await run.untilJournaled('preparation.window-closed')
  // The page waits for the learner's window, so nothing asks for it yet.
  run.server!.stopDap()
  await run.untilJournaled('breakpoint.page-stop-resumed')
  const resumed = run.journaled('breakpoint.page-stop-resumed')
  const heldInBetween = run.server!.runtimeBreakpoints()
  run.bringWindowToFront()
  await run.untilPageAsked()
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, hit)
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(resumed, [{ reason: 'before-operation', declaredIndex: 0 }])
  assert.deepEqual(heldInBetween, [])
  assert.equal(pause.attribution, 'entry-load')
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=a chat hears before anything starts that one line cannot be two stops of the page load; fails_when=the second breakpoint takes the first one's place in the editor, or the refusal speaks of an operation 0
test('two stops of the page load on one line are refused before anything starts', async (context) => {
  // Act
  const run = await turbopackEntryRun(context, ['page'], {
    operations: {
      operations: [],
      stopOperations: [0, 0],
      stopParticipants: ['server', 'server'],
    },
    additionalStops: [
      {
        line: 2,
        column: 7,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
  })

  // Assert
  await assert.rejects(run.prepared, {
    code: 'NEXT_STOP_NOT_SEALED',
    message:
      'Declared stops 1 and 2 both stand at app/orders/page.tsx:2 at the page load. One place takes one stop there.',
  })
  assert.deepEqual(run.launchConfigurations, [])
})

// Value: protects=a chat that waits for the run hears of a pause in the page while the first page still loads; fails_when=the run reads `preparing` until the load is over, so the wait lasts to its end at each such pause
test('a pause in the page during its first load is news for the chat that waits', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['component'])
  const { service, receipt } = await serviceHosting(context, run)
  const record = service.record(receipt)
  await run.untilPageAsked()
  run.showPage()
  const before = service.state(record).state
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])

  // Act
  run.pauseInPageOf(inPage, FORM_FILE, PAUSED_AT)
  await run.pauseOf('browser')
  const paused = await waitUntil(() => {
    const view = service.state(record)
    return view.nextActions?.includes('continue-browser') ? view : undefined
  }, 'the pause that a chat can continue')

  // Assert
  assert.deepEqual([before, paused.state], ['preparing', 'paused-browser'])
})

// Value: protects=the replay of such a run: the saved study opens again and names each pause as the learner saw it; fails_when=the validator refuses a first run in Codebook's own request before a pause of the page, or a label is lost on the way
test('the study of a run that paused in the entry load opens again with its pauses', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run', 'component'], {
    holdReadiness: true,
  })
  const hosted = await serviceHosting(context, run)
  hosted.holdMaintenance()
  await run.untilOwnRequest()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: LOADED_BY(),
  })
  await run.read('server')
  run.releaseReadiness()
  await run.untilPageAsked()
  run.showPage()
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])
  run.pauseInPageOf(inPage, FORM_FILE, PAUSED_AT)
  await run.read('browser')
  run.endLoad()
  await waitUntil(
    () => run.run.view().status === 'completed',
    'the completed run',
  )

  // Act
  // The run still notes its end: a study is given once nothing changed while it was read, and the editor asks again as this does.
  const saved = await waitUntil(
    () =>
      captureStudy(
        hosted.service,
        hosted.service.record(hosted.receipt),
        'a'.repeat(64),
      ),
    'a study of a run that stands still',
  )
  const library = new LearningLibrary(
    join(run.directory, '.replays'),
    'a'.repeat(64),
  )
  await library.saveStudy(saved)
  const reopened = await library.readStudy(saved.id)

  // Assert
  assert.deepEqual(
    reopened.observations.map((observation) => [
      observation.execution,
      observation.attribution,
      observation.scope,
      observation.declaredIndex,
    ]),
    [
      ['server-render', 'preparation', 'module', 0],
      ['browser', 'entry-load', undefined, 1],
    ],
  )
})

// Value: protects=two server stops of one drawing, where the second pause comes before the first continue is acknowledged: it is shown next, as Codebook's own, so the learner's cursor stays in the chat; fails_when=the early pause is lost and the run waits 20 s for it, or the editor takes the keyboard as for a breakpoint of the learner
test('a second server stop that pauses before the first continue is answered is shown next', async (context) => {
  // Arrange
  codebookStopLedger.reset()
  const run = await turbopackEntryRun(context, ['page', 'first-run'])
  await run.untilPageAsked()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(chunk, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  const first = await run.pauseOf('server')

  // Act
  const answerContinue = run.server!.holdNextContinueAnswer()
  const continued = run.run.continue('server', first.pause)
  await waitUntil(
    () => run.server!.continues.length === 1,
    'the server was let go on',
  )
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: DRAWING('/orders'),
    behind: 'tables.ts',
  })
  answerContinue()
  await continued
  await waitUntil(() => {
    assert.deepEqual([...run.run.view().failures], [])
    return run.run.view().snapshots.length === 2
  }, 'the pause of the second stop')

  // Assert
  assert.deepEqual(
    [...run.run.view().snapshots].map(
      ({ attribution, declaredIndex, executionIndex }) => [
        attribution,
        declaredIndex,
        executionIndex,
      ],
    ),
    [
      ['entry-load', 0, 0],
      ['entry-load', 1, 1],
    ],
  )
  assert.equal(codebookStopLedger.isCodebookCausedStop('server-session'), true)
})

// Value: protects=a server stop that paused, then a component that the page never runs: the page has its 20 s from its own load, and the run names the component; fails_when=the wait counts from the continue, so a slow page ends the run, or the sentence tells of a server render that was not reached
test('after a server stop the run waits for the page to load before it gives a component up', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'component'])
  await run.untilPageAsked()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  await run.read('server')

  // Act
  run.showPage()
  run.answerPage()
  run.pass(15)
  run.endLoad()
  const readsBefore = run.readyStateReads()
  await waitUntil(
    () => run.readyStateReads() > readsBefore + 1,
    'the run saw the page complete',
  )
  run.pass(15)
  const missedAfter15Seconds = run.misses()
  run.pass(5)
  await run.prepared

  // Assert
  assert.deepEqual(missedAfter15Seconds, [])
  assert.deepEqual(run.misses(), [
    'The entry load reached no verified pause at the declared browser stop components/order-form.tsx:1 within 20 s after the page finished loading. The debugger found no code of the line in the scripts that the page loaded. It may stand in a branch that was not taken. To see it run, move the stop to a line that runs while the page loads (code that runs on mount, such as an effect), or declare it with afterOperation 1 or more after an operation that runs it.',
  ])
})

// Value: protects=two files that the same request loads one after the other, as a data file and the client that uses it: both first runs are shown; fails_when=the second pause comes before the first continue is answered and ends the run as a stop nobody declared
test('two lines that run as their files are loaded both pause in the request Codebook makes itself', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdReadiness: true,
    operations: {
      operations: [],
      stopOperations: [0, 0],
      stopParticipants: ['server', 'server'],
    },
    fixture: {
      source: 'var nextTheme = "dark"\nvar nextRoom = nextTheme\n',
      declaredLine: 1,
      declaredColumn: 5,
      citationEndLine: 2,
    },
    additionalStops: [
      {
        line: 2,
        column: 5,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
  })
  await run.untilOwnRequest()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: LOADED_BY(),
  })
  const first = await run.pauseOf('server')

  // Act
  const answerContinue = run.server!.holdNextContinueAnswer()
  const continued = run.run.continue('server', first.pause)
  await waitUntil(
    () => run.server!.continues.length === 1,
    'the server was let go on',
  )
  await run.pauseInServer(chunk, TABLES_FILE, 'nextRoom', {
    source: { line: 2, column: 5 },
    next: LOADED_BY(),
  })
  answerContinue()
  await continued
  await waitUntil(
    () =>
      run.run.view().failures.length > 0 ||
      run.run.view().snapshots.length === 2,
    'the second pause',
  )

  // Assert
  assert.deepEqual([...run.run.view().failures], [])
  assert.deepEqual(
    [...run.run.view().snapshots].map(
      ({ declaredIndex, attribution, scope }) => [
        declaredIndex,
        attribution,
        scope,
      ],
    ),
    [
      [0, 'preparation', 'module'],
      [1, 'preparation', 'module'],
    ],
  )
})

// Value: protects=a server stop in work that goes on behind the answer: its pause is still being read as the page has loaded, and counts; fails_when=the end of the load is taken for a missed stop, and the run ends beside its own pause
test('a server stop that is being read as the page finishes loading is not missed', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  await run.untilPageAsked()
  run.showPage()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  const answerStack = run.server!.holdNextStackTrace()
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  run.endLoad()
  const readsBefore = run.readyStateReads()
  await waitUntil(
    () => run.readyStateReads() > readsBefore + 1,
    'the run saw the page complete',
  )
  answerStack()
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.attribution, 'entry-load')
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=a page that does not finish loading after its server stop, with a component's stop still ahead: the run ends for the page, not for a server render that was missed; fails_when=the reason names the component as a stop of the server
test('a page that never finishes loading after its server stop ends the run as a page that does not load', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'component'])
  await run.untilPageAsked()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  await run.read('server')

  // Act
  run.showPage()
  run.answerPage()
  run.pass(20)
  await run.prepared.catch(() => undefined)

  // Assert
  assert.deepEqual(
    [...run.run.view().failures],
    [
      "ENTRY_LOAD_TIMEOUT: The entry page did not finish loading within 20 s of the server's answer. Start a new run; if it repeats, check the app's own output.",
    ],
  )
})

// Value: protects=a page behind a sign-in that puts another address in place of its own as it loads, as a list that adds its filter: a component's stop of the first press still belongs to it; fails_when=the address of the load that prepared the page is kept, so the press's own page reads as another one
test('behind a sign-in a page that changed its address as it loaded is still the page of a later stop', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'component'], {
    savedSession: { admission: 'saved' },
    entryAnswer: { status: 307, location: '/login' },
    navigationLandings: ['/orders', '/orders'],
    documentReadyState: 'complete',
    loadingFromNavigation: 2,
    operations: {
      operations: [OPEN],
      stopOperations: [0, 1],
      stopParticipants: ['server', 'browser'],
      signInPaths: ['/login'],
    },
  })
  // The load that prepares the page shows it once before.
  await waitUntil(() => run.navigations.length > 0, 'the page is prepared')
  run.reportLateCommit()
  await waitUntil(() => run.navigations.length > 1, 'the page is asked for')
  run.askForPage('/orders')
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  await run.read('server')
  run.showPage()
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])

  // Act
  run.landOn('/orders/latest', 'within-document')
  run.endLoad()
  await run.prepared
  run.run.action('op-1', 'repository-operation')
  await waitUntil(() => run.ownedBreakpointsRequested() > 1, 'the second stop')
  run.acknowledgeOwnedBreakpointsInPage({ withoutPlace: true })
  await waitUntil(() => run.inputsSeen() === 1, 'the press was sent')
  run.pauseInPageOf(inPage, FORM_FILE, PAUSED_AT)
  const pause = await run.pauseOf('browser')

  // Assert
  assert.equal(pause.page?.path, '/orders/latest')
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=the values a learner reads belong to the page they opened: Codebook gives its own first request up once the status is there, and the server goes on with its late part for the same route; fails_when=that part is shown as the load of the page, with the values of a request without cookies, and the page's own run of the line is passed as a repeat; seam=Next's store names the sender, measured with nine versions of Next
test('a late part that the server still draws for Codebook’s own request goes on, and the page’s own pauses', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  await run.untilPageAsked()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  const hit = { source: { line: 2, column: 7 }, next: DRAWING('/orders') }

  // Act
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    ...hit,
    sender: 'codebook',
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  const shownBefore = run.run.view().snapshots.length
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, hit)
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(shownBefore, 0)
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'preparation', declaredIndex: 0 },
  ])
  assert.equal(pause.attribution, 'entry-load')
  assert.deepEqual([...run.run.view().failures], [])
})

for (const { stop, file, layer, hit } of [
  {
    stop: 'page',
    file: LIST_FILE,
    layer: 'app-rsc',
    hit: { source: { line: 2, column: 7 }, next: DRAWING('/orders') },
  },
  {
    stop: 'first-run',
    file: TABLES_FILE,
    layer: 'app-rsc',
    hit: {
      source: AT_THE_NAME,
      next: { ...LOADED_BY(), store: 'request render /orders' },
    },
  },
] as const)
  // Value: protects=an application whose proxy writes the headers of a request anew: nothing tells Codebook's request from the page's there, and the pause says that it is not confirmed; fails_when=the pause is called the load of the page; seam=both read alike in Next 16.5.3 and 15.5.9 behind such a proxy
  test(`a pause at a stop of the kind ${stop} whose request the project left unnamed is shown as not confirmed`, async (context) => {
    // Arrange
    const run = await turbopackEntryRun(context, [stop])
    await run.untilPageAsked()
    const chunk = await run.loadInServer('_orders._.js', [
      await run.moduleOf(file, layer),
    ])

    // Act
    await run.pauseInServer(chunk, file, PAUSED_AT, {
      ...hit,
      sender: 'unnamed',
    })
    const pause = await run.pauseOf('server')

    // Assert
    assert.equal(pause.attribution, 'unconfirmed')
  })

// Value: protects=an application that sends a Server Action as its first page loads: the action's request keeps the marks that Next reads again after it; fails_when=the run looks at the headers of that request, which before Next 16.5.3 takes them out, or calls the action not confirmed for it; seam=getHeaders of Next 15.5.9 and 16.0 to 16.5.2, read
test('the request of a Server Action is not looked at', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  await run.untilPageAsked()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: ACTION('/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(run.server!.senderReads, [])
  assert.deepEqual(
    [pause.execution, pause.page?.basis],
    ['server-action', 'route'],
  )
})

// Value: protects=a file that only a late part of the page loads: where Codebook's own request came to it first, the first run is not the page's; fails_when=it is shown as module evaluation of the page load
test('a file that the rest of Codebook’s own request loads is not shown as loaded by the page', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'])
  await run.untilPageAsked()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: { ...LOADED_BY(), store: 'request render /orders' },
    sender: 'codebook',
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')

  // Assert
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'preparation', declaredIndex: 0 },
  ])
  assert.equal(run.run.view().snapshots.length, 0)
})

// Value: protects=a page that fetches its own route handler as it loads: the handler's copy of a file is no code of the page; fails_when=its first run is shown as a server render of the page; seam=layer measured with Next 15.5.31 to 16.6 canary
test('a file that only a route handler loads is not shown as a render of the page', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'])
  await run.untilPageAsked()
  const chunk = await run.loadInServer('_weather._.js', [
    await run.moduleOf(TABLES_FILE, 'app-route'),
  ])

  // Act
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: LOADED_BY(),
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')

  // Assert
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'unproven', declaredIndex: 0 },
  ])
  assert.equal(run.run.view().snapshots.length, 0)
})

// Value: protects=a first page that needs longer than 20 s before its component runs, as a first compile does: the load has the whole time of the setup; fails_when=a run with stops of the page alone gets the 20 s of a server render and ends before the page came
test('a page that takes 25 seconds to load still pauses in its component', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['component'])
  await run.untilPageAsked()
  run.answerPage()

  // Act
  run.pass(25)
  const failuresMeanwhile = [...run.run.view().failures]
  run.showPage()
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])
  run.pauseInPageOf(inPage, FORM_FILE, PAUSED_AT)
  const pause = await run.pauseOf('browser')

  // Assert
  assert.deepEqual(failuresMeanwhile, [])
  assert.equal(pause.attribution, 'entry-load')
})

// Value: protects=what the chat reads while it waits: only the server's stops count as stops of a render, and only once one of them was continued; fails_when=it reads of a next stop before the first one paused, of three stops where two are of the server, or of a server stop where only a component is left
test('the word on the next stop of the render counts the server’s stops alone', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'component'], {
    operations: {
      operations: [],
      stopOperations: [0, 0, 0],
      stopParticipants: ['server', 'server', 'browser'],
    },
    fixture: {
      source: PAGE_TEXT,
      declaredLine: 2,
      declaredColumn: 7,
      citationEndLine: 3,
    },
    additionalStopFileStops: [1],
    additionalStops: [
      {
        line: 3,
        column: 3,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
      {
        line: 1,
        column: 5,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
  })
  await run.untilPageAsked()
  const messageBefore = run.run.view().renderMessage
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  await run.read('server')
  const messageAfterFirst = await waitUntil(
    () => run.run.view().renderMessage,
    'the run says what it waits for',
  )
  await run.pauseInServer(list, LIST_FILE, 'return nextTheme', {
    source: { line: 3, column: 3 },
    next: DRAWING('/orders'),
  })
  await run.read('server')
  await waitUntil(
    () => run.run.view().status === 'acting',
    'the run goes on to the component',
  )
  const messageAfterSecond = run.run.view().renderMessage

  // Assert
  assert.equal(messageBefore, undefined)
  assert.equal(
    messageAfterFirst,
    'Waiting for the next stop of the page load (2 of 2).',
  )
  assert.equal(messageAfterSecond, undefined)
})

// Value: protects=a run that ends with two server stops left: the chat reads both, and declares both anew; fails_when=only the first one is named; no_claim=the reason of the second one
test('a load that reaches none of its server stops names each of them', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'first-run'])
  await run.untilPageAsked()

  // Act
  run.showPage()
  run.endLoad()
  await run.prepared.catch(() => undefined)

  // Assert
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(run.run.view().stopsNotReached?.[0]?.serverRender),
    ).notReachedStops,
    ['app/orders/page.tsx:2', 'lib/tables.ts:1'],
  )
})

// Value: protects=the page that a first run is told with is the one that was asked for; fails_when=it is told with the page that stood in the browser before, such as the one of a warm load behind a sign-in
test('a file loaded for the page is told with that page, not with the one that stood before', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdNavigation: true,
    savedSession: { admission: 'saved' },
    entryAnswer: { status: 307, location: '/login' },
    navigationLandings: ['/orders', '/orders'],
    documentReadyState: 'complete',
    loadingFromNavigation: 2,
    operations: {
      operations: [],
      stopOperations: [0],
      stopParticipants: ['server'],
      signInPaths: ['/login'],
    },
  })
  await waitUntil(
    () => run.navigations.length > 0,
    'the page is loaded once ahead',
  )
  run.answerNavigation()
  run.landOn('/orders/latest', 'within-document')
  await waitUntil(() => run.navigations.length > 1, 'the page is asked for')
  run.askForPage('/orders')
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: LOADED_BY(),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.attribution, 'entry-load')
  assert.deepEqual(
    { ...pause.page },
    { path: '/orders', route: '/orders', basis: 'navigation' },
  )
})

// Value: protects=the first run of a file after an operation is not the load of the first page; fails_when=it is shown with the words of that load
test('a file that the server loads only after an operation is not shown as the page load', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'first-run'], {
    operations: {
      operations: [OPEN],
      stopOperations: [0, 1],
      stopParticipants: ['server', 'server'],
    },
  })
  await run.untilPageAsked()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  await run.read('server')
  run.showPage()
  run.endLoad()
  await run.prepared

  // Act
  run.run.action('op-1', 'repository-operation')
  await waitUntil(() => run.inputsSeen() === 1, 'the press was sent')
  const chunk = await run.loadInServer('_later._.js', [
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(chunk, TABLES_FILE, PAUSED_AT, {
    source: AT_THE_NAME,
    next: LOADED_BY(),
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')

  // Assert
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'unproven', declaredIndex: 1 },
  ])
  assert.equal(run.run.view().snapshots.length, 1)
  assert.deepEqual(run.server!.senderReads, [1])
})

// Value: protects=an application whose first page goes on to another one by itself: the learner reads which one stands there and how to start there; fails_when=the miss says only that the line ran for another page
test('a stop on the page that the first one goes on to is missed with how to start there', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'], {
    entryPath: '/',
    serverRuntime: {
      appPaths: {
        '/page': 'app/page.js',
        '/orders/page': 'app/orders/page.js',
      },
    },
  })
  await waitUntil(() => run.navigations.length > 0, 'the page is asked for')
  run.askForPage('/')
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  run.commitMainFrame('/')
  await run.pauseInServer(list, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  run.landOn('/orders', 'within-document')
  run.endLoad()
  await run.prepared

  // Assert
  assert.deepEqual(run.misses(), [
    'The page finished without reaching declared stop app/orders/page.tsx:2. Its line ran 1 time for another page, where Codebook let it go on. The page went on to /orders as it loaded: to pause in what runs there, start a new run with that page as its entryPath.',
  ])
})

// Value: protects=an application whose server sends the first address on: the run ends with the page it led to, whose recovery says to start there, on Turbopack as on webpack; fails_when=it ends as a stop that was missed
test('a first address that the server sends on ends the run with the page it led to', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'], {
    entryPath: '/',
    serverRuntime: {
      appPaths: {
        '/page': 'app/page.js',
        '/orders/page': 'app/orders/page.js',
      },
    },
  })
  await waitUntil(() => run.navigations.length > 0, 'the page is asked for')
  run.askForPage('/')

  // Act
  run.commitMainFrame('/orders')
  await run.prepared.catch(() => undefined)

  // Assert
  assert.deepEqual(
    [...run.run.view().failures],
    [
      'NEXT_ENTRY_REDIRECTED: The page left the entry path / for /orders once the page loaded (a redirect in the page), so Codebook sent no input or click; the browser Codebook opened is closed with the run.',
    ],
  )
})

// Value: protects=a page that goes on to another one by itself as it loads: a component that came with that one is told with it; fails_when=it is told with the page it left; seam=the address changes once the next page is drawn
test('a component of the page that the first one goes on to is told with that page', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['component'])
  await run.untilPageAsked()
  run.showPage()
  run.emitPageEvent('Network.requestWillBeSent', {
    requestId: 'next-page',
    loaderId: 'entry',
    frameId: 'main',
    type: 'Fetch',
    request: {
      url: 'http://localhost:4321/orders/new?_rsc=1',
      method: 'GET',
      headers: { RSC: '1' },
    },
  })
  run.emitPageEvent('Network.responseReceived', {
    requestId: 'next-page',
    type: 'Fetch',
    response: {
      url: 'http://localhost:4321/orders/new?_rsc=1',
      status: 200,
      headers: { 'content-type': 'text/x-component' },
    },
  })
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])

  // Act
  run.pauseInPageOf(inPage, FORM_FILE, PAUSED_AT)
  const pause = await run.pauseOf('browser')

  // Assert
  assert.deepEqual(
    [pause.attribution, { ...pause.page }],
    [
      'entry-load',
      { path: '/orders/new', route: '/orders/new', basis: 'navigation' },
    ],
  )
})

// Value: protects=a value in the first address that nobody may read in the run's journal; fails_when=a stop that is set before Next named the page's route is journaled with the address as declared; no_claim=the configuration itself, which holds the address the learner declared
test('a token in the first address does not reach the journal with the stop', async (context) => {
  // Arrange
  const token = `ghp_${'a'.repeat(36)}`

  // Act
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdReadiness: true,
    entryPath: `/orders/${token}`,
    serverRuntime: {
      appPaths: { '/orders/[id]/page': 'app/orders/[id]/page.js' },
    },
  })
  await run.untilOwnRequest()

  // Assert
  assert.deepEqual(
    run.journaled('page-stop.armed').map(({ page }) => page),
    ['/[masked]'],
  )
})

// Value: protects=the same where a folder of the address is written in brackets, as a route is; fails_when=such an address is taken for a route, which names no value
test('a token in a first address with brackets does not reach the journal either', async (context) => {
  // Arrange
  const token = `ghp_${'a'.repeat(36)}`

  // Act
  const run = await turbopackEntryRun(context, ['first-run'], {
    holdReadiness: true,
    entryPath: `/orders/[draft]/${token}`,
    serverRuntime: {
      appPaths: { '/orders/[...rest]/page': 'app/orders/[...rest]/page.js' },
    },
  })
  await run.untilOwnRequest()

  // Assert
  const [page] = run.journaled('page-stop.armed').map(({ page }) => page)
  assert.equal(page, '/[masked]')
})

// Value: protects=a stop in generateStaticParams, which Next runs in a process that no run sees: the learner reads that, and nothing that contradicts it; fails_when=what may have been the cause follows the reason
test('a missed stop in generateStaticParams is told with its reason alone', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'], {
    fixture: {
      source:
        'export async function generateStaticParams() {\n  var nextTheme = "dark"\n  return [{ nextTheme }]\n}\n',
      declaredLine: 2,
      declaredColumn: 7,
      citationEndLine: 2,
    },
  })
  await run.untilPageAsked()

  // Act
  run.showPage()
  run.endLoad()
  await run.prepared

  // Assert
  assert.deepEqual(run.misses(), [
    'The page finished without reaching declared stop app/orders/page.tsx:2. Next runs generateStaticParams in a process of its own, which a run does not watch: declare the stop in the page, which gets the values as params.',
  ])
})

// Value: protects=the question what the server does when the page opens: an effect of the page that has loaded calls it, and the line runs only then; fails_when=the stop is given up at the first look that finds the page loaded, and the learner reads that the line was not reached; seam=on real Next 16.5.3 such a call came up to 1 s after the load
test('a stop on the server is waited for while the loaded page has a request open to the application', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  await run.untilPageAsked()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  run.showPage()
  run.answerPage()
  run.endLoad()
  await sleep(300)
  run.pageRequest.start(
    '31',
    'http://localhost:4321/orders',
    'Fetch',
    'main',
    'POST',
  )
  await sleep(2_300)

  // Act
  await run.pauseInServer(chunk, LIST_FILE, 'nextTheme = "dark"', {
    source: { line: 2, column: 7 },
    next: ACTION('/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.execution, 'server-action')
  assert.equal(run.run.view().stopsNotReached, undefined)
})

// Protects from: a learner told that Codebook met a stop nobody declared, when the server reached the declared line in the moment the run gave it up.
test('a stop reached while its breakpoint is taken back ends the run with that reason', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  const prepared = run.prepared.catch((error: unknown) => error)
  await run.untilPageAsked()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  const [entry] = run.run['pageStops']!['entries']
  const { id } = run.breakpoints.find((candidate) =>
    candidate.id.startsWith('owned-breakpoint'),
  )!
  const breakpoint = entry!.breakpoint!
  const remove = breakpoint.remove.bind(breakpoint)
  breakpoint.remove = (): void => {
    remove()
    run.server!.hit({
      scriptId: chunk.scriptId,
      generated: placeOf(chunk.scriptText, 'nextTheme = "dark"'),
      source: { line: 2, column: 7 },
      hitBreakpoints: [id],
      next: DRAWING('/orders'),
    })
  }

  // Act
  run.showPage()
  run.answerPage()
  run.endLoad()
  await prepared

  // Assert
  assert.match(
    run.run.view().failures[0]!,
    /was reached in the moment the run gave it up after its wait/,
  )
})

// Value: protects=a flow whose first answer is that a line of the load never ran: the run goes on to the press, and the editor keeps nothing of the stop; fails_when=the run stands still after the miss, or the breakpoint or the hold of the server stays; no_claim=what the press does
test('after a stop of the load that was not reached the first operation is sent, and nothing of the stop is left', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'], {
    operations: {
      operations: [OPEN],
      stopOperations: [0],
      stopParticipants: ['server'],
    },
  })
  await run.untilPageAsked()
  const heldBefore = run.server!.runtimeBreakpoints()
  run.showPage()

  // Act
  run.endLoad()
  await run.prepared
  const ownLeft = run.breakpoints.filter(({ id }) =>
    id.startsWith('owned-breakpoint'),
  )
  await run.operate()

  // Assert
  assert.equal(run.misses().length, 1)
  assert.equal(heldBefore.length, 1)
  assert.deepEqual(run.server!.runtimeBreakpoints(), [])
  assert.deepEqual(ownLeft, [])
  assert.equal(run.run.view().operations?.[0]?.ack, 'yes')
})

// Value: protects=a learner who waits while the page already stands there: the chat reads which stop the run still waits for; fails_when=it reads that the browser loads the page, or nothing after a pause on the server
test('once the page has loaded the chat reads which stop the run waits for', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'component'])
  await run.untilPageAsked()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(chunk, LIST_FILE, 'nextTheme = "dark"', {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  const waitsAtPause = run.run.view().preparationWait?.text
  await run.read('server')
  run.showPage()

  // Act
  run.endLoad()
  const wait = await waitUntil(() => {
    const text = run.run.view().preparationWait?.text
    return text?.startsWith('The page has loaded') ? text : undefined
  }, 'the run says what it waits for')

  // Assert
  assert.equal(
    wait,
    'The page has loaded. The run waits up to 20 s for declared stop components/order-form.tsx:1.',
  )
  assert.equal(waitsAtPause?.startsWith('The page has loaded') ?? false, false)
})

// Protects from: the call of an effect given up the moment it is made, because the page took nearly 20 s to load and the wait for the server was counted from its answer.
test('what a page that loaded late asks of the server still pauses at the stop', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  await run.untilPageAsked()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  run.showPage()
  run.answerPage()
  run.pass(19)
  run.pageRequest.start(
    '31',
    'http://localhost:4321/orders',
    'Fetch',
    'main',
    'POST',
  )
  run.endLoad()
  await waitUntil(
    () =>
      run.run.view().preparationWait?.text.startsWith('The page has loaded'),
    'the run saw the page loaded',
  )

  // Act: 21 s after the server's answer, 2 s after the load.
  run.pass(2)
  await run.pauseInServer(chunk, LIST_FILE, 'nextTheme = "dark"', {
    source: { line: 2, column: 7 },
    next: ACTION('/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.execution, 'server-action')
  assert.equal(run.run.view().stopsNotReached, undefined)
})

// Value: protects=a page that asks the server all the time, such as one that polls or keeps a stream open: the run still goes on without the stop; fails_when=it waits for a quiet moment that never comes, or tells the learner that the page did not load
test('a server stop is given up 20 s after the load on a page that never stops asking the server', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  await run.untilPageAsked()
  run.showPage()
  run.answerPage()
  run.pageRequest.start('31', 'http://localhost:4321/api/stream', 'Fetch')
  run.endLoad()
  await waitUntil(
    () =>
      run.run.view().preparationWait?.text.startsWith('The page has loaded'),
    'the run saw the page loaded',
  )
  const missedAtLoad = run.misses()

  // Act
  run.pass(20)
  await run.prepared

  // Assert
  assert.deepEqual(missedAtLoad, [])
  assert.equal(run.misses().length, 1)
  assert.match(
    run.misses()[0]!,
    /^The page finished without reaching declared stop app\/orders\/page\.tsx:2\./,
  )
})

// Protects from: a second server stop given up as the first one is continued, because the page had loaded long before the learner was done reading.
test('after a pause that was read for long the run waits anew for the next server stop of the load', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page', 'first-run'])
  await run.untilPageAsked()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
    await run.moduleOf(TABLES_FILE, 'app-rsc'),
  ])
  run.showPage()
  run.answerPage()
  run.endLoad()
  await waitUntil(
    () =>
      run.run.view().preparationWait?.text.startsWith('The page has loaded'),
    'the run saw the page loaded',
  )
  await run.pauseInServer(chunk, LIST_FILE, 'nextTheme = "dark"', {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  await run.pauseOf('server')
  await sleep(2_300)
  const readsBefore = run.readyStateReads()

  // Act
  await run.read('server')
  await waitUntil(
    () => run.readyStateReads() > readsBefore + 1,
    'the run looked at the page again',
  )

  // Assert
  assert.deepEqual(run.misses(), [])
  assert.match(
    run.run.view().preparationWait!.text,
    /The run waits up to 20 s for declared stop lib\/tables\.ts:1\.$/,
  )
})
