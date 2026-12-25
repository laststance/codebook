import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** The files of the bundled Codebook skill, by their path inside `skills/codebook`: the entry every chat loads, then the four references it routes to. */
export const BUNDLED_SKILL_FILES = [
  'SKILL.md',
  'references/browser-and-server-runs.md',
  'references/test-extension-script-runs.md',
  'references/deepwiki.md',
  'references/explainer-patterns.md',
  'references/explainer-recorded.md',
] as const

/** One file of the bundled Codebook skill, named by its path inside `skills/codebook`. */
export type BundledSkillFile = (typeof BUNDLED_SKILL_FILES)[number]

/**
 * Reads one file of the bundled Codebook skill, so a docs test pins a sentence in the file a chat reads it from.
 *
 * Why it exists: the skill is a short `SKILL.md` plus reference files read on demand, so a test must read the file that holds its paragraph, not one whole skill. Called by the docs tests in `src/tests` that pin the skill's words; tests run from `dist/tests/utils`, so the path climbs three folders to the extension root.
 * @param file - The file's path inside `skills/codebook`.
 * @returns The file's text.
 * @example
 * const runs = await readBundledSkillFile('references/browser-and-server-runs.md')
 * runs.startsWith('# Codebook: browser and server runs') // => true
 */
export function readBundledSkillFile(file: BundledSkillFile): Promise<string> {
  return readFile(
    join(__dirname, '..', '..', '..', 'skills', 'codebook', file),
    'utf8',
  )
}
