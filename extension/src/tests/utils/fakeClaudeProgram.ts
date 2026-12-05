import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { CLAUDE_SETUP_CHECK_ENV } from '../../constants'
import { systemErrorCode } from '../../utils/systemErrorCode'

/** The scope line `claude mcp get` prints for an entry in the user scope. */
export const USER_SCOPE = 'User config (available in all your projects)'

/** The scope line `claude mcp get` prints for an entry in the local scope of a folder. */
export const LOCAL_SCOPE = 'Local config (private to you in this project)'

/** The `CLAUDE_CONFIG_DIR` the process had when this file loaded, so a test that sets it always restores the same value, whatever order its fixtures end in. */
const ORIGINAL_CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR

/** One MCP server as Claude Code keeps it in `.claude.json`. */
export interface FakeClaudeServer {
  type?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
}

/**
 * Builds a stdio MCP server in the shape `claude mcp add --scope user` writes into `.claude.json` (Claude Code 2.1.336): its `type`, its `command`, its `args` as a list and an `env` that is empty unless the learner gave variables.
 * @param command - The program the server runs.
 * @param args - Its arguments, one list element each.
 * @param env - Its environment variables; none by default.
 * @returns The server's JSON value.
 * @example stdioServer('/usr/bin/node', ['/a', '/b']) // => { type: 'stdio', command: '/usr/bin/node', args: ['/a', '/b'], env: {} }
 */
export const stdioServer = (
  command: string,
  args: string[],
  env: Record<string, string> = {},
): FakeClaudeServer => ({ type: 'stdio', command, args, env })

/**
 * Reads a file the stand-in may not have written yet, so a test tells a file that does not exist from a file it cannot observe.
 * Called by {@link readFakeClaudeConfig} and {@link readFakeClaudeCalls}; a read error that is no `ENOENT` (a permission, a folder at the path) stops the test instead of reading as empty, because an unobservable log would pass a "no command ran" assertion and an unreadable state would let a merge drop the servers it holds.
 * @param path - The file to read.
 * @param whenMissing - The text that stands for a file that does not exist.
 * @returns The file's text, or `whenMissing` when the file does not exist.
 * @throws Every read error that is not `ENOENT`.
 * @example await readTextWhenPresent(fake.log, '') // => '' before the stand-in ran
 */
async function readTextWhenPresent(
  path: string,
  whenMissing: string,
): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    // Only a file that was never written reads as empty; any other failure goes on to the test.
    if (systemErrorCode(error) === 'ENOENT') return whenMissing
    throw error
  }
}

/**
 * Reads the stand-in's state, which is Claude Code's own file (`.claude.json`) in its shape: user-scope servers under `mcpServers`, local-scope servers under `projects.<folder>.mcpServers`, and any other key (the switches of {@link writeFakeClaude} too).
 * @param state - The path of the file ({@link writeFakeClaude}'s `state`).
 * @returns The parsed file; an empty object when the stand-in never wrote it.
 * @throws The read error when the file exists but cannot be read, so {@link mergeIntoFakeClaudeConfig} never rewrites a state it did not see.
 * @example await readFakeClaudeConfig(fake.state) // => { mcpServers: { codebook: { type: 'stdio', command: '/usr/bin/node', args: [], env: {} } } }
 */
export async function readFakeClaudeConfig(
  state: string,
): Promise<Record<string, unknown>> {
  return JSON.parse(await readTextWhenPresent(state, '{}'))
}

/** One command the stand-in logged: its verb, its working folder and whether it carried the setup-check variable. */
export interface FakeClaudeCall {
  verb: string
  cwd: string
  isSetupCheck: boolean
}

/**
 * Reads the stand-in's call log, which holds one line for every command the program ran.
 * @param log - The path of the call log ({@link writeFakeClaude}'s `log`).
 * @returns The calls in the order they ran; none when the stand-in never ran.
 * @throws The read error when the log exists but cannot be read, so an unobservable log never passes as "no command ran".
 * @example await readFakeClaudeCalls(fake.log) // => [{ verb: 'add', cwd: '/work', isSetupCheck: true }]
 */
export async function readFakeClaudeCalls(
  log: string,
): Promise<FakeClaudeCall[]> {
  return (await readTextWhenPresent(log, ''))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

/**
 * Reads the verbs of the stand-in's call log, in the order of the calls.
 * @param log - The path of the call log ({@link writeFakeClaude}'s `log`).
 * @returns The verbs; none when the stand-in never ran.
 * @example await readFakeClaudeVerbs(fake.log) // => ['add', 'get']
 */
export async function readFakeClaudeVerbs(log: string): Promise<string[]> {
  return (await readFakeClaudeCalls(log)).map((call) => call.verb)
}

/**
 * Replaces the stand-in's state with the given file content, the way a learner's own `.claude.json` stands before Codebook's setup runs.
 * @param state - The path of the file ({@link writeFakeClaude}'s `state`).
 * @param config - The whole content of `.claude.json`.
 * @example await writeFakeClaudeConfig(fake.state, { mcpServers: { codebook: stdioServer('/bin/own', []) } })
 */
export async function writeFakeClaudeConfig(
  state: string,
  config: Record<string, unknown>,
): Promise<void> {
  await writeFile(state, JSON.stringify(config))
}

/**
 * Sets keys of the stand-in's state and leaves every other key as it is; used to switch a failure of {@link writeFakeClaude} on after a setup stood, or to add a server beside the entry Codebook wrote.
 * @param state - The path of the file ({@link writeFakeClaude}'s `state`).
 * @param keys - The top-level keys to set.
 * @example await mergeIntoFakeClaudeConfig(fake.state, { __failAdd: true })
 */
export async function mergeIntoFakeClaudeConfig(
  state: string,
  keys: Record<string, unknown>,
): Promise<void> {
  await writeFakeClaudeConfig(state, {
    ...(await readFakeClaudeConfig(state)),
    ...keys,
  })
}

/**
 * Reads the user-scope servers the stand-in holds, the ones `claude mcp add --scope user` wrote.
 * @param state - The path of the file ({@link writeFakeClaude}'s `state`).
 * @returns The servers by name; an empty object when there are none.
 * @example await readFakeClaudeServers(fake.state) // => { codebook: { type: 'stdio', command: '/usr/bin/node', args: ['/a', '/b'], env: {} } }
 */
export async function readFakeClaudeServers(
  state: string,
): Promise<Record<string, FakeClaudeServer>> {
  const { mcpServers } = await readFakeClaudeConfig(state)
  return typeof mcpServers === 'object' && mcpServers !== null
    ? Object.fromEntries(Object.entries(mcpServers))
    : {}
}

/**
 * Points `CLAUDE_CONFIG_DIR` at a test's temporary folder, so Codebook reads the `.claude.json` that the stand-in writes there and never the learner's own; restores the variable when the test ends.
 * Why a restore to the value of the process start: a test may call this twice (two fixtures), and the hooks of one test run in the order they were added.
 * @param context - The test context, whose `after` hook restores the variable.
 * @param directory - The folder given to {@link writeFakeClaude}; `undefined` leaves the variable unset, so Claude Code's file is the home folder's own `.claude.json`.
 * @example pointClaudeConfigAt(context, directory)
 */
export function pointClaudeConfigAt(
  context: { after: (callback: () => Promise<void>) => void },
  directory: string | undefined,
): void {
  if (directory === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = directory
  context.after(async () => {
    if (ORIGINAL_CLAUDE_CONFIG_DIR === undefined)
      delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = ORIGINAL_CLAUDE_CONFIG_DIR
  })
}

/**
 * Writes a stand-in for the `claude` program that keeps its MCP entries in Claude Code's own file: the older `.config.json` in the given folder when that file exists at the moment a command runs, else `.claude.json` there (the file Codebook reads when `CLAUDE_CONFIG_DIR` names that folder, see {@link pointClaudeConfigAt}; Claude Code uses `.config.json` in place of `.claude.json` the same way, so the stand-in and Codebook agree on the file), and prints what the real `claude mcp get/add/remove` printed (Claude Code 2.1.336): every failure on stderr with exit code 1.
 * `add --scope user` writes `mcpServers.<name>` as `{ type: 'stdio', command, args, env: {} }` and leaves every other key of the file as it was. `get` and `remove` stay in the stand-in so a test can show that Codebook never runs them (a `remove` that ran would delete the entry and show in the log); `get`: it prints the entry as a block of labelled lines (the `Args:` line holds the arguments joined by one space, as the real command prints them, and `Environment:` is followed by one `    NAME=value` line per variable), the local scope of the project of its working folder before the user scope (a local server of another project is never shown), and starts nothing.
 * Every call is logged with its verb, its working folder and whether it carried the setup-check variable, so a test can check what ran, where and how.
 * `add` and `remove` refuse a call without `--scope user`. A top-level key in the state file switches a failure on: `__failAdd` (exit 2, nothing written), `__addThenFail` (the entry is written, then exit 2), `__garbleConfigAfterAdd` (with `__addThenFail`: the file is left holding text that is no JSON, as a killed process can leave it), `__rewriteByRename` (every write goes to a temporary file that is renamed over the state file, or over the file a link at its path leads to, so the file has a new inode after each command and a link stays a link).
 * @param directory - A private temporary folder that holds its state (`.claude.json`, or `.config.json` once a test writes one) and its log.
 * @param program - Where the program file is written; `directory/claude` by default.
 * @returns The program path, the paths of its state (`.claude.json`; `olderState` is the `.config.json` that takes its place once it exists) and log files, and the folder that holds the state, which is the value of `CLAUDE_CONFIG_DIR` Codebook needs.
 * @example const fake = await writeFakeClaude(directory) // fake.program is an executable file
 */
export async function writeFakeClaude(
  directory: string,
  program = join(directory, 'claude'),
) {
  const state = join(directory, '.claude.json'),
    olderState = join(directory, '.config.json'),
    log = join(directory, 'calls.log')
  await writeFile(
    program,
    `#!${process.execPath}
const fs = require('node:fs')
// Claude Code uses the older .config.json in place of .claude.json whenever it exists.
const olderState = ${JSON.stringify(olderState)}
const state = fs.existsSync(olderState) ? olderState : ${JSON.stringify(state)}
const userScope = ${JSON.stringify(USER_SCOPE)}
const localScope = ${JSON.stringify(LOCAL_SCOPE)}
// The call is logged before the file is read: an add that left the file half written must not hide that a later command ran.
const [, , , verb, ...rest] = process.argv
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ verb, cwd: process.cwd(), isSetupCheck: process.env.${CLAUDE_SETUP_CHECK_ENV} === '1' }) + '\\n')
const config = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : {}
config.mcpServers ??= {}
const servers = config.mcpServers
// The real program rewrites its file through a temporary file that it renames over the path: the file then has a new inode. Behind a link (a dotfiles manager's) it renames over the link's target (Claude Code 2.1.336), so the link and the target's path stay and only the inode changes.
const save = () => {
  if (!config.__rewriteByRename) return fs.writeFileSync(state, JSON.stringify(config))
  let destination = state
  try { destination = fs.realpathSync(state) } catch {}
  const temporary = destination + '.tmp'
  fs.writeFileSync(temporary, JSON.stringify(config))
  fs.renameSync(temporary, destination)
}
if (verb === 'get') {
  // The local scope belongs to the project of the working folder only; without a match the user scope answers.
  const localEntry = config.projects?.[process.cwd()]?.mcpServers?.[rest[0]]
  const entry = localEntry ?? servers[rest[0]]
  const scope = localEntry ? localScope : userScope
  if (!entry) {
    process.stderr.write('No MCP server named "' + rest[0] + '". Configured servers: claude.ai Claude Docs\\n')
    process.exit(1)
  }
  const environment = Object.entries(entry.env ?? {}).map(([name, value]) => '\\n    ' + name + '=' + value).join('')
  process.stdout.write(rest[0] + ':\\n  Scope: ' + scope + '\\n  Status: ✘ Failed to connect\\n  Issue: CONNECTION_CLOSED\\n  Type: stdio\\n  Command: ' + (entry.command ?? '') + '\\n  Args: ' + (entry.args ?? []).join(' ') + '\\n  Environment:' + environment + '\\n\\nTo remove this server, run: claude mcp remove ' + rest[0] + ' -s user\\n')
} else if (verb === 'add') {
  // The real command adds to the local scope unless told otherwise: a call without the user scope would write the wrong file.
  if (rest[0] !== '--scope' || rest[1] !== 'user') {
    process.stderr.write('fake claude: add without --scope user\\n')
    process.exit(4)
  }
  const name = rest[2]
  const [command, ...args] = rest.slice(rest.indexOf('--') + 1)
  if (config.__failAdd) {
    process.stderr.write('boom with a secret detail\\n')
    process.exit(2)
  }
  if (config.__addThenFail) {
    // The real command can write the entry and still fail afterwards (a killed process, a failed second file).
    servers[name] = { type: 'stdio', command, args, env: {} }
    save()
    // A killed process can leave the file half written.
    if (config.__garbleConfigAfterAdd) fs.writeFileSync(state, '{ "mcpServers": ')
    process.stderr.write('boom after the write\\n')
    process.exit(2)
  }
  if (servers[name]) {
    process.stderr.write('MCP server ' + name + ' already exists in user config\\n')
    process.exit(1)
  }
  servers[name] = { type: 'stdio', command, args, env: {} }
  save()
  process.stdout.write('Added stdio MCP server ' + name + ' to user config\\n')
} else if (verb === 'remove') {
  if (rest[1] !== '--scope' || rest[2] !== 'user') {
    process.stderr.write('fake claude: remove without --scope user\\n')
    process.exit(4)
  }
  if (!servers[rest[0]]) {
    process.stderr.write('No MCP server named "' + rest[0] + '" in user scope\\n')
    process.exit(1)
  }
  delete servers[rest[0]]
  save()
  process.stdout.write('Removed MCP server ' + rest[0] + ' from user config\\n')
} else process.exit(3)
`,
  )
  await chmod(program, 0o755)
  return { program, state, olderState, log, configDirectory: directory }
}
