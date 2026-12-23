import type { SwiftTestEndEntry } from '../swiftTestHistorySchemas'

import {
  describeRustEndFailureHeadline,
  rustStopsNotReachedNote,
} from './rustHistoryShared'
import { stripTerminalControls } from './stripTerminalControls'

/** The fields of a `swift-test` `end` entry its words read. */
type SwiftTestEndWords = Pick<
  SwiftTestEndEntry,
  'kind' | 'result' | 'failure' | 'stopsNotReached'
>

/**
 * Words how a recorded Swift test run ended, in one line. The program runs every test it holds, so its exit code is never called the test's result.
 * Called through {@link describeRunEndHeadline} and by {@link describeSwiftTestEndRegion}.
 * @param end - The run's `end` entry.
 * @returns The headline.
 * @example describeSwiftTestEndHeadline({ kind: 'exited', result: { testReached: true, exitCode: 0, testLines: [] } }) // => 'Test program exited with code 0'
 */
export function describeSwiftTestEndHeadline(
  end: Pick<SwiftTestEndWords, 'kind' | 'result' | 'failure'>,
): string {
  if (end.kind === 'failed') return describeRustEndFailureHeadline(end.failure)
  if (end.kind === 'stopped' || !end.result)
    return 'Stopped by Codebook before the test program ended'
  const { exitCode, testReached } = end.result
  const exit =
    exitCode === null
      ? 'Test program exited without an exit code'
      : `Test program exited with code ${exitCode}`
  return testReached ? exit : `${exit} without reaching the test`
}

/**
 * Words what the Application pane says at the end of a Swift test replay: the headline, what the program printed about the test, and the stops not reached.
 * Called through {@link describeRunEndRegion}.
 * @param end - The run's `end` entry.
 * @returns The state line and the note under it, absent when there is nothing to add.
 * @example describeSwiftTestEndRegion(end) // => { state: 'Test program exited with code 0', note: 'The program printed about this test: ok P2 a discount cuts the price' }
 */
export function describeSwiftTestEndRegion(end: SwiftTestEndWords): {
  state: string
  note?: string
} {
  const printed = (end.result?.testLines ?? [])
    .map((line) => stripTerminalControls(line).trim())
    .join(' · ')
  const notes = [
    ...(printed ? [`The program printed about this test: ${printed}`] : []),
    rustStopsNotReachedNote(end.stopsNotReached) ?? '',
  ].filter((note) => note !== '')
  return {
    state: describeSwiftTestEndHeadline(end),
    ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
  }
}
