import assert from 'node:assert/strict'
import { test } from 'node:test'

import { clockTime } from '../ui/utils/clockTime'

for (const [elapsedMs, hasTenths, expected] of [
  [0, false, '0:00'],
  [18_400, false, '0:18'],
  [196_020, false, '3:16'],
  [59_999, false, '0:59'],
  [3_723_000, false, '1:02:03'],
  [420, true, '0:00.4'],
  [9_990, true, '0:09.9'],
] as const)
  // protects=the time beside the timeline runs ahead of the recording or loses a digit; fails_when=a second counts before it is over, or a single digit stands alone after the colon; no_claim=when a replay shows tenths.
  test(`${elapsedMs} ms of a replay read ${expected}`, () => {
    // Arrange, Act
    const words = clockTime(elapsedMs, hasTenths)

    // Assert
    assert.equal(words, expected)
  })
