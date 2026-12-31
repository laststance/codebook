import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  prepareWikiStage,
  wikiDraftStatus,
} from '../../skills/codebook/publish-wiki.mjs'

import { sha256Of } from './utils/movedProject.mjs'

const { wikis, journals } = JSON.parse(
  readFileSync(
    new URL(
      '../../src/tests/fixtures/wiki-places/places.json',
      import.meta.url,
    ),
    'utf8',
  ),
)

/** Makes the folders of one row of the table. @returns The project as the publisher takes it, and what fills the placeholders of a text. */
async function placeOf(
  context,
  { projectFolder = 'app', wiki = '.codebook/wiki' },
) {
  const parent = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-places-')),
  )
  context.after(() => rm(parent, { recursive: true, force: true }))
  const projectRoot = join(parent, projectFolder)
  const outputDirectory = join(projectRoot, wiki)
  await mkdir(projectRoot)
  await mkdir(outputDirectory, { recursive: true })
  const folders = {
    '{parent}': parent,
    '{project}': projectRoot,
    '{projectInNfc}': projectRoot.normalize('NFC'),
    '{wiki}': outputDirectory,
  }
  const filled = (text) =>
    typeof text === 'string'
      ? text.replace(/\{\w+\}/, (name) => folders[name])
      : text
  return { projectRoot, outputDirectory, filled }
}

for (const row of wikis)
  // Value: protects=the one rule by which the reader opens a Wiki and the publisher updates it; fails_when=the publisher takes a Wiki that the reader refuses, or the other way round (src/tests/wikiPlaces.test.ts reads the same table); why_new=review round of Cycle 0230
  test(`the publisher says that a Wiki which ${row.name} is ${row.isOfProject ? '' : 'not '}this project’s`, async (context) => {
    // Arrange
    const { projectRoot, outputDirectory, filled } = await placeOf(context, row)
    const manifestText = JSON.stringify({
      schemaVersion: 1,
      repositoryRoot: filled(row.manifestProject),
      pages: [],
      assets: [],
      includedSources: [],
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
          baseline: null,
          manifestText,
          manifestSha256: sha256Of(manifestText),
        }),
      )

    // Act
    const answer = await wikiDraftStatus({ projectRoot, outputDirectory }).then(
      ({ published }) => published,
      (error) => error.message,
    )

    // Assert
    if (row.isOfProject) assert.equal(answer, true)
    else
      assert.match(
        answer,
        /belongs to another project, or to another folder|publication record is invalid|publication record is not published|does not identify this project|has no publication record/,
      )
  })

for (const row of journals)
  // Value: protects=the one rule by which the start check and the publisher tell a journal that came with a move from one of this place or of a neighbour; fails_when=one of the two sends the learner to a recovery that the other refuses; why_new=review round of Cycle 0230
  test(`the publisher says that a journal which ${row.name} is ${row.isOfAnotherPlace ? '' : 'not '}of another place`, async (context) => {
    // Arrange
    const { projectRoot, outputDirectory, filled } = await placeOf(context, row)
    await rm(outputDirectory, { recursive: true })
    await writeFile(
      `${outputDirectory}.publish-journal.json`,
      JSON.stringify({
        projectRoot: filled(row.journal.projectRoot),
        output: filled(row.journal.output),
      }),
    )

    // Act
    const refusal = await prepareWikiStage({
      projectRoot,
      outputDirectory,
    }).then(
      () => 'prepared',
      (error) => error.message,
    )

    // Assert
    assert.match(
      refusal,
      row.isOfAnotherPlace
        ? /was left by a publish in another project folder/
        : /^An earlier Wiki publication needs inspection\./,
    )
  })
