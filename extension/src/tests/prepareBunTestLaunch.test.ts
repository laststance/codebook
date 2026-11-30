import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { BUN_TEST_BOOTSTRAP } from '../bunTestBootstrapPath'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { checkNodeTestFiles } from '../utils/checkNodeTestFiles'
import {
  planBunTestExecution,
  type BunTestExecutionPlan,
} from '../utils/planBunTestExecution'
import {
  prepareBunTestLaunch,
  verifyBunTestWorkingFolder,
} from '../utils/prepareBunTestLaunch'
import { requireBunTestRuntime } from '../utils/requireBunTestRuntime'
import type { ResolvedBunRuntime } from '../utils/resolveBunRuntime'

import { removeTestFolder } from './utils/removeTestFolder'

const LIBRARY_TEXT =
  'export function slugify(title: string): string {\n  return title.toLowerCase()\n}\n'
const TEST_TEXT = "import { test } from 'bun:test'\n"

/** The Bun the learner's lookup finds when the run is planned. */
const LEARNER_BUN: ResolvedBunRuntime = {
  executable: '/Users/learner/.bun/bin/bun',
  version: '1.4.5',
}

/**
 * Builds the configuration of a test of the package `packages/app` that cites the given test file and titles.
 * @param testFile - The cited repository-relative test file.
 * @param testTitles - The cited title path.
 * @returns The configuration, with the library stop and the test file's hash.
 */
function packageConfiguration(
  testFile: string,
  testTitles: string[],
): NodeTestConfiguration {
  return {
    version: 1,
    adapter: 'bun-test',
    book: { bookId: 'slug', revision: 1, nodeId: 'slugify', anchorIndex: 0 },
    testFile,
    testHash: sha256(TEST_TEXT),
    testTitles,
    source: {
      path: 'packages/app/src/slug.ts',
      hash: sha256(LIBRARY_TEXT),
      line: 2,
      column: 3,
    },
    inspections: [{ path: 'title', mode: 'value', required: true }],
  }
}

/**
 * Writes a workspace whose package `packages/app` holds the library and its test, plans the test with a learner's Bun, and returns the configuration citing the given titles; the folder is removed after the test.
 * @param t - The test.
 * @param testTitles - The cited title path.
 * @returns The repository's real root, the configuration and the plan.
 */
async function packageTest(t: TestContext, testTitles: string[]) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-test-launch-')),
  )
  t.after(() => removeTestFolder(root))
  await mkdir(join(root, 'packages', 'app', 'src'), { recursive: true })
  await mkdir(join(root, 'packages', 'app', 'test'))
  await writeFile(
    join(root, 'packages', 'app', 'package.json'),
    '{ "name": "app", "private": true }\n',
  )
  await writeFile(join(root, 'packages', 'app', 'src', 'slug.ts'), LIBRARY_TEXT)
  await writeFile(
    join(root, 'packages', 'app', 'test', 'slug.test.ts'),
    TEST_TEXT,
  )
  const configuration = packageConfiguration(
    'packages/app/test/slug.test.ts',
    testTitles,
  )
  const plan = await planBunTestExecution({
    root,
    testFile: join(root, configuration.testFile),
    resolveBun: async () => LEARNER_BUN,
  })
  return { root, configuration, plan }
}

/**
 * Prepares the launch with the given Bun lookup and returns what it refused with; a launch it made after all has its private report folder removed, so a failing test leaves nothing behind.
 * @param root - The repository.
 * @param configuration - The configuration.
 * @param plan - The plan made before the history.
 * @param resolveBun - The Bun lookup right before the launch.
 * @returns The refusal, or `undefined` when the launch was prepared.
 */
async function launchRefusalOf(
  root: string,
  configuration: NodeTestConfiguration,
  plan: BunTestExecutionPlan,
  resolveBun: () => Promise<ResolvedBunRuntime>,
): Promise<unknown> {
  try {
    const launch = await prepareBunTestLaunch(
      root,
      configuration,
      plan,
      resolveBun,
    )
    await removeTestFolder(launch.report.directory)
    return undefined
  } catch (error) {
    return error
  }
}

// protects=AC 3's "runs that one test": the sealed command is `<bun> test --no-install --preload <test bootstrap> --timeout=600000 --reporter=junit --reporter-outfile=<private report> --test-name-pattern=^<titles>$ ./<file>`, in the package's working folder, the titles joined by one space with every regular-expression character escaped and the pattern anchored, and the file named with ./ from the working folder; fails_when=a title's `(`, `)` or `.` widens the pattern, the titles are joined as Vitest 5 joins them (" > "), the pattern is not anchored, the file is named from the root or without ./ (Bun then reads it as a filter), Bun's 5 s default timeout or its automatic install stays on, or the report leaves the run's private folder; no_claim=that Bun selects that one test (the real-Bun tests run the command)
test('a bun-test launch runs the escaped, anchored title pattern on the ./ path of the test from its package folder', async (t) => {
  // Arrange
  const { root, configuration, plan } = await packageTest(t, [
    'slug (v2)',
    'lowers the title.',
  ])

  // Act
  const launch = await prepareBunTestLaunch(
    root,
    configuration,
    plan,
    async () => LEARNER_BUN,
  )
  t.after(() => removeTestFolder(launch.report.directory))

  // Assert
  assert.equal(launch.program, '/Users/learner/.bun/bin/bun')
  assert.equal(launch.workingFolder, join(root, 'packages', 'app'))
  assert.equal(
    launch.report.file,
    join(launch.report.directory, 'bun-report.xml'),
  )
  assert.deepEqual(launch.args, [
    'test',
    '--no-install',
    '--preload',
    BUN_TEST_BOOTSTRAP,
    '--timeout=600000',
    '--reporter=junit',
    `--reporter-outfile=${launch.report.file}`,
    '--test-name-pattern=^slug \\(v2\\) lowers the title\\.$',
    './test/slug.test.ts',
  ])
  assert.match(launch.holdToken, /^[a-f\d]{32}$/)
})

// protects=a run whose package gained a package.json closer to the test between its pre-history plan and its launch is refused instead of running in another folder than the manifest names; fails_when=the launch runs in the planned folder while Bun's own lookup would now start below it, or the refusal is untyped; no_claim=a change made after the launch (Bun reads its folder at start)
test('a bun-test launch whose nearest package.json moved after the plan is refused as a changed plan', async (t) => {
  // Arrange
  const { root, configuration, plan } = await packageTest(t, [
    'slug',
    'lowers the title',
  ])
  await writeFile(
    join(root, 'packages', 'app', 'test', 'package.json'),
    '{ "name": "app-tests", "private": true }\n',
  )

  // Act
  const refusal = await launchRefusalOf(
    root,
    configuration,
    plan,
    async () => LEARNER_BUN,
  )

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    refusal.message,
    "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the nearest package.json is now in packages/app/test, not packages/app); start the test again.",
  )
})

// Value: protects=the run manifest's workingFolderHasBunfig stays true of the launch: a bunfig.toml that appears in the working folder after the plan (its preloads would run before the test), or one the plan saw that is gone, refuses the launch as a changed plan naming which, before anything runs; fails_when=the bunfig.toml comparison is dropped or inverted, so Bun loads a bunfig.toml the manifest says the folder lacks (or runs without one it names), or the refusal names the other change; why_new=Cycle 0156 /gstack-ship Step 7 coverage audit: the changed-plan tests cover a moved package.json, a moved link and a changed Bun, but neither bunfig.toml branch of verifyBunTestPlan; seam=none; no_claim=a bunfig.toml changed after the launch (Bun reads it at its start), or what its preloads do
test('a bun-test launch whose working folder gained or lost its bunfig.toml after the plan is refused as a changed plan', async (t) => {
  // Arrange
  const gained = await packageTest(t, ['slug', 'lowers the title'])
  await writeFile(
    join(gained.root, 'packages', 'app', 'bunfig.toml'),
    '[test]\npreload = ["./test/setup.ts"]\n',
  )
  const lost = await packageTest(t, ['slug', 'lowers the title'])
  const lostBunfig = join(lost.root, 'packages', 'app', 'bunfig.toml')
  await writeFile(lostBunfig, '[test]\npreload = ["./test/setup.ts"]\n')
  const planWithBunfig = await planBunTestExecution({
    root: lost.root,
    testFile: join(lost.root, lost.configuration.testFile),
    resolveBun: async () => LEARNER_BUN,
  })
  await rm(lostBunfig)

  // Act
  const appeared = await launchRefusalOf(
    gained.root,
    gained.configuration,
    gained.plan,
    async () => LEARNER_BUN,
  )
  const gone = await launchRefusalOf(
    lost.root,
    lost.configuration,
    planWithBunfig,
    async () => LEARNER_BUN,
  )

  // Assert
  assert.equal(planWithBunfig.summary.workingFolderHasBunfig, true)
  assert.deepEqual(
    [appeared, gone].map((refusal) =>
      refusal instanceof StudyError
        ? { code: refusal.code, message: refusal.message }
        : refusal,
    ),
    [
      {
        code: 'INVALID_CONFIGURATION',
        message:
          "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (a bunfig.toml appeared in packages/app); start the test again.",
      },
      {
        code: 'INVALID_CONFIGURATION',
        message:
          "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the bunfig.toml of packages/app is gone); start the test again.",
      },
    ],
  )
})

// Value: protects=a bunfig.toml that stays in the working folder from plan to launch is no change: the launch is prepared as planned, in the package folder with the same sealed command; fails_when=the bunfig.toml comparison refuses every working folder that holds one (an inverted or always-true check), so no package with a bunfig.toml could run its tests; why_new=Cycle 0156 /gstack-ship Step 7 rating: the changed-plan tests cover a bunfig.toml that appeared or is gone, but none keeps one in place, so such a check passed the suite; seam=none; no_claim=what the bunfig.toml's own options do in Bun
test('a bun-test launch whose working folder kept its bunfig.toml since the plan is prepared as planned', async (t) => {
  // Arrange
  const { root, configuration } = await packageTest(t, [
    'slug',
    'lowers the title',
  ])
  await writeFile(
    join(root, 'packages', 'app', 'bunfig.toml'),
    '[test]\npreload = ["./test/setup.ts"]\n',
  )
  const planWithBunfig = await planBunTestExecution({
    root,
    testFile: join(root, configuration.testFile),
    resolveBun: async () => LEARNER_BUN,
  })

  // Act
  const launch = await prepareBunTestLaunch(
    root,
    configuration,
    planWithBunfig,
    async () => LEARNER_BUN,
  )
  t.after(() => removeTestFolder(launch.report.directory))

  // Assert
  assert.equal(planWithBunfig.summary.workingFolderHasBunfig, true)
  assert.equal(launch.workingFolder, join(root, 'packages', 'app'))
  assert.deepEqual(launch.args, [
    'test',
    '--no-install',
    '--preload',
    BUN_TEST_BOOTSTRAP,
    '--timeout=600000',
    '--reporter=junit',
    `--reporter-outfile=${launch.report.file}`,
    '--test-name-pattern=^slug lowers the title$',
    './test/slug.test.ts',
  ])
})

// Value: protects=the bunfig.toml Bun reads at the launch is the one the plan saw: a bunfig.toml of the working folder edited between the plan and the launch (its test preload now names another setup file) refuses the launch as a changed plan naming that bunfig.toml, before anything runs; fails_when=the plan records only whether the folder holds a bunfig.toml, so an edit of an existing one runs another test setup than the plan's, unnoticed; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice): the bunfig.toml tests cover one that appeared, one that is gone and one kept unchanged, never one whose bytes changed in place; seam=none; no_claim=a change of a file the bunfig.toml preloads (only the bunfig.toml's own bytes are compared), or an edit after the launch (Bun reads it at its start)
test('a bun-test launch whose working folder’s bunfig.toml was edited after the plan is refused as a changed plan naming it', async (t) => {
  // Arrange
  const { root, configuration } = await packageTest(t, [
    'slug',
    'lowers the title',
  ])
  const bunfig = join(root, 'packages', 'app', 'bunfig.toml')
  await writeFile(bunfig, '[test]\npreload = ["./test/setup.ts"]\n')
  const planWithBunfig = await planBunTestExecution({
    root,
    testFile: join(root, configuration.testFile),
    resolveBun: async () => LEARNER_BUN,
  })
  await writeFile(bunfig, '[test]\npreload = ["./test/other-setup.ts"]\n')

  // Act
  const refusal = await launchRefusalOf(
    root,
    configuration,
    planWithBunfig,
    async () => LEARNER_BUN,
  )

  // Assert
  assert.deepEqual(
    refusal instanceof StudyError
      ? { code: refusal.code, message: refusal.message }
      : refusal,
    {
      code: 'INVALID_CONFIGURATION',
      message:
        "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the bunfig.toml of packages/app now has other content); start the test again.",
    },
  )
})

// Value: protects=the run's look right before it starts Bun covers the second Bun lookup too: a working folder's bunfig.toml the learner saves with another test preload while the launch looks the learner's Bun up again, after the launch's own bunfig.toml check passed, is refused by the check the run makes on the sealed launch right before Bun starts, as a changed plan naming that bunfig.toml; fails_when=the sealed launch carries the bunfig.toml as the launch's first look read it, and nothing reads the file again after the lookup, so Bun starts with the edited preload; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice, Codex P2): the launch compared the bunfig.toml only before the Bun lookup, and the run compared nothing after it; seam=none; no_claim=a bunfig.toml saved once Bun started (Bun has read it then), or a file it preloads (only its own bytes are compared)
test('a bunfig.toml saved with another preload while the launch looks Bun up again is refused by the check right before Bun starts', async (t) => {
  // Arrange
  const { root, configuration } = await packageTest(t, [
    'slug',
    'lowers the title',
  ])
  const bunfig = join(root, 'packages', 'app', 'bunfig.toml')
  await writeFile(bunfig, '[test]\npreload = ["./test/setup.ts"]\n')
  const planWithBunfig = await planBunTestExecution({
    root,
    testFile: join(root, configuration.testFile),
    resolveBun: async () => LEARNER_BUN,
  })
  const bunLookupWhileTheBunfigIsSaved =
    async (): Promise<ResolvedBunRuntime> => {
      await writeFile(bunfig, '[test]\npreload = ["./test/other-setup.ts"]\n')
      return LEARNER_BUN
    }
  const launch = await prepareBunTestLaunch(
    root,
    configuration,
    planWithBunfig,
    bunLookupWhileTheBunfigIsSaved,
  )
  t.after(() => removeTestFolder(launch.report.directory))

  // Act
  const outcome = await verifyBunTestWorkingFolder(launch).then(
    () => 'passed',
    (error: unknown) => error,
  )

  // Assert
  assert.deepEqual(
    outcome instanceof StudyError
      ? { code: outcome.code, message: outcome.message }
      : outcome,
    {
      code: 'INVALID_CONFIGURATION',
      message:
        "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the bunfig.toml of packages/app now has other content); start the test again.",
    },
  )
})

// Value: protects=a package whose bunfig.toml stays as planned still runs on Bun: the launch the sealing returns for a working folder that kept its bunfig.toml passes the check the run makes right before it starts Bun; fails_when=the sealed launch does not carry the plan's content identity of the bunfig.toml, so that check refuses every package that holds one as a bunfig.toml that "now has other content"; why_new=Cycle 0156 /gstack-ship pass 2: the check right before Bun starts is new, and the run's tests seal their launch by hand, so only this test hands it a launch the real sealing made; seam=none; no_claim=what the bunfig.toml's own options do in Bun
test('a bun-test launch whose working folder kept its bunfig.toml passes the check right before Bun starts', async (t) => {
  // Arrange
  const { root, configuration } = await packageTest(t, [
    'slug',
    'lowers the title',
  ])
  await writeFile(
    join(root, 'packages', 'app', 'bunfig.toml'),
    '[test]\npreload = ["./test/setup.ts"]\n',
  )
  const planWithBunfig = await planBunTestExecution({
    root,
    testFile: join(root, configuration.testFile),
    resolveBun: async () => LEARNER_BUN,
  })
  const launch = await prepareBunTestLaunch(
    root,
    configuration,
    planWithBunfig,
    async () => LEARNER_BUN,
  )
  t.after(() => removeTestFolder(launch.report.directory))

  // Act
  const outcome = await verifyBunTestWorkingFolder(launch).then(
    () => 'passed',
    (error: unknown) => error,
  )

  // Assert
  assert.equal(outcome, 'passed')
})

// Value: protects=the test file Bun starts is the one whose testHash the run's history names: a test saved with other content while the launch looks the learner's Bun up again, after the launch's first check of the test file, refuses the launch as a changed plan naming the test file and both hashes, before anything runs; fails_when=the launch's last look at the test file comes before the Bun lookup, so Bun starts bytes that no longer match the testHash and the run can seal complete under the old hash; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice High, Codex P1): every changed-plan test changes the repository before the launch begins, none while it runs, and no check of the test file followed the Bun lookup; seam=none; no_claim=a test saved once the launch's checks ended (the hold's check refuses it: ownedNodeTestRunBun tests), or a module the test file imports
test('a bun-test launch whose test file is saved with other content while Bun is looked up again is refused as a changed plan', async (t) => {
  // Arrange
  const { root, configuration, plan } = await packageTest(t, [
    'slug',
    'lowers the title',
  ])
  const testFile = join(root, 'packages', 'app', 'test', 'slug.test.ts')
  const bunLookupWhileTheTestIsSaved =
    async (): Promise<ResolvedBunRuntime> => {
      await writeFile(testFile, "import { expect, test } from 'bun:test'\n")
      return LEARNER_BUN
    }

  // Act
  const refusal = await launchRefusalOf(
    root,
    configuration,
    plan,
    bunLookupWhileTheTestIsSaved,
  )

  // Assert
  assert.deepEqual(
    refusal instanceof StudyError
      ? { code: refusal.code, message: refusal.message }
      : refusal,
    {
      code: 'INVALID_CONFIGURATION',
      message:
        "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the test file now has SHA-256 c7b305b6a1f7b5e27e0e657c3f667006b01f3f3ea60384da5fb8c9bcd73d6c1f, not its testHash b9230b31ceebd0e78a97040739903938f42379a40444450f157e3254b5f369f5); start the test again.",
    },
  )
})

// Value: protects=the file Bun starts is the file the launch's checks verified: a cited test path that is a link, pointed at another file of the same text while the launch looks the learner's Bun up again, refuses the launch as a changed plan naming the cited path, before anything runs; fails_when=the launch seals the ./ path its first check resolved without resolving the cited path again after the Bun lookup, so the history names a cited path that no longer leads to the file Bun runs; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice High, Codex P1): the link test moves the link before the launch begins, never while it runs; seam=none; no_claim=a link moved once the launch's checks ended (the hold's check refuses it)
test('a bun-test launch whose test file link is pointed at another file while Bun is looked up again is refused as a changed plan', async (t) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-test-link-')),
  )
  t.after(() => removeTestFolder(root))
  const testFolder = join(root, 'packages', 'app', 'test')
  await mkdir(join(root, 'packages', 'app', 'src'), { recursive: true })
  await mkdir(testFolder)
  await writeFile(
    join(root, 'packages', 'app', 'package.json'),
    '{ "name": "app", "private": true }\n',
  )
  await writeFile(join(root, 'packages', 'app', 'src', 'slug.ts'), LIBRARY_TEXT)
  await writeFile(join(testFolder, 'slug-v1.test.ts'), TEST_TEXT)
  await writeFile(join(testFolder, 'slug-v2.test.ts'), TEST_TEXT)
  await symlink('slug-v1.test.ts', join(testFolder, 'slug.test.ts'))
  const configuration = packageConfiguration('packages/app/test/slug.test.ts', [
    'slug',
    'lowers the title',
  ])
  // The plan starts from the real file the pre-history check resolved, as the study environment's check does.
  const { testFile } = await checkNodeTestFiles(root, configuration)
  const plan = await planBunTestExecution({
    root,
    testFile,
    resolveBun: async () => LEARNER_BUN,
  })
  const bunLookupWhileTheLinkMoves = async (): Promise<ResolvedBunRuntime> => {
    await rm(join(testFolder, 'slug.test.ts'))
    await symlink('slug-v2.test.ts', join(testFolder, 'slug.test.ts'))
    return LEARNER_BUN
  }

  // Act
  const refusal = await launchRefusalOf(
    root,
    configuration,
    plan,
    bunLookupWhileTheLinkMoves,
  )

  // Assert
  assert.deepEqual(
    refusal instanceof StudyError
      ? { code: refusal.code, message: refusal.message }
      : refusal,
    {
      code: 'INVALID_CONFIGURATION',
      message:
        "node-test's plan for packages/app/test/slug-v1.test.ts changed while the run was preparing (the test file path packages/app/test/slug.test.ts no longer leads to ./test/slug-v1.test.ts from packages/app); start the test again.",
    },
  )
})

// protects=F27: the file Bun runs is the file the launch's checks verified: a cited test path that is a link, pointed at another file of the same text after the plan, is refused as a changed plan instead of running the planned ./ path while the checks and the history name the new file; fails_when=the launch seals the planned ./test/slug-v1.test.ts after checking slug-v2.test.ts, so Bun runs a file no check verified right before the launch; no_claim=a link changed after the launch (Bun reads the file at its start)
test('a bun-test launch whose test file link points at another file since the plan is refused as a changed plan', async (t) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-test-link-')),
  )
  t.after(() => removeTestFolder(root))
  const testFolder = join(root, 'packages', 'app', 'test')
  await mkdir(join(root, 'packages', 'app', 'src'), { recursive: true })
  await mkdir(testFolder)
  await writeFile(
    join(root, 'packages', 'app', 'package.json'),
    '{ "name": "app", "private": true }\n',
  )
  await writeFile(join(root, 'packages', 'app', 'src', 'slug.ts'), LIBRARY_TEXT)
  await writeFile(join(testFolder, 'slug-v1.test.ts'), TEST_TEXT)
  await writeFile(join(testFolder, 'slug-v2.test.ts'), TEST_TEXT)
  await symlink('slug-v1.test.ts', join(testFolder, 'slug.test.ts'))
  const configuration = packageConfiguration('packages/app/test/slug.test.ts', [
    'slug',
    'lowers the title',
  ])
  // The plan starts from the real file the pre-history check resolved, as the study environment's check does.
  const { testFile } = await checkNodeTestFiles(root, configuration)
  const plan = await planBunTestExecution({
    root,
    testFile,
    resolveBun: async () => LEARNER_BUN,
  })
  await rm(join(testFolder, 'slug.test.ts'))
  await symlink('slug-v2.test.ts', join(testFolder, 'slug.test.ts'))

  // Act
  const refusal = await launchRefusalOf(
    root,
    configuration,
    plan,
    async () => LEARNER_BUN,
  )

  // Assert
  assert.equal(plan.testPath, './test/slug-v1.test.ts')
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    refusal.message,
    "node-test's plan for packages/app/test/slug-v2.test.ts changed while the run was preparing (the test file is now ./test/slug-v2.test.ts from packages/app, not ./test/slug-v1.test.ts); start the test again.",
  )
})

// protects=F28: the Bun that runs is the Bun the plan and the manifest's bunVersion name: a Bun updated, or found at another executable, between the plan and the launch is refused as a changed plan (naming releases, never the path, which can name the learner's home), and a Bun replaced by one older than 1.4.4 is refused with the start's own PREREQUISITE_MISSING sentence; fails_when=the launch runs a Bun it did not ask again, so the history names 1.4.5 for a run of 1.4.6, or an older Bun runs without the minimum check; no_claim=a Bun changed after the launch (the process already runs the binary it started)
test('a bun-test launch whose Bun changed after the plan is refused, and a Bun now older than 1.4.4 is refused as at the start', async (t) => {
  // Arrange
  const { root, configuration, plan } = await packageTest(t, [
    'slug',
    'lowers the title',
  ])
  const updatedBun = async (): Promise<ResolvedBunRuntime> => ({
    executable: '/Users/learner/.bun/bin/bun',
    version: '1.4.6',
  })
  const otherExecutableBun = async (): Promise<ResolvedBunRuntime> => ({
    executable: '/opt/homebrew/bin/bun',
    version: '1.4.5',
  })
  const olderBun = () =>
    requireBunTestRuntime(
      async () =>
        `${JSON.stringify({ version: '1.4.3', executable: '/Users/learner/.bun/bin/bun' })}\n`,
      '/Users/learner',
    )

  // Act
  const updated = await launchRefusalOf(root, configuration, plan, updatedBun)
  const otherExecutable = await launchRefusalOf(
    root,
    configuration,
    plan,
    otherExecutableBun,
  )
  const older = await launchRefusalOf(root, configuration, plan, olderBun)

  // Assert
  assert.deepEqual(
    [updated, otherExecutable, older].map((refusal) =>
      refusal instanceof StudyError
        ? { code: refusal.code, message: refusal.message }
        : refusal,
    ),
    [
      {
        code: 'INVALID_CONFIGURATION',
        message:
          "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the Bun found is now 1.4.6, not 1.4.5); start the test again.",
      },
      {
        code: 'INVALID_CONFIGURATION',
        message:
          "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the Bun found is now another executable of 1.4.5); start the test again.",
      },
      {
        code: 'PREREQUISITE_MISSING',
        message:
          'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) is 1.4.3, so nothing was launched.',
      },
    ],
  )
})
