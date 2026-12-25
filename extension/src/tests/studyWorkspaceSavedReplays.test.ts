import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { formatSavedTime } from '../utils/formatSavedTime'
import { hashSteps } from '../utils/stepUnderstanding'

import {
  readerSeams,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { runScriptHistory } from './utils/nodeScriptHistoryFixture'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import {
  explainFirstStop,
  lastView,
  saveTwoStopNodeHistory,
} from './utils/twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/**
 * Saves a browser study under a run of its own; with `learning` it holds the chat's title and question.
 * @returns The saved study.
 * @example const study = await saveStudy(library, '2026-09-20T00:00:01.000Z', { title: 'Adding an invoice', question: 'How is an invoice added?' })
 */
async function saveStudy(
  library: LearningLibrary,
  savedAt: string,
  learning?: { title: string; question: string },
): Promise<ConfiguredStudy> {
  const study = createConfiguredStudy(),
    runId = randomUUID()
  for (const observation of study.observations)
    observation.snapshotUri = observation.snapshotUri.replace(
      study.runId,
      runId,
    )
  study.workspaceKey = library.workspaceKey
  study.runId = runId
  study.id = `${study.instanceId}_${runId}`
  study.savedAt = savedAt
  // A saved summary belongs to an explanation of a stop.
  const explanation = study.observations[0]!.interpretations[0]!
  if (learning)
    study.learningSummary = {
      explanationId: explanation.id,
      createdAt: explanation.createdAt,
      content: {
        ...learning,
        summary: 'The button sends the form to the server.',
        participants: [{ id: 'page', label: 'Page' }],
        steps: ['open', 'send'].map((id) => ({
          id,
          from: 'page',
          to: 'page',
          label: `Step ${id}`,
          explanation: 'Read from the source.',
          evidence: 'unknown' as const,
        })),
      },
    }
  await library.saveStudy(study)
  return study
}

/** Gives a saved study a recording; its folder alone says so to a list. @example await addRecording(library, study.id) */
async function addRecording(
  library: LearningLibrary,
  studyId: string,
): Promise<void> {
  await mkdir(join(library.directory, 'recordings.v2', studyId), {
    recursive: true,
  })
}

/** The names a list shows once every saved file that holds one was read. */
async function namedRows(harness: Harness) {
  await harness.reader.savedReplays.list('disk')
  return (await harness.reader.savedReplays.listNamed()).replays
}

// Protects: a learner who comes back to rows that all read alike ("Repository browser study", "Test replay") and cannot tell which one they are looking for.
test('the Learning Library names every saved replay by its title, its question or what it ran, the newest first', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const library = await harness.reader.learningStorage()
    const titled = await saveStudy(library, '2026-12-01T00:00:00.000Z', {
      title: 'Adding an invoice',
      question: 'How is an invoice added?',
    })
    const untitled = await saveStudy(library, '2026-11-20T00:00:00.000Z')
    const store = harness.service.nodeHistoryStore!
    const plainTest = await saveTwoStopNodeHistory(store, [
      'theme',
      'switches to dark',
    ])
    const explainedTest = await saveTwoStopNodeHistory(store)
    await explainFirstStop(harness, explainedTest)
    const { studyId: scriptId } = await runScriptHistory(
      context,
      { declaredStops: 1, hits: [0] },
      harness.reader['nodeHistoryRepository'],
    )

    // Act
    const rows = await namedRows(harness)

    // Assert
    const labels = Object.fromEntries(
      rows.map(({ key, label, kind }) => [key, `${label} | ${kind}`]),
    )
    assert.deepEqual(labels, {
      [`browser:${titled.id}`]: 'Adding an invoice | Browser replay',
      [`browser:${untitled.id}`]: 'Theme | Browser replay',
      [`node-test:${plainTest.studyId}`]:
        'theme › switches to dark | Test replay',
      [`node-test:${explainedTest.studyId}`]: 'Theme switch | Test replay',
      [`node-script:${scriptId}`]:
        'What does the seed script do? | Script replay',
    })
    const times = rows.map(({ savedAt }) => savedAt)
    assert.deepEqual(times, times.toSorted().toReversed())
  } finally {
    await harness.close()
  }
})

// Protects: one broken or foreign file emptying the list, or passing for a replay that opens.
test('a study that cannot be opened stays in the list with its reason, and the others keep theirs', async () => {
  // Arrange: a study of an early Codebook, one of a newer Codebook, one whose archive was damaged, and a sound one.
  const harness = await workspaceHarness()
  try {
    const library = await harness.reader.learningStorage()
    const sound = await saveStudy(library, '2026-12-01T00:00:00.000Z', {
      title: 'Adding an invoice',
      question: 'How is an invoice added?',
    })
    await addRecording(library, sound.id)
    const damaged = await saveStudy(library, '2026-11-01T00:00:00.000Z')
    const files = await readdir(library.directory)
    const damagedArchive = files.find(
      (name) =>
        name.startsWith(damaged.id) && /\.study\.v\d+\.json$/.test(name),
    )!
    await writeFile(join(library.directory, damagedArchive), '{"broken":')
    const earlyId = `${randomUUID()}_${randomUUID()}`,
      newerId = `${randomUUID()}_${randomUUID()}`
    await writeFile(join(library.directory, `${earlyId}.study.v2.json`), '{}')
    await writeFile(join(library.directory, `${newerId}.study.v99.json`), '{}')

    // Act
    const rows = await namedRows(harness)
    const answers = {
      early: await harness.reader.savedReplays.open(`browser:${earlyId}`),
      newer: await harness.reader.savedReplays.open(`browser:${newerId}`),
      damaged: await harness.reader.savedReplays.open(`browser:${damaged.id}`),
    }

    // Assert
    const byKey = new Map(rows.map((row) => [row.key, row]))
    const shown = (id: string) => {
      const row = byKey.get(`browser:${id}`)
      return row && { label: row.label, state: row.state }
    }
    assert.deepEqual(shown(sound.id), {
      label: 'Adding an invoice',
      state: 'openable',
    })
    assert.deepEqual(shown(damaged.id), {
      label: 'Browser replay',
      state: 'unopenable',
    })
    assert.deepEqual(shown(earlyId), {
      label: 'Unsupported historical format; original file preserved',
      state: 'unopenable',
    })
    assert.deepEqual(shown(newerId), {
      label: 'Saved by a newer Codebook; kept as it is',
      state: 'unopenable',
    })
    assert.equal(
      answers.early,
      'This saved study cannot be opened. It can still be deleted.',
    )
    assert.match(answers.newer ?? '', /saved in format 99 by a newer Codebook/)
    assert.equal(
      answers.damaged,
      "This saved study's catalog checkpoint is missing or out of date. Repair it, or delete the study.",
    )
    // Nothing opened for any of them.
    assert.equal(harness.reader.inspect().opened, false)
  } finally {
    await harness.close()
  }
})

// Protects: a study whose catalog file is out of date staying closed to the learner although its archive is sound.
test('repairing a study from the library makes it open again', async () => {
  // Arrange: the archive was written again without its catalog file, as after a crash between the two.
  const harness = await workspaceHarness()
  try {
    const library = await harness.reader.learningStorage()
    const study = await saveStudy(library, '2026-12-01T00:00:00.000Z', {
      title: 'Adding an invoice',
      question: 'How is an invoice added?',
    })
    await addRecording(library, study.id)
    const catalogFile = (await readdir(library.directory)).find(
      (name) => name.startsWith(study.id) && name.includes('.study.meta.'),
    )!
    await rm(join(library.directory, catalogFile))
    const [before] = await namedRows(harness)

    // Act
    await harness.reader.savedReplays.repair()

    // Assert
    const { replays } = await harness.reader.savedReplays.list('memory')
    assert.deepEqual(
      [before, ...replays].map((row) => [
        row?.label,
        row?.state,
        row?.isRepairable,
      ]),
      [
        ['Adding an invoice', 'unopenable', true],
        ['Adding an invoice', 'openable', false],
      ],
    )
  } finally {
    await harness.close()
  }
})

// Protects: one click in the library reaching the browser replay itself, not the study's Live tab with a still picture.
test('opening a browser study from the library shows its recording', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.close()

    // Act
    const refusal = await harness.reader.savedReplays.open(
      `browser:${harness.studyId}`,
    )
    await harness.controller.settle()

    // Assert
    assert.equal(refusal, undefined)
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.equal(harness.reader.inspect().view!.contentTab, 'recording')
  } finally {
    await harness.close()
  }
})

// Protects: a test replay of an earlier window opening in one step at the moment the learner left it.
test('opening a test replay from the library shows it at its saved position', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveTwoStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 4)

    // Act
    const refusal = await harness.reader.savedReplays.open(
      `node-test:${history.studyId}`,
    )
    await waitUntil(
      () => lastView(harness)?.nodeHistoryPosition?.sequence === 4,
      'the saved position',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(refusal, undefined)
    assert.equal(
      lastView(harness)?.nodeHistory?.header.studyId,
      history.studyId,
    )
  } finally {
    await harness.close()
  }
})

// Protects: a replay another window saved that never shows here, or that shows and then does not open.
test('a study another window saved shows at the next read of the storage, and one it deleted is told as gone', async () => {
  // Arrange: another window of the same project shares the learning folder.
  const harness = await workspaceHarness()
  try {
    const library = await harness.reader.learningStorage()
    await harness.reader.savedReplays.list('disk')
    const otherWindow = new LearningLibrary(
      library.directory,
      library.workspaceKey,
    )
    const study = await saveStudy(otherWindow, '2026-12-01T00:00:00.000Z', {
      title: 'Signing in',
      question: 'How does signing in work?',
    })

    // Act
    const before = await harness.reader.savedReplays.list('memory')
    const after = await namedRows(harness)
    for (const name of await readdir(library.directory))
      if (name.startsWith(study.id))
        // not cleanup: another window deletes the replay this one still lists
        await rm(join(library.directory, name), { recursive: true })
    const answer = await harness.reader.savedReplays.open(`browser:${study.id}`)

    // Assert
    assert.deepEqual(before.replays, [])
    assert.deepEqual(
      after.map(({ label }) => label),
      ['Signing in'],
    )
    assert.equal(
      answer,
      'This saved replay is no longer in the Learning Library. It was deleted, or its files were moved.',
    )
  } finally {
    await harness.close()
  }
})

// Protects: a storage that cannot be read passing for an empty library, taking the readable replays with it, or keeping its error after it recovered.
test('a storage failure is named beside the replays that could be read, and goes once the storage reads again', async (context: TestContext) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    await harness.reader.learningStorage()
    const history = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
      ['switches to dark'],
    )
    const broken = context.mock.method(
      LearningLibrary.prototype,
      'list',
      async () => {
        throw Object.assign(
          new Error("EACCES: permission denied, scandir '/private/learning'"),
          { code: 'EACCES' },
        )
      },
    )

    // Act
    const failed = await harness.reader.savedReplays.list('disk')
    broken.mock.restore()
    // The learner presses Retry storage / refresh in the Study pane; the library view then asks for the rows it made.
    await harness.reader.action('retry')
    const recovered = await harness.reader.savedReplays.list('memory')

    // Assert
    assert.equal(
      failed.failure,
      'This account may not read the folder that holds them. Allow it to read the folder again, then retry. Output › Codebook has the details.',
    )
    assert.deepEqual(
      failed.replays.map(({ studyId }) => studyId),
      [history.studyId],
    )
    assert.equal(recovered.failure, undefined)
    assert.deepEqual(
      recovered.replays.map(({ label }) => label),
      ['switches to dark'],
    )
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Protects: deleting from the library without the usual question, or a deleted study that stays listed.
test('deleting a study from the library asks the usual question by the study’s label and takes it off the list', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const library = await harness.reader.learningStorage()
    const study = await saveStudy(library, '2026-12-01T00:00:00.000Z', {
      title: 'Adding an invoice',
      question: 'How is an invoice added?',
    })
    await namedRows(harness)

    // Act
    const cancelled = await harness.reader.savedReplays.remove(
      `browser:${study.id}`,
    )
    const listedAfterCancel = await harness.reader.savedReplays.list('memory')
    harness.answerWarningDialogs(async ([confirm]) => confirm)
    const removed = await harness.reader.savedReplays.remove(
      `browser:${study.id}`,
    )

    // Assert
    assert.equal(cancelled, undefined)
    assert.equal(listedAfterCancel.replays.length, 1)
    const dialog = harness.warningDialogs[0]
    assert.match(dialog?.title ?? '', /^Move this saved study to the /)
    assert.match(
      JSON.stringify(dialog?.options),
      /Adding an invoice · Repository browser study · /,
    )
    assert.equal(removed?.status, 'moved')
    assert.match(removed?.text ?? '', /The library now holds 0 of 64/)
    const { replays } = await harness.reader.savedReplays.list('memory')
    assert.deepEqual(replays, [])
  } finally {
    await harness.close()
  }
})

// Protects: the hover text of a browser replay leaving out what the learner asked, or counting success as understanding.
test('the hover text of a browser replay holds the whole question, the result and the steps the learner marked', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const library = await harness.reader.learningStorage()
    const savedAt = '2026-12-01T00:00:00.000Z'
    const study = await saveStudy(library, savedAt, {
      title: 'Adding an invoice',
      question: 'How is an invoice added?\nStart at the button.',
    })
    await namedRows(harness)

    // Act
    const text = await harness.reader.savedReplays.details(
      `browser:${study.id}`,
    )

    // Assert
    assert.deepEqual(text?.split('\n'), [
      'How is an invoice added?',
      'Start at the button.',
      '',
      `Browser replay · ${study.finalOutcome} · no recording`,
      `${study.observations.filter(({ interpretations }) => interpretations.length).length} of ${study.observations.length} stops explained`,
      'Not marked as understood yet',
      `Saved ${formatSavedTime(savedAt)}`,
    ])
  } finally {
    await harness.close()
  }
})

// Protects: the learner's own mark missing from the hover text of a test replay, and the view keeping the old text.
test('marking a test replay as understood reaches its hover text and tells the library', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
      ['switches to dark'],
    )
    // The reader's own refresh tells the library of rows, also after the learner's mark.
    readerSeams(harness).stopOwnTimer()
    await harness.reader.savedReplays.open(`node-test:${history.studyId}`)
    await waitUntil(
      () => lastView(harness)?.nodeHistory?.header.studyId === history.studyId,
      'the test replay',
      READER_RESULT_BOUND_MS,
    )
    const before = await harness.reader.savedReplays.details(
      `node-test:${history.studyId}`,
    )

    // Act
    await readerSeams(harness).receive(
      {
        type: 'node-history-understanding',
        revision: lastView(harness)!.revision,
        studyId: history.studyId,
        understood: true,
      },
      'context',
    )
    const after = await harness.reader.savedReplays.details(
      `node-test:${history.studyId}`,
    )

    // Assert
    assert.deepEqual(before?.split('\n').slice(0, 4), [
      'switches to dark',
      '',
      'Test replay · Test passed · exit code 0 · capture complete · 0 of 2 stops explained',
      'Not marked as understood yet',
    ])
    assert.equal(after?.split('\n')[3], 'You marked this replay as understood')
    assert.equal(harness.savedReplaysChanges.at(-1), 'understanding')
  } finally {
    await harness.close()
  }
})

// Protects: the steps the learner marked one by one missing from the hover text.
test('the hover text of a test replay counts the steps the learner marked', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveTwoStopNodeHistory(store)
    await explainFirstStop(harness, history)
    const material = await store.readLearningMaterial(history.studyId)
    const steps = hashSteps(material!.content.steps)
    await store.saveStepUnderstanding(
      history.studyId,
      { ...steps[0]!, understood: true, at: '2026-12-23T05:20:00.000Z' },
      steps,
    )
    await namedRows(harness)

    // Act
    const text = await harness.reader.savedReplays.details(
      `node-test:${history.studyId}`,
    )

    // Assert
    assert.deepEqual(text?.split('\n').slice(0, 4), [
      'Where does the test switch the theme?',
      '',
      'Test replay · Test passed · exit code 0 · capture complete · 1 of 2 stops explained',
      'You marked 1 of 2 steps as understood',
    ])
  } finally {
    await harness.close()
  }
})

// Protects: a list that follows a save only after a manual refresh.
test('a listing of the Study reader tells the library that its rows may have changed', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const library = await harness.reader.learningStorage()
    await saveStudy(library, '2026-12-01T00:00:00.000Z')
    const toldBefore = harness.savedReplaysChanges.length

    // Act
    await harness.reader.action('retry')

    // Assert
    assert.equal(harness.savedReplaysChanges.length > toldBefore, true)
    assert.equal(
      harness.savedReplaysChanges.slice(toldBefore).includes('rows'),
      true,
    )
  } finally {
    await harness.close()
  }
})

// Protects: the Saved studies dropdown and the library naming one study in two ways.
test('the Saved studies list names a browser study and a test replay by the label of the library', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const library = await harness.reader.learningStorage()
    const study = await saveStudy(library, '2026-12-01T00:00:00.000Z', {
      title: 'Adding an invoice',
      question: 'How is an invoice added?',
    })
    const history = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
      ['switches to dark'],
    )
    // Retry storage / refresh lists the study this fixture wrote beside the reader.
    await harness.reader.action('retry')
    await harness.reader.open()

    // Act: the pane's page has loaded.
    await readerSeams(harness).receive({ type: 'ready' }, 'context')
    await waitUntil(
      () =>
        lastView(harness)?.studies.some(
          ({ label }) => label === 'Adding an invoice',
        ) === true,
      'the name of the browser study',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    const labels = Object.fromEntries(
      lastView(harness)!.studies.map(({ id, label }) => [id, label]),
    )
    assert.equal(labels[study.id], 'Adding an invoice')
    assert.equal(labels[history.studyId], 'switches to dark')
  } finally {
    await harness.close()
  }
})

// Protects: a study coming back after the learner removed it by hand: a run without a recording leaves nothing by which the library could refuse to write it again, and the library had listed the storage without it before Retry storage / refresh looked for what had left.
test('a study removed by hand stays removed after the library read the storage and the learner pressed Retry storage / refresh', async () => {
  // Arrange: a stopped run of this window was saved without a recording, and the learner reads another study.
  const harness = await recordedReaderHarness()
  try {
    const library = await harness.reader.learningStorage()
    const other = await saveStudy(library, '2026-12-01T00:00:00.000Z')
    await harness.reader.action('retry')
    await readerSeams(harness).receive(
      {
        type: 'history',
        revision: harness.reader.inspect().view!.revision,
        studyId: other.id,
      },
      'context',
    )
    await waitUntil(
      () =>
        harness.reader.inspect().view!.model.selection.studyId === other.id &&
        !harness.reader.inspect().view!.loading,
      'the other study',
      READER_RESULT_BOUND_MS,
    )
    harness.record.recording = undefined
    for (const name of await readdir(library.directory))
      if (name.startsWith(harness.studyId))
        await rm(join(library.directory, name))
    // not cleanup: deletes the open replay's recording behind its reader
    await rm(join(library.directory, 'recordings.v2', harness.studyId), {
      recursive: true,
    })

    // Act
    await harness.reader.savedReplays.list('disk')
    await harness.reader.action('retry')

    // Assert
    assert.deepEqual(
      (await library.list()).map(({ id }) => id),
      [other.id],
    )
  } finally {
    await harness.close()
  }
})

// protects=a browser replay opened from the library starts at 0.00 s on an empty pane with "No application frame was received at this position." and no values, while every other replay starts at its first stop (seen natively).
test('a browser replay opened for the first time stands at its first stop with its picture, source and values', async () => {
  // Arrange: the picture came at 20 ms and the stop at 100 ms.
  const harness = await recordedReaderHarness(true, true)
  try {
    // Act
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)
    await harness.controller.settle()

    // Assert
    const view = harness.reader.inspect().view!
    assert.equal(view.recording?.presentedMs, 100)
    assert.equal(harness.displayedImage(), harness.png.toString('base64'))
    assert.equal(view.model.observation?.actionId, 'repository-click')
    assert.equal(harness.historicalDebuggers.length, 1)
  } finally {
    await harness.close()
  }
})

// protects=a replay the learner chose first opens over the one they chose last, because the storage answered the first choice later.
test('of two replays chosen one after the other the last one opens, also when the storage answers the first choice later', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const first = await saveTwoStopNodeHistory(store, ['first'])
    const last = await saveTwoStopNodeHistory(store, ['last'])
    harness.acknowledgeContext()
    readerSeams(harness).stopOwnTimer()
    const answers: (() => void)[] = []
    const listCatalog = harness.reader['listNodeHistoryCatalog'].bind(
      harness.reader,
    )
    harness.reader['listNodeHistoryCatalog'] = async (repository) => {
      await new Promise<void>((resolve) => answers.push(resolve))
      return listCatalog(repository)
    }

    // Act
    const openingFirst = harness.reader.savedReplays.open(
      `node-test:${first.studyId}`,
    )
    // Its read waits before the second choice, so that each answer belongs to a known one.
    await waitUntil(() => answers.length === 1, 'the first choice to read')
    const openingLast = harness.reader.savedReplays.open(
      `node-test:${last.studyId}`,
    )
    await waitUntil(() => answers.length === 2, 'the second choice to read')
    harness.reader['listNodeHistoryCatalog'] = listCatalog
    answers[1]!()
    await openingLast
    answers[0]!()
    await openingFirst

    // Assert
    assert.equal(
      harness.reader['selectedNodeHistory']?.header.studyId,
      last.studyId,
    )
  } finally {
    await harness.close()
  }
})

// protects=a browser replay whose id a test replay shares opens the test replay.
test('of a browser replay and a test replay with one id each opens from its own row', async () => {
  // Arrange
  const harness = await recordedReaderHarness()
  try {
    await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
      ['same id'],
      false,
      harness.studyId,
    )
    harness.acknowledgeContext()
    await harness.reader.close()

    // Act
    harness.controller.leave()
    await harness.reader['returnCurrentSelection']()
    await harness.reader.savedReplays.open(`node-test:${harness.studyId}`)
    const afterTestRow = {
      isBrowserReplay: harness.reader['browserReplayShown'](),
      testReplay: harness.reader['selectedNodeHistory']?.header.studyId,
    }
    await harness.reader.close()
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)
    await harness.controller.settle()

    // Assert
    assert.deepEqual(afterTestRow, {
      isBrowserReplay: false,
      testReplay: harness.studyId,
    })
    assert.equal(harness.reader['browserReplayShown'](), true)
    assert.equal(harness.reader['selectedNodeHistory'], undefined)
  } finally {
    await harness.close()
  }
})

// protects=a click on a study without a recording answers "Select another recording", and nothing says where its explanation can still be read.
test('a study that was saved without a recording reads as one that cannot be opened and names where its explanation is', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    const library = await harness.reader.learningStorage()
    await harness.reader.close()
    const [withRecording] = (await harness.reader.savedReplays.list('disk'))
      .replays
    for (const folder of await readdir(library.directory))
      if (folder.startsWith('recordings.'))
        // not cleanup: the recording is removed by hand, its study stays
        await rm(join(library.directory, folder, harness.studyId), {
          recursive: true,
          force: true,
        })

    // Act
    const [row] = (await harness.reader.savedReplays.list('disk')).replays
    const answer = await harness.reader.savedReplays.open(
      `browser:${harness.studyId}`,
    )

    // Assert
    assert.equal(withRecording?.state, 'openable')
    assert.deepEqual(
      [row?.state, row?.isRemovable, row?.isRepairable],
      ['unopenable', true, false],
    )
    assert.equal(
      answer,
      'This study was saved without a recording, so there is nothing to replay. To read its explanation, run Codebook: Open Study Workspace and choose it in Saved studies.',
    )
    assert.equal(harness.reader.inspect().opened, false)
  } finally {
    await harness.close()
  }
})

// protects=Repair Saved Study tells nothing while the Study pane, the only place of its error line, is closed.
test('a repair whose catalog file cannot be written tells the learner and leaves the cause in Output › Codebook', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const library = await harness.reader.learningStorage()
    const study = await saveStudy(library, '2026-12-01T00:00:00.000Z')
    const catalogFile = (await readdir(library.directory)).find(
      (name) => name.startsWith(study.id) && name.includes('.study.meta.'),
    )!
    await rm(join(library.directory, catalogFile))
    await harness.reader.savedReplays.list('disk')
    const logged: unknown[] = []
    harness.reader.diagnostics = {
      log: (entry) => logged.push(entry),
      show: () => undefined,
    }
    library.reconcile = async () => {
      throw new Error('EACCES: permission denied, open the catalog file')
    }

    // Act
    const answer = await harness.reader.savedReplays.repair(
      `browser:${study.id}`,
    )

    // Assert
    assert.equal(
      answer,
      'Codebook could not repair this study. Its files are unchanged. Output › Codebook names the cause; once it is gone, repair the study again.',
    )
    assert.deepEqual(logged, [
      {
        surface: 'library:repair',
        cause: 'Error: EACCES: permission denied, open the catalog file',
      },
    ])
  } finally {
    await harness.close()
  }
})

// protects=a learner without a Trash is told to delete the study, which this window cannot do.
test('in a window without a Trash the reason of a broken study names the removal by hand', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const library = await harness.reader.learningStorage()
    const study = await saveStudy(library, '2026-12-01T00:00:00.000Z')
    const catalogFile = (await readdir(library.directory)).find(
      (name) => name.startsWith(study.id) && name.includes('.study.meta.'),
    )!
    await rm(join(library.directory, catalogFile))
    harness.reader['studyRemovalAvailability'] = () => 'no-trash'

    // Act
    const answer = await harness.reader.savedReplays.open(`browser:${study.id}`)

    // Assert
    assert.equal(
      answer,
      "This saved study's catalog checkpoint is missing or out of date. Repair it, or remove its files by hand.",
    )
  } finally {
    await harness.close()
  }
})

// protects=a click on a broken row ends the replay the learner chose a moment before, without a word.
test('a click on a row that does not open leaves the replay that is still opening', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const saved = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    const library = await harness.reader.learningStorage()
    const newerId = `${randomUUID()}_${randomUUID()}`
    await writeFile(join(library.directory, `${newerId}.study.v99.json`), '{}')
    harness.acknowledgeContext()
    readerSeams(harness).stopOwnTimer()
    await harness.reader.savedReplays.list('disk')
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const refreshProgress = harness.reader['refreshProgress'].bind(
      harness.reader,
    )
    let hasEntered = false
    harness.reader['refreshProgress'] = async (...args): Promise<void> => {
      harness.reader['refreshProgress'] = refreshProgress
      hasEntered = true
      await held
      return refreshProgress(...args)
    }
    const opening = harness.reader.savedReplays.open(
      `node-test:${saved.studyId}`,
    )
    await waitUntil(() => hasEntered, 'the replay to arrange its panes')

    // Act
    const answer = await harness.reader.savedReplays.open(`browser:${newerId}`)
    release()
    await opening

    // Assert
    assert.match(answer ?? '', /saved in format 99 by a newer Codebook/)
    assert.equal(
      harness.reader['selectedNodeHistory']?.header.studyId,
      saved.studyId,
    )
  } finally {
    await harness.close()
  }
})
