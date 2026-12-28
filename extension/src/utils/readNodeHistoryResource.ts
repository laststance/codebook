import type { StudyId } from '../domainTypes'
import { StudyError } from '../errors'
import type { ResolvedNodeHistory } from '../nodeHistoryRepository'
import type { NodeHistorySummary } from '../nodeHistorySummary'
import type { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { citationsOfHistory } from '../replayFigures/citationsOfHistory'
import { withFigureRecords } from '../replayFigures/withFigureRecords'
import type { ResourceContent } from '../resources'
import type { StudyService } from '../service'

import { readBashScriptHistoryResource } from './readBashScriptHistoryResource'
import { readExtensionHistoryResource } from './readExtensionHistoryResource'
import { readMaskedJsonPage } from './readMaskedJsonPage'
import { createHistoryJsonPager } from './readNodeRunHistoryResource'
import { readPhpTestHistoryResource } from './readPhpTestHistoryResource'
import { readRustBinHistoryResource } from './readRustBinHistoryResource'
import { readRustTestHistoryResource } from './readRustTestHistoryResource'
import { readScriptHistoryResource } from './readScriptHistoryResource'
import { readServerHistoryResource } from './readServerHistoryResource'
import { readSwiftTestHistoryResource } from './readSwiftTestHistoryResource'
import {
  readTestEntryDetail,
  readTestEventsPage,
} from './readTestHistoryEvents'
import { withKnownNodeHistory } from './withKnownNodeHistory'

/** The address of the list of histories, with the page that is read. The catalog pages like every other JSON resource, so its returned page URIs must route back here. */
const CATALOG_ADDRESS =
  /^codebook:\/\/node-history(?:\/(pages\/[a-f0-9]{64}\/\d+))?$/

/** The address of one history and of its parts: its events, one event, its learning material, a page of any of them. */
const HISTORY_ADDRESS =
  /^codebook:\/\/node-history\/([0-9a-f-]{36}_[0-9a-f-]{36})(?:\/(events(?:\/through\/\d+)?(?:\/pages\/[a-f0-9]{64}\/\d+)?|events\/\d+(?:\/debugger-snapshot)?(?:\/pages\/[a-f0-9]{64}\/\d+)?|learning-material(?:\/pages\/[a-f0-9]{64}\/\d+)?|pages\/[a-f0-9]{64}\/\d+))?$/

/** The histories whose profile has a resource module of its own; a test history is read by {@link readOneHistory} itself. */
type OwnHistoryProfile = Exclude<ResolvedNodeHistory['profile'], 'node-test'>
/** The store of each such profile. */
type OwnHistoryStores = {
  [Profile in OwnHistoryProfile]: Extract<
    ResolvedNodeHistory,
    { profile: Profile }
  >['store']
}

/** The resource module of each profile: lean events, per-entry detail and the verdicts. */
const OWN_HISTORY_READERS: {
  [Profile in OwnHistoryProfile]: (
    store: OwnHistoryStores[Profile],
    studyId: StudyId,
    suffix: string | undefined,
    service: StudyService,
  ) => Promise<ResourceContent>
} = {
  'node-server': readServerHistoryResource,
  'chrome-extension': readExtensionHistoryResource,
  'node-script': readScriptHistoryResource,
  'rust-test': readRustTestHistoryResource,
  'rust-bin': readRustBinHistoryResource,
  'swift-test': readSwiftTestHistoryResource,
  'bash-script': readBashScriptHistoryResource,
  'php-test': readPhpTestHistoryResource,
}

/**
 * Starts the read of a node-history resource whose profile has a resource module of its own.
 * Called by {@link readOneHistory} for a `codebook://node-history/<study id>` URI.
 * @param service - The window's service.
 * @param resolved - The store that holds the study, with its profile.
 * @param studyId - The history's study id.
 * @param suffix - The URI's part after the study id (`events`, `learning`, an entry's detail), or `undefined` for the history itself.
 * @returns The read under way.
 * @example readOwnProfileHistoryResource(service, { profile: 'rust-test', store }, studyId, 'events') // => a promise of the history's lean events page
 */
function readOwnProfileHistoryResource<Profile extends OwnHistoryProfile>(
  service: StudyService,
  resolved: {
    [Own in Profile]: { profile: Own; store: OwnHistoryStores[Own] }
  }[Profile],
  studyId: StudyId,
  suffix: string | undefined,
): Promise<ResourceContent> {
  return OWN_HISTORY_READERS[resolved.profile](
    resolved.store,
    studyId,
    suffix,
    service,
  )
}

/** Gives the workspace's test history store, which every read of a history needs. @throws `NOT_FOUND` for a workspace without one. @example historyStoreOf(service) */
function historyStoreOf(service: StudyService): NodeTestHistoryStore {
  if (!service.nodeHistoryStore)
    throw new StudyError(
      'NOT_FOUND',
      'Node history storage is unavailable for this workspace.',
    )
  return service.nodeHistoryStore
}

/**
 * Lists every history with its addresses; called by {@link readNodeHistoryResource}.
 * @param service - The service that owns the stores.
 * @param page - The page of the list, or `undefined` for its first.
 * @returns The page.
 * @example await readHistoryCatalog(service, undefined)
 */
async function readHistoryCatalog(
  service: StudyService,
  page: string | undefined,
): Promise<ResourceContent> {
  const store = historyStoreOf(service)
  // The repository lists test, server, extension and script histories together; a service without one lists its test store.
  const histories: NodeHistorySummary[] = service.nodeHistoryRepository
    ? await service.nodeHistoryRepository.list()
    : await store.list()
  return readMaskedJsonPage(
    service,
    'codebook://node-history',
    histories.map((history) => ({
      ...history,
      historyUri: `codebook://node-history/${history.studyId}`,
      eventsUri: `codebook://node-history/${history.studyId}/events`,
      learningMaterialUri: `codebook://node-history/${history.studyId}/learning-material`,
    })),
    page,
  )
}

/**
 * Reads what the chat saved for a test history; called by {@link readTestHistory}.
 * @param service - The service that owns the store.
 * @param store - The test history store.
 * @param studyId - The history's study id.
 * @param page - The page of the material, or `undefined` for its first.
 * @returns The page; a history without material answers revision 0, which the first save expects.
 * @example await readTestLearningMaterial(service, store, studyId, undefined)
 */
async function readTestLearningMaterial(
  service: StudyService,
  store: NodeTestHistoryStore,
  studyId: StudyId,
  page: string | undefined,
): Promise<ResourceContent> {
  // A step whose cited stop the seal withdrew after it was saved is named in withdrawnCitations, not refused: the agent needs this revision as the next save's expectedRevision (F3).
  const material = await withKnownNodeHistory(store, studyId, () =>
    withFigureRecords(store, studyId, () =>
      store.readLearningMaterialWithWithdrawals(studyId),
    ),
  )
  const data = material ?? {
    studyId,
    revision: 0,
    status: 'not-saved',
    content: undefined,
  }
  return readMaskedJsonPage(
    service,
    `codebook://node-history/${studyId}/learning-material`,
    data,
    page,
  )
}

/**
 * Reads what a test run left: the history itself, its lean events, one whole event or its learning material; called by {@link readOneHistory}.
 * @param service - The service that owns the store.
 * @param store - The test history store.
 * @param studyId - The history's study id.
 * @param suffix - The address after the study id, or `undefined` for the history itself.
 * @returns The page that was asked for.
 * @throws `NOT_FOUND` for an event no address names, and what {@link withKnownNodeHistory} throws for an unknown history.
 * @example await readTestHistory(service, store, studyId, 'events/2') // the whole second event
 */
async function readTestHistory(
  service: StudyService,
  store: NodeTestHistoryStore,
  studyId: StudyId,
  suffix: string | undefined,
): Promise<ResourceContent> {
  const route = suffix ?? ''
  // A test history has no pinned `through` prefix: that route answers as any unknown resource.
  if (route.startsWith('events/through/'))
    throw new StudyError('NOT_FOUND', 'Unknown resource.')
  // Bound before the history is read, so the learner's secrets are masked in every page before it is cut and hashed.
  const pageJson = createHistoryJsonPager(service)
  // An unknown id, or a history removed while or right after it is read, is a reference to correct, not a failed study operation (Cycle 0052 tasks 60, 75, 95); each read below is checked the same way.
  const history = await withKnownNodeHistory(store, studyId, () =>
    store.read(studyId),
  )
  const baseUri = `codebook://node-history/${studyId}`
  // The events list is lean (a stop's source text and snapshot stay out); one entry's whole detail is its own resource.
  const events = /^events(?:\/(pages\/[a-f0-9]{64}\/\d+))?$/.exec(route)
  if (events)
    return readTestEventsPage(baseUri, history.entries, events[1], pageJson)
  if (route.startsWith('events/')) {
    // Only the canonical sequence (no leading zero) names an entry, so `events/007` cannot alias `events/7`; any other events route answers as an unknown resource.
    const detail =
      /^events\/(0|[1-9]\d*)(\/debugger-snapshot)?(\/pages\/[a-f0-9]{64}\/\d+)?$/.exec(
        route,
      )
    // A digit run beyond 2^53 loses precision as a Number, so it is refused too.
    if (!detail || !Number.isSafeInteger(Number(detail[1])))
      throw new StudyError('NOT_FOUND', 'Unknown resource.')
    return readTestEntryDetail(
      baseUri,
      history,
      Number(detail[1]),
      detail[2] !== undefined,
      detail[3]?.slice(1),
      pageJson,
    )
  }
  const material = /^learning-material(?:\/(pages\/.*))?$/.exec(route)
  if (material)
    return readTestLearningMaterial(service, store, studyId, material[1])
  // The result and the learning coverage come from the store's one summary, which Saved studies and Save read too (Design 13); only the history's own page needs them, not its events or learning material pages (F14).
  const summary = await withKnownNodeHistory(store, studyId, () =>
    store.summarize(studyId),
  )
  return readMaskedJsonPage(
    service,
    baseUri,
    {
      header: history.header,
      status: history.status,
      reason: history.reason,
      seal: history.seal,
      entryCount: history.entries.length,
      testResult: summary?.testResult ?? 'none',
      learningCoverage: summary?.learningCoverage ?? 'none',
      learningMissing: summary?.learningMissing ?? [],
      captureMissing: summary?.captureMissing ?? [],
      ...citationsOfHistory(
        history.entries,
        store.citableEventsOf(history),
        `${baseUri}/events`,
      ),
      eventsUri: `${baseUri}/events`,
    },
    suffix,
  )
}

/**
 * Reads one history, or a part of it, from the store that holds it; called by {@link readNodeHistoryResource}.
 * @param service - The service that owns the stores.
 * @param studyId - The history's study id.
 * @param suffix - The address after the study id, or `undefined` for the history itself.
 * @returns The page that was asked for.
 * @example await readOneHistory(service, studyId, 'events')
 */
async function readOneHistory(
  service: StudyService,
  studyId: StudyId,
  suffix: string | undefined,
): Promise<ResourceContent> {
  const store = historyStoreOf(service)
  // A run that has just ended may still write its last entries.
  await service.settleHistoryOf(studyId)
  // A server, extension, script or Rust test history reads through its own resource module.
  const resolved = service.nodeHistoryRepository?.resolve(studyId)
  return resolved && resolved.profile !== 'node-test'
    ? readOwnProfileHistoryResource(service, resolved, studyId, suffix)
    : readTestHistory(service, store, studyId, suffix)
}

/**
 * Reads a `codebook://node-history` address: the list of the workspace's histories, or one of them. Called by {@link readResource}.
 * @param service - The service that owns the stores.
 * @param uri - Any address.
 * @returns The read under way; `undefined` for an address that names no history.
 * @example readNodeHistoryResource(service, 'codebook://help/studies') // => undefined
 */
export function readNodeHistoryResource(
  service: StudyService,
  uri: string,
): Promise<ResourceContent> | undefined {
  const catalog = CATALOG_ADDRESS.exec(uri)
  if (catalog) return readHistoryCatalog(service, catalog[1])
  const history = HISTORY_ADDRESS.exec(uri)
  return history?.[1] === undefined
    ? undefined
    : readOneHistory(service, history[1], history[2])
}
