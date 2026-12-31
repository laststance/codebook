import { mkdir, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { z } from 'zod'

import { claudeMcpFolder } from './claudeMcpLauncher'
import { CODEX_LAUNCHER_HOST } from './codexMcpLauncherHost'
import {
  BYTES_PER_MIB,
  CLAUDE_MCP_SERVER_NAME,
  CODEX_CLI_TIMEOUT_MS,
  CODEX_CONFIG_MAX_BYTES,
  CODEX_MCP_RECORD_LIMIT_BYTES,
  PRIVATE_DIRECTORY_MODE,
} from './constants'
import { atomicPrivateBytes } from './utils/atomicPrivateBytes'
import { commentLinesOfTable } from './utils/commentLinesOfTable'
import { parseToml } from './utils/parseToml'
import {
  readLinkedFileWithinLimit,
  type LinkedFileRefusal,
} from './utils/readLinkedFileWithinLimit'
import { readOwnRecord } from './utils/readOwnRecord'
import { realPathOfFolder } from './utils/realPathOfFolder'
import { runMcpProgram } from './utils/runMcpProgram'
import { SET_UP_AI_CHAT_COMMAND } from './utils/startOverBy'
import {
  isSameStdioEntry,
  shellWord,
  type StdioEntrySpec,
} from './utils/stdioEntry'

/** The title of the command that takes Codebook's setup out of Codex. */
const REMOVE_COMMAND_TITLE = 'Codebook: Remove Managed Codex Setup'

/** The table of `config.toml` that holds one table for each MCP server. */
const SERVERS_TABLE = 'mcp_servers'

/** Where a learner turns a server on or off and removes it, as every sentence names it. */
const CODEX_SERVER_SETTINGS = 'in Codex (gear, MCP servers)'

/** Where Codex keeps its settings for this window: the home folder its commands run in, and the `config.toml` they change ({@link codexConfigPath}). */
export interface CodexPlace {
  homeRoot: string
  configPath: string
}

/** One table of `config.toml` as JSON values. */
export type CodexEntryTable = Record<string, unknown>

/**
 * What Codebook knows of its entry in one `config.toml`; an entry equal to either table is Codebook's own.
 * - `table`: the whole entry as it was read back after Codex wrote it, so a key that a newer Codex adds by itself belongs to it.
 * - `pending`: what Codebook was about to have written when it stopped. No other server of that name stood there then, so an equal entry is the one that Codex wrote before Codebook could confirm it.
 */
interface CodexEntryRecord {
  table?: CodexEntryTable
  pending?: CodexEntryTable
}

/** The records by the {@link recordKeyOf} of the `config.toml` they belong to: a changed `CODEX_HOME` adds a second one, and the removal takes away both entries. */
type CodexEntryRecords = Record<string, CodexEntryRecord>

/** Whose entry stands in a `config.toml`: Codebook's own by its record, that one turned off by the learner, or another server of that name (also Codebook's own after a change). */
type CodexEntryOwner = 'own' | 'own-turned-off' | 'other'

/**
 * What a setup finds.
 * - `missing`: no server named codebook.
 * - `wanted`: exactly the entry of this setup, whoever wrote it.
 * - `own-outdated`: Codebook's own entry, which runs another Node or another storage.
 * - `turned-off`: Codebook's own entry with `enabled = false`.
 * - `other`: anything else, which Codebook never touches.
 */
export type CodexEntryState =
  'missing' | 'wanted' | 'own-outdated' | 'turned-off' | 'other'

/** How {@link removeCodexMcpEntry} ended: the entry was taken away (`hadPermissions`: with the permissions the learner had given its tools), it was gone already and Codebook cleared its record, or there was nothing of Codebook's. */
export type CodexEntryRemoval =
  | { entry: 'removed'; hadPermissions: boolean }
  | { entry: 'gone' | 'not-installed' }

/** Whether Codex uses Codebook's entry in one folder ({@link readCodexUse}). */
export type CodexUse = 'used' | 'other-server' | 'turned-off' | 'unknown'

/**
 * Names the `config.toml` that Codex reads and writes for this window.
 * Called by the Codex setup, its refresh at window load and its removal.
 * @param codexHome - The `CODEX_HOME` of the editor's environment; Codex takes an empty one for none.
 * @param homeRoot - The home folder, from which Codex's commands take a relative `CODEX_HOME`, since they run there.
 * @returns The file's path, whether or not it exists.
 * @example codexConfigPath(undefined, '/home/me') // => '/home/me/.codex/config.toml'
 * @example codexConfigPath('/data/codex', '/home/me') // => '/data/codex/config.toml'
 */
export const codexConfigPath = (
  codexHome: string | undefined,
  homeRoot: string,
): string => join(resolve(homeRoot, codexHome || '.codex'), 'config.toml')

/** The folder names of the program that the Codex extension ships, by system and processor. */
const PROGRAM_SYSTEMS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'macos',
  linux: 'linux',
}
const PROGRAM_PROCESSORS: Record<string, string> = {
  arm64: 'aarch64',
  x64: 'x86_64',
}

/**
 * Finds the program that the Codex extension ships and starts, which fits the extension's version; a `codex` on PATH is never asked, because it may be another version.
 * Called by the Codex setup and its removal before they take the setup's lock: the first start of the program takes about a second, and later commands then answer at once.
 * @param extensionPath - The install folder of the Codex extension.
 * @param platform - The system that runs the extension.
 * @param arch - The processor, as `process.arch` names it.
 * @returns The program's path once it answered `--version`; `undefined` for a system or a processor without a program, and for a program that is missing, cannot run or does not answer.
 * @example await locateCodexProgram('/ext/openai.chatgpt-26.1218.102019-darwin-arm64', 'darwin', 'arm64') // => '/ext/openai.chatgpt-26.1218.102019-darwin-arm64/bin/macos-aarch64/codex'
 */
export async function locateCodexProgram(
  extensionPath: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): Promise<string | undefined> {
  const system = PROGRAM_SYSTEMS[platform]
  const processor = PROGRAM_PROCESSORS[arch]
  if (!system || !processor) return undefined
  const folder = join(extensionPath, 'bin', `${system}-${processor}`)
  const program = join(folder, 'codex')
  const answer = await runMcpProgram(program, ['--version'], {
    cwd: folder,
    timeoutMs: CODEX_CLI_TIMEOUT_MS,
    env: process.env,
  }).catch(() => ({ failed: true }))
  return answer.failed ? undefined : program
}

/** Why a `config.toml` that exists gave no bytes, as the reason in its refusal. */
const UNREADABLE_CONFIG_REASONS: Record<LinkedFileRefusal, string> = {
  'no-read-right': 'your account may not read it',
  'not-regular': 'it is not a regular file',
  'too-large': `it is larger than ${CODEX_CONFIG_MAX_BYTES / BYTES_PER_MIB} MiB`,
  changed: 'it kept changing while Codebook read it',
  failed: 'the read failed',
}

/**
 * Words the refusal of a `config.toml` that tells Codebook nothing: Codex's own commands refuse such a file too, and what they print can quote a line of it.
 * @param configPath - The file.
 * @param reason - What is wrong with it.
 * @returns The error whose message the learner reads.
 * @example unusableConfig('/home/me/.codex/config.toml', 'it is not valid TOML').message // => 'Codebook could not read the configuration of Codex in /home/me/.codex/config.toml: it is not valid TOML. Codebook left the file as it is. Once Codex can read it, run the command again.'
 */
const unusableConfig = (configPath: string, reason: string): Error =>
  new Error(
    `Codebook could not read the configuration of Codex in ${configPath}: ${reason}. Codebook left the file as it is. Once Codex can read it, run the command again.`,
  )

/** Any table of a parsed document; an array is none. */
const tableSchema = z.record(z.string(), z.unknown())

/** Tells whether a value of a parsed document is a table. @example isTable({ a: 1 }) // => true; isTable([1]) // => false */
const isTable = (value: unknown): value is Record<string, unknown> =>
  tableSchema.safeParse(value).success

/**
 * Turns a parsed table into JSON values, so it compares equal to one that was read back from a record: parsed tables have another prototype, and dates and large integers have no JSON form of their own.
 * @param table - A table of the parsed document.
 * @returns The same table as JSON values.
 * @example asJson({ retries: 9007199254740993n }) // => { retries: '9007199254740993' }
 */
const asJson = (table: Record<string, unknown>): CodexEntryTable =>
  tableSchema.parse(
    JSON.parse(
      JSON.stringify(table, (_key, value: unknown) =>
        typeof value === 'bigint' ? String(value) : value,
      ),
    ),
  )

/**
 * Reads the bytes of a `config.toml` as text and as a document; called by {@link readCodexConfig}.
 * @param bytes - What the file holds.
 * @param configPath - The file, for the refusal.
 * @returns The text, and the document parsed from it.
 * @throws One sentence for bytes that are no UTF-8 or no TOML, without a line of the file.
 * @example parseConfig(Buffer.from('model = "gpt-6.1"'), '/home/me/.codex/config.toml').document // => { model: 'gpt-6.1' }
 */
function parseConfig(
  bytes: Buffer,
  configPath: string,
): { text: string; document: Record<string, unknown> } {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return { text, document: parseToml(text) }
  } catch (error) {
    // The decoder throws a TypeError; the parser's own text quotes the file.
    throw unusableConfig(
      configPath,
      error instanceof TypeError
        ? 'it is not UTF-8 text'
        : 'it is not valid TOML',
    )
  }
}

/** A `config.toml` as Codebook reads it before a command that changes it: the server named codebook with every key it has, and the whole text, in which the learner's comments stand. A file that does not exist has no text. */
interface CodexConfig {
  entry: CodexEntryTable | 'missing'
  text: string
}

/**
 * Reads a `config.toml`, as data and through a link, without running Codex: `codex mcp get` leaves out what tells an untouched entry from one the learner changed, and prints the values of `env`.
 * Called before every decision about the entry, and by {@link readCodexEntry}.
 * @param configPath - The file ({@link codexConfigPath}).
 * @returns See {@link CodexConfig}.
 * @throws One sentence that names the file and the case, when the file gives no answer: no read right, no regular file, too large, no UTF-8, no TOML, or another value where a table has to stand.
 * @example await readCodexConfig('/home/me/.codex/config.toml') // => { entry: 'missing', text: 'model = "gpt-6.1"\n' }
 */
async function readCodexConfig(configPath: string): Promise<CodexConfig> {
  const read = await readLinkedFileWithinLimit(
    configPath,
    CODEX_CONFIG_MAX_BYTES,
  )
  if (read.status === 'absent') return { entry: 'missing', text: '' }
  if (read.status === 'refused')
    throw unusableConfig(configPath, UNREADABLE_CONFIG_REASONS[read.refusal])
  const { text, document } = parseConfig(read.bytes, configPath)
  const servers = document[SERVERS_TABLE] ?? {}
  if (!isTable(servers))
    throw unusableConfig(configPath, 'its mcp_servers is not a table')
  if (!Object.hasOwn(servers, CLAUDE_MCP_SERVER_NAME))
    return { entry: 'missing', text }
  const entry = servers[CLAUDE_MCP_SERVER_NAME]
  if (!isTable(entry))
    throw unusableConfig(
      configPath,
      `its mcp_servers.${CLAUDE_MCP_SERVER_NAME} is not a table`,
    )
  return { entry: asJson(entry), text }
}

/**
 * Reads the server named codebook out of a `config.toml`; called after every command, whose exit code does not say what it did.
 * @param configPath - The file ({@link codexConfigPath}).
 * @returns The entry with every key it has; `'missing'` when the file or the entry does not exist.
 * @throws As {@link readCodexConfig}.
 * @example await readCodexEntry('/home/me/.codex/config.toml') // => { command: '/usr/bin/node', args: ['/storage/codex-mcp/launcher.cjs', '/storage/agent', 'codex'] }
 */
export const readCodexEntry = async (
  configPath: string,
): Promise<CodexEntryTable | 'missing'> =>
  (await readCodexConfig(configPath)).entry

/**
 * Refuses a command of Codex's program that would delete comments of the learner: it drops those directly above a server and inside it together with the server's lines, and says nothing.
 * Called right before `codex mcp add` replaces Codebook's own entry and right before `codex mcp remove`.
 * @param text - The file's text.
 * @param configPath - The file, for the sentence.
 * @param command - The command of Codebook that the learner runs again.
 * @throws One sentence with the lines of the comments, which are never quoted: a server that was commented out can hold a credential.
 * @example refuseToLoseComments('# mine\n[mcp_servers.codebook]\n…', '/home/me/.codex/config.toml', REMOVE_COMMAND_TITLE) // throws "… has a comment directly above Codebook's MCP server or inside it (line 1) …"
 */
function refuseToLoseComments(
  text: string,
  configPath: string,
  command: string,
): void {
  const lines = commentLinesOfTable(text, SERVERS_TABLE, CLAUDE_MCP_SERVER_NAME)
  if (lines.length === 0) return
  const [where, them] =
    lines.length === 1
      ? [`a comment (line ${lines[0]})`, 'it']
      : [`comments (lines ${lines[0]} to ${lines.at(-1)})`, 'them']
  throw new Error(
    `${configPath} has ${where} directly above Codebook's MCP server or inside it, and Codex can delete ${them} when it changes or removes the server, so Codebook changed nothing there. Move ${them} to the end of the file, then run ${command} again.`,
  )
}

/** Tells whether a tool's table holds the learner's permission and nothing else, which is what "Always allow" writes. @example isPermissionAlone({ approval_mode: 'approve' }) // => true */
const isPermissionAlone = (tool: unknown): boolean =>
  isTable(tool) && isDeepStrictEqual(Object.keys(tool), ['approval_mode'])

/**
 * Splits an entry into the server it names and what Codex itself writes beside it when the learner uses it: the permissions of its tools, and `enabled = true` after the server was turned off and on again. Neither makes the entry another one.
 * @param table - The entry.
 * @returns `server` without those keys, and whether permissions stood there.
 * @example splitChoices({ command: 'node', tools: { codebook_start: { approval_mode: 'approve' } } }) // => { server: { command: 'node' }, hasPermissions: true }
 */
function splitChoices(table: CodexEntryTable): {
  server: CodexEntryTable
  hasPermissions: boolean
} {
  const { default_tools_approval_mode: mode, tools, enabled, ...server } = table
  const toolTables = isTable(tools) ? Object.entries(tools) : []
  // A tool with another setting is a change of the learner's.
  const changedTools = toolTables.filter(([, tool]) => !isPermissionAlone(tool))
  return {
    server: {
      ...server,
      ...(enabled !== undefined && enabled !== true && { enabled }),
      ...(changedTools.length > 0 && {
        tools: Object.fromEntries(changedTools),
      }),
    },
    hasPermissions:
      mode !== undefined || toolTables.length > changedTools.length,
  }
}

/**
 * Tells whose entry stands in a `config.toml`, by the record alone.
 * Called by {@link codexEntryState} and by {@link removeCodexMcpEntry}.
 * @param server - The entry without what Codex writes beside it ({@link splitChoices}).
 * @param record - What Codebook knows of its entry in that file; none is `undefined`.
 * @returns See {@link CodexEntryOwner}.
 * @example ownerOf({ command: 'node', args: [] }, { table: { command: 'node', args: [] } }) // => 'own'
 */
function ownerOf(
  server: CodexEntryTable,
  record: CodexEntryRecord | undefined,
): CodexEntryOwner {
  const isRecorded = (candidate: CodexEntryTable): boolean =>
    [record?.table, record?.pending].some(
      (recorded) =>
        recorded !== undefined &&
        isDeepStrictEqual(candidate, splitChoices(recorded).server),
    )
  if (isRecorded(server)) return 'own'
  const { enabled, ...rest } = server
  return enabled === false && isRecorded(rest) ? 'own-turned-off' : 'other'
}

/** The command and the arguments of an entry, whatever else it holds. */
const stdioEntrySchema = z.object({
  command: z.string(),
  args: z.array(z.string()).default([]),
})

/**
 * Tells whether an entry runs the command and the arguments that a setup wants.
 * @param table - The entry, or what `codex mcp get` says of it.
 * @param spec - The entry this setup wants.
 * @returns `false` too for a server without a command (one behind an address).
 * @example runsSpec({ command: 'node', args: ['a'], cwd: '/x' }, { command: 'node', args: ['a'] }) // => true
 */
const runsSpec = (table: unknown, spec: StdioEntrySpec): boolean =>
  isSameStdioEntry(stdioEntrySchema.safeParse(table).data, spec)

/**
 * Tells what a setup may do with the entry that stands in a `config.toml`.
 * Called by {@link ensureCodexMcpEntry}.
 * @param table - What {@link readCodexEntry} read.
 * @param record - What Codebook knows of its entry in that file; none is `undefined`.
 * @param spec - The entry this setup wants.
 * @returns The state ({@link CodexEntryState}), and whether the learner gave its tools permissions in Codex, which a renewal would take away.
 * @example codexEntryState({ command: 'node', args: ['a'] }, undefined, { command: 'node', args: ['a'] }) // => { state: 'wanted', hasPermissions: false }
 */
export function codexEntryState(
  table: CodexEntryTable | 'missing',
  record: CodexEntryRecord | undefined,
  spec: StdioEntrySpec,
): { state: CodexEntryState; hasPermissions: boolean } {
  if (table === 'missing') return { state: 'missing', hasPermissions: false }
  const { server, hasPermissions } = splitChoices(table)
  const owner = ownerOf(server, record)
  const isWanted =
    isDeepStrictEqual(server, { command: spec.command, args: spec.args }) ||
    // A key that a newer Codex wrote by itself stands in the record.
    (owner === 'own' && runsSpec(server, spec))
  if (isWanted) return { state: 'wanted', hasPermissions }
  if (owner === 'own') return { state: 'own-outdated', hasPermissions }
  return {
    state: owner === 'own-turned-off' ? 'turned-off' : 'other',
    hasPermissions,
  }
}

/**
 * The file in Codebook's private storage that records its entries in Codex's configuration.
 * @param storageRoot - Codebook's private storage.
 * @returns The record's path.
 * @example codexRecordPath('/storage') // => '/storage/codex-mcp/entry.json'
 */
const codexRecordPath = (storageRoot: string): string =>
  join(claudeMcpFolder(storageRoot, CODEX_LAUNCHER_HOST), 'entry.json')

/**
 * Names a `config.toml` in Codebook's record by the real path of its folder, so one file has one record, whether `CODEX_HOME` leads to the folder through a link or nothing does.
 * @param configPath - The file as this window spells it.
 * @returns The key, the same before and after Codex makes a folder that is missing.
 * @example await recordKeyOf('/home/me/link-to-codex/config.toml') // => '/home/me/.codex/config.toml'
 */
const recordKeyOf = async (configPath: string): Promise<string> =>
  join(await realPathOfFolder(dirname(configPath)), basename(configPath))

/** The shape of the record ({@link CodexEntryRecords}). */
const recordsSchema = z.record(
  z.string(),
  z.object({ table: tableSchema.optional(), pending: tableSchema.optional() }),
)

/**
 * Reads what Codebook knows of its entries in Codex's configuration.
 * @param storageRoot - Codebook's private storage.
 * @returns The records by the {@link recordKeyOf} of their file; none for a missing record and for one of another shape.
 * @throws A sentence that names the record when it exists and cannot be read, so no command takes Codebook's own entry for the learner's.
 * @example await readRecords('/storage') // => { '/home/me/.codex/config.toml': { table: { command: '/usr/bin/node', args: [...] } } }
 */
async function readRecords(storageRoot: string): Promise<CodexEntryRecords> {
  const path = codexRecordPath(storageRoot)
  const bytes = await readOwnRecord(
    path,
    (code) =>
      new Error(
        `Codebook could not read its record of its MCP server in Codex (${path}: ${code || 'read failed'}), so it changed nothing and kept the record. Make that file readable by your account, then run the command again.`,
      ),
    CODEX_MCP_RECORD_LIMIT_BYTES,
  )
  try {
    return recordsSchema.parse(JSON.parse(bytes?.toString('utf8') ?? '{}'))
  } catch {
    // A record of another shape owns nothing.
    return {}
  }
}

/**
 * Replaces what Codebook knows of its entry in one `config.toml`, in one step, and leaves the records of other files alone; called under the lock of the setup.
 * @param storageRoot - Codebook's private storage.
 * @param configPath - The file the record belongs to.
 * @param record - The new record; `undefined` takes it away.
 * @example await writeRecord('/storage', '/home/me/.codex/config.toml', undefined) // no entry of Codebook's stands there any more
 */
async function writeRecord(
  storageRoot: string,
  configPath: string,
  record: CodexEntryRecord | undefined,
): Promise<void> {
  const key = await recordKeyOf(configPath)
  const { [key]: _replaced, ...records } = await readRecords(storageRoot)
  if (record) records[key] = record
  const path = codexRecordPath(storageRoot)
  if (Object.keys(records).length === 0) return rm(path, { force: true })
  await mkdir(dirname(path), { recursive: true, mode: PRIVATE_DIRECTORY_MODE })
  return atomicPrivateBytes(path, JSON.stringify(records))
}

/**
 * Gives a command of Codex's program the environment in which it changes the file that Codebook read, and no other: `CODEX_HOME` names that file's folder, and is left out for the usual one, which Codex makes itself when it is missing.
 * @param place - The home folder and the `config.toml`.
 * @returns The environment of this process with both variables set.
 * @example environmentFor({ homeRoot: '/home/me', configPath: '/data/codex/config.toml' }).CODEX_HOME // => '/data/codex'
 */
function environmentFor({
  homeRoot,
  configPath,
}: CodexPlace): NodeJS.ProcessEnv {
  const isUsualPlace = configPath === codexConfigPath(undefined, homeRoot)
  return {
    ...process.env,
    HOME: homeRoot,
    CODEX_HOME: isUsualPlace ? undefined : dirname(configPath),
  }
}

/**
 * Runs one `codex mcp` command that changes the entry, from the home folder, so no project's configuration takes part. Neither its exit code nor its output says what it did (`mcp remove` of an unknown name exits 0): the caller reads the file.
 * @param program - Codex's program ({@link locateCodexProgram}).
 * @param args - The arguments after `mcp`.
 * @param place - The file the command is to change.
 * @example await changeEntry('/ext/codex', ['remove', 'codebook'], place)
 */
async function changeEntry(
  program: string,
  args: string[],
  place: CodexPlace,
): Promise<void> {
  await runMcpProgram(program, ['mcp', ...args], {
    cwd: place.homeRoot,
    timeoutMs: CODEX_CLI_TIMEOUT_MS,
    env: environmentFor(place),
  }).catch(() => undefined)
}

/**
 * Words the command that does by hand what Codex's program did not do for Codebook.
 * @param program - Codex's program.
 * @param args - The arguments after `mcp`.
 * @param place - The file the command is to change.
 * @returns The command line, with `CODEX_HOME` when the file stands in another folder than the usual one.
 * @example manualCommand('/ext/codex', ['remove', 'codebook'], { homeRoot: '/home/me', configPath: '/data/codex/config.toml' }) // => 'CODEX_HOME=/data/codex /ext/codex mcp remove codebook'
 */
function manualCommand(
  program: string,
  args: string[],
  place: CodexPlace,
): string {
  const { CODEX_HOME: codexHome } = environmentFor(place)
  const command = [program, 'mcp', ...args].map(shellWord).join(' ')
  return codexHome ? `CODEX_HOME=${shellWord(codexHome)} ${command}` : command
}

/** Why a setup leaves an entry as it is, by its state; each names the file and the way on. */
const KEPT_BY_SETUP = {
  permissions: (configPath: string): string =>
    `Codebook's MCP server named ${CLAUDE_MCP_SERVER_NAME} in ${configPath} runs another Node.js or another storage than this setup wants, and you allowed some of its tools in Codex. A new entry would lose those permissions, so Codebook keeps the old one. Remove the server ${CODEX_SERVER_SETTINGS}, then run ${SET_UP_AI_CHAT_COMMAND} again; Codex then asks again for the tools you allowed.`,
  'turned-off': (configPath: string): string =>
    `Codebook's MCP server named ${CLAUDE_MCP_SERVER_NAME} in ${configPath} is turned off, and Codebook does not turn it on for you. Turn it on ${CODEX_SERVER_SETTINGS}, then run ${SET_UP_AI_CHAT_COMMAND} again.`,
  other: (configPath: string): string =>
    `${configPath} already has an MCP server named ${CLAUDE_MCP_SERVER_NAME} that is not the one Codebook added: it is yours, it was changed since, or the Codebook of another VS Code profile added it. Codebook keeps it. To let Codebook set it up, remove that server ${CODEX_SERVER_SETTINGS}, then run ${SET_UP_AI_CHAT_COMMAND} again.`,
}

/**
 * Refuses a setup whose `CODEX_HOME` names no folder: Codex refuses it too, and makes only its usual folder by itself.
 * @param place - The home folder and the `config.toml`.
 * @throws One sentence that names the folder.
 * @example await assertCodexHome({ homeRoot: '/home/me', configPath: '/home/me/.codex/config.toml' }) // settles, also without that folder
 */
async function assertCodexHome({
  homeRoot,
  configPath,
}: CodexPlace): Promise<void> {
  if (configPath === codexConfigPath(undefined, homeRoot)) return
  const folder = dirname(configPath)
  const isFolder = await stat(folder).then(
    (status) => status.isDirectory(),
    () => false,
  )
  if (!isFolder)
    throw new Error(
      `CODEX_HOME names ${folder}, which is no folder, so Codex keeps no configuration there. Make that folder or take CODEX_HOME out of the environment of VS Code, restart VS Code, then run ${SET_UP_AI_CHAT_COMMAND} again.`,
    )
}

/**
 * Has Codex write the entry, between two looks at the file: `codex mcp add` overwrites a server of the same name without a question and exits 0.
 * What stays open is the moment between the second look and Codex's own write.
 * @param program - Codex's program.
 * @param spec - The entry to write.
 * @param storageRoot - Codebook's private storage.
 * @param place - The file it goes to.
 * @param standing - What the first look found: no entry, or Codebook's own that this one replaces.
 * @throws One sentence when the file is another one at the second look (nothing was written then), or the entry does not stand after the command or was turned off meanwhile.
 * @example await writeEntry(program, spec, '/storage', place, { entry: 'missing', text: '' })
 */
async function writeEntry(
  program: string,
  spec: StdioEntrySpec,
  storageRoot: string,
  place: CodexPlace,
  standing: CodexConfig,
): Promise<void> {
  const { configPath } = place
  const before =
    standing.entry === 'missing' ? undefined : { table: standing.entry }
  // Written first, so an entry that Codex writes before Codebook stops is still known as Codebook's.
  await writeRecord(storageRoot, configPath, {
    ...before,
    pending: { command: spec.command, args: spec.args },
  })
  const now = await readCodexConfig(configPath)
  if (now.text !== standing.text) {
    await writeRecord(storageRoot, configPath, before)
    throw new Error(
      `${configPath} changed while Codebook set up its MCP server, so Codebook wrote nothing there. Run ${SET_UP_AI_CHAT_COMMAND} again.`,
    )
  }
  const args = ['add', CLAUDE_MCP_SERVER_NAME, '--', spec.command, ...spec.args]
  await changeEntry(program, args, place)
  const written = await readCodexEntry(configPath)
  if (written === 'missing' || !runsSpec(written, spec)) {
    await writeRecord(storageRoot, configPath, before)
    // The command below would replace a server that another program wrote in this moment.
    const isAnotherServer =
      codexEntryState(written, before, spec).state === 'other'
    throw new Error(
      isAnotherServer
        ? KEPT_BY_SETUP.other(configPath)
        : `Codebook asked Codex to add its MCP server, and ${configPath} does not hold it. To see why, run this command yourself in a terminal: \`${manualCommand(program, args, place)}\`. Then run ${SET_UP_AI_CHAT_COMMAND} again.`,
    )
  }
  // Turned off right after Codex wrote it: `pending` stays, by which the entry is Codebook's once it is on again.
  if (written.enabled === false)
    throw new Error(KEPT_BY_SETUP['turned-off'](configPath))
  await writeRecord(storageRoot, configPath, { table: written })
}

/**
 * Makes Codebook's MCP entry stand in Codex's configuration, written by Codex's own program, and never overwrites a server that is not Codebook's.
 * Called by the Codex setup under its lock, after the skill and the launcher.
 * @param program - Codex's program ({@link locateCodexProgram}).
 * @param spec - The entry this setup wants.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param place - The home folder and the `config.toml`.
 * @returns `added` where none stood, `renewed` for Codebook's own entry that ran another Node or storage, `current` when it already stood.
 * @throws One sentence for each entry that Codebook keeps ({@link KEPT_BY_SETUP}), for comments that Codex would delete with its own old one ({@link refuseToLoseComments}), for a `CODEX_HOME` without a folder, for a file that gives no answer, and for a command that did not write the entry.
 * @example await ensureCodexMcpEntry(program, spec, '/storage', { homeRoot: '/home/me', configPath: '/home/me/.codex/config.toml' }) // => 'added'
 */
export async function ensureCodexMcpEntry(
  program: string,
  spec: StdioEntrySpec,
  storageRoot: string,
  place: CodexPlace,
): Promise<'added' | 'renewed' | 'current'> {
  const { configPath } = place
  await assertCodexHome(place)
  const record = (await readRecords(storageRoot))[await recordKeyOf(configPath)]
  const standing = await readCodexConfig(configPath)
  const { entry } = standing
  const { state, hasPermissions } = codexEntryState(entry, record, spec)
  if (state === 'wanted') {
    // Codex wrote the entry, and Codebook stopped before it could confirm that.
    if (record?.pending && entry !== 'missing')
      await writeRecord(storageRoot, configPath, { table: entry })
    return 'current'
  }
  if (state === 'turned-off' || state === 'other')
    throw new Error(KEPT_BY_SETUP[state](configPath))
  // Before the sentence about permissions too: it sends the learner to Codex's own removal, which deletes the same comments.
  refuseToLoseComments(standing.text, configPath, SET_UP_AI_CHAT_COMMAND)
  if (hasPermissions) throw new Error(KEPT_BY_SETUP.permissions(configPath))
  await writeEntry(program, spec, storageRoot, place, standing)
  return state === 'missing' ? 'added' : 'renewed'
}

/** Why a removal leaves an entry as it is, by its owner; each names the file and the way on. */
const KEPT_BY_REMOVAL: Record<
  Exclude<CodexEntryOwner, 'own'>,
  (configPath: string) => string
> = {
  'own-turned-off': (configPath) =>
    `Codebook keeps its MCP server named ${CLAUDE_MCP_SERVER_NAME} in ${configPath}, because you turned it off after Codebook added it. Remove it ${CODEX_SERVER_SETTINGS}, then run ${REMOVE_COMMAND_TITLE} again.`,
  other: (configPath) =>
    `Codebook keeps the MCP server named ${CLAUDE_MCP_SERVER_NAME} in ${configPath}: it is not the one Codebook added, or it was changed since. If you want it gone, remove it ${CODEX_SERVER_SETTINGS}.`,
}

/**
 * Takes Codebook's entry out of one `config.toml`.
 * @param program - Codex's program; `undefined` when it was not found.
 * @param storageRoot - Codebook's private storage.
 * @param place - The file.
 * @param record - What Codebook knows of its entry there; `undefined` when it added none.
 * @returns See {@link CodexEntryRemoval}.
 * @throws One sentence for an entry that Codebook keeps, comments that Codex would delete with it, a file that gives no answer, a missing program and a command that left the entry.
 * @example await removeFrom(program, '/storage', place, { table }) // => { entry: 'removed', hadPermissions: false }
 */
async function removeFrom(
  program: string | undefined,
  storageRoot: string,
  place: CodexPlace,
  record: CodexEntryRecord | undefined,
): Promise<CodexEntryRemoval> {
  const { configPath } = place
  const read = readCodexConfig(configPath)
  // Without a record there is nothing of Codebook's to find, so a file that cannot be read holds nothing up.
  const { entry, text } = await (record
    ? read
    : read.catch(() => ({ entry: 'missing' as const, text: '' })))
  if (entry === 'missing') {
    if (record) await writeRecord(storageRoot, configPath, undefined)
    return { entry: record ? 'gone' : 'not-installed' }
  }
  const { server, hasPermissions } = splitChoices(entry)
  const owner = ownerOf(server, record)
  if (owner !== 'own') throw new Error(KEPT_BY_REMOVAL[owner](configPath))
  refuseToLoseComments(text, configPath, REMOVE_COMMAND_TITLE)
  if (!program)
    throw new Error(
      `Codebook could not take its MCP server named ${CLAUDE_MCP_SERVER_NAME} out of ${configPath}: the Codex extension's own program does not answer. Remove the server ${CODEX_SERVER_SETTINGS}, then run ${REMOVE_COMMAND_TITLE} again.`,
    )
  const args = ['remove', CLAUDE_MCP_SERVER_NAME]
  await changeEntry(program, args, place)
  const left = await readCodexEntry(configPath)
  if (left !== 'missing')
    throw new Error(
      `Codebook asked Codex to remove its MCP server, and ${configPath} still holds one named ${CLAUDE_MCP_SERVER_NAME}. To see why, run this command yourself in a terminal: \`${manualCommand(program, args, place)}\`. Then run ${REMOVE_COMMAND_TITLE} again.`,
    )
  await writeRecord(storageRoot, configPath, undefined)
  return { entry: 'removed', hadPermissions: hasPermissions }
}

/**
 * Takes Codebook's own entries out of Codex's configuration, with Codex's own program: the one in the file of this window, and those in files that an earlier `CODEX_HOME` named. Every other server stays.
 * Called by the Codex removal under the setup's lock.
 * @param program - Codex's program ({@link locateCodexProgram}); `undefined` when it was not found, which matters only while an entry stands.
 * @param storageRoot - Codebook's private storage, which holds the records.
 * @param place - The home folder and the `config.toml` of this window.
 * @returns `removed` when an entry was taken away, else `gone` when a record named one that no longer stood, else `not-installed`.
 * @throws One error with the sentence of every file whose entry was kept, once every file was tried; it says so when another file's entry was removed.
 * @example await removeCodexMcpEntry(program, '/storage', { homeRoot: '/home/me', configPath: '/home/me/.codex/config.toml' }) // => { entry: 'removed', hadPermissions: true }
 */
export async function removeCodexMcpEntry(
  program: string | undefined,
  storageRoot: string,
  place: CodexPlace,
): Promise<CodexEntryRemoval> {
  const records = await readRecords(storageRoot)
  const removals: CodexEntryRemoval[] = []
  const refusals: string[] = []
  const ownKey = await recordKeyOf(place.configPath)
  // One after the other: each writes the one record file.
  for (const key of new Set([ownKey, ...Object.keys(records)]))
    try {
      removals.push(
        await removeFrom(
          program,
          storageRoot,
          // This window's file is named as the learner knows it.
          key === ownKey ? place : { ...place, configPath: key },
          records[key],
        ),
      )
    } catch (error) {
      refusals.push(error instanceof Error ? error.message : String(error))
    }
  const removed = removals.filter((removal) => removal.entry === 'removed')
  if (refusals.length > 0)
    throw new Error(
      [
        ...refusals,
        ...(removed.length > 0
          ? [
              'Codebook removed its MCP server from another configuration of Codex.',
            ]
          : []),
      ].join(' '),
    )
  if (removed.length > 0)
    return {
      entry: 'removed',
      hadPermissions: removed.some(({ hadPermissions }) => hadPermissions),
    }
  return (
    removals.find(({ entry }) => entry === 'gone') ?? { entry: 'not-installed' }
  )
}

/**
 * Reads the command that Codebook's own entry runs, so the window load can tell a learner whose Node.js was upgraded or removed; no program runs.
 * @param storageRoot - Codebook's private storage.
 * @param configPath - The `config.toml` of this window.
 * @returns The command; `undefined` when the file holds no entry of Codebook's own, also when the learner replaced it or the file cannot be read.
 * @throws When Codebook's own record cannot be read.
 * @example await ownCodexCommand('/storage', '/home/me/.codex/config.toml') // => '/usr/bin/node'
 */
export async function ownCodexCommand(
  storageRoot: string,
  configPath: string,
): Promise<string | undefined> {
  const record = (await readRecords(storageRoot))[await recordKeyOf(configPath)]
  if (!record) return undefined
  const standing = await readCodexEntry(configPath).catch(() => 'missing')
  if (typeof standing === 'string') return undefined
  const { server } = splitChoices(standing)
  return ownerOf(server, record) === 'own'
    ? stdioEntrySchema.safeParse(server).data?.command
    : undefined
}

/** The part of what `codex mcp get --json` prints that Codebook looks at; the values of `env` are in it too and are not kept. */
const usedServerSchema = z.object({
  enabled: z.boolean(),
  transport: z.unknown(),
})

/**
 * Asks Codex which server named codebook a chat in one folder gets. A trusted project's `.codex/config.toml` and the settings of an organization count there beside the learner's own file, and only Codex knows how.
 * Called for each opened folder once the setup stands; the answer is a notice and never a failed setup.
 * @param program - Codex's program.
 * @param folder - The folder of the project.
 * @param spec - The entry that stands in the learner's own file.
 * @param place - The home folder and the `config.toml` of this window.
 * @returns `used`; `other-server` when another command stands behind the name there; `turned-off`; `unknown` when Codex did not answer.
 * @example await readCodexUse(program, '/repo', spec, place) // => 'used'
 */
export async function readCodexUse(
  program: string,
  folder: string,
  spec: StdioEntrySpec,
  place: CodexPlace,
): Promise<CodexUse> {
  try {
    const { stdout } = await runMcpProgram(
      program,
      ['mcp', 'get', CLAUDE_MCP_SERVER_NAME, '--json'],
      {
        cwd: folder,
        timeoutMs: CODEX_CLI_TIMEOUT_MS,
        env: environmentFor(place),
      },
    )
    const { enabled, transport } = usedServerSchema.parse(JSON.parse(stdout))
    if (!runsSpec(transport, spec)) return 'other-server'
    return enabled ? 'used' : 'turned-off'
  } catch {
    // No answer, or one of another shape.
    return 'unknown'
  }
}
