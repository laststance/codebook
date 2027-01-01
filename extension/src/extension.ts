import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import * as vscode from 'vscode'

import {
  antigravityRemovalMessage,
  ensureAntigravityWikiSkill,
  refreshAntigravity,
  removeAntigravitySetup,
  setUpAntigravity,
  type AntigravitySetupInput,
  type AntigravitySetupResult,
} from './antigravitySetup'
import {
  ANTIGRAVITY_EARLIER_SETUP_PENDING_SENTENCE,
  ANTIGRAVITY_NOTICE_OUTDATED_SENTENCE,
  ANTIGRAVITY_REMOVAL_CLEAR_PENDING_SENTENCE,
  ANTIGRAVITY_SAVED_SETUP_NOT_CLEARED_SENTENCE,
  ANTIGRAVITY_SERVER_RESTARTED_SENTENCE,
  ANTIGRAVITY_SETUP_FOLDER_CHANGED_SENTENCE,
  ANTIGRAVITY_SETUP_REMOVED_AT_LOAD_LINE,
  ANTIGRAVITY_SETUP_SAVE_PENDING_SENTENCE,
  ANTIGRAVITY_SETUP_STOPPED_SENTENCE,
  antigravityLateEndLine,
  antigravitySetupRemovedSentence,
} from './antigravityWindowSentences'
import {
  ensureClaudeWikiSkill,
  refreshClaudeCode,
  removeClaudeCodeSetup,
  claudeRemovalMessage,
  setUpClaudeCode,
  type ClaudeCodeSetupInput,
} from './claudeCodeSetup'
import {
  codexRemovalMessage,
  ensureCodexWikiSkill,
  refreshCodex,
  removeCodexSetup,
  setUpCodex,
  type CodexSetupInput,
} from './codexSetup'
import {
  AGENT_STORAGE_DIRECTORY,
  API_VERSION,
  CANCEL_WIKI_RUN_COMMAND,
  CHANGE_WIKI_LOCATION_ACTION,
  CLAUDE_CODE_EXTENSION_ID,
  CODEX_COPY_STEP,
  CODEX_EXTENSION_ID,
  CODEX_PASTED_FILE_MIN_CHARS,
  CONNECTION_DESCRIPTOR_SUFFIX,
  EXTENSION_VERSION,
  GENERATE_ANYWAY_ACTION,
  GENERATE_CONFIRM_ACTION,
  GENERATE_DEEP_WIKI_COMMAND,
  GENERATE_WIKI_ACTION,
  LLM_WIKI_POLL_MS,
  LLM_WIKI_REFRESH_DEBOUNCE_MS,
  LLM_WIKI_VIEW_WINDOW_ID,
  OPEN_DEEP_WIKI_COMMAND,
  OPEN_WIKI_IN_BROWSER_ACTION,
  PRIVATE_FILE_MODE,
  SHOW_WIKI_OUTPUT_COMMAND,
  UPDATE_DEEP_WIKI_COMMAND,
  UPDATE_WIKI_ACTION,
  WIKI_ANTIGRAVITY_PANEL_BUSY_SENTENCE,
  WIKI_ANTIGRAVITY_SKILL_REMOVAL_STEP_RUNNING_SENTENCE,
  WIKI_ANTIGRAVITY_WATCH_TOOLTIP,
  WIKI_CHAT_OPEN_TIMEOUT_MS,
  WIKI_CHAT_SESSION_START_TIMEOUT_MS,
  WIKI_CHAT_WATCH_CANCEL_COMMAND,
  WIKI_CLAUDE_PANEL_BUSY_SENTENCE,
  WIKI_CLAUDE_PANEL_STALLED_SENTENCE,
  WIKI_CLAUDE_WATCH_TOOLTIP,
  WIKI_CODEX_PANEL_BUSY_SENTENCE,
  WIKI_CODEX_PANEL_STALLED_SENTENCE,
  WIKI_CODEX_WATCH_TOOLTIP,
  WIKI_CURSOR_TERMINATION_GRACE_MS,
  WIKI_DEVIN_PANEL_BUSY_SENTENCE,
  WIKI_DEVIN_PANEL_STALLED_SENTENCE,
  WIKI_DEVIN_SKILL_REMOVAL_STEP_RUNNING_SENTENCE,
  WIKI_DEVIN_WATCH_TOOLTIP,
  WIKI_ENTRY_FILE,
  WIKI_MANIFEST_FILE,
  WIKI_NO_RUN_SENTENCE,
  WIKI_OUTSIDE_OUTPUT_APPROVALS_NOTE,
  WIKI_QUESTION_CHAT_UNDECIDED_SENTENCE,
  WIKI_RUN_SILENCE_LIMIT_MS,
  WIKI_RUN_STARTING_SENTENCE,
  WIKI_SKILL_REMOVAL_STEP_RUNNING_SENTENCE,
  WIKI_SKILL_STEP_BOUND_REASON,
  WIKI_SKILL_STEP_REMOVAL_END,
  WIKI_SKILL_STEP_STOPPED_REASON,
  WIKI_SKILL_STEP_TIMEOUT_MS,
  WIKI_UPDATE_LAST_RUN_STATE_KEY,
  WIKI_UPDATE_MARKER_CHANGE_RETRIES,
  WIKI_UPDATE_MARKER_CHANGE_RETRY_DELAY_MS,
  WIKI_UPDATE_MARKER_CLAIM_RETRY_DELAY_MS,
  WIKI_UPDATE_UNREADABLE_MANIFEST_GRACE_MS,
  WIKI_UPDATE_WATCH_POLL_MS,
  WIKI_UPDATE_WINDOW_CLOSING_ABORT_REASON,
  OPEN_AWAITED_REPLAY_COMMAND,
  OPEN_LEARNING_REPLAY_COMMAND,
  REVIEW_SAVED_SESSION_OPERATIONS_COMMAND,
  SAVE_LEARNING_REPLAY_COMMAND,
  SHOW_LEARNING_SUMMARY_COMMAND,
  NODE_SERVER_SHUTDOWN_GRACE_MS,
  DEVIN_MARK_READ_RETRY_BUDGET_MS,
  DEVIN_MARK_READ_RETRY_DELAY_MS,
  DEVIN_LATE_MARK_RUN_CHECK_MS,
  DEVIN_LATE_MARK_UNANSWERED_READS_MAX,
  DEVIN_SETUP_FINAL_CHECK_MS,
  DEVIN_SETUP_ROLLBACK_BUDGET_MS,
  DEVIN_REFRESH_LOCK_ACQUIRE_BUDGET_MS,
  DEVIN_REFRESH_LOCK_WAIT_ATTEMPTS,
  DEVIN_REFRESH_UNDER_LOCK_BUDGET_MS,
  DEVIN_SETUP_LOCK_RETRY_DELAY_MS,
  DEVIN_REMOVAL_ACTION,
  DEVIN_REMOVAL_QUESTION,
  DEVIN_SETUP_REMOVED_LINE,
  RELOAD_WINDOW_ACTION,
  RELOAD_WINDOW_COMMAND,
} from './constants'
import {
  checkInstalledSkill,
  deployCursorSkill,
  deployDevinSkill,
  hasInstalledAntigravitySkill,
  hasInstalledClaudeSkill,
  hasInstalledCodexSkill,
  hasInstalledDevinSkill,
  removeManagedCursorSkill,
  removeManagedDevinSkill,
  verifyManagedCursorSkill,
  verifyManagedDevinSkill,
  verifiedManagedSkillWikiDocumentPaths,
  type SkillDeploymentOptions,
} from './cursorSkillDeployment'
import {
  readDeepWikiManifest,
  startDeepWikiReader,
  type DeepWikiReader,
} from './deepWikiReader'
import {
  refreshManagedDevinMcpEntry,
  removeManagedDevinMcpEntry,
  writeManagedDevinMcpEntry,
  type DevinMcpEntry,
} from './devinMcpConfig'
import {
  DEVIN_ENTRY_MISSING_LINE,
  DEVIN_LATE_MARK_SENTENCE,
  DEVIN_LATE_MARK_SETUP_GONE_SENTENCE,
  DEVIN_REFRESH_NODE_FAILURE_LINE,
  DEVIN_SERVER_RESTARTED_SENTENCE,
  DEVIN_SETUP_LOCK_RELEASE_STALLED_LINE,
  DEVIN_SETUP_NODE_FAILURE_SENTENCE,
  DEVIN_SETUP_NOT_RESTORED_LINE,
  DEVIN_SETUP_ROLLBACK_INCOMPLETE_SENTENCE,
  DEVIN_SETUP_FOLDER_CHANGED_SENTENCE,
  DEVIN_OWED_TAKE_BACK_LINE,
  DEVIN_REFRESH_TAKE_BACK_UNFINISHED_LINE,
  DEVIN_REFRESH_REWRITE_UNFINISHED_SENTENCE,
  DEVIN_SETUP_SERVER_CHANGED_SENTENCE,
  DEVIN_SETUP_STORAGE_DIRECTORY,
  DEVIN_SETUP_TAKE_BACK_UNCONFIRMED_SENTENCE,
  DEVIN_TAKE_BACK_RELOAD_LEAVES_ENTRY_LINE,
  DEVIN_TAKE_BACK_UNCONFIRMED_SENTENCE,
  REMOVE_DEVIN_SETUP_COMMAND,
  devinBackgroundWorkEndedLine,
  devinBackgroundWorkSentence,
  devinLateFailureLine,
  devinOwedTakeBackUnreadLine,
  devinStorageWaitSentence,
  type DevinBackgroundWorkKind,
  type DevinStorageStep,
} from './devinWindowSentences'
import type { RunId, StudyId } from './domainTypes'
import { drawVariablesBeforeFirstStop } from './drawVariablesBeforeFirstStop'
import { createEnvironment, requireWorkspace } from './environment'
import { learningItemSchema } from './identitySchemas'
import {
  CLOSE_KEYBOARD_SHORTCUTS_COMMAND,
  closeKeyboardShortcuts,
  SHOW_KEYBOARD_SHORTCUTS_COMMAND,
  showKeyboardShortcuts,
} from './keyboardShortcutsCommand'
import { repositorySelectionSchema } from './learnerSchemas'
import { ownedBreakpointLedger } from './ownedBreakpointLedger'
import { RepositoryReader } from './repositoryReader'
import { repositoryActionSchema } from './repositoryView'
import type { SavedSessionManagerPort } from './runtimeSupport/savedSessionSetupTypes'
import {
  installSavedSessions,
  type InstalledSavedSessions,
} from './savedSessionCommands'
import { startServer } from './server'
import { StudyService } from './service'
import { StudyWorkspace, type UnsavedStudyArchive } from './studyWorkspace'
import { agentExitOf, type WikiAgentExit } from './utils/agentExitOf'
import {
  aiChatReadyMessage,
  devinEntryRefreshedMessage,
} from './utils/aiChatReadyMessage'
import { readAllowHomeSkillDirectorySymlinks } from './utils/allowHomeSkillDirectorySymlinksSetting'
import {
  answerDeepWikiQuestion,
  answerDeepWikiQuestionWithPrompt,
} from './utils/answerDeepWikiQuestion'
import { assertNoLinkOnWikiPath } from './utils/assertNoLinkOnWikiPath'
import { assertWikiPageThere } from './utils/assertWikiPageThere'
import { buildWikiGeneratePrompt } from './utils/buildWikiGeneratePrompt'
import { buildWikiUpdatePrompt } from './utils/buildWikiUpdatePrompt'
import { causeRootsFor } from './utils/causeRootsFor'
import {
  checkDevinBridgeReceipts,
  type DevinBridgeReceiptsAnswer,
} from './utils/checkDevinBridgeReceipts'
import { chooseWikiQuestionModel } from './utils/chooseWikiQuestionModel'
import {
  claimWikiUpdateMarker,
  type TakenOverWikiReservation,
} from './utils/claimWikiUpdateMarker'
import {
  classifyWikiUpdateEnd,
  type WikiUpdateEndFacts,
} from './utils/classifyWikiUpdateEnd'
import { claudeWikiChat } from './utils/claudeWikiChat'
import { codexWikiChat } from './utils/codexWikiChat'
import { continueAfterLateRead } from './utils/continueAfterLateRead'
import { createExclusiveEditorPanelGuard } from './utils/createExclusiveEditorPanelGuard'
import { createSavedSessionStore } from './utils/createSavedSessionStore'
import { createSideChatSetup } from './utils/createSideChatSetup'
import {
  createWikiChatChoice,
  WIKI_CHAT_HOSTS,
} from './utils/createWikiChatChoice'
import {
  currentStorageOwner,
  useEditorMachineId,
} from './utils/currentStorageOwner'
import {
  cursorCatalogCleanupNotice,
  REMOVE_MANAGED_CURSOR_SKILL_COMMAND,
} from './utils/cursorCatalogCleanupNotice'
import { cursorRemovalNotice } from './utils/cursorRemovalNotice'
import { deepWikiOpenFailureNotice } from './utils/deepWikiOpenFailureNotice'
import { describeBrokenWikiWatch } from './utils/describeBrokenWikiWatch'
import { describeExistingWiki } from './utils/describeExistingWiki'
import { describeJoinedWikiStart } from './utils/describeJoinedWikiStart'
import { describeMissingWiki } from './utils/describeMissingWiki'
import type { NodeServerOutputLine } from './utils/describeNodeServerOutputLine'
import { describeOtherWikiWindow } from './utils/describeOtherWikiWindow'
import {
  describeSecondWikiUpdateStart,
  type WikiUpdateProgressPlace,
} from './utils/describeSecondWikiUpdateStart'
import { describeWikiChatHandOver } from './utils/describeWikiChatHandOver'
import { describeWikiGenerateConfirmation } from './utils/describeWikiGenerateConfirmation'
import { describeWikiSkillStepEnd } from './utils/describeWikiSkillStepEnd'
import { detectWikiPublishConflicts } from './utils/detectWikiPublishConflicts'
import { devinInstallationReadRefusal } from './utils/devinInstallationReadRefusal'
import { devinRefusalAfterRollback } from './utils/devinRefusalAfterRollback'
import {
  devinEntryRemovalOf,
  devinRemovalNotice,
  devinRemovalPendingNotice,
  type DevinRemovalProgress,
} from './utils/devinRemovalNotice'
import { devinRollbackLeftoverLine } from './utils/devinRollbackLeftoverLine'
import { devinSetupRefusalSentence } from './utils/devinSetupRefusalSentence'
import { devinWindowRefusal } from './utils/devinWindowRefusal'
import { editorHost } from './utils/editorHost'
import { editorLinkReadings, isLinkOfProject } from './utils/editorLinkReadings'
import { effectiveDevinSetupOf } from './utils/effectiveDevinSetup'
import { endOfWikiChatStart } from './utils/endOfWikiChatStart'
import { failureOfWikiChatReplyEnd } from './utils/failureOfWikiChatReplyEnd'
import { findGeneratedWikiProblem } from './utils/findGeneratedWikiProblem'
import { findNearestExistingAncestor } from './utils/findNearestExistingAncestor'
import { findUnacknowledgedWikiLeftover } from './utils/findUnacknowledgedWikiLeftover'
import { findWikiUpdateStartBlock } from './utils/findWikiUpdateStartBlock'
import {
  folderChangeCleanupNotice,
  type FolderChangeCleanupFailure,
  type FolderChangeCleanupStep,
} from './utils/folderChangeCleanupNotice'
import { formatClockTime } from './utils/formatClockTime'
import {
  formatCodebookDiagnostic,
  type CodebookDiagnostic,
} from './utils/formatCodebookDiagnostic'
import { handWikiQuestionToCodex } from './utils/handWikiQuestionToCodex'
import {
  checkAntigravityWikiCommandsWithin,
  describeAntigravityWikiHandOver,
  handWikiRequestToAntigravity,
} from './utils/handWikiRequestToAntigravity'
import {
  describeClaudeWikiHandOver,
  handWikiRequestToClaude,
} from './utils/handWikiRequestToClaude'
import {
  codexPasteNotice,
  copyCodexRequestAgain,
  describeCodexWikiHandOver,
  handWikiRequestToCodex,
} from './utils/handWikiRequestToCodex'
import {
  checkDevinWikiCommandsWithin,
  describeDevinWikiHandOver,
  handWikiRequestToDevin,
} from './utils/handWikiRequestToDevin'
import { hasDevinEntryReceipt } from './utils/hasDevinEntryReceipt'
import { hasDevinSetupReceipts } from './utils/hasDevinSetupReceipts'
import { hasUnsavedEditsAt } from './utils/hasUnsavedEditsAt'
import { hasWikiPublishEndedWait } from './utils/hasWikiPublishEndedWait'
import { setIdleMark } from './utils/idleWindowMark'
import { inspectDeepWikiFreshness } from './utils/inspectDeepWikiFreshness'
import type { WikiLeftover } from './utils/isAcknowledgedWikiLeftover'
import { isNoReplayShownRefusal } from './utils/isNoReplayShownRefusal'
import { joinInFlight } from './utils/joinInFlight'
import { keepIdleMark } from './utils/keepIdleMark'
import { lastWikiRunWriteMs } from './utils/lastWikiRunWriteMs'
import { listWikiCandidates } from './utils/listWikiCandidates'
import { createLlmWikiView } from './utils/llmWikiView'
import {
  assertAgentFolderStands,
  makePrivateAgentFolder,
} from './utils/makePrivateAgentFolder'
import { manifestOfProjectWiki } from './utils/manifestOfProjectWiki'
import { mayWikiChatStillPublish } from './utils/mayWikiChatStillPublish'
import { missingNodeSentence } from './utils/missingNodeSentence'
import { nodeFailureSentenceOf } from './utils/nodeFailureSentenceOf'
import { noticeWithSetupStep } from './utils/noticeWithSetupStep'
import { offerAntigravityEntry } from './utils/offerAntigravityEntry'
import { openMcpConfigDocument } from './utils/openMcpConfigDocument'
import {
  clearOwedDevinTakeBack,
  readOwedDevinTakeBack,
  recordOwedDevinTakeBack,
  type OwedDevinTakeBack,
} from './utils/owedDevinTakeBack'
import type { PanelWikiChat, PanelWikiHost } from './utils/panelWikiChat'
import { pasteKeysOf } from './utils/pasteKeysOf'
import { prefillAntigravityWikiQuestion } from './utils/prefillAntigravityWikiQuestion'
import { prefillClaudeWikiQuestion } from './utils/prefillClaudeWikiQuestion'
import { prefillDevinWikiQuestion } from './utils/prefillDevinWikiQuestion'
import { readAntigravityEntryToCopy } from './utils/readAntigravityEntryToCopy'
import { readDevinInstallationId } from './utils/readDevinInstallationId'
import { readDevinInstallationIdWithin } from './utils/readDevinInstallationIdWithin'
import { readLiveWikiUpdateMarker } from './utils/readLiveWikiUpdateMarker'
import { readLlmWikiViewFacts } from './utils/readLlmWikiViewFacts'
import {
  readOpenWikiDraft,
  type OpenWikiDraft,
} from './utils/readOpenWikiDraft'
import { readStandingDevinInstallationId } from './utils/readStandingDevinInstallationId'
import { readWikiFileToOpen } from './utils/readWikiFileToOpen'
import { readWikiPublicationIdentity } from './utils/readWikiPublicationIdentity'
import { readWikiPublishToken } from './utils/readWikiPublishToken'
import { readWikiWatchStamp } from './utils/readWikiWatchStamp'
import { reapNodeServerOrphans } from './utils/reapNodeServerOrphans'
import {
  captureOwnedCursorMcpCatalogGeneration,
  refreshCursorMcpCatalog,
  removeOwnedCursorMcpCatalog,
} from './utils/refreshCursorMcpCatalog'
import { registerLearningLibrary } from './utils/registerLearningLibrary'
import { registerLlmWikiCommands } from './utils/registerLlmWikiCommands'
import { registerPlainCommand } from './utils/registerPlainCommand'
import { requestCursorWikiText } from './utils/requestCursorWikiText'
import { resolveDeepWikiDirectory } from './utils/resolveDeepWikiDirectory'
import { resolveDeepWikiSource } from './utils/resolveDeepWikiSource'
import { resolveExternalNodeExecutable } from './utils/resolveExternalNodeExecutable'
import {
  retryWhileStorageLockHeld,
  type StorageLockWait,
} from './utils/retryWhileStorageLockHeld'
import { runCursorWikiUpdate } from './utils/runCursorWikiUpdate'
import {
  runStepsWithinBudget,
  type BudgetedStep,
} from './utils/runStepsWithinBudget'
import { runUnderAbortSignal } from './utils/runUnderAbortSignal'
import { runUntilLapse } from './utils/runUntilLapse'
import { sanitizeCause } from './utils/sanitizeCause'
import {
  wikiLastRunSchema,
  type WikiLastRun,
} from './utils/selectActiveWikiCandidate'
import { setDescriptorDevinChat } from './utils/setDescriptorDevinChat'
import { setEditorHostContext } from './utils/setEditorHostContext'
import { settledWithin } from './utils/settledWithin'
import { shouldRegisterMcpProvider } from './utils/shouldRegisterMcpProvider'
import { showPlainNotice, type NoticeSeverity } from './utils/showPlainNotice'
import { showWikiChatWatchStatus } from './utils/showWikiChatWatchStatus'
import {
  CLAUDE_SETUP_WORDS,
  CODEX_SETUP_WORDS,
} from './utils/sideChatSetupWords'
import { skillCommandOf } from './utils/skillCommandOf'
import { skillHostLabel, type SkillHost } from './utils/skillHost'
import { sleepUntilAborted } from './utils/sleepUntilAborted'
import { SET_UP_AI_CHAT_COMMAND } from './utils/startOverBy'
import {
  startWikiChatUpdate,
  type WikiChatStart,
} from './utils/startWikiChatUpdate'
import {
  startWikiGenerate,
  type ClaimedWikiRunMarker,
  type WikiRunInTheWay,
} from './utils/startWikiRun'
import { thrownMessage } from './utils/thrownMessage'
import { trackChatExtension } from './utils/trackChatExtension'
import { unreadWikiUpdateEnd } from './utils/unreadWikiUpdateEnd'
import { vscodeBridgeLaunch } from './utils/vscodeBridgeLaunch'
import { waitForWikiPublish } from './utils/waitForWikiPublish'
import { waitWithin } from './utils/waitWithin'
import { watchWikiUpdateSigns } from './utils/watchWikiUpdateSigns'
import { wikiChatQuestion } from './utils/wikiChatQuestion'
import { wikiDraftChatOf } from './utils/wikiDraftChatOf'
import { wikiDraftRestLeftMs } from './utils/wikiDraftRestLeftMs'
import { wikiEditorSchemeOf } from './utils/wikiEditorSchemeOf'
import { earlierQuestionsOf } from './utils/wikiFollowUp'
import { wikiGenerateNotice } from './utils/wikiGenerateNotice'
import { wikiHostOf } from './utils/wikiHostOf'
import { wikiManifestIdentity } from './utils/wikiManifestIdentity'
import { wikiMarkerHostFields } from './utils/wikiMarkerHostFields'
import { wikiOutputLabel } from './utils/wikiOutputLabel'
import { wikiRunRecord } from './utils/wikiRunRecord'
import { wikiSkillStepEndOf } from './utils/wikiSkillStepEndOf'
import { OPEN_WIKI_ACTION, wikiUpdateNotice } from './utils/wikiUpdateNotice'
import {
  WikiUpdateRun,
  type WikiRunKind,
  type WikiUpdateEnd,
  type WikiUpdateHost,
  type WikiUpdateOutput,
} from './utils/wikiUpdateRun'
import { WikiUpdateTimeoutError } from './utils/wikiUpdateTimeoutError'
import { wikiWelcomeHostOf } from './utils/wikiWelcomeHostOf'
import { withAbortCancellation } from './utils/withAbortCancellation'
import { withDevinSetupLock } from './utils/withDevinSetupLock'
import { createWikiConversations } from './wikiConversation'

let stopExtension: (() => Promise<void>) | undefined

/** How long one taking of the Devin Desktop setup lock may wait: the attempts and pause while another window holds it, and the bound of the whole taking ({@link withDevinSetupLock}). */
type DevinSetupLockBound = { wait: StorageLockWait; acquireBudgetMs: number }

/** How long a Devin Desktop window's activation refresh waits for the setup lock: about two to four seconds while another window holds it and at most {@link DEVIN_REFRESH_LOCK_ACQUIRE_BUDGET_MS} in all, not a setup's ten, because the window's server starts only after the refresh and the bridge Devin Local started at the window load waits 15 seconds for it; a lock still held then is a refusal like any other, and the server still starts. */
const DEVIN_REFRESH_LOCK_BOUND: DevinSetupLockBound = {
  wait: {
    attempts: DEVIN_REFRESH_LOCK_WAIT_ATTEMPTS,
    delayMs: DEVIN_SETUP_LOCK_RETRY_DELAY_MS,
  },
  acquireBudgetMs: DEVIN_REFRESH_LOCK_ACQUIRE_BUDGET_MS,
}

/** One change of this window's own Wiki update marker (its removal, or its turn into a stopped watch's reservation): the change, the timer of its next attempt while it waits, and the attempt while it runs. */
/** The fields of a Devin Desktop window's connection descriptor that carry its AI chat mark; empty when the window is unmarked. */
type DevinChatFields = {
  devinChat?: true
  devinSetupInstallation?: string
}
/** Cursor's MCP registration API on `vscode.cursor.mcp`, which only Cursor provides; the window's Cursor registration steps take it once Cursor was checked to expose it. */
type CursorMcpApi = NonNullable<NonNullable<typeof vscode.cursor>['mcp']>
type WikiMarkerChangeEntry = {
  change: () => Promise<boolean>
  timer?: NodeJS.Timeout
  running?: Promise<boolean>
}

/** Registers explicit trusted commands without reading auto-run instructions from repository files. @example VS Code calls activate(context) */
export function activate(
  context: Pick<vscode.ExtensionContext, 'extensionPath' | 'subscriptions'> & {
    globalStorageUri: Pick<vscode.Uri, 'fsPath'>
    storageUri?: Pick<vscode.Uri, 'fsPath'>
    workspaceState: Pick<vscode.Memento, 'get' | 'update'>
    /** The editor state that keeps the last sign-in paths per repository for the saved-session setup; without it the store forgets them. */
    globalState?: Pick<vscode.Memento, 'get' | 'update'>
    /** The saved-session store of this window ({@link SavedSessionManagerPort}); the product leaves it unset and {@link activate} builds the real {@link SavedSessionStore}, a test passes a fake. */
    savedSessionStore?: SavedSessionManagerPort
  },
) {
  // One store per window: the commands, the status item, `codebook_status` and (later) the runs all share it.
  const savedSessionStore = createSavedSessionStore(context, vscode.env)
  // Before anything takes a storage lock: locks and the connection descriptor name this machine by the editor's id.
  useEditorMachineId(vscode.env?.machineId, vscode.env?.remoteName)
  // The read of this process's start (a spawned query on macOS and Windows) begins now and is kept, so the first storage lock does not wait for it.
  void currentStorageOwner().catch(() => undefined)
  /** What {@link writeManagedDevinMcpEntry} answers; `disabled` is set when the entry that stays carries `"disabled": true`, which Devin's Customize writes when the server is toggled off. */
  type DevinEntryWrite = Awaited<
    ReturnType<typeof writeManagedDevinMcpEntry>
  > & {
    disabled?: true
  }
  type Running = {
    endpoint: Awaited<ReturnType<typeof startServer>>
    environment: Awaited<ReturnType<typeof createEnvironment>>
    descriptorPath: string
    service: StudyService
    /** Whether the descriptor was written with the `devinChat` mark ({@link devinChatField}); a later unmark by a removal does not change it. */
    devinChat: boolean
  }
  /** What one turn of a late mark answered ({@link markLateInQueue}): whether it marked the window, the fresh read still in flight at its own deadline with that read's own answer, whether it gave way to a setup, take-back or removal of this window that runs ({@link isLateMarkWaitingForRun}), and the number of the turn ({@link descriptorTurns}). */
  type LateMarkTurn = {
    isMarked: boolean
    lateRead?: Promise<unknown>
    lateFields?: Promise<DevinChatFields | undefined>
    hasGivenWay?: boolean
    turn: number
  }
  /** A step of a Devin Desktop take-back or removal that outlasted {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS}: the work it belongs to, the step that waits on storage, and the failure's sentence a take-back's command still gives (none when it names a file the take-back may delete). */
  type DevinLapse = {
    kind: DevinBackgroundWorkKind
    step: DevinStorageStep
    reason?: string
  }
  /** A step of the activation refresh's work under the setup lock ({@link refreshUnderDevinLock}): the look for an owed take-back, then the rewrite of the entry; a lapse of its budget names the one pending. */
  type DevinRefreshStep = 'owed take-back' | 'MCP entry'
  /** A run of a Devin Desktop window that takes the window's mark off: its removal, the take-back of its failed setup, or the take-back of a failed setup's entry that a reload left owed ({@link devinMarkTakeOffs}). */
  type DevinMarkTakeOffRun =
    Exclude<DevinBackgroundWorkKind, 'setup'> | 'owed take-back'
  /** What a Devin Desktop or Antigravity setup was run for: the workspace folder the command ran in and the count of folder changes ({@link workspaceFolderGeneration}) at that moment, so every later step can tell that the window changed its folders since ({@link hasFolderChangedSince}). */
  type SetupInvocation = {
    workspace: string
    folderGeneration: number
  }
  /** What an Antigravity setup was run for, kept with the paste notice it shows so that notice's Check Again checks only that setup again ({@link isAntigravityNoticeCurrent}): the folder and folder-change count when its command ran, and {@link antigravityRemovalsConfirmed} then, so a removal confirmed while the setup ran outdates the notice too. */
  type AntigravityPasteNotice = {
    invocation: SetupInvocation
    removalsBefore: number
  }
  /** What a Devin Desktop setup's take-back puts back: what its entry write answered, the saved setup from before the run, and the folder generation ({@link workspaceFolderGeneration}) when the command ran. */
  type DevinTakeBack = {
    entryWrite: DevinEntryWrite
    previousSetup: unknown
    folderGeneration: number
  }
  let starting: Promise<Running> | undefined,
    running: Running | undefined,
    stopping: Promise<void> | undefined
  let registeredCursorServer: string | undefined
  let cursorRegistration:
    { server: Running; attempt: Promise<void> } | undefined
  let cursorSetup: Promise<void> | undefined,
    cursorRemoval: Promise<void> | undefined,
    cursorRemoving = false
  let devinSetup: Promise<void> | undefined,
    devinRemoval: Promise<void> | undefined,
    devinRemoving = false
  /** How many Devin Desktop removals this window has begun (each turned {@link devinRemoving} on); the reconnect at window load compares it across its check, so a removal that began during that check keeps the agent server stopped also once it ended, failed included ({@link savedChatSetupCheckAtLoad}). */
  let devinRemovalsBegun = 0
  /** Count of confirmed Codebook: Remove Devin Desktop Setup runs currently in flight (including while waiting for an active Wiki skill step to settle) so new Devin Wiki skill steps refuse immediately instead of racing. */
  let devinRemovalsInFlight = 0
  /** Active AbortController for the skill step of a Browser Q&A question for a chat with a managed skill, so the removal of that skill and a closing window can abort and await it alongside Generate/Update skill steps. */
  let questionSkillStepStop: AbortController | undefined
  /** The Set Up AI Chat command of this Antigravity window that has not answered yet, which a second command joins and the removal waits for; a command whose write of the saved setup outlasted {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS} has answered, while its run goes on in the saved setup's queue as {@link antigravityBackgroundSetup} ({@link answerAntigravitySetup}). */
  let antigravitySetup: Promise<void> | undefined
  /** The run of this window's Antigravity setup whose command answered with {@link ANTIGRAVITY_SETUP_SAVE_PENDING_SENTENCE} while its write of the saved setup still waited, until that run settled and wrote its end to the Output ({@link keepAntigravitySetupInBackground}); while it is set, Set Up AI Chat refuses at once ({@link setupAntigravityChat}), as {@link devinBackgroundWork} makes Devin Desktop's setup refuse. */
  let antigravityBackgroundSetup: Promise<void> | undefined
  /** How many removals of the Antigravity setup the learner confirmed in this window; a paste notice keeps the count from when it was shown, so its Check Again after a removal checks nothing ({@link isAntigravityNoticeCurrent}). */
  let antigravityRemovalsConfirmed = 0
  /** How many saves of an Antigravity setup of this window have landed in the editor's storage, counted in the save's own turn of {@link inSavedSetupQueue}; the clear at window load compares it across its look at the skill's receipt, so it keeps a saved setup only when a setup of this window saved it since ({@link clearRemovedAntigravitySetupAtLoad}). */
  let antigravitySetupsSaved = 0
  /** Count of confirmed Codebook: Remove Antigravity Setup runs currently in flight in this window so overlapping removals never clear the guard early while a Wiki skill step is pending. */
  let antigravityRemovalsInFlight = 0
  /** Shared window-local exclusive guard over Antigravity's Agent panel so Generate/Update and Browser Q&A never interleave commands. */
  const antigravityPanelGuard = createExclusiveEditorPanelGuard(
    (command, ...argument) =>
      vscode.commands.executeCommand(command, ...argument),
    WIKI_ANTIGRAVITY_PANEL_BUSY_SENTENCE,
  )
  /** Shared window-local exclusive guard over Devin Local so Generate/Update and Browser Q&A never interleave commands and stay guarded until unsettled commands settle. */
  const devinPanelGuard = createExclusiveEditorPanelGuard(
    (command, ...argument) =>
      vscode.commands.executeCommand(command, ...argument),
    WIKI_DEVIN_PANEL_BUSY_SENTENCE,
    WIKI_DEVIN_PANEL_STALLED_SENTENCE,
  )
  /** Shared window-local guard over the Claude Code extension's prompt box, so a Wiki run and a Wiki question never replace each other's draft. */
  const claudePanelGuard = createExclusiveEditorPanelGuard(
    (command, ...argument) =>
      vscode.commands.executeCommand(command, ...argument),
    WIKI_CLAUDE_PANEL_BUSY_SENTENCE,
    WIKI_CLAUDE_PANEL_STALLED_SENTENCE,
  )
  /** Shared window-local guard over the Codex extension and the clipboard, so a Wiki run and a Wiki question never open a chat and write the clipboard at the same time. It holds only while one of them is handed over: a later copy replaces an earlier request that is not pasted yet, which is why the request of a run can be copied again ({@link answerPressDuringWikiRun}). */
  const codexPanelGuard = createExclusiveEditorPanelGuard(
    // The copy runs like a command, so one that ends late holds the guard until it has landed. The clipboard is never read.
    (command, ...argument) =>
      command === CODEX_COPY_STEP
        ? vscode.env.clipboard.writeText(String(argument[0]))
        : vscode.commands.executeCommand(command, ...argument),
    WIKI_CODEX_PANEL_BUSY_SENTENCE,
    WIKI_CODEX_PANEL_STALLED_SENTENCE,
  )
  /** What this window still runs after its Devin Desktop command answered because a step waited {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS} on storage, with the step it waits on now; while it is set, setup and removal refuse at once ({@link assertNoDevinBackgroundWork}). */
  let devinBackgroundWork: DevinLapse | undefined
  /** Whether the take-back of a failed Devin Desktop setup that runs in this window now owes nothing a reload of the window would lose: `true` when its setup installed no entry, or once its record of that entry was written ({@link recordTakeBackOwed}); `false` while that write waits on storage or after it failed. Set by {@link rollBackDevinSetup}; read by {@link assertNoDevinBackgroundWork} for the reload its refusal offers. */
  let isOwedTakeBackRecorded = true
  /** The last write of this window's saved AI chat setup queued by {@link inSavedSetupQueue}; it never rejects. */
  let savedSetupQueue: Promise<unknown> = Promise.resolve()
  /** How many clears of the saved setup for a change of the workspace's folders ({@link clearSavedSetupForFolderChange}) wait for their turn or their write: while one does, the saved setup reads as cleared ({@link savedSetupNow}), because the editor still holds the old folder's value until that clear lands. */
  let pendingFolderClears = 0
  /** How many changes of the workspace's folders this window has seen; a Devin Desktop or Antigravity setup reads it when it begins ({@link setupInvocationNow}), so it can tell a folder that changed and came back, and a Devin take-back never puts back a saved setup of a folder that closed meanwhile ({@link restoreSavedDevinSetup}). */
  let workspaceFolderGeneration = 0
  let hasStoppedServer = false
  /** The last descriptor change or removal queued by {@link inDescriptorQueue}; it never rejects. */
  let descriptorQueue: Promise<unknown> = Promise.resolve()
  /** How many turns of {@link inDescriptorQueue} have started; a late mark compares it across two of its turns to tell that no descriptor change of this window came between them ({@link markLateInQueue}). */
  let descriptorTurns = 0
  /** How many late marks this window has scheduled ({@link markDevinChatLate}); only the newest one goes on ({@link isLateMarkTarget}), so two late marks of one server (the start's and a sync's) never take turns that each make the other's late answer stale. */
  let lateMarksScheduled = 0
  /** How many Devin Desktop setups of this window have succeeded and offered their Reload Window ({@link offerDevinSetupReady}); a late mark reads it when it marked the window and again once its bridge check answered, so a setup that succeeded meanwhile, whose mark and final check replaced the mark that check looked at, is followed by no late-mark notice ({@link isLateMarkStillOn}). */
  let devinSetupsReady = 0
  let notifyMcpDefinitions: () => void = () => {}
  let savedSessionInstall: InstalledSavedSessions | undefined
  /** Shows every non-modal notification of this window through {@link showPlainNotice}, so no outside text in it becomes a link; `actions` are its buttons and the pressed one is returned. @example void showNotice('error', `Codebook could not open DeepWiki: ${String(error)}`) */
  const showNotice = <Action extends string>(
    severity: NoticeSeverity,
    message: string,
    ...actions: Action[]
  ): Thenable<Action | undefined> =>
    showPlainNotice(vscode.window, severity, message, ...actions)
  /** Registers every command of this window through {@link registerPlainCommand}, so a failed command rejects with a message the editor cannot turn into a link. @example registerCommand('codebook.stopAgentServer', stop) */
  const registerCommand = (
    command: string,
    handler: Parameters<typeof registerPlainCommand>[2],
  ): vscode.Disposable =>
    registerPlainCommand(vscode.commands, command, handler)
  // Unexpected failures on a test replay's paths, which the learner can read and copy (X5): one LogOutputChannel for the window. A host without a window API (a test's stand-in) gets none, as for the URI handler below.
  const output = vscode.window?.createOutputChannel?.('Codebook', {
    log: true,
  })
  if (output) context.subscriptions.push(output)
  const diagnostics = {
    // The channel is disposed with the extension's subscriptions: a failure reported while the window closes must not throw out of the stop that reports it (F99).
    log: (entry: CodebookDiagnostic): void => {
      try {
        output?.error(
          formatCodebookDiagnostic(entry, {
            extensionVersion: EXTENSION_VERSION,
            apiVersion: API_VERSION,
            hostName: vscode.env?.appName ?? 'unknown host',
            hostVersion: vscode.version ?? 'unknown version',
          }),
        )
      } catch {
        // A disposed channel has nowhere to write; the failure is already in the run's own answer.
      }
    },
    // A plain informational line (the leftover group removal of a first Open after a reload, Cycle 0111); a disposed channel has nowhere to write.
    info: (line: string): void => {
      try {
        output?.info(line)
      } catch {
        // A disposed channel has nowhere to write; the line is only a diagnostic.
      }
    },
    // The plain request, response and failure lines of a node-server run (D10); a disposed channel has nowhere to write.
    line: (line: NodeServerOutputLine): void => {
      if (!output) return
      try {
        if (line.level === 'error') output.error(line.text)
        else output.info(line.text)
      } catch {
        // The line is also in the run's events.
      }
    },
    show: (): void => {
      try {
        output?.show(true)
      } catch {
        // A disposed channel cannot be shown.
      }
    },
  }
  // A node-server run's server outlives a window that closed or crashed before its stop: its recorded group is closed once here, only while its leader still has the recorded start (TD-7); a host without workspace storage has none to read.
  if (context.workspaceState) {
    void reapNodeServerOrphans({
      store: context.workspaceState,
      graceMs: NODE_SERVER_SHUTDOWN_GRACE_MS,
      log: (text) => diagnostics.line({ level: 'info', text }),
    }).catch(() => undefined)
    // The breakpoints of a run whose window ended before it, which the editor restores with the workspace.
    context.subscriptions.push(
      ownedBreakpointLedger.open(context.workspaceState, vscode.debug),
    )
  }
  /** The one answer to which editor this window runs in; every host flag below reads it. */
  const editorKind = editorHost(vscode.env)
  const isCursorHost = editorKind === 'cursor'
  // Only the AI chat setup of Devin Desktop and of Antigravity tells them apart; every other path treats them as VS Code (Cycle 0143 decision D3; Issue 412).
  const isDevinHost = editorKind === 'devin'
  const isAntigravityHost = editorKind === 'antigravity'
  // The Command Palette shows the Devin and the Antigravity removal only while their key is true; every other editor leaves the keys unset, which reads as false.
  setEditorHostContext(vscode, editorKind)
  // The one lookup of the Claude Code extension; it keeps the key the palette reads for its removal command.
  const claudeCode = trackChatExtension(vscode, editorKind, {
    extensionId: CLAUDE_CODE_EXTENSION_ID,
    contextKey: 'codebook.hasClaudeCode',
  })
  // The same for the Codex extension.
  const codex = trackChatExtension(vscode, editorKind, {
    extensionId: CODEX_EXTENSION_ID,
    contextKey: 'codebook.hasCodex',
  })
  context.subscriptions.push(claudeCode, codex)
  /** The editor host as the LLM Wiki code names it ({@link WikiUpdateHost}). */
  const wikiHost: WikiUpdateHost = wikiHostOf(editorKind)
  /** Which chat of a VS Code window gets its Wiki requests: Copilot Chat, the Claude Code extension or the Codex extension. */
  const wikiChatChoice = createWikiChatChoice({
    editor: vscode,
    sideChats: [
      claudeWikiChat({
        platform: process.platform,
        readVersion: () => {
          const extension = claudeCode.current()
          if (!extension) return undefined
          const version: unknown = extension.packageJSON?.version
          return typeof version === 'string' ? version : ''
        },
        isSkillInstalled: () =>
          hasInstalledClaudeSkill(context.globalStorageUri.fsPath),
      }),
      codexWikiChat({
        platform: process.platform,
        isInstalled: () => codex.current() !== undefined,
        isSkillInstalled: () =>
          hasInstalledCodexSkill(context.globalStorageUri.fsPath),
      }),
    ],
  })
  /** Names the chat whose request a sentence quotes: the window's own, or in VS Code the one that Wiki requests go to. It never asks. @example await wikiRequestHost() // => 'codex' for a learner who chose Codex */
  const wikiRequestHost = async (): Promise<WikiUpdateHost> =>
    wikiHost === 'vscode'
      ? WIKI_CHAT_HOSTS[await wikiChatChoice.expected()]
      : wikiHost
  /** Lists every command of this editor, for the hand-overs that look for a chat's own. */
  const listEditorCommands = () => vscode.commands.getCommands(true)
  /** Names the keys that paste on the learner's computer. */
  const pasteKeys = (): string =>
    pasteKeysOf(process.platform, vscode.env.remoteName !== undefined)
  /** What a Wiki request and a question of the Wiki page need of each chat that Codebook reaches by commands; every place that treats those chats apart reads it here. */
  const PANEL_WIKI_CHATS: Record<PanelWikiHost, PanelWikiChat> = {
    antigravity: {
      guard: antigravityPanelGuard,
      checkedSkill: undefined,
      refusal: (runKind) =>
        checkAntigravityWikiCommandsWithin({
          getCommands: listEditorCommands,
          runKind,
          timeoutMs: WIKI_CHAT_SESSION_START_TIMEOUT_MS,
        }),
      describeHandOver: describeAntigravityWikiHandOver,
      handOver: handWikiRequestToAntigravity,
      copyRequestAgain: undefined,
      questionLimitChars: undefined,
      handOverQuestion: prefillAntigravityWikiQuestion,
      watchTooltip: WIKI_ANTIGRAVITY_WATCH_TOOLTIP,
    },
    devin: {
      guard: devinPanelGuard,
      checkedSkill: 'devin',
      refusal: (runKind) =>
        checkDevinWikiCommandsWithin({
          getCommands: listEditorCommands,
          runKind,
          timeoutMs: WIKI_CHAT_SESSION_START_TIMEOUT_MS,
        }),
      describeHandOver: describeDevinWikiHandOver,
      handOver: handWikiRequestToDevin,
      copyRequestAgain: undefined,
      questionLimitChars: undefined,
      handOverQuestion: prefillDevinWikiQuestion,
      watchTooltip: WIKI_DEVIN_WATCH_TOOLTIP,
    },
    claude: {
      guard: claudePanelGuard,
      checkedSkill: 'claude',
      refusal: async () => wikiChatChoice.refusalOf('claude-code'),
      describeHandOver: describeClaudeWikiHandOver,
      handOver: handWikiRequestToClaude,
      copyRequestAgain: undefined,
      questionLimitChars: undefined,
      handOverQuestion: prefillClaudeWikiQuestion,
      watchTooltip: WIKI_CLAUDE_WATCH_TOOLTIP,
    },
    codex: {
      guard: codexPanelGuard,
      checkedSkill: 'codex',
      refusal: async () => wikiChatChoice.refusalOf('codex'),
      describeHandOver: (runKind) =>
        describeCodexWikiHandOver(runKind, pasteKeys()),
      handOver: async (options) => {
        const handOver = await handWikiRequestToCodex(options)
        // The learner has to act now: nothing on the screen but this says that a request waits on the clipboard.
        if (handOver.outcome === 'working')
          void showNotice(
            'information',
            codexPasteNotice(options.runKind, pasteKeys()),
          )
        return handOver
      },
      copyRequestAgain: (request) =>
        codexPanelGuard.runExclusive((runCommand) =>
          copyCodexRequestAgain({
            ...request,
            runCommand,
            commandTimeoutMs: WIKI_CHAT_SESSION_START_TIMEOUT_MS,
            pasteKeys: pasteKeys(),
          }),
        ),
      questionLimitChars: CODEX_PASTED_FILE_MIN_CHARS,
      handOverQuestion: (options) =>
        handWikiQuestionToCodex({ ...options, pasteKeys: pasteKeys() }),
      watchTooltip: WIKI_CODEX_WATCH_TOOLTIP,
    },
  }
  /** Finds what a Wiki request needs of a run's chat; `undefined` for VS Code's own chat and for Cursor, which take a request another way. @example panelWikiChatOf('claude')?.watchTooltip */
  const panelWikiChatOf = (host: WikiUpdateHost): PanelWikiChat | undefined =>
    host === 'vscode' || host === 'cursor' ? undefined : PANEL_WIKI_CHATS[host]
  /** The URI scheme of the editor serving this window's Wiki reader. */
  const wikiEditorScheme = wikiEditorSchemeOf(editorKind)
  /** Whether a Devin setup run of this window is between its provisional save and its commit or rollback: only then does the provisional workspace count as the setup ({@link effectiveDevinSetupOf}), so a sync during the run does not unmark the run's own mark. */
  let isDevinRunProvisional = false
  /**
   * Reads this window's saved AI chat setup as the writes queued so far leave it: cleared while a folder change's clear still waits ({@link pendingFolderClears}), so a folder added again at the same path never counts the old folder's setup as its own; read by {@link setupMatchesCurrentWorkspace} and by a Devin setup for the setup it puts back.
   * @returns The saved value, or `undefined` while a folder change's clear is pending.
   * @example savedSetupNow() // => { workspace: '/repo' }
   */
  const savedSetupNow = (): unknown =>
    pendingFolderClears > 0
      ? undefined
      : context.workspaceState.get('codebook.aiChatSetup')
  /** The workspace folder this window serves now, or `undefined` when it has none; read by {@link hasFolderChangedSince}. @example currentWorkspaceOrNone() // => '/repo' */
  const currentWorkspaceOrNone = (): string | undefined => {
    try {
      return requireWorkspace()
    } catch {
      return undefined
    }
  }
  const setupMatchesCurrentWorkspace = () => {
    try {
      return (
        effectiveDevinSetupOf(savedSetupNow(), isDevinRunProvisional)
          ?.workspace === requireWorkspace()
      )
    } catch {
      return false
    }
  }
  /** Whether this window's connection descriptor carries the Devin AI chat mark right now: set once the mark is written, cleared before an unmark rewrites the descriptor. The server refuses a request of the Devin bridge while it is `false` ({@link startServer}), so a bridge that connected before a failed setup's rollback stops being served. */
  let isDevinChatMarked = false
  /** The runs of this window that take its Devin mark off now: a removal from the moment the learner confirmed it, the take-back of a failed setup whose entry it installed (or whose earlier setup does not stand) from its start, and the take-back of an owed entry from the moment its record was found ({@link finishOwedDevinTakeBack}); each counts until the turn right before its own descriptor step in {@link inDescriptorQueue}, or until it ended without reaching that step ({@link endDevinMarkTakeOff}). While one counts, nothing turns the in-memory mark on ({@link isDevinMarkBeingTakenOff}). */
  const devinMarkTakeOffs = new Set<DevinMarkTakeOffRun>()
  /** The fields a Devin Desktop window's connection descriptor carries when this window's AI chat setup stands: `devinChat`, so the Devin bridge connects only in windows where Set Up AI Chat ran, and `devinSetupInstallation`, the installation id of the MCP receipt, so a bridge refuses a descriptor whose setup another window removed meanwhile (no id until an older receipt is refreshed); empty everywhere else. @example { ...(await devinChatField()) } // => { devinChat: true, devinSetupInstallation: '…' } in a set-up Devin Desktop window */
  const devinChatField = async (): Promise<DevinChatFields> => {
    let field: DevinChatFields | undefined
    // A read that has not answered within the bound is no answer, which reads as unmarked, so a hung storage never holds the descriptor queue (Cycle 0145 last-round G11).
    const isInTime = await settledWithin(
      readDevinChatField().then((read) => {
        field = read
      }),
      DEVIN_SETUP_FINAL_CHECK_MS,
    )
    if (!isInTime) abandonStandingRead()
    return field ?? {}
  }
  /** The receipts read of this window that is in flight, so one window never has two reads of the same two files running. */
  let standingRead: Promise<unknown> | undefined
  /** Whether {@link standingRead} outlived the bound a caller waited for it: then no new read starts (each would hold two more threads of the editor's small file pool) and a call that comes meanwhile gets no answer, until that read settles. */
  let isStandingReadAbandoned = false
  /** Marks the read in flight as outlived by its caller's bound; called by {@link devinChatField} and {@link readFieldsAtStart} when their bound passed. @example abandonStandingRead() */
  const abandonStandingRead = (): void => {
    isStandingReadAbandoned = standingRead !== undefined
  }
  /** Reads the mark fields once and tells a read that could not look from a setup that does not stand; used by {@link devinChatField} (no answer counts as unmarked) and by {@link readFieldsAtStart} (no answer is asked again). @returns The fields, `{}` when the setup does not stand, or `undefined` when the receipts could not be read at all. @example await readDevinChatField() // => undefined during a moment of descriptor exhaustion */
  const readDevinChatField = async (): Promise<DevinChatFields | undefined> => {
    if (!isDevinHost || !setupMatchesCurrentWorkspace()) return {}
    // A read that outlived its caller's bound still holds its threads: no second one starts, and the caller gets no answer (Cycle 0145 last-round O4).
    if (isStandingReadAbandoned) return undefined
    // The bridge's receipt rules decide, in one read: both receipts installed and private, the id from the MCP one.
    const read = readStandingDevinInstallationId(
      context.globalStorageUri.fsPath,
    )
    const inFlight = read.finally(() => {
      if (standingRead !== inFlight) return
      standingRead = undefined
      isStandingReadAbandoned = false
    })
    standingRead = inFlight
    const installationId = await read
    // `null`: no answer; an unmarked descriptor published on it would stay unmarked for the whole run.
    if (installationId === null) return undefined
    return installationId
      ? { devinChat: true, devinSetupInstallation: installationId }
      : {}
  }
  /** The mark fields for a server that starts now, with the read still in flight when the deadline passed: a read that gets no answer (descriptor exhaustion, `EIO`) is asked again every {@link DEVIN_MARK_READ_RETRY_DELAY_MS}, and the whole wait, a read that never returns included, ends after {@link DEVIN_MARK_READ_RETRY_BUDGET_MS}, so the descriptor ends marked as soon as a read stands; at the deadline it is published unmarked without waiting for a read in flight, which the start's late mark waits for instead ({@link markDevinChatLate}). An observed removal answers at once. Called by {@link startServer}'s start, by {@link syncDevinChatDescriptor} and by {@link markLateInQueue}. @returns `fields`, and `lateRead` when a read was in flight at the deadline (none when the retry was between two reads), with `lateFields`, the own answer of the read this call started when that read was in flight at the deadline; a late mark decides on it ({@link markLateUntilAnswered}). @example const { fields, lateRead } = await readFieldsAtStart() */
  const readFieldsAtStart = async (): Promise<{
    fields: DevinChatFields
    lateRead?: Promise<unknown>
    lateFields?: Promise<DevinChatFields | undefined>
  }> => {
    let lateRead: Promise<unknown> | undefined
    // The own answer of this call's latest read; one that returned at once with no answer (another caller's abandoned read held the window) is a settled `undefined`, so a late mark never adopts another caller's read.
    let reading: Promise<DevinChatFields | undefined> | undefined
    let lateFields: Promise<DevinChatFields | undefined> | undefined
    const deadline = Date.now() + DEVIN_MARK_READ_RETRY_BUDGET_MS
    const stopWaiting = new AbortController()
    /** Whether the deadline passed or the answer came: no read starts after it. */
    const isOver = (): boolean =>
      stopWaiting.signal.aborted || Date.now() >= deadline
    const readUntilAnswered = async (): Promise<
      DevinChatFields | undefined
    > => {
      reading = readDevinChatField()
      let field = await reading
      // Only a read with no answer is asked again, and only within the budget.
      while (field === undefined && !isOver()) {
        // The deadline ends the wait too, so no read starts after the descriptor was published unmarked.
        await delay(DEVIN_MARK_READ_RETRY_DELAY_MS, undefined, {
          signal: stopWaiting.signal,
        }).catch(() => undefined)
        if (isOver()) break
        reading = readDevinChatField()
        field = await reading
      }
      return field
    }
    const expiry = delay(DEVIN_MARK_READ_RETRY_BUDGET_MS, undefined, {
      signal: stopWaiting.signal,
    }).then(
      () => {
        // Ends the retry wait and marks a read still in flight as outlived; that read is kept for the late mark.
        stopWaiting.abort()
        abandonStandingRead()
        lateRead = standingRead
        lateFields = reading
        return undefined
      },
      () => undefined,
    )
    try {
      const fields = (await Promise.race([readUntilAnswered(), expiry])) ?? {}
      return { fields, lateRead, lateFields }
    } finally {
      // The answer came first: the timer must not keep the process alive.
      stopWaiting.abort()
    }
  }
  let reader: StudyWorkspace | undefined
  /** The study archives a disposed Study reader could not save, from the moment that reader hands them on until a new reader has taken them: the archive of a run whose service has ended exists nowhere else. */
  const unsavedStudies: UnsavedStudyArchive[] = []
  let repositoryReader: RepositoryReader | undefined
  /** Set while a change of the workspace's folders is handled, and settled when the readers have been replaced; it never rejects. Each change is handled after the one before it, and {@link start} waits for it: a server made meanwhile would be attached to the Study reader that is being disposed. */
  let replacingReaders: Promise<void> | undefined
  /** How often the server was asked to stop from outside the handling of changed folders: by Stop Agent Server and by the closing window ({@link stopOnRequest}). A start that waited for that handling reads it before and after its wait. */
  let stopsAskedFor = 0
  /** How often Start Agent Server was run in this window ({@link startOnRequest}); an Antigravity setup reads it when it starts its server and again when it takes that server back, so it stops no server that the learner's start asked for as well. */
  let startsAskedFor = 0
  /** How many starts wait in {@link awaitReplacedReaders} for the handling of changed folders; an Antigravity setup reads it with `starting` and `running` when it asks for its own start ({@link startAntigravityServer}), so a start that is already going on is never taken for the setup's own. */
  let startsWaitingForReaders = 0
  let deepWikiReader: DeepWikiReader | undefined
  /** The start of a Wiki run that is under way in this window, with its kind so that a press that joins it names it, and which of the two joined sentences ({@link describeJoinedWikiStart}) it has shown already: each once per running attempt. */
  let wikiStart:
    | {
        attempt: Promise<void>
        kind: WikiRunKind
        shownJoinedNotices: Set<'plain' | 'choice'>
      }
    | undefined
  /** The abort of the managed Cursor skill step a start is in, which Stop LLM Wiki Run and the step's bound end, with the moment the learner (or the closing window) stopped it; none outside that step. */
  let wikiSkillStepStop:
    { controller: AbortController; stoppedAtMs?: number } | undefined
  // The latest Cursor skill step (verify and deploy) while it has not settled, also after a Stop or the bound ended the wait for it: a new step waits for it, so two deploys never write the managed skill at once (Cycle 0056 L3).
  let wikiSkillStepInFlight: Promise<void> | undefined
  /**
   * Ends the Cursor skill step a start is in, and stamps the moment, so the sentence of the end names when the learner pressed Stop and not when the rejection was handled (Cycle 0056 A3); called by {@link cancelWikiRun}, by {@link stopExtension} and by the removal of the managed skill.
   * @param step - The step's abort and stamp.
   * @example stopWikiSkillStep(wikiSkillStepStop)
   */
  const stopWikiSkillStep = (
    step: NonNullable<typeof wikiSkillStepStop>,
  ): void => {
    step.stoppedAtMs ??= Date.now()
    step.controller.abort(WIKI_SKILL_STEP_STOPPED_REASON)
  }
  /** Ends the managed skill steps under way, a Wiki start's and a page question's, without waiting for them; called by {@link endWikiSkillSteps} and by {@link stopExtension}. @example abortWikiSkillSteps() // nothing while no step runs */
  const abortWikiSkillSteps = (): void => {
    if (wikiSkillStepStop) stopWikiSkillStep(wikiSkillStepStop)
    questionSkillStepStop?.abort(WIKI_SKILL_STEP_STOPPED_REASON)
  }
  // One update run per window, shared by the command, the `/update` link and the browser button.
  const wikiUpdateRun = new WikiUpdateRun()
  /** The questions and answers of each Wiki this window opened, over the readers that show them. */
  const wikiConversationOf = createWikiConversations(
    () => context.workspaceState,
  )
  // The active run of either host: its one abort, and a promise that settles once its watch or its agent has stopped. `awaitsChat` marks a VS Code update that still waits for the chat's first sign, whose watch is not shown yet. `copyRequest` copies the run's request once more, for a chat whose prompt nothing can fill.
  let activeWikiRun:
    | {
        controller: AbortController
        settled: Promise<void>
        awaitsChat?: true
        copyRequest?: () => Promise<{ isCopied: boolean; message: string }>
      }
    | undefined
  // The Cancel of the VS Code watch whose status bar entry is shown: a press on the entry stops that watch, not the chat; nothing while no entry is shown.
  let cancelShownWikiChatWatch: (() => void) | undefined
  // How this window's last run of each Wiki output ended: a candidate written while it lasted is this window's own leftover, and a chat it left at work holds the next start of that output back. The workspace state keeps the latest run's record, so a reloaded window still has that one.
  const storedWikiRun = wikiLastRunSchema.safeParse(
    context.workspaceState.get(WIKI_UPDATE_LAST_RUN_STATE_KEY),
  ).data
  const lastWikiRuns = new Map<string, WikiLastRun>(
    storedWikiRun ? [[storedWikiRun.outputDirectory, storedWikiRun]] : [],
  )
  /** The output of the latest run's record, and whether the editor stored it; {@link dropWikiReservation} waits for it at shutdown before removing the reload's fallback reservation. */
  let lastWikiRunWrite:
    { outputDirectory: string; written: Promise<boolean> } | undefined
  /** How the Cursor agent of this window's last run exited; the LLM Wiki view words a stopped generation's cause from it. */
  let lastWikiAgentExit: WikiAgentExit | undefined
  // This window's id in the marker of a running update; another window's live marker refuses a start here.
  const wikiWindowId = randomUUID()
  /** One reservation this window keeps on disk for a Wiki output: how to remove it, the timer that removes it at its bound, and what a start that takes it over writes back if it is refused. */
  type WikiReservationEntry = {
    release: () => Promise<boolean>
    timer: NodeJS.Timeout
    /** When that watch ended and the kind of its run. */
    watchEndedAtMs: number
    runKind: WikiRunKind
    /** The chat whose watch left this reservation, which its marker names; a chat outside this window's process (Antigravity, Devin Local, Claude Code, Codex) keeps the reservation on disk across a close or reload, as it can still publish. */
    host: WikiUpdateHost
    /** Whether this window wrote back another window's marker after a refused start: that marker is the original owner's, whose chat may still publish, so this window's shutdown leaves it on disk. A later start reads that owner's marker from the disk, never from this entry ({@link claimWikiRunMarker}). Absent for this window's own reservation. */
    isWrittenBack?: boolean
  }
  // The reservation each of this window's stopped VS Code watches left on disk for other windows, by Wiki output, with the timer that removes it at that watch's bound; also one written back for another window's stopped watch ({@link WikiReservationEntry.isWrittenBack}).
  const wikiReservations = new Map<string, WikiReservationEntry>()
  // The latest change of this window's own marker on each Wiki output (its removal, or its turn into a stopped watch's reservation), while it runs (`running`) or waits for its next attempt, with the timer of that attempt.
  const wikiMarkerChanges = new Map<string, WikiMarkerChangeEntry>()
  // How many attempts of this window's own marker changes have ended on each Wiki output; a start whose claim met the marker in change compares it ({@link claimWikiMarkerForStart}).
  const endedWikiMarkerChanges = new Map<string, number>()
  // Who hears that an attempt to change this window's own marker ended: the LLM Wiki view, which reads the marker's rows again then, because the run's end told it before the marker was changed and a missing file watcher reports no change of the marker.
  const wikiMarkerChangeListeners = new Set<() => void>()
  /**
   * Makes a change of this window's own marker beside a Wiki (its removal, or its turn into a stopped watch's reservation), and while the change cannot be made asks for it again later; called by {@link settleWikiRunMarker} at a run's end and by {@link dropWikiReservation} at a reservation's bound or at shutdown.
   * Why: the change runs under the claim on the marker, which another window can hold longer than the change waits (a killed window of another machine leaves its claim for {@link WIKI_UPDATE_MARKER_CLAIM_EXPIRY_MS}), and the system can refuse the claim, the read of the marker under it (on Windows a scanner or an indexer can hold the file) or the change. A run's marker left as it stands counts for every other window as a running update, with no Update anyway, until the run's bound has passed. A later change of the same output, and a start that takes the marker over, replace a change that waits: they name what the marker must be now.
   * @param outputDirectory - The Wiki output whose marker changes.
   * @param change - The removal or the turn into a reservation; it answers `true` once nothing of the run is left to change ({@link claimWikiUpdateMarker}).
   * @param retriesLeft - How often the change is asked for again after this attempt.
   * @returns Nothing, and it never rejects: a change still not made after {@link WIKI_UPDATE_MARKER_CHANGE_RETRIES} more attempts, {@link WIKI_UPDATE_MARKER_CHANGE_RETRY_DELAY_MS} apart, leaves the marker to its own expiry, and a closing window makes a waiting change once more at shutdown ({@link retryWikiMarkerChangesNow}).
   * @example await changeWikiMarker('/repo/.codebook/wiki', run.releaseMarker)
   */
  const changeWikiMarker = async (
    outputDirectory: string,
    change: () => Promise<boolean>,
    retriesLeft = WIKI_UPDATE_MARKER_CHANGE_RETRIES,
  ): Promise<void> => {
    clearTimeout(wikiMarkerChanges.get(outputDirectory)?.timer)
    const pending: WikiMarkerChangeEntry = { change }
    wikiMarkerChanges.set(outputDirectory, pending)
    pending.running = change().catch(() => false)
    const isChanged = await pending.running
    pending.running = undefined
    endedWikiMarkerChanges.set(
      outputDirectory,
      (endedWikiMarkerChanges.get(outputDirectory) ?? 0) + 1,
    )
    // A later change of this output, or a start that took its marker over, replaced this one meanwhile.
    if (wikiMarkerChanges.get(outputDirectory) !== pending) return
    // A closing window keeps no timer, but a change that was not made stays registered: its shutdown asks for it again within the grace ({@link retryWikiMarkerChangesNow}), so a write-back that failed at the close is not lost.
    if (!isChanged && retriesLeft > 0 && isExtensionStopping) return
    if (isChanged || retriesLeft === 0) {
      wikiMarkerChanges.delete(outputDirectory)
      // The change has settled, so the listeners read the marker once, after the counter a start compares counted this attempt.
      for (const listener of [...wikiMarkerChangeListeners]) {
        // A broken listener must not fail the change or hide it from the others.
        try {
          listener()
        } catch {
          // The listener's owner has nowhere to be told here.
        }
      }
      return
    }
    pending.timer = setTimeout(() => {
      void changeWikiMarker(outputDirectory, change, retriesLeft - 1)
    }, WIKI_UPDATE_MARKER_CHANGE_RETRY_DELAY_MS).unref()
  }
  /** Drops the change of an output's marker that runs or waits for its next attempt; called when a start of this window took that marker over, which leaves the earlier run nothing to change. @param outputDirectory - The Wiki output whose marker this window's new run now holds. @example cancelWikiMarkerChange('/repo/.codebook/wiki') */
  const cancelWikiMarkerChange = (outputDirectory: string): void => {
    clearTimeout(wikiMarkerChanges.get(outputDirectory)?.timer)
    wikiMarkerChanges.delete(outputDirectory)
  }
  /** Makes every change of this window's markers that waits for its next attempt once more, now, and again until it is made or {@link WIKI_CURSOR_TERMINATION_GRACE_MS} has passed; called by {@link stopExtension} at shutdown, since a closing window keeps no timer and such a marker would otherwise count for other windows until it expires. The waiting changes are those with a timer and those that failed while the window was closing (no timer). A change that is running at that moment is not made twice. @example await retryWikiMarkerChangesNow() */
  const retryWikiMarkerChangesNow = async (): Promise<void> => {
    const waiting = [...wikiMarkerChanges.entries()].filter(
      ([, pending]) => pending.running === undefined,
    )
    const deadlineMs = Date.now() + WIKI_CURSOR_TERMINATION_GRACE_MS
    await Promise.all(
      waiting.map(async ([outputDirectory, pending]) => {
        clearTimeout(pending.timer)
        wikiMarkerChanges.delete(outputDirectory)
        // The claim on the marker may be another window's for a moment; the change is asked for until the grace is over.
        while (!(await pending.change().catch(() => false))) {
          if (Date.now() >= deadlineMs) return
          await delay(WIKI_UPDATE_MARKER_CLAIM_RETRY_DELAY_MS)
        }
      }),
    )
  }
  /** Checks whether a reload or closing window needs the stopped watch's disk reservation; called by {@link dropWikiReservation} before releasing it. @param isWindowClosing - Whether this removal is part of shutdown. @param mayAgentStillWork - Whether the last run of the reservation's output left a chat that may publish. @param recordWritten - Whether the workspace state holds that run's record ({@link storedWikiRunWriteOf}), which never rejects. @param reservationHost - Host of the stopped watch; Antigravity keeps its disk reservation across window close/reload because its out-of-process Agent panel survives closing the window. @returns `true` at shutdown when an Antigravity agent may still publish, or when a VS Code chat may still publish and its record could not be stored. @example await doesReloadNeedWikiReservation(true, true, Promise.resolve(false), 'vscode') // => true */
  const doesReloadNeedWikiReservation = async (
    isWindowClosing: boolean,
    mayAgentStillWork: boolean | undefined,
    recordWritten: Promise<boolean> | undefined,
    reservationHost: WikiUpdateHost | undefined,
  ): Promise<boolean> =>
    isWindowClosing &&
    mayAgentStillWork === true &&
    (reservationHost === 'antigravity' ||
      wikiDraftChatOf(reservationHost) !== undefined ||
      (await recordWritten) === false)
  /** Says whether the workspace state holds the record of an output's last run; called by {@link dropWikiReservation} at shutdown. @param outputDirectory - The Wiki output of the reservation. @returns The storage result of the latest write when it was that output's record; `false` when a later run of another output took its place there, so a reloaded window has no record of this output's chat. @example await storedWikiRunWriteOf('/repo/.codebook/wiki') // => false after a later run of '/repo/docs/wiki' */
  const storedWikiRunWriteOf = (outputDirectory: string): Promise<boolean> =>
    lastWikiRunWrite?.outputDirectory === outputDirectory
      ? lastWikiRunWrite.written
      : Promise.resolve(false)
  /** Removes this window's reservation of one Wiki output at its bound or shutdown; called by its timer and by {@link dropWikiReservations}. A record of the stopped watch that the workspace state does not hold (its write failed, or a later run of another output took its place), or an Antigravity agent that survives closing the window, keeps the reservation on disk for other windows and reloads. @param outputDirectory - The Wiki output whose reservation is removed. @param isWindowClosing - Whether shutdown must first check that the record was stored. @example await dropWikiReservation('/repo/.codebook/wiki', true) */
  const dropWikiReservation = async (
    outputDirectory: string,
    isWindowClosing = false,
  ): Promise<void> => {
    const reservation = wikiReservations.get(outputDirectory)
    wikiReservations.delete(outputDirectory)
    if (!reservation) return
    clearTimeout(reservation.timer)
    // Another window's stopped watch that this window wrote back stays on disk at this window's close: its chat may still publish, and only this window's own reservations are dropped here. Its bound removes it for the windows that read it.
    if (isWindowClosing && reservation.isWrittenBack) return
    const lastRun = lastWikiRuns.get(outputDirectory)
    // The disk marker protects reloads when the stopped-watch record is not in storage, and protects other windows when Antigravity's out-of-process Agent panel outlives closing this window.
    if (
      await doesReloadNeedWikiReservation(
        isWindowClosing,
        lastRun?.mayAgentStillWork,
        storedWikiRunWriteOf(outputDirectory),
        reservation.host,
      )
    )
      return
    await changeWikiMarker(outputDirectory, reservation.release)
  }
  /** Removes every reservation this window holds, each by {@link dropWikiReservation}; called by {@link stopExtension} at shutdown. @example await dropWikiReservations() */
  const dropWikiReservations = async (): Promise<void> => {
    await Promise.all(
      [...wikiReservations.keys()].map((outputDirectory) =>
        dropWikiReservation(outputDirectory, true),
      ),
    )
  }
  /** The button of a refusal that names an earlier chat's leftover: it starts the update with that leftover ignored. */
  const UPDATE_ANYWAY_ACTION = 'Update anyway'
  // A window that is closing has nobody to notify of the run its shutdown stops, and starts no run.
  let isExtensionStopping = false
  /** What the watch of a VS Code update takes from the start in the chat: the watch of the chat's reply. */
  type WatchedWikiChat = Pick<WikiChatStart, 'reply'>
  /** What one Wiki run, a generation or an update, carries from its start to its end. */
  type WikiRun = {
    /** Whether the run generates the first Wiki or updates one; its request and its words follow it. */
    kind: WikiRunKind
    projectRoot: string
    outputDirectory: string
    /** The Wiki folder as the learner reads it, which a generation's sentences name. */
    outputLabel: string
    host: WikiUpdateHost
    /** Publish token of the site the run started from; the end compares against it to say kept or replaced. */
    tokenAtStart: string | undefined
    /** Publication identity the run started from; only another one at the end is a publish. */
    publicationAtStart: string | undefined
    /** Added source files that were neither indexed nor excluded when the run started; the end does not call them changed during the run. */
    uncoveredAtStart: string[]
    /** Whether the Wiki folder lies outside the opened project, where VS Code's chat asks to approve each step. */
    isOutputOutsideProject: boolean
    /** Removes this run's marker beside the Wiki, so another window may start; `false` while the claim on the marker could not be had and the marker stayed. */
    releaseMarker: () => Promise<boolean>
    /** Leaves the marker as the reservation of a watch that was stopped while its chat may still work, for other windows to read; `false` while the claim on the marker could not be had and the run's marker stayed. */
    reserveMarker: ClaimedWikiRunMarker['reserve']
    /** Stopped-watch reservation this run's claim took over (via `Update anyway` / `Generate anyway`), restored unchanged if this run ends before placing or sending any request (`wasRequestNeverSent`). */
    takenOverReservation?: TakenOverWikiReservation
    startedAtMs: number
    /** Folder names of the candidates the run's looks saw that were written since its start; a stopped VS Code watch keeps them for the next start, which tells the chat's own publish by them ({@link hasWikiPublishEndedWait}). */
    seenCandidateNames: Set<string>
    /** How long the run may write nothing, as it announces on the page and in its request, before it is stopped. */
    timeoutMs: number
    /** Stops the run: the learner's Cancel and the closing window both abort it. */
    controller: AbortController
    /** Workspace folder-change generation captured when the run selected its project so Antigravity/Devin hand-over aborts before sending if the workspace switched meanwhile. */
    folderGeneration: number
    /** The skill removals of this window begun when the run started, so the hand-over gives a chat nothing once the learner removes the skill the request names. */
    removalsBefore: SkillRemovalCounts
    /** The Cursor agent's exit code or signal where its process closed without a clean exit; the run's Output record names it ({@link wikiRunRecord}). */
    agentExit?: WikiAgentExit
  }
  /** Answers this window's Study reader and makes it when there is none: at activation, and after a change of the workspace's folders disposed the one before it. A reader that is made is given the study archives the disposed one could not save. @example await workspace().action('retry') */
  const workspace = (): StudyWorkspace => {
    if (reader) return reader
    reader = new StudyWorkspace(
      context,
      {
        connect,
        returnToRepository: (selection, preserveNativeInput) =>
          repository().open(selection, undefined, {
            restoreReadingLayout: true,
            preserveNativeInput,
          }),
        openArticle: (selection) => repository().open(selection),
        repositoryWikiOpen: () => Boolean(repositoryReader?.panelOpen()),
        repositoryWikiActive: () => Boolean(repositoryReader?.panelActive()),
        closesLeftoversAtStart: true,
        savedReplaysChanged: (change) => learningLibrary.follow(change),
      },
      [...unsavedStudies],
    )
    reader.diagnostics = diagnostics
    // Only a reader that was made has taken them: a constructor that throws leaves them for the next reader.
    unsavedStudies.length = 0
    return reader
  }
  const repository = (): RepositoryReader =>
    (repositoryReader ??= new RepositoryReader({
      storage: (projectRoot) => workspace().learningStorage(projectRoot),
      connect,
      arrange: (signal, returnSelection, focus) =>
        workspace().arrangeRepository(signal, returnSelection, focus),
      evidence: (binding, recording, signal, origin) =>
        workspace().openRepositoryEvidence(binding, recording, signal, origin),
      knowsLearnerTypesInActiveEditor: () =>
        workspace().knowsLearnerTypesInActiveEditor(),
      studyPaneKeyboardColumn: () => workspace().studyPaneKeyboardColumn(),
    }))
  /**
   * Waits for a start until the handling of changed workspace folders has replaced the readers, and ends the start when the server was asked to stop meanwhile; called by {@link start} only while such a handling is under way.
   * A stop asked for during the wait finds nothing running, so it cannot end the start itself: gone on with, the start would bring up a server after the learner stopped it, or in a window that is closing.
   * @throws When Stop Agent Server was run or the window began to close during the wait.
   * @example if (replacingReaders) await awaitReplacedReaders()
   */
  const awaitReplacedReaders = async (): Promise<void> => {
    const stopsAskedBefore = stopsAskedFor
    startsWaitingForReaders += 1
    // The chain of handlings never rejects, so the count always comes down.
    while (replacingReaders) await replacingReaders
    startsWaitingForReaders -= 1
    if (stopsAskedFor !== stopsAskedBefore)
      throw new Error(
        "Codebook server was not started: a stop was asked for while the start waited for the workspace's folders to change. Run Codebook: Start Agent Server to start it.",
      )
  }
  /** Says whether `server` is the instance this window now runs; read through a function so a start that published its server in the descriptor queue sees the later value of `running`, not the one it narrowed earlier. @example if (!isRunningServer(server)) throw new Error('stopped') */
  const isRunningServer = (server: Running): boolean => running === server
  const start = async () => {
    // A start asked for while the readers are replaced waits for the reader that will live; nothing is awaited otherwise, so a stop that follows a start at once still finds it.
    if (replacingReaders) await awaitReplacedReaders()
    requireWorkspace()
    if (stopping)
      throw new Error(
        'Codebook server is stopping; wait for cleanup before starting.',
      )
    if (running) {
      if (!running.endpoint.listening)
        throw new Error(
          'Previous server shutdown is incomplete. Retry Codebook: Stop Agent Server before starting a new instance.',
        )
      return running.descriptorPath
    }
    const attempt = (starting ??= (async () => {
      const environment = await createEnvironment(
        {
          extensionPath: context.extensionPath,
          workspaceState: context.workspaceState,
          savedSessions: savedSessionStore,
          showSignInRequired: (reason, reverseProxy) =>
            savedSessionInstall?.showSignInRequired(reason, reverseProxy),
          logLine: diagnostics.info,
        },
        workspace().presentation,
      )
      const directory = join(
        context.globalStorageUri.fsPath,
        AGENT_STORAGE_DIRECTORY,
      )
      let endpoint: Awaited<ReturnType<typeof startServer>> | undefined
      let service: StudyService | undefined
      try {
        const limitedFolder = await makePrivateAgentFolder(directory)
        // js-debug canonicalizes executed paths; source-map allowlists and seals must use the same identity.
        const storageRoot = await realpath(directory)
        // The descriptor is written through this resolution, so it must name the folder that was checked and limited.
        await assertAgentFolderStands(directory, storageRoot, limitedFolder)
        service = new StudyService(environment, storageRoot)
        service.diagnostics = diagnostics.log
        service.outputLog = diagnostics.line
        service.savedSessions = savedSessionStore
        // The status item shows a run that waits for its operations to be confirmed again.
        service.operationsReviewChanged = () => savedSessionInstall?.refresh()
        // Every storage folder of the extension stays out of the causes the learner and the agent read (EN12).
        service.extraStorageRoots = [context.globalStorageUri.fsPath]
        await workspace().attach(service)
        service.repository = await repository().storage()
        service.repositoryReader = (input, signal) =>
          repository().openFromAgent(input, signal)
        service.repositoryPublished = (): Promise<void> =>
          repository().published()
        const startedEndpoint = await startServer(
          service,
          Date.now,
          () => isDevinChatMarked,
        )
        endpoint = startedEndpoint
        const descriptorPath = join(
          storageRoot,
          `${service.instanceId}${CONNECTION_DESCRIPTOR_SUFFIX}`,
        )
        const startedService = service
        // The mark decision, the write and the publication of the running target share the queue of the removal's unmark: a removal that comes first leaves the decision unmarked, and one that comes later finds the target and unmarks it.
        return await inDescriptorQueue(async (): Promise<Running> => {
          const { fields: devinFields, lateRead } = await readFieldsAtStart()
          const storageOwner = await currentStorageOwner()
          // The server's start waited since the first comparison: the folder may have been replaced meanwhile.
          await assertAgentFolderStands(directory, storageRoot, limitedFolder)
          // The process id, with its machine and boot, lets another window tell a descriptor left by a crashed window from a running one.
          await writeFile(
            descriptorPath,
            JSON.stringify({
              ...startedEndpoint.descriptor,
              pid: process.pid,
              ...storageOwner,
              ...devinFields,
            }),
            {
              mode: PRIVATE_FILE_MODE,
              flag: 'wx',
            },
          )
          // A removal or take-back that takes the mark off now keeps it off; that run's own descriptor step rewrites the file, or the window syncs the mark again when the run ends before that step.
          isDevinChatMarked =
            devinFields.devinChat === true && !isDevinMarkBeingTakenOff()
          const server: Running = {
            endpoint: startedEndpoint,
            environment,
            descriptorPath,
            service: startedService,
            devinChat: devinFields.devinChat === true,
          }
          // The descriptor stands now, so the window no longer counts as one without a server; a mark that stays for a file failure loses to the descriptor.
          await setIdleMark(directory).catch(() => undefined)
          // A stop that is under way owns the instance through `starting`; the checks after the wait refuse it.
          if (!stopping && startedEndpoint.listening) running = server
          // A read that answers after the deadline can still mark this server once it settled.
          markDevinChatLate(server, lateRead)
          return server
        })
      } catch (error) {
        try {
          if (endpoint) await endpoint.close()
          else await service?.shutdown()
          if (service) await reader?.retire(service)
        } finally {
          environment.dispose()
        }
        throw error
      }
    })())
    try {
      const server = await attempt
      // A concurrent Stop can retire the shared preparation before another Start caller resumes.
      if (stopping || !server.endpoint.listening)
        throw new Error(
          'Codebook server stopped while starting its chat connection. Run Codebook: Start Agent Server to start it.',
        )
      // A normal Stop then Start must restore an already configured Cursor chat connection.
      if (isCursorHost && setupMatchesCurrentWorkspace()) {
        try {
          await registerCursorConnection()
        } catch (error) {
          if (!stopping && !cursorRemoving && isRunningServer(server))
            void showNotice(
              'warning',
              noticeWithSetupStep(
                'Codebook agent server started, but Cursor MCP registration failed',
                error,
                `Run ${SET_UP_AI_CHAT_COMMAND} to repair the connection.`,
              ),
            )
        }
      }
      if (!isRunningServer(server) || stopping || !server.endpoint.listening)
        throw new Error(
          'Codebook server stopped while starting its chat connection. Run Codebook: Start Agent Server to start it.',
        )
      notifyMcpDefinitions()
      offerReloadAfterServerRestart(server)
      return server.descriptorPath
    } finally {
      if (starting === attempt) starting = undefined
    }
  }
  /**
   * Runs one change of a connection descriptor after every one queued before it: the Devin rewrite of {@link markDevinChatDescriptor} and the removal at a stop, so a stop between a rewrite's read and its write can never be followed by a write that brings the stopped instance's descriptor back, and counts each turn as it starts ({@link descriptorTurns}).
   * @param task - What the turn does.
   * @param changesDescriptor - `false` for a turn that touches no descriptor ({@link idleMark}), so a late mark does not take it for a change and read the setup again.
   * @returns What the turn answers.
   * @example await inDescriptorQueue(async () => unlink(path))
   */
  const inDescriptorQueue = <Value>(
    task: () => Promise<Value>,
    changesDescriptor = true,
  ): Promise<Value> => {
    const result = descriptorQueue.then(() => {
      if (changesDescriptor) descriptorTurns += 1
      return task()
    })
    descriptorQueue = result.catch(() => {})
    return result
  }
  /** Takes this window's MCP server registration out of Cursor, when there is one; called by {@link stop} and by the removal of the managed Cursor skill. @example unregisterCursorServer() // a second call does nothing */
  const unregisterCursorServer = (): void => {
    if (!registeredCursorServer) return
    vscode.cursor?.mcp?.unregisterServer(registeredCursorServer)
    registeredCursorServer = undefined
  }
  /** Waits for a start that is still under way, so that {@link stop} can end the server it brings; nothing after a failed start or without one. @example const target = running ?? (await settledStart()) */
  const settledStart = (): Promise<typeof running> | undefined =>
    starting?.catch(() => undefined)
  /** The mark this window leaves for the chat's bridge while AI chat is not set up for its folder. */
  const idleMark = keepIdleMark({
    editor: vscode,
    agentDir: join(context.globalStorageUri.fsPath, AGENT_STORAGE_DIRECTORY),
    folder: () => (isExtensionStopping ? undefined : currentWorkspaceOrNone()),
    isWithoutSetup: () => !running && !setupMatchesCurrentWorkspace(),
    inTurn: (change) => inDescriptorQueue(change, false),
  })
  context.subscriptions.push(...idleMark.disposables)
  /**
   * Stops this window's agent server: closes its endpoint, takes the reader's final checkpoint, then takes back its registration and its descriptor; called by {@link stop}, which runs one stop at a time.
   * @throws At once, the failure of a close that did not release the server, which this window then still owns; after every other step, the failure of a close that released it and that of the reader's checkpoint.
   * @example await stopRunningServer() // nothing happens without a server
   */
  const stopRunningServer = async (): Promise<void> => {
    const target = running ?? (await settledStart())
    if (!target) return
    hasStoppedServer = true
    let finalizationError: unknown
    try {
      await target.endpoint.close()
    } catch (error) {
      // Keep ownership when physical release failed; a persistence-only failure can retire the closed endpoint.
      if (!target.endpoint.resourcesReleased) throw error
      finalizationError = error
    }
    // The final reader checkpoint must be taken after runtime/explanation shutdown, not the last polling tick.
    try {
      await reader?.retire(target.service)
    } catch (error) {
      finalizationError ??= error
    }
    unregisterCursorServer()
    // This unique descriptor belongs only to the stopped instance, never to another window; queued after any rewrite of it, and the instance counts as stopped inside the queue.
    await inDescriptorQueue(async () => {
      await unlink(target.descriptorPath).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      target.environment.dispose()
      if (running === target) running = undefined
    })
    void idleMark.update()
    notifyMcpDefinitions()
    if (finalizationError) throw finalizationError
  }
  const stop = async (): Promise<void> => {
    const attempt = (stopping ??= stopRunningServer())
    try {
      await attempt
    } finally {
      if (stopping === attempt) stopping = undefined
    }
  }
  /**
   * Clears this window's saved AI chat setup for a change of the workspace's folders, in its turn of {@link inSavedSetupQueue}, so a Devin take-back's restore that started before it never lands after it, and a setup asked for after it lands after it; called first by {@link replaceReadersAfterFolderChange}, which does not wait for it, so a write that storage does not answer never holds the stop of the old folder's server, the new readers or the next start. Until the clear settled, the saved setup reads as cleared ({@link savedSetupNow}).
   * @returns Reads the clear's failure for the handling's notice once the handling's other steps ran: the failure when the clear failed by then, none when it ended or still waits; a clear that fails after that read is told in a notice of its own.
   * @example const clearFailures = clearSavedSetupForFolderChange(); await stop(); const failures = [...clearFailures()]
   */
  const clearSavedSetupForFolderChange =
    (): (() => FolderChangeCleanupFailure[]) => {
      let failure: FolderChangeCleanupFailure | undefined
      let isRead = false
      // Counted at once and until its write settled, inside its turn: the writes queued after it start only then.
      pendingFolderClears += 1
      void inSavedSetupQueue(async () => {
        try {
          await context.workspaceState.update('codebook.aiChatSetup', undefined)
        } finally {
          pendingFolderClears -= 1
        }
      }).catch((thrown: unknown) => {
        failure = { step: 'chat-setup', thrown }
        // The handling's notice was shown without it: this failure gets its own.
        if (isRead)
          void showNotice('error', folderChangeCleanupNotice([failure]))
      })
      return (): FolderChangeCleanupFailure[] => {
        isRead = true
        return failure ? [failure] : []
      }
    }
  /**
   * Handles one change of the workspace's folders: clears the saved AI chat setup, stops the agent server, closes both readers and the DeepWiki reader, and makes both readers anew; called by the folders' listener, one change after the one before it.
   * The clear of the saved setup is queued first and not waited for ({@link clearSavedSetupForFolderChange}). Every step runs whatever the step before it did. A step that threw used to end the handling: after a stop or a Repository Wiki reader that failed, that reader stayed in its variable, disposed, so every later start failed with "Repository reader is disposed.", and the Study reader of the folders that were left stayed in use. The failures are told together in one notice ({@link folderChangeCleanupNotice}).
   * A server whose resources could not be released is still owned afterwards and keeps waiting for Stop Agent Server, which retires it on the Study reader made here.
   * @returns Nothing, and it does not reject: a failed step is in the notice.
   * @example replacingReaders = (replacingReaders ?? Promise.resolve()).then(replaceReadersAfterFolderChange)
   */
  const replaceReadersAfterFolderChange = async (): Promise<void> => {
    const failures: FolderChangeCleanupFailure[] = []
    /** Runs one step and keeps what it threw for the notice, so that the steps after it run all the same. */
    const attempt = async (
      step: FolderChangeCleanupStep,
      run: () => unknown,
    ): Promise<void> => {
      try {
        await run()
      } catch (thrown) {
        failures.push({ step, thrown })
      }
    }
    // In the queue of the Devin setup's writes, so a take-back's restore that started before it never lands after it; not waited for, so a write that storage does not answer never holds the stop and the new readers.
    const clearFailures = clearSavedSetupForFolderChange()
    const closingWikiReader = deepWikiReader
    deepWikiReader = undefined
    try {
      await stop()
    } catch (thrown) {
      // A server that is still owned could not release its resources; any other failure of the stop left no server behind.
      failures.push({
        step: running ? 'server-still-owned' : 'server-stopped',
        thrown,
      })
    }
    const closingRepositoryReader = repositoryReader
    await attempt('repository-reader', () => closingRepositoryReader?.dispose())
    // A reader whose dispose threw is disposed all the same and refuses every use, so it is replaced like one whose dispose ended.
    repositoryReader = undefined
    const closingStudyReader = reader
    await attempt('study-reader', async () => {
      // What the reader could not save is taken before its dispose, so a dispose that throws loses none of it.
      unsavedStudies.push(
        ...(closingStudyReader?.releaseUnsavedStudies() ?? []),
      )
      await closingStudyReader?.dispose()
    })
    reader = undefined
    // The new Study reader is made at once, as at activation: it registers its views again and shows what still waits to be saved.
    await attempt('new-readers', () => {
      workspace()
      repository()
    })
    await attempt('wiki-reader', () => closingWikiReader?.close())
    void idleMark.update()
    // The clear of the saved setup comes first, as it was asked for first.
    const settledFailures = [...clearFailures(), ...failures]
    // The notice stays until the learner closes it, so it is not waited for.
    if (settledFailures.length)
      void showNotice('error', folderChangeCleanupNotice(settledFailures))
  }
  /** Stops the server because the learner or the closing window asked for it, and counts that for a start that waits ({@link awaitReplacedReaders}); the stop a change of the workspace's folders makes on its own way is not counted. Called by Stop Agent Server and by the extension's shutdown. @example registerCommand('codebook.stopAgentServer', stopOnRequest) */
  const stopOnRequest = (): Promise<void> => {
    stopsAskedFor += 1
    return stop()
  }
  /** Starts the server because the learner ran Start Agent Server, and counts that for an Antigravity setup whose own start may be the same start, so its take-back leaves that server running ({@link takeBackAntigravitySetup}); every other start (the reconnect, a setup, the connection copy) is not counted. Called by Start Agent Server. @example registerCommand('codebook.startAgentServer', startOnRequest) */
  const startOnRequest = (): ReturnType<typeof start> => {
    startsAskedFor += 1
    return start()
  }
  /** Says whether Start Agent Server was run since a count of `startsAskedFor` was read; read through a function so a comparison after an awaited start sees the later value. @param startsAskedBefore - {@link startsAskedFor} when the start began. @example if (hasStartBeenAskedSince(startsAskedBefore)) return */
  const hasStartBeenAskedSince = (startsAskedBefore: number): boolean =>
    startsAskedFor !== startsAskedBefore
  const connect = async (): Promise<void> => {
    const descriptorPath = await start()
    const descriptor = JSON.parse(await readFile(descriptorPath, 'utf8'))
    await vscode.env.clipboard.writeText(
      JSON.stringify(
        {
          mcpServers: {
            codebook: {
              type: 'http',
              url: descriptor.url,
              headers: { Authorization: `Bearer ${descriptor.token}` },
            },
          },
        },
        null,
        2,
      ),
    )
    void showNotice(
      'information',
      'Codebook connection copied. This credential grants access to the selected workspace; recopy after restart.',
    )
  }
  /**
   * Refuses a Cursor MCP registration once its server stopped or was replaced, or once Cursor setup removal began.
   *
   * Called by {@link registerCursorConnection} and {@link registerCursorBridge} after each awaited step, before the next one touches Cursor's shared catalog.
   *
   * @param server - The server the registration was started for.
   * @throws When that server no longer runs, a stop began, or Cursor setup is being removed.
   * @example
   * assertCursorRegistrationCurrent(server) // throws "Codebook server or Cursor setup changed before MCP registration. …" after a stop
   */
  const assertCursorRegistrationCurrent = (server: Running): void => {
    if (running !== server || stopping || cursorRemoving)
      throw new Error(
        `Codebook server or Cursor setup changed before MCP registration. Run ${SET_UP_AI_CHAT_COMMAND} again.`,
      )
  }
  /** Reads the machine-local user opt-in for following verified user-owned ancestor directory symlinks strictly inside `$HOME` during managed skill operations (local windows only; remote extension hosts ignore desktop consent). */
  const skillDeploymentOptions = (): SkillDeploymentOptions => ({
    allowHomeDirectorySymlinks:
      !vscode.env?.remoteName &&
      readAllowHomeSkillDirectorySymlinks(
        vscode.workspace.getConfiguration?.('codebook'),
      ),
  })
  /** Finds the external Node.js 24 or later the learner's `codebook.nodeExecutable` setting names (`node` on PATH by default), which the Cursor bridge and the Claude Code and Antigravity launchers run on. @example await resolveConfiguredNode() // => '/usr/local/bin/node' */
  const resolveConfiguredNode = (): Promise<string> =>
    resolveExternalNodeExecutable(
      vscode.workspace
        .getConfiguration('codebook')
        .get<string>('nodeExecutable', 'node'),
    )
  /**
   * Finds the Node.js Cursor starts Codebook's bridge with, for a setup and for the registration at a window's start; called by {@link performSetupAiChat} and {@link registerCursorBridge}.
   * @throws With {@link missingNodeSentence}, in place of the lookup's own text (`spawn node ENOENT`).
   * @example await resolveCursorNode() // => '/usr/local/bin/node'
   */
  const resolveCursorNode = (): Promise<string> =>
    resolveConfiguredNode().catch((error: unknown) => {
      throw new Error(
        nodeFailureSentenceOf(error, missingNodeSentence('Cursor', 'Cursor')),
      )
    })
  /**
   * Registers this server's stdio bridge in Cursor under the server's instance name, replacing this window's earlier registration.
   *
   * Called by {@link registerCursorConnection} when the window's registered name differs from the current server's.
   *
   * @param cursorMcp - Cursor's MCP registration API.
   * @param server - The server whose private descriptor the bridge reads.
   * @param name - The registration name, `codebook-<instance id>`.
   * @param validatedNodeExecutable - The Node executable setup already validated; resolved from `codebook.nodeExecutable` when absent.
   * @throws When the shared skill fails its check, or the server or Cursor setup changed meanwhile.
   * @example
   * await registerCursorBridge(cursorMcp, server, 'codebook-1f2e', '/usr/local/bin/node') // Cursor lists codebook-1f2e
   */
  const registerCursorBridge = async (
    cursorMcp: CursorMcpApi,
    server: Running,
    name: string,
    validatedNodeExecutable: string | undefined,
  ): Promise<void> => {
    const nodeExecutable =
      validatedNodeExecutable ?? (await resolveCursorNode())
    await verifyManagedCursorSkill(
      context.extensionPath,
      context.globalStorageUri.fsPath,
      undefined,
      skillDeploymentOptions(),
    )
    assertCursorRegistrationCurrent(server)
    if (registeredCursorServer)
      cursorMcp.unregisterServer(registeredCursorServer)
    // Cursor's installed HTTP integration omits configured headers; a local stdio child reads only this window's private descriptor.
    cursorMcp.registerServer({
      name,
      server: {
        command: nodeExecutable,
        args: [
          join(context.extensionPath, 'dist/cursorMcpBridge.js'),
          server.descriptorPath,
        ],
        env: {},
      },
    })
    registeredCursorServer = name
  }
  /**
   * Undoes a Cursor registration whose catalog refresh was followed by a failed skill check: unregisters that name and, unless the skill is back, retires this refresh's catalog.
   *
   * Called by {@link registerCursorConnection} when the check after its catalog refresh fails; the caller then rethrows that check's error.
   *
   * @param cursorMcp - Cursor's MCP registration API.
   * @param name - The registration name this attempt used.
   * @param refreshId - The id {@link refreshCursorMcpCatalog} returned for this refresh, if it wrote one.
   * @throws When the owned catalog's cleanup fails, with a repair sentence that replaces the check's error.
   * @example
   * await retireFailedCursorRefresh(cursorMcp, 'codebook-1f2e', 'refresh-7') // Cursor no longer lists codebook-1f2e
   */
  const retireFailedCursorRefresh = async (
    cursorMcp: CursorMcpApi,
    name: string,
    refreshId: string | undefined,
  ): Promise<void> => {
    if (registeredCursorServer === name) {
      cursorMcp.unregisterServer(name)
      registeredCursorServer = undefined
    }
    // A different window may have removed the skill and catalog before this refresh recreated the empty file.
    try {
      await verifyManagedCursorSkill(
        context.extensionPath,
        context.globalStorageUri.fsPath,
        undefined,
        skillDeploymentOptions(),
      )
    } catch {
      // A newer setup changes the receipt generation, so only this failed refresh may be retired.
      try {
        if (refreshId)
          await removeOwnedCursorMcpCatalog(
            context.globalStorageUri.fsPath,
            undefined,
            refreshId,
          )
      } catch (cleanupError) {
        throw new Error(
          `Cursor skill changed and its owned MCP catalog cleanup is incomplete. Run ${SET_UP_AI_CHAT_COMMAND} to repair the connection.`,
          { cause: cleanupError },
        )
      }
    }
  }
  /** Shares a current-server registration across simultaneous starts and refuses a retired descriptor after Node validation. @example await registerCursorConnection() */
  const registerCursorConnection = (
    validatedNodeExecutable?: string,
  ): Promise<void> => {
    if (cursorRemoving)
      throw new Error(
        `Codebook Cursor setup was removed while its connection was starting. Run ${SET_UP_AI_CHAT_COMMAND} again.`,
      )
    const server = running
    if (!server)
      throw new Error(
        `Codebook server is not running. Run ${SET_UP_AI_CHAT_COMMAND} again.`,
      )
    const cursorMcp = vscode.cursor?.mcp
    if (!cursorMcp?.registerServer)
      throw new Error(
        `This Cursor version does not expose MCP registration to Codebook. Update Cursor, then run ${SET_UP_AI_CHAT_COMMAND} again. For an external MCP client, run Codebook: Start Agent Server and Codebook: Copy Agent Connection.`,
      )
    const previous = cursorRegistration
    if (previous?.server === server) return previous.attempt
    const attempt = (async () => {
      // A newer server waits for any older registration to finish before touching Cursor's shared catalog.
      if (previous) await previous.attempt.catch(() => {})
      assertCursorRegistrationCurrent(server)
      // Another Cursor window may remove the shared skill while this window starts its server.
      await verifyManagedCursorSkill(
        context.extensionPath,
        context.globalStorageUri.fsPath,
        undefined,
        skillDeploymentOptions(),
      )
      assertCursorRegistrationCurrent(server)
      const name = `codebook-${server.service.instanceId}`
      const newlyRegistered = registeredCursorServer !== name
      if (newlyRegistered)
        await registerCursorBridge(
          cursorMcp,
          server,
          name,
          validatedNodeExecutable,
        )
      let refreshId: string | undefined
      try {
        refreshId = await refreshCursorMcpCatalog(
          context.globalStorageUri.fsPath,
        )
      } catch (error) {
        // Unregister a freshly registered bridge when catalog refresh fails (for example on a symlinked ~/.cursor) so setup leaves no dangling Cursor MCP server.
        if (newlyRegistered && registeredCursorServer === name) {
          registeredCursorServer = undefined
          cursorMcp.unregisterServer?.(name)
        }
        throw error
      }
      try {
        await verifyManagedCursorSkill(
          context.extensionPath,
          context.globalStorageUri.fsPath,
          undefined,
          skillDeploymentOptions(),
        )
      } catch (error) {
        await retireFailedCursorRefresh(cursorMcp, name, refreshId)
        throw error
      }
    })()
    cursorRegistration = { server, attempt }
    return attempt.finally(() => {
      if (cursorRegistration?.attempt === attempt)
        cursorRegistration = undefined
    })
  }
  /** Refuses a setup after explicit removal begins, including when an awaited deployment or server start resumes. @example assertCursorSetupAvailable() */
  const assertCursorSetupAvailable = (): void => {
    if (cursorRemoving)
      throw new Error(
        `Codebook Cursor setup was removed while starting. Run ${SET_UP_AI_CHAT_COMMAND} again.`,
      )
  }
  /**
   * Checks the skill files of VS Code's installation ({@link checkInstalledSkill}) before its setup starts the server, and ends the setup when the server was asked to stop meanwhile, as {@link awaitReplacedReaders} ends a start that waited.
   * A stop asked for during the check finds nothing running, so it cannot end the setup itself: gone on with, the setup would bring up a server after the learner stopped it, or in a window that is closing. Called by {@link performSetupAiChat} in VS Code.
   * @throws The check's refusal, or when Stop Agent Server was run or the window began to close during the check.
   * @example await checkInstalledSkillUnlessStopped()
   */
  const checkInstalledSkillUnlessStopped = async (): Promise<void> => {
    const stopsAskedBefore = stopsAskedFor
    await checkInstalledSkill(context.extensionPath)
    if (stopsAskedFor !== stopsAskedBefore)
      throw new Error(
        "Codebook server was not started: a stop was asked for while the setup checked Codebook's installed skill. Run Codebook: Start Agent Server to start it.",
      )
  }
  const performSetupAiChat = async (): Promise<void> => {
    requireWorkspace()
    const cursorNodeExecutable = isCursorHost
      ? await resolveCursorNode()
      : undefined
    if (isCursorHost) {
      assertCursorSetupAvailable()
      await deployCursorSkill(
        context.extensionPath,
        context.globalStorageUri.fsPath,
        undefined,
        skillDeploymentOptions(),
      )
      assertCursorSetupAvailable()
    } else if (!vscode.lm?.registerMcpServerDefinitionProvider)
      throw new Error(
        'This VS Code version cannot register the Codebook MCP provider. Update VS Code.',
      )
    // Copilot Chat reads the skill where it is installed, so setup checks the files that skill sends a chat to before anything starts.
    else await checkInstalledSkillUnlessStopped()
    await start()
    if (isCursorHost) {
      assertCursorSetupAvailable()
      await registerCursorConnection(cursorNodeExecutable)
      assertCursorSetupAvailable()
    }
    if (!running)
      throw new Error(
        `Codebook server is not running. Run ${SET_UP_AI_CHAT_COMMAND} again.`,
      )
    const setupCursorServer = isCursorHost ? registeredCursorServer : undefined
    const setupWorkspace = running.endpoint.descriptor.workspace
    // In the queue of the saved setup's writes, so a folder change's clear asked for before it never lands after it.
    await writeSavedSetup(() => ({ workspace: setupWorkspace }))
    if (isCursorHost) {
      try {
        assertCursorSetupAvailable()
        await verifyManagedCursorSkill(
          context.extensionPath,
          context.globalStorageUri.fsPath,
          undefined,
          skillDeploymentOptions(),
        )
        assertCursorSetupAvailable()
      } catch (error) {
        // A different Cursor window may have removed the shared skill during the persisted setup write.
        await writeSavedSetup(() => undefined)
        if (setupCursorServer && registeredCursorServer === setupCursorServer) {
          vscode.cursor?.mcp?.unregisterServer(setupCursorServer)
          registeredCursorServer = undefined
        }
        throw error
      }
    }
    notifyMcpDefinitions()
    void showNotice(
      'information',
      aiChatReadyMessage(isCursorHost ? 'cursor' : 'vscode'),
    )
  }
  /** Refuses a Devin Desktop setup once its removal begins, also when an awaited deployment or server start resumes. @example assertDevinSetupAvailable() */
  const assertDevinSetupAvailable = (): void => {
    if (devinRemoving)
      throw new Error(
        `Codebook Devin Desktop setup was removed while starting. Run ${SET_UP_AI_CHAT_COMMAND} again.`,
      )
  }
  /** Refuses a Devin Desktop setup whose checked server stopped, was replaced or no longer serves the setup's workspace (Stop Agent Server, a folder change) while the entry was written and the descriptor marked. @param server - The instance the setup checked. @throws With a retry sentence, so the setup goes through its rollback. @example assertDevinSetupServerStands(server) */
  const assertDevinSetupServerStands = (server: Running): void => {
    if (
      running !== server ||
      stopping ||
      !server.endpoint.listening ||
      !setupMatchesCurrentWorkspace()
    )
      throw new Error(DEVIN_SETUP_SERVER_CHANGED_SENTENCE)
  }
  /** Refuses a Devin Desktop setup whose window changed its workspace folder while the final value was saved or the setup lock was released: the folder-change handling stops the server of the old folder, so a success would offer a reload that cannot connect the new folder; a server stopped in the same folder is no refusal (a reload recovers it). The saved value is cleared here too, because a commit that landed after the folder-change handling cleared it would leave the old folder's setup saved; that clear is a forward setup step under {@link runSetupStep}'s budget, so a storage that does not answer never holds the command: the clear goes on in the background (under the setup lock after the commit). Called by {@link setUpDevinChatLocked} after the commit and by {@link performDevinSetup} after the lock's release. @param onLapse - Hears the clear's lapse as a `setup` lapse naming `saved setup`. @throws With a retry sentence. @example await assertDevinSetupWorkspaceStands(onLapse) */
  const assertDevinSetupWorkspaceStands = async (
    onLapse: (lapse: DevinLapse) => void,
  ): Promise<void> => {
    if (setupMatchesCurrentWorkspace()) return
    await runSetupStep('saved setup', clearSavedDevinSetup, onLapse)
    throw new Error(DEVIN_SETUP_FOLDER_CHANGED_SENTENCE)
  }
  /**
   * Reads what a Devin Desktop or Antigravity setup is run for, when its command begins and before any wait: the folder the window serves and the count of folder changes it has seen.
   * @returns The invocation every later step of the setup compares with ({@link hasFolderChangedSince}).
   * @throws When the window has no workspace folder.
   * @example setupInvocationNow() // => { workspace: '/repo', folderGeneration: 0 }
   */
  const setupInvocationNow = (): SetupInvocation => ({
    workspace: requireWorkspace(),
    folderGeneration: workspaceFolderGeneration,
  })
  /**
   * Says whether this window changed its workspace folders since a setup's command ran: by the count of changes, so a folder that closed and opened again is a change too, and by the folder itself; called by {@link assertDevinSetupFolderUnchanged} and by {@link assertAntigravitySetupStands}.
   * @param invocation - The folder and the count of folder changes when the command ran.
   * @returns `true` once the window's folders changed since.
   * @example hasFolderChangedSince({ workspace: '/repo', folderGeneration: 0 }) // => false until a folder change
   */
  const hasFolderChangedSince = ({
    workspace,
    folderGeneration,
  }: SetupInvocation): boolean =>
    workspaceFolderGeneration !== folderGeneration ||
    currentWorkspaceOrNone() !== workspace
  /**
   * Refuses a Devin Desktop setup whose window changed its workspace folders since the command ran: a setup that went on would start, mark and save a setup for the folder now open, which the learner did not ask for; called by {@link setUpDevinChatLocked} before the server start, before the entry write, before the descriptor's mark and before the commit.
   * @param invocation - The folder and the count of folder changes when the command ran.
   * @throws With {@link DEVIN_SETUP_FOLDER_CHANGED_SENTENCE}; after the entry write the setup then takes back what it saved.
   * @example assertDevinSetupFolderUnchanged({ workspace: '/repo', folderGeneration: 0 })
   */
  const assertDevinSetupFolderUnchanged = (
    invocation: SetupInvocation,
  ): void => {
    if (hasFolderChangedSince(invocation))
      throw new Error(DEVIN_SETUP_FOLDER_CHANGED_SENTENCE)
  }
  /** Re-checks, after an awaited step of a Devin Desktop setup, that its removal has not begun and its checked server still stands; called by {@link setUpDevinChatLocked} after the receipts check and after the commit write. @param server - The instance the setup checked. @throws With a retry sentence, so the setup goes through its rollback. @example assertDevinSetupStillStands(checkedServer) */
  const assertDevinSetupStillStands = (server: Running): void => {
    assertDevinSetupAvailable()
    assertDevinSetupServerStands(server)
  }
  /** Builds the one `codebook` server entry of Devin Desktop's user MCP config: this installation's stdio bridge, given the folder of every window's private connection descriptor so that it picks its own window's instance; the entry holds no credential. @example devinMcpEntry('/usr/local/bin/node') // => { command: '/usr/local/bin/node', args: ['<extension>/dist/devinMcpBridge.js', '<storage>/agent'], env: {} } */
  const devinMcpEntry = (nodeExecutable: string): DevinMcpEntry => ({
    command: nodeExecutable,
    args: [
      join(context.extensionPath, 'dist/devinMcpBridge.js'),
      join(context.globalStorageUri.fsPath, AGENT_STORAGE_DIRECTORY),
    ],
    env: {},
  })
  /** Shows a notice whose Reload Window button reloads this window, because Devin Local and Antigravity's Agent panel load their MCP servers only when a window loads; not awaited, so a setup or removal ends without waiting for the learner. @example offerWindowReload('information', devinEntryRefreshedMessage(false)) */
  const offerWindowReload = (
    severity: NoticeSeverity,
    message: string,
  ): void => {
    void showNotice(severity, message, RELOAD_WINDOW_ACTION).then((choice) => {
      if (choice === RELOAD_WINDOW_ACTION)
        void vscode.commands.executeCommand(RELOAD_WINDOW_COMMAND)
    })
  }
  /** Offers the Reload Window button when this Devin Desktop or Antigravity window's agent server started again after a Stop Agent Server: the bridge Devin Local or the Agent panel started at the window load kept the stopped server's endpoint; not offered at the first start of the window. In Devin Desktop also not when the new instance's descriptor carries no `devinChat` mark (a window without chat setup, or a setup whose records are gone), or when the window's mark is off now (a removal or take-back takes it off, {@link isDevinMarkBeingTakenOff}, or took it off since the start). In Antigravity not without this window's saved setup, and not while a setup of this window runs, because its own end offers the reload. @param server - The instance that just started. @example offerReloadAfterServerRestart(server) */
  const offerReloadAfterServerRestart = (server: Running): void => {
    if (!hasStoppedServer) return
    const isDevinWindowSetUp =
      isDevinHost && server.devinChat && isDevinChatMarked
    const isAntigravityWindowSetUp =
      isAntigravityHost &&
      antigravitySetup === undefined &&
      setupMatchesCurrentWorkspace()
    if (!isDevinWindowSetUp && !isAntigravityWindowSetUp) return
    hasStoppedServer = false
    offerWindowReload(
      'information',
      isDevinWindowSetUp
        ? DEVIN_SERVER_RESTARTED_SENTENCE
        : ANTIGRAVITY_SERVER_RESTARTED_SENTENCE,
    )
  }
  /** Offers the Reload Window button once a late mark marked this Devin Desktop window: the bridge Devin Local started at the window load found the unmarked descriptor; also at the window's first start, unlike {@link offerReloadAfterServerRestart}, and not while a removal runs. When the setup was removed or changed meanwhile ({@link isSetupGoneAfterLateMark}), a reload starts a bridge that refuses it, so the notice names Set Up AI Chat instead and offers no reload. @param isSetupGone - Whether the bridge's own check after the mark found the setup removed or changed. @example offerDevinReloadAfterLateMark(false) */
  const offerDevinReloadAfterLateMark = (isSetupGone: boolean): void => {
    if (!isDevinHost || devinRemoving) return
    // Only Set Up AI Chat connects Devin Local to a setup removed after the late mark's read.
    if (isSetupGone) {
      void showNotice('information', DEVIN_LATE_MARK_SETUP_GONE_SENTENCE)
      return
    }
    offerWindowReload('information', DEVIN_LATE_MARK_SENTENCE)
  }
  /**
   * Whether the setup a late mark just marked this Devin Desktop window for is gone, as the bridge's own check of the marked descriptor and both records sees it ({@link checkDevinBridgeReceipts}): the late mark's read may have come before another window's removal, which never unmarks this window, and a reload then starts a bridge that refuses the removed setup. Called by {@link markDevinChatLate} once its late mark marked the window, before the decision settles, so the one notice says what a reload does.
   * @param server - The server the late mark marked.
   * @returns
   * - `true` when the check observed a removed or changed setup record (skill or MCP receipt) within {@link DEVIN_SETUP_FINAL_CHECK_MS};
   * - `false` when the setup stands, when the removal it saw is on this window's own descriptor (a stop or an unmark of this window, which changes no setup), or when the check had no answer by then (the read that marked the window decides).
   * @example await isSetupGoneAfterLateMark(server) // => true after another window removed the setup during the late mark's read
   */
  const isSetupGoneAfterLateMark = async (
    server: Running,
  ): Promise<boolean> => {
    const check = checkDevinBridgeReceipts(server.descriptorPath)
    const answer = (await settledWithin(check, DEVIN_SETUP_FINAL_CHECK_MS))
      ? await check
      : undefined
    // Only a record of the setup counts: a removal seen on this window's own descriptor is this window's stop or unmark.
    return answer?.answer === 'removed' && answer.path !== server.descriptorPath
  }
  /**
   * Whether a removal of this window, or the take-back of a failed setup or of an owed entry that takes the mark off, counts as taking the window's Devin mark off now ({@link devinMarkTakeOffs}): the server start's queue turn then leaves the in-memory mark off whatever it decided, and no mark, sync or late mark turns it on, because that run's own descriptor step rewrites the file after it; read by the server start's queue turn, {@link markDevinChatDescriptor}, {@link syncDevinChatDescriptor} and {@link isDevinSetupChanging}. A setup's forward steps are no such run: a server started during them keeps the mark it earns.
   * @returns `true` from the moment the removal was confirmed, or the take-back began, until the turn right before that run's own descriptor step, or until the run ended without reaching it.
   * @example isDevinMarkBeingTakenOff() // => true while Remove Devin Desktop Setup waits for the setup lock
   */
  const isDevinMarkBeingTakenOff = (): boolean => devinMarkTakeOffs.size > 0
  /**
   * Counts `run` as taking this window's Devin mark off from now on, and turns the in-memory mark off at once, before the run waits on any storage or lock, so the server refuses the Devin bridge meanwhile (it reads the mark per request); called by {@link removeDevinSetup} once the learner confirmed, by {@link revokeFailedSetupMark} and by {@link finishOwedDevinTakeBack} once it found an owed take-back.
   * @param run - The run that begins.
   * @example beginDevinMarkTakeOff('removal')
   */
  const beginDevinMarkTakeOff = (run: DevinMarkTakeOffRun): void => {
    devinMarkTakeOffs.add(run)
    isDevinChatMarked = false
  }
  /**
   * Stops counting `run` as taking the mark off, in a turn of {@link inDescriptorQueue} of its own queued right before the run's own descriptor step (nothing can be queued between the two), so that step decides the mark and a server start queued after it reads the setup as the run left it; called by the removal's descriptor step and by {@link syncRolledBackDescriptor}.
   * @param run - The run whose descriptor step is queued next.
   * @example handDevinMarkToDescriptorStep('removal'); await markDevinChatDescriptor(false)
   */
  const handDevinMarkToDescriptorStep = (run: DevinMarkTakeOffRun): void => {
    void inDescriptorQueue(async () => {
      devinMarkTakeOffs.delete(run)
    })
  }
  /**
   * Ends `run`'s take-off of the mark once the run settled: a run that ended before its own descriptor step (a removal refused by another window's lock, by an edited skill or by a setup's background work) took the mark off without rewriting the descriptor, so the window syncs its mark again from the receipts ({@link syncDevinChatDescriptor}); a run whose descriptor step came changes nothing here. Called by {@link removeDevinSetup} once its run settled.
   * @param run - The run that settled.
   * @example endDevinMarkTakeOff('removal')
   */
  const endDevinMarkTakeOff = (run: DevinMarkTakeOffRun): void => {
    // Its own descriptor step already decided the mark.
    if (!devinMarkTakeOffs.delete(run)) return
    void syncDevinChatDescriptor().catch(reportDescriptorUpdateFailure)
  }
  /**
   * Whether a Devin Desktop setup, its take-back, a removal of this window or the take-back of an owed entry that takes the mark off runs now, before or after its command answered: each of them decides the window's mark itself (the setup marks, the take-backs and the removal rewrite the descriptor), so a late mark waits for it to end ({@link afterDevinRunsSettled}) and offers no notice while it runs ({@link isLateMarkStillOn}); read by {@link isLateMarkTarget}, {@link isLateMarkWaitingForRun} and {@link isLateMarkStillOn}.
   * @returns `true` while such a run goes on.
   * @example isDevinSetupChanging() // => true while Set Up AI Chat runs
   */
  const isDevinSetupChanging = (): boolean =>
    devinRemoving ||
    devinSetup !== undefined ||
    devinBackgroundWork !== undefined ||
    isDevinMarkBeingTakenOff()
  /** Whether the late mark `lateMark` of `server` still goes on: it is the newest late mark of this window ({@link lateMarksScheduled}), its server is the one running now and no stop is under way; read by {@link isLateMarkTarget} and {@link isLateMarkWaitingForRun}. @param server - The server whose start or sync read answered late. @param lateMark - The number {@link markDevinChatLate} gave this late mark. @example isLateMarkCurrent(server, 1) // => false after Stop Agent Server */
  const isLateMarkCurrent = (server: Running, lateMark: number): boolean =>
    lateMark === lateMarksScheduled && running === server && !stopping
  /** Whether the mark a late mark gave `server` still stands once the bridge's check after it answered ({@link isSetupGoneAfterLateMark}, which can wait on storage for up to {@link DEVIN_SETUP_FINAL_CHECK_MS}): the late mark still goes on ({@link isLateMarkCurrent}), this window's mark is on, no setup, take-back, removal or take-off of the mark of this window runs ({@link isDevinSetupChanging}) and no setup of this window succeeded since the mark ({@link devinSetupsReady}); a stop, a newer late mark or a removal of this window during that check leaves the server's record and the notices as they are, a setup that succeeded meanwhile already said what the window needs, and a setup still running then ends with its own notice, so no Reload Window comes in the middle of it. Read by {@link markDevinChatLate} before it records the mark and offers its notice. @param server - The server the late mark marked. @param lateMark - The number {@link markDevinChatLate} gave this late mark. @param setupsReadyAtMark - {@link devinSetupsReady} when the late mark marked the window. @example isLateMarkStillOn(server, 1, 0) // => false after Stop Agent Server during the bridge check */
  const isLateMarkStillOn = (
    server: Running,
    lateMark: number,
    setupsReadyAtMark: number,
  ): boolean =>
    isLateMarkCurrent(server, lateMark) &&
    isDevinChatMarked &&
    !isDevinSetupChanging() &&
    devinSetupsReady === setupsReadyAtMark
  /** Whether a late mark may still mark `server`: it still goes on ({@link isLateMarkCurrent}), no setup, take-back or removal of this window runs ({@link isDevinSetupChanging}), and this window's setup stands for its workspace; asked before the fresh read, after it and after the descriptor write. @param server - The server whose start or sync read answered late. @param lateMark - The number {@link markDevinChatLate} gave this late mark. @example isLateMarkTarget(server, 1) // => false after Stop Agent Server */
  const isLateMarkTarget = (server: Running, lateMark: number): boolean =>
    isLateMarkCurrent(server, lateMark) &&
    !isDevinSetupChanging() &&
    setupMatchesCurrentWorkspace()
  /** Whether a late mark that still goes on ({@link isLateMarkCurrent}) waits for a setup, take-back or removal of this window that runs now ({@link isDevinSetupChanging}) rather than ending: that run decides the mark itself, but one that ends without writing the descriptor (a setup refused at its Node check) leaves the decision to the late mark; a window marked meanwhile needs no late mark. @param server - The server whose start or sync read answered late. @param lateMark - The number {@link markDevinChatLate} gave this late mark. @example isLateMarkWaitingForRun(server, 1) // => true while Set Up AI Chat runs */
  const isLateMarkWaitingForRun = (
    server: Running,
    lateMark: number,
  ): boolean =>
    !isDevinChatMarked &&
    isLateMarkCurrent(server, lateMark) &&
    isDevinSetupChanging()
  /**
   * Waits, without reading storage, while the late mark waits for a run of this window ({@link isLateMarkWaitingForRun}): until no Devin Desktop setup, take-back or removal of this window runs, the window got marked, `server` is no longer the one running (a stop or a new start ends the wait, and the late mark then ends), or a newer late mark of this window took over ({@link lateMarksScheduled}); called by {@link markLateUntilAnswered} before each of its turns, because the run that ran a sync, or one started while a read of the late mark was in flight, may still be settling when that read answered.
   * Why polled: a setup or removal whose command answered at a lapse goes on as {@link devinBackgroundWork}, which keeps no promise of its run here.
   * Bound: none of its own, because a run that settles late (a setup refused at its Node check once storage answers) still leaves the mark to the late mark; behind a run whose storage call never returns it keeps one timer of {@link DEVIN_LATE_MARK_RUN_CHECK_MS}, reads no storage and holds no turn of {@link inDescriptorQueue}, until the server stops (Stop Agent Server, or {@link stop} at the window's {@link deactivate}), a new start replaces it, the window gets marked or a newer late mark takes over.
   * @param server - The server the late mark is for.
   * @param lateMark - The number {@link markDevinChatLate} gave this late mark.
   * @returns Whether it waited, so the late mark decides with a fresh read: an answer read before or during that run may be stale.
   * @example await afterDevinRunsSettled(server, 2) // => true once a setup that ran when it was called ended
   */
  const afterDevinRunsSettled = async (
    server: Running,
    lateMark: number,
  ): Promise<boolean> => {
    let hasWaited = false
    // Each check reads only this window's state; the late mark decides once no run of it is left.
    while (isLateMarkWaitingForRun(server, lateMark)) {
      hasWaited = true
      await delay(DEVIN_LATE_MARK_RUN_CHECK_MS)
    }
    return hasWaited
  }
  /**
   * What a turn of a late mark answers when the mark is not its to give now: it gave way, and decides again once the run of this window it waits for ended ({@link isLateMarkWaitingForRun}), or it ends because the window is marked, its server stopped or was replaced, a newer late mark took over, or the window's setup no longer stands for its workspace; called by {@link markLateInQueue}, also after a fresh read that found no standing setup or got no answer within its budget, so a run of this window that started during that read decides first.
   * @param server - The server whose start or sync read answered late.
   * @param lateMark - The number {@link markDevinChatLate} gave this late mark.
   * @param turn - The number of the turn ({@link descriptorTurns}).
   * @returns `{ isMarked: false, hasGivenWay, turn }`.
   * @example lateMarkSetAside(server, 1, 4) // => { isMarked: false, hasGivenWay: true, turn: 4 } while Set Up AI Chat runs
   */
  const lateMarkSetAside = (
    server: Running,
    lateMark: number,
    turn: number,
  ): LateMarkTurn => ({
    isMarked: false,
    hasGivenWay: isLateMarkWaitingForRun(server, lateMark),
    turn,
  })
  /**
   * Reads the descriptor's fields for one turn of a late mark: the answer of the read the previous turn started, when that turn came right before this one, else a fresh read ({@link readFieldsAtStart}); called by {@link markLateInQueue}.
   * @param earlier - The own answer of the fresh read an earlier turn started, and that turn's number.
   * @param turn - This turn's number.
   * @returns The fields to decide with, or the read that is still in flight.
   * @example await fieldsForLateMark({ fields, turn: 3 }, 4) // => { fields }
   */
  const fieldsForLateMark = async (
    earlier: { fields: DevinChatFields | undefined; turn: number } | undefined,
    turn: number,
  ): ReturnType<typeof readFieldsAtStart> =>
    earlier?.fields && earlier.turn === turn - 1
      ? { fields: earlier.fields }
      : readFieldsAtStart()
  /**
   * Marks the descriptor of `server` in its turn of {@link inDescriptorQueue} when a fresh read ({@link readFieldsAtStart}, bounded by its own deadline), or the late answer of the fresh read its previous turn started, finds the setup standing; it writes nothing (and never renews the token) when the window is already marked or the mark is no longer its to give (a newer late mark of this window took over included), and it turns the in-memory mark on only while it still is, so a removal or take-back that took the mark off during the write keeps it off. Called by {@link markLateUntilAnswered}.
   * @param server - The server whose start or sync read answered late.
   * @param lateMark - The number {@link markDevinChatLate} gave this late mark.
   * @param earlier - The own answer of the fresh read an earlier turn started, which answered after its deadline, and that turn's number; it decides only when that turn was the one right before this one.
   * @returns
   * - `{ isMarked: true, turn }` when it marked the window;
   * - `{ isMarked: false, lateRead, lateFields, turn }` when the fresh read was still in flight at its own deadline, so nothing was decided yet;
   * - `{ isMarked: false, hasGivenWay: true, turn }` when a setup, take-back or removal of this window runs, so the mark is decided once it ended ({@link lateMarkSetAside}), also when it runs after a fresh read that found no standing setup or got no answer within its budget;
   * - `{ isMarked: false, hasGivenWay: false, turn }` otherwise: the mark is no longer its to give, or the fresh read found no standing setup or got no answer within its budget while no such run goes on.
   * @example await markLateInQueue(server, 1) // => { isMarked: true, turn: 4 }
   */
  const markLateInQueue = (
    server: Running,
    lateMark: number,
    earlier?: { fields: DevinChatFields | undefined; turn: number },
  ): Promise<LateMarkTurn> =>
    inDescriptorQueue(async (): Promise<LateMarkTurn> => {
      const turn = descriptorTurns
      // A window marked since its start (by its setup) already carries the mark and offered its reload; a newer late mark decides instead of this one; a run of this window decides first.
      if (isDevinChatMarked || !isLateMarkTarget(server, lateMark))
        return lateMarkSetAside(server, lateMark, turn)
      // The late mark's own read, answered after its deadline, decides only when no descriptor turn of this window came since the turn that started it; a turn means a stop, a start, a setup's mark, a removal's unmark or a sync may have changed what that read saw.
      const { fields, lateRead, lateFields } = await fieldsForLateMark(
        earlier,
        turn,
      )
      // A fresh read still in flight at its own deadline decides nothing yet; its own answer may decide in the next turn.
      if (lateRead) return { isMarked: false, lateRead, lateFields, turn }
      // A read that finds no standing setup, or no answer within its budget, ends the late mark, as a mark no longer its to give does, unless a run of this window started meanwhile: the run is asked about now, not when the read began up to its budget earlier.
      if (fields.devinChat !== true || !isLateMarkTarget(server, lateMark))
        return lateMarkSetAside(server, lateMark, turn)
      await writeSyncedDescriptor(
        server,
        true,
        fields.devinSetupInstallation,
        false,
      )
      // The write waited on storage: a removal, take-back, stop or folder change meanwhile keeps the in-memory mark off, and its own step rewrites the file.
      if (!isLateMarkTarget(server, lateMark))
        return lateMarkSetAside(server, lateMark, turn)
      isDevinChatMarked = true
      return { isMarked: true, turn }
    })
  /**
   * Gives `server` its late mark in turns of {@link markLateInQueue} until a read answers: a fresh read still in flight at its own deadline is waited for outside the descriptor queue; its own answer then decides in the next turn when no descriptor turn came between, otherwise a fresh read decides, so a storage that answers every read only after its deadline still marks the window after two reads while each read stays bounded inside the queue. A fresh read whose own late answer is no answer at all (or a failure) decides nothing either, and after {@link DEVIN_LATE_MARK_UNANSWERED_READS_MAX} of them the late mark ends with the window unmarked, so a storage that never answers in time does not hold the queue turn after turn for the whole run, unless a setup, take-back or removal of this window runs then, which it waits for first; the count is never reset, so one more such answer after that run ends the late mark unless another run goes on, and a valid late answer still decides in the next turn. Before each turn it waits, outside the queue too, while a setup, take-back or removal of this window runs ({@link afterDevinRunsSettled}), and a turn that finds one started meanwhile gives way to it; after such a wait a fresh read decides. Called by {@link markDevinChatLate} once the start's or the sync's late read settled.
   * @param server - The server whose start or sync read answered late.
   * @param lateMark - The number {@link markDevinChatLate} gave this late mark; a newer one takes over and this one ends at its next turn.
   * @returns Whether it marked the window: `false` also once {@link DEVIN_LATE_MARK_UNANSWERED_READS_MAX} fresh reads answered late with no answer while no setup, take-back or removal of this window ran then.
   * @example await markLateUntilAnswered(server, 1) // => true once a read found the setup standing
   */
  const markLateUntilAnswered = async (
    server: Running,
    lateMark: number,
  ): Promise<boolean> => {
    let earlier: Parameters<typeof markLateInQueue>[2]
    let answer: LateMarkTurn
    let unansweredReads = 0
    // A turn that waits for its read in flight, or that gave way to a run of this window, decides nothing yet; none of these waits holds a turn of the queue.
    do {
      // A run of this window may change the records (a take-back, a removal), so an answer read before it ended decides nothing.
      if (await afterDevinRunsSettled(server, lateMark)) earlier = undefined
      answer = await markLateInQueue(server, lateMark, earlier)
      earlier = undefined
      if (answer.lateRead) {
        await answer.lateRead.then(
          () => undefined,
          () => undefined,
        )
        // A late answer of "no answer" (or a failed read) falls back to a fresh read in the next turn, until the bound ends the late mark unmarked; only such an answer can reach the bound, so a valid late answer always reaches the next turn.
        const fields = await answer.lateFields?.catch(() => undefined)
        if (fields === undefined) {
          unansweredReads += 1
          // The bound ends the late mark only while no run of this window goes on; that run decides first, then a fresh read.
          if (
            unansweredReads >= DEVIN_LATE_MARK_UNANSWERED_READS_MAX &&
            !isLateMarkWaitingForRun(server, lateMark)
          )
            return false
        }
        earlier = { fields, turn: answer.turn }
      }
    } while (answer.lateRead || answer.hasGivenWay)
    return answer.isMarked
  }
  /**
   * Marks a Devin Desktop window's descriptor after its server start published it unmarked because the receipts read was still in flight at the start's deadline: once that read settled, whatever it answered, a fresh read decides ({@link markLateUntilAnswered}, which also waits for a fresh read still in flight at its own deadline and then decides on that read's own answer when no descriptor turn of this window came between), and a window marked then offers Reload Window once, or names Set Up AI Chat instead when the bridge's own check finds the setup gone by then ({@link isSetupGoneAfterLateMark}); called by {@link startServer}'s queue turn, once per start, and by {@link syncDevinChatDescriptor}, once per sync whose read was still in flight at its deadline.
   * A server stopped or replaced meanwhile, a setup removed meanwhile, a window already marked, or a window whose fresh reads answered late with no answer {@link DEVIN_LATE_MARK_UNANSWERED_READS_MAX} times (unless a setup, take-back or removal of this window runs then, which it waits for first) is left as it is and shows nothing, also when the stop, a newer late mark or this window's removal comes during the bridge check after the mark ({@link isLateMarkStillOn}), and a setup of this window that succeeds during that check, or still runs when it answers, is followed by its own notice alone; while a setup, take-back or removal of this window runs (the one that ran the sync included), the mark waits for it to end and then reads afresh ({@link afterDevinRunsSettled}), because a run that ends without rewriting the descriptor leaves the mark to it. Only the newest late mark of the window goes on ({@link lateMarksScheduled}): it reads afresh once its own late read settled, so it decides everything an older one would have.
   * @param server - The server that just started, or the one the sync rewrote.
   * @param lateRead - The read in flight at the deadline, or `undefined` when none was (nothing to wait for).
   * @example markDevinChatLate(server, lateRead)
   */
  const markDevinChatLate = (
    server: Running,
    lateRead: Promise<unknown> | undefined,
  ): void => {
    if (!lateRead) return
    // The newest late mark takes over: an older one of this window ends at its next turn instead of reading afresh in turns between this one's.
    lateMarksScheduled += 1
    const lateMark = lateMarksScheduled
    let isSetupGone = false
    let setupsReadyAtMark = 0
    void continueAfterLateRead(lateRead, async () => {
      const isMarked = await markLateUntilAnswered(server, lateMark)
      // Read before the bridge check: a setup that succeeds during it replaces the mark that check looks at.
      setupsReadyAtMark = devinSetupsReady
      // The read that marked may have come before another window's removal: the bridge's own check decides the notice before the decision settles.
      if (isMarked) isSetupGone = await isSetupGoneAfterLateMark(server)
      return isMarked
    }).then(
      (isMarked) => {
        // The bridge check may have waited on storage: a stop, a newer late mark, a removal of this window, or a setup of this window that runs or succeeded meanwhile gets no record and no notice from this mark.
        if (
          !isMarked ||
          !isLateMarkStillOn(server, lateMark, setupsReadyAtMark)
        )
          return
        server.devinChat = true
        offerDevinReloadAfterLateMark(isSetupGone)
      },
      (error: unknown) => {
        diagnostics.info(
          `Codebook could not mark this window for Devin Desktop after storage answered late: ${thrownMessage(error)}`,
        )
      },
    )
  }
  /** Runs one Devin Desktop setup, removal or activation refresh of the entry alone across every window of the user, under the lock of the folder `devin-setup` in Codebook's global storage (waited for a moment when another window holds it), so neither a removal nor a refresh lands between another window's entry write and that setup's end or take-back. @param bound - How long the taking of the lock may wait: a setup's or removal's ten seconds when left out; the activation refresh passes its shorter one ({@link DEVIN_REFRESH_LOCK_BOUND}). @example await underDevinLock(() => removeDevinSetupLocked()) */
  const underDevinLock = <Value>(
    operation: () => Promise<Value>,
    bound?: DevinSetupLockBound,
  ): Promise<Value> =>
    withDevinSetupLock(
      join(context.globalStorageUri.fsPath, DEVIN_SETUP_STORAGE_DIRECTORY),
      operation,
      bound?.wait,
      {
        acquireBudgetMs: bound?.acquireBudgetMs,
        onReleaseStalled: () =>
          diagnostics.info(DEVIN_SETUP_LOCK_RELEASE_STALLED_LINE),
      },
    )
  /** Runs one write of this window's saved AI chat setup after every one queued before it, as {@link inDescriptorQueue} does for the descriptor. @example await inSavedSetupQueue(async () => {}) */
  const inSavedSetupQueue = <Value>(
    task: () => Promise<Value>,
  ): Promise<Value> => {
    const result = savedSetupQueue.then(task)
    savedSetupQueue = result.catch(() => {})
    return result
  }
  /**
   * Writes this window's saved AI chat setup in its turn of {@link inSavedSetupQueue}, with the value `compute` gives when that turn comes, so the writes of a setup, its take-back, a removal and a folder change's clear land in the order they were asked for, whatever the editor's storage does; called by every setup and removal write of the saved setup, in Devin Desktop, VS Code and Cursor.
   * @param compute - Gives the value to save (`undefined` clears it), read when the write starts.
   * @param onSaved - Runs once the editor saved the value, still inside the write's turn, so the write queued next already sees what it did (an Antigravity setup counts its save, {@link antigravitySetupsSaved}); not run when the write failed.
   * @returns Resolves once the editor saved the value.
   * @throws The editor's write failure, for this write only: the writes queued after it still run.
   * @example await writeSavedSetup(() => ({ workspace: '/repo' }))
   */
  const writeSavedSetup = (
    compute: () => unknown,
    onSaved?: () => void,
  ): Promise<void> =>
    inSavedSetupQueue(async () => {
      await context.workspaceState.update('codebook.aiChatSetup', compute())
      onSaved?.()
      // A failed setup's take-back stops the server first and clears the setup here.
      void idleMark.update()
    })
  /** Puts this window's saved Devin Desktop setup back to what `compute` gives in the write's turn (cleared when it gives undefined); a failed write only goes to the Output, so the rollback or removal that called it goes on. @returns Whether the write succeeded. @example await saveDevinSetupAs(() => undefined, 'clear') */
  const saveDevinSetupAs = async (
    compute: () => unknown,
    action: 'clear' | 'restore',
  ): Promise<boolean> =>
    await writeSavedSetup(compute).then(
      () => true,
      (error: unknown) => {
        diagnostics.info(
          `Codebook could not ${action} this window's saved Devin Desktop setup: ${thrownMessage(error)}`,
        )
        return false
      },
    )
  /** Clears this window's saved Devin Desktop setup. @example await clearSavedDevinSetup() */
  const clearSavedDevinSetup = (): Promise<boolean> =>
    saveDevinSetupAs(() => undefined, 'clear')
  /** Marks (or unmarks) this window's connection descriptor for the Devin bridge, once the setup is saved or removed; it touches only the descriptor of the instance running when its turn in {@link inDescriptorQueue} comes (none after a stop), marks only while the setup stands ({@link devinChatField}), and turns the in-memory mark on only while no removal or take-back takes it off ({@link isDevinMarkBeingTakenOff}). @param checkedInstallationId - The installation id an explicit setup read just before queueing this mark; the mark carries it without reading the receipt again, so a receipt that became unreadable meanwhile cannot leave a mark without its id. Other callers leave it out. @example await markDevinChatDescriptor(true) */
  const markDevinChatDescriptor = (
    enabled: boolean,
    checkedInstallationId?: string,
  ): Promise<void> =>
    inDescriptorQueue(async () => {
      const target = running
      if (!target) return
      // One read decides the guard, the file's id and the in-memory mark: a removal between two reads cannot leave a mark without its id.
      const field: Awaited<ReturnType<typeof devinChatField>> =
        checkedInstallationId
          ? { devinChat: true, devinSetupInstallation: checkedInstallationId }
          : await devinChatField()
      if (enabled && field.devinChat !== true) return
      // An unmark clears the in-memory mark first, so the server refuses the bridge before the file is rewritten.
      isDevinChatMarked &&= enabled
      await setDescriptorDevinChat(
        target.descriptorPath,
        enabled,
        field.devinSetupInstallation,
      )
      // A removal confirmed meanwhile keeps the in-memory mark off; its own descriptor step rewrites the file.
      isDevinChatMarked ||= enabled && !isDevinMarkBeingTakenOff()
    })
  /** Rewrites the descriptor of `target` for the mark it earns; when `rotates`, the next token is only prepared, written with a removed mark, and the server switches to it (and the VS Code MCP client is told) once the file carries it, so a failed write leaves the server and the file on the old token. @example await writeSyncedDescriptor(running, false, undefined, true) */
  const writeSyncedDescriptor = async (
    target: NonNullable<typeof running>,
    isMarked: boolean,
    installationId: string | undefined,
    rotates: boolean,
  ): Promise<void> => {
    const rotation = rotates
      ? target.endpoint.prepareTokenRotation()
      : undefined
    const wroteToken = await setDescriptorDevinChat(
      target.descriptorPath,
      isMarked,
      installationId,
      rotation?.token,
    )
    if (!wroteToken) return
    rotation?.commit()
    notifyMcpDefinitions()
  }
  /** Sets the mark of the descriptor of the server running now to whether this window's setup stands at this moment, so a server that started during a failed setup (it read the half-saved setup) loses the mark, and one whose earlier setup still stands keeps it; it runs after the records are put back, or once a removal ended before its own descriptor step ({@link endDevinMarkTakeOff}), in the turn of {@link inDescriptorQueue}, and turns the in-memory mark on only while no other removal or take-back takes it off ({@link isDevinMarkBeingTakenOff}); a read still in flight at its deadline gets a late mark ({@link markDevinChatLate}), handed over before the rewrite, so a failed rewrite cannot drop it and the late mark can wait for the run that ran this sync while the rewrite still waits on storage; it decides once this window's runs ended, in a turn after this one. @param rotateWhenUnmarked - Rotates the server's bearer token when this rewrite removes a mark (the descriptor carried one and the window ends up unmarked), after the descriptor carries the new one, so every bridge that holds the old token (the one of an earlier build sends no Devin header) is refused; a normal removal leaves it out. @example await syncDevinChatDescriptor(true) */
  const syncDevinChatDescriptor = (rotateWhenUnmarked = false): Promise<void> =>
    inDescriptorQueue(async () => {
      const target = running
      if (!target) return
      // A read that gets no answer is asked again like at server start, so one moment of exhaustion does not take the mark of a setup that stands.
      const { fields: field, lateRead } = await readFieldsAtStart()
      const isMarked = field.devinChat === true
      // An unmark clears the in-memory mark before the file is rewritten; a mark sets it after.
      isDevinChatMarked &&= isMarked
      // Handed over before the rewrite, so a failed rewrite cannot drop it: the in-memory mark is already off, and only the late mark can give it back once storage answers; its turns come after this one.
      markDevinChatLate(target, lateRead)
      await writeSyncedDescriptor(
        target,
        isMarked,
        field.devinSetupInstallation,
        rotateWhenUnmarked && !isMarked,
      )
      // Another run that takes the mark off keeps it off; that run's own descriptor step decides.
      isDevinChatMarked ||= isMarked && !isDevinMarkBeingTakenOff()
    })
  /** The take-back's first step: puts this window's saved setup back to what it was before the run (a shared entry that stays `current` then still reconnects at the next window load), decided when the write's turn in {@link inSavedSetupQueue} comes: after a change of the workspace's folders since the run began it clears the value instead, because that setup belongs to a folder that closed, and says so in the Output; with the folder change's own clear in the same queue, either order ends with no saved setup. @param previousSetup - The saved setup from before the run. @param folderGeneration - {@link workspaceFolderGeneration} when the run began. @returns Whether the write succeeded; a failure went to the Output. @example await restoreSavedDevinSetup(undefined, 0) */
  const restoreSavedDevinSetup = (
    previousSetup: unknown,
    folderGeneration: number,
  ): Promise<boolean> =>
    saveDevinSetupAs(() => {
      if (workspaceFolderGeneration === folderGeneration) return previousSetup
      diagnostics.info(DEVIN_SETUP_NOT_RESTORED_LINE)
      return undefined
    }, 'restore')
  /** The take-back's entry step, only for an entry this setup installed (an updated or current entry is used by other windows): removes it while its receipt still names this setup's generation, so a newer setup's entry stays; once the removal answered, the record of the owed take-back goes ({@link recordTakeBackOwed}). Also run by {@link finishOwedDevinTakeBack}. @param generation - The generation the setup's entry write answered. @returns Whether the entry and its records are gone; a leftover or a failure went to the Output. @example await takeBackDevinEntry('g1') */
  const takeBackDevinEntry = (generation: string): Promise<boolean> =>
    removeManagedDevinMcpEntry(
      context.globalStorageUri.fsPath,
      undefined,
      undefined,
      { expectedGeneration: generation },
    ).then(
      async (removal) => {
        // The removal answered: nothing of this entry is owed any more, whatever it left; a removal that failed keeps the record for the next run.
        await clearOwedDevinTakeBack(context.globalStorageUri.fsPath).catch(
          (error: unknown) => {
            diagnostics.info(
              `Codebook could not delete its record of the Devin Desktop take-back it finished: ${thrownMessage(error)}`,
            )
          },
        )
        // A removal that resolved may still have left a receipt, a copy or an edited entry.
        const leftover = devinRollbackLeftoverLine(removal)
        if (leftover === undefined) return true
        diagnostics.info(leftover)
        return false
      },
      (cleanupError: unknown) => {
        diagnostics.info(
          `Codebook could not take back the Devin Desktop MCP entry this setup wrote: ${thrownMessage(cleanupError)}`,
        )
        return false
      },
    )
  /** Writes the Output line of a connection descriptor that a Devin removal, take-back or sync could not rewrite, so the step that called it goes on. @param error - What the rewrite threw. @example await syncDevinChatDescriptor().catch(reportDescriptorUpdateFailure) */
  const reportDescriptorUpdateFailure = (error: unknown): void => {
    diagnostics.info(
      `Codebook could not update this window's connection descriptor: ${thrownMessage(error)}`,
    )
  }
  /** The take-back's first step, only for an entry this setup installed: records that this entry is still to be taken back, before any other step waits on storage, so a reload, a crash or a closed window before the entry step ended leaves it to the next run ({@link finishOwedDevinTakeBack}). A failed write only goes to the Output and leaves the take-back complete, because the entry step still takes the entry back in this run; only a written record turns {@link isOwedTakeBackRecorded} on, so a refusal while the take-back waits never promises a reload that finishes it. @param generation - The generation the setup's entry write answered. @returns `true`, also after a failed write. @example await recordTakeBackOwed('g1') */
  const recordTakeBackOwed = (generation: string): Promise<boolean> =>
    recordOwedDevinTakeBack(context.globalStorageUri.fsPath, generation).then(
      () => {
        // The record is on disk: a reload from now on leaves this take-back to the next window load.
        isOwedTakeBackRecorded = true
        return true
      },
      (error: unknown) => {
        diagnostics.info(
          `Codebook could not record that the Devin Desktop MCP entry of this setup is still to be taken back, so a reload before the take-back ends leaves that entry: ${thrownMessage(error)}`,
        )
        return true
      },
    )
  /**
   * Finishes the take-back of a failed Devin Desktop setup that a reload, a crash or a closed window stopped before its entry step ended ({@link recordTakeBackOwed}): takes that entry back by the generation its record names, so a newer setup's entry stays, and writes one line to the Output. From the moment it finds the record until that take-back's descriptor step, the window's mark is off ({@link beginDevinMarkTakeOff}), so a server running or started meanwhile refuses the Devin bridge; that step then gives the window the mark its setup records still earn once the removal answered ({@link syncRolledBackDescriptor}): none when that entry's receipt went with it.
   * Run under the setup lock, first, by every Devin Desktop setup, removal and activation refresh, and once when a Devin Desktop window loads ({@link finishOwedDevinTakeBackAtLoad}), so no later run adopts or refreshes the failed setup's entry; a setup and a refresh go on only when it answers `none`.
   * @param onOwedFound - Hears that the first look found the record, before the take-back waits on storage; the activation refresh passes it ({@link refreshUnderDevinLock}), so a refresh that answers before that take-back ended reconnects nothing.
   * @returns What the last look found ({@link readOwedDevinTakeBack}), looked at again after a take-back it ran:
   * - `none` when no record stood, or the one that stood is gone after its entry's take-back
   * - `owed` when the record still stands (a failed removal keeps it)
   * - `unknown` when the record could not be read, which the Output names
   * @example await finishOwedDevinTakeBack() // => 'none'
   */
  const finishOwedDevinTakeBack = async (
    onOwedFound?: () => void,
  ): Promise<OwedDevinTakeBack['state']> => {
    const storageRoot = context.globalStorageUri.fsPath
    const firstLook = await readOwedDevinTakeBack(storageRoot)
    if (firstLook.state === 'owed') {
      onOwedFound?.()
      diagnostics.info(DEVIN_OWED_TAKE_BACK_LINE)
      // The failed setup's entry is served no more from now on, also by a server started while its removal waits on storage.
      beginDevinMarkTakeOff('owed take-back')
      await takeBackDevinEntry(firstLook.generation)
      await syncRolledBackDescriptor('owed take-back')
    }
    // Only a record that is gone now leaves no later run that takes out the entry this run keeps: a removal that failed keeps it, and so may a failed delete of the record.
    const lastLook =
      firstLook.state === 'owed'
        ? await readOwedDevinTakeBack(storageRoot)
        : firstLook
    if (lastLook.state === 'unknown')
      diagnostics.info(devinOwedTakeBackUnreadLine(lastLook.recordPath))
    return lastLook.state
  }
  /**
   * Finishes, once when a Devin Desktop window loads, a take-back that a reload, a crash or a closed window stopped ({@link finishOwedDevinTakeBack}), under the setup lock, so the window a reload opened takes that entry back even when it has no setup to reconnect; called by {@link activate}, which does not wait for it.
   * Another editor, a refused window (Windows, a remote) and a window without such a record take no lock.
   * @returns Nothing; a lock that stays held or a failure goes to the Output, and the record then stays for the next run.
   * @example void finishOwedDevinTakeBackAtLoad()
   */
  const finishOwedDevinTakeBackAtLoad = async (): Promise<void> => {
    if (
      !isDevinHost ||
      devinWindowRefusal(process.platform, vscode.env.remoteName)
    )
      return
    const owed = await readOwedDevinTakeBack(context.globalStorageUri.fsPath)
    if (owed.state !== 'owed') return
    await underDevinLock(finishOwedDevinTakeBack).catch((error: unknown) => {
      diagnostics.info(
        `Codebook could not finish the take-back of a failed Devin Desktop setup: ${thrownMessage(error)}`,
      )
    })
  }
  /** The last step of a take-back, of a failed setup or of an owed entry ({@link finishOwedDevinTakeBack}): gives the server running now, which may be one started during the setup or the take-back, the mark its restored setup earns; the take-back stops taking the mark off in the turn right before it ({@link handDevinMarkToDescriptorStep}). A descriptor that cannot be rewritten (for example an unreadable one) may still carry the mark the setup wrote, so the take-back is incomplete; the window's in-memory mark is already off ({@link revokeFailedSetupMark}), so the server refuses the Devin bridge meanwhile. A window left unmarked also gets a new token, so a bridge of an earlier build (no Devin header) is refused too. @param run - The take-back whose descriptor step this is. @returns Whether the descriptor was rewritten; a failure went to the Output. @example await syncRolledBackDescriptor('take-back') */
  const syncRolledBackDescriptor = (
    run: DevinMarkTakeOffRun,
  ): Promise<boolean> => {
    handDevinMarkToDescriptorStep(run)
    return syncDevinChatDescriptor(true).then(
      () => true,
      (error: unknown) => {
        reportDescriptorUpdateFailure(error)
        return false
      },
    )
  }
  /**
   * Takes back what a failed Devin Desktop setup saved, in three steps under one budget: the saved setup, the entry when this setup installed it, and the descriptor of the server running now; an entry this setup installed is first recorded as owed ({@link recordTakeBackOwed}), so the next run finishes a take-back that a reload stopped. The steps are never cut: once they outlast {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS}, `onLapse` names the one that waits, so the command can answer while the take-back goes on under the setup lock.
   * Called by {@link takeBackFailedDevinSetup} when a step after the entry write fails.
   * @param takeBack - What the run's entry write answered, the saved setup from before the run, and the folder generation when the run began.
   * @param onLapse - Hears the step that waits on storage when the budget passed.
   * @returns Whether every step took back what it should; each failure went to the Output.
   * @example
   * const isComplete = await rollBackDevinSetup({ entryWrite: { status: 'installed', path, generation: 'g1' }, previousSetup: undefined, folderGeneration: 0 }, () => {})
   */
  const rollBackDevinSetup = async (
    { entryWrite, previousSetup, folderGeneration }: DevinTakeBack,
    onLapse: (step: DevinStorageStep) => void,
  ): Promise<boolean> => {
    let isComplete = true
    // An entry this setup installed owes a record before a reload can leave the take-back to the next window load.
    isOwedTakeBackRecorded = entryWrite.status !== 'installed'
    /** One take-back step that keeps whether it took back everything; it never rejects, so the steps after it run. */
    const takeBackStep = (
      name: DevinStorageStep,
      run: () => Promise<boolean>,
    ): BudgetedStep<DevinStorageStep> => ({
      name,
      run: async (): Promise<void> => {
        isComplete = (await run()) && isComplete
      },
    })
    await runStepsWithinBudget(
      [
        // Recorded before any step waits: a reload or a closed window during the take-back leaves the entry to the next run.
        ...(entryWrite.status === 'installed'
          ? [
              takeBackStep('MCP entry', () =>
                recordTakeBackOwed(entryWrite.generation),
              ),
            ]
          : []),
        takeBackStep('saved setup', () =>
          restoreSavedDevinSetup(previousSetup, folderGeneration),
        ),
        // Only an entry this setup installed is taken back.
        ...(entryWrite.status === 'installed'
          ? [
              takeBackStep('MCP entry', () =>
                takeBackDevinEntry(entryWrite.generation),
              ),
            ]
          : []),
        // Any server running now may have read the half-saved setup, not only the one the setup checked.
        takeBackStep('descriptor', () => syncRolledBackDescriptor('take-back')),
      ],
      DEVIN_SETUP_ROLLBACK_BUDGET_MS,
      onLapse,
    )
    return isComplete
  }
  /** Takes the Devin mark of a failed setup off this window at once, before any take-back step waits on storage, so its server refuses the Devin bridge meanwhile (the server reads the mark per request), also a server that starts before the take-back's descriptor step ({@link beginDevinMarkTakeOff}, ended by {@link syncRolledBackDescriptor}, which the take-back always runs); a mark of a previous setup that still stands for this workspace stays, unless the failed run installed the entry, which the take-back removes. Called first by {@link takeBackFailedDevinSetup}. @param entryWrite - What the setup's entry write answered. @example revokeFailedSetupMark(entryWrite) */
  const revokeFailedSetupMark = (entryWrite: DevinEntryWrite): void => {
    // The run is over: the provisional value now reads as the setup before it, even while the restore write waits or after it failed.
    isDevinRunProvisional = false
    // An earlier setup that stands, whose entry this run did not install, keeps its mark.
    if (setupMatchesCurrentWorkspace() && entryWrite.status !== 'installed')
      return
    beginDevinMarkTakeOff('take-back')
  }
  /**
   * Takes back a failed Devin Desktop setup and words what the command answers; called by the catch of {@link setUpDevinChatLocked}, which awaits it, so the setup lock stays held until the take-back settled.
   * When the take-back outlasts its budget, `onLapse` hears the step that waits and the failure's sentence (none when it names the receipt), so the command answers then; the bounded look at the receipt below still runs, because the setup's late warning ({@link reportLateDevinFailure}) shows the sentence it picks.
   * @param error - What the failed step threw.
   * @param takeBack - What the run's entry write answered, the saved setup from before the run, and the folder generation when the run began.
   * @param onLapse - Hears the take-back's lapse.
   * @returns The error the setup ends with: the original one, or one that names an incomplete take-back or a retry instead of a repair of a deleted receipt.
   * @example throw await takeBackFailedDevinSetup(error, { entryWrite, previousSetup: undefined, folderGeneration: 0 }, onLapse)
   */
  const takeBackFailedDevinSetup = async (
    error: unknown,
    takeBack: DevinTakeBack,
    onLapse: (lapse: DevinLapse) => void,
  ): Promise<unknown> => {
    revokeFailedSetupMark(takeBack.entryWrite)
    const reason = thrownMessage(error)
    const receiptPath = join(
      context.globalStorageUri.fsPath,
      'devin-mcp',
      'receipt.json',
    )
    const isRolledBack = await rollBackDevinSetup(takeBack, (step) => {
      // A sentence that names the receipt may ask to repair a file the take-back deletes, so the command then names the pending step alone.
      onLapse({
        kind: 'take-back',
        step,
        reason: reason.includes(receiptPath) ? undefined : reason,
      })
    })
    // A repair instruction for a receipt the rollback deleted would ask for a file that is gone; the look is bounded, and it runs also after a lapse, whose late warning shows this sentence.
    const sentence = await devinRefusalAfterRollback(reason, receiptPath)
    // A rollback that failed in part says where its reasons are.
    if (!isRolledBack)
      return new Error(
        `${sentence} ${DEVIN_SETUP_ROLLBACK_INCOMPLETE_SENTENCE}`,
      )
    return sentence === reason ? error : new Error(sentence)
  }
  /**
   * Runs one forward step of a Devin Desktop setup (the skill's deployment, the server start's descriptor, the entry's write, both writes of the saved setup, the final skill check, the descriptor's mark, the saved setup's clear after a folder change) under {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS}: a step that storage does not answer is never cut, but `onLapse` names it, so the command answers while the setup goes on under the setup lock; called by {@link setUpDevinChatLocked} and {@link assertDevinSetupWorkspaceStands}.
   * @param step - The step as the pending sentence names it.
   * @param run - The step's work.
   * @param onLapse - Hears the lapse as a `setup` lapse.
   * @returns What the step answered.
   * @throws What the step threw.
   * @example const entryWrite = await runSetupStep('MCP entry', () => writeManagedDevinMcpEntry(root, entry), onLapse)
   */
  const runSetupStep = async <Value>(
    step: DevinStorageStep,
    run: () => Promise<Value>,
    onLapse: (lapse: DevinLapse) => void,
  ): Promise<Value> => {
    let answer!: Value
    await runStepsWithinBudget(
      [
        {
          name: step,
          run: async (): Promise<void> => {
            answer = await run()
          },
        },
      ],
      DEVIN_SETUP_ROLLBACK_BUDGET_MS,
      (name) => onLapse({ kind: 'setup', step: name }),
    )
    return answer
  }
  /** The steps of one Devin Desktop setup, run under {@link underDevinLock}: skill, server, entry, saved setup, a final skill check and the descriptor mark, with a take-back when a step after the entry write fails, awaited under the lock. @param onLapse - Hears a forward or take-back step that outlasted {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS}, so the command answers while the setup or its take-back goes on. @returns The sentence of a kept copy of Devin's config that could not be deleted, when the entry write names one, and `disabled` when the entry stays turned off in Devin's Customize. @example const { cleanupFailure } = await setUpDevinChatLocked(onLapse) */
  const setUpDevinChatLocked = async (
    invocation: SetupInvocation,
    onLapse: (lapse: DevinLapse) => void,
  ): Promise<{
    cleanupFailure?: string
    disabled?: true
  }> => {
    // Read when the command ran: a folder change since then means the earlier saved setup is not put back.
    const { folderGeneration } = invocation
    // A failed setup's entry that a reload left is taken back first, so this setup never adopts it as its own; a record that still stands, or cannot be read, may name the entry this setup would keep and report ready, so it writes nothing.
    const owedTakeBack = await runSetupStep(
      'MCP entry',
      finishOwedDevinTakeBack,
      onLapse,
    )
    if (owedTakeBack !== 'none')
      throw new Error(DEVIN_SETUP_TAKE_BACK_UNCONFIRMED_SENTENCE)
    // The failure's own text can carry the executable's stderr; the learner gets a fixed sentence.
    const nodeExecutable = await resolveExternalNodeExecutable(
      vscode.workspace
        .getConfiguration('codebook')
        .get<string>('nodeExecutable', 'node'),
    ).catch((error: unknown) => {
      throw new Error(
        nodeFailureSentenceOf(error, DEVIN_SETUP_NODE_FAILURE_SENTENCE),
      )
    })
    assertDevinSetupAvailable()
    await runSetupStep(
      'skill',
      () =>
        deployDevinSkill(
          context.extensionPath,
          context.globalStorageUri.fsPath,
          undefined,
          skillDeploymentOptions(),
        ),
      onLapse,
    )
    assertDevinSetupAvailable()
    // The deployment and the lock's wait may have outlasted a folder change: the server start would serve the folder now open.
    assertDevinSetupFolderUnchanged(invocation)
    // The server start publishes the descriptor, a write that storage may not answer.
    await runSetupStep('descriptor', start, onLapse)
    assertDevinSetupAvailable()
    assertDevinSetupFolderUnchanged(invocation)
    if (!running)
      throw new Error(
        `Codebook server is not running. Run ${SET_UP_AI_CHAT_COMMAND} again.`,
      )
    const checkedServer = running
    const { workspace: setupWorkspace } = checkedServer.endpoint.descriptor
    const entryWrite: DevinEntryWrite = await runSetupStep(
      'MCP entry',
      () =>
        writeManagedDevinMcpEntry(
          context.globalStorageUri.fsPath,
          devinMcpEntry(nodeExecutable),
        ),
      onLapse,
    )
    // A re-run that fails puts this value back instead of clearing it.
    // Only the committed setup is carried: a provisional value left by a failed run reads as the one before it, and a value a folder change's pending clear takes away reads as none.
    const previousSetup = effectiveDevinSetupOf(savedSetupNow())
    try {
      // Provisional until the last step: a failed restore then still reads as `previousSetup`.
      isDevinRunProvisional = true
      await runSetupStep(
        'saved setup',
        () =>
          writeSavedSetup(() => ({
            workspace: setupWorkspace,
            provisional: true,
            previous: previousSetup,
          })),
        onLapse,
      )
      assertDevinSetupAvailable()
      await runSetupStep(
        'skill',
        () =>
          verifyManagedDevinSkill(
            context.extensionPath,
            context.globalStorageUri.fsPath,
            undefined,
            skillDeploymentOptions(),
          ),
        onLapse,
      )
      // A window marked without a readable installation id would be refused by the bridge, and the offered reload could not connect.
      const mcpReceiptPath = join(
        context.globalStorageUri.fsPath,
        'devin-mcp',
        'receipt.json',
      )
      // A read that has not answered within its bound is no answer: the setup asks for a retry and takes itself back instead of holding the lock.
      const installationRead = await readDevinInstallationIdWithin(
        readDevinInstallationId,
        context.globalStorageUri.fsPath,
      )
      const checkedInstallationId = installationRead.installationId
      // The first read's own classification decides the sentence: a transient failure is no permission problem.
      if (!checkedInstallationId)
        throw new Error(
          devinInstallationReadRefusal(installationRead.state, mcpReceiptPath),
        )
      // A folder change since the command ran leaves the mark to no folder the learner asked for.
      assertDevinSetupFolderUnchanged(invocation)
      // The descriptor of a server started before this setup carries no mark yet.
      await runSetupStep(
        'descriptor',
        () => markDevinChatDescriptor(true, checkedInstallationId),
        onLapse,
      )
      // A Stop or a folder change meanwhile left no server to reach: no success, no reload.
      assertDevinSetupServerStands(checkedServer)
      // Success only when the bridge's own check stands for the descriptor just marked, and that descriptor names the checked server, its workspace and host, carries the mark and this setup's installation.
      // A check that has not answered within its bound is no answer: the setup takes itself back instead of waiting on a read that never settles.
      let receiptsAnswer: DevinBridgeReceiptsAnswer = { answer: 'no-answer' }
      await settledWithin(
        checkDevinBridgeReceipts(checkedServer.descriptorPath, {
          instanceId: checkedServer.endpoint.descriptor.instanceId,
          url: checkedServer.endpoint.descriptor.url,
          workspace: setupWorkspace,
          pid: process.pid,
          installationId: checkedInstallationId,
          requiresDevinChat: true,
        }).then((answer) => {
          receiptsAnswer = answer
        }),
        DEVIN_SETUP_FINAL_CHECK_MS,
      )
      const refusal = devinSetupRefusalSentence(receiptsAnswer)
      if (refusal) throw new Error(refusal)
      // The receipts read awaited: a removal, a Stop or a folder change in that gap ends the setup.
      assertDevinSetupStillStands(checkedServer)
      assertDevinSetupFolderUnchanged(invocation)
      // The commit write is the last step that can fail the setup and nothing is checked after it: a change after it is a later event (a stopped server starts again when the window loads, another window's removal unmarks this one at its next sync), so there is no rollback after the commit and no half-committed value; only a changed workspace folder, which clears the saved value, is reported once the commit is saved.
      await runSetupStep(
        'saved setup',
        () => writeSavedSetup(() => ({ workspace: setupWorkspace })),
        onLapse,
      )
      isDevinRunProvisional = false
    } catch (error) {
      // A different Devin Desktop window may have removed the shared skill during the saved setup.
      throw await takeBackFailedDevinSetup(
        error,
        { entryWrite, previousSetup, folderGeneration },
        onLapse,
      )
    }
    // The commit write awaited: a folder change in that gap is no success, and nothing is rolled back for it.
    await assertDevinSetupWorkspaceStands(onLapse)
    return {
      cleanupFailure: entryWrite.cleanupFailure,
      disabled: entryWrite.disabled,
    }
  }
  /** Ends this window's background Devin Desktop work once the run that answered its command early settled, so setup and removal are taken again, and says so in the Output; called by {@link runUntilDevinLapse} for each run that settled, with the lapse that run set last. A run that answered in time ran nothing in the background, and a run never ends the background work of another run (a removal that refused while a setup still goes on under the lock). @param ownLapse - The lapse the settled run set last, or `undefined` when it set none. @example endDevinBackgroundWork(ownLapse) */
  const endDevinBackgroundWork = (ownLapse: DevinLapse | undefined): void => {
    // Only the run whose lapse is the current one ends it.
    if (ownLapse === undefined || devinBackgroundWork !== ownLapse) return
    diagnostics.info(devinBackgroundWorkEndedLine(ownLapse.kind))
    devinBackgroundWork = undefined
  }
  /**
   * Starts one Devin Desktop setup or removal run and waits for it only until it settles or one of its budgeted steps lapses ({@link DEVIN_SETUP_ROLLBACK_BUDGET_MS}), whichever comes first ({@link runUntilLapse}), so a storage that stops answering never holds the command; called by {@link performDevinSetup} and {@link removeDevinSetup}.
   * Each lapse names the step the window waits on now in {@link devinBackgroundWork} and in the Output, and only the first ends the command's wait; the run goes on under the setup lock, and once it settled the window takes setup and removal again, unless another run's lapse is the current one by then.
   * @param start - Starts the run with the callback its budgeted steps call on a lapse.
   * @returns `{ value }` when the run ended first; `{ lapse, run }` when a step lapsed first, with the run still going on.
   * @throws What the run threw when it ended first.
   * @example const answer = await runUntilDevinLapse((onLapse) => underDevinLock(() => setUpDevinChatLocked(onLapse)))
   */
  const runUntilDevinLapse = <Value>(
    start: (onLapse: (lapse: DevinLapse) => void) => Promise<Value>,
  ): Promise<{ value: Value } | { lapse: DevinLapse; run: Promise<Value> }> =>
    runUntilLapse<DevinLapse, Value>((announceLapse) => {
      // The lapse this run set last, a copy of its own, so the run's end clears that one and never one another run set.
      let ownLapse: DevinLapse | undefined
      const run = start((lapse) => {
        ownLapse = { ...lapse }
        devinBackgroundWork = ownLapse
        diagnostics.info(devinStorageWaitSentence(lapse.kind, lapse.step))
        announceLapse(lapse)
      })
      const endOwnBackgroundWork = (): void => endDevinBackgroundWork(ownLapse)
      void run.then(endOwnBackgroundWork, endOwnBackgroundWork)
      return run
    })
  /** Refuses a Devin Desktop setup or removal at once while this window still runs one whose command answered because storage did not; called first by {@link setupDevinChat}, and by {@link removeDevinSetup} before its question, after it, and once a setup it waited for answered. A take-back whose record of the owed entry is not written ({@link isOwedTakeBackRecorded}) gets the plain reload clause and the Output line of what a reload leaves. @param command - The title of the command that refuses, which the sentence asks to run again. @throws With {@link devinBackgroundWorkSentence}. @example assertNoDevinBackgroundWork(SET_UP_AI_CHAT_COMMAND) */
  const assertNoDevinBackgroundWork = (command: string): void => {
    if (!devinBackgroundWork) return
    // A take-back whose record of the owed entry is not on disk is not finished by a reload: the refusal promises no such reload, and the Output says what a reload leaves.
    const isTakeBackRecorded =
      devinBackgroundWork.kind !== 'take-back' || isOwedTakeBackRecorded
    if (!isTakeBackRecorded)
      diagnostics.info(DEVIN_TAKE_BACK_RELOAD_LEAVES_ENTRY_LINE)
    throw new Error(
      devinBackgroundWorkSentence(
        devinBackgroundWork.kind,
        command,
        isTakeBackRecorded,
      ),
    )
  }
  /** Offers the reload that ends a Devin Desktop setup, and counts the setup as succeeded ({@link devinSetupsReady}), so a late mark whose bridge check still waits shows nothing after it; a kept copy of the previous config holds other servers' settings, so the notice names it. @param outcome - What the setup's steps answered. @example offerDevinSetupReady({ disabled: undefined }) */
  const offerDevinSetupReady = ({
    cleanupFailure,
    disabled,
  }: {
    cleanupFailure?: string
    disabled?: true
  }): void => {
    devinSetupsReady += 1
    offerWindowReload(
      'information',
      [
        aiChatReadyMessage('devin', { devinEntryDisabled: Boolean(disabled) }),
        cleanupFailure,
      ]
        .filter((sentence) => sentence !== undefined)
        .join(' '),
    )
  }
  /** Tells how a Devin Desktop setup or removal that answered its command early ended in failure: always in the Output, and as a warning when the command answered before the failure (a setup's or removal's step waited on storage), because the learner has not read that failure yet, while the pending sentence promised the result; a take-back's command already named it, unless it left out a failure that named the receipt. Called by {@link performDevinSetup} and {@link removeDevinSetup} once the run that answered early rejected. @param firstLapse - The lapse the command answered with. @param error - What the run ended with. @example reportLateDevinFailure({ kind: 'removal', step: 'skill' }, error) */
  const reportLateDevinFailure = (
    firstLapse: DevinLapse,
    error: unknown,
  ): void => {
    diagnostics.info(
      devinLateFailureLine(firstLapse.kind, thrownMessage(error)),
    )
    // A take-back's answer named the failure already, unless it left out one that named the receipt.
    if (firstLapse.kind !== 'take-back' || firstLapse.reason === undefined)
      void showNotice('warning', thrownMessage(error))
  }
  /** Sets up Devin Local in this window: the bundled skill in Devin's user skill folder, the agent server, and Codebook's receipted entry in Devin's user MCP config, all under one lock; called by {@link setupAiChat} in Devin Desktop. A step that outlasts its budget answers the command with the step that waits (after the failure, for a take-back), and the setup's end follows once storage answers. @example await performDevinSetup() */
  const performDevinSetup = async (): Promise<void> => {
    const refusal = devinWindowRefusal(process.platform, vscode.env.remoteName)
    if (refusal) throw new Error(refusal)
    // Read when the command runs, before the lock's wait: a folder change from here on sets up nothing for the folder now open.
    const invocation = setupInvocationNow()
    const answer = await runUntilDevinLapse(async (onLapse) => {
      const outcome = await underDevinLock(() =>
        setUpDevinChatLocked(invocation, onLapse),
      )
      // The lock's release was awaited: a folder change in that gap is no success, and no reload is offered for a folder that closed (Cycle 0145 last-round O11).
      await assertDevinSetupWorkspaceStands(onLapse)
      return outcome
    })
    if ('value' in answer) {
      offerDevinSetupReady(answer.value)
      return
    }
    // The setup's own end comes once storage answers: its ready notice, or its failure.
    void answer.run.then(offerDevinSetupReady, (error: unknown) =>
      reportLateDevinFailure(answer.lapse, error),
    )
    throw new Error(
      [
        answer.lapse.reason,
        devinStorageWaitSentence(answer.lapse.kind, answer.lapse.step),
      ]
        .filter((sentence) => sentence !== undefined)
        .join(' '),
    )
  }
  /**
   * Runs the activation refresh's rewrite of the entry under the setup lock ({@link DEVIN_REFRESH_LOCK_BOUND}), after the look for an owed take-back ({@link finishOwedDevinTakeBack}), so the refresh never rewrites the entry between another window's entry write and that setup's take-back, and never keeps a failed setup's entry that a reload left as installed; called by {@link refreshDevinEntry}.
   * Why: the window's server starts after the refresh, and the bridge Devin Local started at the window load waits 15 seconds for it, so the lock is waited for only a few seconds, and the look and the rewrite together only {@link DEVIN_REFRESH_UNDER_LOCK_BUDGET_MS} ({@link runStepsWithinBudget}). Neither is cut: the run keeps the lock until it ends, nothing is rewritten after a look that outlasted the budget, and a rewrite that outlasted it may still change the entry later. A look that found the record when the budget passed answers `owed`, because the entry it is still taking back is the failed setup's.
   * @param rewrite - The entry's rewrite, run only when no take-back is owed.
   * @returns What the rewrite answered, or `{ status: 'owed' }` when an owed take-back's record still stands after its removal was tried, or the look found that record and had not ended when the budget passed.
   * @throws
   * - An error with {@link DEVIN_TAKE_BACK_UNCONFIRMED_SENTENCE} when the look could not read the record, or its read outlasted the budget
   * - An error with {@link DEVIN_REFRESH_REWRITE_UNFINISHED_SENTENCE} when the rewrite outlasted the budget
   * - The lock's refusal, and what the rewrite threw
   * @example
   * await refreshUnderDevinLock(() => refreshManagedDevinMcpEntry(storageRoot, entry)) // => { status: 'current', path: '/home/user/.config/devin/mcp_config.json' }
   */
  const refreshUnderDevinLock = <Refresh>(
    rewrite: () => Promise<Refresh>,
  ): Promise<Refresh | { status: 'owed' }> => {
    let hasLapsed = false
    // Set once the look found the record of an owed take-back, before that take-back waits on storage.
    let isTakeBackOwed = false
    let answerAtLapse!: (pendingStep: DevinRefreshStep) => void
    const lapsed = new Promise<{ status: 'owed' }>((resolve, reject) => {
      answerAtLapse = (pendingStep): void => {
        // The rewrite has changed nothing yet: the window does not wait for it.
        if (pendingStep === 'MCP entry')
          reject(new Error(DEVIN_REFRESH_REWRITE_UNFINISHED_SENTENCE))
        // The look is still taking the failed setup's entry back: the window reconnects nothing.
        else if (isTakeBackOwed) resolve({ status: 'owed' })
        else reject(new Error(DEVIN_TAKE_BACK_UNCONFIRMED_SENTENCE))
      }
    })
    const run = underDevinLock(async () => {
      let owedTakeBack!: OwedDevinTakeBack['state']
      let refresh!: Refresh
      await runStepsWithinBudget<DevinRefreshStep>(
        [
          {
            name: 'owed take-back',
            // A failed setup's entry that a reload left is taken back first, so the refresh never keeps it as installed; a record that cannot be read may name that entry, so the refresh changes nothing.
            run: async (): Promise<void> => {
              owedTakeBack = await finishOwedDevinTakeBack(() => {
                isTakeBackOwed = true
              })
            },
          },
          {
            name: 'MCP entry',
            // Only an entry no take-back is owed for is rewritten, and nothing once the refresh answered at a lapse of its look.
            run: async (): Promise<void> => {
              if (owedTakeBack !== 'none' || hasLapsed) return
              refresh = await rewrite()
            },
          },
        ],
        DEVIN_REFRESH_UNDER_LOCK_BUDGET_MS,
        (pendingStep) => {
          hasLapsed = true
          answerAtLapse(pendingStep)
        },
      )
      // A refresh that outlasted its budget was answered at its lapse (nobody waits for this end), and a record that cannot be read may name the failed setup's entry.
      if (hasLapsed || owedTakeBack === 'unknown')
        throw new Error(DEVIN_TAKE_BACK_UNCONFIRMED_SENTENCE)
      if (owedTakeBack === 'owed') return { status: 'owed' as const }
      return refresh
    }, DEVIN_REFRESH_LOCK_BOUND)
    // After a lapse nobody waits for the run: the look writes its own lines to the Output, and a late answer of the rewrite goes nowhere.
    run.catch(() => {})
    return Promise.race([run, lapsed])
  }
  /** Brings Codebook's receipted Devin Desktop MCP entry to this installation, writing each refusal to the Output; a Node the configuration names that cannot be used gets one fixed line; the rewrite runs under the setup lock ({@link refreshUnderDevinLock}), one after the setups and removals of every window, and a lock that stays held is a refusal like any other, as is a record of an owed take-back that cannot be read, or whose read outlasts the refresh's budget ({@link finishOwedDevinTakeBack}), and a rewrite that outlasts that budget; called by {@link refreshDevinSetup}. @returns `status`: `refreshed`, `current`, `not-managed`, `changed`, `refused` when nothing was refreshed, or `owed` when an owed take-back's record still stands after its removal was tried, or that take-back had not ended within the budget, so the entry is the failed setup's and the window reconnects nothing; `disabled`: `true` when the entry stays turned off in Devin's Customize. @example await refreshDevinEntry(storageRoot) // => { status: 'current', disabled: false } */
  const refreshDevinEntry = async (
    storageRoot: string,
  ): Promise<{
    status:
      | Awaited<ReturnType<typeof refreshManagedDevinMcpEntry>>['status']
      | 'refused'
      | 'owed'
    disabled: boolean
  }> => {
    let nodeExecutable: string
    try {
      nodeExecutable = await resolveExternalNodeExecutable(
        vscode.workspace
          .getConfiguration('codebook')
          .get<string>('nodeExecutable', 'node'),
      )
    } catch (error) {
      // The failure's own text can carry paths and process output; the Output gets a fixed line.
      diagnostics.info(
        nodeFailureSentenceOf(error, DEVIN_REFRESH_NODE_FAILURE_LINE),
      )
      return { status: 'refused', disabled: false }
    }
    try {
      // Windows opened together may hold the entry's lock one after the other.
      const refresh = await refreshUnderDevinLock(() =>
        retryWhileStorageLockHeld(() =>
          refreshManagedDevinMcpEntry(
            storageRoot,
            devinMcpEntry(nodeExecutable),
          ),
        ),
      )
      // The failed setup's entry still stands: the window reconnects nothing, so it never serves an entry that the next run takes out.
      if (refresh.status === 'owed') {
        diagnostics.info(DEVIN_REFRESH_TAKE_BACK_UNFINISHED_LINE)
        return { status: 'owed', disabled: false }
      }
      // An entry edited after setup stays as the learner left it; the bridge it names may still connect.
      if (refresh.status === 'changed')
        diagnostics.info(
          `Codebook left the codebook entry in ${refresh.path} as it is: it was edited after setup.`,
        )
      // A kept copy of the previous config holds other servers' settings and must not go unreported.
      if (refresh.cleanupFailure) diagnostics.info(refresh.cleanupFailure)
      return { status: refresh.status, disabled: Boolean(refresh.disabled) }
    } catch (error) {
      diagnostics.info(
        `Codebook did not refresh its Devin Desktop MCP entry: ${thrownMessage(error)}`,
      )
      return { status: 'refused', disabled: false }
    }
  }
  /** Brings Codebook's Devin Desktop skill and MCP entry to this installation when a window opens on a workspace where setup ran, writing each refusal to the Output instead of stopping the reconnect; called by the reconnect at activation. The setup counts as removed when the skill check fails and the entry's receipt is gone, decided before Node or the config is read. @returns `false` when the window is refused, the setup was removed or the entry is a failed setup's whose take-back has not finished, so the reconnect starts nothing. @example await refreshDevinSetup() // => true */
  const refreshDevinSetup = async (): Promise<boolean> => {
    // Windows and remote windows have no Devin Desktop setup yet, so a saved setup there reconnects nothing.
    const refusal = devinWindowRefusal(process.platform, vscode.env.remoteName)
    if (refusal) {
      diagnostics.info(refusal)
      return false
    }
    const storageRoot = context.globalStorageUri.fsPath
    const skillFailure = await verifyManagedDevinSkill(
      context.extensionPath,
      storageRoot,
      undefined,
      skillDeploymentOptions(),
    ).then(
      (): string | undefined => undefined,
      (error: unknown) => thrownMessage(error),
    )
    // Neither receipt left: the setup was removed, and only Set Up AI Chat creates the files again.
    if (
      skillFailure !== undefined &&
      !(await hasDevinEntryReceipt(storageRoot))
    ) {
      diagnostics.info(DEVIN_SETUP_REMOVED_LINE)
      return false
    }
    if (skillFailure !== undefined)
      diagnostics.info(
        `Codebook did not refresh its Devin Desktop skill: ${skillFailure}`,
      )
    const { status: entryStatus, disabled: entryDisabled } =
      await refreshDevinEntry(storageRoot)
    // The entry is a failed setup's that the next run takes out: nothing reconnects onto it (the Output said so).
    if (entryStatus === 'owed') return false
    // A removal finished in another window meanwhile took a receipt: the setup is not Codebook's any more, and nothing reconnects (both receipts are read right before the server starts).
    if (!(await hasDevinSetupReceipts(storageRoot))) {
      diagnostics.info(DEVIN_SETUP_REMOVED_LINE)
      return false
    }
    // Both receipts stand but the config holds no entry of Codebook's (the learner deleted the file): nothing is there for Devin Local to connect to, and only Set Up AI Chat writes it again.
    if (entryStatus === 'not-managed') {
      diagnostics.info(DEVIN_ENTRY_MISSING_LINE)
      return false
    }
    // Devin Local runs the entry it read when the window loaded, so the updated one needs a reload; an entry turned off in Customize needs turning on first.
    if (entryStatus === 'refreshed')
      offerWindowReload(
        'information',
        devinEntryRefreshedMessage(entryDisabled),
      )
    return true
  }
  /**
   * The steps of one Devin Desktop removal, run under {@link underDevinLock} and one budget: the skill, then the entry, then this window's saved setup and descriptor mark. The steps are never cut: once they outlast {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS}, `onLapse` names the one that waits, so the command can answer while the removal goes on under the lock.
   * @param progress - Gets what the skill and entry steps answered, each once it ended, for a notice shown while a later step waits.
   * @param onLapse - Hears the step that waits on storage when the budget passed.
   * @returns The notice the removal ends with.
   * @throws The skill's refusal (edited or replaced after setup), which ends the removal before the entry, as Cursor's removal does.
   * @example const notice = await removeDevinSetupLocked({}, () => {})
   */
  const removeDevinSetupLocked = async (
    progress: DevinRemovalProgress,
    onLapse: (step: DevinStorageStep) => void,
  ): Promise<ReturnType<typeof devinRemovalNotice>> => {
    const storageRoot = context.globalStorageUri.fsPath
    let skillRemoval!: NonNullable<DevinRemovalProgress['skill']>
    let entryRemoval!: NonNullable<DevinRemovalProgress['entry']>
    await runStepsWithinBudget<DevinStorageStep>(
      [
        // A failed setup's entry that a reload left is taken back by its own generation first.
        { name: 'MCP entry', run: finishOwedDevinTakeBack },
        {
          name: 'skill',
          run: async (): Promise<void> => {
            skillRemoval = (
              await removeManagedDevinSkill(
                storageRoot,
                undefined,
                skillDeploymentOptions(),
              )
            ).status
            progress.skill = skillRemoval
          },
        },
        {
          name: 'MCP entry',
          run: async (): Promise<void> => {
            // A refused entry (an unreadable config, a removal journal of another file) keeps the config as it is, and the warning says so.
            entryRemoval = await removeManagedDevinMcpEntry(storageRoot).catch(
              (error: unknown) => devinEntryRemovalOf(error, thrownMessage),
            )
            progress.entry = entryRemoval
          },
        },
        // The saved setup is cleared after the entry, and a failed write of it only goes to the Output: the next window then reconnects nothing (its refresh finds no receipt).
        { name: 'saved setup', run: clearSavedDevinSetup },
        {
          name: 'descriptor',
          run: (): Promise<void> => {
            // The in-memory mark is off since the removal began; this step decides it from here on.
            handDevinMarkToDescriptorStep('removal')
            return markDevinChatDescriptor(false).catch(
              reportDescriptorUpdateFailure,
            )
          },
        },
      ],
      DEVIN_SETUP_ROLLBACK_BUDGET_MS,
      onLapse,
    )
    return devinRemovalNotice(skillRemoval, entryRemoval)
  }
  /** Shows the notice a Devin Desktop removal ends with, with Reload Window when Devin Local still runs the removed entry. @param notice - The removal's notice. @example showDevinRemovalNotice(await removeDevinSetupLocked({}, () => {})) */
  const showDevinRemovalNotice = (
    notice: ReturnType<typeof devinRemovalNotice>,
  ): void => {
    if (notice.reload) offerWindowReload(notice.severity, notice.text)
    else void showNotice(notice.severity, notice.text)
  }
  /** Removes Codebook's Devin Desktop skill and entry after the learner confirms; called by Codebook: Remove Devin Desktop Setup. A removal whose step outlasts its budget shows what it did so far and the step that waits, then its own notice once storage answers. @example await removeDevinSetup() */
  const removeDevinSetup = async (): Promise<void> => {
    if (!isDevinHost)
      throw new Error('This command is available in Devin Desktop only.')
    // Windows and remote windows have no Devin Desktop setup yet, so there is nothing of Codebook's to remove.
    const refusal = devinWindowRefusal(process.platform, vscode.env.remoteName)
    if (refusal) throw new Error(refusal)
    assertNoDevinBackgroundWork(REMOVE_DEVIN_SETUP_COMMAND)
    if (devinRemoval) return devinRemoval
    const choice = await vscode.window.showWarningMessage(
      DEVIN_REMOVAL_QUESTION,
      { modal: true },
      DEVIN_REMOVAL_ACTION,
    )
    if (choice !== DEVIN_REMOVAL_ACTION) return
    if (devinRemoval) return devinRemoval
    // A step of this window's setup or take-back may have waited its budget on storage while the question was open: that work goes on under the lock.
    assertNoDevinBackgroundWork(REMOVE_DEVIN_SETUP_COMMAND)
    const attempt = (async () => {
      devinRemovalsInFlight += 1
      try {
        // A Devin Desktop Wiki skill step of this window that is still running would rewrite the skill after removal: abort and await it within grace, leaving everything untouched if it does not settle.
        if (!(await endWikiSkillSteps())) {
          void showNotice(
            'warning',
            WIKI_DEVIN_SKILL_REMOVAL_STEP_RUNNING_SENTENCE,
          )
          return
        }
        devinRemoving = true
        devinRemovalsBegun += 1
        // The server stops serving the setup being removed now, before the removal waits for a setup, the lock or storage.
        beginDevinMarkTakeOff('removal')
        const progress: DevinRemovalProgress = {}
        const answer = await runUntilDevinLapse(async (onLapse) => {
          try {
            // A setup still running would write the skill and the entry again after they are removed. Its command answers once its run settled or one of its steps waited its budget on storage, whichever came first.
            await devinSetup?.catch(() => {})
            // A setup that answered because its step waits on storage still holds the lock: the removal refuses as at its start, and that setup's background state stays ({@link endDevinBackgroundWork}).
            assertNoDevinBackgroundWork(REMOVE_DEVIN_SETUP_COMMAND)
            return await underDevinLock(() =>
              removeDevinSetupLocked(progress, (step) =>
                onLapse({ kind: 'removal', step }),
              ),
            )
          } finally {
            // The removal counts as under way until its last step settled, also after its command answered.
            devinRemoving = false
            // A removal that ended before its descriptor step gives the window the mark its setup still earns.
            endDevinMarkTakeOff('removal')
          }
        })
        if ('value' in answer) {
          showDevinRemovalNotice(answer.value)
          return
        }
        const pending = devinRemovalPendingNotice(progress, answer.lapse.step)
        void showNotice(pending.severity, pending.text)
        // The removal's own notice follows once storage answers, or its failure as a warning: the pending warning promised its result.
        void answer.run.then(showDevinRemovalNotice, (error: unknown) =>
          reportLateDevinFailure(answer.lapse, error),
        )
      } finally {
        devinRemovalsInFlight -= 1
      }
    })()
    devinRemoval = attempt
    try {
      await attempt
    } finally {
      if (devinRemoval === attempt) devinRemoval = undefined
    }
  }
  /** Readies Codebook's managed Devin Desktop skill without reading/writing `mcp_config.json`, resolving Node, or starting the agent server; shares the cross-window Devin setup lock. */
  const ensureDevinWikiSkill = async (
    isAborted: () => boolean,
  ): Promise<void> => {
    const refusal = devinWindowRefusal(process.platform, vscode.env.remoteName)
    if (refusal) throw new Error(refusal)
    if (isAborted()) throw new Error('Devin Desktop skill step aborted.')
    const storageRoot = context.globalStorageUri.fsPath
    await underDevinLock(async () => {
      if (isAborted()) throw new Error('Devin Desktop skill step aborted.')
      try {
        await verifyManagedDevinSkill(
          context.extensionPath,
          storageRoot,
          undefined,
          skillDeploymentOptions(),
        )
      } catch (verifyError) {
        if (isAborted()) throw verifyError
        await deployDevinSkill(
          context.extensionPath,
          storageRoot,
          undefined,
          skillDeploymentOptions(),
        )
      }
    })
  }
  /** Refreshes a Wiki-only installed Devin Desktop skill on window load after upgrades without touching `mcp_config.json`, installing a removed skill, or starting the agent server; skipped when a saved full MCP setup runs {@link refreshDevinSetup}. */
  const refreshDevinWikiSkillAtLoad = async (
    hasSavedAiChatSetup: boolean,
  ): Promise<void> => {
    if (
      !isDevinHost ||
      hasSavedAiChatSetup ||
      devinRemoving ||
      devinRemovalsInFlight > 0 ||
      isExtensionStopping ||
      devinWindowRefusal(process.platform, vscode.env.remoteName)
    )
      return
    const storageRoot = context.globalStorageUri.fsPath
    try {
      // A window without an owned Devin skill receipt takes no lock and writes nothing.
      if (!(await hasInstalledDevinSkill(storageRoot))) return
      await underDevinLock(async () => {
        if (
          devinRemoving ||
          devinRemovalsInFlight > 0 ||
          isExtensionStopping ||
          !(await hasInstalledDevinSkill(storageRoot))
        )
          return
        await verifyManagedDevinSkill(
          context.extensionPath,
          storageRoot,
          undefined,
          skillDeploymentOptions(),
        )
      }, DEVIN_REFRESH_LOCK_BOUND)
    } catch (error) {
      diagnostics.info(
        `Codebook did not refresh its Devin Desktop skill: ${thrownMessage(error)}`,
      )
    }
  }
  /** Coalesces overlapping Devin Desktop setup commands so its removal can await the whole deployment and saved state; refuses at once while a take-back or removal of this window still waits on storage. @example await setupDevinChat() */
  const setupDevinChat = (): Promise<void> => {
    assertNoDevinBackgroundWork(SET_UP_AI_CHAT_COMMAND)
    assertDevinSetupAvailable()
    if (devinSetup) return devinSetup
    const tracked = performDevinSetup().finally(() => {
      if (devinSetup === tracked) devinSetup = undefined
    })
    devinSetup = tracked
    return tracked
  }
  /** What the setups of the Claude Code and the Codex extension both read from this window each time they run: the install folder, Codebook's private storage, the opened folders (for a project's own `codebook` server) and the lookup of the external Node. @example await setUpClaudeCode({ ...sideChatSetupInput(), claudeExtensionPath: undefined }) */
  const sideChatSetupInput = () => ({
    extensionPath: context.extensionPath,
    storageRoot: context.globalStorageUri.fsPath,
    workspaceFolders: (vscode.workspace.workspaceFolders ?? []).map(
      (folder) => folder.uri.fsPath,
    ),
    resolveNode: resolveConfiguredNode,
    allowHomeDirectorySymlinks:
      skillDeploymentOptions().allowHomeDirectorySymlinks,
  })
  /** What the Claude Code setup reads from this window: the shared input and the folder of that extension. @example await setUpClaudeCode(claudeSetupInput()) */
  const claudeSetupInput = (): ClaudeCodeSetupInput => ({
    ...sideChatSetupInput(),
    claudeExtensionPath: claudeCode.current()?.extensionPath,
  })
  /** What the Codex setup reads from this window: the shared input, the folder of that extension and the folder of Codex's configuration that the editor's environment names. @example await setUpCodex(codexSetupInput()) */
  const codexSetupInput = (): CodexSetupInput => ({
    ...sideChatSetupInput(),
    codexExtensionPath: codex.current()?.extensionPath,
    codexHome: process.env.CODEX_HOME,
  })
  /** Settles once every Set Up AI Chat run of this VS Code window so far, its Copilot Chat part and the steps of the chats after it, has settled, whatever its outcome; never rejects. {@link setupAiChat} extends it with each new run, so a later run that ends early never hides an earlier one that still runs, and a removal waits for it after the learner confirmed, so no earlier setup installs again what the removal took away. */
  let allAiChatSetupRunsSettled: Promise<void> = Promise.resolve()
  /** What the setups of both chats share of this window. */
  const sideChatWindow: Parameters<typeof createSideChatSetup>[2] = {
    isVsCode: editorKind === 'vscode',
    showNotice,
    askModal: (question, action) =>
      vscode.window.showWarningMessage(question, { modal: true }, action),
    endWikiSkillSteps: () => endWikiSkillSteps(),
    setupRunsSettled: () => allAiChatSetupRunsSettled,
  }
  /** Setup, refresh at window load and removal of the Claude Code extension. */
  const claudeSetup = createSideChatSetup(
    CLAUDE_SETUP_WORDS,
    {
      isInstalled: () => claudeCode.current() !== undefined,
      setUp: async () => {
        const { projectServerNotice } =
          await setUpClaudeCode(claudeSetupInput())
        return {
          ready: aiChatReadyMessage('claude'),
          warnings: projectServerNotice ? [projectServerNotice] : [],
        }
      },
      refresh: () => refreshClaudeCode(claudeSetupInput()),
      remove: async () =>
        claudeRemovalMessage(await removeClaudeCodeSetup(claudeSetupInput())),
    },
    sideChatWindow,
  )
  /** Setup, refresh at window load and removal of the Codex extension. */
  const codexSetup = createSideChatSetup(
    CODEX_SETUP_WORDS,
    {
      isInstalled: () => codex.current() !== undefined,
      setUp: async () => {
        const { configPath, useNotices } = await setUpCodex(codexSetupInput())
        return {
          ready: aiChatReadyMessage('codex', { codexConfigPath: configPath }),
          warnings: useNotices,
        }
      },
      refresh: () => refreshCodex(codexSetupInput()),
      remove: async () =>
        codexRemovalMessage(await removeCodexSetup(codexSetupInput())),
    },
    sideChatWindow,
  )
  /** What the Antigravity setup reads from this window each time it runs: the install folder, Codebook's private storage, the lookup of the external Node, the opened folders (a Node inside one is refused) and the remote name (a remote window is refused). @example await setUpAntigravity(antigravitySetupInput()) */
  const antigravitySetupInput = (): AntigravitySetupInput => ({
    extensionPath: context.extensionPath,
    storageRoot: context.globalStorageUri.fsPath,
    resolveNode: resolveConfiguredNode,
    workspaceFolders: (vscode.workspace.workspaceFolders ?? []).map(
      (folder) => folder.uri.fsPath,
    ),
    remoteName: vscode.env.remoteName,
    allowHomeDirectorySymlinks:
      skillDeploymentOptions().allowHomeDirectorySymlinks,
  })
  /**
   * Says whether a paste notice still belongs to this window's Antigravity setup: the window changed no folder and the learner confirmed no removal since it was shown; read by the notice's Check Again ({@link offerAntigravityPaste}), whose check would otherwise save the setup of the folder open now, or bring a removed setup back.
   * @param notice - The folder and folder-change count of the setup that showed the notice, and {@link antigravityRemovalsConfirmed} then.
   * @returns `true` until a folder change or a confirmed removal.
   * @example isAntigravityNoticeCurrent({ invocation: { workspace: '/repo', folderGeneration: 0 }, removalsBefore: 0 }) // => true
   */
  const isAntigravityNoticeCurrent = ({
    invocation,
    removalsBefore,
  }: AntigravityPasteNotice): boolean =>
    !hasFolderChangedSince(invocation) &&
    antigravityRemovalsConfirmed === removalsBefore
  /**
   * Checks the learner's MCP config again for a paste notice's Check Again: as a new Set Up AI Chat while the notice still belongs to this window's setup ({@link isAntigravityNoticeCurrent}), else checks nothing and says so in one warning; called by {@link offerAntigravityPaste}.
   * @param notice - What the notice belongs to.
   * @returns Once the new setup ended, or at once for a notice that no longer belongs to the setup.
   * @throws What {@link setupAntigravityChat} throws.
   * @example await checkAntigravityEntryAgain(notice)
   */
  const checkAntigravityEntryAgain = (
    notice: AntigravityPasteNotice,
  ): Promise<void> => {
    if (isAntigravityNoticeCurrent(notice)) return setupAntigravityChat()
    void showNotice('warning', ANTIGRAVITY_NOTICE_OUTDATED_SENTENCE)
    return Promise.resolve()
  }
  /** Hands the learner the entry the setup found missing from Antigravity's MCP config, with its three buttons; Check Again runs the setup once more while the notice still belongs to this window's setup ({@link checkAntigravityEntryAgain}). Not awaited by the command, so Set Up AI Chat ends without waiting for the learner; a failed button is one warning. @param waiting - What the setup answered. @param notice - What the setup that found the entry missing was run for, which the notice keeps. @example offerAntigravityPaste(result, notice) */
  const offerAntigravityPaste = (
    waiting: Extract<AntigravitySetupResult, { state: 'waiting' }>,
    notice: AntigravityPasteNotice,
  ): void => {
    void offerAntigravityEntry({
      message: waiting.message,
      // Decided when Copy Entry is pressed, from the file as it is then.
      entryToCopy: () =>
        readAntigravityEntryToCopy({
          storageRoot: context.globalStorageUri.fsPath,
          preparedText: waiting.copyText,
          // Copy Entry reads the saved file only, so edits the editor has not saved are told to the learner instead.
          hasUnsavedEdits: () =>
            hasUnsavedEditsAt(
              vscode.workspace.textDocuments,
              vscode.Uri.file(waiting.configPath).fsPath,
            ),
        }),
      configPath: waiting.configPath,
      show: (message, ...actions) =>
        showNotice('information', message, ...actions),
      warn: (message) => showNotice('warning', message),
      copy: (text) => vscode.env.clipboard.writeText(text),
      open: (path) =>
        openMcpConfigDocument(path, {
          fileUri: (file) => vscode.Uri.file(file),
          open: (uri) => vscode.commands.executeCommand('vscode.open', uri),
        }),
      checkAgain: () => checkAntigravityEntryAgain(notice),
    }).catch((error: unknown) =>
      showNotice(
        'warning',
        noticeWithSetupStep(
          'Codebook could not finish the Antigravity entry step',
          error,
          `Run ${SET_UP_AI_CHAT_COMMAND} again.`,
        ),
      ),
    )
  }
  /**
   * Names why an Antigravity setup no longer stands: its window changed its workspace folders, was asked to stop its agent server, or the learner confirmed {@link removeAntigravityChat} in it, since the command ran; a setup that went on would start and save a setup for the folder now open, bring up a server the learner stopped (and a saved setup makes the next window load start it again), or leave running the server of a setup the learner asked to remove. The removal counts from its confirmation, whether or not it already took the skill's receipt: a run whose save lands before the removal reaches the receipt still reads the skill as installed. Called by {@link assertAntigravitySetupStands} and by {@link takeBackAntigravitySetup}, so the refusal comes before whatever failed step noticed the change first.
   * @param run - The folder, folder-change count, stop count and confirmed-removal count when the command ran.
   * @returns {@link ANTIGRAVITY_SETUP_FOLDER_CHANGED_SENTENCE} after a folder change, {@link ANTIGRAVITY_SETUP_STOPPED_SENTENCE} after a stop or while the window closes, the sentence of a removal confirmed here ({@link antigravitySetupRemovedSentence}) after one, else `undefined`.
   * @example antigravitySetupRefusal({ invocation: setupInvocationNow(), stopsAskedBefore: stopsAskedFor, removalsBefore: antigravityRemovalsConfirmed }) // => undefined
   */
  const antigravitySetupRefusal = ({
    invocation,
    stopsAskedBefore,
    removalsBefore,
  }: AntigravitySetupRun): string | undefined => {
    if (hasFolderChangedSince(invocation))
      return ANTIGRAVITY_SETUP_FOLDER_CHANGED_SENTENCE
    // A window already closing has counted its stop before this command read the count.
    if (isExtensionStopping || stopsAskedFor !== stopsAskedBefore)
      return ANTIGRAVITY_SETUP_STOPPED_SENTENCE
    // The removal waits for a setup command that has not answered, and not for a run that goes on after its command answered at a lapse: either way the run ends here, before it can say ready.
    if (antigravityRemovalsConfirmed !== removalsBefore)
      return antigravitySetupRemovedSentence(true)
    return undefined
  }
  /**
   * Refuses an Antigravity setup that no longer stands ({@link antigravitySetupRefusal}); called by {@link performAntigravitySetup} after the look at the learner's config, after the server start and once the saved setup was written and the skill's receipt read.
   * @param run - The folder, folder-change count, stop count and confirmed-removal count when the command ran.
   * @throws With the sentence {@link antigravitySetupRefusal} names.
   * @example assertAntigravitySetupStands(run)
   */
  const assertAntigravitySetupStands = (run: AntigravitySetupRun): void => {
    const refusal = antigravitySetupRefusal(run)
    if (refusal !== undefined) throw new Error(refusal)
  }
  /**
   * Waits for a clear of this window's saved Antigravity setup and words what the learner reads: `message` alone once the clear was written, else `message` followed by {@link ANTIGRAVITY_SAVED_SETUP_NOT_CLEARED_SENTENCE}, since the saved setup then stands and the next window load may start the agent server; the failure itself goes to the Output. Called by {@link takeBackAntigravitySetup} and by {@link clearForAntigravityRemoval}, so the command's own answer always comes first.
   * @param clear - The write that clears the saved setup ({@link writeAntigravitySavedSetup}).
   * @param message - What the command answers.
   * @returns The words the command shows or fails with.
   * @example await afterAntigravityClear(writeAntigravitySavedSetup(() => undefined, onLapse), 'THE REMOVAL MESSAGE') // => 'THE REMOVAL MESSAGE'
   */
  const afterAntigravityClear = (
    clear: Promise<void>,
    message: string,
  ): Promise<string> =>
    clear.then(
      () => message,
      (error: unknown) => {
        reportAntigravityClearFailure(error)
        return `${message} ${ANTIGRAVITY_SAVED_SETUP_NOT_CLEARED_SENTENCE}`
      },
    )
  /** Writes to the Output why a clear of this window's saved Antigravity setup failed; called by {@link afterAntigravityClear} and by the clear at window load ({@link clearRemovedAntigravitySetupAtLoad}). @param error - What the editor's storage failed with. @example reportAntigravityClearFailure(new Error('disk full')) // Output: "Codebook could not clear this window's saved Antigravity setup: disk full" */
  const reportAntigravityClearFailure = (error: unknown): void =>
    diagnostics.info(
      `Codebook could not clear this window's saved Antigravity setup: ${thrownMessage(error)}`,
    )
  /**
   * Writes this window's saved setup for an Antigravity setup, its take-back or its removal ({@link writeSavedSetup}), and tells `onLapse` once the write, with its wait for the writes queued before it, outlasted {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS}, so the command can answer ({@link runUntilLapse}); the write is never cut and keeps its turn in the queue, so a later write never lands before it.
   * @param compute - Gives the value to save (`undefined` clears it), read when the write starts.
   * @param onLapse - Hears that the write still waits once the budget passed.
   * @param onSaved - Runs inside the write's turn once the editor saved the value ({@link writeSavedSetup}); the setup's save counts itself with it.
   * @returns Resolves once the editor saved the value.
   * @throws The editor's write failure.
   * @example await writeAntigravitySavedSetup(() => ({ workspace: '/repo' }), onLapse)
   */
  const writeAntigravitySavedSetup = (
    compute: () => unknown,
    onLapse: (step: 'saved setup') => void,
    onSaved?: () => void,
  ): Promise<void> =>
    runStepsWithinBudget(
      [
        {
          name: 'saved setup',
          run: (): Promise<void> => writeSavedSetup(compute, onSaved),
        },
      ],
      DEVIN_SETUP_ROLLBACK_BUDGET_MS,
      onLapse,
    )
  /**
   * Clears the saved setup of one workspace in its turn of {@link inSavedSetupQueue}, unless another write replaced it by then: the value of the turn decides, so a setup that another run saved for another folder after this one is never cleared; a later setup of the same folder would be, which is why Set Up AI Chat refuses while a run whose command answered at a lapse goes on ({@link antigravityBackgroundSetup}). Called by {@link takeBackAntigravitySetup}.
   * @param setupWorkspace - The folder whose saved setup goes.
   * @param onLapse - Hears that the clear still waits once {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS} passed ({@link writeAntigravitySavedSetup}).
   * @returns The write, which rejects when the editor's storage refused it.
   * @example await clearAntigravitySavedSetup('/repo', onLapse)
   */
  const clearAntigravitySavedSetup = (
    setupWorkspace: string,
    onLapse: (step: 'saved setup') => void,
  ): Promise<void> =>
    writeAntigravitySavedSetup(() => {
      const saved = context.workspaceState.get('codebook.aiChatSetup')
      return effectiveDevinSetupOf(saved)?.workspace === setupWorkspace
        ? undefined
        : saved
    }, onLapse)
  /** The agent server an Antigravity setup alone brought up, with {@link startsAskedFor} when the setup asked for it; the take-back of the failed setup stops it ({@link takeBackAntigravitySetup}). */
  type AntigravitySetupServer = { server: Running; startsAskedBefore: number }
  /** What one Antigravity setup run has done so far, which its take-back undoes ({@link takeBackAntigravitySetup}): the folder, folder-change count, stop count and confirmed-removal count when its command ran, the server it alone brought up, and the folder whose setup it saved. */
  type AntigravitySetupRun = AntigravityPasteNotice & {
    stopsAskedBefore: number
    setupServer?: AntigravitySetupServer
    savedWorkspace?: string
  }
  /**
   * Starts this window's agent server for an Antigravity setup and says whether the setup alone brought it up, which makes it the setup's to stop again when the setup fails. A server that ran before, or a start that was going on (its attempt in `starting`, or its wait for the handling of changed folders, {@link startsWaitingForReaders}), is someone else's: the setup's start joins it. Called by {@link performAntigravitySetup}.
   * @returns The server the setup alone brought up; `undefined` when the setup joined a server or a start of someone else's, or the start ended with no server.
   * @throws What {@link start} throws.
   * @example await startAntigravityServer() // => { server, startsAskedBefore: 0 } in a window that ran no server
   */
  const startAntigravityServer = async (): Promise<
    AntigravitySetupServer | undefined
  > => {
    const isStartAlone = !running && !starting && startsWaitingForReaders === 0
    const startsAskedBefore = startsAskedFor
    await start()
    return isStartAlone && running
      ? { server: running, startsAskedBefore }
      : undefined
  }
  /**
   * Takes back what a failed Antigravity setup left, and words what its command fails with. The agent server the setup alone brought up is stopped (through {@link stop}, which counts no learner stop), unless Start Agent Server asked for it since ({@link startOnRequest}): a server that ran before, or that somebody else asked for, stays up. The saved setup of the setup's workspace is cleared when this run wrote it, or when the learner's Stop Agent Server ended the run: an earlier look saved it (the paste route saves before its Check Again), and it would start the stopped server at the next window load; the stop of a closing window leaves it for that load. Called by {@link performAntigravitySetup} for every failure after its command ran.
   * @param run - What the run has done so far.
   * @param failure - What the failed step threw.
   * @param onLapse - Hears that the clear of the saved setup still waits once {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS} passed.
   * @returns The error the command fails with: the refusal of a setup that no longer stands ({@link antigravitySetupRefusal}) or else `failure`, followed by {@link ANTIGRAVITY_SAVED_SETUP_NOT_CLEARED_SENTENCE} when the clear failed.
   * @example throw await takeBackAntigravitySetup(run, error, onLapse)
   */
  const takeBackAntigravitySetup = async (
    run: AntigravitySetupRun,
    failure: unknown,
    onLapse: (step: 'saved setup') => void,
  ): Promise<unknown> => {
    const { setupServer } = run
    if (
      setupServer &&
      running === setupServer.server &&
      !hasStartBeenAskedSince(setupServer.startsAskedBefore)
    )
      await stop().catch((stopFailure: unknown) => {
        diagnostics.info(
          `Codebook could not stop the agent server a failed Antigravity setup started: ${thrownMessage(stopFailure)}`,
        )
      })
    const refusal = antigravitySetupRefusal(run)
    const isLearnerStop =
      !isExtensionStopping && stopsAskedFor !== run.stopsAskedBefore
    const clearedWorkspace =
      run.savedWorkspace ??
      (isLearnerStop ? run.invocation.workspace : undefined)
    if (clearedWorkspace === undefined)
      return refusal === undefined ? failure : new Error(refusal)
    return new Error(
      await afterAntigravityClear(
        clearAntigravitySavedSetup(clearedWorkspace, onLapse),
        refusal ?? thrownMessage(failure),
      ),
    )
  }
  /** Sets Antigravity's Agent panel up: the setup places the skill and the launcher and looks for the entry in the learner's MCP config (it never writes that file), this window's agent server starts and the setup is saved for this workspace, then the learner reads either the entry to paste or the ready sentence with Reload Window. A folder change, a stop or a removal the learner confirmed in this window ends it at the next check ({@link assertAntigravitySetupStands}): before the server starts, once it is up (a start that waits for an earlier handling of changed folders brings up the newest folder's server) and once the setup was saved and the skill's receipt read; the removal counts from its confirmation, also when it has not run yet (it waits for a setup command that has not answered) or has not reached the receipt (it does not wait for a run that goes on after its command answered). A skill gone at that last check with no removal confirmed here was another window's removal, which ends the setup too ({@link antigravitySetupRemovedSentence} words which). Every failure after the command ran is taken back ({@link takeBackAntigravitySetup}): the server the setup alone brought up is stopped again, and the saved setup goes when this run wrote it or when the learner's stop ended the run, so nothing is started or saved for a folder the learner did not run it in, and a stop the learner asked for is never undone. Each write of the saved setup tells `onLapse` once it outlasted {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS} ({@link writeAntigravitySavedSetup}), and the run goes on. @param onLapse - Hears a write of the saved setup that still waits. @returns What the setup found and what a paste notice of it keeps. @example const { result, notice } = await performAntigravitySetup(onLapse) */
  const performAntigravitySetup = async (
    onLapse: (step: 'saved setup') => void,
  ): Promise<{
    result: AntigravitySetupResult
    notice: AntigravityPasteNotice
  }> => {
    // Read when the command runs, before the setup's first wait.
    const run: AntigravitySetupRun = {
      invocation: setupInvocationNow(),
      removalsBefore: antigravityRemovalsConfirmed,
      stopsAskedBefore: stopsAskedFor,
    }
    let result: AntigravitySetupResult
    try {
      result = await setUpAntigravity(antigravitySetupInput())
      assertAntigravitySetupStands(run)
      run.setupServer = await startAntigravityServer()
      assertAntigravitySetupStands(run)
      if (!running)
        throw new Error(
          `Codebook server is not running. Run ${SET_UP_AI_CHAT_COMMAND} again.`,
        )
      const setupWorkspace = running.endpoint.descriptor.workspace
      // In the queue of the saved setup's writes, so a folder change's clear asked for before it never lands after it; counted in its turn, which the clear at window load reads.
      await writeAntigravitySavedSetup(
        () => ({ workspace: setupWorkspace }),
        onLapse,
        () => {
          antigravitySetupsSaved += 1
        },
      )
      run.savedWorkspace = setupWorkspace
      const hasSkill = await hasInstalledAntigravitySkill(
        context.globalStorageUri.fsPath,
      )
      // The write's and the read's waits may have outlasted a folder change (that change's clear is queued behind this write), a stop or a removal confirmed in this window (which may not have reached the receipt yet), which come before another window's removal.
      assertAntigravitySetupStands(run)
      // No removal was confirmed here since the command ran, so another window's removal took the skill.
      if (!hasSkill) throw new Error(antigravitySetupRemovedSentence(false))
    } catch (failure) {
      throw await takeBackAntigravitySetup(run, failure, onLapse)
    }
    return {
      result,
      notice: {
        invocation: run.invocation,
        removalsBefore: run.removalsBefore,
      },
    }
  }
  /**
   * Keeps the run of an Antigravity setup whose command answered at a lapse ({@link answerAntigravitySetup}) as {@link antigravityBackgroundSetup} until it settles, then takes setup again and writes the run's end to the Output ({@link antigravityLateEndLine}), the line {@link ANTIGRAVITY_EARLIER_SETUP_PENDING_SENTENCE} asks the learner to wait for. Setup is taken again however the line's wording ends, and a failure that cannot be put into words (a thrown value with no string form) still writes the line, without its failure, so nothing keeps Set Up AI Chat refused and no rejection goes unhandled. Only one such run exists at a time, because Set Up AI Chat refuses while it is set.
   * @param run - The setup run that goes on in the saved setup's queue.
   * @example keepAntigravitySetupInBackground(answer.run)
   */
  const keepAntigravitySetupInBackground = (run: Promise<unknown>): void => {
    antigravityBackgroundSetup = run
      .then(
        () => antigravityLateEndLine('setup'),
        (error: unknown) =>
          antigravityLateEndLine('setup', thrownMessage(error)),
      )
      .finally(() => {
        // Setup is taken again before the line the refusal asks the learner to wait for is written, also when the wording above threw.
        antigravityBackgroundSetup = undefined
      })
      .then((lateEndLine) => diagnostics.info(lateEndLine))
      // The failure had no words: the line the learner waits for still comes, and says where to look next.
      .catch(() => diagnostics.info(antigravityLateEndLine('setup')))
  }
  /**
   * Runs one Antigravity setup ({@link performAntigravitySetup}) and answers its command: the learner reads the entry to paste or the ready sentence with Reload Window, or, once a write of the saved setup outlasted {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS}, the command fails with {@link ANTIGRAVITY_SETUP_SAVE_PENDING_SENTENCE}, as a Devin Desktop setup answers ({@link runUntilLapse}). The run then goes on as {@link antigravityBackgroundSetup}, its write keeping its turn in the saved setup's queue, and its end is only written to the Output, since that sentence asks the learner to run the setup again. Called by {@link setupAntigravityChat}.
   * @returns Once the setup's notice is offered.
   * @throws What the setup failed with, or {@link ANTIGRAVITY_SETUP_SAVE_PENDING_SENTENCE}.
   * @example await answerAntigravitySetup()
   */
  const answerAntigravitySetup = async (): Promise<void> => {
    const answer = await runUntilLapse(performAntigravitySetup)
    // The learner is asked to run the setup again, so the late end of the run that goes on is no notice of its own.
    if ('lapse' in answer) {
      keepAntigravitySetupInBackground(answer.run)
      throw new Error(ANTIGRAVITY_SETUP_SAVE_PENDING_SENTENCE)
    }
    const { result, notice } = answer.value
    if (result.state === 'waiting') return offerAntigravityPaste(result, notice)
    offerWindowReload('information', aiChatReadyMessage('antigravity'))
  }
  /** Coalesces overlapping Antigravity setup commands, so the removal can await the command going on and a second command joins it; refuses at once with {@link ANTIGRAVITY_EARLIER_SETUP_PENDING_SENTENCE} while an earlier setup whose command answered at a lapse still runs ({@link antigravityBackgroundSetup}). Called by Set Up AI Chat and by a paste notice's Check Again. @example await setupAntigravityChat() */
  const setupAntigravityChat = (): Promise<void> => {
    // That earlier run's late take-back clears the saved setup of its folder, which would be the save of a new setup queued behind its write.
    if (antigravityBackgroundSetup)
      return Promise.reject(
        new Error(ANTIGRAVITY_EARLIER_SETUP_PENDING_SENTENCE),
      )
    if (antigravitySetup) return antigravitySetup
    const tracked = answerAntigravitySetup().finally(() => {
      if (antigravitySetup === tracked) antigravitySetup = undefined
    })
    antigravitySetup = tracked
    return tracked
  }
  /**
   * Clears this window's saved Antigravity setup for its removal and words what the removal answers: as {@link afterAntigravityClear} once the clear settled within {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS}, else `message` followed by {@link ANTIGRAVITY_REMOVAL_CLEAR_PENDING_SENTENCE}, while the clear goes on in its turn of the saved setup's queue ({@link runUntilLapse}), so a storage that does not answer never holds the removal; called by {@link removeAntigravityChat}.
   * @param message - The removal's result or refusal.
   * @returns The words the removal shows or fails with.
   * @example await clearForAntigravityRemoval('THE REMOVAL MESSAGE') // => 'THE REMOVAL MESSAGE'
   */
  const clearForAntigravityRemoval = async (
    message: string,
  ): Promise<string> => {
    const cleared = await runUntilLapse(
      (onLapse: (step: 'saved setup') => void) =>
        afterAntigravityClear(
          writeAntigravitySavedSetup(() => undefined, onLapse),
          message,
        ),
    )
    if ('value' in cleared) return cleared.value
    // The clear that goes on says in the Output when it ended; a failure of it is written there by its own words.
    void cleared.run.then(() =>
      diagnostics.info(antigravityLateEndLine('removal')),
    )
    return `${message} ${ANTIGRAVITY_REMOVAL_CLEAR_PENDING_SENTENCE}`
  }
  /** Removes the skill Codebook placed for Antigravity and forgets its record of the MCP entry once the entry is gone, after the learner confirmed; Codebook never edits Antigravity's MCP config and never runs the editor's program, so the result names the command that removes the entry. The saved setup of this workspace is cleared whatever the removal answers (it may refuse a piece), so the next activation starts no agent server; a clear the editor's storage refuses never hides the removal's result or refusal, which come first, followed by the sentence that the saved setup stands ({@link afterAntigravityClear}), and a clear it does not answer within the budget is named the same way ({@link clearForAntigravityRemoval}). A setup command of this window that has not answered ends first, while a setup run that goes on after its command answered ({@link antigravityBackgroundSetup}) is not waited for: the removal's clear queues behind its write. Either run sees the confirmation at its next check and takes itself back, stopping the agent server it alone started ({@link antigravitySetupRefusal}). A paste notice shown before checks nothing afterwards ({@link isAntigravityNoticeCurrent}). @example await removeAntigravityChat() */
  const removeAntigravityChat = async (): Promise<void> => {
    if (!isAntigravityHost)
      throw new Error('This command is available in Antigravity only.')
    const confirmAction = 'Remove Antigravity setup'
    const choice = await vscode.window.showWarningMessage(
      "Remove the Codebook skill from Antigravity? Antigravity's App, CLI and IDE share it. Codebook never removes its MCP server or edits ~/.gemini/config/mcp_config.json; the result names the command that does.",
      { modal: true },
      confirmAction,
    )
    if (choice !== confirmAction) return
    antigravityRemovalsInFlight += 1
    try {
      // An Antigravity Wiki skill step of this window that is still running would rewrite the skill after removal: abort and await it within grace, leaving everything untouched if it does not settle.
      if (!(await endWikiSkillSteps())) {
        void showNotice(
          'warning',
          WIKI_ANTIGRAVITY_SKILL_REMOVAL_STEP_RUNNING_SENTENCE,
        )
        return
      }
      antigravityRemovalsConfirmed += 1
      // A setup that is still going would place again what this removal takes away.
      await antigravitySetup?.catch(() => undefined)
      const [removal] = await Promise.allSettled([
        removeAntigravitySetup(antigravitySetupInput()),
      ])
      // The learner confirmed, so the saved setup goes whatever the removal answers: one it refuses in part (an edited skill, a config it cannot use) would otherwise leave it, and the next window load would start the agent server again.
      const answer = await clearForAntigravityRemoval(
        removal.status === 'fulfilled'
          ? antigravityRemovalMessage(removal.value)
          : thrownMessage(removal.reason),
      )
      if (removal.status === 'rejected') throw new Error(answer)
      void showNotice('information', answer)
    } finally {
      antigravityRemovalsInFlight -= 1
    }
  }
  /**
   * Brings an earlier Antigravity setup to this installation at window load: the launcher's pointer follows this installation, the skill is checked and the recorded Node is looked for, with no program run; a window that never ran the setup changes nothing. A failure is one warning with the step to run. Called once at activation; the reconnect at load reads its answer ({@link antigravitySetupStandsAtLoad}).
   * @returns Resolves to the message of the failure its warning named once it showed that warning, `undefined` otherwise (also in every other editor); it never rejects.
   * @example await refreshAntigravitySetupAtLoad() // => 'THE RECEIPT CANNOT BE READ' when the skill's receipt cannot be read
   */
  const refreshAntigravitySetupAtLoad = async (): Promise<
    string | undefined
  > => {
    if (!isAntigravityHost) return undefined
    try {
      await refreshAntigravity(antigravitySetupInput())
      return undefined
    } catch (error) {
      void showNotice(
        'warning',
        noticeWithSetupStep(
          'Codebook could not refresh its Antigravity setup',
          error,
          `Run ${SET_UP_AI_CHAT_COMMAND} again.`,
        ),
      )
      return thrownMessage(error)
    }
  }
  /**
   * Decides at window load whether the saved Antigravity setup still stands before the reconnect starts its agent server: it stands while Codebook's receipt names its skill as installed ({@link hasInstalledAntigravitySkill}, the check the setup makes of itself). A removal that took the skill while its clear of the saved setup waited behind a save the editor's storage did not answer leaves that setup saved once the window reloads, because the reload drops the queue that clear waited in; the window then starts no agent server and clears the saved setup ({@link clearRemovedAntigravitySetupAtLoad}). A receipt that cannot be read starts nothing and keeps the saved setup; the refresh at load reads the same receipt, so when it already warned of this same failure, its warning is the only one, while a refresh that warned of another failure leaves the receipt's its own warning. Called by the reconnect at activation through {@link savedChatSetupCheckAtLoad}.
   * @param loadRefreshWarning - The message of the failure the refresh at window load warned of, `undefined` when it showed no warning ({@link refreshAntigravitySetupAtLoad}); read only when the receipt cannot be read.
   * @returns `true` while the skill is installed; `false` once the window decided to start nothing, also for a receipt that cannot be read when the refresh at load warned of that same failure.
   * @throws The receipt's refusal when it cannot be read and the refresh at load warned of no such failure, which the reconnect shows as its warning, starting nothing.
   * @example await antigravitySetupStandsAtLoad(refreshAntigravitySetupAtLoad()) // => false after Codebook: Remove Antigravity Setup took the skill
   */
  const antigravitySetupStandsAtLoad = async (
    loadRefreshWarning: Promise<string | undefined>,
  ): Promise<boolean> => {
    // Read before the look, so the clear keeps only a save that a setup of this window made since.
    const setupsSavedBefore = antigravitySetupsSaved
    let isInstalled: boolean
    try {
      isInstalled = await hasInstalledAntigravitySkill(
        context.globalStorageUri.fsPath,
      )
    } catch (error) {
      // The refresh at load reads this same receipt; when it already warned of this same failure, a second warning would repeat it.
      if ((await loadRefreshWarning) === thrownMessage(error)) return false
      throw error
    }
    if (isInstalled) return true
    await clearRemovedAntigravitySetupAtLoad(setupsSavedBefore)
    return false
  }
  /**
   * Clears, at window load, the saved Antigravity setup whose skill Codebook's receipt no longer names as installed, in its turn of {@link inSavedSetupQueue}, and once it cleared says so in one Output line ({@link ANTIGRAVITY_SETUP_REMOVED_AT_LOAD_LINE}). A setup of this window that saved since the look ({@link antigravitySetupsSaved} moved) keeps its save, and nothing is written; another window that placed the skill again changes nothing here, since this window's saved setup is the removed one. A clear the editor's storage refuses writes its failure to the Output instead, and the saved setup stays. Called by {@link antigravitySetupStandsAtLoad}.
   * @param setupsSavedBefore - {@link antigravitySetupsSaved} when the look at the receipt began.
   * @returns Resolves once the clear's turn ended; it never rejects.
   * @example await clearRemovedAntigravitySetupAtLoad(0) // Output: "Codebook's Antigravity setup was removed (…)"
   */
  const clearRemovedAntigravitySetupAtLoad = (
    setupsSavedBefore: number,
  ): Promise<void> =>
    inSavedSetupQueue(async () => {
      // A setup of this window saved since the look, so the setup it saved stays and nothing was cleared.
      if (antigravitySetupsSaved !== setupsSavedBefore) return
      await context.workspaceState.update('codebook.aiChatSetup', undefined)
      diagnostics.info(ANTIGRAVITY_SETUP_REMOVED_AT_LOAD_LINE)
    }).catch(reportAntigravityClearFailure)
  /**
   * Starts the check at window load of whether this window's saved AI chat setup still stands, before the reconnect starts its agent server: Devin Desktop's refresh decides it ({@link refreshDevinSetup}) and Antigravity's skill receipt does ({@link antigravitySetupStandsAtLoad}). Once that check ended, the reconnect of either editor still starts nothing when, during the check, the learner ran Stop Agent Server, the workspace's folders changed ({@link workspaceFolderGeneration}, also a change that left the first folder open) or no longer name the folder the saved setup names, or a removal began in this window, also one that already ended ({@link devinRemoving}, {@link devinRemovalsBegun}, {@link antigravityRemovalsConfirmed}), so the automatic start never undoes what the learner asked for meanwhile. The saved setup of every other editor stands with no check. Called by the reconnect at activation.
   * @param antigravityLoadRefreshWarning - The failure the refresh at window load warned of ({@link refreshAntigravitySetupAtLoad}), handed to Antigravity's check.
   * @returns The check, which resolves to whether the reconnect may start the agent server; `undefined` when there is none to wait for.
   * @throws Through the returned check, the refusal of the check itself (an Antigravity receipt that cannot be read, a Devin Desktop refresh that failed), which the reconnect shows as its warning.
   * @example await savedChatSetupCheckAtLoad(refreshAntigravitySetupAtLoad()) // => false in an Antigravity window where Stop Agent Server ran during the check
   */
  const savedChatSetupCheckAtLoad = (
    antigravityLoadRefreshWarning: Promise<string | undefined>,
  ): Promise<boolean> | undefined => {
    // Counted before the check: a Stop Agent Server asked for during it stops nothing (no server runs yet), as {@link awaitReplacedReaders} counts it, and a folder change or a removal that ended during it leaves only its count behind.
    const stopsAskedBefore = stopsAskedFor
    const antigravityRemovalsBefore = antigravityRemovalsConfirmed
    const devinRemovalsBefore = devinRemovalsBegun
    const folderGenerationBefore = workspaceFolderGeneration
    const hostCheck = isDevinHost
      ? refreshDevinSetup()
      : isAntigravityHost
        ? antigravitySetupStandsAtLoad(antigravityLoadRefreshWarning)
        : undefined
    // No check: the reconnect of a VS Code or Cursor window starts its server without waiting a turn.
    if (!hostCheck) return undefined
    return hostCheck.then(
      (doesSetupStand) =>
        doesSetupStand &&
        !devinRemoving &&
        devinRemovalsBegun === devinRemovalsBefore &&
        antigravityRemovalsConfirmed === antigravityRemovalsBefore &&
        workspaceFolderGeneration === folderGenerationBefore &&
        setupMatchesCurrentWorkspace() &&
        stopsAskedFor === stopsAskedBefore,
    )
  }
  /** Coalesces overlapping Cursor setup commands so removal can await the whole deployment and saved state; a VS Code window sets up Copilot Chat, then the Claude Code and the Codex extension where they are installed, adds each run to {@link allAiChatSetupRunsSettled} for the removals and returns the run itself to the caller. @example await setupAiChat() */
  const setupAiChat = (): Promise<void> => {
    if (isDevinHost) return setupDevinChat()
    // The Copilot setup below never runs in Antigravity: its Agent panel reaches Codebook through an entry in its own MCP config, not through a provider.
    if (isAntigravityHost) return setupAntigravityChat()
    if (!isCursorHost) {
      const run = performSetupAiChat()
        .then(() => claudeSetup.setUpIfInstalled())
        .then(() => codexSetup.setUpIfInstalled())
      allAiChatSetupRunsSettled = Promise.allSettled([
        allAiChatSetupRunsSettled,
        run,
      ]).then(() => undefined)
      return run
    }
    assertCursorSetupAvailable()
    if (cursorSetup) return cursorSetup
    const attempt = performSetupAiChat()
    const tracked = attempt.finally(() => {
      if (cursorSetup === tracked) cursorSetup = undefined
    })
    cursorSetup = tracked
    return tracked
  }
  if (shouldRegisterMcpProvider(editorKind, vscode)) {
    const changes = new vscode.EventEmitter<void>()
    /** The definition's version: it changes with the token generation, so the Local harness resolves the definition again, with the new bearer, after the token was switched. */
    const mcpDefinitionVersion = (
      current: NonNullable<typeof running>,
    ): string =>
      `${EXTENSION_VERSION}-${current.service.instanceId}-${current.endpoint.tokenGeneration}`
    notifyMcpDefinitions = (): void => changes.fire()
    context.subscriptions.push(
      changes,
      vscode.lm.registerMcpServerDefinitionProvider(
        'laststance.codebook.currentWorkspace',
        {
          onDidChangeMcpServerDefinitions: changes.event,
          provideMcpServerDefinitions: () => {
            if (!running || !setupMatchesCurrentWorkspace()) return []
            const version = mcpDefinitionVersion(running)
            // Devin Local reads its own MCP config, so Devin Desktop lists the server without its bearer and nothing else can connect.
            if (isDevinHost)
              return [
                new vscode.McpHttpServerDefinition(
                  'Codebook',
                  vscode.Uri.parse(running.endpoint.descriptor.url),
                  {},
                  version,
                ),
              ]
            const bridge = vscodeBridgeLaunch(
              context.extensionPath,
              running.descriptorPath,
            )
            return [
              new vscode.McpStdioServerDefinition(
                'Codebook',
                bridge.command,
                bridge.args,
                bridge.env,
                version,
              ),
            ]
          },
          // Only the Local harness resolves a definition: it starts a stopped server here and gets the bearer in memory, over HTTP as before.
          resolveMcpServerDefinition: async (definition) => {
            if (!setupMatchesCurrentWorkspace())
              throw new Error(
                `Run ${SET_UP_AI_CHAT_COMMAND} for this workspace.`,
              )
            await start()
            if (!running) throw new Error('Codebook server did not start.')
            const descriptor = running.endpoint.descriptor
            return new vscode.McpHttpServerDefinition(
              definition.label,
              vscode.Uri.parse(descriptor.url),
              { Authorization: `Bearer ${descriptor.token}` },
              mcpDefinitionVersion(running),
            )
          },
        },
      ),
    )
  }
  /**
   * Shuts the extension down when the window closes: stops the agent server, disposes both readers, waits for a Wiki update it stopped and for a start it ended in the Cursor skill step, settles the Wiki reservations, makes once more each change of its Wiki markers that waits for its next attempt, and closes the DeepWiki reader; called by {@link deactivate}. A stopped watch whose record the workspace state does not hold keeps its bounded reservation for the reloaded window.
   * Every step runs whatever the step before it did. A stop that threw used to end the first three steps, so the Repository Wiki reader's dispose, which waits for accepted publications and learner writes, and the Study reader's dispose, which ends its run and saves the playback position, did not run, and a write under way was not waited for before the extension host ended.
   * It is kept apart from {@link replaceReadersAfterFolderChange}: the two share only "stop, then dispose two readers", and that handling also hands archives over, clears the readers' variables, makes new readers and names each failed step for its notice, none of which a closing window may do.
   * @throws The first failure of its steps, after all of them ran, so that the editor still logs it.
   * @example await stopExtension()
   */
  stopExtension = async (): Promise<void> => {
    isExtensionStopping = true
    // A closing window must not leave a watch or an unattended agent behind.
    const stoppedWikiRun = activeWikiRun
    stoppedWikiRun?.controller.abort(WIKI_UPDATE_WINDOW_CLOSING_ABORT_REASON)
    // A start in the managed skill step has claimed the marker and has no run to abort: ending the step makes it leave the marker (removed, or a taken-over reservation written back), which is waited for below so that the reservation is registered before the reservations are dropped.
    const startInSkillStep = wikiSkillStepStop ? wikiStart?.attempt : undefined
    abortWikiSkillSteps()
    const failures: unknown[] = []
    for (const step of [
      // Owned runtimes are released first; an in-flight or failing browser reader close cannot strand them.
      (): Promise<void> => stopOnRequest(),
      // An open saved-session setup closes without a notice and releases its folder.
      (): Promise<void> | undefined => savedSessionInstall?.dispose(),
      // Waits for the accepted publications and the learner's writes.
      (): Promise<void> | undefined => repositoryReader?.dispose(),
      // Ends the reader's run and saves the playback position.
      (): Promise<void> | undefined => reader?.dispose(),
      // The Cursor agent gets its termination grace to close; an agent that does not is not waited for longer. How the run ended is recorded by the run itself; shutdown only waits for it.
      (): Promise<unknown> | undefined =>
        stoppedWikiRun &&
        settledWithin(
          stoppedWikiRun.settled.catch(() => undefined),
          WIKI_CURSOR_TERMINATION_GRACE_MS,
        ),
      // The refused start's cleanup gets the same short grace; a start that does not leave in time is left to its marker's own bound.
      (): Promise<unknown> | undefined =>
        startInSkillStep &&
        settledWithin(
          startInSkillStep.catch(() => undefined),
          WIKI_CURSOR_TERMINATION_GRACE_MS,
        ),
      (): Promise<void> => dropWikiReservations(),
      // A marker whose change waits for its next attempt would otherwise count for other windows until it expires.
      (): Promise<void> => retryWikiMarkerChangesNow(),
      (): Promise<void> | undefined => deepWikiReader?.close(),
      // A window that is gone leaves no mark for a later one with its process id.
      (): Promise<void> => idleMark.update(),
    ]) {
      try {
        await step()
      } catch (thrown) {
        failures.push(thrown)
      }
    }
    if (failures.length) throw failures[0]
  }
  /** Resolves the opened project and the Wiki folder its setting names, without reading the folder. @example await wikiLocation() // => { projectRoot: '/repo', outputDirectory: '/repo/.codebook/wiki' } */
  const wikiLocation = async (): Promise<{
    projectRoot: string
    outputDirectory: string
  }> => {
    const projectRoot = await realpath(requireWorkspace())
    const setting = vscode.workspace
      .getConfiguration('codebook')
      .get<string>('wikiOutputDirectory', '.codebook/wiki')
    return {
      projectRoot,
      outputDirectory: resolveDeepWikiDirectory(projectRoot, setting),
    }
  }
  /** Checks that the Wiki folder holds this opened project's Wiki, before the browser entry or an update uses the folder. @throws When the manifest is missing or no regular file ({@link readWikiFileToOpen}), is no JSON object of this schema or belongs to another checkout. @example await assertWikiOwner('/repo', '/repo/.codebook/wiki') */
  const assertWikiOwner = async (
    projectRoot: string,
    outputDirectory: string,
  ): Promise<void> => {
    // A generated page from another checkout must not masquerade as this project's Wiki.
    if (!(await isWikiOwnedBy(projectRoot, outputDirectory)))
      throw new Error(
        'The DeepWiki manifest does not identify this opened project.',
      )
  }
  /** Says whether the Wiki folder holds this opened project's Wiki, also one that came here with the project ({@link manifestOfProjectWiki}); called by {@link assertWikiOwner} and by a generation's end, which tells a manifest it cannot read apart from one of another checkout. @throws When the manifest is missing or no regular file ({@link readWikiFileToOpen}), or no JSON. @example await isWikiOwnedBy('/repo', '/repo/.codebook/wiki') // => true */
  const isWikiOwnedBy = async (
    projectRoot: string,
    outputDirectory: string,
  ): Promise<boolean> => {
    // The manifest is read as a file of the Wiki folder, never through a link and never past its bound.
    const manifestBytes = await readWikiFileToOpen(
      join(outputDirectory, WIKI_MANIFEST_FILE),
      'manifest',
    )
    return (
      (await manifestOfProjectWiki(
        manifestBytes,
        outputDirectory,
        projectRoot,
      )) !== undefined
    )
  }
  /** Checks the generated Wiki's owner and its entry page before the browser entry opens it, each read as a file of the Wiki folder and never through a link ({@link readWikiFileToOpen}), and only after none was found at the Wiki folder or on its path in the project (a link, a file, or a folder whose real path leaves the project; {@link assertNoLinkOnWikiPath}); an update checks the owner alone, so a deleted entry page reaches its start check. @example await currentDeepWiki() // => { projectRoot, outputDirectory, entry } */
  const currentDeepWiki = async () => {
    const { projectRoot, outputDirectory } = await wikiLocation()
    // Nothing of the Wiki is read through a link on its folder's path in the project, not even the manifest the owner check reads.
    await assertNoLinkOnWikiPath(outputDirectory, projectRoot)
    await assertWikiOwner(projectRoot, outputDirectory)
    const entry = join(outputDirectory, WIKI_ENTRY_FILE)
    await readWikiFileToOpen(entry, 'entry page')
    return { projectRoot, outputDirectory, entry }
  }
  /** Says whether a manifest file stands in a Wiki folder, also one that cannot be read at this moment; a link or a pipe at its place is none, as for a start. Asked before a missing Wiki is told and for the step that a failed open names. @example await hasWikiManifest('/repo/.codebook/wiki') // => false before the first generation */
  const hasWikiManifest = async (outputDirectory: string): Promise<boolean> =>
    (await readWikiPublishToken(outputDirectory).catch(() => 'unreadable')) !==
    undefined
  /** Says whether the Wiki folder holds no Wiki at all: no manifest, and nothing a publish left that a start would refuse (a publish swaps the folder with its journal beside it); called by Open LLM Wiki in Browser before it opens the Wiki. @returns The folder and its label when it holds no Wiki; `undefined` otherwise. @throws The refusal of a link or a file on the folder's path in the project ({@link assertNoLinkOnWikiPath}). @example await findMissingWiki() // => { outputDirectory: '/repo/.codebook/wiki', outputLabel: '.codebook/wiki' } */
  const findMissingWiki = async (): Promise<WikiUpdateOutput | undefined> => {
    const { projectRoot, outputDirectory } = await wikiLocation()
    // Nothing of the Wiki is read through a link on its folder's path in the project.
    await assertNoLinkOnWikiPath(outputDirectory, projectRoot)
    // A Wiki that is there is no missing one: the open's own checks name what is wrong with it.
    if (await hasWikiManifest(outputDirectory)) return undefined
    // A publish in progress or stopped is no missing Wiki: the open's own failure names it.
    if (await findWikiUpdateStartBlock(outputDirectory, projectRoot))
      return undefined
    return {
      outputDirectory,
      outputLabel: wikiOutputLabel(projectRoot, outputDirectory),
    }
  }
  /**
   * Tells the learner that a folder holds no LLM Wiki, with Generate LLM Wiki, unless a generation is under way: this window's own run is told as a second start is ({@link showWikiUpdateRunning}), another window's run that runs or is starting by its own sentence ({@link describeOtherWikiWindow}); called by Open LLM Wiki in Browser and Update LLM Wiki for a folder without a Wiki.
   * Why: while a first generation runs there is no Wiki yet, and a Generate button would only lead to a refusal (/ship review pass 3, Cycle 0055 pt1).
   * @param wikiOutput - The Wiki folder, beside which another window's marker lies, and its label.
   * @param isStartUnderWay - Whether a start of this window is under way that has not begun its run; Update LLM Wiki's own check passes none, since that start is its own.
   * @example await showMissingWikiNotice({ outputDirectory: '/repo/.codebook/wiki', outputLabel: '.codebook/wiki' })
   */
  const showMissingWikiNotice = async (
    wikiOutput: WikiUpdateOutput,
    isStartUnderWay = false,
  ): Promise<void> => {
    // This window's own generation: its progress, as a second start is told.
    if (wikiUpdateRun.isRunning()) {
      showWikiUpdateRunning()
      return
    }
    // A start of this window that has not begun its run yet (its checks, the confirmation, the claim) is told as starting, never offered once more.
    if (isStartUnderWay) {
      void showNotice('information', WIKI_RUN_STARTING_SENTENCE)
      return
    }
    const holder = await findWikiRunHolder(wikiOutput.outputDirectory)
    // Another window's run that runs or starts now: its own sentence, never a Generate it would refuse.
    if (holder) {
      void showNotice(
        'information',
        describeOtherWikiWindow(holder, 'generate'),
      )
      return
    }
    showWikiActionNotice('error', describeMissingWiki(wikiOutput.outputLabel), [
      GENERATE_WIKI_ACTION,
    ])
  }
  /**
   * Names another window's run beside a Wiki folder: a marker that is being written, or one of a run that has not stopped its watch; called by {@link showMissingWikiNotice}.
   * @param outputDirectory - The Wiki folder.
   * @returns The marker's holder; `undefined` for none, a stopped watch's reservation, this window's own marker or a look that failed.
   * @example await findWikiRunHolder('/repo/.codebook/wiki') // => { pid: 4242, windowId: '3f6c', host: 'vscode', startedAtMs: 1_790_000_000_000, runKind: 'generate' }
   */
  const findWikiRunHolder = async (
    outputDirectory: string,
  ): Promise<Parameters<typeof describeOtherWikiWindow>[0] | undefined> => {
    const markerLook = await readLiveWikiUpdateMarker(
      outputDirectory,
      wikiWindowId,
    ).catch(() => undefined)
    if (markerLook?.kind === 'being-written') return markerLook.heldBy
    // A stopped watch's reservation is told by the Generate it refuses, with its override.
    if (
      markerLook?.kind === 'live' &&
      markerLook.heldBy.watchEndedAtMs === undefined
    )
      return markerLook.heldBy
    return undefined
  }
  /** Reads the published manifest's identity and its freshness against the project; undefined while it is missing, mid-replacement or invalid. @example await inspectPublishedWiki('/repo', '/repo/.codebook/wiki') // => { identity: 'a1b2c3d4e5f6+0f9e8d7c', revision: 'a1b2c3d4e5f6', index: '0f9e8d7c', freshness: { status: 'current', changedPaths: [], addedPaths: [] } } */
  const inspectPublishedWiki = async (
    projectRoot: string,
    outputDirectory: string,
  ): Promise<WikiUpdateEndFacts['published']> => {
    try {
      const published = await readDeepWikiManifest(outputDirectory, projectRoot)
      return {
        ...wikiManifestIdentity(published.sources, published.revision),
        freshness: await inspectDeepWikiFreshness(
          projectRoot,
          published.sources,
          published.revision,
          published.excludedPaths,
          { outputDirectory, indexedKinds: published.indexedKinds },
        ),
      }
    } catch {
      return undefined
    }
  }
  /** Writes the Output › Codebook record of the run that just ended ({@link wikiRunRecord}), from the state just recorded; called by {@link finishWikiUpdate} for a run and by {@link showWikiUpdateNotice} for a refused start and "already current". It never throws: a record the channel cannot take has nobody to report to. @param details - The run's kind, and for a run its start and the Cursor agent's exit. @example writeWikiRunRecord({ runKind: 'update' }) */
  const writeWikiRunRecord = (details: {
    runKind: WikiRunKind
    startedAt?: string
    agentExit?: WikiAgentExit
  }): void => {
    const ended = wikiUpdateRun.status()
    if (ended.state === 'idle' || ended.state === 'running') return
    try {
      output?.info(wikiRunRecord(ended, details))
    } catch {
      // A disposed channel has nowhere to write; the notice still tells the end.
    }
  }
  /** The command each button of a generation's notice runs ({@link wikiGenerateNotice}). */
  const WIKI_NOTICE_ACTION_COMMANDS: Record<string, string> = {
    [OPEN_WIKI_IN_BROWSER_ACTION]: OPEN_DEEP_WIKI_COMMAND,
    [UPDATE_WIKI_ACTION]: UPDATE_DEEP_WIKI_COMMAND,
    [GENERATE_WIKI_ACTION]: GENERATE_DEEP_WIKI_COMMAND,
  }
  /** Shows a notice whose buttons each start a Codebook command ({@link WIKI_NOTICE_ACTION_COMMANDS}); the pressed button's command tells the learner itself what failed. @example showWikiActionNotice('error', 'Codebook found no LLM Wiki in .codebook/wiki.', [GENERATE_WIKI_ACTION]) */
  const showWikiActionNotice = (
    severity: NoticeSeverity,
    message: string,
    actions: readonly string[],
  ): void => {
    void showNotice(severity, message, ...actions).then(
      (choice) => {
        const command = choice && WIKI_NOTICE_ACTION_COMMANDS[choice]
        // The command's own handler tells the learner why it did not run; its rejection has nobody else to go to.
        if (command)
          void vscode.commands
            .executeCommand(command)
            .then(undefined, () => undefined)
      },
      // A notification the editor could not show has nobody to report to either.
      () => undefined,
    )
  }
  /** Tells the learner in the editor how a generation just ended ({@link wikiGenerateNotice}), with the buttons of its next step; called by {@link finishWikiUpdate} for a run of kind `generate`. @example showWikiGenerateNotice() */
  const showWikiGenerateNotice = (): void => {
    if (isExtensionStopping) return
    const notice = wikiGenerateNotice(wikiUpdateRun.status())
    if (notice)
      showWikiActionNotice(notice.severity, notice.message, notice.actions)
  }
  /** Tells the learner in the editor how the update just ended, in the page's own sentence, and writes its record; called after every recorded ending of an update, also a refused start and "already current". An ending that asks for a step offers to open the Wiki; `onUpdateAnyway` adds the button that starts the update although an earlier chat's leftover is in the way. @param run - The run that ended, whose start and agent exit its record names; absent for a refused start and "already current". @example showWikiUpdateNotice() */
  const showWikiUpdateNotice = (
    onUpdateAnyway?: () => void,
    run?: WikiRun,
  ): void => {
    writeWikiRunRecord(
      run ? wikiRunRecordDetails(run) : { runKind: 'update' as const },
    )
    if (isExtensionStopping) return
    const notice = wikiUpdateNotice(wikiUpdateRun.status())
    if (!notice) return
    void showNotice(
      notice.severity,
      notice.message,
      ...(onUpdateAnyway ? [UPDATE_ANYWAY_ACTION] : []),
      ...notice.actions,
    ).then(
      (choice) => {
        if (choice === UPDATE_ANYWAY_ACTION) onUpdateAnyway?.()
        else if (choice === OPEN_WIKI_ACTION)
          // The command's own handler tells the learner why the Wiki did not open; its rejection has nobody else to go to.
          void vscode.commands
            .executeCommand(OPEN_DEEP_WIKI_COMMAND)
            .then(undefined, () => undefined)
      },
      // A notification the editor could not show has nobody to report to either.
      () => undefined,
    )
  }
  /** Names where the running update's progress can be read in the editor now, for {@link showWikiUpdateRunning}: none in an editor that cannot show the run; the status bar entry that follows the chat's first sign while a VS Code update still waits for it; otherwise the status bar entry of the VS Code watch or the notification of the Cursor agent's run, which is shown. @example wikiProgressPlace() // => 'awaited-chat' while a VS Code update waits for the chat's first sign */
  const wikiProgressPlace = (): WikiUpdateProgressPlace => {
    // A Cursor run is a progress notification ({@link withCancellableProgress}), which an editor without the progress API does not show.
    if (isCursorHost) {
      if (!vscode.window.withProgress) return 'reader-only'
      return 'notification'
    }
    // A VS Code watch is an entry of the status bar ({@link withWikiChatWatchStatus}), which an editor without the status bar API does not show.
    if (!vscode.window.createStatusBarItem) return 'reader-only'
    return activeWikiRun?.awaitsChat ? 'awaited-chat' : 'status-bar'
  }
  /** Tells the learner that a second start was refused and where the first run's progress is at this moment ({@link describeSecondWikiUpdateStart}). @example showWikiUpdateRunning() */
  const showWikiUpdateRunning = (): void => {
    const running = wikiUpdateRun.status()
    void showNotice(
      'information',
      describeSecondWikiUpdateStart(
        wikiProgressPlace(),
        // A generation's refusal names no browser reader: its project has no Wiki page yet.
        running.state === 'running' ? running.runKind : undefined,
      ),
    )
  }
  /**
   * Answers a press of Generate, Update or Copy Request Again while a run of this window goes on: a request that still waits to be pasted is copied once more, every other run is told as going on ({@link showWikiUpdateRunning}).
   * Why: the clipboard holds the request only until the next copy, Codebook's own of a page question included, and nothing else brings it back.
   * @example await answerPressDuringWikiRun()
   */
  const answerPressDuringWikiRun = async (): Promise<void> => {
    const running = wikiUpdateRun.status()
    const pressedRun = activeWikiRun
    // Once the chat works on the request, another copy could only start a second run beside it.
    if (
      running.state !== 'running' ||
      running.requestCopiedAt === undefined ||
      !pressedRun?.copyRequest
    ) {
      showWikiUpdateRunning()
      return
    }
    const copy = await pressedRun.copyRequest().catch((error: unknown) => ({
      isCopied: false,
      message: thrownMessage(error),
    }))
    // A copy that ends after its run must not mark the run after it.
    if (copy.isCopied && activeWikiRun === pressedRun)
      wikiUpdateRun.markRequestCopied()
    void showNotice(copy.isCopied ? 'information' : 'error', copy.message)
  }
  /** What a run's Output record names besides its end ({@link wikiRunRecord}): its kind, its start and the Cursor agent's exit. @example wikiRunRecordDetails(run) // => { runKind: 'generate', startedAt: '2026-10-26T04:30:04.000Z', agentExit: undefined } */
  const wikiRunRecordDetails = (
    run: WikiRun,
  ): Parameters<typeof writeWikiRunRecord>[0] => ({
    runKind: run.kind,
    startedAt: new Date(run.startedAtMs).toISOString(),
    agentExit: run.agentExit,
  })
  /** Keeps the last Wiki update's record in memory and workspace storage; called by {@link finishWikiUpdate}. The open window does not wait for storage before showing the end. A refusal stays in memory and leaves the reservation as the reload's fallback at shutdown. @param record - The latest run's durable control facts. @returns A non-rejecting promise: `true` when stored, `false` when storage refused it. @example await rememberLastWikiRun({ outputDirectory: '/repo/.codebook/wiki', startedAtMs: 1_000, endedAtMs: 2_000, mayAgentStillWork: true, candidateNames: [] }) // => true */
  const rememberLastWikiRun = (record: WikiLastRun): Promise<boolean> => {
    lastWikiRuns.set(record.outputDirectory, record)
    const written = Promise.resolve()
      .then(() =>
        context.workspaceState.update(WIKI_UPDATE_LAST_RUN_STATE_KEY, record),
      )
      .then(
        () => true,
        () => false,
      )
    lastWikiRunWrite = { outputDirectory: record.outputDirectory, written }
    return written
  }
  /** What a run hands to its end: what it observed itself, without a look at the disk. */
  type ObservedWikiRunEnd = Partial<
    Pick<
      WikiUpdateEndFacts,
      | 'cancelled'
      | 'timedOut'
      | 'wasSilent'
      | 'blockingPaths'
      | 'failure'
      | 'isFailureCodebookSentence'
      | 'mayBeReplacedLater'
    >
  > & {
    publish?: { token: string; published: WikiUpdateEndFacts['published'] }
    /** True when the run ended before sending any request to the editor agent (e.g. Antigravity aborted or failed before `triggerSend`), so no reservation is kept. */
    wasRequestNeverSent?: true
  }
  /** Reads the published manifest at a run's end, and only when the site on disk is not the one the run started from; called by {@link readWikiSiteAtEnd}. @example await readPublishedIfReplaced(run, 'a@1') // => undefined for a run that started from 'a@1' */
  const readPublishedIfReplaced = async (
    run: WikiRun,
    tokenAtEnd: string | undefined,
  ): Promise<WikiUpdateEndFacts['published']> =>
    tokenAtEnd === run.tokenAtStart
      ? undefined
      : inspectPublishedWiki(run.projectRoot, run.outputDirectory)
  /** Reads what the disk says of a run that ended: the publish token, the publication identity and the published manifest, the last two as the watch saw them when it saw the publish; called by {@link readWikiUpdateEnd}. @throws What a read of the disk throws. @example await readWikiSiteAtEnd(run, undefined) // => { tokenAtEnd: 'a@1', publicationAtEnd: 'a@7', published: undefined } */
  const readWikiSiteAtEnd = async (
    run: WikiRun,
    seenPublish: ObservedWikiRunEnd['publish'],
  ): Promise<
    Pick<WikiUpdateEndFacts, 'tokenAtEnd' | 'publicationAtEnd' | 'published'>
  > => {
    const tokenAtEnd = await readWikiPublishToken(run.outputDirectory)
    // A publish the watch saw is taken as it saw it.
    if (seenPublish)
      return {
        tokenAtEnd,
        publicationAtEnd: seenPublish.token,
        published:
          seenPublish.published ??
          (await readPublishedIfReplaced(run, tokenAtEnd)),
      }
    return {
      tokenAtEnd,
      publicationAtEnd: await readWikiPublicationIdentity(run.outputDirectory),
      published: await readPublishedIfReplaced(run, tokenAtEnd),
    }
  }
  /** Decides how a run of either host ended from the disk: reads the site again ({@link readWikiSiteAtEnd}) and lets {@link classifyWikiUpdateEnd} decide; called by {@link finishWikiUpdate}. @returns The end, and whether the Wiki has a new publication since the run's start: only the Codebook publisher writes one, so a chat's publish is on disk. @throws What a read of the disk throws; the caller then ends the run without the disk. @example await readWikiUpdateEnd(run, { cancelled: true }) // => { end: { state: 'cancelled', site: 'kept' }, hasNewPublication: false } */
  const readWikiUpdateEnd = async (
    run: WikiRun,
    observed: ObservedWikiRunEnd,
  ): Promise<{ end: WikiUpdateEnd; hasNewPublication: boolean }> => {
    const siteAtEnd = await readWikiSiteAtEnd(run, observed.publish)
    const hasNewPublication =
      siteAtEnd.publicationAtEnd !== undefined &&
      siteAtEnd.publicationAtEnd !== run.publicationAtStart
    return {
      end: classifyWikiUpdateEnd({
        runKind: run.kind,
        outputLabel: run.outputLabel,
        generatedSiteProblem: await findGeneratedSiteProblem(
          run,
          hasNewPublication,
        ),
        host: run.host,
        cancelled: observed.cancelled ?? false,
        timedOut: observed.timedOut ?? false,
        wasSilent: observed.wasSilent,
        tokenAtStart: run.tokenAtStart,
        publicationAtStart: run.publicationAtStart,
        ...siteAtEnd,
        uncoveredAtStart: run.uncoveredAtStart,
        blockingPaths: observed.blockingPaths ?? [],
        failure: observed.failure,
        isFailureCodebookSentence: observed.isFailureCodebookSentence,
        mayBeReplacedLater: observed.mayBeReplacedLater,
        wasRequestNeverSent: observed.wasRequestNeverSent,
      }),
      hasNewPublication,
    }
  }
  /** Checks a generation's new publication for its owner and its entry page ({@link findGeneratedWikiProblem}); called by {@link readWikiUpdateEnd}. @param hasNewPublication - Whether the publisher's receipt names a manifest that was not there at the start. @returns The failed check's sentence; `undefined` for an update, for no new publication and when both checks pass. @example await findGeneratedSiteProblem(run, true) // => undefined */
  const findGeneratedSiteProblem = async (
    run: WikiRun,
    hasNewPublication: boolean,
  ): Promise<string | undefined> =>
    run.kind === 'generate' && hasNewPublication
      ? findGeneratedWikiProblem(
          {
            isOwnedByProject: () =>
              isWikiOwnedBy(run.projectRoot, run.outputDirectory),
            readEntryPage: () =>
              readWikiFileToOpen(
                join(run.outputDirectory, WIKI_ENTRY_FILE),
                'entry page',
              ),
          },
          run.outputLabel,
          run.host,
        )
      : undefined
  /**
   * Registers this window's reservation of a Wiki output, so that its bound removes it, the window's shutdown drops it and a start that takes it over finds what to write back; called by {@link settleWikiRunMarker} for a stopped watch's reservation and by {@link leaveWikiMarkerOfRefusedStart} for one written back.
   * Why: a reservation without its entry is not removed at its bound, not dropped at shutdown and not seen by the next start of this window, which would release it and lose the protection of the chat that may still publish (Cycle 0056 M1).
   * @param outputDirectory - The Wiki output the reservation protects; the reservation of this output only is replaced, one this window left on another output keeps its own timer.
   * @param reservation - How to remove the marker, when that watch ended, the kind of its run and whether it is another window's marker written back.
   * @example registerWikiReservation('/repo/.codebook/wiki', { release, watchEndedAtMs: 1_790_000_900_000, runKind: 'generate' })
   */
  const registerWikiReservation = (
    outputDirectory: string,
    reservation: Omit<WikiReservationEntry, 'timer'>,
  ): void => {
    clearTimeout(wikiReservations.get(outputDirectory)?.timer)
    // A reservation lasts as long from the end of its watch as a silent chat is waited for, which every reader of the marker uses.
    const remainingMs =
      reservation.watchEndedAtMs + WIKI_RUN_SILENCE_LIMIT_MS - Date.now()
    wikiReservations.set(outputDirectory, {
      ...reservation,
      timer: setTimeout(
        () => {
          void dropWikiReservation(outputDirectory)
        },
        Math.max(0, remainingMs),
      ).unref(),
    })
  }
  /** Frees the Wiki for other windows at a run's end, or leaves the run's marker as the reservation of a chat that may still work; called by {@link finishWikiUpdate} last. It never rejects: a change of the marker that cannot be made now is asked for again later ({@link changeWikiMarker}), and one that still cannot be made is left to the marker's own expiry. @param endedAtMs - When the run ended, which the reservation names as the end of the watch. @param mayAgentStillWork - Whether the run's chat can still publish ({@link mayWikiChatStillPublish}). @example await settleWikiRunMarker(run, Date.now(), false) */
  const settleWikiRunMarker = async (
    run: WikiRun,
    endedAtMs: number,
    mayAgentStillWork: boolean,
    shouldRestoreTakenOver: boolean,
  ): Promise<void> => {
    if (!mayAgentStillWork) {
      if (shouldRestoreTakenOver && run.takenOverReservation !== undefined) {
        await leaveWikiMarkerOfRefusedStart(run.outputDirectory, {
          release: run.releaseMarker,
          reserve: run.reserveMarker,
          takenOver: run.takenOverReservation,
        })
        return
      }
      await changeWikiMarker(run.outputDirectory, run.releaseMarker)
      return
    }
    // Another window sees neither a run nor, before the chat staged anything, a candidate: the marker stays as a reservation for as long as a silent chat is waited for.
    await changeWikiMarker(run.outputDirectory, () =>
      run.reserveMarker(endedAtMs),
    )
    registerWikiReservation(run.outputDirectory, {
      release: run.releaseMarker,
      watchEndedAtMs: endedAtMs,
      runKind: run.kind,
      host: run.host,
    })
  }
  /** Records how a run of either host ended: lets {@link readWikiUpdateEnd} decide from the disk, stores its answer for the reader, frees the Wiki for other windows and keeps how the run ended for this window's next start. It never rejects: a run whose end cannot be read from the disk is recorded as failed without a word about the site ({@link unreadWikiUpdateEnd}), so no window stays "already updating", and a notice that cannot be shown does not keep the run's marker in place. @example await finishWikiUpdate(run, { cancelled: true }) */
  const finishWikiUpdate = async (
    run: WikiRun,
    observed: ObservedWikiRunEnd,
  ): Promise<void> => {
    // The disk says how the run ended; when it cannot be read, what the run observed itself still says whether its chat goes on.
    const { end, stoppedAs, hasNewPublication } = await readWikiUpdateEnd(
      run,
      observed,
    ).then(
      (read) => ({
        end: read.end,
        stoppedAs: read.end.state,
        hasNewPublication: read.hasNewPublication,
      }),
      (error: unknown) => ({
        ...unreadWikiUpdateEnd(observed, thrownMessage(error)),
        hasNewPublication: false,
      }),
    )
    lastWikiAgentExit = run.agentExit
    wikiUpdateRun.end(end)
    const endedAtMs = Date.now()
    // Stopping a watched chat, Antigravity or Devin Local watch does not stop the agent, and neither does a watch that broke off or an uncertain send; a Cursor agent is stopped with its run, and an Antigravity or Devin run aborted or failed before triggerSend/sendTextToChat placed or sent nothing. A chat whose publish is on disk has done its work, leaving no reservation.
    const mayAgentStillWork =
      !hasNewPublication &&
      !observed.wasRequestNeverSent &&
      mayWikiChatStillPublish(
        run.host,
        stoppedAs,
        isExtensionStopping,
        // An end the run itself marks as one its chat can publish after (a watch that broke off, a request left in the chat, or an uncertain triggerSend) leaves the reservation a stopped watch leaves.
        observed.mayBeReplacedLater ?? false,
      )
    // When a rerun took over a stopped-watch reservation (via Update/Generate anyway) yet ended before placing or sending any new request, preserve the prior run's record and restore its disk reservation instead of clearing it.
    const shouldRestoreTakenOver = Boolean(
      observed.wasRequestNeverSent &&
      !hasNewPublication &&
      run.takenOverReservation,
    )
    const persistedHost = wikiMarkerHostFields(run.host).editorHost
    const recordWritten = shouldRestoreTakenOver
      ? Promise.resolve(true)
      : rememberLastWikiRun({
          outputDirectory: run.outputDirectory,
          startedAtMs: run.startedAtMs,
          endedAtMs,
          mayAgentStillWork,
          candidateNames: [...run.seenCandidateNames],
          // A reload keeps the kind and host of a run for its stopped watch.
          ...(run.kind === 'generate' ? { runKind: run.kind } : {}),
          ...(persistedHost ? { host: persistedHost } : {}),
        })
    // The editor tells the learner in the same turn the page's status changes; the marker's file work below would put the notice a turn or more behind the page.
    try {
      if (run.kind === 'generate') {
        writeWikiRunRecord(wikiRunRecordDetails(run))
        showWikiGenerateNotice()
      } else showWikiUpdateNotice(undefined, run)
    } catch {
      // A notice the editor cannot show has nobody to report to. The end is recorded and the page shows it; the marker below must still be freed or reserved.
    }
    await settleWikiRunMarker(
      run,
      endedAtMs,
      mayAgentStillWork,
      shouldRestoreTakenOver,
    )
    // A closing window shows no notice, and its record is all its reloaded self gets of this run: the close waits until the editor's storage took it.
    if (isExtensionStopping) await recordWritten
  }
  /** Looks at this run's candidates: notes on the run state that the agent staged one, and names the learner files it would overwrite. @example await probeWikiCandidates(run) // => ['pages/notes.html'] */
  const probeWikiCandidates = async (run: WikiRun): Promise<string[]> => {
    const candidates = await listWikiCandidates(run.outputDirectory)
    const stagedSinceStart = candidates.filter(
      (candidate) => candidate.writtenAtMs >= run.startedAtMs,
    )
    // The run remembers what it saw staged: a publish that leaves one of these beside the Wiki was not this run's chat's.
    stagedSinceStart.forEach((candidate) =>
      run.seenCandidateNames.add(candidate.name),
    )
    // A look that returns after its run ended must not mark the next run.
    if (
      activeWikiRun?.controller === run.controller &&
      stagedSinceStart.length > 0
    )
      wikiUpdateRun.markCandidateStaged()
    return detectWikiPublishConflicts(
      run.outputDirectory,
      run.startedAtMs,
      candidates,
    )
  }
  /** Shows the one progress notification of a Cursor update's run and aborts the run when the learner presses its Cancel; the agent works inside it. A VS Code watch is shown in the status bar instead ({@link withWikiChatWatchStatus}). @example await withCancellableProgress('Updating LLM Wiki with Cursor Agent', run, update) */
  const withCancellableProgress = async (
    title: string,
    run: WikiRun,
    work: () => Promise<void>,
  ): Promise<void> => {
    // An editor without the progress API still runs the update, without a Cancel.
    if (!vscode.window.withProgress) return work()
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title,
        cancellable: true,
      },
      async (_, token) => {
        token.onCancellationRequested(() => run.controller.abort())
        await work()
      },
    )
  }
  /** Shows the status bar entry of a VS Code watch while the watch runs, and aborts the run when the learner presses the entry ({@link WIKI_CHAT_WATCH_CANCEL_COMMAND}), which stops watching, not the chat. It shows no notification: the editor stacks notifications over the Chat view, where any other notification pushes one that lasts the whole watch over the chat's approval buttons. @returns What the watch answered. @example await withWikiChatWatchStatus(run, () => watchForWikiPublish(run, reply)) // => { cancelled: true, … } */
  const withWikiChatWatchStatus = async <Watched>(
    run: WikiRun,
    work: () => Promise<Watched>,
  ): Promise<Watched> => {
    // An editor without the status bar API still runs the watch, without a Cancel.
    if (!vscode.window.createStatusBarItem) return work()
    const watchTooltip = panelWikiChatOf(run.host)?.watchTooltip
    const entry = showWikiChatWatchStatus(
      vscode.window,
      vscode.StatusBarAlignment.Right,
      watchTooltip,
    )
    const cancel = (): void => run.controller.abort()
    cancelShownWikiChatWatch = cancel
    try {
      return await work()
    } finally {
      // The entry and its Cancel go with the watch; a Cancel another watch set meanwhile stays.
      if (cancelShownWikiChatWatch === cancel)
        cancelShownWikiChatWatch = undefined
      entry.dispose()
    }
  }
  /** Watches for the editor agent's publish after VS Code's chat or Antigravity's Agent panel took up the request, then records the run's result for the reader; settles when the watch has stopped. For that time the status bar shows the watch and its Cancel, the same for every run ({@link withWikiChatWatchStatus}), and no notification lies over the chat's approval buttons. @param chat - Of the start in VS Code's chat: the watch of the chat's reply; omitted in Antigravity, where `triggerSend` returns immediately without a reply handle. @example await watchVsCodeWikiUpdate(run, chatStart) */
  const watchVsCodeWikiUpdate = async (
    run: WikiRun,
    chat?: WatchedWikiChat,
  ): Promise<void> => {
    const observed = await withWikiChatWatchStatus(run, () =>
      watchForWikiPublish(run, chat?.reply),
    )
    // The end is recorded after the entry is gone, so the page and the notice never tell an end while the entry still offers Cancel; and outside the watch's guard: only what the watch itself threw is a watch that broke off.
    await finishWikiUpdate(run, observed)
  }
  /** Watches the Wiki's output for the publish of a VS Code or Antigravity run and says what the run observed; called by {@link watchVsCodeWikiUpdate}, which records the end. It never rejects: a watch that throws is answered as a watch that broke off, in whose end the agent goes on. @param reply - The watch of VS Code's chat reply, or `undefined` in Antigravity. @example await watchForWikiPublish(run, reply) // => { cancelled: false, timedOut: true, blockingPaths: [], publish: undefined } */
  const watchForWikiPublish = async (
    run: WikiRun,
    reply: WatchedWikiChat['reply'] | undefined,
  ): Promise<ObservedWikiRunEnd> => {
    try {
      const result = await waitForWikiPublish({
        // Only a new publication counts as the publish; a manifest rewritten by anything else does not.
        startToken: run.publicationAtStart,
        readStamp: () => readWikiWatchStamp(run.outputDirectory),
        readToken: () => readWikiPublicationIdentity(run.outputDirectory),
        readPublished: () =>
          inspectPublishedWiki(run.projectRoot, run.outputDirectory),
        unreadableGraceMs: WIKI_UPDATE_UNREADABLE_MANIFEST_GRACE_MS,
        findBlockingFiles: () => probeWikiCandidates(run),
        // A chat whose reply ended has said its last word: the look after it decides, and no silence is waited for. Antigravity has no reply handle.
        replyEnded: reply?.ended,
        signal: run.controller.signal,
        silenceMs: run.timeoutMs,
        readLastWriteMs: (nowMs) =>
          lastWikiRunWriteMs(run.projectRoot, run.outputDirectory, nowMs),
        pollMs: WIKI_UPDATE_WATCH_POLL_MS,
      })
      return {
        cancelled: result.outcome === 'cancelled',
        timedOut: result.outcome === 'timed-out',
        wasSilent: result.outcome === 'timed-out' && result.wasSilent,
        blockingPaths: result.outcome === 'blocked' ? result.paths : [],
        publish: result.outcome === 'published' ? result : undefined,
        ...(reply
          ? failureOfWikiChatReplyEnd(result.outcome, reply.end(), run.kind)
          : {}),
      }
    } catch (error) {
      // The watch broke off, not the chat: the end says so, and the next press is held back as after a stopped watch, so no second chat starts beside the first.
      return {
        failure: describeBrokenWikiWatch(
          thrownMessage(error),
          run.kind,
          wikiDraftChatOf(run.host),
        ),
        isFailureCodebookSentence: true,
        mayBeReplacedLater: true,
      }
    }
  }
  /** The title of the progress notification a Cursor run shows, by its kind (Cycle 0055, D3, D5). */
  const CURSOR_RUN_PROGRESS_TITLES: Record<WikiRunKind, string> = {
    update: 'Updating LLM Wiki with Cursor Agent',
    generate: 'Generating the LLM Wiki in cursor-agent…',
  }
  /** What a Cursor run says when the opened repository changed while its agent worked, by the run's kind (Cycle 0055, D5). */
  const REPOSITORY_CHANGED_SENTENCES: Record<WikiRunKind, string> = {
    update:
      'The opened repository changed during the Wiki update. Reopen its Wiki to see the result.',
    generate:
      'The opened repository changed during the LLM Wiki generation. Open that repository again, then run Codebook: Open LLM Wiki in Browser to see the result.',
  }
  /** Runs the Cursor Agent CLI for one generation or update and records the run's result for the reader; settles when the agent process has closed. @example await runCursorWikiAgent(run, '/codebook Update LLM Wiki …') */
  const runCursorWikiAgent = async (
    run: WikiRun,
    query: string,
  ): Promise<void> => {
    let agentError: unknown
    let didAgentFail = false
    // The CLI reports nothing until it exits, so the staged candidate is looked for beside it.
    let lookedAtStamp: string | undefined
    const stagedLook = setInterval(() => {
      void (async () => {
        const stamp = await readWikiWatchStamp(run.outputDirectory)
        // Candidates are parsed again only when something was written since the last look.
        if (stamp === lookedAtStamp) return
        lookedAtStamp = stamp
        await probeWikiCandidates(run)
      })().catch(() => undefined)
    }, WIKI_UPDATE_WATCH_POLL_MS)
    stagedLook.unref()
    try {
      await withCancellableProgress(
        CURSOR_RUN_PROGRESS_TITLES[run.kind],
        run,
        async () => {
          await runCursorWikiUpdate(
            run.projectRoot,
            query,
            run.controller.signal,
            run.timeoutMs,
            run.kind,
            (nowMs) =>
              lastWikiRunWriteMs(run.projectRoot, run.outputDirectory, nowMs),
          )
          // A successful CLI exit alone does not prove that the correct project's site is readable.
          if ((await realpath(requireWorkspace())) !== run.projectRoot)
            throw new Error(REPOSITORY_CHANGED_SENTENCES[run.kind])
        },
      )
    } catch (error) {
      agentError = error
      didAgentFail = true
      // The exit code or signal goes into the run's Output record as data, never the sentence around it.
      run.agentExit = agentExitOf(error)
    } finally {
      clearInterval(stagedLook)
    }
    await finishWikiUpdate(run, {
      cancelled: run.controller.signal.aborted,
      timedOut: agentError instanceof WikiUpdateTimeoutError,
      wasSilent:
        agentError instanceof WikiUpdateTimeoutError && agentError.wasSilent,
      // A refused candidate is the learner's file in the way, not a failed agent.
      blockingPaths: await probeWikiCandidates(run).catch(() => []),
      failure: didAgentFail ? thrownMessage(agentError) : undefined,
    })
  }
  /** What the learner settled for a start: the chat, decided once ({@link chooseWikiRunHost}), and for the browser's link the checkout and folder they confirmed. It travels with every retry of that start, so no later step reads the chat again. */
  type ConfirmedWikiStart = {
    host: WikiUpdateHost
    projectRoot?: string
    outputDirectory?: string
  }
  /** What the start checks of an update hand to the run they let begin. */
  type WikiUpdateStart = Pick<
    WikiRun,
    'tokenAtStart' | 'publicationAtStart' | 'uncoveredAtStart' | 'startedAtMs'
  > & {
    /** Whether the opened folder is inside a Git repository; the request names only the conditions that can hold in it. */
    hasGitRepository: boolean
    /** The start's claimed marker, with the reservation its claim took over, which a refused start writes back as it was. */
    claim: ClaimedWikiRunMarker
  }
  /**
   * Records a refused start of a Wiki update in a sentence Codebook wrote and tells the learner; called by {@link lookAtWikiStart} and {@link checkWikiUpdateStart} for each refusal they word themselves.
   * @param host - Editor host that was asked.
   * @param wikiOutput - Resolved Wiki folder and its label.
   * @param reason - The sentence of the refusal.
   * @param workInProgress - Given when the refusal names somebody who is still updating this Wiki (another window's run, or an earlier chat the start waits for): the site may then be replaced after the refusal, which the recorded state says, and `onUpdateAnyway` in it offers the override.
   * @returns `undefined`, the start checks' answer for a start that does not go ahead.
   * @example
   * return refuseWikiStart('vscode', wikiOutput, 'This Wiki was published again while Codebook checked it. Press Update LLM Wiki again.')
   */
  const refuseWikiStart = (
    host: WikiUpdateHost,
    wikiOutput: WikiUpdateOutput,
    reason: string,
    workInProgress?: { onUpdateAnyway?: () => void },
  ): undefined => {
    wikiUpdateRun.refuseStart(host, wikiOutput, {
      kind: 'failed',
      reason,
      isCodebookSentence: true,
      ...(workInProgress ? { mayBeReplacedLater: true } : {}),
    })
    showWikiUpdateNotice(workInProgress?.onUpdateAnyway)
    return undefined
  }
  /**
   * Starts the update again when the learner presses "Update anyway", with only the leftovers the refusals named ignored; called by the button of a refusal {@link lookAtWikiStart} words for an earlier chat's leftover, and by the "Update it instead?" offer of a generation.
   * @param leftovers - The leftovers of the earlier presses and of this refusal ({@link updateDeepWiki}).
   * @param refusedAttempt - The start whose refusal or offer showed the button, which may still be unwinding at the press; another start or run of this window at the press meets the update as any press does ({@link runWikiAttempt}), never queued behind it (/ship review pass 3, Cycle 0055 pt1).
   * @param confirmed - What the refused or offering start had settled; its chat gets the request, or the start is refused when that chat can no longer take it.
   * @returns Nothing; a start that throws is told in a notice.
   * @example
   * startWikiUpdateAnyway([{ kind: 'last-run', endedAtMs: 1_790_000_000_000 }], refusedAttempt, { host: 'claude' })
   */
  const startWikiUpdateAnyway = (
    leftovers: WikiLeftover[],
    refusedAttempt: Promise<void> | undefined,
    confirmed: ConfirmedWikiStart,
  ): void => {
    // The refused attempt may still be unwinding when the button is pressed; the override is a start of its own, after it.
    Promise.resolve(attemptToAwaitBeforeOverride(refusedAttempt))
      .catch(() => undefined)
      .then(() => updateDeepWiki(leftovers, true, confirmed))
      .catch((error: unknown) => {
        void showNotice(
          'error',
          `Codebook could not start the Wiki update: ${thrownMessage(error)}`,
        )
      })
  }
  /** What the Wiki looked like to the first checks of a start that may go on: its publish token and publication, and its manifest's identity and freshness (undefined while the manifest cannot be inspected). */
  type WikiToUpdate = Pick<WikiUpdateStart, 'publicationAtStart'> & {
    tokenAtStart: string
    before: WikiUpdateEndFacts['published']
  }
  /**
   * Makes the checks of a start that need nothing but the Wiki folder: what makes the publisher refuse, no Wiki at all, a manifest of another checkout, a Wiki that is already current; called by {@link lookAtWikiStart} first.
   * @param projectRoot - Canonical opened project.
   * @param wikiOutput - Resolved Wiki folder and its label.
   * @param host - Editor host that was asked.
   * @returns What the Wiki looked like, when the start may go on; `undefined` after the refusal or "already current" was recorded and the learner told.
   * @throws What a check threw (a manifest of another checkout, a file system error).
   * @example
   * await inspectWikiToUpdate('/repo', wikiOutput, 'vscode') // => { tokenAtStart: 'a1b2…', publicationAtStart: 'a1b2…+0f9e…', before: { identity, revision, index, freshness } }
   */
  const inspectWikiToUpdate = async (
    projectRoot: string,
    wikiOutput: WikiUpdateOutput,
    host: WikiUpdateHost,
  ): Promise<WikiToUpdate | undefined> => {
    const { outputDirectory } = wikiOutput
    // The publisher refuses each of these before it stages anything, so no agent could succeed: say why at once. It runs first: a journal without a folder is an unfinished publish, not a missing Wiki.
    const startBlock = await findWikiUpdateStartBlock(
      outputDirectory,
      projectRoot,
    )
    if (startBlock) {
      wikiUpdateRun.refuseStart(host, wikiOutput, {
        kind: 'conflict',
        ...startBlock,
      })
      showWikiUpdateNotice()
      return undefined
    }
    const tokenAtStart = await readWikiPublishToken(outputDirectory)
    // Without a manifest there is nothing to update; the learner needs the generate step, not a file-system error.
    if (tokenAtStart === undefined) {
      const noWiki = describeMissingWiki(wikiOutput.outputLabel)
      // The page records the refusal like any other; there is no site to keep, so neither says one was kept.
      wikiUpdateRun.refuseStart(host, wikiOutput, {
        kind: 'failed',
        reason: noWiki,
        isCodebookSentence: true,
        site: 'missing',
      })
      writeWikiRunRecord({ runKind: 'update' })
      // The notice offers the generation itself instead of a chat request to retype (Cycle 0055, proposed change 3), unless another window generates it now.
      await showMissingWikiNotice(wikiOutput)
      return undefined
    }
    const publicationAtStart =
      await readWikiPublicationIdentity(outputDirectory)
    // A manifest of another checkout throws here; the caller records the failed start.
    await assertWikiOwner(projectRoot, outputDirectory)
    const before = await inspectPublishedWiki(projectRoot, outputDirectory)
    if (before?.freshness.status === 'current') {
      const { freshness, ...published } = before
      wikiUpdateRun.alreadyCurrent(
        wikiOutput,
        published,
        // In a folder without Git "current" covers the indexed sources only, and the learner is told.
        Boolean(freshness.addedFilesUnchecked),
      )
      showWikiUpdateNotice()
      return undefined
    }
    return { tokenAtStart, publicationAtStart, before }
  }
  /**
   * Claims the Wiki's marker for a start of this window, and claims it once more after this window's own marker change that held the claim at that moment; called by {@link lookAtWikiStart} last.
   * Why: the end of this window's previous run removes its marker, or turns it into a stopped watch's reservation, under the claim on the marker ({@link settleWikiRunMarker}). A start of this window that claims in that moment (Update anyway chosen right after the run ended, or the change slowed by the disk) meets the marker in change, which is no other window's, and would refuse itself with "Another editor window is starting or ending an update of this Wiki" (Cycle 0052 task 27).
   * @param outputDirectory - The Wiki output the start claims.
   * @param marker - This window's marker for the run ({@link claimWikiUpdateMarker}).
   * @returns What the claim answered; after this window's own change ran meanwhile, what the second claim answered. A marker in change that no change of this window explains stays the first answer.
   * @throws What {@link claimWikiUpdateMarker} throws.
   * @example
   * await claimWikiMarkerForStart('/repo/.codebook/wiki', { pid: process.pid, windowId, host: 'vscode', startedAtMs: Date.now() }) // => { release, reserve }
   */
  const claimWikiMarkerForStart = async (
    outputDirectory: string,
    marker: Parameters<typeof claimWikiUpdateMarker>[1],
  ): Promise<Awaited<ReturnType<typeof claimWikiUpdateMarker>>> => {
    const endedBefore = endedWikiMarkerChanges.get(outputDirectory) ?? 0
    const claim = await claimWikiUpdateMarker(outputDirectory, marker)
    if (!('heldBy' in claim) || !('isMarkerInChange' in claim.heldBy))
      return claim
    const running = wikiMarkerChanges.get(outputDirectory)?.running
    // This window's own change still holds the claim: the start waits until it has ended.
    if (running) await running
    // No change of this window ran meanwhile, so another window changes the marker.
    else if ((endedWikiMarkerChanges.get(outputDirectory) ?? 0) === endedBefore)
      return claim
    return claimWikiUpdateMarker(outputDirectory, marker)
  }
  /**
   * Looks for another run in the way of a new one of this window, generation or update alike: another window's marker that is being written or runs, which nothing overrides, and then the first leftover of an earlier chat that no press of the override passed ({@link findUnacknowledgedWikiLeftover}: another window's stopped watch, a recent candidate, this window's own stopped watch); called by {@link lookAtWikiStart} and by the generation's start ({@link startWikiGenerate}).
   * Why: each window holds its own run state; the marker is the trace of another window's run before its agent has staged anything, and a chat Codebook stopped watching may still publish.
   * @param outputDirectory - The Wiki output a run would claim.
   * @param acknowledgedLeftovers - The leftovers the override passed so far; empty for an ordinary press.
   * @param runKind - The kind of the start: each refusal names its override (`Update anyway` or `Generate anyway`), and a generation's start words a holder that names no run yet as a run.
   * @param startAnyway - Starts the run again with the leftovers given passed; the override of a leftover's refusal calls it with this refusal's leftovers added and the start that was refused.
   * @returns The refusal's sentence, with the override for a leftover; `undefined` when nothing is in the way.
   * @example
   * await findWikiRunInTheWay('/repo/.codebook/wiki', [], 'update', startWikiUpdateAnyway) // => { reason: 'The VS Code chat this window asked at … may still be updating this Wiki; …', override }
   */
  const findWikiRunInTheWay = async (
    outputDirectory: string,
    acknowledgedLeftovers: readonly WikiLeftover[],
    runKind: WikiRunKind,
    startAnyway: (
      leftovers: WikiLeftover[],
      refusedAttempt?: Promise<void>,
    ) => void,
  ): Promise<WikiRunInTheWay | undefined> => {
    // The start this look belongs to, which its override waits for, and only for it.
    const refusedAttempt = wikiStart?.attempt
    const markerLook = await readLiveWikiUpdateMarker(
      outputDirectory,
      wikiWindowId,
    )
    // A marker another window is writing at this moment is the beginning of its run; a marker file that cannot be read may be a running window's marker, and its refusal names the file once it stayed unreadable past a write's time or is dated ahead of the clock.
    if (markerLook.kind === 'being-written')
      return { reason: describeOtherWikiWindow(markerLook.heldBy, runKind) }
    const otherWindow =
      markerLook.kind === 'live' ? markerLook.heldBy : undefined
    // A run that is active in another window refuses the start, and nothing overrides it.
    if (otherWindow && otherWindow.watchEndedAtMs === undefined)
      return { reason: describeOtherWikiWindow(otherWindow, runKind) }
    // The first leftover of an earlier chat in the way that no press of the override passed; a refusal names one chat's leftovers, and its override passes only those.
    const unacknowledged = await findUnacknowledgedWikiLeftover(
      outputDirectory,
      {
        nowMs: Date.now(),
        watchTimeoutMs: WIKI_RUN_SILENCE_LIMIT_MS,
        otherWindow,
        // The record of another output says nothing about this one's candidates.
        lastRun: lastWikiRuns.get(outputDirectory),
        acknowledged: acknowledgedLeftovers,
        listCandidates: listWikiCandidates,
        runKind,
      },
    )
    if (!unacknowledged) return undefined
    return {
      reason: unacknowledged.reason,
      override: (): void =>
        startAnyway(
          [...acknowledgedLeftovers, ...unacknowledged.named],
          refusedAttempt,
        ),
    }
  }
  /**
   * Claims the Wiki's marker for a run of this window ({@link claimWikiMarkerForStart}), with the run's kind in it, and makes the marker this run's own: this window's reservation of that output stops counting down, and a change of an earlier run's marker that waits for its next attempt is dropped; called by {@link lookAtWikiStart} and by the generation's start.
   * @param outputDirectory - The Wiki output the run claims.
   * @param host - The editor host that runs it.
   * @param runKind - The run's kind; a generation's marker records it, so every window names it as one.
   * @param startedAtMs - When the run starts.
   * @returns The claim's release and reservation, with `takenOver` when the claim took a stopped watch's reservation over (so a start that is then refused writes it back as it was, {@link leaveWikiMarkerOfRefusedStart}); or the marker of another window that holds it.
   * @throws What {@link claimWikiUpdateMarker} throws.
   * @example await claimWikiRunMarker('/repo/.codebook/wiki', 'vscode', 'generate', Date.now()) // => { release, reserve, takenOver }
   */
  const claimWikiRunMarker = async (
    outputDirectory: string,
    host: WikiUpdateHost,
    runKind: WikiRunKind,
    startedAtMs: number,
  ): Promise<
    | Extract<
        Awaited<ReturnType<typeof claimWikiMarkerForStart>>,
        { heldBy: unknown }
      >
    | ClaimedWikiRunMarker
  > => {
    const claim = await claimWikiMarkerForStart(outputDirectory, {
      pid: process.pid,
      windowId: wikiWindowId,
      ...wikiMarkerHostFields(host),
      startedAtMs,
      // An update's marker stays as earlier versions wrote it.
      ...(runKind === 'generate' ? { runKind } : {}),
    })
    if ('heldBy' in claim) return claim
    // This window's own reservation of this output, if it left one, is now this run's marker; its timer must not remove it. A reservation of another output shares no marker with this run and keeps its timer.
    const ownReservation = wikiReservations.get(outputDirectory)
    clearTimeout(ownReservation?.timer)
    wikiReservations.delete(outputDirectory)
    // A change of an earlier run's marker that waits for its next attempt has nothing left to change: this run holds the marker now.
    cancelWikiMarkerChange(outputDirectory)
    // What the claim removed under its own claim on the marker (another window's reservation, with its exact text), or else this window's own reservation, which reads as nobody's run to its own look. A reservation this window wrote back for another window is never restored from this window's memory: its owner may have removed it since, and only a claim that read it on the disk takes it over again.
    const takenOver: TakenOverWikiReservation | undefined =
      claim.replacedReservation ??
      (ownReservation && !ownReservation.isWrittenBack
        ? {
            watchEndedAtMs: ownReservation.watchEndedAtMs,
            runKind: ownReservation.runKind,
            host: ownReservation.host,
          }
        : undefined)
    return { ...claim, takenOver }
  }
  /**
   * Leaves the marker of a start that was refused after its claim: it is removed, or, when the claim took a stopped watch's reservation over, written back as that marker was (its owner, its chat, the watch's end and its run's kind) and registered as this window's reservation again ({@link registerWikiReservation}); the change is retried like every change of the marker ({@link changeWikiMarker}).
   * @param outputDirectory - The Wiki output the start claimed.
   * @param claim - The start's claimed marker.
   * @example await leaveWikiMarkerOfRefusedStart('/repo/.codebook/wiki', start.claim)
   */
  const leaveWikiMarkerOfRefusedStart = async (
    outputDirectory: string,
    claim: ClaimedWikiRunMarker,
  ): Promise<void> => {
    const { takenOver } = claim
    if (takenOver === undefined) {
      await changeWikiMarker(outputDirectory, claim.release)
      return
    }
    // The reservation keeps its end, its run's kind, its chat and its owner, so its bound is the one it had.
    await changeWikiMarker(outputDirectory, () =>
      claim.reserve(takenOver.watchEndedAtMs, takenOver),
    )
    // Written back or still waiting for a retry, it is this window's reservation again: its bound removes it and a second start finds it.
    registerWikiReservation(outputDirectory, {
      release: claim.release,
      watchEndedAtMs: takenOver.watchEndedAtMs,
      runKind: takenOver.runKind,
      host: takenOver.host,
      // Another window's marker was read from the disk under the claim; this window's own reservation names none.
      isWrittenBack: takenOver.replacedMarker !== undefined,
    })
  }
  /**
   * Makes the checks of a start once, for one generation of the Wiki: those of the Wiki folder ({@link inspectWikiToUpdate}), another window's marker, an earlier chat's leftover ({@link findUnacknowledgedWikiLeftover}), and last the claim of the marker; called by {@link checkWikiUpdateStart}, a second time when a publish landed while the first look ran.
   * @param projectRoot - Canonical opened project.
   * @param wikiOutput - Resolved Wiki folder and its label.
   * @param confirmed - What the learner settled for this start, its chat included; "Update anyway" carries it on.
   * @param acknowledgedLeftovers - The leftovers "Update anyway" passed so far ({@link checkWikiUpdateStart}).
   * @returns
   * - The start may go ahead: what the run begins with; the Wiki's marker is claimed for it
   * - The start was refused or nothing needs updating: `undefined`, after the state was recorded and the learner told
   * - A publish landed while the checks ran: `published-meanwhile`, with nothing recorded and no marker claimed
   * @throws What a check threw (a manifest of another checkout, a file system error).
   * @example
   * await lookAtWikiStart('/repo', wikiOutput, { host: 'vscode' }, []) // => 'published-meanwhile'
   */
  const lookAtWikiStart = async (
    projectRoot: string,
    wikiOutput: WikiUpdateOutput,
    confirmed: ConfirmedWikiStart,
    acknowledgedLeftovers: readonly WikiLeftover[],
  ): Promise<WikiUpdateStart | undefined | 'published-meanwhile'> => {
    const { outputDirectory } = wikiOutput
    const { host } = confirmed
    const wikiToUpdate = await inspectWikiToUpdate(
      projectRoot,
      wikiOutput,
      host,
    )
    // A check of the Wiki folder refused the start or found the Wiki current; it has recorded that and told the learner.
    if (!wikiToUpdate) return undefined
    const { tokenAtStart, publicationAtStart, before } = wikiToUpdate
    const inTheWay = await findWikiRunInTheWay(
      outputDirectory,
      acknowledgedLeftovers,
      'update',
      (leftovers, refusedAttempt) =>
        startWikiUpdateAnyway(leftovers, refusedAttempt, confirmed),
    )
    // Another window's run, which nothing overrides, or an earlier chat's leftover, which "Update anyway" passes.
    if (inTheWay)
      return refuseWikiStart(host, wikiOutput, inTheWay.reason, {
        onUpdateAnyway: inTheWay.override,
      })
    // A publish that landed while the checks ran made them about two generations: check the new one.
    if ((await readWikiPublishToken(outputDirectory)) !== tokenAtStart)
      return 'published-meanwhile'
    const startedAtMs = Date.now()
    const claim = await claimWikiRunMarker(
      outputDirectory,
      host,
      'update',
      startedAtMs,
    )
    // Another window began its run between the look at the marker and this write.
    if ('heldBy' in claim)
      return refuseWikiStart(
        host,
        wikiOutput,
        describeOtherWikiWindow(claim.heldBy),
        {},
      )
    return {
      tokenAtStart,
      publicationAtStart,
      uncoveredAtStart: before?.freshness.addedPaths ?? [],
      hasGitRepository: !before?.freshness.addedFilesUnchecked,
      claim,
      startedAtMs,
    }
  }
  /**
   * Makes every check of an update's start in one order and records the refusal when one fails, so no agent is asked for a run that cannot succeed.
   *
   * The order: what makes the publisher refuse (a link or a file on the Wiki folder's path inside the project, a Wiki folder that is itself a link or a file, an unfinished publish, a link or special file, a manifest that cannot be read or was edited, an edited or missing page); no Wiki at all; a manifest of another checkout; a Wiki that is already current; another window's running update, which nothing overrides; an earlier chat's leftover, which "Update anyway" overrides only for the leftovers its refusals named (a refusal names one chat's leftovers: another window's stopped watch, a candidate, or this window's own stopped watch together with the candidate that watch saw; the leftovers of two chats at once are named in two refusals, one after the other), and which no longer counts once that chat's own publish came after its watch's end ({@link hasWikiPublishEndedWait}); and last the marker that reserves the Wiki for this run. When a publish lands while the checks run, they are made once more, so the token, the manifest and the freshness come from one generation.
   *
   * @param projectRoot - Canonical opened project.
   * @param wikiOutput - Resolved Wiki folder and its label.
   * @param confirmed - What the learner settled for this start, its chat included.
   * @param acknowledgedLeftovers - The leftovers named by the refusals on which the learner chose "Update anyway", one press after the other: each press adds what its refusal named (one chat's leftovers); empty for an ordinary press. Only a leftover equal to one of them ({@link isAcknowledgedWikiLeftover}) lets the start go on; every other leftover, there already or appeared since, refuses it with a notice of its own, and another window's running update refuses it whatever was pressed.
   * @returns
   * - The start may go ahead: what the run begins with; the Wiki's marker is claimed for it
   * - The start was refused or nothing needs updating: undefined, after the state was recorded and the learner told
   * @throws What a check threw (a manifest of another checkout, a file system error); the caller records it as a failed start.
   * @example
   * const start = await checkWikiUpdateStart('/repo', { outputDirectory: '/repo/.codebook/wiki', outputLabel: '.codebook/wiki' }, { host: 'vscode' }, [])
   */
  const checkWikiUpdateStart = async (
    projectRoot: string,
    wikiOutput: WikiUpdateOutput,
    confirmed: ConfirmedWikiStart,
    acknowledgedLeftovers: readonly WikiLeftover[],
  ): Promise<WikiUpdateStart | undefined> => {
    for (const isLastAttempt of [false, true]) {
      const look = await lookAtWikiStart(
        projectRoot,
        wikiOutput,
        confirmed,
        acknowledgedLeftovers,
      )
      // A start that may go ahead, or one that was refused or found nothing to update, ends the checks; only a publish that landed meanwhile asks for another look.
      if (look !== 'published-meanwhile') return look
      // A second publish while the checks ran leaves no generation to check.
      if (isLastAttempt)
        return refuseWikiStart(
          confirmed.host,
          wikiOutput,
          'This Wiki was published again while Codebook checked it. Press Update LLM Wiki again.',
        )
    }
    return undefined
  }
  /** Finishes a watched panel hand-over (Antigravity Agent panel or Devin Local) when it failed, cancelled, or hit window shutdown; returns `true` only when the publish watch should begin. */
  const finishWatchedPanelHandOver = async (
    run: WikiRun,
    handOver:
      | { outcome: 'working' }
      | { outcome: 'cancelled'; wasSendInvoked: boolean }
      | { outcome: 'failed'; reason: string; mayBeReplacedLater?: true },
  ): Promise<boolean> => {
    if (handOver.outcome === 'failed') {
      await finishWikiUpdate(run, {
        failure: handOver.reason,
        isFailureCodebookSentence: true,
        ...(handOver.mayBeReplacedLater
          ? { mayBeReplacedLater: true }
          : { wasRequestNeverSent: true }),
      })
      return false
    }
    if (handOver.outcome === 'cancelled') {
      await finishWikiUpdate(run, {
        cancelled: true,
        ...(handOver.wasSendInvoked ? {} : { wasRequestNeverSent: true }),
      })
      return false
    }
    // The send/prefill command already ran on the out-of-process panel: if stop or shutdown arrived simultaneously, finish as cancelled without `wasRequestNeverSent` so the bounded reservation stays on disk.
    if (isExtensionStopping || run.controller.signal.aborted) {
      await finishWikiUpdate(run, { cancelled: true })
      return false
    }
    return true
  }
  /** Hands a Wiki generate or update prompt to a chat that Codebook reaches by commands ({@link PANEL_WIKI_CHATS}) under its exclusive panel guard and finishes the run immediately when hand-over fails, cancels, or hits window shutdown; returns `true` only when the publish watch should begin. */
  const handOffPanelWikiRun = async (
    run: WikiRun,
    query: string,
    panel: PanelWikiChat,
  ): Promise<boolean> => {
    const busyReason = panel.guard.busyReason()
    if (busyReason !== undefined) {
      await finishWikiUpdate(run, {
        failure: busyReason,
        isFailureCodebookSentence: true,
        wasRequestNeverSent: true,
      })
      return false
    }
    const handOver = await panel.guard.runExclusive((runCommand) =>
      panel.handOver({
        query,
        runKind: run.kind,
        getCommands: listEditorCommands,
        runCommand,
        signal: run.controller.signal,
        commandTimeoutMs: WIKI_CHAT_SESSION_START_TIMEOUT_MS,
        validateContext: () => {
          if (workspaceFolderGeneration !== run.folderGeneration)
            throw new Error(REPOSITORY_CHANGED_SENTENCES[run.kind])
          if (
            panel.checkedSkill &&
            isSkillRemovalBlocking(panel.checkedSkill, run.removalsBefore)
          )
            throw new Error(
              `Codebook is removing the managed ${skillHostLabel(panel.checkedSkill)} skill in this window. Try again when the removal has finished.`,
            )
        },
      }),
    )
    return finishWatchedPanelHandOver(run, handOver)
  }
  /** Hands a Wiki generate or update prompt to VS Code's chat session and waits for its first sign, finishing the run immediately if the start fails or cancels; returns the active chat start only when the publish watch should begin. */
  const handOffVsCodeWikiRun = async (
    run: WikiRun,
    query: string,
  ): Promise<WikiChatStart | undefined> => {
    // VS Code's chat reads the skill folders of Claude Code and of Codex too, and may open that copy instead of this extension's.
    const managedSkillDocumentPaths =
      (await waitWithin(
        Promise.all(
          (['claude', 'codex'] as const).map((skillHost) =>
            verifiedManagedSkillWikiDocumentPaths(
              skillHost,
              context.globalStorageUri.fsPath,
              undefined,
              skillDeploymentOptions(),
            ).catch(() => []),
          ),
        ).then((paths) => paths.flat()),
        {
          timeoutMs: WIKI_CHAT_SESSION_START_TIMEOUT_MS,
          signal: run.controller.signal,
          sleep: sleepUntilAborted,
        },
      )) ?? []
    if (isExtensionStopping || run.controller.signal.aborted) {
      await finishWikiUpdate(run, {
        cancelled: true,
        wasRequestNeverSent: true,
      })
      return undefined
    }
    // The request gets a chat session of its own; only what the update's own steps name counts as a sign that the chat works on it, and a request without a sign within the bound is left in the chat, whose commands cannot name it.
    const chatStart = await startWikiChatUpdate({
      query,
      // A command without an argument is run without one: the editor reads an argument that is `undefined` as a given one.
      runCommand: (command, ...argument) =>
        vscode.commands.executeCommand(command, ...argument),
      watchSigns: (reportSign) =>
        watchWikiUpdateSigns(
          {
            onDidOpenTextDocument: vscode.workspace.onDidOpenTextDocument,
            onDidStartTerminalShellExecution:
              vscode.window.onDidStartTerminalShellExecution,
          },
          {
            outputDirectory: run.outputDirectory,
            skillDirectory: join(context.extensionPath, 'skills', 'codebook'),
            managedSkillDocumentPaths,
          },
          reportSign,
        ),
      readOutputStamp: () => readWikiWatchStamp(run.outputDirectory),
      signal: run.controller.signal,
      bounds: {
        sessionStartMs: WIKI_CHAT_SESSION_START_TIMEOUT_MS,
        answerMs: WIKI_CHAT_OPEN_TIMEOUT_MS,
        outputPollMs: WIKI_UPDATE_WATCH_POLL_MS,
      },
    })
    // Only a chat that works on the request is watched; a window that began to close meanwhile starts no watch that its shutdown no longer finds.
    const startEnd = endOfWikiChatStart(
      chatStart,
      WIKI_CHAT_OPEN_TIMEOUT_MS,
      isExtensionStopping || run.controller.signal.aborted,
      run.kind,
    )
    if (startEnd) {
      await finishWikiUpdate(run, startEnd)
      return undefined
    }
    return chatStart
  }
  /**
   * Begins a run whose start checks passed and whose marker is claimed, generation or update alike, and hands its request to the editor agent: VS Code's chat in a session of its own, Antigravity's Agent panel in a new conversation, Devin Local in a new session, or the Cursor agent CLI; called by {@link updateDeepWiki} and {@link generateDeepWiki}.
   * Every step from the run's begin to the hand-over is guarded: one that throws ends the run as failed with what was thrown, so this window does not stay "already running" with its marker in place.
   * @param run - The run, with its kind, its bound and its claimed marker.
   * @param buildQuery - Writes the run's request once the run has begun.
   * @returns Once the Cursor agent closed, or once the VS Code chat's, Antigravity panel's or Devin Local's opening ended (the watch outlives this call).
   * @throws What was thrown before the run began; a run that began records its failure instead.
   * @example await launchWikiRun(run, () => buildWikiGeneratePrompt({ … }))
   */
  const launchWikiRun = async (
    run: WikiRun,
    buildQuery: () => string,
  ): Promise<void> => {
    /** Makes the run reachable for the closing window, and for a press that copies its request again, until its watch or agent has stopped. */
    const track = (
      settled: Promise<void>,
      copyRequest?: NonNullable<typeof activeWikiRun>['copyRequest'],
    ): Promise<void> => {
      const tracked = { controller: run.controller, settled, copyRequest }
      activeWikiRun = tracked
      return settled.finally(() => {
        if (activeWikiRun === tracked) activeWikiRun = undefined
      })
    }
    // Ends the opening of a VS Code, Antigravity or Devin start: the closing window no longer finds it and stops waiting for it. Nothing to end before the opening began, and for Cursor.
    let endOpening = (): void => {}
    const panelTarget = panelWikiChatOf(run.host)
    // Every step from the run's begin to the hand-over is guarded: one that throws ends the run as failed with what was thrown, so this window does not stay "already updating" with its marker in place.
    try {
      wikiUpdateRun.begin(
        run.host,
        { outputDirectory: run.outputDirectory, outputLabel: run.outputLabel },
        run.timeoutMs,
        // Only VS Code's chat asks for per-step approvals outside the project; Cursor, Antigravity and Devin Desktop do not.
        run.host === 'vscode' && run.isOutputOutsideProject,
        run.kind,
        // A chat that only gets a draft stays in "preparing" wording until the draft is placed, so the learner is never told to press Enter while an older draft could still be focused.
        wikiDraftChatOf(run.host) !== undefined,
      )
      const query = buildQuery()
      if (isCursorHost) {
        await track(runCursorWikiAgent(run, query))
        return
      }
      // Until the chat or panel hand-over finishes, the closing window finds this run, aborts it and waits until its end was recorded and its marker settled.
      let reportOpeningEnded = (): void => {}
      const opening = {
        controller: run.controller,
        settled: new Promise<void>((resolveSettled) => {
          reportOpeningEnded = resolveSettled
        }),
        // Until the watch starts, the status bar shows no watch of this run; a second start says so.
        awaitsChat: true as const,
      }
      activeWikiRun = opening
      endOpening = (): void => {
        if (activeWikiRun === opening) activeWikiRun = undefined
        reportOpeningEnded()
      }
      if (panelTarget) {
        if (!(await handOffPanelWikiRun(run, query, panelTarget))) return
        endOpening()
        const { copyRequestAgain } = panelTarget
        if (copyRequestAgain) wikiUpdateRun.markRequestCopied()
        else wikiUpdateRun.markRequestPlaced()
        void track(
          watchVsCodeWikiUpdate(run),
          copyRequestAgain &&
            (() =>
              copyRequestAgain({
                query,
                runKind: run.kind,
                // The same look as right before the first hand-over.
                isSkillRemoved:
                  panelTarget.checkedSkill !== undefined &&
                  isSkillRemovalBlocking(
                    panelTarget.checkedSkill,
                    run.removalsBefore,
                  ),
              })),
        )
        return
      }
      const chatStart = await handOffVsCodeWikiRun(run, query)
      if (!chatStart) return
      // The opening has ended; the watch takes the run over. A chat that works says nothing more until its reply ends, so the extension watches for the publish itself and for that end; the watch outlives this call.
      endOpening()
      void track(watchVsCodeWikiUpdate(run, chatStart))
    } catch (error) {
      // A run whose end was recorded has nothing left to end; what was thrown is the caller's.
      if (!wikiUpdateRun.isRunning()) throw error
      await finishWikiUpdate(run, {
        failure: thrownMessage(error),
        // Any uncaught throw before panel hand-over finished (e.g. buildQuery) placed or sent nothing in Antigravity or Devin Local.
        ...(panelTarget ? { wasRequestNeverSent: true } : {}),
      })
    } finally {
      // Only now does the run count as settled: a closing window waits until the end was recorded and the marker released, also the failed end of a step that threw.
      endOpening()
    }
  }
  /**
   * Runs one start of a Wiki run, generation or update, unless one is under way in this window, coalescing repeated presses; called by {@link updateDeepWiki} and {@link generateDeepWiki}.
   * @param kind - The kind of this start, which a press that joins it is told ({@link describeJoinedWikiStart}).
   * @param startRun - The run's start: its checks and, when they pass, its launch ({@link launchWikiRun}).
   * @param isChoiceCarried - Whether this press carries the learner's choice ("Update anyway", "Generate anyway", the offer's "Update"), which a start it joins does not apply; the joined press is told so ({@link describeJoinedWikiStart}).
   * @returns The start under way when a press arrives during one (in Cursor the first call lasts the whole run); otherwise once this start settled.
   * @throws What the start threw.
   * @example await runWikiAttempt('update', async () => { … })
   */
  const runWikiAttempt = async (
    kind: WikiRunKind,
    startRun: () => Promise<void>,
    isChoiceCarried = false,
  ): Promise<void> => {
    if (wikiStart) {
      // In Cursor the first call lasts the whole run, so a second command arrives here and must be told, as one from the browser link is.
      if (wikiUpdateRun.isRunning()) showWikiUpdateRunning()
      else {
        // A start that has not begun its run yet: the press joins it, and says so once per kind of sentence for this attempt; a press with a choice is told its choice was not applied.
        const joinedNotice = isChoiceCarried ? 'choice' : 'plain'
        if (!wikiStart.shownJoinedNotices.has(joinedNotice)) {
          wikiStart.shownJoinedNotices.add(joinedNotice)
          void showNotice(
            'information',
            describeJoinedWikiStart(wikiStart.kind, isChoiceCarried),
          )
        }
      }
      return wikiStart.attempt
    }
    const attempt = (async () => {
      // A run that outlives this call (the VS Code watch) still blocks a second start from any entry.
      if (wikiUpdateRun.isRunning()) {
        await answerPressDuringWikiRun()
        return
      }
      await startRun()
    })()
    const ownStart = {
      attempt,
      kind,
      shownJoinedNotices: new Set<'plain' | 'choice'>(),
    }
    wikiStart = ownStart
    try {
      await attempt
    } finally {
      if (wikiStart === ownStart) wikiStart = undefined
    }
  }
  /**
   * Builds the run a start that passed its checks begins with: its kind, folder, host, the start's facts and claimed marker, how long it may write nothing and a fresh abort; called by {@link updateDeepWiki} and {@link generateDeepWiki}.
   * @example newWikiRun('generate', '/repo', { outputDirectory: '/repo/.codebook/wiki', outputLabel: '.codebook/wiki' }, 'cursor', start) // => { kind: 'generate', timeoutMs: 1_200_000, … }
   */
  const newWikiRun = (
    kind: WikiRunKind,
    projectRoot: string,
    wikiOutput: WikiUpdateOutput,
    host: WikiUpdateHost,
    start: Pick<
      WikiRun,
      'tokenAtStart' | 'publicationAtStart' | 'uncoveredAtStart' | 'startedAtMs'
    > & { claim: ClaimedWikiRunMarker },
    startContext: Pick<WikiRun, 'folderGeneration' | 'removalsBefore'>,
  ): WikiRun => ({
    kind,
    projectRoot,
    outputDirectory: wikiOutput.outputDirectory,
    outputLabel: wikiOutput.outputLabel,
    host,
    tokenAtStart: start.tokenAtStart,
    publicationAtStart: start.publicationAtStart,
    uncoveredAtStart: start.uncoveredAtStart,
    // The label is the absolute path exactly when the folder is not inside the project.
    isOutputOutsideProject:
      wikiOutput.outputLabel === wikiOutput.outputDirectory,
    releaseMarker: start.claim.release,
    reserveMarker: start.claim.reserve,
    takenOverReservation: start.claim.takenOver,
    startedAtMs: start.startedAtMs,
    seenCandidateNames: new Set(),
    timeoutMs: WIKI_RUN_SILENCE_LIMIT_MS,
    controller: new AbortController(),
    folderGeneration: startContext.folderGeneration,
    removalsBefore: startContext.removalsBefore,
  })
  /** Resolves the opened project and its Wiki folder with the label the learner reads, for a run's start. @example await wikiRunPlace() // => { projectRoot: '/repo', wikiOutput: { outputDirectory: '/repo/.codebook/wiki', outputLabel: '.codebook/wiki' } } */
  const wikiRunPlace = async (): Promise<{
    projectRoot: string
    wikiOutput: WikiUpdateOutput
  }> => {
    const { projectRoot, outputDirectory } = await wikiLocation()
    return {
      projectRoot,
      wikiOutput: {
        outputDirectory,
        outputLabel: wikiOutputLabel(projectRoot, outputDirectory),
      },
    }
  }
  /** Resolves the opened project and Wiki folder, refusing the update when a browser-confirmed checkout or destination folder no longer matches the active workspace. */
  const wikiRunPlaceFor = async (confirmed?: ConfirmedWikiStart) => {
    const place = await wikiRunPlace()
    if (
      confirmed?.projectRoot !== undefined &&
      place.projectRoot !== confirmed.projectRoot
    )
      throw new Error('The Wiki update link belongs to another checkout.')
    if (
      confirmed?.outputDirectory !== undefined &&
      place.wikiOutput.outputDirectory !== confirmed.outputDirectory
    ) {
      // Record the refusal against the confirmed output folder so the browser tab serving that Wiki receives the failure instead of idle.
      refuseWikiStart(
        confirmed.host,
        {
          outputDirectory: confirmed.outputDirectory,
          outputLabel: wikiOutputLabel(
            place.projectRoot,
            confirmed.outputDirectory,
          ),
        },
        'The Wiki output folder changed while you confirmed the update. Press Update LLM Wiki again to confirm the new destination.',
      )
      return undefined
    }
    return place
  }
  /** Names the host of the next Wiki run: the editor's own, or in VS Code the chat the learner chose ({@link createWikiChatChoice}), which may ask once. @param settled - The chat that a refused start or the modal named already; nothing is asked then. @returns `undefined` when the learner dismissed the question, so nothing starts. @example await chooseWikiRunHost() // => 'claude' */
  const chooseWikiRunHost = async (
    settled?: WikiUpdateHost,
  ): Promise<WikiUpdateHost | undefined> => {
    if (settled !== undefined) return settled
    if (wikiHost !== 'vscode') return wikiHost
    const chat = await wikiChatChoice.choose()
    return chat && WIKI_CHAT_HOSTS[chat]
  }
  /**
   * Records an update's start that threw as a failed start with its reason, for the page that waits for it and for the Output record, and throws the error on; called by {@link updateDeepWiki} and {@link prepareManagedSkillForUpdate}.
   * @param host - The chat that was asked.
   * @param wikiOutput - The Wiki folder and its label.
   * @param error - What the start threw.
   * @throws The same error.
   * @example refuseThrownWikiUpdate('vscode', wikiOutput, new Error('EACCES'))
   */
  const refuseThrownWikiUpdate = (
    host: WikiUpdateHost,
    wikiOutput: WikiUpdateOutput,
    error: unknown,
  ): never => {
    wikiUpdateRun.refuseStart(host, wikiOutput, {
      kind: 'failed',
      reason: thrownMessage(error),
    })
    writeWikiRunRecord({ runKind: 'update' })
    throw error
  }
  /** Starts a project-bound skill update from the browser or command, coalescing repeated clicks. @param acknowledgedLeftovers - Given when the learner pressed "Update anyway": the leftovers named by the refusals it was pressed on, one press after the other, which alone are ignored; every other leftover, there already or appeared since, refuses the start with a notice of its own, and another window's running update still refuses it. @param isChoiceCarried - Whether the press carries a choice (Update anyway, the offer's Update), which a start under way would not apply ({@link runWikiAttempt}). @param confirmed - What the learner settled before: the chat a refused start or the modal named and, from a browser `/update` link, the checkout root and the resolved output folder the modal showed, so a change of either since is refused. Without it the chat is chosen here. @example await updateDeepWiki() */
  const updateDeepWiki = (
    acknowledgedLeftovers: readonly WikiLeftover[] = [],
    isChoiceCarried = false,
    confirmed?: ConfirmedWikiStart,
  ): Promise<void> =>
    runWikiAttempt(
      'update',
      async () => {
        const startFolderGeneration = workspaceFolderGeneration
        const removalsBefore = skillRemovalsNow()
        const place = await wikiRunPlaceFor(confirmed)
        if (!place) return
        const { projectRoot, wikiOutput } = place
        const host = await chooseWikiRunHost(confirmed?.host)
        // The learner dismissed the question which chat takes the request.
        if (host === undefined) return
        // Fail fast before checking files or claiming a marker if the chat cannot take the request (an Antigravity or Devin Desktop build without its panel commands, a Claude Code extension that is missing or too old, a missing Codex extension).
        const unavailable = await panelWikiChatOf(host)?.refusal('update')
        if (unavailable !== undefined) {
          refuseWikiStart(host, wikiOutput, unavailable)
          return
        }
        // The page waits for this start: a check that threw reaches it as a failed start.
        const start = await checkWikiUpdateStart(
          projectRoot,
          wikiOutput,
          { ...confirmed, host },
          acknowledgedLeftovers,
        ).catch((error: unknown) =>
          refuseThrownWikiUpdate(host, wikiOutput, error),
        )
        if (!start) return
        // The update request names the managed skill's procedure, so every chat but Copilot Chat, which reads the skill from this extension, has its user-level skill readied once the start checks pass, without the runtime MCP. A closing window readies nothing.
        await prepareManagedSkillForUpdate(
          start,
          host,
          wikiOutput,
          removalsBefore,
        )
        const draftFolder = await stoppedWikiDraftFolderOf(
          projectRoot,
          wikiOutput.outputDirectory,
          start.tokenAtStart,
        )
        // The checks, the skill and the draft take time (the freshness inspection hashes every source). A window that began to close meanwhile has already looked for a run to stop, so it starts none: no watch and no unattended agent.
        if (isExtensionStopping) {
          await leaveWikiMarkerOfRefusedStart(
            wikiOutput.outputDirectory,
            start.claim,
          )
          return
        }
        const { hasGitRepository } = start
        const run = newWikiRun('update', projectRoot, wikiOutput, host, start, {
          folderGeneration: startFolderGeneration,
          removalsBefore,
        })
        await launchWikiRun(run, () =>
          buildWikiUpdatePrompt({
            outputDirectory: wikiOutput.outputDirectory,
            timeoutMs: run.timeoutMs,
            // Nothing shows the Cursor CLI's reply to the learner, so its report is not asked for.
            isReplyRead: !isCursorHost,
            hasGitRepository,
            uncoveredPaths: run.uncoveredAtStart,
            skillCommand: skillCommandOf(host),
            draftFolder,
          }),
        )
      },
      isChoiceCarried,
    )
  /**
   * Tells the learner why a generation did not start, writes its Output record, and offers the override where there is one; called for every refusal of {@link startWikiGenerate} and for a start that threw.
   * A generation's refusal is not recorded as the update's state: the reader page that shows that state exists only for a published Wiki.
   * @param host - The editor host that was asked.
   * @param wikiOutput - The Wiki folder and its label.
   * @param reason - The refusal's sentence.
   * @param override - Starts the generation with the refusal's leftovers passed (Generate anyway).
   * @param cause - The id of the block that refused the start; the Output record shows it, the sentence does not.
   * @example refuseWikiGenerate('vscode', wikiOutput, 'Another editor window is generating this Wiki …')
   */
  const refuseWikiGenerate = (
    host: WikiUpdateHost,
    wikiOutput: WikiUpdateOutput,
    reason: string,
    override?: () => void,
    cause?: string,
  ): void => {
    try {
      output?.info(
        wikiRunRecord(
          {
            state: 'failed',
            runKind: 'generate',
            host,
            finishedAt: new Date().toISOString(),
            reason,
            isCodebookSentence: true,
            site: 'kept',
            ...wikiOutput,
          },
          { runKind: 'generate', blockCause: cause },
        ),
      )
    } catch {
      // A disposed channel has nowhere to write; the notice still tells the refusal.
    }
    void showNotice(
      'error',
      `Codebook did not start the LLM Wiki generation: ${reason}`,
      ...(override ? [GENERATE_ANYWAY_ACTION] : []),
    ).then(
      (choice) => {
        if (choice === GENERATE_ANYWAY_ACTION) override?.()
      },
      () => undefined,
    )
  }
  /** Starts the generation again when the learner presses "Generate anyway", with only the leftovers the refusals named passed, after the refused attempt has settled; another start or run of this window at the press meets it as any press does, never queued behind it. A start that throws is told and recorded by {@link generateDeepWiki}. @param leftovers - The leftovers of the earlier presses and of this refusal. @param refusedAttempt - The start whose refusal showed the button. @param host - The chat that refused start had settled on, which gets the request. @example startWikiGenerateAnyway([{ kind: 'last-run', endedAtMs: 1_790_000_000_000 }], refusedAttempt, 'claude') */
  const startWikiGenerateAnyway = (
    leftovers: WikiLeftover[],
    refusedAttempt: Promise<void> | undefined,
    host: WikiUpdateHost,
  ): void => {
    Promise.resolve(attemptToAwaitBeforeOverride(refusedAttempt))
      .catch(() => undefined)
      .then(() => generateDeepWiki(leftovers, true, host))
      // The generation told and recorded its own failure.
      .catch(() => undefined)
  }
  /**
   * Tells and records a generation's start that threw (a link on the folder's path, an unwritable folder, the Cursor skill's conflict, a read that failed) as a refusal ({@link refuseWikiGenerate}); called by {@link generateDeepWiki}, so the command and Generate anyway say it in one sentence and both leave the Output record.
   * @param error - What the start threw.
   * @param host - The chat of that start.
   * @example await refuseThrownWikiGenerate(new Error('EACCES: permission denied'), 'vscode')
   */
  const refuseThrownWikiGenerate = async (
    error: unknown,
    host: WikiUpdateHost,
  ): Promise<void> => {
    const { wikiOutput } = await wikiRunPlace().catch(() => ({
      wikiOutput: { outputDirectory: '', outputLabel: '' },
    }))
    refuseWikiGenerate(host, wikiOutput, thrownMessage(error))
  }
  /**
   * Names the start an override waits for before it starts its own: the refused one while it still unwinds; none when another start or run of this window holds the attempt, so the override meets that one as any press does ({@link runWikiAttempt}) instead of waiting up to its bound and then starting out of nowhere (/ship review pass 3, Cycle 0055 pt1).
   * @param refusedAttempt - The start whose refusal or offer showed the button.
   * @returns The attempt to await first, or `undefined`.
   * @example attemptToAwaitBeforeOverride(refusedAttempt) // => refusedAttempt while it unwinds
   */
  const attemptToAwaitBeforeOverride = (
    refusedAttempt: Promise<void> | undefined,
  ): Promise<void> | undefined =>
    wikiStart?.attempt === refusedAttempt ? refusedAttempt : undefined
  /** Finds what an unfinished generation of the Wiki left, or an unfinished update of the published one its manifest's hash names ({@link readOpenWikiDraft}), with the publisher's module of this extension; asked by the view and by {@link stoppedWikiDraftOf}. @example await openWikiDraftOf('/repo', '/repo/.codebook/wiki') // => undefined */
  const openWikiDraftOf = (
    projectRoot: string,
    outputDirectory: string,
    publishedManifestSha256?: string,
  ): Promise<OpenWikiDraft | undefined> =>
    readOpenWikiDraft(
      join(context.extensionPath, 'skills', 'codebook'),
      projectRoot,
      outputDirectory,
      publishedManifestSha256,
    )
  /** Names this window's last run of a Wiki where it ended together with its agent, so nobody writes its draft any more; none after a stopped watch, whose chat may still write. Read by the rule that says which draft was left ({@link wikiDraftRestLeftMs}). @example endedWikiRunOf('/repo/.codebook/wiki') // => undefined */
  const endedWikiRunOf = (outputDirectory: string): WikiLastRun | undefined => {
    const lastRun = lastWikiRuns.get(outputDirectory)
    return lastRun?.mayAgentStillWork ? undefined : lastRun
  }
  /** Finds the draft the next run goes on with, by the view's own rule: one that a chat may still write is named neither to the learner nor to another chat, and the publisher answers about it. Asked by a generation's confirmation and by the requests. @param publishedManifestSha256 - For an update: the hash of the manifest it starts from. @example await stoppedWikiDraftOf('/repo', '/repo/.codebook/wiki') // => undefined while a chat writes it */
  const stoppedWikiDraftOf = async (
    projectRoot: string,
    outputDirectory: string,
    publishedManifestSha256?: string,
  ): Promise<OpenWikiDraft | undefined> => {
    const draft = await openWikiDraftOf(
      projectRoot,
      outputDirectory,
      publishedManifestSha256,
    )
    if (!draft) return undefined
    const restLeftMs = wikiDraftRestLeftMs(
      draft,
      endedWikiRunOf(outputDirectory),
      Date.now(),
    )
    return restLeftMs === 0 ? draft : undefined
  }
  /** Names the folder of the draft a request tells its chat to go on with ({@link stoppedWikiDraftOf}). Asked by both starts before they look for the last time whether the window closes. @param tokenAtStart - For an update: the publish token of the Wiki it starts from, which names the manifest by its hash and its inode; a draft was begun from the hash. @example await stoppedWikiDraftFolderOf('/repo', '/repo/.codebook/wiki') // => '/repo/.codebook/scratch/run-3f6c/draft' */
  const stoppedWikiDraftFolderOf = async (
    projectRoot: string,
    outputDirectory: string,
    tokenAtStart?: string,
  ): Promise<string | undefined> => {
    const draft = await stoppedWikiDraftOf(
      projectRoot,
      outputDirectory,
      tokenAtStart?.split('@')[0],
    )
    return draft?.folder
  }
  /** Asks the learner to confirm a generation with the folder, the runner and when Codebook stops waiting ({@link describeWikiGenerateConfirmation}). @returns `generate`, `change-location`, or `undefined` for a dismissal. @example await confirmWikiGenerate('/repo', wikiOutput) // => 'generate' */
  const confirmWikiGenerate = async (
    projectRoot: string,
    wikiOutput: WikiUpdateOutput,
    host: WikiUpdateHost,
  ): Promise<'generate' | 'change-location' | undefined> => {
    // Cursor's agent runs as a program, so nothing is handed to a chat there.
    let chatHandOver = panelWikiChatOf(host)?.describeHandOver('generate') ?? ''
    if (host === 'vscode')
      chatHandOver = describeWikiChatHandOver(
        await listEditorCommands(),
        'generate',
      )
    const confirmation = describeWikiGenerateConfirmation({
      host,
      projectName: basename(projectRoot),
      outputDirectory: wikiOutput.outputDirectory,
      chatHandOver,
      timeoutMs: WIKI_RUN_SILENCE_LIMIT_MS,
      draft: await stoppedWikiDraftOf(projectRoot, wikiOutput.outputDirectory),
    })
    const choice = await vscode.window.showWarningMessage(
      confirmation.title,
      { modal: true, detail: confirmation.detail },
      GENERATE_CONFIRM_ACTION,
      CHANGE_WIKI_LOCATION_ACTION,
    )
    if (choice === GENERATE_CONFIRM_ACTION) return 'generate'
    return choice === CHANGE_WIKI_LOCATION_ACTION
      ? 'change-location'
      : undefined
  }
  /** How many removals of each managed skill this window has begun; a Wiki request keeps the counts of its start. Cursor's removal is seen only while it runs. */
  type SkillRemovalCounts = Record<Exclude<SkillHost, 'cursor'>, number>
  /** Reads those counts now. @example const removalsBefore = skillRemovalsNow() // when the request begins */
  const skillRemovalsNow = (): SkillRemovalCounts => ({
    antigravity: antigravityRemovalsConfirmed,
    devin: devinRemovalsBegun,
    claude: claudeSetup.removalsBegun(),
    codex: codexSetup.removalsBegun(),
  })
  /** Says whether a managed skill removal is currently under way or began since this Wiki request started, for one managed skill host. */
  const isSkillRemovalBlocking = (
    skillHost: SkillHost,
    removalsBefore: SkillRemovalCounts,
  ): boolean => {
    if (skillHost === 'cursor') return cursorRemoving
    const isRemovalUnderWay = {
      antigravity: antigravityRemovalsInFlight > 0,
      devin: devinRemoving || devinRemovalsInFlight > 0,
      claude: claudeSetup.isRemoving(),
      codex: codexSetup.isRemoving(),
    }
    return (
      isRemovalUnderWay[skillHost] ||
      skillRemovalsNow()[skillHost] !== removalsBefore[skillHost]
    )
  }
  /** Readies the managed Cursor skill for a Wiki request; the step of {@link SKILL_STEPS} for `cursor`. */
  const readyCursorSkill = async (signal: AbortSignal): Promise<void> => {
    try {
      await verifyManagedCursorSkill(
        context.extensionPath,
        context.globalStorageUri.fsPath,
        undefined,
        skillDeploymentOptions(),
      )
    } catch (verifyError) {
      // A verify that fails after the abort must not go on to write a skill nobody waits for.
      if (signal.aborted) throw verifyError
      // A missing or outdated skill is deployed; another skill in the way refuses the start with the deployment's own sentence.
      await deployCursorSkill(
        context.extensionPath,
        context.globalStorageUri.fsPath,
        undefined,
        skillDeploymentOptions(),
      )
    }
  }
  /** The verify and deploy step of each chat's managed skill, run inside {@link prepareManagedWikiSkill}; a chat without its own step does not compile. */
  const SKILL_STEPS: Record<SkillHost, (signal: AbortSignal) => Promise<void>> =
    {
      antigravity: (signal) =>
        ensureAntigravityWikiSkill({
          extensionPath: context.extensionPath,
          storageRoot: context.globalStorageUri.fsPath,
          remoteName: vscode.env.remoteName,
          isAborted: () => signal.aborted,
          allowHomeDirectorySymlinks:
            skillDeploymentOptions().allowHomeDirectorySymlinks,
        }),
      devin: (signal) => ensureDevinWikiSkill(() => signal.aborted),
      claude: (signal) =>
        ensureClaudeWikiSkill({
          ...claudeSetupInput(),
          isAborted: () => signal.aborted,
        }),
      codex: (signal) =>
        ensureCodexWikiSkill({
          ...codexSetupInput(),
          isAborted: () => signal.aborted,
        }),
      cursor: readyCursorSkill,
    }
  /**
   * Ends the skill steps of this window's Wiki requests and page questions before a removal of the managed skill, which such a step would write again; called by the removal of every setup that places a skill.
   * @returns `true` once no step runs; `false` when the one that runs did not settle within {@link WIKI_CURSOR_TERMINATION_GRACE_MS}, and the removal then leaves everything in place.
   * @example if (!(await endWikiSkillSteps())) return
   */
  const endWikiSkillSteps = (): Promise<boolean> => {
    abortWikiSkillSteps()
    return settledWithin(
      wikiSkillStepInFlight,
      WIKI_CURSOR_TERMINATION_GRACE_MS,
    )
  }
  /** Tracks an in-flight managed skill step on {@link wikiSkillStepInFlight} so later steps serialize behind it and removal can await it within grace. */
  const runTrackedWikiSkillStep = (
    step: Promise<void>,
    signal: AbortSignal,
  ): Promise<void> => {
    const settled = step.then(
      () => undefined,
      () => undefined,
    )
    wikiSkillStepInFlight = settled
    void settled.then(() => {
      if (wikiSkillStepInFlight === settled) wikiSkillStepInFlight = undefined
    })
    return runUnderAbortSignal(() => step, signal)
  }
  /**
   * Readies the managed Cursor, Antigravity, Devin Desktop or Claude Code skill the run's request names, without starting the runtime MCP connection: an installed current skill is kept; a missing or outdated one is deployed alone, which keeps a learner's own or edited same-name skill and throws its conflict.
   * The step runs with the start's marker claimed and no agent yet, so it runs under an abort that Stop LLM Wiki Run and a bound of {@link WIKI_SKILL_STEP_TIMEOUT_MS} fire. A verify or deploy that settles after the abort is not awaited: its result is ignored, no agent starts, and a skill file it already wrote stays; a new step waits for it, so two deploys never run at once.
   * @param runKind - The kind of the start, which the stop and bound sentences name.
   * @param skillHost - Which editor's user-level skill directory is readied (`cursor`, `antigravity`, `devin` or `claude`).
   * @param removalsBefore - The removals counted when the Wiki request began ({@link skillRemovalsNow}), so a removal confirmed meanwhile blocks re-installation.
   * @throws The deployment's refusal; the stop or bound sentence ({@link describeWikiSkillStepEnd}) after an abort.
   * @example await prepareManagedWikiSkill('generate', 'devin', removalsBefore)
   */
  const prepareManagedWikiSkill = async (
    runKind: WikiRunKind,
    skillHost: SkillHost,
    removalsBefore: SkillRemovalCounts,
  ): Promise<void> => {
    const skillStep: NonNullable<typeof wikiSkillStepStop> = {
      controller: new AbortController(),
    }
    const stop = skillStep.controller
    wikiSkillStepStop = skillStep
    const bound = setTimeout(() => {
      stop.abort(WIKI_SKILL_STEP_BOUND_REASON)
    }, WIKI_SKILL_STEP_TIMEOUT_MS)
    // An earlier step that was stopped may still be writing the skill; this one starts after it (under the same stop and bound).
    const earlierStep = wikiSkillStepInFlight
    // Whether this step still waits for that earlier step: a bound that fires then says so, as no skill work of this step ever began.
    let isWaitingForEarlierStep = earlierStep !== undefined
    const step = (async (): Promise<void> => {
      await earlierStep
      isWaitingForEarlierStep = false
      // A step that was stopped or bounded while it waited writes nothing.
      stop.signal.throwIfAborted()
      // A step that begins while skill removal is under way, or after a removal was confirmed since this Wiki request started, would undo what the learner just removed.
      if (isSkillRemovalBlocking(skillHost, removalsBefore))
        throw new Error(
          describeWikiSkillStepEnd(
            WIKI_SKILL_STEP_REMOVAL_END,
            runKind,
            WIKI_SKILL_STEP_TIMEOUT_MS,
            formatClockTime(Date.now()),
            skillHost,
          ),
        )
      await SKILL_STEPS[skillHost](stop.signal)
    })()
    try {
      await runTrackedWikiSkillStep(step, stop.signal)
    } catch (error) {
      // The abort's reason says who ended the step; any other failure is the step's own.
      if (stop.signal.aborted)
        throw new Error(
          describeWikiSkillStepEnd(
            wikiSkillStepEndOf(stop.signal.reason, isWaitingForEarlierStep),
            runKind,
            WIKI_SKILL_STEP_TIMEOUT_MS,
            // The moment of the Stop, not of this handling.
            formatClockTime(skillStep.stoppedAtMs ?? Date.now()),
            skillHost,
          ),
        )
      throw error
    } finally {
      clearTimeout(bound)
      if (wikiSkillStepStop === skillStep) wikiSkillStepStop = undefined
    }
  }
  /**
   * Readies the user-level skill that a Browser Q&A question names, before the question is handed to that chat; serialized with the Generate and Update skill steps, bounded, and ended by the closed browser tab or a removal of that skill.
   * @param skillHost - The chat that gets the question.
   * @param requestSignal - Aborts when the reader page no longer waits for the question.
   * @param removalsBefore - The removals counted when the question arrived ({@link skillRemovalsNow}).
   * @throws The deployment's refusal, or a sentence that names the stop, the bound or the removal.
   * @example await prepareWikiSkillForQuestion('claude', signal, removalsBefore)
   */
  const prepareWikiSkillForQuestion = async (
    skillHost: SkillHost,
    requestSignal: AbortSignal,
    removalsBefore: SkillRemovalCounts,
  ): Promise<void> => {
    const skillName = `${skillHostLabel(skillHost)} skill`
    const stop = new AbortController()
    const onRequestAbort = (): void =>
      stop.abort(requestSignal.reason ?? WIKI_SKILL_STEP_STOPPED_REASON)
    if (requestSignal.aborted) onRequestAbort()
    else requestSignal.addEventListener('abort', onRequestAbort, { once: true })
    questionSkillStepStop = stop
    const bound = setTimeout(() => {
      stop.abort(WIKI_SKILL_STEP_BOUND_REASON)
    }, WIKI_SKILL_STEP_TIMEOUT_MS)
    const earlierStep = wikiSkillStepInFlight
    const step = (async (): Promise<void> => {
      await earlierStep
      stop.signal.throwIfAborted()
      if (isSkillRemovalBlocking(skillHost, removalsBefore))
        throw new Error(
          `Codebook is removing the managed ${skillName} in this window. Try your question again when the removal has finished.`,
        )
      await SKILL_STEPS[skillHost](stop.signal)
    })()
    try {
      await runTrackedWikiSkillStep(step, stop.signal)
    } catch (error) {
      if (requestSignal.aborted) throw error
      if (stop.signal.aborted) {
        if (stop.signal.reason === WIKI_SKILL_STEP_BOUND_REASON)
          throw new Error(
            `Codebook could not ready the ${skillName} within ${WIKI_SKILL_STEP_TIMEOUT_MS / 1_000} seconds. Try your question again, or run ${SET_UP_AI_CHAT_COMMAND}.`,
          )
        throw new Error(
          `Codebook stopped readying the ${skillName}. Try your question again.`,
        )
      }
      throw error
    } finally {
      clearTimeout(bound)
      requestSignal.removeEventListener('abort', onRequestAbort)
      if (questionSkillStepStop === stop) questionSkillStepStop = undefined
    }
  }
  /**
   * Readies the managed Cursor, Antigravity, Devin Desktop or Claude Code skill for an update whose start checks passed and whose marker is claimed ({@link prepareManagedWikiSkill}); called by {@link updateDeepWiki} right before the agent's launch.
   * Why: a press that starts no agent (no Wiki, a current Wiki, another window's run) writes no skill, and a skill in the learner's way never hides what the checks found.
   * @param start - The passed start, whose marker is released when the skill cannot be readied.
   * @param host - The chat that was asked, whose user-level skill directory is readied; nothing is done for VS Code's Copilot Chat, which reads the skill from this extension, and in a closing window.
   * @param wikiOutput - The Wiki folder and its label, which the refused start records.
   * @param removalsBefore - The removals counted when the update began ({@link skillRemovalsNow}).
   * @throws The deployment's refusal, after the marker was released and the refused start recorded.
   * @example await prepareManagedSkillForUpdate(start, 'devin', wikiOutput, removalsBefore)
   */
  const prepareManagedSkillForUpdate = async (
    start: WikiUpdateStart,
    host: WikiUpdateHost,
    wikiOutput: WikiUpdateOutput,
    removalsBefore: SkillRemovalCounts,
  ): Promise<void> => {
    if (host === 'vscode' || isExtensionStopping) return
    try {
      await prepareManagedWikiSkill('update', host, removalsBefore)
    } catch (error) {
      // A skill in the learner's way refuses the update, frees the marker the checks claimed (or writes a taken-over reservation back), and leaves the refused start's Output record.
      await leaveWikiMarkerOfRefusedStart(
        wikiOutput.outputDirectory,
        start.claim,
      )
      refuseThrownWikiUpdate(host, wikiOutput, error)
    }
  }
  /** Says whether the opened folder is inside a Git repository, by the freshness check's own Git look with no sources ({@link inspectDeepWikiFreshness}); the generate request names only the conditions that can hold in it. @example await isInGitRepository('/repo', '/repo/.codebook/wiki') // => true */
  const isInGitRepository = async (
    projectRoot: string,
    outputDirectory: string,
  ): Promise<boolean | undefined> => {
    const look = await inspectDeepWikiFreshness(
      projectRoot,
      [],
      undefined,
      [],
      { outputDirectory },
    )
    // Git that is missing or did not answer leaves the question open: the request then asks for a revision only where Git answers (/ship review, Cycle 0055 pt1).
    if (look.status === 'unknown') return undefined
    return !look.addedFilesUnchecked
  }
  /**
   * Starts a first LLM Wiki generation from Codebook's entry (Codebook: Generate LLM Wiki), coalescing repeated presses: the start's checks, the confirmation, the folder, the agent and the marker ({@link startWikiGenerate}), then the run of kind `generate` ({@link launchWikiRun}) with the generate request ({@link buildWikiGeneratePrompt}).
   * @param acknowledgedLeftovers - Given when the learner pressed "Generate anyway": the leftovers named by the refusals it was pressed on, which alone are ignored.
   * @param isChoiceCarried - Whether the press carries the learner's choice (Generate anyway), which a start under way would not apply ({@link runWikiAttempt}).
   * @param confirmedHost - The chat the refused start had settled on (Generate anyway); chosen here when omitted.
   * @throws What a start threw (a link on the folder's path, an unwritable parent folder, the Cursor skill's conflict), after it was told and recorded ({@link refuseThrownWikiGenerate}); no marker is left.
   * @example await generateDeepWiki()
   */
  const generateDeepWiki = (
    acknowledgedLeftovers: readonly WikiLeftover[] = [],
    isChoiceCarried = false,
    confirmedHost?: WikiUpdateHost,
  ): Promise<void> => {
    // The chat a start that throws is recorded with: the window's own until this start settled on one.
    let askedHost = confirmedHost ?? wikiHost
    return runWikiAttempt(
      'generate',
      async () => {
        const startFolderGeneration = workspaceFolderGeneration
        const removalsBefore = skillRemovalsNow()
        const { projectRoot, wikiOutput } = await wikiRunPlace()
        const host = await chooseWikiRunHost(confirmedHost)
        // The learner dismissed the question which chat takes the request.
        if (host === undefined) return
        askedHost = host
        // Refuse cleanly before modal confirmation or marker claim if the chat cannot take the request: an Antigravity or Devin Desktop build without its panel commands (bounded so stalled discovery never blocks retries), a Claude Code extension that is missing or too old.
        const unavailable = await panelWikiChatOf(host)?.refusal('generate')
        if (unavailable !== undefined) {
          refuseWikiGenerate(host, wikiOutput, unavailable)
          return
        }
        const { outputDirectory } = wikiOutput
        const start = await startWikiGenerate({
          host,
          wikiOutput,
          assertPathHeld: () =>
            assertNoLinkOnWikiPath(outputDirectory, projectRoot),
          readPublishToken: () => readWikiPublishToken(outputDirectory),
          findStartBlock: () =>
            findWikiUpdateStartBlock(outputDirectory, projectRoot),
          findRunInTheWay: () =>
            findWikiRunInTheWay(
              outputDirectory,
              acknowledgedLeftovers,
              'generate',
              (leftovers, refusedAttempt) =>
                startWikiGenerateAnyway(leftovers, refusedAttempt, host),
            ),
          confirm: () => confirmWikiGenerate(projectRoot, wikiOutput, host),
          openLocationSetting: async () =>
            vscode.commands.executeCommand(
              'workbench.action.openSettings',
              '@id:codebook.wikiOutputDirectory',
            ),
          // The marker lies beside the output folder, in a folder a fresh project lacks; the output folder itself is the publisher's to make.
          makeOutputParent: async () => {
            await mkdir(dirname(outputDirectory), { recursive: true })
          },
          // A window that began to close between the claim and the skill step starts no verify or deploy (as for an update); the check after the start leaves the marker.
          prepareAgent: () =>
            isExtensionStopping || host === 'vscode'
              ? Promise.resolve()
              : prepareManagedWikiSkill('generate', host, removalsBefore),
          // The same bounded retry every change of this window's marker has; a closing window gets its one attempt.
          leaveMarker: (claim) =>
            leaveWikiMarkerOfRefusedStart(outputDirectory, claim),
          claimMarker: (startedAtMs) =>
            claimWikiRunMarker(outputDirectory, host, 'generate', startedAtMs),
          describeHolder: (holder) =>
            describeOtherWikiWindow(holder, 'generate'),
          readPublicationIdentity: () =>
            readWikiPublicationIdentity(outputDirectory),
          hasGitRepository: () =>
            isInGitRepository(projectRoot, outputDirectory),
          // A link or a file there was refused by the path check; only a folder of its own without a manifest counts, and one that holds a Wiki gets the update's offer.
          hasOutputFolderWithoutWiki: async () =>
            (await lstat(outputDirectory).then(
              (stat) => stat.isDirectory(),
              () => false,
            )) && !(await hasWikiManifest(outputDirectory)),
          offerUpdate: () => {
            // The generation that offers the update, which the update waits for, and only for it.
            const offeringAttempt = wikiStart?.attempt
            void showNotice(
              'information',
              describeExistingWiki(wikiOutput.outputLabel),
              UPDATE_WIKI_ACTION,
            ).then(
              (choice) => {
                if (choice === UPDATE_WIKI_ACTION)
                  startWikiUpdateAnyway([], offeringAttempt, { host })
              },
              () => undefined,
            )
          },
          refuse: (reason, override, cause) =>
            refuseWikiGenerate(host, wikiOutput, reason, override, cause),
          now: Date.now,
        })
        if (!start) return
        // Read again: the learner may have looked at the confirmation while a chat of another window went on writing.
        const draftFolder = await stoppedWikiDraftFolderOf(
          projectRoot,
          outputDirectory,
        )
        // A window that began to close while the learner confirmed starts no run its shutdown no longer finds.
        if (isExtensionStopping) {
          await leaveWikiMarkerOfRefusedStart(outputDirectory, start.claim)
          return
        }
        const run = newWikiRun(
          'generate',
          projectRoot,
          wikiOutput,
          host,
          {
            ...start,
            tokenAtStart: undefined,
            uncoveredAtStart: [],
          },
          {
            folderGeneration: startFolderGeneration,
            removalsBefore,
          },
        )
        await launchWikiRun(run, () =>
          buildWikiGeneratePrompt({
            outputDirectory,
            timeoutMs: run.timeoutMs,
            // Nothing shows the Cursor CLI's reply to the learner, so its report is not asked for.
            isReplyRead: !isCursorHost,
            hasGitRepository: start.hasGitRepository,
            skillCommand: skillCommandOf(host),
            draftFolder,
          }),
        )
      },
      isChoiceCarried,
    ).catch(async (error: unknown) => {
      await refuseThrownWikiGenerate(error, askedHost)
      throw error
    })
  }
  /** Builds the agent-access warning detail and resolved destination shown before confirming a browser-triggered Wiki update. */
  const wikiUpdateUriAccessSummary = async (
    projectRoot: string,
    host: WikiUpdateHost,
  ): Promise<{ agentAccess: string; outputDirectory: string }> => {
    const { projectRoot: currentRoot, outputDirectory } = await wikiLocation()
    if (currentRoot !== projectRoot)
      throw new Error('The Wiki update link belongs to another checkout.')
    const isOutputOutsideProject =
      wikiOutputLabel(projectRoot, outputDirectory) === outputDirectory
    if (isCursorHost)
      return {
        agentAccess:
          'Cursor Agent runs without further prompts and can edit files and run commands in this project.',
        outputDirectory,
      }
    const panelChat = panelWikiChatOf(host)
    if (panelChat)
      return {
        agentAccess: `${panelChat.describeHandOver('update')}${isOutputOutsideProject ? ` Output folder: ${outputDirectory}.` : ''}`,
        outputDirectory,
      }
    // The request starts a new chat where the editor has one, and the chat asks to approve every step outside the workspace; the learner should know both before confirming.
    return {
      agentAccess: `${describeWikiChatHandOver(await listEditorCommands())}${isOutputOutsideProject ? ` ${WIKI_OUTSIDE_OUTPUT_APPROVALS_NOTE}` : ''}`,
      outputDirectory,
    }
  }
  /** Asks the learner to confirm a browser-triggered Wiki update and starts {@link updateDeepWiki} bound to the confirmed checkout root and output folder. */
  const confirmAndRunWikiUpdateUri = async (
    projectRoot: string,
    host: WikiUpdateHost,
  ): Promise<void> => {
    // Any page can open this link and the project root is printed in the Wiki, so only an explicit in-editor choice starts the agent.
    const updateChoice = 'Update LLM Wiki'
    const { agentAccess, outputDirectory } = await wikiUpdateUriAccessSummary(
      projectRoot,
      host,
    )
    // Check after async lookup right before opening the modal so a learner who confirms is never told afterwards that a run was already active.
    if (wikiUpdateRun.isRunning()) {
      await answerPressDuringWikiRun()
      return
    }
    const choice = await vscode.window.showWarningMessage(
      'Update this project’s LLM Wiki with the editor agent?',
      { modal: true, detail: `${projectRoot}\n\n${agentAccess}` },
      updateChoice,
    )
    if (choice !== updateChoice) return
    // Re-check workspace ownership before coalescing with any existing run in runWikiAttempt, and keep wikiRunPlaceFor bound to both projectRoot and outputDirectory for fresh starts.
    if ((await realpath(requireWorkspace())) !== projectRoot)
      throw new Error('The Wiki update link belongs to another checkout.')
    await updateDeepWiki([], false, { host, projectRoot, outputDirectory })
  }
  /** Handles `/update` browser links: verifies checkout ownership first, records the truthful refusal directly when this Antigravity build lacks its Agent-panel hand-over commands (never invoking the unconfirmed update starter), and otherwise asks for modal confirmation. */
  const handleWikiUpdateUri = async (
    isOwnLink: boolean,
    projectRoot: string,
  ): Promise<void> => {
    if (!isOwnLink)
      throw new Error('The Wiki update link belongs to another checkout.')
    // Asked before the chat question, so nobody chooses a chat for a run that cannot start. The learner confirmed the run whose request is copied again.
    if (wikiUpdateRun.isRunning()) {
      await answerPressDuringWikiRun()
      return
    }
    const host = await chooseWikiRunHost()
    // The learner dismissed the question which chat takes the request; the page keeps its state.
    if (host === undefined) return
    // If this Antigravity or Devin Desktop build lacks the panel hand-over commands, or Claude Code cannot take the request, record the refusal directly from this lookup instead of invoking updateDeepWiki unconfirmed (closing any TOCTOU window if commands finish registering between lookups).
    const unavailable = await panelWikiChatOf(host)?.refusal('update')
    if (unavailable !== undefined) {
      await runWikiAttempt('update', async () => {
        const place = await wikiRunPlaceFor({ host, projectRoot })
        if (!place) return
        refuseWikiStart(host, place.wikiOutput, unavailable)
      })
      return
    }
    await confirmAndRunWikiUpdateUri(projectRoot, host)
  }
  if (vscode.window?.registerUriHandler)
    context.subscriptions.push(
      vscode.window.registerUriHandler({
        handleUri: async (incomingUri) => {
          if (
            incomingUri.path !== '/source' &&
            incomingUri.path !== '/update' &&
            incomingUri.path !== '/settings'
          )
            return
          try {
            const { query } = incomingUri
            const projectRoot = await realpath(requireWorkspace())
            const isOwnLink = isLinkOfProject(query, projectRoot)
            if (incomingUri.path === '/settings') {
              // Settings must open in the editor window that owns this Wiki's project.
              if (!isOwnLink)
                throw new Error(
                  'The Wiki settings link belongs to another checkout.',
                )
              await vscode.commands.executeCommand(
                'workbench.action.openSettings',
                '@id:codebook.wikiOutputDirectory',
              )
              return
            }
            if (incomingUri.path === '/update') {
              await handleWikiUpdateUri(isOwnLink, projectRoot)
              return
            }
            if (!isOwnLink)
              throw new Error(
                'This citation belongs to another checkout. Open its matching project in the editor. If this project was renamed, moved or cloned, open its Wiki with Codebook: Open LLM Wiki in Browser, where the links lead here.',
              )
            const lineText = editorLinkReadings(query, 'line')[0] ?? '1'
            if (!/^[1-9]\d*$/.test(lineText))
              throw new Error('The Wiki citation has an invalid line number.')
            const { filePath, changed } = await resolveDeepWikiSource(
              projectRoot,
              editorLinkReadings(query, 'path'),
              editorLinkReadings(query, 'sha256')[0],
            )
            const document = await vscode.workspace.openTextDocument(
              vscode.Uri.file(filePath),
            )
            const line = Math.min(
              Number(lineText) - 1,
              Math.max(0, document.lineCount - 1),
            )
            const position = new vscode.Position(line, 0)
            await vscode.window.showTextDocument(document, {
              preview: false,
              selection: new vscode.Range(position, position),
            })
            if (changed)
              void showNotice(
                'warning',
                'This Wiki citation has no matching source hash or its source has changed. The editor opened the current file; verify the cited revision before relying on it.',
              )
          } catch (error) {
            const action =
              incomingUri.path === '/settings'
                ? 'open Wiki output settings'
                : incomingUri.path === '/update'
                  ? 'start the Wiki update'
                  : 'open the Wiki citation'
            void showNotice(
              'error',
              `Codebook could not ${action}: ${thrownMessage(error)}`,
            )
          }
        },
      }),
    )
  /** Stops this window's run, or tells the learner why there is nothing to stop; called by Stop LLM Wiki Run and by the LLM Wiki view's Stop watching and Cancel. @example cancelWikiRun() */
  const cancelWikiRun = (): void => {
    if (activeWikiRun) {
      activeWikiRun.controller.abort()
      return
    }
    // A start in the Cursor skill step ends at once, with its own sentence.
    if (wikiSkillStepStop) {
      stopWikiSkillStep(wikiSkillStepStop)
      return
    }
    // A run that is still starting has nothing to stop yet; the learner is told so instead of "nothing is running".
    if (wikiStart) {
      void showNotice('information', WIKI_RUN_STARTING_SENTENCE)
      return
    }
    void showNotice('information', WIKI_NO_RUN_SENTENCE)
  }
  /** Copies the request of this window's run once more, or tells what goes on; called by Copy Request Again of the LLM Wiki view, whose row may be older than the run's end. @example await copyWikiRequestAgain() */
  const copyWikiRequestAgain = async (): Promise<void> => {
    if (wikiUpdateRun.isRunning()) await answerPressDuringWikiRun()
    else void showNotice('information', WIKI_NO_RUN_SENTENCE)
  }
  // Saved sessions (Set Up / Remove, the status item) on the window's one store, which every window has.
  savedSessionInstall = installSavedSessions({
    editor: vscode,
    store: savedSessionStore,
    register: registerCommand,
    showNotice,
    output,
    ensureEnvironment: async () => {
      await start()
      if (!running) throw new Error('The Codebook server is not running.')
      return running.environment
    },
    stopRun: async (runId) => {
      if (!running) return
      await running.service.stop({
        instanceId: running.service.instanceId,
        runId,
      })
    },
    workspaceRoot: requireWorkspace,
    awaitingReview: () => running?.service.awaitingOperationsReview(),
  })
  context.subscriptions.push(...savedSessionInstall.disposables)
  // The saved replays of the Study reader this window holds; every reader it makes tells the library of its changes.
  const learningLibrary = registerLearningLibrary({
    editor: vscode,
    register: registerCommand,
    showNotice,
    savedReplays: async () => {
      // While a change of the workspace's folders replaces the readers, the one that lives afterwards answers.
      await replacingReaders
      return workspace().savedReplays
    },
  })
  context.subscriptions.push(...learningLibrary.disposables)
  context.subscriptions.push(
    drawVariablesBeforeFirstStop(vscode),
    registerCommand('codebook.startAgentServer', startOnRequest),
    registerCommand('codebook.stopAgentServer', stopOnRequest),
    registerCommand('codebook.copyAgentConnection', connect),
    registerCommand('codebook.setupAiChat', setupAiChat),
    registerCommand('codebook.removeManagedClaudeSetup', claudeSetup.remove),
    registerCommand('codebook.removeManagedCodexSetup', codexSetup.remove),
    registerCommand('codebook.removeManagedCursorSkill', async () => {
      if (!isCursorHost)
        throw new Error('This command is available in Cursor only.')
      if (cursorRemoval) return cursorRemoval
      const choice = await vscode.window.showWarningMessage(
        'Remove the Codebook-owned user skill and its unchanged empty MCP catalog config from Cursor? Other Cursor windows share this skill.',
        { modal: true },
        'Remove managed skill',
      )
      if (choice !== 'Remove managed skill') return
      if (cursorRemoval) return cursorRemoval
      const attempt = (async () => {
        cursorRemoving = true
        try {
          // A Cursor skill step of this window that is still running would write the skill again after it is removed: the step is ended and waited for within the grace, and a step that does not settle in time leaves everything in place, with the learner told.
          if (!(await endWikiSkillSteps())) {
            void showNotice('warning', WIKI_SKILL_REMOVAL_STEP_RUNNING_SENTENCE)
            return
          }
          // Setup and auto reconnect must finish before removing their shared skill, registration, and catalog.
          await cursorSetup?.catch(() => {})
          await cursorRegistration?.attempt.catch(() => {})
          // A refusal of the catalog's first step does not end the removal: the skill goes all the same, and the refusal is shown below as the cleanup's warning.
          const catalogCapture = await captureOwnedCursorMcpCatalogGeneration(
            context.globalStorageUri.fsPath,
            undefined,
            REMOVE_MANAGED_CURSOR_SKILL_COMMAND,
          ).catch((refusal: unknown) => ({ refusal }))
          // A skill an earlier removal took away, or none that Codebook knows as its own, is no refusal: this removal goes on to the config.
          const skillRemoval = (
            await removeManagedCursorSkill(
              context.globalStorageUri.fsPath,
              undefined,
              skillDeploymentOptions(),
            )
          ).status
          await writeSavedSetup(() => undefined)
          unregisterCursorServer()
          try {
            if ('refusal' in catalogCapture) throw catalogCapture.refusal
            // Without a config of Codebook's own nothing is retired, and the notice says why.
            const catalogCleanup =
              'ownedGeneration' in catalogCapture
                ? await removeOwnedCursorMcpCatalog(
                    context.globalStorageUri.fsPath,
                    undefined,
                    catalogCapture.ownedGeneration,
                    REMOVE_MANAGED_CURSOR_SKILL_COMMAND,
                  )
                : catalogCapture.unowned
            void showNotice(
              'information',
              cursorRemovalNotice(skillRemoval, catalogCleanup),
            )
          } catch (error) {
            void showNotice(
              'warning',
              cursorCatalogCleanupNotice(error, skillRemoval),
            )
          }
        } finally {
          cursorRemoving = false
        }
      })()
      cursorRemoval = attempt
      try {
        await attempt
      } finally {
        if (cursorRemoval === attempt) cursorRemoval = undefined
      }
    }),
    registerCommand('codebook.restoreManagedCursorSkill', async () => {
      if (!isCursorHost)
        throw new Error('This command is available in Cursor only.')
      await setupAiChat()
    }),
    registerCommand('codebook.removeManagedDevinSetup', removeDevinSetup),
    registerCommand(
      'codebook.removeManagedAntigravitySetup',
      removeAntigravityChat,
    ),
    registerCommand(SHOW_KEYBOARD_SHORTCUTS_COMMAND, (openedBy?: unknown) =>
      showKeyboardShortcuts(
        vscode,
        process.platform,
        reader?.openReplayProfile(),
        openedBy,
      ),
    ),
    registerCommand(CLOSE_KEYBOARD_SHORTCUTS_COMMAND, closeKeyboardShortcuts),
    registerCommand('codebook.openStudyWorkspace', () => workspace().open()),
    registerCommand('codebook.closeStudyWorkspace', () => reader?.close()),
    registerCommand('codebook.openRepositoryWiki', async (input?: unknown) => {
      try {
        await repository().open(
          input === undefined
            ? undefined
            : repositorySelectionSchema.parse(input),
        )
      } catch (error) {
        // Cold failures have no Wiki panel; report them without waiting for notification dismissal or swallowing rejection.
        void showNotice(
          'error',
          `Codebook could not open Repository Wiki: ${String(error)}`,
        )
        throw error
      }
    }),
    // A second command while the first is still opening joins it: two opens in flight would each start a reader, and the failure of one would close the other's.
    registerCommand(
      OPEN_DEEP_WIKI_COMMAND,
      joinInFlight(async () => {
        try {
          // A folder without a Wiki offers its generation instead of an error about a missing manifest (Cycle 0055, proposed change 3).
          const missingWiki = await findMissingWiki()
          if (missingWiki) {
            await showMissingWikiNotice(missingWiki, wikiStart !== undefined)
            return
          }
          const readerFolderGeneration = workspaceFolderGeneration
          const { projectRoot, outputDirectory } = await currentDeepWiki()
          if (workspaceFolderGeneration !== readerFolderGeneration)
            throw new Error('The opened repository changed. Reopen its Wiki.')
          await deepWikiReader?.close()
          deepWikiReader = undefined
          /** Asserts that this window still owns the reader's repository checkout, checking `workspaceFolderGeneration` synchronously after `realpath()` resolves so a workspace switch during path resolution cannot inject an old repo's question into the new workspace's panel. */
          const assertReaderWorkspaceCurrent = async (): Promise<void> => {
            if (
              workspaceFolderGeneration !== readerFolderGeneration ||
              (await realpath(requireWorkspace())) !== projectRoot ||
              workspaceFolderGeneration !== readerFolderGeneration
            )
              throw new Error('The opened repository changed. Reopen its Wiki.')
          }
          /** Handles a browser Wiki question when the editor exposes no `vscode.lm` chat models: runs Cursor CLI Q&A, hands the question to the chat that takes this window's Wiki requests without sending it, or opens the host chat fallback. */
          const answerWithoutLmModels = async (
            question: string,
            sources: Parameters<Parameters<typeof startDeepWikiReader>[2]>[1],
            run: Parameters<Parameters<typeof startDeepWikiReader>[2]>[2],
            pageGuide: Parameters<Parameters<typeof startDeepWikiReader>[2]>[3],
            removalsBefore: ReturnType<typeof skillRemovalsNow>,
          ): ReturnType<Parameters<typeof startDeepWikiReader>[2]> => {
            const { signal } = run
            if (isCursorHost) {
              return withAbortCancellation(
                new vscode.CancellationTokenSource(),
                signal,
                (token) =>
                  answerDeepWikiQuestionWithPrompt(
                    (prompt, onText) =>
                      requestCursorWikiText(prompt, token, onText),
                    projectRoot,
                    sources,
                    question,
                    'cursor',
                    pageGuide,
                    run,
                  ),
              )
            }
            /** Refuses a question that was stopped, whose browser tab was closed, or whose repository is no longer the opened one; asked again right before any chat opens. */
            const verifyStillValid = async (): Promise<void> => {
              signal.throwIfAborted()
              // An answer may come to a page that is back in a moment; a chat that opens for a page that went surprises.
              await assertWikiPageThere(run)
              // Last, as the look for the page can take a second in which another folder is opened.
              await assertReaderWorkspaceCurrent()
              signal.throwIfAborted()
            }
            /** What a question for a chat with a managed skill needs: that skill, and a look for a removal of it or a closing window right before the question is placed. */
            const skillStepsFor = (skillHost: SkillHost) => ({
              prepareSkill: (): Promise<void> =>
                prepareWikiSkillForQuestion(skillHost, signal, removalsBefore),
              verifyStillValid: async (): Promise<void> => {
                await verifyStillValid()
                if (isExtensionStopping)
                  throw new Error(
                    'Codebook is closing this window. Ask your question again after it reopens.',
                  )
                if (isSkillRemovalBlocking(skillHost, removalsBefore))
                  throw new Error(
                    `Codebook is removing the managed ${skillHostLabel(skillHost)} skill in this window. Try your question again when the removal has finished.`,
                  )
              },
            })
            /** Hands the question to a chat that Codebook reaches by commands; answers the sentence for the page. */
            const askPanelChat = (
              host: PanelWikiHost,
              wikiDirectory: string,
            ): Promise<{ handoff: string }> => {
              const chat = PANEL_WIKI_CHATS[host]
              return chat.guard.runExclusive((runCommand) =>
                chat.handOverQuestion({
                  query: wikiChatQuestion(
                    skillCommandOf(host),
                    join(wikiDirectory, WIKI_MANIFEST_FILE),
                    question,
                    earlierQuestionsOf(run.earlierTurns),
                    chat.questionLimitChars,
                  ),
                  getCommands: listEditorCommands,
                  runCommand,
                  ...(chat.checkedSkill
                    ? skillStepsFor(chat.checkedSkill)
                    : { verifyStillValid }),
                  signal,
                  commandTimeoutMs: WIKI_CHAT_SESSION_START_TIMEOUT_MS,
                }),
              )
            }
            // Antigravity and Devin Desktop have one chat, their own.
            if (wikiHost !== 'vscode' && wikiHost !== 'cursor')
              return askPanelChat(wikiHost, outputDirectory)
            const { outputDirectory: currentOutputDirectory } =
              await currentDeepWiki()
            // Without a model Copilot Chat cannot answer either, so a chat of another extension that can take the question gets it unless the learner chose Copilot Chat.
            const chosenChat = await wikiChatChoice.chooseWithoutModel()
            if (chosenChat === 'undecided')
              throw new Error(WIKI_QUESTION_CHAT_UNDECIDED_SENTENCE)
            const chatHost = WIKI_CHAT_HOSTS[chosenChat]
            if (chatHost !== 'vscode') {
              const refusal = wikiChatChoice.refusalOf(chosenChat)
              if (refusal !== undefined) throw new Error(refusal)
              return askPanelChat(chatHost, currentOutputDirectory)
            }
            const query = wikiChatQuestion(
              skillCommandOf('vscode'),
              join(currentOutputDirectory, WIKI_MANIFEST_FILE),
              question,
              earlierQuestionsOf(run.earlierTurns),
            )
            await verifyStillValid()
            await vscode.commands.executeCommand('workbench.action.chat.open', {
              query,
              isPartialQuery: true,
            })
            return {
              handoff:
                'Your question is ready in the editor chat. Press Enter there. The answer appears in that chat, not on this page.',
            }
          }
          // The window keeps the conversation, so a Wiki opened again shows the turns before.
          const conversation = wikiConversationOf(projectRoot, outputDirectory)
          const openedReader = await startDeepWikiReader(
            outputDirectory,
            projectRoot,
            async (question, sources, run, pageGuide) => {
              const { signal } = run
              // Counted before anything waits: a setup the learner removes while the editor lists its models stays removed.
              const removalsBefore = skillRemovalsNow()
              await assertReaderWorkspaceCurrent()
              const models = vscode.lm?.selectChatModels
                ? await vscode.lm.selectChatModels()
                : []
              // The question may have been stopped, or its page closed, while the editor listed its models: it is not sent then.
              signal.throwIfAborted()
              if (!models.length)
                return answerWithoutLmModels(
                  question,
                  sources,
                  run,
                  pageGuide,
                  removalsBefore,
                )
              return withAbortCancellation(
                new vscode.CancellationTokenSource(),
                signal,
                async (token) => {
                  const model = await chooseWikiQuestionModel(
                    models,
                    conversation,
                    (items) =>
                      vscode.window.showQuickPick(
                        items,
                        {
                          placeHolder:
                            'Choose the editor model for this Wiki conversation',
                        },
                        token,
                      ),
                  )
                  // The same holds for a question stopped while the learner chose a model.
                  signal.throwIfAborted()
                  return answerDeepWikiQuestion(
                    model,
                    projectRoot,
                    sources,
                    question,
                    wikiEditorScheme,
                    token,
                    pageGuide,
                    run,
                  )
                },
              )
            },
            wikiEditorScheme,
            () => wikiUpdateRun.status(),
            () => wikiUpdateRun.sequence(),
            conversation,
          )
          // A source also changes without a save in this editor (an agent's CLI and Git write files directly), so the project's files are watched for as long as the reader serves.
          const sourceWatcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(projectRoot, '**'),
          )
          const noteSourceChange = (file: vscode.Uri): void => {
            void openedReader.noteSourceChange(file.fsPath)
          }
          sourceWatcher.onDidChange(noteSourceChange)
          sourceWatcher.onDidCreate(noteSourceChange)
          sourceWatcher.onDidDelete(noteSourceChange)
          deepWikiReader = {
            ...openedReader,
            close: async (): Promise<void> => {
              sourceWatcher.dispose()
              await openedReader.close()
            },
          }
          const readerAddress = vscode.Uri.parse(openedReader.url)
          // In a remote window the editor forwards the reader's port, often to another one, and the page then asks its questions from that address. The browser is still sent to the reader's own address: the editor resolves what it opens by itself.
          openedReader.acceptForwardedOrigin(
            (await vscode.env.asExternalUri(readerAddress)).toString(),
          )
          if (!(await vscode.env.openExternal(readerAddress)))
            throw new Error('The browser did not open the generated DeepWiki.')
        } catch (error) {
          await deepWikiReader?.close()
          deepWikiReader = undefined
          void showNotice(
            'error',
            deepWikiOpenFailureNotice(
              error,
              // Without an opened folder there is no Wiki either.
              await wikiLocation().then(
                ({ outputDirectory }) => hasWikiManifest(outputDirectory),
                () => false,
              ),
            ),
          )
          throw error
        }
      }),
    ),
    registerCommand(UPDATE_DEEP_WIKI_COMMAND, async () => {
      try {
        await updateDeepWiki()
      } catch (error) {
        void showNotice(
          'error',
          `Codebook could not start the Wiki update: ${thrownMessage(error)}`,
        )
        throw error
      }
    }),
    // A press on the status bar's entry of a replay that waits for the learner; it opens nothing once that wait has ended.
    registerCommand(OPEN_AWAITED_REPLAY_COMMAND, () => {
      workspace().openAwaitedReplay()
    }),
    // A press on the watch's status bar entry: it stops the watch it shows, and nothing once that watch has ended.
    registerCommand(WIKI_CHAT_WATCH_CANCEL_COMMAND, () => {
      cancelShownWikiChatWatch?.()
    }),
    registerCommand(GENERATE_DEEP_WIKI_COMMAND, () => generateDeepWiki()),
    // Stops this window's run, generation or update: a VS Code watch, also while it still waits for the chat's first sign, or the Cursor agent. The chat itself is not stopped.
    registerCommand(CANCEL_WIKI_RUN_COMMAND, cancelWikiRun),
    registerCommand(SHOW_WIKI_OUTPUT_COMMAND, () => {
      diagnostics.show()
    }),
    // Asks the operations of a saved-session run again after a decline; reached from the notice's Review again and the saved-session status item.
    registerCommand(
      REVIEW_SAVED_SESSION_OPERATIONS_COMMAND,
      async (runId?: RunId) => {
        // Without a run id (a keyboard shortcut or a task) the command reviews the run that waits.
        const target = runId ?? workspace().awaitingOperationsReview()?.runId
        if (
          (await workspace().reviewSavedSessionOperations(target)) ===
          'not-waiting'
        )
          void showNotice(
            'information',
            'No Codebook run is waiting for you to confirm its operations.',
          )
      },
    ),
    registerCommand(SAVE_LEARNING_REPLAY_COMMAND, async (studyId?: StudyId) => {
      try {
        await workspace().saveLearningReplay(studyId)
      } catch (error) {
        // The learner reads the notice: a storage failure names the folder, which it shows as <storage> (F264).
        void showNotice(
          'error',
          `Codebook could not save learning: ${workspace().describeFailure(error)}`,
        )
        throw error
      }
    }),
    registerCommand(SHOW_LEARNING_SUMMARY_COMMAND, async () => {
      // A press while a change of the workspace's folders replaces the readers waits for the reader that lives: the outgoing reader's summary would be closed by that cleanup.
      await replacingReaders
      try {
        await workspace().showLearningSummary()
      } catch (error) {
        if (!isNoReplayShownRefusal(error)) throw error
        // No replay is open: the learner gets the saved ones to choose from.
        await learningLibrary.pickSavedReplay()
      }
    }),
    registerCommand('codebook.moveLearningSummary', () =>
      workspace().moveLearningSummary(),
    ),
    registerCommand(OPEN_LEARNING_REPLAY_COMMAND, (studyId: StudyId) =>
      workspace().openLearningReplay(studyId),
    ),
    registerCommand('codebook.closeRepositoryWiki', () =>
      repositoryReader?.close(),
    ),
    registerCommand('codebook.repository.action', (action: unknown) =>
      repository().action(repositoryActionSchema.parse(action)),
    ),
    registerCommand('codebook.repository.understand', (understood: unknown) => {
      if (typeof understood !== 'boolean')
        throw new Error('Understanding requires a boolean learner choice.')
      return repository().understand(understood)
    }),
    registerCommand('codebook.selectLearningItem', (itemId) =>
      workspace().select(learningItemSchema.parse(itemId)),
    ),
    registerCommand('codebook.markUnderstanding', (understood) => {
      if (understood !== undefined && typeof understood !== 'boolean')
        throw new Error('Understanding requires a boolean learner choice.')
      return workspace().understand(understood)
    }),
    ...(
      [
        'run',
        'click',
        'continue',
        'stop',
        'return-current',
        'return-wiki',
        'source',
        'current-file',
        'focus-app',
        'focus-context',
        'read-app',
        'read-source',
        'read-context',
        'outline',
        'arrange',
        'retry',
      ] as const
    ).map((action) =>
      registerCommand(`codebook.study.${action}`, () =>
        workspace().action(action),
      ),
    ),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      // Counted at once, before any handling: a Devin take-back or an Antigravity setup that decides after this sees the change.
      workspaceFolderGeneration += 1
      // One change is handled after the one before it: handled at once, the second would clear the readers the first had just made, without disposing them.
      const replacement = (replacingReaders ?? Promise.resolve()).then(
        replaceReadersAfterFolderChange,
      )
      /** Ends the mark of this change, unless a later change has chained itself to it and keeps the mark. */
      const endReplacement = (): void => {
        if (replacingReaders === settled) replacingReaders = undefined
      }
      const settled: Promise<void> = replacement.then(
        endReplacement,
        endReplacement,
      )
      replacingReaders = settled
    }),
  )
  // The LLM Wiki view: rows from the Wiki folder, the run state and the markers; an editor without tree views shows none.
  if (Reflect.has(vscode.window ?? {}, 'createTreeView')) {
    /** Writes a failure of the LLM Wiki view or its commands to Output › Codebook; the view and Reveal Wiki Folder use it. */
    const recordLlmWikiFailure = (message: string, cause: unknown): void => {
      try {
        // The cause is worded as the Study workspace's are: the home directory, storage and repository read `~`, `<storage>` and `<workspace>`, and control characters become spaces.
        output?.error(
          sanitizeCause(
            `${message}: ${thrownMessage(cause)}`,
            causeRootsFor(
              [context.globalStorageUri.fsPath],
              (vscode.workspace.workspaceFolders ?? []).map(
                (folder) => folder.uri.fsPath,
              ),
            ),
          ),
        )
      } catch {
        // A disposed channel has nowhere to write.
      }
    }
    const llmWikiView = createLlmWikiView({
      editor: vscode,
      host: wikiWelcomeHostOf(editorKind),
      debounceMs: LLM_WIKI_REFRESH_DEBOUNCE_MS,
      pollMs: LLM_WIKI_POLL_MS,
      readFacts: () =>
        readLlmWikiViewFacts({
          host: wikiHost,
          isFolderOpen: () =>
            Boolean(vscode.workspace.workspaceFolders?.length),
          isTrusted: () => vscode.workspace.isTrusted,
          wikiLocation,
          readPublishToken: readWikiPublishToken,
          readPublication: readWikiPublicationIdentity,
          findStartBlock: findWikiUpdateStartBlock,
          readGeneration: async (projectRoot, outputDirectory) => {
            const manifest = await readDeepWikiManifest(
              outputDirectory,
              projectRoot,
            )
            const manifestStat = await lstat(
              join(outputDirectory, WIKI_MANIFEST_FILE),
            ).catch(() => undefined)
            return {
              revision: manifest.revision,
              generatedAtMs: manifest.generatedAtMs,
              // The view tells a new publication by the file's time.
              publishedAtMs: manifestStat?.mtimeMs,
            }
          },
          isWikiOwnedBy,
          // A window id nobody has: this window's own reservation is seen as the stopped watch's too.
          readMarker: (outputDirectory) =>
            readLiveWikiUpdateMarker(outputDirectory, LLM_WIKI_VIEW_WINDOW_ID),
          ownWindowId: wikiWindowId,
          requestHost: wikiRequestHost,
          isStartUnderWay: () => wikiStart !== undefined,
          hasPublishEndedWait: hasWikiPublishEndedWait,
          readOpenDraft: openWikiDraftOf,
          endedRun: endedWikiRunOf,
          runStatus: () => wikiUpdateRun.status(),
          // A change is registered in the turn the run's end is recorded, and its end (made or given up) makes the view read again.
          isMarkerChangePending: (outputDirectory) =>
            wikiMarkerChanges.has(outputDirectory),
          isAwaitingChat: () => {
            if (activeWikiRun?.awaitsChat === true) return true
            const current = wikiUpdateRun.status()
            return (
              current.state === 'running' &&
              current.isAwaitingPlacement === true
            )
          },
          lastAgentExit: () => lastWikiAgentExit,
          now: () => Date.now(),
        }),
      // The facts the rows show name the project and folder to inspect, so a setting changed meanwhile cannot make the check read another Wiki.
      readFreshness: async ({ projectRoot, outputDirectory }) => {
        const published = await inspectPublishedWiki(
          projectRoot,
          outputDirectory,
        )
        if (!published)
          return {
            status: 'unknown',
            reason: 'The manifest could not be read.',
          }
        return {
          status: published.freshness.status,
          reason: published.freshness.reason,
          isAdditionUnchecked: published.freshness.addedFilesUnchecked === true,
        }
      },
      findWatchedFolder: findNearestExistingAncestor,
      onRunChange: (listener) => {
        // The view also reads again once an attempt to change the run's marker ended, so the reservation row shows without a file event.
        const stopListeningToRun = wikiUpdateRun.onDidChange(listener)
        wikiMarkerChangeListeners.add(listener)
        return (): void => {
          stopListeningToRun()
          wikiMarkerChangeListeners.delete(listener)
        }
      },
      tellPublished: (outputLabel) =>
        showWikiActionNotice(
          'information',
          `An LLM Wiki was published in ${outputLabel}.`,
          [OPEN_WIKI_IN_BROWSER_ACTION],
        ),
      recordFailure: recordLlmWikiFailure,
    })
    context.subscriptions.push(
      { dispose: () => llmWikiView.dispose() },
      ...registerLlmWikiCommands({
        editor: vscode,
        register: registerCommand,
        showNotice,
        view: llmWikiView,
        cancelRun: cancelWikiRun,
        copyRequestAgain: copyWikiRequestAgain,
        findWikiLocation: wikiLocation,
        recordFailure: recordLlmWikiFailure,
        host: wikiHost,
        requestHost: wikiRequestHost,
      }),
    )
  }
  // Register lazy readers before restored captured documents or contributed views request their providers.
  workspace()
  repository()
  // A take-back that a reload or a closed window stopped is finished by the next Devin Desktop window that loads, with or without a setup to reconnect.
  void finishOwedDevinTakeBackAtLoad()
  // An update moves the install folder that the pointer of a chat's launcher names; a window that never ran that chat's setup changes nothing.
  void claudeSetup.refreshAtLoad()
  void codexSetup.refreshAtLoad()
  // The same for Antigravity's launcher, skill and recorded Node; the reconnect reads which failure it warned of.
  const antigravityLoadRefreshWarning = refreshAntigravitySetupAtLoad()
  // Settles when the reconnect at activation ended (started the server or decided not to); tests wait on it.
  let reconnectSettled: Promise<void> = Promise.resolve()
  const savedAiChatSetup = effectiveDevinSetupOf(
    context.workspaceState.get('codebook.aiChatSetup'),
  )
  // Refresh a Wiki-only Devin Desktop skill on window load after extension upgrades when no full Devin MCP setup runs refreshDevinSetup().
  void refreshDevinWikiSkillAtLoad(Boolean(savedAiChatSetup))
  if (savedAiChatSetup) {
    reconnectSettled = (async () => {
      if (!setupMatchesCurrentWorkspace())
        throw new Error('The selected workspace changed after setup')
      if (isCursorHost)
        await verifyManagedCursorSkill(
          context.extensionPath,
          context.globalStorageUri.fsPath,
          undefined,
          skillDeploymentOptions(),
        )
      // A removed setup reconnects nothing: Devin Local starts the bridge its config names when the window loads, and an Antigravity removal's clear may not have landed before a reload. A stop, a folder change or a removal during the check ends the reconnect too.
      const savedSetupCheck = savedChatSetupCheckAtLoad(
        antigravityLoadRefreshWarning,
      )
      if (savedSetupCheck && !(await savedSetupCheck)) return
      await start()
      notifyMcpDefinitions()
    })().catch((error) => {
      void showNotice(
        'warning',
        noticeWithSetupStep(
          'Codebook AI chat did not reconnect',
          error,
          `Run ${SET_UP_AI_CHAT_COMMAND}.`,
        ),
      )
    })
  }
  // After the reconnect, so a removed setup it found counts as none.
  void reconnectSettled.then(idleMark.update)
  return {
    inspectStudy: () => reader?.inspect(),
    inspectRepository: () => repositoryReader?.inspect(),
    whenReconnected: (): Promise<void> => reconnectSettled,
  }
}

/** Lets the editor await owned cleanup instead of fire-and-forget disposal during extension shutdown. @example await deactivate() */
export async function deactivate(): Promise<void> {
  await stopExtension?.()
}
