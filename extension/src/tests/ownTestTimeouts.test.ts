import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, symlink, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import {
  bunTestHoldReachedExpression,
  bunTestHoldReleaseExpression,
  bunTestOwnTimeoutExpression,
} from '../runtimeSupport/bunTestHold'
import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { launchNodeTest } from '../utils/launchNodeTest'
import { planBunTestExecution } from '../utils/planBunTestExecution'
import { prepareBunTestLaunch } from '../utils/prepareBunTestLaunch'
import { verifyBunTestResult } from '../utils/verifyBunTestResult'
import { verifyNodeNativeTestResult } from '../utils/verifyNodeNativeTestResult'
import {
  findVitestOwnTimeoutPlace,
  VITEST_OWN_TIMEOUT_EXPRESSION,
  vitestOwnTimeoutOf,
} from '../utils/vitestOwnTimeout'

import {
  captureCdpWindowObservations,
  createMockedNodeNativeRun,
  createTempRepo,
  launchRealNodeNativeTest,
  NODE_CASE_TIMEOUT_MS,
  NODE_STEP_TIMEOUT_MS,
  writeRepoFile,
} from './utils/nodeNativeTestHarness'
import { realProcessStart } from './utils/realProcessStart'

before(async () => {
  await realProcessStart(process.pid)
})

// Protects from: a Node test, or the suite around it, ends by its own timeout while the learner reads at a stop, or the run says nothing of the timeout it switched off.
test(
  "a Node test runs on past its own timeout and its suite's, the run learns which was off, and a hook keeps its timeout",
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    const cases = {
      'its own': ["  it('B', { timeout: 40 }, body)", '{}'],
      "its suite's": ["  it('B', body)", '{ timeout: 50 }'],
      'the shorter of both': [
        "  it('B', { timeout: 60 }, body)",
        '{ timeout: 45 }',
      ],
      none: ["  it('B', body)", '{}'],
      'zero, inside a suite with one': [
        "  it('B', { timeout: 0 }, body)",
        '{ timeout: 50 }',
      ],
      'one that Node does not read': [
        "  it('B', Object.create({ timeout: 40 }), body)",
        '{}',
      ],
      "a hook's": [
        "  beforeEach(() => sleep(200), { timeout: 40 })\n  it('B', body)",
        '{}',
      ],
      'one behind the callback, where Node reads none': [
        "  it('B', body, { timeout: 40 })",
        '{}',
      ],
      'one behind a callback that is its own title': [
        '  it(function B() { return body() }, { timeout: 40 })',
        '{}',
      ],
    }
    const seen: Record<string, unknown> = {}
    for (const [name, [lines, suiteOptions]] of Object.entries(cases)) {
      // Arrange
      const root = await createTempRepo(context)
      const testText = [
        "import { beforeEach, describe, it } from 'node:test'",
        "import { setTimeout as sleep } from 'node:timers/promises'",
        'void beforeEach',
        'const body = async () => { await sleep(150)',
        "  console.log('the body ended')",
        '}',
        `describe('A', ${suiteOptions}, () => {`,
        lines,
        '})',
        '',
      ].join('\n')
      const testFile = await writeRepoFile(root, 'own.test.mjs', testText)
      const { launch, owned, bindCdpForDisconnect } =
        await launchRealNodeNativeTest(context, {
          root,
          testFile: 'own.test.mjs',
          testText,
          testTitles: ['A', 'B'],
        })

      // Act
      const { observations } = await captureCdpWindowObservations(
        context,
        owned,
        launch,
        bindCdpForDisconnect,
        testFile,
        5,
      )
      const verdict = await verifyNodeNativeTestResult({
        reportFile: launch.report.file,
        testFile: launch.testFile,
        citedFile: 'own.test.mjs',
        testTitles: ['A', 'B'],
      })
      seen[name] = [verdict, observations[0]?.window.ownTimeoutOffMs]
    }

    // Assert
    assert.deepEqual(seen, {
      'its own': ['passed', 40],
      "its suite's": ['passed', 50],
      'the shorter of both': ['passed', 45],
      none: ['passed', undefined],
      'zero, inside a suite with one': ['passed', 0],
      'one that Node does not read': ['passed', undefined],
      "a hook's": ['failed', undefined],
      'one behind the callback, where Node reads none': ['passed', undefined],
      'one behind a callback that is its own title': ['passed', 40],
    })
  },
)

// Protects from: a window read that the learner's Continue overtook settles for good that pauses count, although the next pause says that the timeout is off.
test("a window read of a pause that ended meanwhile says nothing about the test's own timeout", async (context) => {
  // Arrange
  const { run, events } = await createMockedNodeNativeRun(context, [
    (learner: { emitContinued: () => void; emitStop: () => void }) => {
      learner.emitContinued()
      learner.emitStop()
      return undefined
    },
    {
      phase: 'test',
      titlePath: ['A', 'B'],
      registrationsCount: 2,
      testsEntered: 1,
      untracked: false,
      ownTimeoutOffMs: 300,
    },
  ])

  // Act
  const stop = await run.prepare()
  await run.stop()

  // Assert: the run's objects live in another context, so they are compared as text.
  assert.equal(JSON.stringify(stop.ownTimeout), '{"offMs":300}')
  assert.ok(
    !events.some(({ type }) => type === 'node-test.own-timeouts-count-pauses'),
  )
})

/**
 * Runs a stand-in for a Vitest version's runner under the breakpoint a run sets, and asks at a later pause what became of the timeouts.
 * @param context - The test, whose end removes the folder and the process.
 * @param isOwnBuild - Whether Vitest holds its runner itself (Vitest 5), not in the package beside it.
 * @param isMixed - Whether a test without a timeout of its own stands beside the others.
 * @returns The timeouts the runner armed, and the fact for tests that Vitest names with a timeout of their own, with the default, and with none.
 */
async function vitestTimeouts(
  context: TestContext,
  isOwnBuild: boolean,
  isMixed: boolean,
) {
  const root = await createTempRepo(context)
  const store = 'node_modules/.pnpm/vitest/node_modules'
  const program = await writeRepoFile(
    root,
    `${store}/vitest/vitest.mjs`,
    [
      `import { withTimeout } from '${isOwnBuild ? './dist/chunks/run.abc.js' : '@vitest/runner'}'`,
      'globalThis.__vitest_worker__ = {}',
      '// The test file spies on what an observer could call.',
      'let calls = 0',
      "const spied = [[Symbol, 'for'], [Object, 'defineProperty'], [Array.prototype, 'push'], [Array.prototype, 'includes'], [WeakSet.prototype, 'add']]",
      'const own = spied.map(([owner, name]) => owner[name])',
      'spied.forEach(([owner, name], index) => { owner[name] = function (...values) { calls += 1; return Reflect.apply(own[index], this, values) } })',
      'const shared = () => 0',
      'const armed = []',
      'armed[0] = withTimeout(shared, 300)',
      'armed[1] = withTimeout(shared, 300)',
      ...(isMixed ? ['armed[2] = withTimeout(() => 2, 600000, false)'] : []),
      'armed[armed.length] = withTimeout(() => 3, 200, true)',
      'debugger',
      'spied.forEach(([owner, name], index) => { owner[name] = own[index] })',
      "console.log(armed.join() + ' calls ' + calls)",
      '',
    ].join('\n'),
  )
  await writeRepoFile(
    root,
    `${store}/vitest/package.json`,
    '{"name":"vitest","type":"module"}\n',
  )
  const runner =
    'function withTimeout(fn, timeout, isHook = false) {\n  return timeout\n}\nexport { withTimeout }\n'
  await writeRepoFile(
    root,
    `${store}/${isOwnBuild ? 'vitest/dist/chunks/run.abc.js' : '@vitest/runner/dist/index.js'}`,
    runner,
  )
  if (!isOwnBuild)
    await writeRepoFile(
      root,
      `${store}/@vitest/runner/package.json`,
      '{"name":"@vitest/runner","type":"module","exports":"./dist/index.js"}\n',
    )
  // As pnpm links it, so the program's own path is not where its files lie.
  await symlink(
    join(root, store, 'vitest'),
    join(root, 'node_modules/vitest'),
    'junction',
  )
  const child = spawn(
    process.execPath,
    ['--inspect-brk=127.0.0.1:0', program],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  context.after(() => child.kill('SIGKILL'))
  let output = ''
  let announced = ''
  child.stdout.on('data', (chunk) => (output += String(chunk)))
  child.stderr.on('data', (chunk) => (announced += String(chunk)))
  const inspector = await waitUntil(
    () => /ws:\/\/\S+/.exec(announced)?.[0],
    'the inspector',
    NODE_STEP_TIMEOUT_MS,
  )
  const cdp = await Cdp.connect(inspector, () => undefined)
  context.after(() => cdp.close())
  const place = await findVitestOwnTimeoutPlace(
    join(root, 'node_modules/vitest/vitest.mjs'),
    AbortSignal.timeout(NODE_STEP_TIMEOUT_MS),
  )
  assert.ok(place, 'the runner arms its timeouts nowhere Codebook knows')
  let pauses = 0
  cdp.on('Debugger.paused', () => (pauses += 1))
  await cdp.request('Debugger.enable', {})
  await cdp.request('Debugger.setBreakpointByUrl', place)
  // A second connection holds the same breakpoint, as js-debug's does during a run.
  const second = await Cdp.connect(inspector, () => undefined)
  context.after(() => second.close())
  await second.request('Debugger.enable', {})
  await second.request('Debugger.setBreakpointByUrl', place)
  await cdp.request('Runtime.runIfWaitingForDebugger', undefined)
  const facts: unknown[] = []
  await waitUntil(() => pauses === 1, 'the entry pause', NODE_STEP_TIMEOUT_MS)
  await cdp.request('Debugger.resume', {})
  await waitUntil(() => pauses === 2, 'the later pause', NODE_STEP_TIMEOUT_MS)
  for (const current of [
    { type: 'test', timeout: 300 },
    { type: 'test', timeout: 600_000 },
    { type: 'test', timeout: 450 },
    { type: 'test' },
  ]) {
    const { result } = await cdp.request('Runtime.evaluate', {
      expression: `__vitest_worker__.current = ${JSON.stringify(current)}; ${VITEST_OWN_TIMEOUT_EXPRESSION}`,
      returnByValue: true,
    })
    facts.push(vitestOwnTimeoutOf(result.value))
  }
  await cdp.request('Debugger.resume', {})
  await waitUntil(() => output, 'the armed timeouts', NODE_STEP_TIMEOUT_MS)
  return { armed: output.trim(), facts }
}

// Protects from: Vitest fails a test by its own timeout while the learner reads at a stop, a hook loses its timeout, or the run claims a timeout off that nothing switched off.
test(
  "a Vitest test gets the run's limit in place of its own timeout, a hook keeps its own, and only a confirmed change reads as off",
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    for (const isMixed of [true, false]) {
      // Act
      const { armed, facts } = await vitestTimeouts(context, isMixed, isMixed)

      // Assert: the last two are a timeout nobody registered, and Vitest 3.0, which names none: only tests that agree tell it.
      assert.equal(
        armed,
        isMixed
          ? '600000,600000,600000,200 calls 0'
          : '600000,600000,200 calls 0',
      )
      assert.deepEqual(facts, [
        { offMs: 300 },
        undefined,
        { countsPauses: true },
        isMixed ? { countsPauses: true } : { offMs: 300 },
      ])
    }
  },
)

// Protects from: a js-debug quote around the answer of a paused frame, or an answer that says nothing, reads as a test without a timeout.
test("Vitest's answer about a timeout is read with and without the debugger's quotes, and nothing certain reads as pauses that count", () => {
  assert.deepEqual(
    ["'off 1500'", '"none"', 'on', 'unknown', undefined, { a: 1 }].map(
      vitestOwnTimeoutOf,
    ),
    [
      { offMs: 1_500 },
      undefined,
      { countsPauses: true },
      { countsPauses: true },
      { countsPauses: true },
      { countsPauses: true },
    ],
  )
})

// Protects from: a pipe, a link or a huge file beside Vitest's runner holds the preparation, which a stop then waits for; or a Vitest that declares the function otherwise is changed at a wrong place.
test(
  "the search for Vitest's timeout function passes over what is no file of a sane size, ends once the run is cancelled, and knows no other declaration",
  { skip: process.platform === 'win32', timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    const chunks = join(root, 'node_modules/vitest/dist/chunks')
    const program = await writeRepoFile(
      root,
      'node_modules/vitest/vitest.mjs',
      '',
    )
    await mkdir(chunks, { recursive: true })
    execFileSync('mkfifo', [join(chunks, 'a-pipe.js')])
    await symlink(join(chunks, 'a-pipe.js'), join(chunks, 'b-link.js'))
    const huge = await writeRepoFile(
      root,
      'node_modules/vitest/dist/chunks/c-huge.js',
      '',
    )
    await truncate(huge, 40_000_000)
    const runner = 'node_modules/vitest/dist/chunks/run.js'
    const find = (signal = AbortSignal.timeout(NODE_STEP_TIMEOUT_MS)) =>
      findVitestOwnTimeoutPlace(program, signal)

    // Act
    await writeRepoFile(root, runner, 'function withTimeout(fn, deadline) {}\n')
    const other = await find()
    await writeRepoFile(
      root,
      runner,
      'function withTimeout(fn, timeout, isHook = false) {\n  return fn\n}\n',
    )
    const place = await find()
    const cancelled = await find(
      AbortSignal.abort('the run was stopped'),
    ).catch((reason: unknown) => reason)

    // Assert
    assert.equal(other, undefined)
    assert.match(place?.url ?? '', /\/vitest\/dist\/chunks\/run\.js$/)
    assert.equal(place?.lineNumber, 1)
    assert.equal(cancelled, 'the run was stopped')
  },
)

/**
 * Runs one `bun:test` file as a run does: Codebook's bootstrap, its hold, the report.
 * @param context - The test, whose end removes the folders and ends Bun.
 * @param testLines - The test file's lines.
 * @param options.testTitles - The cited test's describes and title.
 * @param options.preloadText - A test preload that the folder's `bunfig.toml` names, which runs before the bootstrap.
 * @returns The verdict of the run's own report check, and what the run reads at the hold about the test's own timeout.
 */
async function bunTestResult(
  context: TestContext,
  testLines: string,
  {
    testTitles = ['cited'],
    preloadText,
  }: { testTitles?: string[]; preloadText?: string } = {},
): Promise<[verdict: string, ownTimeout: unknown]> {
  const root = await createTempRepo(context, 'codebook-bun-own-timeout-')
  if (preloadText !== undefined) {
    await writeRepoFile(root, 'setup.ts', preloadText)
    await writeRepoFile(
      root,
      'bunfig.toml',
      '[test]\npreload = ["./setup.ts"]\n',
    )
  }
  const testText = [
    "import { beforeEach, describe, it, jest, setDefaultTimeout, test } from 'bun:test'",
    'void [beforeEach, describe, it, jest, setDefaultTimeout, test]',
    'const slow = async () => { await Bun.sleep(150) }',
    testLines,
    '',
  ].join('\n')
  await writeRepoFile(root, 'package.json', '{"name":"own"}\n')
  await writeRepoFile(root, 'own.test.ts', testText)
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: { bookId: 'own', revision: 1, nodeId: 'own', anchorIndex: 0 },
    testFile: 'own.test.ts',
    testHash: sha256(testText),
    testTitles,
    source: {
      path: 'own.test.ts',
      hash: sha256(testText),
      line: 1,
      column: 1,
    },
    inspections: [{ path: 'slow', mode: 'type', required: true }],
  }
  const launch = await prepareBunTestLaunch(
    root,
    configuration,
    await planBunTestExecution({ root, testFile: join(root, 'own.test.ts') }),
  )
  const owned = await launchNodeTest(launch, process.execPath, () => undefined)
  context.after(() => owned.close().catch(() => undefined))
  const signal = AbortSignal.timeout(NODE_STEP_TIMEOUT_MS)
  const cdp = await Cdp.connect(
    await owned.inspectorEndpoint(signal),
    () => undefined,
  )
  context.after(() => cdp.close())
  const evaluate = async (expression: string): Promise<unknown> =>
    (await cdp.request('Runtime.evaluate', { expression, returnByValue: true }))
      .result.value
  await cdp.request('Runtime.runIfWaitingForDebugger', undefined)
  await waitUntil(
    async () =>
      (await evaluate(bunTestHoldReachedExpression(launch.holdToken))) === true,
    'the Bun test hold',
    NODE_STEP_TIMEOUT_MS,
  )
  const ownTimeout = await evaluate(
    bunTestOwnTimeoutExpression(launch.holdToken, testTitles),
  )
  // A test that ends at once can close the connection before the answer comes; the verdict proves the release.
  await evaluate(bunTestHoldReleaseExpression(launch.holdToken)).catch(
    () => undefined,
  )
  const { output } = await owned.result(signal)
  const verdict = await verifyBunTestResult({
    reportFile: launch.report.file,
    testFile: launch.testFile,
    testTitles,
    citedFile: 'own.test.ts',
    workingFolder: launch.workingFolder,
    output,
  })
  return [verdict, ownTimeout]
}

// Protects from: Bun ends a plain test by its own timeout while the learner reads at a stop, or a form whose outcome hangs on Bun's timeout ends otherwise than under Bun alone.
test(
  'a plain Bun test runs on past its own timeout, every other form ends as under Bun alone, and the run learns which it was',
  { timeout: NODE_CASE_TIMEOUT_MS * 2 },
  async (context) => {
    const off = ['passed', { offMs: 40 }]
    const kept = ['failed', { countsPauses: true }]
    const cases = {
      "test('cited', slow, 40)": off,
      "it('cited', slow, { timeout: 40, retry: 0 })": off,
      "test('cited', { timeout: 40 }, slow)": off,
      "setDefaultTimeout(40)\ntest('cited', slow)": off,
      "setDefaultTimeout(40)\ntest('cited', slow, undefined)": off,
      "setDefaultTimeout(40)\ntest('cited', undefined, slow)": off,
      // Bun reads no fourth argument.
      "test('cited', slow, undefined, { timeout: 40 })": ['passed', null],
      "jest.setTimeout(40)\ntest('cited', slow)": off,
      "test('cited', slow)": ['passed', null],
      "test('cited', slow)\ntest('another', slow, 40)": ['passed', null],
      "beforeEach(slow, 40)\ntest('cited', () => {})": ['failed', null],
      "test('cited', (done) => { setTimeout(done, 150) }, 40)": kept,
      "test.failing('cited', slow, 40)": kept,
      "test.each([[1]])('cited', slow, 40)": kept,
      "setDefaultTimeout(40)\ntest.each([[1]])('cited', slow)": kept,
    }
    const seen: Record<string, unknown> = {}

    // Act
    for (const testLines of Object.keys(cases))
      seen[testLines] = await bunTestResult(context, testLines)

    // Assert
    assert.deepEqual(seen, cases)
  },
)

// Protects from: the timeout of another test of the file is told as the cited one's, or a table's test, whose title Bun fills in, is told nothing.
test(
  "the run learns of the cited Bun test's own timeout by the whole path of its titles, a table's included, and says that pauses count where the titles name no single answer",
  { timeout: NODE_CASE_TIMEOUT_MS * 2 },
  async (context) => {
    const cases: Array<[lines: string, titles: string[], ownTimeout: unknown]> =
      [
        [
          "describe('A', () => { test('cited', slow, 30) })\ndescribe('B', () => { test('cited', slow, 60) })",
          ['B', 'cited'],
          { offMs: 60 },
        ],
        [
          "describe('A', () => { test('cited', slow, 30) })\ndescribe('B', () => { test.each(['cited'])('%s', () => {}, 5_000) })",
          ['B', 'cited'],
          { countsPauses: true },
        ],
        [
          "describe('A', () => { test('cited', slow, 30) })\ndescribe.each([['B', 1]])('$0 of %s', (name) => { describe('inner', async () => { await null; test('cited', slow) }) })",
          ['$0 of B', 'inner', 'cited'],
          null,
        ],
        [
          "test('cited', slow, 30)\ntest.each(['other'])('%s', () => {})",
          ['cited'],
          { countsPauses: true },
        ],
        [
          "test('cited', slow, 30)\ntest.each(['other'])('the %s', () => {})",
          ['cited'],
          { offMs: 30 },
        ],
      ]
    const seen: unknown[] = []

    // Act
    for (const [lines, testTitles] of cases)
      seen.push(await bunTestResult(context, lines, { testTitles }))

    // Assert
    assert.deepEqual(
      seen,
      cases.map(([, , ownTimeout]) => ['passed', ownTimeout]),
    )
  },
)

// Protects from: a Bun test runs once instead of as often as its file says, because Codebook read only a part of its options.
test(
  'a Bun test whose timeout is off keeps what its options object inherits and hides',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Act
    const result = await bunTestResult(
      context,
      [
        "const hidden = Object.defineProperty({}, 'repeats', { value: 1 })",
        'const options = Object.assign(Object.create(hidden), { timeout: 40 })',
        'let runs = 0',
        "test('cited', async () => { await slow(); runs += 1; if (runs === 2) throw new Error('ran again') }, options)",
      ].join('\n'),
    )

    // Assert
    assert.deepEqual(result, ['failed', { offMs: 40 }])
  },
)

// Protects from: a preload that kept Bun's own test function loses the file's default timeout, so a test that is too slow passes, or the run does not say that pauses count.
test(
  "a Bun test whose preload could hold Bun's own functions keeps every timeout, and the run learns why",
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Act
    const result = await bunTestResult(
      context,
      "setDefaultTimeout(40)\nglobalThis.keptTest('cited', slow)",
      {
        preloadText:
          "const { test } = require('bun:test')\nObject.assign(globalThis, { keptTest: test })\n",
      },
    )

    // Assert
    assert.deepEqual(result, [
      'failed',
      'a module loaded before the bootstrap names bun:test',
    ])
  },
)
