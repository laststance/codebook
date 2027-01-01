import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import type { CapturedExtensionStop } from '../chromeExtensionContracts'
import {
  ChromeExtensionHistoryRecorder,
  type ExtensionHistoryBegun,
} from '../chromeExtensionHistoryRecorder'
import {
  parseExtensionHistoryHeader,
  type ExtensionHistoryHeader,
} from '../chromeExtensionHistorySchemas'
import type { ExtensionHistoryPause } from '../chromeExtensionHistorySink'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { describeExtensionReplayRow } from '../utils/describeExtensionReplay'
import {
  acceptExtensionHistoryEntry,
  newExtensionJournalProgress,
} from '../utils/extensionHistoryJournalRules'
import type { ExtensionRequestsFact } from '../utils/extensionRequestsFact'
import { isFromNewerCodebook } from '../utils/isFromNewerCodebook'

import {
  capturedStop,
  EXTENSION_WORKSPACE_KEY,
  extensionHistoryHeader,
  openExtensionStore,
  pngOf,
} from './utils/chromeExtensionHistoryFixture'

const NEWER_TEXT =
  'EXTENSION_HISTORY_FORMAT_NEWER: Recorded by a newer Codebook; update Codebook to open it.'

/** The TypeScript the browser executed through the build's source map, as the map's `sourcesContent` holds it. */
const MAPPED_SOURCE_TEXT =
  'export function onPing(message: Message): void {\n  reply({ pong: message.type })\n}\n'

const PAGE_PAUSE: ExtensionHistoryPause = {
  pauseId: 'run:1:page:1',
  generation: 1,
  context: 'page',
  stopIndex: 1,
  targetUrl: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html',
  workerGeneration: 0,
}
const WORKER_PAUSE: ExtensionHistoryPause = {
  pauseId: 'run:2:service-worker:2',
  generation: 2,
  context: 'service-worker',
  stopIndex: 2,
  targetUrl: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/worker.js',
  workerGeneration: 1,
}

/** What a popup sent while it opened, up to its first stop. */
const OPENING_REQUESTS: ExtensionRequestsFact = {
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
}
const NO_REQUESTS: ExtensionRequestsFact = {
  operation: 1,
  requests: [],
  omitted: 0,
  resources: 0,
  settled: true,
  sentence:
    "No request of the extension was observed between operation 1's input and this pause.",
}

/** Generous recorder-start bound for real-disk history tests under c8 coverage load (production keeps EXTENSION_HISTORY_START_BOUND_MS). */
const HISTORY_TEST_START_BOUND_MS = 60_000

/** Runs a two-stop history to a complete seal over a real store; `header` names the format through its `build`. */
async function completeHistory(
  context: Parameters<typeof openExtensionStore>[0],
  header: Omit<ExtensionHistoryHeader, 'formatVersion'>,
  captures: [CapturedExtensionStop, CapturedExtensionStop],
) {
  const { store, learningDirectory } = await openExtensionStore(context)
  const begun: ExtensionHistoryBegun =
    await ChromeExtensionHistoryRecorder.begin({
      start: () => store.start(header),
      describeCause: String,
      summarize: (studyId) => store.summarize(studyId),
      startBoundMs: HISTORY_TEST_START_BOUND_MS,
    })
  assert.ok('recorder' in begun)
  const { recorder } = begun
  // A complete seal needs a filmstrip: one stream frame stands for it.
  recorder.frameObserver.frame({
    data: pngOf(720, 640, 'surface').toString('base64'),
    elapsedMs: recorder.frameObserver.elapsedMs(),
    kind: 'stream',
  })
  recorder.pauseOpened(PAGE_PAUSE)
  recorder.captured(PAGE_PAUSE.pauseId, captures[0])
  recorder.pauseClosed(PAGE_PAUSE.pauseId, 'continue')
  recorder.pauseOpened(WORKER_PAUSE)
  recorder.captured(WORKER_PAUSE.pauseId, captures[1])
  recorder.pauseClosed(WORKER_PAUSE.pauseId, 'continue')
  recorder.resultObserved({
    kind: 'text',
    before: { value: 'idle' },
    after: { value: 'pong' },
    changed: true,
    observedAtMs: 900,
  })
  await recorder.seal({}, 5_000)
  const folder = join(learningDirectory, 'chrome-extensions.v1', header.studyId)
  return { store, learningDirectory, folder }
}

/** Reads a stored JSON file of a history folder. */
async function readJson(folder: string, name: string): Promise<unknown> {
  return JSON.parse(await readFile(join(folder, name), 'utf8'))
}

/** Gives a saved history the header that an earlier Codebook wrote for the same run. */
async function restampHeader(
  folder: string,
  formatVersion: number,
): Promise<void> {
  const stored = await readJson(folder, 'header.json')
  await writeFile(
    join(folder, 'header.json'),
    JSON.stringify({ ...(stored as object), formatVersion }),
  )
}

// protects=a popup history that an earlier Codebook saved as format 1, 2 or 4 still opens whole after the update to format 7; fails_when=one of them is refused, listed as partial or loses its build facts; no_claim=the bytes a real earlier version wrote (the header is given its number by hand; its keys are the ones listed here)
test('popup histories saved in formats 1, 2 and 4 still open complete', async (context) => {
  // Arrange
  const base = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const captures: [CapturedExtensionStop, CapturedExtensionStop] = [
    capturedStop({ stopIndex: 1, context: 'page' }),
    capturedStop({ stopIndex: 2, context: 'service-worker' }),
  ]
  const unpacked = await completeHistory(context, base, captures)
  const wxt = await completeHistory(
    context,
    { ...base, build: { tool: 'wxt', version: '0.20.6' } },
    captures,
  )
  const project = await completeHistory(
    context,
    { ...base, build: { tool: 'project', folder: 'dist', script: 'build' } },
    captures,
  )
  await restampHeader(unpacked.folder, 1)
  await restampHeader(wxt.folder, 2)
  await restampHeader(project.folder, 4)

  // Act
  const ofUnpacked = await unpacked.store.read(base.studyId)
  const ofWxt = await wxt.store.read(base.studyId)
  const ofProject = await project.store.read(base.studyId)
  const listed = await unpacked.store.list()

  // Assert
  assert.deepEqual(
    Object.keys(
      (await readJson(unpacked.folder, 'header.json')) as object,
    ).toSorted(),
    [
      'chrome',
      'createdAt',
      'declaredStops',
      'extension',
      'formatVersion',
      'instanceId',
      'profile',
      'question',
      'repositoryRevision',
      'runId',
      'studyId',
      'surface',
      'workspaceKey',
    ],
  )
  assert.equal(ofUnpacked.header.formatVersion, 1)
  assert.equal(ofUnpacked.status, 'complete')
  assert.equal(ofWxt.header.formatVersion, 2)
  assert.deepEqual(ofWxt.header.build, { tool: 'wxt', version: '0.20.6' })
  assert.equal(ofWxt.status, 'complete')
  assert.equal(ofProject.header.formatVersion, 4)
  assert.deepEqual(ofProject.header.build, {
    tool: 'project',
    folder: 'dist',
    script: 'build',
  })
  assert.equal(ofProject.status, 'complete')
  assert.deepEqual(
    listed.map((summary) => [summary.studyId, summary.status]),
    [[base.studyId, 'complete']],
  )
})

// protects=a new popup run is saved as format 7, sealed at version 1, listed and opened, with the operation of a stop, the page behind the popup, the requests of a captured and of an uncaptured pause, those of each operation and the reason of a missed stop; fails_when=one of them is dropped, or the header takes a format whose readers would refuse them; no_claim=that a real run tells them (chromeExtensionRequests.test.ts)
test('a new popup history is written as format 7 and keeps what the extension sent, the operations of its stops and the stops it missed', async (context) => {
  // Arrange
  const base = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const header = {
    ...base,
    declaredStops: [
      { index: 1, path: 'popup.js', line: 3, context: 'page', afterClick: 0 },
      { index: 2, path: 'worker.js', line: 5, context: 'service-worker' },
      { index: 3, path: 'popup.js', line: 9, context: 'page', afterClick: 1 },
    ],
    tab: { title: 'An article' },
  }
  const { store, learningDirectory } = await openExtensionStore(context)
  const begun = await ChromeExtensionHistoryRecorder.begin({
    start: () => store.start(header),
    describeCause: String,
    summarize: (studyId) => store.summarize(studyId),
    startBoundMs: HISTORY_TEST_START_BOUND_MS,
  })
  assert.ok('recorder' in begun)
  const { recorder } = begun

  // Act
  recorder.pauseOpened(PAGE_PAUSE)
  recorder.captured(
    PAGE_PAUSE.pauseId,
    capturedStop({ stopIndex: 1, context: 'page' }),
  )
  recorder.requestsRead(PAGE_PAUSE.pauseId, OPENING_REQUESTS)
  recorder.pauseClosed(PAGE_PAUSE.pauseId, 'continue')
  recorder.pauseOpened(WORKER_PAUSE)
  recorder.requestsRead(WORKER_PAUSE.pauseId, NO_REQUESTS)
  recorder.pauseClosed(WORKER_PAUSE.pauseId, 'continue')
  recorder.resultObserved(
    {
      kind: 'text',
      before: { value: 'idle' },
      after: { value: 'pong' },
      changed: true,
      observedAtMs: 900,
    },
    {
      requests: [OPENING_REQUESTS],
      stopsMissed: [{ stop: 3, reason: 'operation-not-performed' }],
    },
  )
  await recorder.seal({}, 5_000)
  const folder = join(learningDirectory, 'chrome-extensions.v1', base.studyId)
  const seal = await readJson(folder, 'sealed.json')
  const history = await store.read(base.studyId)
  const [listed] = await store.list()

  // Assert
  assert.equal(history.header.formatVersion, 7)
  assert.equal((seal as { version: number }).version, 1)
  assert.equal(listed?.studyId, base.studyId)
  assert.deepEqual(history.header.tab, { title: 'An article' })
  assert.deepEqual(
    history.header.declaredStops.map(({ afterClick }) => afterClick),
    [0, undefined, 1],
  )
  const closes = history.entries.filter((entry) => entry.type === 'pause-close')
  const result = history.entries.find((entry) => entry.type === 'result')
  assert.deepEqual(
    closes.map(({ requests }) => requests),
    [OPENING_REQUESTS, NO_REQUESTS],
  )
  assert.deepEqual(result?.requests, [OPENING_REQUESTS])
  assert.deepEqual(result?.stopsMissed, [
    { stop: 3, reason: 'operation-not-performed' },
  ])
})

// protects=a history of an earlier format never holds the fields that only format 5 has, whose readers would refuse the whole history; fails_when=an entry with requests or missed stops is accepted under formats 1 to 4; no_claim=what the writer does with such a run (it stamps format 7)
test('requests and missed stops are refused in a history of format 4', () => {
  // Arrange
  const header = {
    ...extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
    formatVersion: 4 as const,
  }
  const result = {
    type: 'result' as const,
    sequence: 1,
    elapsedMs: 10,
    outcome: 'unavailable' as const,
  }

  // Act, Assert
  assert.throws(() =>
    acceptExtensionHistoryEntry(
      newExtensionJournalProgress(),
      { ...result, requests: [OPENING_REQUESTS] },
      header,
    ),
  )
  assert.throws(() =>
    acceptExtensionHistoryEntry(
      newExtensionJournalProgress(),
      { ...result, stopsMissed: [{ stop: 1, reason: 'not-seen' }] },
      header,
    ),
  )
  assert.doesNotThrow(() =>
    acceptExtensionHistoryEntry(newExtensionJournalProgress(), result, header),
  )
})

// Value: protects=a replay says at which size its page ran, and every replay without a declared size opens in the Codebook before this one; fails_when=the size is dropped, or a run that declares none takes the new format; no_claim=what the run hands over (chromeExtensionOpening.test.ts)
test('a run on a page of a declared size is saved as format 8 with that size, and one that declares none keeps format 7', async (context) => {
  // Arrange
  const base = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const captures: [CapturedExtensionStop, CapturedExtensionStop] = [
    capturedStop({ stopIndex: 1, context: 'page' }),
    capturedStop({ stopIndex: 2, context: 'service-worker' }),
  ]
  const surface = { kind: 'page', path: 'options.html' } as const
  // Act
  const phone = await completeHistory(
    context,
    { ...base, surface, viewport: { width: 390, height: 844 } },
    captures,
  )
  const ordinary = await completeHistory(
    context,
    { ...base, surface },
    captures,
  )
  const ofPhone = await phone.store.read(base.studyId)
  const ofOrdinary = await ordinary.store.read(base.studyId)
  // Assert
  assert.equal(ofPhone.header.formatVersion, 8)
  assert.deepEqual(ofPhone.header.viewport, { width: 390, height: 844 })
  assert.equal(ofPhone.status, 'complete')
  assert.equal(ofOrdinary.header.formatVersion, 7)
  assert.equal('viewport' in ofOrdinary.header, false)
})

// Value: protects=a stored header never claims what no run can have; fails_when=a popup holds a page size, format 7 holds one, or format 8 comes without one; no_claim=how the store words the refusal
test('a header of a popup, of format 7 or of format 8 refuses a page size that its run cannot have declared', () => {
  // Arrange
  const base = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const page = { ...base, surface: { kind: 'page', path: 'options.html' } }
  const viewport = { width: 390, height: 844 }
  // Act
  const isRead = (header: object): boolean => {
    try {
      parseExtensionHistoryHeader(header)
      return true
    } catch {
      return false
    }
  }
  const answers = {
    pageWithSize: isRead({ ...page, formatVersion: 8, viewport }),
    pageWithoutSize: isRead({ ...page, formatVersion: 8 }),
    earlierFormatWithSize: isRead({ ...page, formatVersion: 7, viewport }),
    popupWithSize: isRead({ ...base, formatVersion: 8, viewport }),
    sizeBeyondTheLimits: isRead({
      ...page,
      formatVersion: 8,
      viewport: { width: 5_000, height: 844 },
    }),
  }
  // Assert
  assert.deepEqual(answers, {
    pageWithSize: true,
    pageWithoutSize: false,
    earlierFormatWithSize: false,
    popupWithSize: false,
    sizeBeyondTheLimits: false,
  })
})

// Value: protects=a learner with an older window sees that a replay exists and what opens it, and nothing of it is lost; fails_when=a history of a later format vanishes from the list, takes no place of the limit, opens, or its files are removed; no_claim=what a newer Codebook writes into it
test('a history of format 9 is listed as recorded by a newer Codebook, counts, does not open and cannot be removed', async (context) => {
  // Arrange
  const header = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const { store, folder } = await completeHistory(context, header, [
    capturedStop({ stopIndex: 1, context: 'page' }),
    capturedStop({ stopIndex: 2, context: 'service-worker' }),
  ])
  const stored = (await readJson(folder, 'header.json')) as object
  const newer = {
    ...stored,
    formatVersion: 9,
    surface: { kind: 'side-panel', path: 'panel.html' },
  }
  await writeFile(join(folder, 'header.json'), JSON.stringify(newer))

  // Act
  const [listed, ...others] = await store.list()
  const counted = await store.countListedHistories(5)
  const removal = await store.removeHistory(header.studyId, () => false)

  // Assert
  assert.throws(() => parseExtensionHistoryHeader(newer), {
    message: NEWER_TEXT,
  })
  assert.deepEqual(others, [])
  assert.ok(listed)
  assert.equal(listed.studyId, header.studyId)
  assert.equal(listed.verification, 'unavailable')
  assert.equal(isFromNewerCodebook(listed), true)
  assert.equal(
    describeExtensionReplayRow(listed),
    'Extension run: Bookmark Notes · Extension replay · Bookmark Notes 1.2.0 · side-panel · unavailable: Recorded by a newer Codebook; update Codebook to open it.',
  )
  assert.equal(counted, 1)
  await assert.rejects(store.read(header.studyId), { message: NEWER_TEXT })
  assert.deepEqual(removal, { outcome: 'refused', reason: 'unknown' })
  assert.equal(existsSync(join(folder, 'events.jsonl')), true)
})

// Value: protects=the list shows no replay that nobody can name; fails_when=a broken header of this version, or one of another repository, is listed as one of a newer Codebook; no_claim=how such a folder is cleaned up
test('a broken header and one of another repository are not listed as recorded by a newer Codebook', async (context) => {
  // Arrange
  const header = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const { store, folder } = await completeHistory(context, header, [
    capturedStop({ stopIndex: 1, context: 'page' }),
    capturedStop({ stopIndex: 2, context: 'service-worker' }),
  ])
  const stored = (await readJson(folder, 'header.json')) as object
  const broken = { ...stored, surface: { kind: 'side-panel', path: 'a.html' } }
  const foreign = {
    ...stored,
    formatVersion: 9,
    workspaceKey: sha256('another repository'),
  }

  // Act
  await writeFile(join(folder, 'header.json'), JSON.stringify(broken))
  const listedBroken = await store.list()
  await writeFile(join(folder, 'header.json'), JSON.stringify(foreign))
  const listedForeign = await store.list()

  // Assert
  assert.deepEqual(listedBroken, [])
  assert.deepEqual(listedForeign, [])
})

// protects=a format 2 header must carry the build facts, and a format 1 header must not; fails_when=format 2 parses without build or format 1 parses with it; no_claim=how the store words the refusal
test('a header of format 2 without build facts and a header of format 1 with them are both refused', () => {
  // Arrange
  const base = {
    ...extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
  }
  const withoutBuild = { ...base, formatVersion: 2 }
  const unpackedWithBuild = {
    ...base,
    formatVersion: 1,
    build: { tool: 'wxt', version: '0.20.6' },
  }

  // Act, Assert
  assert.throws(() => parseExtensionHistoryHeader(withoutBuild))
  assert.throws(() => parseExtensionHistoryHeader(unpackedWithBuild))
})

// protects=a mapped stop keeps its repository-relative path, line and the hash of the repository file, while the journal carries the executed TypeScript the caller supplied and the capture counts as having its source; fails_when=the text is re-read from a build folder, replaced, or the record reads partial for a mapped path; no_claim=the source map that produced the text (the caller supplies it by hand)
test('a mapped stop record carries the supplied executed text under its repository path and the hash of that text', async (context) => {
  // Arrange
  const header = {
    ...extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
    declaredStops: [
      { index: 1, path: 'src/popup/main.ts', line: 2, context: 'page' },
      {
        index: 2,
        path: 'src/background.ts',
        line: 2,
        context: 'service-worker',
      },
    ],
    build: { tool: 'wxt' as const, version: '0.20.6' },
  }
  // The caller supplies the map's `sourcesContent`; its hash is the repository file's hash while the file is unchanged, so the recorded hash and text agree.
  const page = {
    ...capturedStop({
      stopIndex: 1,
      context: 'page',
      text: MAPPED_SOURCE_TEXT,
    }),
    path: 'src/popup/main.ts',
  }
  const worker = {
    ...capturedStop({
      stopIndex: 2,
      context: 'service-worker',
      text: MAPPED_SOURCE_TEXT,
    }),
    path: 'src/background.ts',
  }
  for (const stop of [page, worker]) {
    const frame = stop.snapshot.frames[0]
    if (frame?.source) frame.source.name = stop.path
  }

  // Act
  const { store } = await completeHistory(context, header, [page, worker])
  const history = await store.read(header.studyId)
  const capture = history.entries.find((entry) => entry.type === 'capture')

  // Assert
  assert.equal(history.status, 'complete')
  assert.equal(capture?.path, 'src/popup/main.ts')
  assert.equal(capture?.line, 2)
  assert.equal(capture?.sourceHash, sha256(MAPPED_SOURCE_TEXT))
  assert.equal(capture?.sourceBytes, Buffer.byteLength(MAPPED_SOURCE_TEXT))
  assert.equal(
    capture?.debuggerSnapshot.frames[0]?.source?.text,
    MAPPED_SOURCE_TEXT,
  )
})
