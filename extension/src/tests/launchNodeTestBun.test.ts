import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { Protocol } from 'devtools-protocol'

import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import {
  bunTestHoldReachedExpression,
  bunTestHoldReleaseExpression,
  bunTestWindowExpression,
} from '../runtimeSupport/bunTestHold'
import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { bunTestWindowOf } from '../utils/bunTestWindowOf'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'
import { launchNodeTest } from '../utils/launchNodeTest'
import { planBunTestExecution } from '../utils/planBunTestExecution'
import { prepareBunTestLaunch } from '../utils/prepareBunTestLaunch'
import { verifyBunTestResult } from '../utils/verifyBunTestResult'
import { verifyNodeTestInspectorOwnership } from '../utils/verifyNodeTestInspectorOwnership'

import { removeTestFolder } from './utils/removeTestFolder'

/** How long one real `bun test` case may take before the test fails, a slow runner's cold Bun start included. */
const BUN_TEST_CASE_TIMEOUT_MS = 60_000

/** How long a wait on the real Bun (its inspector announcement, the hold, a pause, its exit) may take. */
const BUN_STEP_TIMEOUT_MS = 20_000

/** The fixture library: a module-level value (line 1, which runs only while the module loads) and a function the test calls (lines 3 to 7). */
const LIBRARY_TEXT = [
  "export const loadedAt: string = 'module loaded'",
  '',
  'export function slugify(title: string, separator: string): string {',
  "  const words = title.toLowerCase().split(' ')",
  '  const joined = words.join(separator)',
  '  return joined',
  '}',
  '',
].join('\n')

/** The fixture test file: one passing and one failing test of the library, in one describe. */
const TEST_TEXT = [
  "import { describe, expect, test } from 'bun:test'",
  '',
  "import { slugify } from '../src/slug'",
  '',
  "describe('slug', () => {",
  "  test('joins lowercase words', () => {",
  "    expect(slugify('Hello Bun World', '-')).toBe('hello-bun-world')",
  '  })',
  "  test('keeps the separator it is given', () => {",
  "    expect(slugify('A B', '_')).toBe('a-b')",
  '  })',
  '})',
  '',
].join('\n')

/** A fixture test file whose one test starts a helper sharing Bun's stderr and leaves it running, then passes: Bun writes its report and exits long before the helper lets the pipe close. */
const HELPER_TEST_TEXT = [
  "import { spawn } from 'node:child_process'",
  "import { describe, expect, test } from 'bun:test'",
  '',
  "import { slugify } from '../src/slug'",
  '',
  "describe('slug', () => {",
  "  test('joins lowercase words beside a helper', () => {",
  "    const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'inherit'] })",
  '    helper.unref()',
  "    expect(slugify('Hello Bun World', '-')).toBe('hello-bun-world')",
  '  })',
  '})',
  '',
].join('\n')

/** A fixture test file whose one test passes without calling the library, while the file's afterAll hook calls it once the test has run. */
const AFTER_ALL_TEST_TEXT = [
  "import { afterAll, describe, expect, test } from 'bun:test'",
  '',
  "import { slugify } from '../src/slug'",
  '',
  "describe('slug', () => {",
  "  test('keeps an empty title empty', () => {",
  "    expect(''.trim()).toBe('')",
  '  })',
  '})',
  '',
  'afterAll(() => {',
  "  slugify('Clean Up After All', '+')",
  '})',
  '',
].join('\n')

/**
 * Writes the fixture repository (a package with the library in `src/slug.ts` and its `bun:test` test in `test/slug.test.ts`) and the node-test configuration of one cited test with one stop in the library; the folder is removed after the test.
 * @param t - The test.
 * @param testTitles - The cited test's title path.
 * @param stopLine - The library line the stop is declared on.
 * @param testText - The test file's text: {@link TEST_TEXT} unless a test names another.
 * @returns The repository's real root and the configuration.
 */
async function bunFixture(
  t: TestContext,
  testTitles: string[],
  stopLine: number,
  testText = TEST_TEXT,
): Promise<{ root: string; configuration: NodeTestConfiguration }> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-test-run-')),
  )
  t.after(() => removeTestFolder(root))
  await mkdir(join(root, 'src'))
  await mkdir(join(root, 'test'))
  await writeFile(
    join(root, 'package.json'),
    '{ "name": "bun-fixture", "private": true }\n',
  )
  await writeFile(join(root, 'src', 'slug.ts'), LIBRARY_TEXT)
  await writeFile(join(root, 'test', 'slug.test.ts'), testText)
  return {
    root,
    configuration: {
      version: 1,
      adapter: 'bun-test',
      book: { bookId: 'slug', revision: 1, nodeId: 'slugify', anchorIndex: 0 },
      testFile: 'test/slug.test.ts',
      testHash: sha256(testText),
      testTitles,
      source: {
        path: 'src/slug.ts',
        hash: sha256(LIBRARY_TEXT),
        line: stopLine,
        column: 1,
      },
      inspections: [
        { path: 'separator', mode: 'value', required: true },
        { path: 'words.length', mode: 'value', required: true },
      ],
    },
  }
}

/**
 * Starts the cited test as an `adapter: "bun-test"` run does, on the Bun the learner's lookup finds (the first `bun` on the PATH, else `~/.bun/bin/bun`) and with no external Node, with Codebook's compiled test bootstrap, and connects a raw inspector client in place of js-debug: the run's plan, its sealed command, its launch, its announcement and its ownership check are the product's.
 * The process group, the connection and the private report folder are released after the test; a close that fails fails the test, and the report folder is removed in any case.
 * @param t - The test.
 * @param root - The fixture repository.
 * @param configuration - The run's configuration.
 * @returns The launched test, the inspector connection, the sealed launch, the identity the ownership check read and every pause the inspector reported.
 */
async function startBunTest(
  t: TestContext,
  root: string,
  configuration: NodeTestConfiguration,
) {
  const plan = await planBunTestExecution({
    root,
    testFile: join(root, configuration.testFile),
  })
  const launch = await prepareBunTestLaunch(root, configuration, plan)
  // No external Node, as a bun-test run is given none: the Bun launch never reads the Node path.
  const owned = await launchNodeTest(launch, '', () => undefined)
  let inspector: Cdp | undefined
  // The release is part of the test: a process group the run's close cannot end fails it, and the private report folder is removed whatever the close did.
  t.after(async () => {
    inspector?.close()
    try {
      await owned.close()
    } finally {
      await removeTestFolder(launch.report.directory)
    }
  })
  const endpoint = await owned.inspectorEndpoint(
    AbortSignal.timeout(BUN_STEP_TIMEOUT_MS),
  )
  const connected = await Cdp.connect(endpoint, () => undefined)
  inspector = connected
  const pauses: Protocol.Debugger.PausedEvent[] = []
  connected.on('Debugger.paused', (event) => pauses.push(event))
  await connected.request('Debugger.enable', {})
  const identity = await verifyNodeTestInspectorOwnership(
    connected,
    launch.workingFolder,
    owned.processGroup!,
    AbortSignal.timeout(BUN_STEP_TIMEOUT_MS),
    () => undefined,
  )
  await connected.request('Runtime.runIfWaitingForDebugger', undefined)
  return { owned, inspector: connected, launch, identity, pauses }
}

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
 * Sends the request that lets a held or paused Bun test run to its end (the hold's release, or the last resume) without waiting for its answer, which the test's exit can beat.
 *
 * Why it exists: once nothing holds the test any longer, Bun runs it to its end and exits, and under load the exit can come before its inspector sends the request's answer; the connection then closes with the request still pending (`CDP disconnected`, 13 of 36 stress runs at concurrency 12, Cycle 0156 final-range pass). The owned test's result, which every caller awaits next, shows that the request took effect: a test still held or paused never exits, so that wait fails at its bound.
 * Called by each test of this file right before it awaits the owned test's result.
 * @param request - The request, already sent.
 * @example letTestRunToItsEnd(inspector.request('Debugger.resume', {}))
 */
function letTestRunToItsEnd(request: Promise<unknown>): void {
  // The answer may never come; the result wait that follows decides.
  request.catch(() => undefined)
}

/**
 * Waits until the test bootstrap's hold reports reached, as the run does before it arms its first stop.
 * @param inspector - The connection.
 * @param token - The run's hold token.
 */
async function holdReached(inspector: Cdp, token: string): Promise<void> {
  await waitUntil(
    async () =>
      (await evaluate(inspector, bunTestHoldReachedExpression(token))) === true,
    'the Bun test hold',
    BUN_STEP_TIMEOUT_MS,
  )
}

/**
 * Reads one declared value on a paused frame.
 * @param inspector - The connection.
 * @param frame - The paused top frame.
 * @param expression - The declared inspection's path.
 * @returns The value it reads.
 */
async function valueOn(
  inspector: Cdp,
  frame: Protocol.Debugger.CallFrame,
  expression: string,
): Promise<unknown> {
  const answer = await inspector.request('Debugger.evaluateOnCallFrame', {
    callFrameId: frame.callFrameId,
    expression,
    returnByValue: true,
  })
  return answer.result.value
}

// Value: protects=AC 3's live run of a bun:test test on a real Bun 1.4.5: the run's own plan, command and launch start `bun test` in the package's folder with Codebook's compiled test bootstrap, which announces its inspector, passes the ownership probe (pid, folder, process group) and holds the test until the debugger releases it; a stop armed during the hold pauses in the library code the test executes with the breakpoint's hit, the run's read of the cited test's window there answers that the test is running (one test entered), so the pause is still captured, two declared values read there, and the continued test's JUnit report reads passed; fails_when=the bootstrap is missing from dist, opens no inspector or does not hold, the hold cannot be released by the run's expression, a stop armed after the file loaded never pauses, the window reads closed or absent inside the test body (the run would then resume the cited test's own stop), the values differ, the process group survives, or the report is not read as passed; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice): the bootstrap now keeps the cited test's window, and the stop in the test body must still read inside it; seam=none; no_claim=js-debug's attach, source-map overrides and DAP breakpoints (the native check covers them), and the JUnit reader's own rules beyond this report
test(
  'a bun:test test held by the test bootstrap pauses at a stop armed in its library, reads two declared values and passes',
  { timeout: BUN_TEST_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { root, configuration } = await bunFixture(
      t,
      ['slug', 'joins lowercase words'],
      6,
    )
    const { owned, inspector, launch, identity, pauses } = await startBunTest(
      t,
      root,
      configuration,
    )

    // Act
    await holdReached(inspector, launch.holdToken)
    const breakpoint = await inspector.request('Debugger.setBreakpointByUrl', {
      url: join(root, 'src', 'slug.ts'),
      lineNumber: 5,
    })
    const released = await evaluate(
      inspector,
      bunTestHoldReleaseExpression(launch.holdToken),
    )
    const pause = await waitUntil(
      () => pauses[0],
      'the pause at the declared stop',
      BUN_STEP_TIMEOUT_MS,
    )
    const frame = pause.callFrames[0]!
    const testWindow = bunTestWindowOf(
      await evaluate(inspector, bunTestWindowExpression(launch.holdToken)),
    )
    const separator = await valueOn(inspector, frame, 'separator')
    const wordCount = await valueOn(inspector, frame, 'words.length')
    letTestRunToItsEnd(inspector.request('Debugger.resume', {}))
    const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))
    const verdict = await verifyBunTestResult({
      reportFile: launch.report.file,
      workingFolder: launch.workingFolder,
      testFile: launch.testFile,
      citedFile: configuration.testFile,
      testTitles: launch.testTitles,
      output: result.output,
    })
    await owned.close()

    // Assert
    assert.deepEqual(identity, {
      pid: owned.pid,
      processGroup: owned.processGroup,
      workspace: root,
    })
    assert.equal(released, true)
    assert.deepEqual(breakpoint.locations.length, 1)
    assert.deepEqual(pause.hitBreakpoints, [breakpoint.breakpointId])
    assert.equal(frame.functionName, 'slugify')
    assert.equal(frame.location.lineNumber, 5)
    assert.deepEqual(testWindow, { insideTest: true, testsEntered: 1 })
    assert.equal(separator, '-')
    assert.equal(wordCount, 3)
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal },
      { exitCode: 0, signal: null },
    )
    assert.equal(verdict, 'passed')
    assert.equal(isProcessGroupGone(owned.processGroup!), true)
  },
)

// protects=AC 3's "a test that fails is reported as failed, never as passed" on a real Bun 1.4.5: a bun:test test whose assertion fails, run by the run's own command and released from the hold, exits non-zero and its JUnit report reads failed; fails_when=the hold keeps the failing test from running, the anchored title pattern selects another test (the passing one beside it), or the report of a failing test reads passed; no_claim=how the run words the failed result to the learner (the run's own tests cover the result entry)
test(
  'a bun:test test whose assertion fails runs once released and its report reads failed',
  { timeout: BUN_TEST_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { root, configuration } = await bunFixture(
      t,
      ['slug', 'keeps the separator it is given'],
      6,
    )
    const { owned, inspector, launch } = await startBunTest(
      t,
      root,
      configuration,
    )

    // Act
    await holdReached(inspector, launch.holdToken)
    letTestRunToItsEnd(
      evaluate(inspector, bunTestHoldReleaseExpression(launch.holdToken)),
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

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal },
      { exitCode: 1, signal: null },
    )
    assert.equal(verdict, 'failed')
  },
)

// Value: protects=the test bootstrap's window on a real Bun 1.4.5, in the case behind the Cycle 0156 outside-voice finding: when only the test file's afterAll hook calls the library, after the cited test passed without reaching it, a stop armed during the hold pauses there with the hook's values, and the run's read of the cited test's window at that pause answers that no test is running (one test entered), so the run tells the hook's pause from the test's own although Bun's JUnit report confirms the one cited test passed; fails_when=the bootstrap keeps no window (the read answers null), never closes it after the test (the read answers inside at the hook), or Bun runs the file's afterAll before the preload's afterEach; why_new=no test let a hook reach a declared stop, so a hook's pause was captured as the cited test's observation; seam=none; no_claim=what the run does with the answer (the run's harness tests: it resumes the pause and ends naming why) and js-debug's channel for the read
test(
  'a stop that only the test file’s afterAll hook reaches pauses outside the cited test’s window, while Bun’s report reads the cited test passed',
  { timeout: BUN_TEST_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { root, configuration } = await bunFixture(
      t,
      ['slug', 'keeps an empty title empty'],
      6,
      AFTER_ALL_TEST_TEXT,
    )
    const { owned, inspector, launch, pauses } = await startBunTest(
      t,
      root,
      configuration,
    )

    // Act
    await holdReached(inspector, launch.holdToken)
    await inspector.request('Debugger.setBreakpointByUrl', {
      url: join(root, 'src', 'slug.ts'),
      lineNumber: 5,
    })
    await evaluate(inspector, bunTestHoldReleaseExpression(launch.holdToken))
    const pause = await waitUntil(
      () => pauses[0],
      'the pause in the afterAll hook',
      BUN_STEP_TIMEOUT_MS,
    )
    const separator = await valueOn(
      inspector,
      pause.callFrames[0]!,
      'separator',
    )
    const testWindow = bunTestWindowOf(
      await evaluate(inspector, bunTestWindowExpression(launch.holdToken)),
    )
    letTestRunToItsEnd(inspector.request('Debugger.resume', {}))
    const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))
    const verdict = await verifyBunTestResult({
      reportFile: launch.report.file,
      workingFolder: launch.workingFolder,
      testFile: launch.testFile,
      citedFile: configuration.testFile,
      testTitles: launch.testTitles,
      output: result.output,
    })

    // Assert
    assert.equal(separator, '+')
    assert.deepEqual(testWindow, { insideTest: false, testsEntered: 1 })
    assert.equal(pauses.length, 1)
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal },
      { exitCode: 0, signal: null },
    )
    assert.equal(verdict, 'passed')
  },
)

// protects=the Bun limit the help and the run's early-exit sentence name: on a real Bun 1.4.5 a stop on a line that runs only while the module loads (its top level) binds once the test file has loaded, yet never pauses, because the hold comes after the load; the test then runs to its end and passes; fails_when=the hold starts before the test file loaded (so top-level code would pause and the help's limit is wrong), or a top-level stop pauses the test; no_claim=the run's own wording of the unreached stop (the run's harness test covers it)
test(
  'a stop on a library line that runs only while the module loads binds after the hold but is never reached',
  { timeout: BUN_TEST_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { root, configuration } = await bunFixture(
      t,
      ['slug', 'joins lowercase words'],
      1,
    )
    const { owned, inspector, launch, pauses } = await startBunTest(
      t,
      root,
      configuration,
    )

    // Act
    await holdReached(inspector, launch.holdToken)
    const breakpoint = await inspector.request('Debugger.setBreakpointByUrl', {
      url: join(root, 'src', 'slug.ts'),
      lineNumber: 0,
    })
    letTestRunToItsEnd(
      evaluate(inspector, bunTestHoldReleaseExpression(launch.holdToken)),
    )
    // A paused test never exits, so its exit shows that no pause came.
    const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))

    // Assert
    assert.equal(breakpoint.locations.length, 1)
    assert.deepEqual(pauses, [])
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal },
      { exitCode: 0, signal: null },
    )
  },
)

// Value: protects=on a real Bun 1.4.5, a test that leaves a helper holding Bun's inherited stderr open gives its result at Bun's exit, within the launcher's own output bound, so its JUnit report is read then and reads passed, and the release still ends the helper with the test's process group; fails_when=the result waits for the output pipes to close (the child's close event), so it comes only at the run's deadline (cancelled here at the step budget) and the report that already shows the cited test is removed at the release without being read; why_new=Cycle 0156 /gstack-ship pass 1 (Codex structured P1): no fixture test left a process behind; seam=none; no_claim=js-debug's view of the exit (the native check), a helper that leaves the test's process group
test(
  'a bun:test test that leaves a helper holding its stderr gives its result and its report’s verdict promptly, and its release ends the helper',
  { timeout: BUN_TEST_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { root, configuration } = await bunFixture(
      t,
      ['slug', 'joins lowercase words beside a helper'],
      6,
      HELPER_TEST_TEXT,
    )
    const { owned, inspector, launch } = await startBunTest(
      t,
      root,
      configuration,
    )
    await holdReached(inspector, launch.holdToken)

    // Act
    letTestRunToItsEnd(
      evaluate(inspector, bunTestHoldReleaseExpression(launch.holdToken)),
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
    await owned.close()

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal },
      { exitCode: 0, signal: null },
    )
    assert.equal(verdict, 'passed')
    assert.equal(isProcessGroupGone(owned.processGroup!), true)
  },
)

// Value: protects=extension/src/runtimeSupport/bunTestHold.ts:release-folder-check (crf#07) on a real Bun 1.4.5: a release that names the folder the test process ran in once its hold was reached releases nothing once the process moved to another folder (process.chdir() in a timer of the loaded file), and answers that folder, so the count file it named is never written, while a release that names the folder the process runs in releases the tests, which pass; fails_when=the release frees the tests whatever folder the process runs in, so a test that a timer moved after the run's read at the hold runs with other relative paths than the run's manifest names; why_new=the release compared no folder before crf#07; seam=none; no_claim=js-debug's forwarding of the evaluation, or the run's refusal (the run's harness test in ownedNodeTestRunBun shows it)
test(
  'a release that names the folder a real Bun test ran in at its hold leaves the tests held once the process moved, and answers the folder it moved to',
  { timeout: BUN_TEST_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { root, configuration } = await bunFixture(
      t,
      ['slug', 'joins lowercase words'],
      6,
    )
    const { owned, inspector, launch, pauses } = await startBunTest(
      t,
      root,
      configuration,
    )
    await holdReached(inspector, launch.holdToken)
    const folderAtHold = String(await evaluate(inspector, 'process.cwd()'))
    // The released test pauses in the library, so its process is still there for every later step, also after a release that should have released nothing.
    await inspector.request('Debugger.setBreakpointByUrl', {
      url: join(root, 'src', 'slug.ts'),
      lineNumber: 5,
    })
    const countFileOfTheRefusedRelease = join(
      launch.report.directory,
      'tests-entered-of-the-refused-release',
    )
    const countFileOfTheRelease = join(
      launch.report.directory,
      'tests-entered-of-the-release',
    )
    // A timer the loaded file set moves the process into its test folder once the run read the folder at the hold.
    await evaluate(
      inspector,
      `process.chdir(${JSON.stringify(join(root, 'test'))})`,
    )

    // Act
    const refused = await evaluate(
      inspector,
      bunTestHoldReleaseExpression(
        launch.holdToken,
        countFileOfTheRefusedRelease,
        folderAtHold,
      ),
    )
    await evaluate(inspector, `process.chdir(${JSON.stringify(folderAtHold)})`)
    const released = await evaluate(
      inspector,
      bunTestHoldReleaseExpression(
        launch.holdToken,
        countFileOfTheRelease,
        folderAtHold,
      ),
    )
    await waitUntil(
      () => pauses[0],
      'the pause in the library',
      BUN_STEP_TIMEOUT_MS,
    )
    letTestRunToItsEnd(inspector.request('Debugger.resume', {}))
    const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))
    const counts = await Promise.all(
      [countFileOfTheRefusedRelease, countFileOfTheRelease].map((file) =>
        readFile(file, 'utf8').catch(() => 'never written'),
      ),
    )

    // Assert
    assert.equal(folderAtHold, root)
    assert.equal(refused, join(root, 'test'))
    assert.equal(released, true)
    assert.deepEqual(counts, ['never written', '1'])
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal },
      { exitCode: 0, signal: null },
    )
  },
)
