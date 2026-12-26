import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test } from 'node:test'

import type { NodeHistoryRepository } from '../nodeHistoryRepository'
import { NODE_RECORDED_SOURCE_TEXT } from '../utils/describeNodeRecordedSource'
import { systemTrashName } from '../utils/systemTrashName'

import { workspaceHarness } from './studyWorkspaceHarness'
import {
  COUNT_SCRIPT,
  COUNT_SCRIPT_HASH,
  recordCountRun,
  recordSourcedRun,
  SECTIONS_SCRIPT,
} from './utils/bashScriptHarness'
import { scriptMaterialCiting } from './utils/nodeScriptHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import {
  moveTo,
  openServerReplay,
  repositoryOf,
  selectEvent,
  slotUri,
} from './utils/serverWorkspaceHarness'
import { shownApplicationView } from './utils/shownTestOutput'
import { lastView } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

/** Runs the script once, saves its history with the chat's explanation of both stops and the end, and removes the script. */
async function saveBashScriptReplay(
  repository: NodeHistoryRepository,
  workspace: string,
) {
  const studyId = await recordCountRun(repository, workspace)
  // not cleanup: the replay has to stand without the script it was recorded from.
  await rm(join(workspace, 'scripts'), { recursive: true })
  const { entries } = await repository.bashScriptHistories.read(studyId)
  const stops = entries.filter((entry) => entry.type === 'stop')
  const output = entries.find((entry) => entry.type === 'output')!
  const end = entries.find((entry) => entry.type === 'end')!
  await repository.bashScriptHistories.saveLearningMaterial(
    studyId,
    0,
    scriptMaterialCiting([
      ...stops.map(({ sequence }) => ({
        type: 'stop' as const,
        sequence,
        sourceHash: COUNT_SCRIPT_HASH,
      })),
      { type: 'end', sequence: end.sequence },
    ]),
  )
  return { studyId, stops, output, end }
}

// Protects: the learner opens a Bash replay from Saved studies and sees the recorded source, stack, values and output of one moment, and nothing stale between two stops.
test('a Bash script replay opens from Saved studies with its source, native debugger values and output, also after the script is gone, and runs nothing', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId, stops, output, end } = await saveBashScriptReplay(
      repositoryOf(harness),
      harness.directory,
    )
    let runs = 0
    harness.service.environment.createBashScriptRun = async () => {
      runs++
      throw new Error('a replay must not create a Bash script run')
    }
    const terminalsBefore = harness.createdTerminals.length
    await harness.reader.action('retry')
    const row = harness.reader
      .inspect()
      .view?.studies.find((entry) => entry.id === studyId)

    // Act
    await openServerReplay(harness, studyId)
    const atFirst = lastView(harness)
    const firstDebug = harness.historicalDebugPresentations.at(-1)
    const firstSource = harness.documentTextOf(slotUri(harness))
    await moveTo(
      harness,
      studyId,
      { direction: 'next', unit: 'stop' },
      stops[1]!.sequence,
    )
    const secondDebug = harness.historicalDebugPresentations.at(-1)
    await selectEvent(harness, studyId, output.sequence)
    const betweenStops = harness.documentTextOf(slotUri(harness))
    await selectEvent(harness, studyId, end.sequence)
    const atEnd = shownApplicationView(harness)
    await moveTo(
      harness,
      studyId,
      { direction: 'previous', unit: 'stop' },
      stops[1]!.sequence,
    )
    const againDebug = harness.historicalDebugPresentations.at(-1)

    // Assert
    assert.equal(row?.profile, 'bash-script')
    assert.equal(
      row?.outcome,
      'Seeding the store · Bash script replay · scripts/count → exit code 0 · 2 of 2 stops · Saved',
    )
    assert.equal(atFirst?.nodeReplayProfile, 'bash-script')
    assert.equal(
      atFirst?.nodeHistorySection?.status,
      'Script ended with exit code 0 · capture complete · 2 of 2 stops explained',
    )
    assert.equal(firstSource, COUNT_SCRIPT)
    assert.equal(
      firstDebug?.label,
      'Recorded Bash script stop 1 · scripts/count:5',
    )
    assert.deepEqual(
      firstDebug?.snapshot?.frames.map(({ name, line }) => [name, line]),
      [
        ['count_files', 5],
        ['main', 10],
      ],
    )
    assert.deepEqual(
      secondDebug?.snapshot?.frames[0]?.scopes[0]?.variables.map((index) => {
        const variable = secondDebug.snapshot!.variables[index]!
        return [variable.name, variable.value, variable.children.length]
      }),
      [
        ['folder', '"data"', 0],
        ['names', '(2)', 2],
        ['total', '"2"', 0],
      ],
    )
    assert.equal(
      secondDebug?.label,
      'Recorded Bash script stop 2 · scripts/count:8',
    )
    assert.equal(betweenStops, NODE_RECORDED_SOURCE_TEXT.bashScriptPlaceholder)
    assert.equal(atEnd?.response?.state, 'Script ended with exit code 0')
    assert.equal(atEnd?.response?.note, undefined)
    assert.deepEqual(againDebug?.snapshot, secondDebug?.snapshot)
    assert.equal(runs, 0)
    assert.equal(harness.createdTerminals.length, terminalsBefore)
  } finally {
    await harness.close()
  }
})

for (const host of ['Visual Studio Code', 'Cursor'])
  // Protects: a sourced Bash file without an extension and without a `#!` line stood without colors in the replay (Plain Text), while the live run showed it as Shell Script.
  test(`in ${host}, the recorded source of a Bash file without an extension or a #! line is Shell Script, until the learner picks another language for its tab`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      harness.useHostAppName(host)
      const repository = repositoryOf(harness)
      const studyId = await recordSourcedRun(repository, harness.directory)
      const { entries } = await repository.bashScriptHistories.read(studyId)
      const [, second] = entries.filter((entry) => entry.type === 'stop')
      const end = entries.find((entry) => entry.type === 'end')!

      // Act
      await openServerReplay(harness, studyId)
      const shownText = harness.documentTextOf(slotUri(harness))
      const tab = harness.openDocument(slotUri(harness))!
      const shownLanguage = tab.languageId
      await harness.editor.languages.setTextDocumentLanguage(tab, 'plaintext')
      // The tab holds other text at the end, so the way back shows the source anew.
      await selectEvent(harness, studyId, end.sequence)
      await moveTo(
        harness,
        studyId,
        { direction: 'previous', unit: 'stop' },
        second!.sequence,
      )
      const languageAfterChoice = tab.languageId

      // Assert
      assert.equal(shownText, SECTIONS_SCRIPT)
      assert.equal(shownLanguage, 'shellscript')
      assert.equal(languageAfterChoice, 'plaintext')
    } finally {
      await harness.close()
    }
  })

// Protects: colors are no reason to lose the moment: with the editor's Shell Script extension disabled, the replay must still show the source.
test('a Bash script replay shows its recorded source also in an editor that knows no Shell Script language', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    harness.editor.languages.setTextDocumentLanguage = async () => {
      throw new Error('Unknown language id: shellscript')
    }
    const studyId = await recordSourcedRun(
      repositoryOf(harness),
      harness.directory,
    )

    // Act
    await openServerReplay(harness, studyId)

    // Assert
    assert.equal(harness.documentTextOf(slotUri(harness)), SECTIONS_SCRIPT)
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Protects: Delete saved study works on a Bash script replay as on every other one, open or not.
test('an open Bash script replay can be moved to the Trash from Saved studies', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await saveBashScriptReplay(
      repositoryOf(harness),
      harness.directory,
    )
    await openServerReplay(harness, studyId)
    harness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act
    await harness.reader['receive'](
      {
        type: 'delete-study',
        revision: harness.reader.inspect().view!.revision,
        studyId,
        profile: 'bash-script',
      },
      'context',
    )
    const view = harness.reader.inspect().view

    // Assert
    assert.equal(harness.trashMoves.length, 1)
    assert.equal(
      view?.studyRemoval && 'text' in view.studyRemoval
        ? view.studyRemoval.text
        : undefined,
      `Bash script replay moved to the ${systemTrashName()}. The library now holds 0 of 64 saved studies.`,
    )
    assert.equal(view?.nodeHistory, undefined)
    assert.equal(
      view?.studies.some((entry) => entry.id === studyId),
      false,
    )
  } finally {
    await harness.close()
  }
})
