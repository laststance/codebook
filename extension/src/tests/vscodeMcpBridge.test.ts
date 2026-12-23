import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'

import { startServer } from '../server'
import { currentStorageOwner } from '../utils/currentStorageOwner'
import { vscodeBridgeLaunch } from '../utils/vscodeBridgeLaunch'

import { createHarness } from './helpers'
import { removeTestFolder } from './utils/removeTestFolder'

/** Starts the real Codebook server of one VS Code window and writes its descriptor as the window does. */
async function openWindow(context: TestContext, agentDir: string) {
  const harness = await createHarness(),
    endpoint = await startServer(harness.service)
  context.after(async () => {
    await endpoint.close()
    await harness.close()
  })
  const descriptorPath = join(
    agentDir,
    `${endpoint.descriptor.instanceId}.connection.json`,
  )
  const writeDescriptor = async (token: string): Promise<void> =>
    writeFile(
      descriptorPath,
      JSON.stringify({
        ...endpoint.descriptor,
        token,
        pid: process.pid,
        ...(await currentStorageOwner()),
      }),
      { mode: 0o600 },
    )
  await writeDescriptor(endpoint.descriptor.token)
  return { endpoint, descriptorPath, writeDescriptor }
}

/** Makes the agent folder that every window of one VS Code profile shares. */
async function makeAgentFolder(context: TestContext): Promise<string> {
  const agentDir = await mkdtemp(join(tmpdir(), 'codebook-vscode-bridge-'))
  context.after(() => removeTestFolder(agentDir))
  return agentDir
}

/** Connects as the Copilot harness does: it starts the command of the definition Codebook gave VS Code in a process of its own and speaks MCP over its stdio. */
async function connectChat(
  context: TestContext,
  descriptorPath: string,
): Promise<Client> {
  // The VSIX holds the entry bundled under this name; here a file of that name loads the compiled entry.
  const extensionPath = await mkdtemp(join(tmpdir(), 'codebook-installation-'))
  context.after(() => removeTestFolder(extensionPath))
  await mkdir(join(extensionPath, 'dist'))
  await writeFile(
    join(extensionPath, 'dist', 'cursorMcpBridge.js'),
    `require(${JSON.stringify(join(__dirname, '../cursorMcpBridgeEntry.js'))})\n`,
  )
  const client = new Client({ name: 'copilot-harness-chat', version: '1.0' })
  context.after(() => client.close())
  await client.connect(
    new StdioClientTransport(vscodeBridgeLaunch(extensionPath, descriptorPath)),
  )
  return client
}

/** Asks `codebook_status` and returns the instance that answered. */
async function answeringInstance(client: Client): Promise<string> {
  const result = await client.callTool({
    name: 'codebook_status',
    arguments: {},
  })
  return z
    .object({ data: z.object({ instanceId: z.string() }) })
    .parse(result.structuredContent).data.instanceId
}

// Value: protects=a VS Code learner in a new chat of the default Copilot harness, whose first Codebook call ended in "MCP authentication required"; fails_when=the command, arguments and environment VS Code gets do not start a bridge that connects with the token of the window's private descriptor
test('a Copilot-harness chat in VS Code calls the tools of the window that offered them', async (context) => {
  // Arrange
  const agentDir = await makeAgentFolder(context),
    { endpoint, descriptorPath } = await openWindow(context, agentDir)
  // Act
  const instanceId = await answeringInstance(
    await connectChat(context, descriptorPath),
  )
  // Assert
  assert.equal(instanceId, endpoint.descriptor.instanceId)
})

// Value: protects=a running Copilot-harness chat whose window's server switched its bearer token: every later call would fail with HTTP 401; fails_when=the bridge keeps the token it connected with
test('a running Copilot-harness chat goes on after the window’s server switched its access token', async (context) => {
  // Arrange
  const agentDir = await makeAgentFolder(context),
    { endpoint, descriptorPath, writeDescriptor } = await openWindow(
      context,
      agentDir,
    ),
    client = await connectChat(context, descriptorPath)
  await answeringInstance(client)
  const next = endpoint.prepareTokenRotation()
  await writeDescriptor(next.token)
  next.commit()
  // Act: two calls at once, as an agent that reads two resources in parallel.
  const instanceIds = await Promise.all([
    answeringInstance(client),
    answeringInstance(client),
  ])
  // Assert
  assert.deepEqual(instanceIds, [
    endpoint.descriptor.instanceId,
    endpoint.descriptor.instanceId,
  ])
})

// Value: protects=two VS Code windows on two projects: a chat of the first must never start or stop a run in the second; fails_when=the bridge looks for another live server once its own is gone, or fails with a transport error the agent cannot act on
test('after the window of a Copilot-harness chat stopped its server, a call says so and never reaches the window of another project', async (context) => {
  // Arrange
  const agentDir = await makeAgentFolder(context),
    { endpoint, descriptorPath } = await openWindow(context, agentDir)
  await openWindow(context, agentDir)
  const client = await connectChat(context, descriptorPath)
  await answeringInstance(client)
  await endpoint.close()
  // Act
  const result = await client.callTool({
    name: 'codebook_status',
    arguments: {},
  })
  // Assert
  assert.deepEqual(result, {
    isError: true,
    content: [
      {
        type: 'text',
        text: "Codebook cannot reach the VS Code window of this chat: the window was closed or reloaded, its extension host ended, or its Codebook server was stopped or restarted. This call did not run. To fix it, open the project's folder in VS Code, run Codebook: Start Agent Server if its server is stopped, then send a new message in this chat.",
      },
    ],
  })
})

// Value: protects=the learner who reads why the Codebook server of a chat failed to start, without a token or a file's content in the text; fails_when=the entry answers VS Code with Cursor's sentence or lets the read error through
test('a Copilot-harness chat whose window is gone gets one sentence that names VS Code and the next step', async (context) => {
  // Arrange
  const agentDir = await makeAgentFolder(context)
  // Act
  const outcome = await new Promise<{
    code: string | number | null | undefined
    stderr: string
  }>((resolve) =>
    execFile(
      process.execPath,
      [
        join(__dirname, '../cursorMcpBridgeEntry.js'),
        join(agentDir, 'gone.connection.json'),
        'vscode',
      ],
      (error, _stdout, stderr) => resolve({ code: error?.code, stderr }),
    ),
  )
  // Assert
  assert.deepEqual(outcome, {
    code: 1,
    stderr:
      'Codebook VS Code bridge could not connect; nothing ran. Run Codebook: Set Up AI Chat in the VS Code window of this project, then send your message again.\n',
  })
})
