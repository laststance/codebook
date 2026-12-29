import type { ObservedPage } from '../configuredStudySchemas'
import type { RetainedStudy } from '../retainedStudySchemas'

import { pagePlaceOf } from './pagePlaceOf'
import { pageWordsOf, type PageWords } from './pageWordsOf'
import { pageRequestsNoteOf } from './projectPauseNames'
import { redirectWordsOf } from './redirectWordsOf'
import { typedSoFarOf } from './typedTextWords'
import { unmetNoteOf } from './unmetNoteOf'

/** How Codebook knows the page of a pause in the project's proxy, where that differs from a pause in the page's own code. */
const GUARD_BASIS_NOTES: Partial<Record<ObservedPage['basis'], string>> = {
  navigation:
    "This request went to the page's address; nothing was answered yet at this moment.",
  route:
    'A request of the server itself for this page passed here; the browser had not asked for it.',
  unconfirmed:
    'Codebook did not observe whether this request was the visit of the page or another one to the same address.',
}

/**
 * Words the page of a pause. One in the project's proxy says how its request is known, and what the visit became: where the application sent the browser, which the page that follows does not show.
 * The redirects are told of the operation's whole visit. At the pause nothing was answered yet, and two requests for one address can get two answers.
 * Called by {@link momentNotesOf}.
 * @example pageOfPause(pauseInProxy, study)?.note // => "This request went to the page's address; nothing was answered yet at this moment. The visit of operation 1 as a whole: /orders answered with status 307 and sent the browser to /sign-in.'
 */
function pageOfPause(
  observation: RetainedStudy['observations'][number],
  study: RetainedStudy,
): PageWords | undefined {
  const { page, execution, operationIndex } = observation
  const words = pageWordsOf(pagePlaceOf(observation))
  if (!page || !words || execution !== 'proxy') return words
  const redirected = redirectWordsOf(
    study.operations?.find(({ index }) => index === operationIndex)?.redirects,
  )
  return {
    ...words,
    note: [
      GUARD_BASIS_NOTES[page.basis] ?? words.note,
      redirected &&
        `The visit of operation ${operationIndex} as a whole: ${redirected}.`,
    ]
      .filter(Boolean)
      .join(' '),
  }
}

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
  const page = pageOfPause(observation, study)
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
