import type { RustBinHistorySummary } from '../rustBinHistoryTypes'

import { describeServerRowStatus } from './describeNodeServerReplay'
import type { NODE_TEST_REPLAY_TEXT } from './describeNodeTestReplay'

/**
 * Fixed UI wording catalog for offline `rust-bin` replays across Application pane, Learning summary, timeline, and Learning Library.
 */
export const RUST_BIN_REPLAY_TEXT = {
  stderrMark: '[stderr] ',
  loading: 'Loading recorded Rust binary output…',
  nothingYet: 'No Rust binary output recorded up to this moment.',
  noEntries: 'No Rust binary output recorded.',
  endedEarly: 'Recording ended before the binary exited.',
  loadingSuffix: ' · loading…',
  jumpToLatest: 'Jump to latest',
  applicationFooter:
    'Historical Rust binary output and exit result. Reading it does not rebuild or run the binary again.',
  heading: 'Rust binary replay',
  noStepForStop: 'No saved explanation for this stop.',
  noStepForResult: 'No saved explanation for the exit result of the binary.',
  notRecorded: 'Source and debugger not recorded at this moment.',
  unverifiedStop: 'Recorded source unavailable for this stop.',
  outputPointer:
    'Output and the exit result of the binary up to this moment are in the Application pane.',
  applicationClosed: 'The Application pane is closed.',
  showRecordedOutput: 'Show recorded output',
  noMaterial:
    'No learning summary was saved for this Rust binary replay. The chat can save one with codebook_explain_node_history.',
  sameMoment: 'Same recorded moment',
  previousStop: 'Previous stop',
  nextStop: 'Next stop',
  previousEvent: 'Previous event',
  nextEvent: 'Next event',
  play: 'Play',
  pause: 'Pause',
  stepDetails: 'Step details',
  playingStatus: 'Rust binary replay playing',
  pausedStatus: 'Rust binary replay paused',
  showMore: 'Show more',
  showLess: 'Show less',
  eventsGroup: 'Event steps',
  stepHeading: 'Step',
  timelineLegend:
    'Ticks mark recorded stops; source and debugger are not recorded between them.',
  noSelection:
    'Select an event to move through the recorded Rust binary history.',
  chooseReplay:
    'Choose a Rust binary replay from Saved studies to step through its output, debugger stops and exit result.',
  noReplay: 'No Rust binary replay has been saved in this workspace.',
  noLinkedEvent: 'No recorded event is linked to this step.',
  eventOutput: 'Output',
  eventStop: 'Stop',
  eventResult: 'Result',
  understanding: 'I understand this Rust binary history',
  noEndYet: 'The binary had not exited at this moment.',
  stillRecording:
    'This Rust binary replay is still being recorded in another window. It opens once the recording is sealed or interrupted.',
  recordedTime: 'recorded Rust binary time',
  noRecordedTime: 'No recorded Rust binary time selected',
  journalPlayback: 'Rust binary journal playback',
  playLabel: 'Play Rust binary replay',
  pauseLabel: 'Pause Rust binary replay',
  understandingNote:
    'Only your explicit choice is saved; a binary exit never marks understanding.',
  sequenceLabel: 'Rust binary replay learning sequence',
} as const satisfies Readonly<
  Record<keyof typeof NODE_TEST_REPLAY_TEXT, string>
> &
  Readonly<Record<string, string>>

/**
 * Formats the error sentence shown when a `rust-bin` history summary cannot be read when opening a replay.
 * Called by `ReplayOpening` when opening a `rust-bin` replay whose summary read failed.
 *
 * @param cause - Sanitized failure cause.
 * @returns One human-readable error line.
 * @example describeRustBinSummaryFailure('journal unreadable') // => 'Learning status of this Rust binary replay could not be read: journal unreadable'
 */
export function describeRustBinSummaryFailure(cause: string): string {
  return `Learning status of this Rust binary replay could not be read: ${cause}`
}

/** Formats how a `rust-bin` history ended for a Learning Library row. */
function describeRustBinRowEnd(
  summary: Pick<
    RustBinHistorySummary,
    'endKind' | 'exitCode' | 'verification' | 'status'
  >,
): string {
  switch (summary.endKind) {
    case 'exited':
      return summary.exitCode === null || summary.exitCode === undefined
        ? 'exited'
        : `exit code ${summary.exitCode}`
    case 'stopped':
      return 'stopped'
    case 'failed':
      return 'run failed'
    case undefined:
      return summary.verification === 'verified' &&
        summary.status !== 'recording'
        ? 'no exit recorded'
        : ''
  }
}

/** Formats the target label (`example <name>`, `binName` or `packageName` or `cwd`) for a Learning Library row without exposing raw args. */
function describeRustBinTargetLabel(
  summary: Pick<
    RustBinHistorySummary,
    'packageName' | 'binName' | 'exampleName' | 'cwd'
  >,
): string {
  if (summary.exampleName) return `example ${summary.exampleName}`
  if (summary.binName) return summary.binName
  if (summary.packageName) return summary.packageName
  return summary.cwd
}

/**
 * Formats one Learning Library row for a saved `rust-bin` history.
 * Called by `StudyWorkspace` when building the Saved studies catalog.
 *
 * @param summary - Summary of the saved `rust-bin` history.
 * @returns Concise row description showing title/question, target, end outcome, stop coverage, and save status.
 * @example describeRustBinReplayRow(summary) // => 'Inspect list CLI · Rust binary replay · fallow → exit code 0 · 2 of 2 stops · Saved'
 */
export function describeRustBinReplayRow(
  summary: RustBinHistorySummary,
): string {
  const end = describeRustBinRowEnd(summary)
  const target = describeRustBinTargetLabel(summary)
  return `${summary.title ?? summary.question} · ${RUST_BIN_REPLAY_TEXT.heading} · ${target}${end ? ` → ${end}` : ''} · ${summary.reachedStopCount} of ${summary.declaredStopCount} stops · ${describeServerRowStatus(summary)}`
}
