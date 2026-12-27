import type { StudyId } from '../domainTypes'
import type { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { withFigureRecords } from '../replayFigures/withFigureRecords'
import type { ResourceContent } from '../resources'

import { readJsonPage } from './readJsonPage'
import { withKnownNodeHistory } from './withKnownNodeHistory'

/** Pages one JSON resource value (masked via `readMaskedJsonPage` when served through `StudyService`, or `readJsonPage` in direct store tests). */
export type HistoryJsonPager = (
  baseUri: string,
  value: unknown,
  page?: string,
) => ResourceContent

/**
 * Tells whether a history resource suffix names the learning material, with or without a page cursor.
 * @param suffix - What follows the history id in the URI.
 * @returns `true` for `learning-material` and `learning-material/pages/…`.
 * @example isLearningMaterialSuffix('learning-material') // => true
 */
export function isLearningMaterialSuffix(suffix: string | undefined): boolean {
  return (
    suffix === 'learning-material' ||
    Boolean(suffix?.startsWith('learning-material/pages/'))
  )
}

/**
 * Answers the learning-material resource of a server or extension history: the saved material with the records of its figures ({@link withFigureRecords}), or revision 0 with `not-saved` before the first save.
 * Called by the server and the extension history readers for a suffix {@link isLearningMaterialSuffix} accepts.
 * @param store - The profile's store.
 * @param studyId - The history's study id.
 * @param suffix - The `learning-material` suffix, with its optional page cursor.
 * @param pageJson - Pager used to mask and slice the JSON payload (defaults to {@link readJsonPage}).
 * @returns The material's first or requested page.
 * @throws `NOT_FOUND` for an id without a history folder.
 * @example await readLearningMaterialResource(store, studyId, 'learning-material')
 */
export async function readLearningMaterialResource(
  store: Pick<
    NodeTestHistoryStore,
    'holdsHistoryFolder' | 'readSavedExplainers'
  > & {
    readLearningMaterial(
      studyId: StudyId,
    ): Promise<{ revision: number } | undefined>
  },
  studyId: StudyId,
  suffix: string,
  pageJson: HistoryJsonPager = readJsonPage,
): Promise<ResourceContent> {
  const material = await withKnownNodeHistory(store, studyId, () =>
    withFigureRecords(store, studyId, () =>
      store.readLearningMaterial(studyId),
    ),
  )
  return pageJson(
    `codebook://node-history/${studyId}/learning-material`,
    material ?? {
      studyId,
      revision: 0,
      status: 'not-saved',
      content: undefined,
    },
    suffix.startsWith('learning-material/pages/')
      ? suffix.slice('learning-material/'.length)
      : undefined,
  )
}
