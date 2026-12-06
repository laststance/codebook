import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import * as fileSystem from 'node:fs/promises'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { clearFolderAccessControl } from '../utils/clearFolderAccessControl'
import type * as MakePrivateAgentFolderModule from '../utils/makePrivateAgentFolder'
import type { BoundedQueryRunner } from '../utils/runBoundedQuery'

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
  open?: (
    real: typeof fileSystem.open,
    ...args: Parameters<typeof fileSystem.open>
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
        ...(stand.open && {
          open: (...args: Parameters<typeof fileSystem.open>) =>
            stand.open!(fileSystem.open, ...args),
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

/** How the launcher's folder is named: the wording `placeClaudeLauncher` gives. */
const LAUNCHER_WORDING = {
  subject: "Codebook's launcher folder",
  saysAnotherFolderTookThePath: true,
}

/** The sentence of a path where a link stands, for the launcher's folder. */
const launcherLinkSentence = (path: string): string =>
  `Codebook's launcher folder is not a regular directory: ${path}. That path is a link, and Codebook writes through no link. Put the folder it points to in the link's place, or remove the link (Codebook then makes an empty folder there), then try again.`

/** The sentence of a path that another real folder took after the folder was limited, for the launcher's folder. */
const launcherTakenSentence = (path: string): string =>
  `Codebook's launcher folder changed while Codebook was working in it: ${path}. Another folder took that path. Try again, and if it happens again, stop whatever replaces that folder.`

/** The message and the system `code` of the error a promise ends with; `undefined` when it ends well. @example await failureOf(Promise.reject(Object.assign(new Error('x'), { code: 'EPERM' }))) // => { message: 'x', code: 'EPERM' } */
const failureOf = (
  promise: Promise<unknown>,
): Promise<{ message: string; code?: string } | undefined> =>
  promise.then(
    () => undefined,
    (error: Error & { code?: string }) => ({
      message: error.message,
      code: error.code,
    }),
  )

// Value: protects=the learner who has a link where the folder of another entry (the launcher's folder) should stand: the refusal names that folder in the wording its caller gives and not "Agent folder"; fails_when=the sentence says "Agent folder" for a folder that holds a launcher; no_claim=the agent folder's own wording (the tests above), and how the editor shows the sentence
test(
  'a link at a folder named by its caller is refused with the caller\'s name for the folder, not "Agent folder"',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder, elsewhere } = await agentPaths(context)
    await mkdir(join(agentFolder, '..'))
    await symlink(elsewhere, agentFolder)
    const { makePrivateAgentFolder } = await loadWith({})
    // Act
    const failure = await messageOf(
      makePrivateAgentFolder(agentFolder, constants, LAUNCHER_WORDING),
    )
    // Assert
    assert.equal(failure, launcherLinkSentence(agentFolder))
    assert.equal((await stat(elsewhere)).mode & 0o777, 0o755)
  },
)

// Value: protects=the learner whose launcher folder was replaced by another real folder while Codebook worked in it: the sentence says that another folder took the path, not that "What stands at that path is not a folder"; fails_when=the sentence calls a real folder no folder; why_new=every refusal test above swaps in a link or a file, which the old sentence tells right; seam=the resolution of the path (stand-in) moves the folder aside and puts an empty folder in its place right before it answers; no_claim=the agent folder, whose sentence for a replaced folder stays as its start tests pin it
test(
  'a real folder that takes the path after the check is refused as another folder that took it, not as no folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    let swapped = false
    const { makePrivateAgentFolder } = await loadWith({
      realpath: async (real, ...args) => {
        if (!swapped) {
          swapped = true
          // not cleanup: the race moves the checked folder away and puts another folder in its place at this step.
          await rename(agentFolder, `${agentFolder}-moved-aside`)
          await mkdir(agentFolder)
        }
        return real(...args)
      },
    })
    // Act
    const failure = await messageOf(
      makePrivateAgentFolder(agentFolder, constants, LAUNCHER_WORDING),
    )
    // Assert
    assert.equal(failure, launcherTakenSentence(agentFolder))
    assert.deepEqual(await readdir(agentFolder), [])
  },
)

// Value: protects=the learner whose folder was swapped for a link to nothing after its checks: the refusal is the folder's sentence for a link, not the raw `ENOENT: no such file or directory, realpath`; fails_when=the raw system error is shown, which names no folder and no step; seam=the resolution of the path (stand-in) swaps the folder for a link to a path that does not exist right before it answers; no_claim=Windows junctions
test(
  'a folder swapped for a link to nothing after its checks is refused with the folder sentence, not a raw realpath error',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder, storage } = await agentPaths(context)
    let swapped = false
    const { makePrivateAgentFolder } = await loadWith({
      realpath: async (real, ...args) => {
        if (!swapped) {
          swapped = true
          // not cleanup: the race swaps the checked folder for a link to nothing at this step.
          await rm(agentFolder, { recursive: true })
          await symlink(join(storage, 'does-not-exist'), agentFolder)
        }
        return real(...args)
      },
    })
    // Act
    const failure = await messageOf(
      makePrivateAgentFolder(agentFolder, constants, LAUNCHER_WORDING),
    )
    // Assert
    assert.equal(failure, launcherLinkSentence(agentFolder))
  },
)

// Value: protects=the learner whose folder was removed after its checks: the refusal names the folder and says nothing stands there, not the raw `ENOENT`; fails_when=the raw system error is shown; seam=the resolution of the path (stand-in) removes the folder right before it answers; no_claim=what a retry makes (the folder step makes the missing folder, as the sentence says)
test(
  'a folder removed after its checks is refused with a sentence that says nothing stands at the path, not a raw realpath error',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    let swapped = false
    const { makePrivateAgentFolder } = await loadWith({
      realpath: async (real, ...args) => {
        if (!swapped) {
          swapped = true
          // not cleanup: the race removes the checked folder at this step.
          await rm(agentFolder, { recursive: true })
        }
        return real(...args)
      },
    })
    // Act
    const failure = await messageOf(
      makePrivateAgentFolder(agentFolder, constants, LAUNCHER_WORDING),
    )
    // Assert
    assert.equal(
      failure,
      `Codebook's launcher folder is gone: ${agentFolder}. Nothing stands at that path. Try again, and Codebook makes the folder again.`,
    )
  },
)

// Value: protects=the learner whose folder their account cannot open (no right to read it): the error names the folder and says what to change, keeps the system's `EACCES` as its `code`, and does not show the bare system error; fails_when=the message carries no path, or `code` is lost for a caller that branches on it; no_claim=a system that has no owner-only mode (Windows); an account that is root, which opens any folder
test(
  'a folder the account cannot open is refused with a sentence that names the folder and keeps the EACCES code',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    await mkdir(agentFolder, { recursive: true })
    await chmod(agentFolder, 0o300)
    const { makePrivateAgentFolder } = await loadWith({})
    // Act
    const failure = await failureOf(
      makePrivateAgentFolder(agentFolder, constants, LAUNCHER_WORDING),
    )
    // Assert
    assert.deepEqual(failure, {
      message: `Codebook's launcher folder could not be opened and limited to your account: ${agentFolder}. The system said: EACCES: permission denied, open '${agentFolder}'. Your account needs to own that folder and be allowed to open it. Change that, or move the folder elsewhere, then try again.`,
      code: 'EACCES',
    })
  },
)

// Value: protects=the learner whose folder another account owns, where the mode change through the opened folder fails with `EPERM: operation not permitted, fchmod` and no path: the error names the folder, keeps `EPERM` as its `code`, and does not show the bare system error; fails_when=the message carries no path, or `code` is lost; seam=the open (stand-in) hands back the real opened folder whose mode change throws `EPERM`, since a test cannot make another account own a folder; no_claim=the system's own text for a real foreign folder
test(
  'a folder whose mode the account may not change is refused with a sentence that names the folder and keeps the EPERM code',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    await mkdir(agentFolder, { recursive: true })
    const { makePrivateAgentFolder } = await loadWith({
      open: async (real, ...args) => {
        const handle = await real(...args)
        return {
          stat: (...statArgs: Parameters<typeof handle.stat>) =>
            handle.stat(...statArgs),
          chmod: () =>
            Promise.reject(
              Object.assign(
                new Error('EPERM: operation not permitted, fchmod'),
                { code: 'EPERM' },
              ),
            ),
          close: (): Promise<void> => handle.close(),
        }
      },
    })
    // Act
    const failure = await failureOf(
      makePrivateAgentFolder(agentFolder, constants, LAUNCHER_WORDING),
    )
    // Assert
    assert.deepEqual(failure, {
      message: `Codebook's launcher folder could not be opened and limited to your account: ${agentFolder}. The system said: EPERM: operation not permitted, fchmod. Your account needs to own that folder and be allowed to open it. Change that, or move the folder elsewhere, then try again.`,
      code: 'EPERM',
    })
  },
)

// Value: protects=the learner whose folder path cannot be resolved for a reason that is no link and no vanished folder (EACCES): the caller gets the system's own error, not "Nothing stands at that path"; fails_when=every resolution error is worded as a folder that is gone or a link; why_new=the tests above throw only ENOENT, the code of a link to nothing or a removed folder; seam=none; no_claim=a real parent without search rights (a stand-in throws the error)
test(
  'a resolution of the folder path that fails with EACCES reaches the caller as the system worded it, not as a folder that is gone',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    const { makePrivateAgentFolder } = await loadWith({
      realpath: () =>
        Promise.reject(
          Object.assign(
            new Error(`EACCES: permission denied, lstat '${agentFolder}'`),
            { code: 'EACCES' },
          ),
        ),
    })
    // Act
    const failure = await failureOf(
      makePrivateAgentFolder(agentFolder, constants, LAUNCHER_WORDING),
    )
    // Assert
    assert.deepEqual(failure, {
      message: `EACCES: permission denied, lstat '${agentFolder}'`,
      code: 'EACCES',
    })
  },
)

// Value: protects=the learner whose folder was swapped after its checks for a link that leads round to itself: the refusal is the folder's sentence for a link, not the raw `ELOOP: too many symbolic links`; fails_when=ELOOP stops counting as a path that leads nowhere; why_new=the swap tests above lead the link to nothing (ENOENT) or to a folder; seam=none; no_claim=Windows junctions
test(
  'a folder swapped for a link that leads round to itself after its checks is refused with the folder sentence, not a raw ELOOP error',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    let swapped = false
    const { makePrivateAgentFolder } = await loadWith({
      realpath: async (real, ...args) => {
        if (!swapped) {
          swapped = true
          // not cleanup: the race swaps the checked folder for a link to its own path at this step.
          await rm(agentFolder, { recursive: true })
          await symlink(agentFolder, agentFolder)
        }
        return real(...args)
      },
    })
    // Act
    const failure = await messageOf(
      makePrivateAgentFolder(agentFolder, constants, LAUNCHER_WORDING),
    )
    // Assert
    assert.equal(failure, launcherLinkSentence(agentFolder))
  },
)

// Value: protects=the folder step against a real folder that takes the path between the look and the mode change, on either way the system opens a path: the folder that is limited must be the one the look found, so the other folder is refused with the sentence that another folder took the path and keeps its mode; fails_when=the opened folder (or, without O_NOFOLLOW, the folder the path names) is limited and trusted though the look found another one; why_new=the swap tests above swap in a link or a file, which the open or the look refuses by kind; seam=the look at the path (stand-in) moves the folder aside and makes another folder with mode 0o755 in its place right after it answers; no_claim=Windows itself, whose way is taken by handing the function the flags Windows has
for (const [way, flags] of [
  ['with O_NOFOLLOW', constants],
  ['without O_NOFOLLOW', FLAGS_WITHOUT_NOFOLLOW],
] as const) {
  test(
    `a real folder that takes the path between the look and the mode change is refused and keeps its mode, ${way}`,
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
            // not cleanup: the race moves the looked-at folder away and puts another folder in its place at this step.
            await rename(agentFolder, `${agentFolder}-moved-aside`)
            await mkdir(agentFolder)
            await chmod(agentFolder, 0o755)
          }
          return answer
        },
      })
      // Act
      const failure = await messageOf(
        makePrivateAgentFolder(agentFolder, flags, LAUNCHER_WORDING),
      )
      // Assert
      assert.equal(failure, launcherTakenSentence(agentFolder))
      assert.equal((await stat(agentFolder)).mode & 0o777, 0o755)
    },
  )
}

// Value: protects=the learner whose folder path cannot be looked at after its resolution failed, because a parent of the path became a link that leads round to itself: the error is the system's own, which names the path and keeps ELOOP, not "Nothing stands at that path", whose retry cannot mend a loop in a parent; fails_when=every failure of the look after the resolution reads as a folder that is gone; why_new=the tests above remove the folder (ENOENT of the look) or loop the folder's own entry, which the look reads as a link; seam=the resolution of the path (stand-in) moves the folder's parent away and puts a link to its own path there right before it answers; no_claim=EACCES of the look, which takes the same branch; Windows
test(
  'a folder whose parent became a link loop after its checks is refused with the system ELOOP that names the path, not as a folder that is gone',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    const parent = join(agentFolder, '..')
    let swapped = false
    const { makePrivateAgentFolder } = await loadWith({
      realpath: async (real, ...args) => {
        if (!swapped) {
          swapped = true
          // not cleanup: the race moves the folder's parent away and puts a link to its own path there at this step.
          await rename(parent, `${parent}-moved-aside`)
          await symlink(parent, parent)
        }
        return real(...args)
      },
    })
    // Act
    const failure = await failureOf(
      makePrivateAgentFolder(agentFolder, constants, LAUNCHER_WORDING),
    )
    // Assert
    assert.deepEqual(failure, {
      message: `ELOOP: too many symbolic links encountered, lstat '${agentFolder}'`,
      code: 'ELOOP',
    })
  },
)

const MAC_ONLY = {
  skip:
    process.platform !== 'darwin' &&
    'macOS access control entries exist only on macOS',
}

// Value: protects=the folder of Codebook's private connection descriptors on macOS: an entry for everyone that lets another account add and remove files there, which an owner-only mode leaves in force, is gone once the server start's folder step limited the folder; fails_when=the entry stays, so another account can replace or read the bearer descriptor written there although the folder's mode is 0o700; no_claim=other systems (skipped there); a swap between a check and the program (the named residual)
test(
  'an agent folder with a macOS access control entry for everyone keeps no entry after the folder step',
  MAC_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    await mkdir(agentFolder, { recursive: true })
    await promisify(execFile)('/bin/chmod', [
      '+a',
      'everyone allow add_file,delete_child,file_inherit,directory_inherit',
      agentFolder,
    ])
    const { makePrivateAgentFolder } = await loadWith({})
    // Act
    await makePrivateAgentFolder(agentFolder)
    // Assert
    const { stdout } = await promisify(execFile)('/bin/ls', [
      '-lde',
      agentFolder,
    ])
    assert.deepEqual(
      stdout.split('\n').filter((line) => /^ \d+: /.test(line)),
      [],
    )
    assert.equal((await stat(agentFolder)).mode & 0o777, 0o700)
  },
)

// Value: protects=the fail-closed rule of the server start on macOS: an agent folder whose access control entries cannot be removed is refused with one sentence that names the folder and the removal, so the bearer descriptor is never written into it; fails_when=the folder step answers although the entries are still in force; seam=the folder step's access control step runs as on macOS with a stand-in runner that lists an entry and fails `chmod`; no_claim=a real failure of `/bin/chmod`; Windows
test(
  'an agent folder whose macOS access control entries cannot be removed is refused with one sentence that names the folder and the removal',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentFolder } = await agentPaths(context)
    await mkdir(agentFolder, { recursive: true })
    const run: BoundedQueryRunner = async (file) => {
      if (file === '/bin/ls')
        return { stdout: ' 0: group:everyone allow add_file,delete_child\n' }
      throw new Error('chmod: stand-in failure')
    }
    const { makePrivateAgentFolder: makeOnMac } = await loadModule<
      typeof MakePrivateAgentFolderModule
    >(
      resolve(__dirname, '../utils/makePrivateAgentFolder.js'),
      {
        './clearFolderAccessControl': {
          clearFolderAccessControl: (
            ...[folder, assertFolderStands]: Parameters<
              typeof clearFolderAccessControl
            >
          ) =>
            clearFolderAccessControl(folder, assertFolderStands, {
              platform: 'darwin',
              run,
            }),
        },
      },
      { Error },
    )
    // Act
    const failure = await messageOf(makeOnMac(agentFolder))
    // Assert
    assert.equal(
      failure,
      `Agent folder keeps macOS access control entries that Codebook could not remove: ${agentFolder}. /bin/chmod -h -N failed: chmod: stand-in failure. Remove them with chmod -N on that folder in a terminal, then try again.`,
    )
  },
)
