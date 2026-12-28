import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type { DevelopmentApp } from '../developmentServerAdapter'
import { StudyError } from '../errors'
import { createLaravelAdapter } from '../laravelDevAdapter'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { resolveLaravelPackage } from '../utils/resolveLaravelPackage'
import {
  type LaravelPublicStop,
  sealLaravelPublicStop,
} from '../utils/sealLaravelPublicStop'

import { folderWith } from './utils/folderWith'
import {
  BUILT_CART,
  BUILT_FILES,
  CART_MAPPINGS,
  CART_SOURCE,
} from './utils/laravelProject'
import { laravelStartRequest } from './utils/laravelRealRun'

const ORIGIN = 'http://localhost:52011'
const SCRIPT = 'public/build/assets/cart-a1.js'

/** Seals a stop in the second line of a file over a project with these files; a refusal reads as its reason and sentence. */
async function sealed(
  context: TestContext,
  files: Record<string, string>,
  stop: Partial<LaravelPublicStop> & { path: string; text?: string },
) {
  const project = await folderWith(files)
  context.after(() => project.dispose())
  const { text = files[stop.path] ?? '', ...changes } = stop
  return sealLaravelPublicStop({
    packageRoot: project.folder,
    source: { path: stop.path, hash: sha256(text), line: 2, column: 1 },
    citationEndLine: 2,
    origin: ORIGIN,
    signal: context.signal,
    refuse: (reason, message) =>
      new StudyError('LARAVEL_REFUSED', `${reason}: ${message}`),
    ...changes,
  }).then(
    ({ bundle }) => ({
      url: bundle.scriptUrl,
      source: bundle.sourcePath.replace(project.folder, '<repo>'),
      javascript: bundle.javascript,
      map: JSON.parse(
        bundle.sourceMap.replaceAll(project.folder, '<repo>'),
      ) as Record<string, unknown>,
    }),
    (error: unknown) => {
      assert.ok(error instanceof StudyError, String(error))
      return error.message
    },
  )
}

/** A map of the built script that names these sources; the cart is the last of them. */
const mapOf = (sources: string[], content: string | null = CART_SOURCE) =>
  JSON.stringify({
    version: 3,
    sources,
    sourcesContent: sources.map(() => content),
    names: [],
    mappings:
      sources.length === 1
        ? CART_MAPPINGS
        : CART_MAPPINGS.replace('AAAA', 'ACAA'),
  })

// Value: protects=a stop in the learner's source pauses in the script that was built from it, and the editor opens the learner's file; fails_when=the served script is changed, its address is wrong, or the map names a file of the build; no_claim=js-debug's own reading of the map
test('a stop in a source is found in the one built script whose map names it', async (context) => {
  // Act
  const found = await sealed(context, BUILT_FILES, {
    path: 'resources/js/cart.js',
  })
  // Assert
  assert.deepEqual(found, {
    url: 'http://localhost:52011/build/assets/cart-a1.js',
    source: '<repo>/resources/js/cart.js',
    javascript: BUILT_CART,
    map: {
      version: 3,
      file: '',
      sourceRoot: '',
      sources: ['<repo>/resources/js/cart.js'],
      sourcesContent: [CART_SOURCE],
      names: [],
      mappings: CART_MAPPINGS,
    },
  })
})

// Value: protects=the builds that Laravel projects have: Vite's, Laravel Mix's with webpack's names, and maps that stand in the script; fails_when=a map in one of these forms is not read, or another file of the same name is taken for the stop's; no_claim=eval-source-map, whose code stands in strings
test('a source is known by the name that Vite, webpack or an inline map gives it', async (context) => {
  // Arrange
  const inline = (map: string): string =>
    BUILT_CART.replace(
      'cart-a1.js.map',
      `data:application/json;charset=utf-8;base64,${Buffer.from(map).toString('base64')}`,
    )
  const withMap = (map: string) => ({
    ...BUILT_FILES,
    [`${SCRIPT}.map`]: map,
  })
  const projects = [
    withMap(mapOf(['webpack:///./resources/js/cart.js'])),
    withMap(mapOf(['webpack://shop/./resources/js/cart.js?1a2b'])),
    withMap(mapOf(['../a.js', '../../../resources/js/cart.js'])),
    withMap(
      JSON.stringify({
        ...JSON.parse(mapOf(['js/cart.js'])),
        sourceRoot: '../../../resources/',
      }),
    ),
    {
      ...BUILT_FILES,
      [SCRIPT]: inline(mapOf(['../../../resources/js/cart.js'])),
    },
    withMap(mapOf(['../../../other/js/cart.js'])),
  ]
  // Act
  const found = await Promise.all(
    projects.map((files) =>
      sealed(context, files, { path: 'resources/js/cart.js' }),
    ),
  )
  // Assert
  assert.deepEqual(
    found.map((answer) =>
      typeof answer === 'string' ? answer.slice(0, 9) : answer.map.sources,
    ),
    [
      ['<repo>/resources/js/cart.js'],
      ['<repo>/resources/js/cart.js'],
      ['webpack-source:///0', '<repo>/resources/js/cart.js'],
      ['<repo>/resources/js/cart.js'],
      ['<repo>/resources/js/cart.js'],
      'stop-file',
    ],
  )
})

// Value: protects=a stop that the built page would never reach, or would show at the wrong line, is told with what the learner does; fails_when=an old build, a script without a map or one of two copies is taken; no_claim=none
test('a stop that the built scripts cannot show is refused with the way out', async (context) => {
  // Arrange
  const path = 'resources/js/cart.js'
  const twice = {
    ...BUILT_FILES,
    'public/build/assets/page-b2.js': BUILT_CART.replace('cart-a1', 'page-b2'),
    'public/build/assets/page-b2.js.map':
      BUILT_FILES['public/build/assets/cart-a1.js.map'],
  }
  // Act
  const answers = [
    await sealed(
      context,
      { [path]: CART_SOURCE, [SCRIPT]: 'function total(){}\n' },
      { path },
    ),
    await sealed(
      context,
      {
        ...BUILT_FILES,
        [`${SCRIPT}.map`]: mapOf(['../../../resources/js/cart.js'], 'old\n'),
      },
      { path },
    ),
    await sealed(context, twice, { path }),
    await sealed(context, BUILT_FILES, {
      path,
      source: { path, hash: sha256(CART_SOURCE), line: 3, column: 1 },
      citationEndLine: 3,
    }),
    await sealed(context, BUILT_FILES, { path, text: 'cited before\n' }),
    await sealed(context, BUILT_FILES, { path: 'resources/js/none.js' }),
  ]
  // Assert
  assert.deepEqual(answers, [
    'stop-file: No script below `public/` has a source map that names "resources/js/cart.js", so Codebook cannot find its lines in the code that the page runs. Built scripts have one after `build: { sourcemap: true }` in the Vite config, or `mix.sourceMaps()` under Laravel Mix, and a new build. Without one, declare stops in PHP alone.',
    'stop-file: The page\'s scripts were built from another version of "resources/js/cart.js" than the one that stands there now. Build them again (`npm run build`), then start again.',
    'stop-file: The code of "resources/js/cart.js" stands in 2 built scripts, `public/build/assets/cart-a1.js` and `public/build/assets/page-b2.js`, and Codebook cannot tell which of them the page runs. Declare the stop in a file that is built into one script, or in PHP.',
    'stop-line: `public/build/assets/cart-a1.js`, the script that the page runs, holds no code of "resources/js/cart.js" line 3. Take a line where a statement begins.',
    '"resources/js/cart.js" holds other bytes than the article cites.',
    'stop-file: "resources/js/none.js" could not be read as a text of the application: it is not there, a link leads to it, or it is too long.',
  ])
})

// Value: protects=a build that keeps its maps in a folder of their own, whose sources are named from that folder; fails_when=they are looked for from the script's folder, and the learner reads that no script names their file; no_claim=a tool that names them otherwise than the format says
test('a source is looked for from the folder of the map, and from that of the script for a map inside it', async (context) => {
  // Arrange
  const script = (map: string): string =>
    BUILT_CART.replace('cart-a1.js.map', map)
  const named = mapOf(['../../../resources/js/cart.js'])
  const inline = mapOf(['../../resources/js/cart.js'])
  const files: Record<string, string>[] = [
    {
      'public/js/cart.js': script('maps/cart.js.map'),
      'public/js/maps/cart.js.map': named,
    },
    {
      'public/js/cart.js': script('/maps/js/cart.js.map?v=2'),
      'public/maps/js/cart.js.map': named,
    },
    {
      'public/js/cart.js': script(
        `data:application/json;base64,${Buffer.from(inline).toString('base64')}`,
      ),
    },
  ]
  // Act
  const found = await Promise.all(
    files.map((built) =>
      sealed(
        context,
        { 'resources/js/cart.js': CART_SOURCE, ...built },
        { path: 'resources/js/cart.js' },
      ),
    ),
  )
  // Assert
  assert.deepEqual(
    found.map((answer) => (typeof answer === 'string' ? answer : answer.url)),
    Array(3).fill('http://localhost:52011/js/cart.js'),
  )
})

// Value: protects=a learner whose build leaves the sources out of its maps learns what the build has to write, instead of building the same again and again; fails_when=missing evidence is told as an old build, or an old build as missing evidence; no_claim=which tool built the script
test('a map without the text of its sources is told as such, and never as an old build', async (context) => {
  // Arrange
  const path = 'resources/js/cart.js'
  const source = '../../../resources/js/cart.js'
  const { sourcesContent: _texts, ...bare } = JSON.parse(mapOf([source]))
  const maps = [
    JSON.stringify(bare),
    mapOf([source], null),
    // webpack names a file once for each part of it; one of them holds an older text.
    JSON.stringify({
      ...bare,
      sources: [source, source],
      sourcesContent: [null, 'old\n'],
    }),
  ]
  // Act
  const answers = await Promise.all(
    maps.map((map) =>
      sealed(context, { ...BUILT_FILES, [`${SCRIPT}.map`]: map }, { path }),
    ),
  )
  // Assert
  const withoutText =
    'stop-file: The source map of `public/build/assets/cart-a1.js` names "resources/js/cart.js" and does not hold its text (`sourcesContent`), so Codebook cannot tell whether the script was built from the file as it stands now. Building again changes that only when the build writes the text into the map: without `sourcemapExcludeSources` in the Vite config, without a `nosources-` devtool in webpack, with `inlineSources` in TypeScript.'
  assert.deepEqual(answers, [
    withoutText,
    withoutText,
    'stop-file: The page\'s scripts were built from another version of "resources/js/cart.js" than the one that stands there now. Build them again (`npm run build`), then start again.',
  ])
})

// Value: protects=an application whose web root holds what its visitors uploaded; fails_when=those files end the search before the built script is read, and the learner is told that no script names their file; no_claim=how long the search takes
test('a built script is found behind thousands of uploaded files', async (context) => {
  // Arrange
  const uploads = Object.fromEntries(
    Array.from({ length: 10_001 }, (_, index) => [
      `public/avatars/${index}.png`,
      '',
    ]),
  )
  // Act
  const found = await sealed(
    context,
    { ...uploads, ...BUILT_FILES },
    { path: 'resources/js/cart.js' },
  )
  // Assert
  assert.ok(typeof found !== 'string', String(found))
  assert.equal(found.url, 'http://localhost:52011/build/assets/cart-a1.js')
})

// Value: protects=a script somebody wrote into the web root pauses at its own lines; fails_when=its map moves a line, its address loses a letter, or a built script or a page is taken for one; no_claim=a script inside a Blade page
test('a script of the web root is its own source', async (context) => {
  // Arrange
  const text = 'const rate = 2\nconst sum = 3 * rate\n'
  // Act
  const own = await sealed(
    context,
    { 'public/js/my cart.js': text },
    { path: 'public/js/my cart.js' },
  )
  const built = await sealed(context, BUILT_FILES, { path: SCRIPT })
  const page = await sealed(
    context,
    { 'public/a.html': 'a\nb\n' },
    { path: 'public/a.html' },
  )
  // Assert
  assert.ok(typeof own !== 'string', String(own))
  assert.equal(own.url, 'http://localhost:52011/js/my%20cart.js')
  assert.equal(own.javascript, text)
  assert.deepEqual(own.map.sources, ['<repo>/public/js/my cart.js'])
  assert.match(
    String(built),
    /^stop-file: "public\/build\/assets\/cart-a1\.js" is a built script with a source map, and the editor shows the files it was built from\./,
  )
  assert.match(
    String(page),
    /^stop-file: "public\/a\.html" is no script of its own/,
  )
})

// Value: protects=the browser's debugger finds the learner's files behind the scripts that PHP serves, and one that a build writes anew during the start is not shown at old lines; fails_when=js-debug looks below the wrong folder, a script with another query is another script, or a changed source is sealed; no_claim=js-debug itself
test('the adapter of a page without a dev server seals, maps and knows the scripts that PHP serves', async (context) => {
  // Arrange
  const project = await folderWith({ ...BUILT_FILES, artisan: '' })
  context.after(() => project.dispose())
  const vitePackage = await resolveLaravelPackage(project.folder, undefined)
  const adapter = createLaravelAdapter(() => ({
    from: 'public',
    publicStopFiles: [],
  }))
  let app: DevelopmentApp | undefined
  context.after(() => app?.close())
  const { port, page } = await adapter.start(
    await laravelStartRequest(
      project.folder,
      context.signal,
      (given) => (app = given),
    ),
  )
  const read = (line: number) =>
    adapter.readBundle({
      workspace: project.folder,
      vitePackage,
      source: {
        path: 'resources/js/cart.js',
        hash: sha256(CART_SOURCE),
        line,
        column: 1,
      },
      citationEndLine: line,
      entryPath: '/',
      execution: 'browser',
      ownedOrigin: `http://127.0.0.1:${port}`,
      record: () => undefined,
      signal: context.signal,
    })
  // Act
  const { bundle } = await read(2)
  const failure = await read(3).catch((error: unknown) => error)
  const fields = adapter.browserDebugFields('/repo')
  // It returns at once: a process without a Vite would never say that it settled.
  await adapter.waitForServerSettled(app!, 1, context.signal)
  // Assert
  assert.equal(page?.origin, `http://localhost:${port}`)
  assert.equal(
    bundle.scriptUrl,
    `http://localhost:${port}/build/assets/cart-a1.js`,
  )
  assert.equal(bundle.javascript, BUILT_CART)
  assert.equal(
    adapter.isScriptOfModule(bundle.scriptUrl, `${bundle.scriptUrl}?id=1`),
    true,
  )
  assert.equal(
    adapter.isScriptOfModule(
      bundle.scriptUrl,
      `http://localhost:${port}/build/other.js`,
    ),
    false,
  )
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'LARAVEL_SERVER_FAILED')
  assert.equal(failure.details?.reason, 'script-changed')
  assert.deepEqual(fields, {
    webRoot: '/repo/public',
    sourceMaps: true,
    perScriptSourcemaps: 'yes',
    sourceMapPathOverrides: {
      'webpack:///./*': '/repo/*',
      'webpack://?:*/./*': '/repo/*',
      'webpack://?:*/*': '/repo/*',
    },
  })
})

// Value: protects=beside Vite's modules a stop in a file of the web root is bound at the address where PHP serves it; fails_when=js-debug looks for it below the project's folder, where another file can stand; no_claim=js-debug itself
test('beside a dev server the browser finds a script of the web root by its own address', () => {
  // Arrange
  const adapter = createLaravelAdapter(() => ({
    from: 'dev-server',
    publicStopFiles: ['public/js/cart.js'],
  }))
  // Act
  const fields = adapter.browserDebugFields('/repo')
  // Assert
  assert.equal(fields.webRoot, '/repo')
  assert.deepEqual(fields.pathMapping, {
    '/@fs/': '/',
    '/js/cart.js': '/repo/public/js/cart.js',
  })
})
