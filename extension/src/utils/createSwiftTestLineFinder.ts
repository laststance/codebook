import {
  SWIFT_TEST_RESULT_LINE_CHARS,
  SWIFT_TEST_RESULT_LINES,
} from '../constants'

import { cutTextToLength } from './cutTextToLength'
import { holdsWholeName } from './holdsWholeName'

/**
 * Makes the reader that keeps the output lines naming the declared test: what the program itself says about it, since Codebook knows no runner's words for passed or failed.
 * Called by {@link OwnedSwiftTestRun} once per run, with each line as the learner sees it.
 * @param testName - The declared name.
 * @returns The reader and the kept lines, at most {@link SWIFT_TEST_RESULT_LINES}, each cut to {@link SWIFT_TEST_RESULT_LINE_CHARS}.
 * @example
 * const finder = createSwiftTestLineFinder('U15')
 * finder.read('  ✓ U15 keeps the price\n')
 * finder.read('  ✓ U152 another test')
 * finder.lines() // => ['  ✓ U15 keeps the price']
 */
export function createSwiftTestLineFinder(testName: string): {
  read(line: string): void
  lines(): string[]
} {
  const kept: string[] = []
  return {
    read(outputLine): void {
      const line = outputLine.trimEnd()
      if (
        kept.length < SWIFT_TEST_RESULT_LINES &&
        holdsWholeName(line, testName)
      )
        kept.push(cutTextToLength(line, SWIFT_TEST_RESULT_LINE_CHARS))
    },
    lines: () => [...kept],
  }
}
