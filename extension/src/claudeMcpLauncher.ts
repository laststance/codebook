import { access, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'

import {
  CLAUDE_MCP_RECORD_LIMIT_BYTES,
  CLAUDE_MCP_SERVER_NAME,
  CLAUDE_SETUP_CHECK_ENV,
  LAUNCHER_POINTER_POLL_MS,
  LAUNCHER_POINTER_WAIT_MS,
} from './constants'
import { atomicPrivateBytes } from './utils/atomicPrivateBytes'
import {
  assertAgentFolderStands,
  makePrivateAgentFolder,
  refuseUnresolvedFolder,
  type FolderIdentity,
  type PrivateFolderWording,
} from './utils/makePrivateAgentFolder'
import { openWithoutFollowing } from './utils/openWithoutFollowing'
import { StorageLockHeldError } from './utils/storageLockHeldError'
import { withStorageLock } from './utils/withStorageLock'

/** What the launcher writes to stderr, and so what a Claude Code session shows for the `codebook` server, when Codebook is gone from the place the server points at: no path of this machine, and the two ways out. */
export const CLAUDE_LAUNCHER_GONE_SENTENCE = `Codebook is no longer installed where this MCP server points. Run Codebook: Set Up AI Chat in VS Code, or remove this server with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} --scope user.`

/**
 * What differs between the editors whose stdio MCP entry starts a launcher of this kind: the folder in Codebook's private storage that holds it, which editor's bridge the file names in its own first comment, and the sentence it writes when Codebook is gone. The Claude Code extension and Antigravity IDE each have one ({@link CLAUDE_LAUNCHER_HOST}), so removing one editor's setup never touches the other's launcher.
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
}

/** What the launcher's comment on the setup-check variable names as the starter of a health check when the editor's {@link LauncherHost} gives none. */
const DEFAULT_SETUP_CHECK_STARTER = "A command of Codebook's setup"

/** What the launcher's comment on the pointer read names as one start of the server when the editor's {@link LauncherHost} gives none. */
const DEFAULT_START_PHRASE = 'a start of this server'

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
 * The part of the launcher's text that finds the bridge file its pointer names and starts it, leaving `bridge` as the launcher's variable and ending with the line that says the host's gone sentence when there is none; called by {@link launcherText} for every host.
 * With `waitMs` of `0` it reads the pointer once and loads the bridge it names, as every release of the Claude Code launcher has, and those bytes never change. With a wait it reads the pointer again every {@link LAUNCHER_POINTER_POLL_MS} for up to `waitMs` while the pointer names a bridge file that is gone, because Antigravity starts the configured server at window load, which can come before the window's Codebook has pointed the launcher at the installation an update put in place of the removed one. The same wait covers a bridge file that the update removes after the launcher found it and before it loaded it: a load that fails because that file is gone (a missing module naming it is no such failure while the file stands) reads the pointer again for what is left of the wait. An unreadable pointer, one that names no path, or one that names something that is no regular file is not waited for: no refresh of the pointer is on its way for those, so the launcher says the host's gone sentence at once.
 * The launcher with a wait also ends a bridge that fails to load for a reason of its own (a broken bundle, a module it lost) with exit 1 and one line that names the editor and no path, because Node's own report of that error prints a require stack with this machine's folders; the Claude Code launcher lets that error surface as it always has.
 * @param waitMs - The longest wait for a pointer that names a bridge file that is gone; `0` for none.
 * @param label - The editor as the load-failure line of a launcher with a wait names it ({@link LauncherHost.label}).
 * @returns The launcher's source lines, each ending with a line break.
 * @example bridgeStartText(0, 'Claude Code').startsWith('let bridge\n') // => true, the Claude Code launcher's lookup
 */
const bridgeStartText = (waitMs: number, label: string): string =>
  waitMs <= 0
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
    : `// Antigravity starts this server at window load, which can come before that window's Codebook has pointed this launcher at the installation an update put in place of the removed one: a pointer that names a bridge file that is gone is read again for a while before it reads as gone.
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
const sayLoadFailed = () => {
  fs.writeSync(2, ${JSON.stringify(`Codebook's ${label} bridge could not load; nothing ran. Reinstall or update Codebook in ${label}, then reload the window.\n`)})
  process.exit(1)
}
const startBridge = () => {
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

/**
 * The text of the launcher: plain CommonJS with no dependency, so any Node can run it and no Codebook update changes it.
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
const sayGone = () => {
  process.stderr.write(${JSON.stringify(`${host.goneSentence}\n`)})
  process.exitCode = 1
}
// One open of a regular file, read with a bound: a pipe or a huge file in the pointer's place must not hold ${host.startPhrase ?? DEFAULT_START_PHRASE}.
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
${bridgeStartText(host.pointerWaitMs ?? LAUNCHER_POINTER_WAIT_MS, host.label)}`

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

/** The mode bits that give a group or others any right on a folder, which is every right another account can have there. */
const GROUP_OR_OTHERS_ANY_BITS = 0o077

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
 * Tells whether a folder exists with any right for a group or others, which is looked at before {@link placeClaudeLauncher} makes it private; where the system has no user ids (Windows) its mode bits say nothing, so the answer is `false`.
 * @param folder - The folder of the editor's entry.
 * @returns `true` for an existing folder whose mode gives a group or others any right; `false` for a missing folder, a private one, or a system without user ids.
 * @example await folderWasOpenToOtherAccounts('/storage/claude-mcp') // => false before the first setup
 */
async function folderWasOpenToOtherAccounts(folder: string): Promise<boolean> {
  const status = await stat(folder).catch(() => undefined)
  return (
    process.getuid !== undefined &&
    status !== undefined &&
    (status.mode & GROUP_OR_OTHERS_ANY_BITS) !== 0
  )
}

/** How the refusals of the folder step name the launcher's folder: the learner reads "Codebook's launcher folder", not the name of the agent folder, whose refusals the folder step otherwise words; a real folder that took the path is told as such. */
const LAUNCHER_FOLDER_WORDING: PrivateFolderWording = {
  subject: "Codebook's launcher folder",
  saysAnotherFolderTookThePath: true,
}

/**
 * Refuses the write that is about to happen when the launcher's folder path no longer names the folder that was limited; called by {@link placeClaudeLauncher} right before each file it writes.
 * @param folder - The entry's folder in Codebook's private storage.
 * @param limitedFolder - The identity of the folder that {@link makePrivateAgentFolder} limited.
 * @throws The folder's sentence ({@link LAUNCHER_FOLDER_WORDING}) when a link, a file or another folder stands at the path, also when a link leads nowhere (the resolution's raw `ENOENT` is worded); what the look throws for another reason.
 * @example await assertLauncherFolderStands('/storage/claude-mcp', limitedFolder)
 */
async function assertLauncherFolderStands(
  folder: string,
  limitedFolder: FolderIdentity,
): Promise<void> {
  const resolved = await realpath(folder).catch((error: unknown) =>
    refuseUnresolvedFolder(folder, error, LAUNCHER_FOLDER_WORDING),
  )
  await assertAgentFolderStands(
    folder,
    resolved,
    limitedFolder,
    LAUNCHER_FOLDER_WORDING,
  )
}

/**
 * Makes the launcher and its pointer say what this installation writes, each file only when it is not already a plain file with those bytes.
 * Called by the Claude Code setup (also when no `claude` program was found, so the command the learner runs by hand works), by the Antigravity setup, and by the refresh at window load, where it is the only change an update of Codebook makes for either editor. Each file is replaced in one step, so a session of the editor that starts meanwhile reads a whole file; the pointer comes first, so the launcher never stands without it. A link or a second name at either path is replaced itself, never its target ({@link holdsPlainFileWithText}), and the folder is made private when it existed with wider rights. A folder that existed with any right for a group or others had its files open to that group or those others: another account may still hold a write handle on either file, so both are written again whatever their bytes, and the new file no old handle reaches.
 * The folder is made and limited to its owner through {@link makePrivateAgentFolder}, which opens it without following a link and changes its mode through that handle, and the path must still name that folder right before each file is written ({@link assertLauncherFolderStands}). A link swapped in at the folder before the folder step, or between the two writes, is refused with the sentence of {@link makePrivateAgentFolder}, which names "Codebook's launcher folder" and not the agent folder ({@link LAUNCHER_FOLDER_WORDING}), before the next write: the folder the link leads to keeps its mode and receives no file, and a file written before the swap stays in the original private folder that the swap moved away from the path.
 * Residual, as for the agent folder: a swap that lands after one of those checks and before its write is not caught, because the temporary file's creation and the rename both go by path and Node has no write or rename relative to an opened folder. What is guaranteed is that a swap before each check is refused; nothing is claimed for the window between a check and its write.
 * @param storageRoot - Codebook's private storage.
 * @param bridgePath - The absolute path of this installation's `dist/claudeMcpBridge.js`.
 * @param host - The editor the launcher is for; the Claude Code extension when left out. Antigravity's setup passes its own, so its launcher, pointer and folder are separate files.
 * @throws The sentence of {@link makePrivateAgentFolder}, naming the launcher's folder, when a link or a file stands at the folder (also a link that leads nowhere), or when another folder than the limited one stands there before a write; an error that names the folder and keeps the system's `code` when the folder cannot be opened or its mode cannot be set (Codebook does not own it); what a file's write throws.
 * @example await placeClaudeLauncher('/storage', '/ext/codebook-0.2.156/dist/claudeMcpBridge.js')
 */
export async function placeClaudeLauncher(
  storageRoot: string,
  bridgePath: string,
  host: LauncherHost = CLAUDE_LAUNCHER_HOST,
): Promise<void> {
  const folder = claudeMcpFolder(storageRoot, host)
  // Looked at before the folder step, which limits the mode and so hides that another account could reach the files here.
  const wasOpenToOtherAccounts = await folderWasOpenToOtherAccounts(folder)
  // The folder is opened without following a link, so a link swapped in since the look is refused and the mode change never reaches the folder it leads to.
  // The open flags are the system's own (`undefined` takes the default); the refusals name the launcher's folder.
  const limitedFolder = await makePrivateAgentFolder(
    folder,
    undefined,
    LAUNCHER_FOLDER_WORDING,
  )
  for (const [path, text] of [
    [
      claudeBridgePointerPath(storageRoot, host),
      JSON.stringify({ bridge: bridgePath }),
    ],
    [claudeLauncherPath(storageRoot, host), launcherText(host)],
  ] as const)
    if (wasOpenToOtherAccounts || !(await holdsPlainFileWithText(path, text))) {
      // A folder swapped in since the folder step, or since the write before, would receive this file: refused before it is written.
      await assertLauncherFolderStands(folder, limitedFolder)
      await atomicPrivateBytes(path, text)
    }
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
