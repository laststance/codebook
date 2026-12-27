import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import {
  compareRandomOutput,
  type RandomServerKind,
} from './utils/randomOutputRun'

/** Compares many random servers, on a clock the comparison moves by hand, and names each that shows something wrong. */
function wrongServers(
  t: TestContext,
  kind: RandomServerKind,
  count: number,
): string[] {
  let now = (): number => 0
  t.mock.method(process.hrtime, 'bigint', () =>
    BigInt(Math.round(now() * 1_000_000)),
  )
  return Array.from({ length: count }, (_, seed) =>
    compareRandomOutput(seed, kind, (clock) => {
      now = clock
    }).map((sentence) => `server ${seed}: ${sentence}`),
  ).flat()
}

// Value: protects=whatever a server prints, however its pipes cut it, and however often its run awaits an answer, lets the output go or drops it: no hidden value, no session of a sign-in that failed and no private folder shows in part, no line is lost, doubled, late or out of its place, and no character is cut; fails_when=any of 300 random servers shows something else than it printed with masks in place of what is hidden; why_new=five of the review's findings stood between cuts, channels, reports and silences that no written case had; seam=manual streams and a manual clock; no_claim=real processes (launchNodeServer.test.ts)
test('what 300 random servers print in pieces of any size is shown in its order, whole, and without a part of a hidden value', (t) => {
  // Act and Assert
  assert.deepEqual(wrongServers(t, 'pieces', 300), [])
})

// Value: protects=the same for the lines, dumps and pipe reads of real servers, with values as long as real tokens; fails_when=any of 200 random servers shows something else than it printed with masks in place of what is hidden; why_new=a long dump is cut where the pipe is full and again at the size of an event; seam=manual streams and a manual clock; no_claim=real processes (launchNodeServer.test.ts)
test('what 200 random servers print in whole lines and long dumps is shown in its order, whole, and without a part of a hidden value', (t) => {
  // Act and Assert
  assert.deepEqual(wrongServers(t, 'server', 200), [])
})
