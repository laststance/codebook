import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { STATIC_PAGE_ATTRIBUTION } from '../staticPageLibraryRoute'
import { CdnImportRedirect } from '../utils/cdnImportRedirect'
import { createBundleVerifier } from '../utils/createBundleVerifier'
import { findCdnPackageAddresses } from '../utils/findCdnAddresses'
import { matchCdnPackageUrl } from '../utils/matchCdnPackageUrl'
import { SingleBundleCache } from '../utils/readSingleServedBundle'
import { sealStaticPageLibraryStop } from '../utils/sealStaticPageLibraryStop'

import { FakePageSession } from './utils/fakePageSession'
import {
  createPackedLibrary,
  LIBRARY_BUILD,
  LIBRARY_MAP,
  LIBRARY_SOURCE,
  type PackedLibraryFixture,
} from './utils/packedLibraryFixture'

/** Starts a redirect for a package on a fake page session and returns what a test observes. */
async function startRedirect(
  library: Pick<PackedLibraryFixture, 'files'>,
  packageName = 'lib',
) {
  const session = new FakePageSession()
  const absent: string[] = []
  const redirect = new CdnImportRedirect({
    cdp: session.cdp,
    packageName,
    files: library.files,
    record: () => undefined,
    importMapKeys: ['mapped'],
    onPathAbsent: (path, cause) => absent.push(`${path}: ${cause}`),
  })
  await redirect.enable()
  return { session, redirect, absent }
}

/** Reads the one fulfillment a session received: its headers by name and its body text. */
function fulfillmentOf(session: FakePageSession) {
  const command = session.commands.find(
    (candidate) => candidate.method === 'Fetch.fulfillRequest',
  )
  const params = command?.params as {
    requestId: string
    responseCode: number
    responseHeaders: { name: string; value: string }[]
    body?: string
  }
  return {
    requestId: params.requestId,
    status: params.responseCode,
    headers: Object.fromEntries(
      params.responseHeaders.map((header) => [header.name, header.value]),
    ),
    // A redirect has no body.
    body: Buffer.from(params.body ?? '', 'base64').toString('utf8'),
  }
}

/** Decodes the inline map a served script ends with. */
function inlineMapOf(body: string): { sources: string[]; mappings: string } {
  const match =
    /sourceMappingURL=data:application\/json;base64,([^\s]+)\s*$/.exec(body)
  return JSON.parse(Buffer.from(match![1]!, 'base64').toString('utf8'))
}

// Value: protects=AC 4 a paused unpkg request for the declared package (a query on it, any version) is fulfilled with the packed build's bytes, its map inlined with the sources named by the checked-out file, JavaScript content type and open CORS; fails_when=the published copy is served, the map stays a reference, or the source keeps the packed path; no_claim=that js-debug binds a breakpoint in the served script (native check)
test('an unpkg request for the declared package is fulfilled with the packed build and its map inlined', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const { session } = await startRedirect(library)
  // Act
  session.pause('https://unpkg.com/lib@latest/dist/lib.mjs?x=1#frag', 'r1')
  await session.until((commands) =>
    commands.some((command) => command.method === 'Fetch.fulfillRequest'),
  )
  const served = fulfillmentOf(session)
  // Assert
  assert.equal(served.requestId, 'r1')
  assert.equal(served.status, 200)
  assert.equal(served.headers['Content-Type'], 'text/javascript; charset=utf-8')
  assert.equal(served.headers['Access-Control-Allow-Origin'], '*')
  assert.equal(
    served.body.startsWith(
      'export const a = 1\nexport const double = (x) => x * 2\n//# sourceMappingURL=data:application/json;base64,',
    ),
    true,
  )
  const map = inlineMapOf(served.body)
  assert.deepEqual(map.sources, [join(library.libraryRoot, 'src', 'a.ts')])
  assert.equal(map.mappings, 'AAAA;AACA')
})

// Value: protects=AC 4 a jsDelivr request for a scoped package name is matched literally and fulfilled, and the page's session is subscribed to the event before Fetch is enabled with a pattern for each CDN form; fails_when=a scoped name is not matched, Fetch.enable comes before JsDebug.subscribe, or a pattern is missing; no_claim=how js-debug forwards the event (native check)
test('a jsDelivr request for a scoped package is fulfilled, and the subscription precedes Fetch.enable with a pattern for each CDN', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const { session } = await startRedirect(library, '@scope/lib')
  // Act
  session.pause(
    'https://cdn.jsdelivr.net/npm/@scope/lib@1.2.3/dist/lib.mjs',
    'r2',
  )
  await session.until((commands) =>
    commands.some((command) => command.method === 'Fetch.fulfillRequest'),
  )
  // Assert
  assert.deepEqual(
    session.commands.map((command) => command.method),
    ['JsDebug.subscribe', 'Fetch.enable', 'Fetch.fulfillRequest'],
  )
  assert.deepEqual(session.commands[0]?.params, {
    events: ['Fetch.requestPaused'],
  })
  const { patterns } = session.commands[1]?.params as {
    patterns: { urlPattern: string }[]
  }
  for (const urlPattern of [
    'https://unpkg.com/*@scope/lib*',
    'https://cdn.jsdelivr.net/*@scope/lib*',
    'https://esm.sh/*@scope/lib*',
  ])
    assert.ok(patterns.some((pattern) => pattern.urlPattern === urlPattern))
  assert.equal(fulfillmentOf(session).requestId, 'r2')
})

// Value: protects=AC 4 a request for the build's map is answered with the packed copy's map unchanged as JSON; fails_when=the map is rewritten, or served as JavaScript; no_claim=the inlined copy a script carries
test('a request for the packed map is fulfilled unchanged as JSON', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const { session } = await startRedirect(library)
  // Act
  session.pause('https://unpkg.com/lib@1/dist/lib.mjs.map', 'r3')
  await session.until((commands) =>
    commands.some((command) => command.method === 'Fetch.fulfillRequest'),
  )
  const served = fulfillmentOf(session)
  // Assert
  assert.equal(served.body, LIBRARY_MAP)
  assert.equal(
    served.headers['Content-Type'],
    'application/json; charset=utf-8',
  )
})

// Value: protects=AC 4 a matching request for a path the packed build lacks, or one that climbs out of the packed folder, ends the run with the absent path reported and the request failed, never falling through to the published copy; fails_when=such a request is continued, fulfilled from outside the packed folder, or not reported; no_claim=the refusal text (restored by the run)
test('a request for an absent path or one leaving the packed folder is reported and failed, not continued', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const { session, absent } = await startRedirect(library)
  const failedRequestCount = (
    commands: ReadonlyArray<{ method: string }>,
  ): number =>
    commands.filter((command) => command.method === 'Fetch.failRequest').length
  // Act
  // Each request is answered before the next is paused: the two absence checks read the file system, so concurrent requests could report in either order.
  session.pause('https://unpkg.com/lib@1/dist/missing.mjs', 'r4')
  await session.until((commands) => failedRequestCount(commands) === 1)
  session.pause(
    'https://unpkg.com/lib@1/..%2f..%2f..%2fchecked-out%2fsrc%2fa.ts',
    'r5',
  )
  await session.until((commands) => failedRequestCount(commands) === 2)
  // Assert
  assert.deepEqual(absent, [
    'dist/missing.mjs: absent',
    '../../../checked-out/src/a.ts: absent',
  ])
  assert.deepEqual(
    session.commands
      .filter((command) => command.method === 'Fetch.failRequest')
      .map((command) => command.params),
    [
      { requestId: 'r4', errorReason: 'BlockedByClient' },
      { requestId: 'r5', errorReason: 'BlockedByClient' },
    ],
  )
  assert.equal(
    session.commands.some(
      (command) => command.method === 'Fetch.continueRequest',
    ),
    false,
  )
})

// Value: protects=AC 4 a remote request that is not a file of the declared package (another package, no version, another host, a POST) continues unchanged; fails_when=another package or host is intercepted or fulfilled; no_claim=requests the patterns never pause
test('requests that are not files of the declared package continue unchanged', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const { session } = await startRedirect(library)
  const urls = [
    'https://unpkg.com/other@1/dist/lib.mjs',
    'https://unpkg.com/library/dist/lib.mjs',
    'https://cdn.example.test/lib@1/dist/lib.mjs',
    'https://unpkg.com/lib@1/',
  ]
  // Act
  for (const [index, url] of urls.entries()) session.pause(url, `c${index}`)
  session.pause('https://unpkg.com/lib@1/dist/lib.mjs', 'post', 'POST')
  await session.until(
    (commands) =>
      commands.filter((command) => command.method === 'Fetch.continueRequest')
        .length === 5,
  )
  // Assert
  assert.deepEqual(
    session.commands
      .filter((command) => command.method === 'Fetch.continueRequest')
      .map((command) => command.params),
    [
      { requestId: 'c0' },
      { requestId: 'c1' },
      { requestId: 'c2' },
      { requestId: 'c3' },
      { requestId: 'post' },
    ],
  )
  assert.equal(
    session.commands.some(
      (command) => command.method === 'Fetch.fulfillRequest',
    ),
    false,
  )
})

// Value: protects=AC 4 Fetch.disable is sent when the run ends and again-safe, also after a request failed the run, and a request paused after the disable is let through unchanged so it never hangs; fails_when=interception stays on, a second disable sends again, or a late event is answered with anything but a continue; no_claim=a page session that already closed (the disable then fails quietly)
test('Fetch.disable is sent once when the run ends, also after a failed request, and a late event is only continued', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const { session, redirect } = await startRedirect(library)
  session.pause('https://unpkg.com/lib@1/dist/missing.mjs', 'r6')
  await session.until((commands) =>
    commands.some((command) => command.method === 'Fetch.failRequest'),
  )
  // Act
  await redirect.disable()
  await redirect.disable()
  session.pause('https://unpkg.com/lib@1/dist/lib.mjs', 'late')
  await session.until((commands) =>
    commands.some((command) => command.method === 'Fetch.continueRequest'),
  )
  // Assert
  assert.deepEqual(
    session.commands.map((command) => command.method),
    [
      'JsDebug.subscribe',
      'Fetch.enable',
      'Fetch.failRequest',
      'Fetch.disable',
      'Fetch.continueRequest',
    ],
  )
})

// Value: protects=AC 4 a request paused in the gap after disable() began (or when Fetch.disable throws) is continued, not left paused; fails_when=answer returns without answering once disabled; no_claim=that the browser then loads the published copy (native check)
test('a request paused after disable() gets Fetch.continueRequest with its own request id', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const { session, redirect } = await startRedirect(library)
  await redirect.disable()
  // Act
  session.pause('https://example.test/other.js', 'gap-1')
  await session.until((commands) =>
    commands.some((command) => command.method === 'Fetch.continueRequest'),
  )
  // Assert
  const continued = session.commands.find(
    (command) => command.method === 'Fetch.continueRequest',
  )
  assert.deepEqual(continued?.params, { requestId: 'gap-1' })
})

// Value: protects=AC 4 a page session that is gone when the run ends does not make the disable throw; fails_when=disable rejects on a closed session, which would skip the rest of the cleanup; no_claim=that interception ended (the page is gone)
test('disabling on a closed page session does not throw', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const { session, redirect } = await startRedirect(library)
  session.close()
  // Act
  const outcome = await redirect.disable().then(
    () => 'resolved',
    () => 'rejected',
  )
  // Assert
  assert.equal(outcome, 'resolved')
})

// Value: protects=a page's address of the library is recognized on every known CDN, with and without a version or a path, and no other package's is; fails_when=one CDN's form is not read, or `library` counts as `lib`; no_claim=that the CDN would answer the address
test('the address of a package is recognized on each CDN and in each form', () => {
  // Arrange
  const cases: [string, string, string | undefined][] = [
    ['https://unpkg.com/lib@1.0.0/a.js', 'lib', '1.0.0 a.js'],
    ['https://unpkg.com/lib/a.js', 'lib', 'none a.js'],
    ['https://unpkg.com/lib', 'lib', 'none '],
    ['https://unpkg.com/lib@1', 'lib', '1 '],
    [
      'https://unpkg.com/@s/lib@next/dist/a.mjs?q=1',
      '@s/lib',
      'next dist/a.mjs',
    ],
    ['https://cdn.jsdelivr.net/npm/lib@1/a.js', 'lib', '1 a.js'],
    ['https://cdn.jsdelivr.net/npm/lib/+esm', 'lib', 'none  module'],
    ['https://cdn.jsdelivr.net/npm/lib@2/utils/+esm', 'lib', '2 utils module'],
    ['https://esm.run/lib@2', 'lib', '2  module'],
    ['https://esm.sh/lib@2/utils?bundle', 'lib', '2 utils module'],
    ['https://esm.sh/*lib@2', 'lib', '2  module'],
    ['https://cdn.skypack.dev/@s/lib', '@s/lib', 'none  module'],
    [
      'https://ga.jspm.io/npm:lib@3.1.0/dist/a.js',
      'lib',
      '3.1.0 dist/a.js module',
    ],
    ['https://jspm.dev/npm:lib', 'lib', 'none  module'],
    [
      'https://cdnjs.cloudflare.com/ajax/libs/lib/4.2.0/lib.min.js',
      'lib',
      '4.2.0 lib.min.js',
    ],
    [
      'https://cdnjs.cloudflare.com/ajax/libs/lib.js/4.2.0/lib.min.js',
      'lib',
      '4.2.0 lib.min.js',
    ],
    ['https://cdn.jsdelivr.net/lib@1/a.js', 'lib', undefined],
    ['https://unpkg.com/lib@/a.js', 'lib', undefined],
    ['https://unpkg.com/lib@1/', 'lib', undefined],
    ['http://unpkg.com/lib@1/a.js', 'lib', undefined],
    ['https://unpkg.com/library@1/a.js', 'lib', undefined],
    ['https://unpkg.com/lib-extra', 'lib', undefined],
  ]
  // Act
  const results = cases.map(([url, name]) => {
    const request = matchCdnPackageUrl(url, name)
    return (
      request &&
      `${request.version ?? 'none'} ${request.path}${request.isModule ? ' module' : ''}`
    )
  })
  // Assert
  assert.deepEqual(
    results,
    cases.map(([, , expected]) => expected),
  )
})

// Value: protects=the address a CDN gives to a module it built itself means the entry of the package it was built from; fails_when=`es2022/core.mjs` is looked for as a file of the library, and the run ends with an advice that helps nobody; no_claim=the CDN's builds of a file that is no JavaScript
test("a CDN's own build path is read as the entry of the package it was built from", () => {
  // Arrange
  const cases: [string, string, string][] = [
    ['https://esm.sh/@acme/core@2.1.0/es2022/core.mjs', '@acme/core', ''],
    [
      'https://esm.sh/@acme/core@2.1.0/es2022/utils/dom.mjs',
      '@acme/core',
      'utils/dom',
    ],
    ['https://esm.sh/@acme/core@2.1.0/es2022/__core.mjs', '@acme/core', 'core'],
    [
      'https://esm.sh/lib@1.0.0/X-ZHJlYWN0/denonext/lib.development.bundle.mjs',
      'lib',
      '',
    ],
    ['https://esm.sh/lib@1.0.0/es2022/parts/de.js.mjs', 'lib', 'parts/de.js'],
    [
      'https://cdn.skypack.dev/-/lib@v1.0.0-hash/dist=es2019,mode=imports/optimized/lib/hooks.js',
      'lib',
      'hooks',
    ],
    [
      'https://cdn.skypack.dev/pin/@acme/core@v2.1.0-hash/mode=imports,min/optimized/@acme/core.js',
      '@acme/core',
      '',
    ],
    ['https://ga.jspm.io/npm:lib@1.0.0/dist/dev.lib.js', 'lib', 'dist/lib.js'],
    ['https://ga.jspm.io/npm:lib@1.0.0/dev.js', 'lib', 'dev.js'],
    ['https://unpkg.com/lib@1.0.0/es2022/lib.mjs', 'lib', 'es2022/lib.mjs'],
  ]
  // Act
  const paths = cases.map(([url, name]) => matchCdnPackageUrl(url, name)?.path)
  // Assert
  assert.deepEqual(
    paths,
    cases.map(([, , expected]) => expected),
  )
})

// Value: protects=only another copy of the library itself is reported as a second copy; fails_when=a package of a scope whose last part has the library's name counts as one; no_claim=a copy that is served without a version
test("a scoped package whose last part has the library's name is no second copy of it", () => {
  // Arrange
  const verdictOf = (url: string, packageName: string): string =>
    STATIC_PAGE_ATTRIBUTION.attribute(
      { url, isOwnedOrigin: () => false },
      {
        packedRoot: '/run/node_modules/core',
        privateFolder: '/run',
        packageName,
        libraryRoot: '/repo',
        isOtherCopyFile: () => false,
      },
    ).verdict.kind
  // Act
  const verdicts = [
    verdictOf('https://unpkg.com/@vue/core@14.0.0/index.js', 'core'),
    verdictOf('https://ga.jspm.io/npm:%40vue/core@14.0.0/index.js', 'core'),
    verdictOf('https://cdn.example.com/npm/core@1.0.0/index.js', 'core'),
    verdictOf('https://cdn.example.com/@vue/core@14.0.0/index.js', '@vue/core'),
  ]
  // Assert
  assert.deepEqual(verdicts, ['ignore', 'ignore', 'other-copy', 'other-copy'])
})

/** Asks the redirect for one address and says how it was answered: the address it leads to, the text served, or what the run was ended with. */
async function answerFor(
  library: Pick<PackedLibraryFixture, 'files'>,
  url: string,
): Promise<string> {
  const { session, absent } = await startRedirect(library)
  session.pause(url, 'r1')
  await session.until((commands) =>
    commands.some(({ method }) => /fulfill|failRequest/.test(method)),
  )
  if (absent[0] !== undefined) return absent[0]
  const { status, headers, body } = fulfillmentOf(session)
  return status === 302 ? `to ${headers.Location}` : `${status} ${body}`
}

// Value: protects=a page that leaves the choice of the file to the CDN gets the file the package declares for it, at an address from which the file's own relative imports lead into the package; fails_when=the packed build is said to lack the file, a module that imports a neighbour is served under the package's address, where `./chunk.mjs` leads out of it, or a classic script is sent to another address than the debugger then reports; no_claim=that a browser follows the redirect
test('an address without a file is answered with the file the package declares', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  await writeFile(
    join(library.packedRoot, 'package.json'),
    JSON.stringify({
      unpkg: './dist/lib.umd.js',
      exports: {
        '.': { types: './dist/lib.d.ts', import: './dist/split.mjs' },
        './parts/*': './dist/*.mjs',
      },
    }),
  )
  await writeFile(join(library.packedRoot, 'dist', 'lib.umd.js'), 'var lib\n')
  await writeFile(
    join(library.packedRoot, 'dist', 'split.mjs'),
    "import './lib.mjs'\n",
  )
  // Act
  const answers = await Promise.all(
    [
      'https://unpkg.com/lib',
      'https://esm.sh/lib@2',
      'https://esm.sh/lib@2/parts/split',
      'https://cdnjs.cloudflare.com/ajax/libs/lib/2.0.0/lib.umd.js',
      'https://cdn.jsdelivr.net/npm/lib@2/dist/lib.umd.js',
      'https://esm.sh/lib@2/es2022/parts/split.mjs',
      'https://esm.sh/lib@2/parts/none',
    ].map((url) => answerFor(library, url)),
  )
  // Assert
  assert.deepEqual(answers, [
    '200 var lib\n',
    'to https://esm.sh/lib@2/dist/split.mjs',
    'to https://esm.sh/lib@2/dist/split.mjs',
    '200 var lib\n',
    '200 var lib\n',
    'to https://esm.sh/lib@2/dist/split.mjs',
    'parts/none: absent',
  ])
})

// Value: protects=a packed module that imports another package by name, which a CDN would have rewritten, ends the run with that name instead of a page that silently does not start; fails_when=the module is served and the browser alone cannot follow the import, or a name the page's import map covers is refused; no_claim=dynamic imports
test('a packed module that imports by a name the page does not map is refused with that name', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const module = join(library.packedRoot, 'dist', 'needs.mjs')
  const covered = join(library.packedRoot, 'dist', 'covered.mjs')
  await writeFile(module, "import { h } from 'view'\n")
  await writeFile(
    covered,
    "/*\nimport { a } from 'example'\n*/\nimport { h } from 'mapped'\nimport './lib.mjs'\n",
  )
  // Act
  const refused = await answerFor(library, 'https://esm.sh/lib/dist/needs.mjs')
  const served = await answerFor(library, 'https://esm.sh/lib/dist/covered.mjs')
  // Assert
  assert.equal(refused, 'dist/needs.mjs (view): imports-by-name')
  assert.match(served, /^200 /)
})

/** Builds the library seal request of a stop in `src/a.ts` for a fixture. */
function libraryStopRequest(
  library: PackedLibraryFixture,
  text = LIBRARY_SOURCE,
) {
  return {
    request: {
      appRoot: library.libraryRoot,
      packageRootRelative: '.',
      packageRelativePath: 'src/a.ts',
      source: { path: 'src/a.ts', hash: sha256(text), line: 2, column: 1 },
      citationEndLine: 2,
      ownedOrigin: 'http://127.0.0.1:4310',
      signal: new AbortController().signal,
      cache: new SingleBundleCache(),
    },
    library: {
      packageName: 'lib',
      examplePackageRoot: 'examples/page',
      packedRoot: library.packedRoot,
      files: library.files,
      addresses: ['https://unpkg.com/lib@latest/dist/lib.mjs'],
      unreadScripts: [] as string[],
    },
  }
}

// Value: protects=AC 4 a stop in the library's checked-out src/ is sealed against the very text the redirect serves: the bundle is the served script, its map names the checked-out file, and a pause position maps to the declared line; fails_when=the sealed text differs from the served one, the source keeps the packed path, or the line does not map; no_claim=that js-debug binds the stop (native check)
test('a stop in the checked-out library source is sealed against the served build and its inline map', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const { request, library: input } = libraryStopRequest(library)
  const { session } = await startRedirect(library)
  session.pause('https://unpkg.com/lib@latest/dist/lib.mjs', 'seal')
  await session.until((commands) =>
    commands.some((command) => command.method === 'Fetch.fulfillRequest'),
  )
  const served = fulfillmentOf(session).body
  // Act
  const { bundle } = await sealStaticPageLibraryStop(request, input)
  const verifier = createBundleVerifier(bundle)
  // Assert
  assert.equal(bundle.javascript, served)
  assert.equal(bundle.scriptUrl, 'https://unpkg.com/lib@latest/dist/lib.mjs')
  assert.equal(bundle.sourcePath, join(library.libraryRoot, 'src', 'a.ts'))
  assert.equal(bundle.source, LIBRARY_SOURCE)
  assert.equal(verifier.originalLine({ lineNumber: 1, columnNumber: 0 }), 2)
})

// Value: protects=AC 4 a library file edited after the build is refused library-build-stale, and a stop in a file no served map names is refused library-not-in-build, both under STATIC_PAGE_SEAL_FAILED; fails_when=an edited or unmapped file is sealed; no_claim=the wording of the recovery
test('an edited library file is refused as stale and an unmapped one as not in the build', async (context) => {
  // Arrange
  const stale = await createPackedLibrary(context, {
    checkedOutSource: `${LIBRARY_SOURCE}// edited\n`,
  })
  const fresh = await createPackedLibrary(context)
  const staleInput = libraryStopRequest(stale, `${LIBRARY_SOURCE}// edited\n`)
  const unmapped = libraryStopRequest(fresh)
  await writeFile(
    join(fresh.libraryRoot, 'src', 'b.ts'),
    'export const b = 1\n',
  )
  unmapped.request.packageRelativePath = 'src/b.ts'
  unmapped.request.source = {
    path: 'src/b.ts',
    hash: sha256('export const b = 1\n'),
    line: 1,
    column: 1,
  }
  // Act
  const outcomes = await Promise.all(
    [staleInput, unmapped].map(({ request, library }) =>
      sealStaticPageLibraryStop(request, library).then(
        () => 'sealed',
        (error: unknown) =>
          error instanceof StudyError
            ? [error.code, error.details?.reason]
            : 'other',
      ),
    ),
  )
  // Assert
  assert.deepEqual(outcomes, [
    ['STATIC_PAGE_SEAL_FAILED', 'library-build-stale'],
    ['STATIC_PAGE_SEAL_FAILED', 'library-not-in-build'],
  ])
})

// Value: protects=AC 4 the packed files are read once and served identically to the redirect and the seal, and a map's source whose packed bytes differ from the checked-out file keeps the packed path (so a stale source is never claimed); fails_when=the redirect and the seal read different bytes, or an unequal source is renamed to the checked-out file; no_claim=the build step that makes the packed copy
test('a map source that differs from the checked-out file keeps the packed path', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context, {
    checkedOutSource: `${LIBRARY_SOURCE}// edited\n`,
  })
  // Act
  const first = await library.files.read('dist/lib.mjs')
  const second = await library.files.read('dist/lib.mjs')
  // Assert
  assert.equal(first, second)
  assert.deepEqual(first?.map?.sources, [
    join(library.packedRoot, 'src', 'a.ts'),
  ])
  assert.equal(first?.text?.endsWith('\n'), false)
  assert.equal(
    (await readFile(join(library.packedRoot, 'dist', 'lib.mjs'), 'utf8')) ===
      LIBRARY_BUILD,
    true,
  )
})

// Value: protects=a library stop is sealed when the page reaches the library only through an import map target (its module script says import 'lib'); fails_when=the CDN address is read from scripts only and the stop is refused library-not-in-build; why_new=Cycle 0105 hosted review (import map targets); seam=sealStaticPageLibraryStop with findCdnPackageImports; no_claim=that js-debug binds the stop
test('a stop in the library is sealed when the page imports it only through an import map', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const { request } = libraryStopRequest(library)
  const html = [
    '<script type="importmap">{"imports":{"lib":"https://unpkg.com/lib@latest/dist/lib.mjs"}}</script>',
    '<script type="module">import { a } from "lib"</script>',
  ].join('\n')
  // Act
  const { bundle } = await sealStaticPageLibraryStop(request, {
    packageName: 'lib',
    examplePackageRoot: 'examples/page',
    packedRoot: library.packedRoot,
    files: library.files,
    addresses: findCdnPackageAddresses(html, 'lib'),
    unreadScripts: [],
  })
  // Assert
  assert.equal(bundle.scriptUrl, 'https://unpkg.com/lib@latest/dist/lib.mjs')
  assert.equal(bundle.sourcePath, join(library.libraryRoot, 'src', 'a.ts'))
})
