import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { McpError } from '@modelcontextprotocol/sdk/types.js'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { isProcessGone } from '../utils/isProcessGone'

import { createFolders, writeDescriptor } from './utils/devinMcpBridgeHarness'

const POSIX_ONLY = { skip: process.platform === 'win32' }

/** The middle process of the chain: it starts the bridge with the pipes it was given, as Antigravity's `agy` starts an MCP server, and ends when the bridge ends. */
const STAND_IN_FOR_AGY = `require('node:child_process')
  .spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit' })
  .on('exit', (code) => process.exit(code ?? 1))`

/** The fields a VS Code window's descriptor lacks next to a Devin Desktop one: it carries no Devin chat mark. */
const NO_DEVIN_MARK = { devinChat: false, devinSetupInstallation: undefined }

/** What the agent reads when the window was already gone before the request was sent; the repository folder is named `nextjs-dashboard` in these tests. */
const NOT_RUN_TEXT =
  'Codebook cannot reach the Antigravity window for nextjs-dashboard: the window was closed or reloaded, its extension host ended, or its Codebook server was restarted. This call did not run. To fix it, open nextjs-dashboard in Antigravity, run Codebook: Set Up AI Chat if Codebook asks for it, reload the window, then ask again.'

/** What the fake window answers to each request that has a result, by its JSON-RPC method. */
const RESULT_BY_METHOD: Record<string, unknown> = {
  'tools/list': { tools: [] },
  'resources/list': { resources: [] },
  'resources/templates/list': { resourceTemplates: [] },
  'resources/read': { contents: [] },
  'tools/call': { content: [{ type: 'text', text: 'ran' }] },
}

/** The fake window, as {@link startFakeWindow} starts it. */
interface FakeWindow {
  url: string
  /** The JSON-RPC methods of the requests the window received, in order, with `DELETE` for a release of the session. */
  received: string[]
  close: () => Promise<void>
}

/**
 * Starts a loopback HTTP server that answers the requests of an MCP client the way a Codebook window does for the surface the bridge forwards, and records what it receives.
 * @param beforeAnswering - Called with each JSON-RPC method the window received, before it answers; resolves `'unknown-session'` to answer that request 404 with the sentence Codebook's server gives a session it no longer knows, and `'server-error'` to answer it HTTP 500.
 * @returns The window's endpoint url, what it received, and its close.
 */
async function startFakeWindow(
  beforeAnswering?: (
    method: string,
  ) => Promise<'unknown-session' | 'server-error' | undefined>,
): Promise<FakeWindow> {
  const received: string[] = []
  const answer = async (
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    body: string,
  ): Promise<void> => {
    // The standing event stream is not offered.
    if (incoming.method === 'GET') {
      outgoing.writeHead(405)
      outgoing.end()
      return
    }
    if (incoming.method === 'DELETE') {
      received.push('DELETE')
      outgoing.writeHead(200)
      outgoing.end()
      return
    }
    const message = JSON.parse(body)
    received.push(message.method)
    const answerKind = await beforeAnswering?.(message.method)
    if (answerKind === 'server-error') {
      outgoing.writeHead(500)
      outgoing.end()
      return
    }
    if (answerKind === 'unknown-session') {
      outgoing.writeHead(404, { 'content-type': 'application/json' })
      outgoing.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32001, message: 'Unknown MCP session' },
          id: null,
        }),
      )
      return
    }
    // A notification carries no id and gets no JSON-RPC answer.
    if (message.id === undefined) {
      outgoing.writeHead(202)
      outgoing.end()
      return
    }
    const isInitialize = message.method === 'initialize'
    outgoing.writeHead(200, {
      'content-type': 'application/json',
      ...(isInitialize && { 'mcp-session-id': 'test-session' }),
    })
    outgoing.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        result: isInitialize
          ? {
              protocolVersion: message.params.protocolVersion,
              capabilities: { tools: {}, resources: {} },
              serverInfo: { name: 'fake-window', version: '1' },
            }
          : RESULT_BY_METHOD[message.method],
      }),
    )
  }
  const listener: Server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      void answer(incoming, outgoing, Buffer.concat(chunks).toString('utf8'))
    })
  })
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(listener.address() as AddressInfo).port}/mcp`,
    received,
    close: async (): Promise<void> => {
      listener.closeAllConnections()
      await new Promise<void>((resolve) => listener.close(() => resolve()))
    },
  }
}

/** What {@link connectBridgeToFakeWindow} gives a test. */
interface ConnectedBridge {
  client: Client
  window: FakeWindow
  /** The folder of the test's files: the agent folder's parent. */
  folder: string
  descriptorPath: string
  /** Ends the stdio of the bridge, which stops it, and resolves once its process ended. */
  closeClient: () => Promise<void>
}

/**
 * Starts the Antigravity bridge entry on the descriptor of a fake window, as Antigravity's entry starts it, and connects an MCP client to it, so a test can change the descriptor after the connection stands and watch what the fake window receives.
 * @param context - The test context; its cleanup closes the fake window and the client.
 * @param options - `beforeAnswering` for the fake window; `preload` is the source of a script the bridge's process loads first, with the environment variables it reads, made from the paths of this test's files.
 * @returns The connected client, the fake window, the test's folder, the descriptor's path and the client's close.
 */
async function connectBridgeToFakeWindow(
  context: { after: (callback: () => Promise<void>) => void },
  options: {
    beforeAnswering?: Parameters<typeof startFakeWindow>[0]
    preload?: {
      source: string
      environment: (paths: {
        descriptorPath: string
        folder: string
      }) => Record<string, string>
    }
  } = {},
): Promise<ConnectedBridge> {
  const { agentDir } = await createFolders(context),
    folder = dirname(agentDir),
    repositoryFolder = join(folder, 'nextjs-dashboard'),
    window = await startFakeWindow(options.beforeAnswering)
  await mkdir(repositoryFolder)
  context.after(() => window.close())
  const descriptorPath = await writeDescriptor(
    agentDir,
    1,
    repositoryFolder,
    process.pid,
    { url: window.url, workspace: repositoryFolder, ...NO_DEVIN_MARK },
  )
  const preloadPath = join(folder, 'preload.js')
  if (options.preload) await writeFile(preloadPath, options.preload.source)
  const client = new Client({
    name: 'antigravity-instance-check-test',
    version: '1.0',
  })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      '-e',
      STAND_IN_FOR_AGY,
      join(__dirname, '../claudeMcpBridgeEntry.js'),
      agentDir,
      'antigravity',
    ],
    cwd: repositoryFolder,
    env: {
      PATH: process.env.PATH ?? '',
      ...(options.preload && {
        // Quoted, so a temporary folder whose path holds a space stays one argument.
        NODE_OPTIONS: `--require ${JSON.stringify(preloadPath)}`,
        ...options.preload.environment({ descriptorPath, folder }),
      }),
    },
  })
  context.after(() => client.close())
  await client.connect(transport)
  return {
    client,
    window,
    folder,
    descriptorPath,
    closeClient: (): Promise<void> => client.close(),
  }
}

/** What an agent asks of the bridge besides a tool call, by the JSON-RPC method the bridge forwards it as. */
const REQUESTS_BESIDES_TOOL_CALLS: [
  string,
  (client: Client) => Promise<unknown>,
][] = [
  ['tools/list', (client) => client.listTools()],
  ['resources/list', (client) => client.listResources()],
  ['resources/templates/list', (client) => client.listResourceTemplates()],
  [
    'resources/read',
    (client) => client.readResource({ uri: 'codebook://anything' }),
  ],
]

for (const [method, ask] of REQUESTS_BESIDES_TOOL_CALLS)
  // Value: protects=an Antigravity learner whose Codebook server stopped (its descriptor is removed) while another program took the port: a request that is no tool call (the list of tools, of resources, of resource templates, a resource read) fails with the did-not-run sentence and is sent nowhere, so the bearer token of the old connection reaches no program that is not Codebook; fails_when=the bridge checks the descriptor for tool calls only, so the request reaches the old endpoint (the fake window then receives it and answers it); no_claim=what Antigravity shows for the error; a window that came back on another port
  test(
    `a ${method} request after the descriptor of the connected Antigravity window was removed fails with the did-not-run sentence and sends nothing to its old endpoint`,
    { ...POSIX_ONLY, timeout: 40_000 },
    async (context) => {
      // Arrange
      const { client, window, descriptorPath } =
        await connectBridgeToFakeWindow(context)
      await rm(descriptorPath)
      // Act
      const outcome = ask(client)
      // Assert
      await assert.rejects(outcome, (error: unknown) => {
        assert.ok(error instanceof McpError)
        assert.equal(error.code, -32603)
        assert.equal(error.message, `MCP error -32603: ${NOT_RUN_TEXT}`)
        return true
      })
      assert.deepEqual(window.received, [
        'initialize',
        'notifications/initialized',
      ])
    },
  )

// Value: protects=an Antigravity learner whose Codebook server stopped right after it answered a request 404 for an expired session: the bridge opens no new session at the old endpoint (no initialize, so no new bearer-token request to a port that another program may hold) and the request fails with the did-not-run sentence; fails_when=the reconnect runs without looking at the descriptor, so the fake window receives a second initialize and replays the request; no_claim=a window that came back on another port
test(
  'a request answered 404 for an expired session opens no new session when the descriptor of the connected Antigravity window was removed meanwhile',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    let descriptorToRemove: string | undefined
    const { client, window, descriptorPath } = await connectBridgeToFakeWindow(
      context,
      {
        // The server stops while it answers once: the session is unknown to it and its descriptor is gone.
        beforeAnswering: async (method) => {
          const pathToRemove = descriptorToRemove
          if (method !== 'tools/list' || pathToRemove === undefined)
            return undefined
          // Once only: a replay, if the bridge made one, is answered as usual.
          descriptorToRemove = undefined
          await rm(pathToRemove, { force: true })
          return 'unknown-session'
        },
      },
    )
    descriptorToRemove = descriptorPath
    // Act
    const outcome = client.listTools()
    // Assert
    await assert.rejects(outcome, (error: unknown) => {
      assert.ok(error instanceof McpError)
      assert.equal(error.message, `MCP error -32603: ${NOT_RUN_TEXT}`)
      return true
    })
    assert.deepEqual(window.received, [
      'initialize',
      'notifications/initialized',
      'tools/list',
    ])
  },
)

// Value: protects=the session a standing Antigravity window gives its bridge: when the bridge ends it releases that session (a DELETE), so short restarts of the editor stay below the server's session limit; fails_when=the release is no longer sent at the end of a bridge whose window stands (the check that holds it back for a gone window holds back every one); no_claim=the answer of the window to the release
test(
  'an Antigravity bridge whose window still stands releases its session when it ends',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const { window, closeClient } = await connectBridgeToFakeWindow(context)
    // Act
    await closeClient()
    // Assert
    await waitUntil(
      () => window.received.includes('DELETE'),
      "the bridge's release of its session",
      10_000,
      undefined,
      10,
    )
    assert.deepEqual(window.received, [
      'initialize',
      'notifications/initialized',
      'DELETE',
    ])
  },
)

// Value: protects=an Antigravity learner whose Codebook server stopped (its descriptor is removed) while another program took the port: when the bridge ends it sends no release of its session to that port, so the old bearer token goes nowhere; fails_when=the bridge sends its DELETE without looking at the descriptor again, so the fake window receives it; no_claim=a window that came back on another port; the answer of a window that stands (the test above)
test(
  'an Antigravity bridge whose window descriptor was removed sends no release of its session when it ends',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const { window, descriptorPath, closeClient } =
      await connectBridgeToFakeWindow(context)
    await rm(descriptorPath)
    // Act
    await closeClient()
    // Assert
    assert.deepEqual(window.received, [
      'initialize',
      'notifications/initialized',
    ])
  },
)

/** The file whose presence arms the hang of {@link HANG_DESCRIPTOR_OPEN_PRELOAD}, in the test's folder. */
const HANG_ARM_FILE_NAME = 'descriptor-open-hangs.armed'

/** The file {@link HANG_DESCRIPTOR_OPEN_PRELOAD} adds one line to for each open it holds, in the test's folder. */
const HANG_COUNT_FILE_NAME = 'descriptor-opens-held.count'

/** Source of a preload that makes every open of the descriptor named by `CODEBOOK_TEST_HANG_PATH` wait for ever and adds one line to the file named by `CODEBOOK_TEST_COUNT_FILE`, once the file named by `CODEBOOK_TEST_ARM_FILE` exists: a file system that stopped answering. */
const HANG_DESCRIPTOR_OPEN_PRELOAD = `const fs = require('node:fs')
const fsPromises = require('node:fs/promises')
const open = fsPromises.open
fsPromises.open = function (path, ...rest) {
  if (path === process.env.CODEBOOK_TEST_HANG_PATH && fs.existsSync(process.env.CODEBOOK_TEST_ARM_FILE)) {
    fs.appendFileSync(process.env.CODEBOOK_TEST_COUNT_FILE, 'open\\n')
    return new Promise(() => undefined)
  }
  return open.call(this, path, ...rest)
}
`

// Value: protects=an Antigravity bridge whose descriptor read stopped answering (a file system that hangs): concurrent tool calls share the one read that is outstanding, so the bridge never piles up file-system work behind a stuck read; fails_when=each tool call starts its own read of the descriptor (three calls then leave three opens held); no_claim=how long a call waits for the stuck read (the unit tests of the check bound it)
test(
  'three tool calls made while the descriptor read hangs start one descriptor read between them',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const { client, folder } = await connectBridgeToFakeWindow(context, {
      preload: {
        source: HANG_DESCRIPTOR_OPEN_PRELOAD,
        environment: ({ descriptorPath, folder: testFolder }) => ({
          CODEBOOK_TEST_HANG_PATH: descriptorPath,
          CODEBOOK_TEST_ARM_FILE: join(testFolder, HANG_ARM_FILE_NAME),
          CODEBOOK_TEST_COUNT_FILE: join(testFolder, HANG_COUNT_FILE_NAME),
        }),
      },
    })
    await writeFile(join(folder, HANG_ARM_FILE_NAME), '')
    // Act
    // The calls never answer while the read hangs; closing the client at the end of the test ends them.
    void Promise.allSettled(
      [1, 2, 3].map(() =>
        client.callTool({ name: 'codebook_status', arguments: {} }),
      ),
    )
    // The bridge handles its input in order, so once the ping is answered it has started all three calls.
    await client.ping()
    // A read that began before the arming (the event stream's look) may still run; the calls' read starts once it settled.
    await waitUntil(
      async () =>
        (await readFile(join(folder, HANG_COUNT_FILE_NAME), 'utf8').catch(
          () => '',
        )) !== '',
      'the first held open of the descriptor',
      10_000,
      undefined,
      10,
    )
    // Assert
    const countText = await readFile(
      join(folder, HANG_COUNT_FILE_NAME),
      'utf8',
    ).catch(() => '')
    assert.equal(countText, 'open\n')
  },
)

// Value: protects=an Antigravity learner whose Codebook server stopped while the bridge opened a replacement for an expired session: once the window's descriptor is gone, the replacement handshake sends no initialized notification and its failed handshake releases nothing, so the bearer token goes to no program that took the port; fails_when=a request the SDK sends by itself (the handshake's notification, the release of a failed handshake's session) goes out without a look at the descriptor (the fake window then receives a second initialized notification and a DELETE); no_claim=a cancellation notification (it leaves through the same guarded transport and has no answer this test could wait for)
test(
  'a replacement handshake whose window went away after its initialize sends no initialized notification and no release',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    let descriptorToRemove: string | undefined
    let initializeCount = 0
    const { client, window, descriptorPath } = await connectBridgeToFakeWindow(
      context,
      {
        // The session expires once; the window's server stops while it answers the replacement's initialize, and refuses its initialized notification.
        beforeAnswering: async (method) => {
          if (method === 'initialize') initializeCount += 1
          if (method === 'tools/list' && initializeCount === 1)
            return 'unknown-session'
          if (method === 'initialize' && descriptorToRemove !== undefined)
            await rm(descriptorToRemove, { force: true })
          if (method === 'notifications/initialized' && initializeCount === 2)
            return 'server-error'
          return undefined
        },
      },
    )
    descriptorToRemove = descriptorPath
    // Act
    const outcome = await client.listTools().then(
      () => 'answered',
      (error: unknown) => error,
    )
    // Assert
    assert.deepEqual(window.received, [
      'initialize',
      'notifications/initialized',
      'tools/list',
      'initialize',
    ])
    assert.ok(outcome instanceof McpError)
    assert.equal(outcome.message, `MCP error -32603: ${NOT_RUN_TEXT}`)
  },
)

/** The file {@link RECORD_BRIDGE_PID_PRELOAD} writes the bridge's process id to, in the test's folder. */
const BRIDGE_PID_FILE_NAME = 'bridge.pid'

/** Source of a preload that writes the process id of the bridge (the process that runs the entry, not the stand-in that `-e` runs) to the file named by `CODEBOOK_TEST_PID_FILE`. */
const RECORD_BRIDGE_PID_PRELOAD = `if (!process.execArgv.includes('-e'))
  require('node:fs').writeFileSync(process.env.CODEBOOK_TEST_PID_FILE, String(process.pid))
`

// Value: protects=an Antigravity learner who closes the editor while the bridge reopens an expired session and its look at the window's descriptor hangs (a file system that stopped answering): the bridge's process ends within seconds of its input closing; fails_when=the reconnect's look at the descriptor ignores the stop and keeps the bridge's shutdown waiting for the whole 120-second request limit; no_claim=what the agent's pending request answers (its client has gone)
test(
  'an Antigravity bridge whose reconnect waits on a hanging descriptor read ends soon after its input closes',
  { ...POSIX_ONLY, timeout: 60_000 },
  async (context) => {
    // Arrange
    let armFile: string | undefined
    const { client, folder } = await connectBridgeToFakeWindow(context, {
      // The descriptor read hangs from the first expired session on: the reconnect that follows waits on it.
      beforeAnswering: async (method) => {
        const fileToArm = armFile
        if (method !== 'tools/list' || fileToArm === undefined) return undefined
        armFile = undefined
        await writeFile(fileToArm, '')
        return 'unknown-session'
      },
      preload: {
        source: HANG_DESCRIPTOR_OPEN_PRELOAD + RECORD_BRIDGE_PID_PRELOAD,
        environment: ({ descriptorPath, folder: testFolder }) => ({
          CODEBOOK_TEST_HANG_PATH: descriptorPath,
          CODEBOOK_TEST_ARM_FILE: join(testFolder, HANG_ARM_FILE_NAME),
          CODEBOOK_TEST_COUNT_FILE: join(testFolder, HANG_COUNT_FILE_NAME),
          CODEBOOK_TEST_PID_FILE: join(testFolder, BRIDGE_PID_FILE_NAME),
        }),
      },
    })
    armFile = join(folder, HANG_ARM_FILE_NAME)
    const bridgePid = Number(
      await readFile(join(folder, BRIDGE_PID_FILE_NAME), 'utf8'),
    )
    context.after(async () => {
      // A bridge still waiting is ended, so no process outlives the test.
      if (!isProcessGone(bridgePid)) process.kill(bridgePid, 'SIGKILL')
    })
    // The request never answers while the read hangs; the stop ends it.
    void client.listTools().catch(() => undefined)
    await waitUntil(
      async () =>
        (await readFile(join(folder, HANG_COUNT_FILE_NAME), 'utf8').catch(
          () => '',
        )) === 'open\n',
      "the reconnect's look at the descriptor",
      10_000,
      undefined,
      10,
    )
    // Act
    void client.close()
    // Assert
    await waitUntil(
      () => isProcessGone(bridgePid),
      'the end of the bridge process after its input closed',
      10_000,
      undefined,
      50,
    )
  },
)
