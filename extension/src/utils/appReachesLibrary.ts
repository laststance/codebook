import { lstat, opendir, realpath, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

import { isAtOrInsideFolder } from './isAtOrInsideFolder'
import { linksToRealFolder } from './linksToRealFolder'

/** Lists a folder's entries; a missing or unreadable folder is empty. */
async function listNames(
  folder: string,
  signal: AbortSignal | undefined,
): Promise<{ name: string; isDirectory: boolean }[]> {
  const names: { name: string; isDirectory: boolean }[] = []
  try {
    for await (const entry of await opendir(folder)) {
      signal?.throwIfAborted()
      names.push({ name: entry.name, isDirectory: entry.isDirectory() })
    }
  } catch (error) {
    // An abort is the run's stop, not a missing folder.
    if (signal?.aborted) throw error
    return names
  }
  return names
}

/** Lists the entry names of `<folder>/node_modules`, scoped ones as `@scope/name`. */
async function listPackageNames(
  modules: string,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const top = await listNames(modules, signal)
  const names: string[] = []
  for (const entry of top) {
    // A real scope folder is listed one level deeper; every other real folder (`.pnpm`, `.bin`) is installed content, never followed.
    if (entry.isDirectory && entry.name.startsWith('@')) {
      const scoped = await listNames(join(modules, entry.name), signal)
      names.push(...scoped.map((inner) => join(entry.name, inner.name)))
    } else {
      names.push(entry.name)
    }
  }
  return names
}

/** Gives the real folder of a `node_modules` entry when it is a workspace link: a link to a package folder inside the repository, outside every `node_modules`. */
async function workspacePackageOf(
  root: string,
  path: string,
): Promise<string | undefined> {
  try {
    // Only a link is a workspace link.
    if (!(await lstat(path)).isSymbolicLink()) return undefined
    const real = await realpath(path)
    // A package below any `node_modules` (a pnpm store or installed package) is never followed.
    const isWorkspaceFolder =
      isAtOrInsideFolder(root, real) &&
      !relative(root, real).split(sep).includes('node_modules')
    return isWorkspaceFolder &&
      (await stat(join(real, 'package.json'))).isFile()
      ? real
      : undefined
  } catch {
    // A broken link or a folder without package.json is no workspace package.
    return undefined
  }
}

/** Gives the package folders `<folder>/node_modules` links to (see {@link workspacePackageOf}). */
async function linkedPackageFolders(
  root: string,
  folder: string,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const modules = join(folder, 'node_modules')
  const names = await listPackageNames(modules, signal)
  const folders: string[] = []
  for (const name of names) {
    signal?.throwIfAborted()
    const real = await workspacePackageOf(root, join(modules, name))
    if (real !== undefined) folders.push(real)
  }
  return folders
}

/**
 * Says whether the app reaches a library folder through `node_modules` links the way Node resolves them: directly, or through a chain of workspace packages that link to one another.
 *
 * Why it exists: pnpm links an app's workspace dependency into the app, and that package links its own dependency into itself, so the library is in neither the app's nor the root `node_modules`. Called by `libraryOfFile` in `libraryBuildStop.ts` for the library candidate of a stop file.
 * @param root - The real repository root; no link leaving it is followed.
 * @param appFolder - The app folder where the walk starts.
 * @param name - The library's npm name.
 * @param libraryFolder - The library's real folder.
 * @param signal - The run's abort signal, checked between folders and entries.
 * @returns `true` when some reached package folder's `node_modules/<name>` resolves to the library; `false` once every package folder the app reaches was looked at, each once, however long the chain is.
 * @example
 * await appReachesLibrary(root, join(root, 'examples/app'), '@s/core', join(root, 'packages/core')) // => true for app -> react-lib -> core
 */
export async function appReachesLibrary(
  root: string,
  appFolder: string,
  name: string,
  libraryFolder: string,
  signal?: AbortSignal,
): Promise<boolean> {
  // Each package folder waits once, so a link cycle ends.
  const waiting = new Set([appFolder])
  for (const folder of waiting) {
    signal?.throwIfAborted()
    if (await linksToRealFolder(folder, name, libraryFolder)) return true
    for (const linked of await linkedPackageFolders(root, folder, signal))
      waiting.add(linked)
  }
  return false
}
