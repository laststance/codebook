import assert from 'node:assert/strict'
import {
  access,
  appendFile,
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  CLAUDE_NODE_FAILURE_SENTENCE,
  CLAUDE_PROJECT_SERVER_SENTENCE,
  CLAUDE_WINDOWS_SENTENCE,
  claudeEntrySpec,
  claudeRemovalMessage,
  ensureClaudeWikiSkill,
  refreshClaudeCode,
  removeClaudeCodeSetup,
  setUpClaudeCode,
  type ClaudeCodeSetupInput,
} from '../claudeCodeSetup'
import type * as ClaudeCodeSetupModule from '../claudeCodeSetup'
import {
  CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE,
  CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE,
  claudeEntryReceiptPath,
} from '../claudeMcpEntry'
import * as skillDeployment from '../cursorSkillDeployment'
import { thrownMessage } from '../utils/thrownMessage'

import {
  mergeIntoFakeClaudeConfig,
  pointClaudeConfigAt,
  readFakeClaudeCalls,
  readFakeClaudeServers,
  stdioServer,
  writeFakeClaude,
  writeFakeClaudeConfig,
} from './utils/fakeClaudeProgram'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { writeSkillReferences } from './utils/writeSkillReferences'

const POSIX_ONLY = { skip: process.platform === 'win32' }
// The entry's command is a file that exists on every machine that runs these tests: the window-load refresh checks that the recorded Node can still be started.
const NODE = process.execPath
const SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.0"\n---\n\nPublish with node {{CODEBOOK_PUBLISHER_PATH}}.\n`
const NEXT_SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.1"\n---\n\nUse current state first. Publish with node {{CODEBOOK_PUBLISHER_PATH}}.\n`
const BUSY_SENTENCE =
  'Another Codebook window is changing the Claude Code setup right now. Wait a moment, then run the command again.'

/**
 * What the learner reads while Codebook's entry still stands after the removal, written out so a change of its wording fails the tests: the command that takes the server away names the configuration file it edits and the folder that `CLAUDE_CONFIG_DIR` names.
 * @param paths - The folders of {@link fixture}.
 * @returns The whole sentence.
 * @example removeByHandSentence(paths) // => 'Codebook keeps its Claude Code MCP server named codebook, because it never removes a server itself: run CLAUDE_CONFIG_DIR=/tmp/x claude mcp remove codebook --scope user in a terminal (it edits /tmp/x/.claude.json, the file that holds the server), then run Codebook: Remove Managed Claude Code Setup again so Codebook clears its record.'
 */
const removeByHandSentence = (paths: {
  directory: string
  state: string
}): string =>
  `Codebook keeps its Claude Code MCP server named codebook, because it never removes a server itself: run CLAUDE_CONFIG_DIR=${paths.directory} claude mcp remove codebook --scope user in a terminal (it edits ${paths.state}, the file that holds the server), then run Codebook: Remove Managed Claude Code Setup again so Codebook clears its record.`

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
  await writeSkillReferences(join(extensionPath, 'skills', 'codebook'))
  const fake = await writeFakeClaude(
    directory,
    join(claudeExtensionPath, 'resources', 'native-binary', 'claude'),
  )
  const managedFolder = join(directory, 'managed')
  const input: ClaudeCodeSetupInput = {
    extensionPath,
    storageRoot,
    claudeExtensionPath,
    resolveNode: async () => NODE,
    homeRoot,
    // A folder that holds no managed file, so no file of the machine the test runs on decides.
    managedFolder,
  }
  // Codebook reads the file the stand-in writes (CLAUDE_CONFIG_DIR), never the learner's own.
  pointClaudeConfigAt(context, fake.configDirectory)
  const servers = () => readFakeClaudeServers(fake.state)
  const calls = () => readFakeClaudeCalls(fake.log)
  return {
    input,
    managedFolder,
    directory,
    // The folder with its links resolved: a temporary folder is reached through `/var` and `/private/var` on macOS.
    realDirectory: await realpath(directory),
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

// Value: protects=a learner whose Claude Code extension ships no program and has none on PATH: the skill and the launcher are still placed and the setup ends with the exact command to run by hand, which names the stable launcher and quotes a path that holds a space; fails_when=the sentence lacks the launcher path, shows a path with a space unquoted (the pasted command splits it), or the skill or the launcher is missing (the manual command would then start nothing, or break at the next update)
test(
  'Claude Code setup without any Claude program places the skill and the launcher and refuses with the manual command that names the launcher',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // The storage path holds a space, as a Mac user's "Application Support" folder does: the manual command must quote it.
    const spacedStorageRoot = join(paths.directory, 'storage with space')
    await mkdir(spacedStorageRoot)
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
    const message = await setUpClaudeCode({
      ...paths.input,
      storageRoot: spacedStorageRoot,
      resolveNode: async () => '/usr/bin/node',
    }).then(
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
        `\`claude mcp add --scope user codebook -- /usr/bin/node '${paths.directory}/storage with space/claude-mcp/launcher.cjs' '${paths.directory}/storage with space/agent'\` in a terminal.`,
      ),
    )
    assert.match(await readFile(paths.skillPath, 'utf8'), /Publish with node/)
    assert.deepEqual(
      JSON.parse(
        await readFile(
          join(spacedStorageRoot, 'claude-mcp', 'current.json'),
          'utf8',
        ),
      ),
      { bridge: join(paths.extensionPath, 'dist', 'claudeMcpBridge.js') },
    )
    assert.ok(
      await exists(join(spacedStorageRoot, 'claude-mcp', 'launcher.cjs')),
    )
  },
)

// Value: protects=a learner's own codebook server never being started by Codebook (O13-1): the setup, the window-load refresh and the removal call the claude program for add only (the removal never calls it), because claude mcp get and claude mcp list health-check, that is start, every server they show, and claude mcp remove deletes by name whatever entry holds the name; fails_when=any call of the program is a get, a list or a remove, so the call log holds a verb other than add (a setup that refuses the learner's server, a refresh and a removal call nothing), the setup or the removal of the learner's own server ends with another sentence than its ownership refusal, or that entry (its command and arguments) differs afterwards; no_claim=a real Claude Code program (the stand-in starts no server, so the call log is what shows that a command ran) and the window that calls the refresh at activation (the window tests stand in for it); seam=the stand-in's call log, which every call of the program appends to
test(
  'Claude Code setup, refresh and removal call the claude program only to add, never to get, list or remove',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const learnerOwn = await fixture(context)
    await writeFakeClaudeConfig(learnerOwn.state, {
      mcpServers: { codebook: stdioServer('/bin/own-server', ['--mine']) },
    })
    // Act
    pointClaudeConfigAt(context, paths.directory)
    await setUpClaudeCode(paths.input)
    await refreshClaudeCode(paths.input)
    await removeClaudeCodeSetup(paths.input)
    // The second fixture's server is the learner's own: setup and removal both refuse it, and neither starts it.
    pointClaudeConfigAt(context, learnerOwn.directory)
    const learnerSetup = await setUpClaudeCode(learnerOwn.input).then(
      () => 'set up',
      (error: Error) => error.message,
    )
    const learnerRemoval = await removeClaudeCodeSetup(learnerOwn.input).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(learnerSetup, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.equal(
      learnerRemoval,
      `${CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE} The skill was removed.`,
    )
    assert.deepEqual((await learnerOwn.servers()).codebook, {
      type: 'stdio',
      command: '/bin/own-server',
      args: ['--mine'],
      env: {},
    })
    assert.deepEqual(
      (await paths.calls()).map((call) => call.verb),
      ['add'],
    )
    assert.deepEqual(await learnerOwn.calls(), [])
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
    assert.equal(
      await readFile(paths.skillPath, 'utf8'),
      `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.1"\n---\n\nUse current state first. Publish with node ${join(updatedExtension, 'skills', 'codebook', 'publish-wiki.mjs')}.\n`,
    )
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

// Value: protects=a learner who removed the setup on purpose: the removal leaves the skill's receipt with installed false, and the next window load neither checks nor warns about the skill and places no skill; the launcher, which no removal deletes (an entry may still run it), still follows this installation; fails_when=the refresh reports the removed skill at every window load, or places a skill
test(
  'Claude Code refresh at activation after the removal throws nothing, places no skill and keeps the launcher pointer current',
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
    const updatedExtension = await nextInstall(paths.directory)
    // Act
    const result = await refreshClaudeCode({
      ...paths.input,
      extensionPath: updatedExtension,
    })
    // Assert
    assert.equal(receiptAfterRemoval.installed, false)
    assert.equal(result, 'refreshed')
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(updatedExtension, 'dist', 'claudeMcpBridge.js'),
    })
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
    assert.equal(
      await readFile(paths.skillPath, 'utf8'),
      `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.1"\n---\n\nUse current state first. Publish with node ${join(updatedExtension, 'skills', 'codebook', 'publish-wiki.mjs')}.\n`,
    )
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(updatedExtension, 'dist', 'claudeMcpBridge.js'),
    })
  },
)

// Value: protects=Remove Managed Claude Code Setup leaving Claude Code's server to the learner: it removes the skill, keeps the entry, its record and the launcher, runs no claude mcp remove, and the next removal, after the learner ran that command, clears the record and still leaves the launcher; fails_when=Codebook deletes the entry, the record goes while the entry stands, the launcher or a neighbour is deleted, or the record stays once the entry is gone; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code removal takes away the skill only, keeps the entry, its record and the launcher, and clears the record once the learner removed the entry',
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
    const other = stdioServer('x', [])
    await mergeIntoFakeClaudeConfig(paths.state, {
      mcpServers: {
        ...(await paths.servers()),
        other,
      },
    })
    // Act
    const removed = await removeClaudeCodeSetup(paths.input)
    const whileEntryStands = {
      servers: Object.keys(await paths.servers()),
      skills: await readdir(join(paths.homeRoot, '.claude', 'skills')),
      hasRecord: await exists(claudeEntryReceiptPath(paths.storageRoot)),
      hasLauncher: await exists(paths.launcherPath),
      hasPointer: await exists(paths.pointerPath),
    }
    // The learner runs claude mcp remove codebook --scope user.
    await mergeIntoFakeClaudeConfig(paths.state, { mcpServers: { other } })
    const removedAgain = await removeClaudeCodeSetup(paths.input)
    // Assert
    assert.deepEqual(removed, {
      entry: 'manual-removal-needed',
      place: { configPath: paths.state, configFolder: paths.directory },
      skill: 'removed',
    })
    assert.deepEqual(whileEntryStands, {
      servers: ['codebook', 'other'],
      skills: ['mine'],
      hasRecord: true,
      hasLauncher: true,
      hasPointer: true,
    })
    assert.deepEqual(removedAgain, {
      entry: 'removed',
      skill: 'already-removed',
    })
    await assert.rejects(readFile(claudeEntryReceiptPath(paths.storageRoot)), {
      code: 'ENOENT',
    })
    assert.ok(await exists(paths.launcherPath))
    assert.ok(await exists(paths.pointerPath))
    assert.deepEqual(
      (await paths.calls()).map((call) => call.verb),
      ['add'],
    )
  },
)

// Value: protects=the learner reading only what Remove Managed Claude Code Setup really did: nothing, the skill removed, Codebook's record of an MCP server the learner already removed cleared, the record of an earlier release cleared with no claim that the server is gone, and for an MCP server that still stands the command that removes it, which Codebook never runs, with the configuration file it edits and the CLAUDE_CONFIG_DIR folder (quoted when it needs it) or the word that the variable must not be set; fails_when=the sentence claims Codebook removed an MCP server (it never does), names a server when only the skill went, reads as a success when nothing was set up, omits the command for a server that stands, or names neither the file nor the CLAUDE_CONFIG_DIR of the command (a terminal with another value would edit another file); no_claim=the removal's own work and what reaches the learner's screen (the wording is checked here alone; the window tests show it)
test('the Claude Code removal sentence names only what the removal did', () => {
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
  const entryGoneOnly = claudeRemovalMessage({
    entry: 'removed',
    skill: 'not-installed',
  })
  const recordOnlyCleared = claudeRemovalMessage({
    entry: 'record-cleared',
    skill: 'not-installed',
  })
  const entryStands = claudeRemovalMessage({
    entry: 'manual-removal-needed',
    place: { configPath: '/home/me/.claude.json', configFolder: undefined },
    skill: 'not-installed',
  })
  const skillRemovedEntryStands = claudeRemovalMessage({
    entry: 'manual-removal-needed',
    place: {
      configPath: '/data/claude config/.claude.json',
      configFolder: '/data/claude config',
    },
    skill: 'removed',
  })
  // Assert
  assert.equal(
    nothing,
    'Codebook had set up nothing in the Claude Code extension.',
  )
  assert.equal(
    skillOnly,
    'Codebook removed its skill from the Claude Code extension.',
  )
  assert.equal(
    both,
    "Codebook removed its skill from the Claude Code extension. Codebook's Claude Code MCP server named codebook is gone, so Codebook cleared its record of it. A Claude Code chat that is already open keeps the server until you start a new chat.",
  )
  assert.equal(
    entryGoneOnly,
    "Codebook's Claude Code MCP server named codebook is gone, so Codebook cleared its record of it. A Claude Code chat that is already open keeps the server until you start a new chat.",
  )
  assert.equal(
    recordOnlyCleared,
    'Codebook cleared its record of a Claude Code MCP server named codebook that an earlier release added: the configuration file Claude Code uses now holds no such server, and the record names no file, so Codebook cannot tell whether that server still stands in another configuration file.',
  )
  assert.equal(
    entryStands,
    'Codebook keeps its Claude Code MCP server named codebook, because it never removes a server itself: run claude mcp remove codebook --scope user in a terminal where CLAUDE_CONFIG_DIR is not set (it edits /home/me/.claude.json, the file that holds the server), then run Codebook: Remove Managed Claude Code Setup again so Codebook clears its record.',
  )
  assert.equal(
    skillRemovedEntryStands,
    "Codebook removed its skill from the Claude Code extension. Codebook keeps its Claude Code MCP server named codebook, because it never removes a server itself: run CLAUDE_CONFIG_DIR='/data/claude config' claude mcp remove codebook --scope user in a terminal (it edits /data/claude config/.claude.json, the file that holds the server), then run Codebook: Remove Managed Claude Code Setup again so Codebook clears its record.",
  )
})

// Value: protects=the learner reading, after Remove Managed Claude Code Setup cleared the record of an entry they had edited, that the server of that name is theirs, that Codebook keeps it and that nothing was removed; fails_when=the sentence says the server is gone or removed (Codebook never removes one), so the learner takes the record's clearing for a removal, or says nothing about the record, so the command looks as if it did nothing; no_claim=the removal's own work (the entry tests show the record cleared and the server untouched)
test('the Claude Code removal sentence says nothing was removed when the record of an edited entry is cleared', () => {
  // Arrange / Act
  const skillRemoved = claudeRemovalMessage({
    entry: 'record-cleared-entry-kept',
    skill: 'removed',
  })
  const skillNotInstalled = claudeRemovalMessage({
    entry: 'record-cleared-entry-kept',
    skill: 'not-installed',
  })
  // Assert
  assert.equal(
    skillRemoved,
    'Codebook removed its skill from the Claude Code extension. Codebook cleared its record of the Claude Code MCP server named codebook that it added: the configuration file Claude Code uses now holds a server of that name that is not the one Codebook added (it was changed or replaced since), so that server is yours, Codebook keeps it, and nothing was removed.',
  )
  assert.equal(
    skillNotInstalled,
    'Codebook cleared its record of the Claude Code MCP server named codebook that it added: the configuration file Claude Code uses now holds a server of that name that is not the one Codebook added (it was changed or replaced since), so that server is yours, Codebook keeps it, and nothing was removed.',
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
  await writeSkillReferences(join(updatedExtension, 'skills', 'codebook'))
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
    assert.equal(
      message,
      'Codebook found no Node.js 24 or later for its connection to Claude Code. Install it from nodejs.org and restart VS Code, or enter its path in the setting codebook.nodeExecutable. Then run Codebook: Set Up AI Chat again.',
    )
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

// Value: protects=a setup that placed the skill and the launcher and then met a server of the learner's: after an update the skill and the pointer still follow this installation, and the learner's server is kept without a message; fails_when=the skill stays outdated, the pointer stays old, or the refresh complains about the kept server; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code refresh updates the skill and the pointer when a server of the learner kept the entry out',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const own = stdioServer('/bin/own', [])
    await writeFakeClaudeConfig(paths.state, { mcpServers: { codebook: own } })
    await setUpClaudeCode(paths.input).catch(() => undefined)
    const updatedExtension = await nextInstall(paths.directory)
    // Act
    const result = await refreshClaudeCode({
      ...paths.input,
      extensionPath: updatedExtension,
    })
    // Assert
    assert.equal(result, 'refreshed')
    assert.equal(
      await readFile(paths.skillPath, 'utf8'),
      `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.1"\n---\n\nUse current state first. Publish with node ${join(updatedExtension, 'skills', 'codebook', 'publish-wiki.mjs')}.\n`,
    )
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(updatedExtension, 'dist', 'claudeMcpBridge.js'),
    })
    assert.deepEqual((await paths.servers()).codebook, own)
  },
)

/**
 * Makes an executable file that stands for a versioned external Node (Homebrew, nvm, fnm, volta), so a test can set the entry up with it and then take it away.
 * @param directory - The test's temporary folder.
 * @returns The program's path.
 * @example const node = await versionedNode(paths.directory) // => '<directory>/versioned-node/bin/node'
 */
async function versionedNode(directory: string): Promise<string> {
  const folder = join(directory, 'versioned-node', 'bin')
  await mkdir(folder, { recursive: true })
  const program = join(folder, 'node')
  await writeFile(program, '#!/bin/sh\n')
  await chmod(program, 0o755)
  return program
}

// Value: protects=a learner whose external Node was upgraded or removed after the setup: the window load says that the Node of the Claude Code server is gone, in one sentence with no path, while the launcher's pointer and the skill still follow the update; fails_when=the refresh stays silent (Claude Code cannot start the server and nothing says why), the sentence shows the path, or the pointer or the skill is skipped because the Node is gone; why_new=every other refresh test keeps the entry's Node in place; seam=an executable file removed after the setup; no_claim=the Node that is present but too old (the setup's own lookup judges the version)
test(
  'Claude Code refresh says the Node of the entry is gone and still moves the launcher pointer and the skill',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const node = await versionedNode(paths.directory)
    await setUpClaudeCode({ ...paths.input, resolveNode: async () => node })
    const updatedExtension = await nextInstall(paths.directory)
    // not cleanup: this takes the Node away, as an upgrade of a versioned Node does.
    await rm(node)
    // Act
    const message = await refreshClaudeCode({
      ...paths.input,
      extensionPath: updatedExtension,
    }).then(
      () => 'refreshed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      message,
      "The Node.js program that Codebook's Claude Code server runs on is no longer there. Run Codebook: Set Up AI Chat again.",
    )
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(updatedExtension, 'dist', 'claudeMcpBridge.js'),
    })
    assert.equal(
      await readFile(paths.skillPath, 'utf8'),
      `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.1"\n---\n\nUse current state first. Publish with node ${join(updatedExtension, 'skills', 'codebook', 'publish-wiki.mjs')}.\n`,
    )
  },
)

// Value: protects=the check of the entry's Node staying silent when there is nothing to report: a recorded Node that can be started, and an entry with no record (the learner's own server, which Codebook does not own) whose command is gone; fails_when=the refresh warns for a Node that runs, or checks the command of an entry Codebook never recorded; why_new=the test above covers the Node that is gone; seam=an executable file in a temporary folder; no_claim=a Node that exists but is no executable file (the check is the system's execute right), and a real Claude Code program (the stand-in program writes Claude Code's .claude.json shape, and the second fixture's file is the one Codebook reads when it sets that fixture up)
test(
  'Claude Code refresh reports no Node failure while the recorded Node can be started or when no record names one',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const node = await versionedNode(paths.directory)
    await setUpClaudeCode({ ...paths.input, resolveNode: async () => node })
    // A second storage whose codebook server is the learner's own: setup refuses it and records nothing.
    const other = await fixture(context)
    await writeFakeClaudeConfig(other.state, {
      mcpServers: { codebook: stdioServer('/bin/own', []) },
    })
    await setUpClaudeCode({
      ...other.input,
      resolveNode: async () => join(other.directory, 'no-such-node'),
    }).catch(() => undefined)
    // Act
    const recordedNode = await refreshClaudeCode(paths.input)
    const unrecordedNode = await refreshClaudeCode(other.input)
    // Assert
    assert.equal(recordedNode, 'refreshed')
    assert.equal(unrecordedNode, 'refreshed')
  },
)

// Value: protects=the launcher refresh at window load not depending on the skill's record: with a skill receipt that cannot be read, the launcher's pointer still names the updated installation (the entry would otherwise lead to a deleted bridge) and the learner reads the sentence of the invalid record; fails_when=the unreadable skill record stops the pointer refresh, or the refresh ends without telling the learner; why_new=the edited skill test above reaches the skill's own refusal, after its record was read; seam=a receipt file that holds no JSON; no_claim=the repair of the record (the sentence names it)
test(
  'Claude Code refresh moves the launcher pointer and reports the invalid record when the skill receipt cannot be read',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    await writeFile(
      join(paths.storageRoot, 'claude-skill', 'receipt.json'),
      'not json',
    )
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
    assert.match(message, /receipt is invalid; no skill file was changed/)
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(updatedExtension, 'dist', 'claudeMcpBridge.js'),
    })
  },
)

// Value: protects=a window load that meets another window at work on the setup: the refresh ends quietly and changes no launcher file, since that window writes the current files or removes them, and it never waits for the lock; fails_when=the refresh writes the pointer or the launcher under another window's lock, or throws the busy sentence at a load (a warning at every start that overlaps a setup); why_new=the refresh took no lock before; seam=a lock file of another writer, as the setup and removal lock test leaves one; no_claim=a lock of a window that really runs
test(
  'Claude Code refresh skips the launcher without a failure while another window holds the lock of the setup',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const launcherBefore = await readFile(paths.launcherPath, 'utf8')
    const updatedExtension = await nextInstall(paths.directory)
    await writeFile(paths.lockPath, 'another writer')
    // Act
    const result = await refreshClaudeCode({
      ...paths.input,
      extensionPath: updatedExtension,
    })
    // Assert
    assert.equal(result, 'refreshed')
    assert.deepEqual(JSON.parse(await readFile(paths.pointerPath, 'utf8')), {
      bridge: join(paths.extensionPath, 'dist', 'claudeMcpBridge.js'),
    })
    assert.equal(await readFile(paths.launcherPath, 'utf8'), launcherBefore)
    assert.equal(await readFile(paths.lockPath, 'utf8'), 'another writer')
  },
)

// Value: protects=Codebook writing through no link: with the claude-mcp folder replaced by a link to a folder that holds a launcher, the refresh refuses with the sentence of the link and changes no file of the folder the link leads to; fails_when=the pointer or the launcher is written through the link; why_new=the refresh took no lock before, and the lock is what refuses a link; seam=a symbolic link in a temporary storage; no_claim=what the setup does for a link (the storage lock tests)
test(
  'Claude Code refresh writes nothing through a claude-mcp folder that is a link',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const outside = join(paths.directory, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'launcher.cjs'), 'a launcher of someone else')
    await symlink(outside, join(paths.storageRoot, 'claude-mcp'))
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
    assert.match(message, /is not a regular directory/)
    assert.match(message, /That path is a link/)
    assert.deepEqual(await readdir(outside), ['launcher.cjs'])
    assert.equal(
      await readFile(join(outside, 'launcher.cjs'), 'utf8'),
      'a launcher of someone else',
    )
  },
)

// Value: protects=removal that is half refused: an edited skill is kept and reported, and the learner still reads that the entry stays and the command that takes it away; fails_when=Codebook deletes the entry because the skill refused, or the message hides that the entry stays and how to remove it
test(
  'Claude Code removal keeps the entry and names the command for it when the skill refuses, and says so',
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
    assert.ok(message.endsWith(` ${removeByHandSentence(paths)}`))
    assert.ok((await paths.servers()).codebook)
    assert.match(await readFile(paths.skillPath, 'utf8'), /my note/)
  },
)

// Value: protects=a removal that is refused in both pieces (the learner edited the skill, and Claude Code's configuration file cannot be read): the sentence tells both refusals, the skill's first, so the learner fixes both before running the removal again; fails_when=only the skill's refusal is shown, so the learner meets the entry's only at the next run; no_claim=the wording of either refusal alone (the tests of each)
test(
  'Claude Code removal refused for an edited skill and for an unreadable configuration file tells both refusals',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    await appendFile(paths.skillPath, '\nmy note\n')
    await writeFile(paths.state, '{"mcpServers": ')
    // Act
    const message = await removeClaudeCodeSetup(paths.input).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      message,
      `The Claude Code skill was edited after setup: ${paths.skillPath}. Codebook preserved it. Codebook leaves that file alone as long as it is there. To finish the removal, delete or rename that file, then run Codebook: Remove Managed Claude Code Setup again. Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${paths.state} is not JSON. Do not move it: Claude Code keeps your other servers, your sign-in and its per-project state in that file, and a moved file signs you out. Fix it where it stands, or restore it from a backup to the same path, then run Codebook: Remove Managed Claude Code Setup again.`,
    )
    assert.match(await readFile(paths.skillPath, 'utf8'), /my note/)
    assert.ok(await exists(claudeEntryReceiptPath(paths.storageRoot)))
  },
)

// Value: protects=removal after the Claude Code extension went: the removal runs no claude command, so it needs no program; the skill is removed, the record, the entry and the launcher stay, and the learner reads the command that removes the server; fails_when=the removal says it could not find a program, the record is deleted for an entry that stands, the launcher goes while the entry stands, or the sentence misses the command
test(
  'Claude Code removal needs no claude program: it removes the skill, keeps the launcher and names the command for the server',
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
    assert.deepEqual(removal, {
      entry: 'manual-removal-needed',
      place: { configPath: paths.state, configFolder: paths.directory },
      skill: 'removed',
    })
    assert.equal(
      claudeRemovalMessage(removal),
      `Codebook removed its skill from the Claude Code extension. ${removeByHandSentence(paths)}`,
    )
    assert.deepEqual(
      JSON.parse(
        await readFile(claudeEntryReceiptPath(paths.storageRoot), 'utf8'),
      ),
      {
        ...claudeEntrySpec(paths.storageRoot, NODE),
        configPath: join(paths.directory, '.claude.json'),
        configTarget: join(paths.realDirectory, '.claude.json'),
      },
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
    // The removal ran after the setup placed both pieces, so it found both: it removed the skill and kept the entry for the learner to remove.
    assert.deepEqual(removal, {
      status: 'fulfilled',
      value: {
        entry: 'manual-removal-needed',
        place: { configPath: paths.state, configFolder: paths.directory },
        skill: 'removed',
      },
    })
    assert.ok((await paths.servers()).codebook)
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    assert.ok(await exists(claudeEntryReceiptPath(paths.storageRoot)))
  },
)

// Value: protects=a removal that changes Codebook's skill only: the learner reads that the skill was removed and the one command that removes the server, the entry, its record and the launcher stay together, and no claude command runs besides the setup's add; fails_when=a remove call runs, the sentence omits the removed skill or the command, or the record or the launcher goes while the entry stands; no_claim=the real claude program (the stand-in logs every call)
test(
  'Claude Code removal says the skill was removed and names the command for the server, and keeps the entry with its record and launcher',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    // Act
    const message = claudeRemovalMessage(
      await removeClaudeCodeSetup(paths.input),
    )
    // Assert
    assert.equal(
      message,
      `Codebook removed its skill from the Claude Code extension. ${removeByHandSentence(paths)}`,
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
      {
        ...claudeEntrySpec(paths.storageRoot, NODE),
        configPath: join(paths.directory, '.claude.json'),
        configTarget: join(paths.realDirectory, '.claude.json'),
      },
    )
    assert.ok(await exists(paths.launcherPath))
    assert.deepEqual(
      (await paths.calls()).map((call) => call.verb),
      ['add'],
    )
  },
)

// Value: protects=an entry the learner added by hand with the manual command (it equals Codebook's, with no record): setup reports it ready without claiming it, and the removal refuses it with the foreign-removal sentence, keeping the entry and the launcher it runs; fails_when=setup writes a record for it, or the removal deletes the learner's entry or its launcher; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup does not claim an entry added by hand with the manual command, and the removal keeps it and its launcher',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const manualSpec = claudeEntrySpec(paths.storageRoot, NODE)
    const manualEntry = stdioServer(manualSpec.command, manualSpec.args)
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: manualEntry },
    })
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

// Value: protects=the launcher of an entry that may still stand: Codebook set up in .claude.json, then a .config.json without a codebook server took over (Claude Code uses it first), and the removal cannot tell whether the entry in .claude.json still runs the launcher, so it keeps the record and the launcher, says which file must be in effect, and still removes the skill; fails_when=the missing entry in the active file reads as removed, so the record and the launcher go while .claude.json still holds the server (it then fails to start for good); no_claim=a real Claude Code program (the stand-in uses the active file)
test(
  'Claude Code removal keeps the record and the launcher when a .config.json took over without the entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const recordedFile = join(paths.directory, '.claude.json')
    const activeFile = join(paths.directory, '.config.json')
    await writeFakeClaudeConfig(activeFile, { mcpServers: {} })
    // Act
    const message = await removeClaudeCodeSetup(paths.input).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      message,
      `Codebook added its Claude Code MCP server named codebook to ${recordedFile}, but Claude Code uses ${activeFile} now, where no such server stands, so Codebook cannot tell whether it still stands and keeps its record: make ${recordedFile} the configuration file Claude Code uses (point CLAUDE_CONFIG_DIR back at its folder, or move the other file aside), then run Codebook: Remove Managed Claude Code Setup again there. Codebook shows the command that takes its server away only once that run has checked that the server standing in that file is the one Codebook added. The skill was removed.`,
    )
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    assert.ok(await exists(paths.launcherPath))
    assert.ok(await exists(claudeEntryReceiptPath(paths.storageRoot)))
    assert.deepEqual((await paths.servers()).codebook?.args, [
      join(paths.storageRoot, 'claude-mcp', 'launcher.cjs'),
      join(paths.storageRoot, 'agent'),
    ])
  },
)

// Value: protects=a learner whose earlier Codebook release added the entry in one configuration folder and who now points CLAUDE_CONFIG_DIR at an empty one: the record of that release names no file, so it proves nothing and the removal drops it, but it never deletes the launcher that the entry in the first folder still runs, it touches no Claude Code file, and it never tells the learner that the server is gone while it stands in the first folder; fails_when=the removal deletes the launcher (the entry in the first folder then fails to start for good), runs a claude command, keeps a record that can never prove ownership, or says that Codebook's server is gone; no_claim=a real Claude Code program (the stand-in keeps one file per folder); the record of this release, which names its file (the test above)
test(
  'Claude Code removal drops a record written before records named a file and keeps the launcher when the learner switched to another empty configuration folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    await writeFile(
      claudeEntryReceiptPath(paths.storageRoot),
      JSON.stringify(claudeEntrySpec(paths.storageRoot, NODE)),
    )
    const emptyFolder = await fixture(context)
    pointClaudeConfigAt(context, emptyFolder.directory)
    // Act
    const removal = await removeClaudeCodeSetup(paths.input)
    // Assert
    // A record of an earlier release names no file, and the file in effect holds no entry, so the record is cleared; the entry stands in the first folder, so the removal reports no removal.
    assert.equal(removal.entry, 'record-cleared')
    assert.equal(
      claudeRemovalMessage(removal),
      'Codebook removed its skill from the Claude Code extension. Codebook cleared its record of a Claude Code MCP server named codebook that an earlier release added: the configuration file Claude Code uses now holds no such server, and the record names no file, so Codebook cannot tell whether that server still stands in another configuration file.',
    )
    assert.equal(removal.skill, 'removed')
    await assert.rejects(readFile(claudeEntryReceiptPath(paths.storageRoot)), {
      code: 'ENOENT',
    })
    assert.ok(await exists(paths.launcherPath))
    assert.ok(await exists(paths.pointerPath))
    assert.deepEqual((await paths.servers()).codebook?.args, [
      join(paths.storageRoot, 'claude-mcp', 'launcher.cjs'),
      join(paths.storageRoot, 'agent'),
    ])
    assert.deepEqual(
      (await paths.calls()).map((call) => call.verb),
      ['add'],
    )
  },
)

// Value: protects=a learner who set up in one configuration folder and then points CLAUDE_CONFIG_DIR at an empty one: the second setup adds no entry there (the one record would be overwritten), keeps the first record, and neither it nor a removal in the second folder deletes the launcher that the entry in the first folder runs; fails_when=the second add overwrites the record, or the launcher goes while the first folder still holds the entry; no_claim=a real Claude Code program (the stand-in keeps one file per folder)
test(
  'Claude Code setup and removal in another empty configuration folder keep the first record, the first entry and the launcher',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const recordBefore = await readFile(
      claudeEntryReceiptPath(paths.storageRoot),
      'utf8',
    )
    const emptyFolder = await fixture(context)
    pointClaudeConfigAt(context, emptyFolder.directory)
    // Act
    const setup = await setUpClaudeCode({
      ...paths.input,
      claudeExtensionPath: emptyFolder.input.claudeExtensionPath,
    }).then(
      () => 'set up',
      (error: Error) => error.message,
    )
    const removal = await removeClaudeCodeSetup(paths.input).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.match(setup, /still holds its record of it, but Claude Code uses/)
    assert.match(removal, /but Claude Code uses .* now, where no such server/)
    assert.equal(
      await readFile(claudeEntryReceiptPath(paths.storageRoot), 'utf8'),
      recordBefore,
    )
    assert.ok(await exists(paths.launcherPath))
    assert.deepEqual((await paths.servers()).codebook?.args, [
      join(paths.storageRoot, 'claude-mcp', 'launcher.cjs'),
      join(paths.storageRoot, 'agent'),
    ])
    assert.deepEqual(await emptyFolder.calls(), [])
  },
)

// Value: protects=what the learner reads when Claude Code's configuration file gives no answer (O13-R3): the setup and the removal each name the file, the case (an empty file here) and their own command to run again, and neither changes the entry; fails_when=the removal tells the learner to run Set Up AI Chat, or a sentence names no file or no case; no_claim=the other cases of the sentence (the unit cases of the read name them); a real Claude Code (the file is the one the stand-in program uses)
test(
  'Claude Code setup and removal each name their own command when the configuration file is empty',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFile(paths.state, '')
    // Act
    const setup = await setUpClaudeCode(paths.input).then(
      () => 'set up',
      (error: Error) => error.message,
    )
    const removal = await removeClaudeCodeSetup(paths.input).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      setup,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${paths.state} is not JSON. Do not move it: Claude Code keeps your other servers, your sign-in and its per-project state in that file, and a moved file signs you out. Fix it where it stands, or restore it from a backup to the same path, then run Codebook: Set Up AI Chat again.`,
    )
    assert.equal(
      removal,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${paths.state} is not JSON. Do not move it: Claude Code keeps your other servers, your sign-in and its per-project state in that file, and a moved file signs you out. Fix it where it stands, or restore it from a backup to the same path, then run Codebook: Remove Managed Claude Code Setup again. The skill was removed.`,
    )
    assert.equal(await readFile(paths.state, 'utf8'), '')
  },
)

// Value: protects=the removal of a setup that has a record while the home .mcp.json gives no answer: the record is settled against the user scope of the recorded file alone, so the removal keeps the entry, its record and the launcher the entry runs, names the command that takes the entry away (with the file it edits), removes the skill and runs no claude mcp remove; fails_when=an unreadable home .mcp.json makes the removal refuse before the recorded user scope is looked at (the record could then never be cleared), or the removal deletes the entry or the launcher; no_claim=what the file holds (it holds no JSON); the removal without a record (it reads every scope); a real Claude Code program (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code removal keeps the entry, its record and the launcher and names the command when the home .mcp.json is no JSON',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const mcpPath = join(paths.homeRoot, '.mcp.json')
    await writeFile(mcpPath, '{ "mcpServers": ')
    // Act
    const removal = await removeClaudeCodeSetup(paths.input)
    // Assert
    assert.equal(
      claudeRemovalMessage(removal),
      `Codebook removed its skill from the Claude Code extension. ${removeByHandSentence(paths)}`,
    )
    assert.equal(await readFile(mcpPath, 'utf8'), '{ "mcpServers": ')
    assert.ok((await paths.servers()).codebook)
    assert.ok(await exists(claudeEntryReceiptPath(paths.storageRoot)))
    assert.ok(await exists(paths.launcherPath))
    assert.ok(await exists(paths.pointerPath))
    assert.deepEqual(
      (await paths.calls()).map((call) => call.verb),
      ['add'],
    )
  },
)

// Value: protects=the setup when the home .mcp.json gives no answer: it names the file and its own command and adds no entry, so the home server cannot hide an entry Codebook just wrote; fails_when=setup adds an entry (or a record) beside a home .mcp.json it could not read; no_claim=what the file holds (it holds no JSON); a real Claude Code program (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup adds no entry when the home .mcp.json is no JSON',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const mcpPath = join(paths.homeRoot, '.mcp.json')
    await writeFile(mcpPath, '{ "mcpServers": ')
    // Act
    const setup = await setUpClaudeCode(paths.input).then(
      () => 'set up',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      setup,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${mcpPath} is not JSON. Fix or move that file, then run Codebook: Set Up AI Chat again.`,
    )
    assert.deepEqual(await paths.servers(), {})
    assert.deepEqual(await paths.calls(), [])
    await assert.rejects(readFile(claudeEntryReceiptPath(paths.storageRoot)), {
      code: 'ENOENT',
    })
  },
)

// Value: protects=the setup under an organization's managed-mcp.json that names no codebook: the entry would never load, so the setup says so and adds none, while the skill and the launcher it placed before it looked at the entry stay (the README says so); fails_when=an entry is added or reported ready, or the sentence differs; no_claim=a real Claude Code program (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup under an empty managed-mcp.json places the skill and the launcher and refuses the entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const managedFile = join(paths.managedFolder, 'managed-mcp.json')
    await mkdir(paths.managedFolder)
    await writeFile(managedFile, JSON.stringify({ mcpServers: {} }))
    // Act
    const setup = await setUpClaudeCode(paths.input).then(
      () => 'set up',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      setup,
      `Your organization's managed-mcp.json at ${managedFile} controls which MCP servers Claude Code loads, so a codebook entry that Codebook adds would not load. Ask your administrator to add Codebook's server to that file.`,
    )
    assert.ok(await exists(paths.skillPath))
    assert.ok(await exists(paths.launcherPath))
    assert.deepEqual(await paths.servers(), {})
    assert.deepEqual(await paths.calls(), [])
    await assert.rejects(readFile(claudeEntryReceiptPath(paths.storageRoot)), {
      code: 'ENOENT',
    })
  },
)

// Value: protects=a removal that needs no managed file: an organization's managed-mcp.json that cannot be read (it holds no JSON) blocks the setup, but the removal changes no file that a managed file governs, so it still removes the skill and tells the learner the command for the entry; fails_when=the removal reads the managed folder and refuses on that file, so the learner can never take the skill away; no_claim=a real Claude Code program (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code removal works while the organization managed-mcp.json cannot be read',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    await mkdir(paths.managedFolder)
    await writeFile(
      join(paths.managedFolder, 'managed-mcp.json'),
      '{ "mcpServers": ',
    )
    // Act
    const removed = await removeClaudeCodeSetup(paths.input).then(
      (removal) => removal,
      (error: Error) => error.message,
    )
    // Assert
    assert.deepEqual(removed, {
      entry: 'manual-removal-needed',
      place: { configPath: paths.state, configFolder: paths.directory },
      skill: 'removed',
    })
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    assert.ok((await paths.servers()).codebook)
    assert.ok(await exists(claudeEntryReceiptPath(paths.storageRoot)))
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

// Value: protects=a setup and a removal of two windows never interleaving: the lock stands while the setup is between its skill and its entry, the removal waits for it and then finds both pieces, so the skill is gone and the entry stays with its record for the learner to remove; fails_when=the lock is held for the entry change only (it is then not held when the skill is placed), so the removal can take the skill away and the setup then adds an entry the removal never saw; why_new=the test above plants another writer's lock and never meets a window that runs; seam=the setup of one window parked after its skill step by a promise, the removal of a second copy of the module; no_claim=two processes (the lock is the storage lock of one process here, the file lock is covered by the test above)
test(
  'a Claude Code setup and a removal in two windows never leave the skill without the entry or the entry without the skill',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    let didPlaceSkill = false
    let markSkillPlaced = (): void => {}
    const skillPlaced = new Promise<void>((done) => {
      markSkillPlaced = (): void => {
        didPlaceSkill = true
        done()
      }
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
    let lockStandsBetweenSkillAndEntry = false
    let removal: ReturnType<typeof removingWindow.removeClaudeCodeSetup>
    try {
      // The setup's own early failure is the one reported: the race rejects with it instead of waiting for a skill that is never placed.
      await Promise.race([skillPlaced, setup])
      assert.ok(didPlaceSkill, 'the setup ended before it placed the skill')
      lockStandsBetweenSkillAndEntry = await exists(paths.lockPath)
      removal = removingWindow.removeClaudeCodeSetup(paths.input)
    } finally {
      // A failure before this point must not leave the setup parked.
      releaseSetup()
    }
    const [setupResult, removalResult] = await Promise.all([setup, removal])
    // Assert
    assert.equal(lockStandsBetweenSkillAndEntry, true)
    // The two windows run in contexts of their own, so their results are compared by value, not by realm.
    assert.equal(setupResult.projectServerNotice, undefined)
    assert.equal(removalResult.entry, 'manual-removal-needed')
    assert.equal(removalResult.skill, 'removed')
    assert.ok((await paths.servers()).codebook)
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
    assert.ok(await exists(claudeEntryReceiptPath(paths.storageRoot)))
    assert.ok(await exists(paths.launcherPath))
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
    // The text declares a codebook server and is 1_048_577 bytes: one byte over 1 MiB, fixed here so a changed production limit cannot move it.
    const declaration = '{"mcpServers":{"codebook":{}}}'
    const oversized = await projectFolder(
      paths.directory,
      'oversized',
      declaration.padEnd(1_048_577, ' '),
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

// Value: protects=the 1 MiB limit of a project's .mcp.json as a line that includes its last byte: a valid file of exactly 1_048_576 bytes still gives the notice; fails_when=a file of exactly the limit is refused, so a learner with a large but allowed file is never told
test(
  'Claude Code setup tells the learner when a .mcp.json of exactly 1 MiB declares its own codebook server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // The text declares a codebook server and is exactly 1_048_576 bytes (1 MiB), fixed here so a changed production limit cannot move it.
    const atLimit = await projectFolder(
      paths.directory,
      'at-limit',
      '{"mcpServers":{"codebook":{}}}'.padEnd(1_048_576, ' '),
    )
    // Act
    const result = await setUpClaudeCode({
      ...paths.input,
      workspaceFolders: [atLimit],
    })
    // Assert
    assert.deepEqual(result, {
      projectServerNotice:
        "This project's .mcp.json declares an MCP server named codebook, and Claude Code uses it in this project instead of Codebook's. Rename or remove it in .mcp.json to let Claude Code use Codebook's server.",
    })
  },
)

// Value: protects=a learner who wants a Wiki from Claude Code while Codebook's server cannot start or no Node.js 24 is there: the skill alone is enough; fails_when=the skill step needs a Node or the claude program, adds the MCP server the learner did not ask for, or leaves the skill out
test(
  'an LLM Wiki request places the Claude Code skill alone, without a launcher, an MCP server or a run of the claude program',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const { extensionPath, storageRoot, homeRoot } = paths.input
    // Act
    await ensureClaudeWikiSkill({
      extensionPath,
      storageRoot,
      homeRoot,
      isAborted: () => false,
    })
    // Assert
    assert.match(
      await readFile(paths.skillPath, 'utf8'),
      /Publish with node .*publish-wiki\.mjs\./,
    )
    assert.equal(await exists(paths.launcherPath), false)
    assert.deepEqual(await paths.calls(), [])
  },
)

// Value: protects=a skill the learner wrote or edited under the name codebook: a Wiki request never replaces it; fails_when=the bytes change, or the request goes on with instructions that are not Codebook's
test(
  'an LLM Wiki request keeps a Claude Code skill that the learner owns or edited, and refuses with its sentence',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const owned = await fixture(context)
    const edited = await fixture(context)
    await mkdir(dirname(owned.skillPath), { recursive: true })
    await writeFile(owned.skillPath, 'my own skill')
    await setUpClaudeCode(edited.input)
    await writeFile(edited.skillPath, 'my edit')
    // Act
    const refusals = await Promise.all(
      [owned, edited].map(({ input }) =>
        ensureClaudeWikiSkill({ ...input, isAborted: () => false }).then(
          () => 'placed',
          (error: unknown) => thrownMessage(error),
        ),
      ),
    )
    // Assert
    assert.match(
      refusals[0] ?? '',
      /^A codebook skill directory already exists in Claude Code: .* Codebook left it untouched/,
    )
    assert.match(
      refusals[1] ?? '',
      /^The managed Claude Code skill was edited after setup: .* Codebook preserved it\./,
    )
    assert.deepEqual(
      [
        await readFile(owned.skillPath, 'utf8'),
        await readFile(edited.skillPath, 'utf8'),
      ],
      ['my own skill', 'my edit'],
    )
  },
)

// Value: protects=a learner who pressed Stop during the skill step: nothing appears in ~/.claude afterwards; fails_when=a stopped step still writes the skill
test(
  'an LLM Wiki request that was stopped before its skill step places no Claude Code skill',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    const outcome = await ensureClaudeWikiSkill({
      ...paths.input,
      isAborted: () => true,
    }).then(
      () => 'placed',
      () => 'stopped',
    )
    // Assert
    assert.equal(outcome, 'stopped')
    assert.equal(await exists(paths.skillPath), false)
  },
)

// Value: protects=a learner who pressed Stop while the skill step waited for the setup's lock: the skill every Claude Code session shares stays as it was; fails_when=the step goes on once it has the lock and brings the outdated skill to this version
test(
  'an LLM Wiki request stopped while its skill step waits for the lock leaves an outdated Claude Code skill as it is',
  POSIX_ONLY,
  async (context) => {
    // Arrange: a setup of the earlier installation; the request is stopped after the step began.
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const skillBefore = await readFile(paths.skillPath, 'utf8')
    const updatedExtension = await nextInstall(paths.directory)
    const answers = [false]
    // Act
    const outcome = await ensureClaudeWikiSkill({
      ...paths.input,
      extensionPath: updatedExtension,
      isAborted: () => answers.shift() ?? true,
    }).then(
      () => 'placed',
      (error: unknown) => thrownMessage(error),
    )
    // Assert
    assert.equal(outcome, 'Claude Code skill step aborted.')
    assert.equal(await readFile(paths.skillPath, 'utf8'), skillBefore)
  },
)
