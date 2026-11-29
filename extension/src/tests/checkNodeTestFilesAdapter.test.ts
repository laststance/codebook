import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { checkNodeTestFiles } from '../utils/checkNodeTestFiles'

import { removeTestFolder } from './utils/removeTestFolder'

const LIBRARY_TEXT =
  'export function slugify(title: string): string {\n  return title.toLowerCase()\n}\n'

/**
 * Writes a repository with the library and a test file of the given text, and the configuration that cites that test under the given adapter; the folder is removed after the test.
 * @param t - The test.
 * @param adapter - The declared adapter.
 * @param testText - The test file's text.
 * @returns The repository's real root and the configuration.
 */
async function repositoryWithTest(
  t: TestContext,
  adapter: NodeTestConfiguration['adapter'],
  testText: string,
): Promise<{ root: string; configuration: NodeTestConfiguration }> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-node-test-adapter-')),
  )
  t.after(() => removeTestFolder(root))
  await mkdir(join(root, 'src'))
  await mkdir(join(root, 'test'))
  await writeFile(join(root, 'src', 'slug.ts'), LIBRARY_TEXT)
  await writeFile(join(root, 'test', 'slug.test.ts'), testText)
  return {
    root,
    configuration: {
      version: 1,
      adapter,
      book: { bookId: 'slug', revision: 1, nodeId: 'slugify', anchorIndex: 0 },
      testFile: 'test/slug.test.ts',
      testHash: sha256(testText),
      testTitles: ['slug', 'lowers the title'],
      source: {
        path: 'src/slug.ts',
        hash: sha256(LIBRARY_TEXT),
        line: 2,
        column: 3,
      },
      inspections: [{ path: 'title', mode: 'value', required: true }],
    },
  }
}

/**
 * Runs the check and returns the typed refusal it throws, failing the test when it passes instead.
 * @param root - The repository.
 * @param configuration - The configuration.
 * @returns The refusal.
 */
async function refusalOf(
  root: string,
  configuration: NodeTestConfiguration,
): Promise<StudyError> {
  const error = await checkNodeTestFiles(root, configuration).then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  assert.ok(
    error instanceof StudyError,
    `expected a refusal, got ${String(error)}`,
  )
  return error
}

// protects=AC 3's refusal of a Bun test declared as Vitest: a test file that imports bun:test under adapter "vitest-node" is refused with INVALID_CONFIGURATION before anything is launched, in a sentence that names the file, bun:test and the adapter to declare; fails_when=the file is handed to Vitest (which cannot run bun:test), the code is another, or the sentence does not tell the agent to declare bun-test; no_claim=a file that loads neither runner (the adapter stays the agent's declaration)
test('a vitest-node start whose test file imports bun:test is refused, naming bun-test as the adapter to declare', async (t) => {
  // Arrange
  const { root, configuration } = await repositoryWithTest(
    t,
    'vitest-node',
    "import { describe, expect, test } from 'bun:test'\n\ndescribe('slug', () => {\n  test('lowers the title', () => expect(1).toBe(1))\n})\n",
  )

  // Act
  const refusal = await refusalOf(root, configuration)

  // Assert
  assert.equal(refusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    refusal.message,
    'node-test preparation refused: testFile test/slug.test.ts imports bun:test, Bun\'s test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API 1.47 or later) and start with a new key.',
  )
})

// protects=AC 3's refusal of a Vitest test declared as Bun's, and only of one: a test file that requires vitest under adapter "bun-test" is refused with INVALID_CONFIGURATION (a CommonJS require counts as an import does), while a test file that only mentions vitest in a comment, a quoted string or a type-only import still starts; fails_when=a require of vitest is not read (only static imports are), the file is handed to Bun, the sentence does not tell the agent to declare vitest-node, or text that loads nothing at run time refuses a test Bun can run; no_claim=dynamic import() calls and regular-expression literals, which the reader does not parse
test('a bun-test start is refused for a test file that requires vitest, and not for one that only mentions vitest', async (t) => {
  // Arrange
  const requiring = await repositoryWithTest(
    t,
    'bun-test',
    "const { describe, expect, test } = require('vitest')\n\ndescribe('slug', () => {\n  test('lowers the title', () => expect(1).toBe(1))\n})\n",
  )
  const mentioning = await repositoryWithTest(
    t,
    'bun-test',
    [
      "import { expect, test } from 'bun:test'",
      "import type { Mock } from 'vitest'",
      '',
      "// ported from require('vitest') and import { test } from 'vitest'",
      'const note = "const { test } = require(\'vitest\')"',
      'const spy: Mock | undefined = undefined',
      '',
      "test('lowers the title', () => expect([note, spy]).toHaveLength(2))",
      '',
    ].join('\n'),
  )

  // Act
  const refusal = await refusalOf(requiring.root, requiring.configuration)
  const checked = await checkNodeTestFiles(
    mentioning.root,
    mentioning.configuration,
  )

  // Assert
  assert.equal(refusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    refusal.message,
    'node-test preparation refused: testFile test/slug.test.ts imports vitest, but the configuration declares adapter "bun-test", which runs the test with Bun\'s test runner. Declare adapter "vitest-node" and start with a new key.',
  )
  assert.equal(checked.testFile, join(mentioning.root, 'test', 'slug.test.ts'))
})
