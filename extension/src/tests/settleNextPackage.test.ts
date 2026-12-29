import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { rootNextPackage } from '../utils/resolveNextPackage'
import { settleNextPackage } from '../utils/settleNextPackage'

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
  { version = '15.5.31', routes = 'pages' } = {},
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
  return root
}

/**
 * Settles the app as a run does before anything starts.
 * @returns The settled app, or the refusal, with what was journaled.
 */
async function settle(root: string) {
  const journal: unknown[] = []
  const answer = await settleNextPackage({
    nextPackage: rootNextPackage(root),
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

for (const [version, buildFolder] of [
  ['14.2.35', '.next'],
  ['16.5.3', '.next/dev'],
] as const)
  test(`a configuration that throws leaves Next ${version} its own build folder, and Next words the failure itself`, async (context) => {
    // Arrange
    const root = await appWith(context, "throw new Error('no key')", {
      version,
    })
    // Act
    const { answer, journal } = await settle(root)
    // Assert
    assert.equal(Reflect.get(Object(answer), 'buildFolder'), buildFolder)
    assert.deepEqual(journal, [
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
