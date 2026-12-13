import { escapeRegExp } from './escapeRegExp'

/** Summary of a single-test `libtest` execution derived from coherent stdout harness records and the process exit code. */
export type RustLibtestVerdict = {
  /**
   * - `passed`: harness reported `running 1 test`, `test result: ok. 1 passed; 0 failed; 0 ignored`, and `exitCode === 0`
   * - `failed`: harness reported `running 1 test`, `test result: FAILED. 0 passed; 1 failed; 0 ignored`, and non-zero `exitCode`
   * - `ignored`: harness reported `running 1 test`, `test result: ok. 0 passed; 0 failed; 1 ignored`, and `exitCode === 0` (the test body never executed)
   * - `unverified`: zero tests ran, multiple tests ran, output truncated/incoherent, or `exitCode` was missing (`terminated` without `exited`)
   */
  outcome: 'passed' | 'failed' | 'ignored' | 'unverified'
  exitCode: number | null
  passed: number
  failed: number
  ignored: number
  ranCount: number | null
  /** Human-readable explanation when `outcome` is not `passed`. */
  reason?: string
}

/** Matches libtest's `running N test(s)` header line. */
const RUNNING_HEADER = /^running (\d+) tests?$/

/** Matches libtest's final summary line (`test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 5 filtered out; finished in 0.01s`). */
const RESULT_SUMMARY =
  /^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out\b/

/**
 * Says whether some line is libtest's status line of exactly this test: `test <name> ...`, or `test <name> - <mode> ...` for a test libtest runs in a mode (`should panic`, `compile fail`).
 * Called by {@link incoherenceReason} for the lines of the last section before its summary; a test whose name only starts with this name never matches, since the name must be followed by ` ...` or ` - `.
 * @param lines - libtest's stdout lines.
 * @param testName - The declared exact test name.
 * @returns `true` when one line attributes the run to this test.
 * @example mentionsExactTestPrefix(['test tests::over_100 - should panic ... ok'], 'tests::over_100') // => true
 * @example mentionsExactTestPrefix(['test tests::over_100_twice ... ok'], 'tests::over_100') // => false
 */
function mentionsExactTestPrefix(
  lines: readonly string[],
  testName: string,
): boolean {
  const statusLine = new RegExp(
    `^test ${escapeRegExp(testName)}(?: - [a-z]+(?: [a-z]+)*)? \\.\\.\\.`,
  )
  return lines.some((line) => statusLine.test(line))
}

/** libtest's final summary line, read: its status word and its counts. */
type LibtestSummary = {
  status: 'ok' | 'FAILED'
  passed: number
  failed: number
  ignored: number
}

/** libtest's last run section: the count of its `running N tests` header, the lines after that header that come before the section's last summary, and that summary. */
type LibtestSection = {
  /** The header's count, or `null` when stdout holds no header. */
  ranCount: number | null
  /** The section's lines up to its last summary, or all of them when it has none. */
  linesBeforeSummary: readonly string[]
  summary: LibtestSummary | undefined
}

/**
 * Reads libtest's summary line.
 * @param line - One trimmed stdout line.
 * @returns The status word and counts, or `undefined` for any other line.
 * @example readSummary('test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out') // => { status: 'ok', passed: 1, failed: 0, ignored: 0 }
 */
function readSummary(line: string): LibtestSummary | undefined {
  const sumMatch = RESULT_SUMMARY.exec(line)
  if (!sumMatch) return undefined
  return {
    status: sumMatch[1] === 'ok' ? 'ok' : 'FAILED',
    passed: Number(sumMatch[2]),
    failed: Number(sumMatch[3]),
    ignored: Number(sumMatch[4]),
  }
}

/**
 * Reads libtest's last run section: from the last `running N tests` header to the end of stdout, so a summary printed before a later header never stands for that later section.
 * Called by {@link parseRustTestOutput}; the header, the test's status line and the summary must all lie in this section, in that order.
 * @param stdoutLines - libtest's stdout lines.
 * @returns The last header's count, the section's lines before its last summary, and that summary; no summary when the section has none, and `ranCount: null` with no lines when stdout holds no header.
 * @example lastLibtestSection(['running 1 test', 'test a ... ok', 'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out', 'running 1 test']) // => { ranCount: 1, linesBeforeSummary: [], summary: undefined }
 */
function lastLibtestSection(stdoutLines: readonly string[]): LibtestSection {
  // Headers and summaries are read trimmed; the status lines stay as printed.
  const trimmed = stdoutLines.map((raw) => raw.trim())
  const headerIndex = trimmed.findLastIndex((line) => RUNNING_HEADER.test(line))
  if (headerIndex === -1)
    return { ranCount: null, linesBeforeSummary: [], summary: undefined }
  const ranCount = Number(RUNNING_HEADER.exec(trimmed[headerIndex] ?? '')?.[1])
  const summaryIndex = trimmed.findLastIndex((line) =>
    Boolean(readSummary(line)),
  )
  // A summary before the last header belongs to an earlier section.
  if (summaryIndex < headerIndex)
    return {
      ranCount,
      linesBeforeSummary: stdoutLines.slice(headerIndex + 1),
      summary: undefined,
    }
  return {
    ranCount,
    linesBeforeSummary: stdoutLines.slice(headerIndex + 1, summaryIndex),
    summary: readSummary(trimmed[summaryIndex] ?? ''),
  }
}

/**
 * Says why libtest's records do not describe one coherent run of the declared test, so its verdict cannot be trusted.
 * Called by {@link parseRustTestOutput} before it reads the summary's status.
 * @param section - libtest's last run section ({@link lastLibtestSection}).
 * @param testName - The declared exact test name.
 * @returns The reason, or `undefined` when the section's header, the test's own line and the section's summary agree on one test, in that order.
 * @example incoherenceReason({ ranCount: 1, linesBeforeSummary: ['test a ... ok'], summary: undefined }, 'a') // => 'libtest printed no result summary for "a", so its outcome is unknown.'
 */
function incoherenceReason(
  section: LibtestSection,
  testName: string,
): string | undefined {
  const { ranCount, summary } = section
  if (ranCount === 0) return `Cargo test ran 0 tests for "${testName}".`
  if (ranCount !== 1)
    return `Expected libtest to report exactly 1 test for "${testName}" (observed ${ranCount ?? 'no header'}).`
  if (!summary)
    return `libtest printed no result summary for "${testName}", so its outcome is unknown.`
  if (!mentionsExactTestPrefix(section.linesBeforeSummary, testName))
    return `libtest output did not attribute the run to "${testName}".`
  const total = summary.passed + summary.failed + summary.ignored
  if (total !== 1)
    return `libtest summary counts (${total}) did not match a single test execution.`
  return undefined
}

/**
 * Evaluates a Rust `libtest` execution (`--exact <testName> --nocapture --test-threads=1`) by combining structured stdout harness records with the debuggee's reported exit code.
 *
 * Why it exists: with `--nocapture`, a test's own `println!` output can interleave between `test <name> ... ` and `ok`, and a test itself could print fake `ok` lines or a whole libtest report; requiring the last `running 1 test` header, the exact test's status line after it and a summary after that line with coherent counts, plus a non-null `exitCode`, prevents false passes (a summary printed before a later header never confirms that later section) and ensures a missing exit code (`terminated` without `exited`) never becomes `0`.
 * Called by {@link OwnedRustTestRun} when the debug session ends.
 *
 * @param input - Collected stdout lines (framed per channel), configured exact `testName`, reported `exitCode` (`null` if missing), and whether stdout was truncated.
 * @returns The coherent {@link RustLibtestVerdict}.
 *
 * @example
 * ```ts
 * parseRustTestOutput({
 *   stdoutLines: ['running 1 test', 'test tests::adds ... SUM=5', 'ok', 'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out'],
 *   testName: 'tests::adds',
 *   exitCode: 0,
 *   truncated: false,
 * })
 * // => { outcome: 'passed', exitCode: 0, passed: 1, failed: 0, ignored: 0, ranCount: 1 }
 * ```
 */
export function parseRustTestOutput(input: {
  stdoutLines: readonly string[]
  testName: string
  exitCode: number | null
  truncated: boolean
}): RustLibtestVerdict {
  const section = lastLibtestSection(input.stdoutLines)
  const { ranCount, summary } = section
  // Without a summary in the last section every count reads 0.
  const counts = summary ?? { passed: 0, failed: 0, ignored: 0 }
  const base = {
    exitCode: input.exitCode,
    passed: counts.passed,
    failed: counts.failed,
    ignored: counts.ignored,
    ranCount,
  }
  if (input.exitCode === null)
    return {
      ...base,
      outcome: 'unverified',
      reason: 'The Rust test process ended without reporting an exit code.',
    }
  if (input.truncated)
    return {
      ...base,
      outcome: 'unverified',
      reason:
        'Rust test output exceeded the capture limit before the summary could be verified.',
    }
  const incoherence = incoherenceReason(section, input.testName)
  if (incoherence || !summary)
    return { ...base, outcome: 'unverified', reason: incoherence }
  return {
    ...base,
    ...summaryOutcome(summary, input.testName, input.exitCode),
  }
}

/**
 * Reads the outcome of one test from libtest's coherent summary and the process's exit code: each outcome needs both to agree.
 * Called by {@link parseRustTestOutput} once the header, the test's own line and the summary agree on one test.
 * @param summary - libtest's last summary, its counts summing to one.
 * @param testName - The declared exact test name.
 * @param exitCode - The exit code the debugger reported.
 * @returns
 * - `ignored`: an `ok` summary with the one test ignored and exit code 0
 * - `passed`: an `ok` summary with the one test passed and exit code 0
 * - `failed`: a `FAILED` summary with the one test failed and a nonzero exit code
 * - `unverified` otherwise, naming the summary's status and the exit code
 * @example
 * summaryOutcome({ status: 'ok', passed: 0, failed: 0, ignored: 1 }, 'a', 101) // => { outcome: 'unverified', reason: 'libtest summary (ok) conflicted with exit code 101.' }
 */
function summaryOutcome(
  summary: LibtestSummary,
  testName: string,
  exitCode: number,
): Pick<RustLibtestVerdict, 'outcome' | 'reason'> {
  const isCleanExit = exitCode === 0
  // An ignored test never ran, so only libtest's own ok and a clean exit confirm it, as they confirm a pass.
  if (summary.status === 'ok' && isCleanExit) {
    if (summary.ignored === 1)
      return {
        outcome: 'ignored',
        reason: `Test "${testName}" is marked #[ignore] and did not execute.`,
      }
    if (summary.passed === 1) return { outcome: 'passed' }
  }
  if (summary.status === 'FAILED' && summary.failed === 1 && !isCleanExit)
    return {
      outcome: 'failed',
      reason: `Test "${testName}" failed with exit code ${exitCode}.`,
    }
  return {
    outcome: 'unverified',
    reason: `libtest summary (${summary.status}) conflicted with exit code ${exitCode}.`,
  }
}
