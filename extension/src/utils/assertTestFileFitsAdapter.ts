import { BUN_TEST_API } from '../constants'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'

import {
  listLiteralLoadCalls,
  type LiteralLoadCall,
} from './listLiteralLoadCalls'

/** How a test file loads a module at run time: by a static import or re-export declaration, which is resolved before any of the file's code runs, or by a literal `import('…')` or `require('…')` call, which loads it only when the code reaches it. */
type ModuleLoadForm = LiteralLoadCall['call']

/**
 * The other test runner's module than the declared adapter runs, and the forms of loading it that the declared runner cannot run:
 * - under `vitest-node`, `bun:test` in every form: Node has no `bun:` modules;
 * - under `bun-test`, `vitest` by `require('vitest')` only: Bun's test runner runs an import of `vitest` (a declaration or `import('vitest')`) as `bun:test`, but a `require` of it fails (Bun 1.4.5: "Cannot find package 'vitest'", or, with Vitest installed, the real Vitest, which runs outside its own runner).
 */
const OTHER_RUNNER_LOADS: Record<
  NodeTestConfiguration['adapter'],
  { specifier: string; forms: ReadonlySet<ModuleLoadForm> }
> = {
  'vitest-node': {
    specifier: 'bun:test',
    forms: new Set(['declaration', 'import', 'require']),
  },
  'bun-test': { specifier: 'vitest', forms: new Set(['require']) },
}

/** The declared adapter's own test runner module: a file that also loads it, in any form, may pick its runner at run time (`typeof Bun !== 'undefined' ? require('bun:test') : require('vitest')`, `if (typeof Bun !== 'undefined') require('bun:test')` in a Vitest test, or an optional `import('bun:test')`), so its call that loads the other runner's module need not show that the declared runner cannot run it ({@link mayPickRunnerAtRunTime}). */
const DECLARED_RUNNER_MODULE: Record<NodeTestConfiguration['adapter'], string> =
  { 'vitest-node': 'vitest', 'bun-test': 'bun:test' }

/**
 * Tells whether a test file that loads the other runner's module in a form the declared runner cannot run may still run under the declared runner, because a condition may skip every such load: each is a call, and the file also loads the declared runner's own module, by a declaration or a call.
 * The check reads no conditions, so it cannot tell a guarded call from one the runner reaches, and it refuses only what is certain: a declaration of the other runner's module, which is resolved before any of the file's code runs (Cycle 0156 /gstack-ship pass 3, outside voice: pass 2 also refused a `require('…')` of the other runner beside a declaration of the declared one, which refused a Vitest test that requires `bun:test` only under Bun).
 * Called by {@link assertTestFileFitsAdapter}.
 * @param otherRunnerLoads - The file's loads of the other runner's module in forms the declared runner cannot run ({@link OTHER_RUNNER_LOADS}).
 * @param declaredRunnerLoads - The file's loads of the declared runner's own module ({@link DECLARED_RUNNER_MODULE}).
 * @returns
 * - `true` when every load of the other runner's module is a call and the file loads the declared runner's module in any form;
 * - `false` for a declaration of the other runner's module, and when the file does not load the declared runner's module.
 * @example
 * mayPickRunnerAtRunTime([{ call: 'require', specifier: 'bun:test' }], [{ call: 'require', specifier: 'vitest' }])         // => true: typeof Bun !== 'undefined' ? require('bun:test') : require('vitest')
 * mayPickRunnerAtRunTime([{ call: 'require', specifier: 'bun:test' }], [{ call: 'declaration', specifier: 'vitest' }])     // => true: if (typeof Bun !== 'undefined') require('bun:test') in a Vitest test
 * mayPickRunnerAtRunTime([{ call: 'import', specifier: 'bun:test' }], [{ call: 'declaration', specifier: 'vitest' }])      // => true: an optional import('bun:test') in a Vitest test
 * mayPickRunnerAtRunTime([{ call: 'declaration', specifier: 'bun:test' }], [{ call: 'declaration', specifier: 'vitest' }]) // => false: the declaration is always resolved
 * mayPickRunnerAtRunTime([{ call: 'require', specifier: 'vitest' }], [])                                                    // => false: nothing else to run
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
 * Words the refusal of a test file written for the other test runner than the declared adapter runs; the refusal and `codebook://help/node-test` share it.
 * @param adapter - The declared adapter.
 * @param testFile - The configuration's repository-relative test file.
 * @returns The `INVALID_CONFIGURATION` sentence, which names the file, how it loads the other runner's module, the declared adapter and the adapter to declare.
 * @example
 * testFileAdapterMismatchText('vitest-node', 'test/slug.test.ts')
 * // => 'node-test preparation refused: testFile test/slug.test.ts imports bun:test, Bun\'s test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API 1.47 or later) and start with a new key.'
 */
export function testFileAdapterMismatchText(
  adapter: NodeTestConfiguration['adapter'],
  testFile: string,
): string {
  return adapter === 'vitest-node'
    ? `node-test preparation refused: testFile ${testFile} imports bun:test, Bun's test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API ${BUN_TEST_API} or later) and start with a new key.`
    : `node-test preparation refused: testFile ${testFile} calls require('vitest'), which Bun's test runner cannot load (it runs an import of vitest as bun:test, but not a require), but the configuration declares adapter "bun-test". Declare adapter "vitest-node" and start with a new key.`
}

/**
 * Refuses a test file that loads the other test runner's module than the declared adapter runs in a form the declared runner cannot run, `bun:test` in any form under `vitest-node` or `require('vitest')` under `bun-test` ({@link OTHER_RUNNER_LOADS}), unless a condition may skip each such load beside a load of the declared runner's own module ({@link mayPickRunnerAtRunTime}).
 *
 * Why it exists: the adapter is declared, never detected (decision O2: `bun test` also runs `node:test` and globals-only files, so imports cannot choose it), but a file that loads only the other runner that way cannot run under the declared one; refusing it names the fix before anything is launched. A file that imports `vitest` still runs on Bun's test runner, so it is never refused under `bun-test`; a file that loads the other runner's module only by calls and the declared runner's module in any form may pick its runner at run time, which the check cannot read, so it is refused under neither adapter (each refusal names the other adapter, which would refuse it in turn), and a call the runner does reach fails the run after it started. A declaration of `bun:test` is refused under `vitest-node` even beside `vitest`, since it is resolved before any of the file's code runs (Cycle 0156 /gstack-ship pass 2); `bun-test`, which that refusal names, accepts the file's import of `vitest`.
 * Only what the file loads at run time counts ({@link listLiteralLoadCalls}): its static imports and re-exports however they are spaced (`import{test}from'bun:test'` included) and its literal `require('…')` and `import('…')` calls, without type-only declarations, type-only import-equals declarations and import types; text in comments, a template literal's text, strings and regular-expression literals does not, and a call in a template's `${…}` part does.
 * Called by {@link checkNodeTestFiles} with the test file's verified bytes, before a run's history begins and again right before its launch.
 * @param configuration - The validated node-test configuration.
 * @param testText - The test file's text.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} worded by {@link testFileAdapterMismatchText}.
 * @example
 * assertTestFileFitsAdapter({ adapter: 'bun-test', testFile: 'src/a.test.ts', … }, "const { test } = require('vitest')") // throws INVALID_CONFIGURATION
 * assertTestFileFitsAdapter({ adapter: 'bun-test', testFile: 'src/a.test.ts', … }, "import { test } from 'vitest'")        // returns: Bun runs it as bun:test
 * assertTestFileFitsAdapter({ adapter: 'vitest-node', testFile: 'src/a.test.ts', … }, "const runner = typeof Bun !== 'undefined' ? require('bun:test') : require('vitest')") // returns: it picks its runner at run time
 * assertTestFileFitsAdapter({ adapter: 'vitest-node', testFile: 'src/a.test.ts', … }, "import { test } from 'bun:test'\nimport { vi } from 'vitest'") // throws INVALID_CONFIGURATION: the declaration of bun:test is always resolved
 * assertTestFileFitsAdapter({ adapter: 'vitest-node', testFile: 'src/a.test.ts', … }, "import { test } from 'vitest'\nif (typeof Bun !== 'undefined') require('bun:test')") // returns: a condition may skip the require
 */
export function assertTestFileFitsAdapter(
  configuration: Pick<NodeTestConfiguration, 'adapter' | 'testFile'>,
  testText: string,
): void {
  const otherRunner = OTHER_RUNNER_LOADS[configuration.adapter]
  const declaredRunner = DECLARED_RUNNER_MODULE[configuration.adapter]
  const loads = listLiteralLoadCalls(testText)
  const otherRunnerLoads = loads.filter(
    (load) =>
      load.specifier === otherRunner.specifier &&
      otherRunner.forms.has(load.call),
  )
  const declaredRunnerLoads = loads.filter(
    (load) => load.specifier === declaredRunner,
  )
  if (
    otherRunnerLoads.length > 0 &&
    !mayPickRunnerAtRunTime(otherRunnerLoads, declaredRunnerLoads)
  )
    throw new StudyError(
      'INVALID_CONFIGURATION',
      testFileAdapterMismatchText(
        configuration.adapter,
        configuration.testFile,
      ),
    )
}
