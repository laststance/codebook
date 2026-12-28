import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ConfiguredObservation } from '../configuredStudySchemas'
import { laravelRepositoryConfigSchema } from '../repositoryConfigSchemas'
import type { RecordedEvent } from '../runtimeSupport/evidence'
import { PauseGate } from '../runtimeSupport/pauseGate'
import { failsOnReload, servesViteModules } from '../utils/adapterTraits'
import { declaresServedRequestStop } from '../utils/declaresServedRequestStop'
import { describeApiRequestSentence } from '../utils/describeApiRequestSentence'
import { phpStopNotReachedWords } from '../utils/handlerNotReachedWords'
import { pageValuesOfPhpStop } from '../utils/pageValuesOfPhpStop'
import { pausedIntervalBoundary } from '../utils/pausedIntervalBoundary'
import { projectUnpersistedObservation } from '../utils/projectUnpersistedObservation'
import { servedRequestFactOf } from '../utils/servedRequestFactOf'

import { createOperationsStudy } from './utils/createOperationsStudy'

const TITLE = {
  path: "$data['title']",
  mode: 'value' as const,
  required: true,
}

// Value: protects=a chat reads the value PHP writes, knows when it is cut, and never reads a value the learner typed; fails_when='2' and 2 read alike, a long text ends without a sign, or a typed secret stands in a value; no_claim=what PHP's own reader hides
test("a stop in PHP keeps PHP's own writing of each value, cut with a sign and without what the learner typed", () => {
  // Arrange
  const inspections = [
    TITLE,
    { ...TITLE, path: '$count' },
    { ...TITLE, path: '$body' },
    { ...TITLE, path: '$password' },
  ]
  const fact = (path: string, display: string) => ({
    path,
    mode: 'value' as const,
    display,
  })
  // Act
  const { values, unavailableValues } = pageValuesOfPhpStop(
    {
      facts: [
        fact("$data['title']", "'2'"),
        fact('$count', '2'),
        fact('$body', 'x'.repeat(2_000)),
        fact('$password', "'made-up-secret'"),
      ],
    },
    inspections,
    (text) => text.replaceAll('made-up-secret', '[masked]'),
  )
  // Assert
  assert.equal(values["value:$data['title']"], "'2'")
  assert.equal(values['value:$count'], '2')
  assert.equal(values['value:$body'], `${'x'.repeat(1_023)}…`)
  assert.equal(values['value:$password'], "'[masked]'")
  assert.deepEqual(unavailableValues, [])
})

// Value: protects=a value PHP had not set yet is told from one that could not be read, and an optional one is named too; fails_when=both read alike, so the chat does not know whether a later line helps; no_claim=PHP's own reasons
test('a missing value of a stop in PHP says whether PHP had not set it or Codebook could not read it', () => {
  // Arrange
  const inspections = [
    TITLE,
    { ...TITLE, path: '$order' },
    { path: '$old', mode: 'type' as const, required: false },
  ]
  // Act
  const { unavailableValues } = pageValuesOfPhpStop(
    {
      facts: [],
      factsNotSet: ["value:$data['title']"],
      unavailableReason: 'value:$order could not be read: PHP did not answer.',
    },
    inspections,
    (text) => text,
  )
  // Assert
  assert.deepEqual(unavailableValues, [
    {
      path: "value:$data['title']",
      reason:
        "Required inspection value:$data['title'] was not set at this stop.",
    },
    {
      path: 'value:$order',
      reason:
        'Required inspection value:$order could not be read at this stop. value:$order could not be read: PHP did not answer.',
    },
    {
      path: 'type:$old',
      reason: 'Inspection type:$old could not be read at this stop.',
    },
  ])
})

// Value: protects=the replay ends a PHP stop's paused time when PHP went on; fails_when=the stop reads as held to the end of the run, or a resume of the page ends it; no_claim=the film between the stops
test("a stop in PHP is held in the replay until PHP's own resume", () => {
  // Arrange
  const resumed = (
    type: string,
    participant: string,
    generation: number,
    elapsedMs: number,
  ): RecordedEvent => ({
    sequence: elapsedMs,
    type,
    elapsedMs,
    wallTime: '2026-12-28T00:00:00.000Z',
    detail: { participant, generation },
  })
  // Act
  const end = pausedIntervalBoundary(
    {
      elapsedMs: 100,
      participant: 'server',
      pause: { generation: 1, sessionId: 'php-session' },
    },
    [
      resumed('cdp.resumed', 'browser', 1, 150),
      resumed('php.resumed', 'server', 2, 160),
      resumed('php.resumed', 'server', 1, 200),
    ],
  )
  // Assert
  assert.equal(end?.elapsedMs, 200)
})

// Value: protects=the run continues exactly the pause PHP's debugger shows, by its own number; fails_when=the gate numbers PHP's pauses anew, so a continuation names another one; no_claim=PHP's numbering
test("a pause of PHP keeps the number PHP's debugger gave it", () => {
  // Arrange
  const gate = new PauseGate()
  const pause = { sessionId: 'php-session', threadId: 1, generation: 7 }
  // Act
  gate.adopt(pause)
  const taken = [
    gate.reserve({ ...pause, generation: 1 }),
    gate.reserve(pause),
    gate.reserve(pause),
  ]
  // Assert
  assert.deepEqual(taken, [false, true, false])
})

// Value: protects=each rule of Vite's modules holds for a Laravel page, and a form of Laravel may load a document; fails_when=an adapter falls on the wrong side; no_claim=what each step does
test("a Laravel page takes Vite's modules and may load a new document", () => {
  // Arrange
  const adapters = [
    'vite-dev',
    'laravel-dev',
    'next-dev-webpack',
    'expo-web-dev',
  ] as const
  // Act
  const traits = adapters.map((name) => [
    servesViteModules(name),
    failsOnReload(name),
  ])
  // Assert
  assert.deepEqual(traits, [
    [true, true],
    [true, false],
    [false, false],
    [false, false],
  ])
})

// Value: protects=only a run with a stop in PHP or in the Vite process holds the page's requests for a moment; fails_when=a page-only run stamps requests, or a PHP stop has none to be matched by; no_claim=the study's format
test('the requests of a Laravel page are stamped only for a stop in PHP', () => {
  // Arrange
  const stop = (participant: 'browser' | 'server') => ({
    participant,
    source: {
      path:
        participant === 'server' ? 'app/Order.php' : 'resources/js/form.tsx',
      hash: 'a'.repeat(64),
      line: 3,
      column: 1,
    },
    inspections: [
      participant === 'server'
        ? TITLE
        : { path: 'title', mode: 'value', required: true },
    ],
    afterOperation: 1,
  })
  const declared = (participant: 'browser' | 'server') =>
    laravelRepositoryConfigSchema.parse({
      version: 3,
      adapter: 'laravel-dev',
      book: { bookId: 'orders', revision: 1, nodeId: 'save', anchorIndex: 0 },
      ...stop(participant),
      before: [{ kind: 'visible', selector: 'form' }],
      after: [{ kind: 'visible', selector: 'article' }],
      operations: [{ kind: 'click', title: 'Save', selector: '#save' }],
    })
  // Act
  const stamped = [
    declaresServedRequestStop(declared('server')),
    declaresServedRequestStop(declared('browser')),
    declaresServedRequestStop(createOperationsStudy().configuration),
  ]
  // Assert
  assert.deepEqual(stamped, [true, false, false])
})

// Value: protects=a sentence that is worded again because the learner's secret stood in the path still speaks of PHP; fails_when=the replay says that the Vite dev server served the request, or the request loses its number; no_claim=the masking of the path
test('the sentence of a request that PHP served is worded for PHP also when its path is hidden later', () => {
  // Arrange
  const fact = {
    state: 'attributed',
    method: 'POST',
    path: '/reset/made-up-secret',
    operation: 1,
    basis: 'server-request',
    requestNumber: 2,
  } as const
  const [browserPause] = createOperationsStudy().observations
  assert.ok(browserPause)
  const { text, hash, line } = browserPause.source
  const observation: ConfiguredObservation = {
    ...browserPause,
    source: { text, hash, line, column: 1, language: 'php' },
    apiRequest: {
      ...fact,
      sentence: describeApiRequestSentence({
        ...fact,
        title: 'Save',
        server: 'php',
        placeAmongAlike: 2,
      }),
    },
  }
  // Act
  const projected = projectUnpersistedObservation(
    observation,
    [],
    new Set(['made-up-secret']),
    'Save',
  )
  // Assert
  assert.deepEqual(projected.apiRequest, {
    ...fact,
    path: '/[masked]',
    sentence:
      'This PHP code ran for the page\'s POST /[masked], sent after operation 1 "Save"; Codebook read the request inside PHP before the application began.',
  })
})

// Value: protects=a pause of a page that polls says which of its alike requests PHP served, in words a learner reads, and never claims so for paths that are hidden; fails_when=the place is missing, is written wrong, or counts requests that only look alike because their paths are hidden; no_claim=how the run counts them
test('one of several alike requests is told by its place, and one with a hidden path is not', () => {
  // Arrange
  const poll = { method: 'GET', url: new URL('http://localhost:52011/orders') }
  const wordsOf = (placeAmongAlike?: number, learnerSecrets: string[] = []) =>
    servedRequestFactOf(poll, {
      operation: 2,
      title: 'Save',
      maskers: [],
      learnerSecrets,
      server: 'php',
      requestNumber: 30,
      placeAmongAlike,
    }).sentence.split(' sent')[0]
  // Act
  const sentences = [undefined, 1, 2, 3, 4, 11, 21, 22, 23].map((place) =>
    wordsOf(place),
  )
  const hidden = wordsOf(2, ['orders'])
  // Assert
  assert.deepEqual(sentences, [
    "This PHP code ran for the page's GET /orders,",
    'This PHP code ran for the first GET /orders that the page',
    'This PHP code ran for the second GET /orders that the page',
    'This PHP code ran for the third GET /orders that the page',
    'This PHP code ran for the 4th GET /orders that the page',
    'This PHP code ran for the 11th GET /orders that the page',
    'This PHP code ran for the 21st GET /orders that the page',
    'This PHP code ran for the 22nd GET /orders that the page',
    'This PHP code ran for the 23rd GET /orders that the page',
  ])
  assert.equal(hidden, "This PHP code ran for the page's GET /[masked],")
})

// Value: protects=a line that no request ran, and one that requests without a report of the browser ran, read differently; fails_when=the counts or their words are lost; no_claim=why the line did not run
test('a stop in PHP that was not reached says who ran its line', () => {
  // Arrange / Act
  const [nobody, untold, earlier] = [
    {},
    { 'unknown-request': 3 },
    { 'before-operation': 2, 'after-retired': 1 },
  ].map((hits) =>
    phpStopNotReachedWords({ hits, isClaimed: false }, 'app/Order.php'),
  )
  const inTemplate = phpStopNotReachedWords(
    { hits: {}, isClaimed: false },
    'resources/views/order.blade.php',
  )
  // Assert
  assert.equal(
    nobody,
    'Codebook saw no request that the page sent after this operation run the line. Codebook follows only the requests that the page itself sends: one from a worker of the page, another tab or another program runs the line without a pause. A queued job runs in the request only with phpServer: { env: { QUEUE_CONNECTION: "sync" } }; a line behind a check that failed (validation, sign-in, a policy) does not run at all.',
  )
  assert.match(
    untold ?? '',
    /run the line, but 3 requests of the page ran it for which Codebook did not learn when the page had sent them\. /,
  )
  assert.match(
    earlier ?? '',
    /run the line, but 2 requests from before this operation ran it\. /,
  )
  assert.equal(
    inTemplate,
    `${nobody} In a Blade file PHP runs only the component that the file holds (Livewire, Volt) and the settings of a Folio page as they stand there: the PHP of an ordinary template runs from a compiled copy, and a line of it pauses nothing.`,
  )
})
