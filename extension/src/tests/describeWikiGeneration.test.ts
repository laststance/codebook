import assert from 'node:assert/strict'
import { test } from 'node:test'

import { describeWikiGeneration } from '../utils/describeWikiGeneration'
import { writtenDayMsOf } from '../utils/writtenDayMsOf'

const revision = '1936e41913729663cc99081e3224db89bb2d8e56'
const formatDate = (): string => 'Oct 26, 2026'

// Value: protects=the date of a Wiki that a clone brought: the clone gives each file its own day; fails_when=the row dates the Wiki by the file although the manifest names a day, or that day changes with the learner's time zone, so row and page disagree; why_new=review round of Cycle 0230
test('a generation is dated by the day its manifest names, as the page shows it, and by the file where it names none', () => {
  // Arrange
  const dayOf = (generatedAt: unknown): string | undefined =>
    describeWikiGeneration(
      {
        generatedAtMs: writtenDayMsOf(generatedAt),
        publishedAtMs: new Date(2026, 11, 31).getTime(),
      },
      (epochMs) => {
        const date = new Date(epochMs)
        return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join()
      },
    )

  // Act
  const lines = [
    '2025-03-01T23:59:00Z',
    '2025-03-01T00:01:00+14:00',
    '2025-03-01',
    'yesterday',
    undefined,
  ].map(dayOf)

  // Assert
  assert.deepEqual(lines, [
    'Generated on 2025,3,1 (no Git revision)',
    'Generated on 2025,3,1 (no Git revision)',
    'Generated on 2025,3,1 (no Git revision)',
    'Generated on 2026,12,31 (no Git revision)',
    'Generated on 2026,12,31 (no Git revision)',
  ])
})

// Value: protects=AC 10 (accepted X1), the four tooltip forms; fails_when=a form names the wrong parts, a branch name counts as a revision, or a Wiki with neither shows a line; no_claim=the date's locale; seam=the pure function
test('describeWikiGeneration words the four forms of a Wiki’s generation', () => {
  // Arrange
  const date = 1_790_000_000_000

  // Act
  const forms = [
    describeWikiGeneration({ revision, publishedAtMs: date }, formatDate),
    describeWikiGeneration({ publishedAtMs: date }, formatDate),
    describeWikiGeneration(
      { revision: 'main', publishedAtMs: date },
      formatDate,
    ),
    describeWikiGeneration({ revision }, formatDate),
    describeWikiGeneration({}, formatDate),
  ]

  // Assert
  assert.deepEqual(forms, [
    'Generated from 1936e41 on Oct 26, 2026',
    'Generated on Oct 26, 2026 (no Git revision)',
    'Generated on Oct 26, 2026 (no Git revision)',
    'Generated from 1936e41',
    undefined,
  ])
})
