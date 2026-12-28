import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  walkViteLibraryModules,
  type ViteWalkEnvironment,
} from '../utils/walkViteLibraryModules'

import { removeTestFolder } from './utils/removeTestFolder'

/** One module of a scripted graph. */
type ScriptedModule = {
  file: string | null
  code?: string
  imports?: string[]
  throws?: boolean
}

/** Builds a fake Vite client environment over a scripted graph and records every transformed URL. */
function fakeEnvironment(
  graph: Record<string, ScriptedModule>,
  extra: Partial<ViteWalkEnvironment> = {},
): { environment: ViteWalkEnvironment; transformed: string[] } {
  const transformed: string[] = []
  const environment: ViteWalkEnvironment = {
    async transformRequest(url) {
      const module = graph[url]
      if (!module || module.throws) throw new Error(`cannot transform ${url}`)
      transformed.push(url)
      return { code: module.code ?? '' }
    },
    moduleGraph: {
      async getModuleByUrl(url) {
        const module = graph[url]
        if (!module || !transformed.includes(url)) return undefined
        return {
          file: module.file,
          staticImportedUrls: new Set(module.imports ?? []),
        }
      },
    },
    ...extra,
  }
  return { environment, transformed }
}

// protects=a library stop in an app on Vite 4, whose modules name what they import as modules and hold no list of addresses; fails_when=the walk ends at the entry and every library stop there is refused as not found; no_claim=real Vite 4
test('follows the imports of a Vite that lists modules in place of addresses', async () => {
  // Arrange
  const files: Record<string, { file: string; imports: string[] }> = {
    '/src/main.js': { file: '/repo/app/src/main.js', imports: ['/@fs/lib.js'] },
    '/@fs/lib.js': { file: '/repo/lib/lib.js', imports: [] },
  }
  const environment: ViteWalkEnvironment = {
    transformRequest: async () => ({ code: '' }),
    moduleGraph: {
      getModuleByUrl: async (url) => ({
        file: files[url]!.file,
        importedModules: new Set(
          files[url]!.imports.map((imported) => ({ url: imported })),
        ),
      }),
    },
  }
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.js'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(result.modules, ['/@fs/lib.js'])
})

// protects=a re-export chain and a dynamic-import target inside the library are all listed, in walk order; fails_when=the walk stops at the entry's direct imports or ignores staticImportedUrls of library modules; no_claim=real Vite (a fake environment stands in for it; E1 measured the real graph)
test('lists the library modules an app reaches through a re-export chain and an import() target, in walk order', async () => {
  // Arrange
  const { environment } = fakeEnvironment({
    '/src/main.tsx': {
      file: '/repo/app/src/main.tsx',
      imports: ['/@fs/repo/lib/index.js'],
    },
    '/@fs/repo/lib/index.js': {
      file: '/repo/lib/index.js',
      imports: ['/@fs/repo/lib/query.js'],
    },
    '/@fs/repo/lib/query.js': {
      file: '/repo/lib/query.js',
      imports: ['/@fs/repo/lib/lazy.js?t=5'],
    },
    '/@fs/repo/lib/lazy.js?t=5': { file: '/repo/lib/lazy.js' },
  })
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.tsx'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(result, {
    modules: [
      '/@fs/repo/lib/index.js',
      '/@fs/repo/lib/query.js',
      '/@fs/repo/lib/lazy.js?t=5',
    ],
    optimizedLibrary: false,
  })
})

// protects=an import cycle ends and each module is listed once; fails_when=the walk loops forever or lists a module twice; no_claim=real Vite
test('ends on an import cycle and lists each library module once', async () => {
  // Arrange
  const { environment, transformed } = fakeEnvironment({
    '/src/main.tsx': {
      file: '/repo/app/src/main.tsx',
      imports: ['/@fs/repo/lib/a.js', '/@fs/repo/lib/b.js'],
    },
    '/@fs/repo/lib/a.js': {
      file: '/repo/lib/a.js',
      imports: ['/@fs/repo/lib/b.js'],
    },
    '/@fs/repo/lib/b.js': {
      file: '/repo/lib/b.js',
      imports: ['/@fs/repo/lib/a.js', '/src/main.tsx'],
    },
  })
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.tsx'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(result.modules, ['/@fs/repo/lib/a.js', '/@fs/repo/lib/b.js'])
  assert.deepEqual(transformed, [
    '/src/main.tsx',
    '/@fs/repo/lib/a.js',
    '/@fs/repo/lib/b.js',
  ])
})

// protects=a pre-bundled dependency and Vite's own client helpers are never transformed; fails_when=the walk transforms /node_modules/.vite/, /@vite/client or /@react-refresh URLs; no_claim=that real Vite lists them in the graph (the fake lists them on purpose)
test('never transforms an optimized dependency or a Vite client helper', async () => {
  // Arrange
  const { environment, transformed } = fakeEnvironment({
    '/src/main.tsx': {
      file: '/repo/app/src/main.tsx',
      imports: [
        '/node_modules/.vite/deps/react.js?v=abc',
        '/@vite/client',
        '/@react-refresh',
        '/@fs/repo/lib/index.js',
      ],
    },
    '/node_modules/.vite/deps/react.js?v=abc': {
      file: '/repo/app/node_modules/.vite/deps/react.js',
    },
    '/@vite/client': { file: '/repo/vite/client.mjs' },
    '/@react-refresh': { file: '/repo/vite/refresh.js' },
    '/@fs/repo/lib/index.js': { file: '/repo/lib/index.js' },
  })
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.tsx'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(transformed, ['/src/main.tsx', '/@fs/repo/lib/index.js'])
  assert.deepEqual(result.modules, ['/@fs/repo/lib/index.js'])
})

// protects=a module whose file sits in the optimizer's cache folder is not listed or followed even when its URL looks ordinary; fails_when=the cacheDir check is dropped; no_claim=real Vite
test('does not follow a module whose file lies in the optimizer cache folder', async () => {
  // Arrange
  const { environment } = fakeEnvironment(
    {
      '/src/main.tsx': {
        file: '/repo/app/src/main.tsx',
        imports: ['/deps/chunk.js'],
      },
      '/deps/chunk.js': {
        file: '/repo/app/cache/deps/chunk.js',
        imports: ['/@fs/repo/lib/index.js'],
      },
      '/@fs/repo/lib/index.js': { file: '/repo/lib/index.js' },
    },
    { config: { cacheDir: '/repo/app/cache' } },
  )
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.tsx'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(result.modules, [])
})

// protects=optimizedLibrary is true only when an optimized dependency's source lies inside the library; fails_when=the flag is always false, always true, or ignores src; no_claim=real Vite's metadata object (the fake carries the same {src,file} entries)
test('reports optimizedLibrary true only when an optimized dependency has its source inside the library', async () => {
  // Arrange
  const react = {
    src: '/repo/node_modules/react/index.js',
    file: '/c/react.js',
  }
  const { environment: withLibrary } = fakeEnvironment(
    {},
    {
      depsOptimizer: {
        metadata: {
          optimized: {
            react,
            lib: { src: '/repo/lib/build/index.js', file: '/c/lib.js' },
          },
        },
      },
    },
  )
  const { environment: withoutLibrary } = fakeEnvironment(
    {},
    { depsOptimizer: { metadata: { optimized: { react } } } },
  )
  const { environment: withoutOptimizer } = fakeEnvironment({})
  const command = { entries: [], libraryFolder: '/repo/lib' }
  // Act
  const results = [
    (await walkViteLibraryModules(withLibrary, command)).optimizedLibrary,
    (await walkViteLibraryModules(withoutLibrary, command)).optimizedLibrary,
    (await walkViteLibraryModules(withoutOptimizer, command)).optimizedLibrary,
  ]
  // Assert
  assert.deepEqual(results, [true, false, false])
})

// protects=a library deep inside a large app is found: the walk visits every module, however many there are; fails_when=a number of modules ends it; no_claim=the bounds in bytes and time
test('reaches a library module behind 2,000 modules of the app', async () => {
  // Arrange
  const modules: Record<string, ScriptedModule> = {
    '/src/m1999.tsx': {
      file: '/repo/app/m1999.tsx',
      imports: ['/@fs/repo/lib/a.js'],
    },
    '/@fs/repo/lib/a.js': { file: '/repo/lib/a.js' },
  }
  for (let index = 0; index < 1_999; index += 1)
    modules[`/src/m${index}.tsx`] = {
      file: `/repo/app/m${index}.tsx`,
      imports: [`/src/m${index + 1}.tsx`],
    }
  const { environment } = fakeEnvironment(modules)
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/m0.tsx'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(result, {
    modules: ['/@fs/repo/lib/a.js'],
    optimizedLibrary: false,
  })
})

// protects=the walk ends once the files that hold the stops are served, so a large app does not use up the setup time; fails_when=the rest of the graph is still transformed, or the answer lists modules that were only passed on the way; no_claim=builds, whose files have other names
test('ends as soon as every stop file is served', async () => {
  // Arrange
  const { environment, transformed } = fakeEnvironment({
    '/src/main.tsx': {
      file: '/repo/app/main.tsx',
      imports: ['/@fs/repo/lib/index.ts', '/src/late.tsx'],
    },
    '/@fs/repo/lib/index.ts': {
      file: '/repo/lib/index.ts',
      imports: ['/@fs/repo/lib/a.ts'],
    },
    '/src/late.tsx': { file: '/repo/app/late.tsx', imports: ['/src/x.tsx'] },
    '/@fs/repo/lib/a.ts': { file: '/repo/lib/a.ts' },
    '/src/x.tsx': { file: '/repo/app/x.tsx' },
  })
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.tsx'],
    libraryFolder: '/repo/lib',
    stopFiles: ['/repo/lib/a.ts'],
  })
  // Assert
  assert.deepEqual(result.modules, ['/@fs/repo/lib/a.ts'])
  assert.equal(transformed.includes('/src/x.tsx'), false)
})

// protects=a component file that Vite serves in several parts does not end the walk at its first part, since the stop may lie in another; fails_when=only the first module is listed; no_claim=which part the stop is sealed in
test('goes on after a component file that imports its own parts', async () => {
  // Arrange
  const { environment } = fakeEnvironment({
    '/@fs/repo/lib/A.vue': {
      file: '/repo/lib/A.vue',
      imports: ['/@fs/repo/lib/A.vue?vue&type=script&lang.tsx'],
    },
    '/@fs/repo/lib/A.vue?vue&type=script&lang.tsx': {
      file: '/repo/lib/A.vue',
    },
  })
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/@fs/repo/lib/A.vue'],
    libraryFolder: '/repo/lib',
    stopFiles: ['/repo/lib/A.vue'],
  })
  // Assert
  assert.deepEqual(result.modules, [
    '/@fs/repo/lib/A.vue',
    '/@fs/repo/lib/A.vue?vue&type=script&lang.tsx',
  ])
})

// protects=a walk that has read the byte limit stops and names the bytes bound; fails_when=transformed code is not counted in UTF-8 bytes; no_claim=the production limit (a limit of 10 bytes is injected)
test('stops once the transformed code reaches the byte limit and names the bytes bound', async () => {
  // Arrange
  const { environment } = fakeEnvironment({
    '/src/main.tsx': {
      file: '/repo/app/main.tsx',
      // 4 characters, 12 bytes in UTF-8
      code: '日本語。',
      imports: ['/@fs/repo/lib/a.js'],
    },
    '/@fs/repo/lib/a.js': { file: '/repo/lib/a.js' },
  })
  // Act
  const result = await walkViteLibraryModules(
    environment,
    { entries: ['/src/main.tsx'], libraryFolder: '/repo/lib' },
    { codeLimitBytes: 10 },
  )
  // Assert
  assert.deepEqual(result, {
    modules: [],
    optimizedLibrary: false,
    bound: 'bytes',
  })
})

// protects=a walk that outlasts its deadline stops and names the deadline bound; fails_when=the clock is not read before each transform; no_claim=real elapsed time (a scripted clock stands in, so no test waits 15 s)
test('stops at the deadline of an injected clock and names the deadline bound', async () => {
  // Arrange
  const { environment } = fakeEnvironment({
    '/src/main.tsx': {
      file: '/repo/app/main.tsx',
      imports: ['/@fs/repo/lib/a.js'],
    },
    '/@fs/repo/lib/a.js': { file: '/repo/lib/a.js' },
  })
  // The clock reads 0 at the start and before the entry, then 20 s before the second module.
  const clockReadings = [0, 0, 20_000]
  let readCount = 0
  // Act
  const result = await walkViteLibraryModules(
    environment,
    { entries: ['/src/main.tsx'], libraryFolder: '/repo/lib' },
    {
      deadlineMs: 15_000,
      now: () => clockReadings[Math.min(readCount++, 2)]!,
    },
  )
  // Assert
  assert.deepEqual(result, {
    modules: [],
    optimizedLibrary: false,
    bound: 'deadline',
  })
})

// protects=a sibling folder that shares the library's name prefix is not part of the library; fails_when=the folder test is a string prefix; no_claim=real Vite
test('does not list a module of a sibling folder that shares the library folder name prefix', async () => {
  // Arrange
  const { environment } = fakeEnvironment({
    '/src/main.tsx': {
      file: '/repo/app/main.tsx',
      imports: ['/@fs/repo/lib-other/x.js', '/@fs/repo/lib/y.js'],
    },
    '/@fs/repo/lib-other/x.js': { file: '/repo/lib-other/x.js' },
    '/@fs/repo/lib/y.js': { file: '/repo/lib/y.js' },
  })
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.tsx'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(result.modules, ['/@fs/repo/lib/y.js'])
})

// protects=a module reached through a symlink into the library is matched by its real path; fails_when=the file is compared without realpath; no_claim=Windows junctions (a POSIX symlink is used)
test('lists a module whose file is a symlink into the library folder', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-walk-')))
  context.after(() => removeTestFolder(root))
  await mkdir(join(root, 'lib'), { recursive: true })
  await mkdir(join(root, 'app/node_modules'), { recursive: true })
  await writeFile(join(root, 'lib/index.js'), 'export {}')
  await symlink(join(root, 'lib'), join(root, 'app/node_modules/lib'))
  const { environment } = fakeEnvironment({
    '/src/main.tsx': {
      file: join(root, 'app/main.tsx'),
      imports: ['/node_modules/lib/index.js'],
    },
    '/node_modules/lib/index.js': {
      file: join(root, 'app/node_modules/lib/index.js'),
    },
  })
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.tsx'],
    libraryFolder: join(root, 'lib'),
  })
  // Assert
  assert.deepEqual(result.modules, ['/node_modules/lib/index.js'])
})

// protects=a module whose transform throws is skipped with its imports and the walk continues; fails_when=one failing transform ends or fails the whole walk; no_claim=real Vite errors
test('skips a module whose transform throws and keeps walking the others', async () => {
  // Arrange
  const { environment } = fakeEnvironment({
    '/src/main.tsx': {
      file: '/repo/app/main.tsx',
      imports: ['/@fs/repo/lib/broken.js', '/@fs/repo/lib/ok.js'],
    },
    '/@fs/repo/lib/broken.js': {
      file: '/repo/lib/broken.js',
      throws: true,
      imports: ['/@fs/repo/lib/hidden.js'],
    },
    '/@fs/repo/lib/hidden.js': { file: '/repo/lib/hidden.js' },
    '/@fs/repo/lib/ok.js': { file: '/repo/lib/ok.js' },
  })
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.tsx'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(result.modules, ['/@fs/repo/lib/ok.js'])
})

// protects=one transform that never answers ends the walk with the deadline bound instead of hanging until the extension times out; fails_when=the deadline is checked only between transforms; no_claim=real elapsed time (a scripted timer fires at once) and real Vite (the fake transform never settles)
test('answers the deadline bound when one transform never settles', async () => {
  // Arrange
  const { environment } = fakeEnvironment({})
  environment.transformRequest = () => new Promise(() => undefined)
  const requestedDelays: number[] = []
  // Act
  const result = await walkViteLibraryModules(
    environment,
    { entries: ['/src/main.tsx'], libraryFolder: '/repo/lib' },
    {
      deadlineMs: 15_000,
      now: () => 0,
      startTimer: (callback, delayMs) => {
        requestedDelays.push(delayMs)
        setImmediate(callback)
        return () => undefined
      },
    },
  )
  // Assert
  assert.deepEqual(result, {
    modules: [],
    optimizedLibrary: false,
    bound: 'deadline',
  })
  assert.deepEqual(requestedDelays, [15_000])
})

// protects=the deadline timer is cancelled once a transform answers in time, so no timer outlives the walk; fails_when=the timer is left running; no_claim=real timers (a scripted timer records the cancel)
test('cancels the deadline timer of every transform that answers in time', async () => {
  // Arrange
  const { environment } = fakeEnvironment({
    '/src/main.tsx': { file: '/repo/app/main.tsx' },
  })
  let started = 0
  let cancelled = 0
  // Act
  const result = await walkViteLibraryModules(
    environment,
    { entries: ['/src/main.tsx'], libraryFolder: '/repo/lib' },
    {
      startTimer: () => {
        started += 1
        return (): void => {
          cancelled += 1
        }
      },
    },
  )
  // Assert
  assert.deepEqual(result, { modules: [], optimizedLibrary: false })
  assert.deepEqual({ started, cancelled }, { started: 1, cancelled: 1 })
})

// protects=one library file reached under two URLs is listed once under the first URL; fails_when=modules are de-duplicated by URL only; no_claim=real Vite (a fake graph names the same file under a ?t= and a ?v= URL)
test('lists a library file once when it is reached under two URLs', async () => {
  // Arrange
  const { environment } = fakeEnvironment({
    '/src/main.tsx': {
      file: '/repo/app/main.tsx',
      imports: ['/@fs/repo/lib/a.js?t=1', '/@fs/repo/lib/a.js?v=2'],
    },
    '/@fs/repo/lib/a.js?t=1': { file: '/repo/lib/a.js' },
    '/@fs/repo/lib/a.js?v=2': { file: '/repo/lib/a.js' },
  })
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.tsx'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(result.modules, ['/@fs/repo/lib/a.js?t=1'])
})

// protects=a library reached only through a plugin's virtual module is still listed; fails_when=the walk skips /@id/__x00__ or /@id/virtual: URLs with their imports; no_claim=real Vite (the fake graph names a generated module with no file)
test('lists a library module reached only through a plugin virtual module', async () => {
  // Arrange
  const { environment, transformed } = fakeEnvironment({
    '/src/main.js': {
      file: '/repo/app/main.js',
      imports: ['/@id/__x00__virtual:routes', '/@vite/client'],
    },
    '/@id/__x00__virtual:routes': {
      file: null,
      imports: ['/@fs/repo/lib/build/a.js'],
    },
    '/@vite/client': { file: '/repo/vite/client.mjs' },
    '/@fs/repo/lib/build/a.js': { file: '/repo/lib/build/a.js' },
  })
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.js'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(result.modules, ['/@fs/repo/lib/build/a.js'])
  assert.equal(transformed.includes('/@vite/client'), false)
})

// protects=a ?raw variant reached first does not hide the executable module of the same file, in either order; fails_when=modules are de-duplicated by real file path alone; no_claim=real Vite (a fake graph names both URLs)
for (const [label, imports] of [
  ['raw first', ['/@fs/repo/lib/a.js?raw', '/@fs/repo/lib/a.js']],
  ['plain first', ['/@fs/repo/lib/a.js', '/@fs/repo/lib/a.js?raw']],
] as const) {
  test(`lists both the plain and the ?raw module of one file (${label})`, async () => {
    // Arrange
    const { environment } = fakeEnvironment({
      '/src/main.tsx': { file: '/repo/app/main.tsx', imports: [...imports] },
      '/@fs/repo/lib/a.js?raw': { file: '/repo/lib/a.js' },
      '/@fs/repo/lib/a.js': { file: '/repo/lib/a.js' },
    })
    // Act
    const result = await walkViteLibraryModules(environment, {
      entries: ['/src/main.tsx'],
      libraryFolder: '/repo/lib',
    })
    // Assert
    assert.deepEqual(result.modules, imports)
  })
}

// protects=the cache-busting t, v and import parameters never make a second module; fails_when=the identity key keeps them; no_claim=real Vite
test('lists one module once when URLs differ only by t, v and import parameters', async () => {
  // Arrange
  const { environment } = fakeEnvironment({
    '/src/main.tsx': {
      file: '/repo/app/main.tsx',
      imports: [
        '/@fs/repo/lib/a.js?import&t=1',
        '/@fs/repo/lib/a.js?v=2',
        '/@fs/repo/lib/a.js',
      ],
    },
    '/@fs/repo/lib/a.js?import&t=1': { file: '/repo/lib/a.js' },
    '/@fs/repo/lib/a.js?v=2': { file: '/repo/lib/a.js' },
    '/@fs/repo/lib/a.js': { file: '/repo/lib/a.js' },
  })
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.tsx'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(result.modules, ['/@fs/repo/lib/a.js?import&t=1'])
})

// protects=the optimizer cache folder is compared by real path, so a cacheDir given through a symlink still keeps pre-bundled files out; fails_when=the cacheDir is only path-resolved while the file is a real path; no_claim=Windows junctions (a POSIX symlink is used)
test('does not follow a cache-folder module when cacheDir is a symlink to the real folder', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-walk-')))
  context.after(() => removeTestFolder(root))
  await mkdir(join(root, 'realCache/deps'), { recursive: true })
  await writeFile(join(root, 'realCache/deps/chunk.js'), 'export {}')
  await symlink(join(root, 'realCache'), join(root, 'cacheLink'))
  const { environment } = fakeEnvironment(
    {
      '/src/main.tsx': {
        file: join(root, 'app/main.tsx'),
        imports: ['/deps/chunk.js'],
      },
      '/deps/chunk.js': {
        file: join(root, 'realCache/deps/chunk.js'),
        imports: ['/@fs/repo/lib/index.js'],
      },
      '/@fs/repo/lib/index.js': { file: '/repo/lib/index.js' },
    },
    { config: { cacheDir: join(root, 'cacheLink') } },
  )
  // Act
  const result = await walkViteLibraryModules(environment, {
    entries: ['/src/main.tsx'],
    libraryFolder: '/repo/lib',
  })
  // Assert
  assert.deepEqual(result.modules, [])
})
