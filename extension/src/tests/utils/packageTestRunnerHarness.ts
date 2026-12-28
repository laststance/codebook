// Fixtures of the Jest and Mocha tests. Neither runner is a dependency of Codebook, so small stand-ins take their places: each answers and calls only what the runner documents and Codebook uses (`--showConfig`, `--listTests`, a `testRunner` module, `handleTestEvent`; Mocha's launcher, a reporter, the runner's events).
import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

import { nodeTestConfigSchema } from '../../nodeTestConfigSchemas'
import { NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE } from '../../nodeTestNativeConstants'
import type { PackageTestRunner } from '../../packageTestRunnerConstants'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import type { RunnerListingReleaseFailure } from '../../utils/listWithTestRunner'
import {
  planPackageTestExecution,
  type PackageTestExecutionPlan,
} from '../../utils/planPackageTestExecution'
import {
  preparePackageTestLaunch,
  type PreparedPackageTestLaunch,
} from '../../utils/preparePackageTestLaunch'
import { verifyNodeNativeTestResult } from '../../utils/verifyNodeNativeTestResult'

import { createTempRepo, writeRepoFile } from './nodeNativeTestHarness'
import { removeTestFolder } from './removeTestFolder'

/** How long a stand-in's process may take on a busy machine. */
const STAND_IN_TIMEOUT_MS = 60_000

/** Collects the tests of a file in blocks, as both stand-ins offer `describe`, `test` and the hooks to it. */
const BLOCKS = `
const block = (name, parent) => ({ type: 'describeBlock', name, parent, hooks: [], children: [] })
exports.load = (file, prepare) => {
  const root = block('ROOT_DESCRIBE_BLOCK')
  let current = root
  globalThis.describe = globalThis.suite = (name, body) => {
    const outer = current
    current = block(name, outer)
    outer.children.push(current)
    body.call({ timeout: (ms) => { current.timeout = ms } })
    current = outer
  }
  const add = (name, fn, timeout, mode) => current.children.push({ type: 'test', name, fn, timeout, mode, parent: current, errors: [] })
  globalThis.test = globalThis.it = (name, fn, timeout) => add(name, fn, timeout)
  globalThis.test.skip = (name, fn) => add(name, prepare.keepsSkipped ? fn : undefined, undefined, 'skip')
  for (const type of ['beforeAll', 'beforeEach', 'afterEach', 'afterAll'])
    globalThis[type] = (fn) => current.hooks.push({ type, fn })
  require(file)
  return root
}
exports.titlesOf = (item) => item.parent ? [...exports.titlesOf(item.parent), item.name] : []
exports.testsIn = (item) => item.type === 'test' ? [item] : item.children.flatMap(exports.testsIn)
exports.hooksFor = (item, type) => item ? [...exports.hooksFor(item.parent, type), ...(item.hooks ?? []).filter((hook) => hook.type === type)] : []
exports.call = (fn, self) => fn.length > 0
  ? new Promise((resolve, reject) => { fn.call(self, (error) => error ? reject(error) : resolve()) })
  : fn.call(self)
`

/** Runs the tests of a file as jest-circus does: state, events to the environment's `handleTestEvent`, a retry of a failed test. */
const CIRCUS = `
const { load, titlesOf, testsIn, hooksFor, call } = require('./blocks.js')
module.exports = async (globalConfig, config, environment, runtime, testPath) => {
  const state = { testNamePattern: new RegExp(globalConfig.testNamePattern), testTimeout: 5000, unhandledErrors: [], retries: 0 }
  globalThis.jest = { setTimeout: (ms) => { state.testTimeout = ms }, retryTimes: (count) => { state.retries = count } }
  state.rootDescribeBlock = load(testPath, { keepsSkipped: true })
  const send = async (event) => { await environment.handleTestEvent?.(event, state) }
  await send({ name: 'run_start' })
  for (const hook of hooksFor(state.rootDescribeBlock, 'beforeAll')) await call(hook.fn)
  for (const item of testsIn(state.rootDescribeBlock)) {
    if (item.mode === 'skip' || !state.testNamePattern.test(titlesOf(item).join(' '))) {
      await send({ name: 'test_skip', test: item })
      continue
    }
    for (let attempt = 0; attempt <= state.retries; attempt += 1) {
      item.errors = []
      try {
        for (const hook of hooksFor(item.parent, 'beforeEach')) await call(hook.fn)
        const steps = call(item.fn)
        if (typeof steps?.next === 'function')
          for (let step = steps.next(); !step.done; step = steps.next(await step.value));
        else await steps
      } catch (error) { item.errors.push(error) }
      await send({ name: 'test_done', test: item })
      if (item.errors.length === 0) break
    }
    console.log(item.errors.length ? '✕ ' + item.name + '\\n' + item.errors[0].message : '✓ ' + item.name, 'timeout', item.timeout)
    if (item.errors.length) process.exitCode = 1
  }
  await send({ name: 'run_finish' })
}
`

/** Jest's command line: it shows its projects and lists their files as `jest.config.json` names them, or hands the file to the test runner. A project it is given as its whole configuration, as Jest takes one, is one it showed. */
const JEST = `
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const given = process.argv.slice(2)
const valueOf = (name) => given.find((word) => word.startsWith(name + '='))?.slice(name.length + 1)
const file = valueOf('--config') ?? 'jest.config.json'
const config = file.startsWith('{') ? { projects: [{ files: JSON.parse(file).testMatch }] }
  : existsSync(file) ? { projects: [{ files: ['test/basket.test.js'] }], ...JSON.parse(readFileSync(file, 'utf8')) }
  : { projects: [{ files: ['test/basket.test.js'] }] }
const projects = config.projects.filter(({ name }) => valueOf('--selectProjects') === undefined || name === valueOf('--selectProjects'))
const isLeftOut = (path) => valueOf('--testPathIgnorePatterns') !== undefined && path.includes(valueOf('--testPathIgnorePatterns'))
if (config.prints) console.log(config.prints)
const isQuestion = given.includes('--showConfig') || given.includes('--listTests')
if (isQuestion && !given.includes('--watchman=false')) { console.error('a question left a watch in Watchman'); process.exit(1) }
if (given.includes('--showConfig')) {
  if (config.fails) { console.error(config.fails); process.exit(1) }
  console.log(JSON.stringify({ configs: config.projects.map(({ name, files, testRunner, runner }) => ({
    ...(name ? { displayName: { name, color: 'white' } } : {}),
    rootDir: process.cwd(), roots: [process.cwd()], testMatch: files, testRegex: [], testPathIgnorePatterns: [],
    modulePathIgnorePatterns: [], moduleFileExtensions: ['js'], haste: { computeSha1: false },
    testRunner: testRunner ?? join(__dirname, '../../jest-circus/runner.js'),
    runner: runner ?? join(__dirname, '../../jest-runner/index.js'),
  })) }, null, 2))
} else if (given.includes('--listTests')) {
  console.log(JSON.stringify([...new Set(projects.flatMap(({ files }) => files))].filter((path) => !isLeftOut(path)).map((path) => join(process.cwd(), path)).filter((path) => given.includes(path))))
} else {
  console.log('jest runs with', JSON.stringify(given.filter((word) => !word.includes(process.cwd()) && !word.startsWith('--testRunner'))))
  require(valueOf('--testRunner'))({ testNamePattern: valueOf('--testNamePattern') }, {}, {}, {}, given.find((word) => word.endsWith('.test.js')))
}
`

/** Mocha's launcher: it sorts Node's options from its own, those of \`.mocharc.json\` included, writes the test files first, those behind \`--\` too, and starts Node with all. */
const MOCHA_LAUNCHER = `
const { spawn } = require('node:child_process')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
// An option and its value come in one word or in two.
const given = process.argv.slice(2).filter((word) => word !== '--').join('\\n').replace(/^(--(?:config|extension|ignore|require))\\n/gm, '$1=').split('\\n')
const file = given.find((word) => word.startsWith('--config='))?.slice(9) ?? '.mocharc.json'
const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
const isForNode = (word) => /^--(?:trace-|conditions=|import=)/.test(word)
const started = spawn(process.execPath, [
  ...given.filter(isForNode), ...(config['node-option'] ?? []).map((word) => '--' + word),
  join(__dirname, '../lib/cli/cli.js'), ...given.filter((word) => !word.startsWith('-')), ...(config.spec ?? []),
  ...given.filter((word) => word.startsWith('-') && !isForNode(word)), ...(config.fgrep ? ['--fgrep', config.fgrep] : []),
], { stdio: 'inherit' })
started.on('exit', (code) => process.exit(code))
`

/** Mocha's run of the files: runnables with \`titlePath()\` and \`timeout()\`, and the runner's events. */
const MOCHA_CLI = `
const { EventEmitter } = require('node:events')
const { load, titlesOf, testsIn, hooksFor, call } = require('../../blocks.js')
const given = process.argv.slice(2)
const valueOf = (name) => given.findLast((word) => word.startsWith(name + '='))?.slice(name.length + 1)
console.log('mocha runs with', JSON.stringify(given.filter((word) => !word.includes(process.cwd()) && !word.startsWith('--reporter'))))
if (given.some((word) => word.startsWith('--fgrep'))) throw new Error('Arguments fgrep and grep are mutually exclusive')
const file = given.find((word) => word.endsWith('.test.js') && !word.startsWith('-'))
const root = load(file, { keepsSkipped: false })
const runner = Object.assign(new EventEmitter(), { total: 1 })
const suiteOf = (item) => ({ file, titlePath: () => titlesOf(item) })
const runnableOf = (type, item, title) => {
  let limit = item.timeout ?? item.parent?.timeout ?? 2000
  return { type, title, file, fn: item.fn, parent: suiteOf(item.parent ?? root), titlePath: () => titlesOf(item),
    timeout(ms) { if (ms === undefined) return limit; limit = ms; return this } }
}
const Reporter = require(valueOf('--reporter'))
new Reporter(runner, {})
const run = async () => {
  for (const item of testsIn(root).filter((one) => new RegExp(valueOf('--grep')).test(titlesOf(one).join(' ')))) {
    const test = runnableOf('test', item, item.name)
    if (!item.fn) { runner.emit('pending', test); continue }
    try {
      for (const hook of hooksFor(item.parent, 'beforeEach')) {
        const runnable = { ...runnableOf('hook', { ...hook, parent: item.parent }, '"before each" hook'), titlePath: () => [] }
        runner.emit('hook', runnable)
        await call(runnable.fn, { timeout: runnable.timeout })
      }
      runner.emit('test', test)
      await call(test.fn, { timeout: (ms) => test.timeout(ms) })
      runner.emit('pass', test)
    } catch (error) { process.exitCode = 1; runner.emit('fail', test, error) }
    console.log('timeout', test.timeout())
  }
  runner.emit('end')
}
run()
`

/** The stand-ins' files, by the package that holds them. */
export const STAND_INS: Readonly<
  Record<PackageTestRunner, Record<string, string>>
> = {
  jest: {
    'node_modules/jest/package.json':
      '{"name":"jest","version":"30.1.0","bin":"./bin/jest.js"}',
    'node_modules/jest/bin/jest.js': JEST,
    'node_modules/jest-circus/package.json':
      '{"name":"jest-circus","version":"30.1.0"}',
    'node_modules/jest-circus/runner.js': CIRCUS,
    'node_modules/jest-circus/blocks.js': BLOCKS,
    'node_modules/jest-runner/index.js': '',
  },
  mocha: {
    'node_modules/mocha/package.json':
      '{"name":"mocha","version":"11.2.0","main":"./index.js","bin":{"mocha":"./bin/mocha.js"}}',
    'node_modules/mocha/index.js': `exports.reporters = { Spec: class {
      constructor(runner) {
        runner.on('pass', (test) => console.log('✓ ' + test.title))
        runner.on('fail', (test, error) => console.log('✗ ' + test.title + '\\n' + error.message))
      }
    } }`,
    'node_modules/mocha/bin/mocha.js': MOCHA_LAUNCHER,
    'node_modules/mocha/lib/cli/cli.js': MOCHA_CLI,
    'node_modules/mocha/blocks.js': BLOCKS,
  },
}

/** The source a stop of these tests stands in. */
const BASKET = `exports.total = (prices) => {
  let sum = 0
  for (const price of prices) sum += price
  return sum
}
`

/**
 * Creates a repository with one runner's stand-in, `src/basket.js` and the given files.
 *
 * @param context - Removes the repository when the test ends.
 * @param runner - Whose stand-in to install at the root; none for `undefined`.
 * @param files - The other files, by their path.
 * @returns The repository's real root.
 * @example await packageTestRepository(context, 'mocha', { 'package.json': '{}', 'test/basket.test.js': "it('adds', () => {})" })
 */
export async function packageTestRepository(
  context: TestContext,
  runner: PackageTestRunner | undefined,
  files: Record<string, string>,
): Promise<string> {
  const root = await createTempRepo(context, 'codebook-package-test-')
  const all = {
    'src/basket.js': BASKET,
    ...(runner ? STAND_INS[runner] : {}),
    ...files,
  }
  for (const [path, text] of Object.entries(all))
    await writeRepoFile(root, path, text)
  return root
}

/** What a test declares beside the runner and the title. */
type DeclaredOptions = {
  testFile?: string
  config?: string
  project?: string
  packageRoot?: string
  nodeOptions?: { flags?: string[]; imports?: string[]; conditions?: string[] }
}

/**
 * Plans one test of such a repository as the study environment does before a run's history begins.
 *
 * @param root - The repository.
 * @param adapter - The runner.
 * @param testTitles - The cited test.
 * @param declared - Other declared fields; the test file is `test/basket.test.js` without one.
 * @param onListingNotReleased - Hears of a question whose process could not be ended.
 * @returns The configuration and the plan.
 * @example (await planTest(root, 'jest', ['adds'])).plan.summary.runnerVersion // => '30.1.0'
 */
export async function planTest(
  root: string,
  adapter: PackageTestRunner,
  testTitles: string[],
  declared: DeclaredOptions = {},
  onListingNotReleased?: (failure: RunnerListingReleaseFailure) => void,
) {
  const testFile = declared.testFile ?? 'test/basket.test.js'
  const configuration = nodeTestConfigSchema.parse({
    version: 1,
    adapter,
    book: {
      bookId: 'basket-study',
      revision: 1,
      nodeId: 'step-1',
      anchorIndex: 0,
    },
    testHash: sha256(await readFile(join(root, testFile))),
    testTitles,
    source: { path: 'src/basket.js', hash: sha256(BASKET), line: 3, column: 1 },
    inspections: [{ path: 'sum', mode: 'value', required: true }],
    ...declared,
    testFile,
  })
  const plan = await planPackageTestExecution({
    root,
    testFile: await realpath(join(root, testFile)),
    configuration: { ...configuration, adapter },
    readNode: async () => process.execPath,
    control: {
      signal: new AbortController().signal,
      deadlineAt: Date.now() + STAND_IN_TIMEOUT_MS,
      now: Date.now,
      ...(onListingNotReleased ? { onListingNotReleased } : {}),
    },
  })
  return { configuration, plan }
}

/**
 * Plans and seals one test, and runs its command to the end without a debugger.
 *
 * @param context - Removes the private report folder when the test ends.
 * @param root - The repository.
 * @param adapter - The runner.
 * @param testTitles - The cited test.
 * @param declared - Other declared fields.
 * @returns The plan, the sealed launch, what the process printed with its exit code, and what Codebook makes of the runner's report.
 * @example (await runTest(context, root, 'mocha', ['basket', 'adds'])).verdict // => 'passed'
 */
export async function runTest(
  context: TestContext,
  root: string,
  adapter: PackageTestRunner,
  testTitles: string[],
  declared: DeclaredOptions = {},
): Promise<{
  plan: PackageTestExecutionPlan
  launch: PreparedPackageTestLaunch
  output: string
  exitCode: number
  verdict: string
}> {
  const { configuration, plan } = await planTest(
    root,
    adapter,
    testTitles,
    declared,
  )
  const launch = await preparePackageTestLaunch(root, configuration, plan)
  context.after(() => removeTestFolder(launch.report.directory))
  const { output, exitCode } = await new Promise<{
    output: string
    exitCode: number
  }>((settle) => {
    const child = execFile(
      process.execPath,
      launch.args.filter((word) => !word.startsWith('--inspect-brk')),
      {
        cwd: launch.workingFolder,
        env: {
          PATH: process.env.PATH ?? '',
          ...launch.environment,
          [NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE]: launch.windowToken,
        },
        timeout: STAND_IN_TIMEOUT_MS,
      },
      (_error, stdout, stderr) => {
        settle({ output: stdout + stderr, exitCode: child.exitCode ?? -1 })
      },
    )
  })
  const verdict = await verifyNodeNativeTestResult({
    runner: adapter,
    reportFile: launch.report.file,
    testFile: launch.testFile,
    citedFile: configuration.testFile,
    testTitles: launch.testTitles,
  }).catch((error: unknown) =>
    error instanceof Error ? error.message : String(error),
  )
  return { plan, launch, output, exitCode, verdict }
}

/**
 * Source text a test file starts with: `where(label)` prints which test or hook Codebook reads as running at that place, as a stop there would.
 */
export const WHERE = `const { total } = require('../src/basket.js')
const reader = globalThis[Object.getOwnPropertyNames(globalThis).find((name) => name.startsWith('__codebookNodeNativeTestWindow_'))]
const where = (label) => { const { phase, titlePath } = reader(); console.log(label + ': ' + [phase, ...(titlePath ?? [])].join(' > ')) }
`
