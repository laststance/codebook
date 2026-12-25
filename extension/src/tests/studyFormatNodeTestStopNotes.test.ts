import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test } from 'node:test'

import { NODE_TEST_HISTORY_DIRECTORY } from '../constants'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import type { NodeTestSourceStop } from '../ownedNodeTestRun'
import { projectNodeTestSection } from '../utils/projectNodeTestSection'
import { readJsonPage } from '../utils/readJsonPage'
import { readTestEventsPage } from '../utils/readTestHistoryEvents'
import { sanitizeNodeTestHistory } from '../utils/sanitizeNodeTestHistory'

import {
  nodeNativeHistoryHeader,
  WORKSPACE_KEY,
} from './utils/nodeNativeTestHarness'
import { realProcessStart } from './utils/realProcessStart'
import { removeTestFolder } from './utils/removeTestFolder'

before(async () => {
  await realProcessStart(process.pid)
})

// Protects from: a replay reopened after a window reload shows a pass as fast enough, a timeout as code that fails, or a stop as called by the test; or an older Codebook shows the history as damaged.
test('a Node test replay reopened after a window reload says what became of the timeout and that Codebook cannot tell what called a stop, under header 6, and nothing for a stop without either', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-node-test-notes-'))
  context.after(() => removeTestFolder(directory))
  const notes: Array<Partial<NodeTestSourceStop>> = [
    { attribution: 'timing', ownTimeout: { offMs: 300 } },
    { ownTimeout: { countsPauses: true } },
    {},
  ]
  const studyIds: string[] = []
  for (const [index, noted] of notes.entries()) {
    const { version: _version, ...input } = nodeNativeHistoryHeader()
    const runId = `22222222-2222-4222-8222-22222222222${index}`
    const studyId = `${input.instanceId}_${runId}`
    const runWindow = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
    const writer = await runWindow.start({ ...input, runId, studyId })
    await writer.appendStop({
      index: 0,
      runId,
      sessionId: 'session',
      threadId: 1,
      elapsedMs: 10,
      worker: { pid: 1, processGroup: 1, workspace: '/private/repo' },
      source: input.configuration.source,
      frame: { id: 1, name: 'abort', line: 1, column: 1 },
      variables: [],
      facts: [],
      debuggerSnapshot: {
        version: 1,
        frames: [],
        variables: [],
        limitations: [],
      },
      ...noted,
    })
    await writer.appendResult({ exitCode: 0, signal: null, output: '' }, 900)
    await writer.finish('complete')
    studyIds.push(studyId)
  }

  // Act
  const reloadedWindow = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const listed = await reloadedWindow.list()
  const reopened = await Promise.all(
    studyIds.map(async (studyId) => {
      const shown = sanitizeNodeTestHistory(await reloadedWindow.read(studyId))
      const sectionAt = (type: 'stop' | 'result') =>
        projectNodeTestSection({
          history: shown,
          selected: shown.entries.find((entry) => entry.type === type),
          selectedStopVerified: true,
          applicationClosed: false,
        })
      const page = readTestEventsPage(
        `codebook://node-history/${studyId}`,
        shown.entries,
        undefined,
        readJsonPage,
      )
      const [stop]: Array<{ timeoutNote?: string; attributionNote?: string }> =
        JSON.parse(JSON.parse('text' in page ? page.text : '{}').content)
      const header = await readFile(
        join(directory, NODE_TEST_HISTORY_DIRECTORY, studyId, 'header.json'),
        'utf8',
      )
      return {
        version: JSON.parse(header).version,
        atStop: [sectionAt('stop').attribution, sectionAt('stop').timeoutNote],
        atResult: sectionAt('result').timeoutNote,
        toTheChat: [stop?.attributionNote, stop?.timeoutNote],
      }
    }),
  )

  // Assert
  const timing =
    'This code ran while the test was running; Codebook cannot tell what called it.'
  const off =
    "This test's own timeout of 300 ms was off while Codebook ran it; a test that is too slow does not fail by it here."
  const pausesCount =
    "Pauses count towards this test's own timeout in this run."
  assert.deepEqual(
    listed.map(({ verification }) => verification),
    ['verified', 'verified', 'verified'],
  )
  assert.deepEqual(reopened, [
    {
      version: 6,
      atStop: [timing, off],
      atResult: off,
      toTheChat: [timing, off],
    },
    {
      version: 6,
      atStop: [undefined, pausesCount],
      atResult: pausesCount,
      toTheChat: [undefined, pausesCount],
    },
    {
      version: 4,
      atStop: [undefined, undefined],
      atResult: undefined,
      toTheChat: [undefined, undefined],
    },
  ])
})
