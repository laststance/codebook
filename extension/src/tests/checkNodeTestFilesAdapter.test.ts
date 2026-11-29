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

// Value: protects=AC 3's refusal of a Vitest test declared as Bun's (expectation version 2), and only of one: a test file that calls require('vitest') under adapter "bun-test" is refused with INVALID_CONFIGURATION (Bun 1.4.5 cannot load it: "Cannot find package 'vitest'"), while a Bun test with globals that only mentions vitest in a comment, a quoted string or a type-only import still starts; fails_when=a require of vitest is not read (only static imports are), the file is handed to Bun, the sentence does not tell the agent to declare vitest-node, or text that loads nothing at run time refuses a test Bun can run; why_new=Cycle 0156 /gstack-ship pass 1 (FX6): the mentioning file no longer imports bun:test, because a file that also loads bun:test now starts whatever else it loads, so only a file without that import still tells a mention of vitest from a load; seam=none; no_claim=regular-expression literals, which the reader does not parse, and an import of vitest (the next test shows it starts)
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
    'node-test preparation refused: testFile test/slug.test.ts calls require(\'vitest\'), which Bun\'s test runner cannot load (it runs an import of vitest as bun:test, but not a require), but the configuration declares adapter "bun-test". Declare adapter "vitest-node" and start with a new key.',
  )
  assert.equal(checked.testFile, join(mentioning.root, 'test', 'slug.test.ts'))
})

// protects=F23: a test that Bun's test runner runs is not refused under adapter "bun-test" because it imports vitest, which Bun runs as bun:test; fails_when=an import declaration, a namespace or side-effect import, a re-export or a literal import('vitest') refuses the start with INVALID_CONFIGURATION, so a learner whose package runs bun test on such a file gets no live run; no_claim=that Bun runs this file (no Bun starts here; this text passed on Bun 1.4.5 by hand in Cycle 0156, in a package without node_modules), and require('vitest') (the test before this one refuses it)
test('a bun-test start accepts a test file that imports vitest, which Bun’s test runner runs as bun:test', async (t) => {
  // Arrange
  const importing = await repositoryWithTest(
    t,
    'bun-test',
    [
      "import { describe, expect, test, vi } from 'vitest'",
      "import * as vitest from 'vitest'",
      "import 'vitest'",
      "export { it } from 'vitest'",
      '',
      "describe('slug', () => {",
      "  test('lowers the title', async () => {",
      "    const { expect: dynamicExpect } = await import('vitest')",
      '    dynamicExpect(vi.fn()).not.toHaveBeenCalled()',
      '    expect(vitest.expect).toBe(expect)',
      '  })',
      '})',
      '',
    ].join('\n'),
  )

  // Act
  const checked = await checkNodeTestFiles(
    importing.root,
    importing.configuration,
  )

  // Assert
  assert.equal(checked.testFile, join(importing.root, 'test', 'slug.test.ts'))
})

// Value: protects=F24: a Bun test declared as Vitest is refused also when it loads bun:test with a literal dynamic import(), as the help's refusal promises, while a TypeScript import type of bun:test (erased when Vitest compiles the file) still starts; fails_when=await import('bun:test') passes the check, so Vitest starts a file Node cannot load and the run fails after its history began, or `typeof import('bun:test')` / `import('bun:test').Mock` refuses a Vitest test that loads nothing from Bun; why_new=Cycle 0156 /gstack-ship pass 1 (FX6): both files now use Vitest's globals instead of importing vitest, because a file that also loads vitest now starts whatever it loads of bun:test, so only files without that import still tell a load of bun:test from an import type; seam=none; no_claim=a computed specifier (a variable or a template), which the check does not read
test('a vitest-node start is refused for a test file that loads bun:test with import(), and not for one that names an import type of it', async (t) => {
  // Arrange
  const loading = await repositoryWithTest(
    t,
    'vitest-node',
    [
      "describe('slug', () => {",
      "  test('lowers the title', async () => {",
      "    const { expect } = await import('bun:test')",
      '    expect(1).toBe(1)',
      '  })',
      '})',
      '',
    ].join('\n'),
  )
  const typing = await repositoryWithTest(
    t,
    'vitest-node',
    [
      "type BunTestModule = typeof import('bun:test')",
      "type BunMock = import('bun:test').Mock<() => void>",
      'const ported: Array<BunTestModule | BunMock> = []',
      '',
      "describe('slug', () => {",
      "  test('lowers the title', () => expect(ported).toHaveLength(0))",
      '})',
      '',
    ].join('\n'),
  )

  // Act
  const refusal = await refusalOf(loading.root, loading.configuration)
  const checked = await checkNodeTestFiles(typing.root, typing.configuration)

  // Assert
  assert.equal(refusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    refusal.message,
    'node-test preparation refused: testFile test/slug.test.ts imports bun:test, Bun\'s test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API 1.47 or later) and start with a new key.',
  )
  assert.equal(checked.testFile, join(typing.root, 'test', 'slug.test.ts'))
})

// Value: protects=a Bun test with globals that names Vitest's types with a type-only import-equals declaration (import type Vitest = require("vitest"), which Bun 1.4.5 erases and runs) starts under adapter "bun-test", while a value import-equals of vitest (import vitest = require('vitest'), a run-time require) is still refused; fails_when=the type-only declaration reads as require('vitest') and refuses with INVALID_CONFIGURATION a test Bun runs, or the fix also drops the value import-equals, so a test Bun cannot load starts and fails after its history began; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice, Codex structured review): the check read the require( of every import-equals, a type-only one included; seam=none; no_claim=that Bun runs either file (no Bun starts here; both texts ran on Bun 1.4.5 by hand in Cycle 0156: the type-only one passed, the value one failed with "Cannot find package 'vitest'")
test('a bun-test start accepts a test file whose type-only import-equals names vitest, and still refuses one whose import-equals requires vitest', async (t) => {
  // Arrange
  const typing = await repositoryWithTest(
    t,
    'bun-test',
    [
      'import type Vitest = require("vitest")',
      '',
      'const spy: Vitest.Mock | undefined = undefined',
      "describe('slug', () => {",
      "  test('lowers the title', () => expect(spy).toBeUndefined())",
      '})',
      '',
    ].join('\n'),
  )
  const requiring = await repositoryWithTest(
    t,
    'bun-test',
    [
      "import vitest = require('vitest')",
      '',
      "vitest.test('lowers the title', () => vitest.expect(1).toBe(1))",
      '',
    ].join('\n'),
  )

  // Act
  const checked = await checkNodeTestFiles(typing.root, typing.configuration)
  const refusal = await refusalOf(requiring.root, requiring.configuration)

  // Assert
  assert.equal(checked.testFile, join(typing.root, 'test', 'slug.test.ts'))
  assert.equal(refusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    refusal.message,
    'node-test preparation refused: testFile test/slug.test.ts calls require(\'vitest\'), which Bun\'s test runner cannot load (it runs an import of vitest as bun:test, but not a require), but the configuration declares adapter "bun-test". Declare adapter "vitest-node" and start with a new key.',
  )
})

// Value: protects=a Bun test declared as Vitest is refused also when its file is minified (import{…}from'bun:test' with no space around the braces or the quote, after which more code follows on the line), while a compact type-only import of bun:test in a Vitest test with globals (import type{Mock}from'bun:test', erased when Vitest compiles the file) still starts; fails_when=the compact declaration passes the check, so Vitest starts a file Node cannot load and the run fails after its history began, or the compact type-only import refuses a Vitest test that loads nothing from Bun; why_new=Cycle 0156 /gstack-ship pass 1 (Codex structured review): the declaration reader needed a space after import and a declaration at a line's start; seam=none; no_claim=regular-expression literals and JSX text, which the check does not parse
test('a vitest-node start is refused for a minified test file that imports bun:test, and not for a compact type-only import of it', async (t) => {
  // Arrange
  const minified = await repositoryWithTest(
    t,
    'vitest-node',
    "import{describe,expect,test}from'bun:test';describe('slug',()=>{test('lowers the title',()=>expect(1).toBe(1))})\n",
  )
  const typing = await repositoryWithTest(
    t,
    'vitest-node',
    "import type{Mock}from'bun:test';const spy:Mock|undefined=undefined;describe('slug',()=>{test('lowers the title',()=>expect(spy).toBeUndefined())})\n",
  )

  // Act
  const refusal = await refusalOf(minified.root, minified.configuration)
  const checked = await checkNodeTestFiles(typing.root, typing.configuration)

  // Assert
  assert.equal(refusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    refusal.message,
    'node-test preparation refused: testFile test/slug.test.ts imports bun:test, Bun\'s test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API 1.47 or later) and start with a new key.',
  )
  assert.equal(checked.testFile, join(typing.root, 'test', 'slug.test.ts'))
})

// Value: protects=a test file that loads both runners' modules and picks one at run time (typeof Bun !== 'undefined' ? require('bun:test') : require('vitest')) starts under adapter "vitest-node" and under adapter "bun-test", and a Vitest test that tries an optional import of bun:test (await import('bun:test').catch(() => undefined)) starts under "vitest-node", as it did before Cycle 0156; fails_when=the guarded file is refused under each adapter with a sentence that tells the agent to declare the other one, so the agent loops between them and the test never runs, or the optional import() refuses a Vitest test that Vitest runs; why_new=Cycle 0156 /gstack-ship pass 1 (api-contract specialist, native adversarial review): every literal load of the other runner refused the file, even one behind a guard beside a load of the declared runner; seam=none; no_claim=that either runner runs these files (no runner starts here; the guarded text passed on Bun 1.4.5 by hand in Cycle 0156), and a guard that names a runner by a computed specifier
test('a test file that loads both runners starts under either adapter, and a Vitest test with an optional import of bun:test starts', async (t) => {
  // Arrange
  const guardedText = [
    "const runner = typeof Bun !== 'undefined' ? require('bun:test') : require('vitest')",
    '',
    "runner.describe('slug', () => {",
    "  runner.test('lowers the title', () => runner.expect(1).toBe(1))",
    '})',
    '',
  ].join('\n')
  const guardedForVitest = await repositoryWithTest(
    t,
    'vitest-node',
    guardedText,
  )
  const guardedForBun = await repositoryWithTest(t, 'bun-test', guardedText)
  const optionalBun = await repositoryWithTest(
    t,
    'vitest-node',
    [
      "import { describe, expect, test } from 'vitest'",
      '',
      "describe('slug', () => {",
      "  test('lowers the title', async () => {",
      "    const bun = await import('bun:test').catch(() => undefined)",
      '    expect(bun).toBeUndefined()',
      '  })',
      '})',
      '',
    ].join('\n'),
  )

  // Act
  const checkedForVitest = await checkNodeTestFiles(
    guardedForVitest.root,
    guardedForVitest.configuration,
  )
  const checkedForBun = await checkNodeTestFiles(
    guardedForBun.root,
    guardedForBun.configuration,
  )
  const checkedOptional = await checkNodeTestFiles(
    optionalBun.root,
    optionalBun.configuration,
  )

  // Assert
  assert.equal(
    checkedForVitest.testFile,
    join(guardedForVitest.root, 'test', 'slug.test.ts'),
  )
  assert.equal(
    checkedForBun.testFile,
    join(guardedForBun.root, 'test', 'slug.test.ts'),
  )
  assert.equal(
    checkedOptional.testFile,
    join(optionalBun.root, 'test', 'slug.test.ts'),
  )
})

// Value: protects=the exception for a file that loads both runners covers only a call that loads the other runner (import() or require(), which a condition can skip): a test file that declares an import of bun:test is refused under adapter "vitest-node" even beside an import or a require of vitest; fails_when=a static import of bun:test beside vitest passes the check, so Vitest starts a file whose import of bun:test Node resolves before any of its code runs and the run fails after its history began; why_new=Cycle 0156 /gstack-ship pass 2 (specialist, api-contract): the exception counted any load of bun:test as a run-time choice, a declaration included (the red team's finding then moved this test's bun-test case, a declaration of bun:test beside a guarded require of vitest, to a refusal: the next test); seam=none; no_claim=that either runner runs these files (no runner starts here), and a declaration behind a bundler's dead-code elimination, which the check does not read
test('a vitest-node start is refused for a test file that declares an import of bun:test beside vitest', async (t) => {
  // Arrange
  const declaredBesideImport = await repositoryWithTest(
    t,
    'vitest-node',
    [
      "import { test } from 'bun:test'",
      "import { vi } from 'vitest'",
      '',
      "test('lowers the title', () => vi.fn())",
      '',
    ].join('\n'),
  )
  const declaredBesideRequire = await repositoryWithTest(
    t,
    'vitest-node',
    [
      "import 'bun:test'",
      "const { expect, test } = require('vitest')",
      '',
      "test('lowers the title', () => expect(1).toBe(1))",
      '',
    ].join('\n'),
  )

  // Act
  const importRefusal = await refusalOf(
    declaredBesideImport.root,
    declaredBesideImport.configuration,
  )
  const requireRefusal = await refusalOf(
    declaredBesideRequire.root,
    declaredBesideRequire.configuration,
  )

  // Assert
  assert.equal(importRefusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    importRefusal.message,
    'node-test preparation refused: testFile test/slug.test.ts imports bun:test, Bun\'s test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API 1.47 or later) and start with a new key.',
  )
  assert.equal(requireRefusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    requireRefusal.message,
    'node-test preparation refused: testFile test/slug.test.ts imports bun:test, Bun\'s test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API 1.47 or later) and start with a new key.',
  )
})

// Value: protects=a test file that declares its import of the declared runner's module and calls require() of the other runner's module is refused under either adapter: under "bun-test", import { test } from 'bun:test' with require('vitest') (Bun's test runner reaches that require, which it cannot load), and under "vitest-node", import { test } from 'vitest' with require('bun:test'); a declaration is no run-time choice of runner, so only a call of the declared runner's module (the guarded require pair of the earlier test) or an import() of the other runner beside it (the optional import('bun:test') there) still exempts the file; fails_when=a static import of the declared runner exempts an unconditional require of the other one, so the run starts and fails after its history began with "Cannot find package 'vitest'" on Bun or "Cannot find module 'bun:test'" on Node; why_new=Cycle 0156 /gstack-ship pass 2 (red team): the exception counted a declaration of the declared runner's module as a run-time choice; seam=none; no_claim=a require of the other runner behind a guard in such a file, which the check refuses all the same, since it reads no conditions (where the guard would choose the other runner, the declaration already failed)
test('a start is refused for a test file that declares an import of the declared runner and requires the other one, under either adapter', async (t) => {
  // Arrange
  const bunDeclaredVitestRequired = await repositoryWithTest(
    t,
    'bun-test',
    [
      "import { test } from 'bun:test'",
      "const { vi } = require('vitest')",
      '',
      "test('lowers the title', () => vi.fn())",
      '',
    ].join('\n'),
  )
  const vitestDeclaredBunRequired = await repositoryWithTest(
    t,
    'vitest-node',
    [
      "import { expect, test } from 'vitest'",
      "const bun = require('bun:test')",
      '',
      "test('lowers the title', () => expect(bun).toBeDefined())",
      '',
    ].join('\n'),
  )

  // Act
  const bunTestRefusal = await refusalOf(
    bunDeclaredVitestRequired.root,
    bunDeclaredVitestRequired.configuration,
  )
  const vitestNodeRefusal = await refusalOf(
    vitestDeclaredBunRequired.root,
    vitestDeclaredBunRequired.configuration,
  )

  // Assert
  assert.equal(bunTestRefusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    bunTestRefusal.message,
    'node-test preparation refused: testFile test/slug.test.ts calls require(\'vitest\'), which Bun\'s test runner cannot load (it runs an import of vitest as bun:test, but not a require), but the configuration declares adapter "bun-test". Declare adapter "vitest-node" and start with a new key.',
  )
  assert.equal(vitestNodeRefusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    vitestNodeRefusal.message,
    'node-test preparation refused: testFile test/slug.test.ts imports bun:test, Bun\'s test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API 1.47 or later) and start with a new key.',
  )
})

// Value: protects=the exception for a file that loads both runners holds only for a run-time load of the declared runner's module: a file that loads only bun:test is still refused under adapter "vitest-node", and one that only requires vitest is still refused under "bun-test", also when it names the declared runner's types with a type-only import (erased, so it loads nothing); fails_when=a type-only import of vitest (or bun:test) counts as loading the declared runner, so a test that cannot run under it starts and fails after its history began; why_new=Cycle 0156 /gstack-ship pass 1 (api-contract specialist, native adversarial review): pins the edge of the new exception for a file that loads both runners; seam=none; no_claim=a load of the declared runner by a computed specifier, which the check does not read
test('a test file whose only mention of the declared runner is a type-only import is still refused for loading the other runner', async (t) => {
  // Arrange
  const bunOnly = await repositoryWithTest(
    t,
    'vitest-node',
    [
      "import type { Mock } from 'vitest'",
      "import { expect, test } from 'bun:test'",
      '',
      'const spy: Mock | undefined = undefined',
      "test('lowers the title', () => expect(spy).toBeUndefined())",
      '',
    ].join('\n'),
  )
  const vitestOnly = await repositoryWithTest(
    t,
    'bun-test',
    [
      "import type { Mock } from 'bun:test'",
      "const { expect, test } = require('vitest')",
      '',
      'const spy: Mock | undefined = undefined',
      "test('lowers the title', () => expect(spy).toBeUndefined())",
      '',
    ].join('\n'),
  )

  // Act
  const vitestNodeRefusal = await refusalOf(bunOnly.root, bunOnly.configuration)
  const bunTestRefusal = await refusalOf(
    vitestOnly.root,
    vitestOnly.configuration,
  )

  // Assert
  assert.equal(vitestNodeRefusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    vitestNodeRefusal.message,
    'node-test preparation refused: testFile test/slug.test.ts imports bun:test, Bun\'s test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API 1.47 or later) and start with a new key.',
  )
  assert.equal(bunTestRefusal.code, 'INVALID_CONFIGURATION')
  assert.equal(
    bunTestRefusal.message,
    'node-test preparation refused: testFile test/slug.test.ts calls require(\'vitest\'), which Bun\'s test runner cannot load (it runs an import of vitest as bun:test, but not a require), but the configuration declares adapter "bun-test". Declare adapter "vitest-node" and start with a new key.',
  )
})
