import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { BundleSource } from '../repositoryBundle'
import { chunkStartPatternOf } from '../utils/chunkStartPatternOf'
import { compiledNameReader } from '../utils/compiledNameReader'
import { fromBuildFolder } from '../utils/fromBuildFolder'
import { ownModuleText } from '../utils/ownModuleText'
import { rootNextPackage } from '../utils/resolveNextPackage'
import { turbopackChunkFiles } from '../utils/turbopackChunkFiles'
import { turbopackServerMaps } from '../utils/turbopackDebugFields'
import { turbopackLayersOfFile } from '../utils/turbopackLayersOfFile'
import { turbopackScriptOf } from '../utils/turbopackScriptOf'

import { mappingsOf } from './utils/libraryBuildHarness'
import { madeTurbopackChunk, placeOf } from './utils/madeTurbopackChunk'
import { removeTestFolder } from './utils/removeTestFolder'

/** The build folder of a made-up shop. */
async function builtShop(context: TestContext): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-chunk-files-')),
  )
  context.after(() => removeTestFolder(root))
  const buildFolder = join(root, '.next')
  await mkdir(join(buildFolder, 'server/chunks/ssr'), { recursive: true })
  return buildFolder
}

// Value: protects=the look at each held script tells which files it holds, whatever signs their paths have; fails_when=an encoded name is compared as it is written, so the script of the learner's page counts as one without it; no_claim=what runs in it
test('the files of a script are read from the map beside it', async (context) => {
  // Arrange
  const buildFolder = await builtShop(context)
  const name = '[root-of-the-server]__4d676f19._.js'
  await writeFile(
    join(buildFolder, 'server/chunks/ssr', `${name}.map`),
    JSON.stringify({
      version: 3,
      sources: [],
      sections: [
        { map: { sources: ['file:///shop/app/%5Bid%5D/a%20b.tsx'] } },
        { map: { sources: [] } },
        { map: { sources: ['turbopack:///[turbopack]/shared/runtime.ts'] } },
      ],
    }),
  )

  // Act
  const files = await turbopackChunkFiles(
    `file://${buildFolder}/server/chunks/ssr/%5Broot-of-the-server%5D__4d676f19._.js`,
    buildFolder,
  )
  const withoutMap = await turbopackChunkFiles(
    `file://${buildFolder}/server/chunks/[turbopack]_runtime.js`,
    buildFolder,
  )
  const outside = await turbopackChunkFiles(
    'file:///shop/node_modules/next/dist/server/next.js',
    buildFolder,
  )

  // Assert
  assert.deepEqual(files, ['/shop/app/[id]/a b.tsx'])
  assert.deepEqual(withoutMap, [])
  assert.deepEqual(outside, [])
})

// Value: protects=the first visit that Edge middleware serves before Next 16.5: its script counts as one with the stop's file, so the server is held until the debugger has placed the stop; fails_when=a map that names no folder counts as one without the learner's files, and the visit races the debugger
test('the files of a script of the Edge runtime are all those that its map can mean', async (context) => {
  // Arrange
  const buildFolder = await builtShop(context)
  const shop = join(buildFolder, '..')
  await mkdir(join(buildFolder, 'server/edge/chunks'), { recursive: true })
  await writeFile(
    join(buildFolder, 'server/edge/chunks/_guard._.js.map'),
    JSON.stringify({
      version: 3,
      sources: [],
      sections: [
        { map: { sources: ['turbopack:///[project]/middleware.ts'] } },
      ],
    }),
  )

  // Act
  const files = await turbopackChunkFiles(
    `file://${buildFolder}/server/edge/chunks/_guard._.js`,
    buildFolder,
  )

  // Assert
  assert.deepEqual(files.slice(0, 2), [
    join(buildFolder, 'middleware.ts'),
    join(shop, 'middleware.ts'),
  ])
})

// Value: protects=the server is held at its own scripts alone, in the folder that the project's settings name for the build; fails_when=a project with a distDir, or Next 15 without `dev`, is never held, or the page's scripts and Next's own are held too
test('the scripts that hold a server’s modules are known by the build folder', () => {
  // Arrange
  const patterns = [
    chunkStartPatternOf('.next/dev'),
    chunkStartPatternOf('.next'),
    chunkStartPatternOf('build out/web'),
    chunkStartPatternOf('build%out/dev'),
  ].map((pattern) => new RegExp(pattern))

  // Act
  const known = [
    patterns[0]!.test('file:///shop/.next/dev/server/chunks/ssr/_a1._.js'),
    patterns[1]!.test('file:///shop/.next/server/chunks/%5Broot%5D__b._.js'),
    patterns[2]!.test('file:///shop/build%20out/web/server/chunks/_c._.js'),
    patterns[3]!.test('file:///shop/build%25out/dev/server/chunks/_d._.js'),
    // Those of the Edge runtime, which its host names by their path.
    patterns[0]!.test('/shop/.next/dev/server/edge/chunks/_e._.js'),
  ]
  const others = [
    patterns[0]!.test('file:///shop/.next/dev/server/app/page.js'),
    patterns[0]!.test('http://localhost:3000/_next/static/chunks/_a1._.js'),
    patterns[0]!.test('file:///shop/xnext/dev/server/chunks/ssr/_a1._.js'),
  ]

  // Assert
  assert.deepEqual(known, [true, true, true, true, true])
  assert.deepEqual(others, [false, false, false])
})

// Value: protects=nothing that a learner keeps or a chat reads names the folders of the learner's machine, whatever the build folder is called; fails_when=the folder is looked for as it is named in an address, which writes some signs otherwise
test('an address in the build folder is told without the folders before it', () => {
  // Act
  const told = [
    fromBuildFolder('file:///Users/ann/.next/dev/server/a.js', '.next/dev'),
    fromBuildFolder(
      'file:///Users/ann/build%20cache/50%25/server/a.js',
      'build cache/50%',
    ),
    fromBuildFolder(
      '/Users/ann/build cache/50%/server/a.js',
      'build cache/50%',
    ),
    fromBuildFolder('http://localhost:3000/_next/a.js', '.next/dev'),
  ]

  // Assert
  assert.deepEqual(told, [
    '.next/dev/server/a.js',
    'build%20cache/50%25/server/a.js',
    'build cache/50%/server/a.js',
    'http://localhost:3000/_next/a.js',
  ])
})

// Value: protects=the server's debugger reads the maps of the build alone; fails_when=it looks for those of packages, or of another folder than the one Next builds into
test("the server's maps are read from the build folder alone", () => {
  // Act
  const server = turbopackServerMaps(rootNextPackage('/no/such/shop'))

  // Assert
  assert.deepEqual(server, [
    '/no/such/shop/.next/dev/**',
    '!**/node_modules/**',
  ])
})

// Value: protects=the evidence of a stop and the script a chat asks for hold the stop's own module and no other file's code, at the places the map names; fails_when=a whole chunk is kept with other files in it, or the places move
test('of a script with many modules the stop’s own is kept, at its places', () => {
  // Arrange
  const javascript = 'secretOfAnother()\n;(() => {\n  total()\n})'
  const start = javascript.indexOf('() => {')

  // Act
  const kept = ownModuleText({
    javascript,
    ownPart: { start, end: javascript.length - 1 },
  })

  // Assert
  assert.equal(kept, '\n  () => {\n  total()\n}')
  assert.deepEqual(
    placeOf(kept, 'total()'),
    placeOf(javascript, 'total()', 'Another'),
  )
  assert.equal(ownModuleText({ javascript }), javascript)
})

// Value: protects=a helper compiled twice is known in both layers of one script, and a file whose path only ends alike is another one; fails_when=the first copy answers for the file, so the server is let go before the copy that counts
test('the layers of a file in a script are all told', () => {
  // Arrange
  const read = turbopackScriptOf({
    ...madeTurbopackChunk([
      {
        name: '[project]/lib/orders.ts [app-ssr] (ecmascript)',
        code: 'a()',
        source: { address: 'file:///shop/lib/orders.ts', text: 'a()' },
      },
      { name: '[project]/lib/orders.ts [app-rsc] (ecmascript)', code: 'a()' },
      {
        name: '[project]/old/lib/orders.ts [middleware] (ecmascript)',
        code: 'a()',
      },
    ]),
    scriptUrl: 'file:///shop/.next/dev/server/chunks/ssr/_a1._.js',
    chunkPath: '/shop/.next/dev/server/chunks/ssr/_a1._.js',
  })
  assert.ok(read.kind === 'script')

  // Act
  const layers = turbopackLayersOfFile(read.script, '/shop/lib/orders.ts')

  // Assert
  assert.deepEqual([...layers].sort(), ['app-rsc', 'app-ssr'])
})

const RATES = '__TURBOPACK__imported__module__$5b$project$5d2f$rates$2e$ts__'

/** What a proven pause seals of a module that imports `status` and `rate as factor`, and has one function with a variable `status` of its own. */
function moduleWithImports(uses: readonly { ran: string; read: string }[]) {
  const source = [
    "import { status, rate as factor } from './rates'",
    'use(status); use(factor)',
    'const own = (status) => status',
  ].join('\n')
  const javascript = uses.map(({ ran }) => ran).join('\n')
  const names = ['status']
  const bundle: BundleSource = {
    sourcePath: '/shop/a.ts',
    mapSource: '/shop/a.ts',
    scriptUrl: 'file:///shop/.next/dev/server/chunks/a._.js',
    source,
    javascript,
    sourceMap: JSON.stringify({
      version: 3,
      sources: ['/shop/a.ts'],
      sourcesContent: [source],
      names,
      mappings: mappingsOf(
        uses.map(({ read }) => {
          const { line, column } = placeOf(source, read)
          return [{ genCol: 0, srcLine: line, srcCol: column }]
        }),
      ),
    }),
    chunkPath: '',
    chunkHash: '0'.repeat(64),
    ownPart: { start: 0, end: javascript.length },
  }
  return bundle
}

/** A frame whose function has these variables, in a page that has a `status` of its own. */
const frameWith = (variables: readonly string[]) => ({
  frame: {
    location: { scriptId: '7', lineNumber: 0, columnNumber: 0 },
    scopeChain: [
      {
        type: 'local' as const,
        object: { type: 'object' as const, objectId: 'own' },
      },
      {
        type: 'global' as const,
        object: { type: 'object' as const, objectId: 'page' },
      },
    ],
  },
  propertiesOf: async (objectId: string) => ({
    result: (objectId === 'own' ? variables : ['status']).map((name) => ({
      name,
      configurable: true,
      enumerable: true,
    })),
  }),
})

// Value: protects=an inspected import has the value the code reads, or none with a reason, and never the page's own `status`; fails_when=the plain name is evaluated on the frame, whose global object has one
test('an import is read through its compiled expression or not at all', async () => {
  // Arrange
  const known = moduleWithImports([
    { ran: `${RATES}["status"]`, read: 'status); use' },
    { ran: `${RATES}["rate"]`, read: 'factor)' },
  ])
  const unknown = moduleWithImports([{ ran: 'other()', read: 'use(status)' }])
  const paths = ['status', 'factor.length', 'order']

  // Act
  const readKnown = await compiledNameReader({
    bundle: known,
    paths,
    ...frameWith([]),
  })
  const readUnknown = await compiledNameReader({
    bundle: unknown,
    paths,
    ...frameWith([]),
  })

  // Assert
  assert.deepEqual(paths.map(readKnown), [
    { kind: 'renamed', compiledPath: `${RATES}["status"]` },
    { kind: 'renamed', compiledPath: `${RATES}["rate"].length` },
    undefined,
  ])
  assert.deepEqual(readUnknown('status'), { kind: 'unknown-import' })
})

// Value: protects=a parameter that has the name of an import is the one the learner sees at the line; fails_when=the import's value is shown for the parameter's
test('a variable of the paused function comes before an import of its name', async () => {
  // Arrange
  const bundle = moduleWithImports([
    { ran: `${RATES}["status"]`, read: 'status); use' },
  ])

  // Act
  const read = await compiledNameReader({
    bundle,
    paths: ['status'],
    ...frameWith(['status']),
  })

  // Assert
  assert.equal(read('status'), undefined)
})
