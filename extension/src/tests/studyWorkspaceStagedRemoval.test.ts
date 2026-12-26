import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import type { NodeHistoryProfile } from '../nodeHistoryRepository'
import { startSwiftTestHistory } from '../utils/startSwiftTestHistory'
import { systemTrashName } from '../utils/systemTrashName'

import { readerSeams, workspaceHarness } from './studyWorkspaceHarness'
import { realProcessStart } from './utils/realProcessStart'
import { writeServerHistory } from './utils/sealedServerHistory'
import {
  openServerReplay,
  repositoryOf,
  type ServerWorkspaceHarness as Harness,
} from './utils/serverWorkspaceHarness'
import { startHistoryServerRun } from './utils/startHistoryServerRun'
import { swiftTestDeclaration } from './utils/swiftTestHarness'

before(async () => {
  await realProcessStart(process.pid)
})

const TRASH = systemTrashName()

/** Presses Delete saved study… for one replay and confirms the dialog. */
function deleteReplay(
  harness: Harness,
  studyId: string,
  profile: NodeHistoryProfile,
): Promise<void> {
  harness.answerWarningDialogs(async ([confirm]) => confirm)
  return readerSeams(harness).receive(
    {
      type: 'delete-study',
      revision: harness.reader.inspect().view!.revision,
      studyId,
      profile,
    },
    'context',
  )
}

/** Saves the replay of one finished server run of this window and names its run. */
async function savedServerRun(harness: Harness, context: TestContext) {
  const { record, run } = await startHistoryServerRun(harness, context, {
    repository: repositoryOf(harness),
  })
  await run.sendRequest('req-staged')
  run.pauseAt(0, { id: '1' })
  run.respond({ status: 201, body: '{}' })
  await harness.service.stop({
    instanceId: harness.service.instanceId,
    runId: record.id,
  })
  await harness.reader.action('retry')
  return { record, studyId: `${harness.service.instanceId}_${record.id}` }
}

/** Saves a sealed Swift test replay with one line of output. */
async function savedSwiftReplay(harness: Harness): Promise<string> {
  const instanceId = randomUUID(),
    runId = randomUUID()
  const begun = await startSwiftTestHistory({
    repository: repositoryOf(harness),
    workspace: harness.directory,
    run: {
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 24, 2, 0, 0),
      question: 'How does a discount cut the price?',
      configuration: swiftTestDeclaration(),
      configurationHash: 'a'.repeat(64),
    },
    hideRoots: (text) => text,
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  assert.ok('recorder' in begun)
  begun.recorder.sink.output(10, 'stdout', 'ok P1\n')
  await begun.recorder.seal(undefined, 10_000)
  return `${instanceId}_${runId}`
}

// protects=an agent that reads the run of a deleted replay hears that it is in the Trash only once the Trash took its folder; fails_when=the run reads "moved to the Trash" while the move is still under way, or never says so after it ended; no_claim=the editor's real Trash
test('the run of a deleted replay reads moved to the Trash only after the Trash took its folder', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { record, studyId } = await savedServerRun(harness, context)
    const held = harness.holdTrashMove()

    // Act
    const deletion = deleteReplay(harness, studyId, 'node-server')
    await held.started
    const whileMoving = harness.service.state(record).historyOutcome.reason
    held.release()
    await deletion
    const onceMoved = harness.service.state(record).historyOutcome.reason

    // Assert
    assert.equal(
      whileMoving,
      `The learner deleted this replay from Saved studies; its files are not confirmed to be in the ${TRASH}.`,
    )
    assert.equal(
      onceMoved,
      `The learner moved this saved study to the ${TRASH}.`,
    )
  } finally {
    await harness.close()
  }
})

// protects=an agent and the learner hear the same of a replay the Trash refused; fails_when=the run reads "moved to the Trash" while the pane tells the learner to delete the folder by hand, or its evidence is served again; no_claim=the editor's real Trash
test('the run of a deleted replay whose folder the Trash refused does not read moved to the Trash, and its evidence stays closed', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { record, studyId } = await savedServerRun(harness, context)
    harness.rejectTrashMoves(() => true)

    // Act
    await deleteReplay(harness, studyId, 'node-server')
    const state = harness.service.state(record)

    // Assert
    const sentence = `The learner deleted this replay from Saved studies; its files are not confirmed to be in the ${TRASH}.`
    assert.equal(harness.reader.inspect().view!.studyRemoval?.status, 'failed')
    assert.equal(state.historyOutcome.reason, sentence)
    assert.equal(state.nodeServer?.historyUri, undefined)
    assert.throws(() => harness.service.assertEvidenceReadable(record), {
      code: 'EVIDENCE_UNAVAILABLE',
      message: sentence,
    })
  } finally {
    await harness.close()
  }
})

// protects=a learner whose editor ended before the Trash answered finds the folder of the deleted replay again; fails_when=a reader that starts later names no folder left in removed-histories.v1, or names it after the learner removed it; no_claim=an editor process that really ends (the folder is renamed as the removal renames it)
test('after an editor restart Saved studies names the folder of a deleted Swift test replay that never reached the Trash, until the learner removed it by hand', async () => {
  // Arrange: the removal renamed the folder, and the editor ended before the Trash was asked.
  const harness = await workspaceHarness()
  try {
    const studyId = await savedSwiftReplay(harness)
    const store = repositoryOf(harness).swiftTestHistories
    const removal = await store.removeHistory(studyId, () => false)
    assert.ok(removal.outcome === 'removed')
    await harness.reader.close()
    const reloaded = harness.createReader()
    try {
      // Act
      await reloaded.attach(harness.service)
      const atStart = reloaded.inspect().view!
      // not cleanup: the learner removes the named folder by hand.
      await rm(removal.stagedDirectory, { recursive: true, force: true })
      await reloaded.action('retry')
      const afterRemoval = reloaded.inspect().view!

      // Assert
      assert.deepEqual(structuredClone(atStart.removedReplayFolders), [
        removal.stagedDirectory,
      ])
      assert.equal(
        atStart.studies.some((entry) => entry.id === studyId),
        false,
      )
      assert.equal(afterRemoval.removedReplayFolders, undefined)
    } finally {
      await reloaded.retire(harness.service)
      await reloaded.dispose()
    }
  } finally {
    await harness.close()
  }
})

// protects=Saved studies names a folder as left on disk only while it is: not during the move the pane already reports, and from the Trash's refusal on, with its files untouched; fails_when=every deletion flashes its folder as left behind, or a refused folder is not named; no_claim=the disclosure's look
test('a replay on its way to the Trash is not named as left on disk, and one the Trash refused is, with its files kept', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const replay = await writeServerHistory(repositoryOf(harness), {
      workspaceKey: harness.service.nodeHistoryStore!.workspaceKey,
    })
    await harness.reader.action('retry')
    harness.rejectTrashMoves(() => true)
    const held = harness.holdTrashMove()

    // Act: a refresh lists the library while the Trash still holds its answer.
    const deletion = deleteReplay(harness, replay.header.studyId, 'node-server')
    await held.started
    await harness.reader['listNodeHistoryCatalog'](repositoryOf(harness))
    const whileMoving = harness.reader.inspect().view!.removedReplayFolders
    held.release()
    await deletion
    const afterRefusal = harness.reader.inspect().view!.removedReplayFolders

    // Assert
    assert.equal(whileMoving, undefined)
    assert.equal(afterRefusal?.length, 1)
    assert.equal(
      afterRefusal[0]?.includes(
        join('removed-histories.v1', `${replay.header.studyId}.`),
      ),
      true,
    )
    assert.equal(existsSync(join(afterRefusal[0], 'header.json')), true)
  } finally {
    await harness.close()
  }
})

// protects=a replay that reached the Trash is never named as left on disk; fails_when=a listing made during the move stays the last one, because the listing after it failed, and names the folder that is gone; no_claim=a real failing disk
test('a replay the Trash took is not named as left on disk when the library cannot be listed after the move', async () => {
  // Arrange: a refresh lists the folder while the Trash still holds its answer.
  const harness = await workspaceHarness()
  try {
    const replay = await writeServerHistory(repositoryOf(harness), {
      workspaceKey: harness.service.nodeHistoryStore!.workspaceKey,
    })
    await harness.reader.action('retry')
    const held = harness.holdTrashMove()
    const deletion = deleteReplay(harness, replay.header.studyId, 'node-server')
    await held.started
    await harness.reader['listNodeHistoryCatalog'](repositoryOf(harness))
    repositoryOf(harness).stagedRemovals = async () => {
      throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
    }

    // Act
    held.release()
    await deletion

    // Assert
    const view = harness.reader.inspect().view!
    assert.equal(harness.trashMoves.length, 1)
    assert.equal(view.studyRemoval?.status, 'moved')
    assert.equal(view.removedReplayFolders, undefined)
  } finally {
    await harness.close()
  }
})

// protects=a saved replay that Codebook cannot reach for now is no deleted replay; fails_when=Retry storage / refresh takes a folder it may not look at for one removed by hand, closes the open replay and tells the agent that its files are gone; no_claim=Windows access lists
test(
  'an open replay whose folder may not be read for now stays open and keeps its history through Retry storage / refresh',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async (context) => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      const { record, studyId } = await savedServerRun(harness, context)
      await openServerReplay(harness, studyId)
      const profileFolder = dirname(
        repositoryOf(harness).serverHistories.historyDirectory(studyId),
      )

      // Act
      await chmod(profileFolder, 0o000)
      await harness.reader
        .action('retry')
        .finally(() => chmod(profileFolder, 0o700))

      // Assert
      assert.equal(record.historyExcluded, undefined)
      assert.equal(
        harness.reader.inspect().view!.nodeHistory?.header.studyId,
        studyId,
      )
      assert.doesNotThrow(() => harness.service.assertEvidenceReadable(record))
    } finally {
      await harness.close()
    }
  },
)

// protects=a learner is never told to remove a folder by hand that is not a deleted replay of this workspace; fails_when=a folder is named by the shape of its name alone, without the header of the history that name states; no_claim=a folder someone forged with a matching header
test('Saved studies names no folder in removed-histories.v1 that a removal did not make', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const replay = await writeServerHistory(repositoryOf(harness), {
      workspaceKey: harness.service.nodeHistoryStore!.workspaceKey,
    })
    const store = repositoryOf(harness).serverHistories
    const removal = await store.removeHistory(
      replay.header.studyId,
      () => false,
    )
    assert.ok(removal.outcome === 'removed')
    const staging = join(removal.stagedDirectory, '..')
    const header = await readFile(join(removal.stagedDirectory, 'header.json'))
    /** Puts a folder with this header, if any, beside the deleted replay. */
    const putFolder = async (
      name: string,
      headerText?: string | Buffer,
    ): Promise<void> => {
      await mkdir(join(staging, name))
      if (headerText !== undefined)
        await writeFile(join(staging, name, 'header.json'), headerText)
    }
    const { studyId } = replay.header
    await putFolder('my notes')
    // The learner put one back under its study id alone, as its profile folder names it.
    await putFolder(studyId, header)
    // Shaped like a removal's name, with no header of a history in it.
    await putFolder(`${'0'.repeat(36)}_${'0'.repeat(36)}.${'0'.repeat(36)}`)
    await putFolder(`${studyId}.${randomUUID()}`)
    await putFolder(`${studyId}.${randomUUID()}`, '{"note":"mine"}')
    // The header of this very history, under an ending no removal gives.
    await putFolder(`${studyId}.${'0'.repeat(36)}`, header)
    // The header of another history, and of another workspace.
    await putFolder(`${randomUUID()}_${randomUUID()}.${randomUUID()}`, header)
    await putFolder(
      `${studyId}.${randomUUID()}`,
      JSON.stringify({ studyId, workspaceKey: 'f'.repeat(64) }),
    )

    // Act
    const named = await repositoryOf(harness).stagedRemovals()
    await rename(staging, `${staging}.moved`)
    const withoutStagingFolder = await repositoryOf(harness).stagedRemovals()

    // Assert
    assert.deepEqual(named, [removal.stagedDirectory])
    assert.deepEqual(withoutStagingFolder, [])
  } finally {
    await harness.close()
  }
})
