import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { constants as openFlags } from 'node:fs'
import {
  chmod,
  mkdtemp,
  mkdir,
  open,
  readFile,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import {
  CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE,
  CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE,
  claudeProgramMissingSentence,
  ensureClaudeMcpEntry,
  locateClaudeProgram,
  manualAddCommand,
  readReceipt,
  removeClaudeMcpEntry,
  type ClaudeMcpEntrySpec,
} from '../claudeMcpEntry'
import { CLAUDE_MCP_RECORD_LIMIT_BYTES } from '../constants'

import { answeredAtOnce } from './utils/answeredAtOnce'
import {
  mergeIntoFakeClaudeConfig,
  pointClaudeConfigAt,
  readFakeClaudeConfig,
  readFakeClaudeServers,
  stdioServer,
  writeFakeClaude,
  writeFakeClaudeConfig,
} from './utils/fakeClaudeProgram'
import { removeTestFolder } from './utils/removeTestFolder'

const executeFile = promisify(execFile)
const POSIX_ONLY = { skip: process.platform === 'win32' }
const SPEC: ClaudeMcpEntrySpec = {
  command: '/usr/bin/node',
  args: ['/ext/codebook-0.2.156/dist/claudeMcpBridge.js', '/private/agent'],
}
const NEXT_SPEC: ClaudeMcpEntrySpec = {
  command: '/usr/bin/node',
  args: ['/ext/codebook-0.2.157/dist/claudeMcpBridge.js', '/private/agent'],
}

/** Makes the fake program, a private storage folder and a home folder, and points `CLAUDE_CONFIG_DIR` at the folder of the fake's `.claude.json`; the folders are removed and the variable is restored when the test ends. */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-entry-'))
  context.after(() => removeTestFolder(directory))
  const storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home'),
    // A folder that does not exist: no managed file of the machine the test runs on decides what the calls find.
    managedFolder = join(directory, 'managed')
  await mkdir(storageRoot)
  await mkdir(homeRoot)
  const fake = await writeFakeClaude(directory)
  // Codebook reads the file the stand-in writes, never the learner's own.
  pointClaudeConfigAt(context, fake.configDirectory)
  const servers = () => readFakeClaudeServers(fake.state)
  const calls = async (): Promise<
    Array<{ verb: string; cwd: string; isSetupCheck: boolean }>
  > =>
    (await readFile(fake.log, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  const receiptPath = join(storageRoot, 'claude-mcp', 'entry.json')
  return {
    ...fake,
    directory,
    // The folder with its links resolved: a temporary folder is reached through `/var` and `/private/var` on macOS.
    realDirectory: await realpathOf(directory),
    storageRoot,
    homeRoot,
    managedFolder,
    servers,
    calls,
    receiptPath,
  }
}

/**
 * The record Codebook writes for an entry it added to the `.claude.json` of the fixture's configuration folder: the entry, the path of that file as Codebook spells it and the path with its links resolved.
 * @param paths - The folders of {@link fixture}.
 * @param spec - The entry that was added.
 * @returns The record's JSON value.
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

// Value: protects=the Claude Code setup adding Codebook's MCP server to the user scope through the program's own command, run from the home folder so no project file is touched, and recording what it added; fails_when=no entry stands afterwards, the command runs in another folder, or the record is missing; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup adds the Codebook MCP entry to the user scope from the home folder and records it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Assert
    assert.equal(change, 'added')
    assert.deepEqual((await paths.servers()).codebook, {
      type: 'stdio',
      command: '/usr/bin/node',
      args: ['/ext/codebook-0.2.156/dist/claudeMcpBridge.js', '/private/agent'],
      env: {},
    })
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
    for (const call of await paths.calls())
      assert.equal(await realpathOf(call.cwd), await realpathOf(paths.homeRoot))
  },
)

// Value: protects=opening a window again changing nothing: an entry that already equals this installation's one is reported current and no add or remove runs; fails_when=setup re-adds or removes the entry at every window start; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup reports an entry that already matches as current and runs no change',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const callsBefore = (await paths.calls()).length
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Assert
    const newVerbs = (await paths.calls())
      .slice(callsBefore)
      .map((call) => call.verb)
    assert.equal(change, 'current')
    assert.deepEqual(newVerbs, [])
  },
)

// Value: protects=a Codebook update reaching Claude Code: the entry Codebook added earlier for an older extension folder is replaced by the new one; fails_when=the old path stays (the session then runs a deleted bridge), or the record keeps the old entry; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup replaces the entry it added earlier when the extension moved to a new folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      NEXT_SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Assert
    assert.equal(change, 'replaced')
    assert.deepEqual((await paths.servers()).codebook?.args, NEXT_SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, NEXT_SPEC),
    )
  },
)

// Value: protects=a server the learner already named codebook: setup keeps it, says so, and writes no record; fails_when=the server changes, setup succeeds, or a record claims it; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup keeps a codebook server it did not add and refuses with the removal command',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const own = stdioServer('/bin/own-server', ['--mine'])
    await writeFakeClaudeConfig(paths.state, { mcpServers: { codebook: own } })
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, own)
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=a later manual edit of Codebook's own entry: when the entry no longer equals the record, setup keeps it and refuses; fails_when=setup overwrites an entry the learner changed; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup keeps an entry the learner edited after Codebook added it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const edited = stdioServer('/usr/bin/node', ['/my/own/bridge.js'])
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: edited },
    })
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      NEXT_SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, edited)
  },
)

// Value: protects=a codebook server of another scope (a project or local one) never being taken for Codebook's; fails_when=setup adds beside it or removes it; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup refuses a codebook server that lives outside the user scope',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Command and arguments equal the wanted entry: only the scope differs, so only the scope check can refuse it. The local scope of the home folder is `projects.<home>.mcpServers` of Claude Code's file.
    const local = stdioServer(SPEC.command, [...SPEC.args])
    await writeFakeClaudeConfig(paths.state, {
      projects: { [paths.homeRoot]: { mcpServers: { codebook: local } } },
    })
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.deepEqual(await paths.servers(), {})
    assert.deepEqual(await readFakeClaudeConfig(paths.state), {
      projects: { [paths.homeRoot]: { mcpServers: { codebook: local } } },
    })
  },
)

// Value: protects=a failed claude mcp add: the learner reads one fixed sentence with no output of the program, and no record claims an entry that does not exist; fails_when=the program's own text reaches the sentence, or a record stays; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'a failed claude mcp add gives a fixed sentence without the program output and leaves no record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFakeClaudeConfig(paths.state, { __failAdd: true })
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      message,
      'Codebook could not run claude mcp add for Claude Code. Run that command yourself to see why, then run Codebook: Set Up AI Chat again.',
    )
    assert.ok(!message.includes('secret detail'))
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=Remove Managed Claude Code Setup deleting only the entry Codebook added and keeping the learner's other servers; fails_when=another server is removed, the codebook entry or its record stays; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code removal deletes only the recorded Codebook entry and keeps another server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const other = stdioServer('/bin/other', ['--x'])
    await mergeIntoFakeClaudeConfig(paths.state, {
      mcpServers: { ...(await paths.servers()), other },
    })
    // Act
    const removed = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Assert
    assert.equal(removed, 'removed')
    assert.deepEqual(Object.keys(await paths.servers()), ['other'])
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=removal never deleting a codebook server the learner made: without a matching record the entry stays and the refusal names the manual command; fails_when=the entry is removed; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code removal keeps a codebook server that no record names',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const own = stdioServer('/bin/own-server', [])
    await writeFakeClaudeConfig(paths.state, { mcpServers: { codebook: own } })
    // Act
    const message = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, own)
  },
)

// Value: protects=removal on a window that never set Claude Code up, and after the learner already removed the entry by hand: nothing to remove reads as not installed, and a record whose entry is gone is cleared; fails_when=either case throws, or a stale record stays; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code removal reports not installed with nothing set up and clears a record whose entry is gone',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    const untouched = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    await writeFakeClaudeConfig(paths.state, {})
    const staleRecord = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Assert
    assert.equal(untouched, 'not-installed')
    assert.equal(staleRecord, 'removed')
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=an entry the learner added by hand (the manual command of a setup that found no program, for one): it equals Codebook's entry, so setup reports it current but writes no record, and the removal later refuses it as the learner's; fails_when=setup claims the entry with a record (the removal would then delete a server the learner added), or refuses its own equal entry; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup reports an unrecorded entry that equals its own as current and writes no record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: stdioServer(SPEC.command, SPEC.args) },
    })
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(change, 'current')
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
    assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
  },
)

// Value: protects=an entry the learner changed by hand to the very one Codebook now wants (the record still names the old Node): setup reports it current and deletes the record, which names an entry that is gone (the window-load check of the recorded Node would warn at every load, and running the setup again could not clear it), writes no other record, so the removal refuses the entry as the learner's and keeps it; fails_when=the record of another entry stays, or setup rewrites it to name the changed entry (the removal then deletes a server the learner changed); no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup clears a record of another entry next to an entry that equals its own, and the removal keeps that entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    await writeFile(paths.receiptPath, JSON.stringify(NEXT_SPEC))
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const recordAfterSetup = await readFile(paths.receiptPath, 'utf8').catch(
      (error: NodeJS.ErrnoException) => error.code,
    )
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(change, 'current')
    assert.equal(recordAfterSetup, 'ENOENT')
    assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
  },
)

// Value: protects=a record that equals the entry setup wants staying where it is when the entry is current, so the removal still finds the entry Codebook added; fails_when=the clearing of a record of another entry also clears the record that names the live entry; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup keeps the record of an entry that is current',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Assert
    assert.equal(change, 'current')
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=a learner whose own codebook entry equals the one Codebook describes from a link planted at the record: the removal reads no record through a link, so it refuses the entry as the learner's and keeps it; fails_when=the record is read through a link, so the removal takes the learner's entry for Codebook's and deletes it; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code removal keeps an entry when the record is a link to a file that describes it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const own = stdioServer(SPEC.command, SPEC.args)
    await writeFakeClaudeConfig(paths.state, { mcpServers: { codebook: own } })
    const describing = join(paths.directory, 'describes-the-entry.json')
    await writeFile(describing, JSON.stringify(SPEC))
    await mkdir(dirname(paths.receiptPath))
    await symlink(describing, paths.receiptPath)
    // Act
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, own)
  },
)

// Value: protects=the window-load refresh of a window, and every setup and removal queued behind it, from a record that is a named pipe; fails_when=the read opens the pipe and waits for a writer that never comes; no_claim=a pipe that took the path after the open (the handle that was opened is the one that is checked and read)
test(
  'the record reads as none when entry.json is a named pipe, and answers at once',
  {
    timeout: 30_000,
    skip:
      process.platform === 'win32'
        ? 'Windows has no named pipe in a folder, and no mkfifo to create one'
        : false,
  },
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mkdir(dirname(paths.receiptPath))
    await executeFile('mkfifo', [paths.receiptPath])
    try {
      // Act
      const record = await answeredAtOnce(
        readReceipt(paths.storageRoot),
        'the read of the record',
      )
      // Assert
      assert.equal(record, undefined)
    } finally {
      // A read that waits on the pipe would keep this process alive: a writer that opens and closes ends that wait, also when the act was stopped at its time bound.
      await open(
        paths.receiptPath,
        openFlags.O_WRONLY | openFlags.O_NONBLOCK,
      ).then(
        (writer) => writer.close(),
        () => undefined,
      )
    }
  },
)

// Value: protects=the size bound of the record: a record of exactly CLAUDE_MCP_RECORD_LIMIT_BYTES is read, one byte more owns nothing; fails_when=the bound is off by one, or an oversized record is read and its entry taken for Codebook's; why_new=no test gave the record a size; seam=none (a valid record padded with trailing spaces); no_claim=a record that grows while it is read (the read stops at the limit)
for (const { size, expected } of [
  { size: CLAUDE_MCP_RECORD_LIMIT_BYTES, expected: SPEC },
  { size: CLAUDE_MCP_RECORD_LIMIT_BYTES + 1, expected: undefined },
])
  test(`the record of ${size} bytes reads as ${expected === undefined ? 'none' : 'the entry it names'}`, async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mkdir(dirname(paths.receiptPath))
    const record = JSON.stringify(SPEC)
    await writeFile(paths.receiptPath, record.padEnd(size, ' '))

    // Act
    const read = await readReceipt(paths.storageRoot)

    // Assert
    assert.deepEqual(read, expected)
  })

// Value: protects=a record that names only one of the two fields of its configuration file (configPath without configTarget, or the other way round): it is no record, so it owns nothing and the removal keeps an entry that equals it; fails_when=a half record is read as a record of an earlier Codebook (it names no file and would speak for .claude.json) or as a complete one, so the removal deletes an entry the learner may have added; why_new=the schema's both-or-neither rule had no test; no_claim=a record of both fields that names another file (the ownership tests cover it); seam=the record is written by hand next to an entry that equals it
for (const [fieldName, fields] of [
  [
    'configPath',
    { configPath: '/home/me/.claude.json' } as Record<string, string>,
  ],
  [
    'configTarget',
    { configTarget: '/home/me/.claude.json' } as Record<string, string>,
  ],
] as const)
  test(
    `a record with only ${fieldName} owns nothing and the removal keeps the entry that equals it`,
    {
      skip: process.platform === 'win32',
    },
    async (context) => {
      // Arrange
      const paths = await fixture(context)
      const learners = stdioServer(SPEC.command, SPEC.args)
      await writeFakeClaudeConfig(paths.state, {
        mcpServers: { codebook: learners },
      })
      await mkdir(dirname(paths.receiptPath))
      await writeFile(paths.receiptPath, JSON.stringify({ ...SPEC, ...fields }))
      // Act
      const record = await readReceipt(paths.storageRoot)
      const removal = await removeClaudeMcpEntry(
        paths.program,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ).then(
        () => 'removed',
        (error: Error) => error.message,
      )
      // Assert
      assert.equal(record, undefined)
      assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
      assert.deepEqual((await paths.servers()).codebook, learners)
      assert.deepEqual(
        (await paths.calls()).map((call) => call.verb),
        [],
      )
    },
  )

// Value: protects=the removal from a Claude Code configuration file that cannot be read: it is no answer, so the learner's entry is not taken for the recorded one and deleted, and the learner reads that Codebook could not tell; fails_when=a file that is no JSON reads as no entry (the removal then clears the record of a live entry and reports it removed) or as the recorded entry (the removal deletes it); no_claim=a file that is unreadable for another reason (the unit cases of the read name them); seam=the .claude.json the stand-in wrote, replaced by text that is no JSON after the setup
test(
  'Claude Code removal says it could not tell and keeps the entry and its record when the configuration file is no JSON',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const callsBefore = (await paths.calls()).length
    await writeFile(paths.state, '{ "mcpServers": ')
    // Act
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      removal,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${paths.state} is not JSON. Fix or move that file, then run Codebook: Remove Managed Claude Code Setup again.`,
    )
    assert.equal(await readFile(paths.state, 'utf8'), '{ "mcpServers": ')
    assert.equal((await paths.calls()).length, callsBefore)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=an entry that carries an environment variable of the learner's: it is never Codebook's, although its command and arguments equal Codebook's, so setup and removal both keep it and the variable stays; fails_when=setup reports the entry current, replaces it, or removal deletes it (the variable is lost); no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup and removal keep an entry with Codebook command and arguments that carries an environment variable',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const withVariable = stdioServer(SPEC.command, SPEC.args, {
      MY_SETTING: 'mine',
    })
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: withVariable },
    })
    // Even a record that names exactly this command and these arguments does not make the entry with a variable Codebook's.
    await mkdir(join(paths.storageRoot, 'claude-mcp'))
    await writeFile(paths.receiptPath, JSON.stringify(SPEC))
    // Act
    const setup = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(setup, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, withVariable)
    assert.deepEqual(await paths.calls(), [])
  },
)

// Value: protects=a path with a space (macOS keeps private storage in "Application Support"): the entry still reads back as the same entry, so the second setup is current and no remove or add runs; fails_when=a space in an argument makes the entry look foreign or changed; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'Claude Code setup recognizes its own entry when an argument holds a space',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const spaced: ClaudeMcpEntrySpec = {
      command: '/usr/bin/node',
      args: [
        '/Users/me/Library/Application Support/Code/ext/dist/claudeMcpBridge.js',
        '/Users/me/Library/Application Support/Code/storage/agent',
      ],
    }
    await ensureClaudeMcpEntry(
      paths.program,
      spaced,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const callsBefore = (await paths.calls()).length
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      spaced,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Assert
    assert.equal(change, 'current')
    assert.deepEqual(
      (await paths.calls()).slice(callsBefore).map((call) => call.verb),
      [],
    )
  },
)

// Value: protects=Claude Code's own health check: every claude command of the setup carries the check variable, so the bridge the command starts ends at once instead of waiting 15 seconds for a window; fails_when=a command runs without the variable; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'every claude command of the setup carries the setup-check variable',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    await ensureClaudeMcpEntry(
      paths.program,
      NEXT_SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Assert
    const verbs = (await paths.calls()).map((call) => call.verb)
    assert.deepEqual(verbs, ['add', 'remove', 'add', 'remove'])
    assert.ok((await paths.calls()).every((call) => call.isSetupCheck))
  },
)

// Value: protects=a failed claude mcp remove while replacing the entry: the old entry and its record stay together, and the learner reads one fixed sentence; fails_when=the record changes or goes while the old entry stands; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'a failed claude mcp remove keeps the old entry and its record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    await mergeIntoFakeClaudeConfig(paths.state, { __failRemove: true })
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      NEXT_SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'replaced',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      message,
      'Codebook could not run claude mcp remove for Claude Code. Run that command yourself to see why, then run Codebook: Set Up AI Chat again.',
    )
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=removal that fails in the program: the entry and its record stay together so a second removal can still find them; fails_when=the record is deleted while the entry stands; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'a failed claude mcp remove during removal keeps the entry and its record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    await mergeIntoFakeClaudeConfig(paths.state, { __failRemove: true })
    // Act
    const message = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.match(message, /^Codebook could not run claude mcp remove/)
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=an add that wrote the entry and then exited non-zero (a killed process), which looks the same from outside as the learner's own add by hand next to Codebook's: the entry that stands is reported present, no record claims it, and the removal later refuses it as one Codebook cannot prove it added; fails_when=a failed add keeps its record because an equal entry stands (the removal then deletes a server the learner may have added), or the setup reports a failure for an entry that stands; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the entry and then exits 2, the way a killed process can)
test(
  'a claude mcp add that exits non-zero never claims the entry that stands afterwards',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFakeClaudeConfig(paths.state, { __addThenFail: true })
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(change, 'current')
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
    assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual(
      (await paths.calls()).map((call) => call.verb),
      ['add'],
    )
  },
)

// Value: protects=a replacement whose add fails after the old entry went: no entry stands, so no record stays either (a record of the removed entry would name a server that is gone); fails_when=the old record is written back or the new one stays while the live state holds no entry; no_claim=a real Claude Code program or its real .claude.json (the stand-in program writes the file in Claude Code's shape and Codebook reads that same file)
test(
  'a failed add after a replacement leaves no entry and no record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    await mergeIntoFakeClaudeConfig(paths.state, { __failAdd: true })
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      NEXT_SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'replaced',
      (error: Error) => error.message,
    )
    // Assert
    assert.match(message, /^Codebook could not run claude mcp add/)
    assert.equal((await paths.servers()).codebook, undefined)
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=a failed claude mcp add whose result cannot be read either (the look at the entry afterwards fails: Claude Code's configuration file holds no JSON, as a killed process can leave it): the learner reads that Codebook could not tell and that a second setup settles it, and no record claims an entry that a non-zero exit never proved Codebook added; fails_when=the record stays after the non-zero exit (the removal could then delete a server the learner added), or the learner reads the plain failure sentence; why_new=the test of a failed add keeps its look working; seam=__garbleConfigAfterAdd makes the stand-in leave half a file after the add; no_claim=a file that is unreadable for another reason (the unit cases of the read name them)
test(
  'a failed claude mcp add whose look afterwards fails too drops the record and says the result is unknown',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFakeClaudeConfig(paths.state, {
      __addThenFail: true,
      __garbleConfigAfterAdd: true,
    })
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'added',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      message,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${paths.state} is not JSON. Fix or move that file, then run Codebook: Set Up AI Chat again.`,
    )
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=a codebook server that is no stdio server (it has no command, e.g. an HTTP one): it is the learner's, so setup keeps it and refuses; fails_when=the setup overwrites it or fails on the missing command; no_claim=a server of another transport than http (the unit cases of the read name the type check)
test(
  'Claude Code setup keeps a codebook server that has no command',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const remote = { type: 'http', url: 'https://example.com/mcp' }
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: remote },
    })
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, remote)
  },
)

// Value: protects=the program the setup runs: the one the Claude Code extension ships is found first, and with none shipped and no claude on PATH the learner reads the exact command to run by hand; fails_when=a missing program passes as found, or the hand command lacks the bridge path or its quoting
test(
  'the Claude program is the extension copy, and a missing program names the command to run by hand',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-locate-'))
    context.after(() => removeTestFolder(directory))
    const extensionPath = join(
      directory,
      'anthropic.claude-code-2.1.335-darwin-arm64',
    )
    await mkdir(join(extensionPath, 'resources', 'native-binary'), {
      recursive: true,
    })
    const shipped = join(extensionPath, 'resources', 'native-binary', 'claude')
    await writeFile(shipped, '#!/bin/sh\n')
    await chmod(shipped, 0o755)
    const emptyPathFolder = join(directory, 'empty-path')
    await mkdir(emptyPathFolder)
    const originalPath = process.env.PATH
    context.after(async () => {
      process.env.PATH = originalPath
    })
    // Act
    const found = await locateClaudeProgram(extensionPath)
    // The learner's own PATH must not decide the missing case.
    process.env.PATH = emptyPathFolder
    const missing = await locateClaudeProgram(
      join(directory, 'no-such-extension'),
    )
    // Assert
    assert.equal(found, shipped)
    assert.equal(missing, undefined)
    assert.equal(
      claudeProgramMissingSentence({
        command: '/usr/bin/node',
        args: ["/ext dir/it's/claudeMcpBridge.js", '/private/agent'],
      }),
      "Codebook placed its skill but could not find the Claude Code program: it is not inside the Claude Code extension and no claude command is on PATH. Update the Claude Code extension, or add Codebook's MCP server yourself with `claude mcp add --scope user codebook -- /usr/bin/node '/ext dir/it'\\''s/claudeMcpBridge.js' /private/agent` in a terminal.",
    )
    assert.equal(
      manualAddCommand(SPEC),
      'claude mcp add --scope user codebook -- /usr/bin/node /ext/codebook-0.2.156/dist/claudeMcpBridge.js /private/agent',
    )
  },
)

// Value: protects=finding the Claude program when the extension ships none: a PATH command counts only if it answers --version; a Windows extension ships claude.exe; fails_when=the PATH answer is dropped or accepts a failing command, or the win32 file name changes; why_new=the test above covers the shipped file and the missing case only; seam=none; no_claim=a real Windows host (the platform argument stands in)
test(
  'the Claude program is a claude command on PATH that answers --version, and a Windows extension ships claude.exe',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const directory = await mkdtemp(
      join(tmpdir(), 'codebook-claude-locate-path-'),
    )
    context.after(() => removeTestFolder(directory))
    const workingPathFolder = join(directory, 'working-path'),
      failingPathFolder = join(directory, 'failing-path'),
      emptyPathFolder = join(directory, 'empty-path'),
      windowsExtension = join(directory, 'windows-extension'),
      posixOnlyExtension = join(directory, 'posix-only-extension')
    for (const folder of [
      workingPathFolder,
      failingPathFolder,
      emptyPathFolder,
      join(windowsExtension, 'resources', 'native-binary'),
      join(posixOnlyExtension, 'resources', 'native-binary'),
    ])
      await mkdir(folder, { recursive: true })
    const programs: Array<[string, string]> = [
      [join(workingPathFolder, 'claude'), '#!/bin/sh\nexit 0\n'],
      [join(failingPathFolder, 'claude'), '#!/bin/sh\nexit 1\n'],
      [
        join(windowsExtension, 'resources', 'native-binary', 'claude.exe'),
        '#!/bin/sh\n',
      ],
      [
        join(posixOnlyExtension, 'resources', 'native-binary', 'claude'),
        '#!/bin/sh\n',
      ],
    ]
    for (const [path, text] of programs) {
      await writeFile(path, text)
      await chmod(path, 0o755)
    }
    const originalPath = process.env.PATH
    context.after(async () => {
      process.env.PATH = originalPath
    })
    // Act
    process.env.PATH = workingPathFolder
    const onPath = await locateClaudeProgram(undefined)
    process.env.PATH = failingPathFolder
    const failingOnPath = await locateClaudeProgram(undefined)
    // The learner's own PATH must not decide the Windows cases.
    process.env.PATH = emptyPathFolder
    const windowsShipped = await locateClaudeProgram(windowsExtension, 'win32')
    const windowsWithPosixName = await locateClaudeProgram(
      posixOnlyExtension,
      'win32',
    )
    // Assert
    assert.equal(onPath, 'claude')
    assert.equal(failingOnPath, undefined)
    assert.equal(
      windowsShipped,
      join(windowsExtension, 'resources', 'native-binary', 'claude.exe'),
    )
    assert.equal(windowsWithPosixName, undefined)
  },
)

// Value: protects=a learner's own codebook server never being started by Codebook (O13-1): the setup and the removal that refuse it run no claude command at all, because claude mcp get and claude mcp list health-check, that is start, every server they show; fails_when=any claude program call is made to read the entry, so the call log holds a get or a list; no_claim=a real Claude Code program (the stand-in starts nothing, so only its call log can show that a command ran); seam=the stand-in's call log, which every call of the program appends to
test(
  'Claude Code setup and removal run no claude command to read a codebook server the learner owns',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: stdioServer('/bin/own-server', ['--mine']) },
    })
    // Act
    const setup = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(setup, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual(await paths.calls(), [])
  },
)

// Value: protects=a learner's server named codebook whose one argument is the launcher and the agent folder joined by a space (O13-2): it is not Codebook's two-argument entry, so setup refuses it as the learner's, keeps it and writes no record; fails_when=the arguments are compared joined by a space (the line claude mcp get prints), so the learner's server equals Codebook's entry and setup reports it current; no_claim=a server the learner wrote with other arguments (the edited-entry test above covers one); seam=a .claude.json entry with args ["/ext/codebook-0.2.156/dist/claudeMcpBridge.js /private/agent"]
test(
  'Claude Code setup refuses a codebook server whose one argument holds the launcher and the agent folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const joined = stdioServer('/usr/bin/node', [
      '/ext/codebook-0.2.156/dist/claudeMcpBridge.js /private/agent',
    ])
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: joined },
    })
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, joined)
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=a learner who edited Codebook's own entry into one argument that holds the launcher and the agent folder joined by a space (O13-2): the record still names the two-argument entry, but the entry is no longer it, so the removal keeps the server and the record; fails_when=the arguments are compared joined by a space, so the removal deletes the server the learner edited; no_claim=a server the learner wrote with other arguments (the edited-entry test above covers one); seam=a record of SPEC beside a .claude.json entry with args ["/ext/codebook-0.2.156/dist/claudeMcpBridge.js /private/agent"]
test(
  'Claude Code removal keeps a codebook server the learner edited into one argument that holds the launcher and the agent folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const joined = stdioServer('/usr/bin/node', [
      '/ext/codebook-0.2.156/dist/claudeMcpBridge.js /private/agent',
    ])
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: joined },
    })
    await mkdir(join(paths.storageRoot, 'claude-mcp'))
    await writeFile(paths.receiptPath, JSON.stringify(SPEC))
    // Act
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, joined)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      SPEC,
    )
    assert.deepEqual(await paths.calls(), [])
  },
)

// Value: protects=a learner whose active Claude Code file is the older .config.json (O13-R1): Claude Code uses it in place of .claude.json, so the codebook server in it is the learner's and setup keeps it and refuses, although the .claude.json beside it still holds the entry Codebook once recorded; fails_when=setup judges the .claude.json (it reports the old entry current) and the learner's server goes unseen; no_claim=a real Claude Code program (the stand-in keeps its entries in the active file the way Claude Code does, and the next test shows both agree)
test(
  'Claude Code setup refuses a codebook server of the active .config.json although the .claude.json holds the recorded entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const own = stdioServer('/bin/own-server', ['--mine'])
    await writeFakeClaudeConfig(paths.olderState, {
      mcpServers: { codebook: own },
    })
    const callsBefore = (await paths.calls()).length
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.deepEqual(
      (await readFakeClaudeServers(paths.olderState)).codebook,
      own,
    )
    assert.deepEqual(
      (await paths.servers()).codebook,
      stdioServer(SPEC.command, SPEC.args),
    )
    assert.equal((await paths.calls()).length, callsBefore)
  },
)

// Value: protects=the removal never deleting the learner's server (O13-R1): with an active .config.json that holds a codebook server of the learner's, the entry Codebook recorded in the .claude.json is not the one Claude Code uses, so the removal keeps the learner's server and runs no remove; fails_when=the removal judges the .claude.json, finds the recorded entry and runs claude mcp remove, which deletes the learner's server from the file Claude Code uses; no_claim=a real Claude Code program (the stand-in removes from the active file the way claude mcp remove does)
test(
  'Claude Code removal keeps a codebook server of the active .config.json although the .claude.json holds the recorded entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const own = stdioServer('/bin/own-server', ['--mine'])
    await writeFakeClaudeConfig(paths.olderState, {
      mcpServers: { codebook: own },
    })
    const callsBefore = (await paths.calls()).length
    // Act
    const message = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual(
      (await readFakeClaudeServers(paths.olderState)).codebook,
      own,
    )
    assert.equal((await paths.calls()).length, callsBefore)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=a whole setup and removal on a home whose Claude Code file is the older .config.json (O13-R1): the entry is added to it, a second setup finds it current, and the removal takes it out of that file and keeps the learner's other server; fails_when=Codebook reads the .claude.json after the program wrote the .config.json (the second setup adds again and fails, or the removal never finds the entry); no_claim=a real Claude Code program (the stand-in picks the active file by the same rule, so this test shows Codebook and the stand-in agree, not that Claude Code does)
test(
  'Claude Code setup and removal work on the active .config.json, where the program keeps its entries',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const other = stdioServer('/bin/other-server', [])
    await writeFakeClaudeConfig(paths.olderState, {
      mcpServers: { other },
    })
    // Act
    const first = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const second = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    const entryInOlderFile = (await readFakeClaudeServers(paths.olderState))
      .codebook
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
      paths.managedFolder,
    )
    // Assert
    assert.equal(first, 'added')
    assert.equal(second, 'current')
    assert.deepEqual(entryInOlderFile, stdioServer(SPEC.command, SPEC.args))
    assert.equal(removal, 'removed')
    assert.deepEqual(await readFakeClaudeServers(paths.olderState), { other })
    await assert.rejects(readFile(paths.state), { code: 'ENOENT' })
  },
)

/**
 * Resolves symbolic links of a folder, so a temporary folder reached through `/var` and `/private/var` compares equal.
 * @param path - A folder that exists.
 * @returns Its real path.
 * @example await realpathOf('/var/folders/x') // => '/private/var/folders/x'
 */
async function realpathOf(path: string): Promise<string> {
  const { realpath } = await import('node:fs/promises')
  return realpath(path)
}
