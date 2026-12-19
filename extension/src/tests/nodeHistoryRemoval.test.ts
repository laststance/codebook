import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import { createExtensionStorageDescriptor } from '../chromeExtensionStorageDescriptor'
import { SavedStudyStorageFullError } from '../errors'
import { NodeHistoryStore } from '../nodeTestHistoryStore'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { RustBinConfiguration } from '../rustBinConfigSchemas'
import { startRustBinHistory } from '../utils/startRustBinHistory'
import { withStorageLock } from '../utils/withStorageLock'

import {
  EXTENSION_WORKSPACE_KEY,
  extensionHistoryHeader,
} from './utils/chromeExtensionHistoryFixture'
import { runScriptHistory } from './utils/nodeScriptHistoryFixture'
import {
  nodeServerHistoryHeader,
  openServerRepository,
} from './utils/nodeServerHistoryFixture'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { RUST_BIN_FIXTURE_SOURCE } from './utils/rustBinHarness'
import {
  RUST_PASSED_VERDICT,
  runRustTestHistory,
} from './utils/rustTestHistoryFixture'
import {
  writeExtensionHistory,
  type ExtensionScriptStep,
} from './utils/sealedExtensionHistory'

before(async () => {
  await realProcessStart(process.pid)
})

const REMOVAL_DIRECTORY = 'removed-histories.v1'

/** One page stop and a result: journal sequences 1 to 4. */
const SCRIPT: ExtensionScriptStep[] = [
  { at: 100, type: 'open', pauseId: 'p1', stopIndex: 1, context: 'page' },
  { at: 101, type: 'capture', pauseId: 'p1', stopIndex: 1, context: 'page' },
  { at: 200, type: 'close', pauseId: 'p1' },
  { at: 300, type: 'result' },
]

/** Learning material citing the result of {@link SCRIPT}. */
const MATERIAL = {
  question: 'Why does Save fail?',
  title: 'Saving a note',
  summary: 'The popup asks the worker to save.',
  participants: [{ id: 'extension', label: 'Extension' }],
  steps: [
    {
      id: 'result',
      from: 'extension',
      to: 'extension',
      label: 'Result',
      explanation: 'The save changed the value.',
      evidence: 'observed' as const,
      reference: { type: 'result' as const, sequence: 4 },
    },
  ],
}

/** A repository over a fresh learning directory and one sealed extension history in it. */
async function openWithSealedHistory(context: TestContext, limit = 64) {
  const { repository, learningDirectory } = await openServerRepository(
    context,
    { limit, workspaceKey: EXTENSION_WORKSPACE_KEY },
  )
  const history = await writeExtensionHistory(
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
    SCRIPT,
  )
  return {
    repository,
    learningDirectory,
    store: repository.extensionHistories,
    studyId: history.studyId,
  }
}

// protects=deleting a sealed Extension replay takes it out of the listing and the shared limit and keeps its files in the removal staging folder for the Trash; fails_when=the history stays listed, still counts a place, or its files are gone before the Trash has them; no_claim=the editor's Trash move
test('removing a sealed extension history unlists it, frees its place and stages its files', async (context) => {
  // Arrange
  const { repository, learningDirectory, store, studyId } =
    await openWithSealedHistory(context, 1)
  const listedBefore = (await store.list()).length
  const placesBefore = await repository.countHistories(10)

  // Act
  const removal = await store.removeHistory(studyId, () => false)

  // Assert
  assert.equal(listedBefore, 1)
  assert.equal(placesBefore, 1)
  assert.equal(removal.outcome, 'removed')
  assert.equal(await store.list().then((list) => list.length), 0)
  assert.equal(await repository.countHistories(10), 0)
  assert.equal(store.holdsHistoryFolder(studyId), false)
  const staged = await readdir(join(learningDirectory, REMOVAL_DIRECTORY))
  assert.equal(staged.length, 1)
  assert.equal(staged[0]?.startsWith(`${studyId}.`), true)
  assert.equal(
    existsSync(
      join(learningDirectory, REMOVAL_DIRECTORY, staged[0], 'events.jsonl'),
    ),
    true,
  )
  // The freed place admits a new history under the limit of one.
  const writer = await store.start(
    extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
  )
  writer.abandon()
})

// protects=a history whose run still records in this window is never removed; fails_when=the rename runs under a live writer, so the run's next append fails; no_claim=a writer of another window
test('removing an extension history is refused while its writer is live in this window', async (context) => {
  // Arrange
  const { store, learningDirectory } = await openWithSealedHistory(context)
  const header = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const writer = await store.start(header)

  // Act
  const removal = await store.removeHistory(header.studyId, () => false)

  // Assert
  assert.deepEqual(removal, { outcome: 'refused', reason: 'recording' })
  assert.equal(store.holdsHistoryFolder(header.studyId), true)
  assert.equal(existsSync(join(learningDirectory, REMOVAL_DIRECTORY)), false)
  writer.abandon()
})

// protects=a history another window judged live still writes is never removed, a writer judged gone is; fails_when=a live foreign writer loses its folder or a crashed writer's history can never be deleted; no_claim=the process judge itself (injected)
test('removing an extension history is refused while another window’s writer is live and allowed once it is gone', async (context) => {
  // Arrange
  const { learningDirectory } = await openWithSealedHistory(context)
  const writing = new NodeHistoryStore(
    createExtensionStorageDescriptor(),
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
  )
  let verdict: 'live' | 'gone' | 'unread' = 'live'
  const reading = new NodeHistoryStore(
    createExtensionStorageDescriptor(),
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
    () => 64,
    async () => 0,
    { now: Date.now, judge: async () => verdict },
  )
  const header = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const writer = await writing.start(header)

  // Act
  const whileLive = await reading.removeHistory(header.studyId, () => false)
  verdict = 'unread'
  const whileUnreadable = await reading.removeHistory(
    header.studyId,
    () => false,
  )
  verdict = 'gone'
  const afterCrash = await reading.removeHistory(header.studyId, () => false)

  // Assert
  assert.deepEqual(whileLive, { outcome: 'refused', reason: 'recording' })
  assert.deepEqual(whileUnreadable, { outcome: 'refused', reason: 'recording' })
  assert.equal(afterCrash.outcome, 'removed')
  writer.abandon()
})

// protects=a window that cannot read another window's writer record (EMFILE, EBUSY) leaves that live recording's temporary frame blobs alone; fails_when=reading the history as interrupted removes `frames/*.tmp`, so the writing window's next rename fails and its later frames are lost; no_claim=the process judge itself (injected)
test('reading an unsealed extension history whose writer record cannot be read keeps its temporary frame blobs', async (context) => {
  // Arrange
  const { learningDirectory } = await openWithSealedHistory(context)
  const writing = new NodeHistoryStore(
    createExtensionStorageDescriptor(),
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
  )
  const reading = new NodeHistoryStore(
    createExtensionStorageDescriptor(),
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
    () => 64,
    async () => 0,
    { now: Date.now, judge: async () => 'unread' },
  )
  const header = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const writer = await writing.start(header)
  const framesDirectory = join(writer.historyDirectory, 'frames')
  await mkdir(framesDirectory, { recursive: true })
  const inFlight = join(framesDirectory, `${'a'.repeat(64)}.png.blob.tmp`)
  await writeFile(inFlight, 'partial png')

  // Act
  await reading.read(header.studyId)

  // Assert
  assert.equal(existsSync(inFlight), true)
  writer.abandon()
})

// protects=a replay the reader shows is never removed; fails_when=the folder moves under an open replay; no_claim=what the reader does after the refusal
test('removing an extension history is refused while its replay is open', async (context) => {
  // Arrange
  const { store, studyId } = await openWithSealedHistory(context)

  // Act
  const removal = await store.removeHistory(studyId, () => true)

  // Assert
  assert.deepEqual(removal, { outcome: 'refused', reason: 'open' })
  assert.equal(store.holdsHistoryFolder(studyId), true)
})

// protects=a reader-position write that is queued keeps the history, and a write accepted after the removal began is dropped without creating a folder; fails_when=the rename runs under a queued write or the late write recreates the history folder; no_claim=a write in another window
test('a removal and a reader-position write racing leave either the saved position or no folder, never a recreated one', async (context) => {
  // Arrange
  const { store, learningDirectory, studyId } =
    await openWithSealedHistory(context)
  const folder = join(learningDirectory, 'chrome-extensions.v1', studyId)

  // Act: the write is queued first, then the removal asks.
  const queued = store.saveReaderPosition(studyId, 1)
  const refused = await store.removeHistory(studyId, () => false)
  await queued
  // Act: the removal begins first, then a write is accepted.
  const removing = store.removeHistory(studyId, () => false)
  const late = store.saveReaderPosition(studyId, 1)
  const lateOutcome = await late.then(
    () => 'written',
    (error: Error) => error.message,
  )
  const removed = await removing

  // Assert
  assert.deepEqual(refused, { outcome: 'refused', reason: 'saving' })
  assert.equal(lateOutcome, 'No Node history has this study id.')
  assert.equal(removed.outcome, 'removed')
  assert.equal(existsSync(folder), false)
})

// protects=a learning-material save queued for a history keeps it, and a material save arriving after the removal is refused and recreates nothing; fails_when=the removal runs under a queued save or a late save recreates the folder; no_claim=a save of another window
test('a removal and a learning-material save racing leave either the saved material or no folder, never a recreated one', async (context) => {
  // Arrange
  const { store, learningDirectory, studyId } =
    await openWithSealedHistory(context)
  const folder = join(learningDirectory, 'chrome-extensions.v1', studyId)

  // Act
  const queued = store.saveLearningMaterial(studyId, 0, MATERIAL)
  const refused = await store.removeHistory(studyId, () => false)
  const saved = await queued
  const removed = await store.removeHistory(studyId, () => false)
  const lateSave = await store
    .saveLearningMaterial(studyId, saved.revision, MATERIAL)
    .then(
      () => 'saved',
      (error: Error) => error.message,
    )

  // Assert
  assert.deepEqual(refused, { outcome: 'refused', reason: 'saving' })
  assert.equal(saved.revision, 1)
  assert.equal(removed.outcome, 'removed')
  assert.equal(lateSave, 'No Node history has this study id.')
  assert.equal(existsSync(folder), false)
})

// protects=a rename that fails leaves the history listed with all its files and a refusal; fails_when=the history vanishes from the list or loses files when its staging folder cannot be made; no_claim=every filesystem failure mode
test('a failed rename leaves the extension history listed and unchanged', async (context) => {
  // Arrange: a file where the staging folder belongs makes the rename's first step fail.
  const { store, learningDirectory, studyId } = await openWithSealedHistory(
    context,
    1,
  )
  await writeFile(join(learningDirectory, REMOVAL_DIRECTORY), 'not a folder')

  // Act
  const removal = await store.removeHistory(studyId, () => false)

  // Assert
  assert.deepEqual(removal, { outcome: 'refused', reason: 'renameFailed' })
  assert.deepEqual(
    (await store.list()).map((summary) => summary.studyId),
    [studyId],
  )
  assert.equal(
    existsSync(join(store.historyDirectory(studyId), 'events.jsonl')),
    true,
  )
})

// protects=a second removal of one history is a refusal and releases no second place; fails_when=the second call reports removed or the shared count goes below the real number of histories; no_claim=concurrent removals from two windows
test('removing an extension history twice releases its place once', async (context) => {
  // Arrange
  const { repository, store, studyId } = await openWithSealedHistory(context, 2)
  const other = await store.start(
    extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
  )
  other.abandon()

  // Act
  const first = await store.removeHistory(studyId, () => false)
  const second = await store.removeHistory(studyId, () => false)

  // Assert
  assert.equal(first.outcome, 'removed')
  assert.deepEqual(second, { outcome: 'refused', reason: 'unknown' })
  assert.equal(await repository.countHistories(10), 1)
})

// protects=all six non-browser history profiles can be removed by their store, unlisting them and freeing shared limit slots, while a descriptor with removable: false still refuses unsupported; fails_when=any of the six profiles still refuses removal or a non-removable descriptor allows removal; no_claim=the Saved studies UI sentences (workspace tests)
test('all six non-browser history stores remove their histories and a non-removable descriptor still refuses unsupported', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(
    context,
    {
      limit: 10,
      workspaceKey: EXTENSION_WORKSPACE_KEY,
    },
  )
  const testHeader = nodeTestHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const testWriter = await repository.testHistories.start(testHeader)
  await testWriter.appendOutput({
    sequence: 1,
    elapsedMs: 10,
    channel: 'stdout',
    text: 'ok\n',
  })
  await testWriter.finish('partial')

  const serverHeader = nodeServerHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const serverWriter = await repository.serverHistories.start(serverHeader)
  await serverWriter.appendRequest({
    elapsedMs: 1,
    attempt: 1,
    method: 'POST',
    path: '/api/items',
    bodyBytes: 14,
  })
  await serverWriter.appendOutput({
    elapsedMs: 10,
    channel: 'stdout',
    text: 'listening\n',
  })
  await serverWriter.seal({ elapsedMs: 20, reason: 'stopped' })

  const scriptRun = await runScriptHistory(
    context,
    {
      declaredStops: 1,
      hits: [0],
      end: {
        kind: 'exited',
        exitCode: 0,
        stopsReached: [0],
        stopsNeverReached: [],
      },
    },
    repository,
  )

  const rustTestRun = await runRustTestHistory(
    context,
    {
      output: ['running 1 test\n'],
      stops: [{ index: 0 }],
      end: {
        kind: 'exited',
        verdict: RUST_PASSED_VERDICT,
        stopsReached: [0],
        stopsNotReached: [],
      },
    },
    repository,
  )

  const rustBinConfiguration: RustBinConfiguration = {
    version: 1,
    adapter: 'cargo-bin',
    book: { bookId: 'cli', revision: 1, nodeId: 'run-cli', anchorIndex: 0 },
    package: 'fallow-cli',
    bin: 'fallow',
    args: ['list'],
    cwd: '.',
    source: {
      path: 'src/main.rs',
      hash: sha256(RUST_BIN_FIXTURE_SOURCE),
      line: 3,
      column: 5,
    },
    inspections: [{ path: 'count', mode: 'value', required: true }],
  }
  const rustBinStart = await startRustBinHistory({
    repository,
    workspace: learningDirectory,
    run: {
      instanceId: testHeader.instanceId,
      runId: '11111111-1111-4111-8111-111111111111',
      createdAtMs: Date.UTC(2026, 11, 16, 2, 0, 0),
      question: 'How does fallow run?',
      configuration: rustBinConfiguration,
      configurationHash: sha256(JSON.stringify(rustBinConfiguration)),
    },
    hideRoots: (text) => text,
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  assert.ok('recorder' in rustBinStart)
  rustBinStart.recorder.sink.output(10, 'stdout', 'ok\n')
  await rustBinStart.recorder.seal(undefined, 10_000)
  const rustBinStudyId = `${testHeader.instanceId}_11111111-1111-4111-8111-111111111111`

  const extensionHistory = await writeExtensionHistory(
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
    SCRIPT,
  )

  const nonRemovableStore = new NodeHistoryStore(
    { ...createExtensionStorageDescriptor(), removable: false },
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
  )
  const countBefore = await repository.countHistories(20)

  // Act
  const nonRemovable = await nonRemovableStore.removeHistory(
    extensionHistory.studyId,
    () => false,
  )
  const removals = await Promise.all([
    repository.testHistories.removeHistory(testHeader.studyId, () => false),
    repository.serverHistories.removeHistory(serverHeader.studyId, () => false),
    repository.scriptHistories.removeHistory(scriptRun.studyId, () => false),
    repository.rustTestHistories.removeHistory(
      rustTestRun.studyId,
      () => false,
    ),
    repository.rustBinHistories.removeHistory(rustBinStudyId, () => false),
    repository.extensionHistories.removeHistory(
      extensionHistory.studyId,
      () => false,
    ),
  ])

  // Assert
  assert.equal(countBefore, 6)
  assert.deepEqual(nonRemovable, { outcome: 'refused', reason: 'unsupported' })
  assert.deepEqual(
    removals.map((result) => result.outcome),
    ['removed', 'removed', 'removed', 'removed', 'removed', 'removed'],
  )
  assert.equal(await repository.countHistories(20), 0)
})

// protects=ownsHistoryFolder refuses symlinked folders, corrupt/missing headers, foreign workspace keys and mismatched studyIds while allowing listed unavailable histories whose header is valid; fails_when=a spoofed or foreign folder is renamed out of the store or a listed unavailable replay cannot be removed; no_claim=the Trash move itself
test('removeHistory refuses symlink, missing header, foreign workspace or studyId mismatch, and allows unavailable histories with a valid owned header', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(
    context,
    {
      workspaceKey: EXTENSION_WORKSPACE_KEY,
    },
  )
  const store = repository.testHistories
  const outsideTarget = join(learningDirectory, 'outside-target')
  await mkdir(outsideTarget, { recursive: true })

  // 1. Symlinked folder under store root
  const symlinkStudyId =
    '11111111-1111-4111-8111-111111111111_22222222-2222-4222-8222-222222222222'
  await mkdir(join(learningDirectory, 'node-tests.v1'), { recursive: true })
  await symlink(
    outsideTarget,
    store.historyDirectory(symlinkStudyId),
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  // 2. Folder without header.json
  const missingHeaderId =
    '11111111-1111-4111-8111-111111111111_33333333-3333-4333-8333-333333333333'
  await mkdir(store.historyDirectory(missingHeaderId), { recursive: true })

  // 3. Folder with foreign workspaceKey
  const foreignHeader = nodeTestHistoryHeader(sha256('another-workspace'))
  await mkdir(store.historyDirectory(foreignHeader.studyId), {
    recursive: true,
  })
  await writeFile(
    join(store.historyDirectory(foreignHeader.studyId), 'header.json'),
    JSON.stringify({ ...foreignHeader, formatVersion: 1 }),
  )

  // 4. Folder whose header.studyId disagrees with folder name
  const mismatchFolderId =
    '11111111-1111-4111-8111-111111111111_44444444-4444-4444-8444-444444444444'
  const mismatchHeader = nodeTestHistoryHeader(EXTENSION_WORKSPACE_KEY)
  await mkdir(store.historyDirectory(mismatchFolderId), { recursive: true })
  await writeFile(
    join(store.historyDirectory(mismatchFolderId), 'header.json'),
    JSON.stringify({ ...mismatchHeader, formatVersion: 1 }),
  )

  // 5. Listed unavailable history (valid owned header, corrupt events.jsonl)
  const unavailableHeader = nodeTestHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const writer = await store.start(unavailableHeader)
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 10,
    channel: 'stdout',
    text: 'ok\n',
  })
  await writer.finish('partial')
  await writeFile(
    join(store.historyDirectory(unavailableHeader.studyId), 'events.jsonl'),
    '{not valid json\n',
  )
  const listedUnavailable = (await store.list()).find(
    (entry) => entry.studyId === unavailableHeader.studyId,
  )

  // Act
  const symlinkResult = await store.removeHistory(symlinkStudyId, () => false)
  const missingResult = await store.removeHistory(missingHeaderId, () => false)
  const foreignResult = await store.removeHistory(
    foreignHeader.studyId,
    () => false,
  )
  const mismatchResult = await store.removeHistory(
    mismatchFolderId,
    () => false,
  )
  const unavailableResult = await store.removeHistory(
    unavailableHeader.studyId,
    () => false,
  )

  // Assert
  assert.equal(listedUnavailable?.verification, 'unavailable')
  // A folder whose header.studyId disagrees with its folder name must never be listed under another replay's studyId (Codex P1 #2).
  assert.equal(
    (await store.list()).some(
      (entry) => entry.studyId === mismatchHeader.studyId,
    ),
    false,
  )
  assert.deepEqual(symlinkResult, { outcome: 'refused', reason: 'unknown' })
  assert.deepEqual(missingResult, { outcome: 'refused', reason: 'unknown' })
  assert.deepEqual(foreignResult, { outcome: 'refused', reason: 'unknown' })
  assert.deepEqual(mismatchResult, { outcome: 'refused', reason: 'unknown' })
  assert.equal(unavailableResult.outcome, 'removed')
  assert.equal(existsSync(outsideTarget), true)
  assert.equal(existsSync(store.historyDirectory(foreignHeader.studyId)), true)
  assert.equal(existsSync(store.historyDirectory(mismatchFolderId)), true)
  assert.equal(
    existsSync(store.historyDirectory(unavailableHeader.studyId)),
    false,
  )
})

// protects=a learning-decision write queued for a history blocks removal as saving, and a late decision write during or after removal fails cleanly without recreating the folder; fails_when=saveLearningDecision races with rename or recreates a removed history directory; no_claim=a write of another window
test('a removal and a learning-decision write racing leave either the decision or no folder, never a recreated one', async (context) => {
  // Arrange
  const { store, learningDirectory, studyId } =
    await openWithSealedHistory(context)
  const folder = join(learningDirectory, 'chrome-extensions.v1', studyId)

  // Act: queued decision write blocks removal
  const queued = store.saveLearningDecision(studyId, true)
  const refused = await store.removeHistory(studyId, () => false)
  const decision = await queued

  // Act: removal started first makes a concurrent/late decision write fail cleanly
  const removing = store.removeHistory(studyId, () => false)
  const lateDecision = await store.saveLearningDecision(studyId, false).then(
    () => 'saved',
    (error: Error) => error.message,
  )
  const removed = await removing

  // Assert
  assert.deepEqual(refused, { outcome: 'refused', reason: 'saving' })
  assert.equal(decision.understood, true)
  assert.equal(removed.outcome, 'removed')
  assert.equal(lateDecision, 'No Node history has this study id.')
  assert.equal(existsSync(folder), false)
})

// protects=a step-understanding write blocks removal while in flight, releases its lock on completion, and rejects without recreating the folder after removal; fails_when=saveStepUnderstanding runs across rename, fails to block removal as saving, leaks its counter, or recreates a deleted history directory; no_claim=a write of another window
test('a removal and a step-understanding write racing block while in flight and never recreate a removed history folder', async (context) => {
  // Arrange
  const { store, learningDirectory, studyId } =
    await openWithSealedHistory(context)
  const folder = join(learningDirectory, 'chrome-extensions.v1', studyId)
  const stepRecord = {
    stepId: 'result',
    stepHash: sha256('result'),
    understood: true,
    at: '2026-10-28T00:00:00.000Z',
  }
  const stepList = [{ stepId: 'result', stepHash: sha256('result') }]

  // Act: queued step-understanding write blocks removal as saving
  const queued = store.saveStepUnderstanding(studyId, stepRecord, stepList)
  const refused = await store.removeHistory(studyId, () => false)
  await queued

  // Act: once queued write finishes, removal succeeds and a concurrent/late write fails cleanly
  const removing = store.removeHistory(studyId, () => false)
  const lateStep = await store
    .saveStepUnderstanding(
      studyId,
      { ...stepRecord, understood: false },
      stepList,
    )
    .then(
      () => 'saved',
      (error: Error) => error.message,
    )
  const removed = await removing

  // Assert
  assert.deepEqual(refused, { outcome: 'refused', reason: 'saving' })
  assert.equal(removed.outcome, 'removed')
  assert.equal(lateStep, 'No Node history has this study id.')
  assert.equal(existsSync(folder), false)
})

// protects=ownsHistoryFolder refuses a symlinked store root and renameOutOfListing refuses a symlinked staging directory, while writeLearningMaterial and saveReaderPosition normalize cross-window deletions to No Node history has this study id; fails_when=a symlinked store or staging root is traversed or a deleted folder leaks NodeLearningRevisionChangedError or a raw filesystem path; no_claim=OS symlink permissions
test('removeHistory refuses symlinked store or staging directories and sidecar writes normalize cross-window deletions', async (context) => {
  // Arrange (1): store root itself replaced by a symlink -> ownsHistoryFolder refuses as unknown
  const symlinkType = process.platform === 'win32' ? 'junction' : 'dir'
  const first = await openServerRepository(context, {
    workspaceKey: EXTENSION_WORKSPACE_KEY,
  })
  const firstHeader = nodeTestHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const firstWriter = await first.repository.testHistories.start(firstHeader)
  await firstWriter.appendOutput({
    sequence: 1,
    elapsedMs: 10,
    channel: 'stdout',
    text: 'ok\n',
  })
  await firstWriter.finish('partial')
  const outsideStore = join(first.learningDirectory, 'outside-store')
  await mkdir(join(outsideStore, firstHeader.studyId), { recursive: true })
  await writeFile(
    join(outsideStore, firstHeader.studyId, 'header.json'),
    JSON.stringify({ ...firstHeader, formatVersion: 1 }),
  )
  const storeRoot = join(first.learningDirectory, 'node-tests.v1')
  // not cleanup: replace the store root directory with a symlink to test parent-symlink refusal
  await rm(storeRoot, { recursive: true, force: true })
  await symlink(outsideStore, storeRoot, symlinkType)

  // Arrange (2): staging directory (removed-histories.v1) replaced by a symlink -> renameOutOfListing refuses as renameFailed
  const second = await openServerRepository(context, {
    workspaceKey: EXTENSION_WORKSPACE_KEY,
  })
  const secondHeader = nodeTestHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const secondWriter = await second.repository.testHistories.start(secondHeader)
  await secondWriter.appendOutput({
    sequence: 1,
    elapsedMs: 10,
    channel: 'stdout',
    text: 'ok\n',
  })
  await secondWriter.finish('partial')
  const outsideStaging = join(second.learningDirectory, 'outside-staging')
  await mkdir(outsideStaging, { recursive: true })
  await symlink(
    outsideStaging,
    join(second.learningDirectory, REMOVAL_DIRECTORY),
    symlinkType,
  )

  // Arrange (3): save revision 1, then another window deletes the folder while saveLearningMaterial waits for the storage lock (and before saveReaderPosition)
  const third = await openWithSealedHistory(context)
  await third.store.saveLearningMaterial(third.studyId, 0, MATERIAL)
  const thirdFolder = join(
    third.learningDirectory,
    'chrome-extensions.v1',
    third.studyId,
  )

  // Act
  const parentSymlinkResult =
    await first.repository.testHistories.removeHistory(
      firstHeader.studyId,
      () => false,
    )
  const stagingSymlinkResult =
    await second.repository.testHistories.removeHistory(
      secondHeader.studyId,
      () => false,
    )
  let saveUnderLock!: Promise<string>
  // Synchronize deterministically right after prepareLearningMaterial's read succeeds, without any sleep.
  let resolveReadStarted!: () => void
  const readCompleted = new Promise<void>((resolve) => {
    resolveReadStarted = resolve
  })
  const originalRead = third.store.read.bind(third.store)
  let intercepted = false
  third.store.read = async (id) => {
    const result = await originalRead(id)
    if (!intercepted && id === third.studyId) {
      intercepted = true
      resolveReadStarted()
    }
    return result
  }
  await withStorageLock(third.learningDirectory, async () => {
    saveUnderLock = third.store
      .saveLearningMaterial(third.studyId, 1, MATERIAL)
      .then(
        () => 'saved',
        (error: Error) => error.message,
      )
    await readCompleted
    // not cleanup: simulate another window removing the history folder while saveLearningMaterial waits for the lock
    await rm(thirdFolder, { recursive: true, force: true })
  })
  third.store.read = originalRead
  const writeMaterialError = await saveUnderLock
  const savePositionError = await third.store
    .saveReaderPosition(third.studyId, 1)
    .then(
      () => 'saved',
      (error: Error) => error.message,
    )

  // Assert
  assert.deepEqual(parentSymlinkResult, {
    outcome: 'refused',
    reason: 'unknown',
  })
  assert.deepEqual(stagingSymlinkResult, {
    outcome: 'refused',
    reason: 'renameFailed',
  })
  assert.equal(
    existsSync(
      second.repository.testHistories.historyDirectory(secondHeader.studyId),
    ),
    true,
  )
  assert.equal(writeMaterialError, 'No Node history has this study id.')
  assert.equal(savePositionError, 'No Node history has this study id.')
  assert.equal(existsSync(thirdFolder), false)
})

// protects=NodeHistoryRepository.resolveUnique reports ambiguous when two profile stores hold the same studyId while storeFor(profile) resolves each exact profile store; fails_when=resolveUnique silently picks the first matching store; no_claim=the workspace UI message
test('NodeHistoryRepository.resolveUnique reports ambiguous across stores sharing a studyId while storeFor targets each profile', async (context) => {
  // Arrange
  const { repository } = await openServerRepository(context, {
    workspaceKey: EXTENSION_WORKSPACE_KEY,
  })
  const testHeader = nodeTestHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const serverHeader = {
    ...nodeServerHistoryHeader(EXTENSION_WORKSPACE_KEY),
    studyId: testHeader.studyId,
    instanceId: testHeader.instanceId,
    runId: testHeader.runId,
  }
  const testWriter = await repository.testHistories.start(testHeader)
  await testWriter.appendOutput({
    sequence: 1,
    elapsedMs: 10,
    channel: 'stdout',
    text: 'ok\n',
  })
  await testWriter.finish('partial')
  const serverWriter = await repository.serverHistories.start(serverHeader)
  await serverWriter.appendRequest({
    elapsedMs: 1,
    attempt: 1,
    method: 'POST',
    path: '/api/items',
    bodyBytes: 14,
  })
  await serverWriter.appendOutput({
    elapsedMs: 10,
    channel: 'stdout',
    text: 'ok\n',
  })
  await serverWriter.seal({ elapsedMs: 20, reason: 'stopped' })

  // Act
  const ambiguous = repository.resolveUnique(testHeader.studyId)
  const removedTest = await repository
    .storeFor('node-test')
    .store.removeHistory(testHeader.studyId, () => false)
  const afterTestRemoved = repository.resolveUnique(testHeader.studyId)

  // Assert
  assert.deepEqual(ambiguous, {
    status: 'ambiguous',
    profiles: ['node-test', 'node-server'],
  })
  assert.equal(removedTest.outcome, 'removed')
  assert.equal(afterTestRemoved.status, 'found')
  if (afterTestRemoved.status === 'found') {
    assert.equal(afterTestRemoved.resolved.profile, 'node-server')
  }
})

// protects=two windows over one learning directory never both take the last place across the extension and server profiles; fails_when=both starts succeed so the library holds more histories than its limit; no_claim=which window wins
test('two windows starting an extension and a server history compete for the last place', async (context) => {
  // Arrange
  const first = await openServerRepository(context, {
    limit: 1,
    workspaceKey: EXTENSION_WORKSPACE_KEY,
  })
  const second = await openServerRepository(context, {
    limit: 1,
    workspaceKey: EXTENSION_WORKSPACE_KEY,
    learningDirectory: first.learningDirectory,
  })

  // Act
  const outcomes = await Promise.allSettled([
    first.repository.extensionHistories.start(
      extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
    ),
    second.repository.serverHistories.start(
      nodeServerHistoryHeader(EXTENSION_WORKSPACE_KEY),
    ),
  ])

  // Assert
  const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled')
  assert.equal(fulfilled.length, 1)
  const rejected = outcomes.find((outcome) => outcome.status === 'rejected')
  assert.equal(rejected?.reason instanceof SavedStudyStorageFullError, true)
  assert.equal(await first.repository.countHistories(10), 1)
  for (const outcome of fulfilled) outcome.value.abandon()
})
