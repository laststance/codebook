import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import * as fileSystem from 'node:fs/promises'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import type * as MakePrivateAgentFolderModule from '../utils/makePrivateAgentFolder'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32' }

/** The open flags of a system without `O_NOFOLLOW` and `O_DIRECTORY`, as Windows has them; handed to the function, it takes the way it takes there on every system. */
const FLAGS_WITHOUT_NOFOLLOW = { O_RDONLY: constants.O_RDONLY }

/** The open flags of a system that can refuse a link but has no `O_DIRECTORY`, so the open itself does not tell a folder from a file. */
const FLAGS_WITHOUT_DIRECTORY = {
  O_RDONLY: constants.O_RDONLY,
  O_NOFOLLOW: constants.O_NOFOLLOW,
}

/**
 * Makes a temporary storage folder that is removed with the test, and the paths the tests use inside it.
 * @param context - The test, which removes the folder afterwards.
 * @returns The storage folder, the agent path inside it (not created) and a folder outside it that stands for what a link leads to, with the mode 0o755 so that a change of its mode shows.
 * @example const { agentFolder, elsewhere } = await agentPaths(context)
 */
async function agentPaths(context: TestContext) {
  const storage = await mkdtemp(join(tmpdir(), 'codebook-agent-folder-'))
  context.after(() => removeTestFolder(storage))
  const elsewhere = join(storage, 'elsewhere')
  await mkdir(elsewhere)
  await chmod(elsewhere, 0o755)
  return { storage, agentFolder: join(storage, 'storage', 'agent'), elsewhere }
}

/**
 * Loads the function with stand-ins for `node:fs/promises`, so a test can change what stands at a path at one chosen call, as a second process would between two calls of the function.
 * @param stand - The calls to replace; each receives the real call and the arguments and answers what the real call answers.
 * @returns The loaded module.
 * @example const loaded = await loadWith({ lstat: async (real, ...args) => real(...args) })
 */
async function loadWith(stand: {
  lstat?: (
    real: typeof fileSystem.lstat,
    ...args: Parameters<typeof fileSystem.lstat>
  ) => Promise<unknown>
  realpath?: (
    real: typeof fileSystem.realpath,
    ...args: Parameters<typeof fileSystem.realpath>
  ) => Promise<unknown>
}) {
  return loadModule<typeof MakePrivateAgentFolderModule>(
    resolve(__dirname, '../utils/makePrivateAgentFolder.js'),
    {
      'node:fs/promises': {
        ...fileSystem,
        ...(stand.lstat && {
          lstat: (...args: Parameters<typeof fileSystem.lstat>) =>
            stand.lstat!(fileSystem.lstat, ...args),
        }),
        ...(stand.realpath && {
          realpath: (...args: Parameters<typeof fileSystem.realpath>) =>
            stand.realpath!(fileSystem.realpath, ...args),
        }),
      },
    },
    { Error },
  )
}

/** The message of the error a promise ends with; `undefined` when it ends well. @example await messageOf(Promise.reject(new Error('x'))) // => 'x' */
const messageOf = (promise: Promise<unknown>): Promise<string | undefined> =>
  promise.then(
    () => undefined,
    (error: Error) => error.message,
  )

/** The sentence of a path where a link stands. */
const linkSentence = (path: string): string =>
  `Agent folder is not a regular directory: ${path}. That path is a link, and Codebook writes through no link. Put the folder it points to in the link's place, or remove the link (Codebook then makes an empty folder there), then try again.`

/** The sentence of a path where something stands that is no folder. */
const notFolderSentence = (path: string): string =>
  `Agent folder is not a regular directory: ${path}. What stands at that path is not a folder. Rename it or move it elsewhere, then try again.`

// Value: protects=the normal start of every editor: a missing agent folder is made with its missing parents and limited to its owner, and the answer names the folder's identity; fails_when=the folder is not made, keeps the system's default mode or the answer names another folder; no_claim=Windows, which has no owner-only mode
test(
  'a missing agent folder is made with its parents and limited to its owner',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    const { makePrivateAgentFolder } = await loadWith({})
    // Act
    const identity = await makePrivateAgentFolder(agentFolder)
    // Assert
    const made = await stat(agentFolder, { bigint: true })
    assert.equal(made.isDirectory(), true)
    assert.equal(Number(made.mode & 0o777n), 0o700)
    // The object comes from the loaded module's own realm, so its two numbers are compared one by one.
    assert.equal(identity.dev, made.dev)
    assert.equal(identity.ino, made.ino)
  },
)

// Value: protects=an agent folder an earlier version or another tool left open to others: the start limits it to its owner before the bearer descriptor goes in; fails_when=an existing folder keeps its wider mode; no_claim=Windows
test(
  'an existing agent folder that others could read is limited to its owner',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    await mkdir(agentFolder, { recursive: true })
    await chmod(agentFolder, 0o755)
    const { makePrivateAgentFolder } = await loadWith({})
    // Act
    await makePrivateAgentFolder(agentFolder)
    // Assert
    assert.equal((await stat(agentFolder)).mode & 0o777, 0o700)
  },
)

// Value: protects=a learner whose agent path holds a plain file: the start ends with the sentence that names the folder and says what to do, not the system's `EEXIST: file already exists, mkdir`, and the file stays as it was; fails_when=the raw system error is shown, or the file is replaced or changed; no_claim=how the editor shows the sentence
test('a file at the agent path is refused with the folder sentence and stays as it was', async (context) => {
  // Arrange
  const { agentFolder } = await agentPaths(context)
  await mkdir(join(agentFolder, '..'))
  await writeFile(agentFolder, 'not a folder')
  const { makePrivateAgentFolder } = await loadWith({})
  // Act
  const failure = await messageOf(makePrivateAgentFolder(agentFolder))
  // Assert
  assert.equal(failure, notFolderSentence(agentFolder))
  assert.equal(await readFile(agentFolder, 'utf8'), 'not a folder')
})

// Value: protects=the private agent folder behind a link on either way the system opens a path: the link is refused with its sentence and the folder it leads to keeps its mode and stays empty; fails_when=the mode change or anything else goes to the linked folder; no_claim=Windows junctions; the Windows way is taken by handing the function the flags Windows has
for (const [way, flags] of [
  ['with O_NOFOLLOW', constants],
  ['without O_NOFOLLOW', FLAGS_WITHOUT_NOFOLLOW],
] as const) {
  test(
    `a link at the agent path is refused and the linked folder is left alone, ${way}`,
    POSIX_ONLY,
    async (context) => {
      // Arrange
      const { agentFolder, elsewhere } = await agentPaths(context)
      await mkdir(join(agentFolder, '..'))
      await symlink(elsewhere, agentFolder)
      const { makePrivateAgentFolder } = await loadWith({})
      // Act
      const failure = await messageOf(
        makePrivateAgentFolder(agentFolder, flags),
      )
      // Assert
      assert.equal(failure, linkSentence(agentFolder))
      assert.equal((await stat(elsewhere)).mode & 0o777, 0o755)
      assert.deepEqual(await readdir(elsewhere), [])
    },
  )
}

// Value: protects=the mode change of the private agent folder against a swap between the look and the change: a folder that becomes a link right after the look is refused when the folder is opened, and the folder the link leads to keeps its mode; fails_when=the mode change follows the link and limits another folder (the descriptor is then written there); why_new=the test above puts the link there before the call, so a look at the path alone passes it; seam=the look at the path (stand-in) swaps the folder for a link right after it answers; no_claim=Windows, which has no `O_NOFOLLOW`
test(
  'a folder that becomes a link right after the look is refused and the linked folder keeps its mode',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder, elsewhere } = await agentPaths(context)
    await mkdir(agentFolder, { recursive: true })
    let swapped = false
    const { makePrivateAgentFolder } = await loadWith({
      lstat: async (real, ...args) => {
        const answer = await real(...args)
        if (!swapped) {
          swapped = true
          // not cleanup: the race swaps the checked agent folder for something else at this step.
          await rm(agentFolder, { recursive: true })
          await symlink(elsewhere, agentFolder)
        }
        return answer
      },
    })
    // Act
    const failure = await messageOf(makePrivateAgentFolder(agentFolder))
    // Assert
    assert.equal(failure, linkSentence(agentFolder))
    assert.equal((await stat(elsewhere)).mode & 0o777, 0o755)
  },
)

// Value: protects=the check through the opened folder: a file that takes the path right after the look is refused by the opened handle where the open itself cannot tell a folder from a file, and the file is not changed; fails_when=a mode change is applied to the file or the answer names a file as the folder; no_claim=a system whose open refuses a file by itself (the test above takes that way)
test(
  'a file that takes the path right after the look is refused through the opened handle',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    await mkdir(agentFolder, { recursive: true })
    let swapped = false
    const { makePrivateAgentFolder } = await loadWith({
      lstat: async (real, ...args) => {
        const answer = await real(...args)
        if (!swapped) {
          swapped = true
          // not cleanup: the race swaps the checked agent folder for something else at this step.
          await rm(agentFolder, { recursive: true })
          await writeFile(agentFolder, 'taken')
          // Set after the write: a umask such as 077 narrows the mode the write asks for.
          await chmod(agentFolder, 0o644)
        }
        return answer
      },
    })
    // Act
    const failure = await messageOf(
      makePrivateAgentFolder(agentFolder, FLAGS_WITHOUT_DIRECTORY),
    )
    // Assert
    assert.equal(failure, notFolderSentence(agentFolder))
    assert.equal((await stat(agentFolder)).mode & 0o777, 0o644)
  },
)

// Value: protects=the caller's later `realpath` of the agent folder, which every descriptor write follows: when the path names another folder than the one limited to its owner, the start is refused with the folder sentence instead of writing the bearer descriptor there; fails_when=the function answers while the path leads to a folder it did not check; why_new=the swap here comes after the checks of the opened folder, which the swap tests above cannot reach; seam=the resolution of the path (stand-in) swaps the folder for a link right before it answers; no_claim=Windows junctions
test(
  'an agent folder that is swapped for a link after it was checked is refused before the caller writes into it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder, elsewhere } = await agentPaths(context)
    let swapped = false
    const { makePrivateAgentFolder } = await loadWith({
      realpath: async (real, ...args) => {
        if (!swapped) {
          swapped = true
          // not cleanup: the race swaps the checked agent folder for something else at this step.
          await rm(agentFolder, { recursive: true })
          await symlink(elsewhere, agentFolder)
        }
        return real(...args)
      },
    })
    // Act
    const failure = await messageOf(makePrivateAgentFolder(agentFolder))
    // Assert
    assert.equal(failure, linkSentence(agentFolder))
    assert.deepEqual(await readdir(elsewhere), [])
  },
)
