import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CRAFTED_PAGE_BOUND_RATIO,
  exceedsServingBound,
  ORDINARY_PAGE,
  servingTimes,
} from './utils/withServedAddressesHarness'

/** How many times as long as its first half the whole {@link ORDINARY_PAGE} may take in the growth test: time that grows with the page gives about two, time that grows with its square about four. On the development host (16 CPUs, Node 24) the ratio was 1.97 to 2.29 plain and 2.01 to 2.03 under c8. */
const ORDINARY_PAGE_GROWTH_BOUND_RATIO = 3

// Value: protects=the extension host from seconds of synchronous Wiki filtering; fails_when=tags or unmatched ends rescan a deep stack, including after formatting adoption changes it, so a crafted page takes many times as long as an ordinary page of its size served in turns with it; why_new=W1 and row1044 plus row1058's observed non-top insertion callback, and a closed camelCase svg name (clipPath) whose end the open-name index must lower; row1058's full parser exceeds a fixed 400 ms on any page of 1 MB under coverage; seam=none; no_claim=native editor responsiveness (reader runs in an isolated test worker); serving each crafted page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader filters a page of more than 1 MB built to make a reading from every < slow within four times the time of an ordinary page of that size', async () => {
  // Arrange: large values and links, SVG markup, and absent or already closed names after deep foreign nesting.
  const pages = {
    nestedTagStarts: `<p title="${'<b '.repeat(350_000)}">x</p>`,
    openingQuotes: `<a b="'${'<a b=\'"'.repeat(150_000)}`,
    refusedLinks: '<a href="vscode://file/x">x</a>'.repeat(35_000),
    internalAddressSpaces: (
      '<a href="x' +
      ' '.repeat(40_000) +
      'y">x</a>'
    ).padEnd(1_000_001, ' '),
    svgStyles: '<svg><style><a href="javascript:x">'.repeat(30_000),
    unmatchedForeignEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    closedForeignName: (
      '<svg><x></x>' +
      '<g>'.repeat(20_000) +
      '</x>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    closedRepeatedForeignName: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</g>'.repeat(20_000) +
      '<x>'.repeat(20_000) +
      '</g>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    formattingAdoptionForeignEnds: (
      '<b><p><g></b></g></p><svg>' +
      '<x>'.repeat(20_000) +
      '</g>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    unmatchedKnownForeignEnds: (
      '<svg>' +
      '<g>'.repeat(20_000) +
      '</span>'.repeat(20_000)
    ).padEnd(1_000_001, ' '),
    closedCamelCaseForeignName: (
      '<svg><clipPath></clipPath>' +
      '<g>'.repeat(20_000) +
      '</clippath>'.repeat(20_000)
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
    [true, true, true, true, true, true, true, true, true, true, true],
  )
  assert.deepEqual(
    Object.entries(times).filter(([, time]) =>
      exceedsServingBound(time, CRAFTED_PAGE_BOUND_RATIO),
    ),
    [],
  )
})

// Value: protects=the extension host against a reader whose time per page grows faster than the page, which the ratio tests pass when it slows every page alike; fails_when=filtering the ordinary page of more than 1 MB takes more than three times as long as filtering its first half (linear time gives about two), so the time to serve a page grows with its square; why_new=Cycle 0046 second /ship testing review TEST6 (the only absolute limit was the 30 s deadline); seam=a worker thread, the shortest of six runs of each size, the half and the whole page served in turns (half, whole, half, whole …) after a warm-up; no_claim=a bound in milliseconds (the host's speed is not measured); serving the half and the whole page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one size while the other ran before or after it (Discussion 354), not a load that covers every run of one size, which still fails the test
test('the reader filters an ordinary page of more than 1 MB within three times the time of its first half', async () => {
  // Arrange: the first half of the ordinary page, 4,500 of its 9,000 sections, three times, each served in turns with the whole page.
  const half = ORDINARY_PAGE.slice(0, ORDINARY_PAGE.length / 2)
  const pages = {
    firstHalf: half,
    secondHalf: half,
    thirdHalf: half,
  }

  // Act
  const times = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
  )

  // Assert: the half page holds exactly half of the sections, every run finished, and the whole page took at most three times as long.
  assert.equal(half.length * 2, ORDINARY_PAGE.length)
  const halvesInTurns = [
    times.firstHalf,
    times.secondHalf,
    times.thirdHalf,
  ].filter((time) => typeof time === 'object')
  assert.equal(
    halvesInTurns.length,
    3,
    'the pages were not filtered before the deadline',
  )
  const halfTime = Math.min(...halvesInTurns.map((time) => time.page))
  const wholeTime = Math.min(...halvesInTurns.map((time) => time.ordinary))
  assert.ok(
    wholeTime <= ORDINARY_PAGE_GROWTH_BOUND_RATIO * halfTime,
    `the whole page took ${wholeTime} ms and its half ${halfTime} ms`,
  )
})

// Value: protects=the editor's extension host, which rewrites every page the Wiki reader serves synchronously, Codebook's addresses and the rail's entry included; fails_when=the rebinding of Codebook's addresses reads the page by a pattern that backtracks over quotes and slashes, or the entry's description id is looked for once per number in the whole page, so a page of 1 MB stalls the host for minutes, many times as long as an ordinary page served in turns with it; why_new=Cycle 0046 /ship third review W1 and W5 (the rebinding joins the filter's single pass); seam=a worker thread, so the deadline can stop a rewrite that does not end; no_claim=native editor responsiveness (the rewrite runs in an isolated test worker); serving each crafted page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader serves a page of more than 1 MB built to make a pattern of its tags or its ids slow, Codebook’s addresses and the rail’s entry included, within four times the time of an ordinary page of that size', async () => {
  // Arrange: values that run into slashes, quotes that open values, and a page whose headings carry the numbered ids of the entry's description, with an entry of 0.2.29.0 that needs one.
  const pages = {
    slashValues: '<x/href=<x/href='.repeat(70_000),
    openingQuotes: `<a b="'${'<a b=\'"'.repeat(150_000)}`,
    numberedIds:
      '<p class="open-in-editor"><a href="vscode://laststance.codebook/source?root=%2Fr&amp;path=a.ts&amp;line=1">Open in VS Code</a></p>' +
      Array.from(
        { length: 40_000 },
        (_unused, index) => `<h2 id="codebook-open-target-${index + 2}">h</h2>`,
      ).join(''),
  }

  // Act
  const times = await servingTimes(
    'rebindDeepWikiEditorLinks',
    'rebindDeepWikiEditorLinks',
    pages,
  )

  // Assert: every page is over 1 MB, and each crafted page was served within the bound of the time of the ordinary page served in turns with it.
  assert.deepEqual(
    Object.values(pages).map((page) => page.length > 1_000_000),
    [true, true, true],
  )
  assert.deepEqual(
    Object.entries(times).filter(([, time]) =>
      exceedsServingBound(time, CRAFTED_PAGE_BOUND_RATIO),
    ),
    [],
  )
})
