import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'

import { LIBRARY_PACKAGE_JSON_LIMIT_BYTES } from '../constants'

/**
 * Reads a folder's `package.json` without ever blocking on a non-regular file.
 *
 * Why it exists: detection runs before the freeze's deadline exists, so a `package.json` that is a FIFO must not hang the read. Called by the detection of a workspace library, by the search for its build maps and by {@link findLibraryBuild}.
 * @param folder - An absolute folder.
 * @returns The parsed value, or `undefined` for a missing, unreadable, non-regular or oversized `package.json`.
 * @example
 * await readPackageManifest('/repo/packages/core') // => { name: '@scope/core', main: './out/index.js' }
 */
export async function readPackageManifest(folder: string): Promise<unknown> {
  const file = join(folder, 'package.json')
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    // O_NONBLOCK makes opening a FIFO return at once instead of waiting for a writer.
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile() || info.size > LIBRARY_PACKAGE_JSON_LIMIT_BYTES)
      return undefined
    // Read from the same handle, one byte past the limit to notice growth after the stat.
    const buffer = Buffer.alloc(LIBRARY_PACKAGE_JSON_LIMIT_BYTES + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead > LIBRARY_PACKAGE_JSON_LIMIT_BYTES) return undefined
    return JSON.parse(buffer.toString('utf8', 0, bytesRead))
  } catch {
    return undefined
  } finally {
    await handle?.close()
  }
}
