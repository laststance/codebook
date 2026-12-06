import { chmod, lstat, mkdir } from 'node:fs/promises'

import { PRIVATE_DIRECTORY_MODE } from '../constants'

import { describeNoStorageFolder } from './describeNoStorageFolder'

/**
 * Makes the folder of Codebook's private connection descriptors and limits it to its owner, after a look that finds a real folder there.
 * The server start of every editor calls it before the bearer descriptor is written: a link at that path would send both the mode change and the descriptor to wherever the link leads, so the look runs before the mode change and a link, or anything that is no folder, ends the start with nothing changed.
 * @param directory - The agent folder inside Codebook's private storage.
 * @throws The sentence of {@link describeNoStorageFolder} naming the folder when a link or a file stands at the path; what `mkdir` or `chmod` throws otherwise.
 * @example await makePrivateAgentFolder('/storage/agent')
 */
export async function makePrivateAgentFolder(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE })
  // Looked at without following a link, so a link to a folder is refused as well.
  const standing = await lstat(directory)
  if (standing.isSymbolicLink() || !standing.isDirectory())
    throw new Error(
      describeNoStorageFolder('Agent folder', directory, standing),
    )
  await chmod(directory, PRIVATE_DIRECTORY_MODE)
}
