import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFile, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { z } from 'zod'

import { createOwnedNodeServerRun } from '../ownedNodeServerRun'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { presentServerHistory } from '../utils/presentServerHistory'

import { createHarness } from './helpers'
import { freeLoopbackPort } from './utils/freeLoopbackPort'
import { openServerRepository } from './utils/nodeServerHistoryFixture'
import { readWholeResource } from './utils/readWholeResource'
import {
  realNodeServerDependencies,
  untilView,
} from './utils/realNodeServerDependencies'
import {
  serverMaterialCiting,
  type ServerStepReference,
} from './utils/serverLearningMaterial'
import { viewAt } from './utils/serverReplayModelOf'
import { withPresentableStops } from './utils/withPresentableStops'

/** How long the real-process test may run, its server's start and the stop included. */
const PROCESS_TEST_TIMEOUT_MS = 60_000

/** What the chat reads of the run once it was stopped. */
const servedRun = z.object({
  nodeServer: z.object({
    historyUri: z.string(),
    learningCoverage: z.string(),
    captureMissing: z.array(z.unknown()),
    recordedStops: z.array(
      z.object({ facts: z.record(z.string(), z.string()) }),
    ),
  }),
})
/** What the chat reads of the saved history before it explains it. */
const servedHistory = z.object({
  citableEvents: z.array(
    z.object({
      type: z.string(),
      sequence: z.number(),
      sourceHash: z.string().optional(),
    }),
  ),
})

/** The declaration of a chat that asks: create a thing, archive that one, rename that one, and show each step without holding the server. */
async function storeDeclaration(
  harness: Awaited<ReturnType<typeof createHarness>>,
) {
  const directory = await realpath(harness.directory)
  const port = await freeLoopbackPort()
  await copyFile(
    join(__dirname, 'fixtures/node-server/carriedValuesServer.js'),
    join(directory, 'server.cjs'),
  )
  await writeFile(
    join(directory, 'fixture-server.json'),
    JSON.stringify({ port }),
  )
  await promisify(execFile)('git', ['add', '--', 'server.cjs'], {
    cwd: directory,
  })
  const text = await readFile(join(directory, 'server.cjs'), 'utf8')
  const hash = sha256(text)
  const lineOf = (mark: string): number =>
    text.split('\n').findIndex((row) => row.includes(`// stop: ${mark}`)) + 1
  const lines = ['create', 'archive', 'rename'].map(lineOf)
  await harness.service.repository?.publish({
    bookId: 'store',
    expectedRevision: 0,
    key: 'store',
    document: {
      title: 'The store',
      summary: 'How a thing is created and changed.',
      nodes: [
        {
          id: 'routes',
          title: 'Routes',
          sections: [{ title: 'Routes', text: 'Three routes of the store.' }],
          anchors: lines.map((line) => ({
            path: 'server.cjs',
            hash,
            startLine: line,
            endLine: line,
          })),
          observations: [],
        },
      ],
      edges: [],
    },
  })
  const [create = 0, archive = 0, rename = 0] = lines
  const recordedStop = (line: number, path: string) => ({
    path: 'server.cjs',
    hash,
    line,
    column: 1,
    hold: 'record',
    inspections: [{ path, mode: 'value', required: true }],
  })
  const { inspections, ...source } = recordedStop(create, 'itemId')
  const values = [{ name: 'itemId', request: 1, field: 'item.id' }]
  return {
    text,
    configuration: {
      version: 1,
      adapter: 'node-server',
      book: { bookId: 'store', revision: 1, nodeId: 'routes', anchorIndex: 0 },
      entry: 'server.cjs',
      port,
      request: {
        method: 'POST',
        path: '/items',
        contentType: 'application/json',
        body: '{"name":"first"}',
      },
      additionalRequests: [
        {
          method: 'POST',
          path: '/items/{{itemId}}/archive',
          carries: { values },
        },
        {
          method: 'PATCH',
          path: '/items',
          contentType: 'application/json',
          body: '{"id":"{{itemId}}","name":"second"}',
          carries: { values },
        },
      ],
      source,
      inspections,
      additionalStops: [
        { ...recordedStop(archive, 'archivedId'), anchorIndex: 1 },
        { ...recordedStop(rename, 'renamedId'), anchorIndex: 2 },
      ],
    },
  }
}

/** Starts the declared run through the service, as the start tool does, with a real server, a real history and a learner who answers yes. */
async function startStoreRun(t: TestContext) {
  const harness = await createHarness()
  t.after(() => harness.close())
  const { service } = harness
  const { text, configuration } = await storeDeclaration(harness)
  const { repository, learningDirectory } = await openServerRepository(t)
  service.nodeHistoryRepository = repository
  service.nodeHistoryStore = repository.testHistories
  // The production bound is wall-clock: under load the run would go on without its history.
  service.nodeServerHistoryStartBoundMs = PROCESS_TEST_TIMEOUT_MS
  const asked: number[] = []
  service.environment.confirmStateChangingRequest = async ({ requests }) => {
    asked.push(requests?.length ?? 1)
    return true
  }
  service.environment.createNodeServerRun = async (
    parsed,
    record,
    citedSources,
    runId,
    history,
    privateRoots,
    registerLearnerSecrets,
  ) => {
    assert.ok(history, 'the service started a history')
    return createOwnedNodeServerRun({
      workspace: await realpath(harness.directory),
      configuration: parsed,
      record,
      citedSources,
      runId,
      history: withPresentableStops(history, text),
      privateRoots,
      registerLearnerSecrets,
      dependencies: realNodeServerDependencies(
        { executable: process.execPath, version: process.versions.node },
        20_000,
        new Map(),
      ),
    })
  }
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: 'node-server',
    key: 'store-run',
    configuration,
  })
  const record = service.record(receipt)
  await record.preparation
  /** Sends the next declared request with one call and waits for its answer. */
  const send = async (key: string) => {
    await service.performAction({
      instanceId: service.instanceId,
      runId: record.id,
      key,
      action: 'http-request',
    })
    const run = record.nodeServer?.run
    assert.ok(run)
    // The debugger may confirm that the server went on a moment after its answer arrived; a chat's next call comes later than that.
    return untilView(
      run,
      ({ state, recordedStops }) =>
        ['request-failed', 'paused'].includes(state) ||
        (state === 'responded' && recordedStops?.at(-1)?.heldMs !== undefined),
    )
  }
  return { service, record, receipt, learningDirectory, asked, send }
}

// protects=the question that needs both halves of API 1.72: a thing is created, archived and renamed by the id its server made, and no stop holds the server meanwhile, from the first call to the reopened replay; fails_when=a stop holds one of the requests, a later request goes out with its braces, the learner is asked twice, or the saved replay loses which thing was changed or that its stops ran on by themselves; no_claim=the editor's own debugger (the capture is the test debugger's) and the words of the question
test(
  'a chat creates a thing and changes it by its id with stops that go on by themselves, and the reopened replay shows each step',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { service, record, receipt, learningDirectory, asked, send } =
      await startStoreRun(t)
    const states = new Set<string>()
    record.nodeServer?.run?.onDidChange(() => {
      states.add(record.nodeServer?.run?.view().state ?? '')
    })

    // Act
    const answers = [
      await send('create'),
      await send('archive'),
      await send('rename'),
    ].map(({ response }) => response?.body)
    await service.stop({
      instanceId: service.instanceId,
      runId: receipt.runId,
    })
    /** Reads the run's own resource, as the chat does after each step. */
    const readRun = async () => {
      const served = await readResource(service, receipt.runUri)
      assert.ok('text' in served)
      return servedRun.parse(JSON.parse(served.text)).nodeServer
    }
    const { historyUri, recordedStops } = await readRun()
    const { value } = await readWholeResource(service, historyUri)
    const { citableEvents } = servedHistory.parse(value)
    // The history's address ends with the id its explanation is saved under.
    const studyId = historyUri.split('/').at(-1) ?? ''
    // The chat cites each request, each recorded stop and each answer.
    await service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: serverMaterialCiting(
        citableEvents.flatMap<ServerStepReference>(
          ({ type, sequence, sourceHash }) => {
            if (type === 'stop' && sourceHash)
              return [{ type, sequence, sourceHash }]
            return type === 'request' || type === 'response'
              ? [{ type, sequence }]
              : []
          },
        ),
      ),
    })
    const explained = await readRun()
    // Read as a reloaded window does: by a new store over the same folder.
    const reloaded = await openServerRepository(t, { learningDirectory })
    const { serverHistories } = reloaded.repository
    const history = await serverHistories.read(studyId)
    const summary = await serverHistories.summarize(studyId)
    const { model } = presentServerHistory(history, summary)

    // Assert
    assert.deepEqual(asked, [3])
    assert.equal(states.has('paused'), false)
    assert.deepEqual(answers, [
      '{"item":{"id":9007199254740993,"name":"first"}}',
      '{"archived":"first"}',
      '{"name":"second","isArchived":true}',
    ])
    assert.deepEqual(
      recordedStops.map(({ facts }) => facts),
      [
        { 'value:itemId': '9007199254740993' },
        { 'value:archivedId': '9007199254740993' },
        { 'value:renamedId': '9007199254740993' },
      ],
    )
    assert.deepEqual(
      [explained.learningCoverage, explained.captureMissing],
      ['complete', []],
    )
    assert.equal(history.status, 'complete')
    assert.equal(history.header.formatVersion, 10)
    const stops = model.events.filter((event) => event.type === 'stop')
    assert.deepEqual(
      stops.map((stop) => viewAt(model, stop.sequence).request?.line),
      [
        'POST /items · request 1 of 3',
        'POST /items/9007199254740993/archive · request 2 of 3',
        'PATCH /items · request 3 of 3',
      ],
    )
    assert.deepEqual(
      history.entries.flatMap((entry) =>
        entry.type === 'stop-held' ? [entry.until] : [],
      ),
      ['went-on', 'went-on', 'went-on'],
    )
  },
)
