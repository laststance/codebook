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

/** The declared adapter's own test runner module: a file that also loads it at run time, in any form, picks its runner there (`typeof Bun !== 'undefined' ? require('bun:test') : require('vitest')`, or an optional `import('bun:test')` in a Vitest test), so its call that loads the other runner's module does not show that the declared runner cannot run it. A declaration of the other runner's module still does: it is resolved before any of the file's code runs, so no run-time choice can skip it. */
const DECLARED_RUNNER_MODULE: Record<NodeTestConfiguration['adapter'], string> =
  { 'vitest-node': 'vitest', 'bun-test': 'bun:test' }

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
 * Refuses a test file that loads the other test runner's module than the declared adapter runs in a form the declared runner cannot run, `bun:test` in any form under `vitest-node` or `require('vitest')` under `bun-test` ({@link OTHER_RUNNER_LOADS}), unless it loads that module only by a call and also loads the declared runner's own module ({@link DECLARED_RUNNER_MODULE}).
 *
 * Why it exists: the adapter is declared, never detected (decision O2: `bun test` also runs `node:test` and globals-only files, so imports cannot choose it), but a file that loads only the other runner that way cannot run under the declared one; refusing it names the fix before anything is launched. A file that imports `vitest` still runs on Bun's test runner, so it is never refused under `bun-test`; a file that also loads the declared runner's module and loads the other one by an `import('…')` or `require('…')` call picks its runner at run time, so it is refused under neither adapter (each refusal names the other adapter, which would refuse it in turn). A declaration of `bun:test` is refused under `vitest-node` even beside `vitest`: it is resolved before any of the file's code runs, so Vitest can never run the file, and `bun-test`, which the refusal names, accepts the file's import of `vitest` (Cycle 0156 /gstack-ship pass 2).
 * Only what the file loads at run time counts ({@link listLiteralLoadCalls}): its static imports and re-exports however they are spaced (`import{test}from'bun:test'` included) and its literal `require('…')` and `import('…')` calls, without type-only declarations, type-only import-equals declarations and import types; text in comments, template literals and strings does not.
 * Called by {@link checkNodeTestFiles} with the test file's verified bytes, before a run's history begins and again right before its launch.
 * @param configuration - The validated node-test configuration.
 * @param testText - The test file's text.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} worded by {@link testFileAdapterMismatchText}.
 * @example
 * assertTestFileFitsAdapter({ adapter: 'bun-test', testFile: 'src/a.test.ts', … }, "const { test } = require('vitest')") // throws INVALID_CONFIGURATION
 * assertTestFileFitsAdapter({ adapter: 'bun-test', testFile: 'src/a.test.ts', … }, "import { test } from 'vitest'")        // returns: Bun runs it as bun:test
 * assertTestFileFitsAdapter({ adapter: 'vitest-node', testFile: 'src/a.test.ts', … }, "const runner = typeof Bun !== 'undefined' ? require('bun:test') : require('vitest')") // returns: it picks its runner at run time
 * assertTestFileFitsAdapter({ adapter: 'vitest-node', testFile: 'src/a.test.ts', … }, "import { test } from 'bun:test'\nimport { vi } from 'vitest'") // throws INVALID_CONFIGURATION: the declaration of bun:test is always resolved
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
  // A file that also loads the declared runner's module chooses between the two at run time, but only between calls: a declaration is resolved before any of its code runs.
  const choosesRunnerAtRunTime =
    loads.some((load) => load.specifier === declaredRunner) &&
    otherRunnerLoads.every((load) => load.call !== 'declaration')
  if (otherRunnerLoads.length > 0 && !choosesRunnerAtRunTime)
    throw new StudyError(
      'INVALID_CONFIGURATION',
      testFileAdapterMismatchText(
        configuration.adapter,
        configuration.testFile,
      ),
    )
}
