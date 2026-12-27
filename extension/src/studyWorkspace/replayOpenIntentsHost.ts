import type { StudyWorkspace } from '../studyWorkspace'

import type { LearningSummaryPlace } from './learningSummaryPlace'
import type { PreparationKeyboard } from './preparationKeyboard'
import type { SavedStudyRemoval } from './savedStudyRemoval'

/**
 * What {@link ReplayOpenIntents} reads and calls on the workspace.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has one setter, for the mark that Run and Debug takes the summary's place on purpose. Built by {@link createReplayOpenIntentsHost}.
 */
export interface ReplayOpenIntentsHost {
  readonly recordingActive: StudyWorkspace['recordingActive']
  readonly selection: Pick<StudyWorkspace['selection'], 'studyId'>
  readonly isSelectedNodeHistory: SavedStudyRemoval['isSelectedNodeHistory']
  readonly replayDebuggers: StudyWorkspace['replayDebuggers']
  readonly summaryView: StudyWorkspace['summaryView']
  readonly summaryHeldFocus: StudyWorkspace['summaryHeldFocus']
  readonly moments: StudyWorkspace['moments']
  readonly momentsReportsKeyboard: StudyWorkspace['momentsReportsKeyboard']
  readonly learnerWorkedInEditorAtMs: StudyWorkspace['learnerWorkedInEditorAtMs']
  readonly watchFrontTabSwitchOfActiveGroup: PreparationKeyboard['watchFrontTabSwitchOfActiveGroup']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly returnKeyboardToSummary: StudyWorkspace['returnKeyboardToSummary']
  isShowingNativeVariables: StudyWorkspace['isShowingNativeVariables']
  readonly tellSummaryCovered: LearningSummaryPlace['tellSummaryCovered']
  readonly renewWidthBesideSummary: StudyWorkspace['renewWidthBesideSummary']
  readonly diagnostics: StudyWorkspace['diagnostics']
  readonly privateRoots: StudyWorkspace['privateRoots']
}

/**
 * Gives {@link ReplayOpenIntents} live access to the workspace members it does not own; called once by the workspace's field initialiser.
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly openIntents = new ReplayOpenIntents(createReplayOpenIntentsHost(this))
 */
export function createReplayOpenIntentsHost(
  workspace: StudyWorkspace,
): ReplayOpenIntentsHost {
  return {
    get recordingActive() {
      return workspace['recordingActive']
    },
    get selection() {
      return workspace['selection']
    },
    isSelectedNodeHistory: (...args) =>
      workspace['savedStudyRemoval'].isSelectedNodeHistory(...args),
    get replayDebuggers() {
      return workspace['replayDebuggers']
    },
    get summaryView() {
      return workspace['summaryView']
    },
    get summaryHeldFocus() {
      return workspace['summaryHeldFocus']
    },
    get moments() {
      return workspace['moments']
    },
    get momentsReportsKeyboard() {
      return workspace['momentsReportsKeyboard']
    },
    get learnerWorkedInEditorAtMs() {
      return workspace['learnerWorkedInEditorAtMs']
    },
    watchFrontTabSwitchOfActiveGroup: () =>
      workspace['preparationKeyboard'].watchFrontTabSwitchOfActiveGroup(),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    returnKeyboardToSummary: (): Promise<void> =>
      workspace['returnKeyboardToSummary'](),
    get isShowingNativeVariables() {
      return workspace['isShowingNativeVariables']
    },
    set isShowingNativeVariables(value) {
      workspace['isShowingNativeVariables'] = value
    },
    tellSummaryCovered: (): void =>
      workspace['learningSummaryPlace'].tellSummaryCovered(),
    renewWidthBesideSummary: (): void => workspace['renewWidthBesideSummary'](),
    get diagnostics() {
      return workspace['diagnostics']
    },
    privateRoots: (...args) => workspace['privateRoots'](...args),
  }
}
