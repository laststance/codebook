import { randomUUID } from 'node:crypto'

import type { BashScriptHistorySummary } from '../bashScriptHistoryTypes'
import type { ExtensionHistorySummary } from '../chromeExtensionHistoryTypes'
import { STUDY_RESTORE_CONTROL_LABEL } from '../constants'
import type { NodeHistoryProfile } from '../nodeHistoryRepository'
import type { NodeScriptHistorySummary } from '../nodeScriptHistoryTypes'
import type { NodeServerHistorySummary } from '../nodeServerHistoryTypes'
import type {
  NodeTestHistoryIndex,
  NodeTestHistoryLearningDecision,
} from '../nodeTestHistorySchemas'
import type { NodeTestHistorySummary } from '../nodeTestHistoryStore'
import type { PlaybackState, PlaybackBundle } from '../playbackController'
import type {
  PresentationState,
  PresentationReadingPose,
  PresentationPoseCapture,
  PresentationPoseRestore,
} from '../presentationSchemas'
import type { ReplayFiguresView } from '../replayFigures/projectReplayFigures'
import type { RetainedStudy } from '../retainedStudySchemas'
import { installWebviewFocus } from '../runtimeSupport/utils/installWebviewFocus'
import type { RustBinHistorySummary } from '../rustBinHistoryTypes'
import type { RustTestHistorySummary } from '../rustTestHistoryTypes'
import type { LiveStudy, projectStudy } from '../studyModel'
import type { StudyCatalogEntry } from '../studySchemas'
import type { StepUnderstandingView } from '../studyWorkspace/stepUnderstandingSessions'
import type { SwiftTestHistorySummary } from '../swiftTestHistoryTypes'
import type { PauseNameParts } from '../utils/describePauseName'
import type { StudyDescriptor } from '../utils/describeStudy'
import { escapeHtml } from '../utils/escapeHtml'
import { installPaneFocusMemory } from '../utils/installPaneFocusMemory'
import { installShortcutHelp } from '../utils/installShortcutHelp'
import { presentedInHistoryGap } from '../utils/presentedInHistoryGap'
import type { projectLearningSummary } from '../utils/projectLearningSummary'
import type { NodeLearningSummaryProjection } from '../utils/projectNodeLearningSummary'
import type { NodeTestApplicationView } from '../utils/projectNodeTestApplication'
import type { NodeTestSectionView } from '../utils/projectNodeTestSection'
import type { ShownInterpretation } from '../utils/projectRecording'
import type { OpenRequestSettled } from '../utils/readOpenRequest'
import { savedLaterNote } from '../utils/savedLaterNote'
import { savedStudyLabel } from '../utils/savedStudyLabel'
import { selectedLearningStep } from '../utils/selectedLearningStep'

import { STUDY_STYLES, STUDY_UI_OPTIONS, STUDY_SHORTCUTS } from './constants'
import { installReplayFigures, REPLAY_FIGURE_STYLES } from './replayFigures'
import { oneLineText } from './utils/oneLineText'

/**
 * The learner's last removal of a saved study, from its confirmation dialog to its outcome.
 * `confirming` and `moving` are in progress; `moved`, `refused` and `failed` carry the sentence shown under the button.
 */
export interface StudyRemovalView {
  status: 'confirming' | 'moving' | 'moved' | 'refused' | 'failed'
  studyId: string
  /** Non-browser profile when this removal targets a non-browser history; absent for browser studies. */
  profile?: NodeHistoryProfile
  text?: string
  /** The number the asking pane gave the delete request this state answers (`removalRequest` of its `delete-study` message); absent for a request without a number. */
  request?: number
  /** The files and folders of the study, listed for removal by hand: set on the refusal a window without a Trash answers a delete request with. A `copy-study-files` message copies them to the clipboard. */
  files?: string[]
}

/**
 * The host's answer to the one pane that sent a `copy-study-files` message, posted after the clipboard write settled: how many paths of the study's listed files were copied, or that none was (the clipboard refused, or the host keeps no list for that study).
 * The pane writes its confirmation line from this answer, so it never confirms a copy that did not happen.
 */
export type StudyFilesCopied =
  | {
      type: 'study-files-copied'
      studyId: string
      profile?: NodeHistoryProfile
      status: 'copied'
      /** The number of paths written to the clipboard, one a line. */
      count: number
    }
  | {
      type: 'study-files-copied'
      studyId: string
      profile?: NodeHistoryProfile
      status: 'failed'
    }

export interface StudyViewMessage {
  type: 'study'
  revision: number
  model: ReturnType<typeof projectStudy>
  study?: Pick<
    RetainedStudy,
    | 'id'
    | 'state'
    | 'terminal'
    | 'createdAt'
    | 'reason'
    | 'profile'
    | 'finalOutcome'
    | 'links'
  > & {
    /** The sentence a saved Vite library run shows under the title ({@link describeStudyLibraryLine}); absent for every other study. */
    libraryLine?: string
    historyOutcome: string
    studyOutcome: string
    /** Whether the run went to its end without its declared result ({@link isDeclaredResultNotSeen}). */
    isResultNotSeen?: boolean
    recordingSave?: Pick<
      LiveStudy['recording'],
      'status' | 'contextStatus' | 'reason' | 'contextReason'
    >
  }
  liveState?: string
  /** Set while this window's run has no page (a test, a script, a server, a program, an extension): no pause of it can be inspected or continued here, and Stop acts only while it goes on. */
  liveRunHasNoPage?: true
  deadlineAt?: string
  busy: boolean
  saving: boolean
  loading: boolean
  errors: string[]
  /** How many of `errors` Retry storage / refresh cannot answer (a layout notice, a refused control); the pane offers Retry only for the others. */
  unretryableErrorCount?: number
  canClick: boolean
  canRun: boolean
  nextAction?: StudyDescriptor['actions'][number]
  liveProfile?: RetainedStudy['profile']
  liveTitle?: string
  profiles: Pick<StudyDescriptor, 'id' | 'title' | 'description'>[]
  moments: {
    id: string
    itemId: string
    title: string
    /** A server pause's name in the pieces the pane lays out by priority (task 3a); absent for a browser pause. */
    pauseName?: PauseNameParts
    /** The sentence a format 19 API server stop saved about the page request it was tied to; absent for every other stop. */
    apiRequestSentence?: string
    /** The sentence of the page requests a format 26 study saved for this moment, or the sentence that they were not recorded here; absent in a study of any other format. */
    pageRequestsSentence?: string
    /** What the run declared and did not get at this moment ({@link unmetNoteOf}). */
    unmetSentence?: string
    /** How much of a text typed key by key the page had received at this moment ({@link typedSoFarOf}). */
    typedSoFar?: string
    at: string
    elapsedMs?: number
  }[]
  studies: StudyCatalogEntry[]
  studyRemoval?: StudyRemovalView
  /** Set while the Study reader is closed (before its first open and after Close Study Workspace): the Saved studies list names no entry, so every entry, the one the closed reader showed included, fires a `change` and opens on choice. */
  readerClosed?: true
  /** Set in a window without a Trash (a WSL remote window): a delete request moves nothing there and is answered with the study's files for removal by hand. */
  removalWithoutTrash?: true
  /** The files and folders the host listed for removal by hand in a window without a Trash, by study: every list a pane asked for, so each pane shows the one of the entry it has chosen. */
  studyFiles?: Record<string, string[]>
  /** The folders of deleted non-browser replays that are still on disk: the Trash refused them, or the editor ended before it answered. Absent while there is none. */
  removedReplayFolders?: string[]
  /** Why the current run never started; shown first in the error region and no reason to offer Retry storage. */
  runRefusal?: string
  /** The saved study of this window's run that has not stopped, which cannot be deleted. */
  unstoppedStudyId?: string
  /** Profile of this window's run that has not stopped, so a live run only blocks its own profile's entry when ids collide. */
  unstoppedStudyProfile?: RetainedStudy['profile'] | NodeHistoryProfile
  nodeHistoryCatalog?: NodeTestHistorySummary[]
  /** The saved server replays, beside {@link nodeHistoryCatalog}. */
  nodeServerHistoryCatalog?: NodeServerHistorySummary[]
  /** The saved script replays, beside {@link nodeHistoryCatalog}. */
  nodeScriptHistoryCatalog?: NodeScriptHistorySummary[]
  /** The saved Rust test replays, beside {@link nodeHistoryCatalog}. */
  nodeRustTestHistoryCatalog?: RustTestHistorySummary[]
  /** The saved Rust binary replays, beside {@link nodeHistoryCatalog}. */
  nodeRustBinHistoryCatalog?: RustBinHistorySummary[]
  /** The saved Swift test replays, beside {@link nodeHistoryCatalog}. */
  nodeSwiftTestHistoryCatalog?: SwiftTestHistorySummary[]
  /** The saved Bash script replays, beside {@link nodeHistoryCatalog}. */
  nodeBashScriptHistoryCatalog?: BashScriptHistorySummary[]
  /** The saved Extension replays, beside {@link nodeHistoryCatalog}. */
  nodeExtensionHistoryCatalog?: ExtensionHistorySummary[]
  nodeHistory?: NodeTestHistoryIndex
  /** `node-server`, `node-script`, `rust-test`, `rust-bin`, `swift-test`, `bash-script` or `chrome-extension` while a server, script, Rust test, Rust binary, Swift test, Bash script or Extension replay is shown; absent for a test replay. */
  nodeReplayProfile?:
    | 'node-server'
    | 'node-script'
    | 'rust-test'
    | 'rust-bin'
    | 'swift-test'
    | 'bash-script'
    | 'chrome-extension'
  /** The words of each event of the page `nodeHistory` holds, for a server or a script replay: its heading and body, by journal sequence. */
  nodeServerEvents?: { sequence: number; heading: string; body: string }[]
  /** The same for an Extension replay. */
  nodeExtensionEvents?: { sequence: number; heading: string; body: string }[]
  nodeHistoryPage?: number
  nodeHistoryPageCount?: number
  nodeHistoryEventCount?: number
  nodeHistoryLearningDecision?: NodeTestHistoryLearningDecision
  /** The per-step understanding checks of the shown replay (browser recording or Node family): each step's decision, review flag and save state, and the progress counts; absent without a replay that has saved steps. */
  stepUnderstanding?: StepUnderstandingView
  /** Sequences of the shown Node stops whose captured source failed the extension's verification (path, line or text hash); they get no Inspect. */
  nodeHistoryUnverifiedStops?: number[]
  nodeHistoryPlayback?: {
    mode: 'paused' | 'playing'
    sequence?: number
    positionMs?: number
    startMs?: number
    endMs?: number
    loading: boolean
    /** The shown time is the moment being selected, not yet committed: the readout says it is loading (F388). */
    pending?: boolean
    /** The sequence of the history's first event, from all its entries whatever page the event list shows; Replay from start and Home select it (DS-C). */
    firstSequence?: number
    /** The sequence of the history's last event; End selects it (DS-C). */
    lastSequence?: number
  }
  nodeHistoryPosition?: {
    sequence: number
    eventIndex: number
    /** The stop's captured source is verified and matches it; unlike {@link debuggerAvailable}, ending the session never clears it. */
    sourceAvailable?: boolean
    /** The owned native session shows this stop now. */
    debuggerAvailable?: boolean
    nativeValuesUninspected?: boolean
    /** The selection has left the committed moment and not committed this one yet: its row is the selected one, loading, and no control acts on a stop meanwhile (D29). */
    pending?: boolean
  }
  /** The Application pane's view of the selected test replay at the selected event (Design 3); the pane is its one output surface. */
  nodeHistoryApplication?: NodeTestApplicationView
  /** The Study pane's test replay section, every line already worded (Designs 5 and 6). */
  nodeHistorySection?: NodeTestSectionView
  /** Names the open that selected the shown test replay; the pane scrolls the test replay section into view once for each value (F156, D32). */
  nodeHistoryScrollToken?: number
  /** The test replay's learning material for the one summary renderer, each referenced step with its event (Design 5). */
  nodeHistoryLearningSummary?: NodeLearningSummaryProjection
  /** The figures saved with the explanation of the shown replay, of either family, with the values read from its recording, and where the playhead stands in each. */
  replayFigures?: ReplayFiguresView
  /** Set while the explanation waits behind the questions it asks first ({@link HeldExplanation}): the summary then shows those and one control that opens the rest. */
  explanationHeld?: true
  /** The host's sentence for the last test replay move it refused or that failed, so the shared transport's status line reads it with the summary hidden too (DS-G); absent once a move commits. */
  nodeHistoryRefusal?: string
  contentTab?: 'overview' | 'live' | 'recording'
  playbackPanelVisible?: boolean
  /** The replay the summary composition shows: a browser recording or a test replay (Cycle 0051, DS-A); absent outside it. The page lays a replay out by this value and reads `recording` for a browser recording's own parts. */
  replayFamily?: 'browser' | 'test'
  presentation?: PresentationState
  repositoryReturnAvailable?: boolean
  repositoryArticleAvailable?: boolean
  recording?: PlaybackState &
    Pick<
      PlaybackBundle['projection'],
      'pauseConfirmed' | 'rendererConfirmed' | 'laterInterpretations'
    > & {
      learningSummary?: ReturnType<typeof projectLearningSummary>
      nativeValuesUninspected?: boolean
      /** Another tab is in front of the recorded application: the moment is recorded and only hidden, and `loading` is not raised for it. */
      applicationCovered?: boolean
    }
}
declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void
  getState(): { visited?: string[] } | undefined
  setState(state: unknown): void
}

/**
 * Gives a piece of the Study page's markup to one of its two panes only, so {@link studyHtml} names in each place which pane carries the piece.
 * @param kind - The pane the page is built for.
 * @param shownIn - The pane that carries the piece.
 * @param markup - A class name, an attribute or elements.
 * @returns `markup` for that pane, an empty string for the other.
 * @example
 * markupOnlyIn('moments', 'moments', 'hidden') // => 'hidden'
 * markupOnlyIn('context', 'moments', 'hidden') // => ''
 */
function markupOnlyIn(
  kind: 'context' | 'moments',
  shownIn: 'context' | 'moments',
  markup: string,
): string {
  return kind === shownIn ? markup : ''
}

/**
 * Supplies a nonce-scoped thin reader; {@link StudyWorkspace} posts typed snapshots separately from HTML.
 * @param kind - The pane the page is built for.
 * @param firstWords - What the pane says until its first snapshot comes.
 * @returns The page.
 * @example studyHtml('moments', 'Codebook shows your studies here once you trust this folder.')
 */
export function studyHtml(
  kind: 'context' | 'moments',
  firstWords = 'Loading study…',
): string {
  const nonce = randomUUID()
  // The values hint and its button stand where their arrival moves no transport control: above the controls in the summary, whose transport is fixed to the bottom and grows upward, and below them in the bottom panel, whose transport starts at the top.
  const valuesHint =
    '<p id="playback-hint" class="muted" role="status" aria-live="polite"></p><button id="playback-show-variables" type="button" data-action="show-variables" hidden>Show Variables</button>'
  // 5A's Learning summary button stands in the bottom panel's transport, the one shown while the summary is hidden; the summary's own transport shows only with the summary, which the button would bring back (Cycle 0051, DS-E).
  const learningSummaryButton = `<button id="show-learning-summary" type="button" data-action="focus-context" title="${STUDY_UI_OPTIONS.showLearningSummary}" aria-label="${STUDY_UI_OPTIONS.showLearningSummary}">${STUDY_UI_OPTIONS.learningSummaryButton}</button>`
  // Stands behind the questions of an explanation in each family's summary; the page shows it while the rest waits.
  const heldExplanationHtml = `<div class="held-explanation"><p class="muted">${STUDY_UI_OPTIONS.heldExplanation.note}</p><button type="button" data-action="show-explanation">${STUDY_UI_OPTIONS.heldExplanation.show}</button></div>`
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:;"><style nonce="${nonce}">${STUDY_STYLES}${REPLAY_FIGURE_STYLES}</style></head><body class="${markupOnlyIn(kind, 'moments', 'moments-only')}">
<p id="bootstrap-status" class="status" role="status" aria-live="polite">${escapeHtml(firstWords)}</p><main id="study-content" hidden inert>
<header class="learning-header"><p id="reader-kind" class="muted">Codebook study</p><h1 id="title" tabindex="-1" data-focus-fallback>Codebook study</h1><button type="button" data-shortcut-help aria-label="Keyboard shortcuts" aria-keyshortcuts="?"><span class="shortcut-help-label">Keyboard shortcuts </span><kbd>?</kbd></button></header><p id="study-library-line" class="muted"></p>
<details id="reader-options" open ${markupOnlyIn(kind, 'moments', 'hidden')}><summary>Study view and pane controls</summary><header class="presentation-header"><nav class="row study-read-tools" aria-label="Study pane reading"><button data-action="read-app" aria-label="Read application">App</button><button data-action="read-source" aria-label="Read captured source">Source</button><button data-action="read-context" aria-label="Read explanation">Explanation</button><button data-presentation="restore">Restore</button></nav><details id="presentation-options"><summary>View options</summary><p id="presentation-caption" class="muted mode-caption"></p><div class="row presentation-tools"><button data-action="enlarge-app">Enlarge application</button><button data-action="enlarge-context">Enlarge explanation</button><button data-presentation="save-preference" hidden>Save preference</button></div></details></header></details><p id="presentation-status" class="presentation-status" role="status" aria-live="polite"></p>
<button data-action="return-wiki" hidden>← Return to Wiki</button><button data-action="open-article" hidden>Open article</button><div class="live-strip"><div id="runtime" role="status" aria-live="polite"></div><div class="row"><button data-action="return-current">Return to current pause</button><button class="primary" data-action="continue">Continue inspected pause</button><button data-action="stop">Stop</button></div><small class="muted" id="deadline"></small></div>
<p id="explanation-status" class="visually-hidden" role="status" aria-live="polite"></p><p id="errors" class="error" role="status" aria-live="polite"></p><button data-action="retry" hidden>Retry storage / refresh</button>

<div ${markupOnlyIn(kind, 'moments', 'hidden')}>
<section id="learning-material" hidden><h2 id="learning-title"></h2><p id="learning-question" class="muted"></p><div id="learning-bets"></div>${heldExplanationHtml}<div id="learning-explanation"><p id="learning-summary"></p><p class="muted">Saved path · links inspect recorded stops. Source-derived and unknown steps do not establish execution.</p><div id="learning-sequence"></div><div id="learning-figures"></div><div id="learning-step" hidden><h3 id="learning-step-heading"></h3><p id="learning-step-explanation"></p><label><input id="learning-step-understood" type="checkbox" aria-describedby="learning-step-state"><span>${STUDY_UI_OPTIONS.stepUnderstanding.label}</span></label><p id="learning-step-state" class="muted" role="status" aria-live="polite"></p><p id="learning-step-progress" class="muted"></p></div></div></section><p id="learning-unavailable" class="muted" hidden>No processing summary or sequence was saved with this recording.</p>
<div id="content-tabs" role="tablist" aria-label="Study content"><button id="overview-tab" role="tab" data-tab="overview" aria-controls="overview" aria-selected="true">Overview</button><button id="live-tab" role="tab" data-tab="live" aria-controls="live-content" aria-selected="false" tabindex="-1">Live</button><button id="recording-tab" role="tab" data-tab="recording" aria-controls="live-content" aria-selected="false" tabindex="-1">Recording</button></div>
<div id="loading" class="status" hidden>Loading the selected observation…</div><div id="selected"><div class="status" id="observation"></div><div id="overview" role="tabpanel" aria-labelledby="overview-tab"><h2>Source-derived overview</h2><p id="overview-text"></p><button class="link" data-action="source">Read the linked source</button></div><div id="live-content" role="tabpanel" aria-labelledby="live-tab"><section id="interpretation-section"><h2>Agent interpretation</h2><div id="interpretations" role="region" aria-label="Agent interpretation" tabindex="0"></div></section></div>
<details id="later-annotations" hidden><summary>Later annotations — not available at this recorded time</summary><p class="muted">These explanations were added later. They do not change what was observed in the recording.</p><div id="later-interpretations"></div></details>
<section><div class="row"><button class="link" data-action="source">Captured / source-derived document</button><button class="link" data-action="current-file">Open current file</button></div><p id="source-version" class="muted"></p><p id="source-drift" class="error"></p><label><input id="understood" type="checkbox" aria-describedby="understanding-description"><span><span id="understanding-label">I understand this source revision</span><span id="save-state" class="muted"></span></span></label><p id="understanding-description" class="muted" hidden>Applies to this article and every captured citation shown here.</p><p id="progress" class="muted"></p></section></div>
<section id="source-flow"><h2>Source-linked flow</h2><div id="flow"></div><p id="correspondence" class="muted"></p></section>
<details id="study-controls"><summary>Study controls</summary><div id="next-scenario"><div class="row"><button class="primary" data-action="connect">Connect your editor agent</button><button data-action="click">Perform configured action once</button></div><p class="muted" id="profile-description">Ask your editor agent to explain a code path in the open repository.</p></div></details>
<section><h2>Workspace panes</h2><div class="row"><button data-action="focus-app">Focus application</button><button data-action="source">Focus source</button><button data-action="focus-context">Focus explanation</button><button data-action="outline">Show learning outline</button><button data-action="arrange">${STUDY_RESTORE_CONTROL_LABEL}</button></div></section></div>
<p id="recording-save-state" class="status" role="status" aria-live="polite"></p><details id="evidence-details" hidden><summary id="evidence-summary">Evidence status</summary><p id="study-state" class="status" hidden></p></details>
<section id="node-history"><h2 id="node-history-heading">${STUDY_UI_OPTIONS.testReplay.heading}</h2><p id="node-history-library" class="muted"></p><section id="node-history-learning" hidden><h3 id="node-learning-title"></h3></section><p id="node-history-status" class="status" role="status"></p><div class="clamped-text"><p id="node-history-capture-reason" class="muted clamp"></p><button type="button" class="link show-more" data-show-more="node-history-capture-reason" aria-controls="node-history-capture-reason" aria-expanded="false" hidden>${STUDY_UI_OPTIONS.testReplay.showMore}</button></div><p id="node-history-timeout-note" class="muted"></p><div id="node-history-material" hidden><div class="clamped-text"><p id="node-learning-question" class="muted clamp"></p><button type="button" class="link show-more" data-show-more="node-learning-question" aria-controls="node-learning-question" aria-expanded="false" hidden>${STUDY_UI_OPTIONS.testReplay.showMore}</button></div><div id="node-learning-bets"></div>${heldExplanationHtml}<div id="node-learning-explanation"><div class="clamped-text"><p id="node-learning-summary" class="clamp"></p><button type="button" class="link show-more" data-show-more="node-learning-summary" aria-controls="node-learning-summary" aria-expanded="false" hidden>${STUDY_UI_OPTIONS.testReplay.showMore}</button></div><div id="node-learning-sequence" aria-label="Test replay learning sequence"></div><div id="node-learning-figures"></div><details id="node-learning-steps-details"><summary id="node-learning-steps-summary">${STUDY_UI_OPTIONS.testReplay.stepDetails}</summary><div id="node-learning-steps"></div></details></div></div><p id="node-history-no-material" class="muted" hidden>${STUDY_UI_OPTIONS.testReplay.noMaterial}</p><div id="node-history-moment" role="status" aria-live="polite"><h3 id="node-history-step-heading" tabindex="-1" data-focus-fallback hidden></h3><p id="node-history-position" class="status"></p><p id="node-history-attribution" class="muted"></p><p id="node-history-explanation"></p></div><div id="node-step" hidden><label><input id="node-step-understood" type="checkbox" aria-describedby="node-step-state"><span>${STUDY_UI_OPTIONS.stepUnderstanding.label}</span></label><p id="node-step-state" class="muted" role="status" aria-live="polite"></p><p id="node-step-progress" class="muted"></p></div><p id="node-history-not-recorded" class="muted"></p><p id="node-history-unverified" class="muted"></p><p id="node-history-pointer" class="muted"></p><div id="node-history-closed" class="row" hidden><button type="button" data-action="focus-app">${STUDY_UI_OPTIONS.testReplay.showRecordedOutput}</button></div><p id="node-history-hint" class="muted" role="status" aria-live="polite"></p><button id="node-history-show-variables" type="button" data-action="show-variables" hidden>Show Variables</button><button id="node-history-inspect" type="button" hidden>Inspect in native debugger</button><label><input id="node-history-understood" type="checkbox"><span><span id="node-history-understanding-label">${STUDY_UI_OPTIONS.testReplay.understanding}</span> <span id="node-history-understanding-state" class="muted"></span></span></label><details id="node-history-events-details"><summary id="node-history-events-summary">Events</summary><div class="row"><span id="node-history-page" class="muted"></span><button id="node-history-previous" type="button">Previous page</button><button id="node-history-next" type="button">Next page</button></div><div id="node-history-events"></div></details></section>
<section id="observed-moments"><h2>Observed moments</h2><p class="muted" id="moments-caption">Select a captured observation or open Recording to follow its time.</p><div id="moments" class="moments"></div></section>
<section id="saved-studies"><h2>Saved studies</h2><select id="studies" aria-label="Saved study"><option value="">No saved study yet</option></select><p id="study-unopenable" class="muted" hidden></p><p id="study-newer" class="muted" hidden></p><p id="study-repairable" class="muted" hidden></p><div id="delete-study-row" class="row" hidden><button id="repair-study" class="primary" type="button" data-action="retry" aria-describedby="study-repairable" hidden>Repair saved study</button><button id="delete-study" type="button" aria-describedby="delete-study-reason delete-study-status">Delete saved study…</button></div><p id="delete-study-reason" class="muted" hidden></p><p id="delete-study-status" role="status" aria-live="polite"></p><details id="study-files" hidden><summary>Remove by hand</summary><p id="study-files-note" role="status" aria-live="polite"></p><ul id="study-files-list" class="muted" aria-label="Files of the chosen saved study"></ul><div class="row"><button id="copy-study-files" type="button">Copy paths</button><button type="button" data-action="retry">Retry storage / refresh</button></div><p id="copy-study-files-status" role="status" aria-live="polite"></p></details><details id="removed-replays" hidden><summary id="removed-replays-summary"></summary><p class="muted">${STUDY_UI_OPTIONS.removedReplays.note}</p><ul id="removed-replays-list" class="muted" aria-label="Folders of deleted replays"></ul><div class="row"><button type="button" data-action="retry">Retry storage / refresh</button></div></details></section>
<section id="recording-transport">${markupOnlyIn(kind, 'context', valuesHint)}<div class="playback-row"><button type="button" data-shortcut-help aria-label="Keyboard shortcuts" aria-keyshortcuts="?">?</button><button data-playback="start" title="Replay from start" aria-label="Replay from start">↤</button><button id="previous-moment" data-playback="previous" title="Previous recorded stop" aria-label="Previous recorded stop">◀|</button><button class="primary" id="playback-toggle" data-playback="play">Play</button><button id="next-moment" data-playback="next" title="Next recorded stop" aria-label="Next recorded stop">|▶</button><label for="playhead" class="visually-hidden">Recorded position</label><div class="timeline-track"><div id="operation-row" class="operation-row" role="group" aria-label="${STUDY_UI_OPTIONS.operations.groupName}" hidden></div><input id="playhead" type="range" min="0" max="0" step="1" value="0"><div id="history-coverage" role="img" aria-label="${STUDY_UI_OPTIONS.coverage.unknownName}" hidden></div><span id="history-coverage-label" class="muted">History coverage unknown</span></div><span id="playback-position"></span><span id="playback-events" class="playback-events" role="group" aria-label="${STUDY_UI_OPTIONS.testReplay.eventsGroup}" hidden><button id="previous-event" type="button" title="${STUDY_UI_OPTIONS.testReplay.previousEvent}" disabled>${STUDY_UI_OPTIONS.testReplay.previousEvent}</button><button id="next-event" type="button" title="${STUDY_UI_OPTIONS.testReplay.nextEvent}" disabled>${STUDY_UI_OPTIONS.testReplay.nextEvent}</button><button id="previous-operation" type="button" title="${STUDY_UI_OPTIONS.operations.previous}" hidden disabled>${STUDY_UI_OPTIONS.operations.previous}</button><button id="next-operation" type="button" title="${STUDY_UI_OPTIONS.operations.next}" hidden disabled>${STUDY_UI_OPTIONS.operations.next}</button></span></div><p id="operation-caption" class="muted" hidden></p><div id="first-execution-note" class="first-execution-note" hidden><span id="first-execution-text">${STUDY_UI_OPTIONS.pauses.firstExecutionNote}</span> <details id="first-execution-details"><summary>${STUDY_UI_OPTIONS.pauses.firstExecutionDetailsSummary}</summary><p>${STUDY_UI_OPTIONS.pauses.firstExecutionDetails}</p></details></div><span id="pause-announcement" class="visually-hidden" role="status" aria-live="polite"></span><span id="operation-status" class="visually-hidden" role="status" aria-live="polite"></span><div class="playback-status-row"><span id="recording-status" role="status" aria-live="polite"></span><span id="application-covered-remedy" class="${markupOnlyIn(kind, 'context', 'visually-hidden')}${markupOnlyIn(kind, 'moments', 'muted')}" role="status" aria-live="polite"></span><details id="playback-options"><summary>Playback details</summary><button data-action="reload-recording">Reload saved recording</button><p>Recorded history only. Playback does not run application code or mark understanding.</p><details id="playback-diagnostics" hidden><summary>Recording error details</summary><p id="playback-diagnostic" class="error"></p></details></details>${markupOnlyIn(kind, 'moments', learningSummaryButton)}</div><p id="playback-pending" class="muted"></p><p id="playback-reason" class="error"></p>${markupOnlyIn(kind, 'moments', valuesHint)}</section>
</main>
<script nonce="${nonce}">(${installShortcutHelp.toString()})(${JSON.stringify(STUDY_SHORTCUTS)}, '#study-content');(${studyClient.toString()})(${JSON.stringify(STUDY_UI_OPTIONS)}, ${kind === 'context' ? installWebviewFocus.toString() : 'undefined'}, ${savedStudyLabel.toString()}, ${savedLaterNote.toString()}, ${installPaneFocusMemory.toString()}, ${selectedLearningStep.toString()}, ${presentedInHistoryGap.toString()}, ${oneLineText.toString()}, ${installReplayFigures.toString()})</script></body></html>`
}

/** Keeps control DOM stable on state updates so native webview messages do not discard keyboard focus. @example studyClient() */
function studyClient(
  options: typeof STUDY_UI_OPTIONS,
  installFocus: typeof installWebviewFocus | undefined,
  studyLabel: typeof savedStudyLabel,
  savedNote: typeof savedLaterNote,
  installFocusMemory: typeof installPaneFocusMemory,
  pickLearningStep: typeof selectedLearningStep,
  isInHistoryGap: typeof presentedInHistoryGap,
  oneLine: typeof oneLineText,
  installFigures: typeof installReplayFigures,
): void {
  const api = acquireVsCodeApi(),
    visited = new Set(api.getState()?.visited ?? [])
  installFocus?.(api)
  let current: StudyViewMessage | undefined
  // A saved study that cannot be opened is chosen in this pane only; the host hears of it when the learner deletes it or opens Remove by hand.
  let unopenableChoice: ChoiceTarget | undefined
  // The entry this pane asked the host to open and that is not shown yet; the list keeps it chosen and the delete button waits for it. The host answers the request by its number when it ended without showing the entry.
  let openingChoice: { target: ChoiceTarget; requestId: number } | undefined
  // Counts this pane's open requests; each webview counts its own, and the host answers only the webview that asked. Each document starts from its load time, so a reply to a request of the document before it never names a request of this one.
  let openRequestCount = Date.now()
  // Counts this pane's delete requests the same way: the host echoes the number in every state of the removal, and two panes that each ask never share one.
  let removalRequestCount = Date.now()
  // The removal outcome this pane stopped showing because the learner chose an entry the host is not told about.
  let dismissedRemoval: string | undefined
  // This pane's own delete request by its number, which the host echoes in every state of that removal, so only the pane the learner used moves focus when the request is answered.
  let removalRequest: { request: number; started: boolean } | undefined
  // In a window without a Trash: this pane's last request for the files of the entry its "Remove by hand" disclosure is offered for. The host echoes `request` in the removal state that answers it, and it answers under the revision the request was sent with (its revision changes only with a render, a navigation or a close), so the number says that an answer is this request's, not the revision. `refusal` is the sentence of an answer that listed no files; it is kept here because the next pane's request replaces the host's removal state.
  let filesRequest:
    | {
        studyId: string
        profile?: NodeHistoryProfile
        request: number
        revision: number
        refusal?: string
      }
    | undefined
  // In a window without a Trash: the entry the "Remove by hand" disclosure is offered for; another entry, or none, closes it.
  let filesDisclosureTarget:
    { studyId: string; profile?: NodeHistoryProfile } | undefined
  let scrubbing = false
  // A Show Variables button that left while it held this pane's focus, and where that focus goes: paid when the Study message is rendered if this document has the focus, else at its next focus event, so a pane the learner left for Run and Debug takes no focus back.
  let transportFocusOwed:
    | { leaving: HTMLElement; preferred: readonly string[]; section: string }
    | undefined
  // The control at which this pane's keyboard stands, read as each message of the host arrives: the control that holds the focus, and still that control after the page disabled it or took it out under the focus, which hands the browser's focus to the document body (`isTakenByPage`). A holder that left is owed a place for its focus, and one the page disabled is owed its focus back once it can be used again; both are paid like the transport's, when the message is handled if this document has the focus, else at its next focus event.
  let focusHolder: { control: HTMLElement; isTakenByPage: boolean } | undefined
  let inputRevision = 0
  let poseTransaction:
    | {
        request: PresentationPoseCapture
        inputRevision: number
        invalidated: boolean
        restoring: boolean
      }
    | undefined
  // Real input retires the captured pose; native resize/focus events alone are not a new learner reading choice.
  for (const eventName of ['keydown', 'pointerdown', 'wheel', 'touchstart'])
    document.addEventListener(
      eventName,
      (event) => {
        if (!event.isTrusted) return
        inputRevision++
        if (!poseTransaction || poseTransaction.invalidated) return
        poseTransaction.invalidated = true
        api.postMessage({
          type: 'presentation-pose-invalidated',
          captureId: poseTransaction.request.captureId,
        })
      },
      { capture: true, passive: true },
    )
  const element = (id: string) => {
    const found = document.getElementById(id)
    if (!found) throw new Error(`Missing reader element ${id}`)
    return found
  }
  /** Gives the figures of the summary a pane shows: each kind of replay has a pane of its own, and the one without a summary shows none. @example figuresWith(undefined, message) // => undefined */
  const figuresWith = (
    summary: object | undefined,
    message: StudyViewMessage,
  ): StudyViewMessage['replayFigures'] =>
    summary ? message.replayFigures : undefined
  /** Gives the questions a reader answers first, or the other figures: the questions stand in front of the explanation, because it names their answers. @example figuresThat(true, view)?.figures.length // => 2 */
  const figuresThat = (
    ask: boolean,
    view: StudyViewMessage['replayFigures'],
  ): StudyViewMessage['replayFigures'] => {
    const isWanted = (_: unknown, index: number): boolean =>
      (view?.figures[index]?.kind === 'place-your-bets') === ask
    return (
      view && {
        figures: view.figures.filter(isWanted),
        states: view.states.filter(isWanted),
      }
    )
  }
  /** Says whether the shown replay has questions to answer before its explanation. Read by {@link holdExplanation}. @example asksFirst(message) // => true for a Place Your Bets figure */
  const asksFirst = ({ replayFigures }: StudyViewMessage): boolean =>
    (replayFigures?.figures ?? []).some(
      ({ kind }) => kind === 'place-your-bets',
    )
  /**
   * Takes the keyboard along when the part it stood in is held back or opens: from the control that opened the explanation to the explanation, and from inside it to that control when a save asks a new question while the learner reads. A control elsewhere keeps the keyboard, such as the guess that opened it.
   * Called by {@link holdExplanation}.
   * @param pane - The ids' first part of the family the pane shows.
   * @param isHeld - Whether the explanation is held back now.
   * @example takeKeyboardAlong('node-learning', false)
   */
  const takeKeyboardAlong = (
    pane: 'learning' | 'node-learning',
    isHeld: boolean,
  ): void => {
    const explanation = element(`${pane}-explanation`)
    const opener = element(`${pane}-bets`).nextElementSibling
    const focused = keyboardControl()
    const left = isHeld ? explanation : opener
    if (!focused || !left?.contains(focused)) return
    moveFocusOf(focused, () => {
      if (isHeld) return opener?.querySelector('button')
      // Named and focusable only here, so that an explanation without questions stays as it was.
      explanation.tabIndex = -1
      explanation.setAttribute('role', 'region')
      explanation.setAttribute('aria-label', options.heldExplanation.region)
      return explanation
    })
  }
  /**
   * Holds the explanation back while its questions are open, or shows it: the style sheet hides the parts that name recorded values, for a screen reader too, and the status line tells when the explanation opens.
   * Called for every Study message, before its texts are measured.
   * @param message - The current Study message, which shows a browser recording or, without one, another replay.
   * @example holdExplanation(message)
   */
  const holdExplanation = (message: StudyViewMessage): void => {
    const { dataset } = document.body
    const isHeld = message.explanationHeld === true
    const wasHeld = dataset.explanationHeld !== undefined
    if (isHeld)
      dataset.explanationHeld = message.recording ? 'browser' : 'history'
    else delete dataset.explanationHeld
    if (wasHeld === isHeld) return
    // Another replay without a question can have taken the place of the one that asked.
    if (!asksFirst(message)) return text('explanation-status', '')
    text('explanation-status', isHeld ? '' : options.heldExplanation.opened)
    takeKeyboardAlong(message.recording ? 'learning' : 'node-learning', isHeld)
  }
  const send = (message: object): void =>
    api.postMessage({ ...message, revision: current?.revision })
  const button = (action: string) =>
    document.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)
  const text = (id: string, value: string): void => {
    const target = element(id)
    if (target.textContent !== value) target.textContent = value
  }
  // A focus one part of the pane owes to a control of its own choice (the Saved studies list, the same item of a list that was rendered again), for a control that left while it held the focus. It is placed like the transport's: at once while this document has the focus, else at its next focus event, so a pane the learner left takes no focus back.
  let partFocusOwed:
    | {
        leaving: Element
        target: () => HTMLElement | null | undefined
        focusOptions: FocusOptions
      }
    | undefined
  /**
   * Places the focus a part of the pane owes, once; called by {@link moveFocusOf} while this document has the focus, and at the document's next focus event otherwise. A learner who put the focus on another control meanwhile keeps it.
   * @example payPartFocus()
   */
  const payPartFocus = (): void => {
    const owed = partFocusOwed
    if (!owed) return
    partFocusOwed = undefined
    if (
      document.activeElement !== document.body &&
      document.activeElement !== owed.leaving
    )
      return
    owed.target()?.focus(owed.focusOptions)
  }
  // Added ahead of the pane's general rule for a focus that lost its control, so a part's own choice comes first.
  window.addEventListener('focus', payPartFocus)
  /**
   * Moves the focus of a control that left to the control its part of the pane names for it; called by the parts that know a better place than the pane's general rule (Saved studies, the lists that are rendered again).
   * Nothing is focused in a pane that does not have the focus: whether a webview's `focus()` takes the window's keyboard from the editor part the learner is in is not known here, so the move is owed to the pane's next focus event.
   * @param leaving - The control that held the focus and left.
   * @param target - Finds the control that takes the focus, when the focus is placed.
   * @param focusOptions - How the control is focused; without scrolling unless the caller says otherwise.
   * @example moveFocusOf(repair, () => element('studies'))
   */
  const moveFocusOf = (
    leaving: Element,
    target: () => HTMLElement | null | undefined,
    focusOptions: FocusOptions = { preventScroll: true },
  ): void => {
    partFocusOwed = { leaving, target, focusOptions }
    if (document.hasFocus()) payPartFocus()
  }
  const renderKeys = new Map<string, string>()
  const replace = (id: string, data: unknown, children: () => Node[]): void => {
    const key = JSON.stringify(data)
    if (renderKeys.get(id) !== key) {
      renderKeys.set(id, key)
      element(id).replaceChildren(...children())
    }
  }
  const seconds = (elapsed: number) =>
    `${(elapsed / options.secondMs).toFixed(2)} s`
  /**
   * Writes the browser replay's position label ("Presented 96.39 s / 155.82 s") with the presented time in a span as wide as the end time, so the label, and the timeline beside it, keep their width while the time gains a digit at 10 s and 100 s (a click aimed at a stop's tick then lands on it).
   *
   * Called by the browser replay's render on every Study message; the label's text is the same as one written by {@link text}.
   * @param presented - The presented time as {@link seconds} words it, or undefined before any position is presented (no span then: that state ends once per opening).
   * @param end - The end time's words with any suffix, or undefined without a range.
   * @param reservedChars - The character count of the end time alone, the width the presented time keeps.
   */
  const positionReadout = (
    presented: string | undefined,
    end: string | undefined,
    reservedChars: number,
  ): void => {
    const target = element('playback-position')
    const key = JSON.stringify([presented, end, reservedChars])
    const rest = end === undefined ? '' : ` / ${end}`
    const expected = `${presented === undefined ? 'No position presented' : `Presented ${presented}`}${rest}`
    // An unchanged label keeps its nodes; a label another renderer wrote as plain text is written again.
    if (target.dataset.readout === key && target.textContent === expected)
      return
    target.dataset.readout = key
    if (presented === undefined) {
      target.textContent = expected
      return
    }
    const time = document.createElement('span')
    time.className = 'playback-presented'
    time.style.minWidth = `${reservedChars}ch`
    time.textContent = presented
    target.replaceChildren('Presented ', time, rest)
  }
  /** The range a transport's coverage strip draws: its gaps where source and debugger were not recorded and its recorded stops. */
  type CoverageMarks = {
    startMs: number
    endMs: number
    gaps: Array<{ startMs: number; endMs: number }>
    recordedPoints: number[]
  }
  /**
   * Draws a transport's coverage strip: striped spans where source and debugger were not recorded, a tick for each recorded stop, the legend and the strip's accessible name; called for the browser transport and the test replay transport, so both draw alike.
   * @param coverage - The strip element, hidden when there is nothing to mark.
   * @param label - The legend element beside the slider.
   * @param marks - The range with its gaps and recorded stops, or `undefined` when no coverage is known.
   * @param legend - The legend its caller words for these marks: {@link browserCoverageLegend} for the browser transport, the test replay's one legend (its strip marks the whole range as not recorded) or nothing when no test replay is shown.
   * @example renderTimelineCoverage(strip, legend, { startMs: 0, endMs: 900, gaps: [{ startMs: 0, endMs: 900 }], recordedPoints: [420] }, 'Striped: …')
   */
  const renderTimelineCoverage = (
    coverage: HTMLElement,
    label: HTMLElement,
    marks: CoverageMarks | undefined,
    legend: string,
  ): void => {
    coverage.hidden = !marks
    label.textContent = legend
    // Without known coverage the strip is emptied and says so.
    if (!marks) {
      coverage.replaceChildren()
      delete coverage.dataset.signature
      coverage.setAttribute('aria-label', options.coverage.unknownName)
      return
    }
    coverage.setAttribute('aria-label', describeCoverageMarks(marks))
    drawCoverageMarks(coverage, marks)
  }
  /**
   * Words the browser transport's coverage legend: the stripes and ticks for a range with gaps, the recorded range without them, or unknown coverage; called with {@link renderTimelineCoverage} for the browser transport.
   * @param marks - The recording's mapped range with its gaps and recorded stops, or `undefined` when its coverage is not known.
   * @returns The legend beside the slider.
   * @example browserCoverageLegend(undefined) // => 'Historical source/debugger coverage unknown'
   */
  const browserCoverageLegend = (marks: CoverageMarks | undefined): string => {
    if (!marks) return 'Historical source/debugger coverage unknown'
    return marks.gaps.length
      ? 'Striped: source/debugger not recorded · ticks: recorded stops'
      : 'Source/debugger history recorded across this range'
  }
  /**
   * Names a coverage strip for assistive technology: how many gaps and recorded stops it marks, with their times; called by {@link renderTimelineCoverage}.
   * @param marks - The range with its gaps and recorded stops.
   * @returns The strip's accessible name.
   * @example describeCoverageMarks({ startMs: 0, endMs: 900, gaps: [{ startMs: 0, endMs: 900 }], recordedPoints: [420] }) // => '1 source/debugger history gap: 0.00 s–0.90 s; 1 recorded stop: 0.42 s'
   */
  const describeCoverageMarks = (marks: CoverageMarks): string => {
    const gapTimes = marks.gaps
      .map((gap) => `${seconds(gap.startMs)}–${seconds(gap.endMs)}`)
      .join(', ')
    const stopTimes = marks.recordedPoints.map(seconds).join(', ')
    const gapWords =
      marks.gaps.length === 1
        ? options.coverage.gapSingular
        : options.coverage.gapPlural
    const stopWords =
      marks.recordedPoints.length === 1
        ? options.coverage.stopSingular
        : options.coverage.stopPlural
    return `${marks.gaps.length} ${gapWords}${gapTimes ? `: ${gapTimes}` : ''}; ${marks.recordedPoints.length} ${stopWords}${stopTimes ? `: ${stopTimes}` : ''}`
  }
  /**
   * Draws a coverage strip's gap spans and stop ticks, once per distinct set of marks; called by {@link renderTimelineCoverage}.
   * @param coverage - The strip element.
   * @param marks - The range with its gaps and recorded stops.
   * @example drawCoverageMarks(strip, { startMs: 0, endMs: 900, gaps: [], recordedPoints: [420] })
   */
  const drawCoverageMarks = (
    coverage: HTMLElement,
    marks: CoverageMarks,
  ): void => {
    const signature = JSON.stringify([
      marks.startMs,
      marks.endMs,
      marks.gaps,
      marks.recordedPoints,
    ])
    // The same marks are not drawn again.
    if (coverage.dataset.signature === signature) return
    coverage.replaceChildren()
    coverage.dataset.signature = signature
    const durationMs = marks.endMs - marks.startMs
    // Draw sealed-history gaps and exact recorded stops without changing the range input's seek semantics.
    for (const gap of marks.gaps) {
      const mark = document.createElement('span')
      mark.className = 'history-gap'
      mark.setAttribute('aria-hidden', 'true')
      mark.style.left = `${((gap.startMs - marks.startMs) / durationMs) * options.timelineFullWidthPercent}%`
      mark.style.width = `${((gap.endMs - gap.startMs) / durationMs) * options.timelineFullWidthPercent}%`
      mark.title = `${options.coverage.gapTitle} · ${seconds(gap.startMs)}–${seconds(gap.endMs)}`
      coverage.append(mark)
    }
    for (const positionMs of marks.recordedPoints) {
      const mark = document.createElement('span')
      mark.className = 'history-stop'
      mark.setAttribute('aria-hidden', 'true')
      mark.style.left = `${((positionMs - marks.startMs) / durationMs) * options.timelineFullWidthPercent}%`
      mark.title = `${options.coverage.stopTitle} · ${seconds(positionMs)}`
      coverage.append(mark)
    }
  }
  // The summary step the learner last activated in the sequence and the position its seek went to; in memory only. The selected-step block counts it while that position is presented, and a reopened replay or another replay starts with none.
  let chosenStep:
    | { stepId: string; positionMs: number; studyId: string | undefined }
    | undefined
  // The operation the learner last moved to from the operation row, Previous or Next operation, or a summary step; any other playback control forgets it, so the caption never outlives its moment.
  // It belongs to the replay it was set in: opening another saved replay in the same page forgets it.
  let soughtOperation:
    { index: number; atMs: number; studyId: string | undefined } | undefined
  /** The sought operation when it still belongs to the selected replay, `undefined` after a switch to another one. */
  const soughtInSelectedReplay = ():
    { index: number; atMs: number } | undefined =>
    soughtOperation?.studyId === current?.recording?.studyId
      ? soughtOperation
      : undefined
  /**
   * Forgets the sought operation once the page shows another replay than the one it was sought in; called by the Study message handler as each Study message becomes the page's current one.
   * @param message - The Study message the page now shows.
   * @example forgetSoughtOperationOfOtherReplay(message) // an operation sought in study A is forgotten when study B's message arrives
   */
  const forgetSoughtOperationOfOtherReplay = (
    message: StudyViewMessage,
  ): void => {
    // A sought operation of another replay is dropped as soon as the page shows a different one.
    if (soughtOperation?.studyId !== message.recording?.studyId)
      soughtOperation = undefined
    // The chosen summary step belongs to its replay in the same way.
    if (chosenStep?.studyId !== message.recording?.studyId)
      chosenStep = undefined
  }
  /**
   * The sought operation while the replay still presents its moment, read by {@link captionedOperation} and {@link operationStep}; a move made elsewhere (another pane's Learning summary) leaves this page's sought operation set but presents another moment, so it no longer counts.
   * A fractional moment is presented at whole milliseconds, so "still presents" means less than the operation moment tolerance of {@link STUDY_UI_OPTIONS} (1 ms) away.
   * @param recording - The browser replay's state.
   * @returns The sought operation, or `undefined` when none was sought in this replay or the replay presents another moment.
   * @example soughtMomentShown(recording)?.atMs // 250.5 while 250 is presented, undefined once 4000 is
   */
  const soughtMomentShown = (
    recording: NonNullable<StudyViewMessage['recording']>,
  ): { index: number; atMs: number } | undefined => {
    const sought = soughtInSelectedReplay()
    return sought &&
      recording.presentedMs !== undefined &&
      Math.abs(recording.presentedMs - sought.atMs) <
        options.operations.momentToleranceMs
      ? sought
      : undefined
  }
  const playback = (
    action: 'play' | 'pause' | 'seek',
    positionMs?: number,
    operation?: { index: number; atMs: number },
  ): void => {
    soughtOperation = operation && {
      ...operation,
      studyId: current?.recording?.studyId,
    }
    if (current?.recording)
      send({
        type: 'playback',
        action,
        expectedRevision: current.recording.revision,
        ...(positionMs === undefined ? {} : { positionMs }),
      })
  }
  /**
   * Moves the replay to the moment an operation's input was sent: the last frame at or before it and the stop state there; called by an operation mark, Previous and Next operation and a summary step linked to an operation.
   * An operation that was never sent has no moment, so the move is only announced as not made.
   * @param index - The operation's 1-based number.
   * @example seekToOperation(3)
   */
  const seekToOperation = (index: number): void => {
    const recording = current?.recording
    const mark = recording?.operations?.find((value) => value.index === index)
    if (!recording || !mark || recording.readiness !== 'ready') return
    if (mark.atMs === undefined) {
      text(
        'operation-status',
        options.operations.notMoved.replace('{n}', String(index)),
      )
      return
    }
    text(
      'operation-status',
      options.operations.moved.replace('{n}', String(index)),
    )
    playback('seek', mark.atMs, { index, atMs: mark.atMs })
  }
  /**
   * The recorded position a Learning summary step stands for, read by {@link seekToMarkedMoment} while the browser replay is ready to move.
   * @param stepId - The summary step's id.
   * @returns The step's elapsed milliseconds, or `undefined` when the replay is not ready or the step has no recorded position.
   * @example readySummaryStepPosition('result') // => 1250 in a ready replay, undefined while it loads
   */
  const readySummaryStepPosition = (
    stepId: string | undefined,
  ): number | undefined =>
    current?.recording?.readiness === 'ready'
      ? current.recording.learningSummary?.positions.find(
          (value) => value.stepId === stepId,
        )?.elapsedMs
      : undefined
  /** Says whether a control stands for a moment of a browser recording; asked by the page's click handler before {@link seekToMarkedMoment}. @example isMarkedMoment(button) // => true for a button with data-recorded-ms="1250.5" */
  const isMarkedMoment = ({ dataset }: HTMLElement): boolean =>
    Boolean(dataset.operationMark || dataset.summaryStep || dataset.recordedMs)
  /** Says whether a control that selects a moment stands at the selected one already, so its press sends nothing; asked by the page's click handler. @example isIdleMoment(button) // => true for aria-disabled="true" */
  const isIdleMoment = (control: HTMLElement): boolean =>
    Boolean(
      control.dataset.nodeHistorySequence || control.dataset.recordedMs,
    ) && control.getAttribute('aria-disabled') === 'true'
  /** Moves a browser replay to the recorded time a figure's press carries, also while it is still on its way to an earlier press, so that a second Next goes one further and a wrong press can be taken back; called by {@link seekToMarkedMoment}. A recording that was not read yet has no range to move in. @example seekToRecordedMs(1250.5) */
  const seekToRecordedMs = (recordedMs: number): void => {
    const recording = current?.recording
    const canMove =
      recording?.readiness === 'ready' || recording?.readiness === 'loading'
    if (canMove && recording?.range) playback('seek', recordedMs)
  }
  /**
   * Moves the replay to the moment a clicked mark stands for: an operation mark, or a summary step linked to an operation, to that operation's moment, any other summary step to its recorded position, and a press in a figure to the recorded time it carries; called by the page's click handler.
   * @param target - The clicked button, carrying `data-operation-mark`, `data-summary-step` or `data-recorded-ms`.
   * @example seekToMarkedMoment(button) // a button with data-operation-mark="3" moves to operation 3
   */
  const seekToMarkedMoment = (target: HTMLElement): void => {
    // An operation mark, or a summary step linked to one, moves the replay to that operation's moment.
    if (target.dataset.operationMark) {
      seekToOperation(Number(target.dataset.operationMark))
      return
    }
    if (target.dataset.recordedMs) {
      seekToRecordedMs(Number(target.dataset.recordedMs))
      return
    }
    const position = readySummaryStepPosition(target.dataset.summaryStep)
    if (position === undefined) return
    chosenStep = {
      stepId: target.dataset.summaryStep ?? '',
      positionMs: position,
      studyId: current?.recording?.studyId,
    }
    playback('seek', position)
  }
  /**
   * Finds the sent operation before or after the replay's position, for Previous and Next operation.
   * @param direction - Which way to step.
   * @returns The nearest sent operation in that direction, or `undefined`.
   * @example operationStep('next')?.index
   */
  const operationStep = (direction: 'previous' | 'next') => {
    const recording = current?.recording
    if (!recording || recording.readiness !== 'ready') return undefined
    // The sought operation's own moment stands for the position only while it is still presented: a fractional moment shown at whole milliseconds must not select the same operation again, and a move made in another pane counts from where it went.
    const position = soughtMomentShown(recording)?.atMs ?? recording.presentedMs
    if (position === undefined) return undefined
    const timed = (recording.operations ?? []).flatMap((mark) =>
      mark.atMs === undefined ? [] : [{ index: mark.index, atMs: mark.atMs }],
    )
    return direction === 'previous'
      ? timed
          .filter((mark) => mark.atMs < position)
          .sort((left, right) => right.atMs - left.atMs)[0]
      : timed
          .filter((mark) => mark.atMs > position)
          .sort((left, right) => left.atMs - right.atMs)[0]
  }
  /**
   * Shows the shared transport's event buttons (a test replay) or its operation buttons (a browser replay), never both; called by the renderers of both transports.
   * @param showEvents - Whether the event buttons are the ones shown.
   * @example showTransportMoves(true)
   */
  const showTransportMoves = (showEvents: boolean): void => {
    for (const id of ['previous-event', 'next-event'])
      element(id).hidden = !showEvents
    for (const id of ['previous-operation', 'next-operation'])
      element(id).hidden = showEvents
  }
  /**
   * Places the operation marks on lines: by time on the row's width, an operation never sent at the end, and each mark on the first line where it is at least the stack distance from the previous mark of that line.
   * @param marks - The replay's operation marks.
   * @param range - The recording's range.
   * @param rowWidth - The row's width in pixels.
   * @returns Each mark's pixel place and line, by the mark's number, and how many lines the marks use.
   * @example placeOperationMarks(marks, { startMs: 0, endMs: 8000 }, 400).lineCount // => 1
   */
  const placeOperationMarks = (
    marks: NonNullable<StudyViewMessage['recording']>['operations'],
    range: { startMs: number; endMs: number },
    rowWidth: number,
  ) => {
    const duration = Math.max(1, range.endMs - range.startMs)
    const showsLabels = window.innerWidth >= options.operations.labelsMinWidthPx
    // A mark is at least the stack distance wide; a mark not done carries a symbol, and a failed one its word while labels show.
    const widthOf = (mark: (typeof marks)[number]): number =>
      options.operations.stackPx +
      (mark.state === 'done' ? 0 : options.operations.symbolWidthPx) +
      (mark.state === 'failed' && showsLabels
        ? options.operations.labelWidthPx
        : 0)
    const placed = marks
      .map((mark) => {
        const half = widthOf(mark) / 2
        const x =
          mark.atMs === undefined
            ? rowWidth
            : ((mark.atMs - range.startMs) / duration) * rowWidth
        // A mark stays inside the row, so it never widens the page.
        return {
          mark,
          half,
          x: Math.min(Math.max(x, half), Math.max(half, rowWidth - half)),
        }
      })
      .sort(
        (left, right) => left.x - right.x || left.mark.index - right.mark.index,
      )
    const lineEnds: { x: number; half: number }[] = []
    const places = new Map<number, { x: number; line: number }>()
    for (const { mark, x, half } of placed) {
      // The first line where this mark clears the previous mark of that line.
      let line = lineEnds.findIndex((end) => x - end.x >= end.half + half)
      if (line < 0) line = lineEnds.length
      lineEnds[line] = { x, half }
      places.set(mark.index, { x, line })
    }
    return { places, lineCount: lineEnds.length }
  }
  /**
   * Names an operation's kind for its mark's tooltip and accessible name: a press names its key beside the kind ("press Control+k"), a text typed key by key its pace ("text, one key every 120 ms"); every other kind is its word alone.
   * Called by {@link createOperationMark}.
   * @param mark - The operation.
   * @returns The kind phrase.
   * @example operationKindPhrase({ kind: 'press', key: 'Control+k' }) // => 'press Control+k'
   */
  const operationKindPhrase = (
    mark: Pick<
      NonNullable<StudyViewMessage['recording']>['operations'][number],
      'kind' | 'key' | 'typing'
    >,
  ): string => {
    if (mark.typing !== undefined) return `${mark.kind}, ${mark.typing}`
    return mark.key === undefined ? mark.kind : `${mark.kind} ${mark.key}`
  }
  /**
   * Builds one operation mark: a button with the operation's number (a cross and the word failed for a failed one, a question mark for one not finished), its tooltip and its accessible name.
   * @param mark - The operation.
   * @param place - Its pixel place and line.
   * @example createOperationMark(marks[0], { x: 120, line: 0 })
   */
  const createOperationMark = (
    mark: NonNullable<StudyViewMessage['recording']>['operations'][number],
    place: { x: number; line: number } | undefined,
  ): HTMLButtonElement => {
    const control = document.createElement('button')
    const stateWord = options.operations.stateWords[mark.state]
    control.type = 'button'
    control.className = 'operation-mark'
    control.dataset.operationMark = String(mark.index)
    control.dataset.state = mark.state
    control.style.left = `${place?.x ?? 0}px`
    control.style.top = `${(place?.line ?? 0) * options.operations.lineHeightPx}px`
    const kindPhrase = operationKindPhrase(mark)
    control.title = `${mark.index} · ${kindPhrase} · ${mark.title}`
    // A sent operation has a moment ("at 1.50 s"); one never sent has none, so its name says "not sent" alone.
    const momentPhrase =
      mark.atMs === undefined
        ? options.operations.notSent
        : `at ${seconds(mark.atMs)}`
    control.setAttribute(
      'aria-label',
      `Operation ${mark.index} of ${mark.total}, ${kindPhrase}, ${mark.title}, ${momentPhrase}, ${stateWord}`,
    )
    const number = document.createElement('span')
    // The number alone means done.
    const sign = { done: '', failed: ' ✕', pending: ' ?', unseen: ' ?' }
    number.textContent = `${mark.index}${sign[mark.state]}`
    control.append(number)
    if (mark.state === 'failed') {
      const label = document.createElement('span')
      label.className = 'operation-mark-label'
      label.textContent = ` ${stateWord}`
      control.append(label)
    }
    return control
  }
  /**
   * The operation the caption names, read by {@link renderOperationCaption}: the sought operation while a ready, paused replay still presents its moment and that moment is a recorded one.
   * An unrecorded interval keeps the transport's own "Not recorded at this moment" text, so no operation is captioned there.
   * @param recording - The browser replay's state.
   * @param selectedHistoryGap - Whether the shown moment lies in an unrecorded interval.
   * @returns The captioned operation, or `undefined` while the replay loads, plays, shows an unrecorded moment or presents another moment than the sought one.
   * @example captionedOperation(recording, false)?.index // => 3 while operation 3's moment is shown paused
   */
  const captionedOperation = (
    recording: NonNullable<StudyViewMessage['recording']>,
    selectedHistoryGap: boolean,
  ): { index: number; atMs: number } | undefined => {
    const isCaptionMoment =
      recording.readiness === 'ready' &&
      recording.mode === 'paused' &&
      !selectedHistoryGap
    return isCaptionMoment ? soughtMomentShown(recording) : undefined
  }
  /**
   * Marks the captioned operation's mark as the current one and every other mark as not current; called by {@link renderOperationCaption}.
   * @param captioned - The captioned operation, `undefined` when none is captioned, which leaves no mark current.
   * @example markCurrentOperation({ index: 3, atMs: 1500 }) // the mark numbered 3 gets aria-current="true", the others "false"
   */
  const markCurrentOperation = (
    captioned: { index: number } | undefined,
  ): void => {
    for (const control of Array.from(
      element('operation-row').querySelectorAll<HTMLButtonElement>(
        '[data-operation-mark]',
      ),
    ))
      control.setAttribute(
        'aria-current',
        String(
          captioned !== undefined &&
            control.dataset.operationMark === String(captioned.index),
        ),
      )
  }
  /**
   * Writes the caption of the learner's last move to an operation and marks that operation as current, only while the replay still shows that moment and it is a recorded one; called by {@link renderOperationRow}.
   * @param recording - The browser replay's state.
   * @param selectedHistoryGap - Whether the shown moment lies in an unrecorded interval.
   * @example renderOperationCaption(recording, false)
   */
  const renderOperationCaption = (
    recording: NonNullable<StudyViewMessage['recording']>,
    selectedHistoryGap: boolean,
  ): void => {
    const captioned = captionedOperation(recording, selectedHistoryGap)
    // No captioned operation finds no mark, since every mark has a number.
    const captionMark = recording.operations?.find(
      (mark) => mark.index === captioned?.index,
    )
    element('operation-caption').hidden = !captionMark
    text(
      'operation-caption',
      captionMark
        ? `Operation ${captionMark.index} · ${captionMark.title} · showing the last frame before it was sent`
        : '',
    )
    markCurrentOperation(captioned)
  }
  // The last input of {@link renderOperationRow} and the rounded row width its marks stand on, so a change of the row's width draws the marks again where the new width puts them.
  let lastOperationRow:
    | {
        recording: NonNullable<StudyViewMessage['recording']>
        isTransportShown: boolean
        selectedHistoryGap: boolean
        rowWidthPx: number
      }
    | undefined
  /** Names the operation mark that has the keyboard, by its index in the row; nothing while the keyboard is elsewhere. @example focusedOperationMark() // => '2' */
  const focusedOperationMark = (): string | null | undefined =>
    document.activeElement?.getAttribute('data-operation-mark')
  /**
   * Gives the keyboard back to the operation mark that had it, so a rebuilt row does not drop the learner's place; called by {@link renderOperationRow} after it drew the row.
   * @param row - The operation row.
   * @param focusedIndex - {@link focusedOperationMark} as read before the row was drawn.
   * @example keepOperationMarkFocus(element('operation-row'), '2')
   */
  const keepOperationMarkFocus = (
    row: HTMLElement,
    focusedIndex: string | null | undefined,
  ): void => {
    if (!focusedIndex || focusedOperationMark() === focusedIndex) return
    row
      .querySelector<HTMLElement>(`[data-operation-mark="${focusedIndex}"]`)
      ?.focus({ preventScroll: true })
  }
  /**
   * Draws the browser replay's operation row above the playhead: one numbered button per operation at its moment (filled when done, with a cross and the word failed when failed, outlined with a question mark otherwise), marks closer than the stack distance on further lines, the caption of the last move, and Previous and Next operation. A replay without operations draws no row.
   * @param recording - The browser replay's state.
   * @param isTransportShown - Whether this pane shows the transport.
   * @param selectedHistoryGap - Whether the shown moment lies in an unrecorded interval, where the transport's own "Not recorded at this moment" text stays and no caption is shown.
   * @example renderOperationRow(message.recording, true, false)
   */
  const renderOperationRow = (
    recording: NonNullable<StudyViewMessage['recording']>,
    isTransportShown: boolean,
    selectedHistoryGap: boolean,
  ): void => {
    const marks = recording.operations ?? []
    const range = recording.range
    const row = element('operation-row')
    const isShown = isTransportShown && marks.length > 0 && Boolean(range)
    row.hidden = !isShown
    element('playback-events').hidden = !isShown
    showTransportMoves(false)
    if (!isShown || !range) {
      // A hidden row keeps no input and no marks: a width change of the hidden row must not draw the previous replay's marks again.
      lastOperationRow = undefined
      replace('operation-row', 'hidden', () => [])
      text('operation-caption', '')
      element('operation-caption').hidden = true
      return
    }
    const rowWidth = row.getBoundingClientRect().width
    lastOperationRow = {
      recording,
      isTransportShown,
      selectedHistoryGap,
      rowWidthPx: Math.round(rowWidth),
    }
    const { places, lineCount } = placeOperationMarks(marks, range, rowWidth)
    row.style.height = `${lineCount * options.operations.lineHeightPx}px`
    const focusedIndex = focusedOperationMark()
    replace(
      'operation-row',
      [marks, Math.round(rowWidth), [...places.values()]],
      () =>
        marks.map((mark) => createOperationMark(mark, places.get(mark.index))),
    )
    keepOperationMarkFocus(row, focusedIndex)
    renderOperationCaption(recording, selectedHistoryGap)
    setDisabled('previous-operation', !operationStep('previous'))
    setDisabled('next-operation', !operationStep('next'))
  }
  /**
   * Takes the last browser replay's operation row away when a Study message opens no replay, so neither its marks nor its cached input stay for the width observer; called by the Study message handler after a browser recording's parts would be drawn.
   * A browser replay draws the row with {@link renderOperationRow}, and a test replay hides it with its own transport.
   * @param recording - The message's browser recording, `undefined` when none is open.
   * @param replayFamily - The message's replay family, `undefined` outside a replay.
   * @example clearOperationRowOutsideReplay(undefined, undefined) // hides the row and caption and forgets the marks
   */
  const clearOperationRowOutsideReplay = (
    recording: StudyViewMessage['recording'],
    replayFamily: StudyViewMessage['replayFamily'],
  ): void => {
    // A browser or test replay owns the row.
    if (recording || replayFamily) return
    element('operation-row').hidden = true
    element('operation-caption').hidden = true
    lastOperationRow = undefined
    replace('operation-row', 'hidden', () => [])
  }
  /**
   * The input the learning sequence is drawn from, so {@link replace} draws the sequence again when the summary or the operations its steps link to change; read by the Study message handler.
   * @param learning - The replay's learning summary.
   * @param recording - The browser replay's state, whose operation marks the summary steps link to.
   * @returns The summary and the replay's operation marks, in that order.
   * @example learningSequenceInput(learning, recording) // => [learning, recording.operations]
   */
  const learningSequenceInput = (
    learning: NonNullable<StudyViewMessage['recording']>['learningSummary'],
    recording: StudyViewMessage['recording'],
  ): unknown[] => [learning, recording?.operations]
  /** A browser replay's projected learning summary, whose steps {@link learningStepAction} links to recorded moments and operation marks. */
  type ReplayLearningSummary = NonNullable<
    NonNullable<StudyViewMessage['recording']>['learningSummary']
  >
  /** One step of a {@link ReplayLearningSummary}, as {@link sequenceView} hands it to {@link learningStepAction}. */
  type ReplayLearningStep = ReplayLearningSummary['content']['steps'][number]
  /**
   * Builds a Learning summary step's link to the mark of the operation of this run it names, so the learner can move to the moment that input was sent; called by {@link learningStepAction}.
   * @param stepId - The summary step's id.
   * @param learning - The replay's learning summary, which names each linked step's operation.
   * @param recording - The browser replay's state, whose operation marks the link moves to.
   * @returns
   * - A `Go to operation <n> · <title>` button carrying `data-operation-mark` when the step names an operation the replay has
   * - `undefined` when the step names no operation, or one the replay does not have
   * @example learningOperationLink('amount', learning, recording) // => <button data-operation-mark="2">Go to operation 2 · Amount</button>
   */
  const learningOperationLink = (
    stepId: string,
    learning: ReplayLearningSummary,
    recording: StudyViewMessage['recording'],
  ): HTMLButtonElement | undefined => {
    const operation = learning.operationLinks?.find(
      (value) => value.stepId === stepId,
    )
    const operationMark = recording?.operations?.find(
      (value) => value.index === operation?.operationIndex,
    )
    // An operation number the replay does not have leaves the step unlinked.
    if (!operationMark) return undefined
    const operationLink = document.createElement('button')
    operationLink.className = 'link'
    operationLink.dataset.operationMark = String(operationMark.index)
    operationLink.textContent = `Go to operation ${operationMark.index} · ${operationMark.title}`
    return operationLink
  }
  /**
   * Builds a Learning summary step's link to its recorded position, worded for a verified result frame or a referenced stop; called by {@link learningStepAction} for a step with a recorded position.
   * @param step - The summary step.
   * @param positionMs - The recorded position the step stands for, in milliseconds.
   * @returns A button carrying `data-summary-step`, such as `Inspect referenced stop · 2.00 s`.
   * @example learningStepSeekLink(step, 2000) // => <button data-summary-step="submit">Inspect referenced stop · 2.00 s</button>
   */
  const learningStepSeekLink = (
    step: ReplayLearningStep,
    positionMs: number,
  ): HTMLButtonElement => {
    const link = document.createElement('button')
    link.className = 'link'
    link.dataset.summaryStep = step.id
    link.textContent = `${step.reference && ('captureHash' in step.reference || 'captureHashRedacted' in step.reference) ? 'Inspect verified result' : 'Inspect referenced stop'} · ${seconds(positionMs)}`
    return link
  }
  /**
   * Builds the note a Learning summary step shows when it links to no recorded position and no operation; called by {@link learningStepAction}.
   * @param text - Optional override text (e.g. {@link STUDY_UI_OPTIONS.captureHashWithheld} for a hash-withheld terminal step).
   * @returns A muted paragraph with the note text.
   * @example learningStepWithoutEvidence().textContent // => 'No recorded evidence is linked to this step.'
   */
  const learningStepWithoutEvidence = (
    text = 'No recorded evidence is linked to this step.',
  ): HTMLParagraphElement => {
    const missing = document.createElement('p')
    missing.className = 'muted'
    missing.textContent = text
    return missing
  }
  /**
   * Joins a Learning summary step's seek link and its operation link, separated by a space, when it has both; called by {@link learningStepAction}.
   * @param seekLink - The step's link to its recorded position.
   * @param operationLink - The step's link to its operation mark, if it names one of this run.
   * @returns
   * - `seekLink` alone when there is no operation link
   * - A span holding `seekLink`, a space and `operationLink` otherwise
   * @example withOperationLink(seekLink, undefined) // => seekLink
   */
  const withOperationLink = (
    seekLink: HTMLButtonElement,
    operationLink: HTMLButtonElement | undefined,
  ): HTMLButtonElement | HTMLSpanElement => {
    if (!operationLink) return seekLink
    const both = document.createElement('span')
    both.append(seekLink, ' ', operationLink)
    return both
  }
  /**
   * Builds the action that follows a browser replay's Learning summary step: its seek link, its operation link, both, or a note that no recorded evidence is linked; the Study message handler passes it to {@link sequenceView} for the learning sequence.
   * @param step - The summary step.
   * @param learning - The replay's learning summary, which holds the steps' recorded positions and operation links.
   * @param recording - The browser replay's state, whose operation marks the steps link to.
   * @returns
   * - The seek link, joined with the operation link when the step names an operation of this run, for a step with a recorded position
   * - The operation link alone for a step with no recorded position that names an operation of this run
   * - The `No recorded evidence is linked to this step.` note otherwise
   * @example learningStepAction(step, learning, recording) // => <span><button data-summary-step="amount">…</button> <button data-operation-mark="2">…</button></span>
   */
  const learningStepAction = (
    step: ReplayLearningStep,
    learning: ReplayLearningSummary,
    recording: StudyViewMessage['recording'],
  ): Node => {
    const position = learning.positions.find(
      (value) => value.stepId === step.id,
    )?.elapsedMs
    const operationLink = learningOperationLink(step.id, learning, recording)
    // A step with no recorded position either displays its hash-withheld note, links to its operation alone, or says no evidence is linked.
    if (position === undefined) {
      if (step.reference && 'captureHashRedacted' in step.reference) {
        const withheld = learningStepWithoutEvidence(
          options.captureHashWithheld,
        )
        if (!operationLink) return withheld
        const both = document.createElement('div')
        both.append(withheld, operationLink)
        return both
      }
      return operationLink ?? learningStepWithoutEvidence()
    }
    return withOperationLink(
      learningStepSeekLink(step, position),
      operationLink,
    )
  }
  const nodeHistoryPlayback = (
    action: 'play' | 'pause' | 'seek',
    positionMs?: number,
  ): void => {
    const history = current?.nodeHistory
    if (history)
      send({
        type: 'node-history-playback',
        studyId: history.header.studyId,
        action,
        ...(positionMs === undefined ? {} : { positionMs }),
      })
  }
  /**
   * The Observed moment of the selected observation, which the pause name and the selected-observation text read their saved words from.
   * @param message - The Study message.
   * @returns The moment whose id is the selected observation's, or `undefined` with no selected observation.
   * @example selectedMoment(message)?.pauseName?.text // => 'Page load · Server render · app/page.tsx:12'
   */
  const selectedMoment = (
    message: StudyViewMessage,
  ): StudyViewMessage['moments'][number] | undefined =>
    message.moments.find(
      (moment) => moment.id === message.model.observation?.id,
    )
  /**
   * The name of the pause the replay presents now, read by the selected-stop label, the announcement and the Previous and Next labels.
   * @param message - The Study message.
   * @returns The server pause's name pieces, or `undefined` for a browser pause or no selection.
   * @example selectedPauseName(message)?.text // => 'Page load · Server render · app/page.tsx:12'
   */
  const selectedPauseName = (
    message: StudyViewMessage,
  ): PauseNameParts | undefined => selectedMoment(message)?.pauseName
  /**
   * The saved sentence naming the page request the selected API server stop was tied to.
   * @param message - The Study message.
   * @returns ` · <sentence>` for a stop with one, else an empty string.
   * @example selectedApiRequestNote(message) // => " · While the API paused here, …"
   */
  const selectedApiRequestNote = (message: StudyViewMessage): string => {
    const sentence = selectedMoment(message)?.apiRequestSentence
    return sentence ? ` · ${sentence}` : ''
  }
  /**
   * The line of the page requests observed by the selected moment, which the selected-observation text shows under the line that names the moment.
   * @param message - The Study message.
   * @returns `\n` and the saved sentence after `Page requests: ` (the not-recorded sentence alone) for a moment with one, else an empty string.
   * @example selectedPageRequestsLine(message) // => "\nPage requests: No request of the page to the application was observed …"
   */
  const selectedPageRequestsLine = (message: StudyViewMessage): string => {
    const sentence = selectedMoment(message)?.pageRequestsSentence
    if (!sentence) return ''
    // The not-recorded sentence names page requests itself, so it needs no label.
    return sentence === options.pageRequests.notRecorded
      ? `\n${sentence}`
      : `\n${options.pageRequests.label}${sentence}`
  }
  /**
   * The line of how much of a text typed key by key the page had received at the selected moment.
   * @param message - The Study message.
   * @returns `\\n` and the sentence after `Typed so far: ` for a moment inside such an operation, else an empty string.
   * @example selectedTypedLine(message) // => "\\nTyped so far: Operation 1 (Type the term): the page had received …"
   */
  const selectedTypedLine = (message: StudyViewMessage): string => {
    const sentence = selectedMoment(message)?.typedSoFar
    return sentence ? `\nTyped so far: ${oneLine(sentence)}` : ''
  }
  /**
   * The line of what the run declared and did not get at the selected moment, under the page request line of the selected-observation text.
   * @param message - The Study message.
   * @returns `\\n` and the sentences after `Limits: ` for a moment with any, else an empty string.
   * @example selectedUnmetLine(message) // => "\\nLimits: Declared stop src/todo-item.tsx:8 was not reached …"
   */
  const selectedUnmetLine = (message: StudyViewMessage): string => {
    const sentence = selectedMoment(message)?.unmetSentence
    return sentence ? `\nLimits: ${oneLine(sentence)}` : ''
  }
  /**
   * The selected-observation text: the line that names the selected moment, kept on one line, and under it the page request line and the line of the run's limits there; the element keeps line breaks for that second line, so a line break saved in a quoted word must not start a row.
   * @param message - The Study message.
   * @param momentLine - The line that names the moment, with the saved words it quotes (the pause name, the API request note).
   * @returns The moment's line with each line break as one space ({@link oneLineText}), then the page request line and the limits line when the moment has them.
   * @example selectedObservationText(message, '… sent after operation 4 "Add\ninvoice" …') // => '… sent after operation 4 "Add invoice" …\nPage requests: …'
   */
  const selectedObservationText = (
    message: StudyViewMessage,
    momentLine: string,
  ): string =>
    `${oneLine(momentLine)}${selectedTypedLine(message)}${selectedPageRequestsLine(message)}${selectedUnmetLine(message)}`
  /**
   * Builds the pieces of a pause name as spans the stylesheet shrinks by priority when the pane is narrow: the state and the attribution never shrink, the name shrinks late, the path first, cut in the middle so the file and line stay.
   * @param name - The pause's name pieces.
   * @returns The spans; their text content is the whole name ({@link PauseNameParts.text}).
   * @example control.append(...pauseNameNodes(moment.pauseName))
   */
  const pauseNameNodes = (name: PauseNameParts): HTMLElement[] => {
    const piece = (className: string, value: string): HTMLElement => {
      const node = document.createElement('span')
      node.className = className
      node.textContent = value
      return node
    }
    const location = `${name.path}:${name.line}`
    const cut = location.lastIndexOf('/') + 1
    const path = piece('pause-path', '')
    path.append(
      piece('pause-path-head', location.slice(0, cut)),
      piece('pause-path-tail', location.slice(cut)),
    )
    return [
      ...(name.state ? [piece('pause-state', `${name.state} · `)] : []),
      piece('pause-kind', `${name.kind} · `),
      path,
      ...(name.attribution
        ? [piece('pause-attribution', ` · ${name.attribution}`)]
        : []),
      ...(name.declared !== undefined
        ? [piece('pause-declared', ` (declared ${name.declared})`)]
        : []),
    ]
  }
  // The pause last announced, so a state change is announced once and a repeated message says nothing.
  let announcedPauseKey: string | undefined
  /**
   * Announces the selected pause once per change: the status region says its name and time, nothing again for the same stop.
   * @param message - The Study message.
   * @param isTransportShown - Whether this pane shows the transport; a pane without it announces nothing and clears its region, so two open panes never announce the same stop.
   * @example announceSelectedPause(message, true)
   */
  const announceSelectedPause = (
    message: StudyViewMessage,
    isTransportShown: boolean,
  ): void => {
    // Only the pane that shows the transport owns the live region.
    const name = isTransportShown ? selectedPauseName(message) : undefined
    const key = name ? `${message.model.observation?.id}` : undefined
    if (key === announcedPauseKey) return
    announcedPauseKey = key
    text('pause-announcement', name ? `Selected stop: ${name.text}` : '')
  }
  /** Finds a real captured stop for toolbar stepping; never synthesizes runtime state between observations. @example recordedStep('next') */
  const recordedStep = (direction: 'previous' | 'next'): number | undefined => {
    const recording = current?.recording,
      position = recording?.presentedMs,
      range = recording?.range
    if (!range || position === undefined || recording.readiness !== 'ready')
      return
    const times = (current?.moments ?? [])
      .map((moment) => moment.elapsedMs)
      .filter(
        (time): time is number =>
          time !== undefined && time >= range.startMs && time <= range.endMs,
      )
    return direction === 'previous'
      ? times.filter((time) => time < position).sort((a, b) => b - a)[0]
      : times.filter((time) => time > position).sort((a, b) => a - b)[0]
  }
  const presentation = (
    mode: string,
    action: 'select' | 'restore' | 'save-preference',
  ): void => {
    const state = current?.presentation
    if (state && state.state !== 'applying')
      send({
        type: 'presentation',
        mode,
        action,
        presentationId: state.presentationId,
        expectedRevision: state.presentationControlRevision,
      })
  }
  const readerOptions = element('reader-options')
  let selectedContentTab: StudyViewMessage['contentTab']
  let revealedFollowedObservationId: string | undefined
  let scrolledNodeHistoryToken: number | undefined
  // The open of a test replay whose clamped texts the learner may have expanded; another open collapses them ({@link collapseShowMoreOnOpen}).
  let showMoreOpenToken: number | undefined
  let readerOptionsOpenedByLearner = false
  readerOptions.querySelector('summary')?.addEventListener('click', () => {
    readerOptionsOpenedByLearner = !readerOptions.hasAttribute('open')
  })
  let paneControlsStandBelow = false
  /**
   * Puts the pane controls where a replay's summary leaves them, folded below the explanation, and back on top of the Study pane; called for every Study message, and moves nothing while the page stays the same kind.
   * Why: region 2 of the approved image starts with the title, the sentence and the diagram; the controls stood open above them at the first replay after a window reload (seen natively).
   * They are moved in the page, not by the stylesheet, so the keyboard reaches them where they are seen.
   * @param isReplay - Whether the page is a replay's Learning summary.
   * @example placePaneControls(true)
   */
  const placePaneControls = (isReplay: boolean): void => {
    if (isReplay === paneControlsStandBelow) return
    paneControlsStandBelow = isReplay
    element(isReplay ? 'node-history' : 'study-library-line').after(
      readerOptions,
    )
    if (!isReplay) return
    readerOptions.removeAttribute('open')
    readerOptionsOpenedByLearner = false
  }
  /**
   * Opens or folds the pane controls for the page that comes; called for every Study message, and changes nothing while the tab stays the same.
   * On the Recording tab and on a narrow Live reader the captured evidence is the first visible content; the controls stay one click away, and open where the learner opened them.
   * @param contentTab - The tab the message shows.
   * @param isReplay - Whether the page is a replay's Learning summary, which keeps them folded ({@link placePaneControls}).
   * @example foldPaneControlsForTab('overview', false) // open again after a visit to Live
   */
  const foldPaneControlsForTab = (
    contentTab: StudyViewMessage['contentTab'],
    isReplay: boolean,
  ): void => {
    placePaneControls(isReplay)
    if (contentTab === selectedContentTab) return
    const showsEvidenceFirst =
      contentTab === 'recording' ||
      (contentTab === 'live' &&
        window.innerWidth <= options.compactReaderMaxWidthPx)
    if (showsEvidenceFirst && !readerOptionsOpenedByLearner)
      readerOptions.removeAttribute('open')
    const leavesLive =
      contentTab === 'overview' && selectedContentTab === 'live'
    if (leavesLive && !isReplay) readerOptions.setAttribute('open', '')
    selectedContentTab = contentTab
    readerOptionsOpenedByLearner = false
  }
  /** The fixed words the replay surfaces print now: the test catalog, or the server catalog while the message names a server replay; set at the start of each Study message ({@link useReplayWords}). */
  let replayWords: Readonly<Record<keyof typeof options.testReplay, string>> =
    options.testReplay
  const transport = element('recording-transport')
  // The shared slider of both replay families (DS-C), and the tooltip the shortcut help gave it for a recording, which it gets back when it leaves a test replay.
  const playheadInput = element('playhead') as HTMLInputElement
  const browserPlayheadTitle = playheadInput.title
  // The slider says it presents no position from the start: its accessible value is the attribute the first replay message writes, before anything else may add one (the browser transport's markup, which the golden pins, keeps its order).
  playheadInput.setAttribute('aria-valuetext', 'No recorded position presented')
  // Reserve the actual footer height, including expanded recovery details, so reading controls remain reachable; a transport this pane does not show is rendered with nothing in it and has no height.
  new ResizeObserver(() =>
    document.documentElement.style.setProperty(
      '--playback-height',
      `${transport.getBoundingClientRect().height}px`,
    ),
  ).observe(transport)
  /**
   * Brings a recovery disclosure of the transport into the transport's visible box at once; called when the learner opens Playback details or Recording error details.
   * The summary's transport scrolls inside itself and is bounded while these details are open, so what opens below its box would look like a press that did nothing. The scroll is instant (reduced motion needs no branch) and moves no focus.
   * @param disclosure - The disclosure that was opened.
   * @param keptInView - A part above the disclosure that must not leave the box for it: when the reveal pushed its top out, it comes back and the end of the disclosure is reached by scrolling.
   * @example revealInTransport(element('playback-options'), transport.querySelector('.playback-row'))
   */
  const revealInTransport = (
    disclosure: HTMLElement,
    keptInView?: Element | null,
  ): void => {
    disclosure.scrollIntoView({ block: 'nearest' })
    if (
      keptInView &&
      keptInView.getBoundingClientRect().top <
        transport.getBoundingClientRect().top
    )
      keptInView.scrollIntoView({ block: 'nearest' })
  }
  // Playback details open right under the controls, so Play and the playhead stay with them; the error details can be longer than the box and are shown from their summary.
  const playbackOptions = element('playback-options'),
    playbackDiagnostics = element('playback-diagnostics')
  playbackOptions.addEventListener('toggle', () => {
    if (playbackOptions.hasAttribute('open'))
      revealInTransport(
        playbackOptions,
        transport.querySelector('.playback-row'),
      )
  })
  playbackDiagnostics.addEventListener('toggle', () => {
    if (playbackDiagnostics.hasAttribute('open'))
      revealInTransport(playbackDiagnostics)
  })
  const strip = document.querySelector<HTMLElement>('.live-strip')
  // The sticky bars this page has: the live strip (a replay's transport is the shared one, fixed or in the bottom panel).
  const stickyBars = [strip].filter((bar): bar is HTMLElement => bar !== null)
  // Oversized sticky controls must not hide keyboard focus at narrow widths or enlarged text.
  // A bar taller than the fraction of the pane flows with the page instead, and the focus scroll room counts the bars that stay.
  const adaptStrip = (): void => {
    let stickyHeight = 0
    for (const bar of stickyBars) {
      const height = bar.getBoundingClientRect().height
      bar.classList.toggle(
        'flowing',
        height > window.innerHeight * options.maxStickyFraction,
      )
      if (getComputedStyle(bar).position === 'sticky') stickyHeight += height
    }
    // Native focus scrolling must leave room for the visible sticky bars and their outline.
    document.documentElement.style.setProperty(
      '--codebook-sticky-height',
      `${stickyHeight}px`,
    )
  }
  // One observer measures every bar again when any of them changes size.
  const stickyBarObserver = new ResizeObserver(adaptStrip)
  for (const bar of stickyBars) stickyBarObserver.observe(bar)
  window.addEventListener('resize', adaptStrip)
  document.addEventListener('click', (event) => {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('button')
        : null
    if (!target || (target instanceof HTMLButtonElement && target.disabled))
      return
    // The selected event's control, a figure's row at the playhead and the Inspect of a stop already shown in the native debugger stay focusable, and send nothing.
    if (isIdleMoment(target)) return
    if (target.dataset.nodeHistorySequence && current?.nodeHistory) {
      // A summary step's action selects its event and that step (DS21); an Inspect selects the stop in the native debugger.
      send(
        target.dataset.inspectNodeHistoryStop ||
          target.id === 'node-history-inspect'
          ? {
              type: 'node-history-stop',
              studyId: current.nodeHistory.header.studyId,
              sequence: Number(target.dataset.nodeHistorySequence),
            }
          : {
              type: 'node-history-event',
              studyId: current.nodeHistory.header.studyId,
              sequence: Number(target.dataset.nodeHistorySequence),
              ...(target.dataset.nodeStep
                ? { stepId: target.dataset.nodeStep }
                : {}),
            },
      )
    } else if (isMarkedMoment(target))
      // An operation mark, a Learning summary step or a figure's press moves the replay to the moment it stands for.
      seekToMarkedMoment(target)
    else if (
      target.dataset.presentation === 'restore' ||
      target.dataset.presentation === 'save-preference'
    ) {
      if (current?.presentation)
        presentation(current.presentation.mode, target.dataset.presentation)
    } else if (target.dataset.action) {
      if (target.classList.contains('link')) {
        visited.add(target.dataset.action)
        target.classList.add('visited')
        api.setState({ visited: [...visited] })
      }
      send({ type: 'action', action: target.dataset.action })
    } else if (target.dataset.playback)
      playTransportControl(target.dataset.playback)
    else if (target.dataset.tab) send({ type: 'tab', tab: target.dataset.tab })
    else if (target.dataset.item)
      send({ type: 'select', itemId: target.dataset.item })
  })
  element('understood').addEventListener('change', (event) => {
    if (!(event.target instanceof HTMLInputElement)) return
    const understood = event.target.checked
    event.target.checked =
      current?.model.selectedUnderstanding.understood ?? false
    // Keep pending writes focusable while rejecting repeated keyboard/pointer input until the host settles.
    if (
      !current ||
      current.saving ||
      current.loading ||
      !current.model.selectedUnderstanding.known ||
      event.target.getAttribute('aria-disabled') === 'true'
    )
      return
    event.target.setAttribute('aria-disabled', 'true')
    send({ type: 'understanding', understood })
  })
  element('node-history-understood').addEventListener('change', (event) => {
    if (!(event.target instanceof HTMLInputElement)) return
    const understood = event.target.checked
    event.target.checked =
      current?.nodeHistoryLearningDecision?.understood ?? false
    if (
      !current?.nodeHistory ||
      current.loading ||
      event.target.getAttribute('aria-disabled') === 'true'
    )
      return
    event.target.setAttribute('aria-disabled', 'true')
    send({
      type: 'node-history-understanding',
      studyId: current.nodeHistory.header.studyId,
      understood,
    })
  })
  element('studies').addEventListener('change', (event) => {
    if (!(event.target instanceof HTMLSelectElement) || !event.target.value)
      return
    chooseSavedStudy(event.target.value)
  })
  element('delete-study').addEventListener('click', () => {
    const target = removalTargetOf(current ? chosenStudy(current) : undefined)
    const fields = removalMessageFields(target)
    // The button stays focusable while it cannot be used, so its reason can be read; it then sends nothing.
    if (
      element('delete-study').getAttribute('aria-disabled') === 'true' ||
      !fields
    )
      return
    const request = ++removalRequestCount
    removalRequest = { request, started: false }
    send({
      type: 'delete-study',
      ...fields,
      removalRequest: request,
    })
  })
  element('copy-study-files').addEventListener('click', () => {
    const target =
      filesDisclosureTarget ??
      removalTargetOf(current ? chosenStudy(current) : undefined)
    const fields = removalMessageFields(target)
    if (!fields) return
    // Emptied at the press: the host's answer then changes the line also when it reads like the answer before, so a second copy is confirmed again.
    showCopyOutcome('', false)
    send({
      type: 'copy-study-files',
      ...fields,
    })
  })
  element('study-files').addEventListener('toggle', () => {
    if (!element('study-files').hasAttribute('open')) {
      showCopyOutcome('', false)
      emptyStudyFiles()
      // Closing ends the request, answered or not: a closed disclosure takes no answer in, so a request kept open across the close would still count as owed when the learner opens it again, and nothing would be asked. Opening asks the host again; an earlier refusal does not stand in for the answer.
      filesRequest = undefined
      return
    }
    const target = filesDisclosureTarget
    if (!current || !target) return
    followStudyFiles(current, target, true)
    showStudyFilesAnswer(current, target)
  })
  // Retry storage / refresh beside a refusal asks for the files again with the Study message that follows the press.
  element('study-files').addEventListener('click', (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest('[data-action="retry"]')
    )
      forgetFilesRefusal()
  })
  element('node-history-previous').addEventListener('click', () => {
    if (current?.nodeHistory && (current.nodeHistoryPage ?? 0) > 0)
      send({
        type: 'node-history-page',
        studyId: current.nodeHistory.header.studyId,
        page: current.nodeHistoryPage! - 1,
      })
  })
  element('node-history-next').addEventListener('click', () => {
    if (
      current?.nodeHistory &&
      (current.nodeHistoryPage ?? 0) + 1 < (current.nodeHistoryPageCount ?? 0)
    )
      send({
        type: 'node-history-page',
        studyId: current.nodeHistory.header.studyId,
        page: (current.nodeHistoryPage ?? 0) + 1,
      })
  })
  /**
   * Asks the host to move the test replay to the previous or next event, or stop (DS12); sent by the transport's Previous stop, Next stop, Previous event and Next event.
   * @param direction - Which way to move.
   * @param unit - `stop` moves to a stop, `event` to any event.
   * @example stepTestReplay('next', 'stop')
   */
  const stepTestReplay = (
    direction: 'previous' | 'next',
    unit: 'event' | 'stop',
  ): void => {
    if (current?.nodeHistory)
      send({
        type: 'node-history-step',
        studyId: current.nodeHistory.header.studyId,
        direction,
        unit,
      })
  }
  /**
   * Asks the host to select one event of the test replay by its sequence, as the event list does; sent by the shared transport's Replay from start, Home and End (DS-C), so several events at one time never skip the first.
   * @param sequence - The event's sequence, from the host's whole-history projection.
   * @example selectTestReplayEvent(current.nodeHistoryPlayback.firstSequence)
   */
  const selectTestReplayEvent = (sequence: number | undefined): void => {
    if (current?.nodeHistory && sequence !== undefined)
      send({
        type: 'node-history-event',
        studyId: current.nodeHistory.header.studyId,
        sequence,
      })
  }
  /**
   * Runs a shared transport control for the replay family the page shows (DS-C): a test replay's moves by event and stop, a browser recording's seeks and Play; called by the page's click handler for a `data-playback` button.
   * @param control - The button's `data-playback` value: `start`, `previous`, `next`, `play` or `pause`.
   * @example playTransportControl('next') // a test replay: node-history-step to the next stop
   */
  const playTransportControl = (control: string): void => {
    if (current?.replayFamily === 'test') playTestReplayControl(control)
    else playBrowserReplayControl(control)
  }
  /** Says where a browser recording's transport button leads: its first millisecond, or the recorded stop that way; called by {@link playBrowserReplayControl}. @example browserReplayPositionOf('start') // => 0 */
  const browserReplayPositionOf = (control: string): number | undefined => {
    if (control === 'start') return current?.recording?.range?.startMs
    return control === 'previous' || control === 'next'
      ? recordedStep(control)
      : undefined
  }
  /**
   * Runs a shared transport control for a browser recording: Replay from start seeks the range's start, Previous and Next seek the recorded stop that way, Play and Pause play; called by {@link playTransportControl}.
   * @param control - The button's `data-playback` value.
   * @example playBrowserReplayControl('start') // seeks the recording's first millisecond
   */
  const playBrowserReplayControl = (control: string): void => {
    if (control === 'play' || control === 'pause') {
      playback(control)
      return
    }
    const position = browserReplayPositionOf(control)
    if (position !== undefined) playback('seek', position)
  }
  /**
   * Carries out a shared transport button for a test replay (DS-C): Replay from start selects the first event, Previous and Next recorded stop step by stop, and Play or Pause runs the test replay's playback; called by {@link playTransportControl} while the page shows a test replay.
   * @param control - The button's `data-playback` value.
   * @example playTestReplayControl('start')
   */
  const playTestReplayControl = (control: string): void => {
    if (control === 'start')
      selectTestReplayEvent(current?.nodeHistoryPlayback?.firstSequence)
    else if (control === 'previous' || control === 'next')
      stepTestReplay(control, 'stop')
    else if (control === 'play' || control === 'pause')
      nodeHistoryPlayback(control)
  }
  /**
   * Draws the operation marks again when the row is no longer as wide as the width they stand on; called by the row's resize observer when the pane's width changes, and by the Study message handler once the content is shown, before the page reports the message rendered.
   * A page's first Study message arrives while its content is hidden, so {@link renderOperationRow} measures a row of no width and stacks every mark at the row's start; the resize observer would place them only at the next frame, after the page had reported the message rendered.
   * @example fitOperationRowToWidth() // marks placed on a hidden row of 0 px are placed again on the shown row's 272 px
   */
  const fitOperationRowToWidth = (): void => {
    // A hidden row keeps no input, so there are no marks to place.
    if (!lastOperationRow) return
    const width = Math.round(
      element('operation-row').getBoundingClientRect().width,
    )
    if (width === lastOperationRow.rowWidthPx) return
    renderOperationRow(
      lastOperationRow.recording,
      lastOperationRow.isTransportShown,
      lastOperationRow.selectedHistoryGap,
    )
  }
  // The marks stand at pixel places of the row's width, which changes with the pane's width.
  new ResizeObserver(fitOperationRowToWidth).observe(element('operation-row'))
  element('previous-operation').addEventListener('click', () => {
    const target = operationStep('previous')
    if (target) seekToOperation(target.index)
  })
  element('next-operation').addEventListener('click', () => {
    const target = operationStep('next')
    if (target) seekToOperation(target.index)
  })
  element('previous-event').addEventListener('click', () =>
    stepTestReplay('previous', 'event'),
  )
  element('next-event').addEventListener('click', () =>
    stepTestReplay('next', 'event'),
  )
  // Only a moved thumb holds the playhead: a press without a drag fires no input and no change, and must not stop it from following later seeks.
  element('playhead').addEventListener('input', () => {
    scrubbing = true
    // Assistive technology hears the test time under the thumb while it moves, before the host answers the seek.
    if (current?.replayFamily === 'test')
      describeTestReplayPlayhead(Number(playheadInput.value), '')
  })
  // A scrub that ends without a change event (focus lost, pointer cancelled) releases the playhead and restores the confirmed readout if scrubbing had moved it.
  for (const scrubEnd of ['blur', 'pointercancel'])
    element('playhead').addEventListener(scrubEnd, () => {
      if (!scrubbing) return
      scrubbing = false
      if (current?.replayFamily === 'test')
        renderTestReplayPlayhead(
          current.nodeHistoryPlayback,
          current.nodeHistoryEventCount ?? 0,
        )
    })
  element('playhead').addEventListener('change', (event) => {
    scrubbing = false
    if (!(event.target instanceof HTMLInputElement)) return
    // A test replay's drag seeks its recorded test time; with no time range (every event at one time) there is no time to seek (DS-C).
    if (current?.replayFamily === 'test') {
      const playbackState = current.nodeHistoryPlayback
      if (
        playbackState?.startMs !== undefined &&
        playbackState.endMs !== undefined &&
        playbackState.endMs > playbackState.startMs
      )
        nodeHistoryPlayback('seek', Number(event.target.value))
      else
        renderTestReplayPlayhead(
          playbackState,
          current.nodeHistoryEventCount ?? 0,
        )
      return
    }
    playback('seek', Number(event.target.value))
  })
  /** The keys the shared slider handles itself, for both families (C2). */
  const timelineKeys = [
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'PageUp',
    'PageDown',
    'Home',
    'End',
  ]
  /**
   * Says whether a keydown on the shared slider is one the page handles: one of its keys, with no modifier, outside IME composition and not handled already (C2).
   * @param event - The keydown.
   * @returns `true` when the slider's own handler moves the replay for this key.
   * @example isTimelineKey(new KeyboardEvent('keydown', { key: 'End' })) // => true
   */
  const isTimelineKey = (event: Event): event is KeyboardEvent =>
    event instanceof KeyboardEvent &&
    !event.defaultPrevented &&
    !event.isComposing &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    timelineKeys.includes(event.key)
  /**
   * Says whether a keydown on the shared slider is one of its keys pressed with a modifier, or one already handled, outside IME composition; read by the slider's keydown listener, which moves a test replay by none of these and holds back the native step they would take (C2).
   * @param event - The keydown.
   * @returns `true` for Shift, Control, Alt or Meta with a slider key, and for a slider key whose default an earlier listener prevented.
   * @example isTimelineChord(new KeyboardEvent('keydown', { key: 'End', ctrlKey: true })) // => true
   */
  const isTimelineChord = (event: Event): boolean =>
    event instanceof KeyboardEvent &&
    !event.isComposing &&
    timelineKeys.includes(event.key) &&
    (event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey)
  /**
   * Moves a test replay for a key on the shared slider (C2, DS-C): arrows step by event and Page keys by stop (Page Up forward, as for a recording), Home and End select the first and last event by sequence; a time step would land on the same event again, as a test replay's seek selects the event at or before the time. Called by the slider's one keydown listener while it shows a test replay.
   * @param key - The key, one of {@link timelineKeys}.
   * @example moveTestReplayByKey('ArrowRight')
   */
  const moveTestReplayByKey = (key: string): void => {
    const forward = ['ArrowRight', 'ArrowUp', 'PageUp'].includes(key)
    const playbackState = current?.nodeHistoryPlayback
    if (key === 'Home') selectTestReplayEvent(playbackState?.firstSequence)
    else if (key === 'End') selectTestReplayEvent(playbackState?.lastSequence)
    else
      stepTestReplay(
        forward ? 'next' : 'previous',
        key.startsWith('Page') ? 'stop' : 'event',
      )
  }
  // One listener reads the family shown when the key is pressed, so a family change with the slider focused uses no stale handler (DS-C).
  element('playhead').addEventListener('keydown', (event) => {
    // A test replay's slider has no time step of its own: a chord of its keys moves nothing, and the native step it would take is held back (C2).
    if (current?.replayFamily === 'test' && isTimelineChord(event)) {
      event.preventDefault()
      return
    }
    if (!isTimelineKey(event)) return
    if (current?.replayFamily === 'test') {
      event.preventDefault()
      moveTestReplayByKey(event.key)
      return
    }
    if (!current?.recording?.range) return
    event.preventDefault()
    const { startMs, endMs } = current.recording.range,
      position = current.recording.presentedMs ?? startMs
    const distance = event.key.startsWith('Page')
      ? options.pageStepMs
      : options.secondMs
    const forward = ['ArrowRight', 'ArrowUp', 'PageUp'].includes(event.key)
    playback(
      'seek',
      event.key === 'Home'
        ? startMs
        : event.key === 'End'
          ? endMs
          : Math.min(
              endMs,
              Math.max(startMs, position + (forward ? distance : -distance)),
            ),
    )
  })
  document
    .querySelector('[role="tablist"]')
    ?.addEventListener('keydown', (event) => {
      if (
        !(event instanceof KeyboardEvent) ||
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)
      )
        return
      event.preventDefault()
      const tabs = ['overview', 'live', 'recording'],
        selected = tabs.indexOf(
          current?.contentTab ?? current?.model.selection.tab ?? 'overview',
        )
      const tab =
        event.key === 'Home'
          ? tabs[0]
          : event.key === 'End'
            ? tabs.at(-1)
            : tabs[
                (selected +
                  (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) %
                  tabs.length
              ]
      document.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)?.focus()
      send({ type: 'tab', tab })
    })

  /** Names only known controls for panel replacement; captures no HTML or executable selector. @example focusLocator(keyboardControl()) */
  const focusLocator = (
    target: Element | null | undefined,
  ): PresentationReadingPose['focus'] => {
    if (!(target instanceof HTMLElement) || target === document.body) return
    const id = options.focusIds.find((id) => id === target.id)
    if (id) return { kind: 'id', id }
    const detail = options.readingDetails.find(
      (id) => id === target.parentElement?.id,
    )
    if (target.tagName === 'SUMMARY' && detail)
      return { kind: 'summary', id: detail }
    const action = options.focusActions.find(
      (action) => action === target.dataset.action,
    )
    if (action)
      return {
        kind: 'action',
        action,
        index: Array.from(document.querySelectorAll('[data-action]'))
          .filter(
            (element) =>
              element instanceof HTMLElement &&
              element.dataset.action === action,
          )
          .indexOf(target),
      }
    if (
      target.dataset.presentation === 'restore' ||
      target.dataset.presentation === 'save-preference'
    )
      return { kind: 'presentation', action: target.dataset.presentation }
    if (target.dataset.playback === 'start') return { kind: 'playback-start' }
    if (target.dataset.summaryStep)
      return { kind: 'summary-step', id: target.dataset.summaryStep }
    const region = target.parentElement?.id
    if (target.dataset.item && (region === 'flow' || region === 'moments'))
      return {
        kind: 'item',
        region,
        itemId: target.dataset.item,
        observationId: target.dataset.observation,
      }
  }
  /** Resolves semantic reading controls after model rendering, without interpolating captured selectors. @example resolveFocus(pose.focus) */
  const resolveFocus = (
    focus: PresentationReadingPose['focus'],
  ): HTMLElement | undefined => {
    if (!focus) return
    if (focus.kind === 'id')
      return (
        document.getElementById(
          focus.id === 'presentation-mode' ? 'interpretations' : focus.id,
        ) ?? undefined
      )
    if (focus.kind === 'summary')
      return (
        document.getElementById(focus.id)?.querySelector('summary') ?? undefined
      )
    if (focus.kind === 'action')
      return Array.from(
        document.querySelectorAll<HTMLElement>('[data-action]'),
      ).filter((element) => element.dataset.action === focus.action)[
        focus.index
      ]
    if (focus.kind === 'presentation')
      return Array.from(
        document.querySelectorAll<HTMLElement>('[data-presentation]'),
      ).find((element) => element.dataset.presentation === focus.action)
    if (focus.kind === 'playback-start')
      return (
        document.querySelector<HTMLElement>('[data-playback="start"]') ??
        undefined
      )
    if (focus.kind === 'summary-step')
      return Array.from(
        document.querySelectorAll<HTMLElement>('[data-summary-step]'),
      ).find((element) => element.dataset.summaryStep === focus.id)
    // Old reading poses retain a useful focus destination after the duplicate value surface is removed.
    if (focus.kind === 'values') return element('interpretations')
    return Array.from(
      document
        .getElementById(focus.region)
        ?.querySelectorAll<HTMLElement>('[data-item]') ?? [],
    ).find(
      (element) =>
        element.dataset.item === focus.itemId &&
        element.dataset.observation === focus.observationId,
    )
  }
  /** Binds capture/restore to the currently rendered learning item and admitted mode operation. @example matchesPose(request) */
  const matchesPose = (
    request: PresentationPoseCapture | PresentationPoseRestore,
  ): boolean =>
    Boolean(
      current &&
      current.revision === request.revision &&
      current.model.selection.itemId === request.itemId &&
      current.model.source.hash === request.sourceHash &&
      current.model.selection.studyId === request.studyId &&
      current.model.observation?.id === request.observationId &&
      (current.contentTab ?? current.model.selection.tab) ===
        request.contentTab &&
      current.presentation?.state === 'applying' &&
      current.presentation.presentationId === request.presentationId &&
      current.presentation.presentationControlRevision ===
        request.expectedRevision,
    )
  /** Captures bounded reading data for the host only after its exact model is displayed. @example capturePose(request) */
  const capturePose = (request: PresentationPoseCapture): void => {
    if (!installFocus || !matchesPose(request)) return
    const anchorId = options.readingAnchors.find((id) => {
      const candidate = element(id)
      return (
        candidate.offsetHeight > 0 &&
        candidate.getBoundingClientRect().bottom > 0
      )
    })
    // While the learner is away the keyboard's place is the control the pane was left at: the active element is the page body then.
    const anchor = anchorId ? element(anchorId) : undefined,
      focus = focusLocator(keyboardControl())
    // A focused control the pose cannot name ends the capture; a control the learner left that it cannot name is only not carried over.
    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body &&
      !focus
    ) {
      api.postMessage({
        type: 'presentation-pose-invalidated',
        captureId: request.captureId,
      })
      return
    }
    const pose: PresentationReadingPose = {
      anchorId,
      fraction: anchor
        ? Math.max(0, -anchor.getBoundingClientRect().top) / anchor.offsetHeight
        : 0,
      leadingOffsetPx: anchor
        ? Math.max(0, anchor.getBoundingClientRect().top)
        : 0,
      scrollY: Math.max(0, window.scrollY),
      valuesScrollLeft: 0,
      expanded: options.readingDetails.filter(
        (id) =>
          element(id) instanceof HTMLDetailsElement &&
          element(id).hasAttribute('open'),
      ),
      visited: options.readingVisited.filter((action) => visited.has(action)),
      focus,
    }
    poseTransaction = {
      request,
      inputRevision,
      invalidated: false,
      restoring: false,
    }
    api.postMessage({ ...request, type: 'presentation-pose', pose })
  }
  /**
   * Gives the control a pose names the keyboard; called by {@link restorePose} once the pose's page is rendered.
   * Restoring reading context never focuses a different native pane: a document that does not have the focus (the pane's document was replaced while the learner was away) keeps the control as the one the learner left ({@link holdAsLeft}), so the learner's return to the pane gives it the keyboard under the pane's rules for a left control.
   * @param target - The control the pose names, if it names one.
   * @returns `false` only when the document has the focus and the control did not take it; `true` otherwise, also for a pose that names no control.
   * @example if (!placePoseFocus(resolveFocus(pose.focus))) reject()
   */
  const placePoseFocus = (target: HTMLElement | undefined): boolean => {
    if (!target) return true
    if (!document.hasFocus()) {
      holdAsLeft(target)
      return true
    }
    target.focus({ preventScroll: true })
    return document.activeElement === target
  }
  /** Restores a same-item pose once after replacement/layout; later learner input invalidates the queued animation frame. @example restorePose(message) */
  const restorePose = (message: PresentationPoseRestore): void => {
    if (!installFocus || !matchesPose(message)) return
    const reject = (): void =>
      api.postMessage({
        type: 'presentation-pose-invalidated',
        captureId: message.captureId,
      })
    if (
      poseTransaction?.restoring &&
      poseTransaction.request.captureId === message.captureId
    )
      return
    // A fresh renderer may adopt one host-owned pose only before any learner input in that document.
    if (
      poseTransaction
        ? poseTransaction.invalidated ||
          poseTransaction.request.captureId !== message.captureId ||
          poseTransaction.inputRevision !== inputRevision
        : inputRevision !== 0
    ) {
      reject()
      return
    }
    poseTransaction ??= {
      request: { ...message, type: 'capture-presentation-pose' },
      inputRevision,
      invalidated: false,
      restoring: false,
    }
    poseTransaction.restoring = true
    const transaction = poseTransaction,
      pose = message.pose
    for (const id of options.readingDetails) {
      const details = element(id)
      if (details instanceof HTMLDetailsElement)
        details.open = pose.expanded.includes(id)
    }
    visited.clear()
    for (const action of pose.visited) visited.add(action)
    api.setState({ visited: [...visited] })
    for (const link of Array.from(
      document.querySelectorAll<HTMLButtonElement>('.link[data-action]'),
    ))
      link.classList.toggle('visited', visited.has(link.dataset.action ?? ''))
    requestAnimationFrame(() => {
      if (
        !matchesPose(message) ||
        transaction !== poseTransaction ||
        transaction.invalidated ||
        transaction.inputRevision !== inputRevision
      ) {
        reject()
        return
      }
      const target = resolveFocus(pose.focus),
        anchor = pose.anchorId ? document.getElementById(pose.anchorId) : null
      if (
        (pose.focus && !target) ||
        (pose.anchorId && (!anchor || !anchor.offsetHeight))
      ) {
        reject()
        return
      }
      if (!placePoseFocus(target)) {
        reject()
        return
      }
      window.scrollTo({
        top:
          pose.scrollY === 0
            ? 0
            : anchor
              ? window.scrollY +
                anchor.getBoundingClientRect().top +
                pose.fraction * anchor.offsetHeight -
                pose.leadingOffsetPx
              : pose.scrollY,
        behavior: 'instant',
      })
      api.postMessage({
        type: 'presentation-pose-restored',
        captureId: message.captureId,
      })
    })
  }
  type SavedStudyEntry = StudyViewMessage['studies'][number]
  type StudyRemoval = StudyViewMessage['studyRemoval']
  type RemovalTarget = { studyId: string; profile?: NodeHistoryProfile }
  /** Discriminated selection target so duplicate `studyId` values across browser studies and non-browser profiles stay distinct across re-renders. */
  type ChoiceTarget =
    | { kind: 'browser'; studyId: string }
    | { kind: 'node'; studyId: string; profile: NodeHistoryProfile }
  /** Narrows a string to a non-browser history profile, or `undefined` for browser profiles. */
  const toNodeProfile = (
    value: string | undefined,
  ): NodeHistoryProfile | undefined => {
    switch (value) {
      case 'node-test':
      case 'node-server':
      case 'chrome-extension':
      case 'node-script':
      case 'rust-test':
      case 'rust-bin':
      case 'swift-test':
      case 'bash-script':
        return value
      default:
        return undefined
    }
  }
  /** Returns the non-browser history profile of a Saved studies entry, or `undefined` for browser studies. */
  const nodeProfileOf = (
    entry: SavedStudyEntry | undefined,
  ): NodeHistoryProfile | undefined =>
    entry?.format === 'node-test-history'
      ? toNodeProfile(entry.profile)
      : undefined
  /** Builds a discriminated choice target from a Saved studies entry. */
  const choiceTargetOfEntry = (entry: SavedStudyEntry): ChoiceTarget => {
    const profile = nodeProfileOf(entry)
    return profile
      ? { kind: 'node', studyId: entry.id, profile }
      : { kind: 'browser', studyId: entry.id }
  }
  /** Builds a removal target from a Saved studies entry. */
  const removalTargetOf = (
    entry: SavedStudyEntry | undefined,
  ): RemovalTarget | undefined =>
    entry ? { studyId: entry.id, profile: nodeProfileOf(entry) } : undefined
  /** Builds the studyId, optional profile, and targetKind payload fields for delete-study and copy-study-files messages. */
  const removalMessageFields = (
    target: RemovalTarget | undefined,
  ):
    | {
        studyId: string
        profile?: NodeHistoryProfile
        targetKind?: 'browser' | 'node'
      }
    | undefined => {
    if (target)
      return {
        studyId: target.studyId,
        ...(target.profile ? { profile: target.profile } : {}),
        targetKind: target.profile ? 'node' : 'browser',
      }
    const fallbackId = chosenStudyId()
    return fallbackId ? { studyId: fallbackId } : undefined
  }
  /** Checks whether two choice targets identify the exact same browser study or non-browser profile replay. */
  const sameChoiceTarget = (
    left: ChoiceTarget | undefined,
    right: ChoiceTarget | undefined,
  ): boolean => {
    if (!left || !right || left.kind !== right.kind) return false
    if (left.studyId !== right.studyId) return false
    return (
      left.kind === 'browser' ||
      (right.kind === 'node' && left.profile === right.profile)
    )
  }
  /** Checks whether a Saved studies catalog entry matches a choice target. */
  const entryMatchesChoiceTarget = (
    study: SavedStudyEntry,
    target: ChoiceTarget,
  ): boolean => sameChoiceTarget(choiceTargetOfEntry(study), target)
  /** Reads the currently selected `<option>` as a discriminated choice target, or `undefined` when empty. */
  const selectedOptionTarget = (
    studies: HTMLSelectElement,
  ): ChoiceTarget | undefined => {
    if (!studies.value) return undefined
    const selected = studies.selectedOptions[0]
    if (selected?.dataset.studyFormat === 'node-test-history') {
      const profile = toNodeProfile(selected.dataset.studyProfile)
      if (profile) return { kind: 'node', studyId: studies.value, profile }
    }
    return { kind: 'browser', studyId: studies.value }
  }
  /** Builds the lookup key used in `message.studyFiles` for a removal target (profile-scoped for non-browser replays). */
  const studyFilesKey = (target: RemovalTarget): string =>
    target.profile ? `${target.profile}:${target.studyId}` : target.studyId
  /** Reads the entry chosen in the Saved studies list; empty when none is. @example chosenStudyId() // => 'window_run' */
  const chosenStudyId = (): string => {
    const studies = element('studies')
    return studies instanceof HTMLSelectElement ? studies.value : ''
  }
  /** Resolves the exact chosen Saved studies entry, using the selected option's profile and format metadata when multiple profiles share an id. */
  const chosenStudy = (
    message: StudyViewMessage,
  ): SavedStudyEntry | undefined => {
    const studies = element('studies')
    if (!(studies instanceof HTMLSelectElement) || !studies.value)
      return undefined
    const selected = studies.selectedOptions[0]
    const format = selected?.dataset.studyFormat
    const profile = selected?.dataset.studyProfile
    if (format === undefined && profile === undefined)
      return message.studies.find((study) => study.id === studies.value)
    return message.studies.find(
      (study) =>
        study.id === studies.value &&
        (format === undefined || study.format === format) &&
        (profile === undefined || (study.profile ?? '') === profile),
    )
  }
  /** Says whether an entry cannot be opened; both browser studies and unavailable non-browser replays can still be chosen for deletion or Remove by hand. @example cannotBeOpened(staleEntry) // => true */
  const cannotBeOpened = (entry: SavedStudyEntry | undefined): boolean =>
    entry?.metadata === 'unavailable'
  /** Says whether an entry that cannot be opened is a browser study whose catalog checkpoint Retry storage / refresh may repair. Non-browser replays have no browser catalog checkpoint to repair. @example canBeRepaired(staleEntry) // => true */
  const canBeRepaired = (entry: SavedStudyEntry | undefined): boolean =>
    cannotBeOpened(entry) &&
    entry?.format !== 'node-test-history' &&
    Boolean(entry?.reason) &&
    entry?.format !== 'newer'
  /** Keeps an entry that cannot be opened as this pane's choice: nothing is loaded, the host is not asked, and the outcome of an earlier removal gives way. @example chooseUnopenable(staleEntry) */
  const chooseUnopenable = (entry: SavedStudyEntry): void => {
    unopenableChoice = choiceTargetOfEntry(entry)
    dismissedRemoval = JSON.stringify(current?.studyRemoval)
    if (current) renderStudyRemoval(current)
  }
  /** Asks the host to open a chosen entry under a new request number and remembers the choice until the host shows it or answers that number; the delete button waits at once, because until then a delete would name the study shown before. @example askHostToOpen(target) */
  const askHostToOpen = (target: ChoiceTarget): void => {
    const requestId = ++openRequestCount
    openingChoice = { target, requestId }
    send({
      type: target.kind === 'node' ? 'node-history' : 'history',
      studyId: target.studyId,
      ...(target.kind === 'node' ? { profile: target.profile } : {}),
      openRequest: requestId,
    })
    if (current) renderStudyRemoval(current)
  }
  /** Follows the learner's choice in the Saved studies list: an entry that cannot be opened is only chosen, any other is opened by the host and remembered until the host shows it. @example chooseSavedStudy(entry.id) */
  const chooseSavedStudy = (studyId: string): void => {
    const entry = current ? chosenStudy(current) : undefined
    openingChoice = undefined
    if (entry && cannotBeOpened(entry)) {
      chooseUnopenable(entry)
      return
    }
    unopenableChoice = undefined
    askHostToOpen(
      entry ? choiceTargetOfEntry(entry) : { kind: 'browser', studyId },
    )
  }
  /** Names the saved study or non-browser replay the host shows, preserving exact profile identity across duplicate ids. */
  const shownTarget = (message: StudyViewMessage): ChoiceTarget | undefined => {
    if (message.nodeHistory)
      return {
        kind: 'node',
        studyId: message.nodeHistory.header.studyId,
        profile: message.nodeReplayProfile ?? 'node-test',
      }
    const studyId = message.model.selection.studyId
    return studyId ? { kind: 'browser', studyId } : undefined
  }
  /** Says whether a Study message ends the wait for the entry this pane asked for: the host shows that exact target, or it left the list. An open that ended without showing the entry is answered by the host's reply instead, which {@link settleOpenRequest} follows. */
  const openingSettled = (
    choice: NonNullable<typeof openingChoice>,
    message: StudyViewMessage,
  ): boolean =>
    sameChoiceTarget(shownTarget(message), choice.target) ||
    !message.studies.some((study) =>
      entryMatchesChoiceTarget(study, choice.target),
    )
  /** Keeps or forgets the entry this pane asked the host to open, on every Study message before the list's value is set. @example followOpeningChoice(message) */
  const followOpeningChoice = (message: StudyViewMessage): void => {
    const choice = openingChoice
    if (choice && openingSettled(choice, message)) openingChoice = undefined
  }
  /** Names the entry this pane keeps chosen whatever the host shows: one that cannot be opened, else one the host is still opening, so the list never falls back to the study shown before. */
  const keptChoice = (): ChoiceTarget | undefined =>
    unopenableChoice ?? openingChoice?.target
  /** Returns `target` while the list holds that exact entry, else `undefined` so a removed entry selects the placeholder rather than a sibling profile sharing its id. */
  const listedTargetOrNone = (
    message: StudyViewMessage,
    target: ChoiceTarget | undefined,
  ): ChoiceTarget | undefined =>
    target &&
    message.studies.some((study) => entryMatchesChoiceTarget(study, target))
      ? target
      : undefined
  /** Selects the exact matching `<option>` for `target` (never snapping across duplicate-id profiles or browser/non-browser families), or clears selection to `""` when absent. */
  const selectMatchingOption = (
    studies: HTMLSelectElement,
    target: ChoiceTarget | undefined,
  ): void => {
    if (!target) {
      studies.value = ''
      return
    }
    const exact = Array.from(studies.options).find((opt) => {
      if (opt.value !== target.studyId) return false
      return target.kind === 'node'
        ? opt.dataset.studyFormat === 'node-test-history' &&
            opt.dataset.studyProfile === target.profile
        : opt.dataset.studyFormat !== 'node-test-history'
    })
    if (exact) exact.selected = true
    else studies.value = ''
  }
  /**
   * Puts the Saved studies list on the entry this pane keeps chosen, else on the entry the host shows (none while the reader is closed), and renders the delete control for it.
   * Called on every Study message after the list's options are set, and when the host answers this pane's open request.
   * @param message - The current Study message.
   * @param fallback - The list's prior choice target when neither this pane nor the host names an entry.
   */
  const showChosenEntry = (
    message: StudyViewMessage,
    fallback: ChoiceTarget | undefined,
  ): void => {
    const studies = element('studies')
    if (!(studies instanceof HTMLSelectElement)) return
    // A closed reader keeps its selection for the next Open Study Workspace but shows nothing: naming it would make choosing it again fire no `change`.
    const shownOrFallback = message.readerClosed
      ? undefined
      : (shownTarget(message) ?? fallback)
    const target = listedTargetOrNone(message, keptChoice() ?? shownOrFallback)
    selectMatchingOption(studies, target)
    renderStudyRemoval(message)
  }
  /** Follows the host's reply to an open request: when it names the request this pane still waits for, the open ended without showing the entry (refused, discarded or failed), so the list returns to the shown study and the delete button is released. A reply to an earlier request changes nothing. @example settleOpenRequest({ type: 'open-request-settled', openRequest: 3 }) */
  const settleOpenRequest = (reply: OpenRequestSettled): void => {
    if (openingChoice?.requestId !== reply.openRequest) return
    openingChoice = undefined
    const studies = element('studies')
    if (current && studies instanceof HTMLSelectElement)
      showChosenEntry(current, selectedOptionTarget(studies))
  }
  /** Names a Saved studies entry by its kind; an unloaded configured entry must not borrow the selected article's title through a shared profile ID. @example studyKindLabel(entry, message.profiles) // => 'Repository browser study' */
  const studyKindLabel = (
    study: SavedStudyEntry,
    profiles: StudyViewMessage['profiles'],
  ): string => {
    if (study.profile === 'repository-browser')
      return 'Repository browser study'
    return (
      profiles.find((profile) => profile.id === study.profile)?.title ??
      'Unknown scenario'
    )
  }
  /** Says whether a removal waits for its confirmation or is moving files. @example removalInProgress(message.studyRemoval) */
  const removalInProgress = (removal: StudyRemoval): boolean => {
    const status = removal?.status
    return status === 'confirming' || status === 'moving'
  }
  /**
   * Gives the sentences that say why a saved study cannot be removed, as this window words them: a window without a Trash deletes nothing, so its sentences speak of removing the study's files by hand. Read by {@link removalReason}, {@link chosenStudyRefusal} and {@link showStudyNote} on every render of the Saved studies section.
   * @param message - The current Study message.
   * @returns
   * - The message says that the window has no Trash: the sentences that name the removal by hand
   * - Otherwise: the sentences that name the delete button
   * @example removalRefusals(message).runNotStopped // => 'Stop the run before deleting its study.'
   */
  const removalRefusals = (
    message: StudyViewMessage,
  ): typeof options.studyRemovalRefusalsWithoutTrash =>
    message.removalWithoutTrash
      ? options.studyRemovalRefusalsWithoutTrash
      : options.studyRemovalRefusals
  /** Reports whether a non-browser replay catalog lists the chosen entry as still recording. */
  const isNodeReplayRecording = (
    message: StudyViewMessage,
    chosen: SavedStudyEntry,
    profile: NodeHistoryProfile,
  ): boolean => {
    const catalogs: Record<
      NodeHistoryProfile,
      readonly { studyId: string; status: string }[] | undefined
    > = {
      'node-test': message.nodeHistoryCatalog,
      'node-server': message.nodeServerHistoryCatalog,
      'chrome-extension': message.nodeExtensionHistoryCatalog,
      'node-script': message.nodeScriptHistoryCatalog,
      'rust-test': message.nodeRustTestHistoryCatalog,
      'rust-bin': message.nodeRustBinHistoryCatalog,
      'swift-test': message.nodeSwiftTestHistoryCatalog,
      'bash-script': message.nodeBashScriptHistoryCatalog,
    }
    return (
      Boolean(
        catalogs[profile]?.some(
          (entry) =>
            entry.studyId === chosen.id && entry.status === 'recording',
        ),
      ) ||
      (message.unstoppedStudyId === chosen.id &&
        (message.unstoppedStudyProfile === undefined ||
          message.unstoppedStudyProfile === profile))
    )
  }
  /**
   * Gives the sentence that refuses removing a non-browser replay while its run is still recording; returns `undefined` once the replay is stopped/sealed so it can be deleted or listed by hand.
   * @param message - The current Study message.
   * @param chosen - The chosen saved entry.
   * @returns The profile-aware recording refusal, or `undefined`.
   */
  const nodeReplayRefusal = (
    message: StudyViewMessage,
    chosen: SavedStudyEntry,
  ): string | undefined => {
    const profile = nodeProfileOf(chosen)
    if (!profile || !isNodeReplayRecording(message, chosen, profile))
      return undefined
    const words = options.nodeReplayRecordingRefusals[profile]
    return message.removalWithoutTrash ? words.withoutTrash : words.withTrash
  }
  /** Says why the chosen entry cannot be removed, first match wins, in the words of this window ({@link removalRefusals}); empty when it can. @example chosenStudyRefusal(message, nodeEntry) // => '' */
  const chosenStudyRefusal = (
    message: StudyViewMessage,
    chosen: SavedStudyEntry,
  ): string => {
    const sentences = removalRefusals(message)
    const browserLiveMatches =
      chosen.format !== 'node-test-history' &&
      message.unstoppedStudyId === chosen.id &&
      (message.unstoppedStudyProfile === undefined ||
        !toNodeProfile(message.unstoppedStudyProfile))
    const refusals: [applies: boolean, sentence: string | undefined][] = [
      // A non-browser replay refuses removal only while its run is still recording.
      [
        chosen.format === 'node-test-history',
        nodeReplayRefusal(message, chosen),
      ],
      // The host moves nothing of a study a newer Codebook saved: which files that format keeps is not known here.
      [chosen.format === 'newer', sentences.newerFormat],
      [browserLiveMatches, sentences.runNotStopped],
      [message.contentTab === 'recording', sentences.recordingOpen],
    ]
    return (
      refusals.find(
        ([applies, sentence]) => applies && sentence !== undefined,
      )?.[1] ?? ''
    )
  }
  /** Says why the chosen entry cannot be removed now, first match wins: a chosen entry that is still opening, no entry, then the entry's own reason. Empty when it can be removed, and while a removal is in progress, which the status line names instead. A window without a Trash gets its own sentences, none of which speaks of deleting ({@link removalRefusals}). @example removalReason(message, undefined, false) // => 'Choose a saved study to delete.' */
  const removalReason = (
    message: StudyViewMessage,
    chosen: SavedStudyEntry | undefined,
    inProgress: boolean,
  ): string => {
    if (inProgress) return ''
    if (openingChoice) return removalRefusals(message).studyOpening
    if (!chosen) return removalRefusals(message).nothingChosen
    return chosenStudyRefusal(message, chosen)
  }
  /** Shows whether the delete button can be used and the reason beside it; with no saved study there is nothing to delete and nothing to explain. A window without a Trash gets no delete button, so its row stays only for the repair button. @example showRemovalControl(message, '', false) */
  const showRemovalControl = (
    message: StudyViewMessage,
    reason: string,
    inProgress: boolean,
  ): void => {
    const hasStudies = message.studies.length > 0,
      withoutTrash = Boolean(message.removalWithoutTrash)
    element('delete-study').hidden = withoutTrash
    element('delete-study-row').hidden =
      !hasStudies || (withoutTrash && element('repair-study').hidden)
    if (inProgress || reason)
      element('delete-study').setAttribute('aria-disabled', 'true')
    else element('delete-study').removeAttribute('aria-disabled')
    text('delete-study-reason', reason)
    element('delete-study-reason').hidden = !reason || !hasStudies
  }
  /** Gives the removal outcome this pane shows; an outcome the learner dismissed stays hidden only while the host still reports that same outcome. @example visibleRemoval(message.studyRemoval) */
  const visibleRemoval = (removal: StudyRemoval): StudyRemoval => {
    if (dismissedRemoval !== JSON.stringify(removal))
      dismissedRemoval = undefined
    return dismissedRemoval ? undefined : removal
  }
  /**
   * Keeps the bottom panel's pane from taking a removal's status while a replay keeps Saved studies out of it; called by {@link renderStudyRemoval} before the status is chosen.
   * The learner cannot have asked there: the list is not shown. The pane the learner acted in tells the outcome. Here it is put aside like an outcome the learner dismissed ({@link visibleRemoval}), so it stays out when the replay is left as well: written then, a refusal such as "Choose Overview or Live to leave Recording before deleting this study." would appear exactly when it is no longer true, together with its status region.
   * @param message - The current Study message.
   * @example leaveRemovalStatusToAskingPane(message)
   */
  const leaveRemovalStatusToAskingPane = (message: StudyViewMessage): void => {
    if (isReplayInBottomPanel(message))
      dismissedRemoval = JSON.stringify(message.studyRemoval)
  }
  /** Says whether a removal ended without moving the whole study, which the status line shows as an error. @example removalFailed({ status: 'refused', studyId }) // => true */
  const removalFailed = (removal: StudyRemoval): boolean =>
    removal !== undefined && ['refused', 'failed'].includes(removal.status)
  /**
   * Shows the last removal's progress or outcome under the delete button; called by {@link renderStudyRemoval}.
   * A window without a Trash has no delete button and removes nothing: what the host answers there answers a request for a study's files, which the "Remove by hand" disclosure shows ({@link showStudyFilesAnswer}). The line stays empty there, so no sentence appears above the summary the learner pressed and nothing is announced when a study is only chosen.
   * @param message - The current Study message.
   * @param shown - The removal this pane shows, see {@link visibleRemoval}.
   * @example showRemovalStatus(message, visibleRemoval(message.studyRemoval))
   */
  const showRemovalStatus = (
    message: StudyViewMessage,
    shown: StudyRemoval,
  ): void => {
    const outcome = message.removalWithoutTrash ? undefined : shown
    text('delete-study-status', outcome?.text ?? '')
    element('delete-study-status').classList.toggle(
      'error',
      removalFailed(outcome),
    )
  }
  /** Names the note of a chosen entry that cannot be opened: the repair note for a stale catalog checkpoint, the entry's own sentence for a study a newer Codebook saved, else the delete-only note; nothing for an entry that opens. @example studyNoteId(staleEntry) // => 'study-repairable' */
  const studyNoteId = (
    chosen: SavedStudyEntry | undefined,
  ): 'study-unopenable' | 'study-newer' | 'study-repairable' | undefined => {
    if (!cannotBeOpened(chosen)) return undefined
    if (canBeRepaired(chosen)) return 'study-repairable'
    return chosen?.format === 'newer' ? 'study-newer' : 'study-unopenable'
  }
  /** Names which wording of the notes this window gets: the one that ends with the removal by hand in a window without a Trash, else the one that ends with the deletion. Read by {@link showStudyNote}. @example studyNoteWording(message) // => 'withoutTrash' in a WSL remote window */
  const studyNoteWording = (
    message: StudyViewMessage,
  ): keyof typeof options.studyNotes.unopenable =>
    message.removalWithoutTrash ? 'withoutTrash' : 'withTrash'
  /**
   * Shows the one note of the chosen entry, describes the list and the delete button by it, and offers Repair saved study beside the repair note.
   * The notes of an entry that cannot be opened and of one that can be repaired end with what the learner can still do, which a window without a Trash words differently: nothing can be deleted there, so they name the removal by hand.
   * When the repair button leaves while it holds the keyboard focus (the repair succeeded), the focus returns to the Saved studies list instead of falling to the document body.
   * Called by {@link renderStudyRemoval} before the delete control is shown.
   * @param message - The current Study message; it says whether the window has a Trash.
   * @param chosen - The entry chosen in the list, if any.
   * @example showStudyNote(message, staleEntry)
   */
  const showStudyNote = (
    message: StudyViewMessage,
    chosen: SavedStudyEntry | undefined,
  ): void => {
    const shownNote = studyNoteId(chosen),
      wording = studyNoteWording(message)
    for (const noteId of [
      'study-unopenable',
      'study-newer',
      'study-repairable',
    ])
      element(noteId).hidden = noteId !== shownNote
    text('study-unopenable', options.studyNotes.unopenable[wording])
    text('study-repairable', options.studyNotes.repairable[wording])
    // The catalog's own sentence names both format numbers; the refusal stands in for an entry without one.
    text(
      'study-newer',
      shownNote === 'study-newer'
        ? (chosen?.reason ?? removalRefusals(message).newerFormat)
        : '',
    )
    if (shownNote)
      element('studies').setAttribute('aria-describedby', shownNote)
    else element('studies').removeAttribute('aria-describedby')
    element('delete-study').setAttribute(
      'aria-describedby',
      `${shownNote ? `${shownNote} ` : ''}delete-study-reason delete-study-status`,
    )
    const repair = element('repair-study'),
      heldFocus = keyboardControl() === repair
    repair.hidden = shownNote !== 'study-repairable'
    if (heldFocus && repair.hidden)
      moveFocusOf(repair, () => element('studies'))
  }
  /** Reports whether two removal targets identify the same Saved studies entry. */
  const sameRemovalTarget = (
    left: RemovalTarget | undefined,
    right: RemovalTarget | undefined,
  ): boolean =>
    left?.studyId === right?.studyId && left?.profile === right?.profile
  /**
   * Gives this pane's files request when it is for one entry; read by the functions that follow a request ({@link settleFilesRequest}, {@link filesRefusalFor}, {@link isFilesRequestOpen}).
   * @param target - The entry the disclosure is offered for.
   * @returns The request, or `undefined` when the pane has none or its request is for another entry.
   */
  const filesRequestFor = (target: RemovalTarget): typeof filesRequest =>
    sameRemovalTarget(filesRequest, target) ? filesRequest : undefined
  /**
   * Says whether a removal state of the host answers one request of this pane: it echoes the request's number for the request's entry. Read by {@link takeFilesRefusalIn}.
   * @param answer - The removal state of the current Study message.
   * @param request - This pane's request.
   */
  const answersFilesRequest = (
    answer: StudyRemovalView,
    request: NonNullable<typeof filesRequest>,
  ): boolean =>
    answer.request === request.request &&
    answer.studyId === request.studyId &&
    answer.profile === request.profile
  /**
   * Keeps the sentence of the host's refusal with the request it answers; called by {@link settleFilesRequest} for a request no files arrived for.
   * A removal state that echoes the request's number without the entry's files is the host's refusal. It is kept here because the state itself is replaced by the answer to the next pane's request; a state that answers another request changes nothing.
   * @param message - The current Study message.
   * @param request - This pane's request.
   */
  const takeFilesRefusalIn = (
    message: StudyViewMessage,
    request: NonNullable<typeof filesRequest>,
  ): void => {
    const answer = message.studyRemoval
    if (answer && answersFilesRequest(answer, request))
      filesRequest = { ...request, refusal: answer.text ?? '' }
  }
  /**
   * Takes the host's answer to this pane's request for one entry's files in; called by {@link followStudyFiles} before it decides whether to ask.
   * The files are read by study (profile-scoped for non-browser replays), so their arrival ends the request whichever pane asked; else the host's refusal of this request is kept ({@link takeFilesRefusalIn}).
   * @param message - The current Study message.
   * @param target - The entry the disclosure is offered for.
   */
  const settleFilesRequest = (
    message: StudyViewMessage,
    target: RemovalTarget,
  ): void => {
    const request = filesRequestFor(target)
    if (!request) return
    if (message.studyFiles?.[studyFilesKey(target)]) {
      filesRequest = undefined
      return
    }
    takeFilesRefusalIn(message, request)
  }
  /**
   * Gives the sentence the host refused this pane's request for one entry's files with; read by {@link studyFilesView} and {@link awaitsOrHasFilesAnswer}.
   * @param target - The entry the disclosure is offered for.
   * @returns The kept sentence, or `undefined` while the pane has no refusal for that entry.
   */
  const filesRefusalFor = (target: RemovalTarget): string | undefined =>
    filesRequestFor(target)?.refusal
  /**
   * Says whether this pane's request for one entry's files is still open: it was sent under the current Study message's revision and has no answer. Read by {@link awaitsOrHasFilesAnswer}.
   * @param message - The current Study message.
   * @param target - The entry the disclosure is offered for.
   */
  const isFilesRequestOpen = (
    message: StudyViewMessage,
    target: RemovalTarget,
  ): boolean => {
    const request = filesRequestFor(target)
    return (
      request !== undefined &&
      request.refusal === undefined &&
      request.revision === message.revision
    )
  }
  /**
   * Says whether nothing is to be asked for one entry's files: the host listed them, refused this pane's request, or still owes its answer. Read by {@link followStudyFiles}.
   * @param message - The current Study message.
   * @param target - The entry the disclosure is offered for.
   */
  const awaitsOrHasFilesAnswer = (
    message: StudyViewMessage,
    target: RemovalTarget,
  ): boolean =>
    Boolean(message.studyFiles?.[studyFilesKey(target)]) ||
    filesRefusalFor(target) !== undefined ||
    isFilesRequestOpen(message, target)
  /**
   * Follows the files of the entry an open "Remove by hand" disclosure is offered for: takes the host's answer in, and asks the host, which names a study's files only in its answer to a delete request, when the pane has neither an answer nor an open request.
   * @param message - The current Study message.
   * @param target - The entry the disclosure is offered for.
   * @param isAskedByLearner - Whether the learner asked by opening the disclosure; a Study message that makes the pane ask is no such request.
   */
  const followStudyFiles = (
    message: StudyViewMessage,
    target: RemovalTarget,
    isAskedByLearner: boolean,
  ): void => {
    settleFilesRequest(message, target)
    if (awaitsOrHasFilesAnswer(message, target)) return
    filesRequest = {
      studyId: target.studyId,
      profile: target.profile,
      request: ++removalRequestCount,
      revision: message.revision,
    }
    send({
      type: 'delete-study',
      studyId: target.studyId,
      ...(target.profile ? { profile: target.profile } : {}),
      targetKind: target.profile ? 'node' : 'browser',
      removalRequest: filesRequest.request,
      ...(isAskedByLearner ? {} : { unprompted: true }),
    })
  }
  /**
   * Forgets a refusal the host answered this pane's files request with, so the next look at the entry's files asks the host again; called at a press on Retry storage / refresh inside the disclosure.
   * A request that is still open is kept: its answer is owed, and nothing is asked twice for it while the disclosure stays open.
   * @example forgetFilesRefusal()
   */
  const forgetFilesRefusal = (): void => {
    if (filesRequest?.refusal !== undefined) filesRequest = undefined
  }
  /** What the "Remove by hand" disclosure holds: the sentence above the list, whether that sentence is the host's refusal, the paths to list, and whether Retry storage / refresh is offered (not while the host is still asked). */
  type StudyFilesView = {
    note: string
    isRefusal: boolean
    files: string[]
    offersRetry: boolean
  }
  /**
   * Says what the "Remove by hand" disclosure holds for one entry, from what the host answered so far; read by {@link showStudyFilesAnswer}.
   * @param message - The current Study message.
   * @param target - The entry the disclosure is offered for.
   */
  const studyFilesView = (
    message: StudyViewMessage,
    target: RemovalTarget,
  ): StudyFilesView => {
    const files = message.studyFiles?.[studyFilesKey(target)]
    if (files)
      return {
        note: files.length
          ? options.studyFiles.listed
          : options.studyFiles.noneLeft,
        isRefusal: false,
        files,
        offersRetry: true,
      }
    const refusal = filesRefusalFor(target)
    return {
      note: refusal ?? options.studyFiles.listing,
      isRefusal: refusal !== undefined,
      files: [],
      offersRetry: refusal !== undefined,
    }
  }
  /** Fills a list with one item per path, so the learner can select each; called for the files of "Remove by hand" and for the folders of deleted replays. @example listPaths('study-files-list', ['/storage/learning/<id>']) */
  const listPaths = (id: string, paths: string[]): void =>
    replace(id, paths, () =>
      paths.map((path) => {
        const item = document.createElement('li')
        item.textContent = path
        return item
      }),
    )
  /**
   * Writes what the "Remove by hand" disclosure holds: the sentence of its state, the listed paths, Copy paths beside paths only and Retry storage / refresh once the host answered. Called by {@link showStudyFilesAnswer} for an open disclosure and by {@link emptyStudyFiles} for a closed one.
   * @param view - What the disclosure holds.
   * @example fillStudyFiles(studyFilesView(message, target))
   */
  const fillStudyFiles = (view: StudyFilesView): void => {
    text('study-files-note', view.note)
    element('study-files-note').classList.toggle('error', view.isRefusal)
    listPaths('study-files-list', view.files)
    element('study-files-list').hidden = !view.files.length
    element('copy-study-files').hidden = !view.files.length
    const actions = element('copy-study-files').parentElement
    if (actions) actions.hidden = !view.offersRetry
  }
  /**
   * Fills the open "Remove by hand" disclosure for one entry from what the host answered so far; called by {@link showStudyFiles} on every Study message while the disclosure is open, and when the learner opens it.
   * @param message - The current Study message.
   * @param target - The entry the disclosure is offered for.
   */
  const showStudyFilesAnswer = (
    message: StudyViewMessage,
    target: RemovalTarget,
  ): void => fillStudyFiles(studyFilesView(message, target))
  /**
   * Empties the "Remove by hand" disclosure while it is closed; called when the learner closes it, and by {@link showStudyFiles} on every Study message while it is closed (also the one under which it was handed to another entry).
   * A closed disclosure renders nothing of what it holds, and its note is a status region: a sentence written while it is closed would enter the page together with the region when the learner opens it. The note therefore gets its sentence only after the disclosure opened, as a change of a region that exists, and no path of an earlier look is shown for a moment.
   * @example emptyStudyFiles()
   */
  const emptyStudyFiles = (): void =>
    fillStudyFiles({
      note: '',
      isRefusal: false,
      files: [],
      offersRetry: false,
    })
  /**
   * Writes the line under Copy paths and marks it as an error or not; called with an empty text at a press on Copy paths, when the disclosure closes and when another entry is chosen, and by {@link showStudyFilesCopied} with the host's answer.
   * The line is a status region that stays rendered while empty, so every text is a change of a region that exists.
   * @param sentence - The confirmation or the failure; empty to clear the line.
   * @param isFailure - Whether the copy failed.
   * @example showCopyOutcome('Copied 4 paths.', false)
   */
  const showCopyOutcome = (sentence: string, isFailure: boolean): void => {
    text('copy-study-files-status', sentence)
    element('copy-study-files-status').classList.toggle('error', isFailure)
  }
  /** Words the confirmation of a copy with the number of paths the host wrote to the clipboard; called by {@link showStudyFilesCopied}. @example copiedSentence(1) // => 'Copied 1 path.' @example copiedSentence(4) // => 'Copied 4 paths.' */
  const copiedSentence = (count: number): string =>
    `Copied ${count} path${count === 1 ? '' : 's'}.`
  /**
   * Shows the host's answer to this pane's Copy paths: how many paths the clipboard took, or that it took none. Called for the `study-files-copied` message, which the host posts to the asking pane only after the clipboard write settled; the keyboard focus stays where it is.
   * An answer for another entry than the one the open disclosure lists (the learner chose another meanwhile) changes nothing.
   * @param answer - The host's answer.
   * @example showStudyFilesCopied({ type: 'study-files-copied', studyId, status: 'copied', count: 4 }) // the line reads "Copied 4 paths."
   */
  const showStudyFilesCopied = (answer: StudyFilesCopied): void => {
    if (
      !sameRemovalTarget(filesDisclosureTarget, {
        studyId: answer.studyId,
        profile: answer.profile,
      }) ||
      !element('study-files').hasAttribute('open')
    )
      return
    if (answer.status === 'failed')
      showCopyOutcome(options.studyFiles.copyFailed, true)
    else showCopyOutcome(copiedSentence(answer.count), false)
  }
  /** Gives the element that holds the keyboard focus when it stands inside the "Remove by hand" disclosure, its summary included; read by {@link showStudyFiles} before it closes or hides the disclosure. @example focusedInStudyFiles() // => the Copy paths button */
  const focusedInStudyFiles = (): Element | undefined => {
    const focused = keyboardControl()
    return focused && element('study-files').contains(focused)
      ? focused
      : undefined
  }
  /** Gives the place in Saved studies the keyboard focus goes to when its control left with the "Remove by hand" disclosure: the disclosure's summary while it is offered, else the Saved studies list. Read by {@link keepFocusInSavedStudies}. @example savedStudiesFocusTarget().focus() */
  const savedStudiesFocusTarget = (): HTMLElement => {
    const disclosure = element('study-files')
    return (
      (disclosure.hidden ? undefined : disclosure.querySelector('summary')) ??
      element('studies')
    )
  }
  /**
   * Keeps the keyboard focus in Saved studies when the control that held it is no longer rendered because the "Remove by hand" disclosure closed (it renders its summary only) or left. Called by {@link showStudyFiles} after it closed or hid the disclosure, so the focus does not fall to the document body after Retry storage / refresh took the study from the list.
   * @param focusedBefore - The control inside the disclosure that held the focus before the disclosure changed, if any.
   * @example keepFocusInSavedStudies(focusedInStudyFiles())
   */
  const keepFocusInSavedStudies = (
    focusedBefore: Element | undefined,
  ): void => {
    if (!focusedBefore || focusedBefore.checkVisibility()) return
    moveFocusOf(focusedBefore, savedStudiesFocusTarget)
  }
  /** Names the entry the "Remove by hand" disclosure is offered for: the chosen entry of a window without a Trash that no reason keeps from being removed. Read by {@link showStudyFiles}. */
  const filesOfferedFor = (
    message: StudyViewMessage,
    chosen: SavedStudyEntry | undefined,
    reason: string,
  ): RemovalTarget | undefined =>
    message.removalWithoutTrash && chosen && !reason
      ? { studyId: chosen.id, profile: nodeProfileOf(chosen) }
      : undefined
  /**
   * Hands the "Remove by hand" disclosure over to another entry, or to none: it closes, its copy confirmation is cleared, and the keyboard focus of a control that left with it stays in Saved studies. Called by {@link showStudyFiles} on every render; an unchanged entry changes nothing.
   * @param offeredFor - The entry the disclosure is offered for now, if any.
   */
  const offerStudyFilesFor = (offeredFor: RemovalTarget | undefined): void => {
    const disclosure = element('study-files'),
      focusedBefore = focusedInStudyFiles()
    if (!sameRemovalTarget(offeredFor, filesDisclosureTarget)) {
      disclosure.removeAttribute('open')
      showCopyOutcome('', false)
      // A request for the entry before is nobody's any more; its answer, if it still comes, names another entry.
      filesRequest = undefined
    }
    filesDisclosureTarget = offeredFor
    disclosure.hidden = !offeredFor
    keepFocusInSavedStudies(focusedBefore)
  }
  /**
   * Offers the "Remove by hand" disclosure in a window without a Trash for a chosen entry that no reason keeps from being removed, and fills it for that entry; hidden in a window with a Trash, with no entry chosen and beside a reason. Called by {@link renderStudyRemoval} on every render of the Saved studies section.
   * The disclosure is offered closed and closes again when another entry is chosen: the host is asked for an entry's files only after the learner opened it, never because a study was chosen.
   * @param message - The current Study message.
   * @param chosen - The entry chosen in the list, if any.
   * @param reason - Why the entry cannot be removed now; empty when it can.
   */
  const showStudyFiles = (
    message: StudyViewMessage,
    chosen: SavedStudyEntry | undefined,
    reason: string,
  ): void => {
    const offeredFor = filesOfferedFor(message, chosen, reason)
    offerStudyFilesFor(offeredFor)
    // A disclosure that is closed or not offered (beside a reason, as during a replay) asks for nothing and holds nothing; it is filled once the learner has opened it.
    if (!offeredFor || !element('study-files').hasAttribute('open')) {
      emptyStudyFiles()
      return
    }
    // An open disclosure follows the host on every Study message.
    followStudyFiles(message, offeredFor, false)
    const focusedBefore = focusedInStudyFiles()
    showStudyFilesAnswer(message, offeredFor)
    // While the host is asked again (Retry storage / refresh made it forget its list) the disclosure shows no button: a focus that stood on one goes to the summary, not to the document body.
    keepFocusInSavedStudies(focusedBefore)
  }
  /**
   * Shows the folders of deleted replays that are still on disk behind a closed disclosure whose summary counts them, and hides it once there is none; called by {@link renderStudyRemoval} on every render of the Saved studies section. The learner removes a folder by hand; the pane offers no deletion.
   * @param message - The current Study message.
   * @example showRemovedReplays(message) // the summary reads "Deleted replays still on disk (1)"
   */
  const showRemovedReplays = (message: StudyViewMessage): void => {
    const folders = message.removedReplayFolders ?? [],
      disclosure = element('removed-replays'),
      focused = keyboardControl()
    text(
      'removed-replays-summary',
      `${options.removedReplays.summary} (${folders.length})`,
    )
    listPaths('removed-replays-list', folders)
    disclosure.hidden = !folders.length
    // The last folder left while Retry storage / refresh in here held the focus.
    if (focused && disclosure.contains(focused))
      keepFocusInSavedStudies(focused)
  }
  /**
   * Says whether the keyboard still rests where the learner left it when asking: on the delete button, also while the pane is away because the editor's confirming dialog has the focus, or nowhere in a pane that has the focus. Read by {@link focusAfterRemoval}.
   * @example focusRestsOnDeleteButton() // => false once the learner put the focus on another control
   */
  const focusRestsOnDeleteButton = (): boolean =>
    keyboardControl() === element('delete-study') ||
    (document.hasFocus() && document.activeElement === document.body)
  /**
   * Moves focus once after this pane's own request was answered: to the list after a removal, to the button after Cancel, a refusal or a failure.
   * An answer that arrives while the pane does not have the focus (the confirming dialog is the editor's and takes it) is owed to the pane's next focus event: left to the pane's general rule, the return gave the focus back to the delete button, which stands for the next study after a removal.
   * @param moved - Whether the study was moved to the Trash.
   * @example focusAfterRemoval(true)
   */
  const focusAfterRemoval = (moved: boolean): void => {
    if (!focusRestsOnDeleteButton()) return
    moveFocusOf(element('delete-study'), () =>
      element(moved ? 'studies' : 'delete-study'),
    )
  }
  /**
   * Follows this pane's own delete request by the number the host echoes, so that only the pane the learner used moves focus, once: a removal in progress under that number has started the request, and one under another number means the host did not take it (it takes one removal at a time and never answers the second); the request is answered when a state that is not in progress carries its number, or when Cancel clears the field after it started.
   * A refusal that was shown before, also one with the same words, carries another number and answers nothing.
   * @param removal - The removal the host reports.
   * @param inProgress - Whether that removal is confirming or moving.
   * @example answerRemovalRequest(message.studyRemoval, false)
   */
  const answerRemovalRequest = (
    removal: StudyRemoval,
    inProgress: boolean,
  ): void => {
    const asked = removalRequest
    if (!asked) return
    const isOwn = removal?.request === asked.request
    if (inProgress) {
      removalRequest = isOwn ? { ...asked, started: true } : undefined
      return
    }
    // No state of this request yet: the host has not answered it.
    if (!isOwn && !asked.started) return
    removalRequest = undefined
    focusAfterRemoval(isOwn && removal?.status === 'moved')
  }
  /**
   * Renders the Saved studies section's delete control: the note for an entry that cannot be opened with its repair button, whether the delete button can be used and why not, the last removal's outcome, the "Remove by hand" disclosure a window without a Trash offers in place of the delete button, the folders of deleted replays still on disk, and the focus after this pane's own request was answered.
   * Called by {@link showChosenEntry} on every Study message and on the host's reply to an open request, by {@link askHostToOpen} when the learner chooses an entry the host opens, and by {@link chooseUnopenable} when the learner chooses an entry that cannot be opened.
   * @param message - The current Study message.
   * @example renderStudyRemoval(message)
   */
  const renderStudyRemoval = (message: StudyViewMessage): void => {
    leaveRemovalStatusToAskingPane(message)
    const chosen = chosenStudy(message),
      inProgress = removalInProgress(message.studyRemoval),
      reason = removalReason(message, chosen, inProgress),
      shownRemoval = visibleRemoval(message.studyRemoval)
    showStudyNote(message, chosen)
    showRemovalControl(message, reason, inProgress)
    showRemovalStatus(message, shownRemoval)
    showStudyFiles(message, chosen, reason)
    showRemovedReplays(message)
    answerRemovalRequest(message.studyRemoval, inProgress)
  }
  /**
   * Shows or hides a Show Variables button, and remembers where the keyboard focus goes when the button leaves while it holds this pane's focus; called for the replay's and the Node history's button on every Study message.
   * @param buttonId - The Show Variables button.
   * @param isOffered - Whether the selected moment's native values are not loaded, so the button is shown.
   * @param preferred - Selectors of the controls in the order the focus tries them: the transport's, Play first, or the summary's fallback headings.
   * @param section - Id of the section whose first usable control takes the focus when none of the preferred ones can.
   * @example offerShowVariables('playback-show-variables', false, options.replayTransportFocus, 'recording-transport')
   */
  const offerShowVariables = (
    buttonId: string,
    isOffered: boolean,
    preferred: readonly string[],
    section: string,
  ): void => {
    const control = element(buttonId)
    // Read before the button is hidden: an element that is no longer rendered loses the focus to the document body.
    if (!isOffered && keyboardControl() === control)
      transportFocusOwed = { leaving: control, preferred, section }
    control.hidden = !isOffered
  }
  /**
   * Finds the control that takes the focus of a Show Variables button that left: the first preferred transport control that is shown and enabled (Play can be disabled at a recording's end or on a history's last event), else the first such control of the section. A preferred disclosure summary counts too (a test replay's collapsed event list, whose selected event is not shown).
   * @param owed - The button that left, the preferred selectors and the section.
   * @returns The control, or nothing when the section shows no enabled control.
   * @example usableTransportControl(transportFocusOwed)?.id // => 'playback-toggle'
   */
  const usableTransportControl = (
    owed: NonNullable<typeof transportFocusOwed>,
  ): HTMLElement | undefined =>
    [
      ...owed.preferred.map((selector) => document.querySelector(selector)),
      ...Array.from(element(owed.section).querySelectorAll('button,input')),
    ].find(
      (control): control is HTMLElement =>
        control instanceof HTMLElement &&
        control.matches('button,input,summary,[data-focus-fallback]') &&
        control !== owed.leaving &&
        !control.matches(':disabled') &&
        // Shown: a control inside a closed disclosure still has boxes, and cannot take the focus.
        control.checkVisibility(),
    )
  /** Moves the focus a Show Variables button left behind to its transport, once; called after a Study message was rendered while this document has the focus, and at the document's next focus event otherwise. A learner who already put the focus on another control keeps it. @example payTransportFocus() */
  const payTransportFocus = (): void => {
    const owed = transportFocusOwed
    if (!owed) return
    transportFocusOwed = undefined
    if (
      document.activeElement !== document.body &&
      document.activeElement !== owed.leaving
    )
      return
    usableTransportControl(owed)?.focus({ preventScroll: true })
  }
  window.addEventListener('focus', payTransportFocus)
  // The bottom panel's pane shows the replay transport and the moments only.
  const isBottomPanel = document.body.classList.contains('moments-only')
  /**
   * Lists the disclosures around a control, the nearest first; read by {@link disclosureSummaryAround}.
   * @param control - The control; a summary's own disclosure is the first of the list.
   * @returns The disclosures, empty for a control in none and for one that was taken out of the page.
   * @example disclosuresAround(button('read-app')!).map((disclosure) => disclosure.id) // => ['reader-options']
   */
  const disclosuresAround = (control: Element): HTMLDetailsElement[] => {
    const around: HTMLDetailsElement[] = []
    for (
      let disclosure = control.closest('details');
      disclosure;
      disclosure = disclosure.parentElement?.closest('details') ?? null
    )
      around.push(disclosure)
    return around
  }
  /**
   * Finds the summary a lost focus goes to first: the one of the nearest disclosure around the control that left which is still shown. Read by {@link focusTargetFor}.
   * A disclosure that closed under the focus, and a control that left inside an open one, both keep the focus beside the place the learner was at.
   * @param leaving - The control that left while it held the focus.
   * @returns
   * - A disclosure around the control still shows its summary: that summary (never the control itself)
   * - Otherwise: `undefined`
   * @example disclosureSummaryAround(button('read-app')!)?.textContent // => 'Study view and pane controls'
   */
  const disclosureSummaryAround = (leaving: Element): HTMLElement | undefined =>
    disclosuresAround(leaving)
      .map((disclosure) =>
        disclosure.querySelector<HTMLElement>(':scope > summary'),
      )
      .find(
        (summary): summary is HTMLElement =>
          summary !== null && summary !== leaving && summary.checkVisibility(),
      )
  /**
   * Gives the control of the pane that stays and takes a lost focus when no disclosure around the control that left is shown; read by {@link focusTargetFor}.
   * @param leaving - The control that left while it held the focus.
   * @returns
   * - In the Study pane and the Learning summary: the selected content tab while it is shown; while a selected test replay hides the content tabs ({@link hideArticleForTestReplay}), the moment block's step heading, else the summary's title heading (DS-E)
   * - In the bottom panel's pane, which has no content tabs: Play or the next transport control that can be used while the transport is shown, else the first control the pane shows
   * @example stayingControl(button('stop')!)?.id // => 'live-tab'
   */
  const stayingControl = (leaving: HTMLElement): HTMLElement | undefined => {
    if (isBottomPanel)
      return usableTransportControl({
        leaving,
        preferred: options.replayTransportFocus,
        section: 'study-content',
      })
    const tab = document.querySelector<HTMLElement>(
      '[role=tab][aria-selected=true]',
    )
    // A hidden tab cannot take the focus, which would then rest on the document body.
    if (tab?.checkVisibility()) return tab
    return usableTransportControl({
      leaving,
      preferred: options.summaryFocusFallback,
      section: 'node-history',
    })
  }
  // The pane's memory of the control the learner left it at, which it shares with the Repository Wiki pane ({@link installPaneFocusMemory}). The control the learner left stays the holder of the pane's focus while the learner is away: the editor took the focus from it, as the page does from a control it disables. On return it takes the focus again when it is still shown, or the place its part or the pane's general rule ({@link settleFocus}) gives it when it left. The memory's listener for the window's focus event is added here, after the ones of the parts that place a focus of their own, so the pane's general rule runs last.
  const {
    focusedControl,
    leftControl,
    keyboardControl,
    holdAsLeft,
    canTakeFocus,
    isFocusOpenFor,
  } = installFocusMemory(
    options.returnPressWindowMs,
    (control) => {
      if (control) focusHolder = { control, isTakenByPage: true }
    },
    () => {
      settleFocus()
      focusSummaryStart()
    },
  )
  // The presses of a browser recording carry the recorded time they seek to; those of every other replay an event.
  /** Installs the two places a pane shows figures at: its questions in front of the explanation, all others inside it. @example figuresOfPane('learning', 'recordedMs')(message.replayFigures) */
  const figuresOfPane = (
    pane: 'learning' | 'node-learning',
    carries: Parameters<typeof installFigures>[1],
  ): ReturnType<typeof installFigures> => {
    const keyboard = { keyboardControl, moveFocusOf }
    const showBets = installFigures(
      element(`${pane}-bets`),
      carries,
      keyboard,
      () => {
        if (current?.explanationHeld)
          send({ type: 'action', action: 'show-explanation' })
      },
    )
    const showOthers = installFigures(
      element(`${pane}-figures`),
      carries,
      keyboard,
    )
    return (view): void => {
      showBets(figuresThat(true, view))
      showOthers(figuresThat(false, view))
    }
  }
  const showBrowserFigures = figuresOfPane('learning', 'recordedMs'),
    showHistoryFigures = figuresOfPane('node-learning', 'nodeHistorySequence')
  /**
   * Says whether a control lost the focus without the learner taking it off inside the pane: the editor took it when the learner left the pane at that control, or the page took it by disabling the control or by taking it out. Read by {@link keptFocusHolder}.
   * @param control - The control that held the focus.
   * @example isFocusTakenFrom(button('stop')!) // => true while Stop is disabled for a pending request
   */
  const isFocusTakenFrom = (control: HTMLElement): boolean =>
    control === leftControl() || !canTakeFocus(control)
  /**
   * Gives the holder of the focus that stays the holder although the document body has the focus: one the page took the focus from, by disabling it or by taking it out, and the one the editor took it from when the learner left the pane. Read by {@link readFocusHolder}.
   * A control that is shown and enabled and lost the focus inside the pane lost it by the learner's doing and is no holder any more.
   * @returns The holder {@link focusHolder} names, marked as taken by the page, when its control is the one the learner left the pane at, is disabled or is no longer shown; else `undefined`.
   * @example keptFocusHolder()?.control.dataset.action // => 'stop' while Stop is disabled for a pending request
   */
  const keptFocusHolder = (): typeof focusHolder =>
    focusHolder && isFocusTakenFrom(focusHolder.control)
      ? { control: focusHolder.control, isTakenByPage: true }
      : undefined
  /**
   * Reads at which control the keyboard stands, before a message of the host changes the page; called by the listener that is added ahead of the one that handles the message.
   * @example readFocusHolder()
   */
  const readFocusHolder = (): void => {
    const focused = focusedControl()
    focusHolder = focused
      ? { control: focused, isTakenByPage: false }
      : keptFocusHolder()
  }
  /**
   * Gives a holder that is shown its own control back when the page had taken the focus from it by disabling it and it can be used again; read by {@link focusTargetFor}.
   * Pressing a control that the host disables while it works (Stop, a recorded step, Restore) therefore leaves the keyboard on that control. A control the learner took the focus from gets nothing back.
   * @param holder - The holder, whose control is shown.
   * @returns The control when the page took its focus and it is enabled again, else `undefined` (a disabled control waits).
   * @example returningControl({ control: element('next-moment'), isTakenByPage: true })?.id // => 'next-moment' once the requested moment is shown
   */
  const returningControl = (
    holder: NonNullable<typeof focusHolder>,
  ): HTMLElement | undefined =>
    holder.isTakenByPage && !holder.control.matches(':disabled')
      ? holder.control
      : undefined
  /**
   * Gives the control that takes the focus of a holder; read by {@link settleFocus}.
   * @param holder - The control at which the keyboard stood, and whether the page took the focus from it.
   * @returns
   * - The control left the page: the summary of the nearest disclosure around it that is still shown, else {@link stayingControl}
   * - The control is shown: what {@link returningControl} gives
   * @example focusTargetFor({ control: button('stop')!, isTakenByPage: false })?.id // => 'live-tab' once the live strip has left
   */
  const focusTargetFor = (
    holder: NonNullable<typeof focusHolder>,
  ): HTMLElement | undefined => {
    if (holder.control.checkVisibility()) return returningControl(holder)
    return (
      disclosureSummaryAround(holder.control) ?? stayingControl(holder.control)
    )
  }
  /**
   * Gives the focus of a control that left the page a control that stays, and gives a control the page had disabled its focus back, so the focus does not rest on the document body. Called after every message of the host, by a listener added after the one that handles the message, and at this document's focus event. A focus that was placed is owed no more.
   * A part with a rule of its own (the Show Variables buttons, Saved studies) has moved its focus before, and that focus is kept.
   * @example settleFocus()
   */
  const settleFocus = (): void => {
    const holder = focusHolder
    if (!holder || !isFocusOpenFor(holder.control)) return
    const target = focusTargetFor(holder)
    if (!target) return
    focusHolder = undefined
    target.focus({ preventScroll: true })
  }
  // Whether any control of this document has had the keyboard focus, which ends {@link focusSummaryStart}'s first-open rule.
  let controlEverFocused = false
  document.addEventListener('focusin', (event) => {
    if (event.target instanceof HTMLElement && event.target !== document.body)
      controlEverFocused = true
  })
  /**
   * Gives a replay's Learning summary that the learner opens with the focus on the document body and no control ever focused in it (its first open, an empty history) its title heading, so the keyboard starts at the top of the summary and the reading position stays (DS-E); called at the window's focus event after {@link settleFocus}, which places a held control first.
   * A summary in which the learner has used a control keeps the pane's own return rule, so a focus the learner took off a control stays off it. The Study pane and the bottom panel's pane keep their own rules.
   * @example focusSummaryStart() // the focus on `#title` after Codebook: Show Learning Summary
   */
  const focusSummaryStart = (): void => {
    if (
      controlEverFocused ||
      isBottomPanel ||
      document.body.dataset.replay !== 'true' ||
      !document.hasFocus() ||
      document.activeElement !== document.body
    )
      return
    element('title').focus({ preventScroll: true })
  }
  /** Says whether the transport's status describes a shown moment, which is when it carries the covered label: not while the replay failed, nor while a requested moment is pending. Read by {@link coveredAnnouncement}. @example showsMomentStatus(recording) // => false for a failed replay */
  const showsMomentStatus = (
    recording: NonNullable<StudyViewMessage['recording']>,
  ): boolean =>
    recording.readiness !== 'failed' &&
    !(recording.cleared && recording.readiness === 'loading')
  /**
   * Gives what the transport's second status region says for a replay: the remedy for a recorded application another tab covers, exactly while the transport's status carries the covered label for a moment that is shown (the observation is not loading, the moment is neither failed nor pending).
   * The region is written with {@link text} on every Study message that carries a recording, in the pane that shows the transport, so a screen reader hears the remedy once, when the cover begins, after the status that names the label; the summary's visible line stays in `#loading`, which is no live region.
   * @param recording - The replay of the current Study message.
   * @param isLoading - Whether the selected observation is loading.
   * @returns
   * - A covered recording whose moment is shown: the remedy sentence
   * - A recording that is not covered, an observation that is loading, a failed or a pending moment: an empty text
   * @example coveredAnnouncement(recording, false) // => 'Bring the Recorded application tab to the front to show this moment again.'
   */
  const coveredAnnouncement = (
    recording: NonNullable<StudyViewMessage['recording']>,
    isLoading: boolean,
  ): string =>
    recording.applicationCovered && !isLoading && showsMomentStatus(recording)
      ? options.applicationCovered.announcement
      : ''
  /**
   * Gives what a presentation that is neither being saved nor changing has to report; read by {@link presentationStatus}.
   * @param presentation - The presentation of the current Study message.
   * @returns
   * - The host gave a reason for the presentation or for its preference: that reason
   * - The layout is not confirmed: what the learner does about it
   * - Otherwise: an empty text
   * @example presentationNotice(message.presentation) // => 'Layout not confirmed. Restore it or focus a pane below.'
   */
  const presentationNotice = (presentation: PresentationState): string =>
    presentation.reason ??
    presentation.preference.reason ??
    (presentation.layoutConfirmed
      ? ''
      : 'Layout not confirmed. Restore it or focus a pane below.')
  /**
   * Hides the Repository article's tabs, observation, current-source block and flow while a test replay is selected, so its own section is the first thing under the controls and no source warning that is not about the replay is shown (D32, F390); called by the Study render after it set the article block's visibility.
   * @param message - The current Study message; a test replay is selected when it carries its index.
   * @example hideArticleForTestReplay(message) // the "Current source unavailable" lines are hidden
   */
  const hideArticleForTestReplay = (message: StudyViewMessage): void => {
    const replay = Boolean(message.nodeHistory)
    element('content-tabs').hidden = replay
    element('source-flow').hidden = replay
    // The article's source links and its own understanding check describe the article, not the replay, whose check stands in its summary (Cycle 0051, DS-B).
    const articleSource = element('source-version').closest('section')
    if (articleSource) articleSource.hidden = replay
    // The loading line and the selected block were just set from the article's own state; a shown test replay only hides them.
    if (!replay) return
    element('loading').hidden = true
    element('selected').hidden = true
  }
  /**
   * Hides what belongs to an article while no study is open: its observation line, its source links, its understanding check and its flow.
   * Why: a chat that starts a test, script or server run opens this pane without an article, and "Current source unavailable" in red then blamed a source nobody had chosen (Cycle 0192 native check). Called by the Study render after it set the article's texts and after {@link hideArticleForTestReplay}, which shows the last two again for the next study.
   * @param isNoStudyOpen - {@link StudyProjection.noStudySelected} of the current Study message.
   * @example hideArticleWithoutStudy(message.model.noStudySelected)
   */
  const hideArticleWithoutStudy = (isNoStudyOpen: boolean): void => {
    element('observation').hidden = isNoStudyOpen
    for (const part of Array.from(
      element('overview').querySelectorAll<HTMLElement>('h2, button'),
    ))
      part.hidden = isNoStudyOpen
    if (!isNoStudyOpen) return
    element('source-flow').hidden = true
    const articleSource = element('source-version').closest('section')
    if (articleSource) articleSource.hidden = true
  }
  /**
   * Gives what the status line under "Study view and pane controls" says about the presentation; read on every Study message that carries a presentation.
   * The host sends such a message when a tab or a tab group of the editor changes while the reader is not changing tabs itself, so the line says that the layout is not confirmed as soon as the learner closes a pane's tab or the captured source's tab by hand. A change that no tab event tells (a sash the learner drags) reaches the line only with the next message after the host read the layout, at an agent's status read or at Restore.
   * The line stands outside that disclosure, so it is rendered while the Recording tab keeps the disclosure closed, and its first text changes a status region that exists. The bottom panel's pane has no pane controls: its line stays empty, as it never showed one, and the Study pane alone announces the status.
   * @param presentation - The presentation of the current Study message.
   * @returns
   * - In the bottom panel's pane: an empty text
   * - The preference is being saved, or the presentation is changing: that progress
   * - Otherwise: what {@link presentationNotice} gives
   * @example presentationStatus(message.presentation) // => 'Changing presentation…'
   */
  const presentationStatus = (presentation: PresentationState): string => {
    if (isBottomPanel) return ''
    if (presentation.preference.status === 'saving')
      return 'Layout applied · saving preference…'
    if (presentation.state === 'applying') return 'Changing presentation…'
    return presentationNotice(presentation)
  }
  /**
   * Names the live run in the strip's status; read by {@link liveStripStatus}.
   * @param message - The current Study message.
   * @param profileTitle - The title of the live run's profile, when the message lists that profile.
   * @param generalName - What the run is called when neither names it.
   * @returns The title the host gives the run, else its profile's title, else `generalName`.
   * @example liveRunName(message, undefined, 'Runtime') // => 'Runtime'
   */
  const liveRunName = (
    message: StudyViewMessage,
    profileTitle: string | undefined,
    generalName: string,
  ): string => message.liveTitle ?? profileTitle ?? generalName
  /**
   * Splits a name or label into the pieces a sequence diagram may break between: a run of letters without a space is one piece, and every Japanese, Chinese or Korean character or full-width form is a piece of its own (such text has no spaces), with a closing mark such as `、` or `。` kept on the character before it; called by {@link wrapSequenceText} and {@link sequenceView}.
   * @param value - The text to split.
   * @returns The pieces, each with whether a space came before it.
   * @example sequencePieces('Ask 取得。') // => [{ text: 'Ask', spaceBefore: false }, { text: '取', spaceBefore: true }, { text: '得。', spaceBefore: false }]
   */
  const sequencePieces = (
    value: string,
  ): { text: string; spaceBefore: boolean }[] => {
    const pieces: { text: string; spaceBefore: boolean }[] = []
    let spaceBefore = false
    for (const match of value.matchAll(
      /(\s+)|(\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|[\u3000-\u303F\uFF00-\uFFEF])|([^\s]+?(?=\s|\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|[\u3000-\u303F\uFF00-\uFFEF]|$))/gu,
    )) {
      if (match[1] !== undefined) {
        spaceBefore = true
        continue
      }
      const text = match[0],
        previous = pieces[pieces.length - 1]
      // A closing mark never starts a line: it stays with the character before it.
      if (
        previous &&
        !spaceBefore &&
        /^[、。，．）」』】！？：；]$/u.test(text)
      )
        previous.text += text
      else pieces.push({ text, spaceBefore })
      spaceBefore = false
    }
    return pieces
  }
  /**
   * Measures text in the diagram's font, so a Japanese, Chinese or upper-case label is sized as it is drawn (F293); called by {@link wrapSequenceText} and {@link sequenceView}.
   * The width comes from a canvas set to the diagram's font; where no canvas is available (a test document), it is estimated from the kind of each character: a Japanese, Chinese or Korean glyph and a full-width form is about one em wide, an upper-case Latin letter wider than a lower-case one.
   * @param value - The text to measure.
   * @returns The width in pixels.
   * @example sequenceTextWidthPx('取得') // => 24
   */
  const sequenceTextWidthPx = (value: string): number => {
    const layout = options.sequence
    const measured = sequenceFontContext()?.measureText(value).width
    if (measured) return measured
    let width = 0
    for (const character of value)
      width +=
        /[\u1100-\u11FF\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]/u.test(
          character,
        )
          ? layout.wideCharWidthPx
          : /\p{Lu}/u.test(character)
            ? layout.upperCharWidthPx
            : layout.charWidthPx
    return width
  }
  let sequenceMeasure: CanvasRenderingContext2D | null | undefined
  /**
   * Returns the canvas context that measures the diagram's text (its font size and the page's font family), made once; called by {@link sequenceTextWidthPx}.
   * @returns The context, or `null` where the document has no canvas.
   * @example sequenceFontContext()?.measureText('Source').width
   */
  const sequenceFontContext = (): CanvasRenderingContext2D | null => {
    if (sequenceMeasure === undefined) {
      try {
        sequenceMeasure = document.createElement('canvas').getContext('2d')
      } catch {
        // A document without canvas support falls back to the estimate.
        sequenceMeasure = null
      }
      if (sequenceMeasure)
        sequenceMeasure.font = `${options.sequence.fontSizePx}px ${getComputedStyle(document.body).fontFamily}`
    }
    return sequenceMeasure
  }
  /**
   * Breaks a name or label into lines no wider than `maxPx` between words, and between the characters of text without spaces (Japanese, Chinese), so a sequence diagram never cuts a Latin word or ends a label with an ellipsis (F206, F293); called by {@link sequenceView}.
   * A piece wider than the limit keeps a line of its own: the caller widens its column for the widest piece.
   * @param value - The text to break.
   * @param maxPx - The most pixels a line holds.
   * @returns The lines, one empty line for empty text.
   * @example wrapSequenceText('fetch filtered invoices', 80) // => ['fetch', 'filtered', 'invoices']
   */
  const wrapSequenceText = (value: string, maxPx: number): string[] => {
    const lines: string[] = []
    for (const piece of sequencePieces(value)) {
      const last = lines.length - 1,
        joined = `${lines[last] ?? ''}${piece.spaceBefore ? ' ' : ''}${piece.text}`
      if (last >= 0 && sequenceTextWidthPx(joined) <= maxPx)
        lines[last] = joined
      else lines.push(piece.text)
    }
    return lines.length ? lines : ['']
  }
  /**
   * Writes the lines of a sequence name or label into an SVG text element; called by {@link sequenceView}.
   * @param text - The SVG text element.
   * @param x - The lines' horizontal anchor.
   * @param lines - The wrapped lines.
   * @param asTspans - Whether a single line is also written as a tspan (a participant's name is).
   * @example writeSequenceLines(name, 80, ['Source', 'handler'], true)
   */
  const writeSequenceLines = (
    text: SVGTextElement,
    x: number,
    lines: string[],
    asTspans: boolean,
  ): void => {
    if (!asTspans && lines.length <= 1) {
      text.textContent = lines[0] ?? ''
      return
    }
    lines.forEach((value, index) => {
      const span = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'tspan',
      )
      span.setAttribute('x', String(x))
      span.setAttribute(
        'dy',
        String(index ? options.sequence.nameLineHeightPx : 0),
      )
      span.textContent = value
      text.append(span)
    })
  }
  /**
   * Draws a saved learning sequence, a browser replay's and a test replay's alike (Design 5): the participants' lifelines, one numbered arrow per step, then the numbered steps with their evidence, explanation and action. Participant names, labels and explanations are text nodes; agent-authored markup never becomes executable content. Names and labels wrap at word boundaries inside their boxes and the diagram grows taller; a longer word widens its column, and a diagram wider than the pane scrolls inside its own region (F206).
   * The browser replay passes its seek link as the action, a test replay its event selection; called for the Learning summary and the test replay section.
   * @param content - The material's participants and steps.
   * @param label - The diagram's accessible name.
   * @param stepAction - Builds the node that follows a step's explanation.
   * @returns The diagram, then the numbered step list.
   * @example replace('learning-sequence', learning, () => sequenceView(learning.content, label, linkFor))
   */
  const sequenceView = <
    Step extends {
      id: string
      from: string
      to: string
      label: string
      explanation: string
      evidence: string
    },
  >(
    content: {
      participants: readonly { id: string; label: string }[]
      steps: readonly Step[]
    },
    label: string,
    stepAction: (step: Step) => Node,
    marksSteps = false,
  ): [visual: HTMLDivElement, steps: HTMLOListElement] => {
    const namespace = 'http://www.w3.org/2000/svg',
      diagram = document.createElementNS(namespace, 'svg')
    const layout = options.sequence
    const stepLabels = content.steps.map(
      (step, index) => `${index + 1}. ${step.label}`,
    )
    // A column is wide enough for the longest word of any name or label, so no word is ever broken inside its box (F206).
    const widestPiecePx = Math.max(
      0,
      ...[...content.participants.map((value) => value.label), ...stepLabels]
        .flatMap((value) => sequencePieces(value))
        .map((piece) => sequenceTextWidthPx(piece.text)),
    )
    const columnWidth = Math.max(
      layout.columnWidthPx,
      Math.ceil(widestPiecePx + layout.columnPaddingPx),
    )
    const textWithin = (spanPx: number): number =>
      spanPx - layout.columnPaddingPx
    const width = Math.max(
      layout.minWidthPx,
      content.participants.length * columnWidth,
    )
    const column = (id: string) =>
      columnWidth / 2 +
      content.participants.findIndex((value) => value.id === id) * columnWidth
    const nameLines = content.participants.map((participant) =>
      wrapSequenceText(participant.label, textWithin(columnWidth)),
    )
    // The diagram grows taller for every extra line of a name or a label.
    const namesExtraPx =
      (Math.max(1, ...nameLines.map((lines) => lines.length)) - 1) *
      layout.nameLineHeightPx
    const stepLines = content.steps.map((step, index) =>
      wrapSequenceText(
        stepLabels[index] ?? '',
        textWithin(
          Math.max(columnWidth, Math.abs(column(step.to) - column(step.from))),
        ),
      ),
    )
    const rowOffsetsPx: number[] = []
    let rowsHeightPx = 0
    for (const lines of stepLines) {
      rowOffsetsPx.push(rowsHeightPx)
      rowsHeightPx +=
        layout.rowHeightPx + (lines.length - 1) * layout.nameLineHeightPx
    }
    const height = layout.topPaddingPx + namesExtraPx + rowsHeightPx
    diagram.setAttribute('viewBox', `0 0 ${width} ${height}`)
    diagram.setAttribute('width', String(width))
    diagram.setAttribute('height', String(height))
    diagram.setAttribute('role', 'img')
    diagram.setAttribute('aria-label', label)
    content.participants.forEach((participant, index) => {
      const x = column(participant.id),
        name = document.createElementNS(namespace, 'text'),
        line = document.createElementNS(namespace, 'line')
      name.setAttribute('x', String(x))
      name.setAttribute('y', String(layout.nameYpx))
      name.setAttribute('text-anchor', 'middle')
      writeSequenceLines(name, x, nameLines[index] ?? [], true)
      line.setAttribute('x1', String(x))
      line.setAttribute('x2', String(x))
      line.setAttribute('y1', String(layout.lifelineYpx + namesExtraPx))
      line.setAttribute('y2', String(height))
      line.setAttribute('class', 'sequence-lifeline')
      diagram.append(name, line)
    })
    const list = document.createElement('ol')
    list.className = 'sequence-steps'
    content.steps.forEach((step, index) => {
      const lines = stepLines[index] ?? [],
        x1 = column(step.from),
        x2 = column(step.to),
        y =
          layout.firstArrowYpx +
          namesExtraPx +
          (rowOffsetsPx[index] ?? 0) +
          (lines.length - 1) * layout.nameLineHeightPx,
        arrow = document.createElementNS(namespace, 'path'),
        number = document.createElementNS(namespace, 'text')
      const direction = x2 >= x1 ? 1 : -1
      arrow.setAttribute(
        'd',
        x1 === x2
          ? `M ${x1} ${y} h ${layout.loopWidthPx} v ${layout.loopHeightPx} h ${-layout.loopWidthPx} m ${layout.arrowWidthPx} ${-layout.arrowHeightPx} l ${-layout.arrowWidthPx} ${layout.arrowHeightPx} l ${layout.arrowWidthPx} ${layout.arrowHeightPx}`
          : `M ${x1} ${y} H ${x2} m ${-layout.arrowWidthPx * direction} ${-layout.arrowHeightPx} l ${layout.arrowWidthPx * direction} ${layout.arrowHeightPx} l ${-layout.arrowWidthPx * direction} ${layout.arrowHeightPx}`,
      )
      arrow.setAttribute('class', `sequence-arrow ${step.evidence}`)
      // The label is centered over its arrow (a loop's over its lifeline), so a last participant's label stays inside the diagram; its lines stack upward from the arrow.
      const labelX = (x1 + x2) / 2
      number.setAttribute('x', String(labelX))
      number.setAttribute(
        'y',
        String(
          y - layout.numberGapPx - (lines.length - 1) * layout.nameLineHeightPx,
        ),
      )
      number.setAttribute('text-anchor', 'middle')
      writeSequenceLines(number, labelX, lines, false)
      // A drawing that marks its steps names each arrow and label by its step as it draws them, so no marker pairs them by their order in the drawing (Cycle 0052 task 19).
      if (marksSteps) {
        arrow.dataset.step = step.id
        number.dataset.step = step.id
      }
      diagram.append(arrow, number)
      const row = document.createElement('li'),
        heading = document.createElement('strong'),
        detail = document.createElement('p')
      heading.textContent = `${step.label} · ${step.evidence}`
      detail.textContent = step.explanation
      row.append(heading, detail, stepAction(step))
      list.append(row)
    })
    const visual = document.createElement('div')
    visual.className = 'sequence-diagram'
    visual.append(diagram)
    return [visual, list]
  }
  /**
   * Gives the replay family a Study message shows, which decides the summary composition's page (Cycle 0051, DS-A): the host's `replayFamily`, else a browser replay when the message carries a recording, as the page decided before the host named the family.
   * @param message - The current Study message.
   * @returns `'browser'`, `'test'` or `undefined` outside a replay.
   * @example replayFamilyOf({ ...message, recording }) // => 'browser'
   */
  const replayFamilyOf = (
    message: StudyViewMessage,
  ): StudyViewMessage['replayFamily'] =>
    message.replayFamily ?? (message.recording ? 'browser' : undefined)
  /**
   * Says whether a Study message shows a replay in the bottom panel's pane, which shows one transport; read by {@link showsLiveStrip} and before the save state and unrelated Node history are written.
   * The live strip and the save state are left out there by keeping their status regions empty, not by taking them from the page: when the replay is left, the run's state and the save state are written into regions that exist. Both say how things stand at that moment, so their announcement then is no old news.
   * @param message - The current Study message.
   * @example isReplayInBottomPanel(message) // => false in the Study pane, which shows the strip beside a replay
   */
  const isReplayInBottomPanel = (message: StudyViewMessage): boolean =>
    isBottomPanel && Boolean(replayFamilyOf(message))
  /**
   * Draws the shared transport for the replay family the summary composition shows (DS-C): a test replay's controls, or a browser recording's, which give the slider back; called on every Study message.
   * @param message - The current Study message.
   * @param isTransportShown - Whether this pane shows the transport ({@link showsTransport}).
   * @example renderFamilyTransport(message, true)
   */
  const renderFamilyTransport = (
    message: StudyViewMessage,
    isTransportShown: boolean,
  ): void => {
    if (replayFamilyOf(message) === 'test')
      renderTestReplaySharedTransport(message, isTransportShown)
    else releaseTestReplayPlayhead()
  }
  /**
   * Names the replay family whose words the page uses: the shown replay's profile, else, with no replay selected, the only family the workspace saved (test replays first, then server replays, then Extension replays), so a workspace holding only Extension replays is not asked to choose a test replay; called by {@link useReplayWords}.
   * @param message - The current Study message.
   * @returns `node-server`, `node-script`, `chrome-extension`, or `undefined` for test replay words.
   * @example replayProfileOf({ nodeExtensionHistoryCatalog: [summary] }) // => 'chrome-extension'
   */
  const replayProfileOf = (
    message: StudyViewMessage,
  ): StudyViewMessage['nodeReplayProfile'] => {
    if (message.nodeReplayProfile) return message.nodeReplayProfile
    // The first catalog that lists a replay decides the family, in this order; none decides test replay words.
    const listedFamily = savedReplayCatalogs(message).find(([catalog]) =>
      Boolean(catalog?.length),
    )
    return listedFamily?.[1]
  }
  /**
   * Lists the saved replay catalogs of a Study message with the family each names, in the order the page decides by: test replays first, then server, script, Rust test and Extension replays; read by {@link replayProfileOf} and {@link idleReplayLine}.
   * @param message - The current Study message.
   * @returns One `[catalog, family]` pair per catalog; `undefined` family for test replays.
   * @example savedReplayCatalogs(message)[3]?.[1] // => 'rust-test'
   */
  const savedReplayCatalogs = (message: StudyViewMessage) =>
    [
      [message.nodeHistoryCatalog, undefined],
      [message.nodeServerHistoryCatalog, 'node-server'],
      [message.nodeScriptHistoryCatalog, 'node-script'],
      [message.nodeRustTestHistoryCatalog, 'rust-test'],
      [message.nodeRustBinHistoryCatalog, 'rust-bin'],
      [message.nodeSwiftTestHistoryCatalog, 'swift-test'],
      [message.nodeBashScriptHistoryCatalog, 'bash-script'],
      [message.nodeExtensionHistoryCatalog, 'chrome-extension'],
    ] as const
  /**
   * Gives the fixed words of one replay family; called by {@link useReplayWords}.
   * @param profile - The family, `undefined` for test replays.
   * @returns The family's words.
   * @example replayWordsOfProfile('node-server') === options.serverReplay // => true
   */
  const replayWordsOfProfile = (
    profile: StudyViewMessage['nodeReplayProfile'],
  ): Readonly<Record<keyof typeof options.testReplay, string>> => {
    const byProfile: Record<
      NonNullable<StudyViewMessage['nodeReplayProfile']>,
      Readonly<Record<keyof typeof options.testReplay, string>>
    > = {
      'chrome-extension': options.extensionReplay,
      'node-script': options.scriptReplay,
      'rust-test': options.rustTestReplay,
      'rust-bin': options.rustBinReplay,
      'swift-test': options.swiftTestReplay,
      'bash-script': options.bashScriptReplay,
      'node-server': options.serverReplay,
    }
    return profile ? byProfile[profile] : options.testReplay
  }
  /**
   * Chooses the replay's fixed words for a Study message and writes the ones the page's markup holds: the section's heading, the sequence's group name, the no-summary line, the step details and Show recorded output labels, and the understanding label; a server replay reads every one in the server catalog and never as a test. Called first for each Study message.
   * @param message - The current Study message; `nodeReplayProfile` names a server replay.
   * @example useReplayWords(message) // heading reads 'Server replay' for a server replay
   */
  const useReplayWords = (message: StudyViewMessage): void => {
    replayWords = replayWordsOfProfile(replayProfileOf(message))
    text('node-history-heading', replayWords.heading)
    element('node-learning-sequence').setAttribute(
      'aria-label',
      replayWords.sequenceLabel,
    )
    text('node-history-no-material', replayWords.noMaterial)
    text('node-learning-steps-summary', replayWords.stepDetails)
    const showOutput = element('node-history-closed').querySelector('button')
    if (showOutput) showOutput.textContent = replayWords.showRecordedOutput
    text('node-history-understanding-label', replayWords.understanding)
  }
  /**
   * Gives the reader's heading: a test replay's summary is headed by its test, as Saved studies names it (DS-B); any other reader by the selected article; read on every Study message.
   * @param message - The current Study message.
   * @param articleTitle - The selected article's title, when there is one.
   * @returns The heading text.
   * @example readerHeading(message, undefined) // => 'Codebook study' outside a test replay
   */
  const readerHeading = (
    message: StudyViewMessage,
    articleTitle: string | undefined,
  ): string =>
    replayFamilyOf(message) === 'test'
      ? testReplayTitle(message)
      : (articleTitle ?? 'Codebook study')
  /**
   * Takes the saved study's own lines off a test replay's summary, which reads the replay alone (DS-B): Open article, the study's state line, its recording save line and its evidence details; called on every Study message after those lines are set.
   * @param replayFamily - The family the summary composition shows ({@link replayFamilyOf}).
   * @example hideSavedStudyForTestReplay('test')
   */
  const hideSavedStudyForTestReplay = (
    replayFamily: ReturnType<typeof replayFamilyOf>,
  ): void => {
    if (replayFamily !== 'test') return
    button('open-article')!.hidden = true
    element('study-state').hidden = true
    text('recording-save-state', '')
    element('evidence-details').hidden = true
  }
  const titleFromCatalog = (
    entries:
      | readonly { studyId: string; title?: string; question: string }[]
      | undefined,
    studyId: string,
  ): string | undefined => {
    const entry = entries?.find((candidate) => candidate.studyId === studyId)
    return entry?.title ?? entry?.question
  }

  const catalogTitleByProfile: Record<
    NodeHistoryProfile,
    (message: StudyViewMessage, studyId: string) => string | undefined
  > = {
    'node-test': (message, studyId) => {
      const entry = message.nodeHistoryCatalog?.find(
        (c) => c.studyId === studyId,
      )
      return entry
        ? [entry.testFile, ...(entry.testTitles ?? [])].join(' › ')
        : undefined
    },
    'node-server': (m, id) => titleFromCatalog(m.nodeServerHistoryCatalog, id),
    'node-script': (m, id) => titleFromCatalog(m.nodeScriptHistoryCatalog, id),
    'rust-test': (m, id) => titleFromCatalog(m.nodeRustTestHistoryCatalog, id),
    'rust-bin': (m, id) => titleFromCatalog(m.nodeRustBinHistoryCatalog, id),
    'swift-test': (m, id) =>
      titleFromCatalog(m.nodeSwiftTestHistoryCatalog, id),
    'bash-script': (m, id) =>
      titleFromCatalog(m.nodeBashScriptHistoryCatalog, id),
    'chrome-extension': (m, id) => {
      const e = m.nodeExtensionHistoryCatalog?.find((c) => c.studyId === id)
      return e
        ? `${e.question} · ${e.extensionName} ${e.extensionVersion} · ${e.surfaceKind} · ${e.status === 'recording' ? 'recording' : `capture ${e.status}`}`
        : undefined
    },
  }

  /** Resolves the display title of a non-browser replay strictly from the catalog belonging to its active profile. */
  const profileReplayCatalogTitle = (
    message: StudyViewMessage,
    profile: NodeHistoryProfile,
    studyId: string | undefined,
  ): string | undefined =>
    studyId ? catalogTitleByProfile[profile](message, studyId) : undefined
  /**
   * Names the shown test replay by its test file and title path, as Saved studies and a failed open's notification do; read by {@link readerHeading} for the summary's heading (DS-B).
   * @param message - The current Study message.
   * @returns The test file and titles joined with ` › `, or the section's heading when the catalog does not list the replay.
   * @example testReplayTitle(message) // => 'app/lib/data.test.ts › invoice data queries'
   */
  const testReplayTitle = (message: StudyViewMessage): string => {
    const profile: NodeHistoryProfile = message.nodeReplayProfile ?? 'node-test'
    return (
      profileReplayCatalogTitle(
        message,
        profile,
        message.nodeHistory?.header.studyId,
      ) ?? replayWords.heading
    )
  }
  /**
   * Renders the Study pane's test replay section for a Study message (Designs 5 and 6, DS16): status, the selected moment and its explanation, the transport, the summary with the selected step, the learner's decision and the collapsed event list; called by the message listener, which holds no branch of the section's own.
   * During a browser replay in the bottom panel the section's status regions stay empty and in the page.
   * @param message - The current Study message.
   * @param replaying - Whether a browser recording is shown, which disables the section's controls.
   * @example renderTestReplay(message, false)
   */
  const renderTestReplay = (
    message: StudyViewMessage,
    replaying: boolean,
  ): void => {
    const suppressed = isReplayInBottomPanel(message)
    const section = suppressed ? undefined : message.nodeHistorySection
    renderTestReplayMoment(message, section, suppressed, replaying)
    renderTestReplayLearning(message, section, replaying, suppressed)
    renderTestReplayUnderstanding(message, replaying)
    renderTestReplayEvents(message, section, replaying)
  }
  /**
   * Says whether the section shows a committed stop whose controls may be offered, so the values hint, Show Variables and Inspect never ride on a selection that has left the committed moment and not committed the new one (D29, F370); called by {@link renderTestReplayMoment}.
   * @param message - The current Study message.
   * @param suppressed - Whether a browser replay holds the bottom panel.
   * @returns `false` while suppressed or while the position is pending, even when a host sent the earlier stop's fields with `pending: true`.
   * @example isTestReplayStopSettled(message, false) // => false for a position { pending: true, sourceAvailable: true, nativeValuesUninspected: true }
   */
  const isTestReplayStopSettled = (
    message: StudyViewMessage,
    suppressed: boolean,
  ): boolean => !suppressed && !message.nodeHistoryPosition?.pending
  /**
   * Gives the line the section shows with no replay selected: choose one when any test, server, script, Rust test or Extension replay is saved ({@link savedReplayCatalogs}), else that none is; called by {@link renderTestReplayMoment}.
   * @param message - The current Study message.
   * @returns The family's choose-a-replay or no-replay line.
   * @example idleReplayLine({ nodeHistoryCatalog: [] }) === replayWords.noReplay // => true
   */
  const idleReplayLine = (message: StudyViewMessage): string =>
    savedReplayCatalogs(message).some(([catalog]) => Boolean(catalog?.length))
      ? replayWords.chooseReplay
      : replayWords.noReplay
  /**
   * Writes the section's status, the selected moment's locator and explanation (one polite live region), the not-recorded lines, where the output is, and the values hint; called by {@link renderTestReplay}.
   * @param message - The current Study message.
   * @param section - The section's worded view, absent while suppressed or without a test replay.
   * @param suppressed - Whether a browser replay holds the bottom panel.
   * @example renderTestReplayMoment(message, message.nodeHistorySection, false)
   */
  const renderTestReplayMoment = (
    message: StudyViewMessage,
    section: StudyViewMessage['nodeHistorySection'],
    suppressed: boolean,
    replaying: boolean,
  ): void => {
    const idle = suppressed ? '' : idleReplayLine(message)
    renderTestReplayLines(section, idle)
    // While a selection is pending the earlier stop's fields may still ride on the position: no stop control is offered then (D29, F370).
    const settled = isTestReplayStopSettled(message, suppressed)
    // A saved stop committed without native values keeps the same muted guidance row as replay, separate from the position facts.
    const uninspected =
      settled && Boolean(message.nodeHistoryPosition?.nativeValuesUninspected)
    text('node-history-hint', uninspected ? options.nativeValuesHint : '')
    offerShowVariables(
      'node-history-show-variables',
      uninspected,
      options.summaryFocusFallback,
      'node-history',
    )
    // The row's Inspect is wanted while the stop's values are not loaded (beside Show Variables) and whenever the debugger does not show the selected stop: after the learner ended its session, or when it could not start, the press starts it again (F348).
    const inspectWanted =
      settled &&
      (uninspected || !message.nodeHistoryPosition?.debuggerAvailable)
    renderTestReplayInspect(message, inspectWanted, replaying)
  }
  /**
   * Offers Inspect in native debugger beside the values hint and Show Variables (DS6) for the selected stop, so the learner finds it without opening the event list: pressed ("Debugger stop selected") while the debugger shows the stop and its values are not loaded, and a press that starts the debugger again once it does not show the stop (F348); called by {@link renderTestReplayMoment} for every Study message.
   * The stop is read from the selected moment's position, which the host sends whatever page the event list shows, so paging the list away from the stop keeps the control (F353).
   * @param message - The current Study message.
   * @param wanted - Whether the row wants the control: the selected stop's values are not loaded, or the debugger does not show the stop.
   * @param replaying - Whether a browser recording is shown, which disables the control.
   * @example renderTestReplayInspect(message, true, false)
   */
  const renderTestReplayInspect = (
    message: StudyViewMessage,
    wanted: boolean,
    replaying: boolean,
  ): void => {
    const inspect = element('node-history-inspect')
    const position = message.nodeHistoryPosition
    // Only a selected stop has `sourceAvailable`, true when the extension verified its captured source.
    const offered =
      wanted &&
      inspect instanceof HTMLButtonElement &&
      position?.sourceAvailable === true
    // Hidden through the rule Show Variables follows: a keyboard learner on it is handed to the transport, not to the page (F292).
    offerShowVariables(
      'node-history-inspect',
      offered,
      options.summaryFocusFallback,
      'node-history',
    )
    if (!offered) return
    const shown = Boolean(position.debuggerAvailable)
    inspect.dataset.nodeHistorySequence = String(position.sequence)
    inspect.textContent = shown
      ? 'Debugger stop selected'
      : 'Inspect in native debugger'
    // As the event list's control: the pressed Inspect stays focusable and sends nothing.
    inspect.disabled = replaying
    inspect.setAttribute('aria-disabled', String(shown))
    inspect.setAttribute('aria-pressed', String(shown))
  }
  /**
   * Places the section's worded lines: status, locator, explanation, the not-recorded and unavailable-source lines, the output pointer and the closed pane's action; called by {@link renderTestReplayMoment}.
   * @param section - The section's worded view, absent while suppressed or without a test replay.
   * @param idle - The status line without a section.
   * @example renderTestReplayLines(message.nodeHistorySection, '')
   */
  const renderTestReplayLines = (
    section: StudyViewMessage['nodeHistorySection'],
    idle: string,
  ): void => {
    for (const [id, value] of Object.entries(
      testReplayLineTexts(section, idle),
    ))
      text(id, value)
    element('node-history-closed').hidden = !section?.applicationClosed
  }
  /** The section's lines that show one of its fields as it is, by element id, each empty when the field is absent. */
  const testReplayFieldLines = [
    ['node-history-library', 'libraryLine'],
    ['node-history-capture-reason', 'captureReason'],
    ['node-history-timeout-note', 'timeoutNote'],
    ['node-history-attribution', 'attribution'],
    ['node-history-explanation', 'explanation'],
    ['node-history-not-recorded', 'notRecorded'],
    ['node-history-unverified', 'unverified'],
    ['node-history-pointer', 'pointer'],
  ] as const
  /**
   * Gives the text of each of the section's worded lines by its element id; called by {@link renderTestReplayLines}.
   * @param section - The section's worded view, absent while suppressed or without a test replay.
   * @param idle - The status line without a section.
   * @returns The lines' texts: the section's words, or the idle status and empty lines without a section.
   * @example testReplayLineTexts(undefined, '')['node-history-position'] // => ''
   */
  const testReplayLineTexts = (
    section: StudyViewMessage['nodeHistorySection'],
    idle: string,
  ): Record<string, string> =>
    // Without a section every line is empty and the status line says `idle`.
    ({
      'node-history-status': section?.status ?? idle,
      'node-history-position': testReplayPositionText(section),
      ...Object.fromEntries(
        testReplayFieldLines.map(([id, field]) => [id, section?.[field] ?? '']),
      ),
    })
  /**
   * Gives the selected moment's locator line; called by {@link testReplayLineTexts}.
   * @param section - The section's worded view, absent while suppressed or without a test replay.
   * @returns The section's position, the line that no moment is selected, or nothing without a section.
   * @example testReplayPositionText(undefined) // => ''
   */
  const testReplayPositionText = (
    section: StudyViewMessage['nodeHistorySection'],
  ): string => (section ? (section.position ?? replayWords.noSelection) : '')
  /**
   * Writes a test replay into the shared transport (Cycle 0051, DS-C): the status line, Replay from start, Previous and Next recorded stop, Play or Pause, the slider with its coverage and the readout, and the event group; a browser recording's own parts (playback details, pending and reason lines, the covered-application remedy) stay out. Called by the message listener while the summary composition shows a test replay.
   * The status regions carry text only in the pane that shows the transport, as for a recording.
   * @param message - The current Study message.
   * @param isTransportShown - Whether this pane shows the transport ({@link showsTransport}).
   * @example renderTestReplaySharedTransport(message, true)
   */
  const renderTestReplaySharedTransport = (
    message: StudyViewMessage,
    isTransportShown: boolean,
  ): void => {
    const section = message.nodeHistorySection,
      playbackState = message.nodeHistoryPlayback
    const playing = playbackState?.mode === 'playing'
    if (isTransportShown)
      text('recording-status', testReplayTransportStatus(message, playing))
    hideBrowserRecovery()
    element('playback-events').hidden = false
    showTransportMoves(true)
    element('operation-row').hidden = true
    element('operation-caption').hidden = true
    // A replay without an operation row keeps no marks and no cached row for the width observer to draw again over the event buttons.
    lastOperationRow = undefined
    replace('operation-row', 'hidden', () => [])
    text('operation-caption', '')
    renderTestReplayToggle(message, playing)
    renderTestReplayMoves(message)
    renderTestReplayPlayhead(playbackState, message.nodeHistoryEventCount ?? 0)
    renderTimelineCoverage(
      element('history-coverage'),
      element('history-coverage-label'),
      section?.timeline,
      section?.timeline ? replayWords.timelineLegend : '',
    )
  }
  /**
   * Takes a browser recording's recovery and values hint off the shared transport while it shows a test replay (DS-G): the pending and reason lines, the error details, the covered-application remedy, the hint with its Show Variables, and Playback details; the test replay's own hint stands in its summary. Called by {@link renderTestReplaySharedTransport}.
   * @example hideBrowserRecovery()
   */
  const hideBrowserRecovery = (): void => {
    for (const id of [
      'playback-pending',
      'playback-reason',
      'playback-diagnostic',
      'application-covered-remedy',
      'playback-hint',
    ])
      text(id, '')
    offerShowVariables(
      'playback-show-variables',
      false,
      options.replayTransportFocus,
      'recording-transport',
    )
    element('playback-options').hidden = true
  }
  /**
   * Enables the shared transport's move buttons for a test replay where the move exists (DS-C, DS12): the stop buttons by the host's stop flags, the event buttons and Replay from start by the selected event's place among the whole history's first and last events, compared by sequence (several events may share a time); a history of fewer than two events has no move. Called by {@link renderTestReplaySharedTransport}.
   * @param message - The current Study message.
   * @example renderTestReplayMoves(message)
   */
  const renderTestReplayMoves = (message: StudyViewMessage): void => {
    const section = message.nodeHistorySection
    const { noMove, noEventMove, atFirst, atLast } =
      testReplayMoveLimits(message)
    setDisabled('previous-moment', noMove || !section?.previousStop)
    setDisabled('next-moment', noMove || !section?.nextStop)
    setDisabled('previous-event', noEventMove || atFirst)
    setDisabled('next-event', noEventMove || atLast)
    const start = document.querySelector<HTMLButtonElement>(
      '[data-playback="start"]',
    )
    // Replay from start is wanted unless the first event is selected.
    if (start) start.disabled = noEventMove || atFirst
  }
  /**
   * Says which moves a test replay's transport has, from the selected event's place among the whole history's first and last events (compared by sequence: several events may share a time); read by {@link renderTestReplayMoves}.
   * @param message - The current Study message.
   * @returns `noMove` without a history or events, `noEventMove` also for a history of one event, and whether the selected event is the first (`atFirst`, also for a replay that stands in front of it with no event selected) or the last (`atLast`).
   * @example testReplayMoveLimits(message) // => { noMove: false, noEventMove: false, atFirst: true, atLast: false }
   */
  const testReplayMoveLimits = (message: StudyViewMessage) => {
    const eventCount = message.nodeHistoryEventCount ?? 0
    const noMove = !message.nodeHistory || eventCount === 0
    const selected =
      message.nodeHistoryPosition?.sequence ??
      message.nodeHistoryPlayback?.sequence
    const ends = message.nodeHistoryPlayback
    return {
      noMove,
      noEventMove: noMove || eventCount < 2,
      atFirst: isAtStart(selected, ends?.firstSequence),
      atLast: isSequenceAt(selected, ends?.lastSequence),
    }
  }
  /** Says whether no event lies before the selected one, also while a replay stands in front of its first event with none selected; read by {@link testReplayMoveLimits}. @example isAtStart(undefined, 3) // => true */
  const isAtStart = (
    selected: number | undefined,
    first: number | undefined,
  ): boolean => selected === undefined || isSequenceAt(selected, first)
  /**
   * Says whether the selected event is the one at a history's end, both given by sequence; read by {@link testReplayMoveLimits}.
   * @param selected - The selected event's sequence, if any.
   * @param end - The first or last event's sequence, if known.
   * @returns `true` only when both are known and equal.
   * @example isSequenceAt(1, 1) // => true
   */
  const isSequenceAt = (
    selected: number | undefined,
    end: number | undefined,
  ): boolean => selected !== undefined && selected === end

  /**
   * Words the shared transport's status line for a test replay: playing or paused, and the host's sentence for a move it refused or that failed (DS-G), so the reason is read with the summary hidden too; called by {@link renderTestReplaySharedTransport}.
   * The moment a move reaches is said once, by the slider's spoken value and the readout, so the status line, a live region, does not say it a second time.
   * @param message - The current Study message.
   * @param playing - Whether the test replay plays.
   * @returns The status line.
   * @example testReplayTransportStatus(message, false) // => 'Test replay paused'
   */
  const testReplayTransportStatus = (
    message: StudyViewMessage,
    playing: boolean,
  ): string => {
    const status = playing
      ? replayWords.playingStatus
      : replayWords.pausedStatus
    return message.nodeHistoryRefusal
      ? `${status} · ${message.nodeHistoryRefusal}`
      : status
  }
  /**
   * Enables or disables a control by its id; called by the transport's renderers.
   * @param id - The control's id.
   * @param disabled - Whether it is disabled.
   * @example setDisabled('next-moment', true)
   */
  const setDisabled = (id: string, disabled: boolean): void => {
    const control = element(id)
    if (
      control instanceof HTMLButtonElement ||
      control instanceof HTMLInputElement
    )
      control.disabled = disabled
  }
  /**
   * Sets the shared Play or Pause for a test replay: Pause while it plays, Play otherwise, which cannot start at the last event or while loading; called by {@link renderTestReplaySharedTransport}.
   * @param message - The current Study message.
   * @param playing - Whether the test replay plays.
   * @example renderTestReplayToggle(message, false)
   */
  const renderTestReplayToggle = (
    message: StudyViewMessage,
    playing: boolean,
  ): void => {
    const toggle = element('playback-toggle')
    if (!(toggle instanceof HTMLButtonElement)) return
    toggle.dataset.playback = playing ? 'pause' : 'play'
    toggle.textContent = playing ? replayWords.pause : replayWords.play
    const label = playing ? replayWords.pauseLabel : replayWords.playLabel
    toggle.setAttribute('aria-label', label)
    toggle.title = label
    toggle.disabled = !canToggleTestReplay(message, playing)
  }
  /** Says whether an event lies ahead of a test replay's playhead: always in front of the first one, where a replay stands that opened with none selected, but not while the replay is still opening. Read by {@link canToggleTestReplay}. @example hasEventAhead({ sequence: 4, lastSequence: 9 }, false) // => true */
  const hasEventAhead = (
    {
      sequence,
      lastSequence,
    }: NonNullable<StudyViewMessage['nodeHistoryPlayback']>,
    isOpening: boolean,
  ): boolean =>
    sequence === undefined ? !isOpening : sequence !== lastSequence
  /**
   * Says whether a test replay's Play or Pause can act: Pause always while it plays; Play needs two or more events, a selected event that is not the last one or a replay that opened in front of its first event, and no moment loading (DS-C); read by {@link renderTestReplayToggle}.
   * @param message - The current Study message.
   * @param playing - Whether the test replay plays.
   * @returns `true` when the control is enabled.
   * @example canToggleTestReplay(message, false) // => false at the last event
   */
  const canToggleTestReplay = (
    message: StudyViewMessage,
    playing: boolean,
  ): boolean => {
    const playbackState = message.nodeHistoryPlayback
    // A history of one event has nothing to play to (DS-C).
    if (!message.nodeHistory || (message.nodeHistoryEventCount ?? 0) < 2)
      return false
    if (!playbackState || playbackState.loading) return false
    return playing || hasEventAhead(playbackState, message.loading)
  }
  /**
   * Names the shown replay's profile on the shared slider and gives it that family's tooltip, so the shortcut list and the tooltip say server or Extension replay for those replays; called by {@link renderTestReplayPlayhead}.
   * @param profile - The shown replay's profile, `undefined` for a test replay.
   * @example markPlayheadProfile('chrome-extension') // the slider reads the Extension replay timeline title
   */
  const markPlayheadProfile = (
    profile: StudyViewMessage['nodeReplayProfile'],
  ): void => {
    if (profile) playheadInput.dataset.replayProfile = profile
    else delete playheadInput.dataset.replayProfile
    const titles: Record<
      NonNullable<StudyViewMessage['nodeReplayProfile']>,
      string
    > = {
      'node-server': options.serverReplayTimelineTitle,
      'node-script': options.scriptReplayTimelineTitle,
      'rust-test': options.rustTestReplayTimelineTitle,
      'rust-bin': options.rustBinReplayTimelineTitle,
      'swift-test': options.swiftTestReplayTimelineTitle,
      'bash-script': options.bashScriptReplayTimelineTitle,
      'chrome-extension': options.extensionReplayTimelineTitle,
    }
    playheadInput.title = profile
      ? titles[profile]
      : options.testReplayTimelineTitle
  }
  /**
   * Places the shared slider at a test replay's selected time, unless the learner drags it, and names its keys for this family (DS-C, D035); called by {@link renderTestReplaySharedTransport}.
   * A history of two or more events keeps the slider enabled for its keys even when every event has one time: the arrows still step by event (DS-C).
   * @param playbackState - The test replay's playback state.
   * @param eventCount - How many events the history holds.
   * @example renderTestReplayPlayhead(message.nodeHistoryPlayback, 4)
   */
  const renderTestReplayPlayhead = (
    playbackState: StudyViewMessage['nodeHistoryPlayback'],
    eventCount: number,
  ): void => {
    const range = testReplayPlayheadRange(playbackState)
    playheadInput.dataset.replayFamily = 'test'
    markPlayheadProfile(current?.nodeReplayProfile)
    playheadInput.setAttribute(
      'aria-keyshortcuts',
      options.testReplayTimelineKeys,
    )
    playheadInput.step = '1'
    playheadInput.disabled = eventCount < 2 || range.loading
    // A disabled playhead cannot be scrubbed, so a scrub interrupted by loading ends here.
    if (playheadInput.disabled) scrubbing = false
    playheadInput.min = String(range.startMs)
    playheadInput.max = String(range.endMs)
    if (scrubbing) return
    playheadInput.value = String(range.positionMs)
    describeTestReplayPlayhead(
      playbackState?.positionMs,
      testReplayLoadingSuffix(playbackState),
      range.endMs,
    )
  }
  /**
   * Gives the shared slider back to a browser recording: its family mark, its keys and its tooltip as the shortcut help set them; called by the message listener whenever the summary composition does not show a test replay.
   * @example releaseTestReplayPlayhead()
   */
  const releaseTestReplayPlayhead = (): void => {
    if (playheadInput.dataset.replayFamily !== 'test') return
    delete playheadInput.dataset.replayFamily
    delete playheadInput.dataset.replayProfile
    playheadInput.title = browserPlayheadTitle
    playheadInput.removeAttribute('aria-keyshortcuts')
    element('playback-events').hidden = true
    setDisabled('previous-event', true)
    setDisabled('next-event', true)
    element('playback-options').hidden = false
  }
  /**
   * Reads the slider's range and position from a test replay's playback state; called by {@link renderTestReplayPlayhead}.
   * @param playbackState - The test replay's playback state.
   * @returns
   * - With a start and an end: them, the selected time (the start without one) and whether the replay loads
   * - Otherwise: a range of nothing at 0, not loading
   * @example testReplayPlayheadRange({ startMs: 5, endMs: 900, positionMs: 420, … }) // => { startMs: 5, endMs: 900, positionMs: 420, loading: false }
   */
  const testReplayPlayheadRange = (
    playbackState: StudyViewMessage['nodeHistoryPlayback'],
  ): {
    startMs: number
    endMs: number
    positionMs: number
    loading: boolean
  } => {
    const startMs = playbackState?.startMs,
      endMs = playbackState?.endMs
    if (startMs === undefined || endMs === undefined)
      return { startMs: 0, endMs: 0, positionMs: 0, loading: false }
    return {
      startMs,
      endMs,
      positionMs: playbackState?.positionMs ?? startMs,
      loading: Boolean(playbackState?.loading),
    }
  }
  /**
   * Words the end of the time readout: the loading words while the shown time is a moment the selection is still going to (F388); called by {@link renderTestReplayPlayhead}.
   * @param playbackState - The test replay's playback state.
   * @returns The catalog's loading suffix, or an empty string.
   * @example testReplayLoadingSuffix({ pending: true, loading: false, mode: 'paused' }) // => ' · loading…'
   */
  const testReplayLoadingSuffix = (
    playbackState: StudyViewMessage['nodeHistoryPlayback'],
  ): string => (playbackState?.pending ? replayWords.loadingSuffix : '')
  /**
   * Says the selected test time to assistive technology and in the shared readout (`<t> s / <total> s`), never the raw millisecond value; called by {@link renderTestReplayPlayhead} and while the learner drags the slider.
   * @param positionMs - The selected time, if any.
   * @param suffix - What both texts end with: the loading words while the time is a moment still being selected, else nothing (F388).
   * @param endMs - The history's last time, for the readout's total.
   * @example describeTestReplayPlayhead(420, ' · loading…', 900)
   */
  const describeTestReplayPlayhead = (
    positionMs: number | undefined,
    suffix: string,
    endMs = current?.nodeHistoryPlayback?.endMs,
  ): void => {
    playheadInput.setAttribute(
      'aria-valuetext',
      positionMs === undefined
        ? replayWords.noRecordedTime
        : `${seconds(positionMs)} of ${replayWords.recordedTime}${suffix}`,
    )
    text(
      'playback-position',
      positionMs === undefined
        ? replayWords.journalPlayback
        : `${seconds(positionMs)} / ${seconds(endMs ?? positionMs)}${suffix}`,
    )
  }
  /**
   * Says whether the page's heading reads the learning title already, as it does for a replay that is no test with a name of its own; read by {@link renderTestReplayLearning}, which then shows the title once.
   * @param message - The current Study message.
   * @param title - The learning title.
   * @returns `true` in the summary of a replay the catalog names by that title.
   * @example isHeadingLearningTitle(message, 'Seeding the store') // => true for the script replay 'Seeding the store'
   */
  const isHeadingLearningTitle = (
    message: StudyViewMessage,
    title: string,
  ): boolean =>
    replayFamilyOf(message) === 'test' && testReplayTitle(message) === title
  /**
   * Draws the test replay's learning material with the one renderer the browser replay uses (Design 5): the diagram, the numbered steps under Step details, the selected step marked `aria-current` and the selected event's other steps marked `Same recorded moment` (DS21); without material, the line that none was saved. Called by {@link renderTestReplay}.
   * @param message - The current Study message.
   * @param section - The section's worded view.
   * @param replaying - Whether a browser recording is shown.
   * @param suppressed - Whether a browser replay holds the bottom panel, which hides the block.
   * @example renderTestReplayLearning(message, message.nodeHistorySection, false, false)
   */
  const renderTestReplayLearning = (
    message: StudyViewMessage,
    section: StudyViewMessage['nodeHistorySection'],
    replaying: boolean,
    suppressed: boolean,
  ): void => {
    // While a browser replay holds the bottom panel the block is not drawn: its steps would all read `No recorded event is linked to this step.` (F153).
    const learning = suppressed ? undefined : message.nodeHistoryLearningSummary
    element('node-history-learning').hidden = !learning
    element('node-history-material').hidden = !learning
    element('node-history-no-material').hidden =
      suppressed || !message.nodeHistory || Boolean(learning)
    renderTestReplayStepHeading(message, section, learning)
    renderNodeStepCheck(message, section, learning)
    // The host sends figures only with their explanation, so a message without one keeps none of an earlier replay; the block above hides both together.
    showHistoryFigures(figuresWith(learning, message))
    if (!learning) {
      // A message without material keeps no earlier replay's diagram or steps in the page, hidden or not.
      renderKeys.delete('node-learning-sequence')
      element('node-learning-sequence').replaceChildren()
      element('node-learning-steps').replaceChildren()
      return
    }
    text('node-learning-title', learning.content.title)
    element('node-learning-title').hidden = isHeadingLearningTitle(
      message,
      learning.content.title,
    )
    // The title is clamped to two lines (DS19); its tooltip keeps the whole sentence.
    element('node-learning-title').title = learning.content.title
    text('node-learning-question', `Question: ${learning.content.question}`)
    text('node-learning-summary', learning.content.summary)
    const key = JSON.stringify([learning, section?.stepActions])
    if (renderKeys.get('node-learning-sequence') !== key) {
      renderKeys.set('node-learning-sequence', key)
      const [visual, list] = sequenceView(
        learning.content,
        `Sequence for ${learning.content.title}. Numbered interactions are described below.`,
        (step) => testReplayStepAction(step.id, learning, section),
        true,
      )
      element('node-learning-sequence').replaceChildren(visual)
      element('node-learning-steps').replaceChildren(list)
    }
    markTestReplaySteps(section, replaying)
    markTestReplayDrawing(
      message.nodeHistoryPosition?.pending ? undefined : section,
    )
  }
  /**
   * Marks the selected step on the test replay's drawing by setting `aria-current="step"` and a class on its existing arrow and label, never by drawing again, so a move keeps the diagram's scroll position and the focus (DS-B, Eng); a pending moment or an event with no step marks none. Called by {@link renderTestReplayLearning} for every Study message.
   * @param section - The section's worded view, which names the selected step; absent while the moment is pending.
   * @example markTestReplayDrawing(message.nodeHistorySection)
   */
  const markTestReplayDrawing = (
    section: StudyViewMessage['nodeHistorySection'] | undefined,
  ): void => {
    const selected = section?.selectedStepId
    for (const node of Array.from(
      element('node-learning-sequence').querySelectorAll<SVGElement>(
        '[data-step]',
      ),
    )) {
      const isSelected =
        selected !== undefined && node.dataset.step === selected
      node.classList.toggle('current-step', isSelected)
      if (isSelected) node.setAttribute('aria-current', 'step')
      else node.removeAttribute('aria-current')
    }
  }
  /**
   * Heads the moment block with the selected step's number and label (`Step <n> · <label>`, DS-B), so the moment shows which step of the diagram it is; a pending moment or an event with no step shows none. Called by {@link renderTestReplayLearning} for every Study message.
   * @param message - The current Study message.
   * @param section - The section's worded view, which names the selected step.
   * @param learning - The test replay's learning material, if any.
   * @example renderTestReplayStepHeading(message, message.nodeHistorySection, message.nodeHistoryLearningSummary)
   */
  const renderTestReplayStepHeading = (
    message: StudyViewMessage,
    section: StudyViewMessage['nodeHistorySection'],
    learning: StudyViewMessage['nodeHistoryLearningSummary'],
  ): void => {
    const steps = learning?.content.steps ?? []
    const index = message.nodeHistoryPosition?.pending
      ? -1
      : steps.findIndex((step) => step.id === section?.selectedStepId)
    const step = steps[index]
    const heading = element('node-history-step-heading')
    heading.hidden = !step
    heading.textContent = step
      ? `${replayWords.stepHeading} ${index + 1} · ${step.label}`
      : ''
  }
  /**
   * Offers Show more under each clamped text of the test replay's summary (the question, the processing summary and the capture reason) whose three-line clamp cuts it, and keeps an expanded text expanded (DS-B, Eng); called after every Study message once the content is shown, at a press of the control and when the pane is resized.
   * @example offerShowMore()
   */
  const offerShowMore = (): void => {
    for (const control of Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-show-more]'),
    )) {
      const target = element(control.dataset.showMore ?? '')
      const expanded = control.getAttribute('aria-expanded') === 'true'
      target.classList.toggle('clamp', !expanded)
      // A text that fits its three lines needs no control; an expanded one keeps the control that collapses it.
      control.hidden =
        !target.textContent ||
        (!expanded && target.scrollHeight <= target.clientHeight)
      control.textContent = expanded
        ? replayWords.showLess
        : replayWords.showMore
    }
  }
  window.addEventListener('resize', offerShowMore)
  /**
   * Collapses every clamped text of the test replay's summary when the message names another open of a test replay than the one its texts were expanded for (another replay, or the same one opened again), so an open never starts with an earlier open's expanded texts; a move inside the open keeps them (Cycle 0052 task 20). Called for every Study message, before {@link offerShowMore}.
   * @param message - The current Study message; its `nodeHistoryScrollToken` names the open.
   * @example collapseShowMoreOnOpen(message) // every Show more reads aria-expanded="false" after open 8 follows open 7
   */
  const collapseShowMoreOnOpen = (message: StudyViewMessage): void => {
    const token = message.nodeHistoryScrollToken
    if (token === undefined || token === showMoreOpenToken) return
    showMoreOpenToken = token
    for (const control of Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-show-more]'),
    ))
      control.setAttribute('aria-expanded', 'false')
  }
  document.addEventListener('click', (event) => {
    const control =
      event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>('[data-show-more]')
        : null
    if (!control) return
    control.setAttribute(
      'aria-expanded',
      String(control.getAttribute('aria-expanded') !== 'true'),
    )
    offerShowMore()
  })
  /**
   * Marks the test replay's numbered steps for the selected moment (DS21): the selected step `aria-current`, the selected event's other steps `Same recorded moment`, and every step's control disabled while a browser recording is shown; called by {@link renderTestReplayLearning} for every Study message, also when the steps were drawn before.
   * @param section - The section's worded view, which names the selected step and the steps of the same moment.
   * @param replaying - Whether a browser recording is shown.
   * @example markTestReplaySteps(message.nodeHistorySection, false)
   */
  const markTestReplaySteps = (
    section: StudyViewMessage['nodeHistorySection'],
    replaying: boolean,
  ): void => {
    for (const control of Array.from(
      element('node-learning-steps').querySelectorAll<HTMLButtonElement>(
        'button[data-node-step]',
      ),
    )) {
      const stepId = control.dataset.nodeStep ?? ''
      control.disabled = replaying
      control.setAttribute(
        'aria-current',
        String(stepId === section?.selectedStepId),
      )
      const note =
        control.parentElement?.querySelector<HTMLElement>('.same-moment')
      if (note) note.hidden = !section?.sameMomentStepIds.includes(stepId)
    }
  }
  /**
   * Builds a test replay step's action: a control that selects the event its reference names, and that step (DS21), with the hidden `Same recorded moment` note; a step that names no event of the history says so. Called by {@link renderTestReplayLearning} through {@link sequenceView}.
   * @param stepId - The step.
   * @param learning - The projected material.
   * @param section - The section's worded view, which holds each step's action label.
   * @returns The action's node.
   * @example testReplayStepAction('stop-1', learning, section)
   */
  const testReplayStepAction = (
    stepId: string,
    learning: NonNullable<StudyViewMessage['nodeHistoryLearningSummary']>,
    section: StudyViewMessage['nodeHistorySection'],
  ): Node => {
    const position = learning.positions.find((value) => value.stepId === stepId)
    // Only the section's own labels: a step id such as `__proto__` must not read the object's prototype.
    const label =
      section && Object.hasOwn(section.stepActions, stepId)
        ? section.stepActions[stepId]
        : undefined
    if (!position || !label) {
      const missing = document.createElement('p')
      missing.className = 'muted'
      missing.textContent = replayWords.noLinkedEvent
      return missing
    }
    const action = document.createElement('div'),
      control = document.createElement('button'),
      note = document.createElement('span')
    control.type = 'button'
    control.className = 'link'
    control.dataset.nodeHistorySequence = String(position.sequence)
    control.dataset.nodeStep = stepId
    control.textContent = label
    note.className = 'same-moment'
    note.textContent = replayWords.sameMoment
    note.hidden = true
    action.append(control, ' ', note)
    return action
  }
  /**
   * Sets the learner's own understanding decision for the test replay; success never marks it. Called by {@link renderTestReplay}.
   * @param message - The current Study message.
   * @param replaying - Whether a browser recording is shown.
   * @example renderTestReplayUnderstanding(message, false)
   */
  const renderTestReplayUnderstanding = (
    message: StudyViewMessage,
    replaying: boolean,
  ): void => {
    const decision = message.nodeHistoryLearningDecision
    const understanding = element('node-history-understood') as HTMLInputElement
    understanding.checked = decision?.understood ?? false
    understanding.disabled =
      !message.nodeHistory || message.loading || replaying
    understanding.setAttribute('aria-disabled', String(understanding.disabled))
    text(
      'node-history-understanding-state',
      decision
        ? decision.understood
          ? `Learner marked understood · ${decision.at}`
          : `Learner marked for review · ${decision.at}`
        : replayWords.understandingNote,
    )
  }
  // The step each per-step check shows now, by the check's id; the check's change handler reads it.
  const shownStepChecks = new Map<string, string | undefined>()
  /**
   * Words the state line under a per-step check: a failed or running save first, then an unreadable file, the learner's mark with its time, and the review flag for a step that changed after it was marked; empty otherwise. Called by {@link drawStepCheck}.
   * @param view - The Study message's per-step view.
   * @param entry - The selected step's entry in it.
   * @returns The line, empty when nothing is to be said.
   * @example stepStateLine(view, entry) // => 'Marked understood · 11/10/2026, 9:00:00 AM'
   */
  const stepStateLine = (
    view: NonNullable<StudyViewMessage['stepUnderstanding']> | undefined,
    entry:
      | NonNullable<StudyViewMessage['stepUnderstanding']>['steps'][number]
      | undefined,
  ): string => {
    const words = options.stepUnderstanding
    const time = (value: string | undefined): string =>
      value ? new Date(value).toLocaleString() : ''
    if (!view || !entry) return ''
    // A failure stays on its own step until that step's next press.
    if (entry.failure) return entry.failure
    if (entry.saving) return words.saving
    if (view.status === 'unreadable') return words.unreadable
    if (entry.understood) return `${words.marked}${time(entry.at)}`
    if (entry.reviewNeeded) return `${words.review}${time(entry.reviewAt)}`
    return ''
  }
  /**
   * Finds the selected step's entry in the step-understanding view; called by {@link drawStepCheck} and the check's change listener.
   * @param view - The step-understanding view, if any.
   * @param stepId - The step, if any.
   * @returns The step's entry, or `undefined` when there is none.
   * @example findStepEntry(view, 'stop-1')?.understood
   */
  const findStepEntry = (
    view: StudyViewMessage['stepUnderstanding'],
    stepId: string | undefined,
  ):
    | NonNullable<StudyViewMessage['stepUnderstanding']>['steps'][number]
    | undefined =>
    stepId === undefined
      ? undefined
      : view?.steps.find((value) => value.stepId === stepId)
  /**
   * Words the progress line of the per-step checks; called by {@link drawStepCheck} when the counts are known.
   * @param view - The ready step-understanding view.
   * @returns The progress sentence with both counts filled in.
   * @example stepProgressLine(view) // => 'Steps understood: 2 of 5'
   */
  const stepProgressLine = (
    view: NonNullable<StudyViewMessage['stepUnderstanding']>,
  ): string =>
    options.stepUnderstanding.progress
      .replace('{n}', String(view.understoodCount))
      .replace('{m}', String(view.selectableCount))
  /**
   * Sets a per-step check to the extension's state; called by {@link drawStepCheck}.
   * @param input - The check.
   * @param message - The current Study message.
   * @param view - The step-understanding view, if any.
   * @param entry - The selected step's entry, if any.
   * @example drawStepCheckInput(input, message, view, entry)
   */
  const drawStepCheckInput = (
    input: HTMLInputElement,
    message: StudyViewMessage,
    view: StudyViewMessage['stepUnderstanding'],
    entry: ReturnType<typeof findStepEntry>,
  ): void => {
    input.checked = entry?.understood ?? false
    input.disabled = message.loading || view?.status !== 'ready' || !entry
    input.setAttribute(
      'aria-disabled',
      String(input.disabled || Boolean(entry?.saving)),
    )
  }
  /**
   * Draws one per-step check: the check, its state line and the progress line, for the selected step only, so a result can never be drawn on another step. Called by {@link renderLearningStep} for a browser replay and {@link renderNodeStepCheck} for every Node family.
   * The check is disabled while the replay loads or its decisions are unknown; a pending save only sets aria-disabled, so the keyboard focus stays on the check. The progress line is hidden while the counts are unknown.
   * @param ids - The element ids of the check, its state line and its progress line.
   * @param message - The current Study message.
   * @param stepId - The selected step, if any.
   * @example drawStepCheck({ check: 'node-step-understood', state: 'node-step-state', progress: 'node-step-progress' }, message, 'stop-1')
   */
  const drawStepCheck = (
    ids: { check: string; state: string; progress: string },
    message: StudyViewMessage,
    stepId: string | undefined,
  ): void => {
    const view = message.stepUnderstanding
    const entry = findStepEntry(view, stepId)
    shownStepChecks.set(ids.check, entry ? stepId : undefined)
    drawStepCheckInput(
      element(ids.check) as HTMLInputElement,
      message,
      view,
      entry,
    )
    text(ids.state, stepStateLine(view, entry))
    const known = !message.loading && view?.status === 'ready'
    element(ids.progress).hidden = !known
    text(ids.progress, known && view ? stepProgressLine(view) : '')
  }
  /**
   * Tells whether a press of a per-step check must send nothing because the replay is missing, loading, or the check is already disabled; called by {@link wireStepCheck}.
   * @param input - The pressed check.
   * @returns `true` when nothing may be sent.
   * @example if (stepPressBlocked(input)) return
   */
  const stepPressBlocked = (input: HTMLInputElement): boolean =>
    !current ||
    current.loading ||
    input.getAttribute('aria-disabled') === 'true'
  /**
   * Sends the learner's press of a per-step check; the check shows the extension's state, so it goes back to it at once, and a press while that step saves, loads or is unknown sends nothing.
   * @param checkId - The check's element id.
   * @example wireStepCheck('learning-step-understood')
   */
  const wireStepCheck = (checkId: string): void => {
    element(checkId).addEventListener('change', (event) => {
      if (!(event.target instanceof HTMLInputElement)) return
      const understood = event.target.checked
      const stepId = shownStepChecks.get(checkId)
      const view = current?.stepUnderstanding
      const entry = findStepEntry(view, stepId)
      event.target.checked = entry?.understood ?? false
      if (!view || stepId === undefined || stepPressBlocked(event.target))
        return
      // The hash of the step as drawn, so the extension refuses the press when the step changed before it arrived.
      event.target.setAttribute('aria-disabled', 'true')
      send({
        type: 'step-understanding',
        studyId: view.studyId,
        stepId,
        stepHash: entry?.stepHash,
        understood,
      })
    })
  }
  wireStepCheck('learning-step-understood')
  wireStepCheck('node-step-understood')
  /**
   * Picks the browser replay's selected step for the step block; called by {@link renderLearningStep}.
   * @param message - The current Study message.
   * @param learning - The browser replay's learning summary, if any.
   * @param recording - The browser replay's state, if any.
   * @returns The chosen step's id, or `undefined` when no step is shown.
   * @example pickShownLearningStep(message, recording.learningSummary, recording)
   */
  const pickShownLearningStep = (
    message: StudyViewMessage,
    learning: NonNullable<StudyViewMessage['recording']>['learningSummary'],
    recording: StudyViewMessage['recording'],
  ): string | undefined => {
    if (!learning || !recording) return undefined
    return pickLearningStep({
      steps: learning.content.steps.map((step) => ({
        id: step.id,
        ...(step.reference && 'snapshotUri' in step.reference
          ? { snapshotUri: step.reference.snapshotUri }
          : {}),
      })),
      positions: learning.positions,
      presentedSnapshotUri: message.model.observation?.snapshotUri,
      presentedMs: recording.presentedMs,
      chosen:
        chosenStep?.studyId === recording.studyId ? chosenStep : undefined,
      toleranceMs: options.operations.momentToleranceMs,
    })
  }
  /**
   * Draws a browser replay's selected-step block below the sequence: `Step <n> · <label>`, the step's explanation and its check. The step is the learner's chosen one while its position is presented, else the first step with a recorded position that matches the presented observation; with none the block is hidden. Called by the Study message handler for every message.
   * @param message - The current Study message.
   * @param learning - The browser replay's learning summary, if any.
   * @param recording - The browser replay's state, if any.
   * @example renderLearningStep(message, recording.learningSummary, recording)
   */
  const renderLearningStep = (
    message: StudyViewMessage,
    learning: NonNullable<StudyViewMessage['recording']>['learningSummary'],
    recording: StudyViewMessage['recording'],
  ): void => {
    const steps = learning?.content.steps ?? []
    const stepId = pickShownLearningStep(message, learning, recording)
    const index = steps.findIndex((step) => step.id === stepId)
    const step = steps[index]
    element('learning-step').hidden = !step
    text(
      'learning-step-heading',
      step
        ? `${options.stepUnderstanding.stepHeading} ${index + 1} · ${step.label}`
        : '',
    )
    text('learning-step-explanation', step?.explanation ?? '')
    drawStepCheck(
      {
        check: 'learning-step-understood',
        state: 'learning-step-state',
        progress: 'learning-step-progress',
      },
      message,
      step?.id,
    )
  }
  /**
   * Draws a Node family replay's per-step check below the moment block: the check, its state line and the progress line for the selected step; hidden while no step is selected or a moment is pending. Called by {@link renderTestReplayLearning} for every Study message.
   * @param message - The current Study message.
   * @param section - The section's worded view, which names the selected step.
   * @param learning - The replay's learning material, if any.
   * @example renderNodeStepCheck(message, message.nodeHistorySection, message.nodeHistoryLearningSummary)
   */
  const renderNodeStepCheck = (
    message: StudyViewMessage,
    section: StudyViewMessage['nodeHistorySection'],
    learning: StudyViewMessage['nodeHistoryLearningSummary'],
  ): void => {
    const steps = learning?.content.steps ?? []
    const step = message.nodeHistoryPosition?.pending
      ? undefined
      : steps.find((value) => value.id === section?.selectedStepId)
    element('node-step').hidden = !step
    drawStepCheck(
      {
        check: 'node-step-understood',
        state: 'node-step-state',
        progress: 'node-step-progress',
      },
      message,
      step?.id,
    )
  }
  /**
   * Fills the test replay's collapsed event list (DS16): `Events (<count>)`, the page controls and one humanized row per event of the page, each with Select event and, at a stop whose captured source verifies, Inspect in native debugger; keyboard focus returns to the same control after the list is drawn again. Called by {@link renderTestReplay}.
   * @param message - The current Study message.
   * @param section - The section's worded view.
   * @param replaying - Whether a browser recording is shown.
   * @example renderTestReplayEvents(message, message.nodeHistorySection, false)
   */
  const renderTestReplayEvents = (
    message: StudyViewMessage,
    section: StudyViewMessage['nodeHistorySection'],
    replaying: boolean,
  ): void => {
    const entries = message.nodeHistory?.entries ?? []
    text('node-history-events-summary', section?.events ?? 'Events')
    renderTestReplayEventPage(message)
    // Rendering the list again replaces its buttons; remember which control had keyboard focus.
    const list = element('node-history-events'),
      focused = focusedTestReplayEventControl(list)
    replace(
      'node-history-events',
      testReplayEventListKey(message, section, replaying),
      () =>
        entries.map((entry) =>
          testReplayEventRow(entry, message, section, replaying),
        ),
    )
    // Keyboard focus returns to the same event's control after the list was drawn again.
    if (focused && !list.contains(document.activeElement))
      moveFocusOf(
        focused.control,
        () =>
          Array.from(
            list.querySelectorAll<HTMLButtonElement>(
              'button[data-node-history-sequence]',
            ),
          ).find(
            (control) =>
              control.dataset.nodeHistorySequence === focused.sequence &&
              (control.dataset.inspectNodeHistoryStop === 'true') ===
                focused.inspect,
          ),
        // As before this rule: the event's control is brought into view with the focus.
        {},
      )
  }
  /**
   * Finds the event list's control that has keyboard focus, before the list is drawn again; called by {@link renderTestReplayEvents}.
   * @param list - The event list.
   * @returns The control with its event's sequence and whether it is the stop's Inspect, or `undefined` when the keyboard stands elsewhere.
   * @example focusedTestReplayEventControl(element('node-history-events')) // => { control, sequence: '4', inspect: true }
   */
  const focusedTestReplayEventControl = (
    list: HTMLElement,
  ):
    | {
        control: HTMLButtonElement
        sequence: string | undefined
        inspect: boolean
      }
    | undefined => {
    const keyboardStandsAt = keyboardControl()
    if (
      !(keyboardStandsAt instanceof HTMLButtonElement) ||
      !list.contains(keyboardStandsAt)
    )
      return undefined
    return {
      control: keyboardStandsAt,
      sequence: keyboardStandsAt.dataset.nodeHistorySequence,
      inspect: keyboardStandsAt.dataset.inspectNodeHistoryStop === 'true',
    }
  }
  /**
   * Gives what the event list is drawn from, so it is drawn again only when one of them changes; called by {@link renderTestReplayEvents}.
   * The selected stop's Inspect follows the native session and the captured source, so a change in either draws the list again.
   * @param message - The current Study message.
   * @param section - The section's worded view, which holds the verdict.
   * @param replaying - Whether a browser recording is shown.
   * @returns The list's render key.
   * @example testReplayEventListKey(message, message.nodeHistorySection, false)
   */
  const testReplayEventListKey = (
    message: StudyViewMessage,
    section: StudyViewMessage['nodeHistorySection'],
    replaying: boolean,
  ): unknown[] => {
    // No selected moment reads as a position without fields.
    const position: Partial<
      NonNullable<StudyViewMessage['nodeHistoryPosition']>
    > = message.nodeHistoryPosition ?? {}
    return [
      message.nodeHistory?.entries ?? [],
      message.nodeServerEvents ?? [],
      message.nodeExtensionEvents ?? [],
      replaying,
      position.sequence,
      Boolean(position.pending),
      Boolean(position.debuggerAvailable),
      position.sourceAvailable,
      message.nodeHistoryUnverifiedStops ?? [],
      section?.verdict,
    ]
  }
  /**
   * Sets the event list's page line and its Previous page and Next page; called by {@link renderTestReplayEvents}.
   * @param message - The current Study message.
   * @example renderTestReplayEventPage(message)
   */
  const renderTestReplayEventPage = (message: StudyViewMessage): void => {
    const page = message.nodeHistoryPage ?? 0,
      pageCount = message.nodeHistoryPageCount ?? 0
    text(
      'node-history-page',
      message.nodeHistory
        ? `Page ${page + 1} of ${Math.max(pageCount, 1)}`
        : '',
    )
    setDisabled('node-history-previous', !message.nodeHistory || page === 0)
    setDisabled(
      'node-history-next',
      !message.nodeHistory || page + 1 >= pageCount,
    )
  }
  /**
   * Builds one row of the test replay's event list: `Output · <channel> · <t> s` with its text, `Stop <n> · <path>:<line>:<column> · <t> s` with its frame, that it counts by its timing where it does, and captured facts, or `Result · <verdict> · <t> s` with the output tail, then its controls; called by {@link renderTestReplayEvents}.
   * @param entry - The event.
   * @param message - The current Study message.
   * @param section - The section's worded view, which holds the verdict.
   * @param replaying - Whether a browser recording is shown.
   * @returns The row.
   * @example testReplayEventRow(history.entries[0], message, section, false)
   */
  const testReplayEventRow = (
    entry: NonNullable<StudyViewMessage['nodeHistory']>['entries'][number],
    message: StudyViewMessage,
    section: StudyViewMessage['nodeHistorySection'],
    replaying: boolean,
  ): HTMLElement => {
    const row = document.createElement('article'),
      heading = document.createElement('h3'),
      body = document.createElement('pre')
    row.className = 'node-history-event'
    // A server replay's host words each of its events; a test replay's are worded here.
    const words =
      (message.nodeServerEvents ?? message.nodeExtensionEvents)?.find(
        (event) => event.sequence === entry.sequence,
      ) ?? testReplayEventWords(entry, section)
    heading.textContent = words.heading
    body.textContent = words.body
    const { isSelected, loading } = testReplayEventRowState(entry, message)
    row.append(
      heading,
      body,
      testReplayEventSelect(entry.sequence, isSelected, replaying),
    )
    markTestReplayEventRow(row, isSelected, loading)
    // A stop's Inspect waits for the commit while its row loads, so no control acts on the earlier stop.
    if (entry.type === 'stop' && !loading)
      row.append(
        testReplayInspectControl(entry, message, isSelected, replaying),
      )
    return row
  }
  /**
   * Says whether an event is the selected one and whether it is still loading: the selection has left the committed moment for it and not committed it yet (D29); called by {@link testReplayEventRow}.
   * @param entry - The event.
   * @param message - The current Study message.
   * @returns Whether the event is selected, and whether it loads.
   * @example testReplayEventRowState(stop, message) // => { isSelected: true, loading: true } while the host shows that stop
   */
  const testReplayEventRowState = (
    entry: NonNullable<StudyViewMessage['nodeHistory']>['entries'][number],
    message: StudyViewMessage,
  ): { isSelected: boolean; loading: boolean } => {
    const position = message.nodeHistoryPosition
    const isSelected = entry.sequence === position?.sequence
    return { isSelected, loading: isSelected && position?.pending === true }
  }
  /**
   * Builds an event row's Select event control, pressed and inert on the selected event; called by {@link testReplayEventRow}.
   * @param sequence - The event's sequence, which the press sends.
   * @param isSelected - Whether the event is the selected one.
   * @param replaying - Whether a browser recording is shown, which disables the control.
   * @returns The control.
   * @example testReplayEventSelect(4, true, false).textContent // => 'Selected event'
   */
  const testReplayEventSelect = (
    sequence: number,
    isSelected: boolean,
    replaying: boolean,
  ): HTMLButtonElement => {
    const select = document.createElement('button')
    select.type = 'button'
    select.dataset.nodeHistorySequence = String(sequence)
    select.textContent = isSelected ? 'Selected event' : 'Select event'
    // The selected control stays focusable so keyboard focus survives the press; it then sends nothing.
    select.disabled = replaying
    if (isSelected) select.setAttribute('aria-disabled', 'true')
    select.setAttribute('aria-pressed', String(isSelected))
    return select
  }
  /**
   * Marks the selected event's row as the current one, and as busy while it loads until the host commits it (D29); called by {@link testReplayEventRow}.
   * @param row - The event's row.
   * @param isSelected - Whether the event is the selected one.
   * @param loading - Whether the selected event is still loading.
   * @example markTestReplayEventRow(row, true, true) // row: aria-current="true" aria-busy="true"
   */
  const markTestReplayEventRow = (
    row: HTMLElement,
    isSelected: boolean,
    loading: boolean,
  ): void => {
    if (isSelected) row.setAttribute('aria-current', 'true')
    if (loading) row.setAttribute('aria-busy', 'true')
  }
  /**
   * Words one event of the test replay's event list: `Output · <channel> · <t> s` with its text, `Stop <n> · <path>:<line>:<column> · <t> s` with its frame and captured facts, or `Result · <verdict> · <t> s` with the output tail; called by {@link testReplayEventRow}.
   * @param entry - The event.
   * @param section - The section's worded view, which holds the verdict.
   * @returns The row's heading and body text.
   * @example testReplayEventWords(output, section) // => { heading: 'Output · stdout · 0.12 s', body: 'RUN src/a.test.ts\n' }
   */
  const testReplayEventWords = (
    entry: NonNullable<StudyViewMessage['nodeHistory']>['entries'][number],
    section: StudyViewMessage['nodeHistorySection'],
  ): { heading: string; body: string } => {
    const words = options.testReplay,
      time = seconds(entry.elapsedMs)
    if (entry.type === 'output')
      return {
        heading: `${words.eventOutput} · ${entry.channel} · ${time}`,
        body: entry.text,
      }
    if (entry.type === 'stop')
      return {
        heading: `${words.eventStop} ${entry.index + 1} · ${entry.source.path}:${entry.source.line}:${entry.source.column} · ${time}`,
        body: [
          entry.frame.name,
          // A stop that counts by its timing says so in its row too.
          ...(entry.attribution ? [options.timingStop] : []),
          ...entry.facts.map((fact) => `${fact.path}: ${fact.display}`),
        ].join('\n'),
      }
    // The host leaves a journal's storage-only entry out of every test replay it opens (testReplayHistoryOf), so no row words one; its time alone would stand in.
    if (entry.type === 'stops-unattributed') return { heading: time, body: '' }
    return {
      heading: `${words.eventResult} · ${section?.verdict ?? ''} · ${time}`,
      body: entry.outputTail,
    }
  }
  /**
   * Says whether a stop can be inspected in the native debugger: the extension verified its captured source (the host names every shown stop that failed in `nodeHistoryUnverifiedStops`), and a selected stop's source is available; called by {@link testReplayInspectControl}.
   * @param entry - The stop.
   * @param message - The current Study message.
   * @param isSelected - Whether the stop is the selected event.
   * @returns `true` when Inspect in native debugger is offered.
   * @example testReplayStopInspectable(stop, message, false) // => true
   */
  const testReplayStopInspectable = (
    entry: Extract<
      NonNullable<StudyViewMessage['nodeHistory']>['entries'][number],
      { type: 'stop' }
    >,
    message: StudyViewMessage,
    isSelected: boolean,
  ): boolean =>
    // The extension verified every shown stop's captured source (path, line, column and text hash); one that failed cannot be inspected.
    !(message.nodeHistoryUnverifiedStops ?? []).includes(entry.sequence) &&
    !(isSelected && message.nodeHistoryPosition?.sourceAvailable === false)
  /**
   * Builds a stop row's Inspect in native debugger, or the line that its captured source cannot be inspected; called by {@link testReplayEventRow}.
   * A stop is inspectable when the extension verified its captured source.
   * @param entry - The stop.
   * @param message - The current Study message.
   * @param isSelected - Whether the stop is the selected event.
   * @param replaying - Whether a browser recording is shown.
   * @returns The control, or the muted line.
   * @example testReplayInspectControl(stop, message, true, false)
   */
  const testReplayInspectControl = (
    entry: Extract<
      NonNullable<StudyViewMessage['nodeHistory']>['entries'][number],
      { type: 'stop' }
    >,
    message: StudyViewMessage,
    isSelected: boolean,
    replaying: boolean,
  ): HTMLElement => {
    if (!testReplayStopInspectable(entry, message, isSelected)) {
      const unavailable = document.createElement('p')
      unavailable.className = 'muted'
      unavailable.textContent =
        'Matching captured source is unavailable for native debugging.'
      return unavailable
    }
    const shown =
      isSelected && Boolean(message.nodeHistoryPosition?.debuggerAvailable)
    const inspect = document.createElement('button')
    inspect.type = 'button'
    inspect.dataset.nodeHistorySequence = String(entry.sequence)
    inspect.dataset.inspectNodeHistoryStop = 'true'
    inspect.textContent = shown
      ? 'Debugger stop selected'
      : 'Inspect in native debugger'
    // The pressed Inspect stays focusable so keyboard focus survives the press; it then sends nothing.
    inspect.disabled = replaying
    if (shown) inspect.setAttribute('aria-disabled', 'true')
    inspect.setAttribute('aria-pressed', String(shown))
    return inspect
  }
  /**
   * Says whether this window's run is over, so no pause of it can be returned to or continued and no time limit still counts; read by {@link showsLiveStrip} and before the deadline's line is written.
   * @param message - The current Study message.
   * @returns `true` once the run completed, ended, failed or stopped, and without a run.
   * @example isLiveRunOver({ ...message, liveState: 'ended' }) // => true
   */
  const isLiveRunOver = (message: StudyViewMessage): boolean =>
    !message.liveState || options.overRunStates.includes(message.liveState)
  /**
   * Says whether this pane shows the live strip for a Study message; read by {@link liveStripStatus}.
   * A replay's summary starts with the replay (region 2 of the approved image), so it shows the strip only beside a run that still goes on. Outside a replay an ended run keeps its strip until it is stopped, because Stop is what releases it.
   * @param message - The current Study message.
   * @returns `true` while a run of this window has not stopped, except in the bottom panel during a replay ({@link isReplayInBottomPanel}) and in a replay's summary once the run is over ({@link isLiveRunOver}).
   * @example showsLiveStrip({ ...message, liveState: 'ended', replayFamily: 'test' }) // => false
   */
  const showsLiveStrip = (message: StudyViewMessage): boolean =>
    Boolean(message.liveState) &&
    message.liveState !== 'stopped' &&
    !isReplayInBottomPanel(message) &&
    !(replayFamilyOf(message) && isLiveRunOver(message))
  /**
   * Shows of the live strip's controls those that can act on the run; called on every Study message.
   * A recorded moment is no pause of the run, so a replay's summary offers Continue only where it acts. A run without a page is explained in the chat and continued there or in the debugger: the strip offers its Stop while it goes on, and Return to current pause only to leave a replay.
   * @param message - The current Study message.
   * @example offerLiveControls({ ...message, liveState: 'completed', liveRunHasNoPage: true }) // the strip says the state and offers nothing
   */
  const offerLiveControls = (message: StudyViewMessage): void => {
    const hasNoPage = message.liveRunHasNoPage === true
    button('continue')!.hidden =
      (hasNoPage || Boolean(replayFamilyOf(message))) &&
      !message.model.continueArguments
    button('return-current')!.hidden = hasNoPage && !message.nodeHistory
    button('stop')!.hidden = hasNoPage && isLiveRunOver(message)
  }
  /**
   * Gives what the live strip's status says; read on every Study message.
   * The strip is never taken from the page: its status is empty while this pane does not show the strip ({@link showsLiveStrip}), and the stylesheet shows nothing of a strip whose status is empty. The first state of a run therefore changes a status region that exists.
   * @param message - The current Study message.
   * @param profileTitle - The title of the live run's profile, when the message lists that profile.
   * @returns
   * - The pane does not show the strip (no run of this window is live, or the bottom panel shows a replay): an empty text
   * - The run is paused at an item of the study whose title this window knows: its title and that item
   * - Otherwise, as at a stop of a test or a script: its title and its state
   * @example liveStripStatus(message, 'Repository operation') // => 'Repository operation — paused at Theme'
   */
  const liveStripStatus = (
    message: StudyViewMessage,
    profileTitle: string | undefined,
  ): string => {
    if (!showsLiveStrip(message)) return ''
    const { currentItemTitle } = message.model
    return currentItemTitle
      ? `${liveRunName(message, profileTitle, 'Live study')} — paused at ${currentItemTitle}`
      : `${liveRunName(message, profileTitle, 'Runtime')} — ${message.liveState}`
  }
  /**
   * Says whether this pane shows the replay transport for a Study message; read on every Study message before the transport is written.
   * @param message - The current Study message.
   * @returns
   * - No replay of either family is shown ({@link replayFamilyOf}): `false`
   * - The Study pane while the bottom panel is visible, which owns the transport then: `false`
   * - Otherwise: `true`
   * @example showsTransport(message) // => true in the bottom panel's pane during a replay
   */
  const showsTransport = (message: StudyViewMessage): boolean =>
    Boolean(replayFamilyOf(message)) &&
    !(message.playbackPanelVisible && !isBottomPanel)
  /**
   * Shows the replay transport or leaves it out without taking it from the page; called on every Study message before the transport's parts are written.
   * The section stays rendered, so its status regions exist before their first text. A transport this pane does not show has empty status regions, which is what the stylesheet reads to show nothing of it, and no name, so it is no empty landmark; a shown transport is the landmark its name makes.
   * @param isShown - Whether this pane shows the transport, see {@link showsTransport}.
   * @example offerTransport(showsTransport(message))
   */
  const offerTransport = (isShown: boolean): void => {
    if (isShown) {
      transport.setAttribute('aria-label', options.replayTransportLabel)
      return
    }
    transport.removeAttribute('aria-label')
    for (const regionId of [
      'recording-status',
      'application-covered-remedy',
      'playback-hint',
    ])
      text(regionId, '')
  }
  /**
   * Makes each title that its two-line clamp cuts a tab stop, so the keyboard can open it (a focused title is shown whole), and takes the tab stop from a title that fits; called after every Study message and when the pane is resized.
   * A focused title is not measured: it is shown whole and would read as fitting.
   * @example offerClampedTitles()
   */
  const offerClampedTitles = (): void => {
    for (const heading of [
      element('title'),
      element('learning-title'),
      element('node-learning-title'),
    ]) {
      if (document.activeElement === heading) continue
      if (heading.scrollHeight > heading.clientHeight) heading.tabIndex = 0
      // A heading that takes a lost focus (the summary's title, DS-E) stays focusable by script, out of the tab order.
      else if (heading.hasAttribute('data-focus-fallback'))
        heading.tabIndex = -1
      else heading.removeAttribute('tabindex')
    }
  }
  window.addEventListener('resize', offerClampedTitles)
  /**
   * Says whether the test replay section is in the page for a message, so an open's scroll token is spent only on a section that can be scrolled to (F371); called by {@link revealNodeHistoryOnOpen}.
   * @param message - The current Study message.
   * @returns `false` while the message loads, names no section, or shows a browser replay in the bottom panel (which holds the section back).
   * @example isNodeHistoryRevealable(message) // => false for a message whose nodeHistorySection is absent
   */
  const isNodeHistoryRevealable = (message: StudyViewMessage): boolean =>
    !message.loading &&
    Boolean(message.nodeHistorySection) &&
    !isReplayInBottomPanel(message)
  /**
   * Puts the test replay in view once per open, so nothing above it pushes it out of sight (F156, D32): in the summary composition the summary from its top, whose title the section follows (Cycle 0051, DS-B), else the section itself; called after every Study message.
   * A message without a new scroll token leaves the learner's scroll alone; the token is kept, not spent, until the section shows (F371).
   * @param message - The current Study message.
   * @example revealNodeHistoryOnOpen(message) // the section scrolled to the top once for token 7
   */
  const revealNodeHistoryOnOpen = (message: StudyViewMessage): void => {
    const token = message.nodeHistoryScrollToken
    if (
      token === undefined ||
      token === scrolledNodeHistoryToken ||
      !isNodeHistoryRevealable(message)
    )
      return
    scrolledNodeHistoryToken = token
    if (replayFamilyOf(message) === 'test')
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
    else
      element('node-history').scrollIntoView({
        block: 'start',
        inline: 'nearest',
        behavior: 'instant',
      })
  }
  // Listeners of one event run in the order they were added: this one reads the focus before the message changes the page.
  window.addEventListener('message', readFocusHolder)
  window.addEventListener('message', (event) => {
    const message:
      | StudyViewMessage
      | PresentationPoseCapture
      | PresentationPoseRestore
      | OpenRequestSettled
      | StudyFilesCopied = event.data
    if (message?.type === 'open-request-settled') {
      settleOpenRequest(message)
      return
    }
    if (message?.type === 'study-files-copied') {
      showStudyFilesCopied(message)
      return
    }
    if (message?.type === 'capture-presentation-pose') {
      capturePose(message)
      return
    }
    if (message?.type === 'restore-presentation-pose') {
      restorePose(message)
      return
    }
    if (message?.type !== 'study') return
    const incoming = message.presentation
    if (
      poseTransaction &&
      (incoming?.state !== 'applying' ||
        incoming.presentationId !== poseTransaction.request.presentationId ||
        incoming.presentationControlRevision !==
          poseTransaction.request.expectedRevision)
    )
      poseTransaction = undefined
    current = message
    forgetSoughtOperationOfOtherReplay(message)
    useReplayWords(message)
    // The summary composition lays out either replay family alike (Cycle 0051, DS-A); `recording` is read for a browser recording's own parts only.
    const { model, recording } = message,
      replayFamily = replayFamilyOf(message),
      contentTab = message.contentTab ?? model.selection.tab
    document.body.dataset.contentTab = contentTab
    document.body.dataset.replay = String(Boolean(replayFamily))
    document.body.dataset.replayFamily = replayFamily ?? ''
    text('reader-kind', replayFamily ? 'Learning summary' : 'Codebook study')
    const shouldRevealFollowedPause =
      contentTab === 'live' &&
      !replayFamily &&
      model.selection.follow &&
      Boolean(model.observation) &&
      model.observation?.id !== revealedFollowedObservationId &&
      window.innerWidth <= options.compactReaderMaxWidthPx
    foldPaneControlsForTab(contentTab, Boolean(replayFamily))
    const mode = message.presentation,
      applying = mode?.state === 'applying'
    if (mode) {
      document.body.dataset.presentation = mode.mode
      const descriptor = options.presentations.find(
        (descriptor) => descriptor.mode === mode.mode,
      )
      text(
        'presentation-caption',
        replayFamily
          ? 'Recorded application and source stay in the editor; learning summary stays in the sidebar.'
          : (descriptor?.description ?? ''),
      )
      text('presentation-status', presentationStatus(mode))
      for (const control of Array.from(
        document.querySelectorAll<HTMLButtonElement>('[data-presentation]'),
      )) {
        control.disabled = applying
        if (control.dataset.presentation === 'save-preference')
          control.hidden =
            Boolean(replayFamily) ||
            mode.preference.status !== 'failed' ||
            !mode.layoutConfirmed
      }
      button('arrange')!.textContent =
        `Restore ${descriptor?.title ?? 'presentation'} layout`
    }
    // A native sidebar cannot use the retired central explanation pane's enlargement action.
    button('enlarge-context')!.hidden = Boolean(replayFamily)
    button('read-context')!.textContent = replayFamily
      ? 'Summary'
      : 'Explanation'
    button('read-context')!.setAttribute(
      'aria-label',
      replayFamily ? 'Read learning summary' : 'Read explanation',
    )
    button('focus-context')!.textContent = replayFamily
      ? 'Focus learning summary'
      : 'Focus explanation'
    button('return-wiki')!.hidden = !message.repositoryReturnAvailable
    button('open-article')!.hidden =
      !message.repositoryArticleAvailable ||
      Boolean(message.repositoryReturnAvailable)
    element('next-scenario').hidden = Boolean(replayFamily)
    element('study-controls').hidden = Boolean(replayFamily)
    // A visible bottom panel owns transport; closing it restores the summary fallback.
    const isTransportShown = showsTransport(message)
    offerTransport(isTransportShown)
    renderFamilyTransport(message, isTransportShown)
    // The run-level note shows once, in the transport, whether the Learning summary is open or collapsed.
    element('first-execution-note').hidden = !(
      isTransportShown && recording?.firstExecutionNote
    )
    if (recording) {
      const range = recording.range,
        pending = recording.cleared && recording.readiness === 'loading'
      const timeline = recording.historyTimeline ?? {
        status: 'unknown' as const,
      }
      const presentedMs = recording.presentedMs
      const selectedHistoryGap =
        timeline.status === 'mapped' &&
        isInHistoryGap({
          presentedMs,
          gaps: timeline.gaps,
          recordedPoints: timeline.recordedPoints,
          recordingEndMs: range?.endMs,
        })
      // The transport's status regions carry text only in the pane that shows the transport; in the other pane they stay as empty as {@link offerTransport} left them.
      if (isTransportShown) {
        text(
          'recording-status',
          recording.readiness === 'failed'
            ? 'Playback stopped — presentation unavailable'
            : pending
              ? 'Loading matching image, source and values…'
              : `${recording.mode === 'playing' ? 'Playing' : 'Paused'} · ${recording.recordingStatus ?? 'Loading recording'}${selectedHistoryGap ? ' · Not recorded at this moment' : ''}${recording.applicationCovered ? ` · ${options.applicationCovered.label}` : ''}`,
        )
        text(
          'application-covered-remedy',
          coveredAnnouncement(recording, message.loading),
        )
      }
      positionReadout(
        recording.presentedMs === undefined
          ? undefined
          : seconds(recording.presentedMs),
        range
          ? `${seconds(range.endMs)}${range.endKnown ? '' : ' — last verified time; end unknown'}`
          : undefined,
        range ? seconds(range.endMs).length : 0,
      )
      text(
        'playback-pending',
        pending
          ? `Requested ${recording.requestedMs === undefined ? 'saved position' : seconds(recording.requestedMs)}. Waiting for a matching presentation.`
          : '',
      )
      const failed = recording.readiness === 'failed',
        diagnostic = [
          recording.reason,
          recording.recordingReason,
          recording.contextReason,
          recording.missing,
        ]
          .filter(Boolean)
          .join('\n')
      // Keep recovery readable while preserving copyable technical detail and nonfailed partial-recording warnings.
      text(
        'playback-reason',
        failed ? options.playbackFailureRecovery : diagnostic,
      )
      // Unloaded native values are guidance, not an error; a failed moment shows only its recovery.
      if (isTransportShown)
        text(
          'playback-hint',
          !failed && recording.nativeValuesUninspected
            ? options.nativeValuesHint
            : '',
        )
      // The hint comes with a control that opens Run and Debug and expands Variables in one click.
      offerShowVariables(
        'playback-show-variables',
        !failed && Boolean(recording.nativeValuesUninspected),
        options.replayTransportFocus,
        'recording-transport',
      )
      text('playback-diagnostic', failed ? diagnostic : '')
      element('playback-diagnostics').hidden = !failed || !diagnostic
      const toggle = element('playback-toggle')
      if (toggle instanceof HTMLButtonElement) {
        const pause = recording.mode === 'playing' || pending
        toggle.dataset.playback = pause ? 'pause' : 'play'
        toggle.textContent = pause ? 'Pause' : 'Play'
        toggle.setAttribute(
          'aria-label',
          pause ? 'Pause playback' : 'Play recording',
        )
        toggle.title = pause ? 'Pause playback' : 'Play recording'
        toggle.disabled =
          !pause &&
          (recording.readiness !== 'ready' ||
            !range ||
            recording.presentedMs === range.endMs)
      }
      for (const direction of ['previous', 'next'] as const) {
        const control = element(`${direction}-moment`)
        if (control instanceof HTMLButtonElement) {
          const step = recordedStep(direction)
          control.disabled = step === undefined
          // A server stop's name is part of the control's name, so the learner hears where the move goes; a disabled control has no target and keeps its plain label.
          const target =
            step === undefined
              ? undefined
              : current?.moments.find((moment) => moment.elapsedMs === step)
                  ?.pauseName
          const base = `${direction === 'previous' ? 'Previous' : 'Next'} recorded stop`
          const label = target ? `${base}: ${target.text}` : base
          control.setAttribute('aria-label', label)
          control.title = label
        }
      }
      announceSelectedPause(message, isTransportShown)
      const start = document.querySelector<HTMLButtonElement>(
        '[data-playback="start"]',
      )
      if (start) start.disabled = !range
      const playhead = element('playhead')
      if (playhead instanceof HTMLInputElement) {
        playhead.disabled = !range
        playhead.min = String(range?.startMs ?? 0)
        playhead.max = String(range?.endMs ?? 0)
        if (!scrubbing)
          playhead.value = String(recording.presentedMs ?? range?.startMs ?? 0)
        playhead.setAttribute(
          'aria-valuetext',
          recording.presentedMs === undefined
            ? 'No recorded position presented'
            : `${seconds(recording.presentedMs)} presented${range?.endKnown === false ? '; recording end unknown' : ''}`,
        )
      }
      const mapped =
        timeline.status === 'mapped' && range && range.endMs > range.startMs
      const marks = mapped
        ? {
            startMs: range.startMs,
            endMs: range.endMs,
            gaps: timeline.gaps,
            recordedPoints: timeline.recordedPoints,
          }
        : undefined
      renderTimelineCoverage(
        element('history-coverage'),
        element('history-coverage-label'),
        marks,
        browserCoverageLegend(marks),
      )
      renderOperationRow(recording, isTransportShown, selectedHistoryGap)
    }
    // Leaving the replay clears the stop announcement, so a screen reader reads no stale stop and reopening the same replay announces it again.
    if (!recording && announcedPauseKey !== undefined) {
      announcedPauseKey = undefined
      text('pause-announcement', '')
    }
    // Outside a replay, the last browser replay's operation row must not stay, nor its cached input.
    clearOperationRowOutsideReplay(recording, replayFamily)
    const item = model.progressByItem.find(
      (value) => value.id === model.selection.itemId,
    )
    const heading = readerHeading(message, item?.title)
    text('title', heading)
    // The heading is clamped to two lines in a narrow replay; its tooltip keeps the whole title for the pointer.
    element('title').title = heading
    // A saved Vite library run says under its title whether the page ran on the checked-out library.
    text('study-library-line', message.study?.libraryLine ?? '')
    const selectedProfile = message.profiles.find(
        (profile) => profile.id === model.selection.profile,
      ),
      liveProfile = message.profiles.find(
        (profile) => profile.id === message.liveProfile,
      )
    text(
      'profile-description',
      model.selection.profile === 'repository-browser'
        ? 'Ask your agent to prepare a new operation in this article. Reading saved configuration never starts it.'
        : (selectedProfile?.description ?? 'Scenario unavailable.'),
    )
    // Offline replay prioritizes its own controls; an independently active runtime keeps its explicit stop/return strip.
    text('runtime', liveStripStatus(message, liveProfile?.title))
    text(
      'deadline',
      message.deadlineAt && !message.study?.terminal && !isLiveRunOver(message)
        ? `Study wall limit: ${new Date(message.deadlineAt).toLocaleTimeString()}. History remains readable after expiry.`
        : 'Reading history does not restart execution.',
    )
    const outcome = message.study?.studyOutcome
    const scenario = model.scenarioProgress
    const outcomeLabel =
      outcome === 'demonstrated'
        ? 'Observation saved'
        : outcome === 'partial'
          ? 'Partial evidence'
          : outcome === 'not-demonstrated'
            ? message.study?.isResultNotSeen
              ? 'Completed, declared result not seen'
              : 'Evidence not demonstrated'
            : 'Evidence checks pending'
    const endedProgress =
      message.study?.terminal && !replayFamily
        ? ` Last observed stop: ${scenario?.lastObservedTitle ?? 'none'}.`
        : ''
    const missingEvidence =
      message.study?.terminal && scenario
        ? [
            scenario.missingImageTitles.length
              ? `Missing images: ${scenario.missingImageTitles.join(', ')}.`
              : '',
            scenario.unverifiedLinkCount
              ? `${scenario.unverifiedLinkCount} runtime connections unverified.`
              : '',
          ]
            .filter(Boolean)
            .join(' ')
        : ''
    element('study-state').hidden =
      !message.study ||
      Boolean(recording && document.body.classList.contains('moments-only'))
    text(
      'study-state',
      message.study
        ? `${recording ? 'Recorded study (whole run)' : message.study.terminal ? 'Study ended' : 'Study in progress'} — ${outcomeLabel} · runtime: ${message.study.finalOutcome} · history: ${message.study.historyOutcome}.${endedProgress}${missingEvidence ? ` ${missingEvidence}` : ''}${message.study.reason ? ` ${message.study.reason}` : ''}`
        : '',
    )
    const savedRecording = message.study?.recordingSave
    const recordingLabel = !savedRecording
      ? 'Recording not verified in this reader. Open Recording to inspect its saved evidence.'
      : savedRecording.status === 'partial' ||
          savedRecording.status === 'failed' ||
          savedRecording.contextStatus === 'failed'
        ? `Recording incomplete: ${savedRecording.reason ?? savedRecording.contextReason ?? 'Matching recording evidence is unavailable.'} Use Retry storage / refresh or open Recording to inspect retained evidence.`
        : savedRecording.status === 'finalized' &&
            savedRecording.contextStatus === 'saved'
          ? 'Recording saved.'
          : savedRecording.status === 'recording'
            ? 'Recording in progress; saving is not complete.'
            : savedRecording.status === 'finalized'
              ? 'Recording frames saved; matching source and explanation context is pending.'
              : 'Recording unavailable for this study.'
    // Without a study, and in the bottom panel during a replay, the line is empty and takes no room; it stays rendered, so the first label is a change of a status region that exists.
    text(
      'recording-save-state',
      message.study && !isReplayInBottomPanel(message) ? recordingLabel : '',
    )
    element('evidence-details').hidden = !message.study
    hideSavedStudyForTestReplay(replayFamily)
    text('evidence-summary', `Evidence status · ${outcomeLabel}`)
    // Why the last run did not start comes first; Retry storage / refresh cannot fix it, so it does not count for that button.
    text(
      'errors',
      (message.runRefusal
        ? [message.runRefusal, ...message.errors]
        : message.errors
      ).join('\n'),
    )
    // A layout notice or a refused control is nothing Retry storage can answer.
    button('retry')!.hidden =
      message.errors.length <= (message.unretryableErrorCount ?? 0) &&
      savedRecording?.contextStatus !== 'failed' &&
      savedRecording?.status !== 'failed' &&
      savedRecording?.status !== 'partial'
    button('continue')!.disabled =
      applying || message.busy || message.loading || !model.continueArguments
    offerLiveControls(message)
    // A selected Node history masks the live application even while following, so leaving it is always available.
    button('return-current')!.disabled =
      !message.nodeHistory &&
      (!model.currentParticipant || (model.matching && model.selection.follow))
    button('stop')!.disabled =
      message.busy || !message.liveState || message.liveState === 'stopped'
    button('click')!.disabled = applying || message.busy || !message.canClick
    button('click')!.textContent = message.nextAction
      ? `${message.nextAction.title} once`
      : 'No action available'
    button('stop')!.textContent = liveProfile
      ? `Stop ${message.liveTitle ?? liveProfile.title}`
      : 'Stop'
    // A recorded moment another tab covers is recorded and only hidden: the line says that and what brings it back, and the selected observation stays readable.
    const isApplicationCovered =
      Boolean(recording?.applicationCovered) && !message.loading
    element('loading').hidden = !message.loading && !isApplicationCovered
    text(
      'loading',
      recording?.readiness === 'failed'
        ? 'Recorded context unavailable. Reload after resolving the reported problem.'
        : isApplicationCovered
          ? options.applicationCovered.remedy
          : 'Loading the selected observation…',
    )
    element('selected').hidden = message.loading
    hideArticleForTestReplay(message)
    for (const tab of Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-tab]'),
    )) {
      const selected = tab.dataset.tab === contentTab
      tab.setAttribute('aria-selected', String(selected))
      tab.tabIndex = selected ? 0 : -1
    }
    element('overview').hidden = contentTab !== 'overview'
    element('live-content').hidden = contentTab === 'overview'
    element('live-content').setAttribute(
      'aria-labelledby',
      contentTab === 'recording' ? 'recording-tab' : 'live-tab',
    )
    text('overview-text', item?.overview ?? 'Source unavailable.')
    text(
      'observation',
      recording
        ? model.observation
          ? selectedObservationText(
              message,
              `${selectedPauseName(message)?.text ? `${selectedPauseName(message)?.text} · ` : ''}Recorded observation · ${seconds(model.observation.elapsedMs)}${recording.pauseConfirmed ? ' · pause verified' : ''}${recording.rendererConfirmed ? ' · original renderer receipt available' : ''}${selectedApiRequestNote(message)}`,
            )
          : 'No source or values were observed by this recorded position.'
        : !model.observation && !model.currentSourceAvailable
          ? 'Current source unavailable — read a captured observation or retry.'
          : model.observation
            ? selectedObservationText(
                message,
                `${model.matching ? 'Observed in this run — current inspected pause' : 'Captured observation — history'} · ${new Date(model.observation.capturedAt).toLocaleString()}${selectedApiRequestNote(message)}`,
              )
            : message.study?.terminal
              ? 'Not observed before this study ended — source-derived material only'
              : 'Not observed — source-derived material only',
    )
    text(
      'source-version',
      recording && !model.observation
        ? 'No captured source at this time. The source pane shows an explicit placeholder.'
        : !model.observation && !model.currentSourceAvailable
          ? 'No current source version could be verified.'
          : // A stop the debugger moved names the line it paused on and the line it was declared on.
            `${model.observation ? 'Captured source' : 'Source-derived document'} · line ${model.source.line}${model.sourceDeclaredLine === undefined ? '' : ` (declared on line ${model.sourceDeclaredLine})`} · ${model.source.hash.slice(0, 12)}`,
    )
    text(
      'understanding-label',
      model.selection.profile === 'repository-browser'
        ? 'understand'
        : 'I understand this source revision',
    )
    element('understanding-description').hidden =
      model.selection.profile !== 'repository-browser'
    text(
      'source-drift',
      !model.currentSourceAvailable
        ? 'Current source unavailable. Historical source and understanding are retained.'
        : model.sourceChanged
          ? model.selection.profile === 'repository-browser'
            ? 'Review needed — a cited source changed. Historical understanding still refers to the complete captured citation set.'
            : 'Review needed — source changed. This is the captured older revision.'
          : '',
    )
    const checkbox = element('understood')
    // Native disabled blurs a focused checkbox; saving retains its focus and exposes the temporary ARIA state.
    if (checkbox instanceof HTMLInputElement) {
      checkbox.checked = model.selectedUnderstanding.understood
      checkbox.disabled = message.loading || !model.selectedUnderstanding.known
      checkbox.setAttribute(
        'aria-disabled',
        String(message.saving || checkbox.disabled),
      )
    }
    text(
      'save-state',
      message.saving
        ? 'Saving…'
        : recording && !model.observation
          ? 'Seek to an observed moment to check understanding.'
          : !model.selectedUnderstanding.known
            ? 'Understanding storage unavailable'
            : model.selectedUnderstanding.understood
              ? `Learner marked understood · ${model.selectedUnderstanding.at ?? ''}`
              : 'Checked only by you; execution never changes this.',
    )
    text(
      'progress',
      !model.currentSourceAvailable
        ? 'Current source unavailable — historical understanding retained.'
        : `${model.understoodCount} of ${model.progressByItem.length} understood for current source · ${model.reviewCount} needs review`,
    )
    hideArticleWithoutStudy(model.noStudySelected)
    // In a replay the selected observation is the projection's: an explanation shown before its saved time says when it was saved.
    const interpretations: ShownInterpretation[] =
      model.observation?.interpretations ?? []
    replace('interpretations', [Boolean(recording), interpretations], () =>
      interpretations.length
        ? interpretations.flatMap((value) => {
            const paragraph = document.createElement('p')
            paragraph.className = 'interpretation'
            paragraph.textContent = value.text
            if (!value.savedLater) return [paragraph]
            const note = document.createElement('p')
            note.className = 'muted'
            note.textContent = savedNote(value.savedLater)
            return [paragraph, note]
          })
        : [
            document.createTextNode(
              recording
                ? 'No explanation was available by this recorded time.'
                : 'No agent explanation attached. Inspect captured state in the editor debugger.',
            ),
          ],
    )
    const later = recording?.laterInterpretations ?? []
    element('later-annotations').hidden = !later.length
    replace('later-interpretations', later, () =>
      later.map((value) => {
        const paragraph = document.createElement('p')
        paragraph.className = 'interpretation'
        paragraph.textContent = `${value.availableMs === null ? 'Availability time unknown' : `Added at ${seconds(value.availableMs)}${recording?.range && value.availableMs > recording.range.endMs ? ' — after recording ended' : ''}`} · ${value.text}`
        return paragraph
      }),
    )
    const learning = recording?.learningSummary
    element('learning-material').hidden = !learning
    element('learning-unavailable').hidden = !recording || Boolean(learning)
    holdExplanation(message)
    showBrowserFigures(figuresWith(learning, message))
    if (learning) {
      text('learning-title', learning.content.title)
      // The title is clamped to two lines in a narrow summary; its tooltip keeps the whole sentence.
      element('learning-title').title = learning.content.title
      text('learning-question', `Question: ${learning.content.question}`)
      text('learning-summary', learning.content.summary)
      const sequenceInput = learningSequenceInput(learning, recording)
      replace('learning-sequence', sequenceInput, () =>
        sequenceView(
          learning.content,
          `Sequence for ${learning.content.title}. Numbered interactions are described below.`,
          (step) => learningStepAction(step, learning, recording),
        ),
      )
      for (const control of Array.from(
        element('learning-sequence').querySelectorAll<HTMLButtonElement>(
          '[data-summary-step],[data-operation-mark]',
        ),
      )) {
        control.disabled = recording?.readiness !== 'ready'
        const step = learning.content.steps.find(
          (value) => value.id === control.dataset.summaryStep,
        )
        control.setAttribute(
          'aria-current',
          String(
            Boolean(
              step?.reference &&
              'snapshotUri' in step.reference &&
              step.reference.snapshotUri === model.observation?.snapshotUri,
            ),
          ),
        )
      }
    }
    renderLearningStep(message, learning, recording)
    const focusedListControl = keyboardControl()
    const focusedItem = focusedListControl?.dataset.item
    const focusedRegion = focusedListControl?.parentElement?.id
    replace(
      'flow',
      model.progressByItem.map((value) => [value.id, value.title]),
      () =>
        model.progressByItem.map((value) => {
          const link = document.createElement('button')
          link.className = 'link'
          link.dataset.item = value.id
          link.textContent = value.title
          return link
        }),
    )
    text(
      'correspondence',
      recording
        ? 'Select an observed moment to seek. Source relationships are not inferred from video frames.'
        : message.study?.profile === 'repository-browser'
          ? 'One browser action is declared. Article relationships remain source-derived interpretations.'
          : 'Source-derived link; execution correspondence has not been observed.',
    )
    replace(
      'moments',
      [message.moments, model.observation?.id, Boolean(recording)],
      () =>
        message.moments.map((moment) => {
          const control = document.createElement('button')
          control.dataset.item = moment.itemId
          control.dataset.observation = moment.id
          const momentTime = `${recording && moment.elapsedMs !== undefined ? seconds(moment.elapsedMs) : new Date(moment.at).toLocaleTimeString()}`
          if (moment.pauseName) {
            control.className = 'pause-moment'
            control.append(...pauseNameNodes(moment.pauseName))
            const time = document.createElement('span')
            time.className = 'pause-time'
            time.textContent = ` · ${momentTime}`
            control.append(time)
            // Kind and attribution are in the accessible name as words, never colour alone.
            control.setAttribute(
              'aria-label',
              `${moment.pauseName.text} · ${momentTime}`,
            )
          } else control.textContent = `${moment.title} · ${momentTime}`
          control.setAttribute(
            'aria-current',
            String(moment.id === model.observation?.id),
          )
          return control
        }),
    )
    if (!message.moments.length) text('moments', 'No observed moments yet.')
    // The same item's control of a list that was rendered again takes the focus its old control held.
    if (
      focusedListControl &&
      focusedItem &&
      (focusedRegion === 'flow' || focusedRegion === 'moments')
    )
      moveFocusOf(focusedListControl, () =>
        element(focusedRegion).querySelector<HTMLButtonElement>(
          `[data-item="${focusedItem}"]`,
        ),
      )
    const studies = element('studies')
    if (studies instanceof HTMLSelectElement) {
      const previous = selectedOptionTarget(studies)
      replace('studies', message.studies, () => {
        if (!message.studies.length) {
          const placeholder = document.createElement('option')
          placeholder.value = ''
          placeholder.textContent = 'No saved study yet'
          return [placeholder]
        }
        // With studies listed and none chosen (after a removal) the list reads this prompt instead of a blank; it cannot be picked and is left out of the open list.
        const prompt = document.createElement('option')
        prompt.value = ''
        prompt.textContent = 'Choose a saved study'
        prompt.disabled = true
        prompt.hidden = true
        return [
          prompt,
          ...message.studies.map((study) => {
            const option = document.createElement('option')
            option.value = study.id
            option.dataset.studyProfile = study.profile ?? ''
            option.dataset.studyFormat = study.format
            option.textContent = studyLabel(
              study,
              studyKindLabel(study, message.profiles),
            )
            return option
          }),
        ]
      })
      // An entry that cannot be opened stays chosen until the learner chooses another or it leaves the list.
      if (
        unopenableChoice &&
        !message.studies.some((study) =>
          entryMatchesChoiceTarget(study, unopenableChoice!),
        )
      )
        unopenableChoice = undefined
      followOpeningChoice(message)
      showChosenEntry(message, previous)
      renderTestReplay(message, Boolean(recording))
    }
    for (const link of Array.from(
      document.querySelectorAll<HTMLButtonElement>('.link[data-action]'),
    ))
      link.classList.toggle('visited', visited.has(link.dataset.action ?? ''))
    // A replacement must not expose placeholder facts or actions before its complete host snapshot.
    element('study-content').inert = false
    element('study-content').hidden = false
    element('bootstrap-status').hidden = true
    // Placed once the content is shown: the row a page's first message drew on was hidden and had no width.
    fitOperationRowToWidth()
    // Every control is in its state for this message now; a pane without the focus (the learner is in Run and Debug) waits for its next focus event.
    if (document.hasFocus()) payTransportFocus()
    offerClampedTitles()
    // Each open of a test replay starts with every clamped text collapsed; moves inside it keep the learner's expanded texts (Cycle 0052 task 20).
    collapseShowMoreOnOpen(message)
    // Measured once the content is shown: a hidden page has no lines to count.
    offerShowMore()
    // A newly followed pause should reveal its interpretation and facts without requiring a learner scroll past run controls.
    if (shouldRevealFollowedPause && !message.loading) {
      element('live-content').scrollIntoView({
        block: 'start',
        inline: 'nearest',
        behavior: 'instant',
      })
      revealedFollowedObservationId = model.observation?.id
    }
    revealNodeHistoryOnOpen(message)
    api.postMessage({
      type: 'rendered',
      revision: message.revision,
      itemId: model.selection.itemId,
      snapshotUri: model.observation?.snapshotUri,
      ...(recording
        ? { presentationRevision: recording.presentationRevision }
        : {}),
      ...(message.presentation
        ? {
            presentationControlRevision:
              message.presentation.presentationControlRevision,
            presentationMode: message.presentation.mode,
          }
        : {}),
    })
  })
  // Added after the listener that handles the message, so every part of the page is in its state for the message.
  window.addEventListener('message', settleFocus)
  /** Tells the host whether this document holds the keyboard focus, which the host cannot ask a webview view; called at the window's focus and blur events and once at load. The host reads the Learning summary's last report when that view is hidden. @example reportFocus(true) */
  const reportFocus = (focused: boolean): void =>
    api.postMessage({ type: 'pane-focus', focused })
  window.addEventListener('focus', () => reportFocus(true))
  window.addEventListener('blur', () => reportFocus(false))
  api.postMessage({ type: 'ready' })
  // A document loaded into a pane that already has the focus gets no focus event.
  if (document.hasFocus()) reportFocus(true)
}
