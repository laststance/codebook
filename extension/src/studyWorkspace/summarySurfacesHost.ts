import type { StudyWorkspace } from '../studyWorkspace'

/**
 * What {@link SummarySurfaces} reads and calls on the workspace.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createSummarySurfacesHost}.
 */
export interface SummarySurfacesHost {
  readonly context: StudyWorkspace['context']
  readonly app: StudyWorkspace['app']
  readonly awaitedReplay: StudyWorkspace['awaitedReplay']
  readonly summaryComposition: StudyWorkspace['summaryComposition']
  readonly isCursorHost: StudyWorkspace['isCursorHost']
  readonly bindSummarySurface: StudyWorkspace['bindSummarySurface']
  readonly summaryPlaceChanged: StudyWorkspace['summaryPlaceChanged']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly revealPane: StudyWorkspace['revealPane']
  readonly report: StudyWorkspace['report']
  readonly diagnostics: StudyWorkspace['diagnostics']
  readonly privateRoots: StudyWorkspace['privateRoots']
}

/**
 * Gives {@link SummarySurfaces} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly summarySurfaces = new SummarySurfaces(createSummarySurfacesHost(this))
 */
export function createSummarySurfacesHost(
  workspace: StudyWorkspace,
): SummarySurfacesHost {
  return {
    get context() {
      return workspace['context']
    },
    get app() {
      return workspace['app']
    },
    get awaitedReplay() {
      return workspace['awaitedReplay']
    },
    get summaryComposition() {
      return workspace['summaryComposition']
    },
    isCursorHost: (...args) => workspace['isCursorHost'](...args),
    bindSummarySurface: (...args): void =>
      workspace['bindSummarySurface'](...args),
    summaryPlaceChanged: (...args): void =>
      workspace['summaryPlaceChanged'](...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    revealPane: (...args): void => workspace['revealPane'](...args),
    report: (...args): void => workspace['report'](...args),
    get diagnostics() {
      return workspace['diagnostics']
    },
    privateRoots: (...args) => workspace['privateRoots'](...args),
  }
}
