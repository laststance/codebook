import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CRAFTED_PAGE_BOUND_RATIO,
  exceedsServingBound,
  ORDINARY_PAGE,
  READER_SCRIPT_TAG,
  servingTimes,
} from './utils/withServedAddressesHarness'

// Value: protects=the extension host's page workers against the filter's cost on the path the reader takes for every page: the reader hands its script tag to the filter (servedWikiPageHtml), which puts it at the body's end or the page's end, after a meta where svg content is open there, reads the page again with them in it, and reads a page with a select and a noscript under all four readings, again after each round that renamed an attribute; fails_when=the pass with the reader's tag, the meta or the rounds take time that grows faster than the page, or read the page more often than the filter's docstring counts, so a page of 1 MB with a select, a noscript and an svg before its end takes more than four times as long as the ordinary page served the same way (these rows took 2.4 to 2.7 times it plain and 2.4 to 2.5 under c8 on the development host, 16 CPUs, Node 24.21); why_new=Cycle 0047 row 191 (S2PERF-2 = S2TEST-4): every timing test called the filter without the reader's tag, so this path was never timed; seam=a worker thread, so the deadline can stop a filtering that does not end; no_claim=native editor responsiveness; serving each page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader filters a page of more than 1 MB with a select, a noscript and an svg open before its body end, or before its end without a body end, with its script tag put in as the reader serves it, within four times the time of an ordinary page served the same way', async () => {
  // Arrange: a select, a noscript, the ordinary page's sections or refused links, and an svg left open, with a body end and without one.
  const start =
    '<body><select><option>a</option></select><noscript><p>n</p></noscript>'
  const refusedLinks = '<a href="vscode://file/x">x</a>'.repeat(35_000)
  const pages = {
    sectionsBeforeAnOpenSvgAtTheBodyEnd: `${start}${ORDINARY_PAGE}<svg><g></body>`,
    sectionsBeforeAnOpenSvgWithoutABodyEnd: `${start}${ORDINARY_PAGE}<svg><g>`,
    refusedLinksBeforeAnOpenSvgAtTheBodyEnd: `${start}${refusedLinks}<svg><g></body>`,
    refusedLinksBeforeAnOpenSvgWithoutABodyEnd: `${start}${refusedLinks}<svg><g>`,
  }

  // Act
  const times = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
    READER_SCRIPT_TAG,
  )

  // Assert: every page is over 1 MB, and each was filtered within the bound of the time of the ordinary page served in turns with it.
  assert.deepEqual(
    Object.values(pages).map((page) => page.length > 1_000_000),
    [true, true, true, true],
  )
  assert.deepEqual(
    Object.entries(times).filter(([, time]) =>
      exceedsServingBound(time, CRAFTED_PAGE_BOUND_RATIO),
    ),
    [],
  )
})
