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

import { answeredAtOnce } from './utils/answeredAtOnce'
import { USER_SCOPE, writeFakeClaude } from './utils/fakeClaudeProgram'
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

/** Makes the fake program, a private storage folder and a home folder; all are removed when the test ends. */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-entry-'))
  context.after(() => removeTestFolder(directory))
  const storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home')
  await mkdir(storageRoot)
  await mkdir(homeRoot)
  const fake = await writeFakeClaude(directory)
  const servers = async (): Promise<
    Record<string, { scope: string; command: string; args: string[] }>
  > => JSON.parse(await readFile(fake.state, 'utf8').catch(() => '{}'))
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
    storageRoot,
    homeRoot,
    servers,
    calls,
    receiptPath,
  }
}

// Value: protects=the Claude Code setup adding Codebook's MCP server to the user scope through the program's own command, run from the home folder so no project file is touched, and recording what it added; fails_when=no entry stands afterwards, the command runs in another folder, or the record is missing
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
    )
    // Assert
    assert.equal(change, 'added')
    assert.deepEqual((await paths.servers()).codebook, {
      scope: USER_SCOPE,
      command: SPEC.command,
      args: SPEC.args,
    })
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      SPEC,
    )
    for (const call of await paths.calls())
      assert.equal(await realpathOf(call.cwd), await realpathOf(paths.homeRoot))
  },
)

// Value: protects=opening a window again changing nothing: an entry that already equals this installation's one is reported current and no add or remove runs; fails_when=setup re-adds or removes the entry at every window start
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
    )
    const callsBefore = (await paths.calls()).length
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
    )
    // Assert
    const newVerbs = (await paths.calls())
      .slice(callsBefore)
      .map((call) => call.verb)
    assert.equal(change, 'current')
    assert.deepEqual(newVerbs, ['get'])
  },
)

// Value: protects=a Codebook update reaching Claude Code: the entry Codebook added earlier for an older extension folder is replaced by the new one; fails_when=the old path stays (the session then runs a deleted bridge), or the record keeps the old entry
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
    )
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      NEXT_SPEC,
      paths.storageRoot,
      paths.homeRoot,
    )
    // Assert
    assert.equal(change, 'replaced')
    assert.deepEqual((await paths.servers()).codebook?.args, NEXT_SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      NEXT_SPEC,
    )
  },
)

// Value: protects=a server the learner already named codebook: setup keeps it, says so, and writes no record; fails_when=the server changes, setup succeeds, or a record claims it
test(
  'Claude Code setup keeps a codebook server it did not add and refuses with the removal command',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const own = {
      scope: USER_SCOPE,
      command: '/bin/own-server',
      args: ['--mine'],
    }
    await writeFile(paths.state, JSON.stringify({ codebook: own }))
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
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

// Value: protects=a later manual edit of Codebook's own entry: when the entry no longer equals the record, setup keeps it and refuses; fails_when=setup overwrites an entry the learner changed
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
    )
    const edited = {
      scope: USER_SCOPE,
      command: '/usr/bin/node',
      args: ['/my/own/bridge.js'],
    }
    await writeFile(paths.state, JSON.stringify({ codebook: edited }))
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      NEXT_SPEC,
      paths.storageRoot,
      paths.homeRoot,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, edited)
  },
)

// Value: protects=a codebook server of another scope (a project or local one) never being taken for Codebook's; fails_when=setup adds beside it or removes it
test(
  'Claude Code setup refuses a codebook server that lives outside the user scope',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Command and arguments equal the wanted entry: only the scope differs, so only the scope check can refuse it.
    const local = {
      scope: 'Local config (private to you in this project)',
      command: SPEC.command,
      args: [...SPEC.args],
    }
    await writeFile(paths.state, JSON.stringify({ codebook: local }))
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, local)
  },
)

// Value: protects=a failed claude mcp add: the learner reads one fixed sentence with no output of the program, and no record claims an entry that does not exist; fails_when=the program's own text reaches the sentence, or a record stays
test(
  'a failed claude mcp add gives a fixed sentence without the program output and leaves no record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFile(paths.state, JSON.stringify({ __failAdd: true }))
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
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

// Value: protects=Remove Managed Claude Code Setup deleting only the entry Codebook added and keeping the learner's other servers; fails_when=another server is removed, the codebook entry or its record stays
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
    )
    const other = { scope: USER_SCOPE, command: '/bin/other', args: ['--x'] }
    await writeFile(
      paths.state,
      JSON.stringify({ ...(await paths.servers()), other }),
    )
    // Act
    const removed = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
    )
    // Assert
    assert.equal(removed, 'removed')
    assert.deepEqual(Object.keys(await paths.servers()), ['other'])
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=removal never deleting a codebook server the learner made: without a matching record the entry stays and the refusal names the manual command; fails_when=the entry is removed
test(
  'Claude Code removal keeps a codebook server that no record names',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const own = {
      scope: USER_SCOPE,
      command: '/bin/own-server',
      args: [] as string[],
    }
    await writeFile(paths.state, JSON.stringify({ codebook: own }))
    // Act
    const message = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, own)
  },
)

// Value: protects=removal on a window that never set Claude Code up, and after the learner already removed the entry by hand: nothing to remove reads as not installed, and a record whose entry is gone is cleared; fails_when=either case throws, or a stale record stays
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
    )
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
    )
    await writeFile(paths.state, '{}')
    const staleRecord = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
    )
    // Assert
    assert.equal(untouched, 'not-installed')
    assert.equal(staleRecord, 'removed')
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=an entry the learner added by hand (the manual command of a setup that found no program, for one): it equals Codebook's entry, so setup reports it current but writes no record, and the removal later refuses it as the learner's; fails_when=setup claims the entry with a record (the removal would then delete a server the learner added), or refuses its own equal entry
test(
  'Claude Code setup reports an unrecorded entry that equals its own as current and writes no record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFile(
      paths.state,
      JSON.stringify({
        codebook: { scope: USER_SCOPE, command: SPEC.command, args: SPEC.args },
      }),
    )
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
    )
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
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

// Value: protects=an entry the learner changed by hand to the very one Codebook now wants (the record still names the old Node): setup reports it current and deletes the record, which names an entry that is gone (the window-load check of the recorded Node would warn at every load, and running the setup again could not clear it), writes no other record, so the removal refuses the entry as the learner's and keeps it; fails_when=the record of another entry stays, or setup rewrites it to name the changed entry (the removal then deletes a server the learner changed)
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
    )
    await writeFile(paths.receiptPath, JSON.stringify(NEXT_SPEC))
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
    )
    const recordAfterSetup = await readFile(paths.receiptPath, 'utf8').catch(
      (error: NodeJS.ErrnoException) => error.code,
    )
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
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

// Value: protects=a record that equals the entry setup wants staying where it is when the entry is current, so the removal still finds the entry Codebook added; fails_when=the clearing of a record of another entry also clears the record that names the live entry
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
    )
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
    )
    // Assert
    assert.equal(change, 'current')
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      SPEC,
    )
  },
)

// Value: protects=a learner whose own codebook entry equals the one Codebook describes from a link planted at the record: the removal reads no record through a link, so it refuses the entry as the learner's and keeps it; fails_when=the record is read through a link, so the removal takes the learner's entry for Codebook's and deletes it
test(
  'Claude Code removal keeps an entry when the record is a link to a file that describes it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const own = { scope: USER_SCOPE, command: SPEC.command, args: SPEC.args }
    await writeFile(paths.state, JSON.stringify({ codebook: own }))
    const describing = join(paths.directory, 'describes-the-entry.json')
    await writeFile(describing, JSON.stringify(SPEC))
    await mkdir(dirname(paths.receiptPath))
    await symlink(describing, paths.receiptPath)
    // Act
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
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

// Value: protects=the removal from a `claude mcp get` that failed after it printed an entry: the printed block is no answer, so the learner's entry is not taken for the recorded one and deleted; fails_when=a get that exited non-zero with any text but the no-such-server one is parsed as an entry, so the removal deletes the entry; seam=__getExitsNonZero of the fake program, whose get prints the block of an entry equal to the record and exits 1
test(
  'Claude Code removal gives the fixed get sentence and keeps the entry and its record when get fails after it printed an entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
    )
    await writeFile(
      paths.state,
      JSON.stringify({ ...(await paths.servers()), __getExitsNonZero: true }),
    )
    // Act
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      removal,
      'Codebook could not run claude mcp get for Claude Code. Run that command yourself to see why, then run Codebook: Set Up AI Chat again.',
    )
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      SPEC,
    )
  },
)

// Value: protects=an entry that carries an environment variable of the learner's: it is never Codebook's, although its command and arguments equal Codebook's, so setup and removal both keep it and the variable stays; fails_when=setup reports the entry current, replaces it, or removal deletes it (the variable is lost)
test(
  'Claude Code setup and removal keep an entry with Codebook command and arguments that carries an environment variable',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const withVariable = {
      scope: USER_SCOPE,
      command: SPEC.command,
      args: SPEC.args,
      env: { MY_SETTING: 'mine' },
    }
    await writeFile(paths.state, JSON.stringify({ codebook: withVariable }))
    // Even a record that names exactly this command and these arguments does not make the entry with a variable Codebook's.
    await mkdir(join(paths.storageRoot, 'claude-mcp'))
    await writeFile(paths.receiptPath, JSON.stringify(SPEC))
    // Act
    const setup = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
    ).then(
      () => 'installed',
      (error: Error) => error.message,
    )
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(setup, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, withVariable)
    assert.deepEqual(
      (await paths.calls()).map((call) => call.verb),
      ['get', 'get'],
    )
  },
)

// Value: protects=a path with a space (macOS keeps private storage in "Application Support"): the entry still reads back as the same entry, so the second setup is current and no remove or add runs; fails_when=a space in an argument makes the entry look foreign or changed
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
    )
    const callsBefore = (await paths.calls()).length
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      spaced,
      paths.storageRoot,
      paths.homeRoot,
    )
    // Assert
    assert.equal(change, 'current')
    assert.deepEqual(
      (await paths.calls()).slice(callsBefore).map((call) => call.verb),
      ['get'],
    )
  },
)

// Value: protects=Claude Code's own health check: every claude command of the setup carries the check variable, so the bridge the command starts ends at once instead of waiting 15 seconds for a window; fails_when=a command runs without the variable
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
    )
    await ensureClaudeMcpEntry(
      paths.program,
      NEXT_SPEC,
      paths.storageRoot,
      paths.homeRoot,
    )
    await removeClaudeMcpEntry(paths.program, paths.storageRoot, paths.homeRoot)
    // Assert
    const verbs = (await paths.calls()).map((call) => call.verb)
    assert.deepEqual(verbs, [
      'get',
      'add',
      'get',
      'remove',
      'add',
      'get',
      'remove',
    ])
    assert.ok((await paths.calls()).every((call) => call.isSetupCheck))
  },
)

// Value: protects=a failed claude mcp remove while replacing the entry: the old entry and its record stay together, and the learner reads one fixed sentence; fails_when=the record changes or goes while the old entry stands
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
    )
    await writeFile(
      paths.state,
      JSON.stringify({ ...(await paths.servers()), __failRemove: true }),
    )
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      NEXT_SPEC,
      paths.storageRoot,
      paths.homeRoot,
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
      SPEC,
    )
  },
)

// Value: protects=removal that fails in the program: the entry and its record stay together so a second removal can still find them; fails_when=the record is deleted while the entry stands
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
    )
    await writeFile(
      paths.state,
      JSON.stringify({ ...(await paths.servers()), __failRemove: true }),
    )
    // Act
    const message = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
    ).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.match(message, /^Codebook could not run claude mcp remove/)
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      SPEC,
    )
  },
)

// Value: protects=an add that wrote the entry and then failed (a killed process): the entry stands and so does its record, so the setup ends as added and the entry stays removable; fails_when=the record is deleted while the entry stands, or the setup reports a failure
test(
  'a claude mcp add that fails after it wrote the entry keeps the record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFile(paths.state, JSON.stringify({ __addThenFail: true }))
    // Act
    const change = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
    )
    // Assert
    assert.equal(change, 'added')
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      SPEC,
    )
  },
)

// Value: protects=a replacement whose add fails after the old entry went: no entry stands, so no record stays either (a record of the removed entry would name a server that is gone); fails_when=the old record is written back or the new one stays while the live state holds no entry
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
    )
    await writeFile(
      paths.state,
      JSON.stringify({ ...(await paths.servers()), __failAdd: true }),
    )
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      NEXT_SPEC,
      paths.storageRoot,
      paths.homeRoot,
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

// Value: protects=a failed claude mcp add whose result cannot be read either (the look at the entry afterwards fails or times out): the entry may stand, so the record stays and the learner reads that the result is unknown and that a second setup settles it; fails_when=the record is deleted while the entry stands (a live entry is then unmanaged and its removal refused), or the learner reads the plain failure sentence; why_new=the test of a failed add keeps its look working; seam=__failGetAfterAdd makes every get after the add exit 2; no_claim=a get that really times out after 30 s (a killed command takes the same path)
test(
  'a failed claude mcp add whose look afterwards fails too keeps the record and says the result is unknown',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFile(
      paths.state,
      JSON.stringify({ __addThenFail: true, __failGetAfterAdd: true }),
    )
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
    ).then(
      () => 'added',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      message,
      'Codebook could not tell whether claude mcp add added the codebook server to Claude Code: the command failed, and so did the look at the server afterwards. Run Codebook: Set Up AI Chat again to settle it.',
    )
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      SPEC,
    )
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
  },
)

// Value: protects=a live entry whose printed block holds the words of the no-such-server answer (here an environment variable's value): a get that succeeded never reads as missing, so the removal refuses the entry and keeps the record; fails_when=the words anywhere in the output read as missing (the removal then clears the record of a live entry and reports it removed)
test(
  'Claude Code removal keeps the record of a live entry whose printed block holds the no-such-server text',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const withText = {
      scope: USER_SCOPE,
      command: SPEC.command,
      args: SPEC.args,
      env: { NOTE: 'No MCP server named "codebook"' },
    }
    await writeFile(paths.state, JSON.stringify({ codebook: withText }))
    await mkdir(join(paths.storageRoot, 'claude-mcp'))
    await writeFile(paths.receiptPath, JSON.stringify(SPEC))
    // Act
    const removal = await removeClaudeMcpEntry(
      paths.program,
      paths.storageRoot,
      paths.homeRoot,
    ).then(
      (outcome) => outcome,
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook, withText)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      SPEC,
    )
  },
)

// Value: protects=a codebook server that is no stdio server (it has no command, e.g. an HTTP one): it is the learner's, so setup keeps it and refuses; fails_when=the setup overwrites it or fails on the missing command
test(
  'Claude Code setup keeps a codebook server that has no command',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const remote = { scope: USER_SCOPE, command: '', args: [] as string[] }
    await writeFile(paths.state, JSON.stringify({ codebook: remote }))
    // Act
    const message = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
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
