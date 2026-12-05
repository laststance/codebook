import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  ensureClaudeMcpEntry,
  removeClaudeMcpEntry,
  type ClaudeMcpEntrySpec,
} from '../claudeMcpEntry'

import {
  pointClaudeConfigAt,
  readFakeClaudeServers,
  stdioServer,
  writeFakeClaude,
  writeFakeClaudeConfig,
} from './utils/fakeClaudeProgram'
import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32' }
const SPEC: ClaudeMcpEntrySpec = {
  command: '/usr/bin/node',
  args: ['/ext/codebook-0.2.156/dist/claudeMcpBridge.js', '/private/agent'],
}
/** A server of the learner's own that holds the name codebook in the recorded file after Codebook's entry was replaced there. */
const LEARNERS_SERVER = { command: '/opt/own/codebook-server', args: [] }

/**
 * Makes the stand-in program, a private storage, a home folder and a managed folder (not created: no organization file stands), and points `CLAUDE_CONFIG_DIR` at the folder of the stand-in's `.claude.json`; the folders are removed when the test ends.
 * @param context - The test context.
 * @returns The paths of the folders and of the stand-in's two configuration files (`state` is `.claude.json`, `olderState` the `.config.json` that takes its place once it exists).
 * @example const paths = await fixture(context)
 */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-other-'))
  context.after(() => removeTestFolder(directory))
  const storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home'),
    managedFolder = join(directory, 'managed')
  await mkdir(storageRoot)
  await mkdir(homeRoot)
  const fake = await writeFakeClaude(directory)
  pointClaudeConfigAt(context, fake.configDirectory)
  return {
    ...fake,
    directory,
    realDirectory: await realpath(directory),
    storageRoot,
    homeRoot,
    managedFolder,
    receiptPath: join(storageRoot, 'claude-mcp', 'entry.json'),
  }
}

type Paths = Awaited<ReturnType<typeof fixture>>

/** Runs the setup's entry step with the fixture's folders. */
const setUp = (paths: Paths) =>
  ensureClaudeMcpEntry(
    paths.program,
    SPEC,
    paths.storageRoot,
    paths.homeRoot,
    paths.managedFolder,
  )

/**
 * Turns the end of a step into text a test compares: the sentence of the refusal, or `finished` when none came.
 * @param run - The step's promise.
 * @returns The refusal's message, or `finished`.
 * @example await messageOf(removeClaudeMcpEntry('/private', '/home/me')) // => 'finished' after a removal that ran
 */
const messageOf = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'finished',
    (error: Error) => error.message,
  )

/**
 * Sets up Codebook's entry in the `.claude.json`, replaces that entry by a server of the learner's own with the same name (the learner did this while another file was in effect), and then lets an empty `.config.json` take over, so the record names a file that is not the one in effect and that holds a server that is not Codebook's.
 * @param paths - The fixture's folders.
 * @example await recordInFileThatHoldsLearnersServer(paths)
 */
async function recordInFileThatHoldsLearnersServer(
  paths: Paths,
): Promise<void> {
  await setUp(paths)
  await writeFakeClaudeConfig(paths.state, {
    mcpServers: { codebook: LEARNERS_SERVER },
  })
  await writeFakeClaudeConfig(paths.olderState, { mcpServers: {} })
}

// Value: protects=a learner whose recorded .claude.json now holds a codebook server of their own (replaced while a .config.json was in effect): the removal in the .config.json cannot read that file, so it never tells the learner to run claude mcp remove there, which would delete their own server by name; it tells them to run the removal again once the recorded file is in effect, where Codebook checks the entry first; fails_when=the sentence names claude mcp remove for a file Codebook has not looked at; no_claim=a real Claude Code program (the stand-in uses the active file); the answer of the removal once the recorded file is in effect (the ownership tests cover it)
test(
  'Claude Code removal never names claude mcp remove for the recorded file while another configuration file is in effect',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await recordInFileThatHoldsLearnersServer(paths)
    // Act
    const message = await messageOf(
      removeClaudeMcpEntry(paths.storageRoot, paths.homeRoot),
    )
    // Assert
    assert.doesNotMatch(message, /claude mcp remove/)
    assert.equal(
      message,
      `Codebook added its Claude Code MCP server named codebook to ${paths.state}, but Claude Code uses ${paths.olderState} now, where no such server stands, so Codebook cannot tell whether it still stands and keeps its record: make ${paths.state} the configuration file Claude Code uses (point CLAUDE_CONFIG_DIR back at its folder, or move the other file aside), then run Codebook: Remove Managed Claude Code Setup again there. Codebook shows the command that takes its server away only once that run has checked that the server standing in that file is the one Codebook added.`,
    )
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')).configPath,
      paths.state,
    )
  },
)

// Value: protects=the same learner on the setup path: the setup in the .config.json adds nothing and says how to set up there instead, and its steps send the learner to the removal of Codebook first, never to claude mcp remove in a recorded file whose entry Codebook has not checked; fails_when=the sentence names claude mcp remove before the removal has checked the entry in the recorded file; no_claim=a real Claude Code program (the stand-in uses the active file)
test(
  'Claude Code setup never names claude mcp remove for the recorded file while another configuration file is in effect',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await recordInFileThatHoldsLearnersServer(paths)
    // Act
    const message = await messageOf(setUp(paths))
    // Assert
    assert.doesNotMatch(message, /claude mcp remove/)
    assert.equal(
      message,
      `Codebook added its Claude Code MCP server named codebook to ${paths.state} and still holds its record of it, but Claude Code uses ${paths.olderState} now, so Codebook adds nothing there: a second server would overwrite that record. To set up there instead, make ${paths.state} the configuration file Claude Code uses (point CLAUDE_CONFIG_DIR back at its folder, or move the other file aside), run Codebook: Remove Managed Claude Code Setup there (it checks that the server standing in that file is the one Codebook added, and only then shows the command that takes it away), run that command, run Codebook: Remove Managed Claude Code Setup again while that file is in effect so that Codebook clears its record, then make ${paths.olderState} the configuration file Claude Code uses again and run Codebook: Set Up AI Chat.`,
    )
  },
)

// Value: protects=the first step the new sentence names: with the recorded file back in effect and a codebook server of the learner's own standing in it, the removal keeps that server untouched, never shows a command that takes it away as Codebook's own, and clears the record of the entry Codebook added, which is gone; fails_when=the removal in the recorded file treats the learner's server as the entry Codebook added, or edits that server; no_claim=a real Claude Code program (the stand-in uses the active file)
test(
  'Claude Code removal in the recorded file keeps a codebook server of the learner that replaced the entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths)
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: {
        codebook: stdioServer(LEARNERS_SERVER.command, LEARNERS_SERVER.args),
      },
    })
    // Act
    const removal = await removeClaudeMcpEntry(
      paths.storageRoot,
      paths.homeRoot,
    )
    // Assert
    assert.deepEqual(removal, { entry: 'record-cleared-entry-kept' })
    assert.deepEqual(
      (await readFakeClaudeServers(paths.state)).codebook?.command,
      LEARNERS_SERVER.command,
    )
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=a learner whose earlier Codebook release left a record that names no file and who now points CLAUDE_CONFIG_DIR at an empty folder while the entry still stands in the first folder: the removal clears the record that can prove nothing, but it never reports the server removed, because it stands in the first folder; fails_when=the empty folder reads as the entry being gone, so the learner is told that Codebook's server is gone while Claude Code still lists it from the first folder; no_claim=a real Claude Code program (the stand-in keeps one file per folder); the removal of a record that names its file (the ownership tests cover it)
test(
  'Claude Code removal does not report the entry removed when a record without a file meets an empty configuration folder while the entry stands in the first folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths)
    await writeFile(paths.receiptPath, JSON.stringify(SPEC))
    const emptyFolder = await mkdtemp(join(tmpdir(), 'codebook-claude-empty-'))
    context.after(() => removeTestFolder(emptyFolder))
    pointClaudeConfigAt(context, emptyFolder)
    // Act
    const removal = await removeClaudeMcpEntry(
      paths.storageRoot,
      paths.homeRoot,
    )
    // Assert
    assert.deepEqual(removal, { entry: 'record-cleared' })
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
    assert.deepEqual(
      (await readFakeClaudeServers(paths.state)).codebook?.args,
      SPEC.args,
    )
  },
)
