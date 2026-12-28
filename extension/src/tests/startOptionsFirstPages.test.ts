import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { readResource } from '../resources'
import { leanStatusOf } from '../utils/leanStatusOf'
import { readRepositoryAdapterReadiness } from '../utils/readRepositoryAdapterReadiness'
import { readStatusAdapterReadiness } from '../utils/readStatusAdapterReadiness'

import { createHarness } from './helpers'
import { createViteRepository } from './utils/createViteRepository'

const executeFile = promisify(execFile)

type Service = Awaited<ReturnType<typeof createHarness>>['service']

/** Reads a JSON resource of the service as text and value. */
async function readPage(service: Service, uri: string) {
  const resource = await readResource(service, uri)
  if (!('text' in resource)) throw new Error(`${uri} did not return JSON.`)
  return { text: resource.text, value: JSON.parse(resource.text) }
}

// Protects from: a chat that reads one start page, does not learn that the project's own options can be declared, and tells the learner that the project cannot run.
test('the first page of each profile names the field that says how the project starts, and the section that holds its rules', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const browserHelp = 'codebook://help/repository-browser'
  const pages: [page: string, words: RegExp, section: string, holds: string][] =
    [
      [
        'codebook://help/node-server',
        /--import, --conditions/,
        'codebook://help/node-server/nodeOptions',
        'Copy those options and add none',
      ],
      [
        'codebook://help/node-script',
        /--import, --conditions/,
        'codebook://help/node-script/nodeOptions',
        'nodeOptions cannot be combined with library',
      ],
      [
        'codebook://help/node-test',
        /--import, --conditions, module mocks/,
        'codebook://help/node-test/nodeNative/nodeOptions',
        '--experimental-test-module-mocks',
      ],
      [
        browserHelp,
        /wraps its server .* sets a variable/,
        `${browserHelp}/devServer`,
        'react-scripts start',
      ],
      [
        `${browserHelp}/viteQuickStart`,
        /wraps its server .* sets a variable/,
        `${browserHelp}/devServer`,
        'vite',
      ],
      [
        `${browserHelp}/reactScriptsQuickStart`,
        /wraps its server .* sets a variable/,
        `${browserHelp}/devServer`,
        'react-scripts start',
      ],
    ]

  for (const [uri, words, section, holds] of pages) {
    // Act
    const page = await readPage(harness.service, uri)
    const rules = await readPage(harness.service, section)
    // Assert
    assert.match(page.text, words, uri)
    assert.ok(page.text.includes(`read ${section}`), uri)
    assert.ok(rules.text.includes(holds), section)
  }
  const vitest = await readPage(harness.service, 'codebook://help/node-test')
  assert.match(vitest.text, /declare the one meant as project/)
})

// Protects from: an app behind a wrapping script that the short status calls not ready and nothing more, so a chat gives up before it reads devServer.
test('codebook_status says in short which apps behind a wrapping script a declaration starts, at the root and below it', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { directory, service } = harness
  const files = {
    'package.json': JSON.stringify({
      name: 'root-app',
      devDependencies: { vite: '8.3.5' },
      scripts: { dev: 'node ./scripts/dev.mjs' },
    }),
    'index.html': '<!doctype html>',
    'node_modules/vite/package.json': JSON.stringify({
      name: 'vite',
      version: '8.3.5',
      exports: { '.': './index.mjs', './package.json': './package.json' },
    }),
    'node_modules/vite/index.mjs': 'export {}',
    'examples/shop/package.json': JSON.stringify({
      name: 'shop',
      dependencies: { 'react-scripts': '5.0.1' },
      scripts: { start: "concurrently 'npm:watch-*'" },
    }),
    'examples/late/package.json': JSON.stringify({
      name: 'late',
      dependencies: { 'react-scripts': '5.0.1' },
      scripts: { start: 'node start.mjs', prestart: 'node prepare.mjs' },
    }),
    'node_modules/react-scripts/package.json': JSON.stringify({
      name: 'react-scripts',
      version: '5.0.1',
    }),
  }
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true })
    await writeFile(join(directory, path), text)
  }
  await executeFile('git', ['add', '--', 'package.json', 'examples'], {
    cwd: directory,
  })
  const adapters = await readStatusAdapterReadiness(
    directory,
    process.execPath,
    new AbortController().signal,
  )
  service.environment.prerequisites = async () => ({
    ready: true,
    missing: [],
    profiles: {
      'repository-browser': { ready: true, missing: [], adapters },
    },
  })

  // Act: as an MCP client reads it.
  const lean = JSON.parse(
    JSON.stringify(leanStatusOf(await service.status(), new Set())),
  )

  // Assert: the example with a prestart script has a second gap, which no declaration lifts.
  const { adapters: short } = lean.profiles[0].prerequisites
  assert.equal(short['vite-dev'].ready, false)
  assert.equal(short['vite-dev'].startableWith, 'devServer.command')
  assert.deepEqual(
    short['react-scripts-dev'].packages.map(
      (app: {
        packageRoot: string
        ready: boolean
        startableWith?: string
      }) => [app.packageRoot, app.ready, app.startableWith],
    ),
    [
      ['examples/late', false, undefined],
      ['examples/shop', false, 'devServer.command'],
    ],
  )
  assert.equal(short['react-scripts-dev'].startableWith, undefined)
  // An app that stands in the list is not counted a second time.
  assert.equal(short['react-scripts-dev'].moreStartableWithDevServer, undefined)
})

// Protects from: an app that a declaration starts disappearing without a word behind the ready apps, which the short status names first.
test('codebook_status counts the apps a declaration starts among those it only counts', async (context) => {
  // Arrange: six ready apps before two that need a declaration and one that nothing starts.
  const harness = await createHarness()
  context.after(() => harness.close())
  const { directory, service } = harness
  const adapters = await readStatusAdapterReadiness(
    directory,
    process.execPath,
    new AbortController().signal,
  )
  const vite = adapters['vite-dev']
  const app = { installed: true, ready: false, missing: ['Its dev script.'] }
  const startableWith = 'devServer.command'
  const packages = [
    { ...app, packageRoot: 'examples/lit-one', startableWith },
    { ...app, packageRoot: 'examples/lit-two', startableWith },
    { ...app, packageRoot: 'examples/broken' },
    ...['a', 'b', 'c', 'd', 'e', 'f'].map((name) => ({
      installed: true,
      ready: true,
      missing: [],
      packageRoot: `examples/${name}`,
    })),
  ]
  service.environment.prerequisites = async () => ({
    ready: true,
    missing: [],
    profiles: {
      'repository-browser': {
        ready: true,
        missing: [],
        adapters: { ...adapters, 'vite-dev': { ...vite, packages } },
      },
    },
  })

  // Act
  const lean = JSON.parse(
    JSON.stringify(leanStatusOf(await service.status(), new Set())),
  )

  // Assert
  const short = lean.profiles[0].prerequisites.adapters['vite-dev']
  assert.deepEqual(
    short.packages.map((entry: { packageRoot: string }) => entry.packageRoot),
    ['examples/a', 'examples/b', 'examples/c', 'examples/d', 'examples/e'],
  )
  assert.equal(short.morePackages, 4)
  assert.equal(short.moreStartableWithDevServer, 2)
})

// Protects from: a chat sent to declare devServer.command for an app whose package.json cannot be read, which no command lifts.
test('an app whose package.json cannot be read is not called startable with a declaration', async (context) => {
  // Arrange
  const repository = await createViteRepository(context, {
    dev: 'node ./scripts/dev.mjs',
  })
  const readVite = async () =>
    (
      await readRepositoryAdapterReadiness(
        repository.root,
        process.execPath,
        new AbortController().signal,
      )
    )['vite-dev']

  // Act
  const wrapped = await readVite()
  await writeFile(join(repository.root, 'package.json'), '{ "scripts": ')
  const unreadable = await readVite()

  // Assert
  assert.equal(wrapped.startableWith, 'devServer.command')
  assert.equal(unreadable.missing.length, 1)
  assert.match(unreadable.missing[0]!, /package\.json/)
  assert.equal(unreadable.startableWith, undefined)
})

// Protects from: a chat that leaves out a value a test, a server or a script can show, because the page gives the rule of the browser, whose inspection runs no getter.
test('the first pages say that a stop in Node reads a getter once and a browser stop refuses it', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())

  for (const profile of ['node-test', 'node-server', 'node-script']) {
    // Act
    const { value } = await readPage(
      harness.service,
      `codebook://help/${profile}`,
    )
    // Assert
    assert.match(value.rules.join('\n'), /A getter on the path runs once/)
    assert.doesNotMatch(value.rules.join('\n'), /A getter, a call or a Map/)
  }
  const browser = await readPage(
    harness.service,
    'codebook://help/repository-browser',
  )
  assert.match(browser.value.rules.join('\n'), /A getter, a call or a Map/)
})

// Protects from: a chat on an older Codebook that starts the project's server or script without the Node options of its command and explains other files than the project loads.
test('the skill never starts a command without its Node options, and starts a wrapped Create React App app', async () => {
  // Arrange
  const reference = (name: string) =>
    readFile(
      join(__dirname, `../../skills/codebook/references/${name}.md`),
      'utf8',
    )

  // Act
  const servers = await reference('browser-and-server-runs')
  const scripts = await reference('test-extension-script-runs')

  // Assert
  assert.match(servers, /with an older API never start the server without them/)
  assert.match(scripts, /with an older API never run the script without them/)
  assert.match(
    servers,
    /started only when it is `ready` or reads `startableWith: "devServer\.command"`, with its exact `packageRoot`/,
  )
})
