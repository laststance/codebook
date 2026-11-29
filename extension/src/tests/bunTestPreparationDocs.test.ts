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

// Value: protects=F23 and F24 as the help states them, with the exception for a file that loads both runners: an agent reading codebook://help/node-test learns that adapter "bun-test" refuses only a require('vitest') and starts a test file that imports vitest, that adapter "vitest-node" refuses bun:test in every form, a literal import() included, that neither refuses a test file that also loads the declared runner's own module when it loads the other runner only by a call, and that vitest-node refuses an import declaration of bun:test even beside vitest; fails_when=the help still says that a bun-test file which imports vitest is refused (the agent then declares vitest-node for a test whose package runs bun test, or gives up the live run), omits the import() form, says nothing of a file that loads both runners (the agent then expects a refusal the check no longer gives), or still promises that any file that also loads vitest starts (the agent then declares vitest-node for a file whose static import of bun:test the check refuses); why_new=Cycle 0156 /gstack-ship pass 1 (FX6): the check no longer refuses a file that also loads the declared runner's module, so the help says so; pass 2 (api-contract specialist): that exception no longer covers a declaration of bun:test under vitest-node; seam=none; no_claim=that the check behaves so (checkNodeTestFilesAdapter tests)
test('the node-test help says bun-test refuses only require(vitest), vitest-node every load of bun:test, and neither a file that also loads its own runner', () => {
  // Arrange
  const { refusals } = nodeTestBunHelp()

  // Act
  // The adapter refusals, apart from the launch's plan-changed refusal that shares their code.
  const adapterRefusals = refusals
    .filter(
      (refusal) =>
        refusal.code === 'INVALID_CONFIGURATION' &&
        refusal.when.startsWith('adapter '),
    )
    .map((refusal) => refusal.when)

  // Assert
  assert.deepEqual(adapterRefusals, [
    "adapter bun-test, and the test file calls require('vitest') and loads no bun:test. A test file that imports vitest (an import declaration, or import('vitest')) is not refused: Bun's test runner runs it as bun:test; nor is one that also loads bun:test, which picks its runner at run time (typeof Bun !== 'undefined' ? require('bun:test') : require('vitest'))",
    "adapter vitest-node, and the test file imports bun:test with an import declaration, or loads it with a literal import('bun:test') or require('bun:test') and loads no vitest. An import declaration of bun:test is refused even beside vitest, since it loads bun:test before any of the file's code runs; a test file that also loads vitest and loads bun:test only by such a call is not refused: it picks its runner at run time, as an optional import('bun:test') in a Vitest test does",
  ])
})

// Value: protects=F23 and F24 in the README a learner reads, with what Cycle 0156's /gstack-ship pass 1 changed: the adapter refusal names require('vitest'), the forms of bun:test that count (a minified declaration included), that a type-only import-equals counts for neither, that a test importing vitest runs under bun-test, that a file that also loads the declared runner's own module is refused under neither when it loads the other runner only by a call, and that vitest-node refuses an import declaration of bun:test even beside vitest; fails_when=the README still quotes the retired "imports vitest" refusal, says nothing of import() and of a test that imports vitest, leaves the learner expecting a refusal of a file that picks its runner at run time, or still promises a start to a file that declares an import of bun:test beside vitest; why_new=Cycle 0156 /gstack-ship pass 1 (FX6): the check now reads minified declarations, skips a type-only import-equals and starts a file that loads both runners, so the README says so; pass 2 (api-contract specialist): that exception no longer covers a declaration of bun:test under vitest-node; seam=none; no_claim=the check itself (checkNodeTestFilesAdapter tests)
test('the README’s Bun section says which loads of the other runner are refused and that an import of vitest runs on Bun', async () => {
  // Arrange
  const section = await readmeBunTestSection()

  // Act
  const missing = [
    "(an import declaration, a literal `import('bun:test')` or `require('bun:test')`)",
    "`… calls require('vitest'), which Bun's test runner cannot load …`",
    "An import declaration counts however it is spaced, a minified one (`import{test}from'bun:test'`) included.",
    "Comments, strings, type-only imports (`import type X = require('…')` included) and import types count for neither.",
    "A test file that imports `vitest` (an import declaration, or `import('vitest')`) is not refused under `adapter: \"bun-test\"`: Bun's test runner runs it as `bun:test`.",
    "A test file that also loads the declared runner's own module (`vitest` under `adapter: \"vitest-node\"`, `bun:test` under `adapter: \"bun-test\"`) is refused under neither when it loads the other runner only by an `import('…')` or `require('…')` call: it picks its runner at run time, as `typeof Bun !== 'undefined' ? require('bun:test') : require('vitest')` does.",
    'An import declaration of `bun:test` is refused under `adapter: "vitest-node"` even beside `vitest`, since it loads `bun:test` before any of the file\'s code runs.',
  ].filter((phrase) => !section.includes(phrase))

  // Assert
  assert.deepEqual(missing, [])
  assert.equal(section.includes('imports vitest, but the configuration'), false)
})

// protects=F27, F28 and F29 in the README a learner reads: the manifest names Bun's release and not where Bun is installed, and the plan-changed refusal says that a moved link or an updated Bun between the start's check and the launch refuses the run; fails_when=the README still lists bunExecutable among the manifest's fields, or a learner whose Bun updated mid-start finds no sentence for the refusal; no_claim=the launch's checks themselves (prepareBunTestLaunch tests)
test('the README’s Bun section names the manifest’s Bun release only and the plan-changed refusal of a moved link or an updated Bun', async () => {
  // Arrange
  const section = await readmeBunTestSection()

  // Act
  const missing = [
    '`workingFolderHasBunfig` and `bunVersion`, and not where Bun is installed.',
    "`node-test's plan for <testFile> changed while the run was preparing (…); start the test again.` (`INVALID_CONFIGURATION`, before anything runs)",
    'the test file path now leads to another file (a link moved), or the Bun found is another release or executable (Bun was updated, for example)',
  ].filter((phrase) => !section.includes(phrase))

  // Assert
  assert.deepEqual(missing, [])
  assert.equal(section.includes('bunExecutable'), false)
})

// Value: protects=F13 as the help and the README state it: a bun-test start needs Bun and no external Node, so an agent does not hold a Bun test back for a missing codebook.nodeExecutable and a learner with Bun alone knows the test can run, and the help's prerequisite names the systems a Bun test runs on (not native Windows); fails_when=the help's prerequisite or the README says nothing of the Node, so the agent reads the Node's missing entry in codebook_status as one that holds a bun-test start too, or the prerequisite promises a Bun test on native Windows; why_new=the system requirement is new (outside voice finding 6); seam=none; no_claim=the start's own prerequisites (environmentBunTestStart and nodeTestBunStartService tests)
test('the node-test help and the README say that a bun-test start needs no external Node', async () => {
  // Arrange
  const { prerequisite } = nodeTestBunHelp()
  const section = await readmeBunTestSection()

  // Act
  const readmeMissing = [
    'A `bun-test` start needs no external Node: the Node that `codebook.nodeExecutable` names runs only Vitest, so its missing entry in `codebook_status` holds a `vitest-node` start only, and the `readiness` sentence says so.',
  ].filter((phrase) => !section.includes(phrase))

  // Assert
  assert.equal(
    prerequisite,
    "Bun 1.4.4 or later, found as the first bun on the editor's PATH, then ~/.bun/bin/bun; the start checks it before the run's history begins. No external Node is needed: codebook.nodeExecutable names the Node that runs Vitest, and its missing entry in codebook_status holds a vitest-node start only. The editor must run on macOS, Linux or WSL (a window connected to WSL runs on Linux): on native Windows bunTest reads not ready without asking Bun, and a start is refused before anything is launched (refusals).",
  )
  assert.deepEqual(readmeMissing, [])
})
