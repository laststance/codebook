import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import vm from 'node:vm'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import * as constants from '../constants'
import {
  API_VERSION,
  EXPO_WEB_58_MINIMUM_API,
  NODE_TEST_MINIMUM_VITEST_MAJOR,
  VITEST_3_MINIMUM_API,
} from '../constants'
import { StudyError } from '../errors'
import {
  nodeTestConfigSchema,
  type NodeTestConfiguration,
} from '../nodeTestConfigSchemas'
import type * as OwnedNodeTestRunModule from '../ownedNodeTestRun'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { ListVitestTestFilesRequest } from '../utils/listVitestTestFiles'
import { planNodeTestExecution } from '../utils/planNodeTestExecution'
import {
  prepareNodeTestLaunch,
  verifyVitestWorkspaceBasis,
} from '../utils/prepareNodeTestLaunch'
import { readVitestPrerequisite } from '../utils/readVitestPrerequisite'
import {
  assertVitestProjectSupportedForVersion,
  formatVitestProjectOption,
  isBeforeVitestRemoveQuotes,
} from '../utils/vitestProjectOption'
import {
  parseVitestFrameEvaluateResult,
  parseVitestTestWindow,
  VITEST_TEST_WINDOW_EXPRESSION,
  VITEST_TEST_WINDOW_JSON_EXPRESSION,
} from '../utils/vitestTestWindow'

import { loadModule } from './utils/loadModule'
import { readBundledSkillFile } from './utils/readBundledSkillFile'
import { removeTestFolder } from './utils/removeTestFolder'
import { ROOT_MODE_EXECUTION } from './utils/rootModeExecutionPlan'

/** Creates a temp repository directory cleaned up after the test finishes. */
async function makeRepo(context: TestContext, prefix = 'codebook-vitest3-') {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  context.after(() => removeTestFolder(dir))
  return dir
}

/** Writes one file creating parent directories automatically. */
async function put(file: string, content = ''): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content)
}

/** Installs a fake Vitest package at `<folder>/node_modules/vitest`. */
async function installVitest(
  root: string,
  folder: string,
  version: string,
): Promise<void> {
  const dir = join(root, folder, 'node_modules', 'vitest')
  await put(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'vitest', version }),
  )
  await put(join(dir, 'vitest.mjs'), 'export {}\n')
}

/** Asserts that `action` rejects with a `StudyError` and returns it. */
async function expectStudyError(
  action: () => Promise<unknown>,
): Promise<StudyError> {
  try {
    await action()
  } catch (error) {
    assert.ok(
      error instanceof StudyError,
      `Expected StudyError, got ${String(error)}`,
    )
    return error
  }
  assert.fail('Expected StudyError rejection')
}

// Value: protects=Vitest 3.0.0 through 5.x resolve as usable while Vitest 2.x is refused as too-old; fails_when=Vitest 3.0.0/3.1.4/3.2.x is rejected or 2.1.8 is accepted; seam=real files
test('accepts Vitest 3.0.0, 3.0.7, 3.0.8, 3.1.4, 3.2.4, 4.1.11, and 5.0.2 while refusing 2.1.8', async (context) => {
  // Arrange / Act / Assert
  assert.equal(API_VERSION, '1.65')
  assert.equal(VITEST_3_MINIMUM_API, '1.61')
  assert.equal(NODE_TEST_MINIMUM_VITEST_MAJOR, 3)
  for (const version of [
    '3.0.0',
    '3.0.7',
    '3.0.8',
    '3.1.4',
    '3.2.4',
    '4.1.11',
    '5.0.2',
  ]) {
    const root = await makeRepo(context, `codebook-v${version}-`)
    await installVitest(root, '.', version)
    const result = await readVitestPrerequisite(root, root)
    assert.equal(result.state, 'usable', version)
    assert.equal(result.version, version)
    assert.equal(result.major, Number.parseInt(version, 10))
  }
  const tooOld = await makeRepo(context, 'codebook-v2-')
  await installVitest(tooOld, '.', '2.1.8')
  assert.deepEqual(await readVitestPrerequisite(tooOld, tooOld), {
    state: 'too-old',
    version: '2.1.8',
  })
})

// Value: protects=explicit mixed-version monorepo root-claim precedence when repository root holds Vitest 3.x and nested package holds Vitest 5.x across root listing counts 0, 1, and >1; fails_when=root claim skips Vitest 3, selects wrong separator, or picks wrong executable; seam=real files + prepareNodeTestLaunch
test('enforces root-claim precedence across counts 0, 1, and 2 in a mixed-version Vitest 3 root / Vitest 5 package monorepo', async (context) => {
  // Arrange
  const root = await makeRepo(context, 'codebook-mixed-v3-v5-')
  const testContent = 'export const t = 1\n'
  const srcContent = 'export const x = 1\n'
  await put(join(root, 'vitest.config.ts'), 'export default {}\n')
  await put(join(root, 'apps/api/vitest.config.ts'), 'export default {}\n')
  await put(join(root, 'apps/api/src/domain.test.ts'), testContent)
  await put(join(root, 'apps/api/src/domain.ts'), srcContent)
  await installVitest(root, '.', '3.1.4')
  await installVitest(root, 'apps/api', '5.0.1')
  const citedReal = join(root, 'apps/api/src/domain.test.ts')
  const config = nodeTestConfigSchema.parse({
    version: 1,
    adapter: 'vitest-node',
    book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
    testFile: 'apps/api/src/domain.test.ts',
    testTitles: ['cart', 'adds'],
    testHash: sha256(testContent),
    source: {
      path: 'apps/api/src/domain.ts',
      hash: sha256(srcContent),
      line: 1,
      column: 1,
    },
    inspections: [{ path: 'x', mode: 'value', required: true }],
  })

  // Act 1: root lists 0 matches -> package Vitest 5.0.1 wins with ' > ' separator
  const planZero = await planNodeTestExecution({
    root,
    testFile: citedReal,
    declaredTestFile: 'apps/api/src/domain.test.ts',
    listRootClaim: async () => ({ outcome: 'listed', files: [] }),
  })
  const launchZero = await prepareNodeTestLaunch(
    root,
    config,
    async (req) => (req.vitestRoot === root ? [] : [{ file: citedReal }]),
    planZero,
  )
  context.after(() => removeTestFolder(launchZero.report.directory))

  // Act 2: root lists 1 match -> root Vitest 3.1.4 wins with space ' ' separator
  const planOne = await planNodeTestExecution({
    root,
    testFile: citedReal,
    declaredTestFile: 'apps/api/src/domain.test.ts',
    listRootClaim: async () => ({
      outcome: 'listed',
      files: [{ file: citedReal }],
    }),
  })
  const launchOne = await prepareNodeTestLaunch(
    root,
    config,
    async () => [{ file: citedReal }],
    planOne,
  )
  context.after(() => removeTestFolder(launchOne.report.directory))

  // Act 3: root lists 2 matches (several projects) -> package Vitest 5.0.1 wins
  const planMany = await planNodeTestExecution({
    root,
    testFile: citedReal,
    declaredTestFile: 'apps/api/src/domain.test.ts',
    listRootClaim: async () => ({
      outcome: 'listed',
      files: [
        { file: citedReal, projectName: 'pg' },
        { file: citedReal, projectName: 'sqlite' },
      ],
    }),
  })

  // Assert
  assert.equal(planZero.summary.vitestRoot, 'apps/api')
  assert.equal(planZero.summary.rootClaim, 'not-selected')
  assert.equal(planZero.vitest.version, '5.0.1')
  assert.ok(launchZero.args.includes('--testNamePattern=^cart > adds$'))

  assert.equal(planOne.summary.vitestRoot, '.')
  assert.equal(planOne.summary.rootClaim, 'selected-once')
  assert.equal(planOne.vitest.version, '3.1.4')
  assert.ok(launchOne.args.includes('--testNamePattern=^cart adds$'))

  assert.equal(planMany.summary.vitestRoot, 'apps/api')
  assert.equal(planMany.summary.rootClaim, 'several-projects')
  assert.equal(planMany.vitest.version, '5.0.1')
})

// Value: protects=Vitest 3 workspace configs (vitest.workspace.* and vitest.projects.*) participate in workspace-only root discovery, root claims, implicit project roots, refused directory/outside links, config-identity drift checks, and dual-pass file-filter exclusion; fails_when=workspace files are ignored by readVitestConfigEntries; seam=real files
test('discovers Vitest 3 workspace configs, detects workspace drift, refuses workspace folders, and confirms exclusions with projectName', async (context) => {
  // Arrange: workspace-only root with vitest.workspace.ts and nested package vitest.config.ts
  const root = await makeRepo(context, 'codebook-v3-workspace-')
  const testContent = 'export const a = 1\n'
  const srcContent = 'export const b = 1\n'
  await put(
    join(root, 'vitest.workspace.ts'),
    'export default ["packages/*"]\n',
  )
  await put(join(root, 'packages/pg/vitest.config.ts'), 'export default {}\n')
  await put(join(root, 'packages/pg/test.ts'), testContent)
  await put(join(root, 'packages/pg/test-ssr.ts'), testContent)
  await put(join(root, 'packages/pg/query.ts'), srcContent)
  await installVitest(root, '.', '3.1.4')
  const citedReal = join(root, 'packages/pg/test.ts')
  const siblingReal = join(root, 'packages/pg/test-ssr.ts')
  const config = nodeTestConfigSchema.parse({
    version: 1,
    adapter: 'vitest-node',
    book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
    testFile: 'packages/pg/test.ts',
    testTitles: ['pg', 'queries'],
    testHash: sha256(testContent),
    project: 'pg',
    source: {
      path: 'packages/pg/query.ts',
      hash: sha256(srcContent),
      line: 1,
      column: 1,
    },
    inspections: [{ path: 'b', mode: 'value', required: true }],
  })

  // Act 1: implicit project root finds workspace-only root (vitest.workspace.ts)
  const projectPlan = await planNodeTestExecution({
    root,
    testFile: citedReal,
    declaredTestFile: 'packages/pg/test.ts',
    project: 'pg',
    listRootClaim: async () => {
      throw new Error('explicit project must not call listRootClaim')
    },
  })
  assert.equal(projectPlan.summary.vitestRoot, '.')
  assert.deepEqual(projectPlan.summary.vitestConfigFiles, [
    'vitest.workspace.ts',
  ])

  // Act 2: file-filter collision (test.ts + test-ssr.ts) runs 2 listings and verifies exact projectName
  const listCalls: ListVitestTestFilesRequest[] = []
  const launch = await prepareNodeTestLaunch(
    root,
    config,
    async (req) => {
      listCalls.push(req)
      return req.excludes.length === 0
        ? [
            { file: citedReal, projectName: 'pg' },
            { file: siblingReal, projectName: 'pg' },
          ]
        : [{ file: citedReal, projectName: 'pg' }]
    },
    projectPlan,
  )
  context.after(() => removeTestFolder(launch.report.directory))
  assert.equal(listCalls.length, 2)
  assert.equal(listCalls[0]?.project, 'pg')
  assert.equal(listCalls[1]?.excludes.length, 1)
  assert.ok(launch.args.includes('--project=pg'))
  // Vitest 3 gives its worker's calls 60 seconds, which each pause then ends.
  assert.equal(launch.hasWorkerCallDeadlines, true)

  // Act 3: adding vitest.projects.json between planning and launch is caught as drift
  await put(join(root, 'vitest.projects.json'), '["packages/*"]\n')
  const driftErr = await expectStudyError(() =>
    prepareNodeTestLaunch(
      root,
      config,
      async () => [{ file: citedReal, projectName: 'pg' }],
      projectPlan,
    ),
  )
  assert.equal(driftErr.code, 'INVALID_CONFIGURATION')
  assert.match(driftErr.message, /vitest\.projects\.json/)

  // Act 4: directory named vitest.workspace.ts refuses start with PREREQUISITE_MISSING
  const badRoot = await makeRepo(context, 'codebook-v3-ws-dir-')
  await mkdir(join(badRoot, 'vitest.workspace.ts'), { recursive: true })
  await put(join(badRoot, 'a.test.ts'), 'export {}\n')
  await installVitest(badRoot, '.', '3.1.4')
  const dirErr = await expectStudyError(() =>
    planNodeTestExecution({
      root: badRoot,
      testFile: join(badRoot, 'a.test.ts'),
      declaredTestFile: 'a.test.ts',
      listRootClaim: async () => ({ outcome: 'listed', files: [] }),
    }),
  )
  assert.equal(dirErr.code, 'PREREQUISITE_MISSING')
  assert.match(dirErr.message, /vitest\.workspace\.ts/)

  // Act 5: root-claim basis hashes vitest.workspace.ts so editing its content after planning triggers changed-plan refusal
  const rootClaimRepo = await makeRepo(context, 'codebook-v3-ws-hash-')
  await put(join(rootClaimRepo, 'vitest.workspace.ts'), 'export default []\n')
  await put(
    join(rootClaimRepo, 'packages/a/vitest.config.ts'),
    'export default {}\n',
  )
  await put(join(rootClaimRepo, 'packages/a/a.test.ts'), testContent)
  await put(join(rootClaimRepo, 'packages/a/a.ts'), srcContent)
  await installVitest(rootClaimRepo, '.', '3.1.4')
  await installVitest(rootClaimRepo, 'packages/a', '3.1.4')
  const rcCited = join(rootClaimRepo, 'packages/a/a.test.ts')
  const rcPlan = await planNodeTestExecution({
    root: rootClaimRepo,
    testFile: rcCited,
    declaredTestFile: 'packages/a/a.test.ts',
    listRootClaim: async () => ({ outcome: 'listed', files: [] }),
  })
  await put(
    join(rootClaimRepo, 'vitest.workspace.ts'),
    'export default ["packages/a"]\n',
  )
  const rcDriftErr = await expectStudyError(() =>
    prepareNodeTestLaunch(
      rootClaimRepo,
      nodeTestConfigSchema.parse({
        version: 1,
        adapter: 'vitest-node',
        book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
        testFile: 'packages/a/a.test.ts',
        testTitles: ['a'],
        testHash: sha256(testContent),
        source: {
          path: 'packages/a/a.ts',
          hash: sha256(srcContent),
          line: 1,
          column: 1,
        },
        inspections: [{ path: 'b', mode: 'value', required: true }],
      }),
      async () => [{ file: rcCited }],
      rcPlan,
    ),
  )
  assert.equal(rcDriftErr.code, 'INVALID_CONFIGURATION')
  assert.match(
    rcDriftErr.message,
    /config files at the repository root changed/,
  )

  // Act 6: symlinked vitest.projects.json leaving repo is refused
  const symlinkRepo = await makeRepo(context, 'codebook-v3-ws-link-')
  const outsideDir = await makeRepo(context, 'codebook-v3-ws-outside-')
  await put(join(outsideDir, 'outside.json'), '[]\n')
  await symlink(
    join(outsideDir, 'outside.json'),
    join(symlinkRepo, 'vitest.projects.json'),
  )
  await put(join(symlinkRepo, 'a.test.ts'), 'export {}\n')
  await installVitest(symlinkRepo, '.', '3.1.4')
  const linkErr = await expectStudyError(() =>
    planNodeTestExecution({
      root: symlinkRepo,
      testFile: join(symlinkRepo, 'a.test.ts'),
      declaredTestFile: 'a.test.ts',
      listRootClaim: async () => ({ outcome: 'listed', files: [] }),
    }),
  )
  assert.equal(linkErr.code, 'PREREQUISITE_MISSING')
  assert.match(linkErr.message, /vitest\.projects\.json/)
})

// Value: protects=Vitest 3.0.0-3.0.7 CLI removeQuotes() boundary refuses numeric and quote-wrapped --project names while permitting ordinary names across 3.0.0+ and quoted names on 3.0.8+; fails_when=3.0.7 sends quoted --project="01" literally or ordinary names are blocked on 3.0.0; seam=pure version boundary + planNodeTestExecution
test('enforces the Vitest 3.0.8 CLI boundary for numeric and quote-wrapped --project names', async (context) => {
  // Arrange / Act / Assert: pure version checks (including prerelease SemVer and < 3 majors)
  assert.equal(isBeforeVitestRemoveQuotes('2.1.8'), true)
  assert.equal(isBeforeVitestRemoveQuotes('3.0.0'), true)
  assert.equal(isBeforeVitestRemoveQuotes('3.0.7'), true)
  assert.equal(isBeforeVitestRemoveQuotes('3.0.8-beta.1'), true)
  assert.equal(isBeforeVitestRemoveQuotes('3.0.8'), false)
  assert.equal(isBeforeVitestRemoveQuotes('3.0.8+build.1'), false)
  assert.equal(isBeforeVitestRemoveQuotes('3.1.4'), false)
  assert.equal(isBeforeVitestRemoveQuotes('4.1.11'), false)
  assert.equal(isBeforeVitestRemoveQuotes('5.0.2'), false)

  // Ordinary project names pass on 3.0.0 and 3.0.7
  assertVitestProjectSupportedForVersion('unit', '3.0.0')
  assertVitestProjectSupportedForVersion('pg', '3.0.7')
  // Numeric / quote-wrapped names pass on 3.0.8+
  assertVitestProjectSupportedForVersion('01', '3.0.8')
  assertVitestProjectSupportedForVersion('"quoted"', '3.1.4')
  assert.equal(formatVitestProjectOption('01'), '--project="01"')
  assert.equal(formatVitestProjectOption('unit'), '--project=unit')

  // Planning against real 3.0.7 refuses numeric '01' and quote-wrapped '"unit"' while accepting 'unit'
  const repo307 = await makeRepo(context, 'codebook-v307-')
  await put(join(repo307, 'vitest.config.ts'), 'export default {}\n')
  await put(join(repo307, 'a.test.ts'), 'export {}\n')
  await installVitest(repo307, '.', '3.0.7')
  const errNumeric = await expectStudyError(() =>
    planNodeTestExecution({
      root: repo307,
      testFile: join(repo307, 'a.test.ts'),
      declaredTestFile: 'a.test.ts',
      project: '01',
      listRootClaim: async () => ({ outcome: 'listed', files: [] }),
    }),
  )
  assert.equal(errNumeric.code, 'INVALID_CONFIGURATION')
  assert.match(errNumeric.message, /Vitest 3\.0\.8 or later/)

  const errQuoted = await expectStudyError(() =>
    planNodeTestExecution({
      root: repo307,
      testFile: join(repo307, 'a.test.ts'),
      declaredTestFile: 'a.test.ts',
      project: "'unit'",
      listRootClaim: async () => ({ outcome: 'listed', files: [] }),
    }),
  )
  assert.equal(errQuoted.code, 'INVALID_CONFIGURATION')
  assert.match(errQuoted.message, /Vitest 3\.0\.8 or later/)

  const okOrdinary = await planNodeTestExecution({
    root: repo307,
    testFile: join(repo307, 'a.test.ts'),
    declaredTestFile: 'a.test.ts',
    project: 'unit',
    listRootClaim: async () => ({ outcome: 'listed', files: [] }),
  })
  assert.equal(okOrdinary.explicitProject, 'unit')
})

// Value: protects=VITEST_TEST_WINDOW_EXPRESSION distinguishes active test bodies, nested describes, colliding titles, hooks (beforeAll/afterAll/beforeEach/afterEach/onTestFinished), module load, and absent worker state; fails_when=hook or colliding test reports as the cited test; seam=real V8 vm execution
test('VITEST_TEST_WINDOW_EXPRESSION classifies hooks, colliding titles, nested suites, and absent worker state accurately', () => {
  // Arrange
  const evalWithWorker = (worker: unknown) => {
    const context = vm.createContext({ __vitest_worker__: worker })
    return parseVitestTestWindow(
      vm.runInContext(VITEST_TEST_WINDOW_EXPRESSION, context),
    )
  }
  const fileNode: Record<string, unknown> = {
    type: 'suite',
    name: 'cart.test.ts',
    filepath: '/repo/src/cart.test.ts',
  }
  const cartSuite = {
    type: 'suite',
    name: 'cart',
    file: fileNode,
    suite: fileNode,
  }

  // Act & Assert: absent worker
  assert.deepEqual(evalWithWorker(undefined), {
    kind: 'absent',
    workerUnavailable: true,
    reason:
      'Vitest worker state (__vitest_worker__) is unavailable in this runtime context',
  })
  // Module load / top-level suite
  assert.deepEqual(evalWithWorker({ current: fileNode }), {
    kind: 'outside',
    phase: 'outside',
  })
  // beforeAll hook on file suite
  assert.deepEqual(
    evalWithWorker({
      current: {
        ...fileNode,
        result: { state: 'run', hooks: { beforeAll: 'run' } },
      },
    }),
    { kind: 'outside', phase: 'hook' },
  )
  // beforeEach hook on test
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'adds',
        file: fileNode,
        suite: cartSuite,
        result: { state: 'run', hooks: { beforeEach: 'run' } },
      },
    }),
    { kind: 'outside', phase: 'beforeEach' },
  )
  // afterEach hook on test
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'adds',
        file: fileNode,
        suite: cartSuite,
        result: {
          state: 'pass',
          hooks: { beforeEach: 'pass', afterEach: 'run' },
        },
      },
    }),
    { kind: 'outside', phase: 'afterEach' },
  )
  // onTestFinished (result.state === 'pass')
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'adds',
        file: fileNode,
        suite: cartSuite,
        result: { state: 'pass' },
      },
    }),
    { kind: 'outside', phase: 'hook' },
  )
  // Active test body inside describe('cart') -> ['cart', 'adds']
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'adds',
        file: fileNode,
        suite: cartSuite,
        result: {
          state: 'run',
          repeatCount: 0,
          retryCount: 0,
          hooks: { beforeEach: 'pass' },
        },
      },
    }),
    {
      kind: 'test',
      titlePath: ['cart', 'adds'],
      filepath: '/repo/src/cart.test.ts',
    },
  )
  // Colliding top-level test -> ['cart adds'] (distinct from ['cart', 'adds']!)
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'cart adds',
        file: fileNode,
        result: { state: 'run', repeatCount: 0, retryCount: 0 },
      },
    }),
    {
      kind: 'test',
      titlePath: ['cart adds'],
      filepath: '/repo/src/cart.test.ts',
    },
  )
  // Vitest 4/5 aroundEach setup before onBeforeTryTask sets repeatCount -> outside hook
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'adds',
        file: fileNode,
        suite: cartSuite,
        result: { state: 'run', retryCount: 0 },
      },
    }),
    { kind: 'outside', phase: 'hook' },
  )
  // Retry attempt 1+ with hooks.afterEach === 'run' (for example repeats: 1, retry: 2 inside afterEach) fails closed as absent rather than capturing the hook
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'adds',
        file: fileNode,
        suite: cartSuite,
        repeats: 1,
        retry: 2,
        result: {
          state: 'run',
          repeatCount: 0,
          retryCount: 1,
          hooks: { beforeEach: 'pass', afterEach: 'run' },
        },
      },
    }),
    {
      kind: 'absent',
      reason:
        'Vitest worker state cannot distinguish an active afterEach hook from a retried or repeated test body',
    },
  )
  // onTestFinished / onTestFailed during repeats: 1, retry: 2 (even with state === 'run' and retryCount === 1) is detected via Vitest's callTestHooks context guard
  const finishHookContext = Object.assign(() => undefined, {
    onTestFinished: () => {
      throw new Error('Cannot call "onTestFinished" inside a test hook.')
    },
  })
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'adds',
        file: fileNode,
        suite: cartSuite,
        repeats: 1,
        retry: 2,
        context: finishHookContext,
        result: {
          state: 'run',
          repeatCount: 0,
          retryCount: 1,
          hooks: { beforeEach: 'pass', afterEach: 'pass' },
        },
      },
    }),
    { kind: 'outside', phase: 'hook' },
  )
  // Concurrent test or concurrent enclosing suite fails closed as absent because __vitest_worker__.current is shared across concurrent tasks
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'buy x',
        concurrent: true,
        file: fileNode,
        suite: cartSuite,
        result: { state: 'run', repeatCount: 0, retryCount: 0 },
      },
    }),
    {
      kind: 'absent',
      reason:
        'Vitest worker state is shared across concurrent tests and cannot confirm the paused test identity',
    },
  )
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'buy x',
        file: fileNode,
        suite: { ...cartSuite, concurrent: true },
        result: { state: 'run', repeatCount: 0, retryCount: 0 },
      },
    }),
    {
      kind: 'absent',
      reason:
        'Vitest worker state is shared across concurrent tests and cannot confirm the paused test identity',
    },
  )
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'suite',
        name: 'cart',
        tasks: [
          {
            type: 'test',
            name: 'buy x',
            concurrent: true,
            result: { state: 'run' },
          },
        ],
      },
    }),
    {
      kind: 'absent',
      reason:
        'Vitest worker state is shared across concurrent tests and cannot confirm the paused test identity',
    },
  )
  // Unset cur.result (onBeforeRunTask before runTest initializes result) -> outside hook
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'adds',
        file: fileNode,
        suite: cartSuite,
      },
    }),
    { kind: 'outside', phase: 'hook' },
  )
  // Failed state (expect.soft vs aroundEach teardown / beforeEach cleanup) fails closed as absent rather than capturing teardown or silently skipping
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'soft',
        file: fileNode,
        suite: cartSuite,
        result: { state: 'fail', repeatCount: 0, retryCount: 0 },
      },
    }),
    {
      kind: 'absent',
      reason:
        'Vitest worker state cannot distinguish a failed soft assertion inside the test body from post-test cleanup or aroundEach teardown',
    },
  )
  // Repeated test (repeats: 1, retry: 0, state: 'run', repeatCount: 0, beforeEach: 'pass') fails closed as absent because Vitest 5 aroundEach setup for repeat 1+ shares this exact worker state
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'repeated',
        repeats: 1,
        retry: 0,
        file: fileNode,
        suite: cartSuite,
        result: {
          state: 'run',
          repeatCount: 0,
          retryCount: 0,
          hooks: { beforeEach: 'pass' },
        },
      },
    }),
    {
      kind: 'absent',
      reason:
        'Vitest worker state cannot distinguish a repeated test body from post-test cleanup or aroundEach hooks',
    },
  )
  // Second repeat (repeatCount: 1, state: 'pass') and retry attempt 1+ (retryCount: 1, state: 'run') fail closed as absent so aroundEach setup/teardown is never captured
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'repeated',
        repeats: 1,
        file: fileNode,
        suite: cartSuite,
        result: { state: 'pass', repeatCount: 1, retryCount: 0 },
      },
    }),
    {
      kind: 'absent',
      reason:
        'Vitest worker state cannot distinguish a retried or repeated test body from post-test cleanup or aroundEach hooks',
    },
  )
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'retried',
        retry: 1,
        file: fileNode,
        suite: cartSuite,
        result: { state: 'run', repeatCount: 0, retryCount: 1 },
      },
    }),
    {
      kind: 'absent',
      reason:
        'Vitest worker state cannot distinguish a retried or repeated test body from post-test cleanup or aroundEach hooks',
    },
  )
  // Concurrent suite during beforeAll and non-concurrent suite with a running concurrent child after expect.soft (no duration) both fail closed as absent
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'suite',
        name: 's1',
        concurrent: true,
        result: { state: 'run', hooks: { beforeAll: 'run' } },
      },
    }),
    {
      kind: 'absent',
      reason:
        'Vitest worker state is shared across concurrent tests and cannot confirm the paused test identity',
    },
  )
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'suite',
        name: 'cart',
        tasks: [
          {
            type: 'test',
            name: 'soft-concurrent',
            concurrent: true,
            result: { state: 'fail' },
          },
        ],
      },
    }),
    {
      kind: 'absent',
      reason:
        'Vitest worker state is shared across concurrent tests and cannot confirm the paused test identity',
    },
  )
  // Shadowed Function, Object.keys spy, Array.prototype.indexOf spy, and shadowed Array/Set/String/Boolean never break evaluation or trigger user spies
  let objectKeysCalled = false
  let arrayIndexOfCalled = false
  const shadowedCtx = Object.assign(() => undefined, {
    task: {},
  })
  const shadowedSandbox: Record<string, unknown> = {
    Function: () => () => undefined,
    Array: null,
    Set: null,
    String: null,
    Boolean: null,
    Object: {
      keys: () => {
        objectKeysCalled = true
        throw new Error('Object.keys must not be called')
      },
    },
    __vitest_worker__: {
      current: {
        type: 'test',
        name: 'shadowed',
        context: shadowedCtx,
        file: fileNode,
        result: { state: 'run', repeatCount: 0, retryCount: 0 },
      },
    },
  }
  const vmCtx = vm.createContext(shadowedSandbox)
  vm.runInContext(
    `[].constructor.prototype.indexOf = function() { __markIndexOf(); return -1; }`,
    Object.assign(vmCtx, {
      __markIndexOf: (): void => {
        arrayIndexOfCalled = true
      },
    }),
  )
  assert.deepEqual(
    parseVitestTestWindow(
      vm.runInContext(VITEST_TEST_WINDOW_EXPRESSION, vmCtx),
    ),
    {
      kind: 'test',
      titlePath: ['shadowed'],
      filepath: '/repo/src/cart.test.ts',
    },
  )
  assert.equal(objectKeysCalled, false)
  assert.equal(arrayIndexOfCalled, false)
  // Pure frame serializer produces valid JSON without calling JSON.stringify and round-trips real vscode-js-debug quoteStringValue escaping (backslash + quote escaping) for emoji, Windows paths, newlines, and quotes without embedded double quotes
  const quoteJsDebug = (value: string, quote: "'" | '`'): string =>
    `${quote}${value.replace(new RegExp(`[${quote}\\\\]`, 'g'), '\\$&')}${quote}`
  const serializeInVm = (name: string, filepath: string): string => {
    let stringifyCalled = false
    const raw = vm.runInNewContext(VITEST_TEST_WINDOW_JSON_EXPRESSION, {
      JSON: {
        stringify: () => {
          stringifyCalled = true
          throw new Error('JSON.stringify must not be called')
        },
      },
      __vitest_worker__: {
        current: {
          type: 'test',
          name,
          file: { type: 'suite', filepath },
          result: { state: 'run', repeatCount: 0, retryCount: 0 },
        },
      },
    }) as string
    assert.equal(stringifyCalled, false)
    return raw
  }
  for (const [name, filepath, quote] of [
    ['adds 😀', '/repo/src/cart.test.ts', "'"],
    ['handles a\\b\nc', 'C:\\repo\\src\\cart.test.ts', "'"],
    ["doesn't fail 😀", 'C:\\repo\\src\\cart.test.ts', '`'],
    ['say "hi" 😀', 'C:\\repo\\cart.test.ts', "'"],
  ] as const) {
    const raw = serializeInVm(name, filepath)
    assert.deepEqual(parseVitestFrameEvaluateResult(quoteJsDebug(raw, quote)), {
      kind: 'test',
      titlePath: [name],
      filepath,
    })
    assert.deepEqual(parseVitestFrameEvaluateResult(JSON.stringify(raw)), {
      kind: 'test',
      titlePath: [name],
      filepath,
    })
  }
  // Vitest 3 repeats > 0 + retry > 0 post-test cleanup / onTestFinished (state still 'run' after afterEach passed on attempt 0) -> outside hook
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'adds',
        file: fileNode,
        suite: cartSuite,
        result: {
          state: 'run',
          repeatCount: 0,
          retryCount: 0,
          hooks: { beforeEach: 'pass', afterEach: 'pass' },
        },
      },
    }),
    { kind: 'outside', phase: 'hook' },
  )
  // Cyclic task.suite fails closed as absent rather than returning a truncated titlePath
  const cyclicSuite: Record<string, unknown> = {
    type: 'suite',
    name: 'loop',
    file: fileNode,
  }
  cyclicSuite.suite = cyclicSuite
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'adds',
        file: fileNode,
        suite: cyclicSuite,
        result: { state: 'run', repeatCount: 0 },
      },
    }),
    {
      kind: 'absent',
      reason: 'Vitest task chain is cyclic or exceeds maximum nesting depth',
    },
  )
  // Nesting depth >= 64 fails closed as absent rather than silently truncating
  let deepSuite: Record<string, unknown> = fileNode
  for (let i = 0; i < 65; i++)
    deepSuite = {
      type: 'suite',
      name: `s${i}`,
      file: fileNode,
      suite: deepSuite,
    }
  assert.deepEqual(
    evalWithWorker({
      current: {
        type: 'test',
        name: 'deep',
        file: fileNode,
        suite: deepSuite,
        result: { state: 'run', repeatCount: 0 },
      },
    }),
    {
      kind: 'absent',
      reason: 'Vitest task chain is cyclic or exceeds maximum nesting depth',
    },
  )
  // DAP evaluate string wrapper parser handles single/double quotes and rejects malformed JSON
  assert.deepEqual(
    parseVitestFrameEvaluateResult(
      `'{"kind":"test","titlePath":["cart","adds"],"filepath":"/repo/src/cart.test.ts"}'`,
    ),
    {
      kind: 'test',
      titlePath: ['cart', 'adds'],
      filepath: '/repo/src/cart.test.ts',
    },
  )
  assert.equal(parseVitestFrameEvaluateResult('not-json'), undefined)
})

/** Minimal OwnedNodeTestRun harness driving stopInsideCitedVitestTest with scripted Vitest worker window responses. */
async function vitestPauseHarness(
  context: TestContext,
  options: {
    testTitles: string[]
    windows: Array<unknown | Error>
    frameEvaluateResponses?: Array<string | Error | Promise<string>>
    hitBreakpointIds?: number[]
    exitAfterPauses?: number
  },
) {
  const dir = await makeRepo(context, 'codebook-v3-pause-')
  const reportDir = await makeRepo(context, 'codebook-v3-report-')
  const sourceText = 'export function add(x: number) { return x + 1 }\n'
  const sourceFile = join(dir, 'cart.ts')
  const testFile = join(dir, 'cart.test.ts')
  await put(sourceFile, sourceText)
  await put(testFile, 'export {}\n')
  const source = {
    path: 'cart.ts',
    hash: sha256(sourceText),
    line: 1,
    column: 17,
  }
  const events: Array<{ type: string; detail: unknown }> = []
  const frameEvaluateRequests: Array<{
    expression?: string
    context?: string
    frameId?: number
  }> = []
  let trackerFactory: vscode.DebugAdapterTrackerFactory | undefined
  let tracker: vscode.DebugAdapterTracker | undefined
  let pauseCount = 0
  let evalIndex = 0
  let frameEvalIndex = 0
  let continueCount = 0
  let exited = false
  const sessionId = 'vitest-child'
  const emitStopped = (): void => {
    tracker?.onDidSendMessage?.({
      type: 'event',
      event: 'stopped',
      body: {
        reason: 'breakpoint',
        threadId: 1,
        hitBreakpointIds: options.hitBreakpointIds ?? [7],
      },
    })
  }
  const rootSession = {
    id: 'vitest-root',
    name: 'Codebook Node Test (cart.test.ts)',
    type: 'pwa-node',
    parentSession: undefined,
    configuration: { name: 'Codebook Node Test (cart.test.ts)' },
    customRequest: async () => new Promise<never>(() => {}),
  }
  const session = {
    id: sessionId,
    name: 'Codebook Node Test (cart.test.ts)',
    type: 'pwa-node',
    parentSession: rootSession,
    configuration: { name: 'Codebook Node Test (cart.test.ts)' },
    customRequest: async (command: string, args?: Record<string, unknown>) => {
      if (command === 'requestCDPProxy') return { host: '127.0.0.1', port: 1 }
      if (command === 'evaluate') {
        frameEvaluateRequests.push({
          expression: args?.expression as string | undefined,
          context: args?.context as string | undefined,
          frameId: args?.frameId as number | undefined,
        })
        const next = options.frameEvaluateResponses?.[frameEvalIndex++]
        if (next instanceof Error) throw next
        if (next instanceof Promise) return { result: await next }
        return next === undefined ? { result: 'undefined' } : { result: next }
      }
      if (command === 'continue') {
        continueCount += 1
        tracker?.onDidSendMessage?.({
          type: 'event',
          event: 'continued',
          body: { threadId: 1 },
        })
        pauseCount += 1
        if (
          options.exitAfterPauses !== undefined &&
          pauseCount > options.exitAfterPauses
        ) {
          exited = true
          queueMicrotask(() => terminateListener?.(session))
          return {}
        }
        queueMicrotask(emitStopped)
        return {}
      }
      if (command === 'stackTrace')
        return {
          stackFrames: [
            {
              id: 1,
              name: 'add',
              line: 1,
              column: 17,
              source: { path: sourceFile },
            },
          ],
        } satisfies DebugProtocol.StackTraceResponse['body']
      if (command === 'scopes')
        return {
          scopes: [{ name: 'Local', variablesReference: 1, expensive: false }],
        } satisfies DebugProtocol.ScopesResponse['body']
      return {}
    },
  }
  let terminateListener: ((s: unknown) => void) | undefined
  const editor = {
    debug: {
      breakpoints: [],
      registerDebugAdapterTrackerFactory: (
        _type: string,
        factory: vscode.DebugAdapterTrackerFactory,
      ) => {
        trackerFactory = factory
        return {
          dispose(): void {
            if (trackerFactory === factory) trackerFactory = undefined
          },
        }
      },
      onDidTerminateDebugSession: (listener: (s: unknown) => void) => {
        terminateListener = listener
        return { dispose(): void {} }
      },
      startDebugging: async (_folder: unknown, config: { name?: string }) => {
        if (config?.name) {
          rootSession.name = config.name
          rootSession.configuration.name = config.name
          session.name = config.name
          session.configuration.name = config.name
        }
        await trackerFactory?.createDebugAdapterTracker(
          rootSession as unknown as vscode.DebugSession,
        )
        tracker =
          (await trackerFactory?.createDebugAdapterTracker(
            session as unknown as vscode.DebugSession,
          )) ?? undefined
        queueMicrotask(() =>
          tracker?.onDidSendMessage?.({
            type: 'event',
            event: 'stopped',
            body: { reason: 'entry', threadId: 1 },
          }),
        )
        return true
      },
      stopDebugging: async () => undefined,
    },
    workspace: {
      textDocuments: [],
      getWorkspaceFolder: () => ({
        uri: { scheme: 'file', fsPath: dir },
        name: 'repo',
        index: 0,
      }),
    },
    window: { showTextDocument: async () => undefined },
    Uri: { file: (fsPath: string) => ({ scheme: 'file', fsPath }) },
    Position: class {
      constructor(
        readonly line: number,
        readonly character: number,
      ) {}
    },
    Location: class {
      constructor(
        readonly uri: unknown,
        readonly range: unknown,
      ) {}
    },
    SourceBreakpoint: class {
      constructor(readonly location: unknown) {}
    },
    ViewColumn: { One: 1, Two: 2 },
    Selection: class {},
    Range: class {},
    TextEditorRevealType: { InCenter: 2 },
  }
  const mod = await loadModule<typeof OwnedNodeTestRunModule>(
    resolve(__dirname, '../ownedNodeTestRun.js'),
    {
      vscode: editor,
      './constants': constants,
      './ownedRepositoryBreakpoint': {
        OwnedRepositoryBreakpoint: class {
          readonly breakpoint = { id: 'bp-owned' }
          async registered() {
            return { status: 'bound', breakpointId: 7 }
          }
          async retire(): Promise<void> {}
          remove(): void {}
          onRequest(): void {}
          onResponse(): void {}
          onEvent(): void {}
          refusedPlace() {
            return undefined
          }
          verifiedPlace() {
            return undefined
          }
        },
        OwnedBreakpointMovedError: class extends Error {},
      },
      './nodeTestOutputTerminal': {
        NodeTestOutputTerminal: class {
          readonly terminal = { name: 'Codebook · Test output' }
          async ready(): Promise<void> {}
          async reveal(): Promise<void> {}
          write(): void {}
          dispose(): void {}
        },
      },
      './utils/prepareNodeTestLaunch': {
        prepareNodeTestLaunch: async () => ({
          workspace: dir,
          vitestRoot: dir,
          execution: ROOT_MODE_EXECUTION,
          testFile,
          sourceFile,
          program: 'vitest',
          args: [],
          testTitles: options.testTitles,
          report: {
            directory: reportDir,
            file: join(reportDir, 'vitest-report.json'),
          },
          stops: [{ file: sourceFile, source, inspections: [] }],
        }),
      },
      './utils/launchNodeTest': {
        launchNodeTest: async () => ({
          processGroup: 4242,
          inspectorEndpoint: async () => 'ws://127.0.0.1:9229/owned',
          elapsedMs: () => 10,
          async result() {
            return { exitCode: 0, signal: null, output: 'Tests 1 passed' }
          },
          async waitForExit() {
            return exited ? { exitCode: 0, signal: null } : undefined
          },
          async close(): Promise<void> {},
        }),
      },
      './utils/verifyVitestTestResult': {
        verifyVitestTestResult: async () => 'passed',
      },
      './utils/bindOwnedNodeTestDebugSession': {
        bindOwnedNodeTestDebugSession: async (value: vscode.DebugSession) => ({
          session: value,
          identity: { pid: 1, processGroup: 4242, workspace: dir },
          cdp: {
            async request() {
              const next = options.windows[evalIndex++]
              if (next instanceof Error) throw next
              return { result: { type: 'object', value: next } }
            },
            close(): void {},
          },
        }),
      },
      './utils/inspectNodeTestVariables': {
        inspectNodeTestVariables: async () => ({
          variables: [],
          facts: [],
          unavailable: [],
        }),
      },
      './utils/captureReplayDebugSnapshot': {
        captureReplayDebugSnapshot: async () => ({
          version: 1,
          frames: [],
          variables: [],
          limitations: [],
        }),
      },
    },
  )
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'vitest-node',
    book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
    testFile: 'cart.test.ts',
    testTitles: options.testTitles,
    testHash: sha256('export {}\n'),
    source,
    inspections: [],
  }
  let onEventRecorded: ((type: string) => void) | undefined
  const run = new mod.OwnedNodeTestRun(
    dir,
    configuration,
    process.execPath,
    (type, detail) => {
      events.push({ type, detail })
      onEventRecorded?.(type)
    },
    [{ path: 'cart.ts', hash: source.hash, text: sourceText, lineCount: 2 }],
    {
      vitestRoot: dir,
      nearestConfigDirectory: dir,
      vitest: {
        directory: dir,
        packageDirectory: join(dir, 'node_modules/vitest'),
        version: '3.1.4',
        major: 3,
        program: join(dir, 'node_modules/vitest/vitest.mjs'),
      },
      filter: 'cart.test.ts',
      summary: ROOT_MODE_EXECUTION,
    },
  )
  context.after(() => run.stop().catch(() => undefined))
  return {
    run,
    events,
    frameEvaluateRequests,
    testFile,
    getContinueCount: () => continueCount,
    waitForFrameEvaluate: async (): Promise<void> => {
      await waitUntil(
        () => frameEvaluateRequests.length > 0,
        'paused-frame evaluate request',
        5_000,
      )
    },
    waitForEvent: (expectedType: string): Promise<void> =>
      events.some((e) => e.type === expectedType)
        ? Promise.resolve()
        : new Promise<void>((resolveEvent) => {
            onEventRecorded = (type: string): void => {
              if (type === expectedType) {
                onEventRecorded = undefined
                resolveEvent()
              }
            }
          }),
  }
}

// Value: protects=live Vitest pause verification skips hook pauses (beforeAll/beforeEach) and captures the cited test body, recovers vmThreads/vmForks via paused-frame DAP evaluate, resolves relative filepaths against vitestRoot, refuses colliding titles and wrong test files, refuses unconfirmed worker state, preserves co-located learner breakpoints on hooks, and explains hook-only early exit; fails_when=hook, colliding test, or vm pool attribution regresses; seam=OwnedNodeTestRun with scripted CDP + DAP state
test('OwnedNodeTestRun skips Vitest hook pauses, recovers vm pools on frame, resolves relative filepaths, refuses colliding titles/wrong files, and preserves learner breakpoints', async (context) => {
  // 1. beforeAll + beforeEach pauses are skipped and resumed; cited test body pause with relative filepath is captured
  const h1 = await vitestPauseHarness(context, {
    testTitles: ['cart', 'adds'],
    windows: [
      { kind: 'outside', phase: 'hook' },
      { kind: 'outside', phase: 'beforeEach' },
      { kind: 'test', titlePath: ['cart', 'adds'], filepath: 'cart.test.ts' },
    ],
  })
  const stop = await h1.run.prepare()
  assert.equal(stop.index, 0)
  const outsideEvents = h1.events.filter(
    (e) => e.type === 'node-test.stop-outside-test',
  )
  assert.equal(outsideEvents.length, 2)

  // 2. Colliding title ['cart adds'] running when ['cart', 'adds'] was declared is refused BEFORE attribution
  const h2 = await vitestPauseHarness(context, {
    testTitles: ['cart', 'adds'],
    windows: [{ kind: 'test', titlePath: ['cart adds'] }],
  })
  await assert.rejects(
    h2.run.prepare(),
    /inside a different test \(\["cart adds"\]\) instead of the cited test \(\["cart","adds"\]\)/,
  )

  // 3. Absent/unconfirmed worker state (when frame fallback also fails) is refused BEFORE attribution and journals node-test.test-window-unconfirmed
  const h3 = await vitestPauseHarness(context, {
    testTitles: ['cart', 'adds'],
    windows: [
      {
        kind: 'absent',
        workerUnavailable: true,
        reason: 'Vitest worker state (__vitest_worker__) is unavailable',
      },
    ],
    frameEvaluateResponses: [
      `'{"kind":"absent","reason":"Vitest worker state (__vitest_worker__) is unavailable"}'`,
    ],
  })
  await assert.rejects(
    h3.run.prepare(),
    /could not confirm which Vitest test was running/,
  )
  assert.ok(
    h3.events.some((e) => e.type === 'node-test.test-window-unconfirmed'),
  )

  // 3b. Intentional fail-closed absent (workerUnavailable omitted, e.g. concurrent test) never falls back to paused-frame evaluate and preserves its exact refusal reason
  const hFailClosed = await vitestPauseHarness(context, {
    testTitles: ['cart', 'adds'],
    windows: [
      {
        kind: 'absent',
        reason:
          'Vitest worker state is shared across concurrent tests and cannot confirm the paused test identity',
      },
    ],
    frameEvaluateResponses: [
      `'{"kind":"test","titlePath":["cart","adds"],"filepath":"cart.test.ts"}'`,
    ],
  })
  await assert.rejects(
    hFailClosed.run.prepare(),
    /shared across concurrent tests/,
  )
  assert.equal(hFailClosed.frameEvaluateRequests.length, 0)

  // 4. vmThreads/vmForks pool: default-context CDP returns workerUnavailable absent, paused-frame DAP evaluate recovers the VM context window cleanly
  const hVm = await vitestPauseHarness(context, {
    testTitles: ['cart', 'adds'],
    windows: [
      {
        kind: 'absent',
        workerUnavailable: true,
        reason:
          'Vitest worker state (__vitest_worker__) is unavailable in this runtime context',
      },
    ],
    frameEvaluateResponses: [
      `'{"kind":"test","titlePath":["cart","adds"],"filepath":"cart.test.ts"}'`,
    ],
  })
  const vmStop = await hVm.run.prepare()
  assert.equal(vmStop.index, 0)
  assert.equal(
    hVm.events.some((e) => e.type === 'node-test.test-window-unconfirmed'),
    false,
  )
  assert.equal(hVm.frameEvaluateRequests.length, 1)
  assert.equal(hVm.frameEvaluateRequests[0]?.context, 'variables')
  assert.equal(
    hVm.frameEvaluateRequests[0]?.expression,
    VITEST_TEST_WINDOW_JSON_EXPRESSION,
  )

  // 4b. run.stop() cancels a hanging paused-frame evaluate immediately without waiting for timeout or journaling test-window-unconfirmed
  const hAbort = await vitestPauseHarness(context, {
    testTitles: ['cart', 'adds'],
    windows: [
      {
        kind: 'absent',
        workerUnavailable: true,
        reason: 'Vitest worker state (__vitest_worker__) is unavailable',
      },
    ],
    frameEvaluateResponses: [new Promise<string>(() => {})],
  })
  const abortPrepare = hAbort.run.prepare()
  await hAbort.waitForFrameEvaluate()
  await hAbort.run.stop()
  await assert.rejects(abortPrepare, (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.doesNotMatch(
      error.message,
      /could not confirm which Vitest test was running/,
    )
    return true
  })
  assert.equal(
    hAbort.events.some((e) => e.type === 'node-test.test-window-unconfirmed'),
    false,
  )

  // 5. Wrong test file reported by worker state is refused before attribution
  const hWrongFile = await vitestPauseHarness(context, {
    testTitles: ['cart', 'adds'],
    windows: [
      { kind: 'test', titlePath: ['cart', 'adds'], filepath: 'other.test.ts' },
    ],
  })
  await assert.rejects(
    hWrongFile.run.prepare(),
    /while running another test file instead of cart\.test\.ts/,
  )

  // 6. Stop reached ONLY in beforeAll hook before test exits explains it paused only outside the cited test
  const h4 = await vitestPauseHarness(context, {
    testTitles: ['cart', 'adds'],
    windows: [{ kind: 'outside', phase: 'hook' }],
    exitAfterPauses: 1,
  })
  await assert.rejects(
    h4.run.prepare(),
    /paused only outside the cited test body/,
  )

  // 7. Learner breakpoint co-located on a Vitest hook pause is NOT auto-resumed by Codebook (hitBreakpointIds includes learner id 12)
  const hLearner = await vitestPauseHarness(context, {
    testTitles: ['cart', 'adds'],
    windows: [{ kind: 'outside', phase: 'hook' }],
    hitBreakpointIds: [7, 12],
  })
  const learnerPrepare = hLearner.run.prepare()
  await hLearner.waitForEvent('node-test.stop-outside-test')
  const learnerOutside = hLearner.events.find(
    (e) => e.type === 'node-test.stop-outside-test',
  )
  assert.ok(learnerOutside)
  assert.equal((learnerOutside.detail as { resumed?: boolean }).resumed, false)
  // Only the initial entry pause was continued; the hook pause with learner breakpoint 12 stays held for the learner
  assert.equal(hLearner.getContinueCount(), 1)
  await hLearner.run.stop()
  await assert.rejects(learnerPrepare)
})

// Value: protects=Cycle 0191 cross-surface API 1.61 parity across constants, protocol, resources, README, and bundled skill 1.1.10; fails_when=any public surface drops Vitest 3 / Expo SDK 58 / API 1.61 documentation or regresses to non-historical Vitest 4 wording; seam=real workspace files
test('API 1.65 constants, protocol, resources, README, and bundled skill 1.1.10 stay aligned on Expo SDK 58 and Vitest 3', async () => {
  // Arrange
  const root = resolve(__dirname, '../..')
  const [
    constantsSrc,
    protocolSrc,
    resourcesSrc,
    readme,
    skill,
    browserRef,
    testRef,
  ] = await Promise.all([
    readFile(join(root, 'src/constants.ts'), 'utf8'),
    readFile(join(root, 'src/protocol.ts'), 'utf8'),
    readFile(join(root, 'src/resources.ts'), 'utf8'),
    readFile(join(root, 'README.md'), 'utf8'),
    readBundledSkillFile('SKILL.md'),
    readBundledSkillFile('references/browser-and-server-runs.md'),
    readBundledSkillFile('references/test-extension-script-runs.md'),
  ])

  // Act & Assert
  assert.equal(API_VERSION, '1.65')
  assert.equal(EXPO_WEB_58_MINIMUM_API, '1.61')
  assert.equal(VITEST_3_MINIMUM_API, '1.61')
  assert.equal(NODE_TEST_MINIMUM_VITEST_MAJOR, 3)
  // Newest-first 1.61 additive notes in constants.ts and README.md
  const const161 = constantsSrc.indexOf('1.61 is additive:')
  // pregate-literal: API_VERSION=1.60 checks newest-first ordering above historical 1.60 note
  const const160 = constantsSrc.indexOf('1.60 is additive:')
  assert.ok(const161 > 0 && const161 < const160)
  const readme161 = readme.indexOf('API 1.61 is additive:')
  // pregate-literal: API_VERSION=1.60 checks newest-first ordering above historical 1.60 note
  const readme160 = readme.indexOf('API 1.60 is additive:')
  assert.ok(readme161 > 0 && readme161 < readme160)
  // Cross-surface contract checks
  assert.ok(
    protocolSrc.includes(
      'since API 1.61 adapter vitest-node supports Vitest 3 or later including vitest.workspace.* / vitest.projects.* discovery and live worker test-identity checks',
    ),
  )
  assert.ok(resourcesSrc.includes('VITEST_3_MINIMUM_API'))
  assert.ok(
    readme.includes('with `supportedMajors` (`[57, 58]` since MCP API 1.61)'),
  )
  assert.ok(
    readme.includes('It needs Vitest 3 or later (Vitest 3 since MCP API 1.61)'),
  )
  // pregate-literal: NODE_TEST_MINIMUM_VITEST_MAJOR=4 asserts stale pre-1.61 Vitest 4 wording is gone
  assert.equal(readme.includes('It needs Vitest 4 or later'), false)
  assert.ok(skill.includes('version: "1.1.10"'))
  assert.ok(browserRef.includes('Expo SDK 57 or 58'))
  assert.ok(browserRef.includes('API 1.61'))
  assert.ok(
    testRef.includes(
      'for a Vitest 3 workspace, declare it only when `codebook_status` reports API 1.61 or later',
    ),
  )
  assert.ok(testRef.includes('vitest.workspace.*'))
  assert.ok(testRef.includes('vitest.projects.*'))
  assert.ok(testRef.includes('3.0.8+'))
})

// Value: protects=Vitest 4/5 ignores leftover root vitest.workspace.* files while Vitest 3 freezes and revalidates sibling workspace files beside explicit --config before every listing and spawn; fails_when=Vitest 4/5 selects root because of a stale workspace file or Vitest 3 skips sibling workspace drift beside --config; seam=real files
test('scopes workspace discovery to Vitest 3 only and revalidates Vitest 3 sibling workspaces beside explicit --config', async (context) => {
  // 1. Vitest 4.1.11 root with leftover vitest.workspace.js + nested package vitest.config.js -> selects packages/a, NOT root
  const v4Root = await makeRepo(context, 'codebook-v4-leftover-ws-')
  const testContent = 'export const x = 1\n'
  const srcContent = 'export const y = 1\n'
  await put(
    join(v4Root, 'vitest.workspace.js'),
    'export default ["packages/*"]\n',
  )
  await put(join(v4Root, 'packages/a/vitest.config.js'), 'export default {}\n')
  await put(join(v4Root, 'packages/a/a.test.js'), testContent)
  await put(join(v4Root, 'packages/a/a.js'), srcContent)
  await installVitest(v4Root, '.', '4.1.11')
  const v4Plan = await planNodeTestExecution({
    root: v4Root,
    testFile: join(v4Root, 'packages/a/a.test.js'),
    declaredTestFile: 'packages/a/a.test.js',
    project: 'feature',
    listRootClaim: async () => {
      throw new Error('explicit project must not call listRootClaim')
    },
  })
  assert.equal(v4Plan.summary.vitestRoot, 'packages/a')
  assert.deepEqual(v4Plan.summary.vitestConfigFiles, ['vitest.config.js'])
  assert.equal(v4Plan.explicitWorkspaceBasis, undefined)

  // 2. Vitest 3.1.4 with explicit --config and sibling vitest.workspace.js freezes and revalidates workspace identity before listings and spawn
  const v3Root = await makeRepo(context, 'codebook-v3-explicit-ws-')
  await put(join(v3Root, 'vitest.unit.config.ts'), 'export default {}\n')
  await put(
    join(v3Root, 'vitest.workspace.js'),
    'export default [{ test: { name: "unit" } }]\n',
  )
  await put(join(v3Root, 'a.test.ts'), testContent)
  await put(join(v3Root, 'a-extra.test.ts'), testContent)
  await put(join(v3Root, 'src.ts'), srcContent)
  await installVitest(v3Root, '.', '3.1.4')
  const citedReal = join(v3Root, 'a.test.ts')
  const extraReal = join(v3Root, 'a-extra.test.ts')
  const v3Config = nodeTestConfigSchema.parse({
    version: 1,
    adapter: 'vitest-node',
    book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
    testFile: 'a.test.ts',
    testTitles: ['works'],
    testHash: sha256(testContent),
    config: 'vitest.unit.config.ts',
    source: {
      path: 'src.ts',
      hash: sha256(srcContent),
      line: 1,
      column: 1,
    },
    inspections: [{ path: 'y', mode: 'value', required: true }],
  })
  const v3Plan = await planNodeTestExecution({
    root: v3Root,
    testFile: citedReal,
    declaredTestFile: 'a.test.ts',
    config: 'vitest.unit.config.ts',
    listRootClaim: async () => {
      throw new Error('explicit config must not call listRootClaim')
    },
  })
  assert.equal(v3Plan.explicitWorkspaceBasis?.length, 1)
  assert.equal(
    v3Plan.explicitWorkspaceBasis?.[0]?.files[0]?.name,
    'vitest.workspace.js',
  )

  // Mutate sibling workspace BETWEEN listing 1 and confirmation listing 2 -> caught before listing 2
  const driftDuringConfirm = await expectStudyError(() =>
    prepareNodeTestLaunch(
      v3Root,
      v3Config,
      async (req) => {
        if (req.excludes.length === 0) {
          await put(
            join(v3Root, 'vitest.workspace.js'),
            'export default [{ test: { name: "unit" } }, { test: { name: "dup" } }]\n',
          )
          return [{ file: citedReal }, { file: extraReal }]
        }
        throw new Error(
          'confirmation listing must not run after workspace drift',
        )
      },
      v3Plan,
    ),
  )
  assert.equal(driftDuringConfirm.code, 'INVALID_CONFIGURATION')
  assert.match(driftDuringConfirm.message, /Vitest 3 workspace files/)

  // Clean re-plan + spawn-time workspace mutation caught by verifyVitestWorkspaceBasis
  const v3PlanClean = await planNodeTestExecution({
    root: v3Root,
    testFile: citedReal,
    declaredTestFile: 'a.test.ts',
    config: 'vitest.unit.config.ts',
    listRootClaim: async () => {
      throw new Error('explicit config must not call listRootClaim')
    },
  })
  const launch = await prepareNodeTestLaunch(
    v3Root,
    v3Config,
    async () => [{ file: citedReal }],
    v3PlanClean,
  )
  context.after(() => removeTestFolder(launch.report.directory))
  assert.ok(launch.explicitWorkspaceBasis)
  await put(join(v3Root, 'vitest.projects.json'), '["packages/*"]\n')
  const spawnDrift = await expectStudyError(() =>
    verifyVitestWorkspaceBasis(
      v3Root,
      citedReal,
      launch.explicitWorkspaceBasis!,
    ),
  )
  assert.equal(spawnDrift.code, 'INVALID_CONFIGURATION')
  assert.match(spawnDrift.message, /Vitest 3 workspace files/)

  // 3. Directory named vitest.workspace.ts beside explicit --config on Vitest 3 refuses at plan time
  const badWsRoot = await makeRepo(context, 'codebook-v3-explicit-ws-dir-')
  await put(join(badWsRoot, 'vitest.unit.config.ts'), 'export default {}\n')
  await mkdir(join(badWsRoot, 'vitest.workspace.ts'), { recursive: true })
  await put(join(badWsRoot, 'a.test.ts'), testContent)
  await installVitest(badWsRoot, '.', '3.1.4')
  const wsDirErr = await expectStudyError(() =>
    planNodeTestExecution({
      root: badWsRoot,
      testFile: join(badWsRoot, 'a.test.ts'),
      declaredTestFile: 'a.test.ts',
      config: 'vitest.unit.config.ts',
      listRootClaim: async () => {
        throw new Error('explicit config must not call listRootClaim')
      },
    }),
  )
  assert.equal(wsDirErr.code, 'PREREQUISITE_MISSING')
  assert.match(wsDirErr.message, /vitest\.workspace\.ts/)

  // 4. Explicit --config with a different packageRoot ignores an unrelated vitest.workspace.ts directory in packageRoot while still detecting edits to regular workspace files there (explicit test.workspace)
  const splitDirRoot = await makeRepo(context, 'codebook-v3-split-config-cwd-')
  await put(
    join(splitDirRoot, 'configs/vitest.unit.config.ts'),
    'export default {}\n',
  )
  await mkdir(join(splitDirRoot, 'vitest.workspace.ts'), { recursive: true })
  await put(join(splitDirRoot, 'vitest.projects.json'), '["packages/*"]\n')
  await put(join(splitDirRoot, 'a.test.ts'), testContent)
  await installVitest(splitDirRoot, '.', '3.1.4')
  const splitCitedReal = join(splitDirRoot, 'a.test.ts')
  const splitPlan = await planNodeTestExecution({
    root: splitDirRoot,
    testFile: splitCitedReal,
    declaredTestFile: 'a.test.ts',
    config: 'configs/vitest.unit.config.ts',
    packageRoot: '.',
    listRootClaim: async () => {
      throw new Error('explicit config must not call listRootClaim')
    },
  })
  assert.equal(splitPlan.explicitWorkspaceBasis?.length, 2)
  assert.equal(
    splitPlan.explicitWorkspaceBasis?.[0]?.directory,
    join(splitDirRoot, 'configs'),
  )
  assert.equal(
    splitPlan.explicitWorkspaceBasis?.[0]?.refuseInvalidEntries,
    true,
  )
  assert.equal(splitPlan.explicitWorkspaceBasis?.[1]?.directory, splitDirRoot)
  assert.equal(
    splitPlan.explicitWorkspaceBasis?.[1]?.refuseInvalidEntries,
    false,
  )
  assert.equal(
    splitPlan.explicitWorkspaceBasis?.[1]?.files[0]?.name,
    'vitest.projects.json',
  )
  await put(
    join(splitDirRoot, 'vitest.projects.json'),
    '["packages/*", "extra/*"]\n',
  )
  const splitWsDrift = await expectStudyError(() =>
    verifyVitestWorkspaceBasis(
      splitDirRoot,
      splitCitedReal,
      splitPlan.explicitWorkspaceBasis!,
    ),
  )
  assert.equal(splitWsDrift.code, 'INVALID_CONFIGURATION')
  assert.match(splitWsDrift.message, /vitest\.projects\.json/)

  // 5. Configless package-local Vitest 3 running from repo root honors root vitest.workspace.* (records valid file, refuses outside symlink, catches post-plan addition drift)
  const pkgOnlyRoot = await makeRepo(context, 'codebook-v3-pkg-local-ws-')
  await put(
    join(pkgOnlyRoot, 'vitest.workspace.js'),
    'export default ["packages/*"]\n',
  )
  await put(join(pkgOnlyRoot, 'packages/app/src/a.test.ts'), testContent)
  await put(join(pkgOnlyRoot, 'packages/app/src/a.ts'), srcContent)
  await installVitest(pkgOnlyRoot, 'packages/app', '3.1.4')
  const pkgCitedReal = join(pkgOnlyRoot, 'packages/app/src/a.test.ts')
  const pkgPlan = await planNodeTestExecution({
    root: pkgOnlyRoot,
    testFile: pkgCitedReal,
    declaredTestFile: 'packages/app/src/a.test.ts',
    listRootClaim: async () => {
      throw new Error('root stop must not call listRootClaim')
    },
  })
  assert.equal(pkgPlan.summary.vitestRoot, '.')
  assert.equal(pkgPlan.summary.vitestRootReason, 'root-config')
  assert.deepEqual(pkgPlan.summary.vitestConfigFiles, ['vitest.workspace.js'])
  const pkgConfig = nodeTestConfigSchema.parse({
    version: 1,
    adapter: 'vitest-node',
    book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
    testFile: 'packages/app/src/a.test.ts',
    testTitles: ['works'],
    testHash: sha256(testContent),
    source: {
      path: 'packages/app/src/a.ts',
      hash: sha256(srcContent),
      line: 1,
      column: 1,
    },
    inspections: [{ path: 'y', mode: 'value', required: true }],
  })
  const pkgLaunch = await prepareNodeTestLaunch(
    pkgOnlyRoot,
    pkgConfig,
    async () => [{ file: pkgCitedReal }],
    pkgPlan,
  )
  context.after(() => removeTestFolder(pkgLaunch.report.directory))
  // Adding vitest.projects.json at root after planning is caught as drift for package-local Vitest 3
  await put(join(pkgOnlyRoot, 'vitest.projects.json'), '["packages/*"]\n')
  const pkgDrift = await expectStudyError(() =>
    prepareNodeTestLaunch(
      pkgOnlyRoot,
      pkgConfig,
      async () => [{ file: pkgCitedReal }],
      pkgPlan,
    ),
  )
  assert.equal(pkgDrift.code, 'INVALID_CONFIGURATION')
  assert.match(pkgDrift.message, /vitest\.projects\.json/)

  // Outside symlink vitest.workspace.ts at root with package-local Vitest 3 refuses at plan time
  const outsideFile = join(
    await makeRepo(context, 'codebook-v3-outside-ws-'),
    'evil.ts',
  )
  await put(outsideFile, 'export default []\n')
  const symlinkRoot = await makeRepo(context, 'codebook-v3-pkg-local-symlink-')
  await symlink(outsideFile, join(symlinkRoot, 'vitest.workspace.ts'))
  await put(join(symlinkRoot, 'packages/app/src/a.test.ts'), testContent)
  await installVitest(symlinkRoot, 'packages/app', '3.1.4')
  const symlinkErr = await expectStudyError(() =>
    planNodeTestExecution({
      root: symlinkRoot,
      testFile: join(symlinkRoot, 'packages/app/src/a.test.ts'),
      declaredTestFile: 'packages/app/src/a.test.ts',
      listRootClaim: async () => {
        throw new Error('root stop must not call listRootClaim')
      },
    }),
  )
  assert.equal(symlinkErr.code, 'PREREQUISITE_MISSING')
  assert.match(symlinkErr.message, /vitest\.workspace\.ts/)

  // 6. Installing a root Vitest 3.2.4 after planning a package-local Vitest 3 root-workspace fallback is detected as drift
  const rootGainDir = await makeRepo(context, 'codebook-v3-root-gains-v3-')
  await put(
    join(rootGainDir, 'vitest.workspace.ts'),
    'export default ["packages/*"]\n',
  )
  await put(join(rootGainDir, 'packages/app/a.test.ts'), testContent)
  await put(join(rootGainDir, 'packages/app/a.ts'), srcContent)
  await installVitest(rootGainDir, 'packages/app', '3.1.4')
  const gainCited = join(rootGainDir, 'packages/app/a.test.ts')
  const gainPlan = await planNodeTestExecution({
    root: rootGainDir,
    testFile: gainCited,
    declaredTestFile: 'packages/app/a.test.ts',
    listRootClaim: async () => {
      throw new Error('root stop must not call listRootClaim')
    },
  })
  assert.equal(gainPlan.packageLocalRootFallback, true)
  await installVitest(rootGainDir, '.', '3.2.4')
  const gainConfig = nodeTestConfigSchema.parse({
    version: 1,
    adapter: 'vitest-node',
    book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
    testFile: 'packages/app/a.test.ts',
    testTitles: ['works'],
    testHash: sha256(testContent),
    source: {
      path: 'packages/app/a.ts',
      hash: sha256(srcContent),
      line: 1,
      column: 1,
    },
    inspections: [{ path: 'y', mode: 'value', required: true }],
  })
  const gainDrift = await expectStudyError(() =>
    prepareNodeTestLaunch(
      rootGainDir,
      gainConfig,
      async () => [{ file: gainCited }],
      gainPlan,
    ),
  )
  assert.equal(gainDrift.code, 'INVALID_CONFIGURATION')
  assert.match(gainDrift.message, /independently resolves Vitest 3 workspace/)

  // 7. Mixed vite-plus Vitest 5 root + nested package preferring hoisted direct Vitest 3 preserves vitestSearchDirectory so unchanged launches succeed
  const mixedVpRoot = await makeRepo(context, 'codebook-v3-mixed-vp-hoisted-')
  await put(
    join(mixedVpRoot, 'vitest.workspace.ts'),
    'export default ["packages/*"]\n',
  )
  await put(
    join(mixedVpRoot, 'package.json'),
    JSON.stringify({ devDependencies: { 'vite-plus': '1.0.0' } }),
  )
  await put(
    join(mixedVpRoot, 'packages/app/package.json'),
    JSON.stringify({ devDependencies: { vitest: '3.1.4' } }),
  )
  await put(
    join(mixedVpRoot, 'node_modules/vite-plus/package.json'),
    JSON.stringify({
      name: 'vite-plus',
      version: '1.0.0',
      dependencies: { vitest: '5.1.2' },
    }),
  )
  await installVitest(mixedVpRoot, '.', '3.1.4')
  await installVitest(mixedVpRoot, 'node_modules/vite-plus', '5.1.2')
  await put(join(mixedVpRoot, 'packages/app/a.test.ts'), testContent)
  await put(join(mixedVpRoot, 'packages/app/a.ts'), srcContent)
  const mixedCited = join(mixedVpRoot, 'packages/app/a.test.ts')
  const mixedPlan = await planNodeTestExecution({
    root: mixedVpRoot,
    testFile: mixedCited,
    declaredTestFile: 'packages/app/a.test.ts',
    listRootClaim: async () => {
      throw new Error('root stop must not call listRootClaim')
    },
  })
  assert.equal(mixedPlan.vitest.version, '3.1.4')
  assert.equal(
    mixedPlan.vitestSearchDirectory,
    join(mixedVpRoot, 'packages/app'),
  )
  const mixedConfig = nodeTestConfigSchema.parse({
    version: 1,
    adapter: 'vitest-node',
    book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
    testFile: 'packages/app/a.test.ts',
    testTitles: ['works'],
    testHash: sha256(testContent),
    source: {
      path: 'packages/app/a.ts',
      hash: sha256(srcContent),
      line: 1,
      column: 1,
    },
    inspections: [{ path: 'y', mode: 'value', required: true }],
  })
  const mixedLaunch = await prepareNodeTestLaunch(
    mixedVpRoot,
    mixedConfig,
    async () => [{ file: mixedCited }],
    mixedPlan,
  )
  context.after(() => removeTestFolder(mixedLaunch.report.directory))
  assert.equal(
    mixedLaunch.program,
    join(mixedVpRoot, 'node_modules/vitest/vitest.mjs'),
  )
})
