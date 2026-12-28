import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { WIKI_FIGURE_MODULES } from '../../explainerFamilies'

/** The files the Wiki publisher loads, by their path inside an installation; `publisherParts.test.ts` holds the list the setup checks equal to what the publisher imports. */
export const PUBLISHER_PARTS: readonly string[] = [
  'skills/codebook/render-wiki.mjs',
  'skills/codebook/render-wiki-diagrams.mjs',
  'skills/codebook/diagram-layout.mjs',
  'skills/codebook/wiki-draft.mjs',
  ...WIKI_FIGURE_MODULES.map((name) => `skills/codebook/${name}`),
  'skills/codebook/reader-shell.html',
  'dist/wikiFigureSource.js',
]

/**
 * Writes the files the Wiki publisher loads into a test installation, one line each.
 *
 * Why it exists: setup refuses an installation that lacks one of them, and reads nothing from them. Called by {@link writeSkillReferences} and {@link installBundledSkill}, which make the rest of the installation.
 * @param extensionPath - The installation's folder.
 * @example
 * await writePublisherParts(join(directory, 'extension'))
 */
export async function writePublisherParts(
  extensionPath: string,
): Promise<void> {
  await mkdir(join(extensionPath, 'dist'), { recursive: true })
  await mkdir(join(extensionPath, 'skills', 'codebook'), { recursive: true })
  for (const part of PUBLISHER_PARTS)
    await writeFile(join(extensionPath, ...part.split('/')), `// ${part}\n`)
}
