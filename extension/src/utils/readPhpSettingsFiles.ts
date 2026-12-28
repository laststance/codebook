import { relative } from 'node:path'

import type { StudyError } from '../errors'

import { foldersUpTo } from './foldersUpTo'
import { type NamedValue, readPhpEnvFileValues } from './readPhpEnvFileValues'

/**
 * Reads what the `.env` files of a PHP project set: those of the folder the program starts in and of each one above it, up to the repository's root.
 *
 * Why it exists: a start hides these values and judges by them, and `codebook_status` says beforehand what the start would refuse; both read the same files, or the status calls ready what the start refuses.
 * Called by {@link PhpRunSecrets} and, for the status, by {@link readLaravelApplication}.
 * @param input - The repository's real root, the real folder the program starts in, and how a file that is there and cannot be read is refused, by its path below the root.
 * @returns Every setting with its value; one name can have several.
 * @throws What `refuseUnreadable` builds.
 * @example await readPhpSettingsFiles({ root: '/repo', packageRoot: '/repo/apps/shop', refuseUnreadable }) // => [{ name: 'APP_NAME', value: 'Shop' }, …]
 */
export async function readPhpSettingsFiles({
  root,
  packageRoot,
  refuseUnreadable,
}: {
  root: string
  packageRoot: string
  refuseUnreadable: (file: string, why: string) => StudyError
}): Promise<NamedValue[]> {
  const found: NamedValue[] = []
  for (const folder of foldersUpTo(packageRoot, root))
    found.push(
      ...(await readPhpEnvFileValues(folder, (name, why) =>
        refuseUnreadable(
          [relative(root, folder), name].filter(Boolean).join('/'),
          why,
        ),
      )),
    )
  return found
}
