import { realpath } from 'node:fs/promises'
import { dirname } from 'node:path'

import { readWikiRegularFile } from './readWikiRegularFile'

/**
 * Says whether a publish journal beside the Wiki folder is of another place, as one that came here with a project that was renamed, moved or cloned: it names another project, or a Wiki folder in another folder.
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
    return (
      writtenRoot !== projectRoot ||
      dirname(writtenOutput) !== (await realpath(dirname(journalPath)))
    )
  } catch {
    return false
  }
}
