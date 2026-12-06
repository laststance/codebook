import assert from 'node:assert/strict'
import { test } from 'node:test'

import { editorHost } from '../utils/editorHost'

// Value: protects=Antigravity IDE is told apart from VS Code by the URI scheme the live editor reported (`antigravity-ide`, measured in Issue 412's experiment E1), so its window gets Antigravity's setup and never the Copilot one; fails_when=an Antigravity IDE window resolves to `vscode` (its Set Up AI Chat then ends with the Copilot sentence and registers a provider the Agent panel never uses); no_claim=a real Antigravity window (the values are the ones E1 read from one); the editor's own `vscode.env` is a plain object here
test('an editor whose URI scheme is antigravity-ide is Antigravity', () => {
  // Arrange
  const env = { appName: 'Antigravity IDE', uriScheme: 'antigravity-ide' }
  // Act
  const host = editorHost(env)
  // Assert
  assert.equal(host, 'antigravity')
})

// Value: protects=Cursor is still recognized by its application name, as it always was, so its setup, bridge and layout rules keep applying; fails_when=Cursor resolves to another editor after the resolver replaced the inline name check; no_claim=a real Cursor window
test('an editor whose application name contains cursor is Cursor, in any letter case', () => {
  // Arrange
  const env = { appName: 'Cursor', uriScheme: 'cursor' }
  const upperCaseEnv = { appName: 'CURSOR', uriScheme: 'cursor' }
  const lowerCaseEnv = { appName: 'cursor', uriScheme: 'cursor' }
  // Act
  const hosts = [env, upperCaseEnv, lowerCaseEnv].map((editor) =>
    editorHost(editor),
  )
  // Assert
  assert.deepEqual(hosts, ['cursor', 'cursor', 'cursor'])
})

// Value: protects=Devin Desktop is still recognized by its `devin` URI scheme, so its own setup, removal and bridge apply; fails_when=Devin Desktop resolves to VS Code or Antigravity; no_claim=a real Devin Desktop window
test('an editor whose URI scheme is devin is Devin Desktop', () => {
  // Arrange
  const env = { appName: 'Devin', uriScheme: 'devin' }
  // Act
  const host = editorHost(env)
  // Assert
  assert.equal(host, 'devin')
})

// Value: protects=VS Code keeps being the default for every editor Codebook has no row for (VS Code, a fork, a test's stand-in editor with no `env`), so no setup of the other three runs there; fails_when=an unknown editor or a missing `env` resolves to one of the other three editors; no_claim=that every fork works
test('VS Code, an unknown editor and an editor without env are VS Code', () => {
  // Arrange
  const visualStudioCode = {
    appName: 'Visual Studio Code',
    uriScheme: 'vscode',
  }
  const unknownFork = { appName: 'VSCodium', uriScheme: 'vscodium' }
  // Act
  const hosts = [
    editorHost(visualStudioCode),
    editorHost(unknownFork),
    editorHost({}),
    editorHost(undefined),
  ]
  // Assert
  assert.deepEqual(hosts, ['vscode', 'vscode', 'vscode', 'vscode'])
})
