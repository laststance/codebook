import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import type { StudyError } from '../errors'
import type { LldbRunCapture } from '../lldbRunTypes'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import { readableSwiftValue } from '../utils/readableSwiftValue'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import { fakeLldbEditor } from './utils/fakeLldbDap'
import {
  FakeManyTestsProgram,
  type ProgramStep,
} from './utils/fakeManyTestsProgram'

const PRICE = '/repo/Sources/Price.swift'
const TESTS = '/repo/Tests/main.swift'

/** A declared stop, reading `cut` and `isMember`. */
function stopAt(
  index: number,
  realPath: string,
  line: number,
): CheckedRustStop {
  const path = realPath.replace('/repo/', '')
  return {
    index,
    declaredPath: path,
    citedPath: path,
    realPath,
    hash: 'a'.repeat(64),
    line,
    column: 5,
    inspections: [
      { path: 'cut', mode: 'value', required: true },
      { path: 'isMember', mode: 'value', required: true },
    ],
  }
}

/** The function under test at a line, called from the body of a test. */
function discountedIn(body: string, line = 8): ProgramStep {
  return {
    stack: [
      { name: 'discounted(_:by:)', path: PRICE, line },
      { name: body, path: TESTS, line: 14 },
      { name: 'check(_:_:_:)', path: TESTS, line: 4 },
    ],
  }
}

/** The first statement of test P2. */
const P2_STARTS: ProgramStep = {
  stack: [
    { name: 'closure #2 in main', path: TESTS, line: 13 },
    { name: 'check(_:_:_:)', path: TESTS, line: 4 },
  ],
}

/** A program with three tests that all call the function of the declared stop; the declared one is the second. */
const THREE_TESTS: ProgramStep[] = [
  discountedIn('closure #1 in main'),
  P2_STARTS,
  discountedIn('closure #2 in main'),
  discountedIn('closure #3 in main'),
  discountedIn('closure #3 in main'),
]

/**
 * The real host, adapter, gate and debugger against a program that runs many tests, launched for the test whose first statement is line 13.
 */
async function manyTests(
  steps: readonly ProgramStep[],
  options: {
    stops?: CheckedRustStop[]
    emptyLines?: number[]
    learnerBreakpoint?: { path: string; line: number }
  } = {},
) {
  let program: FakeManyTestsProgram | undefined
  const fake = await fakeLldbEditor({}, (environment, pid) => {
    program = new FakeManyTestsProgram(environment, pid, steps, {
      emptyLines: options.emptyLines,
      scopes: [{ name: 'Locals', variablesReference: 1, expensive: false }],
      variables: {
        1: [
          { name: 'cut', value: '50', type: 'Int', variablesReference: 0 },
          {
            name: 'isMember',
            value: '1 true',
            type: 'Bool',
            variablesReference: 0,
          },
        ],
      },
    })
    return program
  })
  if (options.learnerBreakpoint)
    fake.addLearnerBreakpoint(
      options.learnerBreakpoint.path,
      options.learnerBreakpoint.line,
    )
  const heard = {
    entered: [] as string[],
    declared: [] as Array<{ identity: PauseIdentity; capture: LldbRunCapture }>,
    learner: [] as string[],
    ended: [] as Array<number | null>,
    failed: [] as StudyError[],
  }
  const debug = new fake.debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    { canonicalizePath: async (path) => path, launchTimeoutMs: 5_000 },
  )
  const input: RustLldbLaunchInput = {
    runProfile: 'swift-test',
    runId: 'swift-run-1',
    workspace: '/repo',
    cwd: '/repo',
    environment: {},
    adapterEnvironment: {},
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    executable: '/private/var/folders/x/codebook-swift-1/build/price-tests',
    stops: options.stops ?? [stopAt(0, PRICE, 8)],
    initCommands: [],
    citedSources: [],
    testEntry: stopAt(0, TESTS, 13),
    readableValue: readableSwiftValue,
    onTestEntered: (functionName) => heard.entered.push(functionName),
    onOutput: () => undefined,
    onDeclaredStop: (identity, capture) =>
      heard.declared.push({ identity, capture }),
    onLearnerPause: (_identity, reason) => heard.learner.push(reason),
    onResumed: () => undefined,
    onEnded: (exitCode) => heard.ended.push(exitCode),
    onFailed: (error) => heard.failed.push(error),
  }
  const launch = (): Promise<void> =>
    debug.launch(input, new AbortController().signal)
  return {
    fake,
    debug,
    heard,
    launch,
    program: () => {
      assert.ok(program)
      return program
    },
    /** The `stopped` events the editor got. */
    shownStops: () =>
      fake.editorEvents.filter(
        (message) =>
          message.type === 'event' &&
          (message as DebugProtocol.Event).event === 'stopped',
      ).length,
  }
}

// Protects from: a pause of another test shown and explained as the declared test's.
test('only the declared test pauses at a stop that three tests reach', async () => {
  // Arrange
  const run = await manyTests(THREE_TESTS)

  // Act
  await run.launch()
  await waitUntil(
    () => run.heard.declared.length === 1,
    'the first declared stop',
  )
  await run.debug.continuePause(run.heard.declared[0]!.identity)
  await waitUntil(() => run.heard.ended.length === 1, 'the end of the program')

  // Assert
  assert.deepEqual(run.heard.entered, ['closure #2 in main'])
  assert.deepEqual(
    run.heard.declared.map(({ capture }) => [
      capture.source.path,
      capture.source.line,
      ...capture.facts.map((fact) => fact.display),
    ]),
    // LLDB writes the second one as `1 true`.
    [['Sources/Price.swift', 8, '50', 'true']],
  )
  assert.equal(run.shownStops(), 1)
  assert.deepEqual(run.heard.ended, [0])
  assert.deepEqual([...run.heard.learner, ...run.heard.failed], [])
})

// Protects from: a pause after the declared test ended, when another test reaches a stop the declared one passed by.
test('a stop the declared test never reaches is not shown for a later test', async () => {
  // Arrange
  const run = await manyTests([
    P2_STARTS,
    discountedIn('closure #3 in main'),
    discountedIn('closure #3 in main'),
  ])

  // Act
  await run.launch()
  await waitUntil(() => run.heard.ended.length === 1, 'the end of the program')

  // Assert
  assert.equal(run.shownStops(), 0)
  assert.deepEqual(run.heard.declared, [])
  // The first foreign hit takes the stops back, so the second one is no pause at all.
  assert.equal(
    run
      .program()
      .commands()
      .filter((command) => command === 'continue').length,
    2,
  )
})

// Protects from: a learner who cannot stop at the first statement of the test itself.
test('a stop declared on the first statement of the test is shown there', async () => {
  // Arrange
  const run = await manyTests(THREE_TESTS, {
    stops: [stopAt(0, TESTS, 13), stopAt(1, PRICE, 8)],
  })

  // Act
  await run.launch()
  await waitUntil(
    () => run.heard.declared.length === 1,
    'the first declared stop',
  )
  await run.debug.continuePause(run.heard.declared[0]!.identity)
  await waitUntil(
    () => run.heard.declared.length === 2,
    'the second declared stop',
  )

  // Assert
  assert.deepEqual(
    run.heard.declared.map(({ capture }) => capture.stopIndex),
    [0, 1],
  )
})

// Protects from: a breakpoint the learner never set staying in their editor after it did its work.
test('the breakpoint at the first statement leaves the editor once the test was reached', async () => {
  // Arrange
  const run = await manyTests(THREE_TESTS)

  // Act
  await run.launch()
  await waitUntil(
    () => run.heard.declared.length === 1,
    'the first declared stop',
  )

  // Assert
  assert.deepEqual(
    run.fake
      .breakpoints()
      .map(({ location }) => [
        location.uri.fsPath,
        location.range.start.line + 1,
      ]),
    [['/repo/Sources/Price.swift', 8]],
  )
})

// Protects from: a run that ends without a pause and without saying that the line of the test holds no code.
test('a first statement without code refuses the run before the program starts', async () => {
  // Arrange
  const run = await manyTests(THREE_TESTS, { emptyLines: [13] })

  // Act
  const error: unknown = await run.launch().then(
    () => undefined,
    (thrown: unknown) => thrown,
  )

  // Assert
  assert.ok(typeof error === 'object' && error !== null && 'details' in error)
  assert.deepEqual(JSON.parse(JSON.stringify(error.details)), {
    reason: 'breakpoint-unbound',
    sideEffects: 'partial',
    stops: [{ testLine: true, path: 'Tests/main.swift', line: 13 }],
  })
  assert.equal(run.program().commands().includes('configurationDone'), false)
})

// Protects from: a pause of the learner's own breakpoint being passed over because it lies in another test.
test("the learner's own breakpoint pauses in any test and is theirs", async () => {
  // Arrange
  const run = await manyTests(
    [discountedIn('closure #1 in main', 9), ...THREE_TESTS],
    { learnerBreakpoint: { path: PRICE, line: 9 } },
  )

  // Act
  await run.launch()
  await waitUntil(() => run.heard.learner.length === 1, "the learner's pause")

  // Assert
  assert.deepEqual(run.heard.learner, [
    'Paused at a breakpoint that is not a stop of this run.',
  ])
  assert.deepEqual(run.heard.entered, [])
  // The declared stop is taken back while other tests run, and the learner's stays.
  assert.deepEqual(run.program().armedLines(PRICE), [9])
})

// Protects from: a breakpoint the learner adds while other tests run arming the declared stops too early.
test('a breakpoint the learner adds meanwhile does not arm the declared stop', async () => {
  // Arrange
  const run = await manyTests([
    { ...discountedIn('closure #1 in main'), waits: true },
    P2_STARTS,
    discountedIn('closure #2 in main', 9),
    discountedIn('closure #2 in main'),
  ])
  await run.launch()

  // Act
  run.fake.addLearnerBreakpoint(PRICE, 9)
  run.fake.sendBreakpointsOf(PRICE)
  const armedMeanwhile = run.program().armedLines(PRICE)
  run.program().goOn()
  await waitUntil(() => run.heard.learner.length === 1, "the learner's pause")

  // Assert
  assert.deepEqual(armedMeanwhile, [])
  assert.deepEqual(run.heard.entered, ['closure #2 in main'])
  assert.deepEqual(run.program().armedLines(PRICE), [8, 9])
})

// Protects from: a stop in work the test started on another thread being taken for another test's.
test('a stop on another thread is shown while the test waits for it', async () => {
  // Arrange
  const run = await manyTests([
    P2_STARTS,
    {
      thread: 7,
      stack: [{ name: 'discounted(_:by:)', path: PRICE, line: 8 }],
      otherStacks: {
        1: [
          { name: 'semaphore_wait_trap', path: '/usr/lib/x', line: 1 },
          { name: 'closure #2 in main', path: TESTS, line: 15 },
        ],
      },
    },
  ])

  // Act
  await run.launch()
  await waitUntil(
    () => run.heard.declared.length === 1,
    'the first declared stop',
  )

  // Assert
  assert.equal(run.heard.declared[0]?.identity.threadId, 7)
})

// Protects from: a run that waits for ever at a pause nobody sees.
test('a debugger that ends at the first statement fails the run', async () => {
  // Arrange
  const run = await manyTests(THREE_TESTS)
  // The first `stackTrace` is the one asked at the test's first statement.
  const launched = run.launch()
  await waitUntil(() => run.fake.adapters.length === 1, 'the debugger')
  run.program().unanswered.add('stackTrace')
  await launched

  // Act
  run.program().exit(1)
  await waitUntil(() => run.heard.failed.length === 1, 'the failure of the run')

  // Assert
  assert.deepEqual(run.heard.declared, [])
  assert.equal(run.heard.failed[0]?.details?.reason, 'debugger-exited')
})
