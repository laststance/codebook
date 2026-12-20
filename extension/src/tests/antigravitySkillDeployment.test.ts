import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fileSystem from 'node:fs/promises'
import {
  lstat,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import * as constants from '../constants'
import {
  deployAntigravitySkill,
  hasInstalledAntigravitySkill,
  removeManagedAntigravitySkill,
  verifyManagedAntigravitySkill,
} from '../cursorSkillDeployment'
import type * as SkillDeploymentModule from '../cursorSkillDeployment'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { writeSkillReferences } from './utils/writeSkillReferences'

const PUBLISHER_MARKER = '{{CODEBOOK_PUBLISHER_PATH}}'
const INITIAL_SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.0"\n---\n\nPublish with node ${PUBLISHER_MARKER}.\n`
const NEXT_SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.1"\n---\n\nUse current state first. Publish with node ${PUBLISHER_MARKER}.\n`

/** Creates an isolated package with its publisher, a private storage folder and a user home for the Antigravity skill deployment. @example await fixture(t) // { extensionPath, storageRoot, homeRoot, skillFolder, targetPath, sourcePath, publisherPath } */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-antigravity-skill-'))
  context.after(() => removeTestFolder(directory))
  const extensionPath = join(directory, 'extension'),
    storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home')
  const sourceDirectory = join(extensionPath, 'skills', 'codebook'),
    skillFolder = join(homeRoot, '.gemini', 'config', 'skills', 'codebook')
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
    extensionPath,
    storageRoot,
    homeRoot,
    skillFolder,
    targetPath: join(skillFolder, 'SKILL.md'),
    sourcePath: join(sourceDirectory, 'SKILL.md'),
    publisherPath: join(sourceDirectory, 'publish-wiki.mjs'),
  }
}

// Value: protects=Antigravity's Agent panel finds Codebook's skill as /codebook because setup writes the packaged bytes, with this installation's publisher path filled in, to ~/.gemini/config/skills/codebook/SKILL.md (the folder Issue 412's experiment E1 showed the panel reads) and keeps its receipt apart from every other editor's; fails_when=setup writes under ~/.cursor, ~/.config/devin, ~/.claude or the older ~/.gemini/antigravity/skills, leaves the publisher marker in the file, or records the receipt anywhere but antigravity-skill; no_claim=that the Agent panel lists /codebook (the native check reads the panel after a window reload)
test('Antigravity setup installs the packaged skill with the publisher path filled in and records its receipt under antigravity-skill', async (context) => {
  // Arrange
  const paths = await fixture(context)
  const expectedBody = INITIAL_SKILL.replaceAll(
    PUBLISHER_MARKER,
    paths.publisherPath,
  )
  // Act
  const result = await deployAntigravitySkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  // Assert
  assert.equal(result.status, 'installed')
  assert.equal(result.path, paths.targetPath)
  assert.equal(await readFile(paths.targetPath, 'utf8'), expectedBody)
  assert.equal(
    result.sha256,
    createHash('sha256').update(expectedBody).digest('hex'),
  )
  // The receipt names this skill by its three fields, and its digest is the placed file's own.
  const receipt = JSON.parse(
    await readFile(
      join(paths.storageRoot, 'antigravity-skill', 'receipt.json'),
      'utf8',
    ),
  )
  assert.equal(
    receipt.skillSha256,
    createHash('sha256').update(expectedBody).digest('hex'),
  )
  assert.equal(receipt.targetPath, paths.targetPath)
  assert.equal(receipt.skillVersion, '1.0.0')
  assert.deepEqual(await readdir(paths.homeRoot), ['.gemini'])
  assert.deepEqual(await readdir(paths.storageRoot), ['antigravity-skill'])
})

// Value: protects=a skill folder the learner already keeps under the name codebook in Antigravity's skill folder is never overwritten by setup, and the refusal names Antigravity and the folder; fails_when=the file changes, setup installs over it, or the sentence names another editor; no_claim=refusals for links or interrupted records (the Cursor tests cover the shared code)
test('Antigravity setup refuses an unreceipted codebook skill folder and leaves it unchanged', async (context) => {
  // Arrange
  const paths = await fixture(context)
  const custom = 'My own codebook skill'
  await mkdir(paths.skillFolder, { recursive: true })
  await writeFile(paths.targetPath, custom)
  // Act / Assert
  await assert.rejects(
    deployAntigravitySkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    ),
    (error: Error) =>
      error.message.startsWith(
        `A codebook skill directory already exists in Antigravity: ${paths.skillFolder}.`,
      ) && !error.message.includes('Cursor'),
  )
  assert.equal(await readFile(paths.targetPath, 'utf8'), custom)
  assert.deepEqual(await readdir(paths.skillFolder), ['SKILL.md'])
})

// Value: protects=an extension update reaches the Antigravity skill: a receipted, unedited skill is replaced by the new packaged bytes at window load and by a new setup; fails_when=the outdated skill stays, or the update is refused as another skill; no_claim=the update of a skill the learner edited (shared code, Cursor tests)
test('Antigravity setup and the window-load check update an outdated receipted skill to the new packaged bytes', async (context) => {
  // Arrange
  const checkedAtWindowLoad = await fixture(context)
  const setUpAgain = await fixture(context)
  for (const paths of [checkedAtWindowLoad, setUpAgain]) {
    await deployAntigravitySkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    await writeFile(paths.sourcePath, NEXT_SKILL)
  }
  // Act
  const checked = await verifyManagedAntigravitySkill(
    checkedAtWindowLoad.extensionPath,
    checkedAtWindowLoad.storageRoot,
    checkedAtWindowLoad.homeRoot,
  )
  const setUp = await deployAntigravitySkill(
    setUpAgain.extensionPath,
    setUpAgain.storageRoot,
    setUpAgain.homeRoot,
  )
  // Assert
  assert.equal(checked.status, 'updated')
  assert.equal(checked.version, '1.0.1')
  assert.equal(
    await readFile(checkedAtWindowLoad.targetPath, 'utf8'),
    NEXT_SKILL.replaceAll(PUBLISHER_MARKER, checkedAtWindowLoad.publisherPath),
  )
  assert.equal(setUp.status, 'updated')
  assert.equal(setUp.version, '1.0.1')
  assert.equal(
    await readFile(setUpAgain.targetPath, 'utf8'),
    NEXT_SKILL.replaceAll(PUBLISHER_MARKER, setUpAgain.publisherPath),
  )
})

// Value: protects=a skill folder the learner keeps under the name codebook in Antigravity's skills (another installation's, or their own) and that Codebook never receipted: the removal reports not-installed and leaves every file of the folder byte for byte, so Remove Antigravity Setup never deletes what it did not place; fails_when=the removal deletes or changes any file of the foreign folder; no_claim=a folder Codebook did receipt (the removal test above)
test('Antigravity removal leaves an unreceipted foreign codebook skill folder byte for byte', async (context) => {
  // Arrange
  const paths = await fixture(context)
  const foreignFiles: Array<[string, string]> = [
    ['SKILL.md', 'My own codebook skill'],
    ['notes.txt', 'Notes of my own'],
  ]
  await mkdir(paths.skillFolder, { recursive: true })
  for (const [name, text] of foreignFiles)
    await writeFile(join(paths.skillFolder, name), text)
  // Act
  const removed = await removeManagedAntigravitySkill(
    paths.storageRoot,
    paths.homeRoot,
  )
  // Assert
  assert.equal(removed.status, 'not-installed')
  assert.deepEqual(await readdir(paths.skillFolder), ['SKILL.md', 'notes.txt'])
  for (const [name, text] of foreignFiles)
    assert.equal(await readFile(join(paths.skillFolder, name), 'utf8'), text)
})

// Value: protects=Remove Antigravity Setup deletes only Codebook's receipted skill and keeps the learner's other skills beside it, and the window-load check stops looking for a skill the learner removed; fails_when=a neighbouring skill is deleted, the codebook skill remains, the skills folder is removed, or the receipt still reads as installed afterwards; no_claim=the MCP entry, which Codebook never removes (a separate module)
test('Antigravity removal deletes only the receipted skill, keeps another skill beside it and ends the installed record', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await deployAntigravitySkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  const otherSkillPath = join(
    paths.homeRoot,
    '.gemini',
    'config',
    'skills',
    'my-skill',
    'SKILL.md',
  )
  await mkdir(join(otherSkillPath, '..'), { recursive: true })
  await writeFile(otherSkillPath, 'Another skill')
  const wasInstalled = await hasInstalledAntigravitySkill(
    paths.storageRoot,
    paths.homeRoot,
  )
  // Act
  const removed = await removeManagedAntigravitySkill(
    paths.storageRoot,
    paths.homeRoot,
  )
  // Assert
  assert.equal(wasInstalled, true)
  assert.equal(removed.status, 'removed')
  await assert.rejects(lstat(paths.skillFolder), { code: 'ENOENT' })
  assert.equal(await readFile(otherSkillPath, 'utf8'), 'Another skill')
  assert.equal(
    await hasInstalledAntigravitySkill(paths.storageRoot, paths.homeRoot),
    false,
  )
})

// Value: protects=an Antigravity learner whose home folder is on a file system without hard links reads a sentence naming Antigravity and the path; fails_when=the refusal names Cursor, shows the raw EPERM text, or changes a file; seam=node:fs/promises link of the loaded deployment, as the Devin test does; no_claim=a real file system that refuses links
test('Antigravity setup on a file system that refuses hard links says so in Antigravity words and changes no file', async (context) => {
  // Arrange
  const paths = await fixture(context)
  const window = await loadModule<typeof SkillDeploymentModule>(
    resolve(__dirname, '../cursorSkillDeployment.js'),
    {
      './constants': { ...constants },
      'node:fs/promises': {
        ...fileSystem,
        link: async () => {
          throw Object.assign(new Error('EPERM: refused, link'), {
            code: 'EPERM',
          })
        },
      },
    },
    { Error },
  )
  // Act
  const message = await window
    .deployAntigravitySkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    .then(
      () => 'installed',
      (error: Error) => error.message,
    )
  // Assert
  const firstPublishedReference = join(
    paths.skillFolder,
    'references',
    'browser-and-server-runs.md',
  )
  assert.equal(
    message,
    `Antigravity skill could not be installed: the file system refused to put Codebook's new file in place as ${firstPublishedReference} (EPERM). No existing file was changed. Check that this folder allows new files and hard links, then run Codebook: Set Up AI Chat again.`,
  )
  assert.deepEqual(
    await readdir(paths.skillFolder).catch((error: NodeJS.ErrnoException) => {
      // Only a missing folder means the refused install left nothing; any other failure is a real error.
      if (error.code === 'ENOENT') return []
      throw error
    }),
    [],
  )
})
