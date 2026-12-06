import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

import {
  ANTIGRAVITY_BRIDGE_WORDS,
  runClaudeMcpBridge,
} from '../claudeMcpBridge'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startServer } from '../server'

import { createHarness } from './helpers'
import {
  createFolders,
  IDS,
  writeDescriptor,
} from './utils/devinMcpBridgeHarness'

const POSIX_ONLY = { skip: process.platform === 'win32' }

/** The middle process of the chain: it starts the bridge with the pipes it was given, as Antigravity's `agy` starts an MCP server, and ends when the bridge ends. */
const STAND_IN_FOR_AGY = `require('node:child_process')
  .spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit' })
  .on('exit', (code) => process.exit(code ?? 1))`

/** The fields a VS Code window's descriptor lacks next to a Devin Desktop one: it carries no Devin chat mark. */
const NO_DEVIN_MARK = { devinChat: false, devinSetupInstallation: undefined }

// Value: protects=an Antigravity Agent panel reaching the Codebook tools of the window that started its server: the bridge entry, started as Antigravity's entry starts it (the launcher's `antigravity` argument, the window's folder as its working folder, `agy` between it and the extension host), names its window by that folder and by the extension host above its parent, and answers tools/list, even when the environment carries a Claude Code project folder of another window; fails_when=the bridge takes the Claude project variable over the working folder, picks no window, or answers without the codebook tools; no_claim=Antigravity itself (a middle process stands in for `agy`, the test process for the extension host); the other windows' refusals (the Claude bridge tests cover the shared selection)
test(
  'the Antigravity bridge connects to the instance of its own window by its working folder and lists the Codebook tools',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const harness = await createHarness(),
      endpoint = await startServer(harness.service),
      { agentDir, workspace: otherWindowFolder } = await createFolders(context)
    context.after(async () => {
      await endpoint.close()
      await harness.close()
    })
    await writeDescriptor(agentDir, 1, harness.directory, process.pid, {
      ...endpoint.descriptor,
      instanceId: IDS[1],
      ...NO_DEVIN_MARK,
    })
    const client = new Client({
      name: 'antigravity-bridge-test',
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
      cwd: harness.directory,
      // A Claude Code project folder of another window must not decide the window here.
      env: {
        PATH: process.env.PATH ?? '',
        CLAUDE_PROJECT_DIR: otherWindowFolder,
      },
    })
    context.after(() => client.close())
    // Act
    await client.connect(transport)
    const listed = await client.listTools()
    // Assert
    const names = listed.tools.map((tool) => tool.name)
    assert.ok(names.includes('codebook_status'))
    assert.ok(names.includes('codebook_presentation'))
  },
)

// Value: protects=the learner and the log reader of a window that has no live Codebook instance reading what failed, that nothing ran, and the next step, in Antigravity's words and never VS Code's or Claude Code's, naming the folder by its last segment so a home folder's path never reaches a line a terminal or a log keeps; fails_when=the line names VS Code, Claude Code or a new Claude Code session, names the folder by its full path or not at all, or drops the reload step (a server added to an open window loads only at the next window load); no_claim=that Antigravity shows the line anywhere (it showed none in experiment E1, and where a server's stderr goes is not verified)
test('the Antigravity bridge refuses a window with no live Codebook instance with its fixed three-part line that names the folder by its last segment', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  // Act
  const refusal = await runClaudeMcpBridge(
    agentDir,
    workspace,
    process.pid,
    { timeoutMs: 200, intervalMs: 20 },
    ANTIGRAVITY_BRIDGE_WORDS,
  )
  // Assert
  assert.equal(
    refusal,
    'Codebook is not running for workspace in this Antigravity window; nothing ran. Open this folder in Antigravity with Codebook enabled, run Codebook: Set Up AI Chat, then reload the window and ask again.',
  )
})

// Value: protects=the line a serving Antigravity bridge writes to its stderr naming the folder by its last segment, like the sentences its agent reads, so no home folder's path reaches a log or a terminal; fails_when=the line carries the folder's full path; no_claim=where Antigravity sends a serving server's stderr (not verified), the Claude Code line (its own test keeps the full path)
test(
  'the serving Antigravity bridge names its folder by its last segment on stderr',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const harness = await createHarness(),
      endpoint = await startServer(harness.service),
      { agentDir, workspace } = await createFolders(context)
    context.after(async () => {
      await endpoint.close()
      await harness.close()
    })
    await writeDescriptor(agentDir, 1, workspace, process.pid, {
      ...endpoint.descriptor,
      instanceId: IDS[1],
      workspace,
      ...NO_DEVIN_MARK,
    })
    const child = spawn(
      process.execPath,
      [
        '-e',
        STAND_IN_FOR_AGY,
        join(__dirname, '../claudeMcpBridgeEntry.js'),
        agentDir,
        'antigravity',
      ],
      {
        cwd: workspace,
        env: { PATH: process.env.PATH },
        timeout: 30_000,
        killSignal: 'SIGKILL',
      },
    )
    context.after(() => {
      child.kill('SIGKILL')
    })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    // Act
    await waitUntil(
      () => stderr.endsWith('\n'),
      "the bridge's line on stderr",
      10_000,
      undefined,
      10,
    )
    // Assert
    assert.equal(
      stderr,
      `Codebook bridge: instance ${IDS[1]}, workspace workspace\n`,
    )
  },
)

// Value: protects=the learner reading one fixed Antigravity sentence, never a descriptor's contents, when the window's instance is found but does not answer; fails_when=the bridge connects, throws, names another editor, or puts the endpoint or token in the sentence; no_claim=a real connection failure of an installed Codebook
test('the Antigravity bridge answers a window whose instance does not answer with the fixed connection sentence', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  // Port 1 refuses every connection.
  await writeDescriptor(agentDir, 1, workspace, process.pid, {
    url: 'http://127.0.0.1:1/mcp',
    ...NO_DEVIN_MARK,
  })
  // Act
  const refusal = await runClaudeMcpBridge(
    agentDir,
    workspace,
    process.pid,
    { timeoutMs: 2_000, intervalMs: 50 },
    ANTIGRAVITY_BRIDGE_WORDS,
  )
  // Assert
  assert.equal(
    refusal,
    'Codebook Antigravity bridge could not connect; nothing ran. Run Codebook: Set Up AI Chat in this Antigravity window, reload the window, then ask again.',
  )
})

// Value: protects=the Claude Code extension's bridge keeping its own words when it is started without the Antigravity argument, so a VS Code learner never reads Antigravity's sentences; fails_when=the default words of the bridge are Antigravity's or empty; no_claim=the Claude Code bridge's behavior (the Claude Code bridge tests cover it)
test('the bridge without the Antigravity argument keeps the Claude Code words', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  // Act
  const refusal = await runClaudeMcpBridge(agentDir, workspace, process.pid, {
    timeoutMs: 200,
    intervalMs: 20,
  })
  // Assert
  assert.equal(
    refusal,
    `Codebook is not running for ${workspace} in this VS Code window. Open this folder in VS Code with Codebook enabled, run Codebook: Set Up AI Chat, then start a new Claude Code session.`,
  )
})
