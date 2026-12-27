import type { StudyId } from '../domainTypes'
import type { ResourceContent } from '../resources'

import { describeHistoryHeadline } from './describeHistoryHeadline'
import type { listCitableEvents } from './listCitableEvents'
import { readJsonPage } from './readJsonPage'
import {
  isLearningMaterialSuffix,
  readLearningMaterialResource,
  type HistoryJsonPager,
} from './readLearningMaterialResource'
import { withKnownNodeHistory } from './withKnownNodeHistory'

/** What {@link readHistoryResourceTail} needs of a profile's store. */
type TailStore<Summary> = Parameters<typeof readLearningMaterialResource>[0] & {
  summarize(studyId: StudyId): Promise<Summary | undefined>
}

/**
 * Answers the last two routes of a server or extension history resource: the learning material, and the history's own page with its headline and the profile's verdicts.
 * Called by {@link readServerHistoryResource} and {@link readExtensionHistoryResource} after their events routes did not match.
 * @param input - The store, the study id, the verified history, the URI suffix, how the profile states its verdicts, what a step may cite (asked for the own page only), and an optional masked JSON pager.
 * @returns The resource's first or requested page.
 * @throws `NOT_FOUND` for an id without a history folder.
 * @example await readHistoryResourceTail({ store, studyId, history, suffix: undefined, verdicts: (summary) => ({ saved: summary !== undefined }), citations: (eventsUri) => listCitableEvents(history.entries, citable, eventsUri) })
 */
export async function readHistoryResourceTail<Summary>(input: {
  store: TailStore<Summary>
  studyId: StudyId
  history: Parameters<typeof describeHistoryHeadline>[0]
  suffix: string | undefined
  verdicts: (summary: Summary | undefined) => Record<string, unknown>
  citations: (eventsUri: string) => ReturnType<typeof listCitableEvents>
  pageJson?: HistoryJsonPager
}): Promise<ResourceContent> {
  const { store, studyId, history, suffix } = input
  const pageJson = input.pageJson ?? readJsonPage
  if (suffix !== undefined && isLearningMaterialSuffix(suffix))
    return readLearningMaterialResource(store, studyId, suffix, pageJson)
  const baseUri = `codebook://node-history/${studyId}`
  const summary = await withKnownNodeHistory(store, studyId, () =>
    store.summarize(studyId),
  )
  const eventsUri = `${baseUri}/events`
  return pageJson(
    baseUri,
    {
      ...describeHistoryHeadline(history),
      ...input.verdicts(summary),
      ...input.citations(eventsUri),
      eventsUri,
    },
    suffix,
  )
}
