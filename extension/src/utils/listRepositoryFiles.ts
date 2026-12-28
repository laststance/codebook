import type { Dirent } from 'node:fs'
import { opendir } from 'node:fs/promises'
import { join, posix } from 'node:path'

import {
  NODE_MODULES_DIRECTORY_NAME,
  REPOSITORY_GIT_TOPLEVEL_BYTES,
} from '../constants'
import { repositoryPathSchema } from '../sourceSchemas'

import {
  readGitTopLevel,
  runOpenedFolderGit,
  type OpenedFolderGitLimits,
} from './runOpenedFolderGit'

/** The files {@link listRepositoryFiles} found, and why some may be missing when some may. */
export type RepositoryFileList = {
  /** Repository-relative paths, those nearest to the root first, then by folder and name. */
  paths: string[]
  /** `deadline`: the time ran out; `git-failed`: Git is there but could not list; `skipped-path`: a path no declaration can name, or a folder that cannot be read. */
  cut?: 'deadline' | 'git-failed' | 'skipped-path'
}

/** What one {@link listRepositoryFiles} may spend. */
type RepositoryFileListLimits = OpenedFolderGitLimits & {
  /** Whether the caller's time is over; the folder walk looks at it before each folder. */
  isPastDeadline: () => boolean
}

/** Orders paths by the depth of their folder, then by folder, then by name. @example nearestFirst(['b/c/a.html', 'z.html']) // => ['z.html', 'b/c/a.html'] */
function nearestFirst(paths: readonly string[]): string[] {
  // Depth and folder are read once per path: a sort compares each path many times.
  return paths
    .map((path) => ({
      path,
      depth: path.split('/').length,
      folder: posix.dirname(path),
    }))
    .sort((left, right) => {
      if (left.depth !== right.depth) return left.depth - right.depth
      if (left.folder !== right.folder)
        return left.folder < right.folder ? -1 : 1
      return left.path < right.path ? -1 : 1
    })
    .map(({ path }) => path)
}

/**
 * Keeps the paths a declaration can name, without duplicates and without installed packages, nearest to the root first.
 * Called by {@link listRepositoryFiles} for Git's listing and for the folder walk.
 * @param found - The paths as they were found.
 * @returns The kept paths, and `skipped-path` when one was dropped for its name.
 * @example declarablePathsOf(['b/c/index.html', 'index.html']) // => { paths: ['index.html', 'b/c/index.html'] }
 */
function declarablePathsOf(found: Iterable<string>): RepositoryFileList {
  const paths: string[] = []
  let didSkip = false
  // An unmerged path is listed once per stage, so duplicates are dropped.
  for (const path of new Set(found)) {
    if (path.split('/').includes(NODE_MODULES_DIRECTORY_NAME)) continue
    if (repositoryPathSchema.safeParse(path).success) paths.push(path)
    else didSkip = true
  }
  return {
    paths: nearestFirst(paths),
    ...(didSkip ? { cut: 'skipped-path' as const } : {}),
  }
}

/** Whether the walk enters a folder entry: a folder that is no link, no installed packages and no hidden folder. */
function isWalkedFolder(entry: Dirent): boolean {
  return (
    entry.isDirectory() &&
    entry.name !== NODE_MODULES_DIRECTORY_NAME &&
    !entry.name.startsWith('.')
  )
}

/** Whether a folder entry is a file the walk looks for, by the names {@link listRepositoryFiles} was given. */
function isWantedFile(entry: Dirent, names: readonly string[]): boolean {
  return (
    entry.isFile() &&
    names.some((name) =>
      name.startsWith('*')
        ? entry.name.endsWith(name.slice(1))
        : entry.name === name,
    )
  )
}

/**
 * Finds files by name in a folder that no Git repository holds, level by level, without following a link.
 * Called by {@link listRepositoryFiles} alone.
 * @param root - The opened folder's real path.
 * @param names - File names, each a whole name or `*` with an ending.
 * @param limits - Ends the walk when the caller gives up or its time is over.
 * @returns The files found so far, with `deadline` when the time ended the walk and `skipped-path` when a folder could not be read.
 * @example await walkFolders('/folder', ['package.json'], limits) // => { paths: ['package.json', 'apps/web/package.json'] }
 */
async function walkFolders(
  root: string,
  names: readonly string[],
  limits: RepositoryFileListLimits,
): Promise<RepositoryFileList> {
  const isOver = (): boolean =>
    limits.signal?.aborted === true || limits.isPastDeadline()
  const found: string[] = []
  const folders = ['']
  let cut: RepositoryFileList['cut']
  // The list grows while it is read, so every folder of one level comes before those of the next.
  for (const folder of folders) {
    if (isOver()) {
      cut = 'deadline'
      break
    }
    try {
      for await (const entry of await opendir(join(root, folder))) {
        const path = posix.join(folder, entry.name)
        if (isWalkedFolder(entry)) folders.push(path)
        else if (isWantedFile(entry, names)) found.push(path)
      }
    } catch {
      cut = 'skipped-path'
    }
  }
  return { ...declarablePathsOf(found), ...(cut ? { cut } : {}) }
}

/** Whether a failed Git command was ended by its time limit. */
function wasKilled(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'killed' in error &&
    error.killed === true
  )
}

/**
 * Lists where a repository holds files of some names, at any depth: the files Git tracks, or, where no Git repository is, the files of its folders.
 *
 * Why it exists: every kind of application is found by a file of its own (a `package.json`, a `wxt.config.ts`, a page), and where a project keeps it is the project's choice, so no search may assume a folder or a depth. Git answers from its index at once, whatever the size of the tree.
 * Called by {@link scanPackages}, {@link discoverWxtProjects}, {@link discoverStaticPages}, {@link discoverLaravelApplications}, {@link searchRepositoryVitest} and {@link searchRepositoryTestRunners}.
 *
 * @param root - The opened folder's real path; Git lists what lies in it.
 * @param names - File names, each a whole name or `*` with an ending.
 * @param limits - The time, Git's largest output and the cancellation.
 * @returns The paths and, when some may be missing, why.
 * @example await listRepositoryFiles('/repo', ['package.json'], limits) // => { paths: ['package.json', 'apps/web/package.json'] }
 */
export async function listRepositoryFiles(
  root: string,
  names: readonly string[],
  limits: RepositoryFileListLimits,
): Promise<RepositoryFileList> {
  try {
    const output = await runOpenedFolderGit(
      root,
      ['ls-files', '-z', '--', ...names.map((name) => `:(glob)**/${name}`)],
      limits,
    )
    return declarablePathsOf(output.split('\0').filter((path) => path !== ''))
  } catch (error) {
    // A killed process ran into the time limit; every other failure is told apart below.
    if (wasKilled(error) || limits.isPastDeadline())
      return { paths: [], cut: 'deadline' }
  }
  const isInRepository = await readGitTopLevel(root, {
    ...limits,
    maxBuffer: REPOSITORY_GIT_TOPLEVEL_BYTES,
  }).then(
    () => true,
    () => false,
  )
  // Git holds this folder and could not list it: a walk would show files Git does not track.
  if (isInRepository) return { paths: [], cut: 'git-failed' }
  return walkFolders(root, names, limits)
}
