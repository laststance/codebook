import type { SwiftTestHistorySummary } from '../swiftTestHistoryTypes'

import { describeServerRowStatus } from './describeNodeServerReplay'
import type { NODE_TEST_REPLAY_TEXT } from './describeNodeTestReplay'

/** The fixed words of a Swift test replay's surfaces, with the keys every replay's catalog has. The Study pane receives them through its options, as its client code imports nothing. */
export const SWIFT_TEST_REPLAY_TEXT = {
  stderrMark: '[stderr] ',
  loading: 'Loading recorded Swift test output…',
  nothingYet: 'No Swift test output recorded up to this moment.',
  noEntries: 'No Swift test output recorded.',
  endedEarly: 'Recording ended before the test program ended.',
  loadingSuffix: ' · loading…',
  jumpToLatest: 'Jump to latest',
  applicationFooter:
    'Historical output of the Swift test program and how it ended. Reading it does not build or run the program again.',
  heading: 'Swift test replay',
  noStepForStop: 'No saved explanation for this stop.',
  noStepForResult: 'No saved explanation for how the test program ended.',
  notRecorded: 'Source and debugger not recorded at this moment.',
  unverifiedStop: 'Recorded source unavailable for this stop.',
  outputPointer:
    'Output and the end of the test program up to this moment are in the Application pane.',
  applicationClosed: 'The Application pane is closed.',
  showRecordedOutput: 'Show recorded output',
  noMaterial:
    'No learning summary was saved for this Swift test replay. The chat can save one with codebook_explain_node_history.',
  sameMoment: 'Same recorded moment',
  previousStop: 'Previous stop',
  nextStop: 'Next stop',
  previousEvent: 'Previous event',
  nextEvent: 'Next event',
  play: 'Play',
  pause: 'Pause',
  stepDetails: 'Step details',
  playingStatus: 'Swift test replay playing',
  pausedStatus: 'Swift test replay paused',
  showMore: 'Show more',
  showLess: 'Show less',
  eventsGroup: 'Event steps',
  stepHeading: 'Step',
  timelineLegend:
    'Ticks mark recorded stops; source and debugger are not recorded between them.',
  noSelection:
    'Select an event to move through the recorded Swift test history.',
  chooseReplay:
    'Choose a Swift test replay from Saved studies to step through its output, debugger stops and result.',
  noReplay: 'No Swift test replay has been saved in this workspace.',
  noLinkedEvent: 'No recorded event is linked to this step.',
  eventOutput: 'Output',
  eventStop: 'Stop',
  eventResult: 'Result',
  understanding: 'I understand this Swift test history',
  noEndYet: 'The test program had not ended at this moment.',
  stillRecording:
    'This Swift test replay is still being recorded in another window. It opens once the recording is sealed or interrupted.',
  recordedTime: 'recorded Swift test time',
  noRecordedTime: 'No recorded Swift test time selected',
  journalPlayback: 'Swift test journal playback',
  playLabel: 'Play Swift test replay',
  pauseLabel: 'Pause Swift test replay',
  understandingNote:
    'Only your explicit choice is saved; a test that passes never marks understanding.',
  sequenceLabel: 'Swift test replay learning sequence',
} as const satisfies Readonly<
  Record<keyof typeof NODE_TEST_REPLAY_TEXT, string>
> &
  Readonly<Record<string, string>>

/**
 * Words the line a Swift test replay shows when its summary could not be read, so its learning status is unknown.
 * Called by the replay opening.
 * @param cause - The failure, without private paths.
 * @returns One line that names the cause.
 * @example describeSwiftTestSummaryFailure('journal unreadable') // => 'Learning status of this Swift test replay could not be read: journal unreadable'
 */
export function describeSwiftTestSummaryFailure(cause: string): string {
  return `Learning status of this Swift test replay could not be read: ${cause}`
}

/** Words how a Swift test run ended for its row. */
function describeRowEnd(summary: SwiftTestHistorySummary): string {
  if (summary.endKind === 'stopped') return 'stopped'
  if (summary.endKind === 'failed') return 'run failed'
  if (summary.endKind === 'exited')
    return summary.testReached
      ? `exit code ${summary.exitCode ?? 'unknown'}`
      : 'test not reached'
  const isOver =
    summary.verification === 'verified' && summary.status !== 'recording'
  return isOver ? 'no result recorded' : ''
}

/**
 * Words one Saved studies row of a Swift test history.
 * Called by the Study workspace.
 * @param summary - The history's summary.
 * @returns The row's text.
 * @example describeSwiftTestReplayRow(summary) // => 'How a discount is cut · Swift test replay · P2 → exit code 0 · 1 of 1 stops · Saved'
 */
export function describeSwiftTestReplayRow(
  summary: SwiftTestHistorySummary,
): string {
  const end = describeRowEnd(summary)
  const test = end ? `${summary.testName} → ${end}` : summary.testName
  const stops = `${summary.reachedStopCount} of ${summary.declaredStopCount} stops`
  return [
    summary.title ?? summary.question,
    SWIFT_TEST_REPLAY_TEXT.heading,
    test,
    stops,
    describeServerRowStatus(summary),
  ].join(' · ')
}
