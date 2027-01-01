import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'

import {
  bashScriptConfigSchema,
  type BashScriptConfiguration,
} from './bashScriptConfigSchemas'
import type { BashScriptHistoryRecorder } from './bashScriptHistoryRecorder'
import { describeBashScriptProfile } from './bashScriptProfile'
import {
  BASH_SCRIPT_ENDED_STATES,
  type BashScriptEnd,
  type BashScriptRuntime,
  type BashScriptView,
} from './bashScriptRuntimeTypes'
import type { ChromeExtensionConfiguration } from './chromeExtensionConfigSchemas'
import type { ChromeExtensionHistoryRecorder } from './chromeExtensionHistoryRecorder'
import type { ExtensionHistoryIdentity } from './chromeExtensionHistorySink'
import { chromeExtensionLearningMaterialContentSchema } from './chromeExtensionLearningSchemas'
import { describeChromeExtensionProfile } from './chromeExtensionProfile'
import { CONFIGURED_PROFILE } from './configuredProfile'
import type {
  ConfiguredDefinition,
  ConfiguredFactValue,
  ConfiguredDescriptor,
} from './configuredStudySchemas'
import {
  BOOK_INPUT_LIMIT_BYTES,
  BOOK_LIST_LIMIT,
  BOOK_MAX_REVISIONS,
  BOOK_MAX_SOURCES,
  HTTP_BODY_LIMIT_BYTES,
  INVALID_SAVED_STUDY_LIMIT_MESSAGE,
  OPEN_SAVED_REPLAY_HELP,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  ACTIVE_TIMEOUT_MS,
  API_VERSION,
  BUN_TEST_API,
  CHROME_EXTENSION_FAILED_STATE_CODES,
  CHROME_EXTENSION_PROFILE,
  CHROME_EXTENSION_EXPLAIN_REDIRECT,
  EXTENSION_HISTORY_EMPTY_MESSAGE,
  EXTENSION_HISTORY_EMPTY_NEXT,
  EXTENSION_HISTORY_STILL_RECORDING_TEXT,
  EXTENSION_NOT_READY_RECOVERY,
  CHROME_EXTENSION_START_ANSWER_MS,
  CONTINUE_ANSWER_CALL_BUDGET_MS,
  CONTINUE_ANSWER_GRACE_MS,
  ENDED_HISTORY_WAIT_MS,
  MAINTENANCE_INTERVAL_MS,
  MAX_EXPLANATIONS,
  MAX_RUNS,
  MAX_SECRET_EPOCH_RETRIES,
  MAX_UI_TEXT_CHARS,
  MILLISECONDS_PER_SECOND,
  MS_PER_MINUTE,
  EXTENSION_CLICK_ACTION,
  NODE_SERVER_ACTION,
  NODE_SCRIPT_PROFILE,
  NODE_SERVER_PROFILE,
  NODE_TEST_MINIMUM_EXTENSION_VERSION,
  NODE_TEST_PROFILE,
  NODE_TEST_READINESS_NOTE,
  RECORDING_REASON_LIMIT_CHARS,
  OPERATIONS_CONFIG_VERSION,
  REPOSITORY_BROWSER_ACTION,
  REPOSITORY_BROWSER_PROFILE,
  REPOSITORY_OPERATION_ACTION,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  REPOSITORY_INSPECTION_LIMIT,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
  REPOSITORY_SETUP_TIMEOUT_MS,
  RETIRED_PRESENTATION_REFUSAL,
  SAVED_REPLAY_ROUTE,
  SEAL_RETRY_DELAY_MS,
  SELECTABLE_PRESENTATION_MODE,
  PRESENTATION_MODE_IDS,
  STUDY_PRESENTATIONS,
  TRANSIENT_SEAL_ERROR_CODES,
  NODE_SERVER_HISTORY_SEAL_BOUND_MS,
  EXTENSION_HISTORY_SEAL_BOUND_MS,
  EXTENSION_HISTORY_START_BOUND_MS,
  NODE_SERVER_HISTORY_START_BOUND_MS,
  ONE_TIME_RUN_HISTORY_START_BOUND_MS,
  NODE_SCRIPT_LIBRARY_PACKAGE_LIMIT_CHARS,
  RUST_BIN_PROFILE,
  RUST_TEST_PROFILE,
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
  RUN_WAITS_FOR_RELOAD_MESSAGE,
  RUN_WAITS_FOR_RELOAD_RECOVERY,
  RUST_WHOLE_RUN_TIMEOUT_MS,
  SWIFT_TEST_PROFILE,
  SWIFT_WHOLE_RUN_TIMEOUT_MS,
  WHILE_EDITOR_ASKS,
  WHILE_WINDOW_AWAITED,
  WINDOW_AWAITED_MESSAGE,
  PACKAGE_TEST_RUNNER_API,
} from './constants'
import type {
  InstanceId,
  OperationNumber,
  Participant,
  RunId,
  StudyId,
} from './domainTypes'
import {
  BUSY_AWAITING_CONFIRMATION_RECOVERY,
  NodeLearningRevisionChangedError,
  SavedStudyStorageFullError,
  StudyError,
  domainError,
} from './errors'
import type { HistorySealStatus } from './historyStorageDescriptor'
import {
  learningSummarySchema,
  type LearningSummary,
} from './learningSummarySchemas'
import type { LldbRunPause } from './lldbRunTypes'
import {
  isNodeHistoryProfile,
  NODE_HISTORY_PROFILES,
  type NodeHistoryProfile,
  type NodeHistoryRepository,
  type ResolvedNodeHistory,
} from './nodeHistoryRepository'
import {
  nodeScriptConfigSchema,
  type NodeScriptConfiguration,
} from './nodeScriptConfigSchemas'
import type { NodeScriptHistoryRecorder } from './nodeScriptHistoryRecorder'
import { nodeScriptLearningMaterialContentSchema } from './nodeScriptLearningSchemas'
import { describeNodeScriptProfile } from './nodeScriptProfile'
import type { NodeScriptRuntime } from './nodeScriptRuntimeTypes'
import {
  nodeServerConfigSchema,
  type NodeServerConfiguration,
} from './nodeServerConfigSchemas'
import type { NodeServerHistoryRecorder } from './nodeServerHistoryRecorder'
import { nodeServerLearningMaterialContentSchema } from './nodeServerLearningSchemas'
import { describeNodeServerProfile } from './nodeServerProfile'
import {
  nodeTestConfigSchema,
  type NodeTestConfiguration,
} from './nodeTestConfigSchemas'
import { nodeTestLearningMaterialContentSchema } from './nodeTestHistorySchemas'
import type { NodeTestLearningMaterialContent } from './nodeTestHistorySchemas'
import type { NodeTestHistoryStore } from './nodeTestHistoryStore'
import type { NodeTestHistoryWriter } from './nodeTestHistoryWriter'
import { NODE_NATIVE_TEST_API } from './nodeTestNativeConstants'
import type {
  OperationsConfirmationSetting,
  OperationsConfirmationState,
  SavedSessionOperationsQuestion,
} from './operationsConfirmationTypes'
import type { NodeTestSourceStop } from './ownedNodeTestRun'
import { FOLLOWED_TEST_RUNNER_NAMES } from './packageTestRunnerConstants'
import {
  phpTestConfigSchema,
  type PhpTestConfiguration,
} from './phpTestConfigSchemas'
import type { PhpTestHistoryRecorder } from './phpTestHistoryRecorder'
import { describePhpTestProfile } from './phpTestProfile'
import {
  PHP_TEST_ENDED_STATES,
  type PhpTestEnd,
  type PhpTestRuntime,
  type PhpTestView,
} from './phpTestRuntimeTypes'
import type { PlaybackController } from './playbackController'
import type { PlaybackCommand, PlaybackRequest } from './playbackSchemas'
import type {
  PresentationCommand,
  ReturnCurrentCommand,
} from './presentationSchemas'
import type { RecordingSeal } from './recordingSchemas'
import type { RecordingStore, RecordingWriter } from './recordingStore'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import { drawnFigureOf } from './replayFigures/drawnFigureOf'
import { figuresOfSummary } from './replayFigures/figuresOfSummary'
import { keepInspectedNames } from './replayFigures/keepInspectedNames'
import { recordedStopsOfStudy } from './replayFigures/recordedStopsOfStudy'
import type { SavedRecord } from './replayFigures/savedExplainers'
import type { RepositoryBookStore } from './repositoryBook'
import {
  canonicalizePressKeys,
  canonicalizeReverseProxy,
  dropDefaultPackageRoot,
} from './repositoryConfigSchemas'
import type {
  SourceListInput,
  SourceReadInput,
  PublishBookInput,
  OpenBookInput,
} from './repositorySchemas'
import type { RetainedStudy } from './retainedStudySchemas'
import type {
  ChromeExtensionClickAnswer,
  ChromeExtensionRuntime,
  ChromeExtensionView,
  ConfiguredRuntimeView,
  NodeServerRuntime,
  NodeTestRuntime,
  OperationFailure,
  PreparationWait,
  RunPrerequisites,
  RuntimeSnapshot,
  RuntimeView,
  StudyEnvironment,
  StudyRuntime,
} from './runtime'
import type { RecordedEvent } from './runtimeSupport/evidence'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import type {
  SavedSessionStatus,
  SavedSessionStorePort,
} from './runtimeSupport/savedSessionTypes'
import { sha256 } from './runtimeSupport/utils/sha256'
import {
  rustBinConfigSchema,
  type RustBinConfiguration,
} from './rustBinConfigSchemas'
import type { RustBinHistoryRecorder } from './rustBinHistoryRecorder'
import type { RustBinSealCause } from './rustBinHistoryWriter'
import { describeRustBinProfile } from './rustBinProfile'
import {
  RUST_BIN_ENDED_STATES,
  type RustBinEnd,
  type RustBinRuntime,
  type RustBinView,
} from './rustBinRuntimeTypes'
import {
  rustTestConfigSchema,
  type RustTestConfiguration,
} from './rustTestConfigSchemas'
import type { RustTestHistoryRecorder } from './rustTestHistoryRecorder'
import type { RustTestEnd } from './rustTestHistorySchemas'
import { describeRustTestProfile } from './rustTestProfile'
import {
  RUST_TEST_ENDED_STATES,
  type RustTestRuntime,
  type RustTestView,
} from './rustTestRuntimeTypes'
import {
  explainNodeHistorySchema,
  explainSchema,
  startIntentSchema,
  type StartIntent,
  type ActionInput,
  type ContinueInput,
  type ExplainInput,
  type ExplainNodeHistoryInput,
  type RevealInput,
  type RunInput,
  type StartInput,
} from './schemas'
import type { LiveStudy } from './studyModel'
import type { StudyWorkspace } from './studyWorkspace'
import {
  swiftTestConfigSchema,
  type SwiftTestConfiguration,
} from './swiftTestConfigSchemas'
import type { SwiftTestHistoryRecorder } from './swiftTestHistoryRecorder'
import { describeSwiftTestProfile } from './swiftTestProfile'
import {
  SWIFT_TEST_ENDED_STATES,
  type SwiftTestEnd,
  type SwiftTestRuntime,
  type SwiftTestView,
} from './swiftTestRuntimeTypes'
import { assertPlaceholdersDeclared } from './utils/assertPlaceholdersDeclared'
import { assertSavedDeclarationReads } from './utils/assertSavedDeclarationReads'
import { assertViteLibraryNeedsPackageRoot } from './utils/assertViteLibraryNeedsPackageRoot'
import { assertWebpackLibraryNeedsPackageRoot } from './utils/assertWebpackLibraryNeedsPackageRoot'
import { buildRecordingContext } from './utils/buildRecordingContext'
import { canonicalDefinition } from './utils/canonicalDefinition'
import { canonicalPackageRootOfConfiguration } from './utils/canonicalPackageRootOfConfiguration'
import { causeRootsFor } from './utils/causeRootsFor'
import { changeEveryString } from './utils/changeEveryString'
import { configuredStops } from './utils/configuredStops'
import type { BunTestReadiness } from './utils/createBunTestReadinessCheck'
import { createChromeExtensionJournal } from './utils/createChromeExtensionJournal'
import { createNodeServerJournal } from './utils/createNodeServerJournal'
import { createNodeTestJournal } from './utils/createNodeTestJournal'
import { createTypedSecretMask } from './utils/createTypedSecretMask'
import { cutCauseForDisplay } from './utils/cutCauseForDisplay'
import { cutTextToFit } from './utils/cutTextToFit'
import { cutTextToLength } from './utils/cutTextToLength'
import { declaredInspectionsByStop } from './utils/declaredInspectionsByStop'
import { declaredLineIfMoved } from './utils/declaredLineIfMoved'
import { declaredOperationsOf } from './utils/declaredOperationsOf'
import { declaredStopOfSnapshot } from './utils/declaredStopOfSnapshot'
import { describeBoundPlace, type BoundPlace } from './utils/describeBoundPlace'
import { describeMissingBookNode } from './utils/describeMissingBookNode'
import { describeNodeServerConfigurationIssues } from './utils/describeNodeServerConfigurationIssues'
import { describeNodeServerEnd } from './utils/describeNodeServerEnd'
import {
  describeNodeServerFailureLine,
  describeNodeServerOutputLine,
  type NodeServerOutputLine,
} from './utils/describeNodeServerOutputLine'
import { describeNodeTestResult } from './utils/describeNodeTestResult'
import {
  describeOperationFailureDetails,
  describeOperationFailureRecovery,
} from './utils/describeOperationFailureDetails'
import { describeOperationStatus } from './utils/describeOperationStatus'
import { describeRefusedResultStep } from './utils/describeRefusedResultStep'
import { describeServerRenderFailureDetails } from './utils/describeServerRenderFailureDetails'
import {
  describeSignInRequiredDetails,
  type SignInRunFacts,
} from './utils/describeSignInRequiredDetails'
import {
  describeTestRunGaps,
  reasonAfterGaps,
} from './utils/describeTestRunGaps'
import { describeUnconfirmedRequests } from './utils/describeUnconfirmedRequests'
import { effectiveContentTypeOf } from './utils/effectiveContentTypeOf'
import { explainBeforeAnswering } from './utils/explainBeforeAnswering'
import {
  explanationPlace,
  type ExplanationPlace,
} from './utils/explanationPlace'
import { foreignReferenceRefusal } from './utils/foreignReferenceRefusal'
import type { DeclaredInspectionSpec } from './utils/format28Fields'
import type { CodebookDiagnostic } from './utils/formatCodebookDiagnostic'
import {
  fullLibraryMessage,
  type StudyRemovalAvailability,
} from './utils/fullLibraryMessage'
import { hasReferableResult } from './utils/hasReferableResult'
import { historyExclusionReason } from './utils/historyExclusionReason'
import { historyExclusionState } from './utils/historyExclusionState'
import { initialStudyRemovalAvailability } from './utils/initialStudyRemovalAvailability'
import { isDeclaredResultNotSeen } from './utils/isDeclaredResultNotSeen'
import { isPausedAtSnapshot } from './utils/isPausedAtSnapshot'
import { isReportAttributedNodeTestAdapter } from './utils/isReportAttributedNodeTestAdapter'
import { isStudyRemovalExclusion } from './utils/isStudyRemovalExclusion'
import { isTrackedFileBuildFailure } from './utils/isTrackedFileBuildFailure'
import { journaledBindingOfSnapshot } from './utils/journaledBindingOfSnapshot'
import {
  listMissingNodeExplanations,
  type NodeLearningCoverage,
  type NodeLearningExplanationPart,
  type NodeLearningNeeds,
} from './utils/listMissingNodeExplanations'
import type { NodeLearningCapturePart } from './utils/listMissingNodeLearning'
import { listSavedSessionOperations } from './utils/listSavedSessionOperations'
import type { RetryRunnerListingRelease } from './utils/listWithTestRunner'
import type { LldbRunFailureCode } from './utils/lldbRunWords'
import { maskExplanation } from './utils/maskExplanation'
import { maskLearnerSecretData } from './utils/maskLearnerSecretData'
import { maskLearnerSecretJsonText } from './utils/maskLearnerSecretJsonText'
import { maskLearnerSecretText } from './utils/maskLearnerSecretText'
import { nextBashScriptState } from './utils/nextBashScriptState'
import { nextNodeScriptState } from './utils/nextNodeScriptState'
import { nextNodeServerState } from './utils/nextNodeServerState'
import { nextPhpTestState } from './utils/nextPhpTestState'
import { nextRustBinState } from './utils/nextRustBinState'
import { nextRustTestState } from './utils/nextRustTestState'
import { nextSwiftTestState } from './utils/nextSwiftTestState'
import { nodeServerQuestionsOf } from './utils/nodeServerQuestionsOf'
import { nodeServerRequestRefusalOf } from './utils/nodeServerRequestRefusalOf'
import { outputTextOf } from './utils/nodeTestEventDetail'
import { nodeTestResultKind } from './utils/nodeTestResultKind'
import { numberSourceLines } from './utils/numberSourceLines'
import { parseChromeExtensionConfiguration } from './utils/parseChromeExtensionConfiguration'
import {
  explanationRefusalOf,
  parseExplanation,
} from './utils/parseExplanation'
import { pauseLabelOf } from './utils/pauseLabelOf'
import type { NodeTestRunPlan } from './utils/planNodeTestExecution'
import { pointRootStartToPackages } from './utils/pointRootStartToPackages'
import { prepareBashScriptStudy } from './utils/prepareBashScriptStudy'
import { prepareNodeScriptStudy } from './utils/prepareNodeScriptStudy'
import { prepareNodeServerStudy } from './utils/prepareNodeServerStudy'
import { prepareNodeTestStudy } from './utils/prepareNodeTestStudy'
import { preparePhpTestStudy } from './utils/preparePhpTestStudy'
import { prepareRepositoryStudy } from './utils/prepareRepositoryStudy'
import { prepareRustBinStudy } from './utils/prepareRustBinStudy'
import { prepareRustTestStudy } from './utils/prepareRustTestStudy'
import { prepareSwiftTestStudy } from './utils/prepareSwiftTestStudy'
import { presentFieldsOf } from './utils/presentFieldsOf'
import { projectBashScriptState } from './utils/projectBashScriptState'
import { projectBuildAllowanceMs } from './utils/projectBuildAllowanceMs'
import { projectChromeExtensionHistory } from './utils/projectChromeExtensionHistory'
import { projectChromeExtensionState } from './utils/projectChromeExtensionState'
import { projectExplanationReceipt } from './utils/projectExplanationReceipt'
import type { NodeLearningMaterialOfHistory } from './utils/projectNodeLearningSummary'
import { projectNodeScriptState } from './utils/projectNodeScriptState'
import { projectNodeServerHistory } from './utils/projectNodeServerHistory'
import { projectNodeServerState } from './utils/projectNodeServerState'
import {
  projectNodeTestOutcome,
  type NodeTestHistoryState,
} from './utils/projectNodeTestOutcome'
import { projectPageLoadStatus } from './utils/projectPageLoadStatus'
import { projectPhpTestState } from './utils/projectPhpTestState'
import { projectLiveExplanationForOutput } from './utils/projectResourceSecrets'
import { projectRustBinState } from './utils/projectRustBinState'
import { projectRustTestState } from './utils/projectRustTestState'
import { projectSwiftTestState } from './utils/projectSwiftTestState'
import { readerNotFollowingRunRefusal } from './utils/readerNotFollowingRunRefusal'
import { readLibraryPackageName } from './utils/readLibraryPackageName'
import type { RepositoryAdapterReadiness } from './utils/readRepositoryAdapterReadiness'
import { redactExtensionInputs } from './utils/redactExtensionInputs'
import type { PreparedTextState } from './utils/redactPreparedTexts'
import { refusalFailureOf } from './utils/refusalFailureOf'
import { releaseRunnerListings } from './utils/releaseRunnerListings'
import {
  declaredDevServerStartPrerequisites,
  isRootNextStart,
  repositoryBrowserStartPrerequisites,
  selectedNextPackageStartPrerequisites,
  rootStaticPageEntryStartPrerequisites,
  selectedVitePackageStartPrerequisites,
} from './utils/repositoryBrowserStartPrerequisites'
import { resolveCapturedFactPaths } from './utils/resolveCapturedFactPaths'
import {
  applicationFieldsOf,
  releaseFieldsOf,
  sessionFieldsOf,
} from './utils/runResourceFields'
import { sameAcceptedDefinition } from './utils/sameAcceptedDefinition'
import { sanitizeAdapterReadiness } from './utils/sanitizeAdapterReadiness'
import {
  createRootHider,
  sanitizeCause,
  type CauseRoots,
} from './utils/sanitizeCause'
import { sanitizedStack } from './utils/sanitizedStack'
import {
  browserRecordingOf,
  historyOutcomeOf,
  recordedStudyOutcomeOf,
  studyOutcomeOf,
} from './utils/savedStudyOutcomes'
import { secretInputTexts } from './utils/secretInputTexts'
import {
  SecretWriteGate,
  StaleSecretSnapshotError,
} from './utils/secretWriteGate'
import { settledWithin } from './utils/settledWithin'
import { sleepUntilAborted } from './utils/sleepUntilAborted'
import { variablesAt } from './utils/snapshotPaths'
import { snapshotSourceHashes } from './utils/snapshotSourceHashes'
import { sourceRangeOf } from './utils/sourceRangeOf'
import { startBashScriptHistory } from './utils/startBashScriptHistory'
import { startChromeExtensionHistory } from './utils/startChromeExtensionHistory'
import { startNodeScriptHistory } from './utils/startNodeScriptHistory'
import { startNodeServerHistory } from './utils/startNodeServerHistory'
import { startPhpTestHistory } from './utils/startPhpTestHistory'
import { startRustBinHistory } from './utils/startRustBinHistory'
import { startRustTestHistory } from './utils/startRustTestHistory'
import { startSwiftTestHistory } from './utils/startSwiftTestHistory'
import { StorageLockHeldError } from './utils/storageLockHeldError'
import { studyErrorNamingCause } from './utils/studyErrorNamingCause'
import { systemErrorCode } from './utils/systemErrorCode'
import { takesNextClick } from './utils/takesNextClick'
import { testRunnerFields } from './utils/testRunnerFields'
import { testStopNotesOf } from './utils/testStopNotesOf'
import { thrownMessage } from './utils/thrownMessage'
import { typedSoFarOf } from './utils/typedTextWords'
import { waitForNextRunState } from './utils/waitForNextRunState'
import { waitOfRun } from './utils/waitOfRun'
import { waitWithin } from './utils/waitWithin'
import { withApiOutputTail } from './utils/withApiOutputTail'
import { withKnownNodeHistory } from './utils/withKnownNodeHistory'
import { withoutStopIndexes } from './utils/withoutStopIndexes'
import { withRunStartRefusalDetails } from './utils/withRunStartRefusalDetails'
import { withSetupDeadlineSideEffects } from './utils/withSetupDeadlineSideEffects'
import { withTrimmedForm } from './utils/withTrimmedForm'

/** Names the end of a completed run for the chat that continued it: `result` says that Codebook saw the declared result, so a run that ended without it says that instead. @example completedStateOf({ ...view, operations: [{ ...record, state: 'done', afterNotMet: '…' }] }) // => 'result-not-seen' */
function completedStateOf(
  runtime: RuntimeView | undefined,
): 'result' | 'result-not-seen' {
  return runtime && isDeclaredResultNotSeen(runtime)
    ? 'result-not-seen'
    : 'result'
}

/** Lists the declared stops a test run went on without; none for every other run. @example stopsLeftOutOf(record) // => [{ declaredIndex: 1, stop: 'src/slug.ts:9', reason: '…' }] */
function stopsLeftOutOf(
  record: StudyRecord,
): NonNullable<NodeTestRuntime['stopsNotReached']> {
  return record.nodeRun?.stopsNotReached ?? []
}

/** Names an action call for its receipt, so a repeat of the same call after a lost response is told from another call under the same key. @example actionSignature({ key: 'op-2', action: 'repository-operation', correctedSelector: '#q' }) // => '["op-2","repository-operation","#q"]' */
function actionSignature(
  input: Pick<ActionInput, 'key' | 'action' | 'correctedSelector'>,
): string {
  return JSON.stringify([
    input.key,
    input.action,
    ...(input.correctedSelector === undefined ? [] : [input.correctedSelector]),
  ])
}

/** What the run resource tells an agent after the result while no explanation of the run carries a learning summary; `codebook://help/studies` describes the step in the last entry of its sequence. */
const SAVE_LEARNING_SUMMARY_ADVICE =
  "No learning summary is saved for this run yet, so its saved study would have no summary and no sequence. Save one now: call codebook_explain on a committed snapshot of this run with a new key and a complete learningSummary whose final step is observed and cites this resource's terminalReference. The last step of the sequence in codebook://help/studies describes it."

/** The same advice for a run whose resource gives no `terminalReference`: its result has no picture ({@link RESULT_IMAGE_UNAVAILABLE_TEXT}), or the declared result was not seen. */
const SAVE_LEARNING_SUMMARY_WITHOUT_RESULT_ADVICE =
  'No learning summary is saved for this run yet, so its saved study would have no summary and no sequence. Save one now: call codebook_explain on a committed snapshot of this run with a new key and a complete learningSummary. This resource gives no terminalReference, because the declared result was not seen or has no picture; unmetDeclarations says which. Write the final step with evidence unknown and no reference, and say in it what the run shows instead. Do not start a new run for it unasked.'

/** What the run resource tells an agent in place of {@link SAVE_LEARNING_SUMMARY_ADVICE} once the run's explanation keys are spent, because {@link StudyService.explain} refuses every new key then; the refusal of a new key begins with the same budget statement. */
const EXPLANATION_BUDGET_SPENT_ADVICE = `The run's explanation budget (${MAX_EXPLANATIONS} keys) is spent; the saved study will have no learning summary.`

/**
 * Words why a stopped run whose evidence failed takes no further explanation, for the run resource in place of {@link SAVE_LEARNING_SUMMARY_ADVICE} and for {@link StudyService.explain}'s refusal of a new key: the evidence keeps its first failure, so every later write of it fails, also once the disk has room again.
 * @param failure - The evidence's failure ({@link Evidence.failure}), which names the failed write.
 * @returns The sentence that names the failed write, that no key is spent, and what holds of the run.
 * @example
 * failedEvidenceAdvice('Error: ENOSPC: no space left on device, write')
 * // => "No explanation or learning summary can be saved for this run: a write of its evidence failed (Error: ENOSPC: no space left on device, write), …"
 */
function failedEvidenceAdvice(failure: string): string {
  return `No explanation or learning summary can be saved for this run: a write of its evidence failed (${failure}), and every later write of that evidence fails too, also once the cause is fixed. Codebook refuses a new explanation key for this run without spending it. What the run recorded until then holds: its result, its snapshots and the explanations saved before the failure; its saved study will have no learning summary. A new run can save one.`
}

/**
 * Chooses what the run resource says under `saveLearningSummary`, for {@link StudyService.state} each time the resource is read.
 * @param lacksLearningSummary - Whether the released run went to its end and no saved explanation carries a learning summary.
 * @param explanationBudgetSpent - Whether {@link StudyService.explain} accepts no new key for the run.
 * @param hasCitableResult - Whether the run resource gives a `terminalReference` a summary can cite.
 * @param isSavingLearningSummary - Whether an accepted key's explanation that carries a learning summary is still being saved. The budget counts a key when it is reserved, so the last key can be spent while its summary is on its way.
 * @param evidenceFailure - The failure of the stopped run's evidence, which refuses every further explanation ({@link StudyService.stoppedRunEvidenceFailure}); `undefined` while its evidence writes.
 * @returns
 * - `undefined` for a run that lacks no learning summary
 * - {@link failedEvidenceAdvice} for a stopped run whose evidence failed: explain refuses a new key, so the step is not offered
 * - {@link SAVE_LEARNING_SUMMARY_ADVICE}, or {@link SAVE_LEARNING_SUMMARY_WITHOUT_RESULT_ADVICE}, while explain still accepts a new key
 * - `undefined` once it does not, while a learning summary is still being saved: whether the study gets one is not known yet
 * - {@link EXPLANATION_BUDGET_SPENT_ADVICE} once the budget is spent and no summary is on its way
 * @example
 * learningSummaryAdvice(true, false, true, false, undefined) // => SAVE_LEARNING_SUMMARY_ADVICE
 * learningSummaryAdvice(true, false, true, false, 'Error: ENOSPC: no space left on device, write') // => failedEvidenceAdvice of that failure
 * learningSummaryAdvice(true, true, true, true, undefined)   // => undefined
 * learningSummaryAdvice(false, true, true, false, undefined) // => undefined
 */
function learningSummaryAdvice(
  lacksLearningSummary: boolean,
  explanationBudgetSpent: boolean,
  hasCitableResult: boolean,
  isSavingLearningSummary: boolean,
  evidenceFailure: string | undefined,
): string | undefined {
  if (!lacksLearningSummary) return undefined
  // A new key would fail at the same failed evidence: the run's own advice replaces the step.
  if (evidenceFailure !== undefined)
    return failedEvidenceAdvice(evidenceFailure)
  if (!explanationBudgetSpent)
    return hasCitableResult
      ? SAVE_LEARNING_SUMMARY_ADVICE
      : SAVE_LEARNING_SUMMARY_WITHOUT_RESULT_ADVICE
  return isSavingLearningSummary ? undefined : EXPLANATION_BUDGET_SPENT_ADVICE
}

export interface Explanation {
  id: string
  instanceId: InstanceId
  runId: RunId
  snapshotUri: string
  sourceHash: string
  capturedFacts: { path: string; value: ConfiguredFactValue }[]
  /** Codebook's own place of the stop, present when the debugger bound it on another line than declared; taken from the snapshot and the declared stop, never from {@link Explanation.agentInterpretation}. */
  boundPlace?: ExplanationPlace
  learningSummary?: LearningSummary
  /** The records of the figures {@link Explanation.learningSummary} is saved with ({@link figuresOfSummary}). */
  explainers?: readonly SavedRecord[]
  agentInterpretation: string
  createdAt: string
  learnerUnderstandingChanged: false
}
/** What `codebook_explain` answers: where the committed explanation is read, and the captured keys it was saved under (a path sent without its prefix appears here with it). */
interface ExplanationReceipt {
  explanationUri: string
  valuePaths: string[]
  /** What each figure of the saved learning summary now shows, so that the chat checks its words against the recorded values. */
  explainers?: ReturnType<typeof drawnFigureOf>[]
}
/** The run and the declared request its next `http-request` sends. */
type NextNodeServerRequest = {
  run: NodeServerRuntime
  configuration: NodeServerConfiguration
  /** The request's place in the declaration, from 1. */
  number: number
}
/** What the service keeps of a node-server run beside the fields every run has. */
interface NodeServerRecordState {
  run?: NodeServerRuntime
  /** The declaration with its hash and the pinned article node, once the preparation pinned the cited sources. */
  prepared?: {
    configuration: NodeServerConfiguration
    configurationHash: string
    descriptor: ConfiguredDescriptor
  }
  /** The key of the request that went to the server last; once no declared request is left, another key is refused as `REQUEST_ALREADY_SENT`. */
  sentKey?: string
  /** The request being confirmed by the learner or handed to the run, so a repeat of its key joins it and another key waits for it. */
  pendingRequest?: {
    key: string
    signature: string
    result: Promise<NonNullable<StudyRecord['action']>['receipt']>
  }
  /** Whether the editor asks the learner to confirm the request, or for the sign-in password. */
  isAsking?: boolean
  /** Whether the learner confirmed the whole list of a run with several requests, so no later one asks again. */
  hasConfirmedList?: boolean
  /** Stops listening to the run's changes once the run is released. */
  subscription?: { dispose(): void }
  /** The failures already written to the Output channel (by code), so one failure is written once. */
  loggedFailures: Set<string>
  /** The service's own terminal cause of the run's end (the whole-run deadline), which is not the run's `runFailure`; the history's seal reads it beside the run's failure, and never reads the stale `record.error`. */
  terminalFailure?: StudyError
  /** The run's history, from before its launch to its seal; absent when none could start ({@link historyUnavailable}). */
  history?: NodeServerHistoryRecorder
  /** Why the run has no history (storage unavailable, a full store, a refused or slow start), shown beside the run's state and answered by Save; the live run goes on. */
  historyUnavailable?: string
}
/** What the service keeps of a run under `codebook-lldb` (rust-test, rust-bin, swift-test), `codebook-bash` (bash-script) or `codebook-php` (php-test) beside the fields every run has. */
interface LldbRecordState<Run, Configuration, Recorder> {
  run?: Run
  /** The configuration with its hash and the pinned article node, once the preparation pinned the cited sources. */
  prepared?: {
    configuration: Configuration
    configurationHash: string
    descriptor: ConfiguredDescriptor
  }
  /** Stops listening to the run's changes once the run is released. */
  subscription?: { dispose(): void }
  /** The failures already written to the Output channel (by code), so one failure is written once. */
  loggedFailures: Set<string>
  /** The service's own terminal cause of the run's end (the whole-run deadline), which is not the run's `runFailure`; the history's seal reads it, and never reads the stale `record.error`. */
  terminalFailure?: StudyError
  /** The run's history, to its seal; a rust-test run's starts before Cargo plans, the other two's after the learner confirmed. Absent when none could start ({@link historyUnavailable}). */
  history?: Recorder
  /** Why the run has no history (storage unavailable, a full store, a refused or slow start), shown beside the run's state and answered by Save; the live run goes on. */
  historyUnavailable?: string
}
type RustBinRecordState = LldbRecordState<
  RustBinRuntime,
  RustBinConfiguration,
  RustBinHistoryRecorder
>
type RustTestRecordState = LldbRecordState<
  RustTestRuntime,
  RustTestConfiguration,
  RustTestHistoryRecorder
>
type SwiftTestRecordState = LldbRecordState<
  SwiftTestRuntime,
  SwiftTestConfiguration,
  SwiftTestHistoryRecorder
>

type BashScriptRecordState = LldbRecordState<
  BashScriptRuntime,
  BashScriptConfiguration,
  BashScriptHistoryRecorder
>

type PhpTestRecordState = LldbRecordState<
  PhpTestRuntime,
  PhpTestConfiguration,
  PhpTestHistoryRecorder
>
/** What the service keeps of a node-script run beside the fields every run has. */
interface NodeScriptRecordState {
  run?: NodeScriptRuntime
  /** The configuration with its hash and the pinned article node, once the preparation pinned the cited sources. */
  prepared?: {
    configuration: NodeScriptConfiguration
    configurationHash: string
    descriptor: ConfiguredDescriptor
  }
  /** Stops listening to the run's changes once the run is released. */
  subscription?: { dispose(): void }
  /** The failures already written to the Output channel (by code), so one failure is written once. */
  loggedFailures: Set<string>
  /** The service's own terminal cause of the run's end, read by the history's seal. */
  terminalFailure?: StudyError
  /** The run's history, from before its launch to its seal; absent when none could start ({@link historyUnavailable}). */
  history?: NodeScriptHistoryRecorder
  /** Why the run has no history (storage unavailable, a full store, a refused or slow start); the live run goes on. */
  historyUnavailable?: string
}
/** What the service keeps of a chrome-extension run beside the fields every run has (Cycle 0061 pt2). */
interface ChromeExtensionRecordState {
  run?: ChromeExtensionRuntime
  /** The declaration with its hash, once `codebook_start` parsed it. */
  prepared?: {
    configuration: ChromeExtensionConfiguration
    configurationHash: string
    acknowledgedPermissions: readonly string[]
  }
  /** Each `extension-click` key with its arguments' signature and its result, bound to its click at admission, so a repeat joins or replays it before any state check (DXR3). */
  clicks: Map<
    string,
    {
      signature: string
      result: Promise<NonNullable<StudyRecord['action']>['receipt']>
    }
  >
  /** Whether the run waits for its editor window to come to the front, where alone the editor shows the extension. */
  awaitsWindow?: boolean
  /** Whether an input box asks the learner for a value of the extension's storage. */
  isAsking?: boolean
  /** Let each `codebook_start` that waits answer when that wait begins, or at a stop of the opening: the run waits only a minute, and the chat has to tell the learner in time. A start that is sent again waits beside the first one. */
  answerStart: Set<() => void>
  /** Stops listening to the run's changes once the run is released. */
  subscription?: { dispose(): void }
  /** The run's history, from its resolved declaration to its seal; absent when none could start ({@link historyUnavailable}). */
  history?: ChromeExtensionHistoryRecorder
  /** Why the run has no history (storage unavailable, a full library, a refused or slow start); the live run goes on unrecorded. */
  historyUnavailable?: string
}
/** A chrome-extension run's record with its extension state, as the narrowing {@link isChromeExtensionRecord} gives. */
type ChromeExtensionStudyRecord = StudyRecord & {
  profile: typeof CHROME_EXTENSION_PROFILE
  chromeExtension: ChromeExtensionRecordState
}
/** A node-script run's record with its script state, as the narrowing {@link isNodeScriptRecord} gives. */
type NodeScriptStudyRecord = StudyRecord & {
  profile: typeof NODE_SCRIPT_PROFILE
  nodeScript: NodeScriptRecordState
}
/** A rust-test run's record with its run state, as the narrowing {@link isRustTestRecord} gives. */
type RustTestStudyRecord = StudyRecord & {
  profile: typeof RUST_TEST_PROFILE
  rustTest: RustTestRecordState
}
/** A `rust-bin` run's record narrowed with its run state. */
type RustBinStudyRecord = StudyRecord & {
  profile: typeof RUST_BIN_PROFILE
  rustBin: RustBinRecordState
}
/** A `swift-test` run's record narrowed with its run state. */
type SwiftTestStudyRecord = StudyRecord & {
  profile: typeof SWIFT_TEST_PROFILE
  swiftTest: SwiftTestRecordState
}

/** A `bash-script` run's record narrowed with its run state. */
type BashScriptStudyRecord = StudyRecord & {
  profile: typeof BASH_SCRIPT_PROFILE
  bashScript: BashScriptRecordState
}

/** A `php-test` run's record narrowed with its run state. */
type PhpTestStudyRecord = StudyRecord & {
  profile: typeof PHP_TEST_PROFILE
  phpTest: PhpTestRecordState
}
/** A node-server run's record with its server state, as the narrowing {@link isNodeServerRecord} gives. */
type NodeServerStudyRecord = StudyRecord & {
  profile: typeof NODE_SERVER_PROFILE
  nodeServer: NodeServerRecordState
}
export type StudyRecord = StudyRecordState &
  StartIntent & {
    definition?: ConfiguredDefinition
    nodePrepared?: {
      configuration: NodeTestConfiguration
      configurationHash: string
      descriptor: ConfiguredDescriptor
      /** The plan of the pre-history check ({@link StudyEnvironment.checkNodeTestFiles}), kept outside `configuration` so `configurationHash` stays the agent's; the manifest names its facts. */
      execution?: NodeTestRunPlan
    }
    nodeServer?: NodeServerRecordState
    nodeScript?: NodeScriptRecordState
    rustTest?: RustTestRecordState
    rustBin?: RustBinRecordState
    swiftTest?: SwiftTestRecordState
    bashScript?: BashScriptRecordState
    phpTest?: PhpTestRecordState
    chromeExtension?: ChromeExtensionRecordState
  }
/**
 * Why the reader must not checkpoint a retained run and why its state reports no saved history.
 * - `awaiting-admission`: the study library has not answered yet whether it can keep this run's study.
 * - `refused-at-admission`: the library was full or its limit setting invalid, so the run never started.
 * - `refused-at-preparation`: a node-test run whose preparation refused it before its history began (a changed source or test file, a path that is not a file, a missing prerequisite), so nothing was recorded and its slot and start key are free.
 * - `stopped-before-history`: a learner's stop (or a stop of the window) ended a node-test run before its history began, so nothing was recorded; its slot is free, but its start key stays with it, so a repeat under the same key replays the receipt.
 * - `removed-by-learner`: the learner moved the run's saved study to the system Trash with this window's delete.
 * - `left-saved-studies`: the learner deleted the run's non-browser replay with this window's delete: its folder left Saved studies, and the system Trash has not taken it (its move is under way, or was refused).
 * - `archive-removed`: the run's saved study left the library without a removal of this window, so its archive is gone: its files were removed by hand (a window without a Trash offers nothing else), or another window removed it.
 */
export type HistoryExclusion =
  | 'awaiting-admission'
  | 'refused-at-admission'
  | 'refused-at-preparation'
  | 'stopped-before-history'
  | StudyRemovalExclusion
/** The exclusions that say a run's saved study was removed; each has its own sentence for the agent that reads the run, see {@link historyExclusionReason}. */
export type StudyRemovalExclusion =
  'removed-by-learner' | 'left-saved-studies' | 'archive-removed'
/** Where a version 3 run stands on the saved-session confirmation, plus the bookkeeping of the dialog and its notice. */
type OperationsConfirmation = {
  state: OperationsConfirmationState
  setting?: OperationsConfirmationSetting
  /** Identifies the dialog being asked now; a late answer of an older dialog never matches it (ENG-6). */
  token?: string
  /** True while a dialog (the first ask or a Review again) is open and awaited. */
  isAsking: boolean
  /** True while the "Operations not confirmed" notice is on screen, so a refused retry shows no second one. */
  isNoticeShown: boolean
}
interface StudyRecordState {
  id: RunId
  signature: string
  createdAt: number
  deadlineAt: number
  cancellation: AbortController
  runtime?: StudyRuntime
  prepared: boolean
  preparation: Promise<void>
  stopping: boolean
  stopped: boolean
  /** The evidence's failure when the run's release ended ({@link StudyService.stopRecord}), the one {@link StudyService.state} reads for a stopped run: a write that fails later, such as an explanation saved after the end, is no failure of the run (Cycle 0046 row 699). */
  evidenceFailureAtStop?: string
  /** How each prepared text was resolved when the first checkpoint or evidence write used the canonical configuration (ENG-3); every later stored or hashed form uses these, so a text unresolved then stays masked and the configuration hash never changes. */
  canonicalTextStates?: (PreparedTextState | undefined)[]
  stopPromise?: Promise<void>
  cleanupError?: StudyError
  error?: StudyError
  /** What the run's error was made of, when a write's raw failure or the release's became its cause ({@link StudyService.writeFailureError}, {@link StudyService.stopRecord}), the runtime's own failed write in a preparation among them ({@link StudyService.preparationError}, row 724): {@link StudyService.excludeHistory} words it again once the study turns out removed, so the raw failure's storage path goes from every reader (Cycle 0046 row 700). */
  errorSource?:
    { kind: 'write'; message: string; failure: string } | { kind: 'release' }
  /** What the run's last release threw as it threw it, before {@link StudyService.releaseFailure} worded it, for {@link StudyService.excludeHistory} (row 700). */
  releaseError?: unknown
  action?: {
    signature: string
    /** `operationIndex` and `accepted` are the acceptance receipt of a version 3 operation (1-based index). */
    receipt: {
      operationId: string
      runUri: string
      key: string
      operationIndex?: OperationNumber
      accepted?: true
    }
  }
  actions: Map<string, NonNullable<StudyRecord['action']>>
  /** The learner question a version 3 operation is waiting on (a `secret: "ask-learner"` operation): a repeat of its key joins it, any other key answers `BUSY`. */
  operationAsk?: {
    key: string
    signature: string
    /** Which question the learner is asked: the secret's input box or the saved-session operations dialog. */
    question: 'secret' | 'saved-session-operations'
    result: Promise<NonNullable<StudyRecord['action']>['receipt']>
  }
  /** The saved-session confirmation of a version 3 run (X1), created the first time the run is observed with its session decided; a mid-run change of the learner's setting applies to the next run. */
  operationsConfirmation?: OperationsConfirmation
  explanations: Map<string, Explanation>
  explanationKeys: Map<
    string,
    {
      signature: string
      result: Promise<ExplanationReceipt>
      /** Set while the key's explanation carries a learning summary and is still being saved: until its save ends, nobody can say whether the study gets a summary. */
      isSavingLearningSummary?: boolean
      /** The explanation itself, from its acceptance on and unless its save fails: a later learning summary keeps the figures of this one, also when it is sent while this one is being saved. */
      explanation?: Explanation
    }
  >
  sourceReveals: Set<Promise<void>>
  historyReceipt?: {
    revision: number
    signature: string
    status: 'pending' | 'saved' | 'failed'
    reason?: string
  }
  historyExcluded?: HistoryExclusion
  /** `true` only when the run did not start because the shared study library was full or `codebook.savedStudyLimit` was invalid; never set for unrelated admission or preparation refusals such as `PRESENTATION_UNAVAILABLE`. */
  refusedForCapacity?: boolean
  /** Counts the {@link StudyService.withEvidenceHeld} calls in progress while the reader moves this run's saved study, so no explanation is written into the evidence directory on its way to the Trash until the last one ends. */
  evidenceHolds?: number
  recording?: RecordingWriter
  recordingEndMs?: number
  recordingSeal?: RecordingSeal
  recordingFailure?: string
  recordingReceipt?: {
    signature: string
    historyRevision: number
    status: 'pending' | 'saved' | 'failed'
    contextHash?: string
    studyHash?: string
    reason?: string
  }
  nodeRun?: NodeTestRuntime
  nodeStops?: NodeTestSourceStop[]
  nodeEvents?: { sequence: number; type: string; detail?: unknown }[]
  /** Root listings of the pre-history check whose process group could not be confirmed as ended, each with the retry that releases it: {@link StudyService.stopRecord} runs them, and the run reads stopped only once every one succeeded, so no next start runs beside a listing that may still run. */
  unreleasedListings?: RetryRunnerListingRelease[]
  nodeResult?: Awaited<ReturnType<NodeTestRuntime['complete']>>
  nodePhase?: 'preparing' | 'paused' | 'advancing' | 'completed' | 'failed'
  nodeHistoryWriter?: NodeTestHistoryWriter
  nodeHistoryStatus?: 'recording' | 'complete' | 'partial' | 'failed'
  /** Why the test history could not be sealed, sanitized when it was assigned ({@link sanitizeCause}). */
  nodeHistoryFailure?: string
  /** Why a sealed partial test history ended, sanitized when it was assigned; the run resource's `recording.reason`. */
  nodeHistoryReason?: string
  /** The SHA-256 of the sealed test journal ({@link NodeTestHistoryWriter.finish}); the run resource's `recording.contextHash`. */
  nodeHistoryHash?: string
  /** How many entries the sealed test journal holds ({@link NodeTestHistoryWriter.entryCount}); a sealed history without one has nothing to replay. */
  nodeHistoryEntryCount?: number
  /** The test run's continuation in flight ({@link StudyService.continue}); a stop settles it, with its journal writes, before it seals the history. */
  nodeContinuation?: Promise<void>
  /** The learning material this window last saved for the run's history, so the seal counts it when it came first. */
  nodeLearningMaterial?: {
    revision: number
    content: NodeTestLearningMaterialContent
  }
  /** The run's learning coverage, cached at the seal and after each saved material, so {@link StudyService.state} reads it without a store read (EN2). */
  nodeLearning?: {
    needs: NodeLearningNeeds
    materialRevision: number
    missing: NodeLearningExplanationPart[]
    coverage: NodeLearningCoverage
    /** The recorded evidence the sealed journal lacks, which no explanation can add and which makes Save read partially saved; `undefined` while the journal could not be read, which supports no claim of saved learning. */
    captureMissing?: NodeLearningCapturePart[]
  }
  /** Why a browser recording's finish or read-back failed at the run's stop, sanitized when it was assigned; a `codebook_stop` of the run answers `HISTORY_SEAL_FAILED` with it. */
  recordingSealFailure?: string
}

/** The profiles a start can name, in the order the refusal lists them. */
const SUPPORTED_PROFILES: readonly string[] = [
  REPOSITORY_BROWSER_PROFILE,
  NODE_TEST_PROFILE,
  NODE_SERVER_PROFILE,
  NODE_SCRIPT_PROFILE,
  CHROME_EXTENSION_PROFILE,
  RUST_TEST_PROFILE,
  RUST_BIN_PROFILE,
  SWIFT_TEST_PROFILE,
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
]

/** The profiles whose run writes a history journal of its own, where a browser run keeps a study. */
const PROFILES_WITH_OWN_HISTORY: ReadonlySet<string> = new Set([
  NODE_TEST_PROFILE,
  NODE_SERVER_PROFILE,
  NODE_SCRIPT_PROFILE,
  CHROME_EXTENSION_PROFILE,
  RUST_TEST_PROFILE,
  RUST_BIN_PROFILE,
  SWIFT_TEST_PROFILE,
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
])

/** The profiles whose declaration the tool boundary takes as any object, each with the schema {@link StudyService.start} parses it with, so a refusal lists every violation and names the profile's help (D4). */
const SERVICE_PARSED_DECLARATIONS = {
  [NODE_SERVER_PROFILE]: nodeServerConfigSchema,
  [NODE_SCRIPT_PROFILE]: nodeScriptConfigSchema,
  [RUST_TEST_PROFILE]: rustTestConfigSchema,
  [RUST_BIN_PROFILE]: rustBinConfigSchema,
  [SWIFT_TEST_PROFILE]: swiftTestConfigSchema,
  [BASH_SCRIPT_PROFILE]: bashScriptConfigSchema,
  [PHP_TEST_PROFILE]: phpTestConfigSchema,
}

/** Gives what the actions of an extension run typed into fields that take a secret; nothing before its preparation. Called by {@link StudyService.explainNodeHistory}, and as the service forgets a run. @example typedSecretsOf(record) // => ['hunter2'] */
function typedSecretsOf({ chromeExtension }: StudyRecord): string[] {
  return secretInputTexts(
    chromeExtension?.prepared?.configuration.clicks ?? [],
    chromeExtension?.run?.view().inputStates ?? [],
  )
}

/**
 * Says whether a start names a profile whose declaration the service parses itself ({@link SERVICE_PARSED_DECLARATIONS}).
 * @param profile - The profile the start names.
 * @returns `true` for node-server, node-script and rust-test; `false` for every other profile.
 * @example hasServiceParsedDeclaration('rust-test') // => true
 */
function hasServiceParsedDeclaration(
  profile: string,
): profile is keyof typeof SERVICE_PARSED_DECLARATIONS {
  return Object.hasOwn(SERVICE_PARSED_DECLARATIONS, profile)
}

/**
 * Says whether a run's history can be saved and nobody explained it yet, for the server and the script runs.
 * A history still recording, or one that failed, offers no Save; a sealed one whose summary cannot be read is not known to be explained.
 * @param history - The run's history; none before it was opened.
 * @returns `true` for a sealed history without a saved explanation.
 * @example isSealedUnexplained({ status: 'sealed' }) // => true
 */
function isSealedUnexplained(
  history:
    | { status: string; sealed?: { summary?: { learningCoverage?: string } } }
    | undefined,
): boolean {
  return (
    history?.status === 'sealed' &&
    history.sealed?.summary?.learningCoverage !== 'saved'
  )
}

/**
 * Gives the fields a new run's record starts with because it is a node-server run: its events and its server state.
 * @param profile - The profile of the start.
 * @returns The fields for a node-server run; none for another profile.
 * @example nodeServerRecordFields('node-server').nodeEvents // => []
 */
function nodeServerRecordFields(profile: string) {
  return profile === NODE_SERVER_PROFILE
    ? {
        nodeEvents: [],
        nodeServer: { loggedFailures: new Set<string>() },
      }
    : {}
}

/**
 * Narrows a run's record to a node-server run, for the code paths that exist only for that profile.
 * @param record - Any run's record.
 * @returns `true` for a record of the node-server profile, which always holds its server state.
 * @example if (isNodeServerRecord(record)) record.nodeServer.run?.view()
 */
function isNodeServerRecord(
  record: StudyRecord,
): record is NodeServerStudyRecord {
  return (
    record.profile === NODE_SERVER_PROFILE && record.nodeServer !== undefined
  )
}

/**
 * Names the test runner's report in a `node-test` completion error.
 * Triggered by {@link StudyService} when formatting missing or refused test report diagnostics; omitted adapters default to Vitest.
 *
 * @param adapter - Declared `node-test` adapter, or `undefined` when omitted (Vitest default).
 * @returns Human-readable report label for the runner.
 * @example
 * ```ts
 * nodeTestReportLabel('node-native') // => "Node's test report"
 * nodeTestReportLabel(undefined)     // => "Vitest's test report"
 * ```
 */
function nodeTestReportLabel(
  adapter: NodeTestConfiguration['adapter'] | undefined,
): string {
  const runnerNames = {
    'vitest-node': 'Vitest',
    'bun-test': 'Bun',
    ...FOLLOWED_TEST_RUNNER_NAMES,
  }
  return `${runnerNames[adapter ?? 'vitest-node']}'s test report`
}

/**
 * Returns `{ argCount }` for a `node-script` history header when bounded CLI `args` are declared, or `{}` when omitted/empty so plain runs keep history format 1/2.
 * Triggered by {@link StudyService.beginNodeScriptHistory} when constructing the persisted header without storing raw argument values.
 *
 * @param args - Declared script CLI arguments, or `undefined` when omitted.
 * @returns `{ argCount }` when non-empty, otherwise `{}`.
 * @example
 * ```ts
 * nodeScriptArgCountField(['--check']) // => { argCount: 1 }
 * nodeScriptArgCountField(undefined)   // => {}
 * ```
 */
function nodeScriptArgCountField(
  args: readonly string[] | undefined,
): { argCount: number } | Record<string, never> {
  return args && args.length > 0 ? { argCount: args.length } : {}
}

/**
 * Builds the optional `library` header field for a `node-script` history run when the configuration declares a workspace library.
 * Called by {@link StudyService.beginNodeScriptHistory} after reading the library package name.
 * @param declaredLibrary - Declared library configuration, if any.
 * @param libraryName - Resolved npm package name, or `undefined` to fall back to the bounded `packageRoot`.
 * @returns
 * - `{ library }` when `declaredLibrary` is present
 * - `{}` when no workspace library is declared
 * @example
 * nodeScriptHistoryLibraryField({ packageRoot: 'packages/lib' }, '@demo/lib')
 * // => { library: { package: '@demo/lib', packageRoot: 'packages/lib' } }
 */
function nodeScriptHistoryLibraryField(
  declaredLibrary: NodeScriptConfiguration['library'],
  libraryName: string | undefined,
):
  | { library: { package: string; packageRoot: string } }
  | Record<string, never> {
  if (!declaredLibrary) return {}
  return {
    library: {
      // A folder standing in for an unreadable name is cut to the header's package bound, so the strict header still parses.
      package:
        libraryName ??
        cutTextToLength(
          declaredLibrary.packageRoot,
          NODE_SCRIPT_LIBRARY_PACKAGE_LIMIT_CHARS,
        ),
      packageRoot: declaredLibrary.packageRoot,
    },
  }
}

/**
 * Gives the fields a new run's record starts with because it is a node-script run: its events and its script state.
 * @param profile - The profile of the start.
 * @returns The fields for a node-script run; none for another profile.
 * @example nodeScriptRecordFields('node-script').nodeEvents // => []
 */
function nodeScriptRecordFields(profile: string) {
  return profile === NODE_SCRIPT_PROFILE
    ? {
        nodeEvents: [],
        nodeScript: { loggedFailures: new Set<string>() },
      }
    : {}
}

/**
 * Narrows a run's record to a node-script run, for the code paths that exist only for that profile.
 * @param record - Any run's record.
 * @returns `true` for a record of the node-script profile, which always holds its script state.
 * @example if (isNodeScriptRecord(record)) record.nodeScript.run?.view()
 */
function isNodeScriptRecord(
  record: StudyRecord,
): record is NodeScriptStudyRecord {
  return (
    record.profile === NODE_SCRIPT_PROFILE && record.nodeScript !== undefined
  )
}

/**
 * Gives the fields a new run's record starts with because it is a rust-test run: its journal and its run state.
 * @param profile - The profile of the start.
 * @returns The fields for a rust-test run; none for another profile.
 * @example rustTestRecordFields('rust-test').nodeEvents // => []
 */
function rustTestRecordFields(profile: string) {
  return profile === RUST_TEST_PROFILE
    ? {
        nodeEvents: [],
        rustTest: { loggedFailures: new Set<string>() },
      }
    : {}
}

/**
 * Narrows a run's record to a rust-test run, for the code paths that exist only for that profile.
 * @param record - Any run's record.
 * @returns `true` for a record of the rust-test profile, which always holds its run state.
 * @example if (isRustTestRecord(record)) record.rustTest.run?.view()
 */
function isRustTestRecord(record: StudyRecord): record is RustTestStudyRecord {
  return record.profile === RUST_TEST_PROFILE && record.rustTest !== undefined
}

/** Gives the fields a new run's record starts with because it is a `rust-bin` run. */
function rustBinRecordFields(profile: string) {
  return profile === RUST_BIN_PROFILE
    ? {
        nodeEvents: [],
        rustBin: { loggedFailures: new Set<string>() },
      }
    : {}
}

/** Gives the fields a new run's record starts with because it is a `swift-test` run. */
function swiftTestRecordFields(profile: string) {
  return profile === SWIFT_TEST_PROFILE
    ? {
        nodeEvents: [],
        swiftTest: { loggedFailures: new Set<string>() },
      }
    : {}
}

/** Gives the fields a new run's record starts with because it is a `bash-script` run. */
function bashScriptRecordFields(profile: string) {
  return profile === BASH_SCRIPT_PROFILE
    ? {
        nodeEvents: [],
        bashScript: { loggedFailures: new Set<string>() },
      }
    : {}
}

/** Gives the fields a new run's record starts with because it is a `php-test` run. */
function phpTestRecordFields(profile: string) {
  return profile === PHP_TEST_PROFILE
    ? {
        nodeEvents: [],
        phpTest: { loggedFailures: new Set<string>() },
      }
    : {}
}

/** Narrows a run's record to a `rust-bin` run. */
function isRustBinRecord(record: StudyRecord): record is RustBinStudyRecord {
  return record.profile === RUST_BIN_PROFILE && record.rustBin !== undefined
}

/** Narrows a run's record to a `swift-test` run. */
function isSwiftTestRecord(
  record: StudyRecord,
): record is SwiftTestStudyRecord {
  return record.profile === SWIFT_TEST_PROFILE && record.swiftTest !== undefined
}

/** Narrows a run's record to a `bash-script` run. */
function isBashScriptRecord(
  record: StudyRecord,
): record is BashScriptStudyRecord {
  return (
    record.profile === BASH_SCRIPT_PROFILE && record.bashScript !== undefined
  )
}

/** Narrows a run's record to a `php-test` run. */
function isPhpTestRecord(record: StudyRecord): record is PhpTestStudyRecord {
  return record.profile === PHP_TEST_PROFILE && record.phpTest !== undefined
}

/** A history whose run is closed by one `end` and whose learning steps cite its stops, its outputs and that end: a node-script, rust-test, rust-bin, swift-test, bash-script or php-test history. */
type EndClosedHistory = Extract<
  ResolvedNodeHistory,
  {
    profile:
      | typeof NODE_SCRIPT_PROFILE
      | typeof RUST_TEST_PROFILE
      | typeof RUST_BIN_PROFILE
      | typeof SWIFT_TEST_PROFILE
      | typeof BASH_SCRIPT_PROFILE
      | typeof PHP_TEST_PROFILE
  }
>

/** What a refusal calls each such history's run. */
const END_CLOSED_SUBJECTS: Readonly<
  Record<EndClosedHistory['profile'], string>
> = {
  [NODE_SCRIPT_PROFILE]: 'script',
  [RUST_TEST_PROFILE]: 'Rust test',
  [RUST_BIN_PROFILE]: 'Rust binary',
  [SWIFT_TEST_PROFILE]: 'Swift test',
  [BASH_SCRIPT_PROFILE]: 'Bash script',
  [PHP_TEST_PROFILE]: 'PHP test',
}

/**
 * Tells whether a resolved history is one {@link StudyService.saveEndClosedLearning} saves, so {@link StudyService.explainNodeHistory} enters one path for script, Rust test and Rust binary profiles.
 * @param resolved - What {@link NodeHistoryRepository.resolve} gave for the study id, or `undefined` for an id no store holds.
 * @returns `true` for a node-script, rust-test or rust-bin history.
 * @example isEndClosedHistory(repository.resolve(studyId)) // => true for a Rust binary history
 */
function isEndClosedHistory(
  resolved: ResolvedNodeHistory | undefined,
): resolved is EndClosedHistory {
  // The profiles a refusal has a word for are the ones that are saved this way.
  return (
    resolved !== undefined &&
    Object.hasOwn(END_CLOSED_SUBJECTS, resolved.profile)
  )
}

/**
 * Parses the learning content of a history closed by one `end` with the script's material schema; a step citing an entry kind such a history cannot hold (a node-test `result`) is refused as `INVALID_REFERENCE`, as a citation of another sequence is.
 * Called by {@link StudyService.saveEndClosedLearning} inside its known-history check, so an unknown id still answers `NOT_FOUND` first.
 * @param content - The authored content, not yet parsed.
 * @param profile - The history's profile, which names it in the refusal.
 * @returns The parsed content.
 * @throws `INVALID_REFERENCE` for a foreign reference ({@link foreignReferenceRefusal}) and for any other issue ({@link explanationRefusalOf}).
 * @example parseEndClosedContent(content, 'rust-test').steps.length // => 4
 */
function parseEndClosedContent(
  content: unknown,
  profile: EndClosedHistory['profile'],
) {
  const parsed = nodeScriptLearningMaterialContentSchema.safeParse(content)
  if (parsed.success) return parsed.data
  throw (
    foreignReferenceRefusal(parsed.error, END_CLOSED_SUBJECTS[profile]) ??
    explanationRefusalOf(parsed.error)
  )
}

/**
 * Reduces the run's failure the service holds to what a rust-test history's seal may be told: the error's code and its `details.reason` when that is a word; the history keeps them only when they are known ones, and never the message.
 * Called by {@link StudyService.sealRustTestHistory}.
 * @param failure - The service's own terminal cause, else the run's own failure; `undefined` for a run that did not fail.
 * @returns The seal's cause, or `undefined` for a run without a failure.
 * @example lldbSealCause(rustTestRunDeadlineError()) // => { failure: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' } }
 */
function lldbSealCause(
  failure: StudyError | undefined,
): { failure: { code: string; reason?: string } } | undefined {
  if (!failure) return undefined
  const reason = failure.details?.reason
  return {
    failure: {
      code: failure.code,
      ...(typeof reason === 'string' ? { reason } : {}),
    },
  }
}

/** Gives the number of a run's last pause; 0 for one that never paused or does not exist yet. */
function pauseGenerationOf(
  run: { view(): { pauseGeneration: number } } | undefined,
): number {
  return run?.view().pauseGeneration ?? 0
}

/** Builds the `failed` end a run under `codebook-lldb` gets when the whole-run deadline passes. */
function lldbDeadlineEnd(
  view: Pick<RustTestView, 'stops' | 'stopsReached'>,
  code: LldbRunFailureCode,
): RustTestEnd & RustBinEnd & SwiftTestEnd & BashScriptEnd & PhpTestEnd {
  const declared = view.stops.map((stop) => stop.index)
  return {
    kind: 'failed',
    failure: { code, reason: 'run-deadline' },
    stopsReached: declared.filter((index) => view.stopsReached.includes(index)),
    stopsNotReached: declared.filter(
      (index) => !view.stopsReached.includes(index),
    ),
  }
}

function rustTestDeadlineEnd(view: RustTestView): RustTestEnd {
  return lldbDeadlineEnd(view, 'RUST_TEST_FAILED')
}

function rustBinDeadlineEnd(view: RustBinView): RustBinEnd {
  return lldbDeadlineEnd(view, 'RUST_BIN_FAILED')
}

function swiftTestDeadlineEnd(view: SwiftTestView): SwiftTestEnd {
  return lldbDeadlineEnd(view, 'SWIFT_TEST_FAILED')
}

function bashScriptDeadlineEnd(view: BashScriptView): BashScriptEnd {
  const { stopsDeclined } = view
  return {
    ...lldbDeadlineEnd(view, 'BASH_SCRIPT_FAILED'),
    ...(stopsDeclined.length > 0 ? { stopsDeclined } : {}),
  }
}

function phpTestDeadlineEnd(view: PhpTestView): PhpTestEnd {
  const { stopsPassed } = view
  return {
    ...lldbDeadlineEnd(view, 'PHP_TEST_FAILED'),
    ...(stopsPassed.length > 0 ? { stopsPassed } : {}),
  }
}

/** What sentences call each run under a debugger of Codebook's. */
type LldbRunSubject =
  'Rust test' | 'Rust binary' | 'Swift test' | 'Bash script' | 'PHP test'

/** The field of the run resource that holds each such run. */
type LldbRunBlockName =
  'rustTest' | 'rustBin' | 'swiftTest' | 'bashScript' | 'phpTest'

function assertRustTestPrerequisitesReady(prerequisites: {
  ready: boolean
  missing: string[]
}): void {
  if (!prerequisites.ready)
    throw new StudyError(
      'PREREQUISITE_MISSING',
      prerequisites.missing.join(' '),
    )
}

/**
 * Words the refusal of a start while an earlier run still holds what it started.
 *
 * Why it exists: a run whose Chrome or server was not seen to end in time stays unreleased, and only another stop looks again; a chat that read "another run" alone did not know which one, or that it had to be stopped once more.
 * Called by {@link StudyService.start}.
 * @param holder - The run that is not released.
 * @returns The `BUSY` refusal, which names the run and the stop to send when its release failed.
 * @example runInTheWay(record).message // => 'Another run still owns resources.' while that run is under way
 */
function runInTheWay(holder: StudyRecord): StudyError {
  if (!holder.cleanupError || holder.stopping)
    return new StudyError('BUSY', 'Another run still owns resources.')
  const message = `Run ${holder.id} is over, but Codebook did not see everything end that it had started for it. Nothing was started.`
  return new StudyError(
    'BUSY',
    message,
    holder.cleanupError.causeDetail,
    `Call codebook_stop for run ${holder.id} once more: it looks again, and releases the run when all of it has ended. Then start again. When that stop fails too, tell the learner what its cause names, so that they can end it.`,
  )
}

/** How long a run may take in all: one that builds the project's code first gets the time of that build on top, so a first build of minutes leaves the learner as long at the stops as any other. @example wholeRunLimitMs({ profile: 'rust-test', configuration }) // => 1_800_000 */
function wholeRunLimitMs(
  run: Pick<StartIntent, 'profile' | 'configuration'>,
): number {
  if (run.profile === RUST_TEST_PROFILE || run.profile === RUST_BIN_PROFILE)
    return RUST_WHOLE_RUN_TIMEOUT_MS
  return run.profile === SWIFT_TEST_PROFILE
    ? SWIFT_WHOLE_RUN_TIMEOUT_MS
    : REPOSITORY_RUN_TIMEOUT_MS + projectBuildAllowanceMs(run.configuration)
}

/** Builds the whole-run deadline error of a run under `codebook-lldb`. */
function buildLldbRunDeadlineError(
  code: LldbRunFailureCode,
  label: LldbRunSubject,
  targetNoun: 'test' | 'binary' | 'test program' | 'script',
  blockName: LldbRunBlockName,
  limitMs: number,
): StudyError {
  const limitMinutes = limitMs / MS_PER_MINUTE
  return new StudyError(
    code,
    `The ${label} run reached its whole-run limit of ${limitMinutes} minutes before the ${targetNoun} exited, so Codebook is ending the ${targetNoun} and its debugger. Read the run resource: when cleanupError names something that may still be running, end it and stop the run again; otherwise the run is released and one new run can start, and ${blockName}.cleanupUnconfirmable, when present, names a process Codebook could not check, for the learner to look for.`,
    undefined,
    undefined,
    undefined,
    { reason: 'run-deadline' },
  )
}

function rustTestRunDeadlineError(): StudyError {
  return buildLldbRunDeadlineError(
    'RUST_TEST_FAILED',
    'Rust test',
    'test',
    'rustTest',
    RUST_WHOLE_RUN_TIMEOUT_MS,
  )
}

function rustBinRunDeadlineError(): StudyError {
  return buildLldbRunDeadlineError(
    'RUST_BIN_FAILED',
    'Rust binary',
    'binary',
    'rustBin',
    RUST_WHOLE_RUN_TIMEOUT_MS,
  )
}

function swiftTestRunDeadlineError(): StudyError {
  return buildLldbRunDeadlineError(
    'SWIFT_TEST_FAILED',
    'Swift test',
    'test program',
    'swiftTest',
    SWIFT_WHOLE_RUN_TIMEOUT_MS,
  )
}

function bashScriptRunDeadlineError(): StudyError {
  return buildLldbRunDeadlineError(
    'BASH_SCRIPT_FAILED',
    'Bash script',
    'script',
    'bashScript',
    REPOSITORY_RUN_TIMEOUT_MS,
  )
}

function phpTestRunDeadlineError(): StudyError {
  return buildLldbRunDeadlineError(
    'PHP_TEST_FAILED',
    'PHP test',
    'test',
    'phpTest',
    REPOSITORY_RUN_TIMEOUT_MS,
  )
}

function assertCurrentLldbPause(
  input: ContinueInput,
  pause: LldbRunPause,
  subject: LldbRunSubject,
  blockName: LldbRunBlockName,
): void {
  if (
    input.participant !== 'server' ||
    input.sessionId !== pause.sessionId ||
    input.threadId !== pause.threadId ||
    input.generation !== pause.generation
  )
    throw new StudyError(
      'STALE_PAUSE',
      `This is not the current pause of the ${subject}. Copy ${blockName}.continueArguments from the run resource.`,
    )
}

/** A run state the service drives through its view, as a stop releases it: the run, once created, and its change subscription. */
type OwnedRunState = {
  run?: { stop(): Promise<unknown> }
  subscription?: { dispose(): void }
}

/** The record of a browser run. */
type BrowserStudyRecord = Extract<
  StudyRecord,
  { profile: typeof REPOSITORY_BROWSER_PROFILE }
>
/** The record of a test run. */
type TestStudyRecord = Extract<
  StudyRecord,
  { profile: typeof NODE_TEST_PROFILE }
>
/** The record of a run the service drives through its view (node-server, node-script, rust-test, chrome-extension): every profile but the repository browser's and node-test's. */
type OwnedRunStudyRecord = Exclude<
  StudyRecord,
  { profile: typeof REPOSITORY_BROWSER_PROFILE | typeof NODE_TEST_PROFILE }
>

/**
 * Lists the states of the run a record owns through its view (node-server, node-script, rust-test, chrome-extension), in the order {@link StudyService.releaseRun} releases them; a record holds one at most.
 * @param record - Any run's record.
 * @returns The record's run state, or none for a browser or node-test run.
 * @example ownedRunStatesOf(record).length // => 1 for a rust-test run
 */
function ownedRunStatesOf(record: StudyRecord): OwnedRunState[] {
  return [
    record.nodeServer,
    record.nodeScript,
    record.rustTest,
    record.rustBin,
    record.swiftTest,
    record.bashScript,
    record.phpTest,
    record.chromeExtension,
  ].filter((state) => state !== undefined)
}

/** Lists every run a record holds, of whichever profile, in the order {@link StudyService.releaseRun} cancels them; a run that is still being prepared can hold none yet. @example acquiredRunsOf(record).length // => 1 once the runtime was created */
function acquiredRunsOf(record: StudyRecord): { stop(): Promise<unknown> }[] {
  return [
    record.runtime,
    record.nodeRun,
    ...ownedRunStatesOf(record).map((owned) => owned.run),
  ].filter((run) => run !== undefined)
}

/**
 * Gives the fields a new run's record starts with because it is a chrome-extension run: its journal list and its click keys.
 * @param profile - The profile of the start.
 * @returns The fields for a chrome-extension run; none for another profile.
 * @example chromeExtensionRecordFields('chrome-extension').nodeEvents // => []
 */
function chromeExtensionRecordFields(profile: string) {
  const chromeExtension: ChromeExtensionRecordState = {
    clicks: new Map(),
    answerStart: new Set(),
  }
  return profile === CHROME_EXTENSION_PROFILE
    ? { nodeEvents: [], chromeExtension }
    : {}
}

/**
 * Narrows a run's record to a chrome-extension run, for the code paths that exist only for that profile.
 * @param record - Any run's record.
 * @returns `true` for a record of the chrome-extension profile, which always holds its extension state.
 * @example if (isChromeExtensionRecord(record)) record.chromeExtension.run?.view()
 */
function isChromeExtensionRecord(
  record: StudyRecord,
): record is ChromeExtensionStudyRecord {
  return (
    record.profile === CHROME_EXTENSION_PROFILE &&
    record.chromeExtension !== undefined
  )
}

/**
 * Tells whether a page run or a Chrome extension run waits for the editor window to come to the front.
 * Called by {@link StudyService.state} for the run's `message` and for what the chat does meanwhile.
 * @param reading - The run as it was read ({@link StudyService.readRun}).
 * @returns `true` while it waits.
 * @example isWindowAwaited(reading) // => true while the learner looks at their browser
 */
function isWindowAwaited({ record, runtime }: RunReading): boolean {
  return (
    (runtime?.awaitsWindow ?? record.chromeExtension?.awaitsWindow) === true
  )
}

/**
 * Words what a run waits for: the editor window, the next stop of a server render, and what stands between a browser run and its entry page ({@link waitOfRun}), such as the answer that the next stop comes with.
 * Called by {@link StudyService.state} for the run's `message`.
 * @param reading - The run as it was read ({@link StudyService.readRun}).
 * @returns The sentence; `undefined` when the run waits for nothing it has a sentence for.
 * @example waitingMessageOf(reading) // => 'Building @demo/lib for the Example…'
 */
function waitingMessageOf(reading: RunReading): string | undefined {
  if (isWindowAwaited(reading)) return WINDOW_AWAITED_MESSAGE
  const sentences = [
    reading.runtime?.renderMessage,
    preparationWaitOf(reading)?.text,
  ].filter(Boolean)
  return sentences.length ? sentences.join(' ') : undefined
}

/**
 * Tells what a browser run waits for on its way to its entry page, and since when.
 * Called by {@link StudyService.state}: the words are the run's `message`, the seconds its `waitedSeconds`.
 * @param reading - The run as it was read ({@link StudyService.readRun}).
 * @returns The wait; `undefined` for a run that waits for nothing of this kind, has ended, or is of another profile.
 * @example preparationWaitOf(reading)?.text // => 'The development server has not answered /shop yet.'
 */
function preparationWaitOf({
  record,
  runtime,
  canControl,
}: RunReading): PreparationWait | undefined {
  if (record.profile !== REPOSITORY_BROWSER_PROFILE || !canControl)
    return undefined
  return waitOfRun(record.createdAt, !record.prepared, runtime)
}

/**
 * Sends `codebook_explain` for a chrome-extension run to the durable history: its stops are saved there and the explanation through `codebook_explain_node_history`, as for test and server runs; called by {@link StudyService.explain} and {@link StudyService.snapshot}.
 * @param record - The run named by the call.
 * @throws `EVIDENCE_UNAVAILABLE` naming `chromeExtension.historyUri` and `codebook_explain_node_history` for a chrome-extension run; nothing for another profile.
 * @example redirectExtensionExplain(record) // throws 'Extension stops are saved in their durable history instead: read chromeExtension.historyUri …'
 */
function redirectExtensionExplain(record: StudyRecord): void {
  if (record.profile === CHROME_EXTENSION_PROFILE)
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      CHROME_EXTENSION_EXPLAIN_REDIRECT,
    )
}

/** The `EVIDENCE_UNAVAILABLE` sentence {@link StudyService.snapshot} refuses with, per profile whose stops have no repository-browser snapshot; a profile it lacks goes on to the snapshot lookup. */
const SNAPSHOTLESS_PROFILE_REFUSALS: ReadonlyMap<
  StudyRecord['profile'],
  string
> = new Map([
  [
    NODE_TEST_PROFILE,
    'Node test stops are saved in their durable history instead: read the history at nodeTest.historyUri (its citableEvents name what a step cites), then save learning through codebook_explain_node_history.',
  ],
  [
    NODE_SCRIPT_PROFILE,
    'Script stops are explained in the chat: read nodeScript.pause in the run resource (path, line, source hash and the captured facts) and the native debugger, then continue with nodeScript.continueArguments. codebook_explain and codebook_reveal take only a repository-browser snapshot, and a script explanation is saved after the run ends through codebook_explain_node_history (codebook://help/node-script, section save).',
  ],
  [
    RUST_TEST_PROFILE,
    'Rust test stops are explained in the chat: read rustTest.pause in the run resource (path, line, source hash and the captured facts) and the native debugger, then continue with rustTest.continueArguments. codebook_explain and codebook_reveal take only a repository-browser snapshot, and a Rust test explanation is saved after the run ends through codebook_explain_node_history (codebook://help/rust-test, section save).',
  ],
  [
    RUST_BIN_PROFILE,
    'Rust binary stops are explained in the chat: read rustBin.pause in the run resource (path, line, source hash and the captured facts) and the native debugger, then continue with rustBin.continueArguments. codebook_explain and codebook_reveal take only a repository-browser snapshot, and a Rust binary explanation is saved after the run ends through codebook_explain_node_history (codebook://help/rust-bin, section save).',
  ],
  [
    SWIFT_TEST_PROFILE,
    'Swift test stops are explained in the chat: read swiftTest.pause in the run resource (path, line, source hash and the captured facts) and the native debugger, then continue with swiftTest.continueArguments. codebook_explain and codebook_reveal take only a repository-browser snapshot, and a Swift test explanation is saved after the run ends through codebook_explain_node_history (codebook://help/swift-test, section save).',
  ],
  [
    BASH_SCRIPT_PROFILE,
    'Bash script stops are explained in the chat: read bashScript.pause in the run resource (path, line, source hash and the captured facts) and the native debugger, then continue with bashScript.continueArguments. codebook_explain and codebook_reveal take only a repository-browser snapshot, and a Bash script explanation is saved after the run ends through codebook_explain_node_history (codebook://help/bash-script, section save).',
  ],
  [
    PHP_TEST_PROFILE,
    'PHP test stops are explained in the chat: read phpTest.pause in the run resource (path, line, source hash and the captured facts) and the native debugger, then continue with phpTest.continueArguments. codebook_explain and codebook_reveal take only a repository-browser snapshot, and a PHP test explanation is saved after the run ends through codebook_explain_node_history (codebook://help/php-test, section save).',
  ],
  [
    NODE_SERVER_PROFILE,
    'Server stops are explained in the chat: read nodeServer.pause in the run resource (path, line, source hash and the captured facts) and the native debugger, then continue with participants.server.continueArguments. codebook_explain and codebook_reveal take only a repository-browser snapshot, and a server explanation is saved after the run ends through codebook_explain_node_history (codebook://help/node-server, section save).',
  ],
])

/** The `INVALID_CONFIGURATION` sentence {@link StudyService.performAction} refuses with, per profile whose program starts by itself and takes no action. */
const ACTIONLESS_PROFILE_REFUSALS: ReadonlyMap<StudyRecord['profile'], string> =
  new Map([
    [
      NODE_SCRIPT_PROFILE,
      'A node-script run has no actions: the script starts itself once the learner confirms it. Read the run, continue its pauses and stop it.',
    ],
    [
      RUST_TEST_PROFILE,
      'A rust-test run has no actions: the test starts by itself once Codebook compiled it, and nothing was sent. Read the run, continue its pauses and stop it.',
    ],
    [
      RUST_BIN_PROFILE,
      'A rust-bin run has no actions: the binary starts by itself once the learner confirms it and Codebook compiles it. Read the run, continue its pauses and stop it.',
    ],
    [
      SWIFT_TEST_PROFILE,
      'A swift-test run has no actions: the test program starts by itself once the learner confirms the run and Codebook compiled it. Read the run, continue its pauses and stop it.',
    ],
    [
      BASH_SCRIPT_PROFILE,
      'A bash-script run has no actions: the script starts by itself once the learner confirms the run. Read the run, continue its pauses and stop it.',
    ],
    [
      PHP_TEST_PROFILE,
      'A php-test run has no actions: the test starts by itself once the learner confirms the run. Read the run, continue its pauses and stop it.',
    ],
  ])

/**
 * Tells {@link StudyService.selectPresentation} whether a command selects a layout that is retired, so that only a reader already in that layout may keep it.
 * @param input - The presentation command.
 * @returns `true` for a `select` of any mode but {@link SELECTABLE_PRESENTATION_MODE}; `false` for that mode and for every other action.
 * @example
 * selectsRetiredMode({ ...identity, action: 'select', mode: 'living-book' }) // => true
 * selectsRetiredMode({ ...identity, action: 'restore', mode: 'living-book' }) // => false
 */
function selectsRetiredMode(input: PresentationCommand): boolean {
  return (
    input.action === 'select' && input.mode !== SELECTABLE_PRESENTATION_MODE
  )
}

/** The receipt every accepted action answers: the operation, the key and the run to read. */
type ActionReceipt = NonNullable<StudyRecord['action']>['receipt']
/** What an accepted `extension-click` answers: the receipt with the click's index (1-based), outcome, inputs applied, dispatch and each step's side effect (DXR4). */
type ExtensionClickReceipt = ActionReceipt & {
  clickIndex: number
  outcome: 'paused' | 'settled' | 'running'
  inputsApplied: number
  /** `true` once Chrome answered the press; a press sent and not answered yet (a stop paused inside the handler) reads `false` with {@link ExtensionClickReceipt.clickEffect} `unknown`. */
  clickDispatched: boolean
  inputEffects: ChromeExtensionClickAnswer['inputEffects']
  clickEffect: ChromeExtensionClickAnswer['clickEffect']
  valueNotes?: ChromeExtensionClickAnswer['valueNotes']
}

/** What `codebook_continue` answers: the acknowledgement alone, or with `answer: "next"` also the word that ended the wait (absent at the bound) and the run's state. */
type ContinueAnswer =
  | { accepted: boolean; runUri: string }
  | {
      accepted: boolean
      runUri: string
      next?: string
      state: LiveStudy
    }

/** What `codebook_start` answers: the run's receipt, and for a chrome-extension run also the loaded extension (`phase`, `extension`), the run's `state` beside them at a stop of the opening or, when its preparation ended in an error, `failure` with the `state`. */
type StartAnswer = ReturnType<StudyService['start']> & {
  phase?: ChromeExtensionView['phase']
  extension?: ChromeExtensionView['extension']
  /** What built the extension, once the build ended; absent for an unpacked run. */
  build?: ChromeExtensionView['build']
  /** What the chat tells the learner while the run waits for them, as in the run resource. */
  whileAsking?: string
  failure?: ReturnType<StudyError['describe']>
  state?: LiveStudy
}

/** Says whether a continuation names the stop a test stands at, and not an earlier one; asked by {@link StudyService.continue}. @example namesTestStop({ ...input, generation: 1 }, { ...stop, index: 0 }) // => true */
function namesTestStop(
  input: ContinueInput,
  stop: NodeTestSourceStop | undefined,
): boolean {
  return (
    stop !== undefined &&
    input.participant === 'server' &&
    input.sessionId === stop.sessionId &&
    input.threadId === stop.threadId &&
    input.generation === stop.index + 1
  )
}

/** Gives the inspections that were declared for a stop of a browser run; called by {@link StudyService.explain} to name the captured values. @returns `undefined` for a run without a definition, and for a stop nobody declared. @example declaredInspectionsOf(record, snapshot)?.[0]?.path // => 'nextTheme' */
function declaredInspectionsOf(record: StudyRecord, snapshot: RuntimeSnapshot) {
  if (!record.definition || !record.runtime) return undefined
  return declaredStopOfSnapshot(
    record.definition.configuration,
    record.runtime.view().snapshots,
    snapshot.id,
  )?.stop.inspections
}

/**
 * Takes the values an explanation cites out of its stop; called by {@link StudyService.explain}.
 * @param snapshot - The stop.
 * @param valuePaths - The captured keys it cites ({@link resolveCapturedFactPaths}).
 * @returns Each key with its value.
 * @throws `INVALID_REFERENCE` for a key the stop did not capture.
 * @example capturedFactsOf(snapshot, ['value:price']) // => [{ path: 'value:price', value: 24 }]
 */
function capturedFactsOf(
  snapshot: RuntimeSnapshot,
  valuePaths: readonly string[],
): Explanation['capturedFacts'] {
  const captured = new Map<string, ConfiguredFactValue>(
    Object.entries(snapshot.values),
  )
  return valuePaths.map((path) => {
    const value = captured.get(path)
    if (value === undefined)
      throw new StudyError(
        'INVALID_REFERENCE',
        `The selected snapshot did not capture ${path}.`,
      )
    return { path, value }
  })
}

/** A run as {@link StudyService.state} read it once, for every part of its resource. */
type RunReading = ReturnType<StudyService['readRun']>
/** What each projection of a run the service drives through its view reads of the service. */
type ViewRunProjectionInput = ReturnType<StudyService['viewRunProjectionInput']>

/** The fields that at least one of several shapes has, each optional: what the run resource can hold where each profile gives fields of its own. */
type AnyFieldOf<Shapes> = {
  [
    Field in Shapes extends unknown ? keyof Shapes : never
  ]?: Shapes extends Record<Field, infer Value> ? Value : never
}

/** Says whether a run stands ready with an operation that was not sent yet, so that nothing more comes before the chat sends it. A run without operations left reads ready for a moment on its way to the result. Called by {@link StudyService.nextRunState}. @example waitsForOperation(runtime.view()) // => true between two operations */
function waitsForOperation({
  status,
  operations = [],
}: Pick<RuntimeView, 'status' | 'operations'>): boolean {
  return (
    status === 'ready' && operations.some(({ state }) => state === 'not-run')
  )
}

/**
 * Adds the save of an explanation through `codebook_explain_node_history` to a run's next actions while its sealed history has none; called by {@link StudyService.state} for the runs the service drives through their view.
 * @param nextActions - What the run itself offers.
 * @param isUnexplained - Whether the history has no saved explanation yet.
 * @returns The actions the resource lists.
 * @example withSaveLearning(['stop'], true) // => ['stop', 'save-node-learning']
 */
function withSaveLearning(
  nextActions: readonly string[],
  isUnexplained: boolean,
): string[] {
  return isUnexplained
    ? [...nextActions, 'save-node-learning']
    : [...nextActions]
}

/**
 * Says whether a run's pauses and result are shown by the Study reader, which then has to stand open and follow the run; asked before a start or a continuation and by every preparation.
 * A browser run's captures are. Every other run, a Node test's too, has its source, its values and its output in the editor itself, and the reader shows none of them.
 * @param profile - The run's profile.
 * @returns `true` for `repository-browser`.
 * @example needsReader(NODE_TEST_PROFILE) // => false
 */
function needsReader(profile: StudyRecord['profile']): boolean {
  return profile === REPOSITORY_BROWSER_PROFILE
}

/** Owns MCP intent/history independently of transport sessions; commands construct it once per editor instance. @example service.start({instanceId, profile: REPOSITORY_BROWSER_PROFILE, key: "study-1", configuration}) */
export class StudyService {
  readonly instanceId: InstanceId = randomUUID()
  readonly records = new Map<RunId, StudyRecord>()
  /** The learner secrets of runs this service forgot; kept in memory only, so texts about those runs stay masked. */
  private readonly forgottenLearnerSecrets = new Set<string>()
  /** What the actions of a forgotten extension run typed into fields that take a secret, by its study; its replay can still be explained ({@link extensionExplanationMask}). */
  private readonly typedSecretsOfForgotten = new Map<
    StudyId,
    readonly string[]
  >()
  /** Learner secrets registered through {@link registerLearnerSecrets}; kept for the service's lifetime alongside {@link forgottenLearnerSecrets}. */
  private readonly registeredLearnerSecrets = new Set<string>()
  /** Coordinates exclusive learner-secret registration against shared checkpoint publication permits. */
  private readonly secretGate = new SecretWriteGate()
  recordings?: RecordingStore
  /** Whether this window can remove a saved study: what the window itself says at first (a remote window has no Trash), then what the last removal that moved its study or met the Trash's refusal told; written only by {@link recordStudyRemoval}. */
  private removalAvailability: StudyRemovalAvailability
  playbackController?: PlaybackController
  presentationController?: Pick<
    StudyWorkspace,
    | 'presentationState'
    | 'readPresentationState'
    | 'changePresentation'
    | 'returnToCurrent'
    | 'makeWayForRun'
    | 'assertPresentationIdle'
    | 'nodeHistoryLearningMaterialSaved'
    | 'replayControlAccepted'
    | 'markAgentRecordingOpen'
    | 'publishLearningSave'
    | 'shownReplayStudyId'
  >
  /** Whether this window waits for a reload that ends every run; set by {@link StudyWorkspace.attach}. */
  isReloadAwaited?: () => boolean
  repository?: RepositoryBookStore
  /** The saved-session store that answers `savedSession` in {@link StudyService.status}; set by the extension at start. */
  savedSessions?: Pick<SavedSessionStorePort, 'describe'>
  /** Called after each change of {@link StudyService.awaitingOperationsReview} (a dialog answered, a run stopped); the extension sets it at start so the saved-session status item refreshes (DES-4). */
  operationsReviewChanged?: () => void
  nodeHistoryStore?: NodeTestHistoryStore
  /** The workspace's history repository, which resolves a study id to the test or server store that holds it; set with {@link nodeHistoryStore}. */
  nodeHistoryRepository?: NodeHistoryRepository
  repositoryPublished?: () => Promise<void>
  repositoryReader?: (
    input: OpenBookInput,
    signal: AbortSignal,
  ) => Promise<{
    bookId: string
    revision: number
    nodeId: string
    anchorIndex: number
    sourceUri: string
  }>
  /** Receives one entry per unexpected failure on a test replay's path for the Output › Codebook channel; the extension sets it at activation. */
  diagnostics?: (entry: CodebookDiagnostic) => void
  /** Receives the plain Output › Codebook lines of a node-server run (its request, its response or failure, each naming the run); the extension sets it at activation. */
  outputLog?: (line: NodeServerOutputLine) => void
  /** How long a node-server run waits for its history to start; a test sets a short one. */
  nodeServerHistoryStartBoundMs = NODE_SERVER_HISTORY_START_BOUND_MS
  /** How long a run of one test or one script waits for its history to start; a test sets its own. */
  oneTimeRunHistoryStartBoundMs = ONE_TIME_RUN_HISTORY_START_BOUND_MS
  /** How long the seal of a node-server history may take before it is abandoned; a test sets a short one. */
  nodeServerHistorySealBoundMs = NODE_SERVER_HISTORY_SEAL_BOUND_MS
  /** The longest an answer waits for the recording of a run that is over ({@link StudyService.settleEndedHistory}); a test shortens it. */
  endedHistoryWaitMs = ENDED_HISTORY_WAIT_MS
  /** How long a chrome-extension run waits for its history to start, and for it to seal; a test sets short ones. */
  chromeExtensionHistoryStartBoundMs = EXTENSION_HISTORY_START_BOUND_MS
  chromeExtensionHistorySealBoundMs = EXTENSION_HISTORY_SEAL_BOUND_MS
  /** Sealed server histories whose unreadable summary already has its Output › Codebook entry. */
  private readonly nodeServerSummaryDiagnosed = new WeakSet<object>()
  /** How long `codebook_start` of a chrome-extension run waits for its preparation before it answers the phase reached (CR4); a test sets a short one. */
  chromeExtensionStartAnswerMs = CHROME_EXTENSION_START_ANSWER_MS
  /** How long the learner has to answer the confirmation of a state-changing node-server request before it reads as not confirmed (D6); a test sets a short one. */
  confirmationTimeoutMs = REPOSITORY_PAUSE_HOLD_TIMEOUT_MS
  /** The extension's own storage folders beside {@link storageRoot}, which the extension sets when it creates the service; no shown cause names them. */
  extraStorageRoots: readonly string[] = []
  private readonly repositoryRetirement = new AbortController()
  private readonly repositoryOpens = new Set<Promise<unknown>>()
  private readonly startKeys = new Map<string, StudyRecord>()
  /** The number of the latest verdict read of each sealed extension history, so only that read writes the summary ({@link refreshExtensionSummary}). */
  private readonly extensionSummaryGenerations = new WeakMap<object, number>()
  /** Each Extension history's summary read in flight, by study id; an entry is removed when its read settles. */
  private readonly extensionSummaryReads = new Map<
    string,
    Promise<
      | Awaited<
          ReturnType<NodeHistoryRepository['extensionHistories']['summarize']>
        >
      | undefined
    >
  >()
  /** Each server history's summary read in flight, by study id; an entry is removed when its read settles. */
  private readonly nodeServerSummaryReads = new Map<
    string,
    Promise<
      | Awaited<
          ReturnType<NodeHistoryRepository['serverHistories']['summarize']>
        >
      | undefined
    >
  >()
  /** Each script history's summary read in flight, by study id; an entry is removed when its read settles. */
  private readonly nodeScriptSummaryReads = new Map<
    string,
    Promise<
      | Awaited<
          ReturnType<NodeHistoryRepository['scriptHistories']['summarize']>
        >
      | undefined
    >
  >()
  /** Each Rust test history's summary read in flight, by study id; an entry is removed when its read settles. */
  private readonly rustTestSummaryReads = new Map<
    string,
    Promise<
      | Awaited<
          ReturnType<NodeHistoryRepository['rustTestHistories']['summarize']>
        >
      | undefined
    >
  >()
  /** Each Rust binary history's summary read in flight, by study id. */
  private readonly rustBinSummaryReads = new Map<
    string,
    Promise<
      | Awaited<
          ReturnType<NodeHistoryRepository['rustBinHistories']['summarize']>
        >
      | undefined
    >
  >()
  /** Each Swift test history's summary read in flight, by study id. */
  private readonly swiftTestSummaryReads = new Map<
    string,
    Promise<
      | Awaited<
          ReturnType<NodeHistoryRepository['swiftTestHistories']['summarize']>
        >
      | undefined
    >
  >()
  /** Each Bash script history's summary read in flight, by study id. */
  private readonly bashScriptSummaryReads = new Map<
    string,
    Promise<
      | Awaited<
          ReturnType<NodeHistoryRepository['bashScriptHistories']['summarize']>
        >
      | undefined
    >
  >()
  /** Each PHP test history's summary read in flight, by study id. */
  private readonly phpTestSummaryReads = new Map<
    string,
    Promise<
      | Awaited<
          ReturnType<NodeHistoryRepository['phpTestHistories']['summarize']>
        >
      | undefined
    >
  >()
  private readonly maintenance: ReturnType<typeof setInterval>
  private stopping = false
  private shutdownPromise?: Promise<void>

  /**
   * Gives the private roots no cause shown to the learner or the agent may name: the service's storage root, the learning directory, the extension's other storage folders, the opened repository and the home directory; read wherever a cause is assigned ({@link sanitizeCause}), by the service and by {@link NodeLearningSave}.
   * @returns The roots for {@link sanitizeCause}.
   * @example sanitizeCause(error, service.causeRoots)
   */
  get causeRoots(): CauseRoots {
    // Real paths too, so a symlinked repository or home stays hidden; an unreadable home is skipped (F58); each real path is read once (F262).
    return causeRootsFor(
      [
        this.storageRoot,
        ...(this.nodeHistoryStore
          ? [this.nodeHistoryStore.learningDirectory]
          : []),
        ...this.extraStorageRoots,
      ],
      this.environment.workspace,
    )
  }

  /**
   * Gives the secrets the learner typed for ask-learner operations in any run of this service.
   * Read by the masks of what the service words, writes or answers, and by each configured run it starts, through the run's control ({@link RuntimeControl.learnerSecretsOfRuns}), whenever a request fact keeps a path.
   * @returns The union of every run's learner secrets; empty when no run took one.
   * @example this.learnerSecretsOfRuns().size // => 1 after one password was typed
   */
  private learnerSecretsOfRuns(): ReadonlySet<string> {
    // Secrets registered or from runs this service forgot stay masked, in memory only, for the service's lifetime.
    const secrets = new Set<string>([
      ...this.registeredLearnerSecrets,
      ...this.forgottenLearnerSecrets,
    ])
    for (const record of this.records.values()) {
      for (const secret of record.runtime?.learnerSecrets ?? [])
        // A runtime without ask-learner operations lists none.
        if (typeof secret === 'string') secrets.add(secret)
      // A node-server run with signIn holds the typed password and its session cookie forms.
      for (const secret of record.nodeServer?.run?.learnerSecrets ?? [])
        secrets.add(secret)
    }
    return secrets
  }

  /**
   * Registers newly entered learner secrets exclusively on {@link secretGate}, draining any in-flight checkpoint publication and bumping the monotonic secret epoch before returning.
   * Called by every production secret producer ({@link askLearnerSecretFor}, {@link ConfiguredBrowserRun}, {@link OwnedNodeServerRun}).
   * @param values - One or more secret values to register; empty strings are ignored.
   * @returns The secret epoch after registration completes.
   * @example await service.registerLearnerSecrets(['hunter2'])
   */
  registerLearnerSecrets(values: Iterable<string>): Promise<number> {
    const incoming = [...values].filter((value) => value !== '')
    if (incoming.length === 0)
      return Promise.resolve(this.secretGate.currentEpoch())
    return this.secretGate.registerSecrets(() => {
      let grew = false
      for (const secret of incoming) {
        if (!this.registeredLearnerSecrets.has(secret)) {
          this.registeredLearnerSecrets.add(secret)
          grew = true
        }
      }
      return grew
    })
  }

  /** Current monotonic learner-secret epoch, used by checkpoint publication and MCP response handoff checks. */
  secretEpoch(): number {
    return this.secretGate.currentEpoch()
  }

  /** Captures an immutable snapshot of active window-wide learner secrets paired with their current {@link secretEpoch}. */
  snapshotLearnerSecrets(): { epoch: number; secrets: ReadonlySet<string> } {
    return {
      epoch: this.secretGate.currentEpoch(),
      secrets: new Set(this.learnerSecretsOfRuns()),
    }
  }

  /**
   * Runs durable checkpoint staging and commit under a shared write permit for `snapshot.epoch`, refusing with {@link StaleSecretSnapshotError} if a secret entered after `snapshot` was taken.
   * @param snapshot - The secret snapshot taken before projection.
   * @param work - The staging and commit work to protect.
   * @returns What `work` returns.
   * @throws {@link StaleSecretSnapshotError} when the secret epoch moved or an unregistered mock secret appeared.
   */
  withSecretWritePermit<Value>(
    snapshot: { epoch: number; secrets: ReadonlySet<string> },
    work: () => Promise<Value>,
  ): Promise<Value> {
    return this.secretGate.withWritePermit(snapshot.epoch, () => {
      for (const secret of this.learnerSecretsOfRuns()) {
        if (!snapshot.secrets.has(secret))
          throw new StaleSecretSnapshotError(
            snapshot.epoch,
            this.secretGate.currentEpoch(),
          )
      }
      return work()
    })
  }

  /** Persists `agent-explanation-<id>.json` under a shared {@link SecretWriteGate} permit with bounded stale-epoch retries so a concurrent secret registration in another run never overtakes the write. */
  private async saveExplanationWithSecretPermit(
    evidence: NonNullable<StudyRecord['runtime']>['evidence'],
    explanation: Explanation,
    stopInspections: readonly DeclaredInspectionSpec[],
  ): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      const secretSnapshot = this.snapshotLearnerSecrets()
      try {
        await this.withSecretWritePermit(secretSnapshot, async () => {
          await evidence.save(
            `agent-explanation-${explanation.id}.json`,
            projectLiveExplanationForOutput(
              explanation,
              stopInspections,
              secretSnapshot.secrets,
            ),
          )
          await evidence.flush()
        })
        return
      } catch (error) {
        if (
          error instanceof StaleSecretSnapshotError &&
          attempt + 1 < MAX_SECRET_EPOCH_RETRIES
        )
          continue
        throw error
      }
    }
  }

  /**
   * Writes every explanation of a run again, hidden by what is known now. The chat's answers and the study are hidden where they are read and saved; this file was written once.
   * Called by the run of a Laravel page ({@link RuntimeControl.saveExplanationsAgain}) once a request told a secret that a pause before it shows.
   * @param record - The run.
   * @example await this.saveExplanationsAgain(record) // agent-explanation-<id>.json reads '[masked]' where it held the token
   */
  private async saveExplanationsAgain(record: StudyRecord): Promise<void> {
    if (!record.runtime) return
    for (const explanation of record.explanations.values())
      await this.saveExplanationWithSecretPermit(
        record.runtime.evidence,
        explanation,
        declaredInspectionsOf(
          record,
          this.snapshot(record, explanation.snapshotUri),
        ) ?? [],
      )
  }

  /**
   * Masks the learner's secrets in a sentence the service words, writes or answers (ENG-4).
   * @param text - Any text.
   * @returns The text with every learner secret, raw or JSON-escaped, masked.
   * @example service.maskLearnerSecretsInText('failed for hunter2') // => 'failed for [masked]'
   */
  maskLearnerSecretsInText(text: string): string {
    return maskLearnerSecretText(text, this.learnerSecretsOfRuns())
  }

  /**
   * Masks the learner's secrets in a text that may be serialized JSON, so a JSON answer stays parseable and keeps its identifiers (ENG-4).
   * @param text - A tool or resource text.
   * @returns The masked text; a JSON object or array is produced from the masked structure.
   * @example service.maskLearnerSecretsInJsonText('{"ok":true}') // => '{"ok":true}' even when the learner typed true
   */
  maskLearnerSecretsInJsonText(text: string): string {
    return maskLearnerSecretJsonText(text, this.learnerSecretsOfRuns())
  }

  /**
   * Masks the learner's secrets in every string of a result before the MCP protocol serializes it (ENG-4).
   * @param value - A tool answer or a JSON-like result.
   * @returns A masked copy; the value itself when no run took a secret.
   * @example service.maskLearnerSecretsInData({ error: 'bad hunter2' }) // => { error: 'bad [masked]' }
   */
  maskLearnerSecretsInData<T>(value: T): T {
    return maskLearnerSecretData(value, this.learnerSecretsOfRuns())
  }

  /**
   * Words a failure for the places a run keeps it, once, at the moment it is assigned: private roots replaced ({@link sanitizeCause}) and the whole bounded to {@link MAX_UI_TEXT_CHARS}; every surface then shows the same value, cut for display where it is shown ({@link cutCauseForDisplay}).
   * A cause past the bound is cut between characters, never inside a surrogate pair, and says it was cut ({@link cutTextToFit}, F258).
   * @param error - What was thrown, or a cause already in words.
   * @param roots - The private roots to hide; a node-server run passes its frozen snapshot, so its journal pays no root read per event. The service's current roots otherwise.
   * @returns The sanitized, bounded cause.
   * @example this.sanitizedCause(new Error("ENOSPC, write '/Users/ada/.learning/x'")) // => "ENOSPC, write '<storage>/x'"
   */
  private sanitizedCause(
    error: unknown,
    roots: CauseRoots = this.causeRoots,
  ): string {
    return cutTextToFit(
      this.maskLearnerSecretsInText(sanitizeCause(error, roots)),
      (candidate) => candidate.length <= MAX_UI_TEXT_CHARS,
    )
  }

  /**
   * Sanitizes a release failure before the run keeps or throws it, so `codebook_stop`, the run resource and a maintenance turn's error never name a private path (F218): a {@link StudyError} keeps its code, any other failure stays a plain error with sanitized words.
   * @param failure - What the release threw, or its removal wording ({@link StudyService.releaseFailure}).
   * @returns A sanitized {@link StudyError}, or a plain {@link Error} for a failure that was none.
   * @example this.sanitizedFailure(new Error("close failed at '/Users/ada/.service/run'")).message // => "close failed at '<storage>/run'"
   */
  private sanitizedFailure(failure: unknown): unknown {
    return failure instanceof StudyError
      ? this.sanitizedError(failure)
      : new Error(this.sanitizedCause(failure))
  }

  /**
   * Sanitizes the words of a domain error, so the run resource and every MCP answer never name a private path in the message or the cause (F49, F261); called where {@link StudyService.prepare} and {@link StudyService.continueNodeTest} set `record.error`, by {@link StudyService.sanitizedFailure} and by {@link StudyService.unexpectedFailure}.
   * @param error - The domain error of the failure.
   * @returns An error with the same code and the same recovery override, whose message and cause are sanitized and bounded.
   * @example this.sanitizedError(new StudyError('RUNTIME_FAILED', "failed at /Users/ada/repo/a.ts")).message // => 'failed at <workspace>/a.ts'
   */
  private sanitizedError(error: StudyError): StudyError {
    // A failure's own recovery (an extension run's PAUSE_HOLD_EXPIRED) stays: the code's general one names another profile's server (N62).
    return new StudyError(
      error.code,
      this.sanitizedCause(error.message),
      this.sanitizedCause(error.causeDetail),
      error.recoveryOverride,
      undefined,
      this.sanitizedDetails(error.details),
    )
  }

  /**
   * Keeps the structured fields of a domain error (a refusal's reason, whether it was sent, the retry rule) through sanitizing, with every string value sanitized like the message.
   * @param details - The error's `details`, if any.
   * @returns The same fields with sanitized strings, nested objects included; `undefined` without details.
   * @example this.sanitizedDetails({ reason: 'profile-in-use', heldBy: 'run' }) // => { reason: 'profile-in-use', heldBy: 'run' }
   */
  private sanitizedDetails(
    details: StudyError['details'],
  ): StudyError['details'] {
    if (!details) return undefined
    const sanitize = (value: unknown): unknown => {
      if (typeof value === 'string') return this.sanitizedCause(value)
      if (Array.isArray(value)) return value.map(sanitize)
      if (value && typeof value === 'object')
        return Object.fromEntries(
          Object.entries(value).map(([key, entry]) => [key, sanitize(entry)]),
        )
      return value
    }
    return Object.fromEntries(
      Object.entries(details).map(([key, value]) => [key, sanitize(value)]),
    )
  }

  /**
   * Tells whether a test run's history sealed with no entry, so the store removed its folder at the seal (D6) and nothing is left to read; asked by the run resource, which then offers no `read-history` and names no `historyUri` (F253).
   * A seal that failed leaves its folder, which may still be read, so only a sealed `complete` or `partial` history counts; so does a history with a learning material this window saved before its first entry, whose folder the seal keeps (F274).
   * @param record - The run.
   * @returns `true` for a sealed test history of no entry; `false` for any other run.
   * @example this.isRemovedEmptyNodeHistory(record) // => true after a stop before the first output
   */
  /** Returns the active history recorder unless the learner or another window already removed this run's saved replay. */
  private activeHistoryRecorder<Recorder>(
    record: StudyRecord,
    recorder: Recorder | undefined,
    unavailable: string | undefined,
  ): { recorder: Recorder | undefined; unavailable: string | undefined } {
    if (isStudyRemovalExclusion(record.historyExcluded))
      return {
        recorder: undefined,
        unavailable: historyExclusionReason(record.historyExcluded),
      }
    return { recorder, unavailable }
  }

  private isRemovedEmptyNodeHistory(record: StudyRecord): boolean {
    return (
      (record.nodeHistoryStatus === 'complete' ||
        record.nodeHistoryStatus === 'partial') &&
      record.nodeHistoryEntryCount === 0 &&
      // A learning material saved before the first entry keeps the folder (F274).
      record.nodeLearningMaterial === undefined
    )
  }

  /**
   * Words each missing prerequisite of the environment's report without private paths, for `codebook_status`; called by {@link StudyService.status}, whose answer the agent reads. A sentence of Codebook's own reads as it was; a file error quoted in one (an `lstat` of the repository's build folder that was refused) loses the repository, storage and home paths (F257).
   * @param reported - The environment's prerequisites, as it reported them or as their failure became one.
   * @returns The same report whose `missing` sentences, and those of each profile, are sanitized.
   * @example this.sanitizedPrerequisites({ ready: false, missing: ["EACCES: permission denied, lstat '/Users/ada/repo/.next'"] }).missing // => ["EACCES: permission denied, lstat '<workspace>/.next'"]
   */
  private sanitizedPrerequisites(reported: RunPrerequisites): RunPrerequisites {
    const sanitized = (prerequisite: {
      ready: boolean
      missing: string[]
      adapters?: RepositoryAdapterReadiness
    }) => ({
      ...prerequisite,
      missing: prerequisite.missing.map((sentence) =>
        this.sanitizedCause(sentence),
      ),
      // Each adapter's gaps are sentences too (they can quote a file error), so they pass the same sanitizer.
      ...(prerequisite.adapters
        ? {
            adapters: sanitizeAdapterReadiness(
              prerequisite.adapters,
              (sentence) => this.sanitizedCause(sentence),
            ),
          }
        : {}),
    })
    return {
      ...sanitized(reported),
      ...(reported.profiles
        ? {
            profiles: Object.fromEntries(
              Object.entries(reported.profiles).map(([profile, value]) => [
                profile,
                value && sanitized(value),
              ]),
            ),
          }
        : {}),
    }
  }

  /**
   * Gives a failed tool call or resource read its domain error for the agent, with no private path in its words: a {@link StudyError} keeps its code with its message and cause sanitized ({@link StudyService.sanitizedError}), since many are made from a raw file or Git error (a captured file that cannot be opened, a stored book, the repository's index, a reveal that moved the pause); any other failure (a file call, a parse) becomes `RUNTIME_FAILED` with a sanitized cause (F243, F261). Called by the MCP protocol's tool and resource answers in place of {@link domainError}.
   * @param error - What the call threw.
   * @returns The domain error the answer describes.
   * @example service.unexpectedFailure(new Error("ENOENT: lstat '/Users/ada/…/node-tests.v1/x'")).causeDetail // => "ENOENT: lstat '<storage>/node-tests.v1/x'"
   */
  unexpectedFailure(error: unknown): StudyError {
    return error instanceof StudyError
      ? this.sanitizedError(error)
      : new StudyError(
          'RUNTIME_FAILED',
          'The study operation failed.',
          this.sanitizedCause(error),
        )
  }

  /**
   * Reports one unexpected failure of a run to the Output › Codebook channel with its sanitized cause and stack; called where a test history's seal or a browser recording's finish fails at a stop.
   * @param surface - The error code or the surface that failed.
   * @param record - The run.
   * @param error - What was thrown.
   * @param cause - The sanitized cause, as the run keeps it.
   * @example this.diagnose('HISTORY_SEAL_FAILED', record, error, record.nodeHistoryFailure)
   */
  private diagnose(
    surface: string,
    record: StudyRecord,
    error: unknown,
    cause: string,
  ): void {
    const stack = sanitizedStack(error, this.causeRoots)
    // A sink that throws (the log channel after deactivation) must not escape the stop that reports the failure and leave the run unreleased (F99).
    try {
      this.diagnostics?.({
        surface,
        studyId: `${this.instanceId}_${record.id}`,
        profile: record.profile,
        cause: this.maskLearnerSecretsInText(cause),
        ...(stack ? { stack: this.maskLearnerSecretsInText(stack) } : {}),
      })
    } catch {
      // The failure is in the run's own answer; the channel has nowhere to write.
    }
  }

  /** Lets editor shutdown retire only physically released owners when final evidence persistence fails. @example service.resourcesReleased // true after all release checks */
  get resourcesReleased(): boolean {
    return [...this.records.values()].every(
      (record) =>
        record.stopped || record.runtime?.view().resourcesReleased === true,
    )
  }

  constructor(
    readonly environment: StudyEnvironment,
    readonly storageRoot: string,
    private readonly now = Date.now,
    /** Waits before the seal's one retry ({@link StudyService.finishNodeHistory}); a test passes one that records the delay, so no clock runs. */
    private readonly sealRetryDelay: (milliseconds: number) => Promise<void> = (
      milliseconds,
    ) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  ) {
    this.removalAvailability = initialStudyRemovalAvailability(
      environment.remoteName,
    )
    // MCP transports -> one service -> owned runtime. Transport close never replays input.
    this.maintenance = setInterval(
      () => this.maintain(),
      MAINTENANCE_INTERVAL_MS,
    )
    this.maintenance.unref()
  }

  /**
   * Tells whether this window can remove a saved study, so every full-library refusal names a removal only while one can work here; read by the run admission and, through {@link StudyWorkspace}, by the study library and the recording store.
   * @returns `no-trash` in a window without a Trash, where no removal is started; otherwise `available` until the Trash refused a move in this session, then `trash-refused` until a later removal moves its study.
   * @example
   * service.studyRemovalAvailability // => 'available'
   */
  get studyRemovalAvailability(): StudyRemovalAvailability {
    return this.removalAvailability
  }

  /**
   * Records what a removal told about the Trash; called by {@link StudyWorkspace} when {@link LearningLibrary.removeStudy} has settled, only for a removal that moved its study and for one the Trash itself refused (`trashRefused`). A refusal before any move (another window's recording, a held lock, the learner's choice still to come) tells nothing about the Trash and is not recorded.
   * A path the Trash rejected inside a removal that still moved the study does not count against the Trash.
   * @param movedToTrash - `true` when the study moved to the Trash; `false` when the Trash refused a move.
   * @example
   * if (removal.outcome === 'moved') service.recordStudyRemoval(true)
   * else if (removal.trashRefused) service.recordStudyRemoval(false)
   */
  recordStudyRemoval(movedToTrash: boolean): void {
    this.removalAvailability = movedToTrash ? 'available' : 'trash-refused'
  }

  /**
   * Builds the `savedSession` member of {@link StudyService.status}: the saved session's state with no path, hash or cookie (DX-6); a store that cannot answer reads as unusable, and a window without a store adds nothing.
   * @returns `{ savedSession }` or an empty object.
   * @example
   * await service.savedSessionField() // => { savedSession: { available: true, state: 'saved', setupAt: '2026-11-02T12:10:00.000Z' } }
   */
  private async savedSessionField(): Promise<{
    savedSession?: SavedSessionStatus
  }> {
    if (!this.savedSessions) return {}
    const savedSession = await this.savedSessions
      .describe(this.environment.workspace)
      .catch((): SavedSessionStatus => ({
        available: false,
        state: 'unusable',
      }))
    return { savedSession }
  }

  /**
   * Builds the `bunTest` and `readiness` members of the node-test profile's prerequisites for {@link StudyService.status}: what the environment's Bun check found ({@link StudyEnvironment.bunTestReadiness}), each sentence sanitized as the other prerequisites are, and the sentence that says which runner `ready` answers for.
   * Called once per status answer, beside the environment's prerequisites, so the Bun probe runs in parallel with the other checks.
   * @returns
   * - `{ bunTest, readiness }` when the environment checks Bun; a check that fails reads as not ready with its sanitized cause
   * - `{}` for an environment without the check, which then reports no `bunTest`
   * @example await this.bunTestReadinessField() // => { bunTest: { ready: true, missing: [], version: '1.4.5' }, readiness: 'ready and missing answer for adapter "vitest-node" …' }
   */
  private async bunTestReadinessField(): Promise<{
    bunTest?: BunTestReadiness
    readiness?: string
  }> {
    if (!this.environment.bunTestReadiness) return {}
    const bunTest = await this.environment
      .bunTestReadiness()
      .catch((error: unknown): BunTestReadiness => ({
        ready: false,
        missing: [this.sanitizedCause(error)],
      }))
    return {
      // Every sentence reaches the agent sanitized, as the profile's own missing entries do (F257).
      bunTest: {
        ...bunTest,
        missing: bunTest.missing.map((sentence) =>
          this.sanitizedCause(sentence),
        ),
      },
      readiness: NODE_TEST_READINESS_NOTE,
    }
  }

  /** Describes actual capabilities before an agent chooses an operation; called by discovery. @example await service.status() */
  async status() {
    const [reportedPrerequisites, repository, bunFields] = await Promise.all([
      // Status alone discovers the Next apps below the root (AC 4); a start judges its own package.
      this.environment
        .prerequisites({ discoverPackages: true })
        .catch((error) => ({
          ready: false,
          missing: [this.sanitizedCause(error)],
        })),
      this.repository
        ? this.sources({ instanceId: this.instanceId }).then(
            () => ({ ready: true, reason: undefined }),
            (error) => ({ ready: false, reason: this.sanitizedCause(error) }),
          )
        : Promise.resolve({
            ready: false,
            reason: 'Repository storage is unavailable.',
          }),
      // The bun-test adapter's Bun is looked for beside the other checks, never after them.
      this.bunTestReadinessField(),
    ])
    // A missing prerequisite can quote a file error that names the repository or the home directory: every sentence reaches the agent sanitized (F257).
    const prerequisites = this.sanitizedPrerequisites(reportedPrerequisites)
    const profilePrerequisites = prerequisites.profiles
    const commonPrerequisites = {
      ready: prerequisites.ready,
      missing: prerequisites.missing,
    }
    const nodeTestPrerequisites =
      profilePrerequisites?.[NODE_TEST_PROFILE] ?? commonPrerequisites
    // A full saved-study capacity refuses the start at its preparation, so the profile is not ready then (D7, F92).
    const nodeTestCapacity = await this.nodeHistoryStore
      ?.admission()
      .catch(() => undefined)
    const nodeTestCapacityMissing =
      nodeTestCapacity && !nodeTestCapacity.admits
        ? [
            `node-test cannot start: the saved studies and test histories take ${nodeTestCapacity.taken} places of the ${nodeTestCapacity.limit} that the Saved Study Limit allows. ${fullLibraryMessage('run', nodeTestCapacity.limit, this.removalAvailability)}`,
          ]
        : []
    // What the readiness searches for test runners found; absent for an environment that does not search.
    const testRunners = testRunnerFields(nodeTestPrerequisites)
    const nodeTestAdapter =
      this.environment.createNodeTestRun && this.nodeHistoryStore
        ? {
            ready:
              nodeTestPrerequisites.ready &&
              nodeTestCapacityMissing.length === 0,
            missing: [
              ...nodeTestPrerequisites.missing,
              ...nodeTestCapacityMissing,
            ],
            ...testRunners,
          }
        : {
            ready: false,
            missing: [
              ...nodeTestPrerequisites.missing,
              ...(!this.environment.createNodeTestRun
                ? ['The owned Node test adapter is unavailable.']
                : []),
              ...(!this.nodeHistoryStore
                ? ['The workspace-bound Node history store is unavailable.']
                : []),
            ],
            ...testRunners,
          }
    return {
      instanceId: this.instanceId,
      apiVersion: API_VERSION,
      workspace: this.environment.workspace,
      host: this.environment.host,
      build: { ...this.environment.build, scope: 'codebook-extension-source' },
      workspaceGitStatus: 'not-inspected',
      prerequisites,
      ...(await this.savedSessionField()),
      stopping: this.stopping,
      profiles: [
        {
          ...CONFIGURED_PROFILE,
          prerequisites:
            profilePrerequisites?.[REPOSITORY_BROWSER_PROFILE] ??
            commonPrerequisites,
        },
        {
          id: NODE_TEST_PROFILE,
          title: 'Repository Node test',
          description: `Run one cited repository test (Vitest on Node, Bun's test runner from API ${BUN_TEST_API}, Node's built-in test runner from API ${NODE_NATIVE_TEST_API}, or the project's own Jest or Mocha from API ${PACKAGE_TEST_RUNNER_API}) with ordered native source stops.`,
          requiresConfiguration: true,
          configurationVersions: [1],
          minimumExtensionVersion: NODE_TEST_MINIMUM_EXTENSION_VERSION,
          helpUri: 'codebook://help/node-test',
          adapter: 'vitest-node',
          // Every runner a configuration may name, read from its schema; `adapter` stays the Vitest default for older readers.
          adapters: [...nodeTestConfigSchema.shape.adapter.options],
          actions: [],
          items: [],
          expectations: [],
          requiredLinks: [],
          capturePhases: [],
          limits: {
            runTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
            setupTimeoutMs: REPOSITORY_SETUP_TIMEOUT_MS,
            activeTimeoutMs: ACTIVE_TIMEOUT_MS,
            pauseHoldTimeoutMs: REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
            activeBudget: 'per-action',
            configurationBytes: REPOSITORY_CONFIG_LIMIT_BYTES,
            stops: 8,
            inspections: REPOSITORY_INSPECTION_LIMIT,
            sourceBytes: { typescript: REPOSITORY_SOURCE_LIMIT_BYTES },
          },
          // The bun-test adapter's Bun sits beside the Vitest search; `ready` keeps its Vitest meaning.
          prerequisites: { ...nodeTestAdapter, ...bunFields },
          recording: {
            available: true,
            reason:
              'Test output, executed source and recorded debugger stops; no application video',
          },
        },
        this.nodeServerProfileEntry(
          profilePrerequisites?.[NODE_SERVER_PROFILE] ?? commonPrerequisites,
        ),
        this.chromeExtensionProfileEntry(
          profilePrerequisites,
          commonPrerequisites,
        ),
        // Listed last so the older profiles keep their positions.
        this.nodeScriptProfileEntry(profilePrerequisites, commonPrerequisites),
        this.rustTestProfileEntry(profilePrerequisites, commonPrerequisites),
        this.rustBinProfileEntry(profilePrerequisites, commonPrerequisites),
        this.swiftTestProfileEntry(profilePrerequisites, commonPrerequisites),
        this.bashScriptProfileEntry(profilePrerequisites, commonPrerequisites),
        this.phpTestProfileEntry(profilePrerequisites, commonPrerequisites),
      ],
      capabilities: [
        'start',
        REPOSITORY_BROWSER_ACTION,
        REPOSITORY_OPERATION_ACTION,
        NODE_SERVER_ACTION,
        EXTENSION_CLICK_ACTION,
        'pause-evidence',
        'continue',
        'explain',
        'reveal-source',
        'stop',
        'historical-resources',
        'return-current-reader',
      ],
      limits: {
        activeRuns: 1,
        retainedRuns: MAX_RUNS,
        explanationsPerRun: MAX_EXPLANATIONS,
        activeTimeoutMs: ACTIVE_TIMEOUT_MS,
        runTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
      },
      runs: [...this.records.values()].map((record) => {
        const run = this.state(record)
        // Surface the current failure beside its run URI so status polling cannot misdiagnose post-cleanup locks.
        return {
          runId: record.id,
          uri: this.uri(record.id),
          state: run.state,
          terminalReason: run.terminalReason,
          error: run.error,
          cleanupError: run.cleanupError,
        }
      }),
      recording: this.recordings
        ? {
            libraryUri: `codebook://${this.instanceId}/library`,
            playbackUri: `codebook://${this.instanceId}/playback`,
            playbackAvailable: Boolean(this.playbackController),
            limits: this.recordings.limits,
            capacity: {
              ...this.recordings.capacityStatus(),
              // Absent when the library cannot be read; a start then names that error.
              savedStudies: await this.recordings
                .savedStudyCount()
                .catch(() => undefined),
              fields:
                'limit is the current Saved Study Limit setting: a new study is admitted while savedStudies (the studies saved now) is below it. maximum, like limits.slots, is the highest value that setting accepts, not the current limit.',
            },
            instructions:
              'Saved recordings survive server/runtime exit. Open the replay of a run of this window with codebook_playback, action open and its runId, and nothing else; an earlier recording with its studyId from libraryUri, which lists the newest first. Playback never starts, clicks or continues a run.',
          }
        : undefined,
      presentation: this.presentationController
        ? {
            ...(await this.presentationState(this.instanceId)),
            instructions:
              'codebook_start arranges the panes of its run by itself; call nothing before it. A browser run (repository-browser) opens the learner workspace or brings an open one to the run. Every other run shows its source, values and output in the editor itself and closes an open replay, whose position stays saved. During a browser run, when state is closed, select the reported current mode to open the workspace again; when reader.contentTab is not live or reader.followingCurrentRun is false, use codebook_return_current with reader.contentRevision as expectedRevision, so captured values and explanations are visible. It preserves saved history and never sends application input. A read made while the chat has the keyboard focus cannot measure the main editor grid without taking that focus: it answers the confirmation of the last arrangement with layoutMeasured false while no tab or group changed since, and layoutConfirmed false once one did. Study workspace is the only layout that can be selected; the retired Living book and Guided walkthrough layouts stay only where a saved preference still names one. Copy presentationId and presentationControlRevision as expectedRevision for mode changes. Selection pauses replay at its confirmed position. Read state after response loss; restore repairs layout, save-preference retries only the current confirmed preference. No runtime or understanding mutation.',
          }
        : undefined,
      repository: {
        ...repository,
        catalogUri: `codebook://${this.instanceId}/repository`,
        helpUri: 'codebook://help/repository',
        readerAvailable: Boolean(this.repositoryReader),
        scope:
          'Trusted local selected workspace at its Git working-tree root; tracked eligible UTF-8 text only. No runtime adapter or Chrome/debugger is required for source authoring.',
        limits: {
          documentBytes: BOOK_INPUT_LIMIT_BYTES,
          httpEnvelopeBytes: HTTP_BODY_LIMIT_BYTES,
          sourceBytes: REPOSITORY_SOURCE_LIMIT_BYTES,
          sourcesPerRevision: BOOK_MAX_SOURCES,
          // The list names the latest books; the library keeps every one.
          booksListed: BOOK_LIST_LIMIT,
          revisionsPerBook: BOOK_MAX_REVISIONS,
        },
        authoring: [
          'codebook_sources',
          'codebook_source',
          'codebook_publish_book',
          'codebook_open_book',
        ],
      },
      recovery:
        'Same instance: initialize a new transport and read the existing run. Server restart: copy new credentials first. Never automatically repeat a click.',
    }
  }

  /**
   * Describes the node-server profile for `codebook_status` with everything that keeps it from starting here: the environment's missing items (Node, a listener tool, `ps`, a supported system), a missing run factory and missing repository storage.
   * @param reported - The environment's prerequisites for the profile, or the shared ones when it reports none.
   * @returns The profile entry ({@link describeNodeServerProfile}).
   * @example this.nodeServerProfileEntry({ ready: true, missing: [] }).prerequisites.ready // => true when the adapter and storage exist
   */
  private nodeServerProfileEntry(reported: {
    ready: boolean
    missing: string[]
  }) {
    const missing = [
      ...reported.missing,
      ...(this.environment.createNodeServerRun
        ? []
        : ['The owned Node server adapter is unavailable.']),
      ...(this.repository
        ? []
        : ['Repository source/book storage is unavailable.']),
    ]
    return describeNodeServerProfile({
      ready: reported.ready && missing.length === 0,
      missing,
    })
  }

  /**
   * Describes the node-script profile for `codebook_status` with everything that keeps it from starting here: the environment's missing items (Node, `ps`, a supported system), a missing run factory and missing repository storage.
   * @param profilePrerequisites - The environment's prerequisites by profile, when it reports any.
   * @param commonPrerequisites - The shared prerequisites, used when the environment reports none for the profile.
   * @returns The profile entry ({@link describeNodeScriptProfile}).
   * @example this.nodeScriptProfileEntry(undefined, { ready: true, missing: [] }).prerequisites.ready // => true when the adapter and storage exist
   */
  private nodeScriptProfileEntry(
    profilePrerequisites: RunPrerequisites['profiles'],
    commonPrerequisites: { ready: boolean; missing: string[] },
  ) {
    const reported =
      profilePrerequisites?.[NODE_SCRIPT_PROFILE] ?? commonPrerequisites
    const missing = [
      ...reported.missing,
      ...(this.environment.createNodeScriptRun
        ? []
        : ['The owned Node script adapter is unavailable.']),
      ...(this.repository
        ? []
        : ['Repository source/book storage is unavailable.']),
    ]
    return describeNodeScriptProfile({
      ready: reported.ready && missing.length === 0,
      missing,
      ...(profilePrerequisites?.[NODE_SCRIPT_PROFILE]?.repositoryPackageManager
        ? {
            repositoryPackageManager:
              profilePrerequisites[NODE_SCRIPT_PROFILE]
                .repositoryPackageManager,
          }
        : {}),
    })
  }

  /**
   * Describes the rust-test profile for `codebook_status` with everything that keeps it from starting here: the environment's missing items (the passive toolchain probe and the workspace), a missing run factory and missing repository storage, beside the versions and machine facts the probe read.
   * @param profilePrerequisites - The environment's prerequisites by profile, when it reports any.
   * @param commonPrerequisites - The shared prerequisites, used when the environment reports none for the profile.
   * @returns The profile entry ({@link describeRustTestProfile}); it names no program path.
   * @example this.rustTestProfileEntry(undefined, { ready: true, missing: [] }).prerequisites.ready // => true when the adapter and storage exist
   */
  private rustTestProfileEntry(
    profilePrerequisites: RunPrerequisites['profiles'],
    commonPrerequisites: { ready: boolean; missing: string[] },
  ) {
    const reported =
      profilePrerequisites?.[RUST_TEST_PROFILE] ?? commonPrerequisites
    const missing = [
      ...reported.missing,
      ...(this.environment.createRustTestRun
        ? []
        : ['The owned Rust test adapter is unavailable.']),
      ...(this.repository
        ? []
        : ['Repository source/book storage is unavailable.']),
    ]
    return describeRustTestProfile({
      ...profilePrerequisites?.[RUST_TEST_PROFILE]?.rustToolchain,
      ready: reported.ready && missing.length === 0,
      missing,
    })
  }

  /** Describes the `rust-bin` profile for `codebook_status` using the passive Rust toolchain check and run factory readiness. */
  private rustBinProfileEntry(
    profilePrerequisites: RunPrerequisites['profiles'],
    commonPrerequisites: { ready: boolean; missing: string[] },
  ) {
    const profilePrereq =
      profilePrerequisites?.[RUST_BIN_PROFILE] ??
      profilePrerequisites?.[RUST_TEST_PROFILE]
    const reported = profilePrereq ?? commonPrerequisites
    const missing = [...reported.missing]
    if (!this.environment.createRustBinRun)
      missing.push('The owned Rust binary adapter is unavailable.')
    if (!this.repository)
      missing.push('Repository source/book storage is unavailable.')
    return describeRustBinProfile({
      ...profilePrereq?.rustToolchain,
      ready: reported.ready && missing.length === 0,
      missing,
    })
  }

  /** Describes the `swift-test` profile for `codebook_status` from the passive check of the developer tools, the run factory and the storage. */
  private swiftTestProfileEntry(
    profilePrerequisites: RunPrerequisites['profiles'],
    commonPrerequisites: { ready: boolean; missing: string[] },
  ) {
    const own = profilePrerequisites?.[SWIFT_TEST_PROFILE]
    const { ready, missing: reported } = own ?? commonPrerequisites
    const missing = [
      ...reported,
      ...(this.environment.createSwiftTestRun
        ? []
        : ['The owned Swift test adapter is unavailable.']),
      ...(this.repository
        ? []
        : ['Repository source/book storage is unavailable.']),
    ]
    return describeSwiftTestProfile({
      ...own?.swiftToolchain,
      ready: ready && missing.length === 0,
      missing,
    })
  }

  /** Describes the `bash-script` profile for `codebook_status` from the check of the system, the run factory and the storage. */
  private bashScriptProfileEntry(
    profilePrerequisites: RunPrerequisites['profiles'],
    commonPrerequisites: { ready: boolean; missing: string[] },
  ) {
    const own = profilePrerequisites?.[BASH_SCRIPT_PROFILE]
    const { ready, missing: reported } = own ?? commonPrerequisites
    const missing = [
      ...reported,
      ...(this.environment.createBashScriptRun
        ? []
        : ['The owned Bash script adapter is unavailable.']),
      ...(this.repository
        ? []
        : ['Repository source/book storage is unavailable.']),
    ]
    return describeBashScriptProfile({
      ready: ready && missing.length === 0,
      missing,
    })
  }

  /** Describes the `php-test` profile for `codebook_status` from the passive check of PHP and Xdebug, the run factory and the storage. */
  private phpTestProfileEntry(
    profilePrerequisites: RunPrerequisites['profiles'],
    commonPrerequisites: { ready: boolean; missing: string[] },
  ) {
    const own = profilePrerequisites?.[PHP_TEST_PROFILE]
    const { ready, missing: reported } = own ?? commonPrerequisites
    const missing = [
      ...reported,
      ...(this.environment.createPhpTestRun
        ? []
        : ['The owned PHP test adapter is unavailable.']),
      ...(this.repository
        ? []
        : ['Repository source/book storage is unavailable.']),
    ]
    return describePhpTestProfile({
      ...own?.phpToolchain,
      ready: ready && missing.length === 0,
      missing,
    })
  }

  /**
   * Describes the chrome-extension profile for `codebook_status` with everything that keeps it from starting here: the environment's missing items (Chrome 149 or later, a supported system) and a missing run factory.
   * @param profilePrerequisites - The environment's prerequisites by profile, when it reports any.
   * @param commonPrerequisites - The shared prerequisites, used when the environment reports none for the profile.
   * @returns The profile entry ({@link describeChromeExtensionProfile}).
   * @example this.chromeExtensionProfileEntry(undefined, { ready: true, missing: [] }).prerequisites.ready // => true when the adapter exists
   */
  private chromeExtensionProfileEntry(
    profilePrerequisites: RunPrerequisites['profiles'] | undefined,
    commonPrerequisites: { ready: boolean; missing: string[] },
  ) {
    const reported =
      profilePrerequisites?.[CHROME_EXTENSION_PROFILE] ?? commonPrerequisites
    const missing = [
      ...reported.missing,
      ...(this.environment.createChromeExtensionRun
        ? []
        : ['The owned Chrome extension adapter is unavailable.']),
    ]
    return describeChromeExtensionProfile({
      ready: reported.ready && missing.length === 0,
      missing,
      // The WXT report passes through as it is: folders are repository-relative and versions are plain text.
      ...(profilePrerequisites?.[CHROME_EXTENSION_PROFILE]?.wxtProjects
        ? {
            wxtProjects:
              profilePrerequisites[CHROME_EXTENSION_PROFILE].wxtProjects,
          }
        : {}),
      ...(profilePrerequisites?.[CHROME_EXTENSION_PROFILE]?.wxtProjectsNote
        ? {
            wxtProjectsNote:
              profilePrerequisites[CHROME_EXTENSION_PROFILE].wxtProjectsNote,
          }
        : {}),
      ...(profilePrerequisites?.[CHROME_EXTENSION_PROFILE]?.wxtNode
        ? { wxtNode: profilePrerequisites[CHROME_EXTENSION_PROFILE].wxtNode }
        : {}),
    })
  }

  /** Returns only currently owned repository storage without imposing runtime prerequisites. @example service.repositoryStore(instanceId) */
  repositoryStore(instanceId: InstanceId): RepositoryBookStore {
    this.assertMutable(instanceId)
    this.environment.assertWorkspace?.()
    if (!this.repository)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'Repository source/book storage is unavailable in this editor.',
      )
    return this.repository
  }

  /** Lists bounded tracked names through the current instance, independently of runtime support. @example await service.sources({instanceId}) */
  async sources(input: SourceListInput) {
    const result = await this.repositoryStore(input.instanceId).sources.list(
      input.cursor,
    )
    this.repositoryStore(input.instanceId)
    return { instanceId: this.instanceId, ...result }
  }

  /**
   * Reads one exact tracked source without navigating or running the application; the answer of `codebook_source`, which an agent reads before it cites lines or declares a stop.
   * @param input - The instance and the tracked path, with the hash the agent expects when it rereads a cited file, and the lines it wants of a long one.
   * @returns The source's path, full-byte hash and line count, and `numberedText`: its lines, each after its one-based number and a tab ({@link numberSourceLines}), so the agent takes a line from the answer instead of counting. The numbered copy is the answer's only copy of the lines: the tool answers this object in `content` and in `structuredContent`, because some editor chats give their model only one of the two, and an unnumbered copy beside it would double the answer.
   * @throws When the instance is stale, the path is not an eligible tracked file, its hash differs from `expectedHash`, or the asked lines are none ({@link sourceRangeOf}).
   * @example
   * ```ts
   * (await service.source({ instanceId, path: 'src/main.ts' })).numberedText // => '1\tconst a = 1\n2\t'
   * ```
   */
  async source(input: SourceReadInput) {
    const result = await this.repositoryStore(input.instanceId).sources.read(
      input.path,
      input.expectedHash,
    )
    this.repositoryStore(input.instanceId)
    // The lines are answered once, numbered: the plain text beside them would repeat every line.
    const { text, ...identity } = result
    const range = sourceRangeOf(result, input)
    return {
      instanceId: this.instanceId,
      ...identity,
      ...range,
      numberedText: numberSourceLines(text, range?.startLine, range?.endLine),
    }
  }

  /** Publishes/retrieves an immutable intent receipt; connection lifetime never becomes persisted book identity. @example await service.publishBook(input) */
  async publishBook(input: PublishBookInput, signal?: AbortSignal) {
    const store = this.repositoryStore(input.instanceId),
      { instanceId: _instanceId, ...intent } = input
    const receipt = await store.publish(
      intent,
      AbortSignal.any([
        this.repositoryRetirement.signal,
        ...(signal ? [signal] : []),
      ]),
    )
    // Reader refresh failure cannot turn a committed publication into a failed write receipt.
    void this.repositoryPublished?.().catch(() => undefined)
    return {
      instanceId: this.instanceId,
      ...receipt,
      uri: `codebook://${this.instanceId}/books/${receipt.bookId}/${receipt.revision}`,
    }
  }

  /** Opens only the explicitly named article/citation through the native reader without understanding or runtime input. @example await service.openBook(input) */
  async openBook(input: OpenBookInput, signal?: AbortSignal) {
    this.repositoryStore(input.instanceId)
    this.presentationController?.assertPresentationIdle()
    if (!this.repositoryReader)
      throw new StudyError(
        'BOOK_UNAVAILABLE',
        'The repository reader is not available in this host.',
      )
    const cancellation = AbortSignal.any([
      this.repositoryRetirement.signal,
      ...(signal ? [signal] : []),
    ])
    cancellation.throwIfAborted()
    const opening = this.repositoryReader(input, cancellation)
    this.repositoryOpens.add(opening)
    try {
      const receipt = await opening
      cancellation.throwIfAborted()
      this.repositoryStore(input.instanceId)
      return { instanceId: this.instanceId, ...receipt }
    } finally {
      this.repositoryOpens.delete(opening)
    }
  }

  /**
   * Routes a typed historical control to the workspace's shared controller, never to a live runtime operation; the handler of `codebook_playback`.
   * The study id of every other replay is refused before anything else is checked or loaded: the browser replay's controller cannot present it, and the learner opens it ({@link OPEN_SAVED_REPLAY_HELP}).
   * @param request - The control; an open may leave out its revision and name a run in place of its study ({@link playbackCommandOf}).
   * @returns The playback state after the control. An open's load still runs: {@link openReplayForChat} waits for it.
   * @throws `PLAYBACK_PROFILE_UNSUPPORTED` for a replay without a browser recording; `NOT_FOUND` or `BUSY` for a run this window does not know or that has not ended; what {@link playbackRefusal} words for a refused control.
   * @example service.playback({instanceId,runId,action:'open'})
   * @example service.playback({instanceId,studyId,action:'pause',expectedRevision:2})
   */
  playback(request: PlaybackRequest) {
    const input = this.playbackCommandOf(request)
    this.presentationController?.assertPresentationIdle()
    if (!this.playbackController)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'The playback workspace is unavailable.',
      )
    // An agent's open enters the reader as the agent's: the learner's keyboard stays where Codebook need not move it (row 613).
    const forgetAgentOpen =
      input.action === 'open'
        ? this.presentationController?.markAgentRecordingOpen(input.studyId)
        : undefined
    try {
      const state = this.playbackController.command(input)
      // An open the controller answers without a load (the same recording, loading or shown) leaves no mark for a later open.
      if (state.revision === input.expectedRevision) forgetAgentOpen?.()
      // An accepted seek, play or pause answers a refusal the Learning replay panel still shows; an open is answered when its load is ready.
      if (input.action !== 'open')
        this.presentationController?.replayControlAccepted()
      return {
        ...state,
        uri: `codebook://${this.instanceId}/playback`,
      }
    } catch (error) {
      forgetAgentOpen?.()
      // A closed reader is recovered only by open; reading the playback resource again would not change the answer.
      const readerClosed = !this.playbackController.state().readerOpen
      throw this.playbackRefusal(error, readerClosed, input)
    }
  }

  /**
   * Admits a control and completes an open, which leaves to Codebook what a chat had to look up in the saved library and the playback state: the study it names ({@link replayToOpen}) and the revision of this moment. Called by {@link playback} for every control.
   * An open needs no revision of its own: it changes no position the agent decided on, and an agent that reads the revision right before its open has the same one.
   * @param request - The control as the agent sent it.
   * @returns The command of the playback controller; every control but an open is returned as sent.
   * @throws What {@link replayToOpen} refuses; for another control the refusal of {@link assertBrowserReplay}.
   * @example this.playbackCommandOf({instanceId,runId,action:'open'}) // => { action: 'open', studyId: `${instanceId}_${runId}`, expectedRevision: 4 }
   */
  private playbackCommandOf(request: PlaybackRequest): PlaybackCommand {
    if (request.action !== 'open') {
      this.assertMutable(request.instanceId)
      this.assertBrowserReplay(request.studyId)
      return request
    }
    return {
      action: 'open',
      studyId: this.replayToOpen(request).studyId,
      expectedRevision:
        request.expectedRevision ??
        this.playbackController?.state().revision ??
        0,
    }
  }

  /**
   * Finds the replay an open names, by its run or by its study, and refuses one that cannot open now, before anything on the screen is touched; called by {@link playback} and, before its waits, by {@link openReplayForChat}.
   * Both names meet the same rules: the library a chat reads names a run of this window by its study.
   * @param request - The open; the schema lets none through without a run or a study.
   * @returns The study id, and the run when this window knows it.
   * @throws `NOT_FOUND` for a run this window does not know, naming the library; `PLAYBACK_PROFILE_UNSUPPORTED` for a replay without a browser recording, whether its run ended or not; `BUSY` for a browser run that has not ended.
   * @example service.replayToOpen({instanceId,runId,action:'open'}).studyId // => '0f…_7c…'
   */
  replayToOpen({
    instanceId,
    studyId,
    runId,
  }: Extract<PlaybackRequest, { action: 'open' }>): {
    studyId: StudyId
    record?: StudyRecord
  } {
    this.assertMutable(instanceId)
    const named = studyId ?? `${this.instanceId}_${runId}`
    const record = this.runOfStudy(named)
    if (studyId === undefined && !record)
      throw new StudyError(
        'NOT_FOUND',
        'No run with that identity exists in this instance.',
        undefined,
        `Read codebook://${this.instanceId}/library: it lists the saved browser recordings of this workspace, also those of earlier windows, the newest first. Send the studyId of one. The replay of a run without a page is opened by the learner: name ${SAVED_REPLAY_ROUTE}.`,
      )
    this.assertBrowserReplay(named)
    if (record && !record.stopped)
      throw new StudyError(
        'BUSY',
        'This run has not ended, so its replay is not saved yet.',
        undefined,
        'End it with codebook_stop, then send the open again.',
      )
    return { studyId: named, record }
  }

  /** Finds the run of this window that a study id names; none for a study of an earlier window. @example this.runOfStudy(`${service.instanceId}_${record.id}`) // => record */
  private runOfStudy(studyId: StudyId): StudyRecord | undefined {
    return [...this.records.values()].find(
      (record) => `${this.instanceId}_${record.id}` === studyId,
    )
  }

  /** Refuses a control of a replay without a browser recording, which the learner opens; called by {@link playbackCommandOf} and {@link replayToOpen} before they check anything else of it. @throws `PLAYBACK_PROFILE_UNSUPPORTED`, naming its kind. @example this.assertBrowserReplay(studyId) */
  private assertBrowserReplay(studyId: StudyId): void {
    const profile = this.nonBrowserReplayProfile(studyId)
    if (profile)
      throw new StudyError(
        'PLAYBACK_PROFILE_UNSUPPORTED',
        `codebook_playback cannot control study ${studyId}: it is a ${profile} replay. ${OPEN_SAVED_REPLAY_HELP}`,
      )
  }

  /**
   * Finds the kind of a replay that is no browser recording: a run of this window, or a history one of the stores listed or holds; read by {@link assertBrowserReplay}.
   * @param studyId - The study id an agent sent.
   * @returns The replay's profile; `undefined` for a browser recording and for an id nothing here knows.
   * @example this.nonBrowserReplayProfile(`${service.instanceId}_${record.id}`) // => 'bash-script'
   */
  private nonBrowserReplayProfile(
    studyId: StudyId,
  ): NodeHistoryProfile | undefined {
    const run = this.runOfStudy(studyId)
    if (run) return isNodeHistoryProfile(run.profile) ? run.profile : undefined
    return NODE_HISTORY_PROFILES.find((profile) => {
      const store =
        profile === NODE_TEST_PROFILE
          ? this.nodeHistoryStore
          : this.nodeHistoryRepository?.storeFor(profile).store
      return (
        store?.isListedHistory(studyId) || store?.holdsHistoryFolder(studyId)
      )
    })
  }

  /**
   * Words the refusal of a historical control the shared controller rejected; called by {@link playback} with what the controller threw.
   * @param error - What the controller threw; its text is the refusal's message.
   * @param readerClosed - Whether the replay reader is closed, which only `open` recovers.
   * @param input - The refused command; its study is named in the recovery for a closed reader.
   * @returns A `STALE_PLAYBACK` error for a stale revision, otherwise `PLAYBACK_UNAVAILABLE`, with the recovery for a closed reader or the playback resource to read first.
   * @example throw this.playbackRefusal(new Error('Stale playback revision'), false, input) // code 'STALE_PLAYBACK'
   */
  private playbackRefusal(
    error: unknown,
    readerClosed: boolean,
    input: PlaybackCommand,
  ): StudyError {
    return new StudyError(
      String(error).includes('Stale playback revision')
        ? 'STALE_PLAYBACK'
        : 'PLAYBACK_UNAVAILABLE',
      String(error),
      readerClosed
        ? `The replay reader is closed (readerOpen is false). Send codebook_playback with action open and studyId ${input.studyId} to reopen it before another control. No application input was sent.`
        : `Read codebook://${this.instanceId}/playback before retrying. No application input was sent.`,
    )
  }

  /** Discovers the reader lifetime separately from the server without opening a view; called by MCP resources. @example (await service.presentationState(instanceId)).presentationId */
  async presentationState(instanceId: InstanceId) {
    this.assertInstance(instanceId)
    if (!this.presentationController)
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'The Study reader is unavailable in this host.',
      )
    const state = await this.presentationController.readPresentationState()
    return {
      instanceId: this.instanceId,
      ...state,
      uri: `codebook://${this.instanceId}/presentation`,
      // Only layouts {@link selectPresentation} accepts are offered: Study workspace, and a retired layout while the reader is still in it.
      modes: PRESENTATION_MODE_IDS.filter(
        (mode) => mode === SELECTABLE_PRESENTATION_MODE || mode === state.mode,
      ).map((mode) => ({
        mode,
        title: STUDY_PRESENTATIONS[mode].title,
        description: STUDY_PRESENTATIONS[mode].description,
      })),
    }
  }

  /** Routes explicit mode intent to the shared reader after checking server identity, without runtime input. @example await service.selectPresentation(input) */
  async selectPresentation(input: PresentationCommand) {
    this.assertMutable(input.instanceId)
    this.assertWorkspace()
    if (!this.presentationController)
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'The Study reader is unavailable in this host.',
      )
    // Living book and Guided walkthrough are retired: a reader whose saved preference still names one keeps it, but nothing selects one anew.
    if (
      selectsRetiredMode(input) &&
      (await this.presentationController.readPresentationState()).mode !==
        input.mode
    )
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        RETIRED_PRESENTATION_REFUSAL,
      )
    // The codebook_presentation tool's request is an agent's: beside a chat view no file it cannot prove gets the keyboard (row 613).
    await this.presentationController.changePresentation(input, 'agent')
    return this.presentationState(input.instanceId)
  }

  /**
   * Runs the host's workspace check when it has one; called by {@link selectPresentation} before the reader is asked for anything.
   * @throws What the environment's check throws for a workspace that may not be changed.
   * @example this.assertWorkspace()
   */
  private assertWorkspace(): void {
    this.environment.assertWorkspace?.()
  }

  /** Returns only the current reader from selected history to live execution through a versioned native control. @example await service.returnToCurrent({instanceId,presentationId,expectedRevision:4}) */
  async returnToCurrent(input: ReturnCurrentCommand) {
    this.assertMutable(input.instanceId)
    this.environment.assertWorkspace?.()
    if (!this.presentationController)
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'The Study reader is unavailable in this host.',
      )
    // The codebook_return_current tool's request is an agent's: its Live arrangement gives no file it cannot prove the keyboard beside a chat view, and says once where it is.
    await this.presentationController.returnToCurrent(input, 'agent')
    return this.presentationState(input.instanceId)
  }

  /**
   * Starts a run only on a node its selected book revision has, so a start on a node id or a revision that does not exist is refused in the answer of `codebook_start` itself instead of being accepted and ending without a runtime; the `codebook_start` tool calls it, and it then reserves the run with {@link StudyService.start}.
   * @param input - The start as the tool received it.
   * @returns The receipt of {@link StudyService.start}.
   * @throws A `BOOK_UNAVAILABLE` {@link StudyError} for a selected revision that does not exist or a node id it does not have ({@link describeMissingBookNode}); what {@link StudyService.start} throws otherwise.
   * @example
   * await service.startOnStoredBook(input) // throws 'configuration.book.nodeId mode does not exist in revision 1 of book interface, which has the node: theme. …'
   */
  async startOnStoredBook(input: StartInput): Promise<StartAnswer> {
    await this.refuseMissingBookNode(input)
    const receipt = this.start(input)
    if (input.profile !== CHROME_EXTENSION_PROFILE) return receipt
    return this.chromeExtensionStartAnswer(receipt)
  }

  /**
   * Waits for a chrome-extension run's preparation and answers the start with what the run loaded (CR5): the manifest's `name`, `permissions` and `host_permissions`, or the refusal with the run's state beside it, so a pre-launch refusal reaches the chat in the answer of `codebook_start` itself.
   * The wait ends after {@link StudyService.chromeExtensionStartAnswerMs}, before an MCP client gives up on the call (CR4), once a stop of the opening is reached, or once the run waits for its editor window; the chat then reads the run resource until the run is ready.
   * @param receipt - The receipt of {@link StudyService.start}.
   * @returns
   * - the receipt with `phase` and `extension` once the run is ready
   * - the same with `phase` `paused` and the run's `state` when the extension reached a stop of its opening
   * - the receipt with `failure` (the described error) and `state` when the preparation ended in an error
   * - the receipt with the preparation `phase` reached (no `extension`) when the preparation is still under way then, with `whileAsking` when it waits for the learner
   * @example await this.chromeExtensionStartAnswer(receipt) // => { ...receipt, phase: 'ready', extension: { manifest: { name: 'Demo', permissions: ['storage'], hostPermissions: [] }, … } }
   */
  private async chromeExtensionStartAnswer(
    receipt: ReturnType<StudyService['start']>,
  ): Promise<StartAnswer> {
    const record = this.record(receipt)
    const isPrepared = await this.isExtensionPreparedInTime(record)
    if (record.error)
      return {
        ...receipt,
        failure: record.error.describe(),
        state: this.state(record),
      }
    const view = record.chromeExtension?.run?.view()
    return {
      ...receipt,
      phase: view?.phase ?? 'starting',
      ...(view?.build === undefined ? {} : { build: view.build }),
      // Still preparing: the phase reached, and the run resource follows the rest.
      ...(isPrepared
        ? { extension: view?.extension }
        : this.openQuestionOf(this.readRun(record), { state: 'preparing' })),
      // The extension stands at a stop of its opening: the chat explains it from this answer, as from a continuation's.
      ...(view?.phase === 'paused' ? { state: this.state(record) } : {}),
    }
  }

  /**
   * Waits for the preparation of a chrome-extension run, but no longer than a start may take, and neither while the run waits for its editor window nor while the extension stands at a stop of its opening.
   * Called by {@link StudyService.chromeExtensionStartAnswer}.
   * @param record - The run.
   * @returns `true` when the preparation ended, also with an error the record holds, or stands at such a stop.
   * @example await this.isExtensionPreparedInTime(record) // => false while the learner looks at another window
   */
  private async isExtensionPreparedInTime(
    record: StudyRecord,
  ): Promise<boolean> {
    const extension = record.chromeExtension
    // A start that is sent again finds the stop that answered the first one.
    if (this.standsAtOpeningStop(record)) return true
    let answer: () => void = () => undefined
    const isHeld = new Promise<void>((resolve) => {
      answer = resolve
    })
    extension?.answerStart.add(answer)
    const hasNews = await settledWithin(
      Promise.race([record.preparation, isHeld]),
      this.chromeExtensionStartAnswerMs,
    )
    extension?.answerStart.delete(answer)
    return hasNews && !extension?.awaitsWindow && !extension?.isAsking
  }

  /** Whether a chrome-extension run stands at a stop of its opening whose values are read, so that the chat can explain it. @example this.standsAtOpeningStop(record) // => false once the run was ready */
  private standsAtOpeningStop(record: StudyRecord): boolean {
    const view = record.chromeExtension?.run?.view()
    return (
      !record.prepared &&
      view?.phase === 'paused' &&
      view.pauses.every(({ status }) => status !== 'capturing')
    )
  }

  /**
   * Reads the book revision a start selects and refuses a node id it does not have, before {@link StudyService.startOnStoredBook} reserves the run.
   * @param input - The start as the tool received it.
   * @throws A `STALE_INSTANCE` error for another instance; a `BOOK_UNAVAILABLE` {@link StudyError} for a revision that does not exist, a stored book the store cannot read, or a node id the revision does not have. Arguments that do not parse, a repeat of an accepted start's key, an editor without book storage and a read that fails with any other error are left to {@link StudyService.start} and the run's preparation, which answer them as before.
   * @example
   * await this.refuseMissingBookNode(input) // resolves for a node the revision has
   */
  private async refuseMissingBookNode(input: StartInput): Promise<void> {
    this.assertMutable(input.instanceId)
    const book = this.bookOfNewStart(input)
    // A repeated key answers its original run, and the other cases are answered by start itself.
    if (!book) return
    const nodeIds = await this.storedNodeIds(book)
    if (nodeIds && !nodeIds.includes(book.nodeId))
      throw new StudyError(
        'BOOK_UNAVAILABLE',
        describeMissingBookNode(book, nodeIds),
      )
  }

  /**
   * Reads the node ids of the book revision a start selects, for {@link StudyService.refuseMissingBookNode}.
   * @param book - The start's book selection.
   * @returns The revision's node ids in document order; `undefined` without book storage and for a read that failed with an error that is not a {@link StudyError}, which the run's preparation then meets and names in the run.
   * @throws The store's {@link StudyError} (`BOOK_UNAVAILABLE` for a revision that does not exist or a stored book it cannot read), so the start is refused in its own answer.
   * @example
   * await this.storedNodeIds({ bookId: 'interface', revision: 1, nodeId: 'theme' }) // => ['theme']
   */
  private async storedNodeIds(book: {
    bookId: string
    revision: number
  }): Promise<string[] | undefined> {
    if (!this.repository) return undefined
    try {
      const selected = await this.repository.readDefinition(
        book.bookId,
        book.revision,
      )
      return selected.revision.document.nodes.map((node) => node.id)
    } catch (error) {
      // Only the store's own refusal is an answer to the start; any other failure is left to preparation, which names it in the run.
      if (error instanceof StudyError) throw error
      return undefined
    }
  }

  /**
   * Gives the book selection of a start that would begin a new run, for {@link StudyService.refuseMissingBookNode}.
   * @param input - The start as the tool received it.
   * @returns The configuration's `book` for arguments that parse under a key no accepted run holds; `undefined` for arguments that do not parse and for a repeat of an accepted start, which {@link StudyService.start} answers.
   * @example
   * this.bookOfNewStart(input) // => { bookId: 'interface', revision: 1, nodeId: 'theme', anchorIndex: 0 }
   */
  private bookOfNewStart(input: StartInput) {
    const parsed = startIntentSchema.safeParse(input)
    return parsed.success && !this.retainedStart(input.key).previous
      ? parsed.data.configuration.book
      : undefined
  }

  /**
   * Hashes a start's accepted intent into the key's signature.
   *
   * A repository-browser configuration is hashed with the canonical real path of `packageRoot`, so a symlinked alias and its target are one key (E10); the run itself keeps the declared value.
   * @param intent - The parsed start with `"."` already dropped.
   * @returns The SHA-256 signature compared against an earlier start of the same key.
   * @example this.startSignature(intent) // => '9f2c…'
   */
  private startSignature(intent: StartIntent): string {
    return sha256(
      JSON.stringify(
        intent.profile === REPOSITORY_BROWSER_PROFILE
          ? {
              ...intent,
              configuration: canonicalPackageRootOfConfiguration(
                intent.configuration,
                this.environment.workspace,
              ),
            }
          : intent,
      ),
    )
  }

  /** Reserves intent before prerequisite I/O so duplicate starts cannot create two runtimes. @example service.start(input).runUri */
  start(input: StartInput) {
    this.assertMutable(input.instanceId)
    // A refused run had no effect, so its key is free: the repeat is checked as a new start, and the refused run is forgotten only once that start is accepted.
    const { previous, refusal } = this.retainedStart(input.key)
    if (previous && previous.profile !== input.profile)
      throw new StudyError(
        'IDEMPOTENCY_CONFLICT',
        'Start key already names different arguments.',
      )
    if (!SUPPORTED_PROFILES.includes(input.profile))
      throw new StudyError(
        'UNSUPPORTED_PROFILE',
        `Available profiles: ${SUPPORTED_PROFILES.join(', ')}`,
      )
    // The tool boundary accepts any node-server object, so this is where every violation is listed (D4).
    if (!previous) this.assertProfileDeclaration(input)
    const parsed = startIntentSchema.safeParse(input)
    if (!parsed.success)
      throw new StudyError(
        previous ? 'IDEMPOTENCY_CONFLICT' : 'INVALID_CONFIGURATION',
        'Start arguments do not match the selected profile or accepted intent.',
        parsed.error.message,
      )
    // Absent and "." packageRoot are one configuration: drop "." before the signature and the record are taken.
    const intent =
        parsed.data.profile === REPOSITORY_BROWSER_PROFILE
          ? {
              ...parsed.data,
              configuration: canonicalizeReverseProxy(
                canonicalizePressKeys(
                  dropDefaultPackageRoot(parsed.data.configuration),
                ),
              ),
            }
          : parsed.data,
      signature = this.startSignature(intent)
    if (previous) {
      if (previous.signature !== signature)
        throw new StudyError(
          'IDEMPOTENCY_CONFLICT',
          'Start key already names different arguments.',
        )
      return this.receipt(previous)
    }
    this.refuseWhileReloadIsAwaited()
    this.assertReaderIdleFor(intent.profile)
    this.refuseWhileScriptConfirmationIsOpen()
    const holder = [...this.records.values()].find((record) => !record.stopped)
    if (holder) throw runInTheWay(holder)
    this.reserveRunSlot(refusal)
    const createdAt = this.now()
    const timeout = wholeRunLimitMs(intent)
    const record: StudyRecord = {
      ...intent,
      id: randomUUID(),
      signature,
      createdAt,
      deadlineAt: createdAt + timeout,
      cancellation: new AbortController(),
      prepared: false,
      preparation: Promise.resolve(),
      stopping: false,
      stopped: false,
      actions: new Map(),
      explanations: new Map(),
      explanationKeys: new Map(),
      sourceReveals: new Set(),
      ...(intent.profile === NODE_TEST_PROFILE
        ? { nodeStops: [], nodeEvents: [], nodePhase: 'preparing' as const }
        : {}),
      ...nodeServerRecordFields(intent.profile),
      ...nodeScriptRecordFields(intent.profile),
      ...rustTestRecordFields(intent.profile),
      ...rustBinRecordFields(intent.profile),
      ...swiftTestRecordFields(intent.profile),
      ...bashScriptRecordFields(intent.profile),
      ...phpTestRecordFields(intent.profile),
      ...chromeExtensionRecordFields(intent.profile),
      // A reader refresh can arrive before the admission answers; until then the run is not a checkpoint candidate.
      ...(intent.profile === REPOSITORY_BROWSER_PROFILE && this.recordings
        ? { historyExcluded: 'awaiting-admission' as const }
        : {}),
    }
    this.records.set(record.id, record)
    this.startKeys.set(input.key, record)
    record.preparation = this.prepare(record)
    return this.receipt(record)
  }

  /**
   * Refuses a start whose declaration does not parse for the profiles whose declarations the tool boundary leaves to the service (node-server, node-script, rust-test and chrome-extension); called by {@link StudyService.start} for a start that begins a new run.
   * @param input - The start as the tool received it.
   * @throws What {@link StudyService.assertServiceParsedDeclaration} or {@link parseChromeExtensionConfiguration} throws; nothing for another profile.
   * @example this.assertProfileDeclaration({ ...input, profile: 'chrome-extension', configuration: { ...declaration, inspections: [] } }) // throws INVALID_CONFIGURATION
   */
  private assertProfileDeclaration(input: StartInput): void {
    this.assertServiceParsedDeclaration(input)
    // A library run needs the Example's nested packageRoot; the refusal carries its reason before the generic parse.
    if (input.profile === REPOSITORY_BROWSER_PROFILE) {
      assertViteLibraryNeedsPackageRoot(input.configuration)
      assertWebpackLibraryNeedsPackageRoot(input.configuration)
    }
    if (input.profile === CHROME_EXTENSION_PROFILE)
      parseChromeExtensionConfiguration(input.configuration)
  }

  /**
   * Refuses a node-server, node-script or rust-test start whose declaration does not parse, listing every violation with its field path and naming the profile's help (`codebook://help/<profile>`); called by {@link StudyService.assertProfileDeclaration} for a start that begins a new run.
   * @param input - The start as the tool received it.
   * @throws `INVALID_CONFIGURATION` with {@link describeNodeServerConfigurationIssues} for such a start; nothing for another profile.
   * @example
   * this.assertServiceParsedDeclaration({ ...input, profile: 'node-server', configuration: { ...declaration, port: 80 } }) // throws 'configuration.port: expected an integer from 1024 to 65535, …'
   * this.assertServiceParsedDeclaration({ ...input, profile: 'rust-test', configuration: { ...declaration, testName: '-x' } }) // throws '… See codebook://help/rust-test.'
   */
  private assertServiceParsedDeclaration(input: StartInput): void {
    if (!hasServiceParsedDeclaration(input.profile)) return
    const declaration = SERVICE_PARSED_DECLARATIONS[input.profile].safeParse(
      input.configuration,
    )
    if (!declaration.success)
      throw new StudyError(
        'INVALID_CONFIGURATION',
        describeNodeServerConfigurationIssues(
          declaration.error.issues,
          input.profile,
        ),
      )
    if ('request' in declaration.data) {
      assertPlaceholdersDeclared(declaration.data)
      assertSavedDeclarationReads(declaration.data)
    }
  }

  /**
   * Refuses a start while this window waits for a reload, which would end the run and leave its replay in a library that no window opens.
   * @throws `BUSY` with what to do when the window does not reload by itself.
   * @example this.refuseWhileReloadIsAwaited() // throws between Show them here and the reload
   */
  private refuseWhileReloadIsAwaited(): void {
    if (this.isReloadAwaited?.())
      throw new StudyError(
        'BUSY',
        RUN_WAITS_FOR_RELOAD_MESSAGE,
        undefined,
        RUN_WAITS_FOR_RELOAD_RECOVERY,
      )
  }

  /**
   * Refuses a start while the learner is asked to confirm a script run: it answers BUSY with the reason a dialog is open, never the generic one.
   * @throws `BUSY` with reason `awaiting-confirmation` when a script run awaits the learner's answer.
   * @example this.refuseWhileScriptConfirmationIsOpen() // throws while the dialog is open
   */
  private refuseWhileScriptConfirmationIsOpen(): void {
    const askingScript = [...this.records.values()].find(
      (record) =>
        !record.stopped &&
        record.nodeScript?.run?.view().confirmation === 'awaiting-learner',
    )
    if (askingScript) throw this.busyWhileAsking(askingScript, 'script-run')
    const askingRustBin = [...this.records.values()].find(
      (record) =>
        !record.stopped && record.rustBin?.run?.view().state === 'confirming',
    )
    if (askingRustBin) throw this.busyWhileAsking(askingRustBin, 'rust-bin-run')
    const askingSwiftTest = [...this.records.values()].find(
      (record) =>
        !record.stopped && record.swiftTest?.run?.view().state === 'confirming',
    )
    if (askingSwiftTest)
      throw this.busyWhileAsking(askingSwiftTest, 'swift-test-run')
    const askingBashScript = [...this.records.values()].find(
      (record) =>
        !record.stopped &&
        record.bashScript?.run?.view().state === 'confirming',
    )
    if (askingBashScript)
      throw this.busyWhileAsking(askingBashScript, 'bash-script-run')
    const askingPhpTest = [...this.records.values()].find(
      (record) =>
        !record.stopped && record.phpTest?.run?.view().state === 'confirming',
    )
    if (askingPhpTest) throw this.busyWhileAsking(askingPhpTest, 'php-test-run')
  }

  /**
   * Keeps the {@link MAX_RUNS} bound of retained runs before {@link StudyService.start} reserves another one; it is the last step that can reject a start.
   * A refused or removed run holds no history, so it gives up its slot before a start is refused for the bound.
   * @param refusal - The stopped refused run whose start this one repeats; it is forgotten first, so the new run takes its slot and its key.
   * @throws A `LIMIT_EXCEEDED` {@link StudyError} when every retained run holds history.
   * @example
   * this.reserveRunSlot() // with 16 retained runs, one of them refused: forgets that run and returns
   * this.reserveRunSlot(refusal) // forgets the refused run the start repeats, then returns
   */
  private reserveRunSlot(refusal?: StudyRecord): void {
    if (refusal) this.forgetRecord(refusal)
    if (this.records.size < MAX_RUNS) return
    if (this.evictOldestExcludedRecord()) return
    throw new StudyError(
      'LIMIT_EXCEEDED',
      `This instance retains at most ${MAX_RUNS} runs; no history was evicted.`,
    )
  }

  /**
   * Frees one retained-run slot by forgetting the oldest run whose history is excluded, with its start keys; called by {@link StudyService.reserveRunSlot} when every slot is taken.
   * Runs that hold history, and a run still waiting for its admission, are never evicted.
   * @returns
   * - `true`: one refused or removed run was forgotten
   * - `false`: every retained run holds history, so nothing changed
   * @example
   * this.evictOldestExcludedRecord() // => true after a run was refused at its admission
   */
  private evictOldestExcludedRecord(): boolean {
    // Map iteration follows insertion order, so the first excluded record is the oldest.
    // A stopped server run is forgotten too: its history is on disk, where the library and the history resources read it. A stopped Rust test run holds no history at all, so it goes then as well.
    const retained = [...this.records.values()]
    // A refused or removed run goes first; a stopped server run only when no such run exists.
    const evicted =
      retained.find(
        (record) => historyExclusionState(record.historyExcluded) === 'ended',
      ) ??
      retained.find(
        (record) =>
          record.stopped &&
          record.profile !== NODE_TEST_PROFILE &&
          PROFILES_WITH_OWN_HISTORY.has(record.profile),
      )
    if (!evicted) return false
    this.forgetRecord(evicted)
    return true
  }

  /**
   * Reads what a start key already names; called first by {@link StudyService.start}.
   * A run the study library refused, or a node-test run its preparation refused before its history began, had no effect once it ended, so its key is free: it is returned apart from `previous`, no conflict check applies to it, and {@link StudyService.reserveRunSlot} forgets it once every guard of the repeat has passed. A repeat that a guard rejects therefore leaves the refused run and its receipt as they were.
   * @param key - The start key of the incoming start.
   * @returns
   * - No retained run for the key: both undefined
   * - A refused run that has ended: `refusal`
   * - Any other retained run, including a refused run that is still stopping: `previous`, whose receipt a matching start replays
   * @example
   * this.retainedStart('explain-login') // => { previous: undefined, refusal } once the library refused that run and it ended
   */
  private retainedStart(key: string): {
    previous: StudyRecord | undefined
    refusal: StudyRecord | undefined
  } {
    const named = this.startKeys.get(key)
    // A run the library or its preparation refused had no effect once it ended.
    const isStoppedRefusal =
      (named?.historyExcluded === 'refused-at-admission' ||
        named?.historyExcluded === 'refused-at-preparation') &&
      named.stopped
    return isStoppedRefusal
      ? { previous: undefined, refusal: named }
      : { previous: named, refusal: undefined }
  }

  /**
   * Drops one retained run with every start key that names it; called by {@link StudyService.evictOldestExcludedRecord} and {@link StudyService.reserveRunSlot}.
   * A later start with one of its keys begins a new run instead of replaying the forgotten receipt.
   * @param record - A run that holds no history.
   * @example
   * this.forgetRecord(refused) // this.records.has(refused.id) === false
   */
  private forgetRecord(record: StudyRecord): void {
    // Later texts about this run (Output lines, answers) must still hide its typed secrets.
    for (const secret of record.runtime?.learnerSecrets ?? [])
      if (typeof secret === 'string') this.forgottenLearnerSecrets.add(secret)
    for (const secret of record.nodeServer?.run?.learnerSecrets ?? [])
      this.forgottenLearnerSecrets.add(secret)
    // The history of an extension run stays, and can still be explained.
    if (record.profile === CHROME_EXTENSION_PROFILE)
      this.typedSecretsOfForgotten.set(
        `${this.instanceId}_${record.id}`,
        typedSecretsOf(record),
      )
    this.records.delete(record.id)
    for (const [key, keyedRecord] of this.startKeys)
      if (keyedRecord === record) this.startKeys.delete(key)
  }

  /** Refuses a `correctedSelector` on any other action than `repository-operation`, whose own check comes after the search for a repeated call's receipt ({@link StudyService.action}). @example this.assertNoStrayCorrection(record, { ...run, key: 'send', action: 'http-request', correctedSelector: '#q' }) // throws INVALID_CONFIGURATION */
  private assertNoStrayCorrection(
    record: StudyRecord,
    input: ActionInput,
  ): void {
    if (input.action !== REPOSITORY_OPERATION_ACTION)
      this.assertCorrectionWanted(record, input)
  }

  /**
   * Refuses a `correctedSelector` nobody asked for: only an operation the run refused unsent takes another selector than the declared one. Called by {@link StudyService.action} and {@link StudyService.performAction} before anything is sent.
   * @param record - The run.
   * @param input - The action as the tool received it.
   * @throws `INVALID_CONFIGURATION` for a corrected selector while no refused operation waits for one.
   * @example this.assertCorrectionWanted(record, { ...run, key: 'op-2', action: 'repository-operation', correctedSelector: '#q' })
   */
  private assertCorrectionWanted(
    record: StudyRecord,
    input: ActionInput,
  ): void {
    if (
      input.correctedSelector === undefined ||
      record.runtime?.view().operationRefused
    )
      return
    throw new StudyError(
      'INVALID_CONFIGURATION',
      'correctedSelector is taken only for an operation the run refused unsent, while the run resource shows operationRefused. Nothing was sent.',
      undefined,
      'Send the action again with a new key and without correctedSelector: the operation then uses its declared selector.',
      undefined,
      { sent: 'not-sent', runUri: this.uri(record.id) },
    )
  }

  /**
   * Finds the receipt an action key already holds, so a repeat after a lost response gets the original answer; called first by {@link StudyService.action} and {@link StudyService.requestNodeServer}.
   * @param record - The run.
   * @param key - The action's key.
   * @param signature - The key and action as this call names them.
   * @returns The stored receipt for the same key and action; `undefined` for a key no action used.
   * @throws `IDEMPOTENCY_CONFLICT` when the key names another action.
   * @example this.replayedAction(record, 'send-1', JSON.stringify(['send-1', 'http-request'])) // => the receipt of the first call
   */
  private replayedAction(record: StudyRecord, key: string, signature: string) {
    const previous = record.actions.get(key)
    if (!previous) return undefined
    if (previous.signature === signature) return previous.receipt
    throw new StudyError(
      'IDEMPOTENCY_CONFLICT',
      'Action key already names different arguments.',
      `Read ${this.uri(record.id)} for retained receipts.`,
    )
  }

  /**
   * Builds the refusal of an action that is not the one the run expects next; called by {@link StudyService.action}, which sends nothing then.
   * @param record - The run the action was meant for.
   * @param expected - The run's next action, or `undefined` when it offers none.
   * @param received - The action the request named.
   * @returns The `BUSY` error, which names the expected action and says that nothing was sent.
   * @example throw this.mismatchedActionError(record, record.runtime.view().nextAction, input.action)
   */
  private mismatchedActionError(
    record: StudyRecord,
    expected: string | undefined,
    received: string,
  ): StudyError {
    return new StudyError(
      'BUSY',
      `Expected ${expected ?? 'no further action'}, received ${received}. Do not retry this request; send the expected action.`,
      `Read ${this.uri(record.id)} for current nextActions; nothing was dispatched.`,
      `Do not retry this request. ${expected ? `Send the expected action ${expected} with a new key.` : 'The run offers no further action.'} Nothing was sent.`,
      undefined,
      {
        reason: 'action-mismatch',
        expected: expected ?? null,
        sent: 'not-sent',
        runUri: this.uri(record.id),
      },
    )
  }

  /**
   * Admits the next fixed action while replaying every original receipt across later steps and cleanup.
   * @param options - `learnerSecret`: the value the learner typed for an ask-learner operation, which {@link StudyService.sendOperation} asked for before this call.
   * @example service.action({...run, key:'operation', action:'repository-click'})
   */
  action(input: ActionInput, options?: { learnerSecret?: string }) {
    this.assertMutable(input.instanceId)
    const record = this.record(input)
    const signature = actionSignature(input)
    const replayed = this.replayedAction(record, input.key, signature)
    if (replayed) return replayed
    this.presentationController?.assertPresentationIdle()
    this.assertOperationActionable(record, input)
    // X1: every direct caller (the Study page among them) is refused until the learner confirmed; sendOperation reaches here only after "confirmed".
    if (
      input.action === REPOSITORY_OPERATION_ACTION &&
      this.needsOperationsConfirmation(record)
    )
      throw this.unconfirmedOperationsError(record, 'not-reviewed')
    if (
      !record.prepared ||
      record.stopping ||
      record.stopped ||
      record.error ||
      record.runtime?.evidence.failure ||
      this.now() >= record.deadlineAt ||
      record.runtime?.view().status !== 'ready'
    )
      throw new StudyError(
        'BUSY',
        'The run is not ready for input. Read its nextActions.',
      )
    const nextAction = record.runtime.view().nextAction
    if (nextAction !== input.action)
      throw this.mismatchedActionError(record, nextAction, input.action)
    this.assertCorrectionWanted(record, input)
    let operation: ReturnType<StudyRuntime['action']>
    try {
      operation = record.runtime.action(input.key, input.action, {
        ...options,
        correctedSelector: input.correctedSelector,
      })
    } catch (error) {
      throw new StudyError(
        String(error).includes('conflict:') ? 'BUSY' : 'RUNTIME_FAILED',
        'The action was not accepted.',
        this.sanitizedCause(error),
      )
    }
    const receipt = {
      operationId: operation.id,
      key: input.key,
      runUri: this.uri(record.id),
      // A version 3 operation answers an acceptance receipt: the input is sent in the background, its progress is in the run resource.
      ...(operation.operationIndex === undefined
        ? {}
        : {
            operationIndex: operation.operationIndex,
            accepted: true as const,
          }),
    }
    record.action = { signature, receipt }
    record.actions.set(input.key, record.action)
    return receipt
  }

  /**
   * Continues the current pause for the `codebook_continue` tool and, when the arguments carry `answer: "next"` as the run resource's continueArguments do, answers with the run's next state, so an agent needs no poll after a continuation.
   * The wait is one promise ({@link waitForNextRunState}) that settles on the run's next state change after the continuation was acknowledged. Its one bound is the earlier of the acknowledgement plus {@link ACTIVE_TIMEOUT_MS} and {@link CONTINUE_ANSWER_GRACE_MS}, and the call's start plus {@link CONTINUE_ANSWER_CALL_BUDGET_MS}. It never passes the run's own deadline: that deadline is one of the state changes that end it ({@link StudyService.nextRunState}).
   * @param input - The current pause's continuation arguments, as the run resource gave them.
   * @param signal - The request's cancellation; an abandoned request releases its wait.
   * @returns
   * - Without `answer` and for a Node test run: what {@link StudyService.continue} answers
   * - With `answer: "next"`: `accepted`, `runUri`, the run's `state` (the run resource) and `next`, which names what ended the wait: `observation` (the next pause is committed and can be continued), `ready` (the operation is done and the run waits for the next one), `result` (the result was observed and the run's final save succeeded), `failure` (the run failed, also at its deadlines) or `stopped` (the run was stopped or the service is shutting down)
   * - At the bound, and for an abandoned request: the same without `next`, with the latest state; the agent then polls
   * @throws What {@link StudyService.continue} throws; nothing is awaited after a refused continuation.
   * @example
   * const answer = await service.continueToNextState(runState.participants.browser.continueArguments)
   * // => { accepted: true, runUri, next: 'observation', state: { observations: [..., { inspectionUri }], ... } }
   */
  async continueToNextState(
    input: ContinueInput,
    signal?: AbortSignal,
  ): Promise<ContinueAnswer> {
    const startedAtMs = this.now()
    const server = this.records.get(input.runId)
    // A run the service drives through its view waits for its own next state, not for a runtime snapshot.
    const ownedRunAnswer =
      server &&
      this.continueOwnedRunToNextState(server, input, startedAtMs, signal)
    if (ownedRunAnswer) return ownedRunAnswer
    // The snapshots committed before the continuation tell the next observation from the one being continued.
    const committedBefore = new Set(
      this.records
        .get(input.runId)
        ?.runtime?.view()
        .snapshots.map((snapshot) => snapshot.id),
    )
    const receipt = await this.continue(input)
    const record = this.record(input)
    // A Node test continuation already answers at its next stop or its result.
    if (input.answer !== 'next' || record.profile === NODE_TEST_PROFILE)
      return receipt
    const waitEndsAtMs = Math.min(
      this.now() + ACTIVE_TIMEOUT_MS + CONTINUE_ANSWER_GRACE_MS,
      startedAtMs + CONTINUE_ANSWER_CALL_BUDGET_MS,
    )
    const next = await waitForNextRunState(
      () => this.nextRunState(record, committedBefore),
      () => this.now() >= waitEndsAtMs,
      signal,
    )
    return { ...receipt, ...(next && { next }), state: this.state(record) }
  }

  /**
   * Continues a run the service drives through its view (node-server, node-script, rust-test, chrome-extension) by its own profile's wait, which answers with its next state instead of a runtime snapshot; called by {@link StudyService.continueToNextState} before the wait of a repository run.
   * @param record - The run the continuation names.
   * @param input - The continuation arguments, as the run resource gave them.
   * @param startedAtMs - When the `codebook_continue` call began, the start of its call budget.
   * @param signal - The request's cancellation.
   * @returns The profile's answer; `undefined` for a run of another profile, which {@link StudyService.continueToNextState} continues itself.
   * @example this.continueOwnedRunToNextState(rustRecord, input, this.now()) // => the answer of continueRustTestToNextState
   */
  private continueOwnedRunToNextState(
    record: StudyRecord,
    input: ContinueInput,
    startedAtMs: number,
    signal?: AbortSignal,
  ): Promise<ContinueAnswer> | undefined {
    if (isNodeServerRecord(record))
      return this.continueNodeServerToNextState(
        record,
        input,
        startedAtMs,
        signal,
      )
    if (isNodeScriptRecord(record))
      return this.continueNodeScriptToNextState(
        record,
        input,
        startedAtMs,
        signal,
      )
    if (isRustTestRecord(record))
      return this.continueRustTestToNextState(
        record,
        input,
        startedAtMs,
        signal,
      )
    if (isRustBinRecord(record))
      return this.continueRustBinToNextState(record, input, startedAtMs, signal)
    if (isChromeExtensionRecord(record))
      return this.continueChromeExtensionToNextState(
        record,
        input,
        startedAtMs,
        signal,
      )
    return this.continueConfirmedRunToNextState(
      record,
      input,
      startedAtMs,
      signal,
    )
  }

  /** Continues a `swift-test`, `bash-script` or `php-test` run by its own step; `undefined` for a run of another profile. */
  private continueConfirmedRunToNextState(
    record: StudyRecord,
    input: ContinueInput,
    startedAtMs: number,
    signal?: AbortSignal,
  ): Promise<ContinueAnswer> | undefined {
    const step = this.confirmedRunStepOf(record)
    return (
      step &&
      this.continueLldbToNextState(record, input, startedAtMs, signal, step)
    )
  }

  /** Gives the pause such a run stands at and what reads its next state; read by {@link StudyService.continueConfirmedRunToNextState} before the run goes on. */
  private confirmedRunStepOf(record: StudyRecord) {
    if (isSwiftTestRecord(record))
      return {
        generationBefore: pauseGenerationOf(record.swiftTest.run),
        step: (generation: number) =>
          this.nextSwiftTestStep(record, generation),
      }
    if (isBashScriptRecord(record))
      return {
        generationBefore: pauseGenerationOf(record.bashScript.run),
        step: (generation: number) =>
          this.nextBashScriptStep(record, generation),
      }
    if (isPhpTestRecord(record))
      return {
        generationBefore: pauseGenerationOf(record.phpTest.run),
        step: (generation: number) => this.nextPhpTestStep(record, generation),
      }
    return undefined
  }

  /**
   * Names what ended the step a continuation began, read by {@link StudyService.continueToNextState} at every turn of its wait.
   * @param record - The run that was continued.
   * @param committedBefore - The ids of the snapshots committed before the continuation.
   * @returns
   * - `'failure'` once the run has an error, a runtime or evidence failure, or passed its whole-run deadline ({@link StudyService.expireAtDeadline} applies it at once instead of at the next maintenance turn)
   * - `'result'` once the runtime completed and its final save succeeded, also while the service already cleans the completed run up; `'result-not-seen'` when it completed without its declared result ({@link completedStateOf})
   * - `'stopped'` once a run that did not complete is being stopped or was cancelled, or the service is shutting down
   * - `'observation'` once a participant is paused at a snapshot committed after the continuation
   * - `'ready'` once a version 3 run waits for its next operation (API 1.76)
   * - `undefined` while the run is still on its way; a snapshot that was committed and then failed its inspection is no observation to continue, and the failure that follows it is what ends the wait
   * @example this.nextRunState(record, new Set(['browser-session:1'])) // => 'observation' once browser-session:2 is committed and paused
   */
  private nextRunState(
    record: StudyRecord,
    committedBefore: ReadonlySet<string>,
  ):
    | 'failure'
    | 'stopped'
    | 'result'
    | 'result-not-seen'
    | 'observation'
    | 'ready'
    | undefined {
    // The whole-run deadline is the run's own end: apply it now, so the answer carries it.
    this.expireAtDeadline(record)
    const runtime = record.runtime?.view()
    return (
      this.endedRunState(record, runtime, runtime?.status) ??
      this.nextObservationState(runtime, committedBefore) ??
      // The operation is done and the run waits for the next one: nothing more comes by itself.
      (runtime && waitsForOperation(runtime) ? 'ready' : undefined)
    )
  }

  /**
   * Names how a continued run ended, in the order that decides between two ends that both hold; the first half of {@link StudyService.nextRunState}, asked before the next observation is looked for.
   * @param record - The run that was continued.
   * @param runtime - The runtime's view read at this turn; `undefined` for a run without a runtime.
   * @param status - The status of that view; `undefined` without a runtime.
   * @returns
   * - `'failure'` for a failed run ({@link StudyService.hasRunFailed})
   * - `'result'` for a completed runtime whose final save settled, also while the service already cleans the completed run up; `'result-not-seen'` when it completed without its declared result ({@link completedStateOf})
   * - `'stopped'` for a run that is being stopped or was cancelled ({@link StudyService.isRunBeingStopped})
   * - `undefined` while the run is still on its way, and while a completed runtime's final save is under way ({@link StudyRuntime.isSavingCompletion})
   * @example this.endedRunState(record, runtime, 'completed') // => 'result'
   */
  private endedRunState(
    record: StudyRecord,
    runtime: RuntimeView | undefined,
    status: RuntimeView['status'] | undefined,
  ): 'failure' | 'stopped' | 'result' | 'result-not-seen' | undefined {
    if (this.hasRunFailed(record, runtime, status)) return 'failure'
    // Before the stop check: the service cleans a completed run up by itself, and that cleanup is no stop of the run. A completion whose final save is under way is no result yet: a failed save fails the run (Cycle 0047 row 241).
    if (status === 'completed')
      return record.runtime?.isSavingCompletion?.()
        ? undefined
        : completedStateOf(runtime)
    return this.isRunBeingStopped(record, status) ? 'stopped' : undefined
  }

  /**
   * Says whether a continued run failed, for the first check of {@link StudyService.endedRunState}.
   * @param record - The run that was continued.
   * @param runtime - The runtime's view read at this turn; `undefined` for a run without a runtime.
   * @param status - The status of that view; `undefined` without a runtime.
   * @returns `true` once the run has an error (the passed whole-run deadline among them), the runtime lists a failure, its evidence failed, or its status is `failed`; `false` otherwise.
   * @example this.hasRunFailed(record, runtime, 'failed') // => true
   */
  private hasRunFailed(
    record: StudyRecord,
    runtime: RuntimeView | undefined,
    status: RuntimeView['status'] | undefined,
  ): boolean {
    return (
      Boolean(
        record.error ||
        runtime?.failures.length ||
        record.runtime?.evidence.failure,
      ) || status === 'failed'
    )
  }

  /**
   * Says whether a run that did not complete is being stopped, for the last check of {@link StudyService.endedRunState}.
   * @param record - The run that was continued.
   * @param status - The status of the runtime's view; `undefined` without a runtime.
   * @returns `true` while the service is shutting down, while the run is being stopped or once it is stopped, and for a cancelled runtime; `false` otherwise.
   * @example this.isRunBeingStopped(record, 'cancelled') // => true
   */
  private isRunBeingStopped(
    record: StudyRecord,
    status: RuntimeView['status'] | undefined,
  ): boolean {
    return (
      this.stopping ||
      record.stopping ||
      record.stopped ||
      status === 'cancelled'
    )
  }

  /**
   * Names the next observation of a continued run that has not ended; the second half of {@link StudyService.nextRunState}.
   * @param runtime - The runtime's view read at this turn; `undefined` for a run without a runtime.
   * @param committedBefore - The ids of the snapshots committed before the continuation.
   * @returns `'observation'` once a participant is paused at a snapshot committed after the continuation, otherwise `undefined`.
   * @example this.nextObservationState(runtime, new Set(['browser-session:1'])) // => 'observation' once browser-session:2 is committed and paused
   */
  private nextObservationState(
    runtime: RuntimeView | undefined,
    committedBefore: ReadonlySet<string>,
  ): 'observation' | undefined {
    const isAtNextObservation = Object.values(runtime?.participants ?? {}).some(
      (participant) =>
        participant.snapshot !== undefined &&
        !committedBefore.has(participant.snapshot.id) &&
        isPausedAtSnapshot(participant, participant.snapshot),
    )
    return isAtNextObservation ? 'observation' : undefined
  }

  /**
   * Continues the pause of a run the service drives through its view, by the run's profile: node-server, node-script, rust-test or chrome-extension; the first step of {@link StudyService.continue}.
   * @param record - The run the arguments name.
   * @param input - The continuation arguments.
   * @returns The profile's continuation, which answers once it is acknowledged; `undefined` for a browser or node-test run, which {@link StudyService.continue} continues itself.
   * @example const owned = this.continueOwnedRun(record, input) // => the rust-test continuation for a rust-test run
   */
  private continueOwnedRun(record: StudyRecord, input: ContinueInput) {
    if (isNodeServerRecord(record))
      return this.continueNodeServer(record, input)
    if (isNodeScriptRecord(record))
      return this.continueNodeScript(record, input)
    if (isRustTestRecord(record)) return this.continueRustTest(record, input)
    if (isChromeExtensionRecord(record))
      return this.continueChromeExtension(record, input)
    return this.continueConfirmedRun(record, input)
  }

  /** Continues the pause of a run under a debugger of Codebook's that the learner confirmed; `undefined` for every other run. Called by {@link StudyService.continueOwnedRun}. */
  private continueConfirmedRun(record: StudyRecord, input: ContinueInput) {
    if (isRustBinRecord(record)) return this.continueRustBin(record, input)
    if (isSwiftTestRecord(record)) return this.continueSwiftTest(record, input)
    if (isBashScriptRecord(record))
      return this.continueBashScript(record, input)
    if (isPhpTestRecord(record)) return this.continuePhpTest(record, input)
    return undefined
  }

  /** Says whether a run still takes a continuation: it is not stopped nor being stopped, has no error, and its deadline has not passed. Asked by {@link StudyService.continue}. @example this.takesContinuation(stoppedRecord) // => false */
  private takesContinuation(record: StudyRecord): boolean {
    return (
      !record.stopping &&
      !record.stopped &&
      !record.error &&
      !record.cleanupError &&
      this.now() < record.deadlineAt
    )
  }

  /**
   * Continues the current pause through the runtime's atomic pause reservation, never a focused debug session, and answers once the continuation is acknowledged; called by {@link StudyService.continueToNextState} for the tool and by the Study pane's Continue.
   * `answer` in the arguments is not read here: the pane sends the run resource's arguments as they are and needs the acknowledgement only.
   * @example await service.continue(runState.participants.server.continueArguments)
   */
  async continue(input: ContinueInput) {
    this.assertMutable(input.instanceId)
    const record = this.record(input)
    this.assertReaderIdleFor(record.profile)
    const owned = this.continueOwnedRun(record, input)
    if (owned) return owned
    if (record.profile === NODE_TEST_PROFILE) {
      if (
        !record.nodeRun ||
        record.nodePhase !== 'paused' ||
        !this.takesContinuation(record) ||
        !namesTestStop(input, record.nodeStops?.at(-1))
      )
        throw new StudyError(
          'STALE_PAUSE',
          'The Node test cannot resume this historical or changed source pause.',
        )
      record.nodePhase = 'advancing'
      const continuation = this.continueNodeTest(record, record.nodeRun)
      // The run owns its continuation: a stop settles it, with its journal writes, before the seal (EN5).
      record.nodeContinuation = continuation.then(
        () => undefined,
        () => undefined,
      )
      await continuation
      return { accepted: true, runUri: this.uri(record.id) }
    }
    // A reveal accepted for this pause finishes first: resuming under it would retire the pause its reader is still presenting.
    if (record.sourceReveals.size)
      await Promise.allSettled([...record.sourceReveals])
    // The extension participant belongs to a chrome-extension run, which never reaches this path.
    if (
      !record.runtime ||
      input.participant === 'extension' ||
      !this.takesContinuation(record) ||
      record.runtime.evidence.failure
    )
      throw new StudyError(
        'STALE_PAUSE',
        'The run cannot resume this historical pause.',
      )
    try {
      await record.runtime.continue(input.participant, {
        sessionId: input.sessionId,
        threadId: input.threadId,
        generation: input.generation,
      })
    } catch (error) {
      if (error instanceof StudyError) throw error
      throw new StudyError(
        String(error).includes('conflict:') ? 'STALE_PAUSE' : 'RUNTIME_FAILED',
        'Continue was not confirmed.',
        this.sanitizedCause(error),
      )
    }
    return { accepted: true, runUri: this.uri(record.id) }
  }

  /**
   * Runs a test run's continuation to its next declared stop or to its result, with the journal entry each writes; a stop the debugger cannot place is passed over ({@link NodeTestRuntime.stopsNotReached}), so the last one leads to the result; called by {@link StudyService.continue}, which keeps the promise on the run so a stop settles it before the seal (EN5).
   * A result whose exit says the test did not pass is recorded even when the test runner's report (Vitest's or Bun's) could not confirm the cited test, and the run's error names the report ({@link OwnedNodeTestRun.complete}); an exit 0 without a confirming report rejects, so no result entry claims a pass nothing confirmed.
   * @param record - The test run.
   * @param run - Its owned Node test runtime.
   * @throws A `STALE_PAUSE` {@link StudyError} when a stop cancelled the continuation, which leaves the run without an error of its own; the run's error, naming its cause, for any other failure, after which the run is stopped.
   * @example await this.continueNodeTest(record, record.nodeRun)
   */
  private async continueNodeTest(
    record: StudyRecord,
    run: NodeTestRuntime,
  ): Promise<void> {
    let refusal: StudyError | undefined
    try {
      const next = run.hasNextStop() ? await run.advance() : undefined
      if (next) {
        await record.nodeHistoryWriter?.appendStop(next)
        record.nodeStops?.push(next)
        // A deadline that passed during the advance already marked the test failed: the late stop is journaled, the phase stays (F77).
        if (record.nodePhase === 'advancing') record.nodePhase = 'paused'
        // Only a run that stays paused at the stop can tell the agent to continue without the fact; a deadline that failed it, or a stop under way, speaks through the run resource.
        if (
          record.nodePhase === 'paused' &&
          !record.stopping &&
          !record.stopped
        )
          refusal = this.unreadRequiredFactsRefusal(record, next)
      } else await this.completeNodeTest(record, run)
    } catch (error) {
      // A stop cancelled this continuation: the run ends as stopped, without an error of its own.
      if (record.stopping || record.stopped)
        throw new StudyError(
          'STALE_PAUSE',
          'The run was stopped during this continuation; read the run resource.',
          this.sanitizedCause(error),
        )
      record.error = this.sanitizedError(
        studyErrorNamingCause(domainError(error)),
      )
      record.nodePhase = 'failed'
      queueMicrotask(() => {
        void this.stopRecord(record).catch(() => undefined)
      })
      throw record.error
    }
    // The stop is kept and the run stays paused there with its other facts; only this continuation is refused, so the agent can go on without the fact (Cycle 0052 task 5, O4).
    if (refusal) throw refusal
  }

  /**
   * Lists the required facts a journaled test stop lacks, as `<mode>:<path>`: the required inspections declared for that stop with no fact of theirs, which the debugger could not read; called by {@link StudyService.unreadRequiredFactsRefusal} and {@link StudyService.sealNodeHistory}.
   * @param record - The Node test run.
   * @param stop - One of its stops.
   * @returns The unread facts in declaration order; none for a run without a prepared configuration.
   * @example this.unreadRequiredFacts(record, stop) // => ['value:revalidatePath.mock.calls.length']
   */
  private unreadRequiredFacts(
    record: StudyRecord,
    stop: NodeTestSourceStop,
  ): string[] {
    const configuration = record.nodePrepared?.configuration
    if (!configuration) return []
    return (declaredInspectionsByStop(configuration)[stop.index] ?? [])
      .filter(
        (inspection) =>
          inspection.required &&
          !stop.facts.some(
            (fact) =>
              fact.path === inspection.path && fact.mode === inspection.mode,
          ),
      )
      .map((inspection) => `${inspection.mode}:${inspection.path}`)
  }

  /**
   * Words the refusal of a Node test continuation that reached a stop whose required facts the debugger could not read, so the agent, or the learner who pressed Continue in the Study pane, learns which fact is missing while the run stays paused at that stop (Cycle 0052 task 5, O4: MCP 1.8's error codes, no schema change; task 73: no agent-only words, since the Study pane shows the same line); called by {@link StudyService.continueNodeTest} after the stop is journaled.
   * @param record - The Node test run.
   * @param stop - The stop the continuation reached.
   * @returns An `EVIDENCE_UNAVAILABLE` {@link StudyError} naming each required `<mode>:<path>` the stop lacks, or `undefined` when it has them all.
   * @example this.unreadRequiredFactsRefusal(record, stop)?.message // => 'The continuation reached the stop at app/actions.ts:131, but the debugger could not read its required fact value:revalidatePath.mock.calls.length. …'
   */
  private unreadRequiredFactsRefusal(
    record: StudyRecord,
    stop: NodeTestSourceStop,
  ): StudyError | undefined {
    const missing = this.unreadRequiredFacts(record, stop)
    if (missing.length === 0) return undefined
    const named = missing.join(', ')
    return new StudyError(
      'EVIDENCE_UNAVAILABLE',
      `The continuation reached the stop at ${stop.source.path}:${stop.frame.line}, but the debugger could not read its required ${missing.length === 1 ? 'fact' : 'facts'} ${named}. The run stays paused at this stop with its other facts: continue without ${missing.length === 1 ? 'it' : 'them'}, or stop the run.`,
    )
  }

  /**
   * Runs a Node test to its end after its last declared stop and journals the result; called by {@link StudyService.continueNodeTest} for the final continuation.
   * A result whose test report could not confirm the cited test makes the run's error, which names the runner whose report it was (Vitest's, or Bun's for an `adapter: "bun-test"` run).
   * @param record - The Node test run.
   * @param run - Its owned runtime.
   * @example await this.completeNodeTest(record, run)
   */
  private async completeNodeTest(
    record: StudyRecord,
    run: NodeTestRuntime,
  ): Promise<void> {
    const result = await run.complete()
    record.nodeResult = result
    await record.nodeHistoryWriter?.appendResult(result, result.elapsedMs)
    // The same for a result that arrives after the deadline's failure (F77).
    if (record.nodePhase === 'advancing') record.nodePhase = 'completed'
    // The exit already says the test did not pass; the run's error names why the runner's report could not confirm the cited test.
    if (result.reportFailure !== undefined) {
      const report = nodeTestReportLabel(
        record.nodePrepared?.configuration.adapter,
      )
      record.error = this.sanitizedError(
        new StudyError(
          'RUNTIME_FAILED',
          `${describeNodeTestResult(result)}, and ${report} could not confirm the cited test: ${result.reportFailure}`,
        ),
      )
      queueMicrotask(() => {
        void this.stopRecord(record).catch(() => undefined)
      })
    }
  }

  /** Stops a run through its shared cleanup barrier; historical resources remain available. @example await service.stop({instanceId,runId}) */
  async stop(input: RunInput) {
    const record = this.record(input)
    await this.stopRecord(record)
    return this.state(record)
  }

  /**
   * Stops a run for the `codebook_stop` tool and tells the tool whether the run's history could not be sealed, so the agent never reads a failed seal as a successful stop (X1); the status item's Save calls {@link StudyService.stop} instead and keeps its own paths.
   * A repeated stop of the same run answers the same without a second seal: the run keeps its seal's failure.
   * @param input - The run's identity.
   * @returns The run's state, and the `HISTORY_SEAL_FAILED` error when a history existed and its seal (a test journal's, a browser recording's finish or read-back) failed.
   * @throws What {@link StudyService.stop} throws for a release that failed.
   * @example
   * const { state, sealFailure } = await service.stopForTool({ instanceId, runId })
   * sealFailure?.code // => 'HISTORY_SEAL_FAILED' after a full disk at the seal
   */
  async stopForTool(input: RunInput): Promise<{
    state: LiveStudy
    sealFailure?: StudyError
  }> {
    const record = this.record(input)
    await this.stopRecord(record)
    const state = this.state(record)
    const sealFailure = this.sealFailure(record, state.finalOutcome)
    return sealFailure ? { state, sealFailure } : { state }
  }

  /** Returns failed-seal details for a `node-test` run, or `undefined` when its history did not fail. */
  private nodeTestSealFailure(
    record: StudyRecord,
  ): { failure: string; reached: number; declared: number } | undefined {
    if (
      record.nodeHistoryStatus !== 'failed' ||
      record.nodeHistoryFailure === undefined
    )
      return undefined
    return {
      failure: record.nodeHistoryFailure,
      reached: record.nodeStops?.length ?? 0,
      declared:
        1 + (record.nodePrepared?.configuration.additionalStops?.length ?? 0),
    }
  }

  /** Returns failed-seal details for a `rust-bin`, `swift-test`, `bash-script` or `php-test` run, or `undefined` when no history started, it sealed cleanly, or the study was removed. */
  private confirmedLldbSealFailure(
    record: StudyRecord,
    state:
      | RustBinRecordState
      | SwiftTestRecordState
      | BashScriptRecordState
      | PhpTestRecordState
      | undefined,
  ): { failure: string; reached: number; declared: number } | undefined {
    if (
      state?.history?.status !== 'failed' ||
      isStudyRemovalExclusion(record.historyExcluded)
    )
      return undefined
    return {
      failure: state.history.failure ?? 'The history could not be sealed.',
      reached: state.run?.view().stopsReached.length ?? 0,
      declared:
        1 + (state.prepared?.configuration.additionalStops?.length ?? 0),
    }
  }

  /** Returns failed-seal details for a browser recording, or `undefined` when the study was removed or sealed cleanly. */
  private browserRecordingSealFailure(
    record: StudyRecord,
  ): { failure: string; reached: number; declared: number } | undefined {
    if (
      isStudyRemovalExclusion(record.historyExcluded) ||
      record.recordingSealFailure === undefined
    )
      return undefined
    const reached = record.runtime?.view().snapshots.length ?? 0
    return {
      failure: record.recordingSealFailure,
      reached,
      declared: record.definition
        ? configuredStops(record.definition.configuration).length
        : reached,
    }
  }

  /**
   * Resolves the failed-seal cause and stop counts for one stopped run when its existing history failed to seal; read by {@link StudyService.sealFailure}.
   */
  private sealFailureDetails(
    record: StudyRecord,
  ): { failure: string; reached: number; declared: number } | undefined {
    if (record.profile === NODE_TEST_PROFILE)
      return this.nodeTestSealFailure(record)
    if (record.profile === RUST_BIN_PROFILE)
      return this.confirmedLldbSealFailure(record, record.rustBin)
    if (record.profile === SWIFT_TEST_PROFILE)
      return this.confirmedLldbSealFailure(record, record.swiftTest)
    if (record.profile === BASH_SCRIPT_PROFILE)
      return this.confirmedLldbSealFailure(record, record.bashScript)
    if (record.profile === PHP_TEST_PROFILE)
      return this.confirmedLldbSealFailure(record, record.phpTest)
    return this.browserRecordingSealFailure(record)
  }

  /**
   * Makes the `HISTORY_SEAL_FAILED` error of a stopped run whose existing history could not be sealed; read by {@link StudyService.stopForTool}.
   * Never for a run without a history, a browser recording that failed before input, or a study the learner removed.
   * @param record - The stopped run.
   * @param finalOutcome - The run's runtime outcome, named for a run without a test result.
   * @returns The error with the run, its result or outcome and the stops reached, and the sanitized cause cut for display; `undefined` for a run whose history sealed.
   * @example this.sealFailure(record, 'demonstrated')?.message // => 'codebook_stop released run 5d… (Test passed · exit code 0, 2 of 2 stops reached) but could not seal its history.'
   */
  private sealFailure(
    record: StudyRecord,
    finalOutcome: string,
  ): StudyError | undefined {
    const details = this.sealFailureDetails(record)
    if (!details) return undefined
    const outcome = record.nodeResult
      ? describeNodeTestResult(record.nodeResult)
      : finalOutcome
    return new StudyError(
      'HISTORY_SEAL_FAILED',
      `codebook_stop released run ${record.id} (${outcome}, ${details.reached} of ${details.declared} stops reached) but could not seal its history.`,
      cutCauseForDisplay(details.failure),
    )
  }

  /**
   * Commits a labeled interpretation of one committed snapshot only after the referenced evidence and the atomic write succeed; called by the `codebook_explain` tool.
   * A value path sent without its `value:` or `type:` prefix is saved under the one captured key that has it ({@link resolveCapturedFactPaths}). An explanation of a stop the debugger bound on another line than declared is saved with Codebook's own {@link Explanation.boundPlace}, whatever its text says.
   * @param input - The run, an explanation key, the snapshot URI with its TypeScript hash, the captured fact paths and the interpretation, optionally with a complete learning summary.
   * @returns The explanation's resource URI and the captured keys it was saved under; a repeated key with the same content returns the first receipt.
   * @throws An `INVALID_REFERENCE` {@link StudyError} for an unknown snapshot, a wrong hash, an uncaptured or ambiguous path, or an unverified summary reference; `IDEMPOTENCY_CONFLICT` for a key that names other content; `BUSY` during cleanup or a removal; `EVIDENCE_UNAVAILABLE` for a new key of a stopped run whose evidence failed ({@link failedEvidenceAdvice}), before the key is reserved; `LIMIT_EXCEEDED` past the explanation limit.
   * @example await service.explain({...run, snapshotUri, sourceHash, valuePaths:['value:price'], interpretation:'Price is 24.', key:'explain-1'})
   */
  explain(input: ExplainInput): Promise<ExplanationReceipt> {
    this.assertMutable(input.instanceId)
    const record = this.record(input)
    // An extension run is saved in its durable history, through codebook_explain_node_history.
    redirectExtensionExplain(record)
    // An explanation after the removal would be written into a directory that is in the Trash.
    this.assertEvidenceAvailable(record)
    // Internal callers must satisfy the same fact bounds as MCP before reserving or persisting an explanation.
    if (!explainSchema.shape.valuePaths.safeParse(input.valuePaths).success)
      throw new StudyError(
        'INVALID_REFERENCE',
        'Select at least one captured value path within the explanation limits.',
      )
    const learningSummary =
      input.learningSummary &&
      learningSummarySchema.parse(input.learningSummary)
    const snapshot = this.snapshot(record, input.snapshotUri)
    const stopInspections = declaredInspectionsOf(record, snapshot)
    // Every returned receipt projects secret-colliding keys to `inspection:<index>` dynamically against current secrets, including cached idempotent retries.
    const projectReceipt = (receipt: ExplanationReceipt): ExplanationReceipt =>
      projectExplanationReceipt(
        receipt,
        stopInspections,
        this.learnerSecretsOfRuns(),
      )
    // A path sent without its value: or type: prefix, or as Format 28 `inspection:<index>`, is saved under the one captured key it names; the signature holds the canonical keys so retries in any spelling match.
    const { paths: valuePaths, rewritten: rewrittenPaths } =
      resolveCapturedFactPaths(
        input.valuePaths,
        snapshot.values,
        stopInspections,
      )
    const signature = JSON.stringify([
      input.snapshotUri,
      input.sourceHash,
      valuePaths,
      input.interpretation,
      learningSummary,
      input.explainers,
    ])
    const previous = record.explanationKeys.get(input.key)
    if (previous) {
      if (previous.signature !== signature)
        throw new StudyError(
          'IDEMPOTENCY_CONFLICT',
          'Explanation key already names different content.',
        )
      return this.learnerSecretsOfRuns().size === 0
        ? previous.result
        : previous.result.then(projectReceipt)
    }
    this.assertTakesExplanation(record)
    if (
      snapshotSourceHashes(snapshot).typescript !== input.sourceHash ||
      new Set(valuePaths).size !== valuePaths.length
    )
      throw new StudyError(
        'INVALID_REFERENCE',
        'Source hash or distinct value paths do not match the snapshot.',
      )
    this.assertExplanationRoom(record)
    if (learningSummary) this.assertSummaryReferences(record, learningSummary)
    const figures = this.summaryFiguresOf(record, input)
    const capturedFacts = capturedFactsOf(snapshot, valuePaths)
    const movedPlace = explanationPlace(
      this.boundPlace(record, snapshot, false),
    )
    const explanation: Explanation = {
      id: randomUUID(),
      instanceId: this.instanceId,
      runId: record.id,
      snapshotUri: input.snapshotUri,
      sourceHash: input.sourceHash,
      capturedFacts,
      ...(movedPlace && { boundPlace: movedPlace }),
      learningSummary,
      ...figures.saved,
      agentInterpretation: input.interpretation,
      createdAt: new Date(this.now()).toISOString(),
      learnerUnderstandingChanged: false,
    }
    // Reserve before the first await; write latency must not permit duplicate explanations.
    const result = Promise.resolve().then(async () => {
      try {
        await record.runtime!.evidence.flush()
        await this.saveExplanationWithSecretPermit(
          record.runtime!.evidence,
          explanation,
          stopInspections ?? [],
        )
        record.runtime!.evidence.record('agent.explanation-saved', {
          id: explanation.id,
          snapshotId: snapshot.id,
          // Every path the agent sent without its prefix, with the captured key it was saved under.
          ...(rewrittenPaths.length > 0 && { rewrittenPaths }),
        })
        await record.runtime!.evidence.flush()
        record.explanations.set(explanation.id, explanation)
        // Project once at resolution time (idempotent via `projectReceiptPath` when cached retries re-project under later secrets) so same-key callers without secrets still share the exact pending promise reference.
        return projectReceipt({
          explanationUri: this.uri(record.id, `explanations/${explanation.id}`),
          valuePaths,
          ...figures.answered,
        })
      } catch (error) {
        throw this.explanationFailure(record, error)
      }
    })
    const accepted: NonNullable<
      ReturnType<StudyRecord['explanationKeys']['get']>
    > = {
      signature,
      result,
      isSavingLearningSummary: Boolean(learningSummary),
      explanation,
    }
    record.explanationKeys.set(input.key, accepted)
    // Saved or failed, the key's explanation is no longer being written.
    const saveEnded = (): void => {
      accepted.isSavingLearningSummary = false
    }
    void result.then(saveEnded, () => {
      saveEnded()
      delete accepted.explanation
    })
    return result
  }

  /** Refuses a new explanation while the run is cleaned up or the learner deletes its study; called by {@link StudyService.explain} for a key it has not seen. @throws `BUSY`. @example this.assertTakesExplanation(stoppingRecord) // throws 'Wait for owned cleanup before adding historical explanations.' */
  private assertTakesExplanation(record: StudyRecord): void {
    if (record.stopping)
      throw new StudyError(
        'BUSY',
        'Wait for owned cleanup before adding historical explanations.',
      )
    if (record.evidenceHolds)
      throw new StudyError(
        'BUSY',
        "The learner is deleting this run's saved study; wait for it to finish.",
      )
  }

  /**
   * Refuses a new explanation that could not be saved, before its key is reserved, so the budget is not spent on it; called by {@link StudyService.explain}.
   * @param record - The run.
   * @throws `EVIDENCE_UNAVAILABLE` for a stopped run whose evidence failed, which fails every later write; `LIMIT_EXCEEDED` once the run's keys are spent.
   * @example this.assertExplanationRoom(record) // throws 'The run's explanation budget (32 keys) is spent; …'
   */
  private assertExplanationRoom(record: StudyRecord): void {
    const evidenceFailure = this.stoppedRunEvidenceFailure(record)
    if (evidenceFailure !== undefined)
      throw new StudyError(
        'EVIDENCE_UNAVAILABLE',
        failedEvidenceAdvice(evidenceFailure),
      )
    if (record.explanationKeys.size >= MAX_EXPLANATIONS)
      throw new StudyError(
        'LIMIT_EXCEEDED',
        `The run's explanation budget (${MAX_EXPLANATIONS} keys) is spent; Codebook accepts no new explanation key for this run, and a key it already accepted answers its receipt again.`,
      )
  }

  /**
   * Refuses a learning summary whose steps cite what this run did not commit: every diagram link is bound to its committed source, while prose classifications remain agent-authored claims. Called by {@link StudyService.explain}.
   * @param record - The run.
   * @param summary - The summary.
   * @throws `INVALID_REFERENCE` for a stop that is unknown or of another source, and for a result {@link StudyService.isVerifiedResult} does not confirm.
   * @example this.assertSummaryReferences(runningRecord, summary) // throws 'Step 1 ("…") cites a result this run does not have. …'
   */
  private assertSummaryReferences(
    record: StudyRecord,
    summary: LearningSummary,
  ): void {
    for (const [index, step] of summary.steps.entries()) {
      const { evidence, reference } = step
      if (!reference) continue
      if ('snapshotUri' in reference) {
        const referenced = this.snapshot(record, reference.snapshotUri)
        if (
          snapshotSourceHashes(referenced).typescript !== reference.sourceHash
        )
          throw new StudyError(
            'INVALID_REFERENCE',
            'Learning step source hash does not match its recorded snapshot.',
          )
      } else if (
        evidence !== 'observed' ||
        !this.isVerifiedResult(record, reference)
      )
        throw new StudyError(
          'INVALID_REFERENCE',
          describeRefusedResultStep(index + 1, step),
        )
    }
  }

  /**
   * Says whether a reference names the result this run ended with; asked by {@link StudyService.assertSummaryReferences}.
   * @param record - The run.
   * @param reference - The reference, as the resource's `terminalReference` gave it; one whose picture's hash holds a learner's secret came without the hash.
   * @returns `true` for a stopped run whose result was seen, with the reference's configuration and picture.
   * @example this.isVerifiedResult(record, this.state(record).terminalReference) // => true
   */
  private isVerifiedResult(
    record: StudyRecord,
    reference: Exclude<
      NonNullable<LearningSummary['steps'][number]['reference']>,
      { snapshotUri: string }
    >,
  ): boolean {
    const runtime = record.runtime?.view()
    if (!record.stopped || !record.definition || !runtime) return false
    const after = runtime.captures.after
    const afterHash =
      after?.status === 'captured' ? after.renderer?.hash : undefined
    if (afterHash === undefined || !hasReferableResult(runtime)) return false
    const isSamePicture =
      'captureHash' in reference
        ? reference.captureHash === afterHash
        : maskLearnerSecretText(afterHash, this.learnerSecretsOfRuns()) !==
          afterHash
    return (
      isSamePicture &&
      reference.configurationHash ===
        this.canonicalConfigurationHash(record, record.definition)
    )
  }

  /**
   * Finds the figures a learning summary is saved with and checks them against the run's stops so far ({@link figuresOfSummary}); called by {@link StudyService.explain} before it reserves a key.
   * What the learner typed in secret is hidden in the records and in the stops first, as the saved study hides it: a figure that needs such a value is refused now and not found empty in the replay, so a state or a guess never rests on it.
   * @param record - The run.
   * @param input - The call, whose `explainers` left out keeps the figures of the run's last summary.
   * @returns What the explanation is saved with and what the chat is answered; nothing in either for a call without figures.
   * @throws What {@link figuresOfSummary} throws.
   * @example this.summaryFiguresOf(record, input).answered.explainers // => [{ id: 'price', shows: ['stop 1 (typed): amount = "120"'] }]
   */
  private summaryFiguresOf(
    record: StudyRecord,
    input: Pick<ExplainInput, 'explainers' | 'learningSummary'>,
  ): {
    saved: Pick<Explanation, 'explainers'>
    answered: Pick<ExplanationReceipt, 'explainers'>
  } {
    const { definition, runtime } = record
    const secrets = this.learnerSecretsOfRuns()
    const offered = maskLearnerSecretData(input.explainers, secrets)
    const figures = figuresOfSummary(offered, {
      summary: input.learningSummary,
      earlier: [...record.explanationKeys.values()].findLast(
        (accepted) => accepted.explanation?.learningSummary,
      )?.explanation?.explainers,
      stopsOf: () => {
        if (!definition || !runtime) return []
        const stops = recordedStopsOfStudy(
          definition.configuration,
          runtime.view().snapshots,
        )
        return maskLearnerSecretData(stops, secrets).map((stop, index) => ({
          ...stop,
          // The executed text only proves which variable a stop reads and is never shown; a mask in it would move the places it is asked about.
          sourceText: stops[index]?.sourceText,
          // The saved study tells an inspected value whose name is hidden by its place alone ({@link projectUnpersistedObservation}), where no figure finds it.
          facts: stop.facts.filter(
            ({ path }, place) => path === stops[index]?.facts[place]?.path,
          ),
        }))
      },
      maskText: (text) => this.maskLearnerSecretsInText(text),
    })
    return figures
      ? {
          saved: { explainers: figures.records },
          answered: { explainers: figures.drawn },
        }
      : { saved: {}, answered: {} }
  }

  /**
   * Gives the failure of a stopped run's evidence, which refuses every further explanation of the run: the evidence keeps its first failure, so a later write fails at the same failure ({@link Evidence.flush}); read by {@link StudyService.explain} before it reserves a key and by {@link StudyService.state} for the run resource's advice.
   * @param record - The run.
   * @returns
   * - The evidence's failure for a stopped run whose evidence failed, at its stop or after it (an explanation's save after the result)
   * - `undefined` for a run that has not stopped, has no runtime, or whose evidence writes
   * @example this.stoppedRunEvidenceFailure(stoppedRecord) // => 'Error: ENOSPC: no space left on device, write' after a learning summary's save failed on a full disk
   */
  private stoppedRunEvidenceFailure(record: StudyRecord): string | undefined {
    return record.stopped ? record.runtime?.evidence.failure : undefined
  }

  /**
   * Names and journals an explanation whose save failed, for the agent's `codebook_explain` answer; called by {@link StudyService.explain} when the explanation's evidence write or flush rejected.
   * A running run fails with the write: its error is the explanation's, and its runtime journals that as `run.failed`, as every other failure path of a run does (Cycle 0046 row 665). A run that already stopped keeps its outcome and terminal reason: an explanation accepted after the end (a learning summary saved after the result) is no part of the run, and a stopped runtime's `fail` journals nothing (`ConfiguredBrowserRun.fail` returns at once while it cleans up), so the failure is journaled as `explanation.failed` instead, past a refusal of the evidence too ({@link Evidence.recordFailure}); a `run.failed` after the end would read as the end of a failed run (row 699). A removed study's write names its removal, not the storage path ({@link StudyService.evidenceFailureCause}).
   * @param record - The run the explanation belongs to.
   * @param error - What the save rejected with.
   * @returns The `EVIDENCE_UNAVAILABLE` error the explanation is refused with, whose message names the cause.
   * @example
   * throw this.explanationFailure(stoppedRecord, new Error('ENOSPC: no space left on device, write'))
   * // the run's journal ends with explanation.failed "Explanation was not committed. Cause: ENOSPC: no space left on device, write"; its outcome is as it was
   */
  private explanationFailure(record: StudyRecord, error: unknown): StudyError {
    const message = 'Explanation was not committed.',
      failure = this.writeFailureError(record, message, String(error))
    // A run that ended keeps its outcome; its journal keeps the failure as an event of its own (row 699).
    if (record.stopped) {
      record.runtime!.evidence.recordFailure(
        failure.message,
        'explanation.failed',
      )
      return failure
    }
    record.error = failure
    // A study found removed later words this error by its removal (row 700).
    record.errorSource = {
      kind: 'write',
      message,
      failure: this.sanitizedCause(error),
    }
    // The run fails with the write: its runtime journals the cause as run.failed, as every other failure path of a run does (Cycle 0046 row 665).
    record.runtime!.fail(record.error.message)
    return failure
  }

  /**
   * Makes the error of a failed evidence write, the run's evidence failure at the maintenance turn or an explanation's save, whose message names its cause; called by {@link StudyService.maintain}, by {@link StudyService.explanationFailure} and, once the study turns out removed, by {@link StudyService.wordFailuresByRemoval}, so each words the same failure the same way.
   * The cause is the write's own failure without its private paths ({@link sanitizeCause}: a write error names the evidence file under the storage folder, F256), or the removal's sentence for a run whose saved study was removed ({@link StudyService.evidenceFailureCause}, rows 667 and 700).
   * @param record - The run whose write failed.
   * @param message - What failed: `'Evidence buffering or persistence failed.'` or `'Explanation was not committed.'`.
   * @param failure - The write's failure, raw or already sanitized.
   * @returns An `EVIDENCE_UNAVAILABLE` {@link StudyError} whose message names its cause ({@link studyErrorNamingCause}).
   * @example
   * this.writeFailureError(record, 'Evidence buffering or persistence failed.', 'Error: ENOSPC: no space left on device, write').message
   * // => 'Evidence buffering or persistence failed. Cause: ENOSPC: no space left on device, write'
   */
  private writeFailureError(
    record: StudyRecord,
    message: string,
    failure: string,
  ): StudyError {
    return studyErrorNamingCause(
      new StudyError(
        'EVIDENCE_UNAVAILABLE',
        message,
        this.evidenceFailureCause(record, this.sanitizedCause(failure)),
      ),
    )
  }

  /** Commits editor-agent learning after MCP submits it, binding every sequence link to the selected sealed Node journal.
   * @param input - Workspace-owned history identity, optimistic revision and authored learning content.
   * @param profile - Optional exact non-browser profile when invoked from the Study pane so colliding study ids target the selected store.
   * @returns The newly saved revision and content.
   * @throws When storage is missing, the study id is ambiguous across stores, the expected revision is stale or a sequence reference does not match the journal.
   * @example await service.explainNodeHistory({ studyId, expectedRevision: 0, content })
   */
  async explainNodeHistory(
    input: ExplainNodeHistoryInput,
    profile?: NodeHistoryProfile,
  ) {
    this.assertMutable(this.instanceId)
    // The content is parsed below with the schema of the profile the study id resolves to; the rest is strict as before.
    const { content, ...rest } = input
    const identity = explainNodeHistorySchema
      .pick({ studyId: true, expectedRevision: true, explainers: true })
      .parse(rest)
    this.assertExtensionRunSavableForExplain(identity.studyId, profile)
    if (!this.nodeHistoryStore)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'Workspace-bound Node history storage is unavailable.',
      )
    const store = this.nodeHistoryStore
    // Resolve strictly by explicit profile when given, or uniquely across all non-browser stores when omitted.
    const resolved = this.resolveExplainNodeHistoryTarget(
      identity.studyId,
      profile,
    )
    try {
      const { studyId, expectedRevision, explainers } = identity
      if (resolved?.profile === 'chrome-extension') {
        const { store: extensionStore } = resolved
        // A history another window still records is refused as this window's own is.
        if ((await extensionStore.summarize(studyId))?.status === 'recording')
          throw new StudyError(
            'HISTORY_STILL_RECORDING',
            EXTENSION_HISTORY_STILL_RECORDING_TEXT,
          )
        const extensionMaterial = await withKnownNodeHistory(
          extensionStore,
          studyId,
          async () =>
            extensionStore.saveLearningMaterial(
              studyId,
              expectedRevision,
              parseExplanation(
                chromeExtensionLearningMaterialContentSchema,
                // The chat can have read a typed value on the page itself.
                maskExplanation(
                  withoutStopIndexes(content),
                  this.extensionExplanationMask(studyId),
                ),
              ),
              await this.maskedFigures(
                explainers,
                async () => {
                  const { entries } = await extensionStore.read(studyId)
                  return entries.filter((entry) => entry.type === 'capture')
                },
                this.extensionExplanationMask(studyId),
              ),
            ),
        )
        await this.refreshExtensionSummary(studyId)
        return await this.showSavedExplanation(
          extensionStore,
          extensionMaterial,
          'chrome-extension',
        )
      }
      // An unknown id, or a history removed while it is saved, is a reference to correct, as at the history's resources (Cycle 0052 tasks 60, 75).
      if (resolved?.profile === 'node-server') {
        const { store: serverStore } = resolved
        const serverMaterial = await withKnownNodeHistory(
          serverStore,
          studyId,
          async () =>
            serverStore.saveLearningMaterial(
              studyId,
              expectedRevision,
              parseExplanation(
                nodeServerLearningMaterialContentSchema,
                // The chat may have read a carried value at the stop that made it, before the answer said what it is.
                maskExplanation(content, (value) =>
                  this.maskLearnerSecretsInData(value),
                ),
              ),
              await this.maskedFigures(explainers, async () => {
                const { entries } = await serverStore.read(studyId)
                return entries.filter((entry) => entry.type === 'stop')
              }),
            ),
        )
        await this.refreshNodeServerSummary(studyId)
        return await this.showSavedExplanation(
          serverStore,
          serverMaterial,
          'node-server',
        )
      }
      if (isEndClosedHistory(resolved))
        return await this.saveEndClosedLearning(resolved, identity, content)
      const material = await withKnownNodeHistory(store, studyId, () =>
        store.saveLearningMaterial(
          studyId,
          expectedRevision,
          parseExplanation(
            nodeTestLearningMaterialContentSchema,
            withoutStopIndexes(content),
          ),
          explainers,
        ),
      )
      await this.cacheNodeLearning(studyId, material)
      return await this.showSavedExplanation(store, material, 'node-test')
    } catch (error) {
      throw this.describeMaterialFailure(error, identity)
    }
  }

  /**
   * Hides what the learner typed in secret in the figures of a server's or an extension's replay, but not in the name of a value the recording holds ({@link keepInspectedNames}).
   * Called by {@link StudyService.explainNodeHistory}.
   * @param offered - The figures as the chat sent them.
   * @param readStops - Reads what the recording holds of its stops, the inspected values by `<mode>:<path>`; called only when something was hidden.
   * @param mask - Hides it; for an extension's replay also what its actions typed ({@link extensionExplanationMask}).
   */
  private async maskedFigures(
    offered: ExplainNodeHistoryInput['explainers'],
    readStops: () => Promise<
      readonly {
        facts: Readonly<Record<string, unknown>>
        debuggerSnapshot: ReplayDebugSnapshot
      }[]
    >,
    mask = <Value>(value: Value): Value => this.maskLearnerSecretsInData(value),
  ): Promise<ExplainNodeHistoryInput['explainers']> {
    const masked = mask(offered)
    if (!offered || !masked || masked === offered) return masked
    const stops = await readStops()
    const inspected = new Set(
      stops.flatMap(({ facts }) =>
        // A mode holds no colon.
        Object.keys(facts).map((key) => key.slice(key.indexOf(':') + 1)),
      ),
    )
    return keepInspectedNames(
      masked,
      offered,
      (name) =>
        inspected.has(name) ||
        stops.some(
          ({ debuggerSnapshot }) =>
            variablesAt(debuggerSnapshot, name).length > 0,
        ),
    )
  }

  /**
   * Shows a saved explanation with its figures in the open replay of that history without a reopen, and tells the chat what each figure now shows.
   * Called by {@link StudyService.explainNodeHistory} for every profile once the store saved the explanation. Figures that cannot be read right after the save stay for the replay's next open.
   * @param store - The store that saved it.
   * @param material - The saved revision.
   * @param profile - The history's profile, so that a replay of another one with the same id is left alone.
   * @returns The material, with `explainers` when it has figures: each figure's id and its rows or steps in words.
   * @example await this.showSavedExplanation(store, material, 'node-test') // => { revision: 1, content: { … }, explainers: [{ id: 'card', shows: ['stop 18: x = 900'] }] }
   */
  private async showSavedExplanation<
    Material extends NodeLearningMaterialOfHistory,
  >(
    store: Pick<NodeTestHistoryStore, 'readFigures'>,
    material: Material,
    profile: NodeHistoryProfile,
  ): Promise<Material & { explainers?: ReturnType<typeof drawnFigureOf>[] }> {
    // None when a later save already stands there: that one shows itself, with its own figures.
    const figures = await store
      .readFigures(material.studyId, material.revision)
      .catch(() => undefined)
    this.presentationController?.nodeHistoryLearningMaterialSaved(
      material.studyId,
      material,
      profile,
      figures,
    )
    return !figures || figures.length === 0
      ? material
      : {
          ...material,
          explainers: figures.map((figure) =>
            drawnFigureOf(
              figure,
              (text) => this.maskLearnerSecretsInText(text),
              material.content,
            ),
          ),
        }
  }

  /** Refuses an active unsavable `chrome-extension` run before reading stores when `explainNodeHistory` targets it (explicitly or with omitted profile). */
  private assertExtensionRunSavableForExplain(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
  ): void {
    if (profile && profile !== CHROME_EXTENSION_PROFILE) return
    const extensionRun = this.extensionRunOf(studyId)
    if (extensionRun) this.assertExtensionHistorySavable(extensionRun)
  }

  /** Finds the extension run of this window whose history a study id names. Called before an explanation of it is saved. @example this.extensionRunOf(studyId)?.id // => undefined for a replay of an earlier session */
  private extensionRunOf(
    studyId: StudyId,
  ): ChromeExtensionStudyRecord | undefined {
    return [...this.records.values()].find(
      (record): record is ChromeExtensionStudyRecord =>
        record.profile === CHROME_EXTENSION_PROFILE &&
        studyId === `${this.instanceId}_${record.id}`,
    )
  }

  /**
   * Makes the mask of an explanation of an extension run: it hides what the learner typed, and what the run's actions typed into fields that take a secret, which the chat can repeat in a sentence.
   * Called by {@link explainNodeHistory} for its sentences and its figures. A replay of an earlier session has no run here any more, so nothing knows what its actions typed.
   * @param studyId - The history that is explained.
   * @returns The mask.
   * @example this.extensionExplanationMask(studyId)('It keeps hunter2') // => 'It keeps [masked]'
   */
  private extensionExplanationMask(
    studyId: StudyId,
  ): <Value>(value: Value) => Value {
    const run = this.extensionRunOf(studyId)
    const typed = run
      ? typedSecretsOf(run)
      : (this.typedSecretsOfForgotten.get(studyId) ?? [])
    const maskTyped = createTypedSecretMask(() => typed)
    return (value) => {
      const shown = this.maskLearnerSecretsInData(value)
      return typed.length === 0 || shown === undefined
        ? shown
        : changeEveryString(shown, maskTyped)
    }
  }

  /**
   * Resolves the exact non-browser store for `explainNodeHistory`, honoring an explicit profile from the Study pane or requiring a unique match across all stores when omitted.
   * @param studyId - Target history study id.
   * @param profile - Optional explicit non-browser profile.
   * @returns The matched store entry, or `undefined` to fall through to the workspace's `node-test` store.
   * @throws `INVALID_REFERENCE` when multiple non-browser stores hold `studyId` and no profile was given.
   */
  private resolveExplainNodeHistoryTarget(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
  ): ResolvedNodeHistory | undefined {
    if (!this.nodeHistoryRepository) {
      if (profile && profile !== 'node-test')
        throw new StudyError('NOT_FOUND', 'No Node history has this study id.')
      return undefined
    }
    if (profile) return this.nodeHistoryRepository.storeFor(profile)
    const match = this.nodeHistoryRepository.resolveUnique(studyId)
    if (match.status === 'ambiguous')
      throw new StudyError(
        'INVALID_REFERENCE',
        'More than one saved replay shares this study id.',
      )
    return match.status === 'found' ? match.resolved : undefined
  }

  /** Reads a history's verdicts again after its material was saved, through its profile's own summary. */
  private refreshEndClosedSummary(
    profile: EndClosedHistory['profile'],
    studyId: StudyId,
  ): Promise<void> {
    switch (profile) {
      case RUST_TEST_PROFILE:
        return this.refreshRustTestSummary(studyId)
      case RUST_BIN_PROFILE:
        return this.refreshRustBinSummary(studyId)
      case SWIFT_TEST_PROFILE:
        return this.refreshSwiftTestSummary(studyId)
      case BASH_SCRIPT_PROFILE:
        return this.refreshBashScriptSummary(studyId)
      case PHP_TEST_PROFILE:
        return this.refreshPhpTestSummary(studyId)
      case NODE_SCRIPT_PROFILE:
        return this.refreshNodeScriptSummary(studyId)
    }
  }

  /**
   * Saves the learning material of a history closed by one `end` (node-script or rust-test): the content is parsed with the script's material schema, whose steps cite a stop (with its source hash), an output (with its channel) or the end, checked against the journal, and saved in that profile's store; then that run's verdicts are read again and an open replay shows the new revision.
   * A partial run (stops never reached, stopped, failed, a limit, or an exit before the first stop) saves like a complete one: its missing parts are named by the summary's verdicts.
   * Called by {@link StudyService.explainNodeHistory} for an id {@link isEndClosedHistory} accepts, so that method keeps one path for both profiles.
   * @param resolved - The resolved script or Rust test history.
   * @param identity - The history's id, the revision the agent expected and the records of the figures.
   * @param content - The authored content, not yet parsed.
   * @returns The saved material with its new revision.
   * @throws `NOT_FOUND` for an id without a history folder; `INVALID_REFERENCE` for a step or a figure the journal does not hold; a revision conflict for a stale `expectedRevision`.
   * @example await this.saveEndClosedLearning(resolved, { studyId, expectedRevision: 0 }, content)
   */
  private async saveEndClosedLearning(
    resolved: EndClosedHistory,
    {
      studyId,
      expectedRevision,
      explainers,
    }: Omit<ExplainNodeHistoryInput, 'content'>,
    content: unknown,
  ) {
    const { store, profile } = resolved
    const material = await withKnownNodeHistory(store, studyId, () =>
      store.saveLearningMaterial(
        studyId,
        expectedRevision,
        parseEndClosedContent(content, profile),
        explainers,
      ),
    )
    await this.refreshEndClosedSummary(profile, studyId)
    return this.showSavedExplanation(store, material, profile)
  }

  /**
   * Refuses to save the learning of a chrome-extension run whose history cannot take it yet, at once and with no wait: still recording (stop the run first), never started (the run's `historyIssue`) or failed.
   * @param record - The chrome-extension run named by the study id.
   * @throws `HISTORY_STILL_RECORDING` while the run's history records; `EVIDENCE_UNAVAILABLE` with the cause for a run without a history; `HISTORY_SEAL_FAILED` for a history that could not be sealed. Nothing is written in any case.
   * @example this.assertExtensionHistorySavable(record) // throws for a run that is still live
   */
  private assertExtensionHistorySavable(record: StudyRecord): void {
    const history = record.chromeExtension?.history
    if (!history)
      throw new StudyError(
        'EVIDENCE_UNAVAILABLE',
        record.chromeExtension?.historyUnavailable ??
          'This extension run recorded no history, so there is nothing to save.',
        undefined,
        'Tell the learner the cause; do not claim a saved replay.',
      )
    // A history removed as empty at the seal has nothing to save.
    if (history.isRemovedAsEmpty)
      throw new StudyError(
        'EVIDENCE_UNAVAILABLE',
        history.appendFailure ?? EXTENSION_HISTORY_EMPTY_MESSAGE,
        undefined,
        EXTENSION_HISTORY_EMPTY_NEXT,
      )
    if (history.status === 'failed')
      throw new StudyError(
        'HISTORY_SEAL_FAILED',
        history.failure ?? 'The history could not be sealed.',
      )
    if (history.status === 'recording')
      throw new StudyError(
        'HISTORY_STILL_RECORDING',
        EXTENSION_HISTORY_STILL_RECORDING_TEXT,
      )
  }

  /**
   * Says whether a chrome-extension run has a sealed history without a saved explanation, so `save-node-learning` is offered.
   * @param record - The extension run.
   * @returns `true` for a sealed, readable history that nothing explains yet.
   * @example this.isExtensionUnexplained(record) // => true for a sealed history with no material
   */
  private isExtensionUnexplained(record: StudyRecord): boolean {
    if (isStudyRemovalExclusion(record.historyExcluded)) return false
    const history = record.chromeExtension?.history
    if (history?.status !== 'sealed') return false
    const summary = history.sealed?.summary
    return (
      summary?.verification === 'verified' &&
      summary.learningCoverage !== 'saved'
    )
  }

  /**
   * Waits until the history of a run that is over stands whole on the disk, for {@link ENDED_HISTORY_WAIT_MS} at most.
   *
   * Why: the seal begins as the run ends and goes on by itself. A chat that was told `ended` before it was through read a history without its last stop, and a run that did not know yet of the explanation the chat had just saved (seen on a busy computer, 2026-12-28).
   * Called for the answer of a continuation, and by {@link readResource} for a run and for a history. A run that still goes on, and one without a history, has nothing to wait for.
   *
   * @param record - Any run.
   * @param withinMs - What is left of the caller's own time; none for a read.
   * @example await service.settleEndedHistory(record)
   */
  async settleEndedHistory(
    record: StudyRecord,
    withinMs = Number.POSITIVE_INFINITY,
  ): Promise<void> {
    await settledWithin(
      this.wholeHistoryOf(record),
      Math.max(0, Math.min(withinMs, this.endedHistoryWaitMs)),
    )
  }

  /** Gives what the history of a run that is over waits for: its seal or, where the run is released first (a script, a page of an extension, a stopped run), that release, which ends with the seal. `undefined` for a run that goes on or has none. Called by {@link StudyService.settleEndedHistory}. */
  private wholeHistoryOf(record: StudyRecord): Promise<unknown> | undefined {
    const statesByProfile = [
      record.nodeServer,
      record.nodeScript,
      record.rustTest,
      record.rustBin,
      record.swiftTest,
      record.bashScript,
      record.phpTest,
      record.chromeExtension,
    ]
    // A run has one profile, so one of them at most has a history.
    const history = statesByProfile.find((state) => state?.history)?.history
    if (history?.status !== 'recording') return history?.whenSealed()
    // A release that fails tells the run so itself; the wait only ends.
    return record.stopPromise
      ? record.stopPromise.catch(() => undefined)
      : history.whenSealed()
  }

  /** Waits as {@link StudyService.settleEndedHistory} for the run of a history, where this window holds it. Called before a history is read for a chat. @example await service.settleHistoryOf(studyId) */
  async settleHistoryOf(studyId: StudyId): Promise<void> {
    const record = this.recordOfStudyId(studyId)
    if (record) await this.settleEndedHistory(record)
  }

  /**
   * Finds the run this window holds for a history's study id.
   * @param studyId - The history's id, `<instance id>_<run id>`.
   * @returns The run's record, or `undefined` for a run another window holds.
   * @example this.recordOfStudyId(`${this.instanceId}_${record.id}`) // => record
   */
  private recordOfStudyId(studyId: StudyId): StudyRecord | undefined {
    return [...this.records.values()].find(
      (candidate) => `${this.instanceId}_${candidate.id}` === studyId,
    )
  }

  /**
   * Starts a stored summary read, or joins the one in flight for the study, so a stalled store holds one pending read and not one per run resource poll; the entry lives only until its read settles.
   * @param reads - The in-flight reads of one history kind, by study id.
   * @param studyId - The history to summarize.
   * @param summarize - Starts the stored read.
   * @param joinReadInFlight - `true` for a resource read, which may share the read in flight; a read after a material save starts its own.
   * @param timeoutMs - How long the caller waits; a read that outlives it keeps running.
   * @returns The summary, or `undefined` for a failed or too slow read.
   * @example const reading = this.sharedSummaryRead(this.extensionSummaryReads, studyId, () => histories.summarize(studyId), true, 5_000)
   */
  private async sharedSummaryRead<Summary>(
    reads: Map<StudyId, Promise<Summary | undefined>>,
    studyId: StudyId,
    summarize: () => Promise<Summary>,
    joinReadInFlight: boolean,
    timeoutMs: number,
  ): Promise<Summary | undefined> {
    let reading = joinReadInFlight ? reads.get(studyId) : undefined
    if (!reading) {
      const started = summarize().catch(() => undefined)
      reading = started
      reads.set(studyId, started)
      void started.finally(() => {
        if (reads.get(studyId) === started) reads.delete(studyId)
      })
    }
    return waitWithin(reading, {
      timeoutMs,
      signal: new AbortController().signal,
      sleep: sleepUntilAborted,
    })
  }

  /**
   * Reads an extension history's verdicts again after its material was saved, so the run resource reads the coverage of the latest material; a run this window does not hold, or one not sealed yet, keeps nothing to refresh.
   * @param studyId - The history the material explains.
   * @example await this.refreshExtensionSummary(studyId)
   */
  private async refreshExtensionSummary(
    studyId: StudyId,
    joinReadInFlight = false,
  ): Promise<void> {
    const sealed =
      this.recordOfStudyId(studyId)?.chromeExtension?.history?.sealed
    const histories = this.nodeHistoryRepository?.extensionHistories
    if (!sealed || !histories) return
    // Only the latest read of a history writes its summary, so an older read that finishes last cannot overwrite a newer revision's coverage.
    const request = (this.extensionSummaryGenerations.get(sealed) ?? 0) + 1
    this.extensionSummaryGenerations.set(sealed, request)
    const summary = await this.sharedSummaryRead(
      this.extensionSummaryReads,
      studyId,
      () => histories.summarize(studyId),
      joinReadInFlight,
      this.chromeExtensionHistorySealBoundMs,
    )
    // A failed or too slow read keeps the sealed summary, and an older read never overwrites a newer one.
    if (summary && this.extensionSummaryGenerations.get(sealed) === request)
      sealed.summary = summary
  }

  /**
   * Reads the stored history's verdicts again when a chrome-extension run's resource is read, so the coverage follows the material another window saved; a run without a sealed history keeps nothing to refresh.
   * Called by {@link readResource} before it states a run.
   * @param record - The run whose resource is read.
   * @example await service.refreshExtensionVerdicts(record)
   */
  async refreshExtensionVerdicts(record: StudyRecord): Promise<void> {
    if (record.profile !== CHROME_EXTENSION_PROFILE) return
    await this.refreshExtensionSummary(`${this.instanceId}_${record.id}`, true)
  }

  /**
   * Says whether a server run has a sealed history, with a request sent, that has no saved explanation.
   * @param record - The server run.
   * @returns `true` while the chat can still save material for the history.
   * @example this.isNodeServerUnexplained(record) // => true for a sealed history with no material
   */
  private isNodeServerUnexplained(record: StudyRecord): boolean {
    if (isStudyRemovalExclusion(record.historyExcluded)) return false
    const server = record.nodeServer
    // A run that never sent its request leaves no history to explain.
    return isSealedUnexplained(server?.history) && !!server?.run?.view().request
  }

  /**
   * Reads a server history's verdicts again after its material was saved, so the run resource and Save read the coverage of the latest material; a run this window does not hold, or one not sealed yet, keeps nothing to refresh.
   * @param studyId - The history the material explains.
   * @example await this.refreshNodeServerSummary(studyId)
   */
  private async refreshNodeServerSummary(
    studyId: StudyId,
    joinReadInFlight = false,
  ): Promise<void> {
    const sealed = this.recordOfStudyId(studyId)?.nodeServer?.history?.sealed
    const histories = this.nodeHistoryRepository?.serverHistories
    // Without a repository there is nothing to read again; the summary the seal read stays.
    if (!sealed || !histories) return
    // Only the latest read of a history writes its summary, so an older read that finishes last cannot overwrite a newer revision's coverage.
    const request = (sealed.summaryReads ?? 0) + 1
    sealed.summaryReads = request
    // A `summarize` that outlives the bound keeps running; its late answer is applied below only if no newer read started meanwhile.
    // A read after a material save always starts its own, since the one in flight may predate the save.
    const summary = await this.sharedSummaryRead(
      this.nodeServerSummaryReads,
      studyId,
      () => histories.summarize(studyId),
      joinReadInFlight,
      this.nodeServerHistorySealBoundMs,
    )
    // A failed, empty or too slow read keeps the sealed summary, and an older read never overwrites a newer one.
    if (summary && sealed.summaryReads === request) sealed.summary = summary
  }

  /**
   * Reads the stored history's verdicts again when a node-server run's resource is read, so the coverage and the missing lists follow the material another window saved after this window sealed the history, and not only the seal and this window's own saves; a run without a sealed history keeps nothing to refresh.
   * Called by {@link readResource} before it states a run.
   * @param record - The run whose resource is read.
   * @example await service.refreshNodeServerVerdicts(record)
   */
  async refreshNodeServerVerdicts(record: StudyRecord): Promise<void> {
    if (record.profile !== NODE_SERVER_PROFILE) return
    await this.refreshNodeServerSummary(`${this.instanceId}_${record.id}`, true)
  }

  /**
   * Says whether a script run has a sealed history, with a stop captured, that has no saved explanation.
   * @param record - The script run.
   * @returns `true` while the chat can still save material for the history.
   * @example this.isNodeScriptUnexplained(record) // => true for a sealed history with no material
   */
  private isNodeScriptUnexplained(record: StudyRecord): boolean {
    if (isStudyRemovalExclusion(record.historyExcluded)) return false
    const script = record.nodeScript
    // A run that captured no stop leaves no history to explain.
    return (
      isSealedUnexplained(script?.history) &&
      !!script?.run?.view().captures.length
    )
  }

  /**
   * Reads a script history's verdicts again after its material was saved, or when its resource is read, so the run resource and Save read the coverage of the latest material; a run this window does not hold, or one not sealed yet, keeps nothing to refresh.
   * @param studyId - The history the material explains.
   * @param joinReadInFlight - `true` for a resource read, which may share the read in flight.
   * @example await this.refreshNodeScriptSummary(studyId)
   */
  private async refreshNodeScriptSummary(
    studyId: StudyId,
    joinReadInFlight = false,
  ): Promise<void> {
    await this.refreshSealedSummary(
      studyId,
      this.recordOfStudyId(studyId)?.nodeScript?.history?.sealed,
      this.nodeHistoryRepository?.scriptHistories,
      this.nodeScriptSummaryReads,
      joinReadInFlight,
    )
  }

  /**
   * Reads the stored history's verdicts again when a node-script run's resource is read, so the coverage follows the material another window saved; a run without a sealed history keeps nothing to refresh.
   * Called by {@link readResource} before it states a run.
   * @param record - The run whose resource is read.
   * @example await service.refreshNodeScriptVerdicts(record)
   */
  async refreshNodeScriptVerdicts(record: StudyRecord): Promise<void> {
    if (record.profile !== NODE_SCRIPT_PROFILE) return
    await this.refreshNodeScriptSummary(`${this.instanceId}_${record.id}`, true)
  }

  /**
   * Says whether a Rust test run has a sealed history with a verified summary that has no saved explanation, so `save-node-learning` is offered.
   * The history's own summary decides, not the run's captures: an ignored test, or one that never reached a declared line, keeps its output and its end to explain, and a history that recorded nothing was removed at its seal, so it has no summary.
   * @param record - The rust-test run.
   * @returns `true` while the chat can still save material for the history.
   * @example this.isRustTestUnexplained(record) // => true for a sealed history with no material
   */
  private isRustTestUnexplained(record: StudyRecord): boolean {
    if (isStudyRemovalExclusion(record.historyExcluded)) return false
    const history = record.rustTest?.history
    // Only a sealed history can be saved.
    if (history?.status !== 'sealed') return false
    const summary = history.sealed?.summary
    return (
      summary?.verification === 'verified' &&
      summary.learningCoverage !== 'saved'
    )
  }

  /**
   * Reads a Rust test history's verdicts again after its material was saved, or when its resource is read, so the run resource and Save read the coverage of the latest material; a run this window does not hold, or one not sealed yet, keeps nothing to refresh.
   * @param studyId - The history the material explains.
   * @param joinReadInFlight - `true` for a resource read, which may share the read in flight.
   * @example await this.refreshRustTestSummary(studyId)
   */
  private async refreshRustTestSummary(
    studyId: StudyId,
    joinReadInFlight = false,
  ): Promise<void> {
    await this.refreshSealedSummary(
      studyId,
      this.recordOfStudyId(studyId)?.rustTest?.history?.sealed,
      this.nodeHistoryRepository?.rustTestHistories,
      this.rustTestSummaryReads,
      joinReadInFlight,
    )
  }

  /**
   * Reads the stored history's verdicts again when a rust-test run's resource is read, so the coverage follows the material another window saved; a run without a sealed history keeps nothing to refresh.
   * Called by {@link readResource} before it states a run.
   * @param record - The run whose resource is read.
   * @example await service.refreshRustTestVerdicts(record)
   */
  async refreshRustTestVerdicts(record: StudyRecord): Promise<void> {
    if (record.profile !== RUST_TEST_PROFILE) return
    await this.refreshRustTestSummary(`${this.instanceId}_${record.id}`, true)
  }

  /** Next actions for a `rust-bin`, `swift-test`, `bash-script` or `php-test` run resource, adding `save-node-learning` while its sealed verified history has no saved explanation. */
  private confirmedLldbNextActions(
    record: StudyRecord,
    history:
      | RustBinHistoryRecorder
      | SwiftTestHistoryRecorder
      | BashScriptHistoryRecorder
      | PhpTestHistoryRecorder
      | undefined,
    { nextActions }: { nextActions: string[] },
  ): string[] {
    const summary =
      history?.status === 'sealed' ? history.sealed?.summary : undefined
    const isUnexplained =
      !isStudyRemovalExclusion(record.historyExcluded) &&
      summary?.verification === 'verified' &&
      summary.learningCoverage !== 'saved'
    return isUnexplained ? [...nextActions, 'save-node-learning'] : nextActions
  }

  /** Refreshes a sealed `rust-bin` history summary after material save or run resource read. */
  private async refreshRustBinSummary(
    studyId: StudyId,
    joinReadInFlight = false,
  ): Promise<void> {
    await this.refreshSealedSummary(
      studyId,
      this.recordOfStudyId(studyId)?.rustBin?.history?.sealed,
      this.nodeHistoryRepository?.rustBinHistories,
      this.rustBinSummaryReads,
      joinReadInFlight,
    )
  }

  /** Refreshes a sealed `swift-test` history summary after material save or run resource read. */
  private async refreshSwiftTestSummary(
    studyId: StudyId,
    joinReadInFlight = false,
  ): Promise<void> {
    await this.refreshSealedSummary(
      studyId,
      this.recordOfStudyId(studyId)?.swiftTest?.history?.sealed,
      this.nodeHistoryRepository?.swiftTestHistories,
      this.swiftTestSummaryReads,
      joinReadInFlight,
    )
  }

  /** Refreshes a sealed `bash-script` history summary after material save or run resource read. */
  private async refreshBashScriptSummary(
    studyId: StudyId,
    joinReadInFlight = false,
  ): Promise<void> {
    await this.refreshSealedSummary(
      studyId,
      this.recordOfStudyId(studyId)?.bashScript?.history?.sealed,
      this.nodeHistoryRepository?.bashScriptHistories,
      this.bashScriptSummaryReads,
      joinReadInFlight,
    )
  }

  /** Refreshes a sealed `php-test` history summary after material save or run resource read. */
  private async refreshPhpTestSummary(
    studyId: StudyId,
    joinReadInFlight = false,
  ): Promise<void> {
    await this.refreshSealedSummary(
      studyId,
      this.recordOfStudyId(studyId)?.phpTest?.history?.sealed,
      this.nodeHistoryRepository?.phpTestHistories,
      this.phpTestSummaryReads,
      joinReadInFlight,
    )
  }

  /** Refreshes stored `rust-bin` verdicts before `readResource` serves a run resource. */
  async refreshRustBinVerdicts(record: StudyRecord): Promise<void> {
    if (record.profile !== RUST_BIN_PROFILE) return
    await this.refreshRustBinSummary(`${this.instanceId}_${record.id}`, true)
  }

  /** Refreshes stored `swift-test` verdicts before `readResource` serves a run resource. */
  async refreshSwiftTestVerdicts(record: StudyRecord): Promise<void> {
    if (record.profile !== SWIFT_TEST_PROFILE) return
    await this.refreshSwiftTestSummary(`${this.instanceId}_${record.id}`, true)
  }

  /** Refreshes stored `bash-script` verdicts before `readResource` serves a run resource. */
  async refreshBashScriptVerdicts(record: StudyRecord): Promise<void> {
    if (record.profile !== BASH_SCRIPT_PROFILE) return
    await this.refreshBashScriptSummary(`${this.instanceId}_${record.id}`, true)
  }

  /** Refreshes stored `php-test` verdicts before `readResource` serves a run resource. */
  async refreshPhpTestVerdicts(record: StudyRecord): Promise<void> {
    if (record.profile !== PHP_TEST_PROFILE) return
    await this.refreshPhpTestSummary(`${this.instanceId}_${record.id}`, true)
  }

  /**
   * Reads a sealed history's summary again into its sealed state, joining or starting the bounded read; only the latest read of a history writes its summary, so an older read that finishes last cannot overwrite a newer revision's coverage. A failed, empty or too slow read keeps the summary the seal read.
   * The one body of {@link StudyService.refreshNodeScriptSummary} and {@link StudyService.refreshRustTestSummary}.
   * @param studyId - The history to read.
   * @param sealed - The run's sealed state; `undefined` for a run this window does not hold or one not sealed yet, which keeps nothing to refresh.
   * @param histories - The profile's store; `undefined` without a repository.
   * @param reads - The profile's reads in flight, by study id.
   * @param joinReadInFlight - `true` for a resource read, which may share the read in flight; a read after a material save starts its own.
   * @example await this.refreshSealedSummary(studyId, sealed, repository.scriptHistories, this.nodeScriptSummaryReads, true)
   */
  private async refreshSealedSummary<Summary>(
    studyId: StudyId,
    sealed: { summary: Summary | undefined; summaryReads?: number } | undefined,
    histories:
      { summarize(studyId: StudyId): Promise<Summary | undefined> } | undefined,
    reads: Map<StudyId, Promise<Summary | undefined>>,
    joinReadInFlight: boolean,
  ): Promise<void> {
    if (!sealed || !histories) return
    const request = (sealed.summaryReads ?? 0) + 1
    sealed.summaryReads = request
    const summary = await this.sharedSummaryRead(
      reads,
      studyId,
      () => histories.summarize(studyId),
      joinReadInFlight,
      this.nodeServerHistorySealBoundMs,
    )
    if (summary && sealed.summaryReads === request) sealed.summary = summary
  }

  /**
   * Gives a failed learning-material save the answer an agent can act on: a revision conflict names the current revision and the material to re-read, a citation that matches no entry names the history and says to re-read its events, and another window holding the storage lock is a retry.
   * @param error - What the save threw.
   * @param identity - The history and the revision the agent expected.
   * @returns The error to throw; the original when it needs no wording of its own.
   * @example throw this.describeMaterialFailure(error, { studyId, expectedRevision: 0 })
   */
  private describeMaterialFailure(
    error: unknown,
    identity: { studyId: StudyId; expectedRevision: number },
  ): unknown {
    const uri = `codebook://node-history/${identity.studyId}`
    if (error instanceof NodeLearningRevisionChangedError)
      return new StudyError(
        'IDEMPOTENCY_CONFLICT',
        `Node learning material of ${uri} is at revision ${error.currentRevision}; you sent expectedRevision ${error.expectedRevision}.`,
        String(error),
        `Re-read the learning material of ${uri} and retry with expectedRevision ${error.currentRevision}.`,
      )
    if (error instanceof StorageLockHeldError)
      return new StudyError(
        'BUSY',
        `Another Codebook window is writing the learning storage of ${uri}.`,
        String(error),
        'Retry the same save once; nothing was written.',
      )
    // A step that cites another event is the store's own INVALID_REFERENCE, which names the step and the event; it also names the history and the recovery.
    // A refused figure words its own recovery.
    if (
      error instanceof StudyError &&
      error.code === 'INVALID_REFERENCE' &&
      error.recoveryOverride === undefined
    )
      return new StudyError(
        'INVALID_REFERENCE',
        `${error.message} (history ${uri})`,
        error.causeDetail,
        `Re-read ${uri}, correct the citation to a sequence its citableEvents list (for output, its events), and retry once.`,
      )
    return error
  }

  /**
   * Keeps the material this window saved for a test run's history on the run, and counts the run's learning coverage again once its history is sealed, so the run resource reads the coverage of its own window's latest material without a store read (EN2); called by {@link StudyService.explainNodeHistory} after the store saved it.
   * A seal whose summary read failed for a transient reason (too many open files, a busy file) left the run's capture gaps unknown; this save reads them again, so the agent's claim rule can be checked once the storage recovers (F252).
   * @param studyId - The history the material explains.
   * @param material - The saved material, with its revision.
   * @example await this.cacheNodeLearning(studyId, material)
   */
  private async cacheNodeLearning(
    studyId: StudyId,
    material: { revision: number; content: NodeTestLearningMaterialContent },
  ): Promise<void> {
    const record = this.recordOfStudyId(studyId)
    if (!record) return
    record.nodeLearningMaterial = {
      revision: material.revision,
      content: material.content,
    }
    // Before the seal the needs are not final; the seal counts this material then.
    if (!record.nodeLearning) return
    const captureMissing =
      record.nodeLearning.captureMissing ??
      (await this.captureMissingOf(studyId))
    // The material this window saved last, which a later save may have replaced during the read.
    record.nodeLearning = this.nodeLearningOf(
      record.nodeLearning.needs,
      record.nodeLearningMaterial,
      captureMissing,
    )
  }

  /** Reveals only the source bound to a committed snapshot; the editor adapter checks file/document hashes. @example await service.reveal({...run, snapshotUri}) */
  async reveal(input: RevealInput) {
    this.assertMutable(input.instanceId)
    const record = this.record(input)
    const snapshot = this.snapshot(record, input.snapshotUri)
    this.presentationController?.assertPresentationIdle()
    if (
      record.stopping ||
      record.stopped ||
      record.error ||
      record.runtime!.evidence.failure ||
      ['failed', 'cancelled', 'completed'].includes(
        record.runtime!.view().status,
      )
    )
      throw new StudyError(
        'BUSY',
        'Source reveal requires an active run. Read the captured source resource after cleanup.',
      )
    const isCurrentPause = (): boolean =>
      Object.values(record.runtime!.view().participants).some((participant) =>
        isPausedAtSnapshot(participant, snapshot),
      )
    const noLongerCurrentPause = (cause?: unknown): StudyError =>
      new StudyError(
        'STALE_PAUSE',
        'Reveal shows only the current pause, and this snapshot is no longer it: its continuation was accepted or the debugger moved on. Reveal a stop before continuing it; its captured source stays readable at sourceUri.',
        cause === undefined ? undefined : String(cause),
      )
    // The reader presents only the live pause; a snapshot already continued would otherwise answer an evidence failure.
    if (!isCurrentPause()) throw noLongerCurrentPause()
    // Reserve before editor I/O; stop must not finish while a source tab can still be acquired.
    const pending = Promise.resolve().then(() =>
      record.runtime!.reveal(snapshot),
    )
    record.sourceReveals.add(pending)
    try {
      await pending
    } catch (error) {
      // A pause that ended while the reader was presenting it (a manual resume) is the cause, whatever the reader reported.
      if (!isCurrentPause()) throw noLongerCurrentPause(error)
      throw error
    } finally {
      record.sourceReveals.delete(pending)
    }
    return {
      revealed: true,
      snapshotUri: input.snapshotUri,
      sourceUri: `${input.snapshotUri}/source/typescript`,
      line: snapshot.source.line,
    }
  }

  /** Validates explicit instance/run identity for both control and history reads. @example service.record({instanceId,runId}) */
  record(input: RunInput): StudyRecord {
    this.assertInstance(input.instanceId)
    const record = this.records.get(input.runId)
    if (!record)
      throw new StudyError(
        'NOT_FOUND',
        'No run with that identity exists in this instance.',
      )
    return record
  }

  /** Builds canonical opaque references; caller-provided file paths never enter this API. @example service.uri(runId, 'events/0') */
  uri(runId: RunId, suffix?: string): string {
    return `codebook://${this.instanceId}/runs/${runId}${suffix ? `/${suffix}` : ''}`
  }

  /** Resolves committed snapshot identity without treating an old capture as a current pause. @example service.snapshot(record, snapshotUri).values */
  snapshot(record: StudyRecord, uri: string): RuntimeSnapshot {
    redirectExtensionExplain(record)
    const refusal = SNAPSHOTLESS_PROFILE_REFUSALS.get(record.profile)
    if (refusal) throw new StudyError('EVIDENCE_UNAVAILABLE', refusal)
    const runtime = record.runtime?.view()
    for (const snapshot of runtime?.snapshots ?? []) {
      if (
        snapshot &&
        uri ===
          this.uri(record.id, `snapshots/${encodeURIComponent(snapshot.id)}`)
      )
        return snapshot
    }
    throw new StudyError(
      'INVALID_REFERENCE',
      'Snapshot is absent, uncommitted, or belongs to another run.',
    )
  }

  /**
   * The configuration hash a run resource and a terminal reference carry: the existing hash over the canonical redacted configuration (ENG-3).
   * @param record - A repository-browser run.
   * @param definition - Its accepted definition.
   * @returns The hash.
   * @example
   * this.canonicalConfigurationHash(record) // => the hash a saved study of this run carries
   */
  private canonicalConfigurationHash(
    record: StudyRecord,
    definition: NonNullable<StudyRecord['definition']>,
  ): string {
    return canonicalDefinition(
      definition,
      record.canonicalTextStates ?? record.runtime?.view().preparedTextStates,
      // The saved study carries the canonical packageRoot (E10): the run resource and the reference hash that same configuration.
      record.runtime?.view().nextPackageRoot,
    ).configurationHash
  }

  /**
   * Gives the declared, requested and bound places of a committed snapshot's stop from the run itself, so every text and field about a moved stop has one source; called by {@link readRunPart} for the inspection resource, by {@link StudyService.state} for the run resource's observation entries and by {@link StudyService.explain} for its check and the place it saves.
   * @param record - The run the snapshot belongs to.
   * @param snapshot - A committed snapshot of that run.
   * @param readsJournal - Whether the requested place and the time the binding became known are read from the run's journal ({@link journaledBindingOfSnapshot}); a caller that needs only the lines or the sentence passes `false`.
   * @returns
   * - The places, with `place` (the sentence) only for a stop the debugger bound on another line than declared
   * - `undefined` when the run has no frozen definition or no stop is declared for the snapshot
   * @example
   * service.boundPlace(record, snapshot)?.place // => 'src/theme.ts: this stop paused on line 2, column 1. You declared line 1 (configuration.source); ...'
   * service.boundPlace(record, snapshot)?.armed // => { line: 2, column: 1 } for a stop declared on an unmapped line 1
   */
  boundPlace(
    record: StudyRecord,
    snapshot: RuntimeSnapshot,
    readsJournal = true,
  ): BoundPlace | undefined {
    const runtime = record.runtime?.view()
    if (!record.definition || !runtime) return undefined
    const declared = declaredStopOfSnapshot(
      record.definition.configuration,
      runtime.snapshots,
      snapshot.id,
    )
    if (!declared) return undefined
    return describeBoundPlace({
      declared,
      bound: { line: snapshot.source.line, column: snapshot.source.column },
      ...this.journaledBinding(runtime, snapshot.id, readsJournal),
    })
  }

  /**
   * Reads what the run's journal says about a stop's binding, for {@link StudyService.boundPlace} to add to the places it describes; a caller that needs only the lines or the sentence has the journal left unread.
   * @param runtime - The view of the run the snapshot belongs to.
   * @param snapshotId - The committed snapshot of the stop.
   * @param readsJournal - Whether the journal is read at all.
   * @returns What {@link journaledBindingOfSnapshot} gives (the requested place and the time the binding became known, as far as journaled); `false` when the journal is not read.
   * @example this.journaledBinding(runtime, 'browser-session:1', false) // => false
   */
  private journaledBinding(
    runtime: RuntimeView,
    snapshotId: string,
    readsJournal: boolean,
  ) {
    return (
      readsJournal &&
      journaledBindingOfSnapshot(runtime.events, runtime.snapshots, snapshotId)
    )
  }

  /** Reserves a monotonic reader checkpoint before I/O so even same-material retries cannot accept an older completion. @example const revision = service.beginHistory(record, signature) */
  beginHistory(record: StudyRecord, signature: string): number | undefined {
    if (this.holdsNoStudyHistory(record)) return undefined
    if (
      this.records.get(record.id) !== record ||
      this.state(record).materialSignature !== signature
    )
      return undefined
    const revision = (record.historyReceipt?.revision ?? 0) + 1
    record.historyReceipt = { revision, signature, status: 'pending' }
    return revision
  }

  /**
   * Says whether what the reader saved of a run is not its last state: nothing was captured yet, a write runs or failed, or the run changed since. Asked by {@link StudyWorkspace} before a reload that would lose it.
   * @param record - A run of this service.
   * @returns `false` also for a run whose history is no study of the reader ({@link holdsNoStudyHistory}).
   * @example service.isLastStateUnsaved(record) // => true right after the run stopped
   */
  isLastStateUnsaved(record: StudyRecord): boolean {
    return (
      !this.holdsNoStudyHistory(record) &&
      this.state(record).historyOutcome.status !== 'saved'
    )
  }

  /** Says whether a run is no checkpoint candidate: a Node test, server, script, Rust, Swift, Bash, PHP or extension run keeps its own history journal, and an excluded run was refused, removed or is still awaiting admission. @example this.holdsNoStudyHistory(record) // => true for a refused run */
  private holdsNoStudyHistory(record: StudyRecord): boolean {
    return (
      PROFILES_WITH_OWN_HISTORY.has(record.profile) ||
      historyExclusionState(record.historyExcluded) !== 'kept'
    )
  }

  /**
   * Ends a retained run's history after its saved study was removed, so the reader stops checkpointing it and {@link StudyService.state} stops reporting saved history; called by {@link StudyWorkspace} once a removal has moved something to the system Trash, and when Retry storage / refresh finds that the study's archive left the library without such a removal.
   * A record this service no longer retains is left alone.
   * @param record - The run whose study was removed; the removal exclusions are the only ones set outside preparation.
   * @param exclusion - How the study was removed, which decides the sentence an agent reads for the run: by this window's delete unless the caller says that the archive was removed outside it.
   * @example
   * service.excludeHistory(record)
   * service.beginHistory(record, service.state(record).materialSignature) // => undefined
   * service.excludeHistory(record, 'archive-removed') // the run's reason names the archive, not the Trash
   * service.excludeHistory(record, 'left-saved-studies') // the run's reason says that the files are not known to be in the Trash
   */
  excludeHistory(
    record: StudyRecord,
    exclusion: StudyRemovalExclusion = 'removed-by-learner',
  ): void {
    if (this.records.get(record.id) !== record) return
    record.historyExcluded = exclusion
    this.wordFailuresByRemoval(record)
  }

  /**
   * Words the run's error and the failure of its release again once its saved study turns out removed, for {@link StudyService.excludeHistory}: a removal by hand or by another window is found only at the learner's next Retry storage or refresh, usually after the run's next evidence write already failed with ENOENT on its gone directory, the maintenance turn made that raw error the run's error, which the run resource, the status resource and every caller read, and the release failed on its final write too. Built again with the exclusion set, the errors name the failed write and the removal ({@link StudyService.writeFailureError}, {@link StudyService.releaseFailure}) as when the exclusion came first (rows 667 and 686), not the internal storage path (Cycle 0046 row 700). The `run.failed` the runtime journaled stays; a removed study's events are no longer served ({@link StudyService.assertEvidenceAvailable}).
   * @param record - The run whose study was removed.
   * @example this.wordFailuresByRemoval(record) // record.error.message => "Evidence buffering or persistence failed. Cause: The archive of this run's saved study is no longer in the study library: …"
   */
  private wordFailuresByRemoval(record: StudyRecord): void {
    const source = record.errorSource
    // An error a write's raw failure caused is made again, now naming the removal.
    if (source?.kind === 'write')
      record.error = this.writeFailureError(
        record,
        source.message,
        source.failure,
      )
    // A failed release is worded again, and so is the error it gave a run that ended without one.
    if (record.releaseError === undefined) return
    const failure = this.sanitizedFailure(
      this.releaseFailure(record, record.releaseError),
    )
    if (record.cleanupError) record.cleanupError = domainError(failure)
    if (source?.kind === 'release')
      record.error = studyErrorNamingCause(domainError(failure))
  }

  /**
   * Refuses to read or extend the raw evidence of a run whose saved study was removed: the evidence directory went to the system Trash with it, or is among the files a removal by hand takes; called by {@link assertEvidenceReadable} and by {@link StudyService.explain}.
   * The bare run resource stays readable and names the same reason.
   * @param record - The retained run that is being read or explained.
   * @throws An `EVIDENCE_UNAVAILABLE` {@link StudyError} with the sentence of the removal ({@link historyExclusionReason}) for a run whose study was removed either way.
   * @example
   * service.assertEvidenceAvailable(record) // throws after service.excludeHistory(record)
   */
  assertEvidenceAvailable(record: StudyRecord): void {
    if (isStudyRemovalExclusion(record.historyExcluded))
      throw new StudyError(
        'EVIDENCE_UNAVAILABLE',
        historyExclusionReason(record.historyExcluded),
      )
  }

  /**
   * Refuses to read the raw evidence of a run whose saved study was removed or is being removed; called by {@link readResource} before every `/runs/<id>/<suffix>` resource, so a read during the move never ends in a raw file error that names the storage path.
   * @param record - The retained run whose evidence is read.
   * @throws An `EVIDENCE_UNAVAILABLE` {@link StudyError}: the removal sentence after the removal, the in-progress sentence while {@link StudyService.withEvidenceHeld} runs.
   * @example
   * service.assertEvidenceReadable(record) // throws while the reader moves the run's study to the Trash
   */
  assertEvidenceReadable(record: StudyRecord): void {
    this.assertEvidenceAvailable(record)
    // While the evidence directory may be on its way to the Trash, a read would end in a raw file error with the storage path.
    if (record.evidenceHolds)
      throw new StudyError(
        'EVIDENCE_UNAVAILABLE',
        "The learner is deleting this run's saved study; its evidence is unavailable until that ends.",
      )
  }

  /**
   * Runs the removal of a run's saved study while no explanation can be written into its evidence directory; called by {@link StudyWorkspace} around the library removal for a run of this window.
   * It first waits for the explanation writes already accepted and for the evidence queue, so nothing is still on its way when the directory moves; while it runs, {@link StudyService.explain} answers `BUSY`.
   * @param record - The stopped run whose saved study is being removed.
   * @param operation - The removal.
   * @returns The removal's own result.
   * @example
   * await service.withEvidenceHeld(record, () => library.removeStudy(studyId, moveToTrash, evidenceDirectory))
   */
  async withEvidenceHeld<Value>(
    record: StudyRecord,
    operation: () => Promise<Value>,
  ): Promise<Value> {
    // A count, so an overlapping hold does not release the first one's mark.
    record.evidenceHolds = (record.evidenceHolds ?? 0) + 1
    try {
      // A failed explanation or evidence write is that write's own error; it does not stop the removal.
      await Promise.allSettled(
        [...record.explanationKeys.values()].map((accepted) => accepted.result),
      )
      await record.runtime?.evidence.flush().catch(() => undefined)
      return await operation()
    } finally {
      record.evidenceHolds = (record.evidenceHolds ?? 1) - 1
    }
  }

  /** Accepts only the latest reader persistence receipt; stale saves cannot certify newer evidence or retries. @example service.reportHistory(record, signature, revision, 'saved') */
  reportHistory(
    record: StudyRecord,
    signature: string,
    revision: number,
    status: 'pending' | 'saved' | 'failed',
    reason?: string,
  ): boolean {
    if (
      this.records.get(record.id) !== record ||
      record.historyReceipt?.revision !== revision ||
      this.state(record).materialSignature !== signature
    )
      return false
    record.historyReceipt = {
      revision,
      signature,
      status,
      reason: reason?.slice(0, MAX_UI_TEXT_CHARS),
    }
    return true
  }

  /** Records the outcome of an atomic checkpoint's recording context write on `record.recordingReceipt` without discarding a newer revision's receipt. */
  recordRecordingReceipt(
    record: StudyRecord,
    signature: string,
    historyRevision: number,
    savedContext?: { hash: string; context: { studyHash: string } },
    contextFailure?: unknown,
  ): void {
    if (!record.recording) return
    if (
      record.recordingReceipt &&
      record.recordingReceipt.historyRevision > historyRevision
    )
      return
    if (savedContext) {
      record.recordingReceipt = {
        signature,
        historyRevision,
        status: 'saved',
        contextHash: savedContext.hash,
        studyHash: savedContext.context.studyHash,
      }
      return
    }
    if (contextFailure !== undefined) {
      record.recordingReceipt = {
        signature,
        historyRevision,
        status: 'failed',
        reason: this.sanitizedCause(contextFailure),
      }
    }
  }

  /** Saves context only after the matching learner archive; recording failure cannot rewrite its execution/history outcome. @example await service.saveRecordingContext(record, archive, revision) */
  async saveRecordingContext(
    record: StudyRecord,
    archive: RetainedStudy,
    historyRevision: number,
  ): Promise<void> {
    if (
      !this.recordings ||
      !record.recording ||
      this.state(record).materialSignature !== archive.materialSignature ||
      record.historyReceipt?.revision !== historyRevision ||
      record.historyReceipt.status !== 'saved'
    )
      return
    const receipt: NonNullable<StudyRecord['recordingReceipt']> = {
      signature: archive.materialSignature,
      historyRevision,
      status: 'pending',
    }
    record.recordingReceipt = receipt
    try {
      const view = record.runtime?.view()
      const context = buildRecordingContext(
        archive,
        // Prefer unmasked structural events when available so secrets entered later cannot corrupt event-join fields.
        record.runtime?.structuralEvents?.() ?? view?.events ?? [],
        historyRevision,
        this.snapshotLearnerSecrets().secrets,
      )
      const saved = await this.recordings.saveContext(context)
      // A newer history/annotation owns success even when this older filesystem write finishes last.
      if (
        record.recordingReceipt !== receipt ||
        this.state(record).materialSignature !== receipt.signature ||
        record.historyReceipt?.revision !== historyRevision
      )
        return
      record.recordingReceipt = {
        ...receipt,
        status: 'saved',
        contextHash: saved.hash,
        studyHash: context.studyHash,
      }
    } catch (error) {
      if (record.recordingReceipt === receipt)
        record.recordingReceipt = {
          ...receipt,
          status: 'failed',
          reason: this.sanitizedCause(error),
        }
    }
  }

  /**
   * Names the evidence failure that is a failure of the run, for {@link StudyService.state}'s terminal reason and outcome.
   * A write that failed because a removed run's evidence directory went to the Trash is no failure of the run, and its message names the storage path. A write that failed after the run's release ended is none either: the only evidence written then is an explanation accepted after the end (a learning summary saved after the result), whose failure its own answer and its `explanation.failed` event tell ({@link StudyService.explanationFailure}, Cycle 0046 row 699), so a stopped run reads the failure its evidence had when it stopped.
   * @param record - The run.
   * @returns
   * - `undefined` for a removed run's study
   * - For a stopped run: its evidence's failure at the stop, if any
   * - Otherwise: its evidence's failure now, if any
   * @example this.runEvidenceFailure(stoppedRecord) // => undefined after a learning summary's save failed with ENOSPC once the run had stopped
   */
  private runEvidenceFailure(record: StudyRecord): string | undefined {
    if (isStudyRemovalExclusion(record.historyExcluded)) return undefined
    const failure = record.stopped
      ? record.evidenceFailureAtStop
      : record.runtime?.evidence.failure
    return failure === undefined ? undefined : this.sanitizedCause(failure)
  }

  /**
   * Makes the error of a coded refusal that an operation (or the entry render) raised, with the fields that decide a retry.
   *
   * Called by {@link StudyService.runtimeFailureError}; split out so that method stays within the complexity limit.
   * @param refusal - The refusal restored from the run's failure text, if any.
   * @param operationFailure - The run's first operation failure, if any.
   * @param runUri - The run's resource address, when the caller has it.
   * @returns The error for a refusal whose code equals the operation failure's code; `undefined` otherwise.
   * @example this.operationRefusalError(refusalFailureOf('OPERATION_AFTER_NOT_MET: …'), failure, uri)?.code // => 'OPERATION_AFTER_NOT_MET'
   */
  private operationRefusalError(
    refusal: ReturnType<typeof refusalFailureOf>,
    operationFailure: OperationFailure | undefined,
    runUri: string | undefined,
  ): StudyError | undefined {
    if (!refusal || !operationFailure || operationFailure.code !== refusal.code)
      return undefined
    // The two server-render failures carry the stop and entry fields beside the retry fields; an entry-render failure names no operation.
    if (
      refusal.code === 'SERVER_STOP_NOT_REACHED' ||
      refusal.code === 'ENTRY_LOAD_TIMEOUT'
    )
      return new StudyError(
        refusal.code,
        refusal.message,
        refusal.message,
        refusal.recoveryOverride,
        undefined,
        describeServerRenderFailureDetails(operationFailure, runUri),
      )
    // An operation's refusal carries the fields that decide a retry (DX-5) and aligns recovery with run-wide unknown side effects.
    return new StudyError(
      refusal.code,
      refusal.message,
      refusal.message,
      describeOperationFailureRecovery(
        refusal.code,
        operationFailure,
        refusal.recoveryOverride,
      ),
      undefined,
      describeOperationFailureDetails(operationFailure, runUri),
    )
  }

  /**
   * Makes the run resource's error object for a failure the runtime recorded after its preparation.
   *
   * A run's timer and event failures (a Vite reload after the click, a Vite or Next setup deadline, a Fast Refresh of a sealed Next module) lead with their refusal code, so the agent reads the stable code, its recovery and help anchor and not only a text prefix ({@link refusalFailureOf}). Called by {@link StudyService.state}.
   *
   * @param runtimeFailure - The runtime's first failure text, sanitized.
   * @returns The refusal for a failure led by its code, with the static recovery its variant selects (a `NEXT_SETUP_DEADLINE` step) and the details it carries (a `NEXT_ENTRY_REDIRECTED` of a Pages entry: `router` and `sideEffects`); any other failure as `RUNTIME_FAILED` with the text as its cause.
   * @example
   * this.runtimeFailureError('VITE_PAGE_RELOADED: The page reloaded …').code // => 'VITE_PAGE_RELOADED'
   * this.runtimeFailureError('NEXT_SETUP_DEADLINE(router-absent): Repository setup deadline (90 s) exceeded …').describe().recovery // => 'Tell the learner the page at entryPath is not a Next Pages page: …'
   */
  private runtimeFailureError(
    runtimeFailure: string,
    operationFailure?: OperationFailure,
    runUri?: string,
    run?: SignInRunFacts,
    apiOutputTail?: string,
  ): StudyError {
    // A run with a live API quotes the API's masked output tail as data in `details.apiOutputTail` (D33); an empty tail changes nothing.
    return withApiOutputTail(
      this.codedRuntimeFailureError(
        runtimeFailure,
        operationFailure,
        runUri,
        run,
      ),
      apiOutputTail,
    )
  }

  /**
   * Makes the coded error of a runtime failure text, without the API's output tail.
   * Called by {@link StudyService.runtimeFailureError}, which adds the tail; split out so each method stays within the complexity limit.
   * @param runtimeFailure - The runtime's first failure text, sanitized.
   * @param operationFailure - The run's first operation failure, if any.
   * @param runUri - The run's resource address, when the caller has it.
   * @param run - The sign-in facts of the run, when the caller has them.
   * @returns The coded refusal, or `RUNTIME_FAILED` with the text as its cause.
   * @example this.codedRuntimeFailureError('VITE_PAGE_RELOADED: The page reloaded …').code // => 'VITE_PAGE_RELOADED'
   */
  private codedRuntimeFailureError(
    runtimeFailure: string,
    operationFailure?: OperationFailure,
    runUri?: string,
    run?: SignInRunFacts,
  ): StudyError {
    const refusal = refusalFailureOf(runtimeFailure)
    // A page that asked for sign-in carries the reason, the profile the run used and the setup command (DES-3), also when no operation was sent yet.
    if (refusal?.code === 'SIGN_IN_REQUIRED' && refusal.details)
      return new StudyError(
        refusal.code,
        refusal.message,
        refusal.message,
        refusal.recoveryOverride,
        undefined,
        describeSignInRequiredDetails({
          reason: refusal.details.reason,
          session: run?.session,
          savedSession: run?.savedSession,
          sent: operationFailure?.sent ?? 'not-sent',
          sideEffects: operationFailure?.sideEffects,
          operationIndex: operationFailure?.operationIndex,
          runUri,
          logId: operationFailure?.logId ?? `${run?.runId ?? 'run'}#start`,
        }),
      )
    const operationError = this.operationRefusalError(
      refusal,
      operationFailure,
      runUri,
    )
    if (operationError) return operationError
    // A Pages entry redirect keeps the Pages fields its failure text carried.
    if (refusal)
      return new StudyError(
        refusal.code,
        refusal.message,
        refusal.message,
        refusal.recoveryOverride,
        undefined,
        refusal.pagesDetails ?? refusal.libraryDetails,
      )
    return new StudyError(
      'RUNTIME_FAILED',
      'The run failed in its runtime.',
      runtimeFailure,
    )
  }

  /**
   * Gives the runtime's own first failure for {@link StudyService.state}'s terminal reason, read when the run has no error of its own and no evidence failure of the run: a runtime that failed itself on a failed evidence write (a snapshot's save into the gone directory of a removed study) gives its raw error, and when the run was stopped before a maintenance turn made that the run's error, nothing words it again once the removal is known ({@link StudyService.wordFailuresByRemoval}). For a removed study such a failure names the internal storage path, so it is worded as a failed evidence write with the removal's sentence ({@link StudyService.writeFailureError}), as the run's error is (Cycle 0046 rows 667, 700 and 707); every other failure stays as the runtime gave it.
   * @param record - The run.
   * @param runtime - Its runtime's view read for this state; `undefined` without a runtime.
   * @returns
   * - `undefined` when the runtime reported no failure
   * - For a removed study's failure that names the run's evidence directory: 'Evidence buffering or persistence failed. Cause: ' and the removal's sentence
   * - Otherwise the runtime's first failure
   * @example this.runtimeFailureOf(removedRecord, runtime) // => "Evidence buffering or persistence failed. Cause: The archive of this run's saved study is no longer in the study library: …"
   */
  private runtimeFailureOf(
    record: StudyRecord,
    runtime: RuntimeView | undefined,
  ): string | undefined {
    const failure = runtime?.failures[0]
    // Only a removed study's failure that names its evidence directory is worded again; any other is shown with its private roots replaced (F233).
    if (
      !runtime ||
      failure === undefined ||
      !isStudyRemovalExclusion(record.historyExcluded) ||
      !failure.includes(runtime.artifactDirectory)
    )
      return failure === undefined ? undefined : this.sanitizedCause(failure)
    return this.writeFailureError(
      record,
      'Evidence buffering or persistence failed.',
      failure,
    ).message
  }

  /**
   * Gives the runtime's view as the run resource shows it, with the runtime's outcome beside it; read by {@link StudyService.state} once per state.
   * While a completed run's final save of its events and run record is under way ({@link StudyRuntime.isSavingCompletion}), the completion is no result yet: a failed save fails the run (Cycle 0047 row 197). So the run shows the state it had before its completion (`resuming`, the state of a run after its last continuation), without its runtime outcome and its observed result, until that save settled, as the continuation's answer waits for it ({@link StudyService.endedRunState}, rows 241 and 252). An agent that polls then reads no result that the save can still fail.
   * @param record - The run.
   * @returns The runtime's view (`undefined` without a runtime) and its outcome; during the final save the view says `resuming` and has no `observed`, and the outcome is `undefined`.
   * @example this.shownRuntimeOf(record) // => { runtime: { status: 'resuming', observed: undefined, … }, runtimeOutcome: undefined } while runtime.json of the completed run is written
   */
  private shownRuntimeOf(record: StudyRecord): {
    runtime: RuntimeView | undefined
    runtimeOutcome: RuntimeView['runtimeOutcome'] | undefined
  } {
    const runtime = record.runtime?.view()
    // Only a completion whose final save is under way is held back; any other view is shown as the runtime gives it.
    if (!runtime || !record.runtime?.isSavingCompletion?.())
      return { runtime, runtimeOutcome: runtime?.runtimeOutcome }
    return {
      runtime: { ...runtime, status: 'resuming', observed: undefined },
      runtimeOutcome: undefined,
    }
  }

  /**
   * Gives the run resource's `recordedStops` (API 1.43): the declared stop indexes a version 3 run recorded without a hold, as its runtime reports them.
   * A version 3 run lists none before its runtime exists, as it lists its operations; the accepted start decides, so a run still preparing or whose preparation failed lists the field too. Called by {@link state}.
   * @param record - The run.
   * @param runtime - The runtime view {@link state} shows, absent before the runtime exists.
   * @returns
   * - `{ recordedStops: [...] }` from the runtime, or `{ recordedStops: [] }` for a version 3 run without one
   * - `{}` for every other run
   * @example
   * this.recordedStopsOf(record, undefined) // => { recordedStops: [] } for a version 3 run still preparing
   */
  private recordedStopsOf(
    record: StudyRecord,
    runtime: Pick<ConfiguredRuntimeView, 'recordedStops'> | undefined,
  ): Pick<ConfiguredRuntimeView, 'recordedStops'> {
    if (runtime?.recordedStops) return { recordedStops: runtime.recordedStops }
    // Only the accepted start of a repository-browser version 3 run carries the field before its runtime exists.
    return record.profile === REPOSITORY_BROWSER_PROFILE &&
      'version' in record.configuration &&
      record.configuration.version === OPERATIONS_CONFIG_VERSION
      ? { recordedStops: [] }
      : {}
  }

  /**
   * Gives what each projection of a run the service drives through its view (node-server, node-script, rust-test, chrome-extension) reads of the service: the ids, whether input is accepted, whether the run was released or is ending, and the sanitizer of private roots; read by {@link StudyService.state}.
   * @param record - The run.
   * @param controllable - Whether the service still accepts input for the run.
   * @returns The shared part of the projection's input; `ending` holds while a stop is in flight, after a failed release and once the run has an error.
   * @example projectRustTestState({ ...this.viewRunProjectionInput(record, true), view, itemId })
   */
  private viewRunProjectionInput(record: StudyRecord, controllable: boolean) {
    return {
      instanceId: this.instanceId,
      runId: record.id,
      controllable,
      stopped: record.stopped,
      ending:
        record.stopping ||
        Boolean(record.cleanupError) ||
        Boolean(record.error),
      sanitize: (text: string) => this.sanitizedCause(text),
    }
  }

  /** Resolves a node-test run's projected `historyStatus` and `historyReason`, reflecting learner/hand removal when excluded. */
  private nodeTestHistoryStatusAndReason(record: StudyRecord) {
    if (isStudyRemovalExclusion(record.historyExcluded)) {
      return {
        historyStatus: 'unavailable' as const,
        historyReason: historyExclusionReason(record.historyExcluded),
      }
    }
    return {
      historyStatus:
        record.nodeHistoryStatus ??
        (record.nodeHistoryWriter ? 'recording' : 'unavailable'),
      historyReason: cutCauseForDisplay(record.nodeHistoryFailure),
    }
  }

  /**
   * Projects the history-availability, learning-coverage, and replay flags for a node-test run, clearing every sealed-history link once the replay has been removed from Saved studies.
   * @param record - The node-test study record being projected by {@link StudyService.state}.
   * @param holdsHistory - Whether the run still has an accessible non-removed history.
   * @param replayAvailable - Whether the underlying test run produced a replayable history.
   * @returns The node-test history projection fields merged into `state(record).nodeTest`.
   * @example this.projectNodeTestHistory(record, holdsHistory, Boolean(nodeOutcome?.replayAvailable))
   */
  private projectNodeTestHistory(
    record: StudyRecord,
    holdsHistory: boolean,
    replayAvailable: boolean,
  ) {
    const { historyStatus, historyReason } =
      this.nodeTestHistoryStatusAndReason(record)
    if (!holdsHistory) {
      return {
        historyUri: undefined,
        historyStatus,
        historyReason,
        learningCoverage: undefined,
        learningMissing: undefined,
        captureMissing: undefined,
        recordingAvailable: false,
        replayAvailable: false,
      }
    }
    const writer = record.nodeHistoryWriter
    const learning = record.nodeLearning
    return {
      historyUri: writer
        ? `codebook://node-history/${encodeURIComponent(writer.header.studyId)}`
        : undefined,
      historyStatus,
      historyReason,
      // Present once the history is sealed: whether an explanation is saved and what it leaves out, read from the run's cache.
      learningCoverage: learning?.coverage,
      learningMissing: learning?.missing,
      // Recorded evidence the replay lacks, which the chat tells the learner: Save reads partially saved while any is missing.
      captureMissing: learning?.captureMissing,
      recordingAvailable: replayAvailable,
      replayAvailable,
    }
  }

  /**
   * Tells the chat to save its explanation before it answers, once a run's history is sealed and while no explanation of it is saved.
   * Called by {@link StudyService.state}, so the answer of `codebook_stop` and the run resource both say it.
   * @param record - The run, of any kind that is saved from its history.
   * @param nextActions - The run's next actions; only one that offers the save can still be explained.
   * @returns `beforeAnswering` and `explainArguments`, or nothing.
   * @example this.explanationDueOf(record, ['save-node-learning', 'read-history'])?.beforeAnswering // => 'The learner can replay this run, but …'
   */
  private explanationDueOf(
    record: StudyRecord,
    nextActions: readonly string[],
  ): ReturnType<typeof explainBeforeAnswering> {
    if (!nextActions.includes('save-node-learning')) return undefined
    const studyId = `${this.instanceId}_${record.id}`
    if (record.nodeLearning)
      return explainBeforeAnswering({
        studyId,
        materialRevision: record.nodeLearning.materialRevision,
        hasMoment: record.nodeLearning.needs.stopSequences.length > 0,
      })
    // A run has the block of its own kind only.
    const own = [
      record.nodeServer,
      record.nodeScript,
      record.rustTest,
      record.rustBin,
      record.swiftTest,
      record.bashScript,
      record.phpTest,
      record.chromeExtension,
    ].find((kind) => kind?.history)
    const summary = own?.history?.sealed?.summary
    return (
      summary &&
      explainBeforeAnswering({
        studyId,
        materialRevision: summary.materialRevision,
        // An extension's run in which nothing paused has its operations to step through.
        hasMoment:
          summary.stopCount > 0 ||
          ('operationCount' in summary && summary.operationCount > 0),
      })
    )
  }

  /**
   * Says that the editor waits for the learner, for an answer or for its window to come to the front, and what the chat does meanwhile.
   * Called by {@link StudyService.state}; {@link waitForRunNews} takes the sentence for the sign of an open question.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @param shown - Its state, the phase of a library's build and the state of a Laravel application: each reads `confirming` while a start waits for the learner.
   * @returns `whileAsking`, or nothing.
   * @example this.openQuestionOf(reading, { state: 'confirming' }).whileAsking // => 'The editor asks the learner now. …'
   */
  private openQuestionOf(
    reading: RunReading,
    {
      state,
      libraryPhase,
      laravel,
    }: {
      state: string
      libraryPhase?: string
      laravel?: { state: string }
    },
  ): { whileAsking?: string } {
    const { record } = reading
    // The dialog of Review again has no pending call.
    const dialogs = [
      record.operationsConfirmation,
      record.nodeServer,
      record.chromeExtension,
    ]
    const isAsking =
      [state, libraryPhase, laravel?.state].includes('confirming') ||
      record.operationAsk !== undefined ||
      dialogs.some((dialog) => dialog?.isAsking === true)
    if (isAsking) return { whileAsking: WHILE_EDITOR_ASKS }
    return isWindowAwaited(reading) ? { whileAsking: WHILE_WINDOW_AWAITED } : {}
  }

  /**
   * Reads a run once for {@link StudyService.state}, so that every part of the resource says the same moment.
   * @param record - The run.
   * @returns What the parts are made of:
   * - `runtime`, `runtimeOutcome`: the runtime as the resource shows it ({@link StudyService.shownRuntimeOf})
   * - `runtimeFailure`, `terminalReason`: the runtime's own first failure, and what ended the run
   * - `canControl`: whether the run still takes input
   * - `nodeOutcome`, `finalOutcome`: a test run's outcomes from its run and history facts (plan version 7, Design 1), and the outcome of any run
   * - `holdsHistory`: whether there is a history to read or to add to
   * @example this.readRun(record).canControl // => false once the run stopped
   */
  private readRun(record: StudyRecord) {
    const { runtime, runtimeOutcome } = this.shownRuntimeOf(record)
    // A runtime failure can quote adapter text of any length; the saved study's reason holds at most MAX_UI_TEXT_CHARS.
    const runtimeFailure = this.runtimeFailureOf(record, runtime)?.slice(
      0,
      MAX_UI_TEXT_CHARS,
    )
    const terminalReason =
      record.error?.message.slice(0, MAX_UI_TEXT_CHARS) ??
      this.runEvidenceFailure(record)?.slice(0, MAX_UI_TEXT_CHARS) ??
      runtimeFailure
    // A run whose release failed can no longer continue: only its stop is offered again (F91, D18).
    const canControl =
      !this.stopping &&
      !record.stopping &&
      !record.stopped &&
      !record.cleanupError &&
      !terminalReason &&
      this.now() < record.deadlineAt
    const nodeOutcome = this.projectNodeOutcome(record)
    const runtimeFinalOutcome = terminalReason
      ? ('not-demonstrated' as const)
      : (runtime?.finalOutcome ?? ('pending-teardown' as const))
    return {
      record,
      runtime,
      runtimeOutcome,
      runtimeFailure,
      terminalReason,
      canControl,
      nodeOutcome,
      finalOutcome: nodeOutcome?.finalOutcome ?? runtimeFinalOutcome,
      // A refused or removed run has no history to read or to add to; nor has a test run whose history sealed with no entry, which the store removed at its seal (D6, F253).
      holdsHistory:
        historyExclusionState(record.historyExcluded) !== 'ended' &&
        !this.isRemovedEmptyNodeHistory(record),
    }
  }

  /**
   * Gives what a run the service drives through its view says of its resource itself, in place of a browser or test run's; read by {@link StudyService.state}.
   * @param record - The run.
   * @param canControl - Whether the run still takes input.
   * @returns Its participant, its next actions and the fields its material replaces; `undefined` for a browser or test run.
   * @example this.ownedRunParts(serverRecord, true)?.material.state // => 'responded'
   */
  private ownedRunParts(record: StudyRecord, canControl: boolean) {
    const input = this.viewRunProjectionInput(record, canControl)
    if (isNodeServerRecord(record)) return this.nodeServerParts(record, input)
    if (isNodeScriptRecord(record)) return this.nodeScriptParts(record, input)
    if (isRustTestRecord(record)) return this.rustTestParts(record, input)
    if (isChromeExtensionRecord(record))
      return this.chromeExtensionParts(record, input)
    return this.confirmedRunParts(record, input)
  }

  /** {@link StudyService.ownedRunParts} of a run under a debugger of Codebook's that the learner confirms first; `undefined` for every other run. */
  private confirmedRunParts(
    record: StudyRecord,
    input: ViewRunProjectionInput,
  ) {
    if (isRustBinRecord(record)) return this.rustBinParts(record, input)
    if (isSwiftTestRecord(record)) return this.swiftTestParts(record, input)
    if (isBashScriptRecord(record)) return this.bashScriptParts(record, input)
    if (isPhpTestRecord(record)) return this.phpTestParts(record, input)
    return undefined
  }

  /** {@link StudyService.ownedRunParts} of a node-server run: its state, actions, participant and request facts come from its run (D1); a request failure shows in `error` but is never the terminal reason. */
  private nodeServerParts(
    record: NodeServerStudyRecord,
    input: ViewRunProjectionInput,
  ) {
    const { run, prepared } = record.nodeServer
    const server = projectNodeServerState({
      ...input,
      view: run?.view(),
      itemId: prepared?.descriptor.itemId,
    })
    return {
      participants: { server: server.participant },
      nextActions: withSaveLearning(
        server.nextActions,
        this.isNodeServerUnexplained(record),
      ),
      material: this.nodeServerMaterial(record, server),
    }
  }

  /** {@link StudyService.ownedRunParts} of a node-script run. */
  private nodeScriptParts(
    record: NodeScriptStudyRecord,
    input: ViewRunProjectionInput,
  ) {
    const { run, prepared } = record.nodeScript
    const script = projectNodeScriptState({
      ...input,
      view: run?.view(),
      itemId: prepared?.descriptor.itemId,
    })
    return {
      participants: { server: script.participant },
      nextActions: withSaveLearning(
        script.nextActions,
        this.isNodeScriptUnexplained(record),
      ),
      material: this.nodeScriptMaterial(record, script),
    }
  }

  /** {@link StudyService.ownedRunParts} of a rust-test run; its error, also one from before the run existed, makes a released run read failed. */
  private rustTestParts(
    record: RustTestStudyRecord,
    input: ViewRunProjectionInput,
  ) {
    const { run, prepared } = record.rustTest
    const rust = projectRustTestState({
      ...input,
      view: run?.view(),
      itemId: prepared?.descriptor.itemId,
      hasError: Boolean(record.error),
    })
    return {
      participants: { server: rust.participant },
      nextActions: withSaveLearning(
        rust.nextActions,
        this.isRustTestUnexplained(record),
      ),
      material: this.rustTestMaterial(record, rust),
    }
  }

  /** {@link StudyService.ownedRunParts} of a rust-bin run. */
  private rustBinParts(
    record: RustBinStudyRecord,
    input: ViewRunProjectionInput,
  ) {
    const { run, prepared, history } = record.rustBin
    const projected = projectRustBinState({
      ...input,
      view: run?.view(),
      itemId: prepared?.descriptor.itemId,
      hasError: Boolean(record.error),
    })
    return {
      participants: {},
      nextActions: this.confirmedLldbNextActions(record, history, projected),
      material: this.rustBinMaterial(record, projected),
    }
  }

  /** {@link StudyService.ownedRunParts} of a swift-test run. */
  private swiftTestParts(
    record: SwiftTestStudyRecord,
    input: ViewRunProjectionInput,
  ) {
    const { run, prepared, history } = record.swiftTest
    const projected = projectSwiftTestState({
      ...input,
      view: run?.view(),
      itemId: prepared?.descriptor.itemId,
      hasError: Boolean(record.error),
    })
    return {
      participants: {},
      nextActions: this.confirmedLldbNextActions(record, history, projected),
      material: this.swiftTestMaterial(record, projected),
    }
  }

  /** {@link StudyService.ownedRunParts} of a bash-script run. */
  private bashScriptParts(
    record: BashScriptStudyRecord,
    input: ViewRunProjectionInput,
  ) {
    const { run, prepared, history } = record.bashScript
    const projected = projectBashScriptState({
      ...input,
      view: run?.view(),
      itemId: prepared?.descriptor.itemId,
      hasError: Boolean(record.error),
    })
    return {
      participants: {},
      nextActions: this.confirmedLldbNextActions(record, history, projected),
      material: this.bashScriptMaterial(record, projected),
    }
  }

  /** {@link StudyService.ownedRunParts} of a php-test run. */
  private phpTestParts(
    record: PhpTestStudyRecord,
    input: ViewRunProjectionInput,
  ) {
    const { run, prepared, history } = record.phpTest
    const projected = projectPhpTestState({
      ...input,
      view: run?.view(),
      itemId: prepared?.descriptor.itemId,
      hasError: Boolean(record.error),
    })
    return {
      participants: {},
      nextActions: this.confirmedLldbNextActions(record, history, projected),
      material: this.phpTestMaterial(record, projected),
    }
  }

  /** {@link StudyService.ownedRunParts} of a chrome-extension run: its state, actions, pauses and observation come from its run (SR17). */
  private chromeExtensionParts(
    record: ChromeExtensionStudyRecord,
    input: ViewRunProjectionInput,
  ) {
    const extension = projectChromeExtensionState({
      ...input,
      view: record.chromeExtension.run?.view(),
    })
    return {
      participants: { extension: extension.participant },
      nextActions: withSaveLearning(
        extension.nextActions,
        this.isExtensionUnexplained(record),
      ),
      material: this.chromeExtensionMaterial(record, extension),
    }
  }

  /**
   * Gives the last stop of a test run as the resource's `participants.server`; read by {@link StudyService.state}.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @returns The stop's addresses, the test's phase and, while it can be continued, the arguments that do; `undefined` before the first stop.
   * @example this.testRunParticipant(reading)?.resumable // => true at a stop of a run that still takes input
   */
  private testRunParticipant({ record, canControl }: RunReading) {
    const stop = record.nodeStops?.at(-1)
    if (!stop) return undefined
    const snapshotUri = this.uri(record.id, `node-stops/${stop.index}`)
    const resumable = Boolean(
      canControl && record.nodeRun && record.nodePhase === 'paused',
    )
    return {
      snapshotUri,
      sourceUri: `${snapshotUri}/source/typescript`,
      itemId: record.nodePrepared?.descriptor.itemId,
      actionId: undefined,
      phase: record.nodePhase,
      resumable,
      continueArguments: resumable
        ? {
            instanceId: this.instanceId,
            runId: record.id,
            participant: 'server' as const,
            sessionId: stop.sessionId,
            threadId: stop.threadId,
            generation: stop.index + 1,
          }
        : undefined,
    }
  }

  /**
   * Gives one participant of a browser run, the page or the server, for the resource's `participants`; read by {@link StudyService.state}.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @param name - The participant.
   * @returns Its last committed stop, its phase and, while it is paused there, the arguments that continue it.
   * @example this.browserRunParticipant(reading, 'browser').phase // => 'paused'
   */
  private browserRunParticipant(
    { record, runtime, canControl }: RunReading,
    name: Participant,
  ) {
    const participant = runtime?.participants[name],
      snapshot = participant?.snapshot
    const snapshotUri = snapshot
      ? this.uri(record.id, `snapshots/${encodeURIComponent(snapshot.id)}`)
      : undefined
    const resumable = Boolean(
      canControl && snapshot && isPausedAtSnapshot(participant, snapshot),
    )
    const continueArguments: ContinueInput | undefined =
      resumable && snapshot
        ? {
            instanceId: this.instanceId,
            runId: record.id,
            participant: name,
            ...snapshot.pause,
            // Sent back to codebook_continue, it makes the call answer with the run's next state.
            answer: 'next',
          }
        : undefined
    return {
      snapshotUri,
      sourceUri: snapshotUri && `${snapshotUri}/source/typescript`,
      itemId: snapshot?.itemId,
      actionId: snapshot?.actionId,
      // A debugger that has stopped is reported as paused only with its committed observation: while the stop is still inspected, the participant reads as running, like the run's state.
      phase:
        participant?.phase === 'paused' && !snapshot
          ? 'running'
          : participant?.phase,
      resumable,
      continueArguments,
    }
  }

  /**
   * Says whether a run owes a learning summary, and what keeps {@link StudyService.explain} from taking one; read by {@link StudyService.state}.
   * A run that went to its end and saved no learning summary would be saved without a summary and a sequence, also when its declared result was not seen: the resource says so where the agent reads after the end. Only once the run is released: until then it has no `terminalReference` to cite, and an explanation is refused as busy.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @returns `isMissing`; `isBudgetSpent`, when explain refuses every new key; `evidenceFailure`, with which it refuses every new key of a stopped run.
   * @example this.owedLearningSummary(reading).isMissing // => true for a completed run without an explanation that carries a summary
   */
  private owedLearningSummary({
    record,
    runtime,
    terminalReason,
    holdsHistory,
  }: RunReading) {
    const isMissing =
      holdsHistory &&
      record.stopped &&
      runtime?.status === 'completed' &&
      !terminalReason &&
      // A summary is saved with an explanation, which cites at least one captured value: a run whose every declared value could not be read has none to cite.
      runtime.snapshots.some(
        (snapshot) => Object.keys(snapshot.values).length > 0,
      ) &&
      ![...record.explanations.values()].some(
        (explanation) => explanation.learningSummary,
      )
    return {
      isMissing,
      isBudgetSpent: record.explanationKeys.size >= MAX_EXPLANATIONS,
      evidenceFailure: this.stoppedRunEvidenceFailure(record),
    }
  }

  /**
   * Lists what the chat can do next with a browser or test run; read by {@link StudyService.state}.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @param canContinue - Which participants are paused and can be continued.
   * @param owedSummary - Whether a learning summary is owed and taken ({@link StudyService.owedLearningSummary}).
   * @returns The actions, in the order the chat takes them.
   * @example this.nextActionsOf(reading, { server: false, browser: true }, owed) // => ['continue-browser', 'stop', 'read-history']
   */
  private nextActionsOf(
    { record, runtime, canControl, holdsHistory }: RunReading,
    canContinue: { server: boolean; browser: boolean },
    owedSummary: ReturnType<StudyService['owedLearningSummary']>,
  ): string[] {
    // After a stop whose release failed, only the stop is offered again (F91, D18).
    if (record.cleanupError && !record.stopped) return ['stop']
    const takesSummary =
      owedSummary.isMissing &&
      !owedSummary.isBudgetSpent &&
      owedSummary.evidenceFailure === undefined
    // A sealed test history without a saved explanation asks for codebook_explain_node_history.
    // Only a history with an entry holds anything to explain or save; a history sealed with none (or removed from Saved studies) has no Save item either.
    const takesNodeLearning =
      holdsHistory &&
      record.nodeLearning !== undefined &&
      record.nodeLearning.coverage === 'none' &&
      (record.nodeHistoryEntryCount ?? 0) > 0
    return [
      canControl && record.prepared && runtime?.status === 'ready'
        ? runtime.nextAction
        : undefined,
      canContinue.server ? 'continue-server' : undefined,
      canContinue.browser ? 'continue-browser' : undefined,
      !record.stopped ? 'stop' : undefined,
      takesSummary ? 'save-learning-summary' : undefined,
      takesNodeLearning ? 'save-node-learning' : undefined,
      holdsHistory ? 'read-history' : undefined,
    ].filter((value) => value !== undefined)
  }

  /**
   * Names where a browser or test run stands, for the resource's `state`; read by {@link StudyService.state}.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @returns The end of the run first, then its preparation, then the word of its runtime or test.
   * @example this.runStateOf(reading) // => 'ready'
   */
  private runStateOf({ record, runtime, terminalReason }: RunReading): string {
    if (record.stopped) return 'stopped'
    if (record.stopping) return 'stopping'
    if (terminalReason) return 'failed'
    // A pause in the load of the first page is published before preparation ends (X14), on the server or in the page: the learner continues it, then the run reads ready. A chat that waits for news is told of it at once.
    const isPaused =
      runtime?.status === 'paused-server' ||
      runtime?.status === 'paused-browser'
    if (!record.prepared && !isPaused) return 'preparing'
    return runtime?.status ?? record.nodePhase ?? 'preparing'
  }

  /**
   * Gives the resource's fields about the run's operations: the receipt of the last action, every operation's progress in data and in words, and what the run declared and did not get; read by {@link StudyService.state}.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @returns The fields; one the run has nothing for stays out.
   * @example this.operationFieldsOf(reading).operations.length // => 2 for a run that declares two operations
   */
  private operationFieldsOf({
    record,
    runtime,
    terminalReason,
    canControl,
  }: RunReading) {
    const outcomeWord = terminalReason ? 'failed' : runtime?.status
    // The words of a version 3 run's progress, for the chat as for the status item (DES-5).
    const operationStatus = describeOperationStatus(
      runtime?.operations,
      record.stopped ? 'stopped' : outcomeWord,
      runtime?.operationFailure,
      projectPageLoadStatus(runtime),
    )
    return {
      operation: record.action?.receipt,
      // A version 3 run lists each declared operation's progress; the other runs list the receipts of their actions.
      operations:
        runtime?.operations ??
        [...record.actions.values()].map((action) => action.receipt),
      ...(operationStatus ? { operationStatus } : {}),
      ...this.recordedStopsOf(record, runtime),
      // What the run declared and did not get (API 1.68): the run went on, and its outcome is at most partial.
      ...presentFieldsOf(
        runtime,
        'stopsNotReached',
        'unmetDeclarations',
        'resultPage',
      ),
      // The next operation was refused before anything reached the page, and the run takes it again with another selector.
      ...(canControl ? presentFieldsOf(runtime, 'operationRefused') : {}),
    }
  }

  /**
   * Gives the resource's fields about what the run waits for: a server render, the editor window, a library's build, and the learner's confirmation of its operations; read by {@link StudyService.state}.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @returns The fields; one the run has nothing for stays out.
   * @example this.waitingFieldsOf(reading).message // => 'Building @demo/lib for the Example…'
   */
  private waitingFieldsOf(reading: RunReading) {
    const { record, runtime } = reading
    const message = waitingMessageOf(reading)
    const confirmation = this.operationsConfirmationOf(record)
    return {
      ...(message ? { message } : {}),
      // A server render in progress also says that its first execution was not observed.
      ...(runtime?.firstExecutionObserved === false
        ? { firstExecutionObserved: false as const }
        : {}),
      ...(confirmation
        ? {
            confirmation: confirmation.state,
            ...(confirmation.setting
              ? { confirmationSetting: confirmation.setting }
              : {}),
          }
        : {}),
    }
  }

  /**
   * Gives a test run's `nodeTest` block; read by {@link StudyService.state}.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @returns Its stops, result and history; `undefined` for a run of another profile.
   * @example this.nodeTestBlockOf(reading)?.testResult // => 'passed'
   */
  private nodeTestBlockOf({ record, nodeOutcome, holdsHistory }: RunReading) {
    if (record.profile !== NODE_TEST_PROFILE) return undefined
    const { nodeResult, nodeRun } = record
    return {
      configurationHash: record.nodePrepared?.configurationHash,
      stops: (record.nodeStops ?? []).map((stop) => {
        const uri = this.uri(record.id, `node-stops/${stop.index}`)
        return {
          index: stop.index,
          participant: 'server',
          snapshotUri: uri,
          sourceUri: `${uri}/source/typescript`,
          path: stop.source.path,
          hash: stop.source.hash,
          line: stop.frame.line,
          column: stop.frame.column,
          ...declaredLineIfMoved(stop.source, stop.frame),
          ...testStopNotesOf(stop),
        }
      }),
      // The same name as a browser run's: the declared stops the run went on without, each with why.
      ...(nodeRun?.stopsNotReached?.length
        ? { stopsNotReached: [...nodeRun.stopsNotReached] }
        : {}),
      result: nodeResult && {
        exitCode: nodeResult.exitCode,
        signal: nodeResult.signal,
        output: nodeResult.output,
      },
      testResult: nodeTestResultKind(nodeResult),
      ...this.projectNodeTestHistory(
        record,
        holdsHistory,
        nodeOutcome?.replayAvailable ?? false,
      ),
    }
  }

  /**
   * Gives the resource's fields about what a run accepted: its manifest, the hash of its declaration and its learning item; read by {@link StudyService.state}.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @returns The fields, each `undefined` until the run has it.
   * @example this.manifestFieldsOf(reading).manifestUri // => undefined while the run prepares
   */
  private manifestFieldsOf({ record, runtime }: RunReading) {
    const nodeHash = record.nodePrepared?.configurationHash
    const definition =
      record.profile === REPOSITORY_BROWSER_PROFILE
        ? record.definition
        : undefined
    return {
      manifestUri:
        runtime?.manifest || record.nodePrepared
          ? this.uri(record.id, 'manifest')
          : undefined,
      manifestHash: runtime?.manifest?.hash ?? nodeHash,
      configurationHash:
        definition && this.canonicalConfigurationHash(record, definition),
      itemId: definition?.descriptor.itemId,
    }
  }

  /**
   * Lists the committed stops of a browser run for the resource's `observations`; read by {@link StudyService.state}.
   * @param record - The run.
   * @param runtime - Its runtime's view, when it has one.
   * @returns For each stop what was paused where, and the addresses of its values, source and image.
   * @example this.observationsOf(record, undefined) // => []
   */
  private observationsOf(
    record: StudyRecord,
    runtime: RuntimeView | undefined,
  ) {
    if (!runtime) return []
    return runtime.snapshots.map((snapshot) => {
      const snapshotUri = this.uri(
        record.id,
        `snapshots/${encodeURIComponent(snapshot.id)}`,
      )
      const dataFunction = runtime.dataFunctions?.[snapshot.id]
      const capture = runtime.snapshotCaptures?.[snapshot.id]
      return {
        id: snapshot.id,
        itemId: snapshot.itemId,
        actionId: snapshot.actionId,
        participant: snapshot.participant,
        capturePhase: snapshot.capturePhase,
        // Only the labels the snapshot carries (a server-render pause's labels; `pageRequests` at a pause of a run with operations; `pageDrawn: false` at a server stop the browser had drawn nothing for); a pause without them gains no key.
        ...pauseLabelOf(snapshot),
        // Only at a pause of a text typed key by key: how much of it the page had received.
        ...typedSoFarOf(snapshot, record.definition),
        // A live field of a Pages pause only (never saved in a study): the data function the pause is inside.
        ...(dataFunction ? { dataFunction } : {}),
        // Present only for a stop the debugger bound on another line than declared: the sentence that names the paused line.
        place: this.boundPlace(record, snapshot, false)?.place,
        snapshotUri,
        inspectionUri: `${snapshotUri}/inspection`,
        imageWithheldReason: capture?.withheldReason,
        imageUri:
          capture?.status === 'captured' ? `${snapshotUri}/image` : undefined,
        sourceUri: `${snapshotUri}/source/typescript`,
      }
    })
  }

  /** Lists the images a browser run asked for, by phase, for the resource's `captures`; read by {@link StudyService.state}. @example this.captureEntriesOf(record, undefined) // => [] */
  private captureEntriesOf(
    record: StudyRecord,
    runtime: RuntimeView | undefined,
  ) {
    return Object.entries(runtime?.captures ?? {}).map(([phase, capture]) => ({
      phase,
      status: capture.status,
      withheldReason: capture.withheldReason,
      error: capture.error,
      uri:
        capture.status === 'captured'
          ? this.uri(record.id, `images/${phase}`)
          : undefined,
    }))
  }

  /**
   * Gives the error of a browser or test run for the resource; read by {@link StudyService.state}. A failure inside the runtime has no tool error of its own; its text becomes the cause an agent can quote.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @returns The run's own error, else the error of its runtime's failure; `undefined` for a run without either.
   * @example this.runErrorOf(reading)?.code // => 'VITE_PAGE_RELOADED'
   */
  private runErrorOf({ record, runtime, runtimeFailure }: RunReading) {
    if (record.error) return record.error.describe()
    if (!runtimeFailure) return undefined
    return withSetupDeadlineSideEffects(
      this.runtimeFailureError(
        runtimeFailure,
        runtime?.operationFailure,
        this.uri(record.id),
        {
          runId: record.id,
          session: runtime?.session,
          savedSession: runtime?.savedSession,
        },
        runtime?.apiServer?.outputTail,
      ),
      runtime,
    ).describe()
  }

  /**
   * Gives the reference with which a learning summary's last step cites the run's result; read by {@link StudyService.state}.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @returns The reference for a released browser run whose result was seen and has a picture; `undefined` for any other run.
   * @example this.terminalReferenceOf(reading)?.kind // => 'terminal'
   */
  private terminalReferenceOf({ record, runtime }: RunReading) {
    if (!record.stopped || !record.definition || !runtime) return undefined
    const after = runtime.captures.after
    const captureHash =
      after?.status === 'captured' ? after.renderer?.hash : undefined
    if (!captureHash || !hasReferableResult(runtime)) return undefined
    return {
      kind: 'terminal' as const,
      configurationHash: this.canonicalConfigurationHash(
        record,
        record.definition,
      ),
      captureHash,
    }
  }

  /** Hides the hash of a result's picture that holds what the learner typed in secret, only in the returned state, so that `materialSignature` stays the same when a secret becomes known later. Called by {@link StudyService.state}. @example this.shownTerminalReference(undefined) // => undefined */
  private shownTerminalReference(
    reference: ReturnType<StudyService['terminalReferenceOf']>,
  ) {
    if (!reference) return undefined
    const { kind, configurationHash, captureHash } = reference
    return maskLearnerSecretText(captureHash, this.learnerSecretsOfRuns()) ===
      captureHash
      ? reference
      : { kind, configurationHash, captureHashRedacted: true as const }
  }

  /** Gives the time by which a browser run has to be prepared: the time a preparation pause was held moves it (Cycle 0086), as it moves the runtime's own budget. Read by {@link StudyService.state}. @example this.preparationDeadlineMs(reading) // => record.createdAt + REPOSITORY_SETUP_TIMEOUT_MS while nothing was held */
  private preparationDeadlineMs({ record, runtime }: RunReading): number {
    return (
      record.createdAt +
      REPOSITORY_SETUP_TIMEOUT_MS +
      (runtime?.preparationHeldMs ?? 0)
    )
  }

  /**
   * Tells the chat how long a browser run may still prepare, by Codebook's own clock; read by {@link StudyService.state}. A fresh clock reading guides preparation polling without changing durable evidence identity, so it is no part of the material.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @param isPreparing - Whether the resource reads `preparing`.
   * @returns When the state was read and the time left while the run prepares, and for how long it has waited for what its `message` says, also between two stops of the entry page; none for a run of another profile.
   * @example this.preparationClock(reading, false) // => { observedAt: undefined, preparationRemainingMs: undefined }
   */
  private preparationClock(
    reading: RunReading,
    isPreparing: boolean,
  ): {
    observedAt: string | undefined
    preparationRemainingMs: number | undefined
    waitedSeconds?: number
  } {
    const isBrowserRun = reading.record.profile === REPOSITORY_BROWSER_PROFILE
    const observedAtMs = this.now()
    const wait = preparationWaitOf(reading)
    return {
      ...(isBrowserRun && isPreparing
        ? {
            observedAt: new Date(observedAtMs).toISOString(),
            preparationRemainingMs: Math.max(
              0,
              this.preparationDeadlineMs(reading) - observedAtMs,
            ),
          }
        : { observedAt: undefined, preparationRemainingMs: undefined }),
      ...(wait && {
        waitedSeconds: Math.max(
          0,
          Math.floor(
            (observedAtMs - wait.startedAtMs) / MILLISECONDS_PER_SECOND,
          ),
        ),
      }),
    }
  }

  /**
   * Gives the resource's `participants`: every place the run's code runs in, by the debugger session that pauses it; read by {@link StudyService.state}.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @param own - The participant a run the service drives through its view gives itself ({@link StudyService.ownedRunParts}).
   * @returns `browser` for every run, `server` for one with a server, a test or a program, `extension` for an extension run.
   * @example this.participantsOf(reading, {}).browser.phase // => 'paused'
   */
  private participantsOf(
    reading: RunReading,
    own: NonNullable<ReturnType<StudyService['ownedRunParts']>>['participants'],
  ) {
    const testParticipant = this.testRunParticipant(reading)
    return {
      ...(reading.runtime?.participants.server
        ? { server: this.browserRunParticipant(reading, 'server') }
        : {}),
      ...(testParticipant ? { server: testParticipant } : {}),
      ...('server' in own ? { server: own.server } : {}),
      ...('extension' in own ? { extension: own.extension } : {}),
      browser: this.browserRunParticipant(reading, 'browser'),
    }
  }

  /**
   * Gives the resource's fields about how the run stands or ended: its outcomes, its error and what it still holds; read by {@link StudyService.state}.
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @returns The fields.
   * @example this.endFieldsOf(reading).cleaned // => true once the run was released
   */
  private endFieldsOf(reading: RunReading) {
    const { record, runtime } = reading
    return {
      runtimeOutcome: reading.runtimeOutcome,
      captureOutcome: runtime?.captureOutcome,
      withheldImages: runtime?.withheldImages,
      finalOutcome: reading.finalOutcome,
      terminalReason: reading.terminalReason,
      error: this.runErrorOf(reading),
      cleanupError: record.cleanupError?.describe(),
      cleaned: record.stopped,
      ...releaseFieldsOf(runtime, record.stopped),
    }
  }

  /**
   * Gives what became of a run's study: its checkpoint, its recording and what both show; read by {@link StudyService.state}. A test run's outcomes come from its run and history facts instead ({@link StudyService.projectNodeOutcome}).
   * @param reading - The run as it was read ({@link StudyService.readRun}).
   * @param material - What the resource says of the run itself.
   * @param materialSignature - The signature of that material.
   * @returns The resource's fields.
   * @example this.savedFieldsOf(reading, material, signature).studyOutcome // => 'pending' until the checkpoint is saved
   */
  private savedFieldsOf(
    { record, nodeOutcome }: RunReading,
    material: {
      finalOutcome: Parameters<typeof studyOutcomeOf>[0]
      resourcesReleased: boolean
    },
    materialSignature: string,
  ) {
    const historyOutcome = historyOutcomeOf(record, materialSignature)
    const studyOutcome =
      nodeOutcome?.studyOutcome ??
      studyOutcomeOf(
        material.finalOutcome,
        record.stopped || material.resourcesReleased,
        historyOutcome.status,
      )
    const recording = nodeOutcome
      ? this.nodeRecording(record, nodeOutcome.recordingStatus)
      : browserRecordingOf(record, materialSignature)
    return {
      historyOutcome,
      studyOutcome,
      recording,
      recordedStudyOutcome:
        nodeOutcome?.recordedStudyOutcome ??
        recordedStudyOutcomeOf(studyOutcome, recording),
    }
  }

  /** Projects bounded current state and actionable next steps without copying the full event log; a completed run whose final save is under way shows no result yet ({@link StudyService.shownRuntimeOf}). @example service.state(record).nextActions */
  state(record: StudyRecord) {
    const reading = this.readRun(record)
    const { runtime } = reading
    const owned = this.ownedRunParts(record, reading.canControl)
    const participants = this.participantsOf(reading, owned?.participants ?? {})
    const ownMaterial: AnyFieldOf<NonNullable<typeof owned>['material']> =
      owned?.material ?? {}
    const owedSummary = this.owedLearningSummary(reading)
    const nextActions =
      owned?.nextActions ??
      this.nextActionsOf(
        reading,
        {
          server: Boolean(participants.server?.resumable),
          browser: participants.browser.resumable,
        },
        owedSummary,
      )
    const runState = this.runStateOf(reading)
    const terminalReference = this.terminalReferenceOf(reading)
    const material = {
      instanceId: this.instanceId,
      runId: record.id,
      studyId: `${this.instanceId}_${record.id}`,
      runtimeRunId: runtime?.runId ?? record.nodeRun?.id,
      profile: record.profile,
      state: runState,
      runtimeState: runtime?.status ?? record.nodePhase,
      createdAt: new Date(record.createdAt).toISOString(),
      deadlineAt: new Date(record.deadlineAt).toISOString(),
      preparationDeadlineAt:
        record.profile === REPOSITORY_BROWSER_PROFILE
          ? new Date(this.preparationDeadlineMs(reading)).toISOString()
          : undefined,
      activeTimeoutMs: ACTIVE_TIMEOUT_MS,
      nextActions,
      ...this.explanationDueOf(record, nextActions),
      participants,
      ...this.operationFieldsOf(reading),
      ...this.waitingFieldsOf(reading),
      ...sessionFieldsOf(runtime),
      observed: runtime?.observed,
      links: runtime?.links,
      nodeTest: this.nodeTestBlockOf(reading),
      ...applicationFieldsOf(runtime, runState === 'preparing'),
      ...this.manifestFieldsOf(reading),
      observations: this.observationsOf(record, runtime),
      ...this.endFieldsOf(reading),
      captures: this.captureEntriesOf(record, runtime),
      terminalReference,
      explanations: [...record.explanations.values()].map((value) =>
        this.uri(record.id, `explanations/${value.id}`),
      ),
      eventsUri: this.uri(record.id, 'events/0'),
      runUri: this.uri(record.id),
      ...ownMaterial,
    }
    // Receipt fields are excluded from the signature to avoid a save/report/save feedback loop.
    const materialSignature = sha256(JSON.stringify(material))
    const saved = this.savedFieldsOf(reading, material, materialSignature)
    return {
      ...material,
      ...this.openQuestionOf(reading, material),
      terminalReference: this.shownTerminalReference(terminalReference),
      // Present while the run lacks a learning summary: the step to save one while explain still accepts a new key, the spent budget once it does not; gone once an explanation with a learning summary is saved.
      saveLearningSummary: learningSummaryAdvice(
        owedSummary.isMissing,
        owedSummary.isBudgetSpent,
        terminalReference !== undefined,
        [...record.explanationKeys.values()].some(
          (accepted) => accepted.isSavingLearningSummary,
        ),
        owedSummary.evidenceFailure,
      ),
      ...this.preparationClock(reading, material.state === 'preparing'),
      materialSignature,
      ...saved,
      ...this.replayOpeningOf(
        record,
        saved.historyOutcome.status,
        saved.recording.contextStatus,
      ),
    }
  }

  /**
   * Gives the run resource and the answer of `codebook_stop` the ready call that opens the run's replay, once there is one to open; read by {@link state}.
   * @param record - The run.
   * @param historyStatus - What became of the run's saved study.
   * @param contextStatus - What became of the recording's saved source and values, without which no recording opens.
   * @returns `openReplayArguments` for an ended browser run whose recording is saved, or still being written, which the open waits for ({@link openReplayForChat}); nothing for every other run, whose replay the learner opens ({@link OPEN_SAVED_REPLAY_HELP}).
   * @example this.replayOpeningOf(record, 'pending', 'pending') // => { openReplayArguments: { instanceId, runId, action: 'open' } }
   */
  private replayOpeningOf(
    record: StudyRecord,
    historyStatus: string,
    contextStatus: string | undefined,
  ): { openReplayArguments?: PlaybackRequest } {
    const hasReplay =
      contextStatus === 'saved' ||
      historyStatus === 'pending' ||
      contextStatus === 'pending'
    const canOpen =
      record.profile === REPOSITORY_BROWSER_PROFILE &&
      record.stopped &&
      record.recording !== undefined &&
      this.playbackController !== undefined
    return canOpen && hasReplay
      ? {
          openReplayArguments: {
            instanceId: this.instanceId,
            runId: record.id,
            action: 'open',
          },
        }
      : {}
  }

  /**
   * Gives the fields of the run resource that a node-server run replaces: its state, its `nodeServer` block, the manifest it freezes and the error that shows a request failure beside the run's own; read by {@link StudyService.state}.
   * @param record - The node-server run.
   * @param server - Its projection ({@link projectNodeServerState}).
   * @returns The fields, which the resource spreads over the generic ones so they enter the material signature.
   * @example this.nodeServerMaterial(record, server).state // => 'responded'
   */
  private nodeServerMaterial(
    record: NodeServerStudyRecord,
    server: ReturnType<typeof projectNodeServerState>,
  ) {
    const failure = server.nodeServer?.requestFailure
    const prepared = record.nodeServer.prepared
    return {
      state: server.state,
      // A server run is never saved: it reads pending-teardown while it lives and not-demonstrated once it ended.
      finalOutcome:
        record.stopped || record.error
          ? ('not-demonstrated' as const)
          : ('pending-teardown' as const),
      runtimeState: server.state,
      runtimeRunId: record.nodeServer.run?.id,
      nodeServer: server.nodeServer && {
        ...server.nodeServer,
        configurationHash: prepared?.configurationHash,
        ...projectNodeServerHistory({
          studyId: `${this.instanceId}_${record.id}`,
          ...this.activeHistoryRecorder(
            record,
            record.nodeServer.history,
            record.nodeServer.historyUnavailable,
          ),
          historyUri: `codebook://node-history/${this.instanceId}_${record.id}`,
          // A server run seals inside its stop, once its run ended.
          released: true,
        }),
      },
      manifestUri: prepared ? this.uri(record.id, 'manifest') : undefined,
      manifestHash: prepared?.configurationHash,
      // The run's own error wins; a failed request shows beside a run that goes on.
      error:
        record.error?.describe() ??
        (failure
          ? this.sanitizedError(
              new StudyError(
                failure.code,
                failure.message,
                undefined,
                undefined,
                undefined,
                failure.details,
              ),
            ).describe()
          : undefined),
    }
  }

  /**
   * Gives the fields of the run resource that a node-script run replaces: its state, its `nodeScript` block with the history's verdicts, the manifest it freezes and the run's own error.
   * @param record - The node-script run.
   * @param script - Its projection ({@link projectNodeScriptState}).
   * @returns The fields, which the resource spreads over the generic ones so they enter the material signature.
   * @example this.nodeScriptMaterial(record, script).state // => 'ended'
   */
  private nodeScriptMaterial(
    record: NodeScriptStudyRecord,
    script: ReturnType<typeof projectNodeScriptState>,
  ) {
    const prepared = record.nodeScript.prepared
    return {
      state: script.state,
      // A script run is never saved as a study: it reads pending-teardown while it lives and not-demonstrated once it ended.
      finalOutcome:
        record.stopped || record.error
          ? ('not-demonstrated' as const)
          : ('pending-teardown' as const),
      runtimeState: script.state,
      runtimeRunId: record.nodeScript.run?.id,
      nodeScript: script.nodeScript && {
        ...script.nodeScript,
        configurationHash: prepared?.configurationHash,
        ...projectNodeServerHistory({
          studyId: `${this.instanceId}_${record.id}`,
          ...this.activeHistoryRecorder(
            record,
            record.nodeScript.history,
            record.nodeScript.historyUnavailable,
          ),
          historyUri: `codebook://node-history/${this.instanceId}_${record.id}`,
          // A script run seals inside its stop, once its run ended.
          released: true,
        }),
      },
      manifestUri: prepared ? this.uri(record.id, 'manifest') : undefined,
      manifestHash: prepared?.configurationHash,
      error: record.error?.describe(),
    }
  }

  /**
   * Gives the fields of the run resource that a rust-test run replaces: its state, its `rustTest` block with the configuration hash and the history's state and verdicts, the manifest it freezes and the run's own error.
   * @param record - The rust-test run.
   * @param rust - Its projection ({@link projectRustTestState}).
   * @returns The fields, which the resource spreads over the generic ones so they enter the material signature.
   * @example this.rustTestMaterial(record, rust).state // => 'paused'
   */
  private rustTestMaterial(
    record: RustTestStudyRecord,
    rust: ReturnType<typeof projectRustTestState>,
  ) {
    const prepared = record.rustTest.prepared
    return {
      state: rust.state,
      // A Rust test run is never saved as a study (its history is its replay): it reads pending-teardown while it lives and not-demonstrated once released or failed.
      finalOutcome:
        record.stopped || record.error
          ? ('not-demonstrated' as const)
          : ('pending-teardown' as const),
      runtimeState: rust.state,
      runtimeRunId: record.rustTest.run?.id,
      rustTest: rust.rustTest && {
        ...rust.rustTest,
        configurationHash: prepared?.configurationHash,
        ...projectNodeServerHistory({
          studyId: `${this.instanceId}_${record.id}`,
          ...this.activeHistoryRecorder(
            record,
            record.rustTest.history,
            record.rustTest.historyUnavailable,
          ),
          historyUri: `codebook://node-history/${this.instanceId}_${record.id}`,
          // A Rust test run seals at its verdict and keeps its output terminal until it is released.
          released: record.stopped,
        }),
      },
      manifestUri: prepared ? this.uri(record.id, 'manifest') : undefined,
      manifestHash: prepared?.configurationHash,
      error: record.error?.describe(),
    }
  }

  /**
   * Projects the run resource fields a `rust-bin`, `swift-test`, `bash-script` or `php-test` run replaces: its state, the manifest, the error, and its block with the configuration hash and the history's verdicts.
   * @param record - The run.
   * @param state - What the service keeps of it.
   * @param projected - The run's state word and its block, absent before the run exists.
   * @returns The fields, and the block to put under the profile's own name.
   * @example this.confirmedLldbMaterial(record, record.swiftTest, 'paused', block).fields.state // => 'paused'
   */
  private confirmedLldbMaterial<State extends string, Block extends object>(
    record: StudyRecord,
    state:
      | RustBinRecordState
      | SwiftTestRecordState
      | BashScriptRecordState
      | PhpTestRecordState,
    stateWord: State,
    block: Block | undefined,
  ) {
    const { prepared } = state
    const historyId = `${this.instanceId}_${record.id}`
    return {
      fields: {
        state: stateWord,
        finalOutcome:
          record.stopped || record.error
            ? ('not-demonstrated' as const)
            : ('pending-teardown' as const),
        runtimeState: stateWord,
        runtimeRunId: state.run?.id,
        manifestUri: prepared ? this.uri(record.id, 'manifest') : undefined,
        manifestHash: prepared?.configurationHash,
        error: record.error?.describe(),
      },
      block: block && {
        ...block,
        configurationHash: prepared?.configurationHash,
        ...projectNodeServerHistory({
          studyId: historyId,
          ...this.activeHistoryRecorder(
            record,
            state.history,
            state.historyUnavailable,
          ),
          historyUri: `codebook://node-history/${historyId}`,
          released: record.stopped,
        }),
      },
    }
  }

  private rustBinMaterial(
    record: RustBinStudyRecord,
    { state, rustBin }: ReturnType<typeof projectRustBinState>,
  ) {
    const material = this.confirmedLldbMaterial(
      record,
      record.rustBin,
      state,
      rustBin,
    )
    return { ...material.fields, rustBin: material.block }
  }

  private swiftTestMaterial(
    record: SwiftTestStudyRecord,
    { state, swiftTest }: ReturnType<typeof projectSwiftTestState>,
  ) {
    const material = this.confirmedLldbMaterial(
      record,
      record.swiftTest,
      state,
      swiftTest,
    )
    return { ...material.fields, swiftTest: material.block }
  }

  private bashScriptMaterial(
    record: BashScriptStudyRecord,
    { state, bashScript }: ReturnType<typeof projectBashScriptState>,
  ) {
    const material = this.confirmedLldbMaterial(
      record,
      record.bashScript,
      state,
      bashScript,
    )
    return { ...material.fields, bashScript: material.block }
  }

  private phpTestMaterial(
    record: PhpTestStudyRecord,
    { state, phpTest }: ReturnType<typeof projectPhpTestState>,
  ) {
    const material = this.confirmedLldbMaterial(
      record,
      record.phpTest,
      state,
      phpTest,
    )
    return { ...material.fields, phpTest: material.block }
  }

  /**
   * The declaration and hash a chrome-extension run's manifest resource serves: click input texts shown as `[pending]` until typed, masked when secret, with the hash over the canonical redacted form.
   * Called by {@link chromeExtensionMaterial} and the manifest resource.
   * @param record - A chrome-extension run whose declaration is prepared.
   * @returns The served configuration and its hash, or `undefined` before the declaration is prepared.
   * @example
   * service.extensionManifestFields(record)?.configuration.clicks[0]?.inputs?.[0]?.text // => '[masked]' for a password
   */
  extensionManifestFields(record: {
    chromeExtension?: ChromeExtensionStudyRecord['chromeExtension']
  }) {
    const prepared = record.chromeExtension?.prepared
    if (!prepared) return undefined
    const states = record.chromeExtension?.run?.view().inputStates ?? []
    const canonical = redactExtensionInputs(
      prepared.configuration,
      states,
      'canonical',
    )
    return {
      configuration: redactExtensionInputs(
        prepared.configuration,
        states,
        'view',
      ),
      configurationHash: sha256(JSON.stringify(canonical)),
    }
  }

  /**
   * Gives the fields of the run resource that a chrome-extension run replaces: its state, its `chromeExtension` block, `claimable`, the manifest it freezes and its failure; read by {@link StudyService.state}.
   * @param record - The chrome-extension run.
   * @param extension - Its projection ({@link projectChromeExtensionState}).
   * @returns The fields, which the resource spreads over the generic ones so they enter the material signature.
   * @example this.chromeExtensionMaterial(record, extension).claimable // => true after an observed result
   */
  private chromeExtensionMaterial(
    record: ChromeExtensionStudyRecord,
    extension: ReturnType<typeof projectChromeExtensionState>,
  ) {
    const prepared = record.chromeExtension.prepared
    const manifestFields = this.extensionManifestFields(record)
    const view = record.chromeExtension.run?.view()
    return {
      state: extension.state,
      // An extension run reads pending-teardown while it lives and not-demonstrated once it ended; its saved replay is claimed from chromeExtension.learningCoverage and captureMissing.
      finalOutcome:
        record.stopped || record.error
          ? ('not-demonstrated' as const)
          : ('pending-teardown' as const),
      runtimeState: extension.state,
      runtimeRunId: record.chromeExtension.run?.id,
      chromeExtension: extension.chromeExtension && {
        ...extension.chromeExtension,
        configurationHash: manifestFields?.configurationHash,
        ...projectChromeExtensionHistory({
          ...this.activeHistoryRecorder(
            record,
            record.chromeExtension.history,
            record.chromeExtension.historyUnavailable,
          ),
          historyUri: `codebook://node-history/${this.instanceId}_${record.id}`,
        }),
      },
      claimable: extension.claimable,
      manifestUri: prepared ? this.uri(record.id, 'manifest') : undefined,
      manifestHash: manifestFields?.configurationHash,
      // A run that failed shows its failure even before the service adopted it.
      error:
        record.error?.describe() ??
        (view?.phase === 'failed' && view.runFailure
          ? this.sanitizedError(view.runFailure).describe()
          : undefined),
    }
  }

  /**
   * Projects a node-test run's outcome, downgrading recording and study durability once its saved replay has been removed from Saved studies while preserving its runtime {@link NodeTestOutcome.finalOutcome}.
   * @param record - The study record projected by {@link StudyService.state}.
   * @returns The projected node-test outcome, or `undefined` for non-`node-test` profiles.
   * @example this.projectNodeOutcome(record)
   */
  private projectNodeOutcome(record: StudyRecord) {
    if (record.profile !== NODE_TEST_PROFILE) return undefined
    const outcome = projectNodeTestOutcome({
      history: this.nodeHistoryState(record),
      entryCount: record.nodeHistoryEntryCount ?? 0,
      completed: record.nodePhase === 'completed',
      result: record.nodeResult,
      hasError: Boolean(record.error),
      stopped: record.stopped,
      stopsUnattributed: this.nodeStopsUnattributed(record),
      hasStopsNotReached: Boolean(record.nodeRun?.stopsNotReached?.length),
    })
    if (!isStudyRemovalExclusion(record.historyExcluded)) return outcome
    const downgraded =
      outcome.finalOutcome === 'demonstrated' ? 'partial' : outcome.finalOutcome
    const recordingStatus: typeof outcome.recordingStatus = 'unavailable'
    return {
      ...outcome,
      recordingStatus,
      studyOutcome: downgraded,
      recordedStudyOutcome: downgraded,
      replayAvailable: false,
    }
  }

  /**
   * Says where a test run's history stands for {@link projectNodeTestOutcome}; read by {@link StudyService.state}.
   * @param record - The test run.
   * @returns `none` before the history began, else the history's own status.
   * @example this.nodeHistoryState(record) // => 'recording'
   */
  private nodeHistoryState(record: StudyRecord): NodeTestHistoryState {
    if (!record.nodeHistoryWriter) return 'none'
    return record.nodeHistoryStatus ?? 'recording'
  }

  /**
   * Projects a test run's `recording` for the run resource: its status from the run's outcome, why a history is partial, failed or not begun, and the sealed journal's hash as its context; read by {@link StudyService.state}.
   * @param record - The test run.
   * @param status - The recording status of the run's outcome ({@link projectNodeTestOutcome}).
   * @returns The run resource's `recording` of a test run.
   * @example this.nodeRecording(record, 'finalized').contextHash // => the sealed journal's SHA-256
   */
  private nodeRecording(
    record: StudyRecord,
    status: ReturnType<typeof projectNodeTestOutcome>['recordingStatus'],
  ) {
    const sealed = status === 'finalized' || status === 'partial'
    return {
      capture: undefined,
      status,
      reason: this.nodeRecordingReason(record, status),
      endMs: undefined,
      contextStatus: sealed
        ? ('saved' as const)
        : status === 'recording'
          ? ('pending' as const)
          : ('unavailable' as const),
      contextHash: sealed ? record.nodeHistoryHash : undefined,
      studyHash: undefined,
      contextReason:
        status === 'failed'
          ? cutCauseForDisplay(record.nodeHistoryFailure)
          : status === 'unavailable'
            ? historyExclusionReason(record.historyExcluded)
            : undefined,
    }
  }

  /**
   * Says why a test run's `recording` reads its status, for {@link nodeRecording}: the seal's failure, why a sealed history is partial, or why nothing was recorded yet.
   * @param record - The test run.
   * @param status - The recording status of the run's outcome ({@link projectNodeTestOutcome}).
   * @returns The reason, or `undefined` for a history that records or sealed complete.
   * @example this.nodeRecordingReason(record, 'unavailable') // => 'Preparing: the test history starts when preparation passes.'
   */
  private nodeRecordingReason(
    record: StudyRecord,
    status: ReturnType<typeof projectNodeTestOutcome>['recordingStatus'],
  ): string | undefined {
    if (status === 'failed')
      return cutCauseForDisplay(record.nodeHistoryFailure)
    if (status === 'partial')
      return cutCauseForDisplay(record.nodeHistoryReason)
    if (status !== 'unavailable') return undefined
    // A run refused, failed or stopped before its history began recorded nothing; a run still preparing says so.
    return (
      historyExclusionReason(record.historyExcluded) ??
      (record.stopped || record.error
        ? 'The test run ended before its history began; nothing was recorded.'
        : 'Preparing: the test history starts when preparation passes.')
    )
  }

  /** Prevents late acquisitions escaping shutdown while preserving retryable cleanup failures. @example await service.shutdown() */
  async shutdown(): Promise<void> {
    this.stopping = true
    clearInterval(this.maintenance)
    this.repositoryRetirement.abort()
    const attempt = (this.shutdownPromise ??= (async () => {
      // Cancelled navigation failures are expected; drain accepted host effects before reporting retirement.
      const results = await Promise.allSettled([
        this.repository?.flush(),
        Promise.allSettled([...this.repositoryOpens]),
        ...[...this.records.values()].map((record) => this.stopRecord(record)),
      ])
      const failures = results.flatMap((result) =>
        result.status === 'rejected' ? [String(result.reason)] : [],
      )
      if (failures.length)
        throw new StudyError(
          'RUNTIME_FAILED',
          'Owned shutdown remains incomplete.',
          failures.join('; '),
        )
    })())
    try {
      await attempt
    } catch (error) {
      this.shutdownPromise = undefined
      throw error
    }
  }

  /** Fails overload/expiry and cleans completed runtimes even when all MCP clients vanished. @example service.maintain() */
  maintain(): void {
    for (const record of this.records.values()) {
      // A failed release needs an explicit retry; unchanged storage/process failures must not loop.
      if (record.stopped || record.stopping || record.cleanupError) continue
      // A server's own failure ends its run; a failed request never does (D1).
      this.adoptNodeServerFailure(record)
      this.adoptNodeScriptEnd(record)
      this.adoptRustTestEnd(record)
      this.adoptRustBinEnd(record)
      this.adoptSwiftTestEnd(record)
      this.adoptBashScriptEnd(record)
      this.adoptPhpTestEnd(record)
      this.adoptChromeExtensionEnd(record)
      const evidenceFailure = record.runtime?.evidence.failure
      if (evidenceFailure) {
        const message = 'Evidence buffering or persistence failed.'
        record.error = this.writeFailureError(record, message, evidenceFailure)
        // A study found removed later words this error by its removal (row 700).
        record.errorSource = {
          kind: 'write',
          message,
          failure: evidenceFailure,
        }
        record.runtime?.fail(record.error.message)
      }
      this.expireAtDeadline(record)
      const runtimeState = record.runtime?.view().status
      if (
        record.error ||
        runtimeState === 'completed' ||
        runtimeState === 'failed' ||
        record.nodePhase === 'completed' ||
        record.nodePhase === 'failed'
      )
        void this.stopRecord(record).catch((error) => {
          this.failByRelease(record, error)
        })
    }
  }

  /**
   * Gives a run that ended without an error of its own its release's failure as its error, for {@link StudyService.maintain} when the release it started threw: a run that failed keeps its own error, with its cause, and the release's failure is its cleanupError (Cycle 0046 row 653). The error notes that the release made it, so {@link StudyService.wordFailuresByRemoval} words it again once the study turns out removed (row 700).
   * @param record - The run whose release threw.
   * @param error - What {@link StudyService.stopRecord} threw.
   * @example this.failByRelease(completedRecord, new Error('owned browser close: timed out')) // record.error.message => 'The study operation failed. Cause: owned browser close: timed out'
   */
  private failByRelease(record: StudyRecord, error: unknown): void {
    if (record.error) return
    record.error = studyErrorNamingCause(
      domainError(this.sanitizedFailure(error)),
    )
    record.errorSource = { kind: 'release' }
  }

  /**
   * Names the cause of a run's evidence failure for the run's error, which becomes its terminal reason and the reason its runtime journals as `run.failed`; called by {@link StudyService.maintain} when the run's evidence has failed.
   * A run whose saved study was removed while it ran (its archive left the library by hand or through another window; this window's delete refuses a run that has not stopped) lost its evidence directory with it: the write's raw error names that internal storage path, which {@link StudyService.state} keeps out of the run resource too, so the removal's own sentence is the cause (Cycle 0046 row 667).
   * @param record - The run whose evidence failed.
   * @param failure - The evidence's failure, as {@link Evidence} keeps it.
   * @returns
   * - For a run whose saved study was removed: {@link historyExclusionReason} of its removal
   * - Otherwise: `failure` itself
   * @example
   * this.evidenceFailureCause(record, 'Error: ENOSPC: no space left on device, write') // => 'Error: ENOSPC: no space left on device, write'
   * this.evidenceFailureCause(removedRecord, "Error: ENOENT: no such file or directory, open '…/events.jsonl'")
   * // => "The archive of this run's saved study is no longer in the study library: its files were removed by hand or by another Codebook window."
   */
  private evidenceFailureCause(record: StudyRecord, failure: string): string {
    return isStudyRemovalExclusion(record.historyExcluded)
      ? historyExclusionReason(record.historyExcluded)
      : failure
  }

  /**
   * Ends a run whose whole-run deadline has passed with the deadline's error, so every reader names the same end; called by {@link StudyService.maintain} at each maintenance turn and by {@link StudyService.nextRunState} while a continuation waits, which must not answer past the run's own deadline.
   * It releases nothing itself: the next maintenance turn stops the run it marked. A run that already ended on its own ({@link StudyService.hasRunEnded}) is left as it is, whichever caller asks.
   * The reason it journals as `run.failed` is the run's error message, which names its cause whichever path set an earlier error ({@link studyErrorNamingCause}, Cycle 0046 row 653); the deadline's own message is its cause.
   * @param record - The run whose deadline is compared with the clock.
   * @example this.expireAtDeadline(record) // record.error?.message === 'Study wall deadline expired; history only.' once now() >= record.deadlineAt
   */
  private expireAtDeadline(record: StudyRecord): void {
    if (this.now() < record.deadlineAt) return
    // The learner types a value for the run right now: the box has a limit of its own, and its time is given back once it closes.
    if (record.chromeExtension?.isAsking) return
    // The deadline bounds a run that is still on its way; a result that was observed is not turned into a failure while the run waits for its release.
    if (this.hasRunEnded(record)) return
    // A server whose request was answered or failed reaches the deadline as a normal stop: its request was observed, so no error is added.
    if (this.endNodeServerAtDeadline(record)) return
    if (this.endLldbRunAtDeadline(record)) return
    // A script run bounds itself by the same deadline and ends as a `run-deadline` limit, not as an error.
    if (record.nodeScript?.run) return
    record.error ??= new StudyError(
      'RUNTIME_FAILED',
      'Study wall deadline expired; history only.',
    )
    // The deadline is the service's own terminal cause: a node-server run keeps it apart from `record.error`, which may be a stale release failure, so the history seal names the deadline.
    if (record.nodeServer)
      record.nodeServer.terminalFailure = new StudyError(
        'RUNTIME_FAILED',
        'Study wall deadline expired; history only.',
      )
    record.runtime?.fail(record.error.message)
    this.failUnfinishedNodePhase(record)
  }

  /**
   * Releases a node-server run whose requests were all answered or failed when the whole-run deadline passes, without an error; an earlier request that still waits for its headers is on its way, whatever the last one reads. Called by {@link StudyService.expireAtDeadline}.
   * @param record - The run whose deadline passed.
   * @returns `true` when the run is such a server run (its release was started); `false` otherwise, so the deadline error applies.
   * @example this.endNodeServerAtDeadline(record) // => true for a responded server run
   */
  private endNodeServerAtDeadline(record: StudyRecord): boolean {
    const view = record.nodeServer?.run?.view()
    if (view?.state !== 'responded' && view?.state !== 'request-failed')
      return false
    if (
      view.requests?.some(
        ({ state }) => state === 'prepared' || state === 'written',
      )
    )
      return false
    void this.stopRecord(record).catch((error) => {
      this.failByRelease(record, error)
    })
    return true
  }

  /** Ends a run under a debugger of Codebook's at the deadline by its profile's own rule: a program that exited is released without an error, one still on its way gets the run's own deadline error; `false` for a run of another profile. */
  private endLldbRunAtDeadline(record: StudyRecord): boolean {
    return (
      this.endRustTestAtDeadline(record) ||
      this.endRustBinAtDeadline(record) ||
      this.endSwiftTestAtDeadline(record) ||
      this.endBashScriptAtDeadline(record) ||
      this.endPhpTestAtDeadline(record)
    )
  }

  /**
   * Ends a rust-test run when the whole-run deadline passes: a test that exited by itself (its verdict is set) is released without an error, and a run whose test has not exited gets {@link rustTestRunDeadlineError}, which the next maintenance turn releases; called by {@link StudyService.expireAtDeadline}.
   * A rust-test run has no click, so the shared deadline error ("history only") does not word its end. Accepting the deadline settles the history's end at once (`failed`, `RUST_TEST_FAILED`, `run-deadline`), so an exit that arrives during the release cannot become the journal's end; an exit that arrived before has already ended the run, and the deadline does not apply.
   * @param record - The run whose deadline passed.
   * @returns `true` for a rust-test run; `false` for a run of another profile, so the shared deadline error applies.
   * @example this.endRustTestAtDeadline(record) // => true, with record.error.details.reason === 'run-deadline' while the test is paused
   */
  private endRustTestAtDeadline(record: StudyRecord): boolean {
    const state = record.rustTest
    if (!state) return false
    const view = state.run?.view()
    if (view?.verdict) {
      void this.stopRecord(record).catch((error) => {
        this.failByRelease(record, error)
      })
      return true
    }
    // An earlier error of the run stays its cause; the deadline is the service's own terminal cause, which the history's seal reads.
    record.error ??= rustTestRunDeadlineError()
    state.terminalFailure ??= rustTestRunDeadlineError()
    // Before the run exists nothing was recorded: the seal derives the same failed end from the terminal cause.
    if (view) state.history?.settleEnd(rustTestDeadlineEnd(view))
    return true
  }

  /** Ends a `rust-bin` run when the whole-run deadline passes: exited binaries release cleanly; in-flight runs fail with `run-deadline`. */
  private endRustBinAtDeadline(record: StudyRecord): boolean {
    const view = record.rustBin?.run?.view()
    return this.endConfirmedLldbRunAtDeadline(record, record.rustBin, {
      hasExited: view?.outcome !== undefined,
      deadlineError: rustBinRunDeadlineError,
      settleEnd: () => {
        if (view) record.rustBin?.history?.settleEnd(rustBinDeadlineEnd(view))
      },
    })
  }

  /** Ends a `swift-test` run when the whole-run deadline passes, as a `rust-bin` run. */
  private endSwiftTestAtDeadline(record: StudyRecord): boolean {
    const view = record.swiftTest?.run?.view()
    return this.endConfirmedLldbRunAtDeadline(record, record.swiftTest, {
      hasExited: view?.result !== undefined,
      deadlineError: swiftTestRunDeadlineError,
      settleEnd: () => {
        if (view)
          record.swiftTest?.history?.settleEnd(swiftTestDeadlineEnd(view))
      },
    })
  }

  /** Ends a `bash-script` run when the whole-run deadline passes, as a `rust-bin` run. */
  private endBashScriptAtDeadline(record: StudyRecord): boolean {
    const view = record.bashScript?.run?.view()
    return this.endConfirmedLldbRunAtDeadline(record, record.bashScript, {
      // Also a run the learner stopped in the debugger is over.
      hasExited: view !== undefined && BASH_SCRIPT_ENDED_STATES.has(view.state),
      deadlineError: bashScriptRunDeadlineError,
      settleEnd: () => {
        if (view)
          record.bashScript?.history?.settleEnd(bashScriptDeadlineEnd(view))
      },
    })
  }

  /** Ends a `php-test` run when the whole-run deadline passes, as a `bash-script` run. */
  private endPhpTestAtDeadline(record: StudyRecord): boolean {
    const view = record.phpTest?.run?.view()
    return this.endConfirmedLldbRunAtDeadline(record, record.phpTest, {
      // Also a run the learner stopped in the debugger is over.
      hasExited: view !== undefined && PHP_TEST_ENDED_STATES.has(view.state),
      deadlineError: phpTestRunDeadlineError,
      settleEnd: () => {
        if (view) record.phpTest?.history?.settleEnd(phpTestDeadlineEnd(view))
      },
    })
  }

  /**
   * Releases a run whose program exited, or fails one still on its way, when the whole-run deadline passes; the history's end is settled at once, so a late exit cannot become it.
   * @returns `false` for a run of another profile (no state).
   */
  private endConfirmedLldbRunAtDeadline(
    record: StudyRecord,
    state:
      | RustBinRecordState
      | SwiftTestRecordState
      | BashScriptRecordState
      | PhpTestRecordState
      | undefined,
    profile: {
      hasExited: boolean
      deadlineError: () => StudyError
      settleEnd: () => void
    },
  ): boolean {
    if (!state) return false
    if (profile.hasExited) {
      void this.stopRecord(record).catch((error) => {
        this.failByRelease(record, error)
      })
      return true
    }
    record.error ??= profile.deadlineError()
    state.terminalFailure ??= profile.deadlineError()
    profile.settleEnd()
    return true
  }

  /**
   * Says whether a run ended before its whole-run deadline could apply, so the deadline's error is never added to it; the guard of {@link StudyService.expireAtDeadline} for both of its callers.
   * @param record - The run whose deadline passed.
   * @returns `true` for a run that is stopped or being stopped, and for one whose runtime or test completed (its result was observed and only the release is left); `false` for a run that is still on its way.
   * @example this.hasRunEnded(record) // => true once record.runtime.view().status === 'completed'
   */
  private hasRunEnded(record: StudyRecord): boolean {
    return (
      record.stopped ||
      record.stopping ||
      record.runtime?.view().status === 'completed' ||
      record.chromeExtension?.run?.view().phase === 'completed' ||
      // A test run's result was observed: only its release is left.
      record.nodePhase === 'completed'
    )
  }

  /**
   * Marks the Node test of a run that passed its whole-run deadline as failed, unless the test already completed; the last step of {@link StudyService.expireAtDeadline}.
   * @param record - The run whose deadline passed; a run of another profile has no Node phase and is left as it is.
   * @example this.failUnfinishedNodePhase(record) // record.nodePhase: 'paused' becomes 'failed', 'completed' stays
   */
  private failUnfinishedNodePhase(record: StudyRecord): void {
    if (record.nodePhase && record.nodePhase !== 'completed')
      record.nodePhase = 'failed'
  }

  /**
   * Refuses a step of a run while the reader that shows it is still changing; asked by {@link start} and {@link continue}. A run the reader does not show waits for a pending change of it instead ({@link leaveSavedHistory}).
   * @param profile - The run's profile.
   * @throws What the reader names as pending, for a run it shows ({@link needsReader}).
   * @example this.assertReaderIdleFor(BASH_SCRIPT_PROFILE) // never throws
   */
  private assertReaderIdleFor(profile: StudyRecord['profile']): void {
    if (needsReader(profile))
      this.presentationController?.assertPresentationIdle()
  }

  /**
   * Has the reader leave saved history for the run, before the application, a server, a test process or a history recorder is created; called first by every profile's preparation.
   * Why: the learner who asks the next question is done with the open replay, and beside it the run's frames and values would be drawn into the replay's.
   * Only a browser run is shown by the reader ({@link needsReader}), so only that one is refused when the reader does not follow it even then: it would fail at its first capture. Such a run had no effect: no study is saved for it, and its slot and start key are free. A reader that was refused its layout after it already saved the run keeps that study: the run then ends as any failed preparation.
   * @param record - The run being prepared; its exclusion is set to `refused-at-admission` when it is refused and nothing of it was saved.
   * @throws What the reader's return to the current run throws, or a `PRESENTATION_UNAVAILABLE` {@link StudyError} worded by {@link readerNotFollowingRunRefusal}, both for a run the reader is to show.
   * @example await this.leaveSavedHistory(record) // the saved replay is closed, and the Bash script starts
   */
  private async leaveSavedHistory(record: StudyRecord): Promise<void> {
    const controller = this.presentationController
    if (!controller) return
    const isShownByReader = needsReader(record.profile)
    try {
      await controller.makeWayForRun(isShownByReader)
      if (!isShownByReader) return
      const { state, reader } = controller.presentationState()
      if (state === 'open' && !reader.followingCurrentRun)
        throw new StudyError(
          'PRESENTATION_UNAVAILABLE',
          readerNotFollowingRunRefusal(reader.contentRevision),
        )
    } catch (error) {
      // Without a checkpoint the run had no effect: no study is saved for it, as for a run the library refused. The reader can have saved one before the editor refused the layout.
      if (record.historyReceipt === undefined)
        record.historyExcluded = 'refused-at-admission'
      throw error
    }
  }

  /** Acquires the adapter once; cancellation after an await drains rather than abandons it. @example await this.prepare(record) */
  private async prepare(record: StudyRecord): Promise<void> {
    // A run the service drives through its view has its own preparer; a repository-browser and a node-test run are prepared below.
    if (
      record.profile !== REPOSITORY_BROWSER_PROFILE &&
      record.profile !== NODE_TEST_PROFILE
    )
      return this.prepareOwnedRun(record)
    try {
      // Reserve intent -> immutable article/all citations -> owned adapter -> input; retries never repeat these reads.
      await (record.profile === REPOSITORY_BROWSER_PROFILE
        ? this.prepareBrowserRun(record)
        : this.prepareTestRun(record))
    } catch (error) {
      // A failure before the admission answered is saved as an ordinary preparation failure only where the library has room for it.
      if (record.historyExcluded === 'awaiting-admission')
        record.historyExcluded = await this.exclusionAfterEarlyFailure(record)
      // A stop cancelled this preparation: the run ends as stopped, with no error of its own and no refusal.
      if (record.profile === NODE_TEST_PROFILE && record.stopping) {
        this.endCancelledTestPreparation(record)
        return
      }
      this.failPreparation(record, error)
    }
    // Schedule cleanup after preparation settles to avoid awaiting this promise from itself.
    // A release that fails keeps its own error as cleanupError; the run's error stays the preparation's, with its cause (Cycle 0046 row 653).
    if (record.error)
      queueMicrotask(() => {
        void this.stopRecord(record).catch(() => undefined)
      })
  }

  /** Marks a test run whose preparation a stop cancelled; called by {@link StudyService.prepare}. A stop before the history began gives up the run's slot and keeps its start key (F97). @example this.endCancelledTestPreparation(record) // record.nodePhase === 'failed' */
  private endCancelledTestPreparation(record: StudyRecord): void {
    record.refusedForCapacity = undefined
    // An exclusion that already explains the run (a refusal at the admission) stays (F222).
    if (
      !record.nodeHistoryWriter &&
      (record.historyExcluded === undefined ||
        record.historyExcluded === 'awaiting-admission')
    )
      record.historyExcluded = 'stopped-before-history'
    record.nodePhase = 'failed'
  }

  /**
   * Makes what a preparation threw the run's error; called by {@link StudyService.prepare}, which then stops the run.
   * @param record - The run.
   * @param error - What was thrown.
   * @example this.failPreparation(record, new Error('CDP disconnected')) // record.error names the runtime's own first failure
   */
  private failPreparation(record: StudyRecord, error: unknown): void {
    // A test run refused before its history began recorded nothing: it gives up its slot and its start key (EN1).
    if (record.profile === NODE_TEST_PROFILE && !record.nodeHistoryWriter)
      record.historyExcluded = 'refused-at-preparation'
    // A setup deadline after Codebook's readiness request also says what that request may have changed.
    record.error = this.sanitizedError(
      withSetupDeadlineSideEffects(
        this.preparationError(record, error),
        record.runtime?.view(),
      ),
    )
    record.runtime?.fail(record.error.message)
    if (record.nodePhase) record.nodePhase = 'failed'
  }

  /** Gives the workspace's source and book storage, without which no run is bound to an article; called by the preparations of {@link StudyService.prepare}. @throws `PREREQUISITE_MISSING`. @example const repository = this.repositoryForRun() */
  private repositoryForRun(): RepositoryBookStore {
    if (!this.repository)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'Repository source/book storage is unavailable in this editor.',
      )
    return this.repository
  }

  /** Bounds the reads of a run's preparation: they end with the run's cancellation, and at its setup deadline. Called by the preparations of {@link StudyService.prepare}. @example await prepareRepositoryStudy(configuration, repository, this.preparationBound(record), this.now) */
  private preparationBound(record: StudyRecord) {
    return {
      signal: record.cancellation.signal,
      deadlineAt: Math.min(
        record.deadlineAt,
        record.createdAt + REPOSITORY_SETUP_TIMEOUT_MS,
      ),
    }
  }

  /**
   * Prepares a browser run: admits its study, binds its article, acquires its runtime, reserves its recording and brings the application up to its first input. Called by {@link StudyService.prepare}.
   * A stop during any wait ends it before the next acquisition.
   * @param record - The run.
   * @throws Whatever refused or failed a step.
   * @example await this.prepareBrowserRun(record) // record.prepared === true
   */
  private async prepareBrowserRun(record: BrowserStudyRecord): Promise<void> {
    this.environment.assertWorkspace?.()
    const repository = this.repositoryForRun()
    // The admission precedes every awaited read, so no reader checkpoint captures a run the library will refuse, and the learner keeps what they were reading beside the refusal.
    await this.admitStudy(record)
    await this.leaveSavedHistory(record)
    if (this.stopping || record.stopping) return
    record.definition = await prepareRepositoryStudy(
      record.configuration,
      repository,
      this.preparationBound(record),
      this.now,
    )
    this.environment.assertWorkspace?.()
    await this.assertReadyToStart(record)
    if (this.stopping || record.stopping) return
    const runtime = await this.acquireRuntime(record, record.definition)
    if (this.stopping || record.stopping) return
    // Reserve capture before preparation can receive frames or expose action readiness.
    if (this.recordings)
      await this.startRecording(record, this.recordings, runtime)
    if (this.stopping || record.stopping) return
    await runtime.prepare()
    record.prepared = true
  }

  /**
   * Refuses a start whose prerequisites are not met; called by the preparations of {@link StudyService.prepare} once the declaration is bound to its article.
   * @param record - The run.
   * @throws `PREREQUISITE_MISSING` naming everything that is missing; for a Next start at the root also the packages below it that hold an app.
   * @example await this.assertReadyToStart(record)
   */
  private async assertReadyToStart(
    record: BrowserStudyRecord | TestStudyRecord,
  ): Promise<void> {
    const { ready, missing } = await this.startPrerequisitesOf(record)
    if (ready) return
    const named = isRootNextStart(record.profile, record.configuration)
      ? await pointRootStartToPackages(missing, this.environment.workspace)
      : missing
    throw new StudyError('PREREQUISITE_MISSING', named.join('; '))
  }

  /**
   * Finds the prerequisites a start is judged by: those of the one package, page or adapter it names; called by {@link StudyService.assertReadyToStart}.
   * @param record - The run.
   * @returns The report of the first rule that fits the start.
   * @example (await this.startPrerequisitesOf(record)).ready // => true
   */
  private async startPrerequisitesOf(
    record: BrowserStudyRecord | TestStudyRecord,
  ): Promise<{ ready: boolean; missing: string[] }> {
    const { profile, configuration } = record
    const { workspace } = this.environment
    // A node-test start waits on its own adapter's prerequisites, never on the repository-wide Vitest search: the pre-history check resolves the cited test's own Vitest, or a bun-test start's Bun, which needs no external Node.
    if (
      profile === NODE_TEST_PROFILE &&
      this.environment.nodeTestStartPrerequisites
    )
      return this.environment.nodeTestStartPrerequisites(
        record.nodePrepared?.configuration.adapter ?? 'vitest-node',
      )
    const prerequisites = await this.environment.prerequisites()
    return (
      // A nested Next app is judged by its own package, never by the root's readiness.
      (await selectedNextPackageStartPrerequisites(
        prerequisites,
        profile,
        configuration,
        workspace,
        record.cancellation.signal,
      )) ??
      // A nested Vite app is judged by its own folder the same way.
      (await selectedVitePackageStartPrerequisites(
        prerequisites,
        profile,
        configuration,
        workspace,
      )) ??
      // A root static page that declares an entry is judged by that entry, not by `index.html`.
      (await rootStaticPageEntryStartPrerequisites(
        prerequisites,
        profile,
        configuration,
        workspace,
      )) ??
      // A root app that declares how its dev server starts is judged with the declaration, by its run.
      declaredDevServerStartPrerequisites(
        prerequisites,
        profile,
        configuration,
      ) ??
      // Shared Node/Chrome availability alone cannot authorize an unsupported selected profile.
      repositoryBrowserStartPrerequisites(
        prerequisites,
        profile,
        configuration,
      ) ??
      prerequisites.profiles?.[profile] ??
      prerequisites
    )
  }

  /**
   * Creates the runtime of a browser run and checks that it took the declaration as it was accepted; called by {@link StudyService.prepareBrowserRun}.
   * @param record - The run, which keeps the runtime at once so that a stop releases it.
   * @param definition - The declaration bound to its article.
   * @returns The runtime.
   * @throws `RUNTIME_FAILED` for a runtime of another declaration.
   * @example const runtime = await this.acquireRuntime(record, definition)
   */
  private async acquireRuntime(
    record: StudyRecord,
    definition: ConfiguredDefinition,
  ): Promise<StudyRuntime> {
    const runtime = await this.environment.createRuntime(
      join(this.storageRoot, this.instanceId, record.id),
      definition,
      {
        signal: record.cancellation.signal,
        deadlineAt: record.deadlineAt,
        preparationDeadlineAt: record.createdAt + REPOSITORY_SETUP_TIMEOUT_MS,
        moveDeadline: (milliseconds) => {
          record.deadlineAt += milliseconds
        },
        // A version 3 run names its operations by the service's run id in its log lines and failure fields.
        runId: record.id,
        privateRoots: this.causeRoots,
        outputLog: (line) => this.writeOutputLine(line),
        // Read-only: a request path the run keeps is cut at a secret the learner typed in an earlier run too.
        learnerSecretsOfRuns: () => this.learnerSecretsOfRuns(),
        registerLearnerSecrets: (values) => this.registerLearnerSecrets(values),
        saveExplanationsAgain: () => this.saveExplanationsAgain(record),
        snapshotLearnerSecrets: () => this.snapshotLearnerSecrets(),
        withSecretWritePermit: (snapshot, work) =>
          this.withSecretWritePermit(snapshot, work),
      },
    )
    record.runtime = runtime
    const acquired = runtime.view()
    if (
      acquired.profile !== record.profile ||
      !sameAcceptedDefinition(acquired.definition, definition)
    )
      throw new StudyError(
        'RUNTIME_FAILED',
        'Acquired runtime changed the accepted repository definition.',
      )
    return runtime
  }

  /**
   * Reserves the recording of a browser run; called by {@link StudyService.prepareBrowserRun} before the runtime prepares. A recording that cannot start leaves the run without one, and the run goes on.
   * @param record - The run.
   * @param recordings - The recording store.
   * @param runtime - The run's runtime, whose clock the recording begins at.
   * @example await this.startRecording(record, this.recordings, runtime) // record.recording is the writer
   */
  private async startRecording(
    record: BrowserStudyRecord,
    recordings: RecordingStore,
    runtime: StudyRuntime,
  ): Promise<void> {
    const version = record.definition?.configuration.version
    try {
      record.recording = await recordings.start(
        {
          workspaceKey: recordings.workspaceKey,
          studyId: `${this.instanceId}_${record.id}`,
          instanceId: this.instanceId,
          runId: record.id,
          runtimeId: runtime.id,
          profile: record.profile,
          sourceBuild: this.environment.build,
        },
        runtime.evidence.elapsedMs(),
        // Versions 2 and 3 name a participant for every stop, so their recording is the cross-runtime one.
        version === 1 || version === undefined ? 2 : 3,
      )
    } catch (error) {
      record.recordingFailure = `Recording unavailable before input: ${this.sanitizedCause(error)}`
    }
  }

  /**
   * Prepares a test run: binds its article, checks the test's files, begins its history and runs the test to its first stop. Called by {@link StudyService.prepare}.
   * A stop during any wait ends it before the next acquisition.
   * @param record - The run.
   * @throws Whatever refused or failed a step; every deterministic check refuses before the history exists, so a refused run records nothing and holds no slot (EN1).
   * @example await this.prepareTestRun(record) // record.nodePhase === 'paused'
   */
  private async prepareTestRun(record: TestStudyRecord): Promise<void> {
    await this.leaveSavedHistory(record)
    this.environment.assertWorkspace?.()
    const prepared: NonNullable<StudyRecord['nodePrepared']> =
      await prepareNodeTestStudy(
        record.configuration,
        this.repositoryForRun(),
        this.preparationBound(record),
        this.now,
      )
    record.nodePrepared = prepared
    this.environment.assertWorkspace?.()
    await this.assertReadyToStart(record)
    if (this.stopping || record.stopping) return
    if (!this.environment.createNodeTestRun || !this.nodeHistoryStore)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'The owned Node test adapter or durable history store is unavailable.',
      )
    prepared.execution = await this.environment.checkNodeTestFiles?.(
      prepared.configuration,
      prepared.descriptor.sources,
      {
        ...this.preparationBound(record),
        now: this.now,
        onListingNotReleased: (_failure, retryRelease) =>
          this.keepUnreleasedListing(record, retryRelease),
      },
    )
    if (this.stopping || record.stopping) return
    const writer = await this.beginTestHistory(
      record,
      prepared,
      this.nodeHistoryStore,
    )
    const run = await this.environment.createNodeTestRun(
      prepared.configuration,
      this.testEventListener(record, writer),
      prepared.descriptor.sources,
      prepared.execution,
      // One snapshot of the private roots for this run, as for a server run: its launch hides them in the test's output before the events and the history hold it.
      this.causeRoots,
    )
    record.nodeRun = run
    if (this.stopping || record.stopping) return
    const firstStop = await run.prepare()
    await writer.appendStop(firstStop)
    record.nodeStops!.push(firstStop)
    record.nodePhase = 'paused'
    record.prepared = true
  }

  /**
   * Keeps the release of a root listing that may still run, which the run's stop tries again; called while a test's files are checked ({@link StudyService.prepareTestRun}).
   * Before the history exists the run's events are its only journal: the listing is named there, also when a stop ends the start.
   * @param record - The test run.
   * @param retryRelease - Releases the listing.
   * @example this.keepUnreleasedListing(record, retryRelease) // record.unreleasedListings holds it
   */
  private keepUnreleasedListing(
    record: StudyRecord,
    retryRelease: RetryRunnerListingRelease,
  ): void {
    record.nodeEvents?.push({
      sequence: record.nodeEvents.length + 1,
      type: 'node-test.vitest-listing-not-released',
      detail: { omitted: true },
    })
    ;(record.unreleasedListings ??= []).push(retryRelease)
  }

  /**
   * Begins the durable history of a test run; called by {@link StudyService.prepareTestRun} once every check passed.
   * @param record - The run, which reads as recording from then on.
   * @param prepared - Its bound declaration.
   * @param store - The workspace's test history store.
   * @returns The history's writer.
   * @throws A typed refusal for a full storage, which the learner can remedy, worded as the study library's is (D7, F93); any other failure as it came.
   * @example const writer = await this.beginTestHistory(record, prepared, store)
   */
  private async beginTestHistory(
    record: StudyRecord,
    prepared: NonNullable<StudyRecord['nodePrepared']>,
    store: NodeTestHistoryStore,
  ): Promise<NodeTestHistoryWriter> {
    const { configurationHash, configuration, descriptor } = prepared
    try {
      const writer = await store.start({
        profile: NODE_TEST_PROFILE,
        workspaceKey: store.workspaceKey,
        studyId: `${this.instanceId}_${record.id}`,
        instanceId: this.instanceId,
        runId: record.id,
        createdAt: new Date(record.createdAt).toISOString(),
        configurationHash,
        configuration,
        descriptor,
        sourceBuild: this.environment.build,
      })
      record.nodeHistoryWriter = writer
      record.nodeHistoryStatus = 'recording'
      return writer
    } catch (error) {
      const isFull = error instanceof SavedStudyStorageFullError
      const isForCapacity =
        isFull || thrownMessage(error) === INVALID_SAVED_STUDY_LIMIT_MESSAGE
      if (isForCapacity && !record.stopping) record.refusedForCapacity = true
      if (!isFull) throw error
      throw new StudyError(
        'PREREQUISITE_MISSING',
        fullLibraryMessage('run', error.limit, this.removalAvailability),
      )
    }
  }

  /**
   * Makes the listener a test run reports its events to: its output goes into the history, and what the chat may read into the run's events ({@link createNodeTestJournal}). Called by {@link StudyService.prepareTestRun} once the history began.
   * @param record - The test run.
   * @param writer - Its history's writer.
   * @returns The listener; what it returns settles once the history holds the event, for an event the history keeps.
   * @example this.testEventListener(record, writer)('node-test.closed', {}) // listed in record.nodeEvents
   */
  private testEventListener(
    record: StudyRecord,
    writer: NodeTestHistoryWriter,
  ): (type: string, detail?: unknown) => Promise<void> | undefined {
    const listEvent = createNodeTestJournal(
      (record.nodeEvents ??= []),
      (text) => this.sanitizedCause(text),
    )
    return (type, detail) => {
      const input: Record<string, unknown> =
        typeof detail === 'object' && detail !== null ? { ...detail } : {}
      // A Bun run's withdrawal of its stops goes into the history's journal at once, as a storage-only entry the run's events do not list (/gstack-ship pass 3).
      if (type === 'node-test.stops-unattributed')
        return this.journalNodeStopsUnattributed(record, input)
      const historyWrite =
        type === 'node-test.output'
          ? writer.appendOutput({
              sequence: Number(input.sequence),
              elapsedMs: Number(input.elapsedMs),
              channel: input.channel === 'stderr' ? 'stderr' : 'stdout',
              text: outputTextOf(input),
            })
          : undefined
      listEvent(type, input)
      return historyWrite
    }
  }

  /**
   * Prepares a run the service drives through its view by its own profile's preparer; called by {@link StudyService.prepare} for every run but a repository-browser and a node-test run.
   * @param record - The run being prepared.
   * @returns The profile's preparation.
   * @example await this.prepareOwnedRun(rustRecord) // prepared by prepareRustTest
   */
  private prepareOwnedRun(record: OwnedRunStudyRecord): Promise<void> {
    if (record.profile === NODE_SERVER_PROFILE)
      return this.prepareNodeServer(record)
    if (record.profile === NODE_SCRIPT_PROFILE)
      return this.prepareNodeScript(record)
    if (record.profile === RUST_TEST_PROFILE)
      return this.prepareRustTest(record)
    if (record.profile === RUST_BIN_PROFILE) return this.prepareRustBin(record)
    if (record.profile === SWIFT_TEST_PROFILE)
      return this.prepareSwiftTest(record)
    if (record.profile === BASH_SCRIPT_PROFILE)
      return this.prepareBashScript(record)
    if (record.profile === PHP_TEST_PROFILE) return this.preparePhpTest(record)
    return this.prepareChromeExtension(record)
  }

  /**
   * Names why a run's preparation failed, for {@link StudyService.prepare}'s catch.
   * A runtime that ends itself during preparation (a pause it did not declare, such as a learner's breakpoint on a line the page load runs) closes its own transport, and the preparation then rejects with that closure ("CDP disconnected"). The reason the runtime recorded first is the one an agent can act on, so it becomes the message and the cause.
   * @param record - The run whose preparation rejected.
   * @param error - What the preparation rejected with.
   * Whatever the failure, its message names its cause ({@link studyErrorNamingCause}): the message becomes the run's terminal reason and the reason its runtime journals as `run.failed`, and an error that is no {@link StudyError} would otherwise say only "The study operation failed." there, its own words staying in the cause alone (Cycle 0046 row 645).
   * A runtime that failed itself on an evidence write into the gone directory of a study removed during the preparation (a snapshot's save; `ConfiguredBrowserRun.track` fails the run with the write's raw error) gives a first failure that names the run's evidence directory. The run's error then notes that a write's raw failure made it (`errorSource`), so {@link StudyService.wordFailuresByRemoval} words it again once the removal is known, and a removal already known words it at once: the failed write and the removal's sentence ({@link StudyService.writeFailureError}), not the storage path, as rows 667, 700 and 707 word such an error (Cycle 0046 row 724).
   * @returns
   * - The runtime's own first failure as a `RUNTIME_FAILED` {@link StudyError}, when `error` is no {@link StudyError}.
   * - For that failure naming the run's evidence directory of a study already found removed: the `EVIDENCE_UNAVAILABLE` error of a failed evidence write, with the removal's sentence as its cause.
   * - Otherwise {@link domainError} of `error`, whose message names its cause where it did not.
   * @example
   * this.preparationError(record, new Error('CDP disconnected')).message
   * // => 'Unexpected or additional server stop invalidated the declared operation'
   * this.preparationError(record, new Error('The dedicated Application layout could not be confirmed.')).message
   * // => 'The study operation failed. Cause: The dedicated Application layout could not be confirmed.' (a runtime that recorded no failure)
   * this.preparationError(removedRecord, new Error('Repository run is unavailable')).message
   * // => "Evidence buffering or persistence failed. Cause: The archive of this run's saved study is no longer in the study library: …" (the runtime's first failure "Error: ENOENT: …/snapshot.json.tmp")
   */
  private preparationError(record: StudyRecord, error: unknown): StudyError {
    // A run with a live API quotes the API's masked output tail as data in `details.apiOutputTail` (D33).
    return withApiOutputTail(
      this.namedPreparationError(record, error),
      record.runtime?.apiFailureOutputTail?.(),
    )
  }

  /**
   * Names why a run's preparation failed, without the API's output tail.
   * Called by {@link StudyService.preparationError}, which adds the tail; split out so each method stays within the complexity limit.
   * @param record - The run whose preparation rejected.
   * @param error - What the preparation rejected with.
   * @returns The error {@link StudyService.preparationError} describes.
   * @example this.namedPreparationError(record, new Error('CDP disconnected')).message
   */
  private namedPreparationError(
    record: StudyRecord,
    error: unknown,
  ): StudyError {
    const runtime = record.runtime?.view(),
      runtimeFailure = runtime?.failures[0]
    // A run's timer and event failures (a setup deadline, a Fast Refresh of a sealed module) lead with their refusal code, so the agent reads the code, recovery and anchor.
    const refusal =
      runtimeFailure === undefined
        ? undefined
        : refusalFailureOf(runtimeFailure)
    if (refusal && !(error instanceof StudyError))
      // A sign-in refusal carries the reason and the profile the run used, and the two entry-load failures carry their stop and route fields; every other refusal keeps its words and recovery as before, and a Pages entry redirect its Pages fields.
      return refusal.code === 'SIGN_IN_REQUIRED' ||
        refusal.code === 'SERVER_STOP_NOT_REACHED' ||
        refusal.code === 'ENTRY_LOAD_TIMEOUT'
        ? this.runtimeFailureError(
            runtimeFailure!,
            runtime?.operationFailure,
            this.uri(record.id),
            {
              runId: record.id,
              session: runtime?.session,
              savedSession: runtime?.savedSession,
            },
          )
        : new StudyError(
            refusal.code,
            refusal.message,
            refusal.message,
            refusal.recoveryOverride,
            undefined,
            refusal.pagesDetails ?? refusal.libraryDetails,
          )
    // A saved-session refusal of the run's start gets the fields that decide a retry (DX-5).
    if (error instanceof StudyError)
      return studyErrorNamingCause(
        withRunStartRefusalDetails(error, this.uri(record.id), record.id),
      )
    if (!runtime || !runtimeFailure)
      return studyErrorNamingCause(domainError(error))
    // A failure naming the run's evidence directory is a failed evidence write's raw failure, which a removal of the study words by its own sentence (row 724).
    if (runtimeFailure.includes(runtime.artifactDirectory)) {
      const message = 'Evidence buffering or persistence failed.'
      record.errorSource = { kind: 'write', message, failure: runtimeFailure }
      if (isStudyRemovalExclusion(record.historyExcluded))
        return this.writeFailureError(record, message, runtimeFailure)
    }
    const reason = runtimeFailure.slice(0, MAX_UI_TEXT_CHARS)
    return new StudyError('RUNTIME_FAILED', reason, reason)
  }

  /**
   * Asks the study library whether it can keep this run's study, before a runtime exists or any input can be sent; called first by {@link StudyService.prepareBrowserRun}.
   * Passing clears the record's `awaiting-admission` exclusion; a refusal replaces it with `refused-at-admission`, so the run is never written later.
   * @param record - The configured run that was just reserved.
   * @throws A `PREREQUISITE_MISSING` {@link StudyError} when the limit setting is invalid, the library is full, or the library cannot be read (its message names the read's error, which is also the cause).
   * @example
   * await this.admitStudy(record) // on a full library: record.historyExcluded === 'refused-at-admission'
   */
  private async admitStudy(record: StudyRecord): Promise<void> {
    const recordings = this.recordings
    if (!recordings) return
    // A failure of the read itself reaches prepare()'s catch, which decides the exclusion.
    const refusal = await this.studyRefusal(recordings, record).catch(
      (error: unknown) => {
        // The agent reads the code and message, not the cause, so the unreadable library is named there.
        throw new StudyError(
          'PREREQUISITE_MISSING',
          `The study library could not be read, so no run was started: ${this.sanitizedCause(thrownMessage(error))}. Repair or remove the entry it names in the Learning Library, then start again. Existing learning was kept.`,
          this.sanitizedCause(error),
        )
      },
    )
    record.historyExcluded = refusal ? 'refused-at-admission' : undefined
    record.refusedForCapacity = refusal ? true : undefined
    if (refusal) throw new StudyError('PREREQUISITE_MISSING', refusal)
  }

  /**
   * Decides the history exclusion of a configured run whose preparation failed before its admission answered (no workspace, no repository storage, an admission read that failed); called by {@link StudyService.prepare}'s catch.
   * The library is asked the admission question once more without letting it throw, so a run on a full library is never written later by a reader checkpoint or Retry storage.
   * @param record - The run that failed while `awaiting-admission`.
   * @returns `refused-at-admission` when the library refuses the study, otherwise `undefined` (the run is saved as a failed preparation).
   * @example await this.exclusionAfterEarlyFailure(record) // => 'refused-at-admission' on a full library
   */
  private async exclusionAfterEarlyFailure(
    record: StudyRecord,
  ): Promise<HistoryExclusion | undefined> {
    const recordings = this.recordings
    if (!recordings) return undefined
    const refusal = await this.studyRefusal(recordings, record).catch(
      () => undefined,
    )
    return refusal ? 'refused-at-admission' : undefined
  }

  /**
   * Names why the study library cannot keep a run's study; called by {@link StudyService.admitStudy}.
   * @param recordings - The store whose capacity setting and library are asked.
   * @param record - The configured run that was just reserved.
   * @returns
   * - the setting sentence when the saved-study limit is invalid (the library is not read)
   * - the "library is full" sentence for this limit when the library refuses the study
   * - `undefined` when the library can keep the study
   * @throws The library read's own error.
   * @example
   * await this.studyRefusal(recordings, record) // => 'Study library is full. …' on a full library
   */
  private async studyRefusal(
    recordings: NonNullable<StudyService['recordings']>,
    record: StudyRecord,
  ): Promise<string | undefined> {
    const limit = recordings.capacityStatus().limit
    // An invalid limit is a setting the learner can fix, so it is refused here instead of failing the library read.
    if (limit === undefined) return INVALID_SAVED_STUDY_LIMIT_MESSAGE
    return (await recordings.admitsStudy(`${this.instanceId}_${record.id}`))
      ? undefined
      : fullLibraryMessage('run', limit, this.removalAvailability)
  }

  /**
   * Says whether the run's stop has ended after it sealed the run's recording, whether that stop stopped the run or failed after the seal ({@link stopRecord}); asked by {@link StudyWorkspace.checkpoint} as it takes a checkpoint of the run, which then holds the run's state after the seal.
   * Why: the save of such a checkpoint releases the record of the recording's writer ({@link removeWriterRecordsOfSealedRecordings}). A run whose release failed after the seal is never marked stopped, and nothing retries its stop by itself, so a release that waited for an archive that says `stopped` kept the recording held while the window lived, and Delete in another window was refused (Cycle 0047 row 140). A checkpoint taken before the seal, or while a stop runs, holds no state after the seal.
   * @param record - The run a checkpoint is taken of.
   * @returns `true` once the run's recording is sealed and no stop of the run is running; `false` while a stop runs, and for a run whose recording is not sealed or that has none.
   * @example
   * service.hasStopEndedAfterSeal(record) // => true after `await service.stop(identity)` rejected with 'owned browser close: timed out' once the recording was sealed
   */
  hasStopEndedAfterSeal(record: StudyRecord): boolean {
    return !record.stopping && record.recording?.isSealed === true
  }

  /**
   * Words why a browser run's recording ends before its run completed, for the recording's gap and its seal: the run's own failure as its `run.failed` event names it, or a release that did not complete; called by {@link StudyService.sealRecording}.
   * A run refused during its preparation used to read "Runtime interrupted or cleanup incomplete" in its recording although nothing was interrupted (Cycle 0052 task 7a).
   * @param failure - The run's `run.failed` event, if it has one.
   * @param error - The run's error, whose bare cause reads better than its wrapped message ("The study operation failed. Cause: …").
   * @returns The sentence, its cause cut so that the whole sentence fits {@link RECORDING_REASON_LIMIT_CHARS}.
   * @example
   * this.recordingStopReason(failedEvent, record.error) // => 'The run failed: Selected source app/components/sign-in-form.tsx is not in the client code … Recorded prefix retained.'
   * this.recordingStopReason(undefined, undefined) // => 'Runtime cleanup incomplete; recorded prefix retained.'
   */
  private recordingStopReason(
    failure: RecordedEvent | undefined,
    error: StudyError | undefined,
  ): string {
    if (!failure) return 'Runtime cleanup incomplete; recorded prefix retained.'
    const detail = failure.detail
    const reason =
      error?.causeDetail ??
      (typeof detail === 'object' &&
      detail !== null &&
      'reason' in detail &&
      typeof detail.reason === 'string'
        ? detail.reason
        : undefined)
    // A failure journaled without words still says the run failed rather than that it was interrupted.
    if (reason === undefined) return 'The run failed. Recorded prefix retained.'
    const sentence = (cause: string): string =>
      `The run failed: ${cause}. Recorded prefix retained.`
    // The recording keeps RECORDING_REASON_LIMIT_CHARS of a reason: a long cause is cut, never the sentence's end (Cycle 0052 task 74).
    return sentence(
      cutTextToFit(
        this.sanitizedCause(reason).replace(/\.$/, ''),
        (cause) => sentence(cause).length <= RECORDING_REASON_LIMIT_CHARS,
      ),
    )
  }

  /**
   * Releases everything a run holds, seals what it recorded and marks it stopped; run once however many callers join the stop ({@link StudyService.stopRecord}).
   * @param record - The run, already marked as being stopped and cancelled.
   * @throws The first release that failed, which leaves the run stopping and retryable (D9).
   * @example await this.releaseRun(record) // record.stopped === true
   */
  private async releaseRun(record: StudyRecord): Promise<void> {
    // A held acquisition may need transport shutdown to settle; drain it only after cancellation is delivered.
    // A run that is not prepared yet is stopped at once, so a launch it holds settles.
    const cancelled = record.prepared ? [] : acquiredRunsOf(record)
    const cancelling = cancelled.map((run) => run.stop())
    for (const cancellation of cancelling)
      void cancellation.catch(() => undefined)
    await record.preparation
    // Such a run releases what it started before this stop reports stopped; a failed stop fails this stop.
    for (const cancellation of cancelling) await cancellation
    await Promise.allSettled(
      [...record.explanationKeys.values()].map((value) => value.result),
    )
    await Promise.allSettled([...record.sourceReveals])
    if (record.runtime) {
      try {
        if (!cancelled.includes(record.runtime)) await record.runtime.stop()
      } finally {
        if (record.recording)
          await this.sealRecording(record, record.recording, record.runtime)
      }
    }
    if (record.nodeRun && !cancelled.includes(record.nodeRun))
      await record.nodeRun.stop()
    // Each run the service drives through its view releases what it started (process group, debugger, output terminal, browser and profile folder) in one bounded stop; a failed stop leaves the run stopping and retryable (D9).
    for (const owned of ownedRunStatesOf(record)) {
      if (owned.run && !cancelled.includes(owned.run)) await owned.run.stop()
      owned.subscription?.dispose()
    }
    await this.sealChromeExtensionHistory(record)
    // The history ends with the run: stopped, closed or failed, sealed once however many callers join this stop.
    await this.sealNodeServerHistory(record)
    await this.sealNodeScriptHistory(record)
    await this.sealRustTestHistory(record)
    await this.sealRustBinHistory(record)
    await this.sealSwiftTestHistory(record)
    await this.sealBashScriptHistory(record)
    await this.sealPhpTestHistory(record)
    await this.endTestRun(record)
    // What the evidence failed with by the end is the run's; a later write's failure is not (row 699).
    record.evidenceFailureAtStop = record.runtime?.evidence.failure
    record.stopped = true
    this.notifyOperationsReviewChange()
    record.cleanupError = undefined
    record.releaseError = undefined
  }

  /**
   * Seals the recording of a browser run and reads it back; called by {@link StudyService.releaseRun} once the runtime was stopped, also when that stop failed. A recording that cannot be sealed is no failure of the stop: the run keeps the reason, which `codebook_stop` answers.
   * @param record - The run.
   * @param recording - Its recording.
   * @param runtime - Its runtime, whose events say why the recording ends early.
   * @example await this.sealRecording(record, recording, runtime) // record.recordingSeal?.status === 'complete'
   */
  private async sealRecording(
    record: StudyRecord,
    recording: RecordingWriter,
    runtime: StudyRuntime,
  ): Promise<void> {
    const { events, resourcesReleased } = runtime.view()
    const failure = events.find((event) => event.type === 'run.failed')
    if (failure || !resourcesReleased)
      recording.stopFrames(
        failure?.elapsedMs ?? runtime.evidence.elapsedMs(),
        this.recordingStopReason(failure, record.error),
      )
    try {
      const seal = await recording.finish(
        record.recordingEndMs ?? runtime.evidence.elapsedMs(),
      )
      await this.recordings?.read(recording.header.studyId)
      record.recordingSeal = seal
    } catch (error) {
      // One sanitized value for both: the recording's reason and the seal failure `codebook_stop` answers (F48).
      const failureText = this.sanitizedCause(error)
      record.recordingSealFailure = failureText
      record.recordingFailure = failureText
      this.diagnose('HISTORY_SEAL_FAILED', record, error, failureText)
    }
  }

  /**
   * Ends what a test run holds beside its process: the listings its check left, its continuation under way and its history; called by {@link StudyService.releaseRun} for every run and does nothing for another profile's.
   * @param record - The run.
   * @throws When a listing still runs.
   * @example await this.endTestRun(record) // record.nodeHistoryStatus === 'complete'
   */
  private async endTestRun(record: StudyRecord): Promise<void> {
    // A root listing that was not released is the run's to release: one still running fails this stop, so the run stays unstopped, the next start answers BUSY, and the next stop tries again.
    if (record.unreleasedListings)
      await releaseRunnerListings(record.unreleasedListings)
    // The continuation in flight settles first: its stop or result entry is written, or it failed (EN5).
    await record.nodeContinuation
    // A release that failed at an earlier stop is no error of the run once this stop released it (EN4).
    if (record.nodeRun && record.errorSource?.kind === 'release') {
      record.error = undefined
      record.errorSource = undefined
      record.releaseError = undefined
    }
    if (record.nodeHistoryWriter && record.nodeHistoryStatus === 'recording')
      await this.sealNodeHistory(record, record.nodeHistoryWriter)
    // A test run stopped before its history began recorded nothing: it reads ended, so it offers no history and frees its slot (F56).
    if (
      record.profile === NODE_TEST_PROFILE &&
      !record.nodeHistoryWriter &&
      record.historyExcluded === undefined
    )
      record.historyExcluded = 'stopped-before-history'
  }

  /** Tries once more to end the server of an extension run whose first stop could not confirm that its process is gone; nothing to do for every other stopped run. Called by {@link StudyService.stopRecord}. */
  private async endServerLeftBehind(record: StudyRecord): Promise<void> {
    const run = record.chromeExtension?.run
    if (run?.view().cleanup?.serverLeft !== undefined) await run.stop()
  }

  /** Serializes release after acquisitions and accepted explanation writes settle. @example await this.stopRecord(record) */
  private async stopRecord(record: StudyRecord): Promise<void> {
    if (record.stopped) return this.endServerLeftBehind(record)
    record.stopping = true
    record.cancellation.abort()
    const attempt = (record.stopPromise ??= this.releaseRun(record))
    try {
      await attempt
    } catch (error) {
      // The raw failure stays for the wording of a removal found later (row 700).
      record.releaseError = error
      const failure = this.sanitizedFailure(this.releaseFailure(record, error))
      record.cleanupError = domainError(failure)
      record.stopPromise = undefined
      throw failure
    } finally {
      record.stopping = false
    }
  }

  /**
   * Seals a test run's history once its release and its continuation have ended; called by {@link StudyService.endTestRun}.
   * The seal is `complete` from the test's own facts (EN4, {@link StudyService.nodeHistorySealOutcome}): its last continuation completed, every declared stop was captured with every required fact read, and the result verifiably passed. A run that went on without a required fact (Cycle 0052 task 5) seals partial, naming the facts (task 72). A Bun test run whose report refused the cited test seals partial with its stops attributed to no test ({@link StudyService.markUnattributedStops}, F3), and so does one whose stop paused with its test window unread, with that sentence as its reason when the test otherwise passed. Then the run's learning coverage is counted from the stops and the result the writer wrote and the material this window saved (EN2). A seal that throws leaves the journal as an interrupted prefix and the run's `HISTORY_SEAL_FAILED`, with its sanitized cause and one Output › Codebook entry.
   * @param record - The test run.
   * @param writer - Its history writer, still recording.
   * @example await this.sealNodeHistory(record, record.nodeHistoryWriter)
   */
  private async sealNodeHistory(
    record: StudyRecord,
    writer: NodeTestHistoryWriter,
  ): Promise<void> {
    const { complete, reason } = this.nodeHistorySealOutcome(record, writer)
    try {
      // The seal of a Bun run whose report refused the cited test attributes its stops to no test, so no saved step can cite one as the cited test's observation (F3).
      this.markUnattributedStops(record, writer)
      record.nodeHistoryHash = await this.finishNodeHistory(
        writer,
        complete ? 'complete' : 'partial',
        reason,
      )
      record.nodeHistoryStatus = complete ? 'complete' : 'partial'
      record.nodeHistoryEntryCount = writer.entryCount
      record.nodeHistoryReason = reason
      const captureMissing = await this.captureMissingOf(writer.header.studyId)
      // The material is read after that wait: a save landing during it finds no count yet to refresh, so this count must include it.
      record.nodeLearning = this.nodeLearningOf(
        writer.learningNeeds(),
        this.countedNodeLearningMaterial(record, writer),
        captureMissing,
      )
    } catch (error) {
      writer.abandon()
      record.nodeHistoryFailure = this.sanitizedCause(error)
      record.nodeHistoryStatus = 'failed'
      this.diagnose(
        'HISTORY_SEAL_FAILED',
        record,
        error,
        record.nodeHistoryFailure,
      )
    }
  }

  /**
   * Decides how a test run's history is sealed, from the test's own facts (EN4); called by {@link StudyService.sealNodeHistory} before it seals.
   * `complete` needs the last continuation completed, every declared stop captured (none that the run went on without) with every required fact read, the result verifiably passed and, for a Bun run, its stops attributed to the cited test: a Bun run keeps an unread test window's withdrawal after a report that confirmed the cited test passed (F3), and the writer refuses a complete seal that attributes the stops to no test.
   * @param record - The test run.
   * @param writer - Its history writer, still recording.
   * @returns
   * - `{ complete: true }` for a history that holds every observation the question asked for
   * - `{ complete: false, reason }` otherwise, sanitized: the declared stops the run went on without and the required facts the debugger could not read (task 72; {@link describeTestRunGaps}), however the test ended, with the run's error, failed result or interruption ({@link StudyService.partialHistoryReason}) of one that did not pass; for a passing test without such gaps, the sentence the Bun run attributes its stops to no test with
   * @example this.nodeHistorySealOutcome(record, writer) // => { complete: false, reason: 'The test passed, but the debugger could not read the required fact value:nextTheme at src/theme.ts:1.' }
   */
  private nodeHistorySealOutcome(
    record: StudyRecord,
    writer: NodeTestHistoryWriter,
  ): { complete: boolean; reason?: string } {
    const gaps = this.nodeTestGaps(record)
    // A run that did not pass, or did not get past every declared stop, ends partial for its own cause.
    if (!this.hasPassedEveryStop(record))
      return {
        complete: false,
        reason: reasonAfterGaps(
          gaps && this.sanitizedCause(gaps),
          this.partialHistoryReason(record),
        ),
      }
    if (gaps)
      return {
        complete: false,
        reason: this.sanitizedCause(
          [
            `The test passed, but ${gaps}.`,
            ...stopsLeftOutOf(record).map(({ reason }) => reason),
          ].join(' '),
        ),
      }
    // Stops that a Bun or Node-native run attributed to no test are no evidence for the cited one.
    const stopsRefusal = isReportAttributedNodeTestAdapter(
      writer.header.configuration.adapter,
    )
      ? record.nodeRun?.reportRefusal
      : undefined
    return stopsRefusal === undefined
      ? { complete: true }
      : { complete: false, reason: this.sanitizedCause(stopsRefusal) }
  }

  /**
   * Says whether a test verifiably passed and its run got past every declared stop, captured or named as not reached; asked by {@link StudyService.nodeHistorySealOutcome}.
   * @param record - The test run.
   * @returns `false` also for a run that ended before its configuration was prepared.
   * @example this.hasPassedEveryStop(record) // => false after codebook_stop at the last stop
   */
  private hasPassedEveryStop(record: StudyRecord): boolean {
    const { nodePrepared, nodeResult } = record
    if (record.nodePhase !== 'completed' || !nodePrepared || !nodeResult)
      return false
    if (
      nodeTestResultKind(nodeResult) !== 'passed' ||
      nodeResult.reportFailure !== undefined
    )
      return false
    return (
      (record.nodeStops?.length ?? 0) + stopsLeftOutOf(record).length ===
      declaredInspectionsByStop(nodePrepared.configuration).length
    )
  }

  /**
   * Words the stops a test run went on without and the required facts nobody could read: evidence the question asked for, however the test ended. Asked by {@link StudyService.nodeHistorySealOutcome}.
   * @param record - The test run.
   * @returns The clause of {@link describeTestRunGaps}; `undefined` for a run that got everything.
   * @example this.nodeTestGaps(record) // => 'the run has no pause at src/slug.ts:9'
   */
  private nodeTestGaps(record: StudyRecord): string | undefined {
    return describeTestRunGaps({
      stops: stopsLeftOutOf(record).map(({ stop }) => stop),
      facts: (record.nodeStops ?? []).flatMap((stop) =>
        this.unreadRequiredFacts(record, stop).map(
          (fact) => `${fact} at ${stop.source.path}:${stop.frame.line}`,
        ),
      ),
    })
  }

  /**
   * Seals a test history, and once more after {@link SEAL_RETRY_DELAY_MS} when the first attempt failed with a transient file-system code ({@link TRANSIENT_SEAL_ERROR_CODES}); called by {@link StudyService.sealNodeHistory}.
   * The writer's seal is safe to repeat after a failure, so a passing run does not stay `partial` for an `EMFILE` that passed a moment later (F100, D14). A repeated `codebook_stop` still makes no second attempt.
   * @param writer - The history's writer.
   * @param status - `complete` or `partial`, as {@link NodeTestHistoryWriter.finish} takes it.
   * @param reason - Why a partial history ended.
   * @returns The sealed journal's SHA-256.
   * @throws The second attempt's failure, or the first attempt's when its code is not transient.
   * @example await this.finishNodeHistory(writer, 'complete', undefined)
   */
  private async finishNodeHistory(
    writer: NodeTestHistoryWriter,
    status: HistorySealStatus,
    reason: string | undefined,
  ): Promise<string | undefined> {
    try {
      return await writer.finish(status, reason)
    } catch (error) {
      // Any other code is a failure that waiting does not change.
      if (!TRANSIENT_SEAL_ERROR_CODES.includes(systemErrorCode(error)))
        throw error
      await this.sealRetryDelay(SEAL_RETRY_DELAY_MS)
      return writer.finish(status, reason)
    }
  }

  /**
   * Gives the learning material a test run's coverage counts at its seal: the material this window saved, unless the seal attributed the run's stops to no test and the material cites one, which the store no longer reads either (F3); called by {@link StudyService.sealNodeHistory}, so the run resource and the history resource agree.
   * @param record - The test run.
   * @param writer - Its history writer, just sealed.
   * @returns
   * - The saved material, as the store reads it
   * - `undefined` for a material saved while the run recorded that cites a stop the seal attributes to no test, as for no material
   * @example this.countedNodeLearningMaterial(record, writer) // => undefined for a pause-time step citing a refused Bun run's stop
   */
  private countedNodeLearningMaterial(
    record: StudyRecord,
    writer: NodeTestHistoryWriter,
  ): StudyRecord['nodeLearningMaterial'] {
    const material = record.nodeLearningMaterial
    // The store's citation check refuses the whole material for one such step, so the count does too.
    const citesUnattributedStop =
      writer.stopsUnattributed &&
      material?.content.steps.some((step) => step.reference?.type === 'stop')
    return citesUnattributedStop ? undefined : material
  }

  /**
   * Writes a Bun test run's withdrawal of its stops' attribution into its history's journal as soon as the run saw it (a test window it could not read, a second test Bun entered, or Bun's report that refused the cited test), sanitized as the seal's mark is ({@link StudyService.markUnattributedStops}), so a save or a read before the seal, and a history interrupted before it, refuse every stop of the run (Cycle 0156 /gstack-ship pass 3).
   * Called by the journal callback a test run's runtime gets, for its `node-test.stops-unattributed` event ({@link OwnedNodeTestRun}).
   * @param record - The test run.
   * @param detail - The event's detail: the run's sentence and the time it saw it.
   * @returns The journal write, which settles once the entry is durable; `undefined` for a run without a history, or a detail without a sentence, which journals nothing.
   * @example await this.journalNodeStopsUnattributed(record, { reason: 'Bun had entered 2 tests of src/theme.test.ts when declared stop 2 paused (…)', elapsedMs: 812 })
   */
  private journalNodeStopsUnattributed(
    record: StudyRecord,
    detail: Record<string, unknown>,
  ): Promise<void> | undefined {
    const writer = record.nodeHistoryWriter
    // An empty sentence is no entry the journal accepts, and a refused entry would end its timeline.
    if (!writer || typeof detail.reason !== 'string' || detail.reason === '')
      return undefined
    return writer.appendStopsUnattributed(
      this.sanitizedCause(detail.reason),
      Number(detail.elapsedMs),
    )
  }

  /**
   * Says whether a Bun test run attributes its stops to no test now: its report refused the cited test, or the run withdrew them at run time and no report ended that ({@link NodeTestRuntime.reportRefusal}), the sentence its seal marks the stops with ({@link StudyService.markUnattributedStops}).
   * Read by {@link StudyService.state} for {@link projectNodeTestOutcome}, so a passing test whose stops no test owns never reads demonstrated (Cycle 0156 /gstack-ship pass 3).
   * @param record - The test run.
   * @returns `true` for such a Bun run; `false` for any other, also every Vitest run, whose report's refusals fail the run.
   * @example this.nodeStopsUnattributed(record) // => true for a passing Bun run whose stop paused with its test window unread
   */
  private nodeStopsUnattributed(record: StudyRecord): boolean {
    return (
      isReportAttributedNodeTestAdapter(
        record.nodePrepared?.configuration.adapter,
      ) && record.nodeRun?.reportRefusal !== undefined
    )
  }

  /**
   * Gives the sentence with which a Bun or Node-native test run attributes a stop to no test now, so the stop's own answer says what paused instead of naming the cited test.
   * Called by {@link readNodeStopResource}. The runner's report, once it was read, decides alone ({@link NodeTestRuntime.reportRefusal}); before it, the withdrawal the stop was captured with counts too.
   * @param record - The test run.
   * @param stop - One of its stops.
   * @returns The sentence with private folders hidden; `undefined` while the stop is the cited test's, and for every Vitest run.
   * @example this.nodeStopWithdrawal(record, stop) // => 'Bun had entered 2 tests of test/slug.test.ts when declared stop 1 paused …'
   */
  nodeStopWithdrawal(
    record: StudyRecord,
    stop: NodeTestSourceStop,
  ): string | undefined {
    const withdrawal =
      record.nodeRun?.reportRefusal ??
      (record.nodeResult ? undefined : stop.unattributed)
    return withdrawal !== undefined &&
      isReportAttributedNodeTestAdapter(
        record.nodePrepared?.configuration.adapter,
      )
      ? this.sanitizedCause(withdrawal)
      : undefined
  }

  /**
   * Marks, right before a test run's seal, that none of its stops is the cited test's observation, with the sanitized sentence a Bun or Node-native test run's report refused the cited test with ({@link NodeTestRuntime.reportRefusal}): the seal then attributes the run's stops to no test (F3). Called by {@link StudyService.sealNodeHistory} inside its seal attempt.
   * Why it exists: Bun and `node --test` have no dry-run listing, so a title pattern that matches two tests runs both, and the stops recorded meanwhile name no test; only the report at the run's end tells, and nothing withdrew them before.
   * A Vitest run's history (header 2) gets no mark although its report can refuse the cited test too (Vitest 5 can select two tests with one anchored pattern): an older Codebook reads that history's seal strictly and would no longer open it.
   * @param record - The test run.
   * @param writer - Its history writer, still recording.
   * @returns When the writer holds the mark, or when the run needs none: its report confirmed the cited test, was never read (the run stopped or failed before its result) or the run is a Vitest run.
   * @example this.markUnattributedStops(record, writer) // the seal of a Bun or Node-native run whose two matched tests both ran holds unattributedStops
   */
  private markUnattributedStops(
    record: StudyRecord,
    writer: NodeTestHistoryWriter,
  ): void {
    const refusal = record.nodeRun?.reportRefusal
    if (
      refusal === undefined ||
      !isReportAttributedNodeTestAdapter(writer.header.configuration.adapter)
    )
      return
    writer.markStopsUnattributed(this.sanitizedCause(refusal))
  }

  /**
   * Says why a test run's history ends partial, for its seal and the run resource's `recording.reason`; called by {@link StudyService.sealNodeHistory}.
   * @param record - The test run.
   * @returns The run's error, the result that did not pass, or that the run ended before its result, sanitized ({@link sanitizeCause}).
   * @example this.partialHistoryReason(record) // => 'The test did not pass: Test failed · exit code 1.'
   */
  private partialHistoryReason(record: StudyRecord): string {
    const kind = nodeTestResultKind(record.nodeResult)
    const reason = record.error
      ? record.error
      : kind === 'failed' || kind === 'signal'
        ? `The test did not pass: ${describeNodeTestResult(record.nodeResult)}.`
        : 'Node test was interrupted or did not produce every declared stop and a passing result.'
    return this.sanitizedCause(reason)
  }

  /**
   * Counts a test run's learning coverage from what its sealed journal asks to explain and the material this window saved; called at the seal and by {@link StudyService.explainNodeHistory} after each saved material, so {@link StudyService.state} only reads the result (EN2).
   * @param needs - The stops and the result the journal holds.
   * @param material - The material this window last saved, if any.
   * @returns The cache the run keeps.
   * @example this.nodeLearningOf({ stopSequences: [2] }, undefined).coverage // => 'none'
   */
  private nodeLearningOf(
    needs: NodeLearningNeeds,
    material: StudyRecord['nodeLearningMaterial'],
    captureMissing: NodeLearningCapturePart[] | undefined,
  ): NonNullable<StudyRecord['nodeLearning']> {
    return {
      needs,
      materialRevision: material?.revision ?? 0,
      ...listMissingNodeExplanations(needs, material?.content),
      captureMissing,
    }
  }

  /**
   * Reads the capture gaps of a sealed test history from the store's one summary, the rule Saved studies and Save read too; called by {@link StudyService.sealNodeHistory}, so the run resource exposes them without a store read (F72).
   * @param studyId - The sealed history's study id.
   * @returns The capture parts the journal lacks, or `undefined` when the summary could not be read or did not verify the journal.
   * @example await this.captureMissingOf(studyId) // => [{ kind: 'execution' }] for a history cut before its result
   */
  private async captureMissingOf(
    studyId: StudyId,
  ): Promise<NodeLearningCapturePart[] | undefined> {
    const summary = await this.nodeHistoryStore
      ?.summarize(studyId)
      .catch(() => undefined)
    return summary?.verification === 'verified'
      ? summary.captureMissing
      : undefined
  }

  /**
   * Names why a run's release failed, for its `cleanupError` and for every caller of {@link StudyService.stopRecord} that reports that failure (the stop tool, the error of a run that ended without one at the maintenance turn, an incomplete shutdown); called by {@link StudyService.stopRecord} when the release threw.
   * A run whose saved study was removed while it ran lost its evidence directory with the archive, so the release's final evidence write fails too, and that write's raw error names the internal storage path, which {@link StudyService.evidenceFailureCause} keeps out of the run's error (row 667): the failed write and the removal's own sentence name it instead (Cycle 0046 row 686). A release that threw while the evidence still wrote failed for its own reason, which stays its cause.
   * @param record - The run whose release threw.
   * @param error - What the release threw.
   * @returns
   * - For a run whose saved study was removed and whose evidence failed: an error that names the failed evidence write and the removal ({@link historyExclusionReason})
   * - Otherwise: `error` itself
   * @example
   * this.releaseFailure(removedRecord, new Error("Evidence write failed: Error: ENOENT: no such file or directory, open '…/events.jsonl'")).message
   * // => "Evidence write failed: The archive of this run's saved study is no longer in the study library: its files were removed by hand or by another Codebook window."
   * this.releaseFailure(record, new Error('owned browser close: timed out')).message // => 'owned browser close: timed out'
   */
  private releaseFailure(record: StudyRecord, error: unknown): unknown {
    return isStudyRemovalExclusion(record.historyExcluded) &&
      record.runtime?.evidence.failure
      ? new Error(
          `Evidence write failed: ${historyExclusionReason(record.historyExcluded)}`,
        )
      : error
  }

  /**
   * Admits the next declared action of any profile; the `codebook_action` tool calls it. A browser run answers {@link StudyService.action} at once; a node-server run answers its `http-request` receipt after the learner confirmed a state-changing request (D6).
   * @param input - The action as the tool received it.
   * @returns The action's receipt: `operationId`, `key` and `runUri`; the original receipt for a repeat of the same key and action.
   * @throws What {@link StudyService.action} or {@link StudyService.requestNodeServer} throws.
   * @example await service.performAction({ ...run, key: 'send', action: 'http-request' })
   */
  async performAction(
    input: ActionInput,
  ): Promise<ActionReceipt | ExtensionClickReceipt> {
    this.assertMutable(input.instanceId)
    const record = this.record(input)
    this.assertNoStrayCorrection(record, input)
    if (isChromeExtensionRecord(record))
      return this.clickExtension(record, input)
    if (isNodeServerRecord(record)) return this.requestNodeServer(record, input)
    const actionless = ACTIONLESS_PROFILE_REFUSALS.get(record.profile)
    if (actionless) throw new StudyError('INVALID_CONFIGURATION', actionless)
    return input.action === REPOSITORY_OPERATION_ACTION
      ? this.sendOperation(record, input)
      : this.action(input)
  }

  /**
   * Admits the next declared operation of a version 3 run, first asking the learner for the secret of an ask-learner operation in the editor's password box (DX-3).
   * The answer is passed to the run, which types it into the page and keeps it in memory only; it never reaches a receipt, a resource, the journal or a log.
   * @param record - The run.
   * @param input - The action as the tool received it.
   * @returns The acceptance receipt `{ operationId, key, runUri, operationIndex, accepted }`; the original receipt for a repeat of the same key and action, also while the learner is being asked.
   * @throws `IDEMPOTENCY_CONFLICT` for a key that names another action; `BUSY` with reason `awaiting-confirmation` for another key while the learner is asked; `PREREQUISITE_MISSING` when the editor has no input box; `OPERATIONS_NOT_CONFIRMED` when the learner dismissed the box, left it empty or did not answer within {@link StudyService.confirmationTimeoutMs} (the run stays `ready` and the key is not consumed); what {@link StudyService.action} throws.
   * @example await this.sendOperation(record, { ...run, key: 'op-1', action: 'repository-operation' })
   */
  private async sendOperation(record: StudyRecord, input: ActionInput) {
    const signature = actionSignature(input)
    const replayed = this.replayedAction(record, input.key, signature)
    if (replayed) return replayed
    const asking = record.operationAsk
    if (asking) {
      // A repeat of the key being asked joins that question instead of asking twice.
      if (asking.key === input.key && asking.signature === signature)
        return asking.result
      throw this.busyWhileAsking(record, asking.question)
    }
    // A Review again dialog is open: it has no pending call to join, so every key waits.
    if (this.operationsConfirmationOf(record)?.isAsking)
      throw this.busyWhileAsking(record, 'saved-session-operations')
    const needsConfirmation = this.needsOperationsConfirmation(record)
    const next = this.nextAskLearnerOperation(record)
    if (!needsConfirmation && !next) return this.action(input)
    this.presentationController?.assertPresentationIdle()
    // The refusals that need no learner come first, so the learner is asked only for an operation the run would accept.
    this.assertOperationActionable(record, input)
    // After a decline nothing is asked again without Review again (DES-4, D10 d6).
    if (this.operationsConfirmationOf(record)?.state === 'declined')
      throw this.refuseUnreviewedOperations(record)
    const result = this.askBeforeOperation(record, input, {
      next,
      needsConfirmation,
    })
    record.operationAsk = {
      key: input.key,
      signature,
      question: needsConfirmation ? 'saved-session-operations' : 'secret',
      result,
    }
    try {
      return await result
    } finally {
      if (record.operationAsk?.result === result)
        record.operationAsk = undefined
    }
  }

  /**
   * Asks the learner what an operation needs before it is sent: first the saved-session confirmation (once per run), then the ask-learner secret; called by {@link StudyService.sendOperation}.
   * @param record - The run.
   * @param input - The action as the tool received it.
   * @param asks - Which questions apply: the next ask-learner operation, and whether the confirmation is due.
   * @returns The acceptance receipt of {@link StudyService.action}.
   * @throws `OPERATIONS_NOT_CONFIRMED` for a declined or unanswered question; `PREREQUISITE_MISSING` for an editor that cannot ask; what {@link StudyService.action} throws, which is the stopped-run refusal when the run began to stop during the dialog.
   * @example await this.askBeforeOperation(record, input, { next: undefined, needsConfirmation: true })
   */
  private async askBeforeOperation(
    record: StudyRecord,
    input: ActionInput,
    asks: {
      next: { index: number; title: string } | undefined
      needsConfirmation: boolean
    },
  ) {
    if (asks.needsConfirmation) {
      const outcome = await this.askOperationsConfirmation(record)
      // A stopped run sends nothing: action() refuses it before any input.
      if (outcome === 'stopped') return this.action(input)
      if (outcome !== 'confirmed')
        throw this.unconfirmedOperationsError(record, outcome)
    }
    if (!asks.next) return this.action(input)
    return this.askLearnerSecretFor(record, input, asks.next)
  }

  /**
   * Asks the learner for the secret of an ask-learner operation in the editor's masked input box, then admits the operation with it.
   * @param record - The run.
   * @param input - The action as the tool received it.
   * @param next - The ask-learner operation.
   * @returns The acceptance receipt of {@link StudyService.action}.
   * @throws `PREREQUISITE_MISSING` when the editor has no box or it threw; `OPERATIONS_NOT_CONFIRMED` when the answer is missing or empty.
   * @example await this.askLearnerSecretFor(record, input, { index: 2, title: 'Password' })
   */
  private async askLearnerSecretFor(
    record: StudyRecord,
    input: ActionInput,
    next: { index: number; title: string },
  ) {
    const ask = this.environment.askLearnerSecret
    if (!ask)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'This editor cannot ask the learner for a secret, so Codebook types none into the page here.',
        undefined,
        undefined,
        undefined,
        { sent: 'not-sent', runUri: this.uri(record.id) },
      )
    const secret = await this.promptLearnerSecret(
      record,
      ask,
      next.title,
      (error) => {
        // An abort or timeout is an unanswered ask; any other throw is a fault of the editor's input box.
        throw this.editorQuestionFault(record, next, 'input box', error)
      },
    )
    // An empty answer types nothing into the control, so it counts as no answer.
    if (secret === undefined || secret === '')
      throw new StudyError(
        'OPERATIONS_NOT_CONFIRMED',
        `The learner did not provide the secret for operation ${next.index} (${next.title}), so nothing was sent. The run stays ready.`,
        undefined,
        undefined,
        undefined,
        {
          question: 'secret',
          operationIndex: next.index,
          path: `operations[${next.index - 1}].secret`,
          sent: 'not-sent',
          sideEffects: 'none',
          retry: 'Ask the learner whether to try again; the key was not used.',
          runUri: this.uri(record.id),
          logId: `${record.id}#${next.index}`,
        },
      )
    await this.registerLearnerSecrets([secret])
    return this.action(input, { learnerSecret: secret })
  }

  /**
   * Words the `BUSY` refusal for another key while the learner is asked in the editor.
   * @param record - The run.
   * @param question - Which dialog is open.
   * @returns `BUSY` with reason `awaiting-confirmation` and `details.question`.
   * @example throw this.busyWhileAsking(record, 'secret')
   */
  private busyWhileAsking(
    record: StudyRecord,
    question:
      | 'secret'
      | 'saved-session-operations'
      | 'script-run'
      | 'rust-bin-run'
      | 'swift-test-run'
      | 'bash-script-run'
      | 'php-test-run',
  ): StudyError {
    const subjects = {
      secret: 'a secret',
      'script-run': 'to confirm running a script',
      'rust-bin-run': 'to confirm running a Rust binary',
      'swift-test-run': 'to confirm running a Swift test',
      'bash-script-run': 'to confirm running a Bash script',
      'php-test-run': 'to confirm running a PHP test',
      'saved-session-operations': 'to confirm the operations of this run',
    } as const
    const subject = subjects[question]
    return new StudyError(
      'BUSY',
      `The learner is being asked ${subject}. Do not retry this request; wait, then read the run.`,
      `Read ${this.uri(record.id)} for the run's progress; nothing was sent.`,
      BUSY_AWAITING_CONFIRMATION_RECOVERY,
      undefined,
      {
        reason: 'awaiting-confirmation',
        question,
        sent: 'not-sent',
        runUri: this.uri(record.id),
      },
    )
  }

  /**
   * Reads, once per run, the saved-session confirmation of a version 3 run whose session is decided (X1): `not-needed` without the saved session or with the learner's setting off, else `awaiting-learner`.
   * @param record - The run.
   * @returns The record's confirmation; `undefined` for versions 1 and 2, other profiles, and until the run decided its session.
   * @example this.operationsConfirmationOf(record)?.state // => 'awaiting-learner'
   */
  private operationsConfirmationOf(
    record: StudyRecord,
  ): OperationsConfirmation | undefined {
    if (record.operationsConfirmation) return record.operationsConfirmation
    const session = record.runtime?.view().session
    if (
      record.definition?.configuration?.version !== OPERATIONS_CONFIG_VERSION ||
      !session
    )
      return undefined
    const isOff =
      session === 'saved' &&
      this.environment.savedSessionConfirmationEnabled?.() === false
    // A run that declares no operation sends no input, so there is nothing to confirm.
    const sendsInput =
      declaredOperationsOf(record.definition.configuration).length > 0
    record.operationsConfirmation = {
      state:
        session === 'saved' && !isOff && sendsInput
          ? 'awaiting-learner'
          : 'not-needed',
      ...(isOff ? { setting: 'off' as const } : {}),
      isAsking: false,
      isNoticeShown: false,
    }
    return record.operationsConfirmation
  }

  /**
   * Says whether the next operation must wait for the learner's confirmation: the run is ready for operation 1, nothing was sent, and the confirmation is `awaiting-learner` or `declined`.
   * @param record - The run.
   * @example this.needsOperationsConfirmation(record) // => true before operation 1 of a saved-session run
   */
  private needsOperationsConfirmation(record: StudyRecord): boolean {
    const confirmation = this.operationsConfirmationOf(record)
    const view = record.runtime?.view()
    return (
      (confirmation?.state === 'awaiting-learner' ||
        confirmation?.state === 'declined') &&
      !record.stopping &&
      !record.stopped &&
      !record.error &&
      view?.status === 'ready' &&
      view.nextAction === REPOSITORY_OPERATION_ACTION &&
      (view.operations ?? []).every((entry) => entry.state === 'not-run')
    )
  }

  /**
   * Shows the saved-session operations dialog once and records the learner's answer.
   * The wait ends at the earlier of {@link StudyService.confirmationTimeoutMs}, the run's deadline and the run's cancellation; the editor cannot close a native modal, so a later answer to it is ignored (ENG-6).
   * @param record - The run.
   * @returns `confirmed` for the primary button; `declined` for Cancel or a dismissal; `timed-out` when nobody answered in time; `stopped` when the run began to stop.
   * @throws `PREREQUISITE_MISSING` when the editor cannot show the dialog or it threw.
   * @example await this.askOperationsConfirmation(record) // => 'confirmed'
   */
  private async askOperationsConfirmation(
    record: StudyRecord,
  ): Promise<'confirmed' | 'declined' | 'timed-out' | 'stopped'> {
    const confirmation = this.operationsConfirmationOf(record)!
    const ask = this.environment.confirmSavedSessionOperations
    if (!ask)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'This editor cannot show the dialog that confirms the operations of a run with your saved session, so nothing was sent.',
        undefined,
        undefined,
        undefined,
        {
          question: 'saved-session-operations',
          operationIndex: 1,
          sent: 'not-sent',
          sideEffects: 'none',
          runUri: this.uri(record.id),
        },
      )
    const token = randomUUID()
    confirmation.token = token
    confirmation.isAsking = true
    const timeout = AbortSignal.timeout(
      Math.max(
        0,
        Math.min(this.confirmationTimeoutMs, record.deadlineAt - this.now()),
      ),
    )
    const signal = AbortSignal.any([timeout, record.cancellation.signal])
    try {
      const question = await this.savedSessionOperationsQuestion(record)
      this.writeOutputLine({
        level: 'info',
        text: `Run ${record.id}: saved-session confirmation of ${question.operations.length} operations shown.`,
      })
      const isConfirmed = await ask.call(
        this.environment,
        question,
        signal,
        (confirmed) => this.onLateOperationsAnswer(record, token, confirmed),
      )
      return this.recordOperationsAnswer(record, confirmation, {
        isConfirmed,
        isTimedOut: timeout.aborted,
      })
    } catch (error) {
      if (error instanceof StudyError) throw error
      throw this.editorQuestionFault(
        record,
        undefined,
        'confirmation dialog',
        error,
      )
    } finally {
      confirmation.isAsking = false
      // Every outcome (confirmed, declined, timed out, stopped, failed) can change who waits for a review.
      this.notifyOperationsReviewChange()
    }
  }

  /**
   * Turns the dialog's answer into the confirmation state, the Output line and, for a refusal, the Review again notice.
   * @param record - The run.
   * @param confirmation - The run's confirmation.
   * @param answer - Whether the primary button was chosen in time, and whether the wait ran out.
   * @returns The outcome {@link StudyService.askOperationsConfirmation} returns.
   * @example this.recordOperationsAnswer(record, confirmation, { isConfirmed: false, isTimedOut: true }) // => 'timed-out'
   */
  private recordOperationsAnswer(
    record: StudyRecord,
    confirmation: OperationsConfirmation,
    answer: { isConfirmed: boolean; isTimedOut: boolean },
  ): 'confirmed' | 'declined' | 'timed-out' | 'stopped' {
    if (record.stopping || record.stopped) return 'stopped'
    if (answer.isConfirmed) {
      confirmation.state = 'confirmed'
      this.writeOutputLine({
        level: 'info',
        text: `Run ${record.id}: saved-session confirmation confirmed.`,
      })
      return 'confirmed'
    }
    confirmation.state = 'declined'
    this.writeOutputLine({
      level: 'info',
      text: `Run ${record.id}: saved-session confirmation ${answer.isTimedOut ? 'not answered in time' : 'declined'}.`,
    })
    this.offerOperationsReview(
      record,
      answer.isTimedOut ? 'timed-out' : 'declined',
    )
    return answer.isTimedOut ? 'timed-out' : 'declined'
  }

  /**
   * Builds the question the dialog shows: the repository, the entry page and one line per operation with every secret hidden.
   * The page facts come from one read without input; a failed read only turns choices into "(chosen when sent)".
   * @param record - The run.
   * @example await this.savedSessionOperationsQuestion(record) // => { runId, repository: 'shop', entryPath: '/cart', operations: [...] }
   */
  private async savedSessionOperationsQuestion(
    record: StudyRecord,
  ): Promise<SavedSessionOperationsQuestion> {
    const configuration = record.definition?.configuration
    if (configuration?.version !== OPERATIONS_CONFIG_VERSION)
      throw new StudyError('RUNTIME_FAILED', 'The run declares no operations.')
    const facts = await record.runtime
      ?.readOperationConfirmationFacts?.()
      .catch(() => undefined)
    return {
      runId: record.id,
      repository: basename(this.environment.workspace),
      entryPath: configuration.entryPath ?? '/',
      operations: listSavedSessionOperations(
        declaredOperationsOf(configuration),
        facts,
      ),
    }
  }

  /**
   * Handles an answer that reached Codebook after it stopped waiting: it never approves; a "Run" answer only offers Review again (ENG-6).
   * @param record - The run.
   * @param token - The dialog the answer belongs to.
   * @param confirmed - Whether the learner chose the primary button.
   * @example this.onLateOperationsAnswer(record, token, true)
   */
  private onLateOperationsAnswer(
    record: StudyRecord,
    token: string,
    confirmed: boolean,
  ): void {
    const confirmation = record.operationsConfirmation
    this.writeOutputLine({
      level: 'info',
      text: `Run ${record.id}: saved-session confirmation answer after the wait ignored.`,
    })
    if (
      confirmed &&
      confirmation?.state === 'declined' &&
      !record.stopping &&
      !record.stopped &&
      !(confirmation.isAsking && confirmation.token === token)
    )
      this.offerOperationsReview(record, 'expired-answer')
  }

  /**
   * Shows the "Operations not confirmed" notice once at a time; the learner's Review again starts a new dialog.
   * @param record - The run.
   * @param kind - Why the operations are not confirmed.
   * @example this.offerOperationsReview(record, 'declined')
   */
  private offerOperationsReview(
    record: StudyRecord,
    kind: 'declined' | 'timed-out' | 'expired-answer',
  ): void {
    const confirmation = record.operationsConfirmation
    const notice = this.environment.noticeOperationsConfirmation
    if (!confirmation || !notice || confirmation.isNoticeShown) return
    confirmation.isNoticeShown = true
    void notice
      .call(this.environment, {
        runId: record.id,
        repository: basename(this.environment.workspace),
        kind,
      })
      .then(
        (choice) => {
          if (choice === 'review-again')
            void this.reviewSavedSessionOperations(record.id)
        },
        () => undefined,
      )
      .finally(() => {
        confirmation.isNoticeShown = false
      })
  }

  /**
   * Refuses an operation of a run whose confirmation was declined, offering Review again if its notice is gone; no dialog opens.
   * @param record - The run.
   * @returns `OPERATIONS_NOT_CONFIRMED`, thrown by the caller.
   * @example throw this.refuseUnreviewedOperations(record)
   */
  private refuseUnreviewedOperations(record: StudyRecord): StudyError {
    this.offerOperationsReview(record, 'declined')
    return this.unconfirmedOperationsError(record, 'not-reviewed')
  }

  /**
   * Asks the confirmation again after a decline, a timeout or a late answer; the `codebook.reviewSavedSessionOperations` command and the notice's Review again button call it (DES-4).
   * A new dialog gets a new token, and only its own answer approves.
   * @param runId - The run; without it the run that waits for a review.
   * @returns `confirmed`, `declined`, or `not-waiting` when no run is declined, or a dialog is already open.
   * @example await service.reviewSavedSessionOperations(run.runId) // => 'confirmed'
   */
  async reviewSavedSessionOperations(
    runId?: RunId,
  ): Promise<'confirmed' | 'declined' | 'not-waiting'> {
    const record = this.recordsAwaitingReview().find(
      (entry) => runId === undefined || entry.id === runId,
    )
    const confirmation = record?.operationsConfirmation
    if (
      !record ||
      confirmation?.state !== 'declined' ||
      confirmation.isAsking ||
      record.operationAsk
    )
      return 'not-waiting'
    try {
      const outcome = await this.askOperationsConfirmation(record)
      if (outcome !== 'confirmed') return 'declined'
    } catch {
      // The failure was written to Output; the run stays declined.
      return 'declined'
    }
    // The notice only informs: one the editor cannot show (a closing window) leaves the confirmation as it is.
    void this.environment
      .noticeOperationsConfirmation?.({
        runId: record.id,
        repository: basename(this.environment.workspace),
        kind: 'confirmed',
      })
      .catch(() => undefined)
    return 'confirmed'
  }

  /**
   * Lists the runs whose operations the learner has not confirmed and could review again.
   * @example this.recordsAwaitingReview().map((record) => record.id)
   */
  private recordsAwaitingReview(): StudyRecord[] {
    return [...this.records.values()].filter(
      (record) =>
        record.operationsConfirmation?.state === 'declined' &&
        this.needsOperationsConfirmation(record),
    )
  }

  /** Calls {@link StudyService.operationsReviewChanged}; a callback that throws never breaks the run it observes. */
  private notifyOperationsReviewChange(): void {
    try {
      this.operationsReviewChanged?.()
    } catch {
      // The status item is advisory; the run goes on.
    }
  }

  /**
   * Tells which run waits for the learner to review its operations again; the saved-session status item reads it (DES-4).
   * @returns The run id and repository folder name, or `undefined` when no run waits.
   * @example service.awaitingOperationsReview() // => { runId: 'r1', repository: 'shop' }
   */
  awaitingOperationsReview(): { runId: RunId; repository: string } | undefined {
    const record = this.recordsAwaitingReview()[0]
    return record
      ? {
          runId: record.id,
          repository: basename(this.environment.workspace),
        }
      : undefined
  }

  /**
   * Words the refusal for an operation the learner has not confirmed; nothing was sent, the run stays ready and the key is unused.
   * @param record - The run.
   * @param why - `declined` or `timed-out` for the dialog just closed; `not-reviewed` for a later call before Review again.
   * @returns `OPERATIONS_NOT_CONFIRMED` for `details.question` `saved-session-operations`.
   * @example throw this.unconfirmedOperationsError(record, 'declined')
   */
  private unconfirmedOperationsError(
    record: StudyRecord,
    why: 'declined' | 'timed-out' | 'not-reviewed',
  ): StudyError {
    const reason = {
      declined: 'The learner declined the dialog that lists the operations',
      'timed-out':
        'The learner did not answer the dialog that lists the operations in time',
      'not-reviewed':
        'The learner has not confirmed the operations of this run',
    }[why]
    return new StudyError(
      'OPERATIONS_NOT_CONFIRMED',
      `${reason}, so nothing was sent. The run stays ready; it asks again only after the learner chooses Review again in the editor.`,
      undefined,
      undefined,
      undefined,
      {
        question: 'saved-session-operations',
        confirmation: record.operationsConfirmation?.state ?? 'declined',
        operationIndex: 1,
        path: 'operations',
        sent: 'not-sent',
        sideEffects: 'none',
        retry:
          'Do not resend until the run resource reads confirmation: confirmed (read it at most every 10 s for at most 5 minutes); then send the next operation with the same or a new key.',
        runUri: this.uri(record.id),
        logId: `${record.id}#1`,
      },
    )
  }

  /**
   * Finds the next operation of a version 3 run when it is an ask-learner `text` operation the run is ready to take.
   * @param record - The run.
   * @returns The operation's 1-based index and title; `undefined` for any other run, a run that is not `ready`, or an operation that declares its text.
   * @example this.nextAskLearnerOperation(record) // => { index: 2, title: 'Password' }
   */
  private nextAskLearnerOperation(
    record: StudyRecord,
  ): { index: number; title: string } | undefined {
    const configuration = record.definition?.configuration
    const view = record.runtime?.view()
    if (
      configuration?.version !== OPERATIONS_CONFIG_VERSION ||
      view?.status !== 'ready' ||
      view.nextAction !== REPOSITORY_OPERATION_ACTION
    )
      return undefined
    const index =
      (view.operations ?? []).filter((entry) => entry.state !== 'not-run')
        .length + 1
    const operation = declaredOperationsOf(configuration)[index - 1]
    return operation?.kind === 'text' && operation.secret
      ? { index, title: operation.title }
      : undefined
  }

  /**
   * Refuses an operation the run cannot take now, with the code of the extension's clicks (`RUN_PAUSED`, `NO_MORE_ACTIONS`, `ACTION_IN_PROGRESS`), before the generic not-ready refusal; only for `repository-operation` sent to a version 3 run.
   * @param record - The run.
   * @param input - The action as the tool received it.
   * @throws `RUN_PAUSED` while a stop is paused, `NO_MORE_ACTIONS` once every declared operation was taken, `ACTION_IN_PROGRESS` while an operation is being sent.
   * @example this.assertOperationActionable(record, { ...run, key: 'op-2', action: 'repository-operation' })
   */
  private assertOperationActionable(
    record: StudyRecord,
    input: ActionInput,
  ): void {
    const view = record.runtime?.view()
    if (
      input.action !== REPOSITORY_OPERATION_ACTION ||
      !view?.operations ||
      !record.prepared ||
      record.stopping ||
      record.stopped ||
      record.error ||
      view.status === 'failed' ||
      view.status === 'ready'
    )
      return
    const taken = view.operations.filter((entry) => entry.state !== 'not-run')
    const details = {
      sent: 'not-sent',
      sideEffects: 'none',
      runUri: this.uri(record.id),
    } as const
    if (view.status === 'paused-browser' || view.status === 'paused-server')
      throw new StudyError(
        'RUN_PAUSED',
        "A stop is paused. Continue it with the run resource's continueArguments, then send the next operation with a new key.",
        undefined,
        "Continue the paused stop with the run resource's continueArguments, then send the next operation with a new key. Nothing was sent.",
        undefined,
        { ...details, operationIndex: taken.length },
      )
    if (taken.length >= view.operations.length)
      throw new StudyError(
        'NO_MORE_ACTIONS',
        'Every declared operation was sent. Read the run resource for the result.',
        undefined,
        'Read the run resource for the observed result: every declared operation was sent. Nothing was sent.',
        undefined,
        { ...details, operationIndex: taken.length },
      )
    if (view.status === 'acting' || view.status === 'resuming')
      throw new StudyError(
        'ACTION_IN_PROGRESS',
        `Operation ${taken.length} is being sent. Read the run resource until it is ready, then send the next operation with a new key.`,
        undefined,
        'Wait for the operation in progress by reading the run resource, then send the next operation with a new key. Nothing was sent.',
        undefined,
        { ...details, operationIndex: taken.length },
      )
  }

  /**
   * Sends the next declared request of a node-server run once: replays the receipt of a repeated key, refuses what the run's state refuses, asks the learner to confirm a POST, PUT, PATCH or DELETE (D6), then hands the key to the run.
   * The refusals come in this order: the stored receipt of the same key and action (also after a lost response); `LEARNER_PAUSED`; `REQUEST_ALREADY_SENT` (another key once every declared request was sent); `RUN_NOT_READY`.
   * @param record - The node-server run.
   * @param input - The action as the tool received it.
   * @returns The receipt, once the run accepted the request; the original receipt for a repeat.
   * @throws `IDEMPOTENCY_CONFLICT` for a key that names another action; the refusals above; `BUSY` while another key waits for the learner's confirmation; `REQUEST_NOT_CONFIRMED` when the learner cancelled or did not answer (the state stays `ready` and the key is not consumed); `PREREQUISITE_MISSING` for a state-changing request in an editor that cannot ask; what the run throws.
   * @example await this.requestNodeServer(record, { ...run, key: 'send', action: 'http-request' })
   */
  private async requestNodeServer(
    record: NodeServerStudyRecord,
    input: ActionInput,
  ) {
    const signature = actionSignature(input)
    const replayed = this.replayedAction(record, input.key, signature)
    if (replayed) return replayed
    const pending = record.nodeServer.pendingRequest
    // A repeat of the key being confirmed joins the one confirmation instead of asking the learner twice.
    if (pending?.key === input.key && pending.signature === signature)
      return pending.result
    this.presentationController?.assertPresentationIdle()
    this.assertNodeServerRequestable(record, input.action)
    if (pending)
      throw new StudyError(
        'BUSY',
        'Another request is waiting for the learner to confirm it. Read the run resource; send nothing with a new key.',
      )
    const result = this.sendNodeServerRequest(record, input, signature)
    record.nodeServer.pendingRequest = { key: input.key, signature, result }
    try {
      return await result
    } finally {
      if (record.nodeServer.pendingRequest?.result === result)
        record.nodeServer.pendingRequest = undefined
    }
  }

  /**
   * Refuses a node-server request the run's state does not admit, in the order the contract names them; called before the confirmation and again after the learner answered it, since the run can have changed meanwhile.
   * @param record - The node-server run.
   * @param action - The action the call named.
   * @throws `LEARNER_PAUSED` while a pause Codebook does not own holds the server; `REQUEST_ALREADY_SENT` once every declared request went out; `RUN_NOT_READY` while the run takes no request (not `ready`, or for a later one paused at a stop), is ending or is past its deadline; `BUSY` for an action this profile does not offer.
   * @example this.assertNodeServerRequestable(record, 'http-request')
   */
  private assertNodeServerRequestable(
    record: NodeServerStudyRecord,
    action: string,
  ): void {
    const refusal = nodeServerRequestRefusalOf(record.nodeServer.run?.view(), {
      hasSentKey: record.nodeServer.sentKey !== undefined,
      acceptsInput: Boolean(
        record.prepared &&
        !record.stopping &&
        !record.stopped &&
        !record.error &&
        !record.cleanupError &&
        this.now() < record.deadlineAt,
      ),
    })
    if (refusal) throw refusal
    if (action !== NODE_SERVER_ACTION)
      throw new StudyError(
        'BUSY',
        `Expected ${NODE_SERVER_ACTION}, received ${action}.`,
        `Read ${this.uri(record.id)} for current nextActions; nothing was dispatched.`,
      )
  }

  /**
   * Confirms a state-changing request with the learner when it needs one, then hands the key to the run and keeps its receipt; the work of {@link StudyService.requestNodeServer} behind its pending entry.
   * @param record - The node-server run.
   * @param input - The action as the tool received it.
   * @param signature - The action's signature, the key of its stored receipt.
   * @returns The receipt.
   * @throws See {@link StudyService.requestNodeServer}.
   * @example await this.sendNodeServerRequest(record, input, signature)
   */
  private async sendNodeServerRequest(
    record: NodeServerStudyRecord,
    input: ActionInput,
    signature: string,
  ) {
    const next = this.nextNodeServerRequest(record)
    const { run, configuration, number } = next
    const secret = await this.askBeforeNodeServerRequest(record, input, next)
    await run.sendRequest(
      input.key,
      ...(secret === undefined ? [] : [{ secret }]),
    )
    record.nodeServer.sentKey = input.key
    const receipt = {
      operationId: randomUUID(),
      key: input.key,
      runUri: this.uri(record.id),
      // A run with several requests says which one this key sent.
      ...(configuration.additionalRequests ? { requestNumber: number } : {}),
    }
    record.action = { signature, receipt }
    record.actions.set(input.key, record.action)
    return receipt
  }

  /**
   * Finds the run and the number of the declared request its next `http-request` sends.
   * Called by {@link StudyService.sendNodeServerRequest}.
   * @param record - The node-server run.
   * @returns The run, its declaration and the request's number.
   * @throws `RUN_NOT_READY` before the run exists.
   * @example this.nextNodeServerRequest(record).number // => 2 after the first request was sent
   */
  private nextNodeServerRequest(
    record: NodeServerStudyRecord,
  ): NextNodeServerRequest {
    const { run, prepared } = record.nodeServer
    if (!run || !prepared)
      throw new StudyError(
        'RUN_NOT_READY',
        'The server run does not exist yet.',
      )
    return {
      run,
      configuration: prepared.configuration,
      number: run.view().nextRequest?.number ?? 1,
    }
  }

  /**
   * Asks the learner what the next request of a run needs ({@link nodeServerQuestionsOf}): the confirmation of the request, or of the whole list before the first one, then the password of the sign-in.
   * Called by {@link StudyService.sendNodeServerRequest}; the run resource says meanwhile that the editor asks.
   * @param record - The node-server run.
   * @param input - The action as the tool received it.
   * @param next - The run and the request that goes out next.
   * @returns The typed password; `undefined` for a run without sign-in, and for a later request of one with it.
   * @throws The refusals of {@link StudyService.confirmNodeServerRequest} and {@link StudyService.askNodeServerSignInSecret}, and those of a run that changed while the learner read.
   * @example await this.askBeforeNodeServerRequest(record, input, this.nextNodeServerRequest(record)) // => undefined for a GET
   */
  private async askBeforeNodeServerRequest(
    record: NodeServerStudyRecord,
    input: ActionInput,
    next: NextNodeServerRequest,
  ): Promise<string | undefined> {
    const { run, configuration, number } = next
    const state = record.nodeServer
    const questions = nodeServerQuestionsOf(
      configuration,
      number,
      state.hasConfirmedList === true,
    )
    // The view reads awaiting-learner while the editor asks.
    if (questions.password) run.setSignInAwaiting?.(true)
    state.isAsking = questions.confirm || questions.password
    try {
      if (questions.confirm)
        await this.confirmNodeServerList(record, input, configuration)
      if (!questions.password || !configuration.signIn) return undefined
      const secret = await this.askNodeServerSignInSecret(
        record,
        configuration.signIn.path,
      )
      this.assertNodeServerRequestable(record, input.action)
      return secret
    } finally {
      state.isAsking = false
      if (questions.password) run.setSignInAwaiting?.(false)
    }
  }

  /** Asks for the confirmation, checks that the run still takes a request, and remembers that a list of several was confirmed, so its later requests ask no more. */
  private async confirmNodeServerList(
    record: NodeServerStudyRecord,
    input: ActionInput,
    configuration: NodeServerConfiguration,
  ): Promise<void> {
    await this.confirmNodeServerRequest(record, configuration)
    // The run can have stopped, failed or been paused while the learner read the modal.
    this.assertNodeServerRequestable(record, input.action)
    record.nodeServer.hasConfirmedList =
      configuration.additionalRequests !== undefined
  }

  /**
   * Asks the learner, in the editor's native modal, whether to send a state-changing request, or the whole list of a run with several; the chat AI cannot answer it (TD-6, D6).
   * @param record - The node-server run, whose cancellation closes the question and whose id keeps a modal another run left open from answering it.
   * @param configuration - The run's declaration; the modal names each request's method, path and headers, and all of them identify the question.
   * @throws `PREREQUISITE_MISSING` when the editor has no such modal; `REQUEST_NOT_CONFIRMED` when the learner cancelled, dismissed it, or did not answer within {@link StudyService.confirmationTimeoutMs} (the run stays `ready`; asking again needs the same or a new key).
   * @example await this.confirmNodeServerRequest(record, { ...configuration, request: { method: 'POST', path: '/api/items' } })
   */
  private async confirmNodeServerRequest(
    record: StudyRecord,
    configuration: NodeServerConfiguration,
  ): Promise<void> {
    const { request, additionalRequests, env, signIn } = configuration
    const contentType = effectiveContentTypeOf(request)
    const confirm = this.environment.confirmStateChangingRequest
    if (!confirm)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'This editor cannot ask the learner to confirm a state-changing request, so Codebook sends no POST, PUT, PATCH or DELETE here.',
      )
    const signal = AbortSignal.any([
      AbortSignal.timeout(this.confirmationTimeoutMs),
      record.cancellation.signal,
    ])
    const sent = await confirm
      .call(
        this.environment,
        {
          runId: record.id,
          ...request,
          ...(contentType === undefined ? {} : { contentType }),
          ...(additionalRequests
            ? { requests: [request, ...additionalRequests] }
            : {}),
          ...(env === undefined ? {} : { env }),
          ...(signIn === undefined ? {} : { signInPath: signIn.path }),
        },
        signal,
      )
      .catch(() => false)
    if (!sent)
      throw new StudyError(
        'REQUEST_NOT_CONFIRMED',
        `The learner did not confirm ${describeUnconfirmedRequests(configuration)}, so nothing was sent. The run stays ready. The editor asks only while its window is in front: have the learner come back to it before you send again.`,
        undefined,
        undefined,
        undefined,
        signIn === undefined ? undefined : { question: 'request' },
      )
  }

  /**
   * Opens the editor's masked input box for a secret and waits for the answer within the confirmation bound; the work both {@link StudyService.askLearnerSecretFor} and {@link StudyService.askNodeServerSignInSecret} share.
   * @param record - The run, whose cancellation closes the box.
   * @param ask - The environment's input box hook.
   * @param title - What the box is titled after the repository's name.
   * @param onFault - Decides what a throw of the box means when the wait was not aborted: it throws, or returns the answer to use.
   * @param kind - `takesAnyLength` for a secret that no picture can show, so the box asks for no least length; `purpose` for a value of an extension's storage, which the box names.
   * @returns The typed secret, or `undefined` when the box was dismissed, the wait ended, or `onFault` gave none.
   * @example await this.promptLearnerSecret(record, ask, 'Password', () => undefined) // => 'typed secret'
   */
  private async promptLearnerSecret(
    record: StudyRecord,
    ask: NonNullable<StudyEnvironment['askLearnerSecret']>,
    title: string,
    onFault: (error: unknown) => undefined,
    kind: { takesAnyLength?: true; purpose?: { storageKey: string } } = {},
  ): Promise<string | undefined> {
    const signal = AbortSignal.any([
      AbortSignal.timeout(this.confirmationTimeoutMs),
      record.cancellation.signal,
    ])
    return ask
      .call(
        this.environment,
        {
          runId: record.id,
          repository: basename(this.environment.workspace),
          title,
          ...kind,
        },
        signal,
      )
      .catch((error: unknown) => {
        if (signal.aborted) return undefined
        return onFault(error)
      })
  }

  /**
   * Asks the learner for the sign-in password of a node-server run in the editor's masked input box; the chat never sees it.
   * @param record - The node-server run, whose cancellation closes the box.
   * @param signInPath - The sign-in route the box names.
   * @returns The typed password.
   * @throws `PREREQUISITE_MISSING` when the editor has no input box; `REQUEST_NOT_CONFIRMED` with `details.question: "secret"` when the box was dismissed, left empty, failed or not answered within {@link StudyService.confirmationTimeoutMs} (the run stays `ready`).
   * @example await this.askNodeServerSignInSecret(record, '/api/auth/sign-in/email') // => 'the typed password'
   */
  private async askNodeServerSignInSecret(
    record: StudyRecord,
    signInPath: string,
  ): Promise<string> {
    const ask = this.environment.askLearnerSecret
    if (!ask)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'This editor cannot ask the learner for the sign-in password, so Codebook signs in nowhere here.',
      )
    // A fault of the box reads as no answer: nothing is sent either way.
    const secret = await this.promptLearnerSecret(
      record,
      ask,
      `Sign in to ${signInPath}`,
      () => undefined,
      { takesAnyLength: true },
    )
    // An empty answer (an editor that skipped the box's check) is no answer.
    if (!secret)
      throw new StudyError(
        'REQUEST_NOT_CONFIRMED',
        `The learner did not provide the password for the sign-in to ${signInPath}, so nothing was sent. The run stays ready.`,
        undefined,
        undefined,
        undefined,
        { question: 'secret' },
      )
    return secret
  }

  /**
   * Continues a node-server run's current pause with the arguments the run resource gave, after the refusals of the contract: `LEARNER_PAUSED` first, then a run that is ending or past its deadline, `NO_PAUSE`, and `STALE_PAUSE` for another pause; called by {@link StudyService.continue}.
   * @param record - The node-server run.
   * @param input - The continuation arguments.
   * @returns The acknowledgement: `accepted` and the run's URI.
   * @throws The codes above; what the run throws when it reserves the pause.
   * @example await this.continueNodeServer(record, runState.participants.server.continueArguments)
   */
  private async continueNodeServer(
    record: NodeServerStudyRecord,
    input: ContinueInput,
  ) {
    const run = record.nodeServer.run
    const view = run?.view()
    if (
      view?.heldPause ||
      view?.state === 'learner-paused' ||
      view?.state === 'unattributed'
    )
      throw new StudyError(
        'LEARNER_PAUSED',
        'The server is paused by the learner in the native debugger, which Codebook never resumes. Ask the learner to continue it there, then read the run.',
      )
    // A run the environment has not created yet has no pause at all.
    if (!run)
      throw new StudyError(
        'NO_PAUSE',
        'The server run is not started yet, so nothing is paused. Read the run resource until it is ready.',
      )
    // A run that is ending, failed or past its deadline has only historical pauses.
    if (
      record.stopping ||
      record.stopped ||
      record.error ||
      record.cleanupError ||
      this.now() >= record.deadlineAt
    )
      throw new StudyError(
        'STALE_PAUSE',
        'The server run is ending or has ended, so this pause is historical and cannot be resumed.',
      )
    const pause = view?.pause
    if (!pause)
      throw new StudyError(
        'NO_PAUSE',
        'The server is not paused at a declared stop. Read the run resource; continue only a pause it shows.',
      )
    if (
      input.participant !== 'server' ||
      input.sessionId !== pause.sessionId ||
      input.threadId !== pause.threadId ||
      input.generation !== pause.generation
    )
      throw new StudyError(
        'STALE_PAUSE',
        'This is not the current pause of the server. Copy participants.server.continueArguments from the run resource.',
      )
    await run.continue({
      sessionId: input.sessionId,
      threadId: input.threadId,
      generation: input.generation,
    })
    return { accepted: true, runUri: this.uri(record.id) }
  }

  /**
   * Continues a node-server run and, with `answer: "next"`, waits for what the request does next: the next stop, the response, a request failure, a pause of the learner, an unattributed hit, the end of the run or its failure (bounded as the other profiles' wait).
   * @param record - The node-server run.
   * @param input - The continuation arguments.
   * @param startedAtMs - When the call began, for the call's budget.
   * @param signal - The request's cancellation.
   * @returns The acknowledgement; with `answer: "next"` also `next` (the word of {@link nextNodeServerState}, absent at the bound) and the run's `state`.
   * @throws What {@link StudyService.continueNodeServer} throws; nothing is awaited after a refusal.
   * @example await this.continueNodeServerToNextState(record, args, this.now())
   */
  private async continueNodeServerToNextState(
    record: NodeServerStudyRecord,
    input: ContinueInput,
    startedAtMs: number,
    signal?: AbortSignal,
  ) {
    const generationBefore = record.nodeServer.run?.view().pauseGeneration ?? 0
    const receipt = await this.continue(input)
    if (input.answer !== 'next') return receipt
    const next = await this.waitForContinuation(
      () => this.nextNodeServerStep(record, generationBefore),
      startedAtMs,
      signal,
    )
    return this.answerOfContinuation(record, receipt, next, startedAtMs)
  }

  /** Gives the answer of a continuation once the run did something; an ended run is told with its history whole ({@link StudyService.settleEndedHistory}). */
  private async answerOfContinuation<Receipt extends object>(
    record: StudyRecord,
    receipt: Receipt,
    next: string | undefined,
    startedAtMs: number,
  ) {
    // The wait takes what the call has left of its own time.
    await this.settleEndedHistory(
      record,
      startedAtMs + CONTINUE_ANSWER_CALL_BUDGET_MS - this.now(),
    )
    return { ...receipt, ...(next && { next }), state: this.state(record) }
  }

  /**
   * Waits for the state a continuation leads to, within the one bound of every profile's `answer: "next"`: the earlier of the acknowledgement plus {@link ACTIVE_TIMEOUT_MS} and {@link CONTINUE_ANSWER_GRACE_MS}, and the call's start plus {@link CONTINUE_ANSWER_CALL_BUDGET_MS}; called by the node-server and chrome-extension waits.
   * @param step - Reads the run at each turn and names what ended the step, or `undefined` while it is still on its way.
   * @param startedAtMs - When the call began.
   * @param signal - The request's cancellation.
   * @returns The word `step` returned; `undefined` at the bound and for an abandoned request.
   * @example await this.waitForContinuation(() => this.nextChromeExtensionStep(record, before), this.now()) // => 'result'
   */
  private waitForContinuation<Next extends string>(
    step: () => Next | undefined,
    startedAtMs: number,
    signal?: AbortSignal,
  ) {
    const waitEndsAtMs = Math.min(
      this.now() + ACTIVE_TIMEOUT_MS + CONTINUE_ANSWER_GRACE_MS,
      startedAtMs + CONTINUE_ANSWER_CALL_BUDGET_MS,
    )
    return waitForNextRunState(step, () => this.now() >= waitEndsAtMs, signal)
  }

  /**
   * Reads what a continued node-server run did, at every turn of the wait of {@link StudyService.continueNodeServerToNextState}.
   * @param record - The node-server run.
   * @param generationBefore - The pause generation when the call began.
   * @returns See {@link nextNodeServerState}.
   * @example this.nextNodeServerStep(record, 1) // => 'responded' once the response arrived
   */
  private nextNodeServerStep(
    record: NodeServerStudyRecord,
    generationBefore: number,
  ) {
    // The whole-run deadline is the run's own end: apply it now, so the answer carries it.
    this.expireAtDeadline(record)
    this.adoptNodeServerFailure(record)
    const view = record.nodeServer.run?.view()
    return nextNodeServerState(view, generationBefore, {
      failed: Boolean(record.error || view?.runFailure),
      ended: Boolean(
        record.stopping ||
        record.stopped ||
        record.cleanupError ||
        this.stopping,
      ),
    })
  }

  /**
   * Gives a node-server run's own failure (the server exited, the pause hold expired, the runtime failed) the run's error and releases the run, so every reader names the same end (D1); a request failure is not one, it ends the request and not the server.
   * Called when the run reports a change and at each maintenance turn.
   * @param record - The node-server run.
   * @example this.adoptNodeServerFailure(record) // record.error?.code === 'SERVER_EXITED' once the run reported it
   */
  private adoptNodeServerFailure(record: StudyRecord): void {
    const failure = record.nodeServer?.run?.view().runFailure
    if (!failure || record.error || record.stopped) return
    record.error = this.sanitizedError(failure)
    this.logNodeServerFailure(record, record.error)
    void this.stopRecord(record).catch((error) => {
      this.failByRelease(record, error)
    })
  }

  /**
   * Reacts to a change of a node-server run: a failure of the run ends it; called by the subscription made when the run was created.
   * @param record - The node-server run.
   * @example run.onDidChange(() => this.onNodeServerChange(record))
   */
  private onNodeServerChange(record: StudyRecord): void {
    this.adoptNodeServerFailure(record)
  }

  /**
   * Writes a failure of a node-server run to the Output › Codebook channel once per code and message, for failures the run reported no `node-server.failure` event for (a refused start, a failure of the request or of the run).
   * @param record - The node-server run.
   * @param failure - The failure, already sanitized.
   * @example this.logNodeServerFailure(record, record.error)
   */
  private logNodeServerFailure(
    record: StudyRecord,
    failure: { code: string; message: string },
  ): void {
    // A record has the state of its own profile only.
    const logged = [
      record.nodeServer,
      record.nodeScript,
      record.rustTest,
      record.rustBin,
      record.swiftTest,
      record.bashScript,
      record.phpTest,
    ].find((state) => state !== undefined)?.loggedFailures
    const identity = `${failure.code}\u0000${failure.message}`
    if (!logged || logged.has(identity)) return
    logged.add(identity)
    this.writeOutputLine(
      describeNodeServerFailureLine(record.id, failure.code, failure.message),
    )
  }

  /**
   * Words the refusal for an editor question (the secret's input box or the saved-session confirmation dialog) that threw, instead of reading the fault as a declined ask; called by {@link StudyService.askLearnerSecretFor} and {@link StudyService.askOperationsConfirmation}.
   * The cause is masked and written once to Output › Codebook; the question never returned a typed value, so none can appear.
   * @param record - The run that asked.
   * @param next - The ask-learner operation; `undefined` for the confirmation dialog, which belongs to operation 1.
   * @param surface - Which editor surface failed.
   * @param error - What the asker threw.
   * @returns `PREREQUISITE_MISSING` with the masked cause; the key stays unused.
   * @example this.editorQuestionFault(record, next, 'input box', new Error('box failed')) // => StudyError PREREQUISITE_MISSING
   */
  private editorQuestionFault(
    record: StudyRecord,
    next: { index: number; title: string } | undefined,
    surface: 'input box' | 'confirmation dialog',
    error: unknown,
  ): StudyError {
    const cause = this.maskLearnerSecretsInText(
      error instanceof Error ? error.message : String(error),
    )
    const where = next
      ? `operation ${next.index} (${next.title})`
      : 'the operations of this run'
    const message = `The editor's ${surface} failed for ${where}, so nothing was sent: ${cause}`
    this.writeOutputLine({
      level: 'error',
      text: `Run ${record.id}: ${message}`,
    })
    return new StudyError(
      'PREREQUISITE_MISSING',
      message,
      undefined,
      undefined,
      undefined,
      {
        ...(next ? {} : { question: 'saved-session-operations' }),
        operationIndex: next?.index ?? 1,
        sent: 'not-sent',
        sideEffects: 'none',
        runUri: this.uri(record.id),
      },
    )
  }

  /**
   * Writes one line to the Output › Codebook channel; a sink that throws (the channel after deactivation) never escapes the run that reports.
   * @param line - The plain line.
   * @example this.writeOutputLine({ level: 'info', text: 'Run r1: sent GET /api/healthz to 127.0.0.1:4100 (0 body bytes).' })
   */
  private writeOutputLine(line: NodeServerOutputLine): void {
    try {
      this.outputLog?.({
        ...line,
        text: this.maskLearnerSecretsInText(line.text),
      })
    } catch {
      // The line is also in the run's events; the channel has nowhere to write.
    }
  }

  /**
   * Performs the next declared click of a chrome-extension run for `codebook_action`: a key is bound to its click when the call is admitted, so the same key with the same arguments returns the original receipt or joins the click in flight before any state check, also after the run ended (DXR3); a new key starts the next click.
   * @param record - The chrome-extension run.
   * @param input - The action as the tool received it.
   * @returns The receipt: `operationId`, `key`, `runUri` and the click's `clickIndex`, `outcome`, `inputsApplied`, `clickDispatched`, `inputEffects` and `clickEffect`.
   * @throws `IDEMPOTENCY_CONFLICT` for a key that names other arguments; `BUSY` for an action this profile does not offer; `RUN_NOT_READY` before the run is prepared or once it ends in an error; what {@link ChromeExtensionRuntime.click} throws (`RUN_PAUSED`, `ACTION_IN_PROGRESS`, `NO_MORE_ACTIONS`, `SELECTOR_NOT_FOUND`, `INPUT_PARTIAL`, and the others); the same key replays a stored failure.
   * @example await this.clickExtension(record, { ...run, key: 'click-1', action: 'extension-click' }) // => { operationId, key: 'click-1', runUri, clickIndex: 1, outcome: 'settled', inputsApplied: 0, clickDispatched: true, inputEffects: [], clickEffect: 'confirmed' }
   */
  private async clickExtension(
    record: ChromeExtensionStudyRecord,
    input: ActionInput,
  ) {
    const signature = actionSignature(input)
    const bound = record.chromeExtension.clicks.get(input.key)
    // A repeat of a bound key answers before any state check, so a lost response is recovered without a second click.
    if (bound) {
      if (bound.signature === signature) return bound.result
      throw new StudyError(
        'IDEMPOTENCY_CONFLICT',
        'Action key already names different arguments.',
        `Read ${this.uri(record.id)} for the run's progress.`,
      )
    }
    if (input.action !== EXTENSION_CLICK_ACTION)
      throw new StudyError(
        'BUSY',
        `Expected ${EXTENSION_CLICK_ACTION}, received ${input.action}.`,
        `Read ${this.uri(record.id)} for current nextActions; nothing was clicked.`,
      )
    this.presentationController?.assertPresentationIdle()
    const run = record.chromeExtension.run
    // Only a continuation ends the opening here; waiting for the run would end at the pause's own limit.
    if (!record.prepared && run?.view().phase === 'paused')
      throw new StudyError(
        'RUN_PAUSED',
        'A stop is paused; continue it before the next click.',
      )
    if (
      !run ||
      !record.prepared ||
      record.stopping ||
      record.error ||
      record.cleanupError ||
      (!record.stopped && this.now() >= record.deadlineAt)
    )
      throw new StudyError(
        'RUN_NOT_READY',
        'The extension run is not ready for a click. Read the run resource until its phase is ready.',
        undefined,
        EXTENSION_NOT_READY_RECOVERY,
      )
    const result = this.performExtensionClick(record, run, input.key)
    // The key is bound in the same turn the click starts, so no second call can slip between them.
    record.chromeExtension.clicks.set(input.key, { signature, result })
    return result
  }

  /**
   * Runs one click of a chrome-extension run and shapes its receipt; the work behind {@link StudyService.clickExtension}'s stored result.
   * @param record - The chrome-extension run.
   * @param run - The run that performs the click.
   * @param key - The action's key.
   * @returns The receipt with the click's answer.
   * @throws What {@link ChromeExtensionRuntime.click} throws.
   * @example await this.performExtensionClick(record, run, 'click-1') // => { operationId: 'run:click:1', key: 'click-1', runUri, clickIndex: 1, … }
   */
  private async performExtensionClick(
    record: ChromeExtensionStudyRecord,
    run: ChromeExtensionRuntime,
    key: string,
  ) {
    const answer = await run.click()
    return {
      operationId: `${run.id}:click:${answer.clickIndex}`,
      key,
      runUri: this.uri(record.id),
      clickIndex: answer.clickIndex,
      outcome: answer.outcome,
      inputsApplied: answer.inputsApplied,
      clickDispatched: answer.clickDispatched,
      inputEffects: answer.inputEffects,
      clickEffect: answer.clickEffect,
      ...(answer.valueNotes && { valueNotes: answer.valueNotes }),
    }
  }

  /**
   * Continues one declared pause of a chrome-extension run with the arguments the run resource listed; called by {@link StudyService.continue}.
   * @param record - The chrome-extension run.
   * @param input - The continuation arguments.
   * @returns The acknowledgement: `accepted` and the run's URI.
   * @throws `STALE_PAUSE` for another participant, an ended run or a pause that is no longer open; `NO_PAUSE` when nothing is paused; what the run throws (`LEARNER_PAUSED`, `SOURCE_CHANGED`).
   * @example await this.continueChromeExtension(record, state.chromeExtension.pauses[0].continueArguments)
   */
  private async continueChromeExtension(
    record: ChromeExtensionStudyRecord,
    input: ContinueInput,
  ) {
    const run = record.chromeExtension.run
    if (!run)
      throw new StudyError(
        'NO_PAUSE',
        'The extension run is not started yet, so nothing is paused. Read the run resource until its phase is ready.',
      )
    if (
      record.stopping ||
      record.stopped ||
      record.error ||
      record.cleanupError ||
      this.now() >= record.deadlineAt
    )
      throw new StudyError(
        'STALE_PAUSE',
        'The extension run is ending or has ended, so this pause is historical and cannot be resumed.',
      )
    const declared = run
      .view()
      .pauses.filter((pause) => pause.continueArguments)
    if (declared.length === 0)
      throw new StudyError(
        'NO_PAUSE',
        'The extension is not paused at a declared stop. Read the run resource; continue only a pause it lists.',
      )
    const isListed = declared.some(
      (pause) =>
        input.participant === 'extension' &&
        pause.continueArguments?.sessionId === input.sessionId &&
        pause.continueArguments.threadId === input.threadId &&
        pause.continueArguments.generation === input.generation,
    )
    if (!isListed)
      throw new StudyError(
        'STALE_PAUSE',
        'This is not a current pause of the extension. Copy a continueArguments of chromeExtension.pauses from the run resource.',
      )
    await run.continue({
      participant: 'extension',
      sessionId: input.sessionId,
      threadId: input.threadId,
      generation: input.generation,
    })
    return { accepted: true, runUri: this.uri(record.id) }
  }

  /**
   * Continues a chrome-extension run and, with `answer: "next"`, waits for what it does next: a new declared pause, the observed result, the run's failure or its stop (bounded as the other profiles' wait).
   * @param record - The chrome-extension run.
   * @param input - The continuation arguments.
   * @param startedAtMs - When the call began, for the call's budget.
   * @param signal - The request's cancellation.
   * @returns The acknowledgement; with `answer: "next"` also `next` (`observation`, `ready` once the opening or a click's work has ended and the next click can be sent, `result`, `failure` or `stopped`; absent at the bound) and the run's `state`.
   * @throws What {@link StudyService.continueChromeExtension} throws.
   * @example await this.continueChromeExtensionToNextState(record, args, this.now()) // => { accepted: true, runUri, next: 'result', state }
   */
  private async continueChromeExtensionToNextState(
    record: ChromeExtensionStudyRecord,
    input: ContinueInput,
    startedAtMs: number,
    signal?: AbortSignal,
  ): Promise<ContinueAnswer> {
    const receipt = await this.continue(input)
    if (input.answer !== 'next') return receipt
    const next = await this.waitForContinuation(
      () => this.nextChromeExtensionStep(record, input.generation),
      startedAtMs,
      signal,
    )
    return this.answerOfContinuation(record, receipt, next, startedAtMs)
  }

  /**
   * Reads what a continued chrome-extension run did, at every turn of the wait of {@link StudyService.continueChromeExtensionToNextState}.
   * @param record - The chrome-extension run.
   * @param continued - The generation of the pause that was continued; another one, also one that was open beside it, is the next step.
   * @returns
   * - `'failure'` once the run failed or has an error
   * - `'result'` once the run completed (also while it is already released)
   * - `'stopped'` once a run that did not complete is stopping or stopped
   * - `'observation'` once another declared pause is open and its values are read
   * - `'ready'` once nothing is paused or under way and the next declared click can be sent
   * - `undefined` while the run is still on its way
   * @example this.nextChromeExtensionStep(record, 1) // => 'observation' once generation 2 is paused
   */
  private nextChromeExtensionStep(
    record: ChromeExtensionStudyRecord,
    continued: number,
  ): 'failure' | 'result' | 'stopped' | 'observation' | 'ready' | undefined {
    // The whole-run deadline is the run's own end: apply it now, so the answer carries it.
    this.expireAtDeadline(record)
    this.adoptChromeExtensionEnd(record)
    const view = record.chromeExtension.run?.view()
    if (view?.phase === 'failed' || record.error) return 'failure'
    if (view?.phase === 'completed') return 'result'
    if (this.stopping || record.stopping || record.stopped) return 'stopped'
    const isNewPause = view?.pauses.some(
      (pause) =>
        pause.kind === 'declared' &&
        pause.continueArguments !== undefined &&
        pause.generation !== continued &&
        // A pause is told with its values.
        pause.status !== 'capturing',
    )
    if (isNewPause) return 'observation'
    return record.prepared && view && takesNextClick(view) ? 'ready' : undefined
  }

  /**
   * Gives a chrome-extension run's own end its release: a run that failed gets its failure as the run's error, and a run that completed or failed is released at once, so the one-active-run slot is free and a new start is not refused with `BUSY` (SR30); called when the run reports a change and at each maintenance turn.
   * @param record - Any run; another profile's is left alone.
   * @example this.adoptChromeExtensionEnd(record) // record.error?.code === 'BROWSER_LOST' once the run reported it
   */
  private adoptChromeExtensionEnd(record: StudyRecord): void {
    const view = record.chromeExtension?.run?.view()
    if (!view || record.stopped || record.stopping) return
    if (view.phase !== 'failed' && view.phase !== 'completed') return
    if (view.phase === 'failed' && !record.error)
      record.error = this.sanitizedError(
        view.runFailure ??
          new StudyError('RUNTIME_FAILED', 'The extension run failed.'),
      )
    void this.stopRecord(record).catch((error) => {
      this.failByRelease(record, error)
    })
  }

  /**
   * Gives a tool call that ended in a chrome-extension run's failure its error with the run's state beside it (DXR6); read by the protocol for `codebook_action`.
   * @param error - What the call threw.
   * @param input - The run named by the call.
   * @returns The described error and the run's state for a {@link CHROME_EXTENSION_FAILED_STATE_CODES} error of a chrome-extension run; `undefined` otherwise, which the caller answers as a plain error.
   * @example service.failedExtensionRunState(error, run)?.state.chromeExtension.phase // => 'failed'
   */
  failedExtensionRunState(error: unknown, input: RunInput) {
    if (
      !(error instanceof StudyError) ||
      !CHROME_EXTENSION_FAILED_STATE_CODES.includes(error.code)
    )
      return undefined
    const record = this.records.get(input.runId)
    if (!record || record.profile !== CHROME_EXTENSION_PROFILE) return undefined
    return {
      failure: this.sanitizedError(error).describe(),
      state: this.state(record),
    }
  }

  /**
   * Gives a tool call that failed on a repository-browser run that has already failed its error with the run's partial state beside it (DX-2); read by the protocol for `codebook_action`.
   * Why: an action sent to a run that ended in a failure answers a plain refusal otherwise, and the agent loses where the run stood.
   * The failure is what the call threw (an `IDEMPOTENCY_CONFLICT` stays one), as {@link StudyService.failedExtensionRunState} answers; the run's own failure stays readable as `state.error`.
   * A failed run is released by {@link StudyService.maintain} within {@link MAINTENANCE_INTERVAL_MS} of its failure, so an action usually reaches it while it reads `stopping` or `stopped`: those keep their failure in `state.error` and answer the same way (Cycle 0111: CI's coverage run reached the release first and the answer lost the state).
   * @param error - What the call threw.
   * @param input - The run named by the call.
   * @returns The described thrown error and the run's state when the call names this instance and the run is a repository-browser run that reads `failed`, or reads `stopping` or `stopped` with the failure it ended in as `error`; `undefined` otherwise (a call naming another instance, a run stopped without a failure), which the caller answers as a plain error.
   * @example service.failedBrowserRunState(conflict, run) // => { failure: { code: 'IDEMPOTENCY_CONFLICT', … }, state: { state: 'stopped', error: { code: 'OPERATION_AFTER_NOT_MET', … }, … } }
   */
  failedBrowserRunState(error: unknown, input: RunInput) {
    // A call naming another instance is refused without this instance's run state (STALE_INSTANCE).
    if (!(error instanceof StudyError) || input.instanceId !== this.instanceId)
      return undefined
    const record = this.records.get(input.runId)
    if (!record || record.profile !== REPOSITORY_BROWSER_PROFILE)
      return undefined
    const state = this.state(record)
    // A failed run, and one released after its failure (which keeps it in `error`), answer with the state; a run stopped without a failure does not.
    return state.state === 'failed' || state.error
      ? { failure: this.sanitizedError(error).describe(), state }
      : undefined
  }

  /**
   * Prepares a chrome-extension run asynchronously: the declaration's hash, the profile's prerequisites, then the environment's run and its own preparation; a rejection is the run's error and the run is released.
   * @param record - The chrome-extension run.
   * @example record.preparation = this.prepareChromeExtension(record)
   */
  private async prepareChromeExtension(record: StudyRecord): Promise<void> {
    // Every chrome-extension record is created with its extension state.
    if (!isChromeExtensionRecord(record)) return
    try {
      await this.startChromeExtensionRun(record)
    } catch (error) {
      // A stop cancelled this preparation: the run ends as stopped, with no error of its own.
      if (record.stopping) return
      record.error ??= this.sanitizedError(this.preparationError(record, error))
    }
    // Release after preparation settles, so this promise is never awaited from itself.
    if (record.error)
      queueMicrotask(() => {
        void this.stopRecord(record).catch(() => undefined)
      })
  }

  /**
   * The steps of a chrome-extension preparation, each of which can refuse the run before the next one starts.
   * @param record - The chrome-extension run.
   * @throws `PREREQUISITE_MISSING` for an untrusted workspace, an unready profile or an environment without the run factory; the run's rejection.
   * @example await this.startChromeExtensionRun(record)
   */
  private async startChromeExtensionRun(
    record: ChromeExtensionStudyRecord,
  ): Promise<void> {
    await this.leaveSavedHistory(record)
    this.environment.assertWorkspace?.()
    const state = record.chromeExtension
    const configuration = record.configuration
    // The permissions the chat acknowledged travel inside its declaration; the run matches them exactly against the manifest (ER5).
    state.prepared = {
      configuration,
      configurationHash: sha256(JSON.stringify(configuration)),
      acknowledgedPermissions: configuration.acknowledgedPermissions ?? [],
    }
    // A start waits only on the chrome-extension gaps, not on every profile's checks.
    const prerequisites = this.environment.chromeExtensionStartPrerequisites
      ? await this.environment.chromeExtensionStartPrerequisites()
      : await this.environment
          .prerequisites()
          .then(
            (reported) =>
              reported.profiles?.[CHROME_EXTENSION_PROFILE] ?? reported,
          )
    if (!prerequisites.ready)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        prerequisites.missing.join('; '),
      )
    if (!this.environment.createChromeExtensionRun)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'The owned Chrome extension adapter is unavailable.',
      )
    if (this.stopping || record.stopping) return
    // One snapshot of the private roots for this run, so its journal and its causes agree.
    const runRoots = this.causeRoots
    const run = await this.environment.createChromeExtensionRun({
      runId: record.id,
      configuration,
      acknowledgedPermissions: state.prepared.acknowledgedPermissions,
      record: createChromeExtensionJournal(record.nodeEvents ?? [], {
        sanitize: (text) => this.sanitizedCause(text, runRoots),
      }),
      privateRoots: runRoots,
      beginHistory: (identity) =>
        this.beginChromeExtensionHistory(record, identity),
      historyUnavailable: () => record.chromeExtension?.historyUnavailable,
      askStoredValues: (keys) => this.askExtensionValues(record, keys),
      onWindowAwaited: (isAwaited) => {
        state.awaitsWindow = isAwaited
        if (isAwaited) for (const answer of state.answerStart) answer()
      },
    })
    state.run = run
    state.subscription = run.onDidChange(() => {
      this.adoptChromeExtensionEnd(record)
      // A stop at the opening holds the preparation: the chat gets its answer now, with the pause and its values.
      if (this.standsAtOpeningStop(record))
        for (const answer of state.answerStart) answer()
    })
    if (this.stopping || record.stopping) return
    await run.prepare()
    record.prepared = true
  }

  /**
   * Asks the learner for the values of `seed.secrets`, one masked box each. Each is registered as a secret before the run gets it, so nothing the service says or saves shows it, also after the run.
   * @param record - The run, whose cancellation closes the box.
   * @param keys - The storage keys, in the order of the declaration.
   * @returns The values by key; `undefined` when a box was closed, or not answered in time.
   * @example await this.askExtensionValues(record, ['token']) // => Map { 'token' => … }
   */
  private async askExtensionValues(
    record: ChromeExtensionStudyRecord,
    keys: readonly string[],
  ): Promise<ReadonlyMap<string, string> | undefined> {
    const ask = this.environment.askLearnerSecret
    if (!ask) return undefined
    const state = record.chromeExtension
    state.isAsking = true
    // The start answers now, so that the chat tells the learner of the box.
    for (const answer of state.answerStart) answer()
    try {
      const values = new Map<string, string>()
      for (const storageKey of keys) {
        const askedAtMs = this.now()
        const value = await this.promptLearnerSecret(
          record,
          ask,
          storageKey,
          () => undefined,
          { purpose: { storageKey } },
        )
        // How long the learner looked for the value is no time of the run.
        record.deadlineAt += this.now() - askedAtMs
        if (!value) return undefined
        // An extension often trims a value that was pasted with a space at its end.
        await this.registerLearnerSecrets(withTrimmedForm(value))
        values.set(storageKey, value)
      }
      return values
    } finally {
      state.isAsking = false
    }
  }

  /**
   * Starts the history of a chrome-extension run, within its bound, once its declaration resolved; a failure of any kind leaves the live run running unrecorded and is kept as the cause the run resource shows.
   * @param record - The chrome-extension run.
   * @param identity - What the run's declaration resolved to.
   * @returns The sink the run feeds, or `undefined` when no history started.
   * @example const sink = await this.beginChromeExtensionHistory(record, identity)
   */
  private async beginChromeExtensionHistory(
    record: ChromeExtensionStudyRecord,
    identity: ExtensionHistoryIdentity,
  ): Promise<ChromeExtensionHistoryRecorder | undefined> {
    const begun = await startChromeExtensionHistory({
      repository: this.nodeHistoryRepository,
      workspace: this.environment.workspace,
      instanceId: this.instanceId,
      runId: record.id,
      createdAtMs: record.createdAt,
      identity,
      describeCause: (error) =>
        error instanceof SavedStudyStorageFullError
          ? fullLibraryMessage('run', error.limit, this.removalAvailability)
          : this.sanitizedCause(error),
      startBoundMs: this.chromeExtensionHistoryStartBoundMs,
      // A fault of the history's own writer reaches Output › Codebook, as a failed test-history seal does.
      onFault: (error) =>
        this.diagnose(
          'HISTORY_SINK_FAULT',
          record,
          error,
          this.sanitizedCause(error),
        ),
    })
    if ('recorder' in begun) {
      record.chromeExtension.history = begun.recorder
      return begun.recorder
    }
    record.chromeExtension.historyUnavailable = begun.unavailable
    return undefined
  }

  /**
   * Seals a chrome-extension run's history once the run ended, through the one seal every ending joins: the run completed, was stopped, failed or lost its surface. A history that cannot be sealed is abandoned with its cause and never fails the stop.
   * @param record - The chrome-extension run whose browser and debugger were released.
   * @example await this.sealChromeExtensionHistory(record)
   */
  private async sealChromeExtensionHistory(record: StudyRecord): Promise<void> {
    const history = record.chromeExtension?.history
    if (!history) return
    const view = record.chromeExtension?.run?.view()
    await history.seal(
      {
        failureCode: view?.runFailure?.code,
        observed: view?.observed,
        requests: view?.requests,
        stopsMissed: view?.stopsMissed,
        serverEnded: view?.apiServer?.exit,
        valueNotes: view?.valueNotes,
      },
      this.chromeExtensionHistorySealBoundMs,
    )
    if (history.status === 'failed' && history.failure)
      this.diagnose(
        'HISTORY_SEAL_FAILED',
        record,
        new Error(history.failure),
        history.failure,
      )
  }

  /**
   * Prepares a node-server run asynchronously: workspace trust first, the cited sources pinned from the published book node, the profile's prerequisites, then the environment's run and its own preparation; a rejection is the run's error and the run is released (D5, D12).
   * @param record - The node-server run.
   * @example record.preparation = this.prepareNodeServer(record)
   */
  private async prepareNodeServer(record: StudyRecord): Promise<void> {
    // Every node-server record is created with its server state.
    if (!isNodeServerRecord(record)) return
    await this.prepareNodeRecord(record, () => this.startNodeServerRun(record))
  }

  /**
   * Runs a node-server, node-script or rust-test preparation: a rejection is the run's error unless a stop cancelled the preparation, and a failed run is released once the preparation settled.
   * @param record - The run.
   * @param start - The profile's preparation steps.
   * @example await this.prepareNodeRecord(record, () => this.startNodeServerRun(record))
   */
  private async prepareNodeRecord(
    record: StudyRecord,
    start: () => Promise<void>,
  ): Promise<void> {
    try {
      await start()
    } catch (error) {
      // A stop cancelled this preparation: the run ends as stopped, with no error of its own.
      if (record.stopping) return
      record.error = this.sanitizedError(this.preparationError(record, error))
      this.logNodeServerFailure(record, record.error)
    }
    // Release after preparation settles, so this promise is never awaited from itself.
    if (record.error)
      queueMicrotask(() => {
        void this.stopRecord(record).catch(() => undefined)
      })
  }

  /**
   * The cancellation and the deadline a node run's preparation shares: the run's own signal and the earlier of its deadline and its setup time.
   * @param record - The run.
   * @returns The control the pinning steps take.
   * @example await prepareNodeServerStudy(configuration, books, this.preparationControl(record), this.now)
   */
  private preparationControl(record: StudyRecord) {
    return {
      signal: record.cancellation.signal,
      deadlineAt: Math.min(
        record.deadlineAt,
        record.createdAt + REPOSITORY_SETUP_TIMEOUT_MS,
      ),
    }
  }

  /**
   * The journal a node run writes its events to: sanitized with the run's frozen roots, kept on the record and echoed to Output › Codebook.
   * @param record - The run.
   * @param runRoots - The run's frozen private roots.
   * @returns The journal callback the environment's run factory takes.
   */
  private nodeRunJournal(record: StudyRecord, runRoots: CauseRoots) {
    return createNodeServerJournal(record.nodeEvents ?? [], {
      sanitize: (text) => this.sanitizedCause(text, runRoots),
      onEvent: (type, detail) =>
        this.writeNodeServerEventLine(record, type, detail),
    })
  }

  /**
   * What a node run's history start takes from the service beside the run's own header: how to hide roots and word a failure, the start bound and the two reports of a faulting sink.
   * @param record - The run.
   * @param runRoots - The run's frozen private roots.
   * @returns The shared part of the history start.
   */
  private nodeHistoryStartOptions(
    record: StudyRecord,
    runRoots: CauseRoots,
  ): Pick<
    Parameters<typeof startNodeScriptHistory>[0],
    | 'repository'
    | 'workspace'
    | 'hideRoots'
    | 'roots'
    | 'describeCause'
    | 'startBoundMs'
    | 'onFault'
    | 'onAppendFailed'
  > {
    return {
      repository: this.nodeHistoryRepository,
      workspace: this.environment.workspace,
      hideRoots: createRootHider(runRoots),
      roots: runRoots,
      describeCause: (error: unknown) =>
        error instanceof SavedStudyStorageFullError
          ? fullLibraryMessage('run', error.limit, this.removalAvailability)
          : this.sanitizedCause(error),
      startBoundMs: record.nodeServer
        ? this.nodeServerHistoryStartBoundMs
        : this.oneTimeRunHistoryStartBoundMs,
      // A fault of the history's own sink reaches Output › Codebook, as a failed test-history seal does.
      onFault: (error: unknown): void =>
        this.diagnose(
          'HISTORY_SINK_FAULT',
          record,
          error,
          this.sanitizedCause(error),
        ),
      // The status item says at once that recording stopped, not at the next refresh.
      onAppendFailed: () => this.presentationController?.publishLearningSave(),
    }
  }

  /**
   * The steps of a node-server preparation, each of which can refuse the run before the next one starts.
   * @param record - The node-server run.
   * @throws `PREREQUISITE_MISSING` for an untrusted workspace, missing storage, an unready profile or an environment without the run factory; the pinning's refusals; the run's rejection.
   * @example await this.startNodeServerRun(record)
   */
  private async startNodeServerRun(
    record: NodeServerStudyRecord,
  ): Promise<void> {
    await this.leaveSavedHistory(record)
    this.environment.assertWorkspace?.()
    if (!this.repository)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'Repository source/book storage is unavailable in this editor.',
      )
    const state = record.nodeServer
    state.prepared = await prepareNodeServerStudy(
      record.configuration,
      this.repository,
      this.preparationControl(record),
      this.now,
    )
    this.environment.assertWorkspace?.()
    // A start waits only on what it needs (the editor's own, Node and the machine), not on the other profiles' searches.
    const prerequisites = this.environment.nodeServerStartPrerequisites
      ? await this.environment.nodeServerStartPrerequisites()
      : await this.environment
          .prerequisites()
          .then(
            (reported) => reported.profiles?.[NODE_SERVER_PROFILE] ?? reported,
          )
    if (!prerequisites.ready)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        prerequisites.missing.join('; '),
      )
    if (!this.environment.createNodeServerRun)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'The owned Node server adapter is unavailable.',
      )
    if (this.stopping || record.stopping) return
    // One snapshot of the private roots for this run, read once: every path of the run that hides roots (output stage, response sanitizer, live journal, history) uses it, so they agree and no text pays a realpath read. A folder added mid-run is hidden from the next run on.
    const runRoots = this.causeRoots
    await this.beginNodeServerHistory(record, runRoots)
    // The history may have been started while a stop arrived: the stop path seals it, and no server launches.
    if (this.stopping || record.stopping) return
    const run = await this.environment.createNodeServerRun(
      state.prepared.configuration,
      this.nodeRunJournal(record, runRoots),
      state.prepared.descriptor.sources,
      record.id,
      state.history?.sink,
      runRoots,
      (values) => this.registerLearnerSecrets(values),
    )
    state.run = run
    state.subscription = run.onDidChange(() => this.onNodeServerChange(record))
    if (this.stopping || record.stopping) return
    await run.prepare()
    record.prepared = true
  }

  /**
   * Starts the history of a node-server run, within its bound, before the server launches; a failure of any kind leaves the live run running and is kept as the cause the status shows and Save answers (D8).
   * @param record - The node-server run, whose configuration was pinned.
   * @param runRoots - The run's frozen private roots, shared with the run itself.
   * @example await this.beginNodeServerHistory(record, this.causeRoots)
   */
  private async beginNodeServerHistory(
    record: NodeServerStudyRecord,
    runRoots: CauseRoots,
  ): Promise<void> {
    const state = record.nodeServer
    if (!state.prepared) return
    const begun = await startNodeServerHistory({
      ...this.nodeHistoryStartOptions(record, runRoots),
      instanceId: this.instanceId,
      runId: record.id,
      createdAtMs: record.createdAt,
      prepared: state.prepared,
    })
    if ('recorder' in begun) state.history = begun.recorder
    else state.historyUnavailable = begun.unavailable
  }

  /**
   * Reads how a node-server run's process ended from its last `node-server.closed` event; called by {@link StudyService.sealNodeServerHistory}.
   * @param record - The node-server run.
   * @returns The exit code and the signal the event carries; each is `undefined` when the event is missing or carries another type.
   * @example this.recordedServerExit(record) // => { exitCode: 0, signal: undefined }
   */
  private recordedServerExit(record: StudyRecord): {
    exitCode: number | undefined
    signal: string | undefined
  } {
    const closed = [...(record.nodeEvents ?? [])]
      .reverse()
      .find((event) => event.type === 'node-server.closed')
    const detail =
      closed?.detail && typeof closed.detail === 'object'
        ? (closed.detail as { exitCode?: unknown; signal?: unknown })
        : undefined
    return {
      exitCode:
        typeof detail?.exitCode === 'number' ? detail.exitCode : undefined,
      signal: typeof detail?.signal === 'string' ? detail.signal : undefined,
    }
  }

  /**
   * Seals a node-server run's history once the run ended, through the one seal every ending joins: the server was stopped (learner, chat, Save or dispose), exited by itself, or failed. A history that cannot be sealed is abandoned with its cause and never fails the stop.
   * @param record - The node-server run whose server was released.
   * @example await this.sealNodeServerHistory(record)
   */
  private async sealNodeServerHistory(record: StudyRecord): Promise<void> {
    const history = record.nodeServer?.history
    if (!history) return
    const view = record.nodeServer?.run?.view()
    await history.seal(
      describeNodeServerEnd({
        // The run's own failure, or the service's own terminal cause (the deadline), names a failure; a clean stop never borrows an earlier release failure from `record.error`.
        failureCode:
          view?.runFailure?.code ?? record.nodeServer?.terminalFailure?.code,
        exit: this.recordedServerExit(record),
        // The end carries the time of the stop on the run's clock, not the last entry's.
        elapsedMs: record.nodeServer?.run?.elapsedSinceLaunchMs() ?? 0,
      }),
      this.nodeServerHistorySealBoundMs,
    )
    // A sealed history whose summary could not be read (failed, or past the seal's bound) leaves a trace in Output › Codebook; the run resource reads it again later.
    if (
      history.status === 'sealed' &&
      !history.sealed?.summary &&
      !this.nodeServerSummaryDiagnosed.has(history)
    ) {
      // Once per history: a retried stop joins the same seal and writes no second entry.
      this.nodeServerSummaryDiagnosed.add(history)
      const cause =
        'The sealed history was kept, but its summary could not be read (the read failed or passed the seal bound); the run resource reads it again.'
      this.diagnose(
        'HISTORY_SUMMARY_UNAVAILABLE',
        record,
        new Error(cause),
        cause,
      )
    }
  }

  /**
   * Writes the Output › Codebook line of a whitelisted node-server event, when it has one: the request, and the response or the failure.
   * @param record - The node-server run.
   * @param type - The event type.
   * @param detail - The whitelisted detail.
   * @example this.writeNodeServerEventLine(record, 'node-server.request', detail)
   */
  private writeNodeServerEventLine(
    record: StudyRecord,
    type: string,
    detail: Record<string, unknown>,
  ): void {
    const line = describeNodeServerOutputLine(record.id, type, detail)
    if (!line) return
    if (type === 'node-server.failure' && typeof detail.code === 'string')
      (record.nodeServer ?? record.nodeScript)?.loggedFailures.add(
        `${detail.code}\u0000${String(detail.cause)}`,
      )
    this.writeOutputLine(line)
  }

  // ---------------------------------------------------------------- node-script

  /**
   * Prepares a node-script run asynchronously: workspace trust first, the cited sources pinned from the published book node, the profile's prerequisites, then the environment's run and its own preparation (source checks, the learner's confirmation, launch); a rejection is the run's error and the run is released.
   * @param record - The node-script run.
   * @example record.preparation = this.prepareNodeScript(record)
   */
  private async prepareNodeScript(record: StudyRecord): Promise<void> {
    // Every node-script record is created with its script state.
    if (!isNodeScriptRecord(record)) return
    await this.prepareNodeRecord(record, async () => {
      try {
        await this.startNodeScriptRun(record)
      } catch (error) {
        // D21: a stop that ended the library build with a tracked-file verdict keeps it as the run's final error instead of reading as a plain stop.
        if (
          (record.stopping || record.stopped) &&
          isTrackedFileBuildFailure(error)
        ) {
          record.error ??= this.sanitizedError(error)
          this.logNodeServerFailure(record, record.error)
          return
        }
        throw error
      }
    })
  }

  /**
   * The steps of a node-script preparation, each of which can refuse the run before the next one starts.
   * @param record - The node-script run.
   * @throws `PREREQUISITE_MISSING` for an untrusted workspace, missing storage, an unready profile or an environment without the run factory; the pinning's refusals; the run's rejection.
   * @example await this.startNodeScriptRun(record)
   */
  private async startNodeScriptRun(
    record: NodeScriptStudyRecord,
  ): Promise<void> {
    await this.leaveSavedHistory(record)
    this.environment.assertWorkspace?.()
    if (!this.repository)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'Repository source/book storage is unavailable in this editor.',
      )
    const state = record.nodeScript
    state.prepared = await prepareNodeScriptStudy(
      record.configuration,
      this.repository,
      this.preparationControl(record),
      this.now,
    )
    this.environment.assertWorkspace?.()
    const prerequisites = this.environment.nodeScriptStartPrerequisites
      ? await this.environment.nodeScriptStartPrerequisites()
      : await this.environment
          .prerequisites()
          .then(
            (reported) => reported.profiles?.[NODE_SCRIPT_PROFILE] ?? reported,
          )
    if (!prerequisites.ready)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        prerequisites.missing.join('; '),
      )
    if (!this.environment.createNodeScriptRun)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'The owned Node script adapter is unavailable.',
      )
    if (this.stopping || record.stopping) return
    const run = await this.createRecordedNodeScriptRun(record, state.prepared)
    if (!run) return
    state.run = run
    state.subscription = run.onDidChange(() => this.adoptNodeScriptEnd(record))
    if (this.stopping || record.stopping) return
    // The run shares the service's absolute deadline: it never outlives the bound the record carries.
    await run.prepare({
      runTimeoutMs: Math.max(0, record.deadlineAt - this.now()),
    })
    record.prepared = true
  }

  /** Creates a `node-script` run with a lazy `onConfirmed` hook so `node-scripts.v1/` is created on disk only after explicit learner consent. */
  private async createRecordedNodeScriptRun(
    record: NodeScriptStudyRecord,
    prepared: NonNullable<NodeScriptRecordState['prepared']>,
  ): Promise<NodeScriptRuntime | undefined> {
    if (
      !this.environment.createNodeScriptRun ||
      this.stopping ||
      record.stopping
    )
      return undefined
    const runRoots = this.causeRoots
    return this.environment.createNodeScriptRun(
      prepared.configuration,
      this.nodeRunJournal(record, runRoots),
      prepared.descriptor.sources,
      record.id,
      undefined,
      runRoots,
      `codebook://node-history/${this.instanceId}_${record.id}`,
      async () => {
        if (this.stopping || record.stopping) return undefined
        await this.beginNodeScriptHistory(record, runRoots)
        if (this.stopping || record.stopping) return undefined
        return record.nodeScript.history?.sink
      },
    )
  }

  /**
   * Starts the history of a node-script run, within its bound, right after learner confirmation and before the script builds/launches; a failure of any kind leaves the live run running and is kept as the cause the status shows and Save answers.
   * @param record - The node-script run, whose configuration was pinned.
   * @param runRoots - The run's frozen private roots, shared with the run itself.
   * @example await this.beginNodeScriptHistory(record, this.causeRoots)
   */
  private async beginNodeScriptHistory(
    record: NodeScriptStudyRecord,
    runRoots: CauseRoots,
  ): Promise<void> {
    const state = record.nodeScript
    if (!state.prepared) return
    const { configuration, descriptor } = state.prepared
    // A run with `library` declares its identity in the header (format 2, or format 3 with `args`); the build's results are journal events.
    const declaredLibrary = configuration.library
    const libraryName = declaredLibrary
      ? await readLibraryPackageName(
          this.environment.workspace,
          declaredLibrary.packageRoot,
        ).catch(() => undefined)
      : undefined
    // Stop or shutdown may arrive while reading the library manifest; skip creating a node-scripts.v1 folder on disk.
    if (this.stopping || record.stopping) return
    const begun = await startNodeScriptHistory({
      ...this.nodeHistoryStartOptions(record, runRoots),
      args: configuration.args,
      run: {
        instanceId: this.instanceId,
        runId: record.id,
        createdAtMs: record.createdAt,
        question: descriptor.nodeTitle,
        packageRoot: configuration.packageRoot,
        entry: configuration.entry,
        loader: configuration.loader ?? 'node',
        declaredStops: [
          configuration.source,
          ...(configuration.additionalStops ?? []),
        ].map((stop) => ({ path: stop.path, line: stop.line })),
        sourceHashes: descriptor.sources.map((source) => ({
          path: source.path,
          hash: source.hash,
        })),
        ...nodeScriptArgCountField(configuration.args),
        ...(configuration.nodeOptions
          ? { nodeOptions: configuration.nodeOptions }
          : {}),
        ...nodeScriptHistoryLibraryField(declaredLibrary, libraryName),
      },
    })
    if ('recorder' in begun) state.history = begun.recorder
    else state.historyUnavailable = begun.unavailable
  }

  /**
   * Seals a node-script run's history once the run ended, through the one seal every ending joins: the script ended by itself, was stopped (learner, chat, Save or dispose), or failed. The run told the history its end already when it had one; a history that cannot be sealed is abandoned with its cause and never fails the stop.
   * @param record - The node-script run whose process group was released.
   * @example await this.sealNodeScriptHistory(record)
   */
  private async sealNodeScriptHistory(record: StudyRecord): Promise<void> {
    await record.nodeScript?.history?.seal(
      undefined,
      this.nodeServerHistorySealBoundMs,
    )
  }

  /**
   * Gives a node-script run's own failure the run's error, and releases a run whose script ended (by itself, a limit or a stop) so its history seals and its resources free; a script's exit is an observed end and never an error.
   * Called when the run reports a change and at each maintenance turn.
   * @param record - The node-script run.
   * @example run.onDidChange(() => this.adoptNodeScriptEnd(record))
   */
  private adoptNodeScriptEnd(record: StudyRecord): void {
    const view = record.nodeScript?.run?.view()
    if (!view || record.stopped || record.stopping) return
    if (view.runFailure && !record.error) {
      record.error = this.sanitizedError(view.runFailure)
      this.logNodeServerFailure(record, record.error)
    }
    if (!view.runFailure && !view.end) return
    void this.stopRecord(record).catch((error) => {
      this.failByRelease(record, error)
    })
  }

  /**
   * Continues a node-script run's current pause with the arguments the run resource gave, after the refusals of the contract: `LEARNER_PAUSED` first, then a run that is ending or past its deadline, `NO_PAUSE`, and `STALE_PAUSE` for another pause; called by {@link StudyService.continue}.
   * @param record - The node-script run.
   * @param input - The continuation arguments.
   * @returns The acknowledgement: `accepted` and the run's URI.
   * @throws The codes above; what the run throws when it reserves the pause.
   * @example await this.continueNodeScript(record, state.nodeScript.continueArguments)
   */
  private async continueNodeScript(
    record: NodeScriptStudyRecord,
    input: ContinueInput,
  ) {
    const run = record.nodeScript.run
    const view = run?.view()
    if (view?.heldPause)
      throw new StudyError(
        'LEARNER_PAUSED',
        'The script is paused by the learner in the native debugger, which Codebook never resumes. Ask the learner to continue it there, then read the run.',
      )
    if (!run)
      throw new StudyError(
        'NO_PAUSE',
        'The script run is not started yet, so nothing is paused. Read the run resource until it is running.',
      )
    // A run that is ending, failed or past its deadline has only historical pauses.
    if (
      record.stopping ||
      record.stopped ||
      record.error ||
      record.cleanupError ||
      this.now() >= record.deadlineAt
    )
      throw new StudyError(
        'STALE_PAUSE',
        'The script run is ending or has ended, so this pause is historical and cannot be resumed.',
      )
    const pause = view?.pause
    if (!pause)
      throw new StudyError(
        'NO_PAUSE',
        'The script is not paused at a declared stop. Read the run resource; continue only a pause it shows.',
      )
    if (
      input.participant !== 'server' ||
      input.sessionId !== pause.sessionId ||
      input.threadId !== pause.threadId ||
      input.generation !== pause.generation
    )
      throw new StudyError(
        'STALE_PAUSE',
        'This is not the current pause of the script. Copy nodeScript.continueArguments from the run resource.',
      )
    await run.continue({
      sessionId: input.sessionId,
      threadId: input.threadId,
      generation: input.generation,
    })
    return { accepted: true, runUri: this.uri(record.id) }
  }

  /**
   * Continues a node-script run and, with `answer: "next"`, waits for what the script does next: the next stop, its end, a pause of the learner, the run's stop or its failure (bounded as the other profiles' wait).
   * @param record - The node-script run.
   * @param input - The continuation arguments.
   * @param startedAtMs - When the call began, for the call's budget.
   * @param signal - The request's cancellation.
   * @returns The acknowledgement; with `answer: "next"` also `next` (the word of {@link nextNodeScriptState}, absent at the bound) and the run's `state`.
   * @throws What {@link StudyService.continueNodeScript} throws; nothing is awaited after a refusal.
   * @example await this.continueNodeScriptToNextState(record, args, this.now())
   */
  private async continueNodeScriptToNextState(
    record: NodeScriptStudyRecord,
    input: ContinueInput,
    startedAtMs: number,
    signal?: AbortSignal,
  ) {
    const generationBefore = record.nodeScript.run?.view().pauseGeneration ?? 0
    const receipt = await this.continue(input)
    if (input.answer !== 'next') return receipt
    const next = await this.waitForContinuation(
      () => this.nextNodeScriptStep(record, generationBefore),
      startedAtMs,
      signal,
    )
    return this.answerOfContinuation(record, receipt, next, startedAtMs)
  }

  /**
   * Reads what a continued node-script run did, at every turn of the wait of {@link StudyService.continueNodeScriptToNextState}.
   * @param record - The node-script run.
   * @param generationBefore - The pause generation when the call began.
   * @returns See {@link nextNodeScriptState}.
   * @example this.nextNodeScriptStep(record, 1) // => 'ended' once the script exited
   */
  private nextNodeScriptStep(
    record: NodeScriptStudyRecord,
    generationBefore: number,
  ) {
    this.expireAtDeadline(record)
    this.adoptNodeScriptEnd(record)
    const view = record.nodeScript.run?.view()
    return nextNodeScriptState(view, generationBefore, {
      failed: Boolean(record.error || view?.runFailure),
      ended: Boolean(
        record.stopping ||
        record.stopped ||
        record.cleanupError ||
        this.stopping,
      ),
    })
  }

  // ---------------------------------------------------------------- rust-test

  /**
   * Prepares a rust-test run asynchronously: workspace trust first, the cited `.rs` sources pinned from the published book node, the profile's prerequisites, then the environment's run and its own preparation (toolchain, Cargo plan, build, test check, launch under `codebook-lldb`); a rejection is the run's error and the run is released.
   * @param record - The rust-test run.
   * @example record.preparation = this.prepareRustTest(record)
   */
  private async prepareRustTest(record: StudyRecord): Promise<void> {
    // Every rust-test record is created with its run state.
    if (!isRustTestRecord(record)) return
    await this.prepareNodeRecord(record, () => this.startRustTestRun(record))
  }

  /**
   * The steps of a rust-test preparation, each of which can refuse the run before the next one starts; Cargo runs only inside the run's own preparation, the last step.
   * @param record - The rust-test run.
   * @throws `PREREQUISITE_MISSING` for an untrusted workspace, missing storage, an unready toolchain or an environment without the run factory; the pinning's refusals; the run's rejection.
   * @example await this.startRustTestRun(record)
   */
  private async startRustTestRun(record: RustTestStudyRecord): Promise<void> {
    const state = record.rustTest
    state.prepared = await prepareRustTestStudy(
      record.configuration,
      await this.articlesForLldbRun(record),
      this.preparationControl(record),
      this.now,
    )
    this.environment.assertWorkspace?.()
    assertRustTestPrerequisitesReady(
      await this.rustTestStartPrerequisites(
        state.prepared.configuration.cargoFolder,
      ),
    )
    const run = await this.createRecordedRustTestRun(record, state.prepared)
    // A stop arrived before the run was created: nothing of it starts.
    if (!run) return
    state.run = run
    state.subscription = run.onDidChange(() => this.adoptRustTestEnd(record))
    if (this.stopping || record.stopping) return
    await run.prepare()
    record.prepared = true
  }

  /**
   * Begins the history of a rust-test run and creates the run with the history's sink, in that order, so the history holds everything from before Cargo plans; a stop that arrives before or while the history starts creates no run (the stop path seals what began).
   * Called by {@link StudyService.startRustTestRun} once the prerequisites are ready.
   * @param record - The rust-test run.
   * @param prepared - Its pinned configuration and cited sources.
   * @returns The created run; `undefined` when a stop arrived first.
   * @throws `PREREQUISITE_MISSING` for an environment without the run factory.
   * @example const run = await this.createRecordedRustTestRun(record, record.rustTest.prepared)
   */
  private async createRecordedRustTestRun(
    record: RustTestStudyRecord,
    prepared: NonNullable<RustTestRecordState['prepared']>,
  ): Promise<RustTestRuntime | undefined> {
    if (!this.environment.createRustTestRun)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'The owned Rust test adapter is unavailable.',
      )
    if (this.stopping || record.stopping) return undefined
    // One snapshot of the private roots for this run: the journal, the history and the run's own masking hide the same folders.
    const runRoots = this.causeRoots
    await this.beginRustTestHistory(record, runRoots)
    // The history may have been started while a stop arrived: the stop path seals it, and Cargo does not run.
    if (this.stopping || record.stopping) return undefined
    return this.environment.createRustTestRun(
      prepared.configuration,
      this.nodeRunJournal(record, runRoots),
      prepared.descriptor.sources,
      record.id,
      runRoots,
      record.rustTest.history?.sink,
    )
  }

  /**
   * Reads the prerequisites a rust-test start waits on: the environment's own rust-test check when it has one, else the rust-test entry of the full report; called by {@link StudyService.startRustTestRun} once the sources are pinned.
   * A start waits only on the workspace and the toolchain, not on the other profiles' searches.
   * @param cargoFolder - The declared folder Cargo runs in, with which the root needs no `Cargo.toml`.
   * @returns The pending prerequisites, `ready` with the toolchain's `missing` sentences.
   * @example const prerequisites = await this.rustTestStartPrerequisites() // => { ready: false, missing: ['…lldb-dap…'] }
   */
  private rustTestStartPrerequisites(cargoFolder: string | undefined) {
    return this.environment.rustTestStartPrerequisites
      ? this.environment.rustTestStartPrerequisites(cargoFolder)
      : this.environment
          .prerequisites()
          .then(
            (reported) => reported.profiles?.[RUST_TEST_PROFILE] ?? reported,
          )
  }

  /** Starts either a `rust-test` or `rust-bin` history within its bound and stores either its recorder or unavailability cause. */
  private async beginRustRunHistory<TConfig, TRecorder>(
    record: StudyRecord,
    runRoots: CauseRoots,
    state: {
      prepared?: {
        configuration: TConfig
        configurationHash: string
        descriptor: ConfiguredDescriptor
      }
      history?: TRecorder
      historyUnavailable?: string
    },
    startHistory: (
      input: ReturnType<StudyService['nodeHistoryStartOptions']> & {
        run: {
          instanceId: InstanceId
          runId: RunId
          createdAtMs: number
          question: string
          configuration: TConfig
          configurationHash: string
        }
      },
    ) => Promise<{ recorder: TRecorder } | { unavailable: string }>,
  ): Promise<void> {
    if (!state.prepared) return
    const begun = await startHistory({
      ...this.nodeHistoryStartOptions(record, runRoots),
      run: {
        instanceId: this.instanceId,
        runId: record.id,
        createdAtMs: record.createdAt,
        question: state.prepared.descriptor.nodeTitle,
        configuration: state.prepared.configuration,
        configurationHash: state.prepared.configurationHash,
      },
    })
    if ('recorder' in begun) state.history = begun.recorder
    else state.historyUnavailable = begun.unavailable
  }

  /** Adopts a Rust run's own `runFailure` onto `record.error` and triggers one clean release. */
  private adoptRustRunFailure(
    record: StudyRecord,
    runFailure: StudyError | undefined,
  ): void {
    // A release that failed waits for an explicit retry, so a later change of the run starts no second one.
    if (!runFailure || record.stopped || record.stopping || record.cleanupError)
      return
    if (!record.error) {
      record.error = this.sanitizedError(runFailure)
      this.logNodeServerFailure(record, record.error)
    }
    void this.stopRecord(record).catch((error) => {
      this.failByRelease(record, error)
    })
  }

  /**
   * Starts the history of a rust-test run, within its bound, right before the run is created (so before Cargo plans and builds); a failure of any kind leaves the live run running and is kept as the cause the run resource shows and Save answers.
   * @param record - The rust-test run, whose configuration was pinned.
   * @param runRoots - The run's frozen private roots, shared with the run itself.
   * @example await this.beginRustTestHistory(record, this.causeRoots)
   */
  private beginRustTestHistory(
    record: RustTestStudyRecord,
    runRoots: CauseRoots,
  ): Promise<void> {
    return this.beginRustRunHistory(
      record,
      runRoots,
      record.rustTest,
      startRustTestHistory,
    )
  }

  /**
   * Seals a rust-test run's history through the one seal every ending joins: the test exited (at its verdict, while the output terminal stays open), the run failed, it was stopped (learner, chat, Save, the deadline's release or the window's close). The run told the history its own end when it had one, and the deadline settled its end when it was accepted; otherwise the seal derives `failed` from the service's terminal cause or the run's failure, else `stopped`.
   * A seal that fails or passes {@link StudyService.nodeServerHistorySealBoundMs} abandons the history with its cause (the run resource reads `history: failed` and `HISTORY_SEAL_FAILED`) and never fails or holds the release; it never rejects.
   * @param record - The rust-test run.
   * @example await this.sealRustTestHistory(record)
   */
  private async sealRustTestHistory(record: StudyRecord): Promise<void> {
    const state = record.rustTest
    await state?.history?.seal(
      lldbSealCause(state.terminalFailure ?? state.run?.view().runFailure),
      this.nodeServerHistorySealBoundMs,
    )
  }

  /**
   * Seals a rust-test run's history as soon as the run's view reads that it ended (the test exited with its verdict, the run failed, or it was stopped, also when the stop's cleanup is not yet confirmed), so the history is durable once its story is whole and the chat can save its explanation while the learner still reads the output terminal.
   * Called as the first statement of {@link StudyService.adoptRustTestEnd}; the release's own seal joins the same one.
   * @param record - The rust-test run.
   * @example this.sealRustTestHistoryAtEnd(record) // seals once the view reads ended
   */
  private sealRustTestHistoryAtEnd(record: StudyRecord): void {
    const ended = RUST_TEST_ENDED_STATES.has(
      record.rustTest?.run?.view().state ?? 'preparing',
    )
    if (ended) void this.sealRustTestHistory(record)
  }

  /**
   * Gives a rust-test run's own failure (`view.runFailure`) the run's error and releases the run once; the test's own exit (its verdict, a failing test included) is an observed end that keeps the run, so its output terminal stays for the learner until `codebook_stop` or the run's deadline releases it. A run whose view reads that it ended has its history sealed first ({@link StudyService.sealRustTestHistoryAtEnd}).
   * Called when the run reports a change and at each maintenance turn.
   * @param record - The rust-test run.
   * @example run.onDidChange(() => this.adoptRustTestEnd(record))
   */
  private adoptRustTestEnd(record: StudyRecord): void {
    this.sealRustTestHistoryAtEnd(record)
    this.adoptRustRunFailure(record, record.rustTest?.run?.view().runFailure)
  }

  /**
   * Continues a rust-test run's current pause with the arguments the run resource gave, after the refusals of the contract: `LEARNER_PAUSED` first, then a run that is ending, past its deadline or whose test exited, `NO_PAUSE`, and `STALE_PAUSE` for another pause; called by {@link StudyService.continue}.
   * @param record - The rust-test run.
   * @param input - The continuation arguments.
   * @returns The acknowledgement: `accepted` and the run's URI.
   * @throws The codes above; what the run throws when it continues the pause.
   * @example await this.continueRustTest(record, state.rustTest.continueArguments)
   */
  private continueRustTest(record: RustTestStudyRecord, input: ContinueInput) {
    const { run } = record.rustTest
    const view = run?.view()
    return this.continueLldbRun(record, input, run, {
      view,
      isOver: this.isLldbRunOver(record, view?.verdict !== undefined),
      subject: 'Rust test',
      blockName: 'rustTest',
    })
  }

  /**
   * Continues the pause of a run under `codebook-lldb` with the arguments the run resource gave, after the refusals of the contract, in its order: `LEARNER_PAUSED` first, then `STALE_PAUSE` for a run that is ending, failed, past its deadline or whose program exited (also one that failed or was stopped before its run existed), `NO_PAUSE` for a run not started yet or not paused, and `STALE_PAUSE` for another pause.
   * Called by {@link StudyService.continueRustTest}, {@link StudyService.continueRustBin}, {@link StudyService.continueSwiftTest}, {@link StudyService.continueBashScript} and {@link StudyService.continuePhpTest}.
   * @param record - The run.
   * @param input - The continuation arguments.
   * @param run - The run to continue, once it exists.
   * @param current - The run's view, whether the run is over, and how sentences and the resource name it.
   * @returns The acknowledgement: `accepted` and the run's URI.
   * @throws The codes above; what the run throws when it continues the pause.
   * @example await this.continueLldbRun(record, input, run, { view, isOver: false, subject: 'Swift test', blockName: 'swiftTest' })
   */
  private async continueLldbRun(
    record: StudyRecord,
    input: ContinueInput,
    run: { continue(pause: PauseIdentity): Promise<void> } | undefined,
    current: {
      view: { heldPause?: unknown; pause?: LldbRunPause } | undefined
      isOver: boolean
      subject: LldbRunSubject
      blockName: LldbRunBlockName
    },
  ) {
    const { view, subject, blockName } = current
    if (view?.heldPause)
      throw new StudyError(
        'LEARNER_PAUSED',
        `The ${subject} is paused by the learner in the native debugger, which Codebook never resumes. Ask the learner to continue it there, then read the run.`,
      )
    // A run that is over has only historical pauses; also one refused or stopped before its run existed, which will never start.
    if (current.isOver)
      throw new StudyError(
        'STALE_PAUSE',
        `The ${subject} run is ending or has ended, so this pause is historical and cannot be resumed.`,
      )
    if (!run)
      throw new StudyError(
        'NO_PAUSE',
        `The ${subject} run is not started yet, so nothing is paused. Read the run resource until it is running.`,
      )
    if (!view?.pause)
      throw new StudyError(
        'NO_PAUSE',
        `The ${subject} is not paused at a declared stop. Read the run resource; continue only a pause it shows.`,
      )
    assertCurrentLldbPause(input, view.pause, subject, blockName)
    await run.continue({
      sessionId: input.sessionId,
      threadId: input.threadId,
      generation: input.generation,
    })
    return { accepted: true, runUri: this.uri(record.id) }
  }

  /**
   * Tells whether a run under `codebook-lldb` holds only historical pauses: it is stopping or stopped, failed, its release failed, its program exited, or its deadline passed.
   * @param record - The run.
   * @param hasExited - Whether its program exited by itself.
   * @returns `true` when no pause of the run can be continued; the clock is read only when every other reason is absent.
   * @example this.isLldbRunOver(record, true) // => true
   */
  private isLldbRunOver(record: StudyRecord, hasExited: boolean): boolean {
    return Boolean(
      record.stopping ||
      record.stopped ||
      record.error ||
      record.cleanupError ||
      hasExited ||
      this.now() >= record.deadlineAt,
    )
  }

  /**
   * Continues a rust-test run and, with `answer: "next"`, waits for what the test does next: the next stop, its exit, a pause of the learner, the run's stop or its failure (bounded as the other profiles' wait).
   * @param record - The rust-test run.
   * @param input - The continuation arguments.
   * @param startedAtMs - When the call began, for the call's budget.
   * @param signal - The request's cancellation.
   * @returns The acknowledgement; with `answer: "next"` also `next` (the word of {@link nextRustTestState}, absent at the bound) and the run's `state`.
   * @throws What {@link StudyService.continueRustTest} throws; nothing is awaited after a refusal.
   * @example await this.continueRustTestToNextState(record, args, this.now())
   */
  private continueRustTestToNextState(
    record: RustTestStudyRecord,
    input: ContinueInput,
    startedAtMs: number,
    signal?: AbortSignal,
  ) {
    return this.continueLldbToNextState(record, input, startedAtMs, signal, {
      generationBefore: pauseGenerationOf(record.rustTest.run),
      step: (generation) => this.nextRustTestStep(record, generation),
    })
  }

  /** Continues a run under `codebook-lldb` and, with `answer: "next"`, waits for what the profile's own step reads next. */
  private async continueLldbToNextState<Next extends string>(
    record: StudyRecord,
    input: ContinueInput,
    startedAtMs: number,
    signal: AbortSignal | undefined,
    profile: {
      /** The pause generation when the call began. */
      generationBefore: number
      step: (generationBefore: number) => Next | undefined
    },
  ) {
    const receipt = await this.continue(input)
    if (input.answer !== 'next') return receipt
    const next = await this.waitForContinuation(
      () => profile.step(profile.generationBefore),
      startedAtMs,
      signal,
    )
    return this.answerOfContinuation(record, receipt, next, startedAtMs)
  }

  /**
   * Reads what a continued rust-test run did, at every turn of the wait of {@link StudyService.continueRustTestToNextState}.
   * @param record - The rust-test run.
   * @param generationBefore - The pause generation when the call began.
   * @returns See {@link nextRustTestState}.
   * @example this.nextRustTestStep(record, 1) // => 'ended' once the test exited
   */
  private nextRustTestStep(
    record: RustTestStudyRecord,
    generationBefore: number,
  ) {
    this.expireAtDeadline(record)
    this.adoptRustTestEnd(record)
    const view = record.rustTest.run?.view()
    return nextRustTestState(
      view,
      generationBefore,
      this.lldbRunEndings(record, view),
    )
  }

  /** What the service's record says ended the wait of a continued run under `codebook-lldb`. */
  private lldbRunEndings(
    record: StudyRecord,
    view: { runFailure?: StudyError } | undefined,
  ): { failed: boolean; ended: boolean } {
    return {
      failed: Boolean(record.error || view?.runFailure),
      ended: Boolean(
        record.stopping ||
        record.stopped ||
        record.cleanupError ||
        this.stopping,
      ),
    }
  }

  // ---------------------------------------------------------------- rust-bin

  /** Prepares a `rust-bin` run asynchronously: workspace trust, cited `.rs` stop pinning, passive Rust toolchain check, confirmation modal, lazy post-confirmation history start, `cargo build --bin`, and `codebook-lldb` launch. */
  private async prepareRustBin(record: StudyRecord): Promise<void> {
    if (!isRustBinRecord(record)) return
    await this.prepareNodeRecord(record, () => this.startRustBinRun(record))
  }

  /** Gives the articles a run under `codebook-lldb` pins its stops to, once the reader left a replay and the workspace is trusted, before a compiler or the debugger starts. */
  private async articlesForLldbRun(
    record: StudyRecord,
  ): Promise<NonNullable<StudyService['repository']>> {
    await this.leaveSavedHistory(record)
    this.environment.assertWorkspace?.()
    if (!this.repository)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'Repository source/book storage is unavailable in this editor.',
      )
    return this.repository
  }

  private async startRustBinRun(record: RustBinStudyRecord): Promise<void> {
    const state = record.rustBin
    state.prepared = await prepareRustBinStudy(
      record.configuration,
      await this.articlesForLldbRun(record),
      this.preparationControl(record),
      this.now,
    )
    this.environment.assertWorkspace?.()
    assertRustTestPrerequisitesReady(
      await this.rustBinStartPrerequisites(
        state.prepared.configuration.cargoFolder,
      ),
    )
    const run = await this.createRecordedRustBinRun(record, state.prepared)
    if (!run) return
    state.run = run
    state.subscription = run.onDidChange(() => this.adoptRustBinEnd(record))
    if (this.stopping || record.stopping) return
    await run.prepare()
    record.prepared = true
  }

  /** Creates a `rust-bin` run with a lazy `onConfirmed` hook so `rust-bins.v1/` is created on disk only after explicit learner consent. */
  private async createRecordedRustBinRun(
    record: RustBinStudyRecord,
    prepared: NonNullable<RustBinRecordState['prepared']>,
  ): Promise<RustBinRuntime | undefined> {
    if (!this.environment.createRustBinRun)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'The owned Rust binary adapter is unavailable.',
      )
    if (this.stopping || record.stopping) return undefined
    const runRoots = this.causeRoots
    return this.environment.createRustBinRun(
      prepared.configuration,
      this.nodeRunJournal(record, runRoots),
      prepared.descriptor.sources,
      record.id,
      runRoots,
      () =>
        this.beginConfirmedHistory(
          record,
          runRoots,
          record.rustBin,
          startRustBinHistory,
        ),
    )
  }

  /** Starts a run's history once the learner confirmed it; a stop that arrives before or meanwhile gives the run no sink, and the stop path seals what began. */
  private async beginConfirmedHistory<
    TConfig,
    TRecorder extends { sink: unknown },
  >(
    record: StudyRecord,
    runRoots: CauseRoots,
    state: LldbRecordState<unknown, TConfig, TRecorder>,
    startHistory: Parameters<
      typeof this.beginRustRunHistory<TConfig, TRecorder>
    >[3],
  ): Promise<TRecorder['sink'] | undefined> {
    if (this.stopping || record.stopping) return undefined
    await this.beginRustRunHistory(record, runRoots, state, startHistory)
    if (this.stopping || record.stopping) return undefined
    return state.history?.sink
  }

  private rustBinStartPrerequisites(cargoFolder: string | undefined) {
    if (this.environment.rustBinStartPrerequisites)
      return this.environment.rustBinStartPrerequisites(cargoFolder)
    if (this.environment.rustTestStartPrerequisites)
      return this.environment.rustTestStartPrerequisites(cargoFolder)
    return this.environment
      .prerequisites()
      .then(
        (reported) =>
          reported.profiles?.[RUST_BIN_PROFILE] ??
          reported.profiles?.[RUST_TEST_PROFILE] ??
          reported,
      )
  }

  private async sealRustBinHistory(record: StudyRecord): Promise<void> {
    const state = record.rustBin
    const cause: RustBinSealCause | undefined = lldbSealCause(
      state?.terminalFailure ?? state?.run?.view().runFailure,
    )
    await state?.history?.seal(cause, this.nodeServerHistorySealBoundMs)
  }

  private sealRustBinHistoryAtEnd(record: StudyRecord): void {
    const ended = RUST_BIN_ENDED_STATES.has(
      record.rustBin?.run?.view().state ?? 'preparing',
    )
    if (ended) void this.sealRustBinHistory(record)
  }

  private adoptRustBinEnd(record: StudyRecord): void {
    this.sealRustBinHistoryAtEnd(record)
    this.adoptRustRunFailure(record, record.rustBin?.run?.view().runFailure)
  }

  private continueRustBin(record: RustBinStudyRecord, input: ContinueInput) {
    const { run } = record.rustBin
    const view = run?.view()
    return this.continueLldbRun(record, input, run, {
      view,
      isOver: this.isLldbRunOver(record, view?.outcome !== undefined),
      subject: 'Rust binary',
      blockName: 'rustBin',
    })
  }

  private continueRustBinToNextState(
    record: RustBinStudyRecord,
    input: ContinueInput,
    startedAtMs: number,
    signal?: AbortSignal,
  ) {
    return this.continueLldbToNextState(record, input, startedAtMs, signal, {
      generationBefore: pauseGenerationOf(record.rustBin.run),
      step: (generation) => this.nextRustBinStep(record, generation),
    })
  }

  private nextRustBinStep(
    record: RustBinStudyRecord,
    generationBefore: number,
  ) {
    this.expireAtDeadline(record)
    this.adoptRustBinEnd(record)
    const view = record.rustBin.run?.view()
    return nextRustBinState(
      view,
      generationBefore,
      this.lldbRunEndings(record, view),
    )
  }

  // ---------------------------------------------------------------- swift-test

  /** Prepares a `swift-test` run in the background: the sources are pinned, the tools checked, the learner asked, the program built and started under `codebook-lldb`. */
  private async prepareSwiftTest(record: StudyRecord): Promise<void> {
    if (!isSwiftTestRecord(record)) return
    await this.prepareNodeRecord(record, () => this.startSwiftTestRun(record))
  }

  /** Prepares a `bash-script` run in the background: the sources are pinned, the tools checked, the learner asked, the program built and started under `codebook-lldb`. */
  private async prepareBashScript(record: StudyRecord): Promise<void> {
    if (!isBashScriptRecord(record)) return
    await this.prepareNodeRecord(record, () => this.startBashScriptRun(record))
  }

  private async startSwiftTestRun(record: SwiftTestStudyRecord): Promise<void> {
    const state = record.swiftTest
    state.prepared = await prepareSwiftTestStudy(
      record.configuration,
      await this.articlesForLldbRun(record),
      this.preparationControl(record),
      this.now,
    )
    this.environment.assertWorkspace?.()
    assertRustTestPrerequisitesReady(await this.swiftTestStartPrerequisites())
    const run = await this.createRecordedSwiftTestRun(record, state.prepared)
    if (!run) return
    state.run = run
    state.subscription = run.onDidChange(() => this.adoptSwiftTestEnd(record))
    if (this.stopping || record.stopping) return
    await run.prepare()
    record.prepared = true
  }

  private async startBashScriptRun(
    record: BashScriptStudyRecord,
  ): Promise<void> {
    const state = record.bashScript
    state.prepared = await prepareBashScriptStudy(
      record.configuration,
      await this.articlesForLldbRun(record),
      this.preparationControl(record),
      this.now,
    )
    this.environment.assertWorkspace?.()
    assertRustTestPrerequisitesReady(await this.bashScriptStartPrerequisites())
    const run = await this.createRecordedBashScriptRun(record, state.prepared)
    if (!run) return
    state.run = run
    state.subscription = run.onDidChange(() => this.adoptBashScriptEnd(record))
    if (this.stopping || record.stopping) return
    await run.prepare()
    record.prepared = true
  }

  /** Creates a `swift-test` run that starts its history once the learner confirmed, so a declined run leaves none. */
  private async createRecordedSwiftTestRun(
    record: SwiftTestStudyRecord,
    prepared: NonNullable<SwiftTestRecordState['prepared']>,
  ): Promise<SwiftTestRuntime | undefined> {
    const { createSwiftTestRun } = this.environment
    if (!createSwiftTestRun)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'The owned Swift test adapter is unavailable.',
      )
    if (this.stopping || record.stopping) return undefined
    const runRoots = this.causeRoots
    return createSwiftTestRun({
      configuration: prepared.configuration,
      record: this.nodeRunJournal(record, runRoots),
      citedSources: prepared.descriptor.sources,
      runId: record.id,
      privateRoots: runRoots,
      onConfirmed: () =>
        this.beginConfirmedHistory(
          record,
          runRoots,
          record.swiftTest,
          startSwiftTestHistory,
        ),
    })
  }

  /** Creates a `bash-script` run that starts its history once the learner confirmed, so a declined run leaves none. */
  private async createRecordedBashScriptRun(
    record: BashScriptStudyRecord,
    prepared: NonNullable<BashScriptRecordState['prepared']>,
  ): Promise<BashScriptRuntime | undefined> {
    const { createBashScriptRun } = this.environment
    if (!createBashScriptRun)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'The owned Bash script adapter is unavailable.',
      )
    if (this.stopping || record.stopping) return undefined
    const runRoots = this.causeRoots
    return createBashScriptRun({
      configuration: prepared.configuration,
      record: this.nodeRunJournal(record, runRoots),
      citedSources: prepared.descriptor.sources,
      runId: record.id,
      privateRoots: runRoots,
      onConfirmed: () =>
        this.beginConfirmedHistory(
          record,
          runRoots,
          record.bashScript,
          startBashScriptHistory,
        ),
    })
  }

  private async swiftTestStartPrerequisites() {
    if (this.environment.swiftTestStartPrerequisites)
      return this.environment.swiftTestStartPrerequisites()
    const reported = await this.environment.prerequisites()
    return reported.profiles?.[SWIFT_TEST_PROFILE] ?? reported
  }

  private async bashScriptStartPrerequisites() {
    if (this.environment.bashScriptStartPrerequisites)
      return this.environment.bashScriptStartPrerequisites()
    const reported = await this.environment.prerequisites()
    return reported.profiles?.[BASH_SCRIPT_PROFILE] ?? reported
  }

  private async sealSwiftTestHistory(record: StudyRecord): Promise<void> {
    const state = record.swiftTest
    await state?.history?.seal(
      lldbSealCause(state.terminalFailure ?? state.run?.view().runFailure),
      this.nodeServerHistorySealBoundMs,
    )
  }

  private async sealBashScriptHistory(record: StudyRecord): Promise<void> {
    const state = record.bashScript
    await state?.history?.seal(
      lldbSealCause(state.terminalFailure ?? state.run?.view().runFailure),
      this.nodeServerHistorySealBoundMs,
    )
  }

  /** Seals the history of a run whose view reads that it is over, then gives a failed run's error to the record. */
  private adoptSwiftTestEnd(record: StudyRecord): void {
    const view = record.swiftTest?.run?.view()
    if (view && SWIFT_TEST_ENDED_STATES.has(view.state))
      void this.sealSwiftTestHistory(record)
    this.adoptRustRunFailure(record, view?.runFailure)
  }

  /** Seals the history of a run whose view reads that it is over, then gives a failed run's error to the record. */
  private adoptBashScriptEnd(record: StudyRecord): void {
    const view = record.bashScript?.run?.view()
    if (view && BASH_SCRIPT_ENDED_STATES.has(view.state))
      void this.sealBashScriptHistory(record)
    this.adoptRustRunFailure(record, view?.runFailure)
  }

  private continueSwiftTest(
    record: SwiftTestStudyRecord,
    input: ContinueInput,
  ) {
    const { run } = record.swiftTest
    const view = run?.view()
    return this.continueLldbRun(record, input, run, {
      view,
      isOver: this.isLldbRunOver(record, view?.result !== undefined),
      subject: 'Swift test',
      blockName: 'swiftTest',
    })
  }

  private continueBashScript(
    record: BashScriptStudyRecord,
    input: ContinueInput,
  ) {
    const { run } = record.bashScript
    const view = run?.view()
    return this.continueLldbRun(record, input, run, {
      view,
      isOver: this.isLldbRunOver(
        record,
        view !== undefined && BASH_SCRIPT_ENDED_STATES.has(view.state),
      ),
      subject: 'Bash script',
      blockName: 'bashScript',
    })
  }

  private nextSwiftTestStep(
    record: SwiftTestStudyRecord,
    generationBefore: number,
  ) {
    this.expireAtDeadline(record)
    this.adoptSwiftTestEnd(record)
    const view = record.swiftTest.run?.view()
    return nextSwiftTestState(
      view,
      generationBefore,
      this.lldbRunEndings(record, view),
    )
  }

  private nextBashScriptStep(
    record: BashScriptStudyRecord,
    generationBefore: number,
  ) {
    this.expireAtDeadline(record)
    this.adoptBashScriptEnd(record)
    const view = record.bashScript.run?.view()
    return nextBashScriptState(
      view,
      generationBefore,
      this.lldbRunEndings(record, view),
    )
  }

  // ---------------------------------------------------------------- php-test

  /** Prepares a `php-test` run in the background: the sources are pinned, PHP and Xdebug checked, the learner asked, and the test started under `codebook-php`. */
  private async preparePhpTest(record: StudyRecord): Promise<void> {
    if (!isPhpTestRecord(record)) return
    await this.prepareNodeRecord(record, () => this.startPhpTestRun(record))
  }

  private async startPhpTestRun(record: PhpTestStudyRecord): Promise<void> {
    const state = record.phpTest
    state.prepared = await preparePhpTestStudy(
      record.configuration,
      await this.articlesForLldbRun(record),
      this.preparationControl(record),
      this.now,
    )
    this.environment.assertWorkspace?.()
    assertRustTestPrerequisitesReady(await this.phpTestStartPrerequisites())
    state.run = await this.createRecordedPhpTestRun(record, state.prepared)
    if (!state.run) return
    state.subscription = state.run.onDidChange(() =>
      this.adoptPhpTestEnd(record),
    )
    if (this.stopping || record.stopping) return
    await state.run.prepare()
    record.prepared = true
  }

  /** Creates a `php-test` run that starts its history once the learner confirmed, so a declined run leaves none; the history hides with the run's own mask. */
  private async createRecordedPhpTestRun(
    record: PhpTestStudyRecord,
    prepared: NonNullable<PhpTestRecordState['prepared']>,
  ): Promise<PhpTestRuntime | undefined> {
    const { createPhpTestRun } = this.environment
    if (!createPhpTestRun)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'The owned PHP test adapter is unavailable.',
      )
    if (this.stopping || record.stopping) return undefined
    const runRoots = this.causeRoots
    return createPhpTestRun({
      configuration: prepared.configuration,
      record: this.nodeRunJournal(record, runRoots),
      citedSources: prepared.descriptor.sources,
      runId: record.id,
      privateRoots: runRoots,
      onConfirmed: (mask) =>
        this.beginConfirmedHistory(record, runRoots, record.phpTest, (input) =>
          startPhpTestHistory({ ...input, mask }),
        ),
    })
  }

  private async phpTestStartPrerequisites() {
    if (this.environment.phpTestStartPrerequisites)
      return this.environment.phpTestStartPrerequisites()
    const reported = await this.environment.prerequisites()
    return reported.profiles?.[PHP_TEST_PROFILE] ?? reported
  }

  private async sealPhpTestHistory(record: StudyRecord): Promise<void> {
    const state = record.phpTest
    await state?.history?.seal(
      lldbSealCause(state.terminalFailure ?? state.run?.view().runFailure),
      this.nodeServerHistorySealBoundMs,
    )
  }

  /** Seals the history of a run whose view reads that it is over, then gives a failed run's error to the record. */
  private adoptPhpTestEnd(record: StudyRecord): void {
    const view = record.phpTest?.run?.view()
    if (view && PHP_TEST_ENDED_STATES.has(view.state))
      void this.sealPhpTestHistory(record)
    this.adoptRustRunFailure(record, view?.runFailure)
  }

  private continuePhpTest(record: PhpTestStudyRecord, input: ContinueInput) {
    const { run } = record.phpTest
    const view = run?.view()
    return this.continueLldbRun(record, input, run, {
      view,
      isOver: this.isLldbRunOver(
        record,
        view !== undefined && PHP_TEST_ENDED_STATES.has(view.state),
      ),
      subject: 'PHP test',
      blockName: 'phpTest',
    })
  }

  private nextPhpTestStep(
    record: PhpTestStudyRecord,
    generationBefore: number,
  ) {
    this.expireAtDeadline(record)
    this.adoptPhpTestEnd(record)
    const view = record.phpTest.run?.view()
    return nextPhpTestState(
      view,
      generationBefore,
      this.lldbRunEndings(record, view),
    )
  }

  /** Returns the original preparing receipt even after later transitions, allowing safe same-key retries. @example this.receipt(record).runId */
  private receipt(record: StudyRecord) {
    return {
      instanceId: this.instanceId,
      runId: record.id,
      runUri: this.uri(record.id),
      accepted: true,
      deadlineAt: new Date(record.deadlineAt).toISOString(),
    }
  }
  /** Rejects mutations during shutdown before their first async operation. @example this.assertMutable(instanceId) */
  private assertMutable(instanceId: InstanceId): void {
    this.assertInstance(instanceId)
    if (this.stopping)
      throw new StudyError('SERVER_STOPPING', 'Server is stopping.')
  }
  /** Separates credential validation from explicit application identity; also called by {@link readStatusResource}. @example this.assertInstance(instanceId) */
  assertInstance(instanceId: InstanceId): void {
    if (instanceId !== this.instanceId)
      throw new StudyError(
        'STALE_INSTANCE',
        'This connection serves a different instance.',
      )
  }
}
