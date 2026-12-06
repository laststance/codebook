import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { runClaudeMcpBridge } from '../claudeMcpBridge'
import { CLAUDE_SETUP_CHECK_ENV } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startServer } from '../server'
import { parentPidOf } from '../utils/parentPidOf'

import { createHarness } from './helpers'
import {
  createFolders,
  IDS,
  writeDescriptor,
} from './utils/devinMcpBridgeHarness'

const POSIX_ONLY = { skip: process.platform === 'win32' }

/** The middle process of the chain: it starts the bridge with the pipes it was given, as `claude` starts an MCP server, and ends when the bridge ends. */
const STAND_IN_FOR_CLAUDE = `require('node:child_process')
  .spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit' })
  .on('exit', (code) => process.exit(code ?? 1))`

/** The fields a VS Code window's descriptor lacks next to a Devin Desktop one: it carries no Devin chat mark. */
const NO_DEVIN_MARK = { devinChat: false, devinSetupInstallation: undefined }

// Value: protects=a Claude Code session reaching the Codebook tools of the VS Code window that started it: the bridge names the window by its project folder and the extension host above its parent, connects, and answers tools/list; fails_when=the bridge refuses, picks no window, or answers without the codebook tools; no_claim=Claude Code itself (a middle process stands in for it, and the test process for the extension host)
test(
  'the Claude Code bridge connects to the instance of its own window and lists the Codebook tools',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const harness = await createHarness(),
      endpoint = await startServer(harness.service),
      { agentDir } = await createFolders(context)
    context.after(async () => {
      await endpoint.close()
      await harness.close()
    })
    // The chain of a real session: this process stands in for the extension host and owns the descriptor; a middle process stands in for `claude` and starts the bridge, which inherits the test's pipes.
    await writeDescriptor(agentDir, 1, harness.directory, process.pid, {
      ...endpoint.descriptor,
      instanceId: IDS[1],
      ...NO_DEVIN_MARK,
    })
    const child = spawn(
      process.execPath,
      [
        '-e',
        STAND_IN_FOR_CLAUDE,
        join(__dirname, '../claudeMcpBridgeEntry.js'),
        agentDir,
      ],
      {
        cwd: join(harness.directory, '..'),
        env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: harness.directory },
        timeout: 30_000,
        killSignal: 'SIGKILL',
      },
    )
    context.after(() => {
      child.kill('SIGKILL')
    })
    let stdout = '',
      stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    const exited = new Promise<number | null>((done) =>
      child.once('exit', (code) => done(code)),
    )
    const answerTo = async (id: number): Promise<{ result?: unknown }> => {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        // Only lines that ended with a line break are whole: the last piece may be half of one.
        for (const line of stdout.split('\n').slice(0, -1))
          if (line.includes(`"id":${id},`) || line.includes(`"id":${id}}`))
            return JSON.parse(line) as { result?: unknown }
        await new Promise((done) => setTimeout(done, 100))
      }
      throw new Error(
        `No answer to request ${id}. stdout: ${stdout} stderr: ${stderr}`,
      )
    }
    // Act
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'claude-bridge-test', version: '1.0' },
        },
      })}\n`,
    )
    await answerTo(1)
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    )
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`,
    )
    const listed = await answerTo(2)
    child.stdin.end()
    const code = await exited
    // Assert
    const names = (
      listed.result as { tools: Array<{ name: string }> }
    ).tools.map((tool) => tool.name)
    assert.ok(names.includes('codebook_status'))
    assert.ok(names.includes('codebook_presentation'))
    assert.equal(code, 0)
  },
)

// Value: protects=the line a serving Claude Code bridge writes to its stderr, which every release had and which names the window's folder by its full path, unchanged by the Antigravity words that shorten it for Antigravity; fails_when=a bridge started without the Antigravity argument names the folder by its last segment or words the line otherwise; no_claim=where Claude Code shows a serving server's stderr
test(
  'the serving Claude Code bridge names its folder by its full path on stderr',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const harness = await createHarness(),
      endpoint = await startServer(harness.service),
      { agentDir } = await createFolders(context)
    context.after(async () => {
      await endpoint.close()
      await harness.close()
    })
    await writeDescriptor(agentDir, 1, harness.directory, process.pid, {
      ...endpoint.descriptor,
      instanceId: IDS[1],
      ...NO_DEVIN_MARK,
    })
    const child = spawn(
      process.execPath,
      [
        '-e',
        STAND_IN_FOR_CLAUDE,
        join(__dirname, '../claudeMcpBridgeEntry.js'),
        agentDir,
      ],
      {
        cwd: join(harness.directory, '..'),
        env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: harness.directory },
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
      `Codebook bridge: instance ${IDS[1]}, workspace ${harness.directory}\n`,
    )
  },
)

// Value: protects=`claude mcp get`, which starts the entry's server as a health check: the bridge ends at once with a fixed line instead of waiting 15 seconds for a window, so Codebook's setup never waits 30 seconds on its own question, for ANY value of the check variable, the empty string included (the launcher ends the same way); fails_when=the bridge waits, connects, exits with another code, or takes an empty value for an unset variable
test(
  'the Claude Code bridge ends at once when Codebook only checks its own setup, with any value of the variable',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const { agentDir } = await createFolders(context)
    const runWithValue = (value: string) =>
      new Promise<{ code: number | null; stderr: string }>((done) => {
        const child = spawn(
          process.execPath,
          [join(__dirname, '../claudeMcpBridgeEntry.js'), agentDir],
          {
            env: { PATH: process.env.PATH, [CLAUDE_SETUP_CHECK_ENV]: value },
            timeout: 15_000,
            killSignal: 'SIGKILL',
          },
        )
        let stderr = ''
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8')
        })
        // Waits for close, not exit: the last chunk of stderr can arrive after exit.
        child.once('close', (code) => done({ code, stderr }))
      })
    // Act
    const withValue = await runWithValue('1')
    const withEmptyValue = await runWithValue('')
    // Assert
    assert.equal(withValue.code, 1)
    assert.match(
      withValue.stderr,
      /this start is Codebook checking its own setup, not a chat session/,
    )
    assert.equal(withEmptyValue.code, 1)
    assert.match(
      withEmptyValue.stderr,
      /this start is Codebook checking its own setup, not a chat session/,
    )
  },
)

// Value: protects=a Claude Code session never reaching the Codebook of another VS Code window that has the same folder open: the descriptor is live and names this folder, and only its extension host differs; fails_when=the bridge drops the extension-host check and connects to that window; no_claim=a window that starts a moment later (the selection waits for it, which the Devin selection tests cover)
test('the Claude Code bridge refuses a live descriptor of the same folder under another extension host', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  // The descriptor's owner is this test process, so the liveness check passes and only the extension host differs.
  await writeDescriptor(agentDir, 1, workspace, process.pid, NO_DEVIN_MARK)
  // Act
  const refusal = await runClaudeMcpBridge(agentDir, workspace, process.ppid, {
    timeoutMs: 600,
    intervalMs: 50,
  })
  // Assert
  assert.equal(
    refusal,
    `Codebook is not running for ${workspace} in this VS Code window. Open this folder in VS Code with Codebook enabled, run Codebook: Set Up AI Chat, then start a new Claude Code session.`,
  )
})

// Value: protects=a Claude Code session never reaching the Codebook that this extension host runs for another folder: the descriptor is live and of this extension host, and only its folder differs; fails_when=the bridge drops the folder check and connects to the other folder's instance
test('the Claude Code bridge refuses a live descriptor of this extension host for another folder', async (context) => {
  // Arrange
  const { agentDir, workspace, otherWorkspace } = await createFolders(context)
  await writeDescriptor(agentDir, 1, otherWorkspace, process.pid, NO_DEVIN_MARK)
  // Act
  const refusal = await runClaudeMcpBridge(agentDir, workspace, process.pid, {
    timeoutMs: 600,
    intervalMs: 50,
  })
  // Assert
  assert.equal(
    refusal,
    `Codebook is not running for ${workspace} in this VS Code window. Open this folder in VS Code with Codebook enabled, run Codebook: Set Up AI Chat, then start a new Claude Code session.`,
  )
})

// Value: protects=the learner reading one fixed sentence, never a descriptor's contents, when the window's instance is found but does not answer; fails_when=the bridge connects, throws, or puts the endpoint or token in the sentence
test('the Claude Code bridge answers a window whose instance does not answer with the fixed connection sentence', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  const hostPid = process.pid
  // Port 1 refuses every connection.
  await writeDescriptor(agentDir, 1, workspace, hostPid, {
    url: 'http://127.0.0.1:1/mcp',
    ...NO_DEVIN_MARK,
  })
  // Act
  const refusal = await runClaudeMcpBridge(agentDir, workspace, hostPid, {
    timeoutMs: 2_000,
    intervalMs: 50,
  })
  // Assert
  assert.equal(
    refusal,
    'Codebook Claude Code bridge could not connect. Run Codebook: Set Up AI Chat in this VS Code window, then start a new Claude Code session.',
  )
  assert.ok(!String(refusal).includes('fake-test-value'))
})

// Value: protects=the bridge naming its window from the process tree on macOS and Linux: the parent of a live process is found by the process listing, and a process that does not exist gets no answer; fails_when=the listing is read wrongly (a flag, a path, the output) or a process that does not exist returns a number; no_claim=Windows (the next test), the Linux record (the tests after it)
test(
  'the parent process of a live process is read from the process listing and an unknown process has none',
  POSIX_ONLY,
  async () => {
    // Arrange / Act
    const parent = await parentPidOf(process.pid, 'darwin')
    const unknown = await parentPidOf(2_147_483_000, 'darwin')
    // Assert
    assert.equal(parent, process.ppid)
    assert.equal(unknown, undefined)
  },
)

// Value: protects=a Windows host never running the POSIX listing, so the bridge refuses with its sentence there; fails_when=a Windows host runs the POSIX command or answers a number; why_new=the listing test above cannot run on native Windows, and this refusal must run on every OS
test('the parent process is absent on Windows on every operating system', async () => {
  // Arrange / Act
  const onWindows = await parentPidOf(process.pid, 'win32')
  // Assert
  assert.equal(onWindows, undefined)
})

// Value: protects=the bridge naming its window on a Linux host that has no usable ps (a slim or Alpine container): the parent comes from the kernel's record, counted from the last closing parenthesis because the command name may hold spaces and parentheses; fails_when=the record is read from its start, so a name like "a b) c" shifts the fields, or the record is not read at all; seam=a folder of record files stands in for /proc
test('the parent process on Linux is read from the kernel record when the command name holds spaces and parentheses', async (context) => {
  // Arrange
  const { workspace: processFolder } = await createFolders(context)
  await mkdir(join(processFolder, '1234'))
  await writeFile(
    join(processFolder, '1234', 'stat'),
    '1234 (a b) c) S 77 1234 1234 0 -1 4194560\n',
  )
  // Act
  const parent = await parentPidOf(1234, 'linux', processFolder)
  // Assert
  assert.equal(parent, 77)
})

// Value: protects=the bridge still naming its window on a Linux host whose record cannot be read (a mount that hides /proc), by asking ps; fails_when=an unreadable record ends the lookup with no answer instead of the listing; seam=an empty folder stands in for /proc, so only ps can know the parent of this test process
test(
  'the parent process on Linux falls back to the process listing when the kernel record cannot be read',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { workspace: emptyProcessFolder } = await createFolders(context)
    // Act
    const parent = await parentPidOf(process.pid, 'linux', emptyProcessFolder)
    // Assert
    assert.equal(parent, process.ppid)
  },
)

// Value: protects=a malformed kernel record giving no parent and no crash, so the bridge refuses with its sentence; fails_when=a record with no closing parenthesis, or with no number after the state, throws or returns a number, or sends the lookup on to ps (which would answer for this live process); seam=a folder of record files stands in for /proc
test('the parent process on Linux is absent when the kernel record is malformed', async (context) => {
  // Arrange
  const { workspace: processFolder } = await createFolders(context)
  await mkdir(join(processFolder, String(process.pid)))
  const recordPath = join(processFolder, String(process.pid), 'stat')
  // Act
  await writeFile(recordPath, `${process.pid} node S 77 1234`)
  const withoutParenthesis = await parentPidOf(
    process.pid,
    'linux',
    processFolder,
  )
  await writeFile(recordPath, `${process.pid} (node) S seventy-seven 1234`)
  const withoutNumber = await parentPidOf(process.pid, 'linux', processFolder)
  await writeFile(recordPath, '')
  const empty = await parentPidOf(process.pid, 'linux', processFolder)
  // Assert
  assert.equal(withoutParenthesis, undefined)
  assert.equal(withoutNumber, undefined)
  assert.equal(empty, undefined)
})

// Value: protects=without CLAUDE_PROJECT_DIR the entry names its window by its working folder and connects; without the agent folder it refuses at once with its line; fails_when=the working-folder fallback is dropped (the session waits 15 s, then fails) or the refusal line changes; why_new=the tests above set CLAUDE_PROJECT_DIR and pass the agent folder; seam=none; no_claim=the not-running sentence (it needs a bridge that waits out 15 s)
test(
  'the Claude Code bridge names its window by its working folder without a project folder variable and refuses to start without the agent folder',
  { ...POSIX_ONLY, timeout: 40_000 },
  async (context) => {
    // Arrange
    const harness = await createHarness(),
      endpoint = await startServer(harness.service),
      { agentDir } = await createFolders(context)
    context.after(async () => {
      await endpoint.close()
      await harness.close()
    })
    await writeDescriptor(agentDir, 1, harness.directory, process.pid, {
      ...endpoint.descriptor,
      instanceId: IDS[1],
      ...NO_DEVIN_MARK,
    })
    // Act
    // No agent folder: the entry ends at once, before it looks for any window.
    const withoutAgentFolder = await new Promise<{
      code: number | null
      stderr: string
    }>((done) => {
      const child = spawn(
        process.execPath,
        [join(__dirname, '../claudeMcpBridgeEntry.js')],
        {
          env: { PATH: process.env.PATH },
          timeout: 15_000,
          killSignal: 'SIGKILL',
        },
      )
      let stderr = ''
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      // Waits for close, not exit: the last chunk of stderr can arrive after exit.
      child.once('close', (code) => done({ code, stderr }))
    })
    // No CLAUDE_PROJECT_DIR: the working folder of the session is the window's folder.
    const child = spawn(
      process.execPath,
      [
        '-e',
        STAND_IN_FOR_CLAUDE,
        join(__dirname, '../claudeMcpBridgeEntry.js'),
        agentDir,
      ],
      {
        cwd: harness.directory,
        env: { PATH: process.env.PATH },
        timeout: 30_000,
        killSignal: 'SIGKILL',
      },
    )
    context.after(() => {
      child.kill('SIGKILL')
    })
    let stdout = '',
      stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    const exited = new Promise<number | null>((done) =>
      child.once('close', (code) => done(code)),
    )
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'claude-bridge-test', version: '1.0' },
        },
      })}\n`,
    )
    // Only lines that ended with a line break are whole: the last piece may be half of one.
    const answer = await waitUntil(
      () =>
        stdout
          .split('\n')
          .slice(0, -1)
          .find((line) => line.includes('"id":1,') || line.includes('"id":1}')),
      'the answer to initialize',
      30_000,
    ).catch((error: Error) => {
      throw new Error(`${error.message}. stdout: ${stdout} stderr: ${stderr}`)
    })
    child.stdin.end()
    const code = await exited
    // Assert
    assert.equal(
      withoutAgentFolder.stderr,
      'Codebook Claude Code bridge requires the agent folder of this Codebook installation.\n',
    )
    assert.equal(withoutAgentFolder.code, 1)
    assert.match(answer, /"result":/)
    assert.equal(code, 0)
  },
)
