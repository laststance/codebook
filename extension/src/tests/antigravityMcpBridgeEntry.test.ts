import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import * as claudeMcpBridge from '../claudeMcpBridge'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { loadModule } from './utils/loadModule'

/**
 * Loads the bridge entry as a process that was started with the given arguments and environment, whose bridge is a recorder, and waits until the entry started it or refused.
 * @param entryProcess - The `argv`, `env`, `cwd()` and `ppid` the entry reads.
 * @param parentOfParent - What the lookup of the entry's grandparent, the extension host, answers; `undefined` is a host that was not found.
 * @returns The bridge's start arguments and the refusal lines.
 * @example const { bridgeStarts } = await runEntry({ argv: ['node', 'entry.js', '/agent', 'antigravity'], env: {}, cwd: () => '/repo', ppid: 7 }, 4711)
 */
async function runEntry(
  entryProcess: {
    argv: string[]
    env: Record<string, string>
    cwd: () => string
    ppid: number
  },
  parentOfParent: number | undefined,
) {
  const refusalLines: string[] = []
  const bridgeStarts: Parameters<typeof claudeMcpBridge.runClaudeMcpBridge>[] =
    []
  await loadModule<unknown>(
    join(__dirname, '../claudeMcpBridgeEntry.js'),
    {
      './claudeMcpBridge': {
        ...claudeMcpBridge,
        runClaudeMcpBridge: (
          ...startArguments: Parameters<
            typeof claudeMcpBridge.runClaudeMcpBridge
          >
        ) => {
          bridgeStarts.push(startArguments)
          return Promise.resolve(undefined)
        },
      },
      './utils/parentPidOf': {
        parentPidOf: () => Promise.resolve(parentOfParent),
      },
      './utils/exitAfterBridgeRefusal': {
        exitAfterBridgeRefusal: (line: string) => {
          refusalLines.push(line)
        },
      },
    },
    { process: entryProcess },
  )
  await waitUntil(
    () => refusalLines.length > 0 || bridgeStarts.length > 0,
    'the bridge entry to start the bridge or to refuse',
  )
  return { bridgeStarts, refusalLines }
}

// Value: protects=an Antigravity window being named by the working folder of its own server process and by the extension host above `agy`, not by a Claude Code project folder an Antigravity launched from a Claude Code terminal may carry in its environment, with Antigravity's own words for the three refusals; fails_when=the entry passes the Claude project variable, or the Claude words, or another host pid to the bridge when the entry's second argument is `antigravity`; no_claim=a real process chain (the end-to-end bridge test runs one)
test('the entry started with the antigravity argument names its window by its working folder and passes Antigravity words', async () => {
  // Arrange
  const entryProcess = {
    argv: ['node', 'claudeMcpBridgeEntry.js', '/private/agent', 'antigravity'],
    env: { CLAUDE_PROJECT_DIR: '/another/window/project' },
    cwd: () => '/the/window/folder',
    ppid: 4242,
  }
  // Act
  const { bridgeStarts } = await runEntry(entryProcess, 4711)
  // Assert
  assert.equal(bridgeStarts.length, 1)
  const [agentDir, projectDir, hostPid, , words] = bridgeStarts[0]!
  assert.deepEqual(
    { agentDir, projectDir, hostPid },
    {
      agentDir: '/private/agent',
      projectDir: '/the/window/folder',
      hostPid: 4711,
    },
  )
  assert.equal(
    words?.connectFailed,
    'Codebook Antigravity bridge could not connect; nothing ran. Run Codebook: Set Up AI Chat in this Antigravity window, reload the window, then ask again.',
  )
})

// Value: protects=the Claude Code bridge keeping the project folder Claude Code exports and its own words when the entry has no second argument, so the shared bridge file never changes what a VS Code learner reads or which window it picks; fails_when=a start without the Antigravity argument takes the working folder over the Claude variable or passes Antigravity's words; no_claim=the Claude Code bridge's other behavior
test('the entry started without an argument keeps the Claude project folder and the Claude Code words', async () => {
  // Arrange
  const entryProcess = {
    argv: ['node', 'claudeMcpBridgeEntry.js', '/private/agent'],
    env: { CLAUDE_PROJECT_DIR: '/learner/project' },
    cwd: () => '/the/working/folder',
    ppid: 4242,
  }
  // Act
  const { bridgeStarts } = await runEntry(entryProcess, 4711)
  // Assert
  assert.equal(bridgeStarts.length, 1)
  const [, projectDir, , , words] = bridgeStarts[0]!
  assert.equal(projectDir, '/learner/project')
  assert.equal(
    words?.connectFailed,
    'Codebook Claude Code bridge could not connect. Run Codebook: Set Up AI Chat in this VS Code window, then start a new Claude Code session.',
  )
  // The lost-window sentences are Antigravity's alone: the Claude Code extension's agent keeps the transport's own failure.
  assert.equal(words?.lostWindow, undefined)
})

// Value: protects=the one line an Antigravity server prints when the editor process above `agy` is not found (no process listing, as on Windows): what failed, that nothing ran, and where the bridge is supported, in Antigravity's words; fails_when=the line names VS Code or Claude Code, or the bridge starts without a window to name; no_claim=that Antigravity shows the line (it showed none in experiment E1)
test('the entry started with the antigravity argument refuses with the Antigravity unknown-window line and starts no bridge', async () => {
  // Arrange
  const entryProcess = {
    argv: ['node', 'claudeMcpBridgeEntry.js', '/private/agent', 'antigravity'],
    env: {},
    cwd: () => '/the/window/folder',
    ppid: 4242,
  }
  // Act
  const { bridgeStarts, refusalLines } = await runEntry(entryProcess, undefined)
  // Assert
  assert.deepEqual(refusalLines, [
    'Codebook cannot tell which Antigravity window started this server: the editor process that owns it was not found; nothing ran. Codebook supports Antigravity on macOS and Linux.',
  ])
  assert.deepEqual(bridgeStarts, [])
})
