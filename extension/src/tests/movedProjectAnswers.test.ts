import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'

import type { LibraryStorage } from '../projectLibrary/libraryStorage'
import type { OpenedProject } from '../projectLibrary/openedProject'
import type { FolderFound } from '../projectLibrary/outsideLooks'
import { ProjectLibrary } from '../projectLibrary/projectLibrary'
import type {
  NotedFolder,
  ProjectRecord,
} from '../projectLibrary/projectRecord'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { defer } from './utils/defer'

const MOVED_KEY = sha256('/work/shop')
/** A second library, which a test gives to the editor. */
const LATER_KEY = sha256('/work/store')
const COMMIT = {
  first: '07c4eb7ecf67bf6b8a2485837e23eb92a1885a39',
  place: '',
}
/** A project on another disk, whose replays lie in the library of the folder it had. */
const OPENED: OpenedProject = {
  path: '/disk/shop',
  folder: { device: '2', identity: { number: '7', createdAt: '700' } },
  commit: async () => COMMIT,
}
const MOVED: ProjectRecord = {
  formatVersion: 1,
  folders: [
    { path: '/work/shop', identity: { number: '3', createdAt: '300' } },
  ],
  commit: COMMIT,
}

/** Opens a project in a window; the storage is in memory, and a look at the old folder gives what the test says. */
async function openMovedProject(
  look: () => Promise<FolderFound> = async () => 'gone',
  moved = MOVED,
  opened: OpenedProject = OPENED,
  usedLater?: ProjectRecord,
) {
  const records = new Map<string, ProjectRecord>([[MOVED_KEY, moved]])
  if (usedLater) records.set(LATER_KEY, usedLater)
  /** The libraries whose record the disk does not give any more. */
  const lost = new Set<string>()
  const storage: LibraryStorage = {
    directoryOf: (key) => key,
    readLibraries: async () =>
      [...records].map(([key, record]) => ({
        key,
        record,
        isRecordKept: false,
      })),
    holdsReplays: async (key) => key === MOVED_KEY || key === LATER_KEY,
    citesFilesOf: async () => false,
    changeRecord: async (key, change) => {
      if (lost.has(key)) return 'kept'
      const record = change(records.get(key))
      if (!record) return 'unchanged'
      records.set(key, record)
      return 'written'
    },
  }
  const library = await ProjectLibrary.open(
    { storage, looks: { folderAt: look, realPathOf: async (path) => path } },
    opened,
    (error) => assert.fail(String(error)),
  )
  await library.noted
  return { library, records, lost }
}

/** Lets the three seconds pass that a list waits. */
async function passTheBound(context: TestContext): Promise<void> {
  await nextTurn()
  context.mock.timers.tick(3_000)
  await nextTurn()
}

// Protects: a learner who ejects the old disk and presses Refresh, and still reads that nothing is saved.
test('each reading of the list searches again', async () => {
  // Arrange
  let found: FolderFound = 'unknown'
  const { library } = await openMovedProject(async () => found)

  // Act
  const before = await library.movedProject()
  found = 'gone'
  const after = await library.movedProject()

  // Assert
  assert.equal(before, undefined)
  assert.equal(after?.key, MOVED_KEY)
  assert.equal(library.lastFound?.key, MOVED_KEY)
})

// Protects: the list reading for as long as a slow disk takes, and the find being lost when it comes later.
test('a search that takes longer than three seconds lets the list go on, and tells it when it finds something', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const held = defer<FolderFound>()
  const { library } = await openMovedProject(() => held.promise)
  let told = 0

  // Act
  const reading = library.movedProject(() => (told += 1))
  await passTheBound(context)
  const inTime = await reading
  const toldBefore = told
  held.resolve('gone')
  await nextTurn()

  // Assert
  assert.equal(inTime, undefined)
  assert.equal(toldBefore, 0)
  assert.equal(told, 1)
  assert.equal(library.lastFound?.key, MOVED_KEY)
})

// Protects: the list being drawn again, and read aloud again, for a late search without a find.
test('a late search that finds nothing tells nothing', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const held = defer<FolderFound>()
  const { library } = await openMovedProject(() => held.promise)
  let told = 0

  // Act
  void library.movedProject(() => (told += 1))
  await passTheBound(context)
  held.resolve('unknown')
  await nextTurn()

  // Assert
  assert.equal(told, 0)
})

// Protects: a learner who waits for ever for an answer, because a disk stopped answering after the question was shown.
test('an answer whose question cannot be checked within three seconds is not taken', async (context) => {
  // Arrange
  const held = defer<FolderFound>()
  let look: Promise<FolderFound> = Promise.resolve('gone')
  const { library, records } = await openMovedProject(() => look)
  await library.movedProject()
  look = held.promise
  context.mock.timers.enable({ apis: ['setTimeout'] })

  for (const answer of ['showHere', 'refuse'] as const) {
    // Act
    const answering = library[answer](MOVED_KEY)
    await passTheBound(context)

    // Assert
    assert.equal(await answering, 'unchecked', answer)
  }
  held.resolve('gone')
  await nextTurn()
  assert.deepEqual(records.get(MOVED_KEY), MOVED)
})

// Protects: a learner who reads that their No is kept, or that a run is in the way, when the disk only did not give the file.
test('an answer about a library whose note can no longer be read is not taken', async () => {
  // Arrange
  const { library, lost } = await openMovedProject()
  await library.movedProject()
  lost.add(MOVED_KEY)

  // Act
  const shown = await library.showHere(MOVED_KEY),
    refused = await library.refuse(MOVED_KEY)

  // Assert
  assert.deepEqual([shown, refused], ['unreadable', 'unreadable'])
})

// Protects: the other one of two windows that show the question telling its learner that nothing was done, after the first one answered and the old folder came back.
test('Show them here in the second window is taken after the first one brought the replays to this folder', async () => {
  // Arrange: the first window wrote its answer, and the folder that had the replays stands again.
  let found: FolderFound = 'gone'
  const { library, records } = await openMovedProject(async () => found)
  await library.movedProject()
  const here = { path: OPENED.path, identity: OPENED.folder?.identity }
  records.set(MOVED_KEY, { ...MOVED, folders: [...MOVED.folders, here] })
  found = {
    device: '1',
    identity: { number: '3', createdAt: '300' },
    realPath: '/work/shop',
    isEmpty: false,
  }

  // Act
  const answer = await library.showHere(MOVED_KEY)

  // Assert
  assert.equal(answer, 'done')
})

// Protects: on a disk that numbers no folders, a link that the learner left at the old place counting as the old folder.
test('a link from the old place to the opened project does not keep the question away', async () => {
  // Arrange
  const { library } = await openMovedProject(
    async () => ({ device: '2', realPath: '/disk/shop', isEmpty: false }),
    { ...MOVED, folders: [{ path: '/work/shop' }] },
  )

  // Act
  const question = await library.movedProject()

  // Assert
  assert.deepEqual(question, {
    key: MOVED_KEY,
    path: '/work/shop',
    reason: 'folder-gone',
  })
})

// Protects: on a disk that numbers no folders, a new project under an old name listing the replays of the old one, and a project with a new history losing its own.
test('where only the path is known, another first commit leads to the question, and Yes settles it', async () => {
  // Arrange
  const withoutNumber: OpenedProject = {
    path: '/work/shop',
    commit: async () => ({ first: 'b'.repeat(40), place: '' }),
  }
  const moved = { ...MOVED, folders: [{ path: '/work/shop' }] }
  const { library, records } = await openMovedProject(
    undefined,
    moved,
    withoutNumber,
  )

  // Act
  const question = await library.movedProject()
  const answer = await library.showHere(MOVED_KEY)
  const next = await openMovedProject(
    undefined,
    records.get(MOVED_KEY),
    withoutNumber,
  )

  // Assert
  assert.notEqual(library.key, MOVED_KEY)
  assert.deepEqual(question, {
    key: MOVED_KEY,
    path: '/work/shop',
    reason: 'same-path',
  })
  assert.equal(answer, 'done')
  assert.equal(next.library.key, MOVED_KEY)
})

// Protects: of two projects that may be this one, the one the learner used long ago being asked about first.
test('the library that was used last is asked about first, at this path as elsewhere', async () => {
  for (const [path, reason] of [
    ['/work/shop', 'folder-gone'],
    ['/disk/shop', 'same-path'],
  ] as const) {
    // Arrange: two folders used the two libraries on two days.
    const usedOn = (day: string, number: string): ProjectRecord => ({
      ...MOVED,
      commit: reason === 'same-path' ? undefined : COMMIT,
      folders: [
        {
          path,
          identity: { number, createdAt: '300' },
          seenAt: `2027-01-${day}T00:00:00.000Z`,
        },
      ],
    })
    const { library } = await openMovedProject(
      undefined,
      usedOn('01', '3'),
      OPENED,
      usedOn('02', '4'),
    )

    // Act
    const question = await library.movedProject()

    // Assert
    assert.deepEqual(question, { key: LATER_KEY, path, reason })
  }
})

// Protects: of two libraries that were used at one path the one that was used there long ago being given or asked about, because its project was opened elsewhere since.
test('of two libraries that were used at this path the one that was used here last counts', async () => {
  for (const commit of [COMMIT, undefined]) {
    // Arrange
    const used = (path: string, number: string, day: string): NotedFolder => ({
      path,
      identity: { number, createdAt: '300' },
      seenAt: `2027-01-${day}T00:00:00.000Z`,
    })
    const { library } = await openMovedProject(
      undefined,
      {
        ...MOVED,
        commit,
        folders: [used('/disk/shop', '3', '01'), used('/work/shop', '5', '09')],
      },
      OPENED,
      { ...MOVED, commit, folders: [used('/disk/shop', '4', '02')] },
    )

    // Act
    const question = await library.movedProject()

    // Assert: with one first commit it is this folder's, without one the learner is asked.
    assert.equal(commit ? library.key : question?.key, LATER_KEY)
  }
})
