import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** Where `bun test` runs for one cited test: the folder, and whether Bun reads a `bunfig.toml` there. */
type BunTestWorkingFolder = { folder: string; hasBunfig: boolean }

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
 * Finds the folder a cited test's own package runs `bun test` in: walking from the test file's folder up to the opened root, both included, the first folder that holds a `package.json` file; the opened root when none does. Nothing above the opened root is consulted.
 *
 * Why it exists: `bun test` reads `bunfig.toml` (its preloads, its test options) and resolves the package's own dependencies from the folder it starts in, so the test runs where its package's `bun test` script would run it.
 * Called by `planBunTestExecution` before the run's history begins, and by `prepareBunTestLaunch` to check right before the launch that the walk still stops there.
 * @param root - The opened repository's real root.
 * @param testFile - The cited test's real path inside the root, as `checkNodeTestFiles` returns it.
 * @returns The working folder and whether it holds a `bunfig.toml` file.
 * @throws An error when the walk reaches the file system's root without meeting the repository's root.
 * @example
 * await findBunTestWorkingFolder('/repo', '/repo/packages/app/test/slug.test.ts') // => { folder: '/repo/packages/app', hasBunfig: false }
 * await findBunTestWorkingFolder('/repo', '/repo/test/core/redirect.test.ts')     // => { folder: '/repo', hasBunfig: true } when only the root holds package.json and bunfig.toml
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
  return { folder, hasBunfig: await isFileAt(join(folder, 'bunfig.toml')) }
}
