import type { StudyWorkspace } from '../studyWorkspace'

import type { SummarySurfaces } from './summarySurfaces'

/**
 * What {@link LearningSummaryPlace} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createLearningSummaryPlaceHost}.
 */
export interface LearningSummaryPlaceHost {
  readonly isCursorHost: StudyWorkspace['isCursorHost']
  readonly summaryView: StudyWorkspace['summaryView']
  readonly isSummaryInApplicationPane: SummarySurfaces['isInApplicationPane']
  readonly moments: StudyWorkspace['moments']
  readonly context: StudyWorkspace['context']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly diagnostics: StudyWorkspace['diagnostics']
  readonly privateRoots: StudyWorkspace['privateRoots']
  readonly report: StudyWorkspace['report']
  readonly moveLearningSummary: StudyWorkspace['moveLearningSummary']
  readonly replayDebuggers: StudyWorkspace['replayDebuggers']
  readonly closing: StudyWorkspace['closing']
  readonly disposed: StudyWorkspace['disposed']
}

/**
 * Gives {@link LearningSummaryPlace} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly learningSummaryPlace = new LearningSummaryPlace(createLearningSummaryPlaceHost(this))
 */
export function createLearningSummaryPlaceHost(
  workspace: StudyWorkspace,
): LearningSummaryPlaceHost {
  return {
    isCursorHost: (...args) => workspace['isCursorHost'](...args),
    isSummaryInApplicationPane: () =>
      workspace['summarySurfaces'].isInApplicationPane(),
    get summaryView() {
      return workspace['summaryView']
    },
    get moments() {
      return workspace['moments']
    },
    get context() {
      return workspace['context']
    },
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    get diagnostics() {
      return workspace['diagnostics']
    },
    privateRoots: (...args) => workspace['privateRoots'](...args),
    report: (...args): void => workspace['report'](...args),
    moveLearningSummary: (...args): Promise<void> =>
      workspace['moveLearningSummary'](...args),
    get replayDebuggers() {
      return workspace['replayDebuggers']
    },
    get closing() {
      return workspace['closing']
    },
    get disposed() {
      return workspace['disposed']
    },
  }
}
