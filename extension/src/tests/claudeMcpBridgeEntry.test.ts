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
