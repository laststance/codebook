import {
  SWIFT_TEST_RESULT_LINE_CHARS,
  SWIFT_TEST_RESULT_LINES,
} from '../constants'

import { cutTextToLength } from './cutTextToLength'

/** A letter, digit or underscore: beside a name it makes another name (`U15` in `U152`). */
const WORD_CHARACTER = /[\p{L}\p{N}_]/u

/** Says whether a line holds a name on its own, not as a part of a longer one. */
function holdsName(line: string, name: string): boolean {
  for (
    let start = line.indexOf(name);
    start !== -1;
    start = line.indexOf(name, start + 1)
  ) {
    const before = line.slice(0, start).at(-1) ?? ''
    const after = line.at(start + name.length) ?? ''
    // A name that itself ends in a sign (`adds(_:)`) needs no gap there.
    const isApart =
      !(WORD_CHARACTER.test(before) && WORD_CHARACTER.test(name.at(0) ?? '')) &&
      !(WORD_CHARACTER.test(after) && WORD_CHARACTER.test(name.at(-1) ?? ''))
    if (isApart) return true
  }
  return false
}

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
      if (kept.length < SWIFT_TEST_RESULT_LINES && holdsName(line, testName))
        kept.push(cutTextToLength(line, SWIFT_TEST_RESULT_LINE_CHARS))
    },
    lines: () => [...kept],
  }
}
