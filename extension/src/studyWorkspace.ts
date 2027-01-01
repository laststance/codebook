import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import * as vscode from 'vscode'
import { z } from 'zod'

import type {
  BashScriptHistorySummary,
  BashScriptHistoryTypes,
} from './bashScriptHistoryTypes'
import { BashScriptLearningSave } from './bashScriptLearningSave'
import type {
  ExtensionHistorySummary,
  ExtensionHistoryTypes,
} from './chromeExtensionHistoryTypes'
import { ChromeExtensionLearningSave } from './chromeExtensionLearningSave'
import { ChromeExtensionViewportView } from './chromeExtensionViewport'
import {
  AGENT_SELECTION_APPLICATION_KEYBOARD_MESSAGES,
  APPLICATION_GROUP_MAY_HAVE_KEYBOARD_MESSAGE,
  APPLICATION_GROUP_TOOK_KEYBOARD_MESSAGE,
  APPLICATION_LOCK_NOT_GIVEN_BACK_LINE,
  APPLICATION_PANE_CLOSED_MESSAGE,
  APPLICATION_PANE_TITLE,
  APPLICATION_REGISTRATION_REFUSAL_MESSAGE,
  CHAT_KEYBOARD_RETURNED_MESSAGES,
  CHOICE_RETIRED_ERROR_KINDS,
  LEARNER_RETURN_CLOSED_STUDY_PANE_MESSAGE,
  LEARNER_SELECTION_KINDS,
  LEARNING_DIRECTORY,
  MOVED_REPLAYS_WAIT_FOR_RUN_MESSAGE,
  MOVED_REPLAYS_WAIT_FOR_SAVE_MESSAGE,
  LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE,
  CONTROL_RETIRING_MESSAGE_TYPES,
  CLOSE_BOTTOM_PANEL_COMMAND,
  CURSOR_FOCUS_AGENT_COMMAND,
  FOCUS_SECONDARY_SIDE_BAR_COMMAND,
  MAIN_THREAD_WEBVIEW_PREFIX,
  MAX_DEFERRED_OPEN_REPLIES,
  CHROME_EXTENSION_PROFILE,
  NODE_SCRIPT_PROFILE,
  EXTENSION_VIEW_WINDOW_WAIT_MS,
  NODE_SERVER_PROFILE,
  NODE_TEST_PROFILE,
  RUST_BIN_PROFILE,
  RUST_TEST_PROFILE,
  SWIFT_TEST_PROFILE,
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
  MILLISECONDS_PER_SECOND,
  PANE_HEIGHT_READ_TIMEOUT_MS,
  PANEL_HEIGHT_RETURN_TIMEOUT_MS,
  NODE_HISTORY_POSITION_DRAIN_MS,
  NODE_HISTORY_SLOT_DEADLINE_MS,
  NODE_HISTORY_TRANSITION_BOUND_MS,
  APPLICATION_REGISTRATION_POLL_MS,
  PRESENTATION_READY_TIMEOUT_MS,
  PRESENTATION_SETTLE_CEILING_MS,
  READER_CLOSE_STORAGE_TIMEOUT_MS,
  type ReaderErrorKind,
  RECORDED_APPLICATION_PANE_TITLE,
  RECORDING_WINDOW_FOCUS_WAIT_MS,
  REPLAY_PANEL_CLAIM_KEY,
  REPLAY_YIELDED_TO_LIVE_RUN_MESSAGE,
  NO_STUDY_ITEM_ID,
  REPOSITORY_BROWSER_PROFILE,
  REPOSITORY_OPERATION_ACTION,
  REPOSITORY_MIN_EDITOR_GROUP_COUNT,
  REPOSITORY_READER_DEBOUNCE_MS,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  SAVED_STUDY_LIMIT_SETTING,
  STUDY_EDITOR_AREA_LOOK_INTERVAL_MS,
  STUDY_LAYOUT_STABLE_MISMATCH_MS,
  STUDY_PRESENTATIONS,
  STUDY_REFRESH_INTERVAL_MS,
  STUDY_REMOVAL_REFUSALS,
  STUDY_SOURCE_SCHEME,
  SUMMARY_FOCUS_RELEASE_WAIT_MS,
  LATE_GROUP_ACTIVATION_WAIT_MS,
  SUMMARY_PLACEMENT_CONTEXT_KEY,
  UNSAVED_STUDY_HANDED_OVER_REASON,
  UNSAVED_UNDERSTANDING_WAITS_MESSAGE,
  UNTRUSTED_FOLDER_PANE_TEXT,
  OPEN_LEARNING_REPLAY_COMMAND,
  SAVE_LEARNING_REPLAY_COMMAND,
} from './constants'
import type {
  DebugSessionId,
  LearningStepId,
  OneBasedLine,
  RunId,
  RuntimeId,
  StudyId,
  WorkspaceKey,
} from './domainTypes'
import { requireWorkspace, type StudyPresentation } from './environment'
import { StudyError, StudyRemovedWithItsRecordingError } from './errors'
import type { ExtensionReplayFrameCache } from './extensionReplayFrameCache'
import { learningItemSchema } from './identitySchemas'
import {
  repositorySelectionSchema,
  type RepositorySelection,
} from './learnerSchemas'
import { LearningLibrary, type SavedCheckpoint } from './learningLibrary'
import {
  NodeHistoryRepository,
  isNodeHistoryProfile,
  type NodeHistoryProfile,
  type SavedStudyProfile,
} from './nodeHistoryRepository'
import { NodeLearningSave, type NodeLearningSaveHost } from './nodeLearningSave'
import type {
  NodeScriptHistorySummary,
  NodeScriptHistoryTypes,
} from './nodeScriptHistoryTypes'
import { NodeScriptLearningSave } from './nodeScriptLearningSave'
import type {
  NodeServerHistorySummary,
  NodeServerHistoryTypes,
} from './nodeServerHistoryTypes'
import { NodeServerLearningSave } from './nodeServerLearningSave'
import {
  type NodeTestHistoryIndex,
  type NodeTestHistoryLearningDecision,
  type NodeTestHistoryStop,
} from './nodeTestHistorySchemas'
import type {
  NodeHistoryStore,
  NodeTestHistorySummary,
  NodeTestHistoryStore,
} from './nodeTestHistoryStore'
import type { NodeTestHistoryTypes } from './nodeTestHistoryTypes'
import type {
  PhpTestHistorySummary,
  PhpTestHistoryTypes,
} from './phpTestHistoryTypes'
import { PhpTestLearningSave } from './phpTestLearningSave'
import {
  PlaybackController,
  type PlaybackBundle,
  type PlaybackData,
  type PlaybackPresentationTiming,
} from './playbackController'
import {
  type PresentationIntent,
  type PresentationMode,
  type PresentationRequester,
  type PresentationState,
  type PresentationPose,
  type PresentationPoseCapture,
  type PresentationPoseRestore,
  type ReturnCurrentIntent,
} from './presentationSchemas'
import { libraryStorageAt } from './projectLibrary/libraryStorage'
import { openedProjectAt } from './projectLibrary/openedProject'
import { outsideLooks } from './projectLibrary/outsideLooks'
import { ProjectLibrary } from './projectLibrary/projectLibrary'
import { RecordingStore } from './recordingStore'
import { ReplayDebugger, type ReplayDebuggerChange } from './replayDebugger'
import {
  presentNodeHistoryMoment,
  ReplayDebuggerSlot,
} from './replayDebuggerSlot'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import { HeldExplanation } from './replayFigures/heldExplanation'
import { projectTestReplayFigures } from './replayFigures/projectTestReplayFigures'
import type { SavedFigure } from './replayFigures/resolveExplainer'
import type {
  RepositoryFocusTarget,
  RepositoryLayoutFocus,
} from './repositoryReader'
import type { BookObservationBinding } from './repositorySchemas'
import { RepositorySourceService } from './repositorySource'
import {
  retainedStudySelectionSchema,
  type RetainedStudy,
  type RetainedStudySelection,
} from './retainedStudySchemas'
import { BrowserViewport } from './runtimeSupport/browserViewport'
import type { ViewportRecordingObserver } from './runtimeSupport/browserViewport'
import { type Scenario } from './runtimeSupport/constants'
import { StopKeyboardHandOver } from './runtimeSupport/stopKeyboardHandOver'
import { awaitResponse } from './runtimeSupport/utils/awaitResponse'
import { sha256 } from './runtimeSupport/utils/sha256'
import { WaitTimeoutError } from './runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from './runtimeSupport/utils/waitUntil'
import type {
  RustBinHistorySummary,
  RustBinHistoryTypes,
} from './rustBinHistoryTypes'
import { RustBinLearningSave } from './rustBinLearningSave'
import type {
  RustTestHistorySummary,
  RustTestHistoryTypes,
} from './rustTestHistoryTypes'
import { RustTestLearningSave } from './rustTestLearningSave'
import type {
  StudyRecord,
  StudyRemovalExclusion,
  StudyService,
} from './service'
import {
  studyIdSchema,
  type LearnerDecision,
  type LearnerProgress,
  type SourceBaselines,
  type CitationSourceStates,
  type LiveStudy,
} from './studyModel'
import { itemSchema, type StudyCatalogEntry } from './studySchemas'
import { ApplicationEditorGroup } from './studyWorkspace/applicationEditorGroup'
import { createApplicationEditorGroupHost } from './studyWorkspace/applicationEditorGroupHost'
import { ApplicationRegistration } from './studyWorkspace/applicationRegistration'
import { createApplicationRegistrationHost } from './studyWorkspace/applicationRegistrationHost'
import { ArticleLayout } from './studyWorkspace/articleLayout'
import { createArticleLayoutHost } from './studyWorkspace/articleLayoutHost'
import { AwaitedReplay } from './studyWorkspace/awaitedReplay'
import { createAwaitedReplayHost } from './studyWorkspace/awaitedReplayHost'
import { CapturedSourceReturn } from './studyWorkspace/capturedSourceReturn'
import { createCapturedSourceReturnHost } from './studyWorkspace/capturedSourceReturnHost'
import { ChosenReplayStep } from './studyWorkspace/chosenReplayStep'
import { formatPresentationTiming } from './studyWorkspace/formatPresentationTiming'
import { KeptRunOutputs } from './studyWorkspace/keptRunOutputs'
import { LearningSummaryPlace } from './studyWorkspace/learningSummaryPlace'
import { createLearningSummaryPlaceHost } from './studyWorkspace/learningSummaryPlaceHost'
import { LeftoverGroups } from './studyWorkspace/leftoverGroups'
import { createLeftoverGroupsHost } from './studyWorkspace/leftoverGroupsHost'
import {
  MainEditorMeasurement,
  type MainEditorGrid,
} from './studyWorkspace/mainEditorMeasurement'
import { createMainEditorMeasurementHost } from './studyWorkspace/mainEditorMeasurementHost'
import { ManualApplicationLayout } from './studyWorkspace/manualApplicationLayout'
import { createManualApplicationLayoutHost } from './studyWorkspace/manualApplicationLayoutHost'
import { MaximizedRead } from './studyWorkspace/maximizedRead'
import { createMaximizedReadHost } from './studyWorkspace/maximizedReadHost'
import { MeasurementBorrow } from './studyWorkspace/measurementBorrow'
import { createMeasurementBorrowHost } from './studyWorkspace/measurementBorrowHost'
import {
  NodeReplayMoments,
  type NodeHistorySelectionOptions,
  type AdmittedNodeMoment,
  type NodeMomentReturn,
  type ExtensionMomentPresentation,
} from './studyWorkspace/nodeReplayMoments'
import { createNodeReplayMomentsHost } from './studyWorkspace/nodeReplayMomentsHost'
import { OutputTerminalColumn } from './studyWorkspace/outputTerminalColumn'
import { createOutputTerminalColumnHost } from './studyWorkspace/outputTerminalColumnHost'
import { PaneMessages, type StudyPaneKind } from './studyWorkspace/paneMessages'
import {
  messageSchema,
  type PaneMessageOf,
  type ReaderAction,
} from './studyWorkspace/paneMessageSchemas'
import { createPaneMessagesHost } from './studyWorkspace/paneMessagesHost'
import { PauseKeyboard, type StopNote } from './studyWorkspace/pauseKeyboard'
import { createPauseKeyboardHost } from './studyWorkspace/pauseKeyboardHost'
import { PlacementReport } from './studyWorkspace/placementReport'
import { createPlacementReportHost } from './studyWorkspace/placementReportHost'
import {
  PreparationKeyboard,
  type PreparedApplicationFocus,
} from './studyWorkspace/preparationKeyboard'
import { createPreparationKeyboardHost } from './studyWorkspace/preparationKeyboardHost'
import { PresentationChange } from './studyWorkspace/presentationChange'
import { createPresentationChangeHost } from './studyWorkspace/presentationChangeHost'
import {
  type ForeignTabFocusReturn,
  PresentationGuards,
} from './studyWorkspace/presentationGuards'
import { createPresentationGuardsHost } from './studyWorkspace/presentationGuardsHost'
import { PresentationPlacement } from './studyWorkspace/presentationPlacement'
import { createPresentationPlacementHost } from './studyWorkspace/presentationPlacementHost'
import {
  PresentationReceipts,
  type StudyPanePositions,
} from './studyWorkspace/presentationState'
import { createPresentationReceiptsHost } from './studyWorkspace/presentationStateHost'
import { ReaderControls } from './studyWorkspace/readerControls'
import { createReaderControlsHost } from './studyWorkspace/readerControlsHost'
import {
  ReaderEntry,
  type StudyEntryOrigin,
} from './studyWorkspace/readerEntry'
import { createReaderEntryHost } from './studyWorkspace/readerEntryHost'
import { ReplayBottomPanel } from './studyWorkspace/replayBottomPanel'
import { replayInvalidationLabel } from './studyWorkspace/replayInvalidationLabel'
import {
  ReplayOpening,
  type ReplayOpenDiagnosticIdentity,
} from './studyWorkspace/replayOpening'
import { createReplayOpeningHost } from './studyWorkspace/replayOpeningHost'
import { ReplayOpenIntents } from './studyWorkspace/replayOpenIntents'
import { createReplayOpenIntentsHost } from './studyWorkspace/replayOpenIntentsHost'
import { ReplayPanelHeight } from './studyWorkspace/replayPanelHeight'
import { createReplayPanelHeightHost } from './studyWorkspace/replayPanelHeightHost'
import { RunStopFiles } from './studyWorkspace/runStopFiles'
import { createRunStopFilesHost } from './studyWorkspace/runStopFilesHost'
import { RunStopPreviews } from './studyWorkspace/runStopPreviews'
import { SavedReplays } from './studyWorkspace/savedReplays'
import {
  createSavedReplaysHost,
  type SavedReplaysChange,
} from './studyWorkspace/savedReplaysHost'
import {
  SavedStudyRemoval,
  type NonBrowserRemovalTransitionGuard,
} from './studyWorkspace/savedStudyRemoval'
import { createSavedStudyRemovalHost } from './studyWorkspace/savedStudyRemovalHost'
import {
  SourceRender,
  type SourcePlacement,
} from './studyWorkspace/sourceRender'
import { createSourceRenderHost } from './studyWorkspace/sourceRenderHost'
import type {
  SourceShowEcho,
  SourceShowEchoGuard,
} from './studyWorkspace/sourceShowEcho'
import { StandingLayout } from './studyWorkspace/standingLayout'
import {
  StepUnderstandingSessions,
  stepChangedSince,
  type ShownReplaySteps,
} from './studyWorkspace/stepUnderstandingSessions'
import { StudyArrangement } from './studyWorkspace/studyArrangement'
import { createStudyArrangementHost } from './studyWorkspace/studyArrangementHost'
import { StudyMessages } from './studyWorkspace/studyMessages'
import { createStudyMessagesHost } from './studyWorkspace/studyMessagesHost'
import {
  type PaneMessageOwner,
  type SummarySurface,
  SummarySurfaces,
  isSummaryHere,
} from './studyWorkspace/summarySurfaces'
import { createSummarySurfacesHost } from './studyWorkspace/summarySurfacesHost'
import {
  type WorkspaceContext,
  FIRST_REPLAY_POSITION_WARNING,
  type NodeHistoryOpening,
  NODE_HISTORY_READER_PAGE_SIZE,
  recordedFrameLabel,
  type RecordedSourceReturn,
  type LeftoverTabClose,
  type KeyboardPauseOfRecord,
  type ChatKeyboardReturnCause,
  tabsWithGroups,
  tellKeyboardNoticeOnce,
  STUDY_PANE_KINDS,
} from './studyWorkspace/support'
import { plainMarkdownText } from './studyWorkspace/support'
import { WorkspaceClosing } from './studyWorkspace/workspaceClosing'
import { createWorkspaceClosingHost } from './studyWorkspace/workspaceClosingHost'
import type {
  SwiftTestHistorySummary,
  SwiftTestHistoryTypes,
} from './swiftTestHistoryTypes'
import { SwiftTestLearningSave } from './swiftTestLearningSave'
import { studyHtml, type StudyViewMessage } from './ui/studyHtml'
import { type ExtensionReplayPresentation } from './utils/adaptExtensionReplay'
import type { ServerReplayPresentation } from './utils/adaptServerReplay'
import { adoptWikiGroupReturn } from './utils/adoptWikiGroupReturn'
import { answerShortcutListRequest } from './utils/answerShortcutListRequest'
import { awaitDocumentSettled } from './utils/awaitDocumentSettled'
import { bookObservationHash } from './utils/bookObservationHash'
import { canonicalFsPath } from './utils/canonicalFsPath'
import { capturedAppHtml, shownWaitOf } from './utils/capturedAppHtml'
import { captureStudy, type CapturedStudyRaw } from './utils/captureStudy'
import { causeRootsFor } from './utils/causeRootsFor'
import { columnsAfterChange } from './utils/columnsAfterChange'
import {
  commitStudyCheckpoint,
  PreservedCheckpointPairError,
} from './utils/commitStudyCheckpoint'
import { coveredSourceObstacle } from './utils/coveredSourceObstacle'
import { createRecordingObserver } from './utils/createRecordingObserver'
import { describeBashScriptViewStatus } from './utils/describeBashScriptViewStatus'
import { describeChromeExtensionViewStatus } from './utils/describeChromeExtensionStatus'
import { describeExtensionEventRow } from './utils/describeExtensionReplay'
import { NODE_RECORDED_SOURCE_TEXT } from './utils/describeNodeRecordedSource'
import { describeNodeScriptViewStatus } from './utils/describeNodeScriptViewStatus'
import { describeServerEventRow } from './utils/describeNodeServerReplay'
import { describeOperationStatus } from './utils/describeOperationStatus'
import { describePhpTestViewStatus } from './utils/describePhpTestViewStatus'
import { describeRustBinViewStatus } from './utils/describeRustBinViewStatus'
import { describeRustTestViewStatus } from './utils/describeRustTestViewStatus'
import { describeStudy } from './utils/describeStudy'
import { describeSwiftTestViewStatus } from './utils/describeSwiftTestViewStatus'
import { editorHost } from './utils/editorHost'
import { editorLayoutGroupCount } from './utils/editorLayoutGroupCount'
import { editorShowsDocument } from './utils/editorShowsDocument'
import { editorTabInputKinds } from './utils/editorTabInputKinds'
import { failedPlacementChecks } from './utils/failedPlacementChecks'
import { focusEditorGroupCommand } from './utils/focusEditorGroupCommand'
import { focusWebview } from './utils/focusWebview'
import { foreignPreviewObstacle } from './utils/foreignPreviewObstacle'
import type { CodebookDiagnostic } from './utils/formatCodebookDiagnostic'
import type { StudyRemovalAvailability } from './utils/fullLibraryMessage'
import { groupCreatedAtColumn } from './utils/groupCreatedAtColumn'
import { hasGroupAtMinimumSize } from './utils/hasGroupAtMinimumSize'
import { holdsEditorTab } from './utils/holdsEditorTab'
import {
  indexNodeTestOutput,
  type NodeTestOutputIndex,
} from './utils/indexNodeTestOutput'
import type {
  NodeTestOutputReading,
  NodeTestOutputUpdate,
} from './utils/installNodeTestOutput'
import { isPaneHeightReport } from './utils/installPaneHeightReport'
import type { isApplicationGroupMarkerProven } from './utils/isApplicationGroupMarkerProven'
import {
  isBalancedEditorLayout,
  type StudyLayoutMode,
} from './utils/isBalancedEditorLayout'
import { isChatEditorTabInput } from './utils/isChatEditorTabInput'
import { isCodebookPaneViewType } from './utils/isCodebookPaneViewType'
import { isCollapsedEditorGroup } from './utils/isCollapsedEditorGroup'
import { isCollapsedEditorLayout } from './utils/isCollapsedEditorLayout'
import { isColumnExpandedByEditor } from './utils/isColumnExpandedByEditor'
import { isCurrentRunRememberedWhileClosed } from './utils/isCurrentRunRememberedWhileClosed'
import { isLiveSourceViewUri } from './utils/isLiveSourceViewUri'
import { isNodeSourceSlotPath } from './utils/isNodeSourceSlotPath'
import { isNoStudySelection } from './utils/isNoStudySelection'
import { isProportionalEditorLayout } from './utils/isProportionalEditorLayout'
import { isShownRefusal } from './utils/isShownRefusal'
import { isWikiGroupBesideTextEditor } from './utils/isWikiGroupBesideTextEditor'
import { isWorkspaceHostSetterFrame } from './utils/isWorkspaceHostSetterFrame'
import { leftoverRemovalLine } from './utils/leftoverRemovalLine'
import { leftoverRemovalTimeoutMessage } from './utils/leftoverRemovalTimeoutMessage'
import type { NodeHistoryPlaybackController } from './utils/nodeHistoryPlaybackController'
import {
  nodeRunProfileOf,
  nodeRunReplayTraits,
} from './utils/nodeRunReplayWords'
import { nodeSourceSlotName } from './utils/nodeSourceSlotName'
import { nodeStopSourceMatches } from './utils/nodeStopSourceMatches'
import { normalizeNativeSourceText } from './utils/normalizeNativeSourceText'
import { observeWebviewDelivery } from './utils/observeWebviewDelivery'
import { openReplayPressSchema } from './utils/openReplayButton'
import { OwnEffectAnswers } from './utils/ownEffectAnswers'
import { paneKeyboardTimeoutMessage } from './utils/paneKeyboardTimeoutMessage'
import { PlacementEventLog } from './utils/placementRefusalReport'
import { projectExtensionHistoryTimeline } from './utils/projectExtensionHistoryTimeline'
import {
  projectExtensionReplayViews,
  type ExtensionShownFrame,
} from './utils/projectExtensionReplayViews'
import { projectLearningSummary } from './utils/projectLearningSummary'
import {
  type NodeHistoryTimeline,
  projectNodeHistoryTimeline,
} from './utils/projectNodeHistoryTimeline'
import {
  type NodeLearningMaterialOfHistory,
  type NodeLearningSummaryProjection,
  projectNodeLearningSummary,
} from './utils/projectNodeLearningSummary'
import {
  projectNodeTestApplication,
  type NodeTestApplicationView,
} from './utils/projectNodeTestApplication'
import {
  projectNodeTestSection,
  type NodeTestSectionInput,
} from './utils/projectNodeTestSection'
import { projectPageLoadStatus } from './utils/projectPageLoadStatus'
import { projectServerReplayViews } from './utils/projectServerReplayViews'
import { readNodeTestOutputReport } from './utils/readNodeTestOutputReport'
import {
  type OpenRequestSettled,
  type PaneOpenRequest,
  readOpenRequest,
} from './utils/readOpenRequest'
import { readWebviewSize, type PaneSize } from './utils/readWebviewFocus'
import { type RecordedLeftoverGroup } from './utils/recordedLeftoverGroups'
import { replacedTabAddresses } from './utils/replacedTabAddresses'
import {
  replayRefusal,
  type ReplayKind,
  type ReplayRefusalKey,
} from './utils/replayRefusals'
import { retainedPaneActivity } from './utils/retainedPaneActivity'
import { runStopFilePaths } from './utils/runStopFilePaths'
import { type LearnersChoice } from './utils/sameLearnersChoiceTarget'
import { type CauseRoots, sanitizeCause } from './utils/sanitizeCause'
import { sanitizeNodeTestHistory } from './utils/sanitizeNodeTestHistory'
import { selectStudy } from './utils/selectStudy'
import type { SettledPaneActivities } from './utils/settledPaneActivities'
import { settledWithin } from './utils/settledWithin'
import { shownActionTitles } from './utils/shownActionTitles'
import { showPlainNotice } from './utils/showPlainNotice'
import {
  REAL_DEADLINE_TIMERS,
  startSlotDeadline,
  type DeadlineTimers,
  type SlotDeadline,
} from './utils/slotDeadline'
import { hashSteps } from './utils/stepUnderstanding'
import { stripNodeHistorySummaryTexts } from './utils/stripNodeHistorySummaryTexts'
import { stripTerminalControls } from './utils/stripTerminalControls'
import { studyRemovalMessages } from './utils/studyRemovalMessages'
import { textEditorFocusState } from './utils/textEditorFocusState'
import { toPixelEditorLayout } from './utils/toPixelEditorLayout'
import { unmatchedByKey } from './utils/unmatchedByKey'
import { unsavedHistoryLine } from './utils/unsavedHistoryLine'
import { untilAborted } from './utils/untilAborted'
import { untilWindowFocus } from './utils/untilWindowFocus'
import { withoutErrorName } from './utils/withoutErrorName'
import { withoutStudy } from './utils/withoutStudy'
/** The Study layout an article's Return set aside, with the main editor it goes back into ({@link StudyWorkspace.takeUpStudyLayout}). */
interface ReturnedStudyLayout {
  readonly restored: NonNullable<StudyWorkspace['repositoryLayoutRestored']>
  /** The main editor as the entry measured it. */
  readonly grid: MainEditorGrid
  readonly targetLayout: unknown
  /** How many groups the target layout has. */
  readonly groupCount: number
  /** The navigation the entry belongs to. */
  readonly navigation: StudyWorkspace['repositoryNavigation']
  /** Where the mode of this entry puts the Study pane, read before the editor is asked for the layout: a mode that changes meanwhile has other columns. */
  readonly contextColumn: number
}

/** Names the column a returned layout's source goes back to, when the article's Return had moved it. @example sourceColumnToReturn(restored) // => 2 */
function sourceColumnToReturn({
  after,
  before,
}: ReturnedStudyLayout['restored']): vscode.ViewColumn | undefined {
  return before.sourceColumn !== after.sourceColumn
    ? before.sourceColumn
    : undefined
}

/** How {@link StudyWorkspace.readStudyPane} names the pane it fronted. */
const READ_PANE_NAMES = {
  app: 'application',
  source: 'source',
  context: 'explanation',
} as const

/** What {@link StudyWorkspace}'s Restore before a Reload or a Focus Application left of a browser replay's Application: the layout was left as it is (the Application stood in front, or no browser replay is shown), the Restore ran and the Application is in front now, or another tab still stands in front of it (the Restore was refused, or the editor kept the tab). */
type CoveredApplicationRestore = 'left-as-is' | 'uncovered' | 'still-covered'
/** The replay controls of the panes that leave the replay at its moment: an item of the outline, a learner's check, saved learning material, and a page of the event list; asked by {@link StudyWorkspace.giveColumnToMovedReplay}. */
const CONTROLS_THAT_MOVE_NO_REPLAY: ReadonlySet<string> = new Set([
  'select',
  'node-history-understanding',
  'node-history-material',
  'node-history-page',
])

/** What {@link StudyWorkspace.close} found before it closed anything. */
interface ClosingReader {
  /** A run that starts closes the replay: it is not stopped, and the learner's keyboard is moved nowhere. */
  readonly isForRun: boolean
  /** A pane, the captured source or the learner's own file was the active editor. */
  readonly hadKeyboardInEditors: boolean
  /** One of the reader's own panes or its captured source was the active editor. */
  readonly closesActiveEditor: boolean
  readonly giveKeyboardBackToChat: ForeignTabFocusReturn
}
// What the reader selects while no saved study is shown: at first start, and after the last study that could be opened was removed.
const NO_STUDY_SELECTION: RetainedStudySelection = {
  profile: 'repository-browser',
  itemId: NO_STUDY_ITEM_ID,
  follow: true,
  tab: 'overview',
}

/**
 * A study archive a Study reader captured and could not save, with the run it was captured from and the checkpoint it answers.
 * A reader keeps these until Retry storage / refresh writes them; a reader that is disposed hands them on ({@link StudyWorkspace.releaseUnsavedStudies}) to the reader made after it, which takes them at its construction.
 */
export interface UnsavedStudyArchive {
  archive: RetainedStudy
  /** Captured raw inputs for authoritative disk-backed projection and atomic commit under `withStorageLock`. */
  raw?: CapturedStudyRaw
  service: StudyService
  record: StudyRecord
  signature: string
  checkpointRevision: number
  /** Whether the checkpoint was taken once the run's stop had ended after it sealed the run's recording, also a stop that failed after the seal ({@link StudyService.hasStopEndedAfterSeal}): its save releases the recording's writer record ({@link LearningLibrary.saveStudy}, Cycle 0047 row 140). */
  isTakenAfterSealedStop: boolean
}

/**
 * Names the file an editor tab stands for, to aim an editor command at that tab; asked by {@link StudyWorkspace.keepablePreviews}.
 * Text files, images and other custom editors, and notebooks carry their file as `uri`; a comparison holds two files, and a page (Welcome, Settings) or another extension's panel none.
 * @param input - The tab's input as the editor gives it.
 * @returns The file, or `undefined` for a tab without one of its own.
 * @example fileOfTabInput(tab.input)?.path // => '/repo/logo.png' for an image opened by one click
 */
function fileOfTabInput(input: unknown): vscode.Uri | undefined {
  if (typeof input !== 'object' || input === null || !('uri' in input))
    return undefined
  return input.uri instanceof vscode.Uri ? input.uri : undefined
}

/**
 * Names what the recording of a saved browser replay lacks; asked by {@link StudyWorkspace.saveLearningReplay} for the status bar's sentence. A learning summary that the chat has not saved is no part of the recording.
 * @param archive - The saved study.
 * @param recording - Its saved recording.
 * @param recordedStudyOutcome - What the run's recording shows of the study.
 * @returns The missing parts in the learner's words, none for a complete recording.
 * @example missingRecordedParts(archive, recording, 'demonstrated') // => []
 */
function missingRecordedParts(
  archive: RetainedStudy,
  recording: Awaited<ReturnType<RecordingStore['read']>>,
  recordedStudyOutcome: LiveStudy['recordedStudyOutcome'],
): string[] {
  const missing: string[] = []
  if (
    !archive.observations.length ||
    archive.observations.some((observation) => !observation.debugger)
  )
    missing.push('recorded debugger history')
  if (
    recordedStudyOutcome !== 'demonstrated' ||
    recording.status !== 'finalized' ||
    !recording.entries.some((entry) => entry.type === 'frame')
  )
    missing.push('complete execution/capture evidence')
  return missing
}

/** What the status bar's item says of each state of a browser run's learning save ({@link StudyWorkspace.publishLearningSave}). */
const LEARNING_SAVE_TEXTS = {
  saving: '$(sync~spin) Saving learning…',
  saved: '$(check) Learning saved · Open replay',
  partial: '$(warning) Learning partially saved · Open replay',
  failed: '$(error) Learning save failed · Retry',
} as const

/** Owns the retained learner reader while {@link StudyService} owns execution; activation constructs it before MCP-first runs. @example await workspace.open() */
export class StudyWorkspace {
  private service?: StudyService
  /** The private roots of the last released service ({@link retire}), so a cause the reader words after the release hides exactly what the service hid ({@link privateRoots}). */
  private releasedCauseRoots?: CauseRoots
  private learningSaveItem?: vscode.StatusBarItem
  /** The text and tooltip {@link learningSaveItem} shows now, or `undefined` while it is hidden; {@link showLearningSaveItem} and {@link hideLearningSaveItem} touch the item only when this changes, because each assignment is a message to the status bar and the refresh publishes every 250 ms. */
  private learningSaveShown?: { text: string; tooltip: string }
  /** The command and study of the object last assigned to {@link learningSaveItem}'s `command`; {@link publishLearningSave} assigns a new object only when they change, because the host disposes the previous object's internal command at every assignment. */
  private learningSaveCommandKey?: string
  private learningSave?: {
    studyId: StudyId
    status: 'saving' | 'saved' | 'partial' | 'failed'
    detail: string
    signature?: string
  }
  private learningSaveOperation?: Promise<void>
  /** Where unexpected failures of a test replay's paths are reported, the Output › Codebook channel; the extension sets it at activation. `info` writes a plain informational line there (the leftover group removal, Cycle 0111). */
  diagnostics?: {
    log: (entry: CodebookDiagnostic) => void
    show: () => void
    info?: (line: string) => void
  }
  /** Saves a test run's learning replay from the status item (EN14); this workspace only wires the item and its commands to it. */
  private readonly nodeLearningSave = new NodeLearningSave({
    service: () => this.service,
    store: () => this.nodeHistoryStore,
    ...this.saveHostEditorParts(),
    materialRevision: (studyId) =>
      this.nodeHistoryCatalog.find((history) => history.studyId === studyId)
        ?.materialRevision,
  })

  /** Saves a server run's learning replay from the status item; this workspace only wires the item and its command to it. */
  private readonly nodeServerLearningSave = new NodeServerLearningSave({
    service: () => this.service,
    store: () => this.nodeHistoryRepository?.serverHistories,
    ...this.saveHostEditorParts(),
    materialRevision: (studyId) =>
      this.nodeServerHistoryCatalog.find(
        (history) => history.studyId === studyId,
      )?.materialRevision,
  })

  /** Saves a script run's learning replay from the status item; this workspace only wires the item and its command to it. */
  private readonly nodeScriptLearningSave = new NodeScriptLearningSave({
    service: () => this.service,
    store: () => this.nodeHistoryRepository?.scriptHistories,
    ...this.saveHostEditorParts(),
  })

  /** Saves a chrome-extension run's learning replay from the status item; this workspace only wires the item and its command to it. */
  private readonly chromeExtensionLearningSave =
    new ChromeExtensionLearningSave({
      service: () => this.service,
      store: () => this.nodeHistoryRepository?.extensionHistories,
      ...this.saveHostEditorParts(),
    })

  /** Saves a Rust test run's learning replay from the status item; this workspace only wires the item and its command to it. */
  private readonly rustTestLearningSave = new RustTestLearningSave({
    service: () => this.service,
    store: () => this.nodeHistoryRepository?.rustTestHistories,
    ...this.saveHostEditorParts(),
  })

  /** Saves a Rust binary run's learning replay from the status item; wired alongside `rustTestLearningSave`. */
  private readonly rustBinLearningSave = new RustBinLearningSave({
    service: () => this.service,
    store: () => this.nodeHistoryRepository?.rustBinHistories,
    ...this.saveHostEditorParts(),
  })

  /** Saves a Swift test run's learning replay from the status item; wired alongside `rustTestLearningSave`. */
  private readonly swiftTestLearningSave = new SwiftTestLearningSave({
    service: () => this.service,
    store: () => this.nodeHistoryRepository?.swiftTestHistories,
    ...this.saveHostEditorParts(),
  })

  /** Saves a Bash script run's learning replay from the status item; wired alongside `rustTestLearningSave`. */
  private readonly bashScriptLearningSave = new BashScriptLearningSave({
    service: () => this.service,
    store: () => this.nodeHistoryRepository?.bashScriptHistories,
    ...this.saveHostEditorParts(),
  })

  /** Saves a PHP test run's learning replay from the status item; wired alongside `rustTestLearningSave`. */
  private readonly phpTestLearningSave = new PhpTestLearningSave({
    service: () => this.service,
    store: () => this.nodeHistoryRepository?.phpTestHistories,
    ...this.saveHostEditorParts(),
  })

  /**
   * The runs whose profile owns its Save, by profile: the class that saves the run and the status item it draws. The one table {@link nodeRunSave}, {@link drawProfileSaveItem} and {@link refreshPresentation} read, so a profile's Save is added in one place.
   * A browser run is absent: the workspace saves it and draws its item itself.
   */
  private readonly profileSaves: ReadonlyMap<string, ProfileSaveEntry> =
    new Map<string, ProfileSaveEntry>([
      [
        NODE_SERVER_PROFILE,
        {
          owner: this.nodeServerLearningSave,
          item: (record) => this.nodeServerLearningSave.item(record),
        },
      ],
      [
        NODE_TEST_PROFILE,
        {
          owner: this.nodeLearningSave,
          item: (record) => this.nodeLearningSave.item(record),
        },
      ],
      [
        NODE_SCRIPT_PROFILE,
        {
          owner: this.nodeScriptLearningSave,
          item: (record) => this.scriptSaveItem(record),
        },
      ],
      [
        RUST_TEST_PROFILE,
        {
          owner: this.rustTestLearningSave,
          item: (record) => this.rustTestSaveItem(record),
        },
      ],
      [
        RUST_BIN_PROFILE,
        {
          owner: this.rustBinLearningSave,
          item: (record) => this.rustBinSaveItem(record),
        },
      ],
      [
        SWIFT_TEST_PROFILE,
        {
          owner: this.swiftTestLearningSave,
          item: (record) => this.swiftTestSaveItem(record),
        },
      ],
      [
        BASH_SCRIPT_PROFILE,
        {
          owner: this.bashScriptLearningSave,
          item: (record) => this.bashScriptSaveItem(record),
        },
      ],
      [
        PHP_TEST_PROFILE,
        {
          owner: this.phpTestLearningSave,
          item: (record) => this.phpTestSaveItem(record),
        },
      ],
      [
        CHROME_EXTENSION_PROFILE,
        {
          owner: this.chromeExtensionLearningSave,
          item: (record) => this.extensionSaveItem(record),
        },
      ],
    ])

  /** Which of the editor's libraries is this project's, whatever its folder is called now; the stores below are made for it. */
  private projectLibrary?: ProjectLibrary
  private library?: LearningLibrary
  private recordings?: RecordingStore
  private nodeHistoryStore?: NodeTestHistoryStore
  /** Every history profile's store under the learning directory, with the shared admission wired. */
  private nodeHistoryRepository?: NodeHistoryRepository
  /** The saved test replays Saved studies lists, with their test files and titles already free of controls ({@link stripNodeHistorySummaryTexts}), stripped once per listing (F131, F326). */
  private nodeHistoryCatalog: NodeTestHistorySummary[] = []
  /** The saved server replays Saved studies lists, texts free of controls, listed with {@link nodeHistoryCatalog} ({@link listNodeHistoryCatalog}). */
  private nodeServerHistoryCatalog: NodeServerHistorySummary[] = []
  /** The saved Script replays Saved studies lists, texts free of controls, listed with {@link nodeHistoryCatalog} ({@link listNodeHistoryCatalog}). */
  private nodeScriptHistoryCatalog: NodeScriptHistorySummary[] = []
  /** The saved Rust test replays Saved studies lists, texts free of controls, listed with {@link nodeHistoryCatalog} ({@link listNodeHistoryCatalog}). */
  private nodeRustTestHistoryCatalog: RustTestHistorySummary[] = []
  /** The saved Rust binary replays Saved studies lists, texts free of controls, listed with {@link nodeHistoryCatalog} ({@link listNodeHistoryCatalog}). */
  private nodeRustBinHistoryCatalog: RustBinHistorySummary[] = []
  /** The saved Swift test replays Saved studies lists, texts free of controls, listed with {@link nodeHistoryCatalog} ({@link listNodeHistoryCatalog}). */
  private nodeSwiftTestHistoryCatalog: SwiftTestHistorySummary[] = []
  /** The saved Bash script replays Saved studies lists, texts free of controls, listed with {@link nodeHistoryCatalog} ({@link listNodeHistoryCatalog}). */
  private nodeBashScriptHistoryCatalog: BashScriptHistorySummary[] = []
  /** The saved PHP test replays Saved studies lists, texts free of controls, listed with {@link nodeHistoryCatalog} ({@link listNodeHistoryCatalog}). */
  private nodePhpTestHistoryCatalog: PhpTestHistorySummary[] = []
  private selectedNodeHistory?: NodeTestHistoryIndex
  private selectedNodeHistoryLearningDecision?: NodeTestHistoryLearningDecision
  private selectedNodeHistoryLearningMaterial?: NodeLearningMaterialOfHistory
  /** The figures of that explanation with the values read from the history; they change only with it. */
  private selectedNodeHistoryFigures?: readonly SavedFigure[]
  /** Whether the explanation of the shown replay, of either family, waits behind the questions it asks first; begun again by each open. */
  private readonly heldExplanation = new HeldExplanation()
  /** The step of a page's replay the learner pressed last, which every pane names. */
  private readonly chosenReplayStep = new ChosenReplayStep()
  /** The learner's per-step understanding checks of the shown replay: their file's decisions, saves in flight and failures. */
  private readonly stepUnderstanding = new StepUnderstandingSessions(
    () => {
      if (!this.closing) this.publish()
    },
    (error) =>
      `Not saved: ${withoutErrorName(this.withoutPrivateRoots(String(error)))}`,
  )
  /** The selected history as a server replay presents it, when it is one: its model and its test-shaped view, which is {@link selectedNodeHistory} itself. Every surface that words or draws a moment asks it first ({@link nodeHistoryViews}). */
  private selectedServerReplay?: ServerReplayPresentation
  /** The selected history as an Extension replay presents it, when it is one: its model and its test-shaped view, which is {@link selectedNodeHistory} itself. */
  private selectedExtensionReplay?: ExtensionReplayPresentation
  /** The selected Extension replay's lazily loaded frames, at most {@link EXTENSION_REPLAY_FRAME_CACHE_SIZE} decoded. */
  private extensionFrames?: ExtensionReplayFrameCache
  /** The frame loaded for the committed moment of the selected Extension replay. */
  private extensionShownFrame?: ExtensionShownFrame
  /** What the native surfaces show of the committed Extension moment ({@link extensionNativeKey}); they repaint only when it changes. */
  private extensionNativeShown?: string
  /** The selection request whose debugger launch failed and was kept open, or whose moment committed beside the learner's stopped debugger (Retry), so its moment must not count as shown natively. */
  private extensionDebuggerFailedRequest?: number
  /** The saved Extension replays Saved studies lists, listed with {@link nodeHistoryCatalog} ({@link listNodeHistoryCatalog}). */
  private nodeExtensionHistoryCatalog: ExtensionHistorySummary[] = []
  private selectedNodeHistoryPage = 0
  private selectedNodeHistorySequence?: number
  /** The moment the recorded-source slot and the replay debugger show now: set when a selection commits with its slot, cleared when a selection leaves the moment and when the slot could not show it. The next selection of the committed moment leaves it again when a failed or overtaken selection took the surfaces off it (F191). */
  private nodeSurfacesSequence?: number
  /** The earlier slot tab the editor kept open when the slot last showed its moment, told at the commit ({@link settleNodeSourceSlotRow}). */
  private nodeSourceSlotCloseFailure?: { studyId: StudyId; cause: unknown }
  /** The moment the latest selection is going to, set before its first await and cleared when it commits, fails or is retired; a Next or Previous press moves on from it, so two quick presses add up (F129). */
  private requestedNodeHistorySequence?: number
  /** The moment whose selection has left the shown one but not committed yet ({@link leaveNodeHistoryMoment}): while it equals {@link requestedNodeHistorySequence}, the Study position names that moment with no step or explanation and the Application header reads as loading (D29, F203). */
  private nodeHistoryLeftFor?: number
  private selectedNodeHistoryDebugAvailable = false
  /** The selected Node stop reached native Run and Debug without its values loading; the reader shows how to load them. */
  private selectedNodeHistoryValuesUninspected = false
  private selectedNodeHistoryRequest = 0
  /** The step shown with the selected event, committed with that selection (DS21, {@link nextNodeHistoryStepId}); `undefined` shows the event's first step. */
  private selectedNodeHistoryStepId?: string
  /** The request token of the open that selected the shown test replay; the Study message carries it so the pane scrolls the replay's section into view once per open (F156, D32). */
  private nodeHistoryOpenToken?: number
  /** The selected test replay's output read once ({@link indexNodeTestOutput}), with the history it was read from. */
  private selectedNodeHistoryOutputIndex?: {
    history: NodeTestHistoryIndex
    index: NodeTestOutputIndex
  }
  /** The selected test replay with the terminal and bidirectional controls of every recorded text removed ({@link sanitizeNodeTestHistory}), made once per opened history; the Study message and the Application view print this one (F131). */
  private selectedNodeHistoryShown?: {
    history: NodeTestHistoryIndex
    shown: NodeTestHistoryIndex
  }
  /** Where each event of the selected test replay stands in its entries, by sequence, made once per history ({@link nodeHistoryEventPosition}), so a Study message or a selection finds an event without a scan of the history (F315, F327). */
  private nodeHistoryPositions?: {
    history: NodeTestHistoryIndex
    bySequence: Map<number, number>
  }

  /** Forwards to {@link NodeReplayMoments.nodeHistoryPositionWrites}, where this member's body stands; the tests read, call or replace it here. */
  private get nodeHistoryPositionWrites(): NodeReplayMoments['nodeHistoryPositionWrites'] {
    return this.nodeReplayMoments.nodeHistoryPositionWrites
  }
  /** Every `profile:studyId` key observed in a non-browser catalog listing during this session so hand-removed folders are still recognized on Retry storage even after a 250 ms polling refresh dropped them from the live catalog. */
  private readonly seenNodeHistoryKeys = new Set<string>()
  /** The folders of deleted non-browser replays still in the staging folder, as the last catalog listing found them ({@link listStagedRemovals}). */
  private stagedRemovals: string[] = []
  /** The staged folders this window is moving to the Trash now: the removal's own status line speaks for them, so they are not shown as left behind. */
  private readonly foldersGoingToTrash = new Set<string>()
  /** The slider's marks of the selected test replay, mapped once per history object ({@link nodeHistoryTimelineMarks}). */
  private nodeHistoryTimeline?: {
    history: NodeTestHistoryIndex
    marks: { timeline?: NodeHistoryTimeline }
  }
  /** The count of the Application pane's test replay views, and what the last one showed, so its generation changes only when the shown moment does. */
  private nodeHistoryApplicationGeneration = 0
  private nodeHistoryApplicationMemo?: {
    key: string
    generation: number
    view: NodeTestApplicationView
  }
  /** The generation of the view the Application pane's document shows, so each change is posted once. */
  private shownNodeHistoryApplicationGeneration?: number
  /** The learner's follow choice and scroll anchor in each test replay's output, by study id (D22): the Application document reports them here, and every document written for the replay (a presentation change, a Retry, a reload) takes them from here and not from state an earlier document left (F120, F138, F151). */
  private readonly nodeOutputReadings = new Map<
    StudyId,
    NodeTestOutputReading
  >()
  private nodeHistoryPlaybackController?: NodeHistoryPlaybackController
  /** The selected test replay's recorded-source slot (DS5): its one Codebook-owned source document, the bytes it serves ({@link provideSource}) and the verified stop whose line and label it shows, `undefined` for the placeholder or its loading text. */
  private nodeSourceSlot?: {
    studyId: StudyId
    uri: vscode.Uri
    text: string
    stop?: NodeTestHistoryStop
  }
  /** The address and bytes the slot's open tab last showed in full ({@link showNodeSourceSlot}); a moment with the same address and bytes leaves the slot as it is ({@link NodeReplayMoments.nodeSourceSlotShows}). Dropped when the slot's text is reset or the slot is retired. */
  private nodeSourceSlotHeld?: { address: string; text: string }
  /** The closes of recorded-source slot tabs that the editor has not answered yet, by the closing tab's address: a show of that address waits for its own close ({@link showNodeSourceSlot}), so a close an older selection issued never closes the tab a newer one shows again (F196). */
  private readonly nodeSourceSlotCloses = new Map<string, Promise<unknown>>()
  /** The newest selection request whose slot show reached its sweep: a slower show of an older request that finds a newer one done closes its own tab itself ({@link settleOvertakenSlotShow}). */
  private nodeSourceSlotShownRequest = 0
  /** How many times the recorded-source slot was retired ({@link retireNodeSourceSlot}); a show that began before a retirement is closed when it completes ({@link NodeReplayMoments.settleLateSlotShow}, F364). */
  private nodeSourceSlotRetirements = 0
  /** The retired test replay's recorded-source tabs, held as the editor's tab objects with the address each had, that were left open because the editor area was hidden when a saved study was chosen over it: a close of the tab a group shows brings the area back, so they close once the area is shown again or the wait for it ends ({@link closeSlotTabsAwaitingArea}, Cycle 0052 task 15). A tab object the editor rebuilt (Cursor) matches by its address; a test replay entry ends the record, so a slot tab of a replay opened later is never among them. */
  private nodeSourceSlotTabsAwaitingArea?: ReadonlyMap<vscode.Tab, string>
  private playback?: PlaybackController
  /** The one historical debugger and the serialized disposal of the owners it replaced; the editor accepts the next owner only once that disposal has settled. */
  private readonly replayDebuggers = new ReplayDebuggerSlot(
    () => this.createReplayDebugger(),
    (error) => this.report('replay-debugger-disposal', error),
    () => {
      if (this.errors.delete('replay-debugger-disposal')) this.publish()
    },
  )
  private recordingActive = false
  /** The run that was current when the active recording became the reader's ({@link markRecordingActive}), `undefined` when none was; {@link yieldHiddenRecordingToNewerRun} tells by it a run that started later. */
  private recordingRunId?: string
  /** How many explicit opens of a recording are loading now and not cancelled ({@link loadPlayback}, not the read an entry's reveal restarts): while one loads, an entry into the closed reader leaves its recording alone whichever run was admitted meanwhile ({@link yieldHiddenRecordingToNewerRun}), and a run's Application lease that cancels it tells the learner so ({@link leaseApplicationViewport}; Cycle 0162 ship review pass 3, decision D5). */
  private explicitRecordingLoads = 0
  /** How many times a run's Application lease left the closed reader's recording ({@link leaseApplicationViewport}): an entry that waits for its recording's work window compares it with the count at the wait's start, so only a departure during that wait ends it early ({@link waitForRecordingWindow}; Cycle 0162 ship review pass 3). */
  private recordingRunLeaseDepartures = 0
  /** The study whose same-study Reload is loading its recording again: from the Reload's leave until {@link loadPlayback} makes the recording active again or a newer departure supersedes it ({@link leavePlayback}, {@link close}); a failed load keeps it. While it is set the summary composition still shows that browser replay, so the Reload's loading, error and retry messages reach its Learning summary (Cycle 0052 tasks 3 and 18). */
  private recordingReloadStudyId?: string
  /** The captured-source tabs of the browser replay that were open when it was last left, with the address each had, held as the editor's own tab objects (F485): kept until a test replay's first slot show gets the editor to close them (a refused close keeps them for the next show, F484), or until a browser replay starts, the test replay's slot ends or the reader closes (F482). A tab the learner closes by hand leaves it ({@link forgetClosedRetiredBrowserReplayTabs}), so one the learner opens after the replay was left, even at a recorded address, is a different tab and is not in it; an editor that rebuilds its tab objects (Cursor, at a removed group) leaves entries no tab object matches, and those match by their address (F466, F474). */
  private retiredBrowserReplayTabs?: ReadonlyMap<vscode.Tab, string>
  private replayViewport?: BrowserViewport
  private replayNeedsReveal = false
  /** Why the latest {@link rememberLayout} read failed, so the layout line the learner reads names the cause; `undefined` when it settled. */
  private layoutReceiptFailure?: string
  private readonly replayOpening = new ReplayOpening(
    createReplayOpeningHost(this),
  )

  /** The workspace as {@link SourceRender}, one render of {@link renderSelection}, sees it. */
  private readonly sourceRenderHost = createSourceRenderHost(this)

  /** The replay paint phase in progress, from {@link beginReplayPaint} until its {@link endReplayPaint}. */
  private replayPaint?: { token: object; startedAt: number }
  /** {@link settleOwnedPlayback} waits that re-arm their paint bound whenever a paint phase begins or ends. */
  private readonly replayPaintWatchers = new Set<() => void>()
  private playbackPending?: PlaybackBundle
  private playbackPresentingReady = false
  /** Whether another tab of the Application pane's group is in front of the recorded application; the moment is then recorded and only hidden, so Run and Debug and the summary say that it is covered instead of "Not recorded" and "Loading". */
  private replayApplicationCovered = false
  /** The recorded stop committed before native Run and Debug loaded its values; every frame of that stop shows how to load them. */
  private replayUninspectedSnapshot?: ReplayDebugSnapshot
  private initializing?: Promise<void>
  private baselines?: SourceBaselines
  private currentSourceAvailable = true
  private repositorySources?: RepositorySourceService
  private citationSources?: CitationSourceStates
  private citationKey?: string
  private citationRevision = 0
  private citationRefreshTimer?: ReturnType<typeof setTimeout>
  private readonly citationWatchers: vscode.Disposable[] = []
  private repositoryOrigin?: {
    studyId: StudyId
    selection: RepositorySelection
  }
  private progress?: LearnerProgress
  private pendingDecision?: LearnerDecision
  private selection: RetainedStudySelection = { ...NO_STUDY_SELECTION }
  private activeArchive?: RetainedStudy
  private selectedArchive?: RetainedStudy
  /** The saved studies as the workspace lists, names, opens and removes them for the Learning Library view and the Quick Pick of saved replays. */
  readonly savedReplays = new SavedReplays(createSavedReplaysHost(this))
  private listedStudies: StudyCatalogEntry[] = []
  /** The browser studies the library listed last; every new listing reaches the Learning Library through this one place. */
  private get catalog(): StudyCatalogEntry[] {
    return this.listedStudies
  }
  private set catalog(entries: StudyCatalogEntry[]) {
    this.listedStudies = entries
    for (const { id } of entries) this.seenStudyIds.add(id)
    this.savedReplays.noteListed()
  }
  /** Every study a listing of this reader showed and that is not forgotten yet ({@link forgetRemovedStudy}), so Retry storage / refresh still finds one whose files were removed by hand after the Learning Library listed the storage again without it; {@link seenNodeHistoryKeys} does so for the other replays. */
  private readonly seenStudyIds = new Set<StudyId>()
  private readonly archiveSignatures = new Map<StudyId, string>()
  private readonly historyReceipts = new Map<
    StudyId,
    NonNullable<StudyRecord['historyReceipt']>
  >()
  private readonly loadedHistory = new Map<
    StudyId,
    { signature: string; status: 'saved' | 'failed' }
  >()
  private readonly historyReads = new Map<StudyId, number>()
  private readonly pendingArchives = new Map<StudyId, UnsavedStudyArchive>()
  /** The archives a disposed reader of this window could not save, as the constructor took them, until {@link initialize} knows this reader's library ({@link queueHandedOverArchives}). What is left afterwards belongs to another workspace's library: it is never written here and is handed on again by {@link releaseUnsavedStudies}. */
  private handedOverArchives: UnsavedStudyArchive[]
  private readonly archiveWrites = new Map<StudyId, Promise<void>>()
  /** Whether the learner told this window to list replays of another library, which a reload brings; no run starts until then ({@link SavedReplays.showMoved}). */
  private isReloadAwaited = false
  /** What the last failed archive write threw, once {@link persistArchive} reported it on the `history-not-saved` line; {@link action} compares a failure with it so that a write failure seen through a forced checkpoint is not reported a second time on the `archive` line. */
  private lastReportedArchiveWriteFailure?: { error: unknown }
  /** The files this reader listed for the removal by hand of saved studies in a window without a Trash, by study. {@link SavedStudyRemoval.studyRemoval} holds one answer at a time, and each pane asks for the entry it has chosen: the lists are kept apart from it, so one pane's request does not take another pane's list away. */
  private readonly listedStudyFiles = new Map<string, string[]>()
  /** Studies this window moved to the system Trash; a position save still queued for one of them writes nothing. */
  private readonly removedStudyIds = new Set<StudyId>()
  private readonly errors = new Map<ReaderErrorKind, string>()
  /** Codebook pane tabs an earlier extension host left in this window, as {@link rememberInheritedPanes} saw them, each with the key it is found again by ({@link learnerTabKey}) once Cursor built its object anew. {@link followRebuiltInheritedPanes} keeps them current: a tab that left the tab model drops out, and its successor is noted (Cycle 0046 FX-D1-2). Asked through {@link isInheritedPaneTab}, which follows them first, so a tab of the current tab model, the only kind any reader asks about, is found here alone (Cycle 0046 P2S2). */
  private readonly inheritedPaneKeys = new Map<vscode.Tab, string>()
  private readonly documents = new Map<string, string>()
  /** Public provider notifications retain the selected native input while {@link renderSelection} changes live or historical captured bytes. */
  private readonly sourceChanges = new vscode.EventEmitter<vscode.Uri>()
  /** Opaque native display, separate from every canonical captured hash URI; pinned copies stay frozen before a successor is allocated. */
  private sourceView?: { uri: vscode.Uri; studyId: StudyId }
  private sourceIdentity?: vscode.TextEditorDecorationType
  private app?: vscode.WebviewPanel
  /** First-group source retained across initial pane registration; preparation uses it only to prove native main-part focus, never to infer keyboard ownership. */
  private applicationPreparationSource?: vscode.TextEditor
  /** Main-group receipt shared by explicit entry, live acquisition and replay; only a newly allocated group may be locked or retired. */
  private applicationGroup?: {
    identity: symbol
    layout: unknown
    /** Original side-by-side layout prepared for this group; explicit Restore resets {@link layout} back to this default. */
    defaultLayout?: unknown
    count: number
    /** A retained panel may share an original group after Return; that group is never an allocated cleanup target. */
    parked?: boolean
    /** Explicit reentry preserves later learner placement without granting hidden background reveals or allocated-group cleanup. */
    manual?: boolean
    /** An accepted move may still owe retirement of its former, newly allocated empty group. */
    retiringIdentity?: symbol
  }

  /** Forwards to {@link LeftoverGroups.applicationGroupMarkerWriter}, where this member's body stands; the tests read, call or replace it here. */
  get applicationGroupMarkerWriter(): LeftoverGroups['applicationGroupMarkerWriter'] {
    return this.leftoverGroups.applicationGroupMarkerWriter
  }
  /** Restricts native identity shifts to the exact issued allocation or allocated-group removal. */
  private applicationGroupChange?:
    { kind: 'insert' } | { kind: 'remove'; identity: symbol }
  private initialAppPlacement?: {
    panel: vscode.WebviewPanel
    column: vscode.ViewColumn | undefined
    registration?: { ready(): boolean; dispose(): void; error?: unknown }
    /** The window's only group while its lock is off for this registration ({@link ensureAppInQueue}); {@link settleInitialApp} gives the lock back. */
    unlockedGroup?: symbol
    /** The one return of that lock, which every caller of {@link settleInitialApp} waits for: a second lock command could undo the learner's unlock that came after the first. */
    relock?: Promise<void>
    /** How many callers of {@link settleInitialApp} wait for this registration now; one of them gives the lock back, so a Close reports a lock as not given back only while none waits ({@link noteLockOwedAtClose}). */
    waiters: number
  }
  private contextPanel?: vscode.WebviewPanel
  private liveComposition = false
  /** Counts the learner's test replay entries ({@link openNodeHistoryFromHost}) in the order they were made, so the latest one wins also while an earlier one still enters the summary composition (EN19, Cycle 0051). */
  private replayEntryRequest = 0
  /** Aborts when the latest test replay entry's ticket ({@link replayEntryRequest}) is superseded by a newer entry, a Return or a Close ({@link supersedeReplayEntries}), so an entry waiting for the work window's focus ends at once instead of holding the next entry's turn (Cycle 0052 task 40). */
  private replayEntryCancellation = new AbortController()
  /** `true` while {@link openNodeHistoryFromHost} enters the summary composition for a test replay that has not begun opening ({@link testReplayHoldsComposition}). */
  private hostOpeningTestReplay = false
  /**
   * The replay a closed reader keeps selected for its next Open Study Workspace while an entry for another replay opens; the Learning summary and the bottom panel receive no message that carries it ({@link publish}). It is released when the last entry in progress ends ({@link openNodeHistoryFromHost}, {@link nodeHistoryEntriesInProgress}) or at {@link close}, and the hold is bound to the retained selection (its open token), so it holds nothing once any history, the same replay included, is adopted.
   */
  private heldBackReplay: { openToken: number | undefined } | undefined
  /** The editor's recent group and active text editor changes, for {@link PlacementReport.refusePlacement}'s report (F382). */
  private readonly placementEvents = new PlacementEventLog()
  /** The echo of the last presentation placement's source show, which reads each group and tab change as it arrives ({@link PlacementReport.notePlacementGroupEvent}, {@link PlacementReport.notePlacementTabEvent}) until it ends. */
  private armedSourceShowEcho: SourceShowEcho | undefined
  /** How many times the current pane of each owned kind reported a change of its active state ({@link notePlacementViewState}); a placement guard asks whether a pane reported after it took another own pane's group for the active one ({@link retainPresentationPlacement}). */
  private readonly paneViewStateReports = { Application: 0, Study: 0 }
  /** The active state each owned pane reported last, seeded when {@link bindApplicationPanel} or {@link bindContextPanel} binds it, so {@link notePlacementViewState} counts in {@link paneViewStateReports} only a report that changes it. */
  private readonly paneReportedActivity = new WeakMap<
    vscode.WebviewPanel,
    boolean
  >()
  /** The panes {@link bindApplicationPanel} and {@link bindContextPanel} bound that the editor has sent no view-state report of yet ({@link notePlacementViewState}): until then the extension host names a new pane active whatever group has the keyboard, so a placement guard reads such a pane from the tab model ({@link PlacementReport.paneActivityForPlacement}, Issue 398 Task 15). */
  private readonly panesAwaitingFirstReport = new WeakSet<vscode.WebviewPanel>()

  /** Forwards to {@link PlacementReport.documentsShownByCodebook}, where this member's body stands; the tests read, call or replace it here. */
  private get documentsShownByCodebook(): PlacementReport['documentsShownByCodebook'] {
    return this.placementReport.documentsShownByCodebook
  }
  /** The document URIs of the paused files ended runs left in front of their kept Application pane, each until its tab closes or the next run's attach reads it, so that attach can tell such a run tab from a learner's ({@link RunStopFiles.uncoverApplicationFromLeftoverStopTab}, Cycle 0132 task 8). */
  private readonly leftoverStopTabUris = new Set<string>()
  /** The debug sessions whose stop was read while the kept Application pane stood in front of its group ({@link RunStopFiles.noteApplicationFrontAtStop}), until the first frame of that session is reported ({@link RunStopFiles.noteStopFileCoveringApplication}) or its next stop is read ({@link RunStopFiles.noteApplicationFrontAtStop}); the stop tracker drops the id of a session that ended ({@link PresentationGuards}). */
  private readonly sessionsStoppedBehindApplication = new Set<DebugSessionId>()
  /** The same effects from their issue until the editor answered them, for the placement guards' window of Codebook's own effects ({@link PresentationGuards}, Issue 398 Task 21). */
  private readonly ownEffectAnswers = new OwnEffectAnswers()
  /**
   * The explicit Live intent {@link returnCurrentSelection} records for an open reader, so Open and cold reentry, also after a Close, prepare the chat layout before a runtime starts: the record that was current then, and whether it had stopped. A Close keeps it, and so does a Return that arranged nothing, since the selection either leaves follows the current run in Live; a run that starts after it and the stop of the current run end it ({@link isLiveCompositionRequested}, Cycle 0046 OCR1-8).
   */
  private liveCompositionRequest?: {
    record: StudyRecord | undefined
    stopped: boolean
  }
  private summaryComposition = false
  /** The places the Learning summary can stand in, and the one that shows it now. */
  private readonly summarySurfaces = new SummarySurfaces(
    createSummarySurfacesHost(this),
  )

  /** The place that shows the Learning summary now ({@link SummarySurfaces.current}): the only one whose messages the reader takes. */
  private get summaryView(): SummarySurface | undefined {
    return this.summarySurfaces.current()
  }

  /** Whether that place holds the summary's page. */
  private get summaryDocumentActive(): boolean {
    return this.summarySurfaces.holdsDocument()
  }

  // What the Learning summary's document last reported about the keyboard focus; the editor gives a webview view no focus state to read.
  private summaryHeldFocus = false
  /** Whether the Study pane's own document last reported that it has the keyboard (`pane-focus`, sent at its window's focus and blur events and once at load); `false` until a report, after a blur, and for a newly bound pane. {@link focusPaneForGridCommand} reads it to leave a pane alone that has the keyboard already. */
  private studyPaneReportsKeyboard = false
  /** The current bottom document's real input report; {@link loadPlayback} preserves that keyboard through native Summary reveals. */
  private momentsReportsKeyboard = false
  // The wait for a hidden summary's report that it lost the focus; see {@link releaseHiddenSummaryFocus}.
  private summaryFocusRelease?: ReturnType<typeof setTimeout>
  // Set while Show Variables runs its commands: Run and Debug takes the focus on purpose then, also where its view hides the summary.
  private isShowingNativeVariables = false
  private liveEntryRunId?: string
  /**
   * The tab outside the text editors and the Study panes that had the keyboard when the editor last showed one (Cursor's Agent chat as a tab of another editor part), kept by {@link sampleKeyboardOutsideEditors} for {@link PauseKeyboard.returnsKeyboardToChatAtPause}: `giveBack` is what {@link retainForeignTabFocus} answered then, and `leftAtMs` the moment a text editor or a Study pane became active afterwards. `pause` is set from a stack frame of the editor's debugger until the next frame or the end of the pause ({@link judgeKeyboardAtPauseBegin}, {@link judgeKeyboardAtPauseEnd}): `openedByDebugger` names the document the debugger had opened with the keyboard when the frame was reported, `undefined` when no text editor was active then, and `state` says whether the reader's one return of that pause is still owed (`'unsettled'`), running (`'settling'`, {@link PauseKeyboard.owedPauseOf}) or done (`'settled'`). The whole record is `undefined` while a text editor or a Study pane is known to have the keyboard, which is also what a side-view chat reads as.
   */
  private keyboardOutsideEditors?: {
    giveBack: NonNullable<ForeignTabFocusReturn>
    leftAtMs?: number
    pause?: KeyboardPauseOfRecord
  }
  /** The keyboard hand-over of every debug session's current stop: armed by {@link noteStopOf}, done once {@link handOverStopKeyboard} gave the paused file the keyboard, idle when the session goes on. */
  private readonly stopHandOver = new StopKeyboardHandOver()
  /** The debug sessions whose adapter reported a stop ({@link debugStopOf}) that the editor has not reported as a stack frame yet, each with what {@link noteStopOf} noted of that stop; {@link cameWithStop} takes a session out again, and so does {@link forgetSession}. */
  private readonly announcedStops = new Map<DebugSessionId, StopNote>()
  private readonly presentationGuards = new PresentationGuards(
    createPresentationGuardsHost(this),
  )

  /** The moment each followed debug session was last seen to go on (the editor's resume or step request, or the adapter's `continued` event), kept while it runs: {@link noteSessionWentOn} sets it, the session's next stop and its end take it out. {@link PauseKeyboard.cameBeforeFocusPass} reads from it how soon the editor can pass the focus on from that session. */
  private readonly sessionsWentOnAtMs = new Map<DebugSessionId, number>()
  /** The debug sessions that started while this reader existed and have not ended, whose adapter's messages it therefore sees ({@link followStopsOf}); {@link forgetSession} takes a session out when it ends. A session that started before the reader has none to tell a stop from a selected frame. */
  private readonly followedSessions = new Set<DebugSessionId>()
  /** The preview tabs the editor's debugger opened for the stops of Codebook's runs; {@link closeRunPreviewColumn} takes away the column they stand in alone once a replay shows. */
  private readonly runStopPreviews = new RunStopPreviews(
    (tab) =>
      tab.input instanceof vscode.TabInputText ? tab.input.uri : undefined,
    (group) => this.editorGroupIdentities.get(group),
  )
  /** Whether the stack frame the editor reports now came with a stop of the debugger, which can open the paused file with the keyboard when its focus preference is enabled; `false` for a frame the learner selected in the Call Stack view and for one the editor brought to the front later by itself, whose file the editor opens without the keyboard, and while no frame is reported. Set by {@link judgeKeyboardAtStackItemChange}. */
  private frameCameWithStop = false
  /** Whether the learner gave a sign of working in the active text editor since the editor reported a frame whose file it opened without the keyboard ({@link noteLearnersSignAtFrame}): a pane or the captured source that covers that editor then takes the keyboard as at a stop. `false` at every new stack item ({@link judgeKeyboardAtStackItemChange}). */
  private learnerChoseEditorAtFrame = false
  /** The moment the learner last clicked or pressed a key in the active text editor ({@link noteLearnersSelection}); read while no frame is shown, where it counts for {@link LEARNER_SIGN_FRESH_MS} ({@link PauseKeyboard.workedInEditorJustNow}). */
  private learnerWorkedInEditorAtMs?: number
  /** The moment a confirmed presentation change last ended with the captured source as the active text editor ({@link noteSourceKeyboardPlacement}): Codebook's own placement, not the learner, gave it the keyboard then. {@link isCodebooksSourceKeyboard} compares it with the learner's last sign (row 642). */
  private sourceKeyboardPlacedAtMs?: number
  /** Says that the learner's last move the editor reported, while Codebook moved no focus, made the captured source the active text editor ({@link endSourceKeyboardPlacementAtLearnersMove}): a known place for {@link PreparationKeyboard.knowsLearnersPlace} while that source stays the active text editor (row 654). */
  private learnerMovedToSource = false
  private moments?: vscode.WebviewView
  private viewport?: BrowserViewport
  private leaseId?: string
  private outline?: vscode.TreeView<RetainedStudySelection['itemId']>
  private readonly treeChanges = new vscode.EventEmitter<
    RetainedStudySelection['itemId'] | undefined
  >()
  private readonly disposables: vscode.Disposable[] = []
  private highlight?: vscode.TextEditorDecorationType
  private sourceUri?: vscode.Uri
  /** Source currently being shown by {@link renderSelection}, before its committed {@link sourceUri} is published. */
  private pendingSourceDisplay?: {
    uri: vscode.Uri
    revision: number
    lifetime: number
  }
  private sourceGroup?: vscode.TabGroup
  private opened = false
  private sourceEntryPending = false
  /** The pending cold entry's cancellation and the moment its reservation ends, so a successor of an abandoned entry can wait for it. */
  private sourceEntry?: {
    signal?: AbortSignal
    release(): void
    released: Promise<void>
  }
  private closingValue = false
  private closingPromise?: Promise<void>
  private arranging?: Promise<unknown>
  /** Whether a Read ({@link readStudyPane}) maximized an editor group and no command of the reader has left that maximization since; {@link close} then ends it, so a closed workspace leaves no maximized group behind. */
  private maximizedByRead = false
  /** The main editor's layout as it stood before the first arrangement of the Open that opened this reader, with the learner's tabs of each of its groups ({@link noteLayoutBeforeOpen}); {@link giveLayoutOfBeforeOpenBack} applies it at the end of {@link close} when the groups are still those. `undefined` while the reader is closed, and when a close gave it back or found other groups. */
  private layoutBeforeOpen?: { layout: unknown; groups: string[][] }
  /** Stable identity of the Context group an accepted native reservation actually created; only this group can retire at recording/live entry. */
  private readerCreatedContextGroup?: symbol
  /** Actual source-derived reservation retired by {@link retireSourceDerivedGroup}; an original or replacement learner group never inherits it. */
  private sourceDerivedGroup?: { identity: symbol; column: vscode.ViewColumn }
  /** A Context destination absent immediately before panel creation; {@link sealCreatedContextPanelGroup} seals its identity only after confirmed native placement. */
  private pendingCreatedContextColumn?: vscode.ViewColumn
  /** Identity and panel lifetime of the pending created group; native replacement invalidates these before a retry can seal another group at the same column. */
  private pendingCreatedContextGroup?: symbol
  private pendingCreatedContextPanel?: vscode.WebviewPanel
  /** The main editor's layout as {@link MaximizedRead.rememberSideBarsBeforeRead} read it when the reading began that is on now ({@link maximizedByRead}), before anything was hidden or maximized; `undefined` when that read failed or another editor part may have answered. Read only while a reading is on: a Read without a measurement and an Enlarge that begins during the reading keep it as the sizes of before their Expand ({@link expandKeepingGroupSizes}). */
  private layoutBeforeReading?: unknown
  /** The main editor's layout of before the first Expand the reader ran for a Read or an Enlarge since the groups last had their own sizes ({@link expandKeepingGroupSizes}): the editor's Expand leaves every other group at its minimum size, and {@link giveGroupSizesBackAfterExpand} applies this layout when a Close ends the enlargement, when a Restore ends it and arranges nothing, and when the Read or the Enlarge is refused after its Expand. A later Expand keeps it, so the sizes of before the first of several Reads and Enlarges come back. `undefined` while no Expand of the reader's is owed for: after the sizes were given back, after an arrangement or the Restore of an Enlarge applied its own layout, and when the layout of before could not be read or was not known to be the main editor's. */
  private groupSizesBeforeExpand?: unknown
  /** How often {@link readMainEditorGrid} gave the main editor the keyboard to measure it; {@link retainForeignTabFocus} compares it, because Cursor does not report every focus a pane takes beside the chat. */
  private mainEditorFocusBorrows = 0
  /** How often {@link focusApplicationSourceGroup} focused the main editor's first group for an Application preparation's new group; {@link performPresentation} compares it with {@link mainEditorFocusBorrows} for a refusal that comes after either (Cycle 0046 row 718). */
  private applicationFocusBorrows = 0
  /** How often {@link RunStopFiles.prepareStopFileDestination} ran the focus command of the group beside the Application, the stop files' destination; {@link retainForeignTabFocus} compares it with the count it saw before an arrangement, because that focus is one more place where Codebook itself leaves the keyboard beside the chat (Cycle 0134 N2). */
  private stopFileDestinationFocuses = 0
  /** How often {@link runFocusReturnCommand} gave Cursor's Agent chat its keyboard back (Focus Agent ran); {@link open} compares it before and after it waits for a run's Application preparation, because that preparation's return leaves no foreign tab for the entry to remember (Cycle 0134 N2 round 2). */
  private chatPartKeyboardReturns = 0
  /** The first group's front tab the last of those focus commands left in front ({@link PreparationKeyboard.frontTabOfFirstGroup}), noted once the borrow's own focus step ended and `undefined` until then; {@link PreparationKeyboard.assertKeyboardWhereBorrowLeftIt} compares the first group's front tab with it before a refused change gives the keyboard back (Cycle 0046 row 728). */
  private firstGroupFrontAtBorrow?: string
  /** How often {@link readMainEditorGrid} gave such a borrowed keyboard back itself, to the Study pane or the text editor that had it ({@link giveKeyboardBackBeyondMainEditor} among them); {@link ArticleLayout.captureRepositoryKeyboardReturn} compares it with {@link mainEditorFocusBorrows}, since an agent's cold Wiki is created in front of that editor afterwards and hides it (Cycle 0046 row 719). */
  private mainEditorFocusReturns = 0
  /** Positive host-lifetime discovery retained by {@link chatFocusCommand}; absent commands remain discoverable later. */
  private registeredChatFocusCommand = false
  /** The main layout Codebook confirmed last, read and written as {@link layoutReceipt}. */
  private confirmedLayoutReceipt?: {
    mode: 'study' | 'repository' | 'study-reentry'
    signature: string
    groups: { group: vscode.TabGroup; column: vscode.ViewColumn }[]
    panes: StudyPanePositions
    sourceTargetColumn?: vscode.ViewColumn
    pendingPanes?: StudyPanePositions
  }
  /** The main layout Codebook confirmed last: its signature (the layout's JSON), the groups and their columns, and the panes' positions; `undefined` while no layout is confirmed. */
  private get layoutReceipt(): StudyWorkspace['confirmedLayoutReceipt'] {
    return this.confirmedLayoutReceipt
  }
  /** Keeps a newly confirmed layout and lets the Application group record follow it ({@link LeftoverGroups.recordStudyGroups}, finding 599); every arrangement, Return, Restore and reentry that confirms a layout writes it here. */
  private set layoutReceipt(receipt: StudyWorkspace['confirmedLayoutReceipt']) {
    this.confirmedLayoutReceipt = receipt
    // A dropped receipt leaves the widths standing: the column change that dropped it still asks who chose them.
    if (receipt) this.confirmedColumns = JSON.parse(receipt.signature)
    this.leftoverGroups.recordStudyGroups()
  }
  /** The main layout Codebook confirmed last, kept when {@link layoutReceipt} is dropped and until {@link close}; {@link ApplicationEditorGroup.shareColumnsAfterChange} tells by it whether the learner sized the columns since. */
  private confirmedColumns: unknown
  private readonly presentationReceipts = new PresentationReceipts(
    createPresentationReceiptsHost(this),
  )

  private enlargedLayoutReceipt?: {
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>
    mode: PresentationMode
    expandedSignature: string
  }
  private repositoryLayoutOrigin?: {
    origin: NonNullable<StudyWorkspace['repositoryOrigin']>
    navigation?: number
    layout: unknown
    groups: NonNullable<StudyWorkspace['layoutReceipt']>['groups']
    preservesOtherParts: (mainCount: number) => boolean
  }
  private repositoryLayoutRestored?: {
    signature: string
    studyLayout: unknown
    groups: NonNullable<StudyWorkspace['layoutReceipt']>['groups']
    before: StudyPanePositions
    after: StudyPanePositions
  }
  private readonly editorGroupIdentities = new WeakMap<
    vscode.TabGroup,
    symbol
  >()

  /** Forwards to {@link OutputTerminalColumn.ownedOutputTerminalGroups}, where this member's body stands; the tests read, call or replace it here. */
  private get ownedOutputTerminalGroups(): OutputTerminalColumn['ownedOutputTerminalGroups'] {
    return this.outputTerminalColumn.ownedOutputTerminalGroups
  }
  /** Reused Application group identities Codebook itself unlocked and has not yet confirmed re-locked so a subsequent run does not reject an already-unlocked group under Cursor stale chat focus. */
  private readonly unlockedReusedApplicationGroups = new Set<symbol>()
  /** Tracked identities of groups proven to belong to the main editor part so output-terminal grid measurement never borrows a floating editor window even beside a Chat group. */
  private readonly knownMainEditorGroupIdentities = new Set<symbol>()
  /** An empty column of Codebook's that is the main editor's only group, which no close removes, and may be locked: an earlier window's ({@link retireProvenLeftoverGroup}, {@link noteLoneColumnOfRecord}) or this window's own ({@link retireEmptyOwnedGroup}); a run's output takes it ({@link OutputTerminalColumn.placeOutputColumn}). */
  private loneLeftover?: symbol
  /** The output terminals of runs that are over; each stands until the learner closes it, or the next run or a replay takes the left column. */
  private readonly keptOutputs = new KeptRunOutputs()
  /** How wide the editor area was as the last replay's Learning summary came to the front of its side bar; `undefined` before and where the editor gave no width ({@link hasSideBarClosedSinceSummary}). */
  private widthBesideSummaryPx?: number
  /** Whether a replay opened the bottom panel for its controls, so the next run may close it. */
  private readonly replayPanel: ReplayBottomPanel = new ReplayBottomPanel({
    isShown: () => Boolean(this.moments?.visible),
    // Only a page can answer: a pane nobody wrote one for ({@link giveNewPaneItsPage}) is not asked.
    hasPane: () => Boolean(this.app?.visible && this.app.webview.html),
    readPaneHeight: async () => (await this.readApplicationSize())?.heightPx,
    hasKeptClaim: () =>
      this.context.workspaceState.get<unknown>(REPLAY_PANEL_CLAIM_KEY) === true,
    keepClaim: (isReplays) => this.keepReplayPanelClaim(isReplays),
    heightSettled: () => this.replayPanelHeight.settled(),
    claimed: () => this.replayPanelHeight.noteClaimed(),
  })
  /** How low that panel is made for the replay's controls, and the height it gets back. */
  private readonly replayPanelHeight = new ReplayPanelHeight(
    createReplayPanelHeightHost(this, this.replayPanel),
  )
  /** Empty right-hand stop-destination groups created by `createOutputTerminalStopDestination` whose main-editor membership transfers to their fresh replacement identity when Cursor replaces wrappers on first file open. */
  private readonly outputTerminalStopDestinationIdentities = new Set<symbol>()
  /** Borrowed Column-2+ text editor focused during main-editor grid measurement beside an owned Column-1 output terminal so `retainForeignTabFocus` recognizes it across column shifts and returns keyboard focus to Cursor Agent chat. */
  private borrowedSourceAtMeasurement?: {
    readonly groupIdentity: symbol | undefined
    readonly viewColumn: vscode.ViewColumn
    readonly uri: string
  }
  private readonly webviewCloseRevisions = new Map<string, number>()
  private disposed = false
  private lifetime = 0
  /** The number of the reader's latest {@link open}; an earlier open that resumes later compares against it. Not the number a pane gives its open request. */
  private readerOpenNumber = 0
  /** The Study-pane control request (Click, Continue, Stop) in its control section, which refuses another one and the presentation; each request ends only its own ({@link action}). A Click ends its section early while the learner answers its operation's question ({@link clickNextAction}). */
  private busy: symbol | undefined
  /** Whether the Study pane's Click waits for the learner's answer to its operation's question: the pane offers no second Click meanwhile, and Stop stays available. */
  private clickAwaitsLearner = false
  private saving = false
  private loading = false
  private revision = 0
  private sourceRevision?: number
  private historyRequest = 0
  /** Counts the refused controls reported so far; a pane message that was already being handled when a control was refused does not retire that newer refusal. */
  private controlRefusals = 0
  /** Counts the saved studies and Node test histories the learner chose; a removal reads it to tell a choice made meanwhile from other actions that only take a {@link historyRequest} number. */
  private studyChoices = 0
  /** What {@link studyChoices} counted as the reader closed, and at the window's start, when the reader remembers the study of the window before. A study chosen in the bottom panel since then is shown there ({@link keepsClosedSelection}). */
  private studyChoicesAtClose = 0
  private repositoryNavigation?: number
  /** Keeps {@link message} on the exact validated Wiki observation until a newer learner choice or reader lifetime retires it. */
  private repositoryObservation?: Pick<
    BookObservationBinding,
    'studyId' | 'observationId'
  > & { lifetime: number; selectionRevision: number }
  private repositoryRecordingOpen?: { studyId: StudyId; revision: number }
  private pendingHistory?: number
  /** The request number of a Node test history that is still opening; a removal's neighbour and a delete request give way to it like to {@link pendingHistory}. */
  private pendingNodeHistory?: number
  /** The study id of the Node test history that {@link pendingNodeHistory} is opening: only that replay's Application view reads as loading, so the replay still shown while another opens is left as it is (F143, F150). */
  private pendingNodeHistoryStudyId?: string
  /** Replies owed to the webviews whose open request started a Recording load that is still in flight; {@link flushDeferredOpenReplies} posts them when the load has ended. */
  private deferredOpenReplies: {
    webview: Pick<vscode.Webview, 'postMessage'>
    openRequest: PaneOpenRequest['openRequest']
  }[] = []
  private rendering: Promise<void> = Promise.resolve()
  /** The saved study the learner chose while the editor area was hidden (a maximized bottom panel): its panes are shown once the area is back, so the choice itself leaves the panel as it is. `arrange` is set when a live or summary composition was up, which the study replaces through {@link open}. */
  private studyAwaitingEditorArea?: {
    selectionRevision: number
    arrange: boolean
  }
  /** The layout request {@link showStudyAwaitingEditorArea} sent and the editor has not answered yet, with the time it was sent: a later tick sends no second one, and none within {@link STUDY_EDITOR_AREA_LOOK_INTERVAL_MS}. */
  private editorAreaLook?: { sentAtMs: number; answer?: Promise<boolean> }
  private refreshing?: Promise<void>
  private timer?: ReturnType<typeof setInterval>
  private lastRendered?: {
    revision: number
    itemId: RetainedStudySelection['itemId']
    snapshotUri?: string
    presentationRevision?: number
    presentationControlRevision?: number
    presentationMode?: PresentationMode
  }
  private lastSelectionKey?: string
  /** The selection whose last source render failed; {@link renderSelection} lets the next refresh render it once more and, after a second failure in a row, leaves it to Retry or another selection. */
  private failedSelectionKey?: string
  private lastApplicationKey?: string
  private lastPublished?: string
  private outlineRendering: Promise<void> = Promise.resolve()
  private lastOutlineSelection?: RetainedStudySelection['itemId']
  private lastOutlineModelKey?: string
  private presentationId = randomUUID()
  private presentationControlRevision = 0
  private readerSelectionRevision = 0
  /** Who asked for the Live Return that is running ({@link returnCurrentSelection}): `'agent'` for codebook_return_current, `'learner'` for the Study pane's control; `undefined` while none runs. */
  private returningCurrentValue: PresentationRequester | undefined
  /** The sentence an agent's Live Return owes when its end gives the remembered tab nothing back ({@link owePreparationNotice}): `true` for {@link APPLICATION_GROUP_TOOK_KEYBOARD_MESSAGE}, `false` for {@link APPLICATION_GROUP_MAY_HAVE_KEYBOARD_MESSAGE}, `undefined` when none is owed. */
  private preparationNoticeOwed: boolean | undefined
  /** Whether the last Application preparation that left the keyboard in its new group focused an editor group itself, kept while its sentence stayed untold because it was told once in the session already ({@link tellPreparedApplicationKeyboard}); an agent's Study selection that entered a replay or a live run tells its own sentence then ({@link tellUntoldSelectionKeyboard}, row 640). `undefined` when no such preparation is untold. */
  private untoldPreparationKeyboard: boolean | undefined
  private presentationMode: PresentationMode = 'study-workspace'
  private requestedPresentation?: PresentationMode
  private presentationConfirmed = false
  private presentationReason?: string
  /** Greater than 0 while {@link open} arranges the panes of an entry: the placement guards then take the editor's report of another own pane as the active one for no change of the learner's (Cursor 3.27.22 after a reload). */
  private acceptingOwnPaneFocusReports = 0

  private presentationTransitionValue?: {
    id: string
    cancellation: AbortController
    runtimeIdentity?: string
  }
  /** The workspace as {@link ApplicationRegistration}, the wait of {@link ensureApp} for the editor's tab, sees it. */
  private readonly applicationRegistrationHost =
    createApplicationRegistrationHost(this)
  /** The workspace as {@link StudyArrangement}, one arrangement of {@link arrange}, sees it. */
  private readonly studyArrangementHost = createStudyArrangementHost(this)
  private readonly readerControls = new ReaderControls(
    createReaderControlsHost(this),
  )
  /** The workspace as {@link ReaderEntry}, one entry of {@link open}, sees it. */
  private readonly readerEntryHost = createReaderEntryHost(this)
  /** The workspace as {@link MainEditorMeasurement}, one measurement of {@link readMainEditorGrid}, sees it. */
  private readonly mainEditorMeasurementHost =
    createMainEditorMeasurementHost(this)
  /** The workspace as {@link PresentationChange}, one change of {@link performPresentation}, sees it. */
  private readonly presentationChangeHost = createPresentationChangeHost(this)
  /** The workspace as {@link PresentationPlacement}, one placement of {@link placePresentation}, sees it. */
  private readonly presentationPlacementHost =
    createPresentationPlacementHost(this)
  private readonly studyMessages = new StudyMessages(
    createStudyMessagesHost(this),
  )
  private readonly paneMessages = new PaneMessages(createPaneMessagesHost(this))
  /** The replay of a chat that waits for the learner's press on Open Replay, as every surface of Codebook shows it. */
  private readonly awaitedReplay = new AwaitedReplay(
    createAwaitedReplayHost(this),
  )
  private readonly capturedSourceReturn = new CapturedSourceReturn(
    createCapturedSourceReturnHost(this),
  )

  private presentationOperationValue?: Promise<PresentationState>
  /** When and by which method each marker that refuses a control was set ({@link noteMarker}), for the diagnostic of {@link assertPresentationIdle}. */
  private readonly markerSetAt = new Map<
    string,
    { atMs: number; owner: string }
  >()

  private get closing(): boolean {
    return this.closingValue
  }
  private set closing(value: boolean) {
    this.noteMarker('closing', value)
    this.closingValue = value
  }
  private get returningCurrent(): PresentationRequester | undefined {
    return this.returningCurrentValue
  }
  private set returningCurrent(value: PresentationRequester | undefined) {
    this.noteMarker('returningCurrent', value !== undefined)
    this.returningCurrentValue = value
  }
  private get presentationTransition(): StudyWorkspace['presentationTransitionValue'] {
    return this.presentationTransitionValue
  }
  private set presentationTransition(
    value: StudyWorkspace['presentationTransitionValue'],
  ) {
    this.noteMarker('presentationTransition', value !== undefined)
    this.presentationTransitionValue = value
  }
  private get presentationOperation(): Promise<PresentationState> | undefined {
    return this.presentationOperationValue
  }
  private set presentationOperation(
    value: Promise<PresentationState> | undefined,
  ) {
    this.noteMarker('presentationOperation', value !== undefined)
    this.presentationOperationValue = value
  }

  /**
   * Remembers when and by which method a control-refusing marker was set, and forgets it when it is cleared; called by the setters of {@link closing}, {@link returningCurrent}, {@link presentationTransition} and {@link presentationOperation}.
   * @param name - The marker's field name.
   * @param isSet - Whether the assignment sets the marker (`true`) or clears it (`false`).
   * @example this.noteMarker('presentationTransition', true)
   */
  private noteMarker(name: string, isSet: boolean): void {
    if (!isSet) {
      this.markerSetAt.delete(name)
      return
    }
    // Frames: Error, noteMarker, the setter, then the method that assigned; when that method moved into a part, the part's host setter stands in between and the part's method names the owner as the workspace method it was.
    const frames = new Error().stack?.split('\n') ?? []
    const frame = isWorkspaceHostSetterFrame(frames[3] ?? '', frames[2] ?? '')
      ? (frames[4] ?? '')
      : (frames[3] ?? '')
    this.markerSetAt.set(name, {
      atMs: performance.now(),
      owner:
        /at (?:async )?(\S+)/
          .exec(frame)?.[1]
          ?.replace(
            /^(?:CapturedSourceReturn|PresentationReceipts|ReplayOpening|PresentationGuards)\./,
            'StudyWorkspace.',
          ) ?? 'unknown',
    })
  }

  /**
   * The controller's control revision at the start of the recording load that has not reached its first ready position, from the load's start until that position, which retires a replay control's reported failure; `undefined` while no load awaits one.
   * It binds the load to the controller request it serves: only that request may place the recorded source for the learner's own load ({@link learnerLoadPlacesRecordedSource}). A failed load keeps it, but no request after the failure has the same revision (a seek, a newer open, a pause and a hide take another one), so the failure and a cancellation end the learner's permission without a flag of their own.
   */
  private replayLoadRevision?: number

  /**
   * Whether a recording load awaits its first ready position; {@link ReplayOpening.loadPlayback} sets it through the host when a load starts, and the playback controller's `changed` callback clears it at that position.
   * Setting it binds the load to the controller's current request ({@link replayLoadRevision}).
   */
  private get replayLoadAwaitingReady(): boolean {
    return this.replayLoadRevision !== undefined
  }

  private set replayLoadAwaitingReady(awaiting: boolean) {
    this.replayLoadRevision = awaiting
      ? (this.playback?.state().revision ?? 0)
      : undefined
  }

  /** The ledger write {@link saveShownRecordingSelection} started for the recording shown last; the playback controller's position save waits for it, so an unbounded {@link PlaybackController.settle} (tests, {@link PlaybackController.dispose}) ends after it, and {@link openLearningReplay} awaits it after its bounded one. It never rejects. */
  private shownRecordingSelectionSaved: Promise<void> = Promise.resolve()
  /** The playback presentation revision of the read that {@link open}'s reveal restarted, for {@link loadPlayback}: that read leaves the arrangement to the entry. */
  private recordingRevealedByEntry?: number
  private presentationWrite?: Promise<void>
  /** How many of Codebook's own placements are under way: a presentation change's ({@link performPresentation}), an Application group's reservation ({@link ApplicationEditorGroup.reserveApplicationGroup}) and an article Return's queued work ({@link whilePlacing}). Each counts itself in and out ({@link beginPlacing}), so one that ends while another goes on leaves the other counted (Cycle 0046 AD27). */
  private placementsUnderWay = 0
  private presentationEditorScope?: {
    signal: AbortSignal
    lifetime: number
    mainCount: number
    overlappingPanes: Map<
      string,
      { column: vscode.ViewColumn; tabCount: number; previewCount: number }
    >
  }
  private presentationMovedFocus = false
  /**
   * Whether the running presentation change, Return to current pause, entry or arrangement of the live or recording panes was refused for a learner's newer input; {@link yieldFocusToLearner} sets it. Its refusal then gives no borrowed keyboard back, not even to a chat. Who clears it and who reads it:
   * - {@link performPresentation} clears it when it begins and when it ends, and reads it at its refusal (Cycle 0046 rows 728 and 732).
   * - {@link returnCurrentSelection} clears it when it begins, and at its end reads it and clears it before {@link finishCurrentReturn} (row 735).
   * - {@link open}, for an entry that owns its chat return, clears it when it begins and when it ends, and reads it at its refusal (row 736).
   * - The composition branch of {@link admitPresentation} clears it at its admission and at its end; {@link returnForeignFocusAfterFailure}, the failure path of that branch, only reads it (row 738).
   */
  private presentationYieldedToLearner = false
  private presentationPoseRequest?: PresentationPoseCapture
  private presentationPose?: PresentationPose
  private presentationPoseRestored?: string
  /** The column of a run's output terminal: its place, its lock, its width and its removal. */
  private readonly outputTerminalColumn = new OutputTerminalColumn(
    createOutputTerminalColumnHost(this),
  )
  /** The Application's editor group: its preparation, its place and its lock. */
  private readonly applicationEditorGroup = new ApplicationEditorGroup(
    createApplicationEditorGroupHost(this),
  )
  /** The learner's keyboard while the Application's group is prepared. */
  private readonly preparationKeyboard = new PreparationKeyboard(
    createPreparationKeyboardHost(this),
  )
  /** The groups Codebook records for the window after a reload, and what an earlier window left of them. */
  private readonly leftoverGroups = new LeftoverGroups(
    createLeftoverGroupsHost(this),
  )
  /** The files the debugger opens at a run's stops, and the group they open in. */
  private readonly runStopFiles = new RunStopFiles(createRunStopFilesHost(this))
  /** What a close of the Study workspace, or the end of a run without one, does to the editor. */
  private readonly workspaceClosing = new WorkspaceClosing(
    createWorkspaceClosingHost(this),
  )
  /** The removal of a saved study or replay, from the learner's question to what is shown next. */
  private readonly savedStudyRemoval = new SavedStudyRemoval(
    createSavedStudyRemovalHost(this),
  )
  /** The moments of a replay without a page: what each one shows, its place on disk and its source. */
  private readonly nodeReplayMoments = new NodeReplayMoments(
    createNodeReplayMomentsHost(this),
  )
  /** The Wiki article's editor layout, and the way back to it. */
  private readonly articleLayout = new ArticleLayout(
    createArticleLayoutHost(this),
  )
  /** The keyboard at a pause of the run: the chat's, the learner's or the paused file's. */
  private readonly pauseKeyboard = new PauseKeyboard(
    createPauseKeyboardHost(this),
  )
  /** Codebook's own editor commands, noted, and the report of a refused placement. */
  private readonly placementReport = new PlacementReport(
    createPlacementReportHost(this),
  )
  /** The maximized editor area of Read and Enlarge, with the side bars it hides. */
  private readonly maximizedRead = new MaximizedRead(
    createMaximizedReadHost(this),
  )
  /** The place of the Learning summary: its own entry of the side bar, and what stands in front of it. */
  private readonly learningSummaryPlace = new LearningSummaryPlace(
    createLearningSummaryPlaceHost(this),
  )
  /** The replays that were opened and still bring their recorded values to the front. */
  private readonly openIntents = new ReplayOpenIntents(
    createReplayOpenIntentsHost(this),
  )
  /** A layout the learner gave the Application and its source by hand. */
  private readonly manualApplicationLayout = new ManualApplicationLayout(
    createManualApplicationLayoutHost(this),
  )
  /** The source editor whose focus a measurement of the main editor borrows. */
  private readonly measurementBorrow = new MeasurementBorrow(
    createMeasurementBorrowHost(this),
  )

  constructor(
    private readonly context: WorkspaceContext,
    private readonly controls: {
      connect(): Promise<void>
      returnToRepository?(
        selection: RepositorySelection,
        preserveNativeInput: boolean,
      ): Promise<void>
      openArticle?(selection: RepositorySelection): Promise<void>
      /** Tells whether the Wiki reader of this host owns its Repository Wiki panel; a Wiki tab seen while it does not is an earlier host's. */
      repositoryWikiOpen?(): boolean
      /** Tells whether the Wiki reader's panel is the active editor; a Wiki tab the editor names while its panel is not active stands under another editor part's chat input (row 680). */
      repositoryWikiActive?(): boolean
      /** `true` for the reader the extension's activation makes: it closes the empty groups an earlier window left as it is made ({@link LeftoverGroups.retireLeftoversAtStart}). */
      closesLeftoversAtStart?: boolean
      /** Tells the Learning Library view that the saved studies, or what the learner marked as understood in them, may have changed. */
      savedReplaysChanged?(change: SavedReplaysChange): void
    },
    /** The archives the reader this one replaces could not save ({@link releaseUnsavedStudies}); this reader shows "History not saved: …" for those of its library and writes them at Retry storage / refresh. */
    handedOverArchives: readonly UnsavedStudyArchive[] = [],
    /** The clock of the recorded-source slot's deadlines; a test injects its own, as the playback controller's `now` is injected. */
    private readonly slotTimers: DeadlineTimers = REAL_DEADLINE_TIMERS,
  ) {
    this.handedOverArchives = [...handedOverArchives]
    this.readPresentationPreference()
    this.disposables.push({
      dispose: (): void => this.savedReplays.dispose(),
    })
    this.installReaders()
    // Activation constructs the reader before this host creates any pane, so every Codebook pane in the window now is an earlier host's.
    this.rememberInheritedPanes()
    void this.leftoverGroups.retireLeftoversAtStart()
  }

  /** Forwards to {@link PresentationReceipts.studyLayout}, where this member's body moved (Cycle 0094 task 13). */
  private studyLayout(): ReturnType<PresentationReceipts['studyLayout']> {
    return this.presentationReceipts.studyLayout()
  }

  /** Forwards to {@link PresentationReceipts.studyGroupCount}, where this member's body moved (Cycle 0094 task 13). */
  private studyGroupCount(): number {
    return this.presentationReceipts.studyGroupCount()
  }

  /** Forwards to {@link PresentationReceipts.usesPreparedApplicationLayout}, where this member's body moved (Cycle 0094 task 13). */
  private usesPreparedApplicationLayout(): boolean {
    return this.presentationReceipts.usesPreparedApplicationLayout()
  }

  /** Forwards to {@link PresentationReceipts.presentationState}, where this member's body moved (Cycle 0094 task 13). */
  presentationState(): PresentationState {
    return this.presentationReceipts.presentationState()
  }

  /** Forwards to {@link PresentationReceipts.readPresentationState}, where this member's body moved (Cycle 0094 task 13). */
  readPresentationState(): Promise<PresentationState> {
    return this.presentationReceipts.readPresentationState()
  }

  /**
   * Returns an explicitly named historical reader to the current run after checking its visible content revision; MCP calls it before new input.
   * @param input - The named reader and the content revision the caller read.
   * @param requester - `'agent'` for the codebook_return_current tool's handler ({@link StudyService.returnToCurrent}), whose caller may have the learner typing in a chat view: the Live arrangement it prepares gives the keyboard to no place it cannot prove (row 612's rule for {@link returnCurrentSelection}).
   * A closed Study workspace has no native source to display: its Return only remembers the current run in Live as its selection ({@link returnCurrentSelection}, row 616), which the Study shows once it opens, and the answer is that state, closed and following the current run ({@link closedReaderReturnAnswer}, Cycle 0046 row 697).
   * @returns The reader's state, following the current run in Live; `state` is `'closed'` for a closed Study workspace.
   * @throws When the reader lifetime or its content revision changed, also by a Close while the Return ran, or an open reader's current source is not displayed afterwards.
   * @example await workspace.returnToCurrent({presentationId,expectedRevision:4}, 'agent')
   */
  async returnToCurrent(
    input: ReturnCurrentIntent,
    requester: PresentationRequester = 'learner',
  ): Promise<PresentationState> {
    this.assertPresentationIdle()
    const lifetime = this.lifetime
    await this.initialize()
    this.assertLifetime(lifetime)
    this.assertPresentationIdle()
    if (input.presentationId !== this.presentationId)
      throw new StudyError(
        'PRESENTATION_INSTANCE_GONE',
        'The named reader lifetime has ended.',
      )
    if (input.expectedRevision !== this.revision + this.readerSelectionRevision)
      throw new StudyError(
        'STALE_PRESENTATION',
        'The reader content changed. Read current presentation state before returning to live execution.',
      )
    // A Return supersedes every test replay entry still waiting for its turn, also one that finds the reader in Live already (Cycle 0052 task 12).
    this.supersedeReplayEntries()
    // A return can change the selection while native source rendering fails; report that partial state honestly.
    // A failed native source open leaves the selection current, so explicit retry must render it again.
    // A selected Node journal masks the live application even while the selection still follows the run.
    if (
      this.selectedNodeHistory ||
      !this.selection.follow ||
      this.browserReplayShown() ||
      this.selection.tab !== 'live' ||
      !this.liveComposition ||
      !this.sourceReady()
    )
      await this.returnCurrentSelection(requester)
    const state = this.presentationState()
    // A closed Study only remembers the current run, and a Close while the Return ran ended the named reader: neither displays a source (row 697).
    const closedReaderAnswer = this.closedReaderReturnAnswer(lifetime, state)
    if (closedReaderAnswer) return closedReaderAnswer
    if (
      !this.sourceReady() ||
      !state.reader.followingCurrentRun ||
      state.reader.contentTab !== 'live'
    ) {
      throw new StudyError(
        'EVIDENCE_UNAVAILABLE',
        'Current source is not displayed in the native reader. Inspect its error and retry explicitly.',
      )
    }
    return state
  }

  /**
   * Answers a Return Current that ran while no Study workspace of the named reader is open, before {@link returnToCurrent} asks for a displayed source, which only an open Study has (Cycle 0046 row 697).
   * A Study that was closed when the Return came only remembers the current run in Live as its selection ({@link returnCurrentSelection}, row 616), which the Study shows once it opens: that state is the answer. The learner's Close while the Return ran retired the reader the agent named (its lifetime and presentation identity, {@link close}), as an identity that ended before the Return is refused.
   * @param lifetime - The reader lifetime that admitted the Return.
   * @param state - The reader's presentation state right after the Return.
   * @returns
   * - The state, for a closed reader that remembers the current run ({@link isCurrentRunRememberedWhileClosed})
   * - `undefined` for an open reader, whose displayed source the caller checks
   * @throws A `PRESENTATION_INSTANCE_GONE` {@link StudyError} when the reader lifetime that admitted the Return has ended.
   * @example this.closedReaderReturnAnswer(lifetime, this.presentationState()) // => { state: 'closed', reader: { contentTab: 'live', followingCurrentRun: true, … }, … } for a Study that was closed
   */
  private closedReaderReturnAnswer(
    lifetime: number,
    state: PresentationState,
  ): PresentationState | undefined {
    if (lifetime !== this.lifetime)
      throw new StudyError(
        'PRESENTATION_INSTANCE_GONE',
        'The named reader lifetime has ended.',
      )
    return isCurrentRunRememberedWhileClosed(state) ? state : undefined
  }

  /** Forwards to {@link PresentationReceipts.replayControlAccepted}, where this member's body moved (Cycle 0094 task 13). */
  replayControlAccepted(): void {
    return this.presentationReceipts.replayControlAccepted()
  }

  /** Forwards to {@link PresentationReceipts.assertPresentationIdle}, where this member's body moved (Cycle 0094 task 13). */
  assertPresentationIdle(): void {
    return this.presentationReceipts.assertPresentationIdle()
  }

  /** Forwards to {@link PresentationReceipts.changePresentation}, where this member's body moved (Cycle 0094 task 13). */
  changePresentation(
    input: PresentationIntent,
    requester?: PresentationRequester,
    fromPane?: Parameters<PresentationReceipts['changePresentation']>[2],
  ): Promise<PresentationState> {
    return this.presentationReceipts.changePresentation(
      input,
      requester,
      fromPane,
    )
  }

  /** Tells whether a tab shows a captured source document of this workspace's reader; the one definition of ownership for every caller that closes such tabs or counts them as Codebook's own. It is false until {@link initialize} has created the library. @example vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => this.ownsCapturedSourceTab(tab)) */
  private ownsCapturedSourceTab(tab: vscode.Tab): boolean {
    return (
      this.library !== undefined &&
      this.isCapturedSourceInput(tab.input) &&
      tab.input.uri.authority === this.library.workspaceKey
    )
  }

  /** Tells whether a tab input is a captured source document of any workspace's reader: the part of {@link ownsCapturedSourceTab} that needs no library key, which {@link admitPresentation} asks before the library exists. @example this.isCapturedSourceInput(vscode.window.tabGroups.activeTabGroup.activeTab?.input) */
  private isCapturedSourceInput(input: unknown): input is vscode.TabInputText {
    return (
      input instanceof vscode.TabInputText &&
      input.uri.scheme === STUDY_SOURCE_SCHEME
    )
  }

  /**
   * Tells whether a tab input is the webview of a Codebook editor pane; asked of a tab by {@link unkeptPreview}, by {@link readStudyPane} while it waits for its pane's tab, by {@link isCodebookTabWithoutFocus}, by {@link isPaneTabWithoutOwner}, by the foreign-preview search of {@link readMainEditorGrid}, by {@link ensureApp}, {@link isApplicationCoveredByTab} and {@link hasUnownedPaneTab}, and by {@link open} while it waits for the Application pane's reveal.
   * The view type alone cannot tell a live pane from one an earlier extension host left behind; the caller decides that from the panels it owns.
   * @param input - The `input` of an editor tab.
   * @param kinds - The registered view types to match; every Codebook pane when none is given.
   * @returns `true` for a webview input whose view type {@link isCodebookPaneViewType} matches, `false` for any other input.
   * @example this.isCodebookPaneInput(tab.input, 'codebook.scopedBrowser', 'codebook.studyContext')
   */
  private isCodebookPaneInput(input: unknown, ...kinds: string[]): boolean {
    return (
      input instanceof vscode.TabInputWebview &&
      isCodebookPaneViewType(input.viewType, ...kinds)
    )
  }

  /**
   * Remembers every Codebook pane tab that is in the window while this host owns no pane of its kind: such a tab belongs to an earlier extension host. Called by the constructor, by {@link deadPaneTabs} and before this host creates a pane.
   * A view type cannot tell a live pane from a dead one, so a tab is known as dead only from the moment it was seen without an owner, and stays known after this host creates its own pane.
   * @example
   * ```ts
   * this.rememberInheritedPanes() // before vscode.window.createWebviewPanel('codebook.scopedBrowser', ...)
   * ```
   */
  private rememberInheritedPanes(): void {
    this.followRebuiltInheritedPanes()
    const ownsWorkspacePane = Boolean(this.app || this.contextPanel),
      ownsWikiPane = this.ownsRepositoryWikiPane()
    for (const tab of vscode.window.tabGroups.all.flatMap(
      (group) => group.tabs,
    ))
      if (this.isPaneTabWithoutOwner(tab, ownsWorkspacePane, ownsWikiPane))
        this.noteInheritedPaneTab(tab)
  }

  /**
   * Notes one tab as a pane an earlier extension host left, with the key it is found again by; called by {@link rememberInheritedPanes} and {@link followRebuiltInheritedPanes}.
   * @param tab - The dead pane's current tab.
   * @example this.noteInheritedPaneTab(tab)
   */
  private noteInheritedPaneTab(tab: vscode.Tab): void {
    this.inheritedPaneKeys.set(tab, this.learnerTabKey(tab))
  }

  /**
   * Says whether a tab is a pane an earlier extension host left; asked by {@link deadPaneTabs}, {@link isOwnPaneOrSourceTab} and {@link hasUnownedPaneTab}, after the notes were carried over a rebuilt tab model ({@link followRebuiltInheritedPanes}).
   * @param tab - A current tab of the window.
   * @returns `true` for a noted dead pane, also one Cursor built anew; `false` otherwise.
   * @example this.isInheritedPaneTab(tab) // => true for the dead Study tab after Cursor answered a removed group with new tab objects
   */
  private isInheritedPaneTab(tab: vscode.Tab): boolean {
    this.followRebuiltInheritedPanes()
    return this.inheritedPaneKeys.has(tab)
  }

  /**
   * Carries the notes of dead panes over to the new tab objects Cursor builds when it answers a removed group (or another whole-model update) with a new tab model (3.23.12 `workbench.desktop.main.js` 17269:26248; its extension host's `$acceptEditorTabModel`), so a dead Application or Study pane stays known while this host owns a pane of its kind, which the owner-less rule of {@link rememberInheritedPanes} cannot see again (Cycle 0046 FX-D1-2). Called by {@link rememberInheritedPanes} and {@link isInheritedPaneTab}.
   * A noted tab that left the tab model is found again among the Application and Study tabs not noted yet by its key ({@link learnerTabKey}): a tab of the column where this host's own pane of that kind stands is never taken, since this host holds one pane of each kind and no tab tells a rebuilt pane from its own there. Where more such tabs of a key stand than notes of it left the model, none is taken: which one is dead cannot be told. A note whose tab is gone without a successor is forgotten, as the editor closed that pane.
   * @example this.followRebuiltInheritedPanes() // the dead Study tab of column 4 is noted again under its new object
   */
  private followRebuiltInheritedPanes(): void {
    if (!this.inheritedPaneKeys.size) return
    const groups = vscode.window.tabGroups.all,
      current = new Set(groups.flatMap((group) => group.tabs))
    const vanishedKeys = [...this.inheritedPaneKeys].flatMap(([tab, key]) =>
      current.has(tab) ? [] : [key],
    )
    // Nothing was rebuilt or closed since the notes were taken.
    if (!vanishedKeys.length) return
    for (const tab of [...this.inheritedPaneKeys.keys()])
      if (!current.has(tab)) this.inheritedPaneKeys.delete(tab)
    const candidates = groups.flatMap((group) =>
      group.tabs.filter(
        (tab) =>
          this.isCodebookPaneInput(
            tab.input,
            'codebook.scopedBrowser',
            'codebook.studyContext',
          ) &&
          !this.inheritedPaneKeys.has(tab) &&
          !this.mayBeOwnPaneTabOf(group, tab),
      ),
    )
    for (const key of new Set(vanishedKeys)) {
      const successors = candidates.filter(
        (tab) => this.learnerTabKey(tab) === key,
      )
      // Each vanished note answers for one successor; more successors than notes leave the dead one unknown.
      if (
        successors.length <=
        vanishedKeys.filter((vanished) => vanished === key).length
      )
        for (const tab of successors) this.noteInheritedPaneTab(tab)
    }
  }

  /**
   * Says whether a pane tab may be this host's own pane: an Application or Study tab in the column where this host's pane of that kind stands; asked by {@link followRebuiltInheritedPanes} before it takes a tab for a rebuilt dead pane.
   * @param group - The tab's current group.
   * @param tab - An Application or Study pane tab.
   * @returns `true` in the column of this host's pane of the tab's kind; `false` when this host holds no pane of that kind, or holds it in another column.
   * @example this.mayBeOwnPaneTabOf(contextGroup, studyTab) // => true in the Study pane's own column
   */
  private mayBeOwnPaneTabOf(group: vscode.TabGroup, tab: vscode.Tab): boolean {
    const panel = this.isCodebookPaneInput(tab.input, 'codebook.scopedBrowser')
      ? this.app
      : this.contextPanel
    return panel !== undefined && panel.viewColumn === group.viewColumn
  }

  /**
   * Tells whether this host owns its Repository Wiki pane; asked once by every {@link rememberInheritedPanes}, before it reads the window's tabs, and by a receipt of {@link retainPresentationPlacement} that accepts the editor's own return to the Wiki's group, when that group shows a Wiki pane.
   * @returns What the embedder's `repositoryWikiOpen` answers, and `true` for an embedder that has no such control.
   * @example
   * ```ts
   * const ownsWikiPane = this.ownsRepositoryWikiPane() // => true in an embedder without `repositoryWikiOpen`
   * ```
   */
  private ownsRepositoryWikiPane(): boolean {
    // An embedder that does not tell is taken to own its Repository Wiki pane, so a live one is never closed.
    return this.controls.repositoryWikiOpen?.() ?? true
  }

  /**
   * Tells whether a tab is a Codebook pane of a kind this host owns no pane of; asked of every tab in the window by {@link rememberInheritedPanes}.
   * @param tab - A tab of the window.
   * @param ownsWorkspacePane - Whether this host holds an Application or a Study pane.
   * @param ownsWikiPane - Whether this host owns its Repository Wiki pane, from {@link ownsRepositoryWikiPane}.
   * @returns `true` for a Repository Wiki tab while `ownsWikiPane` is `false` and for an Application or Study tab while `ownsWorkspacePane` is `false`; `false` for a pane of an owned kind and for a tab that is no Codebook pane.
   * @example
   * ```ts
   * this.isPaneTabWithoutOwner(applicationTab, false, true) // => true: the Application tab is an earlier host's
   * ```
   */
  private isPaneTabWithoutOwner(
    tab: vscode.Tab,
    ownsWorkspacePane: boolean,
    ownsWikiPane: boolean,
  ): boolean {
    if (!this.isCodebookPaneInput(tab.input)) return false
    const ownsKind = this.isCodebookPaneInput(
      tab.input,
      'codebook.repositoryWiki',
    )
      ? ownsWikiPane
      : ownsWorkspacePane
    return !ownsKind
  }

  /**
   * Lists the Codebook panes an earlier extension host left in this window; called by {@link leftoverTabs} and {@link admitPresentation}.
   * @returns The dead pane tabs still in the window: Application, Study and Repository Wiki tabs that {@link rememberInheritedPanes} saw without a panel of this host. A pane this host created is never among them.
   * @example
   * ```ts
   * const deadPanes = this.deadPaneTabs() // [] in a window no earlier host left a pane in
   * ```
   */
  private deadPaneTabs(): vscode.Tab[] {
    this.rememberInheritedPanes()
    return vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => this.isInheritedPaneTab(tab))
  }

  /**
   * Lists the tabs an earlier host session left behind; called by {@link closeLeftoverTabs} and {@link selectAfterClosingLeftoverTabs}.
   * @returns Every dead Codebook pane and, while the reader is closed, every captured-source tab of this workspace that no text editor shows. An open reader's captured source and a captured source in a live text editor belong to this host and are not listed.
   * @example
   * ```ts
   * const leftover = this.leftoverTabs() // [capturedSourceTab, deadApplicationTab]
   * ```
   */
  private leftoverTabs(): vscode.Tab[] {
    const deadPanes = this.deadPaneTabs()
    if (this.opened) return deadPanes
    const shownUris = new Set(
      vscode.window.visibleTextEditors.map((editor) =>
        editor.document.uri.toString(),
      ),
    )
    return [
      ...vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .filter(
          (tab) =>
            tab.input instanceof vscode.TabInputText &&
            this.ownsCapturedSourceTab(tab) &&
            !shownUris.has(tab.input.uri.toString()),
        ),
      ...deadPanes,
    ]
  }

  /**
   * Closes, in one request, the tabs {@link leftoverTabs} lists; called by {@link selectAfterClosingLeftoverTabs} once the library key is known, by {@link PresentationGuards.selectAfterClosingLeftoverTabs} and {@link ReaderEntry.prepareWindow} at the start of every cold entry and by {@link ApplicationEditorGroup.retirePreviousApplicationPanes}.
   * Before any of them closes, the groups an earlier window recorded are retired on their proof ({@link LeftoverGroups.retireLeftoverApplicationGroup}, row 608): a closed leftover tab lets an editor that removes emptied groups shrink the recorded grid, and nothing could be proved any more. A retired group's leftover tabs close with it and count as closed here, the focused one too.
   * The editor closes group by group and answers once for the whole request, so what closed is read from the tab model: a tab the editor keeps holds back the requested tabs of its own group only. A request the editor refuses or rejects changes nothing here; the caller decides what a kept tab means.
   * Cursor builds every tab object anew when a group is removed and when a tab closes (3.23.12 `workbench.desktop.main.js` 17269:26248, {@link closeLeftoverAsIssuedRemoval}), so the tabs to close are listed again after the retirement, and what stayed is listed again after the close and matched to the tabs listed first by {@link learnerTabKey}, not by object (Cycle 0046 OCR1-1).
   * @param signal - The entry's cancellation, for the retirement.
   * @returns What closed and what stayed, see {@link LeftoverTabClose}.
   * @example
   * ```ts
   * const closed = await this.closeLeftoverTabs(signal) // { closedAny: true, closedFocus: { activatedTab: undefined }, closedSourceUris: [], capturedSourceKept: false, deadPaneKept: false, proofTookKeyboard: undefined }
   * ```
   */
  private async closeLeftoverTabs(
    signal?: AbortSignal,
  ): Promise<LeftoverTabClose> {
    const focusedTab = vscode.window.tabGroups.activeTabGroup.activeTab,
      leftover = this.leftoverTabs()
    const proofTookKeyboard =
      await this.leftoverGroups.retireLeftoverApplicationGroup(signal)
    // Only what the retirement left is requested, read again in the tab objects the editor names now; the rest has gone with its group.
    const requested = this.leftoverTabs()
    if (requested.length)
      await vscode.window.tabGroups.close(requested, true).then(
        () => undefined,
        () => undefined,
      )
    // What stayed is read again too, and each tab listed at first is known among it by its key: a tab with no counterpart left closed.
    const keyOf = (tab: vscode.Tab): string => this.learnerTabKey(tab),
      remaining = this.leftoverTabs(),
      closed = unmatchedByKey(leftover, remaining, keyOf),
      unlisted = unmatchedByKey(remaining, leftover, keyOf),
      kept = remaining.filter((tab) => !unlisted.includes(tab))
    return {
      closedAny: closed.length > 0,
      closedFocus:
        focusedTab && closed.includes(focusedTab)
          ? { activatedTab: vscode.window.tabGroups.activeTabGroup.activeTab }
          : undefined,
      closedSourceUris: closed.flatMap((tab) =>
        tab.input instanceof vscode.TabInputText
          ? [tab.input.uri.toString()]
          : [],
      ),
      capturedSourceKept: kept.some(
        (tab) => tab.input instanceof vscode.TabInputText,
      ),
      deadPaneKept: kept.some(
        (tab) => tab.input instanceof vscode.TabInputWebview,
      ),
      proofTookKeyboard,
    }
  }

  /** Forwards to {@link PresentationGuards.assertCompositionAllows}, where this member's body moved (Cycle 0094 task 13). */
  private assertCompositionAllows(input: PresentationIntent): void {
    return this.presentationGuards.assertCompositionAllows(input)
  }

  /**
   * Says whether live explanation or replay owns the layout; {@link assertCompositionAllows}, {@link assertSelectionOutlastsClose} and {@link hasRetainedStudyTopology} use this shared mode boundary.
   * @returns `true` during a live or a summary composition, `false` while the reader shows its own Study panes or none.
   * @example
   * ```ts
   * this.hasComposition() // => true while a live explanation is arranged as app/source
   * ```
   */
  private hasComposition(): boolean {
    return this.liveComposition || this.summaryComposition
  }

  /** Forwards to {@link PresentationGuards.admitPresentation}, where this member's body moved (Cycle 0094 task 13). */
  private admitPresentation(
    input: PresentationIntent,
    leftoverTabs: 'pending' | LeftoverTabClose,
    requester: PresentationRequester,
    fromPane?: Parameters<PresentationGuards['admitPresentation']>[3],
  ): Promise<PresentationState> {
    return this.presentationGuards.admitPresentation(
      input,
      leftoverTabs,
      requester,
      fromPane,
    )
  }

  /**
   * Answers a Restore that the retained layout itself carries out: the confirmation of an Enlarge, or a selected test replay's recorded-source slot shown again; asked by {@link admitPresentation} before the article's placement.
   * @param input - The requested change.
   * @param state - The current presentation state.
   * @param requester - Who asked.
   * @returns The pending answer, or `undefined` when the article's placement applies.
   * @example const retained = this.restoreRetainedLayout(input, state, 'agent')
   */
  private restoreRetainedLayout(
    input: PresentationIntent,
    state: PresentationState,
    requester: PresentationRequester,
  ): Promise<PresentationState> | undefined {
    if (
      input.action === 'restore' &&
      input.mode === state.mode &&
      this.enlargedLayoutReceipt
    )
      return this.confirmEnlargedLayout(input, requester)
    if (this.isTestReplayRestore(input, state))
      return this.restoreTestReplayArrangement(input.action)
    return undefined
  }

  /**
   * Says whether a presentation request is a Restore or selection of the Study workspace that a selected test replay's composition answers; asked by {@link admitPresentation} before the article's placement (F413).
   * @param input - The requested change.
   * @param state - The current presentation state.
   * @returns `true` for a Restore of the Study workspace, or a selection of it while its layout is unconfirmed, while a test replay holds the composition and its panes stand: the Application pane, and the Study pane outside the summary composition.
   * @example this.isTestReplayRestore(input, this.presentationState()) // => true for Restore beside a selected test replay
   */
  private isTestReplayRestore(
    input: PresentationIntent,
    state: PresentationState,
  ): boolean {
    return (
      // A Restore always answers (the article's placement would front its captured source over the slot, F413); a selection only repairs an unconfirmed layout.
      (input.action === 'restore' ||
        (input.action === 'select' && !state.layoutConfirmed)) &&
      input.mode === 'study-workspace' &&
      input.mode === state.mode &&
      this.testReplayHoldsComposition() &&
      // The summary composition closes the Study pane: the Application and the slot are the panes a test replay's Restore arranges there (Cycle 0051, DS-A).
      Boolean(this.app && (this.contextPanel || this.summaryComposition))
    )
  }

  /** Takes the receipt of a test replay's restored grid as the confirmed layout and retires earlier refusals; called by {@link restoreTestReplayArrangement}. @returns The state then. @example const state = this.confirmTestReplayLayout() */
  private confirmTestReplayLayout(): PresentationState {
    this.presentationControlRevision++
    this.presentationConfirmed = Boolean(this.layoutReceipt)
    if (this.presentationConfirmed) this.retireRefusalLines()
    this.publish()
    return this.presentationState()
  }

  /** Withdraws the confirmation after a failed Restore of a test replay. @param error - What failed; `undefined` when the unconfirmed layout has its own reason already. @example this.unconfirmTestReplayLayout(error) */
  private unconfirmTestReplayLayout(error: unknown): void {
    this.presentationConfirmed = false
    if (error !== undefined)
      this.presentationReason = this.describeFailure(error)
    this.publish()
  }

  /**
   * Restores the composition of a selected test replay: its recorded-source slot is shown again at the source position, the grid gets the sizes of the receipt back, and the layout is confirmed from that receipt; called by {@link changePresentation} for a Restore or a selection of the Study workspace while a test replay holds the composition (F413).
   * A test replay has no article source, so the article's placement ({@link placePresentation}) cannot run for it. The path is a presentation operation of its own: a second control is refused while it runs, and a close, a dispose or a newer operation that ends it meanwhile leaves the revision, the reader's state and the answer untouched (F415). The slot is fronted without the keyboard: only Focus source takes it (F418).
   * @returns The presentation state, open; with `layoutMeasured: false` when another editor part (an agent chat) has the keyboard and the grid could not be measured without taking it.
   * @throws `PRESENTATION_UNAVAILABLE` naming the reason when the layout is still not confirmed, as when a pane stands outside its Study destination or the editor kept the learner's sizes; the lifetime error when the reader closed meanwhile.
   * @example await this.restoreTestReplayArrangement() // the slot tab is back in front at the source position, at the receipt's sizes
   */
  private restoreTestReplayArrangement(
    action: PresentationIntent['action'],
  ): Promise<PresentationState> {
    const lifetime = this.lifetime,
      transition = {
        id: this.presentationId,
        cancellation: new AbortController(),
      }
    this.presentationTransition = transition
    this.publish()
    /** Throws once the reader closed, or a newer operation or a close ended this one. */
    const assertCurrent = (): void => {
      this.assertLifetime(lifetime)
      transition.cancellation.signal.throwIfAborted()
      if (
        this.presentationTransition !== transition ||
        transition.id !== this.presentationId
      )
        throw new Error('The test replay Restore was superseded.')
    }
    let pending!: Promise<PresentationState>
    // Set when the Restore itself found the layout unconfirmed: that throw already carries the specific reason, which the catch below keeps.
    let reasonKept = false
    // eslint-disable-next-line prefer-const -- the async body compares the shared operation against its own promise.
    pending = (async () => {
      try {
        await this.nodeReplayMoments.focusNodeSourceSlot(false)
        assertCurrent()
        const measured = await this.restoreTestReplayGrid(
          transition.cancellation.signal,
          action,
        )
        assertCurrent()
        const state = this.confirmTestReplayLayout()
        if (!state.layoutConfirmed) {
          reasonKept = true
          throw new StudyError(
            'PRESENTATION_UNAVAILABLE',
            state.reason ?? 'The test replay layout is not confirmed.',
          )
        }
        return {
          ...state,
          state: 'open' as const,
          ...(measured ? {} : { layoutMeasured: false as const }),
        }
      } catch (error) {
        // A failed Restore resets the confirmation and tells why, as the article's Restore does (F433). The reason the unconfirmed layout already has stays; any other failure (the slot, the grid, a superseded Restore) becomes the reason, worded without the error class.
        if (transition.id === this.presentationId)
          this.unconfirmTestReplayLayout(reasonKept ? undefined : error)
        throw error
      } finally {
        this.presentationGuards.settlePresentation(transition, pending)
      }
    })()
    this.presentationOperation = pending
    return pending
  }

  /** Returns the active prepared Application group's original default layout when Restore should snap back to it; called by {@link restoreTestReplayGrid}. */
  private preparedApplicationDefaultLayout():
    | {
        owned: NonNullable<StudyWorkspace['applicationGroup']>
        layout: unknown
      }
    | undefined {
    const owned = this.applicationGroup
    if (!owned || owned.parked || !this.usesPreparedApplicationLayout())
      return undefined
    return { owned, layout: this.defaultApplicationLayout(owned) }
  }

  /** Returns the original side-by-side default layout recorded for an Application group, falling back to its stored layout. */
  private defaultApplicationLayout(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
  ): unknown {
    return owned.defaultLayout ?? owned.layout
  }

  /** Keeps `owned.layout` and the Study layout receipt aligned with a restored default layout; called by {@link restoreTestReplayGrid}. */
  private syncRestoredApplicationLayout(
    prepared:
      | {
          owned: NonNullable<StudyWorkspace['applicationGroup']>
          layout: unknown
        }
      | undefined,
    layout: unknown,
  ): void {
    if (!prepared) return
    if (isProportionalEditorLayout(prepared.owned.layout, layout)) return
    this.adoptManualApplicationLayout(
      prepared.owned,
      layout,
      this.studyPanePositions(),
    )
  }

  /** Reports whether a test-replay `select` is eligible to preserve a learner's manual layout without overwriting it. */
  private canPreserveTestReplaySelect(
    action: PresentationIntent['action'],
    prepared:
      | {
          owned: NonNullable<StudyWorkspace['applicationGroup']>
          layout: unknown
        }
      | undefined,
    layout: unknown,
  ): boolean {
    if (action !== 'select' || !prepared) return false
    return (
      !this.manualApplicationLayout.hasActiveEnlargeOrRead() &&
      !isCollapsedEditorLayout(layout)
    )
  }

  /** Applies minimum-size spacing during a test-replay `select`, throwing `PRESENTATION_UNAVAILABLE` and clearing the stale receipt when spacing is refused so the caller never receives a false confirmation. */
  private async applyTestReplaySqueezedSpacing(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
    layout: unknown,
    panes: StudyPanePositions,
    assertCurrent: () => void,
  ): Promise<boolean> {
    const outcome =
      await this.manualApplicationLayout.spaceSqueezedManualLayout(
        owned,
        layout,
        panes,
        assertCurrent,
      )
    if (outcome === 'refused')
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'The editor did not keep the Study layout Codebook applied. Run "Codebook: Arrange Study Workspace" to apply it again.',
      )
    return outcome === 'preserved'
  }

  /** Preserves a learner's manual orientation/sash resize during a test-replay `select` (spacing only squeezed splits); returns `false` when normal Restore snap-back should run. */
  private async preserveTestReplaySelectLayout(
    action: PresentationIntent['action'],
    prepared:
      | {
          owned: NonNullable<StudyWorkspace['applicationGroup']>
          layout: unknown
        }
      | undefined,
    layout: unknown,
    assertCurrent: () => void,
  ): Promise<boolean> {
    if (
      !this.canPreserveTestReplaySelect(action, prepared, layout) ||
      !prepared
    )
      return false
    const panes = this.studyPanePositions()
    if (!hasGroupAtMinimumSize(layout)) {
      this.adoptManualApplicationLayout(prepared.owned, layout, panes)
      return true
    }
    return this.applyTestReplaySqueezedSpacing(
      prepared.owned,
      layout,
      panes,
      assertCurrent,
    )
  }

  /**
   * Gives the grid the sizes of the last arrangement's receipt back when the learner resized it; the grid step of {@link restoreTestReplayArrangement} (F417), as an Enlarge's confirmation does ({@link tryConfirmEnlargedLayout}).
   * Nothing is set when the groups or panes are not those of the receipt (the confirmation then reads unconfirmed on its own) or when another editor part has the keyboard, since the layout command would answer for that part.
   * @param signal - Cancels the grid step when the operation ends.
   * @param action - Presentation intent action; `'select'` preserves a manual layout while explicit `'restore'` snaps back to default.
   * @returns `false` when the grid could not be measured from the current keyboard place; otherwise `true`.
   * @throws `PRESENTATION_UNAVAILABLE` when the editor did not keep the receipt's layout.
   * @example const measured = await this.restoreTestReplayGrid(signal, 'restore')
   */
  /** Writes `expected` layout for a test-replay Restore, confirms the editor kept it, and syncs the owned Application layout. */
  private async writeAndConfirmTestReplayLayout(
    expected: unknown,
    preparedDefault: ReturnType<
      StudyWorkspace['preparedApplicationDefaultLayout']
    >,
    assertCurrent: () => void,
  ): Promise<void> {
    await this.executeEditorCommand('vscode.setEditorLayout', expected)
    assertCurrent()
    const restored = await this.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    assertCurrent()
    if (!isProportionalEditorLayout(expected, restored))
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'The editor did not keep the Study layout Codebook applied. Run "Codebook: Arrange Study Workspace" to apply it again.',
      )
    this.syncRestoredApplicationLayout(preparedDefault, restored)
    // The sizes owed to a Close are the receipt's own from here on.
    this.groupSizesBeforeExpand = undefined
  }

  /** Restores or preserves the test-replay grid layout once measured; called by {@link restoreTestReplayGrid} to keep its layout-queue callback compact. */
  private async applyTestReplayGridLayout(
    action: PresentationIntent['action'],
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
    layout: unknown,
    assertCurrent: () => void,
  ): Promise<void> {
    const preparedDefault = this.preparedApplicationDefaultLayout()
    if (
      await this.preserveTestReplaySelectLayout(
        action,
        preparedDefault,
        layout,
        assertCurrent,
      )
    )
      return
    const expected: unknown = preparedDefault
      ? preparedDefault.layout
      : JSON.parse(receipt.signature)
    // Native pixel rounding is no resize; a ratio the learner changed is.
    if (isProportionalEditorLayout(expected, layout)) {
      this.syncRestoredApplicationLayout(preparedDefault, layout)
      return
    }
    await this.writeAndConfirmTestReplayLayout(
      expected,
      preparedDefault,
      assertCurrent,
    )
  }

  private restoreTestReplayGrid(
    signal: AbortSignal,
    action: PresentationIntent['action'],
  ): Promise<boolean> {
    return this.withLayout(signal, async (_lifetime, assertCurrent) => {
      const receipt = this.layoutReceipt
      if (
        !receipt ||
        receipt.mode !== 'study' ||
        !this.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all) ||
        !this.sameStudyPanePositions(receipt.panes)
      )
        return true
      const layout = await this.readPassivePresentationLayout()
      assertCurrent()
      if (layout === undefined) return false
      await this.applyTestReplayGridLayout(
        action,
        receipt,
        layout,
        assertCurrent,
      )
      return true
    })
  }

  /** Forwards to {@link PresentationReceipts.confirmCompositionByReceipt}, where this member's body moved (Cycle 0094 task 13). */
  private confirmCompositionByReceipt(): void {
    return this.presentationReceipts.confirmCompositionByReceipt()
  }

  /**
   * Drops the reason and the layout and presentation lines an earlier refused request left; called by {@link confirmCompositionByReceipt} and by {@link confirmTestReplayLayout}, {@link PresentationReceipts.confirmCompositionByReceipt} and {@link ReaderEntry.confirmPresentation} once its entry holds a layout receipt.
   * @example this.retireRefusalLines() // the Study pane no longer shows the refusal of an agent's earlier request
   */
  private retireRefusalLines(): void {
    this.presentationReason = undefined
    this.errors.delete('layout')
    this.errors.delete('presentation')
  }

  /** Forwards to {@link PresentationReceipts.endPresentationTransition}, where this member's body moved (Cycle 0094 task 13). */
  private endPresentationTransition(
    transition: NonNullable<StudyWorkspace['presentationTransition']>,
  ): void {
    return this.presentationReceipts.endPresentationTransition(transition)
  }

  /** Forwards to {@link PresentationReceipts.confirmedCompositionState}, where this member's body moved (Cycle 0094 task 13). */
  private confirmedCompositionState(): PresentationState {
    return this.presentationReceipts.confirmedCompositionState()
  }

  /** Forwards to {@link PresentationReceipts.confirmCompositionNoop}, where this member's body moved (Cycle 0094 task 13). */
  private confirmCompositionNoop(
    input: PresentationIntent,
    requester: PresentationRequester,
  ): Promise<PresentationState> {
    return this.presentationReceipts.confirmCompositionNoop(input, requester)
  }

  /** Forwards to {@link PresentationReceipts.confirmPresentationNoop}, where this member's body moved (Cycle 0094 task 13). */
  private confirmPresentationNoop(
    input: PresentationIntent,
    requester: PresentationRequester,
  ): Promise<PresentationState> {
    return this.presentationReceipts.confirmPresentationNoop(input, requester)
  }

  /** Forwards to {@link PresentationReceipts.confirmEnlargedLayout}, where this member's body moved (Cycle 0094 task 13). */
  private confirmEnlargedLayout(
    input: PresentationIntent,
    requester: PresentationRequester,
  ): Promise<PresentationState> {
    return this.presentationReceipts.confirmEnlargedLayout(input, requester)
  }

  /**
   * Builds the annotation at the end of the selected source line that names the capture, the recording's time or the gap; shared by {@link renderSelection}'s live view and {@link decorateReturnedSource}.
   * @param model - The selected reader model.
   * @param source - The selected source with its line, text and hash.
   * @param declaredSourcePosition - The declared position of the observation, when the study has one.
   * @param position - The selected line.
   * @returns The decoration option to pass to the editor's source-identity decoration type.
   * @example editor.setDecorations(this.sourceIdentity, [this.sourceIdentityDecoration(model, source, declared, position)])
   */
  private sourceIdentityDecoration(
    model: ReturnType<StudyWorkspace['message']>['model'],
    source: ReturnType<StudyWorkspace['message']>['model']['source'],
    declaredSourcePosition: { path: string; line: OneBasedLine } | undefined,
    position: vscode.Position,
  ): vscode.DecorationOptions {
    const sourceName = declaredSourcePosition?.path ?? model.selection.itemId
    const recordedMoment = (this.playbackPending ?? this.playback?.bundle())
      ?.projection.positionMs
    const recordedTimeLabel =
      recordedMoment === undefined
        ? 'time unavailable'
        : `${(recordedMoment / MILLISECONDS_PER_SECOND).toFixed(2)} s`
    let sourceLabel = model.observation
      ? `Captured: ${sourceName}:${source.line} · declared ${declaredSourcePosition?.line ?? source.line}`
      : `Declared source: ${sourceName}:${source.line} · not yet observed`
    // Historical provenance names the selected time; a gap cannot inherit another capture's annotation.
    if (this.recordingActive)
      sourceLabel = model.observation
        ? `Recorded: ${sourceName}:${source.line} · ${recordedTimeLabel} · declared ${declaredSourcePosition?.line ?? source.line}`
        : 'Recorded source · Not recorded at this moment'
    const endOfLine = new vscode.Position(
      position.line,
      source.text.split(/\r?\n/)[position.line]?.length ?? 0,
    )
    return {
      range: new vscode.Range(endOfLine, endOfLine),
      hoverMessage: plainMarkdownText(
        `${sourceLabel} · captured SHA-256 ${source.hash}`,
      ),
      renderOptions: { after: { contentText: `  ${sourceLabel}` } },
    }
  }

  /** Forwards to {@link CapturedSourceReturn.restoresDisplacedCapturedSource}, where this member's body moved (Cycle 0094 task 13). */
  private restoresDisplacedCapturedSource(input: PresentationIntent): boolean {
    return this.capturedSourceReturn.restoresDisplacedCapturedSource(input)
  }

  /** Forwards to {@link PresentationGuards.isPresentationAdmissionOpen}, where this member's body moved (Cycle 0094 task 13). */
  private isPresentationAdmissionOpen(): boolean {
    return this.presentationGuards.isPresentationAdmissionOpen()
  }

  /** Forwards to {@link CapturedSourceReturn.returnDisplacedCapturedSourceThenAdmit}, where this member's body moved (Cycle 0094 task 13). */
  private returnDisplacedCapturedSourceThenAdmit(
    input: PresentationIntent,
    requester: PresentationRequester,
    fromPane: boolean,
  ): Promise<PresentationState> {
    return this.capturedSourceReturn.returnDisplacedCapturedSourceThenAdmit(
      input,
      requester,
      fromPane,
    )
  }

  /** Forwards to {@link PresentationGuards.watchLearnersChoice}, where this member's body moved (Cycle 0094 task 13). */
  private watchLearnersChoice(
    sourceUri: string | undefined,
    sourceColumn: number,
    isRequestsOwnFocus?: (tab: vscode.Tab | undefined) => boolean,
  ): {
    choices: LearnersChoice[]
    windowLeft: () => boolean
    ignoreOwnEffectOf: (choice: LearnersChoice) => void
    dispose: () => void
  } {
    return this.presentationGuards.watchLearnersChoice(
      sourceUri,
      sourceColumn,
      isRequestsOwnFocus,
    )
  }

  /** Forwards to {@link PresentationReceipts.readPresentationPreference}, where this member's body moved (Cycle 0094 task 13). */
  private readPresentationPreference(): void {
    return this.presentationReceipts.readPresentationPreference()
  }

  /** Forwards to {@link PresentationReceipts.savePresentationPreference}, where this member's body moved (Cycle 0094 task 13). */
  private savePresentationPreference(
    mode: PresentationMode,
    presentationId: string,
  ): Promise<void> {
    return this.presentationReceipts.savePresentationPreference(
      mode,
      presentationId,
    )
  }

  /** Forwards to {@link PresentationGuards.assertPresentationAdmission}, where this member's body moved (Cycle 0094 task 13). */
  private assertPresentationAdmission(): string {
    return this.presentationGuards.assertPresentationAdmission()
  }

  /** Forwards to {@link PresentationGuards.capturePresentationFocus}, where this member's body moved (Cycle 0094 task 13). */
  private capturePresentationFocus(
    activatedByClose: vscode.Tab | undefined,
  ): (
    signal?: AbortSignal,
    assertSourceFocus?: () => void,
    placedSourceStays?: boolean,
  ) => Promise<void> {
    return this.presentationGuards.capturePresentationFocus(activatedByClose)
  }

  /**
   * Names the group of the text editor that has the keyboard, for the focus {@link capturePresentationFocus} captures: the group the editor names as active when it shows that editor's document in front, otherwise the group of that editor's column that does. Cursor 3.23.12 keeps naming its chat part's group after the learner's click into a file of the main editor (C61 c61-cu-692, Cycle 0046 row 712), and that group holds no tab of the document, so the focus return refused the selection with "The previously focused source group changed; focus was not guessed.".
   * @param editor - The text editor that has the keyboard.
   * @returns That group; the named group when no group of the editor's column shows the document in front.
   * @example this.groupOfKeyboardEditor(editor).viewColumn // => 2 for auth.ts in front of the second group while Cursor names its chat part's group 3
   */
  private groupOfKeyboardEditor(editor: vscode.TextEditor): vscode.TabGroup {
    const named = vscode.window.tabGroups.activeTabGroup,
      uri = editor.document.uri.toString()
    /** Says whether a group shows the editor's document in front, as a text tab. */
    const showsDocument = (group: vscode.TabGroup): boolean =>
      group.activeTab?.input instanceof vscode.TabInputText &&
      group.activeTab.input.uri.toString() === uri
    if (showsDocument(named)) return named
    return (
      vscode.window.tabGroups.all.find(
        (group) =>
          group.viewColumn === editor.viewColumn && showsDocument(group),
      ) ?? named
    )
  }

  /**
   * Names the text editor that has the keyboard, which is the editor's active text editor unless a webview's tab in another group is the active tab, the Repository Wiki's or another extension's (row 671; the Application and Study panes report their own focus): VS Code goes on reporting the text editor that had the keyboard when the Wiki's group became the active one, because it counts a code editor that still has the text focus at that moment as the active one (VS Code 1.140.0 `workbench.desktop.main.js` 705:2664, in `_updateState`, which `onDidActiveEditorChange` runs) before the webview's own focus reaches its frame, and afterwards updates it only on a code editor's text or widget focus (705:1683). C58 saw that report (`c58-vs-567d`: the cited source's copy in the first group named active while the Wiki's group, the second, was the active one), and the Wiki's "View recording" was refused with "The previously focused source group changed; focus was not guessed." (row 659). Asked by {@link capturePresentationFocus} before it decides where the keyboard is, and by {@link retainForeignTabFocus} for an entry the Wiki asked for. Row 671: the report stays behind any editor that is no code editor, so an agent's replay open while another extension's webview had the keyboard met it too.
   * @param readPastWiki - Whether the Repository Wiki's tab counts as a webview with the keyboard; {@link retainForeignTabFocus} passes `false` for an entry the Wiki did not ask for.
   * @returns The active text editor, or `undefined` while a webview's tab other than the Application or Study pane (and the Wiki's, unless `readPastWiki` is `false`) is the active tab of another group than that editor's.
   * @example this.activeTextEditorWithKeyboard() // => undefined after the learner pressed View recording in the Wiki beside the cited source's copy
   */
  private activeTextEditorWithKeyboard(
    readPastWiki = true,
  ): vscode.TextEditor | undefined {
    const editor = vscode.window.activeTextEditor,
      group = vscode.window.tabGroups.activeTabGroup,
      input = group.activeTab?.input
    // A webview in front of the active group has the keyboard (the Wiki, or another extension's); a text editor of another group is the editor's stale report (rows 659 and 671). The Application and Study panes say so by their own `active` flag, which both callers ask first.
    if (
      editor &&
      editor.viewColumn !== group.viewColumn &&
      input instanceof vscode.TabInputWebview &&
      !isCodebookPaneViewType(
        input.viewType,
        'codebook.scopedBrowser',
        'codebook.studyContext',
        ...(readPastWiki ? [] : ['codebook.repositoryWiki']),
      )
    )
      return undefined
    return editor
  }

  /** Forwards to {@link PresentationGuards.retainForeignTabFocus}, where this member's body moved (Cycle 0094 task 13). */
  private retainForeignTabFocus(
    activatedByClose: vscode.Tab | undefined,
    withoutPanePress?: Parameters<
      PresentationGuards['retainForeignTabFocus']
    >[1],
    fromWiki?: Parameters<PresentationGuards['retainForeignTabFocus']>[2],
    namesEmptyGroupHeldByChat?: Parameters<
      PresentationGuards['retainForeignTabFocus']
    >[3],
  ): ForeignTabFocusReturn {
    return this.presentationGuards.retainForeignTabFocus(
      activatedByClose,
      withoutPanePress,
      fromWiki,
      namesEmptyGroupHeldByChat,
    )
  }

  /**
   * Says whether the group the editor names shows another editor part's tab in front, Cursor's chat (its composer tab has no input, 3.23.12 `workbench.desktop.main.js` 17269:27859), rather than an editor of the main editor; asked by {@link isCapturedSourceUnderAnotherPartsName} (row 711) and {@link isFirstGroupEditorUnderAnotherPartsName} (row 723).
   * A terminal in the editor area, a notebook, a notebook diff, a custom editor or a diff in front of the named group is the learner's own newer choice, and so is a group without an active tab: only a tab without an editor's input is the chat's ({@link holdsEditorTab} with {@link editorTabInputKinds}, as row 714 tells the chat's tab in {@link RepositoryReader.isOwnQuietCopyShowPlace}; Cycle 0046 row 727).
   * A tab without an editor's input is no proof alone: the host gives VS Code's Settings editor and its Keyboard Shortcuts editor no input either. The chat's group holds chat tabs only, as row 689's proof reads every group beyond the measured columns (`holdsOnlyChatsBeyond`), so a group that holds any editor's tab is the main editor's, whatever stands in front of it (Cycle 0046 AD29). The merge editor, the multi-file diff and the interactive window have inputs at runtime ({@link UNTYPED_EDITOR_TAB_INPUT_KINDS}, Q7), so they are told apart alone in a group too. What the evidence does not tell apart: Settings or Keyboard Shortcuts alone in a group of its own reads as the chat's.
   * @param active - The group the editor names as active now.
   * @returns `true` while that group has an active tab and holds no editor's tab; `false` for a group with an editor's tab, also behind a front tab without input, and for a group without an active tab.
   * @example this.namesAnotherEditorPartsTab(vscode.window.tabGroups.activeTabGroup) // => true while Cursor names its chat part's group, false while it names the group of a terminal the learner opened in the editor area
   */
  private namesAnotherEditorPartsTab(active: vscode.TabGroup): boolean {
    // A group of another editor part holds no editor's tab at all (row 689); an editor the host gives no input, VS Code's Settings or Keyboard Shortcuts, stands in a group of the main editor among its tabs (AD29).
    return (
      active.activeTab !== undefined &&
      !holdsEditorTab(active, editorTabInputKinds(vscode))
    )
  }

  /**
   * Runs the command that gives a remembered tab's group the keyboard back, and tells the learner once where it went when the return reached a chat for a cause the caller names; the last step of the function {@link retainForeignTabFocus} answers.
   * A return reaches a chat when the remembered tab is VS Code's chat editor tab, or when the command is the host's own command for its chat (Cursor's Focus Agent): while such a chat is the active editor the extension API reads the same whether its input or a view had the keyboard (rows 632 and 635), so a return made for a cause is told with that cause's sentence (row 648).
   * @param command - What {@link focusReturnCommand} chose; `undefined` runs nothing.
   * @param toldCause - Why the keyboard is given back (a pause, a leftover proof, a close that showed a side bar, the learner's own arrangement); `undefined` tells nothing.
   * @param chatEditorTab - Whether the remembered tab is VS Code's chat editor tab ({@link isChatEditorTabInput}).
   * @returns
   * - `true` once the command ran.
   * - `false` without a command, and when the command gave no answer within {@link PRESENTATION_READY_TIMEOUT_MS} (logged as `presentation:focus-return-timed-out`; the wait ended, the command is not cancelled and may still move the focus later).
   * @throws What the editor's command rejected with.
   * @example await this.runFocusReturnCommand('workbench.action.focusThirdEditorGroup', 'leftoverProof', true) // => true, and the leftover proof's sentence is told once
   */
  private async runFocusReturnCommand(
    command: string | undefined,
    toldCause: ChatKeyboardReturnCause | undefined,
    chatEditorTab: boolean,
  ): Promise<boolean> {
    if (!command) return false
    // An editor command that never answers must not keep a presentation marker set while the failure path waits for it: on expiry the wait ends, but the command is not cancelled and may still complete later.
    try {
      await awaitResponse(
        this.executeEditorCommand(command),
        `the focus return ${command}`,
        undefined,
        PRESENTATION_READY_TIMEOUT_MS,
      )
    } catch (error) {
      if (!(error instanceof WaitTimeoutError)) throw error
      this.diagnostics?.log({
        surface: 'presentation:focus-return-timed-out',
        cause: `${command} gave no answer within ${PRESENTATION_READY_TIMEOUT_MS} ms; the wait ended and the command may still complete later.`,
      })
      return false
    }
    // Cursor's Agent chat got its keyboard back: an entry that waited for this return owes its own after its placements ({@link open}).
    if (command === CURSOR_FOCUS_AGENT_COMMAND) this.chatPartKeyboardReturns++
    // Only a chat is told about; a learner's page of the main editor that got its group's focus back is not.
    if (toldCause && (chatEditorTab || command === CURSOR_FOCUS_AGENT_COMMAND))
      this.tellChatKeyboardReturned(toldCause)
    return true
  }

  /**
   * Tells the learner, once in an editor session for each cause, that a chat has the keyboard again and that the editor cannot tell its input from a view ({@link CHAT_KEYBOARD_RETURNED_MESSAGES}); called by {@link runFocusReturnCommand} for VS Code's chat editor tab and Cursor's Agent chat tab.
   * @param cause - Why the chat got the keyboard back; its sentence names that cause and no other (row 648).
   * @example this.tellChatKeyboardReturned('leftoverProof') // "Codebook gave the keyboard back to the chat after it closed the editor groups an earlier window had left, …"
   */
  private tellChatKeyboardReturned(cause: ChatKeyboardReturnCause): void {
    tellKeyboardNoticeOnce(
      `chatReturned:${cause}`,
      CHAT_KEYBOARD_RETURNED_MESSAGES[cause],
    )
  }

  /** Forwards to {@link PresentationGuards.focusReturnCommand}, where this member's body moved (Cycle 0094 task 13). */
  private focusReturnCommand(
    target: vscode.TabGroup | undefined,
    takenByEditor: boolean,
    chatEditorTab?: Parameters<PresentationGuards['focusReturnCommand']>[2],
  ): Promise<string | undefined> {
    return this.presentationGuards.focusReturnCommand(
      target,
      takenByEditor,
      chatEditorTab,
    )
  }

  /**
   * Names the host's command that focuses its chat, where the host registers one; asked by {@link focusReturnCommand} for a remembered tab that is known to lie outside the main editor.
   * A positively discovered built-in command stays known in this extension host, so subsequent pause returns need no catalog roundtrip. An absent command is checked again on the next request.
   * @returns {@link CURSOR_FOCUS_AGENT_COMMAND} in Cursor, `undefined` in a host without it.
   * @example await this.chatFocusCommand() // => 'composer.focusComposer' in Cursor, undefined in VS Code
   */
  private async chatFocusCommand(): Promise<string | undefined> {
    // Discovery cannot delay a subsequent pause after this host already registered its built-in chat command.
    if (this.registeredChatFocusCommand) return CURSOR_FOCUS_AGENT_COMMAND
    if (
      (await vscode.commands.getCommands(true)).includes(
        CURSOR_FOCUS_AGENT_COMMAND,
      )
    )
      this.registeredChatFocusCommand = true
    return this.registeredChatFocusCommand
      ? CURSOR_FOCUS_AGENT_COMMAND
      : undefined
  }

  /**
   * Says where the group of a remembered tab lies: in the main editor, in another editor part, or in a place the editor does not tell; asked by {@link focusReturnCommand} before it chooses a command.
   * An unchanged measured main-part receipt already identifies groups behind its leaves ({@link isOutsideRetainedMainPart}), without borrowing focus or reading another part's layout. Otherwise the editor answers a layout read for the editor part that has the focus, so its count is the main editor's only when {@link MeasurementBorrow.hasMainEditorFocus} holds. Without that proof the count still says two things ({@link placeByUnprovenCount}); for every other group nothing is guessed.
   * @param group - The group that still shows the remembered tab, `undefined` for a text tab another editor part held the keyboard over.
   * @returns
   * - The group's view column for a group of the main editor.
   * - `'other'` for no group (the keyboard was in another editor part by what the editor reported) and for a group that lies behind the main editor's groups.
   * - `'unknown'` for a group that may be either, and when the layout could not be read.
   * @example await this.placeOfRememberedGroup(group) // => 3 for the third group of the main editor, 'other' for the chat's group at column 4
   */
  private async placeOfRememberedGroup(
    group: vscode.TabGroup | undefined,
  ): Promise<vscode.ViewColumn | 'other' | 'unknown'> {
    // An absent group already identifies another part; no layout reply is needed to restore its chat.
    if (!group) return 'other'
    // Only a group beyond the retained main leaves is identified; main-group returns still use a fresh layout read.
    if (this.isOutsideRetainedMainPart(group)) return 'other'
    return this.placeByCurrentLayout(group)
  }

  /**
   * Measures unconfirmed group membership for {@link placeOfRememberedGroup} when its retained evidence cannot identify another part.
   * @param group - The current native group whose main-part membership remains unconfirmed.
   * @returns The main view column, `other` for a proven foreign part, or `unknown` without sufficient native scope evidence.
   * @example await this.placeByCurrentLayout(sourceGroup) // => 2 when the focused main layout proves that column
   */
  private async placeByCurrentLayout(
    group: vscode.TabGroup,
  ): Promise<vscode.ViewColumn | 'other' | 'unknown'> {
    const count = editorLayoutGroupCount(
      await this.executeEditorCommand<unknown>('vscode.getEditorLayout'),
    )
    // A missing layout never grants main-part membership.
    if (count === undefined) return 'unknown'
    return this.hasMainEditorFocus(count)
      ? this.placeByMainCount(group, count)
      : this.placeByUnprovenCount(group, count)
  }

  /**
   * Identifies a foreign group for {@link placeOfRememberedGroup} while measured native group identity and columns are unchanged.
   * Resizing does not change membership; this count never supplies geometry or authorizes a layout write.
   * @param group - The current group whose membership the remembered focus needs.
   * @returns Whether the retained main-part boundary proves this group lies outside it; false for stale or absent evidence.
   * @example this.isOutsideRetainedMainPart(chatGroup) // => true behind the same measured main groups
   */
  private isOutsideRetainedMainPart(group: vscode.TabGroup): boolean {
    const receipt = this.layoutReceipt
    // Additions, removals, moves and replacement groups release the prior part boundary.
    if (
      !receipt ||
      !this.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all)
    )
      return false
    const count = editorLayoutGroupCount(JSON.parse(receipt.signature))
    return count !== undefined && group.viewColumn > count
  }

  /**
   * Says where a group lies by the main editor's group count; the step of {@link placeOfRememberedGroup} for a layout read the main editor is known to have answered.
   * @param group - The group that still shows the remembered tab.
   * @param mainCount - How many groups the main editor has.
   * @returns The group's view column when the main editor holds it, `'other'` for a group behind its groups.
   * @example this.placeByMainCount(chatGroup, 3) // => 'other' for the chat's group at column 4
   */
  private placeByMainCount(
    group: vscode.TabGroup,
    mainCount: number,
  ): vscode.ViewColumn | 'other' {
    return group.viewColumn <= mainCount ? group.viewColumn : 'other'
  }

  /**
   * Says what a group count tells about a group when the count may be another editor part's; the step of {@link placeOfRememberedGroup} for a layout read that came without proof of the main editor's focus.
   * - The count equals the number of tab groups the editor names: there is one editor part, and every group is the main editor's.
   * - The count is smaller and the group is the last one the editor names: groups of another editor part come behind the main editor's, so the last group is another part's whichever part answered (Cursor's chat beside the main editor).
   * - Any other group may be the main editor's (when the other part answered) or another part's, and stays unknown.
   * @param group - The group that still shows the remembered tab.
   * @param count - The group count of the layout read.
   * @returns The group's view column, `'other'` or `'unknown'` as above.
   * @example this.placeByUnprovenCount(chatGroup, 1) // => 'other' beside two groups of the main editor
   */
  private placeByUnprovenCount(
    group: vscode.TabGroup,
    count: number,
  ): vscode.ViewColumn | 'other' | 'unknown' {
    const named = vscode.window.tabGroups.all.length
    if (count === named) return group.viewColumn
    return group.viewColumn === named ? 'other' : 'unknown'
  }

  /** Forwards to {@link PresentationGuards.watchKeyboardOutsideEditors}, where this member's body moved (Cycle 0094 task 13). */
  private watchKeyboardOutsideEditors(): void {
    return this.presentationGuards.watchKeyboardOutsideEditors()
  }

  /** Forwards to {@link PresentationGuards.sampleKeyboardOutsideEditors}, where this member's body moved (Cycle 0094 task 13). */
  private sampleKeyboardOutsideEditors(): void {
    return this.presentationGuards.sampleKeyboardOutsideEditors()
  }

  /** Forwards to {@link PauseKeyboard.settleKeyboardAtPause}, where this member's body stands; the tests read, call or replace it here. */
  private settleKeyboardAtPause(
    ...args: Parameters<PauseKeyboard['settleKeyboardAtPause']>
  ): ReturnType<PauseKeyboard['settleKeyboardAtPause']> {
    return this.pauseKeyboard.settleKeyboardAtPause(...args)
  }

  /** Forwards to {@link PauseKeyboard.returnsKeyboardToChatAtPause}, where this member's body stands; the tests read, call or replace it here. */
  private returnsKeyboardToChatAtPause(
    ...args: Parameters<PauseKeyboard['returnsKeyboardToChatAtPause']>
  ): ReturnType<PauseKeyboard['returnsKeyboardToChatAtPause']> {
    return this.pauseKeyboard.returnsKeyboardToChatAtPause(...args)
  }

  /** Forwards to {@link PauseKeyboard.keepsKeyboardFromPane}, where this member's body stands; the tests read, call or replace it here. */
  private keepsKeyboardFromPane(
    ...args: Parameters<PauseKeyboard['keepsKeyboardFromPane']>
  ): ReturnType<PauseKeyboard['keepsKeyboardFromPane']> {
    return this.pauseKeyboard.keepsKeyboardFromPane(...args)
  }

  /**
   * Names the document of a text tab; read by {@link textTabUriHeldByAnotherPart} for the tab the editor names as active.
   * @param tab - The active tab, if any.
   * @returns The document's URI as a string for a text tab, `undefined` for any other tab and for none.
   * @example this.textTabUri(vscode.window.tabGroups.activeTabGroup.activeTab)
   */
  private textTabUri(tab: vscode.Tab | undefined): string | undefined {
    return tab?.input instanceof vscode.TabInputText
      ? tab.input.uri.toString()
      : undefined
  }

  /**
   * Says whether the editor's late report of a text tab still describes what its group shows; asked by the guard of {@link retainPresentationPlacement} before it takes the active text editor's change to the tab the tab model already named in front as no change of the learner's.
   * The report is late, and so is stale once the learner selects another tab of that group before it arrives: the report then names a tab no longer in front.
   * @param front - The document and column of the text tab in front when the guard noted that the editor reported no text editor for it.
   * @returns `true` when the active text editor sits in that column and the group there still shows a text tab of that document in front; `false` otherwise, as after the learner's selection of another tab of the group.
   * @example this.isFrontTextTabReportedInColumn({ uri: 'file:///repo/package.json', column: 1 }) // => false after the learner selected notes.md in column 1
   */
  private isFrontTextTabReportedInColumn(front: {
    uri: string
    column: vscode.ViewColumn
  }): boolean {
    // The group is looked up by its column: the editor may have replaced its object since the guard noted it.
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === front.column,
    )
    return (
      vscode.window.activeTextEditor?.viewColumn === front.column &&
      this.textTabUri(group?.activeTab) === front.uri
    )
  }

  /**
   * Gives the editor groups the sizes they had before the reader's Expand for a Read or an Enlarge, and forgets them; called once the maximization is ended, by {@link endEnlargementAtClose}, by the live branch of {@link admitPresentation} and by {@link restoreStudyArrangement} behind their arrangement (which forgets the sizes itself where it applied its layout), and by {@link MaximizedRead.maximizeAfterExpand} for a Read or an Enlarge that was refused after its Expand.
   * Expand leaves every group but the active one at its minimum size, and no command of the editor undoes that: after a Read in an arrangement whose top level is rows (the live and the replay arrangement, where the panes share the learner's own groups) and after an Enlarge the learner's groups stayed that way when the workspace was closed, and after a Restore that arranges nothing because it preserves a group of the learner's. The layout the editor answered before the Expand is applied again, which is what a Restore does with its arrangement.
   * Nothing is applied, and the sizes stay as the Expand left them, when the editor's groups are no longer those of before (the learner opened, closed or moved a group meanwhile), and when the main editor is not known to answer (the keyboard is in Cursor's chat tab, whose editor part would be given the layout). A layout that was read while the learner had maximized a group by hand gives that group the larger share. Sizes the learner set by hand between an Enlarge or a Read they ended themselves and the Close are replaced by those of before.
   * @param assertUnchanged - Throws when the learner changed the focus since the caller began; asked once the editor answered the layout read and before anything is applied. Left out by a Close, which nobody's focus stops.
   * @returns Once the editor answered the layout command, or at once when no sizes are kept or they may not be applied.
   * @throws What `assertUnchanged` throws; the sizes then stay kept, for the next Restore or the Close.
   * @example
   * ```ts
   * await this.executeEditorCommand('workbench.action.minimizeOtherEditors')
   * await this.giveGroupSizesBackAfterExpand() // two rows of 617 and 70 px are 344 and 343 px again
   * ```
   */
  private async giveGroupSizesBackAfterExpand(
    assertUnchanged?: () => void,
  ): Promise<void> {
    const before = this.groupSizesBeforeExpand
    if (before === undefined) return
    const now = await this.readEditorLayout()
    // A learner who changed the focus while the editor answered keeps the groups as they are.
    assertUnchanged?.()
    this.groupSizesBeforeExpand = undefined
    // Only the main editor's groups of before get their sizes back.
    if (!this.maximizedRead.hasMainEditorGroupsOf(before, now)) return
    await this.executeEditorCommand('vscode.setEditorLayout', before).then(
      undefined,
      () => undefined,
    )
  }

  /**
   * Begins a reading: measures the side bars, maximizes the active group and measures the secondary bar; called by {@link MaximizedRead.maximizeForRead} for a Read made while no reading is pending.
   * @param assertReadFocus - Throws when the learner or the window took the focus from the pane being read; asked after each step that can let it happen.
   * @returns Once the editor answered the maximize command and the secondary bar was measured.
   * @throws What `assertReadFocus` throws, and a rejection of the editor's maximize command; the reading is then not begun, and the side bar its measurement hid is shown again first (the groups a Read's Expand resized have their sizes back by then, {@link MaximizedRead.maximizeAfterExpand}).
   * @example
   * ```ts
   * await this.beginReadingMaximized(assertReadFocus) // maximizedByRead => true, sideBarsBeforeRead => { primaryVisible: true, widthWithoutPrimaryPx: 874, auxiliaryVisible: false }
   * ```
   */
  private async beginReadingMaximized(
    assertReadFocus: () => void,
  ): Promise<void> {
    try {
      this.maximizedByRead = true
      this.layoutBeforeReading =
        await this.maximizedRead.rememberSideBarsBeforeRead()
      assertReadFocus()
      await this.maximizedRead.maximizeActiveGroupForRead(assertReadFocus)
      // The secondary bar is measured at the Read itself, before the learner can resize the window.
      await this.maximizedRead.rememberAuxiliaryBarAtRead()
    } catch (error) {
      // A Read refused before its maximization begins no reading: the side bar hidden for the measurement is shown again, and the next Read measures anew.
      this.maximizedByRead = false
      await this.maximizedRead.showSideBarsHiddenByRead()
      throw error
    }
  }

  /**
   * Runs the editor's Expand for a Read or an Enlarge and keeps the sizes the editor groups had before it; called by {@link MaximizedRead.maximizeActiveGroupForRead} for a Read that could not measure the side bars, by {@link enlargePresentationPanel}, and by {@link MaximizedRead.expandToEndMaximization} where a Restore or a Close ends a maximization with the Expand.
   * Both need the Expand before their maximize toggle: the toggle ends a maximization that is on, and the editor does not report one (its layout read answers sizes only, and a group the learner maximized by hand or a pane read twice is such a state). The Expand ends whatever maximization there is and then gives the active group all the room, which no command of the editor undoes: the layout of before is kept in {@link groupSizesBeforeExpand} for {@link giveGroupSizesBackAfterExpand}. The first Expand since the groups last had their own sizes decides; a later one finds the groups resized already and keeps what is kept.
   * @param layoutBefore - The main editor's layout as it was before this Expand and before any maximization of the reader's; `undefined` when it could not be read, and nothing is kept then.
   * @returns Once the editor answered the Expand; the sizes are kept only then.
   * @throws A rejection of the editor's Expand; nothing is kept for it.
   * @example await this.expandKeepingGroupSizes(this.layoutBeforeReading)
   */
  private async expandKeepingGroupSizes(layoutBefore: unknown): Promise<void> {
    await this.executeEditorCommand('workbench.action.minimizeOtherEditors')
    this.groupSizesBeforeExpand ??= layoutBefore
  }

  /**
   * Reads the editor's layout, for {@link MaximizedRead.readEditorAreaWidthPx}, {@link MaximizedRead.rememberSideBarsBeforeRead}, {@link giveGroupSizesBackAfterExpand} and {@link giveLayoutOfBeforeRevealBack}.
   * @returns What `vscode.getEditorLayout` answered (for the editor part that has the focus), or `undefined` when the editor refused the read.
   * @example const layout = await this.readEditorLayout() // => { orientation: 1, groups: [{ size: 344 }, { size: 343 }] }
   */
  private async readEditorLayout(): Promise<unknown> {
    return this.executeEditorCommand<unknown>('vscode.getEditorLayout').then(
      undefined,
      () => undefined,
    )
  }

  /**
   * Names the tab that covers the captured source in its own editor group, as the cause of a live or replay arrangement that could not be confirmed; called by the live branch of {@link admitPresentation} and by {@link confirmEnteredComposition}.
   * @returns The obstacle text of {@link coveredSourceObstacle}, or `undefined` when the source's group shows the source or no group holds it.
   * @example
   * ```ts
   * throw new StudyError('PRESENTATION_UNAVAILABLE', 'The live Study layout could not be confirmed after Restore.', this.coveredSourceCause() ?? restored.reason)
   * ```
   */
  private coveredSourceCause(): string | undefined {
    const sourceUri = this.sourceUri?.toString()
    const isSource = (tab: vscode.Tab | undefined): boolean =>
      tab?.input instanceof vscode.TabInputText &&
      tab.input.uri.toString() === sourceUri
    const covered = vscode.window.tabGroups.all.find(
      (group) =>
        group.activeTab !== undefined &&
        !isSource(group.activeTab) &&
        group.tabs.some(isSource),
    )
    return covered?.activeTab
      ? coveredSourceObstacle(
          this.editorTabName(covered.activeTab),
          covered.viewColumn,
        )
      : undefined
  }

  /** Transfers only stable shared state, with renderer waits outside {@link withLayout} and preference persistence after confirmation. @example await this.performPresentation(input, transition, restoreFocus) */
  private async performPresentation(
    input: PresentationIntent,
    transition: NonNullable<StudyWorkspace['presentationTransition']>,
    restoreFocus?: ReturnType<StudyWorkspace['capturePresentationFocus']>,
    returnForeignFocus?: ForeignTabFocusReturn,
    requester: PresentationRequester = 'learner',
  ): Promise<PresentationState> {
    return await new PresentationChange(this.presentationChangeHost, {
      input,
      transition,
      restoreFocus,
      returnForeignFocus,
      requester,
    }).run()
  }

  /** Forwards to {@link PresentationReceipts.openArrangedPresentation}, which {@link performPresentation} asks before {@link placePresentation} (Cycle 0159). */
  private openArrangedPresentation(): boolean {
    return this.presentationReceipts.openArrangedPresentation()
  }

  /** Forwards to {@link PresentationReceipts.confirmEnteredComposition}, where this member's body moved (Cycle 0094 task 13). */
  private confirmEnteredComposition(
    input: PresentationIntent,
  ): PresentationState {
    return this.presentationReceipts.confirmEnteredComposition(input)
  }

  /** Captures only the displayed item's bounded reading state for {@link performPresentation}; it owns no runtime controls. @example await this.captureReadingPose(signal) */
  private async captureReadingPose(signal: AbortSignal): Promise<void> {
    const view = this.message(),
      model = view.model,
      panel = this.contextPanel
    const request: PresentationPoseCapture = {
      type: 'capture-presentation-pose',
      captureId: randomUUID(),
      presentationId: this.presentationId,
      expectedRevision: this.presentationControlRevision,
      revision: this.revision,
      itemId: model.selection.itemId,
      sourceHash: model.source.hash,
      studyId: model.selection.studyId,
      observationId: model.observation?.id,
      contentTab: view.contentTab ?? model.selection.tab,
    }
    this.presentationPoseRequest = request
    if (!panel)
      throw new Error(
        'Reading position capture could not reach the current explanation.',
      )
    await this.waitForReadingPose(
      panel,
      request,
      () => this.presentationPose?.captureId === request.captureId,
      'retained reading position',
      signal,
    )
    if (panel !== this.contextPanel)
      throw new Error(
        'Explanation ownership changed during reading position capture.',
      )
  }

  /** Requires an explicit restoration receipt from the current explanation before {@link performPresentation} commits its mode. @example await this.restoreReadingPose(signal) */
  private async restoreReadingPose(signal: AbortSignal): Promise<void> {
    const pose = this.presentationPose,
      panel = this.contextPanel,
      view = this.message(),
      model = view.model
    if (
      !pose ||
      pose.itemId !== model.selection.itemId ||
      pose.sourceHash !== model.source.hash ||
      pose.studyId !== model.selection.studyId ||
      pose.observationId !== model.observation?.id ||
      pose.contentTab !== (view.contentTab ?? model.selection.tab)
    )
      throw new Error(
        'The selected reading context changed before restoration.',
      )
    this.presentationPoseRestored = undefined
    // Rehydrating the same confirmed replay advances UI revisions; authorize only the unchanged evidence at its new revision.
    if (!panel)
      throw new Error(
        'Reading position restoration could not reach the current explanation.',
      )
    await this.waitForReadingPose(
      panel,
      { ...pose, type: 'restore-presentation-pose', revision: this.revision },
      () => this.presentationPoseRestored === pose.captureId,
      'restored reading position',
      signal,
    )
    if (panel !== this.contextPanel)
      throw new Error(
        'Explanation ownership changed during reading position restoration.',
      )
  }

  /** Bounds delivery and its receipt together for reading-pose callers so a stalled transport cannot prevent {@link close}. @example await this.waitForReadingPose(panel, request, received, 'retained reading position', signal) */
  private async waitForReadingPose(
    panel: vscode.WebviewPanel,
    message: PresentationPoseCapture | PresentationPoseRestore,
    received: () => boolean,
    description: string,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted()
    // Observe transport completion without awaiting it outside the same cancellable receipt deadline.
    const readDelivery = observeWebviewDelivery(panel.webview, message)
    await waitUntil(
      () => {
        const delivery = readDelivery()
        if (!delivery) return false
        if ('error' in delivery) throw delivery.error
        if (!delivery.accepted)
          throw new Error(
            'Reading position message could not reach the current explanation.',
          )
        return received()
      },
      description,
      PRESENTATION_READY_TIMEOUT_MS,
      signal,
    )
  }

  /**
   * Gives one of the reader's panes the keyboard and waits until both the editor and the pane's own document confirm it; called for the final reading restoration of a presentation change ({@link capturePresentationFocus}), for the presentation action `focus` ({@link focusCurrentPresentation}), and by {@link focusPaneForGridCommand} for a pane that is not the editor's active one.
   * @param panel - The Application pane or the Study pane.
   * @param signal - Ends the handshake with its reason.
   * @returns Once the pane's document reported the focus and the editor names the pane's tab as the active one.
   * @throws When the learner chose another pane or tab meanwhile, the window lost the focus, the pane was closed or replaced, and, with the sentence of {@link paneFocusFailure}, when the pane did not confirm the keyboard within {@link PRESENTATION_READY_TIMEOUT_MS}.
   * @example await this.focusPresentationPanel(panel, signal)
   */
  private async focusPresentationPanel(
    panel: vscode.WebviewPanel,
    signal?: AbortSignal,
  ): Promise<void> {
    const lifetime = this.lifetime,
      transition = this.presentationTransition
    const assertPlacement = this.retainPresentationPlacement(
        'focusPresentationPanel/assertPlacement',
        false,
      ),
      assertInitialFocus = this.retainPresentationPlacement(
        'focusPresentationPanel/assertInitialFocus',
      )
    const kind =
      panel === this.app
        ? 'codebook.scopedBrowser'
        : panel === this.contextPanel
          ? 'codebook.studyContext'
          : undefined
    if (!kind) throw new Error('Presentation panel ownership was lost.')
    const matches = (tab: vscode.Tab) =>
      tab.input instanceof vscode.TabInputWebview &&
      isCodebookPaneViewType(tab.input.viewType, kind)
    const hasTargetTabFocus = () => {
      const group = vscode.window.tabGroups.activeTabGroup
      return (
        group.viewColumn === panel.viewColumn &&
        Boolean(group.activeTab && matches(group.activeTab)) &&
        vscode.window.tabGroups.all
          .flatMap((group) => group.tabs)
          .filter(matches).length === 1
      )
    }
    // VS Code may retain its last text editor after webview focus; the owned native tab and document receipt decide focus.
    const isActive = () => panel.active && hasTargetTabFocus()
    let targetAcquired = false,
      focusDeparted = false
    const observeFocus = (): void => {
      const targetFocused = hasTargetTabFocus()
      // A return to the original editor is new learner intent, even if it ends before the next awaited response.
      if (targetAcquired && !targetFocused) focusDeparted = true
      targetAcquired ||= targetFocused
    }
    const focusChanges = [
      panel.onDidChangeViewState(observeFocus),
      vscode.window.tabGroups.onDidChangeTabGroups(observeFocus),
      vscode.window.tabGroups.onDidChangeTabs(observeFocus),
    ]
    const assertOwnedFocus = (): void => {
      observeFocus()
      if (focusDeparted) {
        if (
          transition === this.presentationTransition &&
          lifetime === this.lifetime
        )
          this.yieldFocusToLearner()
        throw new Error(
          'Native focus left the owned presentation target; the newer learner choice was preserved.',
        )
      }
      if (!targetAcquired) assertInitialFocus()
    }
    try {
      await focusWebview(panel, {
        signal,
        timeoutMs: PRESENTATION_READY_TIMEOUT_MS,
        isActive,
        assertBeforeCommit: assertOwnedFocus,
        assertCurrent: () => {
          this.assertLifetime(lifetime)
          assertPlacement()
          if (
            transition !== this.presentationTransition ||
            (panel !== this.app && panel !== this.contextPanel)
          )
            throw new Error('Presentation focus ownership changed.')
          if (!vscode.window.state.focused)
            throw new Error('The Codebook work window lost focus.')
          // Original focus is admissible only before acquisition; later departure permanently ends this handoff.
          assertOwnedFocus()
        },
      }).catch((error: unknown) => {
        throw this.paneFocusFailure(error, panel)
      })
    } finally {
      for (const subscription of focusChanges) subscription.dispose()
    }
  }

  /**
   * Words the end of a pane's focus handshake for the learner or agent who reads it; called by {@link focusPresentationPanel} with whatever {@link focusWebview} rejected with.
   * A wait of the handshake that ran out names an internal step ("owned presentation inner focus", "current presentation focus document"), and the caller's line or reason would show that text. It is replaced by {@link paneKeyboardTimeoutMessage}, which says which pane did not confirm the keyboard, for how long Codebook waited and what to do. Every other failure of the handshake is a sentence already (the window lost the focus, the learner chose another pane, the pane was closed) and is passed on as it is.
   * @param error - What the handshake rejected with.
   * @param panel - The pane that was asked.
   * @returns An error with the sentence for a {@link WaitTimeoutError}; the given error otherwise.
   * @example throw this.paneFocusFailure(error, panel) // => Error: Codebook asked the Explanation pane to take the keyboard, and the pane did not confirm it within 5 seconds. …
   */
  private paneFocusFailure(
    error: unknown,
    panel: vscode.WebviewPanel,
  ): unknown {
    if (!(error instanceof WaitTimeoutError)) return error
    return new Error(
      paneKeyboardTimeoutMessage(
        panel === this.app ? 'Application' : 'Explanation',
        PRESENTATION_READY_TIMEOUT_MS,
      ),
    )
  }

  /**
   * Gives one of the reader's panes the editor's focus before a command that acts on the active editor group; called by the action Arrange Study Workspace and by {@link enlargePresentationPanel}.
   * Those commands need the pane to be the editor's active one, not a report of the pane's own document, so for a pane the editor already names as active no report is waited for. Revealing such a pane once more makes the editor focus the frame around the pane's document, which can take the keyboard from that document without any focus event: {@link focusPresentationPanel} then waited its whole bound for a report that could not come, and the command did not run (2 of 8 Arranges after a Read of the explanation ended that way after five seconds; measured natively on 2026-10-07 in VS Code 1.140.0 for Linux). A pane whose document says that it has the keyboard is therefore left as it is; an active pane that does not say so (the keyboard is in a view, the terminal or a side bar, or the pane's page reports nothing) is revealed with the focus, and the command goes on at once. Any other pane gets the full handshake, whose reveal brings the focus event the report answers.
   * @param panel - The pane the command acts on, one of the reader's two.
   * @returns At once for the editor's active pane; otherwise once {@link focusPresentationPanel} confirmed the focus.
   * @throws What {@link focusPresentationPanel} throws for a pane that is not the active one.
   * @example await this.focusPaneForGridCommand(this.contextPanel)
   */
  private async focusPaneForGridCommand(
    panel: vscode.WebviewPanel,
  ): Promise<void> {
    if (!this.isEditorsActivePane(panel)) {
      await this.focusPresentationPanel(panel)
      return
    }
    // The keyboard may be outside the editor area while the pane is the active editor: the pane takes it, and nothing waits for its document.
    if (!this.reportsKeyboard(panel)) this.revealPane(panel, undefined, false)
  }

  /**
   * Says whether a pane's own document last reported that it has the keyboard; asked by {@link focusPaneForGridCommand} for the editor's active pane.
   * @param panel - The Application pane or the Study pane.
   * @returns What the Study pane last reported ({@link studyPaneReportsKeyboard}); `false` for the Application pane, whose page sends no such report.
   * @example this.reportsKeyboard(this.contextPanel) // => true after the learner clicked into the Study pane
   */
  private reportsKeyboard(panel: vscode.WebviewPanel): boolean {
    return panel === this.contextPanel && this.studyPaneReportsKeyboard
  }

  /**
   * Says whether the editor names one of the reader's panes as its active editor; asked by {@link focusPaneForGridCommand}.
   * @param panel - The Application pane or the Study pane.
   * @returns `true` when the pane reports itself active and its tab is the one the active tab group shows in the pane's column; `false` otherwise, also while another editor part or a text editor is the active one.
   * @example this.isEditorsActivePane(this.contextPanel) // => true during a Read of the explanation
   */
  private isEditorsActivePane(panel: vscode.WebviewPanel): boolean {
    const group = vscode.window.tabGroups.activeTabGroup
    return (
      panel.active &&
      group.viewColumn === panel.viewColumn &&
      this.isCodebookPaneInput(
        group.activeTab?.input,
        this.paneViewTypeOf(panel),
      )
    )
  }

  /**
   * Names the view type of one of the reader's two panes; asked by {@link isEditorsActivePane} to find the pane's tab.
   * @param panel - The Application pane or the Study pane.
   * @returns `'codebook.scopedBrowser'` for the Application pane, `'codebook.studyContext'` for the Study pane.
   * @example this.paneViewTypeOf(this.app) // => 'codebook.scopedBrowser'
   */
  private paneViewTypeOf(
    panel: vscode.WebviewPanel,
  ): 'codebook.scopedBrowser' | 'codebook.studyContext' {
    return panel === this.app
      ? 'codebook.scopedBrowser'
      : 'codebook.studyContext'
  }

  /** Opens a closed reader for a focused Read command, then makes its owned pane readable without changing the selected item or run. @example await this.readStudyPane('source') */
  private async readStudyPane(
    region: 'app' | 'source' | 'context',
    signal?: AbortSignal,
  ): Promise<void> {
    if (region === 'context' && this.summaryComposition) {
      await this.showLearningSummary(signal)
      return
    }
    if (!vscode.window.state.focused)
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'Focus the Codebook work window before reading a pane.',
      )
    const focusLoss = new AbortController()
    const focusLost = new StudyError(
      'PRESENTATION_UNAVAILABLE',
      'The Codebook work window lost focus during Read. Retry Read from that window.',
    )
    const windowFocus = vscode.window.onDidChangeWindowState((state) => {
      if (!state.focused) focusLoss.abort(focusLost)
    })
    const readSignal = signal
      ? AbortSignal.any([signal, focusLoss.signal])
      : focusLoss.signal
    const assertReadFocus = (): void => {
      readSignal.throwIfAborted()
      if (!vscode.window.state.focused) throw focusLost
    }
    try {
      assertReadFocus()
      // Read Source is an explicit source choice even when its existing tab needs no render.
      if (region === 'source') this.keyboardOutsideEditors = undefined
      // Keep the departure latch through Open, source acquisition, pane reveal and native maximization.
      if (!this.opened) await this.open(readSignal)
      assertReadFocus()
      const selection = JSON.stringify(this.selection),
        bundle = this.recordingActive ? this.playback?.bundle() : undefined
      /** Refuses once the learner selected another study or the recording shows another moment. */
      const assertSameStudy = (): void => {
        if (
          selection !== JSON.stringify(this.selection) ||
          (bundle && bundle !== this.playback?.bundle())
        )
          throw new StudyError(
            'PRESENTATION_UNAVAILABLE',
            'The selected study changed while reading a pane. Inspect its current state.',
          )
      }
      const focusBeforeRead = this.maximizedRead.readingFocusOrigin()
      const assertPlacement = this.retainPresentationPlacement(
        'readStudyPane/assertPlacement',
        false,
      )
      if (region === 'source')
        await this.maximizedRead.readCapturedSource(
          readSignal,
          assertReadFocus,
          assertPlacement,
        )
      else
        await this.maximizedRead.frontPaneForRead(
          region,
          readSignal,
          assertReadFocus,
        )
      assertReadFocus()
      assertPlacement()
      assertSameStudy()
      const focusedPane = this.trackFocusedStudyPane(true, focusBeforeRead)
      try {
        // Maximize may settle after a newer learner tab choice; only its original owned target may publish Read success.
        assertReadFocus()
        await this.maximizedRead.maximizeForRead(assertReadFocus)
        assertReadFocus()
        focusedPane.assertCurrent()
        assertPlacement()
        assertSameStudy()
        if (region === 'source' && !this.sourceReady())
          throw new StudyError(
            'EVIDENCE_UNAVAILABLE',
            'The selected captured source is no longer visible in its native pane.',
          )
        this.layoutReceipt = undefined
        this.enlargedLayoutReceipt = undefined
        this.presentationConfirmed = false
        this.presentationReason = `Focused ${READ_PANE_NAMES[region]}. The ${this.hasComposition() ? 'app/source' : 'three-pane Study'} split is not confirmed. Use the pane controls or Restore layout.`
        this.errors.delete('reading')
        this.publish()
      } finally {
        focusedPane.dispose()
      }
    } finally {
      windowFocus.dispose()
    }
  }

  /** Forwards to {@link PresentationGuards.trackFocusedStudyPane}, where this member's body moved (Cycle 0094 task 13). */
  private trackFocusedStudyPane(
    requireOwned?: Parameters<PresentationGuards['trackFocusedStudyPane']>[0],
    fallbackOrigin?: Parameters<PresentationGuards['trackFocusedStudyPane']>[1],
  ): {
    /** Throws when the learner changed the focus since the watch began; a focus the measurement borrowed and has not given back yet is no such change. */
    assertUndeparted(): void
    assertCurrent(): void
    beforeScopeFocus(acquire?: RepositoryFocusTarget): void
    endReadMaximization(end: () => Promise<void>): Promise<void>
    dispose(): void
  } {
    return this.presentationGuards.trackFocusedStudyPane(
      requireOwned,
      fallbackOrigin,
    )
  }

  /**
   * Enlarges an owned pane while retaining the measured grid that {@link tryConfirmEnlargedLayout} restores; called by both Study Enlarge actions ("Enlarge application", "Enlarge explanation").
   * It ends a reading that is on (the side bars the Read hid are shown again), runs the editor's Expand and then its maximize toggle. The Expand resizes every group, so the layout of before is kept ({@link expandKeepingGroupSizes}, {@link MaximizedRead.groupSizesBeforeEnlarge}). An Enlarge ends in one of these ways: its own way back, a Restore of a confirmed three-pane arrangement, applies the measured layout again ({@link tryConfirmEnlargedLayout}); any other Restore ends the maximization with Expand and arranges, or gives the kept sizes back where it arranges nothing; a Close ends the maximization and gives the kept sizes back ({@link endEnlargementAtClose}); a Read or another Enlarge goes on from it and keeps the sizes of before the first; the learner's own maximize toggle leaves the expanded sizes until one of the others.
   * @param panel - The pane to enlarge, one of the reader's two.
   * @returns Once the editor answered the maximize toggle and the state is published.
   * @throws When the pane cannot take the focus, when the learner changed the focus or the panes meanwhile, and a rejection of an editor command; after the Expand the groups then get their sizes back, unless the learner's change stops that ({@link MaximizedRead.maximizeAfterExpand}).
   * @example await this.enlargePresentationPanel(this.app!)
   */
  private async enlargePresentationPanel(
    panel: vscode.WebviewPanel,
  ): Promise<void> {
    const previous = this.enlargedLayoutReceipt,
      confirmed = this.presentationState().layoutConfirmed
    const receipt = confirmed
      ? this.layoutReceipt
      : previous?.mode === this.presentationMode &&
          previous.receipt === this.layoutReceipt
        ? previous.receipt
        : undefined
    const expectedSignature = confirmed
      ? receipt?.signature
      : previous?.expandedSignature
    // Native focus must belong to the requested pane before Expand or Maximize changes the editor grid.
    await this.focusPaneForGridCommand(panel)
    const before = receipt
      ? await this.readPassivePresentationLayout()
      : undefined
    const retained = Boolean(
      receipt &&
      before !== undefined &&
      JSON.stringify(before) === expectedSignature &&
      this.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all) &&
      this.sameStudyPanePositions(receipt.panes),
    )
    const layoutBefore =
      await this.maximizedRead.groupSizesBeforeEnlarge(before)
    const assertRetained = this.retainPresentationPlacement(
      'enlargePresentationPanel/assertRetained',
    )
    this.enlargedLayoutReceipt = undefined
    this.presentationConfirmed = false
    try {
      // Expand exits any previous maximization and changes the group sizes; the sizes of before are kept for the way out, and the expanded ones are captured before Maximize.
      await this.expandKeepingGroupSizes(layoutBefore)
      let expanded: unknown
      await this.maximizedRead.maximizeAfterExpand(assertRetained, async () => {
        this.maximizedByRead = false
        await this.maximizedRead.showSideBarsHiddenByRead()
        assertRetained()
        expanded = retained
          ? await this.readPassivePresentationLayout()
          : undefined
        assertRetained()
        await this.executeEditorCommand(
          'workbench.action.toggleMaximizeEditorGroup',
        )
        assertRetained()
      })
      if (retained && expanded !== undefined && receipt) {
        this.enlargedLayoutReceipt = {
          receipt,
          mode: this.presentationMode,
          expandedSignature: JSON.stringify(expanded),
        }
      }
    } finally {
      this.publish()
    }
  }

  /**
   * Arranges the Study panes for {@link ReaderEntry.arrangePanes} while the placement guards take the editor's report of another own pane as the active one for no change of the learner's; called by {@link ReaderEntry.arrangePanes} in place of {@link arrange}.
   * @param signal - The entry's cancellation.
   * @param retainLayout - What {@link arrange} takes as its third argument.
   * @param retiredContextGroup - What {@link arrange} takes as its sixth argument.
   * @returns Once {@link arrange} has finished; the acceptance ends with it, also when it throws.
   * @example await this.arrangeForEntry(signal, false, undefined)
   */
  private async arrangeForEntry(
    signal: AbortSignal | undefined,
    retainLayout: boolean,
    retiredContextGroup: Parameters<StudyWorkspace['arrange']>[5],
  ): Promise<void> {
    this.acceptingOwnPaneFocusReports++
    try {
      await this.arrange(
        signal,
        'study',
        retainLayout,
        undefined,
        undefined,
        retiredContextGroup,
        true,
      )
    } finally {
      this.acceptingOwnPaneFocusReports--
    }
  }

  /** Forwards to {@link PresentationGuards.adoptOwnPaneFocusReport}, where this member's body moved (Cycle 0094 task 13), with the panes' active states as a placement guard reads them now ({@link PlacementReport.paneActivityForPlacement}). */
  private adoptOwnPaneFocusReport<
    Baseline extends {
      nativeGroup: vscode.TabGroup
      focusedGroup: unknown
      appActive: boolean | undefined
      contextActive: boolean | undefined
      settledPanes?: SettledPaneActivities
      retainedFocus: { editor: string; group: unknown }
    },
  >(accepts: boolean, active: vscode.TabGroup, baseline: Baseline): Baseline {
    return this.presentationGuards.adoptOwnPaneFocusReport(
      accepts,
      active,
      baseline,
      {
        appActive: this.placementReport.paneActivityForPlacement(
          this.app,
          'codebook.scopedBrowser',
        ),
        contextActive: this.placementReport.paneActivityForPlacement(
          this.contextPanel,
          'codebook.studyContext',
        ),
      },
    )
  }

  /** Forwards to {@link PresentationGuards.isApplicationInactiveReportNoise}, where this member's body moved (Cycle 0094 task 13). */
  private isApplicationInactiveReportNoise(
    armedActive: boolean | undefined,
  ): boolean {
    return this.presentationGuards.isApplicationInactiveReportNoise(armedActive)
  }

  /** Protects passive awaits in {@link performPresentation} from adopting learner pane/group/focus changes. @param callSite - Short name of the caller and its guard (`method/variable`), printed in a refusal's report so a native take can tell which await refused. @param retainFocus - Compares the focused group, tab and text editor too. @param acceptWikiGroupReturn - Takes the editor's own selection of the Repository Wiki's group beside the identical text editor as no change ({@link isWikiGroupBesideTextEditor}); only the borrow receipt of {@link readMainEditorGrid} asks for it (finding 606). @param acceptsOwnPaneEcho - Asked when only focus comparisons failed: `true` takes the change for the editor's own activation of a Study pane's group right after a placement's source show ({@link placePresentation}), no change of the learner's. @example const assertRetained = this.retainPresentationPlacement('open/assertPlacement'); */
  private retainPresentationPlacement(
    callSite: string,
    retainFocus = true,
    acceptWikiGroupReturn = false,
    acceptsOwnPaneEcho?: () => boolean,
  ): () => void {
    const armed = this.armPlacementReport(
      'retainPresentationPlacement',
      callSite,
    )
    const transition = this.presentationTransition,
      lifetime = this.lifetime
    const panes = this.studyPanePositions(),
      groups = vscode.window.tabGroups.all.map((group) => ({
        group,
        column: group.viewColumn,
      }))
    let nativeGroup = vscode.window.tabGroups.activeTabGroup,
      focusedTab = nativeGroup.activeTab
    let focusedGroup = this.editorGroupIdentities.get(nativeGroup)
    let focusedWebview =
      focusedTab?.input instanceof vscode.TabInputWebview
        ? focusedTab.input.viewType
        : undefined
    let focusedWebviewCloseRevision =
      focusedWebview === undefined
        ? undefined
        : this.webviewCloseRevisions.get(focusedWebview)
    const backgroundSourceColumn = vscode.window.activeTextEditor?.viewColumn,
      registeringApp = this.initialAppPlacement?.panel
    const coveredBackgroundSource = Boolean(
      registeringApp &&
      registeringApp === this.app &&
      focusedWebview !== undefined &&
      backgroundSourceColumn !== undefined &&
      backgroundSourceColumn === registeringApp.viewColumn &&
      backgroundSourceColumn !== nativeGroup.viewColumn,
    )
    // A new pane the editor has not reported yet is read from the tab model (Issue 398 Task 15).
    const appActivity = (): boolean | undefined =>
        this.placementReport.paneActivityForPlacement(
          this.app,
          'codebook.scopedBrowser',
        ),
      contextActivity = (): boolean | undefined =>
        this.placementReport.paneActivityForPlacement(
          this.contextPanel,
          'codebook.studyContext',
        )
    // Only owned active webviews make the last-text receipt irrelevant; elsewhere its changes still protect learner focus.
    const focusedSource = () =>
      appActivity() || contextActivity()
        ? undefined
        : vscode.window.activeTextEditor?.document.uri.toString()
    const source = focusedSource()
    // The text tab the tab model already names in front of the active group while the editor still reports no text editor for it, or the one of a tab that closed: VS Code 1.149.0 reports it some milliseconds after a close put it in front, also after the close answered (Cycle 0161 take `fresh-recording-open`). That report only catches up with the state seen here.
    const frontTextUri = this.textTabUri(focusedTab),
      unreportedFront =
        frontTextUri !== undefined &&
        vscode.window.activeTextEditor?.document.uri.toString() !== frontTextUri
          ? { uri: frontTextUri, column: nativeGroup.viewColumn }
          : undefined
    let appActive = appActivity(),
      contextActive = contextActivity()
    // What the panes report once the editor told them of the own pane whose group's change was taken for no change; none was yet.
    let settledPanes: SettledPaneActivities | undefined
    // The focused group this receipt compares; only a receipt that accepts it follows the editor's own return to the Wiki's group (finding 606).
    let retainedFocus = {
      editor: textEditorFocusState(vscode.window.activeTextEditor),
      group: focusedGroup,
    }
    // Only the entry's own arrangement takes the editor's report of another own pane as no change of the learner's.
    const acceptsOwnPaneReport =
      this.acceptingOwnPaneFocusReports > 0 &&
      this.isCodebookPaneInput(focusedTab?.input, ...STUDY_PANE_KINDS)
    // The cold app may clear its covered text receipt after registration, while the same native Wiki survives this passive read.
    const isSameSource = (): boolean =>
      source === focusedSource() ||
      (unreportedFront !== undefined &&
        focusedSource() === unreportedFront.uri &&
        this.isFrontTextTabReportedInColumn(unreportedFront)) ||
      (coveredBackgroundSource &&
        registeringApp === this.app &&
        focusedSource() === undefined)
    // Retire only this operation's focus ownership; an older passive read cannot suppress a newer transition's recovery.
    const yieldIfCurrent = (): void => {
      if (
        transition === this.presentationTransition &&
        lifetime === this.lifetime
      )
        this.yieldFocusToLearner()
    }
    return (): void => {
      const active = vscode.window.tabGroups.activeTabGroup
      // Cursor 3.27.22 names the Application's group active again moments after the Study pane took the focus; the entry's arrangement takes that report as no change of the learner's.
      ;({
        nativeGroup,
        focusedTab,
        focusedGroup,
        focusedWebview,
        focusedWebviewCloseRevision,
        appActive,
        contextActive,
        settledPanes,
        retainedFocus,
      } = this.adoptOwnPaneFocusReport(acceptsOwnPaneReport, active, {
        nativeGroup,
        focusedTab,
        focusedGroup,
        focusedWebview,
        focusedWebviewCloseRevision,
        appActive,
        contextActive,
        settledPanes,
        retainedFocus,
      }))
      appActive = retainedPaneActivity(
        appActive,
        settledPanes?.Application,
        this.paneViewStateReports.Application,
      )
      contextActive = retainedPaneActivity(
        contextActive,
        settledPanes?.Study,
        this.paneViewStateReports.Study,
      )
      retainedFocus = adoptWikiGroupReturn(
        retainedFocus,
        {
          editor: textEditorFocusState(vscode.window.activeTextEditor),
          group: this.editorGroupIdentities.get(active),
        },
        isWikiGroupBesideTextEditor(
          acceptWikiGroupReturn,
          vscode.window.activeTextEditor,
          active,
          () => this.ownsRepositoryWikiPane(),
        ),
      )
      const sameWebviewTab = this.isSameWebviewTab(active, {
        nativeGroup,
        focusedTab,
        focusedGroup,
        focusedWebview,
      })
      // Each comparison is kept apart, so a refusal's report names the ones that failed.
      const checks = {
          groups: this.sameEditorGroups(groups, vscode.window.tabGroups.all),
          panePositions: this.sameStudyPanePositions(panes),
          focusGroup:
            retainedFocus.group ===
            this.editorGroupIdentities.get(
              vscode.window.tabGroups.activeTabGroup,
            ),
          webviewTab: focusedWebview === undefined || sameWebviewTab,
          closeRevision:
            focusedWebview === undefined ||
            focusedWebviewCloseRevision ===
              this.webviewCloseRevisions.get(focusedWebview),
          source: isSameSource(),
          appActive:
            appActive === appActivity() ||
            this.isApplicationInactiveReportNoise(appActive),
          contextActive: contextActive === contextActivity(),
        },
        // Only the focus moved, to a Study pane's group the editor named active right after the placement's source show: no change of the learner's; the placement gives the source its keyboard back.
        failedChecks = failedPlacementChecks(
          checks,
          retainFocus,
          acceptsOwnPaneEcho,
        )
      if (!failedChecks.length) return
      yieldIfCurrent()
      throw this.placementReport.refusePlacement(armed, failedChecks)
    }
  }

  /**
   * Says whether the webview tab a placement guard noted is still the one in front, also when the editor moved it to a new group object of the same group; asked by the guard of {@link retainPresentationPlacement} for its `webviewTab` comparison.
   * The same tab object is the same tab. Otherwise the active group must be another object of the noted group, show a webview of the noted kind in front, and both the noted and the active group must hold exactly one webview of that kind, so a second pane of the kind is never taken for it.
   * @param active - The active tab group now.
   * @param noted - The group, its identity, the front tab and the webview kind the guard noted.
   * @returns `true` when the noted webview tab is still in front; `false` otherwise.
   * @example this.isSameWebviewTab(vscode.window.tabGroups.activeTabGroup, { nativeGroup, focusedTab, focusedGroup, focusedWebview: 'codebook.studyContext' }) // => true for the Study pane in front of a re-created group
   */
  private isSameWebviewTab(
    active: vscode.TabGroup,
    noted: {
      nativeGroup: vscode.TabGroup
      focusedTab: vscode.Tab | undefined
      focusedGroup: unknown
      focusedWebview: string | undefined
    },
  ): boolean {
    if (active.activeTab === noted.focusedTab) return true
    const input = active.activeTab?.input
    // Only another object of the noted group, with a webview of the noted kind in front, can be the same tab.
    if (
      active === noted.nativeGroup ||
      !noted.focusedGroup ||
      noted.focusedGroup !== this.editorGroupIdentities.get(active) ||
      !(input instanceof vscode.TabInputWebview) ||
      input.viewType !== noted.focusedWebview
    )
      return false
    const webviewsOfKind = (group: vscode.TabGroup): number =>
      group.tabs.filter(
        (tab) =>
          tab.input instanceof vscode.TabInputWebview &&
          tab.input.viewType === noted.focusedWebview,
      ).length
    return (
      webviewsOfKind(noted.nativeGroup) === 1 && webviewsOfKind(active) === 1
    )
  }

  /**
   * Creates pinned final-column panes for {@link placePresentation}, adopts drained leases, then retires only their predecessors.
   * @param beforeCreation - Runs before each pane is created and while a created pane waits to register: the placement gives the source back the keyboard an echo of its source show took, so the new pane neither opens in a Study pane's group that holds the keyboard nor stays active in its own.
   * @example await this.replacePresentationPanels(mode, signal, assertCurrent, viewports, giveSourceItsKeyboardBack)
   */
  private async replacePresentationPanels(
    mode: PresentationMode,
    signal: AbortSignal,
    assertCurrent: () => void,
    viewports: readonly BrowserViewport[],
    beforeCreation?: () => Promise<void>,
  ): Promise<void> {
    const previousApp = this.app,
      previousContext = this.contextPanel,
      descriptor = STUDY_PRESENTATIONS[mode]
    if (!previousApp || !previousContext)
      throw new Error('The current presentation panes are unavailable.')
    const roles = [
      {
        region: 'app',
        panel: previousApp,
        kind: 'codebook.scopedBrowser',
        column: descriptor.appColumn,
        previousColumn: previousApp.viewColumn,
      },
      {
        region: 'contextPanel',
        panel: previousContext,
        kind: 'codebook.studyContext',
        column: descriptor.contextColumn,
        previousColumn: previousContext.viewColumn,
      },
    ] as const
    const matches = (tab: vscode.Tab, kind: string) =>
      tab.input instanceof vscode.TabInputWebview &&
      isCodebookPaneViewType(tab.input.viewType, kind)
    const groups = vscode.window.tabGroups.all.map((group) => ({
      group,
      column: group.viewColumn,
    }))
    const replacements = new Map<
      (typeof roles)[number]['region'],
      vscode.WebviewPanel
    >()
    const registered = new Set<(typeof roles)[number]['region']>()
    const closed = new Set<vscode.WebviewPanel>(),
      subscriptions: vscode.Disposable[] = []
    const expectedPinnedTabCounts = new Map(
      roles.map((role) => [
        role.region,
        (vscode.window.tabGroups.all
          .find((group) => group.viewColumn === role.column)
          ?.tabs.filter((tab) => matches(tab, role.kind) && !tab.isPreview)
          .length ?? 0) + 1,
      ]),
    )
    const editorScope = this.presentationEditorScope
    const isRegistered = (
      role: (typeof roles)[number],
      panel: vscode.WebviewPanel,
    ) => {
      const destination = vscode.window.tabGroups.all.find(
        (group) => group.viewColumn === role.column,
      )
      // Same-column overlap adds one pinned tab; native panel visibility identifies it across host wrapper resyncs.
      const pinned =
        destination?.tabs.filter(
          (tab) => matches(tab, role.kind) && !tab.isPreview,
        ) ?? []
      return (
        panel.viewColumn === role.column &&
        panel.visible &&
        !panel.active &&
        pinned.length === expectedPinnedTabCounts.get(role.region) &&
        Boolean(
          destination?.activeTab && pinned.includes(destination.activeTab),
        )
      )
    }
    const assertRetained = (): void => {
      signal.throwIfAborted()
      assertCurrent()
      if (!this.sameEditorGroups(groups, vscode.window.tabGroups.all))
        throw new Error(
          'Native editor groups changed during pane creation; the learner arrangement was preserved.',
        )
      if (this.app !== previousApp || this.contextPanel !== previousContext)
        throw new Error(
          'A current presentation pane was closed during handoff.',
        )
      if (closed.size)
        throw new Error(
          'A replacement presentation pane was closed before adoption.',
        )
      // A verified first replacement cannot become a new baseline while the second registers.
      if (
        roles.some(
          (role) =>
            role.panel.viewColumn !== role.previousColumn ||
            (registered.has(role.region) &&
              !isRegistered(role, replacements.get(role.region)!)),
        )
      ) {
        this.yieldFocusToLearner()
        throw new Error(
          'A presentation pane moved during creation; the later learner arrangement was preserved.',
        )
      }
    }
    try {
      for (const role of roles) {
        // A pane created while an echo of the source show holds a Study pane's group would open there with the keyboard and never register as pinned and inactive.
        await beforeCreation?.()
        assertRetained()
        const tabs = vscode.window.tabGroups.all
          .flatMap((group) => group.tabs)
          .filter((tab) => matches(tab, role.kind))
        if (tabs.length !== 1)
          throw new Error('The current presentation tab is not unique.')
        // The retained predecessor can be a moved preview; only this owned creation adds one pinned replacement.
        if (role.previousColumn === role.column)
          for (const kind of [
            role.kind,
            `${MAIN_THREAD_WEBVIEW_PREFIX}${role.kind}`,
          ]) {
            editorScope?.overlappingPanes.set(`webview:${kind}`, {
              column: role.column,
              tabCount: tabs.length + 1,
              previewCount: tabs.filter((tab) => tab.isPreview).length,
            })
          }
        // Actual layout transactions need fresh documents; same-column reuse can omit native inner-focus delivery.
        const replacement = vscode.window.createWebviewPanel(
          role.kind,
          role.panel.title,
          { viewColumn: role.column, preserveFocus: true },
          {
            enableScripts: true,
            localResourceRoots: [],
            retainContextWhenHidden: true,
          },
        )
        replacements.set(role.region, replacement)
        subscriptions.push(
          replacement.onDidDispose(() => closed.add(replacement)),
        )
        await waitUntil(
          async () => {
            // An echo that activated a replacement's group keeps that replacement active, which the retained-placement check refuses: the source gets its keyboard back first.
            await beforeCreation?.()
            assertRetained()
            return isRegistered(role, replacement)
          },
          'pinned replacement presentation pane',
          PRESENTATION_READY_TIMEOUT_MS,
          signal,
        )
        registered.add(role.region)
      }
      assertRetained()
      const replacementApp = replacements.get('app'),
        replacementContext = replacements.get('contextPanel')
      // No await separates lease adoption from listener ownership; disposal cannot land between these stages.
      if (replacementApp) {
        for (const viewport of viewports)
          viewport.rebindPanel(replacementApp, signal)
        this.bindApplicationPanel(replacementApp)
        // Retired replay pixels no longer confirm this document; preserve the bundle for the next explicit presentation.
        if (this.recordingActive && this.replayViewport) {
          this.replayNeedsReveal = true
          this.playback?.hide()
        }
        this.initialAppPlacement?.registration?.dispose()
        this.initialAppPlacement = undefined
      }
      if (replacementContext) this.bindContextPanel(replacementContext)
      if (replacementApp) this.placementReport.disposePane(previousApp)
      if (replacementContext) this.placementReport.disposePane(previousContext)
      await waitUntil(
        () => {
          signal.throwIfAborted()
          assertCurrent()
          if (!this.sameEditorGroups(groups, vscode.window.tabGroups.all))
            throw new Error(
              'Native editor groups changed while retiring previous panes.',
            )
          return roles.every((role) => {
            const current = this[role.region],
              expected = replacements.get(role.region) ?? role.panel
            if (current !== expected)
              throw new Error(
                'A current presentation pane was closed after adoption.',
              )
            const tabs = vscode.window.tabGroups.all
              .flatMap((group) => group.tabs)
              .filter((tab) => matches(tab, role.kind))
            const destination = vscode.window.tabGroups.all.find(
              (group) => group.viewColumn === role.column,
            )
            return (
              current.viewColumn === role.column &&
              current.visible &&
              tabs.length === 1 &&
              !tabs[0]!.isPreview &&
              destination?.activeTab === tabs[0]
            )
          })
        },
        'unique pinned presentation panes',
        PRESENTATION_READY_TIMEOUT_MS,
        signal,
      )
    } finally {
      editorScope?.overlappingPanes.clear()
      for (const subscription of subscriptions) subscription.dispose()
      // Failed creation removes only unadopted owned panes; adopted state never rolls back over newer learner input.
      for (const [region, replacement] of replacements)
        if (this[region] !== replacement)
          this.placementReport.disposePane(replacement)
    }
  }

  /**
   * Finds the preview tab a presentation change is refused for: a moved pane takes the preview place of its destination group, and Codebook cannot keep this tab open for the learner. Called by {@link assertPreviewsKept}.
   * @returns The first preview tab that {@link keepPreviewTabs} did not keep and {@link placePresentation} cannot pin (neither a Codebook pane nor an unedited text tab), with its group; `undefined` when there is none.
   * @example
   * ```ts
   * const unkept = this.unkeptPreview()
   * if (unkept) throw new StudyError('PRESENTATION_UNAVAILABLE', foreignPreviewObstacle(this.editorTabName(unkept.tab), unkept.group.viewColumn))
   * ```
   */
  private unkeptPreview():
    { tab: vscode.Tab; group: vscode.TabGroup } | undefined {
    return tabsWithGroups().find(
      ({ tab }) =>
        tab.isPreview &&
        !this.isCodebookPaneInput(
          tab.input,
          'codebook.scopedBrowser',
          'codebook.studyContext',
        ) &&
        !(tab.input instanceof vscode.TabInputText && !tab.isDirty),
    )
  }

  /**
   * Keeps the window's preview tabs ({@link keepPreviewTabs}) and refuses a presentation change for one that stays a preview; called before that change closes, opens or moves anything: by the selection that closes an earlier session's leftovers, {@link performPresentation} and {@link placePresentation}.
   * @param signal - The change's cancellation.
   * @throws A `PRESENTATION_UNAVAILABLE` {@link StudyError} that names the tab ({@link foreignPreviewObstacle}).
   * @example await this.assertPreviewsKept(signal)
   */
  private async assertPreviewsKept(signal: AbortSignal): Promise<void> {
    await this.keepPreviewTabs(signal, 'all')
    const unkept = this.unkeptPreview()
    if (unkept)
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        foreignPreviewObstacle(
          this.editorTabName(unkept.tab),
          unkept.group.viewColumn,
        ),
      )
  }

  /**
   * Names an editor tab the way its tab strip shows it, for the shared foreign-preview obstacle text of {@link placePresentation} and {@link readMainEditorGrid}.
   * @param tab - A tab of any editor group.
   * @returns A text tab's file name, otherwise the tab's label.
   * @example this.editorTabName(signInFormPreview) // => 'sign-in-form.tsx'
   */
  private editorTabName(tab: vscode.Tab): string {
    return tab.input instanceof vscode.TabInputText
      ? basename(tab.input.uri.fsPath)
      : tab.label
  }

  /**
   * Says whether the Study's panes stand where a presentation mode puts them (the Application, the Study pane and the source in the mode's columns); asked by {@link PlacedSource.giveKeyboardBackInPlace} after it showed the source again for an echo, before it writes or confirms the layout.
   * @param descriptor - The mode's columns.
   * @returns `true` when the current panes stand in their columns.
   * @example this.panesStandAt(STUDY_PRESENTATIONS['study-workspace']) // => false once the learner moved the Study pane into the Application's group
   */
  private panesStandAt(
    descriptor: (typeof STUDY_PRESENTATIONS)[PresentationMode],
  ): boolean {
    const panes = this.studyPanePositions()
    return (
      panes.app === this.app &&
      panes.context === this.contextPanel &&
      panes.appColumn === descriptor.appColumn &&
      panes.contextColumn === descriptor.contextColumn &&
      panes.sourceColumn === descriptor.sourceColumn
    )
  }

  /**
   * Waits for a show of the source that a placement issued again, bounded by {@link PRESENTATION_READY_TIMEOUT_MS} and the placement's signal, so a stalled native show cannot hold the placement, nor a Close queued behind it; called by the echo host of {@link placePresentation}. A show that ends after the wait gave up is settled by {@link settleLateSourceShow}.
   * @param showing - The pending show.
   * @param signal - The placement's signal.
   * @param sourceUri - The captured source the show opens.
   * @throws The wait's timeout when the show did not answer in time, the abort reason when the placement was cancelled, and whatever the show rejected with.
   * @example await this.showWithinPlacement(this.showTextDocumentNoted(document, options), signal, sourceUri)
   */
  private async showWithinPlacement(
    showing: Thenable<unknown>,
    signal: AbortSignal,
    sourceUri: vscode.Uri,
  ): Promise<void> {
    let answer: { failure?: unknown } | undefined
    void Promise.resolve(showing).then(
      () => {
        answer = {}
      },
      (failure: unknown) => {
        answer = { failure }
      },
    )
    const lifetime = this.lifetime
    try {
      await waitUntil(
        () => {
          // The show's own failure ends the wait with it.
          if (answer && 'failure' in answer) throw answer.failure
          return answer !== undefined
        },
        'the source shown again with the keyboard',
        PRESENTATION_READY_TIMEOUT_MS,
        signal,
      )
    } catch (error) {
      // The show is still in the editor: whatever it opens when it ends belongs to no presentation.
      if (answer === undefined)
        this.settleLateSourceShow(showing, sourceUri, lifetime)
      throw error
    }
  }

  /**
   * Closes the captured-source tab a placement's show opened after the placement stopped waiting for it, once the show ends, when the Study it belonged to has closed or opened again and no current Study shows that source: a Close during the stalled show must not find the captured source open again afterwards; called by {@link showWithinPlacement}.
   * @param showing - The show that may still be running.
   * @param sourceUri - The captured source it opens.
   * @param lifetime - {@link lifetime} when the show was issued.
   * @example this.settleLateSourceShow(showing, sourceUri, lifetime)
   */
  private settleLateSourceShow(
    showing: Thenable<unknown>,
    sourceUri: vscode.Uri,
    lifetime: number,
  ): void {
    const closeOrphan = (): void => {
      const address = sourceUri.toString()
      // The Study that issued the show is still open, or a current Study shows that source: the tab is theirs.
      if (this.lifetime === lifetime || this.sourceUri?.toString() === address)
        return
      void this.closeCapturedSourceTabs(
        (uri) => uri.toString() === address,
      ).catch(() => undefined)
    }
    void Promise.resolve(showing).then(closeOrphan, closeOrphan)
  }

  /**
   * Relocates retained native panels/source and certifies the final descriptor after movement; no renderer ACK runs under this lock.
   * @param openedPanes - The Application and Study panes the open of the same presentation call arranged in the mode's destinations ({@link openArrangedPresentation}), `undefined` otherwise: while they still stand there, pinned and in front, they are kept instead of created a second time; the source still takes the keyboard and the layout is confirmed as for any placement.
   * @example await this.placePresentation('living-book', signal, assertCurrent, viewports, retainSourceFocus, undefined)
   */
  private async placePresentation(
    mode: PresentationMode,
    signal: AbortSignal,
    assertEvidence: () => void,
    viewports: readonly BrowserViewport[],
    retainSourceFocus: (
      assertSourceFocus: () => void,
      sourceEcho: SourceShowEchoGuard,
    ) => void,
    openedPanes:
      | {
          app: vscode.WebviewPanel | undefined
          context: vscode.WebviewPanel | undefined
        }
      | undefined,
  ): Promise<() => void> {
    return await new PresentationPlacement(this.presentationPlacementHost, {
      mode,
      signal,
      assertEvidence,
      viewports,
      retainSourceFocus,
      openedPanes,
    }).run()
  }

  /**
   * Shares the existing workspace ledger with the repository reader without creating runtime prerequisites.
   * @param projectRoot - The real path of the project the caller reads; left out by a caller that has none of its own.
   * @returns The library.
   * @throws When this window's library is of another folder than `projectRoot`: the folder changed while the caller started.
   * @example await workspace.learningStorage('/work/shop')
   */
  async learningStorage(projectRoot?: string): Promise<LearningLibrary> {
    await this.initialize()
    if (
      projectRoot !== undefined &&
      this.repositorySources?.workspace !== projectRoot
    )
      throw new Error('Repository workspace changed during initialization.')
    return this.library!
  }

  /** Forwards to {@link ArticleLayout.arrangeRepository}, where this member's body stands; other modules and the tests call it here. */
  arrangeRepository(
    ...args: Parameters<ArticleLayout['arrangeRepository']>
  ): ReturnType<ArticleLayout['arrangeRepository']> {
    return this.articleLayout.arrangeRepository(...args)
  }

  /**
   * Says whether a layout entry still owns the window's native work: its layout queue's check ({@link withLayout}: the same reader lifetime, a signal that was not aborted, no newer Wiki navigation) holds and no Close runs; asked by {@link ArticleLayout.arrangeRepositoryLayout} when its cold layout was refused, before it gives back a borrowed keyboard, as the refusals of {@link open} and {@link performPresentation} ask of their own lifetime (Cycle 0046 CR4-4), and by {@link LeftoverGroups.retireLeftoverApplicationGroup} before it gives back the keyboard a refused leftover proof took (Cycle 0046 P2OCR1-1).
   * @param assertCurrent - The layout queue's check of the entry.
   * @returns `true` while the entry is current; `false` once it was cancelled, superseded or closed, whose give-back would move the keyboard a newer entry or the learner holds.
   * @example this.isLayoutEntryCurrent(assertCurrent) // => false after a newer Wiki navigation aborted the entry
   */
  private isLayoutEntryCurrent(assertCurrent: () => void): boolean {
    if (this.closing) return false
    try {
      assertCurrent()
      return true
    } catch {
      return false
    }
  }

  /**
   * Says whether the reader's focus receipt saw a learner's change; asked by {@link ArticleLayout.arrangeRepositoryLayout} when its cold layout was refused, before it gives back a borrowed keyboard (row 660).
   * @param receipt - The reader's current focus receipt, `undefined` when it holds none.
   * @returns `true` when the receipt refuses (the learner changed the focus, the window lost it); `false` while it holds, and without a receipt.
   * @example this.hasLearnerChange(retainedFocus) // => true after the learner clicked into another file during the measurement
   */
  private hasLearnerChange(
    receipt: { assertRetained(): void } | undefined,
  ): boolean {
    try {
      receipt?.assertRetained()
      return false
    } catch {
      return true
    }
  }

  /**
   * Reads the saved checkpoint a book's evidence link names; the first step of {@link openRepositoryEvidence}.
   * @param binding - The link's study, item, observation and hashes.
   * @param assertCurrent - The visit's check that it is still wanted.
   * @returns The checkpoint that holds exactly the linked observation.
   * @throws When the study was saved again or the observation is another one.
   * @example const checkpoint = await this.readLinkedCheckpoint(binding, assertCurrent)
   */
  private async readLinkedCheckpoint(
    binding: BookObservationBinding,
    assertCurrent: () => void,
  ): Promise<SavedCheckpoint> {
    const checkpoint = await this.library!.readCheckpoint(binding.studyId)
    assertCurrent()
    const holdsLinkedObservation = checkpoint.study.observations.some(
      (observation) =>
        observation.id === binding.observationId &&
        observation.itemId === binding.itemId &&
        observation.source.hash === binding.sourceHash &&
        bookObservationHash(observation) === binding.observationHash,
    )
    if (checkpoint.status !== 'saved' || !holdsLinkedObservation)
      throw new Error(
        'The linked observation no longer matches its exact saved checkpoint.',
      )
    return checkpoint
  }

  /** Notes what the reader shows before a visit from the Wiki changes it, for {@link rollBackEvidenceVisit}. @example const previous = this.evidenceVisitOrigin() */
  private evidenceVisitOrigin() {
    return {
      selection: this.selection,
      archive: this.selectedArchive,
      selectionKey: this.lastSelectionKey,
      sourceUri: this.sourceUri,
      sourceReady: this.sourceReady(),
      origin: this.repositoryOrigin,
      observation: this.repositoryObservation,
      articleReturn: this.progress?.repositoryReturn,
      layoutOrigin: this.repositoryLayoutOrigin,
      layoutRestored: this.repositoryLayoutRestored,
    }
  }

  /**
   * Shows again what the reader showed before a refused visit from the Wiki; called by {@link openRepositoryEvidence} while no newer visit took over.
   * @param previous - What it showed ({@link evidenceVisitOrigin}).
   * @param proposedOrigin - The article return the visit had stored, if any.
   * @param request - The visit's number.
   * @param lifetime - The reader's lifetime the visit started in.
   * @example await this.rollBackEvidenceVisit(previous, proposedOrigin, request, lifetime)
   */
  private async rollBackEvidenceVisit(
    previous: ReturnType<StudyWorkspace['evidenceVisitOrigin']>,
    proposedOrigin: StudyWorkspace['repositoryOrigin'],
    request: number,
    lifetime: number,
  ): Promise<void> {
    this.selection = previous.selection
    this.selectedArchive = previous.archive
    this.lastSelectionKey = previous.selectionKey
    this.repositoryOrigin = previous.origin
    this.repositoryObservation = previous.observation
    this.progress = {
      ...this.progress!,
      repositoryReturn: previous.articleReturn,
    }
    // Only this failed visit may roll back its native origin; Close and newer visits retain their own lifetimes.
    if (
      lifetime === this.lifetime &&
      !this.closing &&
      this.repositoryLayoutOrigin?.navigation === request
    ) {
      this.repositoryLayoutOrigin = previous.layoutOrigin
      this.repositoryLayoutRestored = previous.layoutRestored
    }
    this.revision++
    this.loading = false
    this.lastRendered = undefined
    // Retain verified native readiness only when the cancelled navigation never replaced the prior source.
    this.sourceRevision =
      previous.sourceReady && this.sourceUri === previous.sourceUri
        ? this.revision
        : undefined
    if (this.sourceRevision === undefined) this.lastSelectionKey = undefined
    this.publish()
    // Rollback uses the shared lock and compare-and-set so later navigation cannot lose its durable origin.
    if (proposedOrigin)
      await this.library!.rememberRepositoryReturn(
        previous.articleReturn,
        proposedOrigin,
      ).catch((storageError) => this.report('progress', storageError))
  }

  /**
   * Opens the recording of a book's evidence at the linked observation; the recording half of {@link openRepositoryEvidence}. The recording owns its own shared historical moment.
   * @param binding - The link's study, observation, hash and time.
   * @param assertCurrent - The visit's check that it is still wanted.
   * @param signal - The visit's cancellation, which leaves the recording it opened.
   * @throws When the recording lacks exactly this observation or cannot show its time.
   * @example await this.openRecordedEvidence(binding, assertCurrent, signal)
   */
  private async openRecordedEvidence(
    binding: BookObservationBinding,
    assertCurrent: () => void,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    // Compared with the observation hash the article pinned; the replay reads its own.
    const saved = await this.recordings!.readContextAsRecorded(binding.studyId)
    assertCurrent()
    const recorded = saved.context.study.observations.find(
      (value) => value.id === binding.observationId,
    )
    if (!recorded || bookObservationHash(recorded) !== binding.observationHash)
      throw new Error('The recording does not contain this exact observation.')
    let ownedRevision: number | undefined
    const cancel = (): void => {
      if (
        ownedRevision !== undefined &&
        this.playback!.state().revision === ownedRevision
      )
        this.leavePlayback()
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      assertCurrent()
      await this.openRecording(binding.studyId, signal, 'repository')
      ownedRevision = this.playback!.state().revision
      if (signal?.aborted) cancel()
      assertCurrent()
      await this.settleOwnedPlayback(signal)
      assertCurrent()
      const state = this.playback!.state()
      if (
        !state.range ||
        binding.elapsedMs < state.range.startMs ||
        binding.elapsedMs > state.range.endMs
      )
        throw new Error(
          'The observation is outside the verified recording range.',
        )
      ownedRevision = this.playback!.command({
        studyId: binding.studyId,
        action: 'seek',
        expectedRevision: state.revision,
        positionMs: binding.elapsedMs,
      }).revision
      await this.settleOwnedPlayback(signal)
      assertCurrent()
      const bundle = this.playback!.bundle()
      if (
        bundle?.studyId !== binding.studyId ||
        bundle.projection.positionMs !== binding.elapsedMs ||
        bundle.projection.observation?.id !== binding.observationId
      )
        throw new Error('Exact recorded observation could not be presented.')
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }

  /** Opens exact validated book evidence and its recorded time without dispatching input or borrowing a live pause. @example await workspace.openRepositoryEvidence(binding, true) */
  async openRepositoryEvidence(
    binding: BookObservationBinding,
    recording: boolean,
    signal?: AbortSignal,
    origin?: RepositorySelection,
  ): Promise<void> {
    this.assertPresentationIdle()
    const lifetime = this.lifetime,
      request = ++this.historyRequest
    const assertCurrent = (): void => {
      signal?.throwIfAborted()
      this.assertLifetime(lifetime)
      if (request !== this.historyRequest)
        throw new Error('Evidence navigation was superseded.')
    }
    assertCurrent()
    await this.initialize()
    assertCurrent()
    const checkpoint = await this.readLinkedCheckpoint(binding, assertCurrent)
    this.progress = await this.library!.readProgress()
    assertCurrent()
    const previous = this.evidenceVisitOrigin()
    // Shared refresh may finish checkpoint I/O, but only this signal-bound navigation may render its new selection.
    this.repositoryNavigation = request
    this.revision++
    this.lastSelectionKey = undefined
    const returnSelection = origin ?? this.progress?.repositorySelection
    const proposedOrigin = returnSelection
      ? {
          studyId: binding.studyId,
          selection: repositorySelectionSchema.parse(returnSelection),
        }
      : undefined
    this.repositoryOrigin = proposedOrigin
    try {
      if (this.repositoryOrigin) {
        await this.library!.rememberRepositoryReturn(this.repositoryOrigin)
        assertCurrent()
      }
      this.leavePlayback()
      this.pendingHistory = undefined
      this.selectedArchive = checkpoint.study
      this.selection = { ...selectStudy(checkpoint.study), tab: 'live' }
      // Copy validated identity before projection; recording owns its own shared historical moment.
      this.repositoryObservation = recording
        ? undefined
        : {
            studyId: binding.studyId,
            observationId: binding.observationId,
            lifetime,
            selectionRevision: this.readerSelectionRevision,
          }
      if (recording) {
        await this.openRecordedEvidence(binding, assertCurrent, signal)
        return
      }
      this.selectedArchive = checkpoint.study
      this.loadedHistory.set(binding.studyId, {
        signature: checkpoint.study.materialSignature,
        status: 'saved',
      })
      this.selection = retainedStudySelectionSchema.parse({
        studyId: binding.studyId,
        profile: checkpoint.study.profile,
        itemId: binding.itemId,
        follow: false,
        tab: 'live',
      })
      if (this.message().model.observation?.id !== binding.observationId)
        throw new Error(
          'Selected item does not identify the linked observation.',
        )
      await this.open(signal, 'repository')
      assertCurrent()
      if (this.message().model.observation?.id !== binding.observationId)
        throw new Error('Evidence navigation was superseded.')
      await this.saveSelection()
    } catch (error) {
      // Roll back only the cancelled intent; newer learner navigation owns its own selection and presentation.
      if (
        this.repositoryNavigation === request &&
        this.historyRequest === request
      )
        await this.rollBackEvidenceVisit(
          previous,
          proposedOrigin,
          request,
          lifetime,
        )
      throw error
    } finally {
      if (this.repositoryNavigation === request)
        this.repositoryNavigation = undefined
    }
  }

  readonly presentation: StudyPresentation = {
    createViewport: async (runId, record, fail, scenario, signal) => {
      const studyRecord = [...(this.service?.records.values() ?? [])].find(
        (candidate) => candidate.runtime?.id === runId,
      )
      return this.leaseApplicationViewport({
        runId,
        record,
        fail,
        scenario,
        signal,
        observer: studyRecord && createRecordingObserver(studyRecord),
        // Cursor 3.27.22 opens a stop's file in front of the Application inside the Application's own group for every run, and the reveal at the pause refuses a front tab that is not the Application (N64p3, task 96): the stop file moves out as an extension run's does.
        movesPausedSourceOut: (fsPath) =>
          this.declaredRunStopFiles(undefined, runId).has(
            canonicalFsPath(fsPath),
          ),
      })
    },
    createChromeExtensionViewport: async (
      runId,
      signal,
      observer,
      onWindowAwaited,
    ) => {
      let isFinal = false
      // The run's stop files, known once its configuration resolves (before that nothing moves).
      let stopFilePaths = new Set<string>()
      // The same files as the run resolved them, for opening ({@link leaseApplicationViewport}'s `runStopFiles`); the canonical set above is for comparing only.
      let resolvedStopFiles: readonly string[] = []
      // The editor arranges its groups only in the window in front. A learner who looks elsewhere gets time to come back; after it the run goes on without its view and says why.
      if (!vscode.window.state.focused) onWindowAwaited?.(true)
      await untilWindowFocus(
        vscode.window,
        AbortSignal.any([
          ...(signal ? [signal] : []),
          AbortSignal.timeout(EXTENSION_VIEW_WINDOW_WAIT_MS),
        ]),
      )
      onWindowAwaited?.(false)
      const viewport = await this.leaseApplicationViewport({
        runId,
        // The extension run journals its own events; the pane's delivery detail has no reader.
        record: () => undefined,
        fail: () => undefined,
        scenario: 'normal',
        signal,
        // The run's history receives the surface's frames through this observer; absent when the run records nothing.
        observer,
        keepsEndedPane: () => isFinal,
        movesPausedSourceOut: (fsPath) =>
          stopFilePaths.has(canonicalFsPath(fsPath)),
        // An extension run reports its stop files through its identity, not through a repository run's record.
        runStopFiles: () => resolvedStopFiles,
      })
      return new ChromeExtensionViewportView(viewport, {
        onFinal: () => {
          isFinal = true
        },
        onStopFiles: (stopFiles) => {
          resolvedStopFiles = [...stopFiles]
          stopFilePaths = new Set(
            stopFiles.map((file) => canonicalFsPath(file)),
          )
        },
      })
    },
    prepareOutputTerminalPlace: (signal, isBesideTabs) =>
      this.outputTerminalColumn.prepareOutputTerminalPlace(
        signal,
        isBesideTabs,
      ),
    revealSource: async (snapshot) => {
      if (
        snapshot.actionId === 'repository-click' &&
        (!this.opened || (!this.liveComposition && this.selection.follow))
      ) {
        this.selection = { ...this.selection, follow: true, tab: 'live' }
        // Only the codebook_reveal handler reaches this reveal: the entry is an agent's, which gives no unproven file the keyboard (row 612's rule).
        await this.open(undefined, 'study', false, true)
      }
      if (!this.opened) return false
      const displaysObservation = (): boolean =>
        this.message().model.observation?.id === snapshot.id &&
        this.message().model.matching
      const joinedRefresh = this.refreshing
      await this.refresh()
      // A refresh that was already reading the run may have started before this observation was committed; read once more before calling the reader busy.
      if (joinedRefresh && !displaysObservation()) await this.refresh()
      if (!displaysObservation())
        throw new StudyError(
          'BUSY',
          'Learner is reading another observation. Read the captured source resource or return the reader to the current pause.',
        )
      await this.renderSelection(true, true)
      // A newer render of the same observation supersedes this one before it displays anything; wait, within the placement bound, for the render that replaced it.
      await awaitResponse(
        (async (): Promise<void> => {
          let settled: Promise<void> | undefined
          while (this.loading && settled !== this.rendering)
            await (settled = this.rendering)
        })(),
        'the captured source display',
        undefined,
        PRESENTATION_READY_TIMEOUT_MS,
      ).catch(() => undefined)
      if (!this.sourceReady() || !displaysObservation())
        throw new StudyError(
          'EVIDENCE_UNAVAILABLE',
          'Matching captured source is not displayed. Inspect the reader error and retry explicitly.',
        )
      return true
    },
  }

  /** Attaches the same service before it is advertised to MCP, without starting any runtime. @example await workspace.attach(service) */
  async attach(service: StudyService): Promise<void> {
    await this.initialize()
    this.service = service
    service.recordings = this.recordings
    service.nodeHistoryStore = this.nodeHistoryStore!
    service.nodeHistoryRepository = this.nodeHistoryRepository
    // A summary's reason names no private path of this window (F15).
    this.nodeHistoryStore!.describeCause = (error) =>
      sanitizeCause(error, service.causeRoots)
    service.playbackController = this.playback
    service.presentationController = this
    service.isReloadAwaited = () => this.isReloadAwaited
    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.refresh().catch((error) => this.report('archive', error))
      }, STUDY_REFRESH_INTERVAL_MS)
      this.timer.unref()
    }
  }

  /** Refreshes the matching open Node reader after MCP commits learning, preserving its history cursor and learner decision.
   * @param studyId - The exact saved journal whose learning material changed.
   * @param material - The newly committed, journal-validated agent explanation.
   * @param profile - When provided, applies the refresh only if the currently open replay belongs to that exact profile.
   * @param figures - The figures of the new explanation; none when omitted.
   * @returns No value; an unrelated, different-profile, or closed reader is left untouched, and so is one that shows a later revision.
   * @example workspace.nodeHistoryLearningMaterialSaved(studyId, material, 'node-test')
   */
  nodeHistoryLearningMaterialSaved(
    studyId: StudyId,
    material: NodeLearningMaterialOfHistory,
    profile?: NodeHistoryProfile,
    figures?: readonly SavedFigure[],
  ): void {
    this.replayOpening.noteSavedExplanation(studyId, material, profile, figures)
    if (
      !this.closing &&
      this.takeSavedExplanation(studyId, material, profile, figures)
    ) {
      this.publish()
      this.replayOpening.showValuesNobodyAsksFor()
    }
  }

  /**
   * Puts a saved explanation with its figures into the selected replay, unless a later revision stands there: two saves can end their reads in the other order than their writes.
   * Called by {@link nodeHistoryLearningMaterialSaved}, and by {@link ReplayOpening.openNodeHistory} for a save that landed while the replay opened.
   * @param studyId - The history the explanation belongs to.
   * @param material - The saved revision.
   * @param profile - The history's profile; any when omitted.
   * @param figures - The revision's figures.
   * @returns Whether the selected replay has it now.
   * @example this.takeSavedExplanation(studyId, material, 'node-test', []) // => true
   */
  private takeSavedExplanation(
    studyId: StudyId,
    material: NodeLearningMaterialOfHistory,
    profile?: NodeHistoryProfile,
    figures?: readonly SavedFigure[],
  ): boolean {
    const shownRevision =
      this.selectedNodeHistoryLearningMaterial?.revision ?? 0
    if (
      this.selectedNodeHistory?.header.studyId !== studyId ||
      (profile && this.selectedNodeHistoryProfile() !== profile) ||
      material.revision < shownRevision
    )
      return false
    this.selectedNodeHistoryLearningMaterial = material
    this.selectedNodeHistoryFigures = figures
    return true
  }

  /**
   * Measures the main editor once before any pane exists while a tab of another editor part holds the keyboard (the Agent chat) and the first group shows a text editor; the step of a first {@link open} after it closed the leftover tabs.
   * Cursor reports the focus the measurement gives a text editor, and not the focus it gives the Application pane once that is in front of it while the editor names the chat's group. That holds for a selection, a restore, Open replay and Open Study Workspace alike. The measurement leaves the keyboard in that text editor, which Cursor then reports as the active one while it still names the chat's group (finding 588).
   * @param signal - The entry's cancellation.
   * @param lifetime - The reader lifetime the entry began in.
   * @returns The return to the foreign tab ({@link retainForeignTabFocus}) captured before the measurement, when it measured; `undefined` when no foreign tab held the keyboard or the first group shows no text editor. A selection's entry hands the preparation `selectionOwnsForeignReturn` when it measured: the preparation's own focus capture would take the text editor the borrow focused for the learner's, with the chat's group Cursor still names as its group, and its return was refused with "The previously focused source group changed; focus was not guessed." (row 643).
   * @throws What the measurement throws, and when the reader or the entry ended meanwhile.
   * @example const borrowed = await this.measureBeforePanesBesideForeignTab(signal, lifetime) // => the chat's return in Cursor with sign-in-form.tsx in the first group
   */
  private async measureBeforePanesBesideForeignTab(
    signal: AbortSignal | undefined,
    lifetime: number,
  ): Promise<ForeignTabFocusReturn> {
    const giveBack = this.retainForeignTabFocus(undefined)
    const firstInput = vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === vscode.ViewColumn.One,
    )?.activeTab?.input
    // Only a first group whose text editor is visible is measured.
    if (
      !giveBack ||
      !(firstInput instanceof vscode.TabInputText) ||
      !vscode.window.visibleTextEditors.some(
        (editor) =>
          editor.viewColumn === vscode.ViewColumn.One &&
          editor.document.uri.toString() === firstInput.uri.toString(),
      )
    )
      return undefined
    await this.withLayout(signal, async (_lifetime, assertCurrent) => {
      await this.readMainEditorGrid(signal, assertCurrent)
    })
    this.assertLifetime(lifetime)
    signal?.throwIfAborted()
    return giveBack
  }

  /** Opens the shared reader for commands and {@link loadPlayback} without runtime input while preserving the learner's navigation chrome. An entry that waited for a run's Application preparation, which gave Cursor's Agent chat its keyboard back, gives the chat its keyboard back again at its end through the chat's own command, unless it remembered a foreign tab, the learner clicked or typed in an editor since the wait, a newer Open or Close took over, the entry's own request was cancelled, or the entry failed (Cycle 0134 N2 round 2).
   * @param signal - Cancels an obsolete reader entry, also while it waits for a run's Application preparation ({@link waitForApplicationPreparations}).
   * @param origin - Identifies the existing navigation/placement contract for this entry.
   * @param preserveRecordingKeyboard - Keeps the native keyboard owned before a recording load while revealing its views.
   * @param forAgent - `true` for an entry an agent asked for (a selection through codebook_presentation, a recording's open through codebook_playback, a source reveal through codebook_reveal, a Live Return through codebook_return_current, the reader's own Live entry of a run codebook_start started): its Application preparation gives the keyboard to no place it cannot prove beside a chat view (row 613), a Learning summary whose own view is not shown yet stays behind the view in front of its side bar ({@link showLearningSummary}), and no replay brings Run and Debug forward ({@link ReplayOpenIntents}).
   * @example await workspace.open(signal, 'study', true)
   */
  async open(
    signal?: AbortSignal,
    origin: StudyEntryOrigin = 'study',
    preserveRecordingKeyboard = false,
    forAgent = false,
  ): Promise<void> {
    if (origin !== 'presentation') this.assertPresentationIdle()
    signal?.throwIfAborted()
    const lifetime = this.lifetime
    this.assertLifetime(lifetime)
    signal?.throwIfAborted()
    // Claim cold preparation before any await so a duplicate Open cannot bypass its unfinished native reservation.
    while (this.sourceEntryPending) {
      await this.abandonedEntryReleased(signal)
      this.assertLifetime(lifetime)
      signal?.throwIfAborted()
      // A presentation change may have started during the wait.
      if (origin !== 'presentation') this.assertPresentationIdle()
    }
    const number = ++this.readerOpenNumber,
      historyRequest = this.historyRequest,
      firstOpen = !this.opened
    // A closed reader opens on the run that started since its recording became the reader's, never on that recording.
    if (firstOpen) this.yieldHiddenRecordingToNewerRun()
    const request = {
      signal,
      origin,
      preserveRecordingKeyboard,
      forAgent,
      lifetime,
      number,
      historyRequest,
      firstOpen,
    }
    await new ReaderEntry(this.readerEntryHost, request).run()
    await this.replayOpening.reopenKeptHistory(request)
  }

  /**
   * Waits until a first entry whose own request was cancelled let go of the window; {@link open} asks again after it, since another entry may have claimed the window meanwhile.
   * Only an entry its own request already abandoned is waited for: it is just finishing a native call that ignores cancellation.
   * @param signal - The waiting entry's cancellation.
   * @throws `BUSY` while another entry is opening the reader or does not let go in time, and the waiting entry's own cancellation.
   * @example while (this.sourceEntryPending) await this.abandonedEntryReleased(signal)
   */
  private async abandonedEntryReleased(
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const pending = this.sourceEntry
    const busy = (): StudyError =>
      new StudyError(
        'BUSY',
        'Study workspace is opening. Wait for its panes before opening it again.',
      )
    if (!pending?.signal?.aborted) throw busy()
    try {
      await awaitResponse(
        pending.released,
        'the abandoned Study workspace entry',
        signal,
        PRESENTATION_READY_TIMEOUT_MS,
      )
    } catch {
      signal?.throwIfAborted()
      throw busy()
    }
  }

  /**
   * Waits, for {@link open} before a composition change that closes the Study pane, until no run's Application preparation is in flight, so that a preparation never reads groups that change between its effects (Cycle 0134 N2).
   * The wait is the entry's own: the entry's cancellation ends it at once with the cancellation's reason ({@link untilAborted}), while the preparations go on under their own signals, and an entry that stopped waiting throws, so it changes no composition. No bound ends it: a preparation can outlast a fixed bound on a loaded machine, and an entry that left before it ended would change the composition between its effects again.
   * @param signal - The entry's cancellation; an entry without one waits until the preparations ended.
   * @param lifetime - The workspace lifetime the entry started in.
   * @returns `true` when at least one preparation was in flight and waited for; `false` when none was.
   * @throws The entry's cancellation reason, or the lifetime's error once the workspace closed.
   * @example const waitedForPreparation = await this.waitForApplicationPreparations(signal, lifetime)
   */
  private async waitForApplicationPreparations(
    signal: AbortSignal | undefined,
    lifetime: number,
  ): Promise<boolean> {
    let waited = false
    // A preparation that starts while the entry waits is waited for too.
    while (this.applicationEditorGroup.applicationPreparations.size > 0) {
      waited = true
      const preparations = Promise.all([
        ...this.applicationEditorGroup.applicationPreparations,
      ])
      await (signal ? untilAborted(preparations, signal) : preparations)
      this.assertLifetime(lifetime)
      signal?.throwIfAborted()
    }
    return waited
  }

  /**
   * Closes the column in which only files stand that the debugger opened for the last run's stops, once a replay's Application has its group; called by {@link ReaderEntry.enterComposition}.
   * Why: the recorded source stands in the column beside the Application, so a live file in a third column showed the same source twice, each in a third of the window (Cycle 0195's `cursor-bash-replay.png`).
   * A file the learner opened, kept, pinned or edited ends that ({@link RunStopPreviews}), and so do a column that was there before the stop, another tab in it, a session still paused in it, a live composition, and an editor that keeps emptied groups.
   * @param signal - The entry's cancellation.
   * @throws When the entry was cancelled or superseded, or the main editor cannot be measured; an editor's refusal of the close is told on the layout line.
   * @example await this.closeRunPreviewColumn(signal) // Application | Captured-deploy | deploy becomes Application | Captured-deploy
   */
  private async closeRunPreviewColumn(
    signal: AbortSignal | undefined,
  ): Promise<void> {
    if (!this.summaryComposition || !this.runPreviewColumn()) return
    await this.withLayout(signal, async (_lifetime, assertCurrent) => {
      const grid = await this.readMainEditorGrid(signal, assertCurrent)
      assertCurrent()
      // Read again after the wait: the learner may have worked in the file meanwhile.
      const column = this.runPreviewColumn(),
        identity = column && this.editorGroupIdentities.get(column),
        owned = this.applicationGroup
      if (!column || !identity || !owned || !grid.groups.includes(column))
        return
      await this.whilePlacing(async () => {
        await this.closeGroupAsIssuedRemoval(column, identity, {
          refusal:
            'The editor kept the column of the last run’s stopped file open.',
          pending: 'removal of the column of the last run’s stopped file',
        }).catch((error: unknown) => this.report('layout', error))
        assertCurrent()
        if (this.outputTerminalColumn.findTabGroupByIdentity(identity)) return
        const layout = await this.executeEditorCommand<unknown>(
          'vscode.getEditorLayout',
        )
        assertCurrent()
        this.rememberApplicationGroup(
          owned.identity,
          await this.applicationEditorGroup.shareColumnsAfterChange(
            grid.layout,
            layout,
            assertCurrent,
          ),
          grid.groups.length - 1,
        )
      })
    })
  }

  /**
   * Finds the main editor's column, behind the Application's and the recorded source's, that the editor added for a run's stop and whose tabs are all such stops' files nobody took over; asked by {@link closeRunPreviewColumn}.
   * @returns The group; `undefined` without one, without an Application in its own group, and while the editor keeps emptied groups.
   * @example this.runPreviewColumn()?.viewColumn // => 3
   */
  private runPreviewColumn(): vscode.TabGroup | undefined {
    const mainGroups =
      this.applicationEditorGroup.liveOwnedApplicationGroup()?.count ?? 0
    if (!this.workspaceClosing.closesEmptyEditorGroups()) return undefined
    return vscode.window.tabGroups.all.find(
      (group) =>
        group.viewColumn >
          STUDY_PRESENTATIONS['study-workspace'].sourceColumn &&
        group.viewColumn <= mainGroups &&
        this.runStopPreviews.isRunColumn(group) &&
        !group.tabs.some((tab) => this.isPausedIn(tab)),
    )
  }

  /** Says whether a debug session is still paused in a tab's file; asked by {@link runPreviewColumn}. @example this.isPausedIn(dwTab) // => false once the run went on or ended */
  private isPausedIn(tab: vscode.Tab): boolean {
    const { input } = tab
    return (
      input instanceof vscode.TabInputText &&
      [...this.followedSessions].some((sessionId) =>
        this.stopHandOver.showsPausedFileOf(sessionId, input.uri),
      )
    )
  }

  /**
   * Closes a group and its tabs as Codebook's own change, so the groups behind it keep their identities ({@link issuedApplicationColumnShift}); called by {@link closeRunPreviewColumn} and {@link OutputTerminalColumn.closeNonSoleEmptyOutputTerminalGroup}.
   * @param group - The group; its tabs have nothing to save.
   * @param identity - Its identity.
   * @param reason - What a refusal and an unreported removal say ({@link ApplicationEditorGroup.closeKnownNativeGroup}).
   * @throws When the editor refuses the close or never reports it.
   * @example await this.closeGroupAsIssuedRemoval(column, identity, { refusal: 'The editor kept the column open.', pending: 'column removal' })
   */
  private async closeGroupAsIssuedRemoval(
    group: vscode.TabGroup,
    identity: symbol,
    reason: Parameters<ApplicationEditorGroup['closeKnownNativeGroup']>[2],
  ): Promise<void> {
    const previous = this.applicationGroupChange
    const removal = { kind: 'remove' as const, identity }
    this.applicationGroupChange = removal
    try {
      await this.applicationEditorGroup.closeKnownNativeGroup(
        group,
        identity,
        reason,
      )
    } finally {
      if (this.applicationGroupChange === removal)
        this.applicationGroupChange = previous
    }
  }

  /**
   * Says whether the Application preparation of {@link ReaderEntry.enterComposition} makes the group for its source the main editor's last active group ({@link RunStopFiles.prepareStopFileDestination}), so a source shown while Cursor's Agent chat holds the keyboard does not land in front of the new Application.
   *
   * Asked by {@link ReaderEntry.enterComposition} for every entry that prepares an Application group: the learner's Open Study Workspace and replay entries, and an agent's Live entry of a run.
   * @param forAgent - Whether an agent asked for the entry.
   * @param origin - The entry's origin, as {@link ReaderEntry.enterComposition} takes it.
   * @returns
   * - `true` for the Live entry of an agent's run, which places the stop files' destination as the run's lease does, so the debugger's shows of a run without a lease open beside the view (Cycle 0134 N2); a Live Return (origin `presentation`) keeps its own handoff and the command order its tests pin
   * - `true` for the learner's own entry of a recording's replay that has no Application yet, as after View: Close All Editor Groups: the recorded source's show would open in the new Application's group, which is the main editor's last active one, and cover the pane (Cycle 0161 N3, as {@link ReplayOpening.ensureReplayViewport} does for the viewport it allocates)
   * - `false` otherwise: for a kept Application, and for an agent's replay entry, whose keyboard handoff and command order its tests pin
   * @example this.entryPlacesSourceDestination(false, 'study') // => true in the replay entry of a closed Application
   */
  private entryPlacesSourceDestination(
    forAgent: boolean,
    origin: StudyEntryOrigin,
  ): boolean {
    if (forAgent && this.liveComposition && origin === 'study') return true
    return !forAgent && this.summaryComposition && this.app === undefined
  }

  /**
   * Says whether the composition {@link ReaderEntry.enterComposition} enters closes the Study pane that stands now (the Live or the summary composition replaces it); asked by {@link ReaderEntry.enterComposition} before it decides to run its composition change inside the layout queue.
   * @returns `true` when a Study pane exists and a live, summary or test-replay composition is, or is about to be, in effect.
   * @example if (this.compositionChangeClosesStudyPane()) await this.withLayout(signal, change)
   */
  private compositionChangeClosesStudyPane(): boolean {
    if (this.contextPanel === undefined) return false
    const record = this.currentRecord()
    return (
      this.liveComposition ||
      this.summaryComposition ||
      this.isLiveCompositionRequested() ||
      this.browserReplayShown() ||
      this.testReplayHoldsComposition() ||
      (this.selection.follow &&
        this.selection.tab === 'live' &&
        Boolean(record && !record.stopped))
    )
  }

  /**
   * Reads which composition {@link open} enters and which empty Context group it retires; the first half of {@link changeCompositionForEntry}.
   * @returns The Live and summary compositions to enter, whether either differs from the current one, and the retired Study group, if any.
   * @example const plan = this.planCompositionForEntry() // => { liveComposition: true, summaryComposition: false, compositionChanged: true, retiredContextGroup: undefined }
   */
  private planCompositionForEntry() {
    const currentRecord = this.currentRecord()
    // A selected or opening test replay is read in the Study composition, whatever run is current (F208).
    const liveComposition =
      !this.browserReplayShown() &&
      !this.testReplayHoldsComposition() &&
      this.selection.follow &&
      this.selection.tab === 'live' &&
      Boolean(
        this.liveComposition ||
        this.isLiveCompositionRequested() ||
        (currentRecord && !currentRecord.stopped),
      )
    // A browser recording and a selected or opening test replay share the summary composition (Cycle 0051, DS-A): the Learning summary stands in the chat's place and the Study pane closes.
    const summaryComposition = this.showsReplay()
    const compositionChanged =
      liveComposition !== this.liveComposition ||
      summaryComposition !== this.summaryComposition
    const retiredContextGroup =
      (liveComposition || summaryComposition) && this.contextPanel
        ? vscode.window.tabGroups.all.find(
            (group) =>
              group.viewColumn === this.contextPanel?.viewColumn &&
              this.isCreatedContextGroup(group) &&
              group.tabs.every(
                (tab) =>
                  tab.input instanceof vscode.TabInputWebview &&
                  isCodebookPaneViewType(
                    tab.input.viewType,
                    'codebook.studyContext',
                  ),
              ),
          )
        : undefined
    return {
      liveComposition,
      summaryComposition,
      compositionChanged,
      retiredContextGroup,
    }
  }

  /**
   * Enters the composition {@link open} chose and disposes the Study pane the Live or summary composition replaces, then waits for its tab to close; run inside the layout queue when the Study pane closes ({@link compositionChangeClosesStudyPane}), so that a run's own Application preparation never reads groups that change between its effects (Cycle 0134 N2).
   * @param signal - The entry's cancellation.
   * @returns Whether the composition changed and the empty Context group to retire.
   * @example const { compositionChanged, retiredContextGroup } = await this.changeCompositionForEntry(signal)
   */
  private async changeCompositionForEntry(signal: AbortSignal | undefined) {
    const {
      liveComposition,
      summaryComposition,
      compositionChanged,
      retiredContextGroup,
    } = this.planCompositionForEntry()
    // Keep proved creation ownership if scope measurement fails after Context disposal but before queued retirement.
    if (retiredContextGroup)
      this.rememberCreatedContextGroup(retiredContextGroup.viewColumn)
    if (compositionChanged) {
      // A reader that leaves the summary composition withdraws the Learning summary's replay document, for a test replay as a browser replay's departure does, so no stale summary with controls that answer nothing stays beside the chat (Cycle 0051, DS-A).
      if (this.summaryComposition && !summaryComposition)
        this.clearLearningSummary()
      this.layoutReceipt = undefined
      this.presentationConfirmed = false
      this.liveComposition = liveComposition
      this.summaryComposition = summaryComposition
    }
    if (this.liveComposition || this.summaryComposition) {
      // Live uses the host chat; disposing only our panel never closes another editor's tabs.
      const disposedStudyPane = this.contextPanel
      this.placementReport.disposePane(this.contextPanel)
      this.contextPanel = undefined
      this.presentationMode = 'study-workspace'
      // A Study pane in a learner's group leaves no retired group for the arrangement to drain, yet the editor reports the group's next tab active before it closes the disposed tab; a guard armed meanwhile reads that as the learner's focus change (N55-F4 refusal 2). Every guard therefore starts after the close.
      if (disposedStudyPane && this.hasRetiredStudyPaneTab())
        await this.retiredStudyPaneClosed(signal)
    }
    return { compositionChanged, retiredContextGroup }
  }

  /**
   * Waits for this recording's work window before native preparation and again before Summary, and ends at once when a run's lease left the recording during this wait ({@link recordingRunLeaseDepartures}); {@link open} preserves the existing bounded recovery.
   * The entry of a chat's open waits until the learner comes back, however long that takes ({@link ReplayOpening.windowWaitMs}); the focus is never taken.
   * @param signal - The recorded entry's cancellation, including Close and a newer selection.
   * @param lifetime - The reader opening that must still own the wait.
   * @throws The existing presentation-unavailable notice after the unchanged ten-second bound of every other entry, or the caller's cancellation/lifetime failure.
   * @example await this.waitForRecordingWindow(signal, lifetime)
   */
  private async waitForRecordingWindow(
    signal: AbortSignal | undefined,
    lifetime: number,
  ): Promise<void> {
    // Only a lease during this wait counts: an earlier one served the entry it ended, and a test replay's entry, which holds no recording, waits its full bound (Cycle 0162 ship review pass 3).
    const departuresAtStart = this.recordingRunLeaseDepartures
    const waitMs = this.replayOpening.windowWaitMs()
    if (!vscode.window.state.focused)
      await waitUntil(
        () => {
          this.assertLifetime(lifetime)
          // A run's lease that left the recording meanwhile ends the need for the recording's window (Cycle 0162 ship review pass 2); a Close, a Return or a newer open still ends the entry through its own cancellation.
          return (
            (this.recordingRunLeaseDepartures !== departuresAtStart &&
              !this.recordingActive) ||
            vscode.window.state.focused
          )
        },
        'Codebook work window focus',
        waitMs,
        signal,
        // A wait that can last for hours looks as seldom as the reader's own timer.
        waitMs === Infinity ? STUDY_REFRESH_INTERVAL_MS : undefined,
      ).catch(() => {
        signal?.throwIfAborted()
        this.assertLifetime(lifetime)
        throw new StudyError(
          'PRESENTATION_UNAVAILABLE',
          `Focus the Codebook work window before reading the learning summary: another window kept the desktop focus for ${RECORDING_WINDOW_FOCUS_WAIT_MS / MILLISECONDS_PER_SECOND} s. Click in this editor window, then choose Open replay again.`,
        )
      })
    this.assertLifetime(lifetime)
    signal?.throwIfAborted()
  }

  /**
   * Drops the live or recording arrangement a first entry chose when that entry ended without an open reader (refused, failed or cancelled); called by {@link ReaderEntry.end} and {@link ReplayOpening.dropEmptySummaryCompositionUnmeasured} as its last step.
   * {@link admitPresentation} arranges the two rows for a selection while one of the two flags is set, without asking whether the reader is open: kept by a failed entry, they would send the next selection to arrange panes that do not exist, and refuse it until Open Study Workspace, Open replay or Close. With them goes the layout receipt of that arrangement, as when the arrangement changes.
   * @returns Nothing; a reader in neither arrangement is left as it is.
   * @example
   * ```ts
   * if (firstOpen && request === this.readerOpenNumber && !this.opened) this.forgetUnopenedComposition()
   * ```
   */
  private forgetUnopenedComposition(): void {
    if (!this.hasComposition()) return
    // A failed first entry withdraws the replay's document it may have given the Learning summary (Cycle 0052 task 18).
    if (this.summaryComposition) this.clearLearningSummary()
    this.liveComposition = false
    this.summaryComposition = false
    this.layoutReceipt = undefined
    this.presentationConfirmed = false
  }

  /**
   * Says whether an entry switches the feature of a reader that is open already, without a reentry from an article; asked by {@link ReaderEntry.measureReservation} once the main editor is measured.
   * @param compositionChanged - Whether the entry changes between the Study, the live and the summary composition.
   * @param firstOpen - Whether the reader was closed when the entry began.
   * @param isReentry - Whether the entry returned from an article with a retained layout.
   * @returns `true` only for a changed composition on an open reader that is no reentry.
   * @example this.isFeatureSwitchInPlace(true, false, false) // => true
   */
  private isFeatureSwitchInPlace(
    compositionChanged: boolean,
    firstOpen: boolean,
    isReentry: boolean,
  ): boolean {
    return compositionChanged && !firstOpen && !isReentry
  }

  /**
   * Says whether the main editor's layout differs from the one measured when the article was left; asked by {@link ReaderEntry.measureReservation} in the turn the grid was measured.
   * @param layout - The layout of the grid that was just measured.
   * @returns `true` when an article origin is saved and its layout is another one; `false` without an origin or for the same layout.
   * @example this.hasLayoutChangedSinceArticle(grid.layout)
   */
  private hasLayoutChangedSinceArticle(layout: unknown): boolean {
    const origin = this.repositoryLayoutOrigin
    return (
      origin !== undefined &&
      JSON.stringify(layout) !== JSON.stringify(origin.layout)
    )
  }

  /**
   * Says whether an entry that finds fewer main groups than its composition uses has a reason to reserve them; the second half of {@link needsInitialPaneReservation}.
   * @param count - The main editor's measured group count.
   * @param compositionChanged - Whether the entry changes the composition.
   * @param firstOpen - Whether the reader was closed when the entry began.
   * @returns `true` when the composition changed, the window holds groups outside the main editor, or an open reader has an article origin.
   * @example this.hasReasonToReserveGroups(2, false, true) // => false in a window whose two groups are the main editor's
   */
  private hasReasonToReserveGroups(
    count: number,
    compositionChanged: boolean,
    firstOpen: boolean,
  ): boolean {
    return (
      compositionChanged ||
      count < vscode.window.tabGroups.all.length ||
      (!firstOpen && Boolean(this.repositoryLayoutOrigin))
    )
  }

  /**
   * Decides whether {@link open} reserves the main panes before it creates the Study pane, in the turn the main editor was measured.
   * @param count - The main editor's measured group count.
   * @param compositionChanged - Whether the entry changes the composition.
   * @param firstOpen - Whether the reader was closed when the entry began.
   * @returns `true` when the main editor has fewer groups than an article needs, or fewer than the composition uses and {@link hasReasonToReserveGroups} holds.
   * @example needsInitialReservation = this.needsInitialPaneReservation(grid.groups.length, compositionChanged, firstOpen)
   */
  private needsInitialPaneReservation(
    count: number,
    compositionChanged: boolean,
    firstOpen: boolean,
  ): boolean {
    return (
      count < REPOSITORY_MIN_EDITOR_GROUP_COUNT ||
      (count < this.studyGroupCount() &&
        this.hasReasonToReserveGroups(count, compositionChanged, firstOpen))
    )
  }

  /**
   * Reserves the reader's native destinations for a cold {@link open} and remembers how to tell its successor when that ends.
   * @param signal - The entering request's cancellation; once it aborts, a later open waits for the release instead of reporting busy.
   * @example if (firstOpen) this.reserveSourceEntry(signal)
   */
  private reserveSourceEntry(signal?: AbortSignal): void {
    let release = (): void => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    this.sourceEntryPending = true
    this.sourceEntry = { signal, release, released }
  }

  /**
   * Ends the cold-entry reservation for {@link open}, both when its panes are reserved and when the entry fails or is abandoned.
   * @example if (request === this.readerOpenNumber) this.releaseSourceEntry()
   */
  private releaseSourceEntry(): void {
    this.sourceEntryPending = false
    this.sourceEntry?.release()
    this.sourceEntry = undefined
  }

  /** Explicitly checkpoints final service state after accepted runtime/explanation cleanup has completed. @example await workspace.retire(service) */
  async retire(service: StudyService): Promise<void> {
    if (this.service === service) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    await this.refreshing
    let failure: unknown
    for (const record of service.records.values()) {
      // A study this window saved with the material the run has now is left as it is: writing it again would change only its saved time.
      if (
        this.savedStudyRemoval.isSavedUnchanged(
          `${service.instanceId}_${record.id}`,
          service.state(record).materialSignature,
        )
      )
        continue
      try {
        await this.checkpoint(service, record, true)
      } catch (error) {
        failure = error
        this.reportUnsavedHistory(error)
      }
    }
    await this.library?.flush()
    await this.recordings?.flush()
    if (this.service === service) {
      // The reader keeps serving its stores after the release: its causes keep the released service's roots (Cycle 0052 pt2 /ship).
      this.releasedCauseRoots = service.causeRoots
      this.service = undefined
      clearInterval(this.timer)
      this.timer = undefined
    }
    // A same-study Reload that is loading or failed still shows its browser replay: no Study selection is rendered under it (Cycle 0052 task 33).
    if (this.opened && !this.browserReplayShown()) await this.renderSelection()
    this.publishLearningSave()
    if (failure)
      throw new Error(
        `Runtime released; final reader history was not saved: ${String(failure)}`,
      )
  }

  /**
   * Sends the current run's next declared application action for the Study pane's Click; {@link action} calls it inside the Click's control section.
   * A version 3 operation goes through the same questions as the chat's request (X1): the saved-session confirmation and the masked box of an ask-learner secret. That box stays open without focus for up to {@link StudyService.confirmationTimeoutMs}, so the Click ends its control section for the learner's answer: Stop and the presentation stay available, and Click is not offered again until the answer.
   * @param service - The attached service.
   * @param record - The current run.
   * @throws When an earlier Click's question is still open, the run is no browser run or it offers no application action now; what {@link StudyService.performAction} or {@link StudyService.action} throws, a refused or unanswered question among them.
   * @example await this.clickNextAction(service, record) // settles once the learner answered and the operation was accepted
   */
  private async clickNextAction(
    service: StudyService,
    record: StudyRecord,
  ): Promise<void> {
    // A Click from the command palette while the learner answers an earlier one's question would only be refused by the run.
    if (this.clickAwaitsLearner)
      throw new Error(
        'Answer the question the last Click opened in the editor first.',
      )
    if (record.profile !== REPOSITORY_BROWSER_PROFILE)
      throw new Error(
        'Node tests advance through their current source pause; they do not accept browser click actions.',
      )
    const descriptor = describeStudy({
      ...record,
      descriptor: record.definition?.descriptor,
    })
    const nextAction = descriptor.actions.find((action) =>
      service.state(record).nextActions.includes(action.id),
    )
    if (!nextAction)
      throw new Error('No application action is currently available.')
    const request = {
      instanceId: service.instanceId,
      runId: record.id,
      key: randomUUID(),
      action: nextAction.id,
    }
    // A click of versions 1 and 2 is admitted at once, inside the control section.
    if (request.action !== REPOSITORY_OPERATION_ACTION) {
      service.action(request)
      return
    }
    // The learner may answer the question for minutes: the Click's section ends now, so a Stop is admitted meanwhile and withdraws the question.
    this.busy = undefined
    this.clickAwaitsLearner = true
    try {
      this.publish()
      await service.performAction(request)
    } finally {
      this.clickAwaitsLearner = false
    }
  }

  /**
   * Forwards to {@link ReaderControls.action}, which carries out explicit learner input.
   * @param action - The control.
   * @param fromPane - A validated Study-pane action permits Return to hand focus to Wiki; a command preserves its native input.
   * @example await workspace.action('continue')
   */
  action(action: ReaderAction, fromPane = false): Promise<void> {
    return this.readerControls.action(action, fromPane)
  }

  /** Forwards to {@link ReplayOpening.revealPlaybackForEntry}, which {@link ReaderEntry} asks for a recording's cleared moment. */
  private revealPlaybackForEntry(
    origin: NonNullable<Parameters<StudyWorkspace['open']>[1]>,
    forAgent: boolean,
    opensReader: boolean,
  ): void {
    this.replayOpening.revealPlaybackForEntry(origin, forAgent, opensReader)
  }

  /** Forwards to {@link ReplayOpening.sourceReturnOfEntry}, which {@link ReaderEntry} asks for the recorded source. */
  private sourceReturnOfEntry(
    origin: NonNullable<Parameters<StudyWorkspace['open']>[1]>,
    forAgent: boolean,
  ): RecordedSourceReturn | undefined {
    return this.replayOpening.sourceReturnOfEntry(origin, forAgent)
  }

  /** Forwards to {@link ReplayOpening.reloadShownRecording}, where this member's body moved (Cycle 0094 task 13). */
  private reloadShownRecording(): Promise<void> {
    return this.replayOpening.reloadShownRecording()
  }

  /**
   * Applies the Study's Restore layout as the learner's own control, and tells a refusal as the layout line instead of failing the control.
   *
   * The Study pane's Restore layout and Codebook: Restore Layout call it through {@link action}'s `arrange`, and {@link restoreLayoutOfCoveredApplication} calls it before a Reload.
   *
   * @param fromPane - `true` for a control the learner pressed in a Study pane, whose focus rule the arrangement follows; `false` for a command, which was pressed in no pane (beside Cursor's chat part the named pane's tab is the chat's place, row 638).
   * @throws The error of a closing or disposed reader; every other refusal is shown as the layout line.
   * @example await this.restoreLayoutForLearner(true)
   */
  private async restoreLayoutForLearner(fromPane: boolean): Promise<void> {
    try {
      // A Study click can precede Cursor's native focus notification after unmaximizing Application.
      if (this.contextPanel)
        await this.focusPaneForGridCommand(this.contextPanel)
      const state = this.presentationState()
      await this.changePresentation(
        {
          presentationId: state.presentationId,
          expectedRevision: state.presentationControlRevision,
          mode: state.mode,
          action: 'restore',
        },
        'learner',
        fromPane,
      )
    } catch (error) {
      if (this.closing || this.disposed) throw error
      // The line begins with one error name, which the report adds: the cause's own is taken off.
      const cause = withoutErrorName(
        error instanceof StudyError ? error.causeDetail : String(error),
      )
      // A refusal the presentation reason already shows (the status line outside the controls) is not told a second time as an error row; both are retired together by {@link retireRefusalLines} (F400).
      // The state's own reason stands on that line too, in the learner's words ({@link PresentationReceipts.presentationForLearner}).
      if (
        isShownRefusal(this.presentationReason, cause) ||
        isShownRefusal(this.presentationState().reason, cause)
      )
        this.publish()
      else this.report('layout', new Error(cause))
    }
  }

  /**
   * Restores the Study layout before a Reload loads a recording whose Application stands behind another tab, so the Reload ends with the Application in front and not behind the source it shows (Cycle 0161 native check, Cursor 3.33.23: the covered Application's Reload stayed on "Loading the selected observation…").
   *
   * A Reload loads the recording into the pane and then shows the recorded source in its group. When the source's tab stands in the Application's group, as after the learner dragged it there, that show covers the pane again and the editor's report of the cover cancels the load, which nothing restarts while the pane stays covered. {@link action}'s `reload-recording` calls this first; a recording that is not covered keeps the learner's layout as it is.
   *
   * @param fromPane - Whether a control of a Study pane asked for the Reload ({@link restoreLayoutForLearner}).
   * @returns
   * - `'left-as-is'` when the Application did not stand behind another tab and the layout was left as it is.
   * - `'uncovered'` when the Restore ran and no tab stands in front of the Application any more.
   * - `'still-covered'` when another tab still stands in front of the Application after the Restore, as after a refused Restore ({@link restoreLayoutForLearner} shows the refusal and returns normally): the Reload does not start, and {@link focusApplication} presents no moment and reveals no pane.
   * @example await this.restoreLayoutOfCoveredApplication(true) // 'uncovered': the source tab left the Application's group, so the Reload loads
   */
  private async restoreLayoutOfCoveredApplication(
    fromPane: boolean,
  ): Promise<CoveredApplicationRestore> {
    if (!this.isReplayApplicationBehindTab()) return 'left-as-is'
    await this.restoreLayoutForLearner(fromPane)
    // The tabs tell the result, not the attempt: a refused Restore returns normally.
    const app = this.app
    return app && this.isApplicationCoveredByTab(app)
      ? 'still-covered'
      : 'uncovered'
  }

  /**
   * Says whether a browser replay's Application pane stands behind another tab of its group, as after the learner dragged the recorded source's tab there; asked by {@link restoreLayoutOfCoveredApplication} and {@link restoreLayoutOfControl} before the layout is touched.
   * An Application that stands parked in the learner's own group after an article Return belongs to no Study layout: a Restore there would put the recorded source in front of the Wiki, so it is never taken as covered here.
   * @returns `true` while the replay is shown and the editor reported its pane covered, or the pane's group shows another tab in front of it; `false` for a live run, a test replay, a parked Application and a replay whose Application is in front.
   * @example this.isReplayApplicationBehindTab() // => true right after the source's tab was dragged into the Application's group
   */
  private isReplayApplicationBehindTab(): boolean {
    const app = this.app
    return Boolean(
      app &&
      this.browserReplayShown() &&
      !this.applicationGroup?.parked &&
      (this.replayApplicationCovered || this.isApplicationCoveredByTab(app)),
    )
  }

  /**
   * Applies the Study's Restore layout for the learner's control or command, and shows the committed moment again when the Restore took a covering tab off the replay's Application (Cycle 0161 native check, defect 2: Restore layout repaired the layout but the replay stayed failed with its line "The recording is not shown").
   *
   * {@link action}'s `arrange` (the Study pane's Restore layout and Codebook: Restore Layout) calls it. An Application that stood in front already keeps the plain Restore of {@link restoreLayoutForLearner}.
   *
   * @param fromPane - `true` for a control the learner pressed in a Study pane; `false` for a command ({@link restoreLayoutForLearner}).
   * @example await this.restoreLayoutOfControl(true) // the source tab leaves the Application's group and the replay reads ready at the moment being read
   */
  private async restoreLayoutOfControl(fromPane: boolean): Promise<void> {
    const wasCovered = this.isReplayApplicationBehindTab()
    await this.restoreLayoutForLearner(fromPane)
    if (wasCovered) await this.presentCommittedMomentAfterUncover()
  }

  /**
   * Presents the recording's committed moment again once the learner's Restore layout or Focus Application took the covering tab off its Application, so the replay does not stay failed with the refusal the cover caused (Cycle 0161 native check: "Application ownership changed" ended a seek, and neither named action brought the replay back).
   *
   * A refused move leaves the replay failed; the learner's own control is an explicit replay control, so it presents the committed moment as a learner's Open replay does ({@link PlaybackController.reveal} with `retriesFailure`), and a recording with no committed moment loads again. When the layout is confirmed with that moment shown, the layout and presentation lines the covered state left are retired ({@link retireRefusalLines}). Nothing is presented while the Application still stands behind a tab, as after a Restore the editor refused.
   *
   * @throws A `PRESENTATION_UNAVAILABLE` {@link StudyError} when the frame does not finish presenting ({@link settleOwnedPlayback}).
   * @example await this.presentCommittedMomentAfterUncover() // the replay reads ready at 100 ms again and the Study pane shows no layout failure line
   */
  private async presentCommittedMomentAfterUncover(): Promise<void> {
    const playback = this.playback,
      app = this.app
    if (!playback || !app || !this.recordingActive) return
    if (this.isApplicationCoveredByTab(app)) return
    if (playback.state().readiness === 'failed')
      this.replayOpening.sendForLearner(() => playback.reveal(true))
    await this.settleOwnedPlayback()
    // The moment that shows now answers the layout line the failed replay left behind.
    if (this.presentationState().layoutConfirmed) {
      this.retireRefusalLines()
      this.publish()
    }
  }

  /**
   * Prepares the native Live composition and releases historical rendering when a learner or MCP control explicitly returns, before a later run starts.
   * @param requester - `'agent'` for codebook_return_current ({@link returnToCurrent}): the Application preparation is an agent's ({@link open} with `forAgent`), so beside a chat view it gives the keyboard to no place it cannot prove and tells once where it is. The Study pane's Return Current is the learner's: the place whose control the learner pressed is read first, and the Return's end gives it the keyboard back or says where the keyboard is ({@link settleLearnersReturnKeyboard}, row 624).
   * @example await this.returnCurrentSelection('agent')
   */
  private async returnCurrentSelection(
    requester: PresentationRequester = 'learner',
  ): Promise<void> {
    this.assertPresentationIdle()
    // An agent's Return is pressed in no pane: a Study pane's tab the editor names without an active pane is the place of the chat Focus Agent gave the keyboard (rows 628 and 680).
    const lifetime = this.lifetime,
      returnForeignFocus = this.retainForeignTabFocus(
        undefined,
        requester === 'agent',
        false,
        true,
      ),
      // Only the learner's press has a place of its own: the pane or the view whose control was pressed.
      learnersPlace =
        requester === 'learner' ? this.learnersKeyboardPlace() : undefined,
      borrowsBefore = this.preparationKeyboard.focusBorrowCount()
    this.returningCurrent = requester
    // The Return notes its own refusal for the learner's newer input, as a presentation change does (row 735).
    this.presentationYieldedToLearner = false
    let arranged = false
    try {
      this.historyRequest++
      this.leavePlayback()
      this.pendingHistory = undefined
      // A test replay still opening is superseded by the request above and ends here with its opening marker, loading state and the summary it drew, so this Return arranges Live at once; its open finds itself superseded and changes nothing more (Cycle 0052 task 30).
      if (this.pendingNodeHistory !== undefined) {
        this.clearLearningSummary()
        this.pendingNodeHistory = undefined
        this.pendingNodeHistoryStudyId = undefined
        this.loading = false
      }
      // A selected Node journal would otherwise keep masking the live application and debugger after the return.
      await this.retireNodeHistorySelection()
      this.assertLifetime(lifetime)
      await settledWithin(
        this.endReplayViews(requester),
        PRESENTATION_READY_TIMEOUT_MS,
      )
      this.assertLifetime(lifetime)
      this.readerSelectionRevision++
      this.selection = { ...this.selection, follow: true, tab: 'live' }
      // An open reader's explicit Live control prepares native chat layout until a run starts or stops; a closed reader only remembers its source selection.
      if (this.opened) {
        const record = this.currentRecord()
        this.liveCompositionRequest = {
          record,
          stopped: Boolean(record?.stopped),
        }
      }
      await this.refresh()
      await this.renderSelection(true, true)
      // The explicit selection owns arrangement; a subsequent background start must not borrow the chat keyboard to retire Context.
      if (this.opened && !this.liveComposition)
        await this.open(undefined, 'presentation', false, requester === 'agent')
      arranged = true
    } finally {
      const yieldedToLearner = this.presentationYieldedToLearner
      this.presentationYieldedToLearner = false
      // A chat given its keyboard back after a Return refused once Codebook borrowed the main editor is told that nothing was arranged (row 731); a Return refused for the learner's newer input gives nothing back (row 735).
      await this.finishCurrentReturn(
        lifetime,
        returnForeignFocus,
        learnersPlace,
        !arranged &&
          this.preparationKeyboard.focusBorrowCount() !== borrowsBefore
          ? 'refusedArrangement'
          : undefined,
        yieldedToLearner,
      )
    }
  }

  /**
   * Settles a Live return's remembered focus and releases its gate; {@link returnCurrentSelection} calls it after rendering or refusal.
   * @param lifetime - The reader lifetime that admitted this return; Close invalidates it.
   * @param returnForeignFocus - The existing native focus return, if another editor part originally held the keyboard.
   * @param learnersPlace - Where the learner's own Return was pressed ({@link learnersKeyboardPlace}); `undefined` for an agent's Return and for a place the editor does not tell.
   * @param chatCause - Why a chat gets its keyboard back, for its sentence ({@link CHAT_KEYBOARD_RETURNED_MESSAGES}): `'refusedArrangement'` for a Return refused after Codebook focused the main editor's first group (Cycle 0046 row 731); left out, the return's own rule tells the arrangement's sentence after a measurement's borrow.
   * @param yieldedToLearner - Whether the Return was refused for the learner's newer input ({@link yieldFocusToLearner}): then the keyboard stays where the learner has it and nothing is told, as after a presentation change refused so (Cycle 0046 rows 732 and 735).
   * @returns After restoring retained focus or preserving a newer window, tab or source selection.
   * @example await this.finishCurrentReturn(lifetime, returnForeignFocus, undefined, 'refusedArrangement', false)
   */
  private async finishCurrentReturn(
    lifetime: number,
    returnForeignFocus: ForeignTabFocusReturn,
    learnersPlace?: ReturnType<StudyWorkspace['learnersKeyboardPlace']>,
    chatCause?: ChatKeyboardReturnCause,
    yieldedToLearner = false,
  ): Promise<void> {
    const assertRetainedFocus = this.retainPresentationPlacement(
        'finishCurrentReturn/assertRetainedFocus',
      ),
      selections = JSON.stringify(vscode.window.activeTextEditor?.selections)
    // Native command discovery can wait; recheck ownership immediately before its eventual focus dispatch.
    const stillCurrent = (): boolean => {
      try {
        this.assertLifetime(lifetime)
        assertRetainedFocus()
        if (!vscode.window.state.focused) return false
        return (
          JSON.stringify(vscode.window.activeTextEditor?.selections) ===
          selections
        )
      } catch {
        return false
      }
    }
    try {
      // The learner's newer input that refused the Return keeps the keyboard, untold.
      if (yieldedToLearner || !stillCurrent()) return
      // A chat of another editor part that had the keyboard gets it back first; the learner's own place is settled only otherwise. A focus command the editor rejects gives nothing back and keeps the Return's own outcome (Cycle 0046 OCR1-5).
      if (
        await returnForeignFocus?.(false, stillCurrent, chatCause).catch(
          () => false,
        )
      )
        return
      if (!stillCurrent()) return
      // An agent's Return whose remembered tab got nothing back tells what its preparation left (row 625).
      this.tellOwedPreparationNotice()
      await this.settleLearnersReturnKeyboard(learnersPlace)
    } finally {
      this.returningCurrent = undefined
      this.preparationNoticeOwed = undefined
    }
  }

  /**
   * Says whether the explicit Live intent of a Return to current ({@link liveCompositionRequest}) still asks {@link open} to arrange the Live composition, and forgets an intent that has ended.
   * The intent prepares the chat layout before a runtime starts. It holds while the run state it was recorded beside holds: the same current record, stopped or not as then. Once a run started after it, the run's own state chooses the composition, and a run that stopped, also the one that ran when the intent was recorded, opens in the Study composition as for a reader that never asked (Cycle 0046 OCR1-8).
   * @returns `true` while the intent holds; `false` without one, and once it ended.
   * @example this.isLiveCompositionRequested() // => false after the run that started since the Return stopped
   */
  private isLiveCompositionRequested(): boolean {
    const request = this.liveCompositionRequest
    if (!request) return false
    const record = this.currentRecord()
    if (
      record === request.record &&
      Boolean(record?.stopped) === request.stopped
    )
      return true
    // A run started or stopped since the intent was recorded: it is spent.
    this.liveCompositionRequest = undefined
    return false
  }

  /**
   * Names the place whose control the learner pressed for a Return to current pause, read before the Return changes anything; asked by {@link returnCurrentSelection} for the learner's Return only.
   * @returns
   * - `'study'` when the Study pane reports that it has the keyboard ({@link reportsKeyboard}): its Return button, its shortcut, or the command run while it had the keyboard.
   * - `'moments'` when the Observed moments view of the bottom panel reports it ({@link momentsReportsKeyboard}).
   * - `undefined` otherwise: the keyboard is somewhere the editor does not tell.
   * @example this.learnersKeyboardPlace() // => 'study' after a click on Return to current pause in the Study pane
   */
  private learnersKeyboardPlace(): 'study' | 'moments' | undefined {
    if (this.contextPanel && this.reportsKeyboard(this.contextPanel))
      return 'study'
    return this.moments && this.momentsReportsKeyboard ? 'moments' : undefined
  }

  /**
   * Gives the keyboard a place after the learner's Return to current pause; called by {@link finishCurrentReturn} once no chat of another editor part took it back (row 624).
   * The Observed moments view outlives the live arrangement: it gets its keyboard back with its own focus command, which leaves a shown view in its container (VS Code 1.140.0 `workbench.desktop.main.js` 1639:157156) and undoes the first group's focus a preparation beside Cursor's chat used. The Study pane does not outlive it: the live arrangement closes that pane, and the keyboard it had is on no element, so the active editor group, the new Application group, gets it by the rule of a Close ({@link WorkspaceClosing.giveActiveGroupKeyboardAfterClose}) and the learner is told once.
   * @param place - What {@link learnersKeyboardPlace} read before the Return.
   * @example await this.settleLearnersReturnKeyboard('study') // the Application's group has the keyboard, and the learner is told where it is
   */
  private async settleLearnersReturnKeyboard(
    place: ReturnType<StudyWorkspace['learnersKeyboardPlace']>,
  ): Promise<void> {
    if (place === 'moments' && this.moments?.visible) {
      await this.executeEditorCommand('codebook.observedMoments.focus').then(
        undefined,
        () => undefined,
      )
      return
    }
    // A Study pane the Return did not close keeps its keyboard.
    if (place !== 'study' || this.contextPanel) return
    await this.executeEditorCommand(
      'workbench.action.focusActiveEditorGroup',
    ).then(undefined, () => undefined)
    this.tellLearnersReturnKeyboard()
  }

  /**
   * Tells the learner, once in an editor session, that the active editor group has the keyboard the Study pane had before the learner's Return closed it ({@link LEARNER_RETURN_CLOSED_STUDY_PANE_MESSAGE}); called by {@link settleLearnersReturnKeyboard}.
   * @example this.tellLearnersReturnKeyboard()
   */
  private tellLearnersReturnKeyboard(): void {
    tellKeyboardNoticeOnce(
      'learnerReturn',
      LEARNER_RETURN_CLOSED_STUDY_PANE_MESSAGE,
    )
  }

  /**
   * Selects a learner-owned item while turning off automatic following of later pauses.
   * The Learning Outline's click (`codebook.selectLearningItem`) and the Study pane's item list call it. During a recording it seeks to the item's recorded moment as a learner's own reader open ({@link ReplayOpening.sendForLearner}): the replay places the recorded source again when the learner closed it.
   * @param itemId - The learning item the learner chose.
   * @returns Once the render of the selection is saved; during a recording, once the seek is accepted, the controller presenting it afterwards.
   * @throws When the item is not in the selected study, a recording has no observation of the item, or a load or presentation change is pending.
   * @example await workspace.select('repository/interface/theme')
   */
  async select(itemId: RetainedStudySelection['itemId']): Promise<void> {
    this.assertPresentationIdle()
    const lifetime = this.lifetime
    this.assertLifetime(lifetime)
    await this.initialize()
    this.assertLifetime(lifetime)
    if (!this.opened) await this.open()
    this.assertLifetime(lifetime)
    this.pendingHistory = undefined
    if (this.selection.studyId === this.activeArchive?.id)
      this.selectedArchive = this.activeArchive
    const selected = learningItemSchema.parse(itemId)
    if (
      !this.message().model.progressByItem.some((item) => item.id === selected)
    )
      throw new Error('Select the matching study profile first.')
    // A same-study Reload shows its browser replay with no recording to seek in until its load ends: a step is selected in the replay once it is loaded, never outside it (Cycle 0052 task 18).
    if (!this.recordingActive && this.browserReplayShown())
      throw new Error(
        'The recording is not loaded. Select this step once it has loaded again.',
      )
    this.readerSelectionRevision++
    this.historyRequest++
    if (this.recordingActive) {
      const observed = this.playback
        ?.bundle()
        ?.context?.study.observations.find((value) => value.itemId === selected)
      if (!observed)
        throw new Error('This item has no recorded observation to seek to.')
      // The learner's own click is a reader open: it places the recorded source again when the learner closed it.
      this.replayOpening.sendForLearner(() =>
        this.playback!.command({
          studyId: this.selection.studyId!,
          action: 'seek',
          expectedRevision: this.playback!.state().revision,
          positionMs: observed.elapsedMs,
        }),
      )
      return
    }
    this.selection = retainedStudySelectionSchema.parse({
      ...this.selection,
      itemId: selected,
      follow: false,
    })
    if (this.liveComposition || this.summaryComposition) await this.open()
    await this.renderSelection()
    await this.saveSelection()
  }

  /** Restores a history profile without changing any live runtime or borrowing a same-participant item. @example this.selectArchive(archive) */
  private selectArchive(archive: RetainedStudy): void {
    this.readerSelectionRevision++
    this.selection = selectStudy(archive, this.selection)
  }

  /**
   * Saves an explicit understanding choice of the learner to its displayed source context; called for the Study pane's checkbox, the Learning outline's checkbox and the Mark Understanding command.
   * A choice the ledger refuses is kept as it was made and waits for Retry storage / refresh, which the progress line "Not saved: …" offers; the saved value stays as it is until then. While one waits, another choice is not taken and the progress line says so: taken, it would replace the one that waits.
   * @param understood - The learner's choice; omitted, the opposite of the saved value.
   * @param itemId - The learning item; omitted, the selected one.
   * @param sourceHash - The source the choice was made on; omitted, the displayed source.
   * @param scope - `current` for the outline, whose choices apply to the current citations only.
   * @returns Nothing, also when the ledger refused the write or an earlier choice still waits: both are told by the progress line and not by a rejection, which a pane would show as a control line that no Retry answers.
   * @throws When the choice cannot be made at all: a write or a load is in progress, the source or the storage is unreadable, or the choice does not belong to the displayed article.
   * @example await workspace.understand(true)
   */
  async understand(
    understood?: boolean,
    itemId?: RetainedStudySelection['itemId'],
    sourceHash?: string,
    scope: 'selected' | 'current' = 'selected',
  ): Promise<void> {
    this.assertPresentationIdle()
    const lifetime = this.lifetime
    this.assertLifetime(lifetime)
    await this.initialize()
    this.assertLifetime(lifetime)
    const selected = this.message().model
    const item = itemId ?? selected.selection.itemId
    if (this.saving || this.message().loading)
      throw new Error(
        'Wait for the current source or pending understanding write.',
      )
    if (!selected.selectedUnderstanding.known)
      throw new Error(
        'Understanding requires readable source and learning storage.',
      )
    // A choice that still waits is never replaced by a later one: the learner's earlier decision would be lost.
    if (this.pendingDecision) {
      this.report('progress', new Error(UNSAVED_UNDERSTANDING_WAITS_MESSAGE))
      return
    }
    const decision = {
      id: randomUUID(),
      sourceHash: sourceHash ?? selected.source.hash,
      understood: understood ?? !selected.selectedUnderstanding.understood,
      at: new Date().toISOString(),
    }
    if (selected.selection.profile === REPOSITORY_BROWSER_PROFILE) {
      if (
        item !== selected.selection.itemId ||
        !selected.selectedUnderstanding.context
      )
        throw new Error(
          'Select the configured article before changing its complete citation understanding.',
        )
      // The outline summarizes current citations; its stale events cannot edit the historical reader context.
      if (
        scope === 'current' &&
        (!selected.currentSourceAvailable || selected.sourceChanged)
      )
        throw new Error(
          'Current citations differ from the captured study. Read the article before changing current understanding.',
        )
      this.pendingDecision = {
        ...decision,
        item,
        context: selected.selectedUnderstanding.context,
      }
    } else this.pendingDecision = { ...decision, item: itemSchema.parse(item) }
    this.saving = true
    this.publish()
    try {
      this.progress = await this.library!.decide(this.pendingDecision)
      this.pendingDecision = undefined
      this.errors.delete('progress')
    } catch (error) {
      // The choice waits for Retry storage / refresh, which this line offers. Thrown on, the failure became a control line beside which no Retry is offered and which outlived the Retry that wrote the choice.
      this.report('progress', new Error(`Not saved: ${String(error)}`))
    } finally {
      this.saving = false
      this.publish()
    }
  }

  /**
   * Drains owned runtime and source acquisitions before closing only reader-owned tabs/panels; called by the command "Codebook: Close Study Workspace".
   * When it closed a pane or the captured source in a focused window while a pane, the captured source or the learner's own file was the active editor, the active editor group gets the keyboard ({@link WorkspaceClosing.giveActiveGroupKeyboardAfterClose}): the editor rebuilds its grid when the panes' groups close, and the keyboard would be left on the page body. The editor does not say whether the keyboard was in that editor or in the terminal, a view or a side-view chat before the Command Palette opened; for a learner who was typing there this Close moves the keyboard into the editor, which is the price for not leaving a learner in a file with a dead keyboard, and the learner is told once in an editor session with {@link STUDY_CLOSE_KEYBOARD_MESSAGE}. While no text editor and no pane is active, the same is done where the editor has one editor part ({@link WorkspaceClosing.namesOnlyMainEditorGroups}: the keyboard is then in a page that is no text editor, in the terminal or in a view); beside another editor part (Cursor's chat as a tab, which may have the keyboard) nothing is focused. A window without the focus is left alone. {@link dispose} closes the reader too, when the extension host ends or the workspace folders changed: beside a learner's own file that close moves no keyboard and tells nothing; when it takes away the active editor (one of the reader's panes or its captured source) the active editor group gets the keyboard and the learner is told, as at a Close ({@link WorkspaceClosing.settlesKeyboardAtThisClose}). One exception holds for every close, a disposal's and one in a window without the focus too: a close that ends a Read shows the side bars the Read hid again ({@link endEnlargementAtClose}), and the editor shows a bar only with a command that gives that bar the keyboard. The chat that had the keyboard as a tab of another editor part then gets it back and nothing is told; in every other case the active editor group takes the keyboard once the panes are closed and the learner is told ({@link WorkspaceClosing.movesKeyboardAfterClose}).
   * Native owned-tab closes use {@link WorkspaceClosing.closeOwnedEditorTabs} before final panel disposal: the host restores an actual editor input only when an owned close ends its group, while terminal/sidebar-chat input stays outside that native focus guard.
   * @returns Once the panes and the captured source's tabs are closed and the reader's state is cleared.
   * @throws When the editor refused an owned tab close or a rebuilt pane cannot be distinguished from another pane of the same kind; at a run's start such a tab is told instead ({@link WorkspaceClosing.tellTabsKeptAtRunStart}), and the rest of the cleanup runs. A refused or late close of the Application's emptied group does not end the Close: it is reported on the layout line and the rest of the cleanup runs (Cycle 0046 OCR1-4).
   * @param isForRun - `true` when a run that starts closes the replay ({@link makeWayForRun}): that run is not stopped, and the learner's keyboard, which is in the chat they asked, is moved nowhere.
   * @example await workspace.close()
   */
  async close(isForRun = false): Promise<void> {
    if (this.closingPromise) return this.closingPromise
    // A pane, the captured source or the learner's own file is the active editor: closing the panes below can leave the keyboard nowhere, and the editor group that remains then gets it.
    const hadKeyboardInEditors = this.pauseKeyboard.hasKeyboardInEditors()
    // One of the reader's own panes or its captured source is the active editor: this close takes away the editor that has the keyboard, also when nobody asked for the close.
    const closesActiveEditor = this.hasOwnActiveEditor()
    // Read before anything is closed or shown: the tab outside the text editors and the Study panes that has the keyboard now (Cursor's chat), which gets it back when this close shows a side bar.
    const giveKeyboardBackToChat = this.retainForeignTabFocus(undefined)
    this.closing = true
    this.stepUnderstanding.dispose()
    this.heldBackReplay = undefined
    this.revision++
    this.lifetime++
    this.pendingHistory = undefined
    this.studyAwaitingEditorArea = undefined
    this.lastRendered = undefined
    this.presentationTransition?.cancellation.abort(
      new Error('Presentation reader closed.'),
    )
    this.presentationId = randomUUID()
    this.presentationControlRevision = 0
    this.presentationConfirmed = false
    this.requestedPresentation = undefined
    // A closed reader carries no reason of a reading or a refused change that ended with it.
    this.presentationReason = undefined
    this.repositoryRecordingOpen = undefined
    this.recordingReloadStudyId = undefined
    // The reader's close closes its owned tabs, the slot's among them.
    this.nodeSourceSlotTabsAwaitingArea = undefined
    // A test replay entry still waiting for its turn belongs to the closed reader and never opens it again (Cycle 0052 task 12).
    this.supersedeReplayEntries()
    // Closing disposes the native session: a Node stop still loading its values is abandoned, and no Run and Debug hint may survive a reopen.
    this.selectedNodeHistoryRequest++
    // The cut-off selection no longer clears its requested moment (its token is gone), so the bump gives it back.
    this.requestedNodeHistorySequence = undefined
    this.nodeHistoryLeftFor = undefined
    this.nodeHistoryPlaybackController?.abandon()
    this.replayUninspectedSnapshot = undefined
    this.selectedNodeHistoryValuesUninspected = false
    this.selectedNodeHistoryDebugAvailable = false
    this.playback?.hide()
    this.clearLearningSummary()
    const pending = (this.closingPromise = this.finishClose({
      isForRun,
      hadKeyboardInEditors,
      closesActiveEditor,
      giveKeyboardBackToChat,
    }))
    try {
      await pending
    } finally {
      if (this.closingPromise === pending) {
        this.closingPromise = undefined
        this.closing = false
        // A surviving Saved studies view needs this close's authority, including after native cancellation.
        if (!this.disposed) this.publish()
      }
    }
  }

  /**
   * Finishes a close whose controls were withdrawn: it settles the run and every write, closes the panes and clears the reader's state; called by {@link close}, which waits for it.
   * @param reader - What the close is for and where the keyboard was when it began.
   * @throws When the editor refused an owned tab close ({@link close}).
   * @example await this.finishClose({ isForRun, hadKeyboardInEditors, closesActiveEditor, giveKeyboardBackToChat })
   */
  private async finishClose(reader: ClosingReader): Promise<void> {
    await this.drainNodeHistoryPositionWrites()
    // Read before anything is closed: with one editor part, a tab that is neither a text editor nor a pane is settled like a learner's file.
    const settlesKeyboard =
      reader.hadKeyboardInEditors ||
      (await this.workspaceClosing.namesOnlyMainEditorGroups())
    await this.settleWorkForClose(reader.isForRun)
    await this.closePanes(reader, settlesKeyboard)
    this.clearClosedReader()
  }

  /**
   * Stops the reader's run and waits, bounded, for everything that is still being written or drawn; the first step of {@link finishClose}.
   * @param isForRun - `true` when a run that starts closes the replay: that run is not stopped.
   * @example await this.settleWorkForClose(false)
   */
  private async settleWorkForClose(isForRun: boolean): Promise<void> {
    // One bound for every storage wait of this close, counted from the first of them: a writer that never returns is waited for once, not once per wait.
    let storageDeadlineMs: number | undefined
    const storageTimeLeftMs = (): number =>
      Math.max(
        0,
        (storageDeadlineMs ??=
          performance.now() + READER_CLOSE_STORAGE_TIMEOUT_MS) -
          performance.now(),
      )
    await this.refreshing
    const record = isForRun ? undefined : this.currentRecord()
    if (record && this.service && !record.stopped) {
      await this.service.stop({
        instanceId: this.service.instanceId,
        runId: record.id,
      })
      // The run's final checkpoint is a storage write too: one that never returns must not leave the reader closing, and it keeps running.
      await settledWithin(
        this.checkpoint(this.service, record, true),
        storageTimeLeftMs(),
      )
    }
    while (this.arranging) await this.arranging.catch(() => undefined)
    await Promise.allSettled([
      this.presentationOperation,
      this.presentationWrite,
    ])
    // The pending frame was hidden above; one that never answers must not hold closing, but the learner's saved position still finishes.
    await this.playback
      ?.settle(undefined, PRESENTATION_READY_TIMEOUT_MS)
      .catch(() => {})
    // A storage write that never returns must not keep the reader closing: the waits below share the bound above, and the write itself keeps running.
    await settledWithin(this.playback?.saved(), storageTimeLeftMs())
    this.dropReplayViewport()
    this.nodeHistoryPlaybackController?.dispose()
    this.nodeHistoryPlaybackController = undefined
    // A replacement may still be stopping an earlier owner: the reader is closed only once no historical debugger is left.
    await this.endReplayViews(isForRun ? 'run' : 'learner')
    await this.rendering
    await this.outlineRendering
    await settledWithin(
      Promise.allSettled(this.archiveWrites.values()),
      storageTimeLeftMs(),
    )
    // The test replay's reader position is written after each commit; a close does not report closed with that file still being created (F234).
    await settledWithin(
      this.nodeHistoryRepository?.settleReaderPositionWrites(),
      storageTimeLeftMs(),
    )
    // A press of a step's check that is still being written is not lost at teardown.
    await settledWithin(this.stepUnderstanding.settle(), storageTimeLeftMs())
    await settledWithin(this.library?.flush(), storageTimeLeftMs())
  }

  /**
   * Closes the reader's panes and captured tabs and gives the keyboard and the learner's groups back what the reader took; the second step of {@link finishClose}.
   * @param reader - What the close is for and where the keyboard was when it began.
   * @param settlesKeyboard - Whether the keyboard was in the main editor, which then gets it back.
   * @throws When the editor refused an owned tab close and no run asked for the close.
   * @example await this.closePanes(reader, true)
   */
  private async closePanes(
    { closesActiveEditor, giveKeyboardBackToChat, isForRun }: ClosingReader,
    settlesKeyboard: boolean,
  ): Promise<void> {
    // A Read maximized an editor group for the pane it showed; a closed workspace does not leave that maximization behind.
    const movedKeyboardToSideBar = await this.endEnlargementAtClose(
      giveKeyboardBackToChat,
    )
    const tabs = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => this.ownsCapturedSourceTab(tab))
    // Native tab closes dispose panels before their answer; retain cleanup references and keyboard-notice eligibility first.
    const contextPanel = this.contextPanel,
      applicationPanel = this.app
    const leavesKeyboardNowhere =
      settlesKeyboard &&
      this.workspaceClosing.closesPaneOrSource(tabs.length) &&
      !isForRun &&
      this.workspaceClosing.settlesKeyboardAtThisClose(closesActiveEditor)
    await this.closeOwnedEditorTabs().catch((error: unknown) => {
      // A learner's Close stops here and can be asked again; a run that starts gets a reader that is closed, whatever tab the editor kept.
      if (!isForRun) throw error
      this.workspaceClosing.tellTabsKeptAtRunStart(error)
    })
    // The slot of a closed reader holds no moment: a pinned or restored slot tab reads the placeholder, not the last stop (F184).
    await this.retireNodeSourceSlot()
    // A closed reader ends the record of the browser replay's tabs a test replay was to close (F482).
    this.retiredBrowserReplayTabs = undefined
    this.opened = false
    this.studyChoicesAtClose = this.studyChoices
    this.borrowedSourceAtMeasurement = undefined
    // A closed reader has no live or replay arrangement: the next selection opens it instead of arranging panes that no longer exist.
    this.liveComposition = false
    this.summaryComposition = false
    this.placementReport.disposePane(contextPanel)
    this.contextPanel = undefined
    this.placementReport.disposePane(applicationPanel)
    this.app = undefined
    this.noteLockOwedAtClose()
    this.initialAppPlacement = undefined
    // A refused or late close of the Application's group is told and ends nothing; Application release and empty-group retirement share one retirement queue so delayed terminal cleanup never clobbers `applicationGroupChange` (Cycle 0046 OCR1-4, finding 597).
    await this.releaseAndRetireGroupsAtClose(giveKeyboardBackToChat)
    // The Study arrangement took the learner's own groups for its panes: with the panes gone, those groups get the layout they had before the Open.
    await this.giveLayoutOfBeforeOpenBack()
    // A recorded group this Close removed takes its record along, also one no App owner was left to release (finding 596).
    this.leftoverGroups.forgetRecordOfRemovedApplicationGroup()
    // Explicit Close and owned-editor disposal retain their existing keyboard return and notice, also after native panel fields cleared.
    if (
      this.workspaceClosing.movesKeyboardAfterClose(
        leavesKeyboardNowhere,
        movedKeyboardToSideBar,
      )
    )
      await this.workspaceClosing.giveActiveGroupKeyboardAfterClose()
  }

  /** Forgets what a closed reader showed and arranged; the last step of {@link finishClose}. @example this.clearClosedReader() */
  private clearClosedReader(): void {
    clearTimeout(this.citationRefreshTimer)
    this.citationRevision++
    this.citationKey = undefined
    for (const watcher of this.citationWatchers.splice(0)) watcher.dispose()
    this.layoutReceipt = undefined
    this.confirmedColumns = undefined
    this.enlargedLayoutReceipt = undefined
    this.repositoryLayoutOrigin = undefined
    this.repositoryLayoutRestored = undefined
    this.sourceUri = undefined
    this.sourceView = undefined
    this.sourceGroup = undefined
    this.sourceRevision = undefined
    this.readerCreatedContextGroup = undefined
    this.sourceDerivedGroup = undefined
    this.pendingCreatedContextColumn = undefined
    this.pendingCreatedContextGroup = undefined
    this.pendingCreatedContextPanel = undefined
    this.lastSelectionKey = undefined
    this.documents.clear()
    this.listedStudyFiles.clear()
    this.readPresentationPreference()
  }

  /** Forwards to {@link WorkspaceClosing.closeOwnedEditorTabs}, where this member's body stands; the tests read, call or replace it here. */
  private closeOwnedEditorTabs(
    ...args: Parameters<WorkspaceClosing['closeOwnedEditorTabs']>
  ): ReturnType<WorkspaceClosing['closeOwnedEditorTabs']> {
    return this.workspaceClosing.closeOwnedEditorTabs(...args)
  }

  /** Forwards to {@link WorkspaceClosing.hasOwnActiveEditor}, where this member's body stands; the tests read, call or replace it here. */
  private hasOwnActiveEditor(
    ...args: Parameters<WorkspaceClosing['hasOwnActiveEditor']>
  ): ReturnType<WorkspaceClosing['hasOwnActiveEditor']> {
    return this.workspaceClosing.hasOwnActiveEditor(...args)
  }

  /**
   * Prepares the Application pane for one run and wraps it in a leased {@link BrowserViewport}; called by {@link presentation}'s `createViewport` (repository, server and test runs) and `createChromeExtensionViewport`.
   * The lease's release closes the pane of an ended run, except when `keepsEndedPane` says the run reached its last content: an ended extension run keeps its pane and last frame, without the keyboard, until a next run's view replaces it or the learner closes the tab (ER22). A retired lease never touches a newer one's pane.
   * The pane an ended run keeps may still be covered by that run's paused file: the release notes it ({@link RunStopFiles.rememberLeftoverStopTab}) and the next run's attach brings the pane back in front of it ({@link RunStopFiles.uncoverApplicationFromLeftoverStopTab}).
   * @param input - The run's identity, its journal and failure hooks, and optionally the recording observer, the keep-at-end question, `movesPausedSourceOut` ({@link RunStopFiles.keepPausedSourceOutOfApplication}, an extension run's lease): whether a document's file is one of the run's stop files, and `runStopFiles` (an extension run's lease): the stop files, as the run resolved them, that {@link RunStopFiles.openRunStopFilesBesideApplication} opens beside the view; a lease without it opens its repository run's declared stop files.
   * @returns The viewport, already registered as the workspace's live one.
   * @throws What {@link ApplicationEditorGroup.prepareApplicationGroup} throws when no safe pane can be prepared.
   * @example const viewport = await this.leaseApplicationViewport({ runId, record, fail, scenario, signal })
   */
  private async leaseApplicationViewport(input: {
    runId: RunId | RuntimeId
    record: (type: string, detail?: unknown) => unknown
    fail: (reason: string) => void
    scenario: Scenario
    signal?: AbortSignal
    observer?: ViewportRecordingObserver
    keepsEndedPane?: () => boolean
    movesPausedSourceOut?: (fsPath: string) => boolean
    runStopFiles?: () => readonly string[]
  }): Promise<BrowserViewport> {
    const { runId, keepsEndedPane } = input
    // A new run may replace a closed reader, also while an explicit open still loads its recording there: one Application pane has one writer, and the live run wins it (Cycle 0162 ship review pass 3, decision D5). An open recording keeps its independently selected film.
    if (!this.opened) {
      const leavesRecording = this.recordingActive
      const cancelsExplicitOpen =
        leavesRecording && this.explicitRecordingLoads > 0
      this.leavePlayback()
      // An entry that waits for the recording's work window needs it no more (Cycle 0162 ship review pass 2).
      if (leavesRecording) this.recordingRunLeaseDepartures += 1
      // The open the lease cancelled is told, never dropped silently: the Study shows the line, and the learning library's Open replay tells it ({@link ReplayOpening.openLearningReplay}); the next accepted open retires it.
      if (cancelsExplicitOpen) {
        this.errors.set('replay-control', REPLAY_YIELDED_TO_LIVE_RUN_MESSAGE)
        this.publish()
      }
    }
    const panel = await this.prepareApplicationGroup(
        input.signal,
        undefined,
        false,
        undefined,
        true,
      ),
      leaseId = randomUUID()
    this.leaseId = leaseId
    // This run's page stands where an earlier run's output was kept.
    void this.keptOutputs.closeAll()
    panel.title = `codebook · Application ${runId.slice(0, 8)}`
    const pausedSourceWatch = input.movesPausedSourceOut
      ? this.runStopFiles.keepPausedSourceOutOfApplication(
          panel,
          () => this.leaseId === leaseId,
          input.movesPausedSourceOut,
        )
      : undefined
    const viewport = new BrowserViewport(
      runId,
      input.record,
      input.fail,
      input.scenario,
      {
        panel,
        assertCanReveal: (current) => {
          if (this.leaseId !== leaseId)
            throw new Error('The Application lease was replaced.')
          this.applicationEditorGroup.assertApplicationReveal(current)
        },
        // The run's stop file opens as a preview in this group; a preview Application would be replaced by it (N64p2-F2).
        keepsPaneOpen: async (attachSignal) => {
          await this.keepMovedApplicationTab(panel, attachSignal)
          // The files the uncover step leaves behind the kept pane, by canonical path: opening them beside it again would let Cursor show them in the pane's group once more (Cycle 0132 task 8).
          const leftBehindFiles = new Set<string>()
          // An earlier run's paused file can still cover the kept pane; the run's first reveal would refuse over it (Cycle 0132 task 8).
          await this.runStopFiles.uncoverApplicationFromLeftoverStopTab(
            panel,
            attachSignal,
            {
              leave: (uri) => {
                leftBehindFiles.add(canonicalFsPath(uri.fsPath))
                pausedSourceWatch?.leave(uri)
              },
              settled: async () => {
                await pausedSourceWatch?.settled()
                // An earlier run's watch released with the lease, but its move in flight still shows the file when the editor answers (CodeRabbit, PR 334).
                await this.runStopFiles.pausedSourceMovesSettled()
              },
            },
          )
          // Read at this moment: a run declares its stops when its configuration resolves, after its lease exists. Written as the run resolved them (the canonical form is for comparing only); only this lease's run, never an earlier run's or another study's.
          await this.runStopFiles.openRunStopFilesBesideApplication(
            panel,
            attachSignal,
            [
              ...(input.runStopFiles?.() ??
                this.declaredRunStopFiles((path) => path, runId)),
            ].filter(
              (stopFile) => !leftBehindFiles.has(canonicalFsPath(stopFile)),
            ),
          )
        },
        // Before the pane covers the paused file, the chat that had the keyboard before the pause gets it back, and a file the learner's selected frame opened keeps the pane from the keyboard; a pane that had to take it tells the learner once where it is.
        comesWithoutKeyboard: () => this.keepsKeyboardFromPane(),
        tookKeyboardFromEditor: () => this.pauseKeyboard.tellPaneTookKeyboard(),
        released: () => {
          pausedSourceWatch?.dispose()
          // A retired runtime cannot close or replace the panel attached to a newer lease.
          if (this.leaseId !== leaseId) return
          this.viewport = undefined
          this.leaseId = undefined
          const readerShowsSelection = this.opened && this.baselines
          // An ended extension run's pane stays as it is, unless an open reader owns the pane; it stays the workspace's pane until a next run's lease reuses it or the learner closes it.
          if (keepsEndedPane?.() && !readerShowsSelection) {
            if (input.movesPausedSourceOut)
              this.runStopFiles.rememberLeftoverStopTab(
                panel,
                input.movesPausedSourceOut,
              )
            return
          }
          if (readerShowsSelection)
            void this.renderSelection().catch((error) =>
              this.report('reader', error),
            )
          else
            void this.closeApplicationPaneOfEndedRun().catch((error) =>
              this.report('reader', error),
            )
        },
      },
      input.observer,
    )
    this.viewport = viewport
    if (this.opened && !this.selection.follow && this.baselines)
      viewport.showHistory(this.applicationHtml(this.message()))
    // A new live lease cannot replace the independently selected recording renderer.
    if (this.recordingActive) {
      this.dropReplayViewport()
      this.playback?.hide()
      this.playback?.reveal()
    }
    return viewport
  }

  /** Forwards to {@link WorkspaceClosing.closeApplicationPaneOfEndedRun}, where this member's body stands; the tests read, call or replace it here. */
  private closeApplicationPaneOfEndedRun(
    ...args: Parameters<WorkspaceClosing['closeApplicationPaneOfEndedRun']>
  ): ReturnType<WorkspaceClosing['closeApplicationPaneOfEndedRun']> {
    return this.workspaceClosing.closeApplicationPaneOfEndedRun(...args)
  }

  /**
   * Gives the learner's columns the widths they had before a run placed its Application, once that run ended without an open Study; called by {@link WorkspaceClosing.closeApplicationPaneOfEndedRun}, as {@link close} does for a Study ({@link giveLayoutOfBeforeOpenBack}).
   * A run or a Study that began meanwhile owns the layout, and its own end gives it back.
   * @example await this.giveColumnsOfBeforeRunBack() // 1080 | 220 becomes 900 | 400
   */
  private async giveColumnsOfBeforeRunBack(): Promise<void> {
    await this.withRetirementQueue(async () => {
      if (
        this.opened ||
        this.app ||
        this.applicationEditorGroup.applicationPreparations.size
      )
        return
      this.confirmedColumns = undefined
      await this.giveLayoutOfBeforeOpenBack()
    }).catch(() => undefined)
  }

  /** Forwards to {@link WorkspaceClosing.settleKeyboardAfterRunClosedPane}, where this member's body stands; the tests read, call or replace it here. */
  private settleKeyboardAfterRunClosedPane(
    ...args: Parameters<WorkspaceClosing['settleKeyboardAfterRunClosedPane']>
  ): ReturnType<WorkspaceClosing['settleKeyboardAfterRunClosedPane']> {
    return this.workspaceClosing.settleKeyboardAfterRunClosedPane(...args)
  }

  /**
   * Ends the Read or the Enlarge {@link closePanes} finds on, so that a closed workspace leaves no maximized group, no resized group and no hidden side bar behind; called by {@link closePanes} once its writes are drained, before it closes the captured source and the panes.
   * The maximization is left to the editor where it ends it by itself as the panes' groups go, because that keeps every group at the size it had before the Read ({@link WorkspaceClosing.editorEndsReadMaximizationAtClose}); elsewhere the editor's Expand ends it, and the layout the reading began with is applied again ({@link MaximizedRead.expandToEndMaximization}). A Read that itself began with Expand (an arrangement whose top level is rows) and an Enlarge, which always does, resized the groups: there the Expand ends the maximization and the groups get the sizes of before back ({@link giveGroupSizesBackAfterExpand}). An Enlarge is ended that way also when no reading is on, and so are sizes a refused Restore left kept.
   * The bars the Read hid are shown again while the panes still give the editor area its columns. The editor shows a bar only with a command that gives that bar the keyboard ({@link MaximizedRead.showSideBarsHiddenByRead}), in a window without the focus too, so this step moves the keyboard: the chat that had it gets it back ({@link WorkspaceClosing.returnsKeyboardToChatAfterSideBars}), and otherwise {@link WorkspaceClosing.movesKeyboardAfterClose} lets the active editor group take it at the end of the close, and the learner is told.
   * @param giveKeyboardBackToChat - What {@link retainForeignTabFocus} answered when the close began: the return to the tab outside the text editors and the Study panes that the editor named as active then, `undefined` when a text editor or a Study pane was active.
   * @returns `true` when a side bar was shown again and the keyboard was not given back to the chat; `false` when neither a Read nor an Enlarge is to be ended, when no bar is to be shown (an Enlarge hides none), and when the chat has the keyboard again.
   * @example const movedKeyboardToSideBar = await this.endEnlargementAtClose(giveKeyboardBackToChat)
   */
  private async endEnlargementAtClose(
    giveKeyboardBackToChat: ForeignTabFocusReturn,
  ): Promise<boolean> {
    if (!this.workspaceClosing.hasEnlargementToEndAtClose()) return false
    // Native group creation/removal already ends maximization; its newer layout must not be expanded again or replaced by the old reading sizes.
    if (await this.workspaceClosing.nativeGroupChangeEndedRead()) {
      this.maximizedByRead = false
      this.groupSizesBeforeExpand = undefined
    }
    // The editor's Expand ends a maximization whatever its state, and leaves every other group at its minimum size: it is run only where the editor will not end the maximization by itself.
    if (
      this.workspaceClosing.hasEnlargementToEndAtClose() &&
      !this.workspaceClosing.editorEndsReadMaximizationAtClose()
    )
      await this.maximizedRead.expandToEndMaximization().catch(() => undefined)
    this.maximizedByRead = false
    // Where an Expand of the reader's resized the groups, at the Read, at the Enlarge or just now, they get their sizes back before the panes are closed.
    await this.giveGroupSizesBackAfterExpand()
    // The Read also hid the side bars; the bars it hid are shown again while the panes still give the editor area its columns.
    if (!(await this.maximizedRead.showSideBarsHiddenByRead())) return false
    // A bar that was shown took the keyboard: the chat that had it gets it back, and then nothing more is moved or told.
    return !(await this.workspaceClosing.returnsKeyboardToChatAfterSideBars(
      giveKeyboardBackToChat,
    ))
  }

  /**
   * Notes the main editor's layout and the learner's tabs of each group before an Open arranges anything; called by {@link open} with its first measurement of the main editor, for a reader that was closed.
   * The first note is kept through failed entries and feature switches, including a single original group that has no split to restore. Otherwise later reader-created groups could become the supposed original layout. A Close restores only an original split whose learner tabs and native scope still match.
   * @param layout - The main editor's layout as {@link readMainEditorGrid} measured it.
   * @param groups - The main editor's groups in the order of that layout.
   * @example if (firstOpen) this.noteLayoutBeforeOpen(grid.layout, grid.groups)
   */
  private noteLayoutBeforeOpen(
    layout: unknown,
    groups: readonly vscode.TabGroup[],
  ): void {
    // Remember even a single original group so a later feature switch cannot mistake reader-created splits for the original layout.
    this.layoutBeforeOpen ??= {
      layout,
      groups: groups.map((group) => this.learnersTabKeysOf(group)),
    }
  }

  /**
   * Records the Context group a native reservation or panel creation created; {@link sealCreatedContextPanelGroup} calls this only after its native placement receipt.
   * @param column - A Context destination beyond that reservation's actual measured main groups, never a count retained from an earlier failed Open.
   * @example this.rememberCreatedContextGroup(3)
   */
  private rememberCreatedContextGroup(column: vscode.ViewColumn): void {
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === column,
    )
    if (group)
      this.readerCreatedContextGroup = this.editorGroupIdentities.get(group)
    // A record of this reader's names the Context's created group too, by its column in the layout Codebook confirmed last (finding 599).
    this.leftoverGroups.recordStudyGroups()
  }

  /**
   * Seals direct Context-panel group creation after native placement; {@link open} calls this when no initial reservation was needed.
   * A destination already in the current tab model before creation is borrowed and never enters this receipt.
   * @example this.sealCreatedContextPanelGroup()
   */
  private sealCreatedContextPanelGroup(): void {
    const column = this.pendingCreatedContextColumn
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === column,
    )
    if (group && this.hasCurrentContextCreation(group))
      this.rememberCreatedContextGroup(group.viewColumn)
    this.clearPendingContextCreation()
  }

  /**
   * Binds pending creation once the exact Context panel has a unique native tab; {@link bindContextPanel} and native group notifications call this.
   * The first pane insertion can rebuild the reserved empty group's wrapper; later wrappers must retain that bound identity.
   * @example this.bindPendingContextCreation()
   */
  private bindPendingContextCreation(): void {
    if (this.pendingCreatedContextPanel) return
    const group = vscode.window.tabGroups.all.find(
      (candidate) =>
        candidate.viewColumn === this.pendingCreatedContextColumn &&
        candidate.viewColumn === this.contextPanel?.viewColumn,
    )
    if (group && this.hasSingleContextPane(group)) {
      this.pendingCreatedContextGroup = this.editorGroupIdentities.get(group)
      this.pendingCreatedContextPanel = this.contextPanel
    }
  }

  /**
   * Requires one native Context input before binding a creation receipt; {@link bindPendingContextCreation} refuses ambiguous or learner-occupied destinations.
   * @param group - The pending destination's current native group.
   * @returns Whether its sole tab is Context.
   * @example this.hasSingleContextPane(group)
   */
  private hasSingleContextPane(group: vscode.TabGroup): boolean {
    return (
      group.tabs.length === 1 &&
      this.isCodebookPaneInput(group.tabs[0]?.input, 'codebook.studyContext')
    )
  }

  /**
   * Checks the pending group's identity and exact panel lifetime before {@link sealCreatedContextPanelGroup} grants retirement.
   * @param group - The native group at the pending column after placement.
   * @returns Whether the panel and group are still the ones bound to this creation.
   * @example this.hasCurrentContextCreation(group)
   */
  private hasCurrentContextCreation(group: vscode.TabGroup): boolean {
    if (!this.pendingCreatedContextPanel) return false
    if (this.pendingCreatedContextPanel !== this.contextPanel) return false
    if (this.pendingCreatedContextPanel.viewColumn !== group.viewColumn)
      return false
    return this.isPendingContextGroup(group)
  }

  /**
   * Compares a native group with pending creation identity; {@link ensureContext}, {@link hasCurrentContextCreation} and native close invalidation ask this.
   * @param group - A current or just-closed native group.
   * @returns Whether it carries the pending group's stable identity.
   * @example this.isPendingContextGroup(group)
   */
  private isPendingContextGroup(group: vscode.TabGroup): boolean {
    return (
      this.pendingCreatedContextGroup !== undefined &&
      this.editorGroupIdentities.get(group) === this.pendingCreatedContextGroup
    )
  }

  /**
   * Drops permission when native group closure/replacement ends the created group; the tab-group listener calls this before observing new wrappers.
   * @param event - The native change, whose closed groups still retain their old identities.
   * @example this.invalidateClosedContextCreation(event)
   */
  private invalidateClosedContextCreation(
    event: vscode.TabGroupChangeEvent,
  ): void {
    if (event.closed.some((group) => this.isPendingContextGroup(group)))
      this.clearPendingContextCreation()
  }

  /**
   * Clears only pending creation permission, preserving accepted panels and the original layout; disposal and failed identity sealing call this.
   * @example this.clearPendingContextCreation()
   */
  private clearPendingContextCreation(): void {
    this.pendingCreatedContextColumn = undefined
    this.pendingCreatedContextGroup = undefined
    this.pendingCreatedContextPanel = undefined
  }

  /**
   * Grants retirement to an unchanged actual-created group, including bound pending placement, never a borrowed learner group; {@link open} asks before disposing Context for recording/live composition.
   * @param group - The current Context-only native group.
   * @returns Whether the accepted reader-created group identity still holds after wrapper refresh.
   * @example this.isCreatedContextGroup(group) // => false for the learner's original empty third group
   */
  private isCreatedContextGroup(group: vscode.TabGroup): boolean {
    // Group/panel creation is already proved while layout placement waits; early live entry may retire it without claiming layout confirmation.
    if (this.hasCurrentContextCreation(group)) return true
    return (
      this.readerCreatedContextGroup !== undefined &&
      this.editorGroupIdentities.get(group) === this.readerCreatedContextGroup
    )
  }

  /**
   * Gives the main editor the layout it had before the Open, at the end of {@link close}, once the panes and the groups they left empty are gone; the note is forgotten either way.
   * The layout is applied only when the main editor answers ({@link MaximizedRead.isMainEditorLayout}) and the learner's groups are still the same ones ({@link WorkspaceClosing.layoutOfBeforeOpenOwed}). A learner who opened, closed or moved a group during the session, or closed one of their tabs of before, keeps what they made, and so does a layout that is as before already. A reader that closes with its disposal applies nothing: no learner asked for that close.
   * Group identity and columns must also stay unchanged across the layout read ({@link PlacementReport.sameEditorGroups}): an old reply's group count cannot hide a group the learner opened while it waited.
   * What cannot be given back: the width of a side bar the editor narrowed to make room for the panes' groups (no command reads or sets it), and a group that stood empty in front of one with tabs and that the editor removed when the pane left it (an empty group can be made again only behind the groups that stay): the layout is given back without it ({@link emptyGroupsGoneSince}, {@link withoutEditorLayoutLeaves}), as for the earlier window's leftover Application group a cold Study select gave the pane after Developer: Reload Window (row 639).
   * @returns Once the editor answered the layout command, or at once when nothing is noted or nothing may be applied.
   * @example await this.giveLayoutOfBeforeOpenBack()
   */
  private async giveLayoutOfBeforeOpenBack(): Promise<void> {
    const before = this.layoutBeforeOpen
    this.layoutBeforeOpen = undefined
    // A single original group has no split to restore, but its retained origin prevented later preparation from replacing this note.
    if (!before || before.groups.length < 2 || this.disposed) return
    await this.workspaceClosing.closedPanesGone()
    const groups = vscode.window.tabGroups.all.map((group) => ({
      group,
      column: group.viewColumn,
    }))
    const now = await this.readEditorLayout()
    // Keep the final group/layout decision and its command in the same continuation.
    const layout = this.workspaceClosing.layoutOfBeforeOpenToRestore(
      before,
      now,
      groups,
    )
    if (layout === undefined) return
    await this.executeEditorCommand('vscode.setEditorLayout', layout).then(
      undefined,
      () => undefined,
    )
  }

  /**
   * Lists the learner's tabs of an editor group by a key that outlives the editor's tab objects; asked by {@link noteLayoutBeforeOpen} and {@link WorkspaceClosing.layoutOfBeforeOpenOwed}.
   * @param group - An editor group.
   * @returns One key for each tab that is not this reader's pane or captured source ({@link isOwnPaneOrSourceTab}): a text tab's document, any other tab's kind and label.
   * @example this.learnersTabKeysOf(group) // => ['file:///work/sign-in-form.tsx']
   */
  private learnersTabKeysOf(group: vscode.TabGroup): string[] {
    return group.tabs
      .filter((tab) => !this.isOwnPaneOrSourceTab(tab))
      .map((tab) => this.learnerTabKey(tab))
  }

  /**
   * Names a tab by a key that outlives the editor's tab objects, for {@link learnersTabKeysOf}, {@link learnerViewOfGroup} and {@link closeLeftoverTabs}.
   * @param tab - A tab of an editor group.
   * @returns A text tab's document URI; for any other tab its webview's view type, or `tab`, with its label.
   * @example this.learnerTabKey(tab) // => 'file:///work/sign-in-form.tsx', or 'tab:Cursor Settings'
   */
  private learnerTabKey(tab: vscode.Tab): string {
    if (tab.input instanceof vscode.TabInputText)
      return tab.input.uri.toString()
    const kind =
      tab.input instanceof vscode.TabInputWebview ? tab.input.viewType : 'tab'
    return `${kind}:${String(tab.label)}`
  }

  /**
   * Says whether a tab is a pane this reader owns or one of its captured sources; the first test of {@link WorkspaceClosing.ownsClosingTab}, which {@link close} closes by and which also asks for the pane's column, and asked by {@link learnersTabKeysOf} and {@link learnerViewOfGroup} for the tabs that are not the learner's.
   * @param tab - A tab of an editor group.
   * @returns `true` for a captured source of this workspace's reader and for an Application or Study pane that is not left over from an earlier extension host; `false` for every other tab.
   * @example group.tabs.filter((tab) => !this.isOwnPaneOrSourceTab(tab)) // => the learner's tabs of the group
   */
  private isOwnPaneOrSourceTab(tab: vscode.Tab): boolean {
    return (
      this.ownsCapturedSourceTab(tab) ||
      (this.isCodebookPaneInput(
        tab.input,
        'codebook.scopedBrowser',
        'codebook.studyContext',
      ) &&
        !this.isInheritedPaneTab(tab))
    )
  }

  /**
   * Says whether the Application pane or the Study pane is the active editor; asked by {@link PauseKeyboard.hasKeyboardInEditors}, and by {@link retainForeignTabFocus} before it looks for a foreign tab.
   * @returns `true` when one of the reader's two panes is active, `false` when neither is or neither exists.
   * @example this.hasActiveStudyPane()
   */
  private hasActiveStudyPane(): boolean {
    return Boolean(this.app?.active || this.contextPanel?.active)
  }

  /**
   * Takes out every study archive this reader could not save, for the reader that replaces it; called by the extension's handling of a changed workspace folder right before it disposes this reader, so that a dispose that fails loses none.
   * Without it the archive of a run whose service has ended is lost with the reader: no later reader can capture that run again.
   * @returns The archives that wait for Retry storage / refresh here and those handed over to this reader that are not of its library; this reader holds none afterwards.
   * @example
   * const unsaved = reader.releaseUnsavedStudies()
   * await reader.dispose()
   * const next = new StudyWorkspace(context, controls, unsaved) // shows "History not saved: …" and writes them at Retry
   */
  releaseUnsavedStudies(): UnsavedStudyArchive[] {
    const unsaved = [
      ...this.pendingArchives.values(),
      ...this.handedOverArchives,
    ]
    this.pendingArchives.clear()
    this.handedOverArchives = []
    return unsaved
  }

  /**
   * Queues the archives a disposed reader handed over that belong to this reader's library and says so in the archive line, which offers Retry storage / refresh; called by {@link initialize} once the library is known.
   * An archive of another workspace's library stays in {@link handedOverArchives}: written here it would be a study without its recording, which lies in that other library, and would take a place of this one. It is handed on with the next {@link releaseUnsavedStudies}.
   * @example this.queueHandedOverArchives() // => the line "History not saved: Error: disk is read-only" for a handed-over archive
   */
  private queueHandedOverArchives(): void {
    const workspaceKey = this.library!.workspaceKey
    const ofThisLibrary = this.handedOverArchives.filter(
      (unsaved) => unsaved.archive.workspaceKey === workspaceKey,
    )
    this.handedOverArchives = this.handedOverArchives.filter(
      (unsaved) => unsaved.archive.workspaceKey !== workspaceKey,
    )
    for (const unsaved of ofThisLibrary) {
      this.pendingArchives.set(unsaved.archive.id, unsaved)
      // The run's own receipt keeps why the save failed; an archive released while its write was still running has none.
      this.report(
        'history-not-saved',
        new Error(
          `History not saved: ${unsaved.record.historyReceipt?.reason ?? UNSAVED_STUDY_HANDED_OVER_REASON}`,
        ),
      )
    }
  }

  /**
   * Ends this reader after the extension has retired its service: closes its panes and its playback and releases what it registered with the editor; called when the window closes and when a change of the workspace's folders replaces the reader. Read-only harnesses inspect state via {@link inspect}.
   * The registrations are released whatever the closing did: a reader that kept its views, its source provider and its listeners after a close that threw would share them with the reader made in its place.
   * @throws What closing the panes or the playback threw, after the registrations were released.
   * @example await workspace.dispose()
   */
  async dispose(): Promise<void> {
    // A disposed reader sends the editor nothing more.
    if (this.replayPanelHeight.isOwed())
      await settledWithin(
        // The record of a height that did not go back is there for the next window.
        this.givePanelHeightBack().catch(() => undefined),
        PANEL_HEIGHT_RETURN_TIMEOUT_MS,
      )
    this.disposed = true
    clearInterval(this.timer)
    // The terminals close now; the Close below retires the columns they leave.
    void this.keptOutputs.end()
    try {
      await this.close()
    } finally {
      try {
        await this.playback?.dispose()
        await settledWithin(
          this.projectLibrary?.noted,
          READER_CLOSE_STORAGE_TIMEOUT_MS,
        )
      } finally {
        this.releaseRegistrations()
      }
    }
  }

  /** Gives the bottom panel the height it had before the replay, as the window closes or another folder opens; called by {@link dispose}. A chat keeps the keyboard. @example await this.givePanelHeightBack() */
  private async givePanelHeightBack(): Promise<void> {
    await this.replayPanelHeight.giveBackAtEnd(
      await this.chatFocusBesidePanel(),
    )
  }

  /** Releases what this reader registered with the editor (its citation watchers, its views, providers and listeners, its highlight and its outline's change event); called by {@link dispose} whatever closing the panes did. @example this.releaseRegistrations() */
  private releaseRegistrations(): void {
    this.citationRevision++
    for (const watcher of this.citationWatchers.splice(0)) watcher.dispose()
    for (const disposable of this.disposables) disposable.dispose()
    this.highlight?.dispose()
    this.sourceIdentity?.dispose()
    this.sourceChanges.dispose()
    this.treeChanges.dispose()
  }

  /** Cancels reader intents accepted before Close, while permitting a later explicit Open. @example this.assertLifetime(lifetime) */
  private assertLifetime(lifetime: number): void {
    if (this.disposed || this.closing || lifetime !== this.lifetime)
      throw new Error(
        'The study workspace was closed; repeat the action explicitly if needed.',
      )
  }

  /** Exposes credential-free presentation evidence to native tests without claiming visual acceptance. @example workspace.inspect().rendered */
  inspect() {
    return {
      view: this.baselines ? this.message() : undefined,
      presentation: this.presentationState(),
      sourceUri: this.sourceUri?.toString(),
      rendered: this.lastRendered,
      outlineSelection: this.outline?.selection,
      opened: this.opened,
      leaseId: this.leaseId,
      libraryDirectory: this.library?.directory,
    }
  }

  /**
   * Fills the pane of the replay controls that stood in the window before the learner trusted the folder; the editor asks for a pane only once, so nothing else would. Called when the editor tells of the trust.
   * @returns Once the pane has its first snapshot, or names why the folder cannot be read.
   * @example await this.fillPaneOfTrustedFolder() // the pane reads "No study is open"
   */
  private async fillPaneOfTrustedFolder(): Promise<void> {
    const pane = this.moments
    if (!pane) return
    try {
      await this.initialize()
    } catch (error) {
      if (this.moments === pane)
        pane.webview.html = studyHtml(
          'moments',
          sanitizeCause(error, this.privateRoots()),
        )
      return
    }
    // The learner closed the pane meanwhile, or the editor asked for another one.
    if (this.moments !== pane) return
    this.lastPublished = undefined
    this.publish()
  }

  /** Loads workspace-isolated progress/baselines once; failed stores remain explicit and untouched. @example await this.initialize() */
  private async initialize(): Promise<void> {
    this.initializing ??= (async () => {
      const workspace = await realpath(requireWorkspace())
      this.projectLibrary = await ProjectLibrary.open(
        {
          storage: libraryStorageAt(
            join(this.context.globalStorageUri.fsPath, LEARNING_DIRECTORY),
          ),
          looks: outsideLooks,
          // The editor gives this extension `workspaceStorage/<folder's id>/<extension>`.
          editorFolders:
            this.context.storageUri &&
            dirname(dirname(this.context.storageUri.fsPath)),
        },
        await openedProjectAt(workspace),
        (error) =>
          this.diagnostics?.log({
            surface: 'library:project',
            cause: this.describeFailure(error),
          }),
      )
      const { key, directory: learningDirectory } = this.projectLibrary
      this.repositorySources = new RepositorySourceService(workspace)
      // Read capacity at admission so Settings changes recover full stores without restarting or hiding history.
      const capacity = () =>
        vscode.workspace
          .getConfiguration('codebook')
          .get<unknown>('savedStudyLimit')
      // A raised limit answers a run the full library refused, as a removal does.
      this.disposables.push(
        vscode.workspace.onDidChangeConfiguration((event) => {
          if (event.affectsConfiguration(SAVED_STUDY_LIMIT_SETTING))
            void this.answerRefusedRunAfterLimitChange()
        }),
      )
      // Read at each refusal: the library and the store are built before a service is attached, and a removal changes the answer.
      const removalAvailability = (): StudyRemovalAvailability =>
        this.studyRemovalAvailability()
      // The histories' admission counts the places the studies take (an archive or an open recording) through a library that counts only; the library and the recordings then take the repository's count directly, with no closure over a later assignment.
      const placeCounter = new LearningLibrary(learningDirectory, key, capacity)
      const repository = new NodeHistoryRepository(
        learningDirectory,
        key,
        () => placeCounter.storageLimit(),
        () => placeCounter.takenStudyCount(),
      )
      this.nodeHistoryRepository = repository
      this.library = new LearningLibrary(
        learningDirectory,
        key,
        capacity,
        removalAvailability,
        // Test and server histories take places of the same limit as saved studies.
        (places) => repository.countHistories(places),
      )
      this.recordings = new RecordingStore(
        this.library.directory,
        key,
        {},
        undefined,
        capacity,
        removalAvailability,
        (places) => repository.countHistories(places),
      )
      this.nodeHistoryStore = this.nodeHistoryRepository.testHistories
      // What the reader before this one could not save waits for Retry storage / refresh here.
      this.queueHandedOverArchives()
      // An unreadable Node history store stays visible without blocking browser studies, progress or playback.
      await this.listNodeHistoryCatalog(this.nodeHistoryRepository)
      this.playback = new PlaybackController({
        admission: this.replayOpening.admission,
        awaitedReplay: () => this.awaitedReplay.studyId(),
        load: (studyId, signal, restartsHiddenLoad) =>
          this.loadPlayback(studyId, signal, restartsHiddenLoad),
        frame: async (studyId, hash, signal) => {
          signal.throwIfAborted()
          const bytes = await this.recordings!.readFrame(studyId, hash)
          signal.throwIfAborted()
          return bytes
        },
        present: (bundle, signal) => this.presentPlayback(bundle, signal),
        presented: (timing) => this.journalPresentation(timing),
        readerOpen: () => this.replayReaderOpen,
        // A Play tick over a source the learner closed is presented, so the source's refusal reaches the replay (Cycle 0161 review).
        sourceShown: () => !this.recordedSourceInputHidden(),
        valuesShown: () => !this.heldExplanation.isHoldingValues(),
        // A debugger that was never created is started by the next presentation; only one that ended, or that a new one is to replace, needs the reload.
        presentable: () =>
          this.replayReaderOpen && !this.replayDebuggers.needsReplacement,
        invalidate: (keepPixels, next, loadsHistory) => {
          this.replayDebuggers.current?.invalidate(
            replayInvalidationLabel(
              this.replayApplicationCovered,
              loadsHistory,
            ),
          )
          // The stopped line and its end-of-line label leave together (D29, F410); the next commit's render draws both again.
          if (this.highlight && this.sourceIdentity)
            for (const editor of vscode.window.visibleTextEditors) {
              if (
                editor.document.uri.scheme === STUDY_SOURCE_SCHEME &&
                editor.document.uri.authority === this.library?.workspaceKey
              ) {
                editor.setDecorations(this.highlight, [])
                editor.setDecorations(this.sourceIdentity, [])
              }
            }
          this.playbackPending = undefined
          this.playbackPresentingReady = false
          this.revision++
          this.lastRendered = undefined
          this.sourceRevision = undefined
          this.lastSelectionKey = undefined
          // A reload of the displayed recording, the end of a stop's pause, or a Pause with no frame in flight keeps the frame on screen until the next moment paints.
          // The next moment's frame, already read, replaces the pixels at once; the pane never blanks between two moments (F3).
          const isPreviewPosted =
            next !== undefined &&
            this.replayViewport?.previewRecorded(
              next.image.toString('base64'),
              recordedFrameLabel(next.positionMs),
            ) === true
          // A preview the viewport dropped would leave the earlier moment's pixels beside the next moment's source and values, so the pane is cleared as when no frame was read (F374).
          if (!isPreviewPosted && !keepPixels)
            this.replayViewport?.clearRecorded()
        },
        changed: () => {
          const state = this.playback?.state()
          if (state?.readiness === 'ready' && !state.cleared) {
            this.playbackPending = undefined
            this.playbackPresentingReady = false
            this.clearReadyReplayWarning()
            // A recording that loaded and shows its position again answers an earlier refused replay control.
            if (this.replayLoadAwaitingReady) {
              this.replayLoadAwaitingReady = false
              this.errors.delete('replay-control')
              // The first shown position of an opened recording is the one moment its study is known to be on screen.
              this.saveShownRecordingSelection(state.studyId)
            }
          }
          // A failed load has no live renderer to finish its loading state; retire any pending image before showing the reason.
          if (
            state?.readiness === 'failed' &&
            this.recordingActive &&
            this.app
          ) {
            this.dropReplayViewport()
            this.app.webview.html = this.applicationHtml(this.message())
          }
          this.flushDeferredOpenReplies()
          this.publish()
          // A learner's Open replay that waited behind a move that failed presents the committed moment again, queued while the controller still serves requests.
          this.replayOpening.retryLearnerOpenAfterFailure()
        },
        save: async (bundle, isOwnOpening = false) => {
          // The first position save of a shown recording also carries the selection write that showing it started, so a settled playback has both on disk.
          await Promise.all([
            this.shownRecordingSelectionSaved,
            // A position save that was still queued must not write the playback file of a study that went to the Trash.
            this.isStudyLeavingLibrary(bundle.studyId)
              ? Promise.resolve()
              : this.savePlaybackPlace(key, bundle, isOwnOpening),
          ])
        },
      })
      // Current files may disappear while immutable saved observations remain independently readable.
      await this.readBaselines().catch(() => undefined)
      try {
        this.progress = await this.library.readProgress()
        this.adoptSavedReadingPlace(this.progress)
      } catch (error) {
        this.report('progress', error)
      }
      try {
        this.catalog = await this.library.list()
        this.giveUpSelectionOfRest()
        const id = this.firstShownStudyId()
        if (id) {
          this.selectedArchive = await this.firstShownArchive(id)
          this.selectArchive(this.selectedArchive)
        }
      } catch (error) {
        this.report('archive', error)
      }
    })()
    try {
      await this.initializing
    } catch (error) {
      this.initializing = undefined
      throw error
    }
  }

  /**
   * Takes over where the learner last read from the progress that was just loaded: the article a Return goes back to and the selection, which no longer follows a run; called by {@link initialize} in the turn the progress arrived.
   * @param progress - The learner progress the library returned.
   * @example this.adoptSavedReadingPlace(this.progress)
   */
  private adoptSavedReadingPlace(progress: LearnerProgress): void {
    this.repositoryOrigin = progress.repositoryReturn
    if (progress.selection)
      this.selection = { ...progress.selection, follow: false }
  }

  /**
   * Says whether the library lists only what is left of a study without its archive (a catalog file, a recording), as after its files were removed by hand in part; asked by {@link giveUpSelectionOfRest} and {@link forgetStudiesRemovedByHand}.
   * Such an entry is listed so that the rest can be removed. It cannot be read, so the reader neither selects it nor writes its study again.
   * @param studyId - The study an entry may list.
   * @example this.isRestWithoutArchive(study.id) // => true once the study's archive was removed by hand and the list was read again
   */
  private isRestWithoutArchive(studyId: StudyId): boolean {
    return this.catalog.some(
      (entry) => entry.id === studyId && entry.format === 'archive-missing',
    )
  }

  /**
   * Gives up a saved selection that names what is left of a study without its archive, so a fresh reader does not try to read it and report "Study archive is unavailable."; called by {@link initialize} in the turn the catalog was listed, before {@link firstShownStudyId}.
   * The selection of a study whose archive waits in this reader ({@link SavedStudyRemoval.awaitsArchiveOfThisWindow}) is kept: {@link firstShownArchive} shows that archive, and Retry storage / refresh writes it.
   * @example this.giveUpSelectionOfRest()
   */
  private giveUpSelectionOfRest(): void {
    const selected = this.selection.studyId
    // A handed-over archive keeps its learning selection while its disk save waits.
    if (
      selected &&
      this.isRestWithoutArchive(selected) &&
      !this.savedStudyRemoval.awaitsArchiveOfThisWindow(selected)
    )
      this.selectNoStudy()
  }

  /**
   * Gives the archive of the study a fresh reader shows first; called by {@link initialize} with what {@link firstShownStudyId} named.
   * @param studyId - The study to show.
   * @returns The archive that waits in this reader for Retry storage / refresh when one does (the library then holds an older one, or none), else the one the library holds.
   * @throws What {@link readSavedArchive} throws when the library's archive cannot be read.
   * @example this.selectedArchive = await this.firstShownArchive(id)
   */
  private async firstShownArchive(studyId: StudyId): Promise<RetainedStudy> {
    return (
      this.pendingArchives.get(studyId)?.archive ??
      (await this.readSavedArchive(studyId))
    )
  }

  /**
   * Names the saved study a fresh reader shows first; read by {@link initialize} in the turn the catalog was listed.
   * @returns The study the saved selection names, otherwise the newest listed study this Codebook can read, or `undefined` for a library without one.
   * @example const id = this.firstShownStudyId()
   */
  private firstShownStudyId(): StudyId | undefined {
    // A study a newer Codebook saved cannot be read here, and of a study without its archive nothing can be read; the newest entry that is neither is shown first.
    return (
      this.selection.studyId ??
      this.catalog.find(
        (entry) =>
          entry.format !== 'newer' && entry.format !== 'archive-missing',
      )?.id
    )
  }

  /** Reads current source independently of whichever older observation the learner selected. @example await this.readBaselines() */
  private async readBaselines(): Promise<void> {
    const text =
      '// Open a repository article or ask your editor agent to prepare a source-grounded study.\n'
    const unavailable = { text, hash: sha256(text), line: 1, path: '' }
    this.baselines = { server: unavailable, browser: unavailable }
    this.currentSourceAvailable = false
  }

  /**
   * Says what a refresh does with the reader once its projections are current; read by {@link refreshOnce} at the end of each attempt.
   * A selected test replay owns its source, Application view and debugger, so the refresh only publishes its catalog and status (EN9). Playback owns recorded source presentation and the returned Wiki keeps its place, so background checkpoints render the selection only when neither does. Nothing else draws a test run's Save learning replay item while the reader shows nothing of the run (the Study pane never opened is the usual state of a chat-driven test run), so the refresh draws that item then.
   * @returns `render` to render the selection, `publish` to publish the selected test replay's catalog and status or a run's state to a bottom panel without a Study, `save-item` to draw a test run's status bar item alone, `none` otherwise.
   * @example this.refreshPresentation() // => 'save-item' during a test run whose Study pane is closed
   */
  private refreshPresentation(): 'render' | 'publish' | 'save-item' | 'none' {
    const shown = this.closing
      ? undefined
      : this.opened
        ? this.openReaderPresentation()
        : this.panelPresentation()
    if (shown) return shown
    const profile = this.currentRecord()?.profile
    // A run whose profile owns its Save keeps its status item current while no Study is shown.
    return profile !== undefined && this.profileSaves.has(profile)
      ? 'save-item'
      : 'none'
  }

  /**
   * Says what a refresh does for the bottom panel while no Study is open; read by {@link refreshPresentation}.
   * The panel can stand open where the learner put it: it is told how the run goes on, or it kept the run's first state and its controls after the end.
   * @returns `publish` for a visible panel, else `undefined`.
   * @example this.panelPresentation() // => 'publish' during a Bash script beside an open panel
   */
  private panelPresentation(): 'publish' | undefined {
    return this.moments?.visible ? 'publish' : undefined
  }

  /**
   * Says what a refresh does with an open reader: publish a selected test replay's catalog and status, or render the selection when no recording load, Return, presentation change or hidden editor area owns the surfaces; read by {@link refreshPresentation}.
   * @returns `publish`, `render`, or `undefined` when the open reader draws nothing now and the run's status item decides.
   * @example this.openReaderPresentation() // => 'publish' while a test replay is selected
   */
  private openReaderPresentation(): 'render' | 'publish' | undefined {
    if (this.selectedNodeHistory !== undefined) return 'publish'
    if (
      // A same-study Reload keeps the recording it loads on every surface until its load ends (Cycle 0052 task 18).
      !this.browserReplayShown() &&
      this.repositoryNavigation === undefined &&
      !this.presentationTransition &&
      // A saved study chosen with the editor area hidden is shown by showStudyAwaitingEditorArea once the area is back.
      !this.studyAwaitsEditorArea()
    )
      return 'render'
    return undefined
  }

  /**
   * Reads the run and its retained studies again and draws what the reader shows; the shared work of {@link refresh}, which coalesces it.
   * @param signal - Cancels an obsolete entry's refresh.
   * @example await this.refreshOnce(signal)
   */
  private async refreshOnce(signal: AbortSignal | undefined): Promise<void> {
    const record = this.currentRecord()
    // A run that started after a removal ended retires that removal's outcome line.
    this.savedStudyRemoval.retireRemovalOutcomeOfEarlierRun(record?.id)
    if (this.nodeHistoryRepository)
      await this.listNodeHistoryCatalog(this.nodeHistoryRepository)
    // Refresh every retained projection without letting an older run replace current runtime ownership.
    if (this.service)
      for (const retained of this.service.records.values()) {
        await this.checkpoint(this.service, retained)
        signal?.throwIfAborted()
      }
    this.followCurrentPause(record)
    const presentation = this.refreshPresentation()
    if (presentation === 'render')
      await this.renderSelection(true, false, signal)
    else if (presentation === 'publish') this.publish()
    else if (presentation === 'save-item') this.publishLearningSave()
  }

  /**
   * Selects the item of the run's current pause while the learner follows the run; called by {@link refreshOnce} once the run's studies were captured.
   * @param record - The current run, if any.
   * @example this.followCurrentPause(this.currentRecord())
   */
  private followCurrentPause(record: StudyRecord | undefined): void {
    if (!this.selection.follow || !this.activeArchive) return
    const state = record && this.service?.state(record)
    const current = Object.values(state?.participants ?? {}).find(
      (participant) => participant?.resumable,
    )?.itemId
    const selected = selectStudy(this.activeArchive, this.selection)
    this.selection = retainedStudySelectionSchema.parse({
      ...selected,
      follow: true,
      itemId:
        describeStudy(this.activeArchive).items.find(
          (item) => item.id === current,
        )?.id ?? selected.itemId,
    })
  }

  /** Coalesces observation updates while keeping control operations independent of disk/render work. @example await this.refresh() */
  private async refresh(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    if (this.refreshing) return this.refreshing
    const attempt = this.refreshOnce(signal)
    this.refreshing = attempt
    try {
      await attempt
    } finally {
      if (this.refreshing === attempt) this.refreshing = undefined
    }
    await this.showStudyAwaitingEditorArea(signal)
    const current = this.currentRecord()
    // Ordinary chat may never request source reveal; enter live once per run after releasing the refresh lock.
    if (
      this.opened &&
      !this.closing &&
      !this.liveComposition &&
      !this.recordingActive &&
      !this.testReplayHoldsComposition() &&
      !this.sourceEntryPending &&
      !this.presentationTransition &&
      this.repositoryNavigation === undefined &&
      this.selection.follow &&
      this.selection.tab === 'live' &&
      current &&
      !current.stopped &&
      this.liveEntryRunId !== current.id
    ) {
      // Failed placement needs explicit recovery, not a background loop that repeatedly changes the learner's layout.
      this.liveEntryRunId = current.id
      // Return-current already owns its navigation gate; finish that same intent without admitting another control.
      // Only codebook_start starts a run, so a run's own entry is an agent's, as an agent's Return is: neither gives an unproven file the keyboard beside a chat view (row 612's rule).
      await this.open(
        signal,
        this.returningCurrent ? 'presentation' : 'study',
        false,
        this.returningCurrent !== 'learner',
      )
    }
  }

  /**
   * Makes the last checkpoint of a run that Stop has just ended and tells a failure of it once, as the archive line that Retry storage / refresh answers; called by {@link ReaderControls.stopRun} for Stop.
   * The run did stop, so the failure is no refused control. Thrown on, it became a control line beside the archive line, and only the learner's next choice retires a control line: it stayed after the Retry that saved the study, with no Retry beside it.
   * @param service - The service of the stopped run.
   * @param record - The stopped run.
   * @returns Nothing: a checkpoint that failed leaves the line "History not saved: …" and the run's failed history receipt, and does not reject.
   * @example
   * await service.stop(identity)
   * await this.checkpointStoppedRun(service, record) // => the line "History not saved: Error: disk is read-only" while the library cannot be written
   */
  private async checkpointStoppedRun(
    service: StudyService,
    record: StudyRecord,
  ): Promise<void> {
    try {
      await this.checkpoint(service, record, true)
    } catch (error) {
      // A write that failed has reported this very line ({@link persistArchive}); a capture that failed before any write has no line yet.
      this.reportUnsavedHistory(error)
    }
  }

  /**
   * Captures the study of a run as it stands now, over the archive the reader already has of it; called by {@link checkpoint}.
   * @param service - The service of the run.
   * @param record - The run.
   * @param id - The run's study id.
   * @param force - Whether the run's final state is captured, which must not be lost.
   * @returns The archive with its raw inputs; no archive when the run changed during the capture.
   * @throws When a forced capture found the run changed.
   * @example const { archive, raw } = await this.captureRun(service, record, id, false)
   */
  private async captureRun(
    service: StudyService,
    record: StudyRecord,
    id: string,
    force: boolean,
  ): Promise<{
    archive: Awaited<ReturnType<typeof captureStudy>>
    raw: CapturedStudyRaw | undefined
  }> {
    const eventsSnapshot = [
      ...(record.runtime?.structuralEvents?.() ??
        record.runtime?.view().events ??
        []),
    ]
    const previewPriorArchive =
      record === this.currentRecord() && this.activeArchive?.id === id
        ? this.activeArchive
        : this.selectedArchive?.id === id
          ? this.selectedArchive
          : undefined
    let capturedRaw: CapturedStudyRaw | undefined
    const archive = await captureStudy(
      service,
      record,
      this.library!.workspaceKey,
      {
        eventsSnapshot,
        priorArchive: previewPriorArchive,
        onCapturedRaw: (raw) => {
          capturedRaw = raw
        },
      },
    )
    if (!archive && force)
      throw new Error(
        'Final study changed during checkpoint; history was not certified.',
      )
    return { archive, raw: capturedRaw }
  }

  /** Shows a captured archive wherever the reader shows that study; current evidence is inspectable before its write completes ({@link checkpoint}). @example this.showCapturedArchive(id, record, archive) */
  private showCapturedArchive(
    id: string,
    record: StudyRecord,
    archive: RetainedStudy,
  ): void {
    if (record === this.currentRecord()) this.activeArchive = archive
    if (this.selectedArchive?.id === id) this.selectedArchive = archive
  }

  /**
   * Saves material state only; forced retirement explicitly captures the state after the final observer tick.
   * @param isAwaitedByRemoval - Set by {@link saveLearningReplay}, the one caller a confirmed removal waits for ({@link SavedStudyRemoval.settleStudyWrites}): its checkpoint never waits for that removal in turn.
   * @example await this.checkpoint(service, record, true)
   */
  private async checkpoint(
    service: StudyService,
    record: StudyRecord,
    force = false,
    isAwaitedByRemoval = false,
  ): Promise<void> {
    const id = `${service.instanceId}_${record.id}`
    // Retirement must not lose the final state of a study whose removal then moves nothing, so a forced checkpoint waits for the move.
    if (force && !isAwaitedByRemoval && this.movingStudyId() === id)
      await this.savedStudyRemoval.studyMove
    const signature = service.state(record).materialSignature
    // Read in the same turn as the signature, before the capture: a stop that seals the recording while the capture runs does not make this a checkpoint taken after the seal (Cycle 0047 row 140).
    const isTakenAfterSealedStop = service.hasStopEndedAfterSeal(record)
    // A study on its way to the Trash is not captured again; saved material is not captured twice.
    if (this.savedStudyRemoval.skipsCheckpoint(id, signature, force)) return
    const checkpointRevision = service.beginHistory(record, signature)
    if (checkpointRevision === undefined) return
    this.historyReceipts.set(id, {
      revision: checkpointRevision,
      signature,
      status: 'pending',
    })
    try {
      const { archive, raw } = await this.captureRun(service, record, id, force)
      if (!archive) return
      // A capture that was in flight when the removal was confirmed waits for the files to settle: it queues nothing for a study that left, and is written when nothing moved.
      if (
        await this.savedStudyRemoval.dropsCaptureAfterMove(
          id,
          record,
          isAwaitedByRemoval,
        )
      )
        return
      this.showCapturedArchive(id, record, archive)
      this.archiveSignatures.set(id, signature)
      this.pendingArchives.set(id, {
        archive,
        ...(raw ? { raw } : {}),
        service,
        record,
        signature,
        checkpointRevision,
        isTakenAfterSealedStop,
      })
      const write = this.persistArchive(id)
      // Current evidence is inspectable before disk completes; terminal retirement still waits for durability.
      if (force) await write
      else void write.catch(() => undefined)
    } catch (error) {
      // A capture that failed because its study's files were on their way to the Trash reports no failed receipt once the study left; the removal's own outcome says what happened.
      if (
        await this.savedStudyRemoval.dropsCaptureAfterMove(
          id,
          record,
          isAwaitedByRemoval,
        )
      )
        return
      if (service.state(record).materialSignature === signature)
        this.archiveSignatures.set(id, signature)
      this.reportCheckpoint(
        service,
        record,
        signature,
        checkpointRevision,
        'failed',
        String(error),
      )
      throw error
    }
  }

  /**
   * Reports the failure of Retry storage / refresh's save of the selection on the `progress` line, unless the `archive` line tells the same sentence already; called by {@link ReaderControls.retryProgress} for Retry.
   * A selection that names a study without an archive fails twice in one press, once when its archive is read and once when the library refuses to save the selection, with the one sentence "Study archive is unavailable."; the learner reads one line for the one cause, and either kind keeps Retry offered.
   * @param error - What the save of the selection threw.
   * @example this.reportRefusedSelectionOnce(new Error('Study archive is unavailable.')) // => no second line beside the `archive` line of the same sentence
   */
  private reportRefusedSelectionOnce(error: unknown): void {
    // The `archive` line carries the cause; an earlier `progress` line of the same sentence goes, so that the pane shows it once.
    if (this.errors.get('archive') === String(error)) {
      this.errors.delete('progress')
      this.publish()
      return
    }
    this.report('progress', error)
  }

  /**
   * Says whether a failure is the archive write that {@link persistArchive} has already reported on the `history-not-saved` line; called by {@link ReaderControls.retryArchives} for Retry storage / refresh, whose forced checkpoints await such a write.
   * @param error - What the retry's storage steps threw.
   * @returns `true` for the very value the last failed write threw since the retry began; `false` for any other step's failure (the list, the reconcile, a capture that changed).
   * @example if (!this.isReportedArchiveWriteFailure(error)) this.report('archive', error)
   */
  private isReportedArchiveWriteFailure(error: unknown): boolean {
    return (
      this.lastReportedArchiveWriteFailure !== undefined &&
      this.lastReportedArchiveWriteFailure.error === error
    )
  }

  /**
   * Tells a failed write of a study's archive on the `history-not-saved` line in the one sentence "History not saved: …", unless {@link persistArchive} has told this very failure already; called by {@link retire}, {@link checkpointStoppedRun} and the catch of Retry storage / refresh in {@link ReaderControls.retryArchives}, so that every path shows the learner the same sentence (Cycle 0048 task 61).
   * @param error - What the checkpoint or the write of the waiting archive threw.
   * @example this.reportUnsavedHistory(error) // => the line "Error: History not saved: Error: disk is read-only"
   */
  private reportUnsavedHistory(error: unknown): void {
    // The line that {@link persistArchive} worded stays; telling the bare error again would replace it.
    if (this.isReportedArchiveWriteFailure(error)) return
    this.report('history-not-saved', unsavedHistoryLine(error))
  }

  /**
   * Persists one queued checkpoint atomically (or via legacy fallback when handed over without `raw`) and refreshes catalog/selection state; called by {@link writePendingArchives}.
   * @param id - The study id.
   * @param checkpoint - The queued checkpoint taken from `pendingArchives`.
   * @example await this.persistOneCheckpoint(id, checkpoint)
   */
  private async persistOneCheckpoint(
    id: string,
    checkpoint: UnsavedStudyArchive,
  ): Promise<void> {
    const {
      archive,
      service,
      record,
      checkpointRevision,
      isTakenAfterSealedStop,
    } = checkpoint
    if (checkpoint.raw) {
      const committed = await commitStudyCheckpoint({
        library: this.library!,
        recordings: service.recordings ?? this.recordings,
        service,
        record,
        previewArchive: archive,
        raw: checkpoint.raw,
        checkpointRevision,
        isTakenAfterSealedStop,
      })
      await this.finishSavedCheckpoint(id, checkpoint, committed.archive, () =>
        service.recordRecordingReceipt(
          record,
          committed.archive.materialSignature,
          checkpointRevision,
          committed.savedContext,
          committed.contextFailure,
        ),
      )
      return
    }
    await this.library!.saveStudy(archive, {
      isTakenAfterSealedStop,
      recordingDirectory: record.recording?.directory,
    })
    await this.finishSavedCheckpoint(
      id,
      checkpoint,
      archive,
      async (current) => {
        if (current)
          await service.saveRecordingContext(
            record,
            archive,
            checkpointRevision,
          )
      },
    )
  }

  /**
   * Syncs in-memory active/selected archive caches and clears resolved history errors after a current checkpoint saves; called by {@link finishSavedCheckpoint}.
   * @param id - The study id.
   * @param record - The live study record.
   * @param committedArchive - The durable archive committed to disk.
   * @example this.syncSavedArchiveState(id, record, committedArchive)
   */
  private syncSavedArchiveState(
    id: string,
    record: StudyRecord,
    committedArchive: RetainedStudy,
  ): void {
    if (record === this.currentRecord()) this.activeArchive = committedArchive
    if (this.selection.studyId === id && this.selectedArchive?.id === id)
      this.selectedArchive = committedArchive
    if (!this.hasUnsavedHistory()) {
      this.errors.delete('history-not-saved')
      this.errors.delete('archive')
    }
  }

  /**
   * Updates reader caches, catalog, receipts and error lines after a checkpoint durable write completes; called by {@link persistOneCheckpoint}.
   * @param id - The study id.
   * @param checkpoint - The queued checkpoint that just saved.
   * @param committedArchive - The durable archive committed to disk.
   * @param afterHistorySaved - Callback recording the recording-context receipt after catalog refresh.
   * @example await this.finishSavedCheckpoint(id, checkpoint, archive, async () => {})
   */
  private async finishSavedCheckpoint(
    id: string,
    checkpoint: UnsavedStudyArchive,
    committedArchive: RetainedStudy,
    afterHistorySaved: (current: boolean) => void | Promise<void>,
  ): Promise<void> {
    const { service, record, signature, checkpointRevision } = checkpoint
    this.historyReads.set(id, (this.historyReads.get(id) ?? 0) + 1)
    this.loadedHistory.set(id, { signature, status: 'saved' })
    this.catalog = await this.library!.list()
    const current = this.reportCheckpoint(
      service,
      record,
      signature,
      checkpointRevision,
      'saved',
    )
    await afterHistorySaved(current)
    // Clear the pending archive BEFORE checking `hasUnsavedHistory()` inside `syncSavedArchiveState`, or `pendingArchives.size > 0` would keep `history-not-saved` alive.
    if (this.pendingArchives.get(id) === checkpoint)
      this.pendingArchives.delete(id)
    if (current) this.syncSavedArchiveState(id, record, committedArchive)
    this.publish()
  }

  /**
   * Writes the checkpoints that wait for a study until none is left, each newer one after the last; the one writer {@link persistArchive} keeps for a study.
   * @param id - The study id.
   * @throws The write's failure, once it was told.
   * @example await this.writePendingArchives(study.id)
   */
  private async writePendingArchives(id: string): Promise<void> {
    let checkpoint = this.pendingArchives.get(id)
    // Retry storage reaches this writer without a checkpoint; a study on its way to the Trash keeps its pending entry unwritten.
    while (checkpoint && this.movingStudyId() !== id) {
      const { service, record, signature, checkpointRevision } = checkpoint
      this.reportCheckpoint(
        service,
        record,
        signature,
        checkpointRevision,
        'pending',
      )
      try {
        await this.persistOneCheckpoint(id, checkpoint)
      } catch (rawError) {
        // Only a study that left with its recording ends the writer without its failure.
        await this.endFailedArchiveWrite(id, checkpoint, rawError)
        break
      }
      checkpoint = this.pendingArchives.get(id)
    }
  }

  /**
   * Tells a checkpoint's failed write and hands it on; called by {@link writePendingArchives}.
   * @param id - The study id.
   * @param checkpoint - The checkpoint that was not saved.
   * @param rawError - What its write threw.
   * @returns Only for a study that left with its recording, which is forgotten.
   * @throws Every other failure, on the line "History not saved: …".
   * @example await this.endFailedArchiveWrite(id, checkpoint, rawError)
   */
  private async endFailedArchiveWrite(
    id: string,
    checkpoint: UnsavedStudyArchive,
    rawError: unknown,
  ): Promise<void> {
    const { service, record, signature, checkpointRevision } = checkpoint
    const error =
      rawError instanceof PreservedCheckpointPairError
        ? rawError.contextError
        : rawError
    if (rawError instanceof PreservedCheckpointPairError)
      service.recordRecordingReceipt(
        record,
        signature,
        checkpointRevision,
        undefined,
        rawError.contextError,
      )
    // Another window removed the study with its recording, or its files were removed by hand: the study is forgotten like one removed by hand, and nothing is written back without its recording (Cycle 0047 row 162).
    if (error instanceof StudyRemovedWithItsRecordingError) {
      await this.forgetStudyRemovedWithItsRecording(id)
      return
    }
    this.reportCheckpoint(
      service,
      record,
      signature,
      checkpointRevision,
      'failed',
      String(error),
    )
    // A coalesced newer checkpoint also failed to save when its predecessor aborts the writer.
    const latest = this.pendingArchives.get(id)
    if (latest && latest !== checkpoint)
      this.reportCheckpoint(
        latest.service,
        latest.record,
        latest.signature,
        latest.checkpointRevision,
        'failed',
        `Previous history write failed; latest checkpoint was not saved. ${String(error)}`,
      )
    this.report('history-not-saved', unsavedHistoryLine(error))
    this.lastReportedArchiveWriteFailure = { error }
    throw error
  }

  /** Coalesces writes while only a matching latest receipt can change the combined study outcome. @example await this.persistArchive(study.id) */
  private persistArchive(id: string): Promise<void> {
    const existing = this.archiveWrites.get(id)
    if (existing)
      return existing.then(() => {
        if (this.pendingArchives.has(id)) return this.persistArchive(id)
      })
    const pending = Promise.resolve()
      .then(() => this.writePendingArchives(id))
      .finally(() => {
        if (this.archiveWrites.get(id) === pending)
          this.archiveWrites.delete(id)
      })
    this.archiveWrites.set(id, pending)
    return pending
  }

  /**
   * Says whether any study of this window still has history that is not saved: an archive waits for its write, or the last checkpoint of a run of this window failed (its capture failed before any write, so no archive waits for it); called before the `history-not-saved` line is taken from the pane by {@link persistArchive}, {@link forgetRemovedStudy} and Retry storage / refresh in {@link action}.
   * Why: the line carries Retry storage / refresh, which is the learner's only way to save such a study; a save of another study must not take it away.
   * @returns `true` while a study has a waiting archive or a failed receipt of a run this window can checkpoint again; `false` when the line may go.
   * @example
   * if (!this.hasUnsavedHistory()) this.errors.delete('history-not-saved')
   */
  private hasUnsavedHistory(): boolean {
    if (this.pendingArchives.size > 0) return true
    for (const [id, receipt] of this.historyReceipts)
      // Only a run of this window's service can be checkpointed again by Retry storage / refresh; a failed receipt of any other study would keep the line for ever.
      if (
        receipt.status === 'failed' &&
        this.savedStudyRemoval.recordOfStudy(id)
      )
        return true
    return false
  }

  /**
   * Says whether a study of this window is not on the disk yet: its write runs or waits for Retry storage / refresh, a disposed reader handed it over, or its run stopped and its last state was not captured. A window that closes now loses it.
   * @example this.holdsUnsavedStudy() // => false once the archive of the last run is written
   */
  private holdsUnsavedStudy(): boolean {
    const { service } = this
    return (
      this.hasUnsavedHistory() ||
      this.handedOverArchives.length > 0 ||
      [...(service?.records.values() ?? [])].some(
        (record) => record.stopped && service?.isLastStateUnsaved(record),
      )
    )
  }

  /**
   * Says why this window must not be reloaded now, for a reload that Codebook itself asks for; called by {@link SavedReplays.showMoved}.
   * @returns What the learner does first; `undefined` when nothing runs and nothing waits to be saved.
   * @example this.obstacleToReload() // => 'Stop the run in this window first. …'
   */
  private obstacleToReload(): string | undefined {
    if (this.savedStudyRemoval.unstoppedStudyId() !== undefined)
      return MOVED_REPLAYS_WAIT_FOR_RUN_MESSAGE
    return this.holdsUnsavedStudy()
      ? MOVED_REPLAYS_WAIT_FOR_SAVE_MESSAGE
      : undefined
  }

  /**
   * Forgets a study whose save the library refused because it left the library with its recording ({@link StudyRemovedWithItsRecordingError}: another window removed it, or its files were removed by hand), and takes the line of a failed save ("History not saved: …", the reader's `history-not-saved` line) from the pane once no other history is unsaved ({@link hasUnsavedHistory}: no archive waits, and no run of this window has a failed receipt), as a save that succeeds does; called by {@link endFailedArchiveWrite} (Cycle 0047 rows 162 and 256). The `archive` line, which the study list, the refresh and the Node history failures use, is left as it is (Cycle 0048 task 19).
   * Why: the study no longer waits for a save, so a line left from one of its earlier failed saves would offer Retry storage / refresh for a study that is gone.
   * @param studyId - The study whose save was refused.
   * @example await this.forgetStudyRemovedWithItsRecording(studyId) // the study is forgotten and no "History not saved" line is left for it
   */
  private async forgetStudyRemovedWithItsRecording(
    studyId: StudyId,
  ): Promise<void> {
    // {@link forgetRemovedStudy} takes the line before it reads the list, so a failed read of the list reports anew; the line stays while other history is unsaved ({@link hasUnsavedHistory}).
    await this.forgetRemovedStudy(studyId, 'archive-removed')
    this.leaveStudyThatLeftLibrary(studyId)
    this.publish()
  }

  /** Retains only accepted checkpoint receipts after {@link retire} detaches execution ownership. @example this.reportCheckpoint(service, record, signature, 2, 'failed') */
  private reportCheckpoint(
    service: StudyService,
    record: StudyRecord,
    signature: string,
    revision: number,
    status: NonNullable<StudyRecord['historyReceipt']>['status'],
    reason?: string,
  ): boolean {
    const accepted = service.reportHistory(
      record,
      signature,
      revision,
      status,
      reason,
    )
    if (accepted)
      this.historyReceipts.set(`${service.instanceId}_${record.id}`, {
        ...record.historyReceipt!,
      })
    return accepted
  }

  /** Certifies exact validated disk bytes for history selection; catalog presence alone cannot qualify a study. @example await this.readSavedArchive(id) */
  private async readSavedArchive(id: string): Promise<RetainedStudy> {
    this.assertStudyNotMoving(id)
    const generation = (this.historyReads.get(id) ?? 0) + 1
    this.historyReads.set(id, generation)
    const checkpoint = await this.library!.readCheckpoint(id)
    const catalog = await this.library!.list()
    // A newer read or durable save owns verification; an old failure must not downgrade its receipt.
    if (this.historyReads.get(id) !== generation)
      throw new Error('History changed while loading. Select the study again.')
    this.loadedHistory.set(id, {
      signature: checkpoint.study.materialSignature,
      status: checkpoint.status,
    })
    this.catalog = catalog
    if (checkpoint.reason) {
      const record =
        this.service?.instanceId === checkpoint.study.instanceId
          ? this.service.records.get(checkpoint.study.runId)
          : undefined
      if (record?.historyReceipt && this.service)
        this.reportCheckpoint(
          this.service,
          record,
          checkpoint.study.materialSignature,
          record.historyReceipt.revision,
          'failed',
          checkpoint.reason,
        )
      this.report('archive', new Error(checkpoint.reason))
    }
    return checkpoint.study
  }

  /** Resolves service ownership from explicit records, never the focused debug session. @example this.currentRecord()?.id */
  private currentRecord(): StudyRecord | undefined {
    return this.service && [...this.service.records.values()].at(-1)
  }

  /**
   * Words a failure for a notice the learner reads, without the private paths it can carry: the service's roots once it is attached, else the roots the reader holds itself ({@link privateRoots}, F264); called by the extension's Save Learning Replay command when the save fails.
   * @param error - What the command threw.
   * @returns The sanitized cause.
   * @example workspace.describeFailure(new Error("ENOSPC: write '/Users/ada/Library/…/globalStorage/x/a.json'")) // => "ENOSPC: write '<storage>/a.json'"
   */
  describeFailure(error: unknown): string {
    return sanitizeCause(error, this.privateRoots())
  }

  /**
   * Gives the parts of a node run's Save host that are the editor's: the modal question, the notices, Open replay, the Output channel and the redraw; shared by the test and the server Save, which differ only in their service, store and material revision.
   * @returns The editor-bound members of a Save host.
   * @example new NodeLearningSave({ ...this.saveHostEditorParts(), service, store, materialRevision })
   */
  private saveHostEditorParts(): Pick<
    NodeLearningSaveHost,
    'ask' | 'notify' | 'open' | 'log' | 'changed'
  > {
    return {
      ask: async (text, actions) =>
        vscode.window.showWarningMessage(text, { modal: true }, ...actions),
      notify: async (severity, text, actions) =>
        showPlainNotice(vscode.window, severity, text, ...actions),
      open: async (studyId): Promise<void> => {
        await this.openLearningReplay(studyId)
      },
      log: (entry) => this.diagnostics?.log(entry),
      changed: (): void => this.publish(),
    }
  }

  /**
   * Hands the Save of a run whose profile owns its Save (server, test, script, Rust test, extension) to that class ({@link profileSaves}), refusing a delayed click that names another run.
   * @param service - The attached service.
   * @param record - The current run.
   * @param expectedStudyId - The study the clicked control named.
   * @returns The save in flight; `undefined` for a run of another profile.
   * @throws When the control named another run.
   * @example return this.nodeRunSave(service, record, expectedStudyId) ?? undefined
   */
  private nodeRunSave(
    service: StudyService | undefined,
    record: StudyRecord | undefined,
    expectedStudyId: StudyId | undefined,
  ): Promise<void> | undefined {
    const owner = record && this.profileSaves.get(record.profile)?.owner
    if (!service || !record || !owner) return undefined
    if (
      expectedStudyId !== undefined &&
      expectedStudyId !== `${service.instanceId}_${record.id}`
    )
      throw new Error(
        'The recorded session changed. Use the current Save learning replay control.',
      )
    return owner.save(record)
  }

  /**
   * Tells which run waits for the learner to review its operations again; the review command and the saved-session status item read it.
   * @returns The run id and repository folder name, or `undefined` when no run waits.
   * @example workspace.awaitingOperationsReview() // => { runId: 'r1', repository: 'shop' }
   */
  awaitingOperationsReview(): { runId: RunId; repository: string } | undefined {
    return this.service?.awaitingOperationsReview()
  }

  /**
   * Asks the confirmation of a saved-session run's operations again; the `codebook.reviewSavedSessionOperations` command calls it (DES-4).
   * @param runId - The run; without it the run that waits for a review.
   * @returns `confirmed`, `declined`, or `not-waiting` when there is no service or no run waits.
   * @example await workspace.reviewSavedSessionOperations(runId) // => 'confirmed'
   */
  async reviewSavedSessionOperations(
    runId?: RunId,
  ): Promise<'confirmed' | 'declined' | 'not-waiting'> {
    return (
      (await this.service?.reviewSavedSessionOperations(runId)) ?? 'not-waiting'
    )
  }

  /**
   * Stops the run, saves its study and recording, and says which parts of the learning replay were saved; the work of {@link saveLearningReplay}.
   * @param service - The service of the run.
   * @param record - The run.
   * @param studyId - The run's study id.
   * @throws When the study is being removed, or its history and recording were not saved together.
   * @example await this.finishLearningSave(service, record, studyId)
   */
  private async finishLearningSave(
    service: StudyService,
    record: StudyRecord,
    studyId: StudyId,
  ): Promise<void> {
    await service.stop({ instanceId: service.instanceId, runId: record.id })
    // A removal confirmed while the run was stopping waits for this save; the forced checkpoint would wait for that removal in turn, so the save ends here instead.
    this.assertStudyNotMoving(studyId)
    await this.checkpoint(service, record, true, true)
    // A removal confirmed during the checkpoint waits for this save too: the checkpoint did not wait for it and wrote nothing, so the save ends here and the removal settles what was captured.
    this.assertStudyNotMoving(studyId)
    const state = service.state(record)
    if (
      state.historyOutcome.status !== 'saved' ||
      state.recording.contextStatus !== 'saved'
    )
      throw new Error(
        state.recording.contextReason ??
          'Matching learning history and recording context were not saved.',
      )
    const archive = await this.readSavedArchive(studyId)
    await this.recordings!.readContext(studyId, state.recording.contextHash)
    const recording = await this.recordings!.read(studyId)
    const missing = missingRecordedParts(
      archive,
      recording,
      state.recordedStudyOutcome,
    )
    const unexplained = projectLearningSummary(archive)
      ? ''
      : " The chat's learning summary is not saved yet."
    this.learningSave = {
      studyId,
      signature: archive.materialSignature,
      status: missing.length ? 'partial' : 'saved',
      detail: missing.length
        ? `Saved available learning. Missing: ${missing.join(', ')}.${unexplained} Open replay to inspect retained evidence.`
        : `Learning replay saved with its source and debugger history.${unexplained} Open the saved replay.`,
    }
  }

  /** Finishes the explicitly selected capture and verifies matching durable learning; called by the status-bar command. @example await workspace.saveLearningReplay(studyId) */
  async saveLearningReplay(expectedStudyId?: StudyId): Promise<void> {
    const service = this.service,
      record = this.currentRecord()
    // A server or test run's Save belongs to its own class, with the same delayed-click guard as a browser save.
    const nodeSave = this.nodeRunSave(service, record, expectedStudyId)
    if (nodeSave) return nodeSave
    // A refused run recorded nothing, and the recording of a removed study went to the Trash with it.
    if (!service || !record || !record.recording || record.historyExcluded)
      throw new Error(
        'No recorded Codebook session is available. Explain a real code path first.',
      )
    const studyId = `${service.instanceId}_${record.id}`
    // The removal waits for a save in flight and a forced checkpoint waits for the removal, so no save starts during the move.
    this.assertStudyNotMoving(studyId)
    // A delayed click must never stop the newer run now owned by the workspace.
    if (expectedStudyId !== undefined && expectedStudyId !== studyId)
      throw new Error(
        'The recorded session changed. Use the current Save learning replay control.',
      )
    if (this.learningSaveOperation) {
      if (this.learningSave?.studyId !== studyId)
        throw new Error(
          'Another learning session is being saved. Wait for its result.',
        )
      return this.learningSaveOperation
    }
    this.learningSave = {
      studyId,
      status: 'saving',
      detail:
        'Finishing recording and saving matching source, debugger history and explanation…',
    }
    this.publish()
    const operation = this.finishLearningSave(service, record, studyId)
    this.learningSaveOperation = operation
    try {
      await operation
    } catch (error) {
      this.learningSave = {
        studyId,
        status: 'failed',
        detail: `Learning save failed: ${String(error)}. Existing evidence is retained; click to retry.`,
      }
      throw error
    } finally {
      if (this.learningSaveOperation === operation)
        this.learningSaveOperation = undefined
      this.publish()
    }
  }

  /**
   * Gives the status item of a chrome-extension run: its phase text from the run's view beside its learning replay state.
   * @param record - The current chrome-extension run.
   * @returns The item, or `undefined` while the run is not yet created.
   * @example const item = this.extensionSaveItem(record)
   */
  private extensionSaveItem(record: StudyRecord) {
    const extension = record.chromeExtension
    if (!extension?.run) return undefined
    const view = extension.run.view()
    return this.chromeExtensionLearningSave.item(
      record,
      describeChromeExtensionViewStatus(
        view,
        shownActionTitles(
          extension.prepared?.configuration.clicks ?? [],
          view.inputStates ?? [],
        ),
      ).statusItem,
    )
  }

  /**
   * Gives the status item of a node-script run: its state text from the run's view beside its learning replay state.
   * @param record - The current node-script run.
   * @returns The item, or `undefined` while the run is not yet created.
   * @example const item = this.scriptSaveItem(record)
   */
  private scriptSaveItem(record: StudyRecord) {
    const view = record.nodeScript?.run?.view()
    if (!view) return undefined
    const text = describeNodeScriptViewStatus(view)
    return this.nodeScriptLearningSave.item(record, text)
  }

  /**
   * Gives the status item of a Rust test run: its state text from the run's view beside its learning replay state.
   * @param record - The current Rust test run.
   * @returns The item, or `undefined` while the run is not yet created.
   * @example const item = this.rustTestSaveItem(record)
   */
  private rustTestSaveItem(record: StudyRecord) {
    const view = record.rustTest?.run?.view()
    if (!view) return undefined
    return this.rustTestLearningSave.item(
      record,
      describeRustTestViewStatus(view),
    )
  }

  /** Gives the status item of a Rust binary run beside its learning replay state. */
  private rustBinSaveItem(record: StudyRecord) {
    const view = record.rustBin?.run?.view()
    if (!view) return undefined
    return this.rustBinLearningSave.item(
      record,
      describeRustBinViewStatus(view),
    )
  }

  /** Gives the status item of a Swift test run beside its learning replay state. */
  private swiftTestSaveItem(record: StudyRecord) {
    const view = record.swiftTest?.run?.view()
    if (!view) return undefined
    return this.swiftTestLearningSave.item(
      record,
      describeSwiftTestViewStatus(view),
    )
  }

  /** Gives the status item of a Bash script run beside its learning replay state. */
  private bashScriptSaveItem(record: StudyRecord) {
    const view = record.bashScript?.run?.view()
    if (!view) return undefined
    return this.bashScriptLearningSave.item(
      record,
      describeBashScriptViewStatus(view),
    )
  }

  /** Gives the status item of a PHP test run beside its learning replay state. */
  private phpTestSaveItem(record: StudyRecord) {
    const view = record.phpTest?.run?.view()
    return (
      view &&
      this.phpTestLearningSave.item(record, describePhpTestViewStatus(view))
    )
  }

  /**
   * Draws the status item of a run whose profile owns its Save (server, test, script, Rust test, extension; {@link profileSaves}); called by {@link publishLearningSave} before the browser run's own item.
   * @param record - The current run, if any.
   * @param studyId - The run's study id, when a service is attached.
   * @returns `true` when the item was drawn or hidden for this run's profile; `false` for a browser run, which the caller draws.
   * @example if (this.drawProfileSaveItem(record, studyId)) return
   */
  private drawProfileSaveItem(
    record: ReturnType<StudyWorkspace['currentRecord']>,
    studyId: StudyId | undefined,
  ): boolean {
    const save = record && this.profileSaves.get(record.profile)
    if (!record || !save) return false
    // Each profile's item shows what its Save says of the run; a script, Rust test or extension run's item puts its state text (C4) beside it.
    const view = studyId ? save.item(record) : undefined
    if (!view || !studyId) this.hideLearningSaveItem()
    else
      this.showLearningSaveItem(view.text, view.tooltip, view.command, studyId)
    return true
  }

  /**
   * Gives the learning save the status bar's item shows for a run: later agent annotations require another save, so an old receipt cannot certify changed content.
   * @param record - The current run, if any.
   * @param studyId - The run's study id, when a service is attached.
   * @returns The save of exactly this content; `undefined` for another study or changed content.
   * @example this.learningSaveOf(record, studyId)?.status // => 'saved'
   */
  private learningSaveOf(
    record: StudyRecord | undefined,
    studyId: StudyId | undefined,
  ): StudyWorkspace['learningSave'] {
    const save = this.learningSave
    if (!save || save.studyId !== studyId) return undefined
    return !save.signature ||
      (record &&
        this.service?.state(record).materialSignature === save.signature)
      ? save
      : undefined
  }

  /** Words how far a version 3 run's operations are; the progress follows the capture and save state, which stay leftmost and always visible (DES-5). @returns The words, or `undefined` for a run without operations. @example this.operationStatusOf(record) */
  private operationStatusOf(record: StudyRecord): string | undefined {
    const runView = record.runtime?.view()
    return runView?.profile === REPOSITORY_BROWSER_PROFILE
      ? describeOperationStatus(
          runView.operations,
          record.stopped ? 'stopped' : runView.status,
          runView.operationFailure,
          projectPageLoadStatus(runView),
        )
      : undefined
  }

  /**
   * Names what a click on the status bar's learning item runs.
   * @param status - The state of the learning save, if one was made.
   * @param studyId - The study the command names.
   * @returns The command; none while a save runs.
   * @example this.learningSaveCommand('saved', studyId)?.title // => 'Open learning replay'
   */
  private learningSaveCommand(
    status: NonNullable<StudyWorkspace['learningSave']>['status'] | undefined,
    studyId: StudyId,
  ): vscode.Command | undefined {
    if (status === 'saving') return undefined
    const opensReplay = status === 'saved' || status === 'partial'
    return {
      title: opensReplay ? 'Open learning replay' : 'Save learning replay',
      command: opensReplay
        ? OPEN_LEARNING_REPLAY_COMMAND
        : SAVE_LEARNING_REPLAY_COMMAND,
      arguments: [studyId],
    }
  }

  /** Keeps capture/save reachable beside native chat: every {@link publish} calls it, and it updates the status bar item without changing editor focus and assigns the item's command only when the command or its study changed. @example this.publishLearningSave() */
  publishLearningSave(): void {
    if (this.disposed) return
    const record = this.currentRecord(),
      studyId =
        record && this.service
          ? `${this.service.instanceId}_${record.id}`
          : undefined
    const saved = this.learningSaveOf(record, studyId)
    if (this.drawProfileSaveItem(record, studyId)) return
    if (!record?.recording || !studyId || record.historyExcluded) {
      this.hideLearningSaveItem()
      return
    }
    const saveText = saved
      ? LEARNING_SAVE_TEXTS[saved.status]
      : `${record.stopped ? '$(save) Recording finished' : '$(record) Recording explanation'} · Save learning replay`
    const operationStatus = this.operationStatusOf(record)
    const text = operationStatus ? `${saveText} · ${operationStatus}` : saveText
    const tooltip =
      saved?.detail ??
      'Finish this Codebook recording and save learning replay. This stops only its owned runtime; missing history is reported as partial.'
    const command = this.learningSaveCommand(saved?.status, studyId)
    this.showLearningSaveItem(text, tooltip, command, studyId)
  }

  /**
   * Shows the status bar's learning replay item with its text, tooltip and command, creating it once; called by {@link publishLearningSave} for a browser run and for a test run.
   * @param text - The item's text.
   * @param tooltip - Its tooltip, a plain string.
   * @param command - What a click runs; none while a save runs.
   * @param studyId - The study the command names.
   * @example this.showLearningSaveItem('$(save) Recording finished · Save learning replay', tooltip, command, studyId)
   */
  private showLearningSaveItem(
    text: string,
    tooltip: string,
    command: vscode.Command | undefined,
    studyId: StudyId,
  ): void {
    if (!this.learningSaveItem) {
      this.learningSaveItem = vscode.window.createStatusBarItem(
        'codebook.learningSave',
        vscode.StatusBarAlignment.Right,
      )
      this.learningSaveItem.name = 'Codebook learning replay'
      this.disposables.push(this.learningSaveItem)
    }
    const item = this.learningSaveItem
    const shown = this.learningSaveShown
    // Each assignment, show and hide is a message to the status bar: touch the item only for what changed.
    if (shown?.text !== text) item.text = text
    if (shown?.tooltip !== tooltip) item.tooltip = tooltip
    const commandKey = JSON.stringify([command?.command, studyId])
    // The host makes a new internal command of every assigned object and disposes the one before, so an entry still drawn with the earlier one fails on a click ("Actual command not found"): assign only a changed command or study.
    if (commandKey !== this.learningSaveCommandKey) {
      this.learningSaveCommandKey = commandKey
      item.command = command
    }
    if (!shown) item.show()
    this.learningSaveShown = { text, tooltip }
  }

  /**
   * Hides the status bar's learning replay item when it is shown; called by {@link publishLearningSave} for a run with nothing to save, so the 250 ms refresh sends no hide for an item that is already hidden.
   * @example this.hideLearningSaveItem()
   */
  private hideLearningSaveItem(): void {
    if (!this.learningSaveShown) return
    this.learningSaveItem?.hide()
    this.learningSaveShown = undefined
  }

  /** Forwards to {@link ReplayOpening.openRecording}, where this member's body moved (Cycle 0094 task 13). */
  openRecording(
    studyId: StudyId,
    signal?: AbortSignal,
    origin?: 'study' | 'repository',
    resultWaitEndsAtMs?: number,
  ): Promise<void> {
    return this.replayOpening.openRecording(
      studyId,
      signal,
      origin,
      resultWaitEndsAtMs,
    )
  }

  /** Forwards to {@link ReplayOpening.openLearningReplay}, where this member's body moved (Cycle 0094 task 13). */
  openLearningReplay(
    studyId: StudyId,
    profile?: SavedStudyProfile,
  ): ReturnType<ReplayOpening['openLearningReplay']> {
    return this.replayOpening.openLearningReplay(studyId, profile)
  }

  /**
   * Gives the private roots a cause the reader shows must not name: the attached service's roots; after a runtime release the released service's ({@link releasedCauseRoots}), because the reader keeps serving its stores; before any service, the ones the reader holds itself (the extension's global storage, the learning library, the test replays' learning folder, the workspace folder and the home directory) (Cycle 0052 pt2 /ship Steps 9 and 11). Read wherever the reader sanitizes a cause.
   * @returns The roots for {@link sanitizeCause}.
   * @example sanitizeCause(error, this.privateRoots()) // => "EACCES: permission denied, open '<storage>/decision.json'", also after the release
   */
  private privateRoots(): CauseRoots {
    return (
      this.service?.causeRoots ??
      this.releasedCauseRoots ??
      causeRootsFor(
        [
          this.context.globalStorageUri.fsPath,
          ...(this.library ? [this.library.directory] : []),
          ...(this.nodeHistoryStore
            ? [this.nodeHistoryStore.learningDirectory]
            : []),
        ],
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      )
    )
  }

  /**
   * Replaces the private roots (storage folder, workspace, home directory) in a reader line and keeps the error name it starts with, so the Study pane's line reads as before apart from the roots; called by {@link report} when it stores a refused test replay control's line, so every later publish shows the stored line with the roots replaced ({@link privateRoots}; Cycle 0052 tasks 21 and 48).
   * @param line - The failure's string form, `String(error)`.
   * @returns The line with its roots replaced.
   * @example this.withoutPrivateRoots("Error: EACCES: open '/Users/ada/…/storage/a.json'") // => "Error: EACCES: open '<storage>/a.json'"
   */
  private withoutPrivateRoots(line: string): string {
    const errorName = /^[A-Za-z]*Error: /.exec(line)?.[0] ?? ''
    return errorName + sanitizeCause(line, this.privateRoots())
  }

  /**
   * Says whether a test replay is selected, opening, or about to open from the host, so that {@link open} arranges the summary composition and not the Live one (Cycle 0051, DS-A); read by {@link open} and by the message and refresh rules that keep a test replay's summary free of live-run content.
   * @returns `true` while a test replay holds the summary composition.
   * @example if (this.testReplayHoldsComposition()) liveComposition = false
   */
  private testReplayHoldsComposition(): boolean {
    return (
      this.hostOpeningTestReplay ||
      this.selectedNodeHistory !== undefined ||
      this.pendingNodeHistory !== undefined
    )
  }

  /**
   * Names the replay the summary composition shows, so an entry that awaits the editor can tell that the learner chose another replay meanwhile; read by {@link showLearningSummary} before and after each await.
   * @returns
   * - `browser:<study id>` while a browser recording is shown
   * - `test:<study id>` while a test replay is selected, or `test-opening:<study id>` while one is opening
   * - `none` otherwise
   * @example this.shownReplayIdentity() // => 'test:i1_r2' after a test replay opened from Saved studies
   */
  private shownReplayIdentity(): string {
    if (this.recordingActive) return `browser:${this.selection.studyId ?? ''}`
    if (this.selectedNodeHistory)
      return `test:${this.selectedNodeHistory.header.studyId}`
    if (this.pendingNodeHistoryStudyId !== undefined)
      return `test-opening:${this.pendingNodeHistoryStudyId}`
    return 'none'
  }

  /**
   * Names the study of the replay the learner looks at or is opening, of any kind; asked by {@link openReplayForChat} before and after its waits, so that a chat's older open leaves a newer choice alone.
   * @returns The study id; `undefined` while no replay is shown.
   * @example workspace.shownReplayStudyId() // => 'i1_r2' from the moment the learner opens a test replay
   */
  shownReplayStudyId(): StudyId | undefined {
    if (this.pendingNodeHistoryStudyId !== undefined)
      return this.pendingNodeHistoryStudyId
    return this.recordingActive
      ? this.selection.studyId
      : this.selectedNodeHistory?.header.studyId
  }

  /**
   * Supersedes every replay entry under way, of either family: a newer entry's ticket replaces theirs, and the cancellation their waits listen to aborts, so one waiting for the work window's focus ends at once (Cycle 0052 tasks 12 and 40). The one place that cancels them: called before the first wait of each new entry ({@link SavedReplays.open}, {@link openLearningReplay}, {@link openNodeHistoryFromHost}), by the learner's and the agent's Return, by {@link close}, and by a run that starts ({@link makeWayForRun}).
   * @returns The new ticket, which the caller holds as its entry when it is one, and compares with {@link replayEntryRequest} after each wait.
   * @example const entry = this.supersedeReplayEntries()
   */
  private supersedeReplayEntries(): number {
    this.replayEntryCancellation.abort(
      new Error('A newer replay entry, a Return, a Close or a run took over.'),
    )
    this.replayEntryCancellation = new AbortController()
    // An open that has not brought its values forward yet no longer does.
    this.openIntents.end()
    return ++this.replayEntryRequest
  }

  /** Forwards to {@link ReplayOpening.openNodeHistoryFromHost}, where this member's body moved (Cycle 0094 task 13). */
  openNodeHistoryFromHost(
    studyId: StudyId,
    revision?: number,
    profile?: NodeHistoryProfile,
  ): Promise<void> {
    return this.replayOpening.openNodeHistoryFromHost(
      studyId,
      revision,
      profile,
    )
  }

  /** Forwards to {@link ReplayOpening.enterSummaryCompositionForReplay}, where this member's body moved (Cycle 0094 task 13). */
  private enterSummaryCompositionForReplay(
    studyId: StudyId,
    entry: number,
    overtaken: AbortSignal,
  ): Promise<void> {
    return this.replayOpening.enterSummaryCompositionForReplay(
      studyId,
      entry,
      overtaken,
    )
  }

  /**
   * Leaves a summary composition that shows no replay after a failed test replay open: the reader opens again in the composition its selection asks for, so the Study pane comes back (DS-G); called by {@link openNodeHistoryFromHost} before it tells the failure.
   * A test replay that was shown before the failed open stays selected and keeps the composition: the last committed moment stays, never shown as the new one.
   * @returns Once the reader stands in a composition that matches its selection, or at once when nothing is to change.
   * @example await this.leaveEmptySummaryComposition()
   */
  private async leaveEmptySummaryComposition(): Promise<void> {
    if (!this.standsInEmptySummaryComposition()) return
    try {
      await this.open()
    } catch (error) {
      this.report('control', error)
    }
  }

  /**
   * Says whether the reader stands in a summary composition that shows no replay and nothing else arranges; the shared guard of {@link leaveEmptySummaryComposition} and {@link dropEmptySummaryCompositionUnmeasured}.
   * @returns `true` for an open reader in the summary composition with no recording, no held test replay, no Return and no presentation change under way.
   * @example if (!this.standsInEmptySummaryComposition()) return
   */
  private standsInEmptySummaryComposition(): boolean {
    return (
      this.opened &&
      !this.closing &&
      this.summaryComposition &&
      !this.recordingActive &&
      !this.testReplayHoldsComposition() &&
      // A Return or a presentation change under way arranges the reader itself (Cycle 0052 task 12).
      this.returningCurrent === undefined &&
      this.presentationTransition === undefined
    )
  }

  /** Forwards to {@link ReplayOpening.replayOpenDiagnosticIdentity}, where this member's body moved (Cycle 0094 task 13). */
  private replayOpenDiagnosticIdentity(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
  ): ReplayOpenDiagnosticIdentity {
    return this.replayOpening.replayOpenDiagnosticIdentity(studyId, profile)
  }

  /** Forwards to {@link ReplayOpening.openNodeHistory}, where this member's body moved (Cycle 0094 task 13). */
  private openNodeHistory(
    studyId: StudyId,
    revision: number,
    options?: { profile?: NodeHistoryProfile; countChoice?: boolean },
  ): Promise<
    { status: 'opened' | 'superseded' } | { status: 'failed'; error: unknown }
  > {
    return this.replayOpening.openNodeHistory(studyId, revision, options)
  }

  /**
   * Shows a failure of a test replay's open on the Study pane's line of its kind with the cause sanitized, as the notification beside it words it: the pane never shows the storage folder, the repository root or the home directory; called by {@link openNodeHistory} and {@link readNodeHistoryOpening}.
   * @param kind - The line the failure replaces.
   * @param error - The failure.
   * @param wording - Words the sanitized cause into the line; the cause alone when omitted.
   * @example this.reportTestReplayFailure('archive', error) // the line reads "… <storage>/…" instead of the learner's folder
   */
  private reportTestReplayFailure(
    kind: ReaderErrorKind,
    error: unknown,
    wording: (cause: string) => string = (cause) => cause,
  ): void {
    this.report(kind, wording(sanitizeCause(error, this.privateRoots())))
  }

  /** Forwards to {@link ReplayOpening.readNodeHistoryOpening}, where this member's body moved (Cycle 0094 task 13). */
  private readNodeHistoryOpening(
    studyId: StudyId,
    request: number,
    revision: number,
    profile?: NodeHistoryProfile,
  ): Promise<NodeHistoryOpening | undefined> {
    return this.replayOpening.readNodeHistoryOpening(
      studyId,
      request,
      revision,
      profile,
    )
  }

  /** Forwards to {@link ReplayOpening.markAgentRecordingOpen}, where this member's body moved (Cycle 0094 task 13). */
  markAgentRecordingOpen(studyId: StudyId): () => void {
    return this.replayOpening.markAgentRecordingOpen(studyId)
  }

  /**
   * Forwards to {@link ReplayOpening.loadPlayback}, where this member's body moved (Cycle 0094 task 13), and counts an explicit open in {@link explicitRecordingLoads} until its load ends, fails or is cancelled.
   * @param studyId - The study whose recording loads.
   * @param signal - Cancels the load when a newer control supersedes it.
   * @param restartsHiddenLoad - `true` for the read an entry's reveal restarted; it is no new open and is not counted.
   * @returns The loaded recording.
   * @example await this.loadPlayback(id, signal)
   */
  private async loadPlayback(
    studyId: StudyId,
    signal: AbortSignal,
    restartsHiddenLoad?: boolean,
  ): Promise<PlaybackData> {
    // Only an explicit open is counted; a restarted read belongs to the entry that revealed it.
    if (restartsHiddenLoad)
      return await this.replayOpening.loadPlayback(studyId, signal, true)
    this.explicitRecordingLoads += 1
    let counted = true
    const stopCounting = (): void => {
      if (!counted) return
      counted = false
      this.explicitRecordingLoads -= 1
    }
    // A cancelled open (Close of the Study, a newer control, a run's lease) stops counting at once, not when its pending read settles (Cycle 0162 ship review pass 2).
    signal.addEventListener('abort', stopCounting, { once: true })
    try {
      if (signal.aborted) stopCounting()
      return await this.replayOpening.loadPlayback(studyId, signal, false)
    } finally {
      signal.removeEventListener('abort', stopCounting)
      stopCounting()
    }
  }

  /** Whether the replay reader's panes exist, for {@link PlaybackController}'s reload and control guards and for {@link showSavedStudy} before it asks whether the editor area is hidden: open and not closing. @example this.replayReaderOpen */
  private get replayReaderOpen(): boolean {
    return this.opened && !this.closing
  }

  /** Forwards to {@link ReplayOpening.dropReplayViewport}, where this member's body moved (Cycle 0094 task 13). */
  private dropReplayViewport(): void {
    return this.replayOpening.dropReplayViewport()
  }

  /** Forwards to {@link ReplayOpening.ensureReplayViewport}, where this member's body moved (Cycle 0094 task 13). */
  private ensureReplayViewport(signal: AbortSignal): Promise<BrowserViewport> {
    return this.replayOpening.ensureReplayViewport(signal)
  }

  /** Forwards to {@link ReplayOpening.presentPlayback}, where this member's body moved (Cycle 0094 task 13). */
  private presentPlayback(
    bundle: PlaybackBundle,
    signal: AbortSignal,
  ): Promise<void> {
    return this.replayOpening.presentPlayback(bundle, signal)
  }

  /**
   * Writes one committed replay presentation to the playback timing journal in Output › Codebook (Cycle 0137, C1-E), when it changed the shown stop or answered a command.
   * Why it exists: a boundary crossing or a seek took 0.47–0.83 s natively (Cycle 0135, C1), and the journal says which presentation step holds the playhead. The film frames within one stop are left out, so the journal stays readable while a replay plays.
   * Called by {@link PlaybackController} through its `presented` dependency, after every commit.
   * @param timing - The controller's report of the committed presentation.
   * @example this.journalPresentation({ trigger: 'command', positionMs: 122990, stopChanged: true, totalMs: 610, frameMs: 9, presentMs: 598 }) // one playback.presentation-timing line
   */
  private journalPresentation(timing: PlaybackPresentationTiming): void {
    // Each record belongs to the commit right after its presentation, journaled or not.
    const steps = this.replayOpening.takePresentationTiming(
      this.playback?.bundle(),
    )
    // A film frame within one stop is neither a boundary nor a seek.
    if (timing.trigger === 'tick' && !timing.stopChanged) return
    this.diagnostics?.info?.(formatPresentationTiming(timing, steps))
  }

  /**
   * Waits for the replay frame a presentation change or repository navigation just requested, without holding its lock forever.
   *
   * A frame revealed while the replay panel is hidden may never paint, so each paint phase gets
   * {@link PRESENTATION_READY_TIMEOUT_MS}: the bound arms when a phase begins (counting one already in progress from its start),
   * clears when it ends and re-arms for the next one. Loading, native debugger retirement/startup and preference saves do not
   * count against it; {@link PRESENTATION_SETTLE_CEILING_MS} still ends a wait that never reaches painting. On expiry or abort
   * the pending frame is hidden only while this caller's playback revision is still current, so an expired older wait never
   * cancels a newer navigation's frame.
   *
   * @param signal - The presentation transition's or navigation's cancellation.
   * @throws The signal's reason when it aborted, otherwise a `PRESENTATION_UNAVAILABLE` {@link StudyError} after a bound.
   * @example
   * ```ts
   * this.playback!.reveal()
   * await this.settleOwnedPlayback(signal)
   * ```
   */
  private async settleOwnedPlayback(signal?: AbortSignal): Promise<void> {
    const playback = this.playback!,
      ownedRevision = playback.state().revision,
      paintExpired = new AbortController()
    let paintTimer: ReturnType<typeof setTimeout> | undefined
    const watchPaint = (): void => {
      clearTimeout(paintTimer)
      paintTimer = undefined
      const startedAt = this.replayPaint?.startedAt
      if (startedAt === undefined) return
      paintTimer = setTimeout(
        () => paintExpired.abort(),
        Math.max(
          0,
          startedAt + PRESENTATION_READY_TIMEOUT_MS - performance.now(),
        ),
      )
    }
    this.replayPaintWatchers.add(watchPaint)
    watchPaint()
    try {
      await playback.settle(
        signal
          ? AbortSignal.any([signal, paintExpired.signal])
          : paintExpired.signal,
        PRESENTATION_SETTLE_CEILING_MS,
      )
    } catch {
      // Only the owner of the pending frame retires it; its confirmed moment stays for the next reveal.
      if (playback.state().revision === ownedRevision) playback.hide()
      signal?.throwIfAborted()
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'The recorded replay frame did not finish presenting. Show the replay, then try again.',
      )
    } finally {
      clearTimeout(paintTimer)
      this.replayPaintWatchers.delete(watchPaint)
    }
  }

  /**
   * Makes the loading recording the reader's active one and notes the run that is current at that moment; called by {@link ReplayOpening.loadPlayback} once the recording's load starts.
   * @example this.markRecordingActive() // recordingActive is true; recordingRunId names the paused run beside which the learner opened the replay
   */
  markRecordingActive(): void {
    this.recordingActive = true
    this.recordingRunId = this.currentRecord()?.id
  }

  /**
   * Leaves the recording a closed reader still holds once a run that started after that recording became the reader's is current, admitted by the study library, neither stopped nor stopping, and leases an Application pane; called by {@link open} for an entry into a closed reader at its start and again right before it plans its composition, so a run admitted during the entry's waits yields it too.
   * The service admits a run while the reader is closed, because a closed reader shows nothing, and that run's Application lease leaves such a recording ({@link leaseApplicationViewport}); an entry that comes before the lease, as an agent's open of the closed reader during a slow preparation, presented the recording again into the run's Application group, and beside Cursor's Agent chat part its recorded source opened in front of that pane, then the run's own captured file too (Cycle 0162 N6, native takes of Cursor 3.33.23).
   * Only the runs whose lease would leave the recording yield it: a repository browser run and a Chrome extension run lease the Application pane; a Node script, test or server run leases none, and the recording stays as before.
   * A recording the learner opened beside the current run (an Open replay at the run's pause) stays: it became the reader's after that run started. So does a recording an explicit open is still loading ({@link explicitRecordingLoads}), whichever run started meanwhile.
   * @example this.yieldHiddenRecordingToNewerRun() // the reader opens on the run an agent started while it was closed, not on the replay it showed before
   */
  private yieldHiddenRecordingToNewerRun(): void {
    const current = this.currentRecord()
    // Only a recording that became the reader's before the current run started yields to that run, and only while the run is admitted and neither stopped nor being stopped: a stopping run acquires no Application any more, and neither does a run the study library has not admitted yet or refused (Cycle 0162 ship review pass 3).
    if (
      !this.recordingActive ||
      !current ||
      current.stopped ||
      current.stopping ||
      current.historyExcluded === 'awaiting-admission' ||
      current.historyExcluded === 'refused-at-admission' ||
      current.id === this.recordingRunId ||
      this.explicitRecordingLoads > 0
    )
      return
    // A run that leases no Application pane would leave nothing on its lease, so it leaves nothing here either.
    if (
      current.profile !== REPOSITORY_BROWSER_PROFILE &&
      current.profile !== CHROME_EXTENSION_PROFILE
    )
      return
    this.leavePlayback()
  }

  /**
   * Leaves historical presentation on explicit navigation without mutating the independently owned runtime.
   * Reader navigation and Close withdraw the summary; {@link action} retains it only while reloading the current recording.
   * @param preserveSummary - Keeps the current Summary document available for loading, error and retry messages during same-study Reload.
   * @example this.leavePlayback(true)
   */
  private leavePlayback(preserveSummary = false): void {
    // An explicit departure supersedes a same-study Reload that is still loading.
    const reloading = this.recordingReloadStudyId !== undefined
    if (!preserveSummary) this.recordingReloadStudyId = undefined
    this.nodeHistoryPlaybackController?.pause()
    this.repositoryRecordingOpen = undefined
    if (!this.recordingActive) {
      // The Reload's pending load is cancelled with the departure, so it never comes back over the reader's next choice (Cycle 0052 task 18).
      if (reloading && !preserveSummary) {
        this.playback?.leave()
        this.clearLearningSummary()
      }
      return
    }
    // The captured-source tabs it has now are closed once, when a test replay's slot first shows over them; tabs opened later are not (F466, F474).
    this.retiredBrowserReplayTabs = this.browserReplaySourceTabs(
      this.playback?.state().studyId ?? this.sourceView?.studyId,
      this.sourceView?.uri.toString(),
    )
    // A departure releases the recorded viewport and withdraws the Learning summary before the controller leaves: the controller's clear then reaches no open viewport, so the Application pane never paints "Loading recorded position…" (Cycle 0052 task 38), and its leave publishes into no replay summary, which would redraw a departing state (task 43). Only a same-study Reload keeps the clear, which reads true there, and the reader's current Summary with its reading context.
    if (!preserveSummary) {
      this.dropReplayViewport()
      this.clearLearningSummary()
    }
    this.playback?.leave()
    this.dropReplayViewport()
    this.recordingActive = false
    this.playbackPending = undefined
    this.playbackPresentingReady = false
    this.replayApplicationCovered = false
    this.replayUninspectedSnapshot = undefined
    this.lastApplicationKey = undefined
    this.lastSelectionKey = undefined
  }

  /**
   * Retires the selected Node journal with its playback and historical debugger context when the learner leaves it for a browser history or the current run.
   * A replay shown in the summary composition withdraws its Learning summary first, before anything publishes (Cycle 0052 task 2). Ends the recorded-source slot ({@link retireNodeSourceSlot}); the learner's own tabs, a pinned or edited slot tab among them, stay.
   * A caller rechecks its own request afterwards, because the native tab close can let the reader change.
   * @param keepSlotTabsForHiddenArea - `true` when a saved study is chosen while the editor area is hidden: the slot's tabs stay open until the area is back ({@link retireNodeSourceSlot}).
   * @example
   * ```ts
   * await this.retireNodeHistorySelection()
   * ```
   */
  private async retireNodeHistorySelection(
    keepSlotTabsForHiddenArea = false,
    preserveSummaryDocument = false,
  ): Promise<void> {
    // A test replay shown in the summary composition withdraws its summary before anything publishes, as a browser replay's departure does (Cycle 0052 task 2, N51-V2), unless a confirmed non-browser deletion keeps the live Learning summary document intact across a neighbour transition.
    if (
      !preserveSummaryDocument &&
      this.selectedNodeHistory &&
      this.summaryComposition &&
      !this.recordingActive
    )
      this.clearLearningSummary()
    this.lastApplicationKey = undefined
    // A test replay that ends (Return to Live, an open that did not finish) ends the record of the browser replay's tabs it was to close; a record taken before any test replay was selected stays for the first one (F482).
    if (this.selectedNodeHistory) this.retiredBrowserReplayTabs = undefined
    this.selectedNodeHistoryRequest++
    this.nodeHistoryPlaybackController?.dispose()
    this.nodeHistoryPlaybackController = undefined
    this.selectedNodeHistory = undefined
    this.selectedServerReplay = undefined
    this.selectedExtensionReplay = undefined
    this.extensionFrames = undefined
    this.extensionShownFrame = undefined
    this.extensionNativeShown = undefined
    this.nodeHistoryOpenToken = undefined
    this.selectedNodeHistoryLearningDecision = undefined
    this.selectedNodeHistoryLearningMaterial = undefined
    this.selectedNodeHistoryFigures = undefined
    // The retired replay's output index goes with it, so its entries leave the extension host's memory.
    this.selectedNodeHistoryOutputIndex = undefined
    this.selectedNodeHistoryShown = undefined
    this.nodeHistoryPositions = undefined
    this.nodeOutputReadings.clear()
    this.selectedNodeHistorySequence = undefined
    this.nodeSurfacesSequence = undefined
    this.requestedNodeHistorySequence = undefined
    this.nodeHistoryLeftFor = undefined
    this.selectedNodeHistoryStepId = undefined
    this.selectedNodeHistoryDebugAvailable = false
    this.selectedNodeHistoryValuesUninspected = false
    this.replayDebuggers.current?.invalidate()
    // The retired replay's reader-position and learning-material rows belong to it and go with it (F178).
    const removedRows = [
      this.errors.delete('history-position'),
      this.errors.delete('history-learning'),
    ].some(Boolean)
    await this.retireNodeSourceSlot(keepSlotTabsForHiddenArea)
    if (removedRows) this.publish()
  }

  /**
   * Ends the test replay's recorded-source slot: its failure row goes, its stopped line and label are cleared, every slot tab Codebook may close is closed (whether or not a slot object exists: a tab an editor restart restored has none), and the documents of the slot tabs that stay (a pinned one) read the placeholder again; called by {@link retireNodeHistorySelection} and by {@link closePanes}.
   * With the editor area hidden, the slot's tabs are kept instead and recorded in {@link nodeSourceSlotTabsAwaitingArea}, because closing the tab a group shows would bring the area back; {@link closeSlotTabsAwaitingArea} closes them when the wait ends (Cycle 0052 task 15).
   * The Study pane is published when the failure row was removed, so a Retry for a replay that is gone does not stay (F168, F192).
   * @param keepSlotTabsForHiddenArea - `true` to keep and record the slot's tabs while the editor area is hidden; `false` closes them now, with any tabs an earlier wait recorded.
   * @example await this.retireNodeSourceSlot()
   */
  private async retireNodeSourceSlot(
    keepSlotTabsForHiddenArea = false,
  ): Promise<void> {
    const slot = this.nodeSourceSlot
    this.nodeSourceSlotRetirements++
    // The retired replay's wait for the native views ends with it.
    this.nodeReplayMoments.nodeLeaveSettle?.cancel()
    // A close failure that no commit answered belongs to the retired replay and is never told at another one (F365).
    this.nodeSourceSlotCloseFailure = undefined
    this.nodeSourceSlot = undefined
    this.nodeSourceSlotHeld = undefined
    // A slot that could not open belonged to the retired replay: its row and Retry go with it.
    const removedRow = this.errors.delete('history-source')
    this.clearNodeSourceSlotDecorations()
    try {
      // A saved study chosen with the editor area hidden keeps the slot's tabs, which read the placeholder below, until the area is back: closing the tab a group shows would bring the area back (Cycle 0052 task 15).
      if (keepSlotTabsForHiddenArea)
        // A later choice made while the area is still hidden keeps the earlier wait's tabs waiting too.
        this.nodeSourceSlotTabsAwaitingArea = new Map([
          ...(this.nodeSourceSlotTabsAwaitingArea ?? []),
          ...vscode.window.tabGroups.all
            .flatMap((group) => group.tabs)
            .flatMap((tab): [vscode.Tab, string][] =>
              tab.input instanceof vscode.TabInputText &&
              isNodeSourceSlotPath(tab.input.uri.path) &&
              this.ownsCapturedSourceTab(tab)
                ? [[tab, tab.input.uri.toString()]]
                : [],
            ),
        ])
      else {
        // The retired replay's recorded-source slot goes with it, with any slot tab a rename still opening or one that failed left; tabs that waited for the area go too.
        this.nodeSourceSlotTabsAwaitingArea = undefined
        await this.nodeReplayMoments.closeNodeSourceSlotTabs()
      }
    } catch (error) {
      this.reportSlotCloseFailure(error)
    }
    // A slot tab that stays open (pinned) no longer holds the last stop's bytes: the document asks the provider again.
    const remaining = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .flatMap((tab) =>
        this.ownsCapturedSourceTab(tab) &&
        tab.input instanceof vscode.TabInputText &&
        isNodeSourceSlotPath(tab.input.uri.path)
          ? [tab.input.uri]
          : [],
      )
    for (const uri of slot ? [slot.uri, ...remaining] : remaining)
      this.sourceChanges.fire(uri)
    if (removedRow) this.publish()
  }

  /**
   * Clears the stopped line and its label from every open recorded-source slot editor of this workspace; called by {@link retireNodeSourceSlot}.
   * @example this.clearNodeSourceSlotDecorations()
   */
  private clearNodeSourceSlotDecorations(): void {
    if (!this.highlight || !this.sourceIdentity) return
    for (const editor of vscode.window.visibleTextEditors) {
      const { uri } = editor.document
      if (
        uri.scheme !== STUDY_SOURCE_SCHEME ||
        uri.authority !== this.library?.workspaceKey ||
        !isNodeSourceSlotPath(uri.path)
      )
        continue
      editor.setDecorations(this.highlight, [])
      editor.setDecorations(this.sourceIdentity, [])
    }
  }

  /**
   * Resolves the exact Wiki observation for {@link message} while the same history choice and reader lifetime remain selected.
   * @returns The admitted historical ID, or undefined for newer choices, closure or current-run following.
   * @example this.selectedRepositoryObservationId() // 'snapshot:2' during the same Wiki history visit
   */
  private selectedRepositoryObservationId(): string | undefined {
    const historical = this.repositoryObservation
    if (!historical || !this.retainsRepositoryObservation(historical))
      return undefined
    return historical.observationId
  }

  /** Validates the admitted history receipt for {@link selectedRepositoryObservationId}; newer choices or current-run following revoke its exact point. @example this.retainsRepositoryObservation(historical) // true during the same visit */
  private retainsRepositoryObservation(
    historical: NonNullable<StudyWorkspace['repositoryObservation']>,
  ): boolean {
    return (
      historical.lifetime === this.lifetime &&
      historical.selectionRevision === this.readerSelectionRevision &&
      historical.studyId === this.selection.studyId &&
      !this.selection.follow
    )
  }

  /** Selects retained definition bytes for every reader surface without borrowing a different history during replay loading. @example this.selectedStudy()?.profile */
  private selectedStudy(forSource = false): RetainedStudy | undefined {
    let archive =
      this.selectedArchive?.id === this.selection.studyId
        ? this.selectedArchive
        : undefined
    // Exact Wiki evidence uses the validated saved bytes; ordinary current/history projection retains active-archive priority.
    if (
      !this.selectedRepositoryObservationId() &&
      this.selection.studyId === this.activeArchive?.id
    )
      archive = this.activeArchive
    if (!this.recordingActive) return archive
    const state = this.playback?.state()
    const bundle =
      forSource || this.playbackPresentingReady || state?.cleared
        ? (this.playbackPending ?? this.playback?.bundle())
        : this.playback?.bundle()
    return bundle?.context ? { ...bundle.context.study, captures: [] } : archive
  }

  /** Reloads the shared learner ledger on explicit entry/focus so Wiki decisions immediately carry into Study without runtime polling. @example await this.refreshProgress() */
  private async refreshProgress(): Promise<void> {
    const lifetime = this.lifetime
    try {
      const progress = await this.library!.readProgress()
      this.assertLifetime(lifetime)
      this.progress = progress
      this.repositoryOrigin = progress.repositoryReturn
      // A ledger that can be read again has not written the understanding choice that waits: its line, and Retry with it, stay until it is written.
      if (!this.pendingDecision) this.errors.delete('progress')
    } catch (error) {
      if (!this.closing && !this.disposed && lifetime === this.lifetime)
        this.report('progress', error)
    }
  }

  /** Verifies all selected citations on navigation/change, sharing bounded source acquisition instead of scanning on every render tick. @example await this.refreshCitations(true) */
  private async refreshCitations(force = false): Promise<void> {
    const study = this.selectedStudy(true),
      descriptor = study !== undefined ? study.descriptor : undefined
    const key = descriptor?.citationContext.hash
    if (!force && this.citationKey === key) return
    this.citationKey = key
    this.citationSources = undefined
    const revision = ++this.citationRevision
    for (const watcher of this.citationWatchers.splice(0)) watcher.dispose()
    if (!descriptor || !this.repositorySources) return
    for (const path of new Set(
      descriptor.anchors.map((anchor) => anchor.path),
    )) {
      const target = join(this.repositorySources.workspace, path)
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(dirname(target), '*'),
      )
      const changed = (uri: vscode.Uri): void => {
        if (uri.fsPath === target) this.scheduleCitationRefresh()
      }
      this.citationWatchers.push(
        watcher,
        watcher.onDidChange(changed),
        watcher.onDidCreate(changed),
        watcher.onDidDelete(changed),
      )
    }
    const states = await this.repositorySources.inspect(descriptor.sources)
    // An old disk read cannot certify another article or erase a newer unsaved edit notification.
    if (
      revision !== this.citationRevision ||
      this.disposed ||
      key !== this.citationKey
    )
      return
    this.citationSources = states.map((state) => {
      const document = vscode.workspace.textDocuments.find(
        (document) =>
          document.isDirty &&
          document.uri.fsPath ===
            join(this.repositorySources!.workspace, state.path),
      )
      if (!document || state.status !== 'current') return state
      const text = document.getText()
      return {
        ...state,
        status: 'changed',
        currentHash:
          Buffer.byteLength(text) <= REPOSITORY_SOURCE_LIMIT_BYTES
            ? sha256(text)
            : undefined,
        reason: 'The current editor has unsaved changes.',
      }
    })
  }

  /** Invalidates current-source claims immediately while coalescing filesystem/editor changes for the selected citation set. @example this.scheduleCitationRefresh() */
  private scheduleCitationRefresh(): void {
    this.citationRevision++
    this.citationSources = undefined
    this.publish()
    clearTimeout(this.citationRefreshTimer)
    this.citationRefreshTimer = setTimeout(() => {
      void this.refreshCitations(true)
        .then(() => this.publish())
        .catch((error) => this.report('citations', error))
    }, REPOSITORY_READER_DEBOUNCE_MS)
  }

  /**
   * Stores where a browser recording stands as the recording watched last, and a place the learner went to beside its study too. The place Codebook opened it at itself goes without the hash of its context, so that a later open tells it from one the learner went to ({@link ReplayOpening.loadPlayback}); every version reads both.
   * Called by the playback controller's saves.
   * @param workspaceKey - The workspace the preference belongs to.
   * @param bundle - The shown moment.
   * @param isOwnOpening - Whether the learner has not moved the recording since it opened.
   * @example await this.savePlaybackPlace(key, bundle, false)
   */
  private savePlaybackPlace(
    workspaceKey: WorkspaceKey,
    { studyId, contextHash, projection }: PlaybackBundle,
    isOwnOpening: boolean,
  ): Promise<void> {
    return this.recordings!.savePreference(
      {
        version: 1,
        workspaceKey,
        studyId,
        ...(isOwnOpening ? {} : { contextHash }),
        positionMs: projection.positionMs,
      },
      !isOwnOpening,
    )
  }

  /**
   * Gives the figures of the replay the panes show: those of the browser recording, else those of the selected history. Read by {@link ReaderControls.handlers} and {@link StudyMessages.message} and by the `show-explanation` action.
   * @param bundle - The recording's moment that the message shows, which can still be on its way to the controller: its explanation is held back from its first message on.
   * @example this.shownReplayFigures()?.length // => 3
   */
  private shownReplayFigures(
    bundle = this.playback?.bundle(),
  ): readonly SavedFigure[] | undefined {
    return this.browserReplayShown()
      ? bundle?.figures
      : this.selectedNodeHistory && this.selectedNodeHistoryFigures
  }

  /**
   * Projects a selected test replay's three views for the Study message: the Application pane's recorded output, the Study section's lines and the learning material for the one summary renderer; called by {@link StudyMessages.message}, so the message's own projection gains no branch (EN14).
   * The output is read once per opened history ({@link indexNodeTestOutput}); the Application view's generation changes only when the shown moment does, so its document is updated once per change.
   * @param history - The selected test replay, all its entries; absent when none is selected.
   * @param selected - The selected event.
   * @returns The three views, or none without a selected test replay.
   * @example this.nodeHistoryViews(history, event).nodeHistorySection?.position // => 'Stop 1 of 2 · 0.42 s'
   */
  private nodeHistoryViews(
    history: NodeTestHistoryIndex | undefined,
    selected: NodeTestHistoryIndex['entries'][number] | undefined,
  ): Pick<
    StudyViewMessage,
    | 'nodeHistoryApplication'
    | 'nodeHistorySection'
    | 'nodeHistoryLearningSummary'
    | 'replayFigures'
  > {
    if (!history) return {}
    const serverReplay = this.selectedServerReplay
    if (serverReplay?.history === history)
      return this.serverReplayViews(serverReplay, selected)
    const extensionReplay = this.selectedExtensionReplay
    if (extensionReplay?.history === history)
      return this.extensionReplayViews(extensionReplay, selected)
    const leavingPosition = this.leavingNodeHistoryPosition(history)
    // The recorded texts the surfaces print come without terminal and bidirectional controls (F131).
    const shown = this.shownNodeHistory(history)
    // A stop verifies against the recorded source path, which the shown history may have stripped (F287).
    const selectedAsRecorded = selected
    const position =
      selected && this.nodeHistoryEventPosition(history, selected.sequence)
    selected = position === undefined ? undefined : shown.entries[position]
    const pendingEvent =
      leavingPosition === undefined ? undefined : shown.entries[leavingPosition]
    history = shown
    if (this.selectedNodeHistoryOutputIndex?.history !== history)
      this.selectedNodeHistoryOutputIndex = {
        history,
        index: indexNodeTestOutput(history.entries),
      }
    // Only a test replay that is opening reads as loading, by its own marker: a background render's loading state, which may end in the middle of the open, never does.
    // The marker belongs to the replay being opened: while another replay is read, the one still shown keeps its output, scroll position and selection, and its name never stands under the loading line (F143, F150).
    const opening =
      this.pendingNodeHistory !== undefined &&
      this.pendingNodeHistoryStudyId === history.header.studyId
    const key = JSON.stringify([
      history.header.studyId,
      history.entries.length,
      history.status,
      selected?.sequence,
      opening,
      pendingEvent !== undefined,
    ])
    // The view is projected once per shown moment: every refresh publishes, and assembling the output again each time would cost its whole tail (F111).
    if (this.nodeHistoryApplicationMemo?.key !== key) {
      const generation = ++this.nodeHistoryApplicationGeneration
      this.nodeHistoryApplicationMemo = {
        key,
        generation,
        view: projectNodeTestApplication(
          history,
          this.selectedNodeHistoryOutputIndex.index,
          selected,
          generation,
          opening,
          pendingEvent !== undefined,
        ),
      }
    }
    const learning = projectNodeLearningSummary(
      this.selectedNodeHistoryLearningMaterial,
      history,
    )
    // The section and the figures stand at the event a move is going to, as the transport does, so a second press of Next is not lost.
    const standsAt = pendingEvent ?? selected
    const figuresView = projectTestReplayFigures(
      this.selectedNodeHistoryFigures,
      history.entries,
      standsAt,
      pendingEvent !== undefined,
    )
    return {
      nodeHistoryApplication: this.nodeHistoryApplicationMemo.view,
      nodeHistorySection: projectNodeTestSection({
        history,
        ...(standsAt
          ? { selected: standsAt, pending: pendingEvent !== undefined }
          : {}),
        selectedStopVerified:
          selectedAsRecorded?.type === 'stop' &&
          nodeStopSourceMatches(selectedAsRecorded),
        ...this.replaySectionContext(history, learning),
      }),
      ...(learning ? { nodeHistoryLearningSummary: learning } : {}),
      ...figuresView,
    }
  }

  /**
   * Projects a selected server replay's three views for the Study message; called by {@link nodeHistoryViews} for a history that is a server replay's test-shaped view, which hands the projection to {@link projectServerReplayViews} with this workspace's state.
   * @param replay - The selected server replay.
   * @param selected - The selected event in the replay's test-shaped history.
   * @returns The Application view, the Study section and the learning material for the one summary renderer.
   * @example this.serverReplayViews(replay, event).nodeHistorySection?.position // => 'Stop 1 · 0.42 s'
   */
  private serverReplayViews(
    replay: ServerReplayPresentation,
    selected: NodeTestHistoryIndex['entries'][number] | undefined,
  ): Pick<
    StudyViewMessage,
    | 'nodeHistoryApplication'
    | 'nodeHistorySection'
    | 'nodeHistoryLearningSummary'
    | 'replayFigures'
  > {
    const { views, memo } = projectServerReplayViews({
      replay,
      selected,
      leavingPosition: this.leavingNodeHistoryPosition(replay.history),
      opening:
        this.pendingNodeHistory !== undefined &&
        this.pendingNodeHistoryStudyId === replay.shownModel.studyId,
      memo: this.nodeHistoryApplicationMemo,
      nextGeneration: () => ++this.nodeHistoryApplicationGeneration,
      learningMaterial: this.selectedNodeHistoryLearningMaterial,
      figures: this.selectedNodeHistoryFigures,
      sectionContext: (learning) =>
        this.replaySectionContext(replay.history, learning),
    })
    this.nodeHistoryApplicationMemo = memo
    return views
  }

  /**
   * Projects a selected Extension replay's views for the Study message; called by {@link nodeHistoryViews} for a history that is an Extension replay's test-shaped view, which hands the projection to {@link projectExtensionReplayViews} with this workspace's state.
   * @param replay - The selected Extension replay.
   * @param selected - The selected event in the replay's test-shaped history.
   * @returns The Application view (the recorded frame) and the Study section.
   * @example this.extensionReplayViews(replay, event).nodeHistorySection?.position // => 'Page stop 1 · 0.42 s'
   */
  private extensionReplayViews(
    replay: ExtensionReplayPresentation,
    selected: NodeTestHistoryIndex['entries'][number] | undefined,
  ): Pick<
    StudyViewMessage,
    | 'nodeHistoryApplication'
    | 'nodeHistorySection'
    | 'nodeHistoryLearningSummary'
    | 'replayFigures'
  > {
    const { views, memo } = projectExtensionReplayViews({
      replay,
      selected,
      leavingPosition: this.leavingNodeHistoryPosition(replay.history),
      opening:
        this.pendingNodeHistory !== undefined &&
        this.pendingNodeHistoryStudyId === replay.model.studyId,
      shownFrame: this.extensionShownFrame,
      memo: this.nodeHistoryApplicationMemo,
      nextGeneration: () => ++this.nodeHistoryApplicationGeneration,
      applicationClosed: !this.app,
      timeline: this.nodeHistoryTimelineMarks(replay.history).timeline,
      learningMaterial: this.selectedNodeHistoryLearningMaterial,
      figures: this.selectedNodeHistoryFigures,
      chosenStepId: this.selectedNodeHistoryStepId,
    })
    this.nodeHistoryApplicationMemo = memo
    return views
  }

  /**
   * Carries out the learner's press of one step's I understand this step check; called by {@link PaneMessages.control} for the `step-understanding` message of either replay family.
   * A message of an older revision writes nothing and says so on its step's state line; a message for another study or a step the shown material lacks is refused with its reason. Success, failure and the progress line reach the pane through the next Study message.
   * @param message - The validated message.
   * @throws When the replay is loading, is not the one named, has no such step, cannot read its decisions, or the step cannot be selected.
   * @example await this.receiveStepUnderstanding({ type: 'step-understanding', revision, studyId, stepId: 'a', understood: true })
   */
  private async receiveStepUnderstanding(
    message: PaneMessageOf<'step-understanding'>,
  ): Promise<void> {
    try {
      await this.handleStepUnderstanding(message)
    } finally {
      // The pane marks the check disabled while its press is out; an answer that equals the last message would be deduped and leave it disabled, so the next publish always goes out.
      if (!this.closing) {
        this.lastPublished = undefined
        this.publish()
      }
    }
  }

  /**
   * Does the work of {@link receiveStepUnderstanding}: refuses a stale press on its step, or saves the press and retires the refusals that were shown before it.
   * @param message - The validated message.
   * @throws As {@link receiveStepUnderstanding} says.
   * @example await this.handleStepUnderstanding(message)
   */
  private async handleStepUnderstanding(
    message: PaneMessageOf<'step-understanding'>,
  ): Promise<void> {
    const current = this.message()
    const shown = this.shownForStepPress(current.nodeHistoryLearningSummary)
    // A material save does not change the revision, so a press of a step that changed since the page drew it is stale too.
    if (
      message.revision !== this.revision ||
      stepChangedSince(message, shown)
    ) {
      this.refuseStalePress(message, shown)
      return
    }
    if (current.loading)
      throw new Error('Wait for the replay to finish loading.')
    // The refusal lines that exist now are the only ones this press can answer; one raised while the save runs is newer.
    const lifetime = this.lifetime
    const earlier = {
      replay: this.errors.get('replay-control'),
      node: this.errors.get('node-history-control'),
    }
    await this.stepUnderstanding.save(message, shown, new Date())
    this.savedReplays.noteUnderstanding()
    // A close or a reopen while the save ran: the press answers nothing of what is shown now.
    if (this.closing || this.lifetime !== lifetime) return
    this.retireShownRefusals(earlier)
  }

  /**
   * Names the shown replay's steps for a step-check press; called by {@link handleStepUnderstanding}.
   * @param nodeLearningSummary - The Study message's Node-family learning projection, so a press counts the steps that message offers a check for.
   * @returns The shown replay's steps, or `undefined` when none is shown.
   * @example const shown = this.shownForStepPress(current.nodeHistoryLearningSummary)
   */
  private shownForStepPress(
    nodeLearningSummary: StudyViewMessage['nodeHistoryLearningSummary'],
  ): ShownReplaySteps | undefined {
    const browserReplay = this.browserReplayShown()
    const bundle = browserReplay ? this.playback?.bundle() : undefined
    return this.shownReplaySteps(
      browserReplay,
      bundle?.studyId,
      projectLearningSummary(bundle?.context?.study, bundle?.context?.phases),
      nodeLearningSummary,
    )
  }

  /**
   * Answers a press of an older revision: writes the refusal on the pressed step's line when the shown replay has that step, else throws; called by {@link handleStepUnderstanding}.
   * @param message - The press.
   * @param shown - The replay shown now.
   * @throws When the press names no step of the shown replay or the refusal could not be recorded.
   * @example this.refuseStalePress(message, shown)
   */
  private refuseStalePress(
    message: { studyId: StudyId; stepId: LearningStepId },
    shown: ShownReplaySteps | undefined,
  ): void {
    const stale =
      'The displayed study changed. Inspect the current view before acting.'
    const named =
      shown?.studyId === message.studyId &&
      shown.steps.some((step) => step.stepId === message.stepId)
    if (
      named &&
      this.stepUnderstanding.refuse(message.studyId, message.stepId, stale)
    )
      return
    throw new Error(stale)
  }

  /**
   * Retires the refusal lines that were shown before a press, publishing once if any went; called by {@link handleStepUnderstanding} after the save.
   * @param earlier - The replay and Node-history refusal texts shown before the press.
   * @example this.retireShownRefusals({ replay: undefined, node: 'text' })
   */
  private retireShownRefusals(earlier: {
    replay: string | undefined
    node: string | undefined
  }): void {
    let retired = false
    for (const [kind, text] of [
      ['replay-control', earlier.replay],
      ['node-history-control', earlier.node],
    ] as const) {
      // Only the very refusal that was shown before the press is retired.
      if (text !== undefined && this.errors.get(kind) === text)
        retired = this.errors.delete(kind) || retired
    }
    if (retired) this.publish()
  }

  /**
   * Names the replay whose steps the per-step checks belong to and the steps themselves, for the Study message; called by {@link StudyMessages.message}.
   * A replay offers its checks for the steps that have a recorded position: a browser replay by its projected summary, a Node-family replay by the projection its Study message shows (a step with no reference, or whose event the history lacks, has none and is not counted). All saved steps stay in `steps`, so their decisions are still hashed and kept.
   * @param browserReplay - Whether a browser recording is shown.
   * @param studyId - The browser replay's study id (the loaded recording's); unused for a Node-family replay.
   * @param learningSummary - The browser replay's projected learning summary.
   * @param nodeLearningSummary - The Node-family replay's learning projection from {@link nodeHistoryViews}, the one the Study message shows; its positions are the selectable steps.
   * @returns The shown replay's steps, or `undefined` when no replay with saved steps is shown.
   * @example this.shownReplaySteps(false, undefined, undefined, summary)?.selectable // => ['stop-1'] for a test replay whose second step has no recorded position
   */
  private shownReplaySteps(
    browserReplay: boolean,
    studyId: StudyId | undefined,
    learningSummary: ReturnType<typeof projectLearningSummary>,
    nodeLearningSummary: StudyViewMessage['nodeHistoryLearningSummary'],
  ): ShownReplaySteps | undefined {
    if (browserReplay) {
      if (studyId === undefined || !learningSummary) return undefined
      return {
        studyId,
        store: this.library,
        steps: hashSteps(learningSummary.content.steps),
        selectable: learningSummary.positions.map((value) => value.stepId),
      }
    }
    const history = this.selectedNodeHistory
    const material = this.selectedNodeHistoryLearningMaterial
    if (!history || !material) return undefined
    const historyStudyId = history.header.studyId
    return {
      studyId: historyStudyId,
      store: this.nodeHistoryStoreOf(historyStudyId),
      steps: hashSteps(material.content.steps),
      selectable: (nodeLearningSummary?.positions ?? []).map(
        (position) => position.stepId,
      ),
    }
  }

  /**
   * Finds the store that holds a history by its profile, so a server replay's decision and reader position are written to the server store; an id no folder holds resolves to no store, never to the test store. A reader without a repository has only the test store.
   * @param studyId - The history's study id.
   * @returns The store, or `undefined` once the reader has none or no history has this id.
   * @example this.nodeHistoryStoreOf(studyId)?.saveReaderPosition(studyId, 3)
   */
  private nodeHistoryStoreOf(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
  ):
    | NodeHistoryStore<NodeTestHistoryTypes>
    | NodeHistoryStore<NodeServerHistoryTypes>
    | NodeHistoryStore<ExtensionHistoryTypes>
    | NodeHistoryStore<NodeScriptHistoryTypes>
    | NodeHistoryStore<RustTestHistoryTypes>
    | NodeHistoryStore<RustBinHistoryTypes>
    | NodeHistoryStore<SwiftTestHistoryTypes>
    | NodeHistoryStore<BashScriptHistoryTypes>
    | NodeHistoryStore<PhpTestHistoryTypes>
    | undefined {
    // An unresolved id answers that no history has it; it is not read from the test store.
    if (!this.nodeHistoryRepository) return this.nodeHistoryStore
    const explicitProfile =
      profile ??
      (this.selectedNodeHistory?.header.studyId === studyId
        ? this.selectedNodeHistoryProfile()
        : undefined)
    if (explicitProfile)
      return this.nodeHistoryRepository.storeFor(explicitProfile).store
    return this.nodeHistoryRepository.resolve(studyId)?.store
  }

  /**
   * Tells which replay is shown, so refusals name it in its own words.
   * @returns `extension` for an Extension replay; for a server-shaped replay its own kind (`server`, `script` or `rust-test`); `test` otherwise.
   * @example this.replayKind() // => 'server'
   */
  private replayKind(): ReplayKind {
    if (this.selectedExtensionReplay) return 'extension'
    if (this.selectedServerReplay)
      return nodeRunReplayTraits(this.selectedServerReplay.model).kind
    return 'test'
  }

  /**
   * Words a catalogued refusal for the replay that is shown: a server replay is never called a test replay, in the sentences that reach the transport's status line.
   * @param key - Which refusal.
   * @returns The sentence in the shown replay's words.
   * @example this.replayRefusal('selectBeforePaging') // => 'Select the matching server replay before paging.' for a server replay
   */
  private replayRefusal(key: ReplayRefusalKey): string {
    return replayRefusal(key, this.replayKind())
  }

  /**
   * Gives the text a recorded-source slot holds at a moment that has no recorded stop, in the words of the replay that is shown: a server replay names its server journal, a test replay its test journal.
   * @returns The placeholder document.
   * @example this.recordedSourcePlaceholder() // => '// Recorded source · Not recorded at this moment\n// The server journal holds no source state for this moment.\n' for a server replay
   */
  private recordedSourcePlaceholder(): string {
    if (this.selectedExtensionReplay)
      return NODE_RECORDED_SOURCE_TEXT.extensionPlaceholder
    if (this.selectedServerReplay)
      return nodeRunReplayTraits(this.selectedServerReplay.model).placeholder
    return NODE_RECORDED_SOURCE_TEXT.placeholder
  }

  /**
   * Names the language of the recorded source of the replay that is shown, for a document whose language the editor cannot tell itself; called by {@link NodeReplayMoments.openNodeSourceSlot} and {@link NodeReplayMoments.focusNodeSourceSlot} for {@link NodeReplayMoments.openNodeSourceSlotDocument}.
   * @returns The editor's language id, or `undefined` for a replay whose files name their language by their extension.
   * @example this.recordedSourceLanguage() // => 'shellscript' for a Bash script replay
   */
  private recordedSourceLanguage(): 'shellscript' | undefined {
    return (
      this.selectedServerReplay &&
      nodeRunReplayTraits(this.selectedServerReplay.model).sourceLanguage
    )
  }

  /**
   * Gives the server words of a stop's debugger thread (its hit, and whether the stop was hit again), so the Call Stack names a server stop and never a test stop; nothing for a stop of a test replay.
   * @param stop - The stop the debugger presents, as the selected history holds it.
   * @returns The `server` field of the thread message, or nothing.
   * @example this.serverStopThread(stop) // => { server: { hit: 2, repeated: true } }
   */
  private serverStopThread(
    stop: NodeTestHistoryStop,
  ):
    | Partial<
        Record<
          ReturnType<typeof nodeRunReplayTraits>['thread'],
          { hit: number; repeated: boolean }
        >
      >
    | undefined {
    const model = this.selectedServerReplay?.model
    const position = model?.indexBySequence.get(stop.sequence)
    const event = position === undefined ? undefined : model?.events[position]
    if (!model || event?.type !== 'stop') return undefined
    const hits = {
      hit: event.hit,
      repeated: model.repeatedStops.has(event.declaredStopIndex),
    }
    // A script or Rust test stop names itself as one in the debugger's Call Stack.
    return { [nodeRunReplayTraits(model).thread]: hits }
  }

  /**
   * Gives the replay a navigation message moves, after the checks every move shares: no browser recording is shown, and the message names the selected replay.
   * @param studyId - The study id the message names.
   * @returns The selected replay's history.
   * @throws When a browser recording is shown or another replay is selected, in the shown replay's words.
   * @example const history = this.replayForMove(message.studyId)
   */
  private replayForMove(studyId: StudyId): NodeTestHistoryIndex {
    if (this.recordingActive)
      throw new Error(this.replayRefusal('closeBrowserBeforeNavigating'))
    const history = this.selectedNodeHistory
    if (!history || history.header.studyId !== studyId)
      throw new Error(this.replayRefusal('selectSavedBeforeNavigating'))
    return history
  }

  /**
   * Gives what a replay's Study section reads beside the selected event, the same for both profiles: the learning material, the step the learner chose, whether the Application pane is closed and the slider's marks; called by {@link nodeHistoryViews} and {@link serverReplayViews}.
   * @param history - The selected replay's history.
   * @param learning - Its projected learning material, if any.
   * @returns The section input's shared fields.
   * @example this.replaySectionContext(history, undefined).applicationClosed // => false while the pane is open
   */
  private replaySectionContext(
    history: NodeTestHistoryIndex,
    learning: NodeLearningSummaryProjection | undefined,
  ): Pick<
    NodeTestSectionInput,
    'learning' | 'chosenStepId' | 'applicationClosed' | 'marks'
  > {
    return {
      ...(learning ? { learning } : {}),
      ...(this.selectedNodeHistoryStepId
        ? { chosenStepId: this.selectedNodeHistoryStepId }
        : {}),
      applicationClosed: !this.app,
      marks: this.nodeHistoryTimelineMarks(history),
    }
  }

  /**
   * Gives the Study message's server fields: the replay's profile, which switches the pane's words, and the words of each event on the page the event list shows; none for a test replay.
   * @returns `nodeReplayProfile` and `nodeServerEvents`, or nothing without a selected server replay.
   * @example this.serverReplayMessage().nodeServerEvents?.[0]?.heading // => 'Request · 0.00 s'
   */
  private serverReplayMessage(): Pick<
    StudyViewMessage,
    'nodeReplayProfile' | 'nodeServerEvents'
  > {
    const replay = this.selectedServerReplay
    if (!replay || this.selectedNodeHistory !== replay.history) return {}
    const first = this.selectedNodeHistoryPage * NODE_HISTORY_READER_PAGE_SIZE
    return {
      nodeReplayProfile: nodeRunProfileOf(replay.model),
      nodeServerEvents: replay.shownModel.events
        .slice(first, first + NODE_HISTORY_READER_PAGE_SIZE)
        .map((event) => ({
          sequence: event.sequence,
          ...describeServerEventRow(event, replay.shownModel),
        })),
    }
  }

  /**
   * Gives the Study message's Extension fields: the replay's profile, which switches the pane's words, and the words of each event on the page the event list shows; none without a selected Extension replay.
   * @returns `nodeReplayProfile` and `nodeExtensionEvents`, or nothing.
   * @example this.extensionReplayMessage().nodeExtensionEvents?.[0]?.heading // => 'Frame · 0.00 s'
   */
  private extensionReplayMessage(): Pick<
    StudyViewMessage,
    'nodeReplayProfile' | 'nodeExtensionEvents'
  > {
    const replay = this.selectedExtensionReplay
    if (!replay || this.selectedNodeHistory !== replay.history) return {}
    const first = this.selectedNodeHistoryPage * NODE_HISTORY_READER_PAGE_SIZE
    return {
      nodeReplayProfile: 'chrome-extension',
      nodeExtensionEvents: replay.model.events
        .slice(first, first + NODE_HISTORY_READER_PAGE_SIZE)
        .map((event) => ({
          sequence: event.sequence,
          ...describeExtensionEventRow(event, replay.model),
        })),
    }
  }

  /**
   * Waits, for at most {@link NODE_HISTORY_POSITION_DRAIN_MS}, until no reader position write runs, so a close does not leave a write running into storage that is being removed (F197); called by {@link finishClose}.
   * A loop that {@link NodeReplayMoments.runNodeHistoryPositionWrites} restarts from its own end (F366) is not in the writes seen at the first look, so the wait looks again after each round until none runs or the bound is reached (F395).
   * @example await this.drainNodeHistoryPositionWrites()
   */
  private async drainNodeHistoryPositionWrites(): Promise<void> {
    const runningWrites = (): Promise<void>[] =>
      [...this.nodeHistoryPositionWrites.values()].flatMap((writer) =>
        writer.running ? [writer.running] : [],
      )
    if (!runningWrites().length) return
    let cancel = (): void => {}
    let bounded = false
    const bound = new Promise<void>((resolve) => {
      cancel = this.slotTimers.set(() => {
        bounded = true
        resolve()
      }, NODE_HISTORY_POSITION_DRAIN_MS)
    })
    try {
      // Each round waits for the writes running now; a loop restarted at their end shows in the next round.
      for (
        let running = runningWrites();
        running.length && !bounded;
        running = runningWrites()
      )
        await Promise.race([Promise.allSettled(running), bound])
    } finally {
      cancel()
    }
  }

  /**
   * Gives the slider's marks of a test replay, mapped from its journal once per opened history: a Study message at every move would otherwise map every event again and verify every stop's sealed source at the first publish again (F162, F190); called by {@link nodeHistoryViews}.
   * @param history - The shown test replay (its sanitized copy); a history read again is another object and is mapped again.
   * @returns The marks, whose `timeline` is absent for a history with nothing to mark.
   * @example this.nodeHistoryTimelineMarks(shown) // => { timeline: { startMs: 0, endMs: 2000, gaps: [...], recordedPoints: [1000] } }
   */
  private nodeHistoryTimelineMarks(history: NodeTestHistoryIndex): {
    timeline?: NodeHistoryTimeline
  } {
    if (this.nodeHistoryTimeline?.history !== history) {
      // An Extension replay's journal knows when each pause opened and closed, so its timeline is built from them; a server recording's timeline ends at its `end` entry.
      const timeline =
        this.selectedExtensionReplay?.history === history
          ? projectExtensionHistoryTimeline(this.selectedExtensionReplay.model)
          : projectNodeHistoryTimeline(
              history,
              this.selectedServerReplay?.history === history
                ? this.selectedServerReplay.model.endedAtMs
                : undefined,
            )
      this.nodeHistoryTimeline = {
        history,
        marks: timeline ? { timeline } : {},
      }
    }
    return this.nodeHistoryTimeline.marks
  }

  /**
   * Finds the moment a selection that has left the shown one is going to, so the Study position names it and the Application header waits until it commits (D29, F203); called by {@link nodeHistoryViews}.
   * @param history - The selected test replay as the store read it.
   * @returns The moment's index in `history.entries`; `undefined` when no selection is leaving the shown moment.
   * @example this.leavingNodeHistoryPosition(history) // => 3 while the selection of the fourth event holds the debugger
   */
  private leavingNodeHistoryPosition(
    history: NodeTestHistoryIndex,
  ): number | undefined {
    const leaving = this.nodeHistoryLeftFor
    return leaving !== undefined &&
      leaving === this.requestedNodeHistorySequence
      ? this.nodeHistoryEventPosition(history, leaving)
      : undefined
  }

  /**
   * Gives the selected test replay as its surfaces print it: every recorded text without terminal and bidirectional controls, made once per opened history (F131).
   * @param history - The selected test replay as the store read it.
   * @returns The history {@link sanitizeNodeTestHistory} made of it.
   * @example this.shownNodeHistory(history).entries[0] // => the first event with its text free of controls
   */
  private shownNodeHistory(
    history: NodeTestHistoryIndex,
  ): NodeTestHistoryIndex {
    // A server replay's display copy was made with its presentation.
    if (this.selectedServerReplay?.history === history)
      return this.selectedServerReplay.shown
    if (this.selectedExtensionReplay?.history === history)
      return this.selectedExtensionReplay.shown
    if (this.selectedNodeHistoryShown?.history !== history)
      this.selectedNodeHistoryShown = {
        history,
        shown: sanitizeNodeTestHistory(history),
      }
    return this.selectedNodeHistoryShown.shown
  }

  /**
   * Finds where an event stands in a test replay's entries by its sequence, from a map made once per history, so the Study message, the shown history and a selection find the event without a scan of the history at every publish or Play step (F315, F327); called by {@link NodeReplayMoments.admitNodeMoment} and {@link StudyMessages.shownNodeMoment}, {@link nodeHistoryViews} and {@link NodeReplayMoments.admitNodeMoment}.
   * @param history - The test replay as the store read it; its sanitized copy has the same entries in the same order.
   * @param sequence - The event's sequence.
   * @returns The event's index in `history.entries`; `undefined` for a sequence the history lacks.
   * @example this.nodeHistoryEventPosition(history, 4) // => 3 for output 1, stop 2, output 3, stop 4
   */
  private nodeHistoryEventPosition(
    history: NodeTestHistoryIndex,
    sequence: number,
  ): number | undefined {
    if (this.nodeHistoryPositions?.history !== history)
      this.nodeHistoryPositions = {
        history,
        bySequence: new Map(
          history.entries.map((entry, position) => [entry.sequence, position]),
        ),
      }
    return this.nodeHistoryPositions.bySequence.get(sequence)
  }

  /**
   * Lists the saved test and server replays for Saved studies with their recorded texts already free of controls, so every Study message reuses one stripped catalog instead of stripping it again (F131, F326); called when the reader starts and at each refresh of its library.
   * @param repository - The workspace's history repository.
   * @returns What kept a profile, or all of them, from being listed; the reader has reported each already.
   * @example await this.listNodeHistoryCatalog(this.nodeHistoryRepository)
   */
  private async listNodeHistoryCatalog(
    repository: NodeHistoryRepository,
  ): Promise<unknown[]> {
    const failures = await repository.listByProfile().then(
      ({
        tests,
        servers,
        extensions,
        scripts,
        rustTests,
        rustBins,
        swiftTests,
        bashScripts,
        phpTests,
        unavailable,
      }) => {
        const failed = new Set(unavailable.map(({ profile }) => profile))
        if (!failed.has('chrome-extension'))
          this.nodeExtensionHistoryCatalog = extensions.map((summary) => ({
            ...summary,
            question: stripTerminalControls(summary.question),
            extensionName: stripTerminalControls(summary.extensionName),
            extensionVersion: stripTerminalControls(summary.extensionVersion),
            ...(summary.reason
              ? { reason: stripTerminalControls(summary.reason) }
              : {}),
          }))
        // A profile that could not be listed keeps its earlier catalog; the others are replaced.
        const catalogOf = <TSummary>(
          profile: (typeof unavailable)[number]['profile'],
          earlier: TSummary[],
          listed: () => TSummary[],
        ): TSummary[] => (failed.has(profile) ? earlier : listed())
        this.nodeHistoryCatalog = catalogOf(
          'node-test',
          this.nodeHistoryCatalog,
          () => tests.map((summary) => stripNodeHistorySummaryTexts(summary)),
        )
        this.nodeServerHistoryCatalog = catalogOf(
          'node-server',
          this.nodeServerHistoryCatalog,
          () => servers.map((summary) => stripNodeHistorySummaryTexts(summary)),
        )
        this.nodeScriptHistoryCatalog = catalogOf(
          'node-script',
          this.nodeScriptHistoryCatalog,
          () => scripts.map((summary) => stripNodeHistorySummaryTexts(summary)),
        )
        this.nodeRustTestHistoryCatalog = catalogOf(
          'rust-test',
          this.nodeRustTestHistoryCatalog,
          () =>
            rustTests.map((summary) => stripNodeHistorySummaryTexts(summary)),
        )
        this.nodeRustBinHistoryCatalog = catalogOf(
          'rust-bin',
          this.nodeRustBinHistoryCatalog,
          () =>
            rustBins.map((summary) => stripNodeHistorySummaryTexts(summary)),
        )
        this.nodeSwiftTestHistoryCatalog = catalogOf(
          'swift-test',
          this.nodeSwiftTestHistoryCatalog,
          () =>
            swiftTests.map((summary) => stripNodeHistorySummaryTexts(summary)),
        )
        this.nodeBashScriptHistoryCatalog = catalogOf(
          'bash-script',
          this.nodeBashScriptHistoryCatalog,
          () =>
            bashScripts.map((summary) => stripNodeHistorySummaryTexts(summary)),
        )
        this.nodePhpTestHistoryCatalog = catalogOf(
          'php-test',
          this.nodePhpTestHistoryCatalog,
          () =>
            phpTests.map((summary) => stripNodeHistorySummaryTexts(summary)),
        )
        for (const key of this.savedStudyRemoval.listedNodeHistoryKeys())
          this.seenNodeHistoryKeys.add(key)
        for (const { error } of unavailable) this.report('archive', error)
        this.savedReplays.noteListed()
        return unavailable.map(({ error }) => error)
      },
      // A listing that fails keeps both earlier catalogs.
      (error: unknown) => {
        this.report('archive', error)
        return [error]
      },
    )
    await this.listStagedRemovals(repository)
    return failures
  }

  /**
   * Reads which folders of deleted replays are still on disk, so Saved studies names them also after an editor restart; called by {@link listNodeHistoryCatalog} with every listing. A read that fails keeps the earlier list.
   * @param repository - The workspace's history repository.
   * @example await this.listStagedRemovals(repository)
   */
  private async listStagedRemovals(
    repository: NodeHistoryRepository,
  ): Promise<void> {
    try {
      this.stagedRemovals = await repository.stagedRemovals()
    } catch (error) {
      this.report('archive', error)
    }
  }

  /**
   * Gives the Study message the folders of deleted replays that are still on disk; read by {@link StudyMessages.removalFields}.
   * @returns The member with the folders, or nothing while there is none beside the ones on their way to the Trash.
   * @example this.removedReplayFoldersField() // => { removedReplayFolders: ['<learning>/removed-histories.v1/<studyId>.<uuid>'] }
   */
  private removedReplayFoldersField(): Pick<
    StudyViewMessage,
    'removedReplayFolders'
  > {
    const left = this.stagedRemovals.filter(
      (folder) => !this.foldersGoingToTrash.has(folder),
    )
    return left.length ? { removedReplayFolders: left } : {}
  }

  /** Forwards to {@link SavedReplays.entries}, which lists Saved studies for the panes' message. */
  private savedStudyEntries(): ReturnType<SavedReplays['entries']> {
    return this.savedReplays.entries()
  }

  /** Forwards to {@link StudyMessages.message}, which joins compact live state with the selected archive for the panes. @example this.message().model */
  private message(forSource = false): StudyViewMessage {
    return this.studyMessages.message(forSource)
  }

  /**
   * Says whether the reader itself is changing the editor's tabs now: it is closing, loading a selection, reserving or arranging its panes, or changing the presentation. Asked by {@link publishAfterTabChange}: a tab event during such an operation is the reader's own, and the operation tells the panes when it ends.
   * @example if (this.changesTabsItself()) return
   */
  private changesTabsItself(): boolean {
    return (
      this.closing ||
      this.loading ||
      this.sourceEntryPending ||
      this.isArrangingPresentation()
    )
  }

  /**
   * Says whether one of Codebook's own placements is under way ({@link placementsUnderWay}); read wherever the reader tells its own native changes from the learner's: {@link isArrangingPresentation}, {@link endSourceKeyboardPlacementAtLearnersMove}, {@link followReplaySurfaceVisibility}, {@link observeEditorGroups} and {@link retainsEditorTabs}.
   * @returns `true` while at least one placement is counted in.
   * @example if (!this.recordingActive || this.placingPresentation) return
   */
  private get placingPresentation(): boolean {
    return this.placementsUnderWay > 0
  }

  /**
   * Counts one of Codebook's own placements in, until the function it answers counts it out; called by {@link PresentationChange.movePanes} before it places its panes, by {@link ApplicationEditorGroup.reserveApplicationGroup} and by {@link whilePlacing}, each of which counts itself out in a `finally`.
   * An owner that saved the flag and set it back could set back a value over another owner's placement: an article Return's queued work that ended while an agent's presentation change still placed its panes set the flag clear under that change, and in the mirrored order a value saved during the change stayed set after both ended (Cycle 0046 AD27, R4).
   * @returns The function that counts this placement out; a second call does nothing.
   * @example
   * const endPlacing = this.beginPlacing()
   * try { await this.arrange(signal) } finally { endPlacing() }
   */
  private beginPlacing(): () => void {
    this.placementsUnderWay++
    let ended = false
    return (): void => {
      if (ended) return
      ended = true
      this.placementsUnderWay--
    }
  }

  /** Says whether an arrangement or a change of the presentation is under way; asked by {@link changesTabsItself}. @example this.isArrangingPresentation() // => true while Restore applies its layout */
  private isArrangingPresentation(): boolean {
    return (
      this.placingPresentation ||
      this.arranging !== undefined ||
      this.presentationTransition !== undefined
    )
  }

  /**
   * Tells the panes what a change of the editor's tabs did to the layout's confirmation; called at every tab and tab-group event of the editor.
   * The presentation of a Study message is read from the tabs as they are, but no message was published when the learner closed the captured source's tab or a pane's tab by hand: an agent's status read answered "not confirmed" at once, and the pane's status line stayed empty until some other action published.
   * The rule: while the reader is open and is not changing tabs itself ({@link changesTabsItself}), a tab event publishes. {@link publish} sends nothing when the Study message is the same and changes no tab, so events that change nothing cost one comparison, and the reader cannot publish in a loop on tab events.
   * What the line can still miss: a change that no tab event tells, a sash the learner drags for example, is seen only when the layout is read, at an agent's status read or at Restore ({@link readPresentationState}); and a tab the learner closes while the reader changes tabs itself is told when that operation ends.
   * @example this.publishAfterTabChange()
   */
  private publishAfterTabChange(): void {
    if (!this.opened || this.changesTabsItself()) return
    this.publish()
  }

  /**
   * Says whether the reader shows a browser replay: a loaded recording, or a same-study Reload whose recording is loading again or failed to load, which keeps the replay's summary composition and recovery until a newer selection supersedes it (Cycle 0052 task 18); asked wherever the reader decides between a browser replay and its other selections: {@link open}'s composition, {@link refreshPresentation}, a test replay's entry, a saved study's choice, an item's selection, {@link presentationState} and an agent's Return.
   * @returns
   * - `true` while a recording is active or a same-study Reload's mark is set
   * - `false` otherwise
   * @example this.browserReplayShown() // => true after a same-study Reload whose load failed
   */
  private browserReplayShown(): boolean {
    return this.recordingActive || this.recordingReloadStudyId !== undefined
  }

  /**
   * Says whether a replay of either family is shown or opens; asked where only that decides: the composition an open enters, the preview tabs a replay leaves alone, the ended output it takes the place of, and whose the restored bottom panel is.
   * @returns `true` for a browser replay ({@link browserReplayShown}) and for a selected or opening test replay.
   * @example this.showsReplay() // => false once the next run left the replay
   */
  private showsReplay(): boolean {
    return this.browserReplayShown() || this.testReplayHoldsComposition()
  }

  /**
   * Names the replay family the summary composition shows, which the Study views read for their page (Cycle 0051, DS-A); the one place the family is decided, read by {@link publish}.
   * @returns `browser` while a browser recording is active or reloading, `test` for a selected or opening test replay, `undefined` outside the summary composition and while the reader leaves a replay.
   * @example this.shownReplayFamily() // => 'test' while a test replay holds the composition
   */
  private shownReplayFamily(): 'browser' | 'test' | undefined {
    if (!this.summaryComposition) return undefined
    if (this.recordingActive) return 'browser'
    if (this.testReplayHoldsComposition()) return 'test'
    // A same-study Reload still shows its browser replay; a reader that is leaving a replay shows neither family until open() leaves the composition, so no view draws a test replay transport without a history (Cycle 0052 task 3, N51-V3).
    return this.recordingReloadStudyId !== undefined ? 'browser' : undefined
  }

  /**
   * Names the profile of the replay that is open, so that the Keyboard shortcuts list names its keys and no other replay's; read by the command {@link SHOW_KEYBOARD_SHORTCUTS_COMMAND} each time the list opens.
   * @returns The profile, `browser` for a page's recording, or `undefined` while no replay is open or one is still loading.
   * @example workspace.openReplayProfile() // => 'rust-test'
   */
  openReplayProfile(): SavedStudyProfile | undefined {
    const family = this.shownReplayFamily()
    return family === 'test' ? this.selectedNodeHistoryProfile() : family
  }

  /**
   * Says whether the selected replay is the closed reader's replay held back for another replay's entry; read by {@link postToReplayViews} and by the release in {@link openNodeHistoryFromHost}.
   * @returns `true` while a hold stands and the selection is still the one it was taken on (the same open token); `false` once any history was adopted, the same replay again included.
   * @example if (this.isHeldBackSelection()) return
   */
  private isHeldBackSelection(): boolean {
    return (
      this.heldBackReplay !== undefined &&
      this.selectedNodeHistory !== undefined &&
      this.nodeHistoryOpenToken === this.heldBackReplay.openToken
    )
  }

  /**
   * Posts a published message to the Learning summary and the bottom panel; called by {@link publish}.
   * The Learning summary draws only a shown replay: a publish while the reader leaves one would draw the Live Study page there (Cycle 0052 task 2, N51-V2). A replay held back for another replay's entry ({@link heldBackReplay}) is drawn by neither view (Cycle 0056 task 32).
   * A closed reader keeps its replay or saved study for the next Open Study Workspace, but the bottom panel, which can outlive the Close, shows none of it ({@link messageWithoutSelection}).
   * @param compact - The message {@link publish} built.
   * @example this.postToReplayViews(compact)
   */
  private postToReplayViews(compact: StudyViewMessage): void {
    const isHeldBack = this.isHeldBackSelection()
    if (this.summaryComposition && compact.replayFamily && !isHeldBack)
      void this.summaryView?.webview.postMessage(compact)
    if (isHeldBack || !this.moments) return
    void this.moments.webview.postMessage(
      this.keepsClosedSelection()
        ? this.compactForViews(this.messageWithoutSelection())
        : compact,
    )
  }

  /**
   * Says whether a closed reader keeps a replay or a saved study for its next open: the one the learner closed it over, or the one the window before a reload had; asked by {@link postToReplayViews}.
   * @returns `false` for an open reader, once the learner chose a study in the bottom panel after the Close, and for a reader that follows this window's run, whose moments that panel shows also without a Study.
   * @example this.keepsClosedSelection() // => true after Close Study Workspace during a replay
   */
  private keepsClosedSelection(): boolean {
    return (
      !this.opened &&
      this.studyChoicesAtClose === this.studyChoices &&
      (this.selectedNodeHistory !== undefined ||
        !this.selection.follow ||
        // Without a run in this window the reader follows nothing: it chose the newest saved study by itself.
        !this.currentRecord())
    )
  }

  /**
   * Builds the message of this reader as if nothing were selected: the present run and the saved studies, and "No study is open"; read by {@link postToReplayViews}.
   * The message is made by {@link StudyMessages.message} for an object that answers for the reader but has no selection, so no field of a replay can be forgotten here, and the reader itself keeps what it selected.
   * @returns The message.
   * @example this.messageWithoutSelection().model.noStudySelected // => true
   */
  private messageWithoutSelection(): StudyViewMessage {
    const nothing = { value: undefined, writable: true }
    const reader: StudyWorkspace = Object.create(this, {
      selection: { value: { ...NO_STUDY_SELECTION }, writable: true },
      // A closed reader keeps its browser recording loaded as well.
      recordingActive: { value: false, writable: true },
      recordingReloadStudyId: nothing,
      activeArchive: nothing,
      selectedArchive: nothing,
      selectedNodeHistory: nothing,
      selectedServerReplay: nothing,
      selectedExtensionReplay: nothing,
      selectedNodeHistorySequence: nothing,
      selectedNodeHistoryLearningDecision: nothing,
      selectedNodeHistoryLearningMaterial: nothing,
      nodeHistoryPlaybackController: nothing,
      nodeHistoryOpenToken: nothing,
    })
    // The projection reads its reader through a host, so it gets one of its own for the object above.
    return new StudyMessages(createStudyMessagesHost(reader)).message()
  }

  /**
   * Names the bottom view after what it shows; called by {@link publish} before it drops a message that repeats the last one, since a Return closes the panel before the reader leaves the replay's composition, and the view then kept the replay's name while it was hidden.
   * @example this.nameBottomView() // 'Learning replay' during a replay
   */
  private nameBottomView(): void {
    if (!this.moments) return
    this.moments.title = this.summaryComposition
      ? 'Learning replay'
      : 'Observed moments'
  }

  /**
   * Leaves out of a Study message what its views do not read: the captured picture and the source texts, which native readers hold, and a test replay's output, which is the Application pane's alone; called by {@link publish} and {@link postToReplayViews}.
   * @param message - The message.
   * @returns The message as the views get it, with what they read of the window: whether the bottom panel shows, and which replay family.
   * @example void this.contextPanel?.webview.postMessage(this.compactForViews(this.message()))
   */
  private compactForViews(message: StudyViewMessage): StudyViewMessage {
    const { observation } = message.model
    return {
      ...message,
      nodeHistoryApplication: undefined,
      playbackPanelVisible: Boolean(
        this.summaryComposition && this.moments?.visible,
      ),
      replayFamily: this.shownReplayFamily(),
      model: {
        ...message.model,
        image: undefined,
        source: { ...message.model.source, text: '' },
        observation: observation && {
          ...observation,
          source: { ...observation.source, text: '' },
        },
      },
    }
  }

  /** Publishes a matching projection with stable DOM controls, excluding images from the context channel. @example this.publish() */
  private publish(): void {
    this.publishLearningSave()
    if (!this.baselines) return
    const message = this.message()
    // The Application pane follows a test replay's selected moment with every publish, in place (EN3).
    if (message.nodeHistoryApplication && !this.recordingActive)
      this.presentNodeHistoryApplication(
        message,
        message.nodeHistoryApplication,
      )
    const compact = this.compactForViews(message)
    this.nameBottomView()
    const signature = JSON.stringify(compact)
    if (signature === this.lastPublished) return
    this.lastPublished = signature
    void this.contextPanel?.webview.postMessage(compact)
    this.postToReplayViews(compact)
    if (this.outline)
      this.outline.message = message.model.noStudySelected
        ? 'No study is open'
        : message.model.currentSourceAvailable
          ? `${message.model.understoodCount} of ${message.model.progressByItem.length} understood for current source · ${message.model.reviewCount} needs review`
          : 'Current source unavailable · historical understanding retained'
    const outlineKey = JSON.stringify([
      message.model.progressByItem,
      message.model.currentSourceAvailable,
    ])
    // Playhead ticks do not rebuild native checkboxes when the learner/source state is unchanged.
    if (outlineKey !== this.lastOutlineModelKey) {
      this.lastOutlineModelKey = outlineKey
      this.treeChanges.fire(undefined)
    }
    this.syncOutline()
  }

  /** Aligns visible native selection without opening a hidden outline or stealing keyboard focus. @example this.syncOutline() */
  private syncOutline(): void {
    if (
      !this.outline?.visible ||
      !this.baselines ||
      this.closing ||
      this.disposed
    )
      return
    const itemId = this.selection.itemId,
      lifetime = this.lifetime
    // Without an open study the outline lists no article to select; the next article is selected even when it has the same id.
    if (isNoStudySelection(this.selection)) {
      this.lastOutlineSelection = undefined
      return
    }
    if (this.lastOutlineSelection === itemId) return
    this.lastOutlineSelection = itemId
    const isCurrent = () =>
      !this.closing &&
      !this.disposed &&
      lifetime === this.lifetime &&
      itemId === this.selection.itemId
    this.outlineRendering = this.outlineRendering
      .then(async () => {
        if (!this.outline?.visible || !isCurrent()) return
        await this.outline.reveal(itemId, { select: true, focus: false })
        if (isCurrent() && this.errors.delete('outline')) this.publish()
      })
      .catch((error) => {
        // Native TreeView resolution can reject an old item after another profile or reader has replaced it.
        if (isCurrent()) this.report('outline', error)
      })
  }

  /** Ends the loading state that a refused or failed browser choice set while a test replay stayed selected; an opening replay ends its own. Called by {@link renderSelection}, which does no source work for a held test replay. @example this.endLoadingLeftByBrowserChoice() */
  private endLoadingLeftByBrowserChoice(): void {
    if (
      !this.loading ||
      this.pendingNodeHistory !== undefined ||
      this.hostOpeningTestReplay
    )
      return
    this.loading = false
    this.publish()
  }

  /**
   * Shows the selected captured source in its native tab and commits source, application and context together; entry, selection, the reader's refresh, playback and the pane's Source and Retry controls call it.
   *
   * Source opens are serialized, and obsolete selection work is invalidated before it can qualify context/app correspondence. An unchanged
   * selection is not rendered again unless `forceSource` is set or its last render failed once (see {@link failedSelectionKey}). Showing a
   * source closes the unpinned captured tabs that earlier runs or studies left for the same declared file. Explicit live Source/Read
   * uses an opaque provider view so later captured bytes can update its native input; recording entry primes the same kind of display
   * for historical moments, while canonical saved-source URIs remain immutable.
   *
   * @param preserveFocus - Whether the keyboard focus stays where it is; `false` moves it into the source.
   * @param forceSource - Renders also when the selection did not change.
   * @param signal - The caller's cancellation; an aborted render ends its loading state without an error line.
   * @param placement - The layout receipt an explicit reentry may restore the source into ({@link open}); without it the source stays in the group that shows it. No arrangement passes a column of its own (row 630): the Arrange control is a Restore, which shows no source. `keepsClosedSourceClosed` is set for the Wiki's evidence open and an agent's entry: the receipt then only names the destination column, and the render still refuses to place a source whose tab the learner closed ({@link historicalInputGuard}).
   * @param recordedSourceReturn - `committed` when the controller is re-presenting its committed moment after a recorded-surface return: it permits source visibility recovery, never a new seek over a learner-hidden input. `learner` when a learner's own reader open asks for the moment ({@link RecordedSourceReturn}): it places the source again also when the learner closed only its tab or every tab. Omitted for a background move, which refuses to recreate a source the learner hid.
   * @returns Once the source is shown, the render was superseded, or its failure was reported as the reader's `reader` line with the loading state ended.
   * @throws The signal's reason when it aborted before the render was queued, or the lifetime error when the reader closed meanwhile.
   * @example await this.renderSelection(true, !this.sourceReady(), signal)
   */
  private async renderSelection(
    preserveFocus = true,
    forceSource = false,
    signal?: AbortSignal,
    placement?: SourcePlacement,
    recordedSourceReturn?: RecordedSourceReturn,
  ): Promise<void> {
    signal?.throwIfAborted()
    if (
      !this.opened ||
      this.closing ||
      this.sourceEntryPending ||
      !this.baselines ||
      this.pendingHistory !== undefined
    )
      return Promise.resolve()
    // A selected or opening test replay does no source work for the Study's own selection: no article tab and no captured-source warning beside the replay's slot (F156, D32).
    if (this.testReplayHoldsComposition()) {
      this.endLoadingLeftByBrowserChoice()
      return Promise.resolve()
    }
    // An explicit source request revokes pending chat returns before source I/O can yield.
    if (!preserveFocus) this.keyboardOutsideEditors = undefined
    // An explicit entry, selection or placement shows the panes now; a study that waited for the editor area waits no longer, nor do the slot tabs that waited with it (Cycle 0052 task 15).
    this.studyAwaitingEditorArea = undefined
    // The lifetime is read before the first await, so a Close during the slot close cuts this render off also after a new Open.
    const lifetime = this.lifetime
    await this.closeSlotTabsAwaitingArea()
    await this.refreshCitations()
    // Citation I/O can outlive Close or a later Open; it cannot create a new rendering revision afterward.
    this.assertLifetime(lifetime)
    signal?.throwIfAborted()
    if (!this.opened || this.pendingHistory !== undefined) return
    const initial = this.message(true)
    const selectionKey = JSON.stringify([
      initial.model.selection.studyId,
      initial.model.selection.itemId,
      initial.model.source.hash,
      initial.model.observation?.id,
      initial.model.selection.follow,
      // Before the first pause the shown line follows the run: the declared line, then the line the stop was requested at or bound on. An observation's line never changes.
      initial.model.observation ? undefined : initial.model.source.line,
    ])
    if (
      !forceSource &&
      preserveFocus &&
      this.lastSelectionKey === selectionKey
    ) {
      this.presentApplication(initial)
      this.publish()
      return Promise.resolve()
    }
    const revision = ++this.revision
    this.lastSelectionKey = selectionKey
    this.loading = true
    this.sourceRevision = undefined
    this.lastRendered = undefined
    // The line of an earlier failed render describes an attempt this one replaces; the pane never reads "Loading…" beside it.
    this.errors.delete('reader')
    this.publish()
    if (!initial.model.selection.follow)
      this.presentApplication({ ...initial, loading: true })
    const render = new SourceRender(this.sourceRenderHost, {
      revision,
      lifetime,
      preserveFocus,
      signal,
      placement,
      recordedSourceReturn,
      hasObservation: Boolean(initial.model.observation),
    })
    // Only this rendering may retire its pending display, including on failure or cancellation.
    const pending = this.rendering
      .catch(() => undefined)
      .then(() => render.run())
      .finally(() => render.retirePendingDisplay())
    this.rendering = pending.catch((error) => {
      if (this.isRenderSuperseded(revision)) return
      // A render that ended without its source also ends its loading state: the pane shows the reason with Retry, not "Loading the selected observation…".
      this.loading = false
      if (signal?.aborted) {
        this.lastSelectionKey = undefined
        return
      }
      this.reportFailedSelection(selectionKey, error)
    })
    return this.rendering
  }

  /**
   * Closes the copies of a captured source that an explicit reentry left in other groups once {@link renderSelection} showed the source directly below the Application (row 627). A Study selection beside two learner groups shows the source in front of the second one; the Live Return (or a replay entry) then inserts the Application's own group above the first, and {@link rememberApplicationGroup} names the group below the Application, the first learner group, as the source's target, so the second group kept a copy the live arrangement does not use, over the learner's own front tab.
   * The editor activates that group's most recently active editor in the copy's place and restores its view state, the caret and scroll (VS Code 1.140.0 `workbench.desktop.main.js` 705:24141 and 988:96536; Cursor 3.23.12 17264:12900 and 11678:22600). A copy that is pinned, that has the keyboard, or that is its group's only tab stays: its close would unpin the learner's choice, leave the keyboard nowhere, or remove the group under `closeEmptyGroups` (VS Code 1106:79878).
   * @param uri - The captured source the reentry showed.
   * @param column - The column it was shown in, below the Application.
   * @example await this.retireMovedSourceCopies(uri, vscode.ViewColumn.Two) // the second learner group, now column 3, shows auth.ts again
   */
  private async retireMovedSourceCopies(
    uri: vscode.Uri,
    column: vscode.ViewColumn,
  ): Promise<void> {
    const shown = uri.toString(),
      focused = vscode.window.activeTextEditor,
      // The copy that has the keyboard stays, unless Codebook's own placement gave it the keyboard (row 642).
      focusedCopyColumn =
        focused?.document.uri.toString() === shown &&
        !this.isCodebooksSourceKeyboard()
          ? focused.viewColumn
          : undefined
    const groups = vscode.window.tabGroups.all.filter(
      (group) =>
        group.viewColumn !== column &&
        group.viewColumn !== focusedCopyColumn &&
        group.tabs.length > 1,
    )
    const copiesOf = (group: vscode.TabGroup): vscode.Tab[] =>
      group.tabs.filter(
        (tab) =>
          !tab.isPinned &&
          this.textTabUri(tab) === shown &&
          this.ownsCapturedSourceTab(tab),
      )
    const copies = groups.flatMap(copiesOf)
    // The source below the Application takes the keyboard from a copy that goes, before the close could give it to the learner's tab behind that copy.
    const closesFocusedCopy = groups.some(
      (group) =>
        group.viewColumn === focused?.viewColumn &&
        focused.document.uri.toString() === shown &&
        copiesOf(group).length > 0,
    )
    if (focused && closesFocusedCopy)
      await this.focusLiveSource(focused.document, column)
    // A copy the editor does not close only stays in view; the live arrangement goes on.
    if (copies.length)
      await vscode.window.tabGroups.close(copies, true).then(
        () => undefined,
        () => undefined,
      )
  }

  /**
   * Notes that a confirmed presentation change ended with the captured source as the active text editor, which Codebook's placement gave the keyboard; called by {@link PresentationChange.answer} at the end of a confirmed change (row 642).
   * @example this.noteSourceKeyboardPlacement() // sourceKeyboardPlacedAtMs is now when an agent's selection left the keyboard on the captured source
   */
  private noteSourceKeyboardPlacement(): void {
    if (this.preparationKeyboard.isCapturedSourceActiveEditor())
      this.sourceKeyboardPlacedAtMs = performance.now()
  }

  /**
   * Says whether the captured source has the keyboard by Codebook's own placement: a confirmed presentation change left it there ({@link noteSourceKeyboardPlacement}), the learner has not clicked or typed in the active text editor since ({@link noteLearnersSelection}), and the editor reported no other active text editor of the learner's since ({@link endSourceKeyboardPlacementAtLearnersMove}, row 654); asked by {@link retireMovedSourceCopies}, which keeps a copy the learner works in (row 642).
   * @returns `true` after such a placement with no sign of the learner's since; `false` without a placement, and once the learner gave a sign after it.
   * @example this.isCodebooksSourceKeyboard() // => true right after an agent's selection left the keyboard on the captured source
   */
  private isCodebooksSourceKeyboard(): boolean {
    return (
      this.sourceKeyboardPlacedAtMs !== undefined &&
      (this.learnerWorkedInEditorAtMs ?? -Infinity) <
        this.sourceKeyboardPlacedAtMs
    )
  }

  /**
   * Gives the captured source below the Application the keyboard, in place of a copy {@link retireMovedSourceCopies} is about to close: the close of the active editor would give the keyboard to the learner's tab the editor activates behind it, which no learner chose (row 613's rule).
   * @param document - The captured source's document.
   * @param column - The column the reentry showed it in, below the Application.
   * @example await this.focusLiveSource(copy.document, vscode.ViewColumn.Two)
   */
  private async focusLiveSource(
    document: vscode.TextDocument,
    column: vscode.ViewColumn,
  ): Promise<void> {
    await this.showTextDocumentNoted(document, {
      viewColumn: column,
      preserveFocus: false,
    }).then(
      () => undefined,
      () => undefined,
    )
  }

  /**
   * Admits provider delivery immediately for {@link renderSelection}, while keeping source-byte, lifetime and cancellation checks inside the existing readiness bound.
   * @param editor - Current native display whose actual text must match the selected capture.
   * @param text - Exact captured bytes, normalized only for the native document's line endings.
   * @param revision - Rendering intent that owns this update.
   * @param lifetime - Reader opening that admitted the update.
   * @param signal - Playback or caller cancellation.
   * @throws When the current intent ends or native text does not arrive within the existing readiness bound.
   * @example await this.updateSourceViewBytes(editor, source.text, revision, lifetime, signal)
   */
  private async updateSourceViewBytes(
    editor: vscode.TextEditor,
    text: string,
    revision: number,
    lifetime: number,
    signal?: AbortSignal,
  ): Promise<void> {
    await awaitDocumentSettled(
      vscode.workspace.onDidChangeTextDocument,
      editor.document.uri.toString(),
      () => {
        this.assertLifetime(lifetime)
        signal?.throwIfAborted()
        if (this.isRenderSuperseded(revision))
          throw new Error('Captured source view was superseded.')
        return (
          normalizeNativeSourceText(editor.document.getText()) ===
          normalizeNativeSourceText(text)
        )
      },
      'the selected captured source bytes',
      PRESENTATION_READY_TIMEOUT_MS,
      {
        signal,
        // Subscribe before notifying the provider, then check already-delivered or unchanged bytes too.
        afterSubscribe: () => this.sourceChanges.fire(editor.document.uri),
      },
    )
  }

  /**
   * Retains a live-updating native source input for {@link renderSelection}; live Source/Read primes it, while recording entry primes historical display.
   * @param canonicalUri - Immutable captured-source identity; provider events never change its bytes.
   * @param studyId - Current selected study owning this display, independently of its captured resources.
   * @param preserveFocus - False for an explicit source entry that may reveal a new input.
   * @returns An unpinned display URI, a newly primed historical view, or the canonical resource for an unprimed live view. A view that replaces the displayed one because a pinned copy keeps it is not the reader's source view yet: {@link adoptSourceView} makes it so once the display is shown, so a render that fails first leaves the pinned copy as the input the next render protects.
   * @example const uri = this.sourceViewUri(capturedUri, study.id, false)
   */
  private sourceViewUri(
    canonicalUri: vscode.Uri,
    studyId: StudyId,
    preserveFocus: boolean,
  ): vscode.Uri {
    const current = this.sourceView
    const previous = [current]
      .filter((view) => view !== undefined)
      .filter(
        (view) =>
          view.studyId === studyId || !preserveFocus || this.recordingActive,
      )
      .find((view) => !this.isPinnedSourceView(view.uri.toString()))
    if (previous) {
      // Explicit recorded entry may select another study in the same display; background live updates keep their owner.
      this.sourceView = { uri: previous.uri, studyId }
      return previous.uri
    }
    // Live background work never converts immutable resources; recording entry creates its display before native source input.
    if (preserveFocus && !this.recordingActive) return canonicalUri
    const uri = vscode.Uri.from({
      scheme: STUDY_SOURCE_SCHEME,
      authority: canonicalUri.authority,
      path: `/source-view/${randomUUID()}/Captured-source`,
    })
    // A pinned copy stays the reader's view until the new display is shown ({@link adoptSourceView}); a first display replaces nothing and is retained at once.
    if (!current) this.sourceView = { uri, studyId }
    return uri
  }

  /**
   * Makes the display that {@link renderSelection} has just shown the reader's source view, so that a display which replaced a pinned copy ({@link sourceViewUri}) takes over only once it stands.
   * Until then the pinned copy is the view that the next render's guard protects ({@link historicalInputGuard}), also after a refusal; a render that failed first therefore never leaves the guard looking at a display that was never shown.
   * @param uri - The display the render showed.
   * @param studyId - The study the render shows; `undefined` when no study is selected.
   * @param followsSourceView - Whether the render follows the reader's native source view; a render of an immutable resource changes no view.
   * @example this.adoptSourceView(uri, study?.id, followsSourceView)
   */
  private adoptSourceView(
    uri: vscode.Uri,
    studyId: StudyId | undefined,
    followsSourceView: boolean,
  ): void {
    if (!followsSourceView || studyId === undefined) return
    if (isLiveSourceViewUri(uri)) this.sourceView = { uri, studyId }
  }

  /**
   * Protects a historical native input before {@link renderSelection} changes provider bytes for a background moment.
   * @param uri - Current display identity, checked against every pinned copy and actual visible editor.
   * @param admitsReturn - {@link admitsRecordedSourceReturn} said the render may bring the source back into view: the controller restores its committed moment beside a surviving tab, or a learner's own open places the source again. Only a pinned copy still refuses then.
   * @param guard - `hidden-only` guards only the input the learner closed ({@link historicalInputGuard}): a load that an agent or the Wiki asked for keeps showing a new display beside a pinned copy, and beside a source tab that waits behind the Wiki, as it always did; only a source with no tab at all counts as closed then.
   * @throws When any copy is pinned, or a new moment would recreate a learner-hidden input.
   * @example this.assertRecordedSourceInput(currentView.uri, false, 'full')
   */
  private assertRecordedSourceInput(
    uri: vscode.Uri,
    admitsReturn: boolean,
    guard: 'hidden-only' | 'full',
  ): void {
    if (guard === 'full' && this.isPinnedSourceView(uri.toString()))
      throw new Error(
        'The recorded source view is pinned. Unpin it and Retry to follow the selected recorded moment.',
      )
    // A committed-moment return or a learner's open may reopen its source; a new background seek may not.
    const sourceStillThere =
      guard === 'full'
        ? vscode.window.visibleTextEditors.some(
            (editor) => editor.document.uri.toString() === uri.toString(),
          )
        : vscode.window.tabGroups.all.some((group) =>
            group.tabs.some(
              (tab) =>
                tab.input instanceof vscode.TabInputText &&
                tab.input.uri.toString() === uri.toString(),
            ),
          )
    if (!admitsReturn && !sourceStillThere)
      throw new Error(
        'The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
      )
  }

  /**
   * Tells which checks of the displayed historical native input {@link renderSelection} runs for this render.
   * @param preserveFocus - Whether the render keeps the keyboard where it is; only such a (background or learner) update is guarded.
   * @param placement - The explicit reentry placement that drives the render, if any ({@link renderSelection}). A learner's placement is never guarded; the Wiki's and an agent's keeps the closed-tab check, because its layout receipt names the destination column and never gives permission to reopen a tab the learner closed.
   * @param currentView - The reader's displayed source view.
   * @param studyId - The study the render shows.
   * @returns
   * - `off` when the render is no update of the shown recording's own input, for a learner's placement, and for a load that the learner asked for ({@link learnerLoadPlacesRecordedSource}), which may place the source and replace a pinned copy
   * - `hidden-only` for a placement that the Wiki or an agent asked for, and for a load that an agent or the Wiki asked for ({@link ReplayOpening.loadKeepsClosedSourceClosed}) or that the learner's own load no longer serves: it still refuses to place a source the learner closed, and leaves a pinned copy as it always did
   * - `full` for every other render of the shown recording, which refuses a pinned copy too
   * @example this.historicalInputGuard(true, undefined, this.sourceView, study.id) // => 'hidden-only' during an agent's open after a refused seek
   */
  private historicalInputGuard(
    preserveFocus: boolean,
    placement: Parameters<StudyWorkspace['renderSelection']>[3],
    currentView: StudyWorkspace['sourceView'],
    studyId: StudyId | undefined,
  ): 'off' | 'hidden-only' | 'full' {
    const guardsShownInput =
      this.recordingActive &&
      preserveFocus &&
      (!placement || placement.keepsClosedSourceClosed === true) &&
      currentView !== undefined &&
      currentView.studyId === studyId &&
      this.sourceUri?.toString() === currentView.uri.toString()
    if (!guardsShownInput) return 'off'
    // A layout receipt only says where the source goes; the Wiki's or an agent's request never places a tab that the learner closed.
    if (placement) return 'hidden-only'
    if (!this.replayLoadAwaitingReady) return 'full'
    return this.learnerLoadPlacesRecordedSource() ? 'off' : 'hidden-only'
  }

  /**
   * Tells whether the render that runs now belongs to the learner's own recording load, which may place the recorded source again until the load's first ready position.
   * The permission is bound to the controller request the learner's load serves ({@link replayLoadRevision}): it ends when a seek, a newer open, a pause or a hide took another control revision, which every request after a failed or cancelled load does. A seek that follows a failed load is no part of the learner's load, so the closed source stays closed.
   * Asked by {@link historicalInputGuard} while a load awaits its first ready position.
   * @returns `true` while the load that awaits its first ready position is the learner's own and no later control took over; `false` for an agent's or the Wiki's load and for every request after the learner's load failed or was superseded.
   * @example this.learnerLoadPlacesRecordedSource() // => false for an agent's seek that follows the learner's Reload that failed at its first frame
   */
  private learnerLoadPlacesRecordedSource(): boolean {
    return (
      !this.replayOpening.loadKeepsClosedSourceClosed() &&
      this.replayLoadRevision !== undefined &&
      this.playback?.state().revision === this.replayLoadRevision
    )
  }

  /**
   * Tells whether the recording's displayed source input is the reader's current one but no editor shows it, which means the learner closed its tab; the playback controller asks it for each request ({@link PlaybackDependencies.sourceShown}) so a Play tick over an unchanged moment still reaches the source's refusal.
   * @returns `true` when a recording is shown, its source view is the displayed one and no visible editor holds it.
   * @example this.recordedSourceInputHidden() // => true after the learner closed only the source tab
   */
  private recordedSourceInputHidden(): boolean {
    const view = this.sourceView
    if (
      !this.recordingActive ||
      !view ||
      view.studyId !== this.selection.studyId ||
      this.sourceUri?.toString() !== view.uri.toString()
    )
      return false
    return !vscode.window.visibleTextEditors.some(
      (editor) => editor.document.uri.toString() === view.uri.toString(),
    )
  }

  /**
   * Makes the group beside the Application the main editor's last active group before a recording shows its source, so that Cursor's Agent part does not send that show into the Application's own group; {@link ReplayOpening.presentPlayback} calls it before each moment's source render, and {@link prepareSourceColumnOfStandingReplay} before the first render of a replay that takes over standing panes.
   *
   * A recording's new Application group does this when it is allocated ({@link ReplayOpening.ensureReplayViewport}). An Application that stands already (a live run's pane, or the recording's own after the learner closed only the source tab) needs it each time the source is shown again, as a live run's reuse of the kept pane does ({@link RunStopFiles.prepareRetainedStopFileDestination}).
   * Nothing is run while this recording's source stands in an editor, when the render would refuse to place it ({@link admitsRecordedSourceReturn}), without a retained Application at Codebook's own placement, in VS Code, beside a chat editor window, and while another main group was active last ({@link RunStopFiles.keptApplicationNeedsStopFileDestination}).
   * @param signal - The presentation's cancellation.
   * @param recordedSourceReturn - How the render was asked for ({@link RecordedSourceReturn}); omitted for a background move.
   * @throws The signal's reason when the presentation was cancelled; a refused preparation or focus return is reported on the layout line and the moment presents as before.
   * @example await this.prepareRecordedSourceDestination(signal, 'learner') // focuses the group beside the Application after the learner closed only the source tab
   */
  private async prepareRecordedSourceDestination(
    signal: AbortSignal,
    recordedSourceReturn: RecordedSourceReturn | undefined,
  ): Promise<void> {
    const view = this.sourceView
    // A display of another study (a live run's source) is another input: it neither stands for this recording's source nor refuses its render.
    if (view && view.studyId === this.selection.studyId) {
      // This recording's source stands in an editor: nothing is shown again.
      if (
        vscode.window.visibleTextEditors.some(
          (editor) => editor.document.uri.toString() === view.uri.toString(),
        )
      )
        return
      // A source the learner hid comes back only for the request that places it again; the render refuses any other move before it shows anything.
      if (!this.admitsRecordedSourceReturn(view.uri, recordedSourceReturn))
        return
    }
    await this.prepareDestinationBesideRetainedApplication(signal)
  }

  /**
   * Makes a column for the source of a browser replay that takes over a replay's standing panes; called by {@link ReaderEntry.showSource} before its first render.
   * Why: a test replay's source can be alone in its column, which closes with the replay. Beside Cursor's Agent part the next show then opened in the Application's column, in front of the recorded application (Cycle 0200 task 5d).
   * @param signal - The entry's cancellation.
   * @param entry - Whether the entry is a first open or changes the composition; either prepares its own columns.
   * @param recordedSourceReturn - How the entry returns the source ({@link ReplayOpening.sourceReturnOfEntry}).
   * @throws What {@link prepareRecordedSourceDestination} throws.
   * @example await this.prepareSourceColumnOfStandingReplay(signal, { firstOpen: false, compositionChanged: false }, 'learner')
   */
  private async prepareSourceColumnOfStandingReplay(
    signal: AbortSignal | undefined,
    entry: { firstOpen: boolean; compositionChanged: boolean },
    recordedSourceReturn: RecordedSourceReturn | undefined,
  ): Promise<void> {
    if (entry.firstOpen || entry.compositionChanged || !this.recordingActive)
      return
    await this.prepareRecordedSourceDestination(
      signal ?? new AbortController().signal,
      recordedSourceReturn,
    )
  }

  /**
   * Makes the group beside the retained Application the main editor's last active group (creating it below a lone Application group), so that a show of the recording's source at the Study's source column does not meet Cursor's Agent part instead of a group of the main editor; the body of {@link prepareRecordedSourceDestination}, which decides whether the source needs showing, and the preparation {@link CapturedSourceReturn.returnDisplacedCapturedSourceThenAdmit} runs before it shows a displaced source again.
   *
   * The Restore of a covered Application needs it too: the learner's Move Editor into Previous Group puts the source into the Application's group and the emptied group closes, so the main editor holds one group and the source column names the Agent part's group, which Cursor 3.33.23 refuses with `Could NOT open editor` (Cycle 0161 native check).
   * Nothing is run without a retained Application at Codebook's own placement, in VS Code, beside a chat editor window, and while another main group was active last ({@link RunStopFiles.keptApplicationNeedsStopFileDestination}).
   * @param signal - The presentation's or the return's cancellation.
   * @param assertLearnersPlaceHeld - Asked after each native step of the preparation with the layout queue's own guard, and throws when the learner changed what the caller keeps (the displaced source's return, which names the tabs of the group it restores); the preparation then ends before its focus return, which would otherwise show the earlier text editor over the learner's choice. Left out, nothing more is asked.
   * @throws The signal's reason when it was cancelled; a refused preparation or focus return is reported on the layout line and the caller shows the source as it would have before this step.
   * @example await this.prepareDestinationBesideRetainedApplication(signal) // creates the group below the Application after the source covered it
   */
  private async prepareDestinationBesideRetainedApplication(
    signal: AbortSignal,
    assertLearnersPlaceHeld?: () => void,
  ): Promise<void> {
    const owned = this.applicationGroup
    const retained = this.app
    const retainedGroup = vscode.window.tabGroups.all.find(
      (group) => this.editorGroupIdentities.get(group) === owned?.identity,
    )
    // Only an Application that stands in the group Codebook allocated has a destination to prepare; a parked or manually placed one is the learner's choice.
    if (
      !owned ||
      !retained ||
      owned.layout === undefined ||
      owned.manual ||
      owned.parked ||
      retainedGroup?.viewColumn !== retained.viewColumn ||
      !this.runStopFiles.keptApplicationNeedsStopFileDestination(retained)
    )
      return
    try {
      const restoreFocus = await this.withLayout(
        signal,
        async (_lifetime, assertCurrent) =>
          await this.runStopFiles.prepareRetainedStopFileDestination(
            signal,
            retained,
            {
              assertCurrent: () => {
                assertCurrent()
                assertLearnersPlaceHeld?.()
              },
              placesStopFileDestination: true,
            },
          ),
      )
      await restoreFocus?.({ proofKeptKeyboard: false, forAgentRun: false })
    } catch (error) {
      // A refused preparation leaves the show where it was before this step, so the moment still presents; only the caller's own cancellation ends it.
      signal.throwIfAborted()
      this.report('layout', error)
    }
  }

  /**
   * Says whether a render of a recorded moment may bring its source back into view, so that {@link renderSelection} does not refuse it as a background move over a source the learner hid.
   * A learner's own reader open ({@link ReplayOpening.sendForLearner}, {@link ReplayOpening.sourceReturnOfEntry}) always may: it places the source again, also when the learner closed only its tab or every tab with View: Close All Editor Groups. A committed-moment return may only while its tab survives ({@link recordedSourceCanReturn}); a background move never may.
   * @param uri - Historical display the render would show.
   * @param recordedSourceReturn - How the presentation was asked for; omitted for a background move.
   * @returns `true` when the source may return into view; `false` when its absence must refuse the render.
   * @example this.admitsRecordedSourceReturn(currentView.uri, 'learner') // => true after Close All Editor Groups, and after closing only the source tab
   * @example this.admitsRecordedSourceReturn(currentView.uri, undefined) // => false: a background seek never recreates a hidden source
   */
  private admitsRecordedSourceReturn(
    uri: vscode.Uri,
    recordedSourceReturn: RecordedSourceReturn | undefined,
  ): boolean {
    // A learner's open is its own placement; only a committed-moment return depends on the surviving tab.
    if (recordedSourceReturn === 'learner') return true
    return (
      recordedSourceReturn === 'committed' && this.recordedSourceCanReturn(uri)
    )
  }

  /**
   * Admits a committed-moment source return for {@link renderSelection} only while its tab survives beneath the owned Wiki or no active tab.
   * @param uri - Historical display whose original native tab must still exist.
   * @returns Whether the current native tab model permits restoring that display without replacing another learner input.
   * @example this.recordedSourceCanReturn(currentView.uri) // false after its source tab closes
   */
  private recordedSourceCanReturn(uri: vscode.Uri): boolean {
    const group = vscode.window.tabGroups.all.find((candidate) =>
      candidate.tabs.some(
        (tab) =>
          tab.input instanceof vscode.TabInputText &&
          tab.input.uri.toString() === uri.toString(),
      ),
    )
    // A closed source, foreign text input or native settings tab cannot become a background return target.
    return Boolean(
      group &&
      (!group.activeTab ||
        this.isCodebookPaneInput(
          group.activeTab.input,
          'codebook.repositoryWiki',
        )),
    )
  }

  /**
   * Protects every pinned native copy before {@link sourceViewUri} reuses a view or {@link renderSelection} evicts provider bytes.
   * @param uri - The native document identity to check across all groups.
   * @returns True when an opaque source view is pinned anywhere in the window.
   * @example if (this.isPinnedSourceView(viewUri.toString())) keepCapturedBytes()
   */
  private isPinnedSourceView(uri: string): boolean {
    return vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => tab.isPinned)
      .some(
        (tab) =>
          tab.input instanceof vscode.TabInputText &&
          isLiveSourceViewUri(tab.input.uri) &&
          tab.input.uri.toString() === uri,
      )
  }

  /**
   * Says whether a render no longer speaks for the reader; asked by the failure handler of {@link renderSelection} before it ends the loading state.
   * @param revision - The rendering revision the render took.
   * @returns `true` when a newer render took a revision, the reader is closing, or a saved study is being opened.
   * @example if (this.isRenderSuperseded(revision)) return
   */
  private isRenderSuperseded(revision: number): boolean {
    return (
      revision !== this.revision ||
      this.closing ||
      this.pendingHistory !== undefined
    )
  }

  /**
   * Reports a render that failed as the reader's `reader` line and remembers its selection; the last step of the failure handler of {@link renderSelection}, for a render that was neither superseded nor cancelled.
   * @param selectionKey - The key of the selection the render was for.
   * @param error - What the render threw.
   * @example this.reportFailedSelection(selectionKey, error)
   */
  private reportFailedSelection(selectionKey: string, error: unknown): void {
    // The next refresh renders a selection that failed once again. One that failed twice in a row waits for Retry or another selection, so the reader's timer cannot keep revealing its tab.
    if (this.failedSelectionKey !== selectionKey)
      this.lastSelectionKey = undefined
    this.failedSelectionKey = selectionKey
    this.report('reader', error)
  }

  /**
   * Reads the arranged Study layout that a source reveal is about to distort when the editor area is hidden; called by {@link SourceRender.show} just before it shows the source.
   *
   * A recorded seek, a Recording press or an agent's selection made while the bottom panel is maximized still has to show its
   * source. The editor then brings the area back and, because the revealed group sat at its minimum height, expands that group:
   * the Application group stays a strip of its tab row and the Study pane shrinks to its minimum width, with the layout left unconfirmed.
   *
   * @param isPlacement - Whether a presentation placement or an arrangement owns the layout; it measures and confirms the grid itself.
   * @returns
   * - The Study layout receipt, the editor's own answer, and whether that answer shows the area hidden: only stacked groups tell their height, so for columns side by side it never does
   * - `undefined` when no Study layout was arranged; a receipt that is no longer confirmed is returned too, and {@link reapplyConfirmedLayout} then only undoes a collapsed Application group
   * @example const beforeReveal = await this.studyLayoutBeforeReveal(Boolean(placement))
   */
  private async studyLayoutBeforeReveal(isPlacement: boolean): Promise<
    | {
        receipt: NonNullable<StudyWorkspace['layoutReceipt']>
        layout: unknown
        isAreaHidden: boolean
      }
    | undefined
  > {
    const receipt = this.layoutReceipt
    if (!receipt || !this.isStudyLayoutExposedToReveal(isPlacement, receipt))
      return undefined
    const layout = await this.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    return { receipt, layout, isAreaHidden: isCollapsedEditorLayout(layout) }
  }

  /**
   * Gives the Study panes the sizes back that they had before a source reveal; called by {@link SourceRender.accept} once the source is shown.
   * Columns side by side do not tell that the area was hidden, so the widths tell what the editor did ({@link isColumnExpandedByEditor}): a study chosen in the Learning Library under a maximized bottom panel left the source wide and the two other panes at their minimum of 220 px, and the layout read as confirmed. Any other change of the widths is the learner's, who dragged a sash meanwhile.
   * @param before - What {@link studyLayoutBeforeReveal} read; `undefined` without an arranged Study layout.
   * @param shownColumn - The source's column.
   * @param hasShownSource - Whether a document was shown there; an update of the one that stands reveals nothing.
   * @example await this.giveLayoutOfBeforeRevealBack(beforeReveal, 2, true) // 220 | 660 | 220 becomes 385 | 385 | 330 again
   */
  private async giveLayoutOfBeforeRevealBack(
    before: Awaited<ReturnType<StudyWorkspace['studyLayoutBeforeReveal']>>,
    shownColumn: vscode.ViewColumn,
    hasShownSource: boolean,
  ): Promise<void> {
    if (!before) return
    if (before.isAreaHidden) return this.reapplyConfirmedLayout(before.receipt)
    if (!hasShownSource || !this.isLayoutStillArranged(before.receipt)) return
    const after = await this.readEditorLayout()
    // The editor answers for the part that has the focus; only the Study's own columns are compared and set.
    if (
      isColumnExpandedByEditor({
        before: before.layout,
        after,
        confirmed: before.receipt.signature,
        column: shownColumn,
      }) &&
      this.isLayoutStillArranged(before.receipt)
    )
      await this.executeEditorCommand('vscode.setEditorLayout', before.layout)
  }

  /**
   * Says whether a source reveal could distort an arranged Study layout that nothing else is about to measure; asked by {@link studyLayoutBeforeReveal} before it reads the editor's layout.
   * @param isPlacement - Whether a presentation placement owns the layout.
   * @param receipt - The layout receipt as it was read before the question.
   * @returns `true` when no placement and no arrangement in flight owns the layout and the receipt is that of a Study layout; `false` otherwise, also when no layout was arranged.
   * @example this.isStudyLayoutExposedToReveal(false, this.layoutReceipt) // => true on an arranged Study workspace at rest
   */
  private isStudyLayoutExposedToReveal(
    isPlacement: boolean,
    receipt: StudyWorkspace['layoutReceipt'],
  ): boolean {
    return !isPlacement && !this.arranging && receipt?.mode === 'study'
  }

  /**
   * Gives the Study panes the sizes of the confirmed layout back after a source reveal into a hidden editor area; called by {@link giveLayoutOfBeforeRevealBack}.
   * The measured grid is applied as it was confirmed, as Restore does after Enlarge; panes or groups that changed meanwhile are left alone.
   * A layout that was no longer confirmed before the reveal keeps the sizes it has, unless the returned editor area left the Application group at its minimum height beside a taller source group: that strip is the editor's doing, and the last confirmed grid undoes it.
   * {@link open} calls it too, for "Open Study Workspace" on an open reader: there only the collapsed Application group is repaired, whatever the confirmation says.
   * @param receipt - The layout that was arranged before the reveal.
   * @param onlyCollapsed - `true` to apply the grid only when the Application group sits at its minimum height beside a taller group.
   * @example await this.reapplyConfirmedLayout(before.receipt)
   */
  private async reapplyConfirmedLayout(
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
    onlyCollapsed = false,
  ): Promise<void> {
    const reapplication = this.reapplicationOf(receipt, onlyCollapsed)
    if (reapplication === 'leave') return
    // The collapse of the owned Application group is read on its own: the other groups of an unconfirmed layout may have any size.
    if (
      reapplication === 'when-collapsed' &&
      !this.isApplicationGroupCollapsed(
        await this.executeEditorCommand<unknown>('vscode.getEditorLayout'),
        receipt,
      )
    )
      return
    await this.executeEditorCommand(
      'vscode.setEditorLayout',
      JSON.parse(receipt.signature),
    )
  }

  /**
   * Says whether a layout receipt still describes the editor: it is the reader's receipt, no arrangement is running, and the groups and the Study panes are where it recorded them; the first question of {@link reapplicationOf}.
   * @param receipt - The layout that was arranged before a source reveal.
   * @returns `true` when the receipt may be applied again; `false` when panes or groups changed meanwhile.
   * @example this.isLayoutStillArranged(receipt)
   */
  private isLayoutStillArranged(
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
  ): boolean {
    return (
      receipt === this.layoutReceipt &&
      !this.arranging &&
      this.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all) &&
      this.sameStudyPanePositions(receipt.panes)
    )
  }

  /**
   * Says whether a reapplication only undoes a collapsed Application group instead of applying the grid unconditionally; the second question of {@link reapplicationOf}.
   * @param onlyCollapsed - What the caller of {@link reapplyConfirmedLayout} asked for.
   * @returns `true` when the caller asked for it or the layout is no longer confirmed.
   * @example this.repairsOnlyCollapsedGroup(false) // => true while the presentation is unconfirmed
   */
  private repairsOnlyCollapsedGroup(onlyCollapsed: boolean): boolean {
    return onlyCollapsed || !this.presentationConfirmed
  }

  /**
   * Decides, before any layout is read, what {@link reapplyConfirmedLayout} does with a receipt.
   * @param receipt - The layout that was arranged before a source reveal.
   * @param onlyCollapsed - `true` to apply the grid only when the Application group sits at its minimum height beside a taller group.
   * @returns
   * - `'leave'` when the receipt no longer describes the editor, or only a collapsed Application group is repaired and the receipt has no Application column
   * - `'apply'` when the confirmed grid is applied as it is
   * - `'when-collapsed'` when the editor's layout is read first and the grid is applied only for a collapsed Application group
   * @example const reapplication = this.reapplicationOf(receipt, false) // => 'apply' for a confirmed, unchanged layout
   */
  private reapplicationOf(
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
    onlyCollapsed: boolean,
  ): 'leave' | 'apply' | 'when-collapsed' {
    if (!this.isLayoutStillArranged(receipt)) return 'leave'
    if (!this.repairsOnlyCollapsedGroup(onlyCollapsed)) return 'apply'
    return receipt.panes.appColumn === undefined ? 'leave' : 'when-collapsed'
  }

  /**
   * Says whether the Application group of a receipt is a strip of its tab row in the layout the editor just reported; asked by {@link reapplyConfirmedLayout} in the turn that layout arrived.
   * @param layout - The answer of `vscode.getEditorLayout`.
   * @param receipt - The layout receipt whose Application column is looked at.
   * @returns `true` when the receipt has an Application column and {@link isCollapsedEditorGroup} finds its group collapsed.
   * @example this.isApplicationGroupCollapsed(layout, receipt)
   */
  private isApplicationGroupCollapsed(
    layout: unknown,
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
  ): boolean {
    return (
      receipt.panes.appColumn !== undefined &&
      isCollapsedEditorGroup(layout, receipt.panes.appColumn)
    )
  }

  /** Confirms the selected immutable source reached an active native tab before control or MCP reveal succeeds. @example this.sourceReady() */
  private sourceReady(): boolean {
    return (
      this.opened &&
      !this.closing &&
      !this.loading &&
      this.sourceRevision === this.revision &&
      vscode.window.tabGroups.all.some(
        (group) =>
          group.activeTab?.input instanceof vscode.TabInputText &&
          group.activeTab.input.uri.toString() === this.sourceUri?.toString(),
      )
    )
  }

  /**
   * Updates the Application pane only when the selected phase's bytes or mode change, preserving a historical panel across live ticks; {@link renderSelection} calls it for every render and refresh outside a recording.
   *
   * A followed live run is shown through its viewport lease, a selected capture as its page in the pane. When the learner closed the
   * pane of the followed run, its lease is released for good and the run ended with it: nothing is asked of that lease, and the reader
   * keeps one line that says so and what to do next until a pane exists again.
   *
   * @param message - The Study message of the selection to show.
   * @example this.presentApplication(message)
   */
  private presentApplication(message: StudyViewMessage): void {
    // A same-study Reload that is loading or failed still shows its browser replay: no Study selection is drawn in its Application pane (Cycle 0052 task 37).
    if (this.browserReplayShown()) return
    this.retitleApplicationAfterRecording()
    // A test replay's pane is one document per history; each later moment is posted into it (EN3).
    if (message.nodeHistoryApplication) {
      this.presentNodeHistoryApplication(
        message,
        message.nodeHistoryApplication,
      )
      return
    }
    const image = message.model.image
    const key = JSON.stringify([
      this.leaseId,
      message.model.selection,
      message.study?.terminal,
      message.loading,
      image?.status,
      image?.status === 'captured' ? image.hash : image?.reason,
      // The page counts the seconds by itself: it is written anew only when the run waits for something else.
      shownWaitOf(message),
    ])
    if (key === this.lastApplicationKey) return
    this.lastApplicationKey = key
    if (
      message.model.selection.follow &&
      !message.study?.terminal &&
      this.viewport
    ) {
      // The run's Application pane was closed: its released lease can show nothing, and a refusal reported from it would vanish at the render's end.
      if (!this.app) {
        this.report('application', new Error(APPLICATION_PANE_CLOSED_MESSAGE))
        return
      }
      const leaseId = this.leaseId,
        revision = this.revision
      void this.viewport
        .showLive(new AbortController().signal)
        .catch((error) => {
          if (
            leaseId === this.leaseId &&
            revision === this.revision &&
            !this.closing
          )
            this.report('reader', error)
        })
    } else if (this.app) {
      const html = capturedAppHtml(message)
      if (this.viewport) this.viewport.showHistory(html)
      else this.app.webview.html = html
    }
  }

  /**
   * Brings the Application pane to the front, building it again first when the learner closed it while a test replay is selected, so Show recorded output and Focus application show the selected moment's recorded output (DS7); called for the Study pane's `focus-app` action.
   * The reader's own entry ({@link open}) rebuilds the closed pane and draws the selected moment into it, after {@link ApplicationEditorGroup.prepareApplicationGroup} gave the pane a group of its own above the source's when the editor removed the emptied one. Outside a test replay a closed pane stays closed: a browser replay and a live run own their pane's lifecycle, and a browser recording that loads retires the selected test replay (D20), so no test replay is selected during one.
   * A browser replay whose Application stands behind another tab of its group (the learner dragged the recorded source's tab there) gets the Restore layout first, so the source's tab leaves the group, and then its committed moment again ({@link presentCommittedMomentAfterUncover}): the sentence of {@link ApplicationEditorGroup.assertApplicationReveal} names this action as a way out, and fronting the pane alone left the source behind it with the replay failed (Cycle 0161 native check). A live run, a test replay and an Application in front keep the plain reveal.
   * The recovery awaits the moment's frame ({@link presentCommittedMomentAfterUncover}); a tab the learner selected meanwhile (also one they went back from), and a click or key press of the learner in the text of the tab in front, keep the keyboard, so the Application is not revealed with it afterwards.
   * A Restore that leaves the Application behind a tab ({@link restoreLayoutOfCoveredApplication} answers `'still-covered'`, as after the learner chose a file in the Application's group while the Restore ran) ends the action there: its refusal stays shown, and the reveal below would put the Application back in front of the learner's choice.
   * @param fromPane - `true` for the Study pane's button, `false` for Codebook: Focus Application ({@link restoreLayoutForLearner}).
   * @example await this.focusApplication(false)
   */
  private async focusApplication(fromPane: boolean): Promise<void> {
    const restored = await this.restoreLayoutOfCoveredApplication(fromPane)
    // The refusal the Restore reported stays the answer: the learner's tab in front of the Application is not taken back by the reveal below.
    if (restored === 'still-covered') return
    // A tab the learner selected, or text the learner clicked into or typed in, while the frame was awaited keeps the keyboard: the reveal below would take it back.
    if (
      restored === 'uncovered' &&
      !(await this.presentCommittedMomentKeepingLearnersKeyboard())
    )
      return
    if (!this.app && this.selectedNodeHistory) {
      // With `workbench.editor.closeEmptyGroups` off the editor keeps the emptied Application group as the first one, and `open` puts the pane back into it (F137); otherwise the first group is the source's (the emptied one is gone), and `open` alone would rebuild the pane there as a second tab before the stop's source, with the Study arrangement unable to move it because its receipt already says `study`. The pane then gets a group of its own above the source's, as a live run's and a replay's does, and nothing else moves.
      const firstGroup = vscode.window.tabGroups.all.find(
        (group) => group.viewColumn === vscode.ViewColumn.One,
      )
      if (firstGroup?.tabs.length)
        await this.prepareApplicationGroup(undefined, undefined, true)
      await this.open()
    }
    this.revealPane(this.app, undefined, false)
    this.summarySurfaces.giveKeyboardToApplication()
  }

  /**
   * Shows the committed moment again after an uncover ({@link presentCommittedMomentAfterUncover}) and says whether the learner kept hold of the keyboard while its frame was awaited; called by {@link focusApplication} before it reveals the Application with the keyboard.
   *
   * The learner's input is a tab of the active group the learner selected at any moment of the wait, even one the learner went back from (the front tab, named as {@link PreparationKeyboard.frontTabOfActiveGroup} names it, differed at an editor report: {@link PreparationKeyboard.watchFrontTabSwitchOfActiveGroup}), or a click or key press in a text editor ({@link learnerWorkedInEditorAtMs}, which a click into the text of the tab already in front moves without changing any tab). Codebook's own reveals of the recovery keep the keyboard (`preserveFocus`) and move neither.
   *
   * @returns `true` when the learner did neither, so the Application may take the keyboard; `false` when the learner did either.
   * @throws A `PRESENTATION_UNAVAILABLE` {@link StudyError} when the frame does not finish presenting ({@link presentCommittedMomentAfterUncover}).
   * @example if (!(await this.presentCommittedMomentKeepingLearnersKeyboard())) return // the learner clicked into notes.ts meanwhile, or switched to it and back
   */
  private async presentCommittedMomentKeepingLearnersKeyboard(): Promise<boolean> {
    const learnerSignBefore = this.learnerWorkedInEditorAtMs,
      tabWatch = this.preparationKeyboard.watchFrontTabSwitchOfActiveGroup()
    try {
      await this.presentCommittedMomentAfterUncover()
      return (
        !tabWatch.didSwitch() &&
        this.learnerWorkedInEditorAtMs === learnerSignBefore
      )
    } finally {
      tabWatch.dispose()
    }
  }

  /**
   * Gives the Application pane its own title back once another writer takes its document after a browser replay retitled it, so the tab never names a recording over Live content or a test replay's output (Cycle 0052 task 4, N51-V4); called by {@link presentApplication} and {@link presentNodeHistoryApplication}. A live run's lease title and a parked recording's title are left as they are.
   * @example this.retitleApplicationAfterRecording()
   */
  private retitleApplicationAfterRecording(): void {
    if (this.app?.title === RECORDED_APPLICATION_PANE_TITLE)
      this.app.title = APPLICATION_PANE_TITLE
  }

  /**
   * Shows a selected test replay in the Application pane as one document per history and posts each later moment into it (EN3), so moving through the replay never reloads the page and the learner's scroll position, text selection and focus survive; called by {@link presentApplication} for every render and refresh, and by {@link publish} for every published change, while a test replay is selected.
   * The document is written again only for another history or another pane; an unchanged view's generation posts nothing. A hidden pane's restore copy follows the latest view ({@link BrowserViewport.updateHistory}).
   * @param message - The Study message whose test replay is shown.
   * @param view - Its Application view.
   * @example this.presentNodeHistoryApplication(message, message.nodeHistoryApplication)
   */
  private presentNodeHistoryApplication(
    message: StudyViewMessage,
    view: NodeTestApplicationView,
  ): void {
    const panel = this.app
    if (!panel) return
    const key = JSON.stringify([
      this.leaseId,
      'test-replay',
      message.nodeReplayProfile ?? 'node-test',
      message.nodeHistory?.header.studyId,
    ])
    // This runs inside catch and finally blocks and must not throw: the lease's panel can be disposed before its release is seen, and a write into it throws "Viewport lease is released" (F133). The pane is written again when it is next opened.
    try {
      this.retitleApplicationAfterRecording()
      if (key !== this.lastApplicationKey) {
        this.lastApplicationKey = key
        this.shownNodeHistoryApplicationGeneration = view.generation
        const html = this.applicationHtml(message)
        if (this.viewport) this.viewport.showHistory(html)
        else panel.webview.html = html
        return
      }
      if (view.generation === this.shownNodeHistoryApplicationGeneration) return
      this.shownNodeHistoryApplicationGeneration = view.generation
      this.postNodeHistoryOutput(panel, {
        type: 'node-history-output',
        generation: view.generation,
        view,
      })
      // The restore copy is written only if a replacement panel needs it, not at every moment.
      this.viewport?.updateHistory(() => this.applicationHtml(message))
    } catch {
      // Nothing to show a disposed pane.
    }
  }

  /**
   * Renders the Application pane's document for the selected moment with the learner's reading of a test replay's output (D22); the one place that writes it, so every document of a replay (a presentation change, a Retry, a restore copy) opens where the learner was.
   * @param message - The Study message whose selection the pane shows.
   * @returns The document.
   * @example this.app.webview.html = this.applicationHtml(this.message())
   */
  private applicationHtml(message: StudyViewMessage): string {
    const studyId = message.nodeHistory?.header.studyId
    return this.summarySurfaces.completePage(
      capturedAppHtml(
        message,
        studyId === undefined
          ? undefined
          : this.nodeOutputReadings.get(studyId),
      ),
    )
  }

  /**
   * Posts a view into the Application document and, when the webview did not take it (not live, reloading) or refused it, forgets that the generation was shown, so the next publish posts it again and the pane does not stay on an older moment until the moment changes (F152).
   * A hidden pane that did not take the message reloads from its restore copy and asks for the current view itself ({@link receiveApplicationMessage}), so nothing is posted again for it.
   * @param panel - The Application pane the update is for.
   * @param update - The update.
   * @example this.postNodeHistoryOutput(panel, { type: 'node-history-output', generation: 3, view })
   */
  private postNodeHistoryOutput(
    panel: vscode.WebviewPanel,
    update: NodeTestOutputUpdate,
  ): void {
    const forget = (): void => {
      if (
        this.app === panel &&
        this.shownNodeHistoryApplicationGeneration === update.generation
      )
        this.shownNodeHistoryApplicationGeneration = undefined
    }
    void Promise.resolve(panel.webview.postMessage(update)).then(
      (delivered) => {
        if (!delivered && panel.visible) forget()
      },
      forget,
    )
  }

  /**
   * Takes what the Application pane's document tells the host (D22, F141): the learner's follow choice and scroll anchor, which are filed under the replay, and the document's ready message, which is answered with the current view and reading when the document's is older (VS Code reloaded the page in place from an earlier write) or its follow choice differs.
   * @param panel - The Application pane that posted the message.
   * @param message - The message as the webview posted it; anything but the document's reports is ignored.
   * @example panel.webview.onDidReceiveMessage((message) => this.receiveApplicationMessage(panel, message))
   */
  private receiveApplicationMessage(
    panel: vscode.WebviewPanel,
    message: unknown,
  ): void {
    const report = readNodeTestOutputReport(message)
    // A document of a replay that is no longer selected has nothing to report.
    if (
      this.app !== panel ||
      !report ||
      report.history !== this.selectedNodeHistory?.header.studyId
    )
      return
    if (report.type === 'node-history-output-state') {
      this.nodeOutputReadings.set(report.history, {
        follow: report.follow,
        ...(report.anchor ? { anchor: report.anchor } : {}),
      })
      return
    }
    const view = this.nodeHistoryApplicationMemo?.view
    const reading = this.nodeOutputReadings.get(report.history) ?? {
      follow: true,
    }
    // A current document that follows as the host's reading does needs nothing; one that reads away from the end gets the host's anchor too, as VS Code may have reloaded it from an earlier write whose anchor the learner has scrolled away from since (F343).
    if (
      !view ||
      (report.generation >= view.generation &&
        report.follow === reading.follow &&
        (reading.follow || !reading.anchor))
    )
      return
    this.shownNodeHistoryApplicationGeneration = view.generation
    this.postNodeHistoryOutput(panel, {
      type: 'node-history-output',
      generation: view.generation,
      view,
      reading,
    })
  }

  /** Forwards to {@link ApplicationEditorGroup.prepareApplicationGroup}, where this member's body stands; the tests read, call or replace it here. */
  private prepareApplicationGroup(
    ...args: Parameters<ApplicationEditorGroup['prepareApplicationGroup']>
  ): ReturnType<ApplicationEditorGroup['prepareApplicationGroup']> {
    return this.applicationEditorGroup.prepareApplicationGroup(...args)
  }

  /**
   * Reconciles a parked owner for {@link ApplicationEditorGroup.prepareApplicationLayout} before it chooses reuse or a fresh allocation.
   * @param parked - The owner captured before any pending allocated-group retirement.
   * @param signal - Cancellation of this explicit entry.
   * @param assertCurrent - Rejects newer entry/lifetime intent after accepted retirement drains.
   * @returns The manually placed App, or undefined after releasing only its borrowed ownership receipt.
   * @throws When another owner replaces this one or manual placement cannot be confirmed.
   * @example const panel = await this.prepareParkedApplication(parked, signal, assertCurrent)
   */
  private async prepareParkedApplication(
    parked: NonNullable<StudyWorkspace['applicationGroup']>,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<vscode.WebviewPanel | undefined> {
    if (parked.retiringIdentity)
      await this.retireEmptyOwnedGroup(parked.retiringIdentity)
    assertCurrent()
    if (this.applicationGroup !== parked)
      throw new Error('Application ownership changed before reentry.')
    if (parked.manual && this.app) {
      const panel = this.app,
        grid = await this.readMainEditorGrid(signal, assertCurrent)
      grid.assertUnchanged()
      assertCurrent()
      this.applicationEditorGroup.rememberManualApplication(parked, panel, grid)
      return panel
    }
    this.applicationGroup = undefined
    return undefined
  }

  /** Claims an active owned output-terminal group as {@link applicationGroup} while its live terminal (and optionally existing Application tab) occupies it. */
  private claimAdoptedTerminalApplication(
    identity: symbol,
    count: number,
  ): void {
    const currentGroup =
      this.outputTerminalColumn.findTabGroupByIdentity(identity)
    if (!currentGroup)
      throw new Error(
        'The output terminal group disappeared before Study could adopt it.',
      )
    this.applicationGroup = { identity, layout: undefined, count }
  }

  /** Disposes and clears {@link initialAppPlacement} only when it belongs to `panel`; called by {@link disposeFailedAdoptedAppPanel}. */
  private clearInitialAppPlacementIfOwned(panel: vscode.WebviewPanel): void {
    const placement = this.initialAppPlacement
    if (placement?.panel !== panel) return
    placement.registration?.dispose()
    this.initialAppPlacement = undefined
  }

  /** Disposes an Application panel created during a failed terminal-group adoption without closing the active output-terminal group, mirroring {@link retireFailedApplicationPreparation}. */
  private async disposeFailedAdoptedAppPanel(
    createdPanel: vscode.WebviewPanel | undefined,
  ): Promise<void> {
    if (!createdPanel) return
    this.clearInitialAppPlacementIfOwned(createdPanel)
    this.applicationPreparationSource = undefined
    this.replayApplicationCovered = false
    if (this.app === createdPanel) this.app = undefined
    this.placementReport.disposePane(createdPanel)
    await this.workspaceClosing
      .closedPanesGone('codebook.scopedBrowser')
      .catch(() => undefined)
  }

  /** Restores {@link applicationGroup}, disposes any newly created panel, and re-locks Column 1 when terminal-group adoption fails mid-flight. */
  private async rollbackFailedTerminalAdoption(
    identity: symbol,
    previousAppGroup: StudyWorkspace['applicationGroup'],
    createdPanel: vscode.WebviewPanel | undefined,
    needsRelock: boolean,
  ): Promise<void> {
    await this.disposeFailedAdoptedAppPanel(createdPanel)
    if (this.applicationGroup?.identity === identity)
      this.applicationGroup = previousAppGroup
    if (needsRelock)
      await this.outputTerminalColumn.relockAfterAbortedUnlock(identity, false)
  }

  /**
   * Makes room for a run that is about to start, whatever the reader shows; {@link StudyService} calls it first in every profile's preparation.
   * Why: a learner who asks the next question is done with the replay, and a start used to be refused until the chat had called codebook_return_current (seen natively). The replay's position is saved, as at a Close.
   * @param needsReader - `true` for a run whose captures the reader shows (a browser run): the reader opens, or leaves what it shows, for the current run ({@link showBrowserRun}). `false` for every other run, which shows itself in the editor: a replay closes with all it opened, and any other place of the reader stays as it is.
   * @returns Once the reader is ready for the run. A run that needs no reader goes on when the editor keeps a tab of the replay, which the learner is told ({@link WorkspaceClosing.tellTabsKeptAtRunStart}).
   * @throws What the return to the current run throws, for a run that needs the reader.
   * @example await workspace.makeWayForRun(false) // a Bash script starts: the open replay, its tabs, its debug session and its panel are gone
   */
  async makeWayForRun(needsReader: boolean): Promise<void> {
    // A replay the learner chose a moment ago is older than this question, also while it opens nothing yet.
    const wasReplayOpening = this.replayOpening.isEntryUnderWay()
    this.supersedeReplayEntries()
    if (needsReader) {
      await this.closingPromise
      return this.showBrowserRun()
    }
    // The learner's own Close tells them why it failed; the run goes on.
    await this.closingPromise?.catch(() => undefined)
    try {
      if (wasReplayOpening || this.standsWithoutRun()) await this.close(true)
      // The learner may have closed the replay's tabs one by one, and left its panel.
      else await this.closeReplayPanel('run')
      if (!this.opened) await this.letClosedStudyGo()
    } catch (error) {
      this.report('layout', error)
    }
  }

  /**
   * Lets go of what a closed reader still holds, for a run that needs no reader; the last step of {@link makeWayForRun}.
   * Why: a bottom panel that stays open went on showing the ended replay, its title and its exit code, during and after the next run (seen natively). It shows the present run or "No study is open" instead. The replay stays saved with its position.
   * @returns Once no replay and no saved study is selected.
   * @example await this.letClosedStudyGo()
   */
  private async letClosedStudyGo(): Promise<void> {
    this.leavePlayback()
    await this.retireNodeHistorySelection()
    // An earlier page run's study would come back with the next refresh.
    this.activeArchive = undefined
    this.selectedArchive = undefined
    this.selection = { ...NO_STUDY_SELECTION }
    this.publish()
  }

  /**
   * Arranges the reader for a browser run that is about to start: the Application left, the source right, the chat beside them, and nothing of an older study; the half of {@link makeWayForRun} for a run the reader shows.
   * Why the start does it: a chat that opened the Study first stood it on Overview as a third column, where it stayed through the whole run, and the older study's last picture filled the Application until the new page came (both seen natively).
   * @returns Once the reader is arranged. A closed reader that cannot be opened stays closed, as the run prepares its own Application pane; the reason stands on the layout line.
   * @throws What {@link returnCurrentSelection} throws for an open reader that cannot leave what it shows.
   * @example await this.showBrowserRun()
   */
  private async showBrowserRun(): Promise<void> {
    const isArranged = this.isArrangedForRun()
    if (!isArranged) await this.returnCurrentSelection('agent')
    try {
      if (!this.opened) await this.open(undefined, 'presentation', false, true)
      // The run has its own study by now, still without a picture.
      else if (isArranged) await this.refresh()
    } catch (error) {
      this.report('layout', error)
    }
  }

  /**
   * Says whether the open reader stands in the live arrangement and follows the current run; asked by {@link showBrowserRun} before it moves any pane.
   * @returns `false` for a closed reader, a replay, a saved study and the Study pane on any tab.
   * @example this.isArrangedForRun() // => true for the second run of one question
   */
  private isArrangedForRun(): boolean {
    const { state, reader } = this.presentationState()
    return (
      state === 'open' && reader.followingCurrentRun && this.liveComposition
    )
  }

  /**
   * Says whether the reader is open only for something a new run ends: a replay of either family, also one that is still opening, or the live panes that a Return to the current run prepared and no run has used; asked by {@link makeWayForRun}.
   * @returns `false` for a closed reader, for the Study pane, and for the panes of an earlier page run.
   * @example this.standsWithoutRun() // => true while a Bash script's replay is shown
   */
  private standsWithoutRun(): boolean {
    if (!this.opened) return false
    return (
      this.recordingActive ||
      this.testReplayHoldsComposition() ||
      this.browserReplayShown() ||
      (this.liveComposition && this.liveCompositionRequest !== undefined)
    )
  }

  /**
   * Ends what a replay opened outside the editor's groups when the replay is left: its bottom panel and its debug session, which stood in Call Stack as "Not recorded at this moment" with no replay open (seen natively). The one place every way out of a replay goes through: {@link close}, {@link returnCurrentSelection}, and the Study's own tabs.
   * @param leaver - Who leaves the replay.
   * @returns Once no historical debugger is left.
   * @example await this.endReplayViews('learner')
   */
  private async endReplayViews(
    leaver: PresentationRequester | 'run',
  ): Promise<void> {
    await this.closeReplayPanel(leaver)
    const left = this.replayDebuggers.current
    if (left) void this.replayDebuggers.retire(left)
    await this.replayDebuggers.retired()
  }

  /**
   * Keeps whether the bottom panel is a replay's for the window after a reload, which brings the panel back without saying who opened it; called by {@link replayPanel}.
   * A storage that fails costs only that: the panel then stays open as the learner's.
   * @param isReplays - The claim; one that is kept already is not written again.
   * @example this.keepReplayPanelClaim(true)
   */
  private keepReplayPanelClaim(isReplays: boolean): void {
    const store = this.context.workspaceState
    if ((store.get<unknown>(REPLAY_PANEL_CLAIM_KEY) === true) === isReplays)
      return
    void store
      .update(REPLAY_PANEL_CLAIM_KEY, isReplays || undefined)
      .then(undefined, () => undefined)
  }

  /** Asks the Application pane, which stands above the bottom panel, how high it is drawn; read by {@link replayPanelHeight} and, without the window's height, by {@link replayPanel}. @example await this.readApplicationSize() // => { heightPx: 540, windowPx: 1_080 } */
  private async readApplicationSize(): Promise<PaneSize | undefined> {
    return this.app && readWebviewSize(this.app, PANE_HEIGHT_READ_TIMEOUT_MS)
  }

  /**
   * Notes whether the bottom panel's Codebook view has the keyboard, as its page reports; called by {@link PaneMessages.notePaneFocus}. A replay's panel that a reload brought back becomes the learner's once they work in it while no replay is shown, so no later run or return closes it.
   * @param isFocused - What the page reported.
   * @example this.noteMomentsKeyboard(true) // Return to current pause pressed there leaves the panel open
   */
  private noteMomentsKeyboard(isFocused: boolean): void {
    this.momentsReportsKeyboard = isFocused
    if (isFocused && !this.showsReplay()) this.replayPanel.yieldRestored()
  }

  /**
   * Closes the bottom panel a replay opened for its controls; every other panel stays, as goal version 16 asks. The height Codebook gave the panel goes back first ({@link ReplayPanelHeight}), also in a panel that stays.
   * The editor gives its active group the keyboard when it hides the panel, and a key typed for the chat would then change the learner's file. So a chat gets the keyboard back in the same batch of editor commands, and the panel stays where nothing tells which command that is ({@link chatFocusBesidePanel}). A learner who leaves the replay by a control of their own is in the editor already.
   * @param leaver - Who leaves the replay.
   * @returns Once the panel is closed or stays; never rejects, as the replay is left under an open panel too.
   * @example await this.closeReplayPanel('run')
   */
  private async closeReplayPanel(
    leaver: PresentationRequester | 'run',
  ): Promise<void> {
    try {
      if (this.disposed) return
      const closes = await this.replayPanel.isStillReplays()
      if (!closes && !this.replayPanelHeight.isOwed()) return
      const chatFocus =
        leaver === 'learner' ? [] : await this.chatFocusBesidePanel()
      if (closes && chatFocus !== 'unknown')
        await this.replayPanelHeight.giveBack([
          CLOSE_BOTTOM_PANEL_COMMAND,
          ...chatFocus,
        ])
      else await this.replayPanelHeight.giveBackAtEnd(chatFocus)
    } catch (error) {
      this.report('layout', error)
    }
  }

  /**
   * Names what gives the keyboard back to the chat that started a run, after the bottom panel closed; asked by {@link closeReplayPanel}.
   * @returns
   * - No command when the learner is known to work in the active editor, or VS Code's chat is the tab in front there: that group gets the keyboard anyway
   * - The chat's own command in Cursor; elsewhere the focus of the secondary side bar, where the chat stands in front of the replay's Learning summary
   * - `'unknown'` while the learner uses the panel itself, while the Learning summary is still in front of that bar, beside another extension's page in front of the editor (Claude Code can stand there), and once a side bar closed since the summary showed: the command would open that bar again and take the keyboard from the chat
   * @example await this.chatFocusBesidePanel() // => ['workbench.action.focusAuxiliaryBar'] in VS Code after the learner went back to the chat
   */
  private async chatFocusBesidePanel(): Promise<string[] | 'unknown'> {
    if (this.momentsReportsKeyboard) return 'unknown'
    // Only the learner's own click or key counts here: the recorded source, which a replay puts in front by itself, goes with the replay ({@link PreparationKeyboard.knowsLearnersPlace} would take it for the learner's place).
    if (
      vscode.window.activeTextEditor &&
      this.pauseKeyboard.learnerWorksInActiveEditor()
    )
      return []
    if (this.isCursorHost()) {
      const command = await this.chatFocusCommand()
      return command ? [command] : 'unknown'
    }
    return this.sideBarFocusForChat()
  }

  /**
   * Names what gives the keyboard back to a chat outside Cursor; the part of {@link chatFocusBesidePanel} for the editors whose chat has no focus command Codebook could look up.
   * @returns What {@link chatFocusBesidePanel} answers.
   * @example await this.sideBarFocusForChat() // => [] while VS Code's chat is the editor tab in front
   */
  private async sideBarFocusForChat(): Promise<string[] | 'unknown'> {
    const inFront = vscode.window.tabGroups.activeTabGroup.activeTab?.input
    if (isChatEditorTabInput(inFront, Reflect.get(vscode, 'TabInputChat')))
      return []
    // After a window reload the editor has not asked for the summary yet, which it does as soon as it shows it: something else is in front of that bar.
    return this.summaryView?.visible ||
      this.isOtherExtensionsPage(inFront) ||
      (await this.hasSideBarClosedSinceSummary())
      ? 'unknown'
      : [FOCUS_SECONDARY_SIDE_BAR_COMMAND]
  }

  /** Says whether a tab shows a page of another extension; asked by {@link chatFocusBesidePanel}. @param input - The tab's input. @example this.isOtherExtensionsPage(tab.input) // => true for Claude Code opened in a tab */
  private isOtherExtensionsPage(input: unknown): boolean {
    return (
      input instanceof vscode.TabInputWebview &&
      !this.isCodebookPaneInput(input)
    )
  }

  /**
   * Notes how wide the editor area is while a replay's Learning summary stands in front of its side bar; called by {@link showLearningSummary}, for {@link hasSideBarClosedSinceSummary}.
   * @param isInFront - `false` for a summary that waits behind the chat, which says nothing of the bar.
   * @example await this.noteWidthBesideSummary(true)
   */
  private async noteWidthBesideSummary(isInFront: boolean): Promise<void> {
    this.widthBesideSummaryPx = isInFront
      ? await this.maximizedRead.readEditorAreaWidthPx()
      : undefined
  }

  /**
   * Notes that width again once an open has brought Run and Debug forward, which opens a side bar the learner had closed; called by {@link ReplayOpenIntents}. Without it, the width of the bar the learner closes later is measured against an editor area that was wider.
   * @example this.renewWidthBesideSummary()
   */
  private renewWidthBesideSummary(): void {
    if (this.widthBesideSummaryPx === undefined) return
    // The replay's moment does not wait for it.
    void this.noteWidthBesideSummary(Boolean(this.summaryView?.visible)).catch(
      (error: unknown) => this.report('layout', error),
    )
  }

  /**
   * Says whether a side bar closed since the replay's Learning summary stood in one: no API names the open bars, but the editor area gets as much wider as the bar was ({@link MaximizedRead.hasSideBarGain}). Asked by {@link chatFocusBesidePanel}.
   * @returns `false` without a measured width, as after a window reload.
   * @example await this.hasSideBarClosedSinceSummary() // => true after View: Hide Secondary Side Bar
   */
  private async hasSideBarClosedSinceSummary(): Promise<boolean> {
    return (
      this.widthBesideSummaryPx !== undefined &&
      this.maximizedRead.hasSideBarGain(
        await this.maximizedRead.readEditorAreaWidthPx(),
        this.widthBesideSummaryPx,
      )
    )
  }

  /**
   * Gives the left column to a replay that is being shown, from the output of a run that is over, and a page to its new pane ({@link giveNewPaneItsPage}); called by {@link ReaderEntry.enterComposition} once the replay's Application has its place, and by {@link showLearningSummary} for a replay that stood already.
   * @param isReplay - Whether it is a replay that is shown; a live run's or the Study's own panes leave the output alone.
   * @example await this.giveColumnToShownReplay(this.summaryComposition)
   */
  private async giveColumnToShownReplay(isReplay: boolean): Promise<void> {
    if (!isReplay) return
    this.giveNewPaneItsPage()
    await this.keptOutputs.closeAll()
  }

  /**
   * Writes the loading page into an Application pane that has no page yet, or in Cursor a page without room for the Learning summary; called by {@link giveColumnToShownReplay} as soon as a replay's pane has its place.
   * Why: the replay's own page is written only once its history is read, after the bottom panel came. The panel's proof asks the pane above for its height before that ({@link replayPanel}), and an empty pane cannot answer: the controls came 1.5 s late, and the panel stayed open after the replay (measured in VS Code 1.151.1). Written this early, the page loads while the rest of the replay is arranged.
   * Any other pane keeps its page, whose script answers as well.
   * @example this.giveNewPaneItsPage() // the pane reads "Loading selected observation…" until the replay's output comes
   */
  private giveNewPaneItsPage(): void {
    if (!this.app || !this.summarySurfaces.needsPage(this.app.webview.html))
      return
    this.showLoadingApplication()
  }

  /**
   * Writes the page of a loading replay into the Application pane, which says what the replay waits for while it waits for the learner's press; called by {@link giveNewPaneItsPage}, and by {@link AwaitedReplay} as that wait begins and as it ends.
   * @throws When the lease of an ended run's pane was released before the reader heard of it.
   * @example this.showLoadingApplication() // the pane reads "Loading selected observation…"
   */
  private showLoadingApplication(): void {
    if (!this.app) return
    const page = this.applicationHtml({
      ...this.message(),
      nodeHistoryApplication: undefined,
      loading: true,
    })
    // Whatever is shown next is written again, also when the replay does not open.
    this.lastApplicationKey = undefined
    // The viewport of a run whose page still stands keeps what it wrote last, so the page goes through it.
    if (this.viewport && this.app.webview.html) this.viewport.showHistory(page)
    else this.app.webview.html = page
  }

  /**
   * Opens the replay of a chat that waits for the learner, as the press on the notice does; called for the button of each pane and for the status bar's entry ({@link OPEN_AWAITED_REPLAY_COMMAND}).
   * @param studyId - The study the pressed button named; left out by the status bar.
   * @returns `false` when no such replay waits any more: nothing opens then.
   * @example workspace.openAwaitedReplay() // => true, once
   */
  openAwaitedReplay(studyId?: StudyId): boolean {
    return this.awaitedReplay.press(studyId)
  }

  /**
   * Closes the output of an ended run before a replay's Application gets a column of its own, because that output's column cannot become the Application's: the learner opened a column left of it, moved it or renamed its tab; called by {@link ApplicationEditorGroup.runApplicationPreparation} before the layout queue, which the closing needs itself.
   * Why first: closed after the new column came, the output's column went while the columns' widths were set, and the editor made an empty one in its place.
   * @example await this.letMovedOutputGoForReplay() // an output in the first column stays for {@link OutputTerminalColumn.adoptOutputTerminalGroupForApplication}
   */
  private async letMovedOutputGoForReplay(): Promise<void> {
    if (
      this.showsReplay() &&
      !this.outputTerminalColumn.activeOwnedOutputTerminalGroupForStudy()
    )
      await this.keptOutputs.closeAll()
  }

  /**
   * Gives the left column back to a replay that stood there before a run, as soon as the learner moves the replay: the run's kept output stands in front of the recorded application; called for every replay control of the panes.
   * @param control - The pane message's type; one that moves no replay ({@link CONTROLS_THAT_MOVE_NO_REPLAY}) leaves the output to the learner who reads it.
   * @example void this.giveColumnToMovedReplay('node-history-step')
   */
  private async giveColumnToMovedReplay(control: string): Promise<void> {
    if (!CONTROLS_THAT_MOVE_NO_REPLAY.has(control))
      await this.keptOutputs.closeAll()
  }

  /** Focuses main group 1, runs `workbench.action.newGroupLeft`, and identifies the newly created left column before locking or populating it. */
  private async insertUnlockedLeftGroup(
    mainGroupCount: number,
    originals: readonly {
      identity: symbol | undefined
      column: vscode.ViewColumn
      isEmpty: boolean
    }[],
    assertCurrent: () => void,
    cancelEntryFocusReturn?: () => void,
  ): Promise<{
    group: vscode.TabGroup
    identity: symbol
    hasClosedFirstOriginal: boolean
    sourceFocusTookKeyboard: boolean
  }> {
    const sourceFocus = await this.focusApplicationSourceGroup(
        mainGroupCount,
        assertCurrent,
        cancelEntryFocusReturn,
      ),
      sourceFocusTookKeyboard = sourceFocus.tookKeyboard
    this.applicationGroupChange = { kind: 'insert' }
    try {
      sourceFocus.assertRetained()
      await this.executeEditorCommand('workbench.action.newGroupLeft')
    } finally {
      sourceFocus.dispose()
      this.applicationGroupChange = undefined
    }
    const created = this.applicationEditorGroup.newApplicationGroup(originals)
    return { ...created, sourceFocusTookKeyboard }
  }

  /**
   * Inserts the output's left column while another window or app has the focus: the first group is the active one already, so no focus command runs; the half of {@link OutputTerminalColumn.allocateOutputTerminalGroup} for {@link OutputTerminalColumn.reachesOutputColumnWithoutFocus}.
   * @param originals - The groups as they stood before.
   * @param assertCurrent - The queue's check that the reservation is still current.
   * @returns What {@link insertUnlockedLeftGroup} returns; the keyboard is never taken.
   * @throws What {@link OutputTerminalColumn.assertOutputColumnInReach} throws, also for a window that lost the focus only after the reservation began: in Cursor the group would come beside the chat. What {@link ApplicationEditorGroup.newApplicationGroup} throws when the editor added no group.
   * @example const { identity } = await this.insertLeftGroupWithoutFocus(originals, assertCurrent)
   */
  private async insertLeftGroupWithoutFocus(
    originals: Parameters<StudyWorkspace['insertUnlockedLeftGroup']>[1],
    assertCurrent: () => void,
  ): ReturnType<StudyWorkspace['insertUnlockedLeftGroup']> {
    await this.outputTerminalColumn.assertOutputColumnInReach()
    assertCurrent()
    this.applicationGroupChange = { kind: 'insert' }
    try {
      await this.executeEditorCommand('workbench.action.newGroupLeft')
    } finally {
      this.applicationGroupChange = undefined
    }
    return {
      ...this.applicationEditorGroup.newApplicationGroup(originals),
      sourceFocusTookKeyboard: false,
    }
  }

  /** Creates a right-hand source group via `workbench.action.newGroupRight` when Close All Editors left the terminal group as the sole main group beside Cursor's separate chat part. */
  private async createOutputTerminalStopDestination(
    state: {
      readonly identity: symbol
      readonly onlyEditorPart: boolean
      mainGroupCount: number
    },
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<boolean> {
    if (!this.outputTerminalColumn.needsRightStopDestinationGroup(state))
      return false
    const focused = await this.outputTerminalColumn.focusTabGroupByIdentity(
      state.identity,
      signal,
      assertCurrent,
      !state.onlyEditorPart,
    )
    if (!focused.active) return false
    const groupsBefore = vscode.window.tabGroups.all.length
    await this.executeEditorCommand('workbench.action.newGroupRight')
    assertCurrent()
    const createdMain = vscode.window.tabGroups.all.length === groupsBefore + 1
    if (createdMain) {
      state.mainGroupCount++
      // The refreshed count, not one more than the kept one: a column the learner closed since the reservation is still in that one.
      if (this.applicationGroup?.identity === state.identity)
        this.applicationGroup.count = state.mainGroupCount
      const rightGroup = this.outputTerminalColumn.mainSourceGroupRightOf(
        vscode.ViewColumn.One,
        state.mainGroupCount,
      )
      this.outputTerminalColumn.rememberOutputTerminalStopDestination(
        rightGroup,
      )
    }
    return createdMain
  }

  /** Serializes owned output-terminal and close-time group retirement on {@link arranging} without aborting on `StudyWorkspace.close()` or `repositoryNavigation` changes (`allowDisposed` lets `dispose()`'s own `close()` drain and retire groups). */
  private async withRetirementQueue<Result>(
    operation: (assertNotDisposed: () => void) => Promise<Result>,
    allowDisposed = false,
  ): Promise<Result> {
    const assertActive = (): void =>
      this.outputTerminalColumn.assertRetirementQueueActive(allowDisposed)
    assertActive()
    while (this.arranging) {
      await this.arranging.catch(() => undefined)
      assertActive()
    }
    const pending = (this.arranging = operation(assertActive))
    try {
      return await pending
    } finally {
      if (this.arranging === pending) this.arranging = undefined
    }
  }

  /**
   * Runs the commands of {@link RunStopFiles.prepareStopFileDestination}: focuses the learner's group beside the Application by its column, or creates one below a lone Application group; a column without a focus command and a main editor with more groups than the Application's run nothing.
   * @param panel - The new Application pane.
   * @param signal - The run's cancellation, checked after each await and right before the group is created.
   * @param assertCurrent - Rejects a superseded preparation at the same points.
   * @throws What the editor's command throws, the error of a group that did not appear, the refusal to create the group once the keyboard left the Application's group (the command would split the part that holds the keyboard), the signal's reason when cancelled, and what `assertCurrent` throws.
   * @example await this.focusOrCreateStopFileDestination(panel, signal, assertCurrent) // runs workbench.action.focusSecondEditorGroup
   */
  private async focusOrCreateStopFileDestination(
    panel: vscode.WebviewPanel,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<void> {
    const applicationColumn = this.runStopFiles.viewColumnOf(panel)
    if (applicationColumn === undefined) return
    const destination =
      this.runStopFiles.sourceGroupAfterApplication(applicationColumn)
    const command = focusEditorGroupCommand(
      destination?.viewColumn ?? applicationColumn,
    )
    // The editor has no focus command past its eighth group: such a destination stays as it is.
    if (!command) return
    await this.executeEditorCommand(command)
    this.stopFileDestinationFocuses++
    signal?.throwIfAborted()
    assertCurrent()
    if (destination) return
    // No destination: only a main editor that holds the Application's group alone gets one, below it, from the group that now holds the keyboard.
    const layout = await this.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    // A cancelled or superseded preparation creates no group.
    signal?.throwIfAborted()
    assertCurrent()
    if (editorLayoutGroupCount(layout) !== 1) return
    const applicationIdentity = this.applicationGroup?.identity
    if (!applicationIdentity) return
    const applicationGroupActive = (): boolean =>
      this.editorGroupIdentities.get(vscode.window.tabGroups.activeTabGroup) ===
      applicationIdentity
    // The editor may name the focused group only after its command answered (N55-F4 H2-b).
    if (!applicationGroupActive())
      await this.waitForLateGroupActivation(applicationIdentity, signal)
    signal?.throwIfAborted()
    assertCurrent()
    // The command splits the active part's active group: after the learner went to the chat, the chat's part would get the group and the main editor none (Cycle 0134 review).
    if (!applicationGroupActive())
      throw new Error(
        'The keyboard left the Application’s group before a group for the run’s stop files was created beside it; no group was created.',
      )
    const groupsBefore = vscode.window.tabGroups.all.length
    await this.executeEditorCommand('workbench.action.newGroupRight')
    if (vscode.window.tabGroups.all.length !== groupsBefore + 1)
      throw new Error(
        'The editor did not create a group beside the Application for the run’s stop files.',
      )
    // The group is one of the main editor's: the destination check of {@link RunStopFiles.sourceGroupAfterApplication} counts it.
    if (this.applicationGroup) this.applicationGroup.count++
    this.runStopFiles.rememberCreatedStopFileDestination()
  }

  /**
   * Tells the learner, once in an editor session, where the keyboard is after a preparation in the only editor part gave it back to nobody; called by {@link PreparationKeyboard.settleKeyboardBesideChatView} in place of a return to a file or a pane the learner is not known to work in.
   * @param tookKeyboard - Whether the preparation focused an editor group itself: the new Application group has the keyboard then ({@link APPLICATION_GROUP_TOOK_KEYBOARD_MESSAGE}). Otherwise that group has it only if the editor area had it, which nothing proves, and a view keeps it ({@link APPLICATION_GROUP_MAY_HAVE_KEYBOARD_MESSAGE}).
   * @example this.tellPreparedApplicationKeyboard(true) // VS Code, the learner's file was the active editor of the second group
   */
  private tellPreparedApplicationKeyboard(tookKeyboard: boolean): void {
    const told = tellKeyboardNoticeOnce(
      'preparation',
      tookKeyboard
        ? APPLICATION_GROUP_TOOK_KEYBOARD_MESSAGE
        : APPLICATION_GROUP_MAY_HAVE_KEYBOARD_MESSAGE,
    )
    // Told once already: an agent's selection that made this preparation says it in its own words (row 640).
    if (!told) this.untoldPreparationKeyboard = tookKeyboard
  }

  /**
   * Tells the learner, once in an editor session, where an agent's Study selection that entered a replay or a live run left the keyboard, when its Application preparation left it in the new group and the preparation's own sentence stayed untold, told once in the session already ({@link AGENT_SELECTION_APPLICATION_KEYBOARD_MESSAGES}, row 640); called by {@link PresentationChange.answerEnteredComposition} once that entry is confirmed. The note of the untold preparation is used up either way.
   * @param requester - Who asked for the selection; the learner's own selection tells nothing.
   * @example this.tellUntoldSelectionKeyboard('agent') // "Codebook arranged the Study workspace an agent asked for with its Application pane in a new editor group. If you were typing in a file …"
   */
  private tellUntoldSelectionKeyboard(requester: PresentationRequester): void {
    const untold = this.untoldPreparationKeyboard
    this.untoldPreparationKeyboard = undefined
    if (requester !== 'agent' || untold === undefined) return
    tellKeyboardNoticeOnce(
      'agentSelectionApplication',
      AGENT_SELECTION_APPLICATION_KEYBOARD_MESSAGES[
        untold ? 'took' : 'mayHave'
      ],
    )
  }

  /**
   * Keeps for the end of an agent's Live Return the sentence {@link PreparationKeyboard.settleKeyboardBesideChatView} would tell now: that end gives the remembered tab (VS Code's chat editor tab, a chat of another editor part) its keyboard back, and tells it only when the tab gets nothing ({@link tellOwedPreparationNotice}, row 625). Asked by {@link PreparationKeyboard.returnPreparationFocus}.
   * @param preparation - What the Return's Application preparation knows of the editor parts and of its own focus.
   * @param knowsLearnersPlace - Whether the learner was known to work where the keyboard was.
   * @example this.owePreparationNotice({ onlyEditorPart: true, forAgentRun: true, tookKeyboard: true, ownedByReturn: true }, false) // preparationNoticeOwed => true
   */
  private owePreparationNotice(
    preparation: PreparedApplicationFocus,
    knowsLearnersPlace: boolean,
  ): void {
    this.preparationNoticeOwed =
      preparation.onlyEditorPart && !knowsLearnersPlace
        ? preparation.tookKeyboard
        : undefined
  }

  /**
   * Tells the sentence an agent's Live Return owes when its end gave the remembered tab nothing back ({@link owePreparationNotice}); called by {@link finishCurrentReturn}.
   * @example this.tellOwedPreparationNotice() // the Application's group has the keyboard, told once
   */
  private tellOwedPreparationNotice(): void {
    const owed = this.preparationNoticeOwed
    this.preparationNoticeOwed = undefined
    if (owed !== undefined) this.tellPreparedApplicationKeyboard(owed)
  }

  /** Forwards to {@link PreparationKeyboard.knowsLearnerTypesInActiveEditor}, where this member's body stands; other modules and the tests call it here. */
  knowsLearnerTypesInActiveEditor(
    ...args: Parameters<PreparationKeyboard['knowsLearnerTypesInActiveEditor']>
  ): ReturnType<PreparationKeyboard['knowsLearnerTypesInActiveEditor']> {
    return this.preparationKeyboard.knowsLearnerTypesInActiveEditor(...args)
  }

  /** Forwards to {@link PreparationKeyboard.studyPaneKeyboardColumn}, where this member's body stands; other modules and the tests call it here. */
  studyPaneKeyboardColumn(
    ...args: Parameters<PreparationKeyboard['studyPaneKeyboardColumn']>
  ): ReturnType<PreparationKeyboard['studyPaneKeyboardColumn']> {
    return this.preparationKeyboard.studyPaneKeyboardColumn(...args)
  }

  /** Forwards to {@link PreparationKeyboard.knowsLearnersPlace}, where this member's body stands; the tests read, call or replace it here. */
  private knowsLearnersPlace(
    ...args: Parameters<PreparationKeyboard['knowsLearnersPlace']>
  ): ReturnType<PreparationKeyboard['knowsLearnersPlace']> {
    return this.preparationKeyboard.knowsLearnersPlace(...args)
  }

  /**
   * Ends a presentation change's ownership of the focus for a learner's newer input, where the change is refused for that input and the refusal says so ("…the newer learner focus was preserved."): {@link presentationMovedFocus} is cleared, so nothing is restored after the placement, and {@link presentationYieldedToLearner} is set, so {@link performPresentation}'s refusal gives back no keyboard a borrow took either (Cycle 0046 row 728), not even to a chat (row 732), nor does a refused Return to current pause ({@link returnCurrentSelection}, row 735). Called at each such refusal, also by {@link readMainEditorGrid} and the placement's guards.
   * @example
   * this.yieldFocusToLearner()
   * throw new Error('The primary editor content or selection changed during scope measurement; the newer learner focus was preserved.')
   */
  private yieldFocusToLearner(): void {
    this.presentationMovedFocus = false
    this.presentationYieldedToLearner = true
  }

  /**
   * Closes the Application pane a preparation created and the group it allocated for it, when the preparation's focus return refused after the layout queue had placed them; called by {@link ApplicationEditorGroup.prepareApplicationGroup} before the refusal escapes, so a refused entry (a Repository Wiki recording visit, a live run's preparation) leaves the learner's groups at their columns (row 659).
   * The pane is released before its disposal, as {@link open}'s refusal releases its own: its close handler would otherwise read the disposal as the learner closing the pane and cancel the recording load whose refusal is being answered. The group and its record then go as after a refusal inside the queue ({@link retireFailedApplicationPreparation}).
   * @param createdPanel - The Application pane this preparation created.
   * @returns Once the pane's tab is gone and its emptied group closed.
   * @throws The editor's refusal of the group's close.
   * @example await this.retireRefusedPreparationApplication(preparation.panel)
   */
  private async retireRefusedPreparationApplication(
    createdPanel: vscode.WebviewPanel,
  ): Promise<void> {
    const allocated = this.applicationGroup?.identity
    // Only the pane this preparation created goes; a pane the reader adopted meanwhile stays.
    if (this.app === createdPanel) this.app = undefined
    this.placementReport.disposePane(createdPanel)
    await this.workspaceClosing.closedPanesGone('codebook.scopedBrowser')
    await this.retireFailedApplicationPreparation(allocated, undefined)
  }

  /**
   * Drains only failed preparation's owned cleanup for {@link ApplicationEditorGroup.reserveApplicationGroup} before its placement flag is restored and its error escapes.
   * The pane this preparation created is released before its disposal, as {@link retireRefusedPreparationApplication} releases it: the close handler of {@link bindApplicationPanel} would otherwise read the disposal as the learner closing the pane, cancel the presentation transition and hide a recording's playback whose load this refusal answers (Cycle 0046 OCR1-6).
   * The editor's answer to the close decides nothing here: a refused close leaves the preparation's own error to escape. A record the preparation already wrote goes once its group is gone, whether this close or the editor, with the disposed pane's tab, removed it, and stays with a group that still stands ({@link LeftoverGroups.forgetRecordOfRemovedApplicationGroup}, finding 598).
   * @param allocated - The actually observed new allocation identity; absence supplies no cleanup authority.
   * @param createdPanel - The panel created by this transaction, never a retained or replacement panel.
   * @throws The existing native cleanup failure; no subsequent native effect follows this helper's return.
   * @example await this.retireFailedApplicationPreparation(allocated, createdPanel)
   */
  private async retireFailedApplicationPreparation(
    allocated: symbol | undefined,
    createdPanel: vscode.WebviewPanel | undefined,
  ): Promise<void> {
    // Raw accepted creation settles before this cleanup; never close a nonempty or adopted learner group.
    if (createdPanel && this.app === createdPanel) {
      // Released before its disposal, as at a refused focus return: the close handler would read the disposal as the learner's close and cancel the recording load the refusal answers (Cycle 0046 OCR1-6). The pane's own state goes with it, as that handler clears it.
      this.app = undefined
      this.applicationPreparationSource = undefined
      this.replayApplicationCovered = false
      this.placementReport.disposePane(createdPanel)
      await this.workspaceClosing.closedPanesGone('codebook.scopedBrowser')
    }
    // No allocation means no cleanup authority; two unknown identities never prove ownership.
    const empty = this.applicationEditorGroup.emptyNativeGroup(allocated)
    if (empty && allocated)
      await this.closeFailedAllocationAsIssuedRemoval(empty, allocated)
    this.releaseFailedApplicationOwner(allocated, empty)
    // The record of a group this preparation already recorded follows that group: it goes once the group is gone, and stays while a refused close keeps it (finding 598).
    this.leftoverGroups.forgetRecordOfRemovedApplicationGroup()
  }

  /**
   * Closes the empty group a failed Application preparation inserted as Codebook's own issued removal, the cleanup step of {@link retireFailedApplicationPreparation}.
   * The groups behind it move one column to the left, and Cursor answers the removal with a whole new tab model and a new object for every group, so {@link observeEditorGroups} keeps a moved group's identity only through a shift Codebook issued ({@link issuedApplicationColumnShift}), as for a leftover's close ({@link closeLeftoverAsIssuedRemoval}, row 643). Marked so, the learner's group whose focus the refused change captured is still found by its identity when the refusal gives the borrowed keyboard back ({@link PreparationKeyboard.returnBorrowedKeyboardAfterRefusal}, Cycle 0046 row 718), instead of "The previously focused source group changed; focus was not guessed.".
   * @param group - The failed preparation's empty group.
   * @param identity - That group's identity.
   * @example await this.closeFailedAllocationAsIssuedRemoval(empty, allocated)
   */
  private async closeFailedAllocationAsIssuedRemoval(
    group: vscode.TabGroup,
    identity: symbol,
  ): Promise<void> {
    const previous = this.applicationGroupChange
    const removal = { kind: 'remove' as const, identity }
    this.applicationGroupChange = removal
    try {
      await vscode.window.tabGroups.close(group, true)
    } finally {
      if (this.applicationGroupChange === removal)
        this.applicationGroupChange = previous
    }
  }

  /**
   * Claims only the newly locked empty group for {@link ApplicationEditorGroup.reserveApplicationGroup} before panel registration can wait.
   * @param identity - The new group's observed identity, already retained for failure cleanup.
   * @param count - Main groups after the issued insertion, before source retirement.
   * @throws When the new group is gone or holds a tab once the lock command answered.
   * @example this.claimApplicationAllocation(identity, grid.groups.length + 1)
   */
  private claimApplicationAllocation(identity: symbol, count: number): void {
    const currentGroup = vscode.window.tabGroups.all.find(
      (candidate) => this.editorGroupIdentities.get(candidate) === identity,
    )
    // The lock went to this group, which assertApplicationLockTarget saw active when the command was issued; the editor's later active-group name proves nothing (Cursor names the group that held the keyboard again as the lock settles, finding 590), so the group is read by its identity and contents.
    if (!currentGroup || currentGroup.tabs.length)
      throw new Error(
        'The new Application group was adopted before registration.',
      )
    // Own the allocation before panel registration can wait; a cancelled move of an existing reader App must remain recoverable.
    this.applicationGroup = {
      identity,
      layout: undefined,
      count,
    }
  }

  /** Forwards to {@link PresentationGuards.watchGroupLeftByApplication}, where this member's body moved (Cycle 0094 task 13). */
  private watchGroupLeftByApplication(panel: vscode.WebviewPanel): {
    identity: symbol | undefined
    removedCount: () => number
  } {
    return this.presentationGuards.watchGroupLeftByApplication(panel)
  }

  /**
   * Moves the Application pane into its new group at column 1 and follows the editor's late removal of the group the move emptied, refusing a learner's focus or tab change meanwhile; called once by {@link ApplicationEditorGroup.reserveApplicationGroup}, for a pane that stands elsewhere.
   * The editor reports the move later, and VS Code removes the emptied group only a moment after that ({@link followRemovalOfGroupLeftByApplication}, row 658), so the placement guard of the layout read is taken only after both; a click into a file or a tab the learner brings to the front of a group meanwhile would be taken into that guard and arranged over. {@link watchLearnerViewDuringApplicationMove} sees such a change from the move on and refuses the Return as a group change does (row 670).
   * @param panel - The Application pane, before its move.
   * @param emptiedIdentity - The group the pane stood alone in before its move ({@link watchGroupLeftByApplication}); `undefined` when it shared its group.
   * @param signal - The reservation's cancellation.
   * @param assertCurrent - The preparation's lifetime and cancellation guard.
   * @returns Once the pane stands at column 1 and the emptied group is followed.
   * @throws When the entry is cancelled or stale, and on a learner's change of the groups, of a group's tabs or of the active text editor: "Native pane, group or focus changed while presentation waited; the learner arrangement was preserved."
   * @example await this.moveApplicationIntoItsGroup(panel, groupsRemovedByMove.identity, signal, assertCurrent)
   */
  private async moveApplicationIntoItsGroup(
    panel: vscode.WebviewPanel,
    emptiedIdentity: symbol | undefined,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<void> {
    const learnerView = this.watchLearnerViewDuringApplicationMove()
    // The editor may remove the group the move empties together with its report of the move, before the wait below begins (Cursor 3.26.16 reported the removal 44 ms after the move began and the pane's new column with it, F382): that removal is this move's own effect, so it is marked from before the move is issued and the groups behind it keep their identities.
    const previousChange = this.applicationGroupChange
    const expectedRemoval: StudyWorkspace['applicationGroupChange'] =
      emptiedIdentity !== undefined &&
      this.workspaceClosing.closesEmptyEditorGroups()
        ? { kind: 'remove', identity: emptiedIdentity }
        : undefined
    if (expectedRemoval) this.applicationGroupChange = expectedRemoval
    try {
      this.revealPane(panel, vscode.ViewColumn.One, true)
      // The editor reports the move later; a placement guard taken before that report reads this own move as a learner change.
      await waitUntil(
        () => panel.viewColumn === vscode.ViewColumn.One,
        'prepared application main pane',
        PRESENTATION_READY_TIMEOUT_MS,
        signal,
      )
      assertCurrent()
      // VS Code removes the group the move emptied only a moment later; a placement guard taken before that removal reads it as a learner change (row 658).
      await this.followRemovalOfGroupLeftByApplication(emptiedIdentity, signal)
      assertCurrent()
      learnerView.assertUnchanged()
    } finally {
      if (expectedRemoval && this.applicationGroupChange === expectedRemoval)
        this.applicationGroupChange = previousChange
      learnerView.dispose()
    }
  }

  /** Forwards to {@link ApplicationEditorGroup.keepMovedApplicationTab}, where this member's body stands; the tests read, call or replace it here. */
  private keepMovedApplicationTab(
    ...args: Parameters<ApplicationEditorGroup['keepMovedApplicationTab']>
  ): ReturnType<ApplicationEditorGroup['keepMovedApplicationTab']> {
    return this.applicationEditorGroup.keepMovedApplicationTab(...args)
  }

  /** Forwards to {@link PresentationGuards.watchLearnerViewDuringApplicationMove}, where this member's body moved (Cycle 0094 task 13). */
  private watchLearnerViewDuringApplicationMove(): {
    assertUnchanged(): void
    dispose(): void
  } {
    return this.presentationGuards.watchLearnerViewDuringApplicationMove()
  }

  /**
   * Waits after the Application pane's move until the editor has removed the group the move left empty, and follows that removal as an effect Codebook issued; called by {@link ApplicationEditorGroup.reserveApplicationGroup} right after the move, before it takes the placement guard of its layout read (row 658).
   * VS Code closes the moved webview's editor in its old group only once the open in the new group has begun (VS Code 1.140.0 `workbench.desktop.main.js` 4037:7120, from `onWillOpenEditor`), and that close awaits its confirmation before it removes the group it emptied (1106:79300, 1106:79400, 1106:80531). So the removal comes a moment after the move is reported: in C58 round 1d about 130 ms later, during the reservation's layout read, whose guard then refused the Return with "Native pane, group or focus changed while presentation waited; the learner arrangement was preserved.". The wait is marked as Codebook's own removal of that group ({@link issuedApplicationColumnShift}), as {@link closeLeftoverAsIssuedRemoval} marks the close of a proven leftover, so the groups behind it keep their identities. Any other change of the groups meanwhile is a learner's and refuses.
   * @param identity - The group the pane stood alone in before its move ({@link watchGroupLeftByApplication}); `undefined` when it shared its group.
   * @param signal - The reservation's cancellation.
   * @returns Once the editor removed that group; at once for no such group, a group that still holds a tab, and while `workbench.editor.closeEmptyGroups` is off, where the editor keeps it; after {@link PRESENTATION_READY_TIMEOUT_MS} when the editor keeps it all the same, which the placement's count then reads.
   * @throws When the entry is cancelled, and when another group was opened, closed or moved during the wait: "Native pane, group or focus changed while presentation waited; the learner arrangement was preserved."
   * @example await this.followRemovalOfGroupLeftByApplication(groupsRemovedByMove.identity, signal) // returns once VS Code removed the leftover at column 2
   */
  private async followRemovalOfGroupLeftByApplication(
    identity: symbol | undefined,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const emptied = vscode.window.tabGroups.all.find(
      (candidate) => this.editorGroupIdentities.get(candidate) === identity,
    )
    // Only an emptied group the editor removes by itself is waited for.
    if (
      identity === undefined ||
      !emptied ||
      emptied.tabs.length ||
      !this.workspaceClosing.closesEmptyEditorGroups()
    )
      return
    /** Names the groups the editor shows now by their identities, in their order. */
    const shownGroups = (): (symbol | undefined)[] =>
      vscode.window.tabGroups.all.map((candidate) =>
        this.editorGroupIdentities.get(candidate),
      )
    const armed = this.armPlacementReport(
      'followRemovalOfGroupLeftByApplication',
    )
    const othersBefore = shownGroups().filter(
      (candidate) => candidate !== identity,
    )
    const previous = this.applicationGroupChange
    const removal: NonNullable<StudyWorkspace['applicationGroupChange']> = {
      kind: 'remove',
      identity,
    }
    this.applicationGroupChange = removal
    try {
      await waitUntil(
        () => !shownGroups().includes(identity),
        "the editor's removal of the group the Application's move emptied",
        PRESENTATION_READY_TIMEOUT_MS,
        signal,
      ).catch(() => signal?.throwIfAborted())
    } finally {
      if (this.applicationGroupChange === removal)
        this.applicationGroupChange = previous
    }
    // The removal leaves the other groups as they were, in their order; any other change is the learner's.
    const othersAfter = shownGroups().filter(
      (candidate) => candidate !== identity,
    )
    if (
      othersAfter.length !== othersBefore.length ||
      othersAfter.some((candidate, index) => candidate !== othersBefore[index])
    )
      throw this.placementReport.refusePlacement(armed)
  }

  /**
   * Commits the accepted layout and owned initial move for {@link ApplicationEditorGroup.reserveApplicationGroup} before cancelled intent is rejected.
   * @param panel - The current registered App.
   * @param identity - The allocated group's observed identity.
   * @param layout - The actual native reply checked by the caller's placement guard.
   * @param expectedCount - Main groups after Source retirement.
   * @throws When the count or App destination does not match.
   * @example this.rememberPreparedApplication(panel, identity, layout, expectedCount)
   */
  private rememberPreparedApplication(
    panel: vscode.WebviewPanel,
    identity: symbol,
    layout: unknown,
    expectedCount: number,
  ): void {
    if (
      editorLayoutGroupCount(layout) !== expectedCount ||
      panel.viewColumn !== vscode.ViewColumn.One
    )
      throw new Error(
        'The dedicated Application layout could not be confirmed.',
      )
    this.rememberApplicationGroup(
      identity,
      layout,
      expectedCount,
      // The learner's own widths were kept: Restore still gives the two columns one width.
      columnsAfterChange({
        confirmed: undefined,
        before: layout,
        after: layout,
      }) ?? layout,
    )
    // Preparation's verified move is still our initial placement; only a later manual move releases that receipt at Open.
    if (this.initialAppPlacement?.panel === panel)
      this.initialAppPlacement.column = panel.viewColumn
  }

  /**
   * Notes the main editor's only column while it is empty in a window with an earlier window's record, whatever grid that record describes; called by {@link LeftoverGroups.retireLeftoverApplicationGroup}.
   * Why: after a reload **View: Close All Editors** can leave the recorded Application's column as the only one, empty and still locked. The record then proves nothing, as it names more columns, and a run's output beside that column sent the stopped source into a third one (seen natively). The column stays where it is and keeps its lock; a run's output only uses it instead of standing beside it, which takes nothing from a learner whose empty column it is.
   * @example this.noteLoneColumnOfRecord() // the next output opens in the empty column
   */
  private noteLoneColumnOfRecord(): void {
    const first = vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === vscode.ViewColumn.One,
    )
    if (
      first?.tabs.length === 0 &&
      vscode.window.tabGroups.all.every(
        (group) => group === first || group.tabs.length > 0,
      ) &&
      this.measurementBorrow.holdsOnlyChatsBeyond(1)
    )
      this.loneLeftover = this.editorGroupIdentities.get(first)
  }

  /**
   * Retires one leftover group for {@link LeftoverGroups.retireProvenLeftoverGroups}: focuses its column where needed, proves the group, unlocks it, proves it again, closes it and confirms that the grid lost exactly that group.
   * A leftover that is the main editor's only group (a record of one group) is retired in place once proven, still locked: the editor keeps a part's last group whatever closes it (VS Code's `removeGroup`; Cursor 3.30.8 accepts such a close with no group event and no change), so a close could only time out (Cycle 0133 D12, E3 probe run A), and an unlocked empty group is closed by Cursor 3.30.14 as soon as a group is added above it.
   * @param marker - The group's recorded column, with the group count and layout of the grid it must stand in.
   * @param focusCommand - The command that gives the group at that column the keyboard; `undefined` when that group is the active one of the only editor part already.
   * @param assertCurrent - The layout queue's check that this entry still owns native work ({@link withLayout}).
   * @param signal - The entry's cancellation.
   * @returns The grid the removal left (one group fewer, the layout the editor answered), the same one-group grid for a leftover retired in place, or `undefined` when the proof failed and nothing was unlocked or closed.
   * @throws When the editor refuses the close, or the grid does not lose exactly that group.
   * @example const left = await this.retireProvenLeftoverGroup({ column: 1, groupCount: 3, layout }, 'workbench.action.focusFirstEditorGroup', assertCurrent, signal)
   */
  private async retireProvenLeftoverGroup(
    marker: Parameters<typeof isApplicationGroupMarkerProven>[0],
    focusCommand: RecordedLeftoverGroup['focusCommand'] | undefined,
    assertCurrent: () => void,
    signal: AbortSignal | undefined,
  ): Promise<{ groupCount: number; layout: unknown } | undefined> {
    const groupsBefore = vscode.window.tabGroups.all.length
    // Layout reads answer for the part that has the keyboard (a focused chat part answers for itself), and the editor unlocks only the active group: a group at the record's column that is not yet that group takes the keyboard before the proof.
    if (focusCommand) await this.executeEditorCommand(focusCommand)
    assertCurrent()
    const proven = await this.leftoverGroups.provenLeftoverGroup(marker)
    if (!proven) return undefined
    // The main editor's only group is kept whatever closes it, so the proven leftover stays where it is with its lock: unlocked, Cursor 3.30.14 would close it once the Application's new group comes above it (Cycle 0133 D12). An entry that adds no group above it takes the lock off only while the Application registers there ({@link ensureAppInQueue}).
    if (marker.groupCount === 1) {
      this.loneLeftover = this.editorGroupIdentities.get(proven)
      return {
        groupCount: 1,
        layout: await this.executeEditorCommand<unknown>(
          'vscode.getEditorLayout',
        ),
      }
    }
    await this.executeEditorCommand('workbench.action.unlockEditorGroup')
    const group = await this.leftoverGroups.provenLeftoverGroup(marker)
    if (!group)
      throw new Error(
        'The editor refused to retire the empty Application group an earlier window left.',
      )
    await this.closeLeftoverAsIssuedRemoval(group, groupsBefore, signal)
    const layout = await this.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    if (editorLayoutGroupCount(layout) !== marker.groupCount - 1)
      throw new Error(
        'The removal of the Application group an earlier window left could not be confirmed.',
      )
    return { groupCount: marker.groupCount - 1, layout }
  }

  /**
   * Closes a proven leftover group as Codebook's own issued removal and waits until the editor removed it; the close step of {@link retireProvenLeftoverGroup}.
   * The groups behind the leftover move one column to the left. The editor answers a removed group with a whole new tab model (Cursor 3.23.12 `workbench.desktop.main.js` 17269:26248 `onDidRemoveGroup` → `_createTabsModel`, sent at 17269:31858), and Cursor gives every group a new object with it, so {@link observeEditorGroups} keeps a moved group's identity only through a shift Codebook issued ({@link issuedApplicationColumnShift}). Marked so, the learner's group whose focus a cold Study select captured is still found by its identity when that select gives its focus back, instead of the refusal "The previously focused source group changed; focus was not guessed." (row 643).
   * Each close writes one Output › Codebook line ({@link leftoverRemovalLine}): the removal's delay, or the bound and the group count when it passed.
   * @param group - The proven leftover, unlocked already.
   * @param groupsBefore - How many groups the editor named before the close.
   * @param signal - The entry's cancellation.
   * @throws When the editor refuses the close; {@link leftoverRemovalTimeoutMessage} (cause: the {@link WaitTimeoutError}) when the removal is not reported within the bound; the entry's own reason when it was cancelled or the groups could not be read.
   * @example await this.closeLeftoverAsIssuedRemoval(group, 4, signal)
   */
  private async closeLeftoverAsIssuedRemoval(
    group: vscode.TabGroup,
    groupsBefore: number,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const previous = this.applicationGroupChange
    const identity = this.editorGroupIdentities.get(group)
    const removal = identity && { kind: 'remove' as const, identity }
    const column = group.viewColumn
    if (removal) this.applicationGroupChange = removal
    try {
      if (!(await vscode.window.tabGroups.close(group, true)))
        throw new Error(
          'The editor refused to retire the empty Application group an earlier window left.',
        )
      const closedAt = Date.now()
      try {
        await waitUntil(
          () => vscode.window.tabGroups.all.length === groupsBefore - 1,
          'leftover Application group removal',
          PRESENTATION_READY_TIMEOUT_MS,
          signal,
        )
      } catch (error) {
        // A cancelled entry, or a read of the groups that failed, keeps its own reason: only a bound that passed is a timeout.
        if (signal?.aborted || !(error instanceof WaitTimeoutError)) throw error
        // A bound that passed names the count the editor showed then, in the Output line and in the refusal.
        const groupsNow = vscode.window.tabGroups.all.length
        this.diagnostics?.info?.(
          leftoverRemovalLine(column, groupsBefore, {
            boundMs: PRESENTATION_READY_TIMEOUT_MS,
            groupsNow,
          }),
        )
        throw new Error(
          leftoverRemovalTimeoutMessage(
            groupsBefore,
            groupsNow,
            PRESENTATION_READY_TIMEOUT_MS,
          ),
          { cause: error },
        )
      }
      this.diagnostics?.info?.(
        leftoverRemovalLine(column, groupsBefore, {
          seenAfterMs: Date.now() - closedAt,
        }),
      )
    } finally {
      if (removal && this.applicationGroupChange === removal)
        this.applicationGroupChange = previous
    }
  }

  /**
   * Releases only the failed transaction's current owner after {@link ApplicationEditorGroup.reserveApplicationGroup} drains its existing cleanup path. An owner kept here still names the allocated group for Close's recovery; its layout was never confirmed, so {@link studyLayout} gives it no layout and {@link arrange} refuses to arrange the window from it (finding 591).
   * @param allocated - The transaction's known allocation identity.
   * @param empty - The known empty group whose close was attempted, when present.
   * @example this.releaseFailedApplicationOwner(allocated, empty)
   */
  private releaseFailedApplicationOwner(
    allocated: symbol | undefined,
    empty: vscode.TabGroup | undefined,
  ): void {
    if (this.applicationGroup?.identity === allocated && (empty || !this.app))
      this.applicationGroup = undefined
  }

  /**
   * Retains only a newly reserved Source group; source-derived arrangement calls this before its first native source insertion.
   * @param previousCount - Main groups measured immediately before the accepted reservation.
   * @example this.noteCreatedSourceGroup(grid.groups.length)
   */
  private noteCreatedSourceGroup(previousCount: number): void {
    if (this.liveComposition || this.summaryComposition) return
    const column = STUDY_PRESENTATIONS[this.presentationMode].sourceColumn
    if (column <= previousCount) return
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === column,
    )
    const identity = group && this.editorGroupIdentities.get(group)
    if (identity && group && !group.tabs.length)
      this.sourceDerivedGroup = { identity, column }
  }

  /**
   * Keeps, as the created Source group, the group the editor created for the captured source {@link renderSelection} showed at a column beyond the main grid: `vscode.window.showTextDocument` with such a `viewColumn` adds the missing group (a Living book Open beside no chat part shows the source at column 3 before any arrangement), so {@link close} retires that group and the Application group record names it (findings 597 and 599).
   * @param groupsBeforeShow - The editor's groups just before the source was shown ({@link identifiedEditorGroups}).
   * @param column - The column the source was shown at.
   * @example this.noteGroupCreatedForSource(groupsBeforeShow, 3) // the group the editor added at column 3 becomes the created Source group
   */
  private noteGroupCreatedForSource(
    groupsBeforeShow: ReturnType<StudyWorkspace['identifiedEditorGroups']>,
    column: vscode.ViewColumn,
  ): void {
    const identity = groupCreatedAtColumn(
      groupsBeforeShow,
      this.identifiedEditorGroups(),
      column,
    )
    // A group that stood there before the show keeps whatever receipt it had.
    if (identity) this.sourceDerivedGroup = { identity, column }
  }

  /**
   * Lists the editor's groups with their columns and the identities this reader gave them, for {@link groupCreatedAtColumn}; {@link renderSelection} reads it before the source is shown and {@link noteGroupCreatedForSource} after.
   * @returns Each group's column and identity (`undefined` for a group not yet named), in the editor's order.
   * @example this.identifiedEditorGroups() // => [{ viewColumn: 1, identity: Symbol() }, { viewColumn: 2, identity: Symbol() }]
   */
  private identifiedEditorGroups(): {
    viewColumn: number
    identity: symbol | undefined
  }[] {
    return vscode.window.tabGroups.all.map((group) => ({
      viewColumn: group.viewColumn,
      identity: this.editorGroupIdentities.get(group),
    }))
  }

  /**
   * Removes the reader-created Source split after {@link ApplicationEditorGroup.prepareApplicationGroup} moves App, retaining the current document in the original first group.
   * @param groups - Freshly measured main groups; only an unchanged clean owned source group may close.
   * @param assertCurrent - Preparation lifetime/cancellation check after each accepted native effect.
   * @returns Whether the old source group was removed and the main grid needs remeasurement.
   * @throws When native input changes or the accepted copy/close cannot be confirmed.
   * @example if (await this.retireSourceDerivedGroup(grid.groups, assertCurrent)) grid = await this.readMainEditorGrid(signal, assertCurrent)
   */
  private async retireSourceDerivedGroup(
    groups: readonly vscode.TabGroup[],
    assertCurrent: () => void,
  ): Promise<boolean> {
    const retirement = this.sourceGroupRetirement(groups)
    if (!retirement) return false
    const { owned, original, currentSource } = retirement
    const originalIdentity = this.editorGroupIdentities.get(original),
      initialEditor = vscode.window.activeTextEditor,
      initialInput = JSON.stringify(
        vscode.window.tabGroups.activeTabGroup.activeTab?.input,
      ),
      initialGroup = this.editorGroupIdentities.get(
        vscode.window.tabGroups.activeTabGroup,
      ),
      assertPlacement = this.retainPresentationPlacement(
        'retireSourceDerivedGroup/assertPlacement',
        false,
      ),
      armed = this.armPlacementReport('retireSourceDerivedGroup'),
      copiedDocument = currentSource?.document
    let inputChanged = false
    /**
     * Says whether an editor is the issued copy of the current document in the original group, the one active-editor change this retirement may cause.
     * @param editor - The editor the host reports as active now, if any.
     * @returns `true` for that copy; `false` for another document, another group and no editor.
     * @example isIssuedCopy(vscode.window.activeTextEditor) // => true right after the copy is shown
     */
    const isIssuedCopy = (editor: vscode.TextEditor | undefined): boolean =>
      editor?.document === copiedDocument &&
      editor?.viewColumn === original.viewColumn
    const subscriptions = [
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (event.kind !== undefined && LEARNER_SELECTION_KINDS.has(event.kind))
          inputChanged = true
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (
          editor !== initialEditor &&
          !isIssuedCopy(editor) &&
          !this.isCodebookOwnFocus(editor, armed.armedAtMs)
        )
          inputChanged = true
      }),
      vscode.window.onDidChangeWindowState((state) => {
        if (!state.focused) inputChanged = true
      }),
    ]
    try {
      const sourceToCopy = this.sourceToCopyForRetirement(
        original,
        currentSource,
      )
      if (sourceToCopy) {
        const version = sourceToCopy.document.version,
          selections = sourceToCopy.selections,
          shown = await this.showTextDocumentNoted(sourceToCopy.document, {
            viewColumn: original.viewColumn,
            preserveFocus: initialEditor !== sourceToCopy,
            preview: false,
          })
        assertCurrent()
        assertPlacement()
        this.assertRetiredSourceCopy(
          sourceToCopy,
          shown,
          version,
          {
            inputChanged,
            initialGroup,
            initialInput,
            originalIdentity,
          },
          armed,
        )
        shown.selections = selections
      }
      // An already accepted copy needs no second reveal over a later draft when explicit preparation retries.
      if (currentSource)
        this.sourceGroup = vscode.window.tabGroups.all.find(
          (group) => this.editorGroupIdentities.get(group) === originalIdentity,
        )
      const current = vscode.window.tabGroups.all.find(
        (group) => this.editorGroupIdentities.get(group) === owned.identity,
      )
      assertCurrent()
      if (!current || !this.isRetirableSourceGroup(owned, current)) return false
      const previous = this.applicationGroupChange
      this.applicationGroupChange = { kind: 'remove', identity: owned.identity }
      try {
        await this.applicationEditorGroup.closeKnownNativeGroup(
          current,
          owned.identity,
          {
            refusal: 'The reader-created source group could not close.',
            pending: 'reader-created source group removal',
          },
        )
      } finally {
        this.applicationGroupChange = previous
      }
      if (this.sourceDerivedGroup === owned) this.sourceDerivedGroup = undefined
      assertCurrent()
      this.assertRetirementInput(!inputChanged, armed, ['learner input'])
      return true
    } finally {
      for (const subscription of subscriptions) subscription.dispose()
    }
  }

  /**
   * Selects only an uncopied source for {@link retireSourceDerivedGroup}, so an explicit retry never reveals it again over later input.
   * @param original - The retained destination group, including any copy already accepted there.
   * @param source - The actual visible captured source, absent only for an empty retiring group.
   * @returns That editor when its URI is missing from the destination; otherwise undefined.
   * @example const source = this.sourceToCopyForRetirement(original, currentSource)
   */
  private sourceToCopyForRetirement(
    original: vscode.TabGroup,
    source: vscode.TextEditor | undefined,
  ): vscode.TextEditor | undefined {
    if (!source) return undefined
    const uri = source.document.uri.toString()
    if (original.tabs.some((tab) => this.textTabUri(tab) === uri))
      return undefined
    return source
  }

  /**
   * Checks the accepted copy's original input facts for {@link retireSourceDerivedGroup} before it restores selections or closes a group.
   * @param source - The same source whose version was captured immediately before copying.
   * @param shown - The editor returned by that accepted native copy.
   * @param version - The source version before the native call.
   * @param before - The existing sticky input flag, original active input and destination identity.
   * @param armed - What {@link PlacementReport.armPlacementReport} noted when the retirement began.
   * @throws The existing retirement error when source bytes, window or native input changed.
   * @example this.assertRetiredSourceCopy(source, shown, version, before)
   */
  private assertRetiredSourceCopy(
    source: vscode.TextEditor,
    shown: vscode.TextEditor,
    version: number,
    before: {
      inputChanged: boolean
      initialGroup: symbol | undefined
      initialInput: string | undefined
      originalIdentity: symbol | undefined
    },
    armed: Parameters<PlacementReport['writePlacementRefusal']>[0],
  ): void {
    const activeGroup = vscode.window.tabGroups.activeTabGroup,
      keepsInitialInput =
        this.editorGroupIdentities.get(activeGroup) === before.initialGroup &&
        JSON.stringify(activeGroup.activeTab?.input) === before.initialInput,
      copiedInput =
        this.editorGroupIdentities.get(activeGroup) ===
          before.originalIdentity && vscode.window.activeTextEditor === shown
    // Each comparison is kept apart, so the refusal's entry names the ones that failed.
    const failed = [
      ...(before.inputChanged ? ['learner input'] : []),
      ...(vscode.window.state.focused ? [] : ['window focus']),
      ...(keepsInitialInput ||
      copiedInput ||
      this.isCodebookOwnFocus(vscode.window.activeTextEditor, armed.armedAtMs)
        ? []
        : ['active input']),
      ...(source.document.version === version ? [] : ['source version']),
    ]
    this.assertRetirementInput(!failed.length, armed, failed)
  }

  /**
   * Says whether the keyboard stands on something Codebook placed itself in the step being retired: the captured source being retired, a document Codebook itself showed since the guard armed, or the Application or Study pane; asked by {@link retireSourceDerivedGroup} so a focus or active-editor report of Codebook's own steps is not read as a learner's input.
   * Cursor 3.27.22 reports the active group and the active text editor moving between Codebook's own panes and the captured source while the source group is retired (Cycle 0072 native C72-2): a document Codebook shows with `showTextDocument` comes to the front of the active group, and the editor reports no active text editor before it reports that document. A captured source of another observation that Codebook did not show in this window is the learner's choice. A learner's click into the Application or Study pane raises no selection event and cannot be told from Cursor's own report of the pane, so the pane case stays Codebook's.
   * @param editor - The active text editor, or `undefined` for none.
   * @param shownSinceMs - The time the guard armed ({@link PlacementReport.armPlacementReport}); documents shown before it are not Codebook's step of this guard. The default counts none.
   * @returns `true` for the editor of the captured source being retired ({@link editorShowsDocument}) or of a document Codebook showed since `shownSinceMs`; with no editor active, `true` when the active group's front tab is the Application or Study pane of this reader or a text tab of a document Codebook showed since `shownSinceMs`; `false` otherwise.
   * @example this.isCodebookOwnFocus(vscode.window.activeTextEditor, armed.armedAtMs) // => true right after Codebook showed the retiring source's copy
   */
  private isCodebookOwnFocus(
    editor: vscode.TextEditor | undefined,
    shownSinceMs = Number.POSITIVE_INFINITY,
  ): boolean {
    const shownByCodebook = (uri: string | undefined): boolean =>
      uri !== undefined &&
      this.documentsShownByCodebook.some(
        (shown) => shown.atMs >= shownSinceMs && shown.uri === uri,
      )
    if (editor)
      return (
        editorShowsDocument(editor, this.sourceUri) ||
        shownByCodebook(editor.document.uri.toString())
      )
    const front = vscode.window.tabGroups.activeTabGroup.activeTab
    if (!front) return false
    // A text tab at the front is Codebook's only when Codebook's own step showed that document in this guard's window.
    if (front.input instanceof vscode.TabInputText)
      return shownByCodebook(this.textTabUri(front))
    return (
      this.isOwnPaneOrSourceTab(front) && !this.ownsCapturedSourceTab(front)
    )
  }

  /**
   * Preserves the same input-loss error at both accepted-effect checks in {@link retireSourceDerivedGroup}.
   * @param retained - Whether that boundary still satisfies its caller's original input facts.
   * @param armed - What {@link PlacementReport.armPlacementReport} noted when the retirement began.
   * @param failedChecks - The facts that no longer hold, named in the Output entry.
   * @throws When later input revoked source-group retirement.
   * @example this.assertRetirementInput(!inputChanged, armed, ['learner input'])
   */
  private assertRetirementInput(
    retained: boolean,
    armed: Parameters<PlacementReport['writePlacementRefusal']>[0],
    failedChecks: readonly string[],
  ): void {
    if (retained) return
    // The sentence stays; the entry names what the guard saw (none existed before Cycle 0072).
    this.placementReport.writePlacementRefusal(armed, failedChecks)
    throw new Error(
      'Native input changed during source-group retirement; the newer choice was preserved.',
    )
  }

  /**
   * Finds the existing Source retirement candidate for {@link retireSourceDerivedGroup} before it subscribes or issues native effects.
   * @param groups - The main groups already measured by App preparation.
   * @returns Existing ownership, destination and visible source, or undefined for an adopted, moved, missing or already-original group.
   * @example const retirement = this.sourceGroupRetirement(grid.groups)
   */
  private sourceGroupRetirement(groups: readonly vscode.TabGroup[]):
    | {
        owned: NonNullable<StudyWorkspace['sourceDerivedGroup']>
        original: vscode.TabGroup
        currentSource: vscode.TextEditor | undefined
      }
    | undefined {
    const retirable = this.retirableSource(groups),
      original = groups.find(
        (group) =>
          group.viewColumn ===
          STUDY_PRESENTATIONS['study-workspace'].sourceColumn,
      )
    if (!retirable || !original || retirable.source === original)
      return undefined
    const { owned, currentSource } = retirable
    return { owned, original, currentSource }
  }

  /**
   * Finds the source group this reader created, while nothing of the learner's stands in it: the one group an Application preparation may give up.
   * {@link sourceGroupRetirement} asks it once the Application has its new left group; {@link OutputTerminalColumn.claimStudyApplicationGroup} asks it before anything moves.
   * @param groups - The editor's groups of this moment.
   * @returns The ownership, its group and its visible source; `undefined` for a borrowed, changed or closed group.
   * @example if (!this.retirableSource(vscode.window.tabGroups.all)) return false
   */
  private retirableSource(groups: readonly vscode.TabGroup[]):
    | {
        owned: NonNullable<StudyWorkspace['sourceDerivedGroup']>
        source: vscode.TabGroup
        currentSource: vscode.TextEditor | undefined
      }
    | undefined {
    const owned = this.sourceDerivedGroup,
      source = groups.find(
        (group) =>
          owned && this.editorGroupIdentities.get(group) === owned.identity,
      )
    if (!owned || !source || !this.isRetirableSourceGroup(owned, source))
      return undefined
    const currentSource = vscode.window.visibleTextEditors.find(
      (editor) =>
        editor.viewColumn === source.viewColumn &&
        editor.document.uri.toString() === this.sourceUri?.toString(),
    )
    // A nonempty source group needs its actual visible editor before a copy can retain the document and selection.
    if (source.tabs.length && !currentSource) return undefined
    return { owned, source, currentSource }
  }

  /**
   * Checks the same untouched Source contents before and after {@link retireSourceDerivedGroup}'s native copy.
   * @param owned - The existing creation receipt; this check grants no new ownership.
   * @param group - The group already resolved by that receipt's identity.
   * @returns Whether the original column contains only clean unpinned captured-source tabs, including an empty group.
   * @example this.isRetirableSourceGroup(owned, current)
   */
  private isRetirableSourceGroup(
    owned: NonNullable<StudyWorkspace['sourceDerivedGroup']>,
    group: vscode.TabGroup,
  ): boolean {
    return (
      group.viewColumn === owned.column &&
      group.tabs.every(
        (tab) =>
          !tab.isPinned && !tab.isDirty && this.ownsCapturedSourceTab(tab),
      )
    )
  }

  /**
   * Proves main-part focus before App allocation; {@link ApplicationEditorGroup.prepareApplicationGroup} borrows the retained original source when Cursor cannot report its pane focus.
   * The editor's `workbench.action.newGroupAbove` adds above the active group of the active editor part and takes no argument, and `workbench.action.lockEditorGroup` without an argument locks the active group (VS Code 1.140.0 `workbench.desktop.main.js` 990:31741, 987:12723 with 981:147922; Cursor's at 17388:33629 and 11684:15251); no command makes a group active without focusing it (990:4618, Cursor 17388:5032). So the first group takes the keyboard only when it is not yet the active one, or when another editor part exists, whose layout reads would answer for that part (row 612).
   * @param mainCount - The measured main-group count before allocation; a non-text primary is admissible only when this stable grid accounts for every native group.
   * @param assertCurrent - The queue's lifetime/cancellation guard, also checked after accepted native focus drains.
   * @param cancelEntryFocusReturn - Revokes the caller's older foreign focus return after newer input.
   * @returns A native-source guard the caller checks immediately before allocation and disposes after that accepted command settles; its `tookKeyboard` says whether an editor group was focused for it.
   * @throws When first-group identity, original document or newer native input cannot be preserved safely.
   * @example await this.focusApplicationSourceGroup(grid.groups.length, assertCurrent) // tookKeyboard: false in VS Code with the first group active
   */
  private async focusApplicationSourceGroup(
    mainCount: number,
    assertCurrent: () => void,
    cancelEntryFocusReturn?: () => void,
  ): Promise<{
    assertRetained(): void
    dispose(): void
    tookKeyboard: boolean
  }> {
    const primary = vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === vscode.ViewColumn.One,
    )
    if (!primary)
      throw new Error(
        'The first main editor group is unavailable. Focus a source file and retry.',
      )
    const sourceReceipt = this.preparationKeyboard.applicationPrimaryInput(
      primary,
      mainCount,
      cancelEntryFocusReturn,
    )
    // In the only editor part whose first group is the active one already, the new group and its lock act on that group with the keyboard left where it is.
    const takesKeyboard = !(
      this.outputTerminalColumn.isOnlyEditorPart(mainCount) &&
      vscode.window.tabGroups.activeTabGroup.viewColumn ===
        vscode.ViewColumn.One
    )
    try {
      if (takesKeyboard) {
        this.applicationFocusBorrows++
        this.firstGroupFrontAtBorrow = undefined
        await this.executeEditorCommand(
          'workbench.action.focusFirstEditorGroup',
        )
        // What the borrow left in front of the first group, for a refused change's give-back (row 728).
        this.firstGroupFrontAtBorrow =
          this.preparationKeyboard.frontTabOfFirstGroup()
      }
      assertCurrent()
      sourceReceipt?.assertRetained()
      const borrow =
          this.preparationKeyboard.preparationSourceToBorrow(primary),
        // Only while a Codebook pane in another group holds the keyboard, the shape of the reopened Study (Cycle 0134 D23); beside Cursor's chat the borrow below stays.
        paneInFront = this.isCodebookPaneInput(
          vscode.window.tabGroups.activeTabGroup.activeTab?.input,
          ...STUDY_PANE_KINDS,
        )
          ? this.preparationKeyboard.applicationPaneInFrontOfFirstGroup()
          : undefined
      // The Study's own Application pane in front of the first group takes the keyboard through itself; a learner file shown over it would hide the pane and the placement guard would refuse the run (Cycle 0134 D23).
      let tookPaneRoute = false
      if (
        takesKeyboard &&
        !this.hasMainEditorFocus(vscode.ViewColumn.One) &&
        !sourceReceipt &&
        paneInFront
      ) {
        tookPaneRoute = true
        await this.preparationKeyboard.focusFirstGroupThroughApplicationPane(
          paneInFront,
          assertCurrent,
        )
      }
      // A known existing source, rather than a guessed pane focus, supplies the main-part acknowledgement beside Cursor chat.
      else if (
        takesKeyboard &&
        !this.hasMainEditorFocus(vscode.ViewColumn.One) &&
        !sourceReceipt &&
        borrow
      ) {
        const { retained, sourceTab } = borrow
        const assertGroups = this.retainPresentationPlacement(
            'focusApplicationSourceGroup/assertGroups',
            false,
          ),
          version = retained.document.version,
          selections = JSON.stringify(retained.selections),
          retainedUri = retained.document.uri.toString()
        let acquired = false,
          departed = false
        const changes = [
          vscode.window.onDidChangeActiveTextEditor((editor) => {
            // Entering the borrowed source acquires it; any later change away from it is the learner's departure.
            if (
              this.preparationKeyboard.isFirstGroupEditorOf(editor, retainedUri)
            )
              acquired = true
            else if (acquired) departed = true
          }),
          vscode.window.onDidChangeTextEditorSelection((event) => {
            if (
              event.kind === vscode.TextEditorSelectionChangeKind.Mouse ||
              event.kind === vscode.TextEditorSelectionChangeKind.Keyboard
            )
              departed = true
          }),
          vscode.window.onDidChangeWindowState((state) => {
            if (!state.focused) departed = true
          }),
        ]
        try {
          const shown = await this.showTextDocumentNoted(retained.document, {
            viewColumn: vscode.ViewColumn.One,
            preserveFocus: false,
            preview: sourceTab.isPreview,
          })
          assertCurrent()
          assertGroups()
          this.preparationKeyboard.assertBorrowedPreparationSource(
            retained,
            shown,
            {
              departed,
              version,
              selections,
            },
          )
          // The borrowed source the show put in front of the first group is what that borrow left there.
          this.firstGroupFrontAtBorrow =
            this.preparationKeyboard.frontTabOfFirstGroup()
        } finally {
          for (const change of changes) change.dispose()
        }
      }
      if (
        !this.hasApplicationPreparationFocus(
          primary,
          mainCount,
          sourceReceipt,
          tookPaneRoute,
        )
      )
        throw new Error(
          'Focus the first main source group before preparing the Application.',
        )
      const assertPlaced = this.retainPresentationPlacement(
        'focusApplicationSourceGroup/assertPlaced',
        !sourceReceipt,
      )
      return {
        assertRetained: (): void => {
          try {
            assertCurrent()
            sourceReceipt?.assertRetained()
            assertPlaced()
            if (sourceReceipt && !sourceReceipt.acknowledged())
              throw new Error(
                'The prepared main source no longer owns its native focus acknowledgement.',
              )
          } catch (error) {
            cancelEntryFocusReturn?.()
            throw error
          }
        },
        dispose: (): void => {
          sourceReceipt?.dispose()
        },
        tookKeyboard: takesKeyboard,
      }
    } catch (error) {
      sourceReceipt?.dispose()
      throw error
    }
  }

  /** Forwards to {@link PreparationKeyboard.hasApplicationPreparationFocus}, where this member's body stands; the tests read, call or replace it here. */
  private hasApplicationPreparationFocus(
    ...args: Parameters<PreparationKeyboard['hasApplicationPreparationFocus']>
  ): ReturnType<PreparationKeyboard['hasApplicationPreparationFocus']> {
    return this.preparationKeyboard.hasApplicationPreparationFocus(...args)
  }

  /**
   * Retains actual prepared topology and an explicit source-placement receipt; {@link ApplicationEditorGroup.prepareApplicationGroup} calls this after allocation or owned Context retirement.
   * @param identity - The existing map's identity of the newly allocated App group.
   * @param layout - The verified main-editor grid after the accepted native effects.
   * @param count - Its measured main-group count, including all surviving original groups.
   * @example this.rememberApplicationGroup(identity, layout, 3)
   */
  private rememberApplicationGroup(
    identity: symbol,
    layout: unknown,
    count: number,
    defaultLayout: unknown = layout,
  ): void {
    this.applicationGroup = { identity, layout, defaultLayout, count }
    this.applicationPreparationSource = undefined
    // Only explicit entry may relocate a source shifted by our insertion; background refresh retains its current native input.
    const panes = this.studyPanePositions()
    const sourceNeedsReentry =
      panes.sourceColumn !== undefined &&
      (panes.sourceColumn !==
        STUDY_PRESENTATIONS['study-workspace'].sourceColumn ||
        !this.sourceReady())
    // The verified main-part membership remains useful before the first source exists; readiness still requires the actual source and renderer.
    this.layoutReceipt = {
      mode: sourceNeedsReentry ? 'study-reentry' : 'study',
      signature: JSON.stringify(layout),
      groups: vscode.window.tabGroups.all.map((group) => ({
        group,
        column: group.viewColumn,
      })),
      panes,
      sourceTargetColumn: sourceNeedsReentry
        ? STUDY_PRESENTATIONS['study-workspace'].sourceColumn
        : undefined,
    }
  }

  /**
   * Retires only an empty group this reader allocated after its last App owner closes; Close and runtime-only retirement call this before restoring layout.
   * @example await this.releaseApplicationGroup()
   */
  private async releaseApplicationGroup(): Promise<void> {
    const owned = this.applicationGroup
    if (!owned) return
    // A borrowed parking group keeps its original identity and tabs even at final Close.
    if (owned.parked) {
      if (owned.retiringIdentity)
        await this.retireEmptyOwnedGroup(owned.retiringIdentity)
      if (this.applicationGroup === owned) this.applicationGroup = undefined
      return
    }
    await this.workspaceClosing.closedPanesGone('codebook.scopedBrowser')
    // An intervening acquisition or a learner's adopted nonempty group is never this cleanup's target.
    if (owned !== this.applicationGroup || this.app) return
    const empty = this.applicationEditorGroup.emptyNativeGroup(owned.identity)
    if (empty) await this.retireEmptyOwnedGroup(owned.identity)
    if (owned === this.applicationGroup) this.applicationGroup = undefined
    this.unlockedReusedApplicationGroups.delete(owned.identity)
    // A released group is no longer Codebook's to retire after a reload, even when the learner adopted it; the removal never rejects and is not awaited.
    void this.leftoverGroups.clearApplicationGroupMarker()
  }

  /**
   * Serializes {@link releaseApplicationGroup} and {@link retireEmptyCreatedGroups} inside one retirement queue turn (permitted during `dispose()` too so workspace replacement never leaks empty columns) and restores chat focus if close-time unlocking borrowed it.
   */
  private async releaseAndRetireGroupsAtClose(
    giveKeyboardBackToChat: ForeignTabFocusReturn,
  ): Promise<void> {
    const chatReturnBeforeRetire =
      giveKeyboardBackToChat ??
      this.retainForeignTabFocus(undefined, true, false, true)
    const borrowedFocus = await this.withRetirementQueue(
      async (assertActive) => {
        await this.releaseApplicationGroup().catch((error: unknown) =>
          this.report('layout', error),
        )
        const created = new Set([
          // An output column takes its lock along ({@link OutputTerminalColumn.retireOwnedOutputTerminalsAtClose}).
          ...this.leftoverGroups.recordedStudyGroups.filter(
            (recorded) => !this.ownedOutputTerminalGroups.has(recorded),
          ),
          this.readerCreatedContextGroup,
          this.sourceDerivedGroup?.identity,
        ])
        // A group that now holds a tab stays, and a refused retirement keeps its group: neither ends the Close.
        for (const identity of created)
          if (identity)
            await this.retireEmptyOwnedGroup(identity).catch(() => undefined)
        return this.outputTerminalColumn.retireOwnedOutputTerminalsAtClose(
          assertActive,
        )
      },
      true,
    ).catch(() => false)
    this.knownMainEditorGroupIdentities.clear()
    this.outputTerminalStopDestinationIdentities.clear()
    await this.outputTerminalColumn.restoreCloseRetirementFocus(
      borrowedFocus,
      chatReturnBeforeRetire,
    )
  }

  /**
   * Retires only a verified empty created group; Context retirement, Return and final App cleanup share the issued-removal identity boundary.
   * A group that is the main editor's only group cannot be removed, so it is released in place instead of closed ({@link retireOnlyMainGroupInPlace}, Cycle 0133 D12).
   * @param identity - The allocation identity retained by this reader, never a borrowed parking group.
   * @returns
   * - `true` when the allocation is gone (closed, or released in place)
   * - `false` when a newly adopted nonempty group stays intact
   * - `'inconclusive'` when the group is empty but its layout check stayed inconclusive ({@link ApplicationEditorGroup.isOnlyMainEditorGroup}), so it stays as it is
   * @throws When the host refuses an empty-group close or never publishes its accepted removal.
   * @example await this.retireEmptyOwnedGroup(owned.identity)
   */
  private async retireEmptyOwnedGroup(
    identity: symbol,
  ): Promise<boolean | 'inconclusive'> {
    const group = vscode.window.tabGroups.all.find(
      (candidate) => this.editorGroupIdentities.get(candidate) === identity,
    )
    if (!group) return true
    if (group.tabs.length) return false
    // The record goes with a group it names, whichever Codebook pane that group held (the Application, or the Study Context a Living book Open gave it, finding 596); the retirement of a group it does not name keeps it (finding 595).
    const retiresRecordedGroup =
      this.leftoverGroups.recordedStudyGroups.includes(identity)
    const previous = this.applicationGroupChange
    const removal: NonNullable<StudyWorkspace['applicationGroupChange']> = {
      kind: 'remove',
      identity,
    }
    this.applicationGroupChange = removal
    try {
      // The editor keeps the main editor's only group: its close would be accepted and remove nothing, as after Close All Editors (Cycle 0133 D12).
      const isOnlyMainGroup = await this.isOnlyMainEditorGroup(group)
      // Found again after the layout read: a file the learner opened in the group meanwhile keeps it, as at the start (CodeRabbit CLI, Cycle 0133).
      const current = vscode.window.tabGroups.all.find(
        (candidate) => this.editorGroupIdentities.get(candidate) === identity,
      )
      if (!current) return true
      if (current.tabs.length) return false
      // The editor changed during both layout reads: neither a close (which the editor may never perform) nor a release in place is proved, so the empty group stays as it is, as a group that holds a tab does.
      if (isOnlyMainGroup === 'inconclusive') return 'inconclusive'
      if (isOnlyMainGroup) {
        this.retireOnlyMainGroupInPlace(current)
        // It may still be locked: the next output uses it instead of standing beside it.
        this.loneLeftover = this.editorGroupIdentities.get(current)
      } else
        await this.applicationEditorGroup.closeKnownNativeGroup(
          current,
          identity,
          {
            refusal: 'The editor refused to retire an empty Codebook group.',
            pending: 'owned Codebook group removal',
          },
        )
      // The retired group leaves the record until the next confirmed layout names the groups that remain (finding 599); the removal never rejects and is not awaited, so the identity boundary below is released at once.
      if (retiresRecordedGroup)
        void this.leftoverGroups.forgetRecordedGroup(identity)
      return true
    } finally {
      if (this.applicationGroupChange === removal)
        this.applicationGroupChange = previous
    }
  }

  /** Forwards to {@link ApplicationEditorGroup.isOnlyMainEditorGroup}, where this member's body stands; the tests read, call or replace it here. */
  private isOnlyMainEditorGroup(
    ...args: Parameters<ApplicationEditorGroup['isOnlyMainEditorGroup']>
  ): ReturnType<ApplicationEditorGroup['isOnlyMainEditorGroup']> {
    return this.applicationEditorGroup.isOnlyMainEditorGroup(...args)
  }

  /**
   * Releases the main editor's only group in place instead of closing it ({@link ApplicationEditorGroup.isOnlyMainEditorGroup}); called by {@link retireEmptyOwnedGroup}, as when Close All Editors left the empty Application group alone in the main editor (Cycle 0133 D12).
   * The group gets a new identity, so the allocation is gone for every reader that asks by the old one, and the group stays where it is with the lock it has. It is not unlocked: Cursor 3.30.14 closes an empty group whose lock was removed as soon as the next preparation adds the Application's group above it, so that preparation's creation check refused and its run lost the group below the view (Cycle 0133 /ship QA, smoke S2 and its isolation).
   * @param group - The empty owned group, as the caller found it again after its layout read.
   * @example this.retireOnlyMainGroupInPlace(group) // the empty Application group stays, still locked, as the group the next view goes above
   */
  private retireOnlyMainGroupInPlace(group: vscode.TabGroup): void {
    this.editorGroupIdentities.set(group, Symbol())
  }

  /**
   * Parks the retained App and releases its allocated group before {@link restoreRepositoryLayout} restores original article leaves.
   * @param saved - The original article groups and geometry captured before reservation.
   * @param grid - Current measured main scope, including the newly allocated App group.
   * @param assertCurrent - The Return's lifetime, selection and lease guard before new effects.
   * @param retainInput - Keeps the native-input guard alive through final grid confirmation and releases it on every outcome.
   * @returns Whether this Return normalized the added allocation; ordinary/manual layouts remain untouched.
   * @throws For changed original identities, failed native registration or a revoked Return after accepted work drains.
   * @example await this.parkApplicationForRepository(saved, grid, assertCurrent)
   */
  private async parkApplicationForRepository(
    saved: NonNullable<StudyWorkspace['repositoryLayoutOrigin']>,
    grid: MainEditorGrid,
    assertCurrent: () => void,
    retainInput: (
      guard: ReturnType<ArticleLayout['retainArticleReturnInput']>,
    ) => void,
  ): Promise<boolean> {
    const lifetime = this.lifetime,
      plan = this.articleLayout.applicationParkingPlan(saved, grid.groups)
    if (!plan) return false
    const {
      owned,
      panel,
      allocationIdentity,
      destination,
      destinationIdentity,
    } = plan
    grid.assertUnchanged()
    assertCurrent()
    if (!owned.parked)
      this.applicationEditorGroup.assertApplicationReveal(panel)
    retainInput(
      this.articleLayout.retainArticleReturnInput(panel, destinationIdentity),
    )
    // Validate the newly retained input before issuing the first native move, including an already inactive window.
    assertCurrent()
    const previousChange = this.applicationGroupChange
    const removal: NonNullable<StudyWorkspace['applicationGroupChange']> = {
      kind: 'remove',
      identity: allocationIdentity,
    }
    this.applicationGroupChange = removal
    // Parking never transfers cleanup authority to an original group; only the former allocation may still need retirement.
    const parked: NonNullable<StudyWorkspace['applicationGroup']> = owned.parked
      ? owned
      : {
          identity: destinationIdentity,
          layout: grid.layout,
          count: grid.groups.length,
          parked: true,
          retiringIdentity: allocationIdentity,
        }
    try {
      this.applicationGroup = parked
      // Moving the keyboard-owning App must carry its input out of the emptied group; an inactive App preserves the current input.
      if (!owned.parked)
        this.revealPane(panel, destination.viewColumn, !panel.active)
      await waitUntil(
        () => {
          if (this.app !== panel)
            throw new Error('The Application closed during article Return.')
          const actual = vscode.window.tabGroups.all.find(
            (group) =>
              this.editorGroupIdentities.get(group) === destinationIdentity,
          )
          return (
            actual !== undefined &&
            actual.viewColumn === panel.viewColumn &&
            actual.tabs.some((tab) =>
              this.isCodebookPaneInput(tab.input, 'codebook.scopedBrowser'),
            )
          )
        },
        'retained Application parking registration',
        PRESENTATION_READY_TIMEOUT_MS,
      )
      await this.recordParkedApplication(
        parked,
        panel,
        destinationIdentity,
        lifetime,
        assertCurrent,
      )
      assertCurrent()
      // A newer native choice revokes this unissued close; an already accepted close still drains before rejection.
      const retired = await this.retireEmptyOwnedGroup(allocationIdentity)
      // An empty group whose layout check stayed inconclusive was kept, not adopted: the Return says so and can be chosen again (Cycle 0162 ship review pass 3).
      if (retired === 'inconclusive')
        throw new Error(
          'The editor layout changed while article Return read it twice, so the emptied Application group was kept. Choose Return again.',
        )
      if (!retired)
        throw new Error(
          'The Application allocation was adopted during article Return.',
        )
      parked.retiringIdentity = undefined
      const layout = await this.recordParkedApplication(
        parked,
        panel,
        destinationIdentity,
        lifetime,
        assertCurrent,
      )
      if (editorLayoutGroupCount(layout) !== saved.groups.length)
        throw new Error(
          'The original article groups could not be measured after Application removal.',
        )
      if (
        !this.articleLayout.originalArticleGroups(
          saved,
          vscode.window.tabGroups.all,
          0,
          false,
        )
      )
        throw new Error(
          'Original article group identity changed during Return.',
        )
      assertCurrent()
      this.repositoryLayoutRestored = undefined
      return true
    } finally {
      if (this.applicationGroupChange === removal)
        this.applicationGroupChange = previousChange
    }
  }

  /**
   * Records each accepted App move/removal for {@link parkApplicationForRepository} before cancellation can reject the Return.
   * @param parked - The same owner throughout this Return's native transaction.
   * @param panel - The retained renderer whose destination must still match.
   * @param destinationIdentity - Original group allowed to receive this App.
   * @param lifetime - Reader lifetime captured before any move.
   * @param assertCurrent - Preserves an input-revocation error when the passive layout read is refused.
   * @returns The actual accepted main layout, retained for a later explicit recovery.
   * @throws When the lifetime, owner, panel or original destination no longer matches.
   * @example const layout = await this.recordParkedApplication(parked, panel, identity, lifetime, assertCurrent)
   */
  private async recordParkedApplication(
    parked: NonNullable<StudyWorkspace['applicationGroup']>,
    panel: vscode.WebviewPanel,
    destinationIdentity: symbol,
    lifetime: number,
    assertCurrent: () => void,
  ): Promise<unknown> {
    const layout = await this.readPassivePresentationLayout()
    this.assertLifetime(lifetime)
    // A revoked passive read preserves its input error and the pending allocation for explicit recovery.
    if (!layout) assertCurrent()
    const actual = vscode.window.tabGroups.all.find(
      (group) => this.editorGroupIdentities.get(group) === destinationIdentity,
    )
    if (
      !layout ||
      this.applicationGroup !== parked ||
      this.app !== panel ||
      actual?.viewColumn !== panel.viewColumn
    )
      throw new Error('Application ownership changed during article Return.')
    parked.layout = layout
    parked.count = editorLayoutGroupCount(layout) ?? parked.count
    this.layoutReceipt = {
      mode: 'study-reentry',
      signature: JSON.stringify(layout),
      groups: vscode.window.tabGroups.all.map((group) => ({
        group,
        column: group.viewColumn,
      })),
      panes: this.studyPanePositions(),
    }
    this.presentationConfirmed = false
    return layout
  }

  /** Retains new app placement for {@link open}, including panels created earlier by an MCP-first runtime. @example this.ensureApp() */
  private ensureApp(): vscode.WebviewPanel {
    if (this.app) return this.app
    const appColumn = STUDY_PRESENTATIONS[this.presentationMode].appColumn,
      focusedEditor = vscode.window.activeTextEditor
    const preparationSource =
      this.preparationKeyboard.primarySourceEditor(
        vscode.window.tabGroups.all.find(
          (group) => group.viewColumn === vscode.ViewColumn.One,
        ),
      ) ??
      (focusedEditor?.viewColumn === vscode.ViewColumn.One
        ? focusedEditor
        : undefined)
    const registration = new ApplicationRegistration(
      this.applicationRegistrationHost,
      appColumn,
    )
    let panel: vscode.WebviewPanel
    // An earlier host's panes are remembered before this host's own pane makes their view type ambiguous.
    this.rememberInheritedPanes()
    try {
      panel = vscode.window.createWebviewPanel(
        'codebook.scopedBrowser',
        APPLICATION_PANE_TITLE,
        {
          viewColumn: appColumn,
          preserveFocus: true,
        },
        {
          enableScripts: true,
          localResourceRoots: [],
          retainContextWhenHidden: true,
        },
      )
    } catch (error) {
      // No panel disposal event can release registration observers when native creation itself fails.
      registration.dispose()
      throw error
    }
    this.applicationPreparationSource = preparationSource
    this.bindApplicationPanel(panel)
    // MCP can create the app before Open reserves its destination; retain that unfinished placement across callers.
    this.initialAppPlacement = {
      panel,
      column: panel.viewColumn,
      waiters: 0,
      registration: {
        dispose: (): void => registration.dispose(),
        ready: () => registration.isReady(panel),
      },
    }
    panel.onDidDispose(() => registration.dispose())
    this.confirmInitialAppRegistration()
    return panel
  }

  /**
   * Binds the current application owner for cold entry or handoff; retired pane events cannot control replay.
   * @example this.bindApplicationPanel(replacement)
   */
  private bindApplicationPanel(panel: vscode.WebviewPanel): void {
    this.app = panel
    this.summarySurfaces.notePane(panel)
    this.lastApplicationKey = undefined
    // A pane exists again, so the line about the closed one no longer describes the reader.
    if (this.errors.delete('application')) this.publish()
    // Another pane may be drawn at another height over the same bottom panel.
    this.replayPanelHeight.forgetPane()
    panel.webview.onDidReceiveMessage((message) => {
      // Only the current pane counts; a retired one is no longer the learner's.
      if (
        this.app !== panel ||
        answerShortcutListRequest(vscode.commands, message)
      )
        return
      const press = openReplayPressSchema.safeParse(message)
      if (press.success) this.openAwaitedReplay(press.data.studyId)
      else if (isPaneHeightReport(message))
        this.replayPanelHeight.notePaneHeight()
      else this.receiveApplicationMessage(panel, message)
    })
    panel.onDidDispose(() => {
      // A closed pane reports nothing more, so the reveals that waited for its report are answered now.
      this.placementReport.answerPaneFocus(panel)
      if (this.app !== panel) return
      this.presentationTransition?.cancellation.abort(
        new StudyError(
          'PRESENTATION_UNAVAILABLE',
          'The current application pane was closed.',
        ),
      )
      this.app = undefined
      // The learner closed the pane an ended run left: a later replay gives back the columns as they size them from now on, not as they stood before that run.
      if (
        !this.opened &&
        !this.changesTabsItself() &&
        !this.placementReport.panesDisposedHere.has(panel)
      )
        this.layoutBeforeOpen = undefined
      this.applicationPreparationSource = undefined
      this.replayApplicationCovered = false
      // A renderer created for the next pane performs its own first reveal, so a reveal owed to this pane is dropped with it.
      this.dropReplayViewport()
      if (this.recordingActive) this.playback?.hide()
    })
    let visible = panel.visible
    // A new pane starts from the state it has now: only a later change of it counts as its report.
    this.paneReportedActivity.set(panel, panel.active)
    this.panesAwaitingFirstReport.add(panel)
    panel.onDidChangeViewState(() => {
      this.notePlacementViewState('Application', panel)
      if (this.app !== panel) return
      // The pane's active flag is one of the readings of the chat's record, and the editor reports it on this channel.
      this.sampleKeyboardOutsideEditors()
      this.confirmInitialAppRegistration()
      if (visible === panel.visible) return
      visible = panel.visible
      // A pane that was covered tells of no height it got meanwhile.
      this.replayPanelHeight.notePaneHeight()
      this.followReplaySurfaceVisibility(panel, visible)
    })
  }

  /**
   * Pauses or resumes a recording's replay when its Application pane became hidden or visible; called by the view-state listener of {@link bindApplicationPanel} for each change of the pane's visibility.
   * Nothing happens outside a recording or while Codebook itself places the presentation.
   * @param panel - The Application pane that reported the change.
   * @param isVisible - Whether the pane is visible now.
   * @example this.followReplaySurfaceVisibility(panel, panel.visible)
   */
  private followReplaySurfaceVisibility(
    panel: vscode.WebviewPanel,
    isVisible: boolean,
  ): void {
    // Only visibility of the replay surface pauses playback; runtime/debugger exit is unrelated.
    if (!this.recordingActive || this.placingPresentation) return
    this.replayNeedsReveal = true
    // A tab the learner opened over the pane hides a moment that is recorded; the retired moment is labelled as covered, not as missing.
    this.replayApplicationCovered =
      !isVisible && this.isApplicationCoveredByTab(panel)
    this.revealOrHidePlayback(isVisible)
  }

  /**
   * Tells the playback that its surface is visible again or hidden; the last step of {@link followReplaySurfaceVisibility}.
   * @param isVisible - Whether the Application pane is visible now.
   * @example this.revealOrHidePlayback(false) // the playback pauses at its position
   */
  private revealOrHidePlayback(isVisible: boolean): void {
    if (isVisible) this.playback?.reveal()
    else this.playback?.hide()
  }

  /**
   * Tells whether another tab of the Application pane's group is in front of the pane; {@link bindApplicationPanel}'s view-state handler asks when a recording's pane stops being visible.
   * A pane hidden together with its whole editor area (a maximized bottom panel) is still its group's active tab and is not covered.
   * @param panel - The Application pane that reported the change.
   * @returns `true` when the pane's group shows another tab, `false` when the pane is that group's active tab or the group is gone.
   * @example this.isApplicationCoveredByTab(panel) // => true after the learner opened a workspace file in the Application group
   */
  private isApplicationCoveredByTab(panel: vscode.WebviewPanel): boolean {
    const activeTab = vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === panel.viewColumn,
    )?.activeTab
    return Boolean(
      activeTab &&
      !this.isCodebookPaneInput(activeTab.input, 'codebook.scopedBrowser'),
    )
  }

  /**
   * Recognizes the host's unchanged text-editor receipt beside a registered Application; {@link ensureApp} asks before waiting for a source-clear event that VS Code may never send.
   * @param sourceUri - The text-editor URI captured before creating the Application, independently of the active tab.
   * @param sourceColumn - That receipt's original group, including a background editor group.
   * @returns Whether the current reported text editor still has both original identities.
   * @example this.retainsApplicationSourceReceipt('file:///repo/auth.ts', 2) // => true while that receipt is retained
   */
  private retainsApplicationSourceReceipt(
    sourceUri: string | undefined,
    sourceColumn: number | undefined,
  ): boolean {
    const editor = vscode.window.activeTextEditor
    return (
      sourceColumn !== undefined &&
      editor?.viewColumn === sourceColumn &&
      editor.document.uri.toString() === sourceUri
    )
  }

  /** Finishes the owned creation receipt on native events so later MCP-first learner moves remain manual. @example this.confirmInitialAppRegistration() */
  private confirmInitialAppRegistration(): void {
    const placement = this.initialAppPlacement,
      registration = placement?.registration
    if (!placement || !registration || registration.error) return
    try {
      if (!registration.ready()) return
      registration.dispose()
      placement.registration = undefined
      placement.column = placement.panel.viewColumn
    } catch (error) {
      registration.error = error
      registration.dispose()
    }
  }

  /**
   * Creates the Application of an entry that reserves no group for it; called by {@link ReaderEntry.enterComposition} when neither the Live nor the Summary composition does ({@link ApplicationEditorGroup.prepareApplicationGroup}).
   * With another group in the window the pane is created at once. In a window whose only group is empty it is created in the layout queue, because the lock that group may have comes off first ({@link ensureAppInQueue}): a preparation that waited in the queue then finds the pane, and waits for its registration.
   * @param signal - The entry's cancellation.
   * @param firstOpen - Whether the entry is the reader's first.
   * @returns Whether this first entry created the pane, so a refusal closes it; a run's preparation that the queue ran before may have made it instead.
   * @throws The entry's cancellation, its Close, the pane's failed creation, once the lock is given back, or the refusal of a tab or a group that came while the lock came off ({@link unlockOnlyEmptyGroup}).
   * @example const createsApp = await this.createEntryApplication(signal, true) // => true: the Application registers in column 1 of a window with one empty locked group
   */
  private async createEntryApplication(
    signal: AbortSignal | undefined,
    firstOpen: boolean,
  ): Promise<boolean> {
    if (!this.opensApplicationInOnlyEmptyGroup()) {
      const created = !this.app
      this.ensureApp()
      return firstOpen && created
    }
    return this.withLayout(signal, async (_lifetime, assertCurrent) => {
      const { created } = await this.ensureAppInQueue(assertCurrent)
      return firstOpen && created
    })
  }

  /** Says whether a new Application would open in the window's only group, which the editor does not do while that group is empty and locked; asked by {@link createEntryApplication} and {@link unlockOnlyEmptyGroup}. @returns `true` for a reader without its pane whose layout opens the Application in column 1, in a window with one group and no tab. @example this.opensApplicationInOnlyEmptyGroup() // => false once the Application's tab registered, and for a reader whose saved layout is the Living book */
  private opensApplicationInOnlyEmptyGroup(): boolean {
    const [group, ...others] = vscode.window.tabGroups.all
    return (
      !this.app &&
      // A layout that opens the Application in another column (a saved Living book preference) gets a new group from the editor whatever the lock, which the registration waits for (`groupAwaitingPaneTab`).
      STUDY_PRESENTATIONS[this.presentationMode].appColumn ===
        vscode.ViewColumn.One &&
      group?.tabs.length === 0 &&
      !others.length
    )
  }

  /**
   * Creates the Application pane inside the layout queue, with the lock of the window's only group off while the pane registers there; called by {@link createEntryApplication} and {@link ApplicationEditorGroup.reserveApplicationGroup}.
   * An editor opens no webview in its only group while that group is empty and locked, whatever column is named: it adds a group beside it, and reports that group before the pane's tab (VS Code 1.148.0, Issue 398 attempt a11), which the registration check takes for the learner's change. A window comes to that group by a reload with a replay open ({@link retireProvenLeftoverGroup} keeps it), by a lock the learner set, and in Cursor while its Agent chat is no editor part, when a reservation's own new group is the only one left ({@link ApplicationEditorGroup.hasClosedFirstOriginalGroup}). {@link settleInitialApp} gives the lock back.
   * @param assertCurrent - The transaction's lifetime and cancellation guard.
   * @returns The pane, and whether this call created it: another caller may have made one outside the queue since the transaction began (Cycle 0046 OCR1-7).
   * @throws The unlock's refusal when a tab or a group came meanwhile ({@link unlockOnlyEmptyGroup}), before the pane exists, and what `assertCurrent` or the pane's creation throws, once the lock is given back.
   * @example const { panel, created } = await this.ensureAppInQueue(assertCurrent)
   */
  private async ensureAppInQueue(
    assertCurrent: () => void,
  ): Promise<{ panel: vscode.WebviewPanel; created: boolean }> {
    const unlockedGroup = await this.unlockOnlyEmptyGroup()
    try {
      assertCurrent()
      const created = !this.app
      const panel = this.ensureApp()
      // Without a lock to give back, a registration under way keeps the one it owes.
      if (unlockedGroup && this.initialAppPlacement)
        this.initialAppPlacement.unlockedGroup = unlockedGroup
      return { panel, created }
    } catch (error) {
      await this.relockOnlyGroup(unlockedGroup)
      throw error
    }
  }

  /**
   * Takes the lock off the window's only group while that group is empty and the Application would open in it, for {@link ensureAppInQueue}; a window with another group or a tab changes nothing.
   * The extension API cannot read a lock, so the command runs whether or not the group is locked; its report says whether it was ({@link ApplicationEditorGroup.changeActiveEditorGroupLock}). In a window with one group an activation of that group reads like a lock's change, so one layout read comes first: what the editor sent before it, as when the cold start closed a leftover group, has arrived by its answer. Afterwards only the learner changes the window, and the command, which names no group, reaches the group the editor names as active when it runs. A tab model that came with a tab or a group the learner opened meanwhile names no lock ({@link ApplicationEditorGroup.changeActiveEditorGroupLock} skips it), so a report that names the only group is that group's own lock, also when the learner's tab stands in it by then. A report that names another group changes no further lock: the unlock may have reached a lock the learner set on a group opened meanwhile, or the model came with that group's index or label, and a lock command, which names no group either, could reach yet another group (Cycle 0158 review, pass 2); the entry refuses then, as for a group the learner opens while the Application registers (decision O14 of Issue 398). An editor that refuses the command leaves the group as it is.
   * A tab or a group the learner opens while the command runs is a change of the layout the entry began with, as one that comes while the pane registers, and the pane is not created over it: the window is read once more after the command answered, and the entry refuses with the lock given back as {@link ensureAppInQueue} gives it back when its pane fails ({@link relockOnlyGroup}), so only when the report named the only group and only while that group is still the only one. With no confirmed report (none came, as an unlock of a group that was not locked sends none, or one was skipped for the change that came with it) the entry refuses with no lock command.
   * @returns The only group's identity when the report of the unlock names it; `undefined` when no report came.
   * @throws {@link APPLICATION_REGISTRATION_REFUSAL_MESSAGE} when the report names another group, or when a tab or a group came while the command ran (the lock is given back first).
   * @example const unlockedGroup = await this.unlockOnlyEmptyGroup() // => undefined in a window whose only group was not locked
   */
  private async unlockOnlyEmptyGroup(): Promise<symbol | undefined> {
    if (!this.opensApplicationInOnlyEmptyGroup()) return undefined
    await this.executeEditorCommand('vscode.getEditorLayout')
    // Read again: the editor may have told another group meanwhile, whose lock the command would reach.
    if (!this.opensApplicationInOnlyEmptyGroup()) return undefined
    const [onlyGroup] = vscode.window.tabGroups.all
    const onlyGroupIdentity =
      onlyGroup && this.editorGroupIdentities.get(onlyGroup)
    const lock = await this.applicationEditorGroup
      .changeActiveEditorGroupLock('workbench.action.unlockEditorGroup', true)
      .catch((error: unknown) =>
        this.noteRejectedLockCommand(
          'workbench.action.unlockEditorGroup',
          error,
        ),
      )
    // A report of another group: a group came meanwhile, so no further lock changes and the entry refuses.
    if (lock?.reported && lock.identity !== onlyGroupIdentity)
      throw new Error(APPLICATION_REGISTRATION_REFUSAL_MESSAGE)
    // Only a report that names the only group shows that its lock came off, so only then a lock is owed.
    const unlockedGroup = lock?.reported ? onlyGroupIdentity : undefined
    // A tab or group that came while the command ran is the learner's change, which ensureApp() would take for the starting layout: refuse before any pane exists, with the lock given back as the failure of the pane gives it back.
    if (!this.opensApplicationInOnlyEmptyGroup()) {
      await this.relockOnlyGroup(unlockedGroup)
      throw new Error(APPLICATION_REGISTRATION_REFUSAL_MESSAGE)
    }
    return unlockedGroup
  }

  /**
   * Gives the window's only group its lock back once the Application's registration ended ({@link settleInitialApp}) or never began ({@link ensureAppInQueue}, {@link unlockOnlyEmptyGroup}).
   * A group the learner opened meanwhile keeps the lock off: the lock command names no group and could lock that one. When it did (the group opened while the command was on its way), the lock comes off it again.
   * @param unlockedGroup - The identity {@link unlockOnlyEmptyGroup} answered; `undefined` changes nothing.
   * @returns Once the lock is back, or stays off; a lock the editor refuses to set again ends no entry whose Application stands in that group.
   * @example await this.relockOnlyGroup(unlockedGroup) // the Application stands in the locked group
   */
  private async relockOnlyGroup(
    unlockedGroup: symbol | undefined,
  ): Promise<void> {
    const [group, ...others] = vscode.window.tabGroups.all
    if (
      unlockedGroup === undefined ||
      group === undefined ||
      others.length ||
      this.editorGroupIdentities.get(group) !== unlockedGroup
    )
      return
    const lock = await this.applicationEditorGroup
      .changeActiveEditorGroupLock('workbench.action.lockEditorGroup', true)
      .catch((error: unknown) =>
        this.noteRejectedLockCommand('workbench.action.lockEditorGroup', error),
      )
    // The lock names no group either: one it set on another group comes off that group again.
    if (lock?.reported && lock.identity !== unlockedGroup)
      await this.unlockWhileActive(lock.identity)
  }

  /**
   * Takes off a lock that {@link relockOnlyGroup}'s command set on another group than the one it gives the lock back to, while that group is still the active one; called once {@link ApplicationEditorGroup.changeActiveEditorGroupLock} named that group.
   * The unlock command takes no argument and acts on the group the editor names as active when it runs, so it runs only while the group it must reach is that one; a group the learner activated since keeps its lock as it is.
   * @param identity - The group the misdirected relock reached; `undefined` changes nothing.
   * @returns Once the command answered, or at once when that group is no longer the active one; a command the editor refuses changes nothing.
   * @example await this.unlockWhileActive(lock.identity) // the learner's new group is unlocked again
   */
  private async unlockWhileActive(identity: symbol | undefined): Promise<void> {
    if (
      identity === undefined ||
      this.editorGroupIdentities.get(vscode.window.tabGroups.activeTabGroup) !==
        identity
    )
      return
    await this.executeEditorCommand('workbench.action.unlockEditorGroup').then(
      () => undefined,
      (error: unknown) =>
        this.noteRejectedLockCommand(
          'workbench.action.unlockEditorGroup',
          error,
        ),
    )
  }

  /**
   * Writes one Output › Codebook line for an editor lock command that the editor rejected: the entry goes on without it, so the group keeps the lock it had, and the line is the only trace of a lock left on or off; called by {@link unlockOnlyEmptyGroup}, {@link relockOnlyGroup} and {@link unlockWhileActive}, which take its answer in place of a swallowed rejection.
   * The line names the command and the editor's message, with the private roots replaced ({@link sanitizeCause}).
   * @param command - The lock command the editor rejected.
   * @param error - What the rejection threw.
   * @returns `undefined`, the answer of a lock command that changed nothing.
   * @example this.noteRejectedLockCommand('workbench.action.lockEditorGroup', new Error('Native layout command failed')) // writes 'Editor group lock: workbench.action.lockEditorGroup was rejected: Native layout command failed'
   */
  private noteRejectedLockCommand(
    command: Parameters<
      ApplicationEditorGroup['changeActiveEditorGroupLock']
    >[0],
    error: unknown,
  ): undefined {
    this.diagnostics?.info?.(
      `Editor group lock: ${command} was rejected: ${sanitizeCause(error, this.privateRoots())}`,
    )
    return undefined
  }

  /**
   * Writes one Output › Codebook line ({@link APPLICATION_LOCK_NOT_GIVEN_BACK_LINE}) when a Close finds the lock of the window's only group still off for the Application's registration and no caller of {@link settleInitialApp} is left to give it back; called by {@link closePanes} right before it drops the placement.
   * A caller that still waits for the registration gives the lock back as soon as it sees the Close, so a lock it owes is not reported; the one reported is a lock nobody returns, as when a run's preparation ended between {@link ensureAppInQueue} and its wait.
   * @example this.noteLockOwedAtClose() // writes the line once for a placement that owes its lock with no waiting caller; nothing for one whose waiting caller returns it
   */
  private noteLockOwedAtClose(): void {
    const placement = this.initialAppPlacement
    if (placement?.unlockedGroup !== undefined && placement.waiters === 0)
      this.diagnostics?.info?.(APPLICATION_LOCK_NOT_GIVEN_BACK_LINE)
  }

  /**
   * Drains owned app creation for {@link open} before passive layout reads, retaining cancellation and learner-change checks, and gives the window's only group the lock back that was off meanwhile ({@link ensureAppInQueue}).
   * @param signal - The caller's cancellation.
   * @param lifetime - The reader's lifetime the caller began in.
   * @throws The registration's refusal, its bound, the cancellation or a Close.
   * @example await this.settleInitialApp(signal, lifetime)
   */
  private async settleInitialApp(
    signal: AbortSignal | undefined,
    lifetime: number,
  ): Promise<void> {
    const placement = this.initialAppPlacement
    if (placement) placement.waiters++
    try {
      await this.waitForAppRegistration(signal, lifetime)
    } finally {
      if (placement) placement.waiters--
      // The first caller back takes the lock the registration owes and gives it back; every other caller waits for that same return.
      if (placement?.unlockedGroup !== undefined) {
        const unlockedGroup = placement.unlockedGroup
        placement.unlockedGroup = undefined
        placement.relock = this.relockOnlyGroup(unlockedGroup)
      }
      await placement?.relock
    }
    // A Close or a cancellation may have come while the lock went back.
    this.assertLifetime(lifetime)
    signal?.throwIfAborted()
  }

  /**
   * Waits until the editor registered the Application {@link ensureApp} created; the wait of {@link settleInitialApp}.
   * @param signal - The caller's cancellation.
   * @param lifetime - The reader's lifetime the caller began in.
   * @throws The registration's refusal, its bound, the cancellation or a Close.
   * @example await this.waitForAppRegistration(signal, lifetime)
   */
  private async waitForAppRegistration(
    signal: AbortSignal | undefined,
    lifetime: number,
  ): Promise<void> {
    const placement = this.initialAppPlacement,
      registration = placement?.registration
    if (!placement || !registration) return
    await waitUntil(
      () => {
        this.assertLifetime(lifetime)
        this.confirmInitialAppRegistration()
        if (registration.error) {
          this.initialAppPlacement = undefined
          throw registration.error
        }
        return !placement.registration
      },
      'new application native registration',
      PRESENTATION_READY_TIMEOUT_MS,
      signal,
      APPLICATION_REGISTRATION_POLL_MS,
    )
    this.assertLifetime(lifetime)
    signal?.throwIfAborted()
  }

  /**
   * Creates context controls without embedding executable runtime data into HTML.
   * @example this.ensureContext()
   */
  private ensureContext(): void {
    const title = this.recordingActive ? 'Learning summary' : 'codebook · Study'
    if (this.contextPanel) {
      this.contextPanel.title = title
      return
    }
    this.rememberInheritedPanes()
    const contextColumn =
      STUDY_PRESENTATIONS[this.presentationMode].contextColumn
    this.noteCurrentContextCreation(contextColumn)
    const panel = vscode.window.createWebviewPanel(
      'codebook.studyContext',
      title,
      {
        viewColumn: contextColumn,
        preserveFocus: true,
      },
      {
        enableScripts: true,
        localResourceRoots: [],
        retainContextWhenHidden: true,
      },
    )
    this.bindContextPanel(panel)
  }

  /**
   * Probes the current destination synchronously beside {@link ensureContext}'s native creation, preserving actual reservation identity and rejecting newer learner groups.
   * @param contextColumn - The Context destination this immediate creation will request.
   * @example this.noteCurrentContextCreation(contextColumn)
   */
  private noteCurrentContextCreation(contextColumn: vscode.ViewColumn): void {
    // Inspect the actual current model beside panel creation; a stale first-Open group count cannot authorize retiring a learner's newer group.
    const destination = vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === contextColumn,
    )
    if (!destination) this.pendingCreatedContextColumn = contextColumn
    // An actual reservation can have created this still-empty main group before Context exists; keep only that same group identity's pending receipt.
    else if (!this.isPendingContextGroup(destination))
      this.clearPendingContextCreation()
  }

  /**
   * Binds a fresh explanation document for cold entry or handoff without accepting retired controls or receipts.
   * @example this.bindContextPanel(replacement)
   */
  private bindContextPanel(panel: vscode.WebviewPanel): void {
    this.contextPanel = panel
    this.bindPendingContextCreation()
    this.studyPaneReportsKeyboard = false
    this.lastPublished = undefined
    this.lastRendered = undefined
    panel.onDidDispose(() => {
      // A closed pane reports nothing more, so the reveals that waited for its report are answered now.
      this.placementReport.answerPaneFocus(panel)
      if (this.contextPanel !== panel) return
      this.presentationTransition?.cancellation.abort(
        new Error('The current explanation pane was closed.'),
      )
      this.contextPanel = undefined
      this.clearPendingContextCreation()
    })
    // A new pane starts from the state it has now: only a later change of it counts as its report.
    this.paneReportedActivity.set(panel, panel.active)
    this.panesAwaitingFirstReport.add(panel)
    panel.onDidChangeViewState(() => {
      this.notePlacementViewState('Study', panel)
      if (this.contextPanel !== panel) return
      this.bindPendingContextCreation()
      // The pane's active flag is one of the readings of the chat's record, and the editor reports it on this channel.
      this.sampleKeyboardOutsideEditors()
      if (!panel.active) return
      void this.refreshProgress().then(() => {
        if (this.contextPanel === panel) this.publish()
      })
    })
    panel.webview.onDidReceiveMessage((message) => {
      void this.receivePaneMessage(message, 'context', panel).catch((error) => {
        if (this.contextPanel === panel)
          this.report(this.panelFailureKind(message), error)
      })
    })
    panel.webview.html = studyHtml('context')
  }

  /** Reveals the replay summary for commands and recording entry while preserving an already owned bottom keyboard when {@link loadPlayback} requests it.
   * @param signal - Cancels an obsolete Summary entry.
   * @param revealPlayback - Reveals the bottom controls for explicit recording entry only.
   * @param preserveFocus - Reveals both native views without taking the current keyboard; an explicit Summary command keeps its default focus behavior.
   * @param keepsViewsInFront - `true` for an entry an agent asked for ({@link open} with `forAgent`): Observed moments comes to the front of the bottom panel only where it is shown already ({@link LearningSummaryPlace.revealsObservedMoments}, row 621), and a summary whose own view is not shown yet stays behind the view in front of its side bar ({@link LearningSummaryPlace.keepsSummaryBehindSideBarFront}), because opening either container removes the element in front with the keyboard inside even when the focus is kept; the summary's document is made ready, and the learner is told once where the replay's controls wait ({@link LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE}; in Antigravity and Devin Desktop a sentence of {@link SUMMARY_KEPT_BEHIND_AGENT_MESSAGES} with a button that brings the summary to the front).
   * @param isLearnersOwnEntry - Whether the entry is the learner's own replay entry (a Learning Outline click, the library's or the status bar's Open replay, the Activity Bar entry, the Recording tab), the only one that may give the summary a tab of its own in the secondary side bar ({@link LearningSummaryPlace.moveSummaryToOwnSideBarEntryOnce}) and ask about it. A caller that names no entry is an action that only shows the summary (Show Learning Summary, Focus Explanation, Read Explanation, the Study pane's button) and moves nothing: the editor's showing of the view then records `shown` in the profile ({@link LearningSummaryPlace.noteSummaryShown}) and the learner's own first replay open offers the move instead of making it (Issue 405, O9). {@link open} names the answer for every load, so the Wiki's evidence open, which keeps the agent flag off, neither moves the summary nor spends the profile's first move ({@link LearningSummaryPlace.isLearnersOwnReplayEntry}).
   * @example await workspace.showLearningSummary() // Show Learning Summary: the summary shows and nothing moves
   * @example await workspace.showLearningSummary(signal, true, true, false, true) // the learner's Open replay of a replay that stands already
   * @example await workspace.showLearningSummary(signal, false, true, false, false) // the Wiki's evidence open: the summary shows and nothing moves
   */
  async showLearningSummary(
    signal?: AbortSignal,
    revealPlayback = false,
    preserveFocus = false,
    keepsViewsInFront = false,
    isLearnersOwnEntry = false,
  ): Promise<void> {
    if (!this.summaryComposition || this.closing)
      throw new StudyError(
        'EVIDENCE_UNAVAILABLE',
        LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE,
      )
    if (!vscode.window.state.focused)
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'Focus the Codebook work window before reading the learning summary.',
      )
    const lifetime = this.lifetime,
      replay = this.shownReplayIdentity()
    // A replay that stood before the last run is shown again: that run's output leaves its column.
    await this.giveColumnToShownReplay(revealPlayback)
    let lostFocus = false
    // A window round trip cannot renew the earlier focus request.
    const focusSubscription = vscode.window.onDidChangeWindowState((state) => {
      if (!state.focused) lostFocus = true
    })
    const assertCurrent = (): void => {
      this.assertLifetime(lifetime)
      signal?.throwIfAborted()
      if (lostFocus || !vscode.window.state.focused)
        throw new StudyError(
          'PRESENTATION_UNAVAILABLE',
          'The Codebook work window lost focus while opening its learning summary.',
        )
      if (replay !== this.shownReplayIdentity() || !this.summaryComposition)
        throw new StudyError(
          'STALE_PRESENTATION',
          'The selected learning changed while opening its summary.',
        )
    }
    try {
      assertCurrent()
      // The learner's own replay entry gives the summary a tab of its own in the secondary side bar once per profile; an agent's, the Wiki's and an action that only shows the summary never move, write the placement status or ask (F209, Issue 405 D1, Cycle 0161 pass 3, O9).
      if (isLearnersOwnEntry) {
        await this.learningSummaryPlace.moveSummaryToOwnSideBarEntryOnce(
          assertCurrent,
        )
        assertCurrent()
      }
      const focusOptions = preserveFocus ? { preserveFocus: true } : undefined
      // Only explicit replay entry reveals the bottom controls; passive ticks never reopen a closed panel, and an agent's entry switches no panel container.
      if (
        this.learningSummaryPlace.revealsObservedMoments(
          revealPlayback,
          keepsViewsInFront,
        )
      ) {
        await this.replayPanel.reveal(() => {
          // The panel's proof reads a pane first; the learner may have gone on meanwhile.
          assertCurrent()
          return this.executeEditorCommand(
            'codebook.observedMoments.focus',
            focusOptions,
          )
        })
        assertCurrent()
      }
      const keptBehind =
        this.learningSummaryPlace.keepsSummaryBehindSideBarFront(
          keepsViewsInFront,
        )
      // Only a summary that may come in front of the chat's bar stays where it is; any other is brought to the front and awaited.
      if (!keptBehind) {
        await this.summarySurfaces.bringForward(
          preserveFocus,
          assertCurrent,
          signal,
        )
      }
      // A summary view resolved earlier holds the closed replay's placeholder; it gets the reader's document even while it waits behind the chat.
      this.giveSummaryItsDocument()
      this.lastPublished = undefined
      this.publish()
      if (keptBehind) this.learningSummaryPlace.tellSummaryKeptBehindChat()
      await this.noteWidthBesideSummary(!keptBehind)
    } catch (error) {
      // A newer selection superseded this reveal: its own reveal answers the learner, so this one ends without an error (Cycle 0052 task 16).
      if (
        error instanceof StudyError &&
        error.code === 'STALE_PRESENTATION' &&
        replay !== this.shownReplayIdentity()
      )
        return
      throw error
    } finally {
      focusSubscription.dispose()
    }
  }

  /** Forwards to {@link SummarySurfaces.returnKeyboard} for {@link ReplayOpenIntents}, which borrowed the keyboard. @example await this.returnKeyboardToSummary() */
  private returnKeyboardToSummary(): Promise<void> {
    return this.summarySurfaces.returnKeyboard()
  }

  /**
   * Tells whether the editor is Cursor, where the Learning summary stands in the Application pane ({@link SummarySurfaces}); {@link installReaders} turns the Move Learning Summary… control on only there.
   *
   * The answer comes from {@link editorHost}, the one editor identity the rest of the extension reads, so Devin Desktop and Antigravity are explicit cases that take the VS Code layout path here.
   * @returns `true` in Cursor, `false` in VS Code, Devin Desktop, Antigravity and in a host that does not name itself.
   * @example this.isCursorHost() // => true in Cursor 3.23
   */
  private isCursorHost(): boolean {
    return editorHost(vscode.env) === 'cursor'
  }

  /**
   * Lets the learner place the Learning summary: in Cursor by a choice of Codebook's own ({@link SummarySurfaces.askPlace}), elsewhere in the editor's Move View list ({@link LearningSummaryPlace.moveLearningSummary}). The command "Codebook: Move Learning Summary…" and the notices of {@link LearningSummaryPlace} call it.
   * @throws Whatever the profile state or the editor's Move View command rejects with.
   * @example await workspace.moveLearningSummary()
   */
  moveLearningSummary(): Promise<void> {
    return this.isCursorHost()
      ? this.summarySurfaces.askPlace()
      : this.learningSummaryPlace.moveLearningSummary()
  }

  /**
   * Gives the keyboard focus to the active editor group when the Learning summary's view was hidden while its document held the focus; called by that view's visibility listener.
   * Cursor leaves the focus in the hidden webview when its side bar is closed, so no visible element has it; VS Code moves it to the editor itself, where the command changes nothing.
   * A summary whose document last reported that it lost the focus (the learner went on to a chat, a terminal or Run and Debug) is left alone, and so is one that Show Variables hid: there Run and Debug holds the focus on purpose.
   * The document's report that it lost the focus can arrive after the view was hidden (the learner opened another view in the summary's place), so the move waits {@link SUMMARY_FOCUS_RELEASE_WAIT_MS} for it and is dropped when it comes.
   * @example this.releaseHiddenSummaryFocus()
   */
  private releaseHiddenSummaryFocus(): void {
    if (!this.summaryHeldFocus || this.isShowingNativeVariables) return
    clearTimeout(this.summaryFocusRelease)
    this.summaryFocusRelease = setTimeout(() => {
      // The document reported inside the bound that it lost the focus, the summary is shown again, or the reader is closing: the focus is where the learner put it.
      if (
        !this.summaryHeldFocus ||
        this.summaryView?.visible ||
        this.closing ||
        this.disposed
      )
        return
      this.summaryHeldFocus = false
      void this.executeEditorCommand(
        'workbench.action.focusActiveEditorGroup',
      ).then(undefined, (error) => this.report('reader', error))
    }, SUMMARY_FOCUS_RELEASE_WAIT_MS)
  }

  /** Withdraws replay controls on explicit departure or close while leaving the native sidebar and other chat containers intact. @example this.clearLearningSummary() */
  private clearLearningSummary(): void {
    // The document that reported the focus is replaced; its successor reports for itself.
    this.summaryHeldFocus = false
    clearTimeout(this.summaryFocusRelease)
    this.lastRendered = undefined
    this.summarySurfaces.clear()
  }

  /**
   * Gives the Learning summary view the reader's document when it holds the closed replay's placeholder, so the next publish can draw a replay there; called by {@link showLearningSummary} and by {@link loadPlayback} for a recording that loads over a retired test replay.
   * @example this.giveSummaryItsDocument()
   */
  private giveSummaryItsDocument(): void {
    this.summarySurfaces.giveDocument()
  }

  /**
   * Listens to a place of the Learning summary: its messages, its coming and going, and its end; called once for the summary's own view and for each Application pane that can hold it ({@link SummarySurfaces.notePane}).
   * What a place says counts only while it is the one that shows the summary.
   * @param surface - The place.
   * @example this.bindSummarySurface(view)
   */
  private bindSummarySurface(surface: SummarySurface): void {
    surface.webview.onDidReceiveMessage((message: unknown) => {
      // The press that moves the summary into its view is answered there.
      if (isSummaryHere(message)) return
      void this.receivePaneMessage(message, 'context', surface).catch(
        (error) => {
          if (this.summaryView === surface)
            this.report(this.panelFailureKind(message), error)
        },
      )
    })
    surface.onDidDispose(() => {
      if (this.summaryView !== surface) return
      this.summaryHeldFocus = false
      clearTimeout(this.summaryFocusRelease)
      this.lastRendered = undefined
    })
    surface.onDidChangeVisibility(() => {
      // Collapsing the summary never moves the playhead or borrows a live debugger.
      if (this.learningSummaryPlace.isSummaryViewInState(surface, true)) {
        this.learningSummaryPlace.noteSummaryShown(true)
        // The Study panel is visible again: the step decisions are read again (another window may have changed them).
        this.stepUnderstanding.refresh()
        this.lastPublished = undefined
        this.publish()
      }
      if (this.learningSummaryPlace.isSummaryViewInState(surface, false))
        this.releaseHiddenSummaryFocus()
    })
  }

  /**
   * Gives a replay's Learning summary to the place that shows it from now on; {@link SummarySurfaces} calls it when an Application pane came or closed in Cursor, and when the learner chose another place.
   * The place answers with `ready` once its page runs, and gets the replay then. A reader that closes gives no page: it takes no message any more, so the page would stay as it was drawn first.
   * @example this.summaryPlaceChanged()
   */
  private summaryPlaceChanged(): void {
    if (!this.summaryComposition || this.closing) return
    this.summaryHeldFocus = false
    clearTimeout(this.summaryFocusRelease)
    this.lastRendered = undefined
    this.giveSummaryItsDocument()
  }

  /**
   * Registers native readers once, keeping checkbox persistence under explicit learner control; the constructor calls it at activation.
   * In Cursor it also turns on the context key that shows "Codebook: Move Learning Summary…" in the Learning summary's title and in the Command Palette for the whole editor session, so the step stays reachable when the offer's notification is gone.
   * @example this.installReaders()
   */
  private installReaders(): void {
    if (this.outline) return
    // Cursor removes an information notification with a button after about 15 s; the title action and the palette entry stay.
    if (this.isCursorHost())
      void this.executeEditorCommand(
        'setContext',
        SUMMARY_PLACEMENT_CONTEXT_KEY,
        true,
      ).then(undefined, (error: unknown) => this.report('layout', error))
    this.observeEditorGroups()
    this.watchKeyboardOutsideEditors()
    this.disposables.push(
      vscode.window.tabGroups.onDidChangeTabGroups((event) => {
        this.placementReport.notePlacementGroupEvent(event)
        this.invalidateClosedContextCreation(event)
        this.observeEditorGroups(event)
        this.runStopFiles.noteActiveMainGroup()
        this.bindPendingContextCreation()
        this.outputTerminalColumn.scheduleRecordOfGrid()
        this.publishAfterTabChange()
      }),
    )
    this.disposables.push(
      vscode.window.tabGroups.onDidChangeTabs((event) => {
        this.placementReport.notePlacementTabEvent(event)
        this.outputTerminalColumn.noteClosedOutputTerminalTabs(event)
        this.runStopPreviews.forgetClosed(vscode.window.tabGroups.all)
        // The recorded groups follow the tabs that leave with a tab event only (Cursor 3.30.14's Close All Editors, Cycle 0133 D12).
        this.presentationGuards.noteObservedGroupTabs()
        // A click on a tab of another group can arrive as a tab event before its group event.
        this.runStopFiles.noteActiveMainGroup()
        // A closed run tab is no leftover any more: a tab the learner opens again in its place is theirs. A closed copy in another group leaves the note of the one still in front of the pane.
        for (const tab of event.closed)
          if (
            tab.input instanceof vscode.TabInputText &&
            !this.runStopFiles.applicationGroupHolds(tab.input.uri)
          )
            this.leftoverStopTabUris.delete(tab.input.uri.toString())
        // Real closure ends every existing focus receipt for that type; wrapper refresh alone does not close a tab.
        for (const tab of event.closed)
          if (tab.input instanceof vscode.TabInputWebview) {
            const kind = tab.input.viewType
            this.webviewCloseRevisions.set(
              kind,
              (this.webviewCloseRevisions.get(kind) ?? 0) + 1,
            )
          }
        // VS Code can deliver the new tab without replacing its group wrapper; no focus event is required to bind its creation.
        this.bindPendingContextCreation()
        this.outputTerminalColumn.scheduleRecordOfGrid()
        this.publishAfterTabChange()
      }),
    )
    this.highlight = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor(
        'editor.stackFrameHighlightBackground',
      ),
    })
    this.sourceIdentity = vscode.window.createTextEditorDecorationType({
      after: { color: new vscode.ThemeColor('descriptionForeground') },
    })
    this.disposables.push(
      vscode.workspace.registerTextDocumentContentProvider(
        STUDY_SOURCE_SCHEME,
        {
          onDidChange: this.sourceChanges.event,
          provideTextDocumentContent: (uri) => this.provideSource(uri),
        },
      ),
    )
    this.outline = vscode.window.createTreeView('codebook.learningOutline', {
      manageCheckboxStateManually: true,
      treeDataProvider: {
        onDidChangeTreeData: this.treeChanges.event,
        getChildren: async () => {
          await this.initialize()
          const { noStudySelected, progressByItem } = this.message().model
          // Without an open study there is no article to list.
          return noStudySelected ? [] : progressByItem.map((item) => item.id)
        },
        getParent: () => undefined,
        getTreeItem: (itemId) => {
          const model = this.message().model,
            value = model.progressByItem.find((item) => item.id === itemId)
          const item = new vscode.TreeItem(
            value?.title ?? 'Learning item unavailable',
            vscode.TreeItemCollapsibleState.None,
          )
          item.id = itemId
          // Native TreeView can finish an older children request after the selected profile changes.
          if (!value) {
            item.description = 'No longer in the selected study'
            return item
          }
          item.description = !value.known
            ? 'Current source unavailable'
            : value.reviewNeeded
              ? 'Review needed'
              : value.understood
                ? 'Learner understood'
                : 'Not marked'
          item.command = {
            command: 'codebook.selectLearningItem',
            title: 'Read learning item',
            arguments: [itemId],
          }
          // Current progress stays visible after drift, but only the displayed captured context is editable in Study.
          if (
            value.known &&
            (model.selection.profile !== REPOSITORY_BROWSER_PROFILE ||
              !model.sourceChanged)
          )
            item.checkboxState = value.understood
              ? vscode.TreeItemCheckboxState.Checked
              : vscode.TreeItemCheckboxState.Unchecked
          else if (model.selection.profile === REPOSITORY_BROWSER_PROFILE)
            item.tooltip =
              'Read the article to review current citations; the Study checkbox applies to its captured source.'
          return item
        },
      },
    })
    this.disposables.push(
      this.outline,
      this.outline.onDidChangeVisibility(() => {
        this.lastOutlineSelection = undefined
        this.syncOutline()
      }),
      this.outline.onDidChangeCheckboxState((event) => {
        for (const [itemId, state] of event.items) {
          // A queued checkbox from the previous profile has no authority over the current learning items.
          if (
            !this.message().model.progressByItem.some(
              (item) => item.id === itemId,
            )
          )
            continue
          void this.understand(
            state === vscode.TreeItemCheckboxState.Checked,
            itemId,
            undefined,
            'current',
          ).catch((error) => this.report('progress', error))
        }
      }),
    )
    this.disposables.push(
      vscode.window.registerWebviewViewProvider(
        'codebook.learningSummary',
        {
          resolveWebviewView: (view) => {
            view.webview.options = {
              enableScripts: true,
              localResourceRoots: [],
            }
            this.summarySurfaces.noteView(view)
            this.bindSummarySurface(view)
            view.onDidDispose(() => this.summarySurfaces.forgetView(view))
            // The summary stands in the Application pane; the view says so.
            if (this.summaryView !== view) return
            this.lastPublished = undefined
            this.lastRendered = undefined
            // The editor resolves a view when it first shows it, and sends no visibility event for that first showing.
            this.learningSummaryPlace.noteSummaryShown(Boolean(view.visible))
            if (this.summaryComposition) {
              this.giveSummaryItsDocument()
              this.publish()
            } else this.clearLearningSummary()
          },
        },
        { webviewOptions: { retainContextWhenHidden: true } },
      ),
    )
    this.disposables.push(
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        void this.fillPaneOfTrustedFolder()
      }),
      vscode.window.registerWebviewViewProvider(
        'codebook.observedMoments',
        {
          resolveWebviewView: async (view) => {
            this.moments = view
            this.momentsReportsKeyboard = false
            this.replayPanelHeight.forgetStrip()
            this.replayPanel.noteFirstShown()
            view.webview.options = {
              enableScripts: true,
              localResourceRoots: [],
            }
            view.webview.html = studyHtml(
              'moments',
              vscode.workspace.isTrusted
                ? undefined
                : UNTRUSTED_FOLDER_PANE_TEXT,
            )
            // Disposed or replaced panel documents cannot send actions into a later replay.
            // The listener returns its handling, which the editor ignores, so a test can tell when a message's handling ended (Cycle 0052 task 8).
            view.webview.onDidReceiveMessage((message) =>
              this.moments === view
                ? this.receivePaneMessage(message, 'moments', view).catch(
                    (error) => {
                      if (this.moments === view)
                        this.report(this.panelFailureKind(message), error)
                    },
                  )
                : undefined,
            )
            view.onDidDispose(() => {
              if (this.moments === view) {
                this.moments = undefined
                this.momentsReportsKeyboard = false
                this.lastPublished = undefined
                this.publish()
              }
            })
            view.onDidChangeVisibility(() => {
              if (this.moments === view) {
                // A hidden or replaced bottom view cannot claim a later recording's keyboard, and its panel is the learner's from then on.
                if (!view.visible) {
                  this.momentsReportsKeyboard = false
                  this.replayPanel.forget()
                  this.replayPanelHeight.noteHidden()
                }
                this.lastPublished = undefined
                this.publish()
              }
            })
            // A restored Activity Bar view can resolve before any command initializes its workspace snapshot.
            await this.initialize().catch((error: unknown) => {
              // In a folder not trusted yet nothing can be read. A failure here would leave the editor's error in this pane for good; the pane says so instead, and fills once the learner trusts the folder ({@link fillPaneOfTrustedFolder}).
              if (vscode.workspace.isTrusted) throw error
            })
            if (this.moments === view) {
              this.lastPublished = undefined
              this.publish()
            }
          },
        },
        { webviewOptions: { retainContextWhenHidden: true } },
      ),
    )
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        this.confirmInitialAppRegistration()
        // The paused file the editor opens for a stop its own handling brings gets the keyboard at once.
        this.pauseKeyboard.handOverAtPausedFileOpening(editor)
      }),
    )
    // A recorded-source slot brought back into view, with the keyboard or without it, gets its stopped line and label again: the editor drops them with a hidden tab. The redraw never scrolls the learner back to the line.
    this.disposables.push(
      vscode.window.onDidChangeVisibleTextEditors(() =>
        this.nodeReplayMoments.decorateNodeSourceSlot(),
      ),
    )
    this.disposables.push(
      vscode.workspace.onDidChangeTextDocument((event) => {
        const study = this.selectedStudy(true)
        if (
          study !== undefined &&
          study.descriptor?.sources.some(
            (source) =>
              join(this.repositorySources!.workspace, source.path) ===
              event.document.uri.fsPath,
          )
        )
          this.scheduleCitationRefresh()
      }),
    )
  }

  /**
   * Reads the source text a sealed Node history holds for one stop; called by {@link provideSource} for a `node-history` address.
   * @param pathSegments - The address's path: `node-history`, the study id, the stop's sequence and the hash of its source.
   * @returns The recorded text whose hash the address, the stop and the text itself agree on.
   * @throws When the address is malformed, or its history, stop or matching source is gone.
   * @example await this.readRecordedNodeSource(['node-history', studyId, '12', hash]) // => 'export function add(…'
   */
  private async readRecordedNodeSource(
    pathSegments: string[],
  ): Promise<string> {
    const [, studyIdText, sequenceText, expectedHash] = pathSegments,
      studyId = studyIdSchema.parse(studyIdText)
    const sequence = z.number().int().positive().parse(Number(sequenceText))
    const history = await this.nodeHistoryStore?.read(studyId)
    const stop = history?.entries.find(
      (entry) => entry.type === 'stop' && entry.sequence === sequence,
    )
    if (!stop || stop.type !== 'stop')
      throw new Error(
        'This captured Node source revision is unavailable or no longer matches its sealed history.',
      )
    const source = stop.debuggerSnapshot.frames[0]?.source
    if (
      !source ||
      source.name !== stop.source.path ||
      source.hash !== expectedHash ||
      source.hash !== stop.source.hash ||
      sha256(source.text) !== source.hash
    )
      throw new Error(
        'This captured Node source revision is unavailable or no longer matches its sealed history.',
      )
    return source.text
  }

  /** Resolves this workspace's immutable captured sources after reload and currently cached opaque source views for the native provider. @example await this.provideSource(uri) */
  private async provideSource(uri: vscode.Uri): Promise<string> {
    await this.initialize()
    if (
      uri.authority !== this.library!.workspaceKey ||
      uri.query ||
      uri.fragment
    )
      throw new Error('Captured source belongs to another workspace.')
    const cached = this.documents.get(uri.toString())
    if (cached !== undefined) return cached
    // A test replay's recorded-source slot serves the moment it shows; a slot no replay holds now (a tab the editor restored) reads as the placeholder.
    if (isNodeSourceSlotPath(uri.path))
      return this.nodeSourceSlot?.uri.toString() === uri.toString()
        ? this.nodeSourceSlot.text
        : this.recordedSourcePlaceholder()
    // A view is ephemeral presentation, never a recoverable hash-addressed saved snapshot.
    if (isLiveSourceViewUri(uri))
      throw new Error(
        'This captured source view is unavailable. Open the selected captured source again.',
      )
    const pathSegments = uri.path.split('/').filter(Boolean)
    if (pathSegments[0] === 'node-history')
      return this.readRecordedNodeSource(pathSegments)
    const [studyId, itemText, hash] = pathSegments
    const itemId = learningItemSchema.parse(decodeURIComponent(itemText ?? ''))
    const study =
      studyId !== 'source-derived'
        ? await this.library!.readStudy(studyIdSchema.parse(studyId))
        : undefined
    const source =
      study?.observations.find(
        (value) => value.itemId === itemId && value.source.hash === hash,
      )?.source ??
      (study !== undefined && describeStudy(study).items[0]!.id === itemId
        ? study.descriptor?.sources.find((source) => source.hash === hash)
        : undefined)
    if (!source || source.hash !== hash)
      throw new Error('This captured source revision is unavailable.')
    return source.text
  }

  /**
   * Serializes native layout ownership across entry, Return and Close; accepted host effects drain before newer intents.
   * @param signal - Cancellation checked before admission and after an earlier operation drains.
   * @param operation - The sole operation admitted under this reader lifetime and navigation identity.
   * @returns Its result after the same pending promise drains and relinquishes the queue.
   * @throws The operation failure, cancellation or superseding lifetime/navigation error.
   * @example const panel = await this.withLayout(signal, async () => this.ensureApp())
   */
  /** Waits for an in-flight {@link arranging} promise while waking immediately if `signal` aborts, so cancelled reservations never hang behind a wedged layout operation. */
  private async awaitQueueTurn(
    pending: Promise<unknown>,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const settled = pending.catch(() => undefined)
    if (!signal || signal.aborted) {
      if (!signal) await settled
      return
    }
    let onAbort = (): void => undefined
    const aborted = new Promise<void>((resolve) => {
      onAbort = resolve
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      await Promise.race([settled, aborted])
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  private async withLayout<Result>(
    signal: AbortSignal | undefined,
    operation: (lifetime: number, assertCurrent: () => void) => Promise<Result>,
  ): Promise<Result> {
    const lifetime = this.lifetime,
      navigation = this.repositoryNavigation
    const assertCurrent = (): void => {
      this.assertLifetime(lifetime)
      signal?.throwIfAborted()
      // A newer article owns subsequent native work once already issued effects have drained.
      if (navigation !== undefined && navigation !== this.repositoryNavigation)
        throw new Error('Evidence navigation was superseded.')
    }
    assertCurrent()
    // A later explicit navigation must drain an accepted host command before applying its own target; an aborted caller exits immediately without touching the running operation.
    while (this.arranging) {
      await this.awaitQueueTurn(this.arranging, signal)
      assertCurrent()
    }
    const pending = (this.arranging = operation(lifetime, assertCurrent))
    try {
      return await pending
    } finally {
      if (this.arranging === pending) this.arranging = undefined
    }
  }

  /** Forwards to {@link MeasurementBorrow.hasMainEditorFocus}, where this member's body stands; the tests read, call or replace it here. */
  private hasMainEditorFocus(
    ...args: Parameters<MeasurementBorrow['hasMainEditorFocus']>
  ): ReturnType<MeasurementBorrow['hasMainEditorFocus']> {
    return this.measurementBorrow.hasMainEditorFocus(...args)
  }

  /** Forwards to {@link MeasurementBorrow.readPassivePresentationLayout}, where this member's body stands; the tests read, call or replace it here. */
  private readPassivePresentationLayout(
    ...args: Parameters<MeasurementBorrow['readPassivePresentationLayout']>
  ): ReturnType<MeasurementBorrow['readPassivePresentationLayout']> {
    return this.measurementBorrow.readPassivePresentationLayout(...args)
  }

  /**
   * Gives the keyboard back to a text editor of another editor part that holds editors, VS Code's floating window of text editors, after a layout read borrowed the main editor's first group because no text editor of that window proves the main editor ({@link readMainEditorGrid}, Cycle 0046 rows 689 and 708). VS Code's numbered focus command of a group's column counts the groups of every editor part, raises the floating window and focuses that group (1.140.0 `workbench.desktop.main.js` 987:4284), and the group's focus gives its active editor, the learner's file, the keyboard with its selection and scroll as they were. Nothing is run for a column within the measured ones, for a column with no numbered command (beyond the eighth), and while no group beyond the measured columns holds an editor: Cursor's chat part holds none, and its column's numbered command would open a new empty group in the main editor.
   * @param editor - The text editor that had the keyboard before the borrow.
   * @param column - That editor's column.
   * @param groupCount - The number of groups the read after the borrow measured as the main editor's.
   * @param beforeScopeFocus - The caller's notice of the focus this return gives, so the Repository Wiki's navigation takes it for the reader's own.
   * @param signal - The measurement's cancellation.
   * @throws When the group's focus does not report that editor within {@link PRESENTATION_READY_TIMEOUT_MS}.
   * @example await this.giveKeyboardBackBeyondMainEditor(editor, 3, 1, undefined, signal) // readme.md in the floating window's second group has the keyboard again
   */
  private async giveKeyboardBackBeyondMainEditor(
    editor: vscode.TextEditor,
    column: number,
    groupCount: number,
    beforeScopeFocus: ((acquire?: RepositoryFocusTarget) => void) | undefined,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const command = focusEditorGroupCommand(column)
    if (
      column <= groupCount ||
      !command ||
      this.measurementBorrow.holdsOnlyChatsBeyond(groupCount)
    )
      return
    const uri = editor.document.uri.toString()
    /** Tells that the editor that had the keyboard is the active text editor in its column again, a side of a diff placed by its diff's group (row 720). */
    const editorFocused = (): boolean =>
      vscode.window.activeTextEditor?.document.uri.toString() === uri &&
      this.measurementBorrow.textEditorColumnOf(
        vscode.window.activeTextEditor,
      ) === column
    beforeScopeFocus?.({
      matchesEditor: editorFocused,
      matchesGroup: () =>
        vscode.window.tabGroups.activeTabGroup.viewColumn === column,
    })
    await this.executeEditorCommand(command)
    await waitUntil(
      editorFocused,
      "the floating window's editor focus",
      PRESENTATION_READY_TIMEOUT_MS,
      signal,
    )
    // The measurement gave the keyboard back itself (row 719).
    this.mainEditorFocusReturns++
  }

  /** Records a Column-2+ borrowed editor (and its tracked group identity) on {@link borrowedSourceAtMeasurement} when measurement borrows beside an owned output terminal so focus return recognizes it across left-column shifts. */
  private noteBorrowedMeasurementSource(
    borrowed:
      | {
          readonly editor: vscode.TextEditor
          readonly fromOutputTerminal: boolean
        }
      | undefined,
  ): void {
    if (
      !borrowed?.fromOutputTerminal ||
      borrowed.editor.viewColumn === undefined
    )
      return
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === borrowed.editor.viewColumn,
    )
    this.borrowedSourceAtMeasurement = {
      groupIdentity: group ? this.editorGroupIdentities.get(group) : undefined,
      viewColumn: borrowed.editor.viewColumn,
      uri: borrowed.editor.document.uri.toString(),
    }
  }

  /**
   * Lists the canonical paths of the files of every stop the window's runs declared; read by the paused-file watch of a repository run's lease ({@link presentation}).
   * The set is read anew at each call, because a run declares its stops when its configuration resolves, after its lease exists.
   * @param toPath - How each path is written; canonical by default, `(path) => path` to open the files.
   * @param runId - Limits the read to the run whose object has this id (a lease's own stops), so the service's id of a page's run finds none; omitted, every run of the window counts.
   * @returns The stop files; empty when the window has no single workspace folder or no run declared a stop.
   * @example this.declaredRunStopFiles().has(canonicalFsPath(fsPath)) // => true for src/index.tsx of a run that stops there
   */
  private declaredRunStopFiles(
    toPath?: (joinedPath: string) => string,
    runId?: RunId | RuntimeId,
  ): ReadonlySet<string> {
    let workspaceRoot: string
    try {
      workspaceRoot = requireWorkspace()
    } catch {
      // No single workspace folder: no run can have opened a file here.
      return new Set()
    }
    return runStopFilePaths(
      [...(this.service?.records.values() ?? [])].flatMap((record) =>
        // A lease asks for its own run only.
        record.definition &&
        (runId === undefined || record.runtime?.id === runId)
          ? [record.definition.configuration]
          : [],
      ),
      workspaceRoot,
      toPath,
    )
  }

  /**
   * Keeps every preview tab before Codebook brings something beside them that would take their place: a pane, or the file a run's debugger opens at a stop; called by {@link ApplicationEditorGroup.runApplicationPreparation} and {@link OutputTerminalColumn.reserveOutputTerminalPlace} for a run, and by {@link MainEditorMeasurement.run} before it borrows the main editor's focus.
   * Beside the output of a run that goes on nothing is left to keep: the learner's tabs were kept as the output came, and a preview since then is a stop's file, which the next stop replaces. Beside one that outlived its run ({@link keptOutputs}) a preview may be the learner's next click.
   * @param signal - The caller's cancellation.
   * @throws What {@link keepPreviewTabs} throws.
   * @example await this.keepPreviewsForPanes(signal) // logo.png, opened by one click, survives the first stop
   */
  private async keepPreviewsForPanes(
    signal: AbortSignal | undefined,
  ): Promise<void> {
    if (
      !this.keptOutputs.isEmpty ||
      !this.outputTerminalColumn.activeOwnedOutputTerminalGroupForStudy()
    )
      await this.keepPreviewTabs(signal, 'all')
  }

  /**
   * Keeps the window's preview tabs open where they stand, so no pane replaces one and none is asked about: a file opened by one click, an image, or a file an earlier run's debugger left. Called by {@link assertPreviewsKept} and {@link keepPreviewsForPanes}, and for a run's stop files at the start of {@link MainEditorMeasurement.run}.
   * Why it exists: Cursor reports no primary focus beside a preview, and a moved pane takes a preview's place, so the Study refused and the chat had to ask the learner to double-click or close an ordinary tab (seen natively).
   * The tabs are kept one after the other, and each is read again before its turn: a learner who closed it or brought another tab in front of it meanwhile keeps their choice.
   * @param signal - The caller's cancellation.
   * @param which - `'run stops'` keeps only the unedited files in front that a run of this window declared as stops, as a measurement that moves nothing leaves the learner's previews as they are.
   * @returns Once the tabs are kept; one the editor did not keep stays a preview, which the caller's own check names.
   * @throws The signal's reason or the editor's error when the caller was cancelled meanwhile; a refused step is no error.
   * @example await this.keepPreviewTabs(signal, 'all') // sign-in-form.tsx, opened by one click, is no longer a preview
   */
  private async keepPreviewTabs(
    signal: AbortSignal | undefined,
    which: 'all' | 'run stops',
  ): Promise<void> {
    const listed =
      which === 'all' ? this.keepablePreviews() : this.runStopPreviewsInFront()
    for (const preview of listed) {
      signal?.throwIfAborted()
      // An earlier step was awaited: only the tab that stands there now is kept, never the one that was listed.
      const standing = this.keepablePreviews().find((candidate) =>
        this.isSamePreview(candidate, preview),
      )
      if (!standing) continue
      try {
        await this.keepPreviewTab(standing)
      } catch (error) {
        if (signal?.aborted) throw error
      }
    }
  }

  /**
   * Says whether a preview is the one {@link keepPreviewTabs} listed before it waited: the same file, or without one the same title, as the same kind of tab, in the same group and as far in front. Cursor builds every group and tab object anew at a tab change, so no object tells it; a name alone does not either, as every folder can hold an index.ts.
   * @param now - A preview that stands now.
   * @param listed - The preview as it was listed.
   * @returns `false` for a file the learner opened in its place.
   * @example this.isSamePreview(now, listed) // => false for b/index.ts in the place of a/index.ts
   */
  private isSamePreview(
    now: ReturnType<StudyWorkspace['keepablePreviews']>[number],
    listed: typeof now,
  ): boolean {
    const placeOf = ({ group }: typeof now): symbol | vscode.ViewColumn =>
      this.editorGroupIdentities.get(group) ?? group.viewColumn
    const nameOf = ({ uri, tab }: typeof now): string =>
      uri?.toString() ?? tab.label
    return (
      placeOf(now) === placeOf(listed) &&
      now.isFront === listed.isFront &&
      nameOf(now) === nameOf(listed) &&
      Reflect.getPrototypeOf(Object(now.tab.input)) ===
        Reflect.getPrototypeOf(Object(listed.tab.input))
    )
  }

  /**
   * Lists the previews a run's own debugger opened and nobody edited; asked by {@link keepPreviewTabs} for a plain measurement.
   * @returns Those of {@link keepablePreviews} that stand in front and show a file the window's runs declared as a stop.
   * @example this.runStopPreviewsInFront().map(({ tab }) => tab.label) // => ['sign-in-form.tsx']
   */
  private runStopPreviewsInFront(): ReturnType<
    StudyWorkspace['keepablePreviews']
  > {
    const runSourceFiles = this.declaredRunStopFiles()
    if (!runSourceFiles.size) return []
    return this.keepablePreviews().filter(
      ({ tab, uri, isFront }) =>
        isFront &&
        !tab.isDirty &&
        tab.input instanceof vscode.TabInputText &&
        uri !== undefined &&
        runSourceFiles.has(canonicalFsPath(uri.fsPath)),
    )
  }

  /**
   * Keeps one preview tab; the step of {@link keepPreviewTabs}.
   * An unedited file in front of its group is shown again as a kept tab. Every other tab is kept by the editor's own Keep Editor, which, given a tab's file, acts on that tab in its group, also behind another tab: its title loses the italics, and no focus, order or text changes (read in VS Code 1.151.1, Cursor 3.36.6, Devin Desktop 1.149.1 and Antigravity 2.10.0). Without a file the command acts on the tab in front of the active group.
   * @param preview - The tab, as {@link keepablePreviews} lists it.
   * @throws The editor's refusal.
   * @example await this.keepPreviewTab(preview)
   */
  private async keepPreviewTab({
    group,
    tab,
    uri,
    isFront,
  }: ReturnType<StudyWorkspace['keepablePreviews']>[number]): Promise<void> {
    if (
      uri &&
      isFront &&
      !tab.isDirty &&
      tab.input instanceof vscode.TabInputText
    ) {
      await this.showTextDocumentNoted(uri, {
        viewColumn: group.viewColumn,
        preserveFocus: true,
        preview: false,
      })
      return
    }
    await this.executeEditorCommand(
      'workbench.action.keepEditor',
      ...(uri ? [uri] : []),
    )
  }

  /**
   * Lists the preview tabs that {@link keepPreviewTabs} can keep.
   * @returns Each with its group, its file (`undefined` for a page without one, listed only in front of the active group) and whether it is in front. Not listed: Codebook's own panes and captured sources, and the files of an ended run's stops in a column of their own while a replay opens, which takes that column ({@link closeRunPreviewColumn}).
   * @example this.keepablePreviews().map(({ tab }) => tab.label) // => ['sign-in-form.tsx']
   */
  private keepablePreviews(): {
    group: vscode.TabGroup
    tab: vscode.Tab
    uri: vscode.Uri | undefined
    isFront: boolean
  }[] {
    const opensReplay = this.showsReplay()
    return vscode.window.tabGroups.all
      .filter(
        (group) => !opensReplay || !this.runStopPreviews.isRunColumn(group),
      )
      .flatMap((group) =>
        group.tabs
          .filter(
            (tab) =>
              tab.isPreview &&
              !this.isCodebookPaneInput(tab.input) &&
              !this.isCapturedSourceInput(tab.input),
          )
          .map((tab) => ({
            group,
            tab,
            uri: fileOfTabInput(tab.input),
            isFront: group.activeTab === tab,
          })),
      )
      .filter(
        ({ group, uri, isFront }) =>
          uri !== undefined ||
          (isFront &&
            group.viewColumn ===
              vscode.window.tabGroups.activeTabGroup.viewColumn),
      )
  }

  /**
   * Measures the main editor part before {@link arrange} or presentation placement; global chat/floating groups remain protected outside its leaves.
   * @param signal - Cancellation of the measurement.
   * @param assertCurrent - The caller's check that its entry is still current.
   * @param acquireSourceFocus - Takes the main editor's keyboard through the requested citation where the first group has no identifiable tab.
   * @param beforeScopeFocus - Hands the reader a measurement's announced focus target.
   * @param keepKeyboardBeyondMain - `true` when the caller runs a layout command next: `vscode.setEditorLayout` acts on the active part, so a keyboard the measurement borrowed from a text editor beyond the main editor (VS Code's floating window) stays in the main editor's first group until the caller gives it back with the grid's `returnKeyboardBeyondMain`, after its command (Cycle 0161 P7); left out, the measurement gives it back before it returns.
   * @returns The measured main grid; its `returnKeyboardBeyondMain` gives back the keyboard kept for the caller, and does nothing when none was kept.
   * @example const grid = await this.readMainEditorGrid(signal, assertCurrent)
   */
  private async readMainEditorGrid(
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
    acquireSourceFocus?: () => Promise<() => void>,
    beforeScopeFocus?: (acquire?: RepositoryFocusTarget) => void,
    keepKeyboardBeyondMain = false,
  ): Promise<MainEditorGrid> {
    return await new MainEditorMeasurement(this.mainEditorMeasurementHost, {
      signal,
      assertCurrent,
      acquireSourceFocus,
      beforeScopeFocus,
      keepKeyboardBeyondMain,
    }).run()
  }

  /** Forwards to {@link PresentationReceipts.studyPanePositions}, where this member's body moved (Cycle 0094 task 13). */
  private studyPanePositions(): StudyPanePositions {
    return this.presentationReceipts.studyPanePositions()
  }

  /** Forwards to {@link PresentationReceipts.hasStudyPaneColumns}, where this member's body moved (Cycle 0094 task 13). */
  private hasStudyPaneColumns(): boolean {
    return this.presentationReceipts.hasStudyPaneColumns()
  }

  /** Forwards to {@link PresentationReceipts.hasRetainedStudyTopology}, where this member's body moved (Cycle 0094 task 13). */
  private hasRetainedStudyTopology(
    signal?: AbortSignal,
    beforeScopeFocus?: (acquire?: RepositoryFocusTarget) => void,
  ): Promise<boolean> {
    return this.presentationReceipts.hasRetainedStudyTopology(
      signal,
      beforeScopeFocus,
    )
  }

  /** Forwards to {@link PresentationReceipts.sameStudyPanePositions}, where this member's body moved (Cycle 0094 task 13). */
  private sameStudyPanePositions(
    previous: StudyPanePositions,
    sourceTargetColumn?: vscode.ViewColumn,
  ): boolean {
    return this.presentationReceipts.sameStudyPanePositions(
      previous,
      sourceTargetColumn,
    )
  }

  /**
   * Takes up the Study layout an article's Return set aside, or notes the article's layout for the next one; the queued work of {@link ArticleLayout.captureRepositoryLayout}.
   * @param signal - Cancels the entry.
   * @param lifetime - The reader's lifetime; accepted effects are recorded also after a cancellation.
   * @param assertCurrent - The entry's check that it is still wanted.
   * @returns The receipt the entry's panes go back to; `undefined` when the entry arranges them anew.
   * @throws When the entry was superseded, or the editor did not restore its destinations.
   * @example return this.takeUpStudyLayout(signal, lifetime, assertCurrent)
   */
  private async takeUpStudyLayout(
    signal: AbortSignal | undefined,
    lifetime: number,
    assertCurrent: () => void,
  ): Promise<StudyWorkspace['layoutReceipt']> {
    const origin = this.repositoryOrigin,
      navigation = this.repositoryNavigation
    if (!origin) return undefined
    const grid = await this.readMainEditorGrid(signal, assertCurrent),
      { layout } = grid
    if (
      navigation !== this.repositoryNavigation ||
      JSON.stringify(origin) !== JSON.stringify(this.repositoryOrigin) ||
      !layout
    )
      return undefined
    const pending = this.layoutReceipt,
      saved = this.repositoryLayoutOrigin
    // Retrying cancelled reentry retains its article origin, rather than adopting our partially expanded grid as learner layout.
    if (
      pending?.mode === 'study-reentry' &&
      saved &&
      this.articleLayout.standsAtReceipt(pending, layout)
    ) {
      this.repositoryLayoutOrigin = { ...saved, origin, navigation }
      this.repositoryLayoutRestored = undefined
      return pending.pendingPanes
        ? await this.finishRepositoryPaneRestoration(
            pending,
            lifetime,
            assertCurrent,
          )
        : pending
    }
    const restored = this.repositoryLayoutRestored
    this.repositoryLayoutOrigin = {
      origin,
      navigation,
      layout,
      groups: grid.groups.map((group) => ({ group, column: group.viewColumn })),
      preservesOtherParts: grid.preservesOtherParts,
    }
    this.repositoryLayoutRestored = undefined
    // A manual resize, group change or pane move releases the placement effects of the last Return.
    if (
      !restored ||
      JSON.stringify(layout) !== restored.signature ||
      !this.sameEditorGroups(restored.groups, vscode.window.tabGroups.all) ||
      !this.sameStudyPanePositions(restored.after)
    ) {
      this.releaseParkedApplication(grid)
      return undefined
    }
    const targetLayout = this.articleLayout.layoutToReturnTo(restored),
      groupCount = editorLayoutGroupCount(targetLayout)
    if (groupCount === undefined)
      throw new Error('The saved main editor layout is invalid.')
    // A different feature composition must reserve its own destinations, never inherit the previous reader's pane ownership.
    if (groupCount !== this.studyGroupCount()) return undefined
    const returned = {
      restored,
      grid,
      targetLayout,
      groupCount,
      navigation,
      contextColumn: STUDY_PRESENTATIONS[this.presentationMode].contextColumn,
    }
    // Reserve destinations before moving retained panels when their old main columns now name another part.
    return grid.groups.length < groupCount &&
      grid.groups.length < vscode.window.tabGroups.all.length
      ? await this.reserveReturnedPanes(returned, lifetime, assertCurrent)
      : await this.returnPanes(returned, lifetime, assertCurrent)
  }

  /** Leaves an Application group parked for the article to the learner's changed layout; called by {@link takeUpStudyLayout}. @example this.releaseParkedApplication(grid) */
  private releaseParkedApplication(grid: MainEditorGrid): void {
    const parked = this.applicationGroup
    if (!parked?.parked || parked.retiringIdentity) return
    parked.manual = true
    parked.layout = grid.layout
    parked.count = grid.groups.length
    this.layoutReceipt = undefined
    this.presentationConfirmed = false
  }

  /**
   * Notes the groups a returned layout created: reentry can reserve Context before its panel exists, so only a newly created destination from this actual main grid is recorded; called by {@link reserveReturnedPanes} and {@link returnPanes} right after their layout command.
   * @param returned - The returned layout with the grid before it.
   * @example this.noteReturnedGroups(returned)
   */
  private noteReturnedGroups({
    contextColumn,
    grid,
    groupCount,
  }: ReturnedStudyLayout): void {
    if (!grid.preservesOtherParts(groupCount)) return
    this.noteCreatedSourceGroup(grid.groups.length)
    if (this.hasComposition() || contextColumn <= grid.groups.length) return
    const created = vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === contextColumn,
    )
    if (created && !created.tabs.length) {
      this.pendingCreatedContextColumn = contextColumn
      this.pendingCreatedContextGroup = this.editorGroupIdentities.get(created)
    }
  }

  /**
   * Makes the main editor's groups first and moves the panes afterwards, for a main editor with fewer groups than the Study beside another part; one end of {@link takeUpStudyLayout}.
   * @param returned - The returned layout.
   * @param lifetime - The reader's lifetime.
   * @param assertCurrent - The entry's check.
   * @returns The receipt of the restored panes.
   * @throws When the editor did not make the destinations.
   * @example return await this.reserveReturnedPanes(returned, lifetime, assertCurrent)
   */
  private async reserveReturnedPanes(
    returned: ReturnedStudyLayout,
    lifetime: number,
    assertCurrent: () => void,
  ): Promise<StudyWorkspace['layoutReceipt']> {
    const { grid, groupCount, restored, targetLayout } = returned
    await this.executeEditorCommand('vscode.setEditorLayout', targetLayout)
    this.noteReturnedGroups(returned)
    this.assertLifetime(lifetime)
    const groups = this.articleLayout.groupsWithColumns(),
      panes = this.studyPanePositions()
    const preparedLayout = await this.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    this.assertLifetime(lifetime)
    if (
      !isProportionalEditorLayout(targetLayout, preparedLayout) ||
      !this.sameEditorGroups(groups, vscode.window.tabGroups.all) ||
      !this.sameStudyPanePositions(panes) ||
      !grid.preservesOtherParts(groupCount)
    )
      throw new Error(
        'The main editor destinations could not be restored safely.',
      )
    // Cancellation may retain accepted grid effects, but must defer unissued pane moves until an explicit retry.
    this.layoutReceipt = {
      mode: 'study-reentry',
      signature: JSON.stringify(preparedLayout),
      groups,
      panes,
      pendingPanes: restored.before,
      sourceTargetColumn: sourceColumnToReturn(restored),
    }
    assertCurrent()
    return await this.finishRepositoryPaneRestoration(
      this.layoutReceipt,
      lifetime,
      assertCurrent,
    )
  }

  /**
   * Moves the panes back and restores the verified grid; the other end of {@link takeUpStudyLayout}. Arbitrary post-reveal geometry cannot establish Codebook ownership.
   * @param returned - The returned layout.
   * @param lifetime - The reader's lifetime.
   * @param assertCurrent - The entry's check.
   * @returns The receipt of the restored panes; `undefined` when the editor did not restore them.
   * @throws When a newer navigation took over; accepted pane effects are recorded first.
   * @example return await this.returnPanes(returned, lifetime, assertCurrent)
   */
  private async returnPanes(
    returned: ReturnedStudyLayout,
    lifetime: number,
    assertCurrent: () => void,
  ): Promise<StudyWorkspace['layoutReceipt']> {
    const { navigation, restored, targetLayout } = returned
    if (restored.before.appColumn !== restored.after.appColumn)
      this.revealPane(this.app, restored.before.appColumn, true)
    if (restored.before.contextColumn !== restored.after.contextColumn)
      this.revealPane(this.contextPanel, restored.before.contextColumn, true)
    await this.executeEditorCommand('vscode.setEditorLayout', targetLayout)
    this.noteReturnedGroups(returned)
    this.assertLifetime(lifetime)
    const groups = this.articleLayout.groupsWithColumns()
    const panes = {
      ...restored.before,
      sourceGroup: restored.after.sourceGroup,
      sourceColumn: restored.after.sourceColumn,
    }
    const preparedLayout = await this.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    this.assertLifetime(lifetime)
    // Cancellation ends the intent after its accepted pane effects are recorded; Close or manual changes cannot acquire them.
    const receipt: StudyWorkspace['layoutReceipt'] =
      isProportionalEditorLayout(targetLayout, preparedLayout) &&
      this.sameEditorGroups(groups, vscode.window.tabGroups.all) &&
      this.sameStudyPanePositions(panes)
        ? {
            mode: 'study-reentry',
            signature: JSON.stringify(preparedLayout),
            groups,
            panes,
            sourceTargetColumn: sourceColumnToReturn(restored),
          }
        : undefined
    if (receipt) this.layoutReceipt = receipt
    assertCurrent()
    if (navigation !== this.repositoryNavigation)
      throw new Error('Evidence navigation was superseded.')
    return receipt
  }

  /** Finishes retained pane moves only after {@link ArticleLayout.captureRepositoryLayout} has reserved their main-grid destinations. @example await this.finishRepositoryPaneRestoration(receipt, lifetime, assertCurrent) */
  private async finishRepositoryPaneRestoration(
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
    lifetime: number,
    assertCurrent: () => void,
  ): Promise<NonNullable<StudyWorkspace['layoutReceipt']>> {
    assertCurrent()
    const targets = receipt.pendingPanes
    if (
      !targets ||
      receipt !== this.layoutReceipt ||
      !this.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all) ||
      !this.sameStudyPanePositions(receipt.panes)
    )
      throw new Error('The retained pane restoration changed before placement.')
    if (targets.appColumn !== receipt.panes.appColumn)
      this.revealPane(this.app, targets.appColumn, true)
    if (targets.contextColumn !== receipt.panes.contextColumn)
      this.revealPane(this.contextPanel, targets.contextColumn, true)
    const expected = {
      ...receipt.panes,
      appColumn: targets.appColumn,
      contextColumn: targets.contextColumn,
    }
    const layout = await this.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    this.assertLifetime(lifetime)
    // Already issued moves drain after cancellation; Close and manual changes never acquire a new receipt.
    if (
      !isProportionalEditorLayout(JSON.parse(receipt.signature), layout) ||
      !this.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all) ||
      !this.sameStudyPanePositions(expected)
    )
      throw new Error('The editor did not retain the restored Study panes.')
    this.layoutReceipt = {
      ...receipt,
      signature: JSON.stringify(layout),
      panes: this.studyPanePositions(),
      pendingPanes: undefined,
    }
    assertCurrent()
    return this.layoutReceipt
  }

  /** Restores an exact article-origin grid on actual Return while preserving foreign tabs and later manual arrangements. @example await this.restoreRepositoryLayout(selection, signal) */
  private async restoreRepositoryLayout(
    selection: RepositorySelection,
    signal: AbortSignal,
    focus?: RepositoryLayoutFocus,
  ): Promise<void> {
    const releases: (() => void)[] = [],
      lifetime = this.lifetime,
      liveViewport = this.viewport,
      replayViewport = this.replayViewport,
      leaseId = this.leaseId,
      selectedReader = JSON.stringify(this.selection),
      film = this.recordingActive ? this.playback?.bundle() : undefined
    let returnInput:
      ReturnType<ArticleLayout['retainArticleReturnInput']> | undefined
    const assertRetained = (): void => {
      this.assertLifetime(lifetime)
      signal.throwIfAborted()
      returnInput?.assertRetained()
      if (
        liveViewport !== this.viewport ||
        replayViewport !== this.replayViewport ||
        leaseId !== this.leaseId ||
        selectedReader !== JSON.stringify(this.selection) ||
        (film && film !== this.playback?.bundle())
      )
        throw new Error(
          'The selected Application owner changed during article Return.',
        )
    }
    let retainedFocus = focus?.retainCurrentFocus?.()
    try {
      if (
        this.articleLayout.applicationAllocationIdentity(this.applicationGroup)
      ) {
        // Cancel only the selected replay's pending paint, retaining its already committed film.
        if (this.recordingActive && this.playback) {
          this.playback.hide()
          await this.settleOwnedPlayback(signal)
          assertRetained()
          retainedFocus?.assertRetained()
        }
        // Both attached leases must drain outside the layout queue; neither can paint a parked native panel.
        for (const viewport of new Set([liveViewport, replayViewport])) {
          if (!viewport) continue
          releases.push(await viewport.holdPlacement(signal))
          assertRetained()
          retainedFocus?.assertRetained()
        }
      }
      retainedFocus?.dispose()
      retainedFocus = undefined
      // The placement flag is read and set back inside the layout queue: a Return queued behind this one reads it only after this one set it back (Cycle 0046 R4).
      await this.withLayout(signal, (queuedLifetime, assertQueuedCurrent) =>
        this.whilePlacing(async () => {
          const assertCurrent = (): void => {
            assertQueuedCurrent()
            assertRetained()
          }
          assertCurrent()
          // Actual Return must validate its original focus after queueing, before any early exit or native operation.
          focus?.begin()
          const start = this.articleLayout.articleReturnStart(selection)
          if (!start) return
          const { saved } = start
          const measured = await this.readMainEditorGrid(
            signal,
            assertCurrent,
            focus?.acquireSourceFocus,
          )
          const studyLayout = measured.layout,
            before = this.articleLayout.studyPanesBeforeReturn(start.receipt)
          const { receipt, grid } =
            await this.articleLayout.parkApplicationBeforeReturn(
              saved,
              start.receipt,
              measured,
              signal,
              assertCurrent,
              (guard) => {
                returnInput = guard
              },
            )
          const layout = grid.layout
          const groups = vscode.window.tabGroups.all,
            retained = grid.groups.filter((group) =>
              saved.groups.some((entry) => entry.column === group.viewColumn),
            )
          // Only Codebook-created groups may contract; an added learner tab must keep its current group.
          const extraGroups = grid.groups.filter(
            (group) => !retained.includes(group),
          )
          const ownsExtraTabs = extraGroups.every((group) =>
            group.tabs.every(
              (tab) =>
                this.ownsCapturedSourceTab(tab) ||
                (tab.input instanceof vscode.TabInputWebview &&
                  isCodebookPaneViewType(
                    tab.input.viewType,
                    'codebook.scopedBrowser',
                    'codebook.studyContext',
                  )),
            ),
          )
          if (
            !this.articleLayout.holdsArticleReturn(saved, receipt, {
              layout,
              groups,
              retained,
              ownsExtraTabs,
              mainGroups: grid.groups,
            })
          ) {
            this.layoutReceipt = undefined
            return
          }
          this.layoutReceipt = undefined
          await this.executeEditorCommand(
            'vscode.setEditorLayout',
            saved.layout,
          )
          // Retain accepted placement effects even after cancellation, so a newer evidence visit can reverse them safely.
          const after = this.studyPanePositions()
          const restoredLayout = await this.executeEditorCommand<unknown>(
            'vscode.getEditorLayout',
          )
          this.assertLifetime(queuedLifetime)
          this.settleArticleReturn(
            saved,
            restoredLayout,
            studyLayout,
            before,
            after,
          )
          assertCurrent()
        }),
      )
    } finally {
      retainedFocus?.dispose()
      returnInput?.dispose()
      for (const release of releases) release()
    }
  }

  /**
   * Runs layout work that Codebook places itself counted as one of its own placements ({@link beginPlacing}), and counts it out when the work ends; called inside the {@link withLayout} queue by {@link restoreRepositoryLayout}, so that a Return to Wiki counts its placement only while its own layout work runs. Cycle 0046 R4: a flag read at the Return's entry, outside the queue, let the second of two quick presses read the first one's `true` and set it back to `true` after the first one's end, which left the learner's moves and the replay's visibility unfollowed. AD27 made the flag a count of the placements under way, so a Return that ends during another owner's placement leaves that placement counted.
   * @param work - The layout work, run at once.
   * @returns What the work answers.
   * @throws What the work throws; its placement is counted out first.
   * @example await this.withLayout(signal, () => this.whilePlacing(async () => this.settleArticleReturn(…)))
   */
  private async whilePlacing<Result>(
    work: () => Promise<Result>,
  ): Promise<Result> {
    const endPlacing = this.beginPlacing()
    try {
      return await work()
    } finally {
      endPlacing()
    }
  }

  /**
   * Tells whether a layout receipt is the Study layout an actual Return leaves, and releases it when the learner changed its groups; asked by {@link ArticleLayout.articleReturnStart} once the saved origin is known.
   * @param receipt - The reader's layout receipt, if any.
   * @returns The receipt of an arranged Study layout whose groups are unchanged; `undefined` when none is arranged, the article layout is arranged already, or the groups changed (the receipt is then released).
   * @example const receipt = this.studyReceiptToLeave(this.layoutReceipt)
   */
  private studyReceiptToLeave(
    receipt: StudyWorkspace['layoutReceipt'],
  ): StudyWorkspace['layoutReceipt'] {
    if (!receipt || receipt.mode === 'repository') return undefined
    // Already-observed learner group changes release ownership before any scope command can borrow focus.
    if (!this.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all)) {
      this.layoutReceipt = undefined
      return undefined
    }
    return receipt
  }

  /**
   * Records the outcome of an actual Return once the editor answered with its layout: the restored article grid, or the layout error that asks the learner to arrange the panes; called by {@link restoreRepositoryLayout}, which checks its cancellation right after.
   * @param saved - The article origin that was set.
   * @param restoredLayout - The layout the editor reports after the set.
   * @param studyLayout - The Study grid measured before the set, kept for the next visit.
   * @param before - The Study pane positions before the set.
   * @param after - The Study pane positions read right after the set.
   * @example this.settleArticleReturn(saved, restoredLayout, layout, before, after)
   */
  private settleArticleReturn(
    saved: NonNullable<StudyWorkspace['repositoryLayoutOrigin']>,
    restoredLayout: unknown,
    studyLayout: unknown,
    before: StudyPanePositions,
    after: StudyPanePositions,
  ): void {
    // Native minimum sizes can expand the editor area; certify the saved split proportions, then retain exact returned pixels.
    if (
      !this.articleLayout.isArticleLayoutRestored(saved, restoredLayout, after)
    ) {
      this.report(
        'layout',
        new Error(
          'The editor could not restore the saved reading layout. Arrange the reading panes manually.',
        ),
      )
      return
    }
    this.repositoryLayoutRestored = {
      signature: JSON.stringify(restoredLayout),
      studyLayout,
      groups: vscode.window.tabGroups.all.map((group) => ({
        group,
        column: group.viewColumn,
      })),
      before,
      after,
    }
    this.sourceGroup = this.repositoryLayoutRestored.after.sourceGroup
    this.errors.delete('layout')
    this.publish()
  }

  /**
   * Rolls back {@link ManualApplicationLayout.resetApplicationLayoutToDefault} immediately if `arrange()` returned without confirming a layout receipt, and disarms rollback once `arrange()` applied and confirmed the default layout.
   * Called by {@link PresentationGuards.admitPresentation} and {@link PresentationGuards.restoreStudyArrangement} right after `arrange()`.
   */
  private settleDefaultLayoutReset(rollback: () => void): () => void {
    if (!this.layoutReceipt) rollback()
    return () => undefined
  }

  /**
   * Records an already-arranged manual layout of the open Application group as the current Study receipt without overwriting orientation or sash sizes; called by {@link ManualApplicationLayout.tryPreserveManualApplicationLayout}.
   * @param owned - Active Application group receipt whose {@link layout} adopts the learner's layout.
   * @param layout - Measured (or spaced-from-minimum) layout of the main editor grid.
   * @param panes - Current Study pane column positions.
   * @example this.adoptManualApplicationLayout(owned, grid.layout, panes)
   */
  private adoptManualApplicationLayout(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
    layout: unknown,
    panes: StudyPanePositions,
  ): void {
    owned.layout = layout
    this.groupSizesBeforeExpand = undefined
    this.errors.delete('layout')
    this.writeMeasuredReceipt(layout, panes)
  }

  /**
   * Writes the receipt of an arrangement that stands, from a layout just measured; called by {@link adoptManualApplicationLayout} and {@link ManualApplicationLayout.renewReceiptOfStandingPanes}.
   * @param layout - The measured layout of the main editor.
   * @param panes - The Study panes as they stand now.
   * @example this.writeMeasuredReceipt(layout, this.studyPanePositions())
   */
  private writeMeasuredReceipt(
    layout: unknown,
    panes: StudyPanePositions,
  ): void {
    this.layoutReceipt = {
      mode: 'study',
      signature: JSON.stringify(layout),
      groups: vscode.window.tabGroups.all.map((group) => ({
        group,
        column: group.viewColumn,
      })),
      panes,
    }
    this.publish()
  }

  /** Switches explicit reader entry between owned layouts without merging groups or replacing manual arrangements. @example await this.arrange(signal, 'repository', true) */
  private async arrange(
    signal?: AbortSignal,
    mode: StudyLayoutMode = 'study',
    ownedOnly = false,
    focus?: RepositoryLayoutFocus,
    beforeScopeFocus?: (acquire?: RepositoryFocusTarget) => void,
    retiredContextGroup?: vscode.TabGroup,
    preserveManualLayout = false,
  ): Promise<void> {
    await this.withLayout(signal, (lifetime, assertCurrent) =>
      new StudyArrangement(this.studyArrangementHost, {
        signal,
        mode,
        ownedOnly,
        focus,
        beforeScopeFocus,
        retiredContextGroup,
        preserveManualLayout,
        lifetime,
        assertCurrent,
      }).run(),
    )
  }

  /**
   * Waits for the editor's own report that it activated a group Codebook allocated, so the guards that follow start after it; called by {@link ApplicationEditorGroup.reserveApplicationGroup} once the group is allocated and locked.
   * It ends at the first tab-group event that names the group as changed, or after {@link LATE_GROUP_ACTIVATION_WAIT_MS} when the editor sends none, or when the preparation is cancelled.
   * @param identity - The allocated group's identity ({@link editorGroupIdentities}).
   * @param signal - The preparation's cancellation.
   * @returns Once the report arrived, the bound passed or the signal aborted; never rejects.
   * It does not end early when the allocated group is already the active group: the editor makes the group active in its model before it reports the activation, so the report is still on its way (N55-F4 H2-b, pinned by the late-activation test).
   * @example await this.waitForLateGroupActivation(identity, signal)
   */
  private async waitForLateGroupActivation(
    identity: symbol,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    // A preparation cancelled before the wait begins waits for nothing.
    if (signal?.aborted) return
    await new Promise<void>((resolve) => {
      const subscription = vscode.window.tabGroups.onDidChangeTabGroups(
        (event) => {
          if (
            event.changed.some(
              (group) => this.editorGroupIdentities.get(group) === identity,
            )
          )
            done()
        },
      )
      const timer = setTimeout(done, LATE_GROUP_ACTIVATION_WAIT_MS)
      signal?.addEventListener('abort', done, { once: true })
      function done(): void {
        clearTimeout(timer)
        subscription.dispose()
        signal?.removeEventListener('abort', done)
        resolve()
      }
    })
  }

  /**
   * Says whether the Application pane is the tab its group shows; called by {@link ReaderEntry.arrangePanes} and {@link ReaderEntry.frontApplication} before and after it reveals the pane.
   * @param app - The Application pane.
   * @returns `true` when its group's front tab is an Application pane.
   * @example if (this.applicationFrontsItsGroup(app)) return
   */
  private applicationFrontsItsGroup(app: vscode.WebviewPanel): boolean {
    return vscode.window.tabGroups.all.some(
      (group) =>
        group.viewColumn === app.viewColumn &&
        this.isCodebookPaneInput(
          group.activeTab?.input,
          'codebook.scopedBrowser',
        ),
    )
  }

  /**
   * Says whether the tab of a Study pane this reader disposed is still in the editor's tab model; called by {@link StudyArrangement.run} and {@link StudyArrangement.retirementStage} on a live or recording entry.
   * This host has one Study pane at most, so while it holds none, a Study pane tab that is not an earlier host's leftover is the disposed one.
   * @returns `true` until the editor has closed the disposed pane's tab.
   * @example if (retiredContextGroup && this.hasRetiredStudyPaneTab()) await this.retiredStudyPaneClosed(signal)
   */
  private hasRetiredStudyPaneTab(): boolean {
    return !this.contextPanel && this.hasUnownedPaneTab('codebook.studyContext')
  }

  /**
   * Says whether the editor's tab model still holds a tab of a pane this reader disposed, for {@link hasRetiredStudyPaneTab} and {@link close}: the editor closes a disposed pane's tab a moment after the disposal.
   * Asked while the reader holds no pane of the named kinds; an earlier host's leftover pane is not counted.
   * @param kinds - The pane view types to look for.
   * @returns `true` until the editor has closed every such tab.
   * @example
   * ```ts
   * this.hasUnownedPaneTab('codebook.scopedBrowser', 'codebook.studyContext') // => true for about 100 ms after Close disposed both panes in Cursor
   * ```
   */
  private hasUnownedPaneTab(...kinds: string[]): boolean {
    return vscode.window.tabGroups.all.some((group) =>
      group.tabs.some(
        (tab) =>
          this.isCodebookPaneInput(tab.input, ...kinds) &&
          !this.isInheritedPaneTab(tab),
      ),
    )
  }

  /**
   * Waits until the editor has closed the tab of the Study pane a live or recording entry disposed, so {@link arrange} measures the groups that remain.
   * VS Code closes a disposed editor from a worker that runs after the calls already queued for its window, and then removes the group the tab left empty; a grid read answered before that named three groups in a window that holds only Codebook's panes ("Existing editor groups were preserved").
   * @param signal - The entry's cancellation.
   * @returns Once the tab is gone, or after {@link PRESENTATION_READY_TIMEOUT_MS}: the arrangement then judges the groups as they are.
   * @throws The signal's reason once it aborts.
   * @example await this.retiredStudyPaneClosed(signal)
   */
  private async retiredStudyPaneClosed(signal?: AbortSignal): Promise<void> {
    await waitUntil(
      () => !this.hasRetiredStudyPaneTab(),
      'the retired Study pane to close',
      PRESENTATION_READY_TIMEOUT_MS,
      signal,
    ).catch(() => {
      // A pane the editor keeps is no reason to end the entry; only the caller's own cancellation is.
      signal?.throwIfAborted()
    })
  }

  /** Says whether a layout has the proportions {@link arrange} asked for in a mode. @example this.isLayoutOfMode('study', layout) */
  private isLayoutOfMode(mode: StudyLayoutMode, layout: unknown): boolean {
    return mode === 'study'
      ? isProportionalEditorLayout(this.studyLayout(), layout)
      : isBalancedEditorLayout(layout, mode)
  }

  /**
   * Retains actual accepted layout effects for newer navigation while {@link close} invalidates the owner; called by {@link StudyArrangement.apply} right after its layout command.
   * It reads the editor's layout until it has the arrangement's proportions, and takes that read as the receipt. A Study layout the editor answered with the Study's groups at other sizes gets one more step here ({@link studyLayoutPixelPass}): {@link StudyArrangement.apply} has to send proportions when the grid it measured gave one axis only, both editors can answer proportions with every group but the last of its siblings at one pixel, and the grid that answer made has the nested split whose two axes give the pixels.
   * @param mode - The arrangement that was applied.
   * @param lifetime - The reader lifetime the arrangement belongs to.
   * @param retainedGroups - The main editor's groups the arrangement kept.
   * @returns The receipt of a layout the editor kept, also stored as {@link layoutReceipt}; `undefined` when the groups or panes changed while the grid settled, when the grid never had the proportions (the reason is reported and kept in {@link layoutReceiptFailure}), and when it stayed at other sizes with the Study's groups for {@link STUDY_LAYOUT_STABLE_MISMATCH_MS}.
   * @example await this.rememberLayout('study', lifetime, groups)
   */
  private async rememberLayout(
    mode: StudyLayoutMode,
    lifetime: number,
    retainedGroups: readonly vscode.TabGroup[],
  ): Promise<StudyWorkspace['layoutReceipt']> {
    this.assertLifetime(lifetime)
    this.layoutReceiptFailure = undefined
    const appliesPixelsOnce = this.studyLayoutPixelPass()
    const groups = vscode.window.tabGroups.all.map((group) => ({
      group,
      column: group.viewColumn,
    }))
    const panes = this.studyPanePositions()
    const otherSizes = new StandingLayout()
    const settled = await waitUntil(
      async () => {
        const actual = await this.executeEditorCommand<unknown>(
          'vscode.getEditorLayout',
        )
        this.assertLifetime(lifetime)
        if (
          !this.sameEditorGroups(groups, vscode.window.tabGroups.all) ||
          !this.sameStudyPanePositions(panes)
        )
          throw new Error(
            'Native layout ownership changed while the workbench settled.',
          )
        if (this.isLayoutOfMode(mode, actual)) return { layout: actual }
        if (
          mode === 'study' &&
          editorLayoutGroupCount(actual) === this.studyGroupCount()
        ) {
          // The grid has the Study's groups at other sizes: the layout is applied once more, in the pixels this grid measures.
          if (await appliesPixelsOnce(actual)) return false
          // A stable same-topology rejection is a usable focused-reader case, not a confirmed three-pane receipt.
          if (otherSizes.standsFor(actual, STUDY_LAYOUT_STABLE_MISMATCH_MS))
            return { layout: undefined }
        } else otherSizes.forget()
        return false
      },
      'settled reader grid',
      PRESENTATION_READY_TIMEOUT_MS,
    ).catch((error) => {
      this.assertLifetime(lifetime)
      this.layoutReceiptFailure = String(error)
      this.report('layout', error)
      return undefined
    })
    this.assertLifetime(lifetime)
    const layout = settled && settled.layout
    // Changed split ratios, topology or native groups never become newly owned during a receipt read.
    const current = vscode.window.tabGroups.all
    return (this.layoutReceipt =
      layout &&
      editorLayoutGroupCount(layout) === this.studyGroupCount() &&
      retainedGroups.every((group) =>
        current.some(
          (candidate) =>
            this.editorGroupIdentities.get(group) &&
            this.editorGroupIdentities.get(candidate) ===
              this.editorGroupIdentities.get(group),
        ),
      ) &&
      this.sameEditorGroups(groups, current) &&
      this.isLayoutOfMode(mode, layout)
        ? {
            mode,
            signature: JSON.stringify(layout),
            groups,
            panes: this.studyPanePositions(),
          }
        : undefined)
  }

  /**
   * Makes the step that applies the Study layout a second time in pixels, at most once for one arrangement; called by {@link rememberLayout}, which asks it for every read that has the Study's groups without its proportions.
   * {@link arrange} sends pixels when the grid it measured has a nested split, whose two axes give the editor area ({@link toPixelEditorLayout}). A flat grid gives one axis only: the learner's two groups side by side with the Study pane's new group beside them are three columns, and the layout goes out in proportions. Both editors then left the Application group at one pixel and the split was never confirmed, so the Open went on to a Read of the explanation (measured natively on 2026-10-07 in VS Code 1.140.0 for Linux, three takes: a first column of 1 px with rows of 1 and 687 px beside 1269 px; Cursor 3.23.12: 1 px with rows of 1 and 657 px beside 659 px). The grid that answer made is nested, so its read gives both axes.
   * A grid the editor really cannot give the proportions (a window too narrow for three groups) gets the same one step, to no effect, and is then taken as it is. The current main-editor proof ({@link MaximizedRead.isMainEditorLayout}) is required immediately before that extra command: a focus change during the read must not apply these pixels to Cursor's separate chat part.
   * @returns A function that takes a layout read and answers `true` when it applied the Study layout in that read's pixels; `false` on every later call, when the read measures no pixels, or when the main editor is no longer known to own the command.
   * @example
   * ```ts
   * const appliesPixelsOnce = this.studyLayoutPixelPass()
   * if (await appliesPixelsOnce(actual)) return false // read the grid again
   * ```
   */
  private studyLayoutPixelPass(): (actual: unknown) => Promise<boolean> {
    let isStillOwed = true
    return async (actual: unknown): Promise<boolean> => {
      if (!isStillOwed) return false
      isStillOwed = false
      const pixels = toPixelEditorLayout(this.studyLayout(), actual)
      // A reply captured in the main editor does not authorize a mutation in a chat part that gained focus while it waited.
      if (!pixels || !this.maximizedRead.isMainEditorLayout(actual))
        return false
      await this.executeEditorCommand('vscode.setEditorLayout', pixels)
      return true
    }
  }

  /** Forwards to {@link PlacementReport.armPlacementReport}, where this member's body stands; the tests read, call or replace it here. */
  private armPlacementReport(
    ...args: Parameters<PlacementReport['armPlacementReport']>
  ): ReturnType<PlacementReport['armPlacementReport']> {
    return this.placementReport.armPlacementReport(...args)
  }

  /**
   * Notes one view-state report of an owned pane for the refusal report (whether it is active and visible and the column the editor gives it), and counts it for the placement guards when it is the current pane's report of a changed active state ({@link paneViewStateReports}); called by the view-state listeners of {@link bindApplicationPanel} and {@link bindContextPanel}.
   * A retired pane's report, and one that changed only the pane's visibility or column, tell a guard nothing about the report it waits for, so they would switch it to the state it expects before the pane was told ({@link retainedPaneActivity}).
   * Any report also ends the pane's wait for its first report ({@link panesAwaitingFirstReport}). Only a report of the pane as active, or one that reaches a pane the editor disposed, answers Codebook's own reveals of the pane with the focus ({@link PlacementReport.paneFocusAnswers}): a reveal that brings the pane to the front can first report it as visible and inactive, and the report that gives it the keyboard may follow later, so a report of it as inactive leaves those reveals waiting, up to the answer wait ({@link OWN_EFFECT_ANSWER_WAIT_MS}).
   * @param name - Which pane reported.
   * @param panel - The pane.
   * @example this.notePlacementViewState('Application', panel) // records 'Application view state active=true visible=true column=1', answers the reveals of the Application with the focus, and counts the report when the Application reported itself inactive before
   */
  private notePlacementViewState(
    name: 'Application' | 'Study',
    panel: vscode.WebviewPanel,
  ): void {
    this.panesAwaitingFirstReport.delete(panel)
    // A pane the editor disposed meanwhile throws from its getters; a note never fails the listener.
    try {
      const isActive = panel.active
      // A report of the pane as inactive leaves the reveals that give it the keyboard waiting for the report that follows.
      if (isActive) this.placementReport.answerPaneFocus(panel)
      this.placementEvents.record(
        performance.now(),
        `${name} view state active=${isActive} visible=${panel.visible} column=${panel.viewColumn ?? 'none'}`,
      )
      const currentPane = name === 'Application' ? this.app : this.contextPanel
      // Only the current pane's change of its active state counts.
      if (
        currentPane !== panel ||
        this.paneReportedActivity.get(panel) === isActive
      )
        return
      this.paneReportedActivity.set(panel, isActive)
      this.paneViewStateReports[name]++
    } catch {
      // A disposed pane reports nothing more, so the reveals that waited for it are answered at once.
      this.placementReport.answerPaneFocus(panel)
      this.placementEvents.record(
        performance.now(),
        `${name} view state of a disposed pane`,
      )
    }
  }

  /** Forwards to {@link PlacementReport.executeEditorCommand}, where this member's body stands; the tests read, call or replace it here. */
  private executeEditorCommand<Result = unknown>(
    command: string,
    ...rest: unknown[]
  ): Thenable<Result> {
    return this.placementReport.executeEditorCommand(command, ...rest)
  }

  /** Forwards to {@link PlacementReport.showTextDocumentNoted}, where this member's body stands; the tests read, call or replace it here. */
  private showTextDocumentNoted(
    ...args: Parameters<PlacementReport['showTextDocumentNoted']>
  ): ReturnType<PlacementReport['showTextDocumentNoted']> {
    return this.placementReport.showTextDocumentNoted(...args)
  }

  /** Forwards to {@link PlacementReport.revealPane}, where this member's body stands; the tests read, call or replace it here. */
  private revealPane(
    ...args: Parameters<PlacementReport['revealPane']>
  ): ReturnType<PlacementReport['revealPane']> {
    return this.placementReport.revealPane(...args)
  }

  /** Forwards to {@link PresentationGuards.observeEditorGroups}, where this member's body moved (Cycle 0094 task 13). */
  private observeEditorGroups(event?: vscode.TabGroupChangeEvent): void {
    return this.presentationGuards.observeEditorGroups(event)
  }

  /** Forwards to {@link PlacementReport.sameEditorGroups}, where this member's body stands; the tests read, call or replace it here. */
  private sameEditorGroups(
    ...args: Parameters<PlacementReport['sameEditorGroups']>
  ): ReturnType<PlacementReport['sameEditorGroups']> {
    return this.placementReport.sameEditorGroups(...args)
  }

  /**
   * Names the status line for a failed panel message, for the three panel listeners that call {@link receive}.
   * A replay control's failure gets its own line, which the next accepted replay control or loaded recording retires; `control` is retired only by a live-run action and would keep a replay refusal forever.
   * A Node test history message likewise gets its own line, which the next Node history message accepted outside browser replay retires.
   * @param value - The raw message the panel sent.
   * @returns `'replay-control'` for a valid playback message, `'node-history-control'` for a valid Node test history message, `'control'` for everything else.
   * @example
   * this.panelFailureKind({ type: 'playback', action: 'seek', revision: 4, expectedRevision: 2, positionMs: 0 }) // => 'replay-control'
   * this.panelFailureKind({ type: 'tab', revision: 4, tab: 'live' })                                              // => 'control'
   * this.panelFailureKind({ type: 'node-history', revision: 4, studyId: 'node-study' })                            // => 'node-history-control'
   */
  private panelFailureKind(
    value: unknown,
  ): Extract<
    ReaderErrorKind,
    'replay-control' | 'node-history-control' | 'control'
  > {
    const parsed = messageSchema.safeParse(value)
    if (!parsed.success) return 'control'
    if (parsed.data.type === 'playback') return 'replay-control'
    // A step check's refusal belongs to the replay family that shows it, so that family's next accepted control retires it.
    if (parsed.data.type === 'step-understanding')
      return this.browserReplayShown()
        ? 'replay-control'
        : 'node-history-control'
    return parsed.data.type.startsWith('node-history')
      ? 'node-history-control'
      : 'control'
  }

  /**
   * Receives a webview's message and, when it asked to open a Saved studies entry by number, answers that webview once the request has ended.
   * Called by the three webview message listeners instead of {@link receive}, so a request the reader refuses, discards or fails releases the pane that waits for it. The reply goes to the sending webview only: the same Study message reaches several panes, and each counts its own requests.
   * @param value - The raw webview message.
   * @param origin - The pane family the webview belongs to.
   * @param owner - The panel or view whose webview sent the message.
   * @throws Whatever {@link receive} throws; the reply is posted first.
   * @example void this.receivePaneMessage(message, 'context', panel).catch((error) => this.report('control', error))
   */
  private async receivePaneMessage(
    value: unknown,
    origin: StudyPaneKind,
    owner: PaneMessageOwner,
  ): Promise<void> {
    const reply = this.openReplyOwedTo(value, owner)
    const refusalsBefore = this.controlRefusals
    let isRejected = false
    try {
      await this.receive(value, origin, owner)
      this.retireControlRefusalUnlessNewer(value, refusalsBefore)
    } catch (error) {
      isRejected = true
      throw error
    } finally {
      // A rejected message started no Recording load, so its reply is never kept for one.
      if (reply)
        this.settleOpenRequest(
          reply.webview,
          reply.openRequest,
          reply.opensRecording && !isRejected,
        )
    }
  }

  /**
   * Reads, before a pane message is handled, the reply its sender is owed when it asked to open a Saved studies entry by number; called by {@link receivePaneMessage}.
   * The webview is taken now: a panel disposed while its message is handled throws when asked for it, which would replace the message's own error.
   * @returns The sender's webview, the request's number and whether the request arrived as a saved-study choice during Recording, whose load outlives the handling; `undefined` for a message that asks for no reply.
   * @example const reply = this.openReplyOwedTo(message, panel)
   */
  private openReplyOwedTo(
    value: unknown,
    owner: PaneMessageOwner,
  ):
    | {
        webview: Pick<vscode.Webview, 'postMessage'>
        openRequest: PaneOpenRequest['openRequest']
        opensRecording: boolean
      }
    | undefined {
    const request = readOpenRequest(value)
    if (!request) return undefined
    return {
      webview: owner.webview,
      openRequest: request.openRequest,
      // A same-study Reload still shows its browser replay, so a choice during it opens a recording as during the replay (Cycle 0052 task 41).
      opensRecording: request.type === 'history' && this.browserReplayShown(),
    }
  }

  /**
   * Retires an earlier control refusal after a pane message was handled without an error, unless a control was refused meanwhile; called by {@link receivePaneMessage} right after {@link receive} returned.
   * @param value - The raw message that was handled.
   * @param refusalsBefore - The count of control refusals read before the message was handled.
   * @example this.retireControlRefusalUnlessNewer(message, refusalsBefore)
   */
  private retireControlRefusalUnlessNewer(
    value: unknown,
    refusalsBefore: number,
  ): void {
    // A control refused while this message was being handled is newer than this message and stays.
    if (this.controlRefusals === refusalsBefore)
      this.retireControlRefusal(value)
  }

  /**
   * Retires the line of an earlier refused pane control once a later choice of an entry, a tab or an item was handled without an error, so a refusal does not stay through later runs; called by {@link retireControlRefusalUnlessNewer} for {@link receivePaneMessage}.
   * @param value - The raw message that was handled; any message that is no such choice retires nothing.
   * @example this.retireControlRefusal({ type: 'history', revision: 4, studyId })
   */
  private retireControlRefusal(value: unknown): void {
    const parsed = messageSchema.safeParse(value)
    if (
      !parsed.success ||
      !CONTROL_RETIRING_MESSAGE_TYPES.has(parsed.data.type)
    )
      return
    if (this.dropChoiceRetiredErrors()) this.publish()
  }

  /**
   * Removes every reader line a handled choice retires; called by {@link retireControlRefusal} for a message that is such a choice.
   * @returns `true` when at least one line was there and is gone, so the reader has to be published; `false` when none was.
   * @example if (this.dropChoiceRetiredErrors()) this.publish()
   */
  private dropChoiceRetiredErrors(): boolean {
    // A Node test history's refusal has its own line (it is not a live-run control) and is as stale after the next handled choice.
    let isRetired = false
    for (const kind of CHOICE_RETIRED_ERROR_KINDS)
      isRetired = this.errors.delete(kind) || isRetired
    return isRetired
  }

  /**
   * Answers a pane's open request, or keeps the answer while the Recording load that request started is still in flight; called by {@link receivePaneMessage}.
   * @param webview - The webview that sent the request.
   * @param openRequest - The number the pane gave its request.
   * @param opensRecording - Whether the request arrived as a saved-study choice during Recording.
   * @example this.settleOpenRequest(panel.webview, 3, false)
   */
  private settleOpenRequest(
    webview: Pick<vscode.Webview, 'postMessage'>,
    openRequest: PaneOpenRequest['openRequest'],
    opensRecording: boolean,
  ): void {
    if (opensRecording && this.playback?.state().readiness === 'loading') {
      this.deferredOpenReplies.push({ webview, openRequest })
      // The oldest kept reply is posted once the queue is full; its pane only returns its list to the shown study.
      if (this.deferredOpenReplies.length > MAX_DEFERRED_OPEN_REPLIES) {
        const oldest = this.deferredOpenReplies.shift()!
        this.postOpenRequestSettled(oldest.webview, oldest.openRequest)
      }
      return
    }
    this.postOpenRequestSettled(webview, openRequest)
  }

  /** Posts the replies kept by {@link settleOpenRequest} once no Recording load is in flight; called by the playback controller's change callback. @example this.flushDeferredOpenReplies() */
  private flushDeferredOpenReplies(): void {
    if (this.playback?.state().readiness === 'loading') return
    for (const reply of this.deferredOpenReplies.splice(0))
      this.postOpenRequestSettled(reply.webview, reply.openRequest)
  }

  /** Tells one webview that the open request it numbered has ended; called by {@link settleOpenRequest} and {@link flushDeferredOpenReplies}. @example this.postOpenRequestSettled(panel.webview, 3) */
  private postOpenRequestSettled(
    webview: Pick<vscode.Webview, 'postMessage'>,
    openRequest: PaneOpenRequest['openRequest'],
  ): void {
    const reply: OpenRequestSettled = {
      type: 'open-request-settled',
      openRequest,
    }
    // The pane puts its list back on the shown study when it reads the reply, so the Study message that names that study goes first.
    this.publish()
    void webview.postMessage(reply)
  }

  /** Forwards to {@link PaneMessages.receive}, which validates and carries out what a pane sends. */
  private receive(
    value: unknown,
    origin: StudyPaneKind,
    owner?: PaneMessageOwner,
  ): Promise<void> {
    return this.paneMessages.receive(value, origin, owner)
  }

  /**
   * Forces one publish after a Node history slider seek settles so a drag into an unrecorded interval after the already-selected event snaps the webview slider and time readout back to the confirmed moment instead of being suppressed by {@link lastPublished}.
   * @example this.republishAfterNodeHistorySeek()
   */
  private republishAfterNodeHistorySeek(): void {
    if (this.closing) return
    this.lastPublished = undefined
    this.publish()
  }

  /**
   * Opens the saved study the learner chose in Saved studies; called by {@link PaneMessages.carryOut} for a `history` message.
   * During Recording the choice opens that study's recording. Otherwise the request takes a history request number and owns the reader until it has shown the study, failed, or been overtaken by a newer choice; {@link pendingHistory} only marks the time its archive is being read.
   * @param message - The pane's choice with the revision the pane had seen.
   * @example await this.openChosenStudy({ type: 'history', revision: this.revision, studyId })
   */
  private async openChosenStudy(
    message: PaneMessageOf<'history'>,
  ): Promise<void> {
    // A same-study Reload that is loading or failed still shows its browser replay: the choice opens the chosen recording as it does during the replay, and supersedes the Reload (Cycle 0052 task 18).
    if (this.browserReplayShown()) {
      await this.replayOpening.openChosenRecording(message.studyId)
      return
    }
    const request = ++this.historyRequest
    this.studyChoices++
    this.pendingHistory = request
    this.loading = true
    this.lastRendered = undefined
    this.publish()
    const choice = { request, hasReadArchive: false }
    try {
      await this.showChosenStudy(message, choice)
    } catch (error) {
      await this.reportFailedChoice(choice, message.revision, error)
    } finally {
      await this.releaseStaleHistoryRequest(request)
    }
  }

  /**
   * Reads the chosen archive and shows it, unless the request went stale while the archive was read; called by {@link openChosenStudy}.
   * A stale read touches nothing: neither the selection nor a Node test history the learner chose in the meantime.
   * @param message - The pane's choice.
   * @param choice - The history request number this choice took; `hasReadArchive` is set once the archive was read, so a later failure is known to be one of the arrangement.
   * @example await this.showChosenStudy(message, choice)
   */
  private async showChosenStudy(
    message: PaneMessageOf<'history'>,
    choice: { request: number; hasReadArchive: boolean },
  ): Promise<void> {
    const request = choice.request
    const archive = await this.readSavedArchive(message.studyId)
    choice.hasReadArchive = true
    if (this.isStaleHistoryRead(request, message.revision)) return
    this.pendingHistory = undefined
    // Browser selection retires the separate Node journal and its historical debugger context; with the editor area hidden its slot tabs wait for the area, as the chosen study does (Cycle 0052 task 15).
    const keepSlotTabs =
      (Boolean(this.selectedNodeHistory) ||
        this.nodeSourceSlotTabsAwaitingArea !== undefined) &&
      this.replayReaderOpen &&
      (await this.editorAreaHidden())
    // A newer choice made during the area read owns the reader: this one retires nothing.
    if (!this.isLatestHistoryRequest(request)) return
    await this.retireNodeHistorySelection(keepSlotTabs)
    // Closing a native preview can publish a new reader revision; the owned history request still controls this switch.
    if (!this.isLatestHistoryRequest(request)) return
    await this.showSavedStudy(archive)
    this.publishChoiceOfClosedReader(request)
    // A browser study chosen from a test replay's summary leaves the summary composition for the Study composition (DS-A); a study that waits for the hidden editor area leaves it once the area is shown, with its deferred arrangement (Cycle 0052 task 15).
    if (this.isLatestHistoryRequest(request) && !this.studyAwaitsEditorArea())
      await this.leaveEmptySummaryComposition()
  }

  /**
   * Ends the loading state of a choice made while the Study workspace is closed and publishes the chosen study to the panes that are still up; called by {@link showChosenStudy} once the study is selected.
   * An open reader has rendered and published the study already, and one that is still opening does so when its entry ends. A closed one renders nothing, so without this the bottom panel would keep the earlier study and stay loading until the reader is opened.
   * @param request - The history request number of the choice; a newer choice or a closing reader publishes its own state.
   * @example this.publishChoiceOfClosedReader(request)
   */
  private publishChoiceOfClosedReader(request: number): void {
    // A reader that is opening renders and publishes the study itself; ending the loading state here would show it before that render.
    if (
      this.opened ||
      this.sourceEntry ||
      !this.isLatestHistoryRequest(request)
    )
      return
    this.loading = false
    this.publish()
  }

  /** Says whether a saved-study read no longer owns the reader when it ends: a newer saved study or Node test history was chosen, the reader changed its revision, or it is closing. @example if (this.isStaleHistoryRead(request, message.revision)) return */
  private isStaleHistoryRead(request: number, revision: number): boolean {
    return (
      this.pendingHistory !== request ||
      !this.isLatestHistoryRequest(request) ||
      revision !== this.revision
    )
  }

  /**
   * Reports a chosen saved study that failed while its request still owns the reader, and renders what is selected so the loading state ends; called by {@link openChosenStudy}.
   * A failure of the archive read is a storage failure and leaves the earlier study selected. A failure after the read (the reader could not be arranged for the study) is a reading failure with the chosen study selected.
   * @param choice - The history request number of the failed choice, and whether its archive had been read.
   * @param revision - The revision the pane had seen when it sent the choice.
   * @param error - What the read or the arrangement threw.
   * @example await this.reportFailedChoice(choice, message.revision, error)
   */
  private async reportFailedChoice(
    choice: { request: number; hasReadArchive: boolean },
    revision: number,
    error: unknown,
  ): Promise<void> {
    const request = choice.request
    if (!this.isLatestHistoryRequest(request)) return
    if (choice.hasReadArchive) {
      this.report('reading', error)
      await this.savedStudyRemoval.renderShownSelection()
      this.publishChoiceOfClosedReader(request)
      return
    }
    if (this.hasMovedOnFromRead(request, revision)) return
    this.pendingHistory = undefined
    this.report('archive', error)
    await this.renderSelection(true, true)
    this.publishChoiceOfClosedReader(request)
  }

  /** Says whether the reader moved on while a chosen archive was read, so the read's failure adds no line: its marker was cleared by a reader close or a recording load, or the reader's revision changed ({@link releaseStaleHistoryRequest} ends that request). @example if (this.hasMovedOnFromRead(request, revision)) return */
  private hasMovedOnFromRead(request: number, revision: number): boolean {
    return this.pendingHistory !== request || revision !== this.revision
  }

  /**
   * Ends a saved-study request that was discarded while its archive was still marked as opening; called last by {@link openChosenStudy}.
   * Without this the marker would keep refusing delete requests and holding back every render until another entry is chosen. A request that showed its study or reported its failure has cleared the marker itself, and a newer saved-study choice owns it by then.
   * @param request - The history request number of the choice that just ended.
   * @example await this.releaseStaleHistoryRequest(request)
   */
  private async releaseStaleHistoryRequest(request: number): Promise<void> {
    if (this.pendingHistory !== request) return
    this.pendingHistory = undefined
    // Renders asked for while the marker was set returned early, so nothing else shows the selection; a newer choice or a closing reader needs no render from here.
    if (this.isLatestHistoryRequest(request))
      await this.savedStudyRemoval.renderShownSelection()
    this.publishChoiceOfClosedReader(request)
  }

  /** Names the browser study whose files a confirmed removal is moving right now, for browser writers and readers that must leave it alone; scoped strictly to browser removals so a colliding-id non-browser removal never strands browser checkpoints. */
  private movingStudyId(): StudyId | undefined {
    return this.savedStudyRemoval.studyRemoval?.status === 'moving' &&
      this.savedStudyRemoval.studyRemoval.profile === undefined
      ? this.savedStudyRemoval.studyRemoval.studyId
      : undefined
  }

  /** Refuses to open, play or save a study whose files are on their way to the Trash and may be half moved; called by {@link readSavedArchive}, {@link openRecording}, {@link loadPlayback} and {@link saveLearningReplay}. @throws `Study archive is unavailable.` for the moving study. @example this.assertStudyNotMoving(id) */
  private assertStudyNotMoving(studyId: StudyId): void {
    if (this.movingStudyId() === studyId)
      throw new Error(STUDY_REMOVAL_REFUSALS.unavailable)
  }

  /**
   * Lets {@link checkpoint} drop a capture that finished after its study's removal was confirmed or after its run was excluded from history; neither write queue held that capture.
   * @returns Whether the capture was dropped; its history receipt is forgotten with it.
   * @example if (this.discardsCapture(id, record)) return
   */
  private discardsCapture(studyId: StudyId, record: StudyRecord): boolean {
    if (this.movingStudyId() !== studyId && !record.historyExcluded)
      return false
    this.historyReceipts.delete(studyId)
    return true
  }

  /**
   * Returns the non-browser profile of the currently open replay, or `undefined` when no non-browser replay is open.
   * Used by {@link SavedStudyRemoval.isSelectedNodeHistory} to avoid confusing replays across profiles that share a study id.
   */
  private selectedNodeHistoryProfile(): NodeHistoryProfile | undefined {
    if (!this.selectedNodeHistory) return undefined
    if (this.selectedExtensionReplay) return 'chrome-extension'
    if (this.selectedServerReplay) {
      const kind = nodeRunReplayTraits(this.selectedServerReplay.model).kind
      if (kind === 'server') return 'node-server'
      if (kind === 'script') return 'node-script'
      return kind
    }
    return 'node-test'
  }

  /** Forwards to {@link SavedStudyRemoval.resolveRemovalTarget}, where this member's body stands; the tests read, call or replace it here. */
  private resolveRemovalTarget(
    ...args: Parameters<SavedStudyRemoval['resolveRemovalTarget']>
  ): ReturnType<SavedStudyRemoval['resolveRemovalTarget']> {
    return this.savedStudyRemoval.resolveRemovalTarget(...args)
  }

  /** Forwards to {@link SavedStudyRemoval.studyRemovalAvailability}, where this member's body stands; the tests read, call or replace it here. */
  private studyRemovalAvailability(
    ...args: Parameters<SavedStudyRemoval['studyRemovalAvailability']>
  ): ReturnType<SavedStudyRemoval['studyRemovalAvailability']> {
    return this.savedStudyRemoval.studyRemovalAvailability(...args)
  }

  /** Forwards to {@link SavedStudyRemoval.removalFilesOf}, where this member's body stands; the tests read, call or replace it here. */
  private removalFilesOf(
    ...args: Parameters<SavedStudyRemoval['removalFilesOf']>
  ): ReturnType<SavedStudyRemoval['removalFilesOf']> {
    return this.savedStudyRemoval.removalFilesOf(...args)
  }

  /**
   * Follows studies that left the library without a removal of this reader, as after the learner removed the listed files by hand; called by Retry storage / refresh before it reads the ledger and writes the selection.
   * The file lists kept for "Remove by hand" are forgotten first, also when a later step fails: a list made before the learner removed files names paths that may be gone ({@link SavedStudyRemoval.forgetListedStudyFiles}).
   * Such a study is one the reader listed before and the library no longer holds, or one the ledger still named. The ledger's references are dropped under the storage lock, a run of this window is forgotten like a removed one (so it is not written back), and a reader that selects the study selects none. A study that was never saved is in neither group and is left alone.
   * A study of which only a rest without its archive is listed ({@link isRestWithoutArchive}) has left the library in the same way: its entry stays, so the rest can be removed, and Retry does not write its archive again. The library lists the same kind of entry for the finished recording of a run whose archive was never written; such a study has not left, and Retry writes it ({@link SavedStudyRemoval.awaitsArchiveOfThisWindow}).
   * @example await this.forgetStudiesRemovedByHand()
   */
  private async forgetStudiesRemovedByHand(): Promise<void> {
    this.savedStudyRemoval.forgetListedStudyFiles()
    const listedBefore = [...this.seenStudyIds]
    const namedByLedger = await this.library!.forgetAbsentStudies()
    this.catalog = await this.library!.list()
    const gone = new Set(
      [...listedBefore, ...namedByLedger].filter((studyId) =>
        this.savedStudyRemoval.hasLeftLibrary(studyId),
      ),
    )
    for (const studyId of gone) {
      this.seenStudyIds.delete(studyId)
      // A run of this window whose saved study is gone would otherwise be checkpointed into the library again.
      if (this.savedStudyRemoval.recordOfStudy(studyId))
        await this.forgetRemovedStudy(studyId, 'archive-removed')
      this.leaveStudyThatLeftLibrary(studyId)
    }
  }

  /**
   * Drops what the reader shows of a study that left the library without a removal of this reader: its archives held for the live run and the selection, and the selection itself when it names the study; called by {@link forgetStudiesRemovedByHand} for every such study, and by {@link persistArchive}, through {@link forgetStudyRemovedWithItsRecording}, once the library refused to write again the archive of a study removed with its recording (Cycle 0047 row 162).
   * @param studyId - The study that left the library.
   * @example this.leaveStudyThatLeftLibrary(studyId) // the reader selects no study when it showed that one
   */
  private leaveStudyThatLeftLibrary(studyId: StudyId): void {
    this.activeArchive = withoutStudy(this.activeArchive, studyId)
    this.selectedArchive = withoutStudy(this.selectedArchive, studyId)
    if (this.selection.studyId === studyId) this.selectNoStudy()
  }

  /** Forwards to {@link SavedStudyRemoval.recheckConfirmedRemoval}, where this member's body stands; the tests read, call or replace it here. */
  private recheckConfirmedRemoval(
    ...args: Parameters<SavedStudyRemoval['recheckConfirmedRemoval']>
  ): ReturnType<SavedStudyRemoval['recheckConfirmedRemoval']> {
    return this.savedStudyRemoval.recheckConfirmedRemoval(...args)
  }

  /** Invalidates one stopped non-browser run record when its previously saved replay folder is gone from disk. */
  private invalidateHandRemovedNodeRecord(
    service: StudyService,
    repository: NodeHistoryRepository,
    record: StudyRecord,
  ): void {
    if (
      !record.stopped ||
      record.historyExcluded !== undefined ||
      !isNodeHistoryProfile(record.profile)
    )
      return
    const studyId = `${service.instanceId}_${record.id}`
    const key = this.savedStudyRemoval.studyFilesKey(studyId, record.profile)
    const saveEntry = this.profileSaves.get(record.profile)
    const hadReceipt =
      saveEntry?.item(record)?.command?.command === OPEN_LEARNING_REPLAY_COMMAND
    if (!this.seenNodeHistoryKeys.has(key) && !hadReceipt) return
    if (!repository.storeFor(record.profile).store.isHistoryFolderGone(studyId))
      return
    this.seenNodeHistoryKeys.delete(key)
    service.excludeHistory(record, 'archive-removed')
    saveEntry?.owner.invalidate(studyId)
  }

  /** Forwards to {@link SavedStudyRemoval.retireOpenNonBrowserReplay}, where this member's body stands; the tests read, call or replace it here. */
  private retireOpenNonBrowserReplay(
    ...args: Parameters<SavedStudyRemoval['retireOpenNonBrowserReplay']>
  ): ReturnType<SavedStudyRemoval['retireOpenNonBrowserReplay']> {
    return this.savedStudyRemoval.retireOpenNonBrowserReplay(...args)
  }

  /** Invalidates Save receipts, moves the staged history folder to Trash, refreshes combined library usage, publishes the outcome, and transitions cleanly if the removed replay was open. */
  private async finishCompletedNonBrowserRemoval(
    repository: NodeHistoryRepository,
    studyId: StudyId,
    profile: NodeHistoryProfile,
    stagedDirectory: string,
    retiredOpenReplay: boolean,
    neighbours: ReturnType<SavedStudyRemoval['nonBrowserRemovalNeighbours']>,
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<void> {
    const messages = studyRemovalMessages()
    this.foldersGoingToTrash.add(stagedDirectory)
    // The replay has left listing atomically: retire its Save/Open-replay receipt immediately even if Trash later fails.
    this.seenNodeHistoryKeys.delete(
      this.savedStudyRemoval.studyFilesKey(studyId, profile),
    )
    this.savedStudyRemoval.invalidateNonBrowserSave(profile, studyId)
    const movedToTrash = await this.trashStagedHistory(stagedDirectory)
    // Only now is the folder in the Trash; a refused move keeps the wording of the staging.
    if (movedToTrash)
      this.savedStudyRemoval.excludeRemovedReplay(
        profile,
        studyId,
        'removed-by-learner',
      )
    await this.listNodeHistoryCatalog(repository)
    // A listing that failed keeps the earlier one, which can still hold the folder the Trash took.
    if (movedToTrash)
      this.stagedRemovals = this.stagedRemovals.filter(
        (folder) => folder !== stagedDirectory,
      )
    // Listed again after the Trash answered: a refused folder is shown as left behind from here on.
    this.foldersGoingToTrash.delete(stagedDirectory)
    const rawUsage = await this.savedStudyRemoval.combinedLibraryUsage()
    const { answeredRun, reportedUsage } =
      await this.savedStudyRemoval.evaluateRefusedRunRoom(rawUsage)
    this.savedStudyRemoval.settleStudyRemoval(
      movedToTrash
        ? {
            status: 'moved',
            studyId,
            profile,
            text: messages.nodeReplayMoved(
              profile,
              reportedUsage,
              Boolean(answeredRun),
            ),
          }
        : {
            status: 'failed',
            studyId,
            profile,
            text: messages.nodeReplayTrashRefused(profile, stagedDirectory),
          },
    )
    await this.savedStudyRemoval.finalizeRetiredOpenNonBrowserRemoval(
      retiredOpenReplay,
      guard,
      () =>
        this.savedStudyRemoval.showAfterCompletedNonBrowserRemoval(
          repository,
          neighbours,
          guard,
        ),
    )
  }

  /** Forwards to {@link SavedStudyRemoval.trashStagedHistory}, where this member's body stands; the tests read, call or replace it here. */
  private trashStagedHistory(
    ...args: Parameters<SavedStudyRemoval['trashStagedHistory']>
  ): ReturnType<SavedStudyRemoval['trashStagedHistory']> {
    return this.savedStudyRemoval.trashStagedHistory(...args)
  }

  /** Opens one readable non-recording non-browser neighbour (sealed or readable interrupted prefix) for its exact profile without advancing `studyChoices` on failure, ensuring the Learning summary document stays live. */
  private async tryOpenNodeRemovalNeighbour(
    repository: NodeHistoryRepository,
    profile: NodeHistoryProfile,
    studyId: StudyId,
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<boolean> {
    const readable = await repository
      .storeFor(profile)
      .store.read(studyId)
      .then(
        (index) => index.status !== 'recording',
        () => false,
      )
    if (!readable) return false
    if (!this.savedStudyRemoval.canContinueNonBrowserRemovalTransition(guard))
      return true
    if (this.summaryComposition && !this.summaryDocumentActive) {
      this.giveSummaryItsDocument()
      this.lastPublished = undefined
    }
    const requestBeforeOpen = this.historyRequest
    // Internal neighbour transitions pass the exact profile and do not advance `studyChoices` so failed opens fall through cleanly to later neighbours or empty cleanup.
    const outcome = await this.openNodeHistory(studyId, this.revision, {
      profile,
      countChoice: false,
    })
    if (outcome.status === 'failed') {
      // Advance guard past this internal failed open only when no newer learner request happened meanwhile.
      if (this.historyRequest === requestBeforeOpen + 1)
        guard.historyRequest = this.historyRequest
      return false
    }
    return outcome.status === 'opened' || outcome.status === 'superseded'
  }

  /** Finishes leaving an open non-browser replay when no readable neighbour remains: retires only its own historical debugger, clears unreadable selection and persisted archive state, and leaves the empty summary composition. */
  private async leaveRemovedNonBrowserReplay(
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<void> {
    await this.savedStudyRemoval.retireGuardDebugger(guard)
    if (!this.savedStudyRemoval.canContinueNonBrowserRemovalTransition(guard))
      return
    if (
      this.selection.studyId &&
      !this.savedStudyRemoval.hasReadableSelectedBrowserStudy()
    ) {
      this.selectNoStudy()
      this.selectedArchive = undefined
      await this.saveSelection()
      if (!this.savedStudyRemoval.canContinueNonBrowserRemovalTransition(guard))
        return
    }
    await this.leaveEmptySummaryComposition()
    // If leaving summary composition failed (e.g. layout guard) while no newer replay took over, still clear the Learning summary and refresh Application pane so deleted replay frames/output never stay on screen.
    if (
      this.summaryComposition &&
      !this.selectedNodeHistory &&
      this.savedStudyRemoval.canContinueNonBrowserRemovalTransition(guard)
    ) {
      this.clearLearningSummary()
      this.presentApplication(this.message())
    }
    this.publish()
  }

  /** Reads the catalog and the ledger again after a removal that moved no file, so the reader shows what the library holds now; a failed read is reported in its own line. @example await this.rereadLibraryAfterUnmovedRemoval() */
  private async rereadLibraryAfterUnmovedRemoval(): Promise<void> {
    try {
      this.catalog = await this.library!.list()
    } catch (error) {
      this.report('archive', error)
    }
    await this.refreshProgress()
  }

  /**
   * Makes this window forget a study that was removed: it is never written again, its run is excluded from history, the line of a failed save ("History not saved: …") goes when no other study's history is unsaved, and the list is read again. Called by {@link SavedStudyRemoval.moveSavedStudy} once something of the study went to the Trash, by {@link forgetStudiesRemovedByHand} for a study whose archive left the library without a removal of this window, and by {@link persistArchive}, through {@link forgetStudyRemovedWithItsRecording}, for a study whose save the library refused because it left with its recording (Cycle 0047 row 162).
   * @param studyId - The removed study.
   * @param exclusion - How it was removed: `removed-by-learner` for this window's delete, `archive-removed` for a study that left the library otherwise, so an agent is not told of a Trash the study never went to.
   * @example await this.forgetRemovedStudy(studyId, 'archive-removed')
   */
  private async forgetRemovedStudy(
    studyId: StudyId,
    exclusion: StudyRemovalExclusion,
  ): Promise<void> {
    this.removedStudyIds.add(studyId)
    this.seenStudyIds.delete(studyId)
    this.savedStudyRemoval.excludeRemovedRun(studyId, exclusion)
    // The recording went to the Trash with the study; this window's writer of it is not kept.
    this.recordings?.release(studyId)
    this.archiveSignatures.delete(studyId)
    this.historyReceipts.delete(studyId)
    this.loadedHistory.delete(studyId)
    this.historyReads.delete(studyId)
    this.pendingArchives.delete(studyId)
    this.learningSave = withoutStudy(this.learningSave, studyId)
    // The study no longer waits for a save: its line of a failed save goes with it, unless another study's history is still unsaved (Cycle 0048 task 123; the rule of task 64). Done here, before the list is read again, so that every way a study is forgotten settles the line the same way.
    if (!this.hasUnsavedHistory()) this.errors.delete('history-not-saved')
    try {
      this.catalog = await this.library!.list()
    } catch (error) {
      this.report('archive', error)
    }
  }

  /**
   * After a study left the library: drops the archives the reader still held of it, follows the ledger that no longer names it, and shows a neighbour when it is still the selection and nothing was chosen meanwhile; called by {@link SavedStudyRemoval.showAfterCompletedRemoval}.
   * Both are read after the ledger read, so a choice that completes during it wins. A Node test history never changes the saved-study selection, so a choice is recognised by {@link studyChoices}, not by the selected study.
   * @param studyId - The study that was moved.
   * @param neighbours - The candidates from {@link SavedStudyRemoval.removalNeighbours}, nearest first.
   * @param choiceGeneration - The count of chosen entries from before the removal's first step.
   * @example await this.showAfterRemoval(studyId, neighbours, choiceGeneration)
   */
  private async showAfterRemoval(
    studyId: StudyId,
    neighbours: string[],
    choiceGeneration: number,
  ): Promise<void> {
    this.activeArchive = withoutStudy(this.activeArchive, studyId)
    this.selectedArchive = withoutStudy(this.selectedArchive, studyId)
    await this.refreshProgress()
    // A saved study chosen meanwhile is the selection already.
    if (this.selection.studyId !== studyId) return
    if (this.studyChoices !== choiceGeneration) {
      await this.leaveRemovedSelection()
      return
    }
    await this.showRemovalNeighbour(studyId, neighbours)
  }

  /** Takes the removed study out of the selection when the learner's own choice owns the reader: a choice that is still opening shows itself, or no study when it fails; one that has ended (a shown Node test history, a failed open) leaves the reader with no saved study. @example await this.leaveRemovedSelection() */
  private async leaveRemovedSelection(): Promise<void> {
    if (this.savedStudyRemoval.studyOpening()) {
      this.selectNoStudy()
      return
    }
    if (this.selectedNodeHistory) {
      // The Node test history the learner chose is shown with its own captured source; only the saved-study selection behind it changes.
      this.selectedArchive = undefined
      this.selectNoStudy()
      await this.saveSelection()
      return
    }
    await this.showNoStudyAfterRemoval()
  }

  /** Leaves the reader with no saved study after the shown one was removed and none follows it: selects none, renders and saves that selection. @example await this.showNoStudyAfterRemoval() */
  private async showNoStudyAfterRemoval(): Promise<void> {
    this.selectedArchive = undefined
    this.selectNoStudy()
    await this.savedStudyRemoval.renderShownSelection()
    await this.saveSelection()
  }

  /** Forwards to {@link SavedStudyRemoval.answerRefusedRunAfterLimitChange}, where this member's body stands; the tests read, call or replace it here. */
  private answerRefusedRunAfterLimitChange(
    ...args: Parameters<SavedStudyRemoval['answerRefusedRunAfterLimitChange']>
  ): ReturnType<SavedStudyRemoval['answerRefusedRunAfterLimitChange']> {
    return this.savedStudyRemoval.answerRefusedRunAfterLimitChange(...args)
  }

  /**
   * Shows the nearest remaining saved study after the shown one was removed, or no study when none can be opened; called by {@link showAfterRemoval} when nothing was chosen during the removal.
   * A study the learner chooses while the neighbour is read wins and never finds the removed study still selected; so does a return to the current run or repository evidence opened meanwhile, which take a history request number of their own and move the reader off the removed study. A reader that is closing, or has closed, renders nothing and remembers the neighbour.
   * @param studyId - The study that was moved.
   * @param neighbours - The candidates from {@link SavedStudyRemoval.removalNeighbours}, nearest first.
   * @example await this.showRemovalNeighbour(removedStudyId, [olderStudyId])
   */
  private async showRemovalNeighbour(
    studyId: StudyId,
    neighbours: string[],
  ): Promise<void> {
    // The number retires older reads, and a later number says that the learner or an agent acted on the reader while the neighbour was read.
    const request = ++this.historyRequest
    const choiceGeneration = this.studyChoices
    const shown = await this.savedStudyRemoval.firstReadableStudy(neighbours)
    if (
      this.savedStudyRemoval.hasReaderMovedOnFrom(
        studyId,
        request,
        choiceGeneration,
      )
    ) {
      if (this.selection.studyId === studyId) await this.leaveRemovedSelection()
      return
    }
    if (!shown) {
      await this.showNoStudyAfterRemoval()
      return
    }
    this.selectedArchive = shown
    await this.showSavedStudy(shown, () =>
      this.savedStudyRemoval.renderShownSelection(),
    )
  }

  /** Says whether no saved study or Node test history was chosen since this request took its number, on a reader that is not closing. @example if (!this.isLatestHistoryRequest(request)) return */
  private isLatestHistoryRequest(request: number): boolean {
    return request === this.historyRequest && !this.closing
  }

  /** Leaves the reader without a selected study after the shown one was removed and nothing replaces it yet; called by {@link leaveRemovedSelection} and {@link showNoStudyAfterRemoval}. @example this.selectNoStudy() */
  private selectNoStudy(): void {
    this.readerSelectionRevision++
    this.selection = { ...NO_STUDY_SELECTION }
  }

  /**
   * Shows one saved study in the reader: selects it, arranges the reader when a live or summary composition is up, renders and saves the selection; called for an entry the learner chose and for the neighbour of a removed study, so both arrive the same way.
   * @param archive - The saved study to show.
   * @param render - The render step; the neighbour passes one that skips a closed reader and reports its own failure.
   * @example await this.showSavedStudy(archive)
   */
  private async showSavedStudy(
    archive: RetainedStudy,
    render: () => Promise<void> = () => this.renderSelection(true, true),
  ): Promise<void> {
    // The archive is held here, not only by the caller: a removal that settled since the caller read it may have dropped what was held.
    this.selectedArchive = archive
    this.selectArchive(archive)
    this.studyAwaitingEditorArea = undefined
    // With the bottom panel maximized the editor area is hidden; showing the study's panes now would bring the area back and take the panel, where the learner is choosing, out of its maximized state.
    if (this.replayReaderOpen && (await this.editorAreaHidden())) {
      this.studyAwaitingEditorArea = {
        selectionRevision: this.readerSelectionRevision,
        arrange: this.needsReaderArrangement(),
      }
      this.errors.delete('reading')
      this.loading = false
      this.publish()
      await this.saveSelection()
      return
    }
    // A live or summary composition is arranged for what it showed; a saved study needs the reader's own arrangement.
    if (this.needsReaderArrangement()) await this.open()
    // The reason an earlier study could not be arranged or read does not outlive the study that is shown now.
    this.errors.delete('reading')
    await render()
    await this.saveSelection()
  }

  /**
   * Says whether the editor area is hidden, as it is while the bottom panel is maximized; called before the reader shows or reveals a pane.
   * @returns `true` when the editor reports its stacked groups without height (see {@link isCollapsedEditorLayout}); `false` for a visible area, a layout without stacked groups, or a host that reports no pixels.
   * @example if (await this.editorAreaHidden()) return
   */
  private async editorAreaHidden(): Promise<boolean> {
    return isCollapsedEditorLayout(
      await this.executeEditorCommand<unknown>('vscode.getEditorLayout'),
    )
  }

  /**
   * Closes the recorded-source tabs a test replay's retirement left open while the editor area was hidden, once that wait ends; called by {@link showStudyAwaitingEditorArea} (the area is back, or the wait ended without it), by {@link renderSelection} (an explicit entry, selection or placement) and by {@link enterCompositionForEntry} (a test replay entry).
   * @returns Once the tabs are closed, or at once when none wait; a refused close is told on the layout line.
   * @example await this.closeSlotTabsAwaitingArea()
   */
  private async closeSlotTabsAwaitingArea(): Promise<void> {
    const retired = this.nodeSourceSlotTabsAwaitingArea
    if (!retired) return
    this.nodeSourceSlotTabsAwaitingArea = undefined
    // A tab object the editor rebuilt meanwhile (Cursor) is in no entry: its address stands for it.
    const replacedAddresses = replacedTabAddresses(
      retired,
      new Set(vscode.window.tabGroups.all.flatMap((group) => group.tabs)),
    )
    try {
      // Only the retired replay's own tabs close.
      await this.closeCapturedSourceTabs(
        (uri, tab) =>
          isNodeSourceSlotPath(uri.path) &&
          (retired.has(tab) || replacedAddresses.has(uri.toString())),
      )
    } catch (error) {
      // The tabs a refused close left open stay recorded, so the next explicit display or entry closes them again (Cycle 0052 task 35); a tab no longer shown at its address leaves the record.
      const shownAddresses = this.shownTextTabAddresses()
      this.nodeSourceSlotTabsAwaitingArea = new Map([
        ...[...retired].filter(([, address]) => shownAddresses.has(address)),
        ...(this.nodeSourceSlotTabsAwaitingArea ?? []),
      ])
      this.reportSlotCloseFailure(error)
    }
  }

  /**
   * Names the addresses every text tab of the editor shows now; read after a close to tell the tabs that stayed (a pinned capture keeps its bytes, a refused slot close keeps its record).
   * @returns The `uri.toString()` of each open text tab.
   * @example this.shownTextTabAddresses().has(uri.toString()) // => true while a tab shows the document
   */
  private shownTextTabAddresses(): Set<string> {
    return new Set(
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .flatMap((tab) =>
          tab.input instanceof vscode.TabInputText
            ? [tab.input.uri.toString()]
            : [],
        ),
    )
  }

  /**
   * Tells on the layout line that an earlier recorded-source tab could not close; called by {@link retireNodeSourceSlot} and {@link closeSlotTabsAwaitingArea}.
   * @param error - What the editor's close threw.
   * @example this.reportSlotCloseFailure(error)
   */
  private reportSlotCloseFailure(error: unknown): void {
    this.report(
      'layout',
      new Error(
        `The previous recorded source tab could not close. Arrange the Codebook panes manually. ${String(error)}`,
      ),
    )
  }

  /**
   * Says whether the end of a wait for the editor area was overtaken while it closed the slot tabs that waited: a Close (also with a new Open), a newer choice or a new wait owns the reader then; asked by {@link showStudyAwaitingEditorArea} after its close.
   * @param awaited - The wait that ended.
   * @param lifetime - The reader's lifetime when the wait ended.
   * @returns `true` when the wait's end must arrange nothing; `false` when it still owns the reader.
   * @example if (this.waitEndOvertaken(awaited, lifetime)) return
   */
  private waitEndOvertaken(
    awaited: NonNullable<StudyWorkspace['studyAwaitingEditorArea']>,
    lifetime: number,
  ): boolean {
    return (
      lifetime !== this.lifetime ||
      this.closing ||
      this.studyAwaitingEditorArea !== undefined ||
      awaited.selectionRevision !== this.readerSelectionRevision
    )
  }

  /** Says whether the selected saved study still waits for the editor area the learner hid before choosing it; the reader's timer then leaves the panes as they are, while an explicit entry, selection or placement shows them. @example if (!this.studyAwaitsEditorArea()) await this.renderSelection(true, false, signal) */
  private studyAwaitsEditorArea(): boolean {
    return (
      !this.recordingActive &&
      this.studyAwaitingEditorArea?.selectionRevision ===
        this.readerSelectionRevision
    )
  }

  /**
   * Shows the saved study that was chosen while the editor area was hidden, once the area is back; called by every {@link refresh} after it released its lock.
   * A study that is no longer the selection, or a recording opened meanwhile, ends the wait without showing anything.
   * @param signal - The refresh's cancellation.
   * @example await this.showStudyAwaitingEditorArea(signal)
   */
  private async showStudyAwaitingEditorArea(
    signal?: AbortSignal,
  ): Promise<void> {
    const awaited = this.studyAwaitingEditorArea
    if (!awaited) return
    if (!this.studyAwaitsEditorArea() || !this.opened || this.closing) {
      this.studyAwaitingEditorArea = undefined
      await this.closeSlotTabsAwaitingArea()
      return
    }
    if (this.presentationTransition || this.repositoryNavigation !== undefined)
      return
    // The wait has no end, so only its polling is bounded: one layout request in flight, and at most one in {@link STUDY_EDITOR_AREA_LOOK_INTERVAL_MS}.
    const nowMs = performance.now(),
      lastLook = this.editorAreaLook
    if (
      lastLook &&
      (lastLook.answer !== undefined ||
        nowMs - lastLook.sentAtMs < STUDY_EDITOR_AREA_LOOK_INTERVAL_MS)
    )
      return
    const answer = this.editorAreaHidden(),
      look: NonNullable<StudyWorkspace['editorAreaLook']> = {
        sentAtMs: nowMs,
        answer,
      }
    this.editorAreaLook = look
    const hidden = await answer.finally(() => {
      look.answer = undefined
    })
    if (hidden) return
    this.editorAreaLook = undefined
    // A newer choice or a close during the read owns the reader now.
    if (this.studyAwaitingEditorArea !== awaited || this.closing) return
    this.studyAwaitingEditorArea = undefined
    const lifetime = this.lifetime
    try {
      await this.closeSlotTabsAwaitingArea()
      // A Close, a newer choice or a new wait during the slot close owns the reader now: this wait's end arranges nothing (Cycle 0052 task 35).
      if (this.waitEndOvertaken(awaited, lifetime)) return
      if (awaited.arrange && this.needsReaderArrangement())
        await this.open(signal)
      await this.renderSelection(true, true, signal)
    } catch (error) {
      signal?.throwIfAborted()
      this.report('reading', error)
    }
  }

  /** Says whether an open reader still shows a live or summary composition, which a saved study replaces through {@link open}. @example if (this.needsReaderArrangement()) await this.open() */
  private needsReaderArrangement(): boolean {
    return (
      (this.liveComposition || this.summaryComposition) &&
      this.opened &&
      !this.closing
    )
  }

  /**
   * Creates the shared historical debugger that browser replay and saved Node stops present through.
   * @returns A {@link ReplayDebugger} whose notifications reach {@link replayDebuggerChanged} and whose listener failures reach the reader's errors.
   * @example this.replayDebuggers.ensure() // the slot calls it as its factory
   */
  private createReplayDebugger(): ReplayDebugger {
    return new ReplayDebugger(
      vscode,
      (reason) => this.replayDebuggerChanged(reason),
      (error) => this.report('replay-debugger', error),
      (isCurrent) => this.openIntents.spend(isCurrent),
    )
  }

  /**
   * Drops a stale Run and Debug hint when {@link ReplayDebugger} reports loaded values or an ended session; the next presentation re-evaluates it.
   * An ended session also re-enables Node Inspect, which restarts the debugger through {@link ReplayDebuggerSlot.replaceUnavailable}.
   * @param reason - Whether native Run and Debug loaded values or the learner ended the owned session.
   * @example this.replayDebuggerChanged('session-ended')
   */
  private replayDebuggerChanged(reason: ReplayDebuggerChange): void {
    if (this.closing) return
    // Handling this notification succeeded, so an earlier failure to handle one no longer describes the debugger.
    const failureCleared = this.errors.delete('replay-debugger')
    // The ended session no longer shows the Node stop, whether or not a hint was showing.
    const availabilityChanged =
      reason === 'session-ended' && this.selectedNodeHistoryDebugAvailable
    if (availabilityChanged) this.selectedNodeHistoryDebugAvailable = false
    // An ended session shows no stop any more, so an Extension moment no longer counts as presented natively: only the learner's explicit reselection restarts it, while Play and seeks report the stopped debugger.
    if (reason === 'session-ended') this.extensionNativeShown = undefined
    const hintShown =
      Boolean(this.replayUninspectedSnapshot) ||
      this.selectedNodeHistoryValuesUninspected
    this.replayUninspectedSnapshot = undefined
    this.selectedNodeHistoryValuesUninspected = false
    if (availabilityChanged || hintShown || failureCleared) this.publish()
  }

  /**
   * Selects one moment of a test replay through {@link selectNodeHistoryEvent} and keeps the moment it is going to in {@link requestedNodeHistorySequence} until the selection ends, so two quick Next or Previous presses add up (F129); called by the Study pane's moves, step actions and Inspect, by Play and seeks, and by the replay's open.
   * @param history - The selected test replay.
   * @param sequence - The event to select.
   * @param options - As {@link selectNodeHistoryEvent}.
   * @example await this.requestNodeHistoryEvent(history, 24, { stepChoice: { stepId: 'read' } })
   */
  private async requestNodeHistoryEvent(
    history: NodeTestHistoryIndex,
    sequence: number,
    options: NodeHistorySelectionOptions = {},
  ): Promise<void> {
    // The token the selection below takes once it passes its refusal checks; a newer selection takes the next one and owns the requested moment from then on. A refused selection takes none and leaves the earlier selection's requested moment as it was (F165).
    const request = this.selectedNodeHistoryRequest + 1
    try {
      await this.selectNodeHistoryEvent(history, sequence, options)
    } finally {
      // A selection that committed, was refused or failed gives the requested moment back, so the next Next or Previous press moves on from the shown one.
      if (this.selectedNodeHistoryRequest === request) {
        const wasLeft = this.nodeHistoryLeftFor !== undefined
        this.requestedNodeHistorySequence = undefined
        this.nodeHistoryLeftFor = undefined
        // A selection that ends without committing gives the Study position and the Application header back to the shown moment.
        if (wasLeft && !this.closing) this.publish()
      }
    }
  }

  /**
   * Selects one moment of a test replay on every surface in the browser replay's order (EN8); called by {@link requestNodeHistoryEvent}, which the Study pane's moves, step actions and Inspect, Play, seeks and the replay's open call.
   *
   * (1) Every surface leaves the earlier moment at once: the replay debugger shows no stop and the recorded-source slot drops the earlier stop's line, label and text ({@link leaveNodeHistoryMoment}); (2) the slot's bytes for this moment are confirmed in its document ({@link showNodeSourceSlot}); (3) the debugger is presented at the slot ({@link presentNodeHistoryMoment}); (4) the slot's line and label, the Study position and the Application view commit together; the reader position is written after the commit, unless nobody asked for the moment (`keepSavedPlace`). Every step re-checks that no newer selection took over.
   * The selection commits the step it shows with its moment ({@link nextNodeHistoryStepId}): a refused, failed or superseded selection leaves the learner's chosen step as it was.
   * @param history - The selected test replay.
   * @param sequence - The event to select.
   * @param options - `requireDebugger` refuses a stop without verified captured source (Inspect); `publish: false` leaves the Study message to the caller and keeps Play running (Play, a seek, the open); `alignPlayback: false` leaves the playhead where Play put it; `stepChoice` is the step a summary step's action names, or `{ stepId: undefined }` for the event's first step (Next and Previous); without it, the chosen step stays only on its own moment.
   * @example await this.selectNodeHistoryEvent(history, 24, { stepChoice: { stepId: 'read' } })
   */
  private async selectNodeHistoryEvent(
    history: NodeTestHistoryIndex,
    sequence: number,
    options: NodeHistorySelectionOptions = {},
  ): Promise<void> {
    const { isCurrent, publish = true } = options
    if (publish) this.nodeHistoryPlaybackController?.pause()
    const moment = this.nodeReplayMoments.admitNodeMoment(
        history,
        sequence,
        options,
      ),
      { entry, extension } = moment
    // Every refusal is past: only a selection that goes on supersedes the earlier one, so a refused one cannot strip the shown moment's slot of an earlier selection that is still leaving it (F165, D34).
    const request = ++this.selectedNodeHistoryRequest
    this.requestedNodeHistorySequence = sequence
    // The frame loads beside the native presentation; a newer selection discards it with its request token.
    const framePending = extension
      ? this.nodeReplayMoments.loadExtensionMomentFrame(
          entry.sequence,
          extension.moment,
        )
      : undefined
    let slot: vscode.Uri | 'failed' | 'kept' | undefined = 'kept'
    // Nothing native changes between two moments of one stop (or of one stretch with no stop).
    if (!moment.keepsNative) {
      // A step action or Inspect on the moment the surfaces show keeps every surface; another moment, or the committed one after a failed or overtaken selection took the surfaces off it, leaves at once (F191).
      if (entry.sequence !== this.nodeSurfacesSequence)
        this.leaveNodeHistoryMoment(entry.sequence)
      // The slot's bytes change once the native views have redrawn the stop that was left (F385, F387); a newer selection that took over meanwhile owns the surfaces.
      await this.nodeReplayMoments.nodeLeaveSettle?.done
      if (request !== this.selectedNodeHistoryRequest) return
      slot = await this.showNodeSourceSlot(
        history,
        moment.verifiedStop,
        request,
      )
      if (!slot) return
      if (slot === 'failed') this.takeDebuggerOffMoment()
      else if (moment.keepsDebuggerStopped) this.commitWithoutDebugger(request)
      else if (
        !(await this.nodeReplayMoments.presentAdmittedMoment(
          history,
          moment,
          slot,
          request,
          options,
        ))
      )
        return
    }
    // An Extension replay's frame must have loaded before its moment commits, so the Application pane never shows another moment's frame; a load never rejects.
    const loadedFrame = framePending ? await framePending : undefined
    // A caller that withdrew meanwhile (Pause, dispose) commits nothing, also after a slot that failed to open, which skips the debugger's own check.
    if (
      this.nodeReplayMoments.isNodeHistoryRequestOutdated(request, isCurrent)
    ) {
      this.nodeReplayMoments.restoreWithdrawnNodeHistoryMoment(history, request)
      return
    }
    // The frame and what the native surfaces show commit in the same synchronous block as the moment.
    // A debugger launch that failed and was kept open leaves the surfaces on no shown moment, so Retry and a reselect present it again.
    this.commitExtensionMoment(
      extension,
      loadedFrame,
      slot === 'failed',
      request,
    )
    this.commitNodeMoment(history, moment, slot === 'failed', options)
  }

  /**
   * Takes the debugger and the slot off a moment whose slot could not open: the moment still commits beside the slot's Study row (S2-1), and Play stops here instead of failing the same slot at every later event (F185).
   * A reselect of the moment already shown skipped the leave step, so the debugger and the slot's bytes are taken off the moment here: late bytes of the failed show must not appear undecorated beside the failure row (F170).
   * @example if (slot === 'failed') this.takeDebuggerOffMoment()
   */
  private takeDebuggerOffMoment(): void {
    this.nodeHistoryPlaybackController?.pause()
    this.replayDebuggers.current?.invalidate()
    this.resetNodeSourceSlotText()
    this.selectedNodeHistoryDebugAvailable = false
    this.selectedNodeHistoryValuesUninspected = false
  }

  /** Leaves the learner's stopped debugger stopped (Retry): the moment commits without a stop in it, so it must not count as shown natively. @example this.commitWithoutDebugger(request) */
  private commitWithoutDebugger(request: number): void {
    this.extensionDebuggerFailedRequest = request
    this.selectedNodeHistoryDebugAvailable = false
    this.selectedNodeHistoryValuesUninspected = false
  }

  /**
   * Commits a presented moment on every surface at once: the slot's stopped line and label, the Study position with its step, the playhead and the Application header, which stop waiting for it; the last step of {@link selectNodeHistoryEvent}.
   * @param history - The selected test replay.
   * @param moment - The presented moment.
   * @param slotFailed - Whether the source slot failed to open.
   * @param options - The selection's options.
   * @example this.commitNodeMoment(history, moment, false, {})
   */
  private commitNodeMoment(
    history: NodeTestHistoryIndex,
    { entry, position, verifiedStop }: AdmittedNodeMoment,
    slotFailed: boolean,
    {
      alignPlayback = true,
      keepSavedPlace,
      publish = true,
      stepChoice,
    }: NodeHistorySelectionOptions,
  ): void {
    this.nodeHistoryLeftFor = undefined
    this.nodeSurfacesSequence = slotFailed ? undefined : entry.sequence
    if (this.nodeSourceSlot && !slotFailed)
      this.nodeSourceSlot = { ...this.nodeSourceSlot, stop: verifiedStop }
    this.nodeReplayMoments.decorateNodeSourceSlot(true)
    // A chosen step stays only with its own moment: a selection that lands on another event without a choice of its own (a seek, Play, Inspect) shows that event's first step (DS21).
    this.selectedNodeHistoryStepId = this.nodeReplayMoments.nextStepIdAtMoment(
      history,
      entry.sequence,
      stepChoice,
    )
    this.selectedNodeHistorySequence = entry.sequence
    this.selectedNodeHistoryPage = Math.floor(
      position / NODE_HISTORY_READER_PAGE_SIZE,
    )
    if (!slotFailed) this.settleNodeSourceSlotRow()
    if (alignPlayback)
      this.nodeHistoryPlaybackController?.select(entry.sequence)
    if (publish) this.publish()
    // The reader position is written after the commit and never awaited, so a slow or stuck write holds neither the shown moment nor Play back (F197).
    this.queueNodeHistoryPositionWrite(history, entry.sequence, keepSavedPlace)
  }

  /**
   * Commits what an Extension replay's moment shows beside the Study position: its loaded frame and what the native surfaces present, so the next moment can tell whether they change. Called by {@link selectNodeHistoryEvent} in the block that commits the moment.
   * @param extension - The moment's Extension presentation; nothing is committed for the other replays.
   * @param frame - The frame loaded for the moment.
   * @param slotFailed - Whether the source slot failed to open, which leaves the native surfaces on no known moment.
   * @param request - The selection's request token; a debugger launch that failed and was kept open for it also leaves the surfaces on no known moment.
   * @example this.commitExtensionMoment(extension, { sequence: 5, src }, false, 3)
   */
  private commitExtensionMoment(
    extension: ExtensionMomentPresentation | undefined,
    frame: ExtensionShownFrame | undefined,
    slotFailed: boolean,
    request: number,
  ): void {
    if (!extension) return
    this.extensionShownFrame = frame
    const launchFailed = this.extensionDebuggerFailedRequest === request
    // A debugger whose values wait for a guess shows no moment: the next one presents them, also inside the same stop.
    const showsMoment =
      !slotFailed && !launchFailed && !this.heldExplanation.isHoldingValues()
    this.extensionNativeShown = showsMoment ? extension.nativeKey : undefined
  }

  /**
   * Finds the stop an Extension replay's event lies in, recorded or partial: a frame or an inner close inside a stop interval presents that stop's inspection state and accepts Inspect.
   * @param history - The selected replay's test-shaped history.
   * @param sequence - The event.
   * @returns The stop's test-shaped entry; `undefined` for another replay or a moment with no stop.
   * @example this.extensionStopEntryAt(history, 3)?.sequence // => 1 for a frame inside the first stop
   */
  private extensionStopEntryAt(
    history: NodeTestHistoryIndex,
    sequence: number,
  ): NodeTestHistoryStop | undefined {
    const replay = this.selectedExtensionReplay
    if (replay?.history !== history) return undefined
    const position = this.nodeHistoryEventPosition(history, sequence)
    const stop =
      position === undefined ? undefined : replay.model.moments[position]?.stop
    return stop && replay.stopEntries.get(stop.pauseId)
  }

  /** Forwards to {@link NodeReplayMoments.queueNodeHistoryPositionWrite}, where this member's body stands; the tests read, call or replace it here. */
  private queueNodeHistoryPositionWrite(
    ...args: Parameters<NodeReplayMoments['queueNodeHistoryPositionWrite']>
  ): ReturnType<NodeReplayMoments['queueNodeHistoryPositionWrite']> {
    return this.nodeReplayMoments.queueNodeHistoryPositionWrite(...args)
  }

  /** Forwards to {@link NodeReplayMoments.reportNodeHistoryPositionError}, where this member's body stands; the tests read, call or replace it here. */
  private reportNodeHistoryPositionError(
    ...args: Parameters<NodeReplayMoments['reportNodeHistoryPositionError']>
  ): ReturnType<NodeReplayMoments['reportNodeHistoryPositionError']> {
    return this.nodeReplayMoments.reportNodeHistoryPositionError(...args)
  }

  /** Forwards to {@link NodeReplayMoments.flushNodeHistoryPositionWrites}, where this member's body stands; the tests read, call or replace it here. */
  private flushNodeHistoryPositionWrites(
    ...args: Parameters<NodeReplayMoments['flushNodeHistoryPositionWrites']>
  ): ReturnType<NodeReplayMoments['flushNodeHistoryPositionWrites']> {
    return this.nodeReplayMoments.flushNodeHistoryPositionWrites(...args)
  }

  /**
   * Puts the recorded-source slot and the replay debugger back on the moment the Study position still names, after the presentation of another moment threw (F199) or its caller withdrew a selection that had already shown another moment there (F351); called by {@link NodeReplayMoments.presentAdmittedMoment} and {@link NodeReplayMoments.restoreWithdrawnNodeHistoryMoment}.
   * The slot shows that moment's bytes with its stopped line and label again. After a throw the debugger shows no stop until the learner presents one (Inspect, Select this stop), which its Study row says; after a withdrawal it shows the committed moment again, unless the learner stopped it.
   * @param history - The selected test replay.
   * @param request - The failed or withdrawn selection's request token; a newer selection ends the return.
   * @param presentDebugger - Whether the debugger shows the committed moment again (a withdrawal).
   * @returns
   * - `'returned'` once the slot shows the committed moment again
   * - `'superseded'` when a newer selection took over meanwhile
   * - `'not-shown'` when the slot could not show it (its row says why)
   * @example await this.returnToCommittedNodeMoment(history, request) // => 'returned'
   */
  private async returnToCommittedNodeMoment(
    history: NodeTestHistoryIndex,
    request: number,
    presentDebugger = false,
  ): Promise<NodeMomentReturn> {
    this.replayDebuggers.current?.invalidate()
    this.selectedNodeHistoryDebugAvailable = false
    this.selectedNodeHistoryValuesUninspected = false
    // The Study position and the Application header go back to the committed moment the slot and the debugger return to.
    if (this.nodeHistoryLeftFor !== undefined) {
      this.nodeHistoryLeftFor = undefined
      this.publish()
    }
    const committed = history.entries.find(
      (entry) => entry.sequence === this.selectedNodeHistorySequence,
    )
    const { extension, verifiedStop: stop } = committed
      ? this.nodeReplayMoments.stopOfNodeMoment(history, committed)
      : { extension: undefined, verifiedStop: undefined }
    // The native surfaces were emptied above, so the committed moment's presentation is shown again before the next moment may skip its repaint.
    this.extensionNativeShown = undefined
    await this.nodeReplayMoments.nodeLeaveSettle?.done
    if (request !== this.selectedNodeHistoryRequest) return 'superseded'
    const slot = await this.showNodeSourceSlot(history, stop, request)
    // A newer selection took over, or the slot could not open and told so itself.
    if (!slot) return 'superseded'
    if (slot === 'failed' || !this.nodeSourceSlot) return 'not-shown'
    // A debugger the learner stopped is restarted only by the learner's own selection.
    if (
      presentDebugger &&
      this.replayDebuggers.current?.available !== false &&
      !(await this.presentNodeHistoryDebuggerOrKeepOpen(
        stop,
        slot,
        request,
        true,
        undefined,
        extension,
      ))
    )
      return 'superseded'
    if (request !== this.selectedNodeHistoryRequest) return 'superseded'
    if (!this.nodeSourceSlot) return 'not-shown'
    if (presentDebugger && this.extensionDebuggerFailedRequest !== request)
      this.extensionNativeShown = extension?.nativeKey
    this.nodeSourceSlot = { ...this.nodeSourceSlot, stop }
    this.nodeSurfacesSequence = this.selectedNodeHistorySequence
    this.settleNodeSourceSlotRow()
    this.nodeReplayMoments.decorateNodeSourceSlot(true)
    if (presentDebugger) this.publish()
    return 'returned'
  }

  /**
   * Presents a moment in the replay debugger through {@link presentNodeHistoryMoment}, then commits its two flags once the selection is still current; when the debugger cannot start and the selection is the open's landing, the open still completes on that moment and the failure goes to the `replay-debugger` row with its restart hint (D13); called by {@link NodeReplayMoments.presentAdmittedMoment}.
   * A declined workspace trust or the capture timeout used to fail the whole open while the pane already showed the replay, and every retry of the open failed the same way. Now the pane stays open and Retry (or Select this stop, or Inspect) presents the debugger again.
   * @param verifiedStop - The stop whose source verifies, or `undefined`.
   * @param slotUri - The slot the stop's frames open.
   * @param request - The selection's request token.
   * @param keepOpenWithoutDebugger - `true` for the open's landing selection.
   * @param isCurrent - Whether the caller still wants the selection; a no ends it like a newer selection.
   * @returns `true` once the moment is presented, or kept without the debugger; `false` when a newer selection took over.
   * @throws The debugger's failure when `keepOpenWithoutDebugger` is `false`.
   * @example await this.presentNodeHistoryDebuggerOrKeepOpen(stop, slotUri, request, true) // => true, with the failure on the replay-debugger row
   */
  private async presentNodeHistoryDebuggerOrKeepOpen(
    verifiedStop: NodeTestHistoryStop | undefined,
    slotUri: vscode.Uri,
    request: number,
    keepOpenWithoutDebugger: boolean,
    isCurrent?: () => boolean,
    extension?: Pick<ExtensionMomentPresentation, 'momentInput'>,
  ): Promise<boolean> {
    try {
      const moment = await presentNodeHistoryMoment(this.replayDebuggers, {
        verifiedStop,
        slotUri: slotUri.toString(),
        request,
        isRequestCurrent: (token) => token === this.selectedNodeHistoryRequest,
        serverStopThread: (stop) => this.serverStopThread(stop),
        // An Extension replay's stop carries its own thread; one whose source is not recorded is presented by what it has, never as a moment without a stop.
        ...extension?.momentInput,
      })
      // The final check and both flag writes share one synchronous block: a request superseded, closed or withdrawn while the result travelled back commits nothing.
      let presented = false
      if (
        moment.presented &&
        !this.nodeReplayMoments.isNodeHistoryRequestOutdated(request, isCurrent)
      ) {
        this.selectedNodeHistoryDebugAvailable = moment.debugAvailable
        this.selectedNodeHistoryValuesUninspected = moment.valuesUninspected
        presented = true
      }
      // A presentation that worked retires the row of an earlier failure to start.
      if (presented) this.errors.delete('replay-debugger')
      return presented
    } catch (error) {
      if (!keepOpenWithoutDebugger) throw error
      // The owner that failed to start is retired and waited for, so the next presentation (Retry) creates a new one and starts it instead of finding this object, invalidating it and reporting success.
      const failedDebugger = this.replayDebuggers.current
      if (failedDebugger) await this.replayDebuggers.retire(failedDebugger)
      // A newer selection (another event, Retry) or a close took over while the owner was disposed: only the current selection reports the failure and commits.
      if (request !== this.selectedNodeHistoryRequest) return false
      this.selectedNodeHistoryDebugAvailable = false
      this.selectedNodeHistoryValuesUninspected = false
      this.extensionDebuggerFailedRequest = request
      this.reportTestReplayFailure(
        'replay-debugger',
        error,
        (cause) =>
          `The replay debugger could not start: ${cause.replace(/\.$/, '')}. Select this stop or use Inspect in native debugger to restart it.`,
      )
      return true
    }
  }

  /**
   * Takes the earlier moment off every surface of the test replay before the next moment's bytes load (EN8 step 1): the debugger thread reads "Not recorded at this moment" and a slot that showed a stop shows its loading text with no stopped line or label;
   * called by {@link selectNodeHistoryEvent} when it selects another moment.
   * Every surface leaves in this one host turn and one publish: the Study position names the moment the selection is going to with its step and explanation cleared, and the Application header reads as loading, until the commit (D29, F203).
   * @param sequence - The moment the selection is going to.
   * @example this.leaveNodeHistoryMoment(4)
   */
  private leaveNodeHistoryMoment(sequence: number): void {
    this.replayDebuggers.current?.invalidate()
    // The moment shown so far is left on the Study and Application panes, unless the replay shows no moment yet (the open's first selection) or the selection returns to the committed moment, which those panes still show.
    const leavesShownMoment =
      this.selectedNodeHistorySequence !== undefined &&
      this.selectedNodeHistorySequence !== sequence
    this.nodeSurfacesSequence = undefined
    if (leavesShownMoment) this.nodeHistoryLeftFor = sequence
    const slot = this.nodeSourceSlot
    // A slot that holds the placeholder or its loading text shows no earlier moment. The earlier stop's line and label go now; its bytes stay until the new moment's show replaces them, so a move asks the editor for the slot's text once (F174).
    if (slot?.stop) {
      this.nodeSourceSlot = { ...slot, stop: undefined }
      this.nodeReplayMoments.decorateNodeSourceSlot()
      this.nodeReplayMoments.startNodeLeaveSettle()
    }
    if (leavesShownMoment) this.publish()
  }

  /**
   * Answers the slot's rows at the commit of a moment whose slot shows its bytes: an earlier failure to open the slot or to close its predecessor is retired, and a tab the editor kept open is told (F185, F191); called by {@link commitNodeMoment} and {@link returnToCommittedNodeMoment}.
   * @example this.settleNodeSourceSlotRow()
   */
  private settleNodeSourceSlotRow(): void {
    const failure = this.nodeSourceSlotCloseFailure
    this.nodeSourceSlotCloseFailure = undefined
    if (failure)
      this.nodeReplayMoments.reportNodeSourceSlotCloseFailure(
        failure.studyId,
        failure.cause,
      )
    else this.errors.delete('history-source')
  }

  /**
   * Puts the recorded-source slot's document back to its loading text with no stopped line or label, so bytes of a show that failed or came late never stand in it undecorated; called by {@link takeDebuggerOffMoment} when the slot could not show the moment (F170).
   * @example this.resetNodeSourceSlotText()
   */
  private resetNodeSourceSlotText(): void {
    const slot = this.nodeSourceSlot
    if (!slot) return
    this.nodeSourceSlot = {
      ...slot,
      text: NODE_RECORDED_SOURCE_TEXT.loading,
      stop: undefined,
    }
    this.nodeSourceSlotHeld = undefined
    this.nodeReplayMoments.decorateNodeSourceSlot()
    this.sourceChanges.fire(slot.uri)
  }

  /**
   * Shows a test replay's moment in its one recorded-source slot (DS5, EN8 step 2): a verified stop's sealed source, otherwise the 4A placeholder, in a Codebook-owned document named after the stop's file, opened in the source group without taking focus and confirmed in its document before the debugger points at it; called by {@link selectNodeHistoryEvent}.
   * A stop in another file renames the slot and closes the tab Codebook opened before, so a replay never leaves a tab per stop.
   * One deadline, {@link NODE_HISTORY_SLOT_DEADLINE_MS}, bounds the whole show (the document's open, its show and the wait for its bytes) and the close of the earlier tab. The moment is failed only when the deadline passes before the slot shows its bytes; an earlier tab that stays open commits the moment with its own warning (F185, F198). A show that completes after its deadline and is no longer current is closed, not shown.
   * @param history - The selected test replay.
   * @param verifiedStop - The stop whose source verifies, or `undefined` for an output, the result or an unverified stop.
   * @param request - The selection's request token.
   * @returns
   * - The slot's URI once its bytes show
   * - `'failed'` when the slot could not open or did not show its bytes within {@link NODE_HISTORY_SLOT_DEADLINE_MS}, which {@link NodeReplayMoments.reportNodeSourceSlotFailure} told
   * - `undefined` when a newer selection took over meanwhile
   * @example await this.showNodeSourceSlot(history, stop, request) // => Uri codebook-source://…/node-history-slot/<studyId>/<folder hash>/Captured-scheduler.ts
   */
  private async showNodeSourceSlot(
    history: NodeTestHistoryIndex,
    verifiedStop: NodeTestHistoryStop | undefined,
    request: number,
  ): Promise<vscode.Uri | 'failed' | undefined> {
    const deadline = startSlotDeadline(
      NODE_HISTORY_SLOT_DEADLINE_MS,
      'the recorded source of this moment',
      this.slotTimers,
    )
    try {
      const uri = await this.openNodeSourceSlotWithinDeadline(
        history,
        verifiedStop,
        request,
        deadline,
      )
      if (uri === 'failed' || uri === undefined) return uri
      this.nodeSourceSlotShownRequest = request
      this.nodeSourceSlotHeld = this.nodeSourceSlot && {
        address: uri.toString(),
        text: this.nodeSourceSlot.text,
      }
      // A tab that stays open does not fail the slot that shows its bytes: it is told apart, and the moment commits (F185).
      const closeFailure =
        await this.nodeReplayMoments.closeEarlierNodeSourceSlots(uri, deadline)
      if (request !== this.selectedNodeHistoryRequest) return undefined
      // The row of an earlier failure is answered by the commit ({@link settleNodeSourceSlotRow}), so no Study message shows the moment half committed (F191).
      this.nodeSourceSlotCloseFailure = closeFailure && {
        studyId: history.header.studyId,
        cause: closeFailure.cause,
      }
      return uri
    } finally {
      deadline.cancel()
    }
  }

  /**
   * Opens the recorded-source slot's document for a moment and waits for its bytes under the show's deadline; called by {@link showNodeSourceSlot}.
   * Everything that can throw is inside the try, the address included, so a missing library is told like any other failure to open the slot (F199). A show that passed its deadline is still running in the editor: it is closed when it ends, if no one shows it by then ({@link NodeReplayMoments.settleLateSlotShow}).
   * @param history - The selected test replay.
   * @param verifiedStop - The stop whose source verifies, or `undefined`.
   * @param request - The selection's request token.
   * @param deadline - The show's deadline.
   * @returns The slot's URI once its bytes show; `'failed'` after the failure was told; `undefined` when a newer selection took over.
   * @example await this.openNodeSourceSlotWithinDeadline(history, stop, request, deadline) // => Uri
   */
  private async openNodeSourceSlotWithinDeadline(
    history: NodeTestHistoryIndex,
    verifiedStop: NodeTestHistoryStop | undefined,
    request: number,
    deadline: SlotDeadline,
  ): Promise<vscode.Uri | 'failed' | undefined> {
    const studyId = history.header.studyId
    const earlier = this.nodeSourceSlot
    const retirementsAtStart = this.nodeSourceSlotRetirements
    let uri: vscode.Uri | undefined
    let shown: Promise<'shown' | 'overtaken'> | undefined
    // A slot that is slow past the transition bound is asked once more for its bytes, in case the editor missed the change that announced them.
    const stopNudge = this.slotTimers.set(() => {
      if (uri) this.sourceChanges.fire(uri)
    }, NODE_HISTORY_TRANSITION_BOUND_MS)
    try {
      // Outside a stop the slot keeps the name it has, or takes the file of the replay's first verified stop.
      uri = verifiedStop
        ? this.nodeSourceSlotUri(studyId, verifiedStop.source.path)
        : earlier?.studyId === studyId
          ? earlier.uri
          : this.nodeSourceSlotUri(studyId, nodeSourceSlotName(history))
      const text =
        verifiedStop?.debuggerSnapshot.frames[0]?.source?.text ??
        this.recordedSourcePlaceholder()
      // A slot whose open tab already shows these bytes is left as it is: no provider event, no open, no show (Play over outputs and the result, F174).
      if (this.nodeReplayMoments.nodeSourceSlotShows(uri, text)) {
        this.nodeSourceSlot = { studyId, uri, text }
        return request === this.selectedNodeHistoryRequest ? uri : undefined
      }
      // The stopped line and label wait for the commit ({@link selectNodeHistoryEvent}), so no editor event draws them before the debugger shows the stop.
      // The document serves the new text from here on, so the old held bytes no longer describe it: a quick reselect of them must show again, not reuse the slot (F551).
      this.nodeSourceSlotHeld = undefined
      this.nodeSourceSlot = { studyId, uri, text }
      this.nodeReplayMoments.announceNodeSourceSlotText(uri, verifiedStop)
      shown = this.nodeReplayMoments.openNodeSourceSlot(
        uri,
        earlier?.uri,
        text,
        request,
        deadline,
      )
      // Only the selection that is still current closes the slots it replaced: an overtaken one would close a tab before the newer selection chose its column (F189).
      if ((await deadline.within(shown)) === 'overtaken') {
        this.nodeReplayMoments.settleLateSlotShow(
          shown,
          uri,
          request,
          retirementsAtStart,
        )
        return undefined
      }
      return request === this.selectedNodeHistoryRequest ? uri : undefined
    } catch (error) {
      if (shown && uri && deadline.expired())
        this.nodeReplayMoments.settleLateSlotShow(
          shown,
          uri,
          request,
          retirementsAtStart,
        )
      if (request !== this.selectedNodeHistoryRequest) return undefined
      this.nodeReplayMoments.reportNodeSourceSlotFailure(
        studyId,
        verifiedStop,
        error,
      )
      return 'failed'
    } finally {
      stopNudge()
    }
  }

  /** Forwards to {@link NodeReplayMoments.nodeSourceSlotUri}, where this member's body stands; the tests read, call or replace it here. */
  private nodeSourceSlotUri(
    ...args: Parameters<NodeReplayMoments['nodeSourceSlotUri']>
  ): ReturnType<NodeReplayMoments['nodeSourceSlotUri']> {
    return this.nodeReplayMoments.nodeSourceSlotUri(...args)
  }

  /**
   * Closes the captured-source tabs of the browser replay a test replay took the surfaces from, once, when the test replay's slot first shows (F459, F466, F474); called by {@link NodeReplayMoments.closeEarlierNodeSourceSlots}.
   * Only the tabs that were open when the browser replay was left go ({@link retiredBrowserReplayTabs}), unpinned and unchanged. A captured-source tab of another study, a learner's file, and any captured-source tab the learner opens after leaving the replay (also one of the same study, also at a recorded address) are never in the record. The record is forgotten once the editor closed its tabs, so later moves close nothing more; when the editor keeps a tab, the record stays for the next slot show (F484).
   * @throws When the editor keeps a tab it was asked to close.
   * @example await this.closeRetiredBrowserReplaySourceTabs()
   */
  private async closeRetiredBrowserReplaySourceTabs(): Promise<void> {
    const retired = this.retiredBrowserReplayTabs
    if (!retired) return
    // A tab object the editor replaced is no longer live; its address stands for it, unless the learner closed that tab (its entry is gone then).
    const replacedAddresses = replacedTabAddresses(
      retired,
      new Set(vscode.window.tabGroups.all.flatMap((group) => group.tabs)),
    )
    await this.closeCapturedSourceTabs(
      (uri, tab) =>
        !isNodeSourceSlotPath(uri.path) &&
        (retired.has(tab) || replacedAddresses.has(uri.toString())),
    )
    // Only a close the editor accepted ends its entries; a refused one throws above and the record stays for the next slot show (F484). The tabs' own close events may have shortened it, and a leave while the close was held may have made a new record, whose other tabs stay (F493).
    this.dropClosedRetiredBrowserReplayEntries(retired, replacedAddresses)
  }

  /**
   * Removes from the current record the entries of the record a finished close was for, so a record a later leave made while that close was held keeps its other tabs (F493); called by {@link closeRetiredBrowserReplaySourceTabs}.
   * @param closedRecord - The record the close was made from.
   * @param replacedAddresses - The addresses of its entries whose tab objects the editor had replaced, which the close picked by address.
   * @example this.dropClosedRetiredBrowserReplayEntries(retired, new Set())
   */
  private dropClosedRetiredBrowserReplayEntries(
    closedRecord: ReadonlyMap<vscode.Tab, string>,
    replacedAddresses: ReadonlySet<string>,
  ): void {
    const current = this.retiredBrowserReplayTabs
    if (!current) return
    const live = new Set(
      vscode.window.tabGroups.all.flatMap((group) => group.tabs),
    )
    // The address exclusions stand for the closed record's replaced tab objects only; a record a later leave made holds other tabs (F498).
    const currentIsClosedRecord = [...current.keys()].every((tab) =>
      closedRecord.has(tab),
    )
    const rest = new Map(
      [...current].filter(
        ([tab, address]) =>
          !closedRecord.has(tab) &&
          !(
            currentIsClosedRecord &&
            replacedAddresses.has(address) &&
            !live.has(tab)
          ),
      ),
    )
    this.retiredBrowserReplayTabs = rest.size ? rest : undefined
  }

  /**
   * Lists the captured-source tabs a browser replay has open now: the tab of its source view and the tabs named after its study, not the test replay's slot tabs; called by {@link leavePlayback}.
   * @param studyId - The study the browser replay shows.
   * @param viewUri - The address of the replay's source view.
   * @returns The tab objects themselves, so a tab opened later, even at the same address, is not among them (F485).
   * @example this.browserReplaySourceTabs('study-1', undefined) // Set { Tab }
   */
  private browserReplaySourceTabs(
    studyId: StudyId | undefined,
    viewUri: string | undefined,
  ): ReadonlyMap<vscode.Tab, string> {
    return new Map(
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .flatMap((tab) => {
          if (
            !this.ownsCapturedSourceTab(tab) ||
            !(tab.input instanceof vscode.TabInputText)
          )
            return []
          const uri = tab.input.uri
          const isReplayTab =
            uri.toString() === viewUri ||
            (studyId !== undefined &&
              uri.path.split('/').filter(Boolean)[0] === studyId)
          return !isNodeSourceSlotPath(uri.path) && isReplayTab
            ? [[tab, uri.toString()] as const]
            : []
        }),
    )
  }

  /**
   * Closes the unpinned, unchanged captured-source tabs of this workspace that a predicate picks, and registers the close by each tab's address until the editor answers, so a show of that address waits for it ({@link NodeReplayMoments.openNodeSourceSlot}); the one closing path of {@link NodeReplayMoments.closeNodeSourceSlotTabs} and {@link closeRetiredBrowserReplaySourceTabs}.
   * @param picks - Tells whether a captured-source tab of this workspace, by its URI and the tab itself, is to close.
   * @throws When the editor keeps a tab it was asked to close.
   * @example await this.closeCapturedSourceTabs((uri) => isNodeSourceSlotPath(uri.path))
   */
  private async closeCapturedSourceTabs(
    picks: (uri: vscode.Uri, tab: vscode.Tab) => boolean,
  ): Promise<void> {
    const closing = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .flatMap((tab) =>
        !tab.isDirty &&
        !tab.isPinned &&
        this.ownsCapturedSourceTab(tab) &&
        tab.input instanceof vscode.TabInputText &&
        picks(tab.input.uri, tab)
          ? [{ tab, address: tab.input.uri.toString() }]
          : [],
      )
    if (!closing.length) return
    const answer = Promise.resolve(
      vscode.window.tabGroups.close(
        closing.map(({ tab }) => tab),
        true,
      ),
    )
    for (const { address } of closing)
      this.nodeSourceSlotCloses.set(address, answer)
    try {
      if (!(await answer))
        throw new Error('The editor kept an earlier recorded source tab.')
    } finally {
      for (const { address } of closing)
        if (this.nodeSourceSlotCloses.get(address) === answer)
          this.nodeSourceSlotCloses.delete(address)
    }
  }

  /** Persists navigation independently; failures do not erase prior learner decisions. @example await this.saveSelection() */
  private async saveSelection(): Promise<void> {
    try {
      await this.library!.select(this.selection)
    } catch (error) {
      this.report('progress', error)
    }
  }

  /**
   * Writes the selection of the study whose recording was just shown to the ledger, so the Study workspace opens on that study after a restart; the playback controller's `changed` callback calls it once per opened recording, at the first shown position of its load.
   *
   * A load that failed or was superseded never reaches a shown position, so it writes nothing and the ledger keeps the earlier selection.
   * Seeks, Play and Pause of the open recording are not loads and write nothing. The selection's tab is written as the reader holds it.
   *
   * @param studyId - The study of the shown recording, as the playback state names it.
   * @returns Nothing; the write is kept in {@link shownRecordingSelectionSaved}, which the position save of the same shown position waits for, and a storage failure becomes the pane's `progress` line through {@link saveSelection}.
   * @example this.saveShownRecordingSelection(this.playback?.state().studyId)
   */
  private saveShownRecordingSelection(studyId: StudyId | undefined): void {
    // A selection that already names another study, or a study on its way to the Trash, is not written.
    if (
      !studyId ||
      this.selection.studyId !== studyId ||
      this.isStudyLeavingLibrary(studyId)
    )
      return
    this.shownRecordingSelectionSaved = this.saveSelection()
  }

  /**
   * Says whether a study is moving to the Trash or was moved there by this window, so a queued write about it is dropped; the playback controller's position save and {@link saveShownRecordingSelection} ask it.
   * @param studyId - The study the queued write names.
   * @returns `true` while a confirmed removal moves its files or after {@link SavedStudyRemoval.isRemovedStudy} reports it removed, otherwise `false`.
   * @example if (this.isStudyLeavingLibrary(bundle.studyId)) return
   */
  private isStudyLeavingLibrary(studyId: StudyId): boolean {
    return (
      this.savedStudyRemoval.isRemovedStudy(studyId) ||
      this.movingStudyId() === studyId
    )
  }

  /** Retires only a replay-loading mode warning once the controller confirms its first position; playback changes call it. @example this.clearReadyReplayWarning() */
  private clearReadyReplayWarning(): void {
    const state = this.playback?.state(),
      warning = this.errors.get('presentation')
    if (
      state?.readiness !== 'ready' ||
      state.cleared ||
      !this.playback?.bundle()
    )
      return
    if (warning?.includes(FIRST_REPLAY_POSITION_WARNING))
      this.errors.delete('presentation')
    if (this.presentationReason?.includes(FIRST_REPLAY_POSITION_WARNING)) {
      this.presentationReason = undefined
      this.requestedPresentation = undefined
    }
  }

  /**
   * Keeps storage, control and renderer failures distinct in the learner-facing status: one line per kind, published at once; every failure path of the reader calls it.
   * @param kind - The line the failure replaces; {@link READER_ERROR_KINDS} says whether Retry storage / refresh or the learner's next choice answers it.
   * @param error - The failure, shown as its string form; a refused test replay control's line ('node-history-control') is stored with the private roots replaced ({@link withoutPrivateRoots}).
   * @example this.report('archive', error)
   */
  private report(kind: ReaderErrorKind, error: unknown): void {
    if (CHOICE_RETIRED_ERROR_KINDS.has(kind)) this.controlRefusals++
    // A refused test replay control's line is stored with the private roots replaced, so no later publish shows them (Cycle 0052 tasks 21 and 48).
    this.errors.set(
      kind,
      kind === 'node-history-control'
        ? this.withoutPrivateRoots(String(error))
        : String(error),
    )
    if (kind === 'presentation') this.clearReadyReplayWarning()
    this.publish()
  }
}

/** One profile's Save in {@link StudyWorkspace}'s Save table: the class that saves the run and the status item it draws for it. */
type ProfileSaveEntry = {
  owner: {
    save(record: StudyRecord): Promise<void>
    invalidate(studyId: StudyId): void
  }
  /** The item of the profile's current run; `undefined` while the run is not yet created. */
  item(
    record: StudyRecord,
  ): { text: string; tooltip: string; command?: vscode.Command } | undefined
}
