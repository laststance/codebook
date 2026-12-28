import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BUNDLED_SKILL_FILES,
  readBundledSkillFile,
} from './utils/readBundledSkillFile'

// Value: protects=a Wiki run's temporary scripts stay in the scratch folder that --prepare reports, so the editor asks for no approval of a path outside the workspace and no script of the learner is overwritten; fails_when=the guidance loses the folder, the new file name, the ban on deleting there, the ban on project source, or what to do without such a folder; no_claim=what a chat writes (native checks)
test('the Wiki guidance keeps temporary scripts in the reported scratch folder, each under a new name, and deletes nothing there', async () => {
  // Arrange / Act
  const guidance = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  for (const rule of [
    'the `scratch` folder that `--prepare` reports',
    'Give each script a file name that is not there yet; never write over or delete a file in that folder',
    'Never write a temporary script into project source or outside the workspace',
    'When `--prepare` reports no `scratch` folder',
    "Tell the learner the candidate's path and the scratch folder's path at once, and again in your closing answer",
  ])
    assert.ok(guidance.includes(rule), rule)
})

// Value: protects=a chat that stops or ends a Wiki run: no file of the bundled skill (SKILL.md or a reference) still holds 0.2.165's wording, which sent it to the publisher's --discard (withdrawn in Cycle 0170: the publisher answers it with its usage text and exit code 2), said that publishing removes the scratch folder, or told it to remove no scratch folder itself because publishing would, so the chat neither runs --discard nor reports a removal that did not happen; fails_when=the joined text of the skill's four files holds `--discard`, `publishing removes` or `remove no scratch folder`; no_claim=other words for the same claims, and what a chat runs or says when it stops (native check N4)
test('no file of the bundled skill tells the chat to run the withdrawn --discard or that publishing removes the scratch folder', async () => {
  // Arrange / Act
  const skill = (
    await Promise.all(
      BUNDLED_SKILL_FILES.map((file) => readBundledSkillFile(file)),
    )
  ).join('\n')

  // Assert
  assert.equal(skill.includes('--discard'), false)
  assert.equal(skill.includes('publishing removes'), false)
  assert.equal(skill.includes('remove no scratch folder'), false)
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
