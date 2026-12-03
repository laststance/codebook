import assert from 'node:assert/strict'
import {
  access,
  appendFile,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  CLAUDE_NODE_FAILURE_SENTENCE,
  CLAUDE_PROJECT_SERVER_SENTENCE,
  CLAUDE_WINDOWS_SENTENCE,
  claudeEntrySpec,
  claudeRemovalMessage,
  refreshClaudeCode,
  removeClaudeCodeSetup,
  setUpClaudeCode,
  type ClaudeCodeSetupInput,
} from '../claudeCodeSetup'
import type * as ClaudeCodeSetupModule from '../claudeCodeSetup'
import {
  CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE,
  claudeEntryReceiptPath,
} from '../claudeMcpEntry'
import { CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES } from '../constants'
import * as skillDeployment from '../cursorSkillDeployment'

import { USER_SCOPE, writeFakeClaude } from './utils/fakeClaudeProgram'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32' }
const NODE = '/usr/bin/node'
const SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.0"\n---\n\nPublish with node {{CODEBOOK_PUBLISHER_PATH}}.\n`
const NEXT_SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.1"\n---\n\nUse current state first.\n`
const BUSY_SENTENCE =
  'Another Codebook window is changing the Claude Code setup right now. Wait a moment, then run Codebook: Set Up AI Chat again.'

/**
 * Makes a Codebook install folder (bundled skill), a Claude Code extension folder that ships the fake program, a private storage and a home folder.
 * @example const paths = await fixture(t) // paths.input is a ClaudeCodeSetupInput
 */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-setup-'))
  context.after(() => removeTestFolder(directory))
  const extensionPath = join(directory, 'codebook'),
    claudeExtensionPath = join(directory, 'anthropic.claude-code'),
    storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home')
  await mkdir(join(extensionPath, 'skills', 'codebook'), { recursive: true })
  await mkdir(join(claudeExtensionPath, 'resources', 'native-binary'), {
    recursive: true,
  })
  await mkdir(storageRoot)
  await mkdir(homeRoot)
  await writeFile(join(extensionPath, 'skills', 'codebook', 'SKILL.md'), SKILL)
  await writeFile(
    join(extensionPath, 'skills', 'codebook', 'publish-wiki.mjs'),
    'console.log("p");\n',
  )
  const fake = await writeFakeClaude(
    directory,
    join(claudeExtensionPath, 'resources', 'native-binary', 'claude'),
  )
  const input: ClaudeCodeSetupInput = {
    extensionPath,
    storageRoot,
    claudeExtensionPath,
    resolveNode: async () => NODE,
    homeRoot,
  }
  const servers = async (): Promise<Record<string, { args: string[] }>> =>
    JSON.parse(await readFile(fake.state, 'utf8').catch(() => '{}'))
  const calls = async (): Promise<Array<{ verb?: string }>> =>
    (await readFile(fake.log, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  return {
    input,
    directory,
    homeRoot,
    storageRoot,
    extensionPath,
    state: fake.state,
    servers,
    calls,
    skillPath: join(homeRoot, '.claude', 'skills', 'codebook', 'SKILL.md'),
    launcherPath: join(storageRoot, 'claude-mcp', 'launcher.cjs'),
    pointerPath: join(storageRoot, 'claude-mcp', 'current.json'),
    lockPath: join(storageRoot, 'claude-mcp', 'writer.lock'),
  }
}

/**
 * Loads another copy of the setup module, as a second VS Code window runs it: its own step queue, the same files and the same storage lock.
 * @param dependencies - Stand-ins for what the module requires, by the name it requires them with.
 * @example const otherWindow = await loadWindow()
 */
function loadWindow(
  dependencies: Record<string, unknown> = {},
): Promise<typeof ClaudeCodeSetupModule> {
  return loadModule<typeof ClaudeCodeSetupModule>(
    resolve(__dirname, '../claudeCodeSetup.js'),
    dependencies,
  )
}

/**
 * Tells whether a path exists.
 * @param path - A file or folder.
 * @example await exists('/storage/claude-mcp/launcher.cjs') // => true
 */
const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )

// Value: protects=the one setup command preparing the Claude Code extension: its skill appears as /codebook, a launcher with its pointer stands in Codebook's own storage, and the MCP entry runs that launcher on the agent folder, naming no folder of this installation; fails_when=one of the pieces is missing, the pointer names another bridge, or the entry names the versioned install folder (the next update would break it)
test(
  'Claude Code setup places the skill, a launcher with its pointer and an MCP entry that runs the launcher on the agent folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    const result = await setUpClaudeCode(paths.input)
    // Assert
    assert.deepEqual(result, { projectServerNotice: undefined })
    assert.match(
      await readFile(paths.skillPath, 'utf8'),
      /Publish with node .*publish-wiki\.mjs\./,
    )
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(paths.extensionPath, 'dist', 'claudeMcpBridge.js'),
    })
    assert.deepEqual((await paths.servers()).codebook?.args, [
      join(paths.storageRoot, 'claude-mcp', 'launcher.cjs'),
      join(paths.storageRoot, 'agent'),
    ])
    assert.deepEqual(
      claudeEntrySpec(paths.storageRoot, NODE).args,
      (await paths.servers()).codebook?.args,
    )
    assert.ok(await exists(paths.launcherPath))
  },
)

// Value: protects=a learner whose Claude Code extension ships no program and has none on PATH: the skill and the launcher are still placed and the setup ends with the exact command to run by hand, which names the stable launcher; fails_when=the sentence lacks the launcher path, or the skill or the launcher is missing (the manual command would then start nothing, or break at the next update)
test(
  'Claude Code setup without any Claude program places the skill and the launcher and refuses with the manual command that names the launcher',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // not cleanup: this removes the program folder the arrangement ships, so the case 'no program' starts.
    await rm(join(paths.input.claudeExtensionPath ?? '', 'resources'), {
      recursive: true,
    })
    const originalPath = process.env.PATH
    const emptyFolder = join(paths.directory, 'empty-path')
    await mkdir(emptyFolder)
    process.env.PATH = emptyFolder
    context.after(async () => {
      process.env.PATH = originalPath
    })
    // Act
    const message = await setUpClaudeCode(paths.input).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.match(
      message,
      /^Codebook placed its skill but could not find the Claude Code program/,
    )
    assert.ok(
      message.endsWith(
        `\`claude mcp add --scope user codebook -- /usr/bin/node ${join(paths.storageRoot, 'claude-mcp', 'launcher.cjs')} ${join(paths.storageRoot, 'agent')}\` in a terminal.`,
      ),
    )
    assert.match(await readFile(paths.skillPath, 'utf8'), /Publish with node/)
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(paths.extensionPath, 'dist', 'claudeMcpBridge.js'),
    })
    assert.ok(await exists(paths.launcherPath))
  },
)

// Value: protects=a Codebook update reaching Claude Code at window load with no claude command: the launcher's pointer names the updated installation and the skill is updated, while the entry stays as it was; fails_when=the pointer keeps the old bridge (the next chat starts a deleted file), the skill stays outdated, or the refresh runs a claude command
test(
  'Claude Code refresh at activation moves the launcher pointer and the skill to the updated installation and runs no claude command',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const callsAfterSetup = (await paths.calls()).length
    const entryAfterSetup = (await paths.servers()).codebook
    const updatedExtension = await nextInstall(paths.directory)
    // Act
    const result = await refreshClaudeCode({
      ...paths.input,
      extensionPath: updatedExtension,
    })
    // Assert
    assert.equal(result, 'refreshed')
    assert.equal(await readFile(paths.skillPath, 'utf8'), NEXT_SKILL)
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(updatedExtension, 'dist', 'claudeMcpBridge.js'),
    })
    assert.deepEqual((await paths.servers()).codebook, entryAfterSetup)
    assert.equal((await paths.calls()).length, callsAfterSetup)
  },
)

// Value: protects=a window that never ran the Claude Code setup: activation changes nothing in Claude Code's files, with or without the extension installed; fails_when=activation writes a skill or an entry the learner never asked for
test(
  'Claude Code refresh at activation does nothing when this storage never ran the setup',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    const result = await refreshClaudeCode(paths.input)
    // Assert
    assert.equal(result, 'none')
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    assert.deepEqual(await paths.servers(), {})
    assert.deepEqual(await paths.calls(), [])
  },
)

// Value: protects=the window load never starting a claude program: with the Claude Code extension gone after setup, the refresh neither fails nor runs `claude --version` from PATH, which it did at every load before the entry named a launcher; fails_when=a claude command of PATH runs at activation
test(
  'Claude Code refresh at activation stays silent and runs no claude program when the Claude Code extension is gone',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const callsAfterSetup = (await paths.calls()).length
    // A claude on PATH that logs every start into the same log as the extension's program.
    const pathFolder = join(paths.directory, 'path-with-claude')
    await mkdir(pathFolder)
    await writeFakeClaude(paths.directory, join(pathFolder, 'claude'))
    const originalPath = process.env.PATH
    process.env.PATH = pathFolder
    context.after(async () => {
      process.env.PATH = originalPath
    })
    // Act
    const result = await refreshClaudeCode({
      ...paths.input,
      claudeExtensionPath: undefined,
    })
    // Assert
    assert.equal(result, 'refreshed')
    assert.equal((await paths.calls()).length, callsAfterSetup)
  },
)

// Value: protects=a learner who removed the setup on purpose: the removal leaves the skill's receipt with installed false, and the next window load neither checks nor warns about the skill and places nothing; fails_when=the refresh reports the removed skill at every window load, or places anything
test(
  'Claude Code refresh at activation after the removal returns none, throws nothing and places nothing',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    await removeClaudeCodeSetup(paths.input)
    // The removal leaves the receipt in place, marked as no longer installed.
    const receiptAfterRemoval = JSON.parse(
      await readFile(
        join(paths.storageRoot, 'claude-skill', 'receipt.json'),
        'utf8',
      ),
    )
    // Act
    const result = await refreshClaudeCode(paths.input)
    // Assert
    assert.equal(receiptAfterRemoval.installed, false)
    assert.equal(result, 'none')
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    assert.deepEqual(await paths.servers(), {})
    assert.equal(await exists(paths.launcherPath), false)
  },
)

// Value: protects=the window load needing neither a Node nor a program: with no external Node resolvable the skill is still updated and the pointer still follows this installation, and the Node lookup never runs; fails_when=the refresh looks the Node up (a window without Node then warns at every load), or skips the skill or the pointer
test(
  'Claude Code refresh without a usable external Node still updates the skill and the pointer and never looks the Node up',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const updatedExtension = await nextInstall(paths.directory)
    let nodeLookups = 0
    // Act
    const result = await refreshClaudeCode({
      ...paths.input,
      extensionPath: updatedExtension,
      resolveNode: async () => {
        nodeLookups += 1
        throw new Error('spawn node ENOENT with secret detail')
      },
    })
    // Assert
    assert.equal(result, 'refreshed')
    assert.equal(nodeLookups, 0)
    assert.equal(await readFile(paths.skillPath, 'utf8'), NEXT_SKILL)
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(updatedExtension, 'dist', 'claudeMcpBridge.js'),
    })
  },
)

// Value: protects=Remove Managed Claude Code Setup returning the learner's Claude Code to how it was: the skill folder, the entry, its record, the launcher and its pointer are gone, and another skill and server stay; fails_when=a Codebook piece stays, or a neighbour is deleted
test(
  'Claude Code removal takes away the skill, the entry, the record and the launcher and keeps the learner other files',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const otherSkill = join(
      paths.homeRoot,
      '.claude',
      'skills',
      'mine',
      'SKILL.md',
    )
    await mkdir(join(otherSkill, '..'), { recursive: true })
    await writeFile(otherSkill, 'mine')
    await writeFile(
      paths.state,
      JSON.stringify({
        ...(await paths.servers()),
        other: { scope: USER_SCOPE, command: 'x', args: [] },
      }),
    )
    // Act
    const removed = await removeClaudeCodeSetup(paths.input)
    // Assert
    assert.deepEqual(removed, { entry: 'removed', skill: 'removed' })
    assert.deepEqual(Object.keys(await paths.servers()), ['other'])
    assert.deepEqual(await readdir(join(paths.homeRoot, '.claude', 'skills')), [
      'mine',
    ])
    await assert.rejects(readFile(claudeEntryReceiptPath(paths.storageRoot)), {
      code: 'ENOENT',
    })
    assert.equal(await exists(paths.launcherPath), false)
    assert.equal(await exists(paths.pointerPath), false)
  },
)

// Value: protects=the learner reading only what Remove Managed Claude Code Setup really took away: nothing, one piece, or both; fails_when=the sentence claims an MCP server removal when only the skill went, or reads as a success when nothing was set up
test('the Claude Code removal sentence names only the pieces that were removed', () => {
  // Arrange / Act
  const nothing = claudeRemovalMessage({
    entry: 'not-installed',
    skill: 'not-installed',
  })
  const skillOnly = claudeRemovalMessage({
    entry: 'not-installed',
    skill: 'removed',
  })
  const both = claudeRemovalMessage({ entry: 'removed', skill: 'removed' })
  // Assert
  assert.equal(
    nothing,
    'Codebook had set up nothing in the Claude Code extension.',
  )
  assert.equal(
    skillOnly,
    'Codebook removed its skill from the Claude Code extension. A Claude Code chat that is already open keeps the server until you start a new chat.',
  )
  assert.equal(
    both,
    'Codebook removed its skill and its MCP server from the Claude Code extension. A Claude Code chat that is already open keeps the server until you start a new chat.',
  )
})

/**
 * Makes the Codebook install folder of a later version, which holds the next bundled skill.
 * @param directory - The test's temporary folder.
 * @returns The install folder.
 * @example const next = await nextInstall(paths.directory)
 */
async function nextInstall(directory: string): Promise<string> {
  const updatedExtension = join(directory, 'codebook-next')
  await mkdir(join(updatedExtension, 'skills', 'codebook'), { recursive: true })
  await writeFile(
    join(updatedExtension, 'skills', 'codebook', 'SKILL.md'),
    NEXT_SKILL,
  )
  await writeFile(
    join(updatedExtension, 'skills', 'codebook', 'publish-wiki.mjs'),
    'console.log("p2");\n',
  )
  return updatedExtension
}

// Value: protects=Windows learners: the setup stops before it places anything and says why, instead of reporting a ready setup whose bridge can never name its window; fails_when=a skill, a launcher or an entry is placed on win32, or the sentence differs
test(
  'Claude Code setup on Windows stops before it places a skill, a launcher or an entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    const message = await setUpClaudeCode({
      ...paths.input,
      platform: 'win32',
    }).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    const refreshed = await refreshClaudeCode({
      ...paths.input,
      platform: 'win32',
    })
    // Assert
    assert.equal(message, CLAUDE_WINDOWS_SENTENCE)
    assert.equal(refreshed, 'none')
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    assert.deepEqual(await paths.servers(), {})
    assert.equal(await exists(paths.launcherPath), false)
  },
)

// Value: protects=a learner without an external Node.js 24: one fixed sentence that names the setting, with no text of the failed program, and nothing placed; fails_when=the program's own text reaches the sentence, or a skill or a launcher is placed
test(
  'Claude Code setup without an external Node gives one fixed sentence and places nothing',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    const message = await setUpClaudeCode({
      ...paths.input,
      resolveNode: async () => {
        throw new Error('spawn node ENOENT with secret detail')
      },
    }).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_NODE_FAILURE_SENTENCE)
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    assert.deepEqual(await paths.servers(), {})
    assert.equal(await exists(paths.launcherPath), false)
  },
)

// Value: protects=a skill folder of the learner's own: setup refuses at the skill and places no launcher and adds no MCP entry, so nothing is left half installed; fails_when=a launcher or an entry is placed although the skill was refused
test(
  'Claude Code setup refuses a skill folder of the learner and places no launcher and no MCP entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mkdir(join(paths.homeRoot, '.claude', 'skills', 'codebook'), {
      recursive: true,
    })
    await writeFile(paths.skillPath, 'my own skill')
    // Act
    const message = await setUpClaudeCode(paths.input).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.match(message, /has no record of having installed that folder/)
    assert.equal(await readFile(paths.skillPath, 'utf8'), 'my own skill')
    assert.deepEqual(await paths.servers(), {})
    assert.equal(await exists(paths.launcherPath), false)
  },
)

// Value: protects=the two pieces being independent at window load: a skill the learner edited is reported, and the launcher's pointer still follows the updated install folder; fails_when=the edited skill stops the pointer refresh, or the edit is overwritten
test(
  'Claude Code refresh moves the launcher pointer even when the skill was edited',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    await appendFile(paths.skillPath, '\nmy note\n')
    const updatedExtension = await nextInstall(paths.directory)
    // Act
    const message = await refreshClaudeCode({
      ...paths.input,
      extensionPath: updatedExtension,
    }).then(
      () => 'refreshed',
      (error: Error) => error.message,
    )
    // Assert
    assert.match(message, /missing or was changed/)
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(updatedExtension, 'dist', 'claudeMcpBridge.js'),
    })
    assert.match(await readFile(paths.skillPath, 'utf8'), /my note/)
  },
)

// Value: protects=a setup that placed the skill and the launcher and then met a server of the learner's: after an update the skill and the pointer still follow this installation, and the learner's server is kept without a message; fails_when=the skill stays outdated, the pointer stays old, or the refresh complains about the kept server
test(
  'Claude Code refresh updates the skill and the pointer when a server of the learner kept the entry out',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const own = { scope: USER_SCOPE, command: '/bin/own', args: [] as string[] }
    await writeFile(paths.state, JSON.stringify({ codebook: own }))
    await setUpClaudeCode(paths.input).catch(() => undefined)
    const updatedExtension = await nextInstall(paths.directory)
    // Act
    const result = await refreshClaudeCode({
      ...paths.input,
      extensionPath: updatedExtension,
    })
    // Assert
    assert.equal(result, 'refreshed')
    assert.equal(await readFile(paths.skillPath, 'utf8'), NEXT_SKILL)
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(updatedExtension, 'dist', 'claudeMcpBridge.js'),
    })
    assert.deepEqual((await paths.servers()).codebook, own)
  },
)

// Value: protects=removal that is half refused: an edited skill is kept and reported, and the entry is still removed, with the message saying so; fails_when=the entry stays because the skill refused, or the message hides that the server went
test(
  'Claude Code removal removes the entry when the skill refuses, and says so',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    await appendFile(paths.skillPath, '\nmy note\n')
    // Act
    const message = await removeClaudeCodeSetup(paths.input).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.match(message, /edited/)
    assert.match(message, /The MCP server was removed\.$/)
    assert.deepEqual(await paths.servers(), {})
    assert.match(await readFile(paths.skillPath, 'utf8'), /my note/)
  },
)

// Value: protects=removal after the Claude Code extension went: the skill is removed, the record of the entry stays with the launcher the entry may still run, and the learner reads the command that removes the server; fails_when=the record is deleted for an entry that stands, the launcher goes while the entry stands, or the sentence misses the command
test(
  'Claude Code removal without a program removes the skill, keeps the launcher and names the command for the server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const originalPath = process.env.PATH
    const emptyFolder = join(paths.directory, 'empty-path')
    await mkdir(emptyFolder)
    process.env.PATH = emptyFolder
    context.after(async () => {
      process.env.PATH = originalPath
    })
    // Act
    const removal = await removeClaudeCodeSetup({
      ...paths.input,
      claudeExtensionPath: undefined,
    })
    // Assert
    assert.deepEqual(removal, { entry: 'unreachable', skill: 'removed' })
    assert.equal(
      claudeRemovalMessage(removal),
      'Codebook removed its skill, but could not find the Claude Code program to remove its MCP server. Remove it yourself with claude mcp remove codebook --scope user.',
    )
    assert.deepEqual(
      JSON.parse(
        await readFile(claudeEntryReceiptPath(paths.storageRoot), 'utf8'),
      ),
      claudeEntrySpec(paths.storageRoot, NODE),
    )
    assert.ok(await exists(paths.launcherPath))
    assert.ok(await exists(paths.pointerPath))
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
  },
)

// Value: protects=steps started together in one window run in call order, so a removal follows the setup before it, and a failed step never blocks the next; fails_when=inStepOrder is removed and the entry or skill a setup adds survives the removal; why_new=every other test calls one step at a time; seam=none; no_claim=two windows (the lock tests below)
test(
  'Claude Code steps started together in one window run in call order and a failed step does not block the next',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    // All three steps start before any of them ends: a setup that fails at its Node lookup, a setup, then a removal.
    const [failedSetup, setup, removal] = await Promise.allSettled([
      setUpClaudeCode({
        ...paths.input,
        resolveNode: async () => {
          throw new Error('spawn node ENOENT')
        },
      }),
      setUpClaudeCode(paths.input),
      removeClaudeCodeSetup(paths.input),
    ])
    // Assert
    assert.equal(failedSetup.status, 'rejected')
    assert.equal(
      failedSetup.status === 'rejected' ? failedSetup.reason.message : '',
      CLAUDE_NODE_FAILURE_SENTENCE,
    )
    assert.deepEqual(setup, {
      status: 'fulfilled',
      value: { projectServerNotice: undefined },
    })
    // The removal ran after the setup placed both pieces, so it found both to remove.
    assert.deepEqual(removal, {
      status: 'fulfilled',
      value: { entry: 'removed', skill: 'removed' },
    })
    assert.deepEqual(await paths.servers(), {})
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    await assert.rejects(readFile(claudeEntryReceiptPath(paths.storageRoot)), {
      code: 'ENOENT',
    })
  },
)

// Value: protects=a removal whose claude mcp remove fails: the learner reads the fixed sentence and that the skill was removed; the entry, its record and the launcher it runs stay together; fails_when=the sentence omits the removed skill, shows the program's text, the record goes while the entry stands, or the launcher goes while the entry stands; why_new=the entry layer test checks the record, not the composed sentence; seam=none; no_claim=the real claude program (the fake switches on __failRemove)
test(
  'Claude Code removal whose claude mcp remove fails says the skill was removed and keeps the entry with its record and launcher',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    await writeFile(
      paths.state,
      JSON.stringify({ ...(await paths.servers()), __failRemove: true }),
    )
    // Act
    const message = await removeClaudeCodeSetup(paths.input).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      message,
      'Codebook could not run claude mcp remove for Claude Code. Run that command yourself to see why, then run Codebook: Set Up AI Chat again. The skill was removed.',
    )
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    assert.deepEqual((await paths.servers()).codebook?.args, [
      join(paths.storageRoot, 'claude-mcp', 'launcher.cjs'),
      join(paths.storageRoot, 'agent'),
    ])
    assert.deepEqual(
      JSON.parse(
        await readFile(claudeEntryReceiptPath(paths.storageRoot), 'utf8'),
      ),
      claudeEntrySpec(paths.storageRoot, NODE),
    )
    assert.ok(await exists(paths.launcherPath))
  },
)

// Value: protects=an entry the learner added by hand with the manual command (it equals Codebook's, with no record): setup reports it ready without claiming it, and the removal refuses it with the foreign-removal sentence, keeping the entry and the launcher it runs; fails_when=setup writes a record for it, or the removal deletes the learner's entry or its launcher
test(
  'Claude Code setup does not claim an entry added by hand with the manual command, and the removal keeps it and its launcher',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const manualEntry = {
      scope: USER_SCOPE,
      ...claudeEntrySpec(paths.storageRoot, NODE),
    }
    await writeFile(paths.state, JSON.stringify({ codebook: manualEntry }))
    // Act
    const setup = await setUpClaudeCode(paths.input)
    const removal = await removeClaudeCodeSetup(paths.input).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.deepEqual(setup, { projectServerNotice: undefined })
    assert.equal(
      removal,
      `${CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE} The skill was removed.`,
    )
    assert.deepEqual((await paths.servers()).codebook, manualEntry)
    assert.ok(await exists(paths.launcherPath))
    await assert.rejects(readFile(claudeEntryReceiptPath(paths.storageRoot)), {
      code: 'ENOENT',
    })
  },
)

// Value: protects=another window meeting the first one at work on Claude Code's setup: a setup and a removal tell the learner to wait and change nothing, not the skill, not the launcher, not the entry; fails_when=a setup places the skill or the launcher, or a removal removes the skill, while another window holds the lock; why_new=before, only the entry change held the lock, so the skill was placed or removed beside another window's work; seam=a lock file of another writer, as the learning storage tests leave one; no_claim=a lock of a window that really runs (the file stands in for it) and its takeover when that window died (the storage lock tests)
test(
  'a Claude Code setup or removal that meets another window at work says so and changes nothing',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mkdir(join(paths.storageRoot, 'claude-mcp'))
    await writeFile(paths.lockPath, 'another writer')
    // Act
    const setup = await setUpClaudeCode(paths.input).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    const placedWhileBusy = {
      skill: await exists(paths.skillPath),
      launcher: await exists(paths.launcherPath),
      servers: await paths.servers(),
      calls: await paths.calls(),
    }
    // The removal's own case: a setup is done, then another window takes the lock.
    await rm(paths.lockPath)
    await setUpClaudeCode(paths.input)
    const callsAfterSetup = (await paths.calls()).length
    await writeFile(paths.lockPath, 'another writer')
    const removal = await removeClaudeCodeSetup(paths.input).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(setup, BUSY_SENTENCE)
    assert.deepEqual(placedWhileBusy, {
      skill: false,
      launcher: false,
      servers: {},
      calls: [],
    })
    assert.equal(removal, BUSY_SENTENCE)
    assert.match(await readFile(paths.skillPath, 'utf8'), /Publish with node/)
    assert.ok(await exists(paths.launcherPath))
    assert.ok((await paths.servers()).codebook)
    assert.equal((await paths.calls()).length, callsAfterSetup)
  },
)

// Value: protects=a setup and a removal of two windows never ending with one piece placed and both reporting success: the lock stands while the setup is between its skill and its entry, the removal waits for it, and nothing is left after both; fails_when=the lock is held for the entry change only (it is then not held when the skill is placed), so the removal can take the skill away and the setup then adds an entry; why_new=the test above plants another writer's lock and never meets a window that runs; seam=the setup of one window parked after its skill step by a promise, the removal of a second copy of the module; no_claim=two processes (the lock is the storage lock of one process here, the file lock is covered by the test above)
test(
  'a Claude Code setup and a removal in two windows never leave the skill without the entry or the entry without the skill',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    let markSkillPlaced = (): void => {}
    const skillPlaced = new Promise<void>((done) => {
      markSkillPlaced = done
    })
    let releaseSetup = (): void => {}
    const setupMayContinue = new Promise<void>((done) => {
      releaseSetup = done
    })
    const settingUpWindow = await loadWindow({
      './cursorSkillDeployment': {
        ...skillDeployment,
        deployClaudeSkill: async (
          ...args: Parameters<typeof skillDeployment.deployClaudeSkill>
        ) => {
          const placed = await skillDeployment.deployClaudeSkill(...args)
          markSkillPlaced()
          await setupMayContinue
          return placed
        },
      },
    })
    const removingWindow = await loadWindow()
    // Act
    const setup = settingUpWindow.setUpClaudeCode(paths.input)
    await skillPlaced
    const lockStandsBetweenSkillAndEntry = await exists(paths.lockPath)
    const removal = removingWindow.removeClaudeCodeSetup(paths.input)
    releaseSetup()
    const [setupResult, removalResult] = await Promise.all([setup, removal])
    // Assert
    assert.equal(lockStandsBetweenSkillAndEntry, true)
    // The two windows run in contexts of their own, so their results are compared by value, not by realm.
    assert.equal(setupResult.projectServerNotice, undefined)
    assert.equal(removalResult.entry, 'removed')
    assert.equal(removalResult.skill, 'removed')
    assert.deepEqual(await paths.servers(), {})
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    assert.equal(await exists(paths.launcherPath), false)
  },
)

// Value: protects=two windows running the setup at once: the steps never interleave, so exactly one add runs and both windows end ready; fails_when=two adds run, or the second window fails on the existing entry
test(
  'two Claude Code setups in two windows that start together add the entry once',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const firstWindow = await loadWindow(),
      secondWindow = await loadWindow()
    // Act
    const results = await Promise.all([
      firstWindow.setUpClaudeCode(paths.input),
      secondWindow.setUpClaudeCode(paths.input),
    ])
    // Assert
    // The two windows run in contexts of their own, so their results are compared by value, not by realm.
    assert.deepEqual(
      results.map((result) => result.projectServerNotice),
      [undefined, undefined],
    )
    assert.equal(
      (await paths.calls()).filter((call) => call.verb === 'add').length,
      1,
    )
  },
)

/**
 * Makes a project folder, with a `.mcp.json` when a text is given.
 * @param directory - The test's temporary folder.
 * @param name - The folder's name.
 * @param mcpJson - The text of `.mcp.json`; none writes no file.
 * @returns The project folder.
 * @example const project = await projectFolder(paths.directory, 'project', '{"mcpServers":{"codebook":{}}}')
 */
async function projectFolder(
  directory: string,
  name: string,
  mcpJson?: string,
): Promise<string> {
  const folder = join(directory, name)
  await mkdir(folder)
  if (mcpJson !== undefined) await writeFile(join(folder, '.mcp.json'), mcpJson)
  return folder
}

// Value: protects=a learner whose opened project declares its own codebook server in .mcp.json, which Claude Code resolves before the user-scope entry: the finished setup carries one fixed notice that names the file; a project without such a server gets none; fails_when=the notice is missing for a project that declares the server, or appears for one that declares others only, has no file or is not opened; why_new=no test read a project's .mcp.json; seam=a real file in a temporary folder; no_claim=a local-scope server of the project (no process-free check finds it) and a project server Claude Code asks approval for
test(
  'Claude Code setup tells the learner when an opened project declares its own codebook server in .mcp.json',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const declaring = await projectFolder(
      paths.directory,
      'declaring',
      '{"mcpServers":{"other":{"command":"x"},"codebook":{"command":"node"}}}',
    )
    const declaringOthersOnly = await projectFolder(
      paths.directory,
      'others-only',
      '{"mcpServers":{"other":{"command":"x"}}}',
    )
    const withoutFile = await projectFolder(paths.directory, 'without-file')
    // Act
    const notified = await setUpClaudeCode({
      ...paths.input,
      workspaceFolders: [withoutFile, declaringOthersOnly, declaring],
    })
    const unnotified = await setUpClaudeCode({
      ...paths.input,
      workspaceFolders: [withoutFile, declaringOthersOnly],
    })
    const noFolders = await setUpClaudeCode(paths.input)
    // Assert
    assert.deepEqual(notified, {
      projectServerNotice:
        "This project's .mcp.json declares an MCP server named codebook, and Claude Code uses it in this project instead of Codebook's. Rename or remove it in .mcp.json to let Claude Code use Codebook's server.",
    })
    assert.equal(notified.projectServerNotice, CLAUDE_PROJECT_SERVER_SENTENCE)
    assert.deepEqual(unnotified, { projectServerNotice: undefined })
    assert.deepEqual(noFolders, { projectServerNotice: undefined })
  },
)

// Value: protects=a project file that cannot be trusted to be small and well formed: an unreadable .mcp.json (a folder of that name, no permission), one larger than the limit and one that is no JSON give no notice and never fail the setup; fails_when=such a file throws out of the setup, hangs it, or yields a notice
test(
  'Claude Code setup gives no notice and no failure for a .mcp.json that is unreadable, oversized or no JSON',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const asFolder = await projectFolder(paths.directory, 'as-folder')
    await mkdir(join(asFolder, '.mcp.json'))
    // A link that leads nowhere: the file cannot be read, whoever runs the test.
    const unreadable = await projectFolder(paths.directory, 'unreadable')
    await symlink(
      join(paths.directory, 'no-such-file'),
      join(unreadable, '.mcp.json'),
    )
    // The text declares a codebook server and is one byte over the limit.
    const declaration = '{"mcpServers":{"codebook":{}}}'
    const oversized = await projectFolder(
      paths.directory,
      'oversized',
      declaration.padEnd(CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES + 1, ' '),
    )
    const notJson = await projectFolder(
      paths.directory,
      'not-json',
      '{"mcpServers": codebook',
    )
    const wrongShape = await projectFolder(
      paths.directory,
      'wrong-shape',
      '{"mcpServers":["codebook"]}',
    )
    // Act
    const result = await setUpClaudeCode({
      ...paths.input,
      workspaceFolders: [asFolder, unreadable, oversized, notJson, wrongShape],
    })
    // Assert
    assert.deepEqual(result, { projectServerNotice: undefined })
    assert.deepEqual(Object.keys(await paths.servers()), ['codebook'])
  },
)
