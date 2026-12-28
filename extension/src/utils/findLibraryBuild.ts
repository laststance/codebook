import { posix } from 'node:path'

import {
  EXTENSION_BUILD_GIT_MAX_BUFFER_BYTES,
  EXTENSION_BUILD_GIT_TIMEOUT_MS,
} from '../constants'

import { filesUnder } from './filesUnder'
import { readPackageManifest } from './readPackageManifest'
import { runOpenedFolderGit } from './runOpenedFolderGit'

/** What turns the checked-out library into the package the Example gets. */
export type LibraryBuild =
  | Readonly<{
      /** The script the package manager runs. */
      script: string
      /** Whose script it is: the library's own, or the repository's at its root, which builds every package. */
      owner: 'library' | 'repository'
    }>
  /** The pack alone: the package manager builds the package when it packs it, or the files an import loads are kept in Git. */
  | Readonly<{ script: undefined; isBuiltByPack: boolean }>

/** The names packages give the script that writes what they publish, the likeliest first; `build` itself comes before all. */
const BUILD_SCRIPT_NAMES = ['compile', 'bundle', 'dist']

/** The scripts a package manager runs before it publishes a package; `prepare` comes last, because many use it to install Git hooks. */
const PUBLISH_SCRIPT_NAMES = ['prepack', 'prepublishOnly', 'prepare']

/** A file that code is written in or built to; a type declaration, a stylesheet and a manifest are none. */
const CODE_FILE = /(?<!\.d)\.[cm]?[jt]sx?$/

/** Lists the script names of a parsed `package.json`. @example scriptNamesOf({ scripts: { build: 'tsc' } }) // => ['build'] */
function scriptNamesOf(manifest: unknown): string[] {
  return Object.keys(Object(Reflect.get(Object(manifest), 'scripts')))
}

/** Tells whether every file an import of the package loads is kept in Git, so there is nothing to build. Called by {@link findLibraryBuild}. */
async function isLoadedFromSource(
  libraryRoot: string,
  manifest: unknown,
): Promise<boolean> {
  const { exports, module, main, publishConfig } = Object(manifest)
  // `publishConfig` replaces these fields when the package is packed, so what it names has to be there too.
  const declared = filesUnder([
    exports ?? [module, main],
    Object(publishConfig).exports,
    Object(publishConfig).main,
  ]).filter((file) => CODE_FILE.test(file))
  const entries = declared.length > 0 ? declared : [main ?? 'index.js']
  const listed = await runOpenedFolderGit(
    libraryRoot,
    ['ls-files', '-z', '--', '.'],
    {
      timeoutMs: EXTENSION_BUILD_GIT_TIMEOUT_MS,
      maxBuffer: EXTENSION_BUILD_GIT_MAX_BUFFER_BYTES,
    },
  ).catch(() => '')
  const tracked = listed.split('\0')
  return entries.every((entry) => {
    const file = posix.normalize(String(entry))
    const [start = '', end] = file.split('*')
    return tracked.some((name) =>
      end === undefined
        ? // A manifest may leave out the ending, or name a folder.
          [file, `${file}.js`, posix.join(file, 'index.js')].includes(name)
        : name.startsWith(start) && name.endsWith(end),
    )
  })
}

/**
 * Finds how the checked-out library is built, by the names its own project gives.
 *
 * Why it exists: only some libraries have a script called `build`: others name it by what it makes, let the publish hooks do it, build every package from the repository's root, or ship their source as it is. Called by the checks of the library route and by {@link describeLibraryBuild}, so the learner is asked about the very command that runs.
 * @param library - The library's folder and parsed `package.json`, the repository's root and what its package manager does when it packs.
 * @returns The script and whose it is, or the pack alone; `undefined` when nothing builds the files the manifest names.
 * @example
 * await findLibraryBuild({ libraryRoot, manifest: { main: 'out/index.js', scripts: { compile: 'tsc' } }, repositoryRoot, packsWithScripts: false })
 * // => { script: 'compile', owner: 'library' }
 */
export async function findLibraryBuild(library: {
  libraryRoot: string
  manifest: unknown
  repositoryRoot: string
  /** Whether the package manager runs `prepack` itself when it packs. */
  packsWithScripts: boolean
}): Promise<LibraryBuild | undefined> {
  const { libraryRoot, manifest, repositoryRoot } = library
  const scripts = scriptNamesOf(manifest)
  const own = (script: string): LibraryBuild => ({ script, owner: 'library' })
  if (scripts.includes('build')) return own('build')
  if (await isLoadedFromSource(libraryRoot, manifest))
    return { script: undefined, isBuiltByPack: false }
  // `build:js` beside `build:types` says nothing about which one to run; one alone does.
  const partial = scripts.filter((name) => /^build[:._-]/.test(name))
  const named =
    partial.length === 1
      ? partial[0]
      : BUILD_SCRIPT_NAMES.find((name) => scripts.includes(name))
  if (named !== undefined) return own(named)
  // A package of a workspace without a build of its own is built from the root.
  if (
    libraryRoot !== repositoryRoot &&
    scriptNamesOf(await readPackageManifest(repositoryRoot)).includes('build')
  )
    return { script: 'build', owner: 'repository' }
  const hook = PUBLISH_SCRIPT_NAMES.find((name) => scripts.includes(name))
  if (hook === 'prepack' && library.packsWithScripts)
    return { script: undefined, isBuiltByPack: true }
  return hook === undefined ? undefined : own(hook)
}
