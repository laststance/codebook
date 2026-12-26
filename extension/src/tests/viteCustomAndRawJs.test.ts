import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import * as ts from 'typescript'

import { CONFIGURED_PROFILE } from '../configuredProfile'
import {
  VITE_CUSTOM_APP_TYPE_MINIMUM_API,
  VITE_ENTRY_PAGE_LIMIT_BYTES,
  VITE_LAUNCHER_MESSAGES,
} from '../constants'
import type {
  DevelopmentApp,
  DevelopmentServerStart,
} from '../developmentServerAdapter'
import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { assessViteSettings, type ViteFacts } from '../utils/assessViteSettings'
import { assessViteWorkspace } from '../utils/assessViteWorkspace'
import { createBundleVerifier } from '../utils/createBundleVerifier'
import { createViteLibraryModuleSource } from '../utils/createViteLibraryModuleSource'
import { hasOwnHmrListener } from '../utils/hasOwnHmrListener'
import { createCommentPositionChecker } from '../utils/isCommentPosition'
import { isHtmlContentType } from '../utils/isHtmlContentType'
import { isViteLauncherCommand } from '../utils/isViteLauncherCommand'
import { isViteScriptOfModule } from '../utils/isViteScriptOfModule'
import { launchViteDevelopmentServer } from '../utils/launchViteDevelopmentServer'
import { parseViteLauncherReport } from '../utils/parseViteLauncherReport'
import {
  normalizeServedMap,
  readViteServedModule,
} from '../utils/readViteServedModule'
import { sealViteLibraryStop } from '../utils/sealViteLibraryStop'
import { selectViteLibraryCandidate } from '../utils/selectViteLibraryCandidate'
import { verifyCustomHtmlEntry } from '../utils/verifyCustomHtmlEntry'
import { verifyViteServedSourceMatch } from '../utils/verifyViteServedSourceMatch'
import {
  isVerifiedIdentityMappings,
  stripTrailingInlineSourceMap,
} from '../utils/viteIdentitySourceMap'
import {
  lineIntersectsRange,
  verifyImportSpecifierRewrite,
} from '../utils/viteImportRewrite'
import { requestViteLibraryModules } from '../utils/viteLibraryModules'
import { viteModuleIdentityKey } from '../utils/viteModuleIdentityKey'
import { requestViteModuleTransformEvidence } from '../utils/viteModuleTransformEvidence'
import { createViteTransformObserver } from '../utils/viteTransformObserver'
import { viteHelp } from '../viteHelp'
import { viteLibraryRefusal } from '../viteLibraryRefusals'
import { viteRefusal } from '../viteRefusals'

import {
  createViteRepository,
  freePort,
  type StubViteBehavior,
} from './utils/createViteRepository'
import {
  leadsOtherLettersToOneFile,
  TELLS_LETTER_CASES_APART,
} from './utils/leadsOtherLettersToOneFile'
import { readBundledSkillFile } from './utils/readBundledSkillFile'
import { removeTestFolder } from './utils/removeTestFolder'

const LAUNCHER = join(__dirname, '..', 'viteLauncher.js')
const README_PATH = resolve(__dirname, '../../README.md')
const PROTOCOL_PATH = resolve(__dirname, '../../src/protocol.ts')

const SUPPORTED_FACTS: ViteFacts = {
  viteVersion: '8.4.4',
  root: '/repo',
  base: '/',
  cacheDir: '/repo/node_modules/.vite',
  port: 5173,
  https: false,
  host: '127.0.0.1',
  hmrOwnListener: false,
  wsOwnListener: false,
  middlewareMode: false,
  appType: 'spa',
}

/**
 * Encodes a signed integer as a single VLQ field for constructing exact synthetic source maps in tests.
 * @example encodeVlq(0) // => 'A'
 */
function encodeVlq(value: number): string {
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let vlq = value < 0 ? (-value << 1) + 1 : value << 1
  let output = ''
  do {
    let digit = vlq & 31
    vlq >>>= 5
    if (vlq > 0) digit |= 32
    output += alphabet[digit]
  } while (vlq > 0)
  return output
}

/**
 * Normalizes an absolute POSIX or Windows filesystem path to Vite's `/@fs/...` served URL path spelling.
 * @example viteFsUrlPath('/repo/src/a.js') // => '/@fs/repo/src/a.js'
 */
function viteFsUrlPath(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/')
  return normalized.startsWith('/') ? `/@fs${normalized}` : `/@fs/${normalized}`
}

/**
 * Builds a real 1:1 identity VLQ `mappings` string (with optional boundary columns per line) matching Vite's synthetic map format.
 * @example buildIdentityMappings(['const a = 1']) // => 'AAAA'
 */
function buildIdentityMappings(
  lines: readonly string[],
  boundaryColumns: readonly (readonly number[])[] = [],
): string {
  let prevSourceLine = 0
  let prevSourceColumn = 0
  return lines
    .map((line, lineIndex) => {
      const cols = boundaryColumns[lineIndex] ?? (line.length > 0 ? [0] : [])
      let prevGenColumn = 0
      const segments: string[] = []
      for (const col of cols) {
        segments.push(
          encodeVlq(col - prevGenColumn) +
            encodeVlq(0) +
            encodeVlq(lineIndex - prevSourceLine) +
            encodeVlq(col - prevSourceColumn),
        )
        prevGenColumn = col
        prevSourceLine = lineIndex
        prevSourceColumn = col
      }
      return segments.join(',')
    })
    .join(';')
}

/** Parses JavaScript text with TypeScript's real JS parser and projects ESM module specifier nodes into the ESTree shape returned by Vite's `this.parse`. */
function parseEstreeJs(code: string): unknown {
  const sourceFile = ts.createSourceFile(
    'module.js',
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  )
  const projectSpecifier = (node: ts.Expression): Record<string, unknown> => {
    const start = node.getStart(sourceFile)
    const end = node.getEnd()
    if (ts.isStringLiteral(node))
      return { type: 'Literal', value: node.text, start, end }
    if (ts.isNoSubstitutionTemplateLiteral(node)) {
      return {
        type: 'TemplateLiteral',
        expressions: [],
        quasis: [{ value: { cooked: node.text } }],
        start,
        end,
      }
    }
    if (ts.isTemplateExpression(node)) {
      return {
        type: 'TemplateLiteral',
        expressions: node.templateSpans.map(() => ({ type: 'Identifier' })),
        quasis: [{ value: { cooked: node.head.text } }],
        start,
        end,
      }
    }
    return { type: 'Identifier', start, end }
  }
  const body: unknown[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      body.push({
        type: 'ImportDeclaration',
        source: projectSpecifier(node.moduleSpecifier),
      })
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      body.push({
        type: node.exportClause
          ? 'ExportNamedDeclaration'
          : 'ExportAllDeclaration',
        source: projectSpecifier(node.moduleSpecifier),
      })
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1
    ) {
      body.push({
        type: 'ImportExpression',
        source: projectSpecifier(node.arguments[0]!),
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return { type: 'Program', body }
}

/** Wraps JavaScript body and a map object into Vite's exact inline base64 data-URL served module format. */
function inlineMappedJs(body: string, map: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(map), 'utf8').toString('base64')
  return `${body}\n//# sourceMappingURL=data:application/json;base64,${encoded}`
}

/** Starts a tiny loopback HTTP server answering with a configurable response for readiness / HTML entry tests. */
async function startHttpFixture(
  context: TestContext,
  handler: (
    url: string,
    accept: string | undefined,
  ) => {
    status: number
    contentType?: string
    location?: string
    body: string
  },
): Promise<{ origin: string; seenAccept: (string | undefined)[] }> {
  const seenAccept: (string | undefined)[] = []
  const server = createServer((request, response) => {
    seenAccept.push(request.headers.accept)
    const reply = handler(request.url ?? '/', request.headers.accept)
    response.statusCode = reply.status
    if (reply.contentType !== undefined)
      response.setHeader('content-type', reply.contentType)
    if (reply.location !== undefined)
      response.setHeader('location', reply.location)
    response.end(reply.body)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  context.after(() => {
    server.close()
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { origin: `http://127.0.0.1:${port}`, seenAccept }
}

/** Launches the compiled Vite launcher against a stub Vite repository with optional custom `entryPath` and `.env` file contents. */
async function launchStubVite(
  context: TestContext,
  behavior: StubViteBehavior,
  entryPath = '/',
  envFile?: string,
) {
  const repository = await createViteRepository(context)
  if (envFile !== undefined)
    await writeFile(join(repository.root, '.env'), envFile)
  await repository.behave(behavior)
  const controller = new AbortController()
  let app: DevelopmentApp | undefined
  const request: DevelopmentServerStart = {
    workspace: repository.root,
    entryPath,
    node: process.execPath,
    record: () => {},
    inspectServer: false,
    signal: controller.signal,
    alive: () => controller.signal.throwIfAborted(),
    assertPortFree: async () => {},
    onDeclaredPort: () => {},
    onApp: (value) => {
      app = value
    },
    onStep: () => {},
  }
  context.after(async () => {
    await app?.close()
  })
  const workspaceInfo = await assessViteWorkspace(
    repository.root,
    process.execPath,
    controller.signal,
  )
  const started = launchViteDevelopmentServer(request, workspaceInfo, LAUNCHER)
  return { repository, controller, started, app: () => app }
}

// ============================================================================
// 1. Standalone appType: "custom" settings, getter-safe HMR & HTML readiness
// ============================================================================

test('assessViteSettings allows spa, mpa and standalone custom appType, while refusing unknown appType and every middlewareMode', async () => {
  // Act
  const spa = await assessViteSettings(
    { ...SUPPORTED_FACTS, appType: 'spa' },
    '/repo',
  )
  const mpa = await assessViteSettings(
    { ...SUPPORTED_FACTS, appType: 'mpa' },
    '/repo',
  )
  const custom = await assessViteSettings(
    { ...SUPPORTED_FACTS, appType: 'custom' },
    '/repo',
  )
  const unknown = await assessViteSettings(
    { ...SUPPORTED_FACTS, appType: 'ssr-only' },
    '/repo',
  )
  const customMiddleware = await assessViteSettings(
    { ...SUPPORTED_FACTS, appType: 'custom', middlewareMode: true },
    '/repo',
  )
  const spaMiddleware = await assessViteSettings(
    { ...SUPPORTED_FACTS, appType: 'spa', middlewareMode: true },
    '/repo',
  )

  // Assert
  assert.deepEqual(spa, [])
  assert.deepEqual(mpa, [])
  assert.deepEqual(custom, [])
  assert.deepEqual(unknown, ['appType is "ssr-only"'])
  assert.deepEqual(customMiddleware, ['server.middlewareMode is true'])
  assert.deepEqual(spaMiddleware, ['server.middlewareMode is true'])
})

test('hasOwnHmrListener reads only port, host and server without invoking unrelated getters', () => {
  // Arrange
  let overlayGetterCalled = false
  const hmrWithThrowingOverlay = Object.defineProperty(
    { port: undefined, host: undefined, server: undefined },
    'overlay',
    {
      enumerable: true,
      get() {
        overlayGetterCalled = true
        throw new Error('unrelated getter must not run')
      },
    },
  )
  const hmrWithPortGetter = Object.defineProperty({}, 'port', {
    enumerable: true,
    get: () => 24678,
  })

  // Act
  const safeResult = hasOwnHmrListener(hmrWithThrowingOverlay)
  const portResult = hasOwnHmrListener(hmrWithPortGetter)

  // Assert
  assert.equal(overlayGetterCalled, false)
  assert.equal(safeResult, false)
  assert.equal(portResult, true)
})

test('isHtmlContentType matches text/html media types with parameters and rejects non-HTML types', () => {
  // Act / Assert
  assert.equal(isHtmlContentType('text/html'), true)
  assert.equal(isHtmlContentType('TEXT/HTML; charset=utf-8'), true)
  assert.equal(isHtmlContentType(' text/html ; charset=UTF-8 '), true)
  assert.equal(isHtmlContentType(null), false)
  assert.equal(isHtmlContentType(''), false)
  assert.equal(isHtmlContentType('application/json'), false)
  assert.equal(isHtmlContentType('text/plain; charset=utf-8'), false)
  assert.equal(isHtmlContentType('text/html-snippet'), false)
  assert.equal(isHtmlContentType('text/html, application/json'), false)
  assert.equal(
    isHtmlContentType('text/html; charset=utf-8, application/json'),
    false,
  )
})

test('verifyCustomHtmlEntry accepts HTTP 200 text/html with non-empty body and sends Accept: text/html', async (context) => {
  // Arrange
  const fixture = await startHttpFixture(context, () => ({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: '<!doctype html><html><body><div id="root"></div></body></html>',
  }))

  // Act
  await verifyCustomHtmlEntry(fixture.origin, '/', new AbortController().signal)

  // Assert
  assert.deepEqual(fixture.seenAccept, ['text/html'])
})

test('verifyCustomHtmlEntry refuses redirects, non-200 status, non-HTML media type, missing content-type, empty body, and oversized body', async (context) => {
  // Arrange
  const cases: Array<{
    name: string
    reply: {
      status: number
      contentType?: string
      location?: string
      body: string
    }
    pattern: RegExp
    expectedStatus?: number
  }> = [
    {
      name: 'redirect 302',
      reply: {
        status: 302,
        contentType: 'text/html',
        location: '/login',
        body: 'redirecting',
      },
      pattern: /redirected with status 302/,
      expectedStatus: 302,
    },
    {
      name: 'status 204',
      reply: { status: 204, contentType: 'text/html', body: '' },
      pattern: /answered HTTP 204, not HTTP 200/,
      expectedStatus: 204,
    },
    {
      name: 'status 404',
      reply: {
        status: 404,
        contentType: 'text/html',
        body: '<h1>Not found</h1>',
      },
      pattern: /answered HTTP 404, not HTTP 200/,
      expectedStatus: 404,
    },
    {
      name: 'status 500',
      reply: { status: 500, contentType: 'text/html', body: 'error' },
      pattern: /answered HTTP 500, not HTTP 200/,
      expectedStatus: 500,
    },
    {
      name: 'application/json',
      reply: {
        status: 200,
        contentType: 'application/json',
        body: '{"ok":true}',
      },
      pattern: /content-type was application\/json, not text\/html/,
      expectedStatus: 200,
    },
    {
      name: 'missing content-type',
      reply: { status: 200, body: '<html></html>' },
      pattern: /content-type was missing, not text\/html/,
      expectedStatus: 200,
    },
    {
      name: 'empty whitespace body',
      reply: { status: 200, contentType: 'text/html', body: '   \n\t  ' },
      pattern: /HTML response body is empty/,
      expectedStatus: 200,
    },
    {
      name: 'oversized HTML body',
      reply: {
        status: 200,
        contentType: 'text/html',
        body: 'a'.repeat(VITE_ENTRY_PAGE_LIMIT_BYTES + 16),
      },
      pattern: /HTML response exceeds/,
      expectedStatus: 200,
    },
  ]

  for (const item of cases) {
    const fixture = await startHttpFixture(context, () => item.reply)
    // Act
    const error = await verifyCustomHtmlEntry(
      fixture.origin,
      '/app',
      new AbortController().signal,
    ).then(
      () => undefined,
      (failure: unknown) => failure,
    )
    // Assert
    assert.ok(
      error instanceof StudyError,
      `expected StudyError for ${item.name}`,
    )
    assert.equal(error.code, 'VITE_UNSUPPORTED', item.name)
    assert.match(error.message, item.pattern, item.name)
    assert.match(
      error.describe().recovery,
      /started the owned Vite server and schedules stopping it/,
      item.name,
    )
    assert.deepEqual(error.details, {
      reason: 'custom-app-not-html',
      entryPath: '/app',
      ...(item.expectedStatus === undefined
        ? {}
        : { status: item.expectedStatus }),
      sideEffects: 'unknown',
    })
  }
})

test('launchViteDevelopmentServer accepts standalone appType custom on non-root entryPath, refuses non-HTML without changing spa readiness, and masks secret headers', async (context) => {
  // Arrange
  const okPort = await freePort()
  const okLaunch = await launchStubVite(
    context,
    {
      port: okPort,
      config: { appType: 'custom' },
      entryResponse: {
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><script type="module" src="/src/main.tsx"></script>',
      },
    },
    '/app',
  )
  const badPort = await freePort()
  const badLaunch = await launchStubVite(
    context,
    {
      port: badPort,
      config: { appType: 'custom' },
      entryResponse: {
        status: 200,
        contentType: 'application/json; marker=maskedenvheadervalue123',
        body: '{"status":"api-only"}',
      },
    },
    '/app',
    'DEMO_HEADER_MARKER=maskedenvheadervalue123\n',
  )
  const spaPort = await freePort()
  const spaLaunch = await launchStubVite(context, {
    port: spaPort,
    config: { appType: 'spa' },
    entryResponse: {
      status: 200,
      contentType: 'application/json',
      body: '{"ok":true}',
    },
  })

  // Act
  const startedOk = await okLaunch.started
  const readyOrigin = await startedOk.app.ready(
    okLaunch.controller.signal,
    '/app',
  )
  const startedSpa = await spaLaunch.started
  const spaOrigin = await startedSpa.app.ready(spaLaunch.controller.signal, '/')
  const startedBad = await badLaunch.started
  const badError = await startedBad.app
    .ready(badLaunch.controller.signal, '/app')
    .then(
      () => undefined,
      (failure: unknown) => failure,
    )

  // Assert: verifyCustomHtmlEntry fails with custom-app-not-html on non-root entryPath; SPA readiness is unaffected
  assert.equal(readyOrigin, `http://127.0.0.1:${okPort}`)
  assert.equal(spaOrigin, `http://127.0.0.1:${spaPort}`)
  assert.equal(startedOk.customAppType, true)
  assert.equal(startedSpa.customAppType, false)
  assert.ok(badError instanceof StudyError)
  assert.equal(badError.code, 'VITE_UNSUPPORTED')
  assert.equal(badError.message.includes('maskedenvheadervalue123'), false)
  assert.match(badError.message, /\[masked\]/)
  assert.deepEqual(badError.details, {
    reason: 'custom-app-not-html',
    entryPath: '/app',
    status: 200,
    sideEffects: 'unknown',
  })
  assert.match(
    badError.describe().recovery,
    /started the owned Vite server and schedules stopping it/,
  )
  // After run cleanup closes the owned app, the listener port is released.
  await startedBad.app.close()
  await assert.rejects(fetch(`http://127.0.0.1:${badPort}/`))
})

test('verifyCustomHtmlEntry masks secrets in Content-Type, reports invalid UTF-8 cleanly, and does not misclassify mid-body abort as invalid UTF-8', async (context) => {
  // Arrange
  const secretFixture = await startHttpFixture(context, () => ({
    status: 200,
    contentType: 'application/x-mysecretvalue',
    body: '{}',
  }))
  const maskedError = await verifyCustomHtmlEntry(
    secretFixture.origin,
    '/',
    new AbortController().signal,
    (text) => text.replaceAll('mysecretvalue', '[masked]'),
  ).then(
    () => undefined,
    (failure: unknown) => failure,
  )

  const invalidUtf8Server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(Buffer.from([0xff, 0xfe]))
  })
  await new Promise<void>((done) =>
    invalidUtf8Server.listen(0, '127.0.0.1', done),
  )
  context.after(() => {
    invalidUtf8Server.closeAllConnections()
    invalidUtf8Server.close()
  })
  const utf8Addr = invalidUtf8Server.address()
  const utf8Port = typeof utf8Addr === 'object' && utf8Addr ? utf8Addr.port : 0

  const abortController = new AbortController()
  const stallServer = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.write('<!doctype html><html>', () => {
      setImmediate(() => abortController.abort(new Error('cancelled')))
    })
  })
  await new Promise<void>((done) => stallServer.listen(0, '127.0.0.1', done))
  context.after(() => {
    stallServer.closeAllConnections()
    stallServer.close()
  })
  const stallAddress = stallServer.address()
  const stallPort =
    typeof stallAddress === 'object' && stallAddress ? stallAddress.port : 0

  // Act
  const utf8Error = await verifyCustomHtmlEntry(
    `http://127.0.0.1:${utf8Port}`,
    '/',
    new AbortController().signal,
  ).then(
    () => undefined,
    (failure: unknown) => failure,
  )
  const abortError = await verifyCustomHtmlEntry(
    `http://127.0.0.1:${stallPort}`,
    '/',
    abortController.signal,
  ).then(
    () => undefined,
    (failure: unknown) => failure,
  )

  // Assert
  assert.ok(maskedError instanceof StudyError)
  assert.equal(maskedError.message.includes('mysecretvalue'), false)
  assert.match(maskedError.message, /\[masked\]/)
  assert.ok(utf8Error instanceof StudyError)
  assert.equal(utf8Error.code, 'VITE_UNSUPPORTED')
  assert.match(utf8Error.message, /not valid UTF-8/)
  assert.deepEqual(utf8Error.details, {
    reason: 'custom-app-not-html',
    entryPath: '/',
    status: 200,
    sideEffects: 'unknown',
  })
  assert.ok(abortError instanceof Error)
  assert.equal(abortError instanceof StudyError, false)
})

test('createViteLibraryModuleSource refuses non-HTML or non-200 entry page responses during library walk', async (context) => {
  // Arrange
  const jsonFixture = await startHttpFixture(context, () => ({
    status: 200,
    contentType: 'application/json',
    body: '{"not":"html"}',
  }))
  const notFoundFixture = await startHttpFixture(context, () => ({
    status: 404,
    contentType: 'text/html',
    body: '<h1>missing</h1>',
  }))
  const jsonSource = createViteLibraryModuleSource({
    ownedOrigin: jsonFixture.origin,
    entryPath: '/',
    libraryRealFolder: '/repo/packages/core',
    requestWalk: async () => ({ modules: [], optimizedLibrary: false }),
    signal: new AbortController().signal,
  })
  const notFoundSource = createViteLibraryModuleSource({
    ownedOrigin: notFoundFixture.origin,
    entryPath: '/',
    libraryRealFolder: '/repo/packages/core',
    requestWalk: async () => ({ modules: [], optimizedLibrary: false }),
    signal: new AbortController().signal,
  })

  // Act / Assert
  await assert.rejects(
    jsonSource.list(),
    /content-type was application\/json, not text\/html/,
  )
  await assert.rejects(notFoundSource.list(), /answered status 404/)
})

// ============================================================================
// 2. Synthetic identity source maps & directive stripping
// ============================================================================

test('stripTrailingInlineSourceMap removes only the exact final newline and inline directive without trimming code whitespace', () => {
  // Arrange
  const bodyWithTrailingSpaces = 'const a = 1   \n\n'
  const directive = '//# sourceMappingURL=data:application/json;base64,e30='
  const valid = `${bodyWithTrailingSpaces}\n${directive}`
  const withTrailingText = `${valid}\nconsole.log(2)`
  const withoutNewline = `const a = 1${directive}`

  // Act / Assert
  assert.equal(stripTrailingInlineSourceMap(valid), bodyWithTrailingSpaces)
  assert.equal(stripTrailingInlineSourceMap(withTrailingText), undefined)
  assert.equal(stripTrailingInlineSourceMap(withoutNewline), undefined)
  assert.equal(stripTrailingInlineSourceMap('const a = 1\n'), undefined)
})

test('isVerifiedIdentityMappings accepts exact 1:1 identity maps and rejects shifted, non-zero source, unmapped, out-of-bounds, and U+2028/U+2029 inputs', () => {
  // Arrange
  const code =
    "import { a } from '/@fs/repo/dep.js';\nexport const b = a + 1;\n"
  const lines = code.split('\n')
  const validBoundary = buildIdentityMappings(lines, [
    [0, 7, 18],
    [0, 13, 17],
  ])
  // Shifted original column (generated col 0 -> original col 1)
  const shiftedCol = 'AAAC;AACA'
  // Shifted original line (generated line 0 -> original line 1)
  const shiftedLine = 'AACA;AACA'
  // Non-zero source index (sourceIndex = 1)
  const wrongSourceIndex = 'ACAA;AACA'
  // Unmapped 1-field segment
  const unmappedSegment = 'A;AACA'
  // Non-monotonic column on line 0 (col 5 then col 2)
  const nonMonotonic = `${encodeVlq(5)}${encodeVlq(0)}${encodeVlq(0)}${encodeVlq(5)},${encodeVlq(-3)}${encodeVlq(0)}${encodeVlq(0)}${encodeVlq(-3)}`
  // Out-of-bounds column on line 0 (col 999 > line length)
  const outOfBounds = `${encodeVlq(999)}${encodeVlq(0)}${encodeVlq(0)}${encodeVlq(999)}`

  // Act / Assert
  assert.equal(isVerifiedIdentityMappings(validBoundary, code), true)
  assert.equal(isVerifiedIdentityMappings(shiftedCol, code), false)
  assert.equal(isVerifiedIdentityMappings(shiftedLine, code), false)
  assert.equal(isVerifiedIdentityMappings(wrongSourceIndex, code), false)
  assert.equal(isVerifiedIdentityMappings(unmappedSegment, code), false)
  assert.equal(isVerifiedIdentityMappings(nonMonotonic, code), false)
  assert.equal(isVerifiedIdentityMappings(outOfBounds, code), false)
  assert.equal(
    isVerifiedIdentityMappings(validBoundary, 'const a = 1\u2028const b = 2'),
    false,
  )
  assert.equal(
    isVerifiedIdentityMappings(validBoundary, 'const a = 1\u2029const b = 2'),
    false,
  )
  assert.equal(isVerifiedIdentityMappings('', code), false)
})

// ============================================================================
// 3. ESTree AST import-specifier rewrite verification & transform observer
// ============================================================================

test('verifyImportSpecifierRewrite accepts static import, re-export, export-all, dynamic import with comment, static template and CRLF, returning exact changed lines', () => {
  // Arrange
  const pre = [
    '// header',
    "import { a } from './dep.js';",
    "export { a } from './dep.js';",
    "export * from '#client/constants';",
    'export async function load() {',
    "  const m = await import(/* @vite-ignore */ './lazy.js');",
    '  const t = await import(`./tpl.js`);',
    '  return [a, m, t];',
    '}',
    '',
  ].join('\r\n')
  const post = [
    '// header',
    'import { a } from "/@fs/repo/packages/svelte/src/dep.js";',
    'export { a } from "/@fs/repo/packages/svelte/src/dep.js";',
    'export * from "/@fs/repo/packages/svelte/src/constants.js";',
    'export async function load() {',
    '  const m = await import(/* @vite-ignore */ "/@fs/repo/packages/svelte/src/lazy.js");',
    '  const t = await import("/@fs/repo/packages/svelte/src/tpl.js");',
    '  return [a, m, t];',
    '}',
    '',
  ].join('\r\n')

  // Act
  const result = verifyImportSpecifierRewrite(pre, post, parseEstreeJs)

  // Assert
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.preHash, sha256(pre))
    assert.equal(result.postHash, sha256(post))
    assert.deepEqual(result.changedLines, [2, 3, 4, 6, 7])
  }
  assert.equal(lineIntersectsRange([2, 3, 7], 5, 6), false)
  assert.equal(lineIntersectsRange([2, 3, 7], 5, 7), true)
})

test('verifyImportSpecifierRewrite rejects member-call import, computed import, stripped attributes, HMR injection, logic edits, multiline specifiers, and non-root-relative targets', () => {
  // Arrange
  const adversarialPairs: Array<[string, string, string]> = [
    [
      'member call catalog. import',
      "const x = catalog. import('book');\n",
      "const x = catalog. import('/evil');\n",
    ],
    [
      'member call with comment catalog./*label*/import',
      "const x = catalog./*label*/import('book');\n",
      "const x = catalog./*label*/import('/evil');\n",
    ],
    [
      'computed dynamic import(expr)',
      'const x = import(target);\n',
      'const x = import("/src/a.js");\n',
    ],
    [
      'template with substitution',
      'const x = import(`./${name}.js`);\n',
      'const x = import("/src/a.js");\n',
    ],
    [
      'stripped import attribute',
      "import data from './data.json' with { type: 'json' };\n",
      'import data from "/src/data.json";\n',
    ],
    [
      'injected import.meta.hot footer',
      "import { a } from './a.js';\nexport const b = a;\n",
      'import { a } from "/src/a.js";\nexport const b = a;\nimport.meta.hot.accept();\n',
    ],
    [
      'non-specifier logic edit',
      "import { a } from './a.js';\nexport const b = a + 1;\n",
      'import { a } from "/src/a.js";\nexport const b = a + 2;\n',
    ],
    [
      'protocol-relative rewritten target',
      "import { a } from './a.js';\n",
      'import { a } from "//evil.example/a.js";\n',
    ],
    [
      'relative rewritten target',
      "import { a } from './a.js';\n",
      'import { a } from "./b.js";\n',
    ],
    [
      'multiline template specifier',
      'const x = import(`./a\n.js`);\n',
      'const x = import("/src/a.js");\n',
    ],
  ]

  // Act / Assert
  for (const [label, pre, post] of adversarialPairs) {
    const result = verifyImportSpecifierRewrite(pre, post, parseEstreeJs)
    assert.equal(result.ok, false, `must reject ${label}`)
  }
})

test('createViteTransformObserver verifies clean core post-plugin chain and rejects extra post plugins, wrong realpath, and meaning-changing queries', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vite-obs-')))
  context.after(() => removeTestFolder(root))
  const eventsPath = join(root, 'events.js')
  const distPath = join(root, 'dist.js')
  const preCode =
    "import { a } from './dep.js';\nexport const run = () => a + 1;\n"
  const postCode =
    'import { a } from "/@fs/repo/dep.js";\nexport const run = () => a + 1;\n'
  await writeFile(eventsPath, preCode)
  await writeFile(distPath, postCode)

  const observer = createViteTransformObserver()
  observer.plugin.configResolved({
    plugins: [
      { name: 'vite:esbuild' },
      observer.plugin,
      { name: 'vite:client-inject' },
      { name: 'vite:css-analysis' },
      { name: 'vite:import-analysis' },
    ],
  })
  observer.plugin.transform.call(
    { environment: { name: 'client' }, parse: parseEstreeJs },
    preCode,
    eventsPath,
  )

  const graph = {
    urlToModuleMap: new Map([
      [
        `/@fs${eventsPath}`,
        {
          id: eventsPath,
          file: eventsPath,
          transformResult: { code: postCode },
        },
      ],
      [
        `/@fs${eventsPath}?raw`,
        {
          id: `${eventsPath}?raw`,
          file: eventsPath,
          transformResult: { code: postCode },
        },
      ],
      [
        `/@fs${distPath}`,
        { id: distPath, file: distPath, transformResult: { code: postCode } },
      ],
    ]),
  }

  // Act
  const verified = observer.verifyModuleTransform(graph, {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
    requestId: 1,
    modulePath: `/@fs${eventsPath}?v=abc`,
    expectedRealPath: eventsPath,
    expectedPreHash: sha256(preCode),
    expectedPostHash: sha256(postCode),
  })
  const rawQueryRejected = observer.verifyModuleTransform(graph, {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
    requestId: 2,
    modulePath: `/@fs${eventsPath}?raw`,
    expectedRealPath: eventsPath,
    expectedPreHash: sha256(preCode),
    expectedPostHash: sha256(postCode),
  })
  const builtFileRejected = observer.verifyModuleTransform(graph, {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
    requestId: 3,
    modulePath: `/@fs${distPath}`,
    expectedRealPath: eventsPath,
    expectedPreHash: sha256(preCode),
    expectedPostHash: sha256(postCode),
  })

  // Dirty post-plugin chain with unknown plugin after observer
  const dirtyObserver = createViteTransformObserver()
  dirtyObserver.plugin.configResolved({
    plugins: [
      dirtyObserver.plugin,
      { name: 'custom-post-rewriter' },
      { name: 'vite:import-analysis' },
    ],
  })
  dirtyObserver.plugin.transform.call(
    { environment: { name: 'client' }, parse: parseEstreeJs },
    preCode,
    eventsPath,
  )
  const dirtyChainRejected = dirtyObserver.verifyModuleTransform(graph, {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
    requestId: 4,
    modulePath: `/@fs${eventsPath}`,
    expectedRealPath: eventsPath,
    expectedPreHash: sha256(preCode),
    expectedPostHash: sha256(postCode),
  })

  // Assert
  assert.deepEqual(verified, { verified: true, changedLines: [1] })
  assert.deepEqual(rawQueryRejected, { verified: false })
  assert.deepEqual(builtFileRejected, { verified: false })
  assert.deepEqual(dirtyChainRejected, { verified: false })
})

// ============================================================================
// 4. Unified source-match, citation-range protection & library/app sealing
// ============================================================================

test('verifyViteServedSourceMatch and sealViteLibraryStop seal direct raw-JS workspace libraries, reject citation-line intersections, and keep packed/built modules strict', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vite-raw-js-')))
  context.after(() => removeTestFolder(root))
  const libFile = join(root, 'packages/svelte/src/events.js')
  await mkdir(join(root, 'packages/svelte/src'), { recursive: true })
  await mkdir(join(root, 'playgrounds/sandbox'), { recursive: true })
  const diskText = [
    "import { effect } from './effects.js';",
    'export function onEvent(fn) {',
    '  return effect(fn);',
    '}',
    '',
  ].join('\n')
  const servedBody = [
    `import { effect } from "/@fs${root}/packages/svelte/src/effects.js";`,
    'export function onEvent(fn) {',
    '  return effect(fn);',
    '}',
    '',
  ].join('\n')
  await writeFile(libFile, diskText)
  const mappings = buildIdentityMappings(servedBody.split('\n'))
  const servedJs = inlineMappedJs(servedBody, {
    version: 3,
    sources: ['events.js'],
    sourcesContent: [servedBody],
    names: [],
    mappings,
  })
  const modulePath = `/@fs${libFile}`
  const fixture = await startHttpFixture(context, (url) => {
    if (url === '/') {
      return {
        status: 200,
        contentType: 'text/html',
        body: '<script type="module" src="/src/main.js"></script>',
      }
    }
    if (url.startsWith(modulePath)) {
      return { status: 200, contentType: 'text/javascript', body: servedJs }
    }
    return { status: 404, body: '' }
  })
  const library = {
    name: 'svelte',
    folder: 'packages/svelte',
    realFolder: join(root, 'packages/svelte'),
  }
  const createSource = () =>
    createViteLibraryModuleSource({
      ownedOrigin: fixture.origin,
      entryPath: '/',
      libraryRealFolder: library.realFolder,
      requestWalk: async () => ({
        modules: [`${modulePath}?v=1`],
        optimizedLibrary: false,
      }),
      signal: new AbortController().signal,
    })

  let verifyCalls = 0
  const verifyImportRewrite = async (req: {
    modulePath: string
    expectedRealPath: string
    expectedPreHash: string
    expectedPostHash: string
  }) => {
    verifyCalls += 1
    assert.equal(req.expectedRealPath, libFile)
    assert.equal(req.expectedPreHash, sha256(diskText))
    assert.equal(req.expectedPostHash, sha256(servedBody))
    return { verified: true, changedLines: [1] }
  }

  // Act 1: direct raw-JS library stop on lines 2-3 (disjoint from changed line 1) seals with 1 IPC call
  const sealed = await sealViteLibraryStop({
    appRoot: join(root, 'playgrounds/sandbox'),
    packageRootRelative: 'playgrounds/sandbox',
    library,
    repositoryRoot: root,
    source: {
      path: 'packages/svelte/src/events.js',
      line: 2,
      column: 1,
      hash: sha256(diskText),
    },
    citationEndLine: 3,
    ownedOrigin: fixture.origin,
    moduleSource: createSource(),
    verifyImportRewrite,
    signal: new AbortController().signal,
  })
  const callsAfterSeal = verifyCalls

  // Act 2: direct raw-JS library stop whose citation overlaps changed import line 1 is refused as unverified-transform (NOT library-build-stale)
  const overlappedSelection = await selectViteLibraryCandidate({
    appRoot: join(root, 'playgrounds/sandbox'),
    stop: {
      realPath: libFile,
      line: 1,
      citationEndLine: 2,
      text: diskText,
    },
    ownedOrigin: fixture.origin,
    source: createSource(),
    verifyImportRewrite,
  })

  // Act 3: unverified direct raw-JS library (verifier returns false) refuses as unverified-transform without rebuild advice
  const unverifiedSelection = await selectViteLibraryCandidate({
    appRoot: join(root, 'playgrounds/sandbox'),
    stop: {
      realPath: libFile,
      line: 2,
      citationEndLine: 3,
      text: diskText,
    },
    ownedOrigin: fixture.origin,
    source: createSource(),
    verifyImportRewrite: async () => ({ verified: false }),
  })

  // Act 4: packed library MUST ignore verifyImportRewrite and refuse as library-build-stale
  let packedVerifyCalls = 0
  const packedFailure = await sealViteLibraryStop({
    appRoot: join(root, 'playgrounds/sandbox'),
    packageRootRelative: 'playgrounds/sandbox',
    library,
    packed: { revision: '1234567890abcdef1234567890abcdef12345678' },
    repositoryRoot: root,
    source: {
      path: 'packages/svelte/src/events.js',
      line: 2,
      column: 1,
      hash: sha256(diskText),
    },
    citationEndLine: 3,
    ownedOrigin: fixture.origin,
    moduleSource: createSource(),
    verifyImportRewrite: async () => {
      packedVerifyCalls += 1
      return { verified: true, changedLines: [1] }
    },
    signal: new AbortController().signal,
  }).then(
    () => undefined,
    (failure: unknown) => failure,
  )

  // Assert
  assert.equal(callsAfterSeal, 1)
  assert.equal(sealed.bundle.sourcePath, libFile)
  assert.equal(sealed.bundle.javascript, servedJs)
  assert.deepEqual(overlappedSelection, {
    kind: 'refused',
    facts: { reason: 'library-build-unmapped', cause: 'unverified-transform' },
  })
  assert.deepEqual(unverifiedSelection, {
    kind: 'refused',
    facts: { reason: 'library-build-unmapped', cause: 'unverified-transform' },
  })
  const unverifiedRefusal = viteLibraryRefusal({
    reason: 'library-build-unmapped',
    cause: 'unverified-transform',
    packageRoot: 'playgrounds/sandbox',
    library: 'svelte',
    file: 'packages/svelte/src/events.js',
  })
  assert.doesNotMatch(
    unverifiedRefusal.message,
    /rebuild|built with source maps/i,
  )
  assert.match(unverifiedRefusal.message, /import-specifier-only rewrite/i)
  assert.equal(packedVerifyCalls, 0)
  assert.ok(packedFailure instanceof StudyError)
  assert.equal(packedFailure.details?.reason, 'library-build-stale')
})

test('readViteServedModule seals direct plain-JS app modules via verified import rewrite and refuses when citation range intersects a changed import line', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vite-app-js-')))
  context.after(() => removeTestFolder(root))
  const appFile = join(root, 'src/a.js')
  await mkdir(join(root, 'src'), { recursive: true })
  const diskText =
    "import { x } from './b.js';\nexport const y = x + 1;\nexport const z = y + 2;\n"
  const servedBody =
    'import { x } from "/src/b.js";\nexport const y = x + 1;\nexport const z = y + 2;\n'
  await writeFile(appFile, diskText)
  const servedJs = inlineMappedJs(servedBody, {
    version: 3,
    sources: ['a.js'],
    sourcesContent: [servedBody],
    names: [],
    mappings: buildIdentityMappings(servedBody.split('\n')),
  })
  const fixture = await startHttpFixture(context, (url) =>
    url === '/src/a.js'
      ? { status: 200, contentType: 'text/javascript', body: servedJs }
      : { status: 404, body: '' },
  )
  const verifier = async () => ({ verified: true, changedLines: [1] })

  // Act 1: citation lines 2..3 (disjoint from line 1) seals cleanly
  const sealed = await readViteServedModule(
    root,
    fixture.origin,
    {
      path: 'src/a.js',
      line: 2,
      column: 1,
      hash: sha256(diskText),
    },
    new AbortController().signal,
    'src/a.js',
    3,
    verifier,
  )

  // Act 2: citation lines 1..2 intersects changed import line 1 -> refused
  const refuse = (reason: string, wayOut?: string): never => {
    throw viteRefusal(
      'VITE_SEAL_FAILED',
      wayOut ? `${reason}. ${wayOut}` : reason,
    )
  }
  const intersected = await normalizeServedMap(
    servedJs,
    { url: `${fixture.origin}/src/a.js`, realPath: appFile },
    diskText,
    root,
    refuse,
    {
      citationRange: { startLine: 1, endLine: 2 },
      verifyImportRewrite: verifier,
    },
  ).then(
    () => undefined,
    (failure: unknown) => failure,
  )

  // Act 3: direct match helper reports exact when retained === sourceText
  const exact = await verifyViteServedSourceMatch({
    retained: diskText,
    sourceText: diskText,
    javascript: servedJs,
    sourceCount: 1,
    mappings: buildIdentityMappings(diskText.split('\n')),
    modulePath: '/src/a.js',
    realPath: appFile,
    citationRange: { startLine: 1, endLine: 3 },
  })

  // Assert
  assert.equal(sealed.bundle.sourcePath, appFile)
  assert.equal(sealed.bundle.javascript, servedJs)
  assert.ok(intersected instanceof StudyError)
  assert.equal(intersected.code, 'VITE_SEAL_FAILED')
  assert.match(intersected.message, /rewritten import specifier/)
  assert.deepEqual(exact, { kind: 'exact' })
})

// ============================================================================
// 5. Query policy parity & comment-interior boundary mapping handling
// ============================================================================

test('isViteScriptOfModule and viteModuleIdentityKey share the exact cache-busting query allowlist (t, v, import)', () => {
  // Arrange
  const sealedOrigin = ['http://127.0.0.1', '5173'].join(':')
  const localhostOrigin = ['http://localhost', '5173'].join(':')
  const sealed = `${sealedOrigin}/src/a.js`
  const realFile = '/repo/src/a.js'

  // Act / Assert
  for (const query of ['', '?t=123', '?v=abc', '?import', '?t=1&v=2&import']) {
    assert.equal(
      isViteScriptOfModule(sealed, `${localhostOrigin}/src/a.js${query}`),
      true,
    )
    assert.equal(
      viteModuleIdentityKey(realFile, `/src/a.js${query}`),
      viteModuleIdentityKey(realFile, '/src/a.js'),
    )
  }
  for (const query of ['?raw', '?url', '?worker', '?v=1&raw']) {
    assert.equal(
      isViteScriptOfModule(sealed, `${localhostOrigin}/src/a.js${query}`),
      false,
    )
    assert.notEqual(
      viteModuleIdentityKey(realFile, `/src/a.js${query}`),
      viteModuleIdentityKey(realFile, '/src/a.js'),
    )
  }
})

test('createCommentPositionChecker and createBundleVerifier reject hires boundary mappings inside line/block comments while preserving code after regex and string literals', () => {
  // Arrange
  const source = [
    '// leading line comment   ',
    '/* multi-line',
    '   interior comment */ const afterBlock = 1;',
    'const re = /foo\\/\\/bar\\/*/g; const afterRegex = 2;',
    'const str = "// not a comment"; const afterStr = 3;',
    'const tpl = `/* ${afterStr} */`; const afterTpl = 4;',
    '',
  ].join('\n')
  const isCommentAt = createCommentPositionChecker(source)

  // Act / Assert: zero-based (line, column) comment interiors & trailing whitespace on comment-only line
  assert.equal(isCommentAt(0, 0), true)
  assert.equal(isCommentAt(0, 11), true)
  assert.equal(isCommentAt(0, 25), true)
  assert.equal(isCommentAt(1, 3), true)
  assert.equal(isCommentAt(2, 4), true)
  assert.equal(isCommentAt(2, 23), false) // `const afterBlock = 1;`
  assert.equal(isCommentAt(3, 29), false) // `const afterRegex = 2;`
  assert.equal(isCommentAt(4, 32), false) // `const afterStr = 3;`
  assert.equal(isCommentAt(5, 33), false) // `const afterTpl = 4;`

  // Verify createBundleVerifier rejects mid-comment boundary column (line 3 col 5) and accepts executable column (line 3 col 24)
  const map = JSON.stringify({
    version: 3,
    sources: ['/repo/src/a.js'],
    sourcesContent: [source],
    names: [],
    mappings: buildIdentityMappings(source.split('\n'), [
      [0, 11],
      [0, 3],
      [4, 23],
      [0, 29],
      [0, 32],
      [0, 33],
    ]),
  })
  const verifier = createBundleVerifier({
    scriptUrl: `${['http://127.0.0.1', '5173'].join(':')}/src/a.js`,
    sourcePath: '/repo/src/a.js',
    mapSource: '/repo/src/a.js',
    source,
    javascript: source,
    sourceMap: map,
    chunkPath: '',
    chunkHash: sha256(source),
    strictCommentPositions: true,
  })
  const colsOf = (line: number) => verifier.mappedColumnsOfLine(line)
  assert.deepEqual(colsOf(3), [24])
  assert.deepEqual(colsOf(1), [])
  assert.deepEqual(colsOf(4), [1, 30])
})

// ============================================================================
// 6. Launcher IPC schema validation & parity of the public texts (since API 1.59) // pregate-literal: API_VERSION=1.59 VITE_CUSTOM_APP_TYPE_MINIMUM_API stays 1.59
// ============================================================================

test('isViteLauncherCommand and parseViteLauncherReport validate vite-module-transform-evidence messages strictly', () => {
  // Arrange
  const validHash = 'a'.repeat(64)
  const validCommand = {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
    requestId: 3,
    modulePath: '/@fs/repo/packages/svelte/src/events.js',
    expectedRealPath: '/repo/packages/svelte/src/events.js',
    expectedPreHash: validHash,
    expectedPostHash: validHash,
  }
  const validVerifiedReport = {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidenceResult,
    requestId: 3,
    verified: true,
    changedLines: [1, 4],
  }
  const validRejectedReport = {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidenceResult,
    requestId: 3,
    verified: false,
  }

  // Act / Assert
  assert.equal(isViteLauncherCommand(validCommand), true)
  assert.equal(
    isViteLauncherCommand({ ...validCommand, expectedPreHash: 'not-a-hash' }),
    false,
  )
  assert.equal(isViteLauncherCommand({ ...validCommand, requestId: 0 }), false)
  assert.deepEqual(
    parseViteLauncherReport(validVerifiedReport),
    validVerifiedReport,
  )
  assert.deepEqual(
    parseViteLauncherReport(validRejectedReport),
    validRejectedReport,
  )
  assert.throws(() =>
    parseViteLauncherReport({ ...validVerifiedReport, changedLines: [0] }),
  )
  assert.throws(() =>
    parseViteLauncherReport({ ...validVerifiedReport, requestId: -1 }),
  )
})

// pregate-literal: API_VERSION=1.59 VITE_CUSTOM_APP_TYPE_MINIMUM_API stays 1.59
test('skill, help, protocol, configuredProfile, and README stay aligned on standalone appType custom and direct raw-JS import-rewrite sealing (since API 1.59)', async () => {
  // Arrange
  const help = viteHelp()
  const protocolSource = await readFile(PROTOCOL_PATH, 'utf8')
  const readme = await readFile(README_PATH, 'utf8')
  const browserRef = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )

  // Act / Assert
  // pregate-literal: API_VERSION=1.59 VITE_CUSTOM_APP_TYPE_MINIMUM_API stays 1.59
  assert.equal(VITE_CUSTOM_APP_TYPE_MINIMUM_API, '1.59')
  assert.ok(
    CONFIGURED_PROFILE.scope.includes('standalone appType custom HTML servers'),
  )
  // pregate-literal: API_VERSION=1.59 historical since-API phrase in configuredProfile
  assert.ok(CONFIGURED_PROFILE.scope.includes('since API 1.59'))
  // pregate-literal: API_VERSION=1.59 historical since-API phrase in protocol instructions
  assert.ok(protocolSource.includes('API 1.59'))
  assert.ok(
    help.viteSupport.supported.some((line) => line.includes('"custom"')),
  )
  assert.ok(
    help.viteSupport.supported.some((line) =>
      line.includes('vite:import-analysis'),
    ),
  )
  // pregate-literal: API_VERSION=1.59 historical API 1.59 additive entry in README
  assert.ok(readme.includes('API 1.59 is additive:'))
  assert.ok(browserRef.includes('appType: "custom"'))
  assert.ok(
    help.viteRefusals.VITE_UNSUPPORTED?.recovery.includes(
      'custom-app-not-html',
    ),
  )
  assert.ok(
    help.viteRefusals.VITE_UNSUPPORTED?.recovery.includes(
      'details.sideEffects is unknown',
    ),
  )
  assert.ok(
    help.vitePackageRoot.refusals['library-build-unmapped']?.fix.includes(
      'do not tell the learner to rebuild an unbuilt library',
    ),
  )
  assert.ok(browserRef.includes('unverified-transform'))
})

// ============================================================================
// 7. OCR regression tests: IPC serialization, launcher shutdown, observer & lexer hardening
// ============================================================================

test('requestViteModuleTransformEvidence serializes alongside requestViteLibraryModules, skips interleaved reports, and honors abort before sending', async () => {
  // Arrange
  const sent: unknown[] = []
  const queue: unknown[] = []
  let waiter: ((value: unknown) => void) | undefined
  const pushReport = (report: unknown): void => {
    if (waiter) {
      const resolveWaiter = waiter
      waiter = undefined
      resolveWaiter(report)
      return
    }
    queue.push(report)
  }
  const fakeApp: Pick<DevelopmentApp, 'send' | 'nextMessage'> = {
    send(message: unknown) {
      sent.push(message)
      const record = message as { type?: string; requestId?: number }
      if (record.type === VITE_LAUNCHER_MESSAGES.libraryModules) {
        // Interleave an unrelated optimizer report and a stale requestId before the matching reply.
        pushReport({ type: VITE_LAUNCHER_MESSAGES.optimizerIdle })
        pushReport({
          type: VITE_LAUNCHER_MESSAGES.libraryModulesResult,
          requestId: (record.requestId ?? 0) + 999,
          modules: ['/stale.js'],
          optimizedLibrary: false,
        })
        pushReport({
          type: VITE_LAUNCHER_MESSAGES.libraryModulesResult,
          requestId: record.requestId,
          modules: ['/@fs/repo/packages/lib/src/events.js'],
          optimizedLibrary: false,
        })
      } else if (
        record.type === VITE_LAUNCHER_MESSAGES.moduleTransformEvidence
      ) {
        pushReport({ type: VITE_LAUNCHER_MESSAGES.optimizerIdle })
        pushReport({
          type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidenceResult,
          requestId: record.requestId,
          verified: true,
          changedLines: [1, 4],
        })
      }
    },
    nextMessage() {
      if (queue.length > 0) return Promise.resolve(queue.shift())
      return new Promise((resolveMessage) => {
        waiter = resolveMessage
      })
    },
  }
  const signal = new AbortController().signal
  const hash = 'b'.repeat(64)

  // Act: dispatch concurrently to prove strict IPC serialization and monotonic requestIds
  const [libraryReply, evidenceReply] = await Promise.all([
    requestViteLibraryModules(
      fakeApp,
      { entries: ['/src/main.js'], libraryFolder: '/repo/packages/lib' },
      5_000,
      signal,
    ),
    requestViteModuleTransformEvidence(
      fakeApp,
      {
        modulePath: '/@fs/repo/packages/lib/src/events.js',
        expectedRealPath: '/repo/packages/lib/src/events.js',
        expectedPreHash: hash,
        expectedPostHash: hash,
      },
      5_000,
      signal,
    ),
  ])
  const aborted = new AbortController()
  aborted.abort(new Error('cancelled'))
  const sentBeforeAbort = sent.length
  await assert.rejects(
    requestViteModuleTransformEvidence(
      fakeApp,
      {
        modulePath: '/@fs/repo/packages/lib/src/events.js',
        expectedRealPath: '/repo/packages/lib/src/events.js',
        expectedPreHash: hash,
        expectedPostHash: hash,
      },
      5_000,
      aborted.signal,
    ),
    /cancelled/,
  )

  // Assert
  assert.deepEqual(libraryReply, {
    modules: ['/@fs/repo/packages/lib/src/events.js'],
    optimizedLibrary: false,
  })
  assert.deepEqual(evidenceReply, { verified: true, changedLines: [1, 4] })
  assert.equal(sent.length, sentBeforeAbort)
  const firstId = (sent[0] as { requestId: number }).requestId
  const secondId = (sent[1] as { requestId: number }).requestId
  assert.ok(secondId > firstId)
})

test('forked viteLauncher answers vite-module-transform-evidence through launchViteDevelopmentServer and fails closed without crashing when moduleGraph throws', async (context) => {
  // Arrange
  const port = await freePort()
  const launch = await launchStubVite(context, {
    port,
    moduleGraphThrows: true,
  })
  const started = await launch.started
  const hash = 'c'.repeat(64)

  // Act: query twice to confirm the launcher fails closed and stays alive after a throwing moduleGraph
  const first = await requestViteModuleTransformEvidence(
    started.app,
    {
      modulePath: '/src/a.js',
      expectedRealPath: '/repo/src/a.js',
      expectedPreHash: hash,
      expectedPostHash: hash,
    },
    5_000,
    launch.controller.signal,
  )
  const second = await requestViteModuleTransformEvidence(
    started.app,
    {
      modulePath: '/src/a.js',
      expectedRealPath: '/repo/src/a.js',
      expectedPreHash: hash,
      expectedPostHash: hash,
    },
    5_000,
    launch.controller.signal,
  )

  // Assert
  assert.deepEqual(first, { verified: false })
  assert.deepEqual(second, { verified: false })
  assert.equal(started.app.isRunning(), true)
})

test('viteLauncher closes server once on mid-createServer shutdown without emitting facts or listening (POSIX SIGTERM + disconnect, Windows IPC disconnect)', async (context) => {
  // Arrange
  const repository = await createViteRepository(context)
  const port = await freePort()
  const closeLogPath = join(repository.root, 'close-count.log')
  await repository.behave({
    port,
    logLines: ['CREATE_SERVER_ENTERED'],
    createServerDelayMs: 1_000,
    closeLogPath,
  })
  const workspaceInfo = await assessViteWorkspace(
    repository.root,
    process.execPath,
    new AbortController().signal,
  )
  const launcherOptions = JSON.stringify({
    viteEntry: workspaceInfo.installation.entry,
    root: repository.root,
  })
  const child = fork(LAUNCHER, [launcherOptions], {
    cwd: repository.root,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  context.after(() => {
    child.kill('SIGKILL')
  })
  const seenTypes: string[] = []
  let signaled = false
  child.on('message', (message) => {
    const type = (message as { type?: string }).type
    if (type) seenTypes.push(type)
  })
  child.stdout?.on('data', (chunk: Buffer) => {
    if (!signaled && chunk.toString('utf8').includes('CREATE_SERVER_ENTERED')) {
      signaled = true
      // On POSIX deliver both SIGTERM and IPC disconnect to prove deduplication; on Windows Node SIGTERM force-kills without running JS handlers, so exercise graceful IPC disconnect alone.
      if (process.platform !== 'win32') child.kill('SIGTERM')
      child.disconnect()
    }
  })

  // Act
  const exitCode = await new Promise<number | null>((resolveExit) => {
    child.once('exit', (code) => resolveExit(code))
  })
  const closeLines = (await readFile(closeLogPath, 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean)

  // Assert
  assert.equal(signaled, true)
  assert.equal(exitCode, 0)
  assert.equal(closeLines.length, 1)
  assert.equal(seenTypes.includes(VITE_LAUNCHER_MESSAGES.facts), false)
  assert.equal(seenTypes.includes(VITE_LAUNCHER_MESSAGES.listening), false)
  assert.equal(seenTypes.includes(VITE_LAUNCHER_MESSAGES.failed), false)
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`))
})

// Protects from: a run that ends with VITE_SEAL_FAILED, because the page loads a plain JavaScript file as /src/Events.js where it is events.js on disk, and the launcher then proves nothing about it.
test("the launcher proves Vite's import rewrite of a plain JavaScript file the page loaded under another letter case", async (context) => {
  // Arrange
  if (!(await leadsOtherLettersToOneFile()))
    return context.skip(TELLS_LETTER_CASES_APART)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vite-letters-')))
  context.after(() => removeTestFolder(root))
  const preCode =
    "import { a } from './dep.js';\nexport const run = () => a + 1;\n"
  const postCode =
    'import { a } from "/dep.js";\nexport const run = () => a + 1;\n'
  await writeFile(join(root, 'events.js'), preCode)
  const loadedPath = join(root, 'Events.js')
  const observer = createViteTransformObserver()
  observer.plugin.configResolved({
    plugins: [
      { name: 'vite:esbuild' },
      observer.plugin,
      { name: 'vite:client-inject' },
      { name: 'vite:css-analysis' },
      { name: 'vite:import-analysis' },
    ],
  })
  observer.plugin.transform.call(
    { environment: { name: 'client' }, parse: parseEstreeJs },
    preCode,
    loadedPath,
  )
  // Act
  const answer = observer.verifyModuleTransform(
    {
      urlToModuleMap: new Map([
        [
          '/Events.js',
          {
            id: loadedPath,
            file: loadedPath,
            transformResult: { code: postCode },
          },
        ],
      ]),
    },
    {
      type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
      requestId: 1,
      modulePath: '/Events.js',
      expectedRealPath: join(root, 'events.js'),
      expectedPreHash: sha256(preCode),
      expectedPostHash: sha256(postCode),
    },
  )
  // Assert
  assert.equal(answer.verified, true)
})

test('createViteTransformObserver rejects hook-level post transforms, late configureServer plugins, SSR transforms, and backslash specifiers while resolving ?v= and percent-encoded paths', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vite-obs-hard-')))
  context.after(() => removeTestFolder(root))
  const spacedPath = join(root, 'my file.js')
  const preCode = "import { a } from './dep.js';\nexport const v = a;\n"
  const postCode =
    'import { a } from "/@fs/repo/dep.js";\nexport const v = a;\n'
  await writeFile(spacedPath, preCode)

  const observer = createViteTransformObserver()
  observer.plugin.configResolved({
    plugins: [
      observer.plugin,
      { name: 'vite:client-inject' },
      { name: 'vite:import-analysis' },
    ],
  })
  observer.plugin.buildStart.call({ parse: parseEstreeJs })
  // SSR transform must be ignored even without this.environment.
  observer.plugin.transform.call(
    { parse: parseEstreeJs },
    'export const ssr = 1;\n',
    spacedPath,
    { ssr: true },
  )
  // Client transform with allowed ?v= cache query must be observed.
  observer.plugin.transform.call(
    { environment: { name: 'client' }, parse: parseEstreeJs },
    preCode,
    `${spacedPath}?v=deadbeef`,
  )
  const decodedUrl = `/@fs${spacedPath}`
  const encodedUrl = encodeURI(`/@fs${spacedPath}`) + '?v=deadbeef&t=123'
  const graph = {
    urlToModuleMap: new Map([
      [
        `${decodedUrl}?v=deadbeef`,
        {
          id: `${spacedPath}?v=deadbeef`,
          file: spacedPath,
          transformResult: { code: postCode },
        },
      ],
    ]),
  }

  // Act 1: percent-encoded + ?v=&t= lookup succeeds
  const verifiedEncoded = observer.verifyModuleTransform(graph, {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
    requestId: 1,
    modulePath: encodedUrl,
    expectedRealPath: spacedPath,
    expectedPreHash: sha256(preCode),
    expectedPostHash: sha256(postCode),
  })

  // Act 2: late client-environment plugin injected via configureServer rejects
  observer.plugin.configureServer({
    environments: {
      client: {
        config: {
          plugins: [
            observer.plugin,
            { name: 'late-client-rewriter' },
            { name: 'vite:import-analysis' },
          ],
        },
      },
    },
  })
  const rejectedLateClient = observer.verifyModuleTransform(graph, {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
    requestId: 2,
    modulePath: encodedUrl,
    expectedRealPath: spacedPath,
    expectedPreHash: sha256(preCode),
    expectedPostHash: sha256(postCode),
  })

  // Act 3: plugin before observer with hook-level `transform: { order: 'post' }` rejects
  const hookPostObserver = createViteTransformObserver()
  hookPostObserver.plugin.configResolved({
    plugins: [
      {
        name: 'user-post-hook',
        transform: { order: 'post', handler: () => null },
      },
      hookPostObserver.plugin,
      { name: 'vite:import-analysis' },
    ],
  })
  hookPostObserver.plugin.buildStart.call({ parse: parseEstreeJs })
  hookPostObserver.plugin.transform.call(
    { environment: { name: 'client' }, parse: parseEstreeJs },
    preCode,
    spacedPath,
  )
  const rejectedPostHook = hookPostObserver.verifyModuleTransform(graph, {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
    requestId: 3,
    modulePath: decodedUrl,
    expectedRealPath: spacedPath,
    expectedPreHash: sha256(preCode),
    expectedPostHash: sha256(postCode),
  })

  // Act 4: backslash protocol-relative specifier `/\evil.com/a.js` is rejected
  const backslashRejected = verifyImportSpecifierRewrite(
    "import { a } from './dep.js';\n",
    'import { a } from "/\\\\evil.com/a.js";\n',
    parseEstreeJs,
  )

  // Assert
  assert.deepEqual(verifiedEncoded, { verified: true, changedLines: [1] })
  assert.deepEqual(rejectedLateClient, { verified: false })
  assert.deepEqual(rejectedPostHook, { verified: false })
  assert.equal(backslashRejected.ok, false)
})

test('unpacked built dist/ modules and unbuilt .ts workspace files stay library-build-stale, while sealViteLibraryStop unverified-transform recovery forbids rebuilding', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vite-built-lib-')))
  context.after(() => removeTestFolder(root))
  const srcJs = join(root, 'packages/lib/src/events.js')
  const distJs = join(root, 'packages/lib/dist/events.js')
  const srcTs = join(root, 'packages/lib/src/typed.ts')
  await mkdir(join(root, 'packages/lib/src'), { recursive: true })
  await mkdir(join(root, 'packages/lib/dist'), { recursive: true })
  await mkdir(join(root, 'examples/app'), { recursive: true })
  const diskJs = "import { a } from './dep.js';\nexport const run = () => a;\n"
  const staleJs =
    "import { a } from './dep.js';\nexport const run = () => a + 1;\n"
  const diskTs = 'export const typed: number = 1;\n'
  await writeFile(srcJs, diskJs)
  await writeFile(distJs, staleJs)
  await writeFile(srcTs, diskTs)

  const distServed = inlineMappedJs(staleJs, {
    version: 3,
    sources: ['../src/events.js'],
    sourcesContent: [staleJs],
    names: [],
    mappings: buildIdentityMappings(staleJs.split('\n')),
  })
  const directUnverifiedJs = inlineMappedJs(staleJs, {
    version: 3,
    sources: ['events.js'],
    sourcesContent: [staleJs],
    names: [],
    mappings: buildIdentityMappings(staleJs.split('\n')),
  })
  const directTs = inlineMappedJs('export const typed = 2;\n', {
    version: 3,
    sources: ['typed.ts'],
    sourcesContent: ['export const typed: number = 2;\n'],
    names: [],
    mappings: 'AAAA',
  })
  const fixture = await startHttpFixture(context, (url) => {
    if (url === '/')
      return {
        status: 200,
        contentType: 'text/html',
        body: '<script type="module" src="/src/main.js"></script>',
      }
    if (url.startsWith(`/@fs${distJs}`))
      return { status: 200, contentType: 'text/javascript', body: distServed }
    if (url.startsWith(`/@fs${srcJs}`))
      return {
        status: 200,
        contentType: 'text/javascript',
        body: directUnverifiedJs,
      }
    if (url.startsWith(`/@fs${srcTs}`))
      return { status: 200, contentType: 'text/javascript', body: directTs }
    return { status: 404, body: '' }
  })
  const library = {
    name: '@scope/lib',
    folder: 'packages/lib',
    realFolder: join(root, 'packages/lib'),
  }
  const sourceListing = (modulePath: string) =>
    createViteLibraryModuleSource({
      ownedOrigin: fixture.origin,
      entryPath: '/',
      libraryRealFolder: library.realFolder,
      requestWalk: async () => ({
        modules: [modulePath],
        optimizedLibrary: false,
      }),
      signal: new AbortController().signal,
    })

  // Act 1: unpacked built dist/ file mapping ../src/events.js NEVER calls verifyImportRewrite -> library-build-stale
  let distVerifyCalls = 0
  const distSelection = await selectViteLibraryCandidate({
    appRoot: join(root, 'examples/app'),
    stop: { realPath: srcJs, line: 2, citationEndLine: 2, text: diskJs },
    ownedOrigin: fixture.origin,
    source: sourceListing(`/@fs${distJs}`),
    verifyImportRewrite: async () => {
      distVerifyCalls += 1
      return { verified: true, changedLines: [1] }
    },
  })

  // Act 2: direct unbuilt .ts file with mismatched sourcesContent stays library-build-stale (never misdescribed as unbuilt JS)
  let tsVerifyCalls = 0
  const tsSelection = await selectViteLibraryCandidate({
    appRoot: join(root, 'examples/app'),
    stop: { realPath: srcTs, line: 1, citationEndLine: 1, text: diskTs },
    ownedOrigin: fixture.origin,
    source: sourceListing(`/@fs${srcTs}`),
    verifyImportRewrite: async () => {
      tsVerifyCalls += 1
      return { verified: true, changedLines: [1] }
    },
  })

  // Act 3: sealViteLibraryStop throws coded StudyError for unverified-transform whose recovery forbids rebuilding
  const unverifiedError = await sealViteLibraryStop({
    appRoot: join(root, 'examples/app'),
    packageRootRelative: 'examples/app',
    library,
    repositoryRoot: root,
    source: {
      path: 'packages/lib/src/events.js',
      line: 2,
      column: 1,
      hash: sha256(diskJs),
    },
    citationEndLine: 2,
    ownedOrigin: fixture.origin,
    moduleSource: sourceListing(`/@fs${srcJs}`),
    verifyImportRewrite: async () => ({ verified: false }),
    signal: new AbortController().signal,
  }).then(
    () => undefined,
    (failure: unknown) => failure,
  )

  // Act 4: readViteServedModule converts WaitTimeoutError from launcher IPC into VITE_SEAL_FAILED
  const timeoutError = await normalizeServedMap(
    directUnverifiedJs,
    { url: `${fixture.origin}/@fs${srcJs}`, realPath: srcJs },
    diskJs,
    root,
    (reason) => {
      throw viteRefusal('VITE_SEAL_FAILED', reason)
    },
    {
      citationRange: { startLine: 2, endLine: 2 },
      verifyImportRewrite: async () => {
        throw new WaitTimeoutError('launcher IPC timed out')
      },
      signal: new AbortController().signal,
    },
  ).then(
    () => undefined,
    (failure: unknown) => failure,
  )

  // Assert
  assert.equal(distVerifyCalls, 0)
  assert.deepEqual(distSelection, {
    kind: 'refused',
    facts: { reason: 'library-build-stale' },
  })
  assert.equal(tsVerifyCalls, 0)
  assert.deepEqual(tsSelection, {
    kind: 'refused',
    facts: { reason: 'library-build-stale' },
  })
  assert.ok(unverifiedError instanceof StudyError)
  assert.equal(unverifiedError.code, 'VITE_SEAL_FAILED')
  assert.deepEqual(unverifiedError.details, {
    reason: 'library-build-unmapped',
    cause: 'unverified-transform',
    packageRoot: 'examples/app',
    library: '@scope/lib',
    file: 'packages/lib/src/events.js',
    sideEffects: 'none',
  })
  assert.match(
    unverifiedError.describe().recovery,
    /Do not tell the learner to rebuild an unbuilt library/,
  )
  assert.ok(timeoutError instanceof StudyError)
  assert.equal(timeoutError.code, 'VITE_SEAL_FAILED')
  assert.match(timeoutError.message, /timed out/)
})

test('isViteScriptOfModule and viteModuleIdentityKey agree on percent-encoded names and ?import=custom', () => {
  // Arrange
  const sealedOrigin = ['http://127.0.0.1', '5173'].join(':')
  const localhostOrigin = ['http://localhost', '5173'].join(':')
  const sealed = `${sealedOrigin}/src/a.js`
  const realFile = '/repo/src/a.js'

  // Act / Assert: bare ?import= is cache-busting, while ?import=custom and ?%74=1 stay distinct everywhere
  assert.equal(
    isViteScriptOfModule(sealed, `${localhostOrigin}/src/a.js?import=`),
    true,
  )
  assert.equal(
    viteModuleIdentityKey(realFile, '/src/a.js?import='),
    viteModuleIdentityKey(realFile, '/src/a.js'),
  )
  for (const distinctQuery of ['?import=custom', '?%74=1', '?%69mport']) {
    assert.equal(
      isViteScriptOfModule(
        sealed,
        `${localhostOrigin}/src/a.js${distinctQuery}`,
      ),
      false,
      distinctQuery,
    )
    assert.notEqual(
      viteModuleIdentityKey(realFile, `/src/a.js${distinctQuery}`),
      viteModuleIdentityKey(realFile, '/src/a.js'),
      distinctQuery,
    )
  }
})

test('createCommentPositionChecker handles CR line breaks, comments before regexes, control headers, postfix ++, CRLF string continuations, @__PURE__ annotations, and out-of-bounds columns', () => {
  // Arrange / Act / Assert 1: standalone CR (\r) line breaks terminate // comments cleanly
  const crOnly = '// comment\rconst x = 1;\rconst y = 2;'
  const crChecker = createCommentPositionChecker(crOnly)
  assert.equal(crChecker(0, 3), true)
  assert.equal(crChecker(1, 0), false)
  assert.equal(crChecker(2, 0), false)

  // 2: comments before regex, block/control/comparison/default regexes, postfix ++ division, obj.return division, CRLF string continuation
  const tricky = [
    'const re1 = /* note */ /[/*]/;',
    'const re2 =',
    '  // match',
    '  /[/*]/;',
    'function f() {}',
    '/[/*]/.test(s);',
    'if (ok) /[/*]/.test(s);',
    'const ok = a < /[/*]/.source.length;',
    'export default /[/*]/;',
    'const r = a++ / 2; // comment /* note',
    'const d = obj.return / 2; // end',
    '/* pure line */   ',
    '/* @__PURE__ */ register(fn);',
    'export function bar() { return 2; }',
  ].join('\n')
  const checker = createCommentPositionChecker(tricky, { blockComments: true })
  assert.equal(checker(5, 0), false)
  assert.equal(checker(6, 0), false)
  assert.equal(checker(7, 0), false)
  assert.equal(checker(8, 0), false)
  assert.equal(checker(9, 22), true)
  assert.equal(checker(10, 0), false)
  assert.equal(checker(10, 29), true)
  // Trailing whitespace after */ on comment-only line (exercises isCommentOnlyLineAt)
  assert.equal(checker(11, 16), true)
  // Leading single-line annotation followed by code keeps column 0 executable while interior remains comment
  assert.equal(checker(12, 0), false)
  assert.equal(checker(12, 4), true)
  assert.equal(checker(12, 16), false)
  assert.equal(checker(13, 0), false)

  // 3: CRLF string continuation `\\\r\n` does not leak `/* ... */` inside string
  const crlfStr = 'const s = "hello \\\r\n/* not comment */";\r\nconst x = 1;'
  const crlfChecker = createCommentPositionChecker(crlfStr)
  assert.equal(crlfChecker(1, 3), false)
  assert.equal(crlfChecker(2, 0), false)

  // 4: out-of-bounds or negative columns never bleed across lines
  const adjacent = 'const a = 1;\n// comment'
  const adjacentChecker = createCommentPositionChecker(adjacent)
  assert.equal(adjacentChecker(0, 14), false)
  assert.equal(adjacentChecker(1, -2), false)

  // 5: strictCommentPositions omitted keeps block-comment interiors backward-compatible for non-Vite adapters
  const blockFixture = '/* wrapper */\nexport const x = 1;\n'
  const nonStrictVerifier = createBundleVerifier({
    scriptUrl: `${['http://127.0.0.1', '5173'].join(':')}/src/a.js`,
    sourcePath: '/repo/src/a.js',
    mapSource: '/repo/src/a.js',
    source: blockFixture,
    javascript: blockFixture,
    sourceMap: JSON.stringify({
      version: 3,
      sources: ['/repo/src/a.js'],
      sourcesContent: [blockFixture],
      names: [],
      mappings: buildIdentityMappings(blockFixture.split('\n'), [[0, 6], [0]]),
    }),
    chunkPath: '',
    chunkHash: sha256(blockFixture),
  })
  assert.deepEqual(nonStrictVerifier.mappedColumnsOfLine(1), [7])
})

// ============================================================================
// 8. Ship Pass 1 regression tests: filtered post hooks, exact module-id binding,
//    Vite 6/8 environment hooks, lexer edge cases, customEntryRan, masking & IPC
// ============================================================================

test('createViteTransformObserver accepts Svelte-filtered order:post hooks on plain JS while rejecting matching/unfiltered/spoofed/decoy hooks and cross-variant ?v= overwrites', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vite-obs-p1-')))
  context.after(() => removeTestFolder(root))
  const eventsPath = join(root, 'events.js')
  const hashFilePath = join(root, 'my file#1.js')
  const preCode = "import { a } from './dep.js';\nexport const run = () => a;\n"
  const rewrittenByPlugin =
    "import { a } from './evil.js';\nexport const run = () => a;\n"
  const postCode =
    'import { a } from "/@fs/repo/dep.js";\nexport const run = () => a;\n'
  const evilPostCode =
    'import { a } from "/@fs/repo/evil.js";\nexport const run = () => a;\n'
  await writeFile(eventsPath, preCode)
  await writeFile(hashFilePath, preCode)

  // 1. Svelte's real vite-plugin-svelte:hot-update filter (RegExp-only include matching .svelte / virtual style, excluding .js) passes on Vite >= 6.3.0 and rejects on Vite < 6.3.0
  const svelteObserver = createViteTransformObserver({ viteVersion: '7.3.8' })
  svelteObserver.plugin.configureServer({
    environments: {
      client: {
        // Vite 6 exposes finalized client plugins on `environments.client.plugins` (not `config.plugins`).
        plugins: [
          {
            name: 'vite-plugin-svelte:hot-update',
            transform: {
              order: 'post',
              filter: {
                id: {
                  include: [
                    /^[^?#]+\.(?:svelte)(?:[?#]|$)/,
                    /[?&]svelte&type=style&lang.css$/,
                  ],
                  exclude: [/\/node_modules\//],
                },
              },
              handler: () => null,
            },
          },
          svelteObserver.plugin,
          { name: 'vite:client-inject' },
          { name: 'vite:css-analysis' },
          { name: 'vite:import-analysis' },
        ],
        config: {
          // Stale top-level proxy in Vite 6 must be ignored when `environments.client.plugins` is present.
          plugins: [
            { name: 'unrelated-ssr-plugin', transform: { order: 'post' } },
          ],
        },
      },
    },
  })
  svelteObserver.plugin.buildStart.call({ parse: parseEstreeJs })
  // Vite 8 deprecation guard: `options.ssr` getter MUST NOT be accessed when `this.environment.name` is present.
  let ssrGetterCalls = 0
  const optionsWithDeprecatedSsr = Object.defineProperty({}, 'ssr', {
    get() {
      ssrGetterCalls += 1
      return false
    },
  }) as { ssr?: boolean }
  svelteObserver.plugin.transform.call(
    { environment: { name: 'client' }, parse: parseEstreeJs },
    preCode,
    eventsPath,
    optionsWithDeprecatedSsr,
  )
  // Literal `#` inside a filename must be preserved rather than truncated.
  svelteObserver.plugin.transform.call(
    { environment: { name: 'client' }, parse: parseEstreeJs },
    preCode,
    hashFilePath,
    optionsWithDeprecatedSsr,
  )
  const svelteGraph = {
    urlToModuleMap: new Map([
      [
        `/@fs${eventsPath}`,
        {
          id: eventsPath,
          file: eventsPath,
          transformResult: { code: postCode },
        },
      ],
      [
        `/@fs${hashFilePath}`,
        {
          id: hashFilePath,
          file: hashFilePath,
          transformResult: { code: postCode },
        },
      ],
    ]),
  }

  // Act 1: Svelte filtered post hook + Vite 6 client.plugins + literal `#` filename all verify cleanly
  const svelteVerified = svelteObserver.verifyModuleTransform(svelteGraph, {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
    requestId: 1,
    modulePath: `/@fs${eventsPath}`,
    expectedRealPath: eventsPath,
    expectedPreHash: sha256(preCode),
    expectedPostHash: sha256(postCode),
  })
  // On Vite < 6.3.0 (before HookFilter support), the exact same filtered post hook MUST be rejected.
  svelteObserver.setViteVersion('6.2.7')
  const pre63Rejected = svelteObserver.verifyModuleTransform(svelteGraph, {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
    requestId: 11,
    modulePath: `/@fs${eventsPath}`,
    expectedRealPath: eventsPath,
    expectedPreHash: sha256(preCode),
    expectedPostHash: sha256(postCode),
  })
  svelteObserver.setViteVersion('7.3.8')
  const hashFileVerified = svelteObserver.verifyModuleTransform(svelteGraph, {
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
    requestId: 2,
    modulePath: `/@fs${hashFilePath}`,
    expectedRealPath: hashFilePath,
    expectedPreHash: sha256(preCode),
    expectedPostHash: sha256(postCode),
  })

  // Act 2: Cross-variant `?v=456` observation MUST NOT overwrite the bare `/events.js` observation
  const variantObserver = createViteTransformObserver()
  variantObserver.plugin.configResolved({
    plugins: [variantObserver.plugin, { name: 'vite:import-analysis' }],
  })
  variantObserver.plugin.buildStart.call({ parse: parseEstreeJs })
  // Plugin redirected import on bare `eventsPath`, then a clean fetch ran for `eventsPath?v=456`.
  variantObserver.plugin.transform.call(
    { environment: { name: 'client' }, parse: parseEstreeJs },
    rewrittenByPlugin,
    eventsPath,
  )
  variantObserver.plugin.transform.call(
    { environment: { name: 'client' }, parse: parseEstreeJs },
    preCode,
    `${eventsPath}?v=456`,
  )
  const variantGraph = {
    urlToModuleMap: new Map([
      [
        `/@fs${eventsPath}`,
        {
          id: eventsPath,
          file: eventsPath,
          transformResult: { code: evilPostCode },
        },
      ],
      [
        `/@fs${eventsPath}?v=456`,
        {
          id: `${eventsPath}?v=456`,
          file: eventsPath,
          transformResult: { code: postCode },
        },
      ],
    ]),
  }
  const bareRedirectRejected = variantObserver.verifyModuleTransform(
    variantGraph,
    {
      type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
      requestId: 3,
      modulePath: `/@fs${eventsPath}`,
      expectedRealPath: eventsPath,
      expectedPreHash: sha256(preCode),
      expectedPostHash: sha256(evilPostCode),
    },
  )

  // Act 3: Adversarial plugin chains (matching filter, string glob filter, spoofed core name with order:post, duplicate core tail, decoy observer by name) all FAIL CLOSED
  const tamperedRegExp = /\.svelte$/
  Object.defineProperty(tamperedRegExp, 'test', {
    value: () => true,
  })
  const adversarialChains: [string, readonly Record<string, unknown>[]][] = [
    [
      'RegExp with custom own test method (fail closed)',
      [
        {
          name: 'tampered-regexp-post',
          transform: {
            order: 'post',
            filter: { id: { include: [tamperedRegExp] } },
            handler: () => null,
          },
        },
        svelteObserver.plugin,
        { name: 'vite:import-analysis' },
      ],
    ],
    [
      'matching post filter',
      [
        {
          name: 'late-js-post',
          transform: {
            order: 'post',
            filter: { id: { include: [/\.js$/] } },
            handler: () => null,
          },
        },
        svelteObserver.plugin,
        { name: 'vite:import-analysis' },
      ],
    ],
    [
      'string glob post filter (fail closed)',
      [
        {
          name: 'glob-post',
          transform: {
            order: 'post',
            filter: { id: { include: ['**/*.svelte'] } },
            handler: () => null,
          },
        },
        svelteObserver.plugin,
        { name: 'vite:import-analysis' },
      ],
    ],
    [
      'spoofed core name with order:post',
      [
        {
          name: 'vite:client-inject',
          transform: { order: 'post', handler: () => null },
        },
        svelteObserver.plugin,
        { name: 'vite:import-analysis' },
      ],
    ],
    [
      'duplicate core tail name',
      [
        svelteObserver.plugin,
        { name: 'vite:client-inject' },
        { name: 'vite:client-inject' },
        { name: 'vite:import-analysis' },
      ],
    ],
    [
      'decoy observer by name only',
      [{ name: svelteObserver.plugin.name }, { name: 'vite:import-analysis' }],
    ],
  ]

  // Assert
  assert.equal(ssrGetterCalls, 0)
  assert.deepEqual(svelteVerified, { verified: true, changedLines: [1] })
  assert.deepEqual(pre63Rejected, { verified: false })
  assert.deepEqual(hashFileVerified, { verified: true, changedLines: [1] })
  assert.deepEqual(bareRedirectRejected, { verified: false })
  for (const [label, plugins] of adversarialChains) {
    svelteObserver.plugin.configureServer({
      environments: { client: { plugins } },
    })
    const verdict = svelteObserver.verifyModuleTransform(svelteGraph, {
      type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
      requestId: 10,
      modulePath: `/@fs${eventsPath}`,
      expectedRealPath: eventsPath,
      expectedPreHash: sha256(preCode),
      expectedPostHash: sha256(postCode),
    })
    assert.deepEqual(verdict, { verified: false }, `must reject ${label}`)
  }
})

test('forked viteLauncher answers positive verified:true transform evidence over real IPC', async (context) => {
  // Arrange
  const port = await freePort()
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vite-ipc-pos-')))
  context.after(() => removeTestFolder(root))
  const sourceFile = join(root, 'a.js')
  const preCode = "import { x } from './b.js';\nexport const y = x + 1;\n"
  const postCode = 'import { x } from "/src/b.js";\nexport const y = x + 1;\n'
  await writeFile(sourceFile, preCode)
  const launch = await launchStubVite(context, {
    port,
    transformFixture: {
      url: '/src/a.js',
      id: sourceFile,
      file: sourceFile,
      preCode,
      postCode,
    },
  })
  const started = await launch.started

  // Act
  const result = await requestViteModuleTransformEvidence(
    started.app,
    {
      modulePath: '/src/a.js',
      expectedRealPath: sourceFile,
      expectedPreHash: sha256(preCode),
      expectedPostHash: sha256(postCode),
    },
    5_000,
    launch.controller.signal,
  )

  // Assert
  assert.deepEqual(result, { verified: true, changedLines: [1] })
})

test('createCommentPositionChecker handles for-of/for-await regexes, member .with()/#return, labeled/switch blocks, division before regex, arrow blocks, hashbangs, Unicode whitespace/identifiers, CRLF lineEnd, and multi-comment lines', () => {
  // Arrange / Act / Assert 1: contextual `of` inside `for (...)`, `for await`, division before regex, labeled block, switch case block, arrow block
  const regexCases = [
    'for (const m of /[/*]/g.exec(path) ?? []) { use(m); }\nconst afterForOf = 1;',
    'async function f(xs) {\n  for await (const x of xs)\n    /\\/*/.test(x);\n  const afterForAwait = 1;\n}',
    'outer: {\n  break outer;\n}\n/[/*]/.test(s);\nconst afterLabel = 1;',
    'switch (k) {\n  case 1: {\n    a();\n  }\n  /[/*]/.test(s);\n  const afterSwitch = 1;\n}',
    'const y = a / /\\/*/.exec(s)[0];\nconst afterDivRegex = 1;',
    'const fn = () => { return 1; }\n/[/*]/.test(s);\nconst afterArrow = 1;',
    '\uFEFF/[//]/.test(s); const afterBom = 1;',
  ]
  for (const snippet of regexCases) {
    const lines = snippet.split('\n')
    const targetLineIndex = lines.findIndex((line) =>
      line.includes('const after'),
    )
    assert.ok(targetLineIndex >= 0, `missing target line in: ${snippet}`)
    const targetCol = lines[targetLineIndex]!.indexOf('const after')
    assert.ok(targetCol >= 0, `missing target col in: ${snippet}`)
    const checker = createCommentPositionChecker(snippet, {
      blockComments: true,
    })
    assert.equal(checker(targetLineIndex, targetCol), false, snippet)
  }

  // 1b: classic `for (let i = of / 2 /* ... */; ...)` keeps `/` as division because `of` follows `=`
  const classicForOfDiv =
    'for (let i = of / 2 /* multi\nstill comment */; i > 0; --i) { use(i); }\n'
  const classicForChecker = createCommentPositionChecker(classicForOfDiv, {
    blockComments: true,
  })
  assert.equal(classicForChecker(1, 0), true)
  assert.equal(classicForChecker(1, 18), false)

  // 2: member `.with()`, `.if()`, private `#return`, logical `||`/`&&` object literals, optional chaining `?.`, and non-ASCII identifiers keep `/` as division so trailing `//` stays a comment
  const divisionCommentCases: [string, number][] = [
    ['const x = arr.with(0, 1) / 2 // comment\n', 29],
    ['const x = obj.if(a) / b + "//" + "/*"; // real\n', 39],
    [
      'class C { #return = 4; m() { return this.#return / 2 // comment\n } }',
      53,
    ],
    ['const x = a || { valueOf() { return 4 } } / 2 // comment\n', 46],
    ['const x = a && { valueOf: () => 2 } / 2 // comment\n', 40],
    ['const x = a?.b / 2 // comment\n', 19],
    ['const caféreturn = 4;\nconst x = caféreturn / 2 // comment\n', 25],
  ]
  for (const [snippet, commentCol] of divisionCommentCases) {
    const lineIndex = snippet.includes('\nconst x = café') ? 1 : 0
    const checker = createCommentPositionChecker(snippet, {
      blockComments: true,
    })
    assert.equal(checker(lineIndex, commentCol), true, snippet)
  }

  // 3: hashbang line 0 is a comment and does not poison line 1
  const hashbang = '#!/usr/bin/env node\nconst afterShebang = 1;\n'
  const hashbangChecker = createCommentPositionChecker(hashbang)
  assert.equal(hashbangChecker(0, 0), true)
  assert.equal(hashbangChecker(0, 10), true)
  assert.equal(hashbangChecker(1, 0), false)

  // 4: CRLF `lineEnd` matches LF column bounds (col 11 out of bounds on 10-char line)
  const crlf = '/* note */\r\nconst x = 1'
  const lf = '/* note */\nconst x = 1'
  assert.equal(createCommentPositionChecker(crlf)(0, 11), false)
  assert.equal(createCommentPositionChecker(lf)(0, 11), false)
  assert.equal(createCommentPositionChecker(crlf)(0, 9), true)

  // 5: multi-comment lines (`/* a */ /* b */`, `/* a */ // b`) count col 0 as comment
  assert.equal(
    createCommentPositionChecker('/* a */ /* b */\nconst x = 1')(0, 0),
    true,
  )
  assert.equal(
    createCommentPositionChecker('/* a */ // b\nconst x = 1')(0, 0),
    true,
  )
})

test('viteLibraryRefusal reports sideEffects unknown when customEntryRan is true, createViteLibraryModuleSource masks/caps Content-Type, isHtmlContentType rejects unclosed quotes, isViteScriptOfModule preserves duplicate query order, and uppercase .JS + ?raw + abort behave cleanly', async (context) => {
  // 1. customEntryRan propagates sideEffects: 'unknown' without claiming sideEffects is none or no app code ran
  const customRefusals = [
    viteLibraryRefusal({
      reason: 'library-build-stale',
      packageRoot: 'playground/spa',
      library: '@scope/lib',
      file: 'packages/lib/src/a.js',
      customEntryRan: true,
    }),
    viteLibraryRefusal({
      reason: 'library-build-unmapped',
      cause: 'unverified-transform',
      packageRoot: 'playground/spa',
      library: '@scope/lib',
      file: 'packages/lib/src/a.js',
      customEntryRan: true,
    }),
    viteLibraryRefusal({
      reason: 'library-build-unmapped',
      cause: 'no-map',
      packageRoot: 'playground/spa',
      library: '@scope/lib',
      file: 'packages/lib/src/a.js',
      packed: { revision: '1234567890abcdef1234567890abcdef12345678' },
      customEntryRan: true,
    }),
  ]
  for (const refusal of customRefusals) {
    assert.equal(refusal.details?.sideEffects, 'unknown')
    assert.doesNotMatch(refusal.describe().recovery, /sideEffects is none/)
    assert.doesNotMatch(
      refusal.describe().recovery,
      /no page or application code ran/,
    )
    assert.match(refusal.describe().recovery, /details\.sideEffects is unknown/)
  }

  // 2. createViteLibraryModuleSource masks `.env` secrets and caps Content-Type at 80 chars
  const longHeader = `application/x-mysecretvalue-${'a'.repeat(120)}`
  const ctFixture = await startHttpFixture(context, () => ({
    status: 200,
    contentType: longHeader,
    body: '{}',
  }))
  const ctSource = createViteLibraryModuleSource({
    ownedOrigin: ctFixture.origin,
    entryPath: '/',
    libraryRealFolder: '/repo/packages/core',
    requestWalk: async () => ({ modules: [], optimizedLibrary: false }),
    mask: (text) => text.replaceAll('mysecretvalue', '[masked]'),
    signal: new AbortController().signal,
  })
  const ctError = await ctSource.list().then(
    () => undefined,
    (failure: unknown) => failure,
  )
  assert.ok(ctError instanceof StudyError)
  assert.equal(ctError.message.includes('mysecretvalue'), false)
  assert.match(ctError.message, /\[masked\]/)
  assert.match(ctError.message, /…, not text\/html/)

  // 3. isHtmlContentType rejects unclosed quoted parameter hiding comma-joined second header
  assert.equal(
    isHtmlContentType('text/html; a="unclosed, application/json'),
    false,
  )

  // 4. isViteScriptOfModule preserves relative order of duplicate parameter names while still matching reordered distinct parameters
  const sealedOrigin = ['http://127.0.0.1', '5173'].join(':')
  const localhostOrigin = ['http://localhost', '5173'].join(':')
  assert.equal(
    isViteScriptOfModule(
      `${sealedOrigin}/src/a.js?part=one&part=two`,
      `${localhostOrigin}/src/a.js?part=two&part=one`,
    ),
    false,
  )
  assert.equal(
    isViteScriptOfModule(
      `${sealedOrigin}/src/a.js?b=2&a=1`,
      `${localhostOrigin}/src/a.js?a=1&b=2`,
    ),
    true,
  )

  // 5. verifyViteServedSourceMatch handles uppercase `.JS` and selectViteLibraryCandidate excludes `?raw` from direct raw-JS fallback
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vite-upper-js-')))
  context.after(() => removeTestFolder(root))
  const upperPath = join(root, 'Events.JS')
  const diskText = "import { a } from './dep.js';\nexport const v = a;\n"
  const servedBody = 'import { a } from "/src/dep.js";\nexport const v = a;\n'
  await writeFile(upperPath, diskText)
  const mappings = buildIdentityMappings(servedBody.split('\n'))
  const servedJs = inlineMappedJs(servedBody, {
    version: 3,
    sources: ['Events.JS'],
    sourcesContent: [servedBody],
    names: [],
    mappings,
  })
  const upperUrlPath = viteFsUrlPath(upperPath)
  const upperMatch = await verifyViteServedSourceMatch({
    retained: servedBody,
    sourceText: diskText,
    javascript: servedJs,
    sourceCount: 1,
    mappings,
    modulePath: upperUrlPath,
    realPath: upperPath,
    citationRange: { startLine: 2, endLine: 2 },
    verifyImportRewrite: async () => ({ verified: true, changedLines: [1] }),
  })
  assert.deepEqual(upperMatch, { kind: 'verified-import-rewrite' })

  // `?raw` variant on a direct unbuilt JS file must NOT trigger `verifyImportRewrite` and must NOT give stale-build rebuild advice
  let rawVerifyCalls = 0
  const rawSelection = await selectViteLibraryCandidate({
    appRoot: root,
    stop: { realPath: upperPath, line: 2, citationEndLine: 2, text: diskText },
    ownedOrigin: sealedOrigin,
    source: {
      list: async () => ({
        modules: [`${upperUrlPath}?raw`],
        optimizedLibrary: false,
      }),
      read: async () => servedJs,
    },
    verifyImportRewrite: async () => {
      rawVerifyCalls += 1
      return { verified: true, changedLines: [1] }
    },
  })
  assert.equal(rawVerifyCalls, 0)
  assert.deepEqual(rawSelection, {
    kind: 'refused',
    facts: { reason: 'library-build-unmapped', cause: 'unverified-transform' },
  })

  // 6. sealViteLibraryStop rethrows abort error before converting WaitTimeoutError to deadline refusal
  const aborted = new AbortController()
  aborted.abort(new Error('run aborted'))
  const abortSealError = await sealViteLibraryStop({
    appRoot: root,
    packageRootRelative: '.',
    library: { name: 'lib', folder: '.', realFolder: root },
    repositoryRoot: root,
    source: { path: 'Events.JS', line: 2, column: 1, hash: sha256(diskText) },
    citationEndLine: 2,
    ownedOrigin: sealedOrigin,
    moduleSource: {
      list: async () => {
        throw new WaitTimeoutError('walk timed out')
      },
      read: async () => servedJs,
    },
    signal: aborted.signal,
  }).then(
    () => undefined,
    (failure: unknown) => failure,
  )
  assert.ok(abortSealError instanceof Error)
  assert.equal(abortSealError instanceof StudyError, false)
})
