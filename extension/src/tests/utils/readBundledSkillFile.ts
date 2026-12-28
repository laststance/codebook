import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { WIKI_FIGURE_REFERENCES } from '../../explainerFamilies'

/** One file of the bundled Codebook skill, named by its path inside `skills/codebook`. */
export type BundledSkillFile = 'SKILL.md' | `references/${string}.md`

/** The reference files of the bundled skill in the order the setup writes them into its receipt; `skillStructure.test.ts` writes them down by hand, so no other test repeats the list. */
export const SKILL_REFERENCES: readonly `references/${string}.md`[] = [
  'references/browser-and-server-runs.md',
  'references/test-extension-script-runs.md',
  'references/deepwiki.md',
  'references/wiki-check.md',
  'references/wiki-recovery.md',
  ...WIKI_FIGURE_REFERENCES.map(
    (name) => `references/${name.replace(/\.md$/, '')}.md` as const,
  ),
  'references/explainer-recorded.md',
  'references/laravel-runs.md',
]

/** The files of the bundled Codebook skill, by their path inside `skills/codebook`: the entry every chat loads, then the references it routes to. */
export const BUNDLED_SKILL_FILES: readonly BundledSkillFile[] = [
  'SKILL.md',
  ...SKILL_REFERENCES,
]

/** What begins a block of its own in Markdown, so it does not go on the line before: a list item, a table row, a heading, a quotation or a fence. */
const BLOCK_START = /^\s*(?:[-*+>] |\d+\. |#+ |\||```)/

/**
 * Joins the lines of each paragraph and list item, as Markdown shows them.
 *
 * Why it exists: the skill's paragraphs are broken at sentence ends, because the reading tools of some chats cut a line after 2,000 characters; a test pins a passage whatever line it is broken at.
 * Called by {@link readBundledSkillFile}.
 *
 * @example unwrapped('One.\nTwo.\n\n- a\nb') // => 'One. Two.\n\n- a b'
 */
export function unwrapped(markdown: string): string {
  let isVerbatim = false
  return markdown.split('\n').reduce((text, line, index, lines) => {
    const before = lines[index - 1] ?? ''
    // Code and the header of the skill keep their lines.
    const isFence = line.trimStart().startsWith('```')
    const wasVerbatim = isVerbatim
    if (isFence || line === '---') isVerbatim = !isVerbatim
    const goesOn =
      index > 0 &&
      !wasVerbatim &&
      !isFence &&
      before.trim() !== '' &&
      line.trim() !== '' &&
      line !== '---' &&
      before !== '---' &&
      !before.trimStart().startsWith('```') &&
      !BLOCK_START.test(line) &&
      !/^\s*(?:\||#+ )/.test(before)
    return index === 0 ? line : `${text}${goesOn ? ' ' : '\n'}${line}`
  }, '')
}

/**
 * Reads one file of the bundled Codebook skill, so a docs test pins a sentence in the file a chat reads it from.
 *
 * Why it exists: the skill is a short `SKILL.md` plus reference files read on demand, so a test must read the file that holds its paragraph, not one whole skill. Called by the docs tests in `src/tests` that pin the skill's words; tests run from `dist/tests/utils`, so the path climbs three folders to the extension root.
 * @param file - The file's path inside `skills/codebook`.
 * @returns The file's text, each paragraph on one line ({@link unwrapped}).
 * @example
 * const runs = await readBundledSkillFile('references/browser-and-server-runs.md')
 * runs.startsWith('# Codebook: browser and server runs') // => true
 */
export async function readBundledSkillFile(
  file: BundledSkillFile,
): Promise<string> {
  return unwrapped(
    await readFile(
      join(__dirname, '..', '..', '..', 'skills', 'codebook', file),
      'utf8',
    ),
  )
}
