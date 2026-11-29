import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test } from 'node:test'

import type { NodeTestHistoryIndex } from '../nodeTestHistorySchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { describeNodeTestReplay } from '../utils/describeNodeTestReplay'
import { indexNodeTestOutput } from '../utils/indexNodeTestOutput'
import { projectNodeTestApplication } from '../utils/projectNodeTestApplication'
import { projectNodeTestSection } from '../utils/projectNodeTestSection'
import { sanitizeNodeTestHistory } from '../utils/sanitizeNodeTestHistory'

import {
  saveBunTestHistory,
  saveFailedBunTestHistoryAtExitZero,
  saveRefusedBunTestHistory,
} from './utils/bunTestHistoryFixture'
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

// protects=F3 after a window reload: a Bun test replay whose report refused the cited test reopens with its stops attributed to no test: captureMissing names the report's sentence, the Saved studies row counts none of its stops explained, and the replay's capture line names the report; fails_when=the reopened replay lists no stop-attribution part, its row reads the stop as explained or askable, or its capture line drops the report's reason; no_claim=the Study pane's drawing of these lines (studyWorkspace tests) and the live seal of a real run (nodeTestBunReportRefusal tests)
test('a Bun test replay whose report refused the cited test reopens after a window reload with its stops attributed to no test', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-test-replay-'))
  context.after(() => removeTestFolder(directory))
  const refused = await saveRefusedBunTestHistory(
    new NodeTestHistoryStore(directory, WORKSPACE_KEY),
    'The title pattern matched 2 tests in test/core/redirect.test.ts: ["Redirect","handles redirect with explicit status"], ["Redirect handles","redirect with explicit status"]; Codebook requires exactly the cited test.',
  )

  // Act
  const reloadedWindow = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const [row] = await reloadedWindow.list()
  const shown = sanitizeNodeTestHistory(
    await reloadedWindow.read(refused.studyId),
  )
  const section = projectNodeTestSection({
    history: shown,
    selected: shown.entries.find((entry) => entry.type === 'stop'),
    selectedStopVerified: true,
    applicationClosed: false,
  })

  // Assert
  assert.ok(row)
  assert.deepEqual(row.captureMissing, [
    {
      kind: 'stop-attribution',
      reason:
        'The title pattern matched 2 tests in test/core/redirect.test.ts: ["Redirect","handles redirect with explicit status"], ["Redirect handles","redirect with explicit status"]; Codebook requires exactly the cited test.',
    },
  ])
  assert.equal(
    describeNodeTestReplay({ kind: 'saved-row', summary: row }),
    'Test replay · Test failed · exit code 1 · capture partial · 0 of 1 stops explained',
  )
  assert.equal(
    section.captureReason,
    'Capture partial: Test failed · exit code 1, and Bun\'s test report could not confirm the cited test: The title pattern matched 2 tests in test/core/redirect.test.ts: ["Redirect","handles redirect with explicit status"], ["Redirect handles","redirect with ex…',
  )
})

// Value: protects=the result fact Cycle 0156 saves for a Bun test whose JUnit report showed the cited test failed while Bun exited 0 (the result entry's reportStatus failed beside exit code 0): a replay reopened after a window reload names it in its Saved studies row and shows it at the result, in the Application pane's last line and in the Learning summary's locator, as "Test failed · exit code 0"; fails_when=the saved result keeps exit code 0 alone, or the reopened replay reads only the exit code, so the failing test reads "Test passed · exit code 0" everywhere; why_new=Cycle 0156 /gstack-ship pass 1 (Codex structured P2) added the fact, and a cycle that saves a new observation fact proves that a replay reopened after a reload names and shows it; seam=none; no_claim=the live run that records the fact (ownedNodeTestRunBun and nodeTestBunReportRefusal tests), the document's drawing (testOutputHtml tests) and a real window reload (the native check)
test('a Bun test replay whose report showed the cited test failed while Bun exited 0 reopens after a window reload reading Test failed · exit code 0', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-test-replay-'))
  context.after(() => removeTestFolder(directory))
  const failed = await saveFailedBunTestHistoryAtExitZero(
    new NodeTestHistoryStore(directory, WORKSPACE_KEY),
  )

  // Act
  const reloadedWindow = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const [row] = await reloadedWindow.list()
  const shown = sanitizeNodeTestHistory(
    await reloadedWindow.read(failed.studyId),
  )
  const result = shown.entries.find((entry) => entry.type === 'result')
  const application = projectNodeTestApplication(
    shown,
    indexNodeTestOutput(shown.entries),
    result,
    1,
    false,
  )
  const section = projectNodeTestSection({
    history: shown,
    selected: result,
    selectedStopVerified: true,
    applicationClosed: false,
  })

  // Assert
  assert.ok(row)
  assert.deepEqual(
    {
      testResult: row.testResult,
      savedRow: describeNodeTestReplay({ kind: 'saved-row', summary: row }),
    },
    {
      testResult: 'failed',
      savedRow:
        'Test replay · Test failed · exit code 0 · capture partial · 0 of 1 stops explained',
    },
  )
  assert.equal(application.end, 'Test failed · exit code 0')
  assert.equal(section.position, 'Result · Test failed · exit code 0 · 0.40 s')
})
