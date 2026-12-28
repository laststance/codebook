import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { nodeServerConfigSchema } from '../nodeServerConfigSchemas'
import { NodeServerHistorySinkImpl } from '../nodeServerHistorySink'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { maskNodeServerConfiguration } from '../utils/maskNodeServerConfiguration'
import { maskTakenIntoPath } from '../utils/maskTakenIntoPath'
import { presentServerHistory } from '../utils/presentServerHistory'

import { createHarness } from './helpers'
import {
  HANDLER_SOURCE_TEXT,
  nodeServerHistoryHeader,
  openServerRepository,
  SERVER_WORKSPACE_KEY,
} from './utils/nodeServerHistoryFixture'
import { readyHarness, RESPONSE_200, until } from './utils/nodeServerRunHarness'
import { viewAt } from './utils/serverReplayModelOf'
import { debuggerCapture } from './utils/serverRunCapture'
import { startHistoryServerRun } from './utils/startHistoryServerRun'

const SIGN_IN = {
  path: '/login',
  fields: { email: 'learner@example.test' },
  secretField: 'password',
  secret: 'ask-learner',
} as const

/** Signs a run in with a password, stops it once in `src/handler.ts`, and reads its saved history as a reloaded window does. */
async function savedRunSignedInWith(
  t: TestContext,
  password: string,
  options: {
    path: string
    capture: Parameters<typeof debuggerCapture>[0]
    answer: string
  },
) {
  const { repository, learningDirectory } = await openServerRepository(t)
  const plain = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY, {
    path: options.path,
  })
  const configuration = nodeServerConfigSchema.parse({
    ...plain.configuration,
    signIn: SIGN_IN,
    source: { ...plain.configuration.source, hold: 'record' },
  })
  const writer = await repository.serverHistories.start({
    ...plain,
    configuration: maskNodeServerConfiguration(configuration),
  })
  const sink = new NodeServerHistorySinkImpl({
    writer,
    sanitize: (text) => text,
  })
  const harness = await readyHarness({
    signIn: SIGN_IN,
    request: configuration.request,
    recording: [true],
    history: sink,
    capture: () => debuggerCapture(options.capture),
  })
  await harness.run.sendRequest('key-1', { secret: password })
  const [signIn] = harness.sender.exchanges
  signIn?.onSetCookie?.(['sid=s1d2e3f4a5b6c7d8e9; Path=/'])
  signIn?.response.resolve(RESPONSE_200)
  await waitUntil(
    () => harness.sender.exchanges.length === 2,
    'the declared request was sent',
  )
  harness.debug.hit(0)
  await waitUntil(
    () => harness.debug.resumed.length === 1,
    'the recorded stop went on',
  )
  const declared = harness.sender.exchanges[1]
  declared?.onSetCookie?.([])
  declared?.response.resolve({
    ...RESPONSE_200,
    body: declared.sanitize?.(options.answer) ?? '',
  })
  const view = await until(harness, (current) => current.state === 'responded')
  await harness.run.stop()
  sink.flush()
  await writer.seal({ elapsedMs: 900, reason: 'stopped' })
  const reloaded = await openServerRepository(t, { learningDirectory })
  const { serverHistories } = reloaded.repository
  return {
    view,
    events: harness.events,
    history: await serverHistories.read(plain.studyId),
    summary: await serverHistories.summarize(plain.studyId),
  }
}

// Value: protects=the replay of a run whose test account has an ordinary word as its password (`admin`, `user`): its stops open in the debugger, at the files, facts and requests the learner knows; fails_when=the password's mask reaches the stop's file, the name of an inspected value or the declared path, so the replay says the debugger state was not recorded; no_claim=what an answer of the chat hides
test('a run that signs in with a word of its own file names is saved whole, and the password stays hidden in what the program wrote', async (t) => {
  // Arrange
  const password = 'handler'

  // Act
  const { view, events, history, summary } = await savedRunSignedInWith(
    t,
    password,
    {
      path: '/api/handler/items?kind=handler',
      capture: {
        frameName: 'checkHandler(handler)',
        facts: [{ path: 'handler.id', mode: 'value', display: '"handler"' }],
        unavailable: ['type:handler.name'],
      },
      answer: '{"typed":"handler"}',
    },
  )

  // Assert
  // The one value the debugger could not read, and nothing about the debugger's state.
  assert.deepEqual(
    history.seal?.reasons.map(({ text }) => text),
    ['type:handler.name at stop 1 could not be read.'],
  )
  const stop = history.entries.find((entry) => entry.type === 'stop')
  assert.ok(stop)
  assert.equal(stop.source.path, 'src/handler.ts')
  assert.deepEqual(stop.facts, { 'value:handler.id': '"[masked]"' })
  assert.equal(stop.unavailable[0]?.path, 'type:handler.name')
  assert.equal(stop.frame.name, 'checkHandler([masked])')
  const { model } = presentServerHistory(history, summary)
  const answer = model.events.findLast((event) => event.type === 'response')
  assert.ok(answer)
  assert.equal(
    viewAt(model, answer.sequence).request?.line,
    'POST /api/handler/items?kind=handler',
  )
  assert.equal(
    history.entries.find((entry) => entry.type === 'response')?.body,
    '{"typed":"[masked]"}',
  )
  // The run says the same while it lives.
  assert.equal(view.request?.path, '/api/handler/items?kind=handler')
  const [recorded] = view.recordedStops ?? []
  assert.equal(recorded?.path, 'src/handler.ts')
  assert.equal(recorded?.unavailable[0]?.path, 'type:handler.name')
  assert.deepEqual(recorded?.facts, { 'value:handler.id': '"[masked]"' })
  const sent = events.findLast(({ type }) => type === 'node-server.request')
  assert.deepEqual(sent?.detail, {
    method: 'POST',
    path: '/api/handler/items?kind=handler',
    carried: ['cookies'],
    bodyBytes: 14,
    address: view.request?.address,
  })
})

// Value: protects=a session or a token that an answer gave and a request took into its path; fails_when=the value is shown or saved because the declared words around it are kept; no_claim=which values a run hides
test('a hidden value that a request took into its path is masked there, and the words the declaration wrote stay', () => {
  // Arrange
  const hideAdmin = (text: string): string =>
    text.replaceAll('admin', '[masked]')

  // Act
  const shown = maskTakenIntoPath(
    '/admin/items/admin/log?by=admin&kind=admin-7#admin',
    '/admin/items/{{id}}/log?by={{owner}}&kind={{kind}}#admin',
    hideAdmin,
  )

  // Assert
  assert.equal(
    shown,
    '/admin/items/[masked]/log?by=[masked]&kind=[masked]-7#admin',
  )
})

// Value: protects=a figure about a value whose name is also the learner's password (`customers.length`), in the replay of a server run; fails_when=the figure is refused because the name was masked, or the password stays in the words around it; no_claim=a value that only the debugger's snapshot holds, whose name is hidden there
test('a figure of a server replay finds a value whose name is the typed password, and its words hide the password', async (t) => {
  // Arrange
  const harness = await createHarness()
  t.after(() => harness.close())
  const { run, service, record, repository } = await startHistoryServerRun(
    harness,
    t,
  )
  await run.sendRequest('k1')
  const lengthAt = (line: number, display: string) =>
    run.history?.stop(
      20 + line,
      { declaredStopIndex: line - 2 },
      line,
      debuggerCapture({
        line,
        facts: [{ path: 'customers.length', mode: 'value', display }],
      }),
    )
  lengthAt(2, '3')
  lengthAt(3, '4')
  run.respond()
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  await service.registerLearnerSecrets(['customers'])
  const studyId = `${service.instanceId}_${record.id}`
  const { serverHistories } = repository
  const [first, second] = (await serverHistories.read(studyId)).entries.filter(
    ({ type }) => type === 'stop',
  )
  assert.ok(first && second)

  // Act
  const saved = await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: {
      question: 'What does the route add?',
      title: 'One more',
      summary: 'The list grows by one.',
      participants: [{ id: 'server', label: 'Server' }],
      steps: [
        {
          id: 'added',
          from: 'server',
          to: 'server',
          label: 'Added',
          explanation: 'The list holds one more.',
          evidence: 'observed',
          reference: {
            type: 'stop',
            sequence: first.sequence,
            sourceHash: sha256(HANDLER_SOURCE_TEXT),
          },
        },
      ],
    },
    explainers: [
      {
        id: 'grows',
        kind: 'carry',
        title: 'How many customers there are',
        point: 'One more.',
        steps: [
          { stop: first.sequence, fact: 'customers.length', label: 'Before' },
          { stop: second.sequence, fact: 'customers.length', label: 'After' },
        ],
      },
    ],
  })

  // Assert
  const [figure] =
    (await serverHistories.readFigures(studyId, saved.revision)) ?? []
  assert.ok(figure?.kind === 'carry')
  assert.equal(figure.title, 'How many [masked] there are')
  assert.deepEqual(
    figure.steps.map(({ cell }) => 'text' in cell && cell.text),
    ['3', '4'],
  )
})
