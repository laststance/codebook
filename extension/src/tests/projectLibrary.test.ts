import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

import {
  libraryStorageAt,
  type LibraryStorage,
} from '../projectLibrary/libraryStorage'
import {
  noteOlderLibraries,
  pathOfAddress,
} from '../projectLibrary/noteOlderLibraries'
import { openedProjectAt } from '../projectLibrary/openedProject'
import { outsideLooks, type OutsideLooks } from '../projectLibrary/outsideLooks'
import { ProjectLibrary } from '../projectLibrary/projectLibrary'
import type { ProjectRecord } from '../projectLibrary/projectRecord'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { readRegularFileWithinLimit } from '../utils/readRegularFileWithinLimit'
import { settledWithin } from '../utils/settledWithin'

import { defer } from './utils/defer'
import { removeTestFolder } from './utils/removeTestFolder'

const CART = 'export const total = (prices) => prices.length\n'

/** A computer with a folder for projects and the editor's storage. */
async function computer(context: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-moved-')))
  context.after(() => removeTestFolder(root))
  const work = join(root, 'work'),
    learning = join(root, 'storage', 'learning'),
    editorFolders = join(root, 'workspaceStorage')
  await mkdir(work)
  const failures: unknown[] = []
  let remembered = 0
  /** Writes what the editor keeps of a folder or a workspace it opened. */
  const remember = async (content: string): Promise<void> => {
    const entry = join(editorFolders, `id-${(remembered += 1)}`)
    await mkdir(entry, { recursive: true })
    await writeFile(join(entry, 'workspace.json'), content)
  }
  const storage = libraryStorageAt(learning)
  /** Starts a window for a project: its library is found, and its `project.json` is not written yet. A test may give the window another storage or other looks. */
  const start = async (
    path: string,
    given: { storage?: LibraryStorage; looks?: OutsideLooks } = {},
  ): Promise<ProjectLibrary> =>
    ProjectLibrary.open(
      { storage, looks: outsideLooks, editorFolders, ...given },
      await openedProjectAt(await realpath(path)),
      (error) => failures.push(error),
    )
  /** Opens a project in a window, with its `project.json` written. */
  const open = async (
    path: string,
    given?: Parameters<typeof start>[1],
  ): Promise<ProjectLibrary> => {
    const library = await start(path, given)
    await library.noted
    return library
  }
  /** Makes a library as a Codebook before 0.2.217.0 left it: named by the project's path, without a `project.json`. */
  const olderLibrary = async (
    path: string,
  ): Promise<{ key: string; directory: string }> => {
    const key = sha256(path),
      directory = join(learning, key)
    await saveReplay({ directory })
    return { key, directory }
  }
  /** Lets the editor remember a folder it opened under this path. */
  const rememberFolder = (path: string): Promise<void> =>
    remember(JSON.stringify({ folder: pathToFileURL(path).href }))
  return {
    root,
    work,
    learning,
    failures,
    storage,
    start,
    open,
    remember,
    rememberFolder,
    olderLibrary,
    editorFolders,
  }
}

/** Runs Git without the settings of this computer. */
const git = (folder: string, ...gitArguments: string[]): string =>
  execFileSync('git', gitArguments, {
    cwd: folder,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: folder,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Ada',
      GIT_AUTHOR_EMAIL: 'ada@example.invalid',
      GIT_COMMITTER_NAME: 'Ada',
      GIT_COMMITTER_EMAIL: 'ada@example.invalid',
    },
  }).trim()

/** Makes a project with one source file; with `message` it is a repository whose first commit has that message. @returns Its path. */
async function project(path: string, message?: string): Promise<string> {
  await mkdir(join(path, 'src'), { recursive: true })
  await writeFile(join(path, 'src', 'cart.js'), CART)
  if (message !== undefined) {
    git(path, 'init', '--quiet')
    git(path, 'add', '.')
    git(path, 'commit', '--quiet', '-m', message)
  }
  return path
}

/** Deletes a project's folder as its owner does. */
const deleteProject = (path: string): Promise<void> =>
  // not cleanup: what Codebook does once the folder is gone is what the tests are about.
  rm(path, { recursive: true })

/** Puts files into a library as a saved replay leaves them: its study, and the article that cites the source it stopped in, with the text that ran. @returns The bytes of the study. */
async function saveReplay(
  library: Pick<ProjectLibrary, 'directory'>,
  textThatRan = CART,
): Promise<string> {
  const study = JSON.stringify({ values: ['3'] })
  await mkdir(library.directory, { recursive: true })
  await writeFile(join(library.directory, 'a_b.study.v3.json'), study)
  await writeFile(
    join(library.directory, 'cart.book.v2.json'),
    JSON.stringify({
      anchors: [{ path: 'src/cart.js', hash: sha256(textThatRan) }],
    }),
  )
  return study
}

/** Reads what `project.json` of a library says. */
const recordOf = async (directory: string): Promise<ProjectRecord> =>
  JSON.parse(await readFile(join(directory, 'project.json'), 'utf8'))

/** Reads where the folders stood that used a library, the one seen last at the end. */
const pathsIn = async (directory: string): Promise<string[]> =>
  (await recordOf(directory)).folders.map(({ path }) => path)

/** The folder a project came from: moved to another disk, which gives it another number. */
async function moveToAnotherDisk(from: string, to: string): Promise<string> {
  await mkdir(dirname(to), { recursive: true })
  await cp(from, to, { recursive: true, preserveTimestamps: true })
  await deleteProject(from)
  return to
}

// Protects: a learner who renames a project folder and reads that no replay is saved in it.
test('a renamed project keeps its library, and nothing in it is rewritten', async (context) => {
  // Arrange
  const { work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop')))
  const study = await saveReplay(before)

  // Act
  await rename(join(work, 'shop'), join(work, 'store'))
  const after = await open(join(work, 'store'))

  // Assert
  assert.equal(before.key, sha256(join(work, 'shop')))
  assert.equal(after.key, before.key)
  assert.equal(
    await readFile(join(after.directory, 'a_b.study.v3.json'), 'utf8'),
    study,
  )
  assert.deepEqual(await pathsIn(after.directory), [join(work, 'store')])
})

// Protects: a second rename, or the way back to the first name, losing what the first one kept.
test('a project that is renamed again, back to its first name or by case alone keeps its library', async (context) => {
  // Arrange
  const { work, open } = await computer(context)
  const { key } = await open(await project(join(work, 'shop')))
  let name = 'shop'

  for (const next of ['store', 'shop', 'Shop']) {
    // Act
    await rename(join(work, name), join(work, next))
    name = next
    const library = await open(join(work, next))

    // Assert
    assert.equal(library.key, key, `as ${next}`)
  }
})

// Protects: a project that is opened through a link, or a folder of a renamed repository that is opened on its own.
test('a link to a renamed project and a folder inside it lead to the libraries they had', async (context) => {
  // Arrange
  const { work, open } = await computer(context)
  const repository = await project(join(work, 'shop'))
  await project(join(repository, 'packages', 'app'))
  const whole = await open(repository),
    part = await open(join(repository, 'packages', 'app'))

  // Act
  await rename(repository, join(work, 'store'))
  await symlink(join(work, 'store'), join(work, 'link'), 'junction')

  // Assert
  assert.equal((await open(join(work, 'link'))).key, whole.key)
  assert.equal(
    (await open(join(work, 'store', 'packages', 'app'))).key,
    part.key,
  )
  assert.notEqual(whole.key, part.key)
})

// Protects: the replays of a renamed project showing in a new one that got its old name.
test('a new project under the old name of a renamed one gets a library of its own', async (context) => {
  // Arrange
  const { work, open } = await computer(context)
  const renamed = await open(await project(join(work, 'shop')))
  await saveReplay(renamed)
  await rename(join(work, 'shop'), join(work, 'store'))
  await open(join(work, 'store'))

  // Act
  const other = await open(await project(join(work, 'shop')))

  // Assert
  assert.notEqual(other.key, renamed.key)
  assert.equal((await open(join(work, 'shop'))).key, other.key)
  assert.equal((await open(join(work, 'store'))).key, renamed.key)
})

// Protects: the same when the new project is opened before the renamed one, so nobody has seen the rename yet.
test('a new repository under the old name does not take the library of the renamed one that was not opened yet', async (context) => {
  // Arrange
  const { work, open } = await computer(context)
  const renamed = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(renamed)
  await rename(join(work, 'shop'), join(work, 'store'))

  // Act
  const other = await open(await project(join(work, 'shop'), 'another shop'))

  // Assert
  assert.notEqual(other.key, renamed.key)
  assert.equal((await open(join(work, 'store'))).key, renamed.key)
})

// Protects: a learner who starts a new project under an old name, saves there, and finds the replays of both in one list.
test('without a repository a new project under an old name gets a library of its own, and the learner is asked about the replays that were saved there', async (context) => {
  // Arrange: nobody opened the renamed project yet.
  const { work, open } = await computer(context)
  const renamed = await open(await project(join(work, 'shop')))
  await saveReplay(renamed)
  await rename(join(work, 'shop'), join(work, 'store'))

  const shop = await project(join(work, 'shop'))
  // No file tells either: it has nothing of the other project.
  await writeFile(join(shop, 'src', 'cart.js'), 'songs\n')

  // Act
  const another = await open(shop)
  const question = await another.movedProject()
  await saveReplay(another)

  // Assert
  assert.notEqual(another.key, renamed.key)
  assert.deepEqual(question, {
    key: renamed.key,
    path: join(work, 'shop'),
    reason: 'same-path',
  })
  assert.equal((await open(join(work, 'store'))).key, renamed.key)
  assert.equal((await open(join(work, 'shop'))).key, another.key)
})

// Protects: a learner who clones a project again in its place, or brings everything to a new computer, where every folder has another number.
test('a project that was cloned again at the same path keeps its library, also after a later rename', async (context) => {
  // Arrange
  const { root, work, open } = await computer(context)
  const origin = await project(join(root, 'origin'), 'the shop')
  git(work, 'clone', '--quiet', origin, 'shop')
  const before = await open(join(work, 'shop'))
  await deleteProject(join(work, 'shop'))
  git(work, 'clone', '--quiet', origin, 'shop')

  // Act
  const again = await open(join(work, 'shop'))
  await rename(join(work, 'shop'), join(work, 'store'))
  const renamed = await open(join(work, 'store'))

  // Assert
  assert.equal(again.key, before.key)
  assert.equal(renamed.key, before.key)
})

// Protects: two folders that both stand sharing one library, so one learner's marks change the other's.
test('a copy, a clone and a worktree have a library of their own and are asked nothing while the first folder stands', async (context) => {
  // Arrange
  const { work, open } = await computer(context)
  const first = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(first)
  await cp(join(work, 'shop'), join(work, 'copy'), { recursive: true })
  git(work, 'clone', '--quiet', 'shop', 'clone')
  git(join(work, 'shop'), 'worktree', 'add', '--quiet', join(work, 'tree'))

  for (const name of ['copy', 'clone', 'tree']) {
    // Act
    const library = await open(join(work, name))

    // Assert
    assert.equal(library.key, sha256(join(work, name)), name)
    assert.equal(await library.movedProject(), undefined, name)
  }
})

// Protects: a disk that gives the number of a deleted folder to a new one showing somebody else's replays.
test('the number of a folder alone does not make it the project: the time it was made decides', async (context) => {
  // Arrange: the project's folder is gone, and a new one got its number at another time.
  const { work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop')))
  const record = await recordOf(before.directory)
  await rename(join(work, 'shop'), join(work, 'store'))
  const { ino } = await stat(join(work, 'store'), { bigint: true })
  await writeFile(
    join(before.directory, 'project.json'),
    JSON.stringify({
      ...record,
      folders: [
        {
          path: join(work, 'shop'),
          identity: { number: String(ino), createdAt: '1' },
        },
      ],
    }),
  )

  // Act
  const after = await open(join(work, 'store'))

  // Assert
  assert.equal(after.key, sha256(join(work, 'store')))
})

// Protects: a damaged project.json hiding a library that opened before.
test('a project.json that holds no record counts as none and is written anew', async (context) => {
  // Arrange
  const { work, open } = await computer(context)
  const { key, directory } = await open(await project(join(work, 'shop')))

  for (const content of ['{ not JSON', '{"formatVersion":1}', 'null', '']) {
    await writeFile(join(directory, 'project.json'), content)

    // Act
    const library = await open(join(work, 'shop'))

    // Assert
    assert.equal(library.key, key, content)
    assert.deepEqual(await pathsIn(directory), [join(work, 'shop')], content)
  }
})

// Protects: what a newer Codebook noted being written over by this one, and a library whose owner nobody can name being offered to another folder.
test('a project.json of a newer Codebook stays as it is, its library opens by the path and is never asked about', async (context) => {
  // Arrange: it has every field of today.
  const { work, failures, open } = await computer(context)
  const { key, directory } = await open(await project(join(work, 'shop')))
  await saveReplay({ directory })
  const newer = JSON.stringify({
    ...(await recordOf(directory)),
    formatVersion: 2,
  })
  await writeFile(join(directory, 'project.json'), newer)

  // Act
  const library = await open(join(work, 'shop'))
  await rename(join(work, 'shop'), join(work, 'store'))
  const renamed = await open(join(work, 'store'))

  // Assert
  assert.equal(library.key, key)
  assert.notEqual(renamed.key, key)
  assert.equal(await renamed.movedProject(), undefined)
  assert.equal(await readFile(join(directory, 'project.json'), 'utf8'), newer)
  assert.deepEqual(failures, [])
})

// Protects: a disk that fails for a moment making Codebook forget whose the replays are.
test('a project.json that the disk does not give is never written over, its library opens by the path and is never asked about', async (context) => {
  // Arrange
  const { work, learning, open } = await computer(context)
  const { key, directory } = await open(await project(join(work, 'shop')))
  await saveReplay({ directory })
  const noted = await recordOf(directory)
  const storage = libraryStorageAt(learning, {
    readFile: async () => {
      throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })
    },
  })

  // Act
  const library = await open(join(work, 'shop'), { storage })
  const inPlace = await recordOf(directory)
  await rename(join(work, 'shop'), join(work, 'store'))
  const renamed = await open(join(work, 'store'), { storage })

  // Assert
  assert.equal(library.key, key)
  assert.deepEqual(inPlace, noted)
  assert.equal(await renamed.movedProject(), undefined)
  // The disk answers again.
  assert.equal((await open(join(work, 'store'))).key, key)
})

// Protects: a folder in the file's place stopping the library, or a failure told at every start.
test('a folder in the place of project.json is left alone, and the library opens by the path', async (context) => {
  // Arrange
  const { work, learning, failures, open } = await computer(context)
  const path = await project(join(work, 'shop'))
  await mkdir(join(learning, sha256(path), 'project.json'), { recursive: true })

  // Act
  const library = await open(path)

  // Assert
  assert.equal(library.key, sha256(path))
  assert.deepEqual(await readdir(library.directory), ['project.json'])
  assert.deepEqual(failures, [])
})

// Protects: a storage that takes no new file keeping the replays from the learner.
test('a library opens although its project.json cannot be written, and the reason is told', async (context) => {
  // Arrange: a file stands where the folder of the libraries belongs, so no system lets anything be written.
  const { root, work, learning, failures, open } = await computer(context)
  const path = await project(join(work, 'shop'))
  await mkdir(join(root, 'storage'))
  await writeFile(learning, '')

  // Act
  const library = await open(path)

  // Assert
  assert.equal(library.key, sha256(path))
  assert.equal(failures.length, 1)
})

// Protects: a second window making a library of its own, or leaving a part of the note, while the first one still writes.
test('a window that opens a renamed project while another one still notes it has the same library, and the whole note stands at the end', async (context) => {
  // Arrange
  const { work, learning, failures, start, open } = await computer(context)
  const store = join(work, 'store')
  const { key } = await open(await project(join(work, 'shop'), 'the shop'))
  await rename(join(work, 'shop'), store)
  const { ino, birthtimeNs } = await stat(store, { bigint: true })

  // Act: the first window has its library already, and its note is not written yet.
  const first = await start(store)
  const second = await start(store)
  await Promise.all([first.noted, second.noted])

  // Assert
  assert.deepEqual([first.key, second.key], [key, key])
  const { folders, ...record } = await recordOf(first.directory)
  assert.deepEqual(
    folders.map(({ path, identity }) => ({ path, identity })),
    [
      {
        path: store,
        identity: { number: String(ino), createdAt: String(birthtimeNs) },
      },
    ],
  )
  assert.equal(typeof folders[0]?.seenAt, 'string')
  assert.deepEqual(record, {
    formatVersion: 1,
    commit: {
      first: git(store, 'rev-list', '--max-parents=0', 'HEAD'),
      place: '',
    },
  })
  assert.deepEqual(failures, [])
  // No half-written file and no lock is left.
  assert.deepEqual(await readdir(first.directory), ['project.json'])
  assert.deepEqual(await readdir(learning), [key])
})

// Protects: one of two folders losing its replays because the other window wrote its note from what it had read before.
test('two windows that open two folders of one project at once both stand in its library at the end', async (context) => {
  // Arrange: the renamed project and its new clone under the old name; the first window is held between reading the note and writing it.
  const { work, learning, start, open } = await computer(context)
  const before = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(before)
  await rename(join(work, 'shop'), join(work, 'store'))
  git(work, 'clone', '--quiet', 'store', 'shop')
  const hasRead = defer<void>(),
    mayWrite = defer<void>()
  let reads = 0
  const held = libraryStorageAt(learning, {
    readFile: async (path, limit) => {
      const bytes = await readRegularFileWithinLimit(path, limit)
      // The first reading is the choice of the library, the second one belongs to the note.
      if ((reads += 1) === 2) {
        hasRead.resolve()
        await mayWrite.promise
      }
      return bytes
    },
  })

  // Act
  const first = await start(join(work, 'store'), { storage: held })
  await hasRead.promise
  const second = await start(join(work, 'shop'))
  // Without the lock the second window is done by now.
  await settledWithin(second.noted, 300)
  mayWrite.resolve()
  await Promise.all([first.noted, second.noted])

  // Assert
  assert.deepEqual([first.key, second.key], [before.key, before.key])
  assert.deepEqual((await pathsIn(before.directory)).sort(), [
    join(work, 'shop'),
    join(work, 'store'),
  ])
})

// Protects: two windows of one project working in two libraries after the learner answered in one of them.
test('after Show them here in one of two windows the other one comes to the same library, by its own answer or its next start', async (context) => {
  // Arrange
  const { root, work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(before)
  const moved = await moveToAnotherDisk(
    join(work, 'shop'),
    join(root, 'disk', 'shop'),
  )
  const first = await open(moved),
    second = await open(moved)
  await Promise.all([first.movedProject(), second.movedProject()])

  // Act: the second window still shows the question, and the learner answers there as well.
  const inFirst = await first.showHere(before.key)
  const secondStartedAnew = await open(moved)
  const inSecond = await second.showHere(before.key)

  // Assert
  assert.deepEqual([inFirst, inSecond], ['done', 'done'])
  assert.equal(secondStartedAnew.key, before.key)
  assert.equal((await open(moved)).key, before.key)
  assert.deepEqual(await pathsIn(before.directory), [join(work, 'shop'), moved])
})

// Protects: a No that is given last in another window having no effect.
test('No in the other window after Show them here gives this folder its own library back', async (context) => {
  // Arrange
  const { root, work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(before)
  const moved = await moveToAnotherDisk(
    join(work, 'shop'),
    join(root, 'disk', 'shop'),
  )
  const first = await open(moved),
    second = await open(moved)
  await first.showHere(before.key)

  // Act
  await second.refuse(before.key)

  // Assert
  const next = await open(moved)
  assert.equal(next.key, second.key)
  assert.equal(await next.movedProject(), undefined)
  // Under another name it is asked, and not given the replays in silence.
  await rename(moved, join(root, 'disk', 'store'))
  const renamed = await open(join(root, 'disk', 'store'))
  assert.notEqual(renamed.key, before.key)
  assert.equal((await renamed.movedProject())?.key, before.key)
})

// Protects: a project on another disk, whose folder has another number there, reading as one without replays.
test('a repository on another disk is asked about its replays once its old folder is gone, and Show them here lists them from then on', async (context) => {
  // Arrange: the cited file was changed since, so the first commit alone tells.
  const { root, work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop'), 'the shop'))
  const study = await saveReplay(before)
  await writeFile(join(work, 'shop', 'src', 'cart.js'), 'changed since\n')
  const moved = await moveToAnotherDisk(
    join(work, 'shop'),
    join(root, 'disk', 'shop'),
  )

  // Act
  const opened = await open(moved)
  const question = await opened.movedProject()
  const answer = await opened.showHere(question!.key)

  // Assert
  assert.notEqual(opened.key, before.key)
  assert.equal(question?.path, join(work, 'shop'))
  assert.equal(answer, 'done')
  const next = await open(moved)
  assert.equal(next.key, before.key)
  assert.equal(
    await readFile(join(next.directory, 'a_b.study.v3.json'), 'utf8'),
    study,
  )
})

// Protects: the replays being given to another folder without the learner's word.
test('nothing changes until the learner answers', async (context) => {
  // Arrange
  const { root, work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(before)
  const record = await recordOf(before.directory)
  const moved = await moveToAnotherDisk(
    join(work, 'shop'),
    join(root, 'disk', 'shop'),
  )

  // Act
  await (await open(moved)).movedProject()

  // Assert
  assert.deepEqual(await recordOf(before.directory), record)
  assert.notEqual((await open(moved)).key, before.key)
})

// Protects: the same question at every start of the window after No, and another folder never being asked.
test('No is kept for this folder, and another folder of the project is still asked', async (context) => {
  // Arrange
  const { root, work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(before)
  const moved = await moveToAnotherDisk(
    join(work, 'shop'),
    join(root, 'disk', 'shop'),
  )
  const opened = await open(moved)

  // Act
  await opened.refuse((await opened.movedProject())!.key)

  // Assert
  assert.equal(await opened.movedProject(), undefined)
  assert.equal(await (await open(moved)).movedProject(), undefined)
  git(work, 'clone', '--quiet', moved, 'clone')
  const clone = await open(join(work, 'clone'))
  assert.equal((await clone.movedProject())?.key, before.key)
})

// Protects: an answer that comes after another window answered, or after the folder is back.
test('Show them here changes nothing once the old folder stands again', async (context) => {
  // Arrange
  const { work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(before)
  git(work, 'clone', '--quiet', 'shop', 'clone')
  await rename(join(work, 'shop'), join(work, 'away'))
  const opened = await open(join(work, 'clone'))
  const question = await opened.movedProject()
  await rename(join(work, 'away'), join(work, 'shop'))

  // Act
  const answer = await opened.showHere(question!.key)

  // Assert
  assert.equal(answer, 'not-asked')
  assert.equal((await open(join(work, 'shop'))).key, before.key)
})

// Protects: a question about a project that has nothing to show, or about somebody else's work.
test('a library without a replay and one of another project are not asked about', async (context) => {
  // Arrange
  const { work, open } = await computer(context)
  await open(await project(join(work, 'empty'), 'the shop'))
  const other = await open(await project(join(work, 'other'), 'the garden'))
  await writeFile(join(work, 'other', 'src', 'cart.js'), 'beds\n')
  await saveReplay(other)
  await writeFile(
    join(other.directory, 'cart.book.v2.json'),
    JSON.stringify({ anchors: [{ path: 'src/cart.js', hash: sha256('x') }] }),
  )
  git(work, 'clone', '--quiet', 'empty', 'clone')
  await deleteProject(join(work, 'empty'))
  await deleteProject(join(work, 'other'))

  // Act
  const question = await (await open(join(work, 'clone'))).movedProject()

  // Assert
  assert.equal(question, undefined)
})

// Protects: a project without a repository, which only its files can tell.
test('without a repository a cited file with the text that ran leads to the question', async (context) => {
  // Arrange
  const { root, work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop')))
  await saveReplay(before)
  const moved = await moveToAnotherDisk(
    join(work, 'shop'),
    join(root, 'disk', 'shop'),
  )

  // Act
  const question = await (await open(moved)).movedProject()

  // Assert
  assert.equal(question?.path, join(work, 'shop'))
})

// Protects: everybody who renamed a project before the update.
test('a library of an older version is asked about when the editor remembers its folder and the folder is gone', async (context) => {
  // Arrange: a name with a space and an accent is written in an address with escapes.
  const { work, open, rememberFolder, olderLibrary } = await computer(context)
  const path = join(work, 'my caf\u00e9')
  const older = await olderLibrary(path)
  await rememberFolder(join(work, 'another project'))
  await rememberFolder(path)
  const renamed = await project(join(work, 'store'))

  // Act
  const opened = await open(renamed)
  const question = await opened.movedProject()
  await opened.showHere(older.key)

  // Assert
  assert.equal(question?.path, path)
  assert.equal((await open(renamed)).key, older.key)
})

// Protects: a question about a project that still stands where it was.
test('a library of an older version is not asked about while its folder stands', async (context) => {
  // Arrange
  const { work, open, rememberFolder, olderLibrary } = await computer(context)
  const standing = await project(join(work, 'shop'), 'the shop')
  await olderLibrary(standing)
  await rememberFolder(standing)
  git(work, 'clone', '--quiet', 'shop', 'clone')

  // Act
  const opened = await open(join(work, 'clone'))

  // Assert
  assert.equal(await opened.movedProject(), undefined)
})

// Protects: a rename after the update needing an answer, or losing the list, because that project was not opened since.
test('a project of an older version that still stands is noted when any project is opened, so its later rename needs no question', async (context) => {
  // Arrange
  const { work, open, rememberFolder, olderLibrary } = await computer(context)
  const shop = await project(join(work, 'shop'))
  const older = await olderLibrary(shop)
  const study = await readFile(join(older.directory, 'a_b.study.v3.json'))
  await rememberFolder(shop)

  // Act: another project is opened with this version, and the older one only after its rename.
  await open(await project(join(work, 'garden')))
  await rename(shop, join(work, 'store'))
  const renamed = await open(join(work, 'store'))

  // Assert
  assert.equal(renamed.key, older.key)
  assert.deepEqual(
    await readFile(join(older.directory, 'a_b.study.v3.json')),
    study,
  )
})

// Protects: a project that was opened through a link: the library is named by the real path, and the editor remembers the other one.
test('a library of an older version is found when the editor remembers a link to its folder', async (context) => {
  // Arrange
  const { root, work, open, rememberFolder, olderLibrary } =
    await computer(context)
  await symlink(work, join(root, 'link'), 'junction')
  const older = await olderLibrary(join(work, 'shop'))
  await rememberFolder(join(root, 'link', 'shop'))

  // Act
  const question = await (
    await open(await project(join(work, 'store')))
  ).movedProject()

  // Assert
  assert.equal(question?.key, older.key)
})

// Protects: a file of the editor in another shape than today ending the start of the library, or being taken for a folder.
test('what the editor keeps of remote folders, workspaces and in any other shape is passed over', async (context) => {
  // Arrange
  const { work, learning, failures, open, remember, olderLibrary } =
    await computer(context)
  const path = join(work, 'shop')
  const older = await olderLibrary(path)
  for (const content of [
    JSON.stringify({ folder: `vscode-remote://ssh-remote%2Bhost${path}` }),
    JSON.stringify({ workspace: pathToFileURL(path).href }),
    JSON.stringify({ folder: [pathToFileURL(path).href] }),
    JSON.stringify({ folder: 'file://%zz' }),
    `${JSON.stringify({ folder: pathToFileURL(path).href })}${' '.repeat(20_000)}`,
    'null',
    '{ not JSON',
  ])
    await remember(content)

  // Act
  const opened = await open(await project(join(work, 'store')))

  // Assert
  assert.equal(await opened.movedProject(), undefined)
  assert.deepEqual(failures, [])
  assert.equal(
    (await readdir(join(learning, older.key))).includes('project.json'),
    false,
  )
})

// Protects: a No to an older version's library being asked again, or taking the library from the folder it belongs to.
test('No to a library of an older version is kept, and its own folder still opens it', async (context) => {
  // Arrange
  const { work, open, rememberFolder, olderLibrary } = await computer(context)
  const path = join(work, 'shop')
  const older = await olderLibrary(path)
  await rememberFolder(path)
  const copy = await project(join(work, 'copy'))
  const opened = await open(copy)

  // Act
  await opened.refuse((await opened.movedProject())!.key)

  // Assert
  assert.equal(await (await open(copy)).movedProject(), undefined)
  assert.equal((await open(await project(path))).key, older.key)
})

// Protects: the way back that the README names for replays whose folder the editor no longer remembers: the old name opens them, and from then on every name does.
test('the old name opens the library of an older version, also after the new name was opened with this version', async (context) => {
  // Arrange: the older version saved under the name shop, and this one opened the folder as store first.
  const { work, open, olderLibrary } = await computer(context)
  const older = await olderLibrary(join(work, 'shop'))
  await open(await project(join(work, 'store')))

  // Act
  await rename(join(work, 'store'), join(work, 'shop'))
  const underOldName = await open(join(work, 'shop'))
  await rename(join(work, 'shop'), join(work, 'store'))
  const underNewName = await open(join(work, 'store'))

  // Assert
  assert.equal(underOldName.key, older.key)
  assert.equal(underNewName.key, older.key)
})

// Protects: one of two lists that an older version made under two names of a project never being reached again.
test('a project with replays under two names shows under each name what was saved there', async (context) => {
  // Arrange
  const { work, open, olderLibrary } = await computer(context)
  const shop = await olderLibrary(join(work, 'shop')),
    store = await olderLibrary(join(work, 'store'))
  await project(join(work, 'store'))

  for (const [name, next, key] of [
    ['store', 'shop', store.key],
    ['shop', 'store', shop.key],
    ['store', 'shop', store.key],
  ] as const) {
    // Act
    const library = await open(join(work, name))
    await rename(join(work, name), join(work, next))

    // Assert
    assert.equal(library.key, key, name)
  }
})

// Protects: the replays of another repository being offered because both hold a file of the same template.
test('a repository with another first commit at the same path is another project: nothing is listed, and nothing is asked', async (context) => {
  // Arrange: the cited file has the text that ran.
  const { work, open } = await computer(context)
  const path = join(work, 'shop')
  const before = await open(await project(path, 'the shop'))
  await saveReplay(before)
  await deleteProject(path)
  await project(path, 'another shop')

  // Act
  const opened = await open(path)

  // Assert
  assert.notEqual(opened.key, before.key)
  assert.equal(await opened.movedProject(), undefined)
})

// Protects: a learner who clones a starter, saves replays and then gives it a history of its own: the replays stay, also after a new clone of that history.
test('a project that gets a new history keeps its library, and so does a clone of that history in its place', async (context) => {
  // Arrange
  const { root, work, open } = await computer(context)
  const path = join(work, 'shop')
  const before = await open(await project(path, 'the starter'))
  await saveReplay(before)
  await deleteProject(join(path, '.git'))
  await project(path, 'the first commit of its own')

  // Act
  const withNewHistory = await open(path)
  git(root, 'clone', '--quiet', path, 'origin')
  await deleteProject(path)
  git(work, 'clone', '--quiet', join(root, 'origin'), 'shop')
  const clonedAgain = await open(path)

  // Assert
  assert.equal(withNewHistory.key, before.key)
  assert.equal(clonedAgain.key, before.key)
})

// Protects: a path in a saved file leading Codebook to a file outside the opened project.
test('a cited path that leads out of the project is passed over', async (context) => {
  // Arrange: both cited files stand on the disk with the cited text, and neither lies in the project.
  const { root, work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop')))
  await saveReplay(before)
  const beside = join(root, 'disk', 'beside.js')
  await writeFile(
    join(before.directory, 'cart.book.v2.json'),
    JSON.stringify([
      { path: '../beside.js', hash: sha256(CART) },
      { path: beside, hash: sha256(CART) },
    ]),
  )
  const moved = await moveToAnotherDisk(
    join(work, 'shop'),
    join(root, 'disk', 'shop'),
  )
  await writeFile(beside, CART)

  // Act
  const question = await (await open(moved)).movedProject()

  // Assert
  assert.equal(question, undefined)
})

// Protects: the same way back once the editor remembered the old name, so the library was noted by its path alone.
test('a folder that gets its old name back opens the library of an older version whose folder was gone at the update', async (context) => {
  // Arrange
  const { work, open, rememberFolder, olderLibrary } = await computer(context)
  const older = await olderLibrary(join(work, 'shop'))
  await rememberFolder(join(work, 'shop'))
  await open(await project(join(work, 'store')))

  // Act
  await rename(join(work, 'store'), join(work, 'shop'))

  // Assert
  assert.equal((await open(join(work, 'shop'))).key, older.key)
})

// Protects: the commit and the time that a window noted for its own project being written over by another window, which read the libraries before.
test('a window that looks up older libraries leaves what another window noted meanwhile, and an empty library', async (context) => {
  // Arrange: the first window has read the libraries, and the second one opens the project before the first writes.
  const {
    work,
    learning,
    storage,
    open,
    rememberFolder,
    olderLibrary,
    editorFolders,
  } = await computer(context)
  const shop = await project(join(work, 'shop'), 'the shop'),
    empty = join(learning, sha256(join(work, 'empty')))
  const { directory } = await olderLibrary(shop)
  await mkdir(empty)
  await rememberFolder(shop)
  await rememberFolder(join(work, 'empty'))
  const readBefore = await storage.readLibraries()
  await open(shop)
  const noted = await recordOf(directory)

  // Act
  await noteOlderLibraries(readBefore, editorFolders, {
    storage,
    looks: outsideLooks,
  })

  // Assert
  assert.equal(typeof noted.commit, 'object')
  assert.deepEqual(await recordOf(directory), noted)
  assert.deepEqual(await readdir(empty), [])
})

// Protects: a shallow clone, whose first commit nobody knows, taking the replays that were saved at its path in silence, or hiding them.
test('a shallow clone in the place of the project is asked about the replays that were saved there', async (context) => {
  // Arrange
  const { root, work, open } = await computer(context)
  const origin = await project(join(root, 'origin'), 'the shop')
  await writeFile(join(origin, 'README.md'), 'The shop\n')
  git(origin, 'add', '.')
  git(origin, 'commit', '--quiet', '-m', 'say what it is')
  git(work, 'clone', '--quiet', origin, 'shop')
  const path = join(work, 'shop')
  const before = await open(path)
  await saveReplay(before)
  await deleteProject(path)
  git(
    work,
    'clone',
    '--quiet',
    '--depth',
    '1',
    pathToFileURL(origin).href,
    'shop',
  )

  // Act
  const shallow = await open(path)

  // Assert
  assert.notEqual(shallow.key, before.key)
  assert.deepEqual(await shallow.movedProject(), {
    key: before.key,
    path,
    reason: 'same-path',
  })
})

// Protects: one application of a repository being asked about the replays of another one beside it.
test('of a repository that was cloned somewhere else only the same folder in it is asked', async (context) => {
  // Arrange: the learner opened one of two applications, and both have the cited file.
  const { root, work, open } = await computer(context)
  const origin = join(root, 'origin')
  await project(join(origin, 'packages', 'app'))
  await project(join(origin, 'packages', 'web'))
  git(origin, 'init', '--quiet')
  git(origin, 'add', '.')
  git(origin, 'commit', '--quiet', '-m', 'the shop')
  git(work, 'clone', '--quiet', origin, 'shop')
  const before = await open(join(work, 'shop', 'packages', 'app'))
  await saveReplay(before)
  await deleteProject(join(work, 'shop'))
  git(work, 'clone', '--quiet', origin, 'store')

  // Act
  const app = await open(join(work, 'store', 'packages', 'app')),
    web = await open(join(work, 'store', 'packages', 'web'))

  // Assert
  assert.equal((await app.movedProject())?.key, before.key)
  assert.equal(await web.movedProject(), undefined)
})

// Protects: replays that no question leads to because something still stands where their folder was.
test('a folder counts as gone when it is empty, a link to the opened project or another clone', async (context) => {
  for (const [left, leave] of [
    [
      'the old folder without its files',
      async (from: string): Promise<void> => {
        await rename(`${from}-emptied`, from)
      },
    ],
    [
      'a link to the opened project',
      async (from: string, to: string): Promise<void> => {
        await deleteProject(`${from}-emptied`)
        await symlink(to, from, 'junction')
      },
    ],
    [
      'another clone',
      async (from: string, to: string): Promise<void> => {
        await deleteProject(`${from}-emptied`)
        git(dirname(from), 'clone', '--quiet', to, 'shop')
      },
    ],
  ] as const) {
    // Arrange: the files move to another disk, and the folder they were in stays for a moment.
    const { root, work, open } = await computer(context)
    const shop = join(work, 'shop'),
      moved = join(root, 'disk', 'shop')
    const before = await open(await project(shop, 'the shop'))
    await saveReplay(before)
    await cp(shop, moved, { recursive: true, preserveTimestamps: true })
    for (const name of await readdir(shop))
      await deleteProject(join(shop, name))
    await rename(shop, `${shop}-emptied`)
    await leave(shop, moved)

    // Act
    const question = await (await open(moved)).movedProject()

    // Assert
    assert.deepEqual(
      question,
      { key: before.key, path: join(work, 'shop'), reason: 'folder-gone' },
      left,
    )
  }
})

// Protects: a question about a project on a disk that only does not answer now.
test('a project whose folder cannot be looked at is not called gone', async (context) => {
  // Arrange
  const { root, work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(before)
  const moved = await moveToAnotherDisk(
    join(work, 'shop'),
    join(root, 'disk', 'shop'),
  )
  const looks: OutsideLooks = {
    ...outsideLooks,
    folderAt: async () => 'unknown',
  }

  // Act
  const question = await (await open(moved, { looks })).movedProject()

  // Assert
  assert.equal(question, undefined)
})

// Protects: a tool that gives a folder an older time, which APFS takes for the time of its making as well: the project would be another one.
test('a folder that reads as made earlier is the same one at its path, and not at another path', async (context) => {
  for (const [name, isSame] of [
    ['shop', true],
    ['store', false],
  ] as const) {
    // Arrange: the note holds a later time than the folder has.
    const { work, open } = await computer(context)
    const before = await open(await project(join(work, 'shop')))
    const record = await recordOf(before.directory)
    const made = record.folders[0]!.identity!
    await writeFile(
      join(before.directory, 'project.json'),
      JSON.stringify({
        ...record,
        folders: [
          {
            path: join(work, 'shop'),
            identity: { ...made, createdAt: `${made.createdAt}0` },
          },
        ],
      }),
    )
    if (name !== 'shop') await rename(join(work, 'shop'), join(work, name))

    // Act
    const after = await open(join(work, name))

    // Assert
    assert.equal(after.key === before.key, isSame, name)
    assert.deepEqual(
      (await recordOf(after.directory)).folders.map(({ identity }) => identity),
      [made],
      name,
    )
  }
})

// Protects: a No that follows a folder to every name it ever gets, so a wrong answer could not be taken back.
test('No is kept under the name the folder had: under another name it is asked again', async (context) => {
  // Arrange
  const { root, work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(before)
  const moved = await moveToAnotherDisk(
    join(work, 'shop'),
    join(root, 'disk', 'shop'),
  )
  await (await open(moved)).refuse(before.key)

  // Act
  const refused = await (await open(moved)).movedProject()
  await rename(moved, join(root, 'disk', 'store'))
  const renamed = await open(join(root, 'disk', 'store'))

  // Assert
  assert.equal(refused, undefined)
  assert.equal((await renamed.movedProject())?.key, before.key)
})

// Protects: the way back from a wrong No that the README names.
test('a folder that said No and gets the old name of the project lists its replays', async (context) => {
  // Arrange
  const { root, work, open } = await computer(context)
  const shop = join(work, 'shop')
  const before = await open(await project(shop, 'the shop'))
  await saveReplay(before)
  const moved = await moveToAnotherDisk(shop, join(root, 'disk', 'shop'))
  await (await open(moved)).refuse(before.key)

  // Act
  await rename(moved, shop)

  // Assert
  assert.equal((await open(shop)).key, before.key)
})

// Protects: a library that was noted anew, or a No that was kept, for a question that another window has answered.
test('No keeps nothing once the question no longer stands', async (context) => {
  // Arrange
  const { work, open } = await computer(context)
  const before = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(before)
  git(work, 'clone', '--quiet', 'shop', 'clone')
  await rename(join(work, 'shop'), join(work, 'away'))
  const opened = await open(join(work, 'clone'))
  const question = await opened.movedProject()
  await rename(join(work, 'away'), join(work, 'shop'))
  const noted = await recordOf(before.directory)

  // Act
  await opened.refuse(question!.key)

  // Assert
  assert.deepEqual(await recordOf(before.directory), noted)
})

// Protects: a learner who said No being asked again at once, by a search that had read the libraries before the answer was written.
test('a search that began before No finds nothing afterwards', async (context) => {
  // Arrange: a second reading of the list begins while the answer is written, and ends after it.
  const { work, open, storage } = await computer(context)
  const before = await open(await project(join(work, 'shop'), 'the shop'))
  await saveReplay(before)
  await moveToAnotherDisk(join(work, 'shop'), join(work, 'disk', 'shop'))
  const hasRead = defer<void>(),
    goesOn = defer<void>()
  let question: Awaited<ReturnType<ProjectLibrary['movedProject']>>
  let secondReading: ReturnType<ProjectLibrary['movedProject']> | undefined
  const library: ProjectLibrary = await open(join(work, 'disk', 'shop'), {
    storage: {
      ...storage,
      holdsReplays: async (key) => {
        if (secondReading) {
          hasRead.resolve()
          await goesOn.promise
        }
        return storage.holdsReplays(key)
      },
      changeRecord: async (key, change) => {
        if (question) {
          secondReading = library.movedProject()
          await hasRead.promise
        }
        return storage.changeRecord(key, change)
      },
    },
  })
  question = await library.movedProject()

  // Act
  const answer = await library.refuse(question!.key)
  goesOn.resolve()

  // Assert
  assert.equal(answer, 'done')
  assert.equal(await secondReading, undefined)
  assert.equal(library.lastFound, undefined)
})

// Protects: an empty library, which every start of a window makes, hiding the replays of the same folder or of the same project at this path.
test('an empty library never stands in the way of one with replays', async (context) => {
  // Arrange: the folder has its replays from the time it was called shop, and an empty library was used last under the name store.
  const { root, work, learning, open } = await computer(context)
  const shop = join(work, 'shop'),
    store = join(work, 'store'),
    empty = join(learning, sha256(store))
  const saved = await open(await project(shop, 'the shop'))
  await saveReplay(saved)
  await rename(shop, store)
  const record = await recordOf(saved.directory)
  await mkdir(empty)
  await writeFile(
    join(empty, 'project.json'),
    JSON.stringify({
      ...record,
      folders: [
        {
          ...record.folders[0],
          path: store,
          seenAt: '2099-01-01T00:00:00.000Z',
        },
      ],
    }),
  )

  // Act: the folder itself, and then a clone in its place.
  const same = await open(store)
  git(root, 'clone', '--quiet', store, 'origin')
  await deleteProject(store)
  git(work, 'clone', '--quiet', join(root, 'origin'), 'store')
  const clone = await open(store)

  // Assert
  assert.equal(same.key, saved.key)
  assert.equal(clone.key, saved.key)
})

// Protects: of two projects that are gone the one the learner used long ago being asked about first, or the wrong one being given at one path.
test('the project that was opened last is asked about first', async (context) => {
  // Arrange: two clones, both gone, with replays of their own; the names are in the other order.
  const { root, work, open } = await computer(context)
  const origin = await project(join(root, 'origin'), 'the shop')
  git(work, 'clone', '--quiet', origin, 'z-earlier')
  git(work, 'clone', '--quiet', origin, 'a-later')
  await saveReplay(await open(join(work, 'z-earlier')))
  const later = await open(join(work, 'a-later'))
  await saveReplay(later)
  await deleteProject(join(work, 'z-earlier'))
  await deleteProject(join(work, 'a-later'))
  git(work, 'clone', '--quiet', origin, 'store')

  // Act
  const question = await (await open(join(work, 'store'))).movedProject()

  // Assert
  assert.equal(question?.key, later.key)
})

// Protects: a library of an older version losing its folder for good because its disk did not answer at the first start.
test('a library of an older version whose folder cannot be looked at is noted by a later window', async (context) => {
  // Arrange
  const { work, open, rememberFolder, olderLibrary } = await computer(context)
  const shop = await project(join(work, 'shop'))
  const older = await olderLibrary(shop)
  await rememberFolder(shop)
  const garden = await project(join(work, 'garden'))

  // Act
  await open(garden, {
    looks: { ...outsideLooks, folderAt: async () => 'unknown' },
  })
  const afterFirst = await readdir(older.directory)
  await open(garden)

  // Assert
  assert.equal(afterFirst.includes('project.json'), false)
  assert.deepEqual(await pathsIn(older.directory), [shop])
})

// Protects: every learner on Windows: the editor writes the drive letter small, and the library was named by the real path with a capital one.
test('the address of a folder in the list of the editor is read as its real path is written', () => {
  // Act
  const onWindows = pathOfAddress('file:///c%3A/work/my%20shop', true)
  const onAServer = pathOfAddress('file://server/share/shop', true)
  const onMac = pathOfAddress('file:///Users/ada/c%3A/shop', false)

  // Assert
  assert.equal(onWindows, 'C:\\work\\my shop')
  assert.equal(onAServer, '\\\\server\\share\\shop')
  assert.equal(onMac, '/Users/ada/c:/shop')
})

// Protects: a learner who says No by mistake to replays that nothing but the path leads to, and who could never be asked again.
test('a folder that said No is asked again once it was opened under another name and has its name back', async (context) => {
  // Arrange: another project without Git lay here before, and no file tells.
  const { work, open } = await computer(context)
  const shop = join(work, 'shop'),
    store = join(work, 'store')
  const before = await open(await project(shop))
  await saveReplay(before, 'a text that was changed since\n')
  await deleteProject(shop)
  await project(shop)
  await (await open(shop)).refuse(before.key)

  // Act
  const refused = await (await open(shop)).movedProject()
  await rename(shop, store)
  await open(store)
  await rename(store, shop)
  const again = await (await open(shop)).movedProject()

  // Assert
  assert.equal(refused, undefined)
  assert.equal(again?.key, before.key)
})

// Protects: a list of libraries that the disk does not give for a moment passing for an empty one: this folder would be noted as the owner of whatever lies at its path.
test('when the list of libraries cannot be read, the library of the path opens and nothing is noted', async (context) => {
  // Arrange: another project under the old name of a renamed one.
  const { work, learning, failures, open } = await computer(context)
  const shop = join(work, 'shop')
  const renamed = await open(await project(shop, 'the shop'))
  await rename(shop, join(work, 'store'))
  await open(join(work, 'store'))
  const noted = await recordOf(renamed.directory)
  await project(shop, 'another shop')
  const storage = libraryStorageAt(learning, {
    readDirectory: async () => {
      throw Object.assign(new Error('EIO: i/o error, scandir'), { code: 'EIO' })
    },
  })

  // Act
  const library = await open(shop, { storage })

  // Assert
  assert.equal(library.key, sha256(shop))
  assert.equal(failures.length, 1)
  assert.deepEqual(await recordOf(renamed.directory), noted)
})

// Protects: an editor with a thousand libraries opening a thousand files at once, more than the system gives one process.
test('at most sixteen notes are read at the same time', async (context) => {
  // Arrange
  const { learning } = await computer(context)
  for (let index = 0; index < 40; index += 1)
    await mkdir(join(learning, sha256(`project ${index}`)), { recursive: true })
  let open = 0,
    most = 0
  const storage = libraryStorageAt(learning, {
    readFile: async () => {
      open += 1
      most = Math.max(most, open)
      await nextTurn()
      open -= 1
      return undefined
    },
  })

  // Act
  const libraries = await storage.readLibraries()

  // Assert
  assert.equal(libraries.length, 40)
  assert.equal(most, 16)
})
