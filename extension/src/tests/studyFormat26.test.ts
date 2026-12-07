import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  configuredObservationSchema,
  type ConfiguredStudy,
} from '../configuredStudySchemas'
import {
  MAX_RECORDING_CONTEXT_BYTES,
  READABLE_STUDY_VERSION,
  STUDY_STORAGE_FORMATS,
} from '../constants'
import { LearningLibrary } from '../learningLibrary'
import { operationsRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { assertReadableStudyFormat } from '../utils/assertReadableStudyFormat'
import type * as AssertReadableStudyFormatModule from '../utils/assertReadableStudyFormat'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { configuredStops } from '../utils/configuredStops'
import { describePageRequests } from '../utils/describePageRequests'
import type * as NewerStudyArchiveModule from '../utils/newerStudyArchive'
import type { PageRequest, PageRequestsFact } from '../utils/pageRequestsFact'
import {
  pageRequestsNoteOf,
  projectPauseNames,
} from '../utils/projectPauseNames'
import { validateRecordingContext } from '../utils/validateRecordingContext'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

type Observation = ConfiguredStudy['observations'][number]

/** The fact of the browser pause in operation 2's handler, before the page sent anything. */
const NOTHING_OBSERVED: PageRequestsFact = {
  available: true,
  sinceOperation: 2,
  requests: [],
  omitted: 0,
  settled: true,
  basis: 'observed',
  sentence:
    "No request of the page to the application was observed between operation 2's input and this pause.",
}

/** The fact of the server pause after operation 4: the page's POST, still waiting while the server serves it. */
const POST_OBSERVED: PageRequestsFact = {
  available: true,
  sinceOperation: 4,
  requests: [
    {
      method: 'POST',
      path: '/dashboard/invoices',
      type: 'fetch',
      sentAfterMs: 40,
      state: 'unanswered',
    },
  ],
  omitted: 0,
  settled: true,
  basis: 'observed',
  sentence:
    "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /dashboard/invoices (40 ms after the input, no answer yet).",
}

/** The fact of the browser pause after the server answered: the same POST, answered with a redirect. */
const POST_ANSWERED: PageRequestsFact = {
  available: true,
  sinceOperation: 4,
  requests: [
    {
      method: 'POST',
      path: '/dashboard/invoices',
      type: 'fetch',
      sentAfterMs: 40,
      state: 'answered',
      status: 303,
    },
  ],
  omitted: 0,
  settled: true,
  basis: 'observed',
  sentence:
    "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /dashboard/invoices (40 ms after the input, status 303 received).",
}

/**
 * Gives the shared operations study (a Next run with a browser stop after operation 2 and a server and a browser stop after operation 4, base format 8) the facts its three pauses carried, as format 26.
 * @returns A decodable format 26 study.
 * @example pageRequestsStudy().observations[1]?.pageRequests // => POST_OBSERVED
 */
function pageRequestsStudy(): ConfiguredStudy {
  const study = createOperationsStudy()
  const facts = [NOTHING_OBSERVED, POST_OBSERVED, POST_ANSWERED]
  return {
    ...study,
    version: 26,
    observations: study.observations.map((observation, position) => ({
      ...observation,
      pageRequests: facts[position],
    })),
  }
}

/**
 * Builds the longest `pageRequests` fact the page request log can produce: eight requests with 16-character methods and 2,048-character paths of ASCII letters, answered by the browser's cache, sent near the end of a ten-minute run, with requests past the eighth counted and the list unconfirmed; its sentence comes from {@link describePageRequests}.
 * @returns The fact.
 * @example longestFact().sentence.length // => 17_365
 */
function longestFact(): PageRequestsFact {
  const requests: PageRequest[] = Array.from({ length: 8 }, (_, index) => ({
    method: 'PROPFINDPROPFIND',
    path: `/${String.fromCharCode(97 + index).repeat(2_047)}`,
    type: 'fetch',
    sentAfterMs: 599_999,
    state: 'answered',
    status: 599,
    answeredBy: 'browser-cache',
  }))
  const window = {
    sinceOperation: 8,
    requests,
    omitted: 999_999,
    settled: false,
  }
  return {
    available: true,
    ...window,
    basis: 'observed',
    sentence: describePageRequests({ available: true, ...window }),
  }
}

/**
 * Builds the shared operations study with eight stops (the most a configuration declares: five more browser stops after operation 4), every observation holding the given fact, as format 26.
 * @param fact - The fact each of the eight observations holds.
 * @returns A decodable demonstrated format 26 study with eight observations.
 * @example eightStopStudy(longestFact()).observations.length // => 8
 */
function eightStopStudy(fact: PageRequestsFact): ConfiguredStudy {
  const study = createOperationsStudy()
  const base = study.configuration
  if (base.version !== 3) throw new Error('expected a version 3 study')
  const browserStop = base.additionalStops![1]!
  const configuration = operationsRepositoryConfigSchema.parse({
    ...base,
    additionalStops: [
      ...base.additionalStops!,
      ...Array.from({ length: 5 }, () => browserStop),
    ],
  })
  const finalBrowser = study.observations[2]!
  const finalCapture = study.captures.find(
    (capture) => capture.snapshotId === finalBrowser.id,
  )!
  const extra: Observation[] = Array.from({ length: 5 }, (_, index) => {
    const generation = 3 + index
    const id = `browser-session:${generation}`
    return {
      ...finalBrowser,
      id,
      pause: { ...finalBrowser.pause, generation },
      elapsedMs: 6_100 + index * 100,
      capturedAt: `2026-09-20T00:00:06.${String(index + 1)}00Z`,
      snapshotUri: `codebook://${study.instanceId}/runs/${study.runId}/snapshots/browser-session%3A${generation}`,
      declaredIndex: 3 + index,
      executionIndex: 3 + index,
      interpretations: [],
    }
  })
  const observations = [...study.observations, ...extra].map((observation) => ({
    ...observation,
    pageRequests: fact,
  }))
  const after = study.captures.filter((capture) => capture.phase === 'after')
  return {
    ...study,
    version: 26,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    operation: {
      ...study.operation!,
      continuedPause: observations.at(-1)!.pause,
    },
    observations,
    captures: [
      ...study.captures.filter((capture) => capture.phase !== 'after'),
      ...extra.map((observation) => ({
        ...finalCapture,
        snapshotId: observation.id,
      })),
      ...after,
    ],
  }
}

// Value: protects=AC 2 a format 26 study is written as .study.v26.json beside its .study.meta.v26.json and listed as v26, this Codebook reads formats up to 26, and format 27 is the first a newer Codebook writes; fails_when=the storage table lacks v26, the catalog lists another format, the readable limit stays 25, or 27 is read; no_claim=which run makes a study format 26 (studyFormat26Rules.test.ts) or a live save
test('a format 26 study is stored as .study.v26.json beside its sidecar, listed as v26, and 27 is saved by a newer Codebook', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-26-'))
  context.after(() => removeTestFolder(directory))
  const study = pageRequestsStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)
  // Act
  await library.saveStudy(study)
  const files = (await readdir(directory)).sort()
  const listed = (await library.list()).map((entry) => entry.format)
  const row = STUDY_STORAGE_FORMATS.find((entry) => entry.version === 26)
  // Assert
  assert.deepEqual(files, [
    `${study.id}.study.meta.v26.json`,
    `${study.id}.study.v26.json`,
  ])
  assert.deepEqual(listed, ['v26'])
  assert.deepEqual(row, {
    version: 26,
    format: 'v26',
    archiveSuffix: '.study.v26.json',
    metadataSuffix: '.study.meta.v26.json',
  })
  assert.equal(READABLE_STUDY_VERSION, 26)
  assert.throws(
    () => assertReadableStudyFormat({ version: 27 }),
    /saved in format 27 by a newer Codebook; this Codebook reads formats up to 26/,
  )
})

// Value: protects=AC 7 Codebook 0.2.162.0 and older (readable up to 25, simulated by their readable version; no older build is run) list a .study.v26.json archive as saved by a newer Codebook and refuse to read it with NewerStudyFormatError instead of a schema error, while this Codebook reads format 26; fails_when=the file name rule stops recognising v26, its sidecar is listed as a study, the older reader decodes the study, or this Codebook refuses 26; no_claim=the 0.2.162.0 binary
test('a reader limited to 25 lists a .study.v26.json archive as saved by a newer Codebook and refuses to read it; this one reads it', async () => {
  // Arrange
  const frozenConstants = { READABLE_STUDY_VERSION: 25 }
  const olderArchive = await loadModule<typeof NewerStudyArchiveModule>(
    resolve(__dirname, '../utils/newerStudyArchive.js'),
    { '../constants': frozenConstants },
  )
  const olderReader = await loadModule<typeof AssertReadableStudyFormatModule>(
    resolve(__dirname, '../utils/assertReadableStudyFormat.js'),
    { '../constants': frozenConstants },
  )
  const study = pageRequestsStudy()
  // Act
  const archive = olderArchive.newerStudyArchive('a_b.study.v26.json')
  const sidecar = olderArchive.newerStudyArchive('a_b.study.meta.v26.json')
  // Assert
  assert.deepEqual({ ...archive }, { id: 'a_b', version: 26 })
  assert.equal(sidecar, undefined)
  assert.throws(
    () => olderReader.assertReadableStudyFormat(study),
    (error: Error & { savedFormat?: number }) =>
      error.constructor.name === 'NewerStudyFormatError' &&
      error.savedFormat === 26,
  )
  assert.doesNotThrow(() => assertReadableStudyFormat(study))
})

// Value: protects=AC 6 a run whose first checkpoint holds no fact yet is saved in its base format 8 and moves to format 26 at the checkpoint that holds its first fact, and the library reads the format 26 archive while the format 8 one stays beside it; fails_when=Save refuses the move as a changed format, the library reads the older archive, or the format 8 archive is removed; no_claim=the observation history rule of the move (studyFormat26Rules.test.ts)
test('a run saved at format 8 before its first fact moves to format 26 at the checkpoint that holds it', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-26-move-'))
  context.after(() => removeTestFolder(directory))
  const later = pageRequestsStudy()
  const earlier = {
    ...later,
    version: 8,
    terminal: false,
    finalOutcome: 'not-demonstrated',
    operation: undefined,
    operations: later.operations!.map(
      ({
        atMs: _atMs,
        ...record
      }): NonNullable<ConfiguredStudy['operations']>[number] => ({
        ...record,
        state: 'not-run',
        ack: 'pending',
        valueCheck: 'pending',
        effect: 'pending',
      }),
    ),
    observations: [],
    captures: [],
  } as ConfiguredStudy
  const library = new LearningLibrary(directory, later.workspaceKey)
  // Act
  await library.saveStudy(earlier)
  const afterFirst = (await library.list()).map((entry) => entry.format)
  await library.saveStudy(later)
  const reopened = await library.readStudy(later.id)
  const files = (await readdir(directory)).sort()
  // Assert
  assert.deepEqual(afterFirst, ['v8'])
  assert.equal(reopened.version, 26)
  assert.deepEqual(
    reopened.observations.map((observation) => observation.pageRequests),
    [NOTHING_OBSERVED, POST_OBSERVED, POST_ANSWERED],
  )
  assert.deepEqual(files, [
    `${later.id}.study.meta.v26.json`,
    `${later.id}.study.meta.v8.json`,
    `${later.id}.study.v26.json`,
    `${later.id}.study.v8.json`,
  ])
})

// Value: protects=AC 8 the saved study, not the live run, keeps each pause's fact after a window reload: a new library on the stored files reads a format 26 study whose browser observation holds the "No request … was observed" fact and whose server observation names the POST, its recording context validates and holds the same facts, and the replay's Observed moments of the study and of its recording context name each fact's sentence with its moment; fails_when=the reopened study or its recording context drops or changes a fact, the context is refused, the file is stored under another format, or a moment names no sentence, another moment's sentence or the not-recorded sentence; no_claim=the Study pane's line (Reader DOM check) and the native editor (Task 5)
test('a format 26 study reopened after a window reload keeps each pause’s pageRequests fact, its recording context validates, and its replay names each fact with its moment', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-26-reload-'))
  context.after(() => removeTestFolder(directory))
  const study = pageRequestsStudy()
  await new LearningLibrary(directory, study.workspaceKey).saveStudy(study)
  // Act
  // A new library object on the stored files is what a window reload does.
  const library = new LearningLibrary(directory, study.workspaceKey)
  const reopened = await library.readStudy(study.id)
  const recording = validateRecordingContext(
    buildRecordingContext(reopened, [], 1),
    study.workspaceKey,
  )
  const listed = (await library.list()).map((entry) => entry.format)
  // The replay lists the Observed moments as the Study view message does: each pause by its run order, with its page request sentence.
  const momentsOf = (
    saved: Pick<ConfiguredStudy, 'observations' | 'configuration' | 'version'>,
  ) =>
    projectPauseNames(
      saved.observations,
      configuredStops(saved.configuration),
    ).map(({ observation }) => ({
      participant: observation.participant,
      ...pageRequestsNoteOf(observation, saved.version),
    }))
  const studyMoments = momentsOf(reopened)
  const recordingMoments = momentsOf(recording.study)
  // Assert
  assert.equal(reopened.version, 26)
  assert.deepEqual(listed, ['v26'])
  assert.deepEqual(
    reopened.observations.map((observation) => [
      observation.participant,
      observation.pageRequests,
    ]),
    [
      ['browser', NOTHING_OBSERVED],
      ['server', POST_OBSERVED],
      ['browser', POST_ANSWERED],
    ],
  )
  assert.deepEqual(
    recording.study.observations.map((observation) => observation.pageRequests),
    [NOTHING_OBSERVED, POST_OBSERVED, POST_ANSWERED],
  )
  assert.deepEqual(studyMoments, [
    {
      participant: 'browser',
      pageRequestsSentence:
        "No request of the page to the application was observed between operation 2's input and this pause.",
    },
    {
      participant: 'server',
      pageRequestsSentence:
        "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /dashboard/invoices (40 ms after the input, no answer yet).",
    },
    {
      participant: 'browser',
      pageRequestsSentence:
        "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /dashboard/invoices (40 ms after the input, status 303 received).",
    },
  ])
  assert.deepEqual(recordingMoments, studyMoments)
})

// Value: protects=AC 12 the longest fact the page request log can produce (eight requests with 16-character methods and 2,048-character paths, the longest answer words, requests past the eighth counted, an unconfirmed list) has a sentence longer than the 8,192 characters of other saved texts and still parses with the saved observation schema, so a page with long paths can be saved; fails_when=the sentence bound is 8,192 or another bound refuses a value the log produces, so captureStudy throws at the strict parse and the save fails; no_claim=the log's own cut of a path (pageRequestLog.test.ts)
test('the longest pageRequests fact the log can produce is longer than 8,192 characters and parses with the saved observation schema', () => {
  // Arrange
  const fact = longestFact()
  const observation = createOperationsStudy().observations[0]!
  // Act
  const parsed = configuredObservationSchema.safeParse({
    ...observation,
    pageRequests: fact,
  })
  // Assert
  assert.equal(fact.sentence.length, 17_365)
  assert.equal(parsed.success, true)
  assert.deepEqual(parsed.data?.pageRequests, fact)
})

// Value: protects=AC 12 a format 26 study whose eight observations (the most a study holds) each hold the longest fact gives a recording context below the 8 MiB the recording store writes, so the replay of such a study can be saved; fails_when=the recording context of such a study reaches 8 MiB or is refused; no_claim=the bytes of the study archive (its images dominate it) or the recording store's own write
test('a format 26 study with eight observations holding the longest fact gives a recording context below 8 MiB', () => {
  // Arrange
  const study = eightStopStudy(longestFact())
  // Act
  const recording = buildRecordingContext(study, [], 1)
  const bytes = Buffer.byteLength(JSON.stringify(recording))
  // Assert
  assert.equal(recording.study.observations.length, 8)
  assert.equal(bytes < MAX_RECORDING_CONTEXT_BYTES, true)
  assert.equal(MAX_RECORDING_CONTEXT_BYTES, 8_388_608)
})
