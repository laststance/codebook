import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join, win32 } from 'node:path'

import { WIKI_MANIFEST_FILE, WIKI_PUBLICATION_RECEIPT_FILE } from '../constants'

import type { WikiPublicationPlace } from './isWikiMovedWithProject'
import { modifiedAtMsOf } from './modifiedAtMsOf'
import {
  readWikiRegularFile,
  type WikiRegularFile,
} from './readWikiRegularFile'

/** What the publication receipt of a Wiki folder says: the publication's identity ({@link readWikiPublicationIdentity}) and the place it was written for ({@link WikiPublicationPlace}), each `undefined` where the receipt does not say it. */
type WikiPublication = {
  identity: string | undefined
  place: WikiPublicationPlace | undefined
}

/**
 * Reads the place a publication receipt was written for; called by {@link publicationOf}.
 * @param receipt - The parsed receipt, whatever JSON it is.
 * @returns The project's folder and the Wiki folder; `undefined` for anything but the receipt of a published Wiki, and for one whose folders are not absolute on any system, which the publisher refuses too.
 * @example placeOfReceipt({ schemaVersion: 1, kind: 'published', repositoryRoot: '/repo', output: '/repo/.codebook/wiki' }) // => { repositoryRoot: '/repo', output: '/repo/.codebook/wiki' }
 */
function placeOfReceipt(receipt: unknown): WikiPublicationPlace | undefined {
  if (typeof receipt !== 'object' || receipt === null) return undefined
  const [schemaVersion, kind, repositoryRoot, output]: unknown[] = [
    'schemaVersion',
    'kind',
    'repositoryRoot',
    'output',
  ].map((field) => Reflect.get(receipt, field))
  return schemaVersion === 1 &&
    kind === 'published' &&
    typeof repositoryRoot === 'string' &&
    typeof output === 'string' &&
    [repositoryRoot, output].every((folder) => win32.isAbsolute(folder))
    ? { repositoryRoot, output }
    : undefined
}

/**
 * Says whether a parsed publication receipt vouches for a manifest; called by {@link publicationOf}.
 * @param receipt - The parsed receipt, whatever JSON it is.
 * @param manifestSha256 - The hash of the manifest now on disk.
 * @returns Whether the receipt is an object whose `manifestSha256` is that hash.
 * @example
 * isReceiptOfManifest({ manifestSha256: 'dc9d3160…' }, 'dc9d3160…') // => true
 * isReceiptOfManifest(null, 'dc9d3160…')                          // => false
 */
function isReceiptOfManifest(
  receipt: unknown,
  manifestSha256: string,
): boolean {
  return (
    typeof receipt === 'object' &&
    receipt !== null &&
    'manifestSha256' in receipt &&
    receipt.manifestSha256 === manifestSha256
  )
}

/**
 * Reads what a receipt file says beside a manifest file, both of which are there; called by {@link readWikiPublicationFromFiles}.
 * @param receiptFile - The publisher's receipt file.
 * @param manifestFile - The manifest file.
 * @returns
 * - `identity`: `<the manifest's hash>@<inode number of the receipt file, in decimal digits>` when the receipt names that hash; `undefined` when it does not (edited, or mid-replacement)
 * - `place`: where the Wiki was written for ({@link placeOfReceipt})
 * - Neither for a receipt that is no JSON
 * @example
 * publicationOf(receiptFile, manifestFile) // => { identity: 'dc9d3160…@1837466', place: { repositoryRoot: '/repo', output: '/repo/.codebook/wiki' } }
 */
function publicationOf(
  receiptFile: WikiRegularFile,
  manifestFile: WikiRegularFile,
): WikiPublication {
  try {
    const receipt: unknown = JSON.parse(receiptFile.bytes.toString('utf8'))
    const manifestSha256 = createHash('sha256')
      .update(manifestFile.bytes)
      .digest('hex')
    return {
      identity: isReceiptOfManifest(receipt, manifestSha256)
        ? `${manifestSha256}@${receiptFile.inode}`
        : undefined,
      place: placeOfReceipt(receipt),
    }
  } catch {
    return { identity: undefined, place: undefined }
  }
}

/** The last publication read for each Wiki folder, with the stamps of the receipt and the manifest it was read from. */
const publicationByFolder = new Map<
  string,
  { stamps: string } & WikiPublication
>()

/**
 * Stamps a file by its inode number, modification time and size; called by {@link readStampsOnDisk} and {@link readWikiPublicationFromFiles}, so the files are read and hashed again only after one changed.
 * @param file - The inode number as decimal text (read exactly: a number would round one above 2^53), the modification time and the size of one file.
 * @returns The three values in one text.
 * @example
 * fileStamp({ inode: '1837466', modifiedAtMs: 1790000000000.5, size: 412 }) // => '1837466:1790000000000.5:412'
 */
function fileStamp(file: {
  inode: string
  modifiedAtMs: number
  size: number
}): string {
  return `${file.inode}:${file.modifiedAtMs}:${file.size}`
}

/**
 * Stamps the receipt and the manifest as they are on disk now, without reading them; called by {@link readWikiPublication} before it decides whether the last read still holds.
 * @param paths - The receipt's and the manifest's paths, in that order.
 * @returns
 * - Both are regular files: their two stamps ({@link fileStamp}) in one text
 * - Either is missing, a link or no regular file: undefined, so the files are read and the reader decides
 * @example
 * await readStampsOnDisk(['/repo/.codebook/wiki/codebook-publication.json', '/repo/.codebook/wiki/codebook-wiki.json']) // => '1837466:1790000000000.5:96|1837462:1790000000000.25:412'
 */
async function readStampsOnDisk(paths: string[]): Promise<string | undefined> {
  const stamps: string[] = []
  for (const path of paths) {
    // A link is not followed, as the read itself does not follow it. The numbers are exact, as those of the read are.
    const fileStat = await lstat(path, { bigint: true }).catch(() => undefined)
    if (!fileStat?.isFile()) return undefined
    stamps.push(
      fileStamp({
        inode: fileStat.ino.toString(),
        modifiedAtMs: modifiedAtMsOf(fileStat),
        size: Number(fileStat.size),
      }),
    )
  }
  return stamps.join('|')
}

/**
 * Reads the receipt and the manifest; called by {@link readWikiPublication} when it holds no read of the files as they are on disk now.
 * @param receiptPath - The publisher's receipt.
 * @param manifestPath - The manifest.
 * @returns
 * - Both are regular files within the limit: what the receipt says ({@link publicationOf}) with the stamps of the bytes just read, so a change during the read is read again next time
 * - Either cannot be read: undefined
 * @example
 * await readWikiPublicationFromFiles('/repo/.codebook/wiki/codebook-publication.json', '/repo/.codebook/wiki/codebook-wiki.json')
 * // => { stamps: '1837466:1790000000000.5:96|1837462:1790000000000.25:412', identity: 'dc9d3160…@1837466', place: { … } }
 */
async function readWikiPublicationFromFiles(
  receiptPath: string,
  manifestPath: string,
): Promise<({ stamps: string } & WikiPublication) | undefined> {
  const receiptFile = await readWikiRegularFile(receiptPath)
  const manifestFile = await readWikiRegularFile(manifestPath)
  if (!receiptFile || !manifestFile) return undefined
  return {
    stamps: [receiptFile, manifestFile]
      .map((file) => fileStamp({ ...file, size: file.bytes.length }))
      .join('|'),
    ...publicationOf(receiptFile, manifestFile),
  }
}

/**
 * Reads what the publication receipt of a Wiki folder says, from the last read while neither the receipt nor the manifest changed since.
 *
 * Why the last read is kept: the reader asks at every request, and the receipt holds the manifest's text twice, so both files are read and hashed again only after a change.
 * Called by {@link readWikiPublicationIdentity} for the identity, and by {@link manifestOfProjectWiki} for the place.
 * @param outputDirectory - Resolved Wiki output folder.
 * @returns What the receipt says, each part `undefined` where it does not say it; `undefined` when the receipt or the manifest is missing or no regular file.
 * @example await readWikiPublication('/new/.codebook/wiki') // => { stamps: '…', identity: 'dc9d3160…@1837466', place: { repositoryRoot: '/old', output: '/old/.codebook/wiki' } }
 */
export async function readWikiPublication(
  outputDirectory: string,
): Promise<WikiPublication | undefined> {
  const receiptPath = join(outputDirectory, WIKI_PUBLICATION_RECEIPT_FILE)
  const manifestPath = join(outputDirectory, WIKI_MANIFEST_FILE)
  const stampsOnDisk = await readStampsOnDisk([receiptPath, manifestPath])
  const cached = publicationByFolder.get(outputDirectory)
  // Neither file changed since the last read: it still holds. Files that cannot be stamped never equal a kept stamp.
  if (cached && cached.stamps === stampsOnDisk) return cached
  const read = await readWikiPublicationFromFiles(receiptPath, manifestPath)
  if (read) publicationByFolder.set(outputDirectory, read)
  else publicationByFolder.delete(outputDirectory)
  return read
}
