import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  endOf,
  nextPause,
  ORDERS,
  pagePausesAt,
  pressedRun,
} from './utils/operationStopsHarness'

for (const order of ORDERS) {
  const inOrder = order.join(', ')

  // Value: protects=the page's own hit of a server stop's breakpoint, in a file that has a page stop too, is nobody's pause: the page goes on, and the stops that did not come are named as missed at the end of the wait, not as a failure; fails_when=the hit is shown as the page's stop, holds the page, or ends the run because its time is over at that moment; no_claim=none beyond protects
  test(`the page's hit of a server stop's breakpoint ends no run and is shown to nobody (${inOrder})`, async (context) => {
    // Arrange
    const { harness, idOfServerStop } = await pressedRun(context, 5)

    // Act
    await pagePausesAt(harness, order, { line: 5, column: 1 }, [idOfServerStop])
    await waitUntil(
      () =>
        harness.run.view().status === 'failed' ||
        harness.run
          .view()
          .events.some(
            ({ type }) => type === 'dap.server-breakpoint-browser-stop-resumed',
          ),
      'the hit was let go on',
    )
    // The wait that ended with the pause is not to end a second time.
    if (order.includes('deadline'))
      await waitUntil(
        () => harness.run.view().status !== 'acting',
        'the run goes on without its stops',
      )
    const end = await endOf(harness)

    // Assert
    assert.deepEqual(end.failures, [])
    assert.deepEqual(end.pauses, [])
    assert.deepEqual(
      end.notReached.map((sentence) => sentence.slice(0, 1)),
      ['0', '1', '2'],
    )
  })
}

for (const order of [
  ['page', 'deadline', 'debugger'],
  ['debugger', 'deadline', 'page'],
] as const)
  // Value: protects=a stop that the debugger names by its own breakpoint, with the end of the wait between the two words of its pause; fails_when=the run ends as if nothing were paused at a declared stop, a few milliseconds before the second word; no_claim=how far apart the two words come
  test(`a page stop is shown when the wait ends between the two words of its pause (${order.join(', ')})`, async (context) => {
    // Arrange
    const { harness, idOfPageStop } = await pressedRun(context, 2)

    // Act
    await pagePausesAt(harness, order, { line: 3, column: 5 }, [idOfPageStop])
    const shown = await nextPause(harness, 0)

    // Assert
    assert.equal(shown, 2)
  })

for (const [first, second] of [
  ['cdp-only', 'dap-only'],
  ['dap-only', 'cdp-only'],
] as const)
  // Value: protects=the same on the server's side, where each pause is judged before it counts; fails_when=the run ends, or names the stop as not reached, while the server stands at it; no_claim=none beyond protects
  test(`a server stop is shown when the wait ends between the two words of its pause (${first} first)`, async (context) => {
    // Arrange
    const { harness } = await pressedRun(context, 5)
    const hit = {
      generated: { line: 4, column: 0 },
      source: { line: 5, column: 1 },
    }

    // Act
    // Most of the wait is over before the first word, so that it ends a second after it.
    harness.advance(19_000)
    harness.server!.hit(hit, first)
    harness.advance(1_000)
    await setTimeout(20)
    harness.server!.hit(hit, second)
    const shown = await nextPause(harness, 0)

    // Assert
    assert.equal(shown, 1)
  })

// Value: protects=the learner's result of a run whose page stands for a moment at a pause that the debugger makes for itself as the wait for the result ends: the run ends with what it knows; fails_when=that moment ends the run as failed; no_claim=how long the debugger holds a page
test('a run whose page stands for a moment as the wait ends goes on without its missed stops', async (context) => {
  // Arrange
  const { harness } = await pressedRun(context, 5)
  harness.emitCdpPauseAt({
    scriptId: 'actual',
    lineNumber: 3,
    columnNumber: 0,
    functionName: '',
    hitBreakpoints: [],
  })

  // Act
  harness.advance(20_000)
  await setTimeout(20)
  harness.manualResume()
  const end = await endOf(harness)

  // Assert
  assert.deepEqual(end.failures, [])
  assert.equal(end.notReached.length, 3)
})
