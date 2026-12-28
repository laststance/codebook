import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { isAnyWeighedByGit } from '../utils/isAnyWeighedByGit'

import { removeTestFolder } from './utils/removeTestFolder'
import { repositoryHarness } from './utils/repositoryHarness'

// Protects: an open Wiki page is not told of a build's files, and is told of a new source file, one that is gone again included.
test('changed files count unless Git ignores every one of them', async (context) => {
  // Arrange
  const { directory } = await repositoryHarness(context)
  await writeFile(join(directory, '.gitignore'), 'dist/\n*.log\n')

  // Act
  const answers = [
    await isAnyWeighedByGit(directory, ['dist/main.js', 'npm.log']),
    await isAnyWeighedByGit(directory, ['dist/main.js', 'src/build/plan.ts']),
    await isAnyWeighedByGit(directory, ['src/gone.ts']),
  ]

  // Assert
  assert.deepEqual(answers, [false, true, true])
})

// Protects: in a folder without Git nobody looks for added files, so a new one cannot change what the page says.
test('no file counts in a folder that is in no Git repository', async (context) => {
  // Arrange
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-no-git-')),
  )
  context.after(() => removeTestFolder(folder))

  // Act
  const isWeighed = await isAnyWeighedByGit(folder, ['src/new.ts'])

  // Assert
  assert.equal(isWeighed, false)
})
