import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  lstat,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  deployClaudeSkill,
  removeManagedClaudeSkill,
  verifyManagedClaudeSkill,
} from '../cursorSkillDeployment'

import { removeTestFolder } from './utils/removeTestFolder'
import { writeSkillReferences } from './utils/writeSkillReferences'

const PUBLISHER_MARKER = '{{CODEBOOK_PUBLISHER_PATH}}'
const INITIAL_SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.0"\n---\n\nPublish with node ${PUBLISHER_MARKER}.\n`
const NEXT_SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.1"\n---\n\nUse current state first. Publish with node ${PUBLISHER_MARKER}.\n`

/** Creates an isolated package with its publisher, a private storage folder and a user home for the Claude Code skill deployment. @example await fixture(t) // { extensionPath, storageRoot, homeRoot, skillFolder, targetPath, sourcePath, publisherPath } */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-skill-'))
  context.after(() => removeTestFolder(directory))
  const extensionPath = join(directory, 'extension'),
    storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home')
  const sourceDirectory = join(extensionPath, 'skills', 'codebook'),
    skillFolder = join(homeRoot, '.claude', 'skills', 'codebook')
  await mkdir(sourceDirectory, { recursive: true })
  await mkdir(storageRoot)
  await mkdir(homeRoot)
  await writeFile(join(sourceDirectory, 'SKILL.md'), INITIAL_SKILL)
  await writeFile(
    join(sourceDirectory, 'publish-wiki.mjs'),
    'console.log("publisher");\n',
  )
  await writeSkillReferences(sourceDirectory)
  return {
    directory,
    extensionPath,
    storageRoot,
    homeRoot,
    skillFolder,
    targetPath: join(skillFolder, 'SKILL.md'),
    sourcePath: join(sourceDirectory, 'SKILL.md'),
    publisherPath: join(sourceDirectory, 'publish-wiki.mjs'),
  }
}

// Value: protects=the Claude Code extension finds Codebook's skill as /codebook because setup writes the packaged bytes, with this installation's publisher path filled in, to ~/.claude/skills/codebook/SKILL.md; fails_when=the file lands in another editor's folder, the publisher marker stays, or the receipt is missing; no_claim=Claude Code loading the file (a native check owes that), only the bytes and the receipt
test('Claude Code setup installs the packaged skill with the publisher path filled in and records its receipt under claude-skill', async (context) => {
  // Arrange
  const paths = await fixture(context)
  const expectedBody = INITIAL_SKILL.replaceAll(
    PUBLISHER_MARKER,
    paths.publisherPath,
  )
  // Act
  const result = await deployClaudeSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  // Assert
  assert.equal(result.status, 'installed')
  assert.equal(result.path, paths.targetPath)
  assert.equal(await readFile(paths.targetPath, 'utf8'), expectedBody)
  const receipt = JSON.parse(
    await readFile(
      join(paths.storageRoot, 'claude-skill', 'receipt.json'),
      'utf8',
    ),
  )
  assert.equal(
    receipt.skillSha256,
    createHash('sha256').update(expectedBody).digest('hex'),
  )
  assert.equal(receipt.targetPath, paths.targetPath)
  assert.equal(receipt.skillVersion, '1.0.0')
  await assert.rejects(lstat(join(paths.homeRoot, '.cursor')), {
    code: 'ENOENT',
  })
  await assert.rejects(lstat(join(paths.homeRoot, '.config')), {
    code: 'ENOENT',
  })
  await assert.rejects(lstat(join(paths.storageRoot, 'cursor-skill')), {
    code: 'ENOENT',
  })
})

// Value: protects=a skill the learner already keeps under the name codebook in ~/.claude/skills is never overwritten by setup, and the refusal names Claude Code; fails_when=the file changes, setup succeeds, or the sentence names Cursor
test('Claude Code setup refuses an unreceipted codebook skill folder and leaves it unchanged', async (context) => {
  // Arrange
  const paths = await fixture(context)
  const custom = 'My own codebook skill'
  await mkdir(paths.skillFolder, { recursive: true })
  await writeFile(paths.targetPath, custom)
  // Act / Assert
  await assert.rejects(
    deployClaudeSkill(paths.extensionPath, paths.storageRoot, paths.homeRoot),
    (error: Error) =>
      error.message.startsWith(
        `A codebook skill directory already exists in Claude Code: ${paths.skillFolder}.`,
      ) && !error.message.includes('Cursor'),
  )
  assert.equal(await readFile(paths.targetPath, 'utf8'), custom)
  assert.deepEqual(await readdir(paths.skillFolder), ['SKILL.md'])
})

// Value: protects=the shared ~/.claude/skills folder keeping the first installation's skill when a second installation (another editor, another profile) runs setup: the second refuses and the first one's skill and receipt stay; fails_when=the second installation overwrites the file, writes its own receipt, or the first receipt changes; no_claim=two real editors (this uses one home folder and two storage folders)
test('a second installation sharing ~/.claude/skills refuses and leaves the first installation skill and receipt as they were', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await deployClaudeSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  const skillBefore = await readFile(paths.targetPath, 'utf8')
  const receiptBefore = await readFile(
    join(paths.storageRoot, 'claude-skill', 'receipt.json'),
    'utf8',
  )
  const secondStorage = join(paths.directory, 'second-storage')
  await mkdir(secondStorage)
  // Act / Assert
  await assert.rejects(
    deployClaudeSkill(paths.extensionPath, secondStorage, paths.homeRoot),
    (error: Error) =>
      error.message.startsWith(
        `A codebook skill directory already exists in Claude Code: ${paths.skillFolder}.`,
      ),
  )
  assert.equal(await readFile(paths.targetPath, 'utf8'), skillBefore)
  assert.equal(
    await readFile(
      join(paths.storageRoot, 'claude-skill', 'receipt.json'),
      'utf8',
    ),
    receiptBefore,
  )
  await assert.rejects(
    lstat(join(secondStorage, 'claude-skill', 'receipt.json')),
    {
      code: 'ENOENT',
    },
  )
})

// Value: protects=an extension update reaching Claude Code's installed skill: a receipted, unedited skill is replaced by the new packaged bytes; fails_when=the outdated skill stays, or the update is refused as another skill
test('Claude Code setup updates an outdated receipted skill to the new packaged bytes', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await deployClaudeSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  await writeFile(paths.sourcePath, NEXT_SKILL)
  // Act
  const updated = await deployClaudeSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  // Assert
  assert.equal(updated.status, 'updated')
  assert.equal(updated.version, '1.0.1')
  assert.equal(
    await readFile(paths.targetPath, 'utf8'),
    NEXT_SKILL.replaceAll(PUBLISHER_MARKER, paths.publisherPath),
  )
})

// Value: protects=the check a window runs before relying on an earlier Claude Code setup: a current receipted skill reads as current, a deleted skill file is refused with a sentence that names Claude Code and the setup command, and running setup again restores it; fails_when=a missing skill passes as current, the sentence names another editor, or setup does not restore the file
test('verifying a receipted Claude Code skill refuses a deleted skill file, and setup restores it', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await deployClaudeSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  const expectedBody = INITIAL_SKILL.replaceAll(
    PUBLISHER_MARKER,
    paths.publisherPath,
  )
  // Act
  const current = await verifyManagedClaudeSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  // The skill file is gone but its folder stands.
  await rm(paths.targetPath)
  const refusal = await verifyManagedClaudeSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  ).then(
    () => 'verified',
    (error: Error) => error.message,
  )
  const restored = await deployClaudeSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  // Assert
  assert.equal(current.status, 'current')
  assert.equal(
    refusal,
    `Claude Code skill is missing or was changed: ${paths.targetPath}. Run Codebook: Set Up AI Chat; Codebook will not overwrite another edit.`,
  )
  assert.equal(restored.status, 'restored')
  assert.equal(await readFile(paths.targetPath, 'utf8'), expectedBody)
})

// Value: protects=Remove Managed Claude Code Setup deleting only Codebook's receipted skill and keeping the learner's other skills beside it; fails_when=a neighbouring skill is deleted or the codebook skill remains
test('Claude Code removal deletes only the receipted skill and keeps another skill beside it', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await deployClaudeSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  const otherSkillPath = join(
    paths.homeRoot,
    '.claude',
    'skills',
    'my-skill',
    'SKILL.md',
  )
  await mkdir(join(otherSkillPath, '..'), { recursive: true })
  await writeFile(otherSkillPath, 'Another skill')
  // Act
  const removed = await removeManagedClaudeSkill(
    paths.storageRoot,
    paths.homeRoot,
  )
  // Assert
  assert.equal(removed.status, 'removed')
  await assert.rejects(lstat(paths.skillFolder), { code: 'ENOENT' })
  assert.equal(await readFile(otherSkillPath, 'utf8'), 'Another skill')
})
