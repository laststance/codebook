import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startServer } from '../server'

import {
  createPhpTestHarness,
  phpCartDeclaration,
} from './utils/phpTestHarness'

const toolResultSchema = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.looseObject({
    ok: z.boolean(),
    error: z.looseObject({ code: z.string(), message: z.string() }).optional(),
    state: z.looseObject({ state: z.string() }).optional(),
    data: z.looseObject({}).optional(),
  }),
})

/** Serves the PHP harness over MCP and connects a chat to it. */
async function connectedPhpHarness(context: TestContext) {
  const harness = await createPhpTestHarness(context)
  const endpoint = await startServer(harness.service)
  context.after(() => endpoint.close())
  const client = new Client({ name: 'php-test-protocol-test', version: '1.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.descriptor.url), {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    }),
  )
  context.after(() => client.close())
  return { ...harness, client }
}

// Value: protects=a chat that only knows the tools finds PHP tests and corrects a wrong declaration from the profile's own refusal; fails_when=the help is no resource, or the tool boundary checks the declaration against another profile and answers the SDK's error; no_claim=each rule's wording
test('a chat finds the php-test help among the resources, and its wrong declaration is refused with that help named', async (context) => {
  // Arrange
  const { client, service } = await connectedPhpHarness(context)

  // Act
  const { resources } = await client.listResources()
  const answer = toolResultSchema.parse(
    await client.callTool({
      name: 'codebook_start',
      arguments: {
        instanceId: service.instanceId,
        profile: 'php-test',
        key: 'wrong',
        configuration: { ...phpCartDeclaration(), testFile: 'src/cart.ts' },
      },
    }),
  )

  // Assert
  assert.ok(resources.some(({ uri }) => uri === 'codebook://help/php-test'))
  assert.equal(answer.isError, true)
  assert.equal(answer.structuredContent.error?.code, 'INVALID_CONFIGURATION')
  assert.match(
    answer.structuredContent.error?.message ?? '',
    /^configuration\.testFile: Select a PHP source file ending with "\.php"\. See codebook:\/\/help\/php-test\.$/,
  )
})

// Value: protects=a chat never takes a broken run for a finished one: the answer of its Continue is an error with the run's state; fails_when=a lost connection answers as a success, or a failing test as an error; no_claim=that the debugger notices the loss
test('a Continue of a PHP test answers a lost connection as an error of the run, and a failing test as a result', async (context) => {
  // Arrange
  const { client, service, start } = await connectedPhpHarness(context)
  const continueThrough = async (
    key: string,
    reach: (run: Awaited<ReturnType<typeof start>>['run']) => void,
  ) => {
    const { run, record } = await start({ key })
    run.pauseAt(0)
    const state = service.state(record)
    assert.ok('phpTest' in state && state.phpTest?.continueArguments)
    const pending = client.callTool({
      name: 'codebook_continue',
      arguments: { ...state.phpTest.continueArguments },
    })
    await waitUntil(() => run.calls.includes('continue:1'), 'the test goes on')
    reach(run)
    const answer = toolResultSchema.parse(await pending)
    await service.stop({ instanceId: service.instanceId, runId: record.id })
    return answer
  }

  // Act
  const lost = await continueThrough('lost', (run) => run.loseConnection())
  const failing = await continueThrough('failing', (run) => run.exit(1))

  // Assert
  assert.equal(lost.isError, true)
  assert.equal(lost.structuredContent.error?.code, 'PHP_TEST_FAILED')
  assert.match(
    lost.structuredContent.error?.message ?? '',
    /^The connection to PHP's Xdebug broke/,
  )
  assert.ok(lost.structuredContent.state)
  assert.notEqual(failing.isError, true)
  assert.equal(failing.structuredContent.data?.next, 'ended')
})
