import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startServer } from '../server'
import { setIdleMark } from '../utils/idleWindowMark'

import { createHarness } from './helpers'
import { startBridgeClient, type BridgeClient } from './utils/bridgeClient'
import {
  createFolders,
  IDS,
  writeDescriptor,
} from './utils/devinMcpBridgeHarness'
import { readBundledSkillFile } from './utils/readBundledSkillFile'

// Not run on Windows: Devin Desktop setup is not supported there, and the private-file mode check does not apply.
const POSIX_ONLY = { skip: process.platform === 'win32', timeout: 40_000 }

const NOT_SET_UP =
  'Codebook is not connected in this Devin Desktop window: AI chat is not set up for workspace. Nothing ran. Ask the learner to run Codebook: Set Up AI Chat in this window, then call codebook_status again.'

/** Starts Devin's bridge for a window whose extension host is this process. @example startDevinBridge(context, agentDir, workspace) */
function startDevinBridge(
  context: TestContext,
  agentDir: string,
  workspace: string,
): BridgeClient {
  return startBridgeClient(
    context,
    [join(__dirname, '../devinMcpBridgeEntry.js'), agentDir],
    { cwd: workspace, env: { WINDSURF_EXT_HOST_PID: String(process.pid) } },
  )
}

/** Starts a real Codebook server for the window, which the test's end closes. @example (await codebookServer(context)).descriptor.url */
async function codebookServer(context: TestContext) {
  const harness = await createHarness(),
    endpoint = await startServer(harness.service)
  context.after(async () => {
    await endpoint.close()
    await harness.close()
  })
  return endpoint
}

/** Gives the names of the tools a bridge lists. @example await toolNames(devin) // => ['codebook_status'] */
async function toolNames(client: BridgeClient): Promise<string[]> {
  const { result } = await client.ask('tools/list')
  return (result as { tools: { name: string }[] }).tools.map(({ name }) => name)
}

// protects=a chat in a project where Codebook was never set up waits two and a half minutes, because the bridge answers nothing for 15 seconds, ends, and is started five times.
test(
  'a window without a setup answers Devin at once, and every tool call says what the learner has to run',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    await setIdleMark(agentDir, workspace)
    const startedAt = Date.now()
    const devin = startDevinBridge(context, agentDir, workspace)

    // Act
    const probe = await devin.ask('server/discover')
    const initialized = await devin.initialize()
    const listed = await devin.ask('tools/list')
    const status = await devin.ask('tools/call', {
      name: 'codebook_status',
      arguments: {},
    })
    const start = await devin.ask('tools/call', {
      name: 'codebook_start',
      arguments: { profile: 'bash-script' },
    })
    const answeredInMs = Date.now() - startedAt

    // Assert
    assert.equal(probe.error?.code, -32601)
    assert.equal(
      (initialized.result as { serverInfo: { name: string } }).serverInfo.name,
      'codebook',
    )
    assert.deepEqual(
      (listed.result as { tools: { name: string; description: string }[] })
        .tools,
      [
        {
          name: 'codebook_status',
          description: `No Codebook server of this window is connected, so this is the only tool for now. ${NOT_SET_UP}`,
          inputSchema: { type: 'object', properties: {} },
          // As the server's own: a chat that asks before a tool acts does not ask for this one.
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            openWorldHint: false,
          },
        },
      ],
    )
    assert.deepEqual(status.result, {
      isError: true,
      content: [{ type: 'text', text: NOT_SET_UP }],
    })
    assert.deepEqual(start.result, status.result)
    // gstack-timing-ok: the bound is the contract, below the 15 seconds the bridge waits for a window that left no mark.
    assert.ok(answeredInMs < 10_000, `answered after ${answeredInMs} ms`)
  },
)

// protects=a client that lists the resources or prompts of the window without a setup counts the server as broken for an error.
test(
  'a window without a setup lists no resources, templates or prompts, and a read says what is missing',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    await setIdleMark(agentDir, workspace)
    const devin = startDevinBridge(context, agentDir, workspace)
    await devin.initialize()

    // Act
    const resources = await devin.ask('resources/list')
    const templates = await devin.ask('resources/templates/list')
    const prompts = await devin.ask('prompts/list')
    const read = await devin.ask('resources/read', {
      uri: 'codebook://node-history',
    })

    // Assert
    assert.deepEqual(resources.result, { resources: [] })
    assert.deepEqual(templates.result, { resourceTemplates: [] })
    assert.deepEqual(prompts.result, { prompts: [] })
    assert.ok(read.error?.message.endsWith(NOT_SET_UP))
  },
)

// protects=after Set Up AI Chat the chat goes on reading that nothing is connected until the learner reloads the window.
test(
  'the same bridge reaches the server that the setup of its window starts, and says that the tools changed',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    await setIdleMark(agentDir, workspace)
    const devin = startDevinBridge(context, agentDir, workspace)
    await devin.initialize()
    const before = await toolNames(devin)
    const { descriptor } = await codebookServer(context)

    // Act
    await writeDescriptor(agentDir, 0, workspace, process.pid, {
      ...descriptor,
      workspace,
      instanceId: IDS[0],
    })
    await setIdleMark(agentDir)
    await waitUntil(
      () =>
        devin
          .messages()
          .find(({ method }) => method === 'notifications/tools/list_changed'),
      'the word that the tools changed',
      20_000,
    )
    const after = await toolNames(devin)
    const status = await devin.ask('tools/call', {
      name: 'codebook_status',
      arguments: {},
    })

    // Assert
    assert.deepEqual(before, ['codebook_status'])
    assert.ok(after.includes('codebook_start'))
    assert.ok(after.includes('codebook_playback'))
    assert.equal(
      (status.result as { structuredContent: { ok: boolean } })
        .structuredContent.ok,
      true,
    )
  },
)

// protects=a message that Devin was writing while the server came up is lost, and its chat waits for the answer until it times out.
test(
  'a message that arrives in two parts while the bridge changes over to the server is answered',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    await setIdleMark(agentDir, workspace)
    const devin = startDevinBridge(context, agentDir, workspace)
    await devin.initialize()
    const { descriptor } = await codebookServer(context)
    const request = `${JSON.stringify({
      jsonrpc: '2.0',
      id: 77,
      method: 'tools/call',
      params: { name: 'codebook_status', arguments: {} },
    })}\n`

    // Act
    devin.write(request.slice(0, 40))
    await writeDescriptor(agentDir, 0, workspace, process.pid, {
      ...descriptor,
      workspace,
      instanceId: IDS[0],
    })
    await waitUntil(
      () => devin.readStderr().includes('Codebook bridge: instance'),
      'the connection to the server',
      20_000,
    )
    devin.write(request.slice(40))
    const answer = await devin.answerTo(77)

    // Assert
    assert.equal(
      (answer.result as { structuredContent: { ok: boolean } })
        .structuredContent.ok,
      true,
    )
  },
)

// protects=a window whose server runs without a setup (a Wiki, a saved session) makes the chat start the bridge five times, and the bridge gives up before the learner has set AI chat up.
test(
  'a window that runs Codebook without the setup says so, and is reached once it is set up',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    const { descriptor } = await codebookServer(context)
    const write = (mark: object): Promise<string> =>
      writeDescriptor(agentDir, 0, workspace, process.pid, {
        ...descriptor,
        workspace,
        instanceId: IDS[0],
        ...mark,
      })
    await write({ devinChat: undefined, devinSetupInstallation: undefined })
    const devin = startDevinBridge(context, agentDir, workspace)
    await devin.initialize()

    // Act
    const refused = await devin.ask('tools/call', {
      name: 'codebook_status',
      arguments: {},
    })
    await write({})
    await waitUntil(
      () => devin.readStderr().includes('Codebook bridge: instance'),
      'the connection to the server',
      20_000,
    )
    const tools = await toolNames(devin)

    // Assert
    assert.deepEqual(refused.result, {
      isError: true,
      content: [
        {
          type: 'text',
          text: 'Codebook is running in this Devin Desktop window, but AI chat is not set up for workspace. Nothing ran. Ask the learner to run Codebook: Set Up AI Chat in this window, then call codebook_status again.',
        },
      ],
    })
    assert.ok(tools.includes('codebook_start'))
  },
)

// protects=every closed chat of a project without a setup leaves a bridge process behind that looks for a window for good.
test(
  'the bridge of a window without a setup ends when Devin closes it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    await setIdleMark(agentDir, workspace)
    const devin = startDevinBridge(context, agentDir, workspace)
    await devin.initialize()

    // Act
    devin.closeInput()
    const code = await devin.exited

    // Assert
    assert.equal(code, 0)
    assert.equal(devin.readStderr(), '')
  },
)

// protects=a chat that sees one Codebook tool, or none yet, calls Codebook broken, explains the code from source, or sends the learner to a setup that already stands (a Codex chat gets the tools of a server that needs more than about a second only during its first answer).
test('the skill says what missing tools and one lone codebook_status tool mean', async () => {
  // Act
  const skill = await readBundledSkillFile('SKILL.md')

  // Assert
  assert.ok(
    skill.includes(
      'Tools can join during your first answer: look again before calling them missing. If the tools or connection are unavailable, name what is missing and direct the user to **Codebook: Set Up AI Chat**; if `codebook_status` is the only tool, follow its answer.',
    ),
  )
})
