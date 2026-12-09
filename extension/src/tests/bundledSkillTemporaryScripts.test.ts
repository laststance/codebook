import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BUNDLED_SKILL_FILES,
  readBundledSkillFile,
} from './utils/readBundledSkillFile'

// Value: protects=a Wiki run's temporary scripts go only into the scratch folder the publisher's --prepare made for that run under the hidden .codebook/scratch/ folder inside the workspace, so the editor asks for no approval of a path outside it, and the chat never creates, names or removes a scratch folder itself (two chats in one second shared one folder and one's removal deleted the other's scripts): publishing removes it, and a chat that stops without publishing runs --discard with the same --project, --output and --stage; where --prepare reports no scratch folder (a Wiki written outside the project) or the request publishes nothing (reading the Wiki, a repository question), the chat writes no temporary script at all; fails_when=references/deepwiki.md again tells the chat to make, name or remove its own scratch folder, loses the --discard step for a run that stops unpublished, or loses the rule for a run that has no scratch folder; no_claim=what a chat actually writes or removes (native checks), or what the publisher does (publishWiki.test.mjs)
test('the bundled skill puts a Wiki run’s temporary scripts only into the scratch folder the publisher’s --prepare reported, and leaves making and removing it to the publisher, with --discard for a run that stops without publishing, and writes none where no scratch folder was reported or nothing is published', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      "write a temporary script only into the `scratch` folder that the publisher's `--prepare` reported (inside the workspace under `.codebook/scratch/`, never indexed by the Wiki, so the editor asks for no approval of a path outside it) and invoke its interpreter explicitly, including read-only scans. Create, rename or remove no scratch folder yourself: publishing removes it, and when you stop without publishing, run the publisher with `--discard` and the same `--project`, `--output` and `--stage`. When `--prepare` reports no `scratch` folder (a Wiki written outside the project), or the request publishes nothing (reading the Wiki or answering a repository question, which runs no `--prepare`), write no temporary script: use commands that need none. Never write a temporary script into project source or outside the workspace.",
    ),
    'the shell paragraph of references/deepwiki.md does not hold the scratch folder sentence as pinned',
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
