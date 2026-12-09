import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BUNDLED_SKILL_FILES,
  readBundledSkillFile,
} from './utils/readBundledSkillFile'

// Value: protects=a Wiki run's temporary scripts go only into the scratch folder the publisher's --prepare made for that run under the hidden .codebook/scratch/ folder inside the workspace, so the editor asks for no approval of a path outside it, each under a file name that is not there yet; the chat writes over or deletes no file in that folder and creates, renames or removes no scratch folder (a removal by name could take a script the learner edited), and Codebook removes nothing there either; as soon as --prepare answers the chat tells the learner the candidate's path and the scratch folder's, and in its closing answer names them again, says that the scratch folder stays and is theirs to delete after looking at it, and that an unpublished candidate stays where it is; where --prepare reports no scratch folder or the request publishes nothing, the chat writes no temporary script at all; fails_when=the shell paragraph of references/deepwiki.md no longer holds these sentences word for word, from the scratch-folder rule to the ban on scripts in project source; no_claim=a sentence elsewhere in the skill that contradicts them (the next test looks for 0.2.165's withdrawn wording), what a chat actually writes, removes or says (native checks N3 and N4), or what the publisher does (publishWiki.test.mjs)
test('the bundled skill puts a Wiki run’s temporary scripts only into the scratch folder the publisher’s --prepare reported, each under a new file name, deletes and writes over nothing there, tells the learner the candidate’s and the scratch folder’s paths as soon as --prepare answers and again at the end, and writes none where no scratch folder was reported or nothing is published', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      "write a temporary script only into the `scratch` folder that the publisher's `--prepare` reported (inside the workspace under `.codebook/scratch/`, never indexed by the Wiki, so the editor asks for no approval of a path outside it) and invoke its interpreter explicitly, including read-only scans. Give each script a file name that is not there yet. Leave in that folder what you wrote: never write over or delete a file in it, and never create, rename or remove a scratch folder yourself. Codebook removes nothing from it either. As soon as `--prepare` answers, tell the learner the candidate's path and, when it reported one, the scratch folder's path. In your closing answer name them again and say that the scratch folder stays and that they may delete it after looking at what it holds, and, when you did not publish, that the candidate stays where it is. When `--prepare` reports no `scratch` folder (a Wiki written outside the project), or the request publishes nothing (reading the Wiki or answering a repository question, which runs no `--prepare`), write no temporary script: use commands that need none. Never write a temporary script into project source or outside the workspace.",
    ),
    'the shell paragraph of references/deepwiki.md does not hold the scratch folder sentence as pinned',
  )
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
