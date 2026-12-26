import {
  capturedSourceNotShownReason,
  type CapturedSourceStanding,
  type CapturedSourceView,
  SHOW_AGAIN,
} from './capturedSourceNotShownReason'
import {
  recordingLoadFailure,
  recordingNotShownReason,
} from './recordingNotShownReason'
import {
  type ChangedLayoutPart,
  unconfirmedLayoutReason,
} from './unconfirmedLayoutReason'

/** A pane of the Study, in the word a learner reads. */
export type StudyPaneName = 'application' | 'source' | 'explanation'

/**
 * What keeps an open Study's layout from being confirmed, as {@link PresentationReceipts} finds it; {@link layoutIssueForChat} and {@link layoutIssueForLearner} word it.
 * - `recorded-source-opening`: a replay is still opening its source.
 * - `recorded-source-hidden`: the source of a test, script, server or crate replay is not in front.
 * - `recording-failed`: the recording could not be loaded.
 * - `captured-source-hidden`: the captured source is not in front ({@link CapturedSourceStanding}).
 * - `pane-out-of-column`: a pane stands outside its column, or is closed.
 * - `receipt-outdated`: the panes stand in their columns, but no layout that Codebook measured is of these panes.
 * - `unconfirmed`: a measurement found other sizes or columns, or an earlier request left the layout unconfirmed.
 */
export type LayoutIssue =
  | { kind: 'recorded-source-opening' }
  | { kind: 'recorded-source-hidden' }
  | { kind: 'recording-failed'; failure: string | undefined }
  | {
      kind: 'captured-source-hidden'
      standing: CapturedSourceStanding
      view: CapturedSourceView
    }
  | { kind: 'pane-out-of-column'; pane: StudyPaneName }
  | { kind: 'receipt-outdated' }
  | { kind: 'unconfirmed'; changedPart: ChangedLayoutPart | undefined }

/** What the learner has in front of them, which decides the control that puts the layout right. */
export interface LayoutPlace {
  composition: 'browser-replay' | 'test-replay' | 'live' | 'study'
  /** `false` once the learner closed the tab of the Application pane. */
  hasApplication: boolean
}

/** The steps a chat takes, which end the sentences about panes and receipts. */
const CHAT_RECOVERY =
  'Focus the existing Study or Application pane, then restore its layout. Opening Repository Wiki does not repair Study.'

/** The learner's command that arranges the panes again. */
const ARRANGE = 'Run "Codebook: Arrange Study Workspace"'

/** What a learner reads when nothing says which part of the layout is off. */
const PANES_NOT_ARRANGED = `The panes are not arranged. ${ARRANGE} to arrange them.`

/** The control that opens a closed Application pane again (each was observed to do so, and to confirm the layout, in the window harness). */
const OPEN_APPLICATION_AGAIN: Record<LayoutPlace['composition'], string> = {
  'browser-replay': 'Use Reload saved recording in Playback details',
  'test-replay': 'Use Focus application',
  live: 'Run "Codebook: Open Study Workspace"',
  study: 'Run "Codebook: Open Study Workspace"',
}

/** What a learner reads about a layout whose sizes or columns a measurement found changed. */
const CHANGED_PART_FOR_LEARNER: Record<ChangedLayoutPart, string> = {
  grid: 'The sizes of the columns changed since Codebook arranged them.',
  groups:
    'A column was opened, closed or replaced since Codebook arranged the panes.',
}

/**
 * Words a layout issue for a chat: the state it reads through `codebook_status` and `codebook_presentation`, with the terms of those tools.
 * Called by {@link PresentationReceipts.presentationState}.
 * @param issue - What is off.
 * @returns What Codebook observed, and the step that recovers it.
 * @example
 * layoutIssueForChat({ kind: 'recorded-source-opening' })
 * // => 'The recorded source is opening in its native pane.'
 */
export function layoutIssueForChat(issue: LayoutIssue): string {
  switch (issue.kind) {
    case 'recorded-source-opening':
      return 'The recorded source is opening in its native pane.'
    case 'recorded-source-hidden':
      return 'The recorded source of the test replay is not shown in its pane. Use Focus source to show it again.'
    case 'recording-failed':
      return recordingNotShownReason(issue.failure)
    case 'captured-source-hidden':
      return capturedSourceNotShownReason(issue.standing, issue.view)
    case 'pane-out-of-column':
      return `The application or source pane is no longer in its Study destination. ${CHAT_RECOVERY}`
    case 'receipt-outdated':
      return `The native editor layout receipt no longer matches the Study panes. ${CHAT_RECOVERY}`
    case 'unconfirmed':
      return unconfirmedLayoutReason(issue.changedPart)
  }
}

/**
 * Words a layout issue for the learner: what is off, and the button or command that puts it right.
 * Why: the sentences of {@link layoutIssueForChat} stood at the top of the Learning summary and spoke of receipts and destinations (Cycle 0200 task 5d).
 * Called by {@link PresentationReceipts.presentationForLearner} for the reader's panes.
 * @param issue - What is off.
 * @param place - What the learner has in front of them ({@link LayoutPlace}).
 * @returns One or two short sentences.
 * @example
 * layoutIssueForLearner({ kind: 'pane-out-of-column', pane: 'source' }, { composition: 'browser-replay', hasApplication: true })
 * // => 'The source is not in its column. Run "Codebook: Arrange Study Workspace" to put it back.'
 */
export function layoutIssueForLearner(
  issue: LayoutIssue,
  place: LayoutPlace,
): string {
  if (isAboutClosedApplication(issue, place))
    return `The application is closed. ${OPEN_APPLICATION_AGAIN[place.composition]} to open it again.`
  switch (issue.kind) {
    case 'recorded-source-opening':
      return 'The recorded source is opening.'
    case 'recorded-source-hidden':
      return 'The recorded source is not shown. Use Focus source to show it again.'
    case 'recording-failed':
      return `${recordingLoadFailure(issue.failure)} Open the recording again.`
    case 'captured-source-hidden':
      return hiddenSourceForLearner(issue.standing, issue.view)
    case 'pane-out-of-column':
      return paneOutOfColumnForLearner(issue.pane, place)
    case 'receipt-outdated':
      return PANES_NOT_ARRANGED
    case 'unconfirmed':
      return issue.changedPart
        ? `${CHANGED_PART_FOR_LEARNER[issue.changedPart]} ${ARRANGE} to arrange them again.`
        : PANES_NOT_ARRANGED
  }
}

/**
 * Says whether an issue is only what a closed Application pane left behind: the pane has no column, and a recording without it reads its source as not shown.
 * Asked by {@link layoutIssueForLearner} first, so the learner reads the cause.
 * @param issue - What is off.
 * @param place - What the learner has in front of them.
 * @returns `true` for a missing Application pane that nothing is opening.
 * @example isAboutClosedApplication({ kind: 'pane-out-of-column', pane: 'application' }, { composition: 'study', hasApplication: false }) // => true
 */
function isAboutClosedApplication(
  issue: LayoutIssue,
  place: LayoutPlace,
): boolean {
  if (place.hasApplication) return false
  return (
    issue.kind === 'pane-out-of-column' ||
    (issue.kind === 'captured-source-hidden' && issue.standing === 'not-shown')
  )
}

/**
 * Words a captured source that is not in front for the learner; called by {@link layoutIssueForLearner}.
 * @param standing - How the source stands.
 * @param view - Where the learner reads it, which decides the control.
 * @returns What holds, and the control that shows the source again; a source that is still opening asks for nothing.
 * @example hiddenSourceForLearner('placing', 'study') // => 'The source is still opening.'
 */
function hiddenSourceForLearner(
  standing: CapturedSourceStanding,
  view: CapturedSourceView,
): string {
  if (standing === 'placing') return 'The source is still opening.'
  if (standing === 'not-shown')
    return `The source is not shown. ${SHOW_AGAIN[view]}`
  if (standing !== 'set-aside')
    return capturedSourceNotShownReason(standing, view)
  return view === 'recording'
    ? 'The replay stands behind the Repository Wiki. Use View recording in the Wiki, or Reload saved recording in Playback details, to bring it back.'
    : 'The Study stands behind the Repository Wiki. Use View observation in the Wiki to bring it back.'
}

/**
 * Words a pane that stands outside its column for the learner; called by {@link layoutIssueForLearner} once the pane is known to be open.
 * The Arrange command puts every pane back but one: beside the source alone (a replay, a live run) it keeps the order of the two columns, so the learner moves the application's column themselves.
 * @param pane - The pane.
 * @param place - What the learner has in front of them.
 * @returns Which pane is off, and what puts it back.
 * @example paneOutOfColumnForLearner('source', { composition: 'live', hasApplication: true }) // => 'The source is not in its column. Run "Codebook: Arrange Study Workspace" to put it back.'
 */
function paneOutOfColumnForLearner(
  pane: StudyPaneName,
  place: LayoutPlace,
): string {
  if (pane === 'application' && place.composition !== 'study')
    return 'The application is not in the left column. Click it, then run "View: Move Editor Group Left".'
  return `The ${pane} is not in its column. ${ARRANGE} to put it back.`
}
