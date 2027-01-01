import assert from 'node:assert/strict'
import { test } from 'node:test'

import { chooseLibrary } from '../projectLibrary/chooseLibrary'
import type {
  KnownLibrary,
  LibraryStorage,
} from '../projectLibrary/libraryStorage'
import type { OpenedProject } from '../projectLibrary/openedProject'
import type { FolderFound, OutsideLooks } from '../projectLibrary/outsideLooks'
import type { NotedFolder } from '../projectLibrary/projectRecord'
import { sha256 } from '../runtimeSupport/utils/sha256'

const IDENTITY = { number: '27', createdAt: '1798755500137254279' }

/** A library that these folders used. */
const libraryOf = (key: string, ...folders: NotedFolder[]): KnownLibrary => ({
  key,
  record: { formatVersion: 1, folders },
  isRecordKept: false,
})

/** A project that this computer need not have. */
const projectAt = (
  path: string,
  folder?: OpenedProject['folder'],
): OpenedProject => ({ path, folder, commit: async () => undefined })

/** Chooses among libraries that all hold a replay, on a computer where one folder is found at every other path. */
const choose = (
  project: OpenedProject,
  libraries: KnownLibrary[],
  found: FolderFound = 'gone',
): Promise<string> => {
  const storage: LibraryStorage = {
    directoryOf: (key) => key,
    readLibraries: async () => libraries,
    holdsReplays: async () => true,
    citesFilesOf: async () => false,
    changeRecord: async () => assert.fail('a choice changes nothing'),
  }
  const looks: OutsideLooks = {
    folderAt: async () => found,
    realPathOf: async (path) => path,
  }
  return chooseLibrary(project, libraries, { storage, looks })
}

// Protects: a Windows project whose drive letter one window writes small and another one capital.
test('a drive letter in another case leads to the same library', async () => {
  // Arrange: numbers of NTFS can be larger than a JavaScript number holds.
  const identity = { number: '9288674231451648', createdAt: '133800000000' }

  // Act
  const key = await choose(
    projectAt('C:\\work\\shop', { device: '1', identity }),
    [libraryOf('a'.repeat(64), { path: 'c:\\work\\shop', identity })],
  )

  // Assert
  assert.equal(key, 'a'.repeat(64))
})

// Protects: a snapshot of a disk, which repeats the numbers and the times of its original, taking the original's library while both stand.
test('a folder with the same number on another disk is a copy while the original stands', async () => {
  // Arrange
  const libraries = [
    libraryOf('a'.repeat(64), { path: '/work/shop', identity: IDENTITY }),
  ]
  const snapshot = projectAt('/snapshot/shop', {
    device: 'snapshot',
    identity: IDENTITY,
  })
  const original = {
    device: 'disk',
    identity: IDENTITY,
    realPath: '/work/shop',
    isEmpty: false,
  }

  // Act
  const whileItStands = await choose(snapshot, libraries, original)
  const onceItIsGone = await choose(snapshot, libraries, 'gone')

  // Assert
  assert.equal(whileItStands, sha256('/snapshot/shop'))
  assert.equal(onceItIsGone, 'a'.repeat(64))
})

// Protects: a disk that numbers no folders: the path decides there, as in every version before.
test('on a disk without folder numbers the path names the library', async () => {
  // Arrange
  const libraries = [libraryOf(sha256('/disk/shop'), { path: '/disk/shop' })]

  // Act
  const known = await choose(projectAt('/disk/shop'), libraries)
  const moved = await choose(projectAt('/disk/store'), libraries)

  // Assert
  assert.equal(known, sha256('/disk/shop'))
  assert.equal(moved, sha256('/disk/store'))
})

// Protects: two projects without folder numbers, one after the other at one path, sharing a library because its name was free no longer.
test('a library is named by the path, then by the path and the folder, then by the path and the first commit', async () => {
  // Arrange: the name of the path belongs to a project that stands elsewhere now.
  const libraries = [
    libraryOf(sha256('/work/shop'), {
      path: '/work/store',
      identity: IDENTITY,
    }),
  ]
  const first = '07c4eb7ecf67bf6b8a2485837e23eb92a1885a39'

  // Act
  const byPath = await choose(projectAt('/work/shop'), [])
  const byFolder = await choose(
    projectAt('/work/shop', {
      device: '1',
      identity: { number: '28', createdAt: '3' },
    }),
    libraries,
  )
  const byCommit = await choose(
    { ...projectAt('/work/shop'), commit: async () => ({ first, place: '' }) },
    libraries,
  )

  // Assert
  assert.equal(byPath, sha256('/work/shop'))
  assert.equal(byFolder, sha256('["/work/shop","28","3"]'))
  assert.equal(byCommit, sha256(`["/work/shop","${first}",1]`))
})

// Protects: a folder that refused every library of its path getting one of them all the same, because no free name was left.
test('a folder without a number that refused every library of its path gets a new one', async () => {
  // Arrange
  const refused = [sha256('/work/shop'), sha256('["/work/shop","",1]')].map(
    (key) => ({
      ...libraryOf(key, { path: '/work/shop' }),
      record: {
        formatVersion: 1 as const,
        folders: [],
        refusedBy: [{ path: '/work/shop' }],
      },
    }),
  )

  // Act
  const key = await choose(projectAt('/work/shop'), refused)

  // Assert
  assert.equal(key, sha256('["/work/shop","",2]'))
})

// Protects: of two libraries that were noted for one folder, the choice changing from start to start, or the one of another name showing.
test('of two libraries of one folder the one of this name is taken, then the one seen last', async () => {
  // Arrange
  const seenAt = (day: string): string => `2027-01-${day}T00:00:00.000Z`
  const libraries = [
    libraryOf('a'.repeat(64), {
      path: '/work/shop',
      identity: IDENTITY,
      seenAt: seenAt('02'),
    }),
    libraryOf('b'.repeat(64), {
      path: '/work/store',
      identity: IDENTITY,
      seenAt: seenAt('03'),
    }),
    libraryOf('c'.repeat(64), {
      path: '/work/old',
      identity: IDENTITY,
      seenAt: seenAt('01'),
    }),
  ]
  const folder = { device: '1', identity: IDENTITY }

  // Act
  const underItsName = await choose(projectAt('/work/shop', folder), libraries)
  const underANewName = await choose(projectAt('/work/new', folder), libraries)

  // Assert
  assert.equal(underItsName, 'a'.repeat(64))
  assert.equal(underANewName, 'b'.repeat(64))
})

// Protects: a No being forgotten once Git knows more, as after a shallow clone got its whole history.
test('a library that this folder refused is not given to it, also when the first commits turn out to be the same', async () => {
  // Arrange
  const commit = {
    first: '07c4eb7ecf67bf6b8a2485837e23eb92a1885a39',
    place: '',
  }
  const before = {
    path: '/work/shop',
    identity: { number: '3', createdAt: '300' },
  }
  const project = {
    ...projectAt('/work/shop', { device: '1', identity: IDENTITY }),
    commit: async () => commit,
  }
  const key = 'a'.repeat(64)
  const record = { formatVersion: 1 as const, folders: [before], commit }
  const refusedBy = [{ path: '/work/shop', identity: IDENTITY }]

  // Act
  const unasked = await choose(project, [{ key, record, isRecordKept: false }])
  const refused = await choose(project, [
    { key, record: { ...record, refusedBy }, isRecordKept: false },
  ])

  // Assert
  assert.equal(unasked, key)
  assert.equal(refused, sha256('/work/shop'))
})
