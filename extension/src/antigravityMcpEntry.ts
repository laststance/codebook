import { mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { z } from 'zod'

import {
  claudeLauncherPath,
  claudeMcpFolder,
  type LauncherHost,
} from './claudeMcpLauncher'
import {
  ANTIGRAVITY_BRIDGE_ARGUMENT,
  ANTIGRAVITY_MCP_CONFIG_LABEL,
  ANTIGRAVITY_MCP_CONFIG_LIMIT_BYTES,
  ANTIGRAVITY_MCP_REMOVE_COMMAND,
  CLAUDE_MCP_RECORD_LIMIT_BYTES,
  CLAUDE_MCP_SERVER_NAME,
  PRIVATE_DIRECTORY_MODE,
} from './constants'
import { atomicPrivateBytes } from './utils/atomicPrivateBytes'
import {
  readLinkedFileWithinLimit,
  type LinkedFileRefusal,
} from './utils/readLinkedFileWithinLimit'
import { readRegularFileWithinLimit } from './utils/readRegularFileWithinLimit'
import { systemErrorCode } from './utils/systemErrorCode'

/** What Antigravity's `mcp_config.json` holds for one stdio server that Codebook asks for: the command and its arguments. */
export interface AntigravityEntrySpec {
  command: string
  args: string[]
}

/**
 * What Codebook remembers about its entry in Antigravity's MCP config.
 * - `waiting`: Codebook showed this entry and waits for the learner to put it there; it proves nothing about what the file holds.
 * - `handed-out`: a look at the file found exactly this entry, so it is the entry Codebook handed out; a later setup that finds it there leaves it alone, and the removal names the command that takes it away.
 */
type AntigravityEntryRecord = AntigravityEntrySpec & {
  state: 'waiting' | 'handed-out'
}

/**
 * What the look at `mcp_config.json` found. A file that cannot be used at all never reaches this type: the look throws one refusal sentence for it.
 * - `layout`: `empty` when the file is absent, blank, or holds no server and no other setting (the common start: the editor creates a 0-byte file at its first launch), so the whole file can be pasted; `servers` when it holds other servers or settings, so only the member is added.
 * - `entry`: `missing` when no `codebook` server stands there, `expected` when the one that stands is exactly what Codebook asks for, otherwise the parts of it that differ.
 */
export interface AntigravityConfigReading {
  layout: 'empty' | 'servers'
  entry: 'missing' | 'expected' | { differs: string[] }
}

/** The Antigravity launcher's place in Codebook's storage: its own folder, so removing the Claude Code setup never touches it. */
export const ANTIGRAVITY_LAUNCHER_HOST: LauncherHost = {
  folderName: 'antigravity-mcp',
  label: 'Antigravity',
  goneSentence: `Codebook is no longer installed where this MCP server points. Run Codebook: Set Up AI Chat in Antigravity, or remove this server with ${ANTIGRAVITY_MCP_REMOVE_COMMAND}.`,
}

/**
 * The file in Codebook's private storage that records the entry Codebook handed out for Antigravity.
 * @param storageRoot - Codebook's private storage.
 * @returns The record's path.
 * @example antigravityEntryRecordPath('/storage') // => '/storage/antigravity-mcp/entry.json'
 */
const antigravityEntryRecordPath = (storageRoot: string): string =>
  join(claudeMcpFolder(storageRoot, ANTIGRAVITY_LAUNCHER_HOST), 'entry.json')

/**
 * The learner's MCP configuration file of Antigravity's App, CLI and IDE, which Codebook only reads.
 * @param homeRoot - The home folder; tests pass a temporary one.
 * @returns The file's path.
 * @example antigravityMcpConfigPath('/home/me') // => '/home/me/.gemini/config/mcp_config.json'
 */
export const antigravityMcpConfigPath = (homeRoot: string): string =>
  join(homeRoot, '.gemini', 'config', 'mcp_config.json')

/**
 * Builds the stdio entry Antigravity runs for every window: the launcher in Codebook's own storage, given the folder where every window's descriptor stands and the word that tells the bridge it serves Antigravity.
 * The entry names no folder of this installation, so an update of Codebook never changes it ({@link placeClaudeLauncher} keeps the launcher's pointer current).
 * @param storageRoot - Codebook's private storage.
 * @param nodeExecutable - The absolute external Node (the launcher and the bridge run on it, never on the editor's own Node 22).
 * @param agentFolder - The folder of Codebook's private connection descriptors.
 * @returns The command and arguments of the entry.
 * @example antigravityEntrySpec('/storage', '/usr/local/bin/node', '/storage/agent') // => { command: '/usr/local/bin/node', args: ['/storage/antigravity-mcp/launcher.cjs', '/storage/agent', 'antigravity'] }
 */
export function antigravityEntrySpec(
  storageRoot: string,
  nodeExecutable: string,
  agentFolder: string,
): AntigravityEntrySpec {
  return {
    command: nodeExecutable,
    args: [
      claudeLauncherPath(storageRoot, ANTIGRAVITY_LAUNCHER_HOST),
      agentFolder,
      ANTIGRAVITY_BRIDGE_ARGUMENT,
    ],
  }
}

/**
 * Writes the `codebook` member as the learner pastes it into the `mcpServers` of a file that holds other servers: two-space JSON, one member.
 * @param spec - The entry Codebook asks for.
 * @returns The text Copy Entry copies in that layout.
 * @example antigravityMemberText({ command: 'node', args: ['a'] }) // => '"codebook": {\n  "command": "node",\n  "args": [\n    "a"\n  ]\n}'
 */
export function antigravityMemberText(spec: AntigravityEntrySpec): string {
  const lines = JSON.stringify({ [CLAUDE_MCP_SERVER_NAME]: spec }, null, 2)
    .split('\n')
    // Without the opening and closing brace of the wrapper, and one level of indentation less.
    .slice(1, -1)
    .map((line) => line.slice(2))
  return lines.join('\n')
}

/**
 * Writes the whole file as the learner pastes it into an empty `mcp_config.json`: two-space JSON, the one server.
 * @param spec - The entry Codebook asks for.
 * @returns The text Copy Entry copies in that layout.
 * @example antigravityFileText({ command: 'node', args: [] }) // => '{\n  "mcpServers": {\n    "codebook": {\n      "command": "node",\n      "args": []\n    }\n  }\n}'
 */
export const antigravityFileText = (spec: AntigravityEntrySpec): string =>
  JSON.stringify({ mcpServers: { [CLAUDE_MCP_SERVER_NAME]: spec } }, null, 2)

/**
 * Words the entry on one line, for a sentence that shows the learner what to paste; the exact multi-line text is what Copy Entry copies.
 * @param spec - The entry Codebook asks for.
 * @param layout - Which paste the learner needs: the whole file or the member.
 * @returns The one-line JSON of the whole file (`empty`) or of the member (`servers`).
 * @example antigravityEntryOneLine({ command: 'node', args: [] }, 'servers') // => '"codebook": {"command":"node","args":[]}'
 */
export function antigravityEntryOneLine(
  spec: AntigravityEntrySpec,
  layout: AntigravityConfigReading['layout'],
): string {
  return layout === 'empty'
    ? JSON.stringify({ mcpServers: { [CLAUDE_MCP_SERVER_NAME]: spec } })
    : `"${CLAUDE_MCP_SERVER_NAME}": ${JSON.stringify(spec)}`
}

/** The refusal of a file that exists and gave no bytes, by why: the reason as the sentence names it, and how the learner goes on. */
const UNREADABLE_CONFIG_WORDS: Record<
  LinkedFileRefusal,
  { why: string; wayOut: string }
> = {
  'no-read-right': {
    why: 'this account may not read it',
    wayOut: 'Make the file readable by your account',
  },
  'not-regular': {
    why: 'it is not a regular file',
    wayOut: 'Replace it with a regular file (a link to one is fine)',
  },
  'too-large': {
    why: 'it is larger than 1 MiB',
    wayOut: 'Trim it to the servers you use',
  },
  changed: {
    why: 'it kept changing while Codebook read it',
    wayOut: 'Wait until nothing writes it',
  },
  failed: {
    why: 'it could not be read',
    wayOut: 'Make sure nothing else holds it',
  },
}

/** What the config look is for: the setup places nothing when it refuses; the removal keeps its record. Each names the command to run again. */
type ConfigPurpose = 'setup' | 'removal'

/** What each purpose's refusal says Codebook did, and which command the learner runs again. */
const PURPOSE_WORDS: Record<
  ConfigPurpose,
  { outcome: string; retryCommand: string }
> = {
  setup: {
    outcome: 'left it as it is and placed nothing',
    retryCommand: 'Codebook: Set Up AI Chat',
  },
  removal: {
    outcome: 'left it as it is and kept its record of the entry',
    retryCommand: 'Codebook: Remove Antigravity Setup',
  },
}

/**
 * Words a refusal of the config file as one sentence: what happened, that nothing was changed, and the way out.
 * @param purpose - Whether the setup or the removal looked at the file.
 * @param reason - What is wrong with the file, as a clause.
 * @param wayOut - What the learner does, without a final full stop.
 * @returns The sentence.
 * @example configRefusal('setup', 'it is not valid JSON', 'Fix the file') // => 'Codebook could not use ~/.gemini/config/mcp_config.json: it is not valid JSON. Codebook left it as it is and placed nothing. Fix the file, then run Codebook: Set Up AI Chat again.'
 */
const configRefusal = (
  purpose: ConfigPurpose,
  reason: string,
  wayOut: string,
): Error => {
  const { outcome, retryCommand } = PURPOSE_WORDS[purpose]
  return new Error(
    `Codebook could not use ${ANTIGRAVITY_MCP_CONFIG_LABEL}: ${reason}. Codebook ${outcome}. ${wayOut}, then run ${retryCommand} again.`,
  )
}

/** The shape of one stdio server as Antigravity's file holds it; the other keys are looked at only by name. */
const serverSchema = z.looseObject({
  command: z.string(),
  args: z.array(z.string()).optional(),
})

/**
 * Names the parts of a learner's `codebook` server that differ from the entry Codebook asks for, without a value: an argument or an environment variable of the learner's own can hold a credential, so no sentence quotes them.
 * @param server - What the file holds under `codebook`.
 * @param spec - The entry Codebook asks for.
 * @returns The differing parts (`its command`, `its arguments`, `its disabled setting`, `fields Codebook does not write`); empty when the server is exactly the entry.
 * @example differencesFrom({ command: 'node', args: ['x'] }, { command: 'node', args: ['y'] }) // => ['its arguments']
 */
function differencesFrom(
  server: unknown,
  spec: AntigravityEntrySpec,
): string[] {
  const parsed = serverSchema.safeParse(server)
  if (!parsed.success) return ['its shape']
  const { command, args = [], disabled, ...others } = parsed.data
  const differs: string[] = []
  if (command !== spec.command) differs.push('its command')
  if (
    args.length !== spec.args.length ||
    args.some((argument, index) => argument !== spec.args[index])
  )
    differs.push('its arguments')
  // `disabled: false` is what the editor writes itself; a turned-off server never starts.
  if (disabled !== undefined && disabled !== false)
    differs.push('its disabled setting')
  if (Object.keys(others).length > 0)
    differs.push('fields Codebook does not write')
  return differs
}

/**
 * Reads the learner's `mcp_config.json` without changing it and tells what it holds for Codebook's `codebook` server; the one look the setup, its recheck and the removal take.
 * Called by {@link setUpAntigravity} before it places anything and again after the launcher stands, by the **Check Again** button through a new setup, and by {@link removeAntigravitySetup}. A link at the path is followed for the read (dotfiles tools keep the file as one) and the file is never written. An absent, empty or whitespace-only file is the normal start, as is `{"mcpServers":{}}` after the learner removed a server.
 * @param homeRoot - The home folder whose `.gemini/config/mcp_config.json` is read.
 * @param spec - The entry Codebook asks for; the removal passes the entry of its record.
 * @param purpose - Whether the setup or the removal looks, which words a refusal.
 * @returns See {@link AntigravityConfigReading}.
 * @throws One sentence for a file that cannot be used: it cannot be read, is no regular file, is larger than 1 MiB, is not valid UTF-8 text or JSON, holds no JSON object, or holds an `mcpServers` that is no object. Each says that nothing was changed or placed and how to go on.
 * @example await readAntigravityConfig('/home/me', spec) // => { layout: 'empty', entry: 'missing' } for the 0-byte file of a fresh install
 */
export async function readAntigravityConfig(
  homeRoot: string,
  spec: AntigravityEntrySpec,
  purpose: ConfigPurpose = 'setup',
): Promise<AntigravityConfigReading> {
  const read = await readLinkedFileWithinLimit(
    antigravityMcpConfigPath(homeRoot),
    ANTIGRAVITY_MCP_CONFIG_LIMIT_BYTES,
  )
  if (read.status === 'absent') return { layout: 'empty', entry: 'missing' }
  if (read.status === 'refused') {
    const { why, wayOut } = UNREADABLE_CONFIG_WORDS[read.refusal]
    throw configRefusal(purpose, why, wayOut)
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes)
  } catch {
    throw configRefusal(purpose, 'it is not UTF-8 text', 'Save it as UTF-8')
  }
  if (text.trim() === '') return { layout: 'empty', entry: 'missing' }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw configRefusal(purpose, 'it is not valid JSON', 'Fix the file')
  }
  const fileShape = z
    .looseObject({ mcpServers: z.record(z.string(), z.unknown()).optional() })
    .safeParse(parsed)
  if (!fileShape.success)
    throw configRefusal(
      purpose,
      'it does not hold a JSON object whose mcpServers, when present, is an object',
      'Fix the file',
    )
  const { mcpServers = {}, ...otherSettings } = fileShape.data
  const layout =
    Object.keys(mcpServers).length === 0 &&
    Object.keys(otherSettings).length === 0
      ? 'empty'
      : 'servers'
  if (!(CLAUDE_MCP_SERVER_NAME in mcpServers))
    return { layout, entry: 'missing' }
  const differs = differencesFrom(mcpServers[CLAUDE_MCP_SERVER_NAME], spec)
  return { layout, entry: differs.length === 0 ? 'expected' : { differs } }
}

/** The shape of the record Codebook keeps of its entry. */
const recordSchema = z.object({
  command: z.string(),
  args: z.array(z.string()),
  state: z.enum(['waiting', 'handed-out']),
})

/** The system errors that tell Codebook holds no record at the record's path: nothing there, a link (never followed) and something that is no regular file. */
const RECORD_ABSENT_CODES: ReadonlySet<string> = new Set([
  'ENOENT',
  'ELOOP',
  'ENOTREG',
])

/**
 * Reads the record of the entry Codebook handed out, through one open that follows no link.
 * @param storageRoot - Codebook's private storage.
 * @returns The record; `undefined` when no record exists, the path holds no regular file, the file is too large or it is not a record of this shape.
 * @throws A sentence naming the file when the record exists and cannot be read, so the command stops with the record untouched instead of reading it as no record.
 * @example await readAntigravityEntryRecord('/storage') // => { command: '/usr/local/bin/node', args: [...], state: 'handed-out' }
 */
export async function readAntigravityEntryRecord(
  storageRoot: string,
): Promise<AntigravityEntryRecord | undefined> {
  const path = antigravityEntryRecordPath(storageRoot)
  const bytes = await readRegularFileWithinLimit(
    path,
    CLAUDE_MCP_RECORD_LIMIT_BYTES,
  ).catch((error: unknown) => {
    const code = systemErrorCode(error)
    if (RECORD_ABSENT_CODES.has(code)) return undefined
    throw new Error(
      `Codebook could not read its record of its Antigravity entry (${path}: ${code || 'read failed'}), so it changed nothing and kept the record. Make that file readable by your account, then run the command again.`,
    )
  })
  if (bytes === undefined) return undefined
  try {
    const parsed = recordSchema.safeParse(JSON.parse(bytes.toString('utf8')))
    return parsed.success ? parsed.data : undefined
  } catch {
    // A record that is no JSON owns nothing.
    return undefined
  }
}

/**
 * Writes the record of the entry Codebook handed out in one step, so a reader never sees half a file.
 * @param storageRoot - Codebook's private storage.
 * @param spec - The entry to record.
 * @param state - `waiting` once the entry was shown, `handed-out` once a look found it in the file.
 * @example await writeAntigravityEntryRecord('/storage', spec, 'waiting')
 */
export async function writeAntigravityEntryRecord(
  storageRoot: string,
  spec: AntigravityEntrySpec,
  state: AntigravityEntryRecord['state'],
): Promise<void> {
  const path = antigravityEntryRecordPath(storageRoot)
  await mkdir(dirname(path), {
    recursive: true,
    mode: PRIVATE_DIRECTORY_MODE,
  })
  const record: AntigravityEntryRecord = { ...spec, state }
  await atomicPrivateBytes(path, JSON.stringify(record))
}

/**
 * Deletes the record of the entry; nothing happens when none stands. Called where a record stops naming an entry that stands (the removal finds it gone or no longer Codebook's).
 * @param storageRoot - Codebook's private storage.
 * @example await dropAntigravityEntryRecord('/storage')
 */
export const dropAntigravityEntryRecord = (
  storageRoot: string,
): Promise<void> => rm(antigravityEntryRecordPath(storageRoot), { force: true })
