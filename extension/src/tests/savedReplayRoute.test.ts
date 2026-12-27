import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { readResource } from '../resources'

import { workspaceHarness } from './studyWorkspaceHarness'
import {
  BUNDLED_SKILL_FILES,
  readBundledSkillFile,
} from './utils/readBundledSkillFile'
import { writeServerHistory } from './utils/sealedServerHistory'
import { repositoryOf } from './utils/serverWorkspaceHarness'

const ROUTE =
  "the Learning Library (Codebook's icon in the Activity Bar) or Codebook: Open Saved Replay… (Command Palette)"

/** The words that sent the learner through the Study pane before the library existed. */
const OLD_ROUTE =
  /from Saved studies|or Saved studies|in Saved studies|Open replay (?:are|is) in the status bar/

for (const profile of [
  'node-test',
  'node-server',
  'node-script',
  'rust-test',
  'rust-bin',
  'swift-test',
  'bash-script',
  'php-test',
  'chrome-extension',
])
  // protects=a chat asked to "open the replay you just saved" sends the learner to Open Study Workspace and its Saved studies list, past the Learning Library (seen natively in Devin Desktop).
  test(`the ${profile} help tells the chat how the learner opens the saved replay`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      // Act
      const help = await readResource(
        harness.service,
        `codebook://help/${profile}/all`,
      )

      // Assert
      assert.ok('text' in help)
      const text = JSON.stringify(JSON.parse(help.text))
      assert.ok(text.includes(ROUTE))
      assert.doesNotMatch(text, OLD_ROUTE)
    } finally {
      await harness.close()
    }
  })

// protects=the chat is told that a server's replay does not exist, or tries to load it as a browser recording, in place of naming the learner's way to it.
test('codebook_playback refuses the replay of a run without a page and names how the learner opens it', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const {
      header: { studyId },
    } = await writeServerHistory(repositoryOf(harness), {
      workspaceKey: harness.service.nodeHistoryStore!.workspaceKey,
    })

    // Act
    const open = (): unknown =>
      harness.service.playback({
        instanceId: harness.service.instanceId,
        studyId,
        action: 'open',
        expectedRevision: 0,
      })

    // Assert
    assert.throws(open, {
      code: 'PLAYBACK_PROFILE_UNSUPPORTED',
      message: `codebook_playback cannot control study ${studyId}: it is a node-server replay. Only the learner opens the replay: when they ask you to, name ${ROUTE}.`,
    })
  } finally {
    await harness.close()
  }
})

// protects=a chat that opens no replay itself names the Study pane's list, because the skill it loaded does.
test('the skill names the Learning Library and its command for a saved replay, and nowhere the old way', async () => {
  // Act
  const entry = await readBundledSkillFile('SKILL.md'),
    files = await Promise.all(
      BUNDLED_SKILL_FILES.map((name) => readBundledSkillFile(name)),
    )

  // Assert
  assert.match(
    entry,
    /name the way: the \*\*Learning Library\*\* \(Codebook's icon in the Activity Bar\) or \*\*Codebook: Open Saved Replay…\*\*/,
  )
  for (const text of files) assert.doesNotMatch(text, OLD_ROUTE)
})

// protects=the chat names a view or a command that the editor does not list under that name.
test('the way to a saved replay is named as the editor names its view and its command', async () => {
  // Arrange
  const manifest = JSON.parse(
    await readFile(join(__dirname, '..', '..', 'package.json'), 'utf8'),
  )

  // Act
  const views: { name: string }[] = Object.values(
      manifest.contributes.views,
    ).flat() as { name: string }[],
    commands: { title: string }[] = manifest.contributes.commands

  // Assert
  assert.ok(views.some(({ name }) => name === 'Learning Library'))
  assert.ok(
    commands.some(({ title }) => title === 'Codebook: Open Saved Replay…'),
  )
})
