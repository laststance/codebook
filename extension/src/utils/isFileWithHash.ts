import { readFileSync } from 'node:fs'

import { sha256 } from '../runtimeSupport/utils/sha256'

/**
 * Says whether a file holds the text of a cited source right now.
 *
 * Why it exists: a file can be written between the check of a run and the moment the program loads it, and then the article's text beside the program's values would be a lie. It reads in one go, so nothing the program tells next is handled before the answer.
 * Called by {@link OwnedPhpTestRun} each time PHP has loaded the file of a declared stop.
 *
 * @param path - The file's real path.
 * @param hash - The SHA-256 of the cited bytes.
 * @returns `false` also for a file that cannot be read: nobody can vouch for it.
 * @example isFileWithHash('/shop/src/Cart.php', sha256(citedText)) // => false once another line was written into it
 */
export function isFileWithHash(path: string, hash: string): boolean {
  try {
    return sha256(readFileSync(path)) === hash
  } catch {
    return false
  }
}
