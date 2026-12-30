import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ExtensionRequestWatch } from '../runtimeSupport/extensionRequestWatch'
import { ExtensionRequestLog } from '../utils/extensionRequestLog'

import { fakeExtensionSurface } from './utils/fakeExtensionSurface'

const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'

/** Starts a watch over a browser connection on which the named session never confirms anything. */
async function startWatch(
  silentSession?: string,
  answers: Parameters<typeof fakeExtensionSurface>[0] = {},
) {
  const surface = fakeExtensionSurface({
    'Network.enable': (_params, sent) => {
      if (silentSession && sent.at(-1)?.sessionId === silentSession)
        throw new Error('The session did not answer.')
      return {}
    },
    'Target.attachToBrowserTarget': () => ({ sessionId: 'documents' }),
    ...answers,
  })
  const log = new ExtensionRequestLog({ surface: 'popup', maskers: [] })
  const watch = new ExtensionRequestWatch({
    cdp: surface.connection,
    extensionId: EXTENSION_ID,
    surfaceSessionId: 'popup',
    log,
  })
  await watch.start()
  log.noteOperation(0, 1_000_000)
  return { surface, log, watch }
}

function requestOf(url: string) {
  return {
    requestId: '1',
    type: 'Fetch',
    request: { url, method: 'GET' },
    wallTime: 1_000.01,
    timestamp: 5,
  }
}

function workerOf(extensionId: string, sessionId: string) {
  return {
    sessionId,
    waitingForDebugger: false,
    targetInfo: {
      targetId: sessionId,
      type: 'service_worker',
      url: `chrome-extension://${extensionId}/worker.js`,
    },
  }
}

// protects=the requests of the popup and of a worker that starts later are both heard, and those of anything else are not; fails_when=the worker's are missed or read as the popup's, or another extension's are listed; no_claim=that Chrome holds the worker until its events are switched on (chromeExtensionRealChrome.test.ts)
test('the popup and each worker of the extension are heard, another extension is not', async () => {
  // Arrange
  const { surface, log } = await startWatch()

  // Act
  surface.emit('Target.attachedToTarget', workerOf(EXTENSION_ID, 'worker'))
  surface.emit(
    'Target.attachedToTarget',
    workerOf('ponmlkjihgfedcbaponmlkjihgfedcba', 'other'),
  )
  surface.emit(
    'Network.requestWillBeSent',
    requestOf('http://localhost:4230/popup'),
    'popup',
  )
  surface.emit(
    'Network.requestWillBeSent',
    requestOf('http://localhost:4230/worker'),
    'worker',
  )
  surface.emit(
    'Network.requestWillBeSent',
    requestOf('http://localhost:4230/other'),
    'other',
  )
  const [fact] = log.factsOfOperations(true)

  // Assert
  assert.deepEqual(
    fact?.requests.map(({ sentBy, path }) => [sentBy, path]),
    [
      ['surface', '/popup'],
      ['service-worker', '/worker'],
    ],
  )
  // The debugger alone decides when a worker runs.
  assert.deepEqual(
    surface.sent.find(
      ({ method, sessionId }) =>
        method === 'Target.setAutoAttach' && sessionId === undefined,
    )?.params,
    {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: [{ type: 'service_worker' }],
    },
  )
})

// protects=a request that a page hands to its own worker, or the extension to its offscreen document, is told with its sender; fails_when=the list reads as complete without them, or a website's worker counts as the extension's; no_claim=that Chrome lists an offscreen document so (chromeExtensionRealChrome.test.ts)
test('the offscreen document and the workers of a document are heard as parts of the extension', async () => {
  // Arrange
  const { surface, log } = await startWatch()
  const attach = (
    sessionId: string,
    type: string,
    url: string,
    parentSessionId?: string,
  ): void =>
    surface.emit(
      'Target.attachedToTarget',
      { sessionId, targetInfo: { targetId: sessionId, type, url } },
      parentSessionId,
    )

  // Act
  attach(
    'offscreen',
    'background_page',
    `chrome-extension://${EXTENSION_ID}/offscreen.html`,
    'documents',
  )
  attach('popup-worker', 'worker', 'blob:made-up', 'popup')
  attach('offscreen-worker', 'worker', 'blob:made-up', 'offscreen')
  attach('site-worker', 'worker', 'https://site.example/w.js', 'site')
  for (const sessionId of [
    'offscreen',
    'popup-worker',
    'offscreen-worker',
    'site-worker',
  ])
    surface.emit(
      'Network.requestWillBeSent',
      requestOf(`http://localhost:4230/${sessionId}`),
      sessionId,
    )
  const [fact] = log.factsOfOperations(true)

  // Assert
  assert.deepEqual(
    fact?.requests.map(({ sentBy, path }) => [sentBy, path]),
    [
      ['offscreen-document', '/offscreen'],
      ['surface', '/popup-worker'],
      ['offscreen-document', '/offscreen-worker'],
    ],
  )
  assert.match(
    fact?.sentence ?? '',
    /the offscreen document sent GET localhost:4230\/offscreen /,
  )
})

// protects=what an offscreen document asks in its first statement is heard: Chrome tells the document before it has an address, and its own first request says whose it is; fails_when=the document is taken up only once it is listed with its address, or one of another extension is taken for this one's; no_claim=that Chrome tells it so (chromeExtensionOpeningRealChrome.test.ts)
test('a document without an address is heard from its first request on, once that names the extension', async () => {
  // Arrange
  const { surface, log } = await startWatch()

  // Act
  for (const [sessionId, extensionId] of [
    ['own', EXTENSION_ID],
    ['foreign', 'ponmlkjihgfedcbaponmlkjihgfedcba'],
  ] as const) {
    const documentURL = `chrome-extension://${extensionId}/offscreen.html`
    surface.emit(
      'Target.attachedToTarget',
      {
        sessionId,
        waitingForDebugger: true,
        targetInfo: { targetId: sessionId, type: 'other', url: '' },
      },
      'documents',
    )
    for (const address of [documentURL, `http://localhost:4230/${sessionId}`])
      surface.emit(
        'Network.requestWillBeSent',
        { ...requestOf(address), documentURL },
        sessionId,
      )
  }
  const [fact] = log.factsOfOperations(true)
  await new Promise((resolve) => setImmediate(resolve))

  // Assert
  assert.deepEqual(
    fact?.requests.map(({ sentBy, path }) => [sentBy, path]),
    [['offscreen-document', '/own']],
  )
  // Each was held until its events were switched on, and runs then, also the one of another extension.
  for (const session of ['own', 'foreign'])
    assert.deepEqual(
      surface.sent
        .filter(({ sessionId }) => sessionId === session)
        .map(({ method }) => method)
        .filter((method) => method !== 'Target.setAutoAttach'),
      ['Network.enable', 'Runtime.runIfWaitingForDebugger'],
    )
})

// protects=an extension that talks to its server through a WebSocket reads as one that sends; fails_when=the opening of the socket is missed because Chrome tells it by other events, or one that never opened reads as answered; no_claim=what goes through the socket
test('the opening of a WebSocket is a request, with its answer or its failure', async () => {
  // Arrange
  const { surface, log } = await startWatch()

  // Act
  for (const requestId of ['open', 'refused']) {
    surface.emit(
      'Network.webSocketCreated',
      { requestId, url: `ws://localhost:4230/${requestId}?room=1` },
      'popup',
    )
    surface.emit(
      'Network.webSocketWillSendHandshakeRequest',
      { requestId, wallTime: 1_000.01, timestamp: 5 },
      'popup',
    )
  }
  surface.emit(
    'Network.webSocketHandshakeResponseReceived',
    { requestId: 'open', timestamp: 5.01, response: { status: 101 } },
    'popup',
  )
  for (const requestId of ['open', 'refused'])
    surface.emit(
      'Network.webSocketClosed',
      { requestId, timestamp: 5.02 },
      'popup',
    )
  const [fact] = log.factsOfOperations(true)

  // Assert
  assert.equal(
    fact?.sentence,
    'Before any operation, Codebook observed 2 requests of the extension: the popup asked localhost:4230/open for a WebSocket (10 ms after the start of the opening, status 101 received); the popup asked localhost:4230/refused for a WebSocket (10 ms after the start of the opening, failed or cancelled).',
  )
})

// protects=a list that can miss a request says so; fails_when=a worker that does not answer leaves the list settled, or a worker that ended keeps every later list unsettled; no_claim=how long an answer may take
test('a worker that does not answer makes the list unsettled until it has ended', async () => {
  // Arrange
  const { surface, watch } = await startWatch('worker')

  // Act
  const before = await watch.settle()
  surface.emit('Target.attachedToTarget', workerOf(EXTENSION_ID, 'worker'))
  const during = await watch.settle()
  surface.emit('Target.detachedFromTarget', { sessionId: 'worker' })
  const after = await watch.settle()

  // Assert
  assert.deepEqual([before, during, after], [true, false, true])
})

// protects=a list that can miss a request says so, also for a part of the extension that comes while the others answer; fails_when=only the parts that stood there at first are asked, so the list reads as whole without the late one's requests; no_claim=how Chrome attaches a late worker
test('a worker that comes while the list settles and does not answer leaves it unsettled', async () => {
  // Arrange
  let isSettling = false
  const started = await startWatch(undefined, {
    'Network.enable': (_params, sent) => {
      const { sessionId } = sent.at(-1) ?? {}
      if (sessionId === 'late') throw new Error('The session did not answer.')
      if (isSettling && sessionId === 'popup') {
        isSettling = false
        started.surface.emit(
          'Target.attachedToTarget',
          workerOf(EXTENSION_ID, 'late'),
        )
      }
      return {}
    },
  })
  isSettling = true

  // Act
  const isSettled = await started.watch.settle()

  // Assert
  assert.equal(isSettled, false)
})

// protects=a stop, the end of the opening and the result do not wait for an extension that starts one worker after another; fails_when=each new worker gives the list a new time limit; no_claim=how many workers an extension starts
test('a list that never settles is told as unsettled after its time', async () => {
  // Arrange
  let workers = 0
  let isSettling = false
  const started = await startWatch(undefined, {
    'Network.enable': async () => {
      if (!isSettling) return {}
      await new Promise((resolve) => setTimeout(resolve, 300))
      workers += 1
      if (workers < 40)
        started.surface.emit(
          'Target.attachedToTarget',
          workerOf(EXTENSION_ID, `worker-${workers}`),
        )
      return {}
    },
  })
  isSettling = true

  // Act
  const isSettled = await started.watch.settle()

  // Assert
  assert.equal(isSettled, false)
  assert.equal(workers < 40, true)
})

// protects=a list says so when a part of the extension could not be listened to at all; fails_when=the popup's own workers are out of reach and the list still reads as whole; no_claim=when Chrome refuses it
test('a popup whose own workers cannot be heard leaves the list unsettled', async () => {
  // Arrange
  const { watch } = await startWatch(undefined, {
    'Target.setAutoAttach': (_params, sent) => {
      if (sent.at(-1)?.sessionId === 'popup') throw new Error('Not allowed')
      return {}
    },
  })

  // Act
  const isSettled = await watch.settle()

  // Assert
  assert.equal(isSettled, false)
})

// protects=nothing keeps listening in the browser once the run is cleaned up; fails_when=a request after the release is still kept, the browser still attaches to new workers, or a second release asks again; no_claim=the order of the run's cleanup
test('after the release no request is heard and no new worker is attached', async () => {
  // Arrange
  const { surface, log, watch } = await startWatch()

  // Act
  await watch.release()
  await watch.release()
  surface.emit(
    'Network.requestWillBeSent',
    requestOf('http://localhost:4230/late'),
    'popup',
  )

  // Assert
  assert.deepEqual(log.factsOfOperations(true), [])
  assert.deepEqual(
    surface.sent
      .filter(
        ({ method, sessionId }) =>
          method === 'Target.setAutoAttach' && sessionId === undefined,
      )
      .map(({ params }) => params.autoAttach),
    [true, false],
  )
})
