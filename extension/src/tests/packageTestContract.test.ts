import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { NODE_TEST_PROFILE } from '../constants'
import { nodeScriptConfigSchema } from '../nodeScriptConfigSchemas'
import { nodeTestConfigSchema } from '../nodeTestConfigSchemas'
import { nodeTestHistoryHeaderSchema } from '../nodeTestHistorySchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { readResource } from '../resources'
import { assertTestFileFitsAdapter } from '../utils/assertTestFileFitsAdapter'
import { leanStatusOf } from '../utils/leanStatusOf'
import { nodeTestHistoryHeaderVersionOf } from '../utils/nodeTestHistoryHeaderVersion'
import { resolveNodeServerLaunch } from '../utils/resolveNodeServerLaunch'

import { createHarness } from './helpers'
import {
  createMockedNodeNativeRun,
  createTempRepo,
  writeRepoFile,
} from './utils/nodeNativeTestHarness'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'

/** What every declaration of these tests shares. */
const DECLARATION = {
  version: 1,
  book: { bookId: 'basket', revision: 1, nodeId: 'step-1', anchorIndex: 0 },
  testFile: 'test/basket.js',
  testHash: 'a'.repeat(64),
  testTitles: ['basket', 'adds'],
  source: { path: 'src/basket.js', hash: 'b'.repeat(64), line: 3, column: 1 },
  inspections: [{ path: 'sum', mode: 'value', required: true }],
}

test('a Jest or Mocha test file may have any name, and each runner takes only the options it has', () => {
  // Arrange
  const problemsOf = (declared: object) =>
    nodeTestConfigSchema
      .safeParse({ ...DECLARATION, ...declared })
      .error?.issues.map((issue) => issue.message) ?? []

  // Act / Assert
  assert.deepEqual(
    problemsOf({
      adapter: 'jest',
      config: 'config/jest.unit.config.js',
      project: 'web',
      packageRoot: 'packages/shop',
      nodeOptions: { flags: ['--experimental-vm-modules'] },
    }),
    [],
  )
  assert.deepEqual(
    problemsOf({
      adapter: 'mocha',
      packageRoot: '.',
      nodeOptions: { imports: ['tsx'] },
    }),
    [],
  )
  assert.deepEqual(problemsOf({ adapter: 'mocha', project: 'web' }), [
    'project is only supported with adapter "vitest-node" or "jest".',
  ])
})

test('a history of a Jest or Mocha test has a header version that an earlier Codebook skips', () => {
  // Arrange
  const base = nodeTestHistoryHeader('c'.repeat(64))
  const isRead = (adapter: string, version: number) =>
    nodeTestHistoryHeaderSchema.safeParse({
      ...base,
      version,
      configuration: { ...base.configuration, adapter },
    }).success

  // Act / Assert
  assert.equal(nodeTestHistoryHeaderVersionOf({ adapter: 'jest' }), 8)
  assert.equal(nodeTestHistoryHeaderVersionOf({ adapter: 'mocha' }), 8)
  assert.equal(isRead('jest', 8), true)
  assert.equal(isRead('mocha', 8), true)
  assert.equal(isRead('jest', 4), false)
  assert.equal(isRead('vitest-node', 8), false)
})

test('a test file of another runner is refused with what runs it instead', () => {
  // Arrange
  const refusalOf = (
    adapter: 'jest' | 'mocha' | 'node-native',
    text: string,
  ) => {
    try {
      assertTestFileFitsAdapter({ adapter, testFile: 'test/a.test.js' }, text)
      return 'fits'
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  // Act / Assert
  assert.equal(
    refusalOf('jest', "import { test } from '@jest/globals'"),
    'fits',
  )
  assert.equal(refusalOf('mocha', "const { expect } = require('chai')"), 'fits')
  assert.match(
    refusalOf('jest', "import { it } from 'vitest'"),
    /declares adapter "jest"\. Declare adapter "vitest-node"/,
  )
  assert.match(
    refusalOf('node-native', "const { it } = require('mocha')"),
    /Declare adapter "mocha"/,
  )
  assert.match(
    refusalOf('mocha', "const test = require('tape')"),
    /start the profile node-script with this file as entry/,
  )
  assert.match(
    refusalOf('node-native', "import test from 'ava'"),
    /a test of AVA cannot run here/,
  )
})

test('a test file that Node runs by itself is accepted as the entry of a script run, and so is the program of Jasmine', async (context) => {
  // Arrange
  const root = await createTempRepo(context, 'codebook-script-test-file-')
  await writeRepoFile(root, 'test/basket.js', "require('tape')")
  await writeRepoFile(root, 'node_modules/jasmine/bin/jasmine.js', '')
  const declare = (entry: string, args?: string[]) =>
    nodeScriptConfigSchema.parse({
      version: 1,
      adapter: 'node-script',
      book: DECLARATION.book,
      source: DECLARATION.source,
      inspections: DECLARATION.inspections,
      entry,
      ...(args ? { args } : {}),
    })

  // Act
  const tape = await resolveNodeServerLaunch(root, declare('test/basket.js'))
  const jasmine = await resolveNodeServerLaunch(
    root,
    declare('node_modules/jasmine/bin/jasmine.js', [
      'spec/basket.spec.js',
      '--filter=adds',
    ]),
  )

  // Assert
  assert.equal(tape.entry, join(root, 'test/basket.js'))
  assert.equal(jasmine.entry, join(root, 'node_modules/jasmine/bin/jasmine.js'))
})

test('codebook_status tells a chat which runner the tests of a repository need', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service } = harness
  service.nodeHistoryStore = new NodeTestHistoryStore(
    join(harness.directory, '.learning'),
    '0'.repeat(64),
  )
  service.environment.createNodeTestRun = async () => {
    throw new Error('no run starts in a status test')
  }
  const mocha = {
    ready: true,
    missing: [],
    packages: [{ packageRoot: '.', ready: true, missing: [], script: 'test' }],
  }
  service.environment.prerequisites = async () => ({
    ready: true,
    missing: [],
    profiles: {
      [NODE_TEST_PROFILE]: {
        ready: false,
        missing: ['No Vitest was found, and none is needed: …'],
        vitestSearch: 'none',
        testRunners: { mocha },
      },
    },
  })

  // Act
  const status = await service.status()

  // Assert
  const profile = status.profiles.find(({ id }) => id === NODE_TEST_PROFILE)
  assert.ok(profile && 'mocha' in profile.prerequisites)
  assert.deepEqual(profile.prerequisites.mocha, mocha)
  assert.ok(!('testRunners' in profile.prerequisites))
  assert.match(JSON.stringify(leanStatusOf(status, new Set())), /"mocha":/)
})

test('the help has a section for each runner, and the start page names them', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const read = async (path: string) => {
    const resource = await readResource(
      harness.service,
      `codebook://help/node-test${path}`,
    )
    assert.ok('text' in resource)
    return resource.text
  }

  // Act
  const [startPage, jest, mocha, others] = await Promise.all(
    ['', '/jest', '/mocha', '/otherRunners'].map(read),
  )

  // Assert
  assert.match(
    startPage!,
    /for Jest adapter \\"jest\\", for Mocha adapter \\"mocha\\"/,
  )
  assert.match(jest!, /Declare adapter \\"jest\\"/)
  assert.match(mocha!, /Declare adapter \\"mocha\\"/)
  assert.match(others!, /node-script/)
  assert.match(others!, /AVA/)
})

test('a pause in a hook of a Jest test is resumed and the one in the test is the stop, attached so that transformed code pauses in its own source', async (context) => {
  // Arrange
  const { run, events, getAttachedConfiguration } =
    await createMockedNodeNativeRun(
      context,
      [
        {
          phase: 'beforeEach',
          titlePath: ['A'],
          registrationsCount: 2,
          testsEntered: 0,
          untracked: false,
        },
        {
          phase: 'test',
          titlePath: ['A', 'B'],
          registrationsCount: 2,
          testsEntered: 1,
          untracked: false,
        },
      ],
      'passed',
      { packageRunner: 'jest' },
    )

  // Act
  const stop = await run.prepare()
  const completed = await run.complete()
  await run.stop()

  // Assert
  assert.equal(
    events.filter(({ type }) => type === 'node-test.stop-outside-test').length,
    1,
  )
  assert.equal(stop.unattributed, undefined)
  assert.equal(completed.reportFailure, undefined)
  assert.equal(getAttachedConfiguration()?.pauseForSourceMap, true)
})

test('a second Mocha test that started before a stop takes the stops from the cited test, in the words of Mocha', async (context) => {
  // Arrange
  const { run } = await createMockedNodeNativeRun(
    context,
    [
      {
        phase: 'test',
        titlePath: ['A', 'B'],
        registrationsCount: 2,
        testsEntered: 2,
        untracked: false,
      },
    ],
    'passed',
    { packageRunner: 'mocha' },
  )

  // Act
  const stop = await run.prepare()
  await run.complete()
  await run.stop()

  // Assert
  assert.match(
    stop.unattributed ?? '',
    /^Mocha had entered 2 tests of scripts\/compute\.test\.mts/,
  )
})
