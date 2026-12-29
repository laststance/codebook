import type { RetainedStudy } from '../retainedStudySchemas'

import { pageWordsOf, type PageWords } from './pageWordsOf'
import { pageRequestsNoteOf } from './projectPauseNames'
import { typedSoFarOf } from './typedTextWords'
import { unmetNoteOf } from './unmetNoteOf'

/**
 * Collects what the Study pane says under one moment of a study: the page it belongs to, the page requests observed by it, how much of a typed text the page had received, and what the run went on without there.
 * Called by {@link StudyWorkspace} for each moment it lists, live and saved.
 * @param observation - The moment's observation.
 * @param study - Its study.
 * @returns The words that apply; an empty object for a moment with nothing to say.
 * @example momentNotesOf(study.observations[0]!, study) // => { typedSoFar: 'Operation 1 (Search): the page had received “c” of “cats”, one key every 120 ms.' }
 */
export function momentNotesOf(
  observation: RetainedStudy['observations'][number],
  study: RetainedStudy,
): {
  pageRequestsSentence?: string
  typedSoFar?: string
  unmetSentence?: string
  page?: PageWords
} {
  const page = pageWordsOf(observation.page)
  return {
    // API 1.76: the page of the application, in a run that names pages.
    ...(page && { page }),
    // A format 26/27 study (or format 28 layered over them) names the page requests, or says they were not recorded there.
    ...pageRequestsNoteOf(observation, study),
    // API 1.69: how much of a text typed key by key had arrived.
    ...typedSoFarOf(observation, study),
    // API 1.68: what the run declared and did not get.
    ...unmetNoteOf(observation, study),
  }
}
