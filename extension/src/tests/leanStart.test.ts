import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import { bashScriptConfigSchema } from '../bashScriptConfigSchemas'
import { chromeExtensionConfigSchema } from '../chromeExtensionConfigSchemas'
import { ERROR_RECOVERY, StudyError } from '../errors'
import { nodeScriptConfigSchema } from '../nodeScriptConfigSchemas'
import { nodeServerConfigSchema } from '../nodeServerConfigSchemas'
import { nodeTestConfigSchema } from '../nodeTestConfigSchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { phpTestConfigSchema } from '../phpTestConfigSchemas'
import { liveRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { readResource } from '../resources'
import { rustBinConfigSchema } from '../rustBinConfigSchemas'
import { rustTestConfigSchema } from '../rustTestConfigSchemas'
import { startSchema } from '../schemas'
import { startServer } from '../server'
import { swiftTestConfigSchema } from '../swiftTestConfigSchemas'
import { leanStatusOf } from '../utils/leanStatusOf'
import { readHelpPage } from '../utils/readHelpPage'

import { createHarness } from './helpers'

/** What a chat reads whole and at once: VS Code's Local chat writes a longer answer to a file, and its Copilot harness counts the text and the structured result together. */
const ANSWER_LIMIT_BYTES = 8_192

type Service = Awaited<ReturnType<typeof createHarness>>['service']

/** Measures an answer as the tool sends it. */
const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

/** Opens a service that closes with the test. */
async function openService(context: TestContext): Promise<Service> {
  const harness = await createHarness()
  context.after(() => harness.close())
  return harness.service
}

/** Reads a JSON resource. */
async function readJson(service: Service, uri: string) {
  const resource = await readResource(service, uri)
  if (!('text' in resource)) throw new Error(`${uri} did not return JSON.`)
  return JSON.parse(resource.text)
}

/** Connects an MCP client to the service, closed again with the test. */
async function connectClient(context: TestContext, service: Service) {
  const endpoint = await startServer(service)
  const client = new Client({ name: 'lean-start-test', version: '1.0' })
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
  return client
}

/** Lists every help the server offers, a profile that a later version adds included. */
async function helpUrisOf(client: Client): Promise<string[]> {
  const { resources } = await client.listResources()
  return resources
    .map((resource) => resource.uri)
    .filter((uri) => uri.startsWith('codebook://help/'))
}

/** Puts a folded answer together again from the addresses it names, and keeps the length of every answer read. */
async function unfold(
  value: unknown,
  uri: string,
  read: (uri: string) => Promise<unknown>,
): Promise<unknown> {
  if (typeof value !== 'object' || value === null) return value
  if (Array.isArray(value))
    return Promise.all(
      value.map((entry, index) =>
        typeof entry?.readAt === 'string'
          ? readMember(`${uri}/${index}`, String(index), read)
          : entry,
      ),
    )
  const { more, ...members } = value as Record<string, unknown> & {
    more?: { readAt: string; members: string[] }
  }
  if (!more) return value
  assert.equal(more.readAt, `${uri}/<member>`)
  const folded = await Promise.all(
    more.members.map(async (name) => [
      name,
      await readMember(`${uri}/${encodeURIComponent(name)}`, name, read),
    ]),
  )
  return { ...members, ...Object.fromEntries(folded) }
}

/** Reads one member at its own address and unfolds it. */
async function readMember(
  uri: string,
  name: string,
  read: (uri: string) => Promise<unknown>,
): Promise<unknown> {
  const answer = (await read(uri)) as Record<string, unknown>
  return unfold(answer[name], uri, read)
}

// protects=the learner's wait before a run: each start page is read whole and at once; fails_when=a sentence that is added to a help, or a new profile, makes its first page longer than a chat shows, or a page gives way with one of the parts it exists for; no_claim=how a chat model uses the page
test('every help answers a first page that an editor chat shows whole, and each start page keeps its example, rules and calls', async (context) => {
  // Arrange
  const service = await openService(context)
  const client = await connectClient(context, service)
  // Act
  const uris = await helpUrisOf(client)
  const pages = new Map<string, Record<string, unknown>>()
  for (const uri of uris) pages.set(uri, await readJson(service, uri))
  // Assert
  assert.ok(uris.length >= 11)
  for (const [uri, page] of pages)
    assert.ok(
      bytesOf(page) <= ANSWER_LIMIT_BYTES,
      `${uri} takes ${bytesOf(page)} bytes`,
    )
  // The Copilot harness writes an answer to a file once its text and its structured result together pass 20,480 bytes.
  const { content, structuredContent } = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: 'codebook://help/node-test' },
  })
  const sent = z.array(z.object({ text: z.string() })).parse(content)
  assert.ok(
    Buffer.byteLength(sent[0]!.text) + bytesOf(structuredContent) < 20_480,
  )
  const profiles = (await service.status()).profiles
  for (const profile of profiles) {
    const page = pages.get(profile.helpUri)
    assert.deepEqual(
      [
        'chooseWhen',
        'example',
        'rules',
        'tellTheLearnerFirst',
        'callsToFirstStop',
        'sections',
      ].filter((part) => page?.[part] === undefined),
      [],
      profile.helpUri,
    )
  }
})

// protects=the start page of each browser adapter, which a chat reaches from the status: it holds the configuration and the calls and is read whole; fails_when=an adapter's quick start grows past the limit, or gives way with its configuration or its call order; no_claim=the sections it names
test('every browser adapter’s own start page fits an answer with its configuration, its calls and the rules', async (context) => {
  // Arrange
  const service = await openService(context)
  const { adapters } = await readJson(
    service,
    'codebook://help/repository-browser',
  )
  // Act / Assert
  assert.deepEqual(Object.keys(adapters), [
    'next-dev-webpack',
    'vite-dev',
    'react-scripts-dev',
    'expo-web-dev',
    'static-page',
    'laravel-dev',
  ])
  for (const { readAt } of Object.values<{ readAt: string }>(adapters)) {
    const page = await readJson(service, readAt)
    assert.ok(
      bytesOf(page) <= ANSWER_LIMIT_BYTES,
      `${readAt} takes ${bytesOf(page)} bytes`,
    )
    // A Laravel page has a help of its own, whose start page holds the whole example as a profile's does.
    if (readAt === 'codebook://help/laravel-dev') {
      assert.equal(page.example.configuration.adapter, 'laravel-dev')
      assert.ok(page.callsToFirstStop.length > 0, readAt)
      assert.equal(page.rules.length, 15)
      continue
    }
    assert.ok(page.configuration ?? page.configurationNested, readAt)
    assert.ok(page.callOrder.length > 0, readAt)
    assert.equal(page.rules.length, 7)
  }
})

// protects=everything the helps hold: each text stays readable at an address of its own, in answers a chat shows whole; fails_when=a section is lost or changed on the way to its address, or an address answers more than a chat shows; no_claim=how many reads a rarely needed text takes
test('every text of every help is read whole at its own address, and no answer is longer than a chat shows', async (context) => {
  // Arrange
  const service = await openService(context)
  const client = await connectClient(context, service)
  for (const uri of await helpUrisOf(client)) {
    const whole = await readJson(service, `${uri}/all`)
    const longAnswers: string[] = []
    const read = async (address: string) => {
      const answer = await readHelpPage(address, async () => whole)
      if (bytesOf(answer) > ANSWER_LIMIT_BYTES)
        longAnswers.push(`${address}: ${bytesOf(answer)} bytes`)
      return answer
    }
    // Act
    const rebuilt: Record<string, unknown> = {}
    for (const name of Object.keys(whole)) {
      const address = `${uri}/${name}`
      const answer = (await read(address)) as Record<string, unknown>
      // An adapter's quick start stands without its name, beside the rules of every browser start.
      const {
        rules: _rules,
        tellTheLearnerFirst: _duties,
        ...quickStart
      } = answer
      rebuilt[name] = await unfold(
        Object.hasOwn(answer, name) ? answer[name] : quickStart,
        address,
        read,
      )
    }
    // Assert
    assert.deepEqual(longAnswers, [], uri)
    assert.deepEqual(rebuilt, whole, uri)
  }
})

/** Replaces every placeholder of an example with a value of the kind it names. */
function filledExample(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(filledExample)
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([name, member]) => [
        name,
        name === 'revision'
          ? 1
          : name === 'port'
            ? 4310
            : filledExample(member),
      ]),
    )
  if (typeof value !== 'string' || !value.startsWith('<')) return value
  if (value.startsWith('<hash')) return 'a'.repeat(64)
  if (value.startsWith('<instanceId'))
    return '11111111-1111-4111-8111-111111111111'
  return 'my-value'
}

// protects=a chat that fills the start page's example and calls codebook_start: the example is complete for its profile; fails_when=a field that became required is missing from an example, or a placeholder stands where a fixed value belongs; no_claim=that the example's paths exist in a repository
test('the example of every start page is a complete codebook_start once its placeholders are filled', async (context) => {
  // Arrange
  const service = await openService(context)
  const schemas: Record<string, z.ZodType> = {
    'repository-browser': liveRepositoryConfigSchema,
    'node-test': nodeTestConfigSchema,
    'node-server': nodeServerConfigSchema,
    'node-script': nodeScriptConfigSchema,
    'rust-test': rustTestConfigSchema,
    'rust-bin': rustBinConfigSchema,
    'swift-test': swiftTestConfigSchema,
    'bash-script': bashScriptConfigSchema,
    'php-test': phpTestConfigSchema,
    'chrome-extension': chromeExtensionConfigSchema,
  }
  for (const [profile, schema] of Object.entries(schemas)) {
    // Act
    const page = await readJson(service, `codebook://help/${profile}`)
    const start = filledExample(page.example) as {
      profile: string
      configuration: unknown
    }
    // Assert
    assert.equal(start.profile, profile)
    assert.equal(startSchema.safeParse(start).error?.message, undefined)
    assert.equal(
      schema.safeParse(start.configuration).error?.message,
      undefined,
      profile,
    )
    assert.equal(
      page.example.configuration.book.bookId,
      '<bookId from codebook_publish_book>',
    )
    assert.doesNotMatch(JSON.stringify(page.example), /0{64}|64-hex/)
  }
})

// protects=the runner of the learner's own test, server, script or extension: a chat that follows the example's words starts that one, not the example's; fails_when=the page tells the chat to keep the example's adapter, does not name another runner, or its example does not fit that runner; no_claim=which runner a repository uses
test('the example of a start page says what to change for each other runner, and is complete for it', async (context) => {
  // Arrange
  const service = await openService(context)
  const otherRunners = [
    {
      profile: 'node-test',
      says: 'adapter "bun-test"',
      change: { adapter: 'bun-test' },
    },
    {
      profile: 'node-test',
      says: 'adapter "node-native"',
      change: { adapter: 'node-native' },
    },
    {
      profile: 'node-server',
      says: 'loader: "bun"',
      change: { loader: 'bun' },
    },
    {
      profile: 'node-script',
      says: 'loader: "bun"',
      change: { loader: 'bun' },
    },
    {
      profile: 'node-script',
      says: 'loader: "node"',
      change: { entry: 'scripts/check.ts', loader: 'node' },
    },
    {
      profile: 'chrome-extension',
      says: 'adapter "wxt-build"',
      change: { adapter: 'wxt-build' },
    },
    {
      profile: 'php-test',
      says: 'adapter "pest"',
      change: { adapter: 'pest', testName: 'adds two prices' },
    },
  ]
  const schemas: Record<string, z.ZodType> = {
    'node-test': nodeTestConfigSchema,
    'node-server': nodeServerConfigSchema,
    'node-script': nodeScriptConfigSchema,
    'chrome-extension': chromeExtensionConfigSchema,
    'php-test': phpTestConfigSchema,
  }
  for (const { profile, says, change } of otherRunners) {
    // Act
    const { example, exampleUse } = await readJson(
      service,
      `codebook://help/${profile}`,
    )
    const parsed = schemas[profile]!.safeParse(
      filledExample({ ...example.configuration, ...change }),
    )
    // Assert
    assert.ok(exampleUse.includes(says), `${profile} does not say ${says}`)
    assert.equal(parsed.error?.message, undefined, says)
    assert.doesNotMatch(exampleUse, /Keep[^.]*adapter/)
  }
})

// protects=the first save of an explanation: its steps cite the numbers of the saved history, not those of the run the chat followed; fails_when=a profile whose runs are saved from a history does not say which list to take; no_claim=the browser's runs, which save no history
test('every start page of a run that is saved from its history says which event numbers a step cites', async (context) => {
  // Arrange
  const service = await openService(context)
  const { profiles } = await service.status()
  // Act
  const silent: string[] = []
  for (const { id, helpUri } of profiles) {
    const { rules } = await readJson(service, helpUri)
    if (
      !rules.some((rule: unknown) =>
        String(rule).includes(
          "from citableEvents at the run's historyUri (for output from its /events), never from the run's eventsUri",
        ),
      )
    )
      silent.push(id)
  }
  // Assert
  assert.deepEqual(silent, ['repository-browser'])
})

// protects=a chat that looks for what the start page leaves open: every section is offered with a word on what it holds; fails_when=a section of today's helps is listed without a topic or not at all; no_claim=the wording of the topics
test('every start page offers each remaining section of its help with a topic', async (context) => {
  // Arrange
  const service = await openService(context)
  const { profiles } = await service.status()
  for (const { helpUri } of profiles) {
    // Act
    const { sections } = await readJson(service, helpUri)
    const { readAt, ...topics } = sections
    // Assert
    assert.equal(readAt, `${helpUri}/<section>`)
    assert.deepEqual(
      Object.entries(topics).filter(([, topic]) => topic === ''),
      [],
      helpUri,
    )
  }
})

// protects=a chat whose start was refused: one code's recovery is one short read, at the address the error itself gives; fails_when=the address answers another code's text or the whole table; no_claim=the recovery texts
test('an error names the address of its own recovery, which answers that code alone', async (context) => {
  // Arrange
  const service = await openService(context)
  const { docs } = new StudyError('BUSY', 'Another run is active.').describe()
  // Act
  const answer = await readJson(service, docs)
  const index = await readJson(service, 'codebook://help/errors')
  // Assert
  assert.equal(docs, 'codebook://help/errors/BUSY')
  assert.deepEqual(answer, { BUSY: ERROR_RECOVERY.BUSY })
  assert.equal(index.more.readAt, 'codebook://help/errors/<member>')
  assert.ok(index.more.members.includes('REVERSE_PROXY_REFUSED'))
})

// protects=a chat that follows the anchor a refusal ends with, or mistypes a section; fails_when=an anchor written in a help answers a refusal, or a wrong name does not say which sections there are; no_claim=anchors in the README
test('every anchor of a help answers the entry that carries it, and an unknown section names the known ones', async (context) => {
  // Arrange
  const service = await openService(context)
  const client = await connectClient(context, service)
  const anchorsOf = (value: unknown): string[] =>
    typeof value !== 'object' || value === null
      ? []
      : Object.entries(value).flatMap(([name, member]) =>
          name === 'anchor' && typeof member === 'string'
            ? member
            : anchorsOf(member),
        )
  let read = 0
  for (const uri of await helpUrisOf(client)) {
    const whole = await readJson(service, `${uri}/all`)
    for (const anchor of new Set(anchorsOf(whole))) {
      // An anchor of another help is that help's own.
      if (!anchor.startsWith(`${uri}#`)) continue
      // Act
      const answer = await readHelpPage(anchor, async () => whole)
      // Assert
      assert.ok(bytesOf(answer) <= ANSWER_LIMIT_BYTES, anchor)
      read += 1
    }
  }
  assert.ok(read > 100, `${read} anchors were read`)
  await assert.rejects(
    readJson(service, 'codebook://help/swift-test/configuration'),
    {
      code: 'NOT_FOUND',
      message:
        'codebook://help/swift-test has no section "configuration". It has: apiVersion, sinceApi, profile, adapters, configurationSchema, summary, prerequisites, package, command, test, confirmation, stops, walkthrough, save, configurationExample, commandExample, limits, anchors.',
    },
  )
})

/** The whole status of a workspace that fills every list: nothing ready, many packages, every run failed. */
async function crowdedStatus(service: Service) {
  const status = await service.status()
  const missing = Array.from(
    { length: 6 },
    (_, index) =>
      `Tool ${index} is missing: install it from its own site, put its folder on the PATH of the editor, restart the editor so that it reads the new PATH, and then read the status of Codebook again.`,
  )
  const packages = Array.from({ length: 40 }, (_, index) => ({
    packageRoot: `examples/starter/a-long-example-name-${index}`,
    ready: true,
    missing: [],
  }))
  const adapter = { ready: false, missing, rootIsApp: false, packages }
  return {
    ...status,
    profiles: status.profiles.map((profile) => ({
      ...profile,
      prerequisites: {
        ready: false,
        missing,
        ...(profile.id === 'repository-browser' && {
          adapters: {
            'next-dev-webpack': adapter,
            'vite-dev': adapter,
            'react-scripts-dev': adapter,
            'expo-web-dev': adapter,
            'static-page': adapter,
          },
        }),
      },
    })),
    runs: Array.from({ length: 16 }, (_, index) => ({
      runId: `22222222-2222-4222-8222-2222222222${String(index).padStart(2, '0')}`,
      uri: `codebook://${status.instanceId}/runs/22222222-2222-4222-8222-2222222222${String(index).padStart(2, '0')}`,
      state: 'failed' as const,
      terminalReason: undefined,
      error: new StudyError('RUNTIME_FAILED', 'x'.repeat(2_000)).describe(),
      cleanupError: undefined,
    })),
  } as unknown as Awaited<ReturnType<Service['status']>>
}

// protects=the first answer of every chat: it is read whole in the fullest workspace too, and still names every profile's start page and what is missing or how much; fails_when=a list of the status grows past the limit, or the profiles give way; no_claim=the prerequisites' own sentences
test('codebook_status fits an answer in a workspace with forty packages, sixteen failed runs and nothing ready', async (context) => {
  // Arrange
  const service = await openService(context)
  const status = await crowdedStatus(service)
  // Act
  const lean = leanStatusOf(status, new Set()) as {
    instanceId: string
    profiles: {
      id: string
      helpUri: string
      prerequisites: { ready: boolean; moreMissing: number }
    }[]
  }
  // Assert
  assert.ok(bytesOf(lean) <= ANSWER_LIMIT_BYTES, `${bytesOf(lean)} bytes`)
  assert.equal(lean.instanceId, status.instanceId)
  // The lists were shortened; no member had to give way whole.
  assert.equal('more' in lean, false)
  assert.deepEqual(
    lean.profiles.map((profile) => profile.helpUri),
    status.profiles.map((profile) => profile.helpUri),
  )
  for (const { prerequisites } of lean.profiles) {
    assert.equal(prerequisites.ready, false)
    assert.ok(prerequisites.moreMissing > 0)
  }
})

// protects=the app a question is about: one that Codebook found and cannot start yet is named with its reason, so the chat tells the learner what to install instead of saying there is no app; fails_when=an app that is not ready disappears, an entry loses its packageRoot, ready or missing, or apps are left out uncounted; no_claim=the discovery itself
test('codebook_status names an app below the root that is not ready with what it lacks, and counts the apps it leaves out', async (context) => {
  // Arrange
  const service = await openService(context)
  const status = await service.status()
  const app = (name: string, missing: string[]) => ({
    packageRoot: `apps/${name}`,
    routerKind: 'app',
    installed: missing.length === 0,
    ready: missing.length === 0,
    missing,
  })
  const readinessOf = (packages: object[]) => {
    const lean = leanStatusOf(
      {
        ...status,
        profiles: [
          {
            id: 'repository-browser',
            helpUri: 'codebook://help/repository-browser',
            configurationVersions: [3],
            prerequisites: {
              ready: false,
              missing: [],
              adapters: {
                'next-dev-webpack': { ready: false, missing: [], packages },
              },
            },
          },
        ],
      } as unknown as typeof status,
      new Set(),
    )
    return z
      .object({
        profiles: z.tuple([
          z.object({
            prerequisites: z.object({
              adapters: z.object({ 'next-dev-webpack': z.looseObject({}) }),
            }),
          }),
        ]),
      })
      .parse(lean).profiles[0].prerequisites.adapters['next-dev-webpack']
  }
  // Act
  const onlyUnready = readinessOf([
    app('shop', ['next is not installed.', 'react is not installed.']),
  ])
  const many = readinessOf([
    ...Array.from({ length: 6 }, (_, index) =>
      app(`old-${index}`, ['next is not installed.']),
    ),
    app('web', []),
  ])
  // Assert
  assert.deepEqual(onlyUnready.packages, [
    {
      packageRoot: 'apps/shop',
      ready: false,
      missing: ['next is not installed.'],
      moreMissing: 1,
      routerKind: 'app',
      installed: false,
    },
  ])
  // The app that can start stands first, however many others were found before it.
  assert.deepEqual(z.array(z.unknown()).parse(many.packages)[0], {
    packageRoot: 'apps/web',
    ready: true,
    routerKind: 'app',
    installed: true,
  })
  assert.equal(many.morePackages, 2)
})

// protects=what a chat copies from its first answer, and the way to what that answer leaves out; fails_when=the tool answers the whole status again, a ready adapter lacks its own start page, or the address of a part answers nothing; no_claim=the readiness checks themselves
test('codebook_status answers in short over MCP and names the address of the part it left out', async (context) => {
  // Arrange
  const service = await openService(context)
  const whole = await service.status()
  const client = await connectClient(context, service)
  // Act
  const answer = await client.callTool({
    name: 'codebook_status',
    arguments: {},
  })
  const { data } = z
    .object({
      data: z.looseObject({
        details: z.object({ profile: z.string() }),
        profiles: z.array(z.looseObject({ id: z.string() })),
      }),
    })
    .parse(answer.structuredContent)
  const part = await client.readResource({
    uri: data.details.profile.replace('<id>', 'node-server'),
  })
  // Assert
  assert.ok(bytesOf(data) <= ANSWER_LIMIT_BYTES)
  assert.deepEqual(data.profiles[0], {
    id: 'repository-browser',
    configurationVersions: [1, 2, 3],
    nextRouters: ['app', 'pages'],
    defaultViewport: { width: 1280, height: 800 },
    prerequisites: { ready: true },
    helpUri: 'codebook://help/repository-browser',
  })
  const extension = data.profiles.find(({ id }) => id === 'chrome-extension')
  assert.deepEqual(extension?.defaultViewport, { width: 1280, height: 800 })
  const [content] = part.contents
  assert.ok(content && 'text' in content && typeof content.text === 'string')
  assert.deepEqual(
    JSON.parse(content.text),
    JSON.parse(
      JSON.stringify(
        whole.profiles.find((profile) => profile.id === 'node-server'),
      ),
    ),
  )
})

/** A small library with its Vitest test, as a learner's repository holds them. */
const PRICE_SOURCE =
  'export function withTax(net: number, rate: number) {\n  const tax = net * rate\n  return net + tax\n}\n'
const PRICE_TEST =
  "import { expect, it } from 'vitest'\nimport { withTax } from './price'\n\nit('adds the tax', () => {\n  const total = withTax(100, 0.1)\n  expect(total).toBe(110)\n})\n"

// protects=the way from a learner's question to a running test: a chat that knows only the skill reads the status, the start page and the two sources, and its start passes every check up to the launch; fails_when=an answer does not name the next address, or the start page's example leads to a refused configuration; no_claim=that a chat model fills the example right
test('a chat gets from the status to a start that Codebook launches with four reads', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service, directory } = harness
  service.nodeHistoryStore = new NodeTestHistoryStore(
    join(directory, '.learning'),
    '0'.repeat(64),
  )
  service.environment.build.sourceHash = 'f'.repeat(64)
  let launched: unknown
  service.environment.createNodeTestRun = async (configuration) => {
    launched = configuration
    throw new Error('The launch is not part of this test.')
  }
  await writeFile(join(directory, 'src/price.ts'), PRICE_SOURCE)
  await writeFile(join(directory, 'src/price.test.ts'), PRICE_TEST)
  await promisify(execFile)('git', ['add', '--', 'src'], { cwd: directory })
  const client = await connectClient(context, service)
  const call = async (name: string, input: Record<string, unknown>) => {
    const answer = await client.callTool({ name, arguments: input })
    return z.object({ data: z.any() }).parse(answer.structuredContent).data
  }

  // Act: the four reads, then the article and the start, with nothing but what they answered.
  const status = await call('codebook_status', {})
  const { instanceId } = status
  const { helpUri } = status.profiles.find(
    (profile: { id: string }) => profile.id === 'node-test',
  )
  const page = await call('codebook_read_resource', { uri: helpUri })
  const source = await call('codebook_source', {
    instanceId,
    path: 'src/price.ts',
    startLine: 1,
    endLine: 4,
  })
  const testSource = await call('codebook_source', {
    instanceId,
    path: 'src/price.test.ts',
  })
  const article = await call('codebook_publish_book', {
    instanceId,
    bookId: 'price',
    expectedRevision: 0,
    key: 'price',
    document: {
      title: 'Price',
      summary: 'How the tax is added.',
      nodes: [
        {
          id: 'with-tax',
          title: 'withTax',
          sections: [{ title: 'Tax', text: 'The test calls withTax.' }],
          anchors: [
            { path: source.path, hash: source.hash, startLine: 1, endLine: 4 },
          ],
          observations: [],
        },
      ],
      edges: [],
    },
  })
  const { additionalStops: _second, ...configuration } =
    page.example.configuration
  const receipt = await call('codebook_start', {
    ...page.example,
    instanceId,
    key: 'price-run',
    configuration: {
      ...configuration,
      book: {
        ...configuration.book,
        bookId: article.bookId,
        revision: article.revision,
        nodeId: 'with-tax',
      },
      testFile: testSource.path,
      testHash: testSource.hash,
      testTitles: ['adds the tax'],
      source: { path: source.path, hash: source.hash, line: 3, column: 3 },
      inspections: [{ path: 'tax', mode: 'value', required: true }],
    },
  })
  await service
    .record({ instanceId, runId: receipt.runId })
    .preparation?.catch(() => undefined)

  // Assert
  assert.equal(
    z.object({ testFile: z.string() }).parse(launched).testFile,
    'src/price.test.ts',
  )
})
