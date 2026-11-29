import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { nodeTestBunHelp } from '../nodeTestBunHelp'

/**
 * Gives the packaged README's section on Bun's test runner, from its heading to the next heading of the same level; tests run from `dist/tests`.
 * @returns The section's text, or an empty string when the heading is missing.
 * @example await readmeBunTestSection() // => '#### Tests on Bun\'s test runner (MCP API 1.47)\n…'
 */
async function readmeBunTestSection(): Promise<string> {
  const readme = await readFile(
    join(__dirname, '..', '..', 'README.md'),
    'utf8',
  )
  const start = readme.indexOf("#### Tests on Bun's test runner (MCP API 1.47)")
  if (start < 0) return ''
  const end = readme.indexOf('\n#### ', start + 1)
  return readme.slice(start, end < 0 ? undefined : end)
}

// protects=F23 and F24 as the help states them: an agent reading codebook://help/node-test learns that adapter "bun-test" refuses only a require('vitest') and starts a test file that imports vitest, and that adapter "vitest-node" refuses bun:test in every form, a literal import() included; fails_when=the help still says that a bun-test file which imports vitest is refused (the agent then declares vitest-node for a test whose package runs bun test, or gives up the live run), or omits the import() form; no_claim=that the check behaves so (checkNodeTestFilesAdapter tests)
test('the node-test help says bun-test refuses only require(vitest) and vitest-node refuses every load of bun:test', () => {
  // Arrange
  const { refusals } = nodeTestBunHelp()

  // Act
  const adapterRefusals = refusals
    .filter((refusal) => refusal.code === 'INVALID_CONFIGURATION')
    .map((refusal) => refusal.when)

  // Assert
  assert.deepEqual(adapterRefusals, [
    "adapter bun-test, and the test file calls require('vitest'). A test file that imports vitest (an import declaration, or import('vitest')) is not refused: Bun's test runner runs it as bun:test",
    "adapter vitest-node, and the test file imports bun:test (an import declaration, or a literal import('bun:test')) or calls require('bun:test')",
  ])
})

// protects=F23 and F24 in the README a learner reads: the adapter refusal names require('vitest'), the forms of bun:test that count, and that a test importing vitest runs under bun-test; fails_when=the README still quotes the retired "imports vitest" refusal, or says nothing of import() and of a test that imports vitest; no_claim=the check itself (checkNodeTestFilesAdapter tests)
test('the README’s Bun section says which loads of the other runner are refused and that an import of vitest runs on Bun', async () => {
  // Arrange
  const section = await readmeBunTestSection()

  // Act
  const missing = [
    "(an import declaration, a literal `import('bun:test')` or `require('bun:test')`)",
    "`… calls require('vitest'), which Bun's test runner cannot load …`",
    "A test file that imports `vitest` (an import declaration, or `import('vitest')`) is not refused under `adapter: \"bun-test\"`: Bun's test runner runs it as `bun:test`.",
  ].filter((phrase) => !section.includes(phrase))

  // Assert
  assert.deepEqual(missing, [])
  assert.equal(section.includes('imports vitest, but the configuration'), false)
})
