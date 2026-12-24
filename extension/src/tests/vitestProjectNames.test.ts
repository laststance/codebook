import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import {
  nodeTestConfigSchema,
  type NodeTestConfiguration,
} from '../nodeTestConfigSchemas'
import { listVitestTestFiles } from '../utils/listVitestTestFiles'
import { planNodeTestExecution } from '../utils/planNodeTestExecution'
import { prepareNodeTestLaunch } from '../utils/prepareNodeTestLaunch'

import { removeTestFolder } from './utils/removeTestFolder'

const SOURCE = 'export const add = (left: number) => left + 1\n'
const TEST = "import './add'\n"

/** The project names of the fixture, as `vitest.config.js` of `sveltejs/svelte` makes them for its split suites, beside one that differs in case only and one a loose pattern would also match. */
const PROJECT_NAMES = [
  'svelte',
  'runtime-runes (1/4)',
  'runtime-runes (2/4)',
  'runtime-runes (inspect-trace)',
  'runtime-runes 1/4',
]

/**
 * Turns one `--project` value into the pattern Vitest 3, 4 and 5 select projects with: `wildcardPatternToRegExp` of Vitest's `utils/base.ts`, where only `*` is a wildcard and the case does not count.
 * Its compiled text runs inside {@link VITEST_PROGRAM}.
 * @param pattern - The option's value.
 * @returns The pattern a project's name is tested with.
 * @example projectPattern('runtime-runes (1/4)').test('runtime-runes 1/4') // => false
 */
function projectPattern(pattern: string): RegExp {
  const literals = pattern
    .split('*')
    .map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^${literals.join('.*')}$`, 'i')
}

/** A stand-in for Vitest's `list --filesOnly` that lists the one test file once for every project the `--project` option selects. */
const VITEST_PROGRAM = `import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
${projectPattern.toString()}
const valueOf = (option) => process.argv.find((word) => word.startsWith(option))?.slice(option.length)
const project = valueOf('--project=')
const names = ${JSON.stringify(PROJECT_NAMES)}
const selected = project === undefined ? names : names.filter((name) => projectPattern(project).test(name))
const file = join(process.cwd(), 'tests/runtime-runes/test.ts')
writeFileSync(valueOf('--json='), JSON.stringify(selected.map((projectName) => ({ file, projectName }))))
`

/**
 * Makes a repository whose one test file belongs to every project of {@link PROJECT_NAMES}, with the Vitest stand-in installed, and the declaration of a run of it.
 * @param context - The test, which removes the repository at its end.
 * @param project - The declared Vitest project, if any.
 * @returns The repository's real root and the parsed declaration.
 * @example const { root, configuration } = await createSplitSuite(context, 'runtime-runes (1/4)')
 */
async function createSplitSuite(
  context: TestContext,
  project?: string,
): Promise<{ root: string; configuration: NodeTestConfiguration }> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-vitest-projects-')),
  )
  context.after(() => removeTestFolder(root))
  const files = {
    'vitest.config.js': 'export default {}\n',
    'src/add.ts': SOURCE,
    'tests/runtime-runes/test.ts': TEST,
    'node_modules/vitest/package.json': JSON.stringify({
      name: 'vitest',
      version: '4.1.11',
    }),
    'node_modules/vitest/vitest.mjs': VITEST_PROGRAM,
  }
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  const sha256Hex = (text: string) =>
    createHash('sha256').update(text).digest('hex')
  const configuration = nodeTestConfigSchema.parse({
    version: 1,
    adapter: 'vitest-node',
    book: { bookId: 'runes', revision: 1, nodeId: 'add', anchorIndex: 0 },
    testFile: 'tests/runtime-runes/test.ts',
    testHash: sha256Hex(TEST),
    testTitles: ['action-context (dom)'],
    ...(project === undefined ? {} : { project }),
    source: { path: 'src/add.ts', hash: sha256Hex(SOURCE), line: 1, column: 1 },
    inspections: [{ path: 'left', mode: 'value', required: true }],
  })
  return { root, configuration }
}

/**
 * Prepares the launch of the declared test with the installed Vitest stand-in doing every listing.
 * @param root - The repository's real root.
 * @param configuration - The declaration.
 * @returns The prepared launch.
 * @example (await prepareSplitSuite(root, configuration)).args // => ['run', '--project=runtime-runes (1/4)', …]
 */
async function prepareSplitSuite(
  root: string,
  configuration: NodeTestConfiguration,
) {
  const plan = await planNodeTestExecution({
    root,
    testFile: join(root, configuration.testFile),
    declaredTestFile: configuration.testFile,
    ...(configuration.project === undefined
      ? {}
      : { project: configuration.project }),
    listRootClaim: async () =>
      assert.fail('a test at the root config needs no root claim'),
  })
  return prepareNodeTestLaunch(
    root,
    configuration,
    (request) =>
      listVitestTestFiles({
        ...request,
        node: process.execPath,
        signal: new AbortController().signal,
      }),
    plan,
  )
}

// Protects from: the schema refusing "(" and ")", so the split suites of sveltejs/svelte could not run at all.
test('a test of a suite split over projects such as "runtime-runes (1/4)" runs in the one project it declares', async (context) => {
  // Arrange
  const { root, configuration } = await createSplitSuite(
    context,
    'runtime-runes (1/4)',
  )

  // Act
  const launch = await prepareSplitSuite(root, configuration)
  context.after(() => removeTestFolder(launch.report.directory))

  // Assert: the launch passes the name as it is, and names it in the run's manifest facts.
  assert.equal(launch.args[1], '--project=runtime-runes (1/4)')
  assert.equal(launch.execution.explicitProject, 'runtime-runes (1/4)')
})

// Protects from: a refusal that says "several projects" and leaves the chat to guess their names from a config that computes them.
test('a test that several Vitest projects include is refused with the names to choose from', async (context) => {
  // Arrange
  const { root, configuration } = await createSplitSuite(context)

  // Act
  const refusal = await prepareSplitSuite(root, configuration).then(
    () => assert.fail('the launch must be refused'),
    (error: unknown) => error,
  )

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    refusal.message,
    'The cited test file belongs to 5 Vitest projects, so it would run more than once: "svelte", "runtime-runes (1/4)", "runtime-runes (2/4)", "runtime-runes (inspect-trace)", "runtime-runes 1/4". Declare the one that runs the cited test as project, exactly as written here.',
  )
})
