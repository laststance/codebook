import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { constants as openFlags } from 'node:fs'
import { mkdtemp, mkdir, open, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { readClaudeMcpEntry } from '../claudeMcpEntry'
import { CLAUDE_USER_CONFIG_MAX_BYTES } from '../constants'

import { answeredAtOnce } from './utils/answeredAtOnce'
import { pointClaudeConfigAt } from './utils/fakeClaudeProgram'
import { removeTestFolder } from './utils/removeTestFolder'

const executeFile = promisify(execFile)
const POSIX_ONLY = { skip: process.platform === 'win32' }
/** What the learner reads when Claude Code's configuration file cannot be read. */
const UNKNOWN_SENTENCE =
  "Codebook could not tell whether Claude Code has a server named codebook: it could not read Claude Code's configuration file (.claude.json in your home folder, or in the folder CLAUDE_CONFIG_DIR names). Run Codebook: Set Up AI Chat again to settle it."
/** The server `claude mcp add --scope user codebook -- /usr/bin/node /a /b` writes (Claude Code 2.1.336). */
const USER_SERVER = {
  type: 'stdio',
  command: '/usr/bin/node',
  args: ['/a', '/b'],
  env: {},
}

/**
 * Makes a home folder, with `CLAUDE_CONFIG_DIR` unset so Claude Code's file is the home folder's own `.claude.json`; the folder is removed and the variable restored when the test ends.
 * @param context - The test context.
 * @param configText - The text of the home folder's `.claude.json`; no file when omitted.
 * @returns The folders and the path of the file.
 * @example const { homeRoot } = await homeFixture(context, JSON.stringify({ mcpServers: {} }))
 */
async function homeFixture(
  context: { after: (callback: () => Promise<void>) => void },
  configText?: string,
) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-read-'))
  context.after(() => removeTestFolder(directory))
  const homeRoot = join(directory, 'home')
  await mkdir(homeRoot)
  pointClaudeConfigAt(context, undefined)
  const configPath = join(homeRoot, '.claude.json')
  if (configText !== undefined) await writeFile(configPath, configText)
  return { directory, homeRoot, configPath }
}

// Value: protects=the user-scope server Codebook added, read from Claude Code's file as a command and a list of arguments; fails_when=the arguments come back as one joined string, or the server of the user scope is not found; no_claim=a file written by a real Claude Code (the text is the shape its add command writes, Claude Code 2.1.336)
test('reads the user-scope codebook server of the home .claude.json as a command and a list of arguments', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/a', '/b'] })
})

// Value: protects=a server whose type and arguments are left out of the file reading as a stdio server with no arguments; fails_when=an absent args is an error or an absent type makes the server foreign; no_claim=a server that carries any other key (the entry is read by the keys named in the contract only)
test('reads a codebook server without type and args as a command with no arguments', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({ mcpServers: { codebook: { command: '/usr/bin/node' } } }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.deepEqual(entry, { command: '/usr/bin/node', args: [] })
})

// Value: protects=a learner's server whose one argument holds two words (O13-2): its argument list has one element, so it can never equal a two-argument entry; fails_when=the arguments are split or joined, so one element reads as two; no_claim=the comparison itself (the removal and setup tests of the entry cover it)
test('reads a codebook server with one argument that holds two words as a list of one element', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({
      mcpServers: {
        codebook: { ...USER_SERVER, args: ['/a /b'] },
      },
    }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/a /b'] })
})

// Value: protects=a home folder without a Claude Code file: Claude Code holds no server of any scope, so setup may add one; fails_when=a missing file is an error (the setup then never adds the first entry) or reads as an entry; no_claim=a file that exists and cannot be read (the invalid and oversized cases cover those)
test('reads no entry when the home .claude.json does not exist', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(context)
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.equal(entry, 'missing')
})

// Value: protects=a Claude Code file that holds history and settings but no servers: no entry stands; fails_when=a file without mcpServers is an error or reads as an entry; no_claim=the many other keys of a real file (only numStartups and projects stand in for them)
test('reads no entry when the .claude.json has no mcpServers', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({ numStartups: 7, projects: {} }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.equal(entry, 'missing')
})

// Value: protects=a user scope that holds other servers only: no codebook entry stands; fails_when=any server counts as codebook; no_claim=a server named codebook in another scope (the local and .mcp.json tests cover those)
test('reads no entry when mcpServers holds other servers only', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({ mcpServers: { other: USER_SERVER } }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.equal(entry, 'missing')
})

// Value: protects=a codebook server that carries an environment variable of the learner's: it is never Codebook's; fails_when=a server with an env key reads as the entry (setup then reports it current, or the removal deletes it and the variable is lost); no_claim=a server whose env is an empty object (the first test reads that one as Codebook's shape)
test('reads a codebook server that has an env key as the learner’s own', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({
      mcpServers: {
        codebook: { ...USER_SERVER, env: { MY_SETTING: 'mine' } },
      },
    }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.equal(entry, 'other')
})

// Value: protects=a codebook server that is no stdio server (an HTTP one): it is the learner's; fails_when=a server of type http reads as a stdio entry or as an error; no_claim=other transports than http (the contract names every type but stdio the same way)
test('reads a codebook server of type http as the learner’s own', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({
      mcpServers: {
        codebook: { type: 'http', url: 'https://example.com/mcp' },
      },
    }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.equal(entry, 'other')
})

// Value: protects=a codebook server whose arguments are not all strings: it is the learner's; fails_when=a number among the arguments is dropped or turned to text, so the server reads as Codebook's shape; no_claim=other wrong types of args (the not-a-list test covers one)
test('reads a codebook server with a non-string argument as the learner’s own', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({
      mcpServers: { codebook: { ...USER_SERVER, args: ['/a', 3] } },
    }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.equal(entry, 'other')
})

// Value: protects=a codebook server whose args is one string, not a list: it is the learner's; fails_when=a string args is taken as the one argument of Codebook's shape; no_claim=a list of other types (the non-string argument test covers one)
test('reads a codebook server whose args is a string as the learner’s own', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({
      mcpServers: { codebook: { ...USER_SERVER, args: '/a /b' } },
    }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.equal(entry, 'other')
})

// Value: protects=a codebook server with no command: it is the learner's; fails_when=a missing command reads as an entry or as an error; no_claim=a command that is a number (the schema takes a string only, the same way)
test('reads a codebook server without a command as the learner’s own', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({ mcpServers: { codebook: { type: 'stdio', args: [] } } }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.equal(entry, 'other')
})

// Value: protects=a codebook server that is no object (a string): it is the learner's, and is neither read nor written over; fails_when=it reads as missing, so setup adds an entry beside it, or as an error; no_claim=a null value (JSON null fails the same schema)
test('reads a codebook server that is no object as the learner’s own', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({ mcpServers: { codebook: 'node /a /b' } }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot)
  // Assert
  assert.equal(entry, 'other')
})

// Value: protects=Claude Code's local scope of the home folder, which Claude Code uses before the user scope: a codebook server there is the learner's, whatever the user scope holds; fails_when=the user-scope entry is returned and the local one is ignored; no_claim=a local scope of another folder (the next test covers it)
test('reads a codebook server in the local scope of the home folder as the learner’s own', async (context) => {
  // Arrange
  const home = await homeFixture(context)
  await writeFile(
    home.configPath,
    JSON.stringify({
      mcpServers: { codebook: USER_SERVER },
      projects: {
        [home.homeRoot]: {
          mcpServers: { codebook: { ...USER_SERVER, args: ['/mine'] } },
        },
      },
    }),
  )
  // Act
  const entry = await readClaudeMcpEntry(home.homeRoot)
  // Assert
  assert.equal(entry, 'other')
})

// Value: protects=a codebook server of another project's local scope never hiding Codebook's user entry from a run in the home folder; fails_when=any project's local server counts; no_claim=a project at a path that spells the home folder another way (a link or a trailing slash)
test('ignores a codebook server in the local scope of another folder', async (context) => {
  // Arrange
  const home = await homeFixture(context)
  await writeFile(
    home.configPath,
    JSON.stringify({
      mcpServers: { codebook: USER_SERVER },
      projects: {
        '/some/other/project': {
          mcpServers: { codebook: { ...USER_SERVER, args: ['/mine'] } },
        },
        [home.homeRoot]: { mcpServers: {} },
      },
    }),
  )
  // Act
  const entry = await readClaudeMcpEntry(home.homeRoot)
  // Assert
  assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/a', '/b'] })
})

// Value: protects=the .mcp.json of the home folder, which Claude Code uses as a project scope when it runs there: a codebook server declared there is the learner's; fails_when=the user-scope entry is returned and the declaration is ignored; no_claim=a .mcp.json of an opened project (the setup reads that one for its notice only)
test('reads a codebook server declared in the .mcp.json of the home folder as the learner’s own', async (context) => {
  // Arrange
  const home = await homeFixture(
    context,
    JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
  )
  await writeFile(
    join(home.homeRoot, '.mcp.json'),
    JSON.stringify({ mcpServers: { codebook: { command: 'node' } } }),
  )
  // Act
  const entry = await readClaudeMcpEntry(home.homeRoot)
  // Assert
  assert.equal(entry, 'other')
})

// Value: protects=a home folder whose .mcp.json declares no codebook server: the user-scope entry stands; fails_when=any .mcp.json makes the entry foreign; no_claim=a .mcp.json that is larger than its size limit or is no JSON (the check of project files covers those)
test('reads the user-scope entry when the home .mcp.json declares another server only', async (context) => {
  // Arrange
  const home = await homeFixture(
    context,
    JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
  )
  await writeFile(
    join(home.homeRoot, '.mcp.json'),
    JSON.stringify({ mcpServers: { other: { command: 'node' } } }),
  )
  // Act
  const entry = await readClaudeMcpEntry(home.homeRoot)
  // Assert
  assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/a', '/b'] })
})

// Value: protects=the configuration folder the learner chose: with CLAUDE_CONFIG_DIR set, Claude Code reads .claude.json inside it and never the home folder's; fails_when=the home file is read, so setup judges the wrong file; no_claim=a variable that holds a path with a tilde (Claude Code expands none either)
test('reads the .claude.json inside CLAUDE_CONFIG_DIR and not the home one when the variable is set', async (context) => {
  // Arrange
  const home = await homeFixture(
    context,
    JSON.stringify({
      mcpServers: { codebook: { ...USER_SERVER, args: ['/home-file'] } },
    }),
  )
  const configFolder = join(home.directory, 'config-folder')
  await mkdir(configFolder)
  await writeFile(
    join(configFolder, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        codebook: { ...USER_SERVER, args: ['/config-folder-file'] },
      },
    }),
  )
  pointClaudeConfigAt(context, configFolder)
  // Act
  const entry = await readClaudeMcpEntry(home.homeRoot)
  // Assert
  assert.deepEqual(entry, {
    command: '/usr/bin/node',
    args: ['/config-folder-file'],
  })
})

// Value: protects=a CLAUDE_CONFIG_DIR given as a relative path: Claude Code runs in the home folder, so the path is taken from there; fails_when=the path is taken from the extension host's own folder; no_claim=a variable that names a folder that does not exist (a missing file reads as no entry)
test('takes a relative CLAUDE_CONFIG_DIR from the home folder', async (context) => {
  // Arrange
  const home = await homeFixture(context)
  await mkdir(join(home.homeRoot, 'alternative'))
  await writeFile(
    join(home.homeRoot, 'alternative', '.claude.json'),
    JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
  )
  pointClaudeConfigAt(context, 'alternative')
  // Act
  const entry = await readClaudeMcpEntry(home.homeRoot)
  // Assert
  assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/a', '/b'] })
})

// Value: protects=a Claude Code file that is no JSON (a write that was cut): it is no answer, so setup and removal refuse and change nothing; fails_when=the text reads as no entry (setup then adds a second entry) or as a failure with another sentence; no_claim=a file that stays broken (the learner runs the setup again once the file is whole)
test('refuses to read an entry when the .claude.json is no JSON', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(context, '{ "mcpServers": ')
  // Act
  const message = await readClaudeMcpEntry(homeRoot).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, UNKNOWN_SENTENCE)
})

// Value: protects=a Claude Code file whose top level is no object: it is no answer; fails_when=a list at the top level reads as no entry; no_claim=other JSON values at the top level (a string and null fail the same schema)
test('refuses to read an entry when the top level of the .claude.json is a list', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(context, '[]')
  // Act
  const message = await readClaudeMcpEntry(homeRoot).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, UNKNOWN_SENTENCE)
})

// Value: protects=the key mcpServers when it is present and no object: the file is not shaped like Claude Code's, so it is no answer; fails_when=the key is skipped as if it were absent, so setup adds an entry to a file it cannot read; no_claim=an mcpServers that is null (null fails the same schema)
test('refuses to read an entry when mcpServers is no object', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({ mcpServers: ['codebook'] }),
  )
  // Act
  const message = await readClaudeMcpEntry(homeRoot).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, UNKNOWN_SENTENCE)
})

// Value: protects=the key projects when it is present and no object: no answer; fails_when=a non-object projects is skipped, so a local-scope server that may hide Codebook's goes unseen; no_claim=the shape of the entries inside projects other than the home folder's (they are never read)
test('refuses to read an entry when projects is no object', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({ mcpServers: { codebook: USER_SERVER }, projects: 'none' }),
  )
  // Act
  const message = await readClaudeMcpEntry(homeRoot).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, UNKNOWN_SENTENCE)
})

// Value: protects=the entry of the home folder inside projects when it is present and no object: no answer; fails_when=a non-object entry of the home folder is skipped, so its local scope goes unseen; no_claim=a home entry that is null (null fails the same schema)
test('refuses to read an entry when projects of the home folder is no object', async (context) => {
  // Arrange
  const home = await homeFixture(context)
  await writeFile(
    home.configPath,
    JSON.stringify({
      mcpServers: { codebook: USER_SERVER },
      projects: { [home.homeRoot]: 'none' },
    }),
  )
  // Act
  const message = await readClaudeMcpEntry(home.homeRoot).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, UNKNOWN_SENTENCE)
})

// Value: protects=the local-scope servers of the home folder when mcpServers there is present and no object: no answer; fails_when=a non-object local mcpServers is skipped, so a local codebook server goes unseen; no_claim=a local mcpServers that is null (null fails the same schema)
test('refuses to read an entry when the local mcpServers of the home folder is no object', async (context) => {
  // Arrange
  const home = await homeFixture(context)
  await writeFile(
    home.configPath,
    JSON.stringify({
      mcpServers: { codebook: USER_SERVER },
      projects: { [home.homeRoot]: { mcpServers: 'none' } },
    }),
  )
  // Act
  const message = await readClaudeMcpEntry(home.homeRoot).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, UNKNOWN_SENTENCE)
})

// Value: protects=the memory the read of Claude Code's file can take: a file larger than CLAUDE_USER_CONFIG_MAX_BYTES is no answer and is never read; fails_when=the file is read to its end, or an oversized file reads as no entry; no_claim=a file that grows past the limit while it is read (readUpToLimit's own tests cover that); seam=a sparse file of the limit plus one byte, so no 64 MiB is written
test('refuses to read an entry when the .claude.json is larger than the size limit', async (context) => {
  // Arrange
  const { homeRoot, configPath } = await homeFixture(context)
  const file = await open(configPath, 'w')
  await file.truncate(CLAUDE_USER_CONFIG_MAX_BYTES + 1)
  await file.close()
  // Act
  const message = await readClaudeMcpEntry(homeRoot).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, UNKNOWN_SENTENCE)
})

// Value: protects=the read of Claude Code's file from a named pipe at its path: the open waits for no writer, so the setup, the removal and every step queued behind them are not held for ever; fails_when=the pipe is opened for a read that waits, or a pipe reads as no entry; no_claim=a pipe that took the path after the open (the handle that was opened is the one that is checked and read)
test(
  'refuses to read an entry when the .claude.json is a named pipe, and answers at once',
  {
    timeout: 30_000,
    skip:
      process.platform === 'win32'
        ? 'Windows has no named pipe in a folder, and no mkfifo to create one'
        : false,
  },
  async (context) => {
    // Arrange
    const { homeRoot, configPath } = await homeFixture(context)
    await executeFile('mkfifo', [configPath])
    try {
      // Act
      const message = await answeredAtOnce(
        readClaudeMcpEntry(homeRoot).then(
          () => 'read',
          (error: Error) => error.message,
        ),
        'the read of the configuration file',
      )
      // Assert
      assert.equal(message, UNKNOWN_SENTENCE)
    } finally {
      // A read that waits on the pipe would keep this process alive: a writer that opens and closes ends that wait.
      await open(configPath, openFlags.O_WRONLY | openFlags.O_NONBLOCK).then(
        (writer) => writer.close(),
        () => undefined,
      )
    }
  },
)

// Value: protects=a link at the path of Claude Code's file: it is not followed, so a file the link points at never names the entry; fails_when=the link is followed and the file it points at is read as Claude Code's; no_claim=a link in a folder above the file (the open follows those, as every program does)
test(
  'refuses to read an entry when the .claude.json is a link',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { directory, homeRoot, configPath } = await homeFixture(context)
    const target = join(directory, 'elsewhere.json')
    await writeFile(
      target,
      JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
    )
    await symlink(target, configPath)
    // Act
    const message = await readClaudeMcpEntry(homeRoot).then(
      () => 'read',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, UNKNOWN_SENTENCE)
  },
)
