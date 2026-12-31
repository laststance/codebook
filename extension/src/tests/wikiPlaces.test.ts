import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import { isWikiJournalOfAnotherPlace } from '../utils/isWikiJournalOfAnotherPlace'
import { manifestOfProjectWiki } from '../utils/manifestOfProjectWiki'

import { removeTestFolder } from './utils/removeTestFolder'

/** Where the folders of a row stand. */
type PlaceRow = { projectFolder?: string; wiki?: string }

const {
  wikis,
  journals,
}: {
  wikis: (PlaceRow & {
    name: string
    manifestProject: string
    record?: { kind: string; repositoryRoot: string; output: string }
    isOfProject: boolean
  })[]
  journals: (PlaceRow & {
    name: string
    journal: { projectRoot: unknown; output: unknown }
    isOfAnotherPlace: boolean
  })[]
} = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../src/tests/fixtures/wiki-places/places.json'),
    'utf8',
  ),
)

/** Makes the folders of one row of the table. @returns The project, its Wiki folder at its own path and through a link above the project, and what fills the placeholders of a text. */
async function placeOf(
  context: TestContext,
  { projectFolder = 'app', wiki = '.codebook/wiki' }: PlaceRow,
) {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-places-')),
  )
  context.after(() => removeTestFolder(folder))
  const parent = join(folder, 'real')
  const projectRoot = join(parent, projectFolder)
  const outputDirectory = join(projectRoot, wiki)
  await mkdir(projectRoot, { recursive: true })
  await mkdir(outputDirectory, { recursive: true })
  await symlink(parent, join(folder, 'link'), 'junction')
  const folders: Record<string, string> = {
    '{parent}': parent,
    '{project}': projectRoot,
    '{projectInNfc}': projectRoot.normalize('NFC'),
    '{wiki}': outputDirectory,
  }
  return {
    projectRoot,
    outputDirectories: [
      outputDirectory,
      join(folder, 'link', projectFolder, wiki),
    ],
    filled: (text: unknown): unknown =>
      typeof text === 'string'
        ? text.replace(/\{\w+\}/, (name) => folders[name] ?? name)
        : text,
  }
}

for (const row of wikis)
  // Value: protects=the one rule by which the reader opens a Wiki and the publisher updates it; fails_when=the reader takes a Wiki that the publisher refuses, or the other way round (scripts/tests/wikiPlaces.test.mjs reads the same table), or a folder on the way that is a link changes the answer; why_new=review round of Cycle 0230
  test(`the reader says that a Wiki which ${row.name} is ${row.isOfProject ? '' : 'not '}this project’s`, async (context) => {
    // Arrange
    const { projectRoot, outputDirectories, filled } = await placeOf(
      context,
      row,
    )
    const [outputDirectory = ''] = outputDirectories
    const manifestText = JSON.stringify({
      schemaVersion: 1,
      repositoryRoot: filled(row.manifestProject),
    })
    await writeFile(join(outputDirectory, 'codebook-wiki.json'), manifestText)
    if (row.record)
      await writeFile(
        join(outputDirectory, 'codebook-publication.json'),
        JSON.stringify({
          schemaVersion: 1,
          kind: row.record.kind,
          repositoryRoot: filled(row.record.repositoryRoot),
          output: filled(row.record.output),
          manifestSha256: createHash('sha256')
            .update(manifestText)
            .digest('hex'),
        }),
      )

    // Act
    const answers = await Promise.all(
      outputDirectories.map(
        async (directory) =>
          (await manifestOfProjectWiki(
            Buffer.from(manifestText),
            directory,
            projectRoot,
          )) !== undefined,
      ),
    )

    // Assert
    assert.deepEqual(answers, [row.isOfProject, row.isOfProject])
  })

for (const row of journals)
  // Value: protects=the one rule by which the start check and the publisher tell a journal that came with a move from one of this place or of a neighbour; fails_when=one of the two sends the learner to a recovery that the other refuses; why_new=review round of Cycle 0230
  test(`the start check says that a journal which ${row.name} is ${row.isOfAnotherPlace ? '' : 'not '}of another place`, async (context) => {
    // Arrange
    const { projectRoot, outputDirectories, filled } = await placeOf(
      context,
      row,
    )
    const [atItsPath, throughTheLink] = outputDirectories.map(
      (directory) => `${directory}.publish-journal.json`,
    )
    await writeFile(
      atItsPath ?? '',
      JSON.stringify({
        projectRoot: filled(row.journal.projectRoot),
        output: filled(row.journal.output),
      }),
    )

    // Act
    const answers = await Promise.all(
      [atItsPath, throughTheLink].map((journal = '') =>
        isWikiJournalOfAnotherPlace(journal, projectRoot),
      ),
    )

    // Assert
    assert.deepEqual(answers, [row.isOfAnotherPlace, row.isOfAnotherPlace])
  })
