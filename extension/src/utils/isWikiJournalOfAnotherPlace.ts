import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { isInsideFolder } from './isInsideFolder'
import { readWikiRegularFile } from './readWikiRegularFile'

/**
 * Says whether a publish journal beside the Wiki folder is of another place, as one that came here with a project that was renamed, moved or cloned: it lies in the project, and names another project, or a Wiki folder in another folder. Beside a Wiki outside the project, which several projects may share, such a journal is a neighbour's, whose own recovery needs it.
 * Why: the publisher never carries out such a journal here and says so in a sentence of its own; this draws the same line (`isJournalOfAnotherPlace` of `skills/codebook/publish-wiki.mjs`).
 * Called by {@link findWikiUpdateStartBlock} for a journal that stands without a publish lock.
 * @param journalPath - The journal beside the Wiki folder.
 * @param projectRoot - Canonical opened project.
 * @returns `true` for a journal of another place; `false` for one of this place, and for a file that is no journal the publisher writes or cannot be read.
 * @example
 * await isWikiJournalOfAnotherPlace('/new/.codebook/wiki.publish-journal.json', '/new') // => true while it names the project /old
 */
export async function isWikiJournalOfAnotherPlace(
  journalPath: string,
  projectRoot: string,
): Promise<boolean> {
  try {
    const file = await readWikiRegularFile(journalPath)
    const journal: unknown = JSON.parse(file?.bytes.toString('utf8') ?? '')
    if (typeof journal !== 'object' || journal === null) return false
    const writtenRoot: unknown = Reflect.get(journal, 'projectRoot')
    const writtenOutput: unknown = Reflect.get(journal, 'output')
    if (typeof writtenRoot !== 'string' || typeof writtenOutput !== 'string')
      return false
    // The publisher names the folder beside which it writes by its real path.
    const folder = await realpath(dirname(journalPath))
    return (
      isInsideFolder(projectRoot, join(folder, basename(journalPath))) &&
      (writtenRoot !== projectRoot || dirname(writtenOutput) !== folder)
    )
  } catch {
    return false
  }
}
