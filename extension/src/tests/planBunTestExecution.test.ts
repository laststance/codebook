import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { planBunTestExecution } from '../utils/planBunTestExecution'

import { removeTestFolder } from './utils/removeTestFolder'

/** The Bun a learner's lookup would find, as the plan's tests give it. */
const LEARNER_BUN = {
  executable: '/Users/learner/.bun/bin/bun',
  version: '1.4.5',
}

/**
 * Writes an empty repository whose files the test names (each given its content), and removes it after the test.
 * @param t - The test.
 * @param files - Repository-relative paths and their contents.
 * @returns The repository's real root.
 */
async function repositoryWith(
  t: TestContext,
  files: Record<string, string>,
): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-test-plan-')),
  )
  t.after(() => removeTestFolder(root))
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return root
}

// Value: protects=a bun:test test of a nested package runs where that package's own `bun test` runs: the nearest folder above the test that holds a package.json, with the test's ./ path from there; the plan keeps the SHA-256 of that folder's bunfig.toml bytes, which the launch compares again, and the manifest names the folder, whether it holds a bunfig.toml and the Bun's release, never where Bun is installed (F29: the chat reads the manifest, and /Users/<name>/.bun/bin/bun names the learner); fails_when=the run starts at the repository root (the package's bunfig.toml and dependencies are not read), stops at the test's own folder, names the file from the root, the plan keeps no identity of the bunfig.toml's bytes (an edited one then runs unnoticed), the manifest lacks the runner, the folder, the bunfig fact or the release, or the manifest's facts carry the Bun's absolute path or the bunfig.toml's hash; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice): the plan recorded only whether the folder held a bunfig.toml, so this test pinned a plan without its bytes; seam=none; no_claim=that Bun reads that bunfig.toml (the real-Bun tests run in a package folder)
test('a test of a nested package runs in the nearest folder that holds a package.json, planned with the SHA-256 of its bunfig.toml, which the manifest names', async (t) => {
  // Arrange
  const root = await repositoryWith(t, {
    'package.json': '{ "name": "workspace", "private": true }\n',
    'packages/app/package.json': '{ "name": "app", "private": true }\n',
    'packages/app/bunfig.toml': '[test]\n',
    'packages/app/test/unit/slug.test.ts': "import { test } from 'bun:test'\n",
  })

  // Act
  const plan = await planBunTestExecution({
    root,
    testFile: join(root, 'packages/app/test/unit/slug.test.ts'),
    resolveBun: async () => LEARNER_BUN,
  })

  // Assert
  assert.deepEqual(plan, {
    runner: 'bun-test',
    workingFolder: join(root, 'packages', 'app'),
    testPath: './test/unit/slug.test.ts',
    bunfigIdentity:
      '675569345e86420149bb7a5e8f4f9732efdf15364bd1fe460b1d8adac9b28ad5',
    bun: LEARNER_BUN,
    summary: {
      runner: 'bun-test',
      workingFolder: 'packages/app',
      workingFolderHasBunfig: true,
      bunVersion: '1.4.5',
    },
  })
})

// protects=a bun:test test in a repository without any package.json runs at the repository root, its path named from there; fails_when=the walk leaves the repository, refuses the test, or names a folder below the root; no_claim=a repository whose root holds a package.json (the nested-package case shows the walk stops at the first one)
test('a test with no package.json up to the repository root runs at the root, with no bunfig.toml', async (t) => {
  // Arrange
  const root = await repositoryWith(t, {
    'packages/app/test/slug.test.ts': "import { test } from 'bun:test'\n",
  })

  // Act
  const plan = await planBunTestExecution({
    root,
    testFile: join(root, 'packages/app/test/slug.test.ts'),
    resolveBun: async () => LEARNER_BUN,
  })

  // Assert
  assert.equal(plan.workingFolder, root)
  assert.equal(plan.testPath, './packages/app/test/slug.test.ts')
  assert.deepEqual(
    {
      workingFolder: plan.summary.workingFolder,
      workingFolderHasBunfig: plan.summary.workingFolderHasBunfig,
    },
    { workingFolder: '.', workingFolderHasBunfig: false },
  )
})
