import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import * as ts from 'typescript'

import { CONFIGURED_PROFILE } from '../configuredProfile'
import {
  API_VERSION,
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
import { viteModuleIdentityKey } from '../utils/viteModuleIdentityKey'
import { createViteTransformObserver } from '../utils/viteTransformObserver'
import { viteHelp } from '../viteHelp'
import { viteLibraryRefusal } from '../viteLibraryRefusals'
import { viteRefusal } from '../viteRefusals'

import {
  createViteRepository,
  freePort,
  type StubViteBehavior,
} from './utils/createViteRepository'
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

/** Encodes a signed integer as a single VLQ field for constructing exact synthetic source maps in tests. */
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

/** Builds a real 1:1 identity VLQ `mappings` string (with optional boundary columns per line) matching Vite's synthetic map format. */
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

/** Launches the compiled Vite launcher against a stub Vite repository with optional custom `entryPath`. */
async function launchStubVite(
  context: TestContext,
  behavior: StubViteBehavior,
  entryPath = '/',
) {
  const repository = await createViteRepository(context)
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
      /started and stopped the owned Vite server/,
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

test('launchViteDevelopmentServer accepts standalone appType custom serving HTML and refuses non-HTML while stopping the server', async (context) => {
  // Arrange
  const okPort = await freePort()
  const okLaunch = await launchStubVite(context, {
    port: okPort,
    config: { appType: 'custom' },
    entryResponse: {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><script type="module" src="/src/main.tsx"></script>',
    },
  })
  const badPort = await freePort()
  const badLaunch = await launchStubVite(context, {
    port: badPort,
    config: { appType: 'custom' },
    entryResponse: {
      status: 200,
      contentType: 'application/json',
      body: '{"status":"api-only"}',
    },
  })

  // Act
  const startedOk = await okLaunch.started
  const readyOrigin = await startedOk.app.ready(okLaunch.controller.signal, '/')
  const startedBad = await badLaunch.started
  const badError = await startedBad.app
    .ready(badLaunch.controller.signal, '/')
    .then(
      () => undefined,
      (failure: unknown) => failure,
    )
  await startedBad.app.close()

  // Assert
  assert.equal(readyOrigin, `http://127.0.0.1:${okPort}`)
  assert.ok(badError instanceof StudyError)
  assert.equal(badError.code, 'VITE_UNSUPPORTED')
  assert.deepEqual(badError.details, {
    reason: 'custom-app-not-html',
    entryPath: '/',
    status: 200,
    sideEffects: 'unknown',
  })
  assert.match(
    badError.describe().recovery,
    /started and stopped the owned Vite server/,
  )
  await assert.rejects(fetch(`http://127.0.0.1:${badPort}/`))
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
      { name: observer.plugin.name },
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
        { file: eventsPath, transformResult: { code: postCode } },
      ],
      [
        `/@fs${eventsPath}?raw`,
        { file: eventsPath, transformResult: { code: postCode } },
      ],
      [
        `/@fs${distPath}`,
        { file: distPath, transformResult: { code: postCode } },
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
      { name: dirtyObserver.plugin.name },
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
// 6. Launcher IPC schema validation & API 1.59 / skill 1.1.4 parity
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

test('API 1.59, skill 1.1.4, help, protocol, configuredProfile, and README stay aligned on standalone appType custom and direct raw-JS import-rewrite sealing', async () => {
  // Arrange
  const help = viteHelp()
  const protocolSource = await readFile(PROTOCOL_PATH, 'utf8')
  const readme = await readFile(README_PATH, 'utf8')
  const skillEntry = await readBundledSkillFile('SKILL.md')
  const browserRef = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )

  // Act / Assert
  assert.equal(API_VERSION, '1.59')
  assert.equal(VITE_CUSTOM_APP_TYPE_MINIMUM_API, '1.59')
  assert.ok(
    CONFIGURED_PROFILE.scope.includes('standalone appType custom HTML servers'),
  )
  assert.ok(CONFIGURED_PROFILE.scope.includes('since API 1.59'))
  assert.ok(protocolSource.includes('API 1.59'))
  assert.ok(
    help.viteSupport.supported.some((line) => line.includes('"custom"')),
  )
  assert.ok(
    help.viteSupport.supported.some((line) =>
      line.includes('vite:import-analysis'),
    ),
  )
  assert.ok(readme.includes('with **MCP API 1.59**'))
  assert.ok(readme.includes('API 1.59 is additive:'))
  assert.ok(readme.includes('updates to **1.1.4**'))
  assert.ok(skillEntry.includes('metadata:\n  version: "1.1.4"\n'))
  assert.ok(browserRef.includes('appType: "custom"'))
})
