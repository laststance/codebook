import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test } from 'node:test'

import type { NodeTestHistoryIndex } from '../nodeTestHistorySchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { indexNodeTestOutput } from '../utils/indexNodeTestOutput'
import { projectNodeTestApplication } from '../utils/projectNodeTestApplication'
import { sanitizeNodeTestHistory } from '../utils/sanitizeNodeTestHistory'

import { saveBunTestHistory } from './utils/bunTestHistoryFixture'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { removeTestFolder } from './utils/removeTestFolder'

before(async () => {
  await realProcessStart(process.pid)
})

const WORKSPACE_KEY = sha256('study-format-bun-test-replay-workspace')

/**
 * Saves a Vitest run of `src/theme.test.ts › theme › switches to dark` that wrote one output line before the learner stopped it, through the real history writer.
 * @param store - The store of the window that ran the test.
 * @returns The history's header input.
 * @example const header = await saveStoppedVitestHistory(store)
 */
async function saveStoppedVitestHistory(store: NodeTestHistoryStore) {
  const vitestRun = nodeTestHistoryHeader(store.workspaceKey)
  const configuration = {
    ...vitestRun.configuration,
    testTitles: ['theme', 'switches to dark'],
  }
  const header = {
    ...vitestRun,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
  }
  const writer = await store.start(header)
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'RUN src/theme.test.ts\n',
  })
  await writer.finish('partial', 'The learner stopped this run.')
  return header
}

/**
 * Reads a saved replay as the reader shows it when it opens one: the verified history, its display copy and the Application pane's view at the given moment.
 * @param store - The store of the reloaded window.
 * @param studyId - The replay's study id.
 * @param selectedType - The kind of moment the replay is shown at: its first stop, or its first output when it has no stop.
 * @returns The Application pane's view of that moment.
 * @example (await applicationViewOnOpen(store, studyId, 'stop')).test // => 'Bun test · test/core/redirect.test.ts › …'
 */
async function applicationViewOnOpen(
  store: NodeTestHistoryStore,
  studyId: string,
  selectedType: NodeTestHistoryIndex['entries'][number]['type'],
) {
  const shown = sanitizeNodeTestHistory(await store.read(studyId))
  return projectNodeTestApplication(
    shown,
    indexNodeTestOutput(shown.entries),
    shown.entries.find((entry) => entry.type === selectedType),
    1,
    false,
  )
}

// protects=AC4: a Bun test replay reopened after a window reload names its runner beside its test in the Application pane's header line and accessible name, while a Vitest replay reopened the same way names its test alone; fails_when=the reopened Bun test replay shows its test without "Bun test", or the Vitest replay gains a runner name; no_claim=the Learning summary's heading and the Saved studies row (they name no runner), the document's drawing (testOutputHtml tests) and a real window reload (Task 5's native check)
test('a Bun test replay reopened after a window reload names Bun test beside its test, and a Vitest replay names its test alone', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-test-replay-'))
  context.after(() => removeTestFolder(directory))
  const runWindow = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const bunTest = await saveBunTestHistory(runWindow)
  const vitest = await saveStoppedVitestHistory(runWindow)

  // Act
  const reloadedWindow = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const listed = await reloadedWindow.list()
  const bunTestView = await applicationViewOnOpen(
    reloadedWindow,
    bunTest.studyId,
    'stop',
  )
  const vitestView = await applicationViewOnOpen(
    reloadedWindow,
    vitest.studyId,
    'output',
  )

  // Assert
  assert.equal(listed.length, 2)
  assert.equal(
    bunTestView.test,
    'Bun test · test/core/redirect.test.ts › Redirect › handles redirect with explicit status',
  )
  assert.equal(
    bunTestView.name,
    'Recorded test output · Bun test · test/core/redirect.test.ts › Redirect › handles redirect with explicit status · 0.20 s',
  )
  assert.equal(vitestView.test, 'src/theme.test.ts › theme › switches to dark')
  assert.equal(
    vitestView.name,
    'Recorded test output · src/theme.test.ts › theme › switches to dark · 0.10 s',
  )
})
