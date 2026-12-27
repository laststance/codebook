import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'
import type { NodeServerRuntime, NodeServerView } from '../runtime'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { describeServerReplayRow } from '../utils/describeNodeServerReplay'
import { nodeServerEventDetail } from '../utils/nodeServerEventDetail'
import { presentServerHistory } from '../utils/presentServerHistory'
import { readServerHistoryResource } from '../utils/readServerHistoryResource'

import { createHarness } from './helpers'
import { createWrittenTerminal } from './utils/createWrittenTerminal'
import { untilView } from './utils/realNodeServerDependencies'
import { viewAt } from './utils/serverReplayModelOf'
import { severalRequestsRun } from './utils/severalRequestsRun'
import { nodeServerConfigurationOf } from './utils/startFakeNodeServerRun'
import { takeNextStep } from './utils/takeNextStep'

/** How long one real-process test may run, its server's start and the stop included. */
const PROCESS_TEST_TIMEOUT_MS = 60_000

const JSON_TYPE = { contentType: 'application/json' } as const
const CREATE = {
  method: 'POST',
  path: '/items',
  ...JSON_TYPE,
  body: '{"name":"first"}',
} as const
const ID_OF_THE_FIRST = [{ name: 'id', request: 1, field: 'id' }]

/** Starts the fixture server prepared, with the terminal the learner reads. */
async function startedRun(
  t: TestContext,
  options: Pick<
    Parameters<typeof severalRequestsRun>[1],
    'request' | 'additionalRequests' | 'stops'
  >,
) {
  const terminal = createWrittenTerminal()
  const started = await severalRequestsRun(t, {
    ...options,
    server: 'carriedValuesServer',
    terminal,
    registerLearnerSecrets: async (values) => [...values].length,
  })
  await started.run.prepare()
  /** Reads a file the fixture server writes. */
  const written = async <Written>(name: string): Promise<Written> =>
    JSON.parse(await readFile(join(started.workspace, name), 'utf8')) as Written
  return {
    ...started,
    terminal,
    arrived: () =>
      written<{ method: string; url: string; body: string }[]>('arrived.json'),
    issued: () => written<string[]>('issued.json'),
  }
}

/** Sends the next request and continues each of its pauses until it has its answer or failed. */
async function sendThroughStops(
  run: NodeServerRuntime,
  key: string,
): Promise<NodeServerView> {
  await run.sendRequest(key)
  return continueToTheAnswer(run)
}

/** Continues each pause of the request sent last until it has its answer or failed. */
async function continueToTheAnswer(
  run: NodeServerRuntime,
): Promise<NodeServerView> {
  for (;;) {
    // A response that is still open reads responded too; the next request waits for its end.
    const view = await untilView(
      run,
      ({ state, response }) =>
        ['paused', 'request-failed'].includes(state) ||
        (state === 'responded' && !response?.stillOpen),
    )
    if (!view.pause) return view
    await run.continue(view.pause)
    await untilView(run, ({ state }) => state !== 'paused')
  }
}

/** Reads every byte of the saved histories. */
async function savedBytesOf(directory: string): Promise<string> {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  })
  const files = entries.filter((entry) => entry.isFile())
  const texts = await Promise.all(
    files.map((entry) => readFile(join(entry.parentPath, entry.name), 'utf8')),
  )
  return texts.join('\n')
}

// protects=the most common question about an API, in one run: create a thing, then archive and change that very thing, whose id the server made; fails_when=a later request goes out with its braces, with another id or with an id that lost digits (this one is above 2^53), the terminal names the path only as it was declared, or the replay does not say which thing was changed; no_claim=the dialog (its own test) and the editor's debugger
test(
  'a run creates a thing, archives it by the id in the path and renames it by the id in the JSON body, and the replay says which one',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const values = [{ name: 'itemId', request: 1, field: 'item.id' }]
    const { run, terminal, arrived, events, sealAndRead } = await startedRun(
      t,
      {
        request: CREATE,
        additionalRequests: [
          {
            method: 'POST',
            path: '/items/{{itemId}}/archive',
            carries: { values },
          },
          {
            method: 'PATCH',
            path: '/items',
            ...JSON_TYPE,
            body: '{"id":"{{itemId}}", "name":"second"}',
            carries: { values },
          },
        ],
        stops: [{ at: 'archive' }, { at: 'rename' }],
      },
    )

    // Act
    await sendThroughStops(run, 'create')
    const next = run.view().nextRequest
    const archived = await sendThroughStops(run, 'archive')
    const renamed = await sendThroughStops(run, 'rename')
    const wire = await arrived()
    const { history, summary, serverHistories, studyId } = await sealAndRead()
    const eventsPage = await readServerHistoryResource(
      serverHistories,
      studyId,
      'events',
    )

    // Assert
    assert.equal(next?.path, '/items/{{itemId}}/archive')
    assert.deepEqual(wire, [
      { method: 'POST', url: '/items', body: '{"name":"first"}' },
      { method: 'POST', url: '/items/9007199254740993/archive', body: '' },
      {
        method: 'PATCH',
        url: '/items',
        body: '{"id":9007199254740993, "name":"second"}',
      },
    ])
    assert.equal(archived.response?.body, '{"archived":"first"}')
    assert.equal(archived.request?.path, '/items/9007199254740993/archive')
    assert.equal(renamed.response?.body, '{"name":"second","isArchived":true}')
    assert.equal(renamed.request?.bodyBytes, 40)
    assert.deepEqual(renamed.request?.carriedValues, [
      { request: 1, field: 'item.id', value: '9007199254740993' },
    ])
    assert.equal(renamed.requests?.[1]?.path, '/items/9007199254740993/archive')
    assert.deepEqual(terminal.sentences(), [
      'Codebook sends request 1 of 3: POST /items with a body of 16 bytes.',
      "Codebook sends request 2 of 3: POST /items/9007199254740993/archive with the item.id of request 1's answer (9007199254740993).",
      "Codebook sends request 3 of 3: PATCH /items with the item.id of request 1's answer (9007199254740993) and a body of 40 bytes.",
    ])
    assert.deepEqual(
      events
        .filter(({ type }) => type === 'node-server.request')
        .map(({ type, detail }) => nodeServerEventDetail(type, detail))
        .map(({ path, carriedValues }) => [path, carriedValues]),
      [
        ['/items', undefined],
        ['/items/9007199254740993/archive', renamed.request?.carriedValues],
        ['/items', renamed.request?.carriedValues],
      ],
    )
    assert.equal(history.header.formatVersion, 10)
    assert.deepEqual(
      summary?.requests?.map(({ requestLine }) => requestLine),
      ['POST /items', 'POST /items/9007199254740993/archive', 'PATCH /items'],
    )
    const { model } = presentServerHistory(history, summary)
    const [archiveStop, renameStop] = model.events.filter(
      (event) => event.type === 'stop',
    )
    assert.ok(archiveStop && renameStop)
    assert.equal(archiveStop.facts['value:archivedId'], '9007199254740993')
    assert.equal(
      viewAt(model, archiveStop.sequence).request?.line,
      'POST /items/9007199254740993/archive · request 2 of 3',
    )
    assert.equal(
      viewAt(model, renameStop.sequence).request?.claim,
      "Request sent by Codebook · with the item.id of request 1's answer (9007199254740993)",
    )
    assert.match(
      JSON.stringify(eventsPage),
      /carriedValues[^\]]*item\.id[^\]]*9007199254740993/,
    )
    assert.match(
      describeServerReplayRow(summary),
      /POST \/items\/9007199254740993\/archive → 200/,
    )
  },
)

// protects=an answer whose id comes after its headers: the next request waits for the whole answer; fails_when=it goes out after the headers and is told that nothing was answered, or nothing says which answer it waits for; no_claim=how long an answer takes
test(
  'a request that takes a value waits for the whole answer that holds it, and is refused until then',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, port, arrived } = await startedRun(t, {
      request: { method: 'GET', path: '/store/late' },
      additionalRequests: [
        {
          method: 'GET',
          path: '/store/{{id}}',
          carries: { values: ID_OF_THE_FIRST },
        },
      ],
      stops: [{ at: 'archive' }],
    })

    // Act
    await run.sendRequest('first')
    await waitUntil(
      () => run.view().requests?.[0]?.state === 'headers',
      'the headers of the first answer',
    )
    const afterItsHeaders = run.view()
    const early = await run
      .sendRequest('second')
      .catch((error: { code: string; message: string }) => error.message)
    await takeNextStep(port)
    await waitUntil(
      () => run.view().requests?.[0]?.state === 'ended',
      'the end of the first answer',
    )
    const whole = run.view().nextRequest?.waitsForRequest
    await sendThroughStops(run, 'second')
    const wire = await arrived()

    // Assert
    assert.equal(afterItsHeaders.nextRequest?.waitsForRequest, 1)
    assert.match(String(early), /The next request waits for request 1\./)
    assert.equal(whole, undefined)
    assert.deepEqual(
      wire.map(({ url }) => url),
      ['/store/late', '/store/late-1'],
    )
  },
)

// protects=a request never goes out with a value nobody read to its end: the server ended the connection in the middle of the answer, or the answer is longer than Codebook reads; fails_when=the beginning of the answer counts as the answer, the request goes out with its braces, or the reason is not told; no_claim=which part of such an answer is shown
test(
  'a request that takes a value of a broken or a cut answer is not sent and says why, and the one after it still goes out',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const taking = (request: number): NodeServerRequestDeclaration => ({
      method: 'GET',
      path: '/store/{{id}}',
      carries: { values: [{ name: 'id', request, field: 'id' }] },
    })
    const { run, arrived, sealAndRead } = await startedRun(t, {
      request: { method: 'GET', path: '/store/broken' },
      additionalRequests: [
        taking(1),
        { method: 'GET', path: '/store/long' },
        taking(3),
        { method: 'GET', path: '/store/last' },
      ],
      stops: [{ at: 'archive' }],
    })

    // Act
    await sendThroughStops(run, 'broken')
    const afterBroken = await sendThroughStops(run, 'second')
    await sendThroughStops(run, 'long')
    const afterCut = await sendThroughStops(run, 'fourth')
    const last = await sendThroughStops(run, 'last')
    const wire = await arrived()
    const { history, summary } = await sealAndRead()

    // Assert
    assert.deepEqual(afterBroken.requestFailure, {
      code: 'REQUEST_VALUE_MISSING',
      message:
        "Request 2 was not sent: it carries the id of request 1's answer, and that request was not answered to the end.",
    })
    assert.deepEqual(afterCut.requestFailure, {
      code: 'REQUEST_VALUE_MISSING',
      message:
        "Request 4 was not sent: it carries the id of request 3's answer, and its answer is longer than the 1 MiB that Codebook reads.",
    })
    assert.equal(last.response?.status, 200)
    assert.deepEqual(
      wire.map(({ url }) => url),
      ['/store/broken', '/store/long', '/store/last'],
    )
    assert.deepEqual(summary?.requests?.slice(1, 4), [
      {
        requestLine: 'GET /store/{{id}}',
        answer: 'REQUEST_VALUE_MISSING',
      },
      { requestLine: 'GET /store/long', answer: '200' },
      {
        requestLine: 'GET /store/{{id}}',
        answer: 'REQUEST_VALUE_MISSING',
      },
    ])
    const { model } = presentServerHistory(history, summary)
    const failure = model.events.find(
      (event) => event.type === 'request-failed' && event.requestNumber === 2,
    )
    assert.ok(failure)
    assert.equal(
      viewAt(model, failure.sequence).request?.claim,
      'Request not sent: REQUEST_VALUE_MISSING',
    )
  },
)

// protects=a token that the answer repeats under a harmless name: it does not get into a path by that name; fails_when=the request goes out with it, or it can be read in the reason, the terminal, an event or a saved file; no_claim=a secret nothing names and no shape shows
test(
  'a value that repeats a token of the run under a harmless name is refused, and stands nowhere',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, terminal, arrived, issued, events, ...rest } =
      await startedRun(t, {
        request: { method: 'GET', path: '/store/secret' },
        additionalRequests: [
          {
            method: 'GET',
            path: '/store/{{id}}',
            carries: { values: ID_OF_THE_FIRST },
          },
          {
            method: 'GET',
            path: '/store/last',
            carries: { token: { request: 1, field: 'access.token' } },
          },
        ],
        stops: [{ at: 'archive' }],
      })

    // Act
    await sendThroughStops(run, 'first')
    const refused = await sendThroughStops(run, 'second')
    await sendThroughStops(run, 'third')
    const wire = await arrived()
    const [made] = await issued()
    await rest.sealAndRead()

    // Assert
    assert.ok(made)
    assert.deepEqual(refused.requestFailure, {
      code: 'REQUEST_VALUE_MISSING',
      message:
        "Request 2 was not sent: it carries the id of request 1's answer, and that value is a secret or looks like one: a token goes along with carries.token alone, which masks it.",
    })
    assert.deepEqual(
      wire.map(({ url }) => url),
      ['/store/secret', '/store/last'],
    )
    const texts = [
      JSON.stringify(events),
      JSON.stringify(refused),
      terminal.sentences().join('\n'),
      await savedBytesOf(rest.savedDirectory),
    ].join('\n')
    assert.equal(texts.includes(made), false)
  },
)

// Value: protects=the learner's session and their data in a run whose requests send no cookies: the id that is the session of its own Set-Cookie header, and the id a 409 names, reach no path; fails_when=one of the two requests goes out, the session stands in an event, in the terminal or in the path of a saved file, or the request after them is lost; why_new=such a run handed neither the cookies nor the status to the check; seam=none
test(
  'a session told as an id and the id of a refused request go nowhere in a run that sends no cookies, and the next request still goes out',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const deleting = (request: number): NodeServerRequestDeclaration => ({
      method: 'DELETE',
      path: '/store/sessions/{{id}}',
      carries: { values: [{ name: 'id', request, field: 'id' }] },
    })
    const { run, terminal, arrived, issued, events, sealAndRead } =
      await startedRun(t, {
        request: { method: 'POST', path: '/store/session' },
        additionalRequests: [
          deleting(1),
          { method: 'POST', path: '/store/taken' },
          deleting(3),
          { method: 'GET', path: '/store/last' },
        ],
        stops: [{ at: 'archive' }],
      })

    // Act
    await sendThroughStops(run, 'session')
    const afterSession = await sendThroughStops(run, 'second')
    await sendThroughStops(run, 'taken')
    const afterRefusal = await sendThroughStops(run, 'fourth')
    const last = await sendThroughStops(run, 'last')
    const wire = await arrived()
    const [session] = await issued()
    const { history } = await sealAndRead()

    // Assert
    assert.ok(session)
    assert.deepEqual(
      wire.map(({ url }) => url),
      ['/store/session', '/store/taken', '/store/last'],
    )
    assert.match(
      afterSession.requestFailure?.message ?? '',
      /^Request 2 was not sent: .* that value is also a cookie the server set/,
    )
    assert.equal(
      afterRefusal.requestFailure?.message,
      "Request 4 was not sent: it carries the id of request 3's answer, and that request was answered with HTTP 409: a value is taken only from an answer below 400.",
    )
    assert.equal(last.response?.status, 200)
    // The server's own output and the first answer name it; what Codebook tells of the later requests does not.
    const toldOfRequests = JSON.stringify([
      terminal.sentences(),
      events.filter(({ type }) =>
        ['node-server.request', 'node-server.failure'].includes(type),
      ),
      history.entries.filter(
        ({ type }) => type === 'request' || type === 'request-failed',
      ),
    ])
    assert.equal(toldOfRequests.includes(session), false)
  },
)

// protects=an id that a later answer turns into the client's session: from then on the run hides it, also in the path it stood in before; fails_when=the run resource or a saved file shows it once it is known; no_claim=what the learner read before that answer
test(
  'a value that a later answer makes a session is hidden in the earlier path, live and saved',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, issued, sealAndRead, savedDirectory } = await startedRun(t, {
      request: { method: 'POST', path: '/store/new' },
      additionalRequests: [
        {
          method: 'GET',
          path: '/store/keep/{{id}}',
          carries: { values: ID_OF_THE_FIRST },
        },
        { method: 'GET', path: '/store/last', carries: { cookies: 2 } },
      ],
      stops: [{ at: 'archive' }],
    })

    // Act
    await sendThroughStops(run, 'first')
    await sendThroughStops(run, 'second')
    const last = await sendThroughStops(run, 'third')
    const [made] = await issued()
    const { history, summary } = await sealAndRead()

    // Assert
    assert.ok(made)
    assert.deepEqual(last.request?.carried, ['cookies'])
    assert.equal(last.requests?.[1]?.path, '/store/keep/[masked]')
    assert.deepEqual(last.requests?.[1]?.carriedValues, [
      { request: 1, field: 'id', value: '[masked]' },
    ])
    assert.equal(
      summary?.requests?.[1]?.requestLine,
      'GET /store/keep/[masked]',
    )
    const opened = history.entries.find(
      (entry) => entry.type === 'request' && entry.requestNumber === 2,
    )
    assert.ok(opened?.type === 'request')
    assert.deepEqual(opened.carriedValues, [
      { request: 1, field: 'id', value: '[masked]' },
    ])
    assert.equal((await savedBytesOf(savedDirectory)).includes(made), false)
  },
)

// protects=the learner answers once for the whole list, before anything goes out, and the three requests then create one thing and change that very one; fails_when=a later request asks again because its path is new, the first one goes out before the answer, or the run resource shows another path than the server received; no_claim=the words of the question (carriedValueRules.test.ts)
test(
  'a chat creates a thing, archives and renames it with three calls after one question to the learner',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const values = [{ name: 'itemId', request: 1, field: 'item.id' }]
    const additionalRequests: NodeServerRequestDeclaration[] = [
      {
        method: 'POST',
        path: '/items/{{itemId}}/archive',
        carries: { values },
      },
      {
        method: 'PATCH',
        path: '/items',
        ...JSON_TYPE,
        body: '{"id":"{{itemId}}","name":"second"}',
        carries: { values },
      },
    ]
    const { run, workspace } = await severalRequestsRun(t, {
      request: CREATE,
      additionalRequests,
      stops: [{ at: 'archive' }],
      server: 'carriedValuesServer',
    })
    const harness = await createHarness()
    t.after(() => harness.close())
    const { service } = harness
    const statesWhenAsked: unknown[] = []
    service.environment.createNodeServerRun = async () => run
    service.environment.confirmStateChangingRequest = async ({ requests }) => {
      statesWhenAsked.push([requests?.length, run.view().request])
      return true
    }
    const receipt = service.start({
      instanceId: service.instanceId,
      profile: 'node-server',
      key: 'server-run',
      configuration: nodeServerConfigurationOf(harness, CREATE, undefined, {
        additionalRequests,
      }),
    })
    const record = service.record(receipt)
    await record.preparation
    const send = async (key: string): Promise<NodeServerView> => {
      await service.performAction({
        instanceId: service.instanceId,
        runId: record.id,
        key,
        action: 'http-request',
      })
      return continueToTheAnswer(run)
    }

    // Act
    await send('create')
    await send('archive')
    const renamed = await send('rename')
    const { nodeServer } = service.state(record)
    const wire = JSON.parse(
      await readFile(join(workspace, 'arrived.json'), 'utf8'),
    ) as { method: string; url: string }[]

    // Assert
    assert.deepEqual(statesWhenAsked, [[3, undefined]])
    assert.equal(renamed.response?.body, '{"name":"second","isArchived":true}')
    assert.deepEqual(
      nodeServer?.requests?.map(({ method, path }) => `${method} ${path}`),
      wire.map(({ method, url }) => `${method} ${url}`),
    )
    assert.equal(wire[1]?.url, '/items/9007199254740993/archive')
  },
)
