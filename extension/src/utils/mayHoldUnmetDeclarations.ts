import {
  TYPED_TEXT_STUDY_VERSION,
  UNMET_DECLARATION_STUDY_VERSION,
} from '../constants'

/**
 * Says whether a study format may hold what a run declared and did not get: format 31, which a study takes with the first such fact and keeps, and format 32 (a text typed key by key), which keeps every field and rule of format 31 and may hold none.
 * Called wherever a reader or the writer applies a format 31 rule.
 * @param studyVersion - The study's saved format.
 * @returns `true` for 31 and 32.
 * @example mayHoldUnmetDeclarations(32) // => true
 */
export function mayHoldUnmetDeclarations(studyVersion: number): boolean {
  return (
    studyVersion === UNMET_DECLARATION_STUDY_VERSION ||
    studyVersion === TYPED_TEXT_STUDY_VERSION
  )
}
