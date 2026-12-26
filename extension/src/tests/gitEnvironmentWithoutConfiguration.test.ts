import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import type * as RunOpenedFolderGit from '../utils/runOpenedFolderGit'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

const executeFile = promisify(execFile)

/** `node:os` as Windows answers it: the null device under a name that Git cannot open on any system. */
const WINDOWS_OS = { 'node:os': { devNull: '\\\\.\\nul' } }

// protects=Git reads the opened folder on Windows, where it cannot open the null device under Node's name for it; fails_when=the environment names os.devNull (`\\.\nul`) as Git's global configuration; no_claim=what Git for Windows prints for that name, which only the Windows job sees
test('names the empty Git configuration as Git itself knows it, whatever Node calls the null device', async () => {
  // Arrange
  const { runOpenedFolderGit } = await loadModule<typeof RunOpenedFolderGit>(
    join(__dirname, '../utils/runOpenedFolderGit.js'),
    WINDOWS_OS,
  )
  const folder = await mkdtemp(join(tmpdir(), 'codebook-git-environment-'))

  try {
    // Act
    await executeFile('git', ['init', '--quiet', folder])
    // Listing the global configuration makes Git open that very file, and answers nothing for an empty one.
    const globalConfiguration = await runOpenedFolderGit(
      folder,
      ['config', '--global', '--list'],
      { timeoutMs: 10_000, maxBuffer: 65_536 },
    )

    // Assert
    assert.equal(globalConfiguration, '')
  } finally {
    await removeTestFolder(folder)
  }
})
