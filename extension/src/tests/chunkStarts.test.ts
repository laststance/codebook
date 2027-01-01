import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

import type { DebugSession } from 'vscode'

import { ChunkStarts } from '../configuredBrowserRun/chunkStarts'
import type { PageStopsHost } from '../configuredBrowserRun/pageStopsHost'
import { TurbopackScripts } from '../configuredBrowserRun/turbopackScripts'
import type {
  HeldPause,
  PageStop,
  RouteHandlerStop,
} from '../utils/configuredBrowserRunHelpers'

import { madeTurbopackChunk } from './utils/madeTurbopackChunk'
import { removeTestFolder } from './utils/removeTestFolder'

const HOLD = '2:0:0:/\\.next/dev/server/chunks/.*\\.js$'
const PAGE_SOURCE = 'const total = 1'
const SESSION = { id: 'server' } as DebugSession

/** The server of a made-up shop, whose scripts stand on the disk and whose debugger places a stop when the test says so. */
async function heldServer(context: TestContext) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-chunk-starts-')),
  )
  context.after(() => removeTestFolder(root))
  await mkdir(join(root, '.next/dev/server/chunks/ssr'), { recursive: true })
  const texts = new Map<string, string>()
  const sent: { method: string; params: unknown }[] = []
  const journal: { type: string; detail: unknown }[] = []
  let goneOn = 0
  const cdp = {
    request: async (method: string, params: unknown) => {
      sent.push({ method, params })
      return { breakpointId: HOLD }
    },
    requestQuietly: async (
      _method: string,
      { scriptId }: { scriptId: string },
    ) => ({ scriptSource: texts.get(scriptId) }),
  }
  const server: {
    cdp: typeof cdp | undefined
    scriptUrls: Map<string, string>
  } = { cdp, scriptUrls: new Map() }
  let held: HeldPause | undefined
  const waitingHandlers: RouteHandlerStop[] = []
  const abort = new AbortController()
  const host = {
    abort,
    alive: () => undefined,
    evidence: {
      record: (type: string, detail: unknown) => journal.push({ type, detail }),
    },
    nextPackageOrRoot: { packageRoot: root, buildFolder: '.next/dev' },
    participants: { server },
    waitingHandlers,
    heldPauseOf: () => held,
    letGoOn: async () => {
      goneOn += 1
      held = undefined
    },
  } as unknown as PageStopsHost
  const starts = new ChunkStarts(host, new TurbopackScripts(host))
  return {
    root,
    server,
    cdp,
    sent,
    journal,
    starts,
    goneOn: () => goneOn,
    /** The methods sent to the inspector so far. */
    methods: () => sent.map(({ method }) => method),
    /** Writes a script of the shop with the modules of its files, each in a layer. */
    async script(
      name: string,
      modules: readonly [string, string][],
    ): Promise<void> {
      const made = madeTurbopackChunk(
        modules.map(([file, layer]) => ({
          name: `[project]/${file} [${layer}] (ecmascript)`,
          code: PAGE_SOURCE,
          source: {
            address: pathToFileURL(join(root, file)).href,
            text: PAGE_SOURCE,
          },
        })),
      )
      const path = join(root, '.next/dev/server/chunks/ssr', name)
      const scriptText = made.scriptText.replace('made._.js', name)
      await writeFile(path, scriptText)
      await writeFile(`${path}.map`, made.mapText)
      texts.set(name, scriptText)
      server.scriptUrls.set(name, pathToFileURL(path).href)
    },
    /** The server stands at the first line of a script; answered once the run let it go on. */
    async stand(scriptId: string, waiting: readonly PageStop[]): Promise<void> {
      held = {
        event: {
          reason: 'other',
          hitBreakpoints: [HOLD],
          callFrames: [
            { location: { scriptId, lineNumber: 0, columnNumber: 0 } },
          ],
        },
        heldAtMs: performance.now(),
        expectedStops: [],
        journaled: false,
      } as unknown as HeldPause
      await starts.goOn(
        SESSION,
        { type: 'event', seq: 1, event: 'stopped' },
        held,
        waiting,
      )
    },
    waitingHandlers,
    /** A stop that waits in a file of the shop. */
    stopIn(file: string, kind: 'page' | 'app-route' | 'pages-api' = 'page') {
      const breakpoint = {
        retired: false,
        place: undefined as { line: number } | undefined,
        boundPlace: () => breakpoint.place,
        refusedPlace: () => undefined,
      }
      const entry = {
        kind,
        index: 0,
        stop: { participant: 'server' },
        sourcePath: join(root, file),
        breakpoint,
      } as unknown as PageStop & RouteHandlerStop
      return { entry, breakpoint }
    },
  }
}

// Value: protects=a page of dozens of scripts opens almost as fast as without the run; fails_when=the server stands at each of them for the debugger; no_claim=how long a real pause takes
test('the server goes on at once from a script without the file of a stop that waits', async (context) => {
  // Arrange
  const shop = await heldServer(context)
  const { entry } = shop.stopIn('app/orders/page.tsx')
  await shop.starts.arm(entry)
  await shop.script('_next._.js', [['node_modules/ui/button.tsx', 'app-rsc']])

  // Act
  const startedMs = performance.now()
  await shop.stand('_next._.js', [entry])

  // Assert
  assert.ok(performance.now() - startedMs < 500)
  assert.equal(shop.goneOn(), 1)
  assert.deepEqual(shop.journal, [])
  assert.equal(shop.starts.counts().chunkHolds, 1)
  // Still held for the next script.
  assert.equal(shop.starts.isArmed, true)
})

// Value: protects=the first request of a page meets the stop: the server goes on only once the debugger has placed it, and the scripts behind it are not held any more; fails_when=the server runs on into the line before, or every script of the page is held for nothing
test('the server stands at the script of a stop until the debugger has placed it there, and is held no more then', async (context) => {
  // Arrange
  const shop = await heldServer(context)
  const { entry, breakpoint } = shop.stopIn('app/orders/page.tsx')
  await shop.starts.arm(entry)
  await shop.script('_orders._.js', [['app/orders/page.tsx', 'app-rsc']])

  // Act
  const standing = shop.stand('_orders._.js', [entry])
  await sleep(150)
  const goneOnBefore = shop.goneOn()
  breakpoint.place = { line: 1 }
  await standing

  // Assert
  assert.equal(goneOnBefore, 0)
  assert.equal(shop.goneOn(), 1)
  assert.equal(shop.starts.isArmed, false)
  assert.deepEqual(shop.methods(), [
    'Debugger.setBreakpointByUrl',
    'Debugger.removeBreakpoint',
  ])
  const [{ type, detail }] = shop.journal as [
    { type: string; detail: Record<string, unknown> },
  ]
  assert.equal(type, 'page-stop.chunk-held')
  assert.deepEqual(detail.declaredIndexes, [0])
  assert.deepEqual(detail.unplaced, [])
  assert.deepEqual(detail.placedElsewhere, [])
})

// Value: protects=a page that never comes, because a line without code keeps the server standing; fails_when=the hold has no bound, or the journal does not say that it ran out
test('the server goes on after a second when the debugger places no stop in the script, and the journal says so', async (context) => {
  // Arrange
  const shop = await heldServer(context)
  const { entry } = shop.stopIn('app/orders/page.tsx')
  await shop.starts.arm(entry)
  await shop.script('_orders._.js', [['app/orders/page.tsx', 'app-rsc']])

  // Act
  const startedMs = performance.now()
  await shop.stand('_orders._.js', [entry])
  const heldMs = performance.now() - startedMs

  // Assert
  assert.ok(heldMs >= 1_000, `${heldMs} ms`)
  assert.equal(shop.goneOn(), 1)
  assert.deepEqual(
    shop.journal.map(({ detail }) => Reflect.get(Object(detail), 'unplaced')),
    [[0]],
  )
  assert.equal(shop.starts.isArmed, true)
  assert.equal(shop.starts.hasLeft(entry), true)
})

// Value: protects=a helper that the page's HTML, a route handler and the page's data share: its copy for the page's data is met too; fails_when=a place in another copy ends the holding, and the script with the copy that counts runs on into the line
test('a stop that is placed only in other copies of its file keeps the server held for the page’s own', async (context) => {
  // Arrange
  const shop = await heldServer(context)
  const { entry, breakpoint } = shop.stopIn('lib/orders.ts')
  await shop.starts.arm(entry)
  await shop.script('_drawn._.js', [['lib/orders.ts', 'app-ssr']])
  await shop.script('_handler._.js', [['lib/orders.ts', 'app-route']])
  await shop.script('_data._.js', [['lib/orders.ts', 'app-rsc']])
  breakpoint.place = { line: 1 }

  // Act
  const isHeldAfter: boolean[] = []
  for (const script of ['_drawn._.js', '_handler._.js', '_data._.js']) {
    await shop.stand(script, [entry])
    isHeldAfter.push(shop.starts.isArmed)
  }

  // Assert
  assert.deepEqual(isHeldAfter, [true, true, false])
})

for (const layer of ['middleware', 'middleware-edge'])
  // Value: protects=the pace of an application with a proxy: once its stop is placed in the proxy's own copy, no script is held any more; fails_when=the server stands at every further script, or the page's copy of a file that both use ends the holding too early
  test(`a stop in the proxy keeps the server held until it is placed in the copy of the layer ${layer}`, async (context) => {
    // Arrange
    const shop = await heldServer(context)
    const { entry, breakpoint } = shop.stopIn('lib/session.ts')
    const guarded = Object.assign(entry, { isGuard: true })
    await shop.starts.arm(guarded)
    await shop.script('_page._.js', [['lib/session.ts', 'app-rsc']])
    await shop.script('_guard._.js', [['lib/session.ts', layer]])
    breakpoint.place = { line: 1 }

    // Act
    await shop.stand('_page._.js', [guarded])
    const isHeldAfterThePage = shop.starts.isArmed
    await shop.stand('_guard._.js', [guarded])

    // Assert
    assert.equal(isHeldAfterThePage, true)
    assert.equal(shop.starts.isArmed, false)
  })

for (const { says, file, kind, router, layer } of [
  {
    says: 'the data function of a page',
    file: 'pages/orders.tsx',
    kind: 'page',
    router: 'pages',
    layer: 'ssr',
  },
  {
    says: 'an API route',
    file: 'pages/api/orders.ts',
    kind: 'pages-api',
    router: undefined,
    layer: 'api',
  },
] as const)
  // Value: protects=the pace of an application of the Pages Router: once the stop is placed in the copy that the server runs for it, no script is held any more; fails_when=the server stands at every further script, or the copy of the App Router ends the holding
  test(`a stop in ${says} of the Pages Router keeps the server held until it is placed in the layer ${layer}`, async (context) => {
    // Arrange
    const shop = await heldServer(context)
    const { entry, breakpoint } = shop.stopIn(file, kind)
    const ofPages = Object.assign(entry, { router })
    if (kind === 'pages-api') shop.waitingHandlers.push(ofPages)
    await shop.starts.arm(ofPages)
    await shop.script('_app._.js', [[file, 'app-rsc']])
    await shop.script('_pages._.js', [[file, layer]])
    breakpoint.place = { line: 1 }
    const waiting = kind === 'page' ? [ofPages] : []

    // Act
    await shop.stand('_app._.js', waiting)
    const isHeldAfterTheOther = shop.starts.isArmed
    await shop.stand('_pages._.js', waiting)

    // Assert
    assert.equal(isHeldAfterTheOther, true)
    assert.equal(shop.starts.isArmed, false)
  })

// Value: protects=a stop in a route handler of a run without any page stop: the server is held for it, and until its own copy is there; fails_when=the handler's stops are not asked, or a page's copy of the file ends the holding
test('a stop in a route handler keeps the server held until it is placed in the handler’s own copy', async (context) => {
  // Arrange
  const shop = await heldServer(context)
  const { entry, breakpoint } = shop.stopIn(
    'app/api/orders/route.ts',
    'app-route',
  )
  shop.waitingHandlers.push(entry)
  await shop.starts.arm(entry)
  await shop.script('_page._.js', [['app/api/orders/route.ts', 'app-rsc']])
  await shop.script('_route._.js', [['app/api/orders/route.ts', 'app-route']])
  breakpoint.place = { line: 1 }

  // Act
  await shop.stand('_page._.js', [])
  const isHeldAfterThePage = shop.starts.isArmed
  await shop.stand('_route._.js', [])

  // Assert
  assert.equal(isHeldAfterThePage, true)
  assert.equal(shop.starts.isArmed, false)
})

// Value: protects=a stop that was given up holds no script of a later page; fails_when=its breakpoint is gone and the server still stands at each script, also while the run waits for the learner
test('the server is held no more once the stops that waited were given up', async (context) => {
  // Arrange
  const shop = await heldServer(context)
  const { entry, breakpoint } = shop.stopIn('app/orders/page.tsx')
  await shop.starts.arm(entry)

  // Act
  breakpoint.retired = true
  await shop.starts.endWithout([entry])

  // Assert
  assert.equal(shop.starts.isArmed, false)
})

// Value: protects=a debug session that offers its inspector channel a moment after it began; fails_when=the hold is asked for once, and the first request of the page races the debugger again
test('the holding begins once the server’s debug session offers its channel', async (context) => {
  // Arrange
  const shop = await heldServer(context)
  const { entry } = shop.stopIn('app/orders/page.tsx')
  shop.server.cdp = undefined

  // Act
  const arming = shop.starts.arm(entry)
  await sleep(200)
  shop.server.cdp = shop.cdp
  await arming

  // Assert
  assert.equal(shop.starts.isArmed, true)
  assert.deepEqual(shop.sent, [
    {
      method: 'Debugger.setBreakpointByUrl',
      params: {
        urlRegex: '/\\.next/dev/server/(?:edge/)?chunks/.*\\.js$',
        lineNumber: 0,
        columnNumber: 0,
      },
    },
  ])
})

// Value: protects=a runtime that refuses the breakpoint does not end the run: its stops are placed by the debugger alone; fails_when=the refusal is thrown into the operation, or nobody can read why a stop was missed
test('a server that offers no channel leaves the run as it is, and the journal says why', async (context) => {
  // Arrange
  const shop = await heldServer(context)
  const { entry } = shop.stopIn('app/orders/page.tsx')
  shop.server.cdp = undefined

  // Act
  await shop.starts.arm(entry)

  // Assert
  assert.equal(shop.starts.isArmed, false)
  assert.equal(shop.starts.hasMet(entry), undefined)
  assert.deepEqual(shop.journal, [
    {
      type: 'page-stop.chunk-start-refused',
      detail: {
        declaredIndex: 0,
        reason: 'Error: The server offered no inspector channel',
      },
    },
  ])
})
