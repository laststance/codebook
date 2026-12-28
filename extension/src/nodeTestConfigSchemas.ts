import { z } from 'zod'

import {
  BOOK_TITLE_LIMIT_CHARS,
  CONFIGURED_OBSERVATION_LIMIT,
  NODE_TEST_TITLE_PATH_LIMIT,
  PACKAGE_TEST_RUNNER_API,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  START_OPTIONS_API,
} from './constants'
import { nodeOptionsSchema } from './nodeOptionsSchema'
import { NODE_NATIVE_TEST_API } from './nodeTestNativeConstants'
import { PACKAGE_TEST_RUNNERS } from './packageTestRunnerConstants'
import {
  repositoryBookSelectionSchema,
  repositorySourceStopSchema,
  nodeTestStopInspectionsSchema,
} from './repositoryConfigSchemas'
import { repositoryHashSchema, repositoryPathSchema } from './sourceSchemas'
import { addStopInspectionIssues } from './utils/addStopInspectionIssues'

/** The `adapter` values: which test runner runs the cited test. */
const NODE_TEST_ADAPTERS = [
  'vitest-node',
  'bun-test',
  'node-native',
  ...PACKAGE_TEST_RUNNERS,
] as const
/** The runners that take each option of how a test is found. */
const RUNNER_OPTION_ADAPTERS: Readonly<
  Record<'config' | 'project' | 'packageRoot', readonly NodeTestAdapter[]>
> = {
  config: ['vitest-node', 'jest', 'mocha'],
  project: ['vitest-node', 'jest'],
  packageRoot: ['vitest-node', 'jest', 'mocha'],
}
/** One declared test runner. */
type NodeTestAdapter = (typeof NODE_TEST_ADAPTERS)[number]
/**
 * The Vitest project names `--project=<name>` selects literally.
 * Vitest 3, 4 and 5 turn the option into a regular expression that escapes every character except `*` (any text) and a leading `!` (every other project), and give neither an escape (`wildcardPatternToRegExp`), so only those two are refused, with a leading `-` and ASCII control characters. Parentheses, brackets, commas and the like are ordinary characters, as in `unit (1/4)`, one part of a suite that is split.
 */
const VITEST_PROJECT_LITERAL_PATTERN = /^[^-!*\x00-\x1f\x7f][^*\x00-\x1f\x7f]*$/

/**
 * Checks whether a candidate Vitest `project` name is one that Vitest selects literally (non-empty, bounded, no `*`, no leading `!` or `-`, no leading/trailing whitespace, no control characters).
 * Called by `vitestProjectSchema` and by `planNodeTestExecution` as defense in depth.
 *
 * @param name - Candidate Vitest project name.
 * @returns `true` when `name` is a valid literal project name.
 * @example isValidVitestProjectName('unit (1/4)') // => true
 * @example isValidVitestProjectName('runtime-*') // => false
 */
export function isValidVitestProjectName(name: string): boolean {
  return (
    name.length >= 1 &&
    name.length <= BOOK_TITLE_LIMIT_CHARS &&
    name.trim() === name &&
    VITEST_PROJECT_LITERAL_PATTERN.test(name)
  )
}

/** The cited test file under any name: Vitest's own listing says whether it is one of its tests, and Bun and Node run the one file they are given, whatever its name. */
const testFileSchema = repositoryPathSchema
  // Vitest and Node receive this path as an argument; a leading dash would be parsed as an option such as --config.
  .refine(
    (path) => !path.startsWith('-'),
    'A test file path cannot begin with "-".',
  )
const vitestConfigSchema = repositoryPathSchema
  .refine(
    (path) => !path.startsWith('-'),
    'A Vitest config file path cannot begin with "-".',
  )
  .describe(
    `Optional under adapters "vitest-node", "jest" and "mocha": repository-relative path to the runner's own configuration file, for example "vitest.unit.config.ts", "config/jest.unit.config.js" or "test/.mocharc.integration.json", when the runner does not find it by itself. Passed as --config=<path>.`,
  )
const vitestProjectSchema = z
  .string()
  .min(1)
  .max(BOOK_TITLE_LIMIT_CHARS)
  .refine(
    isValidVitestProjectName,
    'Vitest project must be one project\'s own name, as Vitest lists it (for example "unit" or "unit (1/4)"): without "*" and without a leading "!", which Vitest reads as a pattern and cannot escape, and without a leading "-", leading/trailing whitespace or control characters.',
  )
  .describe(
    `Optional under adapter "vitest-node": the exact name of one Vitest workspace project, parentheses included since API ${START_OPTIONS_API} (for example "unit (1/4)"), passed as --project=<name> to both listing and execution. Under adapter "jest": the displayName of the one Jest project that runs the test, needed when several projects run the file.`,
  )
const vitestPackageRootSchema = z
  .union([
    z.literal('.'),
    repositoryPathSchema.refine(
      (path) => !path.startsWith('-'),
      'A Vitest package root path cannot begin with "-".',
    ),
  ])
  .describe(
    'Optional: the repository-relative folder the runner starts in ("." for the repository root). Under adapter "vitest-node" only together with config or project, where it defaults to dirname(config). Under adapters "jest" and "mocha" it defaults to the nearest folder at or above the test that configures the runner or calls it in a script.',
  )
const testTitleSchema = z
  .string()
  .min(1)
  .max(BOOK_TITLE_LIMIT_CHARS)
  .regex(/^[^\x00-\x1f\x7f]+$/)
/** One additional stop of a Node profile: a cited source position, the book anchor it explains and its inspections; shared by {@link nodeTestConfigSchema} and {@link nodeServerConfigSchema}. */
export const nodeTestStopSchema = repositorySourceStopSchema.extend({
  anchorIndex: repositoryBookSelectionSchema.shape.anchorIndex,
  inspections: nodeTestStopInspectionsSchema,
})

/**
 * Rejects the options that say how a runner finds its tests (`config`, `project`, `packageRoot`) where the declared runner has none, and requires `config` or `project` when `packageRoot` is given for Vitest.
 * Called by {@link nodeTestConfigSchema}'s `superRefine`.
 *
 * @param configuration - Validated candidate configuration fields.
 * @param context - Zod refinement context.
 * @example addRunnerOptionIssues({ adapter: 'mocha', project: 'unit' }, context) // records that Mocha has no projects
 */
function addRunnerOptionIssues(
  configuration: {
    adapter: NodeTestAdapter
    config?: string | undefined
    project?: string | undefined
    packageRoot?: string | undefined
  },
  context: z.RefinementCtx,
): void {
  for (const field of ['config', 'project', 'packageRoot'] as const) {
    const adapters = RUNNER_OPTION_ADAPTERS[field]
    if (
      configuration[field] !== undefined &&
      !adapters.includes(configuration.adapter)
    )
      context.addIssue({
        code: 'custom',
        path: [field],
        message: `${field} is only supported with adapter ${adapters.map((adapter) => `"${adapter}"`).join(' or ')}.`,
      })
  }
  if (
    configuration.adapter === 'vitest-node' &&
    configuration.packageRoot !== undefined &&
    configuration.config === undefined &&
    configuration.project === undefined
  )
    context.addIssue({
      code: 'custom',
      path: ['packageRoot'],
      message:
        'packageRoot requires config or project under adapter "vitest-node".',
    })
}

/** Bounds the intended repository-local test (Vitest, Jest, Mocha or Node's own runner on Node, or Bun's test runner) and its debugger observations before a runtime is acquired. @example nodeTestConfigSchema.parse({ version: 1, adapter: 'vitest-node', book, testFile: 'src/a.test.ts', testHash: sha256(testText), testTitles: ['subscription', 'notifies once'], source, inspections }) */
export const nodeTestConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z
      .enum(NODE_TEST_ADAPTERS)
      .describe(
        `The test runner, declared and never detected: "vitest-node" runs the test with the repository's own Vitest on Node; "bun-test" (API 1.47 or later) runs it with Bun's test runner (\`bun test\`); "node-native" (API ${NODE_NATIVE_TEST_API} or later) runs it with Node's built-in test runner (\`node --test\`); "jest" and "mocha" (API ${PACKAGE_TEST_RUNNER_API} or later) run it with the project's own Jest or Mocha.`,
      ),
    book: repositoryBookSelectionSchema,
    testFile: testFileSchema,
    testHash: repositoryHashSchema,
    config: vitestConfigSchema.optional(),
    project: vitestProjectSchema.optional(),
    packageRoot: vitestPackageRootSchema.optional(),
    nodeOptions: nodeOptionsSchema.optional(),
    testName: testTitleSchema
      .optional()
      .describe(
        'Retired. Saved Node histories may contain it; a new run that sends it is refused. Cite the test with testTitles.',
      ),
    testTitles: z
      .array(testTitleSchema)
      .min(1)
      .max(NODE_TEST_TITLE_PATH_LIMIT)
      .optional()
      .describe(
        'Required for a new run: every enclosing describe/suite title, outermost first, then the test title, exactly as the test runner reports them (Vitest, `bun test`, `node --test`, Jest or Mocha). Example: ["job scheduler", "runs a delayed job after its timer"].',
      ),
    source: repositorySourceStopSchema,
    inspections: nodeTestStopInspectionsSchema,
    additionalStops: z
      .array(nodeTestStopSchema)
      .max(CONFIGURED_OBSERVATION_LIMIT - 1)
      .optional(),
  })
  .superRefine((configuration, context) => {
    addRunnerOptionIssues(configuration, context)
    // Vitest and Bun start their own processes, which take no option of Node from the package's command.
    if (
      configuration.nodeOptions !== undefined &&
      (configuration.adapter === 'vitest-node' ||
        configuration.adapter === 'bun-test')
    )
      context.addIssue({
        code: 'custom',
        path: ['nodeOptions'],
        message:
          'nodeOptions is only supported with adapter "node-native", "jest" or "mocha".',
      })
    // One citation names its test once; the retired field only remains for saved histories.
    if (
      configuration.testName !== undefined &&
      configuration.testTitles !== undefined
    )
      context.addIssue({
        code: 'custom',
        path: ['testName'],
        message: 'Cite the test with testTitles only.',
      })
    // Every requested stop needs a concrete value; type-only output cannot prove the test's runtime state. The refusal names the stop and what it declares.
    addStopInspectionIssues(configuration, context)
    if (
      Buffer.byteLength(JSON.stringify(configuration)) >
      REPOSITORY_CONFIG_LIMIT_BYTES
    )
      context.addIssue({
        code: 'custom',
        message: `Node test configuration exceeds ${REPOSITORY_CONFIG_LIMIT_BYTES} bytes.`,
      })
  })

export type NodeTestConfiguration = z.infer<typeof nodeTestConfigSchema>
