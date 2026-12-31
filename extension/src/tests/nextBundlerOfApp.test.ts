import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { NEXT_DEV_WEBPACK_ADAPTER } from '../nextDevWebpackAdapter'
import type { NextBundler } from '../utils/devScriptBundlerOf'
import { discoverNextPackages } from '../utils/discoverNextPackages'
import { readRepositoryAdapterReadiness } from '../utils/readRepositoryAdapterReadiness'
import { rootNextPackage } from '../utils/resolveNextPackage'

import { freeLoopbackPort } from './utils/freeLoopbackPort'
import { removeTestFolder } from './utils/removeTestFolder'

/**
 * Creates a repository whose folders hold installed Next applications: a manifest, a page and a stand-in executable that keeps running.
 * @param apps - Each application's folder, its `dev` script, its Next and its page file.
 * @returns The repository's folder, by its real path.
 */
async function repositoryWith(
  context: TestContext,
  apps: readonly { folder: string; dev: string; next: string; page: string }[],
): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-app-bundler-')),
  )
  context.after(() => removeTestFolder(root))
  await promisify(execFile)('git', ['init', '--quiet', root])
  for (const { folder, dev, next, page } of apps)
    for (const [path, text] of [
      [
        'package.json',
        JSON.stringify({ scripts: { dev }, dependencies: { next } }),
      ],
      [page, ''],
      [
        'node_modules/next/package.json',
        JSON.stringify({ name: 'next', version: next }),
      ],
      ['node_modules/next/dist/bin/next', 'setInterval(() => {}, 1000)'],
    ] as const) {
      const file = join(root, folder, path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, text)
      if (path === 'package.json')
        await promisify(execFile)('git', ['add', '--', file], { cwd: root })
    }
  return root
}

// Value: protects=a chat reads in codebook_status, before it declares a run, which bundler each application starts with and why; fails_when=the root or an application below it lacks the bundler, or reads another reason than its run will; no_claim=the forms of a declared run (nextBundlerOf)
test('codebook_status names the bundler of the root and of each Next application below it', async (context) => {
  // Arrange
  const root = await repositoryWith(context, [
    { folder: '.', dev: 'next dev', next: '16.5.3', page: 'app/page.tsx' },
    {
      folder: 'apps/admin',
      dev: 'next dev --webpack',
      next: '16.5.3',
      page: 'app/page.tsx',
    },
    {
      folder: 'apps/press',
      dev: 'next dev --turbopack',
      next: '16.5.3',
      page: 'pages/index.tsx',
    },
  ])

  // Act
  const readiness = await readRepositoryAdapterReadiness(
    root,
    process.execPath,
    new AbortController().signal,
  )
  const { packages } = await discoverNextPackages(root)

  // Assert
  assert.deepEqual(readiness['next-dev-webpack'].nextBundler, {
    bundler: 'turbopack',
    reason:
      'The dev script names no bundler, and Next 16.5.3 starts with Turbopack by itself.',
  })
  assert.deepEqual(
    packages.map(({ packageRoot, nextBundler }) => [packageRoot, nextBundler]),
    [
      [
        'apps/admin',
        {
          bundler: 'webpack',
          reason: 'The dev script runs `next dev --webpack`.',
        },
      ],
      [
        'apps/press',
        {
          bundler: 'webpack',
          reason:
            'The dev script runs `next dev --turbopack`. Codebook still needs webpack here: the application has the Pages Router.',
        },
      ],
    ],
  )
})

// Value: protects=a status never calls an application ready whose start can only be refused; fails_when=ready stays true beside the bundler nobody has
test('an application that needs a webpack its Next no longer has is not ready, at the root and below it', async (context) => {
  // Arrange
  const pagesApp = { dev: 'next dev', next: '17.0.0', page: 'pages/index.tsx' }
  const root = await repositoryWith(context, [
    { folder: '.', ...pagesApp },
    { folder: 'apps/press', ...pagesApp },
  ])

  // Act
  const readiness = await readRepositoryAdapterReadiness(
    root,
    process.execPath,
    new AbortController().signal,
  )
  const { packages } = await discoverNextPackages(root)

  // Assert
  const missing = [
    'Codebook still needs webpack here: the application has the Pages Router. Next 17.0.0 takes no webpack any more.',
  ]
  const { ready, nextBundler } = readiness['next-dev-webpack']
  assert.deepEqual(
    { ready, nextBundler, missing: readiness['next-dev-webpack'].missing },
    { ready: false, nextBundler: undefined, missing },
  )
  assert.equal(packages[0]?.ready, false)
  assert.deepEqual(packages[0]?.missing, missing)
})

for (const { says, dev, page, settled, option } of [
  {
    says: 'a sign-in to an application that starts Turbopack by its own option',
    dev: 'next dev --turbopack',
    page: 'app/page.tsx',
    option: ['--turbopack'],
  },
  {
    says: 'a sign-in to an application that leaves the choice to Next',
    dev: 'next dev',
    page: 'app/page.tsx',
    option: [],
  },
  {
    says: 'a sign-in to an application of the Pages Router',
    dev: 'next dev',
    page: 'pages/index.tsx',
    option: ['--webpack'],
  },
  {
    says: 'a run whose bundler was settled',
    dev: 'next dev --turbopack',
    page: 'app/page.tsx',
    settled: {
      bundler: 'webpack',
      option: '--webpack',
      reason: 'The stop needs it.',
    },
    option: ['--webpack'],
  },
] satisfies {
  says: string
  dev: string
  page: string
  settled?: NextBundler
  option: string[]
}[])
  // Value: protects=a learner signs in at the application as its author starts it, also one that only Turbopack builds, and a run starts with the bundler it told; fails_when=the server of a sign-in takes webpack for every application, or the start chooses again; seam=the real adapter and launcher, a stand-in Next that only keeps running
  test(`${says} starts next dev ${option.join(' ') || 'without an option for the bundler'}`, async (context) => {
    // Arrange
    const port = await freeLoopbackPort()
    const root = await repositoryWith(context, [
      { folder: '.', dev: `${dev} -p ${port}`, next: '16.5.3', page },
    ])
    const journal: { type: string; detail: unknown }[] = []

    // Act
    const { app } = await NEXT_DEV_WEBPACK_ADAPTER.start({
      workspace: root,
      node: process.execPath,
      ...(settled
        ? { nextPackage: { ...rootNextPackage(root), nextBundler: settled } }
        : {}),
      record: (type, detail) => journal.push({ type, detail }),
      inspectServer: false,
      signal: new AbortController().signal,
      alive: () => undefined,
      assertPortFree: async () => undefined,
      onStep: () => undefined,
      onDeclaredPort: () => undefined,
      onApp: () => undefined,
    })
    await app.close()

    // Assert
    const acquired = journal.find(({ type }) => type === 'application.acquired')
    assert.deepEqual(Reflect.get(Object(acquired?.detail), 'arguments'), [
      '--dns-result-order=ipv4first',
      join(root, 'node_modules/next/dist/bin/next'),
      'dev',
      ...option,
      '--hostname',
      'localhost',
      '--port',
      String(port),
    ])
  })
