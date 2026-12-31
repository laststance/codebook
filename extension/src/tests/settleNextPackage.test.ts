import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import type { DeclaredNextRun } from '../utils/nextBundlerOf'
import { rootNextPackage } from '../utils/resolveNextPackage'
import { settleNextPackage } from '../utils/settleNextPackage'

import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { createOperationsStudy } from './utils/createOperationsStudy'
import { removeTestFolder } from './utils/removeTestFolder'

/** A stand-in of Next's own configuration loader: it loads the project's next.config.js, a function included, and adds the defaults, as every Next version does. */
const CONFIG_LOADER = `exports.default = async (phase, folder) => {
  const loaded = require(require('node:path').join(folder, 'next.config.js'))
  const own = typeof loaded === 'function' ? await loaded(phase) : loaded
  return { distDir: '.next', basePath: '', i18n: null, pageExtensions: ['tsx', 'ts', 'jsx', 'js'], ...own }
}
`

/**
 * Creates an app with an installed Next, a configuration and one route folder.
 * @param config - The text of `next.config.js`.
 * @returns The app's folder, by its real path.
 */
async function appWith(
  context: TestContext,
  config: string,
  {
    version = '15.5.31',
    routes = 'pages',
    dev = 'next dev',
  }: { version?: string; routes?: string; dev?: string } = {},
): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-next-settings-')),
  )
  context.after(() => removeTestFolder(root))
  await mkdir(join(root, 'node_modules/next/dist/server'), { recursive: true })
  await mkdir(join(root, 'node_modules/next/dist/bin'))
  await writeFile(join(root, 'node_modules/next/dist/bin/next'), '')
  await mkdir(join(root, routes), { recursive: true })
  await writeFile(
    join(root, 'node_modules/next/package.json'),
    JSON.stringify({ name: 'next', version }),
  )
  await writeFile(
    join(root, 'node_modules/next/dist/server/config.js'),
    CONFIG_LOADER,
  )
  await writeFile(join(root, 'next.config.js'), config)
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ scripts: { dev } }),
  )
  return root
}

/** A run whose stops all follow an operation, as an ordinary question about a page declares them. */
function pageRun(): DeclaredNextRun {
  return {
    configuration: createOperationsStudy().configuration,
    libraryStopFiles: [],
  }
}

/** The journal entry of a Next whose own start uses webpack. */
function webpackByItself(version: string) {
  return {
    bundler: 'webpack',
    reason: `The dev script names no bundler, and Next ${version} starts with webpack by itself.`,
  }
}

/**
 * Settles the app as a run does before anything starts.
 * @returns The settled app, or the refusal, with what was journaled.
 */
async function settle(root: string, run = pageRun()) {
  const journal: unknown[] = []
  const answer = await settleNextPackage({
    nextPackage: rootNextPackage(root),
    run,
    node: process.execPath,
    signal: new AbortController().signal,
    record: (_type, detail) => journal.push(detail),
  }).catch((error: unknown) => error)
  return { answer, journal }
}

test('the build folder and the page extensions of the project are the ones its own Next reads from next.config', async (context) => {
  // Arrange: a configuration that is code, and prints while it loads.
  const root = await appWith(
    context,
    "console.log('loading'); module.exports = async () => ({ distDir: './out/web/', pageExtensions: ['page.tsx', 'mdx'] })",
  )
  // Act
  const { answer, journal } = await settle(root)
  // Assert
  assert.deepEqual(journal, [
    webpackByItself('15.5.31'),
    {
      version: '15.5.31',
      source: 'next.config',
      buildFolder: 'out/web',
      pageExtensions: ['page.tsx', 'mdx'],
    },
  ])
  assert.equal(Reflect.get(Object(answer), 'buildFolder'), 'out/web')
  assert.deepEqual(Reflect.get(Object(answer), 'pageExtensions'), [
    'page.tsx',
    'mdx',
  ])
})

for (const [version, buildFolder, dev] of [
  ['14.2.35', '.next', 'next dev'],
  ['16.5.3', '.next/dev', 'next dev --webpack'],
] as const)
  test(`a configuration that throws leaves Next ${version} its own build folder, and Next words the failure itself`, async (context) => {
    // Arrange
    const root = await appWith(context, "throw new Error('no key')", {
      version,
      dev,
    })
    // Act
    const { answer, journal } = await settle(root)
    // Assert
    assert.equal(Reflect.get(Object(answer), 'buildFolder'), buildFolder)
    assert.deepEqual(journal.slice(1), [
      {
        version,
        source: 'defaults',
        buildFolder,
        pageExtensions: ['tsx', 'ts', 'jsx', 'js'],
      },
    ])
  })

test('a project with settings a browser run cannot serve is refused before anything starts, all of them named', async (context) => {
  // Arrange
  const root = await appWith(
    context,
    "module.exports = { basePath: '/shop', i18n: { locales: ['en'], defaultLocale: 'en' }, distDir: '../build' }",
  )
  // Act
  const { answer, journal } = await settle(root)
  // Assert
  assert.ok(answer instanceof StudyError, String(answer))
  assert.equal(answer.code, 'NEXT_UNSUPPORTED_SETTING')
  assert.equal(
    answer.message,
    "This Next 15.5.31 project sets basePath (/shop) and i18n routing and a distDir that is no folder inside the app in its next.config. Codebook's browser run does not support that, so nothing was started; choose another page or project, or a local branch without the setting.",
  )
  assert.equal(answer.details?.sideEffects, 'none')
  assert.deepEqual(journal, [])
})

test('i18n routing, a setting of the Pages Router alone, does not refuse an app that has only App Router routes', async (context) => {
  // Arrange
  const root = await appWith(
    context,
    "module.exports = { i18n: { locales: ['en'], defaultLocale: 'en' } }",
    { routes: 'app' },
  )
  // Act
  const { answer } = await settle(root)
  // Assert
  assert.equal(Reflect.get(Object(answer), 'buildFolder'), '.next')
})

test('the configuration of a project whose Next is too old to run is not executed', async (context) => {
  // Arrange
  const root = await appWith(
    context,
    "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'ran'), '')",
    { version: '12.3.7' },
  )
  // Act
  await settle(root)
  // Assert
  await assert.rejects(access(join(root, 'ran')), { code: 'ENOENT' })
})

test('cancelling a run while its configuration loads ends the load with the abort reason', async (context) => {
  // Arrange
  const root = await appWith(
    context,
    'module.exports = () => new Promise(() => setInterval(() => {}, 1000))',
  )
  const controller = new AbortController()
  // Act
  const settled = settleNextPackage({
    nextPackage: rootNextPackage(root),
    run: pageRun(),
    node: process.execPath,
    signal: controller.signal,
    record: () => {},
  })
  setTimeout(() => controller.abort(new Error('Run cancelled')), 200)
  // Assert
  await assert.rejects(settled, { message: 'Run cancelled' })
})

for (const { folders, sourceFolder } of [
  { folders: ['app'], sourceFolder: '' },
  { folders: ['src/app'], sourceFolder: 'src' },
  { folders: ['pages', 'src/app'], sourceFolder: '' },
  { folders: ['src/pages', 'app'], sourceFolder: 'src' },
])
  // Value: protects=a stop in the middleware that Next really runs is taken for one; fails_when=any router folder in src moves the place, where Next 15.4 and older look beside the Pages Router's; hosted finding of pull request 552
  test(`the project's proxy stands beside ${folders.join(' and not beside ')}`, async (context) => {
    // Arrange
    const [first = 'app', ...others] = folders
    const root = await appWith(context, 'module.exports = {}', {
      routes: first,
      version: '15.3.5',
    })
    await Promise.all(
      others.map((folder) => mkdir(join(root, folder), { recursive: true })),
    )

    // Act
    const { answer } = await settle(root)

    // Assert
    assert.equal(Reflect.get(Object(answer), 'sourceFolder'), sourceFolder)
  })

// Value: protects=the build is read from the folder where the run's Next writes it, also in a project whose next.config chooses the folder by the bundler; fails_when=the settings are read without the variable that `next dev` sets, or are kept from the bundler the run does not use; no_claim=a run on Turbopack, which the part "road" of Cycle 0227 lets start
test('a run on webpack reads the settings again when the application itself starts with Turbopack', async (context) => {
  // Arrange
  const root = await appWith(
    context,
    "module.exports = { distDir: process.env.TURBOPACK ? 'out-' + process.env.TURBOPACK : 'out-webpack' }",
    { version: '16.5.3', routes: 'app' },
  )
  // Act
  const { answer, journal } = await settle(root, {
    configuration: createConfiguredStudy().configuration,
    libraryStopFiles: [],
  })
  // Assert
  assert.equal(Reflect.get(Object(answer), 'buildFolder'), 'out-webpack')
  assert.deepEqual(journal, [
    {
      bundler: 'webpack',
      reason:
        'The dev script names no bundler, and Next 16.5.3 starts with Turbopack by itself. Codebook still needs webpack here: the configuration has version 1.',
    },
    {
      version: '16.5.3',
      source: 'next.config',
      buildFolder: 'out-webpack',
      pageExtensions: ['tsx', 'ts', 'jsx', 'js'],
    },
  ])
})

// Value: protects=an ordinary run starts with the application's own Turbopack and reads the build folder that its configuration chooses for it; fails_when=anything turns the run back to webpack, or the stops are looked for in webpack's folder; seam=what Next sets while it loads next.config
test('a run on Turbopack keeps the settings that the application has with it', async (context) => {
  // Arrange
  const root = await appWith(
    context,
    "module.exports = { distDir: process.env.TURBOPACK ? 'out-' + process.env.TURBOPACK : 'out-webpack' }",
    { version: '16.5.3', routes: 'app' },
  )
  // Act
  const { answer, journal } = await settle(root)
  // Assert
  assert.equal(Reflect.get(Object(answer), 'buildFolder'), 'out-auto')
  assert.deepEqual(journal, [
    {
      bundler: 'turbopack',
      reason:
        'The dev script names no bundler, and Next 16.5.3 starts with Turbopack by itself.',
    },
    {
      version: '16.5.3',
      source: 'next.config',
      buildFolder: 'out-auto',
      pageExtensions: ['tsx', 'ts', 'jsx', 'js'],
    },
  ])
})

// Value: protects=an application that its next.config builds with Rspack, or turns to webpack, runs as its author runs it, and the learner reads which one it is; fails_when=it is refused, or called Turbopack, and its stops are looked for in files nobody wrote; seam=what Next's own withRspack does (packages/next-rspack/index.js at 15.5.9 and 16.5.3) in a next.config; no_claim=a run on Rspack itself (its modules were sealed by hand, 2027-01-01)
test('an application whose next.config switches the bundler runs with that bundler and says so', async (context) => {
  // Arrange
  const toRspack =
    "if (process.env.TURBOPACK === 'auto') delete process.env.TURBOPACK\nif (!process.env.TURBOPACK) process.env.NEXT_RSPACK = 'true'\nmodule.exports = {}"
  const cases = [
    { version: '16.5.3', config: toRspack },
    { version: '15.5.9', config: toRspack },
    {
      version: '16.5.3',
      config: 'delete process.env.TURBOPACK\nmodule.exports = {}',
    },
  ]
  // Act
  const bundlers: unknown[] = []
  for (const { version, config } of cases) {
    const root = await appWith(context, config, { version, routes: 'app' })
    // The run journals its bundler first.
    bundlers.push((await settle(root)).journal[0])
  }
  // Assert
  assert.deepEqual(bundlers, [
    {
      bundler: 'webpack',
      reason:
        "The dev script names no bundler, and Next 16.5.3 starts with Turbopack by itself. The project's next.config then switches to Rspack, whose build Codebook reads as one of webpack.",
    },
    {
      bundler: 'webpack',
      reason:
        "The dev script names no bundler, and Next 15.5.9 starts with webpack by itself. The project's next.config then switches to Rspack, whose build Codebook reads as one of webpack.",
    },
    {
      bundler: 'webpack',
      reason:
        "The dev script names no bundler, and Next 16.5.3 starts with Turbopack by itself. The project's next.config then switches to webpack.",
    },
  ])
})
