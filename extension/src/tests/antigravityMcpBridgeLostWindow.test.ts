import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { McpError } from '@modelcontextprotocol/sdk/types.js'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startServer } from '../server'
import { currentStorageOwner } from '../utils/currentStorageOwner'

import { createHarness } from './helpers'
import {
  createFolders,
  IDS,
  writeDescriptor,
} from './utils/devinMcpBridgeHarness'
import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32' }

/** The middle process of the chain: it starts the bridge with the pipes it was given, as Antigravity's `agy` starts an MCP server, and ends when the bridge ends. */
const STAND_IN_FOR_AGY = `require('node:child_process')
  .spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit' })
  .on('exit', (code) => process.exit(code ?? 1))`

/** The fields a VS Code window's descriptor lacks next to a Devin Desktop one: it carries no Devin chat mark. */
const NO_DEVIN_MARK = { devinChat: false, devinSetupInstallation: undefined }

/** What the agent reads when the window was already gone before the call was sent; the repository folder is named `nextjs-dashboard` in these tests. */
const NOT_RUN_TEXT =
  'Codebook cannot reach the Antigravity window for nextjs-dashboard: the window was closed or reloaded, its extension host ended, or its Codebook server was restarted. This call did not run. To fix it, open nextjs-dashboard in Antigravity, run Codebook: Set Up AI Chat if Codebook asks for it, reload the window, then ask again.'

/** What the agent reads when the connection was cut while the call was running. */
const OUTCOME_UNKNOWN_TEXT =
  'Codebook lost the Antigravity window for nextjs-dashboard while this call was running: the window was closed or reloaded, its extension host ended, or its Codebook server was restarted. Whether the call ran is unknown. To fix it, open nextjs-dashboard in Antigravity, run Codebook: Set Up AI Chat if Codebook asks for it, reload the window, then check the result with codebook_status before you repeat the call.'

/** What a request that arrives once the bridge's own stop began fails with. */
const CLOSED_TEXT =
  'Codebook Antigravity bridge for nextjs-dashboard has closed; the request did not run. Reload the Antigravity window, then ask again.'

/** Like {@link STAND_IN_FOR_AGY}, and a SIGTERM sent to it reaches the bridge it started, so a test can stop the bridge the way a closing editor does while the bridge's stdio is still open. */
const STAND_IN_FOR_AGY_FORWARDING_SIGTERM = `const child = require('node:child_process')
  .spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit' })
process.on('SIGTERM', () => child.kill('SIGTERM'))
child.on('exit', (code) => process.exit(code ?? 1))`

/** Source of a preload that lifts the bound on the bridge's wait for the answer to its session release, so a bridge whose release the server holds stays in its stop until the test ends it. */
const RELEASE_WITHOUT_BOUND_PRELOAD = `require(${JSON.stringify(require.resolve('../utils/bridgeReleaseBound'))}).BRIDGE_RELEASE_BOUND.wait = () => new Promise(() => undefined)
`

/**
 * Makes the folder of a test repository named `nextjs-dashboard` beside the agent folder, so the sentences the agent reads can be asserted with a fixed folder name.
 * @param agentDir - The agent folder of {@link createFolders}.
 * @returns The real path of the new folder.
 */
async function makeRepositoryFolder(agentDir: string): Promise<string> {
  const folder = join(dirname(agentDir), 'nextjs-dashboard')
  await mkdir(folder)
  return folder
}

/**
 * Starts a loopback HTTP server that completes the MCP handshake and then cuts the connection of the first `tools/call` it receives, the way a window whose extension host ends while a call runs does.
 * @returns The server's endpoint url, the methods of the JSON-RPC messages it received, and its close.
 */
async function startCuttingServer(): Promise<{
  url: string
  receivedMethods: string[]
  close: () => Promise<void>
}> {
  const receivedMethods: string[] = []
  const listener: Server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      // The standing event stream is not offered, and a session release is accepted.
      if (incoming.method === 'GET') {
        outgoing.writeHead(405)
        outgoing.end()
        return
      }
      if (incoming.method === 'DELETE') {
        outgoing.writeHead(200)
        outgoing.end()
        return
      }
      const message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      receivedMethods.push(message.method)
      if (message.method === 'initialize') {
        outgoing.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 'test-session',
        })
        outgoing.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              protocolVersion: message.params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'cutting', version: '1' },
            },
          }),
        )
        return
      }
      // The call is in flight: the request arrived and its answer never will.
      if (message.method === 'tools/call') {
        incoming.socket.destroy()
        return
      }
      outgoing.writeHead(202)
      outgoing.end()
    })
  })
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(listener.address() as AddressInfo).port}/mcp`,
    receivedMethods,
    close: async (): Promise<void> => {
      listener.closeAllConnections()
      await new Promise<void>((resolve) => listener.close(() => resolve()))
    },
  }
}

/**
 * Starts a loopback HTTP server that completes the MCP handshake and then holds the DELETE that releases the session without answering it, the way a window that is slow to answer does while a bridge ends.
 * @returns The server's endpoint url, whether the release request has arrived, and its close, which also cuts the held request.
 */
async function startReleaseHoldingServer(): Promise<{
  url: string
  hasReceivedRelease: () => boolean
  close: () => Promise<void>
}> {
  let hasReceivedRelease = false
  const listener: Server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      // The standing event stream is not offered.
      if (incoming.method === 'GET') {
        outgoing.writeHead(405)
        outgoing.end()
        return
      }
      // The release stays unanswered: the bridge remains in its stop until the test closes this server.
      if (incoming.method === 'DELETE') {
        hasReceivedRelease = true
        return
      }
      const message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (message.method === 'initialize') {
        outgoing.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 'test-session',
        })
        outgoing.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              protocolVersion: message.params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'holding', version: '1' },
            },
          }),
        )
        return
      }
      outgoing.writeHead(202)
      outgoing.end()
    })
  })
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(listener.address() as AddressInfo).port}/mcp`,
    hasReceivedRelease: () => hasReceivedRelease,
    close: async (): Promise<void> => {
      listener.closeAllConnections()
      await new Promise<void>((resolve) => listener.close(() => resolve()))
    },
  }
}

/**
 * Starts the bridge entry the way an editor does, ends it with SIGTERM while its stdio stays open, and sends `tools/list` once the bridge has begun releasing its session: a request that arrives after the bridge's own stop began.
 * @param context - The test context; its cleanup closes the server first (which ends the held release and lets the bridge exit), then the client.
 * @param entryArguments - What follows the agent folder on the entry's command line: `['antigravity']` for Antigravity, nothing for Claude Code.
 * @param environment - Environment variables of the entry's process beside `PATH`.
 * @returns The pending answer to `tools/list`, which rejects with the bridge's closed sentence.
 */
async function askToolsListAfterStopBegan(
  context: { after: (callback: () => Promise<void>) => void },
  entryArguments: string[],
  environment: Record<string, string> = {},
): Promise<unknown> {
  const { agentDir } = await createFolders(context),
    repositoryFolder = await makeRepositoryFolder(agentDir),
    holding = await startReleaseHoldingServer(),
    preloadPath = join(dirname(agentDir), 'lift-release-bound.js')
  await writeFile(preloadPath, RELEASE_WITHOUT_BOUND_PRELOAD)
  await writeDescriptor(agentDir, 1, repositoryFolder, process.pid, {
    url: holding.url,
    workspace: repositoryFolder,
    ...NO_DEVIN_MARK,
  })
  const client = new Client({ name: 'closed-sentence-test', version: '1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      '-e',
      STAND_IN_FOR_AGY_FORWARDING_SIGTERM,
      join(__dirname, '../claudeMcpBridgeEntry.js'),
      agentDir,
      ...entryArguments,
    ],
    cwd: repositoryFolder,
    env: {
      PATH: process.env.PATH ?? '',
      // Quoted, so a temporary folder whose path holds a space stays one argument.
      NODE_OPTIONS: `--require ${JSON.stringify(preloadPath)}`,
      ...environment,
    },
  })
  context.after(() => holding.close())
  context.after(() => client.close())
  await client.connect(transport)
  const standInPid = transport.pid
  assert.notEqual(standInPid, null)
  process.kill(standInPid!, 'SIGTERM')
  // The bridge marks its stop before it sends the DELETE, so a request sent after the DELETE arrived meets the stop.
  await waitUntil(
    holding.hasReceivedRelease,
    "the bridge's release of its session",
    10_000,
    undefined,
    10,
  )
  return client.listTools()
}

// Value: protects=an Antigravity agent that asks something of a bridge whose stop already began (the editor is ending it): the request fails with Antigravity's own sentence that names the folder, says the request did not run and tells it to reload the window, never Cursor's "Codebook Cursor MCP bridge has closed."; fails_when=the Antigravity words do not reach the bridge's stop sentence, so the agent reads Cursor's text; no_claim=that Antigravity shows this error (its Agent panel was not measured for requests after a stop); a tool call after the stop (the unit test of the stop's answer covers it)
test(
  "a request that arrives after the bridge's own stop began fails with the Antigravity closed sentence",
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const entryArguments = ['antigravity']
    // Act
    const outcome = askToolsListAfterStopBegan(context, entryArguments)
    // Assert
    await assert.rejects(outcome, (error: unknown) => {
      assert.ok(error instanceof McpError)
      assert.equal(error.code, -32603)
      assert.equal(error.message, `MCP error -32603: ${CLOSED_TEXT}`)
      return true
    })
  },
)

// Value: protects=the Claude Code bridge keeping Cursor's stop sentence for a request that arrives after its own stop began, so the shared bridge changes nothing for a VS Code learner; fails_when=the Antigravity sentence (or any other) reaches a bridge started without the Antigravity argument; no_claim=that the Claude Code extension shows this error
test(
  "a request that arrives after a Claude Code bridge's own stop began still fails with the Cursor closed sentence",
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const entryArguments: string[] = []
    // Act
    const outcome = askToolsListAfterStopBegan(context, entryArguments)
    // Assert
    await assert.rejects(outcome, (error: unknown) => {
      assert.ok(error instanceof McpError)
      assert.equal(error.code, -32603)
      assert.equal(
        error.message,
        'MCP error -32603: Codebook Cursor MCP bridge has closed.',
      )
      return true
    })
  },
)

// Value: protects=the Claude Code extension's bridge keeping its failure when its window goes away after the connection was established: the tool call fails as a JSON-RPC error with the HTTP client's text and no isError result, so the shared bridge file changes nothing for a Claude Code learner; fails_when=the bridge started without the Antigravity argument answers an error result (the Antigravity words reach it) or any other text; no_claim=that the Claude Code extension shows that text well (it is the unchanged one)
test(
  'a tool call after the window behind an established Claude Code connection went away still fails as a request error',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const harness = await createHarness(),
      endpoint = await startServer(harness.service),
      { agentDir } = await createFolders(context),
      repositoryFolder = await makeRepositoryFolder(agentDir)
    context.after(async () => {
      await endpoint.close()
      await harness.close()
    })
    await writeDescriptor(agentDir, 1, repositoryFolder, process.pid, {
      ...endpoint.descriptor,
      instanceId: IDS[1],
      workspace: repositoryFolder,
      ...NO_DEVIN_MARK,
    })
    const client = new Client({
      name: 'claude-lost-window-test',
      version: '1.0',
    })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        '-e',
        STAND_IN_FOR_AGY,
        join(__dirname, '../claudeMcpBridgeEntry.js'),
        agentDir,
      ],
      cwd: repositoryFolder,
      env: {
        PATH: process.env.PATH ?? '',
        CLAUDE_PROJECT_DIR: repositoryFolder,
      },
    })
    context.after(() => client.close())
    await client.connect(transport)
    await client.callTool({ name: 'codebook_status', arguments: {} })
    // Act
    await endpoint.close()
    const outcome = client.callTool({ name: 'codebook_status', arguments: {} })
    // Assert
    await assert.rejects(outcome, (error: unknown) => {
      assert.ok(error instanceof McpError)
      assert.equal(error.code, -32603)
      assert.equal(error.message, 'MCP error -32603: fetch failed')
      return true
    })
  },
)

// Value: protects=an Antigravity agent whose Codebook window was closed or reloaded after its connection was established: its next tool call gets an MCP error result (isError true) that names Antigravity and the repository folder, says the call did not run, and gives the fix, instead of a bare `fetch failed`; fails_when=the call fails as a JSON-RPC error with the HTTP client's text, the result is not an error result, or it leaves out the folder, the did-not-run sentence or the fix; no_claim=what Antigravity's Agent panel shows for an error result (the native check measures that); a window that came back on another port
test(
  'a tool call after the window behind an established Antigravity connection went away answers an error result that says the call did not run and what to do',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const harness = await createHarness(),
      endpoint = await startServer(harness.service),
      { agentDir } = await createFolders(context),
      repositoryFolder = await makeRepositoryFolder(agentDir)
    context.after(async () => {
      await endpoint.close()
      await harness.close()
    })
    await writeDescriptor(agentDir, 1, repositoryFolder, process.pid, {
      ...endpoint.descriptor,
      instanceId: IDS[1],
      workspace: repositoryFolder,
      ...NO_DEVIN_MARK,
    })
    const client = new Client({
      name: 'antigravity-lost-window-test',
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
      env: { PATH: process.env.PATH ?? '' },
    })
    context.after(() => client.close())
    await client.connect(transport)
    const beforeStop = await client.callTool({
      name: 'codebook_status',
      arguments: {},
    })
    assert.notEqual(beforeStop.isError, true)
    // Act
    await endpoint.close()
    const afterStop = await client.callTool({
      name: 'codebook_status',
      arguments: {},
    })
    // Assert
    assert.deepEqual(afterStop, {
      isError: true,
      content: [{ type: 'text', text: NOT_RUN_TEXT }],
    })
  },
)

// Value: protects=an Antigravity agent whose window went away while a tool call was running: the call gets an MCP error result that says its outcome is unknown and to check codebook_status before repeating it, never "did not run" (the request had reached the window); fails_when=the call fails as a JSON-RPC error, or the result says the call did not run, or leaves out the check with codebook_status; no_claim=whether the window ran the call (the stand-in server received it and never answered); what Antigravity's Agent panel shows for the result
test(
  'a tool call whose connection is cut while it runs answers an error result that says its outcome is unknown',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const { agentDir } = await createFolders(context),
      repositoryFolder = await makeRepositoryFolder(agentDir),
      cutting = await startCuttingServer()
    context.after(() => cutting.close())
    await writeDescriptor(agentDir, 1, repositoryFolder, process.pid, {
      url: cutting.url,
      workspace: repositoryFolder,
      ...NO_DEVIN_MARK,
    })
    const client = new Client({
      name: 'antigravity-lost-window-test',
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
      env: { PATH: process.env.PATH ?? '' },
    })
    context.after(() => client.close())
    await client.connect(transport)
    // Act
    const result = await client.callTool({
      name: 'codebook_status',
      arguments: {},
    })
    // Assert
    assert.deepEqual(result, {
      isError: true,
      content: [{ type: 'text', text: OUTCOME_UNKNOWN_TEXT }],
    })
    assert.deepEqual(cutting.receivedMethods, [
      'initialize',
      'notifications/initialized',
      'tools/call',
    ])
  },
)

/**
 * Starts a short program, waits for it to end and returns its process id: no process has that id afterwards, which is what the id of a crashed extension host reads like.
 * @returns The id of a process that has ended.
 */
async function endedProcessId(): Promise<number> {
  const ended = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await once(ended, 'exit')
  assert.notEqual(ended.pid, undefined)
  return ended.pid!
}

/**
 * Starts the Antigravity bridge entry on the descriptor of a fake window and connects an MCP client to it, so a test can change the descriptor after the connection stands and watch what the fake window receives.
 * @param context - The test context; its cleanup closes the fake window and the client.
 * @returns The connected client, the descriptor's path and the folder it sits in, the methods the fake window received, and a rewrite of the descriptor.
 */
async function connectAntigravityBridgeToFakeWindow(context: {
  after: (callback: () => Promise<void>) => void
}): Promise<{
  client: Client
  descriptorPath: string
  receivedMethods: string[]
  rewriteDescriptor: (overrides: Record<string, unknown>) => Promise<void>
}> {
  const { agentDir } = await createFolders(context),
    repositoryFolder = await makeRepositoryFolder(agentDir),
    fakeWindow = await startCuttingServer()
  context.after(() => fakeWindow.close())
  const writeFakeWindowDescriptor = (overrides: Record<string, unknown>) =>
    writeDescriptor(agentDir, 1, repositoryFolder, process.pid, {
      url: fakeWindow.url,
      workspace: repositoryFolder,
      ...NO_DEVIN_MARK,
      ...overrides,
    })
  const descriptorPath = await writeFakeWindowDescriptor({})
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
    env: { PATH: process.env.PATH ?? '' },
  })
  context.after(() => client.close())
  await client.connect(transport)
  return {
    client,
    descriptorPath,
    receivedMethods: fakeWindow.receivedMethods,
    rewriteDescriptor: async (overrides): Promise<void> => {
      await writeFakeWindowDescriptor(overrides)
    },
  }
}

// Value: protects=an Antigravity learner whose Codebook server stopped (Stop Agent Server removes the window's descriptor) while another program of the machine took the port: the next tool call answers the did-not-run result and sends nothing to that port, so neither the tool's arguments nor the old bearer token reach a program that is not Codebook; fails_when=the bridge forwards the call to the endpoint it connected to before it looked at the window's descriptor again (the fake window then receives a tools/call); no_claim=a window that came back on another port (the next window load starts a bridge that reads its descriptor); the Devin Desktop and Claude Code bridges (they keep their exact behavior)
test(
  'a tool call after the descriptor of the connected Antigravity window was removed answers the did-not-run result and sends nothing to its old endpoint',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const { client, descriptorPath, receivedMethods } =
      await connectAntigravityBridgeToFakeWindow(context)
    await rm(descriptorPath)
    // Act
    const result = await client.callTool({
      name: 'codebook_status',
      arguments: {},
    })
    // Assert
    assert.deepEqual(result, {
      isError: true,
      content: [{ type: 'text', text: NOT_RUN_TEXT }],
    })
    assert.deepEqual(receivedMethods, [
      'initialize',
      'notifications/initialized',
    ])
  },
)

// Value: protects=an Antigravity learner whose window's descriptor now names another instance at another endpoint (the window's server was restarted): the next tool call answers the did-not-run result and sends nothing to the endpoint the bridge connected to; fails_when=the bridge compares nothing and forwards, or compares the instance id only (the old endpoint then receives the call after a restart on the same instance id), the fake window then receives a tools/call; no_claim=that the new instance is reached (the window's reload starts a bridge for it)
test(
  'a tool call after the descriptor of the connected Antigravity window names another instance answers the did-not-run result and sends nothing to its old endpoint',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const { client, receivedMethods, rewriteDescriptor } =
      await connectAntigravityBridgeToFakeWindow(context)
    await rewriteDescriptor({
      instanceId: IDS[2],
      url: 'http://127.0.0.1:1/mcp',
    })
    // Act
    const result = await client.callTool({
      name: 'codebook_status',
      arguments: {},
    })
    // Assert
    assert.deepEqual(result, {
      isError: true,
      content: [{ type: 'text', text: NOT_RUN_TEXT }],
    })
    assert.deepEqual(receivedMethods, [
      'initialize',
      'notifications/initialized',
    ])
  },
)

// Value: protects=an Antigravity learner whose Codebook server restarted on the same endpoint under another instance id: the next tool call answers the did-not-run result and sends nothing to the old session, whose id the restarted server does not know; fails_when=the bridge compares the endpoint only, so the fake window receives a tools/call; no_claim=that the new instance is reached (the window's reload starts a bridge for it)
test(
  'a tool call after the descriptor of the connected Antigravity window names another instance at the same endpoint answers the did-not-run result and sends nothing',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const { client, receivedMethods, rewriteDescriptor } =
      await connectAntigravityBridgeToFakeWindow(context)
    await rewriteDescriptor({ instanceId: IDS[2] })
    // Act
    const result = await client.callTool({
      name: 'codebook_status',
      arguments: {},
    })
    // Assert
    assert.deepEqual(result, {
      isError: true,
      content: [{ type: 'text', text: NOT_RUN_TEXT }],
    })
    assert.deepEqual(receivedMethods, [
      'initialize',
      'notifications/initialized',
    ])
  },
)

// Value: protects=an Antigravity learner whose descriptor now names the same instance id at another endpoint (another program holds the old port's place): the next tool call answers the did-not-run result and sends nothing to the endpoint the bridge connected to; fails_when=the bridge compares the instance id only, so the old endpoint receives the call and the bearer token; no_claim=that the new endpoint is reached
test(
  'a tool call after the descriptor of the connected Antigravity window names another endpoint of the same instance answers the did-not-run result and sends nothing to its old endpoint',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const { client, receivedMethods, rewriteDescriptor } =
      await connectAntigravityBridgeToFakeWindow(context)
    await rewriteDescriptor({ url: 'http://127.0.0.1:1/mcp' })
    // Act
    const result = await client.callTool({
      name: 'codebook_status',
      arguments: {},
    })
    // Assert
    assert.deepEqual(result, {
      isError: true,
      content: [{ type: 'text', text: NOT_RUN_TEXT }],
    })
    assert.deepEqual(receivedMethods, [
      'initialize',
      'notifications/initialized',
    ])
  },
)

// Value: protects=an Antigravity learner whose extension host crashed (the descriptor of the dead host stays beside the endpoint it named, and another program may now hold that port): the next tool call answers the did-not-run result and sends nothing to that endpoint, so neither the arguments nor the bearer token reach it; fails_when=the bridge compares the instance id and the endpoint only (a descriptor that is still there passes), so the fake window receives a tools/call; no_claim=the moment between a stop's close of the server and its removal of the descriptor, which the bridge cannot see; a process id that another process took
test(
  'a tool call after the extension host that wrote the descriptor of the connected Antigravity window ended answers the did-not-run result and sends nothing to its old endpoint',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const { client, receivedMethods, rewriteDescriptor } =
      await connectAntigravityBridgeToFakeWindow(context)
    await rewriteDescriptor({ pid: await endedProcessId() })
    // Act
    const result = await client.callTool({
      name: 'codebook_status',
      arguments: {},
    })
    // Assert
    assert.deepEqual(result, {
      isError: true,
      content: [{ type: 'text', text: NOT_RUN_TEXT }],
    })
    assert.deepEqual(receivedMethods, [
      'initialize',
      'notifications/initialized',
    ])
  },
)

// Value: protects=an Antigravity learner who restarted the computer while the descriptor of the earlier boot stayed in Codebook's storage (its process id may now belong to any program): the next tool call answers the did-not-run result and sends nothing; fails_when=a descriptor recorded under another boot id counts as a standing window because its process id is in use, so the fake window receives a tools/call; no_claim=a system that names no boot id (Windows)
test(
  'a tool call after the descriptor of the connected Antigravity window names an earlier boot answers the did-not-run result and sends nothing to its old endpoint',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const thisBoot = (await currentStorageOwner()).boot
    if (thisBoot === undefined || !('id' in thisBoot))
      return context.skip('this system names no boot id')
    const { client, receivedMethods, rewriteDescriptor } =
      await connectAntigravityBridgeToFakeWindow(context)
    await rewriteDescriptor({ boot: { id: `${thisBoot.id}-before-restart` } })
    // Act
    const result = await client.callTool({
      name: 'codebook_status',
      arguments: {},
    })
    // Assert
    assert.deepEqual(result, {
      isError: true,
      content: [{ type: 'text', text: NOT_RUN_TEXT }],
    })
    assert.deepEqual(receivedMethods, [
      'initialize',
      'notifications/initialized',
    ])
  },
)

// Value: protects=Cursor's bridge keeping its failure when its window goes away after the connection was established: the tool call fails as a JSON-RPC error with the HTTP client's text, as it did before Antigravity's error result existed, so the shared bridge changes nothing for a Cursor learner; fails_when=the Cursor bridge answers an error result (the Antigravity option leaks into the shared bridge) or any other text; no_claim=that Cursor's own text is good (it is the unchanged one); the Devin Desktop and Claude Code bridges (their tests cover them)
test(
  'a tool call after the window behind an established Cursor connection went away still fails as a request error',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const harness = await createHarness(),
      endpoint = await startServer(harness.service),
      directory = await mkdtemp(join(tmpdir(), 'codebook-cursor-lost-window-'))
    context.after(async () => {
      await endpoint.close()
      await harness.close()
      await removeTestFolder(directory)
    })
    const descriptorPath = join(directory, 'current.connection.json')
    await writeFile(descriptorPath, JSON.stringify(endpoint.descriptor), {
      mode: 0o600,
    })
    const client = new Client({
      name: 'cursor-lost-window-test',
      version: '1.0',
    })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(__dirname, '../cursorMcpBridgeEntry.js'), descriptorPath],
    })
    context.after(() => client.close())
    await client.connect(transport)
    await client.callTool({ name: 'codebook_status', arguments: {} })
    // Act
    await endpoint.close()
    const outcome = client.callTool({ name: 'codebook_status', arguments: {} })
    // Assert
    await assert.rejects(outcome, (error: unknown) => {
      assert.ok(error instanceof McpError)
      assert.equal(error.code, -32603)
      assert.equal(error.message, 'MCP error -32603: fetch failed')
      return true
    })
  },
)
