import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import type { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  configuredRuntimeHarness,
  type ConfiguredRuntimeHarness,
} from './utils/configuredRuntimeHarness'
import { placeOf } from './utils/madeTurbopackChunk'
import {
  FORM_FILE,
  LIST_FILE,
  OPEN,
  pageStopsRun,
} from './utils/pageStopsRunHarness'
import {
  ACTION,
  DRAWING,
  HANDLER,
  turbopackPageRun,
} from './utils/turbopackPageRun'

/** The options of a run whose only stop lies in the server's list page, reached by a sign-in. */
const LIST = {
  participant: 'server',
  serverRuntime: {},
  entryPath: '/sign-in',
  sourcePath: LIST_FILE,
} satisfies Parameters<typeof turbopackPageRun>[2]
/** One press, and the stop in the server's list page that it leads to. */
const ONE_PRESS_TO_THE_LIST: Parameters<typeof turbopackPageRun>[1] = {
  operations: [OPEN],
  stopOperations: [1],
  stopParticipants: ['server'],
  stopPages: ['/orders'],
}

// Value: protects=the goal: a learner asks about a page of an application that starts with Turbopack, and its server code pauses in the first request of that page; fails_when=the hit is taken for nobody's, for a Server Action, or the server is held no more than webpack needs; no_claim=what a real debugger sends
test('the server code of the page that a press leads to pauses on Turbopack, known by its route', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, ONE_PRESS_TO_THE_LIST, LIST)
  await run.operate()
  run.follow('22', '/orders')
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf('app/sign-in/page.tsx', 'app-rsc'),
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  run.standAtStart(chunk)
  await run.placeInServer(LIST_FILE)
  await run.untilJournaled('page-stop.chunk-held')
  await run.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
    next: DRAWING('/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(pause.page)), {
    path: '/orders',
    route: '/orders',
    basis: 'route',
  })
  assert.equal(pause.execution, 'server-render')
  assert.equal(pause.attribution, 'after-operation')
  assert.equal(pause.values['value:nextTheme'], 'dark')
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=the values after a press belong to what the press did, on both bundlers: a slow part of Codebook's own first request can still be drawn then, for the same route; fails_when=only the stops of the first load ask whose request it is, so that part takes the one pause of the stop
test('a late part of Codebook’s own request goes on after a press too, and the page’s own render pauses', async (context) => {
  // Arrange
  const onTurbopack = await turbopackPageRun(
    context,
    ONE_PRESS_TO_THE_LIST,
    LIST,
  )
  await onTurbopack.operate()
  onTurbopack.follow('22', '/orders')
  const chunk = await onTurbopack.loadInServer('_orders._.js', [
    await onTurbopack.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  const onWebpack = await pageStopsRun(context, ONE_PRESS_TO_THE_LIST, {
    ...LIST,
    serverSeal: 'rsc',
    serverRuntime: { route: '/orders' },
  })
  await onWebpack.operate()
  onWebpack.follow('22', '/orders')

  // Act
  // Who sent the page's own request the project left out: after a press that says nothing against it.
  for (const sender of ['codebook', 'unnamed'] as const) {
    await onTurbopack.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
      next: DRAWING('/orders'),
      sender,
    })
    const pauseOnWebpack = await onWebpack.readyInServer(
      LIST_FILE,
      'rsc',
      '/orders',
      { sender },
    )
    pauseOnWebpack()
    if (sender === 'codebook')
      for (const run of [onTurbopack, onWebpack])
        await waitUntil(
          () => run.journaled('breakpoint.page-stop-resumed').length === 1,
          'the late part went on',
        )
  }
  const pauses = [
    await onTurbopack.pauseOf('server'),
    await onWebpack.pauseOf('server'),
  ]

  // Assert
  for (const run of [onTurbopack, onWebpack]) {
    assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
      { reason: 'preparation', declaredIndex: 0 },
    ])
    assert.equal(run.run.view().snapshots.length, 1)
  }
  assert.deepEqual(
    pauses.map(({ attribution }) => attribution),
    ['after-operation', 'after-operation'],
  )
})

// Value: protects=a Server Action of the entry page, declared without a page as most are, is shown and saved as one; fails_when=the stop waits for no page and is sealed from webpack's files, or Turbopack's one layer for both reads as a render
test('a Server Action of the entry page pauses on Turbopack without a declared page', async (context) => {
  // Arrange
  const run = await turbopackPageRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1],
      stopParticipants: ['server'],
    },
    {
      participant: 'server',
      serverRuntime: {},
      entryPath: '/orders/new',
      sourcePath: 'app/orders/new/actions.ts',
    },
  )
  const chunk = await run.loadInServer('_new._.js', [
    await run.moduleOf('app/orders/new/actions.ts', 'app-rsc'),
  ])
  await run.operate()

  // Act
  run.sendAction('18', '/orders/new')
  await run.pauseInServer(
    chunk,
    'app/orders/new/actions.ts',
    'const nextTheme',
    { next: ACTION('/orders/new') },
  )
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.execution, 'server-action')
  assert.equal(pause.attribution, undefined)
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=an ordinary click in the entry page: its component pauses on Turbopack, in the learner's own file; fails_when=the page's scripts are asked for a module address, or the hit is taken for another page's
test('a stop in a component of the entry page pauses on Turbopack without a declared page', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, {
    operations: [OPEN],
    stopOperations: [1],
  })
  const chunk = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])
  await run.operate()

  // Act
  run.pauseInPage(chunk, 'const nextTheme')
  const pause = await run.pauseOf('browser')

  // Assert
  assert.equal(pause.execution, 'browser')
  assert.equal(pause.source.scriptUrl, chunk.scriptUrl)
  assert.equal(pause.values['value:nextTheme'], 'dark')
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=React's many copies of a page's server code go on by their address alone, and a list whose items Next draws on the server waits for one look at their script, not for one each; fails_when=each of these pauses is parsed or judged, and the learner waits for them; seam=addresses measured with Next 16.5.3
test('React’s copies go on by their address, and the server’s drawings of one component after one look at the script', async (context) => {
  // Arrange
  const run = await turbopackPageRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1, 1],
      stopParticipants: ['server', 'browser'],
      stopPages: ['/orders', '/orders'],
    },
    {
      ...LIST,
      additionalStopFile: FORM_FILE,
      additionalStopFileText: 'const nextTheme = "dark";\n',
    },
    [
      {
        line: 1,
        column: 7,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
  )
  await run.operate()
  const list = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  const drawing = await run.loadInServer('_drawn._.js', [
    await run.moduleOf(FORM_FILE, 'app-ssr'),
  ])
  run.server!.announceScript(
    'react-14',
    `about://React/Server/${list.scriptUrl}?14`,
  )

  // Act
  await run.pauseInServer(list, LIST_FILE, 'const nextTheme', {
    scriptId: 'react-14',
  })
  await run.untilJournaled('breakpoint.react-copy')
  const readsForCopies = [...run.server!.scriptReads]
  for (const drawn of [1, 2]) {
    await run.pauseInServer(drawing, FORM_FILE, 'const nextTheme', {
      next: DRAWING('/orders'),
    })
    await run.untilJournaled('breakpoint.page-stop-resumed', drawn)
  }

  // Assert
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'server-copy', declaredIndex: 1 },
    { reason: 'server-copy', declaredIndex: 1 },
  ])
  assert.deepEqual(readsForCopies, [])
  assert.deepEqual(run.server!.scriptReads, [drawing.scriptId])
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=one script that holds a helper for the page's data and again for its HTML: the learner sees the run for the data; fails_when=the script alone names the file, and the copy that draws the HTML is shown as the server's code
test('of two copies of a helper in one script only the one of the server code counts', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, ONE_PRESS_TO_THE_LIST, LIST)
  await run.operate()
  run.follow('22', '/orders')
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-ssr'),
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
    next: DRAWING('/orders'),
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  await run.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
    behind: '[app-rsc]',
    next: DRAWING('/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'server-copy', declaredIndex: 0 },
  ])
  assert.equal(pause.execution, 'server-render')
  const [published] = run.journaled('page-stop.published')
  assert.equal(
    published?.module,
    `[project]/${LIST_FILE} [app-rsc] (ecmascript)`,
  )
  assert.equal(published?.chunk, '_orders._.js')
  assert.equal(published?.bundler, 'turbopack')
  // Whoever reads the journal is not told of a route handler.
  const [sealed] = run.journaled('source.sealed')
  assert.deepEqual([sealed?.page, sealed?.routeHandler], [true, undefined])
  // The script was read once for both hits, and once more by the last check before the pause is shown.
  assert.deepEqual(run.server!.scriptReads, [chunk.scriptId, chunk.scriptId])
})

// Value: protects=a helper that a route handler, another page and the declared page call: the pause is the declared page's; fails_when=the first caller takes the stop, or a route handler reads as a Server Action
test('a helper counts for the page that calls it, and not for a route handler or another page', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, ONE_PRESS_TO_THE_LIST, LIST)
  await run.operate()
  run.follow('22', '/orders')
  const handler = await run.loadInServer('_route._.js', [
    await run.moduleOf(LIST_FILE, 'app-route'),
  ])
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(handler, LIST_FILE, 'const nextTheme', {
    next: HANDLER('/api/orders'),
  })
  await run.untilJournaled('breakpoint.page-stop-resumed', 1)
  await run.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
    next: DRAWING('/sign-in'),
  })
  await run.untilJournaled('breakpoint.page-stop-resumed', 2)
  await run.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
    next: { ...DRAWING('/orders'), isAfterAwait: true },
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'unproven', declaredIndex: 0 },
    { reason: 'other-page', declaredIndex: 0 },
  ])
  assert.deepEqual(run.journaled('page-stop.unproven'), [
    { declaredIndex: 0, reason: 'route-handler', detail: '/api/orders' },
  ])
  assert.equal(pause.page?.route, '/orders')
  assert.equal(run.run.view().snapshots.length, 1)
})

// Value: protects=the order in which the program ran: the server's pause came first and is shown first, however long its script takes to read and whatever was declared first; fails_when=a hit takes its turn only once it is proven, so a quick one overtakes it
test('a hit whose script is still being read keeps its turn before a later one', async (context) => {
  // Arrange
  const run = await turbopackPageRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1, 1],
      stopParticipants: ['browser', 'server'],
      stopPages: ['/orders', '/orders'],
    },
    {
      serverRuntime: {},
      entryPath: '/sign-in',
      additionalStopFile: LIST_FILE,
      additionalStopFileText: 'const nextTheme = "dark";\n',
    },
    [
      {
        line: 1,
        column: 1,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
  )
  await run.operate()
  run.follow('22', '/orders').answer()
  const inServer = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])
  const release = run.server!.holdScriptRead(inServer.scriptId)

  // Act
  await run.pauseInServer(inServer, LIST_FILE, 'const nextTheme', {
    next: DRAWING('/orders'),
  })
  await waitUntil(
    () => run.server!.scriptReads.length === 1,
    'the script is being read',
  )
  run.pauseInPage(inPage, 'const nextTheme')
  // Time enough for the page's hit, whose script is there, to be shown.
  await sleep(400)
  const shownWhileRead = run.run.view().snapshots.length
  release()
  const first = await run.pauseOf('server')
  await run.run.continue('server', first.pause)
  const second = await run.pauseOf('browser')

  // Assert
  assert.equal(shownWhileRead, 0)
  assert.deepEqual([first.declaredIndex, second.declaredIndex], [1, 0])
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=the learner is not told that no run of a line was seen as if it had been watched from the start: the server went on without the breakpoint; fails_when=the run forgets that its own hold ran out
test('a stop that the debugger placed only after the hold had run out is missed with that reason', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, ONE_PRESS_TO_THE_LIST, LIST)
  await run.operate()
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  run.standAtStart(chunk)
  await run.untilJournaled('page-stop.chunk-held')
  await run.placeInServer(LIST_FILE)
  run.advance(20_000)
  const [stop] = await waitUntil(
    () => run.run.view().stopsNotReached,
    'the stop was given up',
  )

  // Assert
  assert.equal(
    stop?.reason,
    'Declared stop app/orders/page.tsx:1 of the page /orders was not reached in the 20 s after operation 1. The server went on from a script with this file before the debugger had placed the stop there, so the line may have run unseen: start the run once more. The browser shows /sign-in.',
  )
})

// Value: protects=an edit while the page is open: the new code is not taken for the text the learner reads, and the miss says what to do; fails_when=the hit counts for the old line, or the learner reads that nothing ran it; seam=the address under which Next 16.5.3 sends one changed module
test('a stop that runs in code changed during the run is missed with that reason', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, {
    operations: [OPEN],
    stopOperations: [1],
  })
  const chunk = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])
  await run.operate()
  run.announceScript(
    'changed',
    `${chunk.scriptUrl}?id=%5Bproject%5D%2F${FORM_FILE}`,
  )

  // Act
  run.pauseInPage({ ...chunk, scriptId: 'changed' }, 'const nextTheme')
  await run.untilJournaled('breakpoint.page-stop-resumed')
  run.advance(20_000)
  const [stop] = await waitUntil(
    () => run.run.view().stopsNotReached,
    'the stop was given up',
  )

  // Assert
  assert.equal(
    stop?.reason,
    'Declared stop components/order-form.tsx:1 of the page /orders was not reached in the 20 s after operation 1. Codebook let its breakpoint go on 1 time (hot-update). The file changed during the run, and a new run shows the new code.',
  )
  assert.deepEqual(run.journaled('page-stop.unproven').length, 1)
})

// Value: protects=a stop on a busy machine is shown although Next's store did not answer in time, and says that its page is likely and not certain, as on webpack; fails_when=the hit goes on and the learner reads that no drawing of a page ran the line
test('a drawing whose route Next did not tell in time pauses on Turbopack as unconfirmed', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, ONE_PRESS_TO_THE_LIST, LIST)
  await run.operate()
  run.follow('22', '/orders')
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
    next: { callers: DRAWING('/orders').callers },
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.execution, 'server-render')
  assert.equal(pause.attribution, 'unconfirmed')
  assert.equal(pause.page?.basis, 'unconfirmed')
})

for (const { router, declares } of [
  { router: 'App Router', declares: "export const runtime = 'edge'" },
  {
    router: 'Pages Router',
    declares: "export const config = { runtime: 'experimental-edge' }",
  },
])
  // Value: protects=a chat learns before anything starts that the server code of a page on the Edge runtime cannot pause; fails_when=the application starts, the press is sent, and the learner reads that the server loaded no script with this file; seam=Next 16.5.3 writes such a page's scripts into a folder of their own; no_claim=a helper that an edge page alone calls
  test(`a server stop in a page that declares the edge runtime as the ${router} does is refused before anything starts on Turbopack`, async (context) => {
    // Arrange
    let harness: ConfiguredRuntimeHarness | undefined

    // Act
    const refused = pageStopsRun(
      context,
      ONE_PRESS_TO_THE_LIST,
      { ...LIST, bundler: 'turbopack' },
      [],
      [],
      (created) => {
        harness = created
        writeFileSync(
          join(created.directory, LIST_FILE),
          `${declares}\nexport default function Page() {}\n`,
        )
      },
    )

    // Assert
    await assert.rejects(refused, (error: StudyError) => {
      assert.equal(error.code, 'NEXT_STOP_NOT_SEALED')
      assert.equal(error.details?.reason, 'page-edge-runtime')
      return true
    })
    assert.equal(harness?.developmentServerLaunches(), 0)
  })

// Value: protects=a run whose stop lies on the server alone lives on while the page stands at the same breakpoint in the page's stand-in for the file, until the debugger says whose pause it is; fails_when=the pause has the short time of one that nobody owns, and the run ends; seam=on Turbopack no address of a page's script names the file
test('a pause of the page in its stand-in for a server file gets the time of the debugger’s own', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, ONE_PRESS_TO_THE_LIST, LIST)
  await run.operate()
  const chunk = await run.loadInPage('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-client'),
  ])
  const place = placeOf(chunk.scriptText, 'const nextTheme')

  // Act
  run.emitCdpPauseAt({
    scriptId: chunk.scriptId,
    lineNumber: place.line,
    columnNumber: place.column,
    functionName: 'Page',
    hitBreakpoints: ['form'],
  })
  run.advance(1_000)
  await sleep(20)
  const afterOneSecond = [...run.run.view().failures]
  run.advance(3_000)
  await waitUntil(() => run.run.view().failures.length > 0, 'the run ended')

  // Assert
  assert.deepEqual(afterOneSecond, [])
})

// Value: protects=a stop whose page's server code never came says so and leaves no script held for the rest of the run; fails_when=the learner reads a guess, or the server stands at the next script while the chat works and the run ends
test('a missed server stop says that its file was never loaded, and the server is held no more', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, ONE_PRESS_TO_THE_LIST, LIST)
  await run.operate()
  const isHeldBefore = run.server!.runtimeBreakpoints()

  // Act
  run.advance(20_000)
  const [stop] = await waitUntil(
    () => run.run.view().stopsNotReached,
    'the stop was given up',
  )

  // Assert
  assert.deepEqual(isHeldBefore, [
    '2:0:0:/\\.next/dev/server/(?:edge/)?chunks/.*\\.js$',
  ])
  assert.equal(
    stop?.reason,
    'Declared stop app/orders/page.tsx:1 of the page /orders was not reached in the 20 s after operation 1. The server loaded no script with this file after operation 1, and the debugger found no code of the line in those from before. The browser shows /sign-in.',
  )
  assert.deepEqual(run.server!.runtimeBreakpoints(), [])
})

// Value: protects=a token in the first address stands in no word that a chat reads or a study keeps; fails_when=the page of a missed stop is named as it was declared, although the journal masks it
test('a missed stop names its page without the token in the address', async (context) => {
  // Arrange
  const token = `ghp_${'a'.repeat(36)}`
  const run = await turbopackPageRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1],
      stopParticipants: ['server'],
    },
    { ...LIST, entryPath: `/orders/${token}` },
  )
  await run.operate()

  // Act
  run.advance(20_000)
  const [stop] = await waitUntil(
    () => run.run.view().stopsNotReached,
    'the stop was given up',
  )

  // Assert
  assert.match(
    stop?.reason ?? '',
    /^Declared stop app\/orders\/page\.tsx:1 of the page \/\[masked\] was not reached/,
  )
  assert.equal(stop?.reason.includes(token), false)
})

// Value: protects=what a chat reads and what stays on the disk of a stop is its own module, with the hashes of the whole script beside it; fails_when=a script with the code of other files is kept or shown whole, or the text no longer fits its map
test('the script of a stop is shown and kept without the other modules in it', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, ONE_PRESS_TO_THE_LIST, LIST)
  await run.operate()
  run.follow('22', '/orders')
  const chunk = await run.loadInServer('_orders._.js', [
    {
      name: '[project]/lib/other.ts [app-rsc] (ecmascript)',
      code: 'codeOfAnotherFile()',
    },
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
    next: DRAWING('/orders'),
  })
  const pause = await run.pauseOf('server')

  // Act
  const shown = run.run.source(pause.itemId, pause.id)

  // Assert
  assert.ok(shown && pause.source.generated)
  assert.doesNotMatch(shown.javascript, /codeOfAnotherFile/)
  assert.match(shown.javascript, /const nextTheme = "dark";/)
  assert.equal(shown.executedHashes?.javascript, pause.source.javascriptHash)
  assert.equal(
    shown.javascript.split('\n')[pause.source.generated.line],
    'const nextTheme = "dark";',
  )
})

// Value: protects=the settings with which every stop was met in the probes, and an address for every script of a paused stack; fails_when=the page races its first drawing again, a debugger asks the held server for a map, or the server is attached after Codebook's own first request loaded Next's runtime
test('a run on Turbopack attaches before its first request and reads the maps of the build alone', async (context) => {
  // Act
  const run = await turbopackPageRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1, 1],
      stopParticipants: ['server', 'browser'],
    },
    {
      ...LIST,
      additionalStopFile: FORM_FILE,
      additionalStopFileText: 'const nextTheme = "dark";\n',
    },
    [
      {
        line: 1,
        column: 7,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
  )

  // Assert
  const settings = (configurations: readonly object[]) =>
    configurations.map((configuration) => [
      Reflect.get(configuration, 'pauseForSourceMap'),
      Reflect.get(configuration, 'perScriptSourcemaps'),
      JSON.parse(JSON.stringify(Reflect.get(configuration, 'timeouts') ?? {})),
      [...Reflect.get(configuration, 'resolveSourceMapLocations')],
    ])
  assert.deepEqual(settings(run.launchConfigurations), [
    [true, undefined, { sourceMapCumulativePause: 600_000 }, ['**/_next/**']],
  ])
  assert.deepEqual(settings(run.serverLaunches), [
    [true, undefined, {}, [`${run.root}/.next/dev/**`, '!**/node_modules/**']],
  ])
  assert.deepEqual(
    run.run
      .view()
      .events.map(({ type }) => type)
      .filter((type) =>
        ['server.selected', 'readiness.entry-request'].includes(type),
      ),
    ['server.selected', 'readiness.entry-request'],
  )
})

// Value: protects=the page's debugger never waits for the server that stands at a stop: the run hands it the maps from the build folder then, and leaves them to the server before; fails_when=the listener of the run forwards the request, so the page stands and gives no picture; seam=the stand-in listener (ipv6LoopbackForwarder has the real one), and no server behind it
test('a run on Turbopack answers for the maps of the page while the server stands', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, ONE_PRESS_TO_THE_LIST, LIST)
  await run.operate()
  run.follow('22', '/orders').answer()
  await run.loadInPage('_list._.js', [
    await run.moduleOf(LIST_FILE, 'app-client'),
  ])
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  const ask = () =>
    run.answerOfListener()?.('/_next/static/chunks/_list._.js.map')

  // Act
  const whileItRuns = await ask()
  await run.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
    next: DRAWING('/orders'),
  })
  await run.pauseOf('server')
  const whileItStands = await ask()

  // Assert
  assert.equal(whileItRuns, undefined)
  assert.equal(JSON.parse(whileItStands ?? '{}').version, 3)
})

// Value: protects=the picture of a server stop and the speed of the page: without a stop in it, the page waits for no map; fails_when=it stands before its next script while the learner reads the server stop, and can draw nothing
test('a run on Turbopack whose stops lie in the server alone never holds the page', async (context) => {
  // Act
  const run = await turbopackPageRun(context, ONE_PRESS_TO_THE_LIST, LIST)

  // Assert
  const [page] = run.launchConfigurations
  assert.equal(Reflect.get(page!, 'pauseForSourceMap'), false)
  assert.equal(Reflect.get(page!, 'timeouts').sourceMapMinPause, 0)
})

for (const { says, isOfThisPage, status } of [
  {
    says: 'keeps the picture that the page drew last',
    isOfThisPage: true,
    status: 'captured',
  },
  {
    says: 'keeps no picture of the page before',
    isOfThisPage: false,
    status: 'failed',
  },
])
  // Value: protects=the learner sees the application at a server stop although its page waits for the map of a script that the held server cannot send, and never the page before in its place; fails_when=the stop has no picture, or the replay shows another page beside its values; seam=the stand-in page leaves the screenshot unanswered, as Chrome 159 does then
  test(`a server stop at which the page waits for a script ${says}`, async (context) => {
    // Arrange
    const drawn = Buffer.from('the list, as the page drew it last')
    let drawnAtMs = 0
    const run = await turbopackPageRun(
      context,
      {
        operations: [OPEN],
        stopOperations: [1, 1],
        stopParticipants: ['server', 'browser'],
        stopPages: ['/orders', '/orders'],
      },
      {
        ...LIST,
        additionalStopFile: FORM_FILE,
        additionalStopFileText: 'const nextTheme = "dark";\n',
        timedOutScreenshots: [2],
        lastPicture: () => ({
          data: drawn.toString('base64'),
          atMs: drawnAtMs,
        }),
      },
      [
        {
          line: 1,
          column: 7,
          inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
        },
      ],
    )
    await run.operate()
    run.follow('22', '/orders').answer()
    if (!isOfThisPage) drawnAtMs = Date.now()
    await sleep(5)
    run.commitMainFrame('/orders')
    if (isOfThisPage) drawnAtMs = Date.now()
    const chunk = await run.loadInServer('_orders._.js', [
      await run.moduleOf(LIST_FILE, 'app-rsc'),
    ])
    run.emitPageEvent('Debugger.paused', {
      reason: 'instrumentation',
      callFrames: [],
    })

    // Act
    await run.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
      next: DRAWING('/orders'),
    })
    await run.pauseOf('server')

    // Assert
    assert.equal(run.run.view().captures['paused-server']?.status, status)
    const hashes = run
      .journaled('capture.response-received')
      .filter(({ phase }) => phase === 'paused-server')
      .map(({ hash }) => hash)
    assert.deepEqual(
      hashes,
      isOfThisPage ? [createHash('sha256').update(drawn).digest('hex')] : [],
    )
  })

// Value: protects=a page that runs one script twice, as React's preload and Turbopack's own loader do together; fails_when=the second announcement of the script is taken for a module that changed after it was sealed, and the run ends while the learner reads the stop; seam=seen in Chrome with Next 16.5.3 and 15.5.9
test('a script that the page loads a second time leaves the shown stop as it is', async (context) => {
  // Arrange
  const run = await turbopackPageRun(context, {
    operations: [OPEN],
    stopOperations: [1],
  })
  const chunk = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'app-client'),
  ])
  await run.operate()
  run.pauseInPage(chunk, 'const nextTheme')
  const pause = await run.pauseOf('browser')

  // Act
  run.announceScript('browser:again', chunk.scriptUrl)
  await run.run.continue('browser', pause.pause)

  // Assert
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=no stop is looked for in a build that another bundler made: a next.config can turn Next away from Turbopack while it starts; fails_when=the browser opens and every stop is missed without a reason
test('a run on Turbopack whose Next was built by webpack ends before the browser opens', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    bundler: 'turbopack',
    operations: { operations: [OPEN], stopOperations: [1] },
    onApplicationStart: () => {
      const server = join(harness.directory, '.next/dev/server')
      const runtime = join(server, 'webpack-runtime.js')
      mkdirSync(server, { recursive: true })
      writeFileSync(runtime, '')
      // Linux stamps a file by a clock that ticks every few milliseconds, so one written at once can read as older than the start; Next writes it much later.
      const writtenAt = new Date(Date.now() + 1_000)
      utimesSync(runtime, writtenAt, writtenAt)
    },
  })

  // Act
  const failure = await harness.run.prepare().then(
    () => undefined,
    (error: unknown) => error,
  )

  // Assert
  assert.equal(Reflect.get(Object(failure), 'code'), 'NEXT_UNSUPPORTED_SETTING')
  assert.equal(
    Reflect.get(Object(Reflect.get(Object(failure), 'details')), 'reason'),
    'other-bundler',
  )
  assert.deepEqual(harness.launchConfigurations, [])
})

// Value: protects=an address that a rewrite leads to a page of the Pages Router, which the files do not tell: its data function is the first page's; fails_when=the run is refused, or the code reads as another page's because the files name no router for the address; no_claim=the rewrite itself
test('the data function of a page of the Pages Router that answered the entry path by a rewrite pauses after the press', async (context) => {
  // Arrange
  const run = await turbopackPageRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1],
      stopParticipants: ['server'],
    },
    {
      participant: 'server',
      serverRuntime: {},
      sourcePath: 'pages/legacy.tsx',
      entryPath: '/reception',
      nextPages: {
        withAppFolder: true,
        manifests: {
          kind: 'pages',
          route: '/legacy',
          compiledPath: 'pages/legacy.js',
        },
        pageStates: [
          {
            pathname: '/reception',
            routerSeen: true,
            isReady: true,
            route: '/legacy',
          },
        ],
      },
    },
  )
  await run.operate()
  run.askForData('22', '/reception')
  const chunk = await run.loadInServer('_legacy._.js', [
    await run.moduleOf('pages/legacy.tsx', 'ssr'),
  ])

  // Act
  await run.pauseInServer(chunk, 'pages/legacy.tsx', 'const nextTheme', {
    pages: {
      fixture: 'get-server-side-props-before-await',
      pathname: '/legacy',
    },
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.execution, 'server-render')
  assert.deepEqual(JSON.parse(JSON.stringify(pause.page)), {
    path: '/reception',
    route: '/legacy',
    basis: 'route',
  })
})

// Value: protects=an entry path that a rewrite or a proxy answers from another page: its server code is the entry page's for a stop that names no page; fails_when=the list of page files decides, and the hit reads as another page's
test('a stop without a declared page belongs to the page that answered the entry path', async (context) => {
  // Arrange
  const run = await turbopackPageRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1],
      stopParticipants: ['server'],
    },
    {
      ...LIST,
      entryPath: '/welcome',
      serverRuntime: {
        appPaths: { '/[lang]/orders/page': 'app/[lang]/orders/page.js' },
      },
    },
  )
  await run.operate()
  run.follow('22', '/welcome')
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
    next: DRAWING('/[lang]/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.execution, 'server-render')
  assert.equal(pause.page?.route, '/[lang]/orders')
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=an application that its author starts with webpack is followed as before this road, whatever a Turbopack run needs; fails_when=its stops wait too, its debuggers get other settings, or its server is attached before Codebook's own first request
test('the same configuration runs on webpack as it did', async (context) => {
  // Act
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    [
      {
        line: 1,
        column: 7,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
    {
      ...LIST,
      operations: {
        operations: [OPEN],
        stopOperations: [1, 1],
        stopParticipants: ['server', 'browser'],
      },
    },
  )
  await harness.run.prepare()

  // Assert
  const [page] = harness.launchConfigurations
  assert.equal(page?.pauseForSourceMap, undefined)
  assert.deepEqual(
    [...Reflect.get(Object(page), 'resolveSourceMapLocations')],
    ['**', '!**/__nextjs_source-map**'],
  )
  assert.equal(
    Reflect.get(Object(harness.serverLaunches[0]), 'resolveSourceMapLocations'),
    undefined,
  )
  const types = new Set(harness.run.view().events.map(({ type }) => type))
  assert.deepEqual(
    [...types].filter((type) =>
      ['source.sealed', 'server.selected'].includes(type),
    ),
    ['source.sealed', 'server.selected'],
  )
})
