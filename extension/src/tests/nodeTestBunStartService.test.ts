import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { NODE_TEST_PROFILE } from '../constants'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import type { NodeTestSourceStop } from '../ownedNodeTestRun'
import { readResource } from '../resources'
import type { NodeTestRuntime } from '../runtime'
import { planBunTestExecution } from '../utils/planBunTestExecution'

import { createHarness } from './helpers'

/**
 * Prepares a service whose node-test environment plans an `adapter: "bun-test"` test with the real Bun plan over the harness's repository (its Bun lookup answering a learner's Bun in the home folder), and whose run is a fake with one stop.
 * @returns The harness, the service, what the fake environment received, and a start of the Bun test under a key.
 * @example const node = await bunTestService()
 */
async function bunTestService() {
  const harness = await createHarness(),
    { service } = harness
  service.nodeHistoryStore = new NodeTestHistoryStore(
    join(harness.directory, '.learning'),
    '0'.repeat(64),
  )
  // A test history records the build it ran with, which names a source hash.
  service.environment.build.sourceHash = 'f'.repeat(64)
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: harness.configuration.book,
    testFile: 'src/theme.test.ts',
    testTitles: ['theme', 'selects the dark theme'],
    testHash: 'a'.repeat(64),
    source: harness.configuration.source,
    inspections: harness.configuration.inspections.slice(0, 1),
  }
  const received = { starts: 0 }
  const stop = {
    index: 0,
    runId: 'node-run',
    sessionId: 'owned-session',
    threadId: 7,
    elapsedMs: 10,
    worker: {},
    source: configuration.source,
    frame: { id: 10, name: 'selectTheme', line: 1, column: 1 },
    variables: [{ name: 'nextTheme', value: '"dark"' }],
    facts: [
      { path: 'nextTheme', mode: 'value', display: 'dark', type: 'string' },
    ],
    debuggerSnapshot: {
      version: 1,
      frames: [
        {
          name: 'selectTheme',
          line: 1,
          column: 1,
          scopes: [{ name: 'Local', variables: [0] }],
        },
      ],
      variables: [{ name: 'nextTheme', value: '"dark"', children: [] }],
      limitations: [],
    },
  } as unknown as NodeTestSourceStop
  const runtime: NodeTestRuntime = {
    id: 'node-run',
    prepare: async () => stop,
    hasNextStop: () => false,
    advance: async () => assert.fail('one stop only'),
    complete: async () => ({
      exitCode: 0,
      signal: null,
      output: '1 pass',
      elapsedMs: 20,
    }),
    stop: async () => undefined,
  }
  service.environment.checkNodeTestFiles = async () =>
    planBunTestExecution({
      root: harness.directory,
      testFile: join(harness.directory, configuration.testFile),
      resolveBun: async () => ({
        executable: '/Users/learner/.bun/bin/bun',
        version: '1.4.5',
      }),
    })
  service.environment.createNodeTestRun = async () => {
    received.starts++
    return runtime
  }
  const start = (key: string) =>
    service.start({
      instanceId: service.instanceId,
      profile: NODE_TEST_PROFILE,
      key,
      configuration,
    })
  return { harness, service, received, start }
}

/**
 * Reads the node-test run manifest as JSON, as the chat reads it.
 * @param service - The service that runs it.
 * @param runUri - The run's URI from its receipt.
 * @returns The manifest's fields.
 * @example await manifestOf(service, receipt.runUri) // => { profile: 'node-test', runner: 'bun-test', ... }
 */
async function manifestOf(
  service: Awaited<ReturnType<typeof bunTestService>>['service'],
  runUri: string,
): Promise<Record<string, unknown>> {
  const resource = await readResource(service, `${runUri}/manifest`)
  assert.ok('text' in resource)
  return JSON.parse(JSON.parse(resource.text).content)
}

// protects=F29: the run manifest the chat reads for a bun-test run names the runner, the working folder, its bunfig.toml and Bun's release, and no host path: not where Bun is installed (/Users/<name>/.bun/bin/bun names the learner); fails_when=the plan's summary still carries bunExecutable, so the manifest spreads the learner's home folder and user name into the chat; no_claim=the run's own journal and output (the service keeps host paths out of its node-test.started entry)
test('a bun-test run’s manifest names Bun’s release and the working folder, and not where Bun is installed', async () => {
  // Arrange
  const { harness, service, start } = await bunTestService()
  try {
    const receipt = start('bun-test-manifest'),
      record = service.record(receipt)
    await record.preparation

    // Act
    const manifest = await manifestOf(service, receipt.runUri)

    // Assert
    assert.deepEqual(
      {
        runner: manifest.runner,
        workingFolder: manifest.workingFolder,
        workingFolderHasBunfig: manifest.workingFolderHasBunfig,
        bunVersion: manifest.bunVersion,
      },
      {
        runner: 'bun-test',
        workingFolder: '.',
        workingFolderHasBunfig: false,
        bunVersion: '1.4.5',
      },
    )
    assert.equal('bunExecutable' in manifest, false)
    assert.equal(JSON.stringify(manifest).includes('/Users/learner'), false)
  } finally {
    await harness.close()
  }
})

// protects=F13 through the service: a bun-test start asks the environment for its own adapter's start prerequisites, so on a machine without the external Node it reaches its run instead of being refused for a Node the run never uses; fails_when=the service asks the start prerequisites without the adapter (the environment then answers for vitest-node and refuses with PREREQUISITE_MISSING naming codebook.nodeExecutable); no_claim=the environment's own answer per adapter (environmentBunTestStart tests)
test('a bun-test start on a machine without the external Node asks for its own adapter’s prerequisites and reaches its run', async () => {
  // Arrange
  const { harness, service, received, start } = await bunTestService()
  const askedAdapters: unknown[] = []
  service.environment.nodeTestStartPrerequisites = async (adapter) => {
    askedAdapters.push(adapter)
    return adapter === 'bun-test'
      ? { ready: true, missing: [] }
      : {
          ready: false,
          missing: [
            'codebook.nodeExecutable: configure an executable external Node.js >=24.',
          ],
        }
  }
  try {
    // Act
    const record = service.record(start('bun-test-without-node'))
    await record.preparation

    // Assert
    assert.deepEqual(askedAdapters, ['bun-test'])
    assert.equal(received.starts, 1)
    assert.equal(service.state(record).error, undefined)
  } finally {
    await harness.close()
  }
})
