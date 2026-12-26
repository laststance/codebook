import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import * as claudeMcpBridge from '../claudeMcpBridge'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { loadModule } from './utils/loadModule'

// Value: protects=the learner reading why Codebook cannot name the VS Code window of a Claude Code session (a `claudeCode.claudeProcessWrapper` that does not `exec`, or a host without a usable process listing) and the bridge staying unstarted then; fails_when=the entry starts the bridge, or ends with another line, when the extension host process of the session is not found
test('Claude Code bridge entry refuses with the unknown-window sentence and starts no bridge when the extension host process is not found', async () => {
  // Arrange
  const refusalLines: string[] = []
  const bridgeStarts: Parameters<typeof claudeMcpBridge.runClaudeMcpBridge>[] =
    []
  const parentLookups: number[] = []
  // The entry reads its agent folder from `argv`, the session folder from the environment and its own parent from `ppid`.
  const entryProcess = {
    argv: ['node', 'claudeMcpBridgeEntry.js', '/private/agent'],
    env: { CLAUDE_PROJECT_DIR: '/learner/project' },
    ppid: 4242,
  }
  // Act
  await loadModule<unknown>(
    join(__dirname, '../claudeMcpBridgeEntry.js'),
    {
      // The real sentences stay; only the bridge itself is replaced, and it answers a line of its own, so a wrongly started bridge ends the entry with a line that differs from the expected one.
      './claudeMcpBridge': {
        ...claudeMcpBridge,
        runClaudeMcpBridge: (
          ...startArguments: Parameters<
            typeof claudeMcpBridge.runClaudeMcpBridge
          >
        ) => {
          bridgeStarts.push(startArguments)
          return Promise.resolve('The test bridge was started.')
        },
      },
      // No process of that id has a parent: the lookup answers nothing, as it does without a usable process listing.
      './utils/parentPidOf': {
        parentPidOf: (pid: number) => {
          parentLookups.push(pid)
          return Promise.resolve(undefined)
        },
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
    () => refusalLines.length > 0,
    'the refusal line of the bridge entry',
  )
  // Assert
  assert.deepEqual(refusalLines, [
    'Codebook cannot tell which VS Code window started this Claude Code session: the editor process that owns it was not found. Codebook supports Claude Code from the VS Code extension on macOS and Linux; a claudeProcessWrapper setting hides that process.',
  ])
  assert.deepEqual(bridgeStarts, [])
  assert.deepEqual(parentLookups, [4242])
})

/**
 * Starts the bridge entry for one Claude Code session whose window Codebook does not find, and reads the line it ends with.
 * @param entrypoint - What Claude Code says started the session (`CLAUDE_CODE_ENTRYPOINT`).
 * @returns The refusal line.
 * @example await refusalOfSession('cli') // => 'Codebook works with the Claude Code extension of VS Code, …'
 */
async function refusalOfSession(entrypoint: string): Promise<string> {
  const refusalLines: string[] = []
  await loadModule<unknown>(
    join(__dirname, '../claudeMcpBridgeEntry.js'),
    {
      // The real sentences stay. The bridge stands in for a selection that found no window in time.
      './claudeMcpBridge': {
        ...claudeMcpBridge,
        runClaudeMcpBridge: (
          _agentDir: string,
          projectDir: string,
          _hostPid: number,
          _options: unknown,
          words: claudeMcpBridge.BridgeWords,
        ) => Promise.resolve(words.notRunning(projectDir)),
      },
      './utils/parentPidOf': { parentPidOf: () => Promise.resolve(4711) },
      './utils/exitAfterBridgeRefusal': {
        exitAfterBridgeRefusal: (line: string) => {
          refusalLines.push(line)
        },
      },
    },
    {
      process: {
        argv: ['node', 'claudeMcpBridgeEntry.js', '/private/agent'],
        env: {
          CLAUDE_PROJECT_DIR: '/learner/project',
          CLAUDE_CODE_ENTRYPOINT: entrypoint,
        },
        ppid: 4242,
      },
    },
  )
  await waitUntil(
    () => refusalLines.length > 0,
    'the refusal line of the bridge entry',
  )
  return refusalLines[0]!
}

// Value: protects=a learner who runs `claude` in a terminal, where the entry of the user scope starts Codebook's bridge too: the line says that Codebook answers the VS Code extension's sessions, instead of sending the learner to open a folder and run a setup that are fine; fails_when=a terminal session gets the sentence about its VS Code window, or a session of the extension gets the terminal's; no_claim=that Claude Code sets the variable (read in Claude Code 2.1.358 and its extension) and where it shows the line
test('a Claude Code session in a terminal is told that Codebook works with the VS Code extension', async () => {
  // Act
  const terminal = await refusalOfSession('cli')
  const extension = await refusalOfSession('claude-vscode')

  // Assert
  assert.equal(
    terminal,
    'Codebook works with the Claude Code extension of VS Code, and this Claude Code session runs in a terminal. Open the project in VS Code and ask in a session of the extension there.',
  )
  assert.equal(
    extension,
    'Codebook is not running for /learner/project in this VS Code window. Open this folder in VS Code with Codebook enabled, run Codebook: Set Up AI Chat, then start a new Claude Code session.',
  )
})
