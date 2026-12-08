import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BUNDLED_SKILL_FILES,
  readBundledSkillFile,
} from './utils/readBundledSkillFile'

test('the bundled skill puts a Wiki run’s temporary scripts into the hidden .codebook/scratch folder inside the workspace, so the editor chat asks for no approval of a path outside it', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      "write a temporary script into the project's hidden `.codebook/scratch/` folder (inside the workspace, never indexed by the Wiki, so the editor asks for no approval of a path outside it), invoke its interpreter explicitly, including read-only scans, and remove that folder once the Wiki is published. Never write a temporary script into project source or outside the workspace.",
    ),
  )
})

// Value: protects=no file of the bundled skill (SKILL.md or a reference) still tells the chat to write a temporary script outside project source, which made the editor chat ask for an approval at every edit and read of one; fails_when=that sentence returns in any file of the skill; no_claim=where the chat writes its scripts (the test above pins the hidden-folder rule)
test('the bundled skill no longer sends temporary scripts outside project source, which made the editor chat ask for an approval at every edit and read of one', async () => {
  // Arrange / Act
  const skill = (
    await Promise.all(
      BUNDLED_SKILL_FILES.map((file) => readBundledSkillFile(file)),
    )
  ).join('\n')

  // Assert
  assert.equal(
    skill.includes('write a temporary script outside project source'),
    false,
  )
})
