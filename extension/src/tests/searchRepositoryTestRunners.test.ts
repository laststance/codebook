import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { missingVitestOf } from '../utils/missingVitestOf'
import { searchRepositoryTestRunners } from '../utils/searchRepositoryTestRunners'

import { createTempRepo, writeRepoFile } from './utils/nodeNativeTestHarness'

/** Creates a repository whose files Git tracks, except what lies in node_modules. */
async function trackedRepository(
  context: TestContext,
  files: Record<string, string>,
): Promise<string> {
  const root = await createTempRepo(context, 'codebook-test-runners-')
  for (const [path, text] of Object.entries({
    '.gitignore': 'node_modules\n',
    ...files,
  }))
    await writeRepoFile(root, path, text)
  const git = promisify(execFile)
  await git('git', ['init', '-q'], { cwd: root })
  await git('git', ['add', '-A'], { cwd: root })
  return root
}

const NOT_INSTALLED = (name: string) =>
  `${name} is not installed in a node_modules folder of the opened repository. Ask the learner to install the repository's dependencies, then call codebook_status again.`

test('each folder whose tests Jest or Mocha runs is listed at any depth, with the script or file that says so', async (context) => {
  // Arrange
  const root = await trackedRepository(context, {
    'package.json': '{"private":true,"devDependencies":{"mocha":"11"}}',
    'node_modules/jest/package.json': '{"name":"jest","version":"30.1.0"}',
    'libs/web/ui/button/package.json': '{"scripts":{"test":"jest"}}',
    'libs/web/ui/button/jest.config.ts': 'export default {}',
    'services/api/package.json': '{"name":"api"}',
    'services/api/.mocharc.yml': 'timeout: 100',
  })

  // Act
  const found = await searchRepositoryTestRunners(root)

  // Assert
  assert.deepEqual(found, {
    jest: {
      ready: true,
      missing: [],
      packages: [
        {
          packageRoot: 'libs/web/ui/button',
          ready: true,
          missing: [],
          script: 'test',
          config: 'jest.config.ts',
        },
      ],
    },
    mocha: {
      ready: false,
      missing: [NOT_INSTALLED('mocha')],
      packages: [
        { packageRoot: '.', ready: false, missing: [NOT_INSTALLED('mocha')] },
        {
          packageRoot: 'services/api',
          ready: false,
          missing: [NOT_INSTALLED('mocha')],
          config: '.mocharc.yml',
        },
      ],
    },
  })
})

test('a repository whose test files Node runs by themselves is sent to node-script, and one of AVA learns why no test runs', async (context) => {
  // Arrange
  const root = await trackedRepository(context, {
    'package.json': '{"devDependencies":{"tape":"5"}}',
    'node_modules/tape/package.json': '{"name":"tape","version":"5.9.0"}',
    'node_modules/ava/package.json': '{"name":"ava","version":"6.4.0"}',
    'tools/package.json': '{"devDependencies":{"ava":"6"}}',
  })

  // Act
  const found = await searchRepositoryTestRunners(root)

  // Assert
  assert.equal(found.jest, undefined)
  assert.equal(found.otherRunners?.ready, true)
  assert.deepEqual(found.otherRunners?.packages, [
    { packageRoot: '.', runner: 'tape', ready: true, missing: [] },
    {
      packageRoot: 'tools',
      runner: 'ava',
      ready: false,
      missing: [
        'AVA starts every test file in a process or thread of its own, and Codebook follows one Node process: a test of AVA cannot run here.',
      ],
    },
  ])
})

test('a search that ran out of time says that folders are missing', async (context) => {
  // Arrange
  const root = await trackedRepository(context, {
    'package.json': '{"jest":{}}',
    'node_modules/jest/package.json': '{"name":"jest","version":"30.1.0"}',
    'a/package.json': '{"jest":{}}',
  })
  // The time is over as soon as the files are listed.
  let isListed = false
  const now = () => {
    const time = isListed ? 60_000 : 0
    isListed = true
    return time
  }

  // Act
  const whole = await searchRepositoryTestRunners(root)
  const cut = await searchRepositoryTestRunners(root, now)

  // Assert
  assert.equal(whole.jest?.packages.length, 2)
  assert.equal(whole.testRunnersNote, undefined)
  assert.match(cut.testRunnersNote ?? '', /did not list every folder/)
})

test('no Vitest is asked for where another runner runs the tests, and an unusable one is still named', () => {
  // Arrange
  const ready = { ready: true, missing: [], packages: [] }
  const none = { vitestSearch: 'none' } as const
  const old = { vitestSearch: 'unusable', missing: 'Vitest is old.' } as const

  // Act / Assert
  assert.deepEqual(missingVitestOf({ vitestSearch: 'usable' }, {}), [])
  assert.deepEqual(missingVitestOf(old, { jest: ready }), ['Vitest is old.'])
  assert.deepEqual(
    missingVitestOf(none, { mocha: ready, otherRunners: ready }),
    [
      'No Vitest was found, and none is needed: this repository\'s tests run with another runner. Start them with adapter "mocha" or the profile node-script (see otherRunners); ready answers for Vitest alone.',
    ],
  )
})

test('a repository whose packages are not installed yet is told what its own runner misses, and never to install Vitest', async (context) => {
  // Arrange
  const none = { vitestSearch: 'none' } as const
  const missingFor = async (manifest: object) =>
    missingVitestOf(
      none,
      await searchRepositoryTestRunners(
        await trackedRepository(context, {
          'package.json': JSON.stringify(manifest),
        }),
      ),
    )

  // Act / Assert
  assert.deepEqual(await missingFor({ scripts: { test: 'jest' } }), [
    NOT_INSTALLED('jest'),
  ])
  assert.deepEqual(
    await missingFor({
      scripts: { test: 'tap' },
      devDependencies: { tap: '21' },
    }),
    [NOT_INSTALLED('tap')],
  )
  for (const script of ['node --test', 'borp'])
    assert.match(
      (await missingFor({ scripts: { test: script } })).join(),
      /^No Vitest was found\. .*needs none: start it with adapter "node-native"/,
    )
})
