import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { captureStudy } from '../utils/captureStudy'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'

import { serviceHosting } from './utils/entryRenderService'
import { LIST_FILE } from './utils/pageStopsRunHarness'
import {
  LOADED_BY,
  PROXY_FILE,
  turbopackEntryRun,
} from './utils/turbopackEntryRun'
import { DRAWING, turbopackPageRun } from './utils/turbopackPageRun'

/** The words at which a stop's line begins in the script. */
const PAUSED_AT = 'nextTheme = "dark"'
/** The visit of the guarded page, as a learner types its address. */
const VISIT: RepositoryOperation = {
  kind: 'open',
  title: 'Open the orders',
  path: '/orders',
}
/** What Next tells of the page's own request. */
const ASKED = {
  address: 'http://localhost/orders',
  destination: 'document',
  cookies: '',
}

/** Decodes a study and answers `accepted` or the refusal's sentence. */
function refusalOf(study: ConfiguredStudy): string {
  try {
    decodeConfiguredStudy(study, study.workspaceKey)
    return 'accepted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** The plain fields of a pause that say what ran and for which page. */
const saidOf = ({
  execution,
  attribution,
  page,
  scope,
}: {
  execution?: string
  attribution?: string
  page?: object
  scope?: string
}): unknown =>
  JSON.parse(JSON.stringify({ execution, attribution, page, scope }))

for (const { says, file, layer, folder, address } of [
  {
    says: 'proxy.ts, on the Node.js runtime',
    file: 'proxy.ts',
    layer: 'middleware',
    folder: undefined,
    address: undefined,
  },
  {
    says: 'middleware.ts, on the Edge runtime, whose map names no folder',
    file: 'middleware.ts',
    layer: 'middleware-edge',
    folder: 'server/edge/chunks',
    address: 'turbopack:///[project]/middleware.ts',
  },
])
  // Value: protects=the question who is let in, in an application that starts Turbopack: the visit pauses in the project's own file; fails_when=the run goes back to webpack for it, or the script of that runtime is not known as the project's; no_claim=js-debug's own placing (measured with 1.140 and 1.151 on five versions of Next)
  test(`a visit pauses in ${says}`, async (context) => {
    // Arrange
    const opened: string[] = []
    const run = await turbopackPageRun(
      context,
      {
        operations: [VISIT],
        stopOperations: [1],
        stopParticipants: ['server'],
        stopPages: ['/orders'],
      },
      {
        entryPath: '/sign-in',
        sourcePath: file,
        participant: 'server',
        serverRuntime: {},
        // The browser waits for the answer, which the pause holds back.
        openedAddress: (url) => {
          opened.push(url)
          return new Promise(() => undefined)
        },
      },
    )
    const made = await run.moduleOf(file, layer)
    const guard = await run.loadInServer(
      '_guard._.js',
      [
        {
          ...made,
          source: { ...made.source!, address: address ?? made.source!.address },
        },
      ],
      folder,
    )

    // Act
    await run.press()
    await waitUntil(() => opened.length > 0, 'the address was opened')
    run.openDocument('7', '/orders')
    await run.pauseInServer(guard, file, PAUSED_AT, {
      source: { line: 1, column: 7 },
      guarded: ASKED,
    })
    await run.pauseOf('server')

    // Assert
    const [snapshot] = run.run.view().snapshots
    assert.equal(run.run.view().nextBundler?.bundler, 'turbopack')
    assert.deepEqual(saidOf(snapshot!), {
      execution: 'proxy',
      attribution: 'after-operation',
      page: { path: '/orders', route: '/orders', basis: 'navigation' },
    })
  })

// Value: protects=the first page of a run passes the proxy too: Codebook's own request goes on, the page's one is shown, and the replay opens again; fails_when=the stop is refused, pauses for a request nobody made, or its study cannot be saved
test('the visit of the first page pauses in the proxy, Codebook’s own request does not', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['proxy'], {
    holdReadiness: true,
  })
  await run.untilOwnRequest()
  const proxy = await run.loadInServer('_proxy._.js', [
    await run.moduleOf(PROXY_FILE, 'middleware'),
  ])
  run.releaseReadiness()
  await run.untilPageAsked()

  // Act
  await run.pauseInServer(proxy, PROXY_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    guarded: { ...ASKED, isOwnRequest: true },
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  await run.pauseInServer(proxy, PROXY_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    guarded: ASKED,
  })
  await run.read('server')
  run.showPage()
  run.endLoad()
  await run.prepared

  // Assert
  const { snapshots, stopsNotReached } = run.run.view()
  assert.equal(stopsNotReached, undefined)
  assert.deepEqual(Array.from(snapshots, saidOf), [
    {
      execution: 'proxy',
      attribution: 'entry-load',
      page: { path: '/orders', route: '/orders', basis: 'navigation' },
    },
  ])
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'preparation', declaredIndex: 0 },
  ])
})

// Value: protects=one file that the proxy and the pages use: the stop is shown where it was declared; fails_when=the copy of the other one counts
test('a file that the page and the proxy share pauses at the first page in the copy that the stop names', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['proxy'])
  await run.untilPageAsked()
  const shared = await run.loadInServer('_shared._.js', [
    await run.moduleOf(PROXY_FILE, 'app-rsc'),
  ])
  const proxy = await run.loadInServer('_proxy._.js', [
    await run.moduleOf(PROXY_FILE, 'middleware'),
  ])
  const source = { line: 2, column: 7 }

  // Act
  await run.pauseInServer(shared, PROXY_FILE, PAUSED_AT, {
    source,
    guarded: ASKED,
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  await run.pauseInServer(proxy, PROXY_FILE, PAUSED_AT, {
    source,
    guarded: ASKED,
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.execution, 'proxy')
  assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
    { reason: 'outside-guard', declaredIndex: 0 },
  ])
})

// Value: protects=what the proxy sets up once, as its file is loaded: that is mostly in the request Codebook makes itself and never comes again; fails_when=the line goes on as any other line of that request
test('a line of the proxy that runs as its file is loaded pauses in the request Codebook makes itself', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['proxy'], {
    holdReadiness: true,
    fixture: {
      source: 'var nextTheme = "dark"\nexport function proxy() {}\n',
      declaredLine: 1,
      declaredColumn: 5,
      citationEndLine: 1,
    },
  })
  await run.untilOwnRequest()
  const proxy = await run.loadInServer('_proxy._.js', [
    await run.moduleOf(PROXY_FILE, 'middleware'),
  ])

  // Act
  await run.pauseInServer(proxy, PROXY_FILE, PAUSED_AT, {
    source: { line: 1, column: 5 },
    next: LOADED_BY(),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(saidOf(pause), {
    execution: 'proxy',
    attribution: 'preparation',
    page: { path: '/orders', route: '/orders', basis: 'navigation' },
    scope: 'module',
  })
})

// Value: protects=a page behind a sign-in, which the browser loads once ahead with the learner's session: that load passes the proxy as the visit will, and is not yet the learner's; fails_when=it is shown as the visit
test('the load that prepares a page behind a sign-in is no visit for a stop in the proxy', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['proxy'], {
    holdNavigation: true,
    savedSession: { admission: 'saved' },
    entryAnswer: { status: 307, location: '/login' },
    navigationLandings: ['/orders', '/orders'],
    documentReadyState: 'complete',
    loadingFromNavigation: 2,
    fixture: {
      source: 'var nextTheme = "dark"\nexport function proxy() {}\n',
      declaredLine: 1,
      declaredColumn: 5,
      citationEndLine: 1,
    },
    operations: {
      operations: [],
      stopOperations: [0],
      stopParticipants: ['server'],
      stopRunsIn: ['proxy'],
      signInPaths: ['/login'],
    },
  })
  await waitUntil(
    () => run.navigations.length > 0,
    'the page is loaded once ahead',
  )
  const proxy = await run.loadInServer('_proxy._.js', [
    await run.moduleOf(PROXY_FILE, 'middleware'),
  ])

  // Act
  await run.pauseInServer(proxy, PROXY_FILE, PAUSED_AT, {
    source: { line: 1, column: 5 },
    guarded: { ...ASKED, cookies: 'sid=1' },
  })
  const goneOn = await run.untilJournaled('breakpoint.page-stop-resumed')

  // Assert
  assert.deepEqual(goneOn, [{ reason: 'preparation', declaredIndex: 0 }])
  assert.equal(run.run.view().snapshots.length, 0)
})

// Value: protects=a proxy in front of a page of the Pages Router: a stop there that was missed is told with what guards a page; fails_when=it is told with the data functions of the page, in which it does not stand
test('a stop in the proxy that the first page of the Pages Router did not pass is told as one of the proxy', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['proxy'], {
    entryPath: '/',
    nextPages: {},
    serverRuntime: { appPaths: {} },
  })
  await run.untilPageAsked()

  // Act
  run.showPage()
  run.endLoad()
  await run.prepared
  const [reason] = run.misses()

  // Assert
  assert.match(reason!, /only for the addresses that its matcher names/)
  assert.doesNotMatch(reason!, /getServerSideProps/)
})

// Value: protects=the replay of a run whose first page passed the proxy: the saved study opens again with both pauses; fails_when=its validator refuses a pause of the proxy that follows no operation, or a label is lost
test('the study of a run whose first page passed the proxy opens again with its pauses', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['proxy'], {
    holdReadiness: true,
    fixture: {
      source:
        'var nextTheme = "light"\nexport function proxy() {\n  var nextTheme = "dark"\n}\n',
      declaredLine: 1,
      declaredColumn: 5,
      citationEndLine: 3,
    },
    operations: {
      operations: [],
      stopOperations: [0, 0],
      stopParticipants: ['server', 'server'],
      stopRunsIn: ['proxy', 'proxy'],
    },
    additionalStops: [
      {
        line: 3,
        column: 7,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
  })
  const hosted = await serviceHosting(context, run)
  hosted.holdMaintenance()
  await run.untilOwnRequest()
  const proxy = await run.loadInServer('_proxy._.js', [
    await run.moduleOf(PROXY_FILE, 'middleware'),
  ])
  await run.pauseInServer(proxy, PROXY_FILE, 'nextTheme = "light"', {
    source: { line: 1, column: 5 },
    next: LOADED_BY(),
  })
  await run.read('server')
  run.releaseReadiness()
  await run.untilPageAsked()
  await run.pauseInServer(proxy, PROXY_FILE, PAUSED_AT, {
    source: { line: 3, column: 7 },
    guarded: ASKED,
  })
  await run.read('server')
  run.showPage()
  run.endLoad()
  await waitUntil(
    () => run.run.view().status === 'completed',
    'the completed run',
  )

  // Act
  // The run still notes its end: a study is given once nothing changed while it was read.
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
  const [fileLoaded, visit] = reopened.observations
  const answers = [
    { operationIndex: 1 },
    { attribution: 'after-operation' as const, operationIndex: 1 },
    { attribution: 'after-operation' as const },
  ].map((changed) =>
    refusalOf({
      ...reopened,
      observations: [fileLoaded!, { ...visit!, ...changed }],
    }),
  )

  // Assert
  assert.equal(reopened.version, 35)
  assert.deepEqual(
    reopened.observations.map((observation) => [
      observation.execution,
      observation.attribution,
      observation.scope,
      observation.page?.path,
    ]),
    [
      ['proxy', 'preparation', 'module', '/orders'],
      ['proxy', 'entry-load', undefined, '/orders'],
    ],
  )
  // A pause of the first page belongs to its load and to no operation: a study that says otherwise was changed.
  assert.deepEqual(answers, [
    'A proxy observation of the first page is attributed to its load, or unconfirmed, and has no operationIndex.',
    'A proxy observation of the first page is attributed to its load, or unconfirmed, and has no operationIndex.',
    'A proxy observation of the first page is attributed to its load, or unconfirmed, and has no operationIndex.',
  ])
})

// Value: protects=a branch that only a visitor without a session takes: the proxy ran it for Codebook's own request, and the chat reads that and not that Next cached it; fails_when=the words of a page's render are told
test('a line of the proxy that ran for Codebook’s own request alone is missed with those words', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['proxy'])
  await run.untilPageAsked()
  const proxy = await run.loadInServer('_proxy._.js', [
    await run.moduleOf(PROXY_FILE, 'middleware'),
  ])

  // Act
  await run.pauseInServer(proxy, PROXY_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    guarded: { ...ASKED, isOwnRequest: true },
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  run.showPage()
  run.endLoad()
  await run.prepared

  // Assert
  assert.deepEqual(run.misses(), [
    "The page finished without reaching declared stop proxy.ts:2. Its line ran in a request that Codebook made itself to prepare the page, which carries none of the browser's cookies, and not again for the page.",
  ])
})

// Value: protects=a helper that the page and the proxy share, with a stop that belongs to the page: the run of the proxy goes on, and the page's own is shown; fails_when=the first run is taken, and the learner reads the proxy's values as those of the page
test('a stop of a page lets a run of its file in the proxy go on', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'])
  await run.untilPageAsked()
  const made = await run.moduleOf(LIST_FILE, 'middleware')
  const proxy = await run.loadInServer('_proxy._.js', [made])
  const page = await run.loadInServer('_orders._.js', [
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])

  // Act
  await run.pauseInServer(proxy, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    guarded: ASKED,
  })
  const goneOn = await run.untilJournaled('breakpoint.page-stop-resumed')
  await run.pauseInServer(page, LIST_FILE, PAUSED_AT, {
    source: { line: 2, column: 7 },
    next: DRAWING('/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(goneOn, [{ reason: 'in-guard', declaredIndex: 0 }])
  assert.equal(pause.execution, 'server-render')
})

// Value: protects=the replay of a visit that an operation made, when the server loads the proxy's file only then: the pause is that of the visit, which its study keeps; fails_when=it is told as the file's loading, and the study is refused as one without an operation
test('a line that runs as the file of the proxy is loaded after an operation is no module evaluation', async (context) => {
  // Arrange
  const opened: string[] = []
  const run = await turbopackPageRun(
    context,
    {
      operations: [VISIT],
      stopOperations: [1],
      stopParticipants: ['server'],
      stopPages: ['/orders'],
    },
    {
      entryPath: '/sign-in',
      sourcePath: PROXY_FILE,
      participant: 'server',
      serverRuntime: {},
      openedAddress: (url) => {
        opened.push(url)
        return new Promise(() => undefined)
      },
    },
  )
  const proxy = await run.loadInServer('_proxy._.js', [
    await run.moduleOf(PROXY_FILE, 'middleware'),
  ])

  // Act
  await run.press()
  await waitUntil(() => opened.length > 0, 'the address was opened')
  run.openDocument('7', '/orders')
  await run.pauseInServer(proxy, PROXY_FILE, PAUSED_AT, {
    source: { line: 1, column: 7 },
    next: LOADED_BY(),
    guarded: ASKED,
  })
  await run.pauseOf('server')

  // Assert
  assert.deepEqual(saidOf(run.run.view().snapshots[0]!), {
    execution: 'proxy',
    attribution: 'after-operation',
    page: { path: '/orders', route: '/orders', basis: 'navigation' },
  })
})

for (const { says, stop, file } of [
  { says: 'in the proxy', stop: 'proxy', file: PROXY_FILE },
  {
    says: 'of a page, which the proxy may run too',
    stop: 'page',
    file: LIST_FILE,
  },
] as const)
  // Value: protects=a stop in middleware.ts of Next 15.5 to 16.4: its map begins at Turbopack's root and says nothing of where that is, so the debugger has to be told; fails_when=the debugger never places the stop, or the server stands a second for a stop of a page in a file that the proxy imports, and the chat reads to start once more
  test(`the server’s debugger is told where the file of a stop ${says} stands`, async (context) => {
    // Arrange, Act
    const run = await turbopackEntryRun(context, [stop])
    await run.untilPageAsked()

    // Assert
    const { sourceMapPathOverrides } = run.serverLaunches[0]!
    assert.equal(
      sourceMapPathOverrides[`turbopack:///[project]/${file}`],
      join(run.root, file),
    )
  })
