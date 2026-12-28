import { readFile, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { z } from 'zod'

import { StudyError } from '../errors'

import { isInsideFolder } from './isInsideFolder'
import { parseJsonText } from './parseJsonText'
import { readInstalledPackageManifest } from './readInstalledPackageManifest'
import { repositoryPosixPath } from './repositoryPosixPath'

/** A program of an installed package, inside the opened repository. */
export type OwnedPackageProgram = {
  /** The runner's version, also where another package starts it. */
  version: string
  /** The real path of the package's folder. */
  packageFolder: string
  /** The real path of the program's file. */
  program: string
}

const manifestSchema = z.looseObject({
  version: z.string(),
  bin: z.union([z.string(), z.record(z.string(), z.string())]),
})

/** Packages that configure a runner of another name and start it. Their command only starts a second Node with `file`, so the run starts that file itself: the debugger waits in the first process. */
const RUNNER_STARTERS: Readonly<
  Record<string, { file: string; runner: string } | undefined>
> = {
  'react-scripts': { file: 'scripts/test.js', runner: 'jest' },
}

/**
 * Requires a package's program (`jest`, `mocha`, `react-scripts`) from the `node_modules` of the test's package or of a folder above it, as Node finds it, and only inside the opened repository.
 * Called by {@link planPackageTestExecution} before the run's history begins.
 *
 * @param root - The opened repository's real root.
 * @param folder - The folder the test will run in.
 * @param name - The package, whose program has the same name.
 * @returns The program with its package's version.
 * @throws A `PREREQUISITE_MISSING` {@link StudyError} when the package is not installed, lies outside the repository or has no such program.
 * @example await requirePackageTestRunner('/repo', '/repo/packages/a', 'mocha') // => { version: '11.8.2', packageFolder: '/repo/node_modules/mocha', program: '/repo/node_modules/mocha/bin/mocha.js' }
 */
export async function requirePackageTestRunner(
  root: string,
  folder: string,
  name: string,
): Promise<OwnedPackageProgram> {
  const installed = await readInstalledPackageManifest(folder, name)
  const place =
    folder === root ? 'the repository root' : repositoryPosixPath(root, folder)
  if (!installed)
    throw new StudyError(
      'PREREQUISITE_MISSING',
      `node-test found no ${name} in a node_modules folder at or above ${place}. Install the repository's dependencies, then start the test again; an installation without node_modules folders (Yarn Plug'n'Play) is not supported.`,
    )
  const packageFolder = await realpath(dirname(installed.manifestPath))
  if (!isInsideFolder(root, packageFolder))
    throw new StudyError(
      'PREREQUISITE_MISSING',
      `node-test found ${name} for ${place} only outside the opened repository, and runs no program from there. Open the folder whose node_modules holds it, then start the test again.`,
    )
  const manifest = manifestSchema.safeParse(
    parseJsonText(await readFile(join(packageFolder, 'package.json'), 'utf8')),
  )
  const bin = manifest.data?.bin
  const starter = RUNNER_STARTERS[name]
  const file = starter?.file ?? (typeof bin === 'string' ? bin : bin?.[name])
  const program =
    file && (await realpath(join(packageFolder, file)).catch(() => undefined))
  if (!manifest.data || !program || !isInsideFolder(root, program))
    throw new StudyError(
      'PREREQUISITE_MISSING',
      `node-test could not read the program of ${repositoryPosixPath(root, packageFolder)}. Install the repository's dependencies again, then start the test again.`,
    )
  const started =
    starter &&
    (await readInstalledPackageManifest(packageFolder, starter.runner))
  return {
    version: started?.version ?? manifest.data.version,
    packageFolder,
    program,
  }
}
