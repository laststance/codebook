import { BUN_TEST_API } from '../constants'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'

import { listRequireSpecifiers } from './listRequireSpecifiers'
import { sourceImportBindings } from './sourceImportBindings'

/** The module whose import or require marks a test file as written for the other test runner than the declared adapter runs. */
const OTHER_RUNNER_MODULE = {
  'vitest-node': 'bun:test',
  'bun-test': 'vitest',
} as const satisfies Record<NodeTestConfiguration['adapter'], string>

/**
 * Words the refusal of a test file written for the other test runner than the declared adapter runs; the refusal and `codebook://help/node-test` share it.
 * @param adapter - The declared adapter.
 * @param testFile - The configuration's repository-relative test file.
 * @returns The `INVALID_CONFIGURATION` sentence, which names the file, the module it loads, the declared adapter and the adapter to declare.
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
    : `node-test preparation refused: testFile ${testFile} imports vitest, but the configuration declares adapter "bun-test", which runs the test with Bun's test runner. Declare adapter "vitest-node" and start with a new key.`
}

/**
 * Refuses a test file that loads the other test runner's module than the declared adapter runs: `bun:test` under `vitest-node`, `vitest` under `bun-test`.
 *
 * Why it exists: the adapter is declared, never detected (decision O2: `bun test` also runs `node:test` and globals-only files, so imports cannot choose it), but a file that imports the other runner cannot run under the declared one; refusing it names the fix before anything is launched.
 * Only what the file loads at run time counts: its static imports and re-exports ({@link sourceImportBindings}, type-only ones left out) and its literal `require` calls ({@link listRequireSpecifiers}); text in comments, template literals and strings does not.
 * Called by {@link checkNodeTestFiles} with the test file's verified bytes, before a run's history begins and again right before its launch.
 * @param configuration - The validated node-test configuration.
 * @param testText - The test file's text.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} worded by {@link testFileAdapterMismatchText}.
 * @example
 * assertTestFileFitsAdapter({ adapter: 'bun-test', testFile: 'src/a.test.ts', … }, "import { test } from 'vitest'") // throws INVALID_CONFIGURATION
 */
export function assertTestFileFitsAdapter(
  configuration: Pick<NodeTestConfiguration, 'adapter' | 'testFile'>,
  testText: string,
): void {
  const otherRunner = OTHER_RUNNER_MODULE[configuration.adapter]
  const loaded = [
    ...sourceImportBindings(testText).declarations.map(
      (declaration) => declaration.specifier,
    ),
    ...listRequireSpecifiers(testText),
  ]
  if (loaded.includes(otherRunner))
    throw new StudyError(
      'INVALID_CONFIGURATION',
      testFileAdapterMismatchText(
        configuration.adapter,
        configuration.testFile,
      ),
    )
}
