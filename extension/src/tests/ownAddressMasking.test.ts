import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import { StudyError } from '../errors'
import { startServer } from '../server'
import { leanStatusOf } from '../utils/leanStatusOf'
import { maskLearnerSecretData } from '../utils/maskLearnerSecretData'

import { createHarness } from './helpers'

/** What a chat reads whole and at once. */
const ANSWER_LIMIT_BYTES = 8_192

/** Short values a learner may type that are also words of Codebook's addresses, names and JSON. */
const COMMON_WORDS = ['code', 'page', 'true', 'build', 'profiles', 'help']

/** Opens a service in which the learner typed the values, and an MCP client that reads it both ways. */
async function openTypedService(
  context: TestContext,
  learnerValues: readonly string[],
) {
  const harness = await createHarness()
  const { service } = harness
  await service.registerLearnerSecrets(learnerValues)
  const endpoint = await startServer(service)
  const client = new Client({ name: 'own-address-test', version: '1.0' })
  // Before the connection: one that fails leaves a server to close too.
  context.after(async () => {
    try {
      await client.close()
    } finally {
      await endpoint.close().finally(() => harness.close())
    }
  })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.descriptor.url), {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    }),
  )
  /** Reads an address with the tool and as an MCP resource, and gives the one JSON value both answer. */
  const read = async (uri: string) => {
    const tool = await client.callTool({
      name: 'codebook_read_resource',
      arguments: { uri },
    })
    const { data } = z
      .object({ data: z.union([z.looseObject({}), z.array(z.unknown())]) })
      .parse(tool.structuredContent)
    const [native] = (await client.readResource({ uri })).contents
    assert.ok(native && 'text' in native && typeof native.text === 'string')
    assert.deepEqual(JSON.parse(native.text), data, uri)
    const bytes = Buffer.byteLength(native.text)
    assert.ok(bytes <= ANSWER_LIMIT_BYTES, `${uri} takes ${bytes} bytes`)
    return data
  }
  return { service, client, read }
}

// protects=the way from the status to every part it left out, whatever short word the learner typed; fails_when=an address or the name of a part is masked, a part answers no JSON, or the tool and the MCP read differ; no_claim=addresses that stand inside a sentence of a run's own answer
test('every address of the status leads to its part after the learner typed a word that the addresses hold', async (context) => {
  // Arrange
  const { client, read } = await openTypedService(context, COMMON_WORDS)
  // Act
  const answer = await client.callTool({
    name: 'codebook_status',
    arguments: {},
  })
  const { data } = z
    .object({
      data: z.looseObject({
        instanceId: z.string(),
        profiles: z.array(z.object({ id: z.string(), helpUri: z.string() })),
        details: z.object({
          readAt: z.string(),
          profile: z.string(),
          members: z.array(z.string()),
        }),
      }),
    })
    .parse(answer.structuredContent)
  // Assert
  const { instanceId, details, profiles } = data
  assert.equal(details.readAt, `codebook://${instanceId}/status/<member>`)
  assert.equal(details.profile, `codebook://${instanceId}/status/profiles/<id>`)
  assert.ok(details.members.includes('build'))
  for (const member of details.members)
    await read(details.readAt.replace('<member>', member))
  for (const { id, helpUri } of profiles) {
    await read(details.profile.replace('<id>', id))
    await read(helpUri)
  }
  // A single yes or no answers an object under its name.
  assert.deepEqual(await read(`codebook://${instanceId}/status/stopping`), {
    stopping: false,
  })
})

// protects=the help a chat follows to a start: its addresses, its names and its length do not depend on what the learner typed; fails_when=a word of a help is masked, which breaks an address, lengthens the page past what a chat shows and tells which word the learner typed; no_claim=the answers of a run
test('a help answers the same page, at most as long as a chat shows, after the learner typed a word it holds', async (context) => {
  // Arrange
  const plain = await openTypedService(context, [])
  const typed = await openTypedService(context, COMMON_WORDS)
  const addresses = [
    'codebook://help/repository-browser',
    'codebook://help/repository-browser/staticPageQuickStart',
    'codebook://help/node-test',
    'codebook://help/errors/BUSY',
  ]
  // Act / Assert
  for (const address of addresses)
    assert.deepEqual(
      await typed.read(address),
      await plain.read(address),
      address,
    )
})

// protects=a value the learner typed stays hidden wherever the status quotes it, in an answer that still fits; fails_when=the status is no longer masked, or is measured before the mask makes it longer; no_claim=the masking of a run's own resource
test('codebook_status hides what the learner typed in a failure it quotes and stays short with a value that occurs everywhere', async (context) => {
  // Arrange
  const { service } = await openTypedService(context, [])
  const whole = await service.status()
  const status = {
    ...whole,
    runs: Array.from({ length: 16 }, (_, index) => ({
      runId: `22222222-2222-4222-8222-2222222222${String(index).padStart(2, '0')}`,
      uri: `codebook://${whole.instanceId}/runs/22222222-2222-4222-8222-2222222222${String(index).padStart(2, '0')}`,
      state: 'failed',
      error: new StudyError(
        'RUNTIME_FAILED',
        'The sign-in with orange-tree-7 was refused by the server of the application.',
      ).describe(),
    })),
  } as unknown as typeof whole
  // Act
  const quoted = JSON.stringify(
    leanStatusOf(status, new Set(['orange-tree-7'])),
  )
  const dense = leanStatusOf(status, new Set(['e']))
  // Assert
  assert.equal(quoted.includes('orange-tree-7'), false)
  assert.ok(quoted.includes('The sign-in with [masked] was refused'))
  assert.ok(Buffer.byteLength(JSON.stringify(dense)) <= ANSWER_LIMIT_BYTES)
})

// protects=the address of an error's recovery, which a chat reads after each refusal; fails_when=the mask changes it because the learner typed a word of it, or another value under that name keeps a secret; no_claim=addresses inside the recovery's sentence
test('the address of an error’s recovery stays whole after the learner typed a word it holds', () => {
  // Arrange
  const { docs } = new StudyError('BUSY', 'Another run is active.').describe()
  // Act
  const masked = maskLearnerSecretData(
    { docs, other: { docs: 'codebook://help/orange-tree-7' } },
    new Set(['code', 'orange-tree-7']),
  )
  // Assert
  assert.deepEqual(masked, {
    docs: 'codebook://help/errors/BUSY',
    other: { docs: '[masked]book://help/[masked]' },
  })
})

// protects=the way to a wrapped app: the word that says devServer.command starts it, and the count of such apps the list leaves out; fails_when=a word the learner typed changes Codebook's own word, so the app reads as one that cannot start; no_claim=which apps the discovery marks
test('codebook_status keeps the apps that a declaration starts, and their count, after the learner typed a word of it', async (context) => {
  // Arrange
  const { service } = await openTypedService(context, [])
  const whole = await service.status()
  const status = {
    ...whole,
    profiles: [
      {
        id: 'repository-browser',
        helpUri: 'codebook://help/repository-browser',
        configurationVersions: [3],
        prerequisites: {
          ready: false,
          missing: [],
          adapters: {
            'vite-dev': {
              ready: false,
              missing: [],
              packages: Array.from({ length: 7 }, (_, index) => ({
                packageRoot: `apps/shop-${index}`,
                ready: false,
                missing: ['Its dev script starts through a wrapper command.'],
                startableWith: 'devServer.command',
              })),
            },
            // A folder of a Laravel application, which the other adapter starts.
            'react-scripts-dev': {
              ready: false,
              missing: [],
              startableWith: 'adapter: "laravel-dev"',
            },
          },
        },
      },
    ],
  } as unknown as typeof whole
  // Act
  const lean = leanStatusOf(status, new Set(['command', 'laravel']))
  // Assert
  const { adapters } = z
    .object({
      profiles: z.tuple([
        z.object({
          prerequisites: z.object({
            adapters: z.object({
              'vite-dev': z.object({
                packages: z.array(z.looseObject({})),
                moreStartableWithDevServer: z.number(),
              }),
              'react-scripts-dev': z.object({ startableWith: z.string() }),
            }),
          }),
        }),
      ]),
    })
    .parse(lean).profiles[0].prerequisites
  assert.equal(adapters['vite-dev'].packages.length, 5)
  assert.deepEqual(adapters['vite-dev'].packages[0], {
    packageRoot: 'apps/shop-0',
    ready: false,
    missing: ['Its dev script starts through a wrapper [masked].'],
    startableWith: 'devServer.command',
  })
  assert.equal(adapters['vite-dev'].moreStartableWithDevServer, 2)
  assert.equal(
    adapters['react-scripts-dev'].startableWith,
    'adapter: "laravel-dev"',
  )
})

// protects=a long sentence of the status, such as a missing prerequisite that quotes a program's output: the address that names it leads to all of it; fails_when=the answer names an address below a single text, which nothing answers, or a page shows a part of a secret; no_claim=sentences of ordinary length, which one answer holds
test('a single text of the status longer than an answer is read in pages at its own address', async (context) => {
  // Arrange
  const { service, client } = await openTypedService(context, ['orange-tree-7'])
  const sentence = `${'依存が見つかりません。'.repeat(300)}orange-tree-7${'。次へ'.repeat(900)}`
  const whole = await service.status()
  service.status = async () => ({
    ...whole,
    prerequisites: { ...whole.prerequisites, missing: [sentence] },
  })
  const uri = `codebook://${service.instanceId}/status/prerequisites/missing/0`
  // Act
  const pages: string[] = []
  let next: string | undefined = uri
  while (next && pages.length < 20) {
    const [page] = (await client.readResource({ uri: next })).contents
    assert.ok(page && 'text' in page && typeof page.text === 'string')
    assert.ok(Buffer.byteLength(page.text) <= ANSWER_LIMIT_BYTES)
    const { content, nextUri } = JSON.parse(page.text)
    pages.push(content)
    next = nextUri
  }
  // Assert
  assert.ok(pages.length > 1)
  assert.deepEqual(JSON.parse(pages.join('')), {
    0: sentence.replace('orange-tree-7', '[masked]'),
  })
})
