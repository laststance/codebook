import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { LearningLibrary } from '../learningLibrary'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { captureStudy } from '../utils/captureStudy'
import type { PagesPausedEvent } from '../utils/parsePagesPausedEvent'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { serviceHosting } from './utils/entryRenderService'
import { FORM_FILE, LIST_FILE, OPEN } from './utils/pageStopsRunHarness'
import {
  LOADED_BY,
  TABLES_FILE,
  turbopackEntryRun,
} from './utils/turbopackEntryRun'
import { turbopackPageRun } from './utils/turbopackPageRun'

/** The first page of the made-up shop, which the Pages Router answers. */
const REPORTS_FILE = 'pages/reports.tsx'
/** An API route of the same shop. */
const API_FILE = 'pages/api/export.ts'
/** The text of the first page: the stop stands in its data function, on line 2. */
const REPORTS_TEXT =
  'export async function getServerSideProps() {\n  var nextTheme = "dark"\n  return { props: { nextTheme } }\n}\nexport default function Reports() {\n  return "light"\n}\n'
/** What Next has written of its pages once the first one answered. */
const REPORTS = {
  manifests: {
    kind: 'pages' as const,
    route: '/reports',
    compiledPath: 'pages/reports.js',
  },
  pagesManifest: { '/reports': 'pages/reports.js' },
  pageStates: [
    {
      pathname: '/reports',
      routerSeen: true,
      isReady: true,
      route: '/reports',
    },
  ],
}

/** Names the renderer as Next calls the one for Turbopack up to version 16.5. */
const onTurbopack = (
  _event: PagesPausedEvent,
  scriptUrls: Record<string, string>,
): void => {
  for (const [id, url] of Object.entries(scriptUrls))
    scriptUrls[id] = url.replace('/pages.runtime.', '/pages-turbo.runtime.')
}

/** A run whose first page is the one with the data function, and whose stops all wait for its load. */
const reportsRun = (
  context: TestContext,
  stops: Parameters<typeof turbopackEntryRun>[1],
  extra: Parameters<typeof turbopackEntryRun>[2] = {},
) =>
  turbopackEntryRun(context, stops, {
    entryPath: '/reports',
    nextPages: REPORTS,
    ...(stops[0] === 'page' && {
      sourcePath: REPORTS_FILE,
      fixture: {
        source: REPORTS_TEXT,
        declaredLine: 2,
        declaredColumn: 7,
        citationEndLine: 2,
      },
    }),
    ...extra,
  })

/** What a server pause says of the code that ran, as plain values. */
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

// Value: protects=a question about the first page of an application of the Pages Router, which starts Turbopack as its author does: the data function pauses on the server and the component in the page; fails_when=the run goes back to webpack or is refused, or Next's renderer is not known under Turbopack's name; no_claim=what Next sends (measured with 15.5.9 to 16.6 canary, the stack is the one recorded in Next 16)
test('the data function and a component of the first page pause while it loads', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page', 'component'])
  await run.untilPageAsked()
  const onServer = await run.loadInServer('_reports._.js', [
    await run.moduleOf(REPORTS_FILE, 'ssr'),
  ])

  // Act
  await run.pauseInServer(onServer, REPORTS_FILE, 'nextTheme = "dark"', {
    source: { line: 2, column: 7 },
    pages: {
      fixture: 'get-server-side-props-before-await',
      pathname: '/reports',
      edit: onTurbopack,
    },
  })
  const ofData = await run.read('server')
  run.showPage()
  const inPage = await run.loadInPage('_form._.js', [
    await run.moduleOf(FORM_FILE, 'client'),
  ])
  run.pauseInPageOf(inPage, FORM_FILE, 'nextTheme = "dark"')
  const ofComponent = await run.read('browser')
  run.endLoad()
  await run.prepared

  // Assert
  assert.equal(run.run.view().nextBundler?.bundler, 'turbopack')
  assert.deepEqual(saidOf(ofData), {
    execution: 'server-render',
    attribution: 'entry-load',
    page: { path: '/reports', route: '/reports', basis: 'route' },
  })
  assert.deepEqual(saidOf(ofComponent), {
    execution: 'browser',
    attribution: 'entry-load',
    page: { path: '/reports', route: '/reports', basis: 'address' },
  })
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=the data of the page that was asked for, where the stop stands behind an `await`: no frame of Next's renderer names the page then, only the page's own module, by the frame's place in a script of many; fails_when=the script's address is asked, which names no file, and the pause reads as unconfirmed
test('behind an await, the page’s own module in Turbopack’s script names the page', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page'])
  await run.untilPageAsked()
  const script = await run.loadInServer('_reports._.js', [
    await run.moduleOf(REPORTS_FILE, 'app-rsc'),
    await run.moduleOf(REPORTS_FILE, 'ssr'),
  ])

  // Act
  await run.pauseInServer(script, REPORTS_FILE, 'nextTheme = "dark"', {
    source: { line: 2, column: 7 },
    behind: '[ssr]',
    pages: {
      fixture: 'get-server-side-props-after-await',
      edit: onTurbopack,
    },
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(saidOf(pause), {
    execution: 'server-render',
    attribution: 'entry-load',
    page: { path: '/reports', route: '/reports', basis: 'route' },
  })
})

// Value: protects=a helper that the data functions of several pages call: the learner sees the data of the page they asked about; fails_when=the values of another page are shown as this one's
test('the data function of another page goes on while the first page loads', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page'])
  await run.untilPageAsked()
  const script = await run.loadInServer('_reports._.js', [
    await run.moduleOf(REPORTS_FILE, 'ssr'),
  ])

  // Act
  await run.pauseInServer(script, REPORTS_FILE, 'nextTheme = "dark"', {
    source: { line: 2, column: 7 },
    pages: {
      fixture: 'get-server-side-props-before-await',
      pathname: '/totals',
      edit: onTurbopack,
    },
  })
  const goneOn = await run.untilJournaled('breakpoint.page-stop-resumed')

  // Assert
  assert.deepEqual(goneOn, [{ reason: 'other-page', declaredIndex: 0 }])
  assert.equal(run.run.view().snapshots.length, 0)
})

// Value: protects=a line that the first page's data function did not run: the run goes on, and the chat reads where a stop of such a page pauses; fails_when=the run ends, or the causes of the App Router are told, such as a cache that this router does not have
test('a stop of the first page’s data function that is not reached is told with the words of the Pages Router', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page'])
  await run.untilPageAsked()
  await run.loadInServer('_reports._.js', [
    await run.moduleOf(REPORTS_FILE, 'ssr'),
  ])

  // Act
  run.showPage()
  run.answerPage()
  run.endLoad()
  await run.prepared
  const [reason] = run.misses()

  // Assert
  assert.match(
    reason!,
    /^The page finished without reaching declared stop pages\/reports\.tsx:2\b/,
  )
  assert.ok(
    reason!.endsWith(
      'In a page of the Pages Router a stop on the server pauses inside getServerSideProps or getStaticProps and in the code they call, and the line may stand in a branch that they did not take. To see it run, declare it on a line that runs there for this request, or declare participant "browser" for a line of the component.',
    ),
    reason,
  )
})

// Value: protects=the chat that reads why a stop of the load was missed is given one next step: of getStaticPaths the one with the values, of a page's line that the data function ran the declaration for the server; fails_when=a cause or a step that contradicts it stands beside it
test('a missed stop whose reason is known names no other cause', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page', 'component'], {
    fixture: {
      source:
        'export async function getStaticPaths() {\n  var nextTheme = "dark"\n  return { paths: [nextTheme], fallback: true }\n}\n',
      declaredLine: 2,
      declaredColumn: 7,
      citationEndLine: 2,
    },
  })
  await run.untilPageAsked()
  const script = await run.loadInServer('_shared._.js', [
    await run.moduleOf(FORM_FILE, 'ssr'),
  ])

  // Act
  await run.pauseInServer(script, FORM_FILE, 'nextTheme = "dark"', {
    source: { line: 1, column: 5 },
    pages: {
      fixture: 'get-server-side-props-before-await',
      pathname: '/reports',
      edit: onTurbopack,
    },
  })
  await run.untilJournaled('breakpoint.page-stop-resumed')
  run.showPage()
  run.endLoad()
  await waitUntil(() => run.misses().length === 1, 'the stop of the server')
  const readsBefore = run.readyStateReads()
  await waitUntil(
    () => run.readyStateReads() > readsBefore + 1,
    'the run waits for the stop of the page',
  )
  run.pass(20)
  await run.prepared

  // Assert
  assert.deepEqual(run.misses(), [
    'The page finished without reaching declared stop pages/reports.tsx:2. Next runs getStaticPaths in a process of its own, which a run does not watch: declare the stop in getStaticProps, which gets the values as params.',
    'The entry load reached no verified pause at the declared browser stop components/order-form.tsx:1 within 20 s after the page finished loading. Its line ran on the server, in getServerSideProps or getStaticProps or in code they call: declare participant "server" to pause there.',
  ])
})

// Value: protects=what a module of the page sets up once, as the server loads its file: on Turbopack it pauses for a page of the Pages Router too, mostly in the request Codebook makes itself; fails_when=it goes on as any line of that request, which never comes again
test('a line that runs as a file of the first page is loaded pauses in the request Codebook makes itself', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page'], {
    holdReadiness: true,
    fixture: {
      source: `var nextTheme = "dark"\n${REPORTS_TEXT}`,
      declaredLine: 1,
      declaredColumn: 5,
      citationEndLine: 1,
    },
  })
  await run.untilOwnRequest()
  const script = await run.loadInServer('_reports._.js', [
    await run.moduleOf(REPORTS_FILE, 'ssr'),
  ])

  // Act
  await run.pauseInServer(script, REPORTS_FILE, 'nextTheme = "dark"', {
    source: { line: 1, column: 5 },
    next: LOADED_BY(),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(saidOf(pause), {
    execution: 'server-render',
    attribution: 'preparation',
    page: { path: '/reports', route: '/reports', basis: 'navigation' },
    scope: 'module',
  })
})

// Value: protects=the learner's page load, where Codebook's own request before it left a job running in the data function: the values of that request are not shown as the page's; fails_when=the pause is told as the load of the page; seam=the word that the server process keeps of each request (nextRequestSender.test.ts)
test('what Codebook’s own request left running in the data function is not shown as the load of the page', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page'])
  await run.untilPageAsked()
  const script = await run.loadInServer('_reports._.js', [
    await run.moduleOf(REPORTS_FILE, 'ssr'),
  ])
  const hit = {
    source: { line: 2, column: 7 },
    pages: {
      fixture: 'get-server-side-props-before-await',
      pathname: '/reports',
      edit: onTurbopack,
    },
  } as const

  // Act
  await run.pauseInServer(script, REPORTS_FILE, 'nextTheme = "dark"', {
    ...hit,
    sender: 'codebook',
  })
  const goneOn = await run.untilJournaled('breakpoint.page-stop-resumed')
  await run.pauseInServer(script, REPORTS_FILE, 'nextTheme = "dark"', hit)
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(goneOn, [{ reason: 'preparation', declaredIndex: 0 }])
  assert.equal(pause.attribution, 'entry-load')
})

// Value: protects=a file that only the rest of Codebook's own request loads: its one run is not the page's, as in the App Router; fails_when=it is shown as a part of the page's load
test('a file that the rest of Codebook’s own request loads is not shown as loaded by a page of the Pages Router', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page'], {
    fixture: {
      source: `var nextTheme = "dark"\n${REPORTS_TEXT}`,
      declaredLine: 1,
      declaredColumn: 5,
      citationEndLine: 1,
    },
  })
  await run.untilPageAsked()
  const script = await run.loadInServer('_reports._.js', [
    await run.moduleOf(REPORTS_FILE, 'ssr'),
  ])

  // Act
  await run.pauseInServer(script, REPORTS_FILE, 'nextTheme = "dark"', {
    source: { line: 1, column: 5 },
    next: LOADED_BY(),
    sender: 'codebook',
  })
  const goneOn = await run.untilJournaled('breakpoint.page-stop-resumed')

  // Assert
  assert.deepEqual(goneOn, [{ reason: 'preparation', declaredIndex: 0 }])
  assert.equal(run.run.view().snapshots.length, 0)
})

// Value: protects=the first run of a file behind an address that a rewrite leads into the Pages Router of an application with both routers: it comes once, before Next's answer names the page; fails_when=the router is guessed, and the line goes on as another page's; no_claim=the rewrite itself
test('a line that runs as its file is loaded pauses also where only Next’s answer tells the router', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page'], {
    entryPath: '/start',
    nextPages: {
      ...REPORTS,
      withAppFolder: true,
      pageStates: [
        {
          pathname: '/start',
          routerSeen: true,
          isReady: true,
          route: '/reports',
        },
      ],
    },
    holdReadiness: true,
    fixture: {
      source: `var nextTheme = "dark"\n${REPORTS_TEXT}`,
      declaredLine: 1,
      declaredColumn: 5,
      citationEndLine: 1,
    },
  })
  await run.untilOwnRequest()
  const script = await run.loadInServer('_reports._.js', [
    await run.moduleOf(REPORTS_FILE, 'ssr'),
  ])

  // Act
  await run.pauseInServer(script, REPORTS_FILE, 'nextTheme = "dark"', {
    source: { line: 1, column: 5 },
    next: LOADED_BY(),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.scope, 'module')
  assert.equal(pause.page?.path, '/start')
})

for (const { says, layer, reason, inDataFunction = false, next } of [
  {
    says: 'as Next draws a component',
    layer: 'app-ssr',
    reason: 'server-copy',
  },
  { says: 'in the proxy', layer: 'middleware', reason: 'in-guard' },
  { says: 'in a Server Component', layer: 'app-rsc', reason: 'in-server' },
  { says: 'in an API route', layer: 'api', reason: 'in-api-route' },
  {
    says: 'in a data function',
    layer: 'ssr',
    reason: 'in-data-function',
    inDataFunction: true,
  },
  {
    says: 'as its file was loaded',
    layer: 'ssr',
    reason: 'server-run',
    next: LOADED_BY(),
  },
  {
    says: 'in a part of Next that Codebook does not know',
    layer: 'some-new-layer',
    reason: 'server-run',
  },
])
  // Value: protects=a stop that was declared for the page and runs on the server alone: the chat reads where its line ran, and so what to declare; fails_when=every such run is told as Next drawing the component
  test(`a line of a stop of the page that the server ran ${says} is known as that`, async (context) => {
    // Arrange
    const run = await reportsRun(context, ['page', 'component'])
    await run.untilPageAsked()
    const script = await run.loadInServer('_shared._.js', [
      await run.moduleOf(FORM_FILE, layer),
    ])

    // Act
    await run.pauseInServer(script, FORM_FILE, 'nextTheme = "dark"', {
      source: { line: 1, column: 5 },
      ...(next && { next }),
      ...(inDataFunction && {
        pages: {
          fixture: 'get-server-side-props-before-await' as const,
          pathname: '/reports',
          edit: onTurbopack,
        },
      }),
    })
    const goneOn = await run.untilJournaled('breakpoint.page-stop-resumed')

    // Assert
    assert.deepEqual(goneOn, [{ reason, declaredIndex: 1 }])
  })

// Value: protects=the first run of a file that the server loads only after the press, for a page of the Pages Router: it says nothing of the press, as in the App Router; fails_when=it is shown as what the press made happen
test('a file that the server loads only after an operation is not shown as the answer to it on the Pages Router', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page', 'first-run'], {
    operations: {
      operations: [OPEN],
      stopOperations: [0, 1],
      stopParticipants: ['server', 'server'],
    },
  })
  await run.untilPageAsked()
  const reports = await run.loadInServer('_reports._.js', [
    await run.moduleOf(REPORTS_FILE, 'ssr'),
  ])
  await run.pauseInServer(reports, REPORTS_FILE, 'nextTheme = "dark"', {
    source: { line: 2, column: 7 },
    pages: {
      fixture: 'get-server-side-props-before-await',
      pathname: '/reports',
      edit: onTurbopack,
    },
  })
  await run.read('server')
  run.showPage()
  run.endLoad()
  await run.prepared

  // Act
  run.run.action('op-1', 'repository-operation')
  await waitUntil(() => run.inputsSeen() === 1, 'the press was sent')
  const later = await run.loadInServer('_later._.js', [
    await run.moduleOf(TABLES_FILE, 'ssr'),
  ])
  await run.pauseInServer(later, TABLES_FILE, 'nextTheme = "dark"', {
    source: { line: 1, column: 5 },
    next: LOADED_BY(),
  })
  const goneOn = await run.untilJournaled('breakpoint.page-stop-resumed')

  // Assert
  assert.deepEqual(goneOn, [{ reason: 'unproven', declaredIndex: 1 }])
  assert.equal(run.run.view().snapshots.length, 1)
})

// Value: protects=an address of an application with both routers that the App Router answers: once Next has said so, code of the Pages Router is another page's; fails_when=it is still judged as the page's, whose data function nothing proves, and is shown to the learner
test('once Next’s answer names the App Router, a line that runs for the Pages Router goes on as another page’s', async (context) => {
  // Arrange
  const run = await turbopackEntryRun(context, ['page'], {
    entryPath: '/welcome',
    nextPages: {
      withAppFolder: true,
      entryPath: '/welcome',
      manifests: {
        kind: 'app',
        route: {
          key: '/orders/page',
          path: '.next/dev/server/app/orders/page_client-reference-manifest.js',
        },
      },
    },
  })
  await run.untilPageAsked()
  const script = await run.loadInServer('_shared._.js', [
    await run.moduleOf(LIST_FILE, 'ssr'),
  ])

  // Act
  await run.pauseInServer(script, LIST_FILE, 'nextTheme = "dark"', {
    source: { line: 2, column: 7 },
  })
  const goneOn = await run.untilJournaled('breakpoint.page-stop-resumed')

  // Assert
  assert.deepEqual(goneOn, [{ reason: 'other-page', declaredIndex: 0 }])
  assert.equal(run.run.view().snapshots.length, 0)
})

// Protects from: a page that loads for minutes, because a list draws its items on the server hundreds of times and the whole stack is read at each of them.
test('the stack of a component that Next draws again and again is read 20 times', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page', 'component'])
  await run.untilPageAsked()
  const script = await run.loadInServer('_shared._.js', [
    await run.moduleOf(FORM_FILE, 'ssr'),
  ])
  let stackReads = 0
  const readStack = run.run['pagesVerdictOf'].bind(run.run)
  run.run['pagesVerdictOf'] = async (...args) => {
    stackReads += 1
    return readStack(...args)
  }
  const goneOn = (): number =>
    run.run['pageStops']!['entries'][1]!.resumed.get('server-copy') ?? 0

  // Act
  for (let hit = 1; hit <= 22; hit++) {
    await run.pauseInServer(script, FORM_FILE, 'nextTheme = "dark"', {
      source: { line: 1, column: 5 },
      pages: {
        // The recorded stack without its call of a data function, as Next draws the page.
        fixture: 'get-server-side-props-after-await',
        pathname: '/reports',
        edit: (event, scriptUrls) => {
          onTurbopack(event, scriptUrls)
          event.asyncStackTrace = event.asyncStackTrace?.parent
        },
      },
    })
    await waitUntil(() => goneOn() === hit, `hit ${hit} went on`)
  }

  // Assert
  assert.equal(stackReads, 20)
})

// Value: protects=the replay of a run on the Pages Router: the saved study opens again with the pause in the file's first run and the one in the data function; fails_when=its validator refuses a first run for this router, or a label is lost
test('the study of a run on the Pages Router opens again with its pauses', async (context) => {
  // Arrange
  const run = await reportsRun(context, ['page'], {
    holdReadiness: true,
    fixture: {
      source: `var nextTheme = "light"\n${REPORTS_TEXT}`,
      declaredLine: 1,
      declaredColumn: 5,
      citationEndLine: 3,
    },
    operations: {
      operations: [],
      stopOperations: [0, 0],
      stopParticipants: ['server', 'server'],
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
  const script = await run.loadInServer('_reports._.js', [
    await run.moduleOf(REPORTS_FILE, 'ssr'),
  ])
  await run.pauseInServer(script, REPORTS_FILE, 'nextTheme = "light"', {
    source: { line: 1, column: 5 },
    next: LOADED_BY(),
  })
  await run.read('server')
  run.releaseReadiness()
  await run.untilPageAsked()
  await run.pauseInServer(script, REPORTS_FILE, 'nextTheme = "dark"', {
    source: { line: 3, column: 7 },
    pages: {
      fixture: 'get-server-side-props-before-await',
      pathname: '/reports',
      edit: onTurbopack,
    },
  })
  await run.read('server')
  run.showPage()
  run.endLoad()
  await waitUntil(
    () => run.run.view().status === 'completed',
    'the completed run',
  )

  // Act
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
    reopened.observations.map(({ execution, attribution, scope }) => [
      execution,
      attribution,
      scope,
    ]),
    [
      ['server-render', 'preparation', 'module'],
      ['server-render', 'entry-load', undefined],
    ],
  )
})

// Value: protects=a stop in the browser on a line of the data function: the chat reads before anything starts that the server alone runs it; fails_when=Next starts, and the run ends with a stop that was missed
test('a stop in the browser on a line of the data function is refused before Next starts', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    bundler: 'turbopack',
    operations: { operations: [OPEN], stopOperations: [1] },
    sourcePath: REPORTS_FILE,
    fixture: { source: REPORTS_TEXT, declaredLine: 2, citationEndLine: 2 },
    nextPages: REPORTS,
  })

  // Act
  const failure = await harness.run.prepare().then(
    () => undefined,
    (error: unknown) => error,
  )

  // Assert
  assert.equal(Reflect.get(Object(failure), 'code'), 'NEXT_SERVER_ONLY_STOP')
  assert.equal(harness.developmentServerLaunches(), 0)
})

// Value: protects=a question about what the server does with a press in an application of the Pages Router: its API route pauses with the request that the page sent; fails_when=the handler's copy in the script is not known, its caller is not Next's under Turbopack's name, or the run stays on webpack
test('an API route pauses in the request that the page sent after the press', async (context) => {
  // Arrange
  const run = await turbopackPageRun(
    context,
    { operations: [OPEN], stopOperations: [1], stopParticipants: ['server'] },
    { participant: 'server', serverRuntime: {}, sourcePath: API_FILE },
  )
  await run.operate()
  run.pageRequest.start(
    '31',
    'http://localhost:4321/api/export',
    'Fetch',
    'main',
    'POST',
  )
  const script = await run.loadInServer('_export._.js', [
    await run.moduleOf(API_FILE, 'api'),
  ])

  // Act
  run.standAtStart(script)
  await run.placeInServer(API_FILE)
  await run.untilJournaled('page-stop.chunk-held')
  await run.pauseInServer(script, API_FILE, 'const nextTheme', {
    stack: 'api-route-after-await',
    resolver: 'pages-api-turbo',
    apiRequest: { method: 'POST', url: '/api/export' },
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.equal(pause.execution, 'api-route')
  assert.deepEqual(
    { ...pause.apiRoute },
    { method: 'POST', route: '/api/export', path: '/api/export' },
  )
  assert.deepEqual([...run.run.view().failures], [])
  // The handler's own copy was placed, so no further script is held.
  assert.deepEqual(run.server!.runtimeBreakpoints(), [])
})
