import { constants, type BigIntStats } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  open,
  realpath,
  stat,
  type FileHandle,
} from 'node:fs/promises'

import { PRIVATE_DIRECTORY_MODE } from '../constants'

import { clearFolderAccessControl } from './clearFolderAccessControl'
import { describeNoStorageFolder } from './describeNoStorageFolder'
import { systemErrorCode } from './systemErrorCode'

/** The open flags of this system that {@link makePrivateAgentFolder} uses. A system without a flag does not define it: Windows has neither `O_NOFOLLOW` nor `O_DIRECTORY`. */
type FolderOpenConstants = {
  O_RDONLY: number
  O_DIRECTORY?: number
  O_NOFOLLOW?: number
}

/** The device and the inode number of a folder, which tell it from another folder at the same path. */
export type FolderIdentity = Pick<BigIntStats, 'dev' | 'ino'>

/** The folder that {@link makePrivateAgentFolder} limited: its identity, and the mode that folder had before the limit, read from the folder that was limited and not from an earlier look at its path, so that a caller can tell whether other accounts could reach that very folder until then. */
export type LimitedFolder = FolderIdentity & {
  modeBeforeLimit: BigIntStats['mode']
  /** Whether the folder carried macOS access control entries, which the folder step removed ({@link clearFolderAccessControl}): until then other accounts could reach it through them whatever its mode said. Always `false` off macOS. */
  carriedAccessControlEntries: boolean
}

/** What a mode change of the folder found and holds: the folder's identity and its mode before the limit, and the opened folder, which stays open until {@link makePrivateAgentFolder} ends so that no other folder can take that identity meanwhile; no opened folder where the system cannot open one without following a link (Windows). */
type FolderLimit = {
  limit: Omit<LimitedFolder, 'carriedAccessControlEntries'>
  heldFolder?: Pick<FileHandle, 'close'>
}

/** What a look at a path tells: whether a link stands there, and whether a real folder does. */
type StandingAtPath = Pick<BigIntStats, 'isSymbolicLink' | 'isDirectory'>

/**
 * How the refusals of {@link makePrivateAgentFolder} name the folder they are about. The agent folder is the one folder a learner meets under that name; the folder of another entry gives its own wording, so that a learner never reads the agent folder's name for a folder that holds something else.
 */
export interface PrivateFolderWording {
  /** What the folder is, as each sentence begins: "Agent folder" or "Codebook's launcher folder". */
  subject: string
  /** Words a real folder that took the path after the look at it, or after the folder was limited, as another folder that took it. Left out, the sentence says that what stands at the path is no folder, which is the agent folder's sentence and which the tests of its start pin. */
  saysAnotherFolderTookThePath?: boolean
}

/** The wording of the agent folder, which every caller that gives none gets. */
const AGENT_FOLDER_WORDING: PrivateFolderWording = { subject: 'Agent folder' }

/** What a look finds at a path that vanished after it, so that its refusal words a folder and not a link. */
const NOT_A_LINK: StandingAtPath = {
  isSymbolicLink: () => false,
  isDirectory: () => false,
}

/** The system errors with which an open that follows no link refuses a path that became a link (`ELOOP`) or a file (`ENOTDIR`, which Linux also answers for a link when the open asks for a folder). */
const OPEN_REFUSAL_CODES: ReadonlySet<string> = new Set(['ELOOP', 'ENOTDIR'])

/** The system errors with which the system says the account may not open the folder (`EACCES`) or change its mode (`EPERM`); the error of a call on an opened folder carries no path, so these two are worded with it. */
const ACCESS_REFUSAL_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES'])

/** The system errors with which resolving a path says that nothing leads anywhere any more: a link to nothing (`ENOENT`), or links that lead round (`ELOOP`). */
const RESOLUTION_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'ENOENT',
  'ELOOP',
])

/**
 * Tells whether two looks name one folder: the same device and the same inode number; called wherever a folder found at the path is compared with the one looked at or limited.
 * @param seen - The identity found now.
 * @param expected - The identity of the folder that was looked at or limited.
 * @returns `true` only when both numbers are equal.
 * @example isSameFolder({ dev: 12n, ino: 3456n }, { dev: 12n, ino: 3456n }) // => true
 */
const isSameFolder = (
  seen: FolderIdentity,
  expected: FolderIdentity,
): boolean => seen.dev === expected.dev && seen.ino === expected.ino

/**
 * Words the refusal of the folder's path when no real folder that Codebook limited stands there; called by {@link makePrivateAgentFolder} wherever it finds a link, a file or another folder.
 * @param directory - The folder's path.
 * @param standing - What stands at the path, looked at without following a link.
 * @param wording - How the folder is named.
 * @returns The error with the sentence of {@link describeNoStorageFolder}; for a real folder that took the path, and a wording that asks for it, the sentence that says another folder took the path.
 * @example throw noAgentFolder('/storage/agent', await lstat('/storage/agent'), AGENT_FOLDER_WORDING)
 */
function noAgentFolder(
  directory: string,
  standing: StandingAtPath,
  wording: PrivateFolderWording,
): Error {
  // A real folder is no link and no file: where the wording asks for it, the learner is told that the folder was replaced, not that no folder stands there.
  if (
    wording.saysAnotherFolderTookThePath &&
    !standing.isSymbolicLink() &&
    standing.isDirectory()
  )
    return new Error(
      `${wording.subject} changed while Codebook was working in it: ${directory}. Another folder took that path. Try again, and if it happens again, stop whatever replaces that folder.`,
    )
  return new Error(
    describeNoStorageFolder(wording.subject, directory, standing),
  )
}

/**
 * Names the folder in the refusal of a system call that carries no path, so that the learner reads which folder to fix; called by {@link restrictOpenedFolder} for what the open and the mode change of the opened folder throw.
 * @param directory - The folder's path.
 * @param error - What the call threw.
 * @param wording - How the folder is named.
 * @returns A new error that names the folder and the system's own words and keeps the system's `code` and the original as `cause`, when the call said the account may not open the folder or change its mode; the error itself otherwise.
 * @example throw namedAccessRefusal('/storage/claude-mcp', Object.assign(new Error('EPERM: operation not permitted, fchmod'), { code: 'EPERM' }), { subject: "Codebook's launcher folder" })
 */
function namedAccessRefusal(
  directory: string,
  error: unknown,
  wording: PrivateFolderWording,
): unknown {
  if (
    !(error instanceof Error) ||
    !ACCESS_REFUSAL_CODES.has(systemErrorCode(error))
  )
    return error
  // The code stays readable for a caller that branches on it.
  return Object.assign(
    new Error(
      `${wording.subject} could not be opened and limited to your account: ${directory}. The system said: ${error.message}. Your account needs to own that folder and be allowed to open it. Change that, or move the folder elsewhere, then try again.`,
      { cause: error },
    ),
    { code: systemErrorCode(error) },
  )
}

/**
 * Looks at the folder's own entry at its path without following a link there (a link in a parent of the path is followed), to tell what stands in the folder's place.
 * Called by {@link refuseUnresolvedFolder} after a resolution of the path that led nowhere, and by {@link assertFolderEntryStands} before each file Codebook compares or writes in the folder.
 * @param directory - The folder's path.
 * @param wording - How the folder is named.
 * @returns What stands at the path.
 * @throws The sentence that nothing stands at that path, for `ENOENT` only, the one case a retry can mend by making the folder again; what the look threw for any other reason (a link loop in a parent, no right to look), which names the path and keeps the system's `code`.
 * @example await lookAtFolderEntry('/storage/claude-mcp', { subject: "Codebook's launcher folder" }) // => the folder's BigIntStats
 */
async function lookAtFolderEntry(
  directory: string,
  wording: PrivateFolderWording,
): Promise<BigIntStats> {
  try {
    return await lstat(directory, { bigint: true })
  } catch (error) {
    // A loop or a refusal in a parent stays when the folder is made again, so only a missing path reads as gone.
    if (systemErrorCode(error) !== 'ENOENT') throw error
    throw new Error(
      `${wording.subject} is gone: ${directory}. Nothing stands at that path. Try again, and Codebook makes the folder again.`,
    )
  }
}

/**
 * Words what a failed resolution of the folder's path means for the learner: a link that leads nowhere or round, or a path that vanished, is the folder's refusal and not a raw `ENOENT: … realpath`.
 * Called by {@link makePrivateAgentFolder} at its end, where it resolves the path before it compares ({@link assertAgentFolderStands}).
 * @param directory - The folder's path.
 * @param error - What the resolution of the path threw.
 * @param wording - How the folder is named.
 * @throws The sentence of {@link describeNoStorageFolder} when a link or a file stands at the path; the sentence that says nothing stands there when the path vanished (`ENOENT` of the look); what the look threw for another reason, such as `ELOOP` of a parent or `EACCES`, with the path and its `code`; what the resolution threw when it threw for another reason than a path that leads nowhere.
 * @example const resolved = await realpath(folder).catch((error: unknown) => refuseUnresolvedFolder(folder, error, wording))
 */
async function refuseUnresolvedFolder(
  directory: string,
  error: unknown,
  wording: PrivateFolderWording,
): Promise<never> {
  if (!RESOLUTION_REFUSAL_CODES.has(systemErrorCode(error))) throw error
  throw noAgentFolder(
    directory,
    await lookAtFolderEntry(directory, wording),
    wording,
  )
}

/**
 * Looks at the agent path without following a link, the first step of {@link makePrivateAgentFolder} ({@link lookAtFolderToLimit}): a path that holds nothing is made, one that holds something is judged by what it is.
 * @param directory - The agent folder's path.
 * @returns What stands at the path; `undefined` when nothing does.
 * @throws What the look throws for any reason but a missing path (no right to look at it, a parent that is a file).
 * @example await lookAtAgentPath('/storage/agent') // => undefined for a first start
 */
async function lookAtAgentPath(
  directory: string,
): Promise<BigIntStats | undefined> {
  try {
    return await lstat(directory, { bigint: true })
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Looks at the folder's path before it is limited, the first step of {@link makePrivateAgentFolder}: a path that holds nothing gets the folder, made with its missing parents and looked at again, and a link or a file is refused.
 * The folder that is opened and limited next must be the one this look found, so that a folder that takes the path between the look and the open is never limited and trusted.
 * @param directory - The folder's path.
 * @param wording - How the folder is named in a refusal.
 * @returns What stands at the path, looked at without following a link: a real folder.
 * @throws The sentence of {@link describeNoStorageFolder} for a link or a file at the path; what the look or `mkdir` throws otherwise.
 * @example await lookAtFolderToLimit('/storage/agent', { subject: 'Agent folder' }) // => the folder's BigIntStats, after making it on a first start
 */
async function lookAtFolderToLimit(
  directory: string,
  wording: PrivateFolderWording,
): Promise<BigIntStats> {
  let standing = await lookAtAgentPath(directory)
  // Created only where nothing stands: a file there would make the creation throw its own `EEXIST`. The made folder is looked at, so the open is compared with it too.
  if (standing === undefined) {
    await mkdir(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE })
    standing = await lstat(directory, { bigint: true })
  }
  if (standing.isSymbolicLink() || !standing.isDirectory())
    throw noAgentFolder(directory, standing, wording)
  return standing
}

/**
 * Limits the folder to its owner through the folder itself, so that a path swapped for a link after the look is refused by the open and the mode change never reaches the folder a link leads to; called by {@link makePrivateAgentFolder} where the system has `O_NOFOLLOW` (Linux, macOS).
 * The opened folder must be the folder the look found: another real folder that took the path between the look and the open is refused before its mode changes, so it is never limited and trusted.
 * @param directory - The agent folder's path.
 * @param openFlags - The flags of the open: read only, a folder where the system can ask for one, and no link followed.
 * @param looked - What the look at the path found ({@link lookAtFolderToLimit}).
 * @param wording - How the folder is named in a refusal.
 * @returns The identity of the folder that was opened and limited, and its mode before the limit, read through the same handle; and that handle, still open, which the caller closes: while it is open, the folder's device and inode number cannot pass to another folder, also when the folder is removed.
 * @throws The sentence of {@link describeNoStorageFolder} for a path that is a link or a file when it is opened; the sentence that another folder took the path (for a wording that asks for it) when the opened folder is not the one looked at; an error that names the folder and keeps the system's `code` when the system says the account may not open the folder (`EACCES`) or change its mode (`EPERM`); what the open, the look or the mode change throws otherwise. The handle is closed before any of these.
 * @example await restrictOpenedFolder('/storage/agent', constants.O_RDONLY | constants.O_NOFOLLOW, looked, { subject: 'Agent folder' }) // => { limit: { dev: 12n, ino: 3456n, modeBeforeLimit: 16877n }, heldFolder: <the opened folder> }
 */
async function restrictOpenedFolder(
  directory: string,
  openFlags: number,
  looked: FolderIdentity,
  wording: PrivateFolderWording,
): Promise<FolderLimit> {
  const folder = await open(directory, openFlags).catch(
    async (error: unknown) => {
      // A path that became a link or a file since the look is no folder to limit.
      if (OPEN_REFUSAL_CODES.has(systemErrorCode(error)))
        throw noAgentFolder(
          directory,
          await lstat(directory).catch(() => NOT_A_LINK),
          wording,
        )
      throw namedAccessRefusal(directory, error, wording)
    },
  )
  try {
    const opened = await folder.stat({ bigint: true })
    // A system whose open cannot ask for a folder lets a file through here, and a folder that took the path since the look is not the one looked at: both are refused before the mode changes.
    if (!opened.isDirectory() || !isSameFolder(opened, looked))
      throw noAgentFolder(directory, opened, wording)
    await folder.chmod(PRIVATE_DIRECTORY_MODE)
    return {
      limit: { dev: opened.dev, ino: opened.ino, modeBeforeLimit: opened.mode },
      heldFolder: folder,
    }
  } catch (error) {
    await folder.close()
    // The mode change of an opened folder fails without the path.
    throw namedAccessRefusal(directory, error, wording)
  }
}

/**
 * Limits the folder to its owner by its path, on a system whose open cannot refuse a link (Windows): the path is looked at again without following a link first and must still name the folder the first look found, and {@link makePrivateAgentFolder} compares what the path names afterwards. A swap in between can send the change to another folder here, where a change of mode only turns the read-only attribute on or off.
 * @param directory - The agent folder's path.
 * @param looked - What the first look at the path found ({@link lookAtFolderToLimit}).
 * @param wording - How the folder is named in a refusal.
 * @returns The identity of the folder that was looked at, and its mode before the limit; no opened folder, since none was opened.
 * @throws The sentence of {@link describeNoStorageFolder} for a link or a file; the sentence that another folder took the path (for a wording that asks for it) when the path names another folder than the first look found; what the look or the mode change throws otherwise.
 * @example await restrictFolderByPath('C:\\storage\\agent', looked, { subject: 'Agent folder' }) // => { limit: { dev: 12n, ino: 3456n, modeBeforeLimit: 16895n } }
 */
async function restrictFolderByPath(
  directory: string,
  looked: FolderIdentity,
  wording: PrivateFolderWording,
): Promise<FolderLimit> {
  const current = await lstat(directory, { bigint: true })
  // A link, a file, or a folder that took the path since the first look is refused before the mode changes.
  if (
    current.isSymbolicLink() ||
    !current.isDirectory() ||
    !isSameFolder(current, looked)
  )
    throw noAgentFolder(directory, current, wording)
  await chmod(directory, PRIVATE_DIRECTORY_MODE)
  return {
    limit: {
      dev: current.dev,
      ino: current.ino,
      modeBeforeLimit: current.mode,
    },
  }
}

/**
 * Refuses a resolved agent path that no longer names the folder that was limited: the bearer descriptor is written through that resolution, so a folder put in the limited one's place after the checks would receive it.
 * Called by {@link makePrivateAgentFolder} at its end, and by the server start of every editor after it resolved the path and again right before it writes the descriptor.
 * @param directory - The agent folder's path, which the refusal names.
 * @param resolved - The path the descriptor is written through: the real path of `directory`.
 * @param limited - The identity of the folder that was limited ({@link makePrivateAgentFolder}'s answer).
 * @param wording - How the folder is named in a refusal; the agent folder when left out.
 * @throws The sentence of {@link describeNoStorageFolder} when the path now leads to another folder (the sentence that says another folder took the path, for a wording that asks for it, when a real folder stands there); what the look throws for a path that vanished.
 * @example await assertAgentFolderStands('/storage/agent', '/private/storage/agent', { dev: 12n, ino: 3456n })
 */
export async function assertAgentFolderStands(
  directory: string,
  resolved: string,
  limited: FolderIdentity,
  wording: PrivateFolderWording = AGENT_FOLDER_WORDING,
): Promise<void> {
  const named = await stat(resolved, { bigint: true })
  if (isSameFolder(named, limited)) return
  throw noAgentFolder(
    directory,
    await lstat(directory).catch(() => NOT_A_LINK),
    wording,
  )
}

/**
 * Refuses a folder whose own entry at its path is no longer the folder that was limited: a link there (also a link that leads to the limited folder moved elsewhere, which a resolution of the path would pass), a file, or another folder. A link in a parent of the path is followed, as {@link makePrivateAgentFolder} allows it.
 * Called by {@link placeClaudeLauncher} before each file it compares or writes in the launcher's folder and once more before it ends, because those files go by the folder's path and not by a resolved one ({@link assertAgentFolderStands} is the check for a caller that writes through the resolution); and by {@link makePrivateAgentFolder} around the macOS programs that read and remove the folder's access control entries by its path ({@link clearFolderAccessControl}).
 * @param directory - The folder's path, which the refusal names.
 * @param limited - The identity of the folder that was limited ({@link makePrivateAgentFolder}'s answer).
 * @param wording - How the folder is named in a refusal.
 * @throws The sentence of {@link describeNoStorageFolder} for a link or a file at the path; for a real folder that is not the limited one, the sentence that another folder took the path when the wording asks for it; the sentence that nothing stands at the path when it vanished; what the look throws for another reason (a link loop in a parent, no right to look), with the path and the system's `code`.
 * @example await assertFolderEntryStands('/storage/claude-mcp', limitedFolder, { subject: "Codebook's launcher folder", saysAnotherFolderTookThePath: true })
 */
export async function assertFolderEntryStands(
  directory: string,
  limited: FolderIdentity,
  wording: PrivateFolderWording,
): Promise<void> {
  const standing = await lookAtFolderEntry(directory, wording)
  // Looked at without following a link, a link is never a folder; a real folder must be the one that was limited.
  if (standing.isDirectory() && isSameFolder(standing, limited)) return
  throw noAgentFolder(directory, standing, wording)
}

/**
 * Makes the folder of Codebook's private connection descriptors and limits it to its owner, after a look that finds a real folder there.
 * The server start of every editor calls it before the bearer descriptor is written: a link at that path would send both the mode change and the descriptor to wherever the link leads. The path is looked at first and made only when nothing stands there, so a file there gets the sentence and not the system's `EEXIST` ({@link lookAtFolderToLimit}). The mode change goes through the folder opened without following a link ({@link restrictOpenedFolder}), so a link that takes the path after the look is refused, and the opened folder must be the one the look found, so a real folder that takes the path between the look and the open is refused before its mode changes; where the system cannot open that way the path is looked at again instead ({@link restrictFolderByPath}). Last, the path must still name the folder that was limited ({@link assertAgentFolderStands}), because the caller resolves it again; the caller compares its own resolution with the answer the same way.
 * On macOS a mode of 0o700 does not take away the rights of an access control entry (an inherited `everyone allow add_file,delete_child`, for one), so the folder's entries are removed right after the mode change, between checks that its path still names the limited folder ({@link clearFolderAccessControl}); a folder whose entries cannot be read or removed is refused, never passed.
 * The opened folder stays open until the function ends, after `whileHeld` when a caller gives one: while it is open, no folder that takes the path can get the limited folder's device and inode number, which a removed folder's number could otherwise pass on to, so every identity check of the caller that runs inside `whileHeld` compares with that very folder. A caller that checks later than that ({@link assertAgentFolderStands} of the server start) compares after the handle closed.
 * Another folder of Codebook's private storage that is made and limited the same way ({@link placeClaudeLauncher}'s) names itself in the refusals through `wording`, so the learner does not read "Agent folder" for it. A system call on the opened folder that fails without a path (`EACCES` of the open, `EPERM` of the mode change) is worded with the folder's path and the system's own words, and keeps its `code`; a link that leads nowhere at the end is the folder's sentence and not a raw `ENOENT` of the resolution ({@link refuseUnresolvedFolder}).
 * @param directory - The agent folder inside Codebook's private storage.
 * @param openConstants - The open flags of this system; `fs.constants` unless a test takes one away.
 * @param wording - How the folder is named in a refusal; the agent folder when left out.
 * @param whileHeld - The caller's work in the folder, which runs after every check passed and while the folder is still open; the folder is closed after it, also when it throws. Left out, the folder is closed before the function answers.
 * @returns The device and the inode number of the folder that was limited, which the path named at the end, so that a caller that resolves the path later can compare them; that folder's mode before the limit, read from the same folder; and whether it carried macOS access control entries; so that a caller can tell whether other accounts could reach it until then.
 * @throws The sentence of {@link describeNoStorageFolder} naming the folder when a link, a file or another folder than the one looked at or limited stands at the path; an error that names the folder and keeps `code` for `EACCES` and `EPERM`; the sentence of {@link clearFolderAccessControl} when its macOS access control entries cannot be read or removed; what `mkdir`, the open, the mode change or `whileHeld` throws otherwise.
 * @example await makePrivateAgentFolder('/storage/agent') // => { dev: 12n, ino: 3456n, modeBeforeLimit: 16832n, carriedAccessControlEntries: false }
 */
export async function makePrivateAgentFolder(
  directory: string,
  openConstants: FolderOpenConstants = constants,
  wording: PrivateFolderWording = AGENT_FOLDER_WORDING,
  whileHeld?: (limited: LimitedFolder) => Promise<void>,
): Promise<LimitedFolder> {
  const looked = await lookAtFolderToLimit(directory, wording)
  const { O_RDONLY, O_DIRECTORY = 0, O_NOFOLLOW } = openConstants
  const { limit, heldFolder } =
    O_NOFOLLOW === undefined
      ? await restrictFolderByPath(directory, looked, wording)
      : await restrictOpenedFolder(
          directory,
          O_RDONLY | O_DIRECTORY | O_NOFOLLOW,
          looked,
          wording,
        )
  try {
    const carriedAccessControlEntries = await clearFolderAccessControl(
      { subject: wording.subject, directory },
      () => assertFolderEntryStands(directory, limit, wording),
    )
    const limited = { ...limit, carriedAccessControlEntries }
    // A link that leads nowhere since the checks is the folder's refusal, not the resolution's raw error.
    const resolved = await realpath(directory).catch((error: unknown) =>
      refuseUnresolvedFolder(directory, error, wording),
    )
    await assertAgentFolderStands(directory, resolved, limited, wording)
    await whileHeld?.(limited)
    return limited
  } finally {
    await heldFolder?.close()
  }
}
