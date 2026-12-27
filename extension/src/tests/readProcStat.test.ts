import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readProcStat } from '../utils/readProcStat'

import { folderWith } from './utils/folderWith'

// Value: protects=on a Linux without `ps`, as the official PHP images are, a process is known by its state and its group, whatever its name holds; fails_when=a name with blanks or brackets shifts the fields, or a process that is gone gives an answer; no_claim=the real /proc (isInProcessGroup.test.ts on Linux).
test('the state and the group of a process are read behind its name', async (context) => {
  // Arrange
  const { folder, dispose } = await folderWith({
    '4712/stat': '4712 (php) S 4711 4700 4711 0 -1 4194304 120 0\n',
    '4713/stat': '4713 (a) Z 1 1 (b) Z 4712 4711 4711 0 -1\n',
    '4714/stat': '',
  })
  context.after(dispose)

  // Act
  const read = await Promise.all(
    [4712, 4713, 4714, 4715].map((processId) =>
      readProcStat(processId, folder),
    ),
  )

  // Assert
  assert.deepEqual(read, [
    { state: 'S', group: '4700' },
    { state: 'Z', group: '4711' },
    undefined,
    undefined,
  ])
})
