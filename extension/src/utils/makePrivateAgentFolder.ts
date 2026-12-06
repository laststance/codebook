import { constants, type BigIntStats } from 'node:fs'
import { chmod, lstat, mkdir, open, realpath, stat } from 'node:fs/promises'

import { PRIVATE_DIRECTORY_MODE } from '../constants'

import { describeNoStorageFolder } from './describeNoStorageFolder'
import { systemErrorCode } from './systemErrorCode'

/** The open flags of this system that {@link makePrivateAgentFolder} uses. A system without a flag does not define it: Windows has neither `O_NOFOLLOW` nor `O_DIRECTORY`. */
type FolderOpenConstants = {
  O_RDONLY: number
  O_DIRECTORY?: number
  O_NOFOLLOW?: number
}

/** The device and the inode number of a folder, which tell it from another folder at the same path. */
type FolderIdentity = Pick<BigIntStats, 'dev' | 'ino'>

/** What a look finds at a path that vanished after it, so that its refusal words a folder and not a link. */
const NOT_A_LINK = { isSymbolicLink: () => false }

/** The system errors with which an open that follows no link refuses a path that became a link (`ELOOP`) or a file (`ENOTDIR`, which Linux also answers for a link when the open asks for a folder). */
const OPEN_REFUSAL_CODES: ReadonlySet<string> = new Set(['ELOOP', 'ENOTDIR'])

/**
 * Words the refusal of the agent path when no real folder stands there; called by {@link makePrivateAgentFolder} wherever it finds a link or a file.
 * @param directory - The agent folder's path.
 * @param standing - What stands at the path, looked at without following a link.
 * @returns The error with the sentence of {@link describeNoStorageFolder}.
 * @example throw noAgentFolder('/storage/agent', await lstat('/storage/agent'))
 */
function noAgentFolder(
  directory: string,
  standing: Pick<BigIntStats, 'isSymbolicLink'>,
): Error {
  return new Error(describeNoStorageFolder('Agent folder', directory, standing))
}

/**
 * Looks at the agent path without following a link, the first step of {@link makePrivateAgentFolder}: a path that holds nothing is made, one that holds something is judged by what it is.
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
 * Limits the folder to its owner through the folder itself, so that a path swapped for a link after the look is refused by the open and the mode change never reaches the folder a link leads to; called by {@link makePrivateAgentFolder} where the system has `O_NOFOLLOW` (Linux, macOS).
 * @param directory - The agent folder's path.
 * @param openFlags - The flags of the open: read only, a folder where the system can ask for one, and no link followed.
 * @returns The identity of the folder that was opened and limited.
 * @throws The sentence of {@link describeNoStorageFolder} for a path that is a link or a file when it is opened; what the open, the look or the mode change throws otherwise.
 * @example await restrictOpenedFolder('/storage/agent', constants.O_RDONLY | constants.O_NOFOLLOW) // => { dev: 12n, ino: 3456n }
 */
async function restrictOpenedFolder(
  directory: string,
  openFlags: number,
): Promise<FolderIdentity> {
  const folder = await open(directory, openFlags).catch(
    async (error: unknown) => {
      // A path that became a link or a file since the look is no folder to limit.
      if (OPEN_REFUSAL_CODES.has(systemErrorCode(error)))
        throw noAgentFolder(
          directory,
          await lstat(directory).catch(() => NOT_A_LINK),
        )
      throw error
    },
  )
  try {
    const opened = await folder.stat({ bigint: true })
    // A system whose open cannot ask for a folder lets a file through here.
    if (!opened.isDirectory()) throw noAgentFolder(directory, opened)
    await folder.chmod(PRIVATE_DIRECTORY_MODE)
    return { dev: opened.dev, ino: opened.ino }
  } finally {
    await folder.close()
  }
}

/**
 * Limits the folder to its owner by its path, on a system whose open cannot refuse a link (Windows): the path is looked at without following a link first, and {@link makePrivateAgentFolder} compares what the path names afterwards. A swap in between can send the change to another folder here, where a change of mode only turns the read-only attribute on or off.
 * @param directory - The agent folder's path.
 * @returns The identity of the folder that was looked at.
 * @throws The sentence of {@link describeNoStorageFolder} for a link or a file; what the look or the mode change throws otherwise.
 * @example await restrictFolderByPath('C:\\storage\\agent') // => { dev: 12n, ino: 3456n }
 */
async function restrictFolderByPath(
  directory: string,
): Promise<FolderIdentity> {
  const looked = await lstat(directory, { bigint: true })
  if (looked.isSymbolicLink() || !looked.isDirectory())
    throw noAgentFolder(directory, looked)
  await chmod(directory, PRIVATE_DIRECTORY_MODE)
  return { dev: looked.dev, ino: looked.ino }
}

/**
 * Refuses a resolved agent path that no longer names the folder that was limited: the bearer descriptor is written through that resolution, so a folder put in the limited one's place after the checks would receive it.
 * Called by {@link makePrivateAgentFolder} at its end, and by the server start of every editor after it resolved the path and again right before it writes the descriptor.
 * @param directory - The agent folder's path, which the refusal names.
 * @param resolved - The path the descriptor is written through: the real path of `directory`.
 * @param limited - The identity of the folder that was limited ({@link makePrivateAgentFolder}'s answer).
 * @throws The sentence of {@link describeNoStorageFolder} when the path now leads to another folder; what the look throws for a path that vanished.
 * @example await assertAgentFolderStands('/storage/agent', '/private/storage/agent', { dev: 12n, ino: 3456n })
 */
export async function assertAgentFolderStands(
  directory: string,
  resolved: string,
  limited: FolderIdentity,
): Promise<void> {
  const named = await stat(resolved, { bigint: true })
  if (named.dev === limited.dev && named.ino === limited.ino) return
  throw noAgentFolder(directory, await lstat(directory).catch(() => NOT_A_LINK))
}

/**
 * Makes the folder of Codebook's private connection descriptors and limits it to its owner, after a look that finds a real folder there.
 * The server start of every editor calls it before the bearer descriptor is written: a link at that path would send both the mode change and the descriptor to wherever the link leads. The path is looked at first and made only when nothing stands there, so a file there gets the sentence and not the system's `EEXIST`. The mode change goes through the folder opened without following a link ({@link restrictOpenedFolder}), so a link that takes the path after the look is refused; where the system cannot open that way the path is looked at instead ({@link restrictFolderByPath}). Last, the path must still name the folder that was limited ({@link assertAgentFolderStands}), because the caller resolves it again; the caller compares its own resolution with the answer the same way.
 * @param directory - The agent folder inside Codebook's private storage.
 * @param openConstants - The open flags of this system; `fs.constants` unless a test takes one away.
 * @returns The device and the inode number of the folder that was limited, which the path named at the end; a caller that resolves the path later can compare them.
 * @throws The sentence of {@link describeNoStorageFolder} naming the folder when a link, a file or another folder than the limited one stands at the path; what `mkdir`, the open or the mode change throws otherwise.
 * @example await makePrivateAgentFolder('/storage/agent') // => { dev: 12n, ino: 3456n }
 */
export async function makePrivateAgentFolder(
  directory: string,
  openConstants: FolderOpenConstants = constants,
): Promise<FolderIdentity> {
  const standing = await lookAtAgentPath(directory)
  // Created only where nothing stands: a file there would make the creation throw its own `EEXIST`.
  if (standing === undefined)
    await mkdir(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE })
  else if (standing.isSymbolicLink() || !standing.isDirectory())
    throw noAgentFolder(directory, standing)
  const { O_RDONLY, O_DIRECTORY = 0, O_NOFOLLOW } = openConstants
  const limited =
    O_NOFOLLOW === undefined
      ? await restrictFolderByPath(directory)
      : await restrictOpenedFolder(
          directory,
          O_RDONLY | O_DIRECTORY | O_NOFOLLOW,
        )
  await assertAgentFolderStands(directory, await realpath(directory), limited)
  return limited
}
