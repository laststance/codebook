import assert from 'node:assert/strict'
import fsPromises, {
  mkdir,
  mkdtemp,
  realpath,
  truncate,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { planBunTestExecution } from '../utils/planBunTestExecution'

import { removeTestFolder } from './utils/removeTestFolder'
import { within } from './utils/within'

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

// Value: protects=p3/outside-voice#3: a start whose working folder holds a bunfig.toml far larger than any real one (a sparse file of 32 GiB) is planned at once, its bunfig.toml identified by its size, modification time and file id without a byte of it read, so neither the start nor a Stop that waits for it is held by the read; fails_when=the plan hashes the whole bunfig.toml whatever its size, so the start, and its Stop, wait as long as reading 32 GiB takes while the run's slot stays taken; why_new=Cycle 0156 /gstack-ship pass 3 (outside voice): the plan's tests wrote bunfig.toml files of a few bytes, and the bound of a Vitest root config had no Bun counterpart; seam=none; no_claim=a file system that stops answering a look at the file (only its read is bounded), or the identity of a bunfig.toml within the bound (the nested-package test above)
test('a working folder whose bunfig.toml is a sparse file of 32 GiB is planned at once, its bunfig.toml identified by size, time and file id', async (t) => {
  // Arrange
  const root = await repositoryWith(t, {
    'packages/app/package.json': '{ "name": "app", "private": true }\n',
    'packages/app/bunfig.toml': '',
    'packages/app/test/slug.test.ts': "import { test } from 'bun:test'\n",
  })
  // Sparse: the file system writes none of its 32 GiB.
  await truncate(join(root, 'packages/app/bunfig.toml'), 34_359_738_368)

  // Act
  const plan = await within(
    planBunTestExecution({
      root,
      testFile: join(root, 'packages/app/test/slug.test.ts'),
      resolveBun: async () => LEARNER_BUN,
    }),
    2_000,
  )

  // Assert
  assert.ok(typeof plan === 'object', 'the plan was made within 2 s')
  assert.match(
    plan.bunfigIdentity ?? '',
    /^34359738368 bytes, modified \d+(\.\d+)?, file \d+$/,
  )
  assert.equal(plan.summary.workingFolderHasBunfig, true)
})

// Value: protects=p3/outside-voice#3: a start stopped while its plan reads the working folder's bunfig.toml ends with the Stop at once, while the read is still held: the plan rejects with the Stop's reason and looks for no Bun, so the Stop waits neither for the read nor for a Bun lookup after it; fails_when=the plan ignores the start's cancellation, or reads the bunfig.toml to its end before it looks at the cancellation, and so asks Bun or rejects only once the read ends; why_new=Cycle 0156 /gstack-ship pass 3 (outside voice): the plan took no cancellation, and no plan test stopped a start; final-range CodeRabbit pass (crf#27): this test stopped the start during the walk's first look, before the read began, so a plan that waits for a read in progress passed it too; the read is now held until the test ends; seam=node:fs/promises realpath, held by the test for the bunfig.toml's identity read; no_claim=a read the file system holds past the Stop (the wait for it ends; the held read itself ends only when the test releases it), or the refusal the start then ends with (environmentBunTestStart tests)
test('a plan stopped while it reads the working folder’s bunfig.toml ends with the stop before the read ends and looks for no Bun', async (t) => {
  // Arrange
  const root = await repositoryWith(t, {
    'packages/app/package.json': '{ "name": "app", "private": true }\n',
    'packages/app/bunfig.toml': '[test]\n',
    'packages/app/test/slug.test.ts': "import { test } from 'bun:test'\n",
  })
  // The file system holds the read of the bunfig.toml's identity, which begins by resolving the file's links, until the test ends.
  const heldRead = join(root, 'packages/app/bunfig.toml')
  const realRealpath = fsPromises.realpath
  let readStarted = false
  let releaseRead = (): void => {}
  const readReleased = new Promise<void>((resolve) => {
    releaseRead = resolve
  })
  t.after(() => releaseRead())
  t.mock.method(fsPromises, 'realpath', async (path: string) => {
    if (path === heldRead) {
      readStarted = true
      await readReleased
    }
    return realRealpath(path)
  })
  const stopping = new AbortController()
  const lookups: string[] = []
  const planning = planBunTestExecution({
    root,
    testFile: join(root, 'packages/app/test/slug.test.ts'),
    resolveBun: async () => {
      lookups.push('bun')
      return LEARNER_BUN
    },
    signal: stopping.signal,
  })
  await waitUntil(
    () => readStarted,
    'the held read of the bunfig.toml’s identity',
    2_000,
  )

  // Act
  stopping.abort(new Error('The learner stopped the start.'))
  const outcome = await within(
    planning.then(
      () => 'planned',
      (error: unknown) => (error instanceof Error ? error.message : error),
    ),
    2_000,
  )

  // Assert
  assert.equal(outcome, 'The learner stopped the start.')
  assert.deepEqual(lookups, [])
})

// Value: protects=crf#47: a start stopped while its plan walks up to the working folder of a package whose folder holds no bunfig.toml ends with the Stop: the plan rejects with the Stop's reason and looks for no Bun, so no Bun process starts after the Stop and the Stop does not wait for one; fails_when=the plan looks at the start's cancellation only while it reads a bunfig.toml, so a walk that finds none returns as if no Stop came and the plan asks Bun; why_new=Cycle 0156 final-range CodeRabbit pass (crf#47): the plan's only stop test planned a working folder that holds a bunfig.toml, whose read alone looked at the cancellation; seam=none; no_claim=a look the file system holds past the Stop (the next test), or the refusal the start then ends with (environmentBunTestStart tests)
test('a plan stopped during its walk to a working folder without a bunfig.toml ends with the stop and looks for no Bun', async (t) => {
  // Arrange
  const root = await repositoryWith(t, {
    'packages/app/package.json': '{ "name": "app", "private": true }\n',
    'packages/app/test/slug.test.ts': "import { test } from 'bun:test'\n",
  })
  const stopping = new AbortController()
  const lookups: string[] = []
  const input = {
    root,
    testFile: join(root, 'packages/app/test/slug.test.ts'),
    resolveBun: async () => {
      lookups.push('bun')
      return LEARNER_BUN
    },
    signal: stopping.signal,
  }

  // Act
  const planning = planBunTestExecution(input)
  // The learner stops the start while the walk looks for a package.json in the test's own folder.
  stopping.abort(new Error('The learner stopped the start.'))
  const outcome = await planning.then(
    () => 'planned',
    (error: unknown) => (error instanceof Error ? error.message : error),
  )

  // Assert
  assert.equal(outcome, 'The learner stopped the start.')
  assert.deepEqual(lookups, [])
})

// Value: protects=crf#38: a start stopped while the file system holds a look of its plan's walk (the package.json a stalled mount does not answer for) ends with the Stop at once, while the look is still held: the plan rejects with the Stop's reason and looks for no Bun, so the start's slot is not kept taken past the Stop; fails_when=the walk's looks at package.json and bunfig.toml wait for the file system without the start's cancellation, so the plan, and the Stop that waits for the start, last as long as the file system holds a look; why_new=Cycle 0156 final-range CodeRabbit pass (crf#38): pass 3 put only the bunfig.toml's identity read under the cancellation, and no test held a look of the walk; seam=node:fs/promises stat, held by the test for the walk's first look; no_claim=a real stalled mount, or each look of the walk apart (they all go through the one look this test holds)
test('a plan stopped while the file system holds its walk’s look at a package.json ends with the stop at once and looks for no Bun', async (t) => {
  // Arrange
  const root = await repositoryWith(t, {
    'packages/app/package.json': '{ "name": "app", "private": true }\n',
    'packages/app/test/slug.test.ts': "import { test } from 'bun:test'\n",
  })
  // The file system holds the walk's first look, at a package.json in the test's own folder, until the test ends.
  const heldLook = join(root, 'packages/app/test/package.json')
  const realStat = fsPromises.stat
  let lookStarted = false
  let releaseLook = (): void => {}
  const lookReleased = new Promise<void>((resolve) => {
    releaseLook = resolve
  })
  t.after(() => releaseLook())
  t.mock.method(fsPromises, 'stat', async (path: string) => {
    if (path === heldLook) {
      lookStarted = true
      await lookReleased
    }
    return realStat(path)
  })
  const stopping = new AbortController()
  const lookups: string[] = []
  const planning = planBunTestExecution({
    root,
    testFile: join(root, 'packages/app/test/slug.test.ts'),
    resolveBun: async () => {
      lookups.push('bun')
      return LEARNER_BUN
    },
    signal: stopping.signal,
  })
  await waitUntil(
    () => lookStarted,
    'the walk’s held look at the package.json',
    2_000,
  )

  // Act
  stopping.abort(new Error('The learner stopped the start.'))
  const outcome = await within(
    planning.then(
      () => 'planned',
      (error: unknown) => (error instanceof Error ? error.message : error),
    ),
    2_000,
  )

  // Assert
  assert.equal(outcome, 'The learner stopped the start.')
  assert.deepEqual(lookups, [])
})
