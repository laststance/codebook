import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { searchRepositoryVitest } from '../utils/searchRepositoryVitest'

import { removeTestFolder } from './utils/removeTestFolder'

const executeFile = promisify(execFile)

/**
 * Makes an empty repository folder by its real path, removed when the test ends.
 * @param context - Removes the folder when the test ends.
 * @returns The repository's real root.
 * @example const root = await repository(context)
 */
async function repository(context: TestContext): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-vitest-search-')),
  )
  context.after(() => removeTestFolder(root))
  return root
}

/**
 * Makes a folder a package with a stand-in Vitest in its `node_modules/vitest`: its package file with the version, and its program unless told otherwise.
 * @param folder - The folder whose `node_modules` holds it.
 * @param version - The version its package file names.
 * @param withProgram - Whether `vitest.mjs` exists.
 * @example await installVitest(join(root, 'packages/a'), '5.0.2')
 */
async function installVitest(
  folder: string,
  version: string,
  withProgram = true,
): Promise<void> {
  await mkdir(join(folder, 'node_modules', 'vitest'), { recursive: true })
  await writeFile(join(folder, 'package.json'), '{"name":"package"}')
  await writeFile(
    join(folder, 'node_modules', 'vitest', 'package.json'),
    JSON.stringify({ name: 'vitest', version }),
  )
  if (withProgram)
    await writeFile(join(folder, 'node_modules', 'vitest', 'vitest.mjs'), '')
}

const FIRST_FOUND = (path: string, state: string) =>
  `node-test needs Vitest 3 or later at the repository root or in one of its packages; the first one found, ${path}/node_modules/vitest, ${state}. Ask the learner to install or upgrade it, then call codebook_status again. A start looks for Vitest in the cited test's own package, whatever this search found.`

// Value: protects=codebook_status reporting node-test ready for a repository whose only usable Vitest is in a package, however deep; fails_when=such a repository reads not ready; seam=real folders; no_claim=the start's own check (planNodeTestExecution tests)
test('a repository whose only usable Vitest lies in a deep package is ready', async (context) => {
  // Arrange
  const root = await repository(context)
  await installVitest(join(root, 'libs', 'text', 'formats', 'parser'), '5.0.5')

  // Act
  const search = await searchRepositoryVitest(root)

  // Assert
  assert.deepEqual(search, { vitestSearch: 'usable' })
})

// Value: protects=a repository without any Vitest is told apart from one whose Vitest is unusable; fails_when=vitestSearch is not none; seam=real folders; no_claim=the sentence, which names the repository's other runners (missingVitestOf)
test('a repository without any Vitest names none found', async (context) => {
  // Arrange
  const root = await repository(context)
  await mkdir(join(root, 'packages', 'a'), { recursive: true })

  // Act
  const search = await searchRepositoryVitest(root)

  // Assert
  assert.deepEqual(search, { vitestSearch: 'none' })
})

// Value: protects=each of the four forms of the first unusable Vitest found: too old, unreadable, outside the repository, without its program; fails_when=a form changes, names another candidate, or vitestSearch is not unusable; why_new=task 4 (R3-R5, R8); seam=real folders and a link; no_claim=Windows junctions
test('the first unusable Vitest found is named in its own form', async (context) => {
  // Arrange
  const tooOld = await repository(context)
  const unreadable = await repository(context)
  const linked = await repository(context)
  const withoutProgram = await repository(context)
  const outside = await repository(context)
  await installVitest(tooOld, '2.1.8')
  await installVitest(join(unreadable, 'packages', 'a'), 'latest')
  await installVitest(outside, '5.0.2')
  await mkdir(join(linked, 'apps', 'api', 'node_modules'), { recursive: true })
  await writeFile(join(linked, 'apps', 'api', 'package.json'), '{}')
  await symlink(
    join(outside, 'node_modules', 'vitest'),
    join(linked, 'apps', 'api', 'node_modules', 'vitest'),
    'dir',
  )
  await installVitest(join(withoutProgram, 'tools'), '5.0.2', false)

  // Act
  const searches = await Promise.all(
    [tooOld, unreadable, linked, withoutProgram].map((root) =>
      searchRepositoryVitest(root),
    ),
  )

  // Assert
  assert.deepEqual(searches, [
    { vitestSearch: 'unusable', missing: FIRST_FOUND('.', 'is 2.1.8') },
    {
      vitestSearch: 'unusable',
      missing: FIRST_FOUND('packages/a', 'is an unreadable version'),
    },
    {
      vitestSearch: 'unusable',
      missing: FIRST_FOUND('apps/api', 'links outside the repository'),
    },
    {
      vitestSearch: 'unusable',
      missing: FIRST_FOUND('tools', 'is missing its program vitest.mjs'),
    },
  ])
})

// Value: protects=readiness taking any usable candidate after unusable ones; fails_when=the first candidate found decides, so a repository with an old root Vitest and a usable package one reads not ready; why_new=task 4 (R5: ready as soon as one candidate is usable); seam=real folders; no_claim=which Vitest a start uses (the cited test's own)
test('a usable Vitest after an unusable one makes the repository ready', async (context) => {
  // Arrange
  const root = await repository(context)
  await installVitest(root, '5.0.2', false)
  await installVitest(join(root, 'packages', 'toolkit'), '5.0.0')

  // Act
  const search = await searchRepositoryVitest(root)

  // Assert
  assert.deepEqual(search, { vitestSearch: 'usable' })
})

// Value: protects=the search's breadth-first order with each level in code-unit order, which decides the candidate the sentence names; fails_when=a deeper candidate is named before a shallower one, or a locale order puts "a" before "B"; why_new=task 4 (search order); seam=real folders; no_claim=the order on a case-insensitive file system's own listing
test('the first Vitest named is the shallowest, and within a level the first in code-unit order', async (context) => {
  // Arrange
  const root = await repository(context)
  await installVitest(join(root, 'alpha', 'beta'), '2.0.0')
  await installVitest(join(root, 'a'), '2.1.8')
  await installVitest(join(root, 'B'), '1.0.0')

  // Act
  const search = await searchRepositoryVitest(root)

  // Assert
  assert.deepEqual(search, {
    vitestSearch: 'unusable',
    missing: FIRST_FOUND('B', 'is 1.0.0'),
  })
})

// Value: protects=the search never entering node_modules, dot-folders or links to folders; fails_when=a Vitest inside a dependency, a hidden folder or a linked folder makes the repository ready, or a link loop hangs the search; why_new=task 4 (R6, AC 5); seam=real folders and a link; no_claim=Windows junctions
test('Vitest inside node_modules, a dot-folder or a linked folder is not looked for', async (context) => {
  // Arrange
  const root = await repository(context)
  const elsewhere = await repository(context)
  await installVitest(join(root, 'node_modules', 'some-package'), '5.0.2')
  await installVitest(join(root, '.cache'), '5.0.2')
  await installVitest(elsewhere, '5.0.2')
  await symlink(elsewhere, join(root, 'linked'), 'dir')
  await symlink(root, join(root, 'loop'), 'dir')

  // Act
  const search = await searchRepositoryVitest(root)

  // Assert
  assert.equal(search.vitestSearch, 'none')
})

// Value: protects=a Vitest entry the search cannot look at (its node_modules denies the search) being named as found with an unreadable version, so the learner is not told to install a Vitest that is there; fails_when=the failed look reads as no Vitest and missing asks the learner to install Vitest; why_new=Cycle 0053 /ship Step 11 (Claude adversarial review, finding 4); seam=a node_modules folder without permissions; no_claim=readable installations (the forms test)
test('a Vitest entry the search cannot look at is named as found with an unreadable version', async (context) => {
  // Arrange
  if (process.getuid?.() === 0)
    return context.skip('chmod 0o000 does not deny the root user')
  const root = await repository(context)
  await installVitest(join(root, 'packages', 'a'), '5.0.5')
  const denied = join(root, 'packages', 'a', 'node_modules')
  await chmod(denied, 0o000)
  try {
    // Act
    const search = await searchRepositoryVitest(root)

    // Assert
    assert.deepEqual(search, {
      vitestSearch: 'unusable',
      missing: FIRST_FOUND('packages/a', 'is an unreadable version'),
    })
  } finally {
    // The repository's removal needs the folder readable again.
    await chmod(denied, 0o755)
  }
})

// Value: protects=a search that could not read a folder saying so and asking for no install, instead of reporting that no Vitest was found; fails_when=an unreadable folder is passed over silently and missing asks the learner to install a Vitest the search could not look for; why_new=Cycle 0053 Step 11 round 2 (Claude adversarial, finding 4); seam=a folder the user may search but not list; no_claim=a Vitest entry that cannot be looked at (the unreadable entry test)
test('a search that could not read a folder says so instead of reporting none found', async (context) => {
  // Arrange
  if (process.getuid?.() === 0)
    return context.skip('chmod 0o100 does not deny the root user')
  const root = await repository(context)
  await mkdir(join(root, 'tools', 'scripts'), { recursive: true })
  const unlistable = join(root, 'tools')
  await chmod(unlistable, 0o100)
  try {
    // Act
    const search = await searchRepositoryVitest(root)

    // Assert
    assert.deepEqual(search, {
      vitestSearch: 'incomplete',
      missing:
        "node-test found no usable Vitest in the folders it looked at (1: the repository root, then those with a package.json, nearest to the root first), and could not read every folder of the repository. A start looks for Vitest in the cited test's own package, whatever this search found.",
    })
  } finally {
    // The repository's removal needs the folder readable again.
    await chmod(unlistable, 0o755)
  }
})

// Value: protects=a readiness search that runs past its time limit stopping and saying how many folders it looked at, so a slow file system or a very large repository cannot hold codebook_status; fails_when=the search keeps reading past its time, or reports none found although it did not look everywhere; seam=a clock that jumps past the time limit once folders were looked at; no_claim=the length of the limit
test('a readiness search past its time limit stops and says how many folders it looked at', async (context) => {
  // Arrange
  const root = await repository(context)
  for (let index = 0; index < 9; index += 1) {
    await mkdir(join(root, `package-${index}`))
    await writeFile(join(root, `package-${index}`, 'package.json'), '{}')
  }
  await installVitest(join(root, 'package-9'), '5.0.5')
  await executeFile('git', ['init', '--quiet', root])
  await executeFile('git', ['add', '--', '*package.json'], { cwd: root })
  let looks = 0
  // The clock is read at the start and again once the first eight folders were looked at.
  const clock = () => (looks++ === 0 ? 0 : 5_000)

  // Act
  const search = await searchRepositoryVitest(root, clock)

  // Assert
  assert.deepEqual(search, {
    vitestSearch: 'incomplete',
    missing:
      "node-test found no usable Vitest in the folders it looked at (8: the repository root, then those with a package.json, nearest to the root first), and its 2 seconds were over before it had looked at the others. A start looks for Vitest in the cited test's own package, whatever this search found.",
  })
})
