import assert from 'node:assert/strict'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  deployClaudeSkill,
  deployCodexSkill,
  hasInstalledCodexSkill,
  removeManagedClaudeSkill,
  removeManagedCodexSkill,
  verifyManagedCodexSkill,
} from '../cursorSkillDeployment'
import { thrownMessage } from '../utils/thrownMessage'

import { removeTestFolder } from './utils/removeTestFolder'
import { writeSkillReferences } from './utils/writeSkillReferences'

const SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.0"\n---\n\nPublish with node {{CODEBOOK_PUBLISHER_PATH}}.\n`
const NEXT_SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.1"\n---\n\nUse current state first. Publish with node {{CODEBOOK_PUBLISHER_PATH}}.\n`

/** Makes an installation with its bundled skill, a private storage and a home folder in which the learner keeps a skill of their own for Codex. @example const paths = await fixture(context) // paths.skillPath is where Codex finds Codebook's skill */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-codex-skill-'))
  context.after(() => removeTestFolder(directory))
  const extensionPath = join(directory, 'extension'),
    storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home'),
    bundled = join(extensionPath, 'skills', 'codebook'),
    ownCodexSkill = join(homeRoot, '.codex', 'skills', 'mine', 'SKILL.md')
  await mkdir(bundled, { recursive: true })
  await mkdir(storageRoot)
  await mkdir(join(homeRoot, '.codex', 'skills', 'mine'), { recursive: true })
  await writeFile(ownCodexSkill, 'My own skill')
  await writeFile(join(bundled, 'SKILL.md'), SKILL)
  await writeFile(join(bundled, 'publish-wiki.mjs'), 'console.log("p");\n')
  await writeSkillReferences(bundled)
  const skillFolder = join(homeRoot, '.agents', 'skills', 'codebook')
  return {
    extensionPath,
    storageRoot,
    homeRoot,
    bundled,
    skillFolder,
    skillPath: join(skillFolder, 'SKILL.md'),
    ownCodexSkill,
    deploy: () => deployCodexSkill(extensionPath, storageRoot, homeRoot),
  }
}

// Value: protects=Codex finds Codebook's skill as $codebook, because setup writes the packaged text and its references with the publisher's path filled in to ~/.agents/skills/codebook, and the learner's own ~/.codex/skills stays theirs; fails_when=setup writes to another folder, into ~/.codex, leaves the publisher's marker in, or shares a receipt with another chat; no_claim=that Codex lists the skill (the native check reads the chat)
test('Codex setup places the packaged skill in the open skill folder and leaves the skills in ~/.codex alone', async (context) => {
  // Arrange
  const paths = await fixture(context)
  // Act
  const result = await paths.deploy()
  // Assert
  assert.equal(result.status, 'installed')
  assert.equal(result.path, paths.skillPath)
  assert.equal(
    await readFile(paths.skillPath, 'utf8'),
    SKILL.replaceAll(
      '{{CODEBOOK_PUBLISHER_PATH}}',
      join(paths.bundled, 'publish-wiki.mjs'),
    ),
  )
  assert.deepEqual(await readdir(paths.skillFolder), ['SKILL.md', 'references'])
  assert.deepEqual(await readdir(join(paths.homeRoot, '.codex', 'skills')), [
    'mine',
  ])
  assert.equal(await readFile(paths.ownCodexSkill, 'utf8'), 'My own skill')
  assert.deepEqual(await readdir(paths.storageRoot), ['codex-skill'])
})

// Value: protects=an update of Codebook reaches Codex's copy at window load, and a copy that the learner deleted comes back when they run the setup; fails_when=the old text stays after an update, or the setup refuses because its own skill is gone
test('Codex gets the new text at window load after an update, and a deleted skill back from the setup', async (context) => {
  // Arrange
  const updated = await fixture(context)
  const deleted = await fixture(context)
  await updated.deploy()
  await deleted.deploy()
  await writeFile(join(updated.bundled, 'SKILL.md'), NEXT_SKILL)
  // not cleanup: the learner deleted the skill's folder.
  await rm(deleted.skillFolder, { recursive: true })
  // Act
  const checked = await verifyManagedCodexSkill(
    updated.extensionPath,
    updated.storageRoot,
    updated.homeRoot,
  )
  const restored = await deleted.deploy()
  // Assert
  assert.equal(checked.status, 'updated')
  assert.equal(checked.version, '1.0.1')
  assert.match(await readFile(updated.skillPath, 'utf8'), /Use current state/)
  assert.equal(restored.status, 'restored')
  assert.equal(await readFile(deleted.skillPath, 'utf8').then(Boolean), true)
})

// Value: protects=a skill named codebook that the learner or another agent's installer put into the shared folder: neither the setup nor the removal changes it, and the refusal names Codex and the folder; fails_when=the setup overwrites it or the removal deletes it
test('Codex setup and removal keep a codebook skill that Codebook did not place', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await mkdir(paths.skillFolder, { recursive: true })
  await writeFile(paths.skillPath, 'My own codebook skill')
  // Act
  const refusal = await paths.deploy().then(() => 'installed', thrownMessage)
  const removal = await removeManagedCodexSkill(
    paths.storageRoot,
    paths.homeRoot,
  )
  // Assert
  assert.ok(
    refusal.startsWith(
      `A codebook skill directory already exists in Codex: ${paths.skillFolder}.`,
    ),
    refusal,
  )
  assert.equal(removal.status, 'not-installed')
  assert.equal(await readFile(paths.skillPath, 'utf8'), 'My own codebook skill')
  assert.deepEqual(await readdir(paths.skillFolder), ['SKILL.md'])
})

// Value: protects=a learner whose ~/.agents is a link into their dotfiles: Codebook writes nothing behind the link until they allow it, and with the setting on it installs there; fails_when=files land behind the link without consent, or the refusal names another folder; no_claim=the setting itself (its tests cover it)
test(
  'Codex setup writes behind a linked ~/.agents only when the learner allowed it',
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const dotfiles = join(paths.homeRoot, 'dotfiles', 'agents')
    const link = join(paths.homeRoot, '.agents')
    await mkdir(dotfiles, { recursive: true, mode: 0o700 })
    await symlink('dotfiles/agents', link)
    // Act
    const refusal = await paths.deploy().then(() => 'installed', thrownMessage)
    const behindLinkBefore = await readdir(dotfiles)
    const allowed = await deployCodexSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
      { allowHomeDirectorySymlinks: true },
    )
    // Assert
    assert.equal(
      refusal,
      `Codebook will not follow a non-directory skill path: ${link}. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Set Up AI Chat again.`,
    )
    assert.deepEqual(behindLinkBefore, [])
    assert.equal(allowed.status, 'installed')
    assert.deepEqual(await readdir(join(dotfiles, 'skills', 'codebook')), [
      'SKILL.md',
      'references',
    ])
  },
)

/** The two chats of VS Code whose skill folders a learner can lead to one place, by the name of their folder in the home folder. */
const CHATS = {
  '.claude': {
    label: 'Claude Code',
    removalCommand: 'Codebook: Remove Managed Claude Code Setup',
    deploy: deployClaudeSkill,
    remove: removeManagedClaudeSkill,
  },
  '.agents': {
    label: 'Codex',
    removalCommand: 'Codebook: Remove Managed Codex Setup',
    deploy: deployCodexSkill,
    remove: removeManagedCodexSkill,
  },
}
for (const { linked, folder, first, second } of [
  { linked: '.claude', folder: '.agents', first: '.claude', second: '.agents' },
  { linked: '.agents', folder: '.claude', first: '.claude', second: '.agents' },
  { linked: '.claude', folder: '.agents', first: '.agents', second: '.claude' },
] as const)
  // Value: protects=a learner who keeps the skills of both chats in one folder through a link and allowed Codebook to follow it: the second setup says that the folder is one and serves one chat, and doing what it says ends with both chats set up; fails_when=Codebook calls its own copy a folder it knows nothing about, or its advice leads back to the same refusal
  test(
    `with ~/${linked}/skills as a link to ~/${folder}/skills, the setup of ${CHATS[second].label} after ${CHATS[first].label} says that they are one folder, and both work once they are two`,
    { skip: process.platform === 'win32' },
    async (context) => {
      // Arrange
      const { extensionPath, storageRoot, homeRoot } = await fixture(context)
      const options = { allowHomeDirectorySymlinks: true }
      const link = join(homeRoot, linked, 'skills')
      await mkdir(join(homeRoot, folder, 'skills'), {
        recursive: true,
        mode: 0o700,
      })
      await mkdir(join(homeRoot, linked), { mode: 0o700 })
      await symlink(join('..', folder, 'skills'), link)
      const setUp = (chat: keyof typeof CHATS): Promise<string> =>
        CHATS[chat]
          .deploy(extensionPath, storageRoot, homeRoot, options)
          .then(({ status }) => status, thrownMessage)
      const skillFolderOf = (chat: keyof typeof CHATS): string =>
        join(homeRoot, chat, 'skills', 'codebook')
      // Act
      const placed = await setUp(first)
      const refusal = await setUp(second)
      await CHATS[first].remove(storageRoot, homeRoot, options)
      await rm(link)
      await mkdir(link, { mode: 0o700 })
      await setUp(first)
      await setUp(second)
      // Assert
      assert.equal(placed, 'installed')
      assert.equal(
        refusal,
        `${skillFolderOf(second)} and ${skillFolderOf(first)} are one folder here, through a link, and Codebook keeps its skill there for ${CHATS[first].label}. Codebook can look after one folder for one chat only, so it set up nothing for ${CHATS[second].label}. To use both chats, run ${CHATS[first].removalCommand}, put a real folder in the place of the link, then run Codebook: Set Up AI Chat again.`,
      )
      for (const chat of [first, second])
        assert.deepEqual(await readdir(skillFolderOf(chat)), [
          'SKILL.md',
          'references',
        ])
    },
  )

// Value: protects=the removal takes Codebook's skill alone out of a folder that other agents share, and the window load stops looking for it afterwards; fails_when=a neighbouring skill or the shared folder goes too, Codebook's skill stays, or the receipt still says installed
test('Codex removal deletes only the skill that Codebook placed', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await paths.deploy()
  const neighbour = join(paths.homeRoot, '.agents', 'skills', 'other')
  await mkdir(neighbour)
  await writeFile(join(neighbour, 'SKILL.md'), 'Another skill')
  const wasInstalled = await hasInstalledCodexSkill(
    paths.storageRoot,
    paths.homeRoot,
  )
  // Act
  const removal = await removeManagedCodexSkill(
    paths.storageRoot,
    paths.homeRoot,
  )
  // Assert
  assert.equal(wasInstalled, true)
  assert.equal(removal.status, 'removed')
  await assert.rejects(lstat(paths.skillFolder), { code: 'ENOENT' })
  assert.equal(
    await readFile(join(neighbour, 'SKILL.md'), 'utf8'),
    'Another skill',
  )
  assert.equal(
    await hasInstalledCodexSkill(paths.storageRoot, paths.homeRoot),
    false,
  )
})
