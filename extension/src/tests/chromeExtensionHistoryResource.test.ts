import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import type { ChromeExtensionHistorySink } from '../chromeExtensionHistorySink'
import { CHROME_EXTENSION_PROFILE } from '../constants'
import { readResource } from '../resources'

import { createHarness } from './helpers'
import {
  capturedStop,
  extensionIdentity,
  pngOf,
} from './utils/chromeExtensionHistoryFixture'
import { FakeChromeExtensionRuntime } from './utils/fakeChromeExtensionRuntime'
import { openServerRepository } from './utils/nodeServerHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { chromeExtensionConfigurationOf } from './utils/startFakeChromeExtensionRun'

before(async () => {
  await realProcessStart(process.pid)
})

/** A fake run whose preparation starts the history the service handed it, as the real run does once its declaration resolved. */
class HistoryFakeExtensionRuntime extends FakeChromeExtensionRuntime {
  beginHistory?: (
    identity: ReturnType<typeof extensionIdentity>,
  ) => Promise<ChromeExtensionHistorySink | undefined>
  history?: ChromeExtensionHistorySink
  /** What the declaration of this run says beside the ordinary one. */
  declared: Partial<ReturnType<typeof extensionIdentity>> = {}

  override async prepare(): Promise<void> {
    this.history = await this.beginHistory?.({
      ...extensionIdentity(),
      ...this.declared,
    })
    await super.prepare()
  }
}

/** Starts a run on a service whose learning storage is the given repository. */
async function startRecordedRun(
  context: Parameters<typeof openServerRepository>[0],
  repositoryOptions: Parameters<typeof openServerRepository>[1] = {},
  declared: HistoryFakeExtensionRuntime['declared'] = {},
) {
  const harness = await createHarness()
  context.after(() => harness.close())
  const { repository } = await openServerRepository(context, repositoryOptions)
  harness.service.nodeHistoryRepository = repository
  harness.service.nodeHistoryStore = repository.testHistories
  const run = new HistoryFakeExtensionRuntime()
  run.declared = declared
  harness.service.environment.createChromeExtensionRun = async (input) => {
    run.beginHistory = input.beginHistory
    return run
  }
  const receipt = harness.service.start({
    instanceId: harness.service.instanceId,
    profile: CHROME_EXTENSION_PROFILE,
    key: 'history',
    configuration: chromeExtensionConfigurationOf(harness),
  })
  const record = harness.service.record(receipt)
  await record.preparation
  return { harness, run, record, repository }
}

/** Reads a run resource or a history resource as the chat does. */
async function readJson(
  harness: Awaited<ReturnType<typeof createHarness>>,
  uri: string,
) {
  const resource = await readResource(harness.service, uri)
  if (!('text' in resource)) throw new Error('The resource is text.')
  return JSON.parse(resource.text)
}

/** Reads a paged history resource whose content fits one page and parses the JSON it carries. */
async function readPagedJson(
  harness: Awaited<ReturnType<typeof createHarness>>,
  uri: string,
) {
  const page = await readJson(harness, uri)
  assert.equal(page.complete, true)
  return JSON.parse(page.content)
}

// protects=the run resource names the recording history and where its events are read, then the sealed history and the codes its capture misses; fails_when=history, historyUri or captureMissing is absent or wrong; no_claim=learningCoverage and save actions (the save path)
test('the run resource reads recording while the run lives and sealed with its capture codes after the stop', async (context) => {
  // Arrange
  const { harness, run, record } = await startRecordedRun(context)
  const studyId = `${harness.service.instanceId}_${record.id}`
  const runUri = harness.service.uri(record.id)

  // Act
  const live = (await readJson(harness, runUri)).chromeExtension
  run.history?.pauseOpened({
    pauseId: `${record.id}:1:page:1`,
    generation: 1,
    context: 'page',
    stopIndex: 1,
    targetUrl: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html',
    workerGeneration: 0,
  })
  run.history?.captured(
    `${record.id}:1:page:1`,
    capturedStop({ stopIndex: 1, context: 'page' }),
  )
  await harness.service.stop({
    instanceId: harness.service.instanceId,
    runId: record.id,
  })
  const ended = (await readJson(harness, runUri)).chromeExtension

  // Assert
  assert.equal(live.history, 'recording')
  assert.equal(live.historyUri, `codebook://node-history/${studyId}`)
  assert.equal(live.captureMissing, undefined)
  assert.equal(ended.history, 'sealed')
  assert.deepEqual(ended.captureMissing, [
    'EXTENSION_HISTORY_STOP_NOT_REACHED',
    'EXTENSION_HISTORY_RESULT_MISSING',
    'EXTENSION_HISTORY_FILMSTRIP_MISSING',
  ])
})

// Value: protects=a chat that saves the explanation later knows at which size the page ran; fails_when=the overview of the history drops the declared size, or names one that nobody declared; no_claim=the picture sizes
test('the overview of a history names the declared size of its page, and none when the run declared none', async (context) => {
  // Arrange
  const surface = { kind: 'page', path: 'options.html' } as const
  const phone = await startRecordedRun(
    context,
    {},
    { surface, viewport: { width: 390, height: 844 } },
  )
  const ordinary = await startRecordedRun(context, {}, { surface })
  const overviewOf = async ({
    harness,
    run,
    record,
  }: typeof phone): Promise<{ viewport?: unknown }> => {
    run.history?.operationBegun?.({ index: 1, kind: 'click', title: 'Save' })
    run.history?.operationEnded?.(1, 'done')
    await harness.service.stop({
      instanceId: harness.service.instanceId,
      runId: record.id,
    })
    return readPagedJson(
      harness,
      `codebook://node-history/${harness.service.instanceId}_${record.id}`,
    )
  }
  // Act
  const ofPhone = await overviewOf(phone)
  const ofOrdinary = await overviewOf(ordinary)
  // Assert
  assert.deepEqual(ofPhone.viewport, { width: 390, height: 844 })
  assert.equal('viewport' in ofOrdinary, false)
})

// protects=a run that ends before any declared stop pauses removed its empty history at the seal, so the resource names no URI that answers NOT_FOUND and says nothing was recorded; fails_when=historyUri is returned for the removed history or the history reads sealed; no_claim=the save refusal text
test('a run that ends before any stop reports its removed empty history as unavailable with no history URI', async (context) => {
  // Arrange
  const { harness, record } = await startRecordedRun(context)
  const runUri = harness.service.uri(record.id)

  // Act
  await harness.service.stop({
    instanceId: harness.service.instanceId,
    runId: record.id,
  })
  const ended = (await readJson(harness, runUri)).chromeExtension

  // Assert
  assert.equal(ended.history, 'unavailable')
  assert.equal(ended.historyUri, undefined)
  assert.equal(ended.historyIssue.code, 'HISTORY_UNAVAILABLE')
  assert.equal(
    ended.historyIssue.message,
    'No stop paused and no operation was performed, so there is nothing to replay.',
  )
})

// protects=the history's events resource lists the journal without debugger snapshots, source text or absolute paths, and one entry's detail returns it whole; fails_when=the list carries a snapshot, the learning-storage path, or the detail is missing; no_claim=frame bytes (the history holds none in this run)
test('the history events resource is lean and carries no snapshot or storage path', async (context) => {
  // Arrange
  const { harness, run, record, repository } = await startRecordedRun(context)
  const studyId = `${harness.service.instanceId}_${record.id}`
  run.history?.pauseOpened({
    pauseId: `${record.id}:1:page:1`,
    generation: 1,
    context: 'page',
    stopIndex: 1,
    targetUrl: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html',
    workerGeneration: 0,
  })
  run.history?.captured(
    `${record.id}:1:page:1`,
    capturedStop({ stopIndex: 1, context: 'page' }),
  )
  await harness.service.stop({
    instanceId: harness.service.instanceId,
    runId: record.id,
  })

  // Act
  const events = await readPagedJson(
    harness,
    `codebook://node-history/${studyId}/events`,
  )
  const detail = await readPagedJson(
    harness,
    `codebook://node-history/${studyId}/events/2`,
  )
  const captureState = await readPagedJson(harness, detail.debuggerSnapshotUri)
  const top = await readPagedJson(harness, `codebook://node-history/${studyId}`)

  // Assert
  const eventsText = JSON.stringify(events)
  assert.equal(eventsText.includes('debuggerSnapshot'), false)
  assert.equal(
    eventsText.includes(repository.extensionHistories.learningDirectory),
    false,
  )
  assert.equal(events[1].type, 'capture')
  assert.equal(detail.type, 'capture')
  assert.equal('debuggerSnapshot' in detail, false)
  assert.equal(detail.frames[0].name, 'onClick')
  assert.equal(captureState.debuggerSnapshot.frames[0].name, 'onClick')
  assert.equal(top.profile, 'chrome-extension')
  assert.equal(top.status, 'partial')
  // A step that cites the stop has to name its context.
  assert.deepEqual(
    top.citableEvents.map((event: Record<string, unknown>): unknown[] => [
      event.sequence,
      event.type,
      event.path,
      event.line,
      event.sourceHash,
      event.context,
    ]),
    [
      [2, 'stop', detail.path, detail.line, detail.sourceHash, 'page'],
      [4, 'result', undefined, undefined, undefined, undefined],
    ],
  )
})

// protects=a run started on a full library runs live unrecorded: history unavailable with the full-library sentence as its issue; fails_when=the run is refused, or history reads recording or lacks the sentence; no_claim=the save refusal (the save path)
test('a run on a full library goes on unrecorded and the resource says unavailable with the full-library sentence', async (context) => {
  // Arrange, Act
  const { harness, run, record } = await startRecordedRun(context, { limit: 0 })
  const state = (await readJson(harness, harness.service.uri(record.id)))
    .chromeExtension

  // Assert
  assert.equal(run.history, undefined)
  assert.equal(state.history, 'unavailable')
  assert.equal(state.historyIssue.code, 'HISTORY_UNAVAILABLE')
  assert.match(state.historyIssue.message, /^Study library is full\./)
  assert.equal(state.historyUri, undefined)
})

// protects=the history resources the chat reads hold no frame bytes and no absolute path even when the history has filmstrip frames; fails_when=an event, the detail of a frame event or the top resource carries a base64 PNG, a data URL, the learning-storage path or a home or drive path; no_claim=masking of debugger values (their own tests)
test('the history resources carry no frame bytes and no absolute paths for a history with recorded frames', async (context) => {
  // Arrange
  const { harness, run, record, repository } = await startRecordedRun(context)
  const studyId = `${harness.service.instanceId}_${record.id}`
  run.history?.frameObserver.frame({
    data: pngOf(720, 640, 'resource').toString('base64'),
    elapsedMs: run.history.frameObserver.elapsedMs(),
    kind: 'stream',
  })
  run.history?.pauseOpened({
    pauseId: `${record.id}:1:page:1`,
    generation: 1,
    context: 'page',
    stopIndex: 1,
    targetUrl: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html',
    workerGeneration: 0,
  })
  run.history?.captured(
    `${record.id}:1:page:1`,
    capturedStop({ stopIndex: 1, context: 'page' }),
  )
  await harness.service.stop({
    instanceId: harness.service.instanceId,
    runId: record.id,
  })

  // Act
  const events = await readPagedJson(
    harness,
    `codebook://node-history/${studyId}/events`,
  )
  const everyEvent: unknown[] = []
  for (const [index] of events.entries()) {
    const detail = await readPagedJson(
      harness,
      `codebook://node-history/${studyId}/events/${index + 1}`,
    )
    everyEvent.push(detail)
    // A capture's whole state stands at an address of its own.
    if (detail.debuggerSnapshotUri)
      everyEvent.push(await readPagedJson(harness, detail.debuggerSnapshotUri))
  }
  const top = await readPagedJson(harness, `codebook://node-history/${studyId}`)

  // Assert
  const text = JSON.stringify([events, everyEvent, top])
  assert.ok(events.some((event: { type: string }) => event.type === 'frame'))
  assert.equal(text.includes('iVBOR'), false)
  assert.equal(text.includes('data:image'), false)
  assert.equal(
    text.includes(repository.extensionHistories.learningDirectory),
    false,
  )
  assert.equal(/\/Users\/|\/home\/|[A-Za-z]:\\\\/.test(text), false)
})

// Value: protects=a chat that explains a run without a pause finds what was done, by number, kind and title, with the sequence that a step cites; fails_when=an operation is missing from the citable events, or a title that holds a cookie is served as it was saved; no_claim=the masking when a run records (ownedChromeExtensionRunOperations.test.ts)
test('the history lists the operations that a step may cite, without a cookie in a title', async (context) => {
  // Arrange
  const { harness, run, record } = await startRecordedRun(context)
  const studyId = `${harness.service.instanceId}_${record.id}`
  run.history?.operationBegun?.({
    index: 1,
    kind: 'contextmenu',
    title: 'Open the menu',
  })
  run.history?.operationEnded?.(1, 'done')
  run.history?.operationBegun?.({
    index: 2,
    kind: 'text',
    title: 'sid=abc; theme=dark',
  })
  await harness.service.stop({
    instanceId: harness.service.instanceId,
    runId: record.id,
  })

  // Act
  const state = (await readJson(harness, harness.service.uri(record.id)))
    .chromeExtension
  const top = await readPagedJson(harness, `codebook://node-history/${studyId}`)
  const events = await readPagedJson(
    harness,
    `codebook://node-history/${studyId}/events`,
  )

  // Assert
  assert.equal(state.history, 'sealed')
  assert.equal(state.historyIssue, undefined)
  assert.deepEqual(
    top.citableEvents
      .slice(0, 1)
      .map(({ elapsedMs: _elapsedMs, ...event }: Record<string, unknown>) => ({
        ...event,
      })),
    [
      {
        sequence: 1,
        type: 'operation',
        index: 1,
        kind: 'contextmenu',
        title: 'Open the menu',
      },
    ],
  )
  assert.deepEqual(
    events.map(({ type, title }: Record<string, unknown>) => [type, title]),
    [
      ['operation', 'Open the menu'],
      ['operation-end', undefined],
      ['operation', '[masked]'],
      ['result', undefined],
    ],
  )
  assert.equal(JSON.stringify(top).includes('sid=abc'), false)
})
