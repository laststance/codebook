import assert from 'node:assert/strict'
import { test } from 'node:test'

import { z } from 'zod'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { operationsRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { assertStudyCheckpoint } from '../utils/assertStudyCheckpoint'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import { observationOfFormat } from '../utils/observationOfFormat'
import type { PageRequest, PageRequestsFact } from '../utils/pageRequestsFact'
import {
  isEvidenceFormatMove,
  studyFormatOfEvidence,
} from '../utils/studyFormatOfConfiguration'

import { createCrossRuntimeStudy } from './utils/createCrossRuntimeStudy'
import { createOperationsStudy } from './utils/createOperationsStudy'

type Configuration = ConfiguredStudy['configuration']
type Observation = ConfiguredStudy['observations'][number]

/** The fact of a browser pause in operation 2's handler, before the page sent anything. */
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

/** The page's POST after operation 4, still waiting for its answer while the server pause serves it. */
const POST_REQUEST: PageRequest = {
  method: 'POST',
  path: '/reception/bookings',
  type: 'fetch',
  sentAfterMs: 40,
  state: 'unanswered',
}

/** The fact of the server pause after operation 4: the page's POST the server pause is serving. */
const POST_OBSERVED: PageRequestsFact = {
  available: true,
  sinceOperation: 4,
  requests: [POST_REQUEST],
  omitted: 0,
  settled: true,
  basis: 'observed',
  sentence:
    "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /reception/bookings (40 ms after the input, no answer yet).",
}

/** The `apiServer` declaration of an `expo-web-dev` run, whose study takes format 19. */
const API_SERVER = {
  packageRoot: 'apps/api',
  entry: 'src/server.ts',
  port: 4100,
}

/** The configuration of the shared operations study: a Next run with a browser stop after operation 2 and a server and a browser stop after operation 4 (format 8). */
function serverStopConfiguration(): Configuration {
  return createOperationsStudy().configuration
}

/** The shared configuration without its server stop: browser stops only, so a study of it takes format 7. */
function browserOnlyConfiguration(): Configuration {
  const base = serverStopConfiguration()
  if (base.version !== 3) throw new Error('expected a version 3 study')
  return operationsRepositoryConfigSchema.parse({
    ...base,
    additionalStops: [base.additionalStops![1]],
  })
}

/** The shared configuration with its first stop, the browser stop, declared at the entry load, so a study of it takes format 25. */
function entryBrowserConfiguration(): Configuration {
  const base = serverStopConfiguration()
  if (base.version !== 3) throw new Error('expected a version 3 study')
  return operationsRepositoryConfigSchema.parse({ ...base, afterOperation: 0 })
}

/** The shared configuration moved into an Expo app with its own API server, so a study of it takes format 19. */
function apiServerConfiguration(): Configuration {
  const base = serverStopConfiguration()
  if (base.version !== 3) throw new Error('expected a version 3 study')
  const moved: Record<string, string> = {
    'src/theme.ts': 'apps/mobile/src/theme.ts',
    'src/mode.ts': 'apps/api/src/mode.ts',
  }
  return operationsRepositoryConfigSchema.parse({
    ...base,
    adapter: 'expo-web-dev',
    packageRoot: 'apps/mobile',
    apiServer: API_SERVER,
    source: { ...base.source, path: moved[base.source.path] },
    additionalStops: base.additionalStops!.map((stop) => ({
      ...stop,
      source: { ...stop.source, path: moved[stop.source.path] },
    })),
  })
}

/** The five base formats of acceptance criterion 3, each with a configuration and the observation fields that decide its base format. */
const BASES = [
  { base: 7, configuration: browserOnlyConfiguration(), evidence: {} },
  { base: 8, configuration: serverStopConfiguration(), evidence: {} },
  {
    base: 13,
    configuration: serverStopConfiguration(),
    evidence: { execution: 'route-handler' },
  },
  { base: 19, configuration: apiServerConfiguration(), evidence: {} },
  { base: 25, configuration: entryBrowserConfiguration(), evidence: {} },
] as const

/** A server observation that carries every field some format keeps: the format 8 fields, an `apiRequest` (formats 19 and 20) and the fact (format 26). */
function observationWithEveryField(): Observation {
  const server = createOperationsStudy().observations[1]!
  return {
    ...server,
    attribution: 'after-operation',
    operationIndex: 4,
    apiRequest: {
      state: 'attributed',
      method: 'POST',
      path: '/reception/bookings',
      operation: 4,
      basis: 'time-window',
      sentence:
        "While the API paused here, the page's POST /reception/bookings, sent after operation 4, was the only request waiting for it.",
    },
    pageRequests: POST_OBSERVED,
  }
}

/**
 * Gives the shared operations study each of its pauses' facts and the format number to write: the browser pause after operation 2 observed nothing, the server and the browser pause after operation 4 the POST.
 * @param version - The format number to write.
 * @param facts - The facts of the three observations, in order; `undefined` leaves that observation without one.
 * @returns A study of the shared configuration (base format 8) whose observations hold those facts.
 * @example operationsStudyWithFacts(26).observations[0]?.pageRequests?.available // => true
 */
function operationsStudyWithFacts(
  version: number,
  facts: readonly (PageRequestsFact | undefined)[] = [
    NOTHING_OBSERVED,
    POST_OBSERVED,
    POST_OBSERVED,
  ],
): ConfiguredStudy {
  const study = createOperationsStudy()
  return {
    ...study,
    version,
    observations: study.observations.map((observation, position) => {
      const fact = facts[position]
      return fact === undefined
        ? observation
        : { ...observation, pageRequests: fact }
    }),
  } as ConfiguredStudy
}

/**
 * Builds the decodable study of the shared run without its server stop: browser stops after operations 2 and 4, saved by the format 7 rules (no format 8 field), with the given format number and facts.
 * @param version - The format number to write.
 * @param withFacts - Whether the two observations hold their pause's fact.
 * @returns A demonstrated browser-only study.
 * @example browserOnlyStudy(7, false).observations.length // => 2
 */
function browserOnlyStudy(
  version: number,
  withFacts: boolean,
): ConfiguredStudy {
  const { firstExecutionObserved: _firstExecutionObserved, ...study } =
    createOperationsStudy()
  const configuration = browserOnlyConfiguration()
  const [browser, server, finalBrowser] = study.observations
  const facts = [NOTHING_OBSERVED, POST_OBSERVED]
  const observations = [browser!, finalBrowser!].map(
    (observation, position) => {
      const {
        execution: _execution,
        declaredIndex: _declaredIndex,
        executionIndex: _executionIndex,
        ...format7
      } = observation
      return withFacts ? { ...format7, pageRequests: facts[position] } : format7
    },
  )
  return {
    ...study,
    version,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    observations,
    captures: study.captures.filter(
      (capture) => capture.snapshotId !== server!.id,
    ),
  } as ConfiguredStudy
}

/** Decodes a study and answers `accepted` or the refusal sentence. @example refusalOf(operationsStudyWithFacts(26)) // => 'accepted' */
function refusalOf(study: ConfiguredStudy): string {
  try {
    decodeConfiguredStudy(study, study.workspaceKey)
    return 'accepted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** The issue list of a schema refusal, as far as {@link refusedFieldOf} reads it. */
const refusalIssuesSchema = z.array(
  z.object({ path: z.array(z.union([z.string(), z.number()])) }),
)

/**
 * Names the field a schema refusal points at.
 * @param refusal - A refusal sentence of {@link refusalOf}: the schema's list of issues as JSON, or a plain sentence.
 * @returns The first issue's path joined with dots; the sentence itself when it is no list of issues.
 * @example refusedFieldOf('[{"path":["observations",0,"pageRequests","sentence"]}]') // => 'observations.0.pageRequests.sentence'
 */
function refusedFieldOf(refusal: string): string {
  const issues = refusalIssuesSchema.safeParse(parsedJsonOrUndefined(refusal))
  return issues.success ? (issues.data[0]?.path.join('.') ?? refusal) : refusal
}

/** Reads a text as JSON, or answers `undefined` when it is none. @example parsedJsonOrUndefined('[1]') // => [1] */
function parsedJsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Runs the checkpoint rule of the library on two checkpoints of one run and answers `accepted` or the refusal sentence. */
function checkpointRefusalOf(prior: ConfiguredStudy, next: ConfiguredStudy) {
  try {
    assertStudyCheckpoint(prior, next)
    return 'accepted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

// Value: protects=AC 3 and decision D3 a version 3 study in which any observation holds pageRequests is format 26 over each base format (browser-only 7, server-render 8, a Next route-handler study 13, an apiServer run 19, an entry-load browser stop 25), so an older Codebook lists it as saved by a newer one, and a version 2 study is never format 26; fails_when=the fact leaves a study at its base format (an older Codebook then fails on the unknown key), or a version 2 study takes 26; no_claim=what the study keeps (the observation rules below) or a live run
test('a version 3 study whose observation holds a pageRequests fact is format 26 over base formats 7, 8, 13, 19 and 25', () => {
  // Arrange
  const withFact = BASES.map(({ configuration, evidence }) => ({
    configuration,
    observations: [evidence, { pageRequests: NOTHING_OBSERVED }],
  }))
  const versionTwo = createCrossRuntimeStudy().configuration
  // Act
  const formats = withFact.map(({ configuration, observations }) =>
    studyFormatOfEvidence(configuration, observations),
  )
  const versionTwoFormat = studyFormatOfEvidence(versionTwo, [
    { pageRequests: NOTHING_OBSERVED },
  ])
  // Assert
  assert.deepEqual(formats, [26, 26, 26, 26, 26])
  assert.equal(versionTwoFormat, 6)
})

// Value: protects=AC 4 and decision D3 a study none of whose observations holds the fact keeps its base format (7, 8, 13, 19, 25), so its file suffix and bytes stay those an older Codebook reads; fails_when=format 26 is chosen by configuration (every version 3 study turns 26) or an observation without the fact moves the study; no_claim=new behavior (it pins unchanged behavior, shown red with a mutant that returns 26 for every version 3 configuration)
test('a study without a pageRequests fact keeps its base format 7, 8, 13, 19 or 25', () => {
  // Arrange
  const withoutFact = BASES.map(({ configuration, evidence }) => ({
    configuration,
    observations: [evidence, {}],
  }))
  // Act
  const formats = withoutFact.map(({ configuration, observations }) =>
    studyFormatOfEvidence(configuration, observations),
  )
  // Assert
  assert.deepEqual(formats, [7, 8, 13, 19, 25])
})

// Value: protects=AC 6 a run saved first without a fact moves to format 26 at the checkpoint that holds its first fact, from every version 3 format 7 to 25; a version 1 or 2 format never moves to it; fails_when=the checkpoint rule refuses a move to 26 from one of 7 to 25 (Save fails at the first pause with a fact), or allows one from 3 to 6; no_claim=the base format check of the same move (the next tests)
test('a checkpoint may move to format 26 from every version 3 format 7 to 25 and from no older format', () => {
  // Arrange
  const versionThreeFormats = Array.from(
    { length: 19 },
    (_, index) => 7 + index,
  )
  const olderFormats = [3, 4, 5, 6]
  // Act
  const fromVersionThree = versionThreeFormats.map((prior) =>
    isEvidenceFormatMove(prior, 26),
  )
  const fromOlder = olderFormats.map((prior) => isEvidenceFormatMove(prior, 26))
  // Assert
  assert.deepEqual(
    fromVersionThree,
    versionThreeFormats.map(() => true),
  )
  assert.deepEqual(fromOlder, [false, false, false, false])
})

// Value: protects=AC 6 a format 26 study never moves back to another format, and the moves between the other formats stay those of today's rule (8 or 9 to 12, 13 and 14; 12 to 13 and 14; 13 to 14; nothing else); fails_when=26 may move to a lower format, a move today's rule refuses is allowed, or one it allows is refused; no_claim=the save that makes each move (studyFormat12 to 14 tests)
test('a format 26 checkpoint never moves back, and every other format moves as before', () => {
  // Arrange
  const backFromTwentySix = [7, 8, 13, 19, 25].map((next) => [26, next])
  const allowed = [
    [8, 12],
    [9, 13],
    [12, 14],
    [13, 14],
  ]
  const refused = [
    [13, 8],
    [14, 13],
    [10, 14],
    [9, 18],
    [7, 8],
    [25, 24],
  ]
  // Act
  const verdicts = [...backFromTwentySix, ...allowed, ...refused].map(
    ([prior, next]) => isEvidenceFormatMove(prior!, next!),
  )
  // Assert
  assert.deepEqual(verdicts, [
    ...backFromTwentySix.map(() => false),
    true,
    true,
    true,
    true,
    ...refused.map(() => false),
  ])
})

// Value: protects=AC 6 a run saved first without a fact (base format 8) moves to 26 at the checkpoint that holds its first fact with its earlier observation unchanged, and an earlier observation never gains a fact later; fails_when=the library refuses the move as a changed format, or accepts a checkpoint that rewrote an earlier pause with a fact; no_claim=the files the move leaves (studyFormat26.test.ts)
test('a run saved without a fact moves to format 26 at the checkpoint of its first fact, and an earlier pause never gains one', () => {
  // Arrange
  const withoutFact = operationsStudyWithFacts(8, [])
  const firstCheckpoint = {
    ...withoutFact,
    observations: withoutFact.observations.slice(0, 1),
    operation: undefined,
    terminal: false,
  } as ConfiguredStudy
  const laterFact = {
    ...operationsStudyWithFacts(26, [undefined, POST_OBSERVED]),
    observations: operationsStudyWithFacts(26, [
      undefined,
      POST_OBSERVED,
    ]).observations.slice(0, 2),
    operation: undefined,
    terminal: false,
  } as ConfiguredStudy
  const earlierFact = {
    ...laterFact,
    observations: operationsStudyWithFacts(26, [
      NOTHING_OBSERVED,
      POST_OBSERVED,
    ]).observations.slice(0, 2),
  } as ConfiguredStudy
  // Act
  const verdicts = [
    checkpointRefusalOf(firstCheckpoint, laterFact),
    checkpointRefusalOf(firstCheckpoint, earlierFact),
  ]
  // Assert
  assert.deepEqual(verdicts, [
    'accepted',
    'Captured observation or interpretation history changed.',
  ])
})

// Value: protects=AC 6 a format 26 study's base format moves only as a study without the fact may move: 8 to 13 at a later route-handler observation is accepted with the earlier observation unchanged, 13 back to 8 is refused as a changed format, and 26 back to its base 8 is refused; fails_when=the checkpoint rule compares only the format numbers (26 equals 26), so a base move today's rule refuses passes the format check, or refuses the allowed 8 to 13; no_claim=a live route-handler run
test('a format 26 checkpoint moves its base format from 8 to 13 and never from 13 back to 8 or from 26 back to 8', () => {
  // Arrange
  const [browser, server] = operationsStudyWithFacts(26).observations
  const routeHandler = {
    ...server!,
    execution: 'route-handler',
  } as Observation
  const checkpoint = (version: number, observations: Observation[]) =>
    ({
      ...createOperationsStudy(),
      version,
      observations,
      operation: undefined,
      terminal: false,
    }) as ConfiguredStudy
  const baseEight = checkpoint(26, [browser!])
  const baseThirteen = checkpoint(26, [browser!, routeHandler])
  const backToEight = checkpoint(26, [browser!, server!])
  const { pageRequests: _pageRequests, ...browserWithoutFact } = browser!
  const formatEight = checkpoint(8, [browserWithoutFact])
  // Act
  const verdicts = [
    checkpointRefusalOf(baseEight, baseThirteen),
    checkpointRefusalOf(baseThirteen, backToEight),
    checkpointRefusalOf(baseEight, formatEight),
  ]
  // Assert
  assert.deepEqual(verdicts, [
    'accepted',
    'Configured study intent changed after acceptance.',
    'Configured study intent changed after acceptance.',
  ])
})

// Value: protects=AC 3 a format 26 study keeps exactly the observation fields its base format keeps (base 7 strips the nine format 8 fields, bases 8, 13 and 25 keep them without apiRequest, base 19 keeps apiRequest) plus the pause's pageRequests, key for key; fails_when=format 26 applies the format 7 rules to every base, keeps a field its base drops, drops one its base keeps, or changes the fact; no_claim=the schema bounds of the fact (pageRequestsFactSchema.test.ts)
test('a format 26 study keeps exactly the observation fields of its base format 7, 8, 13, 19 or 25 plus pageRequests', () => {
  // Arrange
  const observation = observationWithEveryField()
  const { pageRequests: _pageRequests, ...withoutFact } = observation
  // Act
  const shaped = BASES.map(({ base, configuration }) => ({
    asTwentySix: observationOfFormat(observation, {
      version: 26,
      configuration,
    }),
    asBase: observationOfFormat(withoutFact, {
      version: base,
      configuration,
    }),
  }))
  // Assert
  assert.deepEqual(
    shaped.map(({ asTwentySix }) => asTwentySix),
    shaped.map(({ asBase }) => ({ ...asBase, pageRequests: POST_OBSERVED })),
  )
  assert.deepEqual(
    shaped.map(({ asTwentySix }) => [
      'execution' in asTwentySix,
      'declaredIndex' in asTwentySix,
      'apiRequest' in asTwentySix,
      asTwentySix.pageRequests,
    ]),
    [
      [false, false, false, POST_OBSERVED],
      [true, true, false, POST_OBSERVED],
      [true, true, false, POST_OBSERVED],
      [true, true, true, POST_OBSERVED],
      [true, true, false, POST_OBSERVED],
    ],
  )
})

// Value: protects=AC 4 every format other than 26 drops pageRequests from a saved observation, under the format 7 and the format 8 rules alike, so a study saved below 26 never holds a key its older readers refuse; fails_when=a format below 26 keeps the fact (its strict readers then refuse the whole study); no_claim=which format a capture chooses (studyFormatOfEvidence above)
test('every format other than 26 drops pageRequests from the saved observation', () => {
  // Arrange
  const observation = observationWithEveryField()
  // Act
  const kept = BASES.map(({ base, configuration }) =>
    observationOfFormat(observation, {
      version: base,
      configuration,
    }),
  ).map((shaped) => 'pageRequests' in shaped)
  // Assert
  assert.deepEqual(kept, [false, false, false, false, false])
})

// Value: protects=AC 3 a format 26 study is read over the format 7 rules (browser-only, no format 8 field) and over the format 8 rules (server stop) with each observation's fact, while the same studies without the fact stay readable at their base format; fails_when=the reader refuses format 26, refuses the fact under either rule set, or changes the facts it reads; no_claim=the files of a saved study (studyFormat26.test.ts)
test('a format 26 study over the format 7 rules and over the format 8 rules is read with its facts', () => {
  // Arrange
  const studies = [
    browserOnlyStudy(26, true),
    operationsStudyWithFacts(26),
    browserOnlyStudy(7, false),
    operationsStudyWithFacts(8, []),
  ]
  // Act
  const verdicts = studies.map(refusalOf)
  const facts = decodeConfiguredStudy(
    studies[1]!,
    studies[1]!.workspaceKey,
  ).observations.map((observation) => observation.pageRequests)
  // Assert
  assert.deepEqual(verdicts, ['accepted', 'accepted', 'accepted', 'accepted'])
  assert.deepEqual(facts, [NOTHING_OBSERVED, POST_OBSERVED, POST_OBSERVED])
})

// Value: protects=AC 5 the reader refuses a study below format 26 that holds pageRequests (formats 7, 8 and 25), a format 26 study whose observations hold none, and a format 26 fact that breaks a bound (nine requests, a path with a query, a status beside unanswered, a sentence above 20,000 characters), each at the field that breaks it, while the same study with the fact in bounds is read; fails_when=one of them is read, or a fact out of bounds is refused for another reason than its bound (the refusal names another field); no_claim=every bound (pageRequestsFactSchema.test.ts holds the rest)
test('a study below format 26 with pageRequests, a format 26 study without one and a fact out of bounds are refused', () => {
  // Arrange
  const outOfBounds = [
    {
      ...POST_OBSERVED,
      requests: Array.from({ length: 9 }, () => POST_REQUEST),
    },
    { ...POST_OBSERVED, requests: [{ ...POST_REQUEST, path: '/search?q=1' }] },
    { ...POST_OBSERVED, requests: [{ ...POST_REQUEST, status: 200 }] },
    { ...POST_OBSERVED, sentence: 'x'.repeat(20_001) },
  ] as PageRequestsFact[]
  const entryBrowser = {
    ...operationsStudyWithFacts(25),
    configuration: entryBrowserConfiguration(),
  }
  // Act
  const formatRefusals = [
    browserOnlyStudy(7, true),
    operationsStudyWithFacts(8),
    {
      ...entryBrowser,
      configurationHash: sha256(JSON.stringify(entryBrowser.configuration)),
    },
    operationsStudyWithFacts(26, []),
  ].map(refusalOf)
  const inBoundsVerdict = refusalOf(
    operationsStudyWithFacts(26, [POST_OBSERVED]),
  )
  const boundRefusals = outOfBounds
    .map((fact) => operationsStudyWithFacts(26, [fact]))
    .map((study) => refusedFieldOf(refusalOf(study)))
  // Assert
  assert.deepEqual(formatRefusals, [
    'Only a study of format 26 keeps pageRequests.',
    'Only a study of format 26 keeps pageRequests.',
    'Only a study of format 26 keeps pageRequests.',
    'A study of format 26 holds a pageRequests fact.',
  ])
  assert.equal(inBoundsVerdict, 'accepted')
  assert.deepEqual(boundRefusals, [
    'observations.0.pageRequests.requests',
    'observations.0.pageRequests.requests.0.path',
    'observations.0.pageRequests.requests.0',
    'observations.0.pageRequests.sentence',
  ])
})
