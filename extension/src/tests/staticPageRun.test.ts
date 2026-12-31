import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { test } from 'node:test'

import { ServerAnswerWait } from '../configuredBrowserRun/serverAnswerWait'
import { StudyError } from '../errors'
import type * as OwnedRepositoryBreakpointModule from '../ownedRepositoryBreakpoint'
import { CdnImportRedirect } from '../utils/cdnImportRedirect'
import { refusalFailureOf } from '../utils/refusalFailureOf'

import { FakePageSession } from './utils/fakePageSession'
import { loadBrowserRun } from './utils/loadBrowserRun'
import { loadModule } from './utils/loadModule'
import { createPackedLibrary } from './utils/packedLibraryFixture'
import { createStaticPageRepository } from './utils/staticPageFixture'

/** Loads the run class with an editor stand-in and builds a bare run whose own fields a test sets. */
async function bareRun(
  fields: Record<string, unknown>,
  globals: Record<string, unknown> = {},
) {
  const vscode = {}
  const breakpointModule = await loadModule<
    typeof OwnedRepositoryBreakpointModule
  >(resolve(__dirname, '../ownedRepositoryBreakpoint.js'), { vscode })
  const { ConfiguredBrowserRun } = await loadBrowserRun(
    {
      vscode,
      './ownedRepositoryBreakpoint': breakpointModule,
      './runtimeSupport/hostBrowser': { HostBrowser: class {} },
    },
    globals,
  )
  const run = Object.create(ConfiguredBrowserRun.prototype) as Record<
    string,
    (...values: unknown[]) => unknown
  >
  Object.assign(run, fields)
  return run
}

/** What the run asks of a page's channel to hear of its requests. */
type RequestListener = (event: Record<string, unknown>) => void

// Value: protects=the learner who starts a plain page: Codebook serves its files, so no development server owes them; fails_when=the run waits for one at the browser's request, and every look at it fails because a plain page has no server output; no_claim=how long a real page loads
test('while a plain page loads, the run says that the browser loads it', async () => {
  // Arrange
  const listeners = new Map<string, RequestListener>()
  const run = await bareRun({
    definition: {
      configuration: {
        ...configurationOf('examples/page/app.js'),
        entryPath: '/',
      },
    },
    status: 'preparing',
    acceptedStop: false,
    viteStep: { step: 'loading the entry page', sinceMs: 1_000 },
    serverAnswer: new ServerAnswerWait({
      moveDeadlines: () => undefined,
      printedBytes: () => 0,
    }),
    awaitedDocument: { isOtherSite: () => false },
    app: {},
    entryLoad: {},
    maskRunText: (text: unknown) => text,
  })
  run['watchEntryRequest']!({
    on: (name: string, listener: RequestListener) => {
      listeners.set(name, listener)
    },
  })

  // Act
  listeners.get('Network.requestWillBeSent')!({
    type: 'Document',
    requestId: 'entry-page',
    request: { url: 'http://localhost:4310' },
  })
  const view = run['preparationWaitView']!()

  // Assert
  assert.deepEqual(structuredClone(view), {
    preparationWait: {
      text: 'The browser is loading /.',
      startedAtMs: 1_000,
    },
  })
})

/** A version 3 static-page configuration with one browser stop. */
function configurationOf(
  path: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    version: 3,
    adapter: 'static-page',
    packageRoot: 'examples/page',
    book: { anchorIndex: 0 },
    source: { path, hash: 'a'.repeat(64), line: 1, column: 1 },
    participant: 'browser',
    afterOperation: 0,
    ...extra,
  }
}

// Value: protects=AC 4 the run enables the redirect on its page session and a request for a path the packed build lacks fails the run with the coded text the service restores as REPOSITORY_BROWSER_LIBRARY_REFUSED library-path-absent, naming the path, library and page; fails_when=the run does not fail, the text is not restorable or loses the path; no_claim=how the failed run reaches the chat (service tests)
test('a request for an absent library path fails the run with a restorable library-path-absent text', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context)
  const library = await createPackedLibrary(context)
  const failures: string[] = []
  const session = new FakePageSession()
  const run = await bareRun({
    staticPageLibraryRoute: {
      packedLibrary: () => ({
        packageName: 'lib',
        libraryRoot: library.libraryRoot,
        packedRoot: library.packedRoot,
      }),
    },
    staticPagePackedFiles: library.files,
    staticPagePackage: await repository.resolvePage(),
    definition: { configuration: { entryPath: '/' } },
    abort: new AbortController(),
    evidence: { record: () => undefined },
    fail: (text: string) => failures.push(text),
  })
  // Act
  await run.enableCdnImportRedirect!(session.cdp)
  session.pause('https://unpkg.com/lib@latest/dist/missing.mjs', 'r1')
  await session.until((commands) =>
    commands.some((command) => command.method === 'Fetch.failRequest'),
  )
  const restored = refusalFailureOf(failures[0] ?? '')
  // Assert
  assert.equal(failures.length, 1)
  assert.equal(restored?.code, 'REPOSITORY_BROWSER_LIBRARY_REFUSED')
  assert.deepEqual(restored?.libraryDetails, {
    reason: 'library-path-absent',
    cause: 'absent',
    path: 'dist/missing.mjs',
    library: 'lib',
    packageRoot: 'examples/page',
    sideEffects: 'partial',
  })
  assert.match(
    restored?.recoveryOverride ?? '',
    /REPOSITORY_BROWSER_LIBRARY_REFUSED\.$/,
  )
})

// Value: protects=a page that pins its library's published file by integrity ends the run with that reason, since the browser would silently refuse the packed build; fails_when=the redirect is installed and the page's script never runs, or a pin of another package counts; no_claim=the browser's own check
test('a page that pins the library by integrity ends the run before the page loads', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const refusalOf = async (source: string) => {
    const repository = await createStaticPageRepository(context, {
      'index.html': `<!doctype html><script src="${source}" integrity="sha384-abc"></script>`,
    })
    const failures: string[] = []
    const session = new FakePageSession()
    const run = await bareRun({
      staticPageLibraryRoute: {
        packedLibrary: () => ({ packageName: 'lib' }),
      },
      staticPagePackedFiles: library.files,
      staticPagePackage: await repository.resolvePage(),
      definition: { configuration: { entryPath: '/' } },
      abort: new AbortController(),
      evidence: { record: () => undefined },
      fail: (text: string) => failures.push(text),
    })
    await run.enableCdnImportRedirect!(session.cdp)
    const details = refusalFailureOf(failures[0] ?? '')?.libraryDetails
    return {
      cause: details && 'cause' in details ? details.cause : undefined,
      commandCount: session.commands.length,
    }
  }
  // Act
  const pinned = await refusalOf('https://unpkg.com/lib@1/dist/lib.js')
  const other = await refusalOf('https://unpkg.com/other@1/dist/other.js')
  // Assert
  assert.deepEqual(pinned, { cause: 'integrity', commandCount: 0 })
  assert.deepEqual(other, { cause: undefined, commandCount: 2 })
})

// Value: protects=AC 4 a run without a declared library installs no interception: the page session sees no command; fails_when=Fetch is enabled for a run that declares no library; no_claim=the note that the page loads a published copy (journal)
test('a run without a declared library sends nothing to the page session', async () => {
  // Arrange
  const session = new FakePageSession()
  const run = await bareRun({})
  // Act
  await run.enableCdnImportRedirect!(session.cdp)
  // Assert
  assert.deepEqual(session.commands, [])
})

// Value: protects=AC 4 the cleanup ends the interception before it closes the page: finalizeLibrary sends Fetch.disable first; fails_when=Fetch stays enabled when the run ends, fails or is cancelled; no_claim=the library route's own finalization (route tests)
test('the library finalization disables the interception before anything else', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const session = new FakePageSession()
  const redirect = new CdnImportRedirect({
    cdp: session.cdp,
    packageName: 'lib',
    files: library.files,
    record: () => undefined,
    importMapKeys: [],
    onPathAbsent: () => undefined,
  })
  await redirect.enable()
  const run = await bareRun({ cdnImportRedirect: redirect })
  // Act
  const failures = await run.finalizeLibrary!()
  // Assert
  assert.equal(JSON.stringify(failures), '[]')
  assert.deepEqual(
    session.commands.map((command) => command.method),
    ['JsDebug.subscribe', 'Fetch.enable', 'Fetch.disable'],
  )
})

// Value: protects=AC 4 the library stop request is built for a stop in the declared library folder outside the page and for no other stop: the page's own stops keep the page seal; fails_when=a page stop takes the library seal or a library stop does not; no_claim=the seal itself (adapter tests)
test('only a stop in the declared library outside the page takes the library seal', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context)
  const library = await createPackedLibrary(context)
  const run = await bareRun({
    definition: {
      configuration: configurationOf('src/a.ts', {
        library: { packageRoot: 'packages/lib' },
      }),
    },
    options: { workspace: repository.root },
    staticPageLibraryRoute: {
      packedLibrary: () => ({
        packageName: 'lib',
        libraryRoot: library.libraryRoot,
        packedRoot: library.packedRoot,
      }),
    },
    staticPagePackedFiles: library.files,
    staticPagePackage: await repository.resolvePage(),
  })
  // Act
  const libraryStop = run.staticPageLibraryStopRequest!({
    participant: 'browser',
    source: { path: 'packages/lib/src/a.ts' },
  }) as { staticPageLibraryStop?: Record<string, unknown> }
  const pageStop = run.staticPageLibraryStopRequest!({
    participant: 'browser',
    source: { path: repository.htmlPath },
  })
  const otherStop = run.staticPageLibraryStopRequest!({
    participant: 'browser',
    source: { path: 'examples/other/a.js' },
  })
  // Assert
  assert.equal(libraryStop.staticPageLibraryStop?.packageName, 'lib')
  assert.equal(
    libraryStop.staticPageLibraryStop?.libraryRootRelative,
    'packages/lib',
  )
  assert.equal(
    libraryStop.staticPageLibraryStop?.examplePackageRoot,
    'examples/page',
  )
  assert.equal(JSON.stringify(pageStop), '{}')
  assert.equal(JSON.stringify(otherStop), '{}')
})

// Value: protects=AC 3 the run refuses a stop outside the page folder before any server starts, and lets a stop in the declared library folder through to the library seal; fails_when=an outside stop passes, or a library stop is refused as outside; no_claim=the seal that follows
test('the page resolution refuses a stop outside the page and lets a declared library stop through', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context)
  const runOf = (path: string, extra: Record<string, unknown> = {}) =>
    bareRun({
      definition: { configuration: configurationOf(path, extra) },
      options: { workspace: repository.root },
    })
  const resolutionOf = async (
    path: string,
    extra?: Record<string, unknown>,
  ) => {
    try {
      await (
        await runOf(path, extra)
      ).resolveStaticPagePackageOfRun!()
      return 'resolved'
    } catch (error) {
      return error instanceof StudyError ? error.details?.reason : 'other'
    }
  }
  // Act
  const results = [
    await resolutionOf('packages/lib/src/a.ts', {
      library: { packageRoot: 'packages/lib' },
    }),
    await resolutionOf('packages/lib/src/a.ts'),
    await resolutionOf(repository.htmlPath),
    await resolutionOf(`${repository.pageRoot}/node_modules/x/index.js`),
  ]
  // Assert
  assert.deepEqual(results, [
    'resolved',
    'outside-package',
    'resolved',
    'node-modules',
  ])
})

// Value: protects=the published-copy note names the CDN address of the page the server answered, not of a file read from disk, so the note describes the bytes served; fails_when=the note is empty or names an address only the disk file holds; no_claim=the learner-facing wording of the note
test('the published-copy note names the CDN address of the served page', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context)
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end(
      '<script type="module" src="https://unpkg.com/lib@1/dist/served.js"></script>',
    )
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  context.after(() => server.close())
  const { port } = server.address() as AddressInfo
  const recorded: Array<{ type: string; detail: unknown }> = []
  const run = await bareRun(
    {
      staticPageLibraryFolder: () => undefined,
      staticPagePackage: await repository.resolvePage(),
      definition: { configuration: { entryPath: '/' } },
      abort: new AbortController(),
      evidence: {
        record: (type: string, detail: unknown) =>
          recorded.push({ type, detail }),
      },
    },
    { fetch },
  )
  // Act
  await run.noteCdnImports!(`http://127.0.0.1:${port}`)
  // Assert
  // The run is loaded in its own realm, so the records are compared as JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(recorded)), [
    {
      type: 'static-page.published-copy',
      detail: {
        note: 'The page loads a published package from a CDN, not source of this repository: https://unpkg.com/lib@1/dist/served.js',
        url: 'https://unpkg.com/lib@1/dist/served.js',
      },
    },
  ])
})

// Value: protects=the published-copy note also names a CDN address that only a same-origin script of the page holds; fails_when=the note is missing because only the entry page is scanned; no_claim=the wording of the note
test('the published-copy note names the CDN address found in a same-origin script', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context, {
    'main.js': 'import "https://unpkg.com/lib@1/dist/from-script.js"\n',
  })
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end('<script type="module" src="main.js"></script>')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  context.after(() => server.close())
  const { port } = server.address() as AddressInfo
  const recorded: Array<{ type: string; detail: unknown }> = []
  const run = await bareRun(
    {
      staticPageLibraryFolder: () => undefined,
      staticPagePackage: await repository.resolvePage(),
      definition: { configuration: { entryPath: '/' } },
      abort: new AbortController(),
      evidence: {
        record: (type: string, detail: unknown) =>
          recorded.push({ type, detail }),
      },
    },
    { fetch },
  )
  // Act
  await run.noteCdnImports!(`http://127.0.0.1:${port}`)
  // Assert
  assert.deepEqual(
    JSON.parse(JSON.stringify(recorded)).map(
      (entry: { detail: { url: string } }) => entry.detail.url,
    ),
    ['https://unpkg.com/lib@1/dist/from-script.js'],
  )
})

// Value: protects=the published-copy note names a CDN address that only the page's import map holds (in imports or a scopes entry); fails_when=import map targets are not scanned and the chat is not told the page loaded a published copy; why_new=Cycle 0105 hosted review (import map targets); seam=noteCdnImports with a served page; no_claim=the wording of the note
test('the published-copy note names the CDN address found only in the import map', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context)
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end(
      '<script type="importmap">{"imports":{"lib":"./local.js"},"scopes":{"/a/":{"lib":"https://unpkg.com/lib@1/dist/scoped.js"}}}</script><script type="module">import "lib"</script>',
    )
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  context.after(() => server.close())
  const { port } = server.address() as AddressInfo
  const recorded: Array<{ type: string; detail: unknown }> = []
  const run = await bareRun(
    {
      staticPageLibraryFolder: () => undefined,
      staticPagePackage: await repository.resolvePage(),
      definition: { configuration: { entryPath: '/' } },
      abort: new AbortController(),
      evidence: {
        record: (type: string, detail: unknown) =>
          recorded.push({ type, detail }),
      },
    },
    { fetch },
  )
  // Act
  await run.noteCdnImports!(`http://127.0.0.1:${port}`)
  // Assert
  assert.deepEqual(
    JSON.parse(JSON.stringify(recorded)).map(
      (entry: { detail: { url: string } }) => entry.detail.url,
    ),
    ['https://unpkg.com/lib@1/dist/scoped.js'],
  )
})

// Value: protects=the published-copy note never holds more than the page limit of a served answer; fails_when=an oversized served page is read whole and still yields a note; no_claim=the limit value
test('an oversized served page gives no published-copy note', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context)
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end(
      '<script src="https://unpkg.com/lib@1/dist/big.js"></script>' +
        ' '.repeat(2 * 1024 * 1024),
    )
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  context.after(() => server.close())
  const { port } = server.address() as AddressInfo
  const recorded: unknown[] = []
  const run = await bareRun(
    {
      staticPageLibraryFolder: () => undefined,
      staticPagePackage: await repository.resolvePage(),
      definition: { configuration: { entryPath: '/' } },
      abort: new AbortController(),
      evidence: { record: (...values: unknown[]) => recorded.push(values) },
    },
    { fetch },
  )
  // Act
  await run.noteCdnImports!(`http://127.0.0.1:${port}`)
  // Assert
  assert.deepEqual(recorded, [])
})
