import assert from 'node:assert/strict'
import { constants as fileModes } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import * as claudeMcpBridge from '../claudeMcpBridge'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startServer } from '../server'

import { createHarness } from './helpers'
import { startBridgeClient } from './utils/bridgeClient'
import {
  createFolders,
  IDS,
  writeDescriptor,
} from './utils/devinMcpBridgeHarness'
import { loadModule } from './utils/loadModule'

const POSIX_ONLY = { skip: process.platform === 'win32', timeout: 50_000 }
const OUTSIDE_SENTENCE =
  'Codebook works with the Codex extension of VS Code, and no VS Code window with Codebook started this Codex session; nothing ran. Open the project in VS Code and ask in a Codex chat there.'

/** The process between the window and the bridge: it starts the bridge with its own pipes, so that this test process stands for the extension host. */
const STAND_IN_FOR_CODEX = `require('node:child_process')
  .spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit' })
  .on('exit', (code) => process.exit(code ?? 1))`

/**
 * Loads the bridge entry as Codex starts it, with a bridge that finds no window, and gives how long it was to look and what the chat reads.
 * @param program - The program of the entry's parent.
 * @param hostPid - The extension host that the lookup finds; `undefined` for none.
 * @example await startedBy('/usr/local/bin/codex', 4711) // => { looks: [{ projectDir, hostPid, timeoutMs }], sentence: '…' }
 */
async function startedBy(
  program: string | undefined,
  hostPid: number | undefined,
) {
  const looks: object[] = []
  const sentences: string[] = []
  await loadModule<unknown>(
    join(__dirname, '../claudeMcpBridgeEntry.js'),
    {
      './claudeMcpBridge': {
        ...claudeMcpBridge,
        runClaudeMcpBridge: async (
          _agentDir: string,
          projectDir: string,
          pid: number,
          options: { timeoutMs?: number },
          words: claudeMcpBridge.BridgeWords,
        ) => {
          looks.push({
            projectDir,
            hostPid: pid,
            timeoutMs: options.timeoutMs,
          })
          return words.notRunning(projectDir)
        },
      },
      './utils/parentPidOf': { parentPidOf: async () => hostPid },
      './utils/programPathOf': { programPathOf: async () => program },
      './utils/serveWithoutWindow': {
        serveWithoutWindow: async (sentence: string) => {
          sentences.push(sentence)
        },
      },
    },
    {
      process: {
        argv: ['node', 'claudeMcpBridgeEntry.js', '/private/agent', 'codex'],
        // A Codex that was started from a terminal of Claude Code carries that one's project.
        env: { CLAUDE_PROJECT_DIR: '/another/project' },
        cwd: () => '/learner/shop',
        ppid: 4242,
        exit: () => undefined,
      },
    },
  )
  await waitUntil(
    () => sentences.length > 0,
    'the sentence that the chat gets from the bridge entry',
  )
  return { looks, sentence: sentences[0] }
}

// Value: protects=a chat of the Codex extension looks for the window of its own folder long enough for a server that is still starting, and what it reads then names that folder and the way on; fails_when=the chat counts as a session outside VS Code, takes another project's folder, or waits so long that Codex starts the process again
test('a chat of the Codex extension looks 8 seconds for its window and then names the folder and the setup', async () => {
  // Act
  const { looks, sentence } = await startedBy(
    '/home/me/.vscode/extensions/openai.chatgpt-26.1218.102019-darwin-arm64/bin/macos-aarch64/codex',
    4711,
  )
  // Assert
  assert.deepEqual(looks, [
    { projectDir: '/learner/shop', hostPid: 4711, timeoutMs: 8_000 },
  ])
  assert.equal(
    sentence,
    'Codebook was not running for shop in this VS Code window when this Codex chat began; nothing ran. Open this folder in VS Code with Codebook enabled, run Codebook: Set Up AI Chat, then start a new Codex chat.',
  )
})

// Value: protects=a session of the Codex CLI or the ChatGPT desktop app, where the shared config.toml starts the bridge too, is told soon where Codebook works, also when its parent has no parent that can be named; fails_when=it waits as long as a chat of the extension, or is sent to a window and a setup that it does not have
test('a Codex session outside VS Code looks 1.5 seconds and is told where Codebook works', async () => {
  // Act
  const terminal = await startedBy('/usr/local/bin/codex', 4711)
  const unknownProgram = await startedBy(undefined, undefined)
  // Assert
  assert.deepEqual(terminal.looks, [
    { projectDir: '/learner/shop', hostPid: 4711, timeoutMs: 1_500 },
  ])
  assert.equal(terminal.sentence, OUTSIDE_SENTENCE)
  assert.deepEqual(unknownProgram.looks, [])
  assert.equal(unknownProgram.sentence, OUTSIDE_SENTENCE)
})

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

// Value: protects=a session of the Codex CLI in a terminal, with real processes: Codex hides why a server did not start, so the session has one tool that says where Codebook works, which Codex must not keep for a chat of VS Code, and the bridge ends with the session; fails_when=the bridge ends with a line that nobody reads, offers tools that cannot work, or stays running after the session; no_claim=that the model calls the tool
test(
  'the bridge below a Codex CLI offers codebook_status alone, which says where Codebook works, and ends with the session',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    const cli = startBridgeClient(
      context,
      [
        '-e',
        STAND_IN_FOR_CODEX,
        join(__dirname, '../claudeMcpBridgeEntry.js'),
        agentDir,
        'codex',
      ],
      { cwd: workspace, env: { PATH: process.env.PATH } },
    )
    // Act
    const handshake = await cli.initialize()
    const { result: listed } = await cli.ask('tools/list')
    const status = await cli.ask('tools/call', {
      name: 'codebook_status',
      arguments: {},
    })
    cli.closeInput()
    const exitCode = await cli.exited
    // Assert
    assert.deepEqual(
      (handshake.result?.capabilities as { experimental?: unknown })
        .experimental,
      { 'codex/tool-catalog-cache': { cacheable: false } },
    )
    assert.deepEqual(
      (listed as { tools: { name: string }[] }).tools.map(({ name }) => name),
      ['codebook_status'],
    )
    assert.deepEqual(status.result, {
      isError: true,
      content: [{ type: 'text', text: OUTSIDE_SENTENCE }],
    })
    assert.equal(exitCode, 0)
  },
)

// Value: protects=no bridge stays behind for a Codex session that was closed while the bridge still looked for its window; fails_when=the end of the input was missed, so the process waits for it for ever
test(
  'the bridge ends when Codex closed the session before the look for a window was over',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    const cli = startBridgeClient(
      context,
      [
        '-e',
        STAND_IN_FOR_CODEX,
        join(__dirname, '../claudeMcpBridgeEntry.js'),
        agentDir,
        'codex',
      ],
      { cwd: workspace, env: { PATH: process.env.PATH } },
    )
    // Act
    cli.closeInput()
    const exitCode = await cli.exited
    // Assert
    assert.equal(exitCode, 0)
  },
)

// Value: protects=criterion "The right window" of Issue 559: of two windows on one folder the chat reaches the Codebook of the window whose Codex extension started it; fails_when=the bridge takes the other window's descriptor, or does not see from the program above it that the extension started it; no_claim=a real Codex (a copy of Node in the extension's folder stands for it)
test(
  'a chat of the Codex extension reaches the Codebook of its own window when two windows show one folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    const endpoint = await codebookServer(context)
    await writeDescriptor(agentDir, 0, workspace, process.pid, {
      ...endpoint.descriptor,
      workspace,
      instanceId: IDS[0],
      devinChat: undefined,
      devinSetupInstallation: undefined,
    })
    // The other window's process runs, and nothing answers at its address.
    await writeDescriptor(agentDir, 1, workspace, process.ppid, {
      devinChat: undefined,
      devinSetupInstallation: undefined,
    })
    const codex = join(
      dirname(agentDir),
      'openai.chatgpt-26.1218.102019-test',
      'bin',
      'codex',
    )
    await mkdir(dirname(codex), { recursive: true })
    await copyFile(process.execPath, codex, fileModes.COPYFILE_FICLONE)
    // Act
    const chat = startBridgeClient(
      context,
      [
        '-e',
        STAND_IN_FOR_CODEX,
        join(__dirname, '../claudeMcpBridgeEntry.js'),
        agentDir,
        'codex',
      ],
      { cwd: workspace, env: { PATH: process.env.PATH }, program: codex },
    )
    await chat.initialize()
    const { result } = await chat.ask('tools/list')
    // Assert
    assert.ok(
      (result as { tools: { name: string }[] }).tools.some(
        ({ name }) => name === 'codebook_start',
      ),
    )
    assert.equal(
      chat.readStderr(),
      `Codebook bridge: instance ${IDS[0]}, workspace workspace\n`,
    )
    chat.closeInput()
    assert.equal(await chat.exited, 0)
  },
)
