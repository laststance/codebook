import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  SWIFT_TEST_END_FAILURE_CODES,
  SWIFT_TEST_FAILURE_REASONS,
} from '../constants'
import { ERROR_RECOVERY } from '../errors'
import { swiftTestConfigSchema } from '../swiftTestConfigSchemas'
import { swiftTestHelp } from '../swiftTestHelp'

/** Reads a file shipped inside the extension package (`dist/tests` -> package root). */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

const SWIFT_CODES = [
  'SWIFT_TEST_SOURCE_REFUSED',
  'SWIFT_TEST_NOT_CONFIRMED',
  'SWIFT_TEST_BUILD_FAILED',
  'SWIFT_TEST_FAILED',
] as const

/** Every `details.reason` word a text lists after `details.reason`. */
function reasonWordsOf(text: string): string[] {
  const clause = /\((?:`?details\.reason`?): ([^)]+)\)/.exec(text)?.[1] ?? ''
  return clause
    .replaceAll('`', '')
    .split(/,\s*(?:or\s+)?|\s+or\s+/)
    .map((word) => word.trim())
    .filter((word) => word !== '')
}

/** The compiled modules that throw the reasons of a `swift-test` run. */
const SWIFT_TEST_RUN_MODULES = [
  'lldbDebugAdapter.js',
  'vscodeRustLldbDebugger.js',
  'ownedLldbRunBase.js',
  'ownedSwiftTestRun.js',
  'service.js',
  'utils/planSwiftTestExecution.js',
  'utils/planSwiftPackageTest.js',
  'utils/buildSwiftPackageTest.js',
  'utils/assertSwiftSourcesUnchanged.js',
  'utils/compileSwiftCommandRecorder.js',
  'utils/recordSwiftCommand.js',
  'utils/readSwiftcArguments.js',
  'utils/buildSwiftTestProgram.js',
  'utils/resolveSwiftToolchain.js',
  'utils/checkProbedSwiftToolchain.js',
  'utils/swiftBuildError.js',
  'utils/runRustCommand.js',
  'utils/rustRunShared.js',
]

// Protects: a chat or a learner who reads a reason of a failed Swift run finds it explained, and a saved replay keeps the same word.
test('the recovery texts, the README and the saved replay know the same reasons of a failed Swift test run, and the run produces each of them', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const modules = await Promise.all(
    SWIFT_TEST_RUN_MODULES.map((file) => readPackaged('dist', file)),
  )
  const produced = modules.join('\n')
  const rowOf = (code: string): string =>
    readme.split('\n').find((line) => line.startsWith(`| \`${code}\``)) ?? ''

  // Act
  const inRecovery = SWIFT_CODES.map((code) =>
    reasonWordsOf(ERROR_RECOVERY[code]),
  )
  const inReadme = SWIFT_CODES.map((code) => reasonWordsOf(rowOf(code)))
  const words = [...new Set(inRecovery.flat())]
  // A declined dialog is told by its code alone.
  const recorded = [...words, 'declined']

  // Assert
  assert.deepEqual(inReadme, inRecovery)
  assert.deepEqual(
    recorded.toSorted(),
    [...SWIFT_TEST_FAILURE_REASONS].toSorted(),
  )
  assert.deepEqual(SWIFT_CODES, SWIFT_TEST_END_FAILURE_CODES)
  assert.deepEqual(
    words.filter((word) => !produced.includes(`'${word}'`)),
    [],
  )
  assert.ok(rowOf('SWIFT_TEST_NOT_CONFIRMED').length > 0)
})

// Protects: a learner and a chat know why code on a dispatch queue, in a Task or after an await shows no pause, instead of taking it for code that never ran.
test('the README, the help and the skill say what happens to stops on other threads and after an await', async () => {
  // Arrange
  const texts = {
    readme: await readPackaged('README.md'),
    help: swiftTestHelp().test.join(' '),
    skill: await readPackaged(
      'skills',
      'codebook',
      'references',
      'test-extension-script-runs.md',
    ),
  }

  // Act
  const missing = Object.entries(texts).flatMap(([place, text]) =>
    [
      'swiftTest.unattributedHits',
      'dispatch queue',
      '`Task`',
      'up to its first `await`',
    ]
      .filter((phrase) => !text.includes(phrase))
      .map((phrase) => `${place}: ${phrase}`),
  )

  // Assert
  assert.deepEqual(missing, [])
  assert.match(texts.help, /After 100 of them the declared stops are taken/)
})

// Protects: a chat that follows the help can write a declaration the start accepts.
test('the swift-test help carries the declaration schema and an example of each adapter that names every required field', () => {
  // Arrange
  const help = swiftTestHelp()
  const hash = 'a'.repeat(64)
  const book = {
    bookId: 'prices',
    nodeId: 'discount',
    revision: 1,
    anchorIndex: 0,
  }
  const source = { ...help.configurationExample.source, hash }

  // Act
  const ofPackage = swiftTestConfigSchema.safeParse({
    ...help.configurationExample,
    book,
    source,
  })
  const ofCommand = swiftTestConfigSchema.safeParse({
    ...help.commandExample,
    book,
    testHash: hash,
    source,
  })

  // Assert
  assert.equal(ofPackage.data?.adapter, 'swift-package')
  assert.equal(ofCommand.data?.adapter, 'swiftc-command')
  // pregate-literal: API_VERSION=1.62 names API 1.62, the API that added the swift-test profile, which stays 1.62 after the current API moved on
  assert.equal(help.sinceApi, '1.62')
  assert.equal(help.limits.runningTimeoutMs, 300_000)
  assert.equal(help.limits.buildTimeoutMs, 300_000)
  assert.equal(help.limits.packageBuildTimeoutMs, 1_200_000)
  assert.equal(help.limits.runTimeoutMs, 1_800_000)
  assert.match(help.command.join(' '), /do not write a new build script/)
  assert.match(help.package.join(' '), /as `swift test list` prints it/)
  assert.doesNotMatch(JSON.stringify(help), /swift-tests\.v1|Cycle \d/)
})

// Protects: a learner finds what a Swift run needs, that they are asked first, and what is not supported, in the README the package ships.
test('the README describes a Swift test run, its replay and its limits', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const phrases = [
    '## Run a Swift test',
    // pregate-literal: API_VERSION=1.62 names API 1.62, the API that added the swift-test profile, which stays 1.62 after the current API moved on
    'API 1.62 is additive: the `swift-test` profile',
    // pregate-literal: API_VERSION=1.62 names API 1.62, the API that added the swift-test profile, which stays 1.62 after the current API moved on
    'The `swift-test` profile (Codebook 0.2.193.0, MCP API 1.62, macOS only)',
    '- **Swift test replay**: the learning replay of a Swift test run',
    '- **You confirm every run.** Before anything of the project runs, the editor asks you with a dialog (**Run once** / Cancel) that names the test',
    '- **A package.** Codebook runs `swift build --build-tests`',
    "writes to the package's `.build` folder",
    'Nothing is written into your repository',
    'so Codebook calls no test passed or failed',
    'Xcode projects without a `Package.swift`, `swift run`, simulators and devices',
  ]

  // Act
  const missing = phrases.filter((phrase) => !readme.includes(phrase))

  // Assert
  assert.deepEqual(missing, [])
})

// Protects: a chat asked about a Swift test, of a package or of a script, takes the swift-test route and never builds or runs it itself.
test('the bundled skill sends a Swift test to its profile and tells the chat to let the learner confirm', async () => {
  // Arrange
  const entry = await readPackaged('skills', 'codebook', 'SKILL.md')
  const reference = await readPackaged(
    'skills',
    'codebook',
    'references',
    'test-extension-script-runs.md',
  )
  const paragraphs = [
    // pregate-literal: API_VERSION=1.62 names API 1.62, the API that added the swift-test profile, which stays 1.62 after the current API moved on
    '**Swift test runs (API 1.62, macOS).**',
    '`swift-package` for a test of a package',
    'Do not run `swift`, the script or `swiftc` yourself',
    'never run `DevToolsSecurity` or `sudo` yourself',
    'do not call the declared test passed or failed because of it',
    '**Saving a Swift test run.**',
  ]

  // Act
  const missing = paragraphs.filter((text) => !reference.includes(text))

  // Assert
  assert.ok(
    entry.includes(
      '| A Swift test of a package (`swift test`), or one that a script builds with `swiftc` | `swift-test` | `references/test-extension-script-runs.md` |',
    ),
  )
  assert.deepEqual(missing, [])
})
