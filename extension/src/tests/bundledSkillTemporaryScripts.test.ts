import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BUNDLED_SKILL_FILES,
  readBundledSkillFile,
} from './utils/readBundledSkillFile'

// Value: protects=a Wiki run's temporary scripts go only into the scratch folder the publisher's --prepare made for that run under the hidden .codebook/scratch/ folder inside the workspace, so the editor asks for no approval of a path outside it, each under a file name that is not there yet, and the chat writes over, deletes, creates, renames or removes nothing there (a removal by name could take a script the learner edited); Codebook removes nothing there either, so the chat tells the learner the folder's path, that they may delete it after looking at what it holds, and the path of a candidate it does not publish; where --prepare reports no scratch folder (a Wiki written outside the project) or the request publishes nothing (reading the Wiki, a repository question), the chat writes no temporary script at all; fails_when=references/deepwiki.md again tells the chat to remove a scratch folder or a file, to write over a file, that publishing removes the folder, or to run --discard, or loses the sentences that tell the learner both paths, or loses the rule for a run that has no scratch folder; no_claim=what a chat actually writes or removes (native checks), or what the publisher does (publishWiki.test.mjs)
test('the bundled skill puts a Wiki run’s temporary scripts only into the scratch folder the publisher’s --prepare reported, each under a new file name, deletes and writes over nothing there, tells the learner the folder’s path and an unpublished candidate’s, and writes none where no scratch folder was reported or nothing is published', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      "write a temporary script only into the `scratch` folder that the publisher's `--prepare` reported (inside the workspace under `.codebook/scratch/`, never indexed by the Wiki, so the editor asks for no approval of a path outside it) and invoke its interpreter explicitly, including read-only scans. Give each script a file name that is not there yet. Leave there what you wrote: never write over or delete a file, and never create, rename or remove a folder yourself. Codebook removes nothing from that folder either; tell the learner its path, and that they may delete it after looking at what it holds. A candidate you do not publish stays where it is: tell the learner its path too. When `--prepare` reports no `scratch` folder (a Wiki written outside the project), or the request publishes nothing (reading the Wiki or answering a repository question, which runs no `--prepare`), write no temporary script: use commands that need none. Never write a temporary script into project source or outside the workspace.",
    ),
    'the shell paragraph of references/deepwiki.md does not hold the scratch folder sentence as pinned',
  )
})

// Value: protects=a chat that stops a Wiki run without publishing: no file of the bundled skill (SKILL.md or a reference) still sends it to the publisher's --discard, which 0.2.165 offered and Cycle 0170 withdrew (the publisher answers it with its usage text and exit code 2), so the chat neither runs it nor reports a removal that did not happen; fails_when=any file of the skill names --discard again; no_claim=what a chat runs when it stops (native check N4)
test('no file of the bundled skill tells the chat to run the withdrawn --discard', async () => {
  // Arrange / Act
  const skill = (
    await Promise.all(
      BUNDLED_SKILL_FILES.map((file) => readBundledSkillFile(file)),
    )
  ).join('\n')

  // Assert
  assert.equal(skill.includes('--discard'), false)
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
