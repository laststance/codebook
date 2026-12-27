import { realpath, type FileHandle } from 'node:fs/promises'
import { resolve } from 'node:path'

import type * as EntitiesDecode from 'entities/decode' with {
  'resolution-mode': 'import',
}

import {
  BUN_TEST_LISTED_TITLES_LIMIT_CHARS,
  BUN_TEST_REPORT_LIMIT_BYTES,
  BYTES_PER_MIB,
  NODE_TEST_TITLE_PATH_LIMIT,
} from '../constants'

import { isMissingEntryError } from './isMissingEntryError'
import { openWithoutFollowing } from './openWithoutFollowing'
import { readUpToLimit } from './readUpToLimit'
import type { SingleTestResult } from './verifyNodeNativeTestResult'

// Node24 can load this ESM package synchronously; the VSIX build bundles it as CJS.
const { decodeXML }: typeof EntitiesDecode = require('entities/decode')

/** A test that Bun's report shows as executed (a `<testcase>` without `<skipped>`): its title path, outermost describe block first, whether it holds a `<failure>` or `<error>`, and whether it stands for a failed `beforeAll` or `afterAll` hook ({@link BUN_HOOK_CASE_NAME}). */
type ExecutedBunTest = {
  titles: readonly string[]
  failed: boolean
  isHookFailure: boolean
}

/** What a Bun JUnit report says about its run: every test file it names, and the tests it executed, in report order. */
type BunTestReport = {
  files: ReadonlySet<string>
  executed: readonly ExecutedBunTest[]
}

/** What the one open of a run's report found ({@link readBunReportFile}): the report, read; nothing at its path; a file larger than the limit read; or nothing that reads as the report Bun writes (a link, a named pipe, a folder or a device at the path, a file the open or a read refused, bytes that are no UTF-8 or no such report). */
type BunReportRead =
  | { kind: 'read'; report: BunTestReport }
  | { kind: 'missing' }
  | { kind: 'too-large' }
  | { kind: 'unreadable' }

/** One tag of a report: an element opened, with its attribute values as written (references not decoded yet), or closed; a self-closing element gives both. */
type JunitTag =
  | { kind: 'open'; element: string; attributes: ReadonlyMap<string, string> }
  | { kind: 'close'; element: string }

/** Text of a report that is more than XML's whitespace, met before a tag or after the last one ({@link readJunitTags}). */
type JunitText = { kind: 'text' }

/** The tags one tag of the text gave, and the position after it. */
type JunitTagRead = { tags: readonly JunitTag[]; end: number }

/** A number for each count of {@link JUNIT_COUNTS}: what a suite declares, or how many test cases of each kind the report held at some point. */
type JunitCaseCounts = Record<(typeof JUNIT_COUNTS)[number], number>

/** An open suite's counts: the test cases its `tests`, `failures` and `skipped` attributes declare, and how many test cases of each kind the report held before the suite opened. */
type JunitSuiteCount = { declared: JunitCaseCounts; before: JunitCaseCounts }

/** A report's reading so far: the open elements, outermost first, the titles of the open describe blocks, the open describe blocks past those whose titles are kept, the counts of the open suites (the root's included), the test cases met (all, failed and skipped), the test case being read, and what was gathered. */
type JunitReading = {
  openElements: string[]
  describeTitles: string[]
  describesPastLimit: number
  suiteCounts: JunitSuiteCount[]
  casesRead: JunitCaseCounts
  testcase:
    | {
        title: string
        hasLine: boolean
        skipped: boolean
        failed: boolean
        hasFlakyFailure: boolean
        hasRerunFailure: boolean
      }
    | undefined
  documentEnded: boolean
  files: Set<string>
  executed: ExecutedBunTest[]
}

/** The parent of a report's root element in {@link JUNIT_CHILDREN}; no XML name begins with `#`. */
const DOCUMENT = '#document'
/**
 * The name Bun gives the test case that stands for a `beforeAll` or `afterAll` hook which failed or timed out, in a describe block, at the file's top level or in a preload file: such a hook runs apart from any test, and Bun reports it only when it does not pass, without a title of its own and without a `line` (Bun 1.4.4 and 1.4.5).
 * A test that a file titles `(unnamed)` has its `line`, so it stays a test. A failing `beforeEach` or `afterEach` fails the test it runs with instead, and an error thrown between tests or in a describe callback adds no test case.
 */
const BUN_HOOK_CASE_NAME = '(unnamed)'
/**
 * The elements Bun's JUnit reporter writes (Bun 1.4.4, 1.4.5 and 1.5.0: `testsuites`; a `testsuite` for the file and one for each describe block; `properties` of `ci` and `commit` when it runs in CI; `testcase` with `failure`, `skipped`, and since Bun 1.5.0 `flakyFailure` on a retried pass and `rerunFailure` beside `failure` on a retried fail), and JUnit's `error`, each with the children it may hold.
 * An element anywhere else makes the report unreadable, so no element the reader does not know can carry a result, a title or a test.
 */
const JUNIT_CHILDREN: Readonly<Record<string, readonly string[]>> = {
  [DOCUMENT]: ['testsuites'],
  testsuites: ['testsuite'],
  testsuite: ['properties', 'testsuite', 'testcase'],
  properties: ['property'],
  testcase: ['failure', 'error', 'skipped', 'flakyFailure', 'rerunFailure'],
}
/**
 * The elements whose text is a reporter's payload: the message and stack of a `<failure>`, `<flakyFailure>`, `<rerunFailure>` or JUnit's `<error>`, and the reason of a `<skipped>`.
 * Anywhere else Bun writes only line ends and indentation, so text there makes the report unreadable: the bytes of a tag that lost its `<` cannot pass as text the reader skips.
 */
const JUNIT_TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  'failure',
  'error',
  'skipped',
  'flakyFailure',
  'rerunFailure',
])
/**
 * The counts Bun writes on the report's root and on every suite (Bun 1.4.4 and 1.4.5), each over the test cases inside it, its describe blocks' included: `tests` counts them all, `failures` those that hold a `<failure>` (or JUnit's `<error>`), `skipped` those that hold a `<skipped>`.
 * Bun counts them so in every run tried (filtered out, `skip`, `todo`, `failing`, retried, repeated, concurrent, timed out, failed hooks, `--rerun-each`), so a count that disagrees with the test cases is a report Bun did not write: a skipped or failed test case would otherwise read as an executed pass, and a second executed test could hide behind a `<skipped>`.
 */
const JUNIT_COUNTS = ['tests', 'failures', 'skipped'] as const
/** XML's whitespace (spaces, tabs and line ends), from a position on. */
const XML_WHITESPACE_RUN = /[\t\n\r ]*/y
/** A count as Bun writes it in a suite's `tests`, `failures` and `skipped`: decimal digits. */
const DECIMAL_COUNT = /^\d+$/
/** The name of an element right after its `<`. */
const OPENING_TAG = /<([A-Za-z][\w.:-]*)/y
/** One attribute with the space before it; Bun quotes every value with `"`, and XML allows no `<` in a value. */
const ATTRIBUTE = /\s+([A-Za-z_][\w.:-]*)\s*=\s*"([^"<]*)"/y
/** The end of an opening tag, with the `/` of an element that closes in the same tag. */
const TAG_END = /\s*(\/?)>/y
/** A closing tag. */
const CLOSING_TAG = /<\/([A-Za-z][\w.:-]*)\s*>/y
/** Bun's own line for a title pattern that matched no test, at the start of a line once color codes are removed (Bun 1.4.5: `error: regex "^invoice totals adds a late fee$" matched 0 tests. Searched 1 file (skipping 2 tests) [16.00ms]`). Read only for a run Bun left without a report: a test that ran can print a line of this shape, and Bun 1.4.4 and 1.4.5 write a report also for a pattern that matched nothing (every test case `<skipped>`), which reads as matching no test without the line. */
const BUN_NO_MATCH_LINE =
  /^error: regex ".*" matched 0 tests\. Searched \d+ files? \(skipping \d+ tests?\)/m
/** Bun's own line for an error thrown outside any test, at the start of a line once color codes are removed (Bun 1.4.5: `# Unhandled error between tests`). A describe callback that throws or rejects while Bun collects the tests prints it, and Bun then runs none of that describe block's tests; a file whose top-level code throws, or a preload that throws, prints it too, but Bun then writes no report (Bun 1.4.4 and 1.4.5). */
const BUN_ERROR_BETWEEN_TESTS_LINE = /^# Unhandled error between tests$/m
/** The color codes Bun writes around its words when it is told to print in color (`FORCE_COLOR`). */
const COLOR_CODES = /\u001b\[[\d;]*m/g
/** Refuses bytes that are not UTF-8, the encoding Bun writes its report in. */
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })
/** The refusal of a run that left no report at the path Codebook gave Bun, which {@link BUN_REPORT_REFUSAL}'s `noReportBesideBunfig` begins with too. */
const BUN_NO_REPORT_SENTENCE =
  'Bun wrote no test report, so Codebook cannot confirm that the cited test ran.'

/**
 * The sentences {@link verifyBunTestResult} refuses a run with, each worded from what it names.
 *
 * Why it exists: `codebook://help/node-test` quotes every one of them, with placeholders for what a run names, from these same builders, so the help and the run cannot word a refusal apart.
 * Used by {@link verifyBunTestResult}, {@link missingReportRefusal} and {@link refuseOtherTestFiles} when they refuse a run, and by {@link nodeTestBunHelp} for the help's `results`.
 *
 * @example
 * ```ts
 * BUN_REPORT_REFUSAL.noMatch('packages/billing/test/invoice.test.ts') // => 'The title pattern matched no test in packages/billing/test/invoice.test.ts.'
 * BUN_REPORT_REFUSAL.tooLarge(1_048_576) // => "Bun's test report is larger than 1 MiB."
 * ```
 */
export const BUN_REPORT_REFUSAL = {
  /** Bun ended before it wrote its report, for example when the test file failed to load. */
  noReport: BUN_NO_REPORT_SENTENCE,
  /** No report at Codebook's path while the run's working folder holds a `bunfig.toml`: a `junit` path that file sets under `[test.reporter]` wins over `--reporter-outfile` (Bun 1.4.5 then writes only that path), so the sentence names that setting as a cause; Codebook never reads the file's settings, only whether the folder holds one. */
  noReportBesideBunfig: `${BUN_NO_REPORT_SENTENCE} If the working folder's bunfig.toml sets a junit path under [test.reporter], Bun wrote its report to that path instead, which Codebook does not read.`,
  /** The report is larger than the limit read, named in MiB when the limit is a whole number of them, else in bytes. */
  tooLarge: (limitBytes: number) =>
    `Bun's test report is larger than ${limitBytes % BYTES_PER_MIB === 0 ? `${limitBytes / BYTES_PER_MIB} MiB` : `${limitBytes} bytes`}.`,
  /** The report is not the JUnit XML Bun writes, or no regular file stands at its path (a link, a named pipe, a folder). */
  unreadable: 'Bun wrote an unreadable test report.',
  /** The report names `file`, a test file other than the cited one. */
  otherFile: (file: string) =>
    `Bun reported another test file, ${file}, beside the cited one.`,
  /** The report shows the unnamed case of a failed `beforeAll` or `afterAll` hook while Bun ran `testFile`, the configuration's test file. */
  hookFailed: (testFile: string) =>
    `A beforeAll or afterAll hook failed or timed out while Bun ran ${testFile}, so Bun reported an unnamed failure for it; Codebook cannot confirm the cited test's result.`,
  /** The report shows no executed test in `testFile`, or Bun wrote none and printed its zero-match line. */
  noMatch: (testFile: string) =>
    `The title pattern matched no test in ${testFile}.`,
  /** The report shows no executed test, and Bun printed its line for an error between tests: a describe callback of `testFile` threw. */
  errorBetweenTests: (testFile: string) =>
    `Bun reported an error between tests while it loaded ${testFile} (a describe callback threw), so the cited test did not run.`,
  /** The report shows `count` executed tests in `testFile`, listed as `titlePaths`. */
  severalTests: (
    count: number | string,
    testFile: string,
    titlePaths: string,
  ) =>
    `The title pattern matched ${count} tests in ${testFile}: ${titlePaths}; Codebook requires exactly the cited test.`,
  /** The report shows one executed test, whose title path `titlePath` is not the cited one. */
  differentTest: (titlePath: string) =>
    `Bun ran a different test instead of the cited test: ${titlePath}.`,
} as const

/**
 * Confirms from Bun's JUnit report that a finished `bun test` run executed exactly the cited test, once, in exactly the cited file, and gives that test's result.
 *
 * A declared stop and an exit code cannot prove this: `bun test` loads the whole test file before its title pattern filters the tests, so module code can reach a stop while the cited test is filtered out, and one anchored pattern over the titles joined by spaces selects every test whose titles join alike (`describe('a b')` > `test('c')` and `describe('a')` > `describe('b')` > `test('c')`). Bun has no command that lists its tests first, so a pattern that matches two tests runs both, and only this check after the run refuses it.
 * Called for a `bun-test` run once the owned process exited, through the run's result check: by {@link OwnedNodeTestRun.complete} for the run's result, and by {@link OwnedNodeTestRun.explainEarlyExit} (its `bunEarlyExitText`) when the test ended before a declared stop, whose explanation names the report's problem first.
 *
 * @param input - The run to confirm.
 * @param input.reportFile - The `--reporter-outfile` path given to this run.
 * @param input.workingFolder - The real path of the folder `bun test` ran in; the report names a file relative to it.
 * @param input.testFile - The real path of the cited test file.
 * @param input.citedFile - The configuration's `testFile` (repository-relative), as the refusals name it.
 * @param input.testTitles - The cited enclosing `describe` titles followed by the test title.
 * @param input.output - The run's captured stdout and stderr, which hold what its tests printed too; Bun's own lines are read from it only when no report or no executed test can say what ran.
 * @param input.workingFolderHasBunfig - The plan's fact that the working folder holds a `bunfig.toml` (`BunTestExecutionSummary`'s field of that name); a missing report then names that file's own report path as a cause ({@link missingReportRefusal}). `false` by default.
 * @param input.limitBytes - Largest report read.
 * @returns The cited test's result: `failed` when its test case holds a `<failure>` or an `<error>` (an `afterEach` hook that throws fails the test it follows), otherwise `passed`.
 * @throws A {@link BUN_REPORT_REFUSAL} sentence: when the report is missing (as a pattern that matched no test when the output holds Bun's line for one: {@link BUN_NO_MATCH_LINE}, and naming the working folder's `bunfig.toml` as a cause when it holds one: {@link missingReportRefusal}), larger than the limit or unreadable (also a link, a named pipe or a folder at its path, which is refused at once: {@link readBunReportFile}), names another file, shows a failed `beforeAll` or `afterAll` hook ({@link BUN_HOOK_CASE_NAME}), or shows zero (with Bun's line for an error between tests, a describe callback that threw: {@link BUN_ERROR_BETWEEN_TESTS_LINE}), several or a different executed test.
 * @example
 * ```ts
 * await verifyBunTestResult({ reportFile: '/tmp/codebook-bun-report-x/bun-report.xml', workingFolder: '/repo/packages/billing', testFile: '/repo/packages/billing/test/invoice.test.ts', citedFile: 'packages/billing/test/invoice.test.ts', testTitles: ['invoice totals', 'adds tax to the subtotal'], output: ' 1 pass\n 1 filtered out\n 0 fail\n' }) // => 'passed'
 * ```
 */
export async function verifyBunTestResult(input: {
  reportFile: string
  workingFolder: string
  testFile: string
  citedFile: string
  testTitles: readonly string[]
  output: string
  workingFolderHasBunfig?: boolean
  limitBytes?: number
}): Promise<SingleTestResult> {
  const {
    reportFile,
    workingFolder,
    testFile,
    citedFile,
    testTitles,
    output,
    workingFolderHasBunfig = false,
    limitBytes = BUN_TEST_REPORT_LIMIT_BYTES,
  } = input
  const plainOutput = output.replace(COLOR_CODES, '')
  const read = await readBunReportFile(reportFile, limitBytes)
  if (read.kind === 'missing')
    throw new Error(
      missingReportRefusal(plainOutput, citedFile, workingFolderHasBunfig),
    )
  if (read.kind === 'too-large')
    throw new Error(BUN_REPORT_REFUSAL.tooLarge(limitBytes))
  if (read.kind === 'unreadable') throw new Error(BUN_REPORT_REFUSAL.unreadable)
  const { report } = read
  await refuseOtherTestFiles(report.files, workingFolder, testFile)
  // A failed hook stands beside or in place of the tests, so neither the count nor the titles can say what the cited test did.
  if (report.executed.some((test) => test.isHookFailure))
    throw new Error(BUN_REPORT_REFUSAL.hookFailed(citedFile))
  const [ran, ...others] = report.executed
  // The output is read only when no case ran: a test may print anything, so its text never changes the result of a test that ran.
  if (!ran)
    throw new Error(
      BUN_ERROR_BETWEEN_TESTS_LINE.test(plainOutput)
        ? BUN_REPORT_REFUSAL.errorBetweenTests(citedFile)
        : BUN_REPORT_REFUSAL.noMatch(citedFile),
    )
  if (others.length > 0)
    throw new Error(
      BUN_REPORT_REFUSAL.severalTests(
        report.executed.length,
        citedFile,
        listTitlePaths(report.executed),
      ),
    )
  // A title array keeps describe("a b") > test("c") apart from describe("a") > describe("b") > test("c"), which Bun's pattern joins alike.
  if (
    ran.titles.length !== testTitles.length ||
    ran.titles.some((title, index) => title !== testTitles[index])
  )
    throw new Error(BUN_REPORT_REFUSAL.differentTest(listTitlePaths([ran])))
  return ran.failed ? 'failed' : 'passed'
}

/**
 * Words the refusal of a run that left no report at the path Codebook gave Bun; called by {@link verifyBunTestResult} when nothing stands there.
 * Bun's own zero-match line names a title pattern that matched no test; otherwise Bun wrote no report there, and a working folder that holds a `bunfig.toml` is named as a cause, since a `junit` path that file sets under `[test.reporter]` wins over `--reporter-outfile` (Bun 1.4.5 then writes only that path, crf#48).
 * @param plainOutput - The run's output without color codes.
 * @param citedFile - The configuration's `testFile` (repository-relative), as the refusals name it.
 * @param workingFolderHasBunfig - Whether the folder `bun test` ran in holds a `bunfig.toml`, as the plan found it.
 * @returns
 * - {@link BUN_REPORT_REFUSAL}'s `noMatch` sentence when the output holds Bun's zero-match line ({@link BUN_NO_MATCH_LINE})
 * - its `noReportBesideBunfig` sentence beside a `bunfig.toml`
 * - its `noReport` sentence otherwise
 * @example
 * missingReportRefusal(' 1 pass\n 0 fail\n', 'test/invoice.test.ts', true) // => "Bun wrote no test report, so Codebook cannot confirm that the cited test ran. If the working folder's bunfig.toml sets a junit path under [test.reporter], …"
 * missingReportRefusal(' 0 pass\n 1 fail\n 1 error\n', 'test/invoice.test.ts', false) // => 'Bun wrote no test report, so Codebook cannot confirm that the cited test ran.'
 */
function missingReportRefusal(
  plainOutput: string,
  citedFile: string,
  workingFolderHasBunfig: boolean,
): string {
  // Only a run Bun left without a report is named from its zero-match line; beside a report, a test that ran may have printed that line itself.
  if (BUN_NO_MATCH_LINE.test(plainOutput))
    return BUN_REPORT_REFUSAL.noMatch(citedFile)
  return workingFolderHasBunfig
    ? BUN_REPORT_REFUSAL.noReportBesideBunfig
    : BUN_REPORT_REFUSAL.noReport
}

/**
 * Reads a run's report through one open that follows no link and never waits on a named pipe ({@link openWithoutFollowing}), and only as a regular file within the limit; called by {@link verifyBunTestResult} before anything else of the report is judged.
 * Why: a named pipe at the report path that no writer opens held a blocking open for ever, since its size (0) passed the limit, and the run's stop and release await this check; a link would have the result read from another file. What the open found is judged by its own status, never by a look at the path before it.
 * @param reportFile - The `--reporter-outfile` path given to the run.
 * @param limitBytes - Largest report read; a larger file is refused by its size before any byte of it is read.
 * @returns
 * - `read` with the report's files and executed tests
 * - `missing` when nothing stands at the path, or a folder on its way is missing
 * - `too-large` for a file larger than `limitBytes`, also one that grew past it while it was read
 * - `unreadable` for a link, a named pipe, a folder or a device at the path, a file that cannot be opened or read, and bytes that are no UTF-8 or not Bun's report ({@link readBunTestReport})
 * @example
 * await readBunReportFile('/tmp/codebook-bun-report-x/bun-report.xml', 1_048_576) // => { kind: 'read', report: { files: Set { 'test/invoice.test.ts' }, executed: [{ titles: ['formats an empty invoice'], failed: false, isHookFailure: false }] } }
 * await readBunReportFile('/tmp/codebook-bun-report-x/a-named-pipe', 1_048_576) // => { kind: 'unreadable' }, at once
 */
async function readBunReportFile(
  reportFile: string,
  limitBytes: number,
): Promise<BunReportRead> {
  let file: FileHandle
  try {
    file = await openWithoutFollowing(reportFile)
  } catch (error) {
    // Only a path where nothing stands is a report Bun did not write; a link, or an open the system refused, is a report that cannot be read.
    return { kind: isMissingEntryError(error) ? 'missing' : 'unreadable' }
  }
  try {
    return await readOpenBunReport(file, limitBytes)
  } catch {
    return { kind: 'unreadable' }
  } finally {
    await file.close().catch(() => undefined)
  }
}

/**
 * Reads the report through the file {@link readBunReportFile} opened, once its status says it is a regular file within the limit.
 * @param file - The report as opened, without following a link and without waiting on a pipe.
 * @param limitBytes - Largest report read.
 * @returns `read` with the report, `too-large` for a file larger than the limit at its status or while it is read, `unreadable` for anything but a regular file.
 * @throws What the status or a read throws, a `TypeError` for bytes that are no UTF-8, and {@link readBunTestReport}'s error for text that is not Bun's report.
 * @example
 * await readOpenBunReport(file, 1_048_576) // => { kind: 'read', report: { files: Set { 'test/invoice.test.ts' }, executed: [...] } }
 */
async function readOpenBunReport(
  file: FileHandle,
  limitBytes: number,
): Promise<BunReportRead> {
  const status = await file.stat()
  // A named pipe, a folder or a device is no report Bun wrote: its size says nothing, and a read of a pipe would wait for a writer.
  if (!status.isFile()) return { kind: 'unreadable' }
  if (status.size > limitBytes) return { kind: 'too-large' }
  const bytes = await readUpToLimit(file, status.size, limitBytes)
  // A file that grew past the limit after its status is larger than the limit too.
  if (!bytes) return { kind: 'too-large' }
  return {
    kind: 'read',
    report: readBunTestReport(UTF8_DECODER.decode(bytes)),
  }
}

/**
 * Refuses a report that names a test file other than the cited one; called by {@link verifyBunTestResult} before it counts the executed tests.
 * Bun names a file inside its working folder relative to that folder and any other by its absolute path, so each is resolved from the working folder; a path written another way to the cited file (a link) is compared by its real path.
 * @param files - Every `file` the report's suites and test cases name, decoded.
 * @param workingFolder - The real path of the folder `bun test` ran in.
 * @param testFile - The real path of the cited test file.
 * @returns When every file is the cited one.
 * @throws When a file is another one or does not resolve.
 * @example
 * await refuseOtherTestFiles(new Set(['test/invoice.test.ts']), '/repo/packages/billing', '/repo/packages/billing/test/invoice.test.ts') // => undefined
 */
async function refuseOtherTestFiles(
  files: ReadonlySet<string>,
  workingFolder: string,
  testFile: string,
): Promise<void> {
  for (const file of files) {
    const reportedFile = resolve(workingFolder, file)
    if (reportedFile === testFile) continue
    // Refuse the first foreign or missing file before scheduling more filesystem reads.
    if ((await realpath(reportedFile).catch(() => undefined)) !== testFile)
      throw new Error(BUN_REPORT_REFUSAL.otherFile(file))
  }
}

/**
 * Lists title paths as JSON arrays for a refusal; called by {@link verifyBunTestResult} for the tests a title pattern matched.
 * @param tests - The executed tests, in report order.
 * @returns Each title path as JSON, separated by `, `; cut at {@link BUN_TEST_LISTED_TITLES_LIMIT_CHARS} characters and ended with `…`.
 * @example
 * listTitlePaths([{ titles: ['a b', 'c'], failed: false, isHookFailure: false }, { titles: ['a', 'b', 'c'], failed: false, isHookFailure: false }]) // => '["a b","c"], ["a","b","c"]'
 */
function listTitlePaths(tests: readonly ExecutedBunTest[]): string {
  let listing = ''
  for (const { titles } of tests) {
    listing += `${listing === '' ? '' : ', '}${JSON.stringify(titles)}`
    // Tests that share one long describe title repeat it once each; the list stops rather than grow with their number times that title.
    if (listing.length > BUN_TEST_LISTED_TITLES_LIMIT_CHARS)
      return `${listing.slice(0, BUN_TEST_LISTED_TITLES_LIMIT_CHARS)}…`
  }
  return listing
}

/**
 * Reads the files and executed tests of Bun's JUnit report, in one pass over its tags with a stack of the open elements and no recursion; called by {@link verifyBunTestResult} once the report's bytes are read.
 * @param text - The report's text.
 * @returns Every file the report names and the tests it executed, with their title paths.
 * @throws When the text is not such a report: an element Bun does not write there ({@link JUNIT_CHILDREN}), text outside the elements that hold a reporter's payload ({@link JUNIT_TEXT_ELEMENTS}), a tag that does not end or closes out of order, a describe block or test case without a name, a file suite without a file, a test case that holds both a `<failure>` (or `<error>`) and a `<skipped>` ({@link endTestCase}), a suite or root whose `tests`, `failures` or `skipped` count is missing or is not the number of its test cases, of those that failed or of those skipped ({@link JUNIT_COUNTS}), a test that ran inside describe blocks nested deeper than {@link NODE_TEST_TITLE_PATH_LIMIT}, or a root element that does not close.
 * @example
 * readBunTestReport('<testsuites tests="1" failures="0" skipped="0"><testsuite name="a.test.ts" file="a.test.ts" tests="1" failures="0" skipped="0"><testcase name="adds" /></testsuite></testsuites>') // => { files: Set { 'a.test.ts' }, executed: [{ titles: ['adds'], failed: false, isHookFailure: false }] }
 */
function readBunTestReport(text: string): BunTestReport {
  const reading: JunitReading = {
    openElements: [],
    describeTitles: [],
    describesPastLimit: 0,
    suiteCounts: [],
    casesRead: { tests: 0, failures: 0, skipped: 0 },
    testcase: undefined,
    documentEnded: false,
    files: new Set(),
    executed: [],
  }
  for (const piece of readJunitTags(text))
    if (piece.kind === 'open')
      openJunitElement(reading, piece.element, piece.attributes)
    else if (piece.kind === 'close') closeJunitElement(reading, piece.element)
    else takeJunitText(reading)
  if (!reading.documentEnded)
    throw new Error('The report ends before its root element closes.')
  return { files: reading.files, executed: reading.executed }
}

/**
 * Reads a report's tags in document order, past its XML declaration, and notes the text between them that is more than whitespace; called by {@link readBunTestReport}.
 * @param text - The report's text.
 * @returns Each tag as it comes, a self-closing element as its opening and its closing; before a tag, and after the last one, a {@link JunitText} where the text there is more than whitespace.
 * @throws When the declaration or a tag does not end, or a tag is none Bun writes (a comment, a processing instruction, a CDATA section or a document type).
 * @example
 * [...readJunitTags('<testsuites />')] // => [{ kind: 'open', element: 'testsuites', attributes: Map {} }, { kind: 'close', element: 'testsuites' }]
 * [...readJunitTags('<testsuites>tests</testsuites>')] // => [{ kind: 'open', … }, { kind: 'text' }, { kind: 'close', element: 'testsuites' }]
 */
function* readJunitTags(
  text: string,
): Generator<JunitTag | JunitText, void, undefined> {
  let position = contentStart(text)
  for (
    let tagStart = text.indexOf('<', position);
    tagStart >= 0;
    tagStart = text.indexOf('<', position)
  ) {
    if (!isWhitespaceBetween(text, position, tagStart)) yield { kind: 'text' }
    const read = text.startsWith('</', tagStart)
      ? readClosingTag(text, tagStart)
      : readOpeningTag(text, tagStart)
    position = read.end
    yield* read.tags
  }
  // What follows the last tag is text too: the root element ends the report.
  if (!isWhitespaceBetween(text, position, text.length)) yield { kind: 'text' }
}

/**
 * Says whether a stretch of a report is only XML's whitespace, as all the text Bun writes outside a `<failure>` is; called by {@link readJunitTags} for the text before each tag and after the last one.
 * @param text - The report's text.
 * @param start - Where the stretch begins: after the previous tag.
 * @param end - Where it ends: at the next tag's `<`, or at the text's end.
 * @returns `true` for nothing but spaces, tabs and line ends, also for an empty stretch.
 * @example
 * isWhitespaceBetween('<a>\n  <b />', 3, 6) // => true
 * isWhitespaceBetween('<a>b />', 3, 7) // => false
 */
function isWhitespaceBetween(
  text: string,
  start: number,
  end: number,
): boolean {
  XML_WHITESPACE_RUN.lastIndex = start
  XML_WHITESPACE_RUN.exec(text)
  return XML_WHITESPACE_RUN.lastIndex >= end
}

/**
 * Takes in text that is more than whitespace: only an element that holds a reporter's payload may hold it ({@link JUNIT_TEXT_ELEMENTS}); called by {@link readBunTestReport}.
 * @param reading - The reading so far, whose innermost open element holds the text.
 * @returns When the element may hold text.
 * @throws When the text stands in another element, before the root element or after it.
 * @example
 * takeJunitText(reading) // throws while a testsuite is the innermost open element
 */
function takeJunitText(reading: JunitReading): void {
  const element = reading.openElements.at(-1) ?? DOCUMENT
  if (!JUNIT_TEXT_ELEMENTS.has(element))
    throw new Error(`The report holds text inside ${element}.`)
}

/**
 * Finds where a report's elements begin, after the XML declaration Bun writes first; called by {@link readJunitTags}.
 * @param text - The report's text.
 * @returns The position after `?>`, or 0 for a text without a declaration.
 * @throws When the declaration does not end.
 * @example
 * contentStart('<?xml version="1.0" encoding="UTF-8"?>\n<testsuites />') // => 38
 */
function contentStart(text: string): number {
  if (!text.startsWith('<?xml')) return 0
  const declarationEnd = text.indexOf('?>')
  if (declarationEnd < 0) throw new Error('The XML declaration does not end.')
  return declarationEnd + 2
}

/**
 * Reads the opening tag that begins at a `<`, with its attributes; called by {@link readJunitTags}.
 * @param text - The report's text.
 * @param tagStart - The position of the tag's `<`.
 * @returns The opened element, and its closing too when the tag ends with `/>`, and the position after the tag.
 * @throws When no element name follows the `<`, an attribute is repeated, or the tag does not end.
 * @example
 * readOpeningTag('<skipped message="TODO" />', 0) // => { tags: [{ kind: 'open', element: 'skipped', attributes: Map { 'message' => 'TODO' } }, { kind: 'close', element: 'skipped' }], end: 26 }
 */
function readOpeningTag(text: string, tagStart: number): JunitTagRead {
  OPENING_TAG.lastIndex = tagStart
  const element = OPENING_TAG.exec(text)?.[1]
  if (element === undefined)
    throw new Error('The report holds a tag Bun does not write.')
  const attributes = new Map<string, string>()
  let position = OPENING_TAG.lastIndex
  for (
    let attribute = readAttribute(text, position);
    attribute;
    attribute = readAttribute(text, position)
  ) {
    // XML allows each attribute once; a second name could hide the first one's title or file.
    if (attributes.has(attribute.name))
      throw new Error(`An element repeats its ${attribute.name} attribute.`)
    attributes.set(attribute.name, attribute.value)
    position = attribute.end
  }
  TAG_END.lastIndex = position
  const ending = TAG_END.exec(text)
  if (!ending) throw new Error(`The ${element} tag does not end.`)
  const opened: JunitTag = { kind: 'open', element, attributes }
  return {
    tags: ending[1] === '/' ? [opened, { kind: 'close', element }] : [opened],
    end: TAG_END.lastIndex,
  }
}

/**
 * Reads one attribute of an opening tag; called by {@link readOpeningTag} until it answers `undefined`.
 * @param text - The report's text.
 * @param position - Where the attribute's leading space would begin.
 * @returns The attribute's name, its value as written and the position after it; `undefined` where no attribute follows.
 * @example
 * readAttribute('<testcase name="adds tax" />', 9) // => { name: 'name', value: 'adds tax', end: 25 }
 */
function readAttribute(
  text: string,
  position: number,
): { name: string; value: string; end: number } | undefined {
  ATTRIBUTE.lastIndex = position
  const [, name, value] = ATTRIBUTE.exec(text) ?? []
  if (name === undefined || value === undefined) return undefined
  return { name, value, end: ATTRIBUTE.lastIndex }
}

/**
 * Reads the closing tag that begins at a `</`; called by {@link readJunitTags}.
 * @param text - The report's text.
 * @param tagStart - The position of the tag's `<`.
 * @returns The closed element and the position after the tag.
 * @throws When the tag does not end.
 * @example
 * readClosingTag('</testcase>', 0) // => { tags: [{ kind: 'close', element: 'testcase' }], end: 11 }
 */
function readClosingTag(text: string, tagStart: number): JunitTagRead {
  CLOSING_TAG.lastIndex = tagStart
  const element = CLOSING_TAG.exec(text)?.[1]
  if (element === undefined) throw new Error('A closing tag does not end.')
  return { tags: [{ kind: 'close', element }], end: CLOSING_TAG.lastIndex }
}

/** Records child outcome markers (`skipped`, `failure`, `error`, `flakyFailure`, `rerunFailure`) on the currently open `<testcase>`. */
function recordTestcaseOutcomeElement(
  testcase: NonNullable<JunitReading['testcase']>,
  element: string,
): void {
  if (element === 'skipped') testcase.skipped = true
  else if (element === 'failure' || element === 'error') testcase.failed = true
  else if (element === 'flakyFailure') testcase.hasFlakyFailure = true
  else if (element === 'rerunFailure') testcase.hasRerunFailure = true
}

/**
 * Takes in an opened element: checks that Bun writes it inside its parent, then begins the root's count, a suite or a test case (which every open suite counts), or marks the test case being read as skipped or failed; called by {@link readBunTestReport}.
 * @param reading - The reading so far; changed in place.
 * @param element - The element's name.
 * @param attributes - Its attribute values as written.
 * @returns When the element is taken in.
 * @throws When Bun does not write the element there, after the root element closed, or when the root names no count of its tests ({@link beginSuiteCount}).
 * @example
 * openJunitElement(reading, 'skipped', new Map()) // the test case being read counts as not run
 */
function openJunitElement(
  reading: JunitReading,
  element: string,
  attributes: ReadonlyMap<string, string>,
): void {
  const parent = reading.openElements.at(-1) ?? DOCUMENT
  // An element Bun does not write in this place could carry a result or a title the reader would not see.
  if (reading.documentEnded || !JUNIT_CHILDREN[parent]?.includes(element))
    throw new Error(`The report holds ${element} inside ${parent}.`)
  reading.openElements.push(element)
  if (element === 'testsuites') beginSuiteCount(reading, attributes)
  else if (element === 'testsuite')
    openTestSuite(reading, parent === 'testsuite', attributes)
  else if (element === 'testcase') {
    noteReportedFile(reading, attributes)
    reading.casesRead.tests += 1
    reading.testcase = {
      title: requiredName(attributes),
      hasLine: attributes.has('line'),
      skipped: false,
      failed: false,
      hasFlakyFailure: false,
      hasRerunFailure: false,
    }
  }
  // Bun writes <skipped> for a test it filtered out or did not run (test.skip, test.todo), <failure> for one that failed, and <flakyFailure>/<rerunFailure> on retries (Bun 1.5.0+).
  else if (reading.testcase)
    recordTestcaseOutcomeElement(reading.testcase, element)
}

/**
 * Begins a suite and its count: the file's own suite, which must name its file, or a describe block, whose title joins the title path up to {@link NODE_TEST_TITLE_PATH_LIMIT}, deeper than any cited title path; called by {@link openJunitElement}.
 * @param reading - The reading so far; changed in place.
 * @param isDescribe - Whether the suite lies inside another suite, as only describe blocks do.
 * @param attributes - The suite's attribute values as written.
 * @returns When the suite is begun.
 * @throws When the suite names no count of its tests ({@link beginSuiteCount}), the file's suite names no file, or a describe block has no name.
 * @example
 * openTestSuite(reading, true, new Map([['name', 'invoice totals'], ['file', 'test/invoice.test.ts'], ['tests', '1'], ['failures', '0'], ['skipped', '0']])) // reading.describeTitles ends with 'invoice totals'
 */
function openTestSuite(
  reading: JunitReading,
  isDescribe: boolean,
  attributes: ReadonlyMap<string, string>,
): void {
  beginSuiteCount(reading, attributes)
  const file = noteReportedFile(reading, attributes)
  if (!isDescribe && file === undefined)
    throw new Error('A file suite names no file.')
  if (!isDescribe) return
  const title = requiredName(attributes)
  // The bound keeps every title path short, so copying it for each executed test stays linear in the report; a deeper block keeps no title, and refuses the report only when a test runs in it (endTestCase), since Bun lists filtered-out tests too.
  if (reading.describeTitles.length >= NODE_TEST_TITLE_PATH_LIMIT)
    reading.describesPastLimit += 1
  else reading.describeTitles.push(title)
}

/**
 * Begins the counts of an opened suite or of the report's root ({@link JUNIT_COUNTS}), which {@link endSuiteCount} compares with the test cases met inside it; called by {@link openJunitElement} for the root and by {@link openTestSuite}.
 * @param reading - The reading so far; changed in place.
 * @param attributes - The element's attribute values as written.
 * @returns When the counts are begun.
 * @throws When the element names no `tests`, `failures` or `skipped` count, which Bun writes on the root and on every suite, as decimal digits.
 * @example
 * beginSuiteCount(reading, new Map([['name', 'invoice totals'], ['tests', '2'], ['failures', '1'], ['skipped', '0']])) // reading.suiteCounts ends with { declared: { tests: 2, failures: 1, skipped: 0 }, before: a copy of reading.casesRead }
 */
function beginSuiteCount(
  reading: JunitReading,
  attributes: ReadonlyMap<string, string>,
): void {
  const declared: JunitCaseCounts = { tests: 0, failures: 0, skipped: 0 }
  // Bun writes all three on the root and on every suite, so a missing one is no report of Bun's.
  for (const count of JUNIT_COUNTS) {
    const value = attributes.get(count)
    if (value === undefined || !DECIMAL_COUNT.test(value))
      throw new Error(`A suite names no ${count} count.`)
    declared[count] = Number(value)
  }
  reading.suiteCounts.push({ declared, before: { ...reading.casesRead } })
}

/**
 * Ends the counts of a closed suite or of the root: the test cases met since it opened, its describe blocks' included, and of those the failed and the skipped ones, must be the ones its `tests`, `failures` and `skipped` declare, as Bun counts them ({@link JUNIT_COUNTS}); called by {@link closeJunitElement}.
 * @param reading - The reading so far; changed in place.
 * @returns When every count agrees.
 * @throws When the suite declares another number for a count: a test case was lost, one stands there that Bun did not count, or a test case's `<failure>` or `<skipped>` is gone or was not Bun's.
 * @example
 * endSuiteCount(reading) // throws for a suite that declares tests="2" and holds one test case, or declares skipped="1" and holds no <skipped>
 */
function endSuiteCount(reading: JunitReading): void {
  const suite = reading.suiteCounts.pop()
  // Each count is compared: with tests alone, a case that lost its <failure> or <skipped> would read as an executed pass, and one that gained a <skipped> would hide a second executed test.
  for (const count of JUNIT_COUNTS)
    if (
      !suite ||
      reading.casesRead[count] - suite.before[count] !== suite.declared[count]
    )
      throw new Error(
        `A suite's ${count} count disagrees with the test cases it holds.`,
      )
}

/**
 * Adds the file a suite or test case names to the report's files; called by {@link openTestSuite} and {@link openJunitElement}.
 * @param reading - The reading so far; changed in place.
 * @param attributes - The element's attribute values as written.
 * @returns The `file` attribute as written, or `undefined` when the element names none.
 * @example
 * noteReportedFile(reading, new Map([['file', 'test/invoice.test.ts']])) // => 'test/invoice.test.ts'
 */
function noteReportedFile(
  reading: JunitReading,
  attributes: ReadonlyMap<string, string>,
): string | undefined {
  const file = attributes.get('file')
  if (file !== undefined) reading.files.add(decodeXML(file))
  return file
}

/**
 * Reads the decoded `name` of a describe block or test case, its title; called by {@link openTestSuite} and {@link openJunitElement}.
 * @param attributes - The element's attribute values as written.
 * @returns The title with its references (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&#NN;`, `&#xNN;`) decoded.
 * @throws When the element has no name.
 * @example
 * requiredName(new Map([['name', 'keeps &lt;tags&gt;']])) // => 'keeps <tags>'
 */
function requiredName(attributes: ReadonlyMap<string, string>): string {
  const name = attributes.get('name')
  if (name === undefined) throw new Error('A suite or test case has no name.')
  return decodeXML(name)
}

/**
 * Takes in a closed element: checks it closes the innermost open one, ends the count of a suite or of the root ({@link endSuiteCount}), then ends the document, a describe block or a test case ({@link endTestCase}); called by {@link readBunTestReport}.
 * @param reading - The reading so far; changed in place.
 * @param element - The closed element's name.
 * @returns When the element is closed.
 * @throws When the element is not the innermost open one, a closed suite's count disagrees with its test cases, or a test ran past the deepest kept describe block.
 * @example
 * closeJunitElement(reading, 'testcase') // reading.executed gains the test case unless it held <skipped>
 */
function closeJunitElement(reading: JunitReading, element: string): void {
  if (reading.openElements.pop() !== element)
    throw new Error(`The report closes ${element} out of order.`)
  const parent = reading.openElements.at(-1)
  if (element === 'testsuites' || element === 'testsuite')
    endSuiteCount(reading)
  if (parent === undefined) reading.documentEnded = true
  else if (element === 'testsuite' && parent === 'testsuite')
    endDescribe(reading)
  else if (element === 'testcase') endTestCase(reading)
}

/**
 * Ends a describe block: one past the deepest kept title path leaves the titles as they are; called by {@link closeJunitElement}.
 * @param reading - The reading so far; changed in place.
 * @returns When the block is ended.
 * @example
 * endDescribe(reading) // reading.describeTitles loses 'invoice totals' at its end
 */
function endDescribe(reading: JunitReading): void {
  if (reading.describesPastLimit > 0) reading.describesPastLimit -= 1
  else reading.describeTitles.pop()
}

/** Rejects contradictory JUnit outcome combinations on one `<testcase>` element (failure/flaky/rerun alongside `<skipped>`, or orphaned `<rerunFailure>` without `<failure>`/`<error>`). */
function assertConsistentTestcaseOutcomes(
  testcase: NonNullable<JunitReading['testcase']>,
): void {
  const hasAnyFailureOutcome =
    testcase.failed || testcase.hasFlakyFailure || testcase.hasRerunFailure
  if (testcase.skipped && hasAnyFailureOutcome)
    throw new Error('A test case holds both a failure and a skipped element.')
  // A <rerunFailure> belongs only to a retried failure alongside <failure> or <error>, never a passing test case.
  if (testcase.hasRerunFailure && !testcase.failed)
    throw new Error(
      'A test case holds a rerunFailure element without a failure.',
    )
}

/**
 * Ends a test case: refuses one that holds both a `<failure>` (or `<error>`) and a `<skipped>`, counts it as failed or skipped for the open suites' counts ({@link endSuiteCount}), keeps one without `<skipped>` as executed and marks one that stands for a failed hook ({@link BUN_HOOK_CASE_NAME}); called by {@link closeJunitElement}.
 * @param reading - The reading so far; changed in place.
 * @returns When the test case is ended.
 * @throws When the test case holds both a `<failure>` (or `<error>`) and a `<skipped>`, which Bun 1.4.4 and 1.4.5 never write in one test case, so its suites' counts cannot show which of the two it was; or when the test ran inside describe blocks nested deeper than {@link NODE_TEST_TITLE_PATH_LIMIT}, whose titles were not kept, so it can be no test whose title path the run could confirm.
 * @example
 * endTestCase(reading) // reading.executed gains the test case unless it held <skipped>; reading.casesRead.skipped grows by one if it did
 * endTestCase(reading) // throws for a test case that held <failure> and <skipped>
 */
function endTestCase(reading: JunitReading): void {
  const { testcase } = reading
  reading.testcase = undefined
  if (!testcase) return
  assertConsistentTestcaseOutcomes(testcase)
  // Bun's failures and skipped count the test cases that hold a <failure> (or an <error>) and a <skipped>, filtered-out tests included.
  if (testcase.failed) reading.casesRead.failures += 1
  if (testcase.skipped) {
    reading.casesRead.skipped += 1
    return
  }
  if (reading.describesPastLimit > 0)
    throw new Error(
      `A test ran inside describe blocks nested deeper than ${NODE_TEST_TITLE_PATH_LIMIT}.`,
    )
  reading.executed.push({
    titles: [...reading.describeTitles, testcase.title],
    failed: testcase.failed,
    // A hook has no line of its own; a test titled (unnamed) has its line.
    isHookFailure: testcase.title === BUN_HOOK_CASE_NAME && !testcase.hasLine,
  })
}
