import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import fsPromises, { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test } from 'node:test'

import {
  CHROME_EXTENSION_PROFILE,
  NODE_TEST_PROFILE,
  REPOSITORY_BROWSER_PROFILE as PROFILE_ID,
} from '../constants'
import type { NodeHistoryProfile } from '../nodeHistoryRepository'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { systemTrashName } from '../utils/systemTrashName'

import {
  readerSeams,
  recordedReaderHarness,
  saveOneStopNodeHistory,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { runScriptHistory } from './utils/nodeScriptHistoryFixture'
import { nodeServerHistoryHeader } from './utils/nodeServerHistoryFixture'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import { ROOT_MODE_EXECUTION_PLAN } from './utils/rootModeExecutionPlan'
import { writeServerHistory } from './utils/sealedServerHistory'
import {
  openServerReplay,
  repositoryOf,
  type ServerWorkspaceHarness as Harness,
} from './utils/serverWorkspaceHarness'
import { chromeExtensionConfigurationOf } from './utils/startFakeChromeExtensionRun'
import { startHistoryServerRun } from './utils/startHistoryServerRun'
import {
  HistoryFakeExtensionRuntime,
  recordTwoStops,
} from './utils/startRecordedExtensionRun'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

const TRASH = systemTrashName()

/** Saves one configured browser study into the harness's library with a given timestamp. */
async function saveBrowserStudy(harness: Harness, savedAt: string) {
  const library = await harness.reader.learningStorage()
  const study = createConfiguredStudy()
  const runId = randomUUID()
  for (const observation of study.observations)
    observation.snapshotUri = observation.snapshotUri.replace(
      study.runId,
      runId,
    )
  study.workspaceKey = library.workspaceKey
  study.runId = runId
  study.id = `${study.instanceId}_${runId}`
  study.savedAt = savedAt
  await library.saveStudy(study)
  await harness.reader.action('retry')
  return study
}

/** Sends a `delete-study` message from the Study pane for one entry. */
function requestRemoval(
  harness: Harness,
  studyId: string,
  profile?: NodeHistoryProfile,
  targetKind?: 'browser' | 'node',
): Promise<void> {
  return readerSeams(harness).receive(
    {
      type: 'delete-study',
      revision: harness.reader.inspect().view!.revision,
      studyId,
      ...(profile ? { profile } : {}),
      ...(targetKind ? { targetKind } : {}),
    },
    'context',
  )
}

/** Sends a `copy-study-files` message from the Study pane for one entry. */
function requestCopyFiles(
  harness: Harness,
  studyId: string,
  profile?: NodeHistoryProfile,
  targetKind?: 'browser' | 'node',
): Promise<void> {
  return readerSeams(harness).receive(
    {
      type: 'copy-study-files',
      revision: harness.reader.inspect().view!.revision,
      studyId,
      ...(profile ? { profile } : {}),
      ...(targetKind ? { targetKind } : {}),
    },
    'context',
  )
}

// protects=deleting the currently open non-browser replay in a multi-replay library retires it and shows the nearest readable neighbour (non-browser or browser) cleanly; fails_when=the deleted replay stays selected, the neighbour is not shown, or the removal status line disappears; no_claim=the editor's real Trash
test('deleting an open non-browser replay transitions cleanly to the nearest readable non-browser or browser neighbour', async () => {
  // Arrange: an older browser study, a middle server replay, and a newest test replay.
  const harness = await workspaceHarness()
  try {
    const browserStudy = await saveBrowserStudy(
      harness,
      '2026-10-01T00:00:01.000Z',
    )
    const serverReplay = await writeServerHistory(repositoryOf(harness), {
      workspaceKey: harness.service.nodeHistoryStore!.workspaceKey,
    })
    const testHeader = {
      ...nodeTestHistoryHeader(harness.service.nodeHistoryStore!.workspaceKey),
      createdAt: '2026-10-29T00:00:01.000Z',
    }
    const testWriter = await harness.service.nodeHistoryStore!.start(testHeader)
    await testWriter.appendOutput({
      sequence: 1,
      elapsedMs: 10,
      channel: 'stdout',
      text: 'ok\n',
    })
    await testWriter.finish('partial')
    await harness.reader.action('retry')
    await openServerReplay(harness, testHeader.studyId)
    harness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act 1: delete the open test replay -> transitions to the nearest older server replay
    await requestRemoval(harness, testHeader.studyId, 'node-test')
    const afterFirstDelete = harness.reader.inspect().view!
    const summaryActiveAfterFirst = harness.reader['summaryDocumentActive']
    const summaryHtmlAfterFirst =
      harness.reader['summaryView']?.webview.html ?? ''

    // Act 2: delete the now-open server replay -> transitions to the browser study
    await requestRemoval(harness, serverReplay.header.studyId, 'node-server')
    const afterSecondDelete = harness.reader.inspect().view!

    // Assert: non-browser -> non-browser transition keeps Learning summary live (never blank placeholder) and modal names ID tail
    const firstDialogOptions = harness.warningDialogs[0]?.options
    assert.equal(
      typeof firstDialogOptions === 'object' &&
        firstDialogOptions !== null &&
        'detail' in firstDialogOptions &&
        typeof firstDialogOptions.detail === 'string' &&
        firstDialogOptions.detail.includes(testHeader.studyId.slice(-8)),
      true,
    )
    assert.equal(
      afterFirstDelete.nodeHistory?.header.studyId,
      serverReplay.header.studyId,
    )
    assert.equal(afterFirstDelete.nodeReplayProfile, 'node-server')
    assert.equal(summaryActiveAfterFirst, true)
    assert.equal(summaryHtmlAfterFirst.includes('id="study-content"'), true)
    assert.equal(
      summaryHtmlAfterFirst.includes('Open a replay from the Learning Library'),
      false,
    )
    const serverCatalogSummary =
      afterFirstDelete.nodeServerHistoryCatalog?.find(
        (entry) => entry.studyId === serverReplay.header.studyId,
      )
    assert.equal(serverCatalogSummary?.question, serverReplay.header.question)
    assert.deepEqual(structuredClone(afterFirstDelete.studyRemoval), {
      status: 'moved',
      studyId: testHeader.studyId,
      profile: 'node-test',
      text: `Test replay moved to the ${TRASH}. The library now holds 2 of 64 saved studies.`,
    })
    assert.equal(afterSecondDelete.nodeHistory, undefined)
    assert.equal(afterSecondDelete.model.selection.studyId, browserStudy.id)
    assert.deepEqual(structuredClone(afterSecondDelete.studyRemoval), {
      status: 'moved',
      studyId: serverReplay.header.studyId,
      profile: 'node-server',
      text: `Server replay moved to the ${TRASH}. The library now holds 1 of 64 saved studies.`,
    })
    assert.equal(harness.trashMoves.length, 2)
  } finally {
    await harness.close()
  }
})

// protects=an unavailable (corrupt) non-browser replay stays deletable in Trash windows and listable/copyable in WSL without opening it; fails_when=the unavailable replay is refused or its folder path is missing; no_claim=the editor's real Trash
test('an unavailable non-browser replay can be deleted with Trash and listed and copied in WSL without opening it', async () => {
  // Arrange (Trash window): a sealed test replay with a corrupt events.jsonl
  const trashHarness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      trashHarness.service.nodeHistoryStore!,
    )
    await writeFile(
      join(
        trashHarness.service.nodeHistoryStore!.historyDirectory(
          history.studyId,
        ),
        'events.jsonl',
      ),
      '{corrupt\n',
    )
    await trashHarness.reader.action('retry')
    const listedBefore = trashHarness.reader
      .inspect()
      .view!.studies.find((entry) => entry.id === history.studyId)
    trashHarness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act
    await requestRemoval(trashHarness, history.studyId, 'node-test')
    const viewAfter = trashHarness.reader.inspect().view!

    // Assert
    assert.equal(listedBefore?.metadata, 'unavailable')
    assert.equal(listedBefore?.format, 'node-test-history')
    assert.deepEqual(structuredClone(viewAfter.studyRemoval), {
      status: 'moved',
      studyId: history.studyId,
      profile: 'node-test',
      text: `Test replay moved to the ${TRASH}. The library now holds 0 of 64 saved studies.`,
    })
    assert.equal(trashHarness.trashMoves.length, 1)
    assert.equal(
      viewAfter.studies.some((entry) => entry.id === history.studyId),
      false,
    )
  } finally {
    await trashHarness.close()
  }

  // Arrange (WSL window): an unavailable test replay whose folder path is listed and copied
  const wslHarness = await workspaceHarness(true, false, 'wsl')
  try {
    const history = await saveOneStopNodeHistory(
      wslHarness.service.nodeHistoryStore!,
    )
    const historyDirectory =
      wslHarness.service.nodeHistoryStore!.historyDirectory(history.studyId)
    await writeFile(join(historyDirectory, 'events.jsonl'), '{corrupt\n')
    await wslHarness.reader.action('retry')

    // Act
    await requestRemoval(wslHarness, history.studyId, 'node-test')
    await requestCopyFiles(wslHarness, history.studyId, 'node-test')
    const viewAfter = wslHarness.reader.inspect().view!

    // Assert
    assert.deepEqual(
      structuredClone(viewAfter.studyFiles?.[`node-test:${history.studyId}`]),
      [historyDirectory],
    )
    assert.deepEqual(wslHarness.clipboardTexts, [historyDirectory])
    assert.deepEqual(wslHarness.trashMoves, [])
  } finally {
    await wslHarness.close()
  }
})

// protects=duplicate studyIds across two non-browser stores refuse omitted-profile requests as ambiguous while explicit profile deletes or lists only that profile; fails_when=omitting profile silently deletes one store or explicit profile deletes the wrong store; no_claim=how duplicate ids occur in the field
test('duplicate studyIds across two profiles refuse omitted-profile requests and target only the chosen profile when profile is sent', async () => {
  // Arrange: node-test and node-server histories sharing the same studyId
  const harness = await workspaceHarness()
  try {
    const workspaceKey = harness.service.nodeHistoryStore!.workspaceKey
    const testHeader = nodeTestHistoryHeader(workspaceKey)
    const serverHeader = {
      ...nodeServerHistoryHeader(workspaceKey),
      studyId: testHeader.studyId,
      instanceId: testHeader.instanceId,
      runId: testHeader.runId,
    }
    const testWriter =
      await repositoryOf(harness).testHistories.start(testHeader)
    await testWriter.appendOutput({
      sequence: 1,
      elapsedMs: 10,
      channel: 'stdout',
      text: 'ok\n',
    })
    await testWriter.finish('partial')
    const serverWriter =
      await repositoryOf(harness).serverHistories.start(serverHeader)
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
    await harness.reader.action('retry')
    harness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act 1: omitted profile -> refused as ambiguous, nothing moves
    await requestRemoval(harness, testHeader.studyId)
    const ambiguous = structuredClone(
      harness.reader.inspect().view!.studyRemoval,
    )
    const dialogsAfterAmbiguous = harness.warningDialogs.length

    // Act 2: explicit profile 'node-test' -> deletes only node-test, leaves node-server intact
    await requestRemoval(harness, testHeader.studyId, 'node-test')
    const afterExplicit = harness.reader.inspect().view!

    // Assert
    assert.deepEqual(ambiguous, {
      status: 'refused',
      studyId: testHeader.studyId,
      text: 'More than one saved study shares this id; choose the exact entry to delete.',
    })
    assert.equal(dialogsAfterAmbiguous, 0)
    assert.deepEqual(structuredClone(afterExplicit.studyRemoval), {
      status: 'moved',
      studyId: testHeader.studyId,
      profile: 'node-test',
      text: `Test replay moved to the ${TRASH}. The library now holds 1 of 64 saved studies.`,
    })
    assert.equal(
      repositoryOf(harness).testHistories.holdsHistoryFolder(
        testHeader.studyId,
      ),
      false,
    )
    assert.equal(
      repositoryOf(harness).serverHistories.holdsHistoryFolder(
        testHeader.studyId,
      ),
      true,
    )
  } finally {
    await harness.close()
  }

  // Arrange (WSL): same duplicate studyId across two profiles
  const wslHarness = await workspaceHarness(true, false, 'wsl')
  try {
    const workspaceKey = wslHarness.service.nodeHistoryStore!.workspaceKey
    const testHeader = nodeTestHistoryHeader(workspaceKey)
    const serverHeader = {
      ...nodeServerHistoryHeader(workspaceKey),
      studyId: testHeader.studyId,
      instanceId: testHeader.instanceId,
      runId: testHeader.runId,
    }
    const testWriter =
      await repositoryOf(wslHarness).testHistories.start(testHeader)
    await testWriter.appendOutput({
      sequence: 1,
      elapsedMs: 10,
      channel: 'stdout',
      text: 'ok\n',
    })
    await testWriter.finish('partial')
    const serverWriter =
      await repositoryOf(wslHarness).serverHistories.start(serverHeader)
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
    await wslHarness.reader.action('retry')

    // Act
    await requestRemoval(wslHarness, testHeader.studyId)
    const wslAmbiguous = structuredClone(
      wslHarness.reader.inspect().view!.studyRemoval,
    )
    await requestRemoval(wslHarness, testHeader.studyId, 'node-server')
    await requestCopyFiles(wslHarness, testHeader.studyId, 'node-server')
    const serverDir = repositoryOf(wslHarness).serverHistories.historyDirectory(
      testHeader.studyId,
    )

    // Assert
    assert.deepEqual(wslAmbiguous, {
      status: 'refused',
      studyId: testHeader.studyId,
      text: 'More than one saved study shares this id; choose the exact entry to list its files.',
    })
    assert.deepEqual(
      structuredClone(
        wslHarness.reader.inspect().view!.studyFiles?.[
          `node-server:${testHeader.studyId}`
        ],
      ),
      [serverDir],
    )
    assert.deepEqual(wslHarness.clipboardTexts, [serverDir])
  } finally {
    await wslHarness.close()
  }
})

// protects=deleting a saved non-browser replay immediately invalidates its Save/Open-replay status-bar receipt (including when Trash refuses the staged folder) and Retry storage/refresh invalidates hand-removed replays in WSL; fails_when=a stale "Open replay" status-bar item stays visible after deletion; no_claim=the real VS Code status bar UI
test('deleting a saved non-browser replay immediately clears its Open replay status receipt even if Trash refuses, and Retry clears hand-removed receipts', async (context) => {
  // Arrange (Trash refusal after rename): start a real server run, stop & save its learning replay through saveLearningReplay(), verify Open replay status item appears.
  const harness = await workspaceHarness()
  try {
    const { record, run } = await startHistoryServerRun(harness, context, {
      repository: repositoryOf(harness),
    })
    await run.sendRequest('req-trash')
    run.pauseAt(0, { id: '1' })
    run.respond({ status: 201, body: '{}' })
    await harness.service.stop({
      instanceId: harness.service.instanceId,
      runId: record.id,
    })
    const studyId = `${harness.service.instanceId}_${record.id}`
    await harness.reader.saveLearningReplay(studyId)
    await harness.reader.action('retry')
    const itemBefore = harness.saveStatus.command
    const itemBeforeCommand =
      typeof itemBefore === 'string'
        ? itemBefore
        : itemBefore &&
            typeof itemBefore === 'object' &&
            'command' in itemBefore
          ? itemBefore.command
          : undefined
    harness.answerWarningDialogs(async ([confirm]) => confirm)
    harness.rejectTrashMoves(() => true)

    // Act: remove the replay even though Trash refuses the staged folder
    await requestRemoval(harness, studyId, 'node-server')
    const itemAfter = harness.reader['nodeServerLearningSave'].item(record)

    // Assert
    assert.equal(itemBeforeCommand, 'codebook.openLearningReplay')
    assert.equal(itemAfter, undefined)
    assert.equal(harness.saveStatus.visible, false)
    assert.equal(harness.reader.inspect().view?.studyRemoval?.status, 'failed')
  } finally {
    await harness.close()
  }

  // Arrange (WSL hand-removal): a saved server replay whose folder is removed on disk before Retry storage / refresh
  const wslHarness = await workspaceHarness(true, false, 'wsl')
  try {
    const { record, run } = await startHistoryServerRun(wslHarness, context, {
      repository: repositoryOf(wslHarness),
    })
    await run.sendRequest('req-wsl')
    run.pauseAt(0, { id: '2' })
    run.respond({ status: 201, body: '{}' })
    await wslHarness.service.stop({
      instanceId: wslHarness.service.instanceId,
      runId: record.id,
    })
    const studyId = `${wslHarness.service.instanceId}_${record.id}`
    await wslHarness.reader.saveLearningReplay(studyId)
    await wslHarness.reader.action('retry')
    const beforeHandRemove = wslHarness.saveStatus.command
    const beforeHandRemoveCommand =
      typeof beforeHandRemove === 'string'
        ? beforeHandRemove
        : beforeHandRemove &&
            typeof beforeHandRemove === 'object' &&
            'command' in beforeHandRemove
          ? beforeHandRemove.command
          : undefined
    const serverDir =
      repositoryOf(wslHarness).serverHistories.historyDirectory(studyId)

    // not cleanup: simulate learner removing the history folder by hand in WSL before pressing Retry storage / refresh
    await rm(serverDir, { recursive: true, force: true })
    await wslHarness.reader.action('retry')
    const afterRetry = wslHarness.reader['nodeServerLearningSave'].item(record)

    // Assert
    assert.equal(beforeHandRemoveCommand, 'codebook.openLearningReplay')
    assert.equal(afterRetry, undefined)
    assert.equal(wslHarness.saveStatus.visible, false)
  } finally {
    await wslHarness.close()
  }
})

// protects=deleting a non-browser replay recovers combined capacity for both browser and non-browser capacity refusals, reports still-full counts accurately when still over limit, and never dismisses unrelated PRESENTATION_UNAVAILABLE refusals; fails_when=non-browser deletions do not count toward library room, do not retire a capacity refusal, or wrongly clear a non-capacity refusal; no_claim=the editor's Settings UI
test('non-browser deletion recovers unified combined capacity for capacity refusals and never dismisses non-capacity refusals', async (context) => {
  // 1. Browser run refused at combined capacity (1 browser + 1 node-test at limit 2) -> deleting node-test clears runRefusal
  const browserRefusalHarness = await workspaceHarness()
  try {
    browserRefusalHarness.setSavedStudyCapacity(2)
    await saveBrowserStudy(browserRefusalHarness, '2026-10-01T00:00:01.000Z')
    const nodeHistory = await saveOneStopNodeHistory(
      browserRefusalHarness.service.nodeHistoryStore!,
    )
    await browserRefusalHarness.reader.action('retry')
    const receipt = browserRefusalHarness.service.start({
      instanceId: browserRefusalHarness.service.instanceId,
      profile: PROFILE_ID,
      configuration: browserRefusalHarness.configuration,
      key: randomUUID(),
    })
    const refusedRecord = browserRefusalHarness.service.record(receipt)
    await refusedRecord.preparation
    await readerSeams(browserRefusalHarness).refresh()
    const refusalBefore =
      browserRefusalHarness.reader.inspect().view?.runRefusal
    browserRefusalHarness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act
    await requestRemoval(
      browserRefusalHarness,
      nodeHistory.studyId,
      'node-test',
    )
    const viewAfter = browserRefusalHarness.reader.inspect().view!

    // Assert
    assert.equal(refusedRecord.refusedForCapacity, true)
    assert.ok(refusalBefore?.includes('Study library is full.'))
    assert.equal(viewAfter.runRefusal, undefined)
    assert.equal(
      viewAfter.studyRemoval?.text,
      `Test replay moved to the ${TRASH}. The library now holds 1 of 2 saved studies. Ask your editor agent to start the run again.`,
    )
  } finally {
    await browserRefusalHarness.close()
  }

  // 1b. node-test run refused at combined capacity (1 browser + 1 node-script at limit 2) -> deleting node-script clears runRefusal
  const nodeTestRefusalHarness = await workspaceHarness()
  try {
    nodeTestRefusalHarness.setSavedStudyCapacity(2)
    await saveBrowserStudy(nodeTestRefusalHarness, '2026-10-01T00:00:01.000Z')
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
      repositoryOf(nodeTestRefusalHarness),
    )
    const testFile = 'test("ok", () => {})\n'
    await mkdir(join(nodeTestRefusalHarness.directory, 'src'), {
      recursive: true,
    })
    await writeFile(
      join(nodeTestRefusalHarness.directory, 'src/item.test.ts'),
      testFile,
    )
    nodeTestRefusalHarness.service.environment.build.sourceHash = 'f'.repeat(64)
    nodeTestRefusalHarness.service.environment.checkNodeTestFiles = async () =>
      ROOT_MODE_EXECUTION_PLAN
    nodeTestRefusalHarness.service.environment.createNodeTestRun = async () => {
      throw new Error('must not launch when capacity is full')
    }
    await nodeTestRefusalHarness.reader.action('retry')
    const receipt = nodeTestRefusalHarness.service.start({
      instanceId: nodeTestRefusalHarness.service.instanceId,
      profile: NODE_TEST_PROFILE,
      key: randomUUID(),
      configuration: {
        version: 1,
        adapter: 'vitest-node',
        book: nodeTestRefusalHarness.configuration.book,
        testFile: 'src/item.test.ts',
        testTitles: ['ok'],
        testHash: sha256(testFile),
        source: nodeTestRefusalHarness.configuration.source,
        inspections: [{ path: 'value', mode: 'value', required: true }],
      },
    })
    const refusedRecord = nodeTestRefusalHarness.service.record(receipt)
    await refusedRecord.preparation
    await waitUntil(
      () => refusedRecord.stopped,
      'the capacity-refused node-test run settles',
      READER_RESULT_BOUND_MS,
    )
    await readerSeams(nodeTestRefusalHarness).refresh()
    const refusalBefore =
      nodeTestRefusalHarness.reader.inspect().view?.runRefusal
    nodeTestRefusalHarness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act
    await requestRemoval(
      nodeTestRefusalHarness,
      scriptRun.studyId,
      'node-script',
    )
    const viewAfter = nodeTestRefusalHarness.reader.inspect().view!

    // Assert
    assert.equal(refusedRecord.historyExcluded, 'refused-at-preparation')
    assert.equal(refusedRecord.refusedForCapacity, true)
    assert.ok(refusalBefore?.includes('Study library is full.'))
    assert.equal(viewAfter.runRefusal, undefined)
    assert.equal(
      viewAfter.studyRemoval?.text,
      `Script replay moved to the ${TRASH}. The library now holds 1 of 2 saved studies. Ask your editor agent to start the run again.`,
    )
  } finally {
    await nodeTestRefusalHarness.close()
  }

  // 2. Over-limit combined usage (2 browser + 1 node-script at limit 1) -> deleting node-script keeps runRefusal and reports exact remaining deletions
  const overLimitHarness = await workspaceHarness()
  try {
    await saveBrowserStudy(overLimitHarness, '2026-10-01T00:00:01.000Z')
    await saveBrowserStudy(overLimitHarness, '2026-10-01T00:00:02.000Z')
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
      repositoryOf(overLimitHarness),
    )
    overLimitHarness.setSavedStudyCapacity(1)
    await overLimitHarness.reader.action('retry')
    const receipt = overLimitHarness.service.start({
      instanceId: overLimitHarness.service.instanceId,
      profile: PROFILE_ID,
      configuration: overLimitHarness.configuration,
      key: randomUUID(),
    })
    await overLimitHarness.service.record(receipt).preparation
    await readerSeams(overLimitHarness).refresh()
    overLimitHarness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act
    await requestRemoval(overLimitHarness, scriptRun.studyId, 'node-script')
    const viewAfter = overLimitHarness.reader.inspect().view!

    // Assert
    assert.ok(viewAfter.runRefusal?.includes('Study library is full.'))
    assert.equal(
      viewAfter.studyRemoval?.text,
      `Script replay moved to the ${TRASH}. The library now holds 2 of 1 saved studies and is still full; delete 2 more before another study can be saved.`,
    )
  } finally {
    await overLimitHarness.close()
  }

  // 3. Non-capacity refusal (PRESENTATION_UNAVAILABLE while viewing recording) -> deleting a replay NEVER dismisses runRefusal or appends "Ask your editor agent to start the run again."
  const nonCapacityHarness = await recordedReaderHarness()
  try {
    const nodeHistory = await saveOneStopNodeHistory(
      nonCapacityHarness.service.nodeHistoryStore!,
    )
    await nonCapacityHarness.reader.action('retry')
    await nonCapacityHarness.reader.openRecording(nonCapacityHarness.studyId)
    await nonCapacityHarness.controller.settle()
    // The reader cannot leave the replay for the run, so the run is refused.
    nonCapacityHarness.reader.makeWayForRun = async (): Promise<void> => {}
    const receipt = nonCapacityHarness.service.start({
      instanceId: nonCapacityHarness.service.instanceId,
      profile: PROFILE_ID,
      configuration: nonCapacityHarness.configuration,
      key: randomUUID(),
    })
    const refusedRecord = nonCapacityHarness.service.record(receipt)
    await refusedRecord.preparation
    await waitUntil(
      () => refusedRecord.stopped,
      'the presentation-refused run settles',
      READER_RESULT_BOUND_MS,
    )
    await readerSeams(nonCapacityHarness).receive(
      {
        type: 'tab',
        revision: nonCapacityHarness.reader.inspect().view!.revision,
        tab: 'overview',
      },
      'context',
    )
    const refusalBefore = nonCapacityHarness.reader.inspect().view?.runRefusal
    nonCapacityHarness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act: deleting a replay, raising savedStudyLimit, and Retry storage never dismiss PRESENTATION_UNAVAILABLE
    await requestRemoval(nonCapacityHarness, nodeHistory.studyId, 'node-test')
    const viewAfterDelete = nonCapacityHarness.reader.inspect().view!
    nonCapacityHarness.setSavedStudyCapacity(128)
    await nonCapacityHarness.reader['answerRefusedRunAfterLimitChange']()
    const viewAfterLimitRaise = nonCapacityHarness.reader.inspect().view!
    await nonCapacityHarness.reader.action('retry')
    const viewAfterLimitAndRetry = nonCapacityHarness.reader.inspect().view!

    // Assert
    assert.equal(refusedRecord.error?.code, 'PRESENTATION_UNAVAILABLE')
    assert.equal(refusedRecord.refusedForCapacity, undefined)
    assert.ok(refusalBefore?.includes('followingCurrentRun is false'))
    assert.equal(viewAfterDelete.runRefusal, refusalBefore)
    assert.equal(viewAfterLimitRaise.runRefusal, refusalBefore)
    assert.equal(
      viewAfterDelete.studyRemoval?.text,
      `Test replay moved to the ${TRASH}. The library now holds 1 of 64 saved studies.`,
    )
    assert.equal(viewAfterLimitAndRetry.runRefusal, refusalBefore)
  } finally {
    await nonCapacityHarness.close()
  }

  // 4. Raising savedStudyLimit via setSavedStudyCapacity clears a capacity-refused node-test run
  const limitRaiseHarness = await workspaceHarness()
  try {
    limitRaiseHarness.setSavedStudyCapacity(1)
    await saveBrowserStudy(limitRaiseHarness, '2026-10-01T00:00:01.000Z')
    const testFile = 'test("ok", () => {})\n'
    await mkdir(join(limitRaiseHarness.directory, 'src'), { recursive: true })
    await writeFile(
      join(limitRaiseHarness.directory, 'src/item.test.ts'),
      testFile,
    )
    limitRaiseHarness.service.environment.build.sourceHash = 'f'.repeat(64)
    limitRaiseHarness.service.environment.checkNodeTestFiles = async () =>
      ROOT_MODE_EXECUTION_PLAN
    limitRaiseHarness.service.environment.createNodeTestRun = async () => {
      throw new Error('must not launch when capacity is full')
    }
    await limitRaiseHarness.reader.action('retry')
    const receipt = limitRaiseHarness.service.start({
      instanceId: limitRaiseHarness.service.instanceId,
      profile: NODE_TEST_PROFILE,
      key: randomUUID(),
      configuration: {
        version: 1,
        adapter: 'vitest-node',
        book: limitRaiseHarness.configuration.book,
        testFile: 'src/item.test.ts',
        testTitles: ['ok'],
        testHash: sha256(testFile),
        source: limitRaiseHarness.configuration.source,
        inspections: [{ path: 'value', mode: 'value', required: true }],
      },
    })
    const refusedRecord = limitRaiseHarness.service.record(receipt)
    await refusedRecord.preparation
    await waitUntil(
      () => refusedRecord.stopped,
      'the capacity-refused node-test run settles for limit raise',
      READER_RESULT_BOUND_MS,
    )
    await readerSeams(limitRaiseHarness).refresh()
    const refusalBeforeRaise =
      limitRaiseHarness.reader.inspect().view?.runRefusal

    // Act: raise savedStudyLimit above combined count
    limitRaiseHarness.setSavedStudyCapacity(3)
    await waitUntil(
      () => limitRaiseHarness.reader.inspect().view?.runRefusal === undefined,
      'raising savedStudyLimit clears the node-test capacity refusal',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.ok(refusalBeforeRaise?.includes('Study library is full.'))
    assert.equal(limitRaiseHarness.reader.inspect().view?.runRefusal, undefined)
  } finally {
    await limitRaiseHarness.close()
  }
})

// protects=deleting a non-browser replay persists across reader reload and leaves unrelated saved studies and LLM Wiki files untouched; fails_when=the deleted replay reappears after reload or sibling studies/Wiki change; no_claim=real OS file permissions
test('deleting a non-browser replay persists across reload and preserves unrelated saved studies and LLM Wiki files', async () => {
  // Arrange: browser study, node-test replay, node-server replay, and published LLM Wiki files
  const harness = await workspaceHarness()
  try {
    const browserStudy = await saveBrowserStudy(
      harness,
      '2026-10-01T00:00:01.000Z',
    )
    const testHistory = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    const serverReplay = await writeServerHistory(repositoryOf(harness), {
      workspaceKey: harness.service.nodeHistoryStore!.workspaceKey,
    })
    const wikiDirectory = join(harness.directory, 'codebook-wiki')
    await mkdir(wikiDirectory, { recursive: true })
    const wikiIndexPath = join(wikiDirectory, 'index.html')
    const wikiOriginal = '<!doctype html><title>Intact Wiki</title>'
    await writeFile(wikiIndexPath, wikiOriginal)
    await harness.reader.action('retry')
    harness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act: delete only the node-test replay, then reload the reader
    await requestRemoval(harness, testHistory.studyId, 'node-test')
    await harness.reader.close()
    const reloaded = harness.createReader()
    try {
      await reloaded.attach(harness.service)
      await reloaded.action('retry')
      const reloadedView = reloaded.inspect().view!

      // Assert
      assert.equal(
        reloadedView.studies.some((entry) => entry.id === testHistory.studyId),
        false,
      )
      assert.equal(
        reloadedView.studies.some((entry) => entry.id === browserStudy.id),
        true,
      )
      assert.equal(
        reloadedView.studies.some(
          (entry) => entry.id === serverReplay.header.studyId,
        ),
        true,
      )
      assert.equal(existsSync(wikiIndexPath), true)
      assert.equal(await readFile(wikiIndexPath, 'utf8'), wikiOriginal)
    } finally {
      await reloaded.retire(harness.service)
      await reloaded.dispose()
    }
  } finally {
    await harness.close()
  }
})

// protects=when store.removeHistory refuses after an open non-browser replay was retired, the refusal status is preserved, nothing reaches Trash, the replay stays listed on disk, and the retired replay leaves cleanly; fails_when=retiring clears studyRemoval, unlists the replay, or leaves stale summary state; no_claim=the real OS Trash
test('when store.removeHistory refuses after retiring an open non-browser replay, the refusal stays visible and the replay remains listed on disk', async () => {
  // Arrange: open a sealed node-test replay, then place a regular file at removed-histories.v1 so rename fails
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await openServerReplay(harness, history.studyId)
    const stagingPath = join(
      harness.reader.inspect().libraryDirectory!,
      'removed-histories.v1',
    )
    await writeFile(stagingPath, 'blocks-staging-dir')
    harness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act
    await requestRemoval(harness, history.studyId, 'node-test')
    const viewAfter = harness.reader.inspect().view!

    // Assert
    assert.deepEqual(structuredClone(viewAfter.studyRemoval), {
      status: 'refused',
      studyId: history.studyId,
      profile: 'node-test',
      text: 'The test replay could not be moved out of Saved studies. Nothing was deleted.',
    })
    assert.equal(viewAfter.nodeHistory, undefined)
    assert.deepEqual(harness.trashMoves, [])
    assert.equal(
      viewAfter.studies.some((entry) => entry.id === history.studyId),
      true,
    )
    assert.equal(
      existsSync(
        harness.service.nodeHistoryStore!.historyDirectory(history.studyId),
      ),
      true,
    )
  } finally {
    await harness.close()
  }
})

// protects=browser studies sharing a studyId with a non-browser replay stay unambiguous when targetKind is browser, refuse ambiguous when both profile and targetKind are omitted, and never redirect to the non-browser replay if the browser study vanished; fails_when=deleting a browser study hits ambiguousStudyId or deletes the sibling non-browser replay; no_claim=how duplicate ids occur
test('a browser study sharing a studyId with a non-browser replay respects targetKind browser and never redirects to the non-browser replay', async () => {
  // Arrange: one browser study and one node-test replay sharing the exact same studyId
  const harness = await workspaceHarness()
  try {
    const browserStudy = await saveBrowserStudy(
      harness,
      '2026-10-01T00:00:01.000Z',
    )
    const [instanceId, runId] = browserStudy.id.split('_')
    const testHeader = {
      ...nodeTestHistoryHeader(harness.service.nodeHistoryStore!.workspaceKey),
      studyId: browserStudy.id,
      instanceId: instanceId!,
      runId: runId!,
    }
    const testWriter =
      await repositoryOf(harness).testHistories.start(testHeader)
    await testWriter.appendOutput({
      sequence: 1,
      elapsedMs: 10,
      channel: 'stdout',
      text: 'ok\n',
    })
    await testWriter.finish('partial')
    await harness.reader.action('retry')
    harness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act 1: omitted profile & targetKind -> refused ambiguous, nothing moves
    await requestRemoval(harness, browserStudy.id)
    const ambiguous = structuredClone(
      harness.reader.inspect().view!.studyRemoval,
    )

    // Act 2: targetKind: 'browser' -> deletes ONLY the browser study
    await requestRemoval(harness, browserStudy.id, undefined, 'browser')
    const afterBrowserDelete = harness.reader.inspect().view!

    // Act 3: targetKind: 'browser' again after browser study vanished -> refuses unavailable without touching node-test replay
    await requestRemoval(harness, browserStudy.id, undefined, 'browser')
    const afterVanishedBrowser = structuredClone(
      harness.reader.inspect().view!.studyRemoval,
    )

    // Assert
    assert.deepEqual(ambiguous, {
      status: 'refused',
      studyId: browserStudy.id,
      text: 'More than one saved study shares this id; choose the exact entry to delete.',
    })
    assert.equal(afterBrowserDelete.studyRemoval?.status, 'moved')
    assert.equal(
      repositoryOf(harness).testHistories.holdsHistoryFolder(browserStudy.id),
      true,
    )
    assert.deepEqual(afterVanishedBrowser, {
      status: 'refused',
      studyId: browserStudy.id,
      text: 'Study archive is unavailable.',
    })
    assert.equal(
      repositoryOf(harness).testHistories.holdsHistoryFolder(browserStudy.id),
      true,
    )
  } finally {
    await harness.close()
  }
})

// protects=if a non-browser replay disappears while its confirmation dialog is open, recheckConfirmedRemoval settles cleanly to refused instead of leaving studyRemoval stuck in confirming; fails_when=studyRemoval stays confirming after a kind mismatch; no_claim=another window's UI
test('a non-browser replay removed while confirmation is waiting settles to refused rather than deadlocking in confirming', async () => {
  // Arrange: a sealed node-test replay whose folder is removed on disk while the warning dialog is open
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    const historyDirectory = harness.service.nodeHistoryStore!.historyDirectory(
      history.studyId,
    )
    await harness.reader.action('retry')
    harness.answerWarningDialogs(async ([confirm]) => {
      // not cleanup: simulate another window removing the history folder while the confirmation modal is open
      await rm(historyDirectory, { recursive: true, force: true })
      await harness.reader.action('retry')
      return confirm
    })

    // Act
    await requestRemoval(harness, history.studyId, 'node-test')
    const afterConfirm = structuredClone(
      harness.reader.inspect().view!.studyRemoval,
    )

    // Assert
    assert.deepEqual(afterConfirm, {
      status: 'refused',
      studyId: history.studyId,
      profile: 'node-test',
      text: 'Study archive is unavailable.',
    })
    assert.deepEqual(harness.trashMoves, [])
  } finally {
    await harness.close()
  }
})

// protects=deleting a ChromeExtensionLearningSave-backed replay invalidates its Open replay status item, and Retry storage never marks an unstarted or failed non-browser run as archive-removed; fails_when=a deleted Extension replay keeps Open replay or a failed run without a listed history is overwritten with archive-removed; no_claim=the real VS Code status bar
test('deleting an Extension replay invalidates its ChromeExtensionLearningSave receipt and Retry never marks an unstarted non-browser run as archive-removed', async (context) => {
  // Arrange (1): save a ChromeExtensionLearningSave replay in the workspace, then delete it
  const extensionHarness = await workspaceHarness()
  try {
    const run = new HistoryFakeExtensionRuntime()
    extensionHarness.service.environment.createChromeExtensionRun = async (
      input,
    ) => {
      run.beginHistory = input.beginHistory
      return run
    }
    const receipt = extensionHarness.service.start({
      instanceId: extensionHarness.service.instanceId,
      profile: CHROME_EXTENSION_PROFILE,
      key: randomUUID(),
      configuration: chromeExtensionConfigurationOf(extensionHarness),
    })
    const record = extensionHarness.service.record(receipt)
    await record.preparation
    recordTwoStops(run, record)
    await extensionHarness.service.stop({
      instanceId: extensionHarness.service.instanceId,
      runId: record.id,
    })
    const studyId = `${extensionHarness.service.instanceId}_${record.id}`
    await extensionHarness.reader.saveLearningReplay(studyId)
    await extensionHarness.reader.action('retry')
    const itemBefore = extensionHarness.reader[
      'chromeExtensionLearningSave'
    ].item(record, 'Run finished')
    extensionHarness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act 1
    await requestRemoval(extensionHarness, studyId, 'chrome-extension')
    const itemAfter = extensionHarness.reader[
      'chromeExtensionLearningSave'
    ].item(record, 'Run finished')

    // Assert 1
    assert.equal(itemBefore?.command?.command, 'codebook.openLearningReplay')
    assert.equal(itemAfter, undefined)
    assert.equal(extensionHarness.saveStatus.visible, false)
  } finally {
    await extensionHarness.close()
  }

  // Arrange (2): a stopped node-server run that never had a listed history or Open replay receipt (0-entry seal deletes empty folder)
  const emptyRunHarness = await workspaceHarness()
  try {
    const { record } = await startHistoryServerRun(emptyRunHarness, context, {
      repository: repositoryOf(emptyRunHarness),
    })
    await emptyRunHarness.service.stop({
      instanceId: emptyRunHarness.service.instanceId,
      runId: record.id,
    })
    const excludedBefore = record.historyExcluded

    // Act 2: Retry storage / refresh must NOT mark this never-listed run as archive-removed
    await emptyRunHarness.reader.action('retry')

    // Assert 2
    assert.equal(excludedBefore, undefined)
    assert.equal(record.historyExcluded, undefined)
  } finally {
    await emptyRunHarness.close()
  }
})

// protects=when another writer holds writer.lock while deleting an open non-browser replay, moveNonBrowserReplay catches the StorageLockHeldError, settles studyRemoval as failed with Nothing was deleted, retires the historical debugger, and exits summary composition cleanly; fails_when=the throw escapes leaving studyRemoval cleared, summaryComposition stranded, or replayDebuggers active; no_claim=real multi-process locking
test('a held storage lock while deleting an open non-browser replay settles studyRemoval as failed and cleans up summary composition and debugger', async () => {
  // Arrange: open a sealed node-test replay, then hold writer.lock via another window's lock file
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openServerReplay(harness, history.studyId)
    const libraryDirectory = harness.reader.inspect().libraryDirectory!
    // Write a foreign-host lock file so withStorageLock rejects immediately with StorageLockHeldError.
    await writeFile(
      join(libraryDirectory, 'writer.lock'),
      JSON.stringify({
        version: 1,
        pid: process.pid,
        hostname: 'another-machine.example',
        startedAt: '2026-10-29T00:00:00.000Z',
        machineId: 'f'.repeat(64),
        bootId: 'e'.repeat(64),
        processStart: '1',
      }),
    )
    harness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act
    await requestRemoval(harness, history.studyId, 'node-test')
    const viewAfter = harness.reader.inspect().view!

    // Assert
    assert.equal(viewAfter.studyRemoval?.status, 'failed')
    assert.equal(viewAfter.studyRemoval?.studyId, history.studyId)
    assert.equal(viewAfter.studyRemoval?.profile, 'node-test')
    assert.equal(
      viewAfter.studyRemoval?.text?.includes('Nothing was deleted.'),
      true,
    )
    assert.equal(harness.reader['summaryComposition'], false)
    assert.equal(harness.reader['replayDebuggers'].current, undefined)
    assert.equal(
      existsSync(
        harness.service.nodeHistoryStore!.historyDirectory(history.studyId),
      ),
      true,
    )
  } finally {
    await harness.close()
  }
})

// protects=deleting a previously-opened non-browser replay while the Study workspace is closed or when the learner returns to Live during Trash never opens a neighbour replay or spawns an orphan debugger; fails_when=a closed workspace opens a neighbour or Return to Live is overtaken by a neighbour; no_claim=the editor's real Trash
test('closing the workspace or returning to Live cancels automatic neighbour selection after deleting an open non-browser replay', async () => {
  // Arrange (1): open newest replay beside a neighbour, then close the Study workspace before deleting it
  const closedHarness = await workspaceHarness()
  try {
    const serverReplay = await writeServerHistory(repositoryOf(closedHarness), {
      workspaceKey: closedHarness.service.nodeHistoryStore!.workspaceKey,
    })
    const testHeader = {
      ...nodeTestHistoryHeader(
        closedHarness.service.nodeHistoryStore!.workspaceKey,
      ),
      createdAt: '2026-10-29T00:00:01.000Z',
    }
    const testWriter =
      await closedHarness.service.nodeHistoryStore!.start(testHeader)
    await testWriter.appendOutput({
      sequence: 1,
      elapsedMs: 10,
      channel: 'stdout',
      text: 'ok\n',
    })
    await testWriter.finish('partial')
    await openServerReplay(closedHarness, testHeader.studyId)
    await closedHarness.reader.close()
    const presentationsBefore =
      closedHarness.historicalDebugPresentations.length
    closedHarness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act 1: delete the previously-opened replay while closed
    await requestRemoval(closedHarness, testHeader.studyId, 'node-test')

    // Assert 1: deleted cleanly, neighbour NOT opened, no orphan historical debugger launched
    assert.equal(
      closedHarness.reader.inspect().view?.studyRemoval?.status,
      'moved',
    )
    assert.equal(closedHarness.reader.inspect().view?.nodeHistory, undefined)
    assert.equal(
      closedHarness.historicalDebugPresentations.length,
      presentationsBefore,
    )
    assert.equal(
      repositoryOf(closedHarness).serverHistories.holdsHistoryFolder(
        serverReplay.header.studyId,
      ),
      true,
    )
  } finally {
    await closedHarness.close()
  }

  // Arrange (2): learner clicks Return to Live while Trash move is still pending
  const liveHarness = await workspaceHarness()
  try {
    await writeServerHistory(repositoryOf(liveHarness), {
      workspaceKey: liveHarness.service.nodeHistoryStore!.workspaceKey,
    })
    const testHeader = {
      ...nodeTestHistoryHeader(
        liveHarness.service.nodeHistoryStore!.workspaceKey,
      ),
      createdAt: '2026-10-29T00:00:01.000Z',
    }
    const testWriter =
      await liveHarness.service.nodeHistoryStore!.start(testHeader)
    await testWriter.appendOutput({
      sequence: 1,
      elapsedMs: 10,
      channel: 'stdout',
      text: 'ok\n',
    })
    await testWriter.finish('partial')
    await openServerReplay(liveHarness, testHeader.studyId)
    liveHarness.answerWarningDialogs(async ([confirm]) => confirm)
    const originalTrash = liveHarness.reader['trashStagedHistory'].bind(
      liveHarness.reader,
    )
    liveHarness.reader['trashStagedHistory'] = async (staged: string) => {
      await liveHarness.reader.action('return-current')
      return originalTrash(staged)
    }

    // Act 2
    await requestRemoval(liveHarness, testHeader.studyId, 'node-test')
    const viewAfter = liveHarness.reader.inspect().view!

    // Assert 2: Live selection stays intact and server neighbour did NOT hijack it
    assert.equal(viewAfter.nodeHistory, undefined)
    assert.equal(viewAfter.model.selection.follow, true)
  } finally {
    await liveHarness.close()
  }
})

// protects=choosing a colliding-id node-server replay in Saved studies sends profile through node-history, opens node-server instead of node-test, and writes reader-position and learning-decision into node-server's folder only; fails_when=node-history falls back to node-test or writes progress into the wrong profile's folder; no_claim=how duplicate ids arise
test('opening a colliding-id non-browser replay with profile opens and persists progress strictly in that profile store', async () => {
  // Arrange: node-test and node-server histories sharing the exact same studyId
  const harness = await workspaceHarness()
  try {
    const workspaceKey = harness.service.nodeHistoryStore!.workspaceKey
    const testHeader = nodeTestHistoryHeader(workspaceKey)
    const serverHeader = {
      ...nodeServerHistoryHeader(workspaceKey),
      studyId: testHeader.studyId,
      instanceId: testHeader.instanceId,
      runId: testHeader.runId,
    }
    const testWriter =
      await repositoryOf(harness).testHistories.start(testHeader)
    await testWriter.appendOutput({
      sequence: 1,
      elapsedMs: 10,
      channel: 'stdout',
      text: 'ok\n',
    })
    await testWriter.finish('partial')
    const serverWriter =
      await repositoryOf(harness).serverHistories.start(serverHeader)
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
    await harness.reader.action('retry')

    // Act: open node-server via webview node-history message with profile, mark understood, and move to sequence 2
    await readerSeams(harness).receive(
      {
        type: 'node-history',
        revision: harness.reader.inspect().view!.revision,
        studyId: testHeader.studyId,
        profile: 'node-server',
        openRequest: 1,
      },
      'context',
    )
    await waitUntil(
      () =>
        harness.reader.inspect().view?.nodeReplayProfile === 'node-server' &&
        !harness.reader.inspect().view?.loading,
      'the colliding node-server replay opens',
      READER_RESULT_BOUND_MS,
    )
    await readerSeams(harness).receive(
      {
        type: 'node-history-understanding',
        revision: harness.reader.inspect().view!.revision,
        studyId: testHeader.studyId,
        understood: true,
      },
      'context',
    )
    await readerSeams(harness).receive(
      {
        type: 'node-history-event',
        revision: harness.reader.inspect().view!.revision,
        studyId: testHeader.studyId,
        sequence: 2,
      },
      'context',
    )
    await harness.reader['drainNodeHistoryPositionWrites']()

    // Assert: node-server received both the learning decision and reader position; node-test remained untouched
    const serverDecision = await repositoryOf(
      harness,
    ).serverHistories.readLearningDecision(testHeader.studyId)
    const testDecision = await repositoryOf(
      harness,
    ).testHistories.readLearningDecision(testHeader.studyId)
    const serverPosition = await repositoryOf(
      harness,
    ).serverHistories.readReaderPosition(testHeader.studyId)
    const testPosition = await repositoryOf(
      harness,
    ).testHistories.readReaderPosition(testHeader.studyId)
    assert.equal(
      harness.reader.inspect().view?.nodeReplayProfile,
      'node-server',
    )
    assert.equal(serverDecision?.understood, true)
    assert.equal(testDecision, undefined)
    assert.equal(serverPosition, 2)
    assert.equal(testPosition, undefined)
  } finally {
    await harness.close()
  }
})

// protects=WSL hand-removal retires an open replay and its Save status item on Retry even after a background catalog refresh already dropped it, stops advertising the deleted replay in MCP run resources, and open-replay deletion skips a live recording neighbour without raising an archive error; fails_when=polling hides hand-removal from Retry, deleted histories stay advertised in service.state(), or a recording neighbour posts a spurious error; no_claim=real WSL filesystem events
test('WSL hand-removal retires open replay and MCP run-resource projections even after polling refresh, and open deletion skips recording neighbours', async (context) => {
  // Arrange (1): server run stopped (NOT yet clicked Save -> still offers Save learning replay), opened as replay, then folder deleted on disk and background catalog poll runs BEFORE Retry
  const wslHarness = await workspaceHarness(true, false, 'wsl')
  try {
    const { record, run } = await startHistoryServerRun(wslHarness, context, {
      repository: repositoryOf(wslHarness),
    })
    await run.sendRequest('req-hand')
    run.pauseAt(0, { id: '1' })
    run.respond({ status: 201, body: '{}' })
    await wslHarness.service.stop({
      instanceId: wslHarness.service.instanceId,
      runId: record.id,
    })
    const studyId = `${wslHarness.service.instanceId}_${record.id}`
    await openServerReplay(wslHarness, studyId)
    const stateBefore = wslHarness.service.state(record)
    const serverDir =
      repositoryOf(wslHarness).serverHistories.historyDirectory(studyId)

    // Opening the replay commits its first moment and writes the reader position in the background (F197): the folder is removed only after that write ended, or its new file can stand in the folder between the removal's listing and its rmdir (ENOTEMPTY).
    await repositoryOf(wslHarness).serverHistories.settleReaderPositionWrites()
    // not cleanup: simulate learner removing the history folder by hand before polling refresh and Retry storage / refresh
    await rm(serverDir, { recursive: true, force: true })
    await wslHarness.reader['listNodeHistoryCatalog'](repositoryOf(wslHarness))
    await wslHarness.reader.action('retry')
    const stateAfter = wslHarness.service.state(record)

    // Assert 1: open replay & debugger retired, Save item gone, and MCP run resource stops advertising deleted history
    assert.equal(stateBefore.nodeServer?.history, 'sealed')
    assert.ok(stateBefore.nodeServer?.historyUri)
    assert.equal(stateBefore.nextActions.includes('save-node-learning'), true)
    assert.equal(wslHarness.reader.inspect().view?.nodeHistory, undefined)
    assert.equal(wslHarness.reader['replayDebuggers'].current, undefined)
    assert.equal(
      wslHarness.reader['nodeServerLearningSave'].item(record),
      undefined,
    )
    assert.equal(record.historyExcluded, 'archive-removed')
    assert.equal(stateAfter.nodeServer?.history, 'unavailable')
    assert.equal(stateAfter.nodeServer?.historyUri, undefined)
    assert.equal(stateAfter.nextActions.includes('save-node-learning'), false)
  } finally {
    await wslHarness.close()
  }

  // Arrange (2): deleting an open node-test replay beside a still-recording node-server history skips the recording neighbour cleanly without posting an archive error
  const recordingNeighbourHarness = await workspaceHarness()
  let recordingWriter:
    | Awaited<
        ReturnType<ReturnType<typeof repositoryOf>['serverHistories']['start']>
      >
    | undefined
  try {
    const workspaceKey =
      recordingNeighbourHarness.service.nodeHistoryStore!.workspaceKey
    const recordingHeader = {
      ...nodeServerHistoryHeader(workspaceKey),
      createdAt: '2026-10-01T00:00:01.000Z',
    }
    recordingWriter = await repositoryOf(
      recordingNeighbourHarness,
    ).serverHistories.start(recordingHeader)
    await recordingWriter.appendRequest({
      elapsedMs: 1,
      attempt: 1,
      method: 'POST',
      path: '/api/items',
      bodyBytes: 14,
    })
    const testHeader = {
      ...nodeTestHistoryHeader(workspaceKey),
      createdAt: '2026-10-29T00:00:01.000Z',
    }
    const testWriter =
      await recordingNeighbourHarness.service.nodeHistoryStore!.start(
        testHeader,
      )
    await testWriter.appendOutput({
      sequence: 1,
      elapsedMs: 10,
      channel: 'stdout',
      text: 'ok\n',
    })
    await testWriter.finish('partial')
    await openServerReplay(recordingNeighbourHarness, testHeader.studyId)
    recordingNeighbourHarness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act 2
    await requestRemoval(
      recordingNeighbourHarness,
      testHeader.studyId,
      'node-test',
    )
    const viewAfter = recordingNeighbourHarness.reader.inspect().view!

    // Assert 2: recording neighbour was skipped cleanly, no archive error posted
    assert.equal(viewAfter.studyRemoval?.status, 'moved')
    assert.equal(viewAfter.nodeHistory, undefined)
    assert.deepEqual(structuredClone(viewAfter.errors), [])
  } finally {
    await recordingWriter?.abandon()
    await recordingNeighbourHarness.close()
  }
})

test('deleting a completed node-test replay downgrades recording/study outcomes while preserving runtime finalOutcome, and interrupted neighbours stay openable', async () => {
  // Arrange (1): completed passing node-test run whose replay is deleted from Saved studies
  const harness = await workspaceHarness()
  try {
    const workspaceKey = harness.service.nodeHistoryStore!.workspaceKey
    const baseHeader = nodeTestHistoryHeader(workspaceKey)
    const header = {
      ...baseHeader,
      instanceId: harness.service.instanceId,
      studyId: `${harness.service.instanceId}_${baseHeader.runId}`,
    }
    const writer = await harness.service.nodeHistoryStore!.start(header)
    await writer.appendStop({
      index: 0,
      runId: header.runId,
      sessionId: 'test-session',
      threadId: 1,
      elapsedMs: 100,
      worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
      source: header.configuration.source,
      frame: { id: 1, name: 'notifyManager', line: 1, column: 1 },
      variables: [],
      facts: [],
      debuggerSnapshot: {
        version: 1,
        frames: [],
        variables: [],
        limitations: [],
      },
    })
    await writer.appendResult(
      { exitCode: 0, signal: null, output: 'Tests 1 passed' },
      200,
    )
    const hash = await writer.finish('complete')
    const runId = header.runId
    const record: Parameters<typeof harness.service.state>[0] = {
      id: runId,
      profile: 'node-test',
      key: 'run',
      instanceId: harness.service.instanceId,
      configuration: header.configuration,
      signature: 'sig',
      createdAt: 1,
      deadlineAt: 999_999,
      cancellation: new AbortController(),
      prepared: true,
      preparation: Promise.resolve(),
      stopping: false,
      stopped: true,
      nodePhase: 'completed',
      nodeResult: {
        exitCode: 0,
        signal: null,
        output: 'pass',
        elapsedMs: 10,
      },
      nodeHistoryWriter: writer,
      nodeHistoryStatus: 'complete',
      nodeHistoryHash: hash,
      nodeHistoryEntryCount: 1,
      actions: new Map(),
      explanations: new Map(),
      explanationKeys: new Map(),
      sourceReveals: new Set(),
      placeGuards: new Map(),
    }
    harness.service.records.set(runId, record)
    const beforeState = harness.service.state(record)
    await harness.reader.open()
    harness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act 1: delete the completed node-test replay
    await requestRemoval(harness, header.studyId, 'node-test')
    const afterState = harness.service.state(record)

    // Assert 1: finalOutcome stays demonstrated while recording and study outcomes reflect removal
    assert.equal(beforeState.finalOutcome, 'demonstrated')
    assert.equal(beforeState.recording.status, 'finalized')
    assert.equal(beforeState.recording.contextStatus, 'saved')
    assert.equal(beforeState.recordedStudyOutcome, 'demonstrated')
    assert.equal(afterState.finalOutcome, 'demonstrated')
    assert.equal(afterState.recording.status, 'unavailable')
    assert.equal(afterState.recording.contextStatus, 'unavailable')
    assert.equal(afterState.recording.contextHash, undefined)
    assert.match(afterState.recording.reason ?? '', /Trash/)
    assert.equal(afterState.studyOutcome, 'partial')
    assert.equal(afterState.recordedStudyOutcome, 'partial')
    assert.equal(afterState.nodeTest?.historyStatus, 'unavailable')
    assert.equal(afterState.nodeTest?.replayAvailable, false)
  } finally {
    await harness.close()
  }

  // Arrange (2): deleting an open node-test replay beside a readable interrupted node-server replay selects that interrupted neighbour; a second-read failure still completes empty cleanup
  const neighbourHarness = await workspaceHarness()
  try {
    const workspaceKey = neighbourHarness.service.nodeHistoryStore!.workspaceKey
    const interruptedHeader = {
      ...nodeServerHistoryHeader(workspaceKey),
      createdAt: '2026-10-01T00:00:01.000Z',
    }
    const interruptedWriter =
      await repositoryOf(neighbourHarness).serverHistories.start(
        interruptedHeader,
      )
    await interruptedWriter.appendRequest({
      elapsedMs: 1,
      attempt: 1,
      method: 'GET',
      path: '/health',
      bodyBytes: 0,
    })
    // Abandon writer without sealing and remove writer.json so it becomes an interrupted readable prefix.
    interruptedWriter.abandon()
    await rm(
      join(
        repositoryOf(neighbourHarness).serverHistories.historyDirectory(
          interruptedHeader.studyId,
        ),
        'writer.json',
      ),
      { force: true },
    )
    const testHistory = await saveOneStopNodeHistory(
      neighbourHarness.service.nodeHistoryStore!,
    )
    await openServerReplay(neighbourHarness, testHistory.studyId)
    neighbourHarness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act 2: delete the open test replay
    await requestRemoval(neighbourHarness, testHistory.studyId, 'node-test')
    const viewAfter = neighbourHarness.reader.inspect().view!

    // Assert 2: interrupted readable server replay opened automatically as neighbour
    assert.equal(viewAfter.studyRemoval?.status, 'moved')
    assert.equal(
      viewAfter.nodeHistory?.header.studyId,
      interruptedHeader.studyId,
    )
    assert.equal(viewAfter.nodeReplayProfile, 'node-server')
  } finally {
    await neighbourHarness.close()
  }

  // Arrange (3): a neighbour whose second read fails during openNodeHistory still lets removal finish empty cleanup
  const failedNeighbourHarness = await workspaceHarness()
  try {
    const workspaceKey =
      failedNeighbourHarness.service.nodeHistoryStore!.workspaceKey
    const olderHeader = {
      ...nodeServerHistoryHeader(workspaceKey),
      createdAt: '2026-10-01T00:00:01.000Z',
    }
    const serverStore = repositoryOf(failedNeighbourHarness).serverHistories
    const olderWriter = await serverStore.start(olderHeader)
    await olderWriter.appendRequest({
      elapsedMs: 1,
      attempt: 1,
      method: 'GET',
      path: '/items',
      bodyBytes: 0,
    })
    await olderWriter.finish('complete')
    const newerTest = await saveOneStopNodeHistory(
      failedNeighbourHarness.service.nodeHistoryStore!,
    )
    await openServerReplay(failedNeighbourHarness, newerTest.studyId)
    const originalRead = serverStore.read.bind(serverStore)
    let olderReadCount = 0
    let injectedFailureThrown = false
    serverStore.read = async (studyId) => {
      if (studyId === olderHeader.studyId) {
        olderReadCount++
        if (olderReadCount === 2) {
          injectedFailureThrown = true
          throw new Error('Injected second-read failure')
        }
      }
      return originalRead(studyId)
    }
    failedNeighbourHarness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act 3: delete the open test replay while the neighbour fails its second read (during open, after preflight read succeeded)
    await requestRemoval(failedNeighbourHarness, newerTest.studyId, 'node-test')
    const stateAfter = failedNeighbourHarness.reader.inspect()

    // Assert 3: injected open-stage read failure actually fired and cleanup retired summary composition and debugger
    assert.equal(olderReadCount >= 2, true)
    assert.equal(injectedFailureThrown, true)
    assert.equal(stateAfter.view?.studyRemoval?.status, 'moved')
    assert.equal(stateAfter.view?.nodeHistory, undefined)
    assert.equal(failedNeighbourHarness.reader['summaryComposition'], false)
    assert.equal(
      failedNeighbourHarness.reader['replayDebuggers'].current,
      undefined,
    )
  } finally {
    await failedNeighbourHarness.close()
  }
})

test('cross-profile colliding studyIds isolate learning material refreshes and empty recordings are not marked hand-removed', async (context) => {
  // Arrange (1): colliding studyId in node-test and node-server; open node-server replay, emit node-test material refresh
  const harness = await workspaceHarness()
  try {
    const workspaceKey = harness.service.nodeHistoryStore!.workspaceKey
    const testHeader = {
      ...nodeTestHistoryHeader(workspaceKey),
      createdAt: '2026-10-01T00:00:01.000Z',
    }
    const sharedId = testHeader.studyId
    const testWriter = await harness.service.nodeHistoryStore!.start(testHeader)
    await testWriter.appendOutput({
      sequence: 1,
      elapsedMs: 10,
      channel: 'stdout',
      text: 'ok\n',
    })
    await testWriter.finish('partial')
    const serverHeader = {
      ...nodeServerHistoryHeader(workspaceKey),
      instanceId: testHeader.instanceId,
      runId: testHeader.runId,
      studyId: sharedId,
      createdAt: '2026-10-29T00:00:01.000Z',
    }
    const serverWriter =
      await repositoryOf(harness).serverHistories.start(serverHeader)
    await serverWriter.appendRequest({
      elapsedMs: 1,
      attempt: 1,
      method: 'GET',
      path: '/items',
      bodyBytes: 0,
    })
    await serverWriter.finish('complete')
    await harness.reader.open()
    await harness.reader.openNodeHistoryFromHost(
      sharedId,
      undefined,
      'node-server',
    )

    // Act 1: notify material saved for node-test with the colliding studyId
    harness.reader.nodeHistoryLearningMaterialSaved(
      sharedId,
      {
        version: 1,
        revision: 1,
        updatedAt: '2026-10-29T00:00:05.000Z',
        studyId: sharedId,
        content: {
          question: 'Explain this test',
          title: 'Wrong profile material',
          summary: 'Belongs to node-test, not node-server.',
          participants: [{ id: 'server', label: 'Server' }],
          steps: [
            {
              id: 's1',
              from: 'server',
              to: 'server',
              label: 'Step 1',
              explanation: 'Only for node-test.',
              evidence: 'observed',
            },
          ],
        },
      },
      'node-test',
    )
    const viewAfter = harness.reader.inspect().view!

    // Assert 1: open node-server replay did not receive the node-test learning material
    assert.equal(viewAfter.nodeReplayProfile, 'node-server')
    assert.equal(viewAfter.nodeHistoryLearningSummary, undefined)
  } finally {
    await harness.close()
  }

  // Arrange (2): a zero-entry recording listed while active that seals empty and deletes its own folder must not be marked archive-removed on Retry
  const emptyHarness = await workspaceHarness()
  try {
    const { record } = await startHistoryServerRun(emptyHarness, context, {
      repository: repositoryOf(emptyHarness),
    })
    await emptyHarness.reader.open()
    // Refresh catalog while the server run is still recording with zero requests and verify it is listed as recording.
    await emptyHarness.reader['listNodeHistoryCatalog'](
      repositoryOf(emptyHarness),
    )
    const recordingStudyId = `${emptyHarness.service.instanceId}_${record.id}`
    const listedBeforeStop = emptyHarness.reader
      .inspect()
      .view?.nodeServerHistoryCatalog?.find(
        (entry) => entry.studyId === recordingStudyId,
      )
    assert.equal(listedBeforeStop?.status, 'recording')
    // Stop before any request arrives: the zero-entry seal intentionally deletes its own folder.
    await emptyHarness.service.stop({
      instanceId: emptyHarness.service.instanceId,
      runId: record.id,
    })

    // Act 2: press Retry storage / refresh
    await emptyHarness.reader.action('retry')

    // Assert 2: never misclassified as archive-removed
    assert.equal(record.historyExcluded, undefined)
  } finally {
    await emptyHarness.close()
  }
})

// protects=what a learner and an agent read of a run that ended before its first entry when a refresh of Saved studies falls into the removal of its empty history: the run is never called removed by hand; fails_when=a listing that finds the header without the journal, as the seal's own removal leaves the folder for a moment, counts as a saved replay seen in Saved studies, so the next Retry excludes the run as archive-removed; no_claim=the order in which the file system removes the folder's files
test('a refresh of Saved studies during the removal of an empty recording never marks the run as removed by hand', async (context) => {
  // Arrange: a server run without a request, and a refresh that runs when the seal's removal has taken the journal but not yet the header.
  const harness = await workspaceHarness()
  try {
    const { record } = await startHistoryServerRun(harness, context, {
      repository: repositoryOf(harness),
    })
    await harness.reader.open()
    const historyDirectory = repositoryOf(
      harness,
    ).serverHistories.historyDirectory(
      `${harness.service.instanceId}_${record.id}`,
    )
    const removeFolder = fsPromises.rm.bind(fsPromises)
    let refreshesDuringTheRemoval = 0
    context.mock.method(
      fsPromises,
      'rm',
      async (...removal: Parameters<typeof removeFolder>) => {
        // Only the seal's removal of the empty history is held; every other removal runs as it is.
        if (removal[0] === historyDirectory) {
          await removeFolder(join(historyDirectory, 'events.jsonl'))
          await harness.reader['listNodeHistoryCatalog'](repositoryOf(harness))
          refreshesDuringTheRemoval += 1
        }
        return removeFolder(...removal)
      },
    )

    // Act: the run stops before any request arrives, then the learner presses Retry storage / refresh.
    await harness.service.stop({
      instanceId: harness.service.instanceId,
      runId: record.id,
    })
    await harness.reader.action('retry')

    // Assert
    assert.equal(refreshesDuringTheRemoval, 1)
    assert.equal(existsSync(historyDirectory), false)
    assert.equal(record.historyExcluded, undefined)
  } finally {
    await harness.close()
  }
})

// protects=colliding studyIds save learning material strictly to the selected profile (and reject ambiguous omitted-profile calls), strict targetKind/profile mismatches refuse cross-kind fallback, close+reopen during removal drain preserves the new reader's selection, failed concurrent selections still close orphaned Learning summaries, and position-write errors are profile-scoped; fails_when=any of these five cross-profile or lifecycle boundaries leaks across profiles or leaves a stale summary; no_claim=real OS Trash
test('CodeRabbit review regressions: profile-scoped explainNodeHistory, strict targetKind, close+reopen drain guard, orphaned summary cleanup, and profile-scoped position error', async () => {
  // Arrange (1): colliding studyId in node-test and node-server -> explainNodeHistory with explicit profile writes only to node-server, omitted profile rejects ambiguous, and colliding position-write error stays scoped to node-test
  const harness = await workspaceHarness()
  try {
    const workspaceKey = harness.service.nodeHistoryStore!.workspaceKey
    const testHeader = {
      ...nodeTestHistoryHeader(workspaceKey),
      createdAt: '2026-10-01T00:00:01.000Z',
    }
    const sharedId = testHeader.studyId
    const testWriter = await harness.service.nodeHistoryStore!.start(testHeader)
    await testWriter.appendOutput({
      sequence: 1,
      elapsedMs: 10,
      channel: 'stdout',
      text: 'ok\n',
    })
    await testWriter.finish('partial')
    const serverHeader = {
      ...nodeServerHistoryHeader(workspaceKey),
      instanceId: testHeader.instanceId,
      runId: testHeader.runId,
      studyId: sharedId,
      createdAt: '2026-10-29T00:00:01.000Z',
    }
    const serverWriter =
      await repositoryOf(harness).serverHistories.start(serverHeader)
    await serverWriter.appendRequest({
      elapsedMs: 1,
      attempt: 1,
      method: 'GET',
      path: '/items',
      bodyBytes: 0,
    })
    await serverWriter.seal({ elapsedMs: 10, reason: 'stopped' })
    await harness.reader.open()
    await harness.reader.openNodeHistoryFromHost(
      sharedId,
      undefined,
      'node-server',
    )

    // Act 1a: omitted-profile explainNodeHistory rejects ambiguous colliding studyId
    await assert.rejects(
      () =>
        harness.service.explainNodeHistory({
          studyId: sharedId,
          expectedRevision: 0,
          content: {
            question: 'Ambiguous?',
            title: 'Ambiguous',
            summary: 'Should reject without profile.',
            participants: [{ id: 's', label: 'S' }],
            steps: [
              {
                id: 's1',
                from: 's',
                to: 's',
                label: 'One',
                explanation: 'Ambiguous.',
                evidence: 'observed',
              },
            ],
          },
        }),
      /More than one saved replay shares this study id\./,
    )

    // Act 1b: pane node-history-material saves strictly to selected node-server store
    await readerSeams(harness).receive(
      {
        type: 'node-history-material',
        revision: harness.reader.inspect().view!.revision,
        studyId: sharedId,
        expectedRevision: 0,
        content: {
          question: 'Explain server request',
          title: 'Server-scoped material',
          summary: 'Written strictly to node-server.',
          participants: [{ id: 'server', label: 'Server' }],
          steps: [
            {
              id: 's1',
              from: 'server',
              to: 'server',
              label: 'Request',
              explanation: 'Server request observed.',
              evidence: 'observed',
              reference: { type: 'request', sequence: 1 },
            },
          ],
        },
      },
      'context',
    )
    const savedServerMaterial =
      await repositoryOf(harness).serverHistories.readLearningMaterial(sharedId)
    const savedTestMaterial =
      await harness.service.nodeHistoryStore!.readLearningMaterial(sharedId)

    // Act 1c: colliding node-test position error does not surface on selected node-server replay
    harness.reader['reportNodeHistoryPositionError'](
      sharedId,
      'node-test',
      new Error('node-test position write failed'),
    )
    const errorsAfterWrongProfile = harness.reader
      .inspect()
      .view!.errors.filter((entry) => entry.includes('position write failed'))
    harness.reader['reportNodeHistoryPositionError'](
      sharedId,
      'node-server',
      new Error('node-server position write failed'),
    )
    const errorsAfterMatchingProfile = harness.reader
      .inspect()
      .view!.errors.filter((entry) => entry.includes('position write failed'))

    // Assert 1
    assert.equal(savedServerMaterial?.content.title, 'Server-scoped material')
    assert.equal(savedTestMaterial, undefined)
    assert.equal(errorsAfterWrongProfile.length, 0)
    assert.equal(errorsAfterMatchingProfile.length, 1)
  } finally {
    await harness.close()
  }

  // Arrange (2): strict targetKind/profile resolution refuses contradictory browser+profile and never falls back from targetKind:'node' to browser
  const targetHarness = await workspaceHarness()
  try {
    const browserStudy = await saveBrowserStudy(
      targetHarness,
      '2026-10-01T00:00:01.000Z',
    )
    await targetHarness.reader.open()
    await targetHarness.reader.action('retry')
    targetHarness.reader['listedStudyFiles'].set(browserStudy.id, [
      '/tmp/browser-only.json',
    ])

    // Act 2 & Assert 2
    assert.deepEqual(
      structuredClone(
        targetHarness.reader['resolveRemovalTarget'](
          browserStudy.id,
          'node-test',
          'browser',
        ),
      ),
      { kind: 'missing' },
    )
    assert.deepEqual(
      structuredClone(
        targetHarness.reader['resolveRemovalTarget'](
          browserStudy.id,
          undefined,
          'node',
        ),
      ),
      { kind: 'missing' },
    )
    assert.equal(
      targetHarness.reader['removalFilesOf'](
        browserStudy.id,
        'node-test',
        'browser',
      ),
      undefined,
    )
    assert.equal(
      targetHarness.reader['removalFilesOf'](
        browserStudy.id,
        undefined,
        'node',
      ),
      undefined,
    )
  } finally {
    await targetHarness.close()
  }

  // Arrange (3): close + reopen while retireOpenNonBrowserReplay awaits drain does not retire the new reader's selection
  const reopenHarness = await workspaceHarness()
  try {
    const testHeader = await saveOneStopNodeHistory(
      reopenHarness.service.nodeHistoryStore!,
    )
    await openServerReplay(reopenHarness, testHeader.studyId)
    const store = repositoryOf(reopenHarness).storeFor('node-test').store
    let releaseSettle: (() => void) | undefined
    let markSettleEntered: (() => void) | undefined
    const settleEntered = new Promise<void>((resolve) => {
      markSettleEntered = resolve
    })
    const originalSettle = store.settleReaderPositionWrites.bind(store)
    store.settleReaderPositionWrites = async (): Promise<void> => {
      store.settleReaderPositionWrites = originalSettle
      markSettleEntered?.()
      await new Promise<void>((resolve) => {
        releaseSettle = resolve
      })
      return originalSettle()
    }
    const guard = {
      lifetime: reopenHarness.reader['lifetime'],
      choiceGeneration: reopenHarness.reader['studyChoices'],
      historyRequest: reopenHarness.reader['historyRequest'],
      retiredDebugger: reopenHarness.reader['replayDebuggers'].current,
    }

    // Act 3: start retire, close and reopen workspace while drain waits, then release drain
    const retiring = reopenHarness.reader['retireOpenNonBrowserReplay'](
      testHeader.studyId,
      'node-test',
      store,
      guard,
    )
    await settleEntered
    await reopenHarness.reader.close()
    await reopenHarness.reader.open()
    await reopenHarness.reader.openNodeHistoryFromHost(
      testHeader.studyId,
      undefined,
      'node-test',
    )
    releaseSettle!()
    const outcome = await retiring

    // Assert 3: new reader kept its selection intact
    assert.equal(outcome.retiredOpenReplay, false)
    assert.equal(
      reopenHarness.reader.inspect().view?.nodeHistory?.header.studyId,
      testHeader.studyId,
    )
  } finally {
    await reopenHarness.close()
  }

  // Arrange (4): failed concurrent browser-study selection during open-replay removal still closes the orphaned empty Learning summary
  const orphanHarness = await workspaceHarness()
  try {
    const browserStudy = await saveBrowserStudy(
      orphanHarness,
      '2026-10-01T00:00:01.000Z',
    )
    const newerTest = await saveOneStopNodeHistory(
      orphanHarness.service.nodeHistoryStore!,
    )
    await openServerReplay(orphanHarness, newerTest.studyId)
    const testStore = repositoryOf(orphanHarness).storeFor('node-test').store
    const originalRemove = testStore.removeHistory.bind(testStore)
    let releaseRemove: (() => void) | undefined
    let markRemoveEntered: (() => void) | undefined
    const removeEntered = new Promise<void>((resolve) => {
      markRemoveEntered = resolve
    })
    testStore.removeHistory = async (studyId, isOpen) => {
      testStore.removeHistory = originalRemove
      markRemoveEntered?.()
      await new Promise<void>((resolve) => {
        releaseRemove = resolve
      })
      return originalRemove(studyId, isOpen)
    }
    orphanHarness.reader['readSavedArchive'] = async () => {
      throw new Error('Injected browser study read failure')
    }
    orphanHarness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act 4: start deleting newerTest, select browserStudy while removal awaits lock (selection fails leaving summaryComposition stranded), then release removal
    const deleting = requestRemoval(
      orphanHarness,
      newerTest.studyId,
      'node-test',
    )
    await removeEntered
    await readerSeams(orphanHarness).receive(
      {
        type: 'history',
        revision: orphanHarness.reader.inspect().view!.revision,
        studyId: browserStudy.id,
      },
      'context',
    )
    assert.equal(orphanHarness.reader['summaryComposition'], true)
    releaseRemove!()
    await deleting

    // Assert 4: orphaned empty summary composition was cleanly closed instead of remaining stranded
    assert.equal(orphanHarness.reader['summaryComposition'], false)
    assert.equal(orphanHarness.reader.inspect().view?.nodeHistory, undefined)
  } finally {
    await orphanHarness.close()
  }

  // Arrange (5): recheckConfirmedRemoval kind-mismatch refusal, missing-store flushNodeHistoryPositionWrites error scoping, and leaveRemovedNonBrowserReplay clearing an unreadable browser selection
  const edgeHarness = await workspaceHarness()
  try {
    const testHeader = await saveOneStopNodeHistory(
      edgeHarness.service.nodeHistoryStore!,
    )
    await edgeHarness.reader.open()
    await edgeHarness.reader.action('retry')
    await openServerReplay(edgeHarness, testHeader.studyId)

    // Act 5a: recheckConfirmedRemoval refuses when target kind no longer matches expectedKind
    const rechecked = edgeHarness.reader['recheckConfirmedRemoval'](
      testHeader.studyId,
      'browser',
      'node-test',
      'node',
    )
    assert.equal(rechecked, undefined)
    assert.equal(
      edgeHarness.reader.inspect().view?.studyRemoval?.status,
      'refused',
    )

    // Act 5b: flushNodeHistoryPositionWrites reports missing-store error only for the matching active profile
    const originalStoreOf = edgeHarness.reader['nodeHistoryStoreOf'].bind(
      edgeHarness.reader,
    )
    edgeHarness.reader['nodeHistoryStoreOf'] = () => undefined
    try {
      await edgeHarness.reader['flushNodeHistoryPositionWrites'](
        testHeader.studyId,
        {
          latest: {
            sequence: 1,
            history: edgeHarness.reader.inspect().view!.nodeHistory!,
            profile: 'node-test',
          },
          running: undefined,
        },
      )
    } finally {
      edgeHarness.reader['nodeHistoryStoreOf'] = originalStoreOf
    }
    assert.equal(
      edgeHarness.reader
        .inspect()
        .view!.errors.some((entry) =>
          entry.includes('No Node history has this study id.'),
        ),
      true,
    )

    // Act 5c: deleting the sole open replay while selection.studyId references an unreadable browser study clears that stale browser selection
    edgeHarness.reader['selection'].studyId = 'stale-unreadable-browser'
    edgeHarness.answerWarningDialogs(async ([confirm]) => confirm)
    await requestRemoval(edgeHarness, testHeader.studyId, 'node-test')
    assert.equal(edgeHarness.reader['selection'].studyId, undefined)
    assert.equal(edgeHarness.reader['summaryComposition'], false)
  } finally {
    await edgeHarness.close()
  }
})

for (const [state, nodePhase, isDeleted] of [
  ['is over and only waits for the chat to release it', 'completed', true],
  ['stands at a stop', 'paused', false],
] as const)
  // protects=the learner who sees "Recording finished" is told to stop a run that is not running any more, and cannot delete its replay; or a run that still goes on loses its history.
  test(`the replay of a run that ${state} is ${isDeleted ? 'deleted, and the run released' : 'kept until the run is stopped'}`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      const runId = randomUUID(),
        studyId = `${harness.service.instanceId}_${runId}`
      const header = await saveTwoStopNodeHistory(
        harness.service.nodeHistoryStore!,
        undefined,
        false,
        studyId,
      )
      const record: Parameters<typeof harness.service.state>[0] = {
        id: runId,
        profile: 'node-test',
        key: 'run',
        instanceId: harness.service.instanceId,
        configuration: header.configuration,
        signature: 'sig',
        createdAt: 1,
        deadlineAt: 999_999,
        cancellation: new AbortController(),
        prepared: true,
        preparation: Promise.resolve(),
        stopping: false,
        stopped: false,
        nodePhase,
        nodeHistoryStatus: 'complete',
        actions: new Map(),
        explanations: new Map(),
        explanationKeys: new Map(),
        sourceReveals: new Set(),
        placeGuards: new Map(),
      }
      harness.service.records.set(runId, record)
      readerSeams(harness).stopOwnTimer()
      harness.answerWarningDialogs(async ([confirm]) => confirm)

      // Act
      const removal = await harness.reader.savedReplays.remove(
        `node-test:${studyId}`,
      )

      // Assert
      assert.equal(record.stopped, isDeleted)
      assert.equal(removal?.status, isDeleted ? 'moved' : 'refused')
      const { replays } = await harness.reader.savedReplays.list('disk')
      assert.equal(replays.length, isDeleted ? 0 : 1)
      if (!isDeleted)
        assert.equal(
          removal?.text,
          'Stop the run before deleting its test replay.',
        )
    } finally {
      await harness.close()
    }
  })
