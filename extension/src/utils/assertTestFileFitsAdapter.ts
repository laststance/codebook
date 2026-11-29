import { BUN_TEST_API } from '../constants'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'

import { listLiteralLoadCalls } from './listLiteralLoadCalls'
import { sourceImportBindings } from './sourceImportBindings'

/** How a test file loads a module at run time: by an import (a static declaration or re-export, or a literal `import('…')`), or by a literal `require('…')`. */
type ModuleLoadForm = 'import' | 'require'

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
    forms: new Set(['import', 'require']),
  },
  'bun-test': { specifier: 'vitest', forms: new Set(['require']) },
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
 * Refuses a test file that loads the other test runner's module than the declared adapter runs in a form the declared runner cannot run: `bun:test` in any form under `vitest-node`, `require('vitest')` under `bun-test` ({@link OTHER_RUNNER_LOADS}).
 *
 * Why it exists: the adapter is declared, never detected (decision O2: `bun test` also runs `node:test` and globals-only files, so imports cannot choose it), but a file that loads the other runner that way cannot run under the declared one; refusing it names the fix before anything is launched. A file that imports `vitest` still runs on Bun's test runner, so it is never refused under `bun-test`.
 * Only what the file loads at run time counts: its static imports and re-exports ({@link sourceImportBindings}, type-only ones left out) and its literal `require('…')` and `import('…')` calls ({@link listLiteralLoadCalls}, import types left out); text in comments, template literals and strings does not.
 * Called by {@link checkNodeTestFiles} with the test file's verified bytes, before a run's history begins and again right before its launch.
 * @param configuration - The validated node-test configuration.
 * @param testText - The test file's text.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} worded by {@link testFileAdapterMismatchText}.
 * @example
 * assertTestFileFitsAdapter({ adapter: 'bun-test', testFile: 'src/a.test.ts', … }, "const { test } = require('vitest')") // throws INVALID_CONFIGURATION
 * assertTestFileFitsAdapter({ adapter: 'bun-test', testFile: 'src/a.test.ts', … }, "import { test } from 'vitest'")        // returns: Bun runs it as bun:test
 */
export function assertTestFileFitsAdapter(
  configuration: Pick<NodeTestConfiguration, 'adapter' | 'testFile'>,
  testText: string,
): void {
  const otherRunner = OTHER_RUNNER_LOADS[configuration.adapter]
  const loads: Array<{ form: ModuleLoadForm; specifier: string }> = [
    ...sourceImportBindings(testText).declarations.map((declaration) => ({
      form: 'import' as const,
      specifier: declaration.specifier,
    })),
    ...listLiteralLoadCalls(testText).map((load) => ({
      form: load.call,
      specifier: load.specifier,
    })),
  ]
  if (
    loads.some(
      (load) =>
        load.specifier === otherRunner.specifier &&
        otherRunner.forms.has(load.form),
    )
  )
    throw new StudyError(
      'INVALID_CONFIGURATION',
      testFileAdapterMismatchText(
        configuration.adapter,
        configuration.testFile,
      ),
    )
}
