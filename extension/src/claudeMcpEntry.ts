import { execFile } from 'node:child_process'
import {
  access,
  constants as fileModes,
  mkdir,
  readdir,
  readlink,
  realpath,
  rm,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { z } from 'zod'

import { claudeMcpFolder } from './claudeMcpLauncher'
import {
  BYTES_PER_MIB,
  CLAUDE_CLI_TIMEOUT_MS,
  CLAUDE_CONFIG_LINK_HOPS_MAX,
  CLAUDE_MANAGED_FILE_MAX_BYTES,
  CLAUDE_MCP_RECORD_LIMIT_BYTES,
  CLAUDE_MCP_SERVER_NAME,
  CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES,
  CLAUDE_SETUP_CHECK_ENV,
  CLAUDE_USER_CONFIG_MAX_BYTES,
  claudeManagedExclusiveSentence,
  PRIVATE_DIRECTORY_MODE,
} from './constants'
import { atomicPrivateBytes } from './utils/atomicPrivateBytes'
import {
  readLinkedFileWithinLimit,
  refusalOfFailure,
  type LinkedFileRefusal,
} from './utils/readLinkedFileWithinLimit'
import { readRegularFileWithinLimit } from './utils/readRegularFileWithinLimit'
import { systemErrorCode } from './utils/systemErrorCode'

const executeFile = promisify(execFile)

/** The fields of the error `execFile` throws when a command exits non-zero, was killed or never started. */
const execFailureSchema = z.object({
  code: z.unknown(),
  killed: z.boolean().optional(),
  stdout: z.string().default(''),
  stderr: z.string().default(''),
})

/** The command and arguments of a stdio MCP entry, as Codebook asks Claude Code to run it. */
export interface ClaudeMcpEntrySpec {
  command: string
  args: string[]
}

/** What the record of the entry Codebook added holds: the entry, and the Claude Code configuration file it was added to (`configPath` as Codebook spelled it, `configTarget` with every link resolved). Both file fields are absent in a record written before they existed: that record never proves that Codebook added an entry ({@link isRecordedEntry}), because it cannot say which file it was written for; it only lets Codebook clear a record whose entry is gone from the one file it could mean ({@link receiptNamesConfig}). */
export interface ClaudeMcpReceipt extends ClaudeMcpEntrySpec {
  configPath?: string
  configTarget?: string
}

/** What one look at Claude Code's MCP entries found: the entry named codebook, the configuration file it was read from, and the `managed-mcp.json` that takes the user scope out of use. */
interface ClaudeMcpInspection {
  entry: ClaudeMcpEntrySpec | 'missing' | 'other'
  config: ClaudeConfigIdentity
  /** The path of a readable `managed-mcp.json` that stands while no managed file and no other scope declares `codebook`: Claude Code then loads no user-scope server at all (the entry above stays as the file holds it). `undefined` when no such file stands. */
  exclusiveManagedFile: string | undefined
}

/**
 * What {@link ensureClaudeMcpEntry} did.
 * - `added`: no entry stood, and Codebook added its own.
 * - `replaced`: an entry Codebook added earlier, for another Node or storage, was replaced.
 * - `current`: the entry already was the one wanted; a record that names it stays, and no record is written (when none named it, the learner added or changed the entry, and it stays the learner's; a record of another entry in the file in effect is deleted, because it names an entry that is gone, while a record of another file stays, because its entry may stand there). It is also the answer after a `claude mcp add` that exited non-zero and left an equal entry: that entry is present, and no record claims it.
 */
type ClaudeMcpEntryChange = 'added' | 'replaced' | 'current'

/** How {@link removeClaudeMcpEntry} ended: `removed` Codebook's entry (a record whose entry is already gone is cleared too), or `not-installed` when no entry and no record existed. */
export type ClaudeMcpEntryRemoval = 'removed' | 'not-installed'

/**
 * The file in Codebook's private storage that records the entry Codebook added to Claude Code.
 * @param storageRoot - Codebook's private storage.
 * @returns The record's path.
 * @example claudeEntryReceiptPath('/storage') // => '/storage/claude-mcp/entry.json'
 */
export const claudeEntryReceiptPath = (storageRoot: string): string =>
  join(claudeMcpFolder(storageRoot), 'entry.json')

/**
 * Quotes one argument for the manual command a refusal shows, so a path with a space or a shell character still pastes into a POSIX shell.
 * @param value - One argument of the entry.
 * @returns The value, in single quotes when it holds anything but letters, digits and `_@%+=:,./-`.
 * @example shellWord("/Library/Application Support/agent") // => "'/Library/Application Support/agent'"
 */
const shellWord = (value: string): string =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`

/**
 * The command a learner can run by hand when Codebook cannot run `claude mcp add` itself.
 * @param spec - The entry Codebook wanted to add.
 * @returns The full `claude mcp add` command line.
 * @example manualAddCommand({ command: '/usr/bin/node', args: ['/ext/dist/claudeMcpBridge.js', '/private/agent'] }) // => 'claude mcp add --scope user codebook -- /usr/bin/node /ext/dist/claudeMcpBridge.js /private/agent'
 */
export const manualAddCommand = (spec: ClaudeMcpEntrySpec): string =>
  `claude mcp add --scope user ${CLAUDE_MCP_SERVER_NAME} -- ${[spec.command, ...spec.args].map(shellWord).join(' ')}`

/** What the learner reads when no Claude Code program could be found; the exact manual command, in backticks and followed by more text, makes the setup finishable by hand. */
export const claudeProgramMissingSentence = (
  spec: ClaudeMcpEntrySpec,
): string =>
  `Codebook placed its skill but could not find the Claude Code program: it is not inside the Claude Code extension and no claude command is on PATH. Update the Claude Code extension, or add Codebook's MCP server yourself with \`${manualAddCommand(spec)}\` in a terminal.`

/** What the learner reads when a server named codebook exists that Codebook did not add, changed after it added it (an environment variable or any other field too), that lives outside the user scope or that stands in another Claude Code configuration file than the one Codebook added it to; Codebook keeps it. */
export const CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE = `A Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} already exists that Codebook did not add (or that was changed after it did, that lives outside the user scope, or that stands in another Claude Code configuration file than the one Codebook added it to), so Codebook keeps it. To let Codebook set it up, remove that server yourself with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} (in its own scope), then run Codebook: Set Up AI Chat again.`

/** What the learner reads when Remove Managed Claude Code Setup meets a server that Codebook does not own; Codebook keeps it. */
export const CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE = `Codebook keeps the Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME}: it did not add it, it was changed after Codebook added it, it lives outside the user scope, or it stands in another Claude Code configuration file than the one Codebook added it to. Remove it yourself with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} (in its own scope) if you want it gone.`

/** What the learner reads when one claude mcp command failed; the command's own output is left out on purpose. */
const cliFailedSentence = (verb: string): string =>
  `Codebook could not run claude mcp ${verb} for Claude Code. Run that command yourself to see why, then run Codebook: Set Up AI Chat again.`

/** The title of the setup command, which the refusal names when the setup (also after its failed `claude mcp add`) could not read Claude Code's configuration file. */
const SET_UP_COMMAND_TITLE = 'Codebook: Set Up AI Chat'

/** The title of the removal command, which the refusal names when the removal could not read Claude Code's configuration file. */
const REMOVE_COMMAND_TITLE = 'Codebook: Remove Managed Claude Code Setup'

/** The command a refusal tells the learner to run again: the one that ended with it. */
type RetryCommandTitle =
  typeof SET_UP_COMMAND_TITLE | typeof REMOVE_COMMAND_TITLE

/** What the learner reads when Remove Managed Claude Code Setup meets a `codebook` server that equals Codebook's record, but the record names no configuration file (an earlier Codebook wrote it, so nothing shows that Codebook and not the learner added this server); Codebook keeps the server, the record and the launcher. */
const CLAUDE_MCP_ENTRY_UNPROVEN_REMOVAL_SENTENCE = `Codebook keeps the Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME}, its record and its launcher: the record was written by an earlier version and names no configuration file, so Codebook cannot tell whether it added this server or you did; to take the server away, run claude mcp remove ${CLAUDE_MCP_SERVER_NAME} --scope user yourself.`

/**
 * Words the refusal of a removal whose record names another configuration file than the one Claude Code uses now: nothing stands in the file in effect, but the entry may still stand in the recorded one, so Codebook neither clears the record nor lets the launcher go.
 * Called by {@link removeClaudeMcpEntry}.
 * @param recordedPath - The configuration file the record names (for a record that names none, the one file it could mean).
 * @param activePath - The configuration file Claude Code uses now.
 * @returns The sentence, which names the file that must be in effect for the removal.
 * @example otherFileSentence('/home/me/.claude.json', '/home/me/.claude/.config.json') // => 'Codebook added its Claude Code MCP server named codebook to /home/me/.claude.json, but Claude Code uses /home/me/.claude/.config.json now …'
 */
const otherFileSentence = (recordedPath: string, activePath: string): string =>
  `Codebook added its Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} to ${recordedPath}, but Claude Code uses ${activePath} now, where no such server stands, so Codebook cannot tell whether it still stands and keeps its record and its launcher: make ${recordedPath} the configuration file Claude Code uses (point CLAUDE_CONFIG_DIR back at its folder, or move the other file aside) and run ${REMOVE_COMMAND_TITLE} again, or run claude mcp remove ${CLAUDE_MCP_SERVER_NAME} --scope user yourself.`

/** What the read of Claude Code's configuration file says about the file when it gives no answer, each as the end of "its configuration file <path> …": one clause for the one case that happened. */
const CONFIG_FILE_NO_READ_RIGHT_CLAUSE = 'is not readable by your account'
const CONFIG_FILE_NOT_REGULAR_CLAUSE = 'is not a regular file'
const CONFIG_FILE_NOT_JSON_CLAUSE = 'is not JSON'
const CONFIG_FILE_WRONG_SHAPE_CLAUSE =
  "is not shaped like Claude Code's configuration"
const CONFIG_FILE_FAILED_READ_CLAUSE = 'could not be read'
const CONFIG_FILE_CHANGED_CLAUSE =
  'was replaced, or linked to another file, while Codebook worked on it'

/** What the learner does after a refusal: `fix-or-move` suits a file that can be repaired or put aside, `leave-in-place` the one file whose move costs the learner the Claude Code sign-in, `run-again` a file that was fine and only changed under Codebook's hands. */
type ConfigRemedy = 'fix-or-move' | 'leave-in-place' | 'run-again'

/**
 * Words what the learner does after a refusal, as the sentence that ends it.
 * Called by {@link unreadableConfigError}. A move of `.claude.json` signs the learner out of Claude Code and drops its per-project state, so the one refusal about that file's size never tells the learner to move it.
 * @param remedy - Which way out the refusal names.
 * @param retryCommand - The command that ended with the refusal, which the learner runs again.
 * @returns The closing sentence.
 * @example remedyWords('run-again', 'Codebook: Set Up AI Chat') // => 'Run Codebook: Set Up AI Chat again.'
 */
function remedyWords(
  remedy: ConfigRemedy,
  retryCommand: RetryCommandTitle,
): string {
  if (remedy === 'run-again') return `Run ${retryCommand} again.`
  if (remedy === 'leave-in-place')
    return `Do not move it: Claude Code keeps your sign-in and its per-project state in that file, and a moved file signs you out. Make it smaller (its per-project history is what grows it), then run ${retryCommand} again.`
  return `Fix or move that file, then run ${retryCommand} again.`
}

/**
 * Words the refusal for a Claude Code configuration file that gives no answer: Codebook cannot tell whether Claude Code holds a server named codebook, at the start of a setup or a removal (the entry and the file stay as they are) and after a failed `claude mcp add` (the entry may or may not stand, so Codebook keeps its record of it and a second setup settles it). The same sentence refuses a `.mcp.json` of the home folder and a managed file of an organization that give no answer.
 * Called by {@link readClaudeMcpEntry} and the reads under it, which know the file and the case that happened; the remedy is one that can work ({@link remedyWords}).
 * @param path - The file as Codebook spells it (a link is named, not its target).
 * @param clause - The one case that happened: one of the `CONFIG_FILE_…_CLAUSE` texts, or the clause of {@link refusalWords}.
 * @param retryCommand - The command that ended with this refusal, which the learner runs again.
 * @param remedy - The way out the sentence names; `fix-or-move` unless the file must not be moved or only changed meanwhile.
 * @returns The error whose message is the sentence the learner reads.
 * @example unreadableConfigError('/home/me/.claude.json', 'is not JSON', 'Codebook: Set Up AI Chat').message // => "Codebook could not tell whether Claude Code has a server named codebook: its configuration file /home/me/.claude.json is not JSON. Fix or move that file, then run Codebook: Set Up AI Chat again."
 */
const unreadableConfigError = (
  path: string,
  clause: string,
  retryCommand: RetryCommandTitle,
  remedy: ConfigRemedy = 'fix-or-move',
): Error =>
  new Error(
    `Codebook could not tell whether Claude Code has a server named ${CLAUDE_MCP_SERVER_NAME}: its configuration file ${path} ${clause}. ${remedyWords(remedy, retryCommand)}`,
  )

/** The size limit and the remedy of one kind of JSON file that Codebook reads of Claude Code. */
interface JsonFileKind {
  limitBytes: number
  tooLargeRemedy: ConfigRemedy
}

/** Claude Code's own configuration file: large because it keeps per-project history, and never to be moved (the sign-in lives in it). */
const CLAUDE_CONFIG_KIND: JsonFileKind = {
  limitBytes: CLAUDE_USER_CONFIG_MAX_BYTES,
  tooLargeRemedy: 'leave-in-place',
}

/** A `.mcp.json` of the home folder, which holds a few servers. */
const HOME_MCP_FILE_KIND: JsonFileKind = {
  limitBytes: CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES,
  tooLargeRemedy: 'fix-or-move',
}

/** A managed file of an organization (`managed-mcp.json`, `managed-settings.json`, a file of `managed-settings.d`). */
const MANAGED_FILE_KIND: JsonFileKind = {
  limitBytes: CLAUDE_MANAGED_FILE_MAX_BYTES,
  tooLargeRemedy: 'fix-or-move',
}

/**
 * Words why a file that exists gave no bytes, as the clause and the remedy of its refusal.
 * Called by {@link readClaudeJsonFile}.
 * @param refusal - What {@link readLinkedFileWithinLimit} found.
 * @param kind - The kind of file, which names its size limit and the remedy of a file that is too large.
 * @returns The end of "its configuration file <path> …" and the way out.
 * @example refusalWords('too-large', HOME_MCP_FILE_KIND) // => { clause: 'is larger than 1 MiB', remedy: 'fix-or-move' }
 */
function refusalWords(
  refusal: LinkedFileRefusal,
  kind: JsonFileKind,
): { clause: string; remedy: ConfigRemedy } {
  if (refusal === 'no-read-right')
    return { clause: CONFIG_FILE_NO_READ_RIGHT_CLAUSE, remedy: 'fix-or-move' }
  if (refusal === 'not-regular')
    return { clause: CONFIG_FILE_NOT_REGULAR_CLAUSE, remedy: 'fix-or-move' }
  if (refusal === 'too-large')
    return {
      clause: `is larger than ${kind.limitBytes / BYTES_PER_MIB} MiB`,
      remedy: kind.tooLargeRemedy,
    }
  return { clause: CONFIG_FILE_FAILED_READ_CLAUSE, remedy: 'fix-or-move' }
}

/**
 * Finds the Claude Code program that can manage MCP entries: the one the Claude Code extension ships, else a `claude` command on PATH.
 * Called by the Claude Code setup and its removal; the extension's own copy is preferred because it is the version of the chat the learner uses.
 * @param extensionPath - The install folder of the Claude Code extension, or `undefined` when it is not installed.
 * @param platform - The operating system; tests pass their own.
 * @returns The path of the extension's program, `claude` when PATH has one, `undefined` when neither runs.
 * @example await locateClaudeProgram('/ext/anthropic.claude-code-2.1.335-darwin-arm64') // => '/ext/anthropic.claude-code-2.1.335-darwin-arm64/resources/native-binary/claude'
 */
export async function locateClaudeProgram(
  extensionPath: string | undefined,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  if (extensionPath) {
    const shipped = join(
      extensionPath,
      'resources',
      'native-binary',
      platform === 'win32' ? 'claude.exe' : 'claude',
    )
    const isRunnable = await access(shipped, fileModes.X_OK).then(
      () => true,
      () => false,
    )
    if (isRunnable) return shipped
  }
  // The learner's own command: only a program that answers --version counts.
  const onPath = await executeFile('claude', ['--version'], {
    timeout: CLAUDE_CLI_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    windowsHide: true,
  }).then(
    () => true,
    () => false,
  )
  return onPath ? 'claude' : undefined
}

/**
 * Runs one `claude mcp` command from the home folder, so a project's own `.mcp.json` is never read or written.
 * Called by {@link addRecordedEntry} for `add` and by {@link removeOwnedEntry} for `remove`; the entry is never read through a command ({@link readClaudeMcpEntry} reads Claude Code's configuration file), because `claude mcp get` and `claude mcp list` start every server they show.
 * Every call carries {@link CLAUDE_SETUP_CHECK_ENV}: the bridge that sees this variable ends at once instead of waiting 15 seconds for a window it cannot name, should Claude Code start the entry's server as a health check.
 * @param program - The Claude Code program ({@link locateClaudeProgram}).
 * @param args - The arguments after `claude mcp`.
 * @param homeRoot - The folder the command runs in.
 * @returns The command's stdout and stderr, also when it exited non-zero (`claude mcp remove` of a missing server does).
 * @throws A fixed sentence naming the verb, when the command could not start or timed out.
 * @example await runClaudeMcp('claude', ['remove', 'codebook', '--scope', 'user'], '/home/me') // => { output: 'Removed MCP server codebook from user config', failed: false }
 */
async function runClaudeMcp(
  program: string,
  args: string[],
  homeRoot: string,
): Promise<{ output: string; failed: boolean }> {
  try {
    const { stdout, stderr } = await executeFile(program, ['mcp', ...args], {
      cwd: homeRoot,
      timeout: CLAUDE_CLI_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      windowsHide: true,
      env: { ...process.env, [CLAUDE_SETUP_CHECK_ENV]: '1' },
    })
    return { output: `${stdout}\n${stderr}`, failed: false }
  } catch (error) {
    const result = execFailureSchema.safeParse(error)
    // A command that ran and exited non-zero still answered; one that never started or was killed did not.
    if (
      !result.success ||
      typeof result.data.code !== 'number' ||
      result.data.killed
    )
      throw new Error(cliFailedSentence(args[0] ?? ''))
    return {
      output: `${result.data.stdout}\n${result.data.stderr}`,
      failed: true,
    }
  }
}

/** The parts of Claude Code's configuration file (`.claude.json`) that hold MCP servers: the user scope under the top-level `mcpServers` and the local scope of each folder under `projects.<folder>.mcpServers` (Claude Code's MCP documentation, "Find your configuration on disk"). A key that is present and no object makes the file unreadable here; every other key is left alone. */
const claudeConfigSchema = z.object({
  mcpServers: z.record(z.string(), z.unknown()).optional(),
  projects: z.record(z.string(), z.unknown()).optional(),
})

/** A JSON object of any keys: the top level of a `.mcp.json` or a managed file, and the table of servers in it. A list, a text or a number is no such object. */
const jsonObjectSchema = z.record(z.string(), z.unknown())

/** One folder's entry of `projects` in Claude Code's configuration file; only its local-scope servers matter here. */
const claudeProjectSchema = z.object({
  mcpServers: z.record(z.string(), z.unknown()).optional(),
})

/** The user-scope server named codebook when it is a stdio server Codebook could have added: `type` is absent or `stdio`, `command` is a string, `args` is absent or a list of strings, and `env` is absent or an object (an object with a key is checked after the parse). Strict: a key other than these four (`alwaysLoad`, `headers`, …) is a learner's edit, and a server that carries one is not Codebook's shape, so no setup replaces it and no removal deletes it. `claude mcp add --scope user` writes exactly `type`, `command`, `args` and `env` (Claude Code 2.1.336). */
const claudeUserServerSchema = z.strictObject({
  type: z.literal('stdio').optional(),
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.unknown()).optional(),
})

/** What the look at Claude Code's configuration file found: whether the home folder's local scope holds a server named codebook, and the user-scope servers by name. */
interface ClaudeConfigServers {
  hasLocalEntry: boolean
  userServers: Record<string, unknown>
}

/** The two files Claude Code can keep its configuration in for a run in the home folder: the older name and the current one. */
interface ClaudeConfigPaths {
  olderPath: string
  currentPath: string
}

/** Which configuration file is in effect, and what shows that it is still that file: `path` as Codebook spells it, `target` with every link resolved (for a file that does not exist yet, the real path of its folder plus its name), and `fileId` (device and inode number) of the file that was read, `undefined` when no file stands. */
interface ClaudeConfigIdentity {
  path: string
  target: string
  fileId: string | undefined
}

/** One JSON file of Claude Code after it was read: where it is, which file it is and its parsed JSON, whose shape is not checked yet. */
interface ClaudeJsonFile {
  path: string
  target: string
  fileId: string
  json: unknown
}

/** The configuration file Claude Code uses, after it was read: its identity and its parsed JSON (an empty object when no file exists). */
interface ClaudeConfigFile {
  identity: ClaudeConfigIdentity
  json: unknown
}

/**
 * The paths of the files Claude Code can keep its configuration in, as the `claude` program resolves them for a run in the home folder (Claude Code's "Two Claude Code config files exist" help): `.config.json` in the configuration folder, an older name that Claude Code uses in place of `.claude.json` whenever that file exists, and `.claude.json` in the folder `CLAUDE_CONFIG_DIR` names (the environment Codebook gives the program is its own), else in the home folder. The configuration folder is `CLAUDE_CONFIG_DIR` when that variable is set, else `.claude` in the home folder.
 * Called by {@link readClaudeConfig}.
 * @param homeRoot - The home folder, which is also the working folder of the claude commands; a relative `CLAUDE_CONFIG_DIR` is taken from it.
 * @returns The older and the current path.
 * @example claudeConfigPaths('/home/me') // => { olderPath: '/home/me/.claude/.config.json', currentPath: '/home/me/.claude.json' } (with CLAUDE_CONFIG_DIR unset)
 */
function claudeConfigPaths(homeRoot: string): ClaudeConfigPaths {
  const configFolder = process.env.CLAUDE_CONFIG_DIR
  const namedFolder = configFolder ? resolve(homeRoot, configFolder) : undefined
  return {
    olderPath: join(namedFolder ?? join(homeRoot, '.claude'), '.config.json'),
    currentPath: join(namedFolder ?? homeRoot, '.claude.json'),
  }
}

/**
 * Reads one JSON file of Claude Code through a link at its path, as the file {@link readLinkedFileWithinLimit} found: the resolved path is opened once and refuses a link swapped in after the resolution. Codebook writes nothing there, so a dotfiles link is read, never replaced.
 * Called for Claude Code's configuration file ({@link readClaudeConfig}), the home folder's `.mcp.json` and the managed files ({@link declarationInJsonFile}). Every way the file gives no answer (a folder, a pipe, no read right, a size over the limit, an empty file, text that is no JSON, a file that vanished after its resolution) is a refusal.
 * @param path - The file's path as Codebook spells it.
 * @param kind - The size limit and the remedy of a file that is too large.
 * @param retryCommand - The command a refusal names.
 * @param mayBeAbsent - `true` when nothing at the path is no failure (the answer is `undefined`); `false` when the caller saw the file stand a moment ago, so its absence is a change under Codebook's hands and refuses.
 * @returns The path, its resolved path, the identity of the opened file and its parsed JSON (its shape is not checked here), or `undefined` for a path with nothing behind it when `mayBeAbsent` is `true`.
 * @throws The refusal of {@link unreadableConfigError}, worded for the case that happened.
 * @example await readClaudeJsonFile('/home/me/.claude.json', CLAUDE_CONFIG_KIND, 'Codebook: Set Up AI Chat', true) // => { path: '/home/me/.claude.json', target: '/data/dotfiles/claude.json', fileId: '16777230:9786241', json: { mcpServers: {} } }
 */
async function readClaudeJsonFile(
  path: string,
  kind: JsonFileKind,
  retryCommand: RetryCommandTitle,
  mayBeAbsent: boolean,
): Promise<ClaudeJsonFile | undefined> {
  const read = await readLinkedFileWithinLimit(path, kind.limitBytes)
  if (read.status === 'absent') {
    if (mayBeAbsent) return undefined
    throw unreadableConfigError(
      path,
      CONFIG_FILE_CHANGED_CLAUSE,
      retryCommand,
      'run-again',
    )
  }
  if (read.status === 'refused') {
    const { clause, remedy } = refusalWords(read.refusal, kind)
    throw unreadableConfigError(path, clause, retryCommand, remedy)
  }
  try {
    return {
      path,
      target: read.target,
      fileId: read.fileId,
      json: JSON.parse(read.bytes.toString('utf8')),
    }
  } catch {
    throw unreadableConfigError(path, CONFIG_FILE_NOT_JSON_CLAUSE, retryCommand)
  }
}

/**
 * Tells whether a path exists the way Claude Code asks (`existsSync`): through links, and any failure (a missing parent, a link loop, no right to look) reads as "not there".
 * Called by {@link readClaudeConfig} to choose between the two names of the configuration file as Claude Code does.
 * @param path - The path to look at.
 * @returns `true` when the path can be reached, else `false`.
 * @example await pathExists('/home/me/.claude/.config.json') // => false for a `.claude` that is a file
 */
const pathExists = (path: string): Promise<boolean> =>
  access(path, fileModes.F_OK).then(
    () => true,
    () => false,
  )

/**
 * The real path of a file that does not exist: where it will stand once Claude Code creates it, so a record can name it before it exists.
 * Called by {@link readClaudeConfig} for a configuration file that is not there. A path that is a dotfiles link to a file that is not created yet leads Claude Code's write to the link's own target, so the links are followed (a relative link from the real folder that holds it, as the system does) up to {@link CLAUDE_CONFIG_LINK_HOPS_MAX}; the real path of the last folder plus its name is the answer.
 * @param path - A path with nothing behind it, or a link to nothing.
 * @param hopsLeft - How many more links may be followed; the callers leave the limit.
 * @returns The path with the links of its folders resolved and a dangling link followed to its end; the path as given when its folder cannot be resolved either; the last path reached when the chain of links is longer than the limit or loops.
 * @example await absentTarget('/tmp/home/.claude.json') // => '/private/tmp/home/.claude.json' on macOS
 * @example await absentTarget('/home/me/.claude.json') // => '/data/dotfiles/claude.json' when .claude.json is a link to /data/dotfiles/claude.json that does not exist yet
 */
async function absentTarget(
  path: string,
  hopsLeft = CLAUDE_CONFIG_LINK_HOPS_MAX,
): Promise<string> {
  const folder = await realpath(dirname(path)).catch(() => dirname(path))
  const here = join(folder, basename(path))
  const link = await readlink(here).catch(() => undefined)
  // Nothing links further, or the chain is too long (or loops): the file is taken to stand here.
  if (link === undefined || hopsLeft === 0) return here
  return absentTarget(resolve(folder, link), hopsLeft - 1)
}

/**
 * Reads the configuration file Claude Code uses: `.config.json` of the configuration folder when it exists, else `.claude.json`.
 * Called by {@link inspectClaudeMcp}. Claude Code picks the older `.config.json` by whether it exists (`existsSync`, so any failure to reach it means "not there") and then uses it in place of `.claude.json`, so what the other file holds is not in effect. Once that file is chosen, a failure to read it is no answer and never falls back to `.claude.json`, which would judge the entry by a file Claude Code does not use; so does a file that vanishes after it was chosen.
 * @param homeRoot - The home folder.
 * @param retryCommand - The command a refusal names.
 * @returns The active file with its parsed JSON and its identity; an empty object at the current path when neither file exists, because Claude Code then holds no server of any scope.
 * @throws The refusal of {@link unreadableConfigError} for a chosen file that gives no answer.
 * @example await readClaudeConfig('/home/me', 'Codebook: Set Up AI Chat') // => { identity: { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: undefined }, json: {} } with neither file
 */
async function readClaudeConfig(
  homeRoot: string,
  retryCommand: RetryCommandTitle,
): Promise<ClaudeConfigFile> {
  const { olderPath, currentPath } = claudeConfigPaths(homeRoot)
  // The older name wins whenever it can be reached, so the current name is not read then.
  const isOlderChosen = await pathExists(olderPath)
  const file = await readClaudeJsonFile(
    isOlderChosen ? olderPath : currentPath,
    CLAUDE_CONFIG_KIND,
    retryCommand,
    !isOlderChosen,
  )
  if (file === undefined)
    return {
      identity: {
        path: currentPath,
        target: await absentTarget(currentPath),
        fileId: undefined,
      },
      json: {},
    }
  const { json, ...identity } = file
  return { identity, json }
}

/** What a `claude mcp` command is about to act on, as the read recorded it: the configuration file (its path, its resolved path and the version of the file) and the entry in the user scope (`'missing'` when none stands). */
interface ExpectedState {
  config: ClaudeConfigIdentity
  entry: ClaudeMcpEntrySpec | 'missing'
}

/**
 * Refuses a `claude mcp add` or `remove` when what the command would change is no longer what the read looked at: the configuration file in effect is another file or another version of it (a dotfiles tool re-linked the path, a program replaced the file), or the `codebook` entry in it is not the one the read saw (someone edited it in place, with the same path and the same inode).
 * Called by {@link ensureClaudeMcpEntry}, {@link removeClaudeMcpEntry} and {@link addRecordedEntry} immediately before each command. The file is read again in full ({@link inspectClaudeMcp}), under the rules of the first read, and the entry is compared the way ownership is: command and arguments equal and no other field ({@link userEntryOf}), so a field the learner added after the read makes it another entry.
 * @param homeRoot - The home folder.
 * @param managedFolder - The folder of an organization's managed files ({@link claudeManagedFolder}).
 * @param expected - What the read recorded.
 * @param retryCommand - The command a refusal names.
 * @throws The refusal of {@link unreadableConfigError}, worded as a change, when the file in effect or the entry in it differs; the refusal of the read when the file gives no answer now.
 * @example await confirmUnchanged('/home/me', '/etc/claude-code', { config, entry: 'missing' }, 'Codebook: Set Up AI Chat')
 */
async function confirmUnchanged(
  homeRoot: string,
  managedFolder: string,
  expected: ExpectedState,
  retryCommand: RetryCommandTitle,
): Promise<void> {
  const { config: now, entry } = await inspectClaudeMcp(
    homeRoot,
    retryCommand,
    managedFolder,
  )
  const before = expected.config
  const isSameFile =
    now.path === before.path &&
    now.target === before.target &&
    now.fileId === before.fileId
  const isSameEntryNow =
    expected.entry === 'missing'
      ? entry === 'missing'
      : isSameEntry(entry, expected.entry)
  if (isSameFile && isSameEntryNow) return
  throw unreadableConfigError(
    before.path,
    CONFIG_FILE_CHANGED_CLAUSE,
    retryCommand,
    'run-again',
  )
}

/**
 * The folder where an organization deploys Claude Code's managed files on an operating system (Claude Code's "Control MCP server access for your organization": `/Library/Application Support/ClaudeCode` on macOS, `/etc/claude-code` on Linux and WSL, `C:\\Program Files\\ClaudeCode` on Windows).
 * Called by {@link readClaudeMcpEntry} and the two commands as the default of their `managedFolder`; tests pass a temporary folder.
 * @param platform - The operating system; tests pass their own.
 * @returns The folder that holds `managed-mcp.json`, `managed-settings.json` and the `managed-settings.d` folder.
 * @example claudeManagedFolder('darwin') // => '/Library/Application Support/ClaudeCode'
 */
export function claudeManagedFolder(
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode'
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode'
  return '/etc/claude-code'
}

/** What a JSON file of Claude Code says about a server named codebook: no file stands there (`absent`), the file holds one under the key (`declares`), or the file stands and holds none (`silent`). */
type ServerDeclaration = 'absent' | 'declares' | 'silent'

/**
 * Tells whether a JSON file of Claude Code declares a server named codebook under one key, and whether the file stands at all.
 * Called for the home folder's `.mcp.json` (key `mcpServers`), a managed `managed-mcp.json` (key `mcpServers`) and the managed settings (key `managedMcpServers`). The file is read through a link ({@link readClaudeJsonFile}).
 * @param path - The file's path.
 * @param serversKey - The top-level key that holds the servers by name.
 * @param kind - The size limit and the remedy of a file that is too large.
 * @param retryCommand - The command a refusal names.
 * @returns `'declares'` when the file holds `<serversKey>.codebook`; `'absent'` when no file stands there; `'silent'` when the file stands and holds no such server (also with no `serversKey` at all).
 * @throws The refusal of {@link unreadableConfigError} when the file exists and gives no answer: no read right, no regular file, too large, no JSON, a top level or a `serversKey` that is no object.
 * @example await declarationInJsonFile('/home/me/.mcp.json', 'mcpServers', HOME_MCP_FILE_KIND, 'Codebook: Set Up AI Chat') // => 'declares' for { "mcpServers": { "codebook": { "command": "node" } } }
 */
async function declarationInJsonFile(
  path: string,
  serversKey: 'mcpServers' | 'managedMcpServers',
  kind: JsonFileKind,
  retryCommand: RetryCommandTitle,
): Promise<ServerDeclaration> {
  const file = await readClaudeJsonFile(path, kind, retryCommand, true)
  if (file === undefined) return 'absent'
  const wrongShape = () =>
    unreadableConfigError(path, CONFIG_FILE_WRONG_SHAPE_CLAUSE, retryCommand)
  const top = jsonObjectSchema.safeParse(file.json)
  if (!top.success) throw wrongShape()
  // A file without the key declares nothing; a key that holds no object is a file that is not shaped like one of Claude Code's.
  if (!Object.hasOwn(top.data, serversKey)) return 'silent'
  const servers = jsonObjectSchema.safeParse(top.data[serversKey])
  if (!servers.success) throw wrongShape()
  return Object.hasOwn(servers.data, CLAUDE_MCP_SERVER_NAME)
    ? 'declares'
    : 'silent'
}

/**
 * Lists the files of a managed folder's `managed-settings.d` drop-in folder that Claude Code reads: every file whose name ends in `.json` and does not start with a dot (Claude Code's "Split a file-based policy across teams").
 * Called by {@link readManagedFolder}.
 * @param dropInFolder - The `managed-settings.d` folder.
 * @param retryCommand - The command a refusal names.
 * @returns The names of the files; none when the folder is not there.
 * @throws The refusal of {@link unreadableConfigError} when the folder exists and cannot be listed.
 * @example await dropInFileNames('/etc/claude-code/managed-settings.d', 'Codebook: Set Up AI Chat') // => ['10-telemetry.json', '20-security.json']
 */
async function dropInFileNames(
  dropInFolder: string,
  retryCommand: RetryCommandTitle,
): Promise<string[]> {
  try {
    const names = await readdir(dropInFolder)
    return names.filter(
      (name) => name.endsWith('.json') && !name.startsWith('.'),
    )
  } catch (error) {
    // A folder that is not there holds no file; any other failure to list it is no answer.
    if (systemErrorCode(error) === 'ENOENT') return []
    const { clause } = refusalWords(refusalOfFailure(error), MANAGED_FILE_KIND)
    throw unreadableConfigError(dropInFolder, clause, retryCommand)
  }
}

/** What the managed files of an organization mean for a user-scope `codebook` entry: one of them provides a server of that name (`declares-codebook`); a `managed-mcp.json` stands that provides none and so takes every user-scope server out of use (`exclusive-without-codebook`, with its path); or no managed file has any effect on the entry (`no-effect`). */
type ManagedFolderReading =
  | { kind: 'declares-codebook' }
  | { kind: 'exclusive-without-codebook'; path: string }
  | { kind: 'no-effect' }

/**
 * Reads the managed files of an organization that Claude Code applies before every other scope, and says what they mean for a user-scope `codebook` entry.
 * Called by {@link inspectClaudeMcp}. Claude Code connects a server an organization provides (`managedMcpServers` of the managed settings, or `mcpServers` of `managed-mcp.json`) in place of a user-scope server of the same name (Claude Code's "Scope hierarchy and precedence", https://code.claude.com/docs/en/mcp#scope-hierarchy-and-precedence; "Control MCP server access for your organization", https://code.claude.com/docs/en/managed-mcp). A `managed-mcp.json` also gives the organization exclusive control: while any such file stands, even `{"mcpServers": {}}`, Claude Code loads only the servers it defines plus `managedMcpServers`, and `claude mcp add` fails (https://code.claude.com/docs/en/managed-mcp, "Exclusive control with managed-mcp.json"), so a user-scope entry never loads. Read here: `managed-mcp.json`, `managed-settings.json` and the files of `managed-settings.d`, each through a link and within {@link CLAUDE_MANAGED_FILE_MAX_BYTES}. Not read: a configuration profile or registry policy, server-managed settings and gateway policy (they are no files Codebook can open), plugins and connectors, and the managed allowlist and denylist (`allowedMcpServers`, `deniedMcpServers`).
 * @param managedFolder - The folder of the managed files ({@link claudeManagedFolder}).
 * @param retryCommand - The command a refusal names.
 * @returns `declares-codebook` as soon as one file declares the server; else `exclusive-without-codebook` when a readable `managed-mcp.json` stands (whatever it holds); else `no-effect`.
 * @throws The refusal of {@link unreadableConfigError} when a managed file exists and gives no answer.
 * @example await readManagedFolder('/etc/claude-code', 'Codebook: Set Up AI Chat') // => { kind: 'no-effect' } with no managed file
 */
async function readManagedFolder(
  managedFolder: string,
  retryCommand: RetryCommandTitle,
): Promise<ManagedFolderReading> {
  const dropInFolder = join(managedFolder, 'managed-settings.d')
  const exclusivePath = join(managedFolder, 'managed-mcp.json')
  const files: Array<[string, 'mcpServers' | 'managedMcpServers']> = [
    [exclusivePath, 'mcpServers'],
    [join(managedFolder, 'managed-settings.json'), 'managedMcpServers'],
    ...(await dropInFileNames(dropInFolder, retryCommand)).map(
      (name): [string, 'managedMcpServers'] => [
        join(dropInFolder, name),
        'managedMcpServers',
      ],
    ),
  ]
  let hasExclusiveFile = false
  for (const [path, serversKey] of files) {
    const declaration = await declarationInJsonFile(
      path,
      serversKey,
      MANAGED_FILE_KIND,
      retryCommand,
    )
    if (declaration === 'declares') return { kind: 'declares-codebook' }
    // A readable managed-mcp.json that declares nothing still takes the user scope out of use.
    if (path === exclusivePath && declaration === 'silent')
      hasExclusiveFile = true
  }
  return hasExclusiveFile
    ? { kind: 'exclusive-without-codebook', path: exclusivePath }
    : { kind: 'no-effect' }
}

/**
 * Every spelling of the home folder that a `projects` key of the configuration file can have: the folder as given, and its real path.
 * Called by {@link readClaudeMcpEntry}. The `claude` program runs in the home folder and keys its local scope by the working folder it finds, which is the real path when the home folder is reached through a link.
 * @param homeRoot - The home folder as given.
 * @returns The folder, and its real path when that differs (a folder that cannot be resolved has the one spelling).
 * @example await homeFolderSpellings('/home/me') // => ['/home/me', '/data/home/me'] when /home/me is a link to /data/home/me
 */
async function homeFolderSpellings(homeRoot: string): Promise<string[]> {
  const realHome = await realpath(homeRoot).catch(() => homeRoot)
  return realHome === homeRoot ? [homeRoot] : [homeRoot, realHome]
}

/**
 * Picks the MCP servers out of Claude Code's parsed configuration: the user-scope ones, and whether the home folder's local scope names `codebook`.
 * Called by {@link readClaudeMcpEntry}. The local scope of the home folder is `projects.<home>.mcpServers`, the one a `claude` run in the home folder resolves before the user scope; the key is matched under every spelling of the home folder ({@link homeFolderSpellings}).
 * @param config - The parsed JSON of the configuration file.
 * @param homeSpellings - The spellings of the home folder, the possible keys of the local scope.
 * @returns The servers, or `undefined` when the file is not shaped like Claude Code's: the top level is no object, or `mcpServers`, `projects`, `projects.<home>` or `projects.<home>.mcpServers` is present and no object.
 * @example serversOfClaudeConfig({ mcpServers: { codebook: { command: 'node' } } }, ['/home/me']) // => { hasLocalEntry: false, userServers: { codebook: { command: 'node' } } }
 */
function serversOfClaudeConfig(
  config: unknown,
  homeSpellings: readonly string[],
): ClaudeConfigServers | undefined {
  const top = claudeConfigSchema.safeParse(config)
  if (!top.success) return undefined
  const { projects = {}, mcpServers = {} } = top.data
  let hasLocalEntry = false
  for (const homeKey of homeSpellings) {
    // A folder that Claude Code never opened has no entry of `projects`: that is no local scope, not a failure.
    if (!Object.hasOwn(projects, homeKey)) continue
    const project = claudeProjectSchema.safeParse(projects[homeKey])
    if (!project.success) return undefined
    hasLocalEntry ||= Object.hasOwn(
      project.data.mcpServers ?? {},
      CLAUDE_MCP_SERVER_NAME,
    )
  }
  return { hasLocalEntry, userServers: mcpServers }
}

/**
 * Reads the server named codebook out of the user-scope servers of the configuration file.
 * Called by {@link readClaudeMcpEntry} once no other scope holds a server of that name.
 * @param userServers - The top-level `mcpServers` of the configuration file.
 * @returns `'missing'` when no server is named codebook; `'other'` when it is not Codebook's shape (no object, a `type` other than `stdio`, no string `command`, an `args` that is no list of strings, or an `env` with any key: Codebook's entry carries none, so one with a variable is the learner's); else its command and its arguments as the list in the file (an absent `args` is the empty list).
 * @example userEntryOf({ codebook: { type: 'stdio', command: '/usr/bin/node', args: ['/a', '/b'], env: {} } }) // => { command: '/usr/bin/node', args: ['/a', '/b'] }
 */
function userEntryOf(
  userServers: Record<string, unknown>,
): ClaudeMcpEntrySpec | 'missing' | 'other' {
  if (!Object.hasOwn(userServers, CLAUDE_MCP_SERVER_NAME)) return 'missing'
  const server = claudeUserServerSchema.safeParse(
    userServers[CLAUDE_MCP_SERVER_NAME],
  )
  if (!server.success || Object.keys(server.data.env ?? {}).length > 0)
    return 'other'
  return { command: server.data.command, args: server.data.args ?? [] }
}

/**
 * Reads the entry named codebook the way Claude Code resolves it for a run in the home folder, from its configuration file as data, so no `claude` command runs and no server starts (`claude mcp get` and `claude mcp list` health-check, that is start, every server they show, a learner's own `codebook` server included).
 * Called by {@link ensureClaudeMcpEntry} and {@link removeClaudeMcpEntry} before they decide anything, and by {@link addRecordedEntry} after a failed `claude mcp add`. The first step that answers decides: the configuration file ({@link readClaudeConfig}); the local scope of the home folder, the home folder's own `.mcp.json` ({@link declarationInJsonFile}) and the managed files of an organization ({@link readManagedFolder}), all `'other'` because Claude Code uses them before the user scope; the user scope. A readable `managed-mcp.json` that declares no `codebook` leaves the entry as the user scope holds it and is returned as `exclusiveManagedFile`, because Claude Code then loads no user-scope server: the setup refuses on it, and the removal ignores it. A home `.mcp.json` or managed file that exists and cannot be read in full (no read right, no regular file, too large, no JSON) is no answer: the read refuses, so setup adds nothing beside a server it cannot see and removal deletes nothing on a guess.
 * @param homeRoot - The home folder, which is also the working folder of the claude commands.
 * @param retryCommand - The command a refusal tells the learner to run again: the setup, or the removal.
 * @param managedFolder - The folder of an organization's managed files ({@link claudeManagedFolder}).
 * @returns The entry as {@link readClaudeMcpEntry} returns it, the identity of the configuration file it was read from, and the `managed-mcp.json` that takes the user scope out of use (none when no such file stands, or when another scope or a managed file declares `codebook`, which makes the entry `'other'` already).
 * @throws The refusal of {@link unreadableConfigError}, naming the file and the case (no read right, no regular file, too large, no JSON, not shaped like Claude Code's), when a file that decides the answer cannot be read.
 * @example await inspectClaudeMcp('/home/me', 'Codebook: Set Up AI Chat', '/etc/claude-code') // => { entry: { command: '/usr/bin/node', args: [...] }, config: { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '16777230:9786241' } }
 */
async function inspectClaudeMcp(
  homeRoot: string,
  retryCommand: RetryCommandTitle,
  managedFolder: string,
): Promise<ClaudeMcpInspection> {
  const config = await readClaudeConfig(homeRoot, retryCommand)
  const servers = serversOfClaudeConfig(
    config.json,
    await homeFolderSpellings(homeRoot),
  )
  if (servers === undefined)
    throw unreadableConfigError(
      config.identity.path,
      CONFIG_FILE_WRONG_SHAPE_CLAUSE,
      retryCommand,
    )
  const isInOtherScope =
    servers.hasLocalEntry ||
    (await declarationInJsonFile(
      join(homeRoot, '.mcp.json'),
      'mcpServers',
      HOME_MCP_FILE_KIND,
      retryCommand,
    )) === 'declares'
  // The managed files are read only when no scope above them already settled the entry.
  const managed: ManagedFolderReading = isInOtherScope
    ? { kind: 'no-effect' }
    : await readManagedFolder(managedFolder, retryCommand)
  return {
    entry:
      isInOtherScope || managed.kind === 'declares-codebook'
        ? 'other'
        : userEntryOf(servers.userServers),
    config: config.identity,
    exclusiveManagedFile:
      managed.kind === 'exclusive-without-codebook' ? managed.path : undefined,
  }
}

/**
 * Reads the entry named codebook the way Claude Code resolves it for a run in the home folder, from its configuration file as data, so no `claude` command runs and no server starts (`claude mcp get` and `claude mcp list` health-check, that is start, every server they show, a learner's own `codebook` server included).
 * Called by tests and by the commands through {@link inspectClaudeMcp}, which also keeps the identity of the file the entry was read from. A `managed-mcp.json` that declares no `codebook` is no part of this answer: {@link ensureClaudeMcpEntry} refuses on it, and {@link removeClaudeMcpEntry} ignores it.
 * @param homeRoot - The home folder, which is also the working folder of the claude commands.
 * @param retryCommand - The command a refusal tells the learner to run again: the setup, or the removal.
 * @param managedFolder - The folder of an organization's managed files; the system folder of this operating system by default.
 * @returns `'missing'` when no server of that name exists (also with no configuration file); `'other'` when one lives in the local scope, in the home `.mcp.json` or in a managed file, or in the user scope in a shape that is not Codebook's ({@link userEntryOf}); else the user-scope entry's command and arguments, the arguments as the list in the file.
 * @throws The refusal of {@link unreadableConfigError}, naming the file and the case, when a file that decides the answer cannot be read ({@link inspectClaudeMcp}).
 * @example await readClaudeMcpEntry('/home/me', 'Codebook: Set Up AI Chat') // => { command: '/usr/bin/node', args: ['/storage/claude-mcp/launcher.cjs', '/storage/agent'] }
 */
export async function readClaudeMcpEntry(
  homeRoot: string,
  retryCommand: RetryCommandTitle,
  managedFolder = claudeManagedFolder(),
): Promise<ClaudeMcpEntrySpec | 'missing' | 'other'> {
  return (await inspectClaudeMcp(homeRoot, retryCommand, managedFolder)).entry
}

/**
 * Tells whether an entry read back is the one a spec describes: the same command and the same arguments, element by element, so one argument that holds two words never equals two arguments.
 * @param entry - What {@link readClaudeMcpEntry} read, or a record (none is `undefined`).
 * @param spec - The entry Codebook added or wants to add, or another record.
 * @returns `true` when both are entries with an equal command and equal argument lists; `false` for `'missing'`, `'other'` and `undefined`.
 * @example isSameEntry({ command: 'node', args: ['a b'] }, { command: 'node', args: ['a', 'b'] }) // => false
 */
const isSameEntry = (
  entry: ClaudeMcpEntrySpec | 'missing' | 'other' | undefined,
  spec: ClaudeMcpEntrySpec | undefined,
): boolean =>
  typeof entry === 'object' &&
  spec !== undefined &&
  entry.command === spec.command &&
  entry.args.length === spec.args.length &&
  entry.args.every((argument, index) => argument === spec.args[index])

/**
 * Reads the bytes of the record through one open that follows no link and waits on no pipe ({@link readRegularFileWithinLimit}); called by {@link readReceipt}. {@link readLinkedFileWithinLimit} reads Claude Code's own configuration file through the same bounded open, but only after it resolved a link there, because Codebook writes nothing in that file; the record is Codebook's own file, so a link at it is never followed.
 * A link at the record would let a file the learner points it at name the entry Codebook owns, and a pipe would hold the read, the window-load refresh and every setup and removal queued behind it for ever.
 * @param path - The record's path ({@link claudeEntryReceiptPath}).
 * @returns The bytes of a regular file within {@link CLAUDE_MCP_RECORD_LIMIT_BYTES}; `undefined` for a missing file, a link, a pipe, a device, a folder, a larger file and a file that cannot be read.
 * @example await readRecordBytes('/private/claude-mcp/entry.json') // => <Buffer 7b 22 63 6f …> for a regular file; undefined for a link or a pipe at that path
 */
const readRecordBytes = (path: string): Promise<Buffer | undefined> =>
  // A record that cannot be opened or read owns nothing.
  readRegularFileWithinLimit(path, CLAUDE_MCP_RECORD_LIMIT_BYTES).catch(
    () => undefined,
  )

/** The shape of the record: the entry, and the two fields of the configuration file it was added to, which stand together or not at all (a record of one without the other is no record). */
const receiptSchema = z
  .object({
    command: z.string(),
    args: z.array(z.string()),
    configPath: z.string().optional(),
    configTarget: z.string().optional(),
  })
  .refine(
    ({ configPath, configTarget }) =>
      (configPath === undefined) === (configTarget === undefined),
  )

/**
 * Reads the record of the entry Codebook added to Claude Code's user scope.
 * @param storageRoot - Codebook's private storage.
 * @returns The recorded command and arguments, and the configuration file the entry was added to when the record names it; `undefined` when no record exists, the path holds no regular file (a link, a pipe, a folder), the file is larger than {@link CLAUDE_MCP_RECORD_LIMIT_BYTES} or it is not a record of this shape.
 * @example await readReceipt('/private') // => { command: '/usr/bin/node', args: ['/ext/dist/claudeMcpBridge.js', '/private/agent'], configPath: '/home/me/.claude.json', configTarget: '/home/me/.claude.json' }
 */
export async function readReceipt(
  storageRoot: string,
): Promise<ClaudeMcpReceipt | undefined> {
  const bytes = await readRecordBytes(claudeEntryReceiptPath(storageRoot))
  if (bytes === undefined) return undefined
  try {
    const parsed = receiptSchema.safeParse(JSON.parse(bytes.toString('utf8')))
    if (!parsed.success) return undefined
    const { command, args, configPath, configTarget } = parsed.data
    return configPath === undefined || configTarget === undefined
      ? { command, args }
      : { command, args, configPath, configTarget }
  } catch {
    // A record that is no JSON owns nothing.
    return undefined
  }
}

/**
 * Tells whether the record names the configuration file now in effect: the entry Codebook added would stand in this file, not in another one.
 * Called by {@link isRecordedEntry}, which also asks for a record that names its file, and by {@link ensureClaudeMcpEntry} and {@link removeClaudeMcpEntry} to decide whether a record may be cleared because its entry is gone from the file it names. A record that names its file must name this file by its path and by its resolved path (a link re-pointed at another file is another file). A record of an earlier Codebook names none: every earlier release added the entry with `claude mcp add --scope user`, which writes `.claude.json` of the configuration folder unless the older `.config.json` exists, so such a record can only mean `.claude.json` of the configuration folder, as the folder is named now. That reading clears a record whose entry is gone from that file; it never proves that Codebook added an entry that stands there ({@link isRecordedEntry}), because the folder may have changed since the record was written.
 * @param receipt - The record.
 * @param config - The configuration file in effect.
 * @param homeRoot - The home folder, which gives the path of `.claude.json` of the configuration folder.
 * @returns `true` when the record names this file (for a record without a file: when this is `.claude.json` of the configuration folder).
 * @example receiptNamesConfig({ command: 'node', args: [] }, { path: '/home/me/.config.json', target: '/home/me/.config.json', fileId: '1:2' }, '/home/me') // => false
 */
function receiptNamesConfig(
  receipt: ClaudeMcpReceipt,
  config: ClaudeConfigIdentity,
  homeRoot: string,
): boolean {
  if (receipt.configPath === undefined)
    return config.path === claudeConfigPaths(homeRoot).currentPath
  return (
    receipt.configPath === config.path && receipt.configTarget === config.target
  )
}

/**
 * Tells whether an entry read back is the entry Codebook added: its command and arguments equal the record's, and the record names the configuration file the entry was read from, by path and by resolved path.
 * Called by {@link ensureClaudeMcpEntry} and {@link removeClaudeMcpEntry}; only an entry that passes is Codebook's to replace or remove. A record that names no file (written by an earlier Codebook) never passes: it cannot say which file it was written for, so an equal entry may be one the learner added after a change of `CLAUDE_CONFIG_DIR` or a link.
 * @param entry - What {@link inspectClaudeMcp} read.
 * @param receipt - The record (none is `undefined`).
 * @param config - The configuration file the entry was read from.
 * @param homeRoot - The home folder.
 * @returns `true` for an entry equal to the record in the file the record names; `false` for `'missing'`, `'other'`, no record, a record without a file, another entry and the same entry in another file.
 * @example isRecordedEntry({ command: 'node', args: [] }, { command: 'node', args: [], configPath: '/home/me/.claude.json', configTarget: '/home/me/.claude.json' }, { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '1:2' }, '/home/me') // => true
 */
const isRecordedEntry = (
  entry: ClaudeMcpEntrySpec | 'missing' | 'other',
  receipt: ClaudeMcpReceipt | undefined,
  config: ClaudeConfigIdentity,
  homeRoot: string,
): boolean =>
  receipt?.configPath !== undefined &&
  isSameEntry(entry, receipt) &&
  receiptNamesConfig(receipt, config, homeRoot)

/**
 * Writes the record in one step, so a reader never sees half a file: a private temporary file beside it is renamed over it.
 * @param storageRoot - Codebook's private storage.
 * @param spec - The entry to record.
 * @param config - The configuration file the entry is added to, which the record names so that no other file's entry is ever taken for it.
 * @example await writeReceipt('/private', spec, config)
 */
async function writeReceipt(
  storageRoot: string,
  spec: ClaudeMcpEntrySpec,
  config: ClaudeConfigIdentity,
): Promise<void> {
  const record: ClaudeMcpReceipt = {
    command: spec.command,
    args: spec.args,
    configPath: config.path,
    configTarget: config.target,
  }
  const path = claudeEntryReceiptPath(storageRoot)
  await mkdir(dirname(path), {
    recursive: true,
    mode: PRIVATE_DIRECTORY_MODE,
  })
  await atomicPrivateBytes(path, JSON.stringify(record))
}

/**
 * Runs `claude mcp remove` for Codebook's entry and tells a real failure from an entry that was already gone.
 * @param program - The Claude Code program.
 * @param homeRoot - The folder the command runs in.
 * @throws A fixed sentence when the command failed and the server still stands.
 * @example await removeOwnedEntry('claude', '/home/me')
 */
async function removeOwnedEntry(
  program: string,
  homeRoot: string,
): Promise<void> {
  const { output, failed } = await runClaudeMcp(
    program,
    ['remove', CLAUDE_MCP_SERVER_NAME, '--scope', 'user'],
    homeRoot,
  )
  // Only "no such server" is a successful removal after a failed command.
  if (
    failed &&
    !output.includes(`No MCP server named "${CLAUDE_MCP_SERVER_NAME}"`)
  )
    throw new Error(cliFailedSentence('remove'))
}

/**
 * Deletes the record of the entry Codebook added; nothing happens when no record stands.
 * Called wherever a record stops naming a live entry or never named one: a refused add, a failed add, a removal that finished, the clearing of a record whose entry is gone.
 * @param storageRoot - Codebook's private storage.
 * @example await dropReceipt('/private')
 */
const dropReceipt = (storageRoot: string): Promise<void> =>
  rm(claudeEntryReceiptPath(storageRoot), { force: true })

/** Where a `claude mcp add` runs and what the read before it recorded: the folder the command runs in, the managed folder the look at the result reads, and the configuration file the read looked at (no `codebook` entry stands in it). */
interface AddPlace {
  homeRoot: string
  managedFolder: string
  config: ClaudeConfigIdentity
}

/**
 * Settles an `add` that exited non-zero: the record is dropped, and an entry equal to `spec` that stands now is reported present, never claimed.
 * Called by {@link addRecordedEntry}. A failed or killed command may have written the entry before it failed, and a learner who ran the documented manual `claude mcp add` meanwhile makes the command fail with "already exists" next to an equal entry: the two cannot be told apart, so neither is Codebook's to remove later.
 * @param spec - The entry that was to be added.
 * @param storageRoot - Codebook's private storage.
 * @param place - Where the command ran.
 * @returns `'present'` when an entry equal to `spec` stands in the file in effect.
 * @throws A fixed sentence when no entry equal to `spec` stands; the refusal of {@link unreadableConfigError} when the look at the entry fails (the record is gone then too).
 * @example await settleFailedAdd(spec, '/private', place) // => 'present'
 */
async function settleFailedAdd(
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  place: AddPlace,
): Promise<'present'> {
  await dropReceipt(storageRoot)
  const standing = await inspectClaudeMcp(
    place.homeRoot,
    SET_UP_COMMAND_TITLE,
    place.managedFolder,
  )
  if (isSameEntry(standing.entry, spec)) return 'present'
  throw new Error(cliFailedSentence('add'))
}

/**
 * Settles an `add` that exited 0 by reading the configuration file back: the record stays only when the entry stands, equal to `spec`, in the file the record names.
 * Called by {@link addRecordedEntry}. The file must have the same path and the same resolved path as before the command, but may be another version of it: Claude Code writes through a link by renaming a new file over the link's target (Claude Code 2.1.336), so the path stays and only the inode changes.
 * @param spec - The entry that was added.
 * @param storageRoot - Codebook's private storage.
 * @param place - Where the command ran and the file the record names.
 * @returns `'added'` when the entry stands in the recorded file.
 * @throws The refusal of {@link unreadableConfigError}, worded as a change, when the entry is not there or stands in another file (the record is dropped: it would name an entry Codebook did not add to that file); the refusal of the read when the file gives no answer (the record stays: the command exited 0, so the entry stands, and a second setup settles it).
 * @example await settleSuccessfulAdd(spec, '/private', place) // => 'added'
 */
async function settleSuccessfulAdd(
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  place: AddPlace,
): Promise<'added'> {
  const { homeRoot, managedFolder, config } = place
  const standing = await inspectClaudeMcp(
    homeRoot,
    SET_UP_COMMAND_TITLE,
    managedFolder,
  )
  const isSameFile =
    standing.config.path === config.path &&
    standing.config.target === config.target
  if (isSameFile && isSameEntry(standing.entry, spec)) return 'added'
  await dropReceipt(storageRoot)
  throw unreadableConfigError(
    config.path,
    CONFIG_FILE_CHANGED_CLAUSE,
    SET_UP_COMMAND_TITLE,
    'run-again',
  )
}

/**
 * Adds Codebook's entry and keeps the record only as far as the result proves it: the file is looked at again before the command and again after it, and a command that exited non-zero never claims the entry.
 * Before the command the file in effect must still be the file the read looked at, with no entry in it ({@link confirmUnchanged}), once before the record is written (a refusal leaves no new record) and once after it (the write takes time: a `.config.json` that appears meanwhile would receive the add while the record names `.claude.json`; the record is dropped then). After exit 0 the file is read back ({@link settleSuccessfulAdd}); after another exit ({@link settleFailedAdd}) the record is dropped.
 * @param program - The Claude Code program.
 * @param spec - The entry to add.
 * @param storageRoot - Codebook's private storage.
 * @param place - Where the command runs and what the read before it recorded.
 * @returns `'added'` when the command exited 0 and the entry stands in the recorded file, `'present'` when it exited non-zero and an entry equal to `spec` stands nevertheless (no record claims it).
 * @throws The refusal of {@link unreadableConfigError} when the configuration file or the entry in it changed since the read, or does not hold the entry after exit 0 (nothing is recorded); a fixed sentence when no entry equal to `spec` stands after a failed command; the refusal of {@link unreadableConfigError} when the look at the file fails.
 * @example await addRecordedEntry('claude', spec, '/private', { homeRoot: '/home/me', managedFolder: '/etc/claude-code', config }) // => 'added'
 */
async function addRecordedEntry(
  program: string,
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  place: AddPlace,
): Promise<'added' | 'present'> {
  const { homeRoot, managedFolder, config } = place
  const expected: ExpectedState = { config, entry: 'missing' }
  await confirmUnchanged(
    homeRoot,
    managedFolder,
    expected,
    SET_UP_COMMAND_TITLE,
  )
  // The record comes first, so a crash between the two steps leaves a record without an entry and never an entry without a record.
  await writeReceipt(storageRoot, spec, config)
  try {
    await confirmUnchanged(
      homeRoot,
      managedFolder,
      expected,
      SET_UP_COMMAND_TITLE,
    )
  } catch (error) {
    // Nothing was added: the record would name an entry that does not stand.
    await dropReceipt(storageRoot)
    throw error
  }
  const attempt = await runClaudeMcp(
    program,
    [
      'add',
      '--scope',
      'user',
      CLAUDE_MCP_SERVER_NAME,
      '--',
      spec.command,
      ...spec.args,
    ],
    homeRoot,
  ).catch(() => ({ output: '', failed: true }))
  return attempt.failed
    ? settleFailedAdd(spec, storageRoot, place)
    : settleSuccessfulAdd(spec, storageRoot, place)
}

/**
 * Reads the configuration file again after Codebook's own `claude mcp remove`, and gives the identity the replacing `add` must find.
 * Called by {@link ensureClaudeMcpEntry} between the remove and the add. The remove rewrites the file, so its version is new, but the same file must stand there, with no `codebook` entry in it: a file that is gone (the learner removed it between the commands) or another file refuses, so the add never creates a file the learner just removed or writes into a file the record was not made for.
 * @param homeRoot - The home folder.
 * @param managedFolder - The folder of an organization's managed files ({@link claudeManagedFolder}).
 * @param before - The file the entry was read from before the remove.
 * @returns The identity of the file as the remove left it.
 * @throws The refusal of {@link unreadableConfigError}, worded as a change, when no file stands, another file is in effect, or an entry still stands; the refusal of the read when the file gives no answer.
 * @example await readAfterOwnRemove('/home/me', '/etc/claude-code', config) // => { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '16777230:9786300' }
 */
async function readAfterOwnRemove(
  homeRoot: string,
  managedFolder: string,
  before: ClaudeConfigIdentity,
): Promise<ClaudeConfigIdentity> {
  const { config, entry } = await inspectClaudeMcp(
    homeRoot,
    SET_UP_COMMAND_TITLE,
    managedFolder,
  )
  const isSameFile =
    config.path === before.path &&
    config.target === before.target &&
    config.fileId !== undefined
  if (isSameFile && entry === 'missing') return config
  throw unreadableConfigError(
    before.path,
    CONFIG_FILE_CHANGED_CLAUSE,
    SET_UP_COMMAND_TITLE,
    'run-again',
  )
}

/**
 * Tells whether a record names an entry that is gone: the record names the file in effect (an old record, the one file it can mean) and the entry there is another one.
 * Called by {@link ensureClaudeMcpEntry} next to an entry equal to its own. A record of another file stays, because its entry may still stand there.
 * @param existing - The entry in the file in effect.
 * @param receipt - The record (none is `undefined`).
 * @param config - The configuration file in effect.
 * @param homeRoot - The home folder.
 * @returns `true` for a record that names the file in effect and another entry.
 * @example isRecordGone({ command: 'node', args: ['a'] }, { command: 'node', args: ['b'], configPath: '/home/me/.claude.json', configTarget: '/home/me/.claude.json' }, { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '1:2' }, '/home/me') // => true
 */
const isRecordGone = (
  existing: ClaudeMcpEntrySpec | 'missing' | 'other',
  receipt: ClaudeMcpReceipt | undefined,
  config: ClaudeConfigIdentity,
  homeRoot: string,
): boolean =>
  receipt !== undefined &&
  !isSameEntry(existing, receipt) &&
  receiptNamesConfig(receipt, config, homeRoot)

/**
 * Makes sure Claude Code's user scope holds the entry `spec` describes, adding it or replacing only an entry Codebook added.
 * Runs only for the setup command, and without a lock of its own: the caller holds the lock of the whole setup ({@link setUpClaudeCode}), because the skill and the launcher change under it too. Ownership is the record: an entry is Codebook's only when its command and arguments equal the record and the record names the configuration file the entry stands in ({@link isRecordedEntry}); a record that names no file proves nothing. An entry equal to `spec` is current and no entry or record is written: with no record, or with a record that proves nothing, it stays unrecorded and the learner's, and a record that names the file in effect and another entry is deleted, because it names an entry that is gone (a record of another file stays: its entry may stand there). An entry the learner added by hand (with the manual command for one) or changed after Codebook added it stays the learner's and the removal refuses it. An entry with an environment variable or any field beyond `type`, `command`, `args` and `env` is never equal to Codebook's. Right before a replacing `remove` the file is read again and the entry must still equal the record ({@link confirmUnchanged}); after it the file must still stand, without the entry ({@link readAfterOwnRemove}).
 * @param program - The Claude Code program ({@link locateClaudeProgram}).
 * @param spec - The entry this installation wants.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param homeRoot - The folder the claude commands run in; tests pass a temporary one.
 * @param managedFolder - The folder of an organization's managed files ({@link claudeManagedFolder}); tests pass a temporary one.
 * @returns What happened ({@link ClaudeMcpEntryChange}).
 * @throws {@link claudeManagedExclusiveSentence} when a readable `managed-mcp.json` that declares no `codebook` stands (nothing is added, replaced or deleted, whether or not an entry already stands), {@link CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE} for an entry that is the learner's (it stays), the refusal of {@link unreadableConfigError} (it names the file and the case, and the setup command) when a file that decides the answer cannot be read or the configuration file or the entry changed under the setup, before anything is changed or after a replacing `remove`, and a fixed sentence when a claude command failed; a failed `remove` leaves the record as it was, and a failed `add` leaves no record (the replaced entry is gone).
 * @example await ensureClaudeMcpEntry('claude', spec, '/private') // => 'added'
 */
export async function ensureClaudeMcpEntry(
  program: string,
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  homeRoot = homedir(),
  managedFolder = claudeManagedFolder(),
): Promise<ClaudeMcpEntryChange> {
  const receipt = await readReceipt(storageRoot)
  const {
    entry: existing,
    config,
    exclusiveManagedFile,
  } = await inspectClaudeMcp(homeRoot, SET_UP_COMMAND_TITLE, managedFolder)
  // An entry in the user scope never loads while a managed-mcp.json stands: nothing is added, and an entry that stands is not reported ready (it keeps its record, so the removal still takes it away).
  if (exclusiveManagedFile !== undefined)
    throw new Error(claudeManagedExclusiveSentence(exclusiveManagedFile))
  const place: AddPlace = { homeRoot, managedFolder, config }
  if (existing === 'missing') {
    const outcome = await addRecordedEntry(program, spec, storageRoot, place)
    return outcome === 'added' ? 'added' : 'current'
  }
  if (isSameEntry(existing, spec)) {
    // A record of another entry in this file names an entry that is not there: it goes, and the live entry stays unrecorded, so it is the learner's and the removal keeps it.
    if (isRecordGone(existing, receipt, config, homeRoot))
      await dropReceipt(storageRoot)
    return 'current'
  }
  // Only the entry the record names, in the file the record names, is Codebook's to replace.
  if (
    receipt === undefined ||
    !isRecordedEntry(existing, receipt, config, homeRoot)
  )
    throw new Error(CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
  // The entry must still be the recorded one: an edit in place keeps the path and the inode of the file.
  await confirmUnchanged(
    homeRoot,
    managedFolder,
    { config, entry: receipt },
    SET_UP_COMMAND_TITLE,
  )
  await removeOwnedEntry(program, homeRoot)
  const afterRemove = await readAfterOwnRemove(homeRoot, managedFolder, config)
  const outcome = await addRecordedEntry(program, spec, storageRoot, {
    ...place,
    config: afterRemove,
  })
  return outcome === 'added' ? 'replaced' : 'current'
}

/**
 * Picks the sentence of the refusal for an entry that is not Codebook's to remove.
 * Called by {@link removeClaudeMcpEntry}. An entry equal to a record that names no file, in the one file such a record can mean, gets the sentence that says Codebook cannot tell who added it; every other entry gets the one that says Codebook did not add it.
 * @param existing - The entry read.
 * @param receipt - The record (none is `undefined`).
 * @param config - The configuration file in effect.
 * @param homeRoot - The home folder.
 * @returns {@link CLAUDE_MCP_ENTRY_UNPROVEN_REMOVAL_SENTENCE} or {@link CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE}.
 * @example unrecordedRemovalSentence({ command: 'node', args: [] }, undefined, config, '/home/me') // => CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE
 */
const unrecordedRemovalSentence = (
  existing: ClaudeMcpEntrySpec | 'missing' | 'other',
  receipt: ClaudeMcpReceipt | undefined,
  config: ClaudeConfigIdentity,
  homeRoot: string,
): string =>
  receipt !== undefined &&
  receipt.configPath === undefined &&
  isSameEntry(existing, receipt) &&
  receiptNamesConfig(receipt, config, homeRoot)
    ? CLAUDE_MCP_ENTRY_UNPROVEN_REMOVAL_SENTENCE
    : CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE

/**
 * Removes Codebook's MCP entry from Claude Code's user scope after an explicit command, and only when the record says Codebook added exactly that entry.
 * Runs without a lock of its own: the caller holds the lock of the whole removal ({@link removeClaudeCodeSetup}). Right before `claude mcp remove` the file is read again and the entry must still equal the record ({@link confirmUnchanged}), so an entry the learner edited in place after the first read is never deleted.
 * @param program - The Claude Code program.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param homeRoot - The folder the claude commands run in.
 * @param managedFolder - The folder of an organization's managed files ({@link claudeManagedFolder}); tests pass a temporary one.
 * @returns `removed`, or `not-installed` when neither an entry nor a record existed. A record whose entry is gone from the file it names is cleared and reads as `removed`.
 * @throws {@link CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE} when an entry named codebook exists that the record does not name in the configuration file the record names, and {@link CLAUDE_MCP_ENTRY_UNPROVEN_REMOVAL_SENTENCE} when the record names no file (it stays, with the record); a sentence that names the recorded file when no entry stands in the file in effect but the record names another file (the record stays, and so does the launcher, through the caller); the refusal of {@link unreadableConfigError} (it names the file and the case, and the removal command) when a file that decides the answer cannot be read or the configuration file or the entry changed under the removal (the entry stays); and a fixed sentence when a claude command failed; the record stays then.
 * @example await removeClaudeMcpEntry('claude', '/private') // => 'removed'
 */
export async function removeClaudeMcpEntry(
  program: string,
  storageRoot: string,
  homeRoot = homedir(),
  managedFolder = claudeManagedFolder(),
): Promise<ClaudeMcpEntryRemoval> {
  const receipt = await readReceipt(storageRoot)
  const { entry: existing, config } = await inspectClaudeMcp(
    homeRoot,
    REMOVE_COMMAND_TITLE,
    managedFolder,
  )
  if (existing === 'missing') {
    // No entry in the file in effect says nothing about another file: a record of one keeps its record, and the launcher the entry there runs.
    if (receipt !== undefined && !receiptNamesConfig(receipt, config, homeRoot))
      throw new Error(
        otherFileSentence(
          receipt.configPath ?? claudeConfigPaths(homeRoot).currentPath,
          config.path,
        ),
      )
    await dropReceipt(storageRoot)
    return receipt ? 'removed' : 'not-installed'
  }
  if (
    receipt === undefined ||
    !isRecordedEntry(existing, receipt, config, homeRoot)
  )
    throw new Error(
      unrecordedRemovalSentence(existing, receipt, config, homeRoot),
    )
  // The file and the entry must still be what was read: an edit in place keeps the path and the inode of the file.
  await confirmUnchanged(
    homeRoot,
    managedFolder,
    { config, entry: receipt },
    REMOVE_COMMAND_TITLE,
  )
  await removeOwnedEntry(program, homeRoot)
  await dropReceipt(storageRoot)
  return 'removed'
}
