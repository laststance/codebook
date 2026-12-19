import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  open,
  realpath,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { nodeTestBunHelp } from '../nodeTestBunHelp'
import { planBunTestExecution } from '../utils/planBunTestExecution'
import { verifyBunTestResult } from '../utils/verifyBunTestResult'

import { answeredAtOnce } from './utils/answeredAtOnce'
import {
  createLinkIfAllowed,
  LINK_NOT_ALLOWED,
} from './utils/createLinkIfAllowed'
import { removeTestFolder } from './utils/removeTestFolder'

// The reports below are the ones Bun 1.4.5 wrote for these runs (`bun test --no-install --timeout=600000 --reporter=junit --reporter-outfile=<file> --test-name-pattern=<pattern> ./test/invoice.test.ts`, run in the package folder with CI=true; the CI test's run also had GitHub's variables, and the other-file test's run named ./test/receipt.test.ts too), with the machine's name replaced by host.invalid; Bun 1.4.4 wrote the same. A test that changes a report says how. The outputs are those runs' stdout and stderr, with the package folder written as /repo/packages/billing and line-end spaces trimmed.
const workingFolder = '/repo/packages/billing'
const testFile = '/repo/packages/billing/test/invoice.test.ts'
const citedFile = 'packages/billing/test/invoice.test.ts'

/**
 * Writes a Bun JUnit report to a new folder, where a run's `--reporter-outfile` would leave it, and returns the folder and the report's path.
 *
 * @param report - The report's text, or its bytes for a report that is not UTF-8.
 * @example
 * ```ts
 * const report = await writeReport('<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="bun test">…') // => { directory: '/tmp/codebook-bun-report-test-x', file: '/tmp/codebook-bun-report-test-x/bun-report.xml' }
 * ```
 */
async function writeReport(report: string | Buffer) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
  const file = join(directory, 'bun-report.xml')
  await writeFile(file, report)
  return { directory, file }
}

// protects=a passing cited test nested in two describe blocks is confirmed by its whole title path and reads passed; fails_when=a describe title is dropped, the file's own suite joins the title path, or a pass reads failed; no_claim=that the debugger paused in the test or that the run went through Codebook's bootstrap
test('a report where the cited test in two describe blocks passed confirms it as passed', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.016151">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000646" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testsuite name="with a discount" file="test/invoice.test.ts" line="4" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
        <testcase name="subtracts the discount before tax" classname="with a discount &gt; invoice totals" time="0.000016" file="test/invoice.test.ts" line="5" assertions="1" />
      </testsuite>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const result = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: [
        'invoice totals',
        'with a discount',
        'subtracts the discount before tax',
      ],
      output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(pass) invoice totals > with a discount > subtracts the discount before tax [0.02ms]

 1 pass
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [16.00ms]
`,
    })

    // Assert
    assert.equal(result, 'passed')
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=a sibling test the title pattern filtered out (a test case holding <skipped />) is not counted, so the cited test alone confirms the run; fails_when=the filtered sibling counts as a second matched test and the run is refused; no_claim=that Bun's pattern filtered the sibling, since the report is taken as Bun wrote it
test('a sibling test that the title pattern filtered out is not counted beside the cited test', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="1" failures="0" skipped="1" time="0.016396">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="1" failures="0" skipped="1" time="0.000551" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="2" assertions="1" failures="0" skipped="1" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000012" file="test/invoice.test.ts" line="4" assertions="1" />
      <testcase name="rounds cents to two places" classname="invoice totals" time="0" file="test/invoice.test.ts" line="7" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const result = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(pass) invoice totals > adds tax to the subtotal [0.01ms]

 1 pass
 1 filtered out
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [16.00ms]
`,
    })

    // Assert
    assert.equal(result, 'passed')
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=a cited test whose assertion failed reads failed; fails_when=a test case holding <failure> reads passed, so the run would claim a pass the test did not have; no_claim=the failure's message or the line it names
test('a cited test whose assertion failed reads failed, never passed', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="1" failures="1" skipped="1" time="0.015455">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="1" failures="1" skipped="1" time="0.000618" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="2" assertions="1" failures="1" skipped="1" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.0001" file="test/invoice.test.ts" line="4" assertions="1">
        <failure type="AssertionError" message="expect(received).toBe(expected)&#10;&#10;Expected: 111&#10;Received: 110&#10;">AssertionError: expect(received).toBe(expected)&#10;&#10;Expected: 111&#10;Received: 110&#10;&#10;      at test/invoice.test.ts:5:22&#10;</failure>
      </testcase>
      <testcase name="rounds cents to two places" classname="invoice totals" time="0" file="test/invoice.test.ts" line="7" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const result = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
1 | import { describe, expect, test } from 'bun:test'
2 |
3 | describe('invoice totals', () => {
4 |   test('adds tax to the subtotal', () => {
5 |     expect(100 + 10).toBe(111)
                         ^
error: expect(received).toBe(expected)

Expected: 111
Received: 110

      at <anonymous> (/repo/packages/billing/test/invoice.test.ts:5:22)
(fail) invoice totals > adds tax to the subtotal [0.10ms]

 0 pass
 1 filtered out
 1 fail
 1 expect() calls
Ran 1 test across 1 file. [15.00ms]
`,
    })

    // Assert
    assert.equal(result, 'failed')
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=a cited test whose test case holds JUnit's <error> reads failed, as one holding <failure> does; fails_when=only <failure> counts and a test that ended in an error reads passed; no_claim=that Bun writes <error> (Bun 1.4.5 writes <failure> for a thrown error as well)
test("a cited test whose test case holds JUnit's error element reads failed", async () => {
  // Arrange
  // The failing test's report with its <failure> written as JUnit's <error>.
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="1" failures="1" skipped="1" time="0.015455">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="1" failures="1" skipped="1" time="0.000618" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="2" assertions="1" failures="1" skipped="1" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.0001" file="test/invoice.test.ts" line="4" assertions="1">
        <error type="TypeError" message="Cannot read properties of undefined (reading &apos;tax&apos;)" />
      </testcase>
      <testcase name="rounds cents to two places" classname="invoice totals" time="0" file="test/invoice.test.ts" line="7" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const result = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: ' 0 pass\n 1 filtered out\n 1 fail\n',
    })

    // Assert
    assert.equal(result, 'failed')
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=a test outside any describe block is confirmed by its own title alone; fails_when=the file's own suite name (test/invoice.test.ts) joins the title path and the cited test reads as a different one; no_claim=a describe block without a name, for which Bun writes no suite
test('a top-level test is confirmed by its own title alone', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const result = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['formats an empty invoice'],
      output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(pass) formats an empty invoice [0.04ms]

 1 pass
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [15.00ms]
`,
    })

    // Assert
    assert.equal(result, 'passed')
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=a report Bun writes in CI, whose file suite holds the properties ci and commit, confirms the cited test; fails_when=Bun's <properties> makes a CI run's report unreadable; no_claim=the values of the properties, which the reader does not use
test('a report Bun wrote in CI with its properties confirms the cited test', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015382">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000605" hostname="host.invalid">
    <properties>
      <property name="ci" value="https://github.com/acme/billing/actions/runs/4242" />
      <property name="commit" value="0123456789abcdef0123456789abcdef01234567" />
    </properties>
    <testcase name="formats an empty invoice" classname="" time="0.000034" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const result = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['formats an empty invoice'],
      output: `bun test v1.4.5 (a7733435c)

::group::test/invoice.test.ts:
(pass) formats an empty invoice [0.03ms]

::endgroup::

 1 pass
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [15.00ms]
`,
    })

    // Assert
    assert.equal(result, 'passed')
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=titles that Bun writes with &quot; &amp; &apos; &lt; &gt; and non-ASCII text, or that a report writes as numeric references (&#34; &#x26;), compare equal to the cited titles, also a title holding the typed text &lt;, which Bun writes as &amp;lt; (&#38;lt; in numbers); fails_when=a written reference stays in a title, or a title is decoded twice (the typed &lt; turns into <), and the cited test reads as a different one; no_claim=control characters in titles, which Bun drops and the configuration refuses
test('titles written with XML references and non-ASCII text are compared as the test names them', async () => {
  // Arrange
  // The test's title holds the text &lt; as typed, which a second decoding would turn into <.
  const namedReferences =
    await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.003192">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.001029" hostname="host.invalid">
    <testsuite name="parses &quot;quoted&quot; &amp; &apos;apostrophe&apos; fields" file="test/invoice.test.ts" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testcase name="keeps &lt;tags&gt;, a typed &amp;lt; &amp; entities — 請求書 ✓" classname="parses &quot;quoted&quot; &amp; &apos;apostrophe&apos; fields" time="0.000014" file="test/invoice.test.ts" line="4" assertions="1" />
    </testsuite>
  </testsuite>
</testsuites>
`)
  // The same report with its references written as numbers, which XML allows and Bun writes for line ends.
  const numericReferences =
    await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.003192">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.001029" hostname="host.invalid">
    <testsuite name="parses &#34;quoted&#x22; &#38; &#39;apostrophe&#x27; fields" file="test/invoice.test.ts" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testcase name="keeps &#60;tags&#x3E;, a typed &#38;lt; &#x26; entities &#8212; &#x8ACB;求書 ✓" classname="parses &quot;quoted&quot; &amp; &apos;apostrophe&apos; fields" time="0.000014" file="test/invoice.test.ts" line="4" assertions="1" />
    </testsuite>
  </testsuite>
</testsuites>
`)
  const output = `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(pass) parses "quoted" & 'apostrophe' fields > keeps <tags>, a typed &lt; & entities — 請求書 ✓ [0.01ms]

 1 pass
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [3.00ms]
`
  const testTitles = [
    `parses "quoted" & 'apostrophe' fields`,
    'keeps <tags>, a typed &lt; & entities — 請求書 ✓',
  ]
  try {
    // Act
    const namedResult = await verifyBunTestResult({
      reportFile: namedReferences.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles,
      output,
    })
    const numericResult = await verifyBunTestResult({
      reportFile: numericReferences.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles,
      output,
    })

    // Assert
    assert.equal(namedResult, 'passed')
    assert.equal(numericResult, 'passed')
  } finally {
    await removeTestFolder(namedReferences.directory)
    await removeTestFolder(numericReferences.directory)
  }
})

// protects=a run whose report executed no test fails as a pattern that matched no test, also when Bun exits 0 without its own zero-match line because the pattern matched only a test.todo or a test.skip; fails_when=a run whose cited test never ran reads passed or names another cause; no_claim=Bun's exit code, which the caller judges
test('a cited test.todo or test.skip that Bun did not run fails the run as matching no test', async () => {
  // Arrange
  const todo = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3" assertions="0" failures="0" skipped="3" time="0.015969">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="3" assertions="0" failures="0" skipped="3" time="0.000676" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="3" assertions="0" failures="0" skipped="3" time="0" hostname="host.invalid">
      <testcase name="applies a coupon" classname="invoice totals" time="0" file="test/invoice.test.ts" line="4" assertions="0">
        <skipped message="TODO" />
      </testcase>
      <testcase name="converts currencies" classname="invoice totals" time="0" file="test/invoice.test.ts" line="5" assertions="0">
        <skipped />
      </testcase>
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0" file="test/invoice.test.ts" line="6" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  const skip = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3" assertions="0" failures="0" skipped="3" time="0.01653">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="3" assertions="0" failures="0" skipped="3" time="0.000587" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="3" assertions="0" failures="0" skipped="3" time="0" hostname="host.invalid">
      <testcase name="applies a coupon" classname="invoice totals" time="0" file="test/invoice.test.ts" line="4" assertions="0">
        <skipped />
      </testcase>
      <testcase name="converts currencies" classname="invoice totals" time="0" file="test/invoice.test.ts" line="5" assertions="0">
        <skipped />
      </testcase>
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0" file="test/invoice.test.ts" line="6" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: todo.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'applies a coupon'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(todo) invoice totals > applies a coupon

 0 pass
 2 filtered out
 1 todo
 0 fail
Ran 1 test across 1 file. [15.00ms]
`,
      }),
      {
        message:
          'The title pattern matched no test in packages/billing/test/invoice.test.ts.',
      },
    )
    await assert.rejects(
      verifyBunTestResult({
        reportFile: skip.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'converts currencies'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(skip) invoice totals > converts currencies

 0 pass
 1 skip
 0 fail
Ran 1 test across 1 file. [16.00ms]
`,
      }),
      {
        message:
          'The title pattern matched no test in packages/billing/test/invoice.test.ts.',
      },
    )
  } finally {
    await removeTestFolder(todo.directory)
    await removeTestFolder(skip.directory)
  }
})

// protects=Bun's own "matched 0 tests" line, plain or in color, fails the run as a pattern that matched no test when no report was written; fails_when=such a run reads as having no report, or passes; no_claim=that Bun 1.4.5 leaves the report out then (it wrote one in every run tried)
test("Bun's own zero-match line fails the run as matching no test when no report was written", async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: join(directory, 'bun-report.xml'),
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds a late fee'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:

error: regex "^invoice totals adds a late fee$" matched 0 tests. Searched 1 file (skipping 2 tests) [16.00ms]
`,
      }),
      {
        message:
          'The title pattern matched no test in packages/billing/test/invoice.test.ts.',
      },
    )
    // The same run with FORCE_COLOR=1, whose color codes Bun writes inside the line.
    await assert.rejects(
      verifyBunTestResult({
        reportFile: join(directory, 'bun-report.xml'),
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds a late fee'],
        output:
          '\u001b[0m\u001b[1mbun test \u001b[0m\u001b[2mv1.4.5 (a7733435c)\u001b[0m\n\u001b[0m\ntest/invoice.test.ts:\n\n\u001b[31merror\u001b[0m\u001b[2m:\u001b[0m regex \u001b[1m"^invoice totals adds a late fee$"\u001b[0m matched 0 tests. Searched 1 file (skipping 2 tests) \u001b[0m\u001b[2m[\u001b[1m60.00ms\u001b[0m\u001b[2m]\u001b[0m\n',
      }),
      {
        message:
          'The title pattern matched no test in packages/billing/test/invoice.test.ts.',
      },
    )
  } finally {
    await removeTestFolder(directory)
  }
})

// protects=a describe callback that threw while Bun collected the tests, whose tests Bun then left out of the report, fails the run with the between-tests sentence, also when Bun printed in color and when the describe block was nested; fails_when=such a run reads as a title pattern that matched no test, which sends the learner to the titles; no_claim=a throw at the file's top level or in a preload, after which Bun writes no report (that run keeps the no-report sentence)
test('a describe callback that threw while Bun collected the tests fails the run as an error between tests', async () => {
  // Arrange
  const describeThrew =
    await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="0" failures="0" skipped="1" time="0.019968">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="0" failures="0" skipped="1" time="0.002442" hostname="host.invalid">
    <testsuite name="receipts" file="test/invoice.test.ts" line="9" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
      <testcase name="prints the paid total" classname="receipts" time="0" file="test/invoice.test.ts" line="10" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  const nestedDescribeThrew =
    await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="0" failures="0" skipped="1" time="0.017703">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="0" failures="0" skipped="1" time="0.000717" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0" file="test/invoice.test.ts" line="4" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: describeThrew.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds tax to the subtotal'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:

# Unhandled error between tests
-------------------------------
1 | import { describe, expect, test } from 'bun:test'
2 |
3 | describe('invoice totals', () => {
4 |   const rates = JSON.parse('{ "tax": ')
                         ^
SyntaxError: JSON Parse error: Unexpected EOF
      at <anonymous> (/repo/packages/billing/test/invoice.test.ts:4:22)
-------------------------------


 0 pass
 1 filtered out
 0 fail
 1 error
Ran 0 tests across 1 file. [19.00ms]
`,
      }),
      {
        message:
          'Bun reported an error between tests while it loaded packages/billing/test/invoice.test.ts (a describe callback threw), so the cited test did not run.',
      },
    )
    // The same run with FORCE_COLOR=1, whose color codes Bun writes inside the line.
    await assert.rejects(
      verifyBunTestResult({
        reportFile: describeThrew.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds tax to the subtotal'],
        output:
          "\u001b[0m\u001b[1mbun test \u001b[0m\u001b[2mv1.4.5 (a7733435c)\u001b[0m\n\u001b[0m\ntest/invoice.test.ts:\n\u001b[0m\n\u001b[1m\u001b[2m#\u001b[0m \u001b[31m\u001b[1mUnhandled error\u001b[0m\u001b[2m between tests\u001b[0m\n\u001b[2m-------------------------------\u001b[0m\n\u001b[0m\u001b[1m1 |\u001b[0m \u001b[0m\u001b[35mimport\u001b[0m { describe, expect, test } \u001b[0m\u001b[35mfrom\u001b[0m \u001b[0m\u001b[32m'bun:test'\u001b[0m\n\u001b[0m\u001b[1m2 |\u001b[0m\n\u001b[0m\u001b[1m3 |\u001b[0m describe(\u001b[0m\u001b[32m'invoice totals'\u001b[0m, () => {\n\u001b[0m\u001b[1m4 |\u001b[0m   \u001b[0m\u001b[35mconst\u001b[0m rates = JSON\u001b[0m\u001b[3m\u001b[1m.parse\u001b[0m(\u001b[0m\u001b[32m'{ \"tax\": '\u001b[0m)\n                         \u001b[31m\u001b[1m^\u001b[0m\n\u001b[0m\u001b[31mSyntaxError\u001b[0m\u001b[2m:\u001b[0m \u001b[1mJSON Parse error: Unexpected EOF\u001b[0m\n\u001b[0m      \u001b[2mat \u001b[0m\u001b[0m\u001b[2m<anonymous>\u001b[0m\u001b[2m (\u001b[0m\u001b[0m\u001b[36m\u001b[2m/repo/packages/billing/\u001b[0m\u001b[36mtest/invoice.test.ts\u001b[0m\u001b[2m:\u001b[0m\u001b[33m4\u001b[0m\u001b[2m:\u001b[33m22\u001b[0m\u001b[2m)\u001b[0m\n\u001b[0m\u001b[2m-------------------------------\u001b[0m\n\n\n 0 pass\u001b[0m\n \u001b[0m\u001b[2m1 filtered out\u001b[0m\n\u001b[0m\u001b[2m 0 fail\u001b[0m\n \u001b[0m\u001b[31m1 error\u001b[0m\nRan 0 tests across 1 file. \u001b[0m\u001b[2m[\u001b[1m17.00ms\u001b[0m\u001b[2m]\u001b[0m\n",
      }),
      {
        message:
          'Bun reported an error between tests while it loaded packages/billing/test/invoice.test.ts (a describe callback threw), so the cited test did not run.',
      },
    )
    await assert.rejects(
      verifyBunTestResult({
        reportFile: nestedDescribeThrew.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: [
          'invoice totals',
          'with a discount',
          'subtracts the discount before tax',
        ],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:

# Unhandled error between tests
-------------------------------
3 | describe('invoice totals', () => {
4 |   test('adds tax to the subtotal', () => {
5 |     expect(100 + 10).toBe(110)
6 |   })
7 |   describe('with a discount', () => {
8 |     const discounts = JSON.parse('{ "rate": ')
                               ^
SyntaxError: JSON Parse error: Unexpected EOF
      at <anonymous> (/repo/packages/billing/test/invoice.test.ts:8:28)
-------------------------------


 0 pass
 1 filtered out
 0 fail
 1 error
Ran 0 tests across 1 file. [17.00ms]
`,
      }),
      {
        message:
          'Bun reported an error between tests while it loaded packages/billing/test/invoice.test.ts (a describe callback threw), so the cited test did not run.',
      },
    )
  } finally {
    await removeTestFolder(describeThrew.directory)
    await removeTestFolder(nestedDescribeThrew.directory)
  }
})

// protects=a real zero-match run, whose report lists every test as skipped and whose output holds Bun's zero-match line but no error between tests, keeps the zero-match sentence; fails_when=the between-tests sentence replaces it although Bun printed no such error; no_claim=the report alone without Bun's zero-match line, which the test.todo test covers
test('a title pattern that matched nothing keeps the zero-match sentence when Bun printed no error between tests', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="0" failures="0" skipped="2" time="0.017056">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="0" failures="0" skipped="2" time="0.0007" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="2" assertions="0" failures="0" skipped="2" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0" file="test/invoice.test.ts" line="4" assertions="0">
        <skipped />
      </testcase>
      <testcase name="rounds cents to two places" classname="invoice totals" time="0" file="test/invoice.test.ts" line="7" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: report.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds a late fee'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:

error: regex "^invoice totals adds a late fee$" matched 0 tests. Searched 1 file (skipping 2 tests) [17.00ms]
`,
      }),
      {
        message:
          'The title pattern matched no test in packages/billing/test/invoice.test.ts.',
      },
    )
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=a run whose cited test executed and passed reads passed although its output holds Bun's between-tests line for another describe block, as the line is read only when no case ran; fails_when=a line in the output refuses or changes a test that ran, which any test can print; no_claim=the run's exit code 1, which the caller judges
test('a cited test that passed still reads passed when Bun printed an error between tests for another describe block', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.017912">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.001011" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000287" file="test/invoice.test.ts" line="4" assertions="1" />
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const result = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:

# Unhandled error between tests
-------------------------------
4 |   test('adds tax to the subtotal', () => {
5 |     expect(100 + 10).toBe(110)
6 |   })
7 | })
8 | describe('receipts', () => {
9 |   const template = JSON.parse('{ "footer": ')
                            ^
SyntaxError: JSON Parse error: Unexpected EOF
      at <anonymous> (/repo/packages/billing/test/invoice.test.ts:9:25)
-------------------------------

(pass) invoice totals > adds tax to the subtotal [0.29ms]

 1 pass
 0 fail
 1 error
 1 expect() calls
Ran 1 test across 1 file. [17.00ms]
`,
    })

    // Assert
    assert.equal(result, 'passed')
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=a cited test that ran and passed reads passed although it printed a line of the shape of Bun's zero-match line, since Bun's report shows it executed and that line is read only for a run Bun left without a report; fails_when=a line the test itself prints refuses the run as a pattern that matched no test, which any test of a tool that relays Bun's output can print; no_claim=the run's exit code 0, which the caller judges
test("a cited test that passed still reads passed when it printed a line like Bun's zero-match line", async () => {
  // Arrange
  // The run's cited test printed console.log('error: regex "^x$" matched 0 tests. Searched 1 file (skipping 2 tests)') before its assertion, so its sibling sits on line 8.
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="1" failures="0" skipped="1" time="0.004311">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="1" failures="0" skipped="1" time="0.00085" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="2" assertions="1" failures="0" skipped="1" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000043" file="test/invoice.test.ts" line="4" assertions="1" />
      <testcase name="rounds cents to two places" classname="invoice totals" time="0" file="test/invoice.test.ts" line="8" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const result = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
error: regex "^x$" matched 0 tests. Searched 1 file (skipping 2 tests)
(pass) invoice totals > adds tax to the subtotal [0.04ms]

 1 pass
 1 filtered out
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [4.00ms]
`,
    })

    // Assert
    assert.equal(result, 'passed')
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=a title pattern that matched two tests whose titles join alike fails the run and lists both title paths; fails_when=the first matched test is taken as the cited one, so a capture of either test could be claimed; no_claim=which of the two tests reached a declared stop
test('a title pattern that matched two tests whose titles join alike fails the run and names both', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="2" failures="0" skipped="0" time="0.015674">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="2" failures="0" skipped="0" time="0.000753" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000014" file="test/invoice.test.ts" line="4" assertions="1" />
    </testsuite>
    <testsuite name="invoice" file="test/invoice.test.ts" line="8" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testsuite name="totals" file="test/invoice.test.ts" line="9" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
        <testcase name="adds tax to the subtotal" classname="totals &gt; invoice" time="0.000005" file="test/invoice.test.ts" line="10" assertions="1" />
      </testsuite>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: report.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds tax to the subtotal'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(pass) invoice totals > adds tax to the subtotal [0.01ms]
(pass) invoice > totals > adds tax to the subtotal

 2 pass
 0 fail
 2 expect() calls
Ran 2 tests across 1 file. [15.00ms]
`,
      }),
      {
        message:
          'The title pattern matched 2 tests in packages/billing/test/invoice.test.ts: ["invoice totals","adds tax to the subtotal"], ["invoice","totals","adds tax to the subtotal"]; Codebook requires exactly the cited test.',
      },
    )
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=a test file that throws while it loads, for which Bun writes no report, fails the run as unconfirmed; fails_when=a missing report reads as a pass or as a pattern that matched no test; no_claim=the load error's text, which the run's output keeps
test('a run whose test file threw while loading fails because Bun wrote no report', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: join(directory, 'bun-report.xml'),
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds tax to the subtotal'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:

# Unhandled error between tests
-------------------------------
1 | import { describe, expect, test } from 'bun:test'
2 |
3 | const rates = JSON.parse('{ "tax": ')
                       ^
SyntaxError: JSON Parse error: Unexpected EOF
      at /repo/packages/billing/test/invoice.test.ts:3:20
-------------------------------


 0 pass
 1 fail
 1 error
Ran 1 test across 1 file. [15.00ms]
`,
      }),
      {
        message:
          'Bun wrote no test report, so Codebook cannot confirm that the cited test ran.',
      },
    )
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=a run that left no report at Codebook's path while its working folder holds a bunfig.toml names that file's own JUnit path (a junit setting under [test.reporter]) as a cause, since Bun 1.4.5 then writes its report only there, while a run whose folder holds none keeps the bare no-report sentence; fails_when=such a run ends with the bare "Bun wrote no test report" sentence, which names no cause the learner can act on, or a run without a bunfig.toml gets the bunfig sentence; why_new=crf#48 (Cycle 0156 /gstack-ship final-range CodeRabbit CLI pass): the report check never knew the plan's bunfig fact; seam=none; no_claim=that Bun leaves Codebook's path empty then (the real-Bun test below), and what the bunfig.toml holds (Codebook does not read it)
test('a run without a report beside a bunfig.toml names that file’s own report path as a cause', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
  const passingRunWithoutReport = {
    reportFile: join(directory, 'bun-report.xml'),
    workingFolder,
    testFile,
    citedFile,
    testTitles: ['invoice totals', 'adds tax to the subtotal'],
    output: `bun test v1.4.5 (a7733435c)

 1 pass
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [3.00ms]
`,
  }
  try {
    // Act
    const besideBunfig = await verifyBunTestResult({
      ...passingRunWithoutReport,
      workingFolderHasBunfig: true,
    }).then(
      () => 'confirmed',
      (error: unknown) => (error instanceof Error ? error.message : ''),
    )
    const withoutBunfig = await verifyBunTestResult({
      ...passingRunWithoutReport,
      workingFolderHasBunfig: false,
    }).then(
      () => 'confirmed',
      (error: unknown) => (error instanceof Error ? error.message : ''),
    )

    // Assert
    assert.equal(
      besideBunfig,
      "Bun wrote no test report, so Codebook cannot confirm that the cited test ran. If the working folder's bunfig.toml sets a junit path under [test.reporter], Bun wrote its report to that path instead, which Codebook does not read.",
    )
    assert.equal(
      withoutBunfig,
      'Bun wrote no test report, so Codebook cannot confirm that the cited test ran.',
    )
  } finally {
    await removeTestFolder(directory)
  }
})

/** How long the real Bun case may take before the test fails, a slow runner's cold Bun start included. */
const REAL_BUN_CASE_TIMEOUT_MS = 60_000

// Value: protects=crf#48's premise on the real Bun: a package whose bunfig.toml names its own JUnit path under [test.reporter] gets its report only at that path, never at the --reporter-outfile Codebook gives, so a passing test's run is refused, and the refusal names that setting from the plan's own bunfig fact; fails_when=Bun writes Codebook's path after all (the sentence would then name a cause that cannot happen), or the check refuses such a run with the bare no-report sentence, which names no cause; why_new=crf#48 (Cycle 0156 /gstack-ship final-range CodeRabbit CLI pass, the driving agent's Bun 1.4.5 check): no test ran Bun beside a bunfig.toml that sets a reporter path; seam=none; no_claim=Bun releases other than the one the lookup finds (.bun-version pins 1.4.5), a reporter path in a global bunfig.toml (the plan reads only the working folder's), and Codebook's own launch with its test bootstrap (bunTestBootstrap's real-Bun tests)
test(
  'a passing Bun test whose bunfig.toml names its own JUnit path leaves no report at Codebook’s path, and the refusal names that setting',
  { timeout: REAL_BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const folder = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-bun-report-bunfig-')),
    )
    t.after(() => removeTestFolder(folder))
    await mkdir(join(folder, 'test'))
    await writeFile(
      join(folder, 'package.json'),
      '{ "name": "bun-report-path-fixture", "private": true }\n',
    )
    await writeFile(
      join(folder, 'bunfig.toml'),
      '[test.reporter]\njunit = "learner-report.xml"\n',
    )
    await writeFile(
      join(folder, 'test', 'invoice.test.ts'),
      [
        "import { describe, expect, test } from 'bun:test'",
        '',
        "describe('invoice totals', () => {",
        "  test('adds tax to the subtotal', () => {",
        '    expect(100 + 10).toBe(110)',
        '  })',
        '})',
        '',
      ].join('\n'),
    )
    const reportDirectory = await mkdtemp(
      join(tmpdir(), 'codebook-bun-report-test-'),
    )
    t.after(() => removeTestFolder(reportDirectory))
    const reportFile = join(reportDirectory, 'bun-report.xml')
    const plan = await planBunTestExecution({
      root: folder,
      testFile: join(folder, 'test', 'invoice.test.ts'),
    })

    // Act
    const ran = await promisify(execFile)(
      plan.bun.executable,
      [
        'test',
        '--no-install',
        '--reporter=junit',
        `--reporter-outfile=${reportFile}`,
        '--test-name-pattern=^invoice totals adds tax to the subtotal$',
        plan.testPath,
      ],
      { cwd: plan.workingFolder },
    )
    const refusal = await verifyBunTestResult({
      reportFile,
      workingFolder: plan.workingFolder,
      testFile: join(folder, 'test', 'invoice.test.ts'),
      citedFile: 'test/invoice.test.ts',
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: `${ran.stdout}${ran.stderr}`,
      workingFolderHasBunfig: plan.summary.workingFolderHasBunfig,
    }).then(
      () => 'confirmed',
      (error: unknown) => (error instanceof Error ? error.message : ''),
    )
    const wroteLearnerReport = await stat(
      join(folder, 'learner-report.xml'),
    ).then(
      (status) => status.isFile(),
      () => false,
    )
    const wroteCodebookReport = await stat(reportFile).then(
      () => true,
      () => false,
    )

    // Assert
    assert.deepEqual(
      { wroteLearnerReport, wroteCodebookReport },
      { wroteLearnerReport: true, wroteCodebookReport: false },
      `${ran.stdout}${ran.stderr}`,
    )
    assert.equal(
      refusal,
      "Bun wrote no test report, so Codebook cannot confirm that the cited test ran. If the working folder's bunfig.toml sets a junit path under [test.reporter], Bun wrote its report to that path instead, which Codebook does not read.",
    )
  },
)

// protects=a report larger than the limit fails the run before any of it is read; fails_when=a report over the limit is read and confirms the test; no_claim=the memory a read within the limit takes
test('a report larger than the limit fails the run unread', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="1" failures="0" skipped="1" time="0.016396">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="1" failures="0" skipped="1" time="0.000551" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="2" assertions="1" failures="0" skipped="1" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000012" file="test/invoice.test.ts" line="4" assertions="1" />
      <testcase name="rounds cents to two places" classname="invoice totals" time="0" file="test/invoice.test.ts" line="7" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: report.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds tax to the subtotal'],
        output: ' 1 pass\n 1 filtered out\n 0 fail\n',
        limitBytes: 512,
      }),
      { message: "Bun's test report is larger than 512 bytes." },
    )
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=the default limit is 1 MiB and its refusal reads as the help quotes it; fails_when=the default limit moves, or the sentence names it in bytes; no_claim=how large real reports grow
test('a report one byte over 1 MiB fails the run with the 1 MiB sentence', async () => {
  // Arrange
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`
  // The top-level test's report, padded with spaces to one byte over 1 MiB.
  const report = await writeReport(
    `${xml}${' '.repeat(1_048_577 - Buffer.byteLength(xml))}`,
  )
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: report.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['formats an empty invoice'],
        output: ' 1 pass\n 0 fail\n',
      }),
      { message: "Bun's test report is larger than 1 MiB." },
    )
  } finally {
    await removeTestFolder(report.directory)
  }
})

// Value: protects=a run whose report path holds a named pipe that no writer opens is refused at once with the unreadable-report sentence, so the run's result check settles, and with it the stop and the release of the run, which await that check; fails_when=the report is opened for a blocking read after a size check that a pipe (size 0) passes, so the check waits for a writer for ever and wedges the run and every later start in the window; why_new=every report the tests wrote was a regular file (QA probe 002 on c75d84f6 had not settled after 5 s); seam=none; no_claim=what Bun does with a pipe at its --reporter-outfile, or a pipe on Windows, which has none in a folder
test(
  'a named pipe at the report path fails the run at once as an unreadable report, never waiting for a writer',
  {
    timeout: 30_000,
    skip:
      process.platform === 'win32'
        ? 'Windows has no named pipe in a folder, and no mkfifo to create one'
        : false,
  },
  async (context) => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
    const reportFile = join(directory, 'bun-report.xml')
    // An open that waits on the pipe would keep this process alive: the hook, which runs also when the body is stopped at its time bound, gives the pipe a writer before it removes the folder; registered before mkfifo, so a failed mkfifo still removes the folder.
    context.after(async () => {
      await open(reportFile, constants.O_WRONLY | constants.O_NONBLOCK).then(
        (writer) => writer.close(),
        () => undefined,
      )
      await removeTestFolder(directory)
    })
    await promisify(execFile)('mkfifo', [reportFile])

    // Act
    const outcome = await answeredAtOnce(
      verifyBunTestResult({
        reportFile,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['formats an empty invoice'],
        output: ' 1 pass\n 0 fail\n',
      }).then(
        (result) => `confirmed ${result}`,
        (error: unknown) =>
          error instanceof Error ? error.message : String(error),
      ),
      "the report's check",
    )

    // Assert
    assert.equal(outcome, 'Bun wrote an unreadable test report.')
  },
)

// Value: protects=a link at the report path is refused with the unreadable-report sentence, also when it leads to a report that would confirm the cited test, so the result is read only from the file at the path Codebook gave Bun; fails_when=the reader follows the link and confirms the cited test from another file; why_new=no test put a link at the report path, and the reader's size check and open both followed one; seam=none; no_claim=a link in a folder above the report, which the open follows as any path's folders are
test('a link at the report path fails the run as an unreadable report, even when it leads to a report of the cited test', async (context) => {
  // Arrange
  // The top-level test's report, in a folder of its own that the link leads to.
  const linkedReport = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`)
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
  context.after(async () => {
    await removeTestFolder(directory)
    await removeTestFolder(linkedReport.directory)
  })
  const reportFile = join(directory, 'bun-report.xml')
  if (!(await createLinkIfAllowed(linkedReport.file, reportFile)))
    return context.skip(LINK_NOT_ALLOWED)

  // Act / Assert
  await assert.rejects(
    verifyBunTestResult({
      reportFile,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['formats an empty invoice'],
      output: ' 1 pass\n 0 fail\n',
    }),
    { message: 'Bun wrote an unreadable test report.' },
  )
})

// protects=a report that names another test file beside the cited one fails the run; fails_when=a test of another file counts toward the cited file's result; no_claim=why Bun ran the other file, since the command names one
test('a report that names another test file beside the cited one fails the run', async () => {
  // Arrange
  const packageFolder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-package-test-')),
  )
  await mkdir(join(packageFolder, 'test'))
  await writeFile(
    join(packageFolder, 'test', 'invoice.test.ts'),
    "import { describe, expect, test } from 'bun:test'\n",
  )
  await writeFile(
    join(packageFolder, 'test', 'receipt.test.ts'),
    "import { describe, expect, test } from 'bun:test'\n",
  )
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3" assertions="2" failures="0" skipped="1" time="0.014892">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="1" failures="0" skipped="1" time="0.000572" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="2" assertions="1" failures="0" skipped="1" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000015" file="test/invoice.test.ts" line="4" assertions="1" />
      <testcase name="rounds cents to two places" classname="invoice totals" time="0" file="test/invoice.test.ts" line="7" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
  <testsuite name="test/receipt.test.ts" file="test/receipt.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000083" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/receipt.test.ts" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000004" file="test/receipt.test.ts" line="4" assertions="1" />
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: report.file,
        workingFolder: packageFolder,
        testFile: join(packageFolder, 'test', 'invoice.test.ts'),
        citedFile,
        testTitles: ['invoice totals', 'adds tax to the subtotal'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(pass) invoice totals > adds tax to the subtotal [0.01ms]

test/receipt.test.ts:
(pass) invoice totals > adds tax to the subtotal

 2 pass
 1 filtered out
 0 fail
 2 expect() calls
Ran 2 tests across 2 files. [14.00ms]
`,
      }),
      {
        message:
          'Bun reported another test file, test/receipt.test.ts, beside the cited one.',
      },
    )
  } finally {
    await removeTestFolder(report.directory)
    await removeTestFolder(packageFolder)
  }
})

// protects=a report that names the cited test file through a linked folder counts it as the cited file, since its real path is the cited one; fails_when=the report's path is compared only as written and a run of the cited test is refused as another file; no_claim=that Bun names a file through a link (Bun 1.4.5 names a linked folder's test file by its real path)
test('a report that names the cited test file through a linked folder counts it as the cited file', async () => {
  // Arrange
  const packageFolder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-package-test-')),
  )
  await mkdir(join(packageFolder, 'test'))
  await writeFile(
    join(packageFolder, 'test', 'invoice.test.ts'),
    "import { expect, test } from 'bun:test'\n",
  )
  await symlink(join(packageFolder, 'test'), join(packageFolder, 'linked'))
  // The top-level test's report with its file named through the linked folder.
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="linked/invoice.test.ts" file="linked/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="linked/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const result = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder: packageFolder,
      testFile: join(packageFolder, 'test', 'invoice.test.ts'),
      citedFile,
      testTitles: ['formats an empty invoice'],
      output: ' 1 pass\n 0 fail\n',
    })

    // Assert
    assert.equal(result, 'passed')
  } finally {
    await removeTestFolder(report.directory)
    await removeTestFolder(packageFolder)
  }
})

// protects=a run whose only executed test has another title path than the cited one fails as a different test; fails_when=the joined titles are compared instead of the title arrays, so describe("invoice") > describe("totals") passes for describe("invoice totals"); no_claim=what the different test did
test('a run whose only executed test has other titles than the cited ones fails as a different test', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.018234">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000687" hostname="host.invalid">
    <testsuite name="invoice" file="test/invoice.test.ts" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testsuite name="totals" file="test/invoice.test.ts" line="4" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
        <testcase name="adds tax to the subtotal" classname="totals &gt; invoice" time="0.000017" file="test/invoice.test.ts" line="5" assertions="1" />
      </testsuite>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: report.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds tax to the subtotal'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(pass) invoice > totals > adds tax to the subtotal [0.02ms]

 1 pass
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [18.00ms]
`,
      }),
      {
        message:
          'Bun ran a different test instead of the cited test: ["invoice","totals","adds tax to the subtotal"].',
      },
    )
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=a beforeAll hook that failed or timed out, in a describe block or in a preload file (as Codebook's own hold is), fails the run with the hook sentence, though the cited test is absent from the report; fails_when=the hook's (unnamed) case reads as a different test the pattern ran, or the run reads as a pattern that matched no test; no_claim=which hook failed, which the run's output names
test('a beforeAll hook that failed or timed out, in a describe block or a preload, fails the run as a failed hook', async () => {
  // Arrange
  const describeHook = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="0" failures="1" skipped="0" time="0.020613">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="0" failures="1" skipped="0" time="0.002405" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="1" skipped="0" time="0" hostname="host.invalid">
      <testcase name="(unnamed)" classname="invoice totals" time="0.000302" file="test/invoice.test.ts" assertions="0">
        <failure type="Error" message="the tax table did not load">Error: the tax table did not load&#10;      at test/invoice.test.ts:5:49&#10;</failure>
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  // The run named --preload ./hold.ts, whose beforeAll threw.
  const preloadHook = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="0" failures="1" skipped="0" time="0.015826">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="0" failures="1" skipped="0" time="0.000757" hostname="host.invalid">
    <testcase name="(unnamed)" classname="" time="0.000101" file="test/invoice.test.ts" assertions="0">
      <failure type="Error" message="the hold was never released">Error: the hold was never released&#10;      at hold.ts:4:48&#10;</failure>
    </testcase>
  </testsuite>
</testsuites>
`)
  // The run gave --timeout=200 to a beforeAll that waits 1 s.
  const timedOutHook = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="0" failures="1" skipped="0" time="0.217114">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="0" failures="1" skipped="0" time="0.201726" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="1" skipped="0" time="0.201" hostname="host.invalid">
      <testcase name="(unnamed)" classname="invoice totals" time="0.201066" file="test/invoice.test.ts" assertions="0">
        <failure type="TimeoutError" message="test timed out" />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: describeHook.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds tax to the subtotal'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
1 | import { beforeAll, describe, expect, test } from 'bun:test'
2 |
3 | describe('invoice totals', () => {
4 |   beforeAll(() => {
5 |     throw new Error('the tax table did not load')
                                                    ^
error: the tax table did not load
      at <anonymous> (/repo/packages/billing/test/invoice.test.ts:5:49)
(fail) invoice totals > (unnamed) [0.30ms]

 0 pass
 1 fail
Ran 1 test across 1 file. [20.00ms]
`,
      }),
      {
        message:
          "A beforeAll or afterAll hook failed or timed out while Bun ran packages/billing/test/invoice.test.ts, so Bun reported an unnamed failure for it; Codebook cannot confirm the cited test's result.",
      },
    )
    await assert.rejects(
      verifyBunTestResult({
        reportFile: preloadHook.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['formats an empty invoice'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
1 | import { beforeAll } from 'bun:test'
2 |
3 | beforeAll(() => {
4 |   throw new Error('the hold was never released')
                                                   ^
error: the hold was never released
      at <anonymous> (/repo/packages/billing/hold.ts:4:48)
(fail) (unnamed) [0.10ms]

 0 pass
 1 fail
Ran 1 test across 1 file. [15.00ms]
`,
      }),
      {
        message:
          "A beforeAll or afterAll hook failed or timed out while Bun ran packages/billing/test/invoice.test.ts, so Bun reported an unnamed failure for it; Codebook cannot confirm the cited test's result.",
      },
    )
    await assert.rejects(
      verifyBunTestResult({
        reportFile: timedOutHook.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds tax to the subtotal'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(fail) invoice totals > (unnamed) [201.07ms]
  ^ a beforeEach/afterEach hook timed out for this test.

 0 pass
 1 fail
Ran 1 test across 1 file. [217.00ms]
`,
      }),
      {
        message:
          "A beforeAll or afterAll hook failed or timed out while Bun ran packages/billing/test/invoice.test.ts, so Bun reported an unnamed failure for it; Codebook cannot confirm the cited test's result.",
      },
    )
  } finally {
    for (const report of [describeHook, preloadHook, timedOutHook])
      await removeTestFolder(report.directory)
  }
})

// protects=an afterAll hook that failed after the cited test passed fails the run with the hook sentence instead of naming two matched tests; fails_when=the hook's (unnamed) case counts as a second matched test, or the cited test's pass is confirmed beside the failed hook; no_claim=what the hook left behind, which the run's output names
test('an afterAll hook that failed after the cited test passed fails the run as a failed hook', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="1" failures="1" skipped="0" time="0.017887">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="1" failures="1" skipped="0" time="0.001096" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="2" assertions="1" failures="1" skipped="0" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000274" file="test/invoice.test.ts" line="7" assertions="1" />
      <testcase name="(unnamed)" classname="invoice totals" time="0.000098" file="test/invoice.test.ts" assertions="0">
        <failure type="Error" message="the invoice database did not close">Error: the invoice database did not close&#10;      at test/invoice.test.ts:5:57&#10;</failure>
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: report.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['invoice totals', 'adds tax to the subtotal'],
        output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(pass) invoice totals > adds tax to the subtotal [0.27ms]
1 | import { afterAll, describe, expect, test } from 'bun:test'
2 |
3 | describe('invoice totals', () => {
4 |   afterAll(() => {
5 |     throw new Error('the invoice database did not close')
                                                            ^
error: the invoice database did not close
      at <anonymous> (/repo/packages/billing/test/invoice.test.ts:5:57)
(fail) invoice totals > (unnamed) [0.10ms]

 1 pass
 1 fail
 1 expect() calls
Ran 2 tests across 1 file. [17.00ms]
`,
      }),
      {
        message:
          "A beforeAll or afterAll hook failed or timed out while Bun ran packages/billing/test/invoice.test.ts, so Bun reported an unnamed failure for it; Codebook cannot confirm the cited test's result.",
      },
    )
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=a test that the file titles (unnamed), which Bun reports with its line, is confirmed as the cited test, and so is a test case without a line under its own title; fails_when=every (unnamed) case, or every case without a line, is taken for a failed hook, so such a test can never be cited; no_claim=that Bun writes a test case without a line for a test (Bun 1.4.5 leaves the line out only for a hook)
test('a test titled (unnamed), which Bun reports with its line, still counts as the cited test', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.017542">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000626" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testcase name="(unnamed)" classname="invoice totals" time="0.000017" file="test/invoice.test.ts" line="4" assertions="1" />
    </testsuite>
  </testsuite>
</testsuites>
`)
  // The top-level test's report with the line left out of its test case.
  const withoutLine = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" assertions="1" />
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const unnamedResult = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['invoice totals', '(unnamed)'],
      output: `bun test v1.4.5 (a7733435c)

test/invoice.test.ts:
(pass) invoice totals > (unnamed) [0.02ms]

 1 pass
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [17.00ms]
`,
    })
    const withoutLineResult = await verifyBunTestResult({
      reportFile: withoutLine.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['formats an empty invoice'],
      output: ' 1 pass\n 0 fail\n',
    })

    // Assert
    assert.equal(unnamedResult, 'passed')
    assert.equal(withoutLineResult, 'passed')
  } finally {
    await removeTestFolder(report.directory)
    await removeTestFolder(withoutLine.directory)
  }
})

// protects=a report that is damaged or is not the JUnit XML Bun writes fails the run as unreadable, each way the reader refuses once; fails_when=a damaged report, an element that could carry another result, or a second name or file is read as the cited test's result; no_claim=every way XML can be malformed
test('a report that is damaged or not the JUnit XML Bun writes fails the run as unreadable', async () => {
  // Arrange
  // Each report is the top-level test's report changed as its name says; the first is the filtered-sibling report cut after its first test case.
  const variants: { name: string; report: string | Buffer }[] = [
    {
      name: 'cut short',
      report: `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="1" failures="0" skipped="1" time="0.016396">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="1" failures="0" skipped="1" time="0.000551" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="2" assertions="1" failures="0" skipped="1" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000012" file="test/invoice.test.ts" line="4" assertions="1" />
`,
    },
    {
      name: 'a test case holding a non-Bun system-out element',
      report: `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1">
      <system-out>unexpected console payload</system-out>
    </testcase>
  </testsuite>
</testsuites>
`,
    },
    {
      name: 'two bytes in the test name that are no UTF-8',
      report: Buffer.concat([
        Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice`),
        Buffer.from([0xff, 0xfe]),
        Buffer.from(`" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`),
      ]),
    },
    {
      name: 'a test case that names itself twice',
      report: `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" name="formats a draft invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`,
    },
    {
      name: 'a comment',
      report: `<?xml version="1.0" encoding="UTF-8"?>
<!-- edited by hand -->
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`,
    },
    {
      name: 'a second root element',
      report: `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
<testsuites name="bun test" tests="0" assertions="0" failures="0" skipped="0" time="0.000001">
</testsuites>
`,
    },
    {
      name: 'a file suite that names no file',
      report: `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`,
    },
    {
      name: 'a test case without a name',
      report: `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`,
    },
    {
      name: 'elements closed out of order',
      report: `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
</testsuites>
  </testsuite>
`,
    },
    {
      name: 'a declaration that does not end',
      report: `<?xml version="1.0" encoding="UTF-8"
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`,
    },
    {
      name: 'an opening tag that does not end',
      report: `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1"
  </testsuite>
</testsuites>
`,
    },
    {
      name: 'a closing tag that does not end',
      report: `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite
</testsuites>
`,
    },
  ]
  const reports = []
  for (const { name, report } of variants)
    reports.push({ name, ...(await writeReport(report)) })
  try {
    // Act / Assert
    for (const report of reports)
      await assert.rejects(
        verifyBunTestResult({
          reportFile: report.file,
          workingFolder,
          testFile,
          citedFile,
          testTitles: ['formats an empty invoice'],
          output: ' 1 pass\n 0 fail\n',
        }),
        { message: 'Bun wrote an unreadable test report.' },
        report.name,
      )
  } finally {
    for (const report of reports) await removeTestFolder(report.directory)
  }
})

// Value: protects=a report whose damaged tag leaves its bytes as text where Bun writes only line ends and indentation (in a suite, a test case, after the root element), or whose suite counts a test case it does not hold, fails the run as unreadable, so a run of two matched tests cannot read as the cited test alone and a timed-out test cannot read passed; fails_when=the reader skips the text between tags or trusts the test cases it found over the suites' tests counts, and confirms the test case left standing; why_new=the damaged-report variants changed tags the reader parses, never bytes it skipped, and no test compared a suite's tests count with the test cases it holds; seam=none; no_claim=the text Bun writes inside a <failure>, which still reads (the failed cited test above keeps Bun's stack there), the failures and skipped counts, which the next two tests compare with the test cases, or the assertions count, which is not compared
test("a report whose damaged tag leaves text between Bun's elements, or whose suite counts a test case it lacks, fails the run as unreadable", async () => {
  // Arrange
  // The two-match report, the report of a test that timed out (Bun 1.4.5 run with --timeout=200, the test waiting 1 s) and the top-level test's report, each changed as the variant's name says.
  const twoMatches = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="2" failures="0" skipped="0" time="0.015674">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="2" failures="0" skipped="0" time="0.000753" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000014" file="test/invoice.test.ts" line="4" assertions="1" />
    </testsuite>
    <testsuite name="invoice" file="test/invoice.test.ts" line="8" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testsuite name="totals" file="test/invoice.test.ts" line="9" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
        <testcase name="adds tax to the subtotal" classname="totals &gt; invoice" time="0.000005" file="test/invoice.test.ts" line="10" assertions="1" />
      </testsuite>
    </testsuite>
  </testsuite>
</testsuites>
`
  const secondMatch =
    '<testcase name="adds tax to the subtotal" classname="totals &gt; invoice" time="0.000005" file="test/invoice.test.ts" line="10" assertions="1" />'
  const timedOut = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="0" failures="1" skipped="0" time="0.204988">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="0" failures="1" skipped="0" time="0.202615" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="1" skipped="0" time="0.201" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.201284" file="test/invoice.test.ts" line="4" assertions="0">
        <failure type="TimeoutError" message="test timed out" />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`
  const topLevelTest = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`
  const variants: {
    name: string
    report: string
    testTitles: string[]
    output: string
  }[] = [
    {
      name: 'the second matched test case lost its opening <',
      report: twoMatches.replace(secondMatch, secondMatch.slice(1)),
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: ' 2 pass\n 0 fail\n',
    },
    {
      name: 'the second matched test case is gone while its suites count it',
      report: twoMatches.replace(`        ${secondMatch}\n`, ''),
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: ' 2 pass\n 0 fail\n',
    },
    {
      name: "the timed-out test's failure lost its opening <",
      report: timedOut.replace(
        '<failure type="TimeoutError"',
        'failure type="TimeoutError"',
      ),
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: ' 0 pass\n 1 fail\n',
    },
    {
      name: 'a line of output after the root element',
      report: `${topLevelTest} 1 pass\n`,
      testTitles: ['formats an empty invoice'],
      output: ' 1 pass\n 0 fail\n',
    },
  ]
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
  try {
    // Act
    const outcomes: string[] = []
    for (const [index, variant] of variants.entries()) {
      const reportFile = join(directory, `bun-report-${index}.xml`)
      await writeFile(reportFile, variant.report)
      outcomes.push(
        await verifyBunTestResult({
          reportFile,
          workingFolder,
          testFile,
          citedFile,
          testTitles: variant.testTitles,
          output: variant.output,
        }).then(
          (result) => `${variant.name}: confirmed ${result}`,
          (error: unknown) =>
            `${variant.name}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
    }

    // Assert
    assert.deepEqual(outcomes, [
      'the second matched test case lost its opening <: Bun wrote an unreadable test report.',
      'the second matched test case is gone while its suites count it: Bun wrote an unreadable test report.',
      "the timed-out test's failure lost its opening <: Bun wrote an unreadable test report.",
      'a line of output after the root element: Bun wrote an unreadable test report.',
    ])
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=a report whose suites count the cited test as skipped or failed while its test case holds neither a <skipped> nor a <failure> fails the run as unreadable, whether the root and the file's suite or only one describe block says so, so the run's stops are attributed to no test; fails_when=the reader compares only each suite's tests count and confirms the test case left standing as an executed pass; why_new=the count test above compared only the tests count, and every other report the tests wrote declared the failures and skipped its test cases show, as Bun 1.4.4 and 1.4.5 count them in every run tried (filtered out, skip, todo, failing, retried, repeated, concurrent, timed out, failed hooks, rerun each); seam=none; no_claim=a report whose counts and test cases were changed alike, which no count can tell apart from Bun's own
test('a report whose suites count a skipped or failed test that its test cases do not show fails the run as unreadable, never as the cited test passing', async () => {
  // Arrange
  // The top-level test's report, the report of the cited test in two describe blocks and the report of a test that timed out (Bun 1.4.5 run with --timeout=200, the test waiting 1 s), each changed as the variant's name says.
  const topLevelTest = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`
  const twoDescribes = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.016151">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000646" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testsuite name="with a discount" file="test/invoice.test.ts" line="4" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
        <testcase name="subtracts the discount before tax" classname="with a discount &gt; invoice totals" time="0.000016" file="test/invoice.test.ts" line="5" assertions="1" />
      </testsuite>
    </testsuite>
  </testsuite>
</testsuites>
`
  const timedOut = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="0" failures="1" skipped="0" time="0.204988">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="0" failures="1" skipped="0" time="0.202615" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="1" skipped="0" time="0.201" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.201284" file="test/invoice.test.ts" line="4" assertions="0">
        <failure type="TimeoutError" message="test timed out" />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`
  const variants: {
    name: string
    report: string
    testTitles: string[]
    output: string
  }[] = [
    {
      name: 'the root and the file suite count the cited test as skipped',
      report: topLevelTest.replaceAll('skipped="0"', 'skipped="1"'),
      testTitles: ['formats an empty invoice'],
      output: ' 1 pass\n 0 fail\n',
    },
    {
      name: 'only the inner describe block counts the cited test as skipped',
      report: twoDescribes.replace(
        'line="4" tests="1" assertions="1" failures="0" skipped="0"',
        'line="4" tests="1" assertions="1" failures="0" skipped="1"',
      ),
      testTitles: [
        'invoice totals',
        'with a discount',
        'subtracts the discount before tax',
      ],
      output: ' 1 pass\n 0 fail\n',
    },
    {
      name: "the timed-out test's failure is gone while its suites count it",
      report: timedOut.replace(
        '        <failure type="TimeoutError" message="test timed out" />\n',
        '',
      ),
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: ' 0 pass\n 1 fail\n',
    },
  ]
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
  try {
    // Act
    const outcomes: string[] = []
    for (const [index, variant] of variants.entries()) {
      const reportFile = join(directory, `bun-report-${index}.xml`)
      await writeFile(reportFile, variant.report)
      outcomes.push(
        await verifyBunTestResult({
          reportFile,
          workingFolder,
          testFile,
          citedFile,
          testTitles: variant.testTitles,
          output: variant.output,
        }).then(
          (result) => `${variant.name}: confirmed ${result}`,
          (error: unknown) =>
            `${variant.name}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
    }

    // Assert
    assert.deepEqual(outcomes, [
      'the root and the file suite count the cited test as skipped: Bun wrote an unreadable test report.',
      'only the inner describe block counts the cited test as skipped: Bun wrote an unreadable test report.',
      "the timed-out test's failure is gone while its suites count it: Bun wrote an unreadable test report.",
    ])
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=a report whose test cases hold a <skipped> or a <failure> that its suites do not count fails the run as unreadable, so a second matched test marked skipped cannot leave the cited test standing alone, nor a failure its suites deny decide the cited test's result; fails_when=the reader trusts each test case's own element over its suites' failures and skipped counts, and confirms the cited test passed beside a test the counts say ran, or failed where the counts say nothing failed; why_new=no report the tests wrote held a skipped or failed test case that its suites did not count; seam=none; no_claim=which of the two facts that disagree was damaged
test('a report whose test cases show a skip or a failure that its suites do not count fails the run as unreadable, never with the cited test alone or its result', async () => {
  // Arrange
  // The two-match report and the failing test's report, each changed as the variant's name says.
  const twoMatches = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="2" failures="0" skipped="0" time="0.015674">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="2" failures="0" skipped="0" time="0.000753" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000014" file="test/invoice.test.ts" line="4" assertions="1" />
    </testsuite>
    <testsuite name="invoice" file="test/invoice.test.ts" line="8" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testsuite name="totals" file="test/invoice.test.ts" line="9" tests="1" assertions="1" failures="0" skipped="0" time="0" hostname="host.invalid">
        <testcase name="adds tax to the subtotal" classname="totals &gt; invoice" time="0.000005" file="test/invoice.test.ts" line="10" assertions="1" />
      </testsuite>
    </testsuite>
  </testsuite>
</testsuites>
`
  const failedTest = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="1" failures="1" skipped="1" time="0.015455">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="1" failures="1" skipped="1" time="0.000618" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="2" assertions="1" failures="1" skipped="1" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.0001" file="test/invoice.test.ts" line="4" assertions="1">
        <failure type="AssertionError" message="expect(received).toBe(expected)&#10;&#10;Expected: 111&#10;Received: 110&#10;">AssertionError: expect(received).toBe(expected)&#10;&#10;Expected: 111&#10;Received: 110&#10;&#10;      at test/invoice.test.ts:5:22&#10;</failure>
      </testcase>
      <testcase name="rounds cents to two places" classname="invoice totals" time="0" file="test/invoice.test.ts" line="7" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`
  const variants: {
    name: string
    report: string
    testTitles: string[]
    output: string
  }[] = [
    {
      name: 'the second matched test case holds a skipped element its suites count as run',
      report: twoMatches.replace(
        '<testcase name="adds tax to the subtotal" classname="totals &gt; invoice" time="0.000005" file="test/invoice.test.ts" line="10" assertions="1" />',
        '<testcase name="adds tax to the subtotal" classname="totals &gt; invoice" time="0.000005" file="test/invoice.test.ts" line="10" assertions="1">\n          <skipped />\n        </testcase>',
      ),
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: ' 2 pass\n 0 fail\n',
    },
    {
      name: "the failed cited test's suites count no failure",
      report: failedTest.replaceAll('failures="1"', 'failures="0"'),
      testTitles: ['invoice totals', 'adds tax to the subtotal'],
      output: ' 0 pass\n 1 filtered out\n 1 fail\n',
    },
  ]
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
  try {
    // Act
    const outcomes: string[] = []
    for (const [index, variant] of variants.entries()) {
      const reportFile = join(directory, `bun-report-${index}.xml`)
      await writeFile(reportFile, variant.report)
      outcomes.push(
        await verifyBunTestResult({
          reportFile,
          workingFolder,
          testFile,
          citedFile,
          testTitles: variant.testTitles,
          output: variant.output,
        }).then(
          (result) => `${variant.name}: confirmed ${result}`,
          (error: unknown) =>
            `${variant.name}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
    }

    // Assert
    assert.deepEqual(outcomes, [
      'the second matched test case holds a skipped element its suites count as run: Bun wrote an unreadable test report.',
      "the failed cited test's suites count no failure: Bun wrote an unreadable test report.",
    ])
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=a report whose test case holds both a <failure> (or JUnit's <error>) and a <skipped>, in either order, fails the run as unreadable, whether that test case is a sibling of the passing cited test or the cited test's own; fails_when=the reader counts such a test case among its suites' failures and among their skipped, so every count agrees, and leaves it out of the executed tests, so the cited test reads passed beside a test case that failed, or the run reads as a title pattern that matched no test; why_new=the count tests above give a test case an element its suites' counts lack or count one it lacks, never both outcomes in one test case, which every count then agrees with; seam=none; no_claim=a test case with two <failure> elements or a <failure> beside an <error>, which still reads as one failed test case, or Bun versions other than 1.4.4 and 1.4.5, none of whose 20 probe runs (filtered out, skip, todo with and without --todo, failing, retried, timed out, rerun each, bail, only, failing beforeEach and afterEach) wrote a test case with both
test('a report whose test case holds both a failure and a skipped element fails the run as unreadable, never as the cited test passing beside it', async () => {
  // Arrange
  // The report of the sibling test that the title pattern filtered out, changed as the variant's name says, its root and suites counting the changed test case among the failures as well.
  const filteredSibling = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="1" failures="0" skipped="1" time="0.016396">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="1" failures="0" skipped="1" time="0.000551" hostname="host.invalid">
    <testsuite name="invoice totals" file="test/invoice.test.ts" line="3" tests="2" assertions="1" failures="0" skipped="1" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="invoice totals" time="0.000012" file="test/invoice.test.ts" line="4" assertions="1" />
      <testcase name="rounds cents to two places" classname="invoice totals" time="0" file="test/invoice.test.ts" line="7" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>
`
  const variants: {
    name: string
    report: string
    output: string
  }[] = [
    {
      name: 'the filtered-out sibling holds a failure before its skipped element',
      report: filteredSibling
        .replaceAll('failures="0"', 'failures="1"')
        .replace(
          '        <skipped />\n',
          '        <failure type="AssertionError" message="expect(received).toBe(expected)" />\n        <skipped />\n',
        ),
      output: ' 1 pass\n 1 filtered out\n 0 fail\n',
    },
    {
      name: "the filtered-out sibling holds JUnit's error after its skipped element",
      report: filteredSibling
        .replaceAll('failures="0"', 'failures="1"')
        .replace(
          '        <skipped />\n',
          '        <skipped />\n        <error type="TypeError" message="Cannot read properties of undefined" />\n',
        ),
      output: ' 1 pass\n 1 filtered out\n 0 fail\n',
    },
    {
      name: 'the cited test case holds a failure beside a skipped element',
      report: filteredSibling
        .replaceAll('failures="0"', 'failures="1"')
        .replaceAll('skipped="1"', 'skipped="2"')
        .replace(
          'line="4" assertions="1" />',
          'line="4" assertions="1">\n        <failure type="AssertionError" message="expect(received).toBe(expected)" />\n        <skipped />\n      </testcase>',
        ),
      output: ' 0 pass\n 1 filtered out\n 1 fail\n',
    },
  ]
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
  try {
    // Act
    const outcomes: string[] = []
    for (const [index, variant] of variants.entries()) {
      const reportFile = join(directory, `bun-report-${index}.xml`)
      await writeFile(reportFile, variant.report)
      outcomes.push(
        await verifyBunTestResult({
          reportFile,
          workingFolder,
          testFile,
          citedFile,
          testTitles: ['invoice totals', 'adds tax to the subtotal'],
          output: variant.output,
        }).then(
          (result) => `${variant.name}: confirmed ${result}`,
          (error: unknown) =>
            `${variant.name}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
    }

    // Assert
    assert.deepEqual(outcomes, [
      'the filtered-out sibling holds a failure before its skipped element: Bun wrote an unreadable test report.',
      "the filtered-out sibling holds JUnit's error after its skipped element: Bun wrote an unreadable test report.",
      'the cited test case holds a failure beside a skipped element: Bun wrote an unreadable test report.',
    ])
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=a report whose root or file suite names no failures or no skipped count fails the run as unreadable, as one that names no tests count does, since Bun writes all three on the root and on every suite; fails_when=a missing failures or skipped count is read as nothing to compare, so a report that dropped a count with the element it counted confirms the cited test; why_new=the reader compared no failures or skipped count before, and no report the tests wrote lacked one (nor a tests count, the control here); seam=none; no_claim=a count written as something other than decimal digits, which the same check refuses
test('a report whose root or a suite names no failures or skipped count fails the run as unreadable, as one without a tests count does', async () => {
  // Arrange
  // The top-level test's report with one count left out as the variant's name says.
  const topLevelTest = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    <testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />
  </testsuite>
</testsuites>
`
  const variants: { name: string; report: string }[] = [
    {
      name: 'the root names no failures count',
      report: topLevelTest.replace(
        'tests="1" assertions="1" failures="0" skipped="0" time="0.015391"',
        'tests="1" assertions="1" skipped="0" time="0.015391"',
      ),
    },
    {
      name: 'the file suite names no skipped count',
      report: topLevelTest.replace(
        'tests="1" assertions="1" failures="0" skipped="0" time="0.000538"',
        'tests="1" assertions="1" failures="0" time="0.000538"',
      ),
    },
    {
      name: 'the file suite names no tests count',
      report: topLevelTest.replace(
        'tests="1" assertions="1" failures="0" skipped="0" time="0.000538"',
        'assertions="1" failures="0" skipped="0" time="0.000538"',
      ),
    },
  ]
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
  try {
    // Act
    const outcomes: string[] = []
    for (const [index, variant] of variants.entries()) {
      const reportFile = join(directory, `bun-report-${index}.xml`)
      await writeFile(reportFile, variant.report)
      outcomes.push(
        await verifyBunTestResult({
          reportFile,
          workingFolder,
          testFile,
          citedFile,
          testTitles: ['formats an empty invoice'],
          output: ' 1 pass\n 0 fail\n',
        }).then(
          (result) => `${variant.name}: confirmed ${result}`,
          (error: unknown) =>
            `${variant.name}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
    }

    // Assert
    assert.deepEqual(outcomes, [
      'the root names no failures count: Bun wrote an unreadable test report.',
      'the file suite names no skipped count: Bun wrote an unreadable test report.',
      'the file suite names no tests count: Bun wrote an unreadable test report.',
    ])
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=a describe chain nested deeper than any cited title path, which Bun lists in its report although the title pattern filtered its test out, leaves the cited top-level test after it confirmable; fails_when=the reader refuses the whole report on entering the seventeenth nested describe block, or loses count of the chain once it closes, so the cited test reads as one run inside the chain; why_new=the nesting test's chain held the run's only test, and that test ran; seam=none; no_claim=a chain whose test ran, which the next test refuses
test('a describe chain nested deeper than a cited title path can be, whose test the pattern filtered out, leaves the cited top-level test confirmable', async () => {
  // Arrange
  // Bun 1.4.5 wrote this report for a file whose 17 nested describe blocks, each named level <n>, hold one test before the cited top-level test.
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="1" failures="0" skipped="1" time="0.04935">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="2" assertions="1" failures="0" skipped="1" time="0.018422" hostname="host.invalid">
    <testsuite name="level 1" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
      <testsuite name="level 2" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
        <testsuite name="level 3" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
          <testsuite name="level 4" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
            <testsuite name="level 5" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
              <testsuite name="level 6" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                <testsuite name="level 7" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                  <testsuite name="level 8" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                    <testsuite name="level 9" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                      <testsuite name="level 10" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                        <testsuite name="level 11" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                          <testsuite name="level 12" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                            <testsuite name="level 13" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                              <testsuite name="level 14" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                                <testsuite name="level 15" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                                  <testsuite name="level 16" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                                    <testsuite name="level 17" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="1" time="0" hostname="host.invalid">
                                      <testcase name="rounds cents to two places" classname="level 17 &gt; level 16 &gt; level 15 &gt; level 14 &gt; level 13 &gt; level 12 &gt; level 11 &gt; level 10 &gt; level 9 &gt; level 8 &gt; level 7 &gt; level 6 &gt; level 5 &gt; level 4 &gt; level 3 &gt; level 2 &gt; level 1" time="0" file="test/invoice.test.ts" line="4" assertions="0">
                                        <skipped />
                                      </testcase>
                                    </testsuite>
                                  </testsuite>
                                </testsuite>
                              </testsuite>
                            </testsuite>
                          </testsuite>
                        </testsuite>
                      </testsuite>
                    </testsuite>
                  </testsuite>
                </testsuite>
              </testsuite>
            </testsuite>
          </testsuite>
        </testsuite>
      </testsuite>
    </testsuite>
    <testcase name="formats an empty invoice" classname="" time="0.001099" file="test/invoice.test.ts" line="9" assertions="1" />
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const result = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['formats an empty invoice'],
      output: `bun test v1.4.5 (a7733435c)

 1 pass
 1 filtered out
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [49.00ms]
`,
    })

    // Assert
    assert.equal(result, 'passed')
  } finally {
    await removeTestFolder(report.directory)
  }
})

// Value: protects=a test that ran inside describe blocks nested deeper than any cited title path makes the report unreadable, while the reader keeps no title past that depth, so every title path it copies stays short; fails_when=the reader follows the nesting's titles without a bound, or counts a test run past that depth as an executed test whose title path it never kept; why_new=a deep chain alone no longer refuses a report (Bun lists filtered-out tests in it, the test above), so this test now pins that a test run inside one still does; seam=none; no_claim=how deep Bun itself nests (it names at most 64 describe blocks of a test)
test('a test that ran inside describe blocks nested deeper than a cited title path can be makes the report unreadable', async () => {
  // Arrange
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="0" failures="0" skipped="0" time="0.015907">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="0" failures="0" skipped="0" time="0.000703" hostname="host.invalid">
    <testsuite name="level 1" file="test/invoice.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testsuite name="level 2" file="test/invoice.test.ts" line="4" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
        <testsuite name="level 3" file="test/invoice.test.ts" line="5" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
          <testsuite name="level 4" file="test/invoice.test.ts" line="6" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
            <testsuite name="level 5" file="test/invoice.test.ts" line="7" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
              <testsuite name="level 6" file="test/invoice.test.ts" line="8" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                <testsuite name="level 7" file="test/invoice.test.ts" line="9" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                  <testsuite name="level 8" file="test/invoice.test.ts" line="10" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                    <testsuite name="level 9" file="test/invoice.test.ts" line="11" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                      <testsuite name="level 10" file="test/invoice.test.ts" line="12" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                        <testsuite name="level 11" file="test/invoice.test.ts" line="13" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                          <testsuite name="level 12" file="test/invoice.test.ts" line="14" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                            <testsuite name="level 13" file="test/invoice.test.ts" line="15" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                              <testsuite name="level 14" file="test/invoice.test.ts" line="16" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                                <testsuite name="level 15" file="test/invoice.test.ts" line="17" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                                  <testsuite name="level 16" file="test/invoice.test.ts" line="18" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                                    <testsuite name="level 17" file="test/invoice.test.ts" line="19" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
                                      <testcase name="adds tax to the subtotal" classname="level 17 &gt; level 16 &gt; level 15 &gt; level 14 &gt; level 13 &gt; level 12 &gt; level 11 &gt; level 10 &gt; level 9 &gt; level 8 &gt; level 7 &gt; level 6 &gt; level 5 &gt; level 4 &gt; level 3 &gt; level 2 &gt; level 1" time="0.000002" file="test/invoice.test.ts" line="20" assertions="0" />
                                    </testsuite>
                                  </testsuite>
                                </testsuite>
                              </testsuite>
                            </testsuite>
                          </testsuite>
                        </testsuite>
                      </testsuite>
                    </testsuite>
                  </testsuite>
                </testsuite>
              </testsuite>
            </testsuite>
          </testsuite>
        </testsuite>
      </testsuite>
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: report.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['level 1', 'adds tax to the subtotal'],
        output: ' 1 pass\n 0 fail\n',
      }),
      { message: 'Bun wrote an unreadable test report.' },
    )
  } finally {
    await removeTestFolder(report.directory)
  }
})

// protects=the refusal of a pattern that matched several tests sharing one long describe title lists their title paths only up to the listing limit; fails_when=the refusal repeats the shared title once per test without a bound; no_claim=the time a large report takes to read
test('a refusal for tests that share a long describe title lists their title paths only up to its limit', async () => {
  // Arrange
  const longTitle = 'invoice totals '.repeat(334).trim()
  const report = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3" assertions="0" failures="0" skipped="0" time="0.016351">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="3" assertions="0" failures="0" skipped="0" time="0.001226" hostname="host.invalid">
    <testsuite name="${longTitle}" file="test/invoice.test.ts" line="3" tests="3" assertions="0" failures="0" skipped="0" time="0" hostname="host.invalid">
      <testcase name="adds tax to the subtotal" classname="${longTitle}" time="0.000003" file="test/invoice.test.ts" line="4" assertions="0" />
      <testcase name="adds tax to the subtotal" classname="${longTitle}" time="0.000002" file="test/invoice.test.ts" line="5" assertions="0" />
      <testcase name="adds tax to the subtotal" classname="${longTitle}" time="0.000002" file="test/invoice.test.ts" line="6" assertions="0" />
    </testsuite>
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const refusal = await verifyBunTestResult({
      reportFile: report.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: [longTitle, 'adds tax to the subtotal'],
      output: ' 3 pass\n 0 fail\n',
    }).then(
      () => 'passed',
      (error: unknown) => (error instanceof Error ? error.message : ''),
    )

    // Assert
    assert.equal(refusal.length, 8_312)
    assert.ok(
      refusal.startsWith(
        'The title pattern matched 3 tests in packages/billing/test/invoice.test.ts: ["invoice totals invoice totals',
      ),
    )
    assert.ok(
      refusal.endsWith(
        'invoice totals invoice total…; Codebook requires exactly the cited test.',
      ),
    )
  } finally {
    await removeTestFolder(report.directory)
  }
})

// Value: protects=every sentence Bun's report gives a run is worded as codebook://help/node-test quotes it, once the help's placeholders name what the run names (the cited file, the count, the title paths, the other file), so an agent meets the refusal the help taught it; fails_when=a refusal the run throws is worded otherwise than the help quotes it, or the help quotes a refusal the run no longer throws; why_new=its runs' suites now count what their test cases show, as Bun's own reports do (both matched test cases in tests, the skipped test case in skipped, the failed hook's case in failures), since the reader refuses a report whose tests, failures or skipped count disagrees with its test cases; why_changed=crf#48 (Cycle 0156 /gstack-ship final-range CodeRabbit CLI pass): the help quotes the no-report sentence of a run whose working folder holds a bunfig.toml too, so such a run joins the runs, second as the help quotes it; seam=none; no_claim=when each refusal applies (the tests above) or that the README quotes the help (bunTestDocs)
test("every refusal of Bun's report reads as the node-test help quotes it", async () => {
  // Arrange
  const [reportResults = ''] = nodeTestBunHelp().results
  // What each of the help's placeholders stands for in the runs below.
  const placeholderValues = new Map([
    ['<testFile>', citedFile],
    ['<N>', '2'],
    [
      '<their title paths>',
      '["formats an empty invoice"], ["formats an empty invoice"]',
    ],
    ['<its title path>', '["formats an empty invoice"]'],
    ['<file>', 'test/receipt.test.ts'],
  ])
  const quotedRefusals = [...reportResults.matchAll(/"([^"]+)"/g)].map(
    ([, sentence = '']) =>
      sentence.replace(
        /<testFile>|<N>|<their title paths>|<its title path>|<file>/g,
        (placeholder) => placeholderValues.get(placeholder) ?? placeholder,
      ),
  )
  // Each run's report is the top-level test's report with its test case changed as the run's name says, its suites counting a second test case in tests, a skipped one in skipped and a failed one in failures, as Bun counts them; the runs come in the order the help quotes their refusals.
  const testCase =
    '<testcase name="formats an empty invoice" classname="" time="0.000043" file="test/invoice.test.ts" line="3" assertions="1" />'
  const topLevelTest = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.015391">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.000538" hostname="host.invalid">
    ${testCase}
  </testsuite>
</testsuites>
`
  const skippedTestCase =
    '<testcase name="formats an empty invoice" classname="" time="0" file="test/invoice.test.ts" line="3" assertions="0">\n      <skipped />\n    </testcase>'
  const runs: {
    name: string
    report: string | undefined
    testTitles: string[]
    output: string
    workingFolderHasBunfig?: true
  }[] = [
    {
      name: 'no report',
      report: undefined,
      testTitles: ['formats an empty invoice'],
      output: ' 0 pass\n 1 fail\n 1 error\n',
    },
    {
      name: 'no report beside a bunfig.toml',
      report: undefined,
      testTitles: ['formats an empty invoice'],
      output: ' 1 pass\n 0 fail\n',
      workingFolderHasBunfig: true,
    },
    {
      name: 'the test case skipped',
      report: topLevelTest
        .replaceAll('skipped="0"', 'skipped="1"')
        .replace(testCase, skippedTestCase),
      testTitles: ['formats an empty invoice'],
      output: ' 0 pass\n 1 skip\n 0 fail\n',
    },
    {
      name: 'the test case skipped after Bun printed an error between tests',
      report: topLevelTest
        .replaceAll('skipped="0"', 'skipped="1"')
        .replace(testCase, skippedTestCase),
      testTitles: ['formats an empty invoice'],
      output:
        '\n# Unhandled error between tests\n-------------------------------\n\n 0 pass\n 1 filtered out\n 0 fail\n 1 error\n',
    },
    {
      name: 'a second test case of the same title on line 7',
      report: topLevelTest
        .replaceAll('tests="1"', 'tests="2"')
        .replace(
          testCase,
          `${testCase}\n    <testcase name="formats an empty invoice" classname="" time="0.000021" file="test/invoice.test.ts" line="7" assertions="1" />`,
        ),
      testTitles: ['formats an empty invoice'],
      output: ' 2 pass\n 0 fail\n',
    },
    {
      name: 'another test cited',
      report: topLevelTest,
      testTitles: ['formats a draft invoice'],
      output: ' 1 pass\n 0 fail\n',
    },
    {
      name: 'the file named test/receipt.test.ts',
      report: topLevelTest.replaceAll(
        'test/invoice.test.ts',
        'test/receipt.test.ts',
      ),
      testTitles: ['formats an empty invoice'],
      output: ' 1 pass\n 0 fail\n',
    },
    {
      name: "a failed preload hook's unnamed test case in place of the test",
      report: topLevelTest
        .replaceAll('failures="0"', 'failures="1"')
        .replace(
          testCase,
          '<testcase name="(unnamed)" classname="" time="0.000101" file="test/invoice.test.ts" assertions="0">\n      <failure type="Error" message="the hold was never released">Error: the hold was never released&#10;      at hold.ts:4:48&#10;</failure>\n    </testcase>',
        ),
      testTitles: ['formats an empty invoice'],
      output: ' 0 pass\n 1 fail\n',
    },
    {
      name: 'cut after its test case',
      report: topLevelTest.slice(0, topLevelTest.indexOf('  </testsuite>')),
      testTitles: ['formats an empty invoice'],
      output: ' 1 pass\n 0 fail\n',
    },
    {
      name: 'padded with spaces to one byte over 1 MiB',
      report: `${topLevelTest}${' '.repeat(1_048_577 - Buffer.byteLength(topLevelTest))}`,
      testTitles: ['formats an empty invoice'],
      output: ' 1 pass\n 0 fail\n',
    },
  ]
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-report-test-'))
  try {
    // Act
    const refusals: string[] = []
    for (const [index, run] of runs.entries()) {
      const reportFile = join(directory, `bun-report-${index}.xml`)
      if (run.report !== undefined) await writeFile(reportFile, run.report)
      refusals.push(
        await verifyBunTestResult({
          reportFile,
          workingFolder,
          testFile,
          citedFile,
          testTitles: run.testTitles,
          output: run.output,
          workingFolderHasBunfig: run.workingFolderHasBunfig === true,
        }).then(
          () => `${run.name}: confirmed`,
          (error: unknown) =>
            error instanceof Error ? error.message : String(error),
        ),
      )
    }

    // Assert
    assert.equal(quotedRefusals.length, 10)
    assert.deepEqual(refusals, quotedRefusals)
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=Bun 1.5.0 JUnit reports for retried tests: a retried pass emits <flakyFailure> inside <testcase> with failures="0" and a retried failure emits <failure> plus <rerunFailure> with failures="1"; fails_when=verifyBunTestResult rejects <flakyFailure> or <rerunFailure> as unreadable or treats <flakyFailure> as a failed test; seam=verifyBunTestResult with real Bun 1.5.0 JUnit XML shapes; no_claim=Bun's own retry execution (bunTestBootstrap.test.ts).
test('verifyBunTestResult accepts Bun 1.5.0 flakyFailure on retried pass and rerunFailure beside failure on retried failure', async () => {
  // Arrange
  const retriedPass = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.006">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.002">
    <testcase name="formats an empty invoice" classname="" time="0.0001" file="test/invoice.test.ts" line="3" assertions="1">
      <flakyFailure type="AssertionError" message="Expected: 2">AssertionError: Expected: 2&#10;</flakyFailure>
    </testcase>
  </testsuite>
</testsuites>
`)
  const retriedFail = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="1" skipped="0" time="0.006">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="1" skipped="0" time="0.002">
    <testcase name="formats an empty invoice" classname="" time="0.0001" file="test/invoice.test.ts" line="3" assertions="1">
      <failure type="AssertionError" message="Expected: 2">AssertionError: Expected: 2&#10;</failure>
      <rerunFailure type="AssertionError" message="Expected: 2">AssertionError: Expected: 2&#10;</rerunFailure>
    </testcase>
  </testsuite>
</testsuites>
`)
  try {
    // Act
    const passResult = await verifyBunTestResult({
      reportFile: retriedPass.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['formats an empty invoice'],
      output: ' 1 pass\n 0 fail\n',
    })
    const failResult = await verifyBunTestResult({
      reportFile: retriedFail.file,
      workingFolder,
      testFile,
      citedFile,
      testTitles: ['formats an empty invoice'],
      output: ' 0 pass\n 1 fail\n',
    })

    // Assert
    assert.equal(passResult, 'passed')
    assert.equal(failResult, 'failed')
  } finally {
    await removeTestFolder(retriedPass.directory)
    await removeTestFolder(retriedFail.directory)
  }
})

// Value: protects=Bun 1.5.0 JUnit retry elements never turn an orphaned <rerunFailure> into a pass or accept contradictory <skipped> + <flakyFailure>/<rerunFailure>; fails_when=malformed retry XML reports passed or skipped silently; seam=verifyBunTestResult; no_claim=Bun reporter emission
test('verifyBunTestResult rejects orphaned rerunFailure without failure and skipped combined with flakyFailure or rerunFailure', async () => {
  // Arrange
  const orphanRerun = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.002">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.002">
    <testcase name="formats an empty invoice" classname="" time="0.0001" file="test/invoice.test.ts" line="3" assertions="1">
      <rerunFailure type="AssertionError" message="Expected: 2">AssertionError: Expected: 2&#10;</rerunFailure>
    </testcase>
  </testsuite>
</testsuites>
`)
  const skippedFlaky = await writeReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="0" failures="0" skipped="1" time="0.002">
  <testsuite name="test/invoice.test.ts" file="test/invoice.test.ts" tests="1" assertions="0" failures="0" skipped="1" time="0.002">
    <testcase name="formats an empty invoice" classname="" time="0.0001" file="test/invoice.test.ts" line="3" assertions="0">
      <skipped />
      <flakyFailure type="AssertionError" message="Expected: 2">AssertionError: Expected: 2&#10;</flakyFailure>
    </testcase>
  </testsuite>
</testsuites>
`)
  try {
    // Act / Assert
    await assert.rejects(
      verifyBunTestResult({
        reportFile: orphanRerun.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['formats an empty invoice'],
        output: ' 1 pass\n 0 fail\n',
      }),
      { message: 'Bun wrote an unreadable test report.' },
    )
    await assert.rejects(
      verifyBunTestResult({
        reportFile: skippedFlaky.file,
        workingFolder,
        testFile,
        citedFile,
        testTitles: ['formats an empty invoice'],
        output: ' 0 pass\n 0 fail\n 1 skip\n',
      }),
      { message: 'Bun wrote an unreadable test report.' },
    )
  } finally {
    await removeTestFolder(orphanRerun.directory)
    await removeTestFolder(skippedFlaky.directory)
  }
})
