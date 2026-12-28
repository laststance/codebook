import type { BigIntStats } from 'node:fs'
import { access, lstat } from 'node:fs/promises'
import { join } from 'node:path'

import { z } from 'zod'

import { NEXT_LOCK_LIMIT_BYTES } from '../constants'
import { StudyError } from '../errors'

import { isProcessGone } from './isProcessGone'
import {
  defaultNextBuildFolder,
  locksNextBuildFolder,
  nextVersionRefusal,
} from './nextVersionSupport'
import { parseJsonText } from './parseJsonText'
import { readRegularFileWithinLimit } from './readRegularFileWithinLimit'
import { readNextInstallation } from './readRepositoryAdapterReadiness'

/** What a lock of `next dev` says about its server; Next 16 writes more than the process, which nobody needs here. */
const nextLockSchema = z.object({ pid: z.number() })

/** The Next development lock a run owns: its absolute path, which says whose build folder it guards, with the device and the inode number read with exact numbers: a file id of an NTFS volume can pass 2^53, where two ids that differ only below a `number`'s precision would be one value. */
export type DevelopmentLockIdentity = {
  path: string
  dev: bigint
  ino: bigint
}

/**
 * Lists a build folder with every folder above it inside the app, outermost first; called by {@link assertDevelopmentWorkspace}, which looks at each for a link.
 * @param buildFolder - The folder, relative to the package root with `/` separators.
 * @returns The paths, the build folder last.
 * @example buildFolderPathsOf('.next/dev') // => ['.next', '.next/dev']
 */
function buildFolderPathsOf(buildFolder: string): string[] {
  const names = buildFolder.split('/')
  return names.map((_, index) => names.slice(0, index + 1).join('/'))
}

/**
 * Rejects a missing Next, a Next version Codebook cannot run and a build folder of somebody else before the configured runtime acquires a process; existing locks remain untouched. A lock whose server is gone ({@link isLockLeftBehind}) is nobody's: Next takes it over.
 * Called by the Next adapter before a start, by the start's prerequisites and by `codebook_status`, so all three say the same.
 * @param root - The package root, whose development build folder is checked.
 * @param signal - Ends the check when the run is cancelled.
 * @param ownedLock - The lock the running app owns, which is permitted in its own build folder and says nothing about another one.
 * @param nextFolder - The Next folder {@link resolveNextPackage} resolved; defaults to `<root>/node_modules/next`.
 * @param buildFolder - The build folder of the project's own settings ({@link settleNextPackage}); defaults to the one the installed version uses without settings.
 * @throws `PREREQUISITE_MISSING` with the reason.
 * @example await assertDevelopmentWorkspace(root, signal)
 */
export async function assertDevelopmentWorkspace(
  root: string,
  signal: AbortSignal,
  ownedLock?: DevelopmentLockIdentity,
  nextFolder: string = join(root, 'node_modules/next'),
  buildFolder?: string,
): Promise<void> {
  signal.throwIfAborted()
  try {
    await access(join(nextFolder, 'dist/bin/next'))
  } catch {
    throw new StudyError(
      'PREREQUISITE_MISSING',
      'Install the selected workspace dependencies, including Next, before using next-dev-webpack.',
    )
  }
  const { version } = await readNextInstallation(root, nextFolder)
  const versionRefusal = nextVersionRefusal(version)
  if (versionRefusal !== undefined)
    throw new StudyError('PREREQUISITE_MISSING', versionRefusal)
  const folder = buildFolder ?? defaultNextBuildFolder(version)
  for (const path of buildFolderPathsOf(folder)) {
    const identity = await statusOf(join(root, path))
    signal.throwIfAborted()
    if (identity && (!identity.isDirectory() || identity.isSymbolicLink()))
      throw new StudyError(
        'PREREQUISITE_MISSING',
        `next-dev-webpack writes its build to ${folder}, and ${path} is no regular folder of this workspace. Replace the link or file with a folder, or remove it.`,
      )
  }
  // An earlier Next writes no lock, so none is looked for.
  if (locksNextBuildFolder(version))
    await assertBuildLockIsFree(join(root, folder, 'lock'), signal, ownedLock)
}

/**
 * Rejects a build folder that another `next dev` holds; called by {@link assertDevelopmentWorkspace} for a Next that locks it.
 * @param lockPath - The lock of the build folder.
 * @param signal - Ends the check when the run is cancelled.
 * @param ownedLock - The lock the running app owns.
 * @throws `PREREQUISITE_MISSING` for a lock of somebody else, or when the run's own lock is gone.
 * @example await assertBuildLockIsFree('/repo/.next/dev/lock', signal) // resolves when no server runs there
 */
async function assertBuildLockIsFree(
  lockPath: string,
  signal: AbortSignal,
  ownedLock?: DevelopmentLockIdentity,
): Promise<void> {
  const expected = ownedLock?.path === lockPath ? ownedLock : undefined
  const lock = await statusOf(lockPath)
  signal.throwIfAborted()
  // The run's own lock may not become another one; a lock from before the run may be a dead server's.
  const isFree = expected
    ? lock !== undefined && isLockFile(lock, expected)
    : lock === undefined || (await isLockLeftBehind(lockPath))
  if (!isFree)
    throw new StudyError(
      'PREREQUISITE_MISSING',
      'The selected Next development build lock is missing or belongs to another process. Stop its owner explicitly; Codebook does not reuse or remove another lock.',
    )
}

/** Tells {@link assertBuildLockIsFree} whether the file at the lock's path is still the run's own lock, by its device and number. @example isLockFile(await statusOf(lockPath), ownedLock) // false for a file another server wrote there */
function isLockFile(
  lock: BigIntStats,
  expected: DevelopmentLockIdentity,
): boolean {
  return (
    lock.isFile() &&
    !lock.isSymbolicLink() &&
    expected.dev === lock.dev &&
    expected.ino === lock.ino
  )
}

/**
 * Tells whether a lock is what an ended `next dev` left behind.
 *
 * Why it exists: Next deletes its lock when it stops by itself. A server that was killed, or whose terminal was closed, leaves the file; the system has released it, `next dev` starts over it without a word, and Codebook refused the same project.
 * Called by {@link assertDevelopmentWorkspace} for a lock that is there before the run.
 * @param lockPath - The lock of the build folder.
 * @returns `true` only when the lock names its server's process and no such process exists; `false` for a lock without a name in it, as an earlier Next 16 writes it.
 * @example await isLockLeftBehind('/repo/.next/dev/lock') // => true for {"pid":58802,…} after that server was killed
 */
async function isLockLeftBehind(lockPath: string): Promise<boolean> {
  const bytes = await readRegularFileWithinLimit(
    lockPath,
    NEXT_LOCK_LIMIT_BYTES,
  ).catch(() => undefined)
  if (!bytes) return false
  const owner = nextLockSchema.safeParse(parseJsonText(bytes.toString('utf8')))
  return owner.success && isProcessGone(owner.data.pid)
}

/**
 * Reads the status of a path without following a link; called by {@link assertDevelopmentWorkspace} for each folder of the build and for its lock.
 * @param path - The absolute path.
 * @returns The status with exact numbers; `undefined` when nothing is there.
 * @throws Any other failure of the read.
 * @example await statusOf('/repo/.next') // => undefined before the first build
 */
async function statusOf(path: string): Promise<BigIntStats | undefined> {
  return lstat(path, { bigint: true }).catch((error) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
}
