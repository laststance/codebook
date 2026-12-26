import { StudyError } from '../errors'

import { drawnFigureOf } from './drawnFigureOf'
import { EXPLAINER_RECORDS_VERSION } from './explainerRecords'
import type { MaskText } from './figureViews'
import type { ExplanationWords } from './placeYourBets'
import type { RecordedStop } from './recordedStops'
import {
  checkedExplainers,
  figuresOfSavedRecords,
  type SavedRecord,
} from './savedExplainers'

/** The figures a learning summary is saved with, and what each shows, for the answer to the chat. */
type AcceptedFigures = {
  records: readonly SavedRecord[]
  drawn: ReturnType<typeof drawnFigureOf>[]
}

/**
 * Decides which figures a learning summary of a browser run is saved with, before its explanation is kept: a browser run saves its summary as often as the chat explains, and each time with every figure it still needs.
 * Called by {@link StudyService.explain}.
 * @param offered - The records the chat sent; undefined when it sent none.
 * @param options.summary - The learning summary the call saves; undefined when it saves none.
 * @param options.earlier - The records of the run's last learning summary.
 * @param options.stopsOf - Reads the run's stops so far ({@link recordedStopsOfStudy}); asked only when there is a figure.
 * @param options.maskText - What hides a secret of the learner in the answer to the chat ({@link MaskText}).
 * @returns The records offered, or the earlier ones when the call leaves the field out; undefined for none.
 * @throws `INVALID_REFERENCE` for figures without a summary, and the refusal of a record that does not fit the recording ({@link checkedExplainers}); nothing is saved then.
 * @example figuresOfSummary(undefined, { summary, earlier: records, stopsOf, maskText })?.records // => records
 * @example figuresOfSummary([], { summary, earlier: records, stopsOf, maskText }) // => undefined
 */
export function figuresOfSummary(
  offered: readonly SavedRecord[] | undefined,
  {
    summary,
    earlier = [],
    stopsOf,
    maskText,
  }: {
    summary: ExplanationWords | undefined
    earlier: readonly SavedRecord[] | undefined
    stopsOf: () => readonly RecordedStop[]
    maskText: MaskText
  },
): AcceptedFigures | undefined {
  if (summary === undefined && offered !== undefined)
    throw new StudyError(
      'INVALID_REFERENCE',
      'Figures (explainers) belong to a learning summary, and this call has none.',
      'Nothing was saved.',
      'Send learningSummary and explainers in one call.',
    )
  const records = offered ?? earlier
  if (summary === undefined || records.length === 0) return undefined
  const stops = stopsOf()
  if (offered)
    checkedExplainers(offered, stops, {
      version: EXPLAINER_RECORDS_VERSION,
      records: earlier,
    })
  return {
    records,
    drawn: figuresOfSavedRecords(records, stops).map((figure) =>
      drawnFigureOf(figure, maskText, summary),
    ),
  }
}
