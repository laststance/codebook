import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { EditorHost } from '../utils/editorHost'
import { setEditorHostContext } from '../utils/setEditorHostContext'

/** Runs the helper for one editor and answers every call it made to the editor's commands, once the call it schedules has run. */
async function commandsCalledFor(host: EditorHost): Promise<unknown[][]> {
  const calls: unknown[][] = []
  const editor = {
    commands: {
      executeCommand: async (...args: unknown[]): Promise<void> => {
        calls.push(args)
      },
    },
  }
  setEditorHostContext(editor as never, host)
  await Promise.resolve()
  await Promise.resolve()
  return calls
}

// Value: protects=the Command Palette listing Codebook: Remove Antigravity Setup and Codebook: Remove Devin Desktop Setup only in the editor each runs in, and neither in VS Code or Cursor; fails_when=Antigravity does not turn its key on (its removal command is then hidden from the learner), or another editor turns one on; no_claim=that the palette hides the command (the editor reads the key; the native check opens the palette)
test("only Devin Desktop and Antigravity turn on their own removal command's context key", async () => {
  // Arrange / Act
  const calls = {
    antigravity: await commandsCalledFor('antigravity'),
    devin: await commandsCalledFor('devin'),
    vscode: await commandsCalledFor('vscode'),
    cursor: await commandsCalledFor('cursor'),
  }
  // Assert
  assert.deepEqual(calls, {
    antigravity: [['setContext', 'codebook.isAntigravity', true]],
    devin: [['setContext', 'codebook.isDevinDesktop', true]],
    vscode: [],
    cursor: [],
  })
})
