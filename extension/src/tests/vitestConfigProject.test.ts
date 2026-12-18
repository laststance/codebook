import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { test, type TestContext } from 'node:test'

import { NODE_TEST_ROOT_CONFIG_HASH_LIMIT_BYTES } from '../constants'
import { StudyError } from '../errors'
import {
  isValidVitestProjectName,
  nodeTestConfigSchema,
  type NodeTestConfiguration,
} from '../nodeTestConfigSchemas'
import {
  listVitestTestFiles,
  type ListVitestTestFilesRequest,
  type VitestListedFile,
} from '../utils/listVitestTestFiles'
import {
  planNodeTestExecution,
  type NodeTestExecutionPlan,
} from '../utils/planNodeTestExecution'
import {
  prepareNodeTestLaunch,
  verifyExplicitVitestConfigIdentity,
  verifyExplicitVitestPackageRootIdentity,
} from '../utils/prepareNodeTestLaunch'
import type * as ReadVitestConfigEntriesModule from '../utils/readVitestConfigEntries'
import {
  resolveExplicitVitestConfig,
  resolveExplicitVitestPackageRoot,
} from '../utils/readVitestConfigEntries'
import { formatVitestProjectOption } from '../utils/vitestProjectOption'

import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

/**
 * Creates an empty disposable repository root (resolved via `realpath`), automatically removed when the test completes.
 *
 * @param context - Node test context owning cleanup.
 * @returns Canonical absolute repository root.
 * @example const root = await createRepository(context)
 */
async function createRepository(context: TestContext): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-vitest-explicit-')),
  )
  context.after(() => removeTestFolder(root))
  return root
}

/**
 * Writes a file inside a test repository, creating parent folders as needed.
 *
 * @param root - Canonical repository root.
 * @param relativePath - Repository-relative path.
 * @param text - File contents.
 * @example await writeRepoFile(root, 'packages/eve/vitest.unit.config.ts', 'export default {}\n')
 */
async function writeRepoFile(
  root: string,
  relativePath: string,
  text = '',
): Promise<void> {
  await mkdir(dirname(join(root, relativePath)), { recursive: true })
  await writeFile(join(root, relativePath), text)
}

/**
 * Installs a minimal fake Vitest package inside `folder/node_modules/vitest`.
 *
 * @param root - Canonical repository root.
 * @param folder - Repository-relative folder (`'.'` for repo root).
 * @param version - Vitest version written to `package.json`.
 * @example await installVitest(root, '.', '5.0.2')
 */
async function installVitest(
  root: string,
  folder: string,
  version: string,
): Promise<void> {
  await writeRepoFile(
    root,
    join(folder, 'node_modules/vitest/package.json'),
    JSON.stringify({ name: 'vitest', version }),
  )
  await writeRepoFile(
    root,
    join(folder, 'node_modules/vitest/vitest.mjs'),
    'export {}\n',
  )
}

/**
 * Computes the hex SHA-256 hash of a UTF-8 string.
 *
 * @param text - Input text.
 * @returns Lowercase hex SHA-256 digest.
 * @example sha256Hex('export {}\n')
 */
function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * Builds a valid baseline `node-test` configuration object for schema tests.
 *
 * @param overrides - Fields overriding the default `vitest-node` configuration.
 * @returns Plain candidate object ready for `nodeTestConfigSchema.safeParse`.
 * @example baseConfigInput({ adapter: 'vitest-node', testFile: 'packages/svelte/tests/runes/test.ts' })
 */
function baseConfigInput(overrides: Record<string, unknown> = {}) {
  const browser = createConfiguredStudy().configuration
  return {
    version: 1,
    adapter: 'vitest-node',
    book: browser.book,
    testFile: 'src/value.test.ts',
    testHash: 'a'.repeat(64),
    testTitles: ['suite', 'works'],
    source: browser.source,
    inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
    ...overrides,
  }
}

/**
 * Asserts that a promise rejects with a {@link StudyError} and returns its code and message.
 *
 * @param promise - Promise expected to reject.
 * @returns Code and message of the thrown {@link StudyError}.
 * @example await studyRefusalOf(planNodeTestExecution(...))
 */
async function studyRefusalOf(
  promise: Promise<unknown>,
): Promise<{ code: string; message: string }> {
  const thrown = await promise.then(
    () => assert.fail('expected a StudyError refusal, but operation succeeded'),
    (error: unknown) => error,
  )
  assert.ok(thrown instanceof StudyError, String(thrown))
  return { code: thrown.code, message: thrown.message }
}

/**
 * Creates a repository holding a cited source file, a cited test file, an explicit Vitest config, and an installed Vitest 5.
 *
 * @param context - Test context owning cleanup.
 * @param options - Paths and contents for the fixture repository.
 * @returns Canonical root, parsed configuration, and hashes.
 * @example await createExplicitFixture(context, { configPath: 'packages/eve/vitest.unit.config.ts', testFile: 'packages/eve/src/unit.test.ts' })
 */
async function createExplicitFixture(
  context: TestContext,
  options: {
    configPath?: string
    configText?: string
    project?: string
    packageRoot?: string
    testFile: string
    sourceFile?: string
    rootVitestConfig?: boolean
  },
): Promise<{
  root: string
  configuration: NodeTestConfiguration
  canonicalTestFile: string
}> {
  const root = await createRepository(context)
  const sourcePath = options.sourceFile ?? 'src/feature.ts'
  const sourceText = 'export function evaluate(x: number) { return x + 1 }\n'
  const testText = `import { evaluate } from './feature'\nexport const ran = evaluate(1)\n`
  await writeRepoFile(root, sourcePath, sourceText)
  await writeRepoFile(root, options.testFile, testText)
  if (options.configPath !== undefined)
    await writeRepoFile(
      root,
      options.configPath,
      options.configText ?? 'export default { test: {} }\n',
    )
  if (options.rootVitestConfig)
    await writeRepoFile(root, 'vitest.config.ts', 'export default {}\n')
  await installVitest(root, '.', '5.0.2')
  const configuration = nodeTestConfigSchema.parse({
    version: 1,
    adapter: 'vitest-node',
    book: {
      bookId: 'explicit-vitest',
      revision: 1,
      nodeId: 'evaluate',
      anchorIndex: 0,
    },
    testFile: options.testFile,
    testHash: sha256Hex(testText),
    testTitles: ['explicit suite', 'evaluates once'],
    ...(options.configPath !== undefined ? { config: options.configPath } : {}),
    ...(options.project !== undefined ? { project: options.project } : {}),
    ...(options.packageRoot !== undefined
      ? { packageRoot: options.packageRoot }
      : {}),
    source: {
      path: sourcePath,
      hash: sha256Hex(sourceText),
      line: 1,
      column: 1,
    },
    inspections: [{ path: 'x', mode: 'value', required: true }],
  })
  return {
    root,
    configuration,
    canonicalTestFile: await realpath(join(root, options.testFile)),
  }
}

test('schema accepts config, project, and packageRoot only on vitest-node and enforces strict literal project grammar', () => {
  // Arrange
  const validProjects = [
    'runtime-runes',
    'unit',
    'packages/svelte',
    'node:unit',
    'svelte 5',
    'project_alpha.v2',
  ]
  const invalidProjects = [
    '',
    ' unit',
    'unit ',
    '-unit',
    '--config=evil.ts',
    'unit*',
    'unit?',
    '!unit',
    'unit,integration',
    'unit[0]',
    'unit]',
    'unit{a}',
    'unit}',
    'unit(1)',
    'unit)',
    'unit|other',
    'unit\\other',
    'unit\nnext',
    'unit\0null',
    'unit\ttab',
    'x'.repeat(250),
  ]

  // Act / Assert
  for (const project of validProjects) {
    assert.equal(isValidVitestProjectName(project), true, project)
    assert.equal(
      nodeTestConfigSchema.safeParse(baseConfigInput({ project })).success,
      true,
      project,
    )
  }
  for (const project of invalidProjects) {
    assert.equal(isValidVitestProjectName(project), false, project)
    assert.equal(
      nodeTestConfigSchema.safeParse(baseConfigInput({ project })).success,
      false,
      project,
    )
  }
  assert.equal(
    nodeTestConfigSchema.safeParse(
      baseConfigInput({
        config: 'packages/eve/vitest.unit.config.ts',
        project: 'unit',
        packageRoot: '.',
      }),
    ).success,
    true,
  )
  assert.equal(
    nodeTestConfigSchema.safeParse(baseConfigInput({ packageRoot: '.' }))
      .success,
    false,
    'packageRoot without config or project is rejected',
  )
  for (const adapter of ['bun-test', 'node-native'] as const) {
    for (const extra of [
      { config: 'vitest.config.ts' },
      { project: 'unit' },
      { packageRoot: '.' },
    ]) {
      assert.equal(
        nodeTestConfigSchema.safeParse(baseConfigInput({ adapter, ...extra }))
          .success,
        false,
        `${adapter} rejects ${Object.keys(extra).join(',')}`,
      )
    }
  }
  for (const badConfig of [
    '/etc/vitest.config.ts',
    '../vitest.config.ts',
    '-vitest.config.ts',
    'vitest.config.ts\n--eval',
  ]) {
    assert.equal(
      nodeTestConfigSchema.safeParse(baseConfigInput({ config: badConfig }))
        .success,
      false,
      badConfig,
    )
  }
})

test('relaxed test.ts and test-ssr.ts filenames are accepted strictly under vitest-node and rejected under bun-test and node-native', () => {
  // Arrange
  const relaxedFiles = [
    'test.ts',
    'packages/svelte/tests/runes/test.ts',
    'packages/svelte/tests/hydration/test-ssr.ts',
    'packages/svelte/tests/compiler/spec.mts',
    'packages/svelte/tests/compiler/spec_legacy.tsx',
    'packages/svelte/tests/compiler/test.js',
  ]
  const nonTestFiles = [
    'src/testing.ts',
    'src/my-test.ts',
    'src/feature.ts',
    'src/specHelper.ts',
  ]

  // Act / Assert
  for (const testFile of relaxedFiles) {
    assert.equal(
      nodeTestConfigSchema.safeParse(
        baseConfigInput({ adapter: 'vitest-node', testFile }),
      ).success,
      true,
      `vitest-node accepts ${testFile}`,
    )
    assert.equal(
      nodeTestConfigSchema.safeParse(
        baseConfigInput({ adapter: 'bun-test', testFile }),
      ).success,
      false,
      `bun-test rejects ${testFile}`,
    )
    assert.equal(
      nodeTestConfigSchema.safeParse(
        baseConfigInput({ adapter: 'node-native', testFile }),
      ).success,
      false,
      `node-native rejects ${testFile}`,
    )
  }
  for (const testFile of nonTestFiles) {
    assert.equal(
      nodeTestConfigSchema.safeParse(
        baseConfigInput({ adapter: 'vitest-node', testFile }),
      ).success,
      false,
      `vitest-node still rejects ordinary source file ${testFile}`,
    )
  }
})

test('explicit config plan completely bypasses claimFromRoot, freezes canonical realpath and identity, and defaults cwd to dirname(config)', async (context) => {
  // Arrange
  const { root, configuration, canonicalTestFile } =
    await createExplicitFixture(context, {
      configPath: 'packages/eve/vitest.unit.config.ts',
      testFile: 'packages/eve/src/unit.test.ts',
      rootVitestConfig: true,
    })
  let rootClaimCalls = 0

  // Act
  const plan = await planNodeTestExecution({
    root,
    testFile: canonicalTestFile,
    declaredTestFile: configuration.testFile,
    config: configuration.config,
    listRootClaim: async () => {
      rootClaimCalls += 1
      assert.fail('explicit config must never invoke claimFromRoot')
    },
  })

  // Assert
  assert.equal(rootClaimCalls, 0)
  assert.equal(plan.vitestRoot, join(root, 'packages/eve'))
  assert.equal(plan.filter, 'src/unit.test.ts')
  assert.equal(plan.rootClaimBasis, undefined)
  assert.equal(
    plan.explicitConfig?.declaredPath,
    'packages/eve/vitest.unit.config.ts',
  )
  assert.equal(
    plan.explicitConfig?.realPath,
    join(root, 'packages/eve/vitest.unit.config.ts'),
  )
  assert.ok(plan.explicitConfig?.identity.includes(':'))
  assert.deepEqual(plan.summary, {
    vitestRoot: 'packages/eve',
    vitestRootReason: 'explicit-config',
    rootClaim: 'not-applicable',
    vitestConfigFiles: ['packages/eve/vitest.unit.config.ts'],
    skippedConfigFiles: [],
    explicitConfig: 'packages/eve/vitest.unit.config.ts',
  })
})

test('explicit config honours packageRoot override and keeps repo-relative filter when config sits in a sibling folder', async (context) => {
  // Arrange
  const { root, configuration, canonicalTestFile } =
    await createExplicitFixture(context, {
      configPath: 'configs/vitest.unit.config.ts',
      testFile: 'packages/eve/src/unit.test.ts',
      rootVitestConfig: true,
    })

  // Act
  const siblingPlan = await planNodeTestExecution({
    root,
    testFile: canonicalTestFile,
    declaredTestFile: configuration.testFile,
    config: 'configs/vitest.unit.config.ts',
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  const rootCwdPlan = await planNodeTestExecution({
    root,
    testFile: canonicalTestFile,
    declaredTestFile: configuration.testFile,
    config: 'configs/vitest.unit.config.ts',
    packageRoot: '.',
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })

  // Assert
  assert.equal(siblingPlan.vitestRoot, join(root, 'configs'))
  assert.equal(
    siblingPlan.filter,
    canonicalTestFile.split(sep).join('/'),
    'when cwd is below repo root and testFile is outside cwd, filter uses normalized canonical absolute path so Vitest matches even when test.dir points outside cwd',
  )
  assert.equal(rootCwdPlan.vitestRoot, root)
  assert.equal(rootCwdPlan.explicitPackageRoot?.declaredPath, '.')
  assert.equal(rootCwdPlan.explicitPackageRoot?.realPath, root)
  assert.equal(rootCwdPlan.filter, 'packages/eve/src/unit.test.ts')
})

test('explicit project without config bypasses claimFromRoot and resolves root config for workspace projects', async (context) => {
  // Arrange
  const { root, configuration, canonicalTestFile } =
    await createExplicitFixture(context, {
      project: 'runtime-runes',
      testFile: 'packages/svelte/tests/runes/test.ts',
      rootVitestConfig: true,
    })

  // Act
  const plan = await planNodeTestExecution({
    root,
    testFile: canonicalTestFile,
    declaredTestFile: configuration.testFile,
    project: 'runtime-runes',
    listRootClaim: async () =>
      assert.fail('explicit project must never invoke claimFromRoot'),
  })

  // Assert
  assert.equal(plan.vitestRoot, root)
  assert.equal(plan.explicitProject, 'runtime-runes')
  assert.equal(plan.explicitConfig, undefined)
  assert.equal(plan.filter, 'packages/svelte/tests/runes/test.ts')
  assert.deepEqual(plan.summary, {
    vitestRoot: '.',
    vitestRootReason: 'explicit-project',
    rootClaim: 'not-applicable',
    vitestConfigFiles: ['vitest.config.ts'],
    skippedConfigFiles: [],
    explicitProject: 'runtime-runes',
  })
})

test('explicit config refuses missing file, directory, symlink pointing outside repo, and symlink to directory', async (context) => {
  // Arrange
  const root = await createRepository(context)
  const outside = await createRepository(context)
  await writeRepoFile(outside, 'outside.config.ts', 'export default {}\n')
  await writeRepoFile(root, 'src/a.test.ts', 'export {}\n')
  await installVitest(root, '.', '5.0.2')
  await mkdir(join(root, 'dir-config'))
  await symlink(
    join(outside, 'outside.config.ts'),
    join(root, 'outside-link.config.ts'),
  )
  await symlink(join(root, 'dir-config'), join(root, 'dir-link.config.ts'))
  await symlink(outside, join(root, 'outside-pkg'))
  const testFile = join(root, 'src/a.test.ts')
  const neverClaim = async () => assert.fail('must not call listRootClaim')

  // Act
  const missing = await studyRefusalOf(
    planNodeTestExecution({
      root,
      testFile,
      declaredTestFile: 'src/a.test.ts',
      config: 'missing.config.ts',
      listRootClaim: neverClaim,
    }),
  )
  const directory = await studyRefusalOf(
    planNodeTestExecution({
      root,
      testFile,
      declaredTestFile: 'src/a.test.ts',
      config: 'dir-config',
      listRootClaim: neverClaim,
    }),
  )
  const outsideLink = await studyRefusalOf(
    planNodeTestExecution({
      root,
      testFile,
      declaredTestFile: 'src/a.test.ts',
      config: 'outside-link.config.ts',
      listRootClaim: neverClaim,
    }),
  )
  const dirLink = await studyRefusalOf(
    planNodeTestExecution({
      root,
      testFile,
      declaredTestFile: 'src/a.test.ts',
      config: 'dir-link.config.ts',
      listRootClaim: neverClaim,
    }),
  )
  const outsidePkg = await studyRefusalOf(
    planNodeTestExecution({
      root,
      testFile,
      declaredTestFile: 'src/a.test.ts',
      project: 'unit',
      packageRoot: 'outside-pkg',
      listRootClaim: neverClaim,
    }),
  )
  const invalidProject = await studyRefusalOf(
    planNodeTestExecution({
      root,
      testFile,
      declaredTestFile: 'src/a.test.ts',
      project: 'unit*',
      listRootClaim: neverClaim,
    }),
  )

  // Assert
  assert.equal(missing.code, 'INVALID_CONFIGURATION')
  assert.match(missing.message, /does not exist/)
  assert.equal(directory.code, 'INVALID_CONFIGURATION')
  assert.match(directory.message, /is a directory/)
  assert.equal(outsideLink.code, 'INVALID_CONFIGURATION')
  assert.match(outsideLink.message, /outside the opened repository/)
  assert.equal(dirLink.code, 'INVALID_CONFIGURATION')
  assert.match(dirLink.message, /not a readable regular file/)
  assert.equal(outsidePkg.code, 'INVALID_CONFIGURATION')
  assert.match(outsidePkg.message, /outside the opened repository/)
  assert.equal(invalidProject.code, 'INVALID_CONFIGURATION')
  assert.match(invalidProject.message, /not a literal Vitest project name/)
})

test('listVitestTestFiles passes --config= and --project= as single argv tokens before the file filter', async (context) => {
  // Arrange
  const directory = await createRepository(context)
  const workspace = await createRepository(context)
  const program = join(directory, 'vitest.mjs')
  const recordedPath = join(directory, 'started.json')
  await writeFile(
    program,
    `import { writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
writeFileSync(${JSON.stringify(recordedPath)}, JSON.stringify({ argv, cwd: process.cwd() }));
const output = argv.find((arg) => arg.startsWith('--json='))?.slice('--json='.length);
writeFileSync(output, JSON.stringify([{ file: '/repo/packages/svelte/tests/runes/test.ts', projectName: 'runtime-runes' }]));
`,
  )

  // Act
  const files = await listVitestTestFiles({
    node: process.execPath,
    program,
    vitestRoot: workspace,
    config: '/repo/vitest.unit.config.ts',
    project: 'runtime-runes',
    filter: 'packages/svelte/tests/runes/test.ts',
    excludes: [],
    signal: new AbortController().signal,
  })
  const started = JSON.parse(await readFile(recordedPath, 'utf8')) as {
    argv: string[]
    cwd: string
  }

  // Assert
  assert.deepEqual(files, [
    {
      file: '/repo/packages/svelte/tests/runes/test.ts',
      projectName: 'runtime-runes',
    },
  ])
  const jsonArg = started.argv.find((arg) => arg.startsWith('--json='))
  assert.ok(jsonArg)
  assert.deepEqual(started.argv, [
    'list',
    '--filesOnly',
    '--config=/repo/vitest.unit.config.ts',
    '--project=runtime-runes',
    jsonArg,
    'packages/svelte/tests/runes/test.ts',
  ])
  assert.equal(started.cwd, workspace)
})

test('prepareNodeTestLaunch passes identical --config= and --project= to both listing and run and verifies exact single entry plus projectName', async (context) => {
  // Arrange
  const { root, configuration, canonicalTestFile } =
    await createExplicitFixture(context, {
      configPath: 'packages/svelte/vitest.runes.config.ts',
      project: 'runtime-runes',
      testFile: 'packages/svelte/tests/runes/test.ts',
      sourceFile: 'packages/svelte/src/runes.ts',
    })
  const plan = await planNodeTestExecution({
    root,
    testFile: canonicalTestFile,
    declaredTestFile: configuration.testFile,
    config: configuration.config,
    project: configuration.project,
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  const requests: ListVitestTestFilesRequest[] = []
  const listTestFiles = async (
    request: ListVitestTestFilesRequest,
  ): Promise<VitestListedFile[]> => {
    requests.push(request)
    if (requests.length === 1)
      return [
        { file: canonicalTestFile, projectName: 'runtime-runes' },
        {
          file: join(root, 'packages/svelte/tests/runes/test-other.ts'),
          projectName: 'runtime-runes',
        },
      ]
    return [{ file: canonicalTestFile, projectName: 'runtime-runes' }]
  }

  // Act
  const launch = await prepareNodeTestLaunch(
    root,
    configuration,
    listTestFiles,
    plan,
  )
  context.after(() => removeTestFolder(launch.report.directory))

  // Assert
  const expectedConfigPath = join(
    root,
    'packages/svelte/vitest.runes.config.ts',
  )
  assert.equal(requests.length, 2)
  assert.equal(requests[0]?.config, expectedConfigPath)
  assert.equal(requests[0]?.project, 'runtime-runes')
  assert.equal(requests[1]?.config, expectedConfigPath)
  assert.equal(requests[1]?.project, 'runtime-runes')
  assert.equal(launch.args[0], 'run')
  assert.equal(launch.args[1], `--config=${expectedConfigPath}`)
  assert.equal(launch.args[2], '--project=runtime-runes')
  assert.equal(launch.args[3], 'tests/runes/test.ts')
  assert.equal(launch.explicitConfig?.realPath, expectedConfigPath)
})

test('prepareNodeTestLaunch refuses when listed projectName differs, is missing, or multiple projects match', async (context) => {
  // Arrange
  const { root, configuration, canonicalTestFile } =
    await createExplicitFixture(context, {
      configPath: 'vitest.unit.config.ts',
      project: 'runtime-runes',
      testFile: 'packages/svelte/tests/runes/test.ts',
    })
  const plan = await planNodeTestExecution({
    root,
    testFile: canonicalTestFile,
    declaredTestFile: configuration.testFile,
    config: configuration.config,
    project: configuration.project,
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })

  // Act
  const wrongProject = await studyRefusalOf(
    prepareNodeTestLaunch(
      root,
      configuration,
      async () => [{ file: canonicalTestFile, projectName: 'other-project' }],
      plan,
    ),
  )
  const missingProject = await studyRefusalOf(
    prepareNodeTestLaunch(
      root,
      configuration,
      async () => [{ file: canonicalTestFile }],
      plan,
    ),
  )
  const emptyList = await studyRefusalOf(
    prepareNodeTestLaunch(root, configuration, async () => [], plan),
  )
  const twoProjects = await studyRefusalOf(
    prepareNodeTestLaunch(
      root,
      configuration,
      async () => [
        { file: canonicalTestFile, projectName: 'runtime-runes' },
        { file: canonicalTestFile, projectName: 'runtime-legacy' },
      ],
      plan,
    ),
  )

  // Assert
  assert.equal(wrongProject.code, 'INVALID_CONFIGURATION')
  assert.match(wrongProject.message, /project "other-project"/)
  assert.match(wrongProject.message, /declared project "runtime-runes"/)
  assert.equal(missingProject.code, 'INVALID_CONFIGURATION')
  assert.match(missingProject.message, /no projectName/)
  assert.equal(emptyList.code, 'INVALID_CONFIGURATION')
  assert.match(emptyList.message, /does not select the cited test file/)
  assert.equal(twoProjects.code, 'INVALID_CONFIGURATION')
  assert.match(twoProjects.message, /2 Vitest projects/)
})

test('explicit config identity is re-verified before first listing, before confirmation listing, after listing, and before spawn', async (context) => {
  // Arrange — 1) Mutation before first listing
  const beforeFirst = await createExplicitFixture(context, {
    configPath: 'vitest.unit.config.ts',
    testFile: 'src/unit.test.ts',
  })
  const plan1 = await planNodeTestExecution({
    root: beforeFirst.root,
    testFile: beforeFirst.canonicalTestFile,
    declaredTestFile: beforeFirst.configuration.testFile,
    config: beforeFirst.configuration.config,
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  await writeRepoFile(
    beforeFirst.root,
    'vitest.unit.config.ts',
    'export default { test: { mutated: 1 } }\n',
  )
  let firstListCalls = 0

  // Act / Assert — 1)
  const refused1 = await studyRefusalOf(
    prepareNodeTestLaunch(
      beforeFirst.root,
      beforeFirst.configuration,
      async () => {
        firstListCalls += 1
        return [{ file: beforeFirst.canonicalTestFile }]
      },
      plan1,
    ),
  )
  assert.equal(refused1.code, 'INVALID_CONFIGURATION')
  assert.match(refused1.message, /changed after planning/)
  assert.equal(firstListCalls, 0)

  // Arrange — 2) Mutation between first listing and second confirmation listing
  const betweenListings = await createExplicitFixture(context, {
    configPath: 'vitest.unit.config.ts',
    testFile: 'src/unit.test.ts',
  })
  const plan2 = await planNodeTestExecution({
    root: betweenListings.root,
    testFile: betweenListings.canonicalTestFile,
    declaredTestFile: betweenListings.configuration.testFile,
    config: betweenListings.configuration.config,
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  let betweenListCalls = 0

  // Act / Assert — 2)
  const refused2 = await studyRefusalOf(
    prepareNodeTestLaunch(
      betweenListings.root,
      betweenListings.configuration,
      async () => {
        betweenListCalls += 1
        await writeRepoFile(
          betweenListings.root,
          'vitest.unit.config.ts',
          'export default { test: { mutated: 2 } }\n',
        )
        return [
          { file: betweenListings.canonicalTestFile },
          { file: join(betweenListings.root, 'src/other.test.ts') },
        ]
      },
      plan2,
    ),
  )
  assert.equal(refused2.code, 'INVALID_CONFIGURATION')
  assert.match(refused2.message, /changed after planning/)
  assert.equal(
    betweenListCalls,
    1,
    'confirmation listing must never run after config changed',
  )

  // Arrange — 3) Mutation during single listing (caught before launch returns)
  const afterListing = await createExplicitFixture(context, {
    configPath: 'vitest.unit.config.ts',
    testFile: 'src/unit.test.ts',
  })
  const plan3 = await planNodeTestExecution({
    root: afterListing.root,
    testFile: afterListing.canonicalTestFile,
    declaredTestFile: afterListing.configuration.testFile,
    config: afterListing.configuration.config,
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })

  // Act / Assert — 3)
  const refused3 = await studyRefusalOf(
    prepareNodeTestLaunch(
      afterListing.root,
      afterListing.configuration,
      async () => {
        await rm(join(afterListing.root, 'vitest.unit.config.ts'))
        return [{ file: afterListing.canonicalTestFile }]
      },
      plan3,
    ),
  )
  assert.equal(refused3.code, 'INVALID_CONFIGURATION')
  assert.match(refused3.message, /no longer a readable regular file/)

  // Arrange — 4) Pre-spawn identity check helper used by OwnedNodeTestRun
  const preSpawn = await createExplicitFixture(context, {
    configPath: 'vitest.unit.config.ts',
    testFile: 'src/unit.test.ts',
  })
  const plan4: NodeTestExecutionPlan = await planNodeTestExecution({
    root: preSpawn.root,
    testFile: preSpawn.canonicalTestFile,
    declaredTestFile: preSpawn.configuration.testFile,
    config: preSpawn.configuration.config,
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  await writeRepoFile(
    preSpawn.root,
    'vitest.unit.config.ts',
    'export default { test: { mutated: 4 } }\n',
  )

  // Act / Assert — 4)
  const refused4 = await studyRefusalOf(
    verifyExplicitVitestConfigIdentity(
      preSpawn.root,
      preSpawn.canonicalTestFile,
      plan4.explicitConfig!,
    ),
  )
  assert.equal(refused4.code, 'INVALID_CONFIGURATION')
  assert.match(refused4.message, /changed after planning/)
})

test('verifyExplicitPlan rejects root config additions, refused root entries, and closer configs for implicit project plans', async (context) => {
  // Arrange — 1) Root has no config at plan time, so project falls back to packages/eve/vitest.config.ts
  const rootAdded = await createExplicitFixture(context, {
    project: 'unit',
    testFile: 'packages/eve/src/unit.test.ts',
    sourceFile: 'packages/eve/src/feature.ts',
  })
  await writeRepoFile(
    rootAdded.root,
    'packages/eve/vitest.config.ts',
    'export default {}\n',
  )
  const planRootAdded = await planNodeTestExecution({
    root: rootAdded.root,
    testFile: rootAdded.canonicalTestFile,
    declaredTestFile: rootAdded.configuration.testFile,
    project: 'unit',
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  assert.equal(planRootAdded.vitestRoot, join(rootAdded.root, 'packages/eve'))
  await writeRepoFile(rootAdded.root, 'vitest.config.ts', 'export default {}\n')

  // Act / Assert — 1) Newly added root config invalidates the subpackage implicit project plan
  const refusedRootAdded = await studyRefusalOf(
    prepareNodeTestLaunch(
      rootAdded.root,
      rootAdded.configuration,
      async () => assert.fail('must refuse before listing'),
      planRootAdded,
    ),
  )
  assert.equal(refusedRootAdded.code, 'INVALID_CONFIGURATION')
  assert.match(refusedRootAdded.message, /vitest\.config\.ts/)

  // Arrange — 2) Refused config-named folder added at repository root after planning
  const rootRefused = await createExplicitFixture(context, {
    project: 'unit',
    testFile: 'packages/eve/src/unit.test.ts',
    sourceFile: 'packages/eve/src/feature.ts',
  })
  await writeRepoFile(
    rootRefused.root,
    'packages/eve/vitest.config.ts',
    'export default {}\n',
  )
  const planRootRefused = await planNodeTestExecution({
    root: rootRefused.root,
    testFile: rootRefused.canonicalTestFile,
    declaredTestFile: rootRefused.configuration.testFile,
    project: 'unit',
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  await mkdir(join(rootRefused.root, 'vitest.config.ts'))

  // Act / Assert — 2) Refused root config entry invalidates implicit project plan
  const refusedRootEntry = await studyRefusalOf(
    prepareNodeTestLaunch(
      rootRefused.root,
      rootRefused.configuration,
      async () => assert.fail('must refuse before listing'),
      planRootRefused,
    ),
  )
  assert.equal(refusedRootEntry.code, 'INVALID_CONFIGURATION')
  assert.match(refusedRootEntry.message, /folder or a link/)

  // Arrange — 3) Closer config added above testFile after planning
  const closerAdded = await createExplicitFixture(context, {
    project: 'unit',
    testFile: 'packages/eve/sub/unit.test.ts',
    sourceFile: 'packages/eve/src/feature.ts',
  })
  await writeRepoFile(
    closerAdded.root,
    'packages/eve/vitest.config.ts',
    'export default {}\n',
  )
  const planCloser = await planNodeTestExecution({
    root: closerAdded.root,
    testFile: closerAdded.canonicalTestFile,
    declaredTestFile: closerAdded.configuration.testFile,
    project: 'unit',
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  await writeRepoFile(
    closerAdded.root,
    'packages/eve/sub/vitest.config.ts',
    'export default {}\n',
  )

  // Act / Assert — 3) Closer config changes the implicit project walk
  const refusedCloser = await studyRefusalOf(
    prepareNodeTestLaunch(
      closerAdded.root,
      closerAdded.configuration,
      async () => assert.fail('must refuse before listing'),
      planCloser,
    ),
  )
  assert.equal(refusedCloser.code, 'INVALID_CONFIGURATION')
  assert.match(refusedCloser.message, /packages\/eve\/sub/)

  // Arrange — 4) No configs anywhere at plan time (vitestRoot === root, empty configFiles), then subpackage config added
  const noConfigInitially = await createExplicitFixture(context, {
    project: 'unit',
    testFile: 'packages/eve/src/unit.test.ts',
    sourceFile: 'packages/eve/src/feature.ts',
  })
  const planNoConfig = await planNodeTestExecution({
    root: noConfigInitially.root,
    testFile: noConfigInitially.canonicalTestFile,
    declaredTestFile: noConfigInitially.configuration.testFile,
    project: 'unit',
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  assert.equal(planNoConfig.vitestRoot, noConfigInitially.root)
  await writeRepoFile(
    noConfigInitially.root,
    'packages/eve/vitest.config.ts',
    'export default {}\n',
  )

  // Act / Assert — 4) Newly added package config invalidates no-config root project plan
  const refusedNoConfigDrift = await studyRefusalOf(
    prepareNodeTestLaunch(
      noConfigInitially.root,
      noConfigInitially.configuration,
      async () => assert.fail('must refuse before listing'),
      planNoConfig,
    ),
  )
  assert.equal(refusedNoConfigDrift.code, 'INVALID_CONFIGURATION')
  assert.match(refusedNoConfigDrift.message, /packages\/eve/)
})

test('explicit config and packageRoot reject traversal and absolute paths before filesystem probes and distinguish missing or dangling entries from outside symlinks', async (context) => {
  // Arrange
  const root = await createRepository(context)
  const outside = await createRepository(context)
  const outsideDir = join(outside, 'existing-dir')
  await mkdir(outsideDir)
  await writeRepoFile(outside, 'outside.config.ts', 'export default {}\n')
  await symlink(
    join(root, 'missing-target.config.ts'),
    join(root, 'dangling-config.ts'),
  )
  await symlink(join(root, 'missing-pkg-target'), join(root, 'dangling-pkg'))
  const traversalToOutsideDir = relative(root, outsideDir)
  const traversalToOutsideFile = relative(
    root,
    join(outside, 'outside.config.ts'),
  )
  const traversalToOutsideMissing = relative(
    root,
    join(outside, 'missing-outside-pkg'),
  )

  // Act
  const missingPackageRoot = await studyRefusalOf(
    resolveExplicitVitestPackageRoot(root, 'packages/typo'),
  )
  const danglingConfig = await studyRefusalOf(
    resolveExplicitVitestConfig(root, 'dangling-config.ts'),
  )
  const danglingPackageRoot = await studyRefusalOf(
    resolveExplicitVitestPackageRoot(root, 'dangling-pkg'),
  )
  const absoluteDirConfig = await studyRefusalOf(
    resolveExplicitVitestConfig(root, outsideDir),
  )
  const traversalDirConfig = await studyRefusalOf(
    resolveExplicitVitestConfig(root, traversalToOutsideDir),
  )
  const traversalFileConfig = await studyRefusalOf(
    resolveExplicitVitestConfig(root, traversalToOutsideFile),
  )
  const absoluteMissingPkg = await studyRefusalOf(
    resolveExplicitVitestPackageRoot(root, join(outside, 'missing-outside')),
  )
  const traversalMissingPkg = await studyRefusalOf(
    resolveExplicitVitestPackageRoot(root, traversalToOutsideMissing),
  )

  // Assert — missing folder and dangling links never misreport outside containment
  assert.equal(missingPackageRoot.code, 'INVALID_CONFIGURATION')
  assert.match(
    missingPackageRoot.message,
    /does not exist in the opened repository/,
  )
  assert.equal(danglingConfig.code, 'INVALID_CONFIGURATION')
  assert.match(danglingConfig.message, /does not exist or cannot be resolved/)
  assert.equal(danglingPackageRoot.code, 'INVALID_CONFIGURATION')
  assert.match(
    danglingPackageRoot.message,
    /does not exist or cannot be resolved/,
  )
  // Assert — traversal and absolute paths reject before lstat/realpath (no directory vs missing status leak)
  for (const refusal of [
    absoluteDirConfig,
    traversalDirConfig,
    traversalFileConfig,
    absoluteMissingPkg,
    traversalMissingPkg,
  ]) {
    assert.equal(refusal.code, 'INVALID_CONFIGURATION')
    assert.match(refusal.message, /resolves outside the opened repository/)
  }
})

test('planNodeTestExecution refuses packageRoot without config or project as defense in depth', async (context) => {
  // Arrange
  const root = await createRepository(context)
  await writeRepoFile(root, 'packages/eve/src/a.test.ts', 'export {}\n')
  await installVitest(root, '.', '5.0.2')
  const testFile = join(root, 'packages/eve/src/a.test.ts')

  // Act
  const refused = await studyRefusalOf(
    planNodeTestExecution({
      root,
      testFile,
      declaredTestFile: 'packages/eve/src/a.test.ts',
      packageRoot: 'packages/eve',
      listRootClaim: async () => assert.fail('must not call listRootClaim'),
    }),
  )

  // Assert
  assert.equal(refused.code, 'INVALID_CONFIGURATION')
  assert.match(refused.message, /packageRoot requires config or project/)
})

test('formatVitestProjectOption quotes numeric-looking project names so Vitest CLI preserves strings while keeping plain names intact', async (context) => {
  // Arrange — emulate Vitest's cac/mri numeric coercion + removeQuotes transform in a real list child process.
  const directory = await createRepository(context)
  const workspace = await createRepository(context)
  const program = join(directory, 'vitest.mjs')
  await writeFile(
    program,
    `import { writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const output = argv.find((arg) => arg.startsWith('--json='))?.slice('--json='.length);
const projectArg = argv.find((arg) => arg.startsWith('--project='))?.slice('--project='.length) ?? '';
const coerced = (Number(projectArg) * 0 === 0) ? Number(projectArg) : projectArg;
const stripped = typeof coerced === 'string' && ((coerced.startsWith('"') && coerced.endsWith('"')) || (coerced.startsWith("'") && coerced.endsWith("'")))
  ? coerced.slice(1, -1)
  : coerced;
const entry = stripped === '01' || stripped === 'unit'
  ? [{ file: '/repo/src/a.test.ts', projectName: stripped }]
  : [];
writeFileSync(output, JSON.stringify(entry));
`,
  )

  // Act / Assert — helper formatting
  assert.equal(formatVitestProjectOption('unit'), '--project=unit')
  assert.equal(formatVitestProjectOption('01'), '--project="01"')
  assert.equal(formatVitestProjectOption('1e2'), '--project="1e2"')
  assert.equal(formatVitestProjectOption('0x10'), '--project="0x10"')
  assert.equal(formatVitestProjectOption('"quoted"'), `--project='"quoted"'`)

  // Act — listVitestTestFiles + prepareNodeTestLaunch preserve "01" and "unit" identically
  const numericListed = await listVitestTestFiles({
    node: process.execPath,
    program,
    vitestRoot: workspace,
    project: '01',
    filter: 'src/a.test.ts',
    excludes: [],
    signal: new AbortController().signal,
  })
  const plainListed = await listVitestTestFiles({
    node: process.execPath,
    program,
    vitestRoot: workspace,
    project: 'unit',
    filter: 'src/a.test.ts',
    excludes: [],
    signal: new AbortController().signal,
  })
  const fixture = await createExplicitFixture(context, {
    configPath: 'vitest.unit.config.ts',
    project: '01',
    testFile: 'src/a.test.ts',
    sourceFile: 'src/a.ts',
  })
  const plan = await planNodeTestExecution({
    root: fixture.root,
    testFile: fixture.canonicalTestFile,
    declaredTestFile: fixture.configuration.testFile,
    config: fixture.configuration.config,
    project: '01',
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  const prepared = await prepareNodeTestLaunch(
    fixture.root,
    fixture.configuration,
    async () => [{ file: fixture.canonicalTestFile, projectName: '01' }],
    plan,
  )
  context.after(() => removeTestFolder(prepared.report.directory))

  // Assert
  assert.deepEqual(numericListed, [
    { file: '/repo/src/a.test.ts', projectName: '01' },
  ])
  assert.deepEqual(plainListed, [
    { file: '/repo/src/a.test.ts', projectName: 'unit' },
  ])
  assert.ok(prepared.args.includes('--project="01"'))
})

test('explicit config outside test.dir selects the cited test file when cwd differs from test.dir', async (context) => {
  // Arrange — emulate Vitest's project.ts filter matching: resolve relative filter against cwd, keep absolute filter verbatim, match against test.dir files.
  const { root, configuration, canonicalTestFile } =
    await createExplicitFixture(context, {
      configPath: 'configs/vitest.unit.config.ts',
      testFile: 'packages/eve/src/unit.test.ts',
      sourceFile: 'packages/eve/src/feature.ts',
    })
  const plan = await planNodeTestExecution({
    root,
    testFile: canonicalTestFile,
    declaredTestFile: configuration.testFile,
    config: 'configs/vitest.unit.config.ts',
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  const vitestSim = join(root, 'sim-vitest.mjs')
  await writeFile(
    vitestSim,
    `import { writeFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
const argv = process.argv.slice(2);
const output = argv.find((arg) => arg.startsWith('--json='))?.slice('--json='.length);
const filter = argv[argv.length - 1];
const testDirFile = ${JSON.stringify(canonicalTestFile.split(sep).join('/'))};
const normalizedFilter = (isAbsolute(filter) ? filter : resolve(process.cwd(), filter)).replace(/\\\\/g, '/');
const matched = testDirFile.startsWith(normalizedFilter) ? [{ file: testDirFile }] : [];
writeFileSync(output, JSON.stringify(matched));
`,
  )

  // Act
  const listed = await listVitestTestFiles({
    node: process.execPath,
    program: vitestSim,
    vitestRoot: plan.vitestRoot,
    config: plan.explicitConfig?.realPath,
    filter: plan.filter,
    excludes: [],
    signal: new AbortController().signal,
  })

  // Assert
  assert.deepEqual(listed, [{ file: canonicalTestFile.split(sep).join('/') }])
})

test('resolveExplicitVitestConfig rejects configs larger than 1 MiB at stat time and when growing past 1 MiB during read', async (context) => {
  // Arrange — 1) Stat-time > 1 MiB refusal
  const root = await createRepository(context)
  const oversizedConfig =
    'export default {} // ' + 'a'.repeat(NODE_TEST_ROOT_CONFIG_HASH_LIMIT_BYTES)
  await writeRepoFile(root, 'vitest.huge.config.ts', oversizedConfig)

  // Act / Assert — 1)
  const refusedStat = await studyRefusalOf(
    resolveExplicitVitestConfig(root, 'vitest.huge.config.ts'),
  )
  assert.equal(refusedStat.code, 'INVALID_CONFIGURATION')
  assert.match(refusedStat.message, /1 MiB/)

  // Arrange — 2) Growth past 1 MiB during read (readUpToLimit returns undefined)
  await writeRepoFile(root, 'vitest.grow.config.ts', 'export default {}\n')
  const entriesModule = await loadModule<typeof ReadVitestConfigEntriesModule>(
    resolve(__dirname, '../utils/readVitestConfigEntries.js'),
    {
      './readUpToLimit': {
        readUpToLimit: async () => undefined,
      },
    },
  )

  // Act / Assert — 2)
  const refusedGrowth = await studyRefusalOf(
    entriesModule.resolveExplicitVitestConfig(root, 'vitest.grow.config.ts'),
  )
  assert.equal(refusedGrowth.code, 'INVALID_CONFIGURATION')
  assert.match(refusedGrowth.message, /1 MiB/)
})

test('explicit packageRoot directory identity (dev:ino) is verified before first listing, before confirmation listing, after listing, and before spawn', async (context) => {
  const replacePackageRoot = async (
    root: string,
    relativeDir: string,
  ): Promise<void> => {
    const dirPath = join(root, relativeDir)
    const backup = join(root, `${relativeDir}-old`)
    const { cp, rename } = await import('node:fs/promises')
    await rm(backup, { recursive: true, force: true })
    // Move original directory aside and recreate an identical directory tree on a brand-new inode so only directory identity changed.
    await rename(dirPath, backup)
    await cp(backup, dirPath, { recursive: true })
  }

  // Arrange — 1) Replaced before first listing (config sits OUTSIDE packageRoot so config inode is unchanged)
  const beforeFirst = await createExplicitFixture(context, {
    configPath: 'configs/vitest.unit.config.ts',
    packageRoot: 'packages/eve',
    testFile: 'packages/eve/src/unit.test.ts',
    sourceFile: 'packages/eve/src/feature.ts',
  })
  const plan1 = await planNodeTestExecution({
    root: beforeFirst.root,
    testFile: beforeFirst.canonicalTestFile,
    declaredTestFile: beforeFirst.configuration.testFile,
    config: 'configs/vitest.unit.config.ts',
    packageRoot: 'packages/eve',
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  await replacePackageRoot(beforeFirst.root, 'packages/eve')
  let firstCalls = 0

  // Act / Assert — 1)
  const refused1 = await studyRefusalOf(
    prepareNodeTestLaunch(
      beforeFirst.root,
      beforeFirst.configuration,
      async () => {
        firstCalls += 1
        return [{ file: beforeFirst.canonicalTestFile }]
      },
      plan1,
    ),
  )
  assert.equal(refused1.code, 'INVALID_CONFIGURATION')
  assert.match(
    refused1.message,
    /packageRoot packages\/eve changed after planning/,
  )
  assert.equal(firstCalls, 0)

  // Arrange — 2) Replaced between first listing and confirmation listing
  const between = await createExplicitFixture(context, {
    configPath: 'configs/vitest.unit.config.ts',
    packageRoot: 'packages/eve',
    testFile: 'packages/eve/src/unit.test.ts',
    sourceFile: 'packages/eve/src/feature.ts',
  })
  const plan2 = await planNodeTestExecution({
    root: between.root,
    testFile: between.canonicalTestFile,
    declaredTestFile: between.configuration.testFile,
    config: 'configs/vitest.unit.config.ts',
    packageRoot: 'packages/eve',
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  let betweenCalls = 0

  // Act / Assert — 2)
  const refused2 = await studyRefusalOf(
    prepareNodeTestLaunch(
      between.root,
      between.configuration,
      async () => {
        betweenCalls += 1
        await replacePackageRoot(between.root, 'packages/eve')
        return [
          { file: between.canonicalTestFile },
          { file: join(between.root, 'packages/eve/src/other.test.ts') },
        ]
      },
      plan2,
    ),
  )
  assert.equal(refused2.code, 'INVALID_CONFIGURATION')
  assert.match(
    refused2.message,
    /packageRoot packages\/eve changed after planning/,
  )
  assert.equal(betweenCalls, 1)

  // Arrange — 3) Pre-spawn helper called by OwnedNodeTestRun.verifyLaunchBeforeSpawn
  const preSpawn = await createExplicitFixture(context, {
    configPath: 'configs/vitest.unit.config.ts',
    packageRoot: 'packages/eve',
    testFile: 'packages/eve/src/unit.test.ts',
    sourceFile: 'packages/eve/src/feature.ts',
  })
  const plan3 = await planNodeTestExecution({
    root: preSpawn.root,
    testFile: preSpawn.canonicalTestFile,
    declaredTestFile: preSpawn.configuration.testFile,
    config: 'configs/vitest.unit.config.ts',
    packageRoot: 'packages/eve',
    listRootClaim: async () => assert.fail('must bypass root claim'),
  })
  await replacePackageRoot(preSpawn.root, 'packages/eve')

  // Act / Assert — 3)
  const refused3 = await studyRefusalOf(
    verifyExplicitVitestPackageRootIdentity(
      preSpawn.root,
      preSpawn.canonicalTestFile,
      plan3.explicitPackageRoot!,
    ),
  )
  assert.equal(refused3.code, 'INVALID_CONFIGURATION')
  assert.match(
    refused3.message,
    /packageRoot packages\/eve changed after planning/,
  )
})
