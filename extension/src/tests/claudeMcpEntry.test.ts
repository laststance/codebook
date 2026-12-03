import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE,
  CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE,
  claudeProgramMissingSentence,
  ensureClaudeMcpEntry,
  locateClaudeProgram,
  manualAddCommand,
  removeClaudeMcpEntry,
  type ClaudeMcpEntrySpec,
} from '../claudeMcpEntry'

import { USER_SCOPE, writeFakeClaude } from './utils/fakeClaudeProgram'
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
    const local = {
      scope: 'Local config (private to you in this project)',
      command: '/bin/x',
      args: [] as string[],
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

// Value: protects=a refresh at window load costing no claude command while Codebook's own record already names the current entry (each `claude mcp get` starts the bridge and can take 30 s); fails_when=the refresh runs any claude command, or answers anything but current
test(
  'a window-load refresh runs no claude command when the record already names the current entry',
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
      'refresh',
    )
    // Assert
    assert.equal(change, 'current')
    assert.equal((await paths.calls()).length, callsBefore)
  },
)

// Value: protects=the learner's choices at window load: a refresh moves only an entry the record names, keeps an entry the learner edited without a message, and never adds an entry the learner removed; fails_when=a refresh overwrites an edited entry, or re-adds a removed one
test(
  'a window-load refresh moves its own entry, keeps an edited one and does not add a removed one',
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
    const moved = await ensureClaudeMcpEntry(
      paths.program,
      NEXT_SPEC,
      paths.storageRoot,
      paths.homeRoot,
      'refresh',
    )
    const argsAfterMove = (await paths.servers()).codebook?.args
    const edited = {
      scope: USER_SCOPE,
      command: '/usr/bin/node',
      args: ['/my/own/bridge.js'],
    }
    await writeFile(paths.state, JSON.stringify({ codebook: edited }))
    const kept = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      'refresh',
    )
    await writeFile(paths.state, '{}')
    const absent = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      'refresh',
    )
    // Assert
    assert.equal(moved, 'replaced')
    assert.deepEqual(argsAfterMove, NEXT_SPEC.args)
    assert.equal(kept, 'kept')
    assert.equal(absent, 'absent')
    assert.deepEqual(await paths.servers(), {})
  },
)

// Value: protects=a lost record: an entry in Claude Code that equals this installation's own entry is adopted (the record is written back) instead of refused; fails_when=the setup refuses its own entry, or leaves no record
test(
  'Claude Code setup adopts an unrecorded entry that equals its own',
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
    // Assert
    assert.equal(change, 'current')
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      SPEC,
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

// Value: protects=a replacement whose add fails after the old entry went: the record returns to the previous entry, so the learner can retry and the leftover is never taken for the learner's; fails_when=the record is deleted or names the new entry that never stood
test(
  'a failed add after a replacement restores the previous record',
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
    await writeFile(paths.state, JSON.stringify({ __failAdd: true }))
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
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      SPEC,
    )
  },
)

// Value: protects=two windows running the setup at once: the steps never interleave, so exactly one add runs and the second window finds the entry current; fails_when=two adds run, or the second call fails on the existing entry
test(
  'two setups that start together add the entry once',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    // Act
    const changes = await Promise.all([
      ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
      ),
      ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
      ),
    ])
    // Assert
    assert.deepEqual([...changes].sort(), ['added', 'current'])
    assert.equal(
      (await paths.calls()).filter((call) => call.verb === 'add').length,
      1,
    )
  },
)

// Value: protects=a second window meeting the first one at work on Claude Code's entry: a setup and a removal tell the learner to wait, a refresh at load leaves the work to the other window without a message, and no claude command runs beside it; fails_when=a refresh at load throws or reports anything but busy, a setup or removal runs its claude commands while another window holds the lock, or the learner reads another sentence; why_new=two setups that start together covers one process waiting in turn; no test met a lock held by another writer; seam=a lock file of another writer, as the learning storage tests leave one; no_claim=a lock of a window that really runs (the file stands in for it) and its takeover when that window died (the storage lock tests)
test(
  'a Claude Code setup or removal that meets another window at work says so, and a refresh at load leaves the work to it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mkdir(join(paths.storageRoot, 'claude-mcp'))
    await writeFile(
      join(paths.storageRoot, 'claude-mcp', 'writer.lock'),
      'another writer',
    )
    // Act
    const refresh = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
      'refresh',
    )
    const setup = await ensureClaudeMcpEntry(
      paths.program,
      SPEC,
      paths.storageRoot,
      paths.homeRoot,
    ).then(
      () => 'added',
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
    const busySentence =
      'Another Codebook window is changing the Claude Code setup right now. Wait a moment, then run Codebook: Set Up AI Chat again.'
    assert.equal(refresh, 'busy')
    assert.equal(setup, busySentence)
    assert.equal(removal, busySentence)
    assert.deepEqual(await paths.calls(), [])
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
