import { access } from 'node:fs/promises'
import { join } from 'node:path'

import {
  CLAUDE_MCP_RECORD_LIMIT_BYTES,
  CLAUDE_MCP_SERVER_NAME,
  CLAUDE_SETUP_CHECK_ENV,
  CODEX_TOOL_CACHE_CAPABILITY,
  LAUNCHER_POINTER_POLL_MS,
  LAUNCHER_POINTER_WAIT_MS,
} from './constants'
import { atomicPrivateBytes } from './utils/atomicPrivateBytes'
import { carriesAccessControlEntries } from './utils/carriesAccessControlEntries'
import {
  assertFolderEntryStands,
  makePrivateAgentFolder,
  type LimitedFolder,
  type PrivateFolderWording,
} from './utils/makePrivateAgentFolder'
import { openWithoutFollowing } from './utils/openWithoutFollowing'
import { StorageLockHeldError } from './utils/storageLockHeldError'
import { withStorageLock } from './utils/withStorageLock'

/** What the launcher writes to stderr, and so what a Claude Code session shows for the `codebook` server, when Codebook is gone from the place the server points at: no path of this machine, and the two ways out. */
export const CLAUDE_LAUNCHER_GONE_SENTENCE = `Codebook is no longer installed where this MCP server points. Run Codebook: Set Up AI Chat in VS Code, or remove this server with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} --scope user.`

/**
 * What differs between the editors whose stdio MCP entry starts a launcher of this kind: the folder in Codebook's private storage that holds it, which editor's bridge the file names in its own first comment, and the sentence it writes when Codebook is gone. The Claude Code extension, Antigravity IDE and the Codex extension each have one ({@link CLAUDE_LAUNCHER_HOST}), so removing one editor's setup never touches the other's launcher.
 */
export interface LauncherHost {
  /** The folder below Codebook's storage that holds the launcher, its pointer, the entry's record and the lock of the setup. */
  folderName: string
  /** The editor as the launcher's own first comment names it. */
  label: string
  /** What the launcher writes to stderr when Codebook is gone from the place the server points at. */
  goneSentence: string
  /** Who starts the server as a health check, as the launcher's comment on the setup-check variable words it (it begins the sentence). The Claude Code launcher names its `claude mcp` command; left out, the comment says {@link DEFAULT_SETUP_CHECK_STARTER}, so another editor's launcher names no program of Claude Code. */
  setupCheckStarter?: string
  /** One start of the server, as the launcher's comment on its bounded read of the pointer words it (with its article). The Claude Code launcher says `a Claude Code start`; left out, the comment says {@link DEFAULT_START_PHRASE}. */
  startPhrase?: string
  /** How long, in milliseconds, the launcher reads its pointer again while the pointer names a bridge file that is gone, before it says Codebook is gone; `0` says it at the first read. Left out, {@link LAUNCHER_POINTER_WAIT_MS}, which Antigravity's launcher uses; the Claude Code launcher gives `0`, so its bytes stay as every release wrote them. */
  pointerWaitMs?: number
  /** Why a pointer can name a bridge file that is gone for a moment, as the launcher's comment on that wait begins; left out, the comment names Antigravity ({@link DEFAULT_POINTER_WAIT_REASON}). Read only by a launcher with a wait. */
  pointerWaitReason?: string
  /** The editor in which the learner reinstalls Codebook when its bridge cannot load; left out, the label names it. */
  editor?: string
  /** Set for a chat that shows nobody why a server did not start (Codex): instead of ending with a line on stderr, the launcher serves the chat one tool that says the sentence ({@link quietServerText}). */
  answersOverMcp?: true
}

/** What the launcher's comment on the setup-check variable names as the starter of a health check when the editor's {@link LauncherHost} gives none. */
const DEFAULT_SETUP_CHECK_STARTER = "A command of Codebook's setup"

/** What the launcher's comment on the pointer read names as one start of the server when the editor's {@link LauncherHost} gives none. */
const DEFAULT_START_PHRASE = 'a start of this server'

/** Why a launcher waits for its pointer, as its comment begins when the editor's {@link LauncherHost} gives no reason. */
const DEFAULT_POINTER_WAIT_REASON =
  'Antigravity starts this server at window load'

/** The Claude Code extension's launcher, the one every release had; its two comment phrases keep the launcher's bytes as they were, so no window load rewrites the file of a Claude Code learner. */
const CLAUDE_LAUNCHER_HOST: LauncherHost = {
  folderName: 'claude-mcp',
  label: 'Claude Code',
  goneSentence: CLAUDE_LAUNCHER_GONE_SENTENCE,
  setupCheckStarter: "A claude mcp command of Codebook's setup",
  startPhrase: 'a Claude Code start',
  pointerWaitMs: 0,
}

/**
 * The part of a launcher's text that serves a chat which shows nobody why a server did not start: one tool, `codebook_status`, whose answer is the sentence, until the chat closes its side. The launcher is one file without a dependency, so it cannot use {@link serveWithoutWindow}, which does the same for the bridge.
 * It says of its list of tools that Codex must not keep it for later chats ({@link CODEX_TOOL_CACHE_CAPABILITY}), and that it has no other method, which is how Codex finds out that the server speaks the older handshake. Called by {@link goneText}.
 * @returns The launcher's `serveSentence` function, ending with a line break.
 * @example quietServerText().includes('const serveSentence = (sentence) => {') // => true
 */
const quietServerText =
  (): string => `// This chat shows nobody why a server did not start, so it gets a server with one tool that says it.
const serveSentence = (sentence) => {
  process.stderr.write(sentence + '\\n')
  const answers = {
    initialize: ({ protocolVersion }) => ({
      protocolVersion,
      capabilities: { tools: {}, experimental: { '${CODEX_TOOL_CACHE_CAPABILITY}': { cacheable: false } } },
      serverInfo: { name: 'codebook', version: 'launcher' },
      instructions: 'Call codebook_status first. It says why Codebook cannot serve this chat, and what the learner has to do.',
    }),
    ping: () => ({}),
    'tools/list': () => ({
      tools: [
        {
          name: 'codebook_status',
          description: 'Codebook cannot serve this chat, so this is the only tool for now. ' + sentence,
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        },
      ],
    }),
    'tools/call': () => ({ isError: true, content: [{ type: 'text', text: sentence }] }),
  }
  let rest = ''
  process.stdout.on('error', () => process.exit(1))
  process.stdin.setEncoding('utf8')
  process.stdin.on('error', () => process.exit(1))
  process.stdin.on('end', () => process.exit(0))
  process.stdin.on('data', (chunk) => {
    const lines = (rest + chunk).split('\\n')
    rest = lines.pop()
    for (const line of lines) {
      let request
      try {
        request = JSON.parse(line)
      } catch {
        continue
      }
      // A notification has no id and gets no answer.
      if (request?.id === undefined || typeof request.method !== 'string') continue
      const answer = Object.hasOwn(answers, request.method)
        ? { result: answers[request.method](request.params ?? {}) }
        : { error: { code: -32601, message: 'Method not found' } }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...answer }) + '\\n')
    }
  })
}
`

/**
 * The part of a launcher's text that says the host's gone sentence: to stderr, or to the chat itself when the host asks for that ({@link LauncherHost.answersOverMcp}). Called by {@link launcherText}.
 * @param host - The editor of the launcher.
 * @returns The launcher's `sayGone` function, ending with a line break.
 * @example goneText(CLAUDE_LAUNCHER_HOST).startsWith('const sayGone = () => {\n') // => true
 */
const goneText = (host: LauncherHost): string =>
  host.answersOverMcp
    ? `${quietServerText()}const sayGone = () => serveSentence(${JSON.stringify(host.goneSentence)})
`
    : `const sayGone = () => {
  process.stderr.write(${JSON.stringify(`${host.goneSentence}\n`)})
  process.exitCode = 1
}
`

/**
 * The part of a launcher's text that says that the bridge could not load, the same two ways as {@link goneText}; called by {@link bridgeStartText} for a launcher with a wait.
 * @param host - The editor of the launcher.
 * @returns The launcher's `sayLoadFailed` function, ending with a line break.
 * @example loadFailedText(host).startsWith('const sayLoadFailed = () => ') // => true
 */
const loadFailedText = (host: LauncherHost): string => {
  const sentence = `Codebook's ${host.label} bridge could not load; nothing ran. Reinstall or update Codebook in ${host.editor ?? host.label}, then reload the window.`
  return host.answersOverMcp
    ? `const sayLoadFailed = () => serveSentence(${JSON.stringify(sentence)})
`
    : `const sayLoadFailed = () => {
  fs.writeSync(2, ${JSON.stringify(`${sentence}\n`)})
  process.exit(1)
}
`
}

/**
 * The part of the launcher's text that finds the bridge file its pointer names and starts it, leaving `bridge` as the launcher's variable and ending with the line that says the host's gone sentence when there is none; called by {@link launcherText} for every host.
 * With `waitMs` of `0` it reads the pointer once and loads the bridge it names, as every release of the Claude Code launcher has, and those bytes never change. With a wait it reads the pointer again every {@link LAUNCHER_POINTER_POLL_MS} for up to `waitMs` while the pointer names a bridge file that is gone, because Antigravity starts the configured server at window load, which can come before the window's Codebook has pointed the launcher at the installation an update put in place of the removed one. The same wait covers a bridge file that the update removes after the launcher found it and before it loaded it: a load that fails because that file is gone (a missing module naming it is no such failure while the file stands) reads the pointer again for what is left of the wait. An unreadable pointer, one that names no path, or one that names something that is no regular file is not waited for: no refresh of the pointer is on its way for those, so the launcher says the host's gone sentence at once.
 * The launcher with a wait also ends a bridge that fails to load for a reason of its own (a broken bundle, a module it lost) with exit 1 and one line that names the editor and no path, because Node's own report of that error prints a require stack with this machine's folders; the Claude Code launcher lets that error surface as it always has.
 * @param host - The editor of the launcher: its wait ({@link LauncherHost.pointerWaitMs}, `0` for none) and the words of a bridge that cannot load.
 * @returns The launcher's source lines, each ending with a line break.
 * @example bridgeStartText(CLAUDE_LAUNCHER_HOST).startsWith('let bridge\n') // => true, the Claude Code launcher's lookup
 */
const bridgeStartText = (host: LauncherHost): string => {
  const waitMs = host.pointerWaitMs ?? LAUNCHER_POINTER_WAIT_MS
  return waitMs <= 0
    ? `let bridge
try {
  const pointer = readPointer(path.join(__dirname, 'current.json'))
  const named = pointer === undefined ? undefined : JSON.parse(pointer).bridge
  if (typeof named === 'string' && fs.statSync(named).isFile()) bridge = named
} catch {
  // An unreadable pointer or a bridge that is gone reads as one sentence below.
}
if (bridge === undefined) sayGone()
else {
  try {
    require(bridge)
  } catch (error) {
    // Only a bridge file that cannot be loaded reads as gone; any other error is the bridge's own and surfaces as it is.
    const loadFailureCodes = ['MODULE_NOT_FOUND', 'ENOENT', 'EACCES', 'EISDIR']
    if (!loadFailureCodes.includes(error?.code) || isReadableFile(bridge))
      throw error
    sayGone()
  }
}
`
    : `// ${host.pointerWaitReason ?? DEFAULT_POINTER_WAIT_REASON}, which can come before that window's Codebook has pointed this launcher at the installation an update put in place of the removed one: a pointer that names a bridge file that is gone is read again for a while before it reads as gone.
const POINTER_WAIT_MS = ${waitMs}
const POINTER_POLL_MS = ${LAUNCHER_POINTER_POLL_MS}
let bridge
// Reads the pointer once: sets bridge when it names a bridge file, and answers true only when that file is gone, the one state a later read can change.
const lookUpBridge = () => {
  let named
  try {
    const pointer = readPointer(path.join(__dirname, 'current.json'))
    named = pointer === undefined ? undefined : JSON.parse(pointer).bridge
  } catch {
    // An unreadable pointer reads as one sentence below, at once.
    return false
  }
  if (typeof named !== 'string') return false
  try {
    if (fs.statSync(named).isFile()) bridge = named
    return false
  } catch (error) {
    return error?.code === 'ENOENT'
  }
}
const waitEndsAt = Date.now() + POINTER_WAIT_MS
// Reads the pointer, and again every POINTER_POLL_MS while it names a bridge file that is gone, until the wait ends.
const lookUpBridgeWithinWait = () => {
  let isBridgeGone = lookUpBridge()
  while (isBridgeGone && Date.now() < waitEndsAt) {
    // A pause that blocks this process, which has nothing else to do until it knows its bridge.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, POINTER_POLL_MS)
    isBridgeGone = lookUpBridge()
  }
}
// One line without a path, written before the exit: Node's own report of a load error prints a require stack that names this machine's folders.
${loadFailedText(host)}const startBridge = () => {
  if (bridge === undefined) return sayGone()
  try {
    require(bridge)
  } catch (error) {
    // An update that removed the bridge file after it was found and before it was loaded: the pointer is read again for what is left of the wait. A module the bridge itself requires that is missing leaves the bridge file standing, and is the bridge's own error below.
    const isBridgeFileGone =
      ['MODULE_NOT_FOUND', 'ENOENT'].includes(error?.code) && !fs.existsSync(bridge)
    if (isBridgeFileGone && Date.now() < waitEndsAt) {
      bridge = undefined
      lookUpBridgeWithinWait()
      return startBridge()
    }
    // Only a bridge file that cannot be loaded reads as gone; any other error is the bridge's own and reads as a bridge that could not load.
    const loadFailureCodes = ['MODULE_NOT_FOUND', 'ENOENT', 'EACCES', 'EISDIR']
    if (!loadFailureCodes.includes(error?.code) || isReadableFile(bridge))
      return sayLoadFailed()
    sayGone()
  }
}
lookUpBridgeWithinWait()
startBridge()
`
}

/**
 * The text of the launcher: plain CommonJS with no dependency, so any Node can run it and no Codebook update changes it.
 * A host whose chat shows nobody why a server did not start ({@link LauncherHost.answersOverMcp}) gets both sentences below as the answer of a tool instead ({@link quietServerText}).
 * It ends at once for a start that carries the setup-check variable, a health check that Codebook's setup ran (a `claude mcp` command for Claude Code; any value of the variable, the empty one too), says the host's gone sentence ({@link CLAUDE_LAUNCHER_GONE_SENTENCE} for Claude Code) and exits 1 when `current.json` is unreadable (also no regular file, or larger than {@link CLAUDE_MCP_RECORD_LIMIT_BYTES}) or names a file that is gone or that cannot be loaded (also one that vanished or lost its read right after the pointer was read), and otherwise loads that bridge file, which reads the agent folder from the same `process.argv`. A launcher whose host waits ({@link LauncherHost.pointerWaitMs}) reads a pointer that names a gone file again first, and again when the file it found is gone before it loaded it ({@link bridgeStartText}). An error of the bridge's own code never reads as "not installed": the Claude Code launcher lets it surface as Node prints it, and a launcher with a wait ends with exit 1 and one line without a path that says the bridge could not load ({@link bridgeStartText}).
 */
const launcherText = (host: LauncherHost): string => `'use strict'
// Starts the ${host.label} bridge of the Codebook installation that loaded last. Codebook writes this file; do not edit it.
const fs = require('node:fs')
const path = require('node:path')
// ${host.setupCheckStarter ?? DEFAULT_SETUP_CHECK_STARTER} may start this server as a health check, which is no chat session.
if (process.env.${CLAUDE_SETUP_CHECK_ENV} !== undefined) process.exit(0)
const isReadableFile = (file) => {
  try {
    fs.accessSync(file, fs.constants.R_OK)
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}
${goneText(host)}// One open of a regular file, read with a bound: a pipe or a huge file in the pointer's place must not hold ${host.startPhrase ?? DEFAULT_START_PHRASE}.
const readPointer = (file) => {
  const descriptor = fs.openSync(
    file,
    fs.constants.O_RDONLY |
      (fs.constants.O_NONBLOCK || 0) |
      (fs.constants.O_NOFOLLOW || 0),
  )
  try {
    const status = fs.fstatSync(descriptor)
    if (!status.isFile() || status.size > ${CLAUDE_MCP_RECORD_LIMIT_BYTES})
      return undefined
    return fs.readFileSync(descriptor, 'utf8')
  } finally {
    fs.closeSync(descriptor)
  }
}
${bridgeStartText(host)}`

/**
 * The bridge file one installation of Codebook lets the launcher start; the Claude Code extension's and Antigravity's launchers both start it.
 * @param extensionPath - The install folder of Codebook.
 * @returns The path of its `dist/claudeMcpBridge.js`.
 * @example claudeBridgePath('/ext/codebook-0.2.156') // => '/ext/codebook-0.2.156/dist/claudeMcpBridge.js'
 */
export const claudeBridgePath = (extensionPath: string): string =>
  join(extensionPath, 'dist', 'claudeMcpBridge.js')

/**
 * The folder in Codebook's private storage that holds everything one editor's stdio entry needs: the receipt, the launcher, its pointer and the lock of the setup.
 * @param storageRoot - Codebook's private storage.
 * @param host - The editor the entry is for; the Claude Code extension when left out.
 * @returns The folder's path.
 * @example claudeMcpFolder('/storage') // => '/storage/claude-mcp'
 */
export const claudeMcpFolder = (
  storageRoot: string,
  host: LauncherHost = CLAUDE_LAUNCHER_HOST,
): string => join(storageRoot, host.folderName)

/**
 * The launcher file one editor's entry runs, which stays the same path through every update of Codebook.
 * @param storageRoot - Codebook's private storage.
 * @param host - The editor the entry is for; the Claude Code extension when left out.
 * @returns The launcher's path.
 * @example claudeLauncherPath('/storage') // => '/storage/claude-mcp/launcher.cjs'
 */
export const claudeLauncherPath = (
  storageRoot: string,
  host: LauncherHost = CLAUDE_LAUNCHER_HOST,
): string => join(claudeMcpFolder(storageRoot, host), 'launcher.cjs')

/** The pointer the launcher reads: the bridge file of the installation that wrote it last. */
const claudeBridgePointerPath = (
  storageRoot: string,
  host: LauncherHost,
): string => join(claudeMcpFolder(storageRoot, host), 'current.json')

/** The mode bits that let a group or others write a file; a file with one of them set is no file only its owner can change. */
const GROUP_OR_OTHERS_WRITE_BITS = 0o022

/** The mode bits that give a group or others any right on a folder, which is every right another account can have there; a `bigint`, as the folder step reads modes. */
const GROUP_OR_OTHERS_ANY_BITS = 0o077n

/**
 * Tells whether a path holds a file Codebook can trust for its bytes: a regular file with one name, owned by this user and writable by no other account, that holds exactly the given text, read without following a link; called by {@link placeClaudeLauncher} for the launcher and its pointer.
 * A link, or a second name (hard link) of a file another account can write, passes a comparison of bytes alone, so the file stands in the place of the program every session of the editor starts (Claude Code or Antigravity). So does a file of another user, or one whose own mode lets a group or others write it: a write handle another account opened while the folder was shared still reaches the file.
 * @param path - The launcher or its pointer.
 * @param text - What Codebook writes there.
 * @returns `true` only for a regular file with one name that holds `text` and, where the system has user ids (not Windows), belongs to this user and no group or others may write; `false` for a missing path, a link, any other kind of file, a second name, another owner, a mode with a group or others write bit, other bytes or a file that cannot be read.
 * @example await holdsPlainFileWithText('/storage/claude-mcp/current.json', '{"bridge":"/x.js"}') // => false for a link, true after a plain write
 */
async function holdsPlainFileWithText(
  path: string,
  text: string,
): Promise<boolean> {
  const file = await openWithoutFollowing(path).catch(() => undefined)
  if (file === undefined) return false
  try {
    const status = await file.stat()
    // The open lets a pipe or a folder through on some systems, and a second name shares its file with a path outside this folder.
    if (!status.isFile() || status.nlink !== 1) return false
    // Another user's file, or one a group or others may write, can change under an editor's start of the server although its bytes match now; Windows has no user ids and its mode bits say nothing of who writes.
    if (
      process.getuid !== undefined &&
      (status.uid !== process.getuid() ||
        (status.mode & GROUP_OR_OTHERS_WRITE_BITS) !== 0)
    )
      return false
    // A file of another size cannot hold the text, so it is not read: a huge file in this place costs no memory.
    if (status.size !== Buffer.byteLength(text)) return false
    return (await file.readFile('utf8')) === text
  } catch {
    return false
  } finally {
    await file.close().catch(() => undefined)
  }
}

/**
 * Tells whether the launcher's folder gave other accounts any right before the folder step limited it, read from the folder that step opened and limited, so the answer is about the very folder whose files are kept or written again: a group or others mode bit, or a macOS access control entry, which the step removed; where the system has no user ids (Windows) its mode bits say nothing.
 * @param limitedFolder - The answer of {@link makePrivateAgentFolder} for the launcher's folder.
 * @returns `true` for a folder whose mode before the limit gave a group or others any right, or that carried macOS access control entries; `false` for a folder the step made, a private one, or a system without user ids and without those entries.
 * @example wasOpenToOtherAccounts({ dev: 12n, ino: 3456n, modeBeforeLimit: 0o40770n, carriedAccessControlEntries: false }) // => true on macOS and Linux
 */
const wasOpenToOtherAccounts = ({
  modeBeforeLimit,
  carriedAccessControlEntries,
}: LimitedFolder): boolean =>
  carriedAccessControlEntries ||
  (process.getuid !== undefined &&
    (modeBeforeLimit & GROUP_OR_OTHERS_ANY_BITS) !== 0n)

/** How the refusals of the folder step name the launcher's folder: the learner reads "Codebook's launcher folder", not the name of the agent folder, whose refusals the folder step otherwise words; a real folder that took the path is told as such. */
const LAUNCHER_FOLDER_WORDING: PrivateFolderWording = {
  subject: "Codebook's launcher folder",
  saysAnotherFolderTookThePath: true,
}

/**
 * Makes the launcher and its pointer say what this installation writes, each file only when it is not already a plain file with those bytes.
 * Called by the Claude Code setup (also when no `claude` program was found, so the command the learner runs by hand works), by the Antigravity setup, and by the refresh at window load, where it is the only change an update of Codebook makes for either editor. Each file is replaced in one step, so a session of the editor that starts meanwhile reads a whole file; the pointer comes first, so the launcher never stands without it. A link or a second name at either path is replaced itself, never its target ({@link holdsPlainFileWithText}), and the folder is made private when it existed with wider rights. A folder that existed with any right for a group or others had its files open to that group or those others: another account may still hold a write handle on either file, so both are written again in this same call whatever their bytes, and the new file no old handle reaches. That mode is read from the folder the folder step opened and limited ({@link wasOpenToOtherAccounts}), not from an earlier look at the path, so a folder that took the path before the step is judged by its own mode.
 * The folder is made and limited to its owner through {@link makePrivateAgentFolder}, which opens it without following a link and changes its mode through that handle, and the path's own entry must still be that folder before each file is compared with its bytes, right before each file is written, and once more before the placement ends ({@link assertFolderEntryStands}). A link swapped in at the folder (also one that leads to the original folder moved elsewhere), or another folder, before one of those checks is refused with the sentence of {@link makePrivateAgentFolder}, which names "Codebook's launcher folder" and not the agent folder ({@link LAUNCHER_FOLDER_WORDING}): the folder that took the path keeps its mode and receives no further file, a file it already holds with the right bytes is not taken for Codebook's, and a file written before the swap stays in the original private folder that the swap moved away from the path. The folder step keeps the limited folder open until the placement's last check ({@link writeEntryFiles} runs inside it), so a folder that takes the path cannot get the limited folder's device and inode number meanwhile.
 * On macOS the folder step also removes the folder's access control entries, which a mode of 0o700 leaves in force, and a pointer or launcher that carries such entries (read with {@link carriesAccessControlEntries}) is treated like a folder that was open to other accounts: both files are written again in this same call, as new files that inherit no entry from the folder. Entries that cannot be read or removed refuse the placement with one sentence that names the folder and that step.
 * Three residuals are named, not closed:
 * - As for the agent folder, a swap that lands after one of those checks and before the comparison or the write right after it is not caught (also a swap that is put back before the next check, so the comparison read a file of the folder that took the path), because the comparison opens the file by its path, the temporary file's creation and the rename both go by path, and Node has no read, write or rename relative to an opened folder. What is guaranteed is that a swap that stands at a check is refused; nothing is claimed for the window between a check and the read or write right after it.
 * - The checks cover the pointer and the launcher only: the other files Codebook keeps in this folder, the entry's record (`entry.json`, written and removed by the setups and the removals) and the lock of the setup, are written and removed by their paths without them.
 * - A placement that fails after the folder step limited a folder that was open to other accounts (a full disk on the launcher's write, for one) forgets that the folder was shared: nothing in the folder records it, so the next placement reads a private folder and keeps a file whose bytes match. That is accepted because every file Codebook writes there is created with mode 0o600, and {@link holdsPlainFileWithText} refuses a file that a group or others may write, that another user owns or that has a second name: a write handle another account opened while the folder was shared still reaches a kept file only when that file's own mode let a group or others write it then and was tightened again since.
 * @param storageRoot - Codebook's private storage.
 * @param bridgePath - The absolute path of this installation's `dist/claudeMcpBridge.js`.
 * @param host - The editor the launcher is for; the Claude Code extension when left out. Antigravity's setup passes its own, so its launcher, pointer and folder are separate files.
 * @throws The sentence of {@link makePrivateAgentFolder}, naming the launcher's folder, when a link or a file stands at the folder (also a link that leads nowhere), when another folder than the limited one stands there at a check, or when nothing stands there any more; an error that names the folder and keeps the system's `code` when the folder cannot be opened or its mode cannot be set (Codebook does not own it); on macOS, the sentence that names the folder and the step when the access control entries of the folder or its files cannot be read or removed; what a look at the folder throws for another reason; what a file's write throws.
 * @example await placeClaudeLauncher('/storage', '/ext/codebook-0.2.156/dist/claudeMcpBridge.js')
 */
export async function placeClaudeLauncher(
  storageRoot: string,
  bridgePath: string,
  host: LauncherHost = CLAUDE_LAUNCHER_HOST,
): Promise<void> {
  const folder = claudeMcpFolder(storageRoot, host)
  const entryFiles: EntryFiles = [
    [
      claudeBridgePointerPath(storageRoot, host),
      JSON.stringify({ bridge: bridgePath }),
    ],
    [claudeLauncherPath(storageRoot, host), launcherText(host)],
  ]
  // The folder is opened without following a link and limited through that handle, which stays open while the files are placed; the open flags are the system's own (`undefined` takes the default), and the refusals name the launcher's folder.
  await makePrivateAgentFolder(
    folder,
    undefined,
    LAUNCHER_FOLDER_WORDING,
    (limitedFolder) => writeEntryFiles(folder, limitedFolder, entryFiles),
  )
}

/** The pointer and the launcher, each with the text Codebook writes there, in the order they are placed: the pointer first, so the launcher never stands without it. */
type EntryFiles = readonly (readonly [path: string, text: string])[]

/**
 * Places the pointer and the launcher in the launcher's folder, which the folder step limited and still holds open; called by {@link placeClaudeLauncher} through {@link makePrivateAgentFolder}, after every check of the folder step passed.
 * @param folder - The launcher's folder.
 * @param limitedFolder - The folder step's answer for it.
 * @param entryFiles - The pointer and the launcher with their texts ({@link EntryFiles}).
 * @throws What {@link assertFolderEntryStands} throws when the folder's path no longer names the limited folder at a check; the refusal of {@link carriesAccessControlEntries}; what a file's write throws.
 * @example await writeEntryFiles('/storage/claude-mcp', limitedFolder, [['/storage/claude-mcp/current.json', '{"bridge":"/x.js"}'], ['/storage/claude-mcp/launcher.cjs', launcherText(host)]])
 */
async function writeEntryFiles(
  folder: string,
  limitedFolder: LimitedFolder,
  entryFiles: EntryFiles,
): Promise<void> {
  // Every file here goes by the folder's path, so the path's own entry must still be the limited folder before each step that reads or writes there.
  const assertFolderStands = (): Promise<void> =>
    assertFolderEntryStands(folder, limitedFolder, LAUNCHER_FOLDER_WORDING)
  // Decided once, from the folder before the limit (a later placement no longer sees it) and from the files as they stand: a file with macOS access control entries can be changed by another account whatever its bytes are now.
  const mustRewriteBoth =
    wasOpenToOtherAccounts(limitedFolder) ||
    (await carriesAccessControlEntries(
      entryFiles.map(([path]) => path),
      { subject: LAUNCHER_FOLDER_WORDING.subject, directory: folder },
    ))
  for (const [path, text] of entryFiles) {
    // Checked before the comparison too: a folder that took the path and already holds a file with these bytes would otherwise pass for Codebook's.
    await assertFolderStands()
    if (mustRewriteBoth || !(await holdsPlainFileWithText(path, text))) {
      // Checked again right before the write: a folder swapped in since the check above, or since the write before, would receive this file.
      await assertFolderStands()
      await atomicPrivateBytes(path, text)
    }
  }
  // A folder swapped in after the last write would leave the editor's entry without its pointer or launcher, so the placement ends only while the limited folder stands.
  await assertFolderStands()
}

/**
 * Tells whether a setup (Claude Code's or Antigravity's) placed a launcher in this storage, which is what the refresh at window load keeps current.
 * @param storageRoot - Codebook's private storage.
 * @param host - The editor whose launcher is looked for; the Claude Code extension when left out.
 * @returns `true` when the launcher file exists.
 * @example await hasClaudeLauncher('/storage') // => false before the first setup
 */
export const hasClaudeLauncher = (
  storageRoot: string,
  host: LauncherHost = CLAUDE_LAUNCHER_HOST,
): Promise<boolean> =>
  access(claudeLauncherPath(storageRoot, host)).then(
    () => true,
    () => false,
  )

/**
 * Brings the launcher's pointer to this installation, under the lock the setup and the removal hold, when a launcher stands; called by the window-load refresh of the Claude Code setup and of the Antigravity setup.
 * Why the lock: a window that read "launcher stands" before another window's removal ended would write the launcher again after the removal took it away, and a folder that is a link is refused by the lock, so nothing is written through it. The refresh never waits for another window: a held lock is skipped, since that window writes the current files or removes them.
 * @param storageRoot - Codebook's private storage.
 * @param bridgePath - The absolute path of this installation's `dist/claudeMcpBridge.js`.
 * @param host - The editor whose launcher it is; the Claude Code extension when left out.
 * @returns `true` when a launcher stood (also when another window's hold made this refresh skip it), `false` when none stood, before or inside the lock.
 * @throws What the lock refuses for another reason than a hold (a folder that is no real folder) and what placing the launcher throws.
 * @example await refreshClaudeLauncher('/storage', '/ext/dist/claudeMcpBridge.js') // => false for a storage that never ran the setup
 */
export async function refreshClaudeLauncher(
  storageRoot: string,
  bridgePath: string,
  host: LauncherHost = CLAUDE_LAUNCHER_HOST,
): Promise<boolean> {
  // The cheap look comes first: a storage that never ran the setup gets no folder and no lock.
  if (!(await hasClaudeLauncher(storageRoot, host))) return false
  try {
    return await withStorageLock(
      claudeMcpFolder(storageRoot, host),
      async () => {
        // A removal of another window may have taken the launcher away since the look above: it stays away.
        const isStanding = await hasClaudeLauncher(storageRoot, host)
        if (isStanding) await placeClaudeLauncher(storageRoot, bridgePath, host)
        return isStanding
      },
    )
  } catch (error) {
    // Another window at work on the setup is no failure: it writes the current files or removes them.
    if (error instanceof StorageLockHeldError) return true
    throw error
  }
}
