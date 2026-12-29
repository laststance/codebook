import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ExtensionRequestWatch } from '../runtimeSupport/extensionRequestWatch'
import { ExtensionRequestLog } from '../utils/extensionRequestLog'

import { fakeExtensionSurface } from './utils/fakeExtensionSurface'

const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'

/** Starts a watch over a browser connection on which the named session never confirms anything. */
async function startWatch(silentSession?: string) {
  const surface = fakeExtensionSurface({
    'Network.enable': (_params, sent) => {
      if (silentSession && sent.at(-1)?.sessionId === silentSession)
        throw new Error('The session did not answer.')
      return {}
    },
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
    surface.sent.find(({ method }) => method === 'Target.setAutoAttach')
      ?.params,
    {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: [{ type: 'service_worker' }],
    },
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
      .filter(({ method }) => method === 'Target.setAutoAttach')
      .map(({ params }) => params.autoAttach),
    [true, false],
  )
})
