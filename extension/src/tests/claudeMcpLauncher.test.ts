import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  CLAUDE_LAUNCHER_GONE_SENTENCE,
  claudeLauncherPath,
  hasClaudeLauncher,
  placeClaudeLauncher,
  removeClaudeLauncher,
} from '../claudeMcpLauncher'
import { CLAUDE_SETUP_CHECK_ENV } from '../constants'

import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32' }
const GONE_LINE =
  'Codebook is no longer installed where this MCP server points. Run Codebook: Set Up AI Chat in VS Code, or remove this server with claude mcp remove codebook --scope user.\n'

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
 * @returns What the process ended with.
 * @example await runLauncher('/storage', {}) // => { code: 1, stdout: '', stderr: '…' }
 */
function runLauncher(
  storageRoot: string,
  environment: Record<string, string>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [claudeLauncherPath(storageRoot), join(storageRoot, 'agent')],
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

// Value: protects=the window load costing nothing when nothing changed, and an update reaching the entry: each file is written only when its bytes differ, a changed pointer and an edited launcher are put back, and the removal deletes both; fails_when=an unchanged file is rewritten at every window load, a changed pointer stays, or a file survives the removal
test(
  'the Claude Code launcher and its pointer are rewritten only when their bytes differ, and removed together',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const launcherPath = claudeLauncherPath(paths.storageRoot),
      pointerPath = join(paths.storageRoot, 'claude-mcp', 'current.json')
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    const launcherText = await readFile(launcherPath, 'utf8')
    const firstWrite = await stat(pointerPath)
    // Act
    await placeClaudeLauncher(paths.storageRoot, paths.bridgePath)
    const unchanged = await stat(pointerPath)
    await placeClaudeLauncher(paths.storageRoot, '/next/claudeMcpBridge.js')
    const pointerAfterUpdate = await readFile(pointerPath, 'utf8')
    await writeFile(launcherPath, '// edited')
    await placeClaudeLauncher(paths.storageRoot, '/next/claudeMcpBridge.js')
    const launcherAfterEdit = await readFile(launcherPath, 'utf8')
    const hadLauncher = await hasClaudeLauncher(paths.storageRoot)
    await removeClaudeLauncher(paths.storageRoot)
    // Assert
    assert.equal(unchanged.ino, firstWrite.ino)
    assert.equal(unchanged.mtimeMs, firstWrite.mtimeMs)
    assert.equal(pointerAfterUpdate, '{"bridge":"/next/claudeMcpBridge.js"}')
    assert.equal(launcherAfterEdit, launcherText)
    assert.equal(hadLauncher, true)
    assert.equal(await hasClaudeLauncher(paths.storageRoot), false)
    await assert.rejects(readFile(pointerPath), { code: 'ENOENT' })
  },
)
