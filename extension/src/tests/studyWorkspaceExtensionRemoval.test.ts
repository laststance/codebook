import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test } from 'node:test'

import { systemTrashName } from '../utils/systemTrashName'

import { readerSeams, workspaceHarness } from './studyWorkspaceHarness'
import { extensionHistoryHeader } from './utils/chromeExtensionHistoryFixture'
import {
  openExtensionReplay,
  writeExtensionHistoryFor,
} from './utils/extensionWorkspaceHarness'
import { realProcessStart } from './utils/realProcessStart'
import type { ExtensionScriptStep } from './utils/sealedExtensionHistory'
import {
  repositoryOf,
  workspaceKeyOf,
  type ServerWorkspaceHarness as Harness,
} from './utils/serverWorkspaceHarness'

before(async () => {
  await realProcessStart(process.pid)
})

const TRASH = systemTrashName()

/** One page stop and a result. */
const RUN: ExtensionScriptStep[] = [
  { at: 100, type: 'open', pauseId: 'p1', stopIndex: 1, context: 'page' },
  { at: 101, type: 'capture', pauseId: 'p1', stopIndex: 1, context: 'page' },
  { at: 200, type: 'close', pauseId: 'p1' },
  { at: 300, type: 'result' },
]

/** Sends the pane's delete request for one Saved studies entry. */
function requestRemoval(harness: Harness, studyId: string): Promise<void> {
  return readerSeams(harness).receive(
    {
      type: 'delete-study',
      revision: harness.reader.inspect().view!.revision,
      studyId,
    },
    'context',
  )
}

/** Says whether Saved studies still lists a study id, as a row and as an Extension replay. */
function isListed(harness: Harness, studyId: string): boolean {
  const view = harness.reader.inspect().view!
  return (
    view.studies.some((entry) => entry.id === studyId) ||
    Boolean(
      view.nodeExtensionHistoryCatalog?.some(
        (summary) => summary.studyId === studyId,
      ),
    )
  )
}

// protects=deleting an Extension replay from Saved studies asks for confirmation, moves its history folder to the Trash, says so and drops the row; fails_when=the old "cannot be deleted here yet" refusal returns, the row stays, or nothing reaches the Trash; no_claim=the editor's real Trash
test('deleting an Extension replay from Saved studies moves it to the Trash, reports it and removes the row', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await writeExtensionHistoryFor(harness, RUN)
    await harness.reader.action('retry')
    harness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act
    await requestRemoval(harness, history.studyId)

    // Assert
    const view = harness.reader.inspect().view!
    assert.equal(harness.warningDialogs.length, 1)
    assert.equal(
      harness.warningDialogs[0]?.title,
      `Move this saved study to the ${TRASH}?`,
    )
    assert.deepEqual(
      { status: view.studyRemoval?.status, text: view.studyRemoval?.text },
      {
        status: 'moved',
        text: `Extension replay moved to the ${TRASH}. The library now holds 0 of 64 saved studies.`,
      },
    )
    assert.equal(harness.trashMoves.length, 1)
    assert.equal(
      harness.trashMoves[0]?.path.includes('removed-histories.v1'),
      true,
    )
    assert.equal(isListed(harness, history.studyId), false)
  } finally {
    await harness.close()
  }
})

// protects=deleting the open Extension replay asks for confirmation, retires it on confirm and moves its files to the Trash, while cancelling leaves the open replay intact; fails_when=the open replay is refused, moves on cancel, or stays selected after removal; no_claim=the editor's real Trash
test('deleting the Extension replay that is open confirms, retires it and moves it to the Trash', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await writeExtensionHistoryFor(harness, RUN)
    await openExtensionReplay(harness, history.studyId)

    // Act: cancelling confirmation leaves the open replay untouched
    harness.answerWarningDialogs(async () => undefined)
    await requestRemoval(harness, history.studyId)
    const afterCancel = structuredClone({
      nodeHistoryStudyId:
        harness.reader.inspect().view?.nodeHistory?.header.studyId,
      removal: harness.reader.inspect().view?.studyRemoval,
      trashCount: harness.trashMoves.length,
    })

    // Act: confirming retires the open replay and moves its folder to the Trash
    harness.answerWarningDialogs(async ([confirm]) => confirm)
    await requestRemoval(harness, history.studyId)
    const afterConfirm = harness.reader.inspect().view!

    // Assert
    assert.deepEqual(afterCancel, {
      nodeHistoryStudyId: history.studyId,
      removal: undefined,
      trashCount: 0,
    })
    assert.deepEqual(
      {
        status: afterConfirm.studyRemoval?.status,
        text: afterConfirm.studyRemoval?.text,
      },
      {
        status: 'moved',
        text: `Extension replay moved to the ${TRASH}. The library now holds 0 of 64 saved studies.`,
      },
    )
    assert.equal(afterConfirm.nodeHistory, undefined)
    assert.equal(harness.trashMoves.length, 1)
    assert.equal(isListed(harness, history.studyId), false)
  } finally {
    await harness.close()
  }
})

// protects=an Extension replay whose run still records cannot be deleted from Saved studies; fails_when=the history folder moves under a live writer; no_claim=another window's writer (store tests)
test('deleting an Extension replay that is still recording is refused', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const header = extensionHistoryHeader(workspaceKeyOf(harness))
    const writer = await repositoryOf(harness).extensionHistories.start(header)
    await harness.reader.action('retry')

    // Act
    await requestRemoval(harness, header.studyId)

    // Assert
    assert.equal(
      harness.reader.inspect().view!.studyRemoval?.text,
      'Stop the run before deleting its Extension replay.',
    )
    assert.deepEqual(harness.trashMoves, [])
    assert.equal(isListed(harness, header.studyId), true)
    writer.abandon()
  } finally {
    await harness.close()
  }
})

// Value: protects=a learner with an older window sees a replay that a newer Codebook saved, reads what opens it, and cannot throw it away by mistake; fails_when=the row is missing, reads as broken, or its folder goes to the Trash; no_claim=the words of the browser studies (their own tests)
test('an Extension replay of a newer Codebook is listed with what opens it, and is not deleted', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId, directory } = await writeExtensionHistoryFor(harness, RUN)
    const headerFile = join(directory, 'header.json')
    const header: unknown = JSON.parse(await readFile(headerFile, 'utf8'))
    await writeFile(
      headerFile,
      JSON.stringify({ ...Object(header), formatVersion: 9 }),
    )
    await harness.reader.action('retry')

    // Act
    const entry = harness.reader
      .inspect()
      .view!.studies.find(({ id }) => id === studyId)
    await requestRemoval(harness, studyId)

    // Assert
    assert.equal(entry?.metadata, 'unavailable')
    assert.equal(
      entry?.reason,
      'Recorded by a newer Codebook; update Codebook to open it.',
    )
    assert.equal(entry?.isFromNewerCodebook, true)
    assert.equal(
      harness.reader.inspect().view!.studyRemoval?.text,
      'This study was saved by a newer Codebook and is kept as it is. Update the extension, then delete it there.',
    )
    assert.deepEqual(harness.trashMoves, [])
    assert.equal(existsSync(directory), true)
  } finally {
    await harness.close()
  }
})

// protects=when the Trash refuses the folder the replay is already out of Saved studies and the line names the folder to delete by hand; fails_when=the replay stays listed after the rename, or the line claims the Trash took it; no_claim=recovering the folder
test('when the Trash refuses an Extension replay’s folder the replay is unlisted and the line names the folder', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await writeExtensionHistoryFor(harness, RUN)
    await harness.reader.action('retry')
    harness.answerWarningDialogs(async ([confirm]) => confirm)
    harness.rejectTrashMoves(() => true)

    // Act
    await requestRemoval(harness, history.studyId)

    // Assert
    const removal = harness.reader.inspect().view!.studyRemoval
    assert.equal(removal?.status, 'failed')
    assert.equal(
      removal?.text?.startsWith(
        `The Extension replay left Saved studies, but the ${TRASH} refused its files. Delete this folder by hand: `,
      ),
      true,
    )
    assert.equal(isListed(harness, history.studyId), false)
  } finally {
    await harness.close()
  }
})

// protects=in a window without a Trash the delete request lists the history folder for removal by hand and moves nothing; fails_when=Codebook deletes in a Trash-less window or answers with the old "cannot list the files yet" sentence; no_claim=the by-hand removal itself
test('in a window without a Trash an Extension replay’s delete request lists its folder by hand', async () => {
  // Arrange
  const harness = await workspaceHarness(true, false, 'wsl')
  try {
    const history = await writeExtensionHistoryFor(harness, RUN)
    await harness.reader.action('retry')

    // Act
    await requestRemoval(harness, history.studyId)

    // Assert
    const removal = structuredClone(harness.reader.inspect().view!.studyRemoval)
    assert.equal(removal?.status, 'refused')
    assert.deepEqual(removal?.files, [
      repositoryOf(harness).extensionHistories.historyDirectory(
        history.studyId,
      ),
    ])
    assert.deepEqual(harness.trashMoves, [])
    assert.deepEqual(harness.warningDialogs, [])
    assert.equal(isListed(harness, history.studyId), true)
  } finally {
    await harness.close()
  }
})
