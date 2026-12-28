import assert from 'node:assert/strict'
import { test } from 'node:test'

import { secretNamesIn } from '../utils/secretNamesIn'

// Bug: a name of thousands of words joined by dots was read whole again for each of its words, which took a second for a line of 16 KB.
test('a name of 4,000 words joined by dots is read once and not once for each word', (context) => {
  // Arrange
  const source = `obj${'.key'.repeat(4_000)}`
  // Every match of a pattern goes through this function. The patterns of the process stay slow afterwards, so this test has a file of its own.
  const steps = context.mock.method(RegExp.prototype, 'exec')

  // Act
  const count = secretNamesIn(source).length

  // Assert: a few looks at each of the 16,003 characters.
  assert.equal(count, 4_000)
  assert.ok(steps.mock.callCount() < 200_000, `${steps.mock.callCount()} steps`)
})
