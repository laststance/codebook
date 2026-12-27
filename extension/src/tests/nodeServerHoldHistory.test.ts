import assert from 'node:assert/strict'
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import {
  nodeServerHistoryEntrySchema,
  type NodeServerHistoryEntryInput,
} from '../nodeServerHistorySchemas'
import { NodeServerHistorySinkImpl } from '../nodeServerHistorySink'
import { assertKnownHistoryFormat } from '../utils/assertKnownHistoryFormat'
import { buildServerReplayModel } from '../utils/buildServerReplayModel'
import { describeServerEventRow } from '../utils/describeNodeServerReplay'
import { HeldServerHistory } from '../utils/heldServerHistory'
import { nodeServerHistoryHeaderFormatOf } from '../utils/nodeServerHistoryHeaderFormat'
import {
  acceptNodeServerEntry,
  newNodeServerJournalProgress,
} from '../utils/nodeServerJournalRules'
import { readServerHistoryResource } from '../utils/readServerHistoryResource'

import { defer } from './utils/defer'
import {
  nodeServerHistoryHeader,
  openServerRepository,
  SERVER_WORKSPACE_KEY,
} from './utils/nodeServerHistoryFixture'
import { readyHarness, sendRequest, until } from './utils/nodeServerRunHarness'
import { runMasks } from './utils/runMasks'
import { VERDICTS, viewAt } from './utils/serverReplayModelOf'
import { debuggerCapture } from './utils/serverRunCapture'

/** An answer as the run hands it to its history. */
const ANSWER = {
  status: 200,
  contentType: 'application/json',
  body: '{"total":8}',
  bodyBytes: 11,
  readCut: false,
  elapsedMs: 40,
}

/** Starts a real history of a run of one request, whose first stop goes on by itself or holds; a second one holds. */
async function startHistory(
  t: TestContext,
  options: { hold?: 'record'; declaredStops?: number } = {},
) {
  const { repository, learningDirectory } = await openServerRepository(t)
  const plain = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY, {
    declaredStops: options.declaredStops ?? 1,
  })
  const { configuration } = plain
  const header = options.hold
    ? {
        ...plain,
        configuration: {
          ...configuration,
          source: { ...configuration.source, hold: options.hold },
        },
      }
    : plain
  const writer = await repository.serverHistories.start(header)
  const sink = new NodeServerHistorySinkImpl({
    writer,
    sanitize: (text) => text,
  })
  const { studyId } = header
  const headerFile = join(
    learningDirectory,
    'node-servers.v1',
    studyId,
    'header.json',
  )
  return {
    sink,
    writer,
    headerFile,
    /** The header's format as its file has it now. */
    formatOnDisk: async (): Promise<unknown> =>
      JSON.parse(await readFile(headerFile, 'utf8')).formatVersion,
    /** Seals the history and reads it as a reloaded window does. */
    reopen: async () => {
      sink.flush()
      await writer.seal({ elapsedMs: 20_000, reason: 'stopped' })
      const { repository: reloaded } = await openServerRepository(t, {
        learningDirectory,
      })
      const { serverHistories } = reloaded
      return {
        history: await serverHistories.read(studyId),
        serverHistories,
        studyId,
      }
    },
  }
}

/** Reads the events of a saved history as a chat does. */
async function listedEvents({
  serverHistories,
  studyId,
}: Awaited<
  ReturnType<Awaited<ReturnType<typeof startHistory>>['reopen']>
>): Promise<Record<string, unknown>[]> {
  const events = await readServerHistoryResource(
    serverHistories,
    studyId,
    'events',
  )
  assert.ok('text' in events)
  return JSON.parse(JSON.parse(events.text).content)
}

/** Reports one request that reached its stop at 60 ms. */
function reportStop(sink: NodeServerHistorySinkImpl): void {
  sink.openRequest(10, { method: 'POST', path: '/api/items', bodyBytes: 14 })
  sink.markRequestSent(11)
  sink.stop(60, { declaredStopIndex: 0 }, 1, debuggerCapture(), {
    attribution: 'request',
  })
}

// protects=the replay of a recorded stop: it is written before the server goes on, so how long it held the server follows as an entry of its own, and the learner reads it at the stop; fails_when=the time is lost at a reload, or a stop that went on by itself reads like one that somebody continued; no_claim=the pane that draws the line
test('a saved recorded stop says after a reload how long the server stood there and that it ran on by itself', async (t) => {
  // Arrange
  const { sink, reopen } = await startHistory(t, { hold: 'record' })
  reportStop(sink)

  // Act
  sink.stopHeld(190, { generation: 1, heldMs: 130, until: 'went-on' })
  sink.response(200, { ...ANSWER, heldMs: 130 })
  const { history } = await reopen()

  // Assert
  assert.equal(history.status, 'complete')
  const model = buildServerReplayModel(history, VERDICTS)
  const stop = model.events.find((event) => event.type === 'stop')
  const response = model.events.find((event) => event.type === 'response')
  assert.ok(stop)
  assert.ok(response)
  assert.equal(
    describeServerEventRow(stop, model).body,
    'handler\nvalue:id: 7\nThe server stood here for 0.13 s while Codebook recorded this stop, then it ran on by itself.',
  )
  assert.equal(
    viewAt(model, response.sequence).response?.note,
    'Stops held the server for 0.1 s of this request.',
  )
})

// protects=a learner with an older Codebook in a second editor: it says that the replay needs a newer one, and a run without any of this keeps the format it had; fails_when=a run with such a stop is saved under a format an older Codebook takes for its own, or a plain run needs a newer Codebook; no_claim=the older build itself
test('a run with a stop that declares hold is saved in a format of its own, and a plain one in the format every version reads', async (t) => {
  // Arrange
  const recorded = await startHistory(t, { hold: 'record' })
  const plain = await startHistory(t)
  const { configuration } = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY)
  const source = { hold: 'record' }

  // Act
  reportStop(plain.sink)
  plain.sink.stopHeld(5_000, {
    generation: 1,
    heldMs: 4_940,
    until: 'continued',
  })
  plain.sink.response(5_010, { ...ANSWER, heldMs: 4_940 })
  const { history } = await plain.reopen()

  // Assert
  assert.equal(await recorded.formatOnDisk(), 10)
  assert.equal(await plain.formatOnDisk(), 2)
  assert.equal(history.status, 'complete')
  assert.equal(
    history.entries.some(
      (entry) => entry.type === 'stop-held' || 'heldMs' in entry,
    ),
    false,
  )
  assert.equal(
    nodeServerHistoryHeaderFormatOf({ ...configuration, source, signIn: {} }),
    11,
  )
  assert.throws(
    () => assertKnownHistoryFormat({ formatVersion: 10 }, 9),
    /Recorded by a newer Codebook; update Codebook to open it\./,
  )
  recorded.writer.abandon()
})

// protects=the replay of a plain run whose stops made its request fail, the case the whole thing is about: it says so, although its declaration names nothing new; fails_when=the replay shows the 500 as the application's own word, or the history cannot be read back; no_claim=which cause the failure had
test('a plain run whose request answered 500 after a hold of 3 s or more says so in its replay', async (t) => {
  // Arrange
  const { sink, formatOnDisk, reopen } = await startHistory(t)
  reportStop(sink)
  const formatBefore = await formatOnDisk()

  // Act
  sink.stopHeld(14_960, { generation: 1, heldMs: 14_900, until: 'continued' })
  sink.response(14_970, { ...ANSWER, status: 500, heldMs: 14_900 })
  const reopened = await reopen()
  const { history } = reopened

  // Assert
  assert.equal(formatBefore, 2)
  assert.equal(await formatOnDisk(), 10)
  assert.equal(history.status, 'complete')
  const model = buildServerReplayModel(history, VERDICTS)
  const response = model.events.find((event) => event.type === 'response')
  assert.ok(response)
  assert.equal(
    viewAt(model, response.sequence).response?.note,
    "Stops held the server for 14.9 s of this request, and the application's own limits (timeouts, deadlines) went on meanwhile; Codebook cannot tell whether that changed the outcome.",
  )
  const listed = await listedEvents(reopened)
  assert.equal(listed.find(({ type }) => type === 'response')?.heldMs, 14_900)
})

// protects=one story of each hold: a journal tells it once, for a stop it holds, and only under a header that announces it; fails_when=a reader accepts a second end, the end of a stop that is not there, or a hold in an older format; no_claim=the words of the refusal
test('a journal refuses the end of a hold without its stop, a second one, and any time of a hold in an older format', async (t) => {
  // Arrange
  const held: NodeServerHistoryEntryInput = {
    type: 'stop-held',
    elapsedMs: 200,
    generation: 1,
    heldMs: 130,
    until: 'went-on',
  }
  const told = await startHistory(t, { hold: 'record' })
  const untold = await startHistory(t, { hold: 'record' })
  for (const { sink } of [told, untold]) reportStop(sink)

  // Act
  await told.writer.appendEntry(held)
  const refusals = [
    told.writer.appendEntry(held),
    untold.writer.appendEntry({ ...held, generation: 2 }),
  ]
  const readInFormat8 = (entry: object): void =>
    acceptNodeServerEntry(
      newNodeServerJournalProgress(),
      nodeServerHistoryEntrySchema.parse({ ...entry, sequence: 1 }),
      { formatVersion: 8, declaredStops: [] },
    )
  const answerOfAHeldRequest = {
    type: 'response',
    elapsedMs: 200,
    status: 200,
    contentType: null,
    body: '',
    bodyBytes: 0,
    readCut: false,
    location: null,
    requestDurationMs: 190,
    heldMs: 130,
  }

  // Assert
  await assert.rejects(refusals[0]!, /tells the hold of no standing stop/)
  await assert.rejects(refusals[1]!, /tells the hold of no standing stop/)
  for (const entry of [held, answerOfAHeldRequest])
    assert.throws(
      () => readInFormat8(entry),
      /holds a fact of API 1\.72 without a format 10 header/,
    )
  for (const { writer } of [told, untold]) writer.abandon()
})

// protects=a stop recorded while the history waits for an answer that names a secret: the entries are written later, in the order and with the times they had; fails_when=the end of the hold is lost or stands before its stop; no_claim=what is masked
test('a history that waits for an answer keeps the end of a hold behind its stop', async (t) => {
  // Arrange
  const { sink, reopen } = await startHistory(t, { hold: 'record' })
  const waiting = new HeldServerHistory(sink, runMasks())
  waiting.openRequest(10, { method: 'GET', path: '/', bodyBytes: 0 })
  waiting.markRequestSent(11)
  waiting.stop(60, { declaredStopIndex: 0 }, 1, debuggerCapture(), {
    attribution: 'request',
  })
  waiting.stopHeld(190, { generation: 1, heldMs: 130, until: 'went-on' })

  // Act
  const takesStops = !waiting.takesNothing()
  waiting.release()
  waiting.response(200, { ...ANSWER, heldMs: 130 })
  const { history } = await reopen()

  // Assert
  assert.equal(takesStops, true)
  assert.deepEqual(
    history.entries.map(({ type, elapsedMs }) => [type, elapsedMs]),
    [
      ['request', 10],
      ['request-sent', 11],
      ['source', 60],
      ['stop', 60],
      ['stop-held', 190],
      ['response', 200],
      ['end', 20_000],
    ],
  )
})

// Value: protects=the time of an answer that waits for one stop while the hold of another ends: the end of that hold was written first and pulled the answer to its own later time; fails_when=the hold is told ahead of the answer that came before it, at once or in a history that waits; why_new=an answer never waited while a hold ended; seam=the sink over a real store, alone and behind the history that waits
test('the end of a hold is told behind an answer that came before it and still waits for another stop', async (t) => {
  for (const isWaiting of [false, true]) {
    // Arrange
    const { sink, reopen } = await startHistory(t, { hold: 'record' })
    const held = new HeldServerHistory(sink, runMasks())
    const history = isWaiting ? held : sink
    history.openRequest(10, { method: 'GET', path: '/', bodyBytes: 0 })
    history.stop(60, { declaredStopIndex: 0 }, 1, debuggerCapture(), {
      attribution: 'request',
    })
    const otherStop = defer<void>()

    // Act
    history.response(200, ANSWER, otherStop.promise)
    history.stopHeld(420, { generation: 1, heldMs: 360, until: 'went-on' })
    otherStop.resolve()
    await new Promise((resolve) => setImmediate(resolve))
    held.release()
    const { history: saved } = await reopen()

    // Assert
    assert.deepEqual(
      saved.entries.slice(-3).map(({ type, elapsedMs }) => [type, elapsedMs]),
      [
        ['response', 200],
        ['stop-held', 420],
        ['end', 20_000],
      ],
    )
  }
})

// protects=the learner of a run whose history ended early: its recorded stops hold from then on; fails_when=a history that was sealed, or could not write an entry, still says that it takes stops; no_claim=the disk's own failure
test('a history that was sealed, failed or given up says that it takes nothing more', async (t) => {
  // Arrange
  const sealed = await startHistory(t, { hold: 'record' })
  const failed = await startHistory(t, { hold: 'record' })
  const abandoned = await startHistory(t, { hold: 'record' })
  reportStop(sealed.sink)
  const whileOpen = sealed.sink.takesNothing()

  // Act
  await sealed.reopen()
  // A stop before any request is a report the journal cannot place.
  failed.sink.stop(5, { declaredStopIndex: 0 }, 1, debuggerCapture())
  const inTheTurnOfTheFailure = failed.sink.takesNothing()
  await abandoned.writer.abandon()

  // Assert
  assert.equal(whileOpen, false)
  assert.equal(sealed.sink.takesNothing(), true)
  assert.equal(inTheTurnOfTheFailure, true)
  assert.equal(abandoned.sink.takesNothing(), true)
  failed.writer.abandon()
})

// Value: protects=a chat that explains a saved run in a later session: it reads at the stop itself that the server did not wait there and for how long it stood, and behind a request that broke how long stops held it, as the learner reads in the replay; fails_when=the events list or the stop's own answer leaves the hold out, or a plain run's stop gains a field; why_new=review of 0.2.200: only the learner's list told it; seam=none; no_claim=how a chat words it
test('a chat reads at a saved stop how long it held the server and what ended that, and the same hold behind a request that broke', async (t) => {
  // Arrange
  const { sink, reopen } = await startHistory(t, { hold: 'record' })
  const plain = await startHistory(t)
  for (const each of [sink, plain.sink]) {
    reportStop(each)
    each.stopHeld(190, { generation: 1, heldMs: 130, until: 'went-on' })
    each.failRequest(200, 'REQUEST_FAILED', 'Reset.', undefined, 1, 130)
  }

  // Act
  const reopened = await reopen()
  const listed = await listedEvents(reopened)
  const listedOfAPlainRun = await listedEvents(await plain.reopen())
  const detail = await readServerHistoryResource(
    reopened.serverHistories,
    reopened.studyId,
    'events/4',
  )

  // Assert
  const holdOf = (events: Record<string, unknown>[], type: string) => {
    const { heldMs, until } = events.find((event) => event.type === type) ?? {}
    return { heldMs, until }
  }
  assert.deepEqual(holdOf(listed, 'stop'), { heldMs: 130, until: 'went-on' })
  assert.deepEqual(holdOf(listed, 'request-failed'), {
    heldMs: 130,
    until: undefined,
  })
  assert.ok('text' in detail)
  const stop = JSON.parse(JSON.parse(detail.text).content)
  assert.deepEqual(
    [stop.type, stop.heldMs, stop.until],
    ['stop', 130, 'went-on'],
  )
  for (const event of listedOfAPlainRun)
    assert.equal('heldMs' in event || 'until' in event, false, `${event.type}`)
})

// Value: protects=a replay whose files stay readable when the disk refuses the newer header a long hold needs: everything before the answer opens, and the seal says that the history ended early; fails_when=the answer is written before the header that announces it, so the journal holds an entry its header does not know and the replay cannot be opened; why_new=review of 0.2.200: no test held the order of the two writes; seam=the header's file is made a folder while the answer is written, so its replacement fails and the journal's append would not; no_claim=a crash of the editor itself
test('an answer whose newer header cannot be written is left out, and the replay opens with everything before it', async (t) => {
  // Arrange
  const { sink, writer, headerFile, formatOnDisk, reopen } =
    await startHistory(t)
  reportStop(sink)
  // The entries so far are on disk once this one is.
  await writer.appendOutput({ elapsedMs: 61, channel: 'stdout', text: 'late' })
  await rename(headerFile, `${headerFile}.kept`)
  await mkdir(join(headerFile, 'in-the-way'), { recursive: true })

  // Act
  const refusal = await writer
    .appendResponse({
      ...{ elapsedMs: 14_970, status: 500, contentType: null, body: 'TIMEOUT' },
      ...{ bodyBytes: 7, readCut: false, location: null },
      requestDurationMs: 14_960,
      heldMs: 14_900,
    })
    .catch((error: unknown) => error)
  // not cleanup: the folder that stood in the way makes room for the header again.
  await rm(headerFile, { recursive: true })
  await rename(`${headerFile}.kept`, headerFile)
  const { history } = await reopen()

  // Assert
  assert.ok(refusal instanceof Error)
  assert.equal(await formatOnDisk(), 2)
  assert.equal(history.status, 'partial')
  assert.deepEqual(
    history.entries.map(({ type }) => type),
    ['request', 'request-sent', 'source', 'stop', 'output'],
  )
})

// Value: protects=a learner who ends a run at a stop: the replay says that the server stood there until then, and not that somebody continued it; fails_when=the run ends without telling the hold, or tells it as continued; why_new=review of 0.2.200: no server test held this end; seam=the run's hand-moved debugger and clock over a real saved history; no_claim=a Continue that was on its way (nodeServerRecordOnly.test.ts)
test('a run that is stopped while the server stands at a stop says in its replay that it stood there until the run ended', async (t) => {
  // Arrange
  const { sink, reopen } = await startHistory(t, {
    hold: 'record',
    declaredStops: 2,
  })
  const harness = await readyHarness({
    stops: 2,
    recording: [true, false],
    history: sink,
    capture: () => debuggerCapture({ line: 3 }),
  })
  await sendRequest(harness)
  harness.debug.hit(1)
  await until(harness, ({ state }) => state === 'paused')
  harness.clock.advance(12_000)

  // Act
  await harness.run.stop()
  const { history } = await reopen()

  // Assert
  const model = buildServerReplayModel(history, VERDICTS)
  const stop = model.events.find((event) => event.type === 'stop')
  assert.ok(stop)
  assert.equal(
    describeServerEventRow(stop, model).body,
    'handler\nvalue:id: 7\nThe server stood here for 12.00 s, until the run ended.',
  )
})
