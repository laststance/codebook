import { execFile } from 'node:child_process'
import {
  access,
  constants as fileModes,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

import { z } from 'zod'

import {
  CLAUDE_CLI_TIMEOUT_MS,
  CLAUDE_MCP_SERVER_NAME,
  CLAUDE_SETUP_CHECK_ENV,
} from './constants'
import { StorageLockHeldError } from './utils/storageLockHeldError'
import { withStorageLock } from './utils/withStorageLock'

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
 * - `replaced`: an entry Codebook added for another installation was replaced.
 * - `current`: the entry already was this installation's (an unrecorded but equal entry is adopted).
 * - `kept`: a refresh left an entry alone that is the learner's (not Codebook's, or edited after setup).
 * - `absent`: a refresh found no entry and added none (the learner may have removed it).
 * - `busy`: a refresh found another window changing the setup and left it to that window.
 */
type ClaudeMcpEntryChange =
  'added' | 'replaced' | 'current' | 'kept' | 'absent' | 'busy'

/** How {@link removeClaudeMcpEntry} ended: `removed` Codebook's entry (a record whose entry is already gone is cleared too), or `not-installed` when no entry and no record existed. */
export type ClaudeMcpEntryRemoval = 'removed' | 'not-installed'

/** Whether {@link ensureClaudeMcpEntry} runs for a setup command, which adds what is missing and refuses what is the learner's, or for the refresh at window load, which only moves an entry Codebook owns. */
type EnsureMode = 'setup' | 'refresh'

/**
 * The file in Codebook's private storage that records the entry Codebook added to Claude Code.
 * @param storageRoot - Codebook's private storage.
 * @returns The record's path.
 * @example claudeEntryReceiptPath('/storage') // => '/storage/claude-mcp/entry.json'
 */
export const claudeEntryReceiptPath = (storageRoot: string): string =>
  join(storageRoot, 'claude-mcp', 'entry.json')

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

/** What the learner reads when a server named codebook exists that Codebook did not add, changed after it added it, or that lives outside the user scope; Codebook keeps it. */
export const CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE = `A Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} already exists that Codebook did not add (or that was changed after it did, or that lives outside the user scope), so Codebook keeps it. To let Codebook set it up, remove that server yourself with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} (in its own scope), then run Codebook: Set Up AI Chat again.`

/** What the learner reads when Remove Managed Claude Code Setup meets a server that Codebook does not own; Codebook keeps it. */
export const CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE = `Codebook keeps the Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME}: it did not add it, it was changed after Codebook added it, or it lives outside the user scope. Remove it yourself with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} (in its own scope) if you want it gone.`

/** What the learner reads when another window is changing the Claude Code setup at this moment. */
const CLAUDE_SETUP_BUSY_SENTENCE =
  'Another Codebook window is changing the Claude Code setup right now. Wait a moment, then run Codebook: Set Up AI Chat again.'

/** What the learner reads when one claude mcp command failed; the command's own output is left out on purpose. */
const cliFailedSentence = (verb: string): string =>
  `Codebook could not run claude mcp ${verb} for Claude Code. Run that command yourself to see why, then run Codebook: Set Up AI Chat again.`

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

/**
 * Reads the entry named codebook the way `claude mcp get` prints it, without ever opening Claude Code's shared config file.
 * @param program - The Claude Code program.
 * @param homeRoot - The folder the command runs in.
 * @returns `'missing'` when no such server exists, `'other'` when it lives outside the user scope or is no stdio server (it has no command), else its command and arguments (the arguments as one joined string, the form `get` prints).
 * @throws A fixed sentence when the command could not run or printed a shape this code does not know.
 * @example await readClaudeMcpEntry('claude', '/home/me') // => { command: '/usr/bin/node', args: ['/ext/dist/claudeMcpBridge.js /private/agent'] }
 */
async function readClaudeMcpEntry(
  program: string,
  homeRoot: string,
): Promise<ClaudeMcpEntrySpec | 'missing' | 'other'> {
  const { output } = await runClaudeMcp(
    program,
    ['get', CLAUDE_MCP_SERVER_NAME],
    homeRoot,
  )
  if (output.includes(`No MCP server named "${CLAUDE_MCP_SERVER_NAME}"`))
    return 'missing'
  // A label's value stays on its own line: `[ \t]` never crosses a line break.
  const field = (label: string): string | undefined =>
    new RegExp(`^[ \\t]*${label}:[ \\t]*(.*)$`, 'm').exec(output)?.[1]?.trim()
  const scope = field('Scope'),
    command = field('Command')
  if (!scope) throw new Error(cliFailedSentence('get'))
  // Another scope, or an HTTP or SSE server (no command), is the learner's own.
  if (!scope.startsWith('User config') || !command) return 'other'
  const args = field('Args')
  return { command, args: args ? [args] : [] }
}

/**
 * Tells whether an entry read back is the one a spec describes, in the form `claude mcp get` prints it (arguments joined by one space).
 * @param entry - What {@link readClaudeMcpEntry} read, or a record.
 * @param spec - The entry Codebook added or wants to add.
 * @returns `true` when command and joined arguments are equal.
 * @example isSameEntry({ command: 'node', args: ['a b'] }, { command: 'node', args: ['a', 'b'] }) // => true
 */
const isSameEntry = (
  entry: ClaudeMcpEntrySpec,
  spec: ClaudeMcpEntrySpec,
): boolean =>
  entry.command === spec.command && entry.args.join(' ') === spec.args.join(' ')

/**
 * Reads the record of the entry Codebook added to Claude Code's user scope.
 * @param storageRoot - Codebook's private storage.
 * @returns The recorded command and arguments, or `undefined` when no record exists or it is not a record of this shape.
 * @example await readReceipt('/private') // => { command: '/usr/bin/node', args: ['/ext/dist/claudeMcpBridge.js', '/private/agent'] }
 */
async function readReceipt(
  storageRoot: string,
): Promise<ClaudeMcpEntrySpec | undefined> {
  const text = await readFile(
    claudeEntryReceiptPath(storageRoot),
    'utf8',
  ).catch(() => undefined)
  if (text === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(text)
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
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, JSON.stringify(record), { mode: 0o600 })
  await rename(temporary, path)
}

/**
 * Runs one change of Claude Code's entry under the storage lock, so two windows, a setup and a refresh, or a refresh and a removal never interleave their `get`, record and `add` steps.
 * @param storageRoot - Codebook's private storage.
 * @param operation - The change.
 * @returns What the operation returned.
 * @throws {@link CLAUDE_SETUP_BUSY_SENTENCE} while another window holds the lock; what the operation throws.
 * @example await underEntryLock('/private', () => removeLocked(...))
 */
async function underEntryLock<Value>(
  storageRoot: string,
  operation: () => Promise<Value>,
): Promise<Value> {
  try {
    return await withStorageLock(join(storageRoot, 'claude-mcp'), operation)
  } catch (error) {
    if (error instanceof StorageLockHeldError)
      throw new Error(CLAUDE_SETUP_BUSY_SENTENCE)
    throw error
  }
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
 * @param previous - The record before this change, restored when no entry of this change stands.
 * @param storageRoot - Codebook's private storage.
 * @param homeRoot - The folder the command runs in.
 * @throws A fixed sentence when no entry equal to `spec` stands afterwards.
 * @example await addRecordedEntry('claude', spec, undefined, '/private', '/home/me')
 */
async function addRecordedEntry(
  program: string,
  spec: ClaudeMcpEntrySpec,
  previous: ClaudeMcpEntrySpec | undefined,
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
    () => 'missing' as const,
  )
  // The command failed after it wrote the entry: the entry is this change's, and the record stays.
  if (
    standing !== 'missing' &&
    standing !== 'other' &&
    isSameEntry(standing, spec)
  )
    return
  if (previous) await writeReceipt(storageRoot, previous)
  else await rm(claudeEntryReceiptPath(storageRoot), { force: true })
  throw new Error(cliFailedSentence('add'))
}

/**
 * Makes sure Claude Code's user scope holds Codebook's MCP entry, adding or replacing only an entry Codebook owns, one change at a time across windows.
 * Ownership is the record: an entry is Codebook's only when its command and arguments equal the record. An entry equal to `spec` but without a record is adopted. In `setup` mode an entry that is the learner's is refused and a missing entry is added; in `refresh` mode (window load) an entry that is the learner's is kept without a message, a missing one is not added again, and a record equal to `spec` is current without any `claude` command.
 * @param program - The Claude Code program ({@link locateClaudeProgram}).
 * @param spec - The entry this installation wants.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param homeRoot - The folder the claude commands run in; tests pass a temporary one.
 * @param mode - `setup` (default) or `refresh`.
 * @returns What happened ({@link ClaudeMcpEntryChange}).
 * @throws {@link CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE} in `setup` mode for an entry that is the learner's, {@link CLAUDE_SETUP_BUSY_SENTENCE} while another window changes the setup (in `refresh` mode that is `busy`, not a throw), and a fixed sentence when a claude command failed; a failed change leaves the record as it was.
 * @example await ensureClaudeMcpEntry('claude', spec, '/private') // => 'added'
 */
export async function ensureClaudeMcpEntry(
  program: string,
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  homeRoot = homedir(),
  mode: EnsureMode = 'setup',
): Promise<ClaudeMcpEntryChange> {
  try {
    return await underEntryLock(storageRoot, () =>
      ensureLocked(program, spec, storageRoot, homeRoot, mode),
    )
  } catch (error) {
    if (
      mode === 'refresh' &&
      error instanceof Error &&
      error.message === CLAUDE_SETUP_BUSY_SENTENCE
    )
      return 'busy'
    throw error
  }
}

/** The body of {@link ensureClaudeMcpEntry}, run while the lock is held. */
async function ensureLocked(
  program: string,
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  homeRoot: string,
  mode: EnsureMode,
): Promise<ClaudeMcpEntryChange> {
  const receipt = await readReceipt(storageRoot)
  // A record equal to this installation's entry needs no question to Claude Code at every window load.
  if (mode === 'refresh' && receipt && isSameEntry(receipt, spec))
    return 'current'
  const existing = await readClaudeMcpEntry(program, homeRoot)
  if (
    existing !== 'missing' &&
    existing !== 'other' &&
    isSameEntry(existing, spec)
  ) {
    // An equal entry is Codebook's own: a record it lacks (a lost one) is written back.
    if (!receipt || !isSameEntry(receipt, spec))
      await writeReceipt(storageRoot, spec)
    return 'current'
  }
  if (existing === 'missing') {
    if (mode === 'refresh') return 'absent'
    await addRecordedEntry(program, spec, receipt, storageRoot, homeRoot)
    return 'added'
  }
  // Only the entry the record names is Codebook's to touch.
  if (existing === 'other' || !receipt || !isSameEntry(existing, receipt)) {
    if (mode === 'refresh') return 'kept'
    throw new Error(CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
  }
  await removeOwnedEntry(program, homeRoot)
  await addRecordedEntry(program, spec, receipt, storageRoot, homeRoot)
  return 'replaced'
}

/**
 * Removes Codebook's MCP entry from Claude Code's user scope after an explicit command, and only when the record says Codebook added exactly that entry.
 * @param program - The Claude Code program.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param homeRoot - The folder the claude commands run in.
 * @returns `removed`, or `not-installed` when neither an entry nor a record existed. A record whose entry is already gone is cleared and reads as `removed`.
 * @throws {@link CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE} when an entry named codebook exists that the record does not name (it stays), {@link CLAUDE_SETUP_BUSY_SENTENCE} while another window changes the setup, and a fixed sentence when a claude command failed; the record stays then.
 * @example await removeClaudeMcpEntry('claude', '/private') // => 'removed'
 */
export async function removeClaudeMcpEntry(
  program: string,
  storageRoot: string,
  homeRoot = homedir(),
): Promise<ClaudeMcpEntryRemoval> {
  return underEntryLock(storageRoot, async () => {
    const receipt = await readReceipt(storageRoot)
    const existing = await readClaudeMcpEntry(program, homeRoot)
    if (existing === 'missing') {
      if (!receipt) return 'not-installed'
      await rm(claudeEntryReceiptPath(storageRoot), { force: true })
      return 'removed'
    }
    if (existing === 'other' || !receipt || !isSameEntry(existing, receipt))
      throw new Error(CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    await removeOwnedEntry(program, homeRoot)
    await rm(claudeEntryReceiptPath(storageRoot), { force: true })
    return 'removed'
  })
}
