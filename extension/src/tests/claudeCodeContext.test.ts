import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type * as ExtensionModule from '../extension'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

/** The `setContext` calls a window made for Codebook's keys, as `[key, value]` pairs in order. */
type ContextCalls = Array<[string, unknown]>

/**
 * Activates the extension against a minimal editor and reports the context keys it set.
 * @param appName - The editor's application name (`vscode.env.appName`).
 * @param context - The test context; its cleanup deactivates the extension and removes the storage folder.
 * @param isInstalledAtStart - Whether the Claude Code extension is installed when the activation runs.
 * @returns The context calls so far, a switch that installs or removes the Claude Code extension and tells the editor, and a wait for the calls the activation started.
 * @example const window = await activateIn('Visual Studio Code', t)
 */
async function activateIn(
  appName: string,
  context: { after: (callback: () => Promise<void>) => void },
  isInstalledAtStart = false,
) {
  const createdFolder = await mkdtemp(
    join(tmpdir(), 'codebook-claude-context-'),
  )
  let boundary: typeof ExtensionModule | undefined
  // Registered right after the folder exists: a failing load, a failing activation or a failing deactivation still ends in the folder's removal.
  context.after(async () => {
    try {
      await boundary?.deactivate()
    } finally {
      await removeTestFolder(createdFolder)
    }
  })
  const root = await realpath(createdFolder)
  const calls: ContextCalls = []
  const changeListeners: Array<() => void> = []
  let isClaudeCodeInstalled = isInstalledAtStart
  boundary = await loadModule<typeof ExtensionModule>(
    resolve(__dirname, '../extension.js'),
    {
      vscode: {
        env: { appName },
        Uri: { file: (fsPath: string) => ({ fsPath }) },
        commands: {
          registerCommand: () => ({ dispose(): void {} }),
          executeCommand: async (name: string, key: string, value: unknown) => {
            if (name === 'setContext') calls.push([key, value])
          },
        },
        extensions: {
          getExtension: (id: string) =>
            id === 'anthropic.claude-code' && isClaudeCodeInstalled
              ? { extensionPath: '/claude-code' }
              : undefined,
          onDidChange: (listener: () => void) => {
            changeListeners.push(listener)
            return { dispose(): void {} }
          },
        },
        window: { showErrorMessage: async () => undefined },
        workspace: {
          getConfiguration: () => ({ get: () => '.codebook/wiki' }),
          onDidChangeWorkspaceFolders: () => ({ dispose(): void {} }),
        },
      },
      './environment': { requireWorkspace: () => root },
      './repositoryReader': {
        RepositoryReader: class {
          async dispose(): Promise<void> {}
        },
      },
      './studyWorkspace': {
        StudyWorkspace: class {
          async dispose(): Promise<void> {}
        },
      },
    },
  )
  boundary.activate({
    extensionPath: resolve(__dirname, '../..'),
    globalStorageUri: { fsPath: root },
    subscriptions: [],
    workspaceState: { get: () => undefined, update: async () => {} },
  })
  const settle = (): Promise<void> => new Promise((done) => setImmediate(done))
  await settle()
  return {
    calls,
    settle,
    setInstalled: async (installed: boolean): Promise<void> => {
      isClaudeCodeInstalled = installed
      for (const listener of changeListeners) listener()
      await settle()
    },
  }
}

// Value: protects=the Claude Code removal command showing in the palette of a VS Code window that has the Claude Code extension and going away when it is uninstalled; fails_when=the key is never set, stays true after the uninstall, or is set again for an unchanged answer
test('a VS Code window sets codebook.hasClaudeCode when the Claude Code extension is installed and clears it when it is removed', async (context) => {
  // Arrange
  const window = await activateIn('Visual Studio Code', context, true)
  // Act
  await window.setInstalled(true)
  await window.setInstalled(false)
  // Assert
  assert.deepEqual(window.calls, [
    ['codebook.hasClaudeCode', true],
    ['codebook.hasClaudeCode', false],
  ])
})

// Value: protects=Cursor and Devin Desktop never showing a Claude Code command: their windows set no key even with the extension installed, because Cursor Agent and Devin Local are their standard chats; fails_when=a Cursor window sets the key
test('a Cursor window sets no Claude Code key although the extension is installed', async (context) => {
  // Arrange
  const window = await activateIn('Cursor', context, true)
  // Act
  await window.setInstalled(true)
  // Assert
  assert.deepEqual(window.calls, [])
})

// Value: protects=a VS Code window without the Claude Code extension keeping the key unset, which the palette reads as false, and leaving every other window's commands untouched; fails_when=the activation sets a key nothing needs
test('a VS Code window without the Claude Code extension sets no key', async (context) => {
  // Arrange
  const window = await activateIn('Visual Studio Code', context)
  // Act
  await window.setInstalled(false)
  // Assert
  assert.deepEqual(window.calls, [])
})

// Value: protects=the Command Palette listing Codebook: Remove Managed Claude Code Setup only while the window's Claude Code key is on; fails_when=the manifest drops the command, drops the `when` (every editor then lists a command that refuses to run there) or names another key than the one the window sets above; no_claim=that the editor hides the entry (a native check opens the palette)
test('the manifest lists Remove Managed Claude Code Setup in the Command Palette only while codebook.hasClaudeCode is on', async () => {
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
    (entry) => entry.command === 'codebook.removeManagedClaudeSetup',
  )
  const listed = manifest.contributes.menus.commandPalette.filter(
    (entry) => entry.command === 'codebook.removeManagedClaudeSetup',
  )
  // Assert
  assert.deepEqual(declared, [
    {
      command: 'codebook.removeManagedClaudeSetup',
      title: 'Codebook: Remove Managed Claude Code Setup',
    },
  ])
  assert.deepEqual(listed, [
    {
      command: 'codebook.removeManagedClaudeSetup',
      when: 'codebook.hasClaudeCode',
    },
  ])
})
