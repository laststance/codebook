import type {
  RustTestEndEntry,
  RustTestEndVerdict,
} from '../rustTestHistorySchemas'

import { stripTerminalControls } from './stripTerminalControls'

/** The fields of a rust-test `end` entry its words read. */
type RustTestEndWords = Pick<
  RustTestEndEntry,
  'kind' | 'verdict' | 'failure' | 'stopsNotReached'
>

/** The words of each libtest outcome, as the end's headline names it. */
const RUST_TEST_OUTCOME_WORDS: Record<RustTestEndVerdict['outcome'], string> = {
  passed: 'Test passed',
  failed: 'Test failed',
  ignored: 'Test ignored (not run)',
  unverified: 'Result unverified',
}

/**
 * Words how a recorded Rust test run ended, in one short line for the replay's locator, its event list, its status line and the Application pane's end region.
 * Called through {@link describeRunEndHeadline} by the server-shaped replay words, and by {@link describeRustTestEndRegion}.
 * @param end - The run's `end` entry.
 * @returns
 * - An exited run: libtest's outcome with the exit code (`unknown` when the debugger reported none)
 * - A stopped run: `Stopped by Codebook before the test ended`
 * - A failed run: `Run failed: <reason word>`, else its error code
 * @example
 * describeRustTestEndHeadline({ kind: 'exited', verdict: { outcome: 'failed', exitCode: 101, … }, … }) // => 'Test failed · exit code 101'
 * describeRustTestEndHeadline({ kind: 'failed', failure: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' }, … }) // => 'Run failed: run-deadline'
 */
export function describeRustTestEndHeadline(
  end: Pick<RustTestEndWords, 'kind' | 'verdict' | 'failure'>,
): string {
  // A failed run names the reason word it stored, else its code; the history keeps no free message.
  if (end.kind === 'failed')
    return `Run failed: ${end.failure?.reason ?? end.failure?.code ?? 'cause not recorded'}`
  if (end.kind === 'stopped' || !end.verdict)
    return 'Stopped by Codebook before the test ended'
  return `${RUST_TEST_OUTCOME_WORDS[end.verdict.outcome]} · exit code ${end.verdict.exitCode ?? 'unknown'}`
}

/**
 * Words the notes an exited run's verdict adds under the headline: libtest's reason sentence and its counts.
 * @param verdict - The exited run's verdict, absent for a run that did not exit.
 * @returns The sentences, none for a run that did not exit; without the counts when one of them was no real libtest count (stored as `null`).
 * @example verdictNotes({ outcome: 'passed', passed: 1, failed: 0, ignored: 0, … }) // => ['libtest counted 1 passed, 0 failed, 0 ignored.']
 */
function verdictNotes(verdict: RustTestEndVerdict | undefined): string[] {
  if (!verdict) return []
  const reason = verdict.reason ? stripTerminalControls(verdict.reason) : ''
  const { passed, failed, ignored } = verdict
  // A count the history could not keep is left out with its sentence: the reason already says what libtest printed.
  const counted = passed !== null && failed !== null && ignored !== null
  return [
    ...(reason ? [reason] : []),
    ...(counted
      ? [
          `libtest counted ${passed} passed, ${failed} failed, ${ignored} ignored.`,
        ]
      : []),
  ]
}

/**
 * Words what the Application pane's end region says once the replay reaches the run's end: the headline, then the verdict's reason, libtest's counts and the declared stops the run never reached, so an ignored test or a stopped run never reads like a whole one.
 * Called through {@link describeRunEndRegion} by the Application pane and the event list.
 * @param end - The run's `end` entry.
 * @returns The state line and the note under it, absent when the end has nothing to add.
 * @example describeRustTestEndRegion({ kind: 'exited', verdict: { outcome: 'passed', exitCode: 0, passed: 1, failed: 0, ignored: 0, ranCount: 1 }, stopsReached: [0], stopsNotReached: [1] }) // => { state: 'Test passed · exit code 0', note: 'libtest counted 1 passed, 0 failed, 0 ignored. Stops not reached: 2.' }
 */
export function describeRustTestEndRegion(end: RustTestEndWords): {
  state: string
  note?: string
} {
  const notes = [
    ...verdictNotes(end.verdict),
    ...(end.stopsNotReached.length
      ? [
          `Stops not reached: ${end.stopsNotReached.map((index) => index + 1).join(', ')}.`,
        ]
      : []),
  ]
  return {
    state: describeRustTestEndHeadline(end),
    ...(notes.length ? { note: notes.join(' ') } : {}),
  }
}
