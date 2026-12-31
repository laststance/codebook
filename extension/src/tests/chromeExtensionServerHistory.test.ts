import assert from 'node:assert/strict'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import type { ExtensionPauseView } from '../chromeExtensionDebugger'
import { ExtensionHistoryPauseTracker } from '../chromeExtensionHistoryPauseTracker'
import { ChromeExtensionHistoryRecorder } from '../chromeExtensionHistoryRecorder'
import {
  parseExtensionHistoryHeader,
  type ExtensionHistoryEntryInput,
} from '../chromeExtensionHistorySchemas'
import type { ExtensionHistoryPause } from '../chromeExtensionHistorySink'
import type { ExtensionHistoryTypes } from '../chromeExtensionHistoryTypes'
import { createExtensionStorageDescriptor } from '../chromeExtensionStorageDescriptor'
import { StudyError } from '../errors'
import { NodeHistoryStore } from '../nodeTestHistoryStore'
import { readResource } from '../resources'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { adaptExtensionReplay } from '../utils/adaptExtensionReplay'
import {
  describeExtensionEventRow,
  describeExtensionThread,
} from '../utils/describeExtensionReplay'
import { describeExtensionServerEnd } from '../utils/describeExtensionServerEnd'
import type { ExtensionRequestsFact } from '../utils/extensionRequestsFact'
import { projectExtensionReplayViews } from '../utils/projectExtensionReplayViews'
import type { ServedRequestFact } from '../utils/servedRequestFact'

import {
  capturedStop,
  EXTENSION_WORKSPACE_KEY,
  extensionHistoryHeader,
  extensionServerIdentity,
  openExtensionStore,
  pngOf,
} from './utils/chromeExtensionHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import {
  extensionMaterial,
  readExtensionEvents,
  recordTwoStops,
  startRecordedExtensionRun,
} from './utils/startRecordedExtensionRun'

before(async () => {
  await realProcessStart(process.pid)
})

/** Generous recorder-start bound for real-disk history tests under c8 coverage load (production keeps EXTENSION_HISTORY_START_BOUND_MS). */
const HISTORY_TEST_START_BOUND_MS = 60_000

const PAGE_PAUSE: ExtensionHistoryPause = {
  pauseId: 'run:1:page:1',
  generation: 1,
  context: 'page',
  stopIndex: 1,
  targetUrl: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html',
  workerGeneration: 0,
}
const SERVER_PAUSE: ExtensionHistoryPause = {
  pauseId: 'run:2:api-server:3',
  generation: 2,
  context: 'api-server',
  stopIndex: 3,
  targetUrl: 'http://127.0.0.1:4230/',
  workerGeneration: 0,
}

/** What the paused route was answering. */
const SAVE_SERVED: ServedRequestFact = {
  state: 'named',
  sentBy: 'service-worker',
  operation: 1,
  method: 'POST',
  path: '/links',
  sentence:
    'The server is answering POST /links, which the service worker sent.',
}
/** What the extension had sent up to the pause of its server. */
const SAVE_SENT: ExtensionRequestsFact = {
  operation: 1,
  requests: [
    {
      sentBy: 'service-worker',
      method: 'POST',
      host: '127.0.0.1:4230',
      path: '/links',
      type: 'fetch',
      sentAfterMs: 8,
      state: 'unanswered',
    },
  ],
  omitted: 0,
  resources: 0,
  settled: true,
  sentence:
    "Between operation 1's input and this pause, Codebook observed 1 request of the extension: the service worker sent POST 127.0.0.1:4230/links (8 ms after the input, no answer yet).",
}

/** A picture of the popup, as the test browser hands it over. */
const pictureOf = (salt: string): string =>
  pngOf(360, 240, salt).toString('base64')

/** Starts the real recorder of a run with its own server over a real store; `clock.now` is the time of the run. */
async function recordServerRun(
  context: TestContext,
  identity = extensionServerIdentity(),
) {
  const clock = { now: 0 }
  const { store, learningDirectory } = await openExtensionStore(
    context,
    () => clock.now,
  )
  const header = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY, identity)
  const begun = await ChromeExtensionHistoryRecorder.begin({
    start: () => store.start(header),
    describeCause: String,
    summarize: (studyId) => store.summarize(studyId),
    startBoundMs: HISTORY_TEST_START_BOUND_MS,
  })
  assert.ok('recorder' in begun)
  return {
    recorder: begun.recorder,
    clock,
    studyId: header.studyId,
    folder: join(learningDirectory, 'chrome-extensions.v1', header.studyId),
    /** The store that the next window makes over the same folder. */
    openAfterRestart: (): NodeHistoryStore<ExtensionHistoryTypes> =>
      new NodeHistoryStore(
        createExtensionStorageDescriptor(),
        learningDirectory,
        EXTENSION_WORKSPACE_KEY,
      ),
  }
}

/** What the Study pane and the Application pane show of a replay at the event of a time. */
function shownAt(replay: ReturnType<typeof adaptExtensionReplay>, at: number) {
  const event = replay.model.events.find(({ timeMs }) => timeMs === at)
  assert.ok(event)
  const { nodeHistorySection, nodeHistoryApplication } =
    projectExtensionReplayViews({
      replay,
      selected: replay.history.entries.find(
        ({ sequence }) => sequence === event.sequence,
      ),
      leavingPosition: undefined,
      opening: false,
      shownFrame: { sequence: event.sequence, src: 'data:image/png;base64,AA' },
      memo: undefined,
      nextGeneration: () => 1,
      applicationClosed: false,
      timeline: undefined,
    }).views
  return { section: nodeHistorySection, application: nodeHistoryApplication }
}

// protects=a run with its own server is saved as format 6 and its replay opens after a restart at the server's stop, with the values, the request that the server was answering and what the extension had sent, and the server's stop counts like every other; fails_when=the header takes another format, the served request is lost at the close or on the way to the pane, or the server's stop is called a page stop or left out of a count; no_claim=that a real server says which request it answers
test('a run with its own server is replayed after a restart with the stop of the server, its values, the request it answered and the result', async (context) => {
  // Arrange
  const { recorder, clock, studyId, openAfterRestart } =
    await recordServerRun(context)
  clock.now = 40
  recorder.frameObserver.frame({
    data: pictureOf('popup'),
    elapsedMs: 40,
    kind: 'stream',
  })
  clock.now = 100
  recorder.pauseOpened(PAGE_PAUSE)
  recorder.captured(
    PAGE_PAUSE.pauseId,
    capturedStop({ stopIndex: 1, context: 'page' }),
  )
  clock.now = 200
  recorder.pauseClosed(PAGE_PAUSE.pauseId, 'continue')
  clock.now = 300
  recorder.pauseOpened(SERVER_PAUSE)
  recorder.servedRequestRead(SERVER_PAUSE.pauseId, SAVE_SERVED)
  recorder.requestsRead(SERVER_PAUSE.pauseId, SAVE_SENT)
  recorder.captured(
    SERVER_PAUSE.pauseId,
    capturedStop({ stopIndex: 3, context: 'api-server' }),
  )
  clock.now = 400
  recorder.pauseClosed(SERVER_PAUSE.pauseId, 'continue')
  clock.now = 500
  recorder.resultObserved(
    {
      kind: 'text',
      before: { value: '' },
      after: { value: 'Saved' },
      changed: true,
      observedAtMs: 500,
    },
    {
      requests: [SAVE_SENT],
      stopsMissed: [{ stop: 2, reason: 'not-seen' }],
    },
  )
  await recorder.seal({}, 5_000)

  // Act
  const reopened = openAfterRestart()
  const [listed] = await reopened.list()
  const replay = adaptExtensionReplay(await reopened.read(studyId))
  const { section: atServer } = shownAt(replay, 300)
  const { section: atResult } = shownAt(replay, 500)
  const stop = replay.model.pauses.get(SERVER_PAUSE.pauseId)
  assert.ok(stop)

  // Assert
  assert.equal(replay.model.header.formatVersion, 7)
  assert.deepEqual(replay.model.header.apiServer, {
    packageRoot: 'server',
    entry: 'server.js',
    port: 4230,
  })
  assert.equal(
    describeExtensionThread(stop),
    'Recorded API server stop 3 · server/server.js:2',
  )
  assert.equal(
    stop.capture?.debuggerSnapshot.variables[0]?.value,
    '"https://example.com/article"',
  )
  assert.equal(atServer?.position, 'API server stop 3 · 0.30 s')
  assert.deepEqual(atServer?.moment, {
    kind: 'state',
    name: 'API server stop 3 of 3',
  })
  assert.equal(
    atServer?.requests,
    "Requests: The server is answering POST /links, which the service worker sent.\nBetween operation 1's input and this pause, Codebook observed 1 request of the extension: the service worker sent POST 127.0.0.1:4230/links (8 ms after the input, no answer yet).",
  )
  assert.equal(atServer?.serverEnd, undefined)
  assert.equal(atServer?.status, 'Result changed · capture partial · 2 stops')
  assert.equal(atResult?.position, 'Result · changed · 0.50 s')
  assert.equal(atResult?.serverEnd, undefined)
  assert.deepEqual(
    [
      listed?.declaredStopCount,
      listed?.reachedStopCount,
      listed?.capturedStopCount,
    ],
    [3, 2, 2],
  )
  // The one part that is missing is the stop of the worker.
  assert.deepEqual(
    listed?.captureMissing.map(({ text }) => text),
    ['Declared stop 2 was not reached.'],
  )
})

// protects=a window that was lost before the seal leaves the server's stop with its values and its request; fails_when=the recovery refuses the server's entries, so the history ends before them; no_claim=the request of a pause that was still open as the window was lost, which its end would have saved
test('a run with its own server that a lost window left unsealed is replayed with the request its server answered', async (context) => {
  // Arrange
  const { recorder, clock, studyId, folder, openAfterRestart } =
    await recordServerRun(context)
  clock.now = 100
  recorder.pauseOpened(SERVER_PAUSE)
  recorder.servedRequestRead(SERVER_PAUSE.pauseId, SAVE_SERVED)
  recorder.captured(
    SERVER_PAUSE.pauseId,
    capturedStop({ stopIndex: 3, context: 'api-server' }),
  )
  clock.now = 200
  recorder.pauseClosed(SERVER_PAUSE.pauseId, 'continue')
  clock.now = 300
  recorder.pauseOpened(PAGE_PAUSE)
  await waitUntil(
    async () =>
      (await readFile(join(folder, 'events.jsonl'), 'utf8')).split('\n')
        .length === 5,
    'the four entries are on the disk',
  )
  recorder.writer.abandon()

  // Act
  const history = await openAfterRestart().read(studyId)
  const replay = adaptExtensionReplay(history)
  const { section } = shownAt(replay, 100)
  const stop = replay.model.pauses.get(SERVER_PAUSE.pauseId)

  // Assert
  assert.equal(history.status, 'interrupted')
  assert.equal(section?.position, 'API server stop 3 · 0.10 s')
  assert.equal(
    section?.requests,
    'Requests: The server is answering POST /links, which the service worker sent.',
  )
  assert.equal(stop?.hasSnapshot, true)
  assert.equal(stop?.hasSource, true)
})

// protects=a learner reads that the server was gone, and how it ended, where the result and the missed stops look like a fault of the extension; fails_when=the end of the server is dropped on the way, the pause it cut short reads as continued, or the stop it missed names another reason; no_claim=how the run learns that the server ended
test('the replay of a run whose server ended by itself says so at the stop it cut short, at the result and for the stop it missed', async (context) => {
  // Arrange
  const identity = extensionServerIdentity()
  const { recorder, clock, studyId, openAfterRestart } = await recordServerRun(
    context,
    {
      ...identity,
      declaredStops: [
        ...identity.declaredStops,
        { index: 4, path: 'server/server.js', line: 3, context: 'api-server' },
      ],
    },
  )
  const server = { address: 'http://127.0.0.1:4230/', hasEnded: false }
  const tracker = new ExtensionHistoryPauseTracker(
    'run',
    'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html',
    'chrome-extension://abcdefghijklmnopabcdefghijklmnop/worker.js',
    server,
  )
  const pause: ExtensionPauseView = {
    generation: 2,
    sessionId: 'server-session',
    threadId: 1,
    context: 'api-server',
    reason: 'breakpoint',
    kind: 'declared',
    stopIndex: 3,
    status: 'capturing',
    servesRequest: SAVE_SERVED,
    pausedAtMs: 100,
  }
  clock.now = 100
  tracker.sync([pause], 0, recorder, () => true)
  clock.now = 200
  server.hasEnded = true
  tracker.sync([], 0, recorder, () => true)
  clock.now = 300
  recorder.resultObserved(
    {
      kind: 'text',
      before: { value: '' },
      after: { value: 'Not saved' },
      changed: true,
      observedAtMs: 300,
    },
    {
      stopsMissed: [{ stop: 4, reason: 'server-ended' }],
      serverEnded: { exitCode: 1, signal: null },
    },
  )
  await recorder.seal({}, 5_000)

  // Act
  const history = await openAfterRestart().read(studyId)
  const opened = history.entries.find(({ type }) => type === 'pause-open')
  const replay = adaptExtensionReplay(history)
  const { section: atStop } = shownAt(replay, 100)
  const { section: atResult } = shownAt(replay, 300)
  const close = replay.model.events.find(({ timeMs }) => timeMs === 200)
  assert.ok(close)

  // Assert
  assert.equal(
    opened?.type === 'pause-open' && opened.targetUrl,
    'http://127.0.0.1:4230/',
  )
  assert.equal(
    atStop?.requests,
    'Requests: The server is answering POST /links, which the service worker sent.',
  )
  assert.equal(
    describeExtensionEventRow(close, replay.model).heading,
    'API server stop 3 API server ended · 0.20 s',
  )
  assert.equal(atStop?.serverEnd, undefined)
  assert.equal(
    atResult?.serverEnd,
    'The API server had ended by itself (exit code 1).',
  )
  assert.equal(
    atResult?.missedStops,
    'Stop 4 (server/server.js:3) was not reached: the server had ended by itself before.',
  )
})

// protects=a server that was killed, or whose end is not known, is not told with an exit code that nobody saw; fails_when=a signal reads as exit code null, or its text carries terminal controls into the pane; no_claim=who sent the signal
test('the end of a server is told by its signal when it has one, and without a reason when none is known', () => {
  // Arrange, Act
  const bySignal = describeExtensionServerEnd({
    exitCode: null,
    signal: '\u001b[31mSIGKILL',
  })
  const unknown = describeExtensionServerEnd({ exitCode: null, signal: null })
  const alive = describeExtensionServerEnd(undefined)

  // Assert
  assert.equal(bySignal, 'The API server had ended by itself (signal SIGKILL).')
  assert.equal(unknown, 'The API server had ended by itself.')
  assert.equal(alive, '')
})

// protects=at a stop of the server the learner still sees the popup of that moment, by the picture taken at the pause, else by the last one before it with its distance; fails_when=a stop outside the browser shows no picture, or a picture of another moment as its own; no_claim=the pixels
test('a stop of the server shows the popup as it was at that moment', async (context) => {
  // Arrange
  const { recorder, clock, studyId, openAfterRestart } =
    await recordServerRun(context)
  clock.now = 40
  recorder.frameObserver.frame({
    data: pictureOf('before'),
    elapsedMs: 40,
    kind: 'stream',
  })
  clock.now = 240
  recorder.pauseOpened(SERVER_PAUSE)
  clock.now = 300
  recorder.pauseClosed(SERVER_PAUSE.pauseId, 'continue')
  const pinned = { ...SERVER_PAUSE, pauseId: 'run:3:api-server:3' }
  clock.now = 400
  recorder.pauseOpened(pinned)
  recorder.pinned(pinned.pauseId, pictureOf('waiting'))
  clock.now = 500
  recorder.pauseClosed(pinned.pauseId, 'continue')
  await recorder.seal({}, 5_000)

  // Act
  const replay = adaptExtensionReplay(await openAfterRestart().read(studyId))
  const { application: withoutPin } = shownAt(replay, 240)
  const { application: withPin } = shownAt(replay, 400)

  // Assert
  assert.equal(
    withoutPin?.frame?.label,
    'Recorded frame from 0.2 s before this stop',
  )
  assert.equal(withPin?.frame?.label, 'Recorded frame captured at this stop')
  assert.deepEqual([withPin?.frame?.width, withPin?.frame?.height], [360, 240])
})

// protects=a popup that closes itself while its server stands at a stop does not end that stop in the replay; fails_when=the server's pause reads as closed by the surface; no_claim=the pause of the popup itself, which does end with it
test('a stop of the server that is still open as the popup closes is told as ended with the run', async (context) => {
  // Arrange
  const { recorder, clock, studyId, openAfterRestart } =
    await recordServerRun(context)
  clock.now = 100
  recorder.pauseOpened(PAGE_PAUSE)
  clock.now = 200
  recorder.pauseOpened(SERVER_PAUSE)
  clock.now = 300
  recorder.surfaceEnded()
  await recorder.seal({ failureCode: 'SURFACE_LOST' }, 5_000)

  // Act
  const { model } = adaptExtensionReplay(await openAfterRestart().read(studyId))
  const closes = model.events.filter(({ type }) => type === 'pause-close')

  // Assert
  assert.deepEqual(
    closes.map((event) => describeExtensionEventRow(event, model).heading),
    [
      'Page stop 1 surface closed · 0.30 s',
      'API server stop 3 run ended while paused · 0.30 s',
    ],
  )
})

/** The entries that only a run with its own server can have, each after the opening of the page's pause. */
const SERVER_WORDS: readonly ExtensionHistoryEntryInput[] = [
  {
    type: 'pause-close',
    pauseId: PAGE_PAUSE.pauseId,
    reason: 'continue',
    servesRequest: SAVE_SERVED,
  },
  {
    type: 'pause-close',
    pauseId: PAGE_PAUSE.pauseId,
    reason: 'server-ended',
  },
  {
    type: 'result',
    outcome: 'unavailable',
    serverEnded: { exitCode: 1, signal: null },
  },
  {
    type: 'result',
    outcome: 'unavailable',
    stopsMissed: [{ stop: 2, reason: 'server-ended' }],
  },
]

/** Journals the opening of the page's pause in a history of the store, whose header names the format. */
async function historyWithOnePause(
  context: TestContext,
  header: ReturnType<typeof extensionHistoryHeader>,
) {
  const { store, learningDirectory } = await openExtensionStore(context)
  const writer = await store.start(header)
  await writer.appendPauseOpen(PAGE_PAUSE)
  return { store, writer, learningDirectory }
}

// protects=a replay of a run without a server says nothing of one; fails_when=a word of a server is written into its history, by the append itself; no_claim=what a run without a server does (it never says such a word)
test('a history without a server takes no word about one from its writer, and one with a server takes each', async (context) => {
  for (const word of SERVER_WORDS) {
    // Arrange
    const popup = await historyWithOnePause(
      context,
      extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
    )
    const withServer = await historyWithOnePause(
      context,
      extensionHistoryHeader(
        EXTENSION_WORKSPACE_KEY,
        extensionServerIdentity(),
      ),
    )

    // Act, Assert
    await assert.rejects(popup.writer.appendEntry(word), {
      message:
        "Chrome extension history tells of the extension's own server in a history that has none.",
    })
    await assert.doesNotReject(withServer.writer.appendEntry(word))
    popup.writer.abandon()
    withServer.writer.abandon()
  }
})

// protects=a history of format 5 with a word of a server, as a mixed-up file has it, is read up to that word and says why; fails_when=the reader takes the word, so a replay shows a server that the run never had; no_claim=who wrote it
test('a history of format 5 that holds a word about a server is read up to that word, and one of format 6 whole', async (context) => {
  for (const word of SERVER_WORDS) {
    // Arrange
    const popup = await historyWithOnePause(
      context,
      extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
    )
    const withServer = await historyWithOnePause(
      context,
      extensionHistoryHeader(
        EXTENSION_WORKSPACE_KEY,
        extensionServerIdentity(),
      ),
    )
    const line = `${JSON.stringify({ ...word, sequence: 2, elapsedMs: 100_000 })}\n`
    for (const [{ writer }, formatVersion] of [
      [popup, 5],
      [withServer, 6],
    ] as const) {
      writer.abandon()
      await appendFile(join(writer.historyDirectory, 'events.jsonl'), line)
      // The number that an earlier Codebook gave such a run.
      await writeFile(
        join(writer.historyDirectory, 'header.json'),
        JSON.stringify({ ...writer.header, formatVersion }),
      )
    }

    // Act
    const ofPopup = await popup.store.read(popup.writer.header.studyId)
    const ofServer = await withServer.store.read(
      withServer.writer.header.studyId,
    )

    // Assert
    assert.equal(ofPopup.header.formatVersion, 5)
    assert.equal(ofPopup.status, 'interrupted')
    assert.deepEqual(
      ofPopup.entries.map(({ type }) => type),
      ['pause-open'],
    )
    assert.match(
      ofPopup.reason ?? '',
      /tells of the extension's own server in a history that has none/,
    )
    assert.deepEqual(
      ofServer.entries.map(({ type }) => type),
      ['pause-open', word.type],
    )
  }
})

// protects=the header of an earlier format names no server and no stop in one, so an earlier Codebook that reads it is never surprised; fails_when=format 1, 4 or 5 parses with either; no_claim=formats 2 and 3, whose stops are their own lists (the header schema tests)
test('a header of an earlier format with a server or a stop in it is refused', () => {
  // Arrange
  const popup = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const withServer = extensionHistoryHeader(
    EXTENSION_WORKSPACE_KEY,
    extensionServerIdentity(),
  )
  const { apiServer, ...stopAlone } = withServer

  // Act, Assert
  for (const formatVersion of [1, 4, 5]) {
    assert.doesNotThrow(() =>
      parseExtensionHistoryHeader({ ...popup, formatVersion }),
    )
    assert.throws(() =>
      parseExtensionHistoryHeader({ ...popup, apiServer, formatVersion }),
    )
    assert.throws(() =>
      parseExtensionHistoryHeader({ ...stopAlone, formatVersion }),
    )
  }
  assert.doesNotThrow(() =>
    parseExtensionHistoryHeader({ ...withServer, formatVersion: 6 }),
  )
  assert.throws(() =>
    parseExtensionHistoryHeader({ ...stopAlone, formatVersion: 6 }),
  )
})

// protects=every new run has a place for its operations; fails_when=a kind of run is still saved in an earlier format, which refuses them; no_claim=which runs a content script's page allows
test('every kind of run is saved as format 7, with and without its own server', async (context) => {
  // Arrange
  const popup = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const withServer = extensionHistoryHeader(
    EXTENSION_WORKSPACE_KEY,
    extensionServerIdentity(),
  )
  const contentScript = {
    ...popup,
    surface: { kind: 'content-script' as const, path: 'index.html' },
    declaredStops: [
      { index: 1, path: 'content.js', line: 2, context: 'content-script' },
    ],
  }
  const projectBuild = {
    ...contentScript,
    build: { tool: 'project' as const, folder: 'dist', script: 'build' },
  }

  // Act
  const formats: number[] = []
  for (const header of [popup, contentScript, projectBuild, withServer]) {
    const { store } = await openExtensionStore(context)
    const writer = await store.start(header)
    formats.push(writer.header.formatVersion)
    writer.abandon()
  }

  // Assert
  assert.deepEqual(formats, [7, 7, 7, 7])
})

// protects=a replay says that requests were not recorded only where its format could have held them; fails_when=format 6 or 7 falls silent as a format of its own number, or an earlier format claims a loss it never had; no_claim=a content script's page, whose requests are never kept
test('a stop without its requests says so in a replay of format 5, 6 and 7, and nothing in an earlier one', async (context) => {
  // Arrange
  const { recorder, clock, studyId, openAfterRestart } =
    await recordServerRun(context)
  clock.now = 100
  recorder.pauseOpened(PAGE_PAUSE)
  clock.now = 200
  recorder.pauseClosed(PAGE_PAUSE.pauseId, 'continue')
  await recorder.seal({}, 5_000)
  const history = await openAfterRestart().read(studyId)

  // Act
  const lines = ([1, 2, 3, 4, 5, 6, 7] as const).map(
    (formatVersion) =>
      shownAt(
        adaptExtensionReplay({
          ...history,
          header: { ...history.header, formatVersion },
        }),
        100,
      ).section?.requests,
  )

  // Assert
  assert.deepEqual(lines, [
    undefined,
    undefined,
    undefined,
    undefined,
    'Requests: not recorded at this moment.',
    'Requests: not recorded at this moment.',
    'Requests: not recorded at this moment.',
  ])
})

/** A recorded run of the service with a stop in the popup, the worker and the server, stopped so that its history is sealed. */
async function sealedServerRun(context: TestContext) {
  const started = await startRecordedExtensionRun(
    context,
    {},
    extensionServerIdentity(),
  )
  const { run, record, service, studyId } = started
  recordTwoStops(run, record)
  const pauseId = `${record.id}:3:api-server:3`
  run.history?.pauseOpened({ ...SERVER_PAUSE, pauseId })
  run.history?.captured(
    pauseId,
    capturedStop({ stopIndex: 3, context: 'api-server' }),
  )
  run.history?.servedRequestRead?.(pauseId, SAVE_SERVED)
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  return { ...started, events: await readExtensionEvents(service, studyId) }
}

// protects=the explanation of a click can go through the server: its stop is listed with the context that a step names, is saved with it, and its step leads there; fails_when=the context is not listed, or the save refuses it; no_claim=what the explanation says
test('a stop of the server is listed for the chat and can be cited in a saved explanation', async (context) => {
  // Arrange
  const { service, repository, studyId, events } =
    await sealedServerRun(context)

  // Act
  const page = await readResource(service, `codebook://node-history/${studyId}`)
  assert.ok('text' in page)
  const { citableEvents } = JSON.parse(JSON.parse(page.text).content)
  const { revision } = await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: extensionMaterial(events, {
      contexts: ['page', 'service-worker', 'api-server'],
    }),
  })
  const summary = await repository.extensionHistories.summarize(studyId)
  const saved =
    await repository.extensionHistories.readLearningMaterial(studyId)
  const replay = adaptExtensionReplay(
    await repository.extensionHistories.read(studyId),
  )
  const { views } = projectExtensionReplayViews({
    replay,
    selected: undefined,
    leavingPosition: undefined,
    opening: false,
    shownFrame: undefined,
    memo: undefined,
    nextGeneration: () => 1,
    applicationClosed: false,
    timeline: undefined,
    learningMaterial: saved,
  })

  // Assert
  assert.deepEqual(
    citableEvents.map((event: Record<string, unknown>) => [
      event.type,
      event.path,
      event.context,
    ]),
    [
      ['stop', 'popup.js', 'page'],
      ['stop', 'worker.js', 'service-worker'],
      ['stop', 'server/server.js', 'api-server'],
      ['result', undefined, undefined],
    ],
  )
  assert.equal(revision, 1)
  assert.deepEqual(summary?.learningMissing, [])
  assert.match(
    views.nodeHistorySection?.stepActions['stop-3'] ?? '',
    /^Inspect API server stop 3 · /,
  )
})

// protects=a step that names the worker for a stop of the server is refused with what the history holds, so the figure and the link never lead to the wrong program; fails_when=the server's stop is taken for another context, or one that is no context of this run is accepted; no_claim=the nearest-sequence wording
test('a step that cites the stop of the server in another context is refused', async (context) => {
  // Arrange
  const { service, studyId, events } = await sealedServerRun(context)

  // Act, Assert
  await assert.rejects(
    service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: extensionMaterial(events, {
        contexts: ['page', 'service-worker', 'service-worker'],
      }),
    }),
    (error) =>
      error instanceof StudyError &&
      error.code === 'INVALID_REFERENCE' &&
      error.message.includes(
        'is a stop at server/server.js:2 in the api-server context',
      ) &&
      error.message.includes('in the service-worker context'),
  )
})
