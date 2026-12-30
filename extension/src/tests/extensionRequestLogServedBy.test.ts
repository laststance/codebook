import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'

import {
  ExtensionRequestLog,
  type LeavingRequest,
} from '../utils/extensionRequestLog'
import type { ServedRequestAnswer } from '../utils/servedRequestAnswerOf'
import { servedRequestFactSchema } from '../utils/servedRequestFact'

/** The wall time of the opening in every test, in milliseconds. */
const OPENING_MS = 1_000_000
const EXTENSION_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'

/** A request that leaves `afterMs` milliseconds after the opening; Chrome's own clock stands 999,500 s behind. */
function sent(
  requestId: string,
  url: string,
  afterMs: number,
  method = 'GET',
): LeavingRequest {
  return {
    requestId,
    type: 'Fetch',
    request: { url, method },
    wallTime: (OPENING_MS + afterMs) / 1_000,
    timestamp: 500 + afterMs / 1_000,
  }
}

/** The answer of a request `afterMs` milliseconds after the opening. */
function answeredAt(requestId: string, afterMs: number) {
  return {
    requestId,
    timestamp: 500 + afterMs / 1_000,
    response: { status: 200 },
  }
}

/** A log of a popup whose opening has begun. */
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

/** What a paused route says of its request. */
function answering(
  method: string,
  target: string,
  more: { origin?: string; asksFirst?: boolean; isAnswered?: boolean } = {},
): ServedRequestAnswer {
  return {
    kind: 'request',
    request: {
      method,
      path: target.replace(/\?.*$/, ''),
      hash: createHash('sha256').update(target).digest('hex'),
      origin: EXTENSION_ORIGIN,
      asksFirst: false,
      isAnswered: false,
      ...more,
    },
  }
}

/** Asks the log at a pause of the server on port 4230, `afterMs` milliseconds after the opening. */
function servedAt(
  log: ExtensionRequestLog,
  answer: ServedRequestAnswer,
  afterMs: number,
  settled = true,
) {
  const fact = log.servedBy({
    answer,
    port: 4230,
    extensionOrigin: EXTENSION_ORIGIN,
    pausedAtMs: OPENING_MS + afterMs,
    settled,
  })
  // What the log says can be saved.
  assert.deepEqual(servedRequestFactSchema.parse(fact), fact)
  return fact
}

// Value: protects=a learner at a paused route reads who asked, the popup or the worker, and in which operation; fails_when=the sender is taken from the request that happens to be open, such as a popup that asks for the list again and again; seam=the log that a run feeds; no_claim=what the server says of its request (servedRequestPreload.test.ts)
test('a paused route names the one request of its method and address, whatever else is open', () => {
  // Arrange
  const log = openedLog()
  log.noteOperation(1, OPENING_MS + 1_000)
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 1_010))
  log.start(
    'service-worker',
    'worker',
    sent('1', 'http://127.0.0.1:4230/links?from=menu', 1_020, 'POST'),
  )
  // Act
  const fact = servedAt(log, answering('POST', '/links?from=menu'), 1_030)
  // Assert
  assert.deepEqual(fact, {
    state: 'named',
    sentBy: 'service-worker',
    operation: 1,
    method: 'POST',
    path: '/links',
    sentence:
      'The server is answering POST /links, which the service worker sent.',
  })
})

// Value: protects=a request that an earlier operation sent, and that the server answers late, stays that operation's; fails_when=the fact takes the operation of the pause, and the stop pauses in the wrong one; seam=the log; no_claim=what a run does with the operation (extensionApiServer.test.ts)
test('a request of the opening keeps its operation when its route pauses after the first press', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 10))
  log.noteOperation(1, OPENING_MS + 1_000)
  // Act
  const fact = servedAt(log, answering('GET', '/links'), 1_500)
  // Assert
  assert.deepEqual(
    [fact.state, 'operation' in fact && fact.operation],
    ['named', 0],
  )
})

// Value: protects=of two equal requests the one without an answer is what the route works for; fails_when=the answered one is named, with its earlier operation, or none although one alone is left; seam=the log, whose answers carry Chrome's own clock; no_claim=an answer that Chrome tells late
test('of two equal requests the one without an answer at the pause is named', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 10))
  log.answered('popup', answeredAt('1', 40))
  log.finished('popup', answeredAt('1', 41))
  log.noteOperation(1, OPENING_MS + 1_000)
  log.start(
    'service-worker',
    'worker',
    sent('9', 'http://localhost:4230/links', 1_010),
  )
  // It is answered as well once the learner goes on.
  log.answered('worker', answeredAt('9', 9_000))
  // Act
  const fact = servedAt(log, answering('GET', '/links'), 1_020)
  // Assert
  assert.deepEqual(
    [
      fact.state,
      'sentBy' in fact && fact.sentBy,
      'operation' in fact && fact.operation,
    ],
    ['named', 'service-worker', 1],
  )
})

for (const { label, answeredMs } of [
  { label: 'both are open', answeredMs: undefined },
  { label: 'both are answered', answeredMs: 40 },
])
  // Value: protects=Codebook says that it cannot tell, where naming one would be a guess; fails_when=the first or the last of them is named; seam=the log; no_claim=nothing
  test(`of two equal requests none is named while ${label}`, () => {
    // Arrange
    const log = openedLog()
    log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 10))
    log.start('surface', 'popup', sent('2', 'http://localhost:4230/links', 20))
    if (answeredMs !== undefined) {
      log.answered('popup', answeredAt('1', answeredMs))
      log.answered('popup', answeredAt('2', answeredMs))
    }
    // Act
    const fact = servedAt(log, answering('GET', '/links'), 100)
    // Assert
    assert.deepEqual(fact, {
      state: 'cannot-tell',
      reason: 'several',
      method: 'GET',
      path: '/links',
      sentence:
        'The server is answering GET /links. The extension sent that more than once, so which of them it is cannot be told.',
    })
  })

// Value: protects=a request of a website, a terminal or another port is never told as the extension's; fails_when=the origin or the port is not compared, so an equal address of another program names the popup; seam=the log; no_claim=a program that writes the extension's own origin
test('a request that the extension did not send is told as not seen', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 10))
  log.start('surface', 'popup', sent('2', 'http://localhost:9999/health', 20))
  // Act
  const ofWebsite = servedAt(
    log,
    answering('GET', '/links', { origin: 'http://localhost:3000' }),
    50,
  )
  const ofOtherPort = servedAt(log, answering('GET', '/health'), 50)
  const ofOtherQuery = servedAt(log, answering('GET', '/links?page=2'), 50)
  // Assert
  assert.deepEqual(ofWebsite, {
    state: 'cannot-tell',
    reason: 'not-seen',
    method: 'GET',
    path: '/links',
    sentence:
      'The server is answering GET /links. The extension was not seen to send it.',
  })
  assert.deepEqual(
    [ofOtherPort, ofOtherQuery].map((fact) => 'reason' in fact && fact.reason),
    ['not-seen', 'not-seen'],
  )
})

// Value: protects=a part of the extension that did not say in time what it sent leaves the question open; fails_when=the request reads as not sent by the extension, which is untrue; seam=the log; no_claim=which part did not answer
test('a request is told as not observed while a part of the extension has not answered', () => {
  // Arrange
  const log = openedLog()
  // Act
  const fact = servedAt(log, answering('POST', '/links'), 50, false)
  // Assert
  assert.deepEqual(fact, {
    state: 'cannot-tell',
    reason: 'not-observed',
    method: 'POST',
    path: '/links',
    sentence:
      'The server is answering POST /links. A part of the extension did not say in time what it had sent, so who sent it cannot be told.',
  })
})

// Value: protects=a stop in shared middleware that pauses at the browser's own question says that the request is still to come; fails_when=the question is told as the request, so the learner waits for a second pause that they were told was the first; seam=the log; no_claim=when Chrome asks
test('the browser’s question before a request is told as that', () => {
  // Arrange
  const log = openedLog()
  log.start(
    'service-worker',
    'worker',
    sent('1', 'http://localhost:4230/links', 10, 'POST'),
  )
  // Act
  const fact = servedAt(
    log,
    answering('OPTIONS', '/links', { asksFirst: true }),
    20,
  )
  // Assert
  assert.deepEqual(fact, {
    state: 'cannot-tell',
    reason: 'browser-asks-first',
    method: 'OPTIONS',
    path: '/links',
    sentence:
      'The browser asks the server first whether a request to /links may be sent; the request itself has not come yet.',
  })
})

// Value: protects=code of the server that runs for nobody, and a server that said nothing, are told as that; fails_when=the only open request is named for them, or the extension is blamed for a silent server; seam=the log; no_claim=nothing
test('a pause outside a request and a pause without an answer name no request', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 10))
  // Act
  const ofTimer = servedAt(log, { kind: 'none' }, 20)
  const unread = servedAt(log, { kind: 'unknown' }, 20)
  // Assert
  assert.deepEqual(ofTimer, {
    state: 'cannot-tell',
    reason: 'outside-a-request',
    sentence:
      'This code of the server runs for no request that can be named, such as its start, a timer or work left over from a request.',
  })
  assert.deepEqual(unread, {
    state: 'cannot-tell',
    reason: 'not-observed',
    sentence:
      'The server did not say in time which request it is answering, so who sent it cannot be told.',
  })
})

// Value: protects=a value that nobody may read stays hidden in the name of the request, and the request is still found by its address; fails_when=the path is told as the server received it, or a masked path is what the two are compared by; seam=the log with a run's mask; no_claim=which values a run masks
test('a path that a mask changes stays masked, whether the request is named or not', () => {
  // Arrange
  const log = openedLog({
    maskers: [(text) => text.replaceAll('hunter2', '[masked]')],
  })
  log.start(
    'surface',
    'popup',
    sent('1', 'http://localhost:4230/invite/hunter2', 10),
  )
  // Act
  const named = servedAt(log, answering('GET', '/invite/hunter2'), 20)
  const unseen = servedAt(log, answering('GET', '/reset/hunter2'), 20)
  // Assert
  assert.deepEqual(
    [named.state, named.path, unseen.state, unseen.path],
    ['named', '/[masked]', 'cannot-tell', '/[masked]'],
  )
  assert.equal(JSON.stringify([named, unseen]).includes('hunter2'), false)
})

// Value: protects=an address with two slashes, which `${base}/` + '/links' makes in many extensions, pauses like any other; fails_when=the path is read as the name of a host: '//' alone throws, so the stop is lost as a pause of the learner's, and '//links' is told as '/'; seam=the log; no_claim=what the application answers there
test('an address that begins with two slashes is told as it was sent', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230//', 10))
  // Act
  const root = servedAt(log, answering('GET', '//'), 20)
  const unseen = servedAt(log, answering('GET', '//links'), 20)
  // Assert
  assert.deepEqual([root.state, root.path], ['named', '//'])
  assert.deepEqual([unseen.state, unseen.path], ['cannot-tell', '//links'])
})

// Value: protects=a stop in the callback of a kept database connection is not told as part of an older request while another one waits; fails_when=the server's word alone decides, so the learner reads that the list was asked for while the link is saved; seam=the log, with what a real process said in that case (Cycle 0214, review); no_claim=which of the waiting requests it is
test('a request that was answered already is not named while another request waits', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 10))
  log.answered('popup', answeredAt('1', 40))
  log.noteOperation(1, OPENING_MS + 1_000)
  log.start(
    'surface',
    'popup',
    sent('2', 'http://localhost:4230/links/save', 1_010, 'POST'),
  )
  // Act
  const fact = servedAt(
    log,
    answering('GET', '/links', { isAnswered: true }),
    1_030,
  )
  // Assert
  assert.deepEqual(fact, {
    state: 'cannot-tell',
    reason: 'answered-already',
    method: 'GET',
    path: '/links',
    sentence:
      'The server names GET /links, which it had answered already, while another request of the extension waits for its answer, so which one this code works for cannot be told.',
  })
})

// Value: protects=code behind the answer of a route is told as that, with who had asked; fails_when=it reads as still being answered, or names nobody; seam=the log; no_claim=nothing
test('code that runs on behind an answer names its request as answered', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 10))
  log.answered('popup', answeredAt('1', 40))
  // Act
  const fact = servedAt(
    log,
    answering('GET', '/links', { isAnswered: true }),
    60,
  )
  // Assert
  assert.equal(
    fact.sentence,
    'The server has answered GET /links, which the popup sent, and this code still runs for it.',
  )
})

// Value: protects=an address that ends with a question mark alone is known again; fails_when=the empty query is lost on the way, so the learner reads that the extension was not seen to send its own request; seam=the address as Chrome reports it and as Node receives it; no_claim=nothing
test('a request whose query is empty is named', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links?', 10))
  // Act
  const fact = servedAt(log, answering('GET', '/links?'), 20)
  // Assert
  assert.equal(
    fact.sentence,
    'The server is answering GET /links, which the popup sent.',
  )
})

// Value: protects=the learner reads which server was asked although its settings name this computer; fails_when=DB_HOST=localhost in a .env file hides the host of every request to the own server; seam=a mask as a run makes it of .env values; no_claim=the path, which the mask still guards
test('a value like localhost of the server’s settings does not hide the host of its own requests', () => {
  // Arrange
  const log = openedLog({
    maskers: [(text) => text.replaceAll('localhost', '[masked]')],
  })
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 10))
  // Act
  const { requests } = log.factAtPause(OPENING_MS + 20, true)
  // Assert
  assert.equal(requests[0]?.host, 'localhost:4230')
})

// Value: protects=a learner who reads for a minute at a stop is not told that the extension took a minute to send its request; fails_when=the time of a request counts the stops before it, or leaves out one that stood outside its operation; seam=the log, told of two stops and of one before the operation; no_claim=the run that tells it (ownedChromeExtensionRunServer.test.ts)
test('the time of a request leaves out the stops between its operation and it', () => {
  // Arrange
  const log = openedLog()
  log.noteStop(true, OPENING_MS + 100)
  log.noteStop(false, OPENING_MS + 900)
  log.noteOperation(1, OPENING_MS + 1_000)
  log.noteStop(true, OPENING_MS + 1_010)
  log.noteStop(true, OPENING_MS + 5_000)
  log.noteStop(false, OPENING_MS + 21_010)
  log.noteStop(true, OPENING_MS + 21_015)
  log.noteStop(false, OPENING_MS + 40_015)
  // Act
  log.start(
    'service-worker',
    'worker',
    sent('1', 'http://localhost:4230/links', 40_020, 'POST'),
  )
  // Assert
  assert.equal(
    log.factAtPause(OPENING_MS + 40_030, true).sentence,
    "Between operation 1's input and this pause, Codebook observed 1 request of the extension: the service worker sent POST localhost:4230/links (20 ms after the input, no answer yet).",
  )
})

// Value: protects=of two equal requests an answered one is not told as the one that still waits; fails_when=the server's word that its request is answered is not used to tell them apart, so code behind an old request names the new one; seam=the log, with the case of the outside check of Cycle 0214; no_claim=nothing
test('code behind an answered request does not name an equal one that still waits', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 10))
  log.answered('popup', answeredAt('1', 40))
  log.noteOperation(1, OPENING_MS + 1_000)
  log.start(
    'service-worker',
    'worker',
    sent('1', 'http://localhost:4230/links', 1_010),
  )
  // Act
  const fact = servedAt(
    log,
    answering('GET', '/links', { isAnswered: true }),
    1_500,
  )
  // Assert
  assert.deepEqual(
    [fact.state, 'reason' in fact && fact.reason],
    ['cannot-tell', 'answered-already'],
  )
})

// Value: protects=a pause is told with what had been sent by then; fails_when=a request that leaves while the pause is still being read counts as well, so the right one can no longer be told, or one of the future is named; seam=the log; no_claim=nothing
test('a request that leaves after the pause changes nothing about what the server answers', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 1_000))
  log.start(
    'service-worker',
    'worker',
    sent('1', 'http://localhost:4230/links', 1_550),
  )
  log.start('surface', 'popup', sent('2', 'http://localhost:4230/later', 1_560))
  // Act
  const facts = [
    servedAt(log, answering('GET', '/links'), 1_500),
    servedAt(log, answering('GET', '/later'), 1_500),
  ]
  // Assert
  assert.deepEqual(
    facts.map(({ sentence }) => sentence),
    [
      'The server is answering GET /links, which the popup sent.',
      'The server is answering GET /later. The extension was not seen to send it.',
    ],
  )
})

// Value: protects=a route that has written a part of its answer is not told as working for an equal request that came later; fails_when=the first line of an answer counts as its end, as the browser sees it and the server does not; seam=the log; no_claim=which of the two it is
test('of two equal requests none is named while the server still writes one of the answers', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('1', 'http://localhost:4230/links', 10))
  log.answered('popup', answeredAt('1', 40))
  log.start(
    'service-worker',
    'worker',
    sent('1', 'http://localhost:4230/links', 50),
  )
  // Act
  const whileWriting = servedAt(log, answering('GET', '/links'), 60)
  log.finished('popup', { requestId: '1', timestamp: 500.07 })
  const afterwards = servedAt(log, answering('GET', '/links'), 80)
  // Assert
  assert.deepEqual(
    [whileWriting.state, 'reason' in whileWriting && whileWriting.reason],
    ['cannot-tell', 'several'],
  )
  assert.equal(
    afterwards.sentence,
    'The server is answering GET /links, which the service worker sent.',
  )
})

// Value: protects=a request that a redirect sent on is still named after the extension sent more requests than Codebook keeps; fails_when=the newest one keeps the place of the request before it and is given up as the oldest; seam=the log at its limit; no_claim=nothing
test('a redirected request is kept as the newest one when the list is full', () => {
  // Arrange
  const log = openedLog()
  log.start('surface', 'popup', sent('first', 'http://localhost:4230/old', 1))
  for (let index = 1; index < 1_000; index++)
    log.start(
      'surface',
      'popup',
      sent(`${index}`, 'http://localhost:4230/other', 2),
    )
  // Act
  log.start('surface', 'popup', {
    ...sent('first', 'http://localhost:4230/links', 30),
    redirectResponse: { status: 302 },
  })
  const fact = servedAt(log, answering('GET', '/links'), 40)
  // Assert
  assert.equal(fact.state, 'named')
})
