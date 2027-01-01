import { opendir, realpath, stat } from 'node:fs/promises'

import { HANGING_LOOKS_LIMIT, OUTSIDE_LOOK_BOUND_MS } from '../constants'
import { realPathOfFolder } from '../utils/realPathOfFolder'
import { settledWithin } from '../utils/settledWithin'
import { systemErrorCode } from '../utils/systemErrorCode'

import type { FolderIdentity } from './projectRecord'

/** The folder that stands at a path now. */
type StandingFolder = {
  /** The disk it lies on. */
  device: string
  /** Absent on a disk that numbers no folders or keeps no time of their making: the number alone is given again. */
  identity?: FolderIdentity
  /** Where a link at the path leads; the path itself without one. */
  realPath: string
  /** Whether nothing lies in it, as after its files were moved away. */
  isEmpty: boolean
}

/** What a look at a path found: a folder; `gone` when nothing stands there, or no folder; `unknown` for a place that gives no answer, which nobody may call gone. */
export type FolderFound = StandingFolder | 'gone' | 'unknown'

/** The looks at places outside the opened project and Codebook's storage: folders that were opened before, which can lie on a disk that is not connected or a server that does not answer. Neither rejects. */
export type OutsideLooks = {
  folderAt: (path: string) => Promise<FolderFound>
  /** The path without links, also of a folder that is gone; `unknown` when the way gives no answer. */
  realPathOf: (path: string) => Promise<string>
}

/** Tells whether a folder holds nothing, by its first entry alone; one that cannot be opened is taken for filled. */
async function isEmptyFolder(path: string): Promise<boolean> {
  try {
    const folder = await opendir(path)
    try {
      return (await folder.read()) === null
    } finally {
      await folder.close()
    }
  } catch {
    return false
  }
}

/**
 * Looks which folder stands at a path.
 * @param path - The path.
 * @returns What was found ({@link FolderFound}). It never rejects.
 * @example await readFolder('/work/shop') // => { device: '16777230', identity: { number: '2744933635', createdAt: '1798755500137254279' }, realPath: '/work/shop', isEmpty: false }
 */
export async function readFolder(path: string): Promise<FolderFound> {
  try {
    const found = await stat(path, { bigint: true })
    if (!found.isDirectory()) return 'gone'
    return {
      device: String(found.dev),
      ...(found.ino > 0n && found.birthtimeNs > 0n
        ? {
            identity: {
              number: String(found.ino),
              createdAt: String(found.birthtimeNs),
            },
          }
        : {}),
      realPath: await realpath(path).catch(() => path),
      isEmpty: await isEmptyFolder(path),
    }
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes(systemErrorCode(error))
      ? 'gone'
      : 'unknown'
  }
}

/**
 * Names the disk or the server a path lies on, as far as the path tells.
 * @param path - An absolute path.
 * @param platform - The system whose path it is; this one unless a test names another.
 * @returns Its first two parts: a volume of macOS, a mounted drive of Linux, a share of a server; the drive letter on Windows.
 * @example
 * diskOf('/Volumes/work/shop', 'darwin') // => '/Volumes/work'
 * diskOf('\\\\server\\share\\shop', 'win32') // => '\\\\server\\share'
 * diskOf('C:\\work\\shop', 'win32') // => 'C:'
 */
export function diskOf(
  path: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32') return path.split('/').slice(0, 3).join('/')
  return (
    /^(?:\\\\[^\\]+\\[^\\]+|[A-Za-z]:)/.exec(path)?.[0].toUpperCase() ?? path
  )
}

/**
 * Makes the looks of a window, each of which ends in time.
 *
 * Why: a folder that was opened once can lie on a server that does not answer. Such a look never ends and keeps one of the four threads with which Node reads every file of the editor's extensions; four of them would stop all reading. So one look is made at a time, {@link OUTSIDE_LOOK_BOUND_MS} is waited for it, and while it hangs its disk is not looked at again. Another disk still is, until {@link HANGING_LOOKS_LIMIT} looks hang: a dead server does not end the search for every other project.
 * @param looks - The looks themselves, which may never end; the real ones unless a test gives others.
 * @returns The same looks. What gets no answer is `unknown`.
 * @example const { folderAt } = createOutsideLooks({ folderAt: readFolder, realPathOf: realPathOfFolder })
 */
export function createOutsideLooks(looks: OutsideLooks): OutsideLooks {
  const hangingDisks = new Set<string>()
  let lastLook: Promise<unknown> = Promise.resolve()
  const look = async <Answer>(
    path: string,
    read: (path: string) => Promise<Answer>,
  ): Promise<Answer | 'unknown'> => {
    const disk = diskOf(path)
    if (hangingDisks.has(disk) || hangingDisks.size >= HANGING_LOOKS_LIMIT)
      return 'unknown'
    const answer = read(path)
    if (await settledWithin(answer, OUTSIDE_LOOK_BOUND_MS)) return answer
    hangingDisks.add(disk)
    void answer.finally(() => hangingDisks.delete(disk))
    return 'unknown'
  }
  /** Looks once every look before has ended or was given up. */
  const inTurn = <Answer>(
    path: string,
    read: (path: string) => Promise<Answer>,
  ): Promise<Answer | 'unknown'> => {
    const turn = lastLook.then(() => look(path, read))
    lastLook = turn
    return turn
  }
  return {
    folderAt: (path) => inTurn(path, looks.folderAt),
    realPathOf: (path) => inTurn(path, looks.realPathOf),
  }
}

/** The looks of this window: every look at a folder outside the opened project goes through them. */
export const outsideLooks: OutsideLooks = createOutsideLooks({
  folderAt: readFolder,
  realPathOf: realPathOfFolder,
})
