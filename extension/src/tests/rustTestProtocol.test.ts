import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { rustTestConfigSchema } from '../rustTestConfigSchemas'
import { startServer } from '../server'

import type { FakeRustTestRuntime } from './utils/fakeRustTestRuntime'
import {
  createRustTestHarness,
  startFakeRustTestRun,
} from './utils/rustTestHarness'

const toolResultSchema = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.looseObject({
    ok: z.boolean(),
    error: z.looseObject({ code: z.string(), message: z.string() }).optional(),
    state: z.looseObject({ state: z.string() }).optional(),
    data: z.looseObject({}).optional(),
  }),
})

/** Serves a Rust test harness over MCP and connects a client to it. */
async function connectedRustHarness(context: TestContext) {
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const endpoint = await startServer(harness.service)
  context.after(() => endpoint.close())
  const client = new Client({ name: 'rust-test-protocol-test', version: '1.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.descriptor.url), {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    }),
  )
  context.after(() => client.close())
  return { harness, client }
}

/** Calls codebook_continue on a test paused at its first stop and resolves with the answer once the fake run resumed and the test drove it to an outcome. */
async function continueThrough(
  context: TestContext,
  reach: (run: FakeRustTestRuntime) => void,
) {
  const { harness, client } = await connectedRustHarness(context)
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0)
  const args = service.state(record).participants.server?.continueArguments
  assert.ok(args)
  const pending = client.callTool({
    name: 'codebook_continue',
    arguments: args,
  })
  await waitUntil(
    () => run.calls.some((call) => call.startsWith('continue:')),
    'the run resumed',
  )
  reach(run)
  return toolResultSchema.parse(await pending)
}

// protects=codebook://help/rust-test is listed among the MCP resources and readable, and its walkthrough or sample names every field the rust-test schema declares; fails_when=the resource is not registered or served, or a schema field is missing from the help a chat follows; no_claim=the schema rules themselves
test('codebook://help/rust-test is listed, readable and names every declaration field', async (context) => {
  // Arrange
  const { client } = await connectedRustHarness(context)

  // Act
  const listed = (await client.listResources()).resources.map(
    (resource) => resource.uri,
  )
  const read = await client.readResource({
    uri: 'codebook://help/rust-test/all',
  })
  const help = JSON.parse(
    z.object({ text: z.string() }).parse(read.contents[0]).text,
  )
  const guidance = `${JSON.stringify(help.walkthrough)} ${JSON.stringify(help.cargo)} ${Object.keys(help.configurationExample).join(' ')}`
  const unnamedFields = Object.keys(rustTestConfigSchema.shape).filter(
    (field) => !guidance.includes(field),
  )

  // Assert
  assert.ok(listed.includes('codebook://help/rust-test'))
  assert.equal(help.profile, 'rust-test')
  assert.deepEqual(unnamedFields, [])
})

// protects=a wrong rust-test declaration sent through codebook_start reaches the service and is answered INVALID_CONFIGURATION naming the rust-test help, not the SDK's input validation error; fails_when=the tool boundary checks rust-test against another profile's schema; no_claim=each rule's wording
test('codebook_start answers a wrong rust-test declaration with INVALID_CONFIGURATION naming its help', async (context) => {
  // Arrange
  const { harness, client } = await connectedRustHarness(context)

  // Act
  const answer = toolResultSchema.parse(
    await client.callTool({
      name: 'codebook_start',
      arguments: {
        instanceId: harness.service.instanceId,
        profile: 'rust-test',
        key: 'wrong',
        configuration: { ...harness.configuration, testName: '-q' },
      },
    }),
  )

  // Assert
  assert.equal(answer.isError, true)
  assert.equal(answer.structuredContent.error?.code, 'INVALID_CONFIGURATION')
  assert.match(
    answer.structuredContent.error?.message ?? '',
    /See codebook:\/\/help\/rust-test\.$/,
  )
})

// protects=a rust-test run that fails during the continuation wait is isError with the run's error and state beside it, as a node-script failure is; fails_when=the failure reads as a successful continuation; no_claim=the wording of the cause
test('codebook_continue answers a failed Rust test run as an error with the run state beside it', async (context) => {
  // Act
  const answer = await continueThrough(context, (run) =>
    run.fail(new StudyError('RUST_TEST_FAILED', 'lldb-dap stopped answering.')),
  )

  // Assert
  assert.equal(answer.isError, true)
  assert.equal(answer.structuredContent.ok, false)
  assert.equal(answer.structuredContent.error?.code, 'RUST_TEST_FAILED')
  assert.ok(answer.structuredContent.state)
})

// protects=a failing test's own exit is an observed end and stays a result of codebook_continue; fails_when=the failing exit is isError; no_claim=the verdict's parsing
test('codebook_continue answers a failing Rust test exit as a result', async (context) => {
  // Act
  const answer = await continueThrough(context, (run) =>
    run.exit({ outcome: 'failed', exitCode: 101, passed: 0, failed: 1 }),
  )

  // Assert
  assert.equal(answer.isError, undefined)
  assert.equal(answer.structuredContent.ok, true)
  assert.equal(
    (answer.structuredContent.data as { next?: string }).next,
    'ended',
  )
})

// protects=the MCP instructions route a Rust crate test question to rust-test with its help and the API 1.52 gate; fails_when=the profile, its help or the gate is missing from the instructions; no_claim=the bundled skill
test('the MCP instructions name rust-test, its help and the API 1.52 gate', async (context) => {
  // Arrange
  const { client } = await connectedRustHarness(context)

  // Act
  const instructions = client.getInstructions() ?? ''

  // Assert
  assert.ok(
    instructions.includes(
      'rust-test (since API 1.52) uses codebook://help/rust-test',
    ),
  )
  assert.ok(
    instructions.includes(
      'use it on API 1.52 or later, and on an older API tell the learner to update Codebook',
    ),
  )
})
