import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isSameSourcePath } from '../utils/isSameSourcePath'

test('two spellings of one Windows file are the same source', () => {
  // Act
  const answers = [
    isSameSourcePath('c:\\repo\\src\\a.ts', 'C:\\repo\\src\\a.ts', 'win32'),
    isSameSourcePath('c:/repo/src/a.ts', 'C:\\Repo\\src\\a.ts', 'win32'),
    isSameSourcePath('c:\\repo\\src\\b.ts', 'C:\\repo\\src\\a.ts', 'win32'),
    isSameSourcePath(undefined, 'C:\\repo\\src\\a.ts', 'win32'),
  ]

  // Assert
  assert.deepEqual(answers, [true, true, false, false])
})

// protects=nothing changes on macOS and Linux, where two files may differ in case alone; fails_when=the case is ignored there too
test('paths that differ in case name two sources outside Windows', () => {
  // Act
  const answers = [
    isSameSourcePath('/repo/A.ts', '/repo/a.ts', 'linux'),
    isSameSourcePath('/repo/A.ts', '/repo/a.ts', 'darwin'),
    isSameSourcePath('/repo/a.ts', '/repo/a.ts', 'darwin'),
  ]

  // Assert
  assert.deepEqual(answers, [false, false, true])
})
