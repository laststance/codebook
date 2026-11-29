import { realpath, stat } from 'node:fs/promises'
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

import { readBoundedFile } from './readBoundedFile'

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

/** One tag of a report: an element opened, with its attribute values as written (references not decoded yet), or closed; a self-closing element gives both. */
type JunitTag =
  | { kind: 'open'; element: string; attributes: ReadonlyMap<string, string> }
  | { kind: 'close'; element: string }

/** The tags one tag of the text gave, and the position after it. */
type JunitTagRead = { tags: readonly JunitTag[]; end: number }

/** A report's reading so far: the open elements, outermost first, the titles of the open describe blocks, the test case being read, and what was gathered. */
type JunitReading = {
  openElements: string[]
  describeTitles: string[]
  testcase:
    | { title: string; hasLine: boolean; skipped: boolean; failed: boolean }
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
 * The elements Bun's JUnit reporter writes (Bun 1.4.4 and 1.4.5: `testsuites`; a `testsuite` for the file and one for each describe block; `properties` of `ci` and `commit` when it runs in CI; `testcase` with `failure` or `skipped`), and JUnit's `error`, each with the children it may hold.
 * An element anywhere else makes the report unreadable, so no element the reader does not know can carry a result, a title or a test.
 */
const JUNIT_CHILDREN: Readonly<Record<string, readonly string[]>> = {
  [DOCUMENT]: ['testsuites'],
  testsuites: ['testsuite'],
  testsuite: ['properties', 'testsuite', 'testcase'],
  properties: ['property'],
  testcase: ['failure', 'error', 'skipped'],
}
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

/**
 * The sentences {@link verifyBunTestResult} refuses a run with, each worded from what it names.
 *
 * Why it exists: `codebook://help/node-test` quotes every one of them, with placeholders for what a run names, from these same builders, so the help and the run cannot word a refusal apart.
 * Used by {@link verifyBunTestResult} and {@link refuseOtherTestFiles} when they refuse a run, and by {@link nodeTestBunHelp} for the help's `results`.
 *
 * @example
 * ```ts
 * BUN_REPORT_REFUSAL.noMatch('packages/billing/test/invoice.test.ts') // => 'The title pattern matched no test in packages/billing/test/invoice.test.ts.'
 * BUN_REPORT_REFUSAL.tooLarge(1_048_576) // => "Bun's test report is larger than 1 MiB."
 * ```
 */
export const BUN_REPORT_REFUSAL = {
  /** Bun ended before it wrote its report, for example when the test file failed to load. */
  noReport:
    'Bun wrote no test report, so Codebook cannot confirm that the cited test ran.',
  /** The report is larger than the limit read, named in MiB when the limit is a whole number of them, else in bytes. */
  tooLarge: (limitBytes: number) =>
    `Bun's test report is larger than ${limitBytes % BYTES_PER_MIB === 0 ? `${limitBytes / BYTES_PER_MIB} MiB` : `${limitBytes} bytes`}.`,
  /** The report is not the JUnit XML Bun writes. */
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
 * @param input.limitBytes - Largest report read.
 * @returns The cited test's result: `failed` when its test case holds a `<failure>` or an `<error>` (an `afterEach` hook that throws fails the test it follows), otherwise `passed`.
 * @throws A {@link BUN_REPORT_REFUSAL} sentence: when the report is missing (as a pattern that matched no test when the output holds Bun's line for one: {@link BUN_NO_MATCH_LINE}), larger than the limit or unreadable, names another file, shows a failed `beforeAll` or `afterAll` hook ({@link BUN_HOOK_CASE_NAME}), or shows zero (with Bun's line for an error between tests, a describe callback that threw: {@link BUN_ERROR_BETWEEN_TESTS_LINE}), several or a different executed test.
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
  limitBytes?: number
}): Promise<'passed' | 'failed'> {
  const {
    reportFile,
    workingFolder,
    testFile,
    citedFile,
    testTitles,
    output,
    limitBytes = BUN_TEST_REPORT_LIMIT_BYTES,
  } = input
  const plainOutput = output.replace(COLOR_CODES, '')
  const size = await stat(reportFile).then(
    (entry) => entry.size,
    () => undefined,
  )
  // Only a run Bun left without a report is named from its zero-match line; beside a report, a test that ran may have printed that line itself.
  if (size === undefined)
    throw new Error(
      BUN_NO_MATCH_LINE.test(plainOutput)
        ? BUN_REPORT_REFUSAL.noMatch(citedFile)
        : BUN_REPORT_REFUSAL.noReport,
    )
  if (size > limitBytes)
    throw new Error(BUN_REPORT_REFUSAL.tooLarge(limitBytes))
  const report = await readBoundedFile(reportFile, limitBytes)
    .then((bytes) => readBunTestReport(UTF8_DECODER.decode(bytes)))
    .catch(() => undefined)
  if (!report) throw new Error(BUN_REPORT_REFUSAL.unreadable)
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
 * @throws When the text is not such a report: an element Bun does not write there ({@link JUNIT_CHILDREN}), a tag that does not end or closes out of order, a describe block or test case without a name, a file suite without a file, describe blocks nested deeper than {@link NODE_TEST_TITLE_PATH_LIMIT}, or a root element that does not close.
 * @example
 * readBunTestReport('<testsuites><testsuite name="a.test.ts" file="a.test.ts"><testcase name="adds" /></testsuite></testsuites>') // => { files: Set { 'a.test.ts' }, executed: [{ titles: ['adds'], failed: false, isHookFailure: false }] }
 */
function readBunTestReport(text: string): BunTestReport {
  const reading: JunitReading = {
    openElements: [],
    describeTitles: [],
    testcase: undefined,
    documentEnded: false,
    files: new Set(),
    executed: [],
  }
  for (const tag of readJunitTags(text))
    if (tag.kind === 'open')
      openJunitElement(reading, tag.element, tag.attributes)
    else closeJunitElement(reading, tag.element)
  if (!reading.documentEnded)
    throw new Error('The report ends before its root element closes.')
  return { files: reading.files, executed: reading.executed }
}

/**
 * Reads a report's tags in document order, past its XML declaration and the text between tags; called by {@link readBunTestReport}.
 * @param text - The report's text.
 * @returns Each tag as it comes; a self-closing element yields its opening and its closing.
 * @throws When the declaration or a tag does not end, or a tag is none Bun writes (a comment, a processing instruction, a CDATA section or a document type).
 * @example
 * [...readJunitTags('<testsuites />')] // => [{ kind: 'open', element: 'testsuites', attributes: Map {} }, { kind: 'close', element: 'testsuites' }]
 */
function* readJunitTags(text: string): Generator<JunitTag, void, undefined> {
  let position = contentStart(text)
  for (
    let tagStart = text.indexOf('<', position);
    tagStart >= 0;
    tagStart = text.indexOf('<', position)
  ) {
    const read = text.startsWith('</', tagStart)
      ? readClosingTag(text, tagStart)
      : readOpeningTag(text, tagStart)
    position = read.end
    yield* read.tags
  }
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

/**
 * Takes in an opened element: checks that Bun writes it inside its parent, then begins a suite or test case, or marks the test case being read as skipped or failed; called by {@link readBunTestReport}.
 * @param reading - The reading so far; changed in place.
 * @param element - The element's name.
 * @param attributes - Its attribute values as written.
 * @returns When the element is taken in.
 * @throws When Bun does not write the element there, or after the root element closed.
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
  if (element === 'testsuite')
    openTestSuite(reading, parent === 'testsuite', attributes)
  else if (element === 'testcase') {
    noteReportedFile(reading, attributes)
    reading.testcase = {
      title: requiredName(attributes),
      hasLine: attributes.has('line'),
      skipped: false,
      failed: false,
    }
  }
  // Bun writes <skipped> for a test it filtered out or did not run (test.skip, test.todo), and <failure> for one that failed.
  else if (reading.testcase && element === 'skipped')
    reading.testcase.skipped = true
  else if (reading.testcase && (element === 'failure' || element === 'error'))
    reading.testcase.failed = true
}

/**
 * Begins a suite: the file's own suite, which must name its file, or a describe block, whose title joins the title path; called by {@link openJunitElement}.
 * @param reading - The reading so far; changed in place.
 * @param isDescribe - Whether the suite lies inside another suite, as only describe blocks do.
 * @param attributes - The suite's attribute values as written.
 * @returns When the suite is begun.
 * @throws When the file's suite names no file, a describe block has no name, or describe blocks nest deeper than {@link NODE_TEST_TITLE_PATH_LIMIT}, deeper than any cited title path.
 * @example
 * openTestSuite(reading, true, new Map([['name', 'invoice totals'], ['file', 'test/invoice.test.ts']])) // reading.describeTitles ends with 'invoice totals'
 */
function openTestSuite(
  reading: JunitReading,
  isDescribe: boolean,
  attributes: ReadonlyMap<string, string>,
): void {
  const file = noteReportedFile(reading, attributes)
  if (!isDescribe && file === undefined)
    throw new Error('A file suite names no file.')
  if (!isDescribe) return
  // The bound keeps every title path short, so copying it for each executed test stays linear in the report.
  if (reading.describeTitles.length >= NODE_TEST_TITLE_PATH_LIMIT)
    throw new Error(
      `Describe blocks nest deeper than ${NODE_TEST_TITLE_PATH_LIMIT}.`,
    )
  reading.describeTitles.push(requiredName(attributes))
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
 * Takes in a closed element: checks it closes the innermost open one, then ends the document, a describe block or a test case, keeping a test case without `<skipped>` as executed and marking one that stands for a failed hook ({@link BUN_HOOK_CASE_NAME}); called by {@link readBunTestReport}.
 * @param reading - The reading so far; changed in place.
 * @param element - The closed element's name.
 * @returns When the element is closed.
 * @throws When the element is not the innermost open one.
 * @example
 * closeJunitElement(reading, 'testcase') // reading.executed gains the test case unless it held <skipped>
 */
function closeJunitElement(reading: JunitReading, element: string): void {
  if (reading.openElements.pop() !== element)
    throw new Error(`The report closes ${element} out of order.`)
  const parent = reading.openElements.at(-1)
  if (parent === undefined) reading.documentEnded = true
  else if (element === 'testsuite' && parent === 'testsuite')
    reading.describeTitles.pop()
  else if (element === 'testcase') {
    const { testcase } = reading
    reading.testcase = undefined
    if (testcase && !testcase.skipped)
      reading.executed.push({
        titles: [...reading.describeTitles, testcase.title],
        failed: testcase.failed,
        // A hook has no line of its own; a test titled (unnamed) has its line.
        isHookFailure:
          testcase.title === BUN_HOOK_CASE_NAME && !testcase.hasLine,
      })
  }
}
