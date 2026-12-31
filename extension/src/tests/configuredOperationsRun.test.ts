import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { describeOperationFailureDetails } from '../utils/describeOperationFailureDetails'

import {
  configuredRuntimeHarness,
  type FakeControl,
} from './utils/configuredRuntimeHarness'

const OPERATION_ACTION = 'repository-operation'

/** Copies a value out of the run module's realm, whose objects a strict deep comparison would not take for this realm's. @example plain(run.view().operations?.[0]) */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}
const choose: RepositoryOperation = {
  kind: 'choose',
  title: 'Attendee',
  selector: '#attendee',
  value: 'c1',
}
const amount: RepositoryOperation = {
  kind: 'text',
  title: 'Amount',
  selector: '#amount',
  text: '120',
}
const pending: RepositoryOperation = {
  kind: 'click',
  title: 'Pending',
  selector: '#pending',
}
const submit: RepositoryOperation = {
  kind: 'click',
  title: 'Create Booking',
  selector: 'button[type=submit]',
}
/** A required value of the harness page at a stop, as the single-action tests declare it. */
const ENABLED_STOP = [
  { path: 'enabled', mode: 'value', required: true },
] as const
/** The control the harness page reports for the amount: a number input. */
const NUMBER_CONTROLS: Record<string, FakeControl> = {
  '#amount': { tagName: 'input', type: 'number' },
}
/** The control the harness page reports for the attendee: a select with one usable option. */
const ATTENDEE_CONTROLS: Record<string, FakeControl> = {
  '#attendee': { tagName: 'select', options: [{ value: 'c1' }] },
}

// Value: protects=AC3: four ordered operations (choose, text, click, submit) each sent by its own action, with a client stop inside the text and a stop inside the submit, run to the result; each step's record, the receipts and the refusals between steps; fails_when=an operation is offered before the previous one is done, a stop of a later operation arms early, a record skips a state or the run completes without the last stop's continuation; no_claim=a real browser or debugger: the configured runtime harness stands in for the page, the debugger events and the protocol (the engine itself is proven against real Chrome in configuredOperations.test.ts)
test('four operations run in order, each offered only after the previous one is done, with stops inside the second and the fourth', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    [{ line: 1, column: 7, inspections: [...ENABLED_STOP] }],
    {
      operations: {
        operations: [choose, amount, pending, submit],
        stopOperations: [2, 4],
        controls: { ...ATTENDEE_CONTROLS, ...NUMBER_CONTROLS },
      },
    },
  )
  const { run, ownedBreakpointsRequested } = harness
  await run.prepare()
  const offered = (): string | undefined => run.view().nextAction
  // Assert: the run offers the operation action and no stop is armed before its operation.
  assert.equal(offered(), OPERATION_ACTION)
  assert.equal(ownedBreakpointsRequested(), 0)

  // Act: operation 1, a choose with no stop.
  const first = run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  // Assert
  assert.equal(first.operationIndex, 1)
  assert.deepEqual(plain(run.view().operations?.[0]), {
    index: 1,
    kind: 'choose',
    title: 'Attendee',
    state: 'done',
    ack: 'yes',
    valueCheck: 'passed',
    effect: 'dispatched',
  })
  assert.equal(run.view().status, 'ready')
  assert.equal(offered(), OPERATION_ACTION)
  assert.equal(ownedBreakpointsRequested(), 0)

  // Act: operation 2, whose stop pauses inside the page's handler before the input is acknowledged.
  run.action('op-2', OPERATION_ACTION)
  const firstStop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of operation 2',
  )
  // Assert
  assert.equal(run.view().status, 'paused-browser')
  assert.equal(offered(), undefined)
  assert.deepEqual(plain(run.view().operations?.[1]), {
    index: 2,
    kind: 'text',
    title: 'Amount',
    state: 'paused',
    ack: 'pending',
    valueCheck: 'pending',
    effect: 'pending',
  })
  assert.equal(ownedBreakpointsRequested(), 1)
  assert.throws(
    () => run.action('op-3', OPERATION_ACTION),
    /conflict: wrong, repeated or unavailable input/,
  )

  // Act: the learner-visible stop is continued.
  await run.continue('browser', firstStop.pause)
  await waitUntil(() => run.view().operations?.[1]?.state === 'done', 'op 2')
  // Assert
  assert.deepEqual(plain(run.view().operations?.[1]), {
    index: 2,
    kind: 'text',
    title: 'Amount',
    state: 'done',
    ack: 'yes',
    valueCheck: 'passed',
    effect: 'dispatched',
  })
  assert.equal(run.view().status, 'ready')
  assert.equal(offered(), OPERATION_ACTION)

  // Act: operation 3, a click with no stop.
  run.action('op-3', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[2]?.state === 'done', 'op 3')
  assert.equal(run.view().status, 'ready')
  assert.equal(run.view().operations?.[3]?.state, 'not-run')

  // Act: operation 4, the submit, whose stop follows it.
  run.action('op-4', OPERATION_ACTION)
  const lastStop = await waitUntil(
    () => run.view().snapshots[1] && run.view().participants.browser.snapshot,
    'the stop of operation 4',
  )
  // Assert: no operation is left to offer, and a further action is refused.
  assert.equal(offered(), undefined)
  assert.throws(
    () => run.action('op-5', OPERATION_ACTION),
    /conflict: wrong, repeated or unavailable input/,
  )
  await run.continue('browser', lastStop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()

  // Assert
  const view = run.view()
  assert.deepEqual(
    plain(
      view.operations?.map((operation) => [operation.state, operation.effect]),
    ),
    [
      ['done', 'dispatched'],
      ['done', 'dispatched'],
      ['done', 'dispatched'],
      ['done', 'after-verified'],
    ],
  )
  assert.equal(view.finalOutcome, 'demonstrated')
  assert.equal(view.snapshots.length, 2)
  assert.equal(harness.inputsSeen(), 4)
  assert.equal(
    run.action('op-2', OPERATION_ACTION).operationIndex,
    2,
    'a repeated key answers the first receipt',
  )
})

// protects=ENG-1: every stop of an operation is taken before the next operation is offered, and the next one is offered the moment the last of them is continued; fails_when=operation 2 is offered between two stops of operation 1, or is not offered after the last; no_claim=a real debugger (harness)
test('a run offers the next operation only after the last stop declared for the current one is continued', async (context) => {
  // Arrange
  const { run } = await configuredRuntimeHarness(
    context,
    undefined,
    [{ line: 1, column: 7, inspections: [...ENABLED_STOP] }],
    {
      operations: {
        operations: [pending, submit],
        stopOperations: [1, 1],
      },
    },
  )
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const first = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the first stop of operation 1',
  )
  // Act
  await run.continue('browser', first.pause)
  const second = await waitUntil(
    () => run.view().snapshots[1] && run.view().participants.browser.snapshot,
    'the second stop of operation 1',
  )
  // Assert: between the two stops of one operation nothing is offered.
  assert.equal(run.view().nextAction, undefined)
  // Act
  await run.continue('browser', second.pause)
  await waitUntil(() => run.view().status === 'ready', 'ready for operation 2')
  // Assert
  assert.equal(run.view().nextAction, OPERATION_ACTION)
  assert.deepEqual(
    plain(run.view().operations?.map((operation) => operation.state)),
    ['done', 'not-run'],
  )
  run.action('op-2', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'completed', 'the result')
})

// protects=ENG-1/ENG-2: a stop declared for a later operation is not armed while an earlier operation runs, so its line cannot pause the run before its turn; fails_when=the owned breakpoint exists before the operation it follows is sent; no_claim=a real debugger (harness)
test('a stop is armed only when its operation is sent, never while an earlier operation runs', async (context) => {
  // Arrange
  const { run, ownedBreakpointsRequested } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: { operations: [pending, submit], stopOperations: [2] },
    },
  )
  await run.prepare()
  // Act
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  const beforeTurn = ownedBreakpointsRequested()
  run.action('op-2', OPERATION_ACTION)
  await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of operation 2',
  )
  // Assert
  assert.equal(beforeTurn, 0)
  assert.equal(ownedBreakpointsRequested(), 1)
})

// Value: protects=a stop inside an input handler leaves the acknowledgement and the value check pending until it is continued, and an app that then sets the value back does not end the run: the operation is done, and the run says that the control holds something else; fails_when=the record shows the input acknowledged during the pause, or the learner loses the run whose correction they asked about; seam=the harness stands in for the page and its control; no_claim=a real page (configuredOperations.test.ts)
test('an app that sets the typed value back after the stop is continued leaves the run going, and the run says so', async (context) => {
  // Arrange
  const { run } = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [amount],
      stopOperations: [1],
      failValueCheck: ['#amount'],
    },
  })
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop inside the handler',
  )
  // Assert: during the pause neither the acknowledgement nor the value check is known.
  assert.equal(run.view().operations?.[0]?.ack, 'pending')
  assert.equal(run.view().operations?.[0]?.valueCheck, 'pending')
  // Act
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the end')
  // Assert
  const view = run.view()
  assert.deepEqual(plain(view.failures), [])
  assert.deepEqual(plain(view.conditionNotes), [
    'Operation 1 (Amount) was sent, but its control does not hold what was sent: the app changed it.',
  ])
  assert.deepEqual(plain(view.operations?.[0]), {
    index: 1,
    kind: 'text',
    title: 'Amount',
    state: 'done',
    ack: 'yes',
    valueCheck: 'failed',
    effect: 'after-verified',
  })
})

// protects=a chat text sent to a secret control sends nothing and fails the run with SECRET_INPUT_FROM_CHAT, not sent; fails_when=the text reaches the page, or the failure is uncoded or says it was sent; no_claim=the real control (engine tests)
test('chat text into a password control fails the run before anything is typed', async (context) => {
  // Arrange
  const { run, insertedTexts } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [
          {
            kind: 'text',
            title: 'Password',
            selector: '#password',
            text: 'hunter2',
          },
        ],
        stopOperations: [1],
        controls: { '#password': { tagName: 'input', type: 'password' } },
      },
    },
  )
  await run.prepare()
  // Act
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'failed', 'the refusal')
  // Assert
  const view = run.view()
  assert.match(view.failures[0] ?? '', /^SECRET_INPUT_FROM_CHAT: /)
  assert.doesNotMatch(view.failures[0] ?? '', /hunter2/)
  assert.deepEqual(insertedTexts, [])
  assert.equal(view.operationFailure?.sent, 'not-sent')
  assert.equal(view.operationFailure?.sideEffects, 'none')
  assert.equal(
    describeOperationFailureDetails(view.operationFailure).retry,
    'Fix the configuration, then start one new run.',
  )
  assert.equal(view.operations?.[0]?.state, 'failed')
})

// protects=an ask-learner operation is typed with the learner's value, which the run keeps in memory for masking, and the secret frame gate is armed by the operation; fails_when=the value is not typed, the gate stays unarmed, or the value shows in the journal, the view or the failure; no_claim=masking of sinks (another lane); the control is the harness's stand-in
test('an ask-learner operation types the learner value with the frame gate armed and keeps the value out of the journal and the view', async (context) => {
  // Arrange
  const { run, insertedTexts } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [
          {
            kind: 'text',
            title: 'Password',
            selector: '#password',
            secret: 'ask-learner',
          },
        ],
        stopOperations: [1],
        controls: { '#password': { tagName: 'input', type: 'password' } },
      },
    },
  )
  await run.prepare()
  // Act
  run.action('op-1', OPERATION_ACTION, { learnerSecret: 'typed-by-learner' })
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of the password operation',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()
  // Assert
  assert.deepEqual(insertedTexts, ['typed-by-learner'])
  assert.equal(run.secretFrameGate.armed, true)
  assert.equal([...run.learnerSecrets].join(','), 'typed-by-learner')
  const serialized = JSON.stringify({
    view: run.view(),
    events: run.view().events,
  })
  assert.doesNotMatch(serialized, /typed-by-learner/)
})

// protects=ENG-5 and the rerun rule: when the secret gate cannot arm for operation 2 after operation 1 was sent, the run fails as operation 2 (not sent, side effects unknown) with SECRET_BECAME_VISIBLE, nothing is typed and the retry rule is to ask the learner; fails_when=the failure names operation 1 or says sent, reads side effects none (inviting a rerun that repeats operation 1), or the secret is typed; no_claim=a real page (the harness stands in for the gate's observer, which finds a plain text control)
test('a secret gate that cannot arm for operation 2 fails as operation 2, not sent, with unknown side effects and no rerun advice', async (context) => {
  // Arrange
  const { run, insertedTexts } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [
          amount,
          {
            kind: 'text',
            title: 'Password',
            selector: '#password',
            secret: 'ask-learner',
          },
        ],
        stopOperations: [2],
        controls: {
          '#password': {
            tagName: 'input',
            type: 'password',
            observedType: 'text',
          },
        },
      },
    },
  )
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  insertedTexts.length = 0
  // Act
  run.action('op-2', OPERATION_ACTION, { learnerSecret: 'typed-by-learner' })
  await waitUntil(() => run.view().status === 'failed', 'the refusal')
  // Assert
  const view = run.view()
  assert.match(view.failures[0] ?? '', /^SECRET_BECAME_VISIBLE: Operation 2 /)
  assert.deepEqual(plain(view.operationFailure), {
    code: 'SECRET_BECAME_VISIBLE',
    operationIndex: 2,
    path: 'operations[1].selector',
    sent: 'not-sent',
    sideEffects: 'unknown',
    logId: `${run.id}#2`,
  })
  assert.equal(
    describeOperationFailureDetails(view.operationFailure!).retry,
    'Never retry automatically; ask the learner.',
  )
  assert.deepEqual(insertedTexts, [])
})

// protects=an ask-learner operation cannot be reserved without the learner's secret; fails_when=the run accepts the operation and types nothing; no_claim=the learner is asked by the service (service tests)
test('an ask-learner operation without the learner secret is not accepted', async (context) => {
  // Arrange
  const { run } = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [
        {
          kind: 'text',
          title: 'Password',
          selector: '#p',
          secret: 'ask-learner',
        },
      ],
      stopOperations: [1],
    },
  })
  await run.prepare()
  // Act, Assert
  assert.throws(
    () => run.action('op-1', OPERATION_ACTION),
    /conflict: the learner secret was not supplied/,
  )
  assert.equal(run.view().nextAction, OPERATION_ACTION)
})

// protects=a repository-click sent to a version 3 run is not accepted, and a version 3 action sent to a version 1 run is not either; fails_when=either action is taken; no_claim=the service's BUSY answer (service tests)
test('the run of one configuration version refuses the other version’s action', async (context) => {
  // Arrange
  const operationsRun = await configuredRuntimeHarness(context, undefined, [], {
    operations: { operations: [pending], stopOperations: [1] },
  })
  const singleRun = await configuredRuntimeHarness(context)
  await operationsRun.run.prepare()
  await singleRun.run.prepare()
  // Act, Assert
  assert.throws(
    () => operationsRun.run.action('click', 'repository-click'),
    /conflict/,
  )
  assert.throws(
    () => singleRun.run.action('operation', OPERATION_ACTION),
    /conflict/,
  )
})

// Protects from: a chat told that its whole run failed, and starting the flow again, although every stop was explained and only the declared result was not seen, as with an API that refuses a save now and then.
test('a result that never shows ends the run as completed without a verified result, with the last picture and what did not hold', async (context) => {
  // Arrange
  const { run, failAfterWith } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    { operations: { operations: [submit], stopOperations: [1] } },
  )
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop',
  )
  failAfterWith({ conditionIndex: 0, reason: 'not-visible' })
  // Act
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the end')
  await run.stop()
  // Assert
  const view = run.view()
  const [record] = view.operations!
  assert.deepEqual(plain(view.failures), [])
  assert.equal(view.operationFailure, undefined)
  assert.match(
    record?.afterNotMet ?? '',
    /^Operation 1 \(Create Booking\) was sent, but the declared result was not seen: Timed out waiting for configured after conditions: condition 1 .*not-visible/,
  )
  assert.deepEqual(plain(view.unmetDeclarations), [record?.afterNotMet])
  assert.deepEqual([record?.state, record?.effect], ['done', 'dispatched'])
  assert.equal(view.operation?.afterVerified, false)
  assert.equal(view.observed, undefined)
  assert.equal(view.captures.after?.status, 'captured')
  assert.equal(view.finalOutcome, 'not-demonstrated')
})

// Value: protects=the learner from a run that says it ended and that its result was not seen, while the page stands paused in the debugger: it cannot have shown the result yet; fails_when=the run completes as not-demonstrated instead of ending with OPERATION_AFTER_NOT_MET, or takes a last picture of a page that stands still; why_new=only the end with nothing open was tested; seam=the stand-in page, which pauses while its result is read; no_claim=which code a real page is paused in
test('a result that is not seen while the page stands paused still ends the run as failed', async (context) => {
  // Arrange
  const { run, failAfterWith, emitCdpPauseAt } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    { operations: { operations: [submit], stopOperations: [1] } },
  )
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop',
  )
  failAfterWith({ conditionIndex: 0, reason: 'not-visible' }, () =>
    emitCdpPauseAt({
      scriptId: 'actual',
      lineNumber: 0,
      columnNumber: 0,
      functionName: 'configured',
      hitBreakpoints: [],
    }),
  )
  // Act
  await run.continue('browser', stop.pause)
  await waitUntil(
    () => ['completed', 'failed'].includes(run.view().status),
    'the end',
  )
  // Assert
  const view = run.view()
  assert.equal(view.status, 'failed')
  assert.equal(view.operationFailure?.code, 'OPERATION_AFTER_NOT_MET')
  assert.match(
    view.failures[0] ?? '',
    /Operation 1 \(Create Booking\) was sent, but its result could not be confirmed: Timed out waiting for configured after conditions: condition 1 .*not-visible/,
  )
  assert.equal(view.operations?.[0]?.ack, 'yes')
  assert.equal(view.captures.after, undefined)
  assert.equal(view.unmetDeclarations, undefined)
  await run.stop()
})

// Value: protects=the end of a run whose result was not seen, when the page stands for a moment at a pause of the debugger's own just then: the run takes its last picture and says what did not hold; fails_when=that moment ends the run as failed; no_claim=how long the debugger holds a page
test('a result that is not seen ends the run without it also when the page stood paused for a moment then', async (context) => {
  // Arrange
  const { run, failAfterWith, emitCdpPauseAt, manualResume } =
    await configuredRuntimeHarness(context, undefined, [], {
      operations: { operations: [submit], stopOperations: [1] },
    })
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop',
  )
  failAfterWith({ conditionIndex: 0, reason: 'not-visible' }, () => {
    emitCdpPauseAt({
      scriptId: 'other',
      lineNumber: 5,
      columnNumber: 0,
      functionName: 'timer',
      hitBreakpoints: [],
    })
    setTimeout(manualResume, 300)
  })

  // Act
  await run.continue('browser', stop.pause)
  await waitUntil(
    () => ['completed', 'failed'].includes(run.view().status),
    'the end',
  )
  await run.stop()

  // Assert
  const view = run.view()
  assert.deepEqual(plain(view.failures), [])
  assert.equal(view.finalOutcome, 'not-demonstrated')
})

// Value: protects=the learner from the same words while the page still works on the last click: whether it took the click is not known; fails_when=the run reads the declared result before the click was answered and completes without it; why_new=the run with an unanswered click (the test of the click that is never answered) has a result that holds; seam=the stand-in page, which never answers the click and never shows the result; no_claim=a real handler that hangs
test('a result that is not seen before the page answered the last click still ends the run as failed, for the click', async (context) => {
  // Arrange
  const { run, advance, afterReads, failAfterWith, holdContinuation } =
    await configuredRuntimeHarness(context, undefined, [], {
      operations: { operations: [submit], stopOperations: [1] },
    })
  const receipts = holdContinuation()
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop',
  )
  failAfterWith({ conditionIndex: 0, reason: 'not-visible' })
  const continuation = run.continue('browser', stop.pause)
  await receipts.started
  // The debugger acknowledges the continuation; the page never answers the click.
  receipts.dap()
  receipts.cdp()
  receipts.response()
  await continuation
  await waitUntil(() => run.view().status === 'acting', 'the continued stop')
  // Act
  advance(20_000)
  await waitUntil(
    () => ['completed', 'failed'].includes(run.view().status),
    'the end',
  )
  // Assert
  const view = run.view()
  assert.equal(view.status, 'failed')
  assert.equal(
    view.failures[0],
    'Operation 1 was sent, but its input was not acknowledged within 20 s',
  )
  assert.equal(afterReads(), 0)
  assert.equal(view.operations?.[0]?.afterNotMet, undefined)
  assert.equal(view.unmetDeclarations, undefined)
  await run.stop()
})

// Protects from: the last operation's own proven effect being taken back, or blamed, because the run's result did not show.
test('a last operation whose own after held keeps that effect when the result of the run does not show', async (context) => {
  // Arrange
  const lastWithAfter: RepositoryOperation = {
    ...submit,
    after: [{ kind: 'visible', selector: '#own' }],
  }
  const { run, failAfterWith } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    { operations: { operations: [lastWithAfter], stopOperations: [1] } },
  )
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop',
  )
  failAfterWith({ conditionIndex: 0, reason: 'not-visible' })
  // Act
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the end')
  // Assert
  const [record] = run.view().operations!
  assert.equal(record?.effect, 'after-verified')
  assert.match(
    record?.afterNotMet ?? '',
    /the declared result was not seen: .*configured after conditions/,
  )
  assert.equal(run.view().operation?.afterVerified, false)
})

// protects=the learner reading which condition of the last operation did not hold; fails_when=the end names no condition, names the run-level conditions, or claims the effect; no_claim=Chrome's rendering of the conditions (the harness page answers the read)
test('a last operation whose own after never holds ends the run without a verified result, naming the condition of that operation', async (context) => {
  // Arrange
  const operationWithAfter: RepositoryOperation = {
    ...amount,
    after: [
      { kind: 'visible', selector: '#first' },
      { kind: 'visible', selector: '#second' },
    ],
  }
  const { run, failOperationAfterWith } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [submit, operationWithAfter],
        stopOperations: [1],
      },
    },
  )
  await run.prepare()
  failOperationAfterWith(2, { conditionIndex: 1, reason: 'not-visible' })
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of operation 1',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'ready', 'operation 1')
  // Act
  run.action('op-2', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'completed', 'the end')
  // Assert
  const view = run.view()
  assert.equal(
    view.operations?.[1]?.afterNotMet,
    "Operation 2 (Amount) was sent and confirmed, but its own after did not hold: Timed out waiting for the operation's after conditions: condition 2 not-visible",
  )
  assert.equal(view.operations?.[1]?.effect, 'dispatched')
  assert.equal(view.operation?.afterVerified, false)
  assert.equal(view.captures.after?.status, 'captured')
})

// protects=only the wait for an operation's own after conditions maps to OPERATION_AFTER_NOT_MET: a failure whose text merely mentions after conditions, before the input, is RUN_FAILED_UNEXPECTEDLY, not sent; fails_when=an error is classified by its words, so a transport failure before the input reads as a result that did not show; no_claim=a real transport (the harness page throws while resolving the control)
test('a failure before the input that mentions after conditions in its text is an unexpected failure, not a missing result', async (context) => {
  // Arrange
  const { run, insertedTexts } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [amount],
        stopOperations: [1],
        selectControlFailsWith: 'lookup of the after conditions failed',
      },
    },
  )
  await run.prepare()
  // Act
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'failed', 'the failure')
  // Assert
  const view = run.view()
  assert.match(view.failures[0] ?? '', /^RUN_FAILED_UNEXPECTEDLY: /)
  assert.equal(view.operationFailure?.sent, 'not-sent')
  assert.deepEqual(insertedTexts, [])
})

// protects=an adapter pause that does not retire within the bound fails the run as RUN_FAILED_UNEXPECTEDLY with the operation's log id, sent because the input was dispatched, never as a missing result; fails_when=the wait for adapter pauses is reported as OPERATION_AFTER_NOT_MET; no_claim=a real debugger (the test marks the browser participant paused without an announced stop)
test('an adapter pause that never retires fails the operation as an unexpected failure, not a missing result', async (context) => {
  // Arrange
  const { run, advance } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [amount, submit],
        stopOperations: [2],
      },
    },
  )
  await run.prepare()
  const participants = Reflect.get(run, 'participants') as {
    browser: { unannouncedPause: boolean }
  }
  participants.browser.unannouncedPause = true
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(
    () => run.view().operations?.[0]?.ack === 'yes',
    'the acknowledged input',
  )
  // Act
  advance(20_000)
  await waitUntil(() => run.view().status === 'failed', 'the failure')
  // Assert
  const view = run.view()
  assert.match(view.failures[0] ?? '', /^RUN_FAILED_UNEXPECTEDLY: /)
  assert.deepEqual(plain(view.operationFailure), {
    code: 'RUN_FAILED_UNEXPECTEDLY',
    operationIndex: 1,
    sent: 'sent',
    sideEffects: 'unknown',
    logId: `${run.id}#1`,
  })
})

// protects=a stop that arrives while the last stop of operation 1 is being continued, and belongs to no declared stop of operation 1, fails the run as an unexpected or additional stop before operation 1 settles; fails_when=the queued stop is silently dropped, so the run offers operation 2 or later fails with a misleading result message; no_claim=a real debugger (the harness reports the pause at the column of the stop declared for operation 2)
test('a stop queued while the last stop of an operation is continued fails the run as an unexpected stop', async (context) => {
  // Arrange
  const { run, holdContinuation, emitDapStopOnly } =
    await configuredRuntimeHarness(
      context,
      undefined,
      [{ line: 1, column: 7, inspections: [...ENABLED_STOP] }],
      {
        operations: {
          operations: [amount, submit],
          stopOperations: [1, 2],
          controls: { ...NUMBER_CONTROLS },
        },
      },
    )
  const receipts = holdContinuation()
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const firstStop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of operation 1',
  )
  const continuation = run
    .continue('browser', firstStop.pause)
    .catch(() => undefined)
  await receipts.started
  // Act: a debugger stop of the same participant arrives after the continuation's DAP receipt and before operation 2 was sent.
  receipts.dap()
  emitDapStopOnly()
  receipts.cdp()
  receipts.input()
  receipts.response()
  await continuation
  await waitUntil(() => run.view().status === 'failed', 'the failure')
  // Assert
  const view = run.view()
  assert.match(
    view.failures.join('\n'),
    /Unexpected or additional browser stop invalidated the declared operation/,
  )
  assert.notEqual(view.operations?.[0]?.state, 'done')
})

// protects=E4: a full document load between operations ends a Next run with NAVIGATION_BEFORE_LAST_OPERATION, while the entry load and a load after the last operation are not failures; fails_when=a load before the last operation is followed silently, or the entry load fails the run; no_claim=Chrome's real frameNavigated events (harness reports them)
test('a document load after operation 1 of 2 ends the run, and the entry load does not', async (context) => {
  // Arrange
  const { run, reloadPage } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [choose, pending],
        stopOperations: [2],
        controls: ATTENDEE_CONTROLS,
      },
    },
  )
  await run.prepare()
  // The entry page's own load.
  reloadPage()
  assert.equal(run.view().status, 'ready')
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  // Act
  reloadPage()
  await waitUntil(() => run.view().status === 'failed', 'the failure')
  // Assert
  assert.match(
    run.view().failures[0] ?? '',
    /^NAVIGATION_BEFORE_LAST_OPERATION: The page loaded a new document after operation 1 and before operation 2 could be sent/,
  )
  assert.equal(run.view().operationFailure?.sent, 'sent')
})

/**
 * Runs two operations with a page stop inside each, up to the last one's input, whose stop the old page does not reach: that operation loads a new document.
 * @param context - The test.
 * @param options - The adapter of the run; a Next one by default.
 * @returns The harness, right after the page received the last operation's input.
 * @example const harness = await runUpToLastInput(context, { adapter: 'vite-dev' })
 */
async function runUpToLastInput(
  context: Parameters<typeof configuredRuntimeHarness>[0],
  options: { adapter?: 'vite-dev' } = {},
) {
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    [{ line: 1, column: 7, inspections: [...ENABLED_STOP] }],
    {
      ...options,
      operations: { operations: [pending, submit], stopOperations: [1, 2] },
    },
  )
  await harness.run.prepare()
  // The stand-in page reports its entry page's own load by itself only for Vite.
  if (!options.adapter) harness.reloadPage()
  harness.run.action('op-1', OPERATION_ACTION)
  const first = await waitUntil(
    () => harness.run.view().participants.browser.snapshot,
    'the stop of operation 1',
  )
  await harness.run.continue('browser', first.pause)
  await waitUntil(
    () => harness.run.view().operations?.[0]?.state === 'done',
    'op 1',
  )
  harness.suppressInputPause()
  harness.run.action('op-2', OPERATION_ACTION)
  await waitUntil(() => harness.inputsSeen() === 2, 'the input of operation 2')
  return { harness, firstPause: first.pause }
}

/** Waits for the pause after the one that was shown, or for the run's failure. @example await nextPauseOf(harness, firstPause) */
function nextPauseOf(
  harness: Awaited<ReturnType<typeof runUpToLastInput>>['harness'],
  shown: { generation: number },
) {
  return waitUntil(() => {
    const view = harness.run.view()
    if (view.failures.length) throw new Error(view.failures.join('; '))
    const { snapshot } = view.participants.browser
    return snapshot && snapshot.pause.generation !== shown.generation
      ? snapshot
      : undefined
  }, 'the stop of operation 2')
}

for (const [name, options] of [
  ['a Next run', {}],
  ['a Vite run', { adapter: 'vite-dev' }],
] as const) {
  // protects=a learner's question about what a page does when it is opened again: the last operation sends a form or follows a link, the new document parses the same files under new ids, and its stop pauses there; fails_when=the same text under a new script id counts as a changed source, or a Vite page's own navigation counts as a reload; no_claim=Chrome's real events (their order and reasons were measured in Chrome)
  test(`a stop of the last operation pauses in the page that operation opened, in ${name}`, async (context) => {
    // Arrange
    const { harness, firstPause } = await runUpToLastInput(context, options)
    // Act
    harness.loadNextPage('formSubmissionGet', 'second')
    harness.emitPause(7, 1)
    const second = await nextPauseOf(harness, firstPause)
    await harness.run.continue('browser', second.pause)
    await waitUntil(
      () => harness.run.view().operations?.[1]?.state === 'done',
      'op 2',
    )
    // Assert
    const view = harness.run.view()
    assert.deepEqual(plain(view.failures), [])
    assert.equal(
      view.events.filter(
        (event) => event.type === 'page.navigated-after-last-operation',
      ).length,
      1,
    )
  })
}

// protects=the shown code is the code that ran, also in the page the last operation opened; fails_when=the new document's module is taken without comparing its text; no_claim=a rebuild between the two documents
test('a page opened by the last operation that runs other code for the next stop ends the run', async (context) => {
  // Arrange
  const { harness } = await runUpToLastInput(context)
  harness.replaceExecutedModule('const enabled = false')
  // Act
  harness.loadNextPage('anchorClick', 'second')
  await waitUntil(() => harness.run.view().status === 'failed', 'the failure')
  // Assert
  assert.match(
    harness.run.view().failures.join('\n'),
    /differs from its sealed bundle \(checked in the page an operation loaded\)/,
  )
})

// protects=the result of a click is never claimed after Vite itself reloaded the page and its state was lost; fails_when=every load after the last operation counts as its result; no_claim=Vite's dependency optimizer
test("a Vite page that reloads itself after the last operation leaves that operation's result unknown", async (context) => {
  // Arrange
  const { harness } = await runUpToLastInput(context, { adapter: 'vite-dev' })
  // Act
  harness.loadNextPage('reload', 'second')
  await waitUntil(() => harness.run.view().status === 'failed', 'the failure')
  // Assert
  assert.match(
    harness.run.view().failures[0] ?? '',
    /^VITE_PAGE_RELOADED: The page reloaded after the click was sent/,
  )
})

// protects=CEO-R7/DX-5: one structured Output line per operation event, each carrying the log id of its operation, and none holding a typed value; fails_when=a line leaks the learner's secret or the declared text, or a refusal has no line with its log id; no_claim=the editor's Output channel (the line sink is injected)
test('the Output lines of a run name each operation by its log id and hold no typed value', async (context) => {
  // Arrange
  const lines: { level: string; text: string }[] = []
  const now = Date.now()
  const { run } = await configuredRuntimeHarness(
    context,
    {
      signal: new AbortController().signal,
      deadlineAt: now + 600_000,
      preparationDeadlineAt: now + 90_000,
      runId: 'service-run-1',
      outputLog: (line) => lines.push(line),
    },
    [],
    {
      operations: {
        operations: [
          {
            kind: 'text',
            title: 'Email',
            selector: '#email',
            text: 'declared-text',
          },
          {
            kind: 'text',
            title: 'Password',
            selector: '#password',
            secret: 'ask-learner',
          },
        ],
        stopOperations: [2],
        controls: { '#password': { tagName: 'input', type: 'password' } },
      },
    },
  )
  await run.prepare()
  // Act
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  run.action('op-2', OPERATION_ACTION, { learnerSecret: 'typed-by-learner' })
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of operation 2',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  // Assert
  const text = lines.map((line) => line.text).join('\n')
  assert.match(
    text,
    /Run service-run-1: operation 1\/2 sending \(text\) \[log service-run-1#1\]/,
  )
  assert.match(
    text,
    /Run service-run-1: operation 2\/2 done \(after-verified\) \[log service-run-1#2\]/,
  )
  assert.doesNotMatch(text, /typed-by-learner|declared-text/)
})

// protects=the run's aggregate operation receipt only moves forward: once operation 1 is acknowledged, starting operation 2 does not take the acknowledgement back, so a checkpoint saved during operation 2's stop passes the library's checkpoint rule; fails_when=accepting a later operation resets inputAcknowledged to false; no_claim=the library save itself (assertStudyCheckpoint compares exactly this field); the page and debugger are the controlled harness
test('accepting operation 2 keeps the acknowledgement of operation 1 in the aggregate receipt', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    [{ line: 1, column: 7, inspections: [...ENABLED_STOP] }],
    {
      operations: {
        operations: [choose, amount],
        stopOperations: [2, 2],
        controls: { ...ATTENDEE_CONTROLS, ...NUMBER_CONTROLS },
      },
    },
  )
  const { run } = harness
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  const afterFirst = plain(run.view().operation)
  // Act
  run.action('op-2', OPERATION_ACTION)
  await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of operation 2',
  )
  const duringSecond = plain(run.view().operation)
  // Assert
  assert.equal(afterFirst?.inputAcknowledged, true)
  assert.equal(duringSecond?.inputAcknowledged, true)
  assert.equal(plain(run.view().operations?.[1])?.ack, 'pending')
})

// protects=a choose whose page call applied nothing is refused unsent and its record is never acknowledged; fails_when=the record reads ack yes while the failure says not-sent; no_claim=a real select (the harness page answers the unapplied value)
test('a choose the page did not apply leaves the operation unacknowledged and the failure not-sent', async (context) => {
  // Arrange
  const { run } = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [choose],
      stopOperations: [1],
      controls: ATTENDEE_CONTROLS,
      unappliedNativeValue: ['#attendee'],
    },
  })
  await run.prepare()
  // Act
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop inside the handler',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'failed', 'the refusal')
  // Assert
  const view = run.view()
  assert.equal(view.operationFailure?.sent, 'not-sent')
  assert.equal(view.operations?.[0]?.ack, 'pending')
  assert.equal(view.operations?.[0]?.valueCheck, 'pending')
})

// protects=a stop that began cleanup lets no operation input out, even while the recording drains for its bounded time; fails_when=an operation accepted during the drain types its text after cleanup.started; no_claim=the recording's seal (viewport tests) and a real page: the harness holds the drain and records the inserts
test('an operation offered while a stop drains the recording sends nothing', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    holdRecordingHistoryEnd: true,
    operations: {
      operations: [amount],
      stopOperations: [1],
      controls: NUMBER_CONTROLS,
    },
  })
  const { run, insertedTexts } = harness
  await run.prepare()
  // Act: the stop begins and waits on the drain, then the agent offers the operation.
  const stopping = run.stop()
  try {
    run.action('op-1', OPERATION_ACTION)
  } catch {
    // The run refuses the operation once cleanup began; either way nothing may be typed.
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
  harness.releaseRecordingHistoryEnd()
  await stopping
  // Assert
  assert.deepEqual(insertedTexts, [])
  assert.equal(run.view().operations?.[0]?.state, 'not-run')
})

// protects=the deadline of an operation that expires before its input was sent saying the input was not sent; fails_when=the text says the input was sent or blames the declared stop's line although nothing reached the page; no_claim=a slow page or verification: the harness clock expires the deadline in the turn the operation was accepted in
test('an operation deadline that expires before the input was sent ends the run saying operation 1 was accepted but its input was not sent', async (context) => {
  // Arrange
  const { run, advance, inputsSeen } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    { operations: { operations: [submit], stopOperations: [1] } },
  )
  await run.prepare()
  // Act: the deadline expires in the same turn the operation was accepted in, before its input could be dispatched.
  run.action('op-1', OPERATION_ACTION)
  advance(20_000)
  await waitUntil(() => run.view().status === 'failed', 'the failure')
  await run.stop()
  // Assert
  assert.equal(
    run.view().failures[0],
    'Operation 1 was accepted, but its input was not sent within 20 s',
  )
  assert.equal(inputsSeen(), 0)
})

// protects=a run whose only stop its click ran past still observing its result, with no observation of code and the stop named as not reached after operation 2; fails_when=the run ends as failed, the text names operation 1, or a run without any pause cannot complete; no_claim=a real handler that skips the line: the harness page answers the click at once without a pause
test('a run whose only stop its click runs past observes its result and names the stop as not reached after operation 2', async (context) => {
  // Arrange
  const { run, advance, suppressInputPause } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [choose, submit],
        stopOperations: [2],
        controls: ATTENDEE_CONTROLS,
      },
    },
  )
  suppressInputPause()
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  run.action('op-2', OPERATION_ACTION)
  await waitUntil(
    () => run.view().operations?.[1]?.ack === 'yes',
    'the acknowledged click of operation 2',
  )
  // Act: 20 s pass after operation 2 was accepted.
  advance(20_000)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()
  // Assert
  assert.equal(
    run.view().stopsNotReached?.[0]?.reason,
    'Declared stop src/theme.ts:1 was not reached in the 20 s after operation 2 was accepted.',
  )
  assert.equal(run.view().finalOutcome, 'partial')
  assert.equal(run.view().snapshots.length, 0)
})

// protects=the deadline of an operation whose input the page never answers after its last stop was continued saying the input was sent but not acknowledged; fails_when=the text says the input was not sent or blames the stop that already paused; no_claim=a real handler that hangs: the harness holds the page's answer to the click and delivers the continuation's other three receipts
test('an operation whose click is never answered after its stop was continued ends the run saying operation 1 was sent but its input was not acknowledged', async (context) => {
  // Arrange
  const { run, advance, holdContinuation } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    { operations: { operations: [submit], stopOperations: [1] } },
  )
  const receipts = holdContinuation()
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of operation 1',
  )
  const continuation = run.continue('browser', stop.pause)
  await receipts.started
  // The debugger acknowledges the continuation in all three ways; the page never answers the click.
  receipts.dap()
  receipts.cdp()
  receipts.response()
  await continuation
  await waitUntil(() => run.view().status === 'acting', 'the continued stop')
  // Act: 20 s pass after the continuation.
  advance(20_000)
  await waitUntil(() => run.view().status === 'failed', 'the failure')
  await run.stop()
  // Assert
  assert.equal(
    run.view().failures[0],
    'Operation 1 was sent, but its input was not acknowledged within 20 s',
  )
  assert.equal(run.view().operations?.[0]?.ack, 'pending')
})

// protects=the deadline of an operation whose declared stop paused the page without the debugger announcing it naming that stop and where the page is paused, never that its line did not run; fails_when=the text says the stop was not hit or names no paused place; no_claim=a real debugger that drops its stopped event: the harness reports the runtime's pause alone
test('a stop of operation 1 whose pause the debugger never announces ends the run naming the declared stop and the place the page is paused at', async (context) => {
  // Arrange
  const { run, advance, inputsSeen, withholdInputStopAnnouncement } =
    await configuredRuntimeHarness(context, undefined, [], {
      operations: { operations: [submit], stopOperations: [1] },
    })
  withholdInputStopAnnouncement()
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => inputsSeen() === 1, 'the click that pauses the page')
  // Act: 20 s pass after operation 1 was accepted.
  advance(20_000)
  await waitUntil(() => run.view().status === 'failed', 'the failure')
  await run.stop()
  // Assert
  assert.equal(
    run.view().failures[0],
    'Operation 1 reached no verified pause: declared stop src/theme.ts:1 is paused at src/theme.ts:1, but the debugger did not announce that stop within 20 s of the accepted action',
  )
  assert.equal(run.view().snapshots.length, 0)
})

// protects=the harness records every Input.* CDP request of a run so the saved-session lanes can assert that a refusal sends none; fails_when=inputRequests misses the typed text request or records a non-Input method; no_claim=the saved-session behavior itself
test('the runtime harness records the Input requests of a typed operation', async (context) => {
  // Arrange
  const { run, inputRequests } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [
          {
            kind: 'text',
            title: 'Password',
            selector: '#password',
            secret: 'ask-learner',
          },
        ],
        stopOperations: [1],
        controls: { '#password': { tagName: 'input', type: 'password' } },
      },
    },
  )
  await run.prepare()
  // Act
  run.action('op-1', OPERATION_ACTION, { learnerSecret: 'typed-by-learner' })
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of the password operation',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()
  // Assert
  assert.deepEqual(inputRequests, ['Input.insertText'])
})
