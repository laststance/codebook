import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import type { ConfiguredRuntimeHarness } from './utils/configuredRuntimeHarness'
import {
  endOf,
  goOn,
  nextPause,
  openRun,
  ORDERS,
  pagePausesAt,
  press,
  pressedRun,
  serverRunsLine,
} from './utils/operationStopsHarness'

/** Waits until the run found out whose a pause of the page is. @example await judged(harness) */
const judged = ({ run }: ConfiguredRuntimeHarness) =>
  waitUntil(
    () =>
      run
        .view()
        .events.some(({ type }) => type === 'breakpoint.browser-stop-held'),
    'the end of the judgement',
  )

for (const order of ORDERS) {
  const inOrder = order.join(', ')

  // Value: protects=a page stop at whose place the debugger has a server stop's breakpoint too and names only that one: the learner sees the stop with its values, whatever comes first and also as the run stops waiting; fails_when=the run ends because its time is over while it still finds out whose the pause is, or lets the page go on; no_claim=which breakpoint a real debugger names
  test(`a page stop beside a server stop's breakpoint is shown (${inOrder})`, async (context) => {
    // Arrange
    const { harness, idOfServerStop } = await pressedRun(context, 2)

    // Act
    await pagePausesAt(harness, order, { line: 3, column: 5 }, [idOfServerStop])
    const shown = await nextPause(harness, 0)
    await goOn(harness)
    const end = await endOf(harness)

    // Assert
    assert.equal(shown, 2)
    assert.deepEqual(end.failures, [])
    assert.deepEqual(end.pauses, [2])
    assert.deepEqual(
      end.notReached.map((sentence) => sentence.slice(0, 1)),
      ['0', '1'],
    )
  })

  // Value: protects=the same stop after the debugger moved its breakpoint along the line, to where the server stop's stands: the place that counts is the one where the breakpoint stands now; fails_when=the pause is compared with the column from before the press, taken for the page's hit of the server's breakpoint and let go on, so the learner loses the stop without a word; no_claim=when js-debug moves a breakpoint
  test(`a page stop that the debugger moved onto a server stop's breakpoint is shown (${inOrder})`, async (context) => {
    // Arrange
    const { harness, idOfServerStop } = await pressedRun(context, 2)
    harness.bindLaterStopsAt(3, 15)

    // Act
    await pagePausesAt(harness, order, { line: 3, column: 15 }, [
      idOfServerStop,
    ])
    const shown = await nextPause(harness, 0)
    const column = harness.run.view().snapshots[0]?.source.column
    await goOn(harness)
    const end = await endOf(harness)

    // Assert
    assert.equal(shown, 2)
    assert.equal(column, 15)
    assert.deepEqual(end.failures, [])
    assert.deepEqual(end.pauses, [2])
  })
}

for (const order of [
  ['page', 'debugger'],
  ['debugger', 'page'],
] as const) {
  // Value: protects=a page stop that comes, under the name of another server stop, while the learner reads the server's first one: it waits and is shown after their Continue; fails_when=the page is let go on behind the learner's back, or the run ends as it takes the waiting pause up; no_claim=none beyond protects
  test(`a page stop on a server stop's breakpoint waits while the learner reads another stop (${order.join(', ')})`, async (context) => {
    // Arrange
    const harness = await openRun(context, [
      { side: 'server', line: 1 },
      { side: 'server', line: 2 },
      { line: 3, column: 5 },
    ])
    await press(harness, 1)
    const [, idOfServerStop] = harness.acknowledgeOwnedBreakpointsInPage()
    serverRunsLine(harness, 1)
    const first = await nextPause(harness, 0)
    harness.bindLaterStopsAt(3, 15)

    // Act
    await pagePausesAt(harness, order, { line: 3, column: 15 }, [
      idOfServerStop!,
    ])
    await goOn(harness)
    const second = await nextPause(harness, 1)
    await goOn(harness)
    const end = await endOf(harness)

    // Assert
    assert.deepEqual([first, second], [0, 2])
    assert.deepEqual(end.failures, [])
    assert.deepEqual(end.pauses, [0, 2])
  })
}

// Value: protects=the debugger's own word that it moved the page's breakpoint counts at once, though the editor takes it up a moment later; fails_when=the run asks the editor alone, hears the place from before the move and lets the page go on; no_claim=how late an editor is
test('a page stop that the debugger moved is shown also when the editor hears of the move later', async (context) => {
  // Arrange
  const { harness, idOfServerStop, idOfPageStop } = await pressedRun(context, 2)
  harness.emitDap('breakpoint', {
    reason: 'changed',
    breakpoint: { id: idOfPageStop, verified: true, line: 3, column: 15 },
  })

  // Act
  await pagePausesAt(harness, ['page', 'debugger'], { line: 3, column: 15 }, [
    idOfServerStop,
  ])
  await judged(harness)
  harness.bindLaterStopsAt(3, 15)
  const shown = await nextPause(harness, 0)

  // Assert
  assert.equal(shown, 2)
})

// Value: protects=a pause of which nobody can say whose it is, since the editor does not tell where the page's breakpoint stands: it stays the learner's, and is shown once the place is known; fails_when=the run lets the page go on without a word because no answer came; no_claim=why an editor does not answer
test('a pause on the line of a page stop is kept when the editor does not say where its breakpoint stands', async (context) => {
  // Arrange
  const { harness, idOfServerStop } = await pressedRun(context, 2)
  harness.bindLaterStopsAt(3, 15)
  harness.failBindingLookup('The editor is busy')

  // Act
  await pagePausesAt(harness, ['page', 'debugger'], { line: 3, column: 15 }, [
    idOfServerStop,
  ])
  await judged(harness)
  harness.failBindingLookup('')
  const shown = await nextPause(harness, 0)

  // Assert
  assert.equal(shown, 2)
})
