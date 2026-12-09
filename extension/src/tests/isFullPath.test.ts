import assert from 'node:assert/strict'
import { posix, win32 } from 'node:path'
import { test } from 'node:test'

import { isFullPath } from '../utils/isFullPath'

// Value: protects=a newer window's skill copy, and every installation but the one its receipt names, when a damaged receipt records the Wiki publisher by a Windows path without its drive; fails_when=the reconnect takes any path Node calls absolute for a full one (Cycle 0170 /gstack-ship pass 2, Codex structured P2), so a path from `\` alone, which starts at whatever drive is current, sends the reference reads to another installation and the copy is overwritten for what is missing there; why_new=Cycle 0170 /gstack-ship pass 2; seam=Windows path rules passed as `path.win32`, so the rule is checked on every system; no_claim=the reconnect on a real Windows host, whose `node:path` is `path.win32` (cursorSkillDeployment.ts passes none)
test('a Windows path from a separator alone, or from a drive without a separator, does not count as a full path', () => {
  // Arrange
  const paths = {
    fromSeparatorAlone:
      '\\extensions\\laststance.codebook-0.2.29\\skills\\codebook\\publish-wiki.mjs',
    fromDriveWithoutSeparator:
      'C:extensions\\laststance.codebook-0.2.29\\skills\\codebook\\publish-wiki.mjs',
    fromServerWithoutShare: '\\\\server',
    relative: 'skills\\codebook\\publish-wiki.mjs',
  }

  // Act
  const answers = Object.fromEntries(
    Object.entries(paths).map(([name, path]) => [
      name,
      isFullPath(path, win32),
    ]),
  )

  // Assert
  assert.deepEqual(answers, {
    fromSeparatorAlone: false,
    fromDriveWithoutSeparator: false,
    fromServerWithoutShare: false,
    relative: false,
  })
})

// Value: protects=the reconnect's look at the receipt of every installed Codebook, whose publisher path setup writes from the editor's extensions folder: a drive path or a share path on Windows, a path from `/` elsewhere; fails_when=the rule refuses such a path, so every newer copy is judged by its publisher alone and a missing reference no longer counts; why_new=Cycle 0170 /gstack-ship pass 2 (the drive rule must keep the paths setup writes); seam=Windows and POSIX path rules passed as `path.win32` and `path.posix`; no_claim=a path that holds `.` or `..`, which the caller's normalize check refuses
test('a Windows path from a drive or a network share, and a POSIX path from /, count as full paths, and a POSIX path without / does not', () => {
  // Arrange
  const windowsPaths = {
    fromDrive:
      'C:\\Users\\ada\\.vscode\\extensions\\laststance.codebook-0.2.29\\skills\\codebook\\publish-wiki.mjs',
    fromShare:
      '\\\\server\\share\\extensions\\laststance.codebook-0.2.29\\skills\\codebook\\publish-wiki.mjs',
  }
  const posixPaths = {
    fromRoot:
      '/home/ada/.vscode/extensions/laststance.codebook-0.2.29/skills/codebook/publish-wiki.mjs',
    relative: 'skills/codebook/publish-wiki.mjs',
  }

  // Act
  const answers = {
    windows: Object.fromEntries(
      Object.entries(windowsPaths).map(([name, path]) => [
        name,
        isFullPath(path, win32),
      ]),
    ),
    posix: Object.fromEntries(
      Object.entries(posixPaths).map(([name, path]) => [
        name,
        isFullPath(path, posix),
      ]),
    ),
  }

  // Assert
  assert.deepEqual(answers, {
    windows: { fromDrive: true, fromShare: true },
    posix: { fromRoot: true, relative: false },
  })
})
