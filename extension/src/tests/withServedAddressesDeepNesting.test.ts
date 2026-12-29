import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CRAFTED_PAGE_BOUND_RATIO,
  exceedsServingBound,
  servingTimes,
} from './utils/withServedAddressesHarness'

// Value: protects=the extension host, which filters every served Wiki page synchronously, from seconds of filtering per crafted page; fails_when=an end tag whose name no open element has walks the open elements again in plain HTML, in a table, caption, table body, row or cell, or for a formatting, heading, form, template, select, table or table-section name, so each end costs as much as the nesting is deep, or each input scans the stack for an open select, also a hidden input in a table that leaves the select open; why_new=Cycle 0046 second /ship performance review PERF1 measured 1.5 to 6 s for these pages against 150 to 220 ms for the ordinary page; seam=a worker thread, so the deadline can stop a filtering that does not end; no_claim=native editor responsiveness (reader runs in an isolated test worker); serving each crafted page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader filters a page of more than 1 MB of deep plain, table-held or foreign nesting with unmatched ends of any name within four times the time of an ordinary page', async () => {
  // Arrange: 20,000 open elements, then 20,000 ends of a name none of them has, in each insertion mode the reader skips such ends in; a row's implied tbody is open, so its absent section is tfoot. Last, inputs after a closed select and deep nesting, and hidden inputs that a table's rule takes inside an open select, each of which the reader checks for an open select.
  const pages = {
    unmatchedHtmlEnds: ('<x>'.repeat(20_000) + '</y>'.repeat(20_000)).padEnd(
      1_000_001,
      ' ',
    ),
    unmatchedEndsInKnownElements: (
      '<span>'.repeat(20_000) + '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedHtmlEndsInCell: (
      '<table><tr><td>' +
      '<x>'.repeat(20_000) +
      '</y>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignEndsInCell: (
      '<table><tr><td><svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignEndsInCaption: (
      '<table><caption><svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignEndsInFosteredTable: (
      '<table><svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignEndsInTableBody: (
      '<table><tbody><svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignEndsInRow: (
      '<table><tr><svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignSectionEndsInRow: (
      '<table><tr><svg>' +
      '<g>'.repeat(20_000) +
      '</tfoot>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignFormattingEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</b>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignCodeEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</code>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    formattingEndsAfterTheirEntryLeft: (
      '<svg><foreignObject><div><b></div></b><svg>' +
      '<g>'.repeat(20_000) +
      '</b>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    formattingEndsAfterACellClosedItsEntry: (
      '<table><tr><td><b></td><svg>' +
      '<g>'.repeat(20_000) +
      '</b>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignHeadingEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</h1>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    formEndsAfterAFormLeftInATable: (
      '<table><form></table><svg>' +
      '<g>'.repeat(20_000) +
      '</form>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    formEndsInATemplateAfterAFormLeftInATable: (
      '<table><form></table><template><svg>' +
      '<g>'.repeat(20_000) +
      '</form>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignTemplateEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</template>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignSelectEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</select>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedForeignTableEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</table>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    inputsAfterAClosedSelectAndDeepNesting: (
      '<select></select>' +
      '<x>'.repeat(20_000) +
      '<input>'.repeat(130_000)
    ).padEnd(1_000_001, ' '),
    hiddenInputsInAnOpenSelectOfATable: (
      '<table><select>' +
      '<x>'.repeat(20_000) +
      '<input type=hidden>'.repeat(49_000)
    ).padEnd(1_000_001, ' '),
  }

  // Act
  const times = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
  )

  // Assert: every page is over 1 MB, and each crafted page was filtered within the bound of the time of the ordinary page served in turns with it.
  assert.deepEqual(
    Object.values(pages).map((page) => page.length > 1_000_000),
    [
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ],
  )
  assert.deepEqual(
    Object.entries(times).filter(([, time]) =>
      exceedsServingBound(time, CRAFTED_PAGE_BOUND_RATIO),
    ),
    [],
  )
})
