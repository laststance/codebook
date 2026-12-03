import assert from 'node:assert/strict'
import {
  appendFile,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  CLAUDE_NODE_FAILURE_SENTENCE,
  CLAUDE_WINDOWS_SENTENCE,
  claudeEntrySpec,
  claudeRemovalMessage,
  refreshClaudeCode,
  removeClaudeCodeSetup,
  setUpClaudeCode,
  type ClaudeCodeSetupInput,
} from '../claudeCodeSetup'
import { claudeEntryReceiptPath } from '../claudeMcpEntry'

import { USER_SCOPE, writeFakeClaude } from './utils/fakeClaudeProgram'
import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32' }
const NODE = '/usr/bin/node'
const SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.0"\n---\n\nPublish with node {{CODEBOOK_PUBLISHER_PATH}}.\n`
const NEXT_SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.1"\n---\n\nUse current state first.\n`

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
  return {
    input,
    directory,
    homeRoot,
    storageRoot,
    extensionPath,
    state: fake.state,
    servers,
    skillPath: join(homeRoot, '.claude', 'skills', 'codebook', 'SKILL.md'),
  }
}

// Value: protects=the one setup command preparing the Claude Code extension: its skill appears as /codebook and its MCP entry names this installation's bridge and the agent folder; fails_when=one of the two is missing, or the entry names another path
test(
  'Claude Code setup places the skill and an MCP entry that names this installation bridge and the agent folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    await setUpClaudeCode(paths.input)
    // Assert
    assert.match(
      await readFile(paths.skillPath, 'utf8'),
      /Publish with node .*publish-wiki\.mjs\./,
    )
    assert.deepEqual((await paths.servers()).codebook?.args, [
      join(paths.extensionPath, 'dist', 'claudeMcpBridge.js'),
      join(paths.storageRoot, 'agent'),
    ])
    assert.deepEqual(
      claudeEntrySpec(paths.extensionPath, paths.storageRoot, NODE).args,
      (await paths.servers()).codebook?.args,
    )
  },
)

// Value: protects=a learner whose Claude Code extension ships no program and has none on PATH: the skill is still placed and the setup ends with the exact command to run by hand; fails_when=the sentence lacks the bridge path, or the skill is missing
test(
  'Claude Code setup without any Claude program places the skill and refuses with the manual command',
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
    assert.match(
      message,
      /`claude mcp add --scope user codebook -- \/usr\/bin\/node .*claudeMcpBridge\.js .*agent` in a terminal\.$/,
    )
    assert.match(await readFile(paths.skillPath, 'utf8'), /Publish with node/)
  },
)

// Value: protects=a Codebook update reaching Claude Code at window load: the skill is updated to the new bytes and the entry moves to the new install folder, so the next chat does not start a deleted bridge; fails_when=the old entry stays, or the skill stays outdated
test(
  'Claude Code refresh at activation moves the entry and the skill to the updated installation',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const updatedExtension = join(paths.directory, 'codebook-next')
    await mkdir(join(updatedExtension, 'skills', 'codebook'), {
      recursive: true,
    })
    await writeFile(
      join(updatedExtension, 'skills', 'codebook', 'SKILL.md'),
      NEXT_SKILL,
    )
    await writeFile(
      join(updatedExtension, 'skills', 'codebook', 'publish-wiki.mjs'),
      'console.log("p2");\n',
    )
    // Act
    const result = await refreshClaudeCode({
      ...paths.input,
      extensionPath: updatedExtension,
    })
    // Assert
    assert.equal(result, 'refreshed')
    assert.equal(await readFile(paths.skillPath, 'utf8'), NEXT_SKILL)
    assert.deepEqual((await paths.servers()).codebook?.args, [
      join(updatedExtension, 'dist', 'claudeMcpBridge.js'),
      join(paths.storageRoot, 'agent'),
    ])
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
  },
)

// Value: protects=Claude Code's extension being uninstalled after setup: activation neither fails nor complains, because nothing can be refreshed; fails_when=activation throws or shows an error for a missing program
test(
  'Claude Code refresh at activation stays silent when the Claude Code extension is gone',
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
    const result = await refreshClaudeCode({
      ...paths.input,
      claudeExtensionPath: undefined,
    })
    // Assert
    assert.equal(result, 'refreshed')
  },
)

// Value: protects=Remove Managed Claude Code Setup returning the learner's Claude Code to how it was: the skill folder, the entry and the record are gone, and another skill and server stay; fails_when=either Codebook piece stays, or a neighbour is deleted
test(
  'Claude Code removal takes away the skill, the entry and the record and keeps the learner other files',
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

// Value: protects=Windows learners: the setup stops before it places anything and says why, instead of reporting a ready setup whose bridge can never name its window; fails_when=a skill or an entry is placed on win32, or the sentence differs
test(
  'Claude Code setup on Windows stops before it places a skill or an entry',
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
  },
)

// Value: protects=a learner without an external Node.js 24: one fixed sentence that names the setting, with no text of the failed program, and nothing placed; fails_when=the program's own text reaches the sentence, or a skill is placed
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
  },
)

// Value: protects=a skill folder of the learner's own: setup refuses at the skill and adds no MCP entry, so nothing is left half installed; fails_when=an entry is added although the skill was refused
test(
  'Claude Code setup refuses a skill folder of the learner and adds no MCP entry',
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
  },
)

// Value: protects=the two pieces being independent at window load: a skill the learner edited is reported, and the entry is still moved to the updated install folder; fails_when=the edited skill stops the entry refresh, or the edit is overwritten
test(
  'Claude Code refresh moves the entry even when the skill was edited',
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
    assert.deepEqual((await paths.servers()).codebook?.args, [
      join(updatedExtension, 'dist', 'claudeMcpBridge.js'),
      join(paths.storageRoot, 'agent'),
    ])
    assert.match(await readFile(paths.skillPath, 'utf8'), /my note/)
  },
)

// Value: protects=a setup that placed the skill and then met a server of the learner's: after an update the skill still follows this installation, and the learner's server is kept without a message; fails_when=the skill stays outdated, or the refresh complains about the kept server
test(
  'Claude Code refresh updates the skill when only the skill was set up',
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

// Value: protects=removal after the Claude Code extension went: the skill is removed, the record of the entry stays, and the learner reads the command that removes the server; fails_when=the record is deleted for an entry that stands, or the sentence misses the command
test(
  'Claude Code removal without a program removes the skill and names the command for the server',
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
      claudeEntrySpec(paths.extensionPath, paths.storageRoot, NODE),
    )
    await assert.rejects(readFile(paths.skillPath), { code: 'ENOENT' })
  },
)

// Value: protects=steps started together in one window run in call order, so a removal follows the setup before it, and a failed step never blocks the next; fails_when=inStepOrder is removed and the entry or skill a setup adds survives the removal; why_new=every other test calls one step at a time; seam=none; no_claim=two windows (the storage lock tests)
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
    assert.deepEqual(setup, { status: 'fulfilled', value: undefined })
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

// Value: protects=a window load with no usable external Node: the skill is still updated and the learner reads the one fixed Node sentence, never the lookup's text; fails_when=the refresh skips the skill check, or the failed lookup's text reaches the sentence; why_new=only setup tests the Node failure; the refresh path has none; seam=none; no_claim=a real Node lookup (a stand-in throws)
test(
  'Claude Code refresh without a usable external Node still updates the skill and shows the fixed Node sentence',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUpClaudeCode(paths.input)
    const updatedExtension = await nextInstall(paths.directory)
    // Act
    const message = await refreshClaudeCode({
      ...paths.input,
      extensionPath: updatedExtension,
      resolveNode: async () => {
        throw new Error('spawn node ENOENT with secret detail')
      },
    }).then(
      () => 'refreshed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_NODE_FAILURE_SENTENCE)
    assert.equal(await readFile(paths.skillPath, 'utf8'), NEXT_SKILL)
    // The entry keeps naming the installation it was set up for: no Node, no new entry.
    assert.deepEqual((await paths.servers()).codebook?.args, [
      join(paths.extensionPath, 'dist', 'claudeMcpBridge.js'),
      join(paths.storageRoot, 'agent'),
    ])
  },
)

// Value: protects=a removal whose claude mcp remove fails: the learner reads the fixed sentence and that the skill was removed; the entry and its record stay together; fails_when=the sentence omits the removed skill, shows the program's text, or the record goes while the entry stands; why_new=the entry layer test checks the record, not the composed sentence; seam=none; no_claim=the real claude program (the fake switches on __failRemove)
test(
  'Claude Code removal whose claude mcp remove fails says the skill was removed and keeps the entry with its record',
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
      join(paths.extensionPath, 'dist', 'claudeMcpBridge.js'),
      join(paths.storageRoot, 'agent'),
    ])
    assert.deepEqual(
      JSON.parse(
        await readFile(claudeEntryReceiptPath(paths.storageRoot), 'utf8'),
      ),
      claudeEntrySpec(paths.extensionPath, paths.storageRoot, NODE),
    )
  },
)
