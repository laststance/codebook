import assert from 'node:assert/strict'
import files from 'node:fs/promises'
import { test, type TestContext } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'

import {
  createOutsideLooks,
  diskOf,
  readFolder,
  type FolderFound,
} from '../projectLibrary/outsideLooks'

import { defer } from './utils/defer'

const FOLDER: FolderFound = {
  device: 'disk',
  realPath: '/work/shop',
  isEmpty: false,
}

/** Makes the looks of a window whose disks answer when the test lets them; time passes when the test says so. */
function heldLooks(context: TestContext) {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const started: string[] = []
  const answers = new Map<string, ReturnType<typeof defer<FolderFound>>>()
  const looks = createOutsideLooks({
    folderAt: (path) => {
      started.push(path)
      const answer = defer<FolderFound>()
      answers.set(path, answer)
      return answer.promise
    },
    realPathOf: async (path) => path,
  })
  return {
    looks,
    /** The paths that were looked at, in this order. */
    started,
    /** Lets the disk answer for a path. */
    answer: async (path: string): Promise<void> => {
      answers.get(path)!.resolve(FOLDER)
      await nextTurn()
    },
    /** Lets a second pass. */
    passASecond: async (): Promise<void> => {
      await nextTurn()
      context.mock.timers.tick(1_000)
      await nextTurn()
    },
  }
}

// Protects: the threads with which Node reads every file of the editor being taken by looks at folders of long ago.
test('one folder is looked at after the other', async (context) => {
  // Arrange
  const { looks, started, answer } = heldLooks(context)

  // Act
  const first = looks.folderAt('/work/shop'),
    second = looks.folderAt('/disk/shop')
  await nextTurn()
  const whileTheFirstWaits = [...started]
  await answer('/work/shop')
  const afterwards = [...started]
  await answer('/disk/shop')

  // Assert
  assert.deepEqual(whileTheFirstWaits, ['/work/shop'])
  assert.deepEqual(afterwards, ['/work/shop', '/disk/shop'])
  assert.deepEqual(await Promise.all([first, second]), [FOLDER, FOLDER])
})

// Protects: a server that does not answer holding the library, or every later look at it taking one more thread.
test('a disk that does not answer within a second is unknown, and is not looked at again until it does', async (context) => {
  // Arrange
  const { looks, started, answer, passASecond } = heldLooks(context)

  // Act
  const hanging = looks.folderAt('/Volumes/server/shop')
  await passASecond()
  const again = await looks.folderAt('/Volumes/server/store')
  const whileItHangs = [...started]
  await answer('/Volumes/server/shop')
  const back = looks.folderAt('/Volumes/server/store')
  await nextTurn()
  await answer('/Volumes/server/store')

  // Assert
  assert.equal(await hanging, 'unknown')
  assert.equal(again, 'unknown')
  assert.deepEqual(whileItHangs, ['/Volumes/server/shop'])
  assert.deepEqual(await back, FOLDER)
})

// Protects: one dead server ending the search for the replays of every project, and a third one taking a third thread.
test('another disk is still looked at while one hangs, and none while two do', async (context) => {
  // Arrange
  const { looks, started, answer, passASecond } = heldLooks(context)
  void looks.folderAt('/Volumes/one/shop')
  await passASecond()

  // Act
  const onAnotherDisk = looks.folderAt('/work/shop')
  await nextTurn()
  await answer('/work/shop')
  void looks.folderAt('/Volumes/two/shop')
  await passASecond()
  const whileTwoHang = await Promise.all([
    looks.folderAt('/work/store'),
    looks.realPathOf('/work/store'),
  ])

  // Assert
  assert.deepEqual(await onAnotherDisk, FOLDER)
  assert.deepEqual(whileTwoHang, ['unknown', 'unknown'])
  assert.deepEqual(started, [
    '/Volumes/one/shop',
    '/work/shop',
    '/Volumes/two/shop',
  ])
})

// Protects: two folders of one dead server being taken for two disks, on any of the three systems.
test('a path names the disk it lies on', () => {
  for (const [path, platform, expected] of [
    ['/Volumes/work/shop/src', 'darwin', '/Volumes/work'],
    ['/Users/ada/shop', 'darwin', '/Users/ada'],
    ['/mnt/c/work/shop', 'linux', '/mnt/c'],
    ['/shop', 'linux', '/shop'],
    ['Z:\\work\\shop', 'win32', 'Z:'],
    ['z:\\store', 'win32', 'Z:'],
    ['\\\\server\\share\\work\\shop', 'win32', '\\\\SERVER\\SHARE'],
  ] as const)
    // Act and Assert
    assert.equal(diskOf(path, platform), expected, path)
})

// Protects: a server that breaks off while a folder is read costing the editor one open folder at every reading of the list.
test('a folder whose files cannot be listed is closed again, and counts as filled', async (context) => {
  // Arrange
  let closed = 0
  context.mock.method(files, 'opendir', async () => ({
    read: async () => {
      throw Object.assign(new Error('EIO: i/o error, scandir'), { code: 'EIO' })
    },
    close: async (): Promise<void> => {
      closed += 1
    },
  }))

  // Act
  const found = await readFolder(process.cwd())

  // Assert
  assert.equal(closed, 1)
  assert.ok(typeof found === 'object', `a folder was found, not ${found}`)
  assert.equal(found.isEmpty, false)
})
