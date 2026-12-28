import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { listRepositoryFiles } from '../utils/listRepositoryFiles'

import { removeTestFolder } from './utils/removeTestFolder'

const executeFile = promisify(execFile)
const LIMITS = {
  timeoutMs: 20_000,
  maxBuffer: 1024 * 1024,
  isPastDeadline: () => false,
}

/** Makes a folder with these empty files, removed when the test ends. */
async function folderWithFiles(
  context: TestContext,
  files: readonly string[],
): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-file-list-')),
  )
  context.after(() => removeTestFolder(root))
  for (const file of files) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), '')
  }
  return root
}

// protects=where Git is, its tracked files answer at any depth, nearest to the root first, without installed packages; fails_when=a depth, an untracked file or a dependency's file changes the list; no_claim=submodules
test('a repository is searched by its tracked files at any depth, nearest to the root first', async (context) => {
  // Arrange
  const root = await folderWithFiles(context, [
    'one/two/three/four/five/six/settings.toml',
    'zebra/settings.toml',
    'alpha/settings.toml',
    'settings.toml',
    'alpha/node_modules/dependency/settings.toml',
    'alpha/other-settings.toml',
  ])
  await executeFile('git', ['init', '--quiet', root])
  await executeFile('git', ['add', '--force', '--all'], { cwd: root })
  await writeFile(join(root, 'zebra/untracked-settings.toml'), '')
  // Act
  const listed = await listRepositoryFiles(root, ['settings.toml'], LIMITS)
  // Assert
  assert.deepEqual(listed, {
    paths: [
      'settings.toml',
      'alpha/settings.toml',
      'zebra/settings.toml',
      'one/two/three/four/five/six/settings.toml',
    ],
  })
})

// protects=a project without Git is searched by its folders in the same order, by whole names and by endings, without installed packages, hidden folders or links; fails_when=a project without Git lists nothing, or the search follows a link or enters node_modules; no_claim=Windows junctions
test('a folder without Git is searched by its folders, without links and installed packages', async (context) => {
  // Arrange
  const root = await folderWithFiles(context, [
    'deep/down/below/page.html',
    'start.html',
    'settings.toml',
    'notes.txt',
    '.cache/page.html',
    'node_modules/dependency/page.html',
  ])
  if (process.platform !== 'win32') {
    await symlink(join(root, 'deep'), join(root, 'linked'), 'dir')
    await symlink(root, join(root, 'loop'), 'dir')
  }
  // Act
  const listed = await listRepositoryFiles(
    root,
    ['*.html', 'settings.toml'],
    LIMITS,
  )
  // Assert
  assert.deepEqual(listed, {
    paths: ['settings.toml', 'start.html', 'deep/down/below/page.html'],
  })
})

// protects=a list that may miss files says why: the time was over, Git could not answer in its repository, or a name fits no configuration; fails_when=a cut list reads as complete; no_claim=how long a real search takes
test('a list that may miss files says why', async (context) => {
  // Arrange
  const folder = await folderWithFiles(context, ['near.html', 'a/far.html'])
  const repository = await folderWithFiles(context, ['page.html'])
  await executeFile('git', ['init', '--quiet', repository])
  await executeFile('git', ['add', '--all'], { cwd: repository })
  let looks = 0
  // Act
  const outOfTime = await listRepositoryFiles(folder, ['*.html'], {
    ...LIMITS,
    // The failed Git command, then the root, are looked at in time.
    isPastDeadline: () => ++looks > 2,
  })
  const tooMuchOutput = await listRepositoryFiles(repository, ['*.html'], {
    ...LIMITS,
    maxBuffer: 2,
  })
  // Assert
  assert.deepEqual(outOfTime, { paths: ['near.html'], cut: 'deadline' })
  assert.deepEqual(tooMuchOutput, { paths: [], cut: 'git-failed' })
})
