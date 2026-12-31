import assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import {
  CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE,
  CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE,
  ensureClaudeMcpEntry,
  removeClaudeMcpEntry,
  type ClaudeMcpEntrySpec,
} from '../claudeMcpEntry'
import type * as ClaudeMcpEntryModule from '../claudeMcpEntry'
import * as atomicPrivateBytes from '../utils/atomicPrivateBytes'
import * as readLinkedFile from '../utils/readLinkedFileWithinLimit'
import * as readRegularFile from '../utils/readRegularFileWithinLimit'

import {
  mergeIntoFakeClaudeConfig,
  pointClaudeConfigAt,
  readFakeClaudeServers,
  readFakeClaudeVerbs,
  stdioServer,
  writeFakeClaude,
  writeFakeClaudeConfig,
} from './utils/fakeClaudeProgram'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

const runProgram = promisify(childProcess.execFile)
const POSIX_ONLY = { skip: process.platform === 'win32' }
const SPEC: ClaudeMcpEntrySpec = {
  command: '/usr/bin/node',
  args: ['/ext/codebook-0.2.156/dist/claudeMcpBridge.js', '/private/agent'],
}
/**
 * What the learner reads when the removal meets a server that equals a record that cannot show that Codebook added it (the record names no file, or is pending), written out so a change of its wording fails the tests: the command that takes the server away names the configuration file it edits and the folder that `CLAUDE_CONFIG_DIR` names.
 * @param file - The configuration file in effect and the folder that holds it, as the stand-in's `state` and `configDirectory` give them.
 * @returns The whole sentence.
 * @example unprovenRemovalSentence({ state: '/tmp/x/.claude.json', configDirectory: '/tmp/x' }) // => 'Codebook keeps the Claude Code MCP server named codebook and its record: … To take it away, run CLAUDE_CONFIG_DIR=/tmp/x claude mcp remove codebook --scope user in a terminal (it edits /tmp/x/.claude.json, the file that holds the server), then run Codebook: Remove Managed Claude Code Setup again.'
 */
const unprovenRemovalSentence = (file: {
  state: string
  configDirectory: string
}): string =>
  `Codebook keeps the Claude Code MCP server named codebook and its record: the record cannot show that Codebook added this server (an earlier release wrote it without a configuration file, or Codebook stopped before it confirmed its own add), so Codebook cannot tell whether an earlier release added the server or you did. To take it away, run CLAUDE_CONFIG_DIR=${file.configDirectory} claude mcp remove codebook --scope user in a terminal (it edits ${file.state}, the file that holds the server), then run Codebook: Remove Managed Claude Code Setup again.`

/**
 * Makes the stand-in program, a private storage, a home folder and a managed folder (not created: no organization file stands), and points `CLAUDE_CONFIG_DIR` at the folder of the stand-in's `.claude.json`; the folders are removed and the variable is restored when the test ends.
 * @param context - The test context.
 * @returns The paths, the stand-in's files and the helpers a test reads its results with.
 * @example const paths = await fixture(context)
 */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-receipt-'))
  context.after(() => removeTestFolder(directory))
  const storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home'),
    managedFolder = join(directory, 'managed')
  await mkdir(storageRoot)
  await mkdir(homeRoot)
  const fake = await writeFakeClaude(directory)
  pointClaudeConfigAt(context, fake.configDirectory)
  const verbs = () => readFakeClaudeVerbs(fake.log)
  return {
    ...fake,
    directory,
    // The folder with its links resolved: a temporary folder is reached through `/var` and `/private/var` on macOS.
    realDirectory: await realpath(directory),
    storageRoot,
    homeRoot,
    managedFolder,
    verbs,
    servers: () => readFakeClaudeServers(fake.state),
    receiptPath: join(storageRoot, 'claude-mcp', 'entry.json'),
  }
}

type Paths = Awaited<ReturnType<typeof fixture>>

/** Runs the setup's entry step with the fixture's folders. */
const setUp = (paths: Paths, spec: ClaudeMcpEntrySpec) =>
  ensureClaudeMcpEntry(
    paths.program,
    spec,
    paths.storageRoot,
    paths.homeRoot,
    paths.managedFolder,
  )

/** Runs the removal's entry step with the fixture's folders. */
const takeAway = (paths: Paths) =>
  removeClaudeMcpEntry(paths.storageRoot, paths.homeRoot).then(
    ({ entry }) => entry,
  )

/**
 * Turns the end of a step into text a test compares: the sentence of the refusal, or `finished` when none came.
 * @param run - The step's promise.
 * @returns The refusal's message, or `finished`.
 * @example await messageOf(takeAway(paths)) // => 'finished' after a removal that ran
 */
const messageOf = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'finished',
    (error: Error) => error.message,
  )

/**
 * The record of an entry added to the `.claude.json` of a fixture's configuration folder.
 * @param paths - The folders of {@link fixture}.
 * @param spec - The entry that was added.
 * @returns The record's JSON value, without the mark of a record written before the add.
 * @example recordOf(paths, SPEC) // => { command: '/usr/bin/node', args: [...], configPath: '/tmp/x/.claude.json', configTarget: '/private/tmp/x/.claude.json' }
 */
const recordOf = (
  paths: { directory: string; realDirectory: string },
  spec: ClaudeMcpEntrySpec,
) => ({
  ...spec,
  configPath: join(paths.directory, '.claude.json'),
  configTarget: join(paths.realDirectory, '.claude.json'),
})

/**
 * The sentence the learner reads when a managed-mcp.json takes the user scope out of use, written out so a change of its wording fails the tests.
 * @param path - The managed-mcp.json the sentence names.
 * @returns The whole sentence.
 * @example exclusiveSentence('/etc/claude-code/managed-mcp.json') // => "Your organization's managed-mcp.json at /etc/claude-code/managed-mcp.json controls which MCP servers Claude Code loads, so a codebook entry that Codebook adds would not load. Ask your administrator to add Codebook's server to that file."
 */
const exclusiveSentence = (path: string): string =>
  `Your organization's managed-mcp.json at ${path} controls which MCP servers Claude Code loads, so a codebook entry that Codebook adds would not load. Ask your administrator to add Codebook's server to that file.`

/**
 * Loads a second copy of the entry module whose `claude mcp` commands are surrounded by a change of the files, the way the learner or another program acts in the instant between Codebook's last look and the command, or while the command runs.
 * @param around - What runs before the command and after it; each gets the verb of the command (`add`).
 * @returns The module.
 * @example const entry = await loadEntryAroundCommands({ after: async () => deployManagedFile() })
 */
async function loadEntryAroundCommands(around: {
  before?: (verb: string) => Promise<void>
  after?: (verb: string) => Promise<void>
}): Promise<typeof ClaudeMcpEntryModule> {
  const runCommand = promisify(childProcess.execFile)
  // The module wraps `execFile` with `promisify`, which reads this custom form.
  const execFile = Object.assign(
    () => {
      throw new Error('the entry module runs commands through promisify')
    },
    {
      [promisify.custom]: async (
        program: string,
        args: string[],
        options: childProcess.ExecFileOptions,
      ) => {
        const verb = args[1] ?? ''
        await around.before?.(verb)
        try {
          return await runCommand(program, args, options)
        } finally {
          await around.after?.(verb)
        }
      },
    },
  )
  return loadModule<typeof ClaudeMcpEntryModule>(
    resolve(__dirname, '../claudeMcpEntry.js'),
    { 'node:child_process': { ...childProcess, execFile } },
    {},
    {
      './utils/runMcpProgram': resolve(__dirname, '../utils/runMcpProgram.js'),
    },
  )
}

/**
 * Loads a second copy of the entry module whose write of the record is followed by a change of the files, the way another program acts while Codebook's write (with its fsync) is under way.
 * The change runs once, right after the first write of the record.
 * @param afterWrite - What changes the files.
 * @returns The module.
 * @example const entry = await loadEntryChangedAfterRecordWrite(async () => deployManagedFile())
 */
async function loadEntryChangedAfterRecordWrite(
  afterWrite: () => Promise<void>,
): Promise<typeof ClaudeMcpEntryModule> {
  let hasChanged = false
  return loadModule<typeof ClaudeMcpEntryModule>(
    resolve(__dirname, '../claudeMcpEntry.js'),
    {
      './utils/atomicPrivateBytes': {
        ...atomicPrivateBytes,
        atomicPrivateBytes: async (
          ...args: Parameters<typeof atomicPrivateBytes.atomicPrivateBytes>
        ) => {
          await atomicPrivateBytes.atomicPrivateBytes(...args)
          if (hasChanged) return
          hasChanged = true
          await afterWrite()
        },
      },
    },
  )
}

// Value: protects=a learner who set up in one Claude Code configuration file and then points CLAUDE_CONFIG_DIR at another, empty one: the second setup adds nothing there, keeps the first file's record (a second add would overwrite the only record, and the entry in the first file would lose it for good), and names the recorded file with the way out; fails_when=the add runs in the second file and overwrites the record, or the sentence leaves out the recorded file, the command that removes the entry there or the removal command that clears the record before the setup in the second file (a setup right after the manual removal adds the entry to the first file again, and a setup in the second file stays refused while the record stands); no_claim=a real Claude Code program (a second stand-in program keeps the second file); the launcher, which no removal deletes (the setup tests cover it)
test(
  'Claude Code setup in another configuration file refuses while the record names the first one, and keeps that record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const first = await fixture(context)
    await setUp(first, SPEC)
    const second = await fixture(context)
    // The second fixture pointed CLAUDE_CONFIG_DIR at its own folder, which holds no codebook server.
    // Act
    const message = await messageOf(
      ensureClaudeMcpEntry(
        second.program,
        SPEC,
        first.storageRoot,
        first.homeRoot,
        first.managedFolder,
      ),
    )
    // Assert
    assert.equal(
      message,
      `Codebook added its Claude Code MCP server named codebook to ${first.state} and still holds its record of it, but Claude Code uses ${second.state} now, so Codebook adds nothing there: a second server would overwrite that record. To set up there instead, make ${first.state} the configuration file Claude Code uses (point CLAUDE_CONFIG_DIR back at its folder, or move the other file aside), run Codebook: Remove Managed Claude Code Setup there (it checks that the server standing in that file is the one Codebook added, and only then shows the command that takes it away), run that command, run Codebook: Remove Managed Claude Code Setup again while that file is in effect so that Codebook clears its record, then make ${second.state} the configuration file Claude Code uses again and run Codebook: Set Up AI Chat.`,
    )
    assert.deepEqual(await second.verbs(), [])
    assert.deepEqual(await second.servers(), {})
    assert.deepEqual(
      JSON.parse(await readFile(first.receiptPath, 'utf8')),
      recordOf(first, SPEC),
    )
  },
)

// Value: protects=the way out of the refusal above: while the second folder is in effect the removal keeps the record and names the first file and the entry stands untouched there; the learner then points CLAUDE_CONFIG_DIR back at the first folder and runs claude mcp remove codebook --scope user there (the stand-in program), Codebook's removal clears the record because the file it names no longer holds the entry, and a setup in the second folder adds the entry and records that file; fails_when=the removal in the wrong folder clears the record or touches the first file (the entry there then loses its owner), the learner's removal in the first folder does not take the entry out (the steps the sentence names would not work), the removal in the right folder keeps a record whose entry is gone, or the setup stays refused after the record is cleared; no_claim=a real Claude Code program (the stand-in program removes from its own folder's file, and a second stand-in program keeps the second file)
test(
  'Claude Code setup in another configuration file adds the entry once the removal cleared the record of the first file',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const first = await fixture(context)
    await setUp(first, SPEC)
    const second = await fixture(context)
    const addInSecond = (): Promise<string> =>
      ensureClaudeMcpEntry(
        second.program,
        SPEC,
        first.storageRoot,
        first.homeRoot,
        first.managedFolder,
      )
    // Act
    // The second folder is the one in effect, and the entry still stands in the first file.
    const refusedBeforeClearing = await messageOf(addInSecond())
    const removalInSecondFolder = await messageOf(takeAway(first))
    const recordKept = JSON.parse(await readFile(first.receiptPath, 'utf8'))
    const firstServersWhileSecondInEffect = await first.servers()
    // The learner points CLAUDE_CONFIG_DIR back at the first folder and runs claude mcp remove codebook --scope user there.
    pointClaudeConfigAt(context, first.configDirectory)
    await runProgram(
      first.program,
      ['mcp', 'remove', 'codebook', '--scope', 'user'],
      { cwd: first.homeRoot },
    )
    const firstServersAfterLearnersRemoval = await first.servers()
    const removalInFirstFolder = await takeAway(first)
    pointClaudeConfigAt(context, second.configDirectory)
    const change = await addInSecond()
    // Assert
    assert.match(
      refusedBeforeClearing,
      /^Codebook added its Claude Code MCP server named codebook to .* and still holds its record of it/,
    )
    assert.match(removalInSecondFolder, /but Claude Code uses .* now/)
    assert.deepEqual(recordKept, recordOf(first, SPEC))
    assert.deepEqual(firstServersWhileSecondInEffect.codebook?.args, SPEC.args)
    assert.deepEqual(firstServersAfterLearnersRemoval, {})
    assert.equal(removalInFirstFolder, 'removed')
    assert.equal(change, 'added')
    assert.deepEqual(await first.verbs(), ['add', 'remove'])
    assert.deepEqual(await second.verbs(), ['add'])
    assert.deepEqual(
      JSON.parse(await readFile(first.receiptPath, 'utf8')),
      recordOf(second, SPEC),
    )
  },
)

// Value: protects=an organization's managed-mcp.json that arrives after Codebook's first look but before its add: the look before the command reads the managed files again, so the setup refuses with the sentence that names the file, runs no claude mcp add and keeps no record; fails_when=the look before the command forgets the managed files, so the add runs and the setup reports an entry added that Claude Code never loads; no_claim=a real Claude Code program, which itself refuses the add under that file (the stand-in does not); seam=the write of the record, handed to loadModule, creates the managed file right after the real write because no order of file system calls places that change between two steps of the setup
test(
  'Claude Code setup refuses, adds no entry and drops its record when a managed-mcp.json arrives while the record is written',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const managedFile = join(paths.managedFolder, 'managed-mcp.json')
    const entry = await loadEntryChangedAfterRecordWrite(async () => {
      await mkdir(paths.managedFolder)
      await writeFile(managedFile, JSON.stringify({ mcpServers: {} }))
    })
    // Act
    const message = await messageOf(
      entry.ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(message, exclusiveSentence(managedFile))
    assert.deepEqual(await paths.verbs(), [])
    assert.deepEqual(await paths.servers(), {})
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=an organization's managed-mcp.json that arrives while claude mcp add runs: the command exited 0 and the entry reads back, but Claude Code will never load it, so the setup is not reported added; it says why with the sentence that names the file, and the record of the entry that stands is kept confirmed; fails_when=the setup reports the entry added (the learner then waits for tools that never come), or the record is dropped while the entry stands; no_claim=a real Claude Code program (the file is created by a stand-in for the command, right after it ends); seam=the child process that runs claude mcp
test(
  'Claude Code setup does not report an entry added when a managed-mcp.json arrives while the add runs',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const managedFile = join(paths.managedFolder, 'managed-mcp.json')
    const entry = await loadEntryAroundCommands({
      after: async (verb) => {
        if (verb !== 'add') return
        await mkdir(paths.managedFolder)
        await writeFile(managedFile, JSON.stringify({ mcpServers: {} }))
      },
    })
    // Act
    const message = await messageOf(
      entry.ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(message, exclusiveSentence(managedFile))
    assert.deepEqual(await paths.verbs(), ['add'])
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=a failed claude mcp add under an organization's managed-mcp.json that arrived meanwhile (the real command fails there): the learner reads that the organization controls the servers, not that the command failed, and no record stands; fails_when=the plain failure sentence hides the cause, or an equal entry is reported present although it never loads; no_claim=a real Claude Code program (the stand-in fails by a switch of its state and the file is created by a stand-in for the command); seam=the child process that runs claude mcp, with the stand-in's __addThenFail switch
test(
  'Claude Code setup names the organization file, not a failed command, when the add fails under a managed-mcp.json that arrived meanwhile',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFakeClaudeConfig(paths.state, { __addThenFail: true })
    const managedFile = join(paths.managedFolder, 'managed-mcp.json')
    const entry = await loadEntryAroundCommands({
      before: async (verb) => {
        if (verb !== 'add') return
        await mkdir(paths.managedFolder)
        await writeFile(managedFile, JSON.stringify({ mcpServers: {} }))
      },
    })
    // Act
    const message = await messageOf(
      entry.ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(message, exclusiveSentence(managedFile))
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=the record Codebook writes before claude mcp add runs: while the command runs the record carries the pending mark, and only the read back after exit 0 replaces it with the record that shows the add; fails_when=the record before the add is indistinguishable from a confirmed one (a host that stops before the add leaves a record that a learner's later manual add then reads as Codebook's), or the mark stays after a good add; no_claim=a real Claude Code program (the stand-in writes the file in Claude Code's shape and Codebook reads that same file); seam=the child process that runs claude mcp, whose start reads the record
test(
  'Claude Code setup writes its record as pending before the add and confirms it after the read back',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    let recordWhileAddRuns: unknown
    const entry = await loadEntryAroundCommands({
      before: async (verb) => {
        if (verb === 'add')
          recordWhileAddRuns = JSON.parse(
            await readFile(paths.receiptPath, 'utf8'),
          )
      },
    })
    // Act
    const change = await entry.ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Assert
    assert.equal(change, 'added')
    assert.deepEqual(recordWhileAddRuns, {
      ...recordOf(paths, SPEC),
      pending: true,
    })
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=a host that stopped after it wrote the pending record and before claude mcp add ran, followed by the learner's own manual add of the same entry: the removal reads that entry as one Codebook cannot show it added, keeps it and the record, and says so; fails_when=a pending record is read as a confirmed one, so Codebook takes the learner's entry for its own; no_claim=a real Claude Code program or the real stop of a host (the record is written by hand in the shape of the pending record)
test(
  'Claude Code removal keeps an entry that equals a pending record and says it cannot tell who added it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mkdir(join(paths.storageRoot, 'claude-mcp'))
    await writeFile(
      paths.receiptPath,
      JSON.stringify({ ...recordOf(paths, SPEC), pending: true }),
    )
    const learners = stdioServer(SPEC.command, SPEC.args)
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: learners },
    })
    // Act
    const message = await messageOf(takeAway(paths))
    // Assert
    assert.equal(message, unprovenRemovalSentence(paths))
    assert.deepEqual((await paths.servers()).codebook, learners)
    assert.deepEqual(await paths.verbs(), [])
    assert.deepEqual(JSON.parse(await readFile(paths.receiptPath, 'utf8')), {
      ...recordOf(paths, SPEC),
      pending: true,
    })
  },
)

// Value: protects=a pending record next to an entry that equals what the setup wants: the entry is current and stays the learner's, and the pending record, which never showed that anything was added, is dropped so the removal keeps that entry as the learner's; fails_when=the pending record stays and later speaks for the entry, or the setup reports a failure for an entry that stands; no_claim=a real Claude Code program (the record is written by hand in the shape of the pending record)
test(
  'Claude Code setup reports an entry equal to a pending record as current and drops that record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mkdir(join(paths.storageRoot, 'claude-mcp'))
    await writeFile(
      paths.receiptPath,
      JSON.stringify({ ...recordOf(paths, SPEC), pending: true }),
    )
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: stdioServer(SPEC.command, SPEC.args) },
    })
    // Act
    const change = await setUp(paths, SPEC)
    const removal = await messageOf(takeAway(paths))
    // Assert
    assert.equal(change, 'current')
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
    assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual(await paths.verbs(), [])
  },
)

// Value: protects=an entry whose only environment variable is named __proto__: JSON.parse keeps it as an own key and a record schema drops it, so reading the schema's result would make the entry look like Codebook's variable-free one; the setup and the removal both keep it as the learner's; fails_when=the entry equals the record, so the setup reports it current (or replaces it) and the removal takes it for Codebook's (it would then name the command that deletes the learner's server instead of clearing the record and leaving the server alone); no_claim=other names the schema might drop (only __proto__ is a special key of an object); seam=the .claude.json written as text, because an object literal cannot hold the key as an own property of parsed JSON
test(
  'Claude Code setup and removal keep an entry whose only environment variable is named __proto__',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    const entryWithVariable = `{"mcpServers":{"codebook":{"type":"stdio","command":"${SPEC.command}","args":${JSON.stringify(SPEC.args)},"env":{"__proto__":"mine"}}}}`
    await writeFile(paths.state, entryWithVariable)
    // Act
    const setup = await messageOf(setUp(paths, SPEC))
    const removal = await takeAway(paths)
    // Assert
    assert.equal(setup, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.equal(removal, 'record-cleared-entry-kept')
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
    assert.equal(await readFile(paths.state, 'utf8'), entryWithVariable)
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=the words of a configuration file that changed under the read again and again (the reader answers changed): the learner reads that the file changed while Codebook read it and to run the command again, with no advice to fix or move the file (a moved .claude.json signs the learner out of Claude Code); fails_when=the sentence is the plain failure to read (it says fix or move), or it names no command to run again; no_claim=the reader's repeats and its bound (the reader's own tests); seam=the reader of the configuration file, handed to loadModule, answers a changed file for the path of the configuration file
test(
  'Claude Code setup tells the learner to run it again, not to fix or move the file, when the configuration file kept changing while it was read',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFakeClaudeConfig(paths.state, { mcpServers: {} })
    const entry = await loadModule<typeof ClaudeMcpEntryModule>(
      resolve(__dirname, '../claudeMcpEntry.js'),
      {
        './utils/readLinkedFileWithinLimit': {
          ...readLinkedFile,
          readLinkedFileWithinLimit: async (path: string, limit: number) =>
            path === paths.state
              ? { status: 'refused', refusal: 'changed' }
              : readLinkedFile.readLinkedFileWithinLimit(path, limit),
        },
      },
    )
    // Act
    const message = await messageOf(
      entry.ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(
      message,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${paths.state} changed while Codebook read it. Run Codebook: Set Up AI Chat again.`,
    )
    assert.deepEqual(await paths.verbs(), [])
  },
)

/**
 * Loads a second copy of the entry module whose first read of the record fails with a system error, the way a disk that answers `EIO` once does; every later read is the real one.
 * @param recordPath - The record's path, the only path whose read fails.
 * @param code - The system error code of the failure.
 * @returns The module.
 * @example const entry = await loadEntryWhoseFirstRecordReadFails(first.receiptPath, 'EIO')
 */
async function loadEntryWhoseFirstRecordReadFails(
  recordPath: string,
  code: string,
): Promise<typeof ClaudeMcpEntryModule> {
  let hasFailed = false
  return loadModule<typeof ClaudeMcpEntryModule>(
    resolve(__dirname, '../claudeMcpEntry.js'),
    {
      './readRegularFileWithinLimit': {
        ...readRegularFile,
        readRegularFileWithinLimit: async (path: string, limit: number) => {
          if (path === recordPath && !hasFailed) {
            hasFailed = true
            throw Object.assign(new Error(`${code}: input/output error`), {
              code,
            })
          }
          return readRegularFile.readRegularFileWithinLimit(path, limit)
        },
      },
    },
    {},
    {
      './utils/readOwnRecord': resolve(__dirname, '../utils/readOwnRecord.js'),
    },
  )
}

/**
 * The sentence the learner reads when Codebook cannot read its record of the entry, written out so a change of its wording fails the tests.
 * @param recordPath - The record's path.
 * @param code - The system error code of the failed read.
 * @param command - The title of the command that ended with it.
 * @returns The whole sentence.
 * @example unreadableRecordSentence('/private/claude-mcp/entry.json', 'EIO', 'Codebook: Set Up AI Chat') // => 'Codebook could not read its record of its Claude Code MCP server named codebook (/private/claude-mcp/entry.json: EIO), so it changes nothing and keeps the record. Run Codebook: Set Up AI Chat again; if it fails again, make that file readable by your account.'
 */
const unreadableRecordSentence = (
  recordPath: string,
  code: string,
  command: string,
): string =>
  `Codebook could not read its record of its Claude Code MCP server named codebook (${recordPath}: ${code}), so it changes nothing and keeps the record. Run ${command} again; if it fails again, make that file readable by your account.`

// Value: protects=a learner who set up in one Claude Code configuration file and runs the setup in a second, empty one while the disk fails to read the record once: the setup stops, leaves the first file's record as it was and says to run it again, and the retry then meets that record and refuses as before; fails_when=a record that exists but cannot be read counts as no record, so the setup adds the entry in the second file and its pending record overwrites the confirmed record of the first, which leaves that entry with no owner for good; no_claim=a real disk error (the read is handed an EIO by loadModule) or the wording of every other code; seam=the bounded read of the record, handed to loadModule, fails once for the record's own path
test(
  'Claude Code setup stops and keeps the record of the first configuration file when that record cannot be read once',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const first = await fixture(context)
    await setUp(first, SPEC)
    const second = await fixture(context)
    const entry = await loadEntryWhoseFirstRecordReadFails(
      first.receiptPath,
      'EIO',
    )
    const setUpInSecond = () =>
      entry.ensureClaudeMcpEntry(
        second.program,
        SPEC,
        first.storageRoot,
        first.homeRoot,
        first.managedFolder,
      )
    // Act
    const failedRead = await messageOf(setUpInSecond())
    const recordAfterFailedRead = JSON.parse(
      await readFile(first.receiptPath, 'utf8'),
    )
    const retry = await messageOf(setUpInSecond())
    // Assert
    assert.equal(
      failedRead,
      unreadableRecordSentence(
        first.receiptPath,
        'EIO',
        'Codebook: Set Up AI Chat',
      ),
    )
    assert.deepEqual(recordAfterFailedRead, recordOf(first, SPEC))
    assert.match(
      retry,
      /^Codebook added its Claude Code MCP server named codebook to .* and still holds its record of it/,
    )
    assert.deepEqual(await second.verbs(), [])
    assert.deepEqual(await second.servers(), {})
    assert.deepEqual(
      JSON.parse(await readFile(first.receiptPath, 'utf8')),
      recordOf(first, SPEC),
    )
  },
)

// Value: protects=a learner whose record of the entry cannot be read once when they run Remove Managed Claude Code Setup: the removal stops with the sentence that says so, keeps the entry and the record, and the retry then settles against the entry as usual; fails_when=the unreadable record reads as no record, so the removal tells the learner that Codebook did not add a server it did add, or reports nothing installed; no_claim=a real disk error (the read is handed an EIO by loadModule); seam=the bounded read of the record, handed to loadModule, fails once for the record's own path
test(
  'Claude Code removal stops and keeps the entry and its record when the record cannot be read once',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    const entry = await loadEntryWhoseFirstRecordReadFails(
      paths.receiptPath,
      'EIO',
    )
    const takeAwayWith = () =>
      entry
        .removeClaudeMcpEntry(paths.storageRoot, paths.homeRoot)
        .then((removal) => removal.entry)
    // Act
    const failedRead = await messageOf(takeAwayWith())
    const retry = await takeAwayWith()
    // Assert
    assert.equal(
      failedRead,
      unreadableRecordSentence(
        paths.receiptPath,
        'EIO',
        'Codebook: Remove Managed Claude Code Setup',
      ),
    )
    assert.equal(retry, 'manual-removal-needed')
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=a record this account may not read (its mode was changed to 000): the setup in a second configuration file stops with the sentence that names the file and the error, and leaves the first file's record where it is; fails_when=a record that exists but is unreadable counts as no record, so the setup adds the entry in the second file and replaces that record; no_claim=a disk error or a record that loses its read right while it is read; seam=chmod 000 on the record, so a test run by root, which reads anything, and Windows, which has no such mode, skip it
test(
  'Claude Code setup stops and keeps the record of the first configuration file when this account may not read it',
  {
    skip:
      process.platform === 'win32' || process.getuid?.() === 0
        ? 'Windows has no read mode, and root reads every file'
        : false,
  },
  async (context) => {
    // Arrange
    const first = await fixture(context)
    await setUp(first, SPEC)
    const second = await fixture(context)
    await chmod(first.receiptPath, 0o000)
    // Act
    const message = await messageOf(
      ensureClaudeMcpEntry(
        second.program,
        SPEC,
        first.storageRoot,
        first.homeRoot,
        first.managedFolder,
      ),
    )
    await chmod(first.receiptPath, 0o600)
    // Assert
    assert.equal(
      message,
      unreadableRecordSentence(
        first.receiptPath,
        'EACCES',
        'Codebook: Set Up AI Chat',
      ),
    )
    assert.deepEqual(
      JSON.parse(await readFile(first.receiptPath, 'utf8')),
      recordOf(first, SPEC),
    )
    assert.deepEqual(await second.verbs(), [])
    assert.deepEqual(await second.servers(), {})
  },
)

// Value: protects=a setup whose `claude mcp add` failed while another configuration file took over (a .config.json that holds an equal entry appeared after the command): the entry in the file the add aimed at was never confirmed, so the setup says that the file changed and to run it again, drops its record, and the run it asks for finds that entry current; fails_when=an equal entry in another file is reported as the result of this add, so the setup says it is done for a file whose entry was never looked at; no_claim=a real Claude Code program or the real timing (the .config.json is written by a stand-in for the other program, right after the command fails); seam=the child process that runs claude mcp, handed to loadModule
test(
  'Claude Code setup does not report a failed add as present when an equal entry stands in another configuration file',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mergeIntoFakeClaudeConfig(paths.state, { __failAdd: true })
    const entry = await loadEntryAroundCommands({
      after: async (verb) => {
        if (verb === 'add')
          await writeFakeClaudeConfig(paths.olderState, {
            mcpServers: { codebook: stdioServer(SPEC.command, SPEC.args) },
          })
      },
    })
    // Act
    const failedSetup = await messageOf(
      entry.ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    const retry = await setUp(paths, SPEC)
    // Assert
    assert.equal(
      failedSetup,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${paths.state} was replaced, or linked to another file, while Codebook worked on it. Run Codebook: Set Up AI Chat again.`,
    )
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
    assert.equal(retry, 'current')
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)
