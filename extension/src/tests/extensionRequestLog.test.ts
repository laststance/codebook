import assert from 'node:assert/strict'
import { test } from 'node:test'

import { describeExtensionRequests } from '../utils/describeExtensionRequests'
import {
  ExtensionRequestLog,
  type LeavingRequest,
} from '../utils/extensionRequestLog'
import { extensionRequestsFactSchema } from '../utils/extensionRequestsFact'
import { redactSecretText } from '../utils/redactSecretText'

/** The wall time of the opening in every test, in milliseconds. */
const OPENING_MS = 1_000_000

/** A request that leaves `afterMs` milliseconds after the opening; Chrome's own clock stands at the same distance. */
function sent(
  requestId: string,
  url: string,
  afterMs: number,
  more: Partial<LeavingRequest> & { method?: string } = {},
): LeavingRequest {
  const { method = 'GET', ...event } = more
  return {
    requestId,
    type: 'Fetch',
    request: { url, method },
    wallTime: (OPENING_MS + afterMs) / 1_000,
    timestamp: 500 + afterMs / 1_000,
    ...event,
  }
}

function openedLog(
  options: Partial<ConstructorParameters<typeof ExtensionRequestLog>[0]> = {},
): ExtensionRequestLog {
  const log = new ExtensionRequestLog({
    surface: 'popup',
    maskers: [],
    ...options,
  })
  log.noteOperation(0, OPENING_MS)
  return log
}

// protects=a learner reads who sent what in the opening and in each operation, a request of this computer with its path and any other by its host alone; fails_when=the worker's request reads as the popup's, a request lands in another operation, or a path of another site is kept; no_claim=that Chrome tells the requests in time (chromeExtensionRealChrome.test.ts)
test('requests of the popup and the service worker are told by sender, place and operation', () => {
  // Arrange
  const log = openedLog()

  // Act
  log.start(
    'surface',
    'popup',
    sent('1', 'http://127.0.0.1:4230/links?q=1', 12),
  )
  log.answered('popup', {
    requestId: '1',
    timestamp: 500.03,
    response: { status: 200 },
  })
  log.noteOperation(1, OPENING_MS + 1_000)
  log.start(
    'service-worker',
    'worker',
    sent('1', 'https://api.example.com/v1/links?token=abc', 1_040, {
      method: 'POST',
    }),
  )
  const facts = log.factsOfOperations(true)

  // Assert
  assert.deepEqual(facts, [
    {
      operation: 0,
      requests: [
        {
          sentBy: 'surface',
          method: 'GET',
          host: '127.0.0.1:4230',
          path: '/links',
          type: 'fetch',
          sentAfterMs: 12,
          state: 'answered',
          status: 200,
        },
      ],
      omitted: 0,
      resources: 0,
      settled: true,
      sentence:
        'Before any operation, Codebook observed 1 request of the extension: the popup sent GET 127.0.0.1:4230/links (12 ms after the start of the opening, status 200 received).',
    },
    {
      operation: 1,
      requests: [
        {
          sentBy: 'service-worker',
          method: 'POST',
          host: 'api.example.com',
          type: 'fetch',
          sentAfterMs: 40,
          state: 'unanswered',
        },
      ],
      omitted: 0,
      resources: 0,
      settled: true,
      sentence:
        'In operation 1, Codebook observed 1 request of the extension: the service worker sent POST to api.example.com (40 ms after the input, no answer yet).',
    },
  ])
  for (const fact of facts)
    assert.deepEqual(extensionRequestsFactSchema.parse(fact), fact)
})

// protects=a stop tells what had left and what had come back by then, not what came later; fails_when=a request sent after the stop is listed, or an answer that came after it reads as there; no_claim=the time a run gives a pause
test('a pause lists the requests sent before it, each as far as it had come then', () => {
  // Arrange
  const log = openedLog()
  log.noteOperation(1, OPENING_MS + 1_000)
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/a', 1_010))
  log.answered('popup', {
    requestId: '1',
    timestamp: 501.02,
    response: { status: 204 },
  })
  log.start('surface', 'popup', sent('2', 'http://localhost:4230/b', 1_030))
  log.answered('popup', {
    requestId: '2',
    timestamp: 501.09,
    response: { status: 200 },
  })
  log.start('surface', 'popup', sent('3', 'http://localhost:4230/c', 1_080))

  // Act
  const atPause = log.factAtPause(OPENING_MS + 1_050, true)
  const whole = log.factsOfOperations(true)

  // Assert
  assert.equal(
    atPause.sentence,
    "Between operation 1's input and this pause, Codebook observed 2 requests of the extension: the popup sent GET localhost:4230/a (10 ms after the input, status 204 received); the popup sent GET localhost:4230/b (30 ms after the input, no answer yet).",
  )
  assert.deepEqual(
    whole[0]?.requests.map(({ path, state }) => [path, state]),
    [
      ['/a', 'answered'],
      ['/b', 'answered'],
      ['/c', 'unanswered'],
    ],
  )
})

// protects=a stop without a request says so and claims no more than what was observed; fails_when=it reads as if none was sent, or a list that could miss one reads as whole; no_claim=when a session answers late (extensionRequestWatch.test.ts)
test('a pause without a request, or with a part that did not answer, says what was not seen', () => {
  // Arrange
  const log = openedLog({ surface: 'page' })

  // Act
  const opening = log.factAtPause(OPENING_MS + 20, true)
  log.noteOperation(1, OPENING_MS + 1_000)
  const inOperation = log.factAtPause(OPENING_MS + 1_020, false)

  // Assert
  assert.equal(
    opening.sentence,
    'No request of the extension was observed between the start of the opening and this pause.',
  )
  assert.equal(
    inOperation.sentence,
    "No request of the extension was observed between operation 1's input and this pause. A part of the extension did not answer in time, so this list may be incomplete.",
  )
  assert.deepEqual(log.factsOfOperations(true), [])
})

// protects=a run that sends very many requests keeps the first eight of an operation and counts the rest; fails_when=the list grows without end or the count is wrong at a pause; no_claim=which requests matter to a learner
test('the ninth request of an operation is counted, and a pause before the eighth counts none', () => {
  // Arrange
  const log = openedLog()
  for (let index = 1; index <= 11; index += 1)
    log.start(
      'surface',
      'popup',
      sent(String(index), `http://localhost:4230/${index}`, index * 10),
    )

  // Act
  const [whole] = log.factsOfOperations(true)
  const early = log.factAtPause(OPENING_MS + 35, true)

  // Assert
  assert.equal(whole?.requests.length, 8)
  assert.equal(whole?.omitted, 3)
  assert.match(whole?.sentence ?? '', / 3 more requests are not listed\.$/)
  assert.equal(early.requests.length, 3)
  assert.equal(early.omitted, 0)
})

// protects=a redirect reads as an answered request and a new one, and a failed request as failed; fails_when=the first of the two stays open or the second is lost; no_claim=the words of a cancelled one
test('a redirect answers the first request and starts a second, and a lost connection fails', () => {
  // Arrange
  const log = openedLog()

  // Act
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/old', 10))
  log.start(
    'surface',
    'popup',
    sent('1', 'http://localhost:4230/new', 20, {
      redirectResponse: { status: 302 },
    }),
  )
  log.failed('popup', { requestId: '1', timestamp: 500.03 })
  const [fact] = log.factsOfOperations(true)

  // Assert
  assert.deepEqual(
    fact?.requests.map(({ path, state, status }) => [path, state, status]),
    [
      ['/old', 'answered', 302],
      ['/new', 'failed', undefined],
    ],
  )
})

// protects=nothing private stands in a request that is shown and saved: no typed secret, no credential shape, no query, and nothing of what stays inside the extension; fails_when=a path or a host with such a text is kept, or a file of the extension reads as a request; no_claim=that the run gives its masks (chromeExtensionRequests.test.ts)
test('a path or host with a secret is masked whole, and files of the extension are no requests', () => {
  // Arrange
  const log = openedLog({
    maskers: [
      redactSecretText,
      (text) => text.replaceAll('tulip-lantern', '[masked]'),
    ],
  })

  // Act
  log.start(
    'surface',
    'popup',
    sent('1', 'http://localhost:4230/user/tulip-lantern', 10),
  )
  log.start('surface', 'popup', sent('2', 'https://tulip-lantern.example/', 20))
  log.start(
    'surface',
    'popup',
    sent('3', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/a.json', 30),
  )
  const [fact] = log.factsOfOperations(true)

  // Assert
  assert.deepEqual(
    fact?.requests.map(({ host, path }) => [host, path]),
    [
      ['localhost:4230', '/[masked]'],
      ['[masked]', undefined],
    ],
  )
  assert.equal(JSON.stringify(fact).includes('tulip-lantern'), false)
})

// protects=a learner never reads that nothing was sent while something was: what code sends is listed whatever function it uses, and what a page loads by itself is counted; fails_when=a beacon, an event stream or a picture leaves the list silent, or the browser's own question before a request counts; no_claim=that Chrome gives these types
test('beacons and event streams are listed, and pictures, styles and scripts are only counted', () => {
  // Arrange
  const log = openedLog()

  // Act
  for (const [index, type] of (
    [
      'Ping',
      'EventSource',
      'Preflight',
      'Image',
      'Stylesheet',
      'Script',
    ] as const
  ).entries())
    log.start(
      'surface',
      'popup',
      sent(type, `http://localhost:4230/${type}`, 10 + index, { type }),
    )
  const [whole] = log.factsOfOperations(true)
  const early = log.factAtPause(OPENING_MS + 13, true)

  // Assert
  assert.equal(
    whole?.sentence,
    'Before any operation, Codebook observed 2 requests of the extension: the popup sent GET localhost:4230/Ping (10 ms after the start of the opening, no answer yet); the popup sent GET localhost:4230/EventSource (11 ms after the start of the opening, no answer yet). 3 requests for pictures, styles, fonts or scripts are only counted.',
  )
  assert.equal(early.resources, 1)
  assert.deepEqual(extensionRequestsFactSchema.parse(whole), whole)
})

// protects=a popup that only loaded a picture does not read as one that sent nothing; fails_when=the sentence says that no request was observed at all; no_claim=what such a request can carry
test('a pause behind a loaded picture alone says that no request of the code was observed', () => {
  // Arrange
  const log = openedLog()
  log.start(
    'surface',
    'popup',
    sent('1', 'http://localhost:4230/logo.png', 10, { type: 'Image' }),
  )

  // Act
  const fact = log.factAtPause(OPENING_MS + 20, true)

  // Assert
  assert.equal(
    fact.sentence,
    "No request of the extension's code was observed between the start of the opening and this pause. 1 request for pictures, styles, fonts or scripts is only counted.",
  )
})

// protects=the run waits for an answer that code can wait for, and for no other; fails_when=an answered request or a beacon keeps the opening open, or an open one does not; no_claim=how long the run waits (chromeExtensionOpening.test.ts)
test('an operation waits for its open request until the whole answer is there, and never for a beacon', () => {
  // Arrange
  const log = openedLog()
  log.start(
    'surface',
    'popup',
    sent('1', 'http://localhost:4230/seen', 10, { type: 'Ping' }),
  )

  // Act
  const besideBeacon = log.hasUnanswered(0)
  log.start('surface', 'popup', sent('2', 'http://localhost:4230/a', 20))
  const whileOpen = log.hasUnanswered(0)
  log.answered('popup', {
    requestId: '2',
    timestamp: 500.03,
    response: { status: 200 },
  })
  const whileBodyComes = log.hasUnanswered(0)
  const afterTwoSeconds = log.hasUnanswered(0, Date.now() + 2_000)
  log.finished('popup', { requestId: '2', timestamp: 500.04 })

  // Assert
  assert.deepEqual(
    [besideBeacon, whileOpen, whileBodyComes, afterTwoSeconds],
    [false, true, true, false],
  )
  assert.equal(log.hasUnanswered(0), false)
})

// Value: protects=a server that stands at a stop between its first line and its body: the time a learner reads there is not taken for the body's, so the run still waits for the answer once they go on; fails_when=the result is read before the resumed route has answered; seam=the clock is the caller's; no_claim=a real server
test('the time at a stop does not use up the wait for the rest of an answer', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/a', 20))
  log.answered('popup', {
    requestId: '1',
    timestamp: 500.03,
    response: { status: 200 },
  })
  const answeredAtMs = Date.now()

  // Act
  log.noteStop(true, answeredAtMs + 100)
  log.noteStop(false, answeredAtMs + 6_100)
  const rightAfterTheStop = log.hasUnanswered(0, answeredAtMs + 6_200)
  const twoSecondsLater = log.hasUnanswered(0, answeredAtMs + 8_200)

  // Assert
  assert.deepEqual([rightAfterTheStop, twoSecondsLater], [true, false])
})

// protects=an extension that starts with many requests is followed to the answer of the last one; fails_when=a request behind the listed ones is forgotten, so the opening ends before its answer; no_claim=how many a popup sends
test('an operation waits for a request that is only counted too', () => {
  // Arrange
  const log = openedLog()
  for (let index = 1; index <= 9; index += 1)
    log.start(
      'surface',
      'popup',
      sent(String(index), `http://localhost:4230/${index}`, index),
    )
  const answer = (requestId: string): void => {
    log.answered('popup', {
      requestId,
      timestamp: 500.03,
      response: { status: 200 },
    })
    log.finished('popup', { requestId, timestamp: 500.04 })
  }
  for (let index = 1; index <= 8; index += 1) answer(String(index))

  // Act
  const beforeLast = log.hasUnanswered(0)
  answer('9')

  // Assert
  assert.deepEqual([beforeLast, log.hasUnanswered(0)], [true, false])
})

// protects=an address that a learner typed as a secret stands in no request, in whichever spelling the browser writes it; fails_when=the host is kept because its letters differ from the typed ones; no_claim=a secret that the extension takes apart itself
test('a host that belongs to a typed address is masked, whatever its spelling', () => {
  // Arrange
  const log = openedLog({
    typedSecrets: () => [
      ' https://Hooks.Example/T0/B1 ',
      'https://büro.example/a',
    ],
  })

  // Act
  for (const address of [
    'https://hooks.example/other',
    'https://xn--bro-hoa.example/b',
    'https://api.example/c',
  ])
    log.start('surface', 'popup', sent(address, address, 10))
  const [fact] = log.factsOfOperations(true)

  // Assert
  assert.deepEqual(
    fact?.requests.map(({ host }) => host),
    ['[masked]', '[masked]', 'api.example'],
  )
})

// protects=a list never denies requests that were observed; fails_when=a fact that lists none but left some out says that none was observed; no_claim=when a log lists none of them
test('a list without a request that left some out does not say that none was observed', () => {
  // Arrange
  const fact = {
    operation: 0,
    requests: [],
    omitted: 2,
    resources: 0,
    settled: true,
  }

  // Act
  const sentence = describeExtensionRequests({
    ...fact,
    surface: 'popup',
    until: 'end',
  })

  // Assert
  assert.equal(
    sentence,
    'No request of the extension is listed before any operation. 2 more requests are not listed.',
  )
})

// protects=an extension that listens to an event stream comes to its result; fails_when=a stream, whose answer has no end, is waited for like an ordinary answer; no_claim=a fetch that reads a stream, which costs the wait its bound
test('an operation does not wait for the end of an event stream', () => {
  // Arrange
  const log = openedLog()
  log.start(
    'surface',
    'popup',
    sent('1', 'http://localhost:4230/news', 10, { type: 'EventSource' }),
  )

  // Act
  const beforeItsStart = log.hasUnanswered(0)
  log.answered('popup', {
    requestId: '1',
    timestamp: 500.03,
    response: { status: 200 },
  })

  // Assert
  assert.deepEqual([beforeItsStart, log.hasUnanswered(0)], [true, false])
})

// protects=an operation whose service worker went away is over; fails_when=the answer that the worker waited for is still waited for, so each such press costs the bound of the wait; no_claim=when Chrome ends a worker
test('an operation does not wait for a part of the extension that is gone', () => {
  // Arrange
  const log = openedLog()
  log.start(
    'service-worker',
    'worker',
    sent('1', 'http://localhost:4230/a', 10),
  )
  log.start(
    'service-worker',
    'worker-2',
    sent('1', 'http://localhost:4230/b', 20),
  )

  // Act
  log.gone('worker')
  const whileOneIsLeft = log.hasUnanswered(0)
  log.gone('worker-2')

  // Assert
  assert.deepEqual([whileOneIsLeft, log.hasUnanswered(0)], [true, false])
})
