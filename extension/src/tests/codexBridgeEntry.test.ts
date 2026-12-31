import assert from 'node:assert/strict'
import { constants as fileModes } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import * as claudeMcpBridge from '../claudeMcpBridge'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startServer } from '../server'
import { setIdleMark } from '../utils/idleWindowMark'

import { createHarness } from './helpers'
import { startBridgeClient } from './utils/bridgeClient'
import { defer } from './utils/defer'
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
 * Loads the bridge entry as Codex starts it, with a bridge that finds no window, and gives how long it was to look and what the chat reads. The program is answered only once the bridge has also asked for the extension host, so a bridge that asks one after the other never goes on.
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
  const hostAsked = defer<void>()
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
      './utils/parentPidOf': {
        parentPidOf: async () => {
          hostAsked.resolve()
          return hostPid
        },
      },
      './utils/programPathOf': {
        programPathOf: async () => {
          await hostAsked.promise
          return program
        },
      },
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

// Value: protects=a chat of the Codex extension looks for the window of its own folder long enough for a server that is still starting, and what it reads then names that folder and the way on; fails_when=the chat counts as a session outside VS Code, takes another project's folder, waits so long that Codex starts the process again, asks the process listing twice in a row (Codex sends the first message without tools that take longer than about a second), or calls the window one of VS Code, although the extension also runs in Cursor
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
    'Codebook was not running for shop in this window when this Codex chat began; nothing ran. Open this folder in VS Code with Codebook enabled, run Codebook: Set Up AI Chat, then start a new Codex chat.',
  )
})

// Value: protects=a session of the Codex CLI or the ChatGPT desktop app, where the shared config.toml starts the bridge too, is told at once where Codebook works, also when its parent has no parent that can be named; fails_when=it waits for a window that it does not have, so Codex holds the first message of every such session, or is sent to a window and a setup that it does not have
test('a Codex session outside VS Code looks once, without a wait, and is told where Codebook works', async () => {
  // Act
  const terminal = await startedBy('/usr/local/bin/codex', 4711)
  const unknownProgram = await startedBy(undefined, undefined)
  // Assert
  assert.deepEqual(terminal.looks, [
    { projectDir: '/learner/shop', hostPid: 4711, timeoutMs: 0 },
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

/** Starts the bridge as a chat of the Codex extension does, with this test process as the window's extension host: a copy of Node in a folder of the extension's name stands for its program. @example const chat = await startExtensionChat(context, agentDir, workspace) */
async function startExtensionChat(
  context: TestContext,
  agentDir: string,
  folder: string,
) {
  const program = join(
    dirname(agentDir),
    'openai.chatgpt-26.1218.102019-test',
    'bin',
    'codex',
  )
  await mkdir(dirname(program), { recursive: true })
  await copyFile(process.execPath, program, fileModes.COPYFILE_FICLONE)
  return startBridgeClient(
    context,
    [
      '-e',
      STAND_IN_FOR_CODEX,
      join(__dirname, '../claudeMcpBridgeEntry.js'),
      agentDir,
      'codex',
    ],
    { cwd: folder, env: { PATH: process.env.PATH }, program },
  )
}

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
    // Act
    const chat = await startExtensionChat(context, agentDir, workspace)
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

/** What `codebook_status` answers when no Codebook server does. @example await statusOf(chat) // => 'Codebook is not connected in this window: …' */
async function statusOf(
  chat: ReturnType<typeof startBridgeClient>,
): Promise<unknown> {
  const { result } = await chat.ask('tools/call', {
    name: 'codebook_status',
    arguments: {},
  })
  return (result as { content: { text: string }[] }).content[0]?.text
}

// Value: protects=a learner who runs Set Up AI Chat while a Codex chat is open and goes on in it: Codex keeps the tools a chat began with, so the chat reads that the setup stands and a new chat is needed; fails_when=the chat is handed over to the server, whose status then says all is well while the chat still has one tool, so the skill sends the learner to the setup again; no_claim=that Codex keeps the tools (seen in the shipped extension, Issue 559 task 1)
test(
  'a Codex chat that began before the setup says afterwards that Codebook is set up and a new chat gets its tools',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    await setIdleMark(agentDir, workspace)
    const endpoint = await codebookServer(context)
    const chat = await startExtensionChat(context, agentDir, workspace)
    const { result: greeting } = await chat.initialize()
    // Act
    const before = await statusOf(chat)
    await writeDescriptor(agentDir, 0, workspace, process.pid, {
      ...endpoint.descriptor,
      workspace,
      instanceId: IDS[0],
      devinChat: undefined,
      devinSetupInstallation: undefined,
    })
    const after = await waitUntil(
      async () => {
        const status = await statusOf(chat)
        return status === before ? undefined : status
      },
      'the answer after the setup',
      20_000,
    )
    const { result: listed } = await chat.ask('tools/list')
    chat.closeInput()
    // Assert
    assert.deepEqual(greeting?.capabilities, {
      tools: { listChanged: true },
      resources: { listChanged: true },
      // Codex keeps the tools of a server for its later chats unless the server says no.
      experimental: { 'codex/tool-catalog-cache': { cacheable: false } },
    })
    assert.equal(
      before,
      'Codebook is not connected in this window: AI chat is not set up for workspace. Nothing ran. Ask the learner to run Codebook: Set Up AI Chat in this window, then to start a new Codex chat.',
    )
    assert.equal(
      after,
      'Codebook is set up for workspace now, but this Codex chat began before that and keeps the tools it began with; nothing ran. Ask the learner to start a new Codex chat in this window.',
    )
    assert.deepEqual(
      (listed as { tools: { name: string }[] }).tools.map(({ name }) => name),
      ['codebook_status'],
    )
    assert.equal(await chat.exited, 0)
  },
)

// Value: protects=a chat in a worktree of the opened project, or in a folder inside it: Codebook runs in that window, so the chat reads that its own folder is the reason; fails_when=it reads that Codebook is not running, and the learner looks for a fault in a window that is fine
test(
  'a Codex chat in another folder than the one opened in its window is told exactly that',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace, otherWorkspace } = await createFolders(context)
    await writeDescriptor(agentDir, 0, workspace, process.pid, {
      devinChat: undefined,
      devinSetupInstallation: undefined,
    })
    // Act
    const { CODEX_BRIDGE_WORDS, CODEX_OUTSIDE_BRIDGE_WORDS } = claudeMcpBridge
    const [inWindow, withoutWindow, outsideExtension] = await Promise.all(
      [
        { hostPid: process.pid, words: CODEX_BRIDGE_WORDS },
        { hostPid: process.ppid, words: CODEX_BRIDGE_WORDS },
        { hostPid: process.pid, words: CODEX_OUTSIDE_BRIDGE_WORDS },
      ].map(({ hostPid, words }) =>
        claudeMcpBridge.runClaudeMcpBridge(
          agentDir,
          otherWorkspace,
          hostPid,
          { timeoutMs: 0 },
          words,
        ),
      ),
    )
    // Assert
    assert.equal(
      inWindow,
      "This Codex chat works in another folder than workspace, the folder opened in this window, and Codebook answers only a chat of the opened folder; nothing ran. A folder inside it and a worktree of it are other folders too. Open the chat's folder in a VS Code window of its own and run Codebook: Set Up AI Chat there, or stay with workspace; in both cases, start a new Codex chat.",
    )
    assert.equal(
      withoutWindow,
      'Codebook was not running for other in this window when this Codex chat began; nothing ran. Open this folder in VS Code with Codebook enabled, run Codebook: Set Up AI Chat, then start a new Codex chat.',
    )
    // A look for another folder would hold the first message of a session that mostly has no window.
    assert.equal(outsideExtension, OUTSIDE_SENTENCE)
  },
)

// Value: protects=a learner whose Codebook server was restarted, or whose window was reloaded, under an open Codex chat: the chat reads what happened, that the call did not run, and that a new chat goes on; fails_when=the chat gets the transport's own words ("fetch failed"), which name no way on
test(
  'an open Codex chat whose Codebook server is gone reads that a new chat goes on',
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
    const chat = await startExtensionChat(context, agentDir, workspace)
    await chat.initialize()
    await chat.ask('tools/list')
    // Act
    await endpoint.close()
    const status = await statusOf(chat)
    chat.closeInput()
    // Assert
    assert.equal(
      status,
      'This Codex chat has lost Codebook for workspace: its window was closed or reloaded, or its Codebook server was stopped or restarted. This call did not run. Open workspace in VS Code if its window is gone, then start a new Codex chat.',
    )
    assert.equal(await chat.exited, 0)
  },
)
