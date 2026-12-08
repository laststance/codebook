import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BUNDLED_SKILL_FILES,
  readBundledSkillFile,
} from './utils/readBundledSkillFile'

// Value: protects=a Wiki run's temporary scripts stay in a new folder of the run's own, named wiki- and the UTC time to the second, under the hidden .codebook/scratch/ folder inside the workspace, so the editor asks for no approval of a path outside it, and once the Wiki is published the chat removes that folder whole, and .codebook/scratch/ only when it created it and it is then empty, so another Wiki run's scripts and the files a learner keeps there survive; fails_when=references/deepwiki.md loses the hidden-folder rule or the run's own folder, or again tells the chat to remove files by name from the shared .codebook/scratch/ folder, or the whole of that folder, once the Wiki is published; no_claim=what a chat actually writes or removes (native checks)
test('the bundled skill puts a Wiki run’s temporary scripts into a new folder of its own under the hidden .codebook/scratch folder inside the workspace, so the editor chat asks for no approval of a path outside it, and after publishing removes only that folder', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      "write a temporary script into a new folder of your own under the project's hidden `.codebook/scratch/` folder, named `wiki-` and the current UTC time to the second (inside the workspace, never indexed by the Wiki, so the editor asks for no approval of a path outside it), invoke its interpreter explicitly, including read-only scans, and once the Wiki is published remove your folder whole, and `.codebook/scratch/` only when you created it and it is then empty. Never write a temporary script into project source or outside the workspace.",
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
