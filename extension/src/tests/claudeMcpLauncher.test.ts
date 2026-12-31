import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fileSystem from 'node:fs/promises'
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdtemp,
  mkdir,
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
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

import { ANTIGRAVITY_LAUNCHER_HOST } from '../antigravityMcpEntry'
import type * as LauncherModule from '../claudeMcpLauncher'
import {
  CLAUDE_LAUNCHER_GONE_SENTENCE,
  claudeLauncherPath,
  hasClaudeLauncher,
  placeClaudeLauncher,
  type LauncherHost,
} from '../claudeMcpLauncher'
import { CLAUDE_SETUP_CHECK_ENV } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { atomicPrivateBytes } from '../utils/atomicPrivateBytes'
import { carriesAccessControlEntries } from '../utils/carriesAccessControlEntries'
import type * as FolderStepModule from '../utils/makePrivateAgentFolder'
import { openWithoutFollowing } from '../utils/openWithoutFollowing'
import type { BoundedQueryRunner } from '../utils/runBoundedQuery'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32' }
// Root reads a file whose mode is 0o000, so the test of an unreadable bridge cannot stand there.
const POSIX_NON_ROOT_ONLY = {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}
const GONE_LINE =
  'Codebook is no longer installed where this MCP server points. Run Codebook: Set Up AI Chat in VS Code, or remove this server with claude mcp remove codebook --scope user.\n'
const ANTIGRAVITY_GONE_LINE =
  'Codebook is no longer installed where this MCP server points. Run Codebook: Set Up AI Chat in Antigravity, or remove this server with ~/.gemini/bin/agy mcp remove codebook.\n'
const ANTIGRAVITY_LOAD_FAILED_LINE =
  "Codebook's Antigravity bridge could not load; nothing ran. Reinstall or update Codebook in Antigravity, then reload the window.\n"

/** Makes a storage folder and a stand-in bridge file that prints the agent folder it was started with. */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-launcher-'))
  context.after(() => removeTestFolder(directory))
  const storageRoot = join(directory, 'storage'),
    bridgePath = join(directory, 'installation', 'claudeMcpBridge.js')
  await mkdir(storageRoot)
  await mkdir(join(directory, 'installation'))
  await writeFile(
    bridgePath,
    "process.stdout.write('bridge started with ' + process.argv[2])\n",
  )
  return { directory, storageRoot, bridgePath }
}

/**
 * Starts the launcher the way Claude Code starts the entry: the external Node on the launcher file and the agent folder.
 * @param storageRoot - The storage whose launcher runs.
 * @param environment - The environment of the process, besides PATH.
 * @param host - The editor whose launcher runs; the Claude Code extension's when left out.
 * @returns What the process ended with.
 * @example await runLauncher('/storage', {}) // => { code: 1, stdout: '', stderr: '…' }
 */
function runLauncher(
  storageRoot: string,
  environment: Record<string, string>,
  host?: LauncherHost,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [claudeLauncherPath(storageRoot, host), join(storageRoot, 'agent')],
      {
        env: { PATH: process.env.PATH, ...environment },
        timeout: 15_000,
        killSignal: 'SIGKILL',
      },
      (error, stdout, stderr) =>
        done({
          code: error === null ? 0 : (error.code as number | null),
          stdout,
          stderr,
        }),
    )
  })
}

// Value: protects=the launcher files that stand in learners' storage: a window load writes a launcher again when its bytes differ, so shared code must not change the text of either; fails_when=an edit of the launcher's parts changes a byte of the Claude Code or the Antigravity launcher (a text meant to change gets its new digest here)
test(
  'the launchers of Claude Code and Antigravity keep the bytes that earlier releases wrote',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { storageRoot, bridgePath } = await fixture(context)
    const digestOf = async (host?: LauncherHost): Promise<string> =>
      createHash('sha256')
        .update(await readFile(claudeLauncherPath(storageRoot, host)))
        .digest('hex')
    // Act
    await placeClaudeLauncher(storageRoot, bridgePath)
    await placeClaudeLauncher(
      storageRoot,
      bridgePath,
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    // Assert
    assert.equal(
      await digestOf(),
      'eca6cfce48ffa5ccf80e22c55245399be753e5ce972bab57fd5e1c37b7e246a6',
    )
    assert.equal(
      await digestOf(ANTIGRAVITY_LAUNCHER_HOST),
      '53ec4891b8da8c402a41516db9b44369465b5bc17d7a71764ca36a7f75b5c0f0',
    )
  },
)

// Value: protects=the entry that survives every update of Codebook: the launcher starts the bridge file its pointer names and hands it the agent folder of the entry; fails_when=the launcher starts nothing, starts another file, or loses the agent folder argument
test(
  'the Claude Code launcher starts the bridge its pointer names with the agent folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    // Act
    const result = await runLauncher(paths.storageRoot, {})
    // Assert
    assert.deepEqual(result, {
      code: 0,
      stdout: `bridge started with ${join(paths.storageRoot, 'agent')}`,
      stderr: '',
    })
  },
)

// Value: protects=Codebook's own health check (`claude mcp get` starts the entry's server): the launcher ends at once with exit 0 and no output for ANY value of the check variable, the empty string included, and starts no bridge; fails_when=an empty value is taken for unset (the launcher then starts the bridge and waits for a window), or the check prints a sentence
test(
  'the Claude Code launcher ends at once with exit 0 when the setup-check variable is set, also to the empty string',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    // Act
    const withValue = await runLauncher(paths.storageRoot, {
      [CLAUDE_SETUP_CHECK_ENV]: '1',
    })
    const withEmptyValue = await runLauncher(paths.storageRoot, {
      [CLAUDE_SETUP_CHECK_ENV]: '',
    })
    // Assert
    assert.deepEqual(withValue, { code: 0, stdout: '', stderr: '' })
    assert.deepEqual(withEmptyValue, { code: 0, stdout: '', stderr: '' })
  },
)

// Value: protects=a learner whose Codebook was uninstalled or moved while Claude Code still lists the server: the launcher says in one fixed sentence that Codebook is gone and names both ways out (Set Up AI Chat, claude mcp remove), with no path of this machine, and exits 1; fails_when=the pointer is unreadable or names a missing file and the launcher throws a stack trace, exits 0, or prints a path
test(
  'the Claude Code launcher says Codebook is no longer installed when its pointer is unreadable or names a file that is gone',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const withoutPointer = await fixture(context)
    await placeClaudeLauncher(withoutPointer.storageRoot, '/unused')
    await writeFile(
      join(withoutPointer.storageRoot, 'claude-mcp', 'current.json'),
      'not json',
    )
    const goneBridge = await fixture(context)
    await placeClaudeLauncher(
      goneBridge.storageRoot,
      join(goneBridge.directory, 'uninstalled', 'claudeMcpBridge.js'),
    )
    // Act
    const unreadable = await runLauncher(withoutPointer.storageRoot, {})
    const missing = await runLauncher(goneBridge.storageRoot, {})
    // Assert
    assert.deepEqual(unreadable, { code: 1, stdout: '', stderr: GONE_LINE })
    assert.deepEqual(missing, { code: 1, stdout: '', stderr: GONE_LINE })
    assert.equal(`${CLAUDE_LAUNCHER_GONE_SENTENCE}\n`, GONE_LINE)
    assert.ok(!GONE_LINE.includes(tmpdir()))
  },
)

// Value: protects=the window load costing nothing when nothing changed, and an update reaching the entry: each file is written only when its bytes differ, and a changed pointer and an edited launcher are put back; fails_when=an unchanged file is rewritten at every window load, or a changed pointer or an edited launcher stays
test(
  'the Claude Code launcher and its pointer are rewritten only when their bytes differ',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const launcherPath = claudeLauncherPath(paths.storageRoot),
      pointerPath = join(paths.storageRoot, 'claude-mcp', 'current.json')
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    const launcherText = await readFile(launcherPath, 'utf8')
    const firstWrite = await stat(pointerPath)
    const launcherFirstWrite = await stat(launcherPath)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    const unchanged = await stat(pointerPath)
    const launcherUnchanged = await stat(launcherPath)
    await placeClaudeLauncher(paths.storageRoot, '/next/claudeMcpBridge.js')
    const pointerAfterUpdate = await readFile(pointerPath, 'utf8')
    await writeFile(launcherPath, '// edited')
    await placeClaudeLauncher(paths.storageRoot, '/next/claudeMcpBridge.js')
    const launcherAfterEdit = await readFile(launcherPath, 'utf8')
    const hadLauncher = await hasClaudeLauncher(paths.storageRoot)
    // Assert
    assert.equal(unchanged.ino, firstWrite.ino)
    assert.equal(unchanged.mtimeMs, firstWrite.mtimeMs)
    assert.equal(launcherUnchanged.ino, launcherFirstWrite.ino)
    assert.equal(launcherUnchanged.mtimeMs, launcherFirstWrite.mtimeMs)
    assert.equal(pointerAfterUpdate, '{"bridge":"/next/claudeMcpBridge.js"}')
    assert.equal(launcherAfterEdit, launcherText)
    assert.equal(hadLauncher, true)
  },
)

// Value: protects=the program every Claude Code session of the learner starts: a launcher or pointer that is a link to a file another account can write is never trusted for its bytes, the path becomes a plain private file and the outside file is left alone; fails_when=a link whose target has the same bytes stays, so a later edit of the outside file changes what Claude Code runs
test(
  'the Claude Code launcher and its pointer replace a link to an outside file with the same bytes by a plain private file',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const launcherPath = claudeLauncherPath(paths.storageRoot),
      pointerPath = join(paths.storageRoot, 'claude-mcp', 'current.json'),
      outsideLauncherPath = join(paths.directory, 'outside-launcher.cjs'),
      outsidePointerPath = join(paths.directory, 'outside-current.json')
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    await copyFile(launcherPath, outsideLauncherPath)
    await copyFile(pointerPath, outsidePointerPath)
    await chmod(outsideLauncherPath, 0o666)
    await chmod(outsidePointerPath, 0o666)
    const outsideLauncherBefore = await stat(outsideLauncherPath)
    const outsidePointerBefore = await stat(outsidePointerPath)
    await rm(launcherPath)
    await rm(pointerPath)
    await symlink(outsideLauncherPath, launcherPath)
    await symlink(outsidePointerPath, pointerPath)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    // Assert
    const launcherAfter = await lstat(launcherPath)
    const pointerAfter = await lstat(pointerPath)
    assert.equal(launcherAfter.isFile(), true)
    assert.equal(pointerAfter.isFile(), true)
    assert.equal(launcherAfter.mode & 0o777, 0o600)
    assert.equal(pointerAfter.mode & 0o777, 0o600)
    assert.equal(
      await readFile(launcherPath, 'utf8'),
      await readFile(outsideLauncherPath, 'utf8'),
    )
    assert.equal(
      await readFile(pointerPath, 'utf8'),
      '{"bridge":"' + paths.bridgePath + '"}',
    )
    const outsideLauncherAfter = await stat(outsideLauncherPath)
    const outsidePointerAfter = await stat(outsidePointerPath)
    assert.equal(outsideLauncherAfter.ino, outsideLauncherBefore.ino)
    assert.equal(outsideLauncherAfter.mtimeMs, outsideLauncherBefore.mtimeMs)
    assert.equal(outsidePointerAfter.ino, outsidePointerBefore.ino)
    assert.equal(outsidePointerAfter.mtimeMs, outsidePointerBefore.mtimeMs)
  },
)

// Value: protects=the same trust for a second name of a file another account can write: a hard link with the same bytes is replaced by a file with one name, and the other name keeps its file; fails_when=a launcher or pointer that shares its file with another name stays because its bytes match
test(
  'the Claude Code launcher and its pointer replace a second name of an outside file with the same bytes by a file with one name',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const launcherPath = claudeLauncherPath(paths.storageRoot),
      pointerPath = join(paths.storageRoot, 'claude-mcp', 'current.json'),
      outsideLauncherPath = join(paths.directory, 'outside-launcher.cjs'),
      outsidePointerPath = join(paths.directory, 'outside-current.json')
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    await copyFile(launcherPath, outsideLauncherPath)
    await copyFile(pointerPath, outsidePointerPath)
    await rm(launcherPath)
    await rm(pointerPath)
    await link(outsideLauncherPath, launcherPath)
    await link(outsidePointerPath, pointerPath)
    const outsideLauncherBefore = await stat(outsideLauncherPath)
    const outsidePointerBefore = await stat(outsidePointerPath)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    // Assert
    const launcherAfter = await stat(launcherPath)
    const pointerAfter = await stat(pointerPath)
    assert.equal(launcherAfter.nlink, 1)
    assert.equal(pointerAfter.nlink, 1)
    assert.notEqual(launcherAfter.ino, outsideLauncherBefore.ino)
    assert.notEqual(pointerAfter.ino, outsidePointerBefore.ino)
    const outsideLauncherAfter = await stat(outsideLauncherPath)
    const outsidePointerAfter = await stat(outsidePointerPath)
    assert.equal(outsideLauncherAfter.nlink, 1)
    assert.equal(outsidePointerAfter.nlink, 1)
    assert.equal(outsideLauncherAfter.mtimeMs, outsideLauncherBefore.mtimeMs)
    assert.equal(outsidePointerAfter.mtimeMs, outsidePointerBefore.mtimeMs)
  },
)

// Value: protects=the learner's private storage when the folder of the entry already existed with wider rights: placing the launcher makes it owner-only; fails_when=the folder keeps group or other access, so another account can swap the launcher
test(
  'placing the Claude Code launcher makes a folder that existed with wider rights private',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    await mkdir(folderPath, { mode: 0o770 })
    await chmod(folderPath, 0o770)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    // Assert
    assert.equal((await stat(folderPath)).mode & 0o777, 0o700)
  },
)

/** The sentence of a path where a link stands in place of the launcher's folder in Codebook's private storage. @example linkSentence('/storage/claude-mcp') // => "Codebook's launcher folder is not a regular directory: /storage/claude-mcp. That path is a link, …" */
const linkSentence = (path: string): string =>
  `Codebook's launcher folder is not a regular directory: ${path}. That path is a link, and Codebook writes through no link. Put the folder it points to in the link's place, or remove the link (Codebook then makes an empty folder there), then try again.`

/** The sentence of a launcher folder that another real folder took while the launcher was placed. @example takenSentence('/storage/claude-mcp') // => "Codebook's launcher folder changed while Codebook was working in it: /storage/claude-mcp. Another folder took that path. …" */
const takenSentence = (path: string): string =>
  `Codebook's launcher folder changed while Codebook was working in it: ${path}. Another folder took that path. Try again, and if it happens again, stop whatever replaces that folder.`

/** The message of the error a promise ends with; `undefined` when it ends well. @example await messageOf(Promise.reject(new Error('x'))) // => 'x' */
const messageOf = (promise: Promise<unknown>): Promise<string | undefined> =>
  promise.then(
    () => undefined,
    (error: Error) => error.message,
  )

/**
 * Makes the folder a link leads to in the race tests, with the mode 0o755 so that a change of its mode shows.
 * @param directory - The test's temporary folder.
 * @returns The path of the folder the link will lead to.
 * @example const elsewhere = await folderBehindLink(paths.directory)
 */
async function folderBehindLink(directory: string): Promise<string> {
  const elsewhere = join(directory, 'elsewhere')
  await mkdir(elsewhere)
  await chmod(elsewhere, 0o755)
  return elsewhere
}

/**
 * Does what a second process does between two steps of {@link placeClaudeLauncher}: moves the entry's folder away to a name beside it, with what was written there, and puts a link to another folder at its path.
 * @param folder - The entry's folder.
 * @param elsewhere - The folder the link leads to.
 * @example await swapFolderForLink('/storage/claude-mcp', '/storage/elsewhere') // => the folder stands at '/storage/claude-mcp.moved' and the link at its old path
 */
async function swapFolderForLink(
  folder: string,
  elsewhere: string,
): Promise<void> {
  await rename(folder, `${folder}.moved`)
  await symlink(elsewhere, folder)
}

/**
 * Loads the launcher module with stand-ins that run a step once at one chosen point of {@link placeClaudeLauncher}, as a second process would between its calls: right before the folder step, right after the folder step's look at the path, right before the first check that the folder still stands, right after the first comparison of a file of the entry with its bytes, and right after the first or the second file of the entry was published.
 * @param steps - The steps; one that is left out leaves its point as it is. `afterFirstComparison` runs once the comparison has closed the file it opened, so the file must stand for it to run.
 * @returns The loaded module, whose own `placeClaudeLauncher` runs the steps.
 * @example const { placeClaudeLauncher: place } = await loadLauncherWithSteps({ afterFirstWrite: () => swapFolderForLink(folder, elsewhere) })
 */
async function loadLauncherWithSteps(steps: {
  beforeFolderStep?: () => Promise<void>
  afterLook?: () => Promise<void>
  beforeFirstCheck?: () => Promise<void>
  afterFirstComparison?: () => Promise<void>
  afterFirstWrite?: () => Promise<void>
  afterSecondWrite?: () => Promise<void>
}) {
  // Each step runs on the first arrival at its point only.
  const once = (
    step: (() => Promise<void>) | undefined,
  ): (() => Promise<void>) => {
    let didRun = false
    return async (): Promise<void> => {
      if (didRun || step === undefined) return
      didRun = true
      await step()
    }
  }
  const beforeFolderStep = once(steps.beforeFolderStep)
  const afterLook = once(steps.afterLook)
  const beforeFirstCheck = once(steps.beforeFirstCheck)
  const afterFirstComparison = once(steps.afterFirstComparison)
  const afterFirstWrite = once(steps.afterFirstWrite)
  const afterSecondWrite = once(steps.afterSecondWrite)
  // The folder step runs as it is; its first look at the path that answers is followed by the step after the look.
  const folderStep = await loadModule<typeof FolderStepModule>(
    resolve(__dirname, '../utils/makePrivateAgentFolder.js'),
    {
      'node:fs/promises': {
        ...fileSystem,
        lstat: async (...args: Parameters<typeof fileSystem.lstat>) => {
          const answer = await fileSystem.lstat(...args)
          await afterLook()
          return answer
        },
      },
    },
    { Error },
  )
  let entryFilesWritten = 0
  return loadModule<typeof LauncherModule>(
    resolve(__dirname, '../claudeMcpLauncher.js'),
    {
      './utils/makePrivateAgentFolder': {
        ...folderStep,
        makePrivateAgentFolder: async (
          ...args: Parameters<typeof folderStep.makePrivateAgentFolder>
        ) => {
          await beforeFolderStep()
          return folderStep.makePrivateAgentFolder(...args)
        },
        assertFolderEntryStands: async (
          ...args: Parameters<typeof folderStep.assertFolderEntryStands>
        ) => {
          await beforeFirstCheck()
          return folderStep.assertFolderEntryStands(...args)
        },
      },
      // The comparison of a file with its bytes opens it with this opener alone and closes it last, so the step after the comparison runs right after that close.
      './utils/openWithoutFollowing': {
        openWithoutFollowing: async (
          ...args: Parameters<typeof openWithoutFollowing>
        ) => {
          const file = await openWithoutFollowing(...args)
          const closeFile = file.close.bind(file)
          file.close = async (): Promise<void> => {
            await closeFile()
            await afterFirstComparison()
          }
          return file
        },
      },
      './utils/atomicPrivateBytes': {
        atomicPrivateBytes: async (
          ...args: Parameters<typeof atomicPrivateBytes>
        ) => {
          await atomicPrivateBytes(...args)
          entryFilesWritten += 1
          await (entryFilesWritten === 1
            ? afterFirstWrite()
            : afterSecondWrite())
        },
      },
    },
  )
}

// Value: protects=the learner's private storage against a link swapped in at the launcher folder between the folder step's look at the path and its mode change: the call ends with the folder sentence, the folder the link leads to keeps its mode and receives neither `current.json` nor `launcher.cjs`; fails_when=the mode change or either write follows the link into another folder (the launcher that every chat session starts then stands outside Codebook's private storage); no_claim=a swap after the folder step's own checks and before a write (the two tests below take the swaps before each check, and the residual after a check is named in the function's docstring); Windows, which has no `O_NOFOLLOW`; the swap is made by a stand-in for the folder step's look at the path, right after it answers (the launcher's own look at the folder's mode, where this swap was made before, is gone: that mode is read from the folder the step opened)
test(
  'a link swapped in at the launcher folder after the look is refused and the folder it leads to keeps its mode and stays empty',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    await mkdir(folderPath, { mode: 0o700 })
    const elsewhere = await folderBehindLink(paths.directory)
    const { placeClaudeLauncher: placeWithSwap } = await loadLauncherWithSteps({
      afterLook: () => swapFolderForLink(folderPath, elsewhere),
    })
    // Act
    const failure = await messageOf(
      placeWithSwap(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, linkSentence(folderPath))
    assert.equal((await stat(elsewhere)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(elsewhere), [])
  },
)

// Value: protects=the launcher folder between the folder step and the first write: a link that takes the path right before the check of the first file ends the call with the folder sentence, nothing is written into the folder the link leads to, and the original folder stays empty; fails_when=the first file (the pointer) is written through the link, or the first write has no check of its own; why_new=the test above and the test below swap before the folder step and between the two writes, so a missing check before the first write passes both; no_claim=a swap after that check and before the write; Windows; the swap is made by a stand-in for the resolution of the folder's path
test(
  'a link swapped in at the launcher folder right before its first file is written is refused and nothing is written through it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    const elsewhere = await folderBehindLink(paths.directory)
    const { placeClaudeLauncher: placeWithSwap } = await loadLauncherWithSteps({
      beforeFirstCheck: () => swapFolderForLink(folderPath, elsewhere),
    })
    // Act
    const failure = await messageOf(
      placeWithSwap(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, linkSentence(folderPath))
    assert.equal((await stat(elsewhere)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(elsewhere), [])
    assert.deepEqual(await readdir(`${folderPath}.moved`), [])
  },
)

// Value: protects=the launcher folder between the two writes: a link that takes the path after `current.json` was written ends the call before `launcher.cjs` is written, the folder the link leads to keeps its mode and holds neither file, and the pointer written before the swap stays in the original private folder; fails_when=the launcher (the program every chat session starts) is written through the link into another folder, or the pointer written before the swap is lost; no_claim=a swap after the check before the second write and before that write; Windows; the swap is made by a stand-in for the first write
test(
  'a link swapped in at the launcher folder between the pointer write and the launcher write is refused before the launcher is written',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    const elsewhere = await folderBehindLink(paths.directory)
    const { placeClaudeLauncher: placeWithSwap } = await loadLauncherWithSteps({
      afterFirstWrite: () => swapFolderForLink(folderPath, elsewhere),
    })
    // Act
    const failure = await messageOf(
      placeWithSwap(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, linkSentence(folderPath))
    assert.equal((await stat(elsewhere)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(elsewhere), [])
    assert.deepEqual(await readdir(`${folderPath}.moved`), ['current.json'])
    assert.equal(
      await readFile(join(`${folderPath}.moved`, 'current.json'), 'utf8'),
      '{"bridge":"' + paths.bridgePath + '"}',
    )
  },
)

// Value: protects=the launcher folder between a file's comparison and its write: when an update of Codebook points the pointer at its new bridge and a link takes the folder's path after the old pointer was compared and before the new one is written, the call ends with the folder sentence before that write, the folder the link leads to keeps its mode and receives nothing, and the original folder keeps the old pointer; fails_when=the check right before each write is gone, so the new pointer is written through the link into another folder (the check before the launcher's comparison still ends the call with the same sentence, so only the folder the link leads to shows it); why_new=the swap tests above swap before a comparison or after a write, where the check before the comparison or the last check also refuses; seam=a stand-in for the opener the comparison reads the old pointer with swaps the folder for a link right after the comparison closed that file; no_claim=a swap after the check right before the write and before the write itself (the residual named in the function's docstring); Windows
test(
  'a link swapped in at the launcher folder after the old pointer was compared and before the new pointer is written is refused before that write',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp'),
      olderBridgePath = join(
        paths.directory,
        'older-installation',
        'claudeMcpBridge.js',
      )
    await placeClaudeLauncher(paths.storageRoot, olderBridgePath)
    const elsewhere = await folderBehindLink(paths.directory)
    const { placeClaudeLauncher: placeWithSwap } = await loadLauncherWithSteps({
      afterFirstComparison: () => swapFolderForLink(folderPath, elsewhere),
    })
    // Act
    const failure = await messageOf(
      placeWithSwap(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, linkSentence(folderPath))
    assert.equal((await stat(elsewhere)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(elsewhere), [])
    assert.equal(
      await readFile(join(`${folderPath}.moved`, 'current.json'), 'utf8'),
      '{"bridge":"' + olderBridgePath + '"}',
    )
  },
)

// Value: protects=the learner whose launcher folder was swapped for a link to nothing before the first write: the call ends with the launcher folder's sentence for a link, not the raw `ENOENT: no such file or directory, realpath '<folder>'`, and nothing is written; fails_when=the raw system error is shown, which names no folder to fix; why_new=the swap tests above lead the link to a folder that exists, where the resolution succeeds; no_claim=a swap after the check and before the write; Windows; the swap is made by a stand-in for the resolution of the folder's path
test(
  'a link to nothing swapped in at the launcher folder before its first file is written is refused with the folder sentence, not a raw realpath error',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    const { placeClaudeLauncher: placeWithSwap } = await loadLauncherWithSteps({
      beforeFirstCheck: async () => {
        await rename(folderPath, `${folderPath}.moved`)
        await symlink(join(paths.directory, 'does-not-exist'), folderPath)
      },
    })
    // Act
    const failure = await messageOf(
      placeWithSwap(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, linkSentence(folderPath))
    assert.deepEqual(await readdir(`${folderPath}.moved`), [])
  },
)

// Value: protects=the learner whose launcher folder was replaced by another real folder before the first write: the call ends with the sentence that another folder took the path, not "What stands at that path is not a folder", and nothing is written into the new folder; fails_when=a real folder is called no folder, or the first file is written into the folder that took the path; why_new=the swap tests above put a link at the path, which the old sentence tells right; no_claim=a swap after the check and before the write; Windows; the swap is made by a stand-in for the resolution of the folder's path
test(
  'a real folder that takes the launcher folder path before its first file is written is refused as another folder that took it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    const { placeClaudeLauncher: placeWithSwap } = await loadLauncherWithSteps({
      beforeFirstCheck: async () => {
        await rename(folderPath, `${folderPath}.moved`)
        await mkdir(folderPath)
      },
    })
    // Act
    const failure = await messageOf(
      placeWithSwap(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, takenSentence(folderPath))
    assert.deepEqual(await readdir(folderPath), [])
  },
)

// Value: protects=the learner whose launcher folder their account cannot open: the setup ends with a sentence that names the folder (Codebook's launcher folder, with its path) and what to change, and keeps the system's `EACCES` as `code`, not a bare `EACCES` without a path; fails_when=the message names no folder or `code` is lost; no_claim=a folder another account owns (the mode change's `EPERM`, which the folder step's own tests take with a stand-in); Windows; an account that is root, which opens any folder
test(
  'a launcher folder the account cannot open is refused with a sentence that names the folder and keeps the EACCES code',
  POSIX_NON_ROOT_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    await mkdir(folderPath, { mode: 0o300 })
    await chmod(folderPath, 0o300)
    // Act
    const failure = await placeClaudeLauncher(
      paths.storageRoot,
      paths.bridgePath,
    ).then(
      () => undefined,
      (error: Error & { code?: string }) => ({
        message: error.message,
        code: error.code,
      }),
    )
    // Assert
    assert.deepEqual(failure, {
      message: `Codebook's launcher folder could not be opened and limited to your account: ${folderPath}. The system said: EACCES: permission denied, open '${folderPath}'. Your account needs to own that folder and be allowed to open it. Change that, or move the folder elsewhere, then try again.`,
      code: 'EACCES',
    })
  },
)

/** The sentence of a launcher folder path where a file stands. @example notFolderSentence('/storage/claude-mcp') // => "Codebook's launcher folder is not a regular directory: /storage/claude-mcp. What stands at that path is not a folder. …" */
const notFolderSentence = (path: string): string =>
  `Codebook's launcher folder is not a regular directory: ${path}. What stands at that path is not a folder. Rename it or move it elsewhere, then try again.`

// Value: protects=the learner with a file where the launcher folder belongs: setup ends with the launcher folder's not-a-folder sentence and the file stays as it was; fails_when=a file is worded as another folder that took the path, or the system's EEXIST shows; why_new=the tests above put links and folders there; seam=none; no_claim=Windows
test(
  'a file at the launcher folder path ends the setup with the launcher folder sentence for a file and stays as it was',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    await writeFile(folderPath, 'not a folder')
    // Act
    const failure = await messageOf(
      placeClaudeLauncher(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, notFolderSentence(folderPath))
    assert.equal(await readFile(folderPath, 'utf8'), 'not a folder')
  },
)

// Value: protects=the Antigravity learner's private storage: a link that takes the antigravity-mcp folder's path right before its first file is refused with the launcher folder's sentence and nothing is written through it; fails_when=the check looks at the Claude Code folder, or the Antigravity folder is not checked; why_new=the swap tests above place only the Claude Code launcher; seam=none; no_claim=a swap after the check and before the write; Windows
test(
  'a link swapped in at the Antigravity launcher folder right before its first file is written is refused and nothing is written through it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'antigravity-mcp')
    const elsewhere = await folderBehindLink(paths.directory)
    const { placeClaudeLauncher: placeWithSwap } = await loadLauncherWithSteps({
      beforeFirstCheck: () => swapFolderForLink(folderPath, elsewhere),
    })
    // Act
    const failure = await messageOf(
      placeWithSwap(
        paths.storageRoot,
        paths.bridgePath,
        ANTIGRAVITY_LAUNCHER_HOST,
      ),
    )
    // Assert
    assert.equal(failure, linkSentence(folderPath))
    assert.equal((await stat(elsewhere)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(elsewhere), [])
    assert.deepEqual(await readdir(`${folderPath}.moved`), [])
  },
)

// Value: protects=the learner whose Codebook storage path passes through a link (an editor folder moved to another disk and linked back): setup writes both files into the real folder and is not refused as a changed folder; fails_when=the check compares path text, so the resolved path differs from the path; why_new=every other test here stands on a path that no link crosses; seam=none; no_claim=Windows junctions; a link at the launcher folder itself (the tests above)
test(
  'the launcher is placed in the real folder when Codebook storage is reached through a link in its path',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const linkedStorage = join(paths.directory, 'linked-storage')
    await symlink(paths.storageRoot, linkedStorage)
    // Act
    const failure = await messageOf(
      placeClaudeLauncher(linkedStorage, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, undefined)
    assert.deepEqual(
      (await readdir(join(paths.storageRoot, 'claude-mcp'))).sort(),
      ['current.json', 'launcher.cjs'],
    )
    assert.equal(
      (await stat(join(paths.storageRoot, 'claude-mcp'))).mode & 0o777,
      0o700,
    )
  },
)

// Value: protects=the editor's entry after setup reports success: a real folder that takes the launcher folder path after the pointer was written, and already holds a launcher with the same bytes and no pointer, is refused with the sentence that another folder took the path, and nothing is written into it; fails_when=the matching launcher is kept without a check of the folder, so setup succeeds and the next chat session finds no pointer; why_new=the swap tests above put a link or an empty folder there, so the launcher still has to be written and the check right before that write catches them; seam=a stand-in for the pointer's write moves the folder aside and puts the other folder in its place right after the write; no_claim=a swap after the check and before the comparison; Windows
test(
  'a folder that takes the launcher folder path after the pointer write and already holds the same launcher is refused instead of reported placed',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    const earlier = await fixture(context)
    await placeClaudeLauncher(earlier.storageRoot, paths.bridgePath)
    const launcherBytes = await readFile(
      claudeLauncherPath(earlier.storageRoot),
      'utf8',
    )
    const { placeClaudeLauncher: placeWithSwap } = await loadLauncherWithSteps({
      afterFirstWrite: async () => {
        await rename(folderPath, `${folderPath}.moved`)
        await mkdir(folderPath)
        await writeFile(join(folderPath, 'launcher.cjs'), launcherBytes)
        await chmod(join(folderPath, 'launcher.cjs'), 0o600)
      },
    })
    // Act
    const failure = await messageOf(
      placeWithSwap(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, takenSentence(folderPath))
    assert.deepEqual(await readdir(folderPath), ['launcher.cjs'])
    assert.deepEqual(await readdir(`${folderPath}.moved`), ['current.json'])
  },
)

// Value: protects=the editor's entry after setup reports success: a link that takes the launcher folder path after both files were written ends the call with the folder sentence, so the learner is not told that the launcher stands while the path leads to a folder that holds neither file; fails_when=the placement returns without a last check of the folder, so setup reports ready; why_new=the swap tests above swap before a write, where the check right before it refuses; seam=a stand-in for the launcher's write swaps the folder for a link right after the write; no_claim=a swap after that last check; Windows
test(
  'a launcher folder swapped for a link after both files were written is refused instead of reported placed',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    const elsewhere = await folderBehindLink(paths.directory)
    const { placeClaudeLauncher: placeWithSwap } = await loadLauncherWithSteps({
      afterSecondWrite: () => swapFolderForLink(folderPath, elsewhere),
    })
    // Act
    const failure = await messageOf(
      placeWithSwap(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, linkSentence(folderPath))
    assert.deepEqual(await readdir(elsewhere), [])
    assert.deepEqual((await readdir(`${folderPath}.moved`)).sort(), [
      'current.json',
      'launcher.cjs',
    ])
  },
)

// Value: protects=the launcher folder's own entry at its path: a link that takes the path after the pointer write and leads to the original folder moved elsewhere is refused before the launcher is written through it, as the folder step refuses a link at that path; fails_when=the check resolves the path, finds the limited folder behind the link and writes the launcher through it, so a placement succeeds through a link that the next window load's lock refuses; why_new=the link tests above lead to another folder, whose identity differs from the limited one; seam=a stand-in for the pointer's write moves the folder aside and links its path to it; no_claim=a link in a parent of the path, which stays allowed (the linked storage test above); Windows
test(
  'a link at the launcher folder path that leads to the moved original folder is refused before the launcher is written through it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    const { placeClaudeLauncher: placeWithSwap } = await loadLauncherWithSteps({
      afterFirstWrite: async () => {
        await rename(folderPath, `${folderPath}.moved`)
        await symlink(`${folderPath}.moved`, folderPath)
      },
    })
    // Act
    const failure = await messageOf(
      placeWithSwap(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, linkSentence(folderPath))
    assert.deepEqual(await readdir(`${folderPath}.moved`), ['current.json'])
  },
)

// Value: protects=the program every chat session starts when a folder open to a group replaces the private launcher folder before the folder step: whether both files are written again is read from the folder that step opened and limited, so both become new files that no write handle opened while that folder was shared reaches; fails_when=the decision comes from an earlier look at the private folder, so the shared folder's files with the right bytes keep their old inodes; why_new=the shared-folder test below has no swap, so a look at the path and the limited folder agree there; seam=a stand-in for the folder step swaps the private folder for the shared one right before the step starts; no_claim=a swap between the folder step's look and its open (the folder step's own tests refuse that); Windows, which has no user ids
test(
  'a folder open to a group that takes the launcher folder path before the folder step gets both files written again',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp'),
      sharedPath = join(paths.directory, 'shared-claude-mcp')
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    await mkdir(sharedPath)
    await copyFile(
      join(folderPath, 'current.json'),
      join(sharedPath, 'current.json'),
    )
    await copyFile(
      join(folderPath, 'launcher.cjs'),
      join(sharedPath, 'launcher.cjs'),
    )
    await chmod(sharedPath, 0o770)
    const pointerBefore = await stat(join(sharedPath, 'current.json'))
    const launcherBefore = await stat(join(sharedPath, 'launcher.cjs'))
    const { placeClaudeLauncher: placeWithSwap } = await loadLauncherWithSteps({
      beforeFolderStep: async () => {
        await rename(folderPath, `${folderPath}.moved`)
        await rename(sharedPath, folderPath)
      },
    })
    // Act
    const failure = await messageOf(
      placeWithSwap(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, undefined)
    assert.equal((await stat(folderPath)).mode & 0o777, 0o700)
    assert.notEqual(
      (await stat(join(folderPath, 'current.json'))).ino,
      pointerBefore.ino,
    )
    assert.notEqual(
      (await stat(join(folderPath, 'launcher.cjs'))).ino,
      launcherBefore.ino,
    )
  },
)

// Value: protects=the program every Claude Code session starts when a file of the entry has a mode others can write: a launcher or pointer with the right bytes but mode 0o666 is not kept, it becomes a new private file, so a write handle another account still holds on the old one reaches nothing; fails_when=a file with the right bytes and a group or others write bit stays, so its old inode keeps the mode and the open handle still changes what Claude Code runs
test(
  'the Claude Code launcher and its pointer with the right bytes but a mode others can write are replaced by new private files',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const launcherPath = claudeLauncherPath(paths.storageRoot),
      pointerPath = join(paths.storageRoot, 'claude-mcp', 'current.json')
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    await chmod(launcherPath, 0o666)
    await chmod(pointerPath, 0o666)
    const launcherBefore = await stat(launcherPath)
    const pointerBefore = await stat(pointerPath)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    // Assert
    const launcherAfter = await stat(launcherPath)
    const pointerAfter = await stat(pointerPath)
    assert.equal(launcherAfter.mode & 0o777, 0o600)
    assert.equal(pointerAfter.mode & 0o777, 0o600)
    assert.notEqual(launcherAfter.ino, launcherBefore.ino)
    assert.notEqual(pointerAfter.ino, pointerBefore.ino)
  },
)

// Value: protects=the program every Claude Code session starts when another account owns a file of the entry: a launcher or pointer with the right bytes that belongs to another user is not kept, it becomes a new file of this user; fails_when=a file of another owner with the right bytes stays, so its owner can still change what Claude Code runs
test(
  'the Claude Code launcher and its pointer with the right bytes but another owner are replaced by new files',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const launcherPath = claudeLauncherPath(paths.storageRoot),
      pointerPath = join(paths.storageRoot, 'claude-mcp', 'current.json')
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    const launcherBefore = await stat(launcherPath)
    const pointerBefore = await stat(pointerPath)
    // This process stands in for another user, so both files read as owned by someone else.
    const ownGetuid = process.getuid
    const ownUserId = process.getuid?.() ?? 0
    process.getuid = () => ownUserId + 1
    context.after(() => {
      process.getuid = ownGetuid
    })
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    // Assert
    const launcherAfter = await stat(launcherPath)
    const pointerAfter = await stat(pointerPath)
    assert.notEqual(launcherAfter.ino, launcherBefore.ino)
    assert.notEqual(pointerAfter.ino, pointerBefore.ino)
  },
)

// Value: protects=the program every Claude Code session starts when the folder of the entry was shared: a folder that existed with mode 0o770 and holds a plain launcher and pointer with the right bytes and mode 0o600 gets both files written again, so a write handle a group member still holds on the old files reaches nothing; fails_when=the folder is made private but files with the right bytes stay, so the old inodes stay reachable through an open handle
test(
  'placing the Claude Code launcher writes both files again when their folder existed with rights for a group',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp'),
      launcherPath = claudeLauncherPath(paths.storageRoot),
      pointerPath = join(folderPath, 'current.json')
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    await chmod(folderPath, 0o770)
    const launcherBefore = await stat(launcherPath)
    const pointerBefore = await stat(pointerPath)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    // Assert
    const launcherAfter = await stat(launcherPath)
    const pointerAfter = await stat(pointerPath)
    assert.equal((await stat(folderPath)).mode & 0o777, 0o700)
    assert.equal(launcherAfter.mode & 0o777, 0o600)
    assert.equal(pointerAfter.mode & 0o777, 0o600)
    assert.notEqual(launcherAfter.ino, launcherBefore.ino)
    assert.notEqual(pointerAfter.ino, pointerBefore.ino)
  },
)

const MAC_ONLY = {
  skip:
    process.platform !== 'darwin' &&
    'macOS access control entries exist only on macOS',
}

/**
 * Reads the access control entry lines that `/bin/ls -lde` prints for paths on this Mac.
 * @param paths - The folder and the files.
 * @returns Each entry line as printed; none when no path carries an entry.
 * @example await accessControlEntryLines(['/storage/claude-mcp']) // => [' 0: group:everyone allow add_file,delete_child,file_inherit,directory_inherit']
 */
async function accessControlEntryLines(paths: string[]): Promise<string[]> {
  const { stdout } = await promisify(execFile)('/bin/ls', ['-lde', ...paths])
  return stdout.split('\n').filter((line) => /^ \d+: /.test(line))
}

// Value: protects=the program every chat session starts on macOS when the launcher folder carries an access control entry for everyone, which a mode of 0o700 leaves in force, so another account could replace launcher.cjs after every identity check passed: the folder's entry is removed and both files are written again as new files that inherit none; fails_when=the entry stays on the folder, or the files with the right bytes keep their old inodes (a write handle opened through the entry still reaches them); no_claim=other systems (skipped there); a swap between a check and the program (the named residual)
test(
  'a launcher folder with a macOS access control entry for everyone loses it and gets both files written again',
  MAC_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp'),
      launcherPath = claudeLauncherPath(paths.storageRoot),
      pointerPath = join(folderPath, 'current.json')
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    await promisify(execFile)('/bin/chmod', [
      '+a',
      'everyone allow add_file,delete_child,file_inherit,directory_inherit',
      folderPath,
    ])
    const launcherBefore = await stat(launcherPath)
    const pointerBefore = await stat(pointerPath)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    // Assert
    assert.deepEqual(
      await accessControlEntryLines([folderPath, pointerPath, launcherPath]),
      [],
    )
    assert.notEqual((await stat(launcherPath)).ino, launcherBefore.ino)
    assert.notEqual((await stat(pointerPath)).ino, pointerBefore.ino)
  },
)

// Value: protects=the program every chat session starts on macOS when launcher.cjs itself carries an access control entry that lets everyone write it, which its mode of 0o600 does not show: the launcher and its pointer are both written again as new files without an entry; fails_when=the launcher with the right bytes is kept, so another account can still change what every chat session runs; no_claim=other systems (skipped there)
test(
  'a launcher file with a macOS access control entry for everyone is replaced with its pointer by files without one',
  MAC_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp'),
      launcherPath = claudeLauncherPath(paths.storageRoot),
      pointerPath = join(folderPath, 'current.json')
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    await promisify(execFile)('/bin/chmod', [
      '+a',
      'everyone allow write',
      launcherPath,
    ])
    const launcherBefore = await stat(launcherPath)
    const pointerBefore = await stat(pointerPath)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    // Assert
    assert.deepEqual(
      await accessControlEntryLines([folderPath, pointerPath, launcherPath]),
      [],
    )
    assert.notEqual((await stat(launcherPath)).ino, launcherBefore.ino)
    assert.notEqual((await stat(pointerPath)).ino, pointerBefore.ino)
  },
)

// Value: protects=the fail-closed rule of the launcher placement on macOS: when the access control entries of the launcher and its pointer cannot be read, the placement is refused with one sentence that names the launcher folder and that read, and neither file is kept as trusted or rewritten; fails_when=the placement passes as if the files carried no entry; seam=the read of the files runs as on macOS with a stand-in runner that fails like `execFile`; no_claim=a real failure of `/bin/ls`; Windows
test(
  'launcher files whose macOS access control entries cannot be read refuse the placement with one sentence that names the folder and the read',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp'),
      launcherPath = claudeLauncherPath(paths.storageRoot),
      pointerPath = join(folderPath, 'current.json')
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    const launcherBefore = await stat(launcherPath)
    const failingRead: BoundedQueryRunner = () =>
      Promise.reject(new Error('ls: stand-in failure'))
    const { placeClaudeLauncher: placeOnMac } = await loadModule<
      typeof LauncherModule
    >(resolve(__dirname, '../claudeMcpLauncher.js'), {
      './utils/carriesAccessControlEntries': {
        carriesAccessControlEntries: (
          ...[entryPaths, folder]: Parameters<
            typeof carriesAccessControlEntries
          >
        ) =>
          carriesAccessControlEntries(entryPaths, folder, {
            platform: 'darwin',
            run: failingRead,
          }),
      },
    })
    // Act
    const failure = await messageOf(
      placeOnMac(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(
      failure,
      `Codebook's launcher folder could not be limited to your account: ${folderPath}. Reading the macOS access control entries of ${pointerPath} and ${launcherPath} with /bin/ls -lde failed: ls: stand-in failure. Try again.`,
    )
    assert.equal((await stat(launcherPath)).ino, launcherBefore.ino)
  },
)

/**
 * Loads the launcher module with a folder step that records when it closes the folder it opened, and a check of the folder that records each call, so a test can see whether the folder stays open through the placement; a step can run at the first check, as a second process would.
 * @param events - Receives `folder checked` at each check of the launcher's folder and `folder closed` when the folder step closes the folder it opened.
 * @param atFirstCheck - Runs once, right before the first check.
 * @returns The loaded module, whose own `placeClaudeLauncher` records the events.
 * @example const { placeClaudeLauncher: place } = await loadLauncherWatchingFolder(events)
 */
async function loadLauncherWatchingFolder(
  events: string[],
  atFirstCheck: () => Promise<void> = async () => undefined,
) {
  const folderStep = await loadModule<typeof FolderStepModule>(
    resolve(__dirname, '../utils/makePrivateAgentFolder.js'),
    {
      'node:fs/promises': {
        ...fileSystem,
        // The folder step opens nothing but the folder, so every close recorded here is the folder's.
        open: async (...args: Parameters<typeof fileSystem.open>) => {
          const folder = await fileSystem.open(...args)
          const closeFolder = folder.close.bind(folder)
          folder.close = async (): Promise<void> => {
            events.push('folder closed')
            await closeFolder()
          }
          return folder
        },
      },
    },
    { Error },
  )
  let didCheck = false
  return loadModule<typeof LauncherModule>(
    resolve(__dirname, '../claudeMcpLauncher.js'),
    {
      './utils/makePrivateAgentFolder': {
        ...folderStep,
        assertFolderEntryStands: async (
          ...args: Parameters<typeof folderStep.assertFolderEntryStands>
        ) => {
          // The step runs on the first check only; the mark is set before it runs.
          const isFirstCheck = !didCheck
          didCheck = true
          if (isFirstCheck) await atFirstCheck()
          events.push('folder checked')
          return folderStep.assertFolderEntryStands(...args)
        },
      },
    },
  )
}

// Value: protects=the identity checks of the launcher placement against a folder that took the path with the limited folder's device and inode number, which a removed folder's number can pass on to once nothing holds it: the folder step keeps the limited folder open through every check of the placement and closes it only after the last one; fails_when=the folder is closed before the placement's checks, so a check compares with a number the system may already have given to another folder; seam=the folder step's open (stand-in) records the close of the folder, and the check (stand-in) records each call; no_claim=a real reuse of an inode number (APFS does not reuse them, ext4 may); Windows, which opens no folder
test(
  'the launcher folder stays open from the folder step until the last check of the placement',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const events: string[] = []
    const { placeClaudeLauncher: placeWatched } =
      await loadLauncherWatchingFolder(events)
    // Act
    await placeWatched(paths.storageRoot, paths.bridgePath)
    // Assert
    assert.deepEqual(events, [
      'folder checked',
      'folder checked',
      'folder checked',
      'folder checked',
      'folder checked',
      'folder closed',
    ])
  },
)

// Value: protects=the launcher folder's handle when a placement is refused: the folder step still closes the folder it held open, after the check that refused it, so no refused setup or window load leaks an open folder; fails_when=the refusal leaves the folder open, or the folder is closed before the check; seam=a link is swapped in at the folder right before the first check, and the open and the check are recorded as in the test above; no_claim=Windows
test(
  'a refused launcher placement closes the folder it held open after the check that refused it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folderPath = join(paths.storageRoot, 'claude-mcp')
    const elsewhere = await folderBehindLink(paths.directory)
    const events: string[] = []
    const { placeClaudeLauncher: placeWatched } =
      await loadLauncherWatchingFolder(events, () =>
        swapFolderForLink(folderPath, elsewhere),
      )
    // Act
    const failure = await messageOf(
      placeWatched(paths.storageRoot, paths.bridgePath),
    )
    // Assert
    assert.equal(failure, linkSentence(folderPath))
    assert.deepEqual(events, ['folder checked', 'folder closed'])
  },
)

// Value: protects=a learner whose Codebook installation files cannot be read (an update replaced the install folder, a rights change): the launcher says the fixed sentence with no path and exits 1 instead of printing an uncaught error with local paths; fails_when=a bridge file that exists but cannot be loaded makes Node print its own error and paths
test(
  'the Claude Code launcher says Codebook is no longer installed when the bridge its pointer names cannot be read',
  POSIX_NON_ROOT_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    await chmod(paths.bridgePath, 0o000)
    // Act
    const result = await runLauncher(paths.storageRoot, {})
    // Assert
    assert.deepEqual(result, { code: 1, stdout: '', stderr: GONE_LINE })
  },
)

// Value: protects=a Claude Code start when the pointer's place holds a pipe or a file far larger than a pointer (another program of the learner wrote into the private storage): the launcher says the fixed sentence and exits 1 at once; fails_when=the launcher reads the pointer by its path, so it waits on a pipe without a writer until the test's bound ends it, or it reads and follows a pointer of any size; no_claim=a pointer that is a link, which the placing replaces (tests above)
test(
  'the Claude Code launcher says Codebook is no longer installed when its pointer is a pipe or far larger than a pointer',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const withPipe = await fixture(context)
    await placeClaudeLauncher(withPipe.storageRoot, withPipe.bridgePath)
    const pipePointer = join(withPipe.storageRoot, 'claude-mcp', 'current.json')
    await rm(pipePointer)
    await promisify(execFile)('mkfifo', [pipePointer])
    const withLargePointer = await fixture(context)
    await placeClaudeLauncher(
      withLargePointer.storageRoot,
      withLargePointer.bridgePath,
    )
    await writeFile(
      join(withLargePointer.storageRoot, 'claude-mcp', 'current.json'),
      JSON.stringify({
        bridge: withLargePointer.bridgePath,
        padding: 'x'.repeat(16_384),
      }),
    )
    // Act
    const pipe = await runLauncher(withPipe.storageRoot, {})
    const large = await runLauncher(withLargePointer.storageRoot, {})
    // Assert
    assert.deepEqual(pipe, { code: 1, stdout: '', stderr: GONE_LINE })
    assert.deepEqual(large, { code: 1, stdout: '', stderr: GONE_LINE })
  },
)

// Value: protects=a broken bundle staying visible: an error of the bridge's own code (here a module it requires that is missing) surfaces as Node prints it and is never read as "not installed"; fails_when=the launcher turns every error of the bridge into the fixed sentence
test(
  'the Claude Code launcher lets a missing module of the bridge itself surface as the error it is',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFile(paths.bridgePath, "require('./a-module-the-bundle-lost')\n")
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    // Act
    const result = await runLauncher(paths.storageRoot, {})
    // Assert
    assert.equal(result.code, 1)
    assert.equal(result.stdout, '')
    assert.match(
      result.stderr,
      /Cannot find module '\.\/a-module-the-bundle-lost'/,
    )
    assert.ok(!result.stderr.includes(GONE_LINE))
  },
)

// Value: protects=the Claude Code launcher's text, which every release wrote and which a window load rewrites only when its bytes differ: the two comments that name Claude Code stay word for word, so the Antigravity wording changes no learner's launcher file; fails_when=a comment of the Claude Code launcher is reworded (every Claude Code window then rewrites its launcher at the next load); no_claim=the rest of the launcher's bytes (the tests above run it)
test(
  "the Claude Code launcher keeps the comments it has always had about the setup's health check and about a Claude Code start",
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    const text = await readFile(claudeLauncherPath(paths.storageRoot), 'utf8')
    // Assert
    assert.ok(
      text.includes(
        "// A claude mcp command of Codebook's setup may start this server as a health check, which is no chat session.\n",
      ),
    )
    assert.ok(
      text.includes(
        "// One open of a regular file, read with a bound: a pipe or a huge file in the pointer's place must not hold a Claude Code start.\n",
      ),
    )
  },
)

// Value: protects=every Claude Code learner's launcher file, which a window load rewrites only when its bytes differ: the Antigravity launcher's own load-failure line and waits leave the Claude Code text byte for byte as it was before them; fails_when=any byte of the Claude Code launcher changes (every Claude Code window then rewrites its launcher at its next load, and its error output changes); no_claim=the bytes of releases before commit 2c434c7c4, whose text this digest was taken from
test(
  'the Claude Code launcher text keeps its bytes exactly',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    const bytes = await readFile(claudeLauncherPath(paths.storageRoot))
    // Assert
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      'eca6cfce48ffa5ccf80e22c55245399be753e5ce972bab57fd5e1c37b7e246a6',
    )
  },
)

// Value: protects=an Antigravity learner who opens the launcher file Codebook placed (the entry names its path) reading comments about Antigravity's own start, not about a `claude mcp` command or a Claude Code start that never touches it; fails_when=the Antigravity launcher's comments name Claude Code or its program; no_claim=what the launcher does (the tests above run it)
test(
  'the Antigravity launcher comments name no Claude Code program or session',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    await placeClaudeLauncher(
      paths.storageRoot,
      paths.bridgePath,
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    const text = await readFile(
      claudeLauncherPath(paths.storageRoot, ANTIGRAVITY_LAUNCHER_HOST),
      'utf8',
    )
    // Assert
    assert.ok(!text.includes('claude mcp'))
    assert.ok(!text.includes('Claude Code'))
    assert.ok(
      text.includes(
        "// A command of Codebook's setup may start this server as a health check, which is no chat session.\n",
      ),
    )
    assert.ok(
      text.includes(
        "// One open of a regular file, read with a bound: a pipe or a huge file in the pointer's place must not hold a start of this server.\n",
      ),
    )
  },
)

// Value: protects=an Antigravity learner whose window loads right after an update of Codebook: Antigravity starts the configured server at that load, while the pointer still names the installation the update removed and the window's refresh has not rewritten it yet, so the launcher keeps reading the pointer and starts the installation the refresh names instead of saying Codebook is gone and ending the server for the whole window; fails_when=the launcher says Codebook is gone at its first read of a pointer that names a missing bridge; no_claim=the length of the wait (the text test below pins it)
test(
  'the Antigravity launcher starts the bridge that the window points it at after the first read named a removed installation',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const removedBridge = join(
      paths.directory,
      'removed-installation',
      'claudeMcpBridge.js',
    )
    await placeClaudeLauncher(
      paths.storageRoot,
      removedBridge,
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    // Act
    const running = runLauncher(
      paths.storageRoot,
      {},
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    // The window's load refresh comes a second after the server started.
    await sleep(1_000)
    await placeClaudeLauncher(
      paths.storageRoot,
      paths.bridgePath,
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    const result = await running
    // Assert
    assert.deepEqual(result, {
      code: 0,
      stdout: `bridge started with ${join(paths.storageRoot, 'agent')}`,
      stderr: '',
    })
  },
)

/** Source of a preload that removes the bridge file named by `CODEBOOK_TEST_BRIDGE_TO_REMOVE` right after the launcher's first look at it and writes the file named by `CODEBOOK_TEST_REMOVED_MARK`, the way an update that replaces the installation removes the bridge between the launcher finding it and loading it. */
const REMOVE_BRIDGE_AFTER_LOOK_PRELOAD = `const fs = require('node:fs')
const look = fs.statSync
let hasRemoved = false
fs.statSync = function (path, ...rest) {
  const status = look.call(this, path, ...rest)
  if (!hasRemoved && path === process.env.CODEBOOK_TEST_BRIDGE_TO_REMOVE) {
    hasRemoved = true
    fs.unlinkSync(path)
    fs.writeFileSync(process.env.CODEBOOK_TEST_REMOVED_MARK, '')
  }
  return status
}
`

// Value: protects=an Antigravity learner whose window loads while an update of Codebook replaces the installation: the launcher found the old bridge file, the update removed it before the launcher loaded it, and the launcher reads the pointer again and starts the bridge the window's refresh names instead of saying Codebook is gone and ending the server for the whole window; fails_when=the launcher says Codebook is gone as soon as the load of a bridge that vanished after the look fails; no_claim=a bridge that is missing for the whole wait (the test below); the length of the wait
test(
  'the Antigravity launcher starts the bridge the window points it at after the bridge it had found was removed before it loaded it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const removedBridge = join(
      paths.directory,
      'installation-before-update',
      'claudeMcpBridge.js',
    )
    const removedMark = join(paths.directory, 'bridge-removed.mark')
    const preloadPath = join(paths.directory, 'remove-bridge-after-look.cjs')
    await mkdir(join(paths.directory, 'installation-before-update'))
    await writeFile(removedBridge, "process.stdout.write('the old bridge')\n")
    await writeFile(preloadPath, REMOVE_BRIDGE_AFTER_LOOK_PRELOAD)
    await placeClaudeLauncher(
      paths.storageRoot,
      removedBridge,
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    // Act
    const running = runLauncher(
      paths.storageRoot,
      {
        // Quoted, so a temporary folder whose path holds a space stays one argument.
        NODE_OPTIONS: `--require ${JSON.stringify(preloadPath)}`,
        CODEBOOK_TEST_BRIDGE_TO_REMOVE: removedBridge,
        CODEBOOK_TEST_REMOVED_MARK: removedMark,
      },
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    // The window's refresh points the launcher at the updated installation once the old one is gone.
    await waitUntil(
      () =>
        lstat(removedMark).then(
          () => true,
          () => false,
        ),
      'the old bridge file to be removed after the look',
      10_000,
    )
    await placeClaudeLauncher(
      paths.storageRoot,
      paths.bridgePath,
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    const result = await running
    // Assert
    assert.deepEqual(result, {
      code: 0,
      stdout: `bridge started with ${join(paths.storageRoot, 'agent')}`,
      stderr: '',
    })
  },
)

// Value: protects=a broken bundle staying visible for an Antigravity learner too, without a path of this machine: a module the bridge itself requires that is missing ends the launcher with exit 1 and the one line that says the bridge could not load and to reinstall or update Codebook, never "not installed", never a wait, and never Node's require stack with the home folder in it; fails_when=the Antigravity launcher reads every missing-module failure as a vanished bridge (it then waits out the whole limit and says Codebook is gone), or lets Node print the error with its paths; no_claim=a bridge file that is gone
test(
  'the Antigravity launcher says without a path that the bridge could not load when a module of the bridge itself is missing',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFile(paths.bridgePath, "require('./a-module-the-bundle-lost')\n")
    await placeClaudeLauncher(
      paths.storageRoot,
      paths.bridgePath,
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    // Act
    const result = await runLauncher(
      paths.storageRoot,
      {},
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    // Assert
    assert.deepEqual(result, {
      code: 1,
      stdout: '',
      stderr: ANTIGRAVITY_LOAD_FAILED_LINE,
    })
  },
)

// Value: protects=an Antigravity learner whose installed bridge throws while it loads (a damaged bundle): the launcher ends with exit 1 and the one line without a path, so no log or terminal keeps the home folder Node's stack trace names; fails_when=the error of the bridge's own code reaches Node's default handler (its message and stack name the installation's path); no_claim=what the Agent panel shows for a server that exits (Issue 412 found no line there)
test(
  'the Antigravity launcher says without a path that the bridge could not load when the bridge throws while it loads',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFile(
      paths.bridgePath,
      "throw new Error('the bridge broke at ' + __filename)\n",
    )
    await placeClaudeLauncher(
      paths.storageRoot,
      paths.bridgePath,
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    // Act
    const result = await runLauncher(
      paths.storageRoot,
      {},
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    // Assert
    assert.deepEqual(result, {
      code: 1,
      stdout: '',
      stderr: ANTIGRAVITY_LOAD_FAILED_LINE,
    })
  },
)

/** The pointers that name no bridge file a window's refresh could still bring, each written by its own step, with the case's name. */
const POINTERS_NAMING_NO_COMING_BRIDGE: [
  string,
  (
    paths: Awaited<ReturnType<typeof fixture>>,
    host: LauncherHost,
  ) => Promise<void>,
][] = [
  [
    'names a bridge that is not a string',
    async (paths, host): Promise<void> => {
      await placeClaudeLauncher(paths.storageRoot, paths.bridgePath, host)
      await writeFile(
        join(paths.storageRoot, 'antigravity-mcp', 'current.json'),
        '{"bridge":42}',
      )
    },
  ],
  [
    'names a folder',
    (paths, host): Promise<void> =>
      placeClaudeLauncher(paths.storageRoot, paths.directory, host),
  ],
  [
    'names a path whose look fails with an error other than a missing file',
    (paths, host): Promise<void> =>
      placeClaudeLauncher(
        paths.storageRoot,
        join(paths.bridgePath, 'claudeMcpBridge.js'),
        host,
      ),
  ],
]

for (const [pointerCase, writePointer] of POINTERS_NAMING_NO_COMING_BRIDGE)
  // Value: protects=an Antigravity learner whose pointer names no bridge file a window's refresh is on its way to bring (a bridge that is not a string, a folder, a path whose look fails with ENOTDIR): the launcher says the fixed sentence and ends at once instead of waiting; fails_when=the launcher waits for such a pointer (here a wait longer than the helper's 15 second limit, so a waiting launcher is killed and its exit is no 1 with the sentence); no_claim=that such a pointer is repaired later (the window's next load rewrites it)
  test(
    `the Antigravity launcher says Codebook is no longer installed without waiting when its pointer ${pointerCase}`,
    POSIX_ONLY,
    async (context) => {
      // Arrange
      const paths = await fixture(context)
      const host: LauncherHost = {
        ...ANTIGRAVITY_LAUNCHER_HOST,
        pointerWaitMs: 60_000,
      }
      await writePointer(paths, host)
      // Act
      const result = await runLauncher(paths.storageRoot, {}, host)
      // Assert
      assert.deepEqual(result, {
        code: 1,
        stdout: '',
        stderr: ANTIGRAVITY_GONE_LINE,
      })
    },
  )

// Value: protects=an Antigravity learner whose Codebook is really gone (uninstalled, moved): after the launcher's wait for a window to point it elsewhere ran out it still says the fixed sentence and exits 1, so the wait never turns "gone" into a hang; fails_when=the launcher says it at its first read (the wait is missing) or never says it; no_claim=the length of the real wait (the text test below pins 10 seconds and 250 milliseconds); the elapsed time is a lower bound only
test(
  'the Antigravity launcher says Codebook is no longer installed after it waited the whole limit for a pointer that still names a removed installation',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const host: LauncherHost = {
      ...ANTIGRAVITY_LAUNCHER_HOST,
      pointerWaitMs: 1_500,
    }
    await placeClaudeLauncher(
      paths.storageRoot,
      join(paths.directory, 'removed-installation', 'claudeMcpBridge.js'),
      host,
    )
    const startedAtMs = Date.now()
    // Act
    const result = await runLauncher(paths.storageRoot, {}, host)
    const elapsedMs = Date.now() - startedAtMs
    // Assert
    assert.deepEqual(result, {
      code: 1,
      stdout: '',
      stderr: ANTIGRAVITY_GONE_LINE,
    })
    // gstack-timing-ok: the wait is this launcher's contract, and the bound is a lower one only
    assert.ok(elapsedMs >= 1_500, `ended after ${elapsedMs} ms`)
  },
)

// Value: protects=an Antigravity learner whose pointer is unreadable (not JSON): no window's refresh is on its way to repair that state the way an update's is, so the launcher says the fixed sentence and ends instead of waiting; fails_when=the launcher waits for a pointer that names no bridge file at all (here a wait longer than the helper's 15 second limit, so a waiting launcher is killed and its exit is no 1 with the sentence); no_claim=that an unreadable pointer is repaired later (the window's next load rewrites it)
test(
  'the Antigravity launcher says Codebook is no longer installed without waiting when its pointer is unreadable',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const host: LauncherHost = {
      ...ANTIGRAVITY_LAUNCHER_HOST,
      pointerWaitMs: 60_000,
    }
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath, host)
    await writeFile(
      join(paths.storageRoot, 'antigravity-mcp', 'current.json'),
      'not json',
    )
    // Act
    const result = await runLauncher(paths.storageRoot, {}, host)
    // Assert
    assert.deepEqual(result, {
      code: 1,
      stdout: '',
      stderr: ANTIGRAVITY_GONE_LINE,
    })
  },
)

// Value: protects=the README's promise that the Antigravity launcher waits up to 10 seconds, reading its pointer again every 250 milliseconds, and the Claude Code launcher's bytes, which every release wrote and a window load rewrites only when they differ: the Antigravity text embeds those two numbers, the Claude Code text holds no wait at all; fails_when=either number changes in the launcher text, or the Claude Code launcher gains the wait (every Claude Code window then rewrites its launcher at the next load); no_claim=what the wait does (the tests above run it)
test(
  'the Antigravity launcher text waits up to 10 seconds in steps of 250 milliseconds and the Claude Code launcher text has no wait',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    await placeClaudeLauncher(
      paths.storageRoot,
      paths.bridgePath,
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    const claudeText = await readFile(
      claudeLauncherPath(paths.storageRoot),
      'utf8',
    )
    const antigravityText = await readFile(
      claudeLauncherPath(paths.storageRoot, ANTIGRAVITY_LAUNCHER_HOST),
      'utf8',
    )
    // Assert
    assert.ok(antigravityText.includes('const POINTER_WAIT_MS = 10000\n'))
    assert.ok(antigravityText.includes('const POINTER_POLL_MS = 250\n'))
    assert.ok(!claudeText.includes('POINTER_WAIT_MS'))
    assert.ok(!claudeText.includes('Atomics'))
  },
)
