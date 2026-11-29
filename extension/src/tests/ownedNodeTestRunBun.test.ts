import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import * as constants from '../constants'
import { NODE_TEST_BUN_FAILED_RECOVERY, StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import type * as OwnedNodeTestRunModule from '../ownedNodeTestRun'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { describeNodeTestResult } from '../utils/describeNodeTestResult'
import { nodeTestResultKind } from '../utils/nodeTestResultKind'
import type { BunTestExecutionPlan } from '../utils/planBunTestExecution'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

/** The adapter's DAP id for Codebook's own breakpoint. */
const OWNED_BREAKPOINT_ID = 7
/** The run's hold token, as the sealed launch carries it. */
const HOLD_ID = '0f3c'.repeat(8)
/** The library the stop is declared in: `slugify`'s body, line 3 at column 3, below an import of the module it calls. */
const LIBRARY_TEXT =
  'import { lower } from "./lower"\nexport function slugify(title: string, separator: string): string {\n  const words = lower(title).split(" ")\n  return words.join(separator)\n}\n'
const STOP = {
  path: 'packages/app/src/slug.ts',
  hash: sha256(LIBRARY_TEXT),
  line: 3,
  column: 3,
}

/** What one harness run does: when its owned breakpoint verifies, whether the test reaches the hold, how the test goes on after the release, and what Bun's report says. */
type BunRunSteps = {
  /** The owned breakpoint verifies this long after it is armed; it never verifies without a value. */
  bindsAfterMs?: number
  /** The test never reaches the bootstrap's hold (its file still loads). */
  holdNeverReached?: boolean
  /** After the release the test process exits with this code instead of pausing at the stop. */
  exitsAfterRelease?: number
  /** The pause at the stop names no hit ids, as js-debug reports a Bun module's first pause. */
  pauseWithoutIds?: boolean
  /** The column the stop is declared at on line 3; the debugger binds and pauses at column 3 whatever is declared. */
  declaredColumn?: number
  /** The debugger verifies the breakpoint's line without naming a column, so only the line of its place is known. */
  bindsAtLineOnly?: boolean
  /** What Bun's report check throws, instead of answering the status. */
  reportProblem?: Error
  /** What Bun's report check answers. */
  reportStatus?: 'passed' | 'failed'
  /** The exit code the test process ends with after the final continuation; 0 unless named. */
  exitCodeAtEnd?: number
  /** Replaces the 45 s per-phase budget, so a deadline is reached quickly. */
  budgetMs?: number
}

/**
 * Drives one `adapter: "bun-test"` owned run through fake editor, debugger and process ports, recording the order of the hold, the arming and the release.
 * The fake test process holds in the bootstrap's `beforeAll` until the run evaluates the release expression through the bound session's CDP connection; then it pauses at the declared stop (or exits, as a step names).
 * @param t - The test; its end removes the folders.
 * @param steps - What the run's test does ({@link BunRunSteps}).
 * @returns The run and what the fakes observed.
 */
async function bunRunHarness(t: TestContext, steps: BunRunSteps = {}) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-owned-bun-run-')),
  )
  const reportDirectory = await mkdtemp(
    join(tmpdir(), 'codebook-owned-bun-report-'),
  )
  t.after(async () => {
    await removeTestFolder(directory)
    await removeTestFolder(reportDirectory)
  })
  const workingFolder = join(directory, 'packages', 'app')
  const sourceFile = join(workingFolder, 'src', 'slug.ts')
  await mkdir(join(workingFolder, 'src'), { recursive: true })
  await writeFile(sourceFile, LIBRARY_TEXT)
  const testTitles = ['slug', 'joins lowercase words']
  const source = { ...STOP, column: steps.declaredColumn ?? STOP.column }
  const launch = {
    runner: 'bun-test' as const,
    workspace: directory,
    workingFolder,
    execution: {
      runner: 'bun-test' as const,
      workingFolder: 'packages/app',
      workingFolderHasBunfig: false,
      bunExecutable: '/Users/learner/.bun/bin/bun',
      bunVersion: '1.4.5',
    },
    testFile: join(workingFolder, 'test', 'slug.test.ts'),
    testTitles,
    stops: [{ file: sourceFile, source, inspections: [] }],
    program: '/Users/learner/.bun/bin/bun',
    args: ['test'],
    report: {
      directory: reportDirectory,
      file: join(reportDirectory, 'bun-report.xml'),
    },
    holdToken: HOLD_ID,
  }
  /** The order of what the run did: `hold-asked` (a read of the hold before it was reached), `hold-reached`, `arm`, `bound`, `release`, `continue`, `close`, `stop-debugging`. */
  const calls: string[] = []
  const attachConfigurations: vscode.DebugConfiguration[] = []
  const boundDirectories: string[] = []
  const verifiedReports: unknown[] = []
  const snapshotInputs: Array<Record<string, unknown>> = []
  const inspectedImports: unknown[] = []
  let tracker: vscode.DebugAdapterTracker | undefined
  let trackerFactory: vscode.DebugAdapterTrackerFactory | undefined
  let terminate: ((session: vscode.DebugSession) => void) | undefined
  let exitCode: number | null = null
  let holdReached = false
  const stopped = (hitBreakpointIds?: number[]) =>
    tracker?.onDidSendMessage?.({
      type: 'event',
      event: 'stopped',
      body: {
        threadId: 1,
        reason: 'breakpoint',
        ...(hitBreakpointIds ? { hitBreakpointIds } : {}),
      },
    })
  const rootSession = {
    id: 'owned-bun-root-session',
    type: 'pwa-node',
    name: '',
    parentSession: undefined,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    customRequest: (): Promise<never> => new Promise(() => {}),
  }
  const session = {
    id: 'owned-bun-session',
    type: 'pwa-node',
    name: '',
    parentSession: rootSession,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    async customRequest(command: string): Promise<unknown> {
      if (command === 'continue') {
        calls.push('continue')
        // The final continuation lets the test finish.
        exitCode = steps.exitCodeAtEnd ?? 0
        return {}
      }
      if (command === 'stackTrace')
        return {
          stackFrames: [
            {
              id: 1,
              name: 'slugify',
              line: STOP.line,
              column: STOP.column,
              source: { path: sourceFile },
            },
          ],
        } satisfies DebugProtocol.StackTraceResponse['body']
      if (command === 'scopes')
        return {
          scopes: [
            {
              name: 'Closure (slugify)',
              variablesReference: 1,
              expensive: false,
            },
          ],
        } satisfies DebugProtocol.ScopesResponse['body']
      throw new Error(`Unexpected request ${command}`)
    },
  }
  /** The test runs on after the release: it pauses at the declared stop, or its process exits. */
  const runAfterRelease = (): void => {
    if (steps.exitsAfterRelease !== undefined) {
      exitCode = steps.exitsAfterRelease
      terminate?.(session as unknown as vscode.DebugSession)
      return
    }
    stopped(steps.pauseWithoutIds ? undefined : [OWNED_BREAKPOINT_ID])
  }
  /** Answers one `Runtime.evaluate` of the run as the test bootstrap's hold does. */
  const evaluateInTest = (expression: string): unknown => {
    if (expression.includes('.release()')) {
      calls.push('release')
      queueMicrotask(runAfterRelease)
      return true
    }
    // The hold is reached shortly after the attach, unless the test file never finishes loading.
    if (!holdReached && !steps.holdNeverReached && calls.includes('hold-asked'))
      holdReached = true
    if (!holdReached) {
      calls.push('hold-asked')
      return false
    }
    if (!calls.includes('hold-reached')) calls.push('hold-reached')
    return true
  }
  class Breakpoint {
    private boundAt?: { line: number; column?: number }
    constructor() {
      calls.push('arm')
      // The debugger verifies the breakpoint once the loaded script is mapped, unless it never does.
      if (steps.bindsAfterMs !== undefined)
        setTimeout(() => {
          calls.push('bound')
          this.boundAt = steps.bindsAtLineOnly
            ? { line: STOP.line }
            : { line: STOP.line, column: STOP.column }
        }, steps.bindsAfterMs)
    }
    async registered() {
      return { status: 'pending', breakpointId: OWNED_BREAKPOINT_ID }
    }
    boundPlace() {
      return this.boundAt
    }
    // A whole position only: a binding the adapter named by its line alone has none.
    verifiedPlace() {
      return this.boundAt?.column === undefined ? undefined : this.boundAt
    }
    async assertBoundAsDeclared(): Promise<void> {}
    async retire(): Promise<void> {}
    remove(): void {}
    onRequest(): void {}
    onResponse(): void {}
    onEvent(): void {}
    refusedPlace(): undefined {
      return undefined
    }
  }
  class OutputTerminal {
    readonly terminal = { name: 'Codebook · Test output' }
    async ready(): Promise<void> {}
    write(): void {}
    reveal(): void {}
    dispose(): void {}
  }
  const editor = {
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    workspace: { getWorkspaceFolder: () => undefined, textDocuments: [] },
    debug: {
      breakpoints: [],
      registerDebugAdapterTrackerFactory(
        _type: string,
        factory: vscode.DebugAdapterTrackerFactory,
      ) {
        trackerFactory = factory
        return { dispose: () => undefined }
      },
      onDidTerminateDebugSession(
        listener: (ended: vscode.DebugSession) => void,
      ) {
        terminate = listener
        return { dispose: () => undefined }
      },
      async startDebugging(
        _folder: unknown,
        configuration: vscode.DebugConfiguration,
      ) {
        attachConfigurations.push(configuration)
        for (const each of [rootSession, session])
          each.configuration = {
            ...each.configuration,
            name: configuration.name,
          }
        await trackerFactory?.createDebugAdapterTracker(
          rootSession as unknown as vscode.DebugSession,
        )
        tracker =
          (await trackerFactory?.createDebugAdapterTracker(
            session as unknown as vscode.DebugSession,
          )) ?? undefined
        return true
      },
      async stopDebugging(): Promise<void> {
        calls.push('stop-debugging')
      },
    },
  }
  const module = await loadModule<typeof OwnedNodeTestRunModule>(
    resolve(__dirname, '../ownedNodeTestRun.js'),
    {
      vscode: editor,
      './constants': {
        ...constants,
        NODE_TEST_ATTACH_TIMEOUT_MS:
          steps.budgetMs ?? constants.NODE_TEST_ATTACH_TIMEOUT_MS,
      },
      './ownedRepositoryBreakpoint': {
        OwnedRepositoryBreakpoint: Breakpoint,
        OwnedBreakpointMovedError: class extends Error {},
      },
      './nodeTestOutputTerminal': { NodeTestOutputTerminal: OutputTerminal },
      './utils/prepareBunTestLaunch': {
        prepareBunTestLaunch: async () => launch,
      },
      './utils/launchNodeTest': {
        launchNodeTest: async () => ({
          processGroup: 4343,
          inspectorEndpoint: async () => 'ws://127.0.0.1:51182/owned',
          elapsedMs: () => 10,
          output: () => 'Ran 1 test across 1 file.',
          async result() {
            return { exitCode, signal: null, output: ' 1 pass\n' }
          },
          async waitForExit() {
            return exitCode === null ? undefined : { exitCode, signal: null }
          },
          async close(): Promise<void> {
            calls.push('close')
          },
        }),
      },
      './utils/bindOwnedNodeTestDebugSession': {
        bindOwnedNodeTestDebugSession: async (
          value: vscode.DebugSession,
          _runId: string,
          workingDirectory: string,
        ) => {
          boundDirectories.push(workingDirectory)
          return {
            session: value,
            identity: {
              pid: 4343,
              processGroup: 4343,
              workspace: workingDirectory,
            },
            cdp: {
              close(): void {},
              async request(
                _method: string,
                parameters: { expression: string },
              ) {
                return {
                  result: {
                    type: 'boolean',
                    value: evaluateInTest(parameters.expression),
                  },
                }
              },
            },
          }
        },
      },
      './utils/inspectNodeTestVariables': {
        inspectNodeTestVariables: async (
          _session: unknown,
          _scopes: unknown,
          _inspections: unknown,
          sourceImports: {
            declarations: readonly unknown[]
            names: ReadonlyMap<string, unknown>
          },
        ) => {
          // Counted here: the run's module lives in a context of its own, whose arrays and maps are not this realm's.
          inspectedImports.push({
            declarations: sourceImports.declarations.length,
            names: sourceImports.names.size,
          })
          return { variables: [], facts: [], unavailable: [] }
        },
      },
      './utils/captureReplayDebugSnapshot': {
        captureReplayDebugSnapshot: async (input: Record<string, unknown>) => {
          snapshotInputs.push(input)
          return { version: 1, frames: [], variables: [], limitations: [] }
        },
      },
      './utils/verifyBunTestResult': {
        verifyBunTestResult: async (input: unknown) => {
          // Copied into this realm, so the test compares the values the run passed, not the context they were made in.
          verifiedReports.push(JSON.parse(JSON.stringify(input)))
          if (steps.reportProblem) throw steps.reportProblem
          return steps.reportStatus ?? 'passed'
        },
      },
    },
  )
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: { bookId: 'slug', revision: 1, nodeId: 'slugify', anchorIndex: 0 },
    testFile: 'packages/app/test/slug.test.ts',
    testTitles,
    testHash: sha256('test'),
    source,
    inspections: [],
  }
  const plan: BunTestExecutionPlan = {
    runner: 'bun-test',
    workingFolder,
    testPath: './test/slug.test.ts',
    bun: { executable: '/Users/learner/.bun/bin/bun', version: '1.4.5' },
    summary: launch.execution,
  }
  const run = new module.OwnedNodeTestRun(
    directory,
    configuration,
    process.execPath,
    () => undefined,
    [{ path: STOP.path, hash: STOP.hash, text: LIBRARY_TEXT, lineCount: 6 }],
    plan,
  )
  return {
    run,
    calls,
    attachConfigurations,
    boundDirectories,
    verifiedReports,
    snapshotInputs,
    inspectedImports,
    directory,
    workingFolder,
    launch,
  }
}

/**
 * Reads an error's message across realms: the run's module runs in a context of its own, whose errors are not this realm's `Error`.
 * @param error - What a step rejected with.
 * @returns Its message, or `undefined` for a value that has none.
 */
function messageOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null
    ? Reflect.get(error, 'message')
    : undefined
}

/**
 * Awaits a run's step and returns what it rejected with, failing the test when it resolves instead.
 * @param step - The step.
 * @returns The rejection.
 */
async function rejectionOf(step: Promise<unknown>): Promise<unknown> {
  const outcome = await step.then(
    () => ({ resolved: true as const }),
    (error: unknown) => ({ resolved: false as const, error }),
  )
  assert.equal(outcome.resolved, false, 'expected the step to fail')
  return outcome.resolved ? undefined : outcome.error
}

// protects=the attach of a Bun test as E1 proved it: pwa-node by the announced websocket, Codebook's test bootstrap skipped beside Node's internals, both source-map overrides (the working folder for Bun's `/src/…` names, the repository root kept for absolute ones), the attach's cwd at the opened checkout and the worker bound in the working folder; fails_when=the attach lacks the second override (a library outside the working folder then pauses without hit ids), the bootstrap's hold shows in the Call Stack, or the binding checks the worker against the checkout instead of the folder bun test runs in; no_claim=js-debug's reading of the options (the native check shows it)
test('a Bun test attaches with the bootstrap skipped and both source-map overrides, and binds its worker in the working folder', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, { bindsAfterMs: 0 })

  // Act
  await harness.run.prepare()
  await harness.run.stop()

  // Assert
  const [attach] = harness.attachConfigurations
  assert.equal(attach?.type, 'pwa-node')
  assert.equal(attach?.request, 'attach')
  assert.equal(attach?.websocketAddress, 'ws://127.0.0.1:51182/owned')
  assert.equal(attach?.cwd, harness.directory)
  assert.equal(attach?.continueOnAttach, false)
  assert.deepEqual(attach?.skipFiles, [
    '<node_internals>/**',
    join(resolve(__dirname, '..'), 'bunTestBootstrap.js'),
  ])
  assert.deepEqual(attach?.sourceMapPathOverrides, {
    '/*': `${harness.workingFolder}/*`,
    [`${harness.directory}/*`]: `${harness.directory}/./*`,
  })
  assert.deepEqual(harness.boundDirectories, [harness.workingFolder])
})

// protects=the hold handshake of a Bun test: the run waits until the test bootstrap's hold is reached (the test file has loaded), then arms the first stop, waits until the debugger verified it, and only then releases the hold, so the stop is bound before the test runs; fails_when=the stop is armed before the hold (Bun then may never pause: "Breakpoint for given location already exists"), the hold is released while the stop is still pending, or the stop is captured from a pause before the release; no_claim=Bun's own hold (the real-Bun tests release the compiled bootstrap's hold)
test('a Bun test is released from its hold only after its first declared stop verified', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, { bindsAfterMs: 150 })

  // Act
  const stop = await harness.run.prepare()
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    harness.calls.filter((call) => call !== 'hold-asked'),
    [
      'hold-reached',
      'arm',
      'bound',
      'release',
      'stop-debugging',
      'stop-debugging',
      'close',
    ],
  )
  assert.equal(stop.index, 0)
  assert.deepEqual(
    { line: stop.frame.line, column: stop.frame.column },
    { line: 3, column: 3 },
  )
})

// protects=a Bun stop the debugger never verifies once the test file loaded is refused with the test version of the unbound-stop sentence, and the test is never released to run past it; fails_when=the run releases the hold with an unbound stop (the test then runs without the promised pause), waits forever, or words the refusal as a server run's ("once the server listened, so the request was not sent"); no_claim=why js-debug leaves a given line unverified (the help names the module-entry breakpoint and code loaded later)
test('a Bun test whose first stop never verifies is refused with the unbound-stop sentence and is never released', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, { budgetMs: 300 })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.equal(
    messageOf(failure),
    "Declared stop 1 at packages/app/src/slug.ts:3 did not bind on Bun: the debugger verified no breakpoint on that line once the test file had loaded, so the test was not run on. On Bun the first line a module can pause at (in a module that only declares functions, the first statement of its first function) holds the debugger's own module-entry breakpoint, and code that is not loaded yet (a module the test loads later) cannot be armed. Declare the stop on another line of the same function, or in code the test file loads, then start the test again with a new key.",
  )
  assert.equal(harness.calls.includes('release'), false)
  assert.equal(harness.calls.includes('close'), true)
})

// protects=a learner's stop of a Bun test that is still loading (its hold not reached yet) releases the run at once: the test process group is closed and the debug sessions stopped, and nothing is armed or released; fails_when=the stop waits for the hold, leaves the process running, or arms a stop on a run that ended; no_claim=the service's slot bookkeeping (nodeTestRunLifecycle tests)
test('a learner stop while a Bun test still loads releases the run without arming or releasing anything', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    holdNeverReached: true,
  })
  const preparation = harness.run.prepare()
  await waitUntil(
    () => harness.calls.includes('hold-asked'),
    'the run asking for the hold',
    5_000,
  )

  // Act
  await harness.run.stop()
  await rejectionOf(preparation)

  // Assert
  assert.equal(harness.calls.includes('arm'), false)
  assert.equal(harness.calls.includes('release'), false)
  assert.equal(harness.calls.includes('close'), true)
  assert.equal(harness.calls.includes('stop-debugging'), true)
})

// protects=a learner's stop at a Bun test's first stop releases its process group, its debug sessions and its private report folder; fails_when=the run keeps the paused Bun process, a session or Bun's report after the stop; no_claim=what the history records (the service's tests)
test('a learner stop at a Bun test’s first stop releases its process, its sessions and its report folder', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, { bindsAfterMs: 0 })
  await harness.run.prepare()

  // Act
  await harness.run.stop()

  // Assert
  assert.equal(harness.calls.includes('close'), true)
  assert.equal(
    harness.calls.filter((call) => call === 'stop-debugging').length,
    2,
  )
  await assert.rejects(stat(harness.launch.report.directory), {
    code: 'ENOENT',
  })
})

// protects=the Bun limit for a stop the test never reaches (module top level, describe callbacks, bunfig.toml preloads): the run ends the way a node-test run ends for an unreached stop, naming the exit and the stop, then why on Bun, with the Bun recovery; fails_when=the run waits for the stop until its budget, says Vitest skipped the test, carries the Vitest recovery, or does not say that load-time code is never reached on Bun; no_claim=that a top-level stop binds on Bun (the real-Bun test shows it)
test('a Bun test that exits after its release without reaching its stop ends naming the exit and why on Bun', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    exitsAfterRelease: 0,
  })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUNTIME_FAILED')
  assert.equal(
    failure.message,
    'Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. On Bun, Codebook arms a declared stop once the test file has loaded, so a line that runs only while a file loads (module top level, describe callbacks, bunfig.toml preloads) is never reached: declare a line the test itself runs. If Bun skipped the cited test, check that testTitles names it exactly; see codebook://help/node-test.',
  )
  assert.equal(failure.recoveryOverride, NODE_TEST_BUN_FAILED_RECOVERY)
})

// protects=AC 3's zero-match sentence before the first stop: a Bun test whose title pattern matched no test exits before its stop, and the run names Bun's report's own sentence, never the generic reach advice; fails_when=the run blames the stop's line for a pattern that matched nothing, or loses the report's sentence; no_claim=how the report is read (verifyBunTestResult's own tests)
test('a Bun test that ran no test ends before its first stop with the sentence of Bun’s report', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    exitsAfterRelease: 1,
    reportProblem: new Error(
      'The title pattern matched no test in packages/app/test/slug.test.ts.',
    ),
  })

  // Act
  const failure = await rejectionOf(harness.run.prepare())

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(
    failure.message,
    'Owned Node test exited with code 1 before declared stop 1. The title pattern matched no test in packages/app/test/slug.test.ts. Its output is in the Codebook test output; see codebook://help/node-test.',
  )
})

// protects=a Bun pause that names no hit ids (js-debug drops them for a Bun module's first pause) on the line the debugger verified, which named no column, is the declared stop at the column it paused at, judged by its place as the Bun server route judges it, and its capture saves no scope copy and reads no Vitest import binding; fails_when=the id-less pause at another column than declared fails the run as a moved stop ("stopped at 3:3 instead of declared 3:1"), the capture copies Bun's Closure scopes (which mix the function's own variables with the enclosing ones), or Vitest's module-binding names are looked for on Bun; no_claim=what the snapshot holds (captureReplayDebugSnapshotBun tests)
test('an id-less Bun pause on the verified line is the declared stop, captured without scope copies or import bindings', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    bindsAtLineOnly: true,
    declaredColumn: 1,
    pauseWithoutIds: true,
  })

  // Act
  const stop = await harness.run.prepare()
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    { index: stop.index, line: stop.frame.line, column: stop.frame.column },
    { index: 0, line: 3, column: 3 },
  )
  assert.equal(harness.snapshotInputs[0]?.savesNoScopeValues, true)
  assert.deepEqual(harness.inspectedImports, [{ declarations: 0, names: 0 }])
})

// protects=AC 3's result of a Bun test: the final continuation reads Bun's JUnit report with the contract's input (the report file, the real working folder and test file, the cited file, the title path and the run's output) and answers the process's exit; fails_when=the run reads Vitest's report on Bun, names the folder or the file from another root, or passes no output for Bun's own zero-match line; no_claim=the report's rules (verifyBunTestResult's own tests)
test('the final continuation of a Bun test reads Bun’s report with the run’s folder, test file and titles', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, { bindsAfterMs: 0 })
  await harness.run.prepare()

  // Act
  const result = await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.deepEqual(harness.verifiedReports, [
    {
      reportFile: harness.launch.report.file,
      workingFolder: harness.workingFolder,
      testFile: harness.launch.testFile,
      citedFile: 'packages/app/test/slug.test.ts',
      testTitles: ['slug', 'joins lowercase words'],
      output: ' 1 pass\n',
    },
  ])
  assert.deepEqual(
    { exitCode: result.exitCode, signal: result.signal },
    { exitCode: 0, signal: null },
  )
})

// protects=a Bun test whose report shows it failed while its process exited 0 is never marked successful, and the refusal names Bun; fails_when=an exit 0 overrides the report, or the sentence names Vitest for a Bun run; no_claim=why the exit was 0 (a test can reset process.exitCode)
test('an exit 0 whose Bun report shows the cited test failed fails the run, naming Bun', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    reportStatus: 'failed',
  })
  await harness.run.prepare()

  // Act
  const failure = await rejectionOf(harness.run.complete())
  await harness.run.stop()

  // Assert
  assert.equal(
    messageOf(failure),
    'Bun reported that the cited test failed despite process exit code 0; the run cannot be marked successful.',
  )
})

// protects=a Bun test whose report reads passed while Bun exits non-zero (a timer error fired in a beforeAll, or another describe block that threw while Bun loaded the file: Bun prints "1 error" and exits 1) is recorded as the failed run it is, with its exit code, exactly as a Vitest run with a passing report and a non-zero exit is: the result keeps the exit, which decides testResult and the learner's verdict; fails_when=the run takes the report's pass for the result (a clean pass with a failing exit), throws the result away, or names no exit code; no_claim=Bun's own exit for a hook's timer error (verifyBunTestResult's tests pin the report it writes)
test('a Bun test whose report reads passed while Bun exits 1 is recorded as failed with exit code 1', async (t) => {
  // Arrange
  const harness = await bunRunHarness(t, {
    bindsAfterMs: 0,
    reportStatus: 'passed',
    exitCodeAtEnd: 1,
  })
  await harness.run.prepare()

  // Act
  const result = await harness.run.complete()
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    {
      exitCode: result.exitCode,
      signal: result.signal,
      reportFailure: result.reportFailure,
    },
    { exitCode: 1, signal: null, reportFailure: undefined },
  )
  assert.equal(nodeTestResultKind(result), 'failed')
  assert.equal(describeNodeTestResult(result), 'Test failed · exit code 1')
})
