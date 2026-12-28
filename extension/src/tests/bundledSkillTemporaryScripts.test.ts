import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BUNDLED_SKILL_FILES,
  readBundledSkillFile,
} from './utils/readBundledSkillFile'

// Value: protects=everything a chat writes for a Wiki stays in the folder that --prepare answers, so the editor asks for no approval of a path outside the workspace, no file of the learner is overwritten, and the learner knows where the work lies; fails_when=the guidance loses the ban on other places or the paths for the learner; no_claim=what a chat writes (native checks)
test('the Wiki guidance keeps all that a chat writes in the folder of its draft and tells the learner where it lies', async () => {
  // Arrange / Act
  const guidance = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  for (const rule of [
    'Write nothing anywhere else: not into the output folder, not into the candidate it names, not into the project’s source.',
    'Tell the learner both paths at once, and again in your closing answer',
  ])
    assert.ok(guidance.replaceAll("'", '’').includes(rule), rule)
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
