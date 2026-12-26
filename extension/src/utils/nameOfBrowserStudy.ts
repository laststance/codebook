import type { RetainedStudy } from '../retainedStudySchemas'

import { savedReplayLabel } from './savedReplayLabel'

/**
 * Names a browser study by its archive: the title or the question of its learning summary, else its article's title, else the source file it studied. The learner's lists ({@link SavedReplays}) and the library a chat reads ({@link readLibraryPage}) call it, so both know a study by the same name.
 * @param study - The validated archive, of any format that opens.
 * @returns The label and the question, as far as the archive holds them.
 * @example nameOfBrowserStudy(study) // => { label: 'Adding an invoice', question: 'How is an invoice added?' }
 */
export function nameOfBrowserStudy(
  study: Pick<
    RetainedStudy,
    'learningSummary' | 'descriptor' | 'configuration'
  >,
): { label?: string; question?: string } {
  const summary = study.learningSummary?.content
  return {
    label: savedReplayLabel([
      summary?.title,
      summary?.question,
      study.descriptor?.nodeTitle,
      study.configuration.source.path,
    ]),
    question: summary?.question,
  }
}
