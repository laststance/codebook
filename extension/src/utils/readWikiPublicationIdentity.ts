import { readWikiPublication } from './readWikiPublication'

/**
 * Reads the identity of the publication a Wiki folder holds: which manifest the publisher's receipt vouches for, and which receipt file says so.
 *
 * Why: a changed manifest alone does not prove a publish. A `git checkout`, an editor's save or a copy puts the same or other bytes under a new inode while the old receipt stays; only the publisher writes a new receipt file that names the manifest's hash. A run counts a publish only when this identity differs from the one it started with. The manifest carries every page's text, so the identity of a folder is kept with the receipt's and the manifest's inode, modification time and size, and the files are read and hashed again only when one of them changed.
 * Trigger: the extension reads it when an update starts, on each look of {@link waitForWikiPublish} and when a run ends; the Wiki reader reads it for every `api/update-status` answer and every served page.
 *
 * @param outputDirectory - Resolved Wiki output folder.
 * @returns
 * - The receipt names the hash of the manifest now on disk: `<that hash>@<inode number of the receipt file, in decimal digits>`; the number is read exactly, so two receipt files are told apart also where a JavaScript number would round both ids to one value (file ids on NTFS can pass 2^53)
 * - No receipt, no manifest, either one not a regular file, or a manifest the receipt does not name (edited, or mid-replacement): undefined
 *
 * @example
 * ```ts
 * await readWikiPublicationIdentity('/repo/.codebook/wiki') // => 'dc9d3160…@1837466'
 * // After `git checkout -- .codebook/wiki/codebook-wiki.json` puts the same bytes back: the same value, so no publish is seen.
 * ```
 */
export async function readWikiPublicationIdentity(
  outputDirectory: string,
): Promise<string | undefined> {
  return (await readWikiPublication(outputDirectory))?.identity
}
