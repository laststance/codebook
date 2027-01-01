import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type {
  MovedReplays,
  SavedReplay,
  SavedReplayList,
  SavedReplays,
} from '../studyWorkspace/savedReplays'
import { formatSavedTime } from '../utils/formatSavedTime'
import {
  registerLearningLibrary,
  type LearningLibraryOptions,
} from '../utils/registerLearningLibrary'

import { createFakeLearningLibraryEditor } from './utils/fakeLearningLibraryEditor'

const SAVED_AT = '2026-12-23T05:20:00.000Z'
const SAVED_TIME = formatSavedTime(SAVED_AT)

const bookingReplay: SavedReplay = {
  key: 'browser:a_b',
  studyId: 'a_b',
  label: 'Adding a booking',
  question: 'How is a booking added, from the button to the database?',
  kind: 'Browser replay',
  savedAt: SAVED_AT,
  version: '1',
  state: 'openable',
  isRepairable: false,
  isRemovable: true,
}
const brokenReplay: SavedReplay = {
  ...bookingReplay,
  key: 'browser:broken',
  studyId: 'broken',
  label: 'Browser replay',
  state: 'unopenable',
  reason: 'Its catalog file is missing.',
  isRepairable: true,
}

/** Registers the library over fixed replays; `overrides` replaces what a test acts on. */
function openLibrary(
  context: TestContext,
  list: SavedReplayList,
  overrides: Partial<
    Pick<
      SavedReplays,
      'open' | 'remove' | 'list' | 'repair' | 'showMoved' | 'refuseMoved'
    >
  > = {},
) {
  const fake = createFakeLearningLibraryEditor()
  const opened: string[] = [],
    removed: string[] = []
  const savedReplays: Pick<
    SavedReplays,
    'list' | 'listNamed' | 'details' | 'open' | 'remove'
  > &
    Partial<Pick<SavedReplays, 'repair' | 'showMoved' | 'refuseMoved'>> = {
    list: async () => list,
    listNamed: async () => list,
    details: async () => undefined,
    open: async (key) => {
      opened.push(key)
      return undefined
    },
    remove: async (key) => {
      removed.push(key)
      return undefined
    },
    ...overrides,
  }
  const library = registerLearningLibrary({
    ...fake.options,
    // The library uses the five members above; the class holds private ones a literal cannot have.
    savedReplays: async () =>
      savedReplays as Awaited<
        ReturnType<LearningLibraryOptions['savedReplays']>
      >,
  })
  context.after(() => {
    for (const disposable of library.disposables) disposable.dispose()
  })
  return { fake, library, opened, removed }
}

// Protects: the Command Palette's way to the library.
test('Open Learning Library gives the view the focus', async (context) => {
  // Arrange
  const { fake } = openLibrary(context, { replays: [bookingReplay] })

  // Act
  await fake.run('codebook.openLearningLibrary')

  // Assert
  assert.deepEqual(fake.runCommands, ['codebook.learningLibrary.focus'])
})

// Protects: one click on a row reaching the replay, and a key the learner bound acting on the selected row.
test('a row opens its replay, and without a row the selected one opens', async (context) => {
  // Arrange
  const { fake, opened } = openLibrary(context, {
    replays: [bookingReplay, brokenReplay],
  })
  await waitUntil(() => fake.rows().length === 2, 'the rows', 2_000)

  // Act
  await fake.run('codebook.learningLibrary.openReplay', 'browser:a_b')
  await fake.run('codebook.learningLibrary.openReplay')
  fake.selection.push('browser:broken')
  await fake.run('codebook.learningLibrary.openReplay')

  // Assert: without a row and without a selection nothing opens.
  assert.deepEqual(opened, ['browser:a_b', 'browser:broken'])
  assert.deepEqual(fake.notices, [])
})

// Protects: a click on a broken study that seems to do nothing.
test('a click on a study that cannot be opened tells its reason', async (context) => {
  // Arrange
  const { fake } = openLibrary(
    context,
    { replays: [brokenReplay] },
    { open: async () => 'Its catalog file is missing.' },
  )

  // Act
  await fake.run('codebook.learningLibrary.openReplay', 'browser:broken')

  // Assert
  assert.deepEqual(fake.notices, [
    {
      severity: 'warning',
      message: 'Its catalog file is missing.',
      actions: [],
    },
  ])
})

// Protects: the outcome of a deletion staying unseen while the Study pane is closed.
test('a deleted study is told with the outcome sentence of the Study pane', async (context) => {
  // Arrange
  const { fake } = openLibrary(
    context,
    { replays: [bookingReplay] },
    {
      remove: async () => ({
        status: 'moved',
        text: 'Saved study moved to the Trash. The library now holds 1 of 64 saved studies.',
      }),
    },
  )

  // Act
  await fake.run('codebook.learningLibrary.deleteStudy', 'browser:a_b')

  // Assert
  assert.deepEqual(fake.notices, [
    {
      severity: 'information',
      message:
        'Saved study moved to the Trash. The library now holds 1 of 64 saved studies.',
      actions: [],
    },
  ])
})

// Protects: a cancelled deletion that is told as if something happened.
test('a cancelled deletion tells nothing', async (context) => {
  // Arrange
  const { fake, removed } = openLibrary(context, { replays: [bookingReplay] })

  // Act
  await fake.run('codebook.learningLibrary.deleteStudy', 'browser:a_b')

  // Assert
  assert.deepEqual(removed, ['browser:a_b'])
  assert.deepEqual(fake.notices, [])
})

// Protects: a WSL window, which has no Trash, naming files the learner cannot get at.
test('in a window without a Trash the notice copies the paths of the files to remove by hand', async (context) => {
  // Arrange
  const { fake } = openLibrary(
    context,
    { replays: [bookingReplay] },
    {
      remove: async () => ({
        status: 'refused',
        text: 'This window has no Trash.',
        files: ['/learning/a.json', '/learning/a.meta.json'],
      }),
    },
  )
  fake.answerNotices(() => 'Copy Paths')

  // Act
  await fake.run('codebook.learningLibrary.deleteStudy', 'browser:a_b')

  // Assert
  assert.deepEqual(fake.notices, [
    {
      severity: 'warning',
      message: 'This window has no Trash.',
      actions: ['Copy Paths'],
    },
  ])
  assert.deepEqual(fake.clipboard, ['/learning/a.json\n/learning/a.meta.json'])
})

// Protects: finding a replay by typing a word of the question, and a broken study that looks like one that opens.
test('Open Saved Replay offers the rows with the question or the reason below, and opens the chosen one', async (context) => {
  // Arrange
  const { fake, opened } = openLibrary(context, {
    replays: [bookingReplay, brokenReplay],
  })
  fake.answerQuickPicks((items) => items[0])

  // Act
  await fake.run('codebook.openSavedReplay')

  // Assert
  assert.deepEqual(
    fake.quickPicks[0]?.items.map(({ label, description, detail }) => ({
      label,
      description,
      detail,
    })),
    [
      {
        label: 'Adding a booking',
        description: `Browser replay · ${SAVED_TIME}`,
        detail: 'How is a booking added, from the button to the database?',
      },
      {
        label: 'Browser replay',
        description: `cannot be opened · ${SAVED_TIME}`,
        detail: 'Its catalog file is missing.',
      },
    ],
  )
  assert.deepEqual(opened, ['browser:a_b'])
})

// Protects: a dismissed Quick Pick that opens something all the same.
test('a dismissed Quick Pick opens nothing', async (context) => {
  // Arrange
  const { fake, opened } = openLibrary(context, { replays: [bookingReplay] })

  // Act
  await fake.run('codebook.openSavedReplay')

  // Assert
  assert.equal(fake.quickPicks.length, 1)
  assert.deepEqual(opened, [])
})

// Protects: a first-time learner looking at an empty box.
test('Open Saved Replay without a saved study says how to get one', async (context) => {
  // Arrange
  const { fake } = openLibrary(context, { replays: [] })

  // Act
  await fake.run('codebook.openSavedReplay')

  // Assert
  assert.deepEqual(fake.quickPicks, [])
  assert.deepEqual(fake.notices, [
    {
      severity: 'information',
      message:
        'No learning replay is saved in this project yet. Ask the chat about your code with /codebook ($codebook in Codex, /devin:codebook in Devin Local), then press Save learning replay in the status bar.',
      actions: [],
    },
  ])
})

const MOVED: MovedReplays = {
  key: 'e'.repeat(64),
  name: 'shop',
  place: '~/work/shop',
  reason: 'folder-gone',
}

// Protects: the Command Palette telling a learner who moved a project that nothing is saved, and their answer doing nothing.
test('Open Saved Replay asks about the replays of a folder that is gone and does what the learner answers', async (context) => {
  // Arrange
  const answers: string[] = []
  const { fake } = openLibrary(
    context,
    { replays: [], moved: MOVED },
    {
      showMoved: async (key) => {
        answers.push(`show ${key === MOVED.key}`)
        return undefined
      },
      refuseMoved: async (key) => {
        answers.push(`refuse ${key === MOVED.key}`)
        return undefined
      },
    },
  )

  // Act
  await fake.run('codebook.openSavedReplay')
  fake.answerNotices(() => 'No')
  await fake.run('codebook.openSavedReplay')
  fake.answerNotices(() => 'Show them here')
  await fake.run('codebook.openSavedReplay')

  // Assert: a closed notice answers nothing.
  assert.deepEqual(fake.notices[0], {
    severity: 'information',
    message:
      'Replays of shop are saved. They were last used in ~/work/shop, a folder that is no longer there, or on a disk that is not connected. Is this the same project? Show them here reloads this window.',
    actions: ['Show them here', 'No'],
  })
  assert.deepEqual(answers, ['refuse true', 'show true'])
  assert.deepEqual(fake.runCommands, [
    'codebook.refreshLearningLibrary',
    'workbench.action.reloadWindow',
  ])
})

// Protects: a window that reloads although nothing was changed, and a press that seems to do nothing.
test('an answer in the library that cannot be carried out says why and reloads nothing', async (context) => {
  // Arrange
  let readings = 0
  const { fake } = openLibrary(
    context,
    { replays: [], moved: MOVED },
    {
      list: async () => {
        readings += 1
        return { replays: [], moved: MOVED }
      },
      showMoved: async () => 'The Learning Library changed meanwhile.',
      refuseMoved: async () => 'Codebook could not keep your answer: ENOSPC.',
    },
  )
  await waitUntil(() => fake.rows().length === 2, 'the answers', 2_000)
  const readingsAt = [readings]

  // Act
  await fake.run('codebook.learningLibrary.showMovedReplays', MOVED.key)
  readingsAt.push(readings)
  await fake.run('codebook.learningLibrary.refuseMovedReplays', MOVED.key)
  readingsAt.push(readings)

  // Assert
  assert.deepEqual(
    fake.notices.map(({ severity, message }) => [severity, message]),
    [
      ['warning', 'The Learning Library changed meanwhile.'],
      ['warning', 'Codebook could not keep your answer: ENOSPC.'],
    ],
  )
  assert.deepEqual(fake.runCommands, [])
  // The view reads the storage again after each: what it shows is out of date.
  assert.deepEqual(readingsAt, [1, 2, 3])
})

// Protects: a storage that cannot be read passing for an empty library.
test('Open Saved Replay names a storage failure and reads again when the learner presses Retry', async (context) => {
  // Arrange
  let reads = 0
  const { fake } = openLibrary(
    context,
    { replays: [bookingReplay] },
    {
      list: async () => {
        reads += 1
        // The view reads as well; only what the command sees fails first.
        return reads <= 2
          ? { replays: [], failure: 'EACCES: permission denied' }
          : { replays: [bookingReplay] }
      },
    },
  )
  await new Promise<void>((resolve) => setImmediate(resolve))
  fake.answerNotices((actions) => actions[0])

  // Act
  await fake.run('codebook.openSavedReplay')

  // Assert
  assert.deepEqual(fake.notices, [
    {
      severity: 'error',
      message:
        'Codebook could not read the saved replays: EACCES: permission denied',
      actions: ['Retry'],
    },
  ])
  assert.equal(fake.quickPicks.length, 1)
})

// protects=Repair Saved Study ends without a word when the catalog file cannot be written, and the learner sees the same row as before.
test('a repair that did not help is told, for the row it was pressed on', async (context) => {
  // Arrange
  const pressed: (string | undefined)[] = []
  const { fake } = openLibrary(
    context,
    { replays: [brokenReplay] },
    {
      repair: async (key) => {
        pressed.push(key)
        return 'Codebook could not repair this study.'
      },
    },
  )

  // Act
  await fake.run('codebook.learningLibrary.repairStudy', 'browser:broken')

  // Assert
  assert.deepEqual(pressed, ['browser:broken'])
  assert.deepEqual(fake.notices, [
    {
      severity: 'warning',
      message: 'Codebook could not repair this study.',
      actions: [],
    },
  ])
})
