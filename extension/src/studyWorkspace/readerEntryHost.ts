import type { StudyWorkspace } from '../studyWorkspace'

import type { ArticleLayout } from './articleLayout'
import type { LearningSummaryPlace } from './learningSummaryPlace'
import type { MeasurementBorrow } from './measurementBorrow'
import type { PlacementReport } from './placementReport'
import type { PreparationKeyboard } from './preparationKeyboard'
import type { WorkspaceClosing } from './workspaceClosing'

/**
 * What {@link ReaderEntry} reads, writes and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live {@link StudyWorkspace} member at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createReaderEntryHost}.
 */
export interface ReaderEntryHost {
  readonly focusBorrowCount: PreparationKeyboard['focusBorrowCount']
  presentationYieldedToLearner: StudyWorkspace['presentationYieldedToLearner']
  readonly retainForeignTabFocus: StudyWorkspace['retainForeignTabFocus']
  readonly measureBeforePanesBesideForeignTab: StudyWorkspace['measureBeforePanesBesideForeignTab']
  readonly chatPartKeyboardReturns: StudyWorkspace['chatPartKeyboardReturns']
  readonly learnerWorkedInEditorAtMs: StudyWorkspace['learnerWorkedInEditorAtMs']
  readonly returnKeyboardToChatPart: PreparationKeyboard['returnKeyboardToChatPart']
  readonly lifetime: StudyWorkspace['lifetime']
  closing: StudyWorkspace['closing']
  readonly readerOpenNumber: StudyWorkspace['readerOpenNumber']
  readonly reserveSourceEntry: StudyWorkspace['reserveSourceEntry']
  opened: StudyWorkspace['opened']
  readonly assertLifetime: StudyWorkspace['assertLifetime']
  readonly liveComposition: StudyWorkspace['liveComposition']
  readonly summaryComposition: StudyWorkspace['summaryComposition']
  readonly initialize: StudyWorkspace['initialize']
  readonly recordingActive: StudyWorkspace['recordingActive']
  readonly waitForRecordingWindow: StudyWorkspace['waitForRecordingWindow']
  readonly closeLeftoverTabs: StudyWorkspace['closeLeftoverTabs']
  readonly refreshProgress: StudyWorkspace['refreshProgress']
  readonly compositionChangeClosesStudyPane: StudyWorkspace['compositionChangeClosesStudyPane']
  readonly waitForApplicationPreparations: StudyWorkspace['waitForApplicationPreparations']
  readonly withLayout: StudyWorkspace['withLayout']
  readonly captureRepositoryLayout: ArticleLayout['captureRepositoryLayout']
  readonly installReaders: StudyWorkspace['installReaders']
  app: StudyWorkspace['app']
  readonly prepareApplicationGroup: StudyWorkspace['prepareApplicationGroup']
  readonly entryPlacesSourceDestination: StudyWorkspace['entryPlacesSourceDestination']
  readonly closeRunPreviewColumn: StudyWorkspace['closeRunPreviewColumn']
  readonly giveColumnToShownReplay: StudyWorkspace['giveColumnToShownReplay']
  readonly createEntryApplication: StudyWorkspace['createEntryApplication']
  readonly settleInitialApp: StudyWorkspace['settleInitialApp']
  readonly yieldHiddenRecordingToNewerRun: StudyWorkspace['yieldHiddenRecordingToNewerRun']
  readonly changeCompositionForEntry: StudyWorkspace['changeCompositionForEntry']
  readonly repositoryLayoutRestored: StudyWorkspace['repositoryLayoutRestored']
  initialAppPlacement: StudyWorkspace['initialAppPlacement']
  readonly repositoryLayoutOrigin: StudyWorkspace['repositoryLayoutOrigin']
  readonly revealPane: StudyWorkspace['revealPane']
  readonly ensureContext: StudyWorkspace['ensureContext']
  readonly releaseSourceEntry: StudyWorkspace['releaseSourceEntry']
  readonly currentRecord: StudyWorkspace['currentRecord']
  selection: StudyWorkspace['selection']
  readonly refresh: StudyWorkspace['refresh']
  readonly presentationMode: StudyWorkspace['presentationMode']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly readMainEditorGrid: StudyWorkspace['readMainEditorGrid']
  readonly isFeatureSwitchInPlace: StudyWorkspace['isFeatureSwitchInPlace']
  readonly hasLayoutChangedSinceArticle: StudyWorkspace['hasLayoutChangedSinceArticle']
  readonly noteLayoutAtFirstOpen: WorkspaceClosing['noteLayoutAtFirstOpen']
  readonly needsInitialPaneReservation: StudyWorkspace['needsInitialPaneReservation']
  readonly arrange: StudyWorkspace['arrange']
  layoutReceipt: StudyWorkspace['layoutReceipt']
  readonly hasRetainedStudyTopology: StudyWorkspace['hasRetainedStudyTopology']
  readonly sameEditorGroups: StudyWorkspace['sameEditorGroups']
  readonly sameStudyPanePositions: StudyWorkspace['sameStudyPanePositions']
  readonly studyPanePositions: StudyWorkspace['studyPanePositions']
  readonly renderSelection: StudyWorkspace['renderSelection']
  readonly prepareSourceColumnOfStandingReplay: StudyWorkspace['prepareSourceColumnOfStandingReplay']
  readonly loading: StudyWorkspace['loading']
  readonly sourceReady: StudyWorkspace['sourceReady']
  readonly sourceReturnOfEntry: StudyWorkspace['sourceReturnOfEntry']
  applicationGroup: StudyWorkspace['applicationGroup']
  readonly applicationFrontsItsGroup: StudyWorkspace['applicationFrontsItsGroup']
  readonly arrangeForEntry: StudyWorkspace['arrangeForEntry']
  readonly historyRequest: StudyWorkspace['historyRequest']
  readonly retainPresentationPlacement: StudyWorkspace['retainPresentationPlacement']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly isCodebookPaneInput: StudyWorkspace['isCodebookPaneInput']
  readonly holdsOnlyChatsBeyond: MeasurementBorrow['holdsOnlyChatsBeyond']
  readonly replayViewport: StudyWorkspace['replayViewport']
  readonly playback: StudyWorkspace['playback']
  readonly revealPlaybackForEntry: StudyWorkspace['revealPlaybackForEntry']
  recordingRevealedByEntry: StudyWorkspace['recordingRevealedByEntry']
  readonly sealCreatedContextPanelGroup: StudyWorkspace['sealCreatedContextPanelGroup']
  readonly reapplyConfirmedLayout: StudyWorkspace['reapplyConfirmedLayout']
  readonly presentationTransition: StudyWorkspace['presentationTransition']
  readonly enlargedLayoutReceipt: StudyWorkspace['enlargedLayoutReceipt']
  presentationConfirmed: StudyWorkspace['presentationConfirmed']
  readonly presentationReason: StudyWorkspace['presentationReason']
  readonly retireRefusalLines: StudyWorkspace['retireRefusalLines']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  readonly hasSingleContextPane: StudyWorkspace['hasSingleContextPane']
  readonly rememberCreatedContextGroup: StudyWorkspace['rememberCreatedContextGroup']
  readonly hasStudyPaneColumns: StudyWorkspace['hasStudyPaneColumns']
  readonly readStudyPane: StudyWorkspace['readStudyPane']
  readonly errors: StudyWorkspace['errors']
  readonly report: StudyWorkspace['report']
  readonly publish: StudyWorkspace['publish']
  readonly showLearningSummary: StudyWorkspace['showLearningSummary']
  readonly isLearnersOwnReplayEntry: LearningSummaryPlace['isLearnersOwnReplayEntry']
  readonly disposePane: PlacementReport['disposePane']
  readonly forgetUnopenedComposition: StudyWorkspace['forgetUnopenedComposition']
  borrowedSourceAtMeasurement: StudyWorkspace['borrowedSourceAtMeasurement']
}

/**
 * Gives {@link ReaderEntry} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read, write and call the workspace's members by name.
 * @example
 * private readonly readerEntryHost = createReaderEntryHost(this)
 */
export function createReaderEntryHost(
  workspace: StudyWorkspace,
): ReaderEntryHost {
  return {
    focusBorrowCount: (...args) =>
      workspace['preparationKeyboard'].focusBorrowCount(...args),
    prepareSourceColumnOfStandingReplay: (...args): Promise<void> =>
      workspace['prepareSourceColumnOfStandingReplay'](...args),
    get presentationYieldedToLearner() {
      return workspace['presentationYieldedToLearner']
    },
    set presentationYieldedToLearner(value) {
      workspace['presentationYieldedToLearner'] = value
    },
    retainForeignTabFocus: (...args) =>
      workspace['retainForeignTabFocus'](...args),
    measureBeforePanesBesideForeignTab: (...args) =>
      workspace['measureBeforePanesBesideForeignTab'](...args),
    get chatPartKeyboardReturns() {
      return workspace['chatPartKeyboardReturns']
    },
    get learnerWorkedInEditorAtMs() {
      return workspace['learnerWorkedInEditorAtMs']
    },
    returnKeyboardToChatPart: (...args) =>
      workspace['preparationKeyboard'].returnKeyboardToChatPart(...args),
    get lifetime() {
      return workspace['lifetime']
    },
    get closing() {
      return workspace['closing']
    },
    set closing(value) {
      workspace['closing'] = value
    },
    get readerOpenNumber() {
      return workspace['readerOpenNumber']
    },
    reserveSourceEntry: (...args): void =>
      workspace['reserveSourceEntry'](...args),
    get opened() {
      return workspace['opened']
    },
    set opened(value) {
      workspace['opened'] = value
    },
    assertLifetime: (...args): void => workspace['assertLifetime'](...args),
    get liveComposition() {
      return workspace['liveComposition']
    },
    get summaryComposition() {
      return workspace['summaryComposition']
    },
    initialize: (...args): Promise<void> => workspace['initialize'](...args),
    get recordingActive() {
      return workspace['recordingActive']
    },
    waitForRecordingWindow: (...args): Promise<void> =>
      workspace['waitForRecordingWindow'](...args),
    closeLeftoverTabs: (...args) => workspace['closeLeftoverTabs'](...args),
    refreshProgress: (...args): Promise<void> =>
      workspace['refreshProgress'](...args),
    compositionChangeClosesStudyPane: (...args) =>
      workspace['compositionChangeClosesStudyPane'](...args),
    waitForApplicationPreparations: (...args) =>
      workspace['waitForApplicationPreparations'](...args),
    withLayout: (...args) => workspace['withLayout'](...args),
    captureRepositoryLayout: (...args) =>
      workspace['articleLayout'].captureRepositoryLayout(...args),
    installReaders: (...args): void => workspace['installReaders'](...args),
    get app() {
      return workspace['app']
    },
    set app(value) {
      workspace['app'] = value
    },
    prepareApplicationGroup: (...args) =>
      workspace['prepareApplicationGroup'](...args),
    entryPlacesSourceDestination: (...args) =>
      workspace['entryPlacesSourceDestination'](...args),
    closeRunPreviewColumn: (...args): Promise<void> =>
      workspace['closeRunPreviewColumn'](...args),
    giveColumnToShownReplay: (...args): Promise<void> =>
      workspace['giveColumnToShownReplay'](...args),
    createEntryApplication: (...args) =>
      workspace['createEntryApplication'](...args),
    settleInitialApp: (...args): Promise<void> =>
      workspace['settleInitialApp'](...args),
    yieldHiddenRecordingToNewerRun: (...args): void =>
      workspace['yieldHiddenRecordingToNewerRun'](...args),
    changeCompositionForEntry: (...args) =>
      workspace['changeCompositionForEntry'](...args),
    get repositoryLayoutRestored() {
      return workspace['repositoryLayoutRestored']
    },
    get initialAppPlacement() {
      return workspace['initialAppPlacement']
    },
    set initialAppPlacement(value) {
      workspace['initialAppPlacement'] = value
    },
    get repositoryLayoutOrigin() {
      return workspace['repositoryLayoutOrigin']
    },
    revealPane: (...args): void => workspace['revealPane'](...args),
    ensureContext: (...args): void => workspace['ensureContext'](...args),
    releaseSourceEntry: (...args): void =>
      workspace['releaseSourceEntry'](...args),
    currentRecord: (...args) => workspace['currentRecord'](...args),
    get selection() {
      return workspace['selection']
    },
    set selection(value) {
      workspace['selection'] = value
    },
    refresh: (...args): Promise<void> => workspace['refresh'](...args),
    get presentationMode() {
      return workspace['presentationMode']
    },
    get contextPanel() {
      return workspace['contextPanel']
    },
    readMainEditorGrid: (...args) => workspace['readMainEditorGrid'](...args),
    isFeatureSwitchInPlace: (...args) =>
      workspace['isFeatureSwitchInPlace'](...args),
    hasLayoutChangedSinceArticle: (...args) =>
      workspace['hasLayoutChangedSinceArticle'](...args),
    noteLayoutAtFirstOpen: (...args): void =>
      workspace['workspaceClosing'].noteLayoutAtFirstOpen(...args),
    needsInitialPaneReservation: (...args) =>
      workspace['needsInitialPaneReservation'](...args),
    arrange: (...args): Promise<void> => workspace['arrange'](...args),
    get layoutReceipt() {
      return workspace['layoutReceipt']
    },
    set layoutReceipt(value) {
      workspace['layoutReceipt'] = value
    },
    hasRetainedStudyTopology: (...args) =>
      workspace['hasRetainedStudyTopology'](...args),
    sameEditorGroups: (...args) => workspace['sameEditorGroups'](...args),
    sameStudyPanePositions: (...args) =>
      workspace['sameStudyPanePositions'](...args),
    studyPanePositions: (...args) => workspace['studyPanePositions'](...args),
    renderSelection: (...args): Promise<void> =>
      workspace['renderSelection'](...args),
    get loading() {
      return workspace['loading']
    },
    sourceReady: (...args) => workspace['sourceReady'](...args),
    sourceReturnOfEntry: (...args) => workspace['sourceReturnOfEntry'](...args),
    get applicationGroup() {
      return workspace['applicationGroup']
    },
    set applicationGroup(value) {
      workspace['applicationGroup'] = value
    },
    applicationFrontsItsGroup: (...args) =>
      workspace['applicationFrontsItsGroup'](...args),
    arrangeForEntry: (...args): Promise<void> =>
      workspace['arrangeForEntry'](...args),
    get historyRequest() {
      return workspace['historyRequest']
    },
    retainPresentationPlacement: (...args) =>
      workspace['retainPresentationPlacement'](...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    isCodebookPaneInput: (...args) => workspace['isCodebookPaneInput'](...args),
    holdsOnlyChatsBeyond: (...args) =>
      workspace['measurementBorrow'].holdsOnlyChatsBeyond(...args),
    get replayViewport() {
      return workspace['replayViewport']
    },
    get playback() {
      return workspace['playback']
    },
    revealPlaybackForEntry: (...args): void =>
      workspace['revealPlaybackForEntry'](...args),
    get recordingRevealedByEntry() {
      return workspace['recordingRevealedByEntry']
    },
    set recordingRevealedByEntry(value) {
      workspace['recordingRevealedByEntry'] = value
    },
    sealCreatedContextPanelGroup: (...args): void =>
      workspace['sealCreatedContextPanelGroup'](...args),
    reapplyConfirmedLayout: (...args): Promise<void> =>
      workspace['reapplyConfirmedLayout'](...args),
    get presentationTransition() {
      return workspace['presentationTransition']
    },
    get enlargedLayoutReceipt() {
      return workspace['enlargedLayoutReceipt']
    },
    get presentationConfirmed() {
      return workspace['presentationConfirmed']
    },
    set presentationConfirmed(value) {
      workspace['presentationConfirmed'] = value
    },
    get presentationReason() {
      return workspace['presentationReason']
    },
    retireRefusalLines: (...args): void =>
      workspace['retireRefusalLines'](...args),
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    hasSingleContextPane: (...args) =>
      workspace['hasSingleContextPane'](...args),
    rememberCreatedContextGroup: (...args): void =>
      workspace['rememberCreatedContextGroup'](...args),
    hasStudyPaneColumns: (...args) => workspace['hasStudyPaneColumns'](...args),
    readStudyPane: (...args): Promise<void> =>
      workspace['readStudyPane'](...args),
    get errors() {
      return workspace['errors']
    },
    report: (...args): void => workspace['report'](...args),
    publish: (...args): void => workspace['publish'](...args),
    showLearningSummary: (...args): Promise<void> =>
      workspace['showLearningSummary'](...args),
    isLearnersOwnReplayEntry: (...args) =>
      workspace['learningSummaryPlace'].isLearnersOwnReplayEntry(...args),
    disposePane: (...args): void =>
      workspace['placementReport'].disposePane(...args),
    forgetUnopenedComposition: (...args): void =>
      workspace['forgetUnopenedComposition'](...args),
    get borrowedSourceAtMeasurement() {
      return workspace['borrowedSourceAtMeasurement']
    },
    set borrowedSourceAtMeasurement(value) {
      workspace['borrowedSourceAtMeasurement'] = value
    },
  }
}
