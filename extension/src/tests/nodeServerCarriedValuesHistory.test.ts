import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { nodeServerConfigSchema } from '../nodeServerConfigSchemas'
import { NodeServerHistorySinkImpl } from '../nodeServerHistorySink'
import { HeldServerHistory } from '../utils/heldServerHistory'
import { maskNodeServerConfiguration } from '../utils/maskNodeServerConfiguration'
import { presentServerHistory } from '../utils/presentServerHistory'
import { readServerHistoryResource } from '../utils/readServerHistoryResource'

import {
  nodeServerHistoryHeader,
  openServerRepository,
  SERVER_WORKSPACE_KEY,
} from './utils/nodeServerHistoryFixture'
import { runMasks } from './utils/runMasks'
import { viewAt } from './utils/serverReplayModelOf'
import { debuggerCapture } from './utils/serverRunCapture'

const SIGN_IN = {
  path: '/login',
  fields: { email: 'learner@example.test' },
  secretField: 'password',
  secret: 'ask-learner',
} as const

/** The values the second request declares: the id and the owner of what the first one created. */
const DECLARED = [
  { name: 'itemId', request: 1, field: 'id' },
  { name: 'owner', request: 1, field: 'owner.id' },
]

/** Starts a real history of a run that creates a thing and archives it by the values of its answer; its one stop goes on by itself. */
async function startHistory(
  t: TestContext,
  options: { signIn?: typeof SIGN_IN } = {},
) {
  const { repository, learningDirectory } = await openServerRepository(t)
  const plain = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY)
  const configuration = nodeServerConfigSchema.parse({
    ...plain.configuration,
    ...options,
    source: { ...plain.configuration.source, hold: 'record' },
    additionalRequests: [
      {
        method: 'POST',
        path: '/items/{{itemId}}/archive?by={{owner}}',
        carries: { values: DECLARED },
      },
    ],
  })
  const header = {
    ...plain,
    configuration: maskNodeServerConfiguration(configuration),
  }
  const writer = await repository.serverHistories.start(header)
  const sink = new NodeServerHistorySinkImpl({
    writer,
    sanitize: (text) => text,
  })
  return {
    writer,
    sink,
    /** Seals the history and reads it as a reloaded window does. */
    reopen: async () => {
      sink.flush()
      await writer.seal({ elapsedMs: 900, reason: 'stopped' })
      const reloaded = await openServerRepository(t, { learningDirectory })
      const { serverHistories } = reloaded.repository
      return {
        serverHistories,
        studyId: header.studyId,
        history: await serverHistories.read(header.studyId),
        summary: await serverHistories.summarize(header.studyId),
      }
    },
  }
}

/** An answer as the run hands it to its history. */
const ANSWER = {
  status: 200,
  contentType: 'application/json',
  body: '{"id":42}',
  bodyBytes: 9,
  readCut: false,
  elapsedMs: 40,
}

/** Reports the first request with its recorded stop, and its answer. */
function reportFirstRequest(history: {
  openRequest: NodeServerHistorySinkImpl['openRequest']
  markRequestSent: NodeServerHistorySinkImpl['markRequestSent']
  response: NodeServerHistorySinkImpl['response']
}): void {
  history.openRequest(10, {
    ...{ method: 'POST', path: '/api/items', bodyBytes: 14 },
    requestNumber: 1,
  })
  history.markRequestSent(11, 1)
  history.response(200, ANSWER, undefined, 1)
}

/** The second request as the run opens it, with the values it took. */
function archiveWith(carriedValues: typeof TAKEN) {
  return {
    ...{ method: 'POST', path: '/items/42/archive?by=7', bodyBytes: 0 },
    requestNumber: 2,
    carriedValues,
  }
}
const TAKEN = [
  { request: 1, field: 'id', value: '42' },
  { request: 1, field: 'owner.id', value: '7' },
]

// Value: protects=the replay of the most common protected API: a run that signs in, creates a thing and changes it by its id with stops that go on by themselves; fails_when=the newest format is not taken for one of a signed-in run, so its sign-in is refused and the whole history is lost; why_new=review of 0.2.200: the tests only computed the format's number, none wrote such a journal; seam=none; no_claim=the sign-in itself (nodeServerSignInRun.test.ts)
test('a signed-in run with a recorded stop and a value of an earlier answer is saved whole and opens as a replay', async (t) => {
  // Arrange
  const { sink, reopen } = await startHistory(t, { signIn: SIGN_IN })
  sink.signIn(5, {
    ...{ path: '/login', status: 200, outcome: 'signed-in' },
    durationMs: 4,
  } as const)
  sink.openRequest(10, {
    ...{ method: 'POST', path: '/api/items', bodyBytes: 14 },
    requestNumber: 1,
  })
  sink.markRequestSent(11, 1)
  sink.stop(60, { declaredStopIndex: 0 }, 1, debuggerCapture(), {
    attribution: 'request',
    requestNumber: 1,
  })
  sink.stopHeld(190, { generation: 1, heldMs: 130, until: 'went-on' })
  sink.response(200, { ...ANSWER, heldMs: 130 }, undefined, 1)
  sink.openRequest(300, archiveWith(TAKEN))
  sink.markRequestSent(301, 2)
  sink.response(340, ANSWER, undefined, 2)

  // Act
  const { history, summary } = await reopen()

  // Assert
  assert.equal(history.header.formatVersion, 11)
  assert.equal(history.status, 'complete')
  assert.equal(summary?.signInLine, 'Signed in at /login (HTTP 200)')
  const { model } = presentServerHistory(history, summary)
  const last = model.events.findLast((event) => event.type === 'response')
  assert.ok(last)
  assert.deepEqual(viewAt(model, last.sequence).request, {
    line: 'POST /items/42/archive?by=7 · request 2 of 2',
    claim:
      "Request sent by Codebook · with the id of request 1's answer (42) and the owner.id of request 1's answer (7)",
  })
})

// Value: protects=what the replay claims of a request: which answer a value came from is told only as the declaration says it; fails_when=a changed journal that names another request, another property, more or fewer values, or values in a run that declares none, opens and tells the learner so; why_new=review of 0.2.200: such a journal opened as complete with "the id of request 8's answer"; seam=the writer's low-level door, whose rules every reader shares; no_claim=the value itself, which no rule can check
test('a journal whose request names another value than its declaration is refused', async (t) => {
  // Arrange
  const [id, owner] = TAKEN
  assert.ok(id && owner)
  const refusalOf = async (carriedValues: typeof TAKEN): Promise<unknown> => {
    const { writer, sink } = await startHistory(t)
    reportFirstRequest(sink)
    const refusal = await writer
      .appendRequest({
        ...archiveWith(carriedValues),
        method: 'POST',
        elapsedMs: 300,
        attempt: 2,
      })
      .then(
        () => 'accepted',
        (error: Error) => error.message,
      )
    await writer.abandon()
    return refusal
  }
  const { repository } = await openServerRepository(t)
  const plain = await repository.serverHistories.start(
    nodeServerHistoryHeader(SERVER_WORKSPACE_KEY),
  )

  // Act
  const answers = {
    asDeclared: await refusalOf(TAKEN),
    ofAnotherRequest: await refusalOf([{ ...id, request: 8 }, owner]),
    ofAnotherProperty: await refusalOf([id, { ...owner, field: 'owner.name' }]),
    fewer: await refusalOf([id]),
    more: await refusalOf([id, owner, owner]),
  }
  const inAPlainRun = plain.appendRequest({
    ...{ elapsedMs: 10, attempt: 1, method: 'POST', path: '/', bodyBytes: 0 },
    carriedValues: [id],
  } as const)

  // Assert
  const undeclared =
    'Node server history takes a value its request does not declare.'
  assert.deepEqual(answers, {
    asDeclared: 'accepted',
    ofAnotherRequest: undeclared,
    ofAnotherProperty: undeclared,
    fewer: undeclared,
    more: undeclared,
  })
  await assert.rejects(inAPlainRun, /names a request without a format 8 header/)
  await plain.abandon()
})

// Value: protects=a chat and a learner who open a saved file that holds a credential as a plain value, whichever version wrote it: it is hidden whenever it is served; fails_when=the events list repeats the value as it stands in the file; why_new=review of 0.2.200: the second mask had no test; seam=the writer's low-level door, because the run itself never hands such a value on; no_claim=a secret without a shape
test('a credential that stands as a carried value in a saved file is masked when the chat reads it', async (t) => {
  // Arrange
  const { writer, sink, reopen } = await startHistory(t)
  reportFirstRequest(sink)
  const credential = `ghp_${'x'.repeat(24)}`
  await writer.appendRequest({
    ...archiveWith([]),
    ...{ elapsedMs: 300, attempt: 2, method: 'POST' },
    carriedValues: TAKEN.map((taken) => ({ ...taken, value: credential })),
  } as const)

  // Act
  const { serverHistories, studyId } = await reopen()
  const events = await readServerHistoryResource(
    serverHistories,
    studyId,
    'events',
  )

  // Assert
  assert.ok('text' in events)
  assert.equal(events.text.includes(credential), false)
  assert.match(events.text, /carriedValues.*owner\.id.*\[masked\]/)
})

// Value: protects=the history of a run whose later answer names a cookie that is spelled like a property of the declaration: the value is hidden, the property keeps its name, and the history goes on; fails_when=the property's name is masked too, so the journal names a value nobody declared and is refused from there on; why_new=the journal's rules compare these names since the review of 0.2.200; seam=the waiting history with a mask of its own; no_claim=which cookies a run hides
test('a history that waits for a secret masks a carried value and keeps the name of its property', async (t) => {
  // Arrange
  const { sink, reopen } = await startHistory(t)
  const hide = (text: string): string => text.replaceAll('owner', '[masked]')
  const waiting = new HeldServerHistory(sink, {
    ...runMasks(),
    text: hide,
    data: (value) => JSON.parse(hide(JSON.stringify(value))),
  })
  const [id, owner] = TAKEN
  assert.ok(id && owner)
  reportFirstRequest(waiting)
  waiting.openRequest(300, archiveWith([id, { ...owner, value: 'owner-7' }]))

  // Act
  waiting.release()
  const { history } = await reopen()

  // Assert
  const opened = history.entries.findLast((entry) => entry.type === 'request')
  assert.ok(opened)
  assert.deepEqual(opened.carriedValues, [
    id,
    { request: 1, field: 'owner.id', value: '[masked]-7' },
  ])
})
