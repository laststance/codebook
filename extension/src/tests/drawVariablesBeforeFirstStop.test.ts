import assert from 'node:assert/strict'
import { test } from 'node:test'

import type * as vscode from 'vscode'

import { drawVariablesBeforeFirstStop } from '../drawVariablesBeforeFirstStop'

/**
 * An editor window whose debug sessions a test starts, and whose commands it reads.
 * @param openDebug - The learner's setting `debug.openDebug`.
 * @returns `startSession`, and the commands with their arguments, in order.
 * @example const { startSession, commands } = windowWith('openOnDebugBreak')
 */
function windowWith(openDebug: string) {
  const commands: unknown[][] = []
  let listener: ((session: { name: string }) => void) | undefined
  drawVariablesBeforeFirstStop({
    debug: {
      onDidStartDebugSession: (listen: typeof listener) => {
        listener = listen
        return { dispose: () => (listener = undefined) }
      },
    },
    workspace: { getConfiguration: () => ({ get: () => openDebug }) },
    commands: {
      executeCommand: async (...command: unknown[]) => {
        commands.push(command)
      },
    },
    // The stand-in has the members the module asks for; the editor's are far more.
  } as unknown as typeof vscode)
  return {
    commands,
    startSession: (name: string): void => listener?.({ name }),
  }
}

// Value: protects=a learner whose first run of a window pauses with the Explorer in front: the values of that first stop stand open; fails_when=Variables is drawn only by the stop, or drawing it takes the keyboard; no_claim=what the editor draws (a native check)
test('the first run of a window has Variables drawn before its first stop, without the keyboard', () => {
  // Arrange
  const { startSession, commands } = windowWith('openOnDebugBreak')

  // Act
  startSession('codebook php test 1e75d823')

  // Assert
  assert.deepEqual(commands, [
    ['workbench.debug.action.focusVariablesView', { preserveFocus: true }],
  ])
})

// Value: protects=a learner who went back to the Explorer after the first run; fails_when=every run changes the side bar before it pauses; no_claim=the stop itself, at which the editor brings Run and Debug forward
test('a later run leaves the side bar to the editor', () => {
  // Arrange
  const { startSession, commands } = windowWith('openOnDebugBreak')
  startSession('codebook node server 0a733d1a')
  commands.length = 0

  // Act
  startSession('codebook node server bf623873')

  // Assert
  assert.deepEqual(commands, [])
})

// Value: protects=the learner's own debugging, an open replay, and a learner who keeps Run and Debug closed; fails_when=their side bar changes; no_claim=none
test('a session of the learner, a replay and the setting neverOpen change no side bar', () => {
  // Arrange
  const usual = windowWith('openOnDebugBreak')
  const closed = windowWith('neverOpen')

  // Act
  usual.startSession('Next.js: debug server-side')
  usual.startSession('Codebook · Recorded learning')
  closed.startSession('codebook php test 1e75d823')

  // Assert
  assert.deepEqual(usual.commands, [])
  assert.deepEqual(closed.commands, [])
})
