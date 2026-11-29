import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { BUN_TEST_BOOTSTRAP } from '../bunTestBootstrapPath'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { planBunTestExecution } from '../utils/planBunTestExecution'
import { prepareBunTestLaunch } from '../utils/prepareBunTestLaunch'

import { removeTestFolder } from './utils/removeTestFolder'

const LIBRARY_TEXT =
  'export function slugify(title: string): string {\n  return title.toLowerCase()\n}\n'
const TEST_TEXT = "import { test } from 'bun:test'\n"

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
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: { bookId: 'slug', revision: 1, nodeId: 'slugify', anchorIndex: 0 },
    testFile: 'packages/app/test/slug.test.ts',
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
  const plan = await planBunTestExecution({
    root,
    testFile: join(root, configuration.testFile),
    resolveBun: async () => ({
      executable: '/Users/learner/.bun/bin/bun',
      version: '1.4.5',
    }),
  })
  return { root, configuration, plan }
}

// protects=AC 3's "runs that one test": the sealed command is `<bun> test --no-install --preload <test bootstrap> --timeout=600000 --reporter=junit --reporter-outfile=<private report> --test-name-pattern=^<titles>$ ./<file>`, in the package's working folder, the titles joined by one space with every regular-expression character escaped and the pattern anchored, and the file named with ./ from the working folder; fails_when=a title's `(`, `)` or `.` widens the pattern, the titles are joined as Vitest 5 joins them (" > "), the pattern is not anchored, the file is named from the root or without ./ (Bun then reads it as a filter), Bun's 5 s default timeout or its automatic install stays on, or the report leaves the run's private folder; no_claim=that Bun selects that one test (the real-Bun tests run the command)
test('a bun-test launch runs the escaped, anchored title pattern on the ./ path of the test from its package folder', async (t) => {
  // Arrange
  const { root, configuration, plan } = await packageTest(t, [
    'slug (v2)',
    'lowers the title.',
  ])

  // Act
  const launch = await prepareBunTestLaunch(root, configuration, plan)
  t.after(() => rm(launch.report.directory, { recursive: true, force: true }))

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
  const refusal = await prepareBunTestLaunch(root, configuration, plan).then(
    () => undefined,
    (error: unknown) => error,
  )

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    refusal.message,
    "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the nearest package.json is now in packages/app/test, not packages/app); start the test again.",
  )
})
