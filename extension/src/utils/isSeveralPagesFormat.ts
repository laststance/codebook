import {
  GUARDED_VISIT_STUDY_VERSION,
  SEVERAL_PAGES_STUDY_VERSION,
} from '../constants'

/**
 * Says whether a study format keeps a run over several pages.
 * Called by every reader of the fields that such a run adds, and of those it shares with the formats below it.
 * @param studyVersion - The saved study's `version`.
 * @returns `true` for 34 and 35.
 * @example isSeveralPagesFormat(35) // => true
 */
export function isSeveralPagesFormat(studyVersion: number): boolean {
  return (
    studyVersion === SEVERAL_PAGES_STUDY_VERSION ||
    studyVersion === GUARDED_VISIT_STUDY_VERSION
  )
}
