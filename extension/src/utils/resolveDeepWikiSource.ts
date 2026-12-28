import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'

import { isMissingEntryError } from './isMissingEntryError'

/** Finds one cited path inside the opened checkout; called by {@link resolveDeepWikiSource} for each reading of a link. @returns The canonical file. @throws For a path that is no path of the project, or a file that is not there. @example await fileInProject('/repo', 'src/main.ts') // => '/repo/src/main.ts' */
async function fileInProject(
  projectRoot: string,
  citedPath: string,
): Promise<string> {
  if (!citedPath || isAbsolute(citedPath) || citedPath.includes('\0'))
    throw new Error('The Wiki citation has an invalid source path.')
  const filePath = await realpath(join(projectRoot, citedPath)).catch(
    (error: unknown) => {
      if (!isMissingEntryError(error)) throw error
      throw new Error(
        `${citedPath} is not in this project any more. It was moved, renamed or deleted after the Wiki was written; Update LLM Wiki writes the pages anew from the files that are there.`,
      )
    },
  )
  const projectRelativePath = relative(projectRoot, filePath)
  // Realpath also rejects symlinks that escape the selected repository.
  if (
    !projectRelativePath ||
    projectRelativePath === '..' ||
    projectRelativePath.startsWith(`..${sep}`)
  )
    throw new Error('The Wiki citation points outside the opened project.')
  return filePath
}

/**
 * Finds the file a citation of the Wiki opens, only inside the opened checkout, and whether it changed since.
 * Called by the URI handler of `activate` after it knows that the link belongs to this project ({@link isLinkOfProject}).
 *
 * @param projectRoot - Canonical opened workspace root.
 * @param citedPaths - What the link's path can mean ({@link editorLinkReadings}), the likeliest first.
 * @param citedHash - The SHA-256 the file had when it was cited; absent in an old link.
 * @returns The canonical file and whether its contents differ; of two files that both are there, the one the hash belongs to.
 * @throws What is wrong with the first reading, when none names a file of the project.
 * @example
 * await resolveDeepWikiSource('/repo', ['src/+page.svelte', 'src/ page.svelte'], sha256) // => { filePath: '/repo/src/+page.svelte', changed: false }
 */
export async function resolveDeepWikiSource(
  projectRoot: string,
  citedPaths: readonly string[],
  citedHash: string | undefined,
): Promise<{ filePath: string; changed: boolean }> {
  if (citedHash && !/^[a-f0-9]{64}$/i.test(citedHash))
    throw new Error('The Wiki citation has an invalid source hash.')
  let first: { filePath: string; changed: boolean } | undefined
  let refusal: unknown
  // A link without a path is refused like one with an empty path.
  for (const citedPath of citedPaths.length > 0 ? citedPaths : [''])
    try {
      const filePath = await fileInProject(projectRoot, citedPath)
      const found = createHash('sha256')
        .update(await readFile(filePath))
        .digest('hex')
      if (found === citedHash?.toLowerCase())
        return { filePath, changed: false }
      first ??= { filePath, changed: true }
    } catch (error) {
      refusal ??= error
    }
  if (first) return first
  throw refusal
}
