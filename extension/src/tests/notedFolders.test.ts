import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  isRefusedBy,
  withOpenedFolder,
  withRefusal,
} from '../projectLibrary/notedFolders'
import type { OpenedProject } from '../projectLibrary/openedProject'
import type { ProjectRecord } from '../projectLibrary/projectRecord'

/** The folder a project was cloned into for the nth time, always at one path. */
const clone = (nth: number): OpenedProject => ({
  path: '/work/shop',
  folder: {
    device: '1',
    identity: { number: String(nth), createdAt: String(1_000 + nth) },
  },
  commit: async () => undefined,
})

/** Opens twenty clones after each other. */
const afterTwentyClones = (): ProjectRecord => {
  let record = withOpenedFolder(undefined, clone(1))
  for (let nth = 2; nth <= 20; nth += 1)
    record = withOpenedFolder(record, clone(nth))
  return record
}

// Protects: the note of a project that a script clones anew every day growing until it is too large to be written.
test('a library names the sixteen folders that used it last', () => {
  // Act
  const { folders } = afterTwentyClones()

  // Assert
  assert.equal(folders.length, 16)
  assert.equal(folders[0]?.identity?.number, '5')
  assert.equal(folders.at(-1)?.identity?.number, '20')
})

// Protects: the same for the folders whose learner said No, and the No that was said last being the one that is dropped.
test('a library names the sixteen folders that refused it last', () => {
  // Arrange
  let record = afterTwentyClones()

  // Act
  for (let nth = 1; nth <= 20; nth += 1)
    record = withRefusal(record, clone(nth))

  // Assert
  assert.equal(record.refusedBy?.length, 16)
  assert.equal(isRefusedBy(record, clone(4)), false)
  assert.equal(isRefusedBy(record, clone(20)), true)
})
