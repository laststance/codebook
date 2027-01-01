import { randomUUID } from 'node:crypto'

import type { BashScriptHistorySummary } from '../bashScriptHistoryTypes'
import type { ExtensionHistorySummary } from '../chromeExtensionHistoryTypes'
import { OPEN_REPLAY_ACTION, STUDY_RESTORE_CONTROL_LABEL } from '../constants'
import type { LearningItemId, LearningStepId, StudyId } from '../domainTypes'
import type { NodeHistoryProfile } from '../nodeHistoryRepository'
import type { NodeScriptHistorySummary } from '../nodeScriptHistoryTypes'
import type { NodeServerHistorySummary } from '../nodeServerHistoryTypes'
import type {
  NodeTestHistoryIndex,
  NodeTestHistoryLearningDecision,
} from '../nodeTestHistorySchemas'
import type { NodeTestHistorySummary } from '../nodeTestHistoryStore'
import type { PhpTestHistorySummary } from '../phpTestHistoryTypes'
import type { PlaybackState, PlaybackBundle } from '../playbackController'
import type {
  PresentationState,
  PresentationReadingPose,
  PresentationPoseCapture,
  PresentationPoseRestore,
} from '../presentationSchemas'
import type { ReplayFiguresView } from '../replayFigures/projectReplayFigures'
import type { RetainedStudy } from '../retainedStudySchemas'
import type { PreparationWait } from '../runtime'
import { installWebviewFocus } from '../runtimeSupport/utils/installWebviewFocus'
import type { RustBinHistorySummary } from '../rustBinHistoryTypes'
import type { RustTestHistorySummary } from '../rustTestHistoryTypes'
import type { LiveStudy, projectStudy } from '../studyModel'
import type { StudyCatalogEntry } from '../studySchemas'
import type { StudyPaneKind } from '../studyWorkspace/paneMessages'
import type { RemovedStudyKind } from '../studyWorkspace/savedStudyRemoval'
import type { StepUnderstandingView } from '../studyWorkspace/stepUnderstandingSessions'
import type { SwiftTestHistorySummary } from '../swiftTestHistoryTypes'
import type { PauseNameParts } from '../utils/describePauseName'
import type { StudyDescriptor } from '../utils/describeStudy'
import { escapeHtml } from '../utils/escapeHtml'
import { installPaneFocusMemory } from '../utils/installPaneFocusMemory'
import { installShortcutKey } from '../utils/installShortcutKey'
import type { ReplayStepDirection } from '../utils/nodeHistoryStepTarget'
import type { PageWords } from '../utils/pageWordsOf'
import { presentedInHistoryGap } from '../utils/presentedInHistoryGap'
import type { projectLearningSummary } from '../utils/projectLearningSummary'
import type { NodeLearningSummaryProjection } from '../utils/projectNodeLearningSummary'
import type { NodeTestApplicationView } from '../utils/projectNodeTestApplication'
import type { NodeTestSectionView } from '../utils/projectNodeTestSection'
import type { ShownInterpretation } from '../utils/projectRecording'
import type { OpenRequestSettled } from '../utils/readOpenRequest'
import { savedLaterNote } from '../utils/savedLaterNote'
import { savedStudyLabel } from '../utils/savedStudyLabel'

import { STUDY_STYLES, STUDY_UI_OPTIONS, STUDY_SHORTCUTS } from './constants'
import { installReplayFigures, REPLAY_FIGURE_STYLES } from './replayFigures'
import { shortcutHelpScript, shortcutTooltipScript } from './shortcutHelpScript'
import { breakWideWord } from './utils/breakWideWord'
import { clockTime } from './utils/clockTime'
import { installStripReport } from './utils/installStripReport'
import { oneLineText } from './utils/oneLineText'
import {
  placeOperationMarks,
  type OperationMarkPlace,
} from './utils/placeOperationMarks'
import { sequenceColumns } from './utils/sequenceColumns'

/**
 * The learner's last removal of a saved study, from its confirmation dialog to its outcome.
 * `confirming` and `moving` are in progress; `moved`, `refused` and `failed` carry the sentence shown under the button.
 */
export interface StudyRemovalView {
  status: 'confirming' | 'moving' | 'moved' | 'refused' | 'failed'
  studyId: StudyId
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
      studyId: StudyId
      profile?: NodeHistoryProfile
      status: 'copied'
      /** The number of paths written to the clipboard, one a line. */
      count: number
    }
  | {
      type: 'study-files-copied'
      studyId: StudyId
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
    /** What the run declared and did not get, when nothing paused in it and so no moment says it ({@link unmetNoteOfRun}). */
    unmetSentence?: string
    recordingSave?: Pick<
      LiveStudy['recording'],
      'status' | 'contextStatus' | 'reason' | 'contextReason'
    >
  }
  liveState?: string
  /** Set while this window's run has no page (a test, a script, a server, a program, an extension): no pause of it can be inspected or continued here, and Stop acts only while it goes on. */
  liveRunHasNoPage?: true
  deadlineAt?: string
  /** What the run waits for on its way to its entry page, and since when ({@link waitOfRun}): the Application view shows it until the page's first picture. */
  preparationWait?: PreparationWait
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
    itemId: LearningItemId
    title: string
    /** A server pause's name in the pieces the pane lays out by priority (task 3a); absent for a browser pause. */
    pauseName?: PauseNameParts
    /** The repository path of the source the moment paused in; absent when the study names none. */
    sourcePath?: string
    /** The sentence a format 19 API server stop saved about the page request it was tied to; absent for every other stop. */
    apiRequestSentence?: string
    /** The sentence of the page requests a format 26 study saved for this moment, or the sentence that they were not recorded here; absent in a study of any other format. */
    pageRequestsSentence?: string
    /** What the run declared and did not get at this moment ({@link unmetNoteOf}). */
    unmetSentence?: string
    /** How much of a text typed key by key the page had received at this moment ({@link typedSoFarOf}). */
    typedSoFar?: string
    /** The page of the application this moment belongs to and how Codebook knows it ({@link pageWordsOf}); absent in a study that names no pages. */
    page?: PageWords
    /** The words of that page where the list comes to another one than at the moment before ({@link pagesWhereChanged}): `on /orders`. */
    newPage?: string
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
  /** The saved PHP test replays, beside {@link nodeHistoryCatalog}. */
  nodePhpTestHistoryCatalog?: PhpTestHistorySummary[]
  /** The saved Extension replays, beside {@link nodeHistoryCatalog}. */
  nodeExtensionHistoryCatalog?: ExtensionHistorySummary[]
  nodeHistory?: NodeTestHistoryIndex
  /** `node-server`, `node-script`, `rust-test`, `rust-bin`, `swift-test`, `bash-script`, `php-test` or `chrome-extension` while a server, script, Rust test, Rust binary, Swift test, Bash script, PHP test or Extension replay is shown; absent for a test replay. */
  nodeReplayProfile?:
    | 'node-server'
    | 'node-script'
    | 'rust-test'
    | 'rust-bin'
    | 'swift-test'
    | 'bash-script'
    | 'php-test'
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
    /** The path of that verified source; absent with it. */
    sourcePath?: string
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
  /** The name of the shown moment, the same in every pane: `Recorded state · ` with the step or the stop, `Not recorded at this moment`, `Recorded output` ({@link describeReplayMoment}); absent outside a replay and before a recording shows anything. */
  replayMoment?: string
  /** The host's sentence for the last test replay move it refused or that failed, so the shared transport's status line reads it with the summary hidden too (DS-G); absent once a move commits. */
  nodeHistoryRefusal?: string
  contentTab?: 'overview' | 'live' | 'recording'
  playbackPanelVisible?: boolean
  /** The replay the summary composition shows: a browser recording or a test replay (Cycle 0051, DS-A); absent outside it. The page lays a replay out by this value and reads `recording` for a browser recording's own parts. */
  replayFamily?: 'browser' | 'test'
  presentation?: PresentationState
  repositoryReturnAvailable?: boolean
  repositoryArticleAvailable?: boolean
  /** Set while a replay of the learner's chat waits for their press on Open Replay ({@link AwaitedReplay}). */
  awaitedReplay?: {
    studyId: StudyId
    /** Whether it is the replay this message shows as loading, so that the panes ask in place of their loading lines. */
    isLoading: boolean
    /** What the panes say; one of {@link AWAITED_REPLAY_SENTENCES}. */
    sentence: string
  }
  recording?: PlaybackState &
    Pick<
      PlaybackBundle['projection'],
      'pauseConfirmed' | 'rendererConfirmed' | 'laterInterpretations'
    > & {
      learningSummary?: ReturnType<typeof projectLearningSummary>
      /** The step the shown moment stands for ({@link selectedLearningStep}); absent where none does. */
      shownStepId?: string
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
  kind: StudyPaneKind,
  shownIn: StudyPaneKind,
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
  kind: StudyPaneKind,
  firstWords = 'Loading study…',
): string {
  const nonce = randomUUID()
  // The values hint and its button stand where their arrival moves no transport control: above the controls in the summary, whose transport is fixed to the bottom and grows upward, and below them in the bottom panel, whose transport starts at the top.
  const valuesHint =
      '<p id="playback-hint" class="muted" role="status" aria-live="polite"></p>',
    showVariables =
      '<button id="playback-show-variables" type="button" data-action="show-variables" hidden>Show Variables</button>',
    // Names the striped part of the timeline, in the line of the moment's name: neither pane has a line to spare for it.
    coverageLegend = `<span id="history-coverage-label" class="muted">${STUDY_UI_OPTIONS.coverage.unknownLegend}</span>`
  // 5A's Learning summary button stands in the bottom panel's transport, the one shown while the summary is hidden; the summary's own transport shows only with the summary, which the button would bring back (Cycle 0051, DS-E).
  const learningSummaryButton = `<button id="show-learning-summary" type="button" data-action="focus-context" title="${STUDY_UI_OPTIONS.showLearningSummary}" aria-label="${STUDY_UI_OPTIONS.showLearningSummary}">${STUDY_UI_OPTIONS.learningSummaryButton}</button>`
  // Stands behind the questions of an explanation in each family's summary; the page shows it while the rest waits.
  const heldExplanationHtml = `<div class="held-explanation"><p class="muted">${STUDY_UI_OPTIONS.heldExplanation.note}</p><button type="button" data-action="show-explanation">${STUDY_UI_OPTIONS.heldExplanation.show}</button></div>`
  /** Holds a long text to three lines above the control that shows it whole ({@link offerShowMore}). */
  const clampedText = (id: string, className: string): string =>
    `<div class="clamped-text"><p id="${id}" class="${className}"></p><button type="button" class="link show-more" data-show-more="${id}" aria-controls="${id}" aria-expanded="false" hidden>${STUDY_UI_OPTIONS.testReplay.showMore}</button></div>`
  /** The titles of all steps of an explanation, open, with the sentence that says what they prove; the same in each family's summary. */
  const allSteps = (pane: 'learning' | 'node-learning'): string =>
    `<details id="${pane}-steps-details" class="all-steps" open><summary id="${pane}-steps-summary">${STUDY_UI_OPTIONS.learningSteps.all}</summary><div id="${pane}-steps"></div><p class="muted">${STUDY_UI_OPTIONS.learningSteps.note}</p></details>`
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:;"><style nonce="${nonce}">${STUDY_STYLES}${REPLAY_FIGURE_STYLES}</style></head><body class="${markupOnlyIn(kind, 'moments', 'moments-only')}">
<p id="bootstrap-status" class="status" role="status" aria-live="polite">${escapeHtml(firstWords)}</p><main id="study-content" hidden inert>
<header class="learning-header"><p id="reader-kind" class="muted">Codebook study</p><h1 id="title" tabindex="-1" data-focus-fallback>Codebook study</h1><button type="button" data-shortcut-help aria-label="Keyboard shortcuts" aria-keyshortcuts="?"><span class="shortcut-help-label">Keyboard shortcuts </span><kbd>?</kbd></button></header><p id="study-library-line" class="muted"></p>
<details id="reader-options" open ${markupOnlyIn(kind, 'moments', 'hidden')}><summary>Study view and pane controls</summary><header class="presentation-header"><nav class="row study-read-tools" aria-label="Study pane reading"><button data-action="read-app" aria-label="Read application">App</button><button data-action="read-source" aria-label="Read captured source">Source</button><button data-action="read-context" aria-label="Read explanation">Explanation</button><button data-presentation="restore">Restore</button></nav><details id="presentation-options"><summary>View options</summary><p id="presentation-caption" class="muted mode-caption"></p><div class="row presentation-tools"><button data-action="enlarge-app">Enlarge application</button><button data-action="enlarge-context">Enlarge explanation</button><button data-presentation="save-preference" hidden>Save preference</button></div></details></header></details><p id="presentation-status" class="presentation-status" role="status" aria-live="polite"></p>
<button id="return-wiki" data-action="return-wiki" hidden>← Return to Wiki</button><button id="open-article" data-action="open-article" hidden>Open article</button><div class="live-strip"><div id="runtime" role="status" aria-live="polite"></div><div class="row"><button data-action="return-current">Return to current pause</button><button class="primary" data-action="continue">Continue inspected pause</button><button data-action="stop">Stop</button></div><small class="muted" id="deadline"></small></div>
<p id="explanation-status" class="visually-hidden" role="status" aria-live="polite"></p><p id="errors" class="error" role="status" aria-live="polite"></p><button data-action="retry" hidden>Retry storage / refresh</button>
<div id="awaited-replay" hidden><p id="awaited-replay-text"></p><button id="open-awaited-replay" class="primary" type="button" data-action="open-replay" aria-describedby="awaited-replay-text">${OPEN_REPLAY_ACTION}</button></div>
<div id="replay-notices"></div>
<div ${markupOnlyIn(kind, 'moments', 'hidden')}>
<section id="learning-material" hidden>${clampedText('learning-question', 'muted clamp')}<div id="learning-bets"></div>${heldExplanationHtml}<div id="learning-explanation">${clampedText('learning-summary', 'clamp')}<div id="learning-figures"></div><div id="learning-sequence"></div><div id="learning-step-place" class="step-place"><div><div id="learning-step" hidden><h3 id="learning-step-heading" class="step-heading"></h3><small id="learning-step-evidence" class="step-evidence"></small><p id="learning-step-explanation" class="step-text"></p><div class="step-links"><button id="learning-step-link" type="button" class="link" hidden></button><span id="learning-step-page" class="muted" hidden></span><button id="learning-step-operation" type="button" class="link" hidden></button></div><p id="learning-step-request" class="step-text muted" hidden></p><label><input id="learning-step-understood" type="checkbox" aria-describedby="learning-step-state"><span>${STUDY_UI_OPTIONS.stepUnderstanding.label}</span></label><p id="learning-step-state" class="muted" role="status" aria-live="polite"></p><p id="learning-step-progress" class="muted"></p></div><p id="learning-step-none" class="muted" tabindex="-1" data-focus-fallback>${STUDY_UI_OPTIONS.learningSteps.none}</p></div></div>${allSteps('learning')}</div></section><p id="learning-unavailable" class="muted" hidden>No processing summary or sequence was saved with this recording.</p>
<div id="content-tabs" role="tablist" aria-label="Study content"><button id="overview-tab" role="tab" data-tab="overview" aria-controls="overview" aria-selected="true">Overview</button><button id="live-tab" role="tab" data-tab="live" aria-controls="live-content" aria-selected="false" tabindex="-1">Live</button><button id="recording-tab" role="tab" data-tab="recording" aria-controls="live-content" aria-selected="false" tabindex="-1">Recording</button></div>
<div id="moment-room"><div><div id="loading" class="status" hidden>Loading the selected observation…</div><div id="selected"><div class="status" id="observation"></div><div id="overview" role="tabpanel" aria-labelledby="overview-tab"><h2>Source-derived overview</h2><p id="overview-text"></p><button class="link" data-action="source">Read the linked source</button></div><div id="live-content" role="tabpanel" aria-labelledby="live-tab"><section id="interpretation-section"><h2>Agent interpretation</h2><div id="interpretations" role="region" aria-label="Agent interpretation" tabindex="0"></div></section></div>
<details id="later-annotations" hidden><summary>Later annotations — not available at this recorded time</summary><p class="muted">These explanations were added later. They do not change what was observed in the recording.</p><div id="later-interpretations"></div></details>
<section id="article-source"><div class="row"><button class="link" data-action="source">Captured / source-derived document</button><button class="link" data-action="current-file">Open current file</button></div><p id="source-version" class="muted"></p><p id="source-drift" class="error"></p><label><input id="understood" type="checkbox" aria-describedby="understanding-description"><span><span id="understanding-label">I understand this source revision</span><span id="save-state" class="muted"></span></span></label><p id="understanding-description" class="muted" hidden>Applies to this article and every captured citation shown here.</p><p id="progress" class="muted"></p></section></div></div></div>
<section id="source-flow"><h2>Source-linked flow</h2><div id="flow"></div><p id="correspondence" class="muted"></p></section>
<details id="study-controls"><summary>Study controls</summary><div id="next-scenario"><div class="row"><button class="primary" data-action="connect">Connect your editor agent</button><button data-action="click">Perform configured action once</button></div><p class="muted" id="profile-description">Ask your editor agent to explain a code path in the open repository.</p></div></details>
<section id="workspace-panes"><h2>Workspace panes</h2><div class="row"><button data-action="focus-app">Focus application</button><button data-action="source">Focus source</button><button data-action="focus-context">Focus explanation</button><button data-action="outline">Show learning outline</button><button data-action="arrange">${STUDY_RESTORE_CONTROL_LABEL}</button></div></section></div>
<p id="recording-save-state" class="status" role="status" aria-live="polite"></p><details id="evidence-details" hidden><summary id="evidence-summary">Evidence status</summary><p id="study-state" class="status" hidden></p></details>
<section id="node-history"><h2 id="node-history-heading">${STUDY_UI_OPTIONS.testReplay.heading}</h2><section id="node-history-learning" hidden><p id="node-learning-run" class="muted"></p></section><p id="node-history-library" class="muted"></p>${clampedText('node-history-capture-reason', 'muted clamp')}<p id="node-history-timeout-note" class="muted"></p><div id="node-history-material" hidden>${clampedText('node-learning-question', 'muted clamp')}<div id="node-learning-bets"></div>${heldExplanationHtml}<div id="node-learning-explanation">${clampedText('node-learning-summary', 'clamp')}<div id="node-learning-figures"></div><div id="node-learning-sequence" aria-label="Test replay learning sequence"></div></div></div><p id="node-history-no-material" class="muted" hidden>${STUDY_UI_OPTIONS.testReplay.noMaterial}</p><div id="node-step-place" class="step-place"><div><div id="node-history-moment" role="status" aria-live="polite"><h3 id="node-history-step-heading" class="step-heading" tabindex="-1" data-focus-fallback hidden></h3><small id="node-history-step-evidence" class="step-evidence"></small><p id="node-history-position" class="status" tabindex="-1" data-focus-fallback></p><p id="node-history-attribution" class="muted"></p><p id="node-history-explanation" class="step-text"></p></div><div id="node-step" hidden><div class="step-links"><button id="node-step-link" type="button" class="link" hidden></button></div><label><input id="node-step-understood" type="checkbox" aria-describedby="node-step-state"><span>${STUDY_UI_OPTIONS.stepUnderstanding.label}</span></label><p id="node-step-state" class="muted" role="status" aria-live="polite"></p><p id="node-step-progress" class="muted"></p></div><p id="node-history-not-recorded" class="muted"></p><p id="node-history-unverified" class="muted"></p><p id="node-history-observed"></p><p id="node-history-value-notes" class="muted"></p><p id="node-history-requests" class="muted"></p><p id="node-history-server-end" class="muted"></p><p id="node-history-missed-stops" class="muted"></p></div></div>${allSteps('node-learning')}<div id="node-inspect-room" class="kept-room"><div><p id="node-history-hint" class="muted" role="status" aria-live="polite"></p><button id="node-history-show-variables" type="button" data-action="show-variables" hidden>Show Variables</button><button id="node-history-inspect" type="button" hidden>Inspect in native debugger</button></div></div><p id="node-history-status" class="status" role="status"></p><p id="node-history-pointer" class="muted"></p><div id="node-history-closed" class="row" hidden><button type="button" data-action="focus-app">${STUDY_UI_OPTIONS.testReplay.showRecordedOutput}</button></div><label><input id="node-history-understood" type="checkbox"><span><span id="node-history-understanding-label">${STUDY_UI_OPTIONS.testReplay.understanding}</span> <span id="node-history-understanding-state" class="muted"></span></span></label><details id="node-history-events-details"><summary id="node-history-events-summary">Events</summary><div class="row"><span id="node-history-page" class="muted"></span><button id="node-history-previous" type="button">Previous page</button><button id="node-history-next" type="button">Next page</button></div><div id="node-history-events"></div></details></section>
<section id="observed-moments"><h2>Observed moments</h2><p class="muted" id="moments-caption">Select a captured observation or open Recording to follow its time.</p><div id="moments" class="moments"></div></section>
<section id="saved-studies"><h2>Saved studies</h2><select id="studies" aria-label="Saved study"><option value="">No saved study yet</option></select><p id="study-unopenable" class="muted" hidden></p><p id="study-newer" class="muted" hidden></p><p id="study-repairable" class="muted" hidden></p><div id="delete-study-row" class="row" hidden><button id="repair-study" class="primary" type="button" data-action="retry" aria-describedby="study-repairable" hidden>Repair saved study</button><button id="delete-study" type="button" aria-describedby="delete-study-reason delete-study-status">Delete saved study…</button></div><p id="delete-study-reason" class="muted" hidden></p><p id="delete-study-status" role="status" aria-live="polite"></p><details id="study-files" hidden><summary>Remove by hand</summary><p id="study-files-note" role="status" aria-live="polite"></p><ul id="study-files-list" class="muted" aria-label="Files of the chosen saved study"></ul><div class="row"><button id="copy-study-files" type="button">Copy paths</button><button type="button" data-action="retry">Retry storage / refresh</button></div><p id="copy-study-files-status" role="status" aria-live="polite"></p></details><details id="removed-replays" hidden><summary id="removed-replays-summary"></summary><p class="muted">${STUDY_UI_OPTIONS.removedReplays.note}</p><ul id="removed-replays-list" class="muted" aria-label="Folders of deleted replays"></ul><div class="row"><button type="button" data-action="retry">Retry storage / refresh</button></div></details></section>
<details id="replay-more" hidden><summary>${STUDY_UI_OPTIONS.replayMore}</summary></details>
<section id="recording-transport">${markupOnlyIn(kind, 'context', valuesHint + showVariables)}<div class="playback-row"><button type="button" data-shortcut-help aria-label="Keyboard shortcuts" aria-keyshortcuts="?">?</button><button data-playback="start" title="Replay from start" aria-label="Replay from start">↤</button><button id="previous-moment" data-playback="previous" title="Previous recorded stop" aria-label="Previous recorded stop">◀|</button><button class="primary" id="playback-toggle" data-playback="play">Play</button><button id="next-moment" data-playback="next" title="Next recorded stop" aria-label="Next recorded stop">|▶</button><label for="playhead" class="visually-hidden">Recorded position</label><div class="timeline-track"><div id="operation-row" class="operation-row" role="group" aria-label="${STUDY_UI_OPTIONS.operations.groupName}" hidden></div><input id="playhead" type="range" min="0" max="0" step="1" value="0"><div id="history-coverage" role="img" aria-label="${STUDY_UI_OPTIONS.coverage.unknownName}" hidden></div></div><span id="playback-position"></span><span id="playback-events" class="playback-events" role="group" aria-label="${STUDY_UI_OPTIONS.testReplay.eventsGroup}" hidden><button id="previous-event" type="button" title="${STUDY_UI_OPTIONS.testReplay.previousEvent}" disabled>${STUDY_UI_OPTIONS.testReplay.previousEvent}</button><button id="next-event" type="button" title="${STUDY_UI_OPTIONS.testReplay.nextEvent}" disabled>${STUDY_UI_OPTIONS.testReplay.nextEvent}</button><button id="previous-operation" type="button" title="${STUDY_UI_OPTIONS.operations.previous}" hidden disabled>${STUDY_UI_OPTIONS.operations.previous}</button><button id="next-operation" type="button" title="${STUDY_UI_OPTIONS.operations.next}" hidden disabled>${STUDY_UI_OPTIONS.operations.next}</button></span></div><p id="operation-caption" class="muted" hidden></p><div id="first-execution-note" class="first-execution-note" hidden><span id="first-execution-text">${STUDY_UI_OPTIONS.pauses.firstExecutionNote}</span> <details id="first-execution-details"><summary>${STUDY_UI_OPTIONS.pauses.firstExecutionDetailsSummary}</summary><p>${STUDY_UI_OPTIONS.pauses.firstExecutionDetails}</p></details></div><span id="pause-announcement" class="visually-hidden" role="status" aria-live="polite"></span><span id="operation-status" class="visually-hidden" role="status" aria-live="polite"></span><div class="playback-status-row"><span id="recorded-moment"></span><span id="recording-status" role="status" aria-live="polite"></span>${coverageLegend}${markupOnlyIn(kind, 'moments', showVariables)}<span id="application-covered-remedy" class="${markupOnlyIn(kind, 'context', 'visually-hidden')}${markupOnlyIn(kind, 'moments', 'muted')}" role="status" aria-live="polite"></span><details id="playback-options"><summary>Playback details</summary><button data-action="reload-recording">Reload saved recording</button><p>Recorded history only. Playback does not run application code or mark understanding.</p><details id="playback-diagnostics" hidden><summary>Recording error details</summary><p id="playback-diagnostic" class="error"></p></details></details>${markupOnlyIn(kind, 'moments', learningSummaryButton)}</div><p id="playback-pending" class="muted"></p><p id="playback-reason" class="error"></p>${markupOnlyIn(kind, 'moments', valuesHint)}</section>
</main>
<script nonce="${nonce}">${kind === 'context' ? shortcutHelpScript(STUDY_SHORTCUTS, '#study-content') : shortcutTooltipScript(STUDY_SHORTCUTS)}(${studyClient.toString()})(${JSON.stringify(STUDY_UI_OPTIONS)}, ${kind === 'context' ? installWebviewFocus.toString() : 'undefined'}, ${savedStudyLabel.toString()}, ${savedLaterNote.toString()}, ${installPaneFocusMemory.toString()}, ${presentedInHistoryGap.toString()}, ${oneLineText.toString()}, ${installReplayFigures.toString()}, ${sequenceColumns.toString()}, ${breakWideWord.toString()}, ${kind === 'moments' ? installShortcutKey.toString() : 'undefined'}, ${clockTime.toString()}, ${placeOperationMarks.toString()}, ${kind === 'moments' ? installStripReport.toString() : 'undefined'})</script></body></html>`
}

/** Keeps control DOM stable on state updates so native webview messages do not discard keyboard focus. @example studyClient() */
function studyClient(
  options: typeof STUDY_UI_OPTIONS,
  installFocus: typeof installWebviewFocus | undefined,
  studyLabel: typeof savedStudyLabel,
  savedNote: typeof savedLaterNote,
  installFocusMemory: typeof installPaneFocusMemory,
  isInHistoryGap: typeof presentedInHistoryGap,
  oneLine: typeof oneLineText,
  installFigures: typeof installReplayFigures,
  columnsOf: typeof sequenceColumns,
  breakWord: typeof breakWideWord,
  installShortcutKeyOfStrip: typeof installShortcutKey | undefined,
  clock: typeof clockTime,
  placeMarks: typeof placeOperationMarks,
  installSizeReport: typeof installStripReport | undefined,
): void {
  const api = acquireVsCodeApi(),
    visited = new Set(api.getState()?.visited)
  /** Starts what one kind of page alone has: the summary proves its keyboard focus, and the strip, which has no room for a list of its own, asks for the editor's shortcut list. Called once, while the page loads. @example installPartsOfThisPage() */
  const installPartsOfThisPage = (): void => {
    installFocus?.(api)
    installShortcutKeyOfStrip?.(() =>
      api.postMessage({ type: 'keyboard-shortcuts' }),
    )
  }
  installPartsOfThisPage()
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
        studyId: StudyId
        profile?: NodeHistoryProfile
        request: number
        revision: number
        refusal?: string
      }
    | undefined
  // In a window without a Trash: the entry the "Remove by hand" disclosure is offered for; another entry, or none, closes it.
  let filesDisclosureTarget:
    { studyId: StudyId; profile?: NodeHistoryProfile } | undefined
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
  /** Tells the host that a captured pose cannot be restored any more: the learner has chosen another reading place, or the page no longer shows the pose's. @example reportPoseInvalidated(request.captureId) */
  const reportPoseInvalidated = (captureId: string): void =>
    api.postMessage({ type: 'presentation-pose-invalidated', captureId })
  /** Retires the captured pose at the learner's own input; native resize/focus events alone are not a new learner reading choice. Listens on the document ahead of every control. @example document.addEventListener('wheel', retirePoseAtInput, { capture: true, passive: true }) */
  const retirePoseAtInput = (event: Event): void => {
    if (!event.isTrusted) return
    inputRevision++
    if (!poseTransaction || poseTransaction.invalidated) return
    poseTransaction.invalidated = true
    reportPoseInvalidated(poseTransaction.request.captureId)
  }
  const learnerInputs = ['keydown', 'pointerdown', 'wheel', 'touchstart']
  learnerInputs.forEach((eventName) =>
    document.addEventListener(eventName, retirePoseAtInput, {
      capture: true,
      passive: true,
    }),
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
    if (!focused) return
    // A held part is hidden by the style sheet, wherever it stands; the control that opened it is known by its place.
    const hasLeft = isHeld
      ? !focused.checkVisibility()
      : opener?.contains(focused)
    if (!hasLeft) return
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
    // The control that left is owed no other place once this one took the focus.
    if (document.activeElement !== document.body) focusHolder = undefined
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
  /** Gives elements what the page's one tooltip says of them ({@link installShortcutTooltip}), or takes it away with an empty text. @example tellMore([element('recorded-moment')], 'Recorded state · stop 2 of 4') */
  const tellMore = (elements: readonly HTMLElement[], words: string): void => {
    for (const { dataset } of elements)
      if (words) dataset.tooltip = words
      else delete dataset.tooltip
  }
  /**
   * Writes the time beside the timeline as a video's controls do (`0:18 / 3:16`), with the exact seconds in its tooltip. The shown time stands in a span as wide as the end's, so the label, and the timeline beside it, keep their width while the time gains a digit at ten minutes (a click aimed at a stop's tick then lands on it).
   * Called by the renderers of both transports for every Study message.
   * @param shownMs - The shown time; absent before any moment is shown.
   * @param endMs - The end of the replay; absent while its range is not known.
   * @param endNote - What the end lacks, for a recording that broke off.
   * @example writeReadout(18_400, 196_020) // '0:18 / 3:16', whose tooltip, and the slider's, reads '18.40 s of 196.02 s'
   */
  const writeReadout = (
    shownMs: number | undefined,
    endMs: number | undefined,
    endNote = '',
  ): void => {
    const target = element('playback-position')
    if (endMs === undefined) {
      target.replaceChildren()
      tellMore([target, playheadInput], '')
      return
    }
    const isShort = endMs < options.shortReplayMs,
      shown =
        shownMs === undefined ? options.noTimeYet : clock(shownMs, isShort),
      end = clock(endMs, isShort),
      rest = ` / ${end}${endNote}`
    // The slider's tooltip names its keys below the time.
    tellMore(
      [target, playheadInput],
      shownMs === undefined
        ? `${seconds(endMs)}${endNote}`
        : `${seconds(shownMs)} of ${seconds(endMs)}${endNote}`,
    )
    // An unchanged label keeps its nodes.
    if (target.textContent === shown + rest) return
    const time = document.createElement('span')
    time.className = 'playback-presented'
    time.style.minWidth = `${end.length}ch`
    time.textContent = shown
    target.replaceChildren(time, rest)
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
   * @param legend - The legend its caller words for these marks: {@link browserCoverageLegend} for the browser transport, the name of the striped part for a test replay (its strip marks the whole range) or nothing when no test replay is shown.
   * @param detail - What the stripes and ticks mean, for the legend's tooltip.
   * @example renderTimelineCoverage(strip, legend, { startMs: 0, endMs: 900, gaps: [{ startMs: 0, endMs: 900 }], recordedPoints: [420] }, 'Unrecorded interval', 'Ticks mark …')
   */
  const renderTimelineCoverage = (
    coverage: HTMLElement,
    label: HTMLElement,
    marks: CoverageMarks | undefined,
    legend: string,
    detail: string,
  ): void => {
    coverage.hidden = !marks
    label.textContent = legend
    // The name of the striped part stands beside a field with the same stripes, and says more to the pointer.
    const hasStripes = Boolean(marks?.gaps.length)
    label.classList.toggle('names-stripes', hasStripes)
    tellMore([label], hasStripes ? detail : '')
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
   * Words the browser transport's coverage legend: the name of the striped parts, nothing for a recording without them, or that they are not known; called with {@link renderTimelineCoverage} for the browser transport.
   * @param marks - The recording's mapped range with its gaps and recorded stops, or `undefined` when its coverage is not known.
   * @returns The legend.
   * @example browserCoverageLegend(marksWithOneGap) // => 'Unrecorded interval'
   */
  const browserCoverageLegend = (marks: CoverageMarks | undefined): string => {
    if (!marks) return options.coverage.unknownLegend
    return marks.gaps.length ? options.coverage.legend : ''
  }
  /**
   * Names a coverage strip for assistive technology: how many gaps and recorded stops it marks, with their times; called by {@link renderTimelineCoverage}.
   * @param marks - The range with its gaps and recorded stops.
   * @returns The strip's accessible name.
   * @example describeCoverageMarks({ startMs: 0, endMs: 900, gaps: [{ startMs: 0, endMs: 900 }], recordedPoints: [420] }) // => '1 unrecorded interval: 0.00 s–0.90 s; 1 recorded stop: 0.42 s'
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
  // The operation the learner last moved to from the operation row, Previous or Next operation, or a summary step; any other playback control forgets it, so the caption never outlives its moment.
  // It belongs to the replay it was set in: opening another saved replay in the same page forgets it.
  let soughtOperation:
    { index: number; atMs: number; studyId: StudyId | undefined } | undefined
  // The operation a press named last although it was never sent: the replay stayed at the moment it showed, and the press counts as long as it stays there.
  let namedUnsentOperation:
    | {
        index: number
        studyId: StudyId | undefined
        presentedMs: number | undefined
      }
    | undefined
  // The operation the keyboard stands at in the row, so that it is found again once a mark no longer gathers it: read as the row is drawn, and moved by a press of a mark.
  let keyboardOperation: number | undefined
  /** The sought operation when it still belongs to the selected replay, `undefined` after a switch to another one. */
  const soughtInSelectedReplay = ():
    { index: number; atMs: number } | undefined =>
    soughtOperation?.studyId === current?.recording?.studyId
      ? soughtOperation
      : undefined
  /**
   * Forgets the sought operation once the page shows another replay than the one it was sought in; called by {@link renderStudy} as each Study message becomes the page's current one.
   * @param message - The Study message the page now shows.
   * @example forgetSoughtOperationOfOtherReplay(message) // an operation sought in study A is forgotten when study B's message arrives
   */
  const forgetSoughtOperationOfOtherReplay = (
    message: StudyViewMessage,
  ): void => {
    // A sought operation of another replay is dropped as soon as the page shows a different one.
    if (soughtOperation?.studyId !== message.recording?.studyId)
      soughtOperation = undefined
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
  /**
   * The operation the learner's last press went to: one that was only named because it was never sent, or the sought one; read by {@link operationShown}, so that a mark that stands for several goes through all of them.
   * @returns Its number, or `undefined` once the replay shows another moment.
   * @example operationReached() // => 3 after a press named operation 3, which was not sent
   */
  const operationReached = (): number | undefined => {
    const recording = current?.recording
    if (!recording) return undefined
    if (
      namedUnsentOperation &&
      namedUnsentOperation.studyId === recording.studyId &&
      namedUnsentOperation.presentedMs === recording.presentedMs
    )
      return namedUnsentOperation.index
    return soughtMomentShown(recording)?.index
  }
  /** What a seek of the learner's goes to beside its time: an operation of the row, or a step of the summary, which the host then names in every pane. */
  type PlaybackAim = {
    operation?: { index: number; atMs: number }
    stepId?: LearningStepId
  }
  const playback = (
    action: 'play' | 'pause' | 'seek',
    positionMs?: number,
    { operation, stepId }: PlaybackAim = {},
  ): void => {
    namedUnsentOperation = undefined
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
        ...(stepId === undefined ? {} : { stepId }),
      })
  }
  /** Names an operation's mark among those of its replay: by its event in a replay that moves by events, where a failed operation that was tried again bears its number twice, else by its number. @example operationKeyOf({ index: 2, sequence: 9 }) // => 9 */
  const operationKeyOf = ({
    index,
    sequence,
  }: Pick<OperationMark, 'index' | 'sequence'>): number => sequence ?? index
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
      namedUnsentOperation = {
        index,
        studyId: recording.studyId,
        presentedMs: recording.presentedMs,
      }
      return
    }
    text(
      'operation-status',
      options.operations.moved.replace('{n}', String(index)),
    )
    playback('seek', mark.atMs, { operation: { index, atMs: mark.atMs } })
  }
  /**
   * The recorded position a Learning summary step stands for, read by {@link seekToMarkedMoment} while the browser replay is ready to move.
   * @param stepId - The summary step's id.
   * @returns The step's elapsed milliseconds, or `undefined` when the replay is not ready or the step has no recorded position.
   * @example readySummaryStepPosition('result') // => 1250 in a ready replay, undefined while it loads
   */
  const readySummaryStepPosition = (
    stepId: LearningStepId,
  ): number | undefined => {
    const recording = current?.recording
    return recording?.readiness === 'ready' && recording.learningSummary
      ? positionOfStep(stepId, recording.learningSummary)
      : undefined
  }
  /** Says whether a control stands for a moment of a browser recording; asked by {@link followPress} before {@link seekToMarkedMoment}. @example isMarkedMoment(button) // => true for a button with data-recorded-ms="1250.5" */
  const isMarkedMoment = ({ dataset }: HTMLElement): boolean =>
    Boolean(dataset.operationMark || dataset.summaryStep || dataset.recordedMs)
  /** Says whether a control that selects a moment stands at the selected one already, so its press sends nothing; asked by the page's click listener. @example isIdleMoment(button) // => true for aria-disabled="true" */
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
  /** Reads the operations a mark stands for: one, or those gathered where the row has no line left. @example operationsOfMark({ operationMark: '2', operationGroup: '2 3 4' }) // => [2, 3, 4] */
  const operationsOfMark = ({
    operationGroup,
    operationMark = '',
  }: DOMStringMap): number[] =>
    (operationGroup ?? operationMark).split(' ').map(Number)
  /** Names the operation the replay stands at ({@link operationKeyOf}): in a replay that moves by events the selected event, in a page's the one that the last press went to. Read by {@link operationOfPress}. @example operationShown() // => 9 while the event with this sequence is selected */
  const operationShown = (): number | undefined =>
    current?.replayFamily === 'test'
      ? selectedEventSequence(current)
      : operationReached()
  /** Goes to an operation by its key ({@link operationKeyOf}): a replay that moves by events selects its event and says itself where it arrived, a page's seeks its moment. Called by {@link seekToMarkedMoment}. @example goToOperation(9) */
  const goToOperation = (key: number): void => {
    if (current?.replayFamily === 'test') selectTestReplayEvent(key)
    else seekToOperation(key)
  }
  /** Gives the operation a press of a mark goes to: its own; of several gathered ones the one after the operation the last press went to, and the first again after the last. @example operationOfPress({ operationMark: '2', operationGroup: '2 3 4' }) // => 3 while operation 2 is shown */
  const operationOfPress = (mark: DOMStringMap): number => {
    const operations = operationsOfMark(mark)
    return (
      operations[operations.indexOf(operationShown() ?? NaN) + 1] ??
      operations[0]!
    )
  }
  /**
   * Moves the replay to the moment a clicked mark stands for: an operation mark, or a summary step linked to an operation, to that operation's moment, any other summary step to its recorded position, and a press in a figure to the recorded time it carries; called by {@link followPress}.
   * @param target - The clicked button, carrying `data-operation-mark`, `data-summary-step` or `data-recorded-ms`.
   * @example seekToMarkedMoment(button) // a button with data-operation-mark="3" moves to operation 3
   */
  const seekToMarkedMoment = (target: HTMLElement): void => {
    // An operation mark, or a summary step linked to one, moves the replay to that operation's moment.
    if (target.dataset.operationMark) {
      const index = operationOfPress(target.dataset)
      // The keyboard goes along with a press of the mark it stands on.
      keyboardOperation = index
      goToOperation(index)
      return
    }
    if (target.dataset.recordedMs) {
      seekToRecordedMs(Number(target.dataset.recordedMs))
      return
    }
    const stepId = target.dataset.summaryStep ?? ''
    const position = readySummaryStepPosition(stepId)
    if (position === undefined) return
    playback('seek', position, { stepId })
  }
  /**
   * Picks the moment nearest to the replay's position on one side of it; called by {@link operationStep} and {@link recordedStep}, whose controls step from moment to moment.
   * @param moments - The moments to step between, in any order.
   * @param positionMs - The replay's position, which is no step itself.
   * @param direction - Which way to step.
   * @returns The nearest moment that way, or `undefined` when none is left.
   * @example nearestMoment([{ atMs: 100 }, { atMs: 400 }], 400, 'previous') // => { atMs: 100 }
   */
  const nearestMoment = <Moment extends { atMs: number }>(
    moments: Moment[],
    positionMs: number,
    direction: ReplayStepDirection,
  ): Moment | undefined =>
    direction === 'previous'
      ? moments
          .filter((moment) => moment.atMs < positionMs)
          .sort((left, right) => right.atMs - left.atMs)[0]
      : moments
          .filter((moment) => moment.atMs > positionMs)
          .sort((left, right) => left.atMs - right.atMs)[0]
  /**
   * Finds the sent operation before or after the replay's position, for Previous and Next operation.
   * @param direction - Which way to step.
   * @returns The nearest sent operation in that direction, or `undefined`.
   * @example operationStep('next')?.index
   */
  const operationStep = (direction: ReplayStepDirection) => {
    const recording = current?.recording
    if (!recording || recording.readiness !== 'ready') return undefined
    // The sought operation's own moment stands for the position only while it is still presented: a fractional moment shown at whole milliseconds must not select the same operation again, and a move made in another pane counts from where it went.
    const position = soughtMomentShown(recording)?.atMs ?? recording.presentedMs
    if (position === undefined) return undefined
    const timed = (recording.operations ?? []).flatMap((mark) =>
      mark.atMs === undefined ? [] : [{ index: mark.index, atMs: mark.atMs }],
    )
    return nearestMoment(timed, position, direction)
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
   * Names an operation's kind for its mark's tooltip and accessible name: a press names its key beside the kind ("press Control+k"), a text typed key by key its pace ("text, one key every 120 ms"), an opened address its path ("open /orders"); every other kind is its word alone.
   * Called by {@link createOperationMark}.
   * @param mark - The operation.
   * @returns The kind phrase.
   * @example operationKindPhrase({ kind: 'press', key: 'Control+k' }) // => 'press Control+k'
   */
  const operationKindPhrase = (
    mark: Pick<OperationMark, 'kind' | 'key' | 'typing' | 'path'>,
  ): string => {
    if (mark.typing !== undefined) return `${mark.kind}, ${mark.typing}`
    const detail = mark.key ?? mark.path
    return detail === undefined ? mark.kind : `${mark.kind} ${detail}`
  }
  /** An operation as its mark shows it: one of a browser replay, or of a replay that moves by events, which names its event. */
  type OperationMark = Omit<
    NonNullable<StudyViewMessage['recording']>['operations'][number],
    'kind'
  > & { kind: string; sequence?: number }
  // The number alone means done; the sign says what is not.
  const operationSigns = { done: '', failed: ' ✕', pending: ' ?', unseen: ' ?' }
  /** Says when an operation's input was sent: one that was has a moment, one that never was has none. @example momentPhraseOf(mark) // => 'at 1.50 s' */
  const momentPhraseOf = ({ atMs }: OperationMark): string =>
    atMs === undefined ? options.operations.notSent : `at ${seconds(atMs)}`
  /**
   * Words a mark: an operation's number, or how many are gathered behind it, with the texts for the pointer and a screen reader.
   * Called by {@link createOperationMark}.
   * @param marks - The operations the mark stands for.
   * @returns The mark's text, its state, its tooltip and its accessible name.
   * @example wordOperationMark([second, third, fourth]).text // => '+3'
   */
  const wordOperationMark = (
    marks: readonly OperationMark[],
  ): {
    state: OperationMark['state']
    text: string
    title: string
    name: string
  } => {
    const [mark] = marks,
      titles = marks.map((each) =>
        [each.index, operationKindPhrase(each), each.title, each.redirected]
          .filter(Boolean)
          .join(' · '),
      )
    if (marks.length === 1)
      return {
        state: mark!.state,
        text: `${mark!.index}${operationSigns[mark!.state]}`,
        title: titles[0]!,
        name: `Operation ${mark!.index} of ${mark!.total}, ${operationKindPhrase(mark!)}, ${mark!.title}, ${momentPhraseOf(mark!)}, ${options.operations.stateWords[mark!.state]}${mark!.redirected ? `, ${mark!.redirected}` : ''}`,
      }
    const state =
      ['failed' as const, 'pending' as const, 'unseen' as const].find((each) =>
        marks.some((gathered) => gathered.state === each),
      ) ?? 'done'
    return {
      state,
      text: `+${marks.length}${state === 'failed' ? operationSigns.failed : ''}`,
      title: titles.join('\n'),
      name: `${marks.length} operations close together, press to go through them: ${marks
        .map(
          (each) =>
            `${each.index}, ${each.title}, ${options.operations.stateWords[each.state]}`,
        )
        .join('; ')}`,
    }
  }
  /**
   * Builds one operation mark: a button with the operation's number (a cross and the word failed for a failed one, a question mark for one not finished) or with the count of several that stand too close, its tooltip and its accessible name.
   * @param place - Its operations with their pixel place and line, and whether a failed one has room for its word.
   * @example createOperationMark({ operations: [first], x: 120, line: 0, hasWord: false })
   */
  const createOperationMark = ({
    operations: marks,
    x,
    line,
    hasWord,
  }: OperationMarkPlace<OperationMark>): HTMLButtonElement => {
    const control = document.createElement('button'),
      { state, text: words, title, name } = wordOperationMark(marks)
    control.type = 'button'
    control.className = 'operation-mark'
    control.dataset.operationMark = String(operationKeyOf(marks[0]!))
    if (marks.length > 1)
      control.dataset.operationGroup = marks.map(operationKeyOf).join(' ')
    control.dataset.state = state
    control.style.left = `${x}px`
    control.style.top = `${line * options.operations.lineHeightPx}px`
    control.title = title
    control.setAttribute('aria-label', name)
    const number = document.createElement('span')
    number.textContent = words
    control.append(number)
    if (hasWord) {
      const label = document.createElement('span')
      label.className = 'operation-mark-label'
      label.textContent = ` ${options.operations.stateWords.failed}`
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
   * Marks the captioned operation's mark as the current one and every other mark as not current; called by {@link renderOperationCaption} and {@link renderHistoryOperations}.
   * @param captionedKey - The captioned operation ({@link operationKeyOf}), `undefined` when none is captioned, which leaves no mark current.
   * @example markCurrentOperation(3) // the mark numbered 3 gets aria-current="true", the others "false"
   */
  const markCurrentOperation = (captionedKey: number | undefined): void => {
    for (const control of Array.from(
      element('operation-row').querySelectorAll<HTMLButtonElement>(
        '[data-operation-mark]',
      ),
    ))
      control.setAttribute(
        'aria-current',
        String(
          captionedKey !== undefined &&
            operationsOfMark(control.dataset).includes(captionedKey),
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
    markCurrentOperation(captioned?.index)
  }
  // How the row was drawn last ({@link drawOperationMarks}) and the rounded row width its marks stand on, so a change of the row's width draws the marks again where the new width puts them.
  let lastOperationRow: { redraw: () => void; rowWidthPx: number } | undefined
  /** Names the operation the keyboard stands at: of those its mark stands for, the one it stood at before they were gathered or went to with a press since, else the first. What the replay shows does not count: the learner can have gone on to another mark. @returns `undefined` while the keyboard is elsewhere. @example operationAtKeyboard() // => 2 */
  const operationAtKeyboard = (): number | undefined => {
    const focused = document.activeElement
    if (!(focused instanceof HTMLElement) || !focused.dataset.operationMark)
      return undefined
    const operations = operationsOfMark(focused.dataset)
    return keyboardOperation !== undefined &&
      operations.includes(keyboardOperation)
      ? keyboardOperation
      : operations[0]
  }
  /**
   * Gives the keyboard back to the mark of the operation it stood at, also where another mark gathers it now, so a rebuilt row does not drop the learner's place; called by {@link renderOperationRow} after it drew the row.
   * @param row - The operation row.
   * @param index - {@link operationAtKeyboard} as read before the row was drawn.
   * @example keepOperationMarkFocus(element('operation-row'), 2)
   */
  const keepOperationMarkFocus = (
    row: HTMLElement,
    index: number | undefined,
  ): void => {
    if (index === undefined || operationAtKeyboard() !== undefined) return
    Array.from(row.querySelectorAll<HTMLElement>('[data-operation-mark]'))
      .find(({ dataset }) => operationsOfMark(dataset).includes(index))
      ?.focus({ preventScroll: true })
  }
  /**
   * Draws the marks of a replay's operations at their moments on the row's present width, and keeps how, for the width observer; called by {@link renderOperationRow} and {@link renderHistoryOperations}, which decide whether the row is shown.
   * @param marks - The operations.
   * @param range - The replay's time range.
   * @param redraw - Draws the row again from the same input.
   * @example drawOperationMarks(recording.operations, recording.range, () => renderOperationRow(recording, true, false))
   */
  const drawOperationMarks = (
    marks: readonly OperationMark[],
    range: { startMs: number; endMs: number },
    redraw: () => void,
  ): void => {
    const row = element('operation-row')
    const rowWidth = row.getBoundingClientRect().width
    lastOperationRow = { redraw, rowWidthPx: Math.round(rowWidth) }
    const { places, lineCount } = placeMarks(marks, range, rowWidth, {
      ...options.operations,
      maxLines: isBottomPanel
        ? options.operations.maxLines
        : options.operations.maxLinesInSummary,
      // A narrow pane hides the word of a failed mark.
      labelWidthPx:
        window.innerWidth >= options.operations.labelsMinWidthPx
          ? options.operations.labelWidthPx
          : 0,
    })
    row.style.height = `${lineCount * options.operations.lineHeightPx}px`
    keyboardOperation = operationAtKeyboard()
    replace('operation-row', [marks, Math.round(rowWidth), places], () =>
      places.map(createOperationMark),
    )
    keepOperationMarkFocus(row, keyboardOperation)
  }
  /** Takes the marks and the caption of the operation row away, and what the width observer would draw them again from: a width change of a hidden row must not bring back the marks of an earlier replay. @example hideOperationRow() */
  const hideOperationRow = (): void => {
    element('operation-row').hidden = true
    lastOperationRow = undefined
    replace('operation-row', 'hidden', () => [])
    text('operation-caption', '')
    element('operation-caption').hidden = true
  }
  /**
   * Draws the operations of a replay that moves by events, as an Extension replay does: the same row of marks as a browser replay's, whose press selects the operation's event. Previous and Next event reach it as well, so the row has no buttons of its own.
   * Called by {@link renderTestReplaySharedTransport}; a replay without operations has no row.
   * @param message - The current Study message.
   * @param isTransportShown - Whether this pane shows the transport.
   * @example renderHistoryOperations(message, true)
   */
  const renderHistoryOperations = (
    message: StudyViewMessage,
    isTransportShown: boolean,
  ): void => {
    const { operations = [] } = message.nodeHistorySection ?? {}
    if (!isTransportShown || operations.length === 0) {
      hideOperationRow()
      return
    }
    element('operation-row').hidden = false
    drawOperationMarks(
      operations,
      testReplayPlayheadRange(message.nodeHistoryPlayback),
      () => renderHistoryOperations(message, isTransportShown),
    )
    // The line for the moment names the operation, so the caption of a page's replay would only say it twice.
    text('operation-caption', '')
    element('operation-caption').hidden = true
    // Each mark of a history goes by the number of its event, so at any other event none is the current one; nor before the replay shows its first moment.
    markCurrentOperation(
      message.nodeHistorySection?.moment
        ? selectedEventSequence(message)
        : undefined,
    )
  }
  /**
   * Draws the browser replay's operation row above the playhead: one numbered button per operation at its moment (filled when done, with a cross and the word failed when failed, outlined with a question mark otherwise), marks closer than the stack distance on a second line in the bottom panel, and behind one mark with their count where the last line is taken too, the caption of the last move, and Previous and Next operation. A replay without operations draws no row.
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
    const isShown = isTransportShown && marks.length > 0 && Boolean(range)
    element('operation-row').hidden = !isShown
    element('playback-events').hidden = !isShown
    showTransportMoves(false)
    if (!isShown || !range) {
      hideOperationRow()
      return
    }
    drawOperationMarks(marks, range, () =>
      renderOperationRow(recording, isTransportShown, selectedHistoryGap),
    )
    renderOperationCaption(recording, selectedHistoryGap)
    setDisabled('previous-operation', !operationStep('previous'))
    setDisabled('next-operation', !operationStep('next'))
  }
  /**
   * Takes the last browser replay's operation row away when a Study message opens no replay, so neither its marks nor its cached input stay for the width observer; called by {@link renderTransport} after a browser recording's parts would be drawn.
   * A browser replay draws the row with {@link renderOperationRow}, and a replay that moves by events with {@link renderHistoryOperations}.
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
    hideOperationRow()
  }
  /**
   * The input the titles of the steps are drawn from, so {@link replace} draws them again when the summary or the operations they link to change; read by {@link drawBrowserLearning}.
   * @param learning - The replay's learning summary.
   * @param recording - The browser replay's state, whose operation marks the summary steps link to.
   * @returns The summary and the replay's operation marks, in that order.
   * @example learningStepsInput(learning, recording) // => [learning, recording.operations]
   */
  const learningStepsInput = (
    learning: NonNullable<StudyViewMessage['recording']>['learningSummary'],
    recording: StudyViewMessage['recording'],
  ): unknown[] => [learning, recording?.operations]
  /** A browser replay's projected learning summary, whose steps are linked to recorded moments and operations. */
  type ReplayLearningSummary = NonNullable<
    NonNullable<StudyViewMessage['recording']>['learningSummary']
  >
  /** One step of a {@link ReplayLearningSummary}. */
  type ReplayLearningStep = ReplayLearningSummary['content']['steps'][number]
  /**
   * Finds the operation of this run a Learning summary step names, so the learner can move to the moment that input was sent; read by {@link unlinkedStepAction} and {@link linkShownStep}.
   * @param stepId - The summary step's id.
   * @param learning - The replay's learning summary, which names each linked step's operation.
   * @param recording - The browser replay's state, which holds the operations.
   * @returns The operation, or `undefined` when the step names none or one the replay does not have.
   * @example operationOfStep('amount', learning, recording)?.title // => 'Amount'
   */
  const operationOfStep = (
    stepId: LearningStepId,
    learning: ReplayLearningSummary,
    recording: StudyViewMessage['recording'],
  ) => {
    const link = learning.operationLinks?.find(
      (value) => value.stepId === stepId,
    )
    return recording?.operations?.find(
      ({ index }) => index === link?.operationIndex,
    )
  }
  /** The operation a Learning summary step can name. */
  type StepOperation = NonNullable<ReturnType<typeof operationOfStep>>
  /** Turns a button into the link to an operation's moment. @example linkToOperation(link, operation) // Go to operation 2 · Amount */
  const linkToOperation = (
    link: HTMLElement,
    { index, title }: StepOperation,
  ): void => {
    link.dataset.operationMark = String(index)
    link.textContent = `Go to operation ${index} · ${title}`
  }
  /** Finds the recorded position a Learning summary step stands for; a step without one cannot be selected. @example positionOfStep('submit', learning) // => 2000 */
  const positionOfStep = (
    stepId: LearningStepId,
    { positions }: ReplayLearningSummary,
  ): number | undefined =>
    positions.find((value) => value.stepId === stepId)?.elapsedMs
  /**
   * Words a Learning summary step's link to its recorded position: a verified result frame or a referenced stop; the tooltip of the step's title, read by {@link learningStepRow}.
   * @param step - The summary step.
   * @param positionMs - The recorded position the step stands for, in milliseconds.
   * @example stepLinkLabel(step, 2000) // => 'Inspect referenced stop · 2.00 s'
   */
  const stepLinkLabel = (
    { reference }: ReplayLearningStep,
    positionMs: number,
  ): string => {
    const isResult =
      reference &&
      ('captureHash' in reference || 'captureHashRedacted' in reference)
    return `${isResult ? 'Inspect verified result' : 'Inspect referenced stop'} · ${seconds(positionMs)}`
  }
  /**
   * Builds what a Learning summary step without a recorded position shows under its text: why there is none, and the link to the operation it names; {@link learningStepRow} puts it there.
   * @param step - The summary step.
   * @param learning - The replay's learning summary, which holds the steps' operation links.
   * @param recording - The browser replay's state, whose operations the steps link to.
   * @returns The note of a withheld result frame, the link to the step's operation, both, or the note that no recorded evidence is linked.
   * @example unlinkedStepAction(step, learning, recording) // => [<p>No recorded evidence is linked to this step.</p>]
   */
  const unlinkedStepAction = (
    step: ReplayLearningStep,
    learning: ReplayLearningSummary,
    recording: StudyViewMessage['recording'],
  ): Node[] => {
    const isWithheld = Boolean(
      step.reference && 'captureHashRedacted' in step.reference,
    )
    const operation = operationOfStep(step.id, learning, recording)
    const link = document.createElement('button')
    link.className = 'link'
    if (operation) linkToOperation(link, operation)
    return [
      ...(isWithheld ? [mutedNote(options.captureHashWithheld)] : []),
      ...(operation ? [link] : []),
      ...(isWithheld || operation
        ? []
        : [mutedNote('No recorded evidence is linked to this step.')]),
    ]
  }
  /** Builds a muted line under a step's text. @example mutedNote(replayWords.noLinkedEvent) */
  const mutedNote = (value: string): HTMLParagraphElement => {
    const note = document.createElement('p')
    note.className = 'muted'
    note.textContent = value
    return note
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
   * The line of the page the selected moment belongs to, right under the line that names the moment.
   * @param message - The Study message.
   * @returns `\\n` and the page after `Page: `, with how Codebook knows it where the browser did not show its path; an empty string in a study that names no pages.
   * @example selectedPageLine(message) // => "\\nPage: /orders/[id] · Next rendered this route on the server."
   */
  const selectedPageLine = (message: StudyViewMessage): string => {
    const page = selectedMoment(message)?.page
    if (!page) return ''
    return `\nPage: ${oneLine(page.name)}${page.note ? ` · ${page.note}` : ''}`
  }
  /**
   * The line of what the run declared and did not get at the selected moment, under the page request line of the selected-observation text; in a run in which nothing paused, of the run as a whole.
   * @param message - The Study message.
   * @returns `\\n` and the sentences after `Limits: ` where there are any, else an empty string.
   * @example selectedUnmetLine(message) // => "\\nLimits: Declared stop src/item-row.tsx:8 was not reached …"
   */
  const selectedUnmetLine = (message: StudyViewMessage): string => {
    const { unmetSentence: sentence } =
      selectedMoment(message) ?? message.study ?? {}
    return sentence ? `\nLimits: ${oneLine(sentence)}` : ''
  }
  /**
   * The selected-observation text: the line that names the selected moment, kept on one line, and under it the line of its page, the page request line and the line of the run's limits there; the element keeps line breaks for these lines, so a line break saved in a quoted word must not start a row.
   * @param message - The Study message.
   * @param momentLine - The line that names the moment, with the saved words it quotes (the pause name, the API request note).
   * @returns The moment's line with each line break as one space ({@link oneLineText}), then the lines of its page, its typed text, its page requests and its limits when the moment has them.
   * @example selectedObservationText(message, '… sent after operation 4 "Add\norder" …') // => '… sent after operation 4 "Add order" …\nPage requests: …'
   */
  const selectedObservationText = (
    message: StudyViewMessage,
    momentLine: string,
  ): string =>
    `${oneLine(momentLine)}${selectedPageLine(message)}${selectedTypedLine(message)}${selectedPageRequestsLine(message)}${selectedUnmetLine(message)}`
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
  /** Words where a moment stands in the application: on a page, or at the request for it. Called by {@link pauseAnnouncementOf} and {@link pagePlaceOfStep}. @example pagePlaceWords({ name: '/orders' }) // => 'on /orders' */
  const pagePlaceWords = (page: PageWords): string =>
    `${page.isAskedFor ? 'asked for' : 'on'} ${page.name}`
  /** Words the announcement of a selected pause and of the page it belongs to; without a name it is empty, which clears the region. Called by {@link announceSelectedPause}. @example pauseAnnouncementOf(name, { name: '/orders' }) // => 'Selected stop: … · on /orders' */
  const pauseAnnouncementOf = (
    name: PauseNameParts | undefined,
    page: PageWords | undefined,
  ): string => {
    if (!name) return ''
    return `Selected stop: ${name.text}${page === undefined ? '' : ` · ${pagePlaceWords(page)}`}`
  }
  // The pause last announced, so a state change is announced once and a repeated message says nothing.
  let announcedPauseKey: string | undefined
  /**
   * Announces the selected pause once per change: the status region says its name and the page it belongs to, nothing again for the same stop.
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
    text(
      'pause-announcement',
      pauseAnnouncementOf(name, selectedMoment(message)?.page),
    )
  }
  /** Clears the stop announcement as the learner leaves the replay, so a screen reader reads no stale stop and reopening the same replay announces it again; called by {@link renderTransport}. @example forgetAnnouncedPause() */
  const forgetAnnouncedPause = (): void => {
    if (announcedPauseKey === undefined) return
    announcedPauseKey = undefined
    text('pause-announcement', '')
  }
  /** Finds a real captured stop for toolbar stepping; never synthesizes runtime state between observations. @example recordedStep('next') */
  const recordedStep = (direction: ReplayStepDirection): number | undefined => {
    const message = current
    if (
      !message?.recording?.range ||
      message.recording.presentedMs === undefined ||
      message.recording.readiness !== 'ready'
    )
      return
    const { presentedMs, range } = message.recording
    const stops = message.moments.flatMap(({ elapsedMs }) =>
      elapsedMs !== undefined &&
      elapsedMs >= range.startMs &&
      elapsedMs <= range.endMs
        ? [{ atMs: elapsedMs }]
        : [],
    )
    return nearestMoment(stops, presentedMs, direction)?.atMs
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
  // The open of a replay whose clamped texts the learner may have expanded; another open collapses them ({@link collapseShowMoreOnOpen}).
  let showMoreOpenedFor: ReturnType<typeof openedReplayOf>
  let readerOptionsOpenedByLearner = false
  readerOptions.querySelector('summary')!.addEventListener('click', () => {
    readerOptionsOpenedByLearner = !readerOptions.hasAttribute('open')
  })
  /** The parts of the page that are not about an open replay, in the order they stand behind More ({@link STUDY_UI_OPTIONS.replayMore}) while a replay's Learning summary is shown. */
  const partsBehindMore = [
    'open-article',
    'content-tabs',
    'article-source',
    'source-flow',
    'observed-moments',
    'saved-studies',
    'workspace-panes',
    'reader-options',
  ]
  /** The lines of those parts that tell of a changed source or of deleted replays still on disk: they stand in front of More during a replay, never inside it while it is closed. */
  const partsBesideMore = ['source-drift', 'removed-replays']
  /** The lines that say how a replay's run and its recording ended. They stand below the steps, and lead the summary while they tell of a failure or of a recording that is not whole ({@link leadWithFailure}). */
  const statusLines = [
    'node-history-status',
    'recording-save-state',
    'evidence-details',
  ]
  // The place each of them has in the Study reader, where it goes back to when the replay is left.
  const homesOfParts = new Map(
    [
      ...partsBehindMore,
      ...partsBesideMore,
      ...statusLines,
      'delete-study-status',
    ].map((id) => {
      const home = document.createComment(id)
      element(id).before(home)
      return [id, home]
    }),
  )
  /** Puts a part of the page back to its place in the Study reader. @example goHome('saved-studies') */
  const goHome = (id: string): void => homesOfParts.get(id)?.after(element(id))
  /** Puts the answer to Delete saved study… under that button while the learner has it before them, and in front of More while More hides it; called as More opens or closes, and for every Study message, which can come first. @example placeRemovalOutcome() */
  const placeRemovalOutcome = (): void => {
    const more = element('replay-more'),
      outcome = element('delete-study-status'),
      isHidden = arePartsBehindMore && !more.hasAttribute('open')
    // Moved only when it has to: a status region that moves with its text can be read out again.
    if (isHidden !== element('saved-studies').contains(outcome)) return
    if (isHidden) more.before(outcome)
    else goHome('delete-study-status')
  }
  element('replay-more').addEventListener('toggle', placeRemovalOutcome)
  /** Lists the lines of a page's recording that tell of missing evidence or of a recording that is not whole; read by {@link failuresOf}. @example failuresOfRecording(message) // => ['recording-save-state'] */
  const failuresOfRecording = ({ study }: StudyViewMessage): string[] => [
    ...(isRecordingIncomplete(study?.recordingSave)
      ? ['recording-save-state']
      : []),
    ...(study && options.failedOutcomes.includes(study.studyOutcome)
      ? ['evidence-details']
      : []),
  ]
  /** Lists the lines of the shown replay that tell of a failure; none outside a replay. Read by {@link leadWithFailure}. @example failuresOf(message) // => ['node-history-status'] for a failed test */
  const failuresOf = (message: StudyViewMessage): string[] => {
    const family = replayFamilyOf(message)
    if (family === 'browser') return failuresOfRecording(message)
    return family === 'test' && message.nodeHistorySection?.isStatusFirst
      ? ['node-history-status']
      : []
  }
  /**
   * Tells before the explanation that a replay's run failed or that its recording is not whole, so that nobody reads the answer without it; a run that ended well is told below the steps. Called for every Study message once its lines are written; a line moves only when that changes.
   * @param message - The current Study message.
   * @example leadWithFailure(message) // 'Test failed · exit code 1 · capture complete · …' stands under the test's name
   */
  const leadWithFailure = (message: StudyViewMessage): void => {
    if (isBottomPanel) return
    const failures = failuresOf(message),
      notices = element('replay-notices')
    for (const id of statusLines) {
      const isLeading = failures.includes(id)
      if (isLeading === notices.contains(element(id))) continue
      if (isLeading) notices.append(element(id))
      else goHome(id)
    }
  }
  let arePartsBehindMore = false
  /**
   * Leaves a replay's Learning summary to what is about that replay: every other part of the page stands behind one closed disclosure at its end, and is back at its place in the Study reader. Called for every Study message, and moves nothing while the page stays the same kind.
   * Why: region 2 of the approved image holds the title, the sentence, the diagram and the selected step; the controls stood between and above them (seen natively).
   * They are moved in the page, not by the stylesheet, so the keyboard reaches them where they are seen. The bottom panel shows no summary and keeps its order.
   * @param isReplay - Whether the page is a replay's Learning summary.
   * @example placePartsForReplay(true)
   */
  const placePartsForReplay = (isReplay: boolean): void => {
    if (isBottomPanel || isReplay === arePartsBehindMore) return
    const focused = keyboardControl(),
      more = element('replay-more')
    arePartsBehindMore = isReplay
    more.hidden = !isReplay
    if (isReplay) {
      more.removeAttribute('open')
      for (const id of partsBesideMore) more.before(element(id))
      more.append(...partsBehindMore.map(element))
      readerOptions.removeAttribute('open')
      readerOptionsOpenedByLearner = false
    } else for (const id of [...partsBehindMore, ...partsBesideMore]) goHome(id)
    // A part that moves drops the keyboard's focus. A replay is read from its title on; the Study reader has the same control again.
    if (focused && document.activeElement !== focused)
      moveFocusOf(focused, () =>
        focused.checkVisibility() ? focused : element('title'),
      )
  }
  /** Says whether a tab's first visible content is the captured evidence: Recording always, Live in a narrow reader. Read by {@link foldPaneControlsForTab}. @example showsEvidenceFirst('recording') // => true */
  const showsEvidenceFirst = (
    contentTab: StudyViewMessage['contentTab'],
  ): boolean =>
    contentTab === 'recording' ||
    (contentTab === 'live' &&
      window.innerWidth <= options.compactReaderMaxWidthPx)
  /**
   * Opens or folds the pane controls for the page that comes; called for every Study message, and changes nothing while the tab stays the same.
   * Where the captured evidence comes first ({@link showsEvidenceFirst}) the controls stay one click away, and open where the learner opened them.
   * @param contentTab - The tab the message shows.
   * @param isReplay - Whether the page is a replay's Learning summary, which keeps them folded ({@link placePartsForReplay}).
   * @example foldPaneControlsForTab('overview', false) // open again after a visit to Live
   */
  const foldPaneControlsForTab = (
    contentTab: StudyViewMessage['contentTab'],
    isReplay: boolean,
  ): void => {
    if (contentTab === selectedContentTab) return
    if (showsEvidenceFirst(contentTab) && !readerOptionsOpenedByLearner)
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
  // The shared slider of both replay families (DS-C).
  const playheadInput = element('playhead') as HTMLInputElement
  // The slider says it presents no position from the start: its accessible value is the attribute the first replay message writes, before anything else may add one (the browser transport's markup, which the golden pins, keeps its order).
  playheadInput.setAttribute('aria-valuetext', options.noPositionYet)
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
  // The one sticky bar of this page (a replay's transport is the shared one, fixed or in the bottom panel).
  const strip = document.querySelector<HTMLElement>('.live-strip')!
  // Oversized sticky controls must not hide keyboard focus at narrow widths or enlarged text.
  // A strip taller than the fraction of the pane flows with the page instead, and the focus scroll room counts the strip only while it stays.
  const adaptStrip = (): void => {
    const { height } = strip.getBoundingClientRect()
    strip.classList.toggle(
      'flowing',
      height > window.innerHeight * options.maxStickyFraction,
    )
    const isSticky = getComputedStyle(strip).position === 'sticky'
    // Native focus scrolling must leave room for the visible sticky strip and its outline.
    document.documentElement.style.setProperty(
      '--codebook-sticky-height',
      `${isSticky ? height : 0}px`,
    )
  }
  new ResizeObserver(adaptStrip).observe(strip)
  window.addEventListener('resize', adaptStrip)
  /** Selects the event a pressed control of a test replay stands for: an Inspect selects the stop in the native debugger, a summary step's action its event and that step (DS21), any other its event. Called by {@link followPress}. @example selectHistoryMoment(button) // node-history-event for a button with data-node-history-sequence="4" */
  const selectHistoryMoment = ({ dataset, id }: HTMLButtonElement): void => {
    if (!current?.nodeHistory) return
    const { studyId } = current.nodeHistory.header,
      sequence = Number(dataset.nodeHistorySequence)
    if (dataset.inspectNodeHistoryStop || id === 'node-history-inspect')
      send({ type: 'node-history-stop', studyId, sequence })
    else
      send({
        type: 'node-history-event',
        studyId,
        sequence,
        ...(dataset.nodeStep ? { stepId: dataset.nodeStep } : {}),
      })
  }
  /** Restores the shown presentation or saves it as the preference; called by {@link followPress} for a `data-presentation` button. @example pressPresentation('restore') */
  const pressPresentation = (action: string): void => {
    if (action !== 'restore' && action !== 'save-preference') return
    if (current?.presentation) presentation(current.presentation.mode, action)
  }
  /** Asks the host for the action a button names and marks a pressed link as visited; called by {@link followPress} for a `data-action` button. @example pressAction(button, 'source') */
  const pressAction = (target: HTMLButtonElement, action: string): void => {
    if (target.classList.contains('link')) {
      visited.add(action)
      target.classList.add('visited')
      api.setState({ visited: [...visited] })
    }
    // The press answers a chat's open and not the study on the page, so it names its replay and no revision.
    if (action === 'open-replay')
      api.postMessage({ type: action, studyId: target.dataset.openReplay })
    else send({ type: 'action', action })
  }
  /** Carries out the press of a button by the one `data-` field that says what it stands for; called by the page's click listener. @example followPress(button) // a button with data-tab="live" asks for the Live tab */
  const followPress = (target: HTMLButtonElement): void => {
    const { dataset } = target
    if (dataset.nodeHistorySequence) selectHistoryMoment(target)
    // An operation mark, a Learning summary step or a figure's press moves the replay to the moment it stands for.
    else if (isMarkedMoment(target)) seekToMarkedMoment(target)
    else if (dataset.presentation) pressPresentation(dataset.presentation)
    else if (dataset.action) pressAction(target, dataset.action)
    else if (dataset.playback) playTransportControl(dataset.playback)
    else if (dataset.tab) send({ type: 'tab', tab: dataset.tab })
    else if (dataset.item) send({ type: 'select', itemId: dataset.item })
  }
  document.addEventListener('click', (event) => {
    const target =
      event.target instanceof Element ? event.target.closest('button') : null
    // The selected event's control, a figure's row at the playhead and the Inspect of a stop already shown in the native debugger stay focusable, and send nothing.
    if (!target || target.disabled || isIdleMoment(target)) return
    askForStep(target)
    followPress(target)
  })
  /**
   * Lets one of the learner's checks ask the host to keep a decision; called once for each check: the article's, a test replay's and the two per-step ones.
   * A check shows the host's state and not the press, so it goes back to that state at once and changes with the host's answer.
   * @param checkId - The check's element id.
   * @param isUnderstood - Reads the state the host gave.
   * @param requestOf - Builds the request for the learner's decision, or nothing while the host cannot keep one (no material, loading, a save under way).
   * @example wireCheck('understood', () => current?.model.selectedUnderstanding.understood, (understood) => ({ type: 'understanding', understood }))
   */
  const wireCheck = (
    checkId: string,
    isUnderstood: () => boolean | undefined,
    requestOf: (understood: boolean) => object | undefined,
  ): void => {
    element(checkId).addEventListener('change', (event) => {
      if (!(event.target instanceof HTMLInputElement)) return
      const request = requestOf(event.target.checked)
      event.target.checked = isUnderstood() ?? false
      if (!request || event.target.getAttribute('aria-disabled') === 'true')
        return
      // Keep pending writes focusable while rejecting repeated keyboard/pointer input until the host settles.
      event.target.setAttribute('aria-disabled', 'true')
      send(request)
    })
  }
  wireCheck(
    'understood',
    () => current?.model.selectedUnderstanding.understood,
    (understood) =>
      !current ||
      current.saving ||
      current.loading ||
      !current.model.selectedUnderstanding.known
        ? undefined
        : { type: 'understanding', understood },
  )
  wireCheck(
    'node-history-understood',
    () => current?.nodeHistoryLearningDecision?.understood,
    (understood) =>
      !current?.nodeHistory || current.loading
        ? undefined
        : {
            type: 'node-history-understanding',
            studyId: current.nodeHistory.header.studyId,
            understood,
          },
  )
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
    direction: ReplayStepDirection,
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
   * Runs a shared transport control for the replay family the page shows (DS-C): a test replay's moves by event and stop, a browser recording's seeks and Play; called by {@link followPress} for a `data-playback` button.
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
   * Draws the operation marks again when the row is no longer as wide as the width they stand on; called by the row's resize observer when the pane's width changes, and by {@link renderStudy} once the content is shown, before the page reports the message rendered.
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
    lastOperationRow.redraw()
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
  playheadInput.addEventListener('input', () => {
    scrubbing = true
    // Assistive technology hears the test time under the thumb while it moves, before the host answers the seek.
    if (current?.replayFamily === 'test')
      describeTestReplayPlayhead(Number(playheadInput.value), '')
  })
  /** Releases the playhead of a scrub that ends without a change event (focus lost, pointer cancelled) and restores the confirmed readout if scrubbing had moved it. @example playheadInput.addEventListener('blur', endAbandonedScrub) */
  const endAbandonedScrub = (): void => {
    if (!scrubbing) return
    scrubbing = false
    if (current?.replayFamily === 'test')
      renderTestReplayPlayhead(
        current.nodeHistoryPlayback,
        current.nodeHistoryEventCount ?? 0,
      )
  }
  playheadInput.addEventListener('blur', endAbandonedScrub)
  playheadInput.addEventListener('pointercancel', endAbandonedScrub)
  /** Seeks the recorded test time a drag ended at; with no time range (every event at one time) there is no time to seek and the slider goes back (DS-C). Called at the slider's change event while it shows a test replay. @example seekTestReplayTo(420) */
  const seekTestReplayTo = (positionMs: number): void => {
    const playbackState = current?.nodeHistoryPlayback
    const { startMs, endMs } = testReplayPlayheadRange(playbackState)
    if (endMs > startMs) nodeHistoryPlayback('seek', positionMs)
    else
      renderTestReplayPlayhead(
        playbackState,
        current?.nodeHistoryEventCount ?? 0,
      )
  }
  playheadInput.addEventListener('change', () => {
    scrubbing = false
    const positionMs = Number(playheadInput.value)
    if (current?.replayFamily === 'test') seekTestReplayTo(positionMs)
    else playback('seek', positionMs)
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
  /** Says whether a keydown is a key pressed alone: with no modifier, outside IME composition and not handled already; read by the slider's keys and the content tabs'. @example isPlainKey(new KeyboardEvent('keydown', { key: 'End', ctrlKey: true })) // => false */
  const isPlainKey = (event: Event): event is KeyboardEvent =>
    event instanceof KeyboardEvent &&
    !event.defaultPrevented &&
    !event.isComposing &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey
  /**
   * Says whether a keydown on the shared slider is one the page handles: one of its keys, pressed alone ({@link isPlainKey}) (C2).
   * @param event - The keydown.
   * @returns `true` when the slider's own handler moves the replay for this key.
   * @example isTimelineKey(new KeyboardEvent('keydown', { key: 'End' })) // => true
   */
  const isTimelineKey = (event: Event): event is KeyboardEvent =>
    isPlainKey(event) && timelineKeys.includes(event.key)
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
  /** Says whether a key of the shared slider moves a replay forward; Page Up does, as Arrow Up. @example isForwardKey('PageUp') // => true */
  const isForwardKey = (key: string): boolean =>
    ['ArrowRight', 'ArrowUp', 'PageUp'].includes(key)
  /**
   * Moves a test replay for a key on the shared slider (C2, DS-C): arrows step by event and Page keys by stop (Page Up forward, as for a recording), Home and End select the first and last event by sequence; a time step would land on the same event again, as a test replay's seek selects the event at or before the time. Called by {@link followTestReplayKey}.
   * @param key - The key, one of {@link timelineKeys}.
   * @example moveTestReplayByKey('ArrowRight')
   */
  const moveTestReplayByKey = (key: string): void => {
    const playbackState = current?.nodeHistoryPlayback
    if (key === 'Home') selectTestReplayEvent(playbackState?.firstSequence)
    else if (key === 'End') selectTestReplayEvent(playbackState?.lastSequence)
    else
      stepTestReplay(
        isForwardKey(key) ? 'next' : 'previous',
        key.startsWith('Page') ? 'stop' : 'event',
      )
  }
  /** Moves a test replay for a keydown on the shared slider. It has no time step of its own: a chord of the slider's keys moves nothing, and the native step it would take is held back (C2). Called by the slider's one keydown listener. @example followTestReplayKey(event) */
  const followTestReplayKey = (event: Event): void => {
    if (isTimelineChord(event)) {
      event.preventDefault()
      return
    }
    if (!isTimelineKey(event)) return
    event.preventDefault()
    moveTestReplayByKey(event.key)
  }
  /**
   * Gives the recorded time a key of the shared slider leads to; called by {@link followBrowserReplayKey}.
   * @param key - The key, one of {@link timelineKeys}.
   * @param positionMs - The time the key is pressed at.
   * @param range - The recording's range, which no key leaves.
   * @returns The range's start for Home and its end for End, else the time one second away, or a page step away for a Page key.
   * @example positionAfterKey('ArrowRight', 1500, { startMs: 0, endMs: 8000 }) // => 2500
   */
  const positionAfterKey = (
    key: string,
    positionMs: number,
    { startMs, endMs }: { startMs: number; endMs: number },
  ): number => {
    if (key === 'Home') return startMs
    if (key === 'End') return endMs
    const distance = key.startsWith('Page')
      ? options.pageStepMs
      : options.secondMs
    return Math.min(
      endMs,
      Math.max(
        startMs,
        positionMs + (isForwardKey(key) ? distance : -distance),
      ),
    )
  }
  /** Moves a browser recording for a keydown on the shared slider, by recorded time; called by the slider's one keydown listener. @example followBrowserReplayKey(event) */
  const followBrowserReplayKey = (event: Event): void => {
    const recording = current?.recording
    if (!recording?.range || !isTimelineKey(event)) return
    event.preventDefault()
    const { presentedMs, range } = recording
    playback(
      'seek',
      positionAfterKey(event.key, presentedMs ?? range.startMs, range),
    )
  }
  // One listener reads the family shown when the key is pressed, so a family change with the slider focused uses no stale handler (DS-C).
  playheadInput.addEventListener('keydown', (event) => {
    if (current?.replayFamily === 'test') followTestReplayKey(event)
    else followBrowserReplayKey(event)
  })
  /** Gives the tab a Study message shows: the one the host names, else the selection's. @example contentTabOf(message) // => 'live' */
  const contentTabOf = (
    message: StudyViewMessage,
  ): NonNullable<StudyViewMessage['contentTab']> =>
    message.contentTab ?? message.model.selection.tab
  /** Gives the content tab a key leads to from the shown one: the neighbour for an arrow, going round at the ends, the first for Home and the last for End; `undefined` for any other key. Called by the content tabs' keydown listener. @example tabAfterKey('End') // => 'recording' */
  const tabAfterKey = (key: string): string | undefined => {
    const tabs = ['overview', 'live', 'recording']
    const selected = current ? tabs.indexOf(contentTabOf(current)) : 0
    if (key === 'Home') return tabs[0]
    if (key === 'End') return tabs.at(-1)
    if (key === 'ArrowRight') return tabs[(selected + 1) % tabs.length]
    if (key === 'ArrowLeft') return tabs.at(selected - 1)
    return undefined
  }
  element('content-tabs').addEventListener('keydown', (event) => {
    const tab = isPlainKey(event) ? tabAfterKey(event.key) : undefined
    if (!tab) return
    event.preventDefault()
    document.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)?.focus()
    send({ type: 'tab', tab })
  })

  /** The control a reading pose names, by what the page knows of it and never by a selector. */
  type PoseFocus = NonNullable<PresentationReadingPose['focus']>
  /** Finds the page's controls that carry a value in one `data-` attribute, in the page's order; called by {@link locatorByMark} and {@link markedControl}. @example controlsMarked('data-action', 'source').length // => 3 */
  const controlsMarked = (attribute: string, value: string): HTMLElement[] =>
    Array.from(document.querySelectorAll<HTMLElement>(`[${attribute}]`)).filter(
      (control) => control.getAttribute(attribute) === value,
    )
  /** Names the article's list a control is an item of: the source-linked flow or the observed moments, which are drawn again as they change. @example itemListOf(control) // => 'moments' */
  const itemListOf = (control: HTMLElement): 'flow' | 'moments' | undefined => {
    const list = control.parentElement?.id
    return control.dataset.item && (list === 'flow' || list === 'moments')
      ? list
      : undefined
  }
  /** Names a control by an element id a pose may carry: its own, or for a summary its disclosure's; called by {@link focusLocator}. @example locatorById(element('playback-toggle')) // => { kind: 'id', id: 'playback-toggle' } */
  const locatorById = (target: HTMLElement): PoseFocus | undefined => {
    const id = options.focusIds.find((id) => id === target.id)
    if (id) return { kind: 'id', id }
    const detail = options.readingDetails.find(
      (id) => id === target.parentElement?.id,
    )
    return target.tagName === 'SUMMARY' && detail
      ? { kind: 'summary', id: detail }
      : undefined
  }
  /** Names a control by what its press does or shows; called by {@link focusLocator} for a control without a known id. @example locatorByMark(button('source')!) // => { kind: 'action', action: 'source', index: 0 } */
  const locatorByMark = (target: HTMLElement): PoseFocus | undefined => {
    const { dataset } = target
    const action = options.focusActions.find(
      (action) => action === dataset.action,
    )
    if (action)
      return {
        kind: 'action',
        action,
        index: controlsMarked('data-action', action).indexOf(target),
      }
    if (
      dataset.presentation === 'restore' ||
      dataset.presentation === 'save-preference'
    )
      return { kind: 'presentation', action: dataset.presentation }
    if (dataset.playback === 'start') return { kind: 'playback-start' }
    if (dataset.summaryStep)
      return { kind: 'summary-step', id: dataset.summaryStep }
    return itemLocator(target)
  }
  /** Names an item of the article's lists by its article and observation; called by {@link locatorByMark}. @example itemLocator(control) // => { kind: 'item', region: 'moments', itemId: 'repository/theme', observationId: 'obs-1' } */
  const itemLocator = (target: HTMLElement): PoseFocus | undefined => {
    const region = itemListOf(target),
      { item: itemId, observation: observationId } = target.dataset
    return region && itemId
      ? { kind: 'item', region, itemId, observationId }
      : undefined
  }
  /** Names only known controls for panel replacement; captures no HTML or executable selector. @example focusLocator(keyboardControl()) */
  const focusLocator = (
    target: HTMLElement | undefined,
  ): PoseFocus | undefined =>
    target && (locatorById(target) ?? locatorByMark(target))
  /** Finds the control a pose names by what its press does or shows; called by {@link resolveFocus}, and reads what {@link locatorByMark} wrote. @example markedControl({ kind: 'playback-start' }) */
  const markedControl = (
    focus: Exclude<PoseFocus, { kind: 'id' | 'summary' | 'values' }>,
  ): HTMLElement | undefined => {
    switch (focus.kind) {
      case 'action':
        return controlsMarked('data-action', focus.action)[focus.index]
      case 'presentation':
        return controlsMarked('data-presentation', focus.action)[0]
      case 'playback-start':
        return controlsMarked('data-playback', 'start')[0]
      case 'summary-step':
        return controlsMarked('data-summary-step', focus.id)[0]
      case 'item':
        return controlsMarked('data-item', focus.itemId).find(
          (control) =>
            itemListOf(control) === focus.region &&
            control.dataset.observation === focus.observationId,
        )
    }
  }
  /** Resolves semantic reading controls after model rendering, without interpolating captured selectors. @example resolveFocus(pose.focus) */
  const resolveFocus = (
    focus: PresentationReadingPose['focus'],
  ): HTMLElement | null | undefined => {
    if (!focus) return undefined
    switch (focus.kind) {
      case 'id':
        return document.getElementById(
          focus.id === 'presentation-mode' ? 'interpretations' : focus.id,
        )
      case 'summary':
        return document.getElementById(focus.id)?.querySelector('summary')
      // Old reading poses retain a useful focus destination after the duplicate value surface is removed.
      case 'values':
        return element('interpretations')
      default:
        return markedControl(focus)
    }
  }
  /** The facts by which a pose request names the reading place it was made for. */
  const readingPlaceFields = [
    'revision',
    'itemId',
    'sourceHash',
    'studyId',
    'observationId',
    'contentTab',
  ] as const
  /** Gives the reading place a Study message shows, in the words of a pose request; read by {@link matchesPose}. @example readingPlaceOf(message).itemId // => 'repository/theme' */
  const readingPlaceOf = (
    message: StudyViewMessage,
  ): Pick<PresentationPoseCapture, (typeof readingPlaceFields)[number]> => ({
    revision: message.revision,
    itemId: message.model.selection.itemId,
    sourceHash: message.model.source.hash,
    studyId: message.model.selection.studyId,
    observationId: message.model.observation?.id,
    contentTab: contentTabOf(message),
  })
  /** Says whether the host is still making the change of presentation a pose was asked for; read by {@link matchesPose} and as each Study message arrives. @example isAskedPresentation(message.presentation, request) // => false once the change is over */
  const isAskedPresentation = (
    shown: PresentationState | undefined,
    request: PresentationPoseCapture | PresentationPoseRestore,
  ): boolean =>
    shown?.state === 'applying' &&
    shown.presentationId === request.presentationId &&
    shown.presentationControlRevision === request.expectedRevision
  /** Binds capture/restore to the currently rendered learning item and admitted mode operation. @example matchesPose(request) */
  const matchesPose = (
    request: PresentationPoseCapture | PresentationPoseRestore,
  ): boolean => {
    if (!current || !isAskedPresentation(current.presentation, request))
      return false
    const shown = readingPlaceOf(current)
    return readingPlaceFields.every((field) => shown[field] === request[field])
  }
  /** Measures where the learner reads: the first anchor of the page that is still in view, how far it is scrolled away, or how far below the top it stands; called by {@link capturePose}. @example measureReadingAnchor() // => { anchorId: 'overview', fraction: 0.25, leadingOffsetPx: 0 } */
  const measureReadingAnchor = (): Pick<
    PresentationReadingPose,
    'anchorId' | 'fraction' | 'leadingOffsetPx'
  > => {
    const anchorId = options.readingAnchors.find(
      (id) =>
        element(id).offsetHeight > 0 &&
        element(id).getBoundingClientRect().bottom > 0,
    )
    if (!anchorId) return { anchorId, fraction: 0, leadingOffsetPx: 0 }
    const anchor = element(anchorId),
      { top } = anchor.getBoundingClientRect()
    return {
      anchorId,
      fraction: Math.max(0, -top) / anchor.offsetHeight,
      leadingOffsetPx: Math.max(0, top),
    }
  }
  /** Captures bounded reading data for the host only after its exact model is displayed. @example capturePose(request) */
  const capturePose = (request: PresentationPoseCapture): void => {
    if (!installFocus || !matchesPose(request)) return
    // While the learner is away the keyboard's place is the control the pane was left at: the active element is the page body then.
    const focus = focusLocator(keyboardControl())
    // A focused control the pose cannot name ends the capture; a control the learner left that it cannot name is only not carried over.
    if (focusedControl() && !focus) {
      reportPoseInvalidated(request.captureId)
      return
    }
    const pose: PresentationReadingPose = {
      ...measureReadingAnchor(),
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
   * Gives the control a pose names the keyboard; called by {@link placePose} once the pose's page is rendered.
   * Restoring reading context never focuses a different native pane: a document that does not have the focus (the pane's document was replaced while the learner was away) keeps the control as the one the learner left ({@link holdAsLeft}), so the learner's return to the pane gives it the keyboard under the pane's rules for a left control.
   * @param target - The control the pose names, if it names one.
   * @returns `false` only when the document has the focus and the control did not take it; `true` otherwise, also for a pose that names no control.
   * @example if (!placePoseFocus(resolveFocus(pose.focus))) reject()
   */
  const placePoseFocus = (target: HTMLElement | null | undefined): boolean => {
    if (!target) return true
    if (!document.hasFocus()) {
      holdAsLeft(target)
      return true
    }
    target.focus({ preventScroll: true })
    return document.activeElement === target
  }
  /** Says whether the learner did nothing in this document since a pose was captured in it. A fresh renderer may adopt one host-owned pose only before any learner input in that document. Read by {@link restorePose}. @example mayRestorePose(message) // => false after a key press */
  const mayRestorePose = (message: PresentationPoseRestore): boolean =>
    poseTransaction
      ? poseTransaction.request.captureId === message.captureId &&
        isPoseUntouched(poseTransaction)
      : inputRevision === 0
  /** Says whether no input of the learner came since a pose transaction began; read before the pose is restored and again in the frame that places it. @example isPoseUntouched(poseTransaction) */
  const isPoseUntouched = ({
    invalidated,
    inputRevision: capturedRevision,
  }: NonNullable<typeof poseTransaction>): boolean =>
    !invalidated && capturedRevision === inputRevision
  /** Marks the links the learner has opened, which the page's state keeps; called for every Study message and as a pose is restored. @example markVisitedLinks() */
  const markVisitedLinks = (): void => {
    for (const link of Array.from(
      document.querySelectorAll<HTMLButtonElement>('.link[data-action]'),
    ))
      link.classList.toggle('visited', visited.has(link.dataset.action ?? ''))
  }
  /** Opens the disclosures a pose had open and marks the links it had visited, before the page is laid out for its place; called by {@link restorePose}. @example showPoseDisclosures(message.pose) */
  const showPoseDisclosures = (pose: PresentationReadingPose): void => {
    for (const id of options.readingDetails) {
      const details = element(id)
      if (details instanceof HTMLDetailsElement)
        details.open = pose.expanded.includes(id)
    }
    visited.clear()
    for (const action of pose.visited) visited.add(action)
    api.setState({ visited: [...visited] })
    markVisitedLinks()
  }
  /**
   * Gives the scroll position that brings a pose's reading place back; called by {@link placePose}.
   * @param pose - The pose.
   * @param anchor - Its anchor in this page, if it names one.
   * @returns The top for a pose taken there, the anchor's place as it was read, or the pose's own position without an anchor.
   * @example poseScrollTop(pose, element('overview')) // => 640
   */
  const poseScrollTop = (
    pose: PresentationReadingPose,
    anchor: HTMLElement | null,
  ): number =>
    pose.scrollY === 0 || !anchor
      ? pose.scrollY
      : window.scrollY +
        anchor.getBoundingClientRect().top +
        pose.fraction * anchor.offsetHeight -
        pose.leadingOffsetPx
  /** Puts the keyboard and the reading place where a pose had them; called by {@link restorePose} in the frame after the page was laid out. @returns `false` when the page has no longer the control or the anchor the pose names, or the control does not take the focus. @example placePose(message.pose) // => true */
  const placePose = (pose: PresentationReadingPose): boolean => {
    const target = resolveFocus(pose.focus),
      anchor = pose.anchorId ? document.getElementById(pose.anchorId) : null
    if (pose.focus && !target) return false
    // A hidden anchor has no height to read a place from.
    if (pose.anchorId && !anchor?.offsetHeight) return false
    if (!placePoseFocus(target)) return false
    window.scrollTo({ top: poseScrollTop(pose, anchor), behavior: 'instant' })
    return true
  }
  /** Restores a same-item pose once after replacement/layout; later learner input invalidates the queued animation frame. @example restorePose(message) */
  const restorePose = (message: PresentationPoseRestore): void => {
    if (!installFocus || !matchesPose(message)) return
    const { captureId } = message
    if (
      poseTransaction?.restoring &&
      poseTransaction.request.captureId === captureId
    )
      return
    if (!mayRestorePose(message)) {
      reportPoseInvalidated(captureId)
      return
    }
    poseTransaction ??= {
      request: { ...message, type: 'capture-presentation-pose' },
      inputRevision,
      invalidated: false,
      restoring: false,
    }
    poseTransaction.restoring = true
    const transaction = poseTransaction
    showPoseDisclosures(message.pose)
    requestAnimationFrame(() => {
      const isPlaced =
        matchesPose(message) &&
        transaction === poseTransaction &&
        isPoseUntouched(transaction) &&
        placePose(message.pose)
      if (isPlaced)
        api.postMessage({ type: 'presentation-pose-restored', captureId })
      else reportPoseInvalidated(captureId)
    })
  }
  type SavedStudyEntry = StudyViewMessage['studies'][number]
  type StudyRemoval = StudyViewMessage['studyRemoval']
  type RemovalTarget = { studyId: StudyId; profile?: NodeHistoryProfile }
  /** Discriminated selection target so duplicate `studyId` values across browser studies and non-browser profiles stay distinct across re-renders. */
  type ChoiceTarget =
    | { kind: 'browser'; studyId: StudyId }
    | { kind: 'node'; studyId: StudyId; profile: NodeHistoryProfile }
  /** The history profiles whose replays Saved studies lists beside the browser studies. */
  const nodeProfiles: readonly NodeHistoryProfile[] = [
    'node-test',
    'node-server',
    'chrome-extension',
    'node-script',
    'rust-test',
    'rust-bin',
    'swift-test',
    'bash-script',
    'php-test',
  ]
  /** Narrows a string to a non-browser history profile, or `undefined` for browser profiles. */
  const toNodeProfile = (
    value: string | undefined,
  ): NodeHistoryProfile | undefined =>
    nodeProfiles.find((profile) => profile === value)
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
        studyId: StudyId
        profile?: NodeHistoryProfile
        targetKind?: RemovedStudyKind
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
  /** Says whether a newer Codebook saved an entry, a study or a replay, which is then kept as it is. @example isSavedByNewer(entry) // => false for an entry of this version */
  const isSavedByNewer = (entry: SavedStudyEntry | undefined): boolean =>
    entry?.format === 'newer' || entry?.isFromNewerCodebook === true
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
  const chooseSavedStudy = (studyId: StudyId): void => {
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
      readonly { studyId: StudyId; status: string }[] | undefined
    > = {
      'node-test': message.nodeHistoryCatalog,
      'node-server': message.nodeServerHistoryCatalog,
      'chrome-extension': message.nodeExtensionHistoryCatalog,
      'node-script': message.nodeScriptHistoryCatalog,
      'rust-test': message.nodeRustTestHistoryCatalog,
      'rust-bin': message.nodeRustBinHistoryCatalog,
      'swift-test': message.nodeSwiftTestHistoryCatalog,
      'bash-script': message.nodeBashScriptHistoryCatalog,
      'php-test': message.nodePhpTestHistoryCatalog,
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
      [isSavedByNewer(chosen), sentences.newerFormat],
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
    return isSavedByNewer(chosen) ? 'study-newer' : 'study-unopenable'
  }
  /** Names which wording of the notes this window gets: the one that ends with the removal by hand in a window without a Trash, else the one that ends with the deletion. Read by {@link showStudyNote}. @example studyNoteWording(message) // => 'withoutTrash' in a WSL remote window */
  const studyNoteWording = (
    message: StudyViewMessage,
  ): keyof typeof options.studyNotes.unopenable =>
    message.removalWithoutTrash ? 'withoutTrash' : 'withTrash'
  /** Offers Repair saved study beside the repair note; when the button leaves while it holds the keyboard focus (the repair succeeded), the focus returns to the Saved studies list instead of falling to the document body. Called by {@link showStudyNote}. @example offerStudyRepair(false) */
  const offerStudyRepair = (isOffered: boolean): void => {
    const repair = element('repair-study'),
      heldFocus = keyboardControl() === repair
    repair.hidden = !isOffered
    if (heldFocus && !isOffered) moveFocusOf(repair, () => element('studies'))
  }
  /**
   * Shows the one note of the chosen entry, describes the list and the delete button by it, and offers Repair saved study beside the repair note.
   * The notes of an entry that cannot be opened and of one that can be repaired end with what the learner can still do, which a window without a Trash words differently: nothing can be deleted there, so they name the removal by hand.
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
    offerStudyRepair(shownNote === 'study-repairable')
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
   * Follows this pane's own delete request while the host confirms or carries out a removal, by the number the host echoes; called by {@link renderStudyRemoval}.
   * A removal under that number has started the request, and one under another number means the host did not take it (it takes one removal at a time and never answers the second).
   * @param removal - The removal in progress.
   * @example startRemovalRequest(message.studyRemoval)
   */
  const startRemovalRequest = (removal: StudyRemoval): void => {
    const asked = removalRequest
    removalRequest =
      asked && removal?.request === asked.request
        ? { ...asked, started: true }
        : undefined
  }
  /**
   * Answers this pane's own delete request when no removal is in progress, so that only the pane the learner used moves focus, once: the request is answered when the host's removal carries its number, or when Cancel clears the field after it started; called by {@link renderStudyRemoval}.
   * A refusal that was shown before, also one with the same words, carries another number and answers nothing.
   * @param removal - The removal the host reports, which has ended.
   * @example answerRemovalRequest(message.studyRemoval)
   */
  const answerRemovalRequest = (removal: StudyRemoval): void => {
    const asked = removalRequest
    if (!asked) return
    const isOwn = removal?.request === asked.request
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
    if (inProgress) startRemovalRequest(message.studyRemoval)
    else answerRemovalRequest(message.studyRemoval)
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
   * Finds the control that takes the focus of a control that left, such as a Show Variables button: the first preferred one that is shown and enabled (Play can be disabled at a recording's end or on a history's last event), else the first such control of the section. A preferred disclosure summary counts too (a test replay's collapsed event list, whose selected event is not shown).
   * What the learner has before them comes first: a focus above the pane would scroll the page at the next Tab, and nobody sees one behind the transport.
   * @param owed - The button that left, the preferred selectors and the section.
   * @returns The control, or nothing when the section shows no enabled control.
   * @example usableTransportControl(transportFocusOwed)?.id // => 'playback-toggle'
   */
  const usableTransportControl = (
    owed: NonNullable<typeof transportFocusOwed>,
  ): HTMLElement | undefined => {
    const preferred = owed.preferred
      .map((selector) => document.querySelector(selector))
      .filter((control) => control instanceof HTMLElement)
    return [
      ...preferred.filter(isWholeInReadingView),
      ...preferred,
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
  }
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
   * - In the Study pane: the selected content tab while it is shown; in a replay's Learning summary, the moment block's step heading, the list of all steps, the summary's title heading or the line at the top of the step's place (DS-E), the first of them that is whole in view ({@link usableTransportControl})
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
    // A hidden tab cannot take the focus, which would then rest on the document body; during a replay the tabs stand behind More, away from what the learner reads.
    if (tab?.checkVisibility() && document.body.dataset.replay !== 'true')
      return tab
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
  /** The browser recording a Study message shows. */
  type BrowserReplay = NonNullable<StudyViewMessage['recording']>
  /** Says whether the replay on the screen waits for the learner's press on Open Replay and does not load meanwhile; a chat's open that waits before its load leaves the replay that stands as it is. @example isPressAwaited(recording) // => false while another recording stands */
  const isPressAwaited = (recording: BrowserReplay): boolean =>
    recording.waitsForPress !== undefined && recording.waitingOpen === undefined
  /** Says whether a browser replay left the moment it showed and has not shown the requested one yet. @example isMomentPending(recording) // => true while a seek loads its frame and stop */
  const isMomentPending = (recording: BrowserReplay): boolean =>
    recording.cleared &&
    recording.readiness === 'loading' &&
    !isPressAwaited(recording)
  /** Says whether the transport's status describes a shown moment, which is when it carries the covered label: not while the replay failed, nor while a requested moment is pending. Read by {@link coveredAnnouncement}. @example showsMomentStatus(recording) // => false for a failed replay */
  const showsMomentStatus = (
    recording: NonNullable<StudyViewMessage['recording']>,
  ): boolean => recording.readiness !== 'failed' && !isMomentPending(recording)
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
      : `Layout not confirmed. Restore it or focus a pane ${document.body.dataset.replay === 'true' ? `under ${options.replayMore}` : 'below'}.`)
  /**
   * Hides the Repository article's tabs, observation, current-source block and flow while a test replay is selected, so its own section is the first thing under the controls and no source warning that is not about the replay is shown (D32, F390); called by {@link renderLoadingLine} after it set the article block's visibility.
   * @param message - The current Study message; a test replay is selected when it carries its index.
   * @example hideArticleForTestReplay(message) // the "Current source unavailable" lines are hidden
   */
  const hideArticleForTestReplay = (message: StudyViewMessage): void => {
    const replay = Boolean(message.nodeHistory)
    element('content-tabs').hidden = replay
    element('source-flow').hidden = replay
    // The article's source links and its own understanding check describe the article, not the replay, whose check stands in its summary (Cycle 0051, DS-B).
    element('article-source').hidden = replay
    // The warning about that source stands outside its section during a replay.
    element('source-drift').hidden = replay
    // The loading line and the selected block were just set from the article's own state; a shown test replay only hides them.
    if (!replay) return
    element('loading').hidden = true
    element('selected').hidden = true
  }
  /**
   * Hides what belongs to an article while no study is open: its observation line, its source links, its understanding check and its flow.
   * Why: a chat that starts a test, script or server run opens this pane without an article, and "Current source unavailable" in red then blamed a source nobody had chosen (Cycle 0192 native check). Called by {@link renderStudy} after the article's texts were set and after {@link hideArticleForTestReplay}, which shows the last two again for the next study.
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
    element('article-source').hidden = true
    element('source-drift').hidden = true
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
   * Splits a name or label into the pieces a sequence diagram may break between: a run of letters without a space is one piece, and every Japanese, Chinese or Korean character or full-width form is a piece of its own (such text has no spaces), with a closing mark such as `、` or `。` kept on the character before it; called by {@link wrapSequenceText} and {@link sequenceNameNeedPx}.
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
   * Measures text in the diagram's font, so a Japanese, Chinese or upper-case label is sized as it is drawn (F293); called by {@link wrapSequenceText}, {@link sequenceNameNeedPx} and {@link placeSteps}.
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
      // Measured bold, as the label of the selected step is drawn, so that no mark makes a text wider than its place.
      if (sequenceMeasure)
        sequenceMeasure.font = `600 ${options.sequence.fontSizePx}px ${getComputedStyle(document.body).fontFamily}`
    }
    return sequenceMeasure
  }
  /**
   * Breaks a name or label into lines no wider than `maxPx` between words, and between the characters of text without spaces (Japanese, Chinese), so a sequence diagram never ends a label with an ellipsis (F206, F293); called by {@link placeParticipants} and {@link placeSteps}.
   * A word that is wider than the place itself, as in a narrow pane, is broken between its parts ({@link breakWideWord}).
   * @param value - The text to break.
   * @param maxPx - The most pixels a line holds.
   * @returns The lines, one empty line for empty text.
   * @example wrapSequenceText('fetch filtered orders', 80) // => ['fetch', 'filtered', 'orders']
   */
  const wrapSequenceText = (value: string, maxPx: number): string[] => {
    const fits = (text: string): boolean => sequenceTextWidthPx(text) <= maxPx
    const lines: string[] = []
    const pieces = sequencePieces(value).flatMap((piece) =>
      breakWord(piece.text, fits).map((text, index) => ({
        text,
        spaceBefore: index === 0 && piece.spaceBefore,
      })),
    )
    for (const { text, spaceBefore } of pieces) {
      const last = lines.length - 1,
        joined = `${lines[last] ?? ''}${spaceBefore ? ' ' : ''}${text}`
      if (last >= 0 && fits(joined)) lines[last] = joined
      else lines.push(text)
    }
    return lines.length ? lines : ['']
  }
  /**
   * Writes the lines of a sequence name or label into an SVG text element; called by {@link sequenceDrawing}.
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
      span.setAttribute('dy', String(index ? options.sequence.lineHeightPx : 0))
      span.textContent = value
      text.append(span)
    })
  }
  /** What a sequence diagram is drawn from: the participants and steps of an explanation, of either replay family. */
  type SequenceContent = {
    title: string
    participants: readonly { id: string; label: string }[]
    steps: readonly SequenceStep[]
  }
  /** One step of a {@link SequenceContent}, with the words its title in the list of steps and the selected step's place show. */
  type SequenceStep = {
    id: string
    from: string
    to: string
    label: string
    explanation: string
    evidence: string
    /** The words of the application's page, at a step that comes to another one: `on /orders`. */
    newPage?: string
  }
  /** Gives the width a participant's name asks for: its longest word whole, and half of the name, so that a Japanese name, whose words are single characters, stands on two lines; read by {@link placeParticipants}. @example sequenceNameNeedPx('Invoice form') // => 49, the width of `Invoice` and the gap to the next name */
  const sequenceNameNeedPx = (label: string): number => {
    const wordsPx = sequencePieces(label).map(({ text }) =>
      sequenceTextWidthPx(text),
    )
    const widestPx = Math.max(sequenceTextWidthPx(label) / 2, ...wordsPx)
    return Math.max(
      options.sequence.minNamePx,
      Math.ceil(widestPx + options.sequence.columnGapPx),
    )
  }
  /**
   * Places the participants of a sequence diagram side by side in the width it has ({@link sequenceColumns}); called by {@link sequenceDrawing}.
   * @param participants - The explanation's participants, in order.
   * @param paneWidthPx - The width of the diagram's region.
   * @returns Each participant's lifeline and the lines of its name, and the width of them all.
   * @example placeParticipants(content.participants, 206).placed[0] // => { id: 'form', xPx: 25, halfPx: 25, lines: ['Invoice', 'form'] }
   */
  const placeParticipants = (
    participants: SequenceContent['participants'],
    paneWidthPx: number,
  ) => {
    const columns = columnsOf(
      participants.map(({ label }) => sequenceNameNeedPx(label)),
      paneWidthPx,
      options.sequence.columns,
    )
    let widthPx = 0
    const placed = participants.map(({ id, label }, index) => {
      const columnPx = columns[index] ?? 0
      widthPx += columnPx
      return {
        id,
        xPx: widthPx - columnPx / 2,
        halfPx: columnPx / 2,
        lines: wrapSequenceText(label, columnPx - options.sequence.columnGapPx),
      }
    })
    return { placed, widthPx }
  }
  /** The participants of a drawing in their places. */
  type PlacedParticipants = ReturnType<typeof placeParticipants>
  /**
   * Places the steps of a sequence diagram under each other: each label, with the page the step comes to under it, over its own arrow (over the lifeline for a step that loops on one participant), as wide as the arrow or as a short sentence, and inside the drawing; called by {@link sequenceDrawing}.
   * @param steps - The explanation's steps, in order.
   * @param participants - The participants in their places.
   * @param topPx - Where the lifelines begin.
   * @returns Each step's arrow and label, and where the last one ends.
   * @example placeSteps(content.steps, participants, 34).rows[0] // => { id: 'submit', lines: ['1. Submit'], x1: 25, x2: 77, arrowYpx: 64, labelXpx: 51, … }
   */
  const placeSteps = (
    steps: readonly SequenceStep[],
    { placed, widthPx }: PlacedParticipants,
    topPx: number,
  ) => {
    const layout = options.sequence
    const lifelineOf = (id: string) =>
      placed.find((participant) => participant.id === id) ?? {
        xPx: 0,
        halfPx: 0,
      }
    let bottomPx = topPx
    const rows = steps.map((step, index) => {
      const from = lifelineOf(step.from),
        to = lifelineOf(step.to)
      const room = Math.max(
        Math.abs(to.xPx - from.xPx),
        Math.min(widthPx, layout.labelWidthPx),
      )
      const lines = wrapSequenceText(
        `${index + 1}. ${step.label}`,
        room - layout.columnGapPx,
      )
      const pageLines =
        step.newPage === undefined
          ? []
          : wrapSequenceText(step.newPage, room - layout.columnGapPx)
      const allLines = [...lines, ...pageLines]
      const halfLabelPx = Math.max(...allLines.map(sequenceTextWidthPx)) / 2 + 1
      const arrowYpx =
        bottomPx + allLines.length * layout.lineHeightPx + layout.rowGapPx
      bottomPx = arrowYpx + (from === to ? layout.loopHeightPx : 0)
      return {
        id: step.id,
        evidence: step.evidence,
        lines,
        pageLines,
        x1: from.xPx,
        x2: to.xPx,
        loopPx: Math.min(layout.loopWidthPx, from.halfPx - 2),
        arrowYpx,
        labelXpx: Math.min(
          Math.max((from.xPx + to.xPx) / 2, halfLabelPx),
          widthPx - halfLabelPx,
        ),
      }
    })
    return { rows, bottomPx }
  }
  /** Gives the path of a step's arrow: to the other participant's lifeline, or a loop back to the same one; called by {@link sequenceDrawing}. @example sequenceArrow(row) // => 'M 80 64 H 240 m -7 -5 l 7 5 l -7 5' */
  const sequenceArrow = ({
    x1,
    x2,
    arrowYpx,
    loopPx,
  }: ReturnType<typeof placeSteps>['rows'][number]): string => {
    const {
      arrowWidthPx: headPx,
      arrowHeightPx: sidePx,
      loopHeightPx,
    } = options.sequence
    if (x1 === x2)
      return `M ${x1} ${arrowYpx} h ${loopPx} v ${loopHeightPx} h ${-loopPx} m ${headPx} ${-sidePx} l ${-headPx} ${sidePx} l ${headPx} ${sidePx}`
    const back = x2 > x1 ? -headPx : headPx
    return `M ${x1} ${arrowYpx} H ${x2} m ${back} ${-sidePx} l ${-back} ${sidePx} l ${back} ${sidePx}`
  }
  /** Makes an element of a drawing with its attributes; called by {@link sequenceDrawing}. @example drawingPart('line', { x1: 80, x2: 80, y1: 34, y2: 200 }) */
  const drawingPart = <Name extends keyof SVGElementTagNameMap>(
    name: Name,
    attributes: Record<string, string | number>,
  ): SVGElementTagNameMap[Name] => {
    const part = document.createElementNS('http://www.w3.org/2000/svg', name)
    for (const [attribute, value] of Object.entries(attributes))
      part.setAttribute(attribute, String(value))
    return part
  }
  /**
   * Draws a saved learning sequence for one width, a browser replay's and a test replay's alike (Design 5): the participants' lifelines and one numbered arrow per step, each arrow and label named by its step (Cycle 0052 task 19). Participant names and labels are text nodes; agent-authored markup never becomes executable content.
   * Called by {@link fitSequence}, again when the pane's width changes.
   * @param content - The explanation's participants and steps.
   * @param paneWidthPx - The width of the diagram's region.
   * @returns The drawing, no wider than that width unless it has to scroll ({@link sequenceColumns}).
   * @example region.replaceChildren(sequenceDrawing(learning.content, region.clientWidth))
   */
  const sequenceDrawing = (
    content: SequenceContent,
    paneWidthPx: number,
  ): SVGSVGElement => {
    const layout = options.sequence
    const participants = placeParticipants(content.participants, paneWidthPx)
    const { placed, widthPx } = participants
    const nameLineCount = Math.max(
      1,
      ...placed.map(({ lines }) => lines.length),
    )
    const lifelineYpx =
      layout.nameYpx +
      (nameLineCount - 1) * layout.lineHeightPx +
      layout.nameGapPx
    const { rows, bottomPx } = placeSteps(
      content.steps,
      participants,
      lifelineYpx,
    )
    const heightPx = bottomPx + layout.bottomGapPx
    const drawing = drawingPart('svg', {
      viewBox: `0 0 ${widthPx} ${heightPx}`,
      width: widthPx,
      height: heightPx,
      role: 'img',
      'aria-label': `Sequence for ${content.title}. Numbered interactions are described below.`,
    })
    // On top of the steps, which pass below the names while the region is scrolled ({@link keepNamesInView}).
    const names = drawingPart('g', { class: 'sequence-names' })
    names.append(drawingPart('rect', { width: widthPx, height: lifelineYpx }))
    for (const { xPx, lines } of placed) {
      const name = drawingPart('text', {
        x: xPx,
        y: layout.nameYpx,
        'text-anchor': 'middle',
      })
      writeSequenceLines(name, xPx, lines, true)
      names.append(name)
      drawing.append(
        drawingPart('line', {
          x1: xPx,
          x2: xPx,
          y1: lifelineYpx,
          y2: heightPx,
          class: 'sequence-lifeline',
        }),
      )
    }
    for (const row of rows) {
      /** The place of the first of the lines that stand right over the arrow. */
      const lineYpx = (lineCount: number): number =>
        row.arrowYpx -
        layout.numberGapPx -
        (lineCount - 1) * layout.lineHeightPx
      const arrow = drawingPart('path', {
          d: sequenceArrow(row),
          class: `sequence-arrow ${row.evidence}`,
          'data-step': row.id,
        }),
        label = drawingPart('text', {
          x: row.labelXpx,
          y: lineYpx(row.lines.length + row.pageLines.length),
          'text-anchor': 'middle',
          'data-step': row.id,
        })
      writeSequenceLines(label, row.labelXpx, row.lines, false)
      drawing.append(arrow, label)
      if (row.pageLines.length === 0) continue
      // Named by no step, so the mark of the selected step stays on the label.
      const page = drawingPart('text', {
        x: row.labelXpx,
        y: lineYpx(row.pageLines.length),
        'text-anchor': 'middle',
        class: 'sequence-page',
      })
      writeSequenceLines(page, row.labelXpx, row.pageLines, false)
      drawing.append(page)
    }
    drawing.append(names)
    return drawing
  }
  /** Moves the participants' names down with the region's scroll, so a reader of a long path still sees whose lifeline an arrow leaves. Called as the region scrolls and by {@link drawAtWidth} for a new drawing. @example region.addEventListener('scroll', () => keepNamesInView(region)) */
  const keepNamesInView = (region: Element): void =>
    region
      .querySelector('.sequence-names')
      ?.setAttribute('transform', `translate(0 ${region.scrollTop})`)
  /** The sequence diagrams that stand in the page, by the id of their place: what each shows, the width it was drawn for and the step it marks, so that another width can draw it again ({@link fitSequence}). */
  const drawnSequences = new Map<
    string,
    { content: SequenceContent; widthPx: number; markedStepId?: string }
  >()
  /**
   * Shows an explanation's sequence diagram, drawn again only when the explanation changes; called by {@link drawBrowserLearning} and {@link renderTestReplayLearning}.
   * @param placeId - The element id of the diagram's place.
   * @param content - The explanation, or nothing to take the diagram away.
   * @example showSequence('learning-sequence', learning.content)
   */
  const showSequence = (
    placeId: string,
    content: SequenceContent | undefined,
  ): void => {
    replace(placeId, content, () => {
      drawnSequences.delete(placeId)
      if (!content) return []
      drawnSequences.set(placeId, { content, widthPx: 0 })
      const region = document.createElement('div')
      region.className = 'sequence-diagram'
      region.addEventListener('scroll', () => keepNamesInView(region))
      return [region]
    })
    fitSequence(placeId)
  }
  /** Draws a sequence diagram for the width its region has now, and says whether it was drawn; a region that is not shown has no width and keeps its drawing. Called by {@link fitSequence}. @example drawAtWidth(region, drawn) // => false while the width is the same */
  const drawAtWidth = (
    region: Element,
    drawn: { content: SequenceContent; widthPx: number },
  ): boolean => {
    const widthPx =
      region.clientWidth || drawn.widthPx || options.sequence.unmeasuredWidthPx
    if (widthPx === drawn.widthPx) return false
    drawn.widthPx = widthPx
    region.replaceChildren(sequenceDrawing(drawn.content, widthPx))
    keepNamesInView(region)
    return true
  }
  /**
   * Lays a sequence diagram out again when its region is no longer as wide as the width it was drawn for, and marks its selected step again. The region stays, and with it the keyboard's focus and the place it was scrolled to. Called as the diagram is shown, once the content is shown and when the pane's width changes ({@link fitToWidth}).
   * @param placeId - The element id of the diagram's place.
   * @example fitSequence('node-learning-sequence')
   */
  const fitSequence = (placeId: string): void => {
    const drawn = drawnSequences.get(placeId),
      region = element(placeId).firstElementChild
    if (!drawn || !region || !drawAtWidth(region, drawn)) return
    // A drawing taller than its region gets a scroll bar, which takes some of the width it was drawn for.
    drawAtWidth(region, drawn)
    markSequence(placeId, drawn.markedStepId)
  }
  /**
   * Marks the selected step on a sequence diagram by setting `aria-current="step"` and a class on its existing arrow and label, never by drawing again, so a move keeps the diagram's scroll position and the focus (DS-B, Eng); a pending moment or one with no step marks none. Called for every Study message, and by {@link fitSequence} for a new drawing.
   * @param placeId - The element id of the diagram's place.
   * @param stepId - The selected step, if any.
   * @example markSequence('learning-sequence', 'submit')
   */
  const markSequence = (
    placeId: string,
    stepId: LearningStepId | undefined,
  ): void => {
    const drawn = drawnSequences.get(placeId)
    if (!drawn) return
    drawn.markedStepId = stepId
    for (const node of Array.from(
      element(placeId).querySelectorAll<SVGElement>('[data-step]'),
    )) {
      const isSelected = stepId !== undefined && node.dataset.step === stepId
      node.classList.toggle('current-step', isSelected)
      if (isSelected) node.setAttribute('aria-current', 'step')
      else node.removeAttribute('aria-current')
    }
  }
  /** Builds the evidence word of a step, which its outline repeats; called by {@link stepRow}. @example evidenceWord('source-derived') */
  const evidenceWord = (evidence: string): HTMLElement => {
    const word = document.createElement('small')
    word.className = 'step-evidence'
    word.dataset.evidence = evidence
    word.textContent = evidence
    return word
  }
  /**
   * Builds the row of a step in the list of all steps: its number, label, evidence word and the page it comes to as one control, which selects the step's moment. A step without a recorded moment has none to select: its title opens the step's text in place instead, so no text is out of reach. Called for each step by {@link learningStepRow} and {@link testReplayStepRow}.
   * @param step - The step.
   * @param index - Its place in the explanation.
   * @param control - The button that selects the step's moment, or nothing for a step without one.
   * @param after - What follows the control, or the text of a step without one.
   * @example stepRow(step, 0, control, []) // => <li><button>1. Submit <small>observed</small></button></li>
   */
  const stepRow = (
    step: SequenceStep,
    index: number,
    control: HTMLButtonElement | undefined,
    after: Node[],
  ): HTMLLIElement => {
    const row = document.createElement('li'),
      title = control ?? document.createElement('summary')
    title.classList.add('step-title')
    const name = document.createElement('span')
    name.textContent = `${index + 1}. ${step.label}`
    title.append(name, ' ', evidenceWord(step.evidence))
    if (step.newPage !== undefined) {
      const page = document.createElement('small')
      page.className = 'step-page'
      page.textContent = step.newPage
      title.append(' ', page)
    }
    if (control) {
      row.append(control, ...after)
      return row
    }
    const details = document.createElement('details'),
      words = document.createElement('p')
    words.className = 'step-text'
    words.textContent = step.explanation
    details.append(title, words, ...after)
    row.append(details)
    return row
  }
  /** Builds the note of a step that shares its recorded moment with another one, told while that moment is shown and another step is the selected one (DS21). Only such a step has it, and it keeps its line while it is not told, so the titles stand still. Called by {@link learningStepRow} and {@link testReplayStepRow}. @example sameMomentNote() */
  const sameMomentNote = (): HTMLSpanElement => {
    const note = document.createElement('span')
    note.className = 'same-moment'
    note.textContent = replayWords.sameMoment
    note.hidden = true
    return note
  }
  /** Puts the rows of the steps into a list; the numbers stand in the titles. Called by {@link drawBrowserLearning} and {@link drawTestReplaySteps}. @example stepList([row]) */
  const stepList = (rows: HTMLLIElement[]): HTMLOListElement => {
    const list = document.createElement('ol')
    list.className = 'step-list'
    list.append(...rows)
    return list
  }
  /** What was measured of the place of a selected step, by its element id: for which steps and width, the height of the tallest heading with its text, and the most the lines around them took. */
  const measuredStepPlaces = new Map<
    string,
    { key: string; tallestPx: number; aroundPx: number }
  >()
  /** Measures the tallest heading and text any of the steps has at the place's width, in a copy no reader sees; called by {@link reserveStepPlace}. @example tallestStepPx(place, learning.content.steps) // => 168 */
  const tallestStepPx = (
    place: Element,
    steps: readonly SequenceStep[],
  ): number => {
    const ruler = document.createElement('div')
    ruler.className = 'step-ruler'
    ruler.setAttribute('aria-hidden', 'true')
    const copies = steps.map(({ label, explanation }, index) => {
      const copy = document.createElement('div'),
        heading = document.createElement('h3'),
        words = document.createElement('p')
      heading.className = 'step-heading'
      heading.textContent = `${options.stepUnderstanding.stepHeading} ${index + 1} · ${label}`
      words.className = 'step-text'
      words.textContent = explanation
      copy.append(heading, words)
      return copy
    })
    ruler.append(...copies)
    place.append(ruler)
    const tallestPx = Math.max(...copies.map(shownStepWordsPx))
    ruler.remove()
    return tallestPx
  }
  /** Gives the height of the heading and text of a step inside an element, 0 while none is shown; read by {@link tallestStepPx} and {@link reserveStepPlace}. @example shownStepWordsPx(element('learning-step')) // => 96 */
  const shownStepWordsPx = (within: Element): number => {
    const heading = within.querySelector<HTMLElement>('.step-heading'),
      words = within.querySelector<HTMLElement>('.step-text')
    return heading?.offsetHeight
      ? heading.offsetHeight + (words?.offsetHeight ?? 0)
      : 0
  }
  /** Gives what was measured of a selected step's place, measured again for other steps or another width; called by {@link reserveStepPlace}. @example measuredStepPlace('learning-step-place', content, steps).tallestPx // => 168 */
  const measuredStepPlace = (
    placeId: string,
    content: Element,
    steps: readonly SequenceStep[],
  ) => {
    const key = JSON.stringify([
      content.clientWidth,
      steps.map(({ label, explanation }) => [label, explanation]),
    ])
    const known = measuredStepPlaces.get(placeId)
    if (known?.key === key) return known
    const measured = {
      key,
      tallestPx: tallestStepPx(content, steps),
      aroundPx: 0,
    }
    measuredStepPlaces.set(placeId, measured)
    return measured
  }
  /**
   * Keeps a place whose content changes with the moment as high as its highest content, so what stands below it does not move. Never more than half the pane is kept ({@link STUDY_UI_OPTIONS.emptyRoom}): a short text would stand over an empty screen. What is given back beyond that moves nothing the learner reads ({@link keepReadingPlace}). Called by {@link reserveStepPlace} and {@link keepRoom}.
   * @param place - The place, whose one child holds what changes.
   * @param highestPx - The height of its highest content.
   * @example reserveHeight(element('moment-room'), 2561) // the room keeps 360 px
   */
  const reserveHeight = (place: HTMLElement, highestPx: number): void => {
    const { maxPx, maxOfPane } = options.emptyRoom
    place.style.minHeight = `${Math.min(highestPx, maxPx, window.innerHeight * maxOfPane)}px`
  }
  /**
   * Keeps for the selected step the height its tallest step needs, so the titles below it stand still while the replay goes from step to step and through moments without one ({@link reserveHeight}). It begins with the first step that is shown; called by {@link fitToWidth}.
   * @param placeId - The element id of the place.
   * @param steps - The steps of the shown explanation, none without one.
   * @example reserveStepPlace('learning-step-place', learning.content.steps)
   */
  const reserveStepPlace = (
    placeId: string,
    steps: readonly SequenceStep[] = [],
  ): void => {
    const place = element(placeId),
      content = place.firstElementChild
    if (!steps.length) place.style.minHeight = ''
    // A place that is not shown has no width to measure for.
    if (!content?.clientWidth || !steps.length) return
    const measured = measuredStepPlace(placeId, content, steps),
      wordsPx = shownStepWordsPx(content)
    if (wordsPx)
      measured.aroundPx = Math.max(
        measured.aroundPx,
        content.getBoundingClientRect().height - wordsPx,
      )
    if (!measured.aroundPx) return
    reserveHeight(place, measured.aroundPx + measured.tallestPx)
  }
  /** The most height the parts of a moment took so far, by the element id of their room, with the width that was measured at. */
  const keptRooms = new Map<string, { widthPx: number; heightPx: number }>()
  /**
   * Keeps for the parts that come and go with a moment the most height they took in this replay, so what stands below them stays where it is while a moment loads, and when the next one says less ({@link reserveHeight}); called by {@link fitToWidth}. A disclosure the learner opened inside is not counted.
   * @param roomId - The element id of the room, whose one child holds the parts.
   * @example keepRoom('moment-room')
   */
  const keepRoom = (roomId: string): void => {
    const room = element(roomId),
      parts = room.firstElementChild
    if (!parts?.clientWidth || parts.querySelector('details[open]')) return
    const widthPx = parts.clientWidth,
      kept = keptRooms.get(roomId)
    const heightPx = Math.max(
      parts.getBoundingClientRect().height,
      kept?.widthPx === widthPx ? kept.heightPx : 0,
    )
    keptRooms.set(roomId, { widthPx, heightPx })
    reserveHeight(room, heightPx)
  }
  /** Gives the rooms of the moments back as a replay is left or another one opened; called by {@link followReplayOpen}. @example forgetRooms() */
  const forgetRooms = (): void => {
    keptRooms.clear()
    for (const roomId of options.momentRooms)
      element(roomId).style.minHeight = ''
  }
  /**
   * Keeps the page as long as the learner's view reaches, so that a part that becomes shorter or leaves cannot pull the page down under the pointer: the browser moves a view that reaches past the end of its page. The room is given back when it would be more than half the pane ({@link STUDY_UI_OPTIONS.emptyRoom}), and the browser then shows the end of the page instead of an empty screen. Called around every change of a replay's summary, and once the learner stopped scrolling, when less may do.
   * @param topPx - Where the view stands, 0 at the top of the page, which needs no hold.
   * @example holdView(window.scrollY)
   */
  const holdView = (topPx: number): void => {
    const contentEndPx =
      window.scrollY + element('study-content').getBoundingClientRect().bottom
    const viewEndPx = topPx + document.documentElement.clientHeight
    const isHeld =
      topPx > 0 &&
      viewEndPx - contentEndPx <
        window.innerHeight * options.emptyRoom.maxOfPane
    document.body.style.minHeight = isHeld ? `${Math.ceil(viewEndPx)}px` : ''
  }
  /** Gives back what a hold keeps beyond the learner's view as it stands now; called once the learner stopped scrolling and by {@link keepReadingPlace}. @example releaseView() */
  const releaseView = (): void => {
    if (document.body.style.minHeight) holdView(window.scrollY)
  }
  window.addEventListener('scrollend', releaseView)
  /** Lays out what depends on the width of the pane: both sequence diagrams and the place of the selected step; called by {@link renderStudy} once the content is shown, and when the width changes. @example fitToWidth() */
  const fitToWidth = (): void => {
    for (const placeId of drawnSequences.keys()) fitSequence(placeId)
    const stepsIn = (placeId: string) =>
      drawnSequences.get(placeId)?.content.steps
    reserveStepPlace('learning-step-place', stepsIn('learning-sequence'))
    reserveStepPlace('node-step-place', stepsIn('node-learning-sequence'))
    if (current && isReplaySummary(current))
      options.momentRooms.forEach(keepRoom)
  }
  let isFitPending = false
  // Drawn in the next frame: a drawing changes its own height, which an observer that draws at once would be told of again.
  const sequenceWidth = new ResizeObserver(() => {
    if (isFitPending) return
    isFitPending = true
    requestAnimationFrame(() => {
      isFitPending = false
      const places = readingPlace()
      fitToWidth()
      keepReadingPlace(places)
    })
  })
  sequenceWidth.observe(element('learning-sequence'))
  sequenceWidth.observe(element('node-learning-sequence'))
  /** Gives the line the learner reads at, a quarter down the pane; read by {@link contentAtReadingLine} and {@link movedOf}. @example readingLinePx() // => 190 in a pane of 760 px */
  const readingLinePx = (): number =>
    window.innerHeight * options.readingLine.fraction
  /** Gives the lower edge of what the learner can read: the transport that stays at the bottom of the Learning summary covers the rest. Read by {@link isInReadingView}. @example readingEndPx() // => 578 above a transport of 182 px in a pane of 760 px */
  const readingEndPx = (): number =>
    // The bottom panel's pane has its transport at the top, and is no page to read.
    isBottomPanel
      ? window.innerHeight
      : Math.min(transport.getBoundingClientRect().top, window.innerHeight)
  /** Finds what stands at the line the learner reads at; the parts around the selected step's place are passed over, because they hold both what stays and what moves. Called by {@link readingPlace}. @example contentAtReadingLine()?.id // => 'learning-steps-summary' */
  const contentAtReadingLine = (): Element | undefined => {
    const stepPlaces = Array.from(document.querySelectorAll('.step-place'))
    const endPx = Math.min(window.innerHeight / 2, readingEndPx())
    for (let y = readingLinePx(); y < endPx; y += options.readingLine.stepPx) {
      const found = document.elementFromPoint(window.innerWidth / 2, y)
      if (found && !stepPlaces.some((place) => found.contains(place)))
        return found
    }
    return undefined
  }
  /** Says whether a part of a control is in view in the part of the page that scrolls; read by {@link readingPlace}. @example isInReadingView(element('playhead')) // => false for a control of the fixed transport, and for one behind it */
  const isInReadingView = (control: Element): boolean => {
    const { top, bottom } = control.getBoundingClientRect()
    return !transport.contains(control) && bottom > 0 && top < readingEndPx()
  }
  /** Says whether the learner sees the whole of a control, with the ring of its focus; read by {@link usableTransportControl}. @example isWholeInReadingView(element('learning-steps-summary')) // => false while the transport covers its lower half */
  const isWholeInReadingView = (control: Element): boolean => {
    const { top, bottom } = control.getBoundingClientRect()
    return top >= 0 && bottom <= readingEndPx()
  }
  /** Gives the control the learner is at: the title they just pressed, also while the replay loads its moment, which disables it and takes its focus, else the one that has the keyboard. Read by {@link readingPlace}. @example heldControl()?.textContent // => '4. Insert order observed' */
  const heldControl = (): HTMLElement | undefined =>
    askedStep?.control ?? focusedControl()
  /** Something the learner has before them, and where it stood before a change of the page. */
  type HeldPlace = {
    held: Element
    /** The edge that stays: the lower one of a part that began above the pane, so what the learner sees below it stays too. */
    edge: 'top' | 'bottom'
    atPx: number
    /** Whether the part began above the pane and ended below it, so the learner saw nothing but it. */
    fillsView: boolean
  }
  /** Notes where a part of the page stands; called by {@link readingPlace}. @example placeOf(element('moment-room')).edge // => 'bottom' once its top was scrolled out of view */
  const placeOf = (held: Element): HeldPlace => {
    const { top, bottom } = held.getBoundingClientRect()
    const fillsView = top < 0 && bottom > readingEndPx()
    const edge = top < 0 && !fillsView ? 'bottom' : 'top'
    return { held, edge, atPx: { top, bottom }[edge], fillsView }
  }
  /**
   * Remembers what the learner reads and where it stands, before a message or a new width changes the page: the control that has the keyboard while it is in view, else what stands at the reading line. The selected step counts as one, because its text changes under its heading; the room of a moment stands in for a text that leaves with its moment.
   * While the place of the errors is in view nothing is held: an error, the layout or a run that waits has to show there.
   * @returns What is held, the nearest first; empty when nothing is.
   * @example const places = readingPlace(); fitToWidth(); keepReadingPlace(places)
   */
  const readingPlace = (): HeldPlace[] => {
    if (element('errors').getBoundingClientRect().bottom >= 0) return []
    const control = heldControl()
    const read =
      control && isInReadingView(control) ? control : contentAtReadingLine()
    const rooms = options.momentRooms.map((roomId) => `#${roomId}`).join()
    return [read?.closest('.step-place') ?? read, read?.closest(rooms)]
      .filter((held) => held instanceof Element)
      .map(placeOf)
  }
  /**
   * Says how far the page has to move after a change for a part to stand where it stood. A text that filled the pane and gave way to a shorter one that ends above it is gone: the shorter one is read from its beginning, and nothing else has to stand still. Called by {@link keepReadingPlace}.
   * @param place - The part and where it stood.
   * @returns How far to scroll, and whether what the learner saw is still there to be kept.
   * @example movedOf(place) // => { movedPx: -48, isKept: true } after what stands above it became 48 px shorter
   */
  const movedOf = ({
    held,
    edge,
    atPx,
    fillsView,
  }: HeldPlace): { movedPx: number; isKept: boolean } => {
    const { top, bottom } = held.getBoundingClientRect()
    const movedPx = { top, bottom }[edge] - atPx
    const isGone = fillsView && bottom - movedPx < readingLinePx()
    return { movedPx: isGone ? top : movedPx, isKept: !isGone }
  }
  /**
   * Scrolls what the learner reads back to where it stood when something above it became taller or shorter, and settles how much of the page's end is kept ({@link holdView}); called after the change {@link readingPlace} was read for.
   * @param places - What was held, or nothing for another page or another open, which starts at its own place.
   * @example keepReadingPlace(places)
   */
  const keepReadingPlace = (places: readonly HeldPlace[] | undefined): void => {
    if (!places) return
    const place = places.find(({ held }) => held.checkVisibility())
    const { movedPx, isKept } = place
      ? movedOf(place)
      : { movedPx: 0, isKept: true }
    // Less than a pixel is rounding, and a scroll for it would stop a scroll of the learner's own.
    if (Math.abs(movedPx) < 1) {
      releaseView()
      return
    }
    // Read before the page may become shorter, which would move the view itself.
    const topPx = window.scrollY + movedPx
    holdView(isKept ? topPx : 0)
    window.scrollTo({ top: topPx, behavior: 'instant' })
  }
  // The title the learner pressed last, until the replay shows its step.
  let askedStep:
    | {
        control: HTMLElement
        stepId: LearningStepId
        sequenceId: string
        headingId: string
      }
    | undefined
  // The text that stands under a pressed title, because the selected step's own place was out of view.
  let toldText: HTMLElement | undefined
  /** Remembers a press on the title of a step, whose text the learner asks for by it, and forgets it at a press on anything else, such as Play; called by the page's click listener before the press is carried out. @example askForStep(control) // a title under "All steps" */
  const askForStep = (control: HTMLElement): void => {
    const { summaryStep, nodeStep } = control.dataset
    const stepId = summaryStep ?? nodeStep
    askedStep = undefined
    if (stepId === undefined) return
    askedStep = {
      control,
      stepId,
      ...(summaryStep
        ? {
            sequenceId: 'learning-sequence',
            headingId: 'learning-step-heading',
          }
        : {
            sequenceId: 'node-learning-sequence',
            headingId: 'node-history-step-heading',
          }),
    }
  }
  /** Says whether the heading of the selected step stands above the pane, where a press on a title far down the list does not lead the eye; read by {@link tellAskedStep}. @example isStepPlaceAbove('node-history-step-heading') // => true with the list's 20th title in view */
  const isStepPlaceAbove = (headingId: string): boolean =>
    element(headingId).getBoundingClientRect().top < 0
  /**
   * Gives a pressed title its step's text once the replay shows that step: in the selected step's place while its heading is in view, else right under the title, so a list longer than the pane neither moves under the pointer nor leaves the press without an answer. The text stays there until the next title is pressed. Called after every Study message.
   * @example tellAskedStep()
   */
  const tellAskedStep = (): void => {
    if (!askedStep) return
    const { control, stepId, sequenceId, headingId } = askedStep,
      shown = drawnSequences.get(sequenceId)
    if (shown?.markedStepId !== stepId) return
    askedStep = undefined
    toldText?.remove()
    const step = shown.content.steps.find(({ id }) => id === stepId)
    if (!step || !isStepPlaceAbove(headingId)) return
    toldText = document.createElement('p')
    toldText.className = 'step-text step-told'
    toldText.textContent = step.explanation
    control.after(toldText)
  }
  // The replay the page showed last, which another one is told apart from; a replay that loads again names none meanwhile.
  let lastOpenedReplay: ReturnType<typeof openedReplayOf>
  /**
   * Starts another replay at the top with More closed, because its answer stands there; a message of the same replay, and one that loads again, changes nothing. Called for every Study message, before its parts are drawn.
   * @param message - The current Study message.
   * @example followReplayOpen(message) // the page at its top after a choice in Saved studies
   */
  const followReplayOpen = (message: StudyViewMessage): void => {
    const opened = openedReplayOf(message)
    if (!isReplaySummary(message)) {
      forgetRooms()
      holdView(0)
      lastOpenedReplay = undefined
    }
    if (opened === undefined || opened === lastOpenedReplay) return
    lastOpenedReplay = opened
    forgetRooms()
    askedStep = undefined
    toldText?.remove()
    holdView(0)
    const more = element('replay-more'),
      focused = keyboardControl()
    more.removeAttribute('open')
    if (focused && more.contains(focused))
      moveFocusOf(focused, () => element('title'))
    // A test replay goes to its top once its section is there ({@link revealNodeHistoryOnOpen}).
    if (message.nodeHistoryScrollToken === undefined)
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }
  /** Names the open of the replay a Study message shows, which changes when another replay is opened or the same test replay again; read by {@link renderStudy} and {@link collapseShowMoreOnOpen}. @example openedReplayOf(message) // => undefined outside a replay */
  const openedReplayOf = (
    message: StudyViewMessage | undefined,
  ): string | number | undefined =>
    message?.nodeHistoryScrollToken ??
    message?.recording?.studyId ??
    message?.nodeHistory?.header.studyId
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
  /** Says whether the page is a replay's Learning summary, of either family, and not the Study reader; read by the parts whose words or controls differ there. @example isReplaySummary(message) // => true while a recording is shown */
  const isReplaySummary = (message: StudyViewMessage): boolean =>
    Boolean(replayFamilyOf(message))
  /**
   * Says whether a Study message shows a replay in the bottom panel's pane, which shows one transport; read by {@link showsLiveStrip} and before the save state and unrelated Node history are written.
   * The live strip and the save state are left out there by keeping their status regions empty, not by taking them from the page: when the replay is left, the run's state and the save state are written into regions that exist. Both say how things stand at that moment, so their announcement then is no old news.
   * @param message - The current Study message.
   * @example isReplayInBottomPanel(message) // => false in the Study pane, which shows the strip beside a replay
   */
  const isReplayInBottomPanel = (message: StudyViewMessage): boolean =>
    isBottomPanel && isReplaySummary(message)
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
      [message.nodePhpTestHistoryCatalog, 'php-test'],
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
      'php-test': options.phpTestReplay,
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
    const showOutput = element('node-history-closed').querySelector('button')
    if (showOutput) showOutput.textContent = replayWords.showRecordedOutput
    text('node-history-understanding-label', replayWords.understanding)
  }
  /**
   * Gives the reader's heading: the title of what a replay explains, which is what the learner asked about; without an explanation, a test's replay is headed by its test, as Saved studies names it, and any other by the selected article. Read on every Study message.
   * @param message - The current Study message.
   * @param articleTitle - The selected article's title, when there is one.
   * @returns The heading text.
   * @example readerHeading(message, undefined) // => 'Codebook study' outside a test replay
   */
  const readerHeading = (
    message: StudyViewMessage,
    articleTitle: string | undefined,
  ): string => {
    if (replayFamilyOf(message) === 'test')
      return (
        message.nodeHistoryLearningSummary?.content.title ??
        testReplayTitle(message)
      )
    return (
      message.recording?.learningSummary?.content.title ??
      articleTitle ??
      'Codebook study'
    )
  }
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
      | readonly { studyId: StudyId; title?: string; question: string }[]
      | undefined,
    studyId: StudyId,
  ): string | undefined => {
    const entry = entries?.find((candidate) => candidate.studyId === studyId)
    return entry?.title ?? entry?.question
  }

  const catalogTitleByProfile: Record<
    NodeHistoryProfile,
    (message: StudyViewMessage, studyId: StudyId) => string | undefined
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
    'php-test': (m, id) => titleFromCatalog(m.nodePhpTestHistoryCatalog, id),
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
    studyId: StudyId | undefined,
  ): string | undefined =>
    studyId ? catalogTitleByProfile[profile](message, studyId) : undefined
  /**
   * Names the shown test replay by its test file and title path, as Saved studies and a failed open's notification do; read by {@link readerHeading} for the summary's heading (DS-B).
   * @param message - The current Study message.
   * @returns The test file and titles joined with ` › `, or the section's heading when the catalog does not list the replay.
   * @example testReplayTitle(message) // => 'lib/orders.test.ts › order data queries'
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
   * Says whether this page leaves the place of a test replay empty: a browser recording is shown and no moment of a test replay is selected, or the bottom panel's pane shows a replay's transport; read by {@link renderTestReplay}. Its status regions stay in the page, so that their first text is a change of a region that exists.
   * @param message - The current Study message.
   * @example leavesTestReplayOut(message) // => true while a recording is shown
   */
  const leavesTestReplayOut = (message: StudyViewMessage): boolean =>
    isReplayInBottomPanel(message) ||
    (replayFamilyOf(message) === 'browser' && !message.nodeHistoryPosition)
  /**
   * Renders the Study pane's test replay section for a Study message (Designs 5 and 6, DS16): status, the selected moment and its explanation, the transport, the summary with the selected step, the learner's decision and the collapsed event list; called by {@link renderStudy}, which holds no branch of the section's own.
   * During a browser replay the section's status regions stay empty and in the page ({@link leavesTestReplayOut}).
   * @param message - The current Study message.
   * @param replaying - Whether a browser recording is shown, which disables the section's controls.
   * @example renderTestReplay(message, false)
   */
  const renderTestReplay = (
    message: StudyViewMessage,
    replaying: boolean,
  ): void => {
    const suppressed = leavesTestReplayOut(message)
    element('node-history').classList.toggle('left-out', suppressed)
    const section = suppressed ? undefined : message.nodeHistorySection
    renderTestReplayMoment(message, section, suppressed, replaying)
    renderTestReplayLearning(message, section, replaying, suppressed)
    renderTestReplayUnderstanding(message, replaying)
    renderTestReplayEvents(message, section, replaying)
  }
  /**
   * Says whether the section shows a committed stop whose controls may be offered, so the values hint, Show Variables and Inspect never ride on a selection that has left the committed moment and not committed the new one (D29, F370); called by {@link renderTestReplayMoment}.
   * @param message - The current Study message.
   * @param suppressed - Whether the page leaves the section empty ({@link leavesTestReplayOut}).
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
   * @param suppressed - Whether the page leaves the section empty ({@link leavesTestReplayOut}).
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
    ['node-history-observed', 'observed'],
    ['node-history-value-notes', 'valueNotes'],
    ['node-history-requests', 'requests'],
    ['node-history-server-end', 'serverEnd'],
    ['node-history-missed-stops', 'missedStops'],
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
   * Writes a test replay into the shared transport (Cycle 0051, DS-C): the status line, Replay from start, Previous and Next recorded stop, Play or Pause, the slider with its coverage and the readout, and the event group; a browser recording's own parts (playback details, pending and reason lines, the covered-application remedy) stay out. Called by {@link renderFamilyTransport} while the summary composition shows a test replay.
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
    if (isTransportShown) {
      nameTestReplayMoment(message)
      text('recording-status', testReplayTransportStatus(message, playing))
    }
    hideBrowserRecovery()
    element('playback-events').hidden = false
    showTransportMoves(true)
    renderHistoryOperations(message, isTransportShown)
    renderTestReplayToggle(message, playing)
    renderTestReplayMoves(message)
    renderTestReplayPlayhead(playbackState, message.nodeHistoryEventCount ?? 0)
    renderTimelineCoverage(
      element('history-coverage'),
      element('history-coverage-label'),
      section?.timeline,
      section?.timeline ? options.coverage.legend : '',
      replayWords.timelineLegend,
    )
  }
  /**
   * Writes the shown moment's name for a test replay into the line of the transport, beside the status region and not into it: the summary's own live region tells a screen reader each moment already. The region's text is seen only when it holds a refusal, because Play and Pause show the rest.
   * Called by {@link renderTestReplaySharedTransport}.
   * @param message - The current Study message.
   * @example nameTestReplayMoment(message) // 'Recorded state · stop 1 of 2'
   */
  const nameTestReplayMoment = (message: StudyViewMessage): void => {
    text('recorded-moment', message.replayMoment ?? options.loadingRecording)
    element('recording-status').classList.toggle(
      'visually-hidden',
      !message.nodeHistoryRefusal,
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
    // Replay from start is wanted, as Previous event is, unless the first event is selected.
    const noEarlierEvent = noEventMove || atFirst
    setDisabled('previous-event', noEarlierEvent)
    setReplayStartDisabled(noEarlierEvent)
    setDisabled('next-event', noEventMove || atLast)
  }
  /** Gives the sequence of a test replay's selected event: the selected moment's, else the one the playback stands at; read by {@link testReplayMoveLimits}. @example selectedEventSequence(message) // => 4 */
  const selectedEventSequence = (
    message: StudyViewMessage,
  ): number | undefined =>
    message.nodeHistoryPosition?.sequence ??
    message.nodeHistoryPlayback?.sequence
  /**
   * Says which moves a test replay's transport has, from the selected event's place among the whole history's first and last events (compared by sequence: several events may share a time); read by {@link renderTestReplayMoves}.
   * @param message - The current Study message.
   * @returns `noMove` without a history or events, `noEventMove` also for a history of one event, and whether the selected event is the first (`atFirst`, also for a replay that stands in front of it with no event selected) or the last (`atLast`).
   * @example testReplayMoveLimits(message) // => { noMove: false, noEventMove: false, atFirst: true, atLast: false }
   */
  const testReplayMoveLimits = (message: StudyViewMessage) => {
    const eventCount = message.nodeHistoryEventCount ?? 0
    const noMove = !message.nodeHistory || eventCount === 0
    const selected = selectedEventSequence(message)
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
  /** Enables or disables Replay from start, the one control of the shared transport without an id; called by both families' renderers. @example setReplayStartDisabled(true) */
  const setReplayStartDisabled = (disabled: boolean): void => {
    document.querySelector<HTMLButtonElement>(
      '[data-playback="start"]',
    )!.disabled = disabled
  }
  /**
   * Draws the shared transport's one Play or Pause; called by {@link renderBrowserToggle} and {@link renderTestReplayToggle}.
   * @param action - What a press asks for.
   * @param word - The control's visible word.
   * @param label - Its accessible name and tooltip.
   * @param isDisabled - Whether a press could do nothing.
   * @example drawPlaybackToggle('pause', 'Pause', 'Pause playback', false)
   */
  const drawPlaybackToggle = (
    action: 'play' | 'pause',
    word: string,
    label: string,
    isDisabled: boolean,
  ): void => {
    const toggle = element('playback-toggle')
    toggle.dataset.playback = action
    toggle.textContent = word
    toggle.setAttribute('aria-label', label)
    toggle.title = label
    setDisabled('playback-toggle', isDisabled)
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
    const isDisabled = !canToggleTestReplay(message, playing)
    if (playing)
      drawPlaybackToggle(
        'pause',
        replayWords.pause,
        replayWords.pauseLabel,
        isDisabled,
      )
    else
      drawPlaybackToggle(
        'play',
        replayWords.play,
        replayWords.playLabel,
        isDisabled,
      )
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
   * Names the shown replay's profile on the shared slider, by which its tooltip and the shortcut list name the keys as those of a server or Extension replay; called by {@link renderTestReplayPlayhead}.
   * @param profile - The shown replay's profile, `undefined` for a test replay.
   * @example markPlayheadProfile('chrome-extension')
   */
  const markPlayheadProfile = (
    profile: StudyViewMessage['nodeReplayProfile'],
  ): void => {
    if (profile) playheadInput.dataset.replayProfile = profile
    else delete playheadInput.dataset.replayProfile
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
   * Gives the shared slider back to a browser recording: its family mark and its keys; called by {@link renderFamilyTransport} whenever the summary composition does not show a test replay.
   * @example releaseTestReplayPlayhead()
   */
  const releaseTestReplayPlayhead = (): void => {
    if (playheadInput.dataset.replayFamily !== 'test') return
    delete playheadInput.dataset.replayFamily
    delete playheadInput.dataset.replayProfile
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
   * Words the end of the spoken time: the loading words while the shown time is a moment the selection is still going to (F388); called by {@link renderTestReplayPlayhead}.
   * @param playbackState - The test replay's playback state.
   * @returns The catalog's loading suffix, or an empty string.
   * @example testReplayLoadingSuffix({ pending: true, loading: false, mode: 'paused' }) // => ' · loading…'
   */
  const testReplayLoadingSuffix = (
    playbackState: StudyViewMessage['nodeHistoryPlayback'],
  ): string => (playbackState?.pending ? replayWords.loadingSuffix : '')
  /**
   * Says the selected test time to assistive technology with its exact seconds, and in the shared readout as a clock ({@link writeReadout}), never the raw millisecond value; called by {@link renderTestReplayPlayhead} and while the learner drags the slider.
   * @param positionMs - The selected time, if any.
   * @param suffix - What the spoken text ends with: the loading words while the time is a moment still being selected, else nothing (F388). The moment's name says it to the eye, so the readout keeps its width.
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
    writeReadout(positionMs, endMs ?? positionMs)
  }
  /**
   * Lists the titles of a test replay's steps, again only when the material or the steps' actions change; called by {@link renderTestReplayLearning}.
   * @param learning - The projected material.
   * @param section - The section's worded view, which holds each step's action label.
   * @example drawTestReplaySteps(message.nodeHistoryLearningSummary, message.nodeHistorySection)
   */
  const drawTestReplaySteps = (
    learning: NonNullable<StudyViewMessage['nodeHistoryLearningSummary']>,
    section: StudyViewMessage['nodeHistorySection'],
  ): void =>
    replace('node-learning-steps', [learning, section?.stepActions], () => [
      stepList(
        learning.content.steps.map((step, index) =>
          testReplayStepRow(step, index, learning, section),
        ),
      ),
    ])
  /**
   * Draws the test replay's learning material with the one renderer the browser replay uses (Design 5): the figures, the diagram, the selected step, and the titles of all steps, where the selected one is marked `aria-current` and the selected event's other steps read `Same recorded moment` (DS21); without material, the line that none was saved. Called by {@link renderTestReplay}.
   * @param message - The current Study message.
   * @param section - The section's worded view.
   * @param replaying - Whether a browser recording is shown.
   * @param suppressed - Whether the page leaves the section empty ({@link leavesTestReplayOut}).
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
    element('node-learning-steps-details').hidden = !learning
    element('node-history-no-material').hidden =
      suppressed || !message.nodeHistory || Boolean(learning)
    // The host sends figures only with their explanation, so a message without one keeps none of an earlier replay; the block above hides both together.
    showHistoryFigures(figuresWith(learning, message))
    // A message without material keeps no earlier replay's diagram or steps in the page, hidden or not.
    showSequence('node-learning-sequence', learning?.content)
    renderTestReplayStep(message, section, learning)
    if (!learning) {
      replace('node-learning-steps', undefined, () => [])
      // The name of an earlier replay does not stay in the page, hidden or not.
      writeRunName('', '')
      return
    }
    writeLearningWords('node-learning', learning.content)
    writeRunName(testReplayTitle(message), learning.content.title)
    drawTestReplaySteps(learning, section)
    markTestReplaySteps(section, replaying)
  }
  /** Names what ran under the page's heading, which is the explanation's title; a script's replay bears that title itself, so nothing is said twice. Called by {@link renderTestReplayLearning}. @example writeRunName('src/cart.test.ts › adds an item', 'How an item gets into the cart') */
  const writeRunName = (name: string, title: string): void => {
    const run = element('node-learning-run')
    run.hidden = name === title
    run.textContent = name
    // The name is clamped to two lines; its tooltip keeps the whole of it.
    run.title = name
  }
  /** Writes the question and the answer of an explanation; called by {@link renderTestReplayLearning} and {@link drawBrowserLearning}. @example writeLearningWords('learning', learning.content) */
  const writeLearningWords = (
    pane: 'learning' | 'node-learning',
    { question, summary }: { question: string; summary: string },
  ): void => {
    text(`${pane}-question`, `Question: ${question}`)
    text(`${pane}-summary`, summary)
  }
  /**
   * Draws the selected step of a test replay around the moment's own lines: the heading `Step <n> · <label>` (DS-B) and the evidence word over them, the step's link and its check below; a pending moment or an event with no step shows none. Called by {@link renderTestReplayLearning} for every Study message.
   * @param message - The current Study message.
   * @param section - The section's worded view, which names the selected step.
   * @param learning - The test replay's learning material, if any.
   * @example renderTestReplayStep(message, message.nodeHistorySection, message.nodeHistoryLearningSummary)
   */
  const renderTestReplayStep = (
    message: StudyViewMessage,
    section: StudyViewMessage['nodeHistorySection'],
    learning: StudyViewMessage['nodeHistoryLearningSummary'],
  ): void => {
    const step = message.nodeHistoryPosition?.pending
      ? undefined
      : learning?.content.steps.find(({ id }) => id === section?.selectedStepId)
    element('node-history-step-heading').hidden = !step
    writeStepHeading('node-history', replayWords.stepHeading, learning, step)
    markSequence('node-learning-sequence', step?.id)
    linkToSource(
      'node-step-link',
      step && message.nodeHistoryPosition?.sourcePath,
    )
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
   * Heads the selected step with its number and label and its evidence word, or empties both without one; called by {@link renderTestReplayStep} and {@link renderLearningStep}.
   * @param pane - The first part of the element ids.
   * @param word - The replay family's word for a step.
   * @param learning - The explanation the step belongs to.
   * @param step - The selected step, if any.
   * @example writeStepHeading('learning', 'Step', learning, step) // 'Step 4 · Insert order' and 'observed'
   */
  const writeStepHeading = (
    pane: 'learning' | 'node-history',
    word: string,
    learning: { content: SequenceContent } | undefined,
    step: SequenceStep | undefined,
  ): void => {
    const number =
      1 + (learning?.content.steps.findIndex(({ id }) => id === step?.id) ?? -1)
    const { label, evidence } = step ?? { label: '', evidence: '' }
    text(`${pane}-step-heading`, step ? `${word} ${number} · ${label}` : '')
    text(`${pane}-step-evidence`, evidence)
    element(`${pane}-step-evidence`).dataset.evidence = evidence
  }
  /**
   * Offers Show more under each clamped text of a replay's summary (the question, the processing summary and a test replay's capture reason) whose three-line clamp cuts it, and keeps an expanded text expanded (DS-B, Eng); called after every Study message once the content is shown, at a press of the control and when the pane is resized.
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
   * Collapses every clamped text of the summary when the message names another open of a replay than the one its texts were expanded for (another replay, or the same test replay opened again), so an open never starts with an earlier open's expanded texts; a move inside the open keeps them (Cycle 0052 task 20). Called for every Study message, before {@link offerShowMore}.
   * @param message - The current Study message, whose open {@link openedReplayOf} names.
   * @example collapseShowMoreOnOpen(message) // every Show more reads aria-expanded="false" after open 8 follows open 7
   */
  const collapseShowMoreOnOpen = (message: StudyViewMessage): void => {
    const opened = openedReplayOf(message)
    if (opened === undefined || opened === showMoreOpenedFor) return
    showMoreOpenedFor = opened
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
   * Finds the event a test replay's step names and the host's words for selecting it; read by {@link testReplayStepRow}.
   * @param stepId - The step.
   * @param learning - The projected material.
   * @param section - The section's worded view, which holds each step's action label.
   * @returns The step, its event and the label, or `undefined` for a step that names no event of the history.
   * @example testReplayStepEvent('stop-1', learning, section)?.label // => 'Inspect stop 1 · 0.30 s'
   */
  const testReplayStepEvent = (
    stepId: LearningStepId,
    learning: StudyViewMessage['nodeHistoryLearningSummary'],
    section: StudyViewMessage['nodeHistorySection'],
  ):
    { stepId: LearningStepId; sequence: number; label: string } | undefined => {
    const position = learning?.positions.find(
      (value) => value.stepId === stepId,
    )
    // Only the section's own labels: a step id such as `__proto__` must not read the object's prototype.
    const label =
      section && Object.hasOwn(section.stepActions, stepId)
        ? section.stepActions[stepId]
        : undefined
    return position && label
      ? { stepId, sequence: position.sequence, label }
      : undefined
  }
  /**
   * Builds the row of a test replay's step in the list of all steps: a title that selects the event its reference names, and that step (DS21), with the hidden `Same recorded moment` note; a step that names no event of the history opens in place and says so. Called by {@link drawTestReplaySteps}.
   * @param step - The step.
   * @param index - Its place in the material.
   * @param learning - The projected material.
   * @param section - The section's worded view, which holds each step's action label.
   * @example testReplayStepRow(step, 0, learning, section)
   */
  const testReplayStepRow = (
    step: SequenceStep,
    index: number,
    learning: StudyViewMessage['nodeHistoryLearningSummary'],
    section: StudyViewMessage['nodeHistorySection'],
  ): HTMLLIElement => {
    const event = testReplayStepEvent(step.id, learning, section)
    if (!event)
      return stepRow(step, index, undefined, [
        mutedNote(replayWords.noLinkedEvent),
      ])
    const control = document.createElement('button')
    control.type = 'button'
    control.title = event.label
    control.dataset.nodeHistorySequence = String(event.sequence)
    control.dataset.nodeStep = step.id
    const isShared = learning?.positions.some(
      ({ stepId, sequence }) =>
        stepId !== step.id && sequence === event.sequence,
    )
    return stepRow(step, index, control, isShared ? [sameMomentNote()] : [])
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
    stepId: LearningStepId | undefined,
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
   * Draws one per-step check: the check, its state line and the progress line, for the selected step only, so a result can never be drawn on another step. Called by {@link renderLearningStep} for a browser replay and {@link renderTestReplayStep} for every Node family.
   * The check is disabled while the replay loads or its decisions are unknown; a pending save only sets aria-disabled, so the keyboard focus stays on the check. The progress line is hidden while the counts are unknown.
   * @param ids - The element ids of the check, its state line and its progress line.
   * @param message - The current Study message.
   * @param stepId - The selected step, if any.
   * @example drawStepCheck({ check: 'node-step-understood', state: 'node-step-state', progress: 'node-step-progress' }, message, 'stop-1')
   */
  const drawStepCheck = (
    ids: { check: string; state: string; progress: string },
    message: StudyViewMessage,
    stepId: LearningStepId | undefined,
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
   * Lets the learner mark the step a per-step check shows; a press while the replay loads or the step is unknown sends nothing ({@link wireCheck}).
   * @param checkId - The check's element id.
   * @example wireStepCheck('learning-step-understood')
   */
  const wireStepCheck = (checkId: string): void => {
    const shownEntry = (): ReturnType<typeof findStepEntry> =>
      findStepEntry(current?.stepUnderstanding, shownStepChecks.get(checkId))
    wireCheck(
      checkId,
      () => shownEntry()?.understood,
      (understood) => {
        const view = current?.stepUnderstanding,
          stepId = shownStepChecks.get(checkId)
        if (!view || stepId === undefined || current?.loading) return undefined
        return {
          type: 'step-understanding',
          studyId: view.studyId,
          stepId,
          // The hash of the step as drawn, so the extension refuses the press when the step changed before it arrived.
          stepHash: shownEntry()?.stepHash,
          understood,
        }
      },
    )
  }
  wireStepCheck('learning-step-understood')
  wireStepCheck('node-step-understood')
  /** Names a selected step's link after the file its moment paused in, as region 2 of the approved image does; a press brings the recorded source to the front. A moment without a recorded source has no such link. Called by {@link linkShownStep} and {@link renderTestReplayStep}. @example linkToSource('node-step-link', 'app/actions.ts') */
  const linkToSource = (linkId: string, path: string | undefined): void => {
    const link = element(linkId)
    link.hidden = !path
    // Set only here: the page's other source controls are found by their order.
    link.dataset.action = 'source'
    if (!path) delete link.dataset.action
    text(linkId, path ?? '')
    link.title = options.learningSteps.showSource
  }
  /**
   * Finds the page of the application a selected step belongs to. The result has a page of its own, which can be another one than that of the last pause.
   * Called by {@link linkShownStep}.
   * @param step - The selected step, if any.
   * @param learning - The browser replay's learning summary, if any.
   * @param moment - The step's recorded moment, if any.
   * @returns The words of its place, `on /orders/new`; `undefined` for a step whose page is not known, such as every step of a run over one page.
   * @example pagePlaceOfStep(step, learning, moment) // => 'on /orders/new'
   */
  const pagePlaceOfStep = (
    step: ReplayLearningStep | undefined,
    learning: ReplayLearningSummary | undefined,
    moment: ReturnType<typeof selectedMoment>,
  ): string | undefined => {
    const result = learning?.resultSteps?.find(
      ({ stepId }) => stepId === step?.id,
    )
    const page = result
      ? result.page !== undefined && { name: result.page }
      : moment?.page
    return page ? pagePlaceWords(page) : undefined
  }
  /** Shows a line of the selected step, or hides it without words. Called by {@link linkShownStep}. @example showLineOfStep('learning-step-page', 'on /orders') */
  const showLineOfStep = (id: string, words: string | undefined): void => {
    element(id).hidden = words === undefined
    text(id, words ?? '')
  }
  /** Gives what became of the visit at a pause that only served the request for it: where the application sent the visitor is what such a step is about, and no other line of the summary says it. Called by {@link linkShownStep}. */
  const requestOfStep = (
    moment: ReturnType<typeof selectedMoment>,
  ): string | undefined =>
    moment?.page?.isAskedFor ? moment.page.note : undefined
  /**
   * Points the links of the selected step at the source of its moment and at the operation it names, and says beside the source which page of the application the moment belongs to and, for a pause that only served the request for it, what became of the visit; called by {@link renderLearningStep}.
   * @param step - The selected step, if any.
   * @param learning - The browser replay's learning summary, if any.
   * @param message - The current Study message, whose recording the operation's link can move only while it is ready.
   * @example linkShownStep(step, learning, message) // 'app/actions.ts'
   */
  const linkShownStep = (
    step: ReplayLearningStep | undefined,
    learning: ReplayLearningSummary | undefined,
    message: StudyViewMessage,
  ): void => {
    const moment = step && selectedMoment(message)
    linkToSource('learning-step-link', moment?.sourcePath)
    showLineOfStep(
      'learning-step-page',
      pagePlaceOfStep(step, learning, moment),
    )
    showLineOfStep('learning-step-request', requestOfStep(moment))
    const operationLink = element('learning-step-operation')
    const operation =
      step && learning && operationOfStep(step.id, learning, message.recording)
    operationLink.hidden = !operation
    if (operation) linkToOperation(operationLink, operation)
    setDisabled(
      'learning-step-operation',
      message.recording?.readiness !== 'ready',
    )
  }
  /**
   * Draws a browser replay's selected-step block below the sequence: `Step <n> · <label>`, the evidence word, the step's explanation, its links and its check. The host says which step it is ({@link shownStepField}), as it does for the strip's name of the moment; with none a line says so in its place. The diagram marks the same step. Called by {@link renderBrowserLearning} for every message.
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
    const stepId = recording?.shownStepId
    const step = learning?.content.steps.find(({ id }) => id === stepId)
    element('learning-step').hidden = !step
    // While a moment loads, whether it has a step is not known yet.
    element('learning-step-none').hidden = Boolean(step) || message.loading
    writeStepHeading(
      'learning',
      options.stepUnderstanding.stepHeading,
      learning,
      step,
    )
    text('learning-step-explanation', step?.explanation ?? '')
    linkShownStep(step, learning, message)
    markSequence('learning-sequence', stepId)
    markLearningSteps(stepId, learning, recording)
    drawStepCheck(
      {
        check: 'learning-step-understood',
        state: 'learning-step-state',
        progress: 'learning-step-progress',
      },
      message,
      stepId,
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
        heading: `${words.eventStop} ${entry.index + 1} · ${entry.source.path}:${entry.source.line}:${entry.source.column}${entry.declaredLine === undefined ? '' : ` (declared on line ${entry.declaredLine})`} · ${time}`,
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
    !(isReplaySummary(message) && isLiveRunOver(message))
  /**
   * Shows of the live strip's controls those that can act on the run; called on every Study message.
   * A recorded moment is no pause of the run, so a replay's summary offers Continue only where it acts. A run without a page is explained in the chat and continued there or in the debugger: the strip offers its Stop while it goes on, and Return to current pause only to leave a replay.
   * @param message - The current Study message.
   * @example offerLiveControls({ ...message, liveState: 'completed', liveRunHasNoPage: true }) // the strip says the state and offers nothing
   */
  const offerLiveControls = (message: StudyViewMessage): void => {
    const hasNoPage = message.liveRunHasNoPage === true
    button('continue')!.hidden =
      (hasNoPage || isReplaySummary(message)) &&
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
   * - No replay of either family is shown ({@link isReplaySummary}): `false`
   * - The Study pane while the bottom panel is visible, which owns the transport then: `false`
   * - Otherwise: `true`
   * @example showsTransport(message) // => true in the bottom panel's pane during a replay
   */
  const showsTransport = (message: StudyViewMessage): boolean =>
    isReplaySummary(message) &&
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
      'recorded-moment',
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
    for (const heading of [element('title'), element('node-learning-run')]) {
      if (document.activeElement === heading) continue
      if (heading.scrollHeight > heading.clientHeight) heading.tabIndex = 0
      // A heading that takes a lost focus (the summary's title, DS-E) stays focusable by script, out of the tab order.
      else if (heading.hasAttribute('data-focus-fallback'))
        heading.tabIndex = -1
      else heading.removeAttribute('tabindex')
    }
  }
  window.addEventListener('resize', offerClampedTitles)
  /** Gives the name of the shown moment whole in a tooltip where the strip has no room for it, and none where it is seen; called after every Study message and when the pane is resized. @example tellCutMoment() */
  const tellCutMoment = (): void => {
    for (const line of [
      element('recorded-moment'),
      element('recording-status'),
    ])
      tellMore(
        [line],
        line.scrollWidth > line.clientWidth &&
          !line.classList.contains('visually-hidden')
          ? (line.textContent ?? '')
          : '',
      )
  }
  window.addEventListener('resize', tellCutMoment)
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
  /** Says whether the selected article is one of a Repository book, whose check covers every citation it shows; read by the source and understanding lines. @example isRepositoryArticle(message) // => true for the profile 'repository-browser' */
  const isRepositoryArticle = (message: StudyViewMessage): boolean =>
    message.model.selection.profile === 'repository-browser'
  /** Finds the article the learner selected, whose title heads the Study reader and whose overview it shows. @example selectedArticle(message)?.title */
  const selectedArticle = ({
    model,
  }: StudyViewMessage):
    StudyViewMessage['model']['progressByItem'][number] | undefined =>
    model.progressByItem.find((value) => value.id === model.selection.itemId)
  /** Gives the title of the live run's profile, when the message lists that profile; read by the live strip and its Stop. @example liveProfileTitle(message) // => 'Repository operation' */
  const liveProfileTitle = (message: StudyViewMessage): string | undefined =>
    message.profiles.find((profile) => profile.id === message.liveProfile)
      ?.title
  /** Marks on the body which tab and which kind of page is shown, which the stylesheet lays the page out by; called by {@link renderStudy}. @example markPageKind(message) // body: data-replay="true" data-replay-family="browser" */
  const markPageKind = (message: StudyViewMessage): void => {
    const replayFamily = replayFamilyOf(message)
    document.body.dataset.contentTab = contentTabOf(message)
    document.body.dataset.replay = String(Boolean(replayFamily))
    document.body.dataset.replayFamily = replayFamily ?? ''
    text('reader-kind', replayFamily ? 'Learning summary' : 'Codebook study')
  }
  /** Says whether the host is changing the presentation, during which nothing that moves the run or the panes can be pressed. @example isPresentationChanging(message) // => true for the state 'applying' */
  const isPresentationChanging = (message: StudyViewMessage): boolean =>
    message.presentation?.state === 'applying'
  /**
   * Enables the presentation's own controls and offers Save preference only where the preference could not be saved with a confirmed layout; called by {@link renderPresentation}.
   * @param message - The current Study message.
   * @param shown - Its presentation.
   * @example offerPresentationControls(message, message.presentation)
   */
  const offerPresentationControls = (
    message: StudyViewMessage,
    shown: PresentationState,
  ): void => {
    for (const control of Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-presentation]'),
    )) {
      control.disabled = isPresentationChanging(message)
      if (control.dataset.presentation === 'save-preference')
        control.hidden =
          isReplaySummary(message) ||
          shown.preference.status !== 'failed' ||
          !shown.layoutConfirmed
    }
  }
  /** Writes the presentation's caption, status and controls under "Study view and pane controls"; called by {@link renderStudy}, and leaves them as they are for a message without a presentation. @example renderPresentation(message) */
  const renderPresentation = (message: StudyViewMessage): void => {
    const shown = message.presentation
    if (!shown) return
    const descriptor = options.presentations.find(
      ({ mode }) => mode === shown.mode,
    )
    document.body.dataset.presentation = shown.mode
    text(
      'presentation-caption',
      isReplaySummary(message)
        ? 'Recorded application and source stay in the editor; learning summary stays in the sidebar.'
        : (descriptor?.description ?? ''),
    )
    text('presentation-status', presentationStatus(shown))
    offerPresentationControls(message, shown)
    button('arrange')!.textContent =
      `Restore ${descriptor?.title ?? 'presentation'} layout`
  }
  /** Names the pane controls for the page's kind and offers those that lead somewhere: a replay's summary has no scenario to run and nothing to enlarge. Called by {@link renderStudy}. @example renderPaneControls(message) // 'Focus learning summary' during a replay */
  const renderPaneControls = (message: StudyViewMessage): void => {
    const isReplay = isReplaySummary(message)
    // A native sidebar cannot use the retired central explanation pane's enlargement action.
    button('enlarge-context')!.hidden = isReplay
    button('read-context')!.textContent = isReplay ? 'Summary' : 'Explanation'
    button('read-context')!.setAttribute(
      'aria-label',
      isReplay ? 'Read learning summary' : 'Read explanation',
    )
    button('focus-context')!.textContent = isReplay
      ? 'Focus learning summary'
      : 'Focus explanation'
    button('return-wiki')!.hidden = !message.repositoryReturnAvailable
    button('open-article')!.hidden =
      !message.repositoryArticleAvailable ||
      Boolean(message.repositoryReturnAvailable)
    element('next-scenario').hidden = isReplay
    element('study-controls').hidden = isReplay
  }
  /** Says whether a browser replay presents a moment whose source and debugger were not recorded; read by {@link renderBrowserTransport}. @example isInUnrecordedInterval(recording) // => true inside a striped part of the timeline */
  const isInUnrecordedInterval = ({
    historyTimeline: timeline,
    presentedMs,
    range,
  }: BrowserReplay): boolean =>
    timeline?.status === 'mapped' &&
    isInHistoryGap({
      presentedMs,
      gaps: timeline.gaps,
      recordedPoints: timeline.recordedPoints,
      recordingEndMs: range?.endMs,
    })
  /**
   * Words the shared transport's status line for a browser replay; called by {@link renderBrowserTransport}.
   * @param recording - The browser replay's state.
   * @param moment - The host's name of the shown moment; absent while the recording still loads.
   * @returns
   * - A failed replay, one that waits for the learner's press, or a requested moment that is not shown yet: that alone
   * - Otherwise: the moment's name, and that another tab covers the recorded application
   * @example browserTransportStatus(recording, 'Not recorded at this moment') // => 'Not recorded at this moment'
   */
  const browserTransportStatus = (
    recording: BrowserReplay,
    moment = options.loadingRecording,
  ): string => {
    if (recording.readiness === 'failed')
      return 'Playback stopped — presentation unavailable'
    if (isPressAwaited(recording)) return options.awaitedReplayStatus
    if (isMomentPending(recording))
      return 'Loading matching image, source and values…'
    return [
      moment,
      ...(recording.applicationCovered
        ? [options.applicationCovered.label]
        : []),
    ].join(' · ')
  }
  /** Says which moment a browser replay waits for, or nothing once it is shown; called by {@link renderPresentedPosition}. @example pendingMomentLine(recording) // => 'Requested 2.00 s. Waiting for a matching presentation.' */
  const pendingMomentLine = (recording: BrowserReplay): string => {
    if (!isMomentPending(recording)) return ''
    const requested =
      recording.requestedMs === undefined
        ? 'saved position'
        : seconds(recording.requestedMs)
    return `Requested ${requested}. Waiting for a matching presentation.`
  }
  /** Writes a browser replay's shown and requested time beside the timeline; called by {@link renderBrowserTransport}. @example renderPresentedPosition(recording) // '0:18 / 3:16' */
  const renderPresentedPosition = (recording: BrowserReplay): void => {
    const { presentedMs, range } = recording
    writeReadout(
      presentedMs,
      range?.endMs,
      range?.endKnown === false ? options.endUnknown : '',
    )
    text('playback-pending', pendingMomentLine(recording))
  }
  /**
   * Writes what a browser replay lacks and what the learner can do about it: the recovery of a failed one with its copyable detail, the warnings of a partial one, and the hint for a moment whose native values are not loaded; called by {@link renderBrowserTransport}.
   * @param recording - The browser replay's state.
   * @param isTransportShown - Whether this pane shows the transport, whose status region alone says the hint.
   * @example renderBrowserRecovery(recording, true)
   */
  const renderBrowserRecovery = (
    recording: BrowserReplay,
    isTransportShown: boolean,
  ): void => {
    const isFailed = recording.readiness === 'failed',
      // Unloaded native values are guidance, not an error; a failed moment shows only its recovery.
      needsValues = !isFailed && Boolean(recording.nativeValuesUninspected),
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
      isFailed ? options.playbackFailureRecovery : diagnostic,
    )
    if (isTransportShown)
      text('playback-hint', needsValues ? options.nativeValuesHint : '')
    // The hint comes with a control that opens Run and Debug and expands Variables in one click.
    offerShowVariables(
      'playback-show-variables',
      needsValues,
      options.replayTransportFocus,
      'recording-transport',
    )
    text('playback-diagnostic', isFailed ? diagnostic : '')
    element('playback-diagnostics').hidden = !isFailed || !diagnostic
  }
  /** Sets the shared Play or Pause for a browser replay: Pause while it plays or a requested moment loads, else Play, which cannot start at the recording's end; called by {@link renderBrowserTransport}. @example renderBrowserToggle(recording) */
  const renderBrowserToggle = (recording: BrowserReplay): void => {
    const { mode, presentedMs, range, readiness } = recording
    if (mode === 'playing' || isMomentPending(recording))
      drawPlaybackToggle('pause', 'Pause', 'Pause playback', false)
    else
      drawPlaybackToggle(
        'play',
        'Play',
        'Play recording',
        readiness !== 'ready' || !range || presentedMs === range.endMs,
      )
  }
  /** Enables Previous and Next recorded stop where a browser replay has one and names the stop each leads to; called by {@link renderBrowserTransport}. @example renderRecordedStopMoves(message) // 'Next recorded stop: Page load · Server render · app/page.tsx:12' */
  const renderRecordedStopMoves = (message: StudyViewMessage): void => {
    for (const direction of ['previous', 'next'] as const) {
      const control = element(`${direction}-moment`),
        step = recordedStep(direction),
        base = `${direction === 'previous' ? 'Previous' : 'Next'} recorded stop`
      // A server stop's name is part of the control's name, so the learner hears where the move goes; a disabled control has no target and keeps its plain label.
      const target =
        step === undefined
          ? undefined
          : message.moments.find((moment) => moment.elapsedMs === step)
              ?.pauseName
      const label = target ? `${base}: ${target.text}` : base
      setDisabled(control.id, step === undefined)
      control.setAttribute('aria-label', label)
      control.title = label
    }
  }
  /** Places the shared slider at a browser replay's presented time, unless the learner drags it; called by {@link renderBrowserTransport}. @example renderBrowserPlayhead(recording) */
  const renderBrowserPlayhead = ({
    presentedMs,
    range,
  }: BrowserReplay): void => {
    const { startMs, endMs } = range ?? { startMs: 0, endMs: 0 }
    playheadInput.disabled = !range
    playheadInput.min = String(startMs)
    playheadInput.max = String(endMs)
    if (!scrubbing) playheadInput.value = String(presentedMs ?? startMs)
    playheadInput.setAttribute(
      'aria-valuetext',
      presentedMs === undefined
        ? options.noPositionYet
        : `${seconds(presentedMs)} of ${seconds(endMs)}${range?.endKnown === false ? options.endUnknown : ''}`,
    )
  }
  /** Gives the range, gaps and stops of a browser replay whose source and debugger history is known, for {@link renderTimelineCoverage}; `undefined` for an unknown history or a recording without a duration. @example browserCoverageMarks(recording)?.recordedPoints // => [420] */
  const browserCoverageMarks = ({
    historyTimeline: timeline,
    range,
  }: BrowserReplay): CoverageMarks | undefined =>
    timeline?.status === 'mapped' && range && range.endMs > range.startMs
      ? {
          startMs: range.startMs,
          endMs: range.endMs,
          gaps: timeline.gaps,
          recordedPoints: timeline.recordedPoints,
        }
      : undefined
  /**
   * Writes a browser recording into the shared transport: its status, times, recovery, moves, slider, coverage and operations; called by {@link renderTransport}, as {@link renderTestReplaySharedTransport} is for a test replay.
   * @param message - The current Study message.
   * @param recording - Its browser replay.
   * @param isTransportShown - Whether this pane shows the transport ({@link showsTransport}).
   * @example renderBrowserTransport(message, message.recording, true)
   */
  const renderBrowserTransport = (
    message: StudyViewMessage,
    recording: BrowserReplay,
    isTransportShown: boolean,
  ): void => {
    const isUnrecorded = isInUnrecordedInterval(recording),
      coverageMarks = browserCoverageMarks(recording)
    // The transport's status regions carry text only in the pane that shows the transport; in the other pane they stay as empty as {@link offerTransport} left them.
    if (isTransportShown) {
      // A page's replay has no other live region that names the moment, so this one does.
      text('recorded-moment', '')
      text(
        'recording-status',
        browserTransportStatus(recording, message.replayMoment),
      )
      element('recording-status').classList.remove('visually-hidden')
      text(
        'application-covered-remedy',
        coveredAnnouncement(recording, message.loading),
      )
    }
    renderPresentedPosition(recording)
    renderBrowserRecovery(recording, isTransportShown)
    renderBrowserToggle(recording)
    renderRecordedStopMoves(message)
    announceSelectedPause(message, isTransportShown)
    setReplayStartDisabled(!recording.range)
    renderBrowserPlayhead(recording)
    renderTimelineCoverage(
      element('history-coverage'),
      element('history-coverage-label'),
      coverageMarks,
      browserCoverageLegend(coverageMarks),
      options.coverage.legendDetail,
    )
    renderOperationRow(recording, isTransportShown, isUnrecorded)
  }
  /** Draws the shared transport for what the message shows and takes away what a replay it no longer shows left there; called by {@link renderStudy}. @example renderTransport(message) */
  const renderTransport = (message: StudyViewMessage): void => {
    const { recording } = message,
      // A visible bottom panel owns transport; closing it restores the summary fallback.
      isTransportShown = showsTransport(message)
    offerTransport(isTransportShown)
    renderFamilyTransport(message, isTransportShown)
    // The run-level note shows once, in the transport, whether the Learning summary is open or collapsed.
    element('first-execution-note').hidden = !(
      isTransportShown && recording?.firstExecutionNote
    )
    if (recording) renderBrowserTransport(message, recording, isTransportShown)
    else forgetAnnouncedPause()
    // Outside a replay, the last browser replay's operation row must not stay, nor its cached input.
    clearOperationRowOutsideReplay(recording, replayFamilyOf(message))
  }
  /** Heads the page with the replay or the article it shows; called by {@link renderStudy}. @example renderReaderHeading(message) */
  const renderReaderHeading = (message: StudyViewMessage): void => {
    const heading = readerHeading(message, selectedArticle(message)?.title)
    text('title', heading)
    // The heading is clamped to two lines in a narrow replay; its tooltip keeps the whole title for the pointer.
    element('title').title = heading
    // A saved Vite library run says under its title whether the page ran on the checked-out library.
    text('study-library-line', message.study?.libraryLine ?? '')
  }
  /** Says what the selected profile runs, beside the configured action; called by {@link renderStudy}. @example renderProfileDescription(message) */
  const renderProfileDescription = (message: StudyViewMessage): void => {
    const profile = message.profiles.find(
      ({ id }) => id === message.model.selection.profile,
    )
    text(
      'profile-description',
      isRepositoryArticle(message)
        ? 'Ask your agent to prepare a new operation in this article. Reading saved configuration never starts it.'
        : (profile?.description ?? 'Scenario unavailable.'),
    )
  }
  /** Writes the live strip's status and the run's time limit; called by {@link renderStudy}. @example renderLiveStrip(message) */
  const renderLiveStrip = (message: StudyViewMessage): void => {
    // Offline replay prioritizes its own controls; an independently active runtime keeps its explicit stop/return strip.
    text('runtime', liveStripStatus(message, liveProfileTitle(message)))
    text(
      'deadline',
      message.deadlineAt && !message.study?.terminal && !isLiveRunOver(message)
        ? `Study wall limit: ${new Date(message.deadlineAt).toLocaleTimeString()}. History remains readable after expiry.`
        : 'Reading history does not restart execution.',
    )
  }
  /** Words how far a study shows what it was run for; read by {@link studyStateLine} and {@link renderEvidence}. @example evidenceLabelOf(message.study) // => 'Observation saved' */
  const evidenceLabelOf = (study: StudyViewMessage['study']): string => {
    switch (study?.studyOutcome) {
      case 'demonstrated':
        return 'Observation saved'
      case 'partial':
        return 'Partial evidence'
      case 'not-demonstrated':
        return study.isResultNotSeen
          ? 'Completed, declared result not seen'
          : 'Evidence not demonstrated'
      default:
        return 'Evidence checks pending'
    }
  }
  /**
   * Names where an ended study stopped and what it did not capture; called by {@link studyStateLine}.
   * @param message - The current Study message.
   * @param study - Its study.
   * @returns The sentences, none for a study that goes on; a replay names no last observed stop.
   * @example endedStudySentences(message, study) // => ['Last observed stop: Theme.', '2 runtime connections unverified.']
   */
  const endedStudySentences = (
    message: StudyViewMessage,
    study: NonNullable<StudyViewMessage['study']>,
  ): string[] => {
    if (!study.terminal) return []
    const scenario: NonNullable<StudyViewMessage['model']['scenarioProgress']> =
      message.model.scenarioProgress ?? {
        missingImageTitles: [],
        unverifiedLinkCount: 0,
      }
    return [
      ...(isReplaySummary(message)
        ? []
        : [`Last observed stop: ${scenario.lastObservedTitle ?? 'none'}.`]),
      ...(scenario.missingImageTitles.length
        ? [`Missing images: ${scenario.missingImageTitles.join(', ')}.`]
        : []),
      ...(scenario.unverifiedLinkCount
        ? [`${scenario.unverifiedLinkCount} runtime connections unverified.`]
        : []),
    ]
  }
  /**
   * Words the state of the shown study under Evidence status; called by {@link renderStudyState}.
   * @param message - The current Study message.
   * @param study - Its study.
   * @returns The study's phase, evidence and outcomes, then what an ended one lacks and the host's reason.
   * @example studyStateLine(message, study) // => 'Study ended — Observation saved · runtime: completed · history: sealed. Last observed stop: Theme.'
   */
  const studyStateLine = (
    message: StudyViewMessage,
    study: NonNullable<StudyViewMessage['study']>,
  ): string => {
    const runPhase = study.terminal ? 'Study ended' : 'Study in progress'
    const phase = message.recording ? 'Recorded study (whole run)' : runPhase
    return [
      `${phase} — ${evidenceLabelOf(study)} · runtime: ${study.finalOutcome} · history: ${study.historyOutcome}.`,
      ...endedStudySentences(message, study),
      ...(study.reason ? [study.reason] : []),
    ].join(' ')
  }
  /** Shows the state of the shown study, which the bottom panel leaves to the Study pane during a browser replay; called by {@link renderStudy}. @example renderStudyState(message) */
  const renderStudyState = (message: StudyViewMessage): void => {
    const { recording, study } = message
    element('study-state').hidden =
      !study || (Boolean(recording) && isBottomPanel)
    text('study-state', study ? studyStateLine(message, study) : '')
  }
  /** Says whether a recording lacks nothing but the pictures of a time of which Codebook keeps none, such as that on another site; read by {@link isRecordingIncomplete} and {@link recordingSaveLabel}. @example lacksImagesOnPurpose({ status: 'partial', reason: 'The page was on another site, of which Codebook keeps no picture.' }) // => true */
  const lacksImagesOnPurpose = (
    saved: NonNullable<NonNullable<StudyViewMessage['study']>['recordingSave']>,
  ): boolean =>
    saved.reason !== undefined &&
    options.withheldImageTexts.includes(saved.reason)
  /** Says whether a run's recording or its source and explanations could not be saved whole, which Retry storage / refresh may answer; read by {@link recordingSaveLabel} and {@link renderErrors}. @example isRecordingIncomplete({ status: 'partial' }) // => true */
  const isRecordingIncomplete = (
    saved: NonNullable<StudyViewMessage['study']>['recordingSave'],
  ): boolean =>
    (saved?.status === 'partial' && !lacksImagesOnPurpose(saved)) ||
    saved?.status === 'failed' ||
    saved?.contextStatus === 'failed'
  /** Words a recording that is saved whole, and names the pictures that it lacks on purpose; called by {@link recordingSaveLabel}. @example wholeRecordingLabel({ status: 'finalized', contextStatus: 'saved' }) // => 'Recording saved.' */
  const wholeRecordingLabel = (
    saved: NonNullable<NonNullable<StudyViewMessage['study']>['recordingSave']>,
  ): string => {
    const saving =
      saved.contextStatus === 'saved'
        ? 'Recording saved.'
        : 'Recording frames saved; matching source and explanation context is pending.'
    return saved.status === 'partial' ? `${saving} ${saved.reason}` : saving
  }
  /** Words how far the shown study's recording is saved; called by {@link renderEvidence}. @example recordingSaveLabel({ status: 'finalized', contextStatus: 'saved' }) // => 'Recording saved.' */
  const recordingSaveLabel = (
    saved: NonNullable<StudyViewMessage['study']>['recordingSave'],
  ): string => {
    if (!saved)
      return 'Recording not verified in this reader. Open Recording to inspect its saved evidence.'
    if (isRecordingIncomplete(saved))
      return `Recording incomplete: ${saved.reason ?? saved.contextReason ?? 'Matching recording evidence is unavailable.'} Use Retry storage / refresh or open Recording to inspect retained evidence.`
    if (saved.status === 'recording')
      return 'Recording in progress; saving is not complete.'
    if (saved.status !== 'finalized' && saved.status !== 'partial')
      return 'Recording unavailable for this study.'
    return wholeRecordingLabel(saved)
  }
  /** Writes the shown study's save state and evidence summary; called by {@link renderStudy} after {@link renderStudyState}, whose line a test replay hides with them. @example renderEvidence(message) */
  const renderEvidence = (message: StudyViewMessage): void => {
    const { study } = message
    // Without a study, and in the bottom panel during a replay, the line is empty and takes no room; it stays rendered, so the first label is a change of a status region that exists.
    text(
      'recording-save-state',
      study && !isReplayInBottomPanel(message)
        ? recordingSaveLabel(study.recordingSave)
        : '',
    )
    element('evidence-details').hidden = !study
    hideSavedStudyForTestReplay(replayFamilyOf(message))
    text('evidence-summary', `Evidence status · ${evidenceLabelOf(study)}`)
  }
  /** Shows what went wrong and offers Retry storage / refresh where that can answer it; called by {@link renderStudy}. @example renderErrors(message) */
  const renderErrors = (message: StudyViewMessage): void => {
    const { errors, runRefusal } = message
    // Why the last run did not start comes first; Retry storage / refresh cannot fix it, so it does not count for that button.
    text('errors', (runRefusal ? [runRefusal, ...errors] : errors).join('\n'))
    // A layout notice or a refused control is nothing Retry storage can answer.
    button('retry')!.hidden =
      errors.length <= (message.unretryableErrorCount ?? 0) &&
      !isRecordingIncomplete(message.study?.recordingSave)
  }
  /** Offers Continue and Return to current pause while they act on the run; called by {@link renderStudy}. @example renderPauseControls(message) */
  const renderPauseControls = (message: StudyViewMessage): void => {
    const { model } = message
    button('continue')!.disabled =
      isPresentationChanging(message) ||
      message.busy ||
      message.loading ||
      !model.continueArguments
    offerLiveControls(message)
    // A selected Node history masks the live application even while following, so leaving it is always available.
    button('return-current')!.disabled =
      !message.nodeHistory &&
      (!model.currentParticipant || (model.matching && model.selection.follow))
  }
  /** Names and enables Stop for the live run; called by {@link renderStudy}. @example renderStopControl(message) // 'Stop Repository operation' */
  const renderStopControl = (message: StudyViewMessage): void => {
    const profileTitle = liveProfileTitle(message)
    button('stop')!.disabled =
      message.busy || !message.liveState || message.liveState === 'stopped'
    button('stop')!.textContent =
      profileTitle === undefined
        ? 'Stop'
        : `Stop ${message.liveTitle ?? profileTitle}`
  }
  /** Names and enables the one configured action of the run; called by {@link renderStudy}. @example renderConfiguredAction(message) // 'Switch theme once' */
  const renderConfiguredAction = (message: StudyViewMessage): void => {
    button('click')!.disabled =
      isPresentationChanging(message) || message.busy || !message.canClick
    button('click')!.textContent = message.nextAction
      ? `${message.nextAction.title} once`
      : 'No action available'
  }
  /** Asks for the learner's press while a replay of their chat waits for it, above what the page shows; called by {@link renderStudy}. @example renderAwaitedReplay(message) // 'Your chat opened this replay. Press Open Replay to place it here.' */
  const renderAwaitedReplay = ({ awaitedReplay }: StudyViewMessage): void => {
    element('awaited-replay').hidden = !awaitedReplay
    text('awaited-replay-text', awaitedReplay?.sentence ?? '')
    element('open-awaited-replay').dataset.openReplay =
      awaitedReplay?.studyId ?? ''
  }
  /** Says whether a line stands in place of the selected observation: it loads, or another tab covers it. A replay that waits for the learner's press does not load, and says so above. Read by {@link renderLoadingLine}. @example showsLoadingLine(message, false) // => true while a moment loads */
  const showsLoadingLine = (
    { awaitedReplay, loading }: StudyViewMessage,
    isCovered: boolean,
  ): boolean => !awaitedReplay?.isLoading && (loading || isCovered)
  /** Shows the selected observation, or the line that says why it cannot be read now; called by {@link renderStudy}. @example renderLoadingLine(message) */
  const renderLoadingLine = (message: StudyViewMessage): void => {
    const { loading, recording } = message
    // A recorded moment another tab covers is recorded and only hidden: the line says that and what brings it back, and the selected observation stays readable.
    const isCovered = Boolean(recording?.applicationCovered) && !loading
    const line = isCovered
      ? options.applicationCovered.remedy
      : 'Loading the selected observation…'
    element('loading').hidden = !showsLoadingLine(message, isCovered)
    text(
      'loading',
      recording?.readiness === 'failed'
        ? 'Recorded context unavailable. Reload after resolving the reported problem.'
        : line,
    )
    element('selected').hidden = loading
    hideArticleForTestReplay(message)
  }
  /** Selects the tab the message shows and its panel; called by {@link renderStudy}. @example showContentTab('live') */
  const showContentTab = (
    contentTab: ReturnType<typeof contentTabOf>,
  ): void => {
    for (const tab of Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-tab]'),
    )) {
      const isSelected = tab.dataset.tab === contentTab
      tab.setAttribute('aria-selected', String(isSelected))
      tab.tabIndex = isSelected ? 0 : -1
    }
    element('overview').hidden = contentTab !== 'overview'
    element('live-content').hidden = contentTab === 'overview'
    element('live-content').setAttribute(
      'aria-labelledby',
      contentTab === 'recording' ? 'recording-tab' : 'live-tab',
    )
  }
  /**
   * Words what a browser replay observed at the presented moment; called by {@link observationText}.
   * @param message - The current Study message.
   * @param recording - Its browser replay.
   * @returns The stop's name, time and receipts with its saved notes, or the line that nothing was observed yet.
   * @example recordedObservationText(message, recording) // => 'Recorded observation · 2.00 s · pause verified'
   */
  const recordedObservationText = (
    message: StudyViewMessage,
    recording: BrowserReplay,
  ): string => {
    const { observation } = message.model
    if (!observation)
      return `No source or values were observed by this recorded position.${selectedUnmetLine(message)}`
    const pauseText = selectedPauseName(message)?.text
    return selectedObservationText(
      message,
      `${pauseText ? `${pauseText} · ` : ''}Recorded observation · ${seconds(observation.elapsedMs)}${recording.pauseConfirmed ? ' · pause verified' : ''}${recording.rendererConfirmed ? ' · original renderer receipt available' : ''}${selectedApiRequestNote(message)}`,
    )
  }
  /** Words what was observed of the selected article, or why nothing is; called by {@link renderObservation}. @example observationText(message) // => 'Not observed — source-derived material only' */
  const observationText = (message: StudyViewMessage): string => {
    const { model, recording } = message
    if (recording) return recordedObservationText(message, recording)
    if (model.observation)
      return selectedObservationText(
        message,
        `${model.matching ? 'Observed in this run — current inspected pause' : 'Captured observation — history'} · ${new Date(model.observation.capturedAt).toLocaleString()}${selectedApiRequestNote(message)}`,
      )
    if (!model.currentSourceAvailable)
      return `Current source unavailable — read a captured observation or retry.${selectedUnmetLine(message)}`
    return `${
      message.study?.terminal
        ? 'Not observed before this study ended — source-derived material only'
        : 'Not observed — source-derived material only'
    }${selectedUnmetLine(message)}`
  }
  /** Writes the selected article's overview and observation; called by {@link renderStudy}. @example renderObservation(message) */
  const renderObservation = (message: StudyViewMessage): void => {
    text(
      'overview-text',
      selectedArticle(message)?.overview ?? 'Source unavailable.',
    )
    text('observation', observationText(message))
  }
  /** Names the source revision the page shows, or says that there is none; called by {@link renderSourceState}. @example sourceVersionLine(message) // => 'Captured source · line 12 · 3f2a9c1b7d40' */
  const sourceVersionLine = (message: StudyViewMessage): string => {
    const { currentSourceAvailable, observation, source, sourceDeclaredLine } =
      message.model
    if (!observation && message.recording)
      return 'No captured source at this time. The source pane shows an explicit placeholder.'
    if (!observation && !currentSourceAvailable)
      return 'No current source version could be verified.'
    // A stop the debugger moved names the line it paused on and the line it was declared on.
    const declared =
      sourceDeclaredLine === undefined
        ? ''
        : ` (declared on line ${sourceDeclaredLine})`
    return `${observation ? 'Captured source' : 'Source-derived document'} · line ${source.line}${declared} · ${source.hash.slice(0, 12)}`
  }
  /** Warns when the shown source is not the current one; called by {@link renderSourceState}. @example sourceDriftLine(message) // => '' while the source is unchanged */
  const sourceDriftLine = (message: StudyViewMessage): string => {
    if (!message.model.currentSourceAvailable)
      return 'Current source unavailable. Historical source and understanding are retained.'
    if (!message.model.sourceChanged) return ''
    return isRepositoryArticle(message)
      ? 'Review needed — a cited source changed. Historical understanding still refers to the complete captured citation set.'
      : 'Review needed — source changed. This is the captured older revision.'
  }
  /** Writes which source revision the page shows and what the learner's check covers; called by {@link renderStudy}. @example renderSourceState(message) */
  const renderSourceState = (message: StudyViewMessage): void => {
    const isRepository = isRepositoryArticle(message)
    text('source-version', sourceVersionLine(message))
    text(
      'understanding-label',
      isRepository ? 'understand' : 'I understand this source revision',
    )
    element('understanding-description').hidden = !isRepository
    text('source-drift', sourceDriftLine(message))
  }
  /** Words the learner's own decision about the shown source; called by {@link renderUnderstanding}. @example understandingStateLine(message) // => 'Checked only by you; execution never changes this.' */
  const understandingStateLine = (message: StudyViewMessage): string => {
    const { observation, selectedUnderstanding } = message.model
    if (message.saving) return 'Saving…'
    if (message.recording && !observation)
      return 'Seek to an observed moment to check understanding.'
    if (!selectedUnderstanding.known) return 'Understanding storage unavailable'
    return selectedUnderstanding.understood
      ? `Learner marked understood · ${selectedUnderstanding.at ?? ''}`
      : 'Checked only by you; execution never changes this.'
  }
  /** Sets the learner's check for the shown source, its state line and the progress; called by {@link renderStudy}. @example renderUnderstanding(message) */
  const renderUnderstanding = (message: StudyViewMessage): void => {
    const { model } = message,
      checkbox = element('understood')
    // Native disabled blurs a focused checkbox; saving retains its focus and exposes the temporary ARIA state.
    if (checkbox instanceof HTMLInputElement) {
      checkbox.checked = model.selectedUnderstanding.understood
      checkbox.disabled = message.loading || !model.selectedUnderstanding.known
      checkbox.setAttribute(
        'aria-disabled',
        String(message.saving || checkbox.disabled),
      )
    }
    text('save-state', understandingStateLine(message))
    text(
      'progress',
      model.currentSourceAvailable
        ? `${model.understoodCount} of ${model.progressByItem.length} understood for current source · ${model.reviewCount} needs review`
        : 'Current source unavailable — historical understanding retained.',
    )
  }
  /** Builds the paragraph of one explanation; called by {@link renderInterpretations} and {@link laterInterpretation}. @example interpretationParagraph('The store seeds itself.') */
  const interpretationParagraph = (value: string): HTMLParagraphElement => {
    const paragraph = document.createElement('p')
    paragraph.className = 'interpretation'
    paragraph.textContent = value
    return paragraph
  }
  /** Builds a shown explanation, followed by the note that says when it was saved if that was after the shown moment; called by {@link renderInterpretations}. @example shownInterpretation(value).length // => 2 for an explanation shown before its saved time */
  const shownInterpretation = (
    value: ShownInterpretation,
  ): HTMLParagraphElement[] => {
    const paragraph = interpretationParagraph(value.text)
    if (!value.savedLater) return [paragraph]
    const note = document.createElement('p')
    note.className = 'muted'
    note.textContent = savedNote(value.savedLater)
    return [paragraph, note]
  }
  /**
   * Builds an explanation that was added after the shown moment, with the time it was; called by {@link renderInterpretations}.
   * @param value - The explanation with the time it was available from, `null` when that is not known.
   * @param endMs - The recording's last time, if known.
   * @example laterInterpretation(value, 8000).textContent // => 'Added at 9.00 s — after recording ended · The store seeds itself.'
   */
  const laterInterpretation = (
    value: NonNullable<BrowserReplay['laterInterpretations']>[number],
    endMs = Infinity,
  ): HTMLParagraphElement => {
    const { availableMs, text: explanation } = value
    const added =
      availableMs === null
        ? 'Availability time unknown'
        : `Added at ${seconds(availableMs)}${availableMs > endMs ? ' — after recording ended' : ''}`
    return interpretationParagraph(`${added} · ${explanation}`)
  }
  /** Writes the explanations of the selected observation, and apart from them those a replay's moment did not have yet; called by {@link renderStudy}. @example renderInterpretations(message) */
  const renderInterpretations = (message: StudyViewMessage): void => {
    const { model, recording } = message
    // In a replay the selected observation is the projection's: an explanation shown before its saved time says when it was saved.
    const interpretations: ShownInterpretation[] =
      model.observation?.interpretations ?? []
    const none = recording
      ? 'No explanation was available by this recorded time.'
      : 'No agent explanation attached. Inspect captured state in the editor debugger.'
    replace('interpretations', [Boolean(recording), interpretations], () =>
      interpretations.length
        ? interpretations.flatMap(shownInterpretation)
        : [document.createTextNode(none)],
    )
    const later = recording?.laterInterpretations ?? []
    element('later-annotations').hidden = !later.length
    replace('later-interpretations', later, () =>
      later.map((value) => laterInterpretation(value, recording?.range?.endMs)),
    )
  }
  /** Gives the steps of a browser replay's summary with the pages they come to, for the diagram and the list; the same steps for a study that names no pages. Called by {@link drawBrowserLearning}. @example stepsWithPages(learning)[1]?.newPage // => 'on /orders' */
  const stepsWithPages = ({
    content,
    pages,
  }: ReplayLearningSummary): (ReplayLearningStep & SequenceStep)[] =>
    pages
      ? content.steps.map((step) => {
          const newPage = pages.find(({ stepId }) => stepId === step.id)?.words
          return newPage === undefined ? step : { ...step, newPage }
        })
      : content.steps
  /**
   * Writes a browser replay's learning material: question, summary, the sequence and the titles of its steps; called by {@link renderBrowserLearning}.
   * @param learning - The replay's learning summary.
   * @param recording - The browser replay's state, whose operation marks the steps link to.
   * @example drawBrowserLearning(recording.learningSummary, recording)
   */
  const drawBrowserLearning = (
    learning: ReplayLearningSummary,
    recording: StudyViewMessage['recording'],
  ): void => {
    const { content } = learning,
      steps = stepsWithPages(learning)
    writeLearningWords('learning', content)
    showSequence('learning-sequence', { ...content, steps })
    replace('learning-steps', learningStepsInput(learning, recording), () => [
      stepList(
        steps.map((step, index) =>
          learningStepRow(step, index, learning, recording),
        ),
      ),
    ])
  }
  /**
   * Builds the row of a browser replay's step in the list of all steps: a title that seeks to the step's recorded position, or one that opens the text of a step without a position; called by {@link drawBrowserLearning}.
   * @param step - The step.
   * @param index - Its place in the material.
   * @param learning - The replay's learning summary, which holds the steps' positions.
   * @param recording - The browser replay's state, whose operations the steps link to.
   * @example learningStepRow(step, 0, learning, recording)
   */
  const learningStepRow = (
    step: ReplayLearningStep & SequenceStep,
    index: number,
    learning: ReplayLearningSummary,
    recording: StudyViewMessage['recording'],
  ): HTMLLIElement => {
    const positionMs = positionOfStep(step.id, learning)
    if (positionMs === undefined)
      return stepRow(
        step,
        index,
        undefined,
        unlinkedStepAction(step, learning, recording),
      )
    const control = document.createElement('button')
    control.type = 'button'
    control.title = stepLinkLabel(step, positionMs)
    control.dataset.summaryStep = step.id
    const isShared = learning.positions.some(
      ({ stepId, elapsedMs }) => stepId !== step.id && elapsedMs === positionMs,
    )
    return stepRow(step, index, control, isShared ? [sameMomentNote()] : [])
  }
  /**
   * Enables the titles of a browser replay's steps while it can move, marks the selected one, and says of the other steps of its moment that they share it, as a test replay's titles do; called by {@link renderLearningStep} for every message, also when the titles were drawn before.
   * @param selectedStepId - The step the summary shows, if any.
   * @param learning - The replay's learning summary, which holds the steps' positions.
   * @param recording - The browser replay's state.
   * @example markLearningSteps('submit', learning, recording)
   */
  const markLearningSteps = (
    selectedStepId: string | undefined,
    learning: ReplayLearningSummary | undefined,
    recording: StudyViewMessage['recording'],
  ): void => {
    const isReady = recording?.readiness === 'ready'
    const positionOf = (
      stepId: LearningStepId | undefined,
    ): number | undefined =>
      stepId && learning ? positionOfStep(stepId, learning) : undefined
    const shownMs = positionOf(selectedStepId)
    const titles = element('learning-steps')
    for (const link of Array.from(
      titles.querySelectorAll<HTMLButtonElement>('[data-operation-mark]'),
    ))
      link.disabled = !isReady
    for (const control of Array.from(
      titles.querySelectorAll<HTMLButtonElement>('[data-summary-step]'),
    )) {
      const { summaryStep } = control.dataset
      const isSelected = summaryStep === selectedStepId
      control.disabled = !isReady
      control.setAttribute('aria-current', String(isSelected))
      const note =
        control.parentElement?.querySelector<HTMLElement>('.same-moment')
      if (note)
        note.hidden =
          isSelected ||
          shownMs === undefined ||
          positionOf(summaryStep) !== shownMs
    }
  }
  /** Shows a browser replay's learning material and figures with its selected step, or the line that none was saved; called by {@link renderStudy}, as {@link renderTestReplayLearning} is for a test replay. @example renderBrowserLearning(message) */
  const renderBrowserLearning = (message: StudyViewMessage): void => {
    const { recording } = message,
      learning = recording?.learningSummary
    element('learning-material').hidden = !learning
    // A recording that waits for the learner's press was not read yet, so nothing is known of its summary.
    element('learning-unavailable').hidden =
      !recording || Boolean(learning) || isPressAwaited(recording)
    holdExplanation(message)
    showBrowserFigures(figuresWith(learning, message))
    if (learning) drawBrowserLearning(learning, recording)
    else showSequence('learning-sequence', undefined)
    renderLearningStep(message, learning, recording)
  }
  /** Builds an article's link in the source-linked flow; called by {@link renderArticleLists}. @example articleLink({ id: 'repository/theme', title: 'Theme' }) */
  const articleLink = (
    article: Pick<
      StudyViewMessage['model']['progressByItem'][number],
      'id' | 'title'
    >,
  ): HTMLButtonElement => {
    const link = document.createElement('button')
    link.className = 'link'
    link.dataset.item = article.id
    link.textContent = article.title
    return link
  }
  /**
   * Builds the control that selects an observed moment, named by its pause where it has one, with the page of the application where the list comes to another one; called by {@link renderArticleLists}.
   * @param moment - The moment.
   * @param isRecorded - Whether a browser replay is shown, whose moments are named by recorded time.
   * @param isShown - Whether the moment is the shown observation.
   * @example momentControl(moment, true, false).textContent // => 'Theme · 2.00 s'
   */
  const momentControl = (
    moment: StudyViewMessage['moments'][number],
    isRecorded: boolean,
    isShown: boolean,
  ): HTMLButtonElement => {
    const control = document.createElement('button')
    control.dataset.item = moment.itemId
    control.dataset.observation = moment.id
    const momentTime =
        isRecorded && moment.elapsedMs !== undefined
          ? seconds(moment.elapsedMs)
          : new Date(moment.at).toLocaleTimeString(),
      newPage = moment.newPage === undefined ? [] : [oneLine(moment.newPage)]
    if (moment.pauseName) {
      const time = document.createElement('span')
      time.className = 'pause-time'
      time.textContent = ` · ${momentTime}`
      control.className = 'pause-moment'
      control.append(...pauseNameNodes(moment.pauseName), time)
      // Kind and attribution are in the accessible name as words, never colour alone.
      control.setAttribute(
        'aria-label',
        [moment.pauseName.text, momentTime, ...newPage].join(' · '),
      )
    } else control.textContent = `${moment.title} · ${momentTime}`
    for (const words of newPage) {
      const page = document.createElement('span')
      page.className = 'moment-page'
      page.textContent = ` · ${words}`
      control.append(page)
    }
    control.setAttribute('aria-current', String(isShown))
    return control
  }
  /** Says how the source-linked flow relates to what ran; called by {@link renderArticleLists}. @example correspondenceLine(message) */
  const correspondenceLine = (message: StudyViewMessage): string => {
    if (message.recording)
      return 'Select an observed moment to seek. Source relationships are not inferred from video frames.'
    return message.study?.profile === 'repository-browser'
      ? 'One browser action is declared. Article relationships remain source-derived interpretations.'
      : 'Source-derived link; execution correspondence has not been observed.'
  }
  /** Lists the study's articles and its observed moments; a list drawn again gives the keyboard back to the same item. Called by {@link renderStudy}. @example renderArticleLists(message) */
  const renderArticleLists = (message: StudyViewMessage): void => {
    const { model, moments } = message,
      isRecorded = Boolean(message.recording),
      shownId = model.observation?.id
    // Read before the lists are drawn again.
    const focused = keyboardControl(),
      list = focused && itemListOf(focused)
    replace(
      'flow',
      model.progressByItem.map((value) => [value.id, value.title]),
      () => model.progressByItem.map(articleLink),
    )
    text('correspondence', correspondenceLine(message))
    replace('moments', [moments, shownId, isRecorded], () =>
      moments.map((moment) =>
        momentControl(moment, isRecorded, moment.id === shownId),
      ),
    )
    if (!moments.length) text('moments', 'No observed moments yet.')
    // The same item's control of a list that was rendered again takes the focus its old control held.
    if (focused && list)
      moveFocusOf(focused, () =>
        element(list).querySelector<HTMLButtonElement>(
          `[data-item="${focused.dataset.item}"]`,
        ),
      )
  }
  /** Builds the options of the Saved studies list, led by a prompt that cannot be chosen; called by {@link renderSavedStudies}. @example savedStudyOptions(message)[0]?.textContent // => 'Choose a saved study' */
  const savedStudyOptions = (
    message: StudyViewMessage,
  ): HTMLOptionElement[] => {
    // With studies listed and none chosen (after a removal) the list reads this prompt instead of a blank; it cannot be picked and is left out of the open list.
    const isEmpty = message.studies.length === 0,
      prompt = document.createElement('option')
    prompt.value = ''
    prompt.textContent = isEmpty ? 'No saved study yet' : 'Choose a saved study'
    prompt.disabled = !isEmpty
    prompt.hidden = !isEmpty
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
  }
  /** Lists the saved studies and keeps the entry this pane chose; called by {@link renderStudy}. @example renderSavedStudies(message) */
  const renderSavedStudies = (message: StudyViewMessage): void => {
    const studies = element('studies')
    if (!(studies instanceof HTMLSelectElement)) return
    const previous = selectedOptionTarget(studies)
    replace('studies', message.studies, () => savedStudyOptions(message))
    // An entry that cannot be opened stays chosen until the learner chooses another or it leaves the list.
    unopenableChoice = listedTargetOrNone(message, unopenableChoice)
    followOpeningChoice(message)
    showChosenEntry(message, previous)
  }
  /** Shows the page's content in place of the loading line; called by {@link renderStudy} once every part is drawn. @example showContent() */
  const showContent = (): void => {
    // A replacement must not expose placeholder facts or actions before its complete host snapshot.
    element('study-content').inert = false
    element('study-content').hidden = false
    element('bootstrap-status').hidden = true
  }
  /** Says whether a narrow Live reader follows a pause it has not brought into view yet; read by {@link revealFollowedPause}. @example isNewFollowedPause(message) // => false once the pause was revealed */
  const isNewFollowedPause = (message: StudyViewMessage): boolean => {
    const { observation, selection } = message.model
    return (
      contentTabOf(message) === 'live' &&
      !isReplaySummary(message) &&
      selection.follow &&
      observation !== undefined &&
      observation.id !== revealedFollowedObservationId &&
      window.innerWidth <= options.compactReaderMaxWidthPx
    )
  }
  /** Brings a newly followed pause's interpretation and facts into view, so the learner does not scroll past the run controls; once for each pause, by {@link renderStudy}. @example revealFollowedPause(message) */
  const revealFollowedPause = (message: StudyViewMessage): void => {
    if (message.loading || !isNewFollowedPause(message)) return
    element('live-content').scrollIntoView({
      block: 'start',
      inline: 'nearest',
      behavior: 'instant',
    })
    revealedFollowedObservationId = message.model.observation?.id
  }
  /** Tells the host which state the page shows now, which its captures and presentations wait for; the last thing {@link renderStudy} does. @example reportRendered(message) */
  const reportRendered = (message: StudyViewMessage): void => {
    const { model, presentation: shown, recording } = message
    api.postMessage({
      type: 'rendered',
      revision: message.revision,
      itemId: model.selection.itemId,
      snapshotUri: model.observation?.snapshotUri,
      ...(recording
        ? { presentationRevision: recording.presentationRevision }
        : {}),
      ...(shown
        ? {
            presentationControlRevision: shown.presentationControlRevision,
            presentationMode: shown.mode,
          }
        : {}),
    })
  }
  /**
   * Draws a Study message, the host's whole state of the page; called by {@link followHostMessage}.
   * The parts are drawn from the top of the page down and each reads the message alone. What measures, scrolls or focuses comes once the content is shown, and the host is told last.
   * @param message - The Study message, which becomes the page's current one.
   * @example renderStudy(message) // posts { type: 'rendered', revision: 4, … } when the page shows it
   */
  const renderStudy = (message: StudyViewMessage): void => {
    // A pose belongs to the change of presentation it was captured for.
    if (
      poseTransaction &&
      !isAskedPresentation(message.presentation, poseTransaction.request)
    )
      poseTransaction = undefined
    const isSameOpen =
      openedReplayOf(message) !== undefined &&
      openedReplayOf(message) === openedReplayOf(current)
    // Read before anything of the page changes: another page or another open starts at its own place.
    const places = isSameOpen ? readingPlace() : undefined
    if (isSameOpen) holdView(window.scrollY)
    current = message
    forgetSoughtOperationOfOtherReplay(message)
    useReplayWords(message)
    markPageKind(message)
    placePartsForReplay(isReplaySummary(message))
    followReplayOpen(message)
    foldPaneControlsForTab(contentTabOf(message), isReplaySummary(message))
    renderPresentation(message)
    renderPaneControls(message)
    renderTransport(message)
    renderReaderHeading(message)
    renderProfileDescription(message)
    renderLiveStrip(message)
    renderStudyState(message)
    renderEvidence(message)
    renderErrors(message)
    renderAwaitedReplay(message)
    renderPauseControls(message)
    renderStopControl(message)
    renderConfiguredAction(message)
    renderLoadingLine(message)
    showContentTab(contentTabOf(message))
    renderObservation(message)
    renderSourceState(message)
    renderUnderstanding(message)
    hideArticleWithoutStudy(message.model.noStudySelected)
    renderInterpretations(message)
    renderBrowserLearning(message)
    renderArticleLists(message)
    renderSavedStudies(message)
    renderTestReplay(message, Boolean(message.recording))
    leadWithFailure(message)
    placeRemovalOutcome()
    markVisitedLinks()
    showContent()
    // Placed once the content is shown: the row a page's first message drew on was hidden and had no width.
    fitOperationRowToWidth()
    // Every control is in its state for this message now; a pane without the focus (the learner is in Run and Debug) waits for its next focus event.
    if (document.hasFocus()) payTransportFocus()
    offerClampedTitles()
    tellCutMoment()
    // Each open of a test replay starts with every clamped text collapsed; moves inside it keep the learner's expanded texts (Cycle 0052 task 20).
    collapseShowMoreOnOpen(message)
    // Measured once the content is shown: a hidden page has no lines to count.
    offerShowMore()
    fitToWidth()
    tellAskedStep()
    keepReadingPlace(places)
    revealFollowedPause(message)
    revealNodeHistoryOnOpen(message)
    reportStripSize?.()
    reportRendered(message)
  }
  /** Says whether the shown replay finished loading, so all of its controls stand in the transport: a page's replay that is ready or failed, any other with its events. @example isReplayLoaded(message) // => false while its first moment loads */
  const isReplayLoaded = (message: StudyViewMessage): boolean => {
    if (message.loading || !showsTransport(message)) return false
    return message.recording
      ? ['ready', 'failed'].includes(message.recording.readiness)
      : message.nodeHistory !== undefined
  }
  // Only the bottom panel's page has this: the host fits that panel to its controls.
  const reportStripSize = installSizeReport?.(
    api,
    transport,
    options.strip,
    () => {
      const open = current && isReplayLoaded(current) && openedReplayOf(current)
      return open === undefined || open === false ? undefined : String(open)
    },
  )
  /** Gives each kind of message the host posts to the part of the page that takes it; a message of any other kind is not for this page. Called by the page's message listener. @example followHostMessage({ type: 'open-request-settled', openRequest: 3 }) */
  const followHostMessage = (
    message:
      | StudyViewMessage
      | PresentationPoseCapture
      | PresentationPoseRestore
      | OpenRequestSettled
      | StudyFilesCopied
      | undefined,
  ): void => {
    switch (message?.type) {
      case 'open-request-settled':
        settleOpenRequest(message)
        return
      case 'study-files-copied':
        showStudyFilesCopied(message)
        return
      case 'capture-presentation-pose':
        capturePose(message)
        return
      case 'restore-presentation-pose':
        restorePose(message)
        return
      case 'study':
        renderStudy(message)
    }
  }
  // Listeners of one event run in the order they were added: this one reads the focus before the message changes the page.
  window.addEventListener('message', readFocusHolder)
  window.addEventListener('message', (event) => followHostMessage(event.data))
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
