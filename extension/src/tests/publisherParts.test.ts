import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { test } from 'node:test'

import {
  deployCursorSkill,
  verifyManagedCursorSkill,
} from '../cursorSkillDeployment'
import { thrownMessage } from '../utils/thrownMessage'

import { removeTestFolder } from './utils/removeTestFolder'
import { PUBLISHER_PARTS } from './utils/writePublisherParts'
import { writeSkillReferences } from './utils/writeSkillReferences'

/** The extension root of this checkout, laid out as an installed VSIX; tests run from `dist/tests`. */
const EXTENSION_ROOT = join(__dirname, '..', '..')
/** What a module of the publisher loads: another module it imports, or a file it names by its place beside itself (the first of several, which an installation has). */
const LOADED_FILE =
  /(?:from |new URL\()'(\.[^']+)'|^const \w+_FILES? = \[?'(\.[^']+)'/gm

/** Lists the files a module of the publisher loads, and those they load, by their path inside the installation. */
async function filesLoadedBy(
  path: string,
  found = new Set<string>(),
): Promise<Set<string>> {
  const text = await readFile(join(EXTENSION_ROOT, path), 'utf8')
  for (const [, imported, named] of text.matchAll(LOADED_FILE)) {
    const loaded = posix.join(posix.dirname(path), imported ?? named ?? '')
    if (found.has(loaded)) continue
    found.add(loaded)
    if (loaded.endsWith('.mjs')) await filesLoadedBy(loaded, found)
  }
  return found
}

/** The status a setup or a reconnect answers, or its refusal up to the way out. */
async function outcomeOf(
  step: () => Promise<{ status: string }>,
): Promise<string> {
  try {
    return (await step()).status
  } catch (error) {
    return thrownMessage(error).split('. That path is part of')[0] ?? ''
  }
}

// Value: protects=a learner whose installation lost a file the Wiki publisher loads: setup and the reconnect say which file and how to restore it; fails_when=one of them accepts the installation, so every Wiki update ends in an error of Node.js, or a module the publisher starts to import is not on the list; why_new=outside review of Cycle 0198 (P2, cursorSkillDeployment.ts:2096); seam=an installation of one-line files
test('setup and reconnect refuse an installation that lacks any file the Wiki publisher loads, naming that file', async (context) => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-publisher-parts-'))
  context.after(() => removeTestFolder(folder))
  const extensionPath = join(folder, 'extension')
  const skillFolder = join(extensionPath, 'skills', 'codebook')
  const storageRoot = join(folder, 'storage')
  const homeRoot = join(folder, 'home')
  for (const path of [skillFolder, storageRoot, homeRoot])
    await mkdir(path, { recursive: true })
  await writeFile(
    join(skillFolder, 'SKILL.md'),
    '---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.1.5"\n---\n\nPublish with node {{CODEBOOK_PUBLISHER_PATH}}.\n',
  )
  await writeFile(join(skillFolder, 'publish-wiki.mjs'), '// publisher\n')
  await writeSkillReferences(skillFolder)
  await deployCursorSkill(extensionPath, storageRoot, homeRoot)

  // Act
  const refusals: Record<string, string[]> = {}
  for (const part of PUBLISHER_PARTS) {
    const partPath = join(extensionPath, ...part.split('/'))
    await rm(partPath)
    refusals[part] = [
      await outcomeOf(() =>
        deployCursorSkill(extensionPath, storageRoot, homeRoot),
      ),
      await outcomeOf(() =>
        verifyManagedCursorSkill(extensionPath, storageRoot, homeRoot),
      ),
    ]
    await writeFile(partPath, '// restored\n')
  }
  const loaded = await filesLoadedBy('skills/codebook/publish-wiki.mjs')

  // Assert
  for (const part of PUBLISHER_PARTS) {
    const sentence = `This Codebook installation is missing a file its Wiki publisher needs: ${join(extensionPath, ...part.split('/'))}`
    assert.deepEqual(refusals[part], [sentence, sentence])
  }
  assert.deepEqual([...loaded].sort(), [...PUBLISHER_PARTS].sort())
})
