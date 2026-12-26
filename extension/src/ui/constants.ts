import {
  CAPTURE_HASH_WITHHELD_TEXT,
  PANE_RETURN_PRESS_WINDOW_MS,
  PLAYBACK_PAGE_STEP_MS,
  MILLISECONDS_PER_SECOND,
  OPERATION_MARK_LABELS_MIN_WIDTH_PX,
  OPERATION_MARK_STACK_PX,
  OPERATION_MOMENT_TOLERANCE_MS,
  PAGE_REQUESTS_NOT_RECORDED_SENTENCE,
  REPLAY_COVERED_LABEL,
  REPLAY_DEBUG_SESSION_NAME,
  PRESENTATION_MODE_IDS,
  STUDY_PRESENTATIONS,
  PRESENTATION_READING_ANCHORS,
  PRESENTATION_READING_DETAILS,
  PRESENTATION_READING_VISITED,
  PRESENTATION_FOCUS_IDS,
  PRESENTATION_FOCUS_ACTIONS,
  STUDY_REMOVAL_REFUSALS,
  STUDY_REMOVAL_REFUSALS_WITHOUT_TRASH,
  STUDY_REMOVAL_WITHOUT_TRASH_MESSAGE,
} from '../constants'
import { NODE_TEST_TIMING_STOP_TEXT } from '../nodeTestNativeConstants'
import { BASH_SCRIPT_REPLAY_TEXT } from '../utils/describeBashScriptReplay'
import { NODE_EXTENSION_REPLAY_TEXT } from '../utils/describeExtensionReplay'
import { NODE_SCRIPT_REPLAY_TEXT } from '../utils/describeNodeScriptReplay'
import { NODE_SERVER_REPLAY_TEXT } from '../utils/describeNodeServerReplay'
import { NODE_TEST_REPLAY_TEXT } from '../utils/describeNodeTestReplay'
import { RUST_BIN_REPLAY_TEXT } from '../utils/describeRustBinReplay'
import { RUST_TEST_REPLAY_TEXT } from '../utils/describeRustTestReplay'
import { SWIFT_TEST_REPLAY_TEXT } from '../utils/describeSwiftTestReplay'
import type { ShortcutHelpEntry } from '../utils/installShortcutHelp'
import { nodeReplayRecordingRefusal } from '../utils/studyRemovalMessages'
const STUDY_FOCUS_MARGIN_PX = 4
const STUDY_COMPACT_READER_MAX_WIDTH_PX = 759
/** The height a sequence diagram takes in the Learning summary before its own area scrolls (DS-B), so the selected step below it stays near; the whole drawing stays reachable by that area's scroll. */
const SEQUENCE_DIAGRAM_MAX_HEIGHT_PX = 320
const STUDY_SEQUENCE_LAYOUT = {
  /** How the width of the pane is shared among the participants ({@link sequenceColumns}): four fit a pane of 230 px, whose diagram has about 190 px beside the pane's edges and scroll bars. */
  columns: {
    fittedParticipants: 4,
    minColumnPx: 44,
    scrolledColumnPx: 96,
    scrolledShare: 0.44,
  },
  /** The width a diagram is drawn for while its page is not shown yet and has none. */
  unmeasuredWidthPx: 320,
  /** The least room a name asks for, so that a loop beside its lifeline can be seen. */
  minNamePx: 40,
  /** The room between two names, and beside a label. */
  columnGapPx: 6,
  /** A label may be this wide although its arrow is shorter: it crosses a lifeline then, whose dashes stop around the letters. */
  labelWidthPx: 168,
  nameYpx: 14,
  nameGapPx: 6,
  lineHeightPx: 14,
  // The room between an arrow and the label below it, with the room between that label and its own arrow.
  rowGapPx: 18,
  numberGapPx: 7,
  bottomGapPx: 10,
  // The width of one character of the diagram's 12 px text by kind; a line holds the characters whose widths fit (F206, F293); the widths below estimate a diagram that cannot measure its text. A Japanese, Chinese or Korean glyph and a full-width form is about one em wide, an upper-case Latin letter wider than a lower-case one.
  fontSizePx: 12,
  charWidthPx: 6.5,
  wideCharWidthPx: 13,
  upperCharWidthPx: 8.5,
  loopWidthPx: 36,
  loopHeightPx: 16,
  arrowWidthPx: 7,
  arrowHeightPx: 5,
}
/** The shared slider while it shows a browser recording: the page marks it `data-replay-family="test"` during a test replay (DS-C), so each family's shortcut entries name only its own slider. */
const BROWSER_PLAYHEAD_SELECTOR = '#playhead:not([data-replay-family="test"])'
/** The shared slider while it shows a test replay. */
const TEST_PLAYHEAD_SELECTOR =
  '#playhead[data-replay-family="test"]:not([data-replay-profile])'
/** The shared slider while it shows a server replay: the page marks it with its profile, so a server replay's shortcut entries name a server replay and never a test. */
const SERVER_PLAYHEAD_SELECTOR =
  '#playhead[data-replay-family="test"][data-replay-profile="node-server"]'
/** The shared slider while it shows a script replay: the page marks it with its profile, so a script replay's shortcut entries name a script replay. */
const SCRIPT_PLAYHEAD_SELECTOR =
  '#playhead[data-replay-family="test"][data-replay-profile="node-script"]'
/** The shared slider while it shows a Rust test replay: the page marks it with its profile, so a Rust test replay's shortcut entries name a Rust test replay. */
const RUST_TEST_PLAYHEAD_SELECTOR =
  '#playhead[data-replay-family="test"][data-replay-profile="rust-test"]'
/** The shared slider while it shows a Rust binary replay: the page marks it with its profile, so a Rust binary replay's shortcut entries name a Rust binary replay. */
const RUST_BIN_PLAYHEAD_SELECTOR =
  '#playhead[data-replay-family="test"][data-replay-profile="rust-bin"]'
/** The shared slider while it shows a Swift test replay: the page marks it with its profile, so a Swift test replay's shortcut entries name a Swift test replay. */
const SWIFT_TEST_PLAYHEAD_SELECTOR =
  '#playhead[data-replay-family="test"][data-replay-profile="swift-test"]'
/** The shared slider while it shows a Bash script replay: the page marks it with its profile, so a Bash script replay's shortcut entries name a Bash script replay. */
const BASH_SCRIPT_PLAYHEAD_SELECTOR =
  '#playhead[data-replay-family="test"][data-replay-profile="bash-script"]'
/** The shared slider while it shows an Extension replay: the page marks it with its profile, so an Extension replay's shortcut entries name an Extension replay and never a test. */
const EXTENSION_PLAYHEAD_SELECTOR =
  '#playhead[data-replay-family="test"][data-replay-profile="chrome-extension"]'
/** The test replay timeline's keys (C2 and DS-C): arrows step by event, Page keys by stop (Page Up forward, as for a recording), Home and End select the first and last event. */
const TEST_REPLAY_TIMELINE_SHORTCUTS: ShortcutHelpEntry[] = (
  [
    ['Previous event', '← / ↓'],
    ['Next event', '→ / ↑'],
    ['Previous stop', 'Page Down'],
    ['Next stop', 'Page Up'],
    ['First event', 'Home'],
    ['Last event', 'End'],
  ] as const
).map(([action, keys]) => ({
  action,
  keys,
  context: 'Focused test replay timeline',
  selector: TEST_PLAYHEAD_SELECTOR,
}))
/** The server replay timeline's keys: the test replay's, under the server replay's own name and slider. */
const SERVER_REPLAY_TIMELINE_SHORTCUTS: ShortcutHelpEntry[] =
  TEST_REPLAY_TIMELINE_SHORTCUTS.map((entry) => ({
    ...entry,
    context: 'Focused server replay timeline',
    selector: SERVER_PLAYHEAD_SELECTOR,
  }))
/** The script replay timeline's keys: the test replay's, under the script replay's own name and slider. */
const SCRIPT_REPLAY_TIMELINE_SHORTCUTS: ShortcutHelpEntry[] =
  TEST_REPLAY_TIMELINE_SHORTCUTS.map((entry) => ({
    ...entry,
    context: 'Focused script replay timeline',
    selector: SCRIPT_PLAYHEAD_SELECTOR,
  }))
/** The Rust test replay timeline's keys: the test replay's, under the Rust test replay's own name and slider. */
const RUST_TEST_REPLAY_TIMELINE_SHORTCUTS: ShortcutHelpEntry[] =
  TEST_REPLAY_TIMELINE_SHORTCUTS.map((entry) => ({
    ...entry,
    context: 'Focused Rust test replay timeline',
    selector: RUST_TEST_PLAYHEAD_SELECTOR,
  }))
/** The Rust binary replay timeline's keys: the test replay's, under the Rust binary replay's own name and slider. */
const RUST_BIN_REPLAY_TIMELINE_SHORTCUTS: ShortcutHelpEntry[] =
  TEST_REPLAY_TIMELINE_SHORTCUTS.map((entry) => ({
    ...entry,
    context: 'Focused Rust binary replay timeline',
    selector: RUST_BIN_PLAYHEAD_SELECTOR,
  }))
/** The Swift test replay timeline's keys: the test replay's, under the Swift test replay's own name and slider. */
const SWIFT_TEST_REPLAY_TIMELINE_SHORTCUTS: ShortcutHelpEntry[] =
  TEST_REPLAY_TIMELINE_SHORTCUTS.map((entry) => ({
    ...entry,
    context: 'Focused Swift test replay timeline',
    selector: SWIFT_TEST_PLAYHEAD_SELECTOR,
  }))
/** The Bash script replay timeline's keys: the test replay's, under the Bash script replay's own name and slider. */
const BASH_SCRIPT_REPLAY_TIMELINE_SHORTCUTS: ShortcutHelpEntry[] =
  TEST_REPLAY_TIMELINE_SHORTCUTS.map((entry) => ({
    ...entry,
    context: 'Focused Bash script replay timeline',
    selector: BASH_SCRIPT_PLAYHEAD_SELECTOR,
  }))
/** The Extension replay timeline's keys: the test replay's, under the Extension replay's own name and slider. */
const EXTENSION_REPLAY_TIMELINE_SHORTCUTS: ShortcutHelpEntry[] =
  TEST_REPLAY_TIMELINE_SHORTCUTS.map((entry) => ({
    ...entry,
    context: 'Focused Extension replay timeline',
    selector: EXTENSION_PLAYHEAD_SELECTOR,
  }))
/**
 * The DeepWiki reader's own shortcuts: the help key and its close key. The reader embeds them in its page script and the native Keyboard shortcuts list shows them, so the two cannot drift.
 *
 * @example JSON.stringify(DEEP_WIKI_SHORTCUTS) // embedded by the reader's page script as the entries of installShortcutHelp
 */
export const DEEP_WIKI_SHORTCUTS: ShortcutHelpEntry[] = [
  {
    action: 'Keyboard shortcuts',
    keys: '?',
    context: 'DeepWiki, outside text inputs',
    selector: '[data-shortcut-help]',
  },
  {
    action: 'Find a heading',
    keys: '/',
    context: 'DeepWiki, outside text inputs',
    // A page of an earlier Wiki has no such field, so its list names no such key.
    selector: '#codebook-heading-query',
  },
  {
    action: 'Close keyboard shortcuts',
    keys: 'Esc',
    context: 'Keyboard shortcuts dialog',
  },
]
export const STUDY_SHORTCUTS: ShortcutHelpEntry[] = [
  {
    action: 'Keyboard shortcuts',
    keys: '?',
    context: 'Codebook, outside text inputs',
    selector: '[data-shortcut-help]',
  },
  {
    action: 'Close keyboard shortcuts',
    keys: 'Esc',
    context: 'Keyboard shortcuts dialog',
  },
  {
    action: 'Seek backward one second',
    keys: '← / ↓',
    context: 'Focused recording timeline',
    selector: BROWSER_PLAYHEAD_SELECTOR,
  },
  {
    action: 'Seek forward one second',
    keys: '→ / ↑',
    context: 'Focused recording timeline',
    selector: BROWSER_PLAYHEAD_SELECTOR,
  },
  {
    action: `Seek backward ${PLAYBACK_PAGE_STEP_MS / MILLISECONDS_PER_SECOND} seconds`,
    keys: 'Page Down',
    context: 'Focused recording timeline',
    selector: BROWSER_PLAYHEAD_SELECTOR,
  },
  {
    action: `Seek forward ${PLAYBACK_PAGE_STEP_MS / MILLISECONDS_PER_SECOND} seconds`,
    keys: 'Page Up',
    context: 'Focused recording timeline',
    selector: BROWSER_PLAYHEAD_SELECTOR,
  },
  {
    action: 'Seek recording start',
    keys: 'Home',
    context: 'Focused recording timeline',
    selector: BROWSER_PLAYHEAD_SELECTOR,
  },
  {
    action: 'Seek recording end',
    keys: 'End',
    context: 'Focused recording timeline',
    selector: BROWSER_PLAYHEAD_SELECTOR,
  },
  ...TEST_REPLAY_TIMELINE_SHORTCUTS,
  ...SERVER_REPLAY_TIMELINE_SHORTCUTS,
  ...SCRIPT_REPLAY_TIMELINE_SHORTCUTS,
  ...RUST_TEST_REPLAY_TIMELINE_SHORTCUTS,
  ...RUST_BIN_REPLAY_TIMELINE_SHORTCUTS,
  ...SWIFT_TEST_REPLAY_TIMELINE_SHORTCUTS,
  ...BASH_SCRIPT_REPLAY_TIMELINE_SHORTCUTS,
  ...EXTENSION_REPLAY_TIMELINE_SHORTCUTS,
  {
    action: 'Previous / next content tab',
    keys: '← / →',
    context: 'Focused content tabs',
    selector: '[role="tab"]',
  },
  {
    action: 'First / last content tab',
    keys: 'Home / End',
    context: 'Focused content tabs',
    selector: '[role="tab"]',
  },
]
const TIMELINE_FULL_WIDTH_PERCENT = 100
// What brings a recorded moment back while another tab is in front of the recorded application: the second sentence of the summary's line, and alone what a screen reader hears after the transport's status has said the label.
const APPLICATION_COVERED_ANNOUNCEMENT =
  'Bring the Recorded application tab to the front to show this moment again.'
/**
 * The words of a timeline coverage strip's accessible name and marks, shared by the browser transport and the test replay transport (the String catalog); the pane's client code imports nothing, so they arrive through {@link STUDY_UI_OPTIONS}.
 * The client words a name from them: `<n> <gap or gaps>: <times>; <n> <stop or stops>: <times>`.
 */
const TIMELINE_COVERAGE_TEXT = {
  /** The strip's accessible name when no coverage is known. */
  unknownName: 'Historical source and debugger coverage unknown',
  gapSingular: 'source/debugger history gap',
  gapPlural: 'source/debugger history gaps',
  stopSingular: 'recorded stop',
  stopPlural: 'recorded stops',
  /** The tooltip of a gap span, before its times. */
  gapTitle: 'Not recorded at this moment',
  /** The tooltip of a recorded stop tick, before its time. */
  stopTitle: 'Recorded source and debugger',
} as const
export const STUDY_UI_OPTIONS = {
  /** What stands behind the questions of an explanation that asks before it tells ({@link HeldExplanation}), and what the page says once it is open. */
  heldExplanation: {
    note: 'The explanation names recorded values, so it waits until you have answered.',
    show: 'Show the explanation',
    opened: 'The explanation is open below.',
    region: 'Explanation',
  },
  /** The disclosure that holds, at the end of a replay's Learning summary, what is not about that replay. */
  replayMore: 'More',
  /** The steps of an explanation in a replay's Learning summary: the list of their titles and the line in place of the selected step while there is none. */
  learningSteps: {
    all: 'All steps',
    note: 'Saved path · links inspect recorded stops. Source-derived and unknown steps do not establish execution.',
    none: 'No step of this explanation stands at this moment.',
    /** The tooltip of the selected step's link, whose words are the path of the file. */
    showSource: 'Show the recorded source',
  },
  /** The parts of a replay's Learning summary that come and go with each moment; each keeps the height it needed most, up to {@link STUDY_UI_OPTIONS.emptyRoom}. */
  momentRooms: ['moment-room', 'node-inspect-room'],
  /** How much of a replay's Learning summary may be kept empty so that nothing moves under the learner: a place whose content changes with the moment keeps at most the height of a step with about ten lines of text, and neither such a place nor the end of the page keeps more than half the pane, so there is always something to read. */
  emptyRoom: { maxPx: 360, maxOfPane: 0.5 },
  /** The outcomes of a study that tell of a failure or of missing evidence, which a replay says before its explanation. */
  failedOutcomes: ['partial', 'not-demonstrated'],
  /** Where the learner reads: the first text from a quarter down the pane, looked for in steps smaller than a line. */
  readingLine: { fraction: 0.25, stepPx: 8 },
  /** The states in which this window's run is over, whichever profile it has: the summary of a replay offers no control of such a run ({@link studyHtml}'s live strip). */
  overRunStates: ['completed', 'ended', 'failed', 'stopped'],
  /** A test replay's fixed words (the String catalog); the pane's client code imports nothing, so they arrive here. */
  testReplay: NODE_TEST_REPLAY_TEXT,
  /** The line of a test replay's stop that counts by its timing. */
  timingStop: NODE_TEST_TIMING_STOP_TEXT,
  /** A server replay's fixed words, with the same keys; the pane switches to them while a server replay is shown. */
  serverReplay: NODE_SERVER_REPLAY_TEXT,
  /** A script replay's fixed words, with the same keys; the pane switches to them while a script replay is shown. */
  scriptReplay: NODE_SCRIPT_REPLAY_TEXT,
  /** A Rust test replay's fixed words, with the same keys; the pane switches to them while a Rust test replay is shown. */
  rustTestReplay: RUST_TEST_REPLAY_TEXT,
  /** A Rust binary replay's fixed words, with the same keys; the pane switches to them while a Rust binary replay is shown. */
  rustBinReplay: RUST_BIN_REPLAY_TEXT,
  /** A Swift test replay's fixed words, with the same keys; the pane switches to them while a Swift test replay is shown. */
  swiftTestReplay: SWIFT_TEST_REPLAY_TEXT,
  /** A Bash script replay's fixed words, with the same keys; the pane switches to them while a Bash script replay is shown. */
  bashScriptReplay: BASH_SCRIPT_REPLAY_TEXT,
  /** An Extension replay's fixed words, with the same keys; the pane switches to them while an Extension replay is shown. */
  extensionReplay: NODE_EXTENSION_REPLAY_TEXT,
  /** The words of both transports' coverage strips. */
  coverage: TIMELINE_COVERAGE_TEXT,
  sequence: STUDY_SEQUENCE_LAYOUT,
  /** The words of a replay with server-render pauses (Cycle 0071, task 3a): the run-level note beside the playhead and the details that open from it. */
  pauses: {
    firstExecutionNote:
      'First execution not observed: Codebook loaded the page once before recording.',
    firstExecutionDetailsSummary: 'Details',
    firstExecutionDetails:
      'Codebook starts the app and loads the page once before it records, so code that runs only once (at module scope) or a result the server cached ran during that load and could not be paused. A stop in the render that follows is recorded; a stop in that first run is not.',
  },
  /** The selected moment's page request line (Cycle 0167): the label before a saved fact's sentence, and the sentence of a moment whose pause recorded none, which stands without the label. */
  pageRequests: {
    label: 'Page requests: ',
    notRecorded: PAGE_REQUESTS_NOT_RECORDED_SENTENCE,
  },
  /** Shown on a Learning summary terminal step whose `after` capture hash collided with a learner secret and had no frozen prior frame. */
  captureHashWithheld: CAPTURE_HASH_WITHHELD_TEXT,
  /** The replay's operation row (Cycle 0070): numbered marks above the playhead, Previous and Next operation, and the caption of a seek to a mark. */
  operations: {
    groupName: 'Operations',
    previous: 'Previous operation',
    next: 'Next operation',
    /** Marks closer than this many pixels stack vertically. */
    stackPx: OPERATION_MARK_STACK_PX,
    /** The height of one stacked line of marks. */
    lineHeightPx: OPERATION_MARK_STACK_PX + 4,
    /** Below this webview width the failed mark's word hides, so its place counts the number and symbol only. */
    labelsMinWidthPx: OPERATION_MARK_LABELS_MIN_WIDTH_PX,
    /** What the cross or question mark of a mark not done adds to its width. */
    symbolWidthPx: 12,
    /** What the word "failed" adds to a failed mark's width while labels show. */
    labelWidthPx: 52,
    /** The replay still presents a sought operation's moment while its presented position lies less than this many milliseconds from it. */
    momentToleranceMs: OPERATION_MOMENT_TOLERANCE_MS,
    stateWords: {
      done: 'done',
      failed: 'failed',
      pending: 'not finished',
      unseen: 'sent, declared effect not seen',
    },
    notSent: 'not sent',
    /** The announcement of a move; `{n}` is the operation number. */
    moved: 'Moved to operation {n}',
    /** The announcement of a mark whose operation was never sent, so there is no moment to move to. */
    notMoved: 'Operation {n} was not sent, so there is no moment to show',
  },
  /** The words of the per-step understanding check, the same in a browser replay and in every Node family. `{n}` and `{m}` are counts; the times are appended in the learner's locale. */
  stepUnderstanding: {
    stepHeading: 'Step',
    label: 'I understand this step',
    marked: 'Marked understood · ',
    review: 'Review: you marked an earlier version of this step understood · ',
    saving: 'Saving…',
    unreadable: 'Understanding for this replay could not be read.',
    progress: 'Steps understood: {n} of {m}',
  },
  maxStickyFraction: 0.35,
  compactReaderMaxWidthPx: STUDY_COMPACT_READER_MAX_WIDTH_PX,
  secondMs: MILLISECONDS_PER_SECOND,
  pageStepMs: PLAYBACK_PAGE_STEP_MS,
  timelineFullWidthPercent: TIMELINE_FULL_WIDTH_PERCENT,
  readingAnchors: PRESENTATION_READING_ANCHORS,
  readingDetails: PRESENTATION_READING_DETAILS,
  readingVisited: PRESENTATION_READING_VISITED,
  focusIds: PRESENTATION_FOCUS_IDS,
  focusActions: PRESENTATION_FOCUS_ACTIONS,
  presentations: PRESENTATION_MODE_IDS.map((mode) => ({
    mode,
    title: STUDY_PRESENTATIONS[mode].title,
    description: STUDY_PRESENTATIONS[mode].description,
  })),
  studyRemovalRefusals: STUDY_REMOVAL_REFUSALS,
  // Stand where the reasons above stand in a window with a Trash: a window without one deletes nothing and lists the chosen study's files under "Remove by hand".
  studyRemovalRefusalsWithoutTrash: STUDY_REMOVAL_REFUSALS_WITHOUT_TRASH,
  // Why a non-browser replay whose run is still recording cannot be removed, in the words of a window with a Trash and of one without.
  nodeReplayRecordingRefusals: {
    'node-test': {
      withTrash: nodeReplayRecordingRefusal('node-test', false),
      withoutTrash: nodeReplayRecordingRefusal('node-test', true),
    },
    'node-server': {
      withTrash: nodeReplayRecordingRefusal('node-server', false),
      withoutTrash: nodeReplayRecordingRefusal('node-server', true),
    },
    'chrome-extension': {
      withTrash: nodeReplayRecordingRefusal('chrome-extension', false),
      withoutTrash: nodeReplayRecordingRefusal('chrome-extension', true),
    },
    'node-script': {
      withTrash: nodeReplayRecordingRefusal('node-script', false),
      withoutTrash: nodeReplayRecordingRefusal('node-script', true),
    },
    'rust-test': {
      withTrash: nodeReplayRecordingRefusal('rust-test', false),
      withoutTrash: nodeReplayRecordingRefusal('rust-test', true),
    },
    'rust-bin': {
      withTrash: nodeReplayRecordingRefusal('rust-bin', false),
      withoutTrash: nodeReplayRecordingRefusal('rust-bin', true),
    },
    'swift-test': {
      withTrash: nodeReplayRecordingRefusal('swift-test', false),
      withoutTrash: nodeReplayRecordingRefusal('swift-test', true),
    },
    'bash-script': {
      withTrash: nodeReplayRecordingRefusal('bash-script', false),
      withoutTrash: nodeReplayRecordingRefusal('bash-script', true),
    },
  },
  // The note under the Saved studies list for a chosen entry that cannot be opened, and for one whose catalog checkpoint can be repaired: each says what is wrong and what the learner can still do in a window with a Trash and in one without.
  studyNotes: {
    unopenable: {
      withTrash: 'This saved study cannot be opened. It can still be deleted.',
      withoutTrash:
        'This saved study cannot be opened. This window has no Trash, so it can only be removed by hand.',
    },
    repairable: {
      withTrash:
        "This saved study's catalog checkpoint is missing or out of date. Repair it, or delete the study.",
      withoutTrash:
        "This saved study's catalog checkpoint is missing or out of date. Repair it, or remove its files by hand.",
    },
  },
  // What the "Remove by hand" disclosure says inside: while the host is asked for the chosen study's files, above the files it listed, when it listed none, and under Copy paths when the clipboard took nothing.
  studyFiles: {
    listing: "Listing this study's files…",
    listed: STUDY_REMOVAL_WITHOUT_TRASH_MESSAGE,
    noneLeft:
      'No file of this study is left. Press Retry storage / refresh to update the list.',
    copyFailed:
      'Could not copy the paths. Select them in the list above and copy them by hand.',
  },
  // The disclosure of the folders deleted replays left on disk: its summary, which the pane ends with their number, and the sentence above the list. True for a folder the Trash refused, one an editor exit left behind and one the learner put back from the Trash.
  removedReplays: {
    summary: 'Deleted replays still on disk',
    note: 'These replays left Saved studies and take no place there, but their folders are still on disk. Codebook does not delete them: remove a folder by hand, then press Retry storage / refresh.',
  },
  // The name that makes the replay transport's section a landmark. The pane gives it only while it shows the transport: the section stays rendered and empty otherwise, and an unnamed section is no landmark.
  replayTransportLabel: 'Recorded playback',
  // The 5A button of the transport's status row (Cycle 0051, DS-E): its visible label is the name PRODUCT_GOAL.md gives it, and its accessible name and tooltip say what pressing it does, containing the label (WCAG 2.5.3).
  learningSummaryButton: 'Learning summary',
  showLearningSummary: 'Show learning summary',
  // The shared slider's tooltip while it shows a test replay, in the format of the recording timeline's tooltip, so the tooltip, the shortcut list and the keys agree (D035).
  testReplayTimelineTitle: TEST_REPLAY_TIMELINE_SHORTCUTS.map(
    (entry) => `${entry.action} — ${entry.keys} (${entry.context})`,
  ).join('; '),
  // The same tooltip while the slider shows a server replay: its own name for the context, never `test`.
  serverReplayTimelineTitle: SERVER_REPLAY_TIMELINE_SHORTCUTS.map(
    (entry) => `${entry.action} — ${entry.keys} (${entry.context})`,
  ).join('; '),
  // The same tooltip while the slider shows a script replay: its own name for the context.
  scriptReplayTimelineTitle: SCRIPT_REPLAY_TIMELINE_SHORTCUTS.map(
    (entry) => `${entry.action} — ${entry.keys} (${entry.context})`,
  ).join('; '),
  // The same tooltip while the slider shows a Rust test replay: its own name for the context.
  rustTestReplayTimelineTitle: RUST_TEST_REPLAY_TIMELINE_SHORTCUTS.map(
    (entry) => `${entry.action} — ${entry.keys} (${entry.context})`,
  ).join('; '),
  // The same tooltip while the slider shows a Rust binary replay: its own name for the context.
  rustBinReplayTimelineTitle: RUST_BIN_REPLAY_TIMELINE_SHORTCUTS.map(
    (entry) => `${entry.action} — ${entry.keys} (${entry.context})`,
  ).join('; '),
  // The same tooltip while the slider shows a Swift test replay: its own name for the context.
  swiftTestReplayTimelineTitle: SWIFT_TEST_REPLAY_TIMELINE_SHORTCUTS.map(
    (entry) => `${entry.action} — ${entry.keys} (${entry.context})`,
  ).join('; '),
  // The same tooltip while the slider shows a Bash script replay: its own name for the context.
  bashScriptReplayTimelineTitle: BASH_SCRIPT_REPLAY_TIMELINE_SHORTCUTS.map(
    (entry) => `${entry.action} — ${entry.keys} (${entry.context})`,
  ).join('; '),
  // The same tooltip while the slider shows an Extension replay: its own name for the context.
  extensionReplayTimelineTitle: EXTENSION_REPLAY_TIMELINE_SHORTCUTS.map(
    (entry) => `${entry.action} — ${entry.keys} (${entry.context})`,
  ).join('; '),
  // The shared slider's keyboard shortcuts while it shows a test replay, for its `aria-keyshortcuts`.
  testReplayTimelineKeys:
    'ArrowLeft ArrowRight ArrowUp ArrowDown PageUp PageDown Home End',
  playbackFailureRecovery:
    'Reload the saved recording to try again. If it still fails, ask your agent for a new recording.',
  nativeValuesHint: `Recorded values for this moment are not loaded yet. Show Variables opens Run and Debug and expands them; if the first scope stays closed, expand it. If Call Stack lists several sessions, select “${REPLAY_DEBUG_SESSION_NAME}” first.`,
  // While another tab is in front of the recorded application: Run and Debug's own label in the transport's status, the summary's sentence with what brings the moment back, and that remedy alone for the transport's second status region, so a screen reader hears the label once.
  applicationCovered: {
    label: REPLAY_COVERED_LABEL,
    remedy: `${REPLAY_COVERED_LABEL}. ${APPLICATION_COVERED_ANNOUNCEMENT}`,
    announcement: APPLICATION_COVERED_ANNOUNCEMENT,
  },
  // How long after the window's focus event a press still counts as the press the learner returned to the pane with.
  returnPressWindowMs: PANE_RETURN_PRESS_WINDOW_MS,
  // Where the keyboard focus goes when a Show Variables button leaves while it holds the focus: Play, else the first of these that is shown and enabled.
  replayTransportFocus: [
    '#playback-toggle',
    '[data-playback="start"]',
    '#previous-moment',
    '#next-moment',
    '#playhead',
    // A test replay's event steps, shown for that family only.
    '#previous-event',
    '#next-event',
  ],
  // Where a lost focus goes in a replay's Learning summary when no disclosure around the control that left is shown (DS-E): a test replay's step heading, which is focusable by script only, else the list of all steps that stands beside the selected step, else the summary's title heading, else the line at the top of the selected step's place.
  summaryFocusFallback: [
    '#node-history-step-heading',
    '#learning-steps-summary',
    '#node-learning-steps-summary',
    '#title',
    '#learning-step-none',
    '#node-history-position',
  ],
}
export const STUDY_STYLES = `
.shortcut-dialog{width:min(640px,90vw);max-height:85vh;overflow:auto;background:var(--vscode-editor-background,#181818);color:var(--vscode-foreground,#ddd);border:1px solid var(--vscode-panel-border,#777);border-radius:8px;padding:20px}.shortcut-dialog::backdrop{background:rgb(0 0 0 / .5)}.shortcut-dialog input{display:block;width:100%;padding:10px;margin:16px 0;background:var(--vscode-input-background,#333);color:var(--vscode-input-foreground,#fff);border:1px solid var(--vscode-input-border,#777)}.shortcut-row{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:12px 0;border-bottom:1px solid var(--vscode-panel-border,#444)}.shortcut-list section{padding:12px 0;border:0}.shortcut-list h3{font-size:13px;color:var(--vscode-descriptionForeground,#aaa);margin:0 0 8px}kbd{font:inherit;white-space:nowrap;border:1px solid var(--vscode-panel-border,#777);border-radius:4px;padding:2px 6px}.shortcut-tooltip{position:fixed;z-index:10;left:16px;right:16px;bottom:12px;max-height:40vh;overflow:auto;padding:8px 12px;background:var(--vscode-editorHoverWidget-background,#333);color:var(--vscode-editorHoverWidget-foreground,#fff);border:1px solid var(--vscode-editorHoverWidget-border,#777);pointer-events:none}

/* The presentation status stands under the "Study view and pane controls" disclosure, not inside it: a closed disclosure renders nothing of what it holds, and a status region must exist before its first text. */
.presentation-header{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:8px 12px;padding-bottom:12px;border-bottom:1px solid var(--vscode-panel-border,#444)}#reader-options{margin-bottom:8px}#reader-options>summary{font-weight:600}.study-read-tools{grid-column:1/-1}.presentation-header h1{grid-column:1/-1;margin:0}.presentation-header label{margin:0;align-items:center;min-width:0}.presentation-header select{width:100%;min-width:0}.presentation-status{margin:0 0 8px}.presentation-tools{gap:8px}.mode-caption{margin:4px 0 8px}#presentation-options{min-width:0}#presentation-options>summary{white-space:nowrap}#presentation-options[open]{grid-column:1/-1;grid-row:4}.visually-hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}#evidence-details{margin:12px 0}@media(min-width:760px){.presentation-header{grid-template-columns:minmax(12ch,1fr) minmax(220px,auto) auto;align-items:center}.presentation-header h1{grid-column:auto}#presentation-options[open]{grid-row:3}}body[data-presentation=living-book] #selected{max-width:72ch;margin-inline:auto}body[data-presentation=living-book] #overview-text{font-size:18px;line-height:1.6}body[data-presentation=guided-walkthrough] #flow{gap:8px}body[data-presentation=guided-walkthrough] #flow button{padding:8px 12px;border:1px solid var(--vscode-panel-border,#444)}@media(min-width:760px){body[data-presentation=guided-walkthrough] #live-content{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:24px}}#study-controls{margin:12px 0}#study-controls>summary{font-weight:600}
#playhead{width:100%;min-height:44px;accent-color:var(--vscode-focusBorder,#007fd4)}#recording-transport{padding:12px 0}#playback-position{font-variant-numeric:tabular-nums}#playback-position .playback-presented{display:inline-block;text-align:end}button,select,summary{min-height:44px}summary{cursor:pointer;padding:10px 0}summary:focus-visible,#interpretations:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4)}details[open]{padding-bottom:12px}@media(max-width:${STUDY_COMPACT_READER_MAX_WIDTH_PX}px){body[data-content-tab=live] .live-strip{position:static}body[data-content-tab=live] #interpretations{max-height:30vh;overflow:auto;overscroll-behavior:contain}}
/* A status region stays rendered while it is empty and takes no room, so its first text changes a region assistive technology already knows; only lines that are no status region leave the page while empty. */
.error:empty:not([role=status]){display:none}[role=status]:empty{margin:0;padding:0;border:0}/* The selected-observation text keeps its line break: the page request line stands under the line that names the moment. */#observation{border:0;padding:0;margin:8px 0 12px;color:var(--vscode-descriptionForeground,#aaa);white-space:pre-line}@media(min-width:900px){.live-strip{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:4px 12px}.live-strip>.row{justify-content:flex-end}.live-strip>#deadline{grid-column:1/-1}}
:root{color-scheme:light dark;font-family:var(--vscode-font-family,system-ui);color:var(--vscode-foreground,#d4d4d4);background:var(--vscode-editor-background,#181818);font-size:16px;line-height:1.5;scroll-padding-top:calc(var(--codebook-sticky-height,0px) + ${STUDY_FOCUS_MARGIN_PX}px);scroll-padding-bottom:calc(var(--playback-height,0px) + ${STUDY_FOCUS_MARGIN_PX}px)}
#save-state{display:block;margin-top:4px}#flow{display:flex;flex-wrap:wrap;gap:8px 16px}.live-strip.flowing{position:static}[role=tablist]{flex-wrap:wrap}[role=tab]{overflow-wrap:normal}
/* The host styles body directly; inherit the reading scale explicitly. */
/* Titles keep twelve characters per line: body wraps anywhere, and a pane squeezed during arrangement would show them one character per line. */
*{box-sizing:border-box}body{margin:0;padding:16px;overflow-wrap:anywhere;font-size:inherit;line-height:inherit}h1{font-size:20px;line-height:1.25;margin:16px 0 8px;min-width:12ch}h2{font-size:16px;margin:0 0 12px}p{margin:8px 0 16px}button,input,select{font:inherit}button{cursor:pointer;padding:6px 10px;border:1px solid var(--vscode-button-border,var(--vscode-contrastBorder,transparent));border-radius:4px;background:var(--vscode-button-secondaryBackground,#333);color:var(--vscode-button-secondaryForeground,#eee)}button.primary{background:var(--vscode-button-background,#0e639c);color:var(--vscode-button-foreground,#fff)}button:hover:not(:disabled):not([aria-disabled=true]){filter:brightness(1.12)}button:disabled,button[aria-disabled=true]{opacity:.6;cursor:default}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4);outline-offset:2px}.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.muted{color:var(--vscode-descriptionForeground,#aaa)}.status{border:1px solid var(--vscode-contrastBorder,var(--vscode-panel-border,#555));padding:8px 12px;margin:12px 0}.error{color:var(--vscode-editorError-foreground,var(--vscode-foreground,#d4d4d4));white-space:pre-wrap}section{padding:20px 0;border-bottom:1px solid var(--vscode-panel-border,#444)}[role=tablist]{display:flex;gap:8px;border-bottom:1px solid var(--vscode-panel-border,#444);padding-bottom:12px}[role=tab][aria-selected=true]{border-bottom:3px solid var(--vscode-focusBorder,#007fd4)}.link{background:none;border:0;color:var(--vscode-textLink-foreground,#4daafc);text-decoration:underline;padding:4px 0}.link.visited{color:var(--vscode-textLink-activeForeground,#9b8cdd)}label{display:flex;align-items:flex-start;gap:12px;margin:12px 0}input[type=checkbox]{width:20px;height:20px;accent-color:var(--vscode-focusBorder,#007fd4)}.interpretation{white-space:pre-wrap}img{display:block;max-width:100%;height:auto;border:1px solid var(--vscode-panel-border,#444)}.moments{display:flex;gap:8px;flex-wrap:wrap}.moments button[aria-current=true]{outline:2px solid var(--vscode-focusBorder,#007fd4)}.live-strip{position:sticky;top:0;z-index:1;padding:12px;background:var(--vscode-editor-background,#181818);border-bottom:1px solid var(--vscode-panel-border,#444)}body.moments-only{padding:8px 16px}body.moments-only .live-strip{position:static;padding:0 0 8px}body.moments-only section{padding:8px 0}select{max-width:100%;padding:6px;background:var(--vscode-dropdown-background,#333);color:var(--vscode-dropdown-foreground,#eee);border:1px solid var(--vscode-dropdown-border,#666)}[hidden]{display:none!important}@media(max-width:360px){body{padding:12px}.row{gap:8px}}body.vscode-high-contrast button,body.vscode-high-contrast-light button{border-color:var(--vscode-contrastBorder)}
.learning-header{margin-bottom:12px}.learning-header p{margin:0}.learning-header h1{margin:4px 0 8px}
/* During a replay the bottom panel shows the transport alone. The live strip and the recording's save state are left out there by their own emptiness, not by this rule: both are status regions, which stay rendered so that their text, written when the replay is left, changes a region that exists. */
body.moments-only[data-replay=true] .learning-header,body.moments-only[data-replay=true] #study-library-line,body.moments-only[data-replay=true] #observed-moments,body.moments-only[data-replay=true] #saved-studies,body.moments-only[data-replay=true] [data-action="open-article"],body.moments-only[data-replay=true] [data-action="return-wiki"],body.moments-only[data-replay=true] #evidence-details{display:none}
/* A browser recording has no use for the empty place of a test replay, nor has the bottom panel during any replay: its controls leave while its status regions remain rendered. */
body #node-history.left-out,.left-out #node-step-place{padding:0;margin:0;border:0}#node-history.left-out>:not([role=status],.step-place,.kept-room),.left-out :is(.step-place,.kept-room)>div>:not([role=status]){display:none}
body[data-replay=true]{padding-bottom:calc(var(--playback-height,150px) + 20px)}
body[data-replay=true] #recording-transport{position:fixed;z-index:3;bottom:0;left:0;right:0;margin:0;padding:10px 16px;border-top:1px solid var(--vscode-panel-border,#444);background:var(--vscode-editor-background,#181818);max-height:60vh;overflow:auto}
/* While the recovery details are open the summary above keeps at least 60% of the pane; the closed footer may grow to 60vh, so the values hint never makes it scroll. The bottom panel's transport is not bounded. */
body[data-replay=true]:not(.moments-only) #recording-transport:has(#playback-options[open]){max-height:40vh}
body.moments-only[data-replay=true] #study-content{display:flex;flex-direction:column}
body.moments-only[data-replay=true] #recording-transport{order:-1;position:sticky;top:0;max-height:none;overflow:visible;padding:0;border-top:0}
/* The bottom panel is wide and short: the values hint and its button share one row there, so the button, 44 px high like the status row above it, stays inside a panel 180 px high. Every other part of the transport keeps a row of its own. */
body.moments-only #recording-transport{display:flex;flex-wrap:wrap;align-items:center}body.moments-only #recording-transport>*{flex:0 0 100%;min-width:0}body.moments-only #recording-transport>#playback-hint{flex:1 1 60%}body.moments-only #recording-transport>#playback-show-variables{flex:none;margin-left:12px}
.playback-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.playback-row button{min-height:32px;padding:4px 8px}.playback-row #playhead{flex:1;min-width:80px;width:auto;min-height:32px}.playback-row #playback-position{font-size:12px;white-space:nowrap}#playback-show-variables{margin:6px 0}
.timeline-track{position:relative;flex:1;min-width:100px;display:flex;flex-direction:column;align-items:stretch}.timeline-track #playhead{width:100%;flex:none}.timeline-track #history-coverage,.timeline-track .history-coverage{position:relative;height:6px;margin:0 8px;overflow:hidden;background:var(--vscode-panel-border,#555)}.timeline-track .history-gap{position:absolute;top:0;bottom:0;background:repeating-linear-gradient(135deg,var(--vscode-editorWarning-foreground,#d7ba7d) 0 3px,transparent 3px 6px)}.timeline-track .history-stop{position:absolute;top:0;bottom:0;width:3px;background:var(--vscode-focusBorder,#007fd4)}#history-coverage-label,.history-coverage-label{font-size:11px;line-height:1.2}
.playback-status-row{display:flex;justify-content:space-between;gap:12px;align-items:start;font-size:12px}.playback-status-row summary{padding:13px 0}.playback-status-row>#recording-status{margin-top:13px}body.moments-only .playback-status-row{flex-wrap:wrap;row-gap:0}body.moments-only #application-covered-remedy{order:1;flex-basis:100%}.playback-status-row p{margin:8px 0}#playback-pending:empty,#playback-reason:empty{display:none}#playback-hint:empty,#node-history-hint:empty{margin:0}#playback-pending,#playback-reason,#playback-hint,#node-history-hint{margin:6px 0 0;font-size:12px}
/* The live strip and the replay transport stay in the page while this pane does not show them, so the status regions inside exist before their first text. Each shows nothing and takes no room exactly while its own status is empty: #runtime for the strip, #recording-status for the transport. */
.live-strip:has(>#runtime:empty),#recording-transport:has(#recording-status:empty){padding:0;border:0}.live-strip:has(>#runtime:empty)>:not(#runtime),#recording-transport:has(#recording-status:empty)>:not(.playback-status-row,[role=status]),#recording-transport:has(#recording-status:empty) #playback-options,#recording-transport:has(#recording-status:empty) #show-learning-summary{display:none}.playback-status-row>#recording-status:empty{margin:0}

#saved-studies select{width:100%}#delete-study-row,#study-unopenable,#study-newer,#study-repairable,#delete-study-reason,#delete-study-status,#study-files,#removed-replays{margin:8px 0 0}#delete-study-reason:empty{display:none}#delete-study-status:empty{margin:0}#study-files-list,#removed-replays-list{margin:0 0 8px;padding-left:20px}#study-files-note{margin:0 0 8px}#copy-study-files-status{margin:8px 0 0}#copy-study-files-status:empty{margin:0}
#learning-summary,.step-text{white-space:pre-wrap}.sequence-diagram{overflow:auto;max-height:${SEQUENCE_DIAGRAM_MAX_HEIGHT_PX}px;margin:16px 0}.sequence-diagram svg{display:block;max-width:none;font-size:${STUDY_SEQUENCE_LAYOUT.fontSizePx}px}/* A label can cross a lifeline: the page's colour around its letters keeps it readable there. */.sequence-diagram text{fill:var(--vscode-foreground,#ddd);paint-order:stroke;stroke:var(--vscode-editor-background,#181818);stroke-width:4px;stroke-linejoin:round}.sequence-lifeline{stroke:var(--vscode-descriptionForeground,#aaa);stroke-dasharray:4 4}.sequence-arrow{fill:none;stroke:var(--vscode-textLink-foreground,#4daafc);stroke-width:2}.sequence-arrow.source-derived{stroke-dasharray:6 4}.sequence-arrow.unknown{stroke-dasharray:2 5;stroke:var(--vscode-descriptionForeground,#aaa)}
/* The selected step and the titles of all steps, in either family's summary. The evidence word is outlined as its arrow is drawn: whole, dashed or dotted. The selected title is marked by a bar and an underline, not by colour alone, and by nothing that changes its width: a title that wrapped anew would move the ones below it. */
.step-heading{font-size:16px;line-height:1.3;margin:8px 0 4px}.step-text{margin:4px 0}.step-evidence{display:inline-block;padding:0 5px;border:1px solid var(--vscode-descriptionForeground,#aaa);border-radius:3px;color:var(--vscode-descriptionForeground,#aaa);font-size:11px;font-weight:400;line-height:16px;white-space:nowrap}.step-evidence[data-evidence=source-derived]{border-style:dashed}.step-evidence[data-evidence=unknown]{border-style:dotted}.step-evidence:empty{display:none}.step-links{display:flex;flex-wrap:wrap;gap:0 16px}.step-links button{min-height:32px;text-align:left}.step-place{position:relative}body[data-replay=true] .step-place{margin:16px 0 0}body[data-replay=true] :is(#moment-room,#node-inspect-room)>div{display:flow-root}.step-place label{margin:4px 0}.step-place .muted{margin:4px 0}.step-ruler{position:absolute;inset:0 0 auto;height:0;overflow:hidden;visibility:hidden}
.all-steps{margin:8px 0 0}.all-steps>summary{font-weight:600}.step-list{list-style:none;margin:0 0 8px;padding:0}.step-list .step-title{display:block;width:100%;min-height:32px;padding:6px 8px;border:0;border-radius:0;background:none;text-align:left}.step-list button.step-title{color:var(--vscode-textLink-foreground,#4daafc)}.step-list summary.step-title{display:list-item;list-style-position:inside}.step-list .step-title:focus-visible{outline-offset:-2px}.step-list [aria-current=true]>span{text-decoration:underline}.step-list [aria-current=true]{box-shadow:inset 3px 0 0 var(--vscode-focusBorder,#007fd4)}.step-list details>:not(summary){margin:4px 8px}.step-list .same-moment{display:block;padding:0 8px 4px}.step-list .same-moment[hidden]{display:block!important;visibility:hidden}.step-list .step-told{margin:0 0 4px;padding:0 8px 4px;box-shadow:inset 3px 0 0 var(--vscode-panel-border,#444)}
/* Each event card's text wraps inside the reader, and scrolls there if a line still cannot, instead of widening the page (Cycle 0044, 0031-W1 and 0038-W). */
.node-history-event pre{white-space:pre-wrap;overflow-wrap:anywhere;max-width:100%;overflow:auto}
/* A test replay's transport stays in view while its summary and steps scroll under it (DS16); Previous stop and Next stop lead it (DS12). */
#node-history-moment p{margin:4px 0}#node-history-explanation:empty,#node-history-not-recorded:empty,#node-history-unverified:empty,#node-history-capture-reason:empty,#node-history-timeout-note:empty,#node-history-library:empty{display:none}#study-library-line:empty{display:none}.same-moment{color:var(--vscode-descriptionForeground,#aaa);font-size:12px}
#node-history-moment>p:empty{margin:0;padding:0;border:0}
#node-learning-title{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}#node-learning-title:focus{display:block;overflow:visible}#node-learning-title:focus-visible,#test-output-test:focus-visible,#test-output-request-line:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4);outline-offset:2px}
/* A test replay's Learning summary (Cycle 0051, DS-B, DS-E): long texts clamped to three lines with Show more, a capped diagram, the moment's step heading, the drawing's step mark (not color alone) and the summary's focusable headings. */
.clamp{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}.clamped-text>p{margin:4px 0}.clamped-text>.show-more{min-height:24px;padding:0;margin:0 0 8px}.sequence-diagram text.current-step{fill:var(--vscode-textLink-foreground,#4daafc);font-weight:600;text-decoration:underline}.sequence-arrow.current-step{stroke-width:3}[data-focus-fallback]:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4);outline-offset:2px}body[data-replay=true] #node-history-heading{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
/* An explanation that asks first (Cycle 0213): the questions stand in front, and what names a recorded value waits behind one control. */
:is(#learning-bets,#node-learning-bets):not(:empty)~:is(#learning-explanation,#node-learning-explanation){margin:20px 0 0;padding:12px 0 0;border-top:1px solid var(--vscode-panel-border,#444)}.held-explanation{display:none;margin:20px 0 0;padding:12px 0 0;border-top:1px solid var(--vscode-panel-border,#444)}.held-explanation p{margin:0 0 8px}body[data-explanation-held=browser] #learning-material .held-explanation,body[data-explanation-held=history] #node-history-material .held-explanation{display:block}
body[data-explanation-held=browser] :is(#learning-explanation,#interpretation-section,#later-annotations),body[data-explanation-held=history] :is(#node-learning-explanation,#node-learning-steps-details,#node-history-step-heading,#node-history-step-evidence,#node-history-explanation,#node-step,#node-history-events-details){display:none}body[data-explanation-held=history] #node-step-place{min-height:0!important}
/* A test replay's summary leads with its own content (DS-B): the learning title has no section padding of its own, and the moment's locator stands beside its evidence word. In either family's summary the keyboard help is the small ? in the title's row, as in region 2 of the approved image; its accessible name and its tooltip say what it is. */
#node-history-learning{padding:0;border:0}body[data-replay-family=test] #node-history{padding-top:0}#node-learning-title{margin-top:0}body[data-replay=true] .learning-header{display:flex;flex-wrap:wrap;align-items:start;gap:0 8px}body[data-replay=true] #reader-kind{flex-basis:100%}body[data-replay=true] .learning-header h1{flex:1}body[data-replay=true] .learning-header [data-shortcut-help]{flex:none;min-width:24px;min-height:24px;padding:0 6px}body[data-replay=true] .shortcut-help-label{display:none}body[data-replay=true] #node-history-position:not(:empty){display:inline-block;margin:0 0 0 8px;border:0;padding:0;color:var(--vscode-descriptionForeground,#aaa);font-size:12px}body[data-replay=true] .step-evidence:empty+#node-history-position{margin-left:0}#replay-more{border-top:1px solid var(--vscode-panel-border,#444)}#replay-more>summary{font-weight:600}
/* The shared transport's event group wraps as one: it takes its own line before the slider shrinks below its minimum width (DS-C); the 5A button ends the status row, apart from the move controls. */
.playback-events{display:inline-flex;gap:6px;flex:none}
.first-execution-note{margin:2px 8px;font-size:.9em;display:flex;flex-wrap:wrap;gap:4px 8px;align-items:baseline}.first-execution-note details{display:inline}.first-execution-note summary{cursor:pointer;display:inline}.moments button.pause-moment{display:flex;flex-wrap:wrap;align-items:baseline;min-width:0;max-width:100%;overflow:hidden;white-space:nowrap;text-align:left}.pause-moment .pause-state,.pause-moment .pause-attribution,.pause-moment .pause-declared,.pause-moment .pause-time{flex:none}.pause-moment .pause-kind{flex:0 100 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}.pause-moment .pause-path{display:flex;flex:0 1000 auto;min-width:6em;max-width:100%;overflow:hidden}.pause-moment .pause-path-head{flex:0 1000 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}.pause-moment .pause-path-tail{flex:0 100 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}.pause-moment .pause-attribution{font-weight:600}
/* The replay's operation row (Cycle 0070): numbered marks directly above the playhead, apart from the history-coverage strip. A done mark is filled, a failed one carries a cross and its word, a pending one is outlined with a question mark: shape and text, never colour alone. Marks closer than ${OPERATION_MARK_STACK_PX} px stack on further lines. */
.timeline-track .operation-row{position:relative;margin:0 8px 2px}.operation-row .operation-mark{position:absolute;transform:translateX(-50%);min-height:${OPERATION_MARK_STACK_PX}px;min-width:${OPERATION_MARK_STACK_PX}px;padding:0 6px;font-size:12px;line-height:1;white-space:nowrap;border:1px solid var(--vscode-button-background,#0e639c);border-radius:12px;background:transparent;color:var(--vscode-foreground,#ddd)}.operation-row .operation-mark[data-state=done]{background:var(--vscode-button-background,#0e639c);color:var(--vscode-button-foreground,#fff)}.operation-row .operation-mark[data-state=pending]{border-style:dashed}.operation-row .operation-mark[aria-current=true]{outline:2px solid var(--vscode-focusBorder,#007fd4);outline-offset:1px}.operation-row .operation-mark:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4);outline-offset:2px}#operation-caption{margin:4px 0 0;font-size:12px}#operation-caption[hidden]{display:none}
@media(max-width:${OPERATION_MARK_LABELS_MIN_WIDTH_PX - 1}px){.operation-row .operation-mark-label{display:none}}.playback-status-row #show-learning-summary{flex:none;margin-left:auto;min-height:32px;padding:4px 8px}
/* A test replay's Application pane: the header and footer stay pinned and the output region is the only scroller (DS4); a standard-error line starts with a mark in the terminal's red, and the mark, never the color alone, says so. */
body.test-output{height:100vh;padding:0;overflow:hidden}body.test-output main{display:flex;flex-direction:column;height:100%;min-height:0;padding:12px 16px}#test-output-test,#test-output-request-line{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}#test-output-test:focus,#test-output-request-line:focus{display:block;overflow:visible}.server-region{flex:none;margin:4px 0;padding:8px 0}#test-output-request-claim{max-height:20vh;overflow:auto;overflow-wrap:anywhere}#test-output-request-claim:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4)}#test-output-response-body{max-height:30vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;margin:4px 0;padding:8px;border:1px solid var(--vscode-panel-border,#444)}#test-output-response-body:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4)}#test-output-response-state{overflow-wrap:anywhere}#test-output{flex:1;min-height:0;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0;padding:8px;border:1px solid var(--vscode-panel-border,#444)}#test-output:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4)}.stderr-mark{color:var(--vscode-terminal-ansiRed,#f14c4c)}#test-output-jump{align-self:flex-start}body.test-output p{margin:4px 0}
/* A Learning summary in a narrow side bar keeps a long title to two lines and its sequence in view; the full title stays in its tooltip, and a title the clamp cuts is a tab stop that is shown whole while it has the keyboard focus. A wider summary shows the title whole. */
#title:focus-visible,#learning-title:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4);outline-offset:2px}
/* Compact replay keeps its empty header spacing; a disclosed layout notice uses the shared gap. */
@media(max-width:420px){#learning-title{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}#learning-title:focus,body[data-replay=true] .learning-header h1:focus{display:block;overflow:visible}body[data-replay=true]{padding-top:8px;padding-left:12px;padding-right:12px}body[data-replay=true] .learning-header{margin-bottom:4px}body[data-replay=true] #reader-kind{display:none}body[data-replay=true] .learning-header h1{font-size:16px;margin:0 0 4px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}body[data-replay=true] #presentation-status:not(:empty){margin-top:8px}body[data-replay=true] #reader-options>summary{font-size:13px}body[data-replay=true] #learning-material h2{margin:0 0 4px}/* A figure keeps the places of its own lines. */body[data-replay=true] #learning-material p:not(.replay-figure *){margin:4px 0 8px}body[data-replay=true] :is(#learning-material,#node-history) p.muted{font-size:12px;line-height:1.35}}
`

/**
 * The Application pane's layout of an Extension replay's recorded frame, added to {@link STUDY_STYLES} for that profile only.
 * Why: the pane's body never scrolls and a short pane (about 255 px in a side bar) must leave the image the height, so the header is one line (time and surface side by side, the surface cut with an ellipsis and whole in its tooltip), the caption is one line, the footer sentence shows only in a pane taller than 360 px, and the figure takes the height left while the image shrinks into it (contain, no stretch); the pane's script sets the image's recorded size, which this never upscales.
 * Used by {@link testOutputHtml}.
 */
export const EXTENSION_FRAME_STYLES =
  '.extension-frame{flex:1 1 auto;min-height:0;min-width:0;margin:4px 0;display:flex;flex-direction:column;align-items:flex-start;overflow:hidden}.extension-frame img{flex:0 1 auto;min-height:0;max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;object-position:left top}.extension-frame figcaption{flex:none;max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}body.test-output main{padding:6px 12px}body.test-output p{margin:2px 0}body.test-output .status{padding:2px 8px;margin:2px 0}.test-output-header{flex:none;display:flex;align-items:baseline;gap:4px 12px;min-width:0}.test-output-header>#test-output-time{flex:none;white-space:nowrap}.test-output-header>#test-output-test{flex:1 1 auto;min-width:0;display:block;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}.test-output-header>#test-output-test:focus{white-space:normal;overflow:visible}.extension-frame{margin:2px 0}@media(max-height:360px){.test-output-footer{display:none}}'
