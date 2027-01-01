import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { describeOperationFailureDetails } from '../utils/describeOperationFailureDetails'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'

const OPERATION_ACTION = 'repository-operation'

/** Copies a value out of the run module's realm so a strict deep comparison takes it for this realm's. @example plain(run.view().operationFailure) */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}
const open: RepositoryOperation = {
  kind: 'click',
  title: 'Open',
  selector: '#open',
}
const palette: RepositoryOperation = {
  kind: 'press',
  title: 'Open palette',
  key: 'Control+k',
  after: [{ kind: 'visible', selector: '#palette' }],
}
const submit: RepositoryOperation = {
  kind: 'click',
  title: 'Create Booking',
  selector: 'button[type=submit]',
}

// Value: protects=AC1/AC2: a press between two clicks is sent after the first and before the last, as one key down then one key up; fails_when=the press is skipped, sent twice, sent before the first click is done or releases the key before pressing it; no_claim=a real browser (harness stands in for the page; pressOperation.test.ts uses real Chrome)
test('a press between two clicks sends one key down then one key up in operation order', async (context) => {
  // Arrange
  const { run, keys, mouse } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [open, palette, submit],
        stopOperations: [3],
      },
    },
  )
  await run.prepare()
  // Act
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  run.action('op-2', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[1]?.state === 'done', 'op 2')
  const mouseEventsBeforeLast = mouse.length
  run.action('op-3', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop inside the last click',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().operations?.[2]?.state === 'done', 'op 3')
  // Assert
  assert.deepEqual(plain(keys), [
    { type: 'keyDown', key: 'k' },
    { type: 'keyUp', key: 'k' },
  ])
  assert.equal(mouseEventsBeforeLast, 2)
  assert.equal(mouse.length, 4)
})

// Value: protects=D15: a stop armed after the press pauses inside the key handler, so the acknowledgement stays pending until the learner continues and then the press is done; fails_when=the press is acknowledged while the page is paused or never finishes after the continue; no_claim=a real debugger (harness)
test('a stop inside the key handler keeps the press unacknowledged until it is continued', async (context) => {
  // Arrange
  const { run } = await configuredRuntimeHarness(context, undefined, [], {
    operations: { operations: [palette], stopOperations: [1] },
  })
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop inside the key handler',
  )
  // Assert: during the pause the key is sent but not acknowledged.
  assert.equal(run.view().operations?.[0]?.ack, 'pending')
  // Act
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'done')
  // Assert
  assert.equal(run.view().operations?.[0]?.ack, 'yes')
})

// Protects from: a run that ends, or claims the effect, when the app ignored a key; the chat reads which condition did not hold and goes on or stops.
test('an ignored key leaves the run ready for the next operation and names the condition that did not hold; as the last operation it ends the run without a verified result', async (context) => {
  // Arrange
  const ignoringKeys = (operations: RepositoryOperation[]) =>
    configuredRuntimeHarness(context, undefined, [], {
      operations: {
        operations,
        stopOperations: [operations.length],
        press: { dropKeys: true },
      },
    })
  const between = await ignoringKeys([palette, submit])
  const atTheEnd = await ignoringKeys([open, palette])
  await between.run.prepare()
  await atTheEnd.run.prepare()
  between.failOperationAfterWith(1, {
    conditionIndex: 0,
    reason: 'selector-missing',
  })
  atTheEnd.failOperationAfterWith(2, {
    conditionIndex: 0,
    reason: 'selector-missing',
  })
  atTheEnd.suppressInputPause()

  // Act
  between.run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => between.run.view().status === 'ready', 'operation 1')
  atTheEnd.run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => atTheEnd.run.view().status === 'ready', 'operation 1')
  atTheEnd.run.action('op-2', OPERATION_ACTION)
  await waitUntil(
    () => atTheEnd.run.view().operations?.[1]?.ack === 'yes',
    'the last key',
  )
  atTheEnd.advance(20_000)
  await waitUntil(() => atTheEnd.run.view().status === 'completed', 'the end')

  // Assert
  const [press] = between.run.view().operations!
  assert.equal(press?.state, 'done')
  assert.equal(press?.effect, 'dispatched')
  assert.match(
    press?.afterNotMet ?? '',
    /^Operation 1 \(Open palette\) was sent and acknowledged by the browser, but its own after did not hold, so the page may have ignored the key: /,
  )
  assert.match(
    atTheEnd.run.view().operations?.[1]?.afterNotMet ?? '',
    /^Operation 2 \(Open palette\) was sent and acknowledged by the browser, .*the page may have ignored the key: /,
  )
  assert.equal(atTheEnd.run.view().operation?.afterVerified, false)
})

// Value: protects=D30: a press whose own after already holds is refused before the key, because the result could not prove the key caused it; fails_when=the key is sent anyway or the refusal lacks the reason and path; no_claim=the page's real conditions (harness)
test('a press whose after already holds is refused with nothing sent', async (context) => {
  // Arrange
  const { run, suppressInputPause, keys } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [open, palette, submit],
        stopOperations: [3],
        press: { afterHoldsFromStart: true },
      },
    },
  )
  await run.prepare()
  // The declared stop is only the run's requirement: the page runs past it.
  suppressInputPause()
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  // Act
  run.action('op-2', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'failed', 'the refusal')
  // Assert
  const view = run.view()
  assert.match(view.failures[0] ?? '', /^INPUT_NOT_ACCEPTED: /)
  assert.deepEqual(plain(view.operationFailure), {
    code: 'INPUT_NOT_ACCEPTED',
    operationIndex: 2,
    path: 'operations[1].after',
    reason: 'press-after-already-holds',
    sent: 'not-sent',
    sideEffects: 'unknown',
    logId: `${run.id}#2`,
  })
  assert.deepEqual(keys, [])
})

// Value: protects=AC2/D13: a verified press is recorded without a value check and with its effect verified by after; fails_when=the record claims a value check or leaves the effect pending; no_claim=a real browser (harness)
test('a completed press is recorded with no value check and its effect verified by after', async (context) => {
  // Arrange
  const { run } = await configuredRuntimeHarness(context, undefined, [], {
    operations: { operations: [palette], stopOperations: [1] },
  })
  await run.prepare()
  // Act
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop inside the key handler',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  // Assert
  assert.deepEqual(plain(run.view().operations?.[0]), {
    index: 1,
    kind: 'press',
    title: 'Open palette',
    state: 'done',
    ack: 'yes',
    valueCheck: 'n/a',
    effect: 'after-verified',
  })
})

/** The description of a focused text field, as the page gives it for a key without a selector. */
const focusedSearchField = {
  ready: true,
  tagName: 'input',
  type: 'text',
  name: 'q',
  id: 'q',
  autocomplete: '',
  isTextEntry: true,
  isInFrame: false,
  isFocused: true,
}

// Protects from: a chat that starts the whole run over because a Tab key without a selector would have gone to the text field it had just filled.
test('a key refused because it would go to a text field leaves the run open, and the same operation with the field as its corrected selector sends it once', async (context) => {
  // Arrange
  const { run, keys, suppressInputPause } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [open, palette, submit],
        stopOperations: [3],
        press: { focus: focusedSearchField },
      },
    },
  )
  await run.prepare()
  suppressInputPause()
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')

  // Act
  run.action('op-2', OPERATION_ACTION)
  const refused = await waitUntil(
    () => run.view().operationRefused,
    'the refusal',
  )
  const waiting = run.view()
  const keysAfterRefusal = keys.length
  run.action('op-2b', OPERATION_ACTION, { correctedSelector: '#q' })
  await waitUntil(() => run.view().operations?.[1]?.state === 'done', 'op 2')

  // Assert
  assert.deepEqual(plain(refused), {
    operationIndex: 2,
    code: 'INPUT_NOT_ACCEPTED',
    reason: 'press-focus-in-text-entry',
    path: 'operations[1]',
    message:
      'Operation 2 (Open palette) was not sent: the key would go to the focused <input type="text" id="q" name="q">, a text-entry control. Declare operations[1].selector as that control if the key is meant for it; otherwise add an earlier click on a non-text element to move focus away.',
    sent: 'not-sent',
    next: 'Nothing was sent and the run is ready for operation 2. Do not start a new run for another selector: call codebook_action with action repository-operation, a new key and correctedSelector, the selector of the control this operation is meant for. Everything else of the operation stays as declared. If no selector can do it, stop the run.',
  })
  assert.equal(waiting.status, 'ready')
  assert.equal(waiting.nextAction, 'repository-operation')
  assert.deepEqual(plain(waiting.failures), [])
  assert.deepEqual(plain(waiting.operations?.[1]), {
    index: 2,
    kind: 'press',
    title: 'Open palette',
    state: 'not-run',
    ack: 'pending',
    valueCheck: 'n/a',
    effect: 'pending',
  })
  assert.equal(keysAfterRefusal, 0)
  assert.deepEqual(plain(keys), [
    { type: 'keyDown', key: 'k' },
    { type: 'keyUp', key: 'k' },
  ])
  assert.equal(run.view().operationRefused, undefined)
  assert.equal(run.view().operations?.[1]?.correctedSelector, '#q')
})

// Value: protects=the chance to correct a refused operation when the page stands for a moment at a pause of the debugger's own just then; fails_when=that moment ends the run as failed, and the chat starts the whole flow again; no_claim=how long the debugger holds a page
test('a refused key leaves the run open also when the page stood paused for a moment then', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [palette, submit],
      stopOperations: [2],
      press: { focus: focusedSearchField },
    },
  })
  const { run } = harness
  await run.prepare()
  const reopen = run['reopenRefusedOperation'].bind(run)
  run['reopenRefusedOperation'] = (...refusal): Promise<boolean> => {
    harness.emitCdpPauseAt({
      scriptId: 'other',
      lineNumber: 5,
      columnNumber: 0,
      functionName: 'timer',
      hitBreakpoints: [],
    })
    setTimeout(harness.manualResume, 300)
    return reopen(...refusal)
  }

  // Act
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().status !== 'acting', 'the refusal')

  // Assert
  assert.deepEqual(plain(run.view().failures), [])
  assert.equal(run.view().status, 'ready')
  assert.equal(run.view().operationRefused?.operationIndex, 1)
})

// Protects from: a correction that sends an operation the run never refused somewhere else than the learner's chat declared it.
test('a corrected selector is refused while no refused operation waits for one', async (context) => {
  // Arrange
  const { run, mouse } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: { operations: [open, submit], stopOperations: [2] },
    },
  )
  await run.prepare()

  // Act and Assert
  assert.throws(
    () => run.action('op-1', OPERATION_ACTION, { correctedSelector: '#other' }),
    { message: 'conflict: no refused operation waits for a correction' },
  )
  assert.equal(run.view().status, 'ready')
  assert.equal(mouse.length, 0)
})

// Value: protects=D24: the closed reason of a press refusal reaches the run's operationFailure and the error details an agent reads; fails_when=the reason is dropped on either path; no_claim=the MCP transport (service tests)
test('the reason of a press refusal that no selector settles appears in the run failure and in the error details', async (context) => {
  // Arrange
  const { run } = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [palette],
      stopOperations: [1],
      press: { afterHoldsFromStart: true },
    },
  })
  await run.prepare()
  // Act
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'failed', 'the refusal')
  // Assert
  const failure = run.view().operationFailure!
  assert.equal(failure.reason, 'press-after-already-holds')
  assert.equal(
    describeOperationFailureDetails(failure).reason,
    'press-after-already-holds',
  )
})

// Value: protects=D25: a page that is paused when the press is due gets no key and the run fails as RUN_FAILED_UNEXPECTEDLY, not sent; fails_when=the key is sent into a paused page or the failure says it was sent; no_claim=a real debugger (harness)
test('a paused page at the press refuses the key as RUN_FAILED_UNEXPECTEDLY with nothing sent', async (context) => {
  // Arrange
  const { run, suppressInputPause, keys, emitPause } =
    await configuredRuntimeHarness(context, undefined, [], {
      operations: {
        operations: [open, palette, submit],
        stopOperations: [3],
      },
    })
  await run.prepare()
  // The declared stop is only the run's requirement: the page runs past it.
  suppressInputPause()
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  // Act: the page pauses on its own before the press is sent.
  emitPause(1, 1, false)
  run.action('op-2', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'failed', 'the refusal')
  // Assert
  assert.match(run.view().failures[0] ?? '', /^RUN_FAILED_UNEXPECTEDLY: /)
  assert.equal(run.view().operationFailure?.sent, 'not-sent')
  assert.deepEqual(keys, [])
})

// Value: protects=D25/E1 d: a browser pause the run received over CDP before the debugger's stopped event keeps the key release waiting until the page runs again, so no key is lost into a paused page; fails_when=the keyUp is sent while the page is paused by such a pause (the stand-in page then records it as lost); no_claim=a real debugger (harness)
test('a browser pause received before the debugger stopped event keeps the key release waiting', async (context) => {
  // Arrange
  const {
    run,
    suppressInputPause,
    keys,
    lostKeys,
    emitDapStopOnly,
    pagePausedReads,
  } = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [palette],
      stopOperations: [1],
      press: { pausesAfterKeyDown: true },
    },
  })
  await run.prepare()
  // The declared stop is only the run's requirement: the page pauses itself after the key down.
  suppressInputPause()
  // Act: the page pauses over CDP only, so the key release has time to be sent.
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => keys.length >= 1, 'the key down')
  // The release wait polls the pause state; three more polls prove it saw the pause and still held the key.
  const readsAtKeyDown = pagePausedReads()
  await waitUntil(
    () => pagePausedReads() >= readsAtKeyDown + 3,
    'three pause polls of the key release wait',
  )
  const keysWhilePaused = keys.length
  emitDapStopOnly()
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of the key handler',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  // Assert
  assert.equal(keysWhilePaused, 1)
  assert.deepEqual(plain(keys), [
    { type: 'keyDown', key: 'k' },
    { type: 'keyUp', key: 'k' },
  ])
  assert.deepEqual(plain(lostKeys), [])
})

// Value: protects=D25/E1 d (B1): a browser pause received over CDP while the run waits for its first operation, with no debugger stopped event, still refuses the press as RUN_FAILED_UNEXPECTEDLY with nothing sent; fails_when=browserIsPaused ignores a pause held only while idle, so the key goes into the paused page; no_claim=a real debugger (harness)
test('a browser pause held while the run is idle refuses the first press as RUN_FAILED_UNEXPECTEDLY with nothing sent', async (context) => {
  // Arrange
  const { run, suppressInputPause, keys, emitPause } =
    await configuredRuntimeHarness(context, undefined, [], {
      operations: { operations: [palette, submit], stopOperations: [2] },
    })
  await run.prepare()
  suppressInputPause()
  // Act: the page pauses before operation 1; no stopped event ever follows.
  emitPause(1, 1, false)
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'failed', 'the refusal')
  // Assert
  assert.match(run.view().failures[0] ?? '', /^RUN_FAILED_UNEXPECTEDLY: /)
  assert.equal(run.view().operationFailure?.sent, 'not-sent')
  assert.deepEqual(keys, [])
})

// Value: protects=B1: the idle browser pause stops blocking the press once the page resumes; fails_when=the pause flag is never cleared by Debugger.resumed and the press stalls or fails; no_claim=a real debugger (harness)
test('a press is sent after the page resumed from a browser pause held while the run was idle', async (context) => {
  // Arrange
  const { run, suppressInputPause, keys, emitPause, emitCdpResume } =
    await configuredRuntimeHarness(context, undefined, [], {
      operations: { operations: [palette, submit], stopOperations: [2] },
    })
  await run.prepare()
  suppressInputPause()
  emitPause(1, 1, false)
  // Act
  emitCdpResume()
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  // Assert
  assert.deepEqual(plain(keys), [
    { type: 'keyDown', key: 'k' },
    { type: 'keyUp', key: 'k' },
  ])
})

// Value: protects=OCR1-4 c: two presses with an identical after condition each complete on their own key; fails_when=the stand-in page answers both presses' after reads for one operation, so the first press never meets its after; no_claim=a real browser (harness)
test('two presses with the same after condition both complete', async (context) => {
  // Arrange
  const { run, suppressInputPause } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [
          palette,
          { ...palette, title: 'Open palette again' },
          submit,
        ],
        stopOperations: [3],
      },
    },
  )
  await run.prepare()
  // The declared stop is only the run's requirement: the page runs past it.
  suppressInputPause()
  // Act
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  run.action('op-2', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[1]?.state === 'done', 'op 2')
  // Assert
  assert.equal(run.view().operations?.[1]?.effect, 'after-verified')
})

// Value: protects=B2/B4: a press whose own after only holds once the focus step ran is refused before the key, with no key sent and side effects unknown; fails_when=the run sends the key, or reports side effects none after the app's focus handlers ran; no_claim=the page's real conditions (harness)
test('a press whose after is satisfied by its own focus step is refused with nothing sent and side effects unknown', async (context) => {
  // Arrange
  const { run, suppressInputPause, keys } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      operations: {
        operations: [
          open,
          {
            kind: 'press',
            title: 'Open palette',
            key: 'Control+k',
            selector: '#opener',
            after: [{ kind: 'visible', selector: '#palette' }],
          },
          submit,
        ],
        stopOperations: [3],
        press: { afterHoldsAfterFocus: true },
      },
    },
  )
  await run.prepare()
  // The declared stop is only the run's requirement: the page runs past it.
  suppressInputPause()
  run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  // Act
  run.action('op-2', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'failed', 'the refusal')
  // Assert
  assert.deepEqual(plain(run.view().operationFailure), {
    code: 'INPUT_NOT_ACCEPTED',
    operationIndex: 2,
    path: 'operations[1].after',
    reason: 'press-after-already-holds',
    sent: 'not-sent',
    sideEffects: 'unknown',
    logId: `${run.id}#2`,
  })
  assert.deepEqual(keys, [])
})
