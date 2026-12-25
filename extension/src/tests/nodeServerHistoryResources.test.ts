import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { StudyError } from '../errors'
import { readResource } from '../resources'
import { buildServerReplayModel } from '../utils/buildServerReplayModel'
import { maskSavedServerEntries } from '../utils/maskSavedServerEntries'

import { createHarness } from './helpers'
import {
  nodeServerHistoryHeader,
  openServerRepository,
  SERVER_WORKSPACE_KEY,
  serverStopCapture,
} from './utils/nodeServerHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { writeServerHistory } from './utils/sealedServerHistory'

before(async () => {
  await realProcessStart(process.pid)
})

/** Reads a resource and returns the page object its text holds. */
async function pageOf(
  service: Parameters<typeof readResource>[0],
  uri: string,
) {
  const resource = await readResource(service, uri)
  if (!('text' in resource)) throw new Error(`${uri} did not return JSON.`)
  return JSON.parse(resource.text) as {
    sourceUri: string
    content: string
    complete: boolean
    nextUri?: string
    totalBytes: number
  }
}

/** Reads every page of a resource by following `nextUri` and parses the joined content. */
async function wholeJson(
  service: Parameters<typeof readResource>[0],
  uri: string,
): Promise<{ value: unknown; pages: number }> {
  let page = await pageOf(service, uri)
  let content = page.content
  let pages = 1
  while (page.nextUri) {
    page = await pageOf(service, page.nextUri)
    content += page.content
    pages++
  }
  return { value: JSON.parse(content), pages }
}

/** A service over a repository whose server store holds the history `build` writes. */
async function serviceWith<Result>(
  context: Parameters<typeof openServerRepository>[0],
  build: (
    repository: Awaited<ReturnType<typeof openServerRepository>>['repository'],
  ) => Promise<Result>,
) {
  const harness = await createHarness()
  context.after(() => harness.close())
  const { repository } = await openServerRepository(context)
  const built = await build(repository)
  harness.service.nodeHistoryStore = repository.testHistories
  harness.service.nodeHistoryRepository = repository
  return { service: harness.service, repository, built }
}

// protects=the node-history catalog lists a server history with its profile, request line, response status and capture status; fails_when=a server history is missing from the catalog or lacks one of those members; no_claim=the catalog's paging
test('the node-history catalog lists a server history with its request line, response status and capture status', async (context) => {
  // Arrange
  const { service, built } = await serviceWith(context, (repository) =>
    writeServerHistory(repository, { output: ['created\n'] }),
  )

  // Act
  const { value } = await wholeJson(service, 'codebook://node-history')

  // Assert
  const [entry] = value as Array<Record<string, unknown>>
  assert.equal(entry?.studyId, built.header.studyId)
  assert.equal(entry?.profile, 'node-server')
  assert.equal(entry?.requestLine, 'POST /api/items')
  assert.equal(entry?.responseStatus, 201)
  assert.equal(entry?.status, 'complete')
  assert.equal(entry?.captureComplete, true)
  assert.equal(
    entry?.eventsUri,
    `codebook://node-history/${built.header.studyId}/events`,
  )
})

// protects=the history resource states the three verdicts with capped missing lists of {code, text, params}; fails_when=a verdict is missing, the lists are uncut, or a reason loses its code or params; no_claim=the run resource (producer part)
test('the history resource returns saved, capture and learning verdicts with twenty reasons and the count of thirty-one', async (context) => {
  // Arrange
  const { service, built } = await serviceWith(context, async (repository) => {
    const header = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY, {
      declaredStops: 3,
    })
    const writer = await repository.serverHistories.start(header)
    await writer.appendRequest({
      elapsedMs: 1,
      attempt: 1,
      method: 'POST',
      path: '/api/items',
      bodyBytes: 14,
    })
    await writer.appendRequestSent({ elapsedMs: 2, attempt: 1 })
    // Three stops of ten unreadable values each.
    for (const index of [0, 1, 2])
      await writer.appendStop(
        serverStopCapture({
          declaredStopIndex: index,
          hit: 1,
          line: 2 + index,
          elapsedMs: 10 + index,
          unavailable: Array.from({ length: 10 }, (_, value) => ({
            path: `value${value}`,
            reason: 'not readable',
          })),
        }),
      )
    await writer.seal({ elapsedMs: 50, reason: 'stopped' })
    return header
  })

  // Act
  const { value } = await wholeJson(
    service,
    `codebook://node-history/${built.studyId}`,
  )

  // Assert
  const body = value as Record<string, unknown>
  assert.equal(body.profile, 'node-server')
  assert.equal(body.saved, true)
  assert.equal(body.captureComplete, false)
  assert.equal(body.captureMissingCount, 31)
  const missing = body.captureMissing as Array<{
    code: string
    text: string
    params: Record<string, unknown>
  }>
  assert.equal(missing.length, 20)
  assert.deepEqual(missing[0], {
    code: 'SERVER_HISTORY_NO_RESPONSE_STOPPED',
    text: 'No response was recorded: the run was stopped before the server answered.',
    params: {},
  })
  assert.equal(body.learningCoverage, 'none')
  assert.equal(body.learningMissingCount, 4)
})

// protects=the events list is lean: citable events only, no executed source text and no snapshot; fails_when=a stop in the list carries its snapshot or source text, or source and end entries are listed; no_claim=the per-entry detail
test('the events list names citable events with a stop reduced to its position, hash and facts', async (context) => {
  // Arrange
  const { service, built } = await serviceWith(context, (repository) =>
    writeServerHistory(repository, { output: ['created\n'] }),
  )

  // Act
  const { value } = await wholeJson(
    service,
    `codebook://node-history/${built.header.studyId}/events`,
  )

  // Assert
  const events = value as Array<Record<string, unknown>>
  assert.deepEqual(
    events.map((event) => [event.sequence, event.type]),
    [
      [1, 'request'],
      [4, 'stop'],
      [5, 'output'],
      [6, 'response'],
    ],
  )
  const stop = events[1]!
  assert.equal(stop.path, 'src/handler.ts')
  assert.equal(stop.line, 2)
  assert.deepEqual(stop.facts, { 'value:id': '7' })
  assert.equal('debuggerSnapshot' in stop, false)
  assert.equal(
    JSON.stringify(events).includes('export function handler'),
    false,
  )
})

// protects=the events list names the sign-in exchange of a run that declared signIn, with its masked path, status and outcome; fails_when=the sign-in event is dropped from the served events; no_claim=the learning material or a failed sign-in's code
test('the events list names the sign-in exchange with its path, status and outcome', async (context) => {
  // Arrange
  const { service, built } = await serviceWith(context, async (repository) => {
    const header = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY)
    const writer = await repository.serverHistories.start({
      ...header,
      configuration: {
        ...header.configuration,
        signIn: {
          path: '/api/login',
          fields: { email: 'learner@example.test' },
          secretField: 'password',
          secret: 'ask-learner',
        },
      },
    })
    await writer.appendSignIn({
      elapsedMs: 3,
      path: '/api/login?api_key=abc123',
      status: 200,
      outcome: 'signed-in',
      durationMs: 2,
    })
    await writer.appendRequest({
      elapsedMs: 5,
      attempt: 1,
      method: 'GET',
      path: '/x',
      bodyBytes: 0,
    })
    await writer.seal({ elapsedMs: 9, reason: 'stopped' })
    return header
  })

  // Act
  const { value } = await wholeJson(
    service,
    `codebook://node-history/${built.studyId}/events`,
  )

  // Assert
  const events = value as Array<Record<string, unknown>>
  assert.deepEqual(events[0], {
    sequence: 1,
    type: 'sign-in',
    elapsedMs: 3,
    path: '/api/login?api_key=[masked]',
    status: 200,
    outcome: 'signed-in',
    durationMs: 2,
  })
})

// protects=a stored sign-in entry's path is masked again on read; fails_when=a secret query value stored by an older version is served; no_claim=the other entry types
test('reading saved entries masks a secret query value left in a sign-in entry path', () => {
  // Arrange
  const entry = {
    type: 'sign-in',
    sequence: 1,
    elapsedMs: 3,
    path: '/api/login?api_key=abc123&next=/home',
    status: 200,
    outcome: 'signed-in',
    durationMs: 2,
  } as const

  // Act
  const [masked] = maskSavedServerEntries([entry])

  // Assert
  assert.equal(
    masked?.type === 'sign-in' ? masked.path : undefined,
    '/api/login?api_key=[masked]&next=/home',
  )
})

// protects=a 16-hit history with 200 output lines reads its events in at most 16 pages; fails_when=the lean list outgrows the page budget the skill plans its reads by; no_claim=a larger output budget
test('a sixteen-hit history with two hundred output lines lists its events in at most sixteen pages', async (context) => {
  // Arrange
  const { service, built } = await serviceWith(context, (repository) =>
    writeServerHistory(repository, {
      declaredStops: 2,
      hits: Array.from({ length: 16 }, (_, index) => [
        index % 2,
        index / 2 + 1 - (index % 2) / 2,
      ]),
      output: Array.from({ length: 200 }, (_, index) => `line ${index}\n`),
    }),
  )

  // Act
  const { pages } = await wholeJson(
    service,
    `codebook://node-history/${built.header.studyId}/events`,
  )

  // Assert
  assert.ok(pages <= 16, `the events list took ${pages} pages`)
})

// protects=one stop's detail answers in one page by its facts, and its debuggerSnapshotUri returns the whole snapshot with the executed source text restored; fails_when=the first answer carries the snapshot, or the whole state is the hash-only stored form, or a response misses its body; no_claim=the lean list
test('an entry detail returns a stop by its facts, its rehydrated snapshot at debuggerSnapshotUri and a response with its body', async (context) => {
  // Arrange
  const { service, built } = await serviceWith(context, (repository) =>
    writeServerHistory(repository, {}),
  )

  // Act
  const stop = (
    await wholeJson(
      service,
      `codebook://node-history/${built.header.studyId}/events/4`,
    )
  ).value as {
    type: string
    facts: Record<string, string>
    debuggerSnapshotUri: string
  }
  const stopState = (await wholeJson(service, stop.debuggerSnapshotUri))
    .value as {
    debuggerSnapshot: { frames: Array<{ source: { text: string } }> }
  }
  const response = (
    await wholeJson(
      service,
      `codebook://node-history/${built.header.studyId}/events/5`,
    )
  ).value as { type: string; body: string }

  // Assert
  assert.equal(stop.type, 'stop')
  assert.equal('debuggerSnapshot' in stop, false)
  assert.match(
    stopState.debuggerSnapshot.frames[0]!.source.text,
    /export function handler/,
  )
  assert.equal(response.type, 'response')
  assert.equal(response.body, '{"id":7}')
})

// protects=a sequence the history does not hold is refused as NOT_FOUND naming the events list; fails_when=the read answers an empty page or a raw error; no_claim=an unknown history id
test('an entry detail for a sequence the history does not hold is refused as NOT_FOUND', async (context) => {
  // Arrange
  const { service, built } = await serviceWith(context, (repository) =>
    writeServerHistory(repository, {}),
  )

  // Act
  const refused = readResource(
    service,
    `codebook://node-history/${built.header.studyId}/events/99`,
  )

  // Assert
  await assert.rejects(refused, (error: unknown) => {
    assert.ok(error instanceof StudyError)
    assert.equal(error.code, 'NOT_FOUND')
    assert.match(error.message, /has no entry with sequence 99/)
    return true
  })
})

// protects=every page of one events read is pinned to the prefix its first page saw, so a history that keeps recording reads consistently; fails_when=output appended between two pages fails the read with changed evidence or leaks into a later page; no_claim=a read that starts after the append
test('output appended between two pages of one events read does not change the pages that follow', async (context) => {
  // Arrange
  const { service, built } = await serviceWith(context, async (repository) => {
    const header = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY)
    const writer = await repository.serverHistories.start(header)
    await writer.appendRequest({
      elapsedMs: 1,
      attempt: 1,
      method: 'POST',
      path: '/api/items',
      bodyBytes: 14,
    })
    await writer.appendRequestSent({ elapsedMs: 2, attempt: 1 })
    for (let line = 0; line < 120; line++)
      await writer.appendOutput({
        elapsedMs: 3 + line,
        channel: 'stdout',
        text: `output line ${line}\n`,
      })
    return { header, writer }
  })
  const uri = `codebook://node-history/${built.header.studyId}/events`
  const first = await pageOf(service, uri)

  // Act
  await built.writer.appendOutput({
    elapsedMs: 500,
    channel: 'stdout',
    text: 'a line recorded after the first page\n',
  })
  let page = first
  let content = first.content
  while (page.nextUri) {
    page = await pageOf(service, page.nextUri)
    content += page.content
  }

  // Assert
  assert.match(first.nextUri ?? '', /\/events\/through\/122\/pages\//)
  const events = JSON.parse(content) as Array<{ sequence: number }>
  assert.equal(events.length, 121)
  assert.equal(events.at(-1)?.sequence, 122)
  built.writer.abandon()
})

/** The callback code a history saved before the path mask hid an OAuth `code` holds in its declared request path. */
const SAVED_CALLBACK_CODE = ['opaque', 'code', '1234'].join('-')
const SAVED_CALLBACK_PATH = `/login/callback?code=${SAVED_CALLBACK_CODE}&state=xyz`
const MASKED_CALLBACK_PATH = '/login/callback?code=[masked]&state=xyz'

/**
 * Writes a sealed server history whose header holds the callback code in its declared request path, as an older version saved it before the path mask hid `code`.
 * @param repository - The repository whose server store receives the history.
 * @returns The header as saved.
 * @example const header = await writeHistoryWithSavedCallbackCode(repository)
 */
async function writeHistoryWithSavedCallbackCode(
  repository: Awaited<ReturnType<typeof openServerRepository>>['repository'],
) {
  const masked = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY)
  const header = {
    ...masked,
    configuration: {
      ...masked.configuration,
      request: { ...masked.configuration.request, path: SAVED_CALLBACK_PATH },
    },
    declaredRequest: { ...masked.declaredRequest, path: SAVED_CALLBACK_PATH },
  }
  const writer = await repository.serverHistories.start(header)
  await writer.appendRequest({
    elapsedMs: 1,
    attempt: 1,
    method: 'POST',
    path: '/api/items',
    bodyBytes: 14,
  })
  await writer.appendRequestSent({ elapsedMs: 2, attempt: 1 })
  await writer.appendStop(
    serverStopCapture({ declaredStopIndex: 0, hit: 1, line: 2, elapsedMs: 10 }),
  )
  await writer.appendResponse({
    elapsedMs: 20,
    status: 201,
    contentType: 'application/json',
    body: '{"id":7}',
    bodyBytes: 8,
    readCut: false,
    location: null,
    requestDurationMs: 10,
  })
  await writer.seal({ elapsedMs: 30, reason: 'stopped' })
  return header
}

// protects=the history page of a Node server history saved before the callback code was masked serves its declared request path without the code, in the configuration and in the declared request; fails_when=the page serves the header's request path as stored; no_claim=the request entries and their paths (savedHistoryServingMasks tests) and the catalog's request line
test('a Node server history saved with a callback code in its declared request path serves its page without the code', async (context) => {
  // Arrange
  const { service, built } = await serviceWith(
    context,
    writeHistoryWithSavedCallbackCode,
  )

  // Act
  const page = await pageOf(service, `codebook://node-history/${built.studyId}`)

  // Assert
  assert.equal(page.complete, true)
  assert.equal(page.content.includes(SAVED_CALLBACK_CODE), false)
  const served = JSON.parse(page.content) as {
    header: {
      configuration: { request: { path: string } }
      declaredRequest: { path: string }
    }
  }
  assert.equal(served.header.configuration.request.path, MASKED_CALLBACK_PATH)
  assert.equal(served.header.declaredRequest.path, MASKED_CALLBACK_PATH)
})

// protects=the node-history catalog and the Saved studies row of a Node server history saved before the callback code was masked show its request line without the code; fails_when=the summary's request line is built from the header's path as stored; no_claim=the history page's header (the test above)
test('the node-history catalog lists a Node server history saved with a callback code with its request line masked', async (context) => {
  // Arrange
  const { service, repository } = await serviceWith(
    context,
    writeHistoryWithSavedCallbackCode,
  )

  // Act
  const { value } = await wholeJson(service, 'codebook://node-history')
  const summaries = await repository.list()

  // Assert
  assert.equal(JSON.stringify(value).includes(SAVED_CALLBACK_CODE), false)
  const [entry] = value as Array<Record<string, unknown>>
  assert.equal(entry?.requestLine, `POST ${MASKED_CALLBACK_PATH}`)
  assert.equal(JSON.stringify(summaries).includes(SAVED_CALLBACK_CODE), false)
})

// protects=the replay model the Study pane's Application title reads for a Node server history saved before the callback code was masked holds the declared request path without the code; fails_when=the model keeps the header as stored; no_claim=the title's wording (projectServerApplication tests)
test('the replay model of a Node server history saved with a callback code holds its declared request path masked', async (context) => {
  // Arrange
  const { repository, built } = await serviceWith(
    context,
    writeHistoryWithSavedCallbackCode,
  )
  const stored = await repository.serverHistories.read(built.studyId)

  // Act
  const model = buildServerReplayModel(stored, {
    saved: true,
    captureComplete: true,
    learningCoverage: 'complete',
  })

  // Assert
  assert.equal(
    JSON.stringify(model.header).includes(SAVED_CALLBACK_CODE),
    false,
  )
  assert.equal(model.header.declaredRequest.path, MASKED_CALLBACK_PATH)
  assert.equal(model.header.configuration.request.path, MASKED_CALLBACK_PATH)
})

// Protects from: a chat that pages through the server's output to learn the sequences its explanation has to cite.
test("a server history's own page names the request, every stop hit and the response with their sequences, and counts the output", async (context) => {
  // Arrange
  const { service, built } = await serviceWith(context, (repository) =>
    writeServerHistory(repository, {
      hits: [
        [0, 1],
        [0, 2],
      ],
      output: ['order saved\n', 'done\n'],
    }),
  )

  // Act
  const { value } = await wholeJson(
    service,
    `codebook://node-history/${built.header.studyId}`,
  )

  // Assert
  const { citableEvents, outputEvents, citableEventsNote } = value as {
    citableEvents: Array<Record<string, unknown>>
    outputEvents: unknown
    citableEventsNote?: string
  }
  assert.deepEqual(
    citableEvents.map(({ type, sequence, hit }) => [type, sequence, hit]),
    [
      ['request', built.sequences.request, undefined],
      ['stop', built.sequences.stops[0], 1],
      ['stop', built.sequences.stops[1], 2],
      ['response', built.sequences.response, undefined],
    ],
  )
  assert.deepEqual(outputEvents, {
    count: 2,
    firstSequence: built.sequences.output[0],
    lastSequence: built.sequences.output[1],
  })
  assert.equal(citableEventsNote, undefined)
  assert.doesNotMatch(JSON.stringify(value), /order saved/)
})
