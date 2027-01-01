import type { ProjectLibrary } from '../projectLibrary/projectLibrary'
import type { StudyWorkspace } from '../studyWorkspace'

import type { SavedStudyRemoval } from './savedStudyRemoval'

/** What changed for the Learning Library: a row (a study came, went or got its name), or only what the learner marked as understood, which a row's hover text says. */
export type SavedReplaysChange = 'rows' | 'understanding'

/**
 * What {@link SavedReplays} reads, writes and calls on the workspace whose saved studies it lists.
 *
 * Every member forwards to the live {@link StudyWorkspace} member at call time, as {@link ReplayOpeningHost} does. Built by {@link createSavedReplaysHost}.
 */
export interface SavedReplaysHost {
  catalog: StudyWorkspace['catalog']
  readonly library: StudyWorkspace['library']
  readonly projectLibrary: ProjectLibrary | undefined
  readonly recordings: StudyWorkspace['recordings']
  readonly nodeHistoryRepository: StudyWorkspace['nodeHistoryRepository']
  readonly studyRemoval: SavedStudyRemoval['studyRemoval']
  readonly initialize: StudyWorkspace['initialize']
  readonly listNodeHistoryCatalog: StudyWorkspace['listNodeHistoryCatalog']
  readonly nodeHistoryCatalogFor: SavedStudyRemoval['nodeHistoryCatalogFor']
  readonly unstoppedStudyId: SavedStudyRemoval['unstoppedStudyId']
  readonly obstacleToReload: StudyWorkspace['obstacleToReload']
  /** Whether the window waits for a reload and starts no run until then. */
  isReloadAwaited: boolean
  readonly studyRemovalAvailability: StudyWorkspace['studyRemovalAvailability']
  readonly describeFailure: StudyWorkspace['describeFailure']
  /** Writes the cause of a listing that missed a part, or of a repair that did not help, to Output › Codebook. */
  readonly logFailure: (
    surface: 'library:listing' | 'library:repair',
    cause: string,
  ) => void
  /** The line the Study pane shows of a storage step that failed, free of private paths. */
  readonly storageFailure: () => string | undefined
  readonly publish: StudyWorkspace['publish']
  /** The number of the latest replay entry; a choice that holds another one was overtaken. */
  readonly replayEntryRequest: StudyWorkspace['replayEntryRequest']
  readonly supersedeReplayEntries: StudyWorkspace['supersedeReplayEntries']
  readonly openLearningReplay: StudyWorkspace['openLearningReplay']
  readonly openNodeHistoryFromHost: StudyWorkspace['openNodeHistoryFromHost']
  readonly removeSavedStudy: SavedStudyRemoval['removeSavedStudy']
  readonly action: StudyWorkspace['action']
  /** Tells the Learning Library view that its rows, or only the marks its hover text names, may have changed. */
  readonly changed: (change: SavedReplaysChange) => void
}

/**
 * Builds the {@link SavedReplaysHost} of one workspace; called once, in the field initialiser that builds its {@link SavedReplays}.
 * @param workspace - The workspace whose saved studies are listed.
 * @returns The host.
 * @example readonly savedReplays = new SavedReplays(createSavedReplaysHost(this))
 */
export function createSavedReplaysHost(
  workspace: StudyWorkspace,
): SavedReplaysHost {
  return {
    get catalog() {
      return workspace['catalog']
    },
    set catalog(entries) {
      workspace['catalog'] = entries
    },
    get library() {
      return workspace['library']
    },
    get projectLibrary() {
      return workspace['projectLibrary']
    },
    get recordings() {
      return workspace['recordings']
    },
    get nodeHistoryRepository() {
      return workspace['nodeHistoryRepository']
    },
    get studyRemoval() {
      return workspace['savedStudyRemoval'].studyRemoval
    },
    get replayEntryRequest() {
      return workspace['replayEntryRequest']
    },
    get isReloadAwaited() {
      return workspace['isReloadAwaited']
    },
    set isReloadAwaited(isAwaited) {
      workspace['isReloadAwaited'] = isAwaited
    },
    obstacleToReload: () => workspace['obstacleToReload'](),
    supersedeReplayEntries: () => workspace['supersedeReplayEntries'](),
    initialize: (): Promise<void> => workspace['initialize'](),
    listNodeHistoryCatalog: (...args) =>
      workspace['listNodeHistoryCatalog'](...args),
    nodeHistoryCatalogFor: (...args) =>
      workspace['savedStudyRemoval'].nodeHistoryCatalogFor(...args),
    unstoppedStudyId: () => workspace['savedStudyRemoval'].unstoppedStudyId(),
    studyRemovalAvailability: () => workspace['studyRemovalAvailability'](),
    describeFailure: (...args) => workspace['describeFailure'](...args),
    logFailure: (surface, cause): void =>
      workspace.diagnostics?.log({ surface, cause }),
    storageFailure: () => {
      const line = workspace['errors'].get('archive')
      return line && workspace['withoutPrivateRoots'](line)
    },
    publish: (): void => workspace['publish'](),
    openLearningReplay: (...args) => workspace['openLearningReplay'](...args),
    openNodeHistoryFromHost: (...args): Promise<void> =>
      workspace['openNodeHistoryFromHost'](...args),
    removeSavedStudy: (...args): Promise<void> =>
      workspace['savedStudyRemoval'].removeSavedStudy(...args),
    action: (...args): Promise<void> => workspace['action'](...args),
    changed: (change) => workspace['controls'].savedReplaysChanged?.(change),
  }
}
