import { execFile } from 'node:child_process'
import { access, constants as fileModes, mkdir, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

import { z } from 'zod'

import { claudeMcpFolder } from './claudeMcpLauncher'
import {
  CLAUDE_CLI_TIMEOUT_MS,
  CLAUDE_MCP_RECORD_LIMIT_BYTES,
  CLAUDE_MCP_SERVER_NAME,
  CLAUDE_SETUP_CHECK_ENV,
  PRIVATE_DIRECTORY_MODE,
} from './constants'
import { atomicPrivateBytes } from './utils/atomicPrivateBytes'
import { openWithoutFollowing } from './utils/openWithoutFollowing'
import { readUpToLimit } from './utils/readUpToLimit'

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

/**
 * What {@link ensureClaudeMcpEntry} did.
 * - `added`: no entry stood, and Codebook added its own.
 * - `replaced`: an entry Codebook added earlier, for another Node or storage, was replaced.
 * - `current`: the entry already was the one wanted; a record that names it stays, and no record is written (when none named it, the learner added or changed the entry, and it stays the learner's; a record of another entry is deleted, because it names an entry that is gone).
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

/** What the learner reads when a server named codebook exists that Codebook did not add, changed after it added it (an environment variable too), or that lives outside the user scope; Codebook keeps it. */
export const CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE = `A Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} already exists that Codebook did not add (or that was changed after it did, or that lives outside the user scope), so Codebook keeps it. To let Codebook set it up, remove that server yourself with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} (in its own scope), then run Codebook: Set Up AI Chat again.`

/** What the learner reads when Remove Managed Claude Code Setup meets a server that Codebook does not own; Codebook keeps it. */
export const CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE = `Codebook keeps the Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME}: it did not add it, it was changed after Codebook added it, or it lives outside the user scope. Remove it yourself with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} (in its own scope) if you want it gone.`

/** What the learner reads when one claude mcp command failed; the command's own output is left out on purpose. */
const cliFailedSentence = (verb: string): string =>
  `Codebook could not run claude mcp ${verb} for Claude Code. Run that command yourself to see why, then run Codebook: Set Up AI Chat again.`

/** What the learner reads when `claude mcp add` failed and the look at the entry afterwards failed too: the entry may or may not stand, and Codebook keeps its record of it so that a second setup settles it. */
const CLAUDE_MCP_ENTRY_UNKNOWN_SENTENCE = `Codebook could not tell whether claude mcp add added the ${CLAUDE_MCP_SERVER_NAME} server to Claude Code: the command failed, and so did the look at the server afterwards. Run Codebook: Set Up AI Chat again to settle it.`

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
 * Every call carries {@link CLAUDE_SETUP_CHECK_ENV}: `claude mcp get` starts the entry's server as a health check, and the bridge that sees this variable ends at once instead of waiting 15 seconds for a window it cannot name.
 * @param program - The Claude Code program ({@link locateClaudeProgram}).
 * @param args - The arguments after `claude mcp`.
 * @param homeRoot - The folder the command runs in.
 * @returns The command's stdout and stderr, also when it exited non-zero (`claude mcp get` of a missing server does).
 * @throws A fixed sentence naming the verb, when the command could not start or timed out.
 * @example await runClaudeMcp('claude', ['get', 'codebook'], '/home/me') // => { output: 'codebook:\n  Scope: User config…', failed: false }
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

/** The block `claude mcp get` prints for an entry that carries an environment variable: the `Environment:` line, then one deeper-indented `NAME=value` line per variable (Claude Code 2.1.336). An entry without a variable prints the `Environment:` line alone, followed by a blank line. */
const ENVIRONMENT_BLOCK_PATTERN =
  /^([ \t]*)Environment:[ \t]*\r?\n\1[ \t]+[^\s=]+=/m

/**
 * Reads the entry named codebook the way `claude mcp get` prints it, without ever opening Claude Code's shared config file.
 * @param program - The Claude Code program.
 * @param homeRoot - The folder the command runs in.
 * @returns `'missing'` when the command exited non-zero with the no-such-server text (a command that succeeded printed an entry, whose values may hold that text), `'other'` when it lives outside the user scope, is no stdio server (it has no command) or carries an environment variable (Codebook's entry carries none, so such an entry is the learner's), else its command and arguments (the arguments as one joined string, the form `get` prints).
 * @throws A fixed sentence when the command could not run, exited non-zero without the no-such-server text (what it printed is not read: the real command exits 0 whenever it prints an entry) or printed a shape this code does not know.
 * @example await readClaudeMcpEntry('claude', '/home/me') // => { command: '/usr/bin/node', args: ['/ext/dist/claudeMcpBridge.js /private/agent'] }
 */
async function readClaudeMcpEntry(
  program: string,
  homeRoot: string,
): Promise<ClaudeMcpEntrySpec | 'missing' | 'other'> {
  const { output, failed } = await runClaudeMcp(
    program,
    ['get', CLAUDE_MCP_SERVER_NAME],
    homeRoot,
  )
  if (failed) {
    // Only a command that exited non-zero answers "no such server": the block of a live entry may hold that text in a value.
    if (output.includes(`No MCP server named "${CLAUDE_MCP_SERVER_NAME}"`))
      return 'missing'
    // Any other failed command is no answer, whatever it printed (a crash after the print of an entry).
    throw new Error(cliFailedSentence('get'))
  }
  // A label's value stays on its own line: `[ \t]` never crosses a line break.
  const field = (label: string): string | undefined =>
    new RegExp(`^[ \\t]*${label}:[ \\t]*(.*)$`, 'm').exec(output)?.[1]?.trim()
  const scope = field('Scope'),
    command = field('Command')
  if (!scope) throw new Error(cliFailedSentence('get'))
  // Another scope, an HTTP or SSE server (no command) and an entry with an environment variable are the learner's own.
  if (
    !scope.startsWith('User config') ||
    !command ||
    ENVIRONMENT_BLOCK_PATTERN.test(output)
  )
    return 'other'
  const args = field('Args')
  return { command, args: args ? [args] : [] }
}

/**
 * Tells whether an entry read back is the one a spec describes, in the form `claude mcp get` prints it (arguments joined by one space).
 * @param entry - What {@link readClaudeMcpEntry} read, or a record (none is `undefined`).
 * @param spec - The entry Codebook added or wants to add, or another record.
 * @returns `true` when both are entries and their command and joined arguments are equal; `false` for `'missing'`, `'other'` and `undefined`.
 * @example isSameEntry({ command: 'node', args: ['a b'] }, { command: 'node', args: ['a', 'b'] }) // => true
 */
const isSameEntry = (
  entry: ClaudeMcpEntrySpec | 'missing' | 'other' | undefined,
  spec: ClaudeMcpEntrySpec | undefined,
): boolean =>
  typeof entry === 'object' &&
  spec !== undefined &&
  entry.command === spec.command &&
  entry.args.join(' ') === spec.args.join(' ')

/**
 * Reads the bytes of the record through one open that follows no link and waits on no pipe, as {@link declaresProjectMcpServer} reads a `.mcp.json`; called by {@link readReceipt}.
 * A link at the record would let a file the learner points it at name the entry Codebook owns, and a pipe would hold the read, the window-load refresh and every setup and removal queued behind it for ever. The status and the bytes come from the one open file ({@link openWithoutFollowing}, {@link readUpToLimit}), and the handle is closed in every case.
 * @param path - The record's path ({@link claudeEntryReceiptPath}).
 * @returns The bytes of a regular file within {@link CLAUDE_MCP_RECORD_LIMIT_BYTES}; `undefined` for a missing file, a link, a pipe, a device, a folder, a larger file and a file that cannot be read.
 * @example await readRecordBytes('/private/claude-mcp/entry.json') // => <Buffer 7b 22 63 6f …> for a regular file; undefined for a link or a pipe at that path
 */
async function readRecordBytes(path: string): Promise<Buffer | undefined> {
  try {
    const file = await openWithoutFollowing(path)
    try {
      const status = await file.stat()
      // A pipe, a device or a folder is never read.
      if (!status.isFile()) return undefined
      return await readUpToLimit(
        file,
        status.size,
        CLAUDE_MCP_RECORD_LIMIT_BYTES,
      )
    } finally {
      // A handle that cannot be closed changes no answer.
      await file.close().catch(() => undefined)
    }
  } catch {
    // A record that cannot be opened or read owns nothing.
    return undefined
  }
}

/**
 * Reads the record of the entry Codebook added to Claude Code's user scope.
 * @param storageRoot - Codebook's private storage.
 * @returns The recorded command and arguments, or `undefined` when no record exists, the path holds no regular file (a link, a pipe, a folder), the file is larger than {@link CLAUDE_MCP_RECORD_LIMIT_BYTES} or it is not a record of this shape.
 * @example await readReceipt('/private') // => { command: '/usr/bin/node', args: ['/ext/dist/claudeMcpBridge.js', '/private/agent'] }
 */
export async function readReceipt(
  storageRoot: string,
): Promise<ClaudeMcpEntrySpec | undefined> {
  const bytes = await readRecordBytes(claudeEntryReceiptPath(storageRoot))
  if (bytes === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(bytes.toString('utf8'))
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'command' in parsed &&
      typeof parsed.command === 'string' &&
      'args' in parsed &&
      Array.isArray(parsed.args) &&
      parsed.args.every((value: unknown) => typeof value === 'string')
    )
      return { command: parsed.command, args: parsed.args }
  } catch {
    // A record that is no JSON owns nothing.
  }
  return undefined
}

/**
 * Writes the record in one step, so a reader never sees half a file: a private temporary file beside it is renamed over it.
 * @param storageRoot - Codebook's private storage.
 * @param record - The entry to record.
 * @example await writeReceipt('/private', spec)
 */
async function writeReceipt(
  storageRoot: string,
  record: ClaudeMcpEntrySpec,
): Promise<void> {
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
 * Adds Codebook's entry and keeps the record exactly as the result says: after a failed or killed `add` the entry is read again, because the command may have written it before it failed.
 * @param program - The Claude Code program.
 * @param spec - The entry to add.
 * @param storageRoot - Codebook's private storage.
 * @param homeRoot - The folder the command runs in.
 * @throws A fixed sentence when no entry equal to `spec` stands afterwards, with the record deleted (an earlier record names an entry that is gone, or none ever stood); {@link CLAUDE_MCP_ENTRY_UNKNOWN_SENTENCE} when the look at the entry failed too, with the record kept (the entry may stand, and a second setup settles it).
 * @example await addRecordedEntry('claude', spec, '/private', '/home/me')
 */
async function addRecordedEntry(
  program: string,
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  homeRoot: string,
): Promise<void> {
  // The record comes first, so a crash between the two steps leaves a record without an entry and never an entry without a record.
  await writeReceipt(storageRoot, spec)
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
  if (!attempt.failed) return
  const standing = await readClaudeMcpEntry(program, homeRoot).catch(
    () => undefined,
  )
  // The look failed too (a failed or timed-out `get`): the entry may stand, so the record stays, or a live entry would be left unmanaged.
  if (standing === undefined) throw new Error(CLAUDE_MCP_ENTRY_UNKNOWN_SENTENCE)
  // The command failed after it wrote the entry: the entry is this change's, and the record stays.
  if (isSameEntry(standing, spec)) return
  // No entry equal to the spec stands, and an entry the old record named was removed before the add: a record would name an entry that is gone.
  await rm(claudeEntryReceiptPath(storageRoot), { force: true })
  throw new Error(cliFailedSentence('add'))
}

/**
 * Makes sure Claude Code's user scope holds the entry `spec` describes, adding it or replacing only an entry Codebook added.
 * Runs only for the setup command, and without a lock of its own: the caller holds the lock of the whole setup ({@link setUpClaudeCode}), because the skill and the launcher change under it too. Ownership is the record: an entry is Codebook's only when its command and arguments equal the record. An entry equal to `spec` is current and no entry or record is written: with no record it stays unrecorded, and a record of another entry (it names an entry that is gone) is deleted, because an entry the learner added by hand (with the manual command for one) or changed after Codebook added it stays the learner's and the removal refuses it, and a record that names no live entry would warn at every window load for ever. An entry with an environment variable is never equal to Codebook's.
 * @param program - The Claude Code program ({@link locateClaudeProgram}).
 * @param spec - The entry this installation wants.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param homeRoot - The folder the claude commands run in; tests pass a temporary one.
 * @returns What happened ({@link ClaudeMcpEntryChange}).
 * @throws {@link CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE} for an entry that is the learner's (it stays), {@link CLAUDE_MCP_ENTRY_UNKNOWN_SENTENCE} after a failed `add` whose result could not be read, and a fixed sentence when a claude command failed; a failed `remove` leaves the record as it was, and a failed `add` that confirms no entry stands leaves no record (the replaced entry is gone).
 * @example await ensureClaudeMcpEntry('claude', spec, '/private') // => 'added'
 */
export async function ensureClaudeMcpEntry(
  program: string,
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  homeRoot = homedir(),
): Promise<ClaudeMcpEntryChange> {
  const receipt = await readReceipt(storageRoot)
  const existing = await readClaudeMcpEntry(program, homeRoot)
  if (existing === 'missing') {
    await addRecordedEntry(program, spec, storageRoot, homeRoot)
    return 'added'
  }
  if (isSameEntry(existing, spec)) {
    // A record of another entry names an entry that is gone: it goes, and the live entry stays unrecorded, so it is the learner's and the removal keeps it.
    if (receipt !== undefined && !isSameEntry(receipt, spec))
      await rm(claudeEntryReceiptPath(storageRoot), { force: true })
    return 'current'
  }
  // Only the entry the record names is Codebook's to replace.
  if (!isSameEntry(existing, receipt))
    throw new Error(CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
  await removeOwnedEntry(program, homeRoot)
  await addRecordedEntry(program, spec, storageRoot, homeRoot)
  return 'replaced'
}

/**
 * Removes Codebook's MCP entry from Claude Code's user scope after an explicit command, and only when the record says Codebook added exactly that entry.
 * Runs without a lock of its own: the caller holds the lock of the whole removal ({@link removeClaudeCodeSetup}).
 * @param program - The Claude Code program.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param homeRoot - The folder the claude commands run in.
 * @returns `removed`, or `not-installed` when neither an entry nor a record existed. A record whose entry is already gone is cleared and reads as `removed`.
 * @throws {@link CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE} when an entry named codebook exists that the record does not name (it stays), and a fixed sentence when a claude command failed; the record stays then.
 * @example await removeClaudeMcpEntry('claude', '/private') // => 'removed'
 */
export async function removeClaudeMcpEntry(
  program: string,
  storageRoot: string,
  homeRoot = homedir(),
): Promise<ClaudeMcpEntryRemoval> {
  const receipt = await readReceipt(storageRoot)
  const existing = await readClaudeMcpEntry(program, homeRoot)
  if (existing === 'missing') {
    await rm(claudeEntryReceiptPath(storageRoot), { force: true })
    return receipt ? 'removed' : 'not-installed'
  }
  if (!isSameEntry(existing, receipt))
    throw new Error(CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
  await removeOwnedEntry(program, homeRoot)
  await rm(claudeEntryReceiptPath(storageRoot), { force: true })
  return 'removed'
}
