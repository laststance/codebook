import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type {
  ConfiguredObservation,
  ConfiguredStudy,
} from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import { assertStudyCheckpoint } from '../utils/assertStudyCheckpoint'
import { projectCapturedStudy } from '../utils/captureStudy'
import { configuredStops } from '../utils/configuredStops'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import { isPhpObservedSource } from '../utils/isPhpObservedSource'
import type * as NewerStudyArchiveModule from '../utils/newerStudyArchive'
import { projectPauseNames } from '../utils/projectPauseNames'
import {
  evidenceFormatOfStudy,
  studyFormatOfEvidence,
} from '../utils/studyFormatOfConfiguration'

import { createOperationsStudy } from './utils/createOperationsStudy'
import {
  LARAVEL_CONTROLLER,
  laravelStudy,
  servedByPhp,
} from './utils/laravelStudy'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { UNREAD_REASON } from './utils/unmetStudies'

/** Decodes a study and answers `accepted` or the refusal sentence. @example refusalOf(laravelStudy()) // => 'accepted' */
function refusalOf(study: ConfiguredStudy): string {
  try {
    decodeConfiguredStudy(study, study.workspaceKey)
    return 'accepted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** The study with one pause changed. @example withPause(laravelStudy(), 1, { apiRequest: undefined }) */
function withPause(
  study: ConfiguredStudy,
  position: number,
  change: Partial<ConfiguredObservation>,
): ConfiguredStudy {
  return {
    ...study,
    observations: study.observations.map((observation, index) =>
      index === position ? { ...observation, ...change } : observation,
    ),
  }
}

/** The Laravel run whose stops all lie in the page: the same press, with no pause in PHP. */
function pageStopsOnly(): ConfiguredStudy {
  const study = laravelStudy({ configuration: { additionalStops: undefined } })
  const [pagePause] = study.observations
  return {
    ...study,
    operation: { ...study.operation!, continuedPause: pagePause!.pause },
    observations: [pagePause!],
    captures: study.captures.filter(
      ({ snapshotId }) =>
        snapshotId === undefined || snapshotId === pagePause!.id,
    ),
  }
}

/** The study in which the browser had drawn nothing of its page when one pause's picture was due, so that pause has none. */
function withUndrawnPause(
  study: ConfiguredStudy,
  position: number,
): ConfiguredStudy {
  const undrawn = withPause(study, position, { pageDrawn: false })
  const { id } = study.observations[position]!
  return {
    ...undrawn,
    captures: study.captures.map((capture) =>
      capture.snapshotId === id
        ? {
            phase: capture.phase,
            snapshotId: id,
            status: 'absent',
            reason: 'The page had not drawn anything yet.',
          }
        : capture,
    ),
  }
}

/** What the browser had observed of the page's requests at a pause. */
const PAGE_REQUESTS = {
  available: true,
  basis: 'observed',
  sinceOperation: 2,
  requests: [
    {
      method: 'POST',
      path: '/orders',
      type: 'xhr',
      sentAfterMs: 40,
      state: 'unanswered',
    },
  ],
  omitted: 0,
  settled: false,
  sentence: 'The page sent POST /orders, not answered yet.',
} as const

// Value: protects=a learner who opens the replay another day meets the whole press again: the page's pause, then each request that reached PHP, the PHP file as it ran and the values as PHP wrote them; fails_when=the study is refused, saved under another name, or loses the request, the source or a value on its way through the disk; no_claim=a real run and how the editor draws the replay
test('a saved press on a Laravel page reopens after a restart with its requests, the PHP source and the values PHP held', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-33-'))
  context.after(() => removeTestFolder(directory))
  const study = laravelStudy()
  await new LearningLibrary(directory, study.workspaceKey).saveStudy(study)
  // Act
  const library = new LearningLibrary(directory, study.workspaceKey)
  const reopened = await library.readStudy(study.id)
  assert.ok(reopened.profile === 'repository-browser')
  const names = projectPauseNames(
    reopened.observations,
    configuredStops(reopened.configuration),
  ).map((pause) => pause.name?.text)
  const inPhp = reopened.observations.filter(({ source }) =>
    isPhpObservedSource(source),
  )
  // Assert
  assert.deepEqual((await readdir(directory)).sort(), [
    `${study.id}.study.meta.v33.json`,
    `${study.id}.study.v33.json`,
  ])
  assert.deepEqual(
    (await library.list()).map((entry) => entry.format),
    ['v33'],
  )
  assert.equal(reopened.finalOutcome, 'demonstrated')
  assert.deepEqual(names, [
    undefined,
    'After operation 2 · Server code POST /orders · app/Http/Controllers/OrderController.php:10',
    'After operation 2 · Server code GET /orders/61 · app/Http/Controllers/OrderController.php:17',
  ])
  assert.deepEqual(
    inPhp.map(({ source, values }) => [source.text, source.line, values]),
    [
      [
        LARAVEL_CONTROLLER.text,
        10,
        {
          "value:$data['title']": "'お茶の時間'",
          'type:$request': 'App\\Http\\Requests\\OrderRequest',
        },
      ],
      [LARAVEL_CONTROLLER.text, 17, { 'value:$order->id': '61' }],
    ],
  )
})

// Value: protects=a learner whose other window runs the Codebook before this one keeps the replay and reads that a newer Codebook saved it; fails_when=its file name is not recognized as a newer format's, or its sidecar is listed as a study; no_claim=the 0.2.202 binary (its one function runs here over the constant 32)
test('Codebook 0.2.202 lists a .study.v33.json archive as saved by a newer Codebook and keeps it', async () => {
  // Arrange
  const olderArchive = await loadModule<typeof NewerStudyArchiveModule>(
    resolve(__dirname, '../utils/newerStudyArchive.js'),
    { '../constants': { READABLE_STUDY_VERSION: 32 } },
  )
  // Act
  const archive = olderArchive.newerStudyArchive('a_b.study.v33.json')
  const sidecar = olderArchive.newerStudyArchive('a_b.study.meta.v33.json')
  // Assert
  assert.deepEqual({ ...archive }, { id: 'a_b', version: 33 })
  assert.equal(sidecar, undefined)
})

// Value: protects=no Codebook in the field meets a Laravel run in a format it believes to know, and no other run hides behind format 33; fails_when=either stands without the other; no_claim=which formats the other adapters take
test('format 33 and a page of a Laravel application belong together: either without the other is refused', () => {
  // Arrange
  const earlier = ([7, 8, 26, 28, 29, 30, 31, 32] as const).map((version) =>
    laravelStudy({ version }),
  )
  const nextStudy: ConfiguredStudy = { ...createOperationsStudy(), version: 33 }
  // Act
  const refusals = [...earlier, nextStudy].map(refusalOf)
  // Assert
  assert.equal(refusals.length, 9)
  assert.deepEqual(
    new Set(refusals),
    new Set(['Only a study of format 33 keeps a laravel-dev run.']),
  )
})

// Value: protects=one rule decides the format of every Laravel run, so whatever the chat declares beside it the replay is saved, reopens and keeps its order; fails_when=a run without a PHP stop, a text typed key by key, a recorded stop, a press or variables for Vite move the study to a format that refuses it; no_claim=that such a run works
test('every Laravel run is saved in format 33, whatever else it declares', () => {
  // Arrange
  const study = laravelStudy()
  assert.ok(study.configuration.version === 3)
  const { operations, additionalStops } = study.configuration
  const [title, save] = operations!
  const [store, show] = additionalStops!
  const variants = {
    'page stops only': pageStopsOnly(),
    'typed key by key': laravelStudy({
      configuration: {
        operations: [{ ...title, typing: { everyMs: 100 } }, save],
      },
    }),
    'a recorded stop': laravelStudy({
      configuration: { additionalStops: [store, { ...show, hold: 'record' }] },
    }),
    'variables for Vite and PHP': laravelStudy({
      configuration: {
        devServer: { env: { VITE_THEME: 'dark' } },
        phpServer: { env: { QUEUE_CONNECTION: 'sync' } },
      },
    }),
    'a folder below the root': laravelStudy({
      configuration: { packageRoot: '.' },
    }),
  }
  // Act
  const formats = Object.entries(variants).map(([name, variant]) => [
    name,
    studyFormatOfEvidence(variant.configuration, variant.observations),
    evidenceFormatOfStudy(variant),
    refusalOf(variant),
  ])
  // Assert
  assert.deepEqual(formats, [
    ['page stops only', 33, 8, 'accepted'],
    ['typed key by key', 33, 8, 'accepted'],
    ['a recorded stop', 33, 8, 'accepted'],
    ['variables for Vite and PHP', 33, 8, 'accepted'],
    ['a folder below the root', 33, 8, 'accepted'],
  ])
})

// Value: protects=a replay never shows a pause in PHP without the request it belongs to, or with one that another press sent; fails_when=a fact is missing, known by time alone, without the request's number, or names another operation than the stop's; no_claim=how the run finds the request
test('a pause in PHP names the request that PHP served after its own operation, or the study is refused', () => {
  // Arrange
  const sentence =
    "A format 33 server observation needs the page request that PHP served, read in PHP and sent after its stop's operation."
  const facts: ConfiguredObservation['apiRequest'][] = [
    undefined,
    { ...servedByPhp('POST', '/orders'), basis: 'time-window' } as never,
    servedByPhp('POST', '/orders', 1),
    {
      state: 'unattributed',
      reason: 'none',
      count: 0,
      basis: 'timing',
      sentence: 'Only the time ties the two together.',
    },
  ]
  // Act
  const refusals = facts.map((apiRequest) =>
    refusalOf(withPause(laravelStudy(), 1, { apiRequest })),
  )
  const { requestNumber: _number, ...unnumbered } = {
    requestNumber: undefined,
    ...servedByPhp('POST', '/orders'),
  }
  const withoutItsNumber = refusalOf(
    withPause(laravelStudy(), 1, { apiRequest: unnumbered }),
  )
  const onThePage = refusalOf(
    withPause(laravelStudy(), 0, {
      apiRequest: servedByPhp('POST', '/orders'),
    }),
  )
  // Assert
  assert.deepEqual(refusals, [sentence, sentence, sentence, sentence])
  assert.equal(
    withoutItsNumber,
    'An apiRequest says the number of its request in a study of format 33, and in no other one.',
  )
  assert.equal(onThePage, 'A browser observation has no apiRequest.')
})

// Value: protects=the replay's yellow line stands where PHP stood: each pause keeps the source of its own side, on the declared line; fails_when=a PHP pause carries a module's fields, a page pause carries PHP, or a PHP pause moves to another line as a module's may; no_claim=pauses of the page, whose place the debugger chooses
test('each pause keeps the source of its own side, and one in PHP stands on its declared line', () => {
  // Arrange
  const study = laravelStudy()
  const [page, store] = study.observations
  const sides =
    'In a study of format 33 every server observation pauses in PHP, and no browser observation does.'
  const place =
    'Configured observation source differs from its sealed definition.'
  const moduleInPhp = withPause(study, 1, { source: page!.source })
  const phpInPage = withPause(study, 0, { source: store!.source })
  const otherLine = withPause(study, 1, {
    source: { ...store!.source, line: 12 },
  })
  const otherColumn = withPause(study, 1, {
    source: { ...store!.source, column: 9 },
  })
  // Act
  const refusals = [moduleInPhp, phpInPage, otherLine, otherColumn].map(
    refusalOf,
  )
  // Assert
  assert.deepEqual(refusals, [sides, sides, place, place])
})

// Value: protects=a value the chat asked for by its type reads as PHP names it, an int or a class; fails_when=PHP's own names are refused because JavaScript has none like them, or an empty one passes; no_claim=the types a page's value has, which stay JavaScript's
test('a type of PHP is kept as PHP names it, and a type of the page as JavaScript does', () => {
  // Arrange
  const study = laravelStudy()
  const [, store] = study.observations
  const phpType = (type: string): ConfiguredStudy =>
    withPause(study, 1, {
      values: { ...store!.values, 'type:$request': type },
    })
  const pageType = laravelStudy({
    configuration: {
      inspections: [
        { path: 'form.data.title', mode: 'value', required: true },
        { path: 'form', mode: 'type', required: true },
      ],
    },
  })
  const pageTypeAs = (type: string): ConfiguredStudy =>
    withPause(pageType, 0, {
      values: { 'value:form.data.title': 'お茶の時間', 'type:form': type },
    })
  // Act
  const answers = [
    phpType('int'),
    phpType('App\\Http\\Requests\\OrderRequest'),
    phpType(''),
    pageTypeAs('object'),
    pageTypeAs('App\\Models\\Order'),
  ].map(refusalOf)
  // Assert
  assert.deepEqual(answers, [
    'accepted',
    'accepted',
    'Configured type inspection is not a captured type string.',
    'accepted',
    'Configured type inspection is not a captured type string.',
  ])
})

// Value: protects=a run that went on without a value or a stop, and one whose page requests were read, keep these facts in the replay; fails_when=format 33 refuses a fact that formats 26, 27 or 31 keep, or the replay claims a whole run; no_claim=how such a fact is worded
test('format 33 keeps the page requests, a page that had drawn nothing, and what a run went on without', () => {
  // Arrange
  const study = laravelStudy()
  const withFacts = withUndrawnPause(
    withPause(study, 0, { pageRequests: PAGE_REQUESTS } as never),
    1,
  )
  const partial: ConfiguredStudy = {
    ...withPause(study, 1, {
      values: { 'type:$request': 'App\\Http\\Requests\\OrderRequest' },
      unavailableValues: [
        { path: "value:$data['title']", reason: UNREAD_REASON },
      ],
    }),
    finalOutcome: 'partial',
  }
  const claimedWhole: ConfiguredStudy = {
    ...partial,
    finalOutcome: 'demonstrated',
  }
  // Act
  const answers = [withFacts, partial, claimedWhole].map(refusalOf)
  // Assert
  assert.deepEqual(answers, [
    'accepted',
    'accepted',
    'Configured completed study is missing required evidence.',
  ])
})

// Value: protects=what the learner typed as a secret stands nowhere in the saved replay, also where PHP received it and wrote it as its own value; the save takes format 33 by itself; fails_when=the secret stays in a PHP value or in the variables of its pause, or the mask moves the study to the format of a redaction; no_claim=what the live run hides before
test('a running Laravel run is saved in format 33 without the secret the learner typed, in the values of PHP too', () => {
  // Arrange
  const secret = 'moon-garden-7'
  const study = laravelStudy()
  const typed = JSON.parse(
    JSON.stringify(study).replaceAll("'お茶の時間'", `'${secret}'`),
  ) as ConfiguredStudy
  const stops = configuredStops(study.configuration)
  // Act
  const saved = projectCapturedStudy(
    {
      ...study,
      descriptor: study.descriptor,
      operation: study.operation,
      canonicalConfiguration: study.configuration,
      observations: typed.observations.map((observation, index) => ({
        baseObservation: observation,
        snapshotValues: observation.values,
        stopInspections: stops[index]!.inspections,
        explanations: [],
      })),
      captures: study.captures.flatMap((capture) =>
        capture.status === 'captured' ? [capture] : [],
      ),
      eventsSnapshot: [],
    },
    study.workspaceKey,
    { secrets: new Set([secret]) },
  )
  const [, store] = saved.observations
  // Assert
  assert.equal(JSON.stringify(typed).includes(secret), true)
  assert.equal(saved.version, 33)
  assert.deepEqual(store?.values, {
    "value:$data['title']": "'[masked]'",
    'type:$request': 'App\\Http\\Requests\\OrderRequest',
  })
  assert.equal(JSON.stringify(saved).includes(secret), false)
})

// Value: protects=no save of a running Laravel run is refused because a later pause holds more than the first one did; fails_when=the first read of the page's requests, or a pause before the page drew, moves the study to a format its next save may not take; no_claim=the other rules of a later checkpoint
test('a Laravel run saved at its first pause is saved again once later pauses hold the page requests', () => {
  // Arrange
  const whole = laravelStudy()
  const atFirstPause: ConfiguredStudy = {
    ...whole,
    terminal: false,
    state: 'paused',
    finalOutcome: 'pending-teardown',
    savedAt: '2026-09-20T00:00:03.000Z',
    operation: {
      ...whole.operation!,
      continuedPause: undefined,
      afterVerified: false,
    },
    operations: whole.operations!.map((record) =>
      record.index === 2
        ? { ...record, state: 'paused', effect: 'dispatched' }
        : record,
    ),
    observations: whole.observations.slice(0, 1),
    captures: whole.captures.slice(0, 2),
  }
  const later = withPause(whole, 1, {
    pageRequests: PAGE_REQUESTS,
  } as never)
  const undrawn = withUndrawnPause(later, 2)
  // Act
  const forward = (): void => {
    assertStudyCheckpoint(atFirstPause, later)
    assertStudyCheckpoint(atFirstPause, undrawn)
  }
  // Assert
  assert.equal(refusalOf(atFirstPause), 'accepted')
  assert.doesNotThrow(forward)
})
