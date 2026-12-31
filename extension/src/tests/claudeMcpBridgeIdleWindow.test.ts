import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startServer } from '../server'
import { setIdleMark } from '../utils/idleWindowMark'

import { createHarness } from './helpers'
import { startBridgeClient } from './utils/bridgeClient'
import {
  createFolders,
  IDS,
  writeDescriptor,
} from './utils/devinMcpBridgeHarness'

/** The process between the window and the bridge (`claude`, Antigravity's agent): it starts the bridge with its own pipes, so that this test process stands for the extension host. */
const STAND_IN_FOR_THE_AGENT = `require('node:child_process')
  .spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit' })
  .on('exit', (code) => process.exit(code ?? 1))`

for (const { editor, bridgeArguments, sentence, experimental } of [
  {
    editor: 'the Claude Code extension',
    bridgeArguments: [],
    sentence:
      'Codebook is not connected in this VS Code window: AI chat is not set up for workspace. Nothing ran. Ask the learner to run Codebook: Set Up AI Chat in this window, then call codebook_status again.',
  },
  {
    editor: 'Antigravity',
    bridgeArguments: ['antigravity'],
    sentence:
      'Codebook is not connected in this Antigravity window: AI chat is not set up for workspace. Nothing ran. Ask the learner to run Codebook: Set Up AI Chat in this window, then call codebook_status again.',
  },
  {
    editor: 'the Codex extension',
    bridgeArguments: ['codex'],
    sentence:
      'Codebook is not connected in this VS Code window: AI chat is not set up for workspace. Nothing ran. Ask the learner to run Codebook: Set Up AI Chat in this window, then to start a new Codex chat.',
    // Codex keeps the tools of a server for its later chats unless the server says no.
    experimental: { 'codex/tool-catalog-cache': { cacheable: false } },
  },
])
  // protects=a chat in a project where Codebook was never set up waits 15 seconds and then has no Codebook at all, and nothing tells it that the learner has to run Set Up AI Chat there.
  // Not run on Windows: the bridge finds its window through the process listing of macOS and Linux.
  test(
    `the bridge of ${editor} answers at once in a window without a setup, and reaches the server the setup starts`,
    { skip: process.platform === 'win32', timeout: 40_000 },
    async (context) => {
      // Arrange
      const { agentDir, workspace } = await createFolders(context)
      await setIdleMark(agentDir, workspace)
      const harness = await createHarness(),
        endpoint = await startServer(harness.service)
      context.after(async () => {
        await endpoint.close()
        await harness.close()
      })
      const chat = startBridgeClient(
        context,
        [
          '-e',
          STAND_IN_FOR_THE_AGENT,
          join(__dirname, '../claudeMcpBridgeEntry.js'),
          agentDir,
          ...bridgeArguments,
        ],
        { cwd: workspace, env: { PATH: process.env.PATH } },
      )
      const { result: greeting } = await chat.initialize()

      // Act
      const refused = await chat.ask('tools/call', {
        name: 'codebook_status',
        arguments: {},
      })
      await writeDescriptor(agentDir, 0, workspace, process.pid, {
        ...endpoint.descriptor,
        workspace,
        instanceId: IDS[0],
        devinChat: undefined,
        devinSetupInstallation: undefined,
      })
      await waitUntil(
        () =>
          chat
            .messages()
            .some(
              ({ method }) => method === 'notifications/tools/list_changed',
            ),
        'the word that the tools changed',
        20_000,
      )
      const { result } = await chat.ask('tools/list')

      // Assert
      assert.deepEqual(greeting?.capabilities, {
        tools: { listChanged: true },
        resources: { listChanged: true },
        ...(experimental && { experimental }),
      })
      assert.deepEqual(refused.result, {
        isError: true,
        content: [{ type: 'text', text: sentence }],
      })
      assert.ok(
        (result as { tools: { name: string }[] }).tools.some(
          ({ name }) => name === 'codebook_start',
        ),
      )
      chat.closeInput()
      assert.equal(await chat.exited, 0)
    },
  )
