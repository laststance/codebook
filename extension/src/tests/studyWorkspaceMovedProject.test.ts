import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

import { LearningLibrary } from '../learningLibrary'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { workspaceHarness } from './studyWorkspaceHarness'
import { defer } from './utils/defer'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { lastView, saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

/** Opens a project in the harness's window, and puts a library of an older version beside its own: it holds a replay of a folder that is gone, which the editor remembers, and cites a file of the opened one. @returns The opened folder, the one that is gone and its library. */
async function openMovedProject(
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
): Promise<{ shop: string; gone: string; library: string }> {
  const shop = join(harness.directory, 'shop'),
    gone = join(harness.directory, 'old', 'shop'),
    library = join(harness.directory, 'storage', 'learning', sha256(gone)),
    remembered = join(harness.directory, 'workspaceStorage', 'earlier-window')
  await mkdir(shop)
  await writeFile(join(shop, 'cart.js'), 'total\n')
  await mkdir(library, { recursive: true })
  await writeFile(join(library, 'a_b.study.v3.json'), '{}')
  await mkdir(remembered, { recursive: true })
  await writeFile(
    join(remembered, 'workspace.json'),
    JSON.stringify({ folder: pathToFileURL(gone).href }),
  )
  await writeFile(
    join(library, 'cart.book.v2.json'),
    JSON.stringify([{ path: 'cart.js', hash: sha256('total\n') }]),
  )
  harness.openFolder(shop)
  return { shop, gone, library }
}

/** Reads where the folder stood that used a library last. */
const notedPathOf = async (library: string): Promise<unknown> =>
  JSON.parse(await readFile(join(library, 'project.json'), 'utf8')).folders.at(
    -1,
  ).path

// Protects: the whole way of a learner who renames a project: the list, the replay and the place they left it at.
test('a replay saved before the project was renamed is listed and opens where the learner left it', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const shop = join(harness.directory, 'shop'),
      store = join(harness.directory, 'store')
    await mkdir(shop)
    harness.openFolder(shop)
    await harness.reader.attach(harness.service)
    const histories = harness.service.nodeHistoryStore!
    const history = await saveTwoStopNodeHistory(histories)
    await histories.saveReaderPosition(history.studyId, 4)
    await harness.reader.retire(harness.service)
    await harness.reader.dispose()
    await rename(shop, store)

    // Act: the learner opens the folder under its new name.
    harness.openFolder(store)
    const renamed = harness.createReader()
    await renamed.attach(harness.service)
    const { replays, moved } = await renamed.savedReplays.list('disk')
    const refusal = await renamed.savedReplays.open(
      `node-test:${history.studyId}`,
    )
    await waitUntil(
      () => lastView(harness)?.nodeHistoryPosition?.sequence === 4,
      'the saved position',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.deepEqual(
      replays.map(({ studyId }) => studyId),
      [history.studyId],
    )
    assert.equal(moved, undefined)
    assert.equal(refusal, undefined)
    await renamed.retire(harness.service)
    await renamed.dispose()
  } finally {
    await harness.close()
  }
})

// Protects: a learner reading that nothing is saved about replays that lie in the library of the folder they had.
test('an empty library asks about the replays of a folder that is gone, and gives them to this folder at Show them here', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const { shop, gone, library } = await openMovedProject(harness)

    // Act
    const { replays, moved } = await harness.reader.savedReplays.list('disk')
    const drawnAgain = await harness.reader.savedReplays.list('memory')
    const refusal = await harness.reader.savedReplays.showMoved(moved!.key)
    const reloaded = harness.createReader()
    const storage = await reloaded.learningStorage()
    await reloaded.dispose()

    // Assert
    assert.deepEqual(replays, [])
    assert.equal(moved?.name, 'shop')
    assert.equal(moved?.place, gone)
    assert.equal(moved?.reason, 'folder-gone')
    assert.deepEqual(drawnAgain.moved, moved)
    assert.equal(refusal, undefined)
    assert.equal(storage.workspaceKey, sha256(gone))
    assert.equal(await notedPathOf(library), await realpath(shop))
  } finally {
    await harness.close()
  }
})

// Protects: a replay that was saved in this folder since the question was shown disappearing from the list.
test('Show them here changes nothing once a replay was saved in this project', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const { gone, library } = await openMovedProject(harness)
    const { moved } = await harness.reader.savedReplays.list('disk')
    await harness.reader.attach(harness.service)
    await saveTwoStopNodeHistory(harness.service.nodeHistoryStore!)

    // Act
    const refusal = await harness.reader.savedReplays.showMoved(moved!.key)

    // Assert
    assert.equal(
      refusal,
      'The Learning Library changed meanwhile, so nothing was done. Look at it again.',
    )
    assert.equal(await notedPathOf(library), gone)
  } finally {
    await harness.close()
  }
})

// Protects: the reload ending a run whose replay is then saved where no window looks.
test('Show them here waits until the run in this window is stopped', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const { gone, library } = await openMovedProject(harness)
    const { moved } = await harness.reader.savedReplays.list('disk')
    await harness.reader.attach(harness.service)
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })

    // Act
    const refusal = await harness.reader.savedReplays.showMoved(moved!.key)

    // Assert
    assert.equal(
      refusal,
      'Stop the run in this window first. Its replay would not be listed after the reload.',
    )
    assert.equal(await notedPathOf(library), gone)
  } finally {
    await harness.close()
  }
})

// Protects: a find of a slow search never reaching the learner, whose list was drawn without it.
test('a find that comes late draws the list again', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    await openMovedProject(harness)
    await harness.reader.savedReplays.list('disk')
    let tellLateFind = (): void => assert.fail('nobody waits for the find')
    context.mock.method(
      harness.reader['projectLibrary']!,
      'movedProject',
      async (onLateFind: () => void) => {
        tellLateFind = onLateFind
        return undefined
      },
    )
    await harness.reader.savedReplays.list('disk')
    const toldBefore = harness.savedReplaysChanges.length

    // Act
    tellLateFind()

    // Assert
    assert.deepEqual(harness.savedReplaysChanges.slice(toldBefore), ['rows'])
  } finally {
    await harness.close()
  }
})

// Protects: a question about another folder's replays standing where the learner has to read that their own could not be read.
test('nothing is asked while a part of the storage cannot be read', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    await openMovedProject(harness)
    await harness.reader.savedReplays.list('disk')
    context.mock.method(harness.reader['library']!, 'list', async () => {
      throw new Error('EIO: i/o error, scandir')
    })

    // Act
    const { moved, failure } = await harness.reader.savedReplays.list('disk')

    // Assert
    assert.equal(moved, undefined)
    assert.equal(typeof failure, 'string')
  } finally {
    await harness.close()
  }
})

// Protects: an answer that the disk did not take passing for one that is kept.
test('an answer that cannot be written says so', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    await openMovedProject(harness)
    const { moved } = await harness.reader.savedReplays.list('disk')
    for (const answer of ['showHere', 'refuse'] as const)
      context.mock.method(
        harness.reader['projectLibrary']!,
        answer,
        async () => {
          throw new Error('ENOSPC: no space left on device, write')
        },
      )

    // Act
    const shown = await harness.reader.savedReplays.showMoved(moved!.key),
      refused = await harness.reader.savedReplays.refuseMoved(moved!.key)

    // Assert
    assert.equal(
      shown,
      'Codebook could not show them here: ENOSPC: no space left on device, write. Nothing was changed.',
    )
    assert.equal(
      refused,
      'Codebook could not keep your answer: ENOSPC: no space left on device, write.',
    )
  } finally {
    await harness.close()
  }
})

// Protects: a window that is closed at once losing the note by which a rename is found.
test('closing the window waits until its folder is noted', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    await openMovedProject(harness)
    const closing = harness.createReader()
    await closing.learningStorage()
    const note = defer<void>()
    Object.defineProperty(closing['projectLibrary'], 'noted', {
      value: note.promise,
    })

    // Act
    let isClosed = false
    const closed = closing.dispose().then(() => (isClosed = true))
    await delay(50)
    const isClosedBefore = isClosed
    note.resolve()
    await closed

    // Assert
    assert.equal(isClosedBefore, false)
  } finally {
    await harness.close()
  }
})

/** Starts a browser run as the chat does. @returns What the chat reads when the start is refused. */
function startRun(
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
): string | undefined {
  try {
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    return undefined
  } catch (error) {
    return (error as Error).message
  }
}

// Protects: a run that a chat starts while the learner's answer is written: the reload ends it, and its replay lies in a library that no window opens.
test('from Show them here until the reload no run starts, and one starts again when nothing was changed', async (context) => {
  const refusal =
    'This window has to reload before a run can start: it was told to list replays that another folder used. Nothing was started.'
  for (const [outcome, afterwards] of [
    ['done', refusal],
    ['not-asked', undefined],
  ] as const) {
    // Arrange
    const harness = await workspaceHarness(false)
    try {
      await openMovedProject(harness)
      const { moved } = await harness.reader.savedReplays.list('disk')
      await harness.reader.attach(harness.service)
      const answer = defer<typeof outcome>()
      context.mock.method(
        harness.reader['projectLibrary']!,
        'showHere',
        () => answer.promise,
      )

      // Act
      const showing = harness.reader.savedReplays.showMoved(moved!.key)
      const meanwhile = startRun(harness)
      answer.resolve(outcome)
      await showing
      const later = startRun(harness)

      // Assert
      assert.equal(meanwhile, refusal, outcome)
      assert.equal(later, afterwards, outcome)
    } finally {
      await harness.close()
    }
  }
})

const WAITS_FOR_SAVE =
  'A replay of this window is not saved yet, and the reload would lose it. Press Retry storage / refresh in the Study pane, then try again.'

// Protects: the replay of a run that is over and could not be written yet: it is in the memory of this window alone, and the reload loses it.
test('Show them here waits until the replay of a stopped run is saved, also after the server of its chat ended and in the next reader of the window', async (context) => {
  // Arrange: the disk takes no study when the run stops.
  const saveStudy = LearningLibrary.prototype.saveStudy
  let isDiskFull = true
  context.mock.method(
    LearningLibrary.prototype,
    'saveStudy',
    function (
      this: LearningLibrary,
      study: Parameters<LearningLibrary['saveStudy']>[0],
    ) {
      return isDiskFull
        ? Promise.reject(new Error('ENOSPC: no space left on device, write'))
        : saveStudy.call(this, study)
    },
  )
  const harness = await workspaceHarness(true, true)
  const key = 'e'.repeat(64)
  try {
    startRun(harness)
    await [...harness.service.records.values()][0]!.preparation
    await harness.reader.action('stop')

    // Act
    const unsaved = [await harness.reader.savedReplays.showMoved(key)]
    await harness.reader.retire(harness.service).catch(() => undefined)
    unsaved.push(await harness.reader.savedReplays.showMoved(key))
    // The next reader has another folder open, so the replay is not of its library.
    await mkdir(join(harness.directory, 'another'))
    harness.openFolder(join(harness.directory, 'another'))
    const next = harness.createReader(
      undefined,
      harness.reader.releaseUnsavedStudies(),
    )
    await next.learningStorage()
    unsaved.push(await next.savedReplays.showMoved(key))
    const handedBack = next.releaseUnsavedStudies()
    await next.dispose()

    // Assert
    assert.deepEqual(unsaved, [WAITS_FOR_SAVE, WAITS_FOR_SAVE, WAITS_FOR_SAVE])
    assert.equal(handedBack.length, 1)
  } finally {
    isDiskFull = false
    await harness.close()
  }
})

// Protects: the same in the moment between the end of a run and the first write of its replay.
test('Show them here waits for the replay of a run that stopped just now', async () => {
  // Arrange
  const harness = await workspaceHarness(true, true)
  const key = 'e'.repeat(64)
  try {
    startRun(harness)
    const record = [...harness.service.records.values()][0]!
    await record.preparation
    await harness.service.stop({
      instanceId: harness.service.instanceId,
      runId: record.id,
    })

    // Act
    const justStopped = await harness.reader.savedReplays.showMoved(key)
    await harness.reader.action('retry')
    const onceSaved = await harness.reader.savedReplays.showMoved(key)

    // Assert: then its replay stands in the list, and there is no question any more.
    assert.equal(justStopped, WAITS_FOR_SAVE)
    assert.equal(
      onceSaved,
      'The Learning Library changed meanwhile, so nothing was done. Look at it again.',
    )
  } finally {
    await harness.close()
  }
})

// Protects: an answer that seems to do nothing, or the sentence about a run where there is none.
test('an answer that was not taken says why', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    await openMovedProject(harness)
    const { moved } = await harness.reader.savedReplays.list('disk')
    const { savedReplays } = harness.reader
    for (const [outcome, sentence] of [
      [
        'not-asked',
        'The Learning Library changed meanwhile, so nothing was done. Look at it again.',
      ],
      [
        'unchecked',
        'Codebook could not check in time whether the old folder is still gone, so nothing was done. Try again.',
      ],
      [
        'unreadable',
        'Codebook can no longer read which folder these replays belong to, so nothing was done. Try again.',
      ],
    ] as const) {
      for (const answer of ['showHere', 'refuse'] as const)
        context.mock.method(
          harness.reader['projectLibrary']!,
          answer,
          async () => outcome,
        )

      // Act
      const shown = await savedReplays.showMoved(moved!.key),
        refused = await savedReplays.refuseMoved(moved!.key)

      // Assert
      assert.deepEqual([shown, refused], [sentence, sentence], outcome)
    }
  } finally {
    await harness.close()
  }
})

// Protects: articles that a chat wrote for one project going into the library of another one, after the learner changed the folder of the window.
test('the learning of a folder that the window has not open is refused', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const { shop } = await openMovedProject(harness)
    const root = await realpath(shop)

    // Act
    const opened = await harness.reader.learningStorage(root)
    const another = harness.reader.learningStorage(join(root, '..', 'another'))

    // Assert
    assert.equal(opened.workspaceKey, sha256(root))
    await assert.rejects(another, {
      message: 'Repository workspace changed during initialization.',
    })
  } finally {
    await harness.close()
  }
})
