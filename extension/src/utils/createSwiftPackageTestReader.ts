import {
  SWIFT_TEST_RESULT_LINE_CHARS,
  SWIFT_TEST_RESULT_LINES,
} from '../constants'

import { cutTextToLength } from './cutTextToLength'
import { isXctestName } from './swiftPackageRunner'

/** A line of Swift Testing about one test: a sign, `Test`, and the test's function or title. Lines about the whole run and about one set of arguments begin alike. */
const SWIFT_TESTING_LINE =
  /^[^\p{L}\p{N}]*Test (?!run started\.|run with \d|case passing )/u

/** What the library writes when a test begins; one that is switched off reads `skipped` and never this. */
const STARTED = / started\.$/

/** Reads what a package's test runner says about the one test it runs. */
type SwiftPackageTestReader = {
  read(line: string): void
  /** The lines about the test: the first ones, and the last one, which says how it ended. */
  lines(): string[]
  /** Whether the runner said that the test began. */
  hasStarted(): boolean
}

/**
 * Makes the reader that keeps the runner's own lines about the declared test, and whether it began at all.
 *
 * Why it exists: the runner's exit code alone does not tell a test that passed from one that is switched off. The runner runs only the declared test, so with Swift Testing, which can write a title in place of the name, every line about a test is about this one.
 * Called by {@link OwnedSwiftTestRun} once per run of a package's test, with each output line as the learner sees it.
 *
 * @param testName - The test's whole name.
 * @returns The reader; at most {@link SWIFT_TEST_RESULT_LINES} lines, each cut to {@link SWIFT_TEST_RESULT_LINE_CHARS}.
 * @example
 * const reader = createSwiftPackageTestReader('PriceTests.DiscountSuite/cutsPrice()')
 * reader.read('◇ Test cutsPrice() started.')
 * reader.read('✔ Test cutsPrice() passed after 0.001 seconds.')
 * reader.hasStarted() // => true
 */
export function createSwiftPackageTestReader(
  testName: string,
): SwiftPackageTestReader {
  const kept: string[] = []
  let started = false
  // XCTest names a test as Objective-C does: `-[PriceTests.DiscountTests testCutsPrice]`.
  const xctestName = `-[${testName.replace('/', ' ')}]`
  const isAboutTest = isXctestName(testName)
    ? (line: string): boolean => line.includes(xctestName)
    : (line: string): boolean => SWIFT_TESTING_LINE.test(line)
  return {
    read(outputLine): void {
      const line = outputLine.trimEnd()
      if (!isAboutTest(line)) return
      started ||= STARTED.test(line)
      if (kept.length === SWIFT_TEST_RESULT_LINES) kept.pop()
      kept.push(cutTextToLength(line, SWIFT_TEST_RESULT_LINE_CHARS))
    },
    lines: () => [...kept],
    hasStarted: () => started,
  }
}
