import { realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { BUN_TEST_BUNFIG_HASH_LIMIT_BYTES } from '../constants'

import { hashFileSha256 } from './hashFileSha256'
import { runUnderAbortSignal } from './runUnderAbortSignal'

/** Where `bun test` runs for one cited test: the folder, whether Bun reads a `bunfig.toml` there, and that file's content identity. */
type BunTestWorkingFolder = {
  folder: string
  hasBunfig: boolean
  /** The SHA-256 of the bytes of the folder's `bunfig.toml`, read through a link as Bun reads it; for one larger than {@link BUN_TEST_BUNFIG_HASH_LIMIT_BYTES}, its size, modification time and file id, without a byte read; `unreadable` when it cannot be read. Absent when the folder holds none. */
  bunfigIdentity?: string
}

/**
 * Tells whether a path names a file, following a link as Bun does when it reads the file; the wait for the look ends the moment the preparation's signal fires.
 *
 * Why the signal: the walk's looks run before the run's history and again right before Bun starts, and a Stop waits for that work; a look the file system holds (a stalled network mount) would keep the run's slot taken past the Stop, and a walk that ignored a Stop would go on to the Bun lookup (Cycle 0156 /gstack-ship final-range pass).
 * Called by {@link findBunTestWorkingFolder} for each folder's `package.json` and for the working folder's `bunfig.toml`.
 * @param path - The path to look at.
 * @param signal - The preparation's cancellation.
 * @returns `true` for a regular file or a link to one; `false` for a folder, a broken link and a path that cannot be read.
 * @throws The signal's reason once it fired, also when the look had finished in the same tick.
 * @example await isFileAt('/repo/packages/app/package.json', signal) // => true
 */
async function isFileAt(path: string, signal: AbortSignal): Promise<boolean> {
  const entry = await runUnderAbortSignal(
    () => stat(path).catch(() => undefined),
    signal,
  )
  return entry?.isFile() === true
}

/**
 * Identifies a working folder's `bunfig.toml` by its bytes, so the launch sees an edit of its test preload or options since the plan, and not only whether the file is there; a file larger than {@link BUN_TEST_BUNFIG_HASH_LIMIT_BYTES} by its size, modification time and file id instead, never read, as a Vitest root config is ({@link readRootClaimBasis}).
 *
 * Why it exists: the identity is read before the run's history and again right before Bun starts, and a Stop waits for that work; a huge or sparse file named `bunfig.toml` read to its end, or a read the file system holds, would keep the run's slot taken past the Stop and the preparation deadline (Cycle 0156 /gstack-ship pass 3, outside voice).
 * Called by {@link findBunTestWorkingFolder} for a folder that holds one.
 * @param path - The `bunfig.toml` the walk found; a link is followed, as Bun follows it.
 * @param signal - The preparation's cancellation: the wait for the read ends the moment it fires.
 * @returns The SHA-256 of its bytes, `<size> bytes, modified <time>, file <id>` for one past the limit, or `unreadable` when it cannot be read (a file the editor's user may not read, or one removed since the walk looked at it).
 * @throws The signal's reason once it fired, also when the read had finished in the same tick.
 * @example
 * await bunfigIdentityAt('/repo/packages/app/bunfig.toml', signal) // => '6755…8ad5', the SHA-256 of "[test]\n"
 * await bunfigIdentityAt('/repo/packages/app/bunfig.toml', signal) // => '34359738368 bytes, modified 1764…, file 4242' for a sparse file of 32 GiB
 */
async function bunfigIdentityAt(
  path: string,
  signal: AbortSignal,
): Promise<string> {
  const identify = (): Promise<string> =>
    realpath(path)
      .then(async (target) => {
        const entry = await stat(target)
        // Past the limit no byte is read: the size, time and file id still change with an edit.
        if (entry.size > BUN_TEST_BUNFIG_HASH_LIMIT_BYTES)
          return `${entry.size} bytes, modified ${entry.mtimeMs}, file ${entry.ino}`
        return hashFileSha256(target)
      })
      .catch(() => 'unreadable')
  return runUnderAbortSignal(identify, signal)
}

/**
 * Finds the folder a cited test's own package runs `bun test` in: walking from the test file's folder up to the opened root, both included, the first folder that holds a `package.json` file; the opened root when none does. Nothing above the opened root is consulted.
 *
 * Why it exists: `bun test` reads `bunfig.toml` (its preloads, its test options) and resolves the package's own dependencies from the folder it starts in, so the test runs where its package's `bun test` script would run it.
 * Called by {@link planBunTestExecution} before the run's history begins, and by {@link verifyBunTestWorkingFolder} to check that the walk still stops there and that folder's `bunfig.toml` is still absent, or present with the same bytes: among the launch's checks ({@link prepareBunTestLaunch}) and once more right before the run starts Bun.
 * @param root - The opened repository's real root.
 * @param testFile - The cited test's real path inside the root, as `checkNodeTestFiles` returns it.
 * @param signal - The preparation's cancellation, which ends the walk's looks at each folder's `package.json` and at the working folder's `bunfig.toml` ({@link isFileAt}), and the read of that `bunfig.toml` ({@link bunfigIdentityAt}); none by default.
 * @returns The working folder, whether it holds a `bunfig.toml` file and, when it does, that file's content identity ({@link bunfigIdentityAt}).
 * @throws An error when the walk reaches the file system's root without meeting the repository's root; the signal's reason when it fired during the walk, a look or the `bunfig.toml`'s read the file system still holds included.
 * @example
 * await findBunTestWorkingFolder('/repo', '/repo/packages/app/test/slug.test.ts') // => { folder: '/repo/packages/app', hasBunfig: false }
 * await findBunTestWorkingFolder('/repo', '/repo/test/core/redirect.test.ts', signal) // => { folder: '/repo', hasBunfig: true, bunfigIdentity: '6755…8ad5' } when only the root holds package.json and bunfig.toml
 */
export async function findBunTestWorkingFolder(
  root: string,
  testFile: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<BunTestWorkingFolder> {
  let folder = dirname(testFile)
  // The opened root ends the walk, with or without a package.json of its own; a Stop ends it at the look in progress.
  while (
    folder !== root &&
    !(await isFileAt(join(folder, 'package.json'), signal))
  ) {
    const parent = dirname(folder)
    // Defensive: the cited test lies inside the real root, so the walk meets the root before the file system's.
    if (parent === folder)
      throw new Error(
        'node-test looked for a package above a test file outside the opened repository.',
      )
    folder = parent
  }
  const bunfig = join(folder, 'bunfig.toml')
  // Bun reads no bunfig.toml that is not a file, so only a file's bytes are identified.
  if (!(await isFileAt(bunfig, signal))) return { folder, hasBunfig: false }
  return {
    folder,
    hasBunfig: true,
    bunfigIdentity: await bunfigIdentityAt(bunfig, signal),
  }
}
