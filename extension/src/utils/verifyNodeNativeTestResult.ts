import { realpath, type FileHandle } from 'node:fs/promises'

import { z } from 'zod'

import { BYTES_PER_MIB, NODE_TEST_TITLE_PATH_LIMIT } from '../constants'
import {
  NODE_NATIVE_TEST_LISTED_TITLES_LIMIT_CHARS,
  NODE_NATIVE_TEST_REPORT_LIMIT_BYTES,
} from '../nodeTestNativeConstants'
import {
  FOLLOWED_TEST_RUNNER_NAMES,
  type FollowedTestRunner,
} from '../packageTestRunnerConstants'

import { isMissingEntryError } from './isMissingEntryError'
import { openWithoutFollowing } from './openWithoutFollowing'
import { readUpToLimit } from './readUpToLimit'

/**
 * How the one cited test ended.
 * Made from the test runner's own report by {@link verifyNodeNativeTestResult}, {@link verifyBunTestResult} and {@link verifyVitestTestResult}, which throw when the report proves neither.
 * @example 'failed' // the test ran and an assertion refused its result
 */
export type SingleTestResult = 'passed' | 'failed'

/** Decodes report bytes strictly as UTF-8, rejecting invalid sequences. */
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })

const titlePathSchema = z
  .array(z.string())
  .min(1)
  .max(NODE_TEST_TITLE_PATH_LIMIT)

const nodeEventBase = {
  name: z.string(),
  nesting: z.number().int().nonnegative(),
  titlePath: titlePathSchema,
  isSuite: z.boolean(),
  file: z.string().min(1).nullable(),
  line: z.number().int().positive().nullable(),
  column: z.number().int().positive().nullable(),
}

const completeCountsSchema = z.strictObject({
  tests: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  todo: z.number().int().nonnegative(),
  topLevel: z.number().int().nonnegative(),
  suites: z.number().int().nonnegative(),
})

const ndjsonRecordSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('test:start'),
    ...nodeEventBase,
  }),
  z.strictObject({
    type: z.literal('test:pass'),
    ...nodeEventBase,
    hasChildren: z.boolean(),
    skip: z.literal(true).optional(),
    todo: z.literal(true).optional(),
    // Jest's and Mocha's report: an earlier attempt of the test failed.
    retried: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal('test:fail'),
    ...nodeEventBase,
    hasChildren: z.boolean(),
    failureType: z.string().min(1).optional(),
    skip: z.literal(true).optional(),
    todo: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal('test:complete'),
    success: z.boolean(),
    counts: completeCountsSchema,
  }),
])

type NdjsonRecord = z.infer<typeof ndjsonRecordSchema>
type OutcomeRecord = Extract<NdjsonRecord, { type: 'test:pass' | 'test:fail' }>
type CompleteRecord = Extract<NdjsonRecord, { type: 'test:complete' }>

type ParsedNodeNativeReport = {
  files: ReadonlySet<string>
  hasMissingFile: boolean
  outcomes: readonly OutcomeRecord[]
  complete: CompleteRecord
}

type ReportFileRead =
  | { kind: 'read'; text: string }
  | { kind: 'missing' }
  | { kind: 'too-large' }
  | { kind: 'unreadable' }

/** What each runner adds to the sentence about a title pattern that matched no test, and how a test of it is skipped or left to do. */
const RUNNER_WORDS: Readonly<
  Record<FollowedTestRunner, { noMatch: string; skipped: string; todo: string }>
> = {
  'node-native': {
    noMatch:
      "Check that testTitles names the enclosing describe/suite titles and test title exactly; if the test uses imperative t.test() subtests inside test(), Node's --test-name-pattern skips the parent test before subtests register—cite a standalone top-level test() or group tests with describe()/suite().",
    skipped: 'skip/t.skip',
    todo: 'todo/t.todo',
  },
  jest: {
    noMatch:
      'Check that testTitles names the enclosing describe titles and the test title exactly as Jest prints them; a title made by test.each has its values filled in.',
    skipped: 'test.skip, describe.skip, or a test.only beside it',
    todo: 'test.todo',
  },
  mocha: {
    noMatch:
      'Check that testTitles names the enclosing describe/suite titles and the test title exactly as Mocha prints them.',
    skipped:
      'it.skip, describe.skip, this.skip(), an it() without a function, or an it.only beside it',
    todo: 'an it() without a function',
  },
}

/**
 * Gives the refusal sentences of {@link verifyNodeNativeTestResult} in the words of a runner.
 * Called for each report, and by the help, so documentation and refusals stay identical.
 *
 * @param adapter - The run's adapter.
 * @returns The sentences.
 * @example testReportRefusalsOf('jest').noReport // => 'Jest wrote no test report, so Codebook cannot confirm that the cited test ran.'
 */
export function testReportRefusalsOf(adapter: FollowedTestRunner) {
  const runner = FOLLOWED_TEST_RUNNER_NAMES[adapter]
  const words = RUNNER_WORDS[adapter]
  return {
    noReport: `${runner} wrote no test report, so Codebook cannot confirm that the cited test ran.`,
    tooLarge: (limitBytes: number) =>
      `${runner}'s test report is larger than ${limitBytes % BYTES_PER_MIB === 0 ? `${limitBytes / BYTES_PER_MIB} MiB` : `${limitBytes} bytes`}.`,
    unreadable: `${runner} wrote an unreadable test report.`,
    incomplete: `${runner} test report ended before the terminal test:complete summary (for example because the test exited early with process.exit()), so Codebook cannot confirm that the cited test finished.`,
    missingFile: `${runner} reported a test event without a file path, so Codebook cannot confirm that only the cited file ran.`,
    otherFile: (file: string) =>
      `${runner} reported another test file, ${file}, beside the cited one.`,
    hookFailed: (testFile: string) =>
      `A before or after suite hook failed while ${runner} ran ${testFile}, so Codebook cannot confirm the cited test's result.`,
    cancelled: (testFile: string) =>
      `${runner} cancelled a test while running ${testFile}, so Codebook cannot confirm the cited test's result.`,
    skipped: (testFile: string) =>
      `${runner} skipped the cited test in ${testFile} (${words.skipped}), so Codebook cannot confirm the cited test's result.`,
    todo: (testFile: string) =>
      `${runner} marked the cited test in ${testFile} as TODO (${words.todo}), so Codebook cannot confirm the cited test's result.`,
    noMatch: (testFile: string) =>
      `The title pattern matched no test in ${testFile}. ${words.noMatch}`,
    severalTests: (
      count: number | string,
      testFile: string,
      titlePaths: string,
    ) =>
      `The title pattern matched ${count} tests in ${testFile}: ${titlePaths}; Codebook requires exactly the cited test.`,
    differentTest: (titlePath: string) =>
      `${runner} ran a different test instead of the cited test: ${titlePath}.`,
    retried: (testFile: string) =>
      `The cited test in ${testFile} passed only after ${runner} ran it again: an earlier attempt failed, and Codebook cannot say which attempt its stops belong to.`,
    countMismatch: `${runner} test report summary counts disagree with the reported test outcomes.`,
  }
}
type ReportRefusals = ReturnType<typeof testReportRefusalsOf>

/** The sentences for Node's own test runner. @example NODE_NATIVE_REPORT_REFUSAL.noMatch('scripts/rate.test.mts') */
export const NODE_NATIVE_REPORT_REFUSAL = testReportRefusalsOf('node-native')

/**
 * Formats title paths as a bounded comma-separated JSON list for collision refusals.
 * Called by {@link verifyNodeNativeTestResult}.
 *
 * @param outcomes - Executed leaf outcomes.
 * @returns Bounded JSON array listing, truncated with `…` past {@link NODE_NATIVE_TEST_LISTED_TITLES_LIMIT_CHARS}.
 * @example formatTitlePaths([{ titlePath: ['A', 'B'] }, { titlePath: ['A B'] }]) // => '["A","B"], ["A B"]'
 */
function formatTitlePaths(
  outcomes: ReadonlyArray<Pick<OutcomeRecord, 'titlePath'>>,
): string {
  let listing = ''
  for (const { titlePath } of outcomes) {
    listing += `${listing === '' ? '' : ', '}${JSON.stringify(titlePath)}`
    if (listing.length > NODE_NATIVE_TEST_LISTED_TITLES_LIMIT_CHARS)
      return `${listing.slice(0, NODE_NATIVE_TEST_LISTED_TITLES_LIMIT_CHARS)}…`
  }
  return listing
}

/**
 * Opens and reads the private NDJSON report file with `O_NOFOLLOW`/`O_NONBLOCK` and a strict byte cap so symlinks, FIFOs, directories, and oversized files are rejected safely.
 * Called by {@link verifyNodeNativeTestResult}.
 *
 * @param reportFile - Private report path passed to `--test-reporter-destination=`.
 * @param limitBytes - Maximum permitted report size.
 * @returns Classified {@link ReportFileRead}.
 * @example await readNodeNativeReportFile('/tmp/.../node-native-report.ndjson', 1_048_576)
 */
async function readNodeNativeReportFile(
  reportFile: string,
  limitBytes: number,
): Promise<ReportFileRead> {
  let handle: FileHandle
  try {
    handle = await openWithoutFollowing(reportFile)
  } catch (error) {
    return { kind: isMissingEntryError(error) ? 'missing' : 'unreadable' }
  }
  try {
    return await readOpenReportHandle(handle, limitBytes)
  } catch {
    return { kind: 'unreadable' }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/**
 * Validates that an already-opened report file handle is a regular file within `limitBytes` and decodes it strictly as UTF-8.
 * Called by {@link readNodeNativeReportFile}.
 *
 * @param handle - Open file handle.
 * @param limitBytes - Maximum permitted byte count.
 * @returns Decoded text or size/type refusal.
 * @example await readOpenReportHandle(handle, 1_048_576)
 */
async function readOpenReportHandle(
  handle: FileHandle,
  limitBytes: number,
): Promise<ReportFileRead> {
  const status = await handle.stat()
  if (!status.isFile()) return { kind: 'unreadable' }
  if (status.size > limitBytes) return { kind: 'too-large' }
  const bytes = await readUpToLimit(handle, status.size, limitBytes)
  if (!bytes) return { kind: 'too-large' }
  return { kind: 'read', text: UTF8_DECODER.decode(bytes) }
}

/**
 * Parses one NDJSON line against {@link ndjsonRecordSchema}.
 * Called by {@link parseNodeNativeReport}.
 *
 * @param line - Non-empty NDJSON line.
 * @returns Validated record.
 * @throws `unreadable` on invalid JSON or unknown schema.
 * @example parseNdjsonLine('{"type":"test:complete","success":true,"counts":{...}}')
 */
function parseNdjsonLine(line: string, refusals: ReportRefusals): NdjsonRecord {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    throw new Error(refusals.unreadable)
  }
  const parsed = ndjsonRecordSchema.safeParse(raw)
  if (!parsed.success) throw new Error(refusals.unreadable)
  return parsed.data
}

/**
 * Parses a full NDJSON report string and enforces that a single terminal `test:complete` sentinel appears as the final line.
 * Called by {@link verifyNodeNativeTestResult}.
 *
 * @param text - Decoded UTF-8 report contents.
 * @returns Parsed files, outcomes, and terminal `test:complete` record.
 * @throws `incomplete` when the terminal `test:complete` sentinel is missing (e.g. early `process.exit(0)`), or `unreadable` on malformed/out-of-order records.
 * @example parseNodeNativeReport(ndjsonText)
 */
function parseNodeNativeReport(
  text: string,
  refusals: ReportRefusals,
): ParsedNodeNativeReport {
  const lines = text.split('\n').filter((line) => line.length > 0)
  if (lines.length === 0) throw new Error(refusals.incomplete)
  const records = lines.map((line) => parseNdjsonLine(line, refusals))
  const last = records.at(-1)
  if (last?.type !== 'test:complete') throw new Error(refusals.incomplete)
  const files = new Set<string>()
  let hasMissingFile = false
  const outcomes: OutcomeRecord[] = []
  for (let index = 0; index < records.length - 1; index += 1) {
    const record = records[index]!
    // A second test:complete before EOF is malformed.
    if (record.type === 'test:complete') throw new Error(refusals.unreadable)
    if (record.file === null) hasMissingFile = true
    else files.add(record.file)
    if (record.type === 'test:pass' || record.type === 'test:fail')
      outcomes.push(record)
  }
  return { files, hasMissingFile, outcomes, complete: last }
}

/**
 * Verifies that every reported file path resolves to the exact canonical `testFile`.
 * Called by {@link verifyNodeNativeTestResult}.
 *
 * @param files - Unique file paths reported in the NDJSON stream.
 * @param hasMissingFile - Whether any event lacked a file path.
 * @param testFile - Canonical real path of the cited test file.
 * @throws `missingFile` or `otherFile` when any event came from another or unknown file.
 * @example await assertOnlyCitedFile(report.files, false, '/repo/scripts/a.test.mjs')
 */
async function assertOnlyCitedFile(
  files: ReadonlySet<string>,
  hasMissingFile: boolean,
  testFile: string,
  refusals: ReportRefusals,
): Promise<void> {
  if (hasMissingFile) throw new Error(refusals.missingFile)
  for (const reported of files) {
    if (reported === testFile) continue
    const canonical = await realpath(reported).catch(() => undefined)
    if (canonical !== testFile) throw new Error(refusals.otherFile(reported))
  }
}

/**
 * Tells whether a suite outcome failed for a reason other than `subtestsFailed` (indicating a `before()`/`after()` suite hook or suite-body failure).
 * Called by {@link assertNoHookCancelSkipOrTodo}.
 *
 * @param report - Parsed NDJSON report.
 * @returns `true` when any suite outcome failed directly.
 * @example hasSuiteHookFailure(report)
 */
function hasSuiteHookFailure(report: ParsedNodeNativeReport): boolean {
  return report.outcomes.some(
    (item) =>
      item.isSuite &&
      item.type === 'test:fail' &&
      item.failureType !== 'subtestsFailed',
  )
}

/**
 * Tells whether the report contains an extra non-suite `test:fail` with `failureType === 'hookFailed'` (emitted by Node 24 for a failing top-level `after()` hook alongside executed tests).
 * Called by {@link assertNoHookCancelSkipOrTodo}.
 *
 * @param report - Parsed NDJSON report.
 * @returns `true` when an extra top-level hook failure record is present.
 * @example hasExtraNonSuiteHookFailure(report)
 */
function hasExtraNonSuiteHookFailure(report: ParsedNodeNativeReport): boolean {
  const leaves = report.outcomes.filter((item) => !item.isSuite)
  const hasNonSuiteHookFail = leaves.some(
    (item) => item.type === 'test:fail' && item.failureType === 'hookFailed',
  )
  if (!hasNonSuiteHookFail) return false
  return (
    report.complete.counts.failed === 0 ||
    leaves.length > report.complete.counts.tests
  )
}

/** What leaves a test without a result: the count of the report that says so, which also names the refusal, and the record of such a test, for a report whose count does not. Read by {@link assertNoHookCancelSkipOrTodo}, in this order. */
const TESTS_WITHOUT_RESULT: readonly {
  count: 'cancelled' | 'skipped' | 'todo'
  isOne: (item: OutcomeRecord) => boolean
}[] = [
  {
    count: 'cancelled',
    isOne: (item) =>
      item.type === 'test:fail' && item.failureType === 'cancelledByParent',
  },
  { count: 'skipped', isOne: (item) => item.skip === true },
  { count: 'todo', isOne: (item) => item.todo === true },
]

/**
 * Checks suite/top-level hook failures, cancellations, skips, and TODOs before file and leaf verification.
 * Called by {@link verifyNodeNativeTestResult}.
 *
 * @param report - Parsed NDJSON report.
 * @param citedFile - Repository-relative `testFile` for error wording.
 * @throws Typed refusal sentences for hook failures, cancelled tests, skips, or TODOs.
 * @example assertNoHookCancelSkipOrTodo(report, 'scripts/a.test.mjs')
 */
function assertNoHookCancelSkipOrTodo(
  report: ParsedNodeNativeReport,
  citedFile: string,
  refusals: ReportRefusals,
): void {
  // Check suite and top-level hook failures BEFORE cancellation so a throwing describe() before() hook reports hookFailed rather than cancelledByParent.
  if (hasSuiteHookFailure(report) || hasExtraNonSuiteHookFailure(report))
    throw new Error(refusals.hookFailed(citedFile))
  for (const { count, isOne } of TESTS_WITHOUT_RESULT)
    if (report.complete.counts[count] > 0 || report.outcomes.some(isOne))
      throw new Error(refusals[count](citedFile))
}

/**
 * Confirms that the terminal `test:complete` counts agree with a single passed or failed leaf outcome.
 * Called by {@link verifySingleLeafOutcome}.
 *
 * @param ran - Single executed leaf outcome.
 * @param complete - Terminal `test:complete` record.
 * @param citedFile - Repository-relative `testFile` for hook-failure wording.
 * @returns `'passed'` or `'failed'`.
 * @throws `countMismatch`, `hookFailed` or `retried` on any discrepancy.
 * @example assertSingleLeafCounts(ran, complete, 'scripts/a.test.mjs')
 */
function assertSingleLeafCounts(
  ran: OutcomeRecord,
  complete: CompleteRecord,
  citedFile: string,
  refusals: ReportRefusals,
): SingleTestResult {
  const { counts, success } = complete
  // The one test is counted once, under what its own record says.
  const expected =
    ran.type === 'test:fail'
      ? { failed: 1, passed: 0 }
      : { failed: 0, passed: 1 }
  if (
    counts.tests !== 1 ||
    counts.failed !== expected.failed ||
    counts.passed !== expected.passed
  )
    throw new Error(refusals.countMismatch)
  if (ran.type === 'test:fail') return 'failed'
  if (!success) throw new Error(refusals.hookFailed(citedFile))
  if (ran.retried) throw new Error(refusals.retried(citedFile))
  return 'passed'
}

/**
 * Confirms that the single executed leaf outcome matches `testTitles` exactly and agrees with the terminal `test:complete` summary counts.
 * Called by {@link verifyNodeNativeTestResult}.
 *
 * @param ran - The single non-suite leaf outcome.
 * @param complete - Terminal `test:complete` record.
 * @param testTitles - Expected exact title path array.
 * @param citedFile - Repository-relative `testFile` for error wording.
 * @returns `'passed'` or `'failed'`.
 * @throws `differentTest`, `hookFailed`, or `countMismatch` on any discrepancy.
 * @example verifySingleLeafOutcome(ran, complete, ['A', 'B'], 'scripts/a.test.mjs')
 */
function verifySingleLeafOutcome(
  ran: OutcomeRecord,
  complete: CompleteRecord,
  testTitles: readonly string[],
  citedFile: string,
  refusals: ReportRefusals,
): SingleTestResult {
  const titlesMatch =
    ran.titlePath.length === testTitles.length &&
    ran.titlePath.every((title, index) => title === testTitles[index])
  if (!titlesMatch)
    throw new Error(refusals.differentTest(formatTitlePaths([ran])))
  return assertSingleLeafCounts(ran, complete, citedFile, refusals)
}

/**
 * Verifies from the private NDJSON report of Codebook's reporter or preload that a finished run of Node's test runner, Jest or Mocha executed **exactly one leaf** matching the exact `testTitles` array and canonical `testFile`, with a complete terminal `test:complete` summary and no skips, TODOs, cancellations, collisions, or foreign files.
 *
 * Why it exists: `node --test --test-name-pattern=^A B$` can match colliding titles (e.g. `describe('A') > it('B')` vs top-level `it('A B')`), skip imperative `t.test()` subtests with 0 matches, or exit early via `process.exit(0)`; only verifying the private structured NDJSON report confirms exclusive execution of the cited leaf.
 * Called by {@link OwnedNodeTestRun.verifyResult} after process-group exit, and by `nodeNativeTest.test.ts`.
 *
 * @param input - Report file path, canonical `testFile`, repository-relative `citedFile`, expected `testTitles`, and optional byte cap.
 * @returns `'passed'` or `'failed'` for the single executed cited leaf.
 * @throws A {@link NODE_NATIVE_REPORT_REFUSAL} sentence when the report is missing, oversized, unreadable, incomplete (early `process.exit(0)`), names another file, shows a hook failure/cancellation/skip/TODO, or executes 0, >1, or a different leaf.
 * @example
 * ```ts
 * await verifyNodeNativeTestResult({
 *   reportFile: '/tmp/codebook-node-native-test-report-x/node-native-report.ndjson',
 *   testFile: '/repo/scripts/rate.test.mts',
 *   citedFile: 'scripts/rate.test.mts',
 *   testTitles: ['rate limiter', 'allows initial burst'],
 * }) // => 'passed'
 * ```
 */
export async function verifyNodeNativeTestResult(input: {
  /** The run's adapter, which names the runner in a refusal; Node's own runner by default. */
  runner?: FollowedTestRunner
  reportFile: string
  testFile: string
  citedFile: string
  testTitles: readonly string[]
  limitBytes?: number
}): Promise<SingleTestResult> {
  const refusals = testReportRefusalsOf(input.runner ?? 'node-native')
  const limitBytes = input.limitBytes ?? NODE_NATIVE_TEST_REPORT_LIMIT_BYTES
  const read = await readNodeNativeReportFile(input.reportFile, limitBytes)
  if (read.kind === 'missing') throw new Error(refusals.noReport)
  if (read.kind === 'too-large') throw new Error(refusals.tooLarge(limitBytes))
  if (read.kind === 'unreadable') throw new Error(refusals.unreadable)
  const report = parseNodeNativeReport(read.text, refusals)
  assertNoHookCancelSkipOrTodo(report, input.citedFile, refusals)
  await assertOnlyCitedFile(
    report.files,
    report.hasMissingFile,
    input.testFile,
    refusals,
  )
  const leaves = report.outcomes.filter((item) => !item.isSuite)
  if (leaves.length === 0 || report.complete.counts.tests === 0)
    throw new Error(refusals.noMatch(input.citedFile))
  if (leaves.length > 1)
    throw new Error(
      refusals.severalTests(
        leaves.length,
        input.citedFile,
        formatTitlePaths(leaves),
      ),
    )
  return verifySingleLeafOutcome(
    leaves[0]!,
    report.complete,
    input.testTitles,
    input.citedFile,
    refusals,
  )
}
