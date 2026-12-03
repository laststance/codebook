import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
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
  const calls = async (): Promise<Array<{ verb: string; cwd: string }>> =>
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
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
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
        args: ['/ext dir/claudeMcpBridge.js', '/private/agent'],
      }),
      'Codebook could not find the Claude Code program: it is not inside the Claude Code extension and no claude command is on PATH. Update the Claude Code extension, or add Codebook\'s MCP server yourself with: claude mcp add --scope user codebook -- /usr/bin/node "/ext dir/claudeMcpBridge.js" /private/agent',
    )
    assert.equal(
      manualAddCommand(SPEC),
      'claude mcp add --scope user codebook -- /usr/bin/node /ext/codebook-0.2.156/dist/claudeMcpBridge.js /private/agent',
    )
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
