import assert from 'node:assert/strict'
import { test } from 'node:test'

import { wikiDraftRestLeftMs } from '../utils/wikiDraftRestLeftMs'

/** A draft that was written to last at this time. */
const draftWrittenAt = (lastWriteMs: number) => ({
  folder: '/repo/.codebook/scratch/run-1/draft',
  writtenCount: 7,
  plannedCount: 10,
  lastWriteMs,
})

// Value: protects=a chat at work keeps its draft: the view, the confirmation and the request call a generation stopped by this one rule; fails_when=a draft written to a moment ago counts as stopped, one of a generation that ended here has to wait, or a file time in the future holds the draft back for longer than one rest; no_claim=where the rule is asked (wikiStoppedDraftFlow.test.ts); seam=none
test('a draft has to rest for 10 minutes, except where the generation of this window that wrote it has ended', () => {
  // Arrange
  const nowMs = 5_000_000
  const endedRun = { startedAtMs: 4_000_000, endedAtMs: 4_900_000 }

  // Act
  const restLeft = {
    justWritten: wikiDraftRestLeftMs(draftWrittenAt(nowMs), undefined, nowMs),
    fourMinutesAgo: wikiDraftRestLeftMs(
      draftWrittenAt(4_760_000),
      undefined,
      nowMs,
    ),
    tenMinutesAgo: wikiDraftRestLeftMs(
      draftWrittenAt(4_400_000),
      undefined,
      nowMs,
    ),
    inTheFuture: wikiDraftRestLeftMs(
      draftWrittenAt(9_000_000),
      undefined,
      nowMs,
    ),
    byTheEndedRun: wikiDraftRestLeftMs(
      draftWrittenAt(4_900_000.7),
      endedRun,
      nowMs,
    ),
    beforeTheEndedRun: wikiDraftRestLeftMs(
      draftWrittenAt(3_999_999),
      { startedAtMs: 4_000_000, endedAtMs: 4_100_000 },
      4_200_000,
    ),
    afterTheEndedRun: wikiDraftRestLeftMs(
      draftWrittenAt(4_950_000),
      endedRun,
      nowMs,
    ),
  }

  // Assert
  assert.deepEqual(restLeft, {
    justWritten: 600_000,
    fourMinutesAgo: 360_000,
    tenMinutesAgo: 0,
    inTheFuture: 600_000,
    byTheEndedRun: 0,
    beforeTheEndedRun: 399_999,
    afterTheEndedRun: 550_000,
  })
})
