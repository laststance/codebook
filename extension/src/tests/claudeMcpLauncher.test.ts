import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

import { ANTIGRAVITY_LAUNCHER_HOST } from '../antigravityMcpEntry'
import {
  CLAUDE_LAUNCHER_GONE_SENTENCE,
  claudeLauncherPath,
  hasClaudeLauncher,
  placeClaudeLauncher,
  type LauncherHost,
} from '../claudeMcpLauncher'
import { CLAUDE_SETUP_CHECK_ENV } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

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
