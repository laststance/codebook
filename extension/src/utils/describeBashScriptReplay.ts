import type { BashScriptHistorySummary } from '../bashScriptHistoryTypes'

import { describeBashExitCode } from './describeBashScriptEnd'
import { describeServerRowStatus } from './describeNodeServerReplay'
import type { NODE_TEST_REPLAY_TEXT } from './describeNodeTestReplay'

/** The fixed words of a Bash script replay's surfaces, with the keys every replay's catalog has. The Study pane receives them through its options, as its client code imports nothing. */
export const BASH_SCRIPT_REPLAY_TEXT = {
  stderrMark: '[stderr] ',
  loading: 'Loading recorded Bash script output…',
  nothingYet: 'No Bash script output recorded up to this moment.',
  noEntries: 'No Bash script output recorded.',
  endedEarly: 'Recording ended before the script ended.',
  loadingSuffix: ' · loading…',
  jumpToLatest: 'Jump to latest',
  applicationFooter:
    'Historical output of the Bash script and how it ended. Reading it does not run the script again.',
  heading: 'Bash script replay',
  noStepForStop: 'No saved explanation for this stop.',
  noStepForResult: 'No saved explanation for how the script ended.',
  notRecorded: 'Source and debugger not recorded at this moment.',
  unverifiedStop: 'Recorded source unavailable for this stop.',
  outputPointer:
    'Output and the end of the script up to this moment are in the Application pane.',
  applicationClosed: 'The Application pane is closed.',
  showRecordedOutput: 'Show recorded output',
  noMaterial:
    'No learning summary was saved for this Bash script replay. The chat can save one with codebook_explain_node_history.',
  sameMoment: 'Same recorded moment',
  previousStop: 'Previous stop',
  nextStop: 'Next stop',
  previousEvent: 'Previous event',
  nextEvent: 'Next event',
  play: 'Play',
  pause: 'Pause',
  stepDetails: 'Step details',
  playingStatus: 'Bash script replay playing',
  pausedStatus: 'Bash script replay paused',
  showMore: 'Show more',
  showLess: 'Show less',
  eventsGroup: 'Event steps',
  stepHeading: 'Step',
  timelineLegend:
    'Ticks mark recorded stops; source and debugger are not recorded between them.',
  noSelection:
    'Select an event to move through the recorded Bash script history.',
  chooseReplay:
    'Choose a Bash script replay from Saved studies to step through its output, debugger stops and result.',
  noReplay: 'No Bash script replay has been saved in this workspace.',
  noLinkedEvent: 'No recorded event is linked to this step.',
  eventOutput: 'Output',
  eventStop: 'Stop',
  eventResult: 'Result',
  understanding: 'I understand this Bash script history',
  noEndYet: 'The script had not ended at this moment.',
  stillRecording:
    'This Bash script replay is still being recorded in another window. It opens once the recording is sealed or interrupted.',
  recordedTime: 'recorded Bash script time',
  noRecordedTime: 'No recorded Bash script time selected',
  journalPlayback: 'Bash script journal playback',
  playLabel: 'Play Bash script replay',
  pauseLabel: 'Pause Bash script replay',
  understandingNote:
    'Only your explicit choice is saved; a script that succeeds never marks understanding.',
  sequenceLabel: 'Bash script replay learning sequence',
} as const satisfies Readonly<
  Record<keyof typeof NODE_TEST_REPLAY_TEXT, string>
> &
  Readonly<Record<string, string>>

/**
 * Words the line a Bash script replay shows when its summary could not be read, so its learning status is unknown.
 * Called by the replay opening.
 * @param cause - The failure, without private paths.
 * @returns One line that names the cause.
 * @example describeBashScriptSummaryFailure('journal unreadable') // => 'Learning status of this Bash script replay could not be read: journal unreadable'
 */
export function describeBashScriptSummaryFailure(cause: string): string {
  return `Learning status of this Bash script replay could not be read: ${cause}`
}

/** Words how a Bash script run ended for its row. */
function describeRowEnd(summary: BashScriptHistorySummary): string {
  if (summary.endKind === 'stopped') return 'stopped'
  if (summary.endKind === 'failed') return 'run failed'
  if (summary.endKind === 'exited' && typeof summary.exitCode === 'number')
    return describeBashExitCode({
      exitCode: summary.exitCode,
      expectedExitCode: summary.expectedExitCode,
    })
  const isOver =
    summary.verification === 'verified' && summary.status !== 'recording'
  return isOver ? 'no result recorded' : ''
}

/**
 * Words one Saved studies row of a Bash script history.
 * Called by the Study workspace.
 * @param summary - The history's summary.
 * @returns The row's text.
 * @example describeBashScriptReplayRow(summary) // => 'How the check picks its files · Bash script replay · scripts/check → exit code 0 · 1 of 1 stops · Saved'
 */
export function describeBashScriptReplayRow(
  summary: BashScriptHistorySummary,
): string {
  const end = describeRowEnd(summary)
  const script = end ? `${summary.script} → ${end}` : summary.script
  const stops = `${summary.reachedStopCount} of ${summary.declaredStopCount} stops`
  return [
    summary.title ?? summary.question,
    BASH_SCRIPT_REPLAY_TEXT.heading,
    script,
    stops,
    describeServerRowStatus(summary),
  ].join(' · ')
}
