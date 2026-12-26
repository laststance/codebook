import { access, readFile, realpath } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

import { z } from 'zod'

import { MISSING_DEPENDENCIES_NAMED_LIMIT } from '../constants'

import { declaredEntryFiles } from './declaredEntryFiles'
import { isInsideFolder } from './isInsideFolder'
import { readInstalledPackageManifest } from './readInstalledPackageManifest'

const manifestSchema = z.object({
  scripts: z.record(z.string(), z.unknown()).optional(),
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
  exports: z.unknown().optional(),
  module: z.unknown().optional(),
  main: z.unknown().optional(),
})

/** Reads a folder's `package.json`; an absent or unreadable one declares nothing. @example (await manifestIn('/repo/packages/react')).scripts?.build // => 'tsdown' */
async function manifestIn(
  folder: string,
): Promise<z.infer<typeof manifestSchema>> {
  try {
    return manifestSchema.parse(
      JSON.parse(await readFile(join(folder, 'package.json'), 'utf8')),
    )
  } catch {
    // Nothing to go by: no dependency, no script and no entry.
    return {}
  }
}

/** Says of an installed dependency whether it is a package of this repository, linked into `node_modules`, with a declared script that does not exist. */
async function unbuiltPackageAt(
  folder: string,
  repositoryRoot: string,
): Promise<{ hasBuildScript: boolean } | undefined> {
  const real = await realpath(folder)
  const isOwn =
    isInsideFolder(repositoryRoot, real) &&
    !relative(repositoryRoot, real).split(sep).includes('node_modules')
  if (!isOwn) return undefined
  const manifest = await manifestIn(real)
  const isThere = await Promise.all(
    declaredEntryFiles(manifest).map((file) =>
      access(join(real, file)).then(
        () => true,
        () => false,
      ),
    ),
  )
  return isThere.includes(false)
    ? { hasBuildScript: manifest.scripts?.build !== undefined }
    : undefined
}

/** Joins package names for a sentence, the first few of a long list. @example namesOf(['a', 'b']) // => '`a` and `b`' */
function namesOf(names: readonly string[]): string {
  const named = names
    .slice(0, MISSING_DEPENDENCIES_NAMED_LIMIT)
    .map((name) => `\`${name}\``)
  const others = names.length - named.length
  if (others > 0) named.push(`${others} more`)
  const last = named.pop()
  return named.length === 0 ? String(last) : `${named.join(', ')} and ${last}`
}

/** A package of the repository without the files its manifest declares. */
interface UnbuiltPackage {
  name: string
  hasBuildScript: boolean
}

/** Words the dependencies nobody installed; nothing for none. @example installSentences(['a']) // => ["`a`, a dependency of this app, is not installed; run the repository's install first."] */
function installSentences(missing: readonly string[]): string[] {
  if (missing.length === 0) return []
  const kind =
    missing.length === 1
      ? 'a dependency of this app, is'
      : 'dependencies of this app, are'
  return [
    `${namesOf(missing)}, ${kind} not installed; run the repository's install first.`,
  ]
}

/** Words the packages of the repository nobody built; nothing for none. @example buildSentences([{ name: '@void/react', hasBuildScript: true }]) // => ['`@void/react`, a package of this repository, is not built; run its build script first.'] */
function buildSentences(unbuilt: readonly UnbuiltPackage[]): string[] {
  if (unbuilt.length === 0) return []
  const names = namesOf(unbuilt.map(({ name }) => name))
  const canRunScripts = unbuilt.every(({ hasBuildScript }) => hasBuildScript)
  if (unbuilt.length === 1)
    return [
      `${names}, a package of this repository, is not built; ${canRunScripts ? 'run its build script' : 'build it'} first.`,
    ]
  return [
    `${names}, packages of this repository, are not built; ${canRunScripts ? 'run their build scripts' : 'build them'} first.`,
  ]
}

/**
 * Says which dependencies of an app are not installed or not built, and what the learner runs for them.
 *
 * Why it exists: in a fresh clone the project's Vite config often loads a package nobody installed or built yet, and a learner new to the project needs to hear which one. Every name comes from the app's own `package.json` and every claim from the files on disk; nothing of the error or of the config is read. Called by {@link launchViteDevelopmentServer} when a config could not be loaded because a module is missing ({@link isMissingModuleError}).
 * @param project - The app's folder and the repository's root.
 * @returns One or two sentences; `undefined` when every dependency is installed and built.
 * @example
 * await missingDependencySentenceOf({ packageRoot: '/repo/playground/pages', repositoryRoot: '/repo' })
 * // => '`@void/react`, a package of this repository, is not built; run its build script first.'
 */
export async function missingDependencySentenceOf(project: {
  packageRoot: string
  repositoryRoot: string
}): Promise<string | undefined> {
  const packageRoot = await realpath(project.packageRoot)
  const repositoryRoot = await realpath(project.repositoryRoot)
  const app = await manifestIn(packageRoot)
  const names = Object.keys({ ...app.dependencies, ...app.devDependencies })
  const missing: string[] = []
  const unbuilt: UnbuiltPackage[] = []
  for (const name of names) {
    const installed = await readInstalledPackageManifest(packageRoot, name)
    if (!installed) {
      missing.push(name)
      continue
    }
    const folder = dirname(installed.manifestPath)
    const found = await unbuiltPackageAt(folder, repositoryRoot)
    if (found) unbuilt.push({ name, ...found })
  }
  const sentences = [...installSentences(missing), ...buildSentences(unbuilt)]
  return sentences.length === 0 ? undefined : sentences.join(' ')
}
