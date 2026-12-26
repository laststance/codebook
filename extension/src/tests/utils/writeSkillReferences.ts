import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { BUNDLED_SKILL_FILES } from './readBundledSkillFile'
import { writePublisherParts } from './writePublisherParts'

/**
 * Writes the reference files of the bundled skill and the files its Wiki publisher loads into a test installation, so an installation whose skill names the publisher path is whole.
 *
 * Why it exists: setup refuses an installation whose skill names `{{CODEBOOK_PUBLISHER_PATH}}` while a reference beside it or a part of the publisher is missing, because the copy sends its chat to that folder. Called by the skill deployment tests of every host when they build an installed extension; the files hold one line each, since setup reads no rule from them.
 * @param skillFolder - The installation's `skills/codebook` folder.
 * @example
 * await writeSkillReferences(join(extensionPath, 'skills', 'codebook'))
 */
export async function writeSkillReferences(skillFolder: string): Promise<void> {
  await mkdir(join(skillFolder, 'references'), { recursive: true })
  // Only the references: the entry and the publisher are each test's own.
  for (const file of BUNDLED_SKILL_FILES.filter((name) =>
    name.startsWith('references/'),
  ))
    await writeFile(join(skillFolder, file), `# ${file}\n`)
  await writePublisherParts(join(skillFolder, '..', '..'))
}
