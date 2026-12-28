import { VITE_PLUS_TEST_MODULE } from '../constants'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { AVA_TEST_REFUSAL } from '../packageTestRunnerConstants'

import {
  listLiteralLoadCalls,
  type LiteralLoadCall,
} from './listLiteralLoadCalls'

/** How a test file loads a module at run time: by a static import or re-export declaration, which is resolved before any of the file's code runs, or by a literal `import('…')` or `require('…')` call, which loads it only when the code reaches it. */
type ModuleLoadForm = LiteralLoadCall['call']

/** Says which adapter runs such a test. @example declareAdapter('jest') // => 'Declare adapter "jest" and start with a new key.' */
const declareAdapter = (adapter: NodeTestConfiguration['adapter']): string =>
  `Declare adapter "${adapter}" and start with a new key.`

/** What to do with a test file that Node runs by itself. */
const START_NODE_SCRIPT =
  'Node runs such a file by itself: start the profile node-script with this file as entry and a new key.'

/** The module of each test runner that a test file loads by name, with the runner's name and what runs such a file instead. */
const RUNNER_MODULES = {
  'bun:test': {
    runner: "Bun's test runner",
    instead: declareAdapter('bun-test'),
  },
  vitest: {
    runner: "Vitest's test runner",
    instead: declareAdapter('vitest-node'),
  },
  [VITE_PLUS_TEST_MODULE]: {
    runner: "Vitest's test runner",
    instead: declareAdapter('vitest-node'),
  },
  'node:test': {
    runner: "Node's test runner",
    instead: declareAdapter('node-native'),
  },
  '@jest/globals': {
    runner: "Jest's test runner",
    instead: declareAdapter('jest'),
  },
  mocha: { runner: "Mocha's test runner", instead: declareAdapter('mocha') },
  tape: { runner: "tape's test runner", instead: START_NODE_SCRIPT },
  uvu: { runner: "uvu's test runner", instead: START_NODE_SCRIPT },
  tap: { runner: "tap's test runner", instead: START_NODE_SCRIPT },
  ava: { runner: "AVA's test runner", instead: AVA_TEST_REFUSAL },
} as const satisfies Record<string, { runner: string; instead: string }>

/** The runners that Codebook starts none of its adapters with. */
const RUNNERS_WITHOUT_ADAPTER = ['tape', 'uvu', 'tap', 'ava'] as const

/** A runner module specifier disallowed under another declared adapter. */
type DisallowedRunnerSpecifier = keyof typeof RUNNER_MODULES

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

/** Refuses the modules in every form of loading them. @example inEveryForm('vitest') // => [{ specifier: 'vitest', forms: … }] */
const inEveryForm = (
  ...specifiers: DisallowedRunnerSpecifier[]
): DisallowedRunnerRule[] =>
  specifiers.map((specifier) => ({ specifier, forms: ALL_LOAD_FORMS }))

/**
 * The other test runner modules than the declared adapter runs, and the forms of loading them that the declared runner cannot run:
 * - under `vitest-node`, `bun:test` in every form: Node has no `bun:` modules;
 * - under `bun-test`, `vitest` by `require(…)` only (Bun's test runner aliases ESM imports of `vitest` to `bun:test`, and runs `'vite-plus/test'` via its ESM re-export of `vitest` in all load forms, but `require('vitest')` fails);
 * - under `node-native`, `jest` and `mocha`, the modules of the other runners in every form: their tests would never register with the declared one.
 */
const OTHER_RUNNER_LOADS: Record<
  NodeTestConfiguration['adapter'],
  readonly DisallowedRunnerRule[]
> = {
  'vitest-node': inEveryForm('bun:test'),
  'bun-test': [{ specifier: 'vitest', forms: REQUIRE_ONLY }],
  'node-native': inEveryForm(
    'bun:test',
    'vitest',
    VITE_PLUS_TEST_MODULE,
    '@jest/globals',
    'mocha',
    ...RUNNERS_WITHOUT_ADAPTER,
  ),
  jest: inEveryForm(
    'bun:test',
    'vitest',
    VITE_PLUS_TEST_MODULE,
    'node:test',
    'mocha',
    ...RUNNERS_WITHOUT_ADAPTER,
  ),
  mocha: inEveryForm(
    'bun:test',
    'vitest',
    VITE_PLUS_TEST_MODULE,
    'node:test',
    '@jest/globals',
    ...RUNNERS_WITHOUT_ADAPTER,
  ),
}

/** The declared adapter's own test runner modules: a file that also loads one of them, in any form, may pick its runner at run time (`typeof Bun !== 'undefined' ? require('bun:test') : require('vitest')`, `if (typeof Bun !== 'undefined') require('bun:test')` in a Vitest, Vite+ or `node:test` file, or an optional `import('bun:test')`), so its call that loads another runner's module need not show that the declared runner cannot run it ({@link mayPickRunnerAtRunTime}). */
const DECLARED_RUNNER_MODULES: Record<
  NodeTestConfiguration['adapter'],
  ReadonlySet<string>
> = {
  'vitest-node': new Set(['vitest', VITE_PLUS_TEST_MODULE]),
  'bun-test': new Set(['bun:test']),
  'node-native': new Set(['node:test']),
  jest: new Set(['@jest/globals']),
  mocha: new Set(['mocha']),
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
 * @param loadedRunner - Which incompatible runner module the file loaded.
 * @returns The `INVALID_CONFIGURATION` sentence naming the file, the loaded runner module, the declared adapter, and what runs the file instead.
 * @example
 * testFileAdapterMismatchText('node-native', 'scripts/a.test.mjs', 'vitest')
 * // => 'node-test preparation refused: testFile scripts/a.test.mjs loads vitest, Vitest\'s test runner, but the configuration declares adapter "node-native". Declare adapter "vitest-node" and start with a new key.'
 */
export function testFileAdapterMismatchText(
  adapter: NodeTestConfiguration['adapter'],
  testFile: string,
  loadedRunner: DisallowedRunnerSpecifier = 'vitest',
): string {
  if (adapter === 'bun-test')
    return `node-test preparation refused: testFile ${testFile} calls require('vitest'), which Bun's test runner cannot load (it runs an import of vitest as bun:test, but not a require), but the configuration declares adapter "bun-test". Declare adapter "vitest-node" and start with a new key.`
  const { runner, instead } = RUNNER_MODULES[loadedRunner]
  return `node-test preparation refused: testFile ${testFile} loads ${loadedRunner}, ${runner}, but the configuration declares adapter "${adapter}". ${instead}`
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
 * Refuses a test file that loads another test runner's module than the declared adapter runs in a form the declared runner cannot run ({@link OTHER_RUNNER_LOADS}), unless a condition may skip each such call beside a load of the declared runner's own module ({@link mayPickRunnerAtRunTime}).
 * Called by {@link checkNodeTestFiles} with the test file's verified bytes, before a run's history begins and again right before its launch.
 *
 * @param configuration - The validated node-test configuration.
 * @param testText - The test file's text.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} worded by {@link testFileAdapterMismatchText}.
 * @example
 * assertTestFileFitsAdapter({ adapter: 'node-native', testFile: 'scripts/a.test.mjs' }, "import { test } from 'vitest'") // throws INVALID_CONFIGURATION
 */
export function assertTestFileFitsAdapter(
  configuration: Pick<NodeTestConfiguration, 'adapter' | 'testFile'>,
  testText: string,
): void {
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
