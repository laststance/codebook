import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import {
  PAGE_REQUESTS_NOT_RECORDED_SENTENCE,
  READABLE_STUDY_VERSION,
  STUDY_STORAGE_FORMATS,
} from '../constants'
import { LearningLibrary } from '../learningLibrary'
import { assertReadableStudyFormat } from '../utils/assertReadableStudyFormat'
import type * as AssertReadableStudyFormatModule from '../utils/assertReadableStudyFormat'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import type * as NewerStudyArchiveModule from '../utils/newerStudyArchive'
import { observationOfFormat } from '../utils/observationOfFormat'
import { pageRequestsNoteOf } from '../utils/projectPauseNames'
import {
  isCheckpointFormatKept,
  studyFormatOfEvidence,
} from '../utils/studyFormatOfConfiguration'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

/** The format the shared operations study takes without the field (it holds no pageRequests fact). */
const BASE_FORMAT = createOperationsStudy().version

/** The reason a server pause's image is saved with when the page had drawn nothing yet. */
const NOT_DRAWN_SENTENCE =
  'The browser had not drawn the requested page yet: the server paused at this stop before the page had anything to draw. The stop keeps its source and values, and no image is taken or borrowed from another moment.'

/**
 * Builds the shared demonstrated operations study with its server pause saved before the page drew anything: that observation holds `pageDrawn: false` and its image is absent.
 * @param version - The format to save it as (27, or another to test a refusal).
 * @param marked - Whether the server observation holds `pageDrawn: false`.
 * @returns The study.
 * @example pageNotDrawnStudy().version // => 27
 */
function pageNotDrawnStudy(version = 27, marked = true): ConfiguredStudy {
  const study = createOperationsStudy()
  const server = study.observations.find(
    (observation) => observation.participant === 'server',
  )!
  return {
    ...study,
    version: version as ConfiguredStudy['version'],
    observations: study.observations.map((observation) =>
      observation.id === server.id && marked
        ? { ...observation, pageDrawn: false }
        : observation,
    ),
    captures: study.captures.map((capture) =>
      capture.snapshotId === server.id
        ? {
            phase: capture.phase,
            snapshotId: capture.snapshotId,
            status: 'absent',
            reason: NOT_DRAWN_SENTENCE,
          }
        : capture,
    ),
  }
}

// Value: protects=Cycle 0170 Task 11, a study with a server stop whose page had not drawn yet is stored as .study.v27.json beside its sidecar and listed as v27, this Codebook reads formats up to 27 and 28 is a newer one's; fails_when=the row is missing or another format number, the study keeps an older suffix, or 27 reads as newer; no_claim=the run that produces such a study (stopImageUnavailable.test.ts)
test('a format 27 study is stored as .study.v27.json beside its sidecar, listed as v27, and 28 is saved by a newer Codebook', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-27-'))
  context.after(() => removeTestFolder(directory))
  const study = pageNotDrawnStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)
  // Act
  await library.saveStudy(study)
  const files = (await readdir(directory)).sort()
  const listed = (await library.list()).map((entry) => entry.format)
  const row = STUDY_STORAGE_FORMATS.find((entry) => entry.version === 27)
  // Assert
  assert.deepEqual(files, [
    `${study.id}.study.meta.v27.json`,
    `${study.id}.study.v27.json`,
  ])
  assert.deepEqual(listed, ['v27'])
  assert.deepEqual(row, {
    version: 27,
    format: 'v27',
    archiveSuffix: '.study.v27.json',
    metadataSuffix: '.study.meta.v27.json',
  })
  assert.equal(READABLE_STUDY_VERSION, 27)
  assert.throws(
    () => assertReadableStudyFormat({ version: 28 }),
    /saved in format 28 by a newer Codebook; this Codebook reads formats up to 27/,
  )
})

// Value: protects=Cycle 0170 Task 11, a demonstrated format 27 study whose server pause has an absent image and `pageDrawn: false` reopens as demonstrated with both kept; fails_when=the reader refuses it as missing evidence, or drops the field or the image's reason; no_claim=the replay's drawing of the gap
test('a demonstrated format 27 study reopens with its server pause’s pageDrawn and its absent image', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-27-read-'))
  context.after(() => removeTestFolder(directory))
  const study = pageNotDrawnStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)
  // Act
  await library.saveStudy(study)
  const reopened = await library.readStudy(study.id)
  // Assert
  const server = reopened.observations.find(
    (observation) => observation.participant === 'server',
  )!
  assert.equal(reopened.version, 27)
  assert.equal(reopened.finalOutcome, 'demonstrated')
  assert.equal(server.pageDrawn, false)
  assert.deepEqual(
    reopened.captures.find((capture) => capture.snapshotId === server.id),
    {
      phase: 'paused-server',
      snapshotId: server.id,
      status: 'absent',
      reason: NOT_DRAWN_SENTENCE,
    },
  )
})

// Value: protects=Cycle 0170 Task 11, only a format 27 server pause with `pageDrawn: false` may lack its image in a demonstrated study: the same absent image without the field, in the study's own format, still voids it; fails_when=that study decodes; no_claim=withheld or failed images, which a demonstrated run never holds
test('a demonstrated study whose server image is absent without pageDrawn is refused as missing evidence', () => {
  // Arrange
  const study = pageNotDrawnStudy(BASE_FORMAT, false)
  // Act and Assert
  assert.throws(
    () => decodeConfiguredStudy(study, study.workspaceKey),
    /Configured completed study is missing required evidence/,
  )
})

// Value: protects=Cycle 0170 Task 11, `pageDrawn` and format 27 go together and the field sits on a server pause only; fails_when=a format 26 study keeps the field, a format 27 study holds none, or a browser pause holds it; no_claim=the run's own choice of the field
test('pageDrawn exists in format 27 only, on a server observation, and a format 27 study holds one', () => {
  const inBaseFormat = {
    ...pageNotDrawnStudy(BASE_FORMAT),
    captures: createOperationsStudy().captures,
    finalOutcome: 'partial' as const,
  }
  const withoutField = {
    ...pageNotDrawnStudy(27, false),
    finalOutcome: 'partial' as const,
  }
  const plain = pageNotDrawnStudy()
  const onBrowser = {
    ...plain,
    observations: plain.observations.map((observation) =>
      observation.participant === 'browser'
        ? { ...observation, pageDrawn: false as const }
        : observation,
    ),
  }
  assert.throws(
    () => decodeConfiguredStudy(inBaseFormat, inBaseFormat.workspaceKey),
    /Only a study of format 27 keeps pageDrawn/,
  )
  assert.throws(
    () => decodeConfiguredStudy(withoutField, withoutField.workspaceKey),
    /A study of format 27 holds a pageDrawn field/,
  )
  assert.throws(
    () => decodeConfiguredStudy(onBrowser, onBrowser.workspaceKey),
    /Only a server observation keeps pageDrawn/,
  )
})

// Value: protects=Cycle 0170 Task 11, Codebook 0.2.165.0 and older (readable up to 26, simulated by their readable version; no older build is run) list a .study.v27.json archive as saved by a newer Codebook and refuse to read it with NewerStudyFormatError, while this Codebook reads format 27; fails_when=the file name rule stops recognising v27, its sidecar is listed as a study, the older reader decodes it, or this Codebook refuses 27; no_claim=the 0.2.165.0 binary
test('a reader limited to 26 lists a .study.v27.json archive as saved by a newer Codebook and refuses to read it; this one reads it', async () => {
  // Arrange
  const frozenConstants = { READABLE_STUDY_VERSION: 26 }
  const olderArchive = await loadModule<typeof NewerStudyArchiveModule>(
    resolve(__dirname, '../utils/newerStudyArchive.js'),
    { '../constants': frozenConstants },
  )
  const olderReader = await loadModule<typeof AssertReadableStudyFormatModule>(
    resolve(__dirname, '../utils/assertReadableStudyFormat.js'),
    { '../constants': frozenConstants },
  )
  const study = pageNotDrawnStudy()
  // Act
  const archive = olderArchive.newerStudyArchive('a_b.study.v27.json')
  const sidecar = olderArchive.newerStudyArchive('a_b.study.meta.v27.json')
  // Assert
  assert.deepEqual({ ...archive }, { id: 'a_b', version: 27 })
  assert.equal(sidecar, undefined)
  assert.throws(
    () => olderReader.assertReadableStudyFormat(study),
    (error: Error & { savedFormat?: number }) =>
      error.constructor.name === 'NewerStudyFormatError' &&
      error.savedFormat === 27,
  )
  assert.doesNotThrow(() => assertReadableStudyFormat(study))
})

// Value: protects=Cycle 0170 Task 11, a version 3 save takes format 27 at its first pause with `pageDrawn: false`, over format 26 too, and a checkpoint may move from 26 to 27 but not back; the observation keeps the field in format 27 only, and a moment without a pageRequests fact says so in format 27 as in 26; fails_when=the format stays 26 or lower, the move is refused or allowed backwards, the field leaks into another format, or a format 27 moment says nothing about page requests; no_claim=the library's move between archives (studyFormat26.test.ts covers that path)
test('a save takes format 27 at its first undrawn server pause, over format 26, and keeps the field only there', () => {
  // Arrange
  const study = pageNotDrawnStudy()
  const server = study.observations.find(
    (observation) => observation.participant === 'server',
  )!
  const fact = { pageRequests: { available: true } } as never
  // Act
  const format = studyFormatOfEvidence(study.configuration, [
    fact,
    { pageDrawn: false },
  ])
  const withoutField = studyFormatOfEvidence(study.configuration, [fact])
  const subject = (version: number) => ({
    version: version as ConfiguredStudy['version'],
    configuration: study.configuration,
    observations: [fact],
  })
  // Assert
  assert.equal(format, 27)
  assert.equal(withoutField, 26)
  assert.equal(isCheckpointFormatKept(subject(26), subject(27)), true)
  assert.equal(isCheckpointFormatKept(subject(27), subject(26)), false)
  assert.equal(observationOfFormat(server, study).pageDrawn, false)
  assert.equal(
    observationOfFormat(server, { ...study, version: 26 }).pageDrawn,
    undefined,
  )
  assert.deepEqual(pageRequestsNoteOf({}, 27), {
    pageRequestsSentence: PAGE_REQUESTS_NOT_RECORDED_SENTENCE,
  })
})
