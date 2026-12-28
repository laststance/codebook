import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ApiRequestFact, ConfiguredStudy } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import { operationsRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { configuredStops } from '../utils/configuredStops'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import { projectPauseNames } from '../utils/projectPauseNames'
import {
  baseStudyFormatOf,
  evidenceFormatOfStudy,
  studyFormatOfEvidence,
} from '../utils/studyFormatOfConfiguration'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { removeTestFolder } from './utils/removeTestFolder'

const SERVED: ApiRequestFact = {
  state: 'attributed',
  method: 'POST',
  path: '/api/notes',
  operation: 4,
  basis: 'server-request',
  sentence:
    'This server code ran for the page\'s POST /api/notes, sent after operation 4 "Save", which had no answer yet when the code paused here; Codebook read the request inside the Vite dev server. Code that works for several requests at once (a batch) names the one that started it.',
}

/**
 * Builds the saved study of a `vite-dev` run that paused in the page, in the server code of the same click and in the page again.
 * @param options - `apiRequest` replaces the server pause's fact (`null` removes it); `version` seals the study as another format; `configuration` adds fields to the configuration.
 * @returns The study, as the writer seals it.
 * @example viteServerStudy().version // => 30
 */
function viteServerStudy(
  options: {
    apiRequest?: ApiRequestFact | null
    version?: number
    configuration?: Record<string, unknown>
  } = {},
): ConfiguredStudy {
  const base = createOperationsStudy()
  const configuration = operationsRepositoryConfigSchema.parse({
    ...base.configuration,
    adapter: 'vite-dev',
    ...options.configuration,
  })
  const apiRequest =
    options.apiRequest === undefined ? SERVED : options.apiRequest
  return {
    ...base,
    version: options.version ?? 30,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    observations: base.observations.map((observation) =>
      observation.participant === 'server' && apiRequest !== null
        ? { ...observation, apiRequest }
        : observation,
    ),
  } as ConfiguredStudy
}

/** Decodes a study and answers `accepted` or the refusal sentence. @example refusalOf(viteServerStudy()) // => 'accepted' */
function refusalOf(study: ConfiguredStudy): string {
  try {
    decodeConfiguredStudy(study, study.workspaceKey)
    return 'accepted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

// Protects from: a replay that loses the server half of the click, its order or the request it served.
test('a replay with page and server pauses of one click is saved as .study.v30.json and reopens in the same order', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-30-'))
  context.after(() => removeTestFolder(directory))
  const study = viteServerStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)
  // Act
  await library.saveStudy(study)
  const reopened = await library.readStudy(study.id)
  // Assert
  assert.deepEqual((await readdir(directory)).sort(), [
    `${study.id}.study.meta.v30.json`,
    `${study.id}.study.v30.json`,
  ])
  assert.deepEqual(
    (await library.list()).map((entry) => entry.format),
    ['v30'],
  )
  assert.deepEqual(
    reopened.observations.map(({ participant, declaredIndex }) => [
      participant,
      declaredIndex,
    ]),
    [
      ['browser', 0],
      ['server', 1],
      ['browser', 2],
    ],
  )
  assert.deepEqual(reopened.observations[1]!.apiRequest, SERVED)
})

// Protects from: the replay calling the app's own server function "API handler", a server the app does not have.
test('the replay names a pause in the dev server as server code with its method and path', () => {
  // Arrange
  const study = viteServerStudy()
  // Act
  const names = projectPauseNames(
    study.observations,
    configuredStops(study.configuration),
  ).map((pause) => pause.name?.text)
  // Assert
  assert.equal(
    names[1],
    'After operation 4 · Server code POST /api/notes · src/mode.ts:1',
  )
})

// Protects from: format 30 changing which facts a replay keeps, or losing to `devServer` so that an older Codebook calls the replay damaged.
test('format 30 follows the rules of a run with server stops, and wins over the devServer declaration', () => {
  // Arrange
  const study = viteServerStudy()
  const withDevServer = viteServerStudy({
    configuration: { devServer: { env: { HTTPS: '0' } } },
  })
  // Act
  const formats = [study, withDevServer].map((candidate) => [
    studyFormatOfEvidence(candidate.configuration, candidate.observations),
    evidenceFormatOfStudy(candidate),
    refusalOf(candidate),
  ])
  // Assert
  assert.deepEqual(formats, [
    [30, 8, 'accepted'],
    [30, 8, 'accepted'],
  ])
  assert.equal(baseStudyFormatOf(study), 8)
})

// Protects from: a server pause of a Vite app slipping into an older format, whose readers in the field refuse it, or a page-only Vite study moving to format 30.
test('format 30 and a server stop of the dev server belong together: either without the other is refused', () => {
  // Arrange
  const asEight = viteServerStudy({ version: 8 })
  const next = viteServerStudy({
    apiRequest: null,
    configuration: { adapter: 'next-dev-webpack' },
  })
  // Act
  const refusals = [asEight, next].map(refusalOf)
  // Assert
  assert.deepEqual(refusals, [
    'Only a study of format 30 keeps a server stop of a Vite dev server.',
    'Only a study of format 30 keeps a server stop of a Vite dev server.',
  ])
})

/** The fact of a pause that no request of the page could be tied to. */
const BY_TIME: ApiRequestFact = {
  state: 'unattributed',
  reason: 'none',
  count: 0,
  basis: 'timing',
  sentence:
    'This server code paused after operation 4 was sent, and only the time ties the two together: Codebook could not tie the pause to one request of the page, so it does not say that this operation made the code run.',
}

// Protects from: a replay that names a request for a pause Codebook only saw happen at that time, or that cannot be saved.
test('a pause known by its time alone is kept and named so in the replay', () => {
  // Arrange
  const study = viteServerStudy({ apiRequest: BY_TIME })
  // Act
  const refusal = refusalOf(study)
  const names = projectPauseNames(
    study.observations,
    configuredStops(study.configuration),
  ).map((pause) => pause.name?.text)
  // Assert
  assert.equal(refusal, 'accepted')
  assert.equal(names[1], 'Server code · src/mode.ts:1 · matched by time only')
})

// Protects from: a server pause shown without the request it served and without saying so.
test('a server pause of format 30 needs the request it served, read in the server after its own operation, or the word that only the time ties it', () => {
  // Arrange
  const sentence =
    "A format 30 server observation needs the page request it served, read in the server after its stop's operation, or says that only the time ties it to that operation."
  const facts: (ApiRequestFact | null)[] = [
    null,
    { ...SERVED, basis: 'time-window' },
    { ...SERVED, operation: 3 },
    { state: 'unattributed', reason: 'none', count: 0, sentence: 'None.' },
  ]
  // Act
  const refusals = facts.map((apiRequest) =>
    refusalOf(viteServerStudy({ apiRequest })),
  )
  const numbered = refusalOf(
    viteServerStudy({ apiRequest: { ...SERVED, requestNumber: 1 } }),
  )
  // Assert
  assert.deepEqual(refusals, [sentence, sentence, sentence, sentence])
  assert.equal(
    numbered,
    'An apiRequest says the number of its request in a study of format 33, and in no other one.',
  )
})
