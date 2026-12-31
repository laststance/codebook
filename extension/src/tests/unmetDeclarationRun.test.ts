import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { hasReferableResult } from '../utils/hasReferableResult'

import {
  configuredRuntimeHarness,
  type ConfiguredRuntimeHarness,
} from './utils/configuredRuntimeHarness'

const OPERATION_ACTION = 'repository-operation'
const typeTodo: RepositoryOperation = {
  kind: 'text',
  title: 'Type the todo',
  selector: '#new',
  text: 'Buy milk',
}
const showCompleted: RepositoryOperation = {
  kind: 'click',
  title: 'Show completed',
  selector: '#completed',
}
/** A required value of the harness page at a stop. */
const ENABLED_STOP = [
  { path: 'enabled', mode: 'value', required: true },
] as const

/** Copies a value out of the run module's realm, whose objects a strict deep comparison would not take for this realm's. @example plain(run.view().stopsNotReached) */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}

/** Continues the browser stop the run is paused at, or comes to next. @example await continueStop(run) */
async function continueStop(
  run: ConfiguredRuntimeHarness['run'],
  known = 0,
): Promise<void> {
  await waitUntil(
    () =>
      run.view().snapshots.length > known &&
      run.view().status === 'paused-browser',
    'the stop',
  )
  await run.continue('browser', run.view().snapshots.at(-1)!.pause)
}

// Value: protects=the learner's one run: a required value that only the app's own code can give, a reactive proxy's length, no longer ends the run at its pause; the other facts stand, the reason is named and the result is still observed, as partial; fails_when=the run ends at the stop, the value is given as read, the reason is missing, or the outcome reads demonstrated; no_claim=V8's refusal of a real proxy, which proxyInspection.test.ts observes
test('a stop whose required value cannot be read stays paused, names the value and lets the run reach its result as partial', async (context) => {
  // Arrange: reading nextTheme is refused as a possible side effect, as a store's get trap is.
  const { run } = await configuredRuntimeHarness(context, undefined, [], {
    inspectionScope: {
      get nextTheme(): never {
        throw new EvalError('Possible side-effect in debug-evaluate')
      },
    },
    fixture: { source: 'setTheme(nextTheme);\n', citationEndLine: 2 },
    mappings: 'AAAA',
    operations: { operations: [showCompleted], stopOperations: [1] },
  })
  await run.prepare()

  // Act
  run.action('show', OPERATION_ACTION)
  await continueStop(run)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()

  // Assert
  const reason =
    "Required inspection value:nextTheme could not be read: reading it runs code of the app (a getter, such as a fetch Response's status or a Map's size, or a proxy, such as a reactive store), which Codebook never runs. The native debugger state of this stop shows the object it belongs to."
  const view = run.view()
  assert.deepEqual(plain(view.snapshots[0]?.unavailableValues[0]), {
    path: 'value:nextTheme',
    reason,
  })
  assert.equal(view.unmetDeclarations?.[0], `At src/theme.ts:1: ${reason}`)
  assert.deepEqual(plain(view.failures), [])
  assert.equal(view.operation?.afterVerified, true)
  assert.equal(view.finalOutcome, 'partial')
})

// Value: protects=the learner's one run when the chat's own after condition of an earlier operation is wrong: the operation was sent and confirmed, so the run waits before the next one, sends nothing twice and claims no effect; fails_when=the run ends, the first operation is sent again, its effect reads after-verified, the next one is sent by itself, or the outcome reads demonstrated; no_claim=whether the chat goes on or stops, which is its choice
test('an operation whose own after does not hold leaves the run ready before the next operation, with the unmet condition named', async (context) => {
  // Arrange
  const { run, failOperationAfterWith, inputsSeen } =
    await configuredRuntimeHarness(context, undefined, [], {
      operations: {
        operations: [
          { ...typeTodo, after: [{ kind: 'visible', selector: '#typed' }] },
          showCompleted,
        ],
        stopOperations: [2],
      },
    })
  await run.prepare()
  failOperationAfterWith(1, { conditionIndex: 0, reason: 'not-visible' })

  // Act
  run.action('type', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'ready', 'the kept run')

  // Assert: one input was sent, and the next operation waits for the chat.
  const unmet =
    "Operation 1 (Type the todo) was sent and confirmed, but its own after did not hold: Timed out waiting for the operation's after conditions: condition 1 not-visible"
  assert.equal(inputsSeen(), 1)
  assert.equal(run.view().nextAction, OPERATION_ACTION)
  assert.deepEqual(plain(run.view().operations?.[0]), {
    index: 1,
    kind: 'text',
    title: 'Type the todo',
    state: 'done',
    ack: 'yes',
    valueCheck: 'passed',
    effect: 'dispatched',
    afterNotMet: unmet,
  })

  // Act: the chat goes on.
  run.action('show', OPERATION_ACTION)
  await continueStop(run)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()

  // Assert
  assert.equal(inputsSeen(), 2)
  assert.deepEqual(plain(run.view().unmetDeclarations), [`${unmet}.`])
  assert.equal(run.view().finalOutcome, 'partial')
})

// Protects from: a run that offers the next operation while the page stands paused at a stop the debugger never announced: the page could not show what the after asks for, and the next click would be lost in the paused page.
test('an operation whose after does not hold while the page is still paused ends the run before the next operation', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [
        { ...typeTodo, after: [{ kind: 'visible', selector: '#typed' }] },
        showCompleted,
      ],
      stopOperations: [2],
    },
  })
  const { run } = harness
  await run.prepare()
  // While its after is read, the page pauses in a script of its own, and no debugger stop follows.
  harness.failOperationAfterWith(
    1,
    { conditionIndex: 0, reason: 'not-visible' },
    () =>
      harness.emitCdpPauseAt({
        scriptId: 'other',
        lineNumber: 5,
        columnNumber: 0,
        functionName: 'timer',
        hitBreakpoints: [],
      }),
  )

  // Act
  run.action('type', OPERATION_ACTION)
  await waitUntil(() => run.view().status !== 'acting', 'the end of the wait')

  // Assert
  const view = run.view()
  assert.equal(view.status, 'failed')
  assert.match(view.failures[0] ?? '', /^OPERATION_AFTER_NOT_MET: Operation 1 /)
  assert.equal(view.operations?.[0]?.afterNotMet, undefined)
  assert.equal(harness.inputsSeen(), 1)
})

// Value: protects=the same wait while the page stands for a moment at a pause that the debugger makes for itself: the run waits for its end and stays ready before the next operation; fails_when=that moment ends the run as failed; no_claim=how long the debugger holds a page
test('an operation whose after does not hold leaves the run ready also when the page stood paused for a moment then', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [
        { ...typeTodo, after: [{ kind: 'visible', selector: '#typed' }] },
        showCompleted,
      ],
      stopOperations: [2],
    },
  })
  const { run } = harness
  await run.prepare()
  harness.failOperationAfterWith(
    1,
    { conditionIndex: 0, reason: 'not-visible' },
    () => {
      harness.emitCdpPauseAt({
        scriptId: 'other',
        lineNumber: 5,
        columnNumber: 0,
        functionName: 'timer',
        hitBreakpoints: [],
      })
      setTimeout(harness.manualResume, 300)
    },
  )

  // Act
  run.action('type', OPERATION_ACTION)
  await waitUntil(() => run.view().status !== 'acting', 'the end of the wait')

  // Assert
  const view = run.view()
  assert.deepEqual(plain(view.failures), [])
  assert.equal(view.status, 'ready')
  assert.match(
    view.operations?.[0]?.afterNotMet ?? '',
    /its own after did not hold/,
  )
})

// Value: protects=the answer to "how is the list rebuilt?" when the framework reuses its rows: a last stop that is not reached is a finding, and the final screen and the after conditions are still observed; fails_when=the run ends as failed or stopped, the after is not checked, no after image is taken, the stop is missing from stopsNotReached, or the text says the line cannot run; no_claim=a real page that reuses its rows: the harness page answers the click without a pause
test('a declared stop the last operation does not reach is listed as not reached, and the run still observes its result', async (context) => {
  // Arrange
  const { run, advance, suppressInputPause } = await configuredRuntimeHarness(
    context,
    undefined,
    [{ line: 1, column: 7, inspections: [...ENABLED_STOP] }],
    {
      operations: {
        operations: [typeTodo, showCompleted],
        stopOperations: [1, 2],
      },
    },
  )
  await run.prepare()
  run.action('type', OPERATION_ACTION)
  await continueStop(run)
  await waitUntil(() => run.view().status === 'ready', 'operation 1')
  suppressInputPause()
  run.action('show', OPERATION_ACTION)
  await waitUntil(
    () => run.view().operations?.[1]?.ack === 'yes',
    'the acknowledged click',
  )

  // Act: 20 s pass without the pause.
  advance(20_000)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()

  // Assert
  const reason =
    'Declared stop src/theme.ts:1 (stop 2 of 2) was not reached in the 20 s after operation 2 was accepted.'
  const view = run.view()
  assert.deepEqual(plain(view.stopsNotReached), [
    {
      declaredIndex: 1,
      afterOperation: 2,
      stop: 'src/theme.ts:1 (stop 2 of 2)',
      reason,
    },
  ])
  assert.deepEqual(plain(view.unmetDeclarations), [reason])
  assert.deepEqual(plain(view.failures), [])
  assert.equal(view.operation?.afterVerified, true)
  assert.equal(view.captures.after?.status, 'captured')
  assert.equal(view.operations?.[1]?.effect, 'after-verified')
  assert.equal(view.finalOutcome, 'partial')
})

// Value: protects=the rest of a flow when an operation in the middle does not reach its stop: the next operation is offered and its own stop pauses; fails_when=the run ends, the skipped stop's breakpoint stays and pauses a later operation, or the later stop is taken for the skipped one; no_claim=a late hit of the skipped line in a real page
test('a stop an earlier operation does not reach leaves the next operation and its stop as declared', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    [{ line: 1, column: 7, inspections: [...ENABLED_STOP] }],
    {
      operations: {
        operations: [typeTodo, showCompleted],
        stopOperations: [1, 2],
      },
    },
  )
  const { run, advance, suppressInputPause, allowInputPause } = harness
  await run.prepare()
  suppressInputPause()
  run.action('type', OPERATION_ACTION)
  await waitUntil(
    () => run.view().operations?.[0]?.ack === 'yes',
    'the acknowledged text',
  )

  // Act
  advance(20_000)
  await waitUntil(() => run.view().status === 'ready', 'the kept run')
  allowInputPause(1)
  run.action('show', OPERATION_ACTION)
  await continueStop(run)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()

  // Assert
  const view = run.view()
  assert.deepEqual(
    view.stopsNotReached?.map(({ declaredIndex }) => declaredIndex).join(),
    '0',
  )
  assert.deepEqual(
    view.snapshots.map(({ declaredIndex }) => declaredIndex).join(),
    '1',
  )
  assert.equal(view.finalOutcome, 'partial')
})

// Protects from: a browser run that ends while it stands at a stop because the debugger cannot place the next one: the run goes on without it, and names it with what the placement said.
test('a next stop the debugger cannot place is named as not reached, and the run goes on from its pause to its result', async (context) => {
  // Arrange
  const { run, rejectBreakpointBinding, suppressNextPause } =
    await configuredRuntimeHarness(
      context,
      undefined,
      [{ line: 1, column: 7, inspections: [...ENABLED_STOP] }],
      { operations: { operations: [showCompleted], stopOperations: [1, 1] } },
    )
  suppressNextPause()
  await run.prepare()
  run.action('show', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'paused-browser', 'the stop')
  rejectBreakpointBinding()

  // Act
  await run.continue('browser', run.view().snapshots.at(-1)!.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()

  // Assert
  const view = run.view()
  assert.equal(view.stopsNotReached?.length, 1)
  assert.equal(view.stopsNotReached?.[0]?.declaredIndex, 1)
  assert.match(
    view.stopsNotReached?.[0]?.reason ?? '',
    /^The debugger could not place this stop, so the run went on without it\. Timed out waiting for a verified binding of declared stop src\/theme\.ts:1 \(stop 2 of 2\)/,
  )
  assert.deepEqual(plain(view.failures), [])
  assert.equal(view.snapshots.length, 1)
  assert.equal(view.operation?.afterVerified, true)
  assert.equal(view.finalOutcome, 'partial')
})

// Protects from: the operation's own 20 s ending the run while the debugger is still being asked to place the stop, so a stop that has no place costs the operations before it.
test('a stop of a later operation that the debugger never places in 20 s is left out, and the operation is still sent', async (context) => {
  // Arrange: the first operation is done, and the second one's stop is asked for but not placed.
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    [{ line: 1, column: 7, inspections: [...ENABLED_STOP] }],
    {
      operations: {
        operations: [typeTodo, showCompleted],
        stopOperations: [1, 2],
      },
    },
  )
  const { run, advance, inputsSeen } = harness
  await run.prepare()
  run.action('type', OPERATION_ACTION)
  await continueStop(run)
  await waitUntil(() => run.view().status === 'ready', 'operation 1')
  harness.rejectBreakpointBinding()
  harness.suppressInputPause()
  const endWait = harness.holdBindingWait()
  run.action('show', OPERATION_ACTION)
  await waitUntil(
    () => harness.bindingWaitBudgetsMs.length > 0,
    'the wait for the binding',
  )

  // Act: 20 s pass, then the wait for the binding ends without one.
  advance(20_000)
  endWait()
  await waitUntil(
    () => ['completed', 'failed'].includes(run.view().status),
    'the end of the run',
  )
  await run.stop()

  // Assert
  assert.deepEqual(plain(run.view().failures), [])
  assert.equal(inputsSeen(), 2)
  assert.deepEqual(
    run
      .view()
      .stopsNotReached?.map(({ declaredIndex }) => declaredIndex)
      .join(),
    '1',
  )
})

// Protects from: a run that keeps its result's summary from the learner because no image shows a pause that never happened.
test('a run whose only stop is not reached owes no image of a pause, so its result can be explained', async (context) => {
  // Arrange
  const { run, advance, suppressInputPause } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    { operations: { operations: [showCompleted], stopOperations: [1] } },
  )
  suppressInputPause()
  await run.prepare()
  run.action('show', OPERATION_ACTION)
  await waitUntil(
    () => run.view().operations?.[0]?.ack === 'yes',
    'the acknowledged click',
  )

  // Act
  advance(20_000)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()

  // Assert
  assert.equal(run.view().captures['paused-browser']?.status, undefined)
  assert.equal(run.view().captureOutcome, 'complete')
  assert.equal(hasReferableResult(run.view()), true)
})

// Protects from: a server render whose third stop runs before the first pause and is missed, because the refused second stop ended the arming of the set.
test('a server stop that cannot be placed leaves the stops beside it armed before the operation is sent', async (context) => {
  // Arrange: three render stops follow operation 2, and the adapter answers the second one on a line outside its citation.
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    [
      { line: 2, column: 1, inspections: [...ENABLED_STOP] },
      { line: 3, column: 1, inspections: [...ENABLED_STOP] },
    ],
    {
      participant: 'server',
      serverSeal: 'rsc',
      serverRuntime: { route: '/reception/bookings' },
      entryPath: '/reception/bookings',
      mappings: 'AAAA;AACA;AACA',
      fixture: {
        source:
          'var nextTheme = "dark";\nvar between = 1;\nvar enabled = false;\n',
        citationEndLine: 3,
      },
      operations: {
        operations: [typeTodo, showCompleted],
        stopOperations: [2, 2, 2],
        stopParticipants: ['server', 'server', 'server'],
      },
    },
  )
  const { run } = harness
  await run.prepare()
  run.action('type', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'ready', 'operation 1')
  harness.server!.moveRegistration(2, 9)

  // Act
  run.action('show', OPERATION_ACTION)
  await waitUntil(() => harness.inputsSeen() === 2, 'operation 2 was sent')

  // Assert
  const view = run.view()
  assert.deepEqual(plain(view.failures), [])
  assert.deepEqual(
    plain(view.stopsNotReached?.map(({ declaredIndex }) => declaredIndex)),
    [1],
  )
  assert.match(
    view.stopsNotReached?.[0]?.reason ?? '',
    /^The debugger could not place this stop, so the run went on without it\. Declared stop src\/theme\.ts:2 was not registered: Selected adapter did not acknowledge the breakpoint registration \(requested 2:1, answered 9:1 verified\)\. Frozen source map positions/,
  )
  assert.equal(
    view.events.filter(({ type }) => type === 'breakpoint.registered').length,
    2,
  )
})
