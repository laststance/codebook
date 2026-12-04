import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { constants as openFlags } from 'node:fs'
import fsPromises, {
  chmod,
  mkdtemp,
  mkdir,
  open,
  realpath,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { readClaudeMcpEntry } from '../claudeMcpEntry'
import { CLAUDE_USER_CONFIG_MAX_BYTES } from '../constants'

import { answeredAtOnce } from './utils/answeredAtOnce'
import { pointClaudeConfigAt } from './utils/fakeClaudeProgram'
import { removeTestFolder } from './utils/removeTestFolder'

const executeFile = promisify(execFile)
const POSIX_ONLY = { skip: process.platform === 'win32' }
const SET_UP_COMMAND = 'Codebook: Set Up AI Chat'
const REMOVE_COMMAND = 'Codebook: Remove Managed Claude Code Setup'
const WRONG_SHAPE_CLAUSE = "is not shaped like Claude Code's configuration"
/**
 * Writes out the sentence the learner reads when Claude Code's configuration file gives no answer, so a change of its wording fails these tests; each test names the file and the one clause that case must show.
 * @param path - The file the refusal names, as the test spelled it.
 * @param clause - The case that happened, as the end of "its configuration file <path> …".
 * @param command - The command the learner runs again.
 * @returns The whole sentence.
 * @example refusalOf('/home/me/.claude.json', 'is not JSON') // => "Codebook could not tell whether … /home/me/.claude.json is not JSON. Fix or move that file, then run Codebook: Set Up AI Chat again."
 */
const refusalOf = (
  path: string,
  clause: string,
  command = SET_UP_COMMAND,
): string =>
  `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${path} ${clause}. Fix or move that file, then run ${command} again.`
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
 * @returns The folders, the path of the file and the path the older `.config.json` takes in `.claude` of the home folder (no file there).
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
  return {
    directory,
    homeRoot,
    configPath,
    olderPath: join(homeRoot, '.claude', '.config.json'),
  }
}

/**
 * Writes the older `.config.json` of Claude Code, with the folder it stands in.
 * @param olderPath - Where the file goes ({@link homeFixture}'s `olderPath`, or a `.config.json` in a `CLAUDE_CONFIG_DIR` folder).
 * @param config - The text of the file.
 * @example await writeOlderConfig(olderPath, JSON.stringify({ mcpServers: { codebook: USER_SERVER } }))
 */
async function writeOlderConfig(
  olderPath: string,
  config: string,
): Promise<void> {
  await mkdir(dirname(olderPath), { recursive: true })
  await writeFile(olderPath, config)
}

// Value: protects=the user-scope server Codebook added, read from Claude Code's file as a command and a list of arguments; fails_when=the arguments come back as one joined string, or the server of the user scope is not found; no_claim=a file written by a real Claude Code (the text is the shape its add command writes, Claude Code 2.1.336)
test('reads the user-scope codebook server of the home .claude.json as a command and a list of arguments', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(
    context,
    JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
  // Assert
  assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/a /b'] })
})

// Value: protects=a home folder without a Claude Code file: Claude Code holds no server of any scope, so setup may add one; fails_when=a missing file is an error (the setup then never adds the first entry) or reads as an entry; no_claim=a file that exists and cannot be read (the invalid and oversized cases cover those)
test('reads no entry when the home .claude.json does not exist', async (context) => {
  // Arrange
  const { homeRoot } = await homeFixture(context)
  // Act
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(home.homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(home.homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(home.homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(home.homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(home.homeRoot, SET_UP_COMMAND)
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
  const entry = await readClaudeMcpEntry(home.homeRoot, SET_UP_COMMAND)
  // Assert
  assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/a', '/b'] })
})

// Value: protects=a Claude Code file that is no JSON (a write that was cut): it is no answer, so setup and removal refuse and change nothing; fails_when=the text reads as no entry (setup then adds a second entry) or as a failure with another sentence; no_claim=a file that stays broken (the learner runs the setup again once the file is whole)
test('refuses to read an entry when the .claude.json is no JSON', async (context) => {
  // Arrange
  const { homeRoot, configPath } = await homeFixture(
    context,
    '{ "mcpServers": ',
  )
  // Act
  const message = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, refusalOf(configPath, 'is not JSON'))
})

// Value: protects=a Claude Code file whose top level is no object: it is no answer; fails_when=a list at the top level reads as no entry; no_claim=other JSON values at the top level (a string and null fail the same schema)
test('refuses to read an entry when the top level of the .claude.json is a list', async (context) => {
  // Arrange
  const { homeRoot, configPath } = await homeFixture(context, '[]')
  // Act
  const message = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, refusalOf(configPath, WRONG_SHAPE_CLAUSE))
})

// Value: protects=the key mcpServers when it is present and no object: the file is not shaped like Claude Code's, so it is no answer; fails_when=the key is skipped as if it were absent, so setup adds an entry to a file it cannot read; no_claim=an mcpServers that is null (null fails the same schema)
test('refuses to read an entry when mcpServers is no object', async (context) => {
  // Arrange
  const { homeRoot, configPath } = await homeFixture(
    context,
    JSON.stringify({ mcpServers: ['codebook'] }),
  )
  // Act
  const message = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, refusalOf(configPath, WRONG_SHAPE_CLAUSE))
})

// Value: protects=the key projects when it is present and no object: no answer; fails_when=a non-object projects is skipped, so a local-scope server that may hide Codebook's goes unseen; no_claim=the shape of the entries inside projects other than the home folder's (they are never read)
test('refuses to read an entry when projects is no object', async (context) => {
  // Arrange
  const { homeRoot, configPath } = await homeFixture(
    context,
    JSON.stringify({ mcpServers: { codebook: USER_SERVER }, projects: 'none' }),
  )
  // Act
  const message = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, refusalOf(configPath, WRONG_SHAPE_CLAUSE))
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
  const message = await readClaudeMcpEntry(home.homeRoot, SET_UP_COMMAND).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, refusalOf(home.configPath, WRONG_SHAPE_CLAUSE))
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
  const message = await readClaudeMcpEntry(home.homeRoot, SET_UP_COMMAND).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, refusalOf(home.configPath, WRONG_SHAPE_CLAUSE))
})

// Value: protects=the memory the read of Claude Code's file can take: a file larger than CLAUDE_USER_CONFIG_MAX_BYTES is no answer and is never read; fails_when=the file is read to its end, or an oversized file reads as no entry; no_claim=a file that grows past the limit while it is read (readUpToLimit's own tests cover that); seam=a sparse file of the limit plus one byte, so no 64 MiB is written
test('refuses to read an entry when the .claude.json is larger than the size limit', async (context) => {
  // Arrange
  const { homeRoot, configPath } = await homeFixture(context)
  const file = await open(configPath, 'w')
  await file.truncate(CLAUDE_USER_CONFIG_MAX_BYTES + 1)
  await file.close()
  // Act
  const message = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, refusalOf(configPath, 'is larger than 64 MiB'))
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
        readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
          () => 'read',
          (error: Error) => error.message,
        ),
        'the read of the configuration file',
      )
      // Assert
      assert.equal(message, refusalOf(configPath, 'is not a regular file'))
    } finally {
      // A read that waits on the pipe would keep this process alive: a writer that opens and closes ends that wait.
      await open(configPath, openFlags.O_WRONLY | openFlags.O_NONBLOCK).then(
        (writer) => writer.close(),
        () => undefined,
      )
    }
  },
)

// Value: protects=a .claude.json that is a link (a dotfiles link): Codebook writes nothing there, so the entry is read through the link and the learner's setup is not refused for a link they keep on purpose; fails_when=the link is refused, or the link's own text is read in place of its target; no_claim=a link swapped in after the path was resolved (the read opens the resolved path without following a link, so such a swap is refused by the open; a race that is hard to time is not reproduced here); a link in a folder above the file (the open follows those, as every program does)
test(
  'reads the entry of a .claude.json that is a link, through the link',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { directory, homeRoot, configPath } = await homeFixture(context)
    const target = join(directory, 'dotfiles-claude.json')
    await writeFile(
      target,
      JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
    )
    await symlink(target, configPath)
    // Act
    const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
    // Assert
    assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/a', '/b'] })
  },
)

// Value: protects=the older .config.json when it is a link: it is read through the link like .claude.json; fails_when=the link is refused or the file that stands under it is skipped, so the entry of the other file is judged; no_claim=a chain of links longer than the system follows
test(
  'reads the .config.json that is a link, through the link',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { directory, homeRoot, olderPath } = await homeFixture(
      context,
      JSON.stringify({
        mcpServers: { codebook: { ...USER_SERVER, args: ['/current-file'] } },
      }),
    )
    const target = join(directory, 'dotfiles-config.json')
    await writeFile(
      target,
      JSON.stringify({
        mcpServers: { codebook: { ...USER_SERVER, args: ['/older-file'] } },
      }),
    )
    await mkdir(dirname(olderPath), { recursive: true })
    await symlink(target, olderPath)
    // Act
    const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
    // Assert
    assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/older-file'] })
  },
)

// Value: protects=a .claude.json that is a link to nothing: Claude Code finds no file there, so no server of any scope stands and setup may add one; fails_when=a link to a missing file is refused, so the first setup never runs; no_claim=a link to a folder (the next test)
test(
  'reads no entry when the .claude.json is a link to a file that is not there',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { directory, homeRoot, configPath } = await homeFixture(context)
    await symlink(join(directory, 'not-there.json'), configPath)
    // Act
    const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
    // Assert
    assert.equal(entry, 'missing')
  },
)

// Value: protects=a .claude.json that is a link to a folder: the target is no regular file, so it is refused and the file the sentence names is the link the learner knows; fails_when=a folder behind a link reads as no entry or as a file; no_claim=a link to a pipe (the named pipe test covers a pipe at the path itself)
test(
  'refuses to read an entry when the .claude.json is a link to a folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { directory, homeRoot, configPath } = await homeFixture(context)
    const target = join(directory, 'a-folder')
    await mkdir(target)
    await symlink(target, configPath)
    // Act
    const message = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
      () => 'read',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, refusalOf(configPath, 'is not a regular file'))
  },
)

// Value: protects=the open of the resolved config path follows no link: a link that stands where the path resolved to is refused, never read; fails_when=the open follows the link and reads the file behind it, or the refusal says the file is not JSON; why_new=the link swap after realpath had no test; seam=mock.method(fsPromises, 'realpath') answers the path of a link, as a swap after the resolution would; no_claim=a real race (the stand-in resolves to the link at once), and Windows
test(
  'refuses to read an entry when a link stands at the resolved path of the .claude.json at the time of the open',
  POSIX_ONLY,
  async (context) => {
    // Arrange: the file holds Codebook's own entry, and the path resolves to a link to it, as if a link took the place of the file after the path was resolved.
    const { directory, homeRoot, configPath } = await homeFixture(
      context,
      JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
    )
    const swappedInLink = join(directory, 'swapped-in-link.json')
    await symlink(configPath, swappedInLink)
    const realRealpath = fsPromises.realpath
    context.mock.method(fsPromises, 'realpath', async (path: string) =>
      path === configPath ? swappedInLink : realRealpath(path),
    )
    // Act
    const message = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
      () => 'read',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, refusalOf(configPath, 'could not be read'))
  },
)

// Value: protects=the file Claude Code uses (O13-R1): with a .config.json in the configuration folder, Claude Code uses it in place of .claude.json, so the entry of the learner's active file is the one read; fails_when=the .claude.json is read although the older file exists, so an old entry of Codebook's there passes for the one that stands; no_claim=a real Claude Code (the file names and their order are those of Claude Code's "Two Claude Code config files exist" help)
test('reads the .config.json of the .claude folder in place of the .claude.json when it exists', async (context) => {
  // Arrange
  const { homeRoot, olderPath } = await homeFixture(
    context,
    JSON.stringify({
      mcpServers: { codebook: { ...USER_SERVER, args: ['/current-file'] } },
    }),
  )
  await writeOlderConfig(
    olderPath,
    JSON.stringify({
      mcpServers: { codebook: { ...USER_SERVER, args: ['/older-file'] } },
    }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
  // Assert
  assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/older-file'] })
})

// Value: protects=a learner whose only configuration file is the older .config.json: the entry in it is read; fails_when=a missing .claude.json reads as no entry although the active file holds one; no_claim=a .config.json outside the .claude folder (Claude Code does not read one)
test('reads the .config.json alone when there is no .claude.json', async (context) => {
  // Arrange
  const { homeRoot, olderPath } = await homeFixture(context)
  await writeOlderConfig(
    olderPath,
    JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
  )
  // Act
  const entry = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND)
  // Assert
  assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/a', '/b'] })
})

// Value: protects=the configuration folder the learner chose: with CLAUDE_CONFIG_DIR set, the .config.json inside it is the older file, and the .claude folder of the home is not looked at; fails_when=the home's own .claude/.config.json is read, or the folder's .config.json is skipped for its .claude.json; no_claim=a variable that names a folder with neither file (a missing file reads as no entry)
test('reads the .config.json inside CLAUDE_CONFIG_DIR in place of the .claude.json there, and never the home .claude folder', async (context) => {
  // Arrange
  const home = await homeFixture(context)
  await writeOlderConfig(
    home.olderPath,
    JSON.stringify({
      mcpServers: { codebook: { ...USER_SERVER, args: ['/home-older-file'] } },
    }),
  )
  const configFolder = join(home.directory, 'config-folder')
  await mkdir(configFolder)
  await writeFile(
    join(configFolder, '.claude.json'),
    JSON.stringify({
      mcpServers: { codebook: { ...USER_SERVER, args: ['/folder-current'] } },
    }),
  )
  await writeFile(
    join(configFolder, '.config.json'),
    JSON.stringify({
      mcpServers: { codebook: { ...USER_SERVER, args: ['/folder-older'] } },
    }),
  )
  pointClaudeConfigAt(context, configFolder)
  // Act
  const entry = await readClaudeMcpEntry(home.homeRoot, SET_UP_COMMAND)
  // Assert
  assert.deepEqual(entry, { command: '/usr/bin/node', args: ['/folder-older'] })
})

// Value: protects=a .config.json that exists and cannot be read: it is the file Claude Code uses, so it is no answer, and the .claude.json beside it is never read in its place (that would judge the entry by a file Claude Code does not use, the wrong owner); fails_when=a broken .config.json falls back to a valid .claude.json that holds Codebook's own entry; no_claim=the other ways the older file can fail (the cases of the .claude.json cover the same read)
test('refuses to read an entry when the .config.json is no JSON, and does not fall back to the .claude.json', async (context) => {
  // Arrange
  const { homeRoot, olderPath } = await homeFixture(
    context,
    JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
  )
  await writeOlderConfig(olderPath, '{ "mcpServers": ')
  // Act
  const message = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, refusalOf(olderPath, 'is not JSON'))
})

// Value: protects=the command a refusal names: the removal's read tells the learner to run the removal command again, not the setup; fails_when=a refusal during a removal names Set Up AI Chat; no_claim=the setup's own wording (every other test in this file reads for the setup)
test('names the removal command in the refusal when the removal reads a file that is no JSON', async (context) => {
  // Arrange
  const { homeRoot, configPath } = await homeFixture(context, 'not json')
  // Act
  const message = await readClaudeMcpEntry(homeRoot, REMOVE_COMMAND).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    message,
    `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${configPath} is not JSON. Fix or move that file, then run Codebook: Remove Managed Claude Code Setup again.`,
  )
})

// Value: protects=a folder at the path of Claude Code's file: it is no regular file, so the refusal says so and names the file to move; fails_when=a folder reads as no entry (setup then adds beside it) or as another case; no_claim=a folder reached through a link (the link-to-a-folder test covers it)
test('refuses to read an entry when the .claude.json is a folder', async (context) => {
  // Arrange
  const { homeRoot, configPath } = await homeFixture(context)
  await mkdir(configPath)
  // Act
  const message = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, refusalOf(configPath, 'is not a regular file'))
})

// Value: protects=a Claude Code file this account may not read: it is no answer, and the refusal says the read right is missing; fails_when=an unreadable file reads as no entry (setup then adds beside it) or as another case; no_claim=a file that loses its read right while it is read; seam=chmod 000 on the file, so a test run by root, which reads anything, and Windows, which has no such mode, skip it
test(
  'refuses to read an entry when the .claude.json cannot be read by this account',
  {
    skip:
      process.platform === 'win32' || process.getuid?.() === 0
        ? 'Windows has no read mode, and root reads every file'
        : false,
  },
  async (context) => {
    // Arrange
    const { homeRoot, configPath } = await homeFixture(
      context,
      JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
    )
    await chmod(configPath, 0o000)
    // Act
    const message = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
      () => 'read',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      message,
      refusalOf(configPath, 'is not readable by your account'),
    )
  },
)

// Value: protects=an empty .claude.json (a write that was cut before its first byte): it is no JSON, so setup and removal refuse and change nothing; fails_when=an empty file reads as no entry, so setup adds an entry to a file Claude Code cannot read either; no_claim=a file of only whitespace (it fails the same parse)
test('refuses to read an entry when the .claude.json is empty', async (context) => {
  // Arrange
  const { homeRoot, configPath } = await homeFixture(context, '')
  // Act
  const message = await readClaudeMcpEntry(homeRoot, SET_UP_COMMAND).then(
    () => 'read',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(message, refusalOf(configPath, 'is not JSON'))
})

// Value: protects=the local scope of a home folder reached through a link (O13-R4): Claude Code keys the scope by the real path of its working folder, so a codebook server there is the learner's; fails_when=only the spelling the extension was given is matched, so the learner's local server goes unseen and the user-scope entry passes for the one that is used; no_claim=a key spelled as the link itself (the local-scope test with the plain home folder covers the given spelling)
test(
  'reads a codebook server in the local scope keyed by the real path of a home folder reached through a link as the learner’s own',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const home = await homeFixture(
      context,
      JSON.stringify({ mcpServers: { codebook: USER_SERVER } }),
    )
    const linkedHome = join(home.directory, 'linked-home')
    await symlink(home.homeRoot, linkedHome)
    const realHome = await realpath(linkedHome)
    await writeFile(
      home.configPath,
      JSON.stringify({
        mcpServers: { codebook: USER_SERVER },
        projects: {
          [realHome]: {
            mcpServers: { codebook: { ...USER_SERVER, args: ['/mine'] } },
          },
        },
      }),
    )
    // Act
    const entry = await readClaudeMcpEntry(linkedHome, SET_UP_COMMAND)
    // Assert
    assert.equal(entry, 'other')
  },
)
