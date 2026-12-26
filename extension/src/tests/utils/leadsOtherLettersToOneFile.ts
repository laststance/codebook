import { access, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { removeTestFolder } from './removeTestFolder'

/** Why a test of one file under two spellings is skipped, such as on Linux. */
export const TELLS_LETTER_CASES_APART =
  'this file system tells letter cases apart, so one file has one spelling'
/** Why a test of two files whose names differ in letter case only is skipped, such as on macOS. */
export const JOINS_LETTER_CASES =
  'this file system joins the letter cases, so the two names cannot be two files'

/**
 * Tells whether the file system of the temporary folders leads `App.ts` and `app.ts` to one file, as macOS and Windows do by default.
 * Called by the tests of files loaded in another letter case, which need one answer or the other.
 * @returns `true` when both names lead to one file.
 * @example if (!(await leadsOtherLettersToOneFile())) return context.skip(TELLS_LETTER_CASES_APART)
 */
export async function leadsOtherLettersToOneFile(): Promise<boolean> {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-letter-case-'))
  try {
    await writeFile(join(folder, 'app.ts'), '')
    return await access(join(folder, 'App.ts')).then(
      () => true,
      () => false,
    )
  } finally {
    await removeTestFolder(folder)
  }
}
