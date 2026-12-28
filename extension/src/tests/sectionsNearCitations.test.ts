import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sectionsNearCitations } from '../utils/sectionsNearCitations'
import type { WikiSection } from '../utils/wikiSectionsOf'

const INDEXED = 'a'.repeat(64)

/** A section that cites lines of `src/queue.ts` in the version the Wiki indexes. */
const sectionCiting = (label: string, ...lines: number[]): WikiSection => ({
  address: `${label}.html`,
  label,
  cited: lines.map((line) => ({
    path: 'src/queue.ts',
    line,
    sha256: INDEXED,
  })),
})
const namesOf = (sections: readonly WikiSection[]): string[] =>
  sections.map(({ label }) => label)

// Protects: the promise of “Explained in”. Fails when a section is named that cites no line within 20 lines of one the answer cites.
test('an answer names a section that cites a line up to 20 lines away, and none that is farther, in another file or in another version of the file', () => {
  // Arrange
  const sections: WikiSection[] = [
    sectionCiting('20 before', 80),
    sectionCiting('21 before', 79),
    sectionCiting('21 after the range', 131),
    {
      ...sectionCiting('another file'),
      cited: [{ path: 'src/store.ts', line: 100, sha256: INDEXED }],
    },
    {
      ...sectionCiting('another version'),
      cited: [{ path: 'src/queue.ts', line: 100, sha256: 'b'.repeat(64) }],
    },
    sectionCiting('20 after the range', 130),
  ]

  // Act
  const near = sectionsNearCitations(
    [{ path: 'src/queue.ts', line: 100, endLine: 110, sha256: INDEXED }],
    sections,
  )

  // Assert
  assert.deepEqual(namesOf(near), ['20 before', '20 after the range'])
})

// Protects: the learner’s way to the section that explains most of the answer. Fails when a page that cites the file far away, or a line of it once, comes first.
test('the section with most cited lines near those of the answer comes first, and reading order decides between equals', () => {
  // Arrange
  const sections = [
    sectionCiting('one near line', 100),
    sectionCiting('one near line among many', 101, 400, 500, 600),
    sectionCiting('three near lines', 95, 100, 105),
    sectionCiting('two near lines', 300, 310, 700),
    sectionCiting('no near line', 200),
  ]

  // Act
  const near = sectionsNearCitations(
    [
      { path: 'src/queue.ts', line: 100, sha256: INDEXED },
      { path: 'src/queue.ts', line: 300, sha256: INDEXED },
    ],
    sections,
  )

  // Assert: one more than the two that a page names, for the one the reader has open.
  assert.deepEqual(namesOf(near), [
    'three near lines',
    'two near lines',
    'one near line',
  ])
})

// Protects: a figure of many lines, of which the answer cites one in the middle. Fails when only the first line of the figure counts.
test('a section whose figure shows the cited line is near, however far above the figure begins', () => {
  // Arrange
  const showing = (
    label: string,
    line: number,
    endLine: number,
  ): WikiSection => ({
    ...sectionCiting(label),
    cited: [{ path: 'src/queue.ts', line, endLine, sha256: INDEXED }],
  })

  // Act
  const near = sectionsNearCitations(
    [{ path: 'src/queue.ts', line: 100, sha256: INDEXED }],
    [showing('shows it', 40, 120), showing('ends above', 40, 79)],
  )

  // Assert
  assert.deepEqual(namesOf(near), ['shows it'])
})

test('an answer that cites nothing names no section', () => {
  // Arrange
  const sections = [sectionCiting('one near line', 100)]

  // Act
  const near = sectionsNearCitations([], sections)

  // Assert
  assert.deepEqual(near, [])
})
