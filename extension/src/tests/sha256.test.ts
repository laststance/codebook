import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'

import { sha256 } from '../runtimeSupport/utils/sha256'

for (const before of [1_048_575, 1_048_576])
  // Value: protects=the hash of a large file is the one that every other tool gives it, so evidence compares; fails_when=a character of two halves is cut where the text is hashed in parts
  test(`a long text with a character of two halves after ${before} others hashes to the hash of its bytes`, () => {
    // Arrange
    const text = `${'a'.repeat(before)}\u{1F600}${'b'.repeat(2_000_000)}`

    // Act
    const hash = sha256(text)

    // Assert
    assert.equal(
      hash,
      createHash('sha256').update(Buffer.from(text)).digest('hex'),
    )
  })
