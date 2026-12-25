import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import { BUNDLED_SKILL_FILES } from './readBundledSkillFile'
import { writePublisherParts } from './writePublisherParts'

/** This extension's own skill folder; tests run from `dist/tests/utils`, so the path climbs three folders to the extension root. */
const BUNDLED_SKILL_FOLDER = join(
  __dirname,
  '..',
  '..',
  '..',
  'skills',
  'codebook',
)

/**
 * Copies the files of the bundled skill that **Codebook: Set Up AI Chat** checks (the entry, each reference and the Wiki publisher) from this extension into a test window's installation folder, as the VSIX ships them, and writes the files that publisher loads, which setup only looks for.
 *
 * Why it exists: every setup checks the installed skill before it reports ready (`checkInstalledSkill`), VS Code's included, so a window test whose installation folder is empty, or whose entry does not name the Wiki publisher, is refused as a damaged installation. Called by the window harnesses that run Set Up AI Chat in a VS Code window, and by the tests that set up Cursor chat from a test installation without comparing the skill's text.
 * @param extensionPath - The test window's installation folder.
 * @example
 * await installBundledSkill(join(directory, 'extension'))
 */
export async function installBundledSkill(
  extensionPath: string,
): Promise<void> {
  const skillFolder = join(extensionPath, 'skills', 'codebook')
  await mkdir(join(skillFolder, 'references'), { recursive: true })
  for (const file of [...BUNDLED_SKILL_FILES, 'publish-wiki.mjs'])
    await copyFile(join(BUNDLED_SKILL_FOLDER, file), join(skillFolder, file))
  await writePublisherParts(extensionPath)
}
