import type { StudyWorkspace } from '../studyWorkspace'

/**
 * What {@link PlacementReport} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createPlacementReportHost}.
 */
export interface PlacementReportHost {
  readonly privateRoots: StudyWorkspace['privateRoots']
  readonly placementEvents: StudyWorkspace['placementEvents']
  readonly diagnostics: StudyWorkspace['diagnostics']
  readonly armedSourceShowEcho: StudyWorkspace['armedSourceShowEcho']
  readonly ownEffectAnswers: StudyWorkspace['ownEffectAnswers']
  readonly panesAwaitingFirstReport: StudyWorkspace['panesAwaitingFirstReport']
  readonly isCodebookPaneInput: StudyWorkspace['isCodebookPaneInput']
  readonly isOwnPaneOrSourceTab: StudyWorkspace['isOwnPaneOrSourceTab']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
}

/**
 * Gives {@link PlacementReport} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly placementReport = new PlacementReport(createPlacementReportHost(this))
 */
export function createPlacementReportHost(
  workspace: StudyWorkspace,
): PlacementReportHost {
  return {
    privateRoots: (...args) => workspace['privateRoots'](...args),
    get placementEvents() {
      return workspace['placementEvents']
    },
    get diagnostics() {
      return workspace['diagnostics']
    },
    get armedSourceShowEcho() {
      return workspace['armedSourceShowEcho']
    },
    get ownEffectAnswers() {
      return workspace['ownEffectAnswers']
    },
    get panesAwaitingFirstReport() {
      return workspace['panesAwaitingFirstReport']
    },
    isCodebookPaneInput: (...args) => workspace['isCodebookPaneInput'](...args),
    isOwnPaneOrSourceTab: (...args) =>
      workspace['isOwnPaneOrSourceTab'](...args),
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
  }
}
