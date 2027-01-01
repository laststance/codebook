import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'

import { RuntimePauses } from '../configuredBrowserRun/runtimePauses'
import type { RuntimePausesHost } from '../configuredBrowserRun/runtimePausesHost'

/** The session of a program whose debugger announced a pause. */
const SESSION = { id: 'session' } as unknown as vscode.DebugSession
/** What the runtime then says of it. */
const PAUSED = { callFrames: [] } as unknown as Protocol.Debugger.PausedEvent

/** Waits for the words of a page and a server with a clock that the test moves by hand, and lists the seconds that are left out of the run's limits. */
function waitsWithClock(context: TestContext) {
  const now = performance.now.bind(performance)
  let passedMs = 0
  context.mock.method(performance, 'now', () => now() + passedMs)
  const secondsLeftOut: number[] = []
  const pauses = new RuntimePauses({
    abort: new AbortController(),
    continuedCount: () => 0,
    evidence: { record: () => undefined },
    isDebuggersOwnPause: () => false,
    isGoingOn: () => false,
    leaveOut: (milliseconds: number) =>
      secondsLeftOut.push(Math.round(milliseconds / 1_000)),
    startBound: () => () => undefined,
  } as unknown as RuntimePausesHost)
  return {
    pauses,
    secondsLeftOut,
    pass: (seconds: number): void => {
      passedMs += seconds * 1_000
    },
  }
}

// Value: protects=the end of a run whose page and server stand at the same time on a busy computer; fails_when=the seconds in which both were awaited are given back twice, so the run ends later than its 20 s and names more seconds than went by
test('seconds in which the page and the server both stood without a word are left out once', async (context) => {
  // Arrange
  const { pauses, secondsLeftOut, pass } = waitsWithClock(context)

  // Act: the page stands for 9 s, the server from second 4 to second 15.
  const page = pauses.isStanding(SESSION, 'browser')
  pass(4)
  const server = pauses.isStanding(SESSION, 'server')
  pass(5)
  const secondsWhileBothStand = Math.round(pauses.lateMs / 1_000)
  pauses.note('browser', PAUSED)
  const isPageStanding = await page
  pass(6)
  pauses.note('server', PAUSED)
  const isServerStanding = await server

  // Assert
  assert.deepEqual([isPageStanding, isServerStanding], [true, true])
  assert.equal(secondsWhileBothStand, 9)
  assert.deepEqual(secondsLeftOut, [9, 6])
  assert.equal(Math.round(pauses.lateMs / 1_000), 15)
})

// Protects from: a page that pauses for a moment again and again and is given each moment back, so that its run has no end.
test('a word that comes within a second leaves nothing out', async (context) => {
  // Arrange
  const { pauses, secondsLeftOut, pass } = waitsWithClock(context)

  // Act
  const page = pauses.isStanding(SESSION, 'browser')
  pass(0.8)
  const isLate = pauses.isLate
  pauses.note('browser', PAUSED)
  await page

  // Assert
  assert.equal(isLate, false)
  assert.deepEqual(secondsLeftOut, [])
  assert.equal(pauses.lateMs, 0)
})
