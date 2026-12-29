import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Worker } from 'node:worker_threads'

import {
  CRAFTED_PAGE_BOUND_RATIO,
  exceedsServingBound,
  FILTER_DEADLINE_MS,
  servingTimes,
  WARM_UP_PAGE,
} from './utils/withServedAddressesHarness'

/** How many times as much as the HTML parser alone the reader may slow down when its select pairs stand under deep nesting instead of before it. A reader that walks the open elements at a select slows down with the depth, which the pinned parser (parse5 8.1.1) does not. The reader's time was compared with the parser's before, against the same bound: the reader's own work per tag alone makes that 1.5 to 2.5 times on GitHub's runners (4 CPUs, Node 24.23), whatever the nesting, so an unchanged reader failed (Issue #493). Compared with itself, that work cancels out: 504 samples on six processor models of those runners, alone, two at once and six at once, gave 0.75 to 1.36, and 20 samples of a reader that walks the open elements at each select's end 7.3 to 11.8. */
const SELECT_PAIRS_SLOWDOWN_BOUND_RATIO = 2
/** How many runs of each page the select-pairs timing test times, in turns ({@link shortestTimesInTurns}); the shortest of each counts. Five still caught the compiler at work in some samples on GitHub's runners (up to 2.1 against the bound of 2); ten and more stayed below 1.4. */
const SELECT_PAIRS_TIMED_RUNS = 15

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

// Value: protects=the extension host against the filter's reading of a page by the select rules before 2025, which it takes for every page with a select; fails_when=that reading sets the mode at each select end by the pinned reset, which walks the stack as deep as the nesting, so select pairs after deep nesting take many times as long as an ordinary page served in turns with them (619 ms against 57 ms for 270 kB before the fix); why_new=Cycle 0047 row 2 (S11-F1) added that reading; seam=a worker thread, so the deadline can stop a filtering that does not end; no_claim=native editor responsiveness (reader runs in an isolated test worker); serving the page and the ordinary page in turns and comparing each one's shortest time removes a busy moment that falls on all runs of one side while the other side ran before or after it (Discussion 354), not a load that covers every run of one side, which still fails the test
test('the reader filters a page of more than 1 MB of select pairs after deep nesting, which it also reads by the select rules before 2025, within four times the time of an ordinary page', async () => {
  // Arrange: 5,000 open elements, then 58,000 select pairs.
  const pages = {
    selectPairsAfterDeepNesting: (
      '<x>'.repeat(5_000) + '<select></select>'.repeat(58_000)
    ).padEnd(1_000_001, ' '),
  }

  // Act
  const times = await servingTimes(
    'withServedAddresses',
    'withServedAddresses',
    pages,
  )

  // Assert: the page is over 1 MB and was filtered within the bound of the time of the ordinary page served in turns with it.
  assert.equal(pages.selectPairsAfterDeepNesting.length > 1_000_000, true)
  const crafted = times.selectPairsAfterDeepNesting
  assert.ok(
    typeof crafted === 'object' &&
      // gstack-timing-ok: the bound is a ratio to the ordinary page timed in turns with it in the same worker, not a time; this page measured 1.60 to 1.78 times it (1.70 to 1.74 under c8) and the slowest crafted page of the timing tests 2.13 times (Cycle 0047 row 73), against the bound 4
      crafted.page <= CRAFTED_PAGE_BOUND_RATIO * crafted.ordinary,
    `the page and the ordinary page served in turns with it took ${JSON.stringify(crafted)} ms`,
  )
})

// Value: protects=the extension host against a reader whose cost per select grows with the nesting above it; fails_when=a select start or end walks the open elements, for example to find the insertion mode, so the reader slows down under deep nesting many times as much as the HTML parser does (7.3 to 11.8 times for a walk at each select's end); why_new=Cycle 0046 second /ship PERF1 residual, point 7 of its brief; seam=a worker thread that times two pages of the same characters, the select pairs under the nesting and before it, in turns (under, before, under, before …), the shortest of fifteen runs each after a warm-up, first by the reader and then by the parser alone, on the thread's own processor time, which stands still while a loaded machine runs other work; no_claim=the parser's own slowdown, which only the Wiki reader's deadline bounds, and the reader's work per tag at any depth, which the test above bounds by the ordinary page's
test('select pairs under deep nesting slow the reader down at most twice as much as they slow the HTML parser alone', async () => {
  // Arrange: 5,000 elements that stay open and 15,000 select pairs, once under the open elements and once before them.
  const nesting = '<x>'.repeat(5_000)
  const selectPairs = '<select></select>'.repeat(15_000)

  // Act: in a worker, the processor time of the reader and of the parser for both pages, timed in turns.
  const worker = new Worker(
    `const { parentPort, workerData } = require('node:worker_threads')
const { readHtmlStartTags } = require(workerData.reader)
const { parse } = require(workerData.parser)
const { shortestTimesInTurns, threadCpuMs } = require(workerData.timing)
const parseAlone = (html) => parse(html, { sourceCodeLocationInfo: true, scriptingEnabled: true })
readHtmlStartTags(workerData.warmUp)
parseAlone(workerData.warmUp)
const timesOf = (read) => {
  const { measured, baseline } = shortestTimesInTurns(() => read(workerData.underNesting), () => read(workerData.beforeNesting), workerData.runs, threadCpuMs)
  return { underNesting: measured, beforeNesting: baseline }
}
parentPort.postMessage({ reader: timesOf(readHtmlStartTags), parser: timesOf(parseAlone) })`,
    {
      eval: true,
      workerData: {
        reader: join(__dirname, '..', 'utils', 'readHtmlStartTags.js'),
        parser: require.resolve('parse5'),
        timing: join(__dirname, 'utils', 'shortestTimesInTurns.js'),
        warmUp: WARM_UP_PAGE,
        underNesting: nesting + selectPairs,
        beforeNesting: selectPairs + nesting,
        runs: SELECT_PAIRS_TIMED_RUNS,
      },
    },
  )
  type SelectPairsTimes = { underNesting: number; beforeNesting: number }
  const times = await new Promise<
    { reader: SelectPairsTimes; parser: SelectPairsTimes } | 'unfinished'
  >((resolve, reject) => {
    const deadline = setTimeout(() => {
      void worker.terminate().then(() => resolve('unfinished'))
    }, FILTER_DEADLINE_MS)
    worker.once('error', (error) => {
      clearTimeout(deadline)
      reject(error)
    })
    worker.once(
      'message',
      (message: { reader: SelectPairsTimes; parser: SelectPairsTimes }) => {
        clearTimeout(deadline)
        void worker.terminate()
        resolve(message)
      },
    )
  })

  // Assert
  if (times === 'unfinished')
    assert.fail('the pages were not read before the deadline')
  const readerSlowdown = times.reader.underNesting / times.reader.beforeNesting
  const parserSlowdown = times.parser.underNesting / times.parser.beforeNesting
  assert.ok(
    readerSlowdown <= SELECT_PAIRS_SLOWDOWN_BOUND_RATIO * parserSlowdown,
    `the nesting slowed the reader down ${readerSlowdown} times and the parser alone ${parserSlowdown} times: ${JSON.stringify(times)} ms`,
  )
})
