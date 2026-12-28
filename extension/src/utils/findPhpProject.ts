import { join, relative, resolve } from 'node:path'

import { foldersUpTo } from './foldersUpTo'
import { isFile } from './isFile'
import {
  type ComposerFolders,
  readComposerFolders,
} from './readComposerFolders'

/** A folder of a project, with what its `composer.json` says; Composer's defaults count where it has none. */
type PhpFolder = {
  /** The real path. */
  path: string
  /** As sentences name it, relative to the repository: `.` or `packages/cart`. */
  shown: string
  composer: ComposerFolders
}

/** The project a test runs in. */
export type PhpProject = {
  /** The folder the test starts in. */
  start: PhpFolder
  /** The repository's real folder. */
  repository: string
  /** From {@link PhpProject.start} up to {@link PhpProject.home}. */
  folders: readonly PhpFolder[]
  /** The folder in which Composer installs the packages the test runs with. */
  home: PhpFolder
}

/** Finds the folder in which nothing is installed yet and has to be: the nearest with Composer's list of installed versions, else the nearest with a `composer.json`. */
async function uninstalledHome(folders: readonly PhpFolder[]): Promise<number> {
  for (const name of ['composer.lock', 'composer.json'])
    for (const [index, { path }] of folders.entries())
      if (await isFile(join(path, name))) return index
  return 0
}

/**
 * Finds the folder whose packages bring the PHPUnit or Pest of a test, from the folder the test starts in upward.
 *
 * Why it exists: a repository with several packages often installs them once, at its root, and starts the tests of one package with that PHPUnit (`phpunit -c packages/cart`). A folder with packages of its own ends the search: its code is loaded by them.
 * Called by {@link readPhpProjectSettings}.
 *
 * @param place - The real folder the test starts in, and the repository's real folder, which the search never leaves.
 * @param hasRunner - Whether a folder holds a program that starts the test.
 * @returns The project; its {@link PhpProject.home} has no runner when none was found.
 * @example (await findPhpProject({ packageRoot: '/repo/packages/cart', repository: '/repo' }, hasRunner)).home.path // => '/repo'
 */
export async function findPhpProject(
  { packageRoot, repository }: { packageRoot: string; repository: string },
  hasRunner: (folder: PhpFolder) => Promise<boolean>,
): Promise<PhpProject> {
  const folders: PhpFolder[] = []
  const projectOf = (count: number): PhpProject => {
    const used = folders.slice(0, count)
    return { start: used[0]!, repository, folders: used, home: used.at(-1)! }
  }
  for (const path of foldersUpTo(packageRoot, repository)) {
    const composer = await readComposerFolders(path)
    const folder = {
      path,
      shown: relative(repository, path) || '.',
      composer,
    }
    folders.push(folder)
    const hasPackages = isFile(resolve(path, composer.vendor, 'autoload.php'))
    if ((await hasRunner(folder)) || (await hasPackages))
      return projectOf(folders.length)
  }
  return projectOf((await uninstalledHome(folders)) + 1)
}
