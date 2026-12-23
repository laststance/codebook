import assert from 'node:assert/strict'
import { test } from 'node:test'

import { shouldRegisterMcpProvider } from '../utils/shouldRegisterMcpProvider'

/** What the editor API of VS Code 1.107 or later holds for the provider: Antigravity IDE 2.10.0 holds the provider, its events, the HTTP definition and `Uri` too (measured in Issue 412's experiment E1). */
const fullApi = {
  lm: { registerMcpServerDefinitionProvider: () => ({ dispose(): void {} }) },
  EventEmitter: class {},
  McpHttpServerDefinition: class {},
  McpStdioServerDefinition: class {},
  Uri: {},
}

// Value: protects=the Copilot Chat route keeps its MCP provider in VS Code and Devin Desktop; fails_when=the gating stops registering the `laststance.codebook.currentWorkspace` provider where Copilot Chat reads it; no_claim=that the editor then lists the server (the provider's own tests and the native check do)
test('VS Code and Devin Desktop register the MCP provider when the editor API has it', () => {
  // Arrange / Act
  const registered = [
    shouldRegisterMcpProvider('vscode', fullApi),
    shouldRegisterMcpProvider('devin', fullApi),
  ]
  // Assert
  assert.deepEqual(registered, [true, true])
})

// Value: protects=Antigravity's Agent panel never sees a Codebook provider it does not use: the editor calls the provider once and starts no server (measured in Issue 412's experiment E1), so registering it only adds a server the agent cannot call; fails_when=an Antigravity window registers `registerMcpServerDefinitionProvider`; no_claim=that the Agent panel reaches Codebook another way (the stdio entry in `mcp_config.json` does, tested with the connection)
test('Antigravity never registers the MCP provider although its editor API has it', () => {
  // Arrange / Act
  const isRegistered = shouldRegisterMcpProvider('antigravity', fullApi)
  // Assert
  assert.equal(isRegistered, false)
})

// Value: protects=Cursor keeps its own stdio registration (`vscode.cursor.mcp`) and gets no Copilot provider, as before; fails_when=a Cursor window registers the Copilot provider; no_claim=Cursor's own registration
test('Cursor registers no MCP provider', () => {
  // Arrange / Act
  const isRegistered = shouldRegisterMcpProvider('cursor', fullApi)
  // Assert
  assert.equal(isRegistered, false)
})

// Value: protects=an older editor without the provider API still activates (the setup command then refuses with its own sentence); fails_when=the gating registers a provider through a missing function and activation throws; no_claim=the setup refusal's wording
test('an editor API without the provider registration registers nothing', () => {
  // Arrange
  const olderApi = { ...fullApi, lm: {} }
  // Act
  const isRegistered = shouldRegisterMcpProvider('vscode', olderApi)
  // Assert
  assert.equal(isRegistered, false)
})
