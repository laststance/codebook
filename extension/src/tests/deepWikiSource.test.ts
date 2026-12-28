import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  editorLinkReadings,
  isLinkOfProject,
} from '../utils/editorLinkReadings'
import { isWikiManifestOf } from '../utils/isWikiManifestOf'
import { resolveDeepWikiSource } from '../utils/resolveDeepWikiSource'

import { removeTestFolder } from './utils/removeTestFolder'

// Value: protects=a learner on macOS whose project folder has an accent in its name: the links of a Wiki open there; fails_when=the folder's name on the disk and the one a chat wrote count as two projects; no_claim=another folder of the same name
test('a citation opens in a project whose folder is stored in the other Unicode form', async (context) => {
  // Arrange: what the disk answers for the folder, whichever form that is.
  const parent = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-form-')),
  )
  context.after(() => removeTestFolder(parent))
  await mkdir(join(parent, 'cafe\u0301'))
  const projectRoot = join(parent, 'cafe\u0301')
  await writeFile(join(projectRoot, 'menu.ts'), 'export {}\n')

  // Act
  const { filePath } = await resolveDeepWikiSource(
    projectRoot,
    ['menu.ts'],
    undefined,
  )
  const isOwnLink = isLinkOfProject(
    `root=${join(parent, 'caf\u00e9')}&path=menu.ts`,
    projectRoot,
  )
  const isOwnManifest = isWikiManifestOf(
    { schemaVersion: 1, repositoryRoot: join(parent, 'caf\u00e9') },
    projectRoot,
  )

  // Assert
  assert.equal(filePath.normalize('NFC'), join(parent, 'caf\u00e9/menu.ts'))
  assert.equal(isOwnLink, true)
  assert.equal(isOwnManifest, true)
})

// Value: protects=a learner with two checkouts side by side whose folder names differ by a plus and a space, or by the form of an accent where the disk keeps both: a link of one Wiki changes nothing in the other's window; fails_when=every reading of a link's root counts as this project; no_claim=which window the editor hands a link to
test('a link of another checkout is not taken for this one, however alike their folder names are', async (context) => {
  // Arrange
  const parent = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-twins-')),
  )
  context.after(() => removeTestFolder(parent))
  const withSpace = join(parent, 'a b')
  const withPlus = join(parent, 'a+b')
  await mkdir(withSpace)
  // Act: an older Codebook wrote the space as a plus, and only one folder is there.
  const isLinkOfOnlyFolder = isLinkOfProject(`root=${withPlus}`, withSpace)
  await mkdir(withPlus)
  const isLinkOfTwin = isLinkOfProject(`root=${withPlus}`, withSpace)
  const isLinkOfNamedFolder = isLinkOfProject(`root=${withPlus}`, withPlus)
  const oneCharacter = join(parent, 'caf\u00e9')
  const twoCharacters = join(parent, 'cafe\u0301')
  await mkdir(oneCharacter)
  // A disk that keeps both forms makes a second folder; another one says that it is there already.
  const areTwoFolders = await mkdir(twoCharacters).then(
    () => true,
    () => false,
  )
  const isLinkOfOtherForm = isLinkOfProject(
    `root=${oneCharacter}`,
    twoCharacters,
  )
  // Assert
  assert.equal(isLinkOfOnlyFolder, true)
  assert.equal(isLinkOfTwin, false)
  assert.equal(isLinkOfNamedFolder, true)
  assert.equal(isLinkOfOtherForm, !areTwoFolders)
})

test('browser citations open only a source in the selected checkout and flag changed content', async () => {
  // Arrange
  const projectDirectory = await mkdtemp(
    join(tmpdir(), 'codebook-wiki-source-'),
  )
  const otherDirectory = await mkdtemp(join(tmpdir(), 'codebook-wiki-other-'))
  try {
    await mkdir(join(projectDirectory, 'src'))
    await writeFile(
      join(projectDirectory, 'src', 'entry.ts'),
      'export const entry = true;\n',
    )
    await writeFile(
      join(otherDirectory, 'private.ts'),
      'export const secret = true;\n',
    )
    await symlink(
      join(otherDirectory, 'private.ts'),
      join(projectDirectory, 'src', 'outside.ts'),
    )
    const projectRoot = await realpath(projectDirectory)
    const sourceHash = createHash('sha256')
      .update('export const entry = true;\n')
      .digest('hex')

    // Act / Assert
    assert.deepEqual(
      await resolveDeepWikiSource(projectRoot, ['src/entry.ts'], sourceHash),
      {
        filePath: join(projectRoot, 'src', 'entry.ts'),
        changed: false,
      },
    )
    assert.equal(
      (
        await resolveDeepWikiSource(
          projectRoot,
          ['src/entry.ts'],
          '0'.repeat(64),
        )
      ).changed,
      true,
    )
    assert.equal(
      isLinkOfProject(`root=${otherDirectory}&path=src/entry.ts`, projectRoot),
      false,
    )
    await assert.rejects(
      resolveDeepWikiSource(projectRoot, ['src/outside.ts'], sourceHash),
      /outside the opened project/,
    )
    await assert.rejects(
      resolveDeepWikiSource(projectRoot, ['../private.ts'], sourceHash),
    )
  } finally {
    await removeTestFolder(projectDirectory)
    await removeTestFolder(otherDirectory)
  }
})

// Value: protects=a learner who follows a citation to a file with a plus in its name, as every page of a SvelteKit app has (+page.svelte), or below a folder such as C++; fails_when=the plus the editor delivers is read as a space, and the citation says the file does not exist; seam=the query as an editor hands it over, its percent codes read; no_claim=the editor's own reading of the link (seen in Devin Desktop)
test('a citation of a file with a plus in its name opens that file', async (context) => {
  // Arrange
  const projectRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-C++-')),
  )
  context.after(() => removeTestFolder(projectRoot))
  await writeFile(join(projectRoot, '+page.svelte'), '<h1>Hello</h1>\n')
  const query = `root=${projectRoot}&path=+page.svelte&line=1`

  // Act
  const { filePath } = await resolveDeepWikiSource(
    projectRoot,
    editorLinkReadings(query, 'path'),
    undefined,
  )

  // Assert
  assert.equal(isLinkOfProject(query, projectRoot), true)
  assert.equal(filePath, join(projectRoot, '+page.svelte'))
})

// Value: protects=the Wikis that stand already: an older Codebook wrote a space of a file's name as a plus; fails_when=such a link looks only for a file with a plus, or takes the wrong one of two; no_claim=links written from now on, which carry no plus for a space
test('a link of an older Wiki opens the file with a space, and of two files the one that was cited', async (context) => {
  // Arrange
  const projectRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-space-')),
  )
  context.after(() => removeTestFolder(projectRoot))
  await writeFile(join(projectRoot, 'two words.ts'), 'export {}\n')
  await writeFile(join(projectRoot, 'a+b.ts'), 'export const sum = 1\n')
  await writeFile(join(projectRoot, 'a b.ts'), 'export const words = 2\n')
  const citedHash = createHash('sha256')
    .update('export const words = 2\n')
    .digest('hex')

  // Act
  const onlyOne = await resolveDeepWikiSource(
    projectRoot,
    editorLinkReadings('path=two+words.ts', 'path'),
    undefined,
  )
  const oneOfTwo = await resolveDeepWikiSource(
    projectRoot,
    editorLinkReadings('path=a+b.ts', 'path'),
    citedHash,
  )

  // Assert
  assert.equal(onlyOne.filePath, join(projectRoot, 'two words.ts'))
  assert.deepEqual(oneOfTwo, {
    filePath: join(projectRoot, 'a b.ts'),
    changed: false,
  })
})

test('a citation of a file that is gone says so and names the way out', async (context) => {
  // Arrange
  const projectRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-gone-')),
  )
  context.after(() => removeTestFolder(projectRoot))

  // Act and Assert
  await assert.rejects(
    resolveDeepWikiSource(projectRoot, ['src/old.ts'], undefined),
    {
      message:
        'src/old.ts is not in this project any more. It was moved, renamed or deleted after the Wiki was written; Update LLM Wiki writes the pages anew from the files that are there.',
    },
  )
})

test('an ampersand in a name ends no parameter of an editor link', () => {
  // Arrange
  const query = 'root=/work/R&D/app&path=src/a&b=c.ts&line=12&sha256=00'

  // Act
  const read = [
    editorLinkReadings(query, 'root'),
    editorLinkReadings(query, 'path')[0],
    editorLinkReadings(query, 'line'),
  ]

  // Assert
  assert.equal(read[0]?.[0], '/work/R&D/app')
  assert.equal(read[1], 'src/a&b=c.ts')
  assert.deepEqual(read[2], ['12'])
})
