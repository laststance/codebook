import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SavedStudyNames,
  type SavedStudyName,
  type UnnamedStudy,
} from '../studyWorkspace/savedStudyNames'

/** A study whose files give a name; `reads` counts how often they were read. */
function studyNamed(
  key: string,
  label: string,
  version = '1',
): UnnamedStudy & { reads: () => number } {
  let reads = 0
  return {
    key,
    version,
    reads: () => reads,
    read: async (): Promise<SavedStudyName> => {
      reads += 1
      return { label }
    },
  }
}

// Protects: one broken archive taking the names of all other studies with it.
test('a study whose files cannot be read has no name and leaves the others theirs', async () => {
  // Arrange
  const names = new SavedStudyNames(() => {})
  const broken: UnnamedStudy = {
    key: 'browser:broken',
    version: '1',
    read: async () => {
      throw new Error('Saved study is corrupt.')
    },
  }

  // Act
  names.want([
    studyNamed('browser:a', 'Adding an invoice'),
    broken,
    studyNamed('browser:b', 'Signing in'),
  ])
  await names.settle()

  // Assert
  assert.equal(names.nameOf('browser:a')?.label, 'Adding an invoice')
  assert.equal(names.nameOf('browser:broken')?.label, undefined)
  assert.equal(names.nameOf('browser:b')?.label, 'Signing in')
})

// Protects: every refresh of the list reading every archive again.
test('a study is read once for each saved version', async () => {
  // Arrange
  const names = new SavedStudyNames(() => {})
  const first = studyNamed('browser:a', 'A draft title', '1')
  const saved = studyNamed('browser:a', 'Adding an invoice', '2')

  // Act
  names.want([first])
  await names.settle()
  names.want([first])
  await names.settle()
  names.want([saved])
  await names.settle()

  // Assert
  assert.equal(first.reads(), 1)
  assert.equal(saved.reads(), 1)
  assert.equal(names.nameOf('browser:a')?.label, 'Adding an invoice')
})

// Protects: 256 archives read into memory at once when the view opens.
test('one study is read at a time, in the given order', async () => {
  // Arrange
  const names = new SavedStudyNames(() => {})
  const log: string[] = []
  const slow = (key: string): UnnamedStudy => ({
    key,
    version: '1',
    read: async () => {
      log.push(`start ${key}`)
      await new Promise<void>((resolve) => setImmediate(resolve))
      log.push(`end ${key}`)
      return {}
    },
  })

  // Act
  names.want([slow('newest'), slow('older'), slow('oldest')])
  await names.settle()

  // Assert
  assert.deepEqual(log, [
    'start newest',
    'end newest',
    'start older',
    'end older',
    'start oldest',
    'end oldest',
  ])
})

// Protects: the words of a deleted study staying in memory, or coming back when its read ends after the deletion, and a closed reader that goes on reading archives.
test('a study that leaves the list while it is read keeps no name, and the studies after it are not read', async () => {
  // Arrange
  const names = new SavedStudyNames(() => {})
  let finishRead!: () => void, noteStart!: () => void
  const held = new Promise<void>((resolve) => {
      finishRead = resolve
    }),
    started = new Promise<void>((resolve) => {
      noteStart = resolve
    })
  const older = studyNamed('browser:older', 'An older study')
  names.want([
    {
      key: 'browser:deleted',
      version: '1',
      read: async () => {
        noteStart()
        await held
        return { label: 'A deleted study' }
      },
    },
    older,
  ])
  await started

  // Act
  names.want([])
  finishRead()
  await names.settle()

  // Assert
  assert.equal(names.nameOf('browser:deleted'), undefined)
  assert.equal(older.reads(), 0)
})

// Protects: a list that never learns its names, and one that redraws for each of them.
test('the list is told after eight names and after the last one', async () => {
  // Arrange
  let told = 0
  const names = new SavedStudyNames(() => {
    told += 1
  })
  const studies = Array.from({ length: 10 }, (_, index) =>
    studyNamed(`browser:${index}`, `Study ${index}`),
  )

  // Act
  names.want(studies)
  await names.settle()

  // Assert
  assert.equal(told, 2)
})

// protects=one failed read of the disk leaves a row at "Browser replay" until the window reloads.
test('a name that could not be read is read again after the next listing from disk, and not before', async () => {
  // Arrange
  const names = new SavedStudyNames(() => {})
  let reads = 0
  const study: UnnamedStudy = {
    key: 'browser:a',
    version: '1',
    read: async () => {
      reads += 1
      if (reads === 1) throw new Error('EIO: i/o error, read')
      return { label: 'Adding an invoice' }
    },
  }
  names.want([study])
  await names.settle()

  // Act
  names.want([study])
  await names.settle()
  const readsBeforeListing = reads
  names.retryUnread()
  names.want([study])
  await names.settle()

  // Assert
  assert.equal(readsBeforeListing, 1)
  assert.equal(names.nameOf('browser:a')?.label, 'Adding an invoice')
})
