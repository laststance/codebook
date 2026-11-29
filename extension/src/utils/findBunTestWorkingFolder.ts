import { realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { hashFileSha256 } from './hashFileSha256'

/** Where `bun test` runs for one cited test: the folder, whether Bun reads a `bunfig.toml` there, and that file's content identity. */
type BunTestWorkingFolder = {
  folder: string
  hasBunfig: boolean
  /** The SHA-256 of the bytes of the folder's `bunfig.toml`, read through a link as Bun reads it, or `unreadable` when they cannot be read; absent when the folder holds none. */
  bunfigIdentity?: string
}

/**
 * Tells whether a path names a file, following a link as Bun does when it reads the file.
 * @param path - The path to look at.
 * @returns `true` for a regular file or a link to one; `false` for a folder, a broken link and a path that cannot be read.
 * @example await isFileAt('/repo/packages/app/package.json') // => true
 */
async function isFileAt(path: string): Promise<boolean> {
  const entry = await stat(path).catch(() => undefined)
  return entry?.isFile() === true
}

/**
 * Identifies a working folder's `bunfig.toml` by its bytes, so the launch sees an edit of its test preload or options since the plan, and not only whether the file is there.
 * Called by {@link findBunTestWorkingFolder} for a folder that holds one.
 * @param path - The `bunfig.toml` the walk found; a link is followed, as Bun follows it.
 * @returns The SHA-256 of its bytes, or `unreadable` when they cannot be read (a file the editor's user may not read, or one removed since the walk looked at it).
 * @example await bunfigIdentityAt('/repo/packages/app/bunfig.toml') // => '6755…8ad5', the SHA-256 of "[test]\n"
 */
async function bunfigIdentityAt(path: string): Promise<string> {
  return realpath(path)
    .then(hashFileSha256)
    .catch(() => 'unreadable')
}

/**
 * Finds the folder a cited test's own package runs `bun test` in: walking from the test file's folder up to the opened root, both included, the first folder that holds a `package.json` file; the opened root when none does. Nothing above the opened root is consulted.
 *
 * Why it exists: `bun test` reads `bunfig.toml` (its preloads, its test options) and resolves the package's own dependencies from the folder it starts in, so the test runs where its package's `bun test` script would run it.
 * Called by {@link planBunTestExecution} before the run's history begins, and by {@link verifyBunTestWorkingFolder} to check that the walk still stops there and that folder's `bunfig.toml` is still absent, or present with the same bytes: among the launch's checks ({@link prepareBunTestLaunch}) and once more right before the run starts Bun.
 * @param root - The opened repository's real root.
 * @param testFile - The cited test's real path inside the root, as `checkNodeTestFiles` returns it.
 * @returns The working folder, whether it holds a `bunfig.toml` file and, when it does, that file's content identity ({@link bunfigIdentityAt}).
 * @throws An error when the walk reaches the file system's root without meeting the repository's root.
 * @example
 * await findBunTestWorkingFolder('/repo', '/repo/packages/app/test/slug.test.ts') // => { folder: '/repo/packages/app', hasBunfig: false }
 * await findBunTestWorkingFolder('/repo', '/repo/test/core/redirect.test.ts')     // => { folder: '/repo', hasBunfig: true, bunfigIdentity: '6755…8ad5' } when only the root holds package.json and bunfig.toml
 */
export async function findBunTestWorkingFolder(
  root: string,
  testFile: string,
): Promise<BunTestWorkingFolder> {
  let folder = dirname(testFile)
  // The opened root ends the walk, with or without a package.json of its own.
  while (folder !== root && !(await isFileAt(join(folder, 'package.json')))) {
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
  if (!(await isFileAt(bunfig))) return { folder, hasBunfig: false }
  return {
    folder,
    hasBunfig: true,
    bunfigIdentity: await bunfigIdentityAt(bunfig),
  }
}
