import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import { ERROR_RECOVERY } from '../errors'
import { startServer } from '../server'
import { CHROME_EXTENSION_RECOVERY } from '../utils/chromeExtensionRecovery'

import { createHarness } from './helpers'

/** What a chat reads whole and at once. */
const ANSWER_LIMIT_BYTES = 8_192

/** Opens a reader that reads an address with the tool and as an MCP resource, and gives the one answer both have. */
async function openReader(context: TestContext) {
  const harness = await createHarness()
  const endpoint = await startServer(harness.service)
  const client = new Client({ name: 'help-anchor-test', version: '1.0' })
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
    await harness.close()
  })
  return async (uri: string): Promise<Record<string, unknown>> => {
    const [native] = (await client.readResource({ uri })).contents
    assert.ok(native && 'text' in native && typeof native.text === 'string')
    const tool = await client.callTool({
      name: 'codebook_read_resource',
      arguments: { uri },
    })
    const { data } = z
      .object({ data: z.looseObject({}) })
      .parse(tool.structuredContent)
    assert.deepEqual(JSON.parse(native.text), data)
    assert.ok(Buffer.byteLength(native.text) <= ANSWER_LIMIT_BYTES, uri)
    return data
  }
}

// protects=the way from a refusal to its recovery in every editor, whichever way its chat reads; fails_when=an MCP read of an address with an anchor is refused as an unknown resource, or answers another recovery than the tool; no_claim=whether an editor keeps the anchor of an address
test('every anchor a recovery sends a chat to is answered alike by the tool and by an MCP read', async (context) => {
  // Arrange
  const read = await openReader(context)
  const anchors = new Set(
    [
      ...Object.values(ERROR_RECOVERY),
      CHROME_EXTENSION_RECOVERY.pauseHoldExpired(280_000),
      CHROME_EXTENSION_RECOVERY.learnerPaused,
      CHROME_EXTENSION_RECOVERY.sourceChanged,
    ].flatMap(
      (recovery) =>
        recovery.match(/codebook:\/\/help\/[a-z-]+#[A-Za-z0-9_-]+/g) ?? [],
    ),
  )
  // Act / Assert
  assert.ok(anchors.size > 40, `${anchors.size} anchors`)
  for (const anchor of anchors) await read(anchor)
  assert.deepEqual(
    Object.keys(
      await read('codebook://help/node-script#LIBRARY_BUILD_UNSUPPORTED'),
    ),
    ['LIBRARY_BUILD_UNSUPPORTED'],
  )
})

// protects=the recovery of the adapter that ran: a Next refusal and a Vite refusal share an anchor and tell different things about what already ran; fails_when=the anchor answers one adapter's recovery alone, or without saying whose it is; no_claim=which recovery is right for a run
test('an anchor that several browser adapters share answers the recovery of each under its adapter', async (context) => {
  // Arrange
  const read = await openReader(context)
  const placeSchema = z.object({
    adapters: z.array(z.string()),
    section: z.string(),
    code: z.string(),
  })
  // Act
  const different = await read(
    'codebook://help/repository-browser#library-not-in-build',
  )
  const alike = await read(
    'codebook://help/repository-browser#outside-repository',
  )
  // Assert
  assert.deepEqual(
    z.array(placeSchema).parse(different['library-not-in-build']),
    [
      {
        adapters: ['vite-dev'],
        section: 'vitePackageRoot',
        code: 'VITE_SEAL_FAILED',
      },
      {
        adapters: ['react-scripts-dev'],
        section: 'reactScriptsQuickStart',
        code: 'REACT_SCRIPTS_SEAL_FAILED',
      },
      {
        adapters: ['next-dev-webpack'],
        section: 'nextPackageRoot',
        code: 'NEXT_STOP_NOT_SEALED',
      },
    ],
  )
  assert.equal(
    different.use,
    'Several sections carry this anchor. Take the entry of the adapter that ran.',
  )
  // Two adapters with the same words need no choice.
  assert.equal(
    z.object({ code: z.string() }).parse(alike['outside-repository']).code,
    'INVALID_CONFIGURATION',
  )
})

// protects=the rules and the words for the learner on a start page, whichever address a chat reads it at; fails_when=the anchor of a quick start answers its section without them; no_claim=the quick starts of Next and Vite, which have no anchor
test('the anchor of an adapter’s quick start answers the same start page as its own address', async (context) => {
  // Arrange
  const read = await openReader(context)
  const base = 'codebook://help/repository-browser'
  const quickStarts = [
    ['react-scripts-quick-start', 'reactScriptsQuickStart'],
    ['expo-web-quick-start', 'expoWebQuickStart'],
    ['static-page-quick-start', 'staticPageQuickStart'],
  ]
  // Act / Assert
  for (const [anchor, section] of quickStarts) {
    const page = await read(`${base}#${anchor}`)
    assert.ok(Array.isArray(page.tellTheLearnerFirst), anchor)
    assert.deepEqual(page, await read(`${base}/${section}`), anchor)
  }
})

// protects=a learner whose extension run ended on a long pause: the chat speaks of the extension and its hold, not of a server and its request; fails_when=the help's entry repeats the recovery of another profile's run; no_claim=when a hold expires
test('the extension’s own help words the recovery of a pause, a source change and an expired hold for an extension run', async (context) => {
  // Arrange
  const read = await openReader(context)
  const base = 'codebook://help/chrome-extension'
  const recoveryOf = async (code: string) =>
    z
      .object({ recovery: z.string() })
      .parse((await read(`${base}#${code}`))[code]).recovery
  // Act
  const expired = await recoveryOf('PAUSE_HOLD_EXPIRED')
  const others = [
    await recoveryOf('LEARNER_PAUSED'),
    await recoveryOf('SOURCE_CHANGED'),
  ]
  // Assert
  assert.match(
    expired,
    /^Tell the learner the extension stayed paused longer than its hold \(300 s for a page stop, 280 s for a service-worker stop\)/,
  )
  assert.doesNotMatch(expired, /server closed|request changed/)
  assert.deepEqual(others, [
    CHROME_EXTENSION_RECOVERY.learnerPaused,
    CHROME_EXTENSION_RECOVERY.sourceChanged,
  ])
})
