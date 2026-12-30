import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { pinHashes } from '../utils/pinHashes'

// protects=a run starts only on the files it was checked against: one file can be the popup, a stop's source and the page behind the popup, read one after the other; fails_when=the later hash replaces the earlier one, so a file that changed between the reads passes the check before the launch; no_claim=a change after the last read (the source check of the run)
test('a file that changed between two reads of a preparation is refused, one that did not is pinned once', () => {
  // Arrange
  const popup = '/repo/extension/popup.html'

  // Act
  const pinned = pinHashes([
    [popup, 'aa'],
    ['/repo/extension/popup.js', 'bb'],
    [popup, 'aa'],
  ])

  // Assert
  assert.deepEqual(pinned, {
    '/repo/extension/popup.html': 'aa',
    '/repo/extension/popup.js': 'bb',
  })
  assert.throws(
    () =>
      pinHashes([
        [popup, 'aa'],
        [popup, 'cc'],
      ]),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'SOURCE_CHANGED',
  )
})
