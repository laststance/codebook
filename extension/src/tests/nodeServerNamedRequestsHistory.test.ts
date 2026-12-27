import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { nodeServerConfigSchema } from '../nodeServerConfigSchemas'
import type { NodeServerHistoryEntryInput } from '../nodeServerHistorySchemas'
import {
  describeServerEventRow,
  describeServerPosition,
} from '../utils/describeNodeServerReplay'
import { evaluateNodeServerLearning } from '../utils/evaluateNodeServerLearning'
import { isResponseStillOpen } from '../utils/isResponseStillOpen'
import { presentServerHistory } from '../utils/presentServerHistory'
import { projectServerSection } from '../utils/projectServerSection'

import {
  nodeServerHistoryHeader,
  openServerRepository,
  SERVER_WORKSPACE_KEY,
  serverStopCapture,
} from './utils/nodeServerHistoryFixture'
import { viewAt } from './utils/serverReplayModelOf'

/** Starts a history whose run declares a POST, then a second one with a header. */
async function twoRequestHistory(t: TestContext) {
  const { repository } = await openServerRepository(t)
  const plain = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY)
  const configuration = nodeServerConfigSchema.parse({
    ...plain.configuration,
    additionalRequests: [
      { method: 'GET', path: '/again', headers: { 'x-tenant': 'b' } },
    ],
  })
  const header = { ...plain, configuration }
  const writer = await repository.serverHistories.start(header)
  return { repository, writer, studyId: header.studyId }
}

const RESPONSE = {
  type: 'response',
  status: 200,
  contentType: 'text/plain',
  body: 'ok',
  bodyBytes: 2,
  readCut: false,
  location: null,
  requestDurationMs: 5,
} as const

/** The entries of a run whose first request stays open while the second is answered. */
const OVERLAPPING: NodeServerHistoryEntryInput[] = [
  {
    type: 'request',
    elapsedMs: 10,
    attempt: 1,
    requestNumber: 1,
    method: 'POST',
    path: '/api/items',
    bodyBytes: 14,
  },
  { type: 'request-sent', elapsedMs: 11, attempt: 1 },
  {
    type: 'response-started',
    elapsedMs: 30,
    requestNumber: 1,
    status: 200,
    contentType: 'text/plain',
    headers: { 'cache-control': 'no-store' },
  },
  { type: 'output', elapsedMs: 40, channel: 'stdout', text: 'working\n' },
  {
    type: 'request',
    elapsedMs: 50,
    attempt: 2,
    requestNumber: 2,
    method: 'GET',
    path: '/again',
    bodyBytes: 0,
  },
  { type: 'request-sent', elapsedMs: 51, attempt: 2 },
  { ...RESPONSE, elapsedMs: 60, requestNumber: 2, status: 503 },
  {
    ...RESPONSE,
    elapsedMs: 90,
    requestNumber: 1,
    readCut: true,
    stillOpen: true,
    requestDurationMs: 20,
  },
]

/** The first request of {@link OVERLAPPING} up to its answer's headers. */
const STREAMING = OVERLAPPING.slice(0, 3)

/** Saves the entries as one ended history and opens its replay. */
async function replayOf(
  t: TestContext,
  entries: readonly NodeServerHistoryEntryInput[],
) {
  const { repository, writer, studyId } = await twoRequestHistory(t)
  for (const entry of entries) await writer.appendEntry(entry)
  await writer.seal({ elapsedMs: 100, reason: 'stopped' })
  const history = await repository.serverHistories.read(studyId)
  const summary = await repository.serverHistories.summarize(studyId)
  return { summary, ...presentServerHistory(history, summary) }
}

// protects=the replay of two overlapping requests: each moment shows its own request and answer, and a stream's status from the moment it had one; fails_when=the first answer is shown for both, the stream reads unanswered until the end, or the declared header is lost; no_claim=how the pane draws it
test('a replay of two overlapping requests shows each moment with its own request and answer', async (t) => {
  // Arrange
  const { repository, writer, studyId } = await twoRequestHistory(t)
  for (const entry of OVERLAPPING) await writer.appendEntry(entry)
  await writer.seal({ elapsedMs: 100, reason: 'stopped' })
  // Act
  const history = await repository.serverHistories.read(studyId)
  const summary = await repository.serverHistories.summarize(studyId)
  const replay = presentServerHistory(history, summary)
  const { model } = replay
  const whileFirstStreams = viewAt(model, 4)
  const atSecondAnswer = viewAt(model, 7)
  const atTheEnd = viewAt(model, 8)
  const section = projectServerSection({
    replay,
    selectedStopVerified: false,
    applicationClosed: false,
  })
  const second = model.events.find((event) => event.sequence === 5)
  // Assert
  assert.equal(
    whileFirstStreams.request?.line,
    'POST /api/items · request 1 of 2',
  )
  assert.equal(
    whileFirstStreams.response?.state,
    'Response 200 · text/plain · still open',
  )
  assert.equal(
    whileFirstStreams.response?.note,
    'cache-control: no-store · The body was still arriving at this moment. The response event holds what arrived.',
  )
  assert.equal(atSecondAnswer.request?.line, 'GET /again · request 2 of 2')
  assert.equal(
    atSecondAnswer.request?.claim,
    'Request sent by Codebook · request 1 still open · x-tenant: b',
  )
  assert.equal(atSecondAnswer.response?.state, 'Response 503 · text/plain')
  assert.equal(atTheEnd.request?.line, 'POST /api/items · request 1 of 2')
  assert.equal(
    atTheEnd.response?.state,
    'Response 200 · text/plain · still open',
  )
  assert.equal(
    section.verdict,
    'Request 1: Response 200 · still open; request 2: Response 503',
  )
  assert.ok(second)
  assert.equal(
    describeServerPosition(second, model),
    'Request · request 2 · 0.05 s',
  )
  assert.equal(
    describeServerEventRow(second, model).body,
    'GET /again\nx-tenant: b',
  )
})

// protects=what a history of several requests lacks is said by request; fails_when=a request that was never sent, or never answered, leaves the capture complete or is not named; no_claim=the learner's own judgement of a partial replay
test('a run that ended before its second request says so and is not complete', async (t) => {
  // Arrange
  const { repository, writer, studyId } = await twoRequestHistory(t)
  for (const entry of OVERLAPPING.slice(0, 2)) await writer.appendEntry(entry)
  await writer.seal({ elapsedMs: 100, reason: 'stopped' })
  // Act
  const summary = await repository.serverHistories.summarize(studyId)
  // Assert
  assert.equal(summary?.captureComplete, false)
  assert.deepEqual(
    summary?.captureMissing
      .map(({ code, text }) => ({ code, text }))
      .slice(0, 2),
    [
      {
        code: 'SERVER_HISTORY_NO_RESPONSE_STOPPED',
        text: 'Request 1 (POST /api/items): No response was recorded: the run was stopped before the server answered.',
      },
      {
        code: 'SERVER_HISTORY_REQUEST_NOT_SENT',
        text: 'Request 2 (GET /again) was not sent.',
      },
    ],
  )
  assert.deepEqual(summary?.requests, [
    { requestLine: 'POST /api/items', answer: 'no response' },
    { requestLine: 'GET /again', answer: 'not sent' },
  ])
})

// protects=the learning verdict of several requests: one step per request, at its answer or where it was sent; fails_when=an unexplained second request reads as explained, or a request owes two steps; no_claim=the stops, which owe theirs as before
test('the explanation of two requests is complete once each is cited at its send or its answer', () => {
  // Arrange
  const entries = OVERLAPPING.map((entry, index) => ({
    ...entry,
    sequence: index + 1,
  }))
  // Act
  const onlyFirst = evaluateNodeServerLearning(entries, new Set([1]))
  const both = evaluateNodeServerLearning(entries, new Set([1, 7]))
  // Assert
  assert.deepEqual(onlyFirst, {
    coverage: 'partial',
    missing: [{ type: 'response', sequence: 7 }],
  })
  assert.deepEqual(both, { coverage: 'complete', missing: [] })
})

// protects=what the learner reads at a stop nobody can tie to one of two requests: both, each with its own answer; fails_when=the Application pane shows the newest request and its answer as the stop's; no_claim=which one it really was
test('a stop that two open requests may have reached shows both of them and claims neither', async (t) => {
  // Arrange
  const { repository, writer, studyId } = await twoRequestHistory(t)
  for (const entry of OVERLAPPING.slice(0, 6)) await writer.appendEntry(entry)
  await writer.appendStop({
    ...serverStopCapture({
      declaredStopIndex: 0,
      hit: 1,
      line: 2,
      elapsedMs: 55,
    }),
    cause: { attribution: 'timing', openRequests: [1, 2] },
  })
  await writer.appendEntry({
    type: 'output',
    elapsedMs: 58,
    channel: 'stdout',
    text: 'later\n',
  })
  await writer.seal({ elapsedMs: 100, reason: 'stopped' })
  // Act
  const history = await repository.serverHistories.read(studyId)
  const summary = await repository.serverHistories.summarize(studyId)
  const { model } = presentServerHistory(history, summary)
  const stop = model.events.find((event) => event.type === 'stop')
  assert.ok(stop)
  const shown = viewAt(model, stop.sequence)
  // Assert
  assert.deepEqual(shown.request, {
    line: 'Request 1 or 2: POST /api/items or GET /again',
    claim: 'Codebook cannot tell which of them reached this stop.',
  })
  assert.deepEqual(shown.response, {
    state:
      'Request 1: Response 200 · text/plain · still open; request 2: No response recorded yet at this moment.',
  })
  assert.equal(
    describeServerPosition(stop, model),
    'Stop 1 · request 1 or 2 · 0.06 s',
  )
})

// protects=what a refused attempt is: no open request, and no explanation of the one that was sent; fails_when=the replay lists it as still open, or citing it satisfies the request's step; no_claim=why it was refused
test('a refused attempt is neither open nor an explanation of the request that was sent after it', async (t) => {
  // Arrange
  const [first, sent, , , second, secondSent, answer] = OVERLAPPING
  assert.ok(first && sent && second && secondSent && answer)
  const refused = { ...second, elapsedMs: 30, attempt: 2 } as typeof second
  const entries = [
    first,
    sent,
    { ...RESPONSE, elapsedMs: 20, requestNumber: 1 } as const,
    refused,
    { type: 'output', elapsedMs: 31, channel: 'stdout', text: 'a\n' } as const,
    {
      type: 'request-withdrawn',
      elapsedMs: 32,
      attempt: 2,
      code: 'RUN_NOT_READY',
    } as const,
    { type: 'output', elapsedMs: 33, channel: 'stdout', text: 'b\n' } as const,
    { ...second, attempt: 3 } as typeof second,
    { ...secondSent, attempt: 3 } as typeof secondSent,
    answer,
  ]
  // Act
  const { model, summary } = await replayOf(t, entries)
  const numbered = entries.map((entry, index) => ({
    ...entry,
    sequence: index + 1,
  }))
  const citesRefused = evaluateNodeServerLearning(numbered, new Set([3, 4]))
  const citesSent = evaluateNodeServerLearning(numbered, new Set([3, 8]))
  // Assert
  assert.equal(
    viewAt(model, 5).request?.claim,
    'Request opened by Codebook; not sent yet at this moment.',
  )
  assert.equal(
    viewAt(model, 7).request?.claim,
    'Request not sent: RUN_NOT_READY · x-tenant: b',
  )
  assert.equal(viewAt(model, 3).request?.claim, 'Request sent by Codebook')
  assert.equal(summary?.requests?.[1]?.answer, '503')
  assert.deepEqual(citesRefused.missing, [{ type: 'response', sequence: 10 }])
  assert.equal(citesSent.coverage, 'complete')
})

// protects=the time of a response's headers and of its end, for a stream that ends by itself or breaks; fails_when=the status shows only from the last event on, or a broken stream reads as open; no_claim=when the server wrote the headers
test('a response shows its status from its headers on, whether it ends or breaks', async (t) => {
  // Arrange
  const failure = {
    type: 'request-failed',
    elapsedMs: 60,
    requestNumber: 1,
    code: 'REQUEST_FAILED',
    message: 'closed',
  } as const
  const output = OVERLAPPING[3]
  assert.ok(output)
  const story = [...STREAMING, output]
  // Act
  const ended = await replayOf(t, [
    ...story,
    { ...RESPONSE, elapsedMs: 60, requestNumber: 1 },
  ])
  const broken = await replayOf(t, [...story, failure])
  // Assert
  assert.equal(
    viewAt(ended.model, 4).response?.state,
    'Response 200 · text/plain · still open',
  )
  assert.equal(
    viewAt(ended.model, 5).response?.state,
    'Response 200 · text/plain',
  )
  assert.equal(
    viewAt(broken.model, 4).response?.note,
    'cache-control: no-store · The body was still arriving at this moment. What arrived was not recorded.',
  )
  assert.equal(
    viewAt(broken.model, 5).response?.state,
    'Request failed: REQUEST_FAILED',
  )
  assert.equal(broken.summary?.requests?.[0]?.answer, 'REQUEST_FAILED')
})

// protects=a request that failed before its first byte: the history names its failure and not a request nobody sent; fails_when=the reason reads "was not sent" without a cause; no_claim=the network's own error
test('a request that failed before its first byte is saved with its failure', async (t) => {
  // Arrange
  const [first] = OVERLAPPING
  assert.ok(first)
  // Act
  const { model, summary } = await replayOf(t, [
    first,
    {
      type: 'request-failed',
      elapsedMs: 12,
      requestNumber: 1,
      code: 'REQUEST_FAILED',
      message: 'refused',
    },
  ])
  // Assert
  assert.equal(
    summary?.captureMissing[0]?.text,
    'Request 1 (POST /api/items): No response was recorded: the request failed with REQUEST_FAILED.',
  )
  assert.equal(
    viewAt(model, 2).request?.claim,
    'Request not sent: REQUEST_FAILED',
  )
})

// protects=a journal that names requests never tells an impossible story; fails_when=a request opens before the one before it left, an answer names a request never sent, a second answer is taken, or a stop names no request; no_claim=what a damaged file on disk says
test('the journal refuses a request, an answer and a stop out of their request', async (t) => {
  // Arrange
  const refusalOf = async (
    entries: NodeServerHistoryEntryInput[],
  ): Promise<string> => {
    const { writer } = await twoRequestHistory(t)
    try {
      for (const entry of entries) await writer.appendEntry(entry)
      return 'accepted'
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    } finally {
      writer.abandon()
    }
  }
  const [first, firstSent, started, , second] = OVERLAPPING
  assert.ok(first && firstSent && started && second)
  const answer = { ...RESPONSE, elapsedMs: 70, requestNumber: 1 }
  // Act
  const answers = [
    await refusalOf([first, second]),
    await refusalOf([{ ...second, elapsedMs: 5, attempt: 1 } as typeof second]),
    await refusalOf([first, answer]),
    await refusalOf([first, firstSent, answer, answer]),
    await refusalOf([first, firstSent, { ...RESPONSE, elapsedMs: 70 }]),
    await refusalOf([first, started]),
    await refusalOf([first, firstSent, { ...answer, stillOpen: true }]),
  ]
  const { writer } = await twoRequestHistory(t)
  await writer.appendEntry(first)
  const unnamedStop = await writer
    .appendStop(
      serverStopCapture({
        declaredStopIndex: 0,
        hit: 1,
        line: 2,
        elapsedMs: 20,
      }),
    )
    .then(
      () => 'accepted',
      (error: Error) => error.message,
    )
  writer.abandon()
  // Assert
  assert.deepEqual(answers, [
    'Node server history opens a request out of its order.',
    'Node server history opens a request out of its order.',
    'Node server history says ended of a request that is prepared.',
    'Node server history says ended of a request that is ended.',
    'Node server history says ended of a request that is not opened.',
    'Node server history says headers of a request that is prepared.',
    'Node server history keeps an answer open that is none.',
  ])
  assert.equal(unnamedStop, 'Node server history stops outside its requests.')
})

// protects=a stream that had sent exactly as much as Codebook reads, in the formats without a field for it; fails_when=it is shown as a cut body although it never ended, or a body cut at the limit reads as open; no_claim=what came after the limit
test('a plain history tells a stream of exactly 1 MiB from a body that was cut there', () => {
  // Arrange
  const atTheLimit = { readCut: true, bodyBytes: 1_048_576 }
  // Act
  const stream = isResponseStillOpen({
    ...atTheLimit,
    body: 'data … at least 1048572 more bytes (still open)',
  })
  const cut = isResponseStillOpen({
    ...atTheLimit,
    body: 'data … at least 1048572 more bytes (cut at 1 MiB)',
  })
  // Assert
  assert.deepEqual([stream, cut], [true, false])
})

// protects=the saved bytes of one plain request, which an older Codebook reads strictly; fails_when=a history in an older format takes a field that format does not have; no_claim=the older version's own code
test('a history of one plain request refuses the fields that name a request or what it carried', async (t) => {
  // Arrange
  const { repository } = await openServerRepository(t)
  const [first] = OVERLAPPING
  assert.ok(first?.type === 'request')
  const { requestNumber, ...plain } = first
  const refusalOf = async (entry: NodeServerHistoryEntryInput) => {
    const writer = await repository.serverHistories.start(
      nodeServerHistoryHeader(SERVER_WORKSPACE_KEY),
    )
    const refusal = await writer.appendEntry(entry).then(
      () => 'accepted',
      (error: Error) => error.message,
    )
    writer.abandon()
    return refusal
  }
  // Act
  const refusals = {
    plain: await refusalOf(plain),
    named: await refusalOf({ ...plain, requestNumber }),
    carrying: await refusalOf({ ...plain, carried: ['cookies'] }),
  }
  // Assert
  const sentence =
    'Node server history names a request without a format 8 header.'
  assert.deepEqual(refusals, {
    plain: 'accepted',
    named: sentence,
    carrying: sentence,
  })
})

// protects=a learner who opens a replay that a later Codebook saved, in a second editor with this one; fails_when=the learner gets schema issues instead of what to do, or the files change; no_claim=versions before this one, which do not list such a replay
test('a server replay of a newer Codebook is refused with one sentence, and its files stay as they are', async (t) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(t)
  const header = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY)
  const writer = await repository.serverHistories.start(header)
  await writer.appendRequest({
    elapsedMs: 10,
    attempt: 1,
    method: 'POST',
    path: '/api/items',
    bodyBytes: 14,
  })
  await writer.appendRequestSent({ elapsedMs: 11, attempt: 1 })
  await writer.seal({ elapsedMs: 100, reason: 'stopped' })
  const file = join(
    learningDirectory,
    'node-servers.v1',
    header.studyId,
    'header.json',
  )
  const newer = JSON.stringify({
    ...JSON.parse(await readFile(file, 'utf8')),
    formatVersion: 1_000,
  })
  await writeFile(file, newer)
  const reopened = await openServerRepository(t, { learningDirectory })
  // Act
  const read = reopened.repository.serverHistories.read(header.studyId)
  // Assert
  await assert.rejects(read, {
    message: 'Recorded by a newer Codebook; update Codebook to open it.',
  })
  assert.equal(await readFile(file, 'utf8'), newer)
})
