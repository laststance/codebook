import { BUN_TEST_API, VITE_PLUS_TEST_MODULE } from '../constants'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { NODE_NATIVE_TEST_FILE_PATTERN } from '../nodeTestNativeConstants'

import {
  listLiteralLoadCalls,
  type LiteralLoadCall,
} from './listLiteralLoadCalls'

/** How a test file loads a module at run time: by a static import or re-export declaration, which is resolved before any of the file's code runs, or by a literal `import('…')` or `require('…')` call, which loads it only when the code reaches it. */
type ModuleLoadForm = LiteralLoadCall['call']

/** A runner module specifier disallowed under another declared adapter. */
type DisallowedRunnerSpecifier = 'bun:test' | 'vitest' | 'vite-plus/test'

/** A runner module disallowed under another declared adapter. */
type DisallowedRunnerRule = {
  specifier: DisallowedRunnerSpecifier
  forms: ReadonlySet<ModuleLoadForm>
}

const ALL_LOAD_FORMS: ReadonlySet<ModuleLoadForm> = new Set([
  'declaration',
  'import',
  'require',
])
const REQUIRE_ONLY: ReadonlySet<ModuleLoadForm> = new Set(['require'])

/**
 * The other test runner modules than the declared adapter runs, and the forms of loading them that the declared runner cannot run:
 * - under `vitest-node`, `bun:test` in every form: Node has no `bun:` modules;
 * - under `bun-test`, `vitest` by `require(…)` only (Bun's test runner aliases ESM imports of `vitest` to `bun:test`, but `require(…)` fails), and `vite-plus/test` in every form (Bun does not alias `vite-plus/test` to `bun:test`);
 * - under `node-native`, `bun:test`, `vitest` and `vite-plus/test` in every form: `node --test` cannot load `bun:test` or run Vitest's runner API.
 */
const OTHER_RUNNER_LOADS: Record<
  NodeTestConfiguration['adapter'],
  readonly DisallowedRunnerRule[]
> = {
  'vitest-node': [{ specifier: 'bun:test', forms: ALL_LOAD_FORMS }],
  'bun-test': [
    { specifier: 'vitest', forms: REQUIRE_ONLY },
    { specifier: VITE_PLUS_TEST_MODULE, forms: ALL_LOAD_FORMS },
  ],
  'node-native': [
    { specifier: 'bun:test', forms: ALL_LOAD_FORMS },
    { specifier: 'vitest', forms: ALL_LOAD_FORMS },
    { specifier: VITE_PLUS_TEST_MODULE, forms: ALL_LOAD_FORMS },
  ],
}

/** The declared adapter's own test runner modules: a file that also loads one of them, in any form, may pick its runner at run time (`typeof Bun !== 'undefined' ? require('bun:test') : require('vitest')`, `if (typeof Bun !== 'undefined') require('bun:test')` in a Vitest, Vite+ or `node:test` file, or an optional `import('bun:test')`), so its call that loads another runner's module need not show that the declared runner cannot run it ({@link mayPickRunnerAtRunTime}). */
const DECLARED_RUNNER_MODULES: Record<
  NodeTestConfiguration['adapter'],
  ReadonlySet<string>
> = {
  'vitest-node': new Set(['vitest', VITE_PLUS_TEST_MODULE]),
  'bun-test': new Set(['bun:test']),
  'node-native': new Set(['node:test']),
}

/**
 * Tells whether a test file that loads another runner's module in a form the declared runner cannot run may still run under the declared runner, because a condition may skip every such load: each is a call, and the file also loads the declared runner's own module, by a declaration or a call.
 * Called by {@link findDisallowedRunner}.
 * @param otherRunnerLoads - The file's loads of the other runner's module in forms the declared runner cannot run ({@link OTHER_RUNNER_LOADS}).
 * @param declaredRunnerLoads - The file's loads of the declared runner's own module ({@link DECLARED_RUNNER_MODULES}).
 * @returns `true` when every disallowed load is a call and the file loads the declared runner's module in any form; `false` otherwise.
 * @example
 * mayPickRunnerAtRunTime([{ call: 'require', specifier: 'bun:test' }], [{ call: 'require', specifier: 'vitest' }]) // => true
 */
function mayPickRunnerAtRunTime(
  otherRunnerLoads: readonly LiteralLoadCall[],
  declaredRunnerLoads: readonly LiteralLoadCall[],
): boolean {
  // A declaration of the other runner's module is resolved before any of the file's code runs, so no condition can skip it.
  if (otherRunnerLoads.some((load) => load.call === 'declaration')) return false
  // Beside any load of the declared runner's module, a condition the check cannot read may skip each call of the other one.
  return declaredRunnerLoads.length > 0
}

/**
 * Words the refusal of a test file written for another test runner than the declared adapter runs; refusals and `codebook://help/node-test` share it.
 * @param adapter - The declared adapter.
 * @param testFile - The configuration's repository-relative test file.
 * @param loadedRunner - Which incompatible runner module the file loaded (`"bun:test"`, `"vitest"` or `"vite-plus/test"`).
 * @returns The `INVALID_CONFIGURATION` sentence naming the file, the loaded runner module, the declared adapter, and the adapter to declare.
 * @example
 * testFileAdapterMismatchText('node-native', 'scripts/a.test.mjs', 'vitest')
 * // => 'node-test preparation refused: testFile scripts/a.test.mjs loads vitest, Vitest\'s test runner, but the configuration declares adapter "node-native". Declare adapter "vitest-node" and start with a new key.'
 */
export function testFileAdapterMismatchText(
  adapter: NodeTestConfiguration['adapter'],
  testFile: string,
  loadedRunner: DisallowedRunnerSpecifier = 'vitest',
): string {
  if (adapter === 'vitest-node')
    return `node-test preparation refused: testFile ${testFile} imports bun:test, Bun's test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API ${BUN_TEST_API} or later) and start with a new key.`
  if (adapter === 'bun-test')
    return loadedRunner === VITE_PLUS_TEST_MODULE
      ? `node-test preparation refused: testFile ${testFile} loads ${VITE_PLUS_TEST_MODULE}, Vitest's test runner via vite-plus, which Bun's test runner does not alias to bun:test, but the configuration declares adapter "bun-test". Declare adapter "vitest-node" and start with a new key.`
      : `node-test preparation refused: testFile ${testFile} calls require('${loadedRunner}'), which Bun's test runner cannot load (it runs an import of vitest as bun:test, but not a require), but the configuration declares adapter "bun-test". Declare adapter "vitest-node" and start with a new key.`
  if (loadedRunner === 'bun:test')
    return `node-test preparation refused: testFile ${testFile} imports bun:test, Bun's test runner, but the configuration declares adapter "node-native". Declare adapter "bun-test" (API ${BUN_TEST_API} or later) and start with a new key.`
  return `node-test preparation refused: testFile ${testFile} loads ${loadedRunner}, Vitest's test runner, but the configuration declares adapter "node-native". Declare adapter "vitest-node" and start with a new key.`
}

/**
 * Finds the first incompatible runner module loaded unconditionally by a test file under the declared adapter.
 * Called by {@link assertTestFileFitsAdapter}.
 *
 * @param adapter - Declared adapter.
 * @param loads - All literal runtime module loads found in the file.
 * @returns The disallowed runner specifier, or `undefined` when the file fits the adapter.
 * @example findDisallowedRunner('node-native', [{ call: 'declaration', specifier: 'vitest' }]) // => 'vitest'
 */
function findDisallowedRunner(
  adapter: NodeTestConfiguration['adapter'],
  loads: readonly LiteralLoadCall[],
): DisallowedRunnerSpecifier | undefined {
  const declaredRunners = DECLARED_RUNNER_MODULES[adapter]
  const declaredRunnerLoads = loads.filter((load) =>
    declaredRunners.has(load.specifier),
  )
  for (const rule of OTHER_RUNNER_LOADS[adapter]) {
    const otherRunnerLoads = loads.filter(
      (load) => load.specifier === rule.specifier && rule.forms.has(load.call),
    )
    if (
      otherRunnerLoads.length > 0 &&
      !mayPickRunnerAtRunTime(otherRunnerLoads, declaredRunnerLoads)
    )
      return rule.specifier
  }
  return undefined
}

/**
 * Refuses a `node-native` test file whose filename is not `*.(test|spec).(js|mjs|cjs|ts|mts|cts)`.
 * Called by {@link assertTestFileFitsAdapter}.
 *
 * @param configuration - Adapter and repository-relative `testFile`.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} when `adapter` is `"node-native"` and `testFile` uses an unsupported filename or JSX/TSX extension.
 * @example assertNodeNativeFileName({ adapter: 'node-native', testFile: 'src/a.test.tsx' }) // throws INVALID_CONFIGURATION
 */
function assertNodeNativeFileName(
  configuration: Pick<NodeTestConfiguration, 'adapter' | 'testFile'>,
): void {
  if (
    configuration.adapter === 'node-native' &&
    !NODE_NATIVE_TEST_FILE_PATTERN.test(configuration.testFile)
  )
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: testFile ${configuration.testFile} is not a Node native test file (*.test.* or *.spec.* with .js, .mjs, .cjs, .ts, .mts or .cts) for adapter "node-native". Select a matching JS/TS test file or declare adapter "vitest-node" and start with a new key.`,
    )
}

/**
 * Refuses a test file that loads another test runner's module than the declared adapter runs in a form the declared runner cannot run (`bun:test` under `vitest-node`, `require('vitest')` under `bun-test`, or `bun:test`/`vitest` under `node-native`), unless a condition may skip each such call beside a load of the declared runner's own module ({@link mayPickRunnerAtRunTime}).
 * Also enforces `*.(test|spec).(js|mjs|cjs|ts|mts|cts)` (no `.jsx`/`.tsx`) for `adapter: "node-native"`.
 * Called by {@link checkNodeTestFiles} with the test file's verified bytes, before a run's history begins and again right before its launch.
 *
 * @param configuration - The validated node-test configuration.
 * @param testText - The test file's text.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} worded by {@link testFileAdapterMismatchText} or {@link assertNodeNativeFileName}.
 * @example
 * assertTestFileFitsAdapter({ adapter: 'node-native', testFile: 'scripts/a.test.mjs' }, "import { test } from 'vitest'") // throws INVALID_CONFIGURATION
 */
export function assertTestFileFitsAdapter(
  configuration: Pick<NodeTestConfiguration, 'adapter' | 'testFile'>,
  testText: string,
): void {
  assertNodeNativeFileName(configuration)
  const disallowed = findDisallowedRunner(
    configuration.adapter,
    listLiteralLoadCalls(testText),
  )
  if (disallowed !== undefined)
    throw new StudyError(
      'INVALID_CONFIGURATION',
      testFileAdapterMismatchText(
        configuration.adapter,
        configuration.testFile,
        disallowed,
      ),
    )
}
