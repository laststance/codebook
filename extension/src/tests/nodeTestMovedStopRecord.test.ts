import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import { chromeExtensionHelp } from '../chromeExtensionHelp'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import type { NodeTestSourceStop } from '../ownedNodeTestRun'
import { readResource } from '../resources'
import type { NodeTestRuntime } from '../runtime'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { describeNodeRecordedSource } from '../utils/describeNodeRecordedSource'
import { readJsonPage } from '../utils/readJsonPage'
import {
  readTestEntryDetail,
  readTestEventsPage,
} from '../utils/readTestHistoryEvents'
import { testReplayHistoryOf } from '../utils/testReplayHistoryOf'

import { createHarness } from './helpers'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { removeTestFolder } from './utils/removeTestFolder'

before(async () => {
  await realProcessStart(process.pid)
})

const WORKSPACE_KEY = sha256('node-test-moved-stop-workspace')

/** Reads what the chat gets of a page of a resource. */
const contentOf = (page: object): unknown =>
  JSON.parse(JSON.parse('text' in page ? String(page.text) : '{}').content)

/** Writes the history of a test with three stops, declared on lines 1, 5 and 9, and reads it as another window does: the first stop stood on its line, the second one was left out, and the third one stood a line below. */
async function historyWithMovedStop(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-moved-stop-'))
  context.after(() => removeTestFolder(directory))
  const base = nodeTestHistoryHeader(WORKSPACE_KEY)
  const { source, inspections } = base.configuration
  const header = {
    ...base,
    configuration: {
      ...base.configuration,
      additionalStops: [
        { ...source, line: 5, anchorIndex: 0, inspections },
        { ...source, line: 9, anchorIndex: 0, inspections },
      ],
    },
  }
  const writer = await new NodeTestHistoryStore(directory, WORKSPACE_KEY).start(
    header,
  )
  const stopAt = (index: number, line: number): NodeTestSourceStop => ({
    index,
    runId: header.runId,
    sessionId: 'test-session',
    threadId: 1,
    elapsedMs: 100 * index,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source,
    frame: { id: index, name: 'Table', line, column: 5 },
    variables: [],
    facts: [],
    debuggerSnapshot: {
      version: 1,
      frames: [],
      variables: [],
      limitations: [],
    },
  })
  await writer.appendStop(stopAt(0, 1))
  await writer.appendStop({
    ...stopAt(2, 10),
    stopsNotReached: [
      { declaredIndex: 1, stop: 'src/theme.ts:5', reason: 'Not placed.' },
    ],
  })
  await writer.appendResult(
    { exitCode: 0, signal: null, output: 'Tests 1 passed' },
    900,
  )
  await writer.finish('partial', 'The run has no pause at src/theme.ts:5.')
  return new NodeTestHistoryStore(directory, WORKSPACE_KEY).read(header.studyId)
}

// Protects from: a replay, or a chat that explains it later, that names a line the test never stood on, or gives a stop the declared line of another one because a stop before it is missing.
test('a saved test whose stop stood on the line below its declared one shows that line after a reload, and names both to the learner and the chat', async (context) => {
  // Arrange
  const history = await historyWithMovedStop(context)
  const uri = 'codebook://node-history/a_b'

  // Act
  const events = contentOf(
    readTestEventsPage(uri, history, undefined, readJsonPage),
  ) as { line?: number; declaredLine?: number }[]
  const detail = contentOf(
    readTestEntryDetail(uri, history, 2, false, undefined, readJsonPage),
  ) as { declaredLine?: number }
  const shown = testReplayHistoryOf(history).entries.flatMap((entry) =>
    entry.type === 'stop' ? [entry] : [],
  )

  // Assert
  assert.deepEqual(
    events.map(({ line, declaredLine }) => [line, declaredLine]),
    [
      [1, undefined],
      [10, 9],
      [undefined, undefined],
    ],
  )
  assert.equal(detail.declaredLine, 9)
  assert.deepEqual(
    shown.map(({ index, source, declaredLine }) => [
      index,
      source.line,
      declaredLine,
    ]),
    [
      [0, 1, undefined],
      [1, 10, 9],
    ],
  )
  assert.deepEqual(
    shown.map(({ source, declaredLine, elapsedMs }) =>
      describeNodeRecordedSource({
        kind: 'label',
        path: source.path,
        line: source.line,
        declaredLine,
        elapsedMs,
      }),
    ),
    [
      'Recorded: src/theme.ts:1 · 0.00 s',
      'Recorded: src/theme.ts:10 · 0.20 s · declared 9',
    ],
  )
})

// Protects from: a chat that explains the declared line, where the paused test did not stand, because the run gives it no other.
test('a test run paused below the declared line answers the chat with the line it stands on and the declared one', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service } = harness
  service.nodeHistoryStore = new NodeTestHistoryStore(
    join(harness.directory, '.learning'),
    '0'.repeat(64),
  )
  service.environment.build.sourceHash = 'f'.repeat(64)
  const base = harness.configuration
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'vitest-node',
    book: base.book,
    testFile: 'src/theme.test.ts',
    testTitles: ['theme', 'selects the dark theme'],
    testHash: 'a'.repeat(64),
    source: base.source,
    inspections: base.inspections.slice(0, 1),
  }
  const runtime: NodeTestRuntime = {
    id: 'node-run',
    prepare: async () =>
      ({
        index: 0,
        runId: 'node-run',
        sessionId: 'owned-session',
        threadId: 7,
        elapsedMs: 10,
        worker: {},
        source: configuration.source,
        frame: { id: 10, name: 'Table', line: 2, column: 5 },
        variables: [],
        facts: [
          {
            path: 'nextTheme',
            mode: 'value',
            display: 'dark',
            type: 'string',
          },
        ],
        debuggerSnapshot: {
          version: 1,
          frames: [],
          variables: [],
          limitations: [],
        },
      }) as unknown as NodeTestSourceStop,
    hasNextStop: () => false,
    advance: async () => undefined,
    complete: async () => ({
      exitCode: 0,
      signal: null,
      output: 'Tests 1 passed',
      elapsedMs: 40,
    }),
    stop: async () => {},
  }
  service.environment.createNodeTestRun = async () => runtime
  // The start's idempotency key, named by what this run is for (the pre-gate's secrets scan reads a key literal as a credential).
  const startKey = 'node-moved-stop'
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: 'node-test',
    key: startKey,
    configuration,
  })
  const record = service.record(receipt)
  await record.preparation
  assert.equal(record.error, undefined)

  // Act
  const [stop] = service.state(record).nodeTest?.stops ?? []
  assert.ok(stop)
  const answer = contentOf(await readResource(service, stop.snapshotUri)) as {
    declaredLine?: number
    source: { line: number }
    frame: { line: number }
  }

  // Assert
  assert.deepEqual([stop.line, stop.declaredLine], [2, 1])
  assert.deepEqual(
    [answer.frame.line, answer.source.line, answer.declaredLine],
    [2, 2, 1],
  )
})

// Protects from: a chat that takes a moved stop for a lost one, or avoids the line the learner asked about, because the help still says that every other line refuses the stop.
test('the help of test and extension runs and the README tell what a moved stop is', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())

  // Act
  const testHelp = await readResource(
    harness.service,
    'codebook://help/node-test/all',
  )
  const extensionHelp = JSON.stringify(chromeExtensionHelp().stopRules)
  const readme = await readFile(
    join(__dirname, '..', '..', 'README.md'),
    'utf8',
  )

  // Assert
  assert.ok('text' in testHelp)
  for (const help of [String(testHelp.text), extensionHelp]) {
    assert.match(help, /On a later line of the same statement/)
    assert.match(help, /show(?:s)? line, where it stood, and declaredLine/)
  }
  assert.doesNotMatch(
    String(testHelp.text),
    /a binding on another line than the declared one refuses/,
  )
  assert.match(readme, /such as the element behind a `return \(`/)
})
