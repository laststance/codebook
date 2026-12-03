import { execFile } from 'node:child_process'
import {
  access,
  constants as fileModes,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

import { z } from 'zod'

import { CLAUDE_CLI_TIMEOUT_MS, CLAUDE_MCP_SERVER_NAME } from './constants'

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

/** What {@link ensureClaudeMcpEntry} did: `added` a missing entry, `replaced` one Codebook added earlier for another installation, or found it `current`. */
type ClaudeMcpEntryChange = 'added' | 'replaced' | 'current'

/** How {@link removeClaudeMcpEntry} ended: `removed` Codebook's entry, or `not-installed` when no entry and no record existed. */
export type ClaudeMcpEntryRemoval = 'removed' | 'not-installed'

/**
 * The file in Codebook's private storage that records the entry Codebook added to Claude Code.
 * @param storageRoot - Codebook's private storage.
 * @returns The record's path.
 * @example claudeEntryReceiptPath('/storage') // => '/storage/claude-mcp/entry.json'
 */
export const claudeEntryReceiptPath = (storageRoot: string): string =>
  join(storageRoot, 'claude-mcp', 'entry.json')

/**
 * Quotes one argument for the manual command a refusal shows, so a path with a space still pastes into a shell.
 * @param value - One argument of the entry.
 * @returns The value, in double quotes when it holds a space or a quote.
 * @example shellWord('/a b/agent') // => '"/a b/agent"'
 */
const shellWord = (value: string): string =>
  /[\s"']/.test(value) ? JSON.stringify(value) : value

/**
 * The command a learner can run by hand when Codebook cannot run `claude mcp add` itself.
 * @param spec - The entry Codebook wanted to add.
 * @returns The full `claude mcp add` command line.
 * @example manualAddCommand({ command: '/usr/bin/node', args: ['/ext/dist/claudeMcpBridge.js', '/private/agent'] }) // => 'claude mcp add --scope user codebook -- /usr/bin/node /ext/dist/claudeMcpBridge.js /private/agent'
 */
export const manualAddCommand = (spec: ClaudeMcpEntrySpec): string =>
  `claude mcp add --scope user ${CLAUDE_MCP_SERVER_NAME} -- ${[spec.command, ...spec.args].map(shellWord).join(' ')}`

/** What the learner reads when no Claude Code program could be found; the exact manual command makes the setup finishable by hand. */
export const claudeProgramMissingSentence = (
  spec: ClaudeMcpEntrySpec,
): string =>
  `Codebook could not find the Claude Code program: it is not inside the Claude Code extension and no claude command is on PATH. Update the Claude Code extension, or add Codebook's MCP server yourself with: ${manualAddCommand(spec)}`

/** What the learner reads when a server named codebook exists that Codebook did not add; Codebook keeps it. */
export const CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE = `A Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} already exists and Codebook did not add it, so Codebook keeps it. To let Codebook set it up, run claude mcp remove ${CLAUDE_MCP_SERVER_NAME} --scope user yourself, then run Codebook: Set Up AI Chat again.`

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
  }).then(
    () => true,
    () => false,
  )
  return onPath ? 'claude' : undefined
}

/**
 * Runs one `claude mcp` command from the home folder, so a project's own `.mcp.json` is never read or written.
 * @param program - The Claude Code program ({@link locateClaudeProgram}).
 * @param args - The arguments after `claude mcp`.
 * @param homeRoot - The folder the command runs in.
 * @returns The command's stdout and stderr, also when it exited non-zero (`claude mcp get` of a missing server does).
 * @throws A fixed sentence naming the verb, when the command could not start or timed out.
 * @example await runClaudeMcp('claude', ['get', 'codebook'], '/home/me') // => { output: 'codebook:\n  Scope: User config…' }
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
 * @returns `undefined` when no such server exists, `'other-scope'` when it exists outside the user scope, else its command and arguments.
 * @throws A fixed sentence when the command could not run or printed a shape this code does not know.
 * @example await readClaudeMcpEntry('claude', '/home/me') // => { command: '/usr/bin/node', args: ['/ext/dist/claudeMcpBridge.js', '/private/agent'] }
 */
async function readClaudeMcpEntry(
  program: string,
  homeRoot: string,
): Promise<ClaudeMcpEntrySpec | 'other-scope' | undefined> {
  const { output } = await runClaudeMcp(
    program,
    ['get', CLAUDE_MCP_SERVER_NAME],
    homeRoot,
  )
  if (output.includes(`No MCP server named "${CLAUDE_MCP_SERVER_NAME}"`))
    return undefined
  const field = (label: string): string | undefined =>
    new RegExp(`^\\s*${label}:\\s*(.*)$`, 'm').exec(output)?.[1]?.trim()
  const scope = field('Scope'),
    command = field('Command')
  if (!scope || !command) throw new Error(cliFailedSentence('get'))
  if (!scope.startsWith('User config')) return 'other-scope'
  // `claude mcp get` prints the arguments joined by one space, so the entry is compared in that joined form.
  const args = field('Args')
  return { command, args: args ? [args] : [] }
}

/**
 * Tells whether an entry read back is the one a spec describes, in the form `claude mcp get` prints it (arguments joined by one space).
 * @param entry - What {@link readClaudeMcpEntry} read.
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
 * Makes sure Claude Code's user scope holds Codebook's MCP entry, adding or replacing only an entry Codebook owns.
 * The record is written before the add, so a crash between the two leaves a record without an entry (harmless) and never an entry without a record. An entry named codebook that Codebook did not add is kept and refused.
 * @param program - The Claude Code program ({@link locateClaudeProgram}).
 * @param spec - The entry this installation wants.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param homeRoot - The folder the claude commands run in; tests pass a temporary one.
 * @returns `added`, `replaced` or `current` ({@link ClaudeMcpEntryChange}).
 * @throws {@link CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE} for an entry Codebook did not add, and a fixed sentence when a claude command failed; a failed add leaves no record behind.
 * @example await ensureClaudeMcpEntry('claude', spec, '/private') // => 'added'
 */
export async function ensureClaudeMcpEntry(
  program: string,
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  homeRoot = homedir(),
): Promise<ClaudeMcpEntryChange> {
  const existing = await readClaudeMcpEntry(program, homeRoot)
  const receipt = await readReceipt(storageRoot)
  if (existing !== undefined) {
    // Only the entry the record names is Codebook's to touch.
    if (
      existing === 'other-scope' ||
      !receipt ||
      !isSameEntry(existing, receipt)
    )
      throw new Error(CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    if (isSameEntry(existing, spec)) return 'current'
    await runClaudeMcp(
      program,
      ['remove', CLAUDE_MCP_SERVER_NAME, '--scope', 'user'],
      homeRoot,
    )
  }
  await mkdir(dirname(claudeEntryReceiptPath(storageRoot)), {
    recursive: true,
    mode: 0o700,
  })
  await writeFile(claudeEntryReceiptPath(storageRoot), JSON.stringify(spec), {
    mode: 0o600,
  })
  try {
    const { failed } = await runClaudeMcp(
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
    )
    if (failed) throw new Error(cliFailedSentence('add'))
  } catch (error) {
    // A failed add leaves no record: nothing of Codebook's stands in Claude Code.
    await rm(claudeEntryReceiptPath(storageRoot), { force: true })
    throw error
  }
  return existing === undefined ? 'added' : 'replaced'
}

/**
 * Removes Codebook's MCP entry from Claude Code's user scope after an explicit command, and only when the record says Codebook added exactly that entry.
 * @param program - The Claude Code program.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param homeRoot - The folder the claude commands run in.
 * @returns `removed`, or `not-installed` when neither an entry nor a record existed. A record whose entry is already gone is cleared and reads as `removed`.
 * @throws {@link CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE} when an entry named codebook exists that the record does not name (it stays), and a fixed sentence when a claude command failed.
 * @example await removeClaudeMcpEntry('claude', '/private') // => 'removed'
 */
export async function removeClaudeMcpEntry(
  program: string,
  storageRoot: string,
  homeRoot = homedir(),
): Promise<ClaudeMcpEntryRemoval> {
  const existing = await readClaudeMcpEntry(program, homeRoot)
  const receipt = await readReceipt(storageRoot)
  if (existing === undefined) {
    if (!receipt) return 'not-installed'
    await rm(claudeEntryReceiptPath(storageRoot), { force: true })
    return 'removed'
  }
  if (existing === 'other-scope' || !receipt || !isSameEntry(existing, receipt))
    throw new Error(CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
  await runClaudeMcp(
    program,
    ['remove', CLAUDE_MCP_SERVER_NAME, '--scope', 'user'],
    homeRoot,
  )
  await rm(claudeEntryReceiptPath(storageRoot), { force: true })
  return 'removed'
}
