import type { RustTestHistorySummary } from '../rustTestHistoryTypes'

import { describeServerRowStatus } from './describeNodeServerReplay'
import type { NODE_TEST_REPLAY_TEXT } from './describeNodeTestReplay'

/**
 * The fixed words of a Rust test replay's surfaces: the Rust counterpart of the script replay's catalog, with the same keys the pane swaps catalogs by and the test's own words for its result. A Rust test run has no request or response, so those keys have no counterpart here.
 * The Study pane receives them through its options, as its client code imports nothing.
 */
export const RUST_TEST_REPLAY_TEXT = {
  stderrMark: '[stderr] ',
  loading: 'Loading recorded Rust test output…',
  nothingYet: 'No Rust test output recorded up to this moment.',
  noEntries: 'No Rust test output recorded.',
  endedEarly: 'Recording ended before the test ended.',
  loadingSuffix: ' · loading…',
  jumpToLatest: 'Jump to latest',
  applicationFooter:
    'Historical Rust test output and result. Reading it does not run the test again.',
  heading: 'Rust test replay',
  noStepForStop: 'No saved explanation for this stop.',
  noStepForResult: 'No saved explanation for the result of the test.',
  notRecorded: 'Source and debugger not recorded at this moment.',
  unverifiedStop: 'Recorded source unavailable for this stop.',
  outputPointer:
    'Output and the result of the test up to this moment are in the Application pane.',
  applicationClosed: 'The Application pane is closed.',
  showRecordedOutput: 'Show recorded output',
  noMaterial:
    'No learning summary was saved for this Rust test replay. The chat can save one with codebook_explain_node_history.',
  sameMoment: 'Same recorded moment',
  previousStop: 'Previous stop',
  nextStop: 'Next stop',
  previousEvent: 'Previous event',
  nextEvent: 'Next event',
  play: 'Play',
  pause: 'Pause',
  stepDetails: 'Step details',
  playingStatus: 'Rust test replay playing',
  pausedStatus: 'Rust test replay paused',
  showMore: 'Show more',
  showLess: 'Show less',
  eventsGroup: 'Event steps',
  stepHeading: 'Step',
  timelineLegend:
    'Ticks mark recorded stops; source and debugger are not recorded between them.',
  noSelection:
    'Select an event to move through the recorded Rust test history.',
  chooseReplay:
    'Choose a Rust test replay from Saved studies to step through its output, debugger stops and result.',
  noReplay: 'No Rust test replay has been saved in this workspace.',
  noLinkedEvent: 'No recorded event is linked to this step.',
  eventOutput: 'Output',
  eventStop: 'Stop',
  eventResult: 'Result',
  understanding: 'I understand this Rust test history',
  /** The end region before the run's `end` entry. */
  noEndYet: 'The test had not ended at this moment.',
  /** Why Open answers a Rust test replay another window is still recording. */
  stillRecording:
    'This Rust test replay is still being recorded in another window. It opens once the recording is sealed or interrupted.',
  recordedTime: 'recorded Rust test time',
  noRecordedTime: 'No recorded Rust test time selected',
  journalPlayback: 'Rust test journal playback',
  playLabel: 'Play Rust test replay',
  pauseLabel: 'Pause Rust test replay',
  understandingNote:
    'Only your explicit choice is saved; a test result never marks understanding.',
  sequenceLabel: 'Rust test replay learning sequence',
} as const satisfies Readonly<
  Record<keyof typeof NODE_TEST_REPLAY_TEXT, string>
> &
  Readonly<Record<string, string>>

/**
 * Words the line a Rust test replay shows when the history's summary could not be read at open, so the learning verdict is unknown rather than "explanation not saved".
 * Called by the replay opening when it opens a Rust test history whose summary failed.
 * @param cause - The failure, already sanitized of private paths.
 * @returns One line that names the cause.
 * @example describeRustTestSummaryFailure('journal unreadable') // => 'Learning status of this Rust test replay could not be read: journal unreadable'
 */
export function describeRustTestSummaryFailure(cause: string): string {
  return `Learning status of this Rust test replay could not be read: ${cause}`
}

/**
 * Words how a Rust test run ended for a Saved studies row: libtest's outcome (with the exit code of a failed test), or the kind of end when the test did not exit.
 * @param summary - The history's summary as the library reads it.
 * @returns `Test passed`, `Test failed · exit code <n>`, `Test ignored (not run)`, `Result unverified`, `stopped`, `run failed`, `no result recorded` for a finished history without an `end`, or an empty text while it records.
 * @example describeRustTestRowEnd({ endKind: 'exited', outcome: 'failed', exitCode: 101, … }) // => 'Test failed · exit code 101'
 */
function describeRustTestRowEnd(
  summary: Pick<
    RustTestHistorySummary,
    'endKind' | 'outcome' | 'exitCode' | 'verification' | 'status'
  >,
): string {
  switch (summary.endKind) {
    case 'exited':
      return describeRowOutcome(summary)
    case 'stopped':
      return 'stopped'
    case 'failed':
      return 'run failed'
    case undefined:
      return summary.verification === 'verified' &&
        summary.status !== 'recording'
        ? 'no result recorded'
        : ''
  }
}

/** Words libtest's outcome of an exited run for its row; only a failed test names its exit code, which says how it failed. */
function describeRowOutcome(
  summary: Pick<RustTestHistorySummary, 'outcome' | 'exitCode'>,
): string {
  switch (summary.outcome) {
    case 'passed':
      return 'Test passed'
    case 'failed':
      return `Test failed · exit code ${summary.exitCode ?? 'unknown'}`
    case 'ignored':
      return 'Test ignored (not run)'
    case 'unverified':
    case undefined:
      return 'Result unverified'
  }
}

/**
 * Words one Saved studies row of a Rust test history: it leads with the saved learning title (else the question), then `Rust test replay · <test name> → <end> · <k> of <m> stops`, then its status, so two replays of one test are told apart by what they explain. A partial run is a row like a complete one, with its missing parts named by the status.
 * Called by the Study workspace for each Rust test history of the library.
 * @param summary - The history's summary as the library reads it.
 * @returns The row's outcome text.
 * @example describeRustTestReplayRow(summary) // => 'Finding the closest match · Rust test replay · tests::closest_match_finds_typo → Test passed · 2 of 2 stops · Saved'
 */
export function describeRustTestReplayRow(
  summary: RustTestHistorySummary,
): string {
  const end = describeRustTestRowEnd(summary)
  return `${summary.title ?? summary.question} · ${RUST_TEST_REPLAY_TEXT.heading} · ${summary.testName}${end ? ` → ${end}` : ''} · ${summary.reachedStopCount} of ${summary.declaredStopCount} stops · ${describeServerRowStatus(summary)}`
}
