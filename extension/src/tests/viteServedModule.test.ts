import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { REPOSITORY_JAVASCRIPT_LIMIT_BYTES } from '../constants'
import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { createBundleVerifier } from '../utils/createBundleVerifier'
import { isViteScriptOfModule } from '../utils/isViteScriptOfModule'
import { isViteServedCopyOfSource } from '../utils/isViteServedCopyOfSource'
import { readViteServedModule } from '../utils/readViteServedModule'
import { viteModuleUrl } from '../utils/viteModuleUrl'

import { removeTestFolder } from './utils/removeTestFolder'

const SOURCE = 'export const theme = "dark"\n'

type Route = {
  status?: number
  type?: string
  body?: string
  location?: string
}

/** Creates a package root holding `src/theme.ts` and a server that answers `routes` by path. */
async function startFixture(
  context: TestContext,
  routes: Record<string, Route>,
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-served-')))
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src/theme.ts'), SOURCE)
  const server = createServer((request, response) => {
    const route = routes[decodeURIComponent(request.url ?? '')]
    response.statusCode = route?.status ?? 404
    if (route?.location) response.setHeader('location', route.location)
    response.setHeader('content-type', route?.type ?? 'text/plain')
    response.end(route?.body ?? '')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  context.after(async () => {
    server.close()
    await removeTestFolder(root)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const origin = `http://127.0.0.1:${port}`
  const stop = {
    path: 'src/theme.ts',
    hash: sha256(SOURCE),
    line: 1,
    column: 1,
  }
  return { root, origin, stop }
}

/** A served module with an inline map that names `theme.ts` relative to the module directory. */
function servedModule(map: Record<string, unknown> | undefined): string {
  const code = 'export const theme = "dark";\n'
  if (!map) return code
  const encoded = Buffer.from(JSON.stringify(map)).toString('base64')
  return `${code}//# sourceMappingURL=data:application/json;base64,${encoded}\n`
}

const GOOD_MAP = {
  version: 3,
  sources: ['theme.ts'],
  sourcesContent: [SOURCE],
  names: [],
  mappings: 'AAAA',
}

/** Runs the seal and returns the refusal. */
async function refusalOf(promise: Promise<unknown>): Promise<StudyError> {
  const error: unknown = await promise.then(
    () => undefined,
    (cause: unknown) => cause,
  )
  assert.ok(error instanceof StudyError, `expected a StudyError, got ${error}`)
  return error
}

test('seals the served module unchanged and its map maps the declared line to the workspace file', async (context) => {
  // Arrange
  const body = servedModule(GOOD_MAP)
  const fixture = await startFixture(context, {
    '/src/theme.ts': { status: 200, type: 'text/javascript', body },
  })
  // Act
  const { bundle } = await readViteServedModule(
    fixture.root,
    fixture.origin,
    fixture.stop,
    new AbortController().signal,
    fixture.stop.path,
  )
  const verifier = createBundleVerifier(bundle)
  // Assert
  assert.equal(bundle.javascript, body)
  assert.equal(bundle.scriptUrl, `${fixture.origin}/src/theme.ts`)
  assert.equal(bundle.sourcePath, join(fixture.root, 'src/theme.ts'))
  assert.deepEqual(verifier.mappedPositions(1, 1).positions, [
    { line: 1, column: 1 },
  ])
})

test('seals a module whose map names the file by its absolute path, as Vite before 4.2 writes it', async (context) => {
  // Arrange
  const routes: Record<string, Route> = {}
  const fixture = await startFixture(context, routes)
  routes['/src/theme.ts'] = {
    status: 200,
    type: 'text/javascript',
    body: servedModule({
      ...GOOD_MAP,
      sources: [join(fixture.root, 'src/theme.ts')],
    }),
  }
  // Act
  const { bundle } = await readViteServedModule(
    fixture.root,
    fixture.origin,
    fixture.stop,
    new AbortController().signal,
    fixture.stop.path,
  )
  // Assert
  assert.deepEqual(JSON.parse(bundle.sourceMap).sources, [
    join(fixture.root, 'src/theme.ts'),
  ])
})

test('refuses a stop whose module is not served, naming the file, the line and the address', async (context) => {
  // Arrange
  const fixture = await startFixture(context, {})
  // Act
  const error = await refusalOf(
    readViteServedModule(
      fixture.root,
      fixture.origin,
      fixture.stop,
      new AbortController().signal,
      fixture.stop.path,
    ),
  )
  // Assert
  assert.equal(error.code, 'VITE_SEAL_FAILED')
  assert.match(
    error.message,
    new RegExp(
      `Declared stop src/theme\\.ts:1 cannot be sealed: ${fixture.origin.replaceAll('.', '\\.')}/src/theme\\.ts answered status 404`,
    ),
  )
})

test('refuses a redirect without following it and names the address', async (context) => {
  // Arrange
  const fixture = await startFixture(context, {
    '/src/theme.ts': { status: 302, location: 'http://127.0.0.1:1/elsewhere' },
  })
  // Act
  const error = await refusalOf(
    readViteServedModule(
      fixture.root,
      fixture.origin,
      fixture.stop,
      new AbortController().signal,
      fixture.stop.path,
    ),
  )
  // Assert
  assert.match(
    error.message,
    /\/src\/theme\.ts redirects \(status 302\) and Codebook follows no redirect/,
  )
})

test('refuses a module served as something other than JavaScript', async (context) => {
  // Arrange
  const fixture = await startFixture(context, {
    '/src/theme.ts': { status: 200, type: 'text/html', body: '<html>' },
  })
  // Act
  const error = await refusalOf(
    readViteServedModule(
      fixture.root,
      fixture.origin,
      fixture.stop,
      new AbortController().signal,
      fixture.stop.path,
    ),
  )
  // Assert
  assert.match(error.message, /is served as text\/html, not JavaScript/)
})

test('refuses a module without an inline map', async (context) => {
  // Arrange
  const fixture = await startFixture(context, {
    '/src/theme.ts': {
      status: 200,
      type: 'text/javascript',
      body: servedModule(undefined),
    },
  })
  // Act
  const error = await refusalOf(
    readViteServedModule(
      fixture.root,
      fixture.origin,
      fixture.stop,
      new AbortController().signal,
      fixture.stop.path,
    ),
  )
  // Assert
  assert.match(
    error.message,
    /has no inline source map that leads back to the file/,
  )
})

test('refuses a map that names another file or carries different source text', async (context) => {
  // Arrange
  const otherFile = await startFixture(context, {
    '/src/theme.ts': {
      status: 200,
      type: 'text/javascript',
      body: servedModule({ ...GOOD_MAP, sources: ['other.ts'] }),
    },
  })
  const otherText = await startFixture(context, {
    '/src/theme.ts': {
      status: 200,
      type: 'text/javascript',
      body: servedModule({ ...GOOD_MAP, sourcesContent: ['export {}\n'] }),
    },
  })
  // Act
  const named = await refusalOf(
    readViteServedModule(
      otherFile.root,
      otherFile.origin,
      otherFile.stop,
      new AbortController().signal,
      otherFile.stop.path,
    ),
  )
  const text = await refusalOf(
    readViteServedModule(
      otherText.root,
      otherText.origin,
      otherText.stop,
      new AbortController().signal,
      otherText.stop.path,
    ),
  )
  // Assert
  assert.match(named.message, /does not name the stop's file exactly once/)
  assert.match(text.message, /with source text that differs from the file/)
})

// Value: protects=a stop in a file a Vite plugin rewrote without a source map is refused with the plugin cause and a way out; fails_when=the refusal names only the text difference; why_new=the older case pins only the difference; seam=none; no_claim=serving such a stop
test('a stop in a plugin-rewritten module is refused naming the plugin cause and the way out', async (context) => {
  // Arrange
  const fixture = await startFixture(context, {
    '/src/theme.ts': {
      status: 200,
      type: 'text/javascript',
      body: servedModule({ ...GOOD_MAP, sourcesContent: ['export {}\n'] }),
    },
  })
  // Act
  const refusal = await refusalOf(
    readViteServedModule(
      fixture.root,
      fixture.origin,
      fixture.stop,
      new AbortController().signal,
      fixture.stop.path,
    ),
  )
  // Assert
  assert.match(
    refusal.message,
    /a Vite plugin rewrote this file without a source map/,
  )
  assert.match(
    refusal.message,
    /turn the plugin off with its own development switch/,
  )
  assert.match(
    refusal.message,
    /a file edited after the dev server transformed it gives the same result/,
  )
  assert.match(refusal.message, /save it unchanged and start again/)
  assert.doesNotMatch(
    refusal.message,
    /Move the stop to a JavaScript or TypeScript file/,
  )
})

test('refuses a body over the JavaScript byte limit', async (context) => {
  // Arrange
  const fixture = await startFixture(context, {
    '/src/theme.ts': {
      status: 200,
      type: 'text/javascript',
      body: 'a'.repeat(REPOSITORY_JAVASCRIPT_LIMIT_BYTES + 1),
    },
  })
  // Act
  const error = await refusalOf(
    readViteServedModule(
      fixture.root,
      fixture.origin,
      fixture.stop,
      new AbortController().signal,
      fixture.stop.path,
    ),
  )
  // Assert
  assert.match(error.message, /exceeds 33554432 bytes/)
})

// Protects from: a stop in a SvelteKit route file that cannot be sealed, because Vite answers 404 for an escaped "+", and one in a file such as [id].tsx whose module the page announces under another spelling.
test('maps stop files to the addresses a browser loads them at, with case and Windows-style input', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-url-')))
  context.after(() => removeTestFolder(root))
  const names = [
    'src/my file.tsx',
    'src/a#b.ts',
    'src/q?x.ts',
    'src/日本語.ts',
    'src/[id].tsx',
    'src/(app)/+page.svelte',
    'src/CamelCase.ts',
  ]
  await mkdir(join(root, 'src/(app)'), { recursive: true })
  for (const name of names) await writeFile(join(root, name), '')
  // Act
  const urls = await Promise.all(
    [...names, 'src\\CamelCase.ts'].map(
      async (name) =>
        (await viteModuleUrl(root, name, 'http://127.0.0.1:3010')).url,
    ),
  )
  // Assert
  assert.deepEqual(urls, [
    'http://127.0.0.1:3010/src/my%20file.tsx',
    'http://127.0.0.1:3010/src/a%23b.ts',
    'http://127.0.0.1:3010/src/q%3Fx.ts',
    'http://127.0.0.1:3010/src/%E6%97%A5%E6%9C%AC%E8%AA%9E.ts',
    'http://127.0.0.1:3010/src/[id].tsx',
    'http://127.0.0.1:3010/src/(app)/+page.svelte',
    'http://127.0.0.1:3010/src/CamelCase.ts',
    'http://127.0.0.1:3010/src/CamelCase.ts',
  ])
})

test('refuses stop files outside the root, in node_modules or of an unsupported extension', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-url-')))
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'codebook-out-')))
  context.after(async () => {
    await removeTestFolder(root)
    await removeTestFolder(outside)
  })
  await mkdir(join(root, 'node_modules/pkg'), { recursive: true })
  await writeFile(join(root, 'node_modules/pkg/index.js'), '')
  await writeFile(join(root, 'App.astro'), '')
  await writeFile(join(outside, 'secret.ts'), '')
  await symlink(join(outside, 'secret.ts'), join(root, 'linked.ts'))
  // Act
  const messages: string[] = []
  for (const name of ['linked.ts', 'node_modules/pkg/index.js', 'App.astro'])
    messages.push(
      await viteModuleUrl(root, name, 'http://127.0.0.1:3010').then(
        () => 'accepted',
        (error: Error) => error.message,
      ),
    )
  // Assert
  assert.match(messages[0]!, /linked\.ts resolves outside the package root/)
  assert.match(
    messages[1]!,
    /node_modules\/pkg\/index\.js is inside node_modules/,
  )
  assert.match(messages[2]!, /App\.astro has the extension \.astro/)
})

test('refuses a map that is not UTF-8 JSON with the coded seal failure instead of a raw parse error', async (context) => {
  // Arrange
  const notJson = Buffer.from('not json').toString('base64')
  const notUtf8 = Buffer.from([0xff, 0xfe, 0xfd]).toString('base64')
  const fixtures = await Promise.all(
    [notJson, notUtf8].map((encoded) =>
      startFixture(context, {
        '/src/theme.ts': {
          status: 200,
          type: 'text/javascript',
          body: `export const theme = "dark";\n//# sourceMappingURL=data:application/json;base64,${encoded}\n`,
        },
      }),
    ),
  )
  // Act
  const errors = await Promise.all(
    fixtures.map((fixture) =>
      refusalOf(
        readViteServedModule(
          fixture.root,
          fixture.origin,
          fixture.stop,
          new AbortController().signal,
          fixture.stop.path,
        ),
      ),
    ),
  )
  // Assert
  for (const error of errors) {
    assert.equal(error.code, 'VITE_SEAL_FAILED')
    assert.match(
      error.message,
      /the inline source map of http:\/\/127\.0\.0\.1:\d+\/src\/theme\.ts is not valid UTF-8 JSON/,
    )
  }
})

test('refuses a map source entry with a malformed percent escape with the coded seal failure', async (context) => {
  // Arrange
  const fixture = await startFixture(context, {
    '/src/theme.ts': {
      status: 200,
      type: 'text/javascript',
      body: servedModule({ ...GOOD_MAP, sources: ['theme.ts', '/%E0%A4%A'] }),
    },
  })
  // Act
  const error = await refusalOf(
    readViteServedModule(
      fixture.root,
      fixture.origin,
      fixture.stop,
      new AbortController().signal,
      fixture.stop.path,
    ),
  )
  // Assert
  assert.equal(error.code, 'VITE_SEAL_FAILED')
  assert.match(
    error.message,
    /has the source entry "\/%E0%A4%A", which is not a valid URL path/,
  )
})

// protects=an app stop whose served map has a source entry that is not a parseable URL ends with the coded seal refusal; fails_when=the raw TypeError of new URL reaches the caller; no_claim=a real Vite server (the module is a scripted text)
test('refuses a map source entry that is not a parseable URL with the coded seal failure', async (context) => {
  // Arrange
  const fixture = await startFixture(context, {
    '/src/theme.ts': {
      status: 200,
      type: 'text/javascript',
      body: servedModule({ ...GOOD_MAP, sources: ['theme.ts', 'http://'] }),
    },
  })
  // Act
  const error = await refusalOf(
    readViteServedModule(
      fixture.root,
      fixture.origin,
      fixture.stop,
      new AbortController().signal,
      fixture.stop.path,
    ),
  )
  // Assert
  assert.equal(error.code, 'VITE_SEAL_FAILED')
  assert.match(
    error.message,
    /has the source entry "http:\/\/", which is not a valid URL/,
  )
})

// protects=an app module whose map names only a /@fs/ file outside the package is not sealed as the stop file; fails_when=the /@fs/ branch makes an outside file count as the stop's file; no_claim=a real Vite server (the module is a scripted text)
test('refuses an app module whose map names only a /@fs/ file outside the package', async (context) => {
  // Arrange
  const fixture = await startFixture(context, {
    '/src/theme.ts': {
      status: 200,
      type: 'text/javascript',
      body: servedModule({
        ...GOOD_MAP,
        sources: ['/@fs/elsewhere/outside/theme.ts'],
      }),
    },
  })
  // Act
  const error = await refusalOf(
    readViteServedModule(
      fixture.root,
      fixture.origin,
      fixture.stop,
      new AbortController().signal,
      fixture.stop.path,
    ),
  )
  // Assert
  assert.equal(error.code, 'VITE_SEAL_FAILED')
  assert.match(error.message, /does not name the stop's file exactly once/)
})

test('matches an announced script to its sealed address on any loopback host and ignores the hot-update query', () => {
  // Arrange
  const sealed = 'http://127.0.0.1:3010/src/theme.ts'
  // Act
  const results = [
    isViteScriptOfModule(sealed, 'http://localhost:3010/src/theme.ts'),
    isViteScriptOfModule(sealed, 'http://localhost:3010/src/theme.ts?t=1730'),
    isViteScriptOfModule(sealed, 'http://[::1]:3010/src/theme.ts'),
    isViteScriptOfModule(sealed, 'http://localhost:3011/src/theme.ts'),
    isViteScriptOfModule(sealed, 'http://example.com:3010/src/theme.ts'),
    isViteScriptOfModule(sealed, 'http://localhost:3010/src/other.ts'),
    isViteScriptOfModule(sealed, ''),
  ]
  // Assert
  assert.deepEqual(results, [true, true, true, false, false, false, false])
})

// Value: protects=a script of a different Vite module (?raw, ?url) is never taken for the sealed stop module; fails_when=any query other than t and v is ignored; why_new=the old comparison dropped the whole query; seam=none; no_claim=which query forms Vite serves
test('does not match a script whose query names a different module than the sealed one', () => {
  // Arrange
  const sealed = 'http://127.0.0.1:3010/src/theme.ts'
  // Act
  const results = [
    isViteScriptOfModule(sealed, 'http://localhost:3010/src/theme.ts?raw'),
    isViteScriptOfModule(sealed, 'http://localhost:3010/src/theme.ts?url'),
    isViteScriptOfModule(
      sealed,
      'http://localhost:3010/src/theme.ts?t=1730&raw',
    ),
    isViteScriptOfModule(sealed, 'http://localhost:3010/src/theme.ts?v=abc123'),
    isViteScriptOfModule(
      sealed,
      'http://localhost:3010/src/theme.ts?v=abc&t=1730',
    ),
  ]
  // Assert
  assert.deepEqual(results, [false, false, false, true, true])
})

// Value: protects=the seal binds the JavaScript only to text the map proves; fails_when=a map without sourcesContent seals with the disk text substituted; why_new=absent retained text used to skip the check; seam=none; no_claim=maps with several sources
test('refuses a map that retains no source text instead of substituting the file text', async (context) => {
  // Arrange
  const { sourcesContent: _omitted, ...withoutText } = GOOD_MAP
  const absent = await startFixture(context, {
    '/src/theme.ts': {
      status: 200,
      type: 'text/javascript',
      body: servedModule(withoutText),
    },
  })
  const nulled = await startFixture(context, {
    '/src/theme.ts': {
      status: 200,
      type: 'text/javascript',
      body: servedModule({ ...GOOD_MAP, sourcesContent: [null] }),
    },
  })
  // Act
  const absentRefusal = await refusalOf(
    readViteServedModule(
      absent.root,
      absent.origin,
      absent.stop,
      new AbortController().signal,
      absent.stop.path,
    ),
  )
  const nullRefusal = await refusalOf(
    readViteServedModule(
      nulled.root,
      nulled.origin,
      nulled.stop,
      new AbortController().signal,
      nulled.stop.path,
    ),
  )
  // Assert
  assert.equal(absentRefusal.code, 'VITE_SEAL_FAILED')
  assert.equal(nullRefusal.code, 'VITE_SEAL_FAILED')
  assert.match(
    absentRefusal.message,
    /carries no source text for the stop's file/,
  )
  assert.match(nullRefusal.message, /src\/theme\.ts/)
})

// Protects from: the breakpoint of a server stop pausing the page, in a file with a server function that the page loads too, and failing the run as an unexpected stop.
test("a page script counts as the served copy of a file by the file's own address or its address outside the app", () => {
  // Arrange
  const paths = {
    inApp: 'src/routes/[id].tsx',
    inRepository: 'apps/web/src/routes/[id].tsx',
    appFolder: '/repo/apps/web',
    repositoryFolder: '/repo',
  }
  const shared = {
    ...paths,
    inApp: undefined,
    inRepository: 'packages/db/src/notes.ts',
  }
  // Act
  const answers = [
    isViteServedCopyOfSource(
      'http://localhost:5173/src/routes/[id].tsx?t=1',
      paths,
    ),
    isViteServedCopyOfSource(
      'http://localhost:5173/src/routes/%5Bid%5D.tsx',
      paths,
    ),
    isViteServedCopyOfSource(
      'http://localhost:5173/@fs/repo/packages/db/src/notes.ts',
      shared,
    ),
    isViteServedCopyOfSource('http://localhost:5173/src/routes/new.tsx', paths),
    isViteServedCopyOfSource(undefined, paths),
    // A script inside the page's own document is no copy of a file outside the app.
    isViteServedCopyOfSource('http://localhost:5173/', shared),
  ]
  // Assert
  assert.deepEqual(answers, [true, true, true, false, false, false])
})
