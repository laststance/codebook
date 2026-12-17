import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { BUN_TEST_BOOTSTRAP } from '../bunTestBootstrapPath'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import {
  BUN_TEST_HOLD_TOKEN_VARIABLE,
  bunTestHoldGlobalName,
  bunTestHoldReachedExpression,
  bunTestHoldReleaseExpression,
} from '../runtimeSupport/bunTestHold'
import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { buildNodeTestEnvironment } from '../utils/buildNodeTestEnvironment'
import { launchNodeTest } from '../utils/launchNodeTest'
import { planBunTestExecution } from '../utils/planBunTestExecution'
import { prepareBunTestLaunch } from '../utils/prepareBunTestLaunch'
import { readNodeInspectorEndpoint } from '../utils/readNodeInspectorEndpoint'
import { requireBunTestRuntime } from '../utils/requireBunTestRuntime'
import { verifyBunTestResult } from '../utils/verifyBunTestResult'

import { endProcessesAfter } from './utils/endProcessesAfter'
import { removeTestFolder } from './utils/removeTestFolder'

/** How long one real Bun case may take before the test fails, a slow runner's cold Bun start included. */
const BUN_CASE_TIMEOUT_MS = 60_000

/** How long a wait on the real Bun (its inspector announcement, the hold, its exit) may take. */
const BUN_STEP_TIMEOUT_MS = 20_000

/** The fixture test file: one test that forks a helper, starts a global `Worker`, and prints what it and the helper find of the hold token, whether its own process has an inspector open, and the Worker's reply. */
const CHILDREN_TEST_TEXT = [
  "import { test } from 'bun:test'",
  "import { fork } from 'node:child_process'",
  "import { join } from 'node:path'",
  '',
  "test('starts a helper process and a worker', async () => {",
  "  const helper = fork(join(import.meta.dir, 'helper.ts'))",
  '  const helperSees = await new Promise((resolve) => {',
  "    helper.once('message', resolve)",
  "    helper.send('go')",
  '  })',
  "  const worker = new Worker(join(import.meta.dir, 'worker.ts'))",
  '  const workerReply = await new Promise((resolve) => {',
  '    worker.onmessage = (event) => resolve(event.data)',
  '  })',
  '  worker.terminate()',
  "  const testSees = process.env.CODEBOOK_BUN_TEST_HOLD ?? 'no hold token'",
  "  const testInspector = (await import('node:inspector')).url() ? 'open' : 'none'",
  '  console.log(`observed ${JSON.stringify({ testSees, testInspector, helperSees, workerReply })}`)',
  '})',
  '',
].join('\n')

/** The forked helper: answers the test's message with what it finds of the hold token and whether it has an inspector open, then exits. */
const HELPER_TEXT = [
  "import { url } from 'node:inspector'",
  '',
  "process.on('message', () => {",
  '  process.send?.({',
  "    token: process.env.CODEBOOK_BUN_TEST_HOLD ?? 'no hold token',",
  "    inspector: url() ? 'open' : 'none',",
  '  })',
  '  process.exit(0)',
  '})',
  '',
].join('\n')

/** The Worker: answers once, at start, with whether it has an inspector open. */
const WORKER_TEXT = [
  "import { url } from 'node:inspector'",
  '',
  "postMessage({ reply: 'worker-reply', inspector: url() ? 'open' : 'none' })",
  '',
].join('\n')

/** The fixture test file beside a `bunfig.toml` test preload: its `beforeEach`, its `afterEach` and its one test each print the cited test's window, through the printer the preload installs. */
const PRELOADED_ORDER_TEST_TEXT = [
  "import { afterEach, beforeEach, test } from 'bun:test'",
  '',
  "const printWindow = (place: string): void => Reflect.get(globalThis, 'printWindow')(place)",
  "beforeEach(() => printWindow('file beforeEach'))",
  "afterEach(() => printWindow('file afterEach'))",
  "test('prints the window', () => printWindow('test body'))",
  '',
].join('\n')

/**
 * The text of a learner's `bunfig.toml` test preload that prints the cited test's window as the test bootstrap keeps it, in its own global `beforeEach` and `afterEach`, and installs that printer for the test file. It reads `bun:test` under a computed name: a preload that names `bun:test`, or uses its functions as globals, could keep Bun's own functions, and the bootstrap then keeps no window (bunTestOutsideWork.test.ts), so only a name the bootstrap's look at earlier modules cannot see leaves a window beside the preload's hooks, whose order this test guards.
 * @param holdName - The global the run's hold lives under ({@link bunTestHoldGlobalName}).
 * @returns The preload's text.
 */
function windowPrintingPreloadText(holdName: string): string {
  return [
    "const { afterEach, beforeEach } = process.getBuiltinModule(['bun', 'test'].join(':'))",
    '',
    `const holdName = ${JSON.stringify(holdName)}`,
    'function printWindow(place: string): void {',
    '  console.log(`window at ${place}: ${JSON.stringify(Reflect.get(globalThis, holdName)?.testWindow ?? null)}`)',
    '}',
    "Reflect.set(globalThis, 'printWindow', printWindow)",
    "beforeEach(() => printWindow('preload beforeEach'))",
    "afterEach(() => printWindow('preload afterEach'))",
    '',
  ].join('\n')
}

/** The fixture test file: one test that passes, whose `afterEach` hook then fails; an `afterAll` hook of the file prints the cited test's window as the run reads it at a pause there. */
const FAILING_AFTER_EACH_TEST_TEXT = [
  "import { afterAll, afterEach, expect, test } from 'bun:test'",
  '',
  'const holdName = Object.getOwnPropertyNames(globalThis).find((name) =>',
  "  name.startsWith('__codebookBunTestHold_'),",
  ')',
  'const printWindow = (place: string): void => {',
  "  const hold = Reflect.get(globalThis, holdName ?? '')",
  '  console.log(`window at ${place}: ${JSON.stringify(hold?.testWindow?.read() ?? null)}`)',
  '}',
  'afterEach(() => {',
  "  throw new Error('the hook fails')",
  '})',
  "afterAll(() => printWindow('file afterAll'))",
  "test('passes, and its afterEach hook fails', () => {",
  '  expect(1).toBe(1)',
  '})',
  '',
].join('\n')

/** The fixture test file: one test that fails in its first attempt and passes in its second, which its `retry` option runs; an `afterAll` hook of the file runs after both. */
const RETRIED_TEST_TEXT = [
  "import { afterAll, expect, test } from 'bun:test'",
  '',
  'let attempts = 0',
  'afterAll(() => console.log(`file afterAll after ${attempts} attempts`))',
  '',
  'test(',
  "  'passes in its second attempt',",
  '  () => {',
  '    attempts += 1',
  '    expect(attempts).toBe(2)',
  '  },',
  '  { retry: 1 },',
  ')',
  '',
].join('\n')

/**
 * Evaluates one of the hold's expressions in the test process, as the run does through the debugger's connection.
 * @param inspector - The connection.
 * @param expression - The hold expression.
 * @returns The value it evaluated to.
 */
async function evaluate(inspector: Cdp, expression: string): Promise<unknown> {
  const answer = await inspector.request('Runtime.evaluate', {
    expression,
    returnByValue: true,
  })
  return answer.result.value
}

/**
 * Sends the hold's release of a Bun test that then runs to its end without waiting for the release's answer, which the test's exit can beat.
 *
 * Why it exists: once released, Bun runs the test to its end and exits, and under load the exit can come before its inspector sends the release's answer; the connection then closes with the request still pending (`CDP disconnected`, 13 of 48 stress runs at concurrency 12, Cycle 0156 final-range pass). The owned test's result, which every caller awaits next, shows that the release took effect: a held test never exits, so that wait fails at its bound.
 * Called by the tests of this file that release the hold and await the owned test's result next.
 * @param request - The release, already sent.
 * @example letTestRunToItsEnd(evaluate(connected, bunTestHoldReleaseExpression(launch.holdToken)))
 */
function letTestRunToItsEnd(request: Promise<unknown>): void {
  // The answer may never come; the result wait that follows decides.
  request.catch(() => undefined)
}

// protects=the test bootstrap leaves a Bun program that is no `bun test` run to run on: there Bun offers `bun:test` but refuses its hooks with a throw ("Cannot use beforeAll() outside of the test runner.", Bun 1.4.5 and 1.4.4), so the bootstrap holds nothing and installs no hold, and the program runs to its end once the debugger released the inspector's wait; fails_when=the refusal escapes the preload (Bun then ends the process with exit 1 before the program runs), or the bootstrap installs a hold that no test will reach; no_claim=that a Codebook launch preloads the test bootstrap outside `bun test` (the launch always runs `bun test`), and the hold of a real `bun test` (the launch's real-Bun tests release it)
test(
  'a Bun program run outside bun test with the test bootstrap preloaded runs to its end once released, and nothing is held',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-bun-run-bootstrap-')),
    )
    t.after(() => removeTestFolder(root))
    const token = randomUUID().replaceAll('-', '')
    await writeFile(
      join(root, 'package.json'),
      '{ "name": "bun-run-fixture", "private": true }\n',
    )
    await writeFile(
      join(root, 'program.ts'),
      `process.stdout.write(\`program ran; hold installed: \${Object.hasOwn(globalThis, ${JSON.stringify(bunTestHoldGlobalName(token))})}\\n\`)\n`,
    )
    const bun = await requireBunTestRuntime()
    let inspector: Cdp | undefined
    t.after(() => inspector?.close())
    const program = spawn(
      bun.executable,
      ['run', '--no-install', '--preload', BUN_TEST_BOOTSTRAP, './program.ts'],
      {
        cwd: root,
        detached: true,
        env: {
          ...buildNodeTestEnvironment(),
          [BUN_TEST_HOLD_TOKEN_VARIABLE]: token,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const pids = program.pid === undefined ? [] : [program.pid]
    endProcessesAfter(t, () => pids, { group: true, held: () => pids })
    let stdout = '',
      stderr = ''
    program.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    program.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    let exit: { exitCode: number | null; signal: string | null } | undefined
    program.once('close', (exitCode, signal) => (exit = { exitCode, signal }))

    // Act
    const endpoint = await waitUntil(
      () => readNodeInspectorEndpoint(stderr),
      'the inspector announcement',
      BUN_STEP_TIMEOUT_MS,
    )
    inspector = await Cdp.connect(endpoint, () => undefined)
    // Without a test hold, program.ts runs one line and exits right after release, which can close the inspector before its reply arrives.
    letTestRunToItsEnd(
      inspector.request('Runtime.runIfWaitingForDebugger', undefined),
    )
    const ended = await waitUntil(
      () => exit,
      'the program exit',
      BUN_STEP_TIMEOUT_MS,
    )

    // Assert
    assert.deepEqual(
      ended,
      { exitCode: 0, signal: null },
      `Bun's stderr: ${stderr}`,
    )
    assert.equal(stdout, 'program ran; hold installed: false\n')
  },
)

// protects=a bun:test test that starts a helper with `fork()` and a global `Worker` runs to its end once released from the hold: only the launched process opens an inspector, since no child and no Worker runs the bootstrap (none waits for a debugger nobody answers), and neither the test's code nor the forked helper finds the hold token in its environment; fails_when=a forked helper or a Worker runs the bootstrap (it reports an open inspector, or the test never ends), or the bootstrap leaves the token in `process.env`; why_changed=FX2 of Cycle 0156 /gstack-ship pass 1: the launch leaves the inspector's announcements out of the output, so each process reports its own inspector instead of the output's count of announced endpoints; seam=none; no_claim=what a Worker's `process.env` or a `Bun.spawn` child without `env` holds (Bun hands them the environment it started with, which still names the token on Bun 1.4.5), and the run's own handshake (the run's tests cover it)
test(
  'a bun:test test that forks a helper and starts a Worker passes once released, with one inspector and no hold token in its environment',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-bun-test-children-')),
    )
    t.after(() => removeTestFolder(root))
    await mkdir(join(root, 'test'))
    await writeFile(
      join(root, 'package.json'),
      '{ "name": "bun-children-fixture", "private": true }\n',
    )
    await writeFile(join(root, 'test', 'children.test.ts'), CHILDREN_TEST_TEXT)
    await writeFile(join(root, 'test', 'helper.ts'), HELPER_TEXT)
    await writeFile(join(root, 'test', 'worker.ts'), WORKER_TEXT)
    const configuration: NodeTestConfiguration = {
      version: 1,
      adapter: 'bun-test',
      book: {
        bookId: 'children',
        revision: 1,
        nodeId: 'children',
        anchorIndex: 0,
      },
      testFile: 'test/children.test.ts',
      testHash: sha256(CHILDREN_TEST_TEXT),
      testTitles: ['starts a helper process and a worker'],
      source: {
        path: 'test/children.test.ts',
        hash: sha256(CHILDREN_TEST_TEXT),
        line: 6,
        column: 1,
      },
      inspections: [{ path: 'helper', mode: 'value', required: true }],
    }
    const plan = await planBunTestExecution({
      root,
      testFile: join(root, configuration.testFile),
    })
    const launch = await prepareBunTestLaunch(root, configuration, plan)
    const owned = await launchNodeTest(
      launch,
      process.execPath,
      () => undefined,
    )
    let inspector: Cdp | undefined
    t.after(async () => {
      inspector?.close()
      await owned.close().catch(() => undefined)
      await removeTestFolder(launch.report.directory)
    })

    // Act
    const endpoint = await owned.inspectorEndpoint(
      AbortSignal.timeout(BUN_STEP_TIMEOUT_MS),
    )
    const connected = await Cdp.connect(endpoint, () => undefined)
    inspector = connected
    await connected.request('Runtime.runIfWaitingForDebugger', undefined)
    await waitUntil(
      async () =>
        (await evaluate(
          connected,
          bunTestHoldReachedExpression(launch.holdToken),
        )) === true,
      'the Bun test hold',
      BUN_STEP_TIMEOUT_MS,
    )
    letTestRunToItsEnd(
      evaluate(connected, bunTestHoldReleaseExpression(launch.holdToken)),
    )
    const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))
    const verdict = await verifyBunTestResult({
      reportFile: launch.report.file,
      workingFolder: launch.workingFolder,
      testFile: launch.testFile,
      citedFile: configuration.testFile,
      testTitles: launch.testTitles,
      output: result.output,
    })
    const observed: unknown = JSON.parse(
      /^observed (.+)$/m.exec(result.output)?.[1] ?? 'null',
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal },
      { exitCode: 0, signal: null },
    )
    assert.equal(verdict, 'passed')
    // The launch leaves the inspector's announcements out of the output, so each process reports whether it has an inspector open itself.
    assert.deepEqual(observed, {
      testSees: 'no hold token',
      testInspector: 'open',
      helperSees: { token: 'no hold token', inspector: 'none' },
      workerReply: { reply: 'worker-reply', inspector: 'none' },
    })
  },
)

// Value: protects=p3/adversarial-native#1 at its source: under a real `bun test` the test bootstrap counts every attempt of the cited test that its `retry` option runs, and its afterAll, which Bun runs after the test file's own afterAll, writes that count into the file the run's release named, while Bun's report shows one passing test case; fails_when=the bootstrap writes no count (the run then cannot tell a retried test's stops from its last attempt's), writes it before the last attempt or the file's afterAll ran, or counts the attempts as one; why_new=the bootstrap kept the count only for reads at pauses; seam=none; no_claim=what the run does with the count (the run's harness tests), and `repeats` (the Cycle 0156 probe: each repetition enters the test once more, Bun 1.4.5)
test(
  'a bun:test test that its retry option runs again leaves its attempt count in the file the release named once its hooks ended',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-bun-test-retried-')),
    )
    t.after(() => removeTestFolder(root))
    await mkdir(join(root, 'test'))
    await writeFile(
      join(root, 'package.json'),
      '{ "name": "bun-retried-fixture", "private": true }\n',
    )
    await writeFile(join(root, 'test', 'retried.test.ts'), RETRIED_TEST_TEXT)
    const configuration: NodeTestConfiguration = {
      version: 1,
      adapter: 'bun-test',
      book: {
        bookId: 'retried',
        revision: 1,
        nodeId: 'retried',
        anchorIndex: 0,
      },
      testFile: 'test/retried.test.ts',
      testHash: sha256(RETRIED_TEST_TEXT),
      testTitles: ['passes in its second attempt'],
      source: {
        path: 'test/retried.test.ts',
        hash: sha256(RETRIED_TEST_TEXT),
        line: 9,
        column: 5,
      },
      inspections: [{ path: 'attempts', mode: 'value', required: true }],
    }
    const plan = await planBunTestExecution({
      root,
      testFile: join(root, configuration.testFile),
    })
    const launch = await prepareBunTestLaunch(root, configuration, plan)
    const entriesFile = join(launch.report.directory, 'tests-entered')
    const owned = await launchNodeTest(
      launch,
      process.execPath,
      () => undefined,
    )
    let inspector: Cdp | undefined
    t.after(async () => {
      inspector?.close()
      await owned.close().catch(() => undefined)
      await removeTestFolder(launch.report.directory)
    })

    // Act
    const endpoint = await owned.inspectorEndpoint(
      AbortSignal.timeout(BUN_STEP_TIMEOUT_MS),
    )
    const connected = await Cdp.connect(endpoint, () => undefined)
    inspector = connected
    await connected.request('Runtime.runIfWaitingForDebugger', undefined)
    await waitUntil(
      async () =>
        (await evaluate(
          connected,
          bunTestHoldReachedExpression(launch.holdToken),
        )) === true,
      'the Bun test hold',
      BUN_STEP_TIMEOUT_MS,
    )
    letTestRunToItsEnd(
      evaluate(
        connected,
        bunTestHoldReleaseExpression(launch.holdToken, entriesFile),
      ),
    )
    const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))
    const verdict = await verifyBunTestResult({
      reportFile: launch.report.file,
      workingFolder: launch.workingFolder,
      testFile: launch.testFile,
      citedFile: configuration.testFile,
      testTitles: launch.testTitles,
      output: result.output,
    })
    const written = await readFile(entriesFile, 'utf8').catch(
      () => 'no count written',
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal },
      { exitCode: 0, signal: null },
    )
    assert.equal(verdict, 'passed')
    assert.match(result.output, /file afterAll after 2 attempts/)
    assert.equal(written, '2')
  },
)

// Value: protects=a window that a failing afterEach hook left open is never vouched for on a real bun test (OCR delegate 1, finding 6; F1-C of /gstack-ship pass 1): Bun skips the preload's afterEach, and the test's onTestFinished callbacks, after the file's own afterEach threw, so the guard that the bootstrap registered before the file's afterAll closes the window: the window that a pause in that afterAll reads, and that a Save at such a pause keeps, is outside the cited test, and the bootstrap writes no count, from which the run attributes no stop to the test once the tests ended; fails_when=the file's afterAll still reads inside the cited test (a run saved at a pause there, before Bun's report is read, keeps the hook's values citable as the test's), or anything stands at the count's path (the count written although the window stayed open past the test, or a folder there, which lstat finds where a failed read of the file counted as no count written); why_changed=F1-C: the window read inside the cited test in that afterAll; why_changed=final-range CodeRabbit CLI item 6: the count's absence is asserted with lstat and ENOENT, so no entry at that path, a folder included, passes for a missing count; seam=none; no_claim=the run's Save at such a pause and its sentence (ownedNodeTestRunBun.test.ts).
test(
  'a bun:test test whose afterEach hook fails reads outside the cited test in the file’s afterAll and leaves no attempt count in the file the release named',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-bun-test-open-window-')),
    )
    t.after(() => removeTestFolder(root))
    await mkdir(join(root, 'test'))
    await writeFile(
      join(root, 'package.json'),
      '{ "name": "bun-open-window-fixture", "private": true }\n',
    )
    await writeFile(
      join(root, 'test', 'open.test.ts'),
      FAILING_AFTER_EACH_TEST_TEXT,
    )
    const configuration: NodeTestConfiguration = {
      version: 1,
      adapter: 'bun-test',
      book: {
        bookId: 'open',
        revision: 1,
        nodeId: 'open',
        anchorIndex: 0,
      },
      testFile: 'test/open.test.ts',
      testHash: sha256(FAILING_AFTER_EACH_TEST_TEXT),
      testTitles: ['passes, and its afterEach hook fails'],
      source: {
        path: 'test/open.test.ts',
        hash: sha256(FAILING_AFTER_EACH_TEST_TEXT),
        line: 9,
        column: 5,
      },
      inspections: [{ path: 'attempts', mode: 'value', required: true }],
    }
    const plan = await planBunTestExecution({
      root,
      testFile: join(root, configuration.testFile),
    })
    const launch = await prepareBunTestLaunch(root, configuration, plan)
    const entriesFile = join(launch.report.directory, 'tests-entered')
    const owned = await launchNodeTest(
      launch,
      process.execPath,
      () => undefined,
    )
    let inspector: Cdp | undefined
    t.after(async () => {
      inspector?.close()
      await owned.close().catch(() => undefined)
      await removeTestFolder(launch.report.directory)
    })

    // Act
    const endpoint = await owned.inspectorEndpoint(
      AbortSignal.timeout(BUN_STEP_TIMEOUT_MS),
    )
    const connected = await Cdp.connect(endpoint, () => undefined)
    inspector = connected
    await connected.request('Runtime.runIfWaitingForDebugger', undefined)
    await waitUntil(
      async () =>
        (await evaluate(
          connected,
          bunTestHoldReachedExpression(launch.holdToken),
        )) === true,
      'the Bun test hold',
      BUN_STEP_TIMEOUT_MS,
    )
    letTestRunToItsEnd(
      evaluate(
        connected,
        bunTestHoldReleaseExpression(launch.holdToken, entriesFile),
      ),
    )
    const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal },
      { exitCode: 1, signal: null },
    )
    assert.match(
      result.output,
      /window at file afterAll: \{"insideTest":false,"testsEntered":1\}/,
    )
    await assert.rejects(lstat(entriesFile), { code: 'ENOENT' })
  },
)

// Value: protects=p3/red-team#2's rule as a real `bun test` runs it: a working folder's bunfig.toml test preload loads before the test bootstrap, so its own global beforeEach runs before the bootstrap opens the cited test's window and its afterEach inside it, while the test file's beforeEach, the test body and the file's afterEach run inside, which the help, the README and the early-exit sentence state; fails_when=Bun runs the hooks in another order, so the places those texts name as outside the cited test are no longer the outside places; why_new=no test ran the bootstrap beside a bunfig.toml test preload (a guard of Bun's order, green on the reviewed head, not a red test: the texts' tests are the red ones); why_changed=F1-E (/gstack-ship pass 1): the preload reads bun:test with require, since one that imports it with an import declaration hands the test file Bun's own functions, and the bootstrap then keeps no window (bunTestOutsideWork.test.ts); why_changed=A3 (/gstack-ship pass 2): a preload that names bun:test now leaves no window too, so the preload reads it under a computed name; seam=none; no_claim=a declared stop in such a hook (the run's harness tests resume a pause outside the window), and Bun releases other than 1.4.5
test(
  'a bunfig.toml test preload’s beforeEach runs before the cited test’s window opens and its afterEach inside it',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-bun-test-preloaded-')),
    )
    t.after(() => removeTestFolder(root))
    await mkdir(join(root, 'test'))
    await writeFile(
      join(root, 'package.json'),
      '{ "name": "bun-preloaded-fixture", "private": true }\n',
    )
    await writeFile(
      join(root, 'bunfig.toml'),
      '[test]\npreload = ["./learner-preload.ts"]\n',
    )
    await writeFile(
      join(root, 'test', 'order.test.ts'),
      PRELOADED_ORDER_TEST_TEXT,
    )
    const configuration: NodeTestConfiguration = {
      version: 1,
      adapter: 'bun-test',
      book: { bookId: 'order', revision: 1, nodeId: 'order', anchorIndex: 0 },
      testFile: 'test/order.test.ts',
      testHash: sha256(PRELOADED_ORDER_TEST_TEXT),
      testTitles: ['prints the window'],
      source: {
        path: 'test/order.test.ts',
        hash: sha256(PRELOADED_ORDER_TEST_TEXT),
        line: 6,
        column: 33,
      },
      inspections: [{ path: 'printWindow', mode: 'value', required: true }],
    }
    const plan = await planBunTestExecution({
      root,
      testFile: join(root, configuration.testFile),
    })
    const launch = await prepareBunTestLaunch(root, configuration, plan)
    // The preload prints the run's own window, so it names the hold's global, made of the launch's token.
    await writeFile(
      join(root, 'learner-preload.ts'),
      windowPrintingPreloadText(bunTestHoldGlobalName(launch.holdToken)),
    )
    const owned = await launchNodeTest(
      launch,
      process.execPath,
      () => undefined,
    )
    let inspector: Cdp | undefined
    t.after(async () => {
      inspector?.close()
      await owned.close().catch(() => undefined)
      await removeTestFolder(launch.report.directory)
    })

    // Act
    const endpoint = await owned.inspectorEndpoint(
      AbortSignal.timeout(BUN_STEP_TIMEOUT_MS),
    )
    const connected = await Cdp.connect(endpoint, () => undefined)
    inspector = connected
    await connected.request('Runtime.runIfWaitingForDebugger', undefined)
    await waitUntil(
      async () =>
        (await evaluate(
          connected,
          bunTestHoldReachedExpression(launch.holdToken),
        )) === true,
      'the Bun test hold',
      BUN_STEP_TIMEOUT_MS,
    )
    letTestRunToItsEnd(
      evaluate(connected, bunTestHoldReleaseExpression(launch.holdToken)),
    )
    const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))
    const printed = result.output
      .split('\n')
      .filter((line) => line.startsWith('window at '))

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal },
      { exitCode: 0, signal: null },
      result.output,
    )
    assert.deepEqual(printed, [
      'window at preload beforeEach: {"insideTest":false,"testsEntered":0}',
      'window at file beforeEach: {"insideTest":true,"testsEntered":1}',
      'window at test body: {"insideTest":true,"testsEntered":1}',
      'window at file afterEach: {"insideTest":true,"testsEntered":1}',
      'window at preload afterEach: {"insideTest":true,"testsEntered":1}',
    ])
  },
)
