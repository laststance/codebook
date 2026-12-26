import assert from 'node:assert/strict'
import { test } from 'node:test'

import { vitestExcludeGlob } from '../utils/vitestExcludeGlob'

// protects=a test run on Windows starts although another test file's path contains the cited one; fails_when=the path's own "\" reaches Vitest escaped, which leaves no file out, and the start ends with "Vitest still selects other test files" (seen with Vitest 5.1.1 on Windows 11, 2026-12-26); no_claim=how Vitest matches the glob
test('a Windows test file is left out by a glob with "/" between its folders and escaped glob characters', () => {
  // Arrange
  const path = 'C:\\repo\\app\\[id]\\(shop)\\a.test.tsx'

  // Act
  const glob = vitestExcludeGlob(path, 'win32')

  // Assert
  assert.equal(glob, 'C:/repo/app/\\[id\\]/\\(shop\\)/a.test.tsx')
})

// protects=a test file on macOS or Linux whose name holds "\" stays the only file its glob names; fails_when=the "\" of its name is read as a separator there too; no_claim=Windows paths (the test above)
test('a test file on macOS or Linux is left out by its own path, with every glob character escaped', () => {
  // Arrange
  const paths = ['/repo/app/[id]/a.test.ts', '/repo/odd\\name/a.test.ts']

  // Act
  const globs = paths.map((path) => vitestExcludeGlob(path, 'linux'))

  // Assert
  assert.deepEqual(globs, [
    '/repo/app/\\[id\\]/a.test.ts',
    '/repo/odd\\\\name/a.test.ts',
  ])
})
