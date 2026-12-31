import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { SourcePlace } from '../domainTypes'
import { ownerOfPagePause } from '../utils/ownerOfPagePause'

const AT_3_5: SourcePlace = { line: 3, column: 5 }
const AT_3_15: SourcePlace = { line: 3, column: 15 }
const AT_5_1: SourcePlace = { line: 5, column: 1 }
/** A page stop whose breakpoint stands in column 5 of line 3. @example standing({ places: [AT_3_15] }) */
const standing = (
  facts: Partial<Parameters<typeof ownerOfPagePause<string>>[1][number]> = {},
) => ({
  stop: 'page stop',
  places: [AT_3_5],
  isTakenBack: false,
  isLineOnly: false,
  ...facts,
})

for (const { what, place, pageStops, serverPlaces, owner } of [
  {
    what: 'where a page stop and a server stop stand together is the page stop',
    place: AT_3_5,
    pageStops: [standing()],
    serverPlaces: [AT_3_5],
    owner: 'page stop',
  },
  {
    what: 'where the adapter has the page stop, though the editor still names the place before, is the page stop',
    place: AT_3_15,
    pageStops: [standing({ places: [AT_3_5, AT_3_15] })],
    serverPlaces: [AT_3_15],
    owner: 'page stop',
  },
  {
    what: "where only a server stop stands is the server's, also on the line of a page stop",
    place: AT_3_15,
    pageStops: [standing()],
    serverPlaces: [AT_3_15],
    owner: 'server',
  },
  {
    what: "on a line without a page stop is the server's",
    place: AT_5_1,
    pageStops: [standing()],
    serverPlaces: [],
    owner: 'server',
  },
  {
    what: 'on the line of a page stop, where no breakpoint stands, is the page stop',
    place: AT_3_15,
    pageStops: [standing()],
    serverPlaces: [AT_5_1],
    owner: 'page stop',
  },
  {
    what: 'is kept while nobody says where the page stop stands',
    place: AT_5_1,
    pageStops: [standing({ places: [] })],
    serverPlaces: [AT_5_1],
    owner: 'unknown',
  },
  {
    what: 'on the line of a page stop whose breakpoint was just taken back is the page stop',
    place: AT_3_15,
    pageStops: [standing({ isTakenBack: true })],
    serverPlaces: [AT_3_15],
    owner: 'page stop',
  },
  {
    what: 'without a place is kept',
    place: undefined,
    pageStops: [standing()],
    serverPlaces: [AT_5_1],
    owner: 'unknown',
  },
  {
    what: 'on the line of a page stop in a library, whose columns are not stable, is the page stop',
    place: AT_3_15,
    pageStops: [standing({ isLineOnly: true })],
    serverPlaces: [AT_5_1],
    owner: 'page stop',
  },
])
  // Value: protects=a page pause is let go on only where it is certain that it is no stop of the page; fails_when=a pause of which that is not certain is let go on, or the page is held for a hit that is nobody's; no_claim=where a debugger puts breakpoints
  test(`a page pause ${what}`, () => {
    // Act
    const found = ownerOfPagePause(place, pageStops, serverPlaces)

    // Assert
    assert.equal(found, owner)
  })
