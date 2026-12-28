import type { PhpTestHistorySummary } from '../phpTestHistoryTypes'

import { describeServerRowStatus } from './describeNodeServerReplay'
import type { NODE_TEST_REPLAY_TEXT } from './describeNodeTestReplay'
import { describeObservedExitCode } from './describeObservedExitCode'

/** The fixed words of a PHP test replay's surfaces, with the keys every replay's catalog has. The Study pane receives them through its options, as its client code imports nothing. */
export const PHP_TEST_REPLAY_TEXT = {
  stderrMark: '[stderr] ',
  loading: 'Loading recorded PHP test output…',
  nothingYet: 'No PHP test output recorded up to this moment.',
  noEntries: 'No PHP test output recorded.',
  endedEarly: 'Recording ended before the test ended.',
  loadingSuffix: ' · loading…',
  jumpToLatest: 'Jump to latest',
  applicationFooter:
    'Historical output of the test and how it ended. Reading it does not run the test again.',
  heading: 'PHP test replay',
  noStepForStop: 'No saved explanation for this stop.',
  noStepForResult: 'No saved explanation for how the test ended.',
  notRecorded: 'Source and debugger not recorded at this moment.',
  unverifiedStop: 'Recorded source unavailable for this stop.',
  outputPointer:
    "The test's output and end up to this moment are in the Application pane.",
  applicationClosed: 'The Application pane is closed.',
  showRecordedOutput: 'Show recorded output',
  noMaterial:
    'No learning summary was saved for this PHP test replay. The chat can save one with codebook_explain_node_history.',
  sameMoment: 'Same recorded moment',
  previousStop: 'Previous stop',
  nextStop: 'Next stop',
  previousEvent: 'Previous event',
  nextEvent: 'Next event',
  play: 'Play',
  pause: 'Pause',
  playingStatus: 'PHP test replay playing',
  pausedStatus: 'PHP test replay paused',
  showMore: 'Show more',
  showLess: 'Show less',
  eventsGroup: 'Event steps',
  stepHeading: 'Step',
  timelineLegend:
    'Ticks mark recorded stops; source and debugger are not recorded between them.',
  noSelection: 'Select an event to move through the recorded PHP test history.',
  chooseReplay:
    'Choose a PHP test replay from Saved studies to step through its output, debugger stops and result.',
  noReplay: 'No PHP test replay has been saved in this workspace.',
  noLinkedEvent: 'No recorded event is linked to this step.',
  eventOutput: 'Output',
  eventStop: 'Stop',
  eventResult: 'Result',
  understanding: 'I understand this PHP test history',
  noEndYet: 'The test had not ended at this moment.',
  stillRecording:
    'This PHP test replay is still being recorded in another window. It opens once the recording is sealed or interrupted.',
  recordedTime: 'recorded PHP test time',
  noRecordedTime: 'No recorded PHP test time selected',
  journalPlayback: 'PHP test journal playback',
  playLabel: 'Play PHP test replay',
  pauseLabel: 'Pause PHP test replay',
  understandingNote:
    'Only your explicit choice is saved; a test that passes never marks understanding.',
  sequenceLabel: 'PHP test replay learning sequence',
} as const satisfies Readonly<
  Record<keyof typeof NODE_TEST_REPLAY_TEXT, string>
> &
  Readonly<Record<string, string>>

/**
 * Words the line a PHP test replay shows when its summary could not be read, so its learning status is unknown.
 * Called by the replay opening.
 * @param cause - The failure, without private paths.
 * @returns One line that names the cause.
 * @example describePhpTestSummaryFailure('journal unreadable') // => 'Learning status of this PHP test replay could not be read: journal unreadable'
 */
export function describePhpTestSummaryFailure(cause: string): string {
  return `Learning status of this PHP test replay could not be read: ${cause}`
}

/** Words how a PHP test run ended for its row; nothing for one that is still recorded or could not be read. */
function describeRowEnd({
  endKind,
  exitCode,
  expectedExitCode,
  verification,
  status,
}: PhpTestHistorySummary): string | undefined {
  switch (endKind) {
    case 'stopped':
      return 'stopped'
    case 'failed':
      return 'run failed'
    case 'exited':
      return typeof exitCode === 'number'
        ? describeObservedExitCode({ exitCode, expectedExitCode })
        : 'no result recorded'
    case undefined:
      return verification === 'verified' && status !== 'recording'
        ? 'no result recorded'
        : undefined
  }
}

/**
 * Words one Saved studies row of a PHP test history.
 * Called by the Study workspace.
 * @param summary - The history's summary.
 * @returns The row's text.
 * @example describePhpTestReplayRow(summary) // => 'How a pipeline passes its value on · PHP test replay · testPipelineBasicUsage → exit code 0 · 1 of 1 stops · Saved'
 */
export function describePhpTestReplayRow(
  summary: PhpTestHistorySummary,
): string {
  const end = describeRowEnd(summary)
  return [
    summary.title ?? summary.question,
    PHP_TEST_REPLAY_TEXT.heading,
    end === undefined ? summary.testName : `${summary.testName} → ${end}`,
    `${summary.reachedStopCount} of ${summary.declaredStopCount} stops`,
    describeServerRowStatus(summary),
  ].join(' · ')
}
