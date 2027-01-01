import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type {
  SavedReplay,
  SavedReplayList,
} from '../studyWorkspace/savedReplays'
import { formatSavedTime } from '../utils/formatSavedTime'
import {
  createLearningLibraryView,
  type LearningLibraryView,
} from '../utils/learningLibraryView'

import { createFakeLearningLibraryEditor } from './utils/fakeLearningLibraryEditor'

const STATE_KEY = 'codebook.learningLibrary.state'
const SAVED_AT = '2026-12-23T05:20:00.000Z'
const SAVED_TIME = formatSavedTime(SAVED_AT)

const bookingReplay: SavedReplay = {
  key: 'browser:a_b',
  studyId: 'a_b',
  label: 'Adding a booking',
  question: 'How is a booking added?',
  kind: 'Browser replay',
  savedAt: SAVED_AT,
  version: '1',
  state: 'openable',
  isRepairable: false,
  isRemovable: true,
}
const rustReplay: SavedReplay = {
  ...bookingReplay,
  key: 'rust-test:c_d',
  studyId: 'c_d',
  profile: 'rust-test',
  label: 'Finding the closest match',
  kind: 'Rust test replay',
}

/**
 * Opens the view over a storage the test changes: `storage.list` is what the next read finds, or what it throws.
 * @returns The fake editor, the view, the storage and the sources of the reads in order.
 */
function openView(
  context: TestContext,
  storage: { list: SavedReplayList | Error },
  isVisible = true,
) {
  const fake = createFakeLearningLibraryEditor({ isVisible })
  const reads: string[] = []
  const view: LearningLibraryView = createLearningLibraryView({
    editor: fake.options.editor,
    list: async (source) => {
      reads.push(source)
      if (storage.list instanceof Error) throw storage.list
      return storage.list
    },
    hoverText: async (key) => `Everything about ${key}`,
  })
  context.after(() => view.dispose())
  return { fake, view, storage, reads }
}

/** Waits until the view's state key has this value. */
const untilState = (
  fake: ReturnType<typeof createFakeLearningLibraryEditor>,
  state: string,
) =>
  waitUntil(
    () => fake.contextKeys[STATE_KEY] === state,
    `the ${state} state`,
    2_000,
  )

// Protects: a learner who comes back finding rows without a name, a kind or a time, or no way to open and delete them.
test('each saved replay is one row with its label, kind and time that opens it and offers Open and Delete', async (context) => {
  // Arrange
  const { fake } = openView(context, {
    list: { replays: [bookingReplay, rustReplay] },
  })

  // Act
  await untilState(fake, 'listed')

  // Assert
  assert.deepEqual(fake.rows(), [
    {
      id: 'browser:a_b',
      label: 'Adding a booking',
      description: `Browser replay · ${SAVED_TIME}`,
      tooltip: undefined,
      contextValue: '[open][delete]',
      accessibleName: `Adding a booking, Browser replay · ${SAVED_TIME}`,
      icon: 'globe',
      command: {
        command: 'codebook.learningLibrary.openReplay',
        title: 'Adding a booking',
        arguments: ['browser:a_b'],
      },
    },
    {
      id: 'rust-test:c_d',
      label: 'Finding the closest match',
      description: `Rust test replay · ${SAVED_TIME}`,
      tooltip: undefined,
      contextValue: '[open][delete]',
      accessibleName: `Finding the closest match, Rust test replay · ${SAVED_TIME}`,
      icon: 'beaker',
      command: {
        command: 'codebook.learningLibrary.openReplay',
        title: 'Finding the closest match',
        arguments: ['rust-test:c_d'],
      },
    },
  ])
})

// Protects: a broken study that looks like one that opens, or that hides why it does not.
test('a study that cannot be opened stays listed with its reason and offers no Open', async (context) => {
  // Arrange
  const { fake } = openView(context, {
    list: {
      replays: [
        {
          ...bookingReplay,
          state: 'unopenable',
          reason: 'Its catalog file is missing.',
          isRepairable: true,
        },
      ],
    },
  })

  // Act
  await untilState(fake, 'listed')

  // Assert
  const [row] = fake.rows()
  assert.equal(
    row?.description,
    `cannot be opened · Browser replay · ${SAVED_TIME}`,
  )
  assert.equal(row?.tooltip, 'Adding a booking\n\nIts catalog file is missing.')
  assert.equal(row?.contextValue, '[repair][delete]')
  assert.equal(row?.icon, 'warning')
})

// Protects: a run in progress that looks finished, and its study deleted under it.
test('a run that is still being recorded says so and offers neither Open nor Delete', async (context) => {
  // Arrange
  const { fake } = openView(context, {
    list: {
      replays: [
        {
          ...rustReplay,
          state: 'recording',
          reason: 'This run is still being recorded.',
          isRemovable: false,
        },
      ],
    },
  })

  // Act
  await untilState(fake, 'listed')

  // Assert
  const [row] = fake.rows()
  assert.equal(row?.description, `recording · Rust test replay · ${SAVED_TIME}`)
  assert.equal(row?.contextValue, '')
})

// Protects: the "nothing saved" text showing while the storage is still being read, and staying away when there is nothing.
test('the view says that it reads until the first list is there, and an empty library shows the welcome text', async (context) => {
  // Arrange
  const { fake } = openView(context, { list: { replays: [] } })
  const whileReading = {
    state: fake.contextKeys[STATE_KEY],
    labels: fake.rows().map((row) => row.label),
  }

  // Act
  await untilState(fake, 'empty')

  // Assert
  assert.deepEqual(whileReading, {
    state: 'loading',
    labels: ['Reading saved replays…'],
  })
  assert.deepEqual(fake.rows(), [])
})

// Protects: a learner who moved a project reading that nothing is saved about replays that lie on the disk.
test('replays of a folder that is gone are asked about above two answers, in place of the welcome text', async (context) => {
  // Arrange
  const { fake, view, storage } = openView(context, {
    list: {
      replays: [],
      moved: {
        key: 'e'.repeat(64),
        name: 'shop',
        place: '~/work/shop',
        reason: 'folder-gone',
      },
    },
  })

  // Act
  await untilState(fake, 'moved')

  // Assert
  assert.equal(
    fake.message(),
    'Replays of shop are saved. They were last used in ~/work/shop, a folder that is no longer there, or on a disk that is not connected. Is this the same project?',
  )
  assert.deepEqual(
    fake.rows().map((row) => [row.accessibleName, row.command]),
    [
      [
        'Show them here: the replays of shop, last used in ~/work/shop. Reloads this window',
        {
          command: 'codebook.learningLibrary.showMovedReplays',
          title: 'Show them here',
          arguments: ['e'.repeat(64)],
        },
      ],
      [
        'No: the replays of shop, last used in ~/work/shop, are of another project',
        {
          command: 'codebook.learningLibrary.refuseMovedReplays',
          title: 'No',
          arguments: ['e'.repeat(64)],
        },
      ],
    ],
  )

  // Act: a replay is saved in this project meanwhile.
  storage.list = { replays: [bookingReplay] }
  await view.refresh()

  // Assert: the question goes with its answers.
  assert.equal(fake.message(), undefined)
  assert.deepEqual(
    fake.rows().map((row) => row.label),
    ['Adding a booking'],
  )
})

// Protects: a learner who started a new project under an old name reading that its folder is gone, while they look at it.
test('replays that another folder saved at this very path are asked about in words of their own', async (context) => {
  // Arrange
  const { fake } = openView(context, {
    list: {
      replays: [],
      moved: {
        key: 'e'.repeat(64),
        name: 'shop',
        place: '~/work/shop',
        reason: 'same-path',
      },
    },
  })

  // Act
  await untilState(fake, 'moved')

  // Assert
  assert.equal(
    fake.message(),
    'Replays of shop are saved. They were last used here, in ~/work/shop, when another folder stood in this place. Is this the same project?',
  )
})

// Protects: a storage failure that looks like an empty library, or that takes the readable replays away with it.
test('a part of the storage that cannot be read is named first, above the replays that can, and one press reads again', async (context) => {
  // Arrange
  const { fake, view, storage } = openView(context, {
    list: { replays: [bookingReplay], failure: 'EACCES: permission denied' },
  })
  await untilState(fake, 'failed')
  const whileFailed = fake.rows()

  // Act
  storage.list = { replays: [bookingReplay, rustReplay] }
  await view.refresh()

  // Assert
  assert.deepEqual(
    whileFailed.map(({ label, description }) => ({ label, description })),
    [
      { label: 'Some saved replays could not be read', description: 'Retry' },
      {
        label: 'Adding a booking',
        description: `Browser replay · ${SAVED_TIME}`,
      },
    ],
  )
  assert.match(whileFailed[0]?.tooltip ?? '', /^EACCES: permission denied\n/)
  assert.equal(
    whileFailed[0]?.command?.command,
    'codebook.refreshLearningLibrary',
  )
  assert.deepEqual(
    fake.rows().map((row) => row.label),
    ['Adding a booking', 'Finding the closest match'],
  )
  assert.equal(fake.contextKeys[STATE_KEY], 'listed')
})

// Protects: the rows disappearing, or the view staying silent, when the whole read fails after a good one.
test('a read that fails as a whole keeps the rows read before under the cause', async (context) => {
  // Arrange
  const { fake, view, storage } = openView(context, {
    list: { replays: [bookingReplay] },
  })
  await untilState(fake, 'listed')

  // Act
  storage.list = new Error('The Study reader is being replaced.')
  await view.refresh()

  // Assert
  assert.deepEqual(
    fake.rows().map((row) => row.label),
    ['Some saved replays could not be read', 'Adding a booking'],
  )
  assert.match(
    fake.rows()[0]?.tooltip ?? '',
    /^The Study reader is being replaced\.\n/,
  )
})

// Protects: a study that another window saved never showing until the learner refreshes by hand.
test('the list is read from the storage again when the window gets the focus back', async (context) => {
  // Arrange
  const { fake, storage, reads } = openView(context, {
    list: { replays: [bookingReplay] },
  })
  await untilState(fake, 'listed')

  // Act
  fake.setFocused(false)
  storage.list = { replays: [rustReplay, bookingReplay] }
  fake.setFocused(true)
  await waitUntil(() => fake.rows().length === 2, 'the second replay', 2_000)

  // Assert
  assert.deepEqual(reads, ['disk', 'disk'])
})

// Protects: archives read in every window whose learner never opens the Codebook side bar.
test('a hidden view reads nothing, and reads the storage once it is shown', async (context) => {
  // Arrange
  const { fake, view, reads } = openView(
    context,
    { list: { replays: [bookingReplay] } },
    false,
  )
  view.follow('rows')
  fake.setFocused(true)
  await new Promise<void>((resolve) => setTimeout(resolve, 300))
  const readsWhileHidden = [...reads]

  // Act
  fake.setVisible(true)
  await untilState(fake, 'listed')

  // Assert
  assert.deepEqual(readsWhileHidden, [])
  assert.deepEqual(reads, ['disk'])
})

// Protects: a saved run that shows only after a manual refresh, and a list that reads the disk for each of a run's many changes.
test('changes of this window’s reader reach the list together, without a read of the storage', async (context) => {
  // Arrange
  const { fake, view, storage, reads } = openView(context, {
    list: { replays: [bookingReplay] },
  })
  await untilState(fake, 'listed')

  // Act
  storage.list = { replays: [rustReplay, bookingReplay] }
  view.follow('rows')
  view.follow('rows')
  view.follow('rows')
  await waitUntil(() => fake.rows().length === 2, 'the saved run', 2_000)

  // Assert
  assert.deepEqual(reads, ['disk', 'memory'])
})

// Protects: a screen reader that reads the tree out, and a selection that jumps, at every read that found nothing new.
test('a read that finds the same rows does not touch the tree', async (context) => {
  // Arrange
  const { fake, view } = openView(context, {
    list: { replays: [bookingReplay] },
  })
  await untilState(fake, 'listed')
  const changesBefore = fake.treeChanges()

  // Act
  await view.refresh()

  // Assert
  assert.equal(fake.treeChanges(), changesBefore)
})

// Protects: a hover text that keeps saying "0 of 2 stops explained" after the chat explained them under the same title.
test('a replay that was explained again has its hover text read anew', async (context) => {
  // Arrange
  const { fake, view, storage } = openView(context, {
    list: { replays: [rustReplay] },
  })
  await untilState(fake, 'listed')
  const changesBefore = fake.treeChanges()

  // Act
  storage.list = { replays: [{ ...rustReplay, version: '2' }] }
  await view.refresh()

  // Assert
  assert.equal(fake.treeChanges(), changesBefore + 1)
})

// protects=the hover text goes on saying "Not marked as understood yet" after the learner marked the replay in another window.
test('coming back from another window makes the editor ask again for the hover text it holds, and for no other row', async (context) => {
  // Arrange
  const { fake } = openView(context, {
    list: { replays: [bookingReplay] },
  })
  await untilState(fake, 'listed')
  await fake.hover('browser:a_b')
  const changesBefore = fake.treeChanges()

  // Act
  fake.setFocused(true)
  await waitUntil(
    () => fake.treeChanges() > changesBefore,
    'the tree to be told',
    2_000,
  )

  // Assert
  assert.equal(fake.treeChanges(), changesBefore + 1)
  assert.deepEqual(fake.lastChangedRows(), ['browser:a_b'])
})

// Protects: a hover text that still says "not understood" after the learner marked the replay.
test('an understanding choice makes the editor ask for the hover texts again', async (context) => {
  // Arrange
  const { fake, view } = openView(context, {
    list: { replays: [bookingReplay] },
  })
  await untilState(fake, 'listed')
  const changesBefore = fake.treeChanges()

  // Act
  view.follow('understanding')
  await waitUntil(
    () => fake.treeChanges() > changesBefore,
    'the tree to be told',
    2_000,
  )

  // Assert
  assert.equal(await fake.hover('browser:a_b'), 'Everything about browser:a_b')
})

// Protects: a window without a folder that says storage failed, and one whose list stays the old project's.
test('a window without a project folder lists nothing, and lists the project once one is opened', async (context) => {
  // Arrange
  const { fake, reads } = openView(
    context,
    { list: { replays: [bookingReplay] } },
    false,
  )
  fake.openFolders(undefined)
  fake.setVisible(true)
  await untilState(fake, 'no-folder')
  const rowsWithoutFolder = fake.rows()

  // Act
  fake.openFolders([{ name: 'project' }])
  await untilState(fake, 'listed')

  // Assert
  assert.deepEqual(rowsWithoutFolder, [])
  assert.deepEqual(reads, ['disk'])
  assert.equal(fake.rows()[0]?.label, 'Adding a booking')
})
