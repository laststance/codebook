import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'

import type { WikiIncludedSource } from '../../utils/answerDeepWikiQuestion'

import { removeTestFolder } from './removeTestFolder'

/**
 * Writes files as an opened repository and lists them as a Wiki's manifest does, for the tests of a Wiki question.
 * @param context - The test, which removes the folder.
 * @param files - The text of each file by its repository path.
 * @returns The repository's folder and its sources, in the order given.
 * @example const { root, sources } = await writeWikiSources(context, { 'src/rows.ts': 'export const ROWS = 5\n' })
 */
export async function writeWikiSources(
  context: TestContext,
  files: Record<string, string>,
): Promise<{ root: string; sources: WikiIncludedSource[] }> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-sources-')),
  )
  context.after(() => removeTestFolder(root))
  const sources: WikiIncludedSource[] = []
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
    sources.push({
      path,
      sha256: createHash('sha256').update(text).digest('hex'),
    })
  }
  return { root, sources }
}
