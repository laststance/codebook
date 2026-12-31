import assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import {
  ensureClaudeMcpEntry,
  removeClaudeMcpEntry,
  type ClaudeMcpEntrySpec,
} from '../claudeMcpEntry'
import type * as ClaudeMcpEntryModule from '../claudeMcpEntry'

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

const POSIX_ONLY = { skip: process.platform === 'win32' }
const SPEC: ClaudeMcpEntrySpec = {
  command: '/usr/bin/node',
  args: ['/ext/codebook-0.2.156/dist/claudeMcpBridge.js', '/private/agent'],
}
const NEXT_SPEC: ClaudeMcpEntrySpec = {
  command: '/usr/bin/node',
  args: ['/ext/codebook-0.2.157/dist/claudeMcpBridge.js', '/private/agent'],
}
/** A `codebook` server of the learner's own, which no setup of Codebook wrote. */
const LEARNERS_SERVER = stdioServer('/opt/learner/own-codebook', ['--mine'])
/** A `.mcp.json` text that is half a JSON document, so Claude Code's file of the home folder gives no answer. */
const BROKEN_MCP_JSON = '{ "mcpServers": '

/**
 * Makes the stand-in program, a private storage, a home folder and a managed folder (not created: no organization file stands), and points `CLAUDE_CONFIG_DIR` at the folder of the stand-in's `.claude.json`; the folders are removed and the variable is restored when the test ends.
 * @param context - The test context.
 * @returns The paths, the stand-in's files and the helpers a test reads its results with.
 * @example const paths = await fixture(context)
 */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-settle-'))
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
const setUp = (paths: Paths, spec: ClaudeMcpEntrySpec = SPEC) =>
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
 * Turns the end of a step into text a test compares: what the step answered, or the sentence of its refusal.
 * @param run - The step's promise.
 * @returns The answer (`removed`, `current`, …), or the refusal's message.
 * @example await outcomeOf(takeAway(paths)) // => 'manual-removal-needed' while Codebook's entry stands
 */
const outcomeOf = (run: Promise<string>): Promise<string> =>
  run.catch((error: Error) => error.message)

/**
 * The confirmed record of an entry added to the `.claude.json` of a fixture's configuration folder.
 * @param paths - The folders of {@link fixture}.
 * @returns The record's JSON value, without the mark of a record written before the add.
 * @example recordOf(paths) // => { command: '/usr/bin/node', args: [...], configPath: '/tmp/x/.claude.json', configTarget: '/private/tmp/x/.claude.json' }
 */
const recordOf = (paths: Paths) => ({
  ...SPEC,
  configPath: join(paths.directory, '.claude.json'),
  configTarget: join(paths.realDirectory, '.claude.json'),
})

/**
 * The sentence the learner reads when the removal finds that its record names another configuration file than the one in effect and that file holds a `codebook` server which is not Codebook's, written out so a change of its wording fails the tests.
 * @param recorded - The folders of the fixture whose `.claude.json` the record names.
 * @param active - The folders of the fixture whose `.claude.json` is in effect.
 * @returns The whole sentence, which names the recorded file as the one to switch to and says that the server in the file in effect is not Codebook's.
 * @example otherFileHoldsServerSentence(first, second) // => 'Codebook added its Claude Code MCP server named codebook to /tmp/a/.claude.json, but Claude Code uses /tmp/b/.claude.json now, where a server named codebook stands that is not Codebook's, …'
 */
const otherFileHoldsServerSentence = (recorded: Paths, active: Paths): string =>
  `Codebook added its Claude Code MCP server named codebook to ${recorded.state}, but Claude Code uses ${active.state} now, where a server named codebook stands that is not Codebook's, so Codebook leaves that server alone, cannot tell whether its own still stands, and keeps its record: make ${recorded.state} the configuration file Claude Code uses (point CLAUDE_CONFIG_DIR back at its folder, or move the other file aside), then run Codebook: Remove Managed Claude Code Setup again there. Codebook shows the command that takes its server away only once that run has checked that the server standing in that file is the one Codebook added.`

/**
 * Loads a second copy of the entry module whose `claude mcp add` is followed by a change of the files, the way the learner or another program acts while the command runs.
 * @param after - What changes the files once the command ended.
 * @returns The module.
 * @example const entry = await loadEntryChangedAfterAdd(async () => writeFile(mcpFile, '{}'))
 */
async function loadEntryChangedAfterAdd(
  after: () => Promise<void>,
): Promise<typeof ClaudeMcpEntryModule> {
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
        try {
          return await runCommand(program, args, options)
        } finally {
          if (args[1] === 'add') await after()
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

// Value: protects=a learner who set up in one Claude Code configuration file and now works in another that holds a codebook server of their own: the removal refuses with the way back to the recorded file and says that the server in the file in effect is not Codebook's, and it touches neither file nor record; fails_when=the removal tells the learner to remove the server in the file in effect (a command that never settles Codebook's record and deletes the learner's own server) or drops the record; no_claim=a real Claude Code program (a second stand-in program keeps the second file)
test(
  'Claude Code removal sends the learner back to the recorded file when the file in effect holds a codebook server of their own',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const first = await fixture(context)
    await setUp(first)
    const second = await fixture(context)
    await writeFakeClaudeConfig(second.state, {
      mcpServers: { codebook: LEARNERS_SERVER },
    })
    // Act
    const message = await outcomeOf(takeAway(first))
    // Assert
    assert.equal(message, otherFileHoldsServerSentence(first, second))
    assert.deepEqual((await second.servers()).codebook, LEARNERS_SERVER)
    assert.deepEqual((await first.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(first.receiptPath, 'utf8')),
      recordOf(first),
    )
    assert.deepEqual(await second.verbs(), [])
  },
)

// Value: protects=an equal-looking codebook entry in the file in effect when the record names another file: the entry is not Codebook's there, so the removal gives the same way back to the recorded file instead of the sentence for a server that Codebook did not add; fails_when=an entry that equals the record decides the answer before the recorded file does; no_claim=a real Claude Code program (a second stand-in program keeps the second file)
test(
  'Claude Code removal sends the learner back to the recorded file when the file in effect holds an equal entry that Codebook did not add there',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const first = await fixture(context)
    await setUp(first)
    const second = await fixture(context)
    const equalEntry = stdioServer(SPEC.command, SPEC.args)
    await writeFakeClaudeConfig(second.state, {
      mcpServers: { codebook: equalEntry },
    })
    // Act
    const message = await outcomeOf(takeAway(first))
    // Assert
    assert.equal(message, otherFileHoldsServerSentence(first, second))
    assert.deepEqual((await second.servers()).codebook, equalEntry)
    assert.deepEqual(
      JSON.parse(await readFile(first.receiptPath, 'utf8')),
      recordOf(first),
    )
  },
)

// Value: protects=a learner who removed Codebook's recorded entry while the home .mcp.json is damaged: the removal reads only the user scope of the file the record names, clears the record and leaves the damaged file alone; fails_when=the removal reads the home .mcp.json first and refuses on it, so the record can never be cleared and no other configuration file can be set up while it stands; no_claim=a real Claude Code program (the stand-in keeps the entries in .claude.json); the removal without a record, which still reads every scope
test(
  'Claude Code removal clears the record once the learner removed the recorded entry although the home .mcp.json is not JSON',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths)
    const mcpFile = join(paths.homeRoot, '.mcp.json')
    await writeFile(mcpFile, BROKEN_MCP_JSON)
    // The learner took the recorded entry out of the user scope by hand.
    await writeFakeClaudeConfig(paths.state, { mcpServers: {} })
    // Act
    const removal = await outcomeOf(takeAway(paths))
    // Assert
    assert.equal(removal, 'removed')
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
    assert.equal(await readFile(mcpFile, 'utf8'), BROKEN_MCP_JSON)
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=the removal while the recorded entry still stands and the home .mcp.json is damaged: Codebook keeps entry and record and names the manual command, because the record is settled against the user scope alone; fails_when=the damaged home file makes the removal refuse before the recorded entry is looked at; no_claim=a real Claude Code program (the stand-in keeps the entries in .claude.json)
test(
  'Claude Code removal names the manual command for the recorded entry although the home .mcp.json is not JSON',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths)
    await writeFile(join(paths.homeRoot, '.mcp.json'), BROKEN_MCP_JSON)
    // Act
    const removal = await outcomeOf(takeAway(paths))
    // Assert
    assert.equal(removal, 'manual-removal-needed')
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
  },
)

// Value: protects=an add that worked while the home .mcp.json turned unreadable: the entry stands in the recorded file, so the record is confirmed before the other scopes are looked at, the setup says the file gives no answer and reports no setup done, and a later setup finds the entry current and keeps the confirmed record; fails_when=the record stays pending, so the next setup drops it as one that never showed an add and the removal then treats Codebook's own entry as the learner's; no_claim=a real Claude Code program or the real timing (the file is damaged by a stand-in for the command, right after it ends); seam=the child process that runs claude mcp
test(
  'Claude Code setup keeps its confirmed record when the home .mcp.json turns unreadable while the add runs, so a later setup does not drop it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const mcpFile = join(paths.homeRoot, '.mcp.json')
    const entry = await loadEntryChangedAfterAdd(() =>
      writeFile(mcpFile, BROKEN_MCP_JSON),
    )
    // Act
    const firstSetup = await outcomeOf(
      entry.ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    const recordAfterFirstSetup = JSON.parse(
      await readFile(paths.receiptPath, 'utf8'),
    )
    // The learner repaired the file, and no server named codebook stands in it.
    await writeFile(mcpFile, JSON.stringify({ mcpServers: {} }))
    const secondSetup = await outcomeOf(setUp(paths))
    const removal = await outcomeOf(takeAway(paths))
    // Assert
    assert.equal(
      firstSetup,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${mcpFile} is not JSON. Fix or move that file, then run Codebook: Set Up AI Chat again.`,
    )
    assert.deepEqual(recordAfterFirstSetup, recordOf(paths))
    assert.equal(secondSetup, 'current')
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
    assert.equal(removal, 'manual-removal-needed')
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=an add that worked while the local scope of the home folder in the same configuration file turned malformed (projects.<home>.mcpServers is null): the entry stands in the user scope of the recorded file, so the record is confirmed before the local scope is checked, the setup refuses with the sentence for a file that is not shaped like Claude Code's and reports no setup done, and once the learner repaired the file a later setup finds the entry current, keeps the confirmed record, and the removal still treats the entry as Codebook's; fails_when=the first read-back after the add also validates the local scope, so the record stays pending, the next setup drops it as one that never showed an add, and the removal then calls Codebook's own entry the learner's; no_claim=a real Claude Code program or the real timing (the file is changed by a stand-in for another program, right after the command ends); seam=the child process that runs claude mcp
test(
  'Claude Code setup keeps its confirmed record when the local scope of the home folder turns malformed while the add runs, so a later setup does not drop it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const entry = await loadEntryChangedAfterAdd(() =>
      mergeIntoFakeClaudeConfig(paths.state, {
        projects: { [paths.homeRoot]: { mcpServers: null } },
      }),
    )
    // Act
    const firstSetup = await outcomeOf(
      entry.ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    const recordAfterFirstSetup = JSON.parse(
      await readFile(paths.receiptPath, 'utf8'),
    )
    // The learner repaired the local scope; the user scope still holds the entry the add wrote.
    await mergeIntoFakeClaudeConfig(paths.state, { projects: {} })
    const secondSetup = await outcomeOf(setUp(paths))
    const removal = await outcomeOf(takeAway(paths))
    // Assert
    assert.equal(
      firstSetup,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${paths.state} is not shaped like Claude Code's configuration. Do not move it: Claude Code keeps your other servers, your sign-in and its per-project state in that file, and a moved file signs you out. Fix it where it stands, or restore it from a backup to the same path, then run Codebook: Set Up AI Chat again.`,
    )
    assert.deepEqual(recordAfterFirstSetup, recordOf(paths))
    assert.equal(secondSetup, 'current')
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
    assert.equal(removal, 'manual-removal-needed')
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=a learner whose CLAUDE_CONFIG_DIR names a folder with a space: the manual command that replaces Codebook's out-of-date entry starts with the variable and the quoted folder, so a terminal with another value edits the file Codebook recorded, and the sentence names that file; fails_when=the command names no folder (a terminal with another CLAUDE_CONFIG_DIR removes the entry of another file) or leaves the space unquoted (the pasted command splits the path); no_claim=a real Claude Code program or a shell (the sentence is only read)
test(
  'Claude Code setup for a new Node names the CLAUDE_CONFIG_DIR folder, quoted, in the command that takes the old entry away',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const spacedFolder = join(paths.directory, 'claude config')
    await mkdir(spacedFolder)
    const spaced = await writeFakeClaude(spacedFolder)
    pointClaudeConfigAt(context, spacedFolder)
    await ensureClaudeMcpEntry(
      spaced.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Act
    const message = await outcomeOf(
      ensureClaudeMcpEntry(
        spaced.program,
        NEXT_SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(
      message,
      `Codebook's Claude Code MCP server named codebook runs another Node or another storage than this setup wants, and Codebook never removes or replaces a server itself: run CLAUDE_CONFIG_DIR='${spacedFolder}' claude mcp remove codebook --scope user in a terminal (it edits ${spaced.state}, the file that holds the server), then run Codebook: Set Up AI Chat again.`,
    )
  },
)

// Value: protects=a learner whose Claude Code uses the file of the home folder because CLAUDE_CONFIG_DIR is not set: the manual command names that file and says to run it where the variable is not set, since a terminal that has the variable would edit another file; fails_when=the sentence names neither the file nor the unset variable; no_claim=a real Claude Code program or a terminal's environment (the sentence is only read); seam=the stand-in program lives in the home folder, so its .claude.json is the home folder's own file
test(
  'Claude Code setup for a new Node says to run the removal where CLAUDE_CONFIG_DIR is not set when the variable is not set',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const inHome = await writeFakeClaude(paths.homeRoot)
    pointClaudeConfigAt(context, undefined)
    await ensureClaudeMcpEntry(
      inHome.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Act
    const message = await outcomeOf(
      ensureClaudeMcpEntry(
        inHome.program,
        NEXT_SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(
      message,
      `Codebook's Claude Code MCP server named codebook runs another Node or another storage than this setup wants, and Codebook never removes or replaces a server itself: run claude mcp remove codebook --scope user in a terminal where CLAUDE_CONFIG_DIR is not set (it edits ${inHome.state}, the file that holds the server), then run Codebook: Set Up AI Chat again.`,
    )
  },
)

/** What the learner changed in the entry Codebook added, each a way to make the entry in the file differ from the record. */
const LEARNERS_EDITS = [
  {
    name: 'an argument of their own',
    server: stdioServer(SPEC.command, [...SPEC.args, '--mine']),
  },
  {
    name: 'an environment variable of their own',
    server: stdioServer(SPEC.command, SPEC.args, { MY_SETTING: 'mine' }),
  },
] as const

// Value: protects=a learner who edited the entry Codebook added to the first Claude Code configuration file and then switched to a second, empty one: the removal in the first file clears the record of an entry that is no longer there, leaves the learner's server as they edited it, and the setup in the second file adds its entry afterwards; fails_when=the removal keeps the record because a server named codebook stands, so the setup in the second file stays refused until the learner deletes their own server (or the record) by hand, or the removal edits that server; no_claim=a real Claude Code program (a second stand-in program keeps the second file); the sentence the learner reads after the removal (the claudeCodeSetup tests)
for (const { name, server } of LEARNERS_EDITS)
  test(
    `Claude Code removal clears the record of an entry the learner edited with ${name}, keeps their server, and a setup in another configuration file then adds its entry`,
    POSIX_ONLY,
    async (context) => {
      // Arrange
      const first = await fixture(context)
      await setUp(first)
      await writeFakeClaudeConfig(first.state, {
        mcpServers: { codebook: server },
      })
      const second = await fixture(context)
      const setUpInSecond = () =>
        ensureClaudeMcpEntry(
          second.program,
          SPEC,
          first.storageRoot,
          first.homeRoot,
          first.managedFolder,
        )
      // Act
      // The second file is in effect, and the record still names the first one.
      const refusedWhileRecordStands = await outcomeOf(setUpInSecond())
      // The learner switches back to the first file, as that refusal says, and runs the removal there.
      pointClaudeConfigAt(context, first.configDirectory)
      const removal = await outcomeOf(takeAway(first))
      pointClaudeConfigAt(context, second.configDirectory)
      const setupAfterRemoval = await outcomeOf(setUpInSecond())
      // Assert
      assert.match(
        refusedWhileRecordStands,
        /^Codebook added its Claude Code MCP server named codebook to .* and still holds its record of it/,
      )
      assert.equal(removal, 'record-cleared-entry-kept')
      assert.deepEqual((await first.servers()).codebook, server)
      assert.equal(setupAfterRemoval, 'added')
      assert.deepEqual(
        JSON.parse(await readFile(first.receiptPath, 'utf8')),
        recordOf(second),
      )
      assert.deepEqual(await first.verbs(), ['add'])
      assert.deepEqual(await second.verbs(), ['add'])
    },
  )

// Value: protects=a learner who removed Codebook's entry by hand while the local scope of the home folder in the same configuration file is malformed (projects.<home>.mcpServers is null): the removal looks only at the user scope of the file the record names, so it clears the record and reports the entry removed, while the setup keeps refusing that file because it still reads the local scope to decide whether Claude Code uses its entry; fails_when=a local scope the removal does not need makes it refuse as "not shaped like Claude Code's configuration", so the record can never be cleared and no other configuration file can be set up while it stands, or the setup stops reading the local scope; no_claim=a real Claude Code program (the stand-in keeps the entries in .claude.json); a malformed top-level mcpServers, which still refuses
test(
  'Claude Code removal clears the record once the learner removed the entry although the local scope of the home folder is malformed, and the setup still refuses that file',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths)
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: {},
      projects: { [paths.homeRoot]: { mcpServers: null } },
    })
    // Act
    const removal = await outcomeOf(takeAway(paths))
    const setupAfterRemoval = await outcomeOf(setUp(paths))
    // Assert
    assert.equal(removal, 'removed')
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
    assert.equal(
      setupAfterRemoval,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${paths.state} is not shaped like Claude Code's configuration. Do not move it: Claude Code keeps your other servers, your sign-in and its per-project state in that file, and a moved file signs you out. Fix it where it stands, or restore it from a backup to the same path, then run Codebook: Set Up AI Chat again.`,
    )
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)
