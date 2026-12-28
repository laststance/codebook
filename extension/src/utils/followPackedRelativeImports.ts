import { STATIC_PAGE_LIBRARY_READ_LIMIT_BYTES } from '../constants'

import { listRelativePackedImports } from './listRelativePackedImports'
import { packedFileOfCdnAddress } from './packedFileOfCdnAddress'
import type {
  PackedLibraryFiles,
  ServedPackedFile,
} from './servePackedLibraryFile'

/** The packed files a page loads, and whether every one of them was read. */
type PackedPageFiles = Readonly<{
  /** Each file with the address the browser loads it from. */
  files: ReadonlyArray<Readonly<{ url: string; served: ServedPackedFile }>>
  /** False when the search ended at {@link STATIC_PAGE_LIBRARY_READ_LIMIT_BYTES}, so a file that is not listed may still be loaded. */
  isWhole: boolean
}>

/**
 * Lists the packed files a page loads: those its CDN addresses stand for, and every file they import by relative specifier.
 *
 * Why it exists: a built library often splits into an entry and chunks (`import './chunk.mjs'`), and a stop in a chunk's source is mapped only by the chunk's own map; the browser asks the CDN for the chunk by the entry's URL, so the chunk's address is the specifier resolved against the entry's address. Called by the library seal's reader of the packed files.
 * @param files - The packed copy's files, read through the instance the redirect serves.
 * @param packageName - The library's package name.
 * @param addresses - The CDN addresses of the library that the page names.
 * @returns Each file once, the page's own first, and whether the search read them all.
 * @example
 * await followPackedRelativeImports(files, 'lib', ['https://unpkg.com/lib@1/dist/lib.mjs'])
 * // => { files: [{ url: '…/dist/lib.mjs', served: … }, { url: 'https://unpkg.com/lib@1/dist/chunk.mjs', served: … }], isWhole: true }
 */
export async function followPackedRelativeImports(
  files: PackedLibraryFiles,
  packageName: string,
  addresses: readonly string[],
): Promise<PackedPageFiles> {
  const found = new Map<string, ServedPackedFile>()
  const listed = (): PackedPageFiles['files'] =>
    [...found].map(([url, served]) => ({ url, served }))
  // Files that import each other come to an end: an address waits once.
  const waiting = new Set(addresses)
  let readBytes = 0
  for (const address of waiting) {
    const file = await packedFileOfCdnAddress(files, packageName, address)
    if (file === undefined || found.has(file.url)) continue
    const { url, served } = file
    readBytes += served.body.length
    if (readBytes > STATIC_PAGE_LIBRARY_READ_LIMIT_BYTES)
      return { files: listed(), isWhole: false }
    found.set(url, served)
    for (const next of listRelativePackedImports(
      served.text ?? '',
      url,
      packageName,
    ))
      waiting.add(next)
  }
  return { files: listed(), isWhole: true }
}
