import { lstat, readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import {
  WIKI_PUBLICATION_RECEIPT_FILE,
  WIKI_SCRATCH_FOLDER,
  WIKI_SCRATCH_SIBLING_INFIX,
  WIKI_UPDATE_MARKER_CLOCK_TOLERANCE_MS,
} from '../constants'

import { listFolderTreeWithoutFollowing } from './listFolderTreeWithoutFollowing'
import { isWatchedSibling } from './readWikiWatchStamp'

/** Reads when an entry was last written; 0 for one that is gone. Called by {@link lastWikiRunWriteMs}. @example await writtenAtMs('/repo/gone') // => 0 */
async function writtenAtMs(path: string): Promise<number> {
  return (await lstat(path).catch(() => undefined))?.mtimeMs ?? 0
}

/** Lists the folders the publisher prepared beside a Wiki, each with a receipt. Called by {@link lastWikiRunWriteMs}. @example await preparedFoldersOf('/repo/.codebook/wiki') // => ['/repo/.codebook/wiki.stage-3f6c'] */
async function preparedFoldersOf(outputDirectory: string): Promise<string[]> {
  const parent = dirname(outputDirectory)
  const siblings = await readdir(parent, { withFileTypes: true }).catch(
    () => [],
  )
  const folders: string[] = []
  for (const sibling of siblings) {
    if (!isWatchedSibling(sibling, basename(outputDirectory))) continue
    const folder = join(parent, sibling.name)
    if (await writtenAtMs(join(folder, WIKI_PUBLICATION_RECEIPT_FILE)))
      folders.push(folder)
  }
  return folders
}

/** Lists the scratch folders that the publisher made beside a Wiki outside the project, whose `.codebook/scratch` it could not use. Called by {@link lastWikiRunWriteMs}. @example await scratchFoldersBeside('/srv/wiki') // => ['/srv/wiki.scratch-3f6c'] */
async function scratchFoldersBeside(
  outputDirectory: string,
): Promise<string[]> {
  const parent = dirname(outputDirectory)
  const siblings = await readdir(parent, { withFileTypes: true }).catch(
    () => [],
  )
  return siblings
    .filter(
      (sibling) =>
        sibling.isDirectory() &&
        sibling.name.startsWith(
          basename(outputDirectory) + WIKI_SCRATCH_SIBLING_INFIX,
        ),
    )
    .map((sibling) => join(parent, sibling.name))
}

/**
 * Reads when a file was last written into the folders an LLM Wiki run works in: the new Wiki that the publisher prepared beside the published one, and the scratch folders of the chats, which hold the draft's pages.
 *
 * Why: Codebook does not see a chat work, only what it writes. A file dated further ahead than two clocks differ, such as one unpacked from an archive, says nothing about when it was written, and must not stand before the ones the chat writes after it.
 * Called through {@link wikiRunSilence} when a run seems to stand still.
 *
 * @param projectRoot - The opened repository.
 * @param outputDirectory - The resolved Wiki folder.
 * @param nowMs - The time in epoch milliseconds.
 * @returns The time in epoch milliseconds; 0 when neither folder holds anything.
 * @example await lastWikiRunWriteMs('/repo', '/repo/.codebook/wiki', Date.now()) // => 1_790_000_000_000
 */
export async function lastWikiRunWriteMs(
  projectRoot: string,
  outputDirectory: string,
  nowMs: number,
): Promise<number> {
  const folders = [
    join(projectRoot, WIKI_SCRATCH_FOLDER),
    ...(await preparedFoldersOf(outputDirectory)),
    ...(await scratchFoldersBeside(outputDirectory)),
  ]
  let latestMs = 0
  for (const folder of folders) {
    const entries = await listFolderTreeWithoutFollowing(folder).catch(
      () => undefined,
    )
    const paths = (entries ?? []).map((entry) =>
      join(entry.parentPath, entry.name),
    )
    for (const path of [folder, ...paths]) {
      const writtenMs = await writtenAtMs(path)
      if (writtenMs <= nowMs + WIKI_UPDATE_MARKER_CLOCK_TOLERANCE_MS)
        latestMs = Math.max(latestMs, writtenMs)
    }
  }
  return latestMs
}
