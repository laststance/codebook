import { z } from 'zod'

import {
  BOOK_TITLE_LIMIT_CHARS,
  CONFIGURED_OBSERVATION_LIMIT,
  NODE_TEST_TITLE_PATH_LIMIT,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  START_OPTIONS_API,
} from './constants'
import { nodeOptionsSchema } from './nodeOptionsSchema'
import {
  NODE_NATIVE_TEST_API,
  NODE_NATIVE_TEST_FILE_PATTERN,
} from './nodeTestNativeConstants'
import {
  repositoryBookSelectionSchema,
  repositorySourceStopSchema,
  nodeTestStopInspectionsSchema,
} from './repositoryConfigSchemas'
import { repositoryHashSchema, repositoryPathSchema } from './sourceSchemas'
import { addStopInspectionIssues } from './utils/addStopInspectionIssues'

/** Standard `*.test.*` / `*.spec.*` filename pattern required by `bun-test` and accepted by `vitest-node`. */
const STANDARD_TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/
/** Vitest-only relaxed filename pattern accepting bare or hyphen/underscore-prefixed `test.ts` / `test-ssr.ts` / `spec.ts` entries once Vitest's own single-file listing proves membership. */
const VITEST_RELAXED_TEST_FILE_PATTERN =
  /(?:^|\/)(?:test|spec)(?:[-_.][^/]+)?\.[cm]?[jt]sx?$/
/**
 * The Vitest project names `--project=<name>` selects literally.
 * Vitest 3, 4 and 5 turn the option into a regular expression that escapes every character except `*` (any text) and a leading `!` (every other project), and give neither an escape (`wildcardPatternToRegExp`), so only those two are refused, with a leading `-` and ASCII control characters. Parentheses, brackets, commas and the like are ordinary characters: `runtime-runes (1/4)` in `sveltejs/svelte`.
 */
const VITEST_PROJECT_LITERAL_PATTERN = /^[^-!*\x00-\x1f\x7f][^*\x00-\x1f\x7f]*$/

/**
 * Checks whether a candidate Vitest `project` name is one that Vitest selects literally (non-empty, bounded, no `*`, no leading `!` or `-`, no leading/trailing whitespace, no control characters).
 * Called by `vitestProjectSchema` and by `planNodeTestExecution` as defense in depth.
 *
 * @param name - Candidate Vitest project name.
 * @returns `true` when `name` is a valid literal project name.
 * @example isValidVitestProjectName('runtime-runes (1/4)') // => true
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
    'Optional under adapter "vitest-node" only: repository-relative path to an explicit Vitest config file (for example "packages/eve/vitest.unit.config.ts"). Bypasses automatic root-claim discovery and passes --config=<canonicalPath> to both listing and execution.',
  )
const vitestProjectSchema = z
  .string()
  .min(1)
  .max(BOOK_TITLE_LIMIT_CHARS)
  .refine(
    isValidVitestProjectName,
    'Vitest project must be one project\'s own name, as Vitest lists it (for example "unit" or "runtime-runes (1/4)"): without "*" and without a leading "!", which Vitest reads as a pattern and cannot escape, and without a leading "-", leading/trailing whitespace or control characters.',
  )
  .describe(
    `Optional under adapter "vitest-node" only: the exact name of one Vitest workspace project, parentheses included since API ${START_OPTIONS_API} (for example "runtime-runes (1/4)"), passed as --project=<name> to both listing and execution.`,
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
    'Optional under adapter "vitest-node" when config or project is specified: explicit repository-relative invocation cwd ("." for the repository root); defaults to dirname(config) when config is specified.',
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
 * Checks whether a declared `testFile` path matches the filename rules of its declared adapter.
 *
 * Why it exists: `vitest-node` allows repository entries like `packages/svelte/tests/hydration/test.ts` and `test-ssr.ts` because Vitest's own listing verifies membership, whereas `bun-test` stays on `*.(test|spec).*` and `node-native` allows non-JSX `*.(test|spec).(js|mjs|cjs|ts|mts|cts)` only.
 * Called by {@link addAdapterTestFileIssue} during `nodeTestConfigSchema` validation.
 *
 * @param adapter - The declared test adapter.
 * @param path - Repository-relative `testFile` path.
 * @returns `true` when the filename fits the adapter's pattern.
 * @example
 * ```ts
 * testFileFitsAdapterPattern('vitest-node', 'packages/svelte/tests/runes/test.ts') // => true
 * testFileFitsAdapterPattern('node-native', 'packages/svelte/tests/runes/test.ts') // => false
 * ```
 */
function testFileFitsAdapterPattern(
  adapter: 'vitest-node' | 'bun-test' | 'node-native',
  path: string,
): boolean {
  if (adapter === 'node-native') return NODE_NATIVE_TEST_FILE_PATTERN.test(path)
  if (adapter === 'bun-test') return STANDARD_TEST_FILE_PATTERN.test(path)
  return (
    STANDARD_TEST_FILE_PATTERN.test(path) ||
    VITEST_RELAXED_TEST_FILE_PATTERN.test(path)
  )
}

/**
 * Records a `testFile` Zod issue when the filename fails the declared adapter's filename rule.
 * Called by {@link nodeTestConfigSchema}'s `superRefine`.
 *
 * @param adapter - Declared adapter.
 * @param testFile - Declared `testFile`.
 * @param context - Zod refinement context.
 * @example addAdapterTestFileIssue('node-native', 'src/a.test.tsx', context)
 */
function addAdapterTestFileIssue(
  adapter: 'vitest-node' | 'bun-test' | 'node-native',
  testFile: string,
  context: z.RefinementCtx,
): void {
  if (testFileFitsAdapterPattern(adapter, testFile)) return
  const message =
    adapter === 'node-native'
      ? 'Select a repository Node test or spec file (*.test.* or *.spec.* with .js, .mjs, .cjs, .ts, .mts or .cts; JSX/TSX files are unsupported by adapter "node-native").'
      : 'Select a repository test or spec file.'
  context.addIssue({ code: 'custom', path: ['testFile'], message })
}

/**
 * Rejects Vitest-only options (`config`, `project`, `packageRoot`) on non-Vitest adapters and requires `config` or `project` when `packageRoot` is given.
 * Called by {@link nodeTestConfigSchema}'s `superRefine`.
 *
 * @param configuration - Validated candidate configuration fields.
 * @param context - Zod refinement context.
 * @example addVitestOptionIssues(configuration, context)
 */
function addVitestOptionIssues(
  configuration: {
    adapter: 'vitest-node' | 'bun-test' | 'node-native'
    config?: string | undefined
    project?: string | undefined
    packageRoot?: string | undefined
  },
  context: z.RefinementCtx,
): void {
  if (configuration.adapter !== 'vitest-node') {
    for (const field of ['config', 'project', 'packageRoot'] as const)
      if (configuration[field] !== undefined)
        context.addIssue({
          code: 'custom',
          path: [field],
          message: `${field} is only supported with adapter "vitest-node".`,
        })
    return
  }
  if (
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

/** Bounds the intended repository-local test (Vitest on Node, Bun's test runner, or Node's built-in `node --test` runner) and its debugger observations before a runtime is acquired. @example nodeTestConfigSchema.parse({ version: 1, adapter: 'vitest-node', book, testFile: 'src/a.test.ts', testHash: sha256(testText), testTitles: ['subscription', 'notifies once'], source, inspections }) */
export const nodeTestConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z
      .enum(['vitest-node', 'bun-test', 'node-native'])
      .describe(
        `The test runner, declared and never detected: "vitest-node" runs the test with the repository's own Vitest on Node; "bun-test" (API 1.47 or later) runs it with Bun's test runner (\`bun test\`); "node-native" (API ${NODE_NATIVE_TEST_API} or later) runs it with Node's built-in test runner (\`node --test\`).`,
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
        'Required for a new run: every enclosing describe/suite title, outermost first, then the test title, exactly as the test runner reports them (Vitest, `bun test`, or `node --test`). Example: ["job scheduler", "runs a delayed job after its timer"].',
      ),
    source: repositorySourceStopSchema,
    inspections: nodeTestStopInspectionsSchema,
    additionalStops: z
      .array(nodeTestStopSchema)
      .max(CONFIGURED_OBSERVATION_LIMIT - 1)
      .optional(),
  })
  .superRefine((configuration, context) => {
    addAdapterTestFileIssue(
      configuration.adapter,
      configuration.testFile,
      context,
    )
    addVitestOptionIssues(configuration, context)
    // Vitest and Bun start their own processes: only `node --test` takes the options of the package's command.
    if (
      configuration.nodeOptions !== undefined &&
      configuration.adapter !== 'node-native'
    )
      context.addIssue({
        code: 'custom',
        path: ['nodeOptions'],
        message: 'nodeOptions is only supported with adapter "node-native".',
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
