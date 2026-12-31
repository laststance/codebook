import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  turbopackMapOf,
  turbopackMapSectionAt,
} from '../utils/turbopackMapSectionAt'
import { walkSourceMapSegments } from '../utils/walkSourceMapSegments'

/** A section whose own map leads its first place to line 1 of a file. */
const section = (
  line: number,
  column: number,
  file: string,
  mappings: string,
) => ({
  offset: { line, column },
  map: {
    version: 3,
    sources: [`file:///shop/${file}`],
    sourcesContent: ['one()\ntwo()'],
    names: [],
    mappings,
  },
})

/** An index as Turbopack writes it, with an empty list of sources beside the sections. */
const indexOf = (...sections: unknown[]): string =>
  JSON.stringify({ version: 3, sources: [], sections })

/** Reads a map and asks for the section at a place. */
function sectionAt(
  mapText: string,
  place: { line: number; column: number },
): ReturnType<typeof turbopackMapSectionAt> {
  const read = turbopackMapOf(mapText)
  return read.kind === 'map' ? turbopackMapSectionAt(read.map, place) : read
}

/** Names the file of the section that holds a place, or the reason why none does. */
function fileAt(mapText: string, line: number, column: number): string {
  const found = sectionAt(mapText, { line, column })
  return found.kind === 'section'
    ? found.section.map.sources.join()
    : found.reason
}

// Value: protects=a section holds what follows its beginning up to the beginning of the next, also within one line; fails_when=column 39 is given to the section that begins at 40, or 40 to the one before; no_claim=what the section says of the place
test('a section that begins within a line holds that line from its column on', () => {
  // Arrange
  const mapText = indexOf(
    section(10, 0, 'first.ts', 'AAAA'),
    section(10, 40, 'second.ts', 'AAAA'),
  )
  // Act
  const files = [
    fileAt(mapText, 9, 80),
    fileAt(mapText, 10, 0),
    fileAt(mapText, 10, 39),
    fileAt(mapText, 10, 40),
    fileAt(mapText, 11, 0),
  ]
  // Assert
  assert.deepEqual(files, [
    'place-unmapped',
    'file:///shop/first.ts',
    'file:///shop/first.ts',
    'file:///shop/second.ts',
    'file:///shop/second.ts',
  ])
})

// Value: protects=the column at which a section begins counts on its first line alone; fails_when=every line of the section is moved to the right, so a pause on a later line is led to its neighbour; no_claim=maps with more than one source
test("a section's places are those of the whole script", () => {
  // Arrange
  const mapText = indexOf(section(10, 40, 'second.ts', 'IAAA;IACA'))
  // Act
  const found = sectionAt(mapText, { line: 11, column: 4 })
  // Assert
  assert.ok(found.kind === 'section')
  const places: string[] = []
  walkSourceMapSegments(
    found.section.map.mappings,
    ({ generatedLine, generatedColumn, original }) =>
      places.push(
        `${generatedLine}:${generatedColumn} to line ${original?.line}`,
      ),
  )
  assert.deepEqual(places, ['10:44 to line 0', '11:4 to line 1'])
})

// Value: protects=code of Turbopack's own behind a module belongs to no file; fails_when=the section without a source is passed over, so the code behind the module is given to the module; no_claim=code in front of the first mapping
test('a section without a source ends the one before it', () => {
  // Arrange
  const mapText = indexOf(section(10, 0, 'first.ts', 'AAAA'), {
    offset: { line: 12, column: 3 },
    map: { version: 3, sources: [], names: [], mappings: '' },
  })
  // Act
  const files = [fileAt(mapText, 12, 2), fileAt(mapText, 12, 3)]
  // Assert
  assert.deepEqual(files, ['file:///shop/first.ts', 'place-unmapped'])
})

// Value: protects=the whole index is checked before one section of it is believed; fails_when=a section out of order hides the one that holds the place, or a map of another form is read as an index; no_claim=what the learner reads
test('a map that is no index in order is refused', () => {
  // Arrange
  const mapTexts = [
    indexOf(
      section(10, 0, 'first.ts', 'AAAA'),
      section(30, 0, 'third.ts', 'AAAA'),
      section(20, 0, 'second.ts', 'AAAA'),
    ),
    JSON.stringify({
      version: 3,
      sources: ['file:///shop/other.ts'],
      sections: [section(10, 0, 'first.ts', 'AAAA')],
    }),
    JSON.stringify(section(0, 0, 'flat.ts', 'AAAA').map),
    indexOf(section(10, 0, 'first.ts', '!')),
    'null',
    '{',
  ]
  // Act
  const reasons = mapTexts.map((mapText) => fileAt(mapText, 12, 0))
  // Assert
  assert.deepEqual(reasons, [
    'map-unreadable',
    'map-unreadable',
    'map-unreadable',
    'map-unreadable',
    'map-unreadable',
    'map-unreadable',
  ])
})
