import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startServer } from '../server'
import type { StudyService } from '../service'

import { createHarness } from './helpers'
import { createBashScriptHarness } from './utils/bashScriptHarness'
import { configuredServiceHarness } from './utils/configuredServiceHarness'
import { ControlledOperationsRuntime } from './utils/controlledOperationsRuntime'
import { defer } from './utils/defer'
import { FakeChromeExtensionRuntime } from './utils/fakeChromeExtensionRuntime'
import { realProcessStart } from './utils/realProcessStart'
import {
  chromeExtensionConfigurationOf,
  startFakeChromeExtensionRun,
} from './utils/startFakeChromeExtensionRun'
import { startFakeNodeServerRun } from './utils/startFakeNodeServerRun'

before(async () => {
  await realProcessStart(process.pid)
})

const WHILE_ASKING =
  'The editor asks the learner now. Tell them so once, in one sentence, then read runUri again with waitSeconds: 45: it answers when they have decided. Do not ask them in the chat.'

/** Reads a run as a chat does, over MCP. */
async function chatOf(context: TestContext, service: StudyService) {
  const endpoint = await startServer(service)
  const client = new Client({ name: 'while-asking-test', version: '1.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.descriptor.url), {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    }),
  )
  context.after(async () => {
    await client.close()
    await endpoint.close()
  })
  return async (uri: string, waitSeconds?: number) => {
    const answer = await client.callTool({
      name: 'codebook_read_resource',
      arguments: { uri, ...(waitSeconds !== undefined && { waitSeconds }) },
    })
    return z
      .object({
        data: z.looseObject({
          state: z.string(),
          whileAsking: z.string().optional(),
        }),
      })
      .parse(answer.structuredContent).data
  }
}

// Protects: a learner who is asked once, by the editor. The chat's second read came back at once with the same open dialog, so the chat asked "Did you choose Run once?" as well (Copilot Chat with MAI Code 2, 2026-12-25).
test('a chat that saw the open question of a Bash script run is told to wait, and its next waiting read answers once the learner decided', async (context) => {
  // Arrange
  const { service, start } = await createBashScriptHarness(context)
  const { record, answer } = await start({ confirms: false })
  const read = await chatOf(context, service)
  const runUri = service.uri(record.id)

  // Act
  const seen = await read(runUri)
  let hasAnswered = false
  const next = read(runUri, 45).finally(() => (hasAnswered = true))
  await delay(700)
  const answeredWhileAsked = hasAnswered
  answer.resolve(true)
  const decided = await next

  // Assert
  assert.equal(seen.state, 'confirming')
  assert.equal(seen.whileAsking, WHILE_ASKING)
  assert.equal(answeredWhileAsked, false)
  assert.equal(decided.state, 'paused')
  assert.equal('whileAsking' in decided, false)
})

// Protects: the same for a request that changes data: the run itself reads ready while its dialog stands open.
test('a server run says that the editor asks while the learner confirms a request that changes data', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const answer = defer<boolean>()
  const { service, record, receipt } = await startFakeNodeServerRun(harness, {
    request: {
      method: 'POST',
      path: '/orders',
      contentType: 'application/json',
      body: '{}',
    },
    confirm: () => answer.promise,
  })
  const before = service.state(record)

  // Act
  const sending = service.performAction({
    ...receipt,
    key: 'send',
    action: 'http-request',
  })
  await waitUntil(
    () => record.nodeServer?.isAsking === true,
    'the editor asks for the request',
  )
  const asking = service.state(record)
  answer.resolve(true)
  await sending
  const sent = service.state(record)

  // Assert
  assert.equal('whileAsking' in before, false)
  assert.equal(asking.whileAsking, WHILE_ASKING)
  assert.equal('whileAsking' in sent, false)
})

// Protects: the same for the operations of a browser run with the learner's saved session, and for the build of a library.
test('a browser run says that the editor asks while the learner confirms its operations or a library build', async (context) => {
  // Arrange
  const harness = await configuredServiceHarness(
    context,
    undefined,
    (directory, definition) =>
      new ControlledOperationsRuntime(directory, definition),
  )
  const { service, configuration, environment } = harness
  const answer = defer<boolean>()
  environment.confirmSavedSessionOperations = () => answer.promise
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: 'repository-browser',
    key: 'start',
    configuration: {
      version: 3,
      adapter: configuration.adapter,
      book: configuration.book,
      source: configuration.source,
      participant: 'browser',
      entryPath: '/reception/bookings/create',
      afterOperation: 1,
      before: configuration.action.before,
      after: configuration.action.after,
      operations: [{ kind: 'click', title: 'Pending', selector: '#pending' }],
      inspections: configuration.inspections,
    },
  })
  const record = service.record(receipt)
  await record.preparation
  const runtime = harness.runtimes[0]
  assert.ok(runtime instanceof ControlledOperationsRuntime)
  runtime.session = 'saved'
  const before = service.state(record)

  // Act
  const sending = service.performAction({
    ...receipt,
    key: 'op-1',
    action: 'repository-operation',
  })
  const asking = service.state(record)
  answer.resolve(true)
  await sending
  const sent = service.state(record)
  const view = runtime.view()
  context.mock.method(runtime, 'view', () => ({
    ...view,
    libraryPhase: 'confirming',
  }))
  const building = service.state(record)

  // Assert
  assert.equal('whileAsking' in before, false)
  assert.equal(asking.whileAsking, WHILE_ASKING)
  assert.equal('whileAsking' in sent, false)
  assert.equal(building.whileAsking, WHILE_ASKING)
})

// Protects: the chat asks the learner a second time while the dialog of their own Review again stands open.
test('a browser run says that the editor asks while the learner reviews its operations again', async (context) => {
  // Arrange
  const { service, configuration, environment, runtimes } =
    await configuredServiceHarness(
      context,
      undefined,
      (directory, definition) =>
        new ControlledOperationsRuntime(directory, definition),
    )
  const review = defer<boolean>()
  const answers = [Promise.resolve(false), review.promise]
  environment.confirmSavedSessionOperations = () => answers.shift()!
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: 'repository-browser',
    key: 'start',
    configuration: {
      version: 3,
      adapter: configuration.adapter,
      book: configuration.book,
      source: configuration.source,
      participant: 'browser',
      entryPath: '/reception/bookings/create',
      afterOperation: 1,
      before: configuration.action.before,
      after: configuration.action.after,
      operations: [{ kind: 'click', title: 'Pending', selector: '#pending' }],
      inspections: configuration.inspections,
    },
  })
  const record = service.record(receipt)
  await record.preparation
  const [runtime] = runtimes
  assert.ok(runtime instanceof ControlledOperationsRuntime)
  runtime.session = 'saved'
  await assert.rejects(
    service.performAction({
      ...receipt,
      key: 'op-1',
      action: 'repository-operation',
    }),
    /declined the dialog/,
  )
  const declined = service.state(record)

  // Act
  const reviewing = service.reviewSavedSessionOperations(record.id)
  const asking = service.state(record)
  review.resolve(true)
  await reviewing
  const confirmed = service.state(record)

  // Assert
  assert.equal('whileAsking' in declined, false)
  assert.equal(asking.whileAsking, WHILE_ASKING)
  assert.equal('whileAsking' in confirmed, false)
})

const COME_BACK =
  /in front\. Tell the learner once, in one sentence, to come back to that window/

// Protects: a learner who asked the chat and turned to another window. The chat read only "preparing" until the start failed, and nobody told them that the run waited for them.
test('a chat that waits for a page run is told at once that the learner has to come back to the editor window', async (context) => {
  // Arrange
  const { service, configuration, runtimes } = await configuredServiceHarness(
    context,
    undefined,
    (directory, definition) =>
      new ControlledOperationsRuntime(directory, definition),
  )
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: 'repository-browser',
    key: 'start',
    configuration,
  })
  const record = service.record(receipt)
  await record.preparation
  const [runtime] = runtimes
  assert.ok(runtime)
  record.prepared = false
  const view = runtime.view()
  const shown = context.mock.method(runtime, 'view', () => ({
    ...view,
    awaitsWindow: true,
  }))
  const read = await chatOf(context, service)
  const runUri = service.uri(record.id)

  // Act
  const away = await read(runUri, 45)
  let hasAnswered = false
  const next = read(runUri, 45).finally(() => (hasAnswered = true))
  await delay(700)
  const answeredWhileAway = hasAnswered
  shown.mock.restore()
  record.prepared = true
  const back = await next

  // Assert
  assert.equal(away.state, 'preparing')
  assert.match(String(away.message), /^Waiting for the editor window/)
  assert.match(away.whileAsking ?? '', COME_BACK)
  assert.equal(answeredWhileAway, false)
  assert.equal(back.state, 'ready')
  assert.equal('whileAsking' in back, false)
  assert.equal('message' in back, false)
})

// Protects: the same for a Chrome extension, whose Application view waits for the window as well.
test('a Chrome extension run says that it waits for the editor window, and stops saying so when the learner is back', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service, record, created } =
    await startFakeChromeExtensionRun(harness)
  const [input] = created
  assert.ok(input?.onWindowAwaited)

  // Act
  input.onWindowAwaited(true)
  const away = service.state(record)
  input.onWindowAwaited(false)
  const back = service.state(record)

  // Assert
  assert.match(away.message ?? '', /^Waiting for the editor window/)
  assert.match(away.whileAsking ?? '', COME_BACK)
  assert.equal('message' in back, false)
  assert.equal('whileAsking' in back, false)
})

// Protects: the minute in which the learner can still come back. The start of an extension run answered only after 40 s, when 20 s were left.
test('the start of a Chrome extension run answers as soon as it waits for the editor window', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service } = harness
  const run = new FakeChromeExtensionRuntime()
  run.prepareGate = defer<void>()
  service.environment.createChromeExtensionRun = async (input) => {
    setTimeout(() => input.onWindowAwaited?.(true), 20)
    return run
  }

  // Act
  const answer = await service.startOnStoredBook({
    instanceId: service.instanceId,
    profile: 'chrome-extension',
    key: 'start',
    configuration: chromeExtensionConfigurationOf(harness),
  })
  run.prepareGate.resolve()
  await service.record(answer).preparation

  // Assert
  assert.equal(answer.phase, 'installing')
  assert.match(answer.whileAsking ?? '', COME_BACK)
})

// Protects: a learner who reads what the version changes finds why the chat does not ask them again.
test('the README says that the chat waits for the answer to a question of the editor', async () => {
  // Act
  const readme = await readFile(join(__dirname, '../../README.md'), 'utf8')

  // Assert
  assert.ok(
    readme.includes(
      'While the editor asks you something, `whileAsking` tells the chat to wait for your answer there, and not to ask you again.',
    ),
  )
})
