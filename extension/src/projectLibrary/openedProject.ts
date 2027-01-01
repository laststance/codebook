import { PROJECT_COMMIT_BOUND_MS } from '../constants'
import { runOpenedFolderGit } from '../utils/runOpenedFolderGit'

import { readFolder } from './outsideLooks'
import {
  projectCommitSchema,
  type FolderIdentity,
  type ProjectCommit,
} from './projectRecord'

/** The project the window has open, with what tells it apart from a copy or another project at the same path. */
export type OpenedProject = {
  /** Its real path. */
  path: string
  /** Absent where the folder could not be looked at; the path decides then. */
  folder?: {
    /** The disk it lies on. */
    device: string
    /** Absent on a disk that numbers no folders or keeps no time of their making: the number alone is given again. */
    identity?: FolderIdentity
  }
  /** Asks Git once in a window; `undefined` outside a repository, in a shallow clone, whose first commit is not the project's, and when Git gives no answer in time. */
  commit: () => Promise<ProjectCommit | undefined>
}

/**
 * Finds the first commit of the repository a folder lies in, and the folder's place in it.
 * It follows the first parents alone, so a history that was merged in later does not count, and there is one first commit.
 * @param folder - The opened folder.
 * @returns Both; `undefined` where Git has no answer or a wrong one ({@link OpenedProject.commit}).
 * @example await commitOf('/work/shop/packages/app') // => { first: '07c4eb7e…', place: 'packages/app/' }
 */
async function commitOf(folder: string): Promise<ProjectCommit | undefined> {
  const git = (gitArguments: string[]): Promise<string> =>
    runOpenedFolderGit(folder, gitArguments, {
      timeoutMs: PROJECT_COMMIT_BOUND_MS,
      maxBuffer: 65_536,
    })
  try {
    const [shallow, place = ''] = (
      await git(['rev-parse', '--is-shallow-repository', '--show-prefix'])
    ).split('\n')
    if (shallow !== 'false') return undefined
    const first = await git([
      'rev-list',
      '--first-parent',
      '--max-parents=0',
      'HEAD',
    ])
    return projectCommitSchema.parse({ first: first.trim(), place })
  } catch {
    return undefined
  }
}

/**
 * Describes the project a window has open, for the choice of its library ({@link ProjectLibrary.open}).
 * @param path - The real path of the opened folder.
 * @returns The project. It does not reject: what cannot be read is left out, and the path decides as before.
 * @example (await openedProjectAt('/work/shop')).folder?.identity // => { number: '2744933635', createdAt: '1798755500137254279' }
 */
export async function openedProjectAt(path: string): Promise<OpenedProject> {
  const folder = await readFolder(path)
  let commit: Promise<ProjectCommit | undefined> | undefined
  return {
    path,
    ...(typeof folder === 'object' ? { folder } : {}),
    commit: () => (commit ??= commitOf(path)),
  }
}
