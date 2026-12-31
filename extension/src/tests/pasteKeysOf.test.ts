import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pasteKeysOf } from '../utils/pasteKeysOf'

// Value: protects=the one step that Codebook cannot do for a Codex learner: the keys named are those of the computer they type on, also when the window's extensions run on a server of another system; fails_when=a Mac learner is told Ctrl+V, or a Mac learner on an SSH window gets only the server's keys
test('the paste keys are those of the learner’s computer, and both are named where it is unknown', () => {
  // Arrange / Act
  const keys = [
    pasteKeysOf('darwin', false),
    pasteKeysOf('linux', false),
    pasteKeysOf('linux', true),
  ]
  // Assert
  assert.deepEqual(keys, ['⌘V', 'Ctrl+V', 'Ctrl+V, or ⌘V on a Mac'])
})
