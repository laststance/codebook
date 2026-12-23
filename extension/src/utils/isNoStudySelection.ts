import { NO_STUDY_ITEM_ID } from '../constants'

/**
 * Tells the reader's own selection, while no study is open, from an article: no study stands behind it, so nothing about it can be unavailable.
 * Called by {@link projectConfiguredStudy}, {@link describeStudy} and the reader's Learning outline.
 * @param selection - The selection, or the study that stands for it.
 * @returns `true` for the reader's own item without a study.
 * @example isNoStudySelection({ itemId: 'repository/workspace/overview' }) // => true
 */
export const isNoStudySelection = (selection: object): boolean =>
  'itemId' in selection &&
  selection.itemId === NO_STUDY_ITEM_ID &&
  !('studyId' in selection && selection.studyId)
