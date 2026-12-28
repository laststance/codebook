import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { NEXT_DEV_WEBPACK_ADAPTER } from '../nextDevWebpackAdapter'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { createBundleVerifier } from '../utils/createBundleVerifier'
import { createNextPagesDiscoveryCache } from '../utils/createNextPagesDiscoveryCache'
import { rootNextPackage, withNextSettings } from '../utils/resolveNextPackage'

import { browserChunk, serverChunk } from './utils/nextPagesBuildHarness'
import { removeTestFolder } from './utils/removeTestFolder'

const PAGE = 'export default async function Garden() { return null }\n'
const ACTION = "'use server'\nexport async function water() { return 1 }\n"
const BUTTON = "'use client'\nexport function Water() { return null }\n"
const SHED =
  'export const getServerSideProps = async () => ({ props: {} })\nexport default function Shed() { return null }\n'

/**
 * Builds a module as Next 13 and 14 evaluate it: the map names the original by webpack's own address, with a namespace and a hash, not by its path on disk.
 * @param address - The module's address without its scheme, e.g. `(rsc)/./app/page.tsx`.
 * @param namespace - The app's name on the server, `_N_E` in the browser.
 * @param source - The original's text.
 * @param firstLine - The first of its lines that is mapped, 1-based: the page's data function is no part of its browser module.
 */
function earlierModule(
  address: string,
  namespace: string,
  source: string,
  firstLine = 1,
): string {
  const lines = source
    .trimEnd()
    .split('\n')
    .slice(firstLine - 1)
  const map = {
    version: 3,
    file: address,
    sources: [
      `webpack://${namespace}/${address.replace(/^\([^)]*\)\//, '')}?1a2b`,
    ],
    sourcesContent: [source],
    names: [],
    mappings: lines
      .map((_, index) => (index > 0 || firstLine === 2 ? 'AACA' : 'AAAA'))
      .join(';'),
    sourceRoot: '',
  }
  return `${lines.map((_, index) => `work${index}();`).join('\n')}\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n//# sourceURL=webpack-internal:///${address}\n`
}

/**
 * Writes an app with the development build of Next 14: `.next` itself, Pages modules without a layer, and maps that name webpack's addresses.
 * @returns The function that seals one stop as the run does.
 */
async function appBuiltByNext14(context: TestContext) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-next-14-build-')),
  )
  context.after(() => removeTestFolder(root))
  const chunks = [
    'app/page',
    'static/chunks/app/page.js',
    'app-pages-internals:static/chunks/app-pages-internals.js',
  ]
  const files = {
    'app/page.tsx': PAGE,
    'app/actions.ts': ACTION,
    'components/water.tsx': BUTTON,
    'pages/shed.tsx': SHED,
    '.next/server/app-paths-manifest.json': '{"/page":"app/page.js"}',
    '.next/server/app/page_client-reference-manifest.js': `globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST["/page"]=${JSON.stringify({ clientModules: { '/app/components/water.tsx': { id: 'w', chunks } } })}`,
    '.next/server/app/page.js': serverChunk({
      '(rsc)/./app/page.tsx': earlierModule(
        '(rsc)/./app/page.tsx',
        'garden',
        PAGE,
      ),
      '(action-browser)/./app/actions.ts': earlierModule(
        '(action-browser)/./app/actions.ts',
        'garden',
        ACTION,
      ),
      '(ssr)/./components/water.tsx': earlierModule(
        '(ssr)/./components/water.tsx',
        'garden',
        BUTTON,
      ),
    }).replace(
      'exports.modules = {',
      `exports.modules = {\n"(rsc)/./components/water.tsx":\n((module, exports, require) => {\nmodule.exports = createProxy("/app/components/water.tsx")\n/***/ }),`,
    ),
    '.next/static/chunks/app/page.js': browserChunk('app/page', {
      '(app-pages-browser)/./components/water.tsx': earlierModule(
        '(app-pages-browser)/./components/water.tsx',
        '_N_E',
        BUTTON,
      ),
    }),
    '.next/static/chunks/app-pages-internals.js': browserChunk(
      'app-pages-internals',
      {},
    ),
    '.next/server/pages-manifest.json': '{"/shed":"pages/shed.js"}',
    '.next/server/pages/shed.js': serverChunk({
      './pages/shed.tsx': earlierModule('./pages/shed.tsx', 'garden', SHED),
    }),
    '.next/build-manifest.json': JSON.stringify({
      pages: { '/_app': [], '/shed': ['static/chunks/pages/shed.js'] },
    }),
    '.next/static/chunks/pages/shed.js': browserChunk('pages/shed', {
      './pages/shed.tsx': earlierModule('./pages/shed.tsx', '_N_E', SHED, 2),
    }),
  }
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  const nextPackage = withNextSettings(rootNextPackage(root), {
    buildFolder: '.next',
    pageExtensions: ['tsx', 'ts', 'jsx', 'js'],
  })
  const nextRoute = {
    route: '/shed',
    entrySource: 'pages/shed.tsx',
    cache: createNextPagesDiscoveryCache(),
  }
  return {
    root,
    seal: (
      path: string,
      text: string,
      line: number,
      execution: 'browser' | 'server-action',
    ) =>
      NEXT_DEV_WEBPACK_ADAPTER.readBundle({
        workspace: root,
        nextPackage,
        source: { path, hash: sha256(text), line, column: 1 },
        citationEndLine: line,
        entryPath: path.startsWith('pages/') ? '/shed' : '/',
        execution,
        signal: new AbortController().signal,
        ownedOrigin: 'http://127.0.0.1:9',
        record: () => {},
        ...(path.startsWith('pages/') ? { nextRoute } : {}),
      }),
  }
}

test('every kind of stop is sealed from a build of Next 14, under the address its debugger reports', async (context) => {
  // Arrange
  const { root, seal } = await appBuiltByNext14(context)
  // Act
  const sealed = await Promise.all([
    seal('app/page.tsx', PAGE, 1, 'server-action'),
    seal('app/actions.ts', ACTION, 2, 'server-action'),
    seal('components/water.tsx', BUTTON, 2, 'browser'),
    seal('pages/shed.tsx', SHED, 1, 'server-action'),
    seal('pages/shed.tsx', SHED, 2, 'browser'),
  ])
  // Assert
  assert.deepEqual(
    sealed.map(({ bundle, layer }) => [bundle.scriptUrl, layer]),
    [
      ['webpack-internal:///(rsc)/./app/page.tsx', 'rsc'],
      [
        'webpack-internal:///(action-browser)/./app/actions.ts',
        'action-browser',
      ],
      [
        'webpack-internal:///(app-pages-browser)/./components/water.tsx',
        undefined,
      ],
      ['webpack-internal:///./pages/shed.tsx', 'pages-dir-node'],
      ['webpack-internal:///./pages/shed.tsx', undefined],
    ],
  )
  // The sealed maps name the file on disk, so a line of it finds its place in the script.
  assert.deepEqual(
    sealed.map(({ bundle }) => JSON.parse(bundle.sourceMap).sources),
    [
      [join(root, 'app/page.tsx')],
      [join(root, 'app/actions.ts')],
      [join(root, 'components/water.tsx')],
      [join(root, 'pages/shed.tsx')],
      [join(root, 'pages/shed.tsx')],
    ],
  )
  assert.deepEqual(
    createBundleVerifier(sealed[1].bundle).mappedPositions(2, 2),
    {
      positions: [{ line: 2, column: 1 }],
      complete: true,
    },
  )
})

test('a client component of a Next 14 app is refused as a server stop, since only the browser runs it', async (context) => {
  // Arrange
  const { seal } = await appBuiltByNext14(context)
  // Act
  const refusal = await seal(
    'components/water.tsx',
    BUTTON,
    2,
    'server-action',
  ).catch((error: unknown) => error)
  // Assert
  assert.equal(Reflect.get(Object(refusal), 'code'), 'NEXT_STOP_NOT_SEALED')
})
