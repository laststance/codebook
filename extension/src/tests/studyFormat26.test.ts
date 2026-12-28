import assert from 'node:assert/strict'
import {
  copyFile,
  mkdtemp,
  readdir,
  readFile,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  configuredObservationSchema,
  type ConfiguredStudy,
} from '../configuredStudySchemas'
import {
  MAX_RECORDING_CONTEXT_BYTES,
  MAX_UI_TEXT_CHARS,
  PAGE_REQUESTS_SENTENCE_LIMIT_CHARS,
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
import type { PageRequestsFact } from '../utils/pageRequestsFact'
import {
  pageRequestsNoteOf,
  projectPauseNames,
} from '../utils/projectPauseNames'
import { validateRecordingContext } from '../utils/validateRecordingContext'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { loadModule } from './utils/loadModule'
import { longestPageRequestsFact } from './utils/longestPageRequestsFact'
import { removeTestFolder } from './utils/removeTestFolder'

type Observation = ConfiguredStudy['observations'][number]

/** The folder of the format 26 study this release's library saved once (Cycle 0167): the archive and its catalog sidecar, which later builds must keep reading. */
const GOLDEN_DIRECTORY = resolve(
  __dirname,
  '../../src/tests/fixtures/page-requests-study-v26',
)

/** The id of the golden format 26 study, which both of its file names start with. */
const GOLDEN_STUDY_ID =
  '11111111-1111-4111-8111-111111111111_22222222-2222-4222-8222-222222222222'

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
      path: '/reception/bookings',
      type: 'fetch',
      sentAfterMs: 40,
      state: 'unanswered',
    },
  ],
  omitted: 0,
  settled: true,
  basis: 'observed',
  sentence:
    "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /reception/bookings (40 ms after the input, no answer yet).",
}

/** The fact of the browser pause after the server answered: the same POST, answered with a redirect. */
const POST_ANSWERED: PageRequestsFact = {
  available: true,
  sinceOperation: 4,
  requests: [
    {
      method: 'POST',
      path: '/reception/bookings',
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
    "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /reception/bookings (40 ms after the input, status 303 received).",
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

/** The server pause's fact as an earlier wording put it: the same POST as {@link POST_OBSERVED}, in words {@link describePageRequests} does not build. */
const POST_OBSERVED_IN_EARLIER_WORDS: PageRequestsFact = {
  ...POST_OBSERVED,
  sentence:
    'Codebook saw the page send POST /reception/bookings after operation 4; no answer had come back when the server paused.',
}

/**
 * Builds the shared operations study with eight stops (the most a configuration declares: five more browser stops after operation 4), every observation holding the given fact, as format 26.
 * @param fact - The fact each of the eight observations holds.
 * @returns A decodable demonstrated format 26 study with eight observations.
 * @example eightStopStudy(longestPageRequestsFact()).observations.length // => 8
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

// Value: protects=AC 2 a format 26 study is written as .study.v26.json beside its .study.meta.v26.json and listed as v26, this Codebook reads formats up to 33 (from Cycle 0172), and format 34 is the first a newer Codebook writes; fails_when=the storage table lacks v26, the catalog lists another format, the readable limit is not 29, or 32 is read; no_claim=which run makes a study format 26 (studyFormat26Rules.test.ts) or a live save
test('a format 26 study is stored as .study.v26.json beside its sidecar, listed as v26, and 33 is saved by a newer Codebook', async (context) => {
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
  assert.equal(READABLE_STUDY_VERSION, 33)
  assert.throws(
    () => assertReadableStudyFormat({ version: 34 }),
    /saved in format 34 by a newer Codebook; this Codebook reads formats up to 33/,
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
    buildRecordingContext(reopened, [], 1, (text) => text),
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
        "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /reception/bookings (40 ms after the input, no answer yet).",
    },
    {
      participant: 'browser',
      pageRequestsSentence:
        "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /reception/bookings (40 ms after the input, status 303 received).",
    },
  ])
  assert.deepEqual(recordingMoments, studyMoments)
})

// Value: protects=the storage contract of the format 26 files this release writes: a study archive and its catalog sidecar that this build's LearningLibrary saved (committed in fixtures/page-requests-study-v26; its three pauses hold an empty observed list, an unanswered POST, and two answered requests with a status and a browser-cache answer on an unconfirmed list) are listed as v26 with a validated checkpoint after a window reload and reopen with each pause's pageRequests fact key for key; fails_when=a later change renames, reorders or adds a required key to the saved observation or its fact (sentAfterMs, answeredBy, settled, …), or tightens a bound, in both the producer and the schema, so every round-trip test still passes while the studies this release saved are refused on reopening or their checkpoint reads failed and asks for Retry storage; why_new=every other format 26 test builds its study from today's typed fixtures, which such a change rewrites together with the schema (Cycle 0167 review: no golden fixture of a format 26 study's bytes); seam=none; no_claim=a live run's capture (the file holds the shared operations study with the operation key op-4 and facts worded by describePageRequests, saved once by this build's LearningLibrary at 2ba05f1cc; its sample words and the hashes over them were replaced since, its fields and their order were not; captureStudyPageRequests.test.ts and pageRequestsService.test.ts cover the capture), the unavailable form of the fact (not in the file), and the archive's real write time (the sidecar records 1970-01-02T00:00:00Z, which the test gives the copied archive, because a copy cannot keep the time the library wrote it)
test('a format 26 study file and sidecar this release saved are listed as v26 with a validated checkpoint and reopen with each pause’s pageRequests fact', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-26-golden-'))
  context.after(() => removeTestFolder(directory))
  const archiveName = `${GOLDEN_STUDY_ID}.study.v26.json`
  const sidecarName = `${GOLDEN_STUDY_ID}.study.meta.v26.json`
  // The library wrote the archive as compact JSON and the committed copy is formatted, so writing it compact again gives back the bytes its sidecar measured and hashed.
  const archive = JSON.stringify(
    JSON.parse(await readFile(join(GOLDEN_DIRECTORY, archiveName), 'utf8')),
  )
  await writeFile(join(directory, archiveName), archive)
  await copyFile(
    join(GOLDEN_DIRECTORY, sidecarName),
    join(directory, sidecarName),
  )
  // The sidecar records the archive's write time as a whole second every file system keeps exactly.
  const recordedWriteTime = new Date('1970-01-02T00:00:00.000Z')
  await utimes(
    join(directory, archiveName),
    recordedWriteTime,
    recordedWriteTime,
  )
  // A new library object on the stored files is what a window reload does.
  const library = new LearningLibrary(directory, '0'.repeat(64))
  // Act
  const listed = (await library.list()).map(
    ({ format, metadata, outcome }) => ({ format, metadata, outcome }),
  )
  const reopened = await library.readCheckpoint(GOLDEN_STUDY_ID).then(
    ({ status, study }) => ({
      status,
      version: study.version,
      facts: study.observations.map((observation) => [
        observation.participant,
        observation.pageRequests,
      ]),
    }),
    (error: Error) => ({ refusal: error.message }),
  )
  // Assert
  assert.deepEqual(listed, [
    { format: 'v26', metadata: 'validated', outcome: 'demonstrated' },
  ])
  assert.deepEqual(reopened, {
    status: 'saved',
    version: 26,
    facts: [
      [
        'browser',
        {
          available: true,
          sinceOperation: 2,
          requests: [],
          omitted: 0,
          settled: true,
          basis: 'observed',
          sentence:
            "No request of the page to the application was observed between operation 2's input and this pause.",
        },
      ],
      [
        'server',
        {
          available: true,
          sinceOperation: 4,
          requests: [
            {
              method: 'POST',
              path: '/reception/bookings',
              type: 'fetch',
              sentAfterMs: 40,
              state: 'unanswered',
            },
          ],
          omitted: 0,
          settled: true,
          basis: 'observed',
          sentence:
            "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /reception/bookings (40 ms after the input, no answer yet).",
        },
      ],
      [
        'browser',
        {
          available: true,
          sinceOperation: 4,
          requests: [
            {
              method: 'POST',
              path: '/reception/bookings',
              type: 'fetch',
              sentAfterMs: 40,
              state: 'answered',
              status: 303,
            },
            {
              method: 'GET',
              path: '/reception/bookings',
              type: 'fetch',
              sentAfterMs: 95,
              state: 'answered',
              status: 200,
              answeredBy: 'browser-cache',
            },
          ],
          omitted: 0,
          settled: false,
          basis: 'observed',
          sentence:
            "Between operation 4's input and this pause, Codebook observed the page send 2 requests to the application: POST /reception/bookings (40 ms after the input, status 303 received); GET /reception/bookings (95 ms after the input, status 200 received from the browser's cache). The page's connection did not confirm in time, so this list may be incomplete.",
        },
      ],
    ],
  })
})

// Value: protects=decision D4 a saved fact's sentence is the evidence the chat relayed: a format 26 study reopened from its files shows with the server moment the words its pause saved, also when today's describePageRequests words the same POST differently, so a later change of wording cannot rewrite a saved explanation's evidence; fails_when=the reader or the replay's moment rebuilds the sentence from the saved requests (the moment then shows today's words); no_claim=the Study pane's drawing (Reader DOM check); the earlier wording is made up for the test, no released Codebook wrote it
test('a reopened format 26 study shows the sentence its pause saved, not the one today’s wording builds from the same requests', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-26-words-'))
  context.after(() => removeTestFolder(directory))
  const facts = [
    NOTHING_OBSERVED,
    POST_OBSERVED_IN_EARLIER_WORDS,
    POST_ANSWERED,
  ]
  const saved = pageRequestsStudy()
  const study: ConfiguredStudy = {
    ...saved,
    observations: saved.observations.map((observation, position) => ({
      ...observation,
      pageRequests: facts[position],
    })),
  }
  await new LearningLibrary(directory, study.workspaceKey).saveStudy(study)
  // Act
  // A new library object on the stored files is what a window reload does.
  const reopened = await new LearningLibrary(
    directory,
    study.workspaceKey,
  ).readStudy(study.id)
  const serverMoment = projectPauseNames(
    reopened.observations,
    configuredStops(reopened.configuration),
  ).map(({ observation }) =>
    pageRequestsNoteOf(observation, reopened.version),
  )[1]
  const todaysWords = describePageRequests({
    available: true,
    sinceOperation: 4,
    requests: POST_OBSERVED.requests,
    omitted: 0,
    settled: true,
  })
  // Assert
  assert.deepEqual(serverMoment, {
    pageRequestsSentence:
      'Codebook saw the page send POST /reception/bookings after operation 4; no answer had come back when the server paused.',
  })
  // The saved words must differ from today's for the moment to tell them apart; today's wording itself is not pinned here.
  assert.notEqual(
    todaysWords,
    'Codebook saw the page send POST /reception/bookings after operation 4; no answer had come back when the server paused.',
  )
})

// Value: protects=AC 12 the longest fact the page request log can produce (the entry-load window, whose words "the start of the entry load" are longer than an operation's, eight requests with 16-character methods and 2,048-character paths, the browser's-cache answer words, a 599,999 ms delay inside the run's 600,000 ms deadline, requests past the eighth counted, an unconfirmed list) has a sentence longer than the 8,192 characters of other saved texts and still parses with the saved observation schema, so a page with long paths can be saved; no other window or answer wording of describePageRequests is longer, so the fixture stays the longest when the wording changes; fails_when=the sentence bound is 8,192 or refuses the entry-load window's longest sentence (a bound that only admits the operation window's), another bound refuses a value the log produces, so captureStudy throws at the strict parse and the save fails, or a wording change makes another window or answer longer than this fixture; no_claim=the exact length of today's wording (not pinned: the wording is out of scope), the log's own cut of a path (pageRequestLog.test.ts)
test('the longest pageRequests fact the log can produce is longer than 8,192 characters and parses with the saved observation schema', () => {
  // Arrange
  const fact = longestPageRequestsFact()
  const observation = createOperationsStudy().observations[0]!
  const answerWordings = [
    { state: 'unanswered' },
    { state: 'failed' },
    { state: 'answered', status: 599 },
    { state: 'answered', status: 599, answeredBy: 'service-worker' },
    { state: 'answered', status: 599, answeredBy: 'browser-cache' },
  ] as const
  const everyWordingLength = [0, 8].flatMap((window) =>
    answerWordings.map(
      (wording) => longestPageRequestsFact(window, wording).sentence.length,
    ),
  )
  // Act
  const parsed = configuredObservationSchema.safeParse({
    ...observation,
    pageRequests: fact,
  })
  // Assert
  assert.equal(fact.sentence.length > MAX_UI_TEXT_CHARS, true)
  assert.equal(fact.sentence.length <= PAGE_REQUESTS_SENTENCE_LIMIT_CHARS, true)
  assert.equal(fact.sentence.length, Math.max(...everyWordingLength))
  assert.equal(parsed.success, true)
  assert.deepEqual(parsed.data?.pageRequests, fact)
})

// Value: protects=AC 12 a format 26 study whose eight observations (the most a study holds) each hold the longest fact gives a recording context below the 8 MiB the recording store writes, so the replay of such a study can be saved; fails_when=the recording context of such a study reaches 8 MiB or is refused; no_claim=the bytes of the study archive (its images dominate it) or the recording store's own write
test('a format 26 study with eight observations holding the longest fact gives a recording context below 8 MiB', () => {
  // Arrange
  const study = eightStopStudy(longestPageRequestsFact())
  // Act
  const recording = buildRecordingContext(study, [], 1, (text) => text)
  const bytes = Buffer.byteLength(JSON.stringify(recording))
  // Assert
  assert.equal(recording.study.observations.length, 8)
  assert.equal(bytes < MAX_RECORDING_CONTEXT_BYTES, true)
  assert.equal(MAX_RECORDING_CONTEXT_BYTES, 8_388_608)
})
