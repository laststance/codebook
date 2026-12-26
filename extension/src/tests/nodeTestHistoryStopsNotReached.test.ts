import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import { z } from 'zod'

import { NODE_TEST_HISTORY_DIRECTORY } from '../constants'
import { nodeTestHistoryHeaderSchema } from '../nodeTestHistorySchemas'
import { NodeHistoryStore, NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { nodeTestStorageDescriptor } from '../nodeTestStorageDescriptor'
import type { NodeTestSourceStop } from '../ownedNodeTestRun'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { projectNodeTestSection } from '../utils/projectNodeTestSection'
import { readJsonPage } from '../utils/readJsonPage'
import { readTestEventsPage } from '../utils/readTestHistoryEvents'
import { testReplayHistoryOf } from '../utils/testReplayHistoryOf'

import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { removeTestFolder } from './utils/removeTestFolder'

before(async () => {
  await realProcessStart(process.pid)
})

const WORKSPACE_KEY = sha256('node-test-history-stops-not-reached-workspace')
const REASON =
  'The debugger could not place this stop, so the run went on without it. Declared breakpoint 1:1 is bound at 9:3; this stop is captured on its declared line, so declare 9:3 or another statement.'

/** Names a declared stop the run went on without, as the run gives it. @example leftOut(1) // => { declaredIndex: 1, stop: 'src/theme.ts:1', reason: 'The debugger could not place …' } */
const leftOut = (declaredIndex: number) => ({
  declaredIndex,
  stop: 'src/theme.ts:1',
  reason: REASON,
})

/**
 * Opens a history of a test run with four declared stops.
 * @param context - The test, which removes the folder at its end.
 * @returns The store's folder, the history's header and its writer.
 * @example const { writer } = await openFourStopHistory(context)
 */
async function openFourStopHistory(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-stops-left-out-'))
  context.after(() => removeTestFolder(directory))
  const oneStop = nodeTestHistoryHeader(WORKSPACE_KEY)
  const furtherStop = {
    ...oneStop.configuration.source,
    anchorIndex: 0,
    inspections: oneStop.configuration.inspections,
  }
  const header = {
    ...oneStop,
    configuration: {
      ...oneStop.configuration,
      additionalStops: [furtherStop, furtherStop, furtherStop],
    },
  }
  const writer = await new NodeTestHistoryStore(directory, WORKSPACE_KEY).start(
    header,
  )
  /** Builds the captured stop at a declared index. */
  const stopAt = (index: number): NodeTestSourceStop => ({
    index,
    runId: header.runId,
    sessionId: 'test-session',
    threadId: 1,
    elapsedMs: 100 + index,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source: header.configuration.source,
    frame: { id: index + 1, name: 'applyTheme', line: 1, column: 1 },
    variables: [],
    facts: [],
    debuggerSnapshot: {
      version: 1,
      frames: [],
      variables: [],
      limitations: [],
    },
  })
  /** Reads the header version the history's file holds now. */
  const storedVersion = async (): Promise<unknown> =>
    JSON.parse(
      await readFile(
        join(
          directory,
          NODE_TEST_HISTORY_DIRECTORY,
          header.studyId,
          'header.json',
        ),
        'utf8',
      ),
    ).version
  return { directory, header, writer, stopAt, storedVersion }
}

const PASSED = { exitCode: 0, signal: null, output: 'Tests 1 passed' }

// Protects from: a replay that cannot be opened after a window reload because its stops have a gap, or that numbers its stops so that "2 of 2 explained" and "Stop 3" name the same one.
test('a test replay without two of its four stops opens after a window reload, counts the stops it holds and names the missing ones to the chat', async (context) => {
  // Arrange
  const { directory, header, writer, stopAt, storedVersion } =
    await openFourStopHistory(context)
  await writer.appendStop(stopAt(0))
  const versionBeforeTheGap = await storedVersion()
  await writer.appendStop({ ...stopAt(2), stopsNotReached: [leftOut(1)] })
  await writer.appendResult({ ...PASSED, stopsNotReached: [leftOut(3)] }, 900)
  await writer.finish(
    'partial',
    'The test passed, but the run has no pause at src/theme.ts:1.',
  )

  // Act
  const reloadedWindow = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const [listed] = await reloadedWindow.list()
  const history = await reloadedWindow.read(header.studyId)
  const replay = testReplayHistoryOf(history)
  const section = projectNodeTestSection({
    history: replay,
    selected: replay.entries[1],
    selectedStopVerified: true,
    applicationClosed: false,
  })
  const page = readTestEventsPage(
    `codebook://node-history/${header.studyId}`,
    history.entries,
    undefined,
    readJsonPage,
  )

  // Assert
  assert.equal(versionBeforeTheGap, 2)
  assert.equal(await storedVersion(), 7)
  assert.equal(listed?.verification, 'verified')
  assert.equal(listed?.status, 'partial')
  assert.equal(section.position, 'Stop 2 of 2 · 0.10 s')
  assert.equal(
    section.captureReason,
    'Capture partial: The test passed, but the run has no pause at src/theme.ts:1.',
  )
  const events: Array<{ index?: number; stopsNotReached?: unknown }> =
    JSON.parse(JSON.parse('text' in page ? page.text : '{}').content)
  assert.deepEqual(
    events.map(({ index, stopsNotReached }) => ({ index, stopsNotReached })),
    [
      { index: 0, stopsNotReached: undefined },
      {
        index: 2,
        stopsNotReached: [{ declaredIndex: 1, reason: REASON }],
      },
      {
        index: undefined,
        stopsNotReached: [{ declaredIndex: 3, reason: REASON }],
      },
    ],
  )
})

// Protects from: a window that closed in the middle of the run leaving a replay that counts "Stop 2 of 2" and says nothing of the stop between them.
test('a test replay whose window ended before the seal names the stop its run went on without', async (context) => {
  // Arrange
  const { directory, header, writer, stopAt } =
    await openFourStopHistory(context)
  await writer.appendStop(stopAt(0))
  await writer.appendStop({ ...stopAt(2), stopsNotReached: [leftOut(1)] })
  await writer.abandon()

  // Act
  const reopened = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const history = await reopened.read(header.studyId)
  const [listed] = await reopened.list()

  // Assert
  const reason =
    'The run has no pause at src/theme.ts:1. Node test history has no verified final seal.'
  assert.equal(history.status, 'interrupted')
  assert.equal(history.reason, reason)
  assert.equal(listed?.reason, reason)
})

// Protects from: a history that lost a stop without a word being taken for one that went on without it, or being sealed as complete.
test('a test history refuses a gap in its stops that names no reason, and a complete seal without every stop', async (context) => {
  // Arrange
  const { writer, stopAt } = await openFourStopHistory(context)
  await writer.appendStop(stopAt(0))

  // Act
  const unnamedGap = writer.appendStop(stopAt(2))

  // Assert
  await assert.rejects(
    unnamedGap,
    /Node history source stops or terminal result are missing or reordered/,
  )
  await writer.abandon()

  // Arrange: another run names every stop it went on without.
  const named = await openFourStopHistory(context)
  await named.writer.appendStop(named.stopAt(0))
  await named.writer.appendResult(
    { ...PASSED, stopsNotReached: [leftOut(1), leftOut(2), leftOut(3)] },
    900,
  )

  // Act and Assert
  await assert.rejects(
    named.writer.finish('complete'),
    /cannot be marked complete without every ordered stop/,
  )
  await named.writer.abandon()
})

// Protects from: an older Codebook showing such a replay as damaged, or removing its files.
test('a Codebook that reads test history headers up to 6 lists no replay with a stop left out', async (context) => {
  // Arrange
  const { directory, writer, stopAt } = await openFourStopHistory(context)
  await writer.appendStop(stopAt(0))
  await writer.appendResult(
    { ...PASSED, stopsNotReached: [leftOut(1), leftOut(2), leftOut(3)] },
    900,
  )
  await writer.finish('partial', 'The test passed.')
  const olderHeader = z.looseObject({ version: z.number().max(6) })
  const olderCodebook = new NodeHistoryStore(
    {
      ...nodeTestStorageDescriptor,
      parseHeader: (value) => {
        olderHeader.parse(value)
        return nodeTestHistoryHeaderSchema.parse(value)
      },
    },
    directory,
    WORKSPACE_KEY,
  )

  // Act
  const listedByOlder = await olderCodebook.list()
  const listedHere = await new NodeTestHistoryStore(
    directory,
    WORKSPACE_KEY,
  ).list()

  // Assert
  assert.deepEqual(listedByOlder, [])
  assert.equal(listedHere.length, 1)
})
