import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createHarness } from './helpers'

// Value: protects=the raw `codebook_status` result an agent reads names the editor (`host.editor`), so the agent in Antigravity's Agent panel can say it is connected to Antigravity and not VS Code; fails_when=the status drops `host.editor` or the harness's editor is reported as another editor; no_claim=that the editor value is the right one for a real window (the environment tests read it from the editor's own `env`), or that the answer reaches an agent over MCP (the protocol tests cover the transport)
test('codebook_status reports the editor of the window beside the host id', async () => {
  // Arrange
  const harness = await createHarness({ editor: 'antigravity' })
  try {
    // Act
    const status = await harness.service.status()
    // Assert
    assert.deepEqual(status.host, {
      id: 'vscode',
      editor: 'antigravity',
      productVersion: 'test',
      apiVersion: 'test',
      commit: 'test',
    })
  } finally {
    await harness.close()
  }
})
