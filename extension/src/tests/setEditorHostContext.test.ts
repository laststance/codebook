import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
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

// Value: protects=the Command Palette listing Codebook: Remove Antigravity Setup only while the Antigravity window's context key is on: the manifest declares the command with its title and gates its palette entry by the key that window turns on; fails_when=the manifest drops the command (the learner cannot remove the skill), drops the `when` (every editor then lists a command that refuses to run there) or names another key than the one the window sets; no_claim=that the editor hides the entry (the native check opens the palette); why_new=no existing test read the commandPalette gating of this new command; seam=none
test('the manifest lists Remove Antigravity Setup in the Command Palette only while codebook.isAntigravity is on', async () => {
  // Arrange
  const manifest: {
    contributes: {
      commands: Array<{ command: string; title: string }>
      menus: { commandPalette: Array<{ command: string; when?: string }> }
    }
  } = JSON.parse(
    await readFile(resolve(__dirname, '../../package.json'), 'utf8'),
  )
  // Act
  const declared = manifest.contributes.commands.filter(
    (entry) => entry.command === 'codebook.removeManagedAntigravitySetup',
  )
  const listed = manifest.contributes.menus.commandPalette.filter(
    (entry) => entry.command === 'codebook.removeManagedAntigravitySetup',
  )
  // Assert
  assert.deepEqual(declared, [
    {
      command: 'codebook.removeManagedAntigravitySetup',
      title: 'Codebook: Remove Antigravity Setup',
    },
  ])
  assert.deepEqual(listed, [
    {
      command: 'codebook.removeManagedAntigravitySetup',
      when: 'codebook.isAntigravity',
    },
  ])
})
