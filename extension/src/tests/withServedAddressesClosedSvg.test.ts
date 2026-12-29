import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CLOSED_SVG_PAGE_BOUND_RATIO,
  exceedsServingBound,
  ORDINARY_PAGE,
  READER_SCRIPT_TAG,
  servingTimes,
} from './utils/withServedAddressesHarness'

// Value: protects=the extension host's page workers against the filter's cost on a page with a select and a noscript whose svg Chrome's reading closes before the reader's tag: the filter reads such a page under the three other readings up to the tag's place, to tell whether one of them leaves the svg open there, besides Chrome's reading and the round of the three others, and once more by Chrome's rules with the tag in it when the tag goes at the page's end; fails_when=that check, the reading with the tag or the rounds take time that grows faster than the page, or read the page more often than the filter's docstring counts by more than half again, so such a page of more than 1 MB takes more than six times as long as the ordinary page served the same way (these rows took 3.14 to 3.75 times it with a body end and 3.46 to 4.25 without one on the development host, 16 CPUs, Node 24.21, plain and under c8); why_new=Cycle 0047 row 205 (found while fixing row 191): the timing test of row 191 left this shape out, as its count of readings (seven with a body end and eight without, against the ordinary page's two) puts it at that test's bound of four; seam=a worker thread, so the deadline can stop a filtering that does not end; no_claim=a page whose rounds rename attributes in a reading beside Chrome's, which every reading then reads again (the rounds' own tests), and native editor responsiveness; serving each page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader filters a page of more than 1 MB with a select, a noscript and an svg closed before its body end, or before its end without a body end, with its script tag put in as the reader serves it, within six times the time of an ordinary page served the same way', async (context) => {
  // Arrange: a select, a noscript and a closed svg, then the ordinary page's sections or refused links, with a body end and without one.
  const start =
    '<body><select><option>a</option></select><noscript><p>n</p></noscript><svg><g></g></svg>'
  const refusedLinks = '<a href="vscode://file/x">x</a>'.repeat(35_000)
  const pages = {
    sectionsAfterAClosedSvgAtTheBodyEnd: `${start}${ORDINARY_PAGE}</body>`,
    sectionsAfterAClosedSvgWithoutABodyEnd: `${start}${ORDINARY_PAGE}`,
    refusedLinksAfterAClosedSvgAtTheBodyEnd: `${start}${refusedLinks}</body>`,
    refusedLinksAfterAClosedSvgWithoutABodyEnd: `${start}${refusedLinks}`,
  }

  // Act
  const times = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
    READER_SCRIPT_TAG,
    CLOSED_SVG_PAGE_BOUND_RATIO,
  )

  // Assert: every page is over 1 MB, and each was filtered within the bound of the time of the ordinary page served in turns with it.
  assert.deepEqual(
    Object.values(pages).map((page) => page.length > 1_000_000),
    [true, true, true, true],
  )
  // The run's ratios stand in the test's output, so a runner's log shows how near the bound they came.
  context.diagnostic(
    Object.entries(times)
      .map(([name, time]) =>
        time === 'unfinished'
          ? `${name} unfinished`
          : `${name} ${(time.page / time.ordinary).toFixed(2)}`,
      )
      .join(', '),
  )
  assert.deepEqual(
    Object.entries(times).filter(([, time]) =>
      exceedsServingBound(time, CLOSED_SVG_PAGE_BOUND_RATIO),
    ),
    [],
  )
})
