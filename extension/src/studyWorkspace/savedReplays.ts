import { homedir } from 'node:os'
import { basename } from 'node:path'

import {
  MOVED_REPLAYS_NOT_CHECKED_MESSAGE,
  MOVED_REPLAYS_NOT_READABLE_MESSAGE,
  MOVED_REPLAYS_NOT_SHOWN_MESSAGE,
  SAVED_REPLAY_GONE_MESSAGE,
  SAVED_REPLAY_NOT_REPAIRED_MESSAGE,
  SAVED_REPLAY_RECORDING_MESSAGE,
  SAVED_REPLAY_UNREADABLE_MESSAGE,
  SAVED_REPLAY_WITHOUT_RECORDING_MESSAGE,
  SAVED_STUDY_NAMES_WAIT_MS,
} from '../constants'
import type { StudyId } from '../domainTypes'
import {
  NODE_HISTORY_PROFILES,
  type NodeHistoryProfile,
} from '../nodeHistoryRepository'
import type { NodeHistorySummary } from '../nodeHistorySummary'
import type { MovedProject } from '../projectLibrary/findMovedProject'
import type { AnswerOutcome } from '../projectLibrary/projectLibrary'
import type { RecordingCatalogEntry } from '../recordingSchemas'
import type { RetainedStudy } from '../retainedStudySchemas'
import type { StudyCatalogEntry } from '../studySchemas'
import { STUDY_UI_OPTIONS } from '../ui/constants'
import type { StudyRemovalView } from '../ui/studyHtml'
import { describeBrowserCapture } from '../utils/describeBrowserCapture'
import { describeHistoryReplayRow } from '../utils/describeHistoryReplayRow'
import { describeLibraryReadFailure } from '../utils/describeLibraryReadFailure'
import { describeRunGaps } from '../utils/describeRunGaps'
import {
  describeSavedReplay,
  type SavedReplayFacts,
  type UnderstandingMarks,
} from '../utils/describeSavedReplay'
import { explainedStopsOf } from '../utils/explainedStopsOf'
import { isDeclaredResultNotSeen } from '../utils/isDeclaredResultNotSeen'
import { isFromNewerCodebook } from '../utils/isFromNewerCodebook'
import type { LibraryListSource } from '../utils/learningLibraryView'
import { nameOfBrowserStudy } from '../utils/nameOfBrowserStudy'
import { savedReplayKind } from '../utils/savedReplayKind'
import { savedReplayLabel } from '../utils/savedReplayLabel'
import { hashSteps, stepUnderstandingState } from '../utils/stepUnderstanding'
import { withHomeFolderShown } from '../utils/withHomeFolderShown'

import type { SavedReplaysHost } from './savedReplaysHost'
import { SavedStudyNames, type SavedStudyName } from './savedStudyNames'
import type { StepDecisionStore } from './stepUnderstandingSessions'

/** One saved study as the Learning Library and the Quick Pick of saved replays list it. */
export type SavedReplay = {
  /** Names the row across refreshes: the profile (or `browser`) and the study id, so two profiles that share an id stay two rows. */
  key: string
  studyId: StudyId
  /** The history profile; absent for a browser study. */
  profile?: NodeHistoryProfile
  /** What the learner recognizes it by ({@link savedReplayLabel}). */
  label: string
  /** The learner's whole question, once it is known. */
  question?: string
  kind: string
  savedAt: string
  /** Changes whenever the study is saved or explained again, so a list reads its hover text anew although the row looks the same. */
  version: string
  /** `recording` while its run is still being recorded, `unopenable` when nothing here can open it. */
  state: 'openable' | 'recording' | 'unopenable'
  /** Why it does not open; present unless `openable`. */
  reason?: string
  /** Whether Retry storage / refresh may repair its catalog file. */
  isRepairable: boolean
  /** Whether Codebook may move it to the Trash. */
  isRemovable: boolean
}

/** Replays that may be the opened folder's, as the learner is asked about them. */
export type MovedReplays = {
  /** Names the library they lie in; an answer gives it back. */
  key: string
  /** The name its folder had. */
  name: string
  /** Where the folder was that used them last, with the home folder as `~`. */
  place: string
  /** Why the learner is asked ({@link MovedProject.reason}). */
  reason: MovedProject['reason']
}

/** Says why an answer about moved replays was not taken. @returns Nothing for one that was. */
function sentenceOfAnswer(
  outcome: AnswerOutcome | undefined,
): string | undefined {
  if (outcome === 'done') return undefined
  if (outcome === 'unchecked') return MOVED_REPLAYS_NOT_CHECKED_MESSAGE
  return outcome === 'unreadable'
    ? MOVED_REPLAYS_NOT_READABLE_MESSAGE
    : MOVED_REPLAYS_NOT_SHOWN_MESSAGE
}

/** The saved studies of the workspace, the newest first. */
export type SavedReplayList = {
  replays: readonly SavedReplay[]
  /** Replays that were likely saved in this project at a place it no longer has; looked for only where none is listed. */
  moved?: MovedReplays
  /** Why a part of the storage could not be read; the replays are then those that could. */
  failure?: string
}

/** Names a row: its profile, or `browser`, and its study id. @example keyOf('a_b', 'rust-test') // => 'rust-test:a_b' */
function keyOf(studyId: StudyId, profile?: NodeHistoryProfile): string {
  return `${profile ?? 'browser'}:${studyId}`
}

/**
 * Words how a browser run ended, as the Study pane does: a run that went to its end without its declared result did not fail.
 * @param study - The validated archive.
 * @returns The outcome's word.
 * @example outcomeWordsOf(studyWithoutResult) // => 'declared result not seen'
 */
function outcomeWordsOf(study: RetainedStudy): string {
  return 'operations' in study && isDeclaredResultNotSeen(study)
    ? 'declared result not seen'
    : study.finalOutcome
}

/**
 * Reads from a browser study what its hover text says beside the outcome: its question, what the run went on without, and how many stops the chat explained.
 * Called by {@link SavedReplays.details} for a study that could be read.
 * @param study - The validated archive.
 * @returns The question, absent without a saved summary; the gaps, absent for a run without any; and the stops: one counts as explained when an explanation or a step of the summary cites it.
 * @example studyFactsOf(study) // => { gaps: 'Went on without 1 declared stop', stops: { total: 2, explained: 1 } }
 */
function studyFactsOf(
  study: RetainedStudy,
): Pick<SavedReplayFacts, 'question' | 'gaps' | 'stops'> {
  const summary = study.learningSummary?.content
  const cited = new Set(
    summary?.steps.flatMap(({ reference }) =>
      reference && 'snapshotUri' in reference ? [reference.snapshotUri] : [],
    ),
  )
  return {
    ...(summary ? { question: summary.question } : {}),
    gaps: describeRunGaps(study),
    stops: {
      total: study.observations.length,
      explained: study.observations.filter(
        ({ snapshotUri, interpretations }) =>
          interpretations.length > 0 || cited.has(snapshotUri),
      ).length,
    },
  }
}

/** The newest first, as the Saved studies list has them. */
function newestFirst(
  left: { savedAt: string },
  right: { savedAt: string },
): number {
  return right.savedAt.localeCompare(left.savedAt)
}

/**
 * Names a history by what its summary holds: its title, its question, or for a test replay the test; {@link SavedReplays} puts the name of a test replay's learning material before it.
 * @param history - The summary as the workspace lists it.
 * @returns The label; `undefined` for words that hold no visible character.
 * @example nameOfHistory(testSummary) // => 'job scheduler › runs a delayed job'
 */
function nameOfHistory(history: NodeHistorySummary): string | undefined {
  return history.profile === 'node-test'
    ? savedReplayLabel([history.testTitles?.join(' › '), history.testFile])
    : savedReplayLabel([history.title, history.question])
}

/**
 * Says whether Retry storage / refresh may repair the catalog file of a browser study that does not open, by the rule the Study pane offers Repair saved study with.
 * @param entry - The catalog entry.
 * @returns `true` for a stale or missing catalog file; `false` for a study that opens, one of another format, and what is left of a removed one.
 * @example isRepairable(staleEntry) // => true
 */
function isRepairable(entry: StudyCatalogEntry): boolean {
  return (
    entry.metadata === 'unavailable' &&
    entry.format !== 'newer' &&
    Boolean(entry.reason)
  )
}

/**
 * Words the row of a browser study that cannot be opened; {@link SavedReplays} makes the row of it.
 * @param entry - The catalog entry, whose study does not open.
 * @param trash - Which of the Study pane's notes is true here: a window without a Trash deletes nothing.
 * @returns The label for a study whose archive gives no name, the reason a click tells, and whether the row offers Repair Saved Study.
 * @example brokenStudyWords(newerEntry, 'withTrash').label // => 'Saved by a newer Codebook; kept as it is'
 */
function brokenStudyWords(
  entry: StudyCatalogEntry,
  trash: 'withTrash' | 'withoutTrash',
): Required<Pick<SavedReplay, 'label' | 'reason' | 'isRepairable'>> {
  const { repairable, unopenable } = STUDY_UI_OPTIONS.studyNotes
  return isRepairable(entry)
    ? {
        label: savedReplayKind(undefined),
        reason: repairable[trash],
        isRepairable: true,
      }
    : {
        label: entry.outcome,
        reason: entry.reason ?? unopenable[trash],
        isRepairable: false,
      }
}

/**
 * Lists the saved studies of one Study workspace for the Learning Library, names them, and opens or removes the one the learner chose through the workspace's own routes.
 *
 * It keeps no list of its own: the rows are made of the workspace's catalogs at each call. Only the names that no catalog holds are kept here ({@link SavedStudyNames}).
 *
 * @example
 * const { replays, failure } = await workspace.savedReplays.list('disk')
 * await workspace.savedReplays.open(replays[0].key)
 */
export class SavedReplays {
  private readonly names = new SavedStudyNames(() => {
    if (this.isDisposed) return
    this.host.publish()
    this.host.changed('rows')
  })
  /** Whether a view shows the list, so its names are worth reading; a window that never shows one reads no archive for it. */
  private areNamesWanted = false
  /** Why the last listing from disk missed a part. */
  private listFailure: string | undefined
  /** Whether the workspace listed its studies by itself after a listing here missed a part (as Retry storage / refresh does): the next read asks the storage whether the cause is gone. */
  private isFailureStale = false
  /** The browser studies that had no recording at the last listing from disk; one saved since then is not judged. */
  private withoutRecording: ReadonlySet<StudyId> = new Set()
  /** Whether the workspace is gone: a list or a name that arrives afterwards has nobody to be told. */
  private isDisposed = false
  /** The learner's *Show them here* that is being carried out. */
  private showingMoved: Promise<string | undefined> | undefined
  /** How many listings of this class run; the workspace's notes of them are its own echo. */
  private ownListings = 0

  /** @param host - The workspace's catalogs, stores and routes. */
  constructor(private readonly host: SavedReplaysHost) {}

  /**
   * Gives the entries of the Study pane's Saved studies list, with the Learning Library's label where the row's own words do not start with it; called for every Study message.
   * @returns The browser studies and the histories, the newest first.
   * @example savedReplays.entries()[0]?.label // => 'Adding an order'
   */
  entries(): StudyCatalogEntry[] {
    return [
      ...this.host.catalog.map((entry) => this.labelled(entry)),
      ...this.histories().map((history) => this.entryOfHistory(history)),
    ].sort(newestFirst)
  }

  /**
   * Adds the Learning Library's label to a browser study's entry once its name is known; the Saved studies list and the delete dialog show it.
   * @param entry - The catalog entry.
   * @returns The entry with its label, or as it was.
   * @example savedStudyIdentityLine(savedReplays.labelled(entry)) // => 'Adding an order · Repository browser study · …'
   */
  labelled(entry: StudyCatalogEntry): StudyCatalogEntry {
    const label = this.names.nameOf(keyOf(entry.id))?.label
    return label ? { ...entry, label } : entry
  }

  /**
   * Makes the Saved studies entry of a history; also the delete dialog names the replay by it.
   * @param history - The history's summary, free of controls.
   * @returns The entry. A test replay's has a label; the words of every other kind start with the title or the question already.
   * @example savedReplays.entryOfHistory(testSummary).label // => 'runs a delayed job'
   */
  entryOfHistory(history: NodeHistorySummary): StudyCatalogEntry {
    const label =
      history.profile === 'node-test' ? this.labelOfHistory(history) : undefined
    return {
      id: history.studyId,
      savedAt: history.createdAt,
      profile: history.profile,
      // Server, script, Rust test and Extension replays share the test replay's row format: all open through the Node history reader, told apart by `profile`.
      format: 'node-test-history',
      outcome: describeHistoryReplayRow(history),
      metadata:
        history.verification === 'verified' ? 'validated' : 'unavailable',
      ...(label ? { label } : {}),
      ...(history.reason ? { reason: history.reason } : {}),
      ...(isFromNewerCodebook(history) ? { isFromNewerCodebook: true } : {}),
    }
  }

  /**
   * Lists the saved studies; called by the Learning Library view and the Quick Pick.
   * @param source - `disk` reads the storage again, so a study another window saved or deleted shows; `memory` takes the workspace's lists as they are.
   * @returns The rows, and why a part is missing. It does not reject for a storage that cannot be read.
   * @example (await savedReplays.list('disk')).replays[0]?.label // => 'Adding an order'
   */
  async list(source: LibraryListSource): Promise<SavedReplayList> {
    try {
      await this.host.initialize()
      if (source === 'disk' || this.isFailureStale) await this.listFromDisk()
    } catch (error) {
      this.listFailure = this.tellListFailure(error)
    }
    this.wantNames()
    const moved =
      this.listFailure || this.rows().length
        ? undefined
        : await this.movedReplays(source)
    return {
      replays: this.rows(),
      ...(moved ? { moved } : {}),
      ...(this.listFailure ? { failure: this.listFailure } : {}),
    }
  }

  /** Looks for replays of this project that lie in the library of another folder: anew at a reading of the storage, and once more when a slow search ends with a find. A search that fails finds none and is written to Output › Codebook. */
  private async movedReplays(
    source: LibraryListSource,
  ): Promise<MovedReplays | undefined> {
    const { projectLibrary } = this.host
    const tellLateFind = (): void => {
      if (!this.isDisposed) this.host.changed('rows')
    }
    try {
      const moved =
        source === 'memory'
          ? projectLibrary?.lastFound
          : await projectLibrary?.movedProject(tellLateFind)
      return (
        moved && {
          key: moved.key,
          name: basename(moved.path),
          place: withHomeFolderShown(moved.path, homedir()),
          reason: moved.reason,
        }
      )
    } catch (error) {
      this.host.logFailure('library:listing', this.host.describeFailure(error))
      return undefined
    }
  }

  /**
   * Gives the replays of a moved project to this folder, for the learner's *Show them here*; the caller then reloads the window, which opens their library.
   *
   * The reload ends whatever runs and loses what is not on the disk, and both would belong to a library that no window opens then. So nothing may run or wait to be saved, and from that look on until the reload the window starts no run ({@link StudyService.isReloadAwaited}).
   * @param key - What the learner was asked about ({@link MovedReplays.key}).
   * @returns Why nothing changed; `undefined` once they are this folder's.
   * @example await savedReplays.showMoved(moved.key) // => undefined, then the window is reloaded
   */
  showMoved(key: string): Promise<string | undefined> {
    // A second press waits for the first.
    this.showingMoved ??= this.takeMovedOver(key).finally(() => {
      this.showingMoved = undefined
    })
    return this.showingMoved
  }

  /** Keeps the window from starting a run while the answer of {@link showMoved} is written. Nothing is awaited between the look and the mark, so no run slips in between. */
  private async takeMovedOver(key: string): Promise<string | undefined> {
    const obstacle = this.host.obstacleToReload()
    if (obstacle) return obstacle
    this.host.isReloadAwaited = true
    const refusal = await this.giveMovedToFolder(key)
    if (refusal) this.host.isReloadAwaited = false
    return refusal
  }

  /** Writes the answer of {@link showMoved}. It never rejects, so the window never waits for a reload that nobody asks for. */
  private async giveMovedToFolder(key: string): Promise<string | undefined> {
    try {
      // A run can have saved a replay here since the question was shown, and it would no longer be listed.
      const { replays, failure } = await this.list('disk')
      if (replays.length || failure) return MOVED_REPLAYS_NOT_SHOWN_MESSAGE
      return sentenceOfAnswer(await this.host.projectLibrary?.showHere(key))
    } catch (error) {
      return `Codebook could not show them here: ${this.host.describeFailure(error)}. Nothing was changed.`
    }
  }

  /**
   * Keeps the learner's *No*: the replays of that project are not offered to this folder again while it has this name.
   * @param key - What the learner was asked about ({@link MovedReplays.key}).
   * @returns Why the answer was not kept; `undefined` once it is.
   * @example await savedReplays.refuseMoved(moved.key) // => undefined
   */
  async refuseMoved(key: string): Promise<string | undefined> {
    try {
      return sentenceOfAnswer(await this.host.projectLibrary?.refuse(key))
    } catch (error) {
      return `Codebook could not keep your answer: ${this.host.describeFailure(error)}.`
    }
  }

  /**
   * Lists the saved studies for a list the learner searches by typing, so it waits for the names, but no longer than {@link SAVED_STUDY_NAMES_WAIT_MS}.
   * @returns The rows as {@link list} gives them.
   * @example await savedReplays.listNamed()
   */
  async listNamed(): Promise<SavedReplayList> {
    let boundTimer: NodeJS.Timeout | undefined
    const bound = new Promise<void>((resolve) => {
      boundTimer = setTimeout(resolve, SAVED_STUDY_NAMES_WAIT_MS)
    })
    await Promise.race([this.names.settle(), bound])
    clearTimeout(boundTimer)
    return this.list('memory')
  }

  /** Reads the names that are missing and says that the rows may have changed; the workspace calls it whenever it has listed saved studies again. @example this.savedReplays.noteListed() */
  noteListed(): void {
    // {@link listFromDisk} tells its own end once, not each list it sets.
    if (this.ownListings > 0 || this.isDisposed) return
    this.isFailureStale = this.listFailure !== undefined
    if (this.areNamesWanted) this.wantNames()
    this.host.changed('rows')
  }

  /** Says that the learner marked something as understood or took the mark back, which only hover texts show. @example this.savedReplays.noteUnderstanding() */
  noteUnderstanding(): void {
    this.host.changed('understanding')
  }

  /**
   * Starts reading the names no catalog holds, the newest study first; called by {@link list}, by {@link noteListed}, and when the Study pane's page is ready to show the Saved studies list.
   * @example this.savedReplays.wantNames()
   */
  wantNames(): void {
    if (this.isDisposed) return
    this.areNamesWanted = true
    const library = this.host.library
    const tests = this.host.nodeHistoryRepository?.testHistories
    this.names.want(
      [
        ...this.host.catalog
          // Of a study of another format, and of what is left of a removed one, there is no archive to read.
          .filter(
            (entry) => entry.metadata === 'validated' || isRepairable(entry),
          )
          .map(({ id, savedAt }) => ({
            key: keyOf(id),
            savedAt,
            version: savedAt,
            read: async (): Promise<SavedStudyName> =>
              library ? nameOfBrowserStudy(await library.readStudy(id)) : {},
          })),
        ...this.host
          .nodeHistoryCatalogFor('node-test')
          // Before the chat saved an explanation a test replay has no other name than its test.
          .filter(({ materialRevision }) => materialRevision > 0)
          .map(({ studyId, createdAt, materialRevision }) => ({
            key: keyOf(studyId, 'node-test'),
            savedAt: createdAt,
            version: String(materialRevision),
            read: async (): Promise<SavedStudyName> => {
              const material = await tests?.readLearningMaterial(studyId)
              return {
                label: savedReplayLabel([
                  material?.content.title,
                  material?.content.question,
                ]),
                question: material?.content.question,
              }
            },
          })),
      ].sort(newestFirst),
    )
  }

  /**
   * Opens a saved replay at its saved position: a browser study as the status bar's Open replay does, every other replay as a choice in Saved studies does. Both tell the learner themselves when a load fails.
   * The storage is listed first, so a replay another window saved opens and one it deleted is told as gone.
   * The choice takes its number before the listing: a replay chosen later, a Return, a Close or a run that starts meanwhile wins, however long the storage takes for this one. A row listed as one that does not open takes none, so a click on it ends no replay that is still opening; once the storage says that it opens now, its route takes one.
   * @param key - The row's key, which names the replay's kind beside its id.
   * @returns Why nothing was opened, for the caller to tell; `undefined` once the route has ended, and for a choice a newer one overtook.
   * @throws What the browser replay's route throws before its load is admitted.
   * @example await savedReplays.open('rust-test:a_b') // => undefined
   */
  async open(key: string): Promise<string | undefined> {
    const listed = this.rowOf(key),
      entry =
        !listed || listed.state === 'openable'
          ? this.host.supersedeReplayEntries()
          : this.host.replayEntryRequest
    await this.list('disk')
    if (entry !== this.host.replayEntryRequest) return undefined
    const replay = this.rowOf(key)
    if (!replay) return SAVED_REPLAY_GONE_MESSAGE
    if (replay.state !== 'openable') return replay.reason
    if (replay.profile)
      await this.host.openNodeHistoryFromHost(
        replay.studyId,
        undefined,
        replay.profile,
      )
    else await this.host.openLearningReplay(replay.studyId, 'browser')
    return undefined
  }

  /**
   * Writes the missing or stale catalog files of the library again, as Repair saved study in the Study pane does; the library then tells its rows to the view by itself.
   * That action tells a failure in the Study pane alone, which may be closed: the study the learner pressed is looked at again, and the cause goes to Output › Codebook.
   * @param key - The row that was pressed.
   * @returns What to tell the learner when that study still needs the repair; `undefined` once it opens, and without a row.
   * @throws What Retry storage / refresh throws while an understanding choice is still being written.
   * @example await savedReplays.repair('browser:a_b') // => undefined
   */
  async repair(key?: string): Promise<string | undefined> {
    await this.host.action('retry')
    if (key === undefined || !this.rowOf(key)?.isRepairable) return undefined
    this.host.logFailure(
      'library:repair',
      this.host.storageFailure() ??
        'The catalog file of the study is still missing or out of date.',
    )
    return SAVED_REPLAY_NOT_REPAIRED_MESSAGE
  }

  /**
   * Removes a saved study with the checks, the dialog and the Trash of the Study pane's Delete saved study….
   * @param key - The row's key.
   * @returns The outcome with its sentence; `undefined` when the learner cancelled or another removal is under way.
   * @example (await savedReplays.remove('browser:a_b'))?.text // => 'Saved study moved to the Trash. …'
   */
  async remove(
    key: string,
  ): Promise<Pick<StudyRemovalView, 'status' | 'text' | 'files'> | undefined> {
    await this.list('disk')
    const replay = this.rowOf(key)
    if (!replay) return { status: 'refused', text: SAVED_REPLAY_GONE_MESSAGE }
    await this.host.removeSavedStudy(
      replay.studyId,
      undefined,
      replay.profile,
      replay.profile ? 'node' : 'browser',
    )
    const removal = this.host.studyRemoval
    return removal?.studyId === replay.studyId ? removal : undefined
  }

  /**
   * Writes the hover text of a row that opens; the view asks for it once the pointer rests on the row, so no archive is read for a text nobody looks at.
   * @param key - The row's key.
   * @returns The text; `undefined` for a replay that is no longer listed.
   * @example await savedReplays.details('browser:a_b') // => 'How is an order added?\n\nBrowser replay · demonstrated · capture complete\n…'
   */
  async details(key: string): Promise<string | undefined> {
    const replay = this.rowOf(key)
    if (!replay) return undefined
    const history = this.histories().find(
      ({ studyId, profile }) => keyOf(studyId, profile) === key,
    )
    const facts = history
      ? await this.historyFacts(history)
      : await this.browserFacts(replay)
    return describeSavedReplay(replay.label, {
      question: replay.question,
      savedAt: replay.savedAt,
      ...facts,
    })
  }

  /** Stops reading names; the workspace calls it with its other registrations when it is disposed. */
  dispose(): void {
    this.isDisposed = true
    this.names.want([])
  }

  /** Reads the storage again into the workspace's lists and shows them in the panes. A part that cannot be read keeps its earlier entries and is named in {@link listFailure}. */
  private async listFromDisk(): Promise<void> {
    const failures: unknown[] = []
    const { library, nodeHistoryRepository } = this.host
    this.isFailureStale = false
    this.names.retryUnread()
    this.ownListings++
    try {
      if (library)
        await library.list().then(
          (catalog) => {
            this.host.catalog = catalog
          },
          (error: unknown) => failures.push(error),
        )
      this.withoutRecording = await this.studiesWithoutRecording().catch(
        (error: unknown) => {
          failures.push(error)
          return new Set<string>()
        },
      )
      if (nodeHistoryRepository)
        failures.push(
          ...(await this.host.listNodeHistoryCatalog(nodeHistoryRepository)),
        )
    } finally {
      this.ownListings--
    }
    this.listFailure = failures.length
      ? this.tellListFailure(failures[0])
      : undefined
    this.host.publish()
    this.host.changed('rows')
  }

  /**
   * Finds the listed browser studies that have nothing to replay: a run goes on when its recording could not start, and its study is saved all the same. The study of a run that goes on is left out, as its recording may still come.
   * @returns Their ids; none in a window without recordings.
   * @throws When the recordings' folder cannot be read.
   * @example (await this.studiesWithoutRecording()).has(studyId) // => true after the recording's folder was removed by hand
   */
  private async studiesWithoutRecording(): Promise<ReadonlySet<string>> {
    const recorded = await this.host.recordings?.recordedStudyIds()
    const live = this.host.unstoppedStudyId()
    return new Set(
      this.host.catalog
        .map(({ id }) => id)
        .filter((id) => recorded && id !== live && !recorded.has(id)),
    )
  }

  /**
   * Words why a listing missed a part for the learner, and writes its technical cause to Output › Codebook, once as long as it stays the same: a shown view reads the storage at every focus.
   * @param error - What the listing threw.
   * @returns The words ({@link describeLibraryReadFailure}).
   * @example this.listFailure = this.tellListFailure(error)
   */
  private tellListFailure(error: unknown): string {
    const cause = this.host.describeFailure(error),
      words = describeLibraryReadFailure(error, cause)
    if (words !== this.listFailure)
      this.host.logFailure('library:listing', cause)
    return words
  }

  /** Gives the histories of every profile as the workspace lists them. */
  private histories(): NodeHistorySummary[] {
    return NODE_HISTORY_PROFILES.flatMap((profile) => [
      ...this.host.nodeHistoryCatalogFor(profile),
    ])
  }

  /** Makes the rows of the current lists, the newest first. */
  private rows(): SavedReplay[] {
    return [
      ...this.host.catalog.map((entry) => this.browserRow(entry)),
      ...this.histories().map((history) => this.historyRow(history)),
    ].sort(newestFirst)
  }

  /** Finds a row by its key in the current lists. */
  private rowOf(key: string): SavedReplay | undefined {
    return this.rows().find((replay) => replay.key === key)
  }

  /** Labels a history: the title its chat saved for a test replay, else what its summary names it by, else its kind. */
  private labelOfHistory(history: NodeHistorySummary): string {
    return (
      this.names.nameOf(keyOf(history.studyId, history.profile))?.label ??
      nameOfHistory(history) ??
      savedReplayKind(history.profile)
    )
  }

  /**
   * Makes the row of a browser study.
   * @param entry - The catalog entry.
   * @returns The row; a study that cannot be opened is labelled with what the catalog says of it while its archive gives no name, and one without a recording names where its explanation is read.
   */
  private browserRow(entry: StudyCatalogEntry): SavedReplay {
    const key = keyOf(entry.id),
      name = this.names.nameOf(key),
      label = name?.label
    const isRecording = this.host.unstoppedStudyId() === entry.id
    const row = {
      key,
      studyId: entry.id,
      kind: savedReplayKind(undefined),
      savedAt: entry.savedAt,
      version: entry.savedAt,
    }
    if (entry.metadata === 'unavailable') {
      const broken = brokenStudyWords(
        entry,
        this.host.studyRemovalAvailability() === 'no-trash'
          ? 'withoutTrash'
          : 'withTrash',
      )
      return {
        ...row,
        ...broken,
        label: label ?? broken.label,
        state: 'unopenable',
        isRemovable: entry.format !== 'newer' && !isRecording,
      }
    }
    return {
      ...row,
      label: label ?? row.kind,
      ...(name?.question ? { question: name.question } : {}),
      ...this.replayStateOf(entry.id, isRecording),
      isRepairable: false,
      isRemovable: !isRecording,
    }
  }

  /**
   * Says whether a browser study with a valid catalog file opens as a replay; asked by {@link browserRow}.
   * @param studyId - The study.
   * @param isRecording - Whether its run goes on in this window.
   * @returns The state, with the reason when it does not open.
   * @example this.replayStateOf(studyId, false) // => { state: 'openable' }
   */
  private replayStateOf(
    studyId: StudyId,
    isRecording: boolean,
  ): Pick<SavedReplay, 'state' | 'reason'> {
    if (isRecording)
      return { state: 'recording', reason: SAVED_REPLAY_RECORDING_MESSAGE }
    return this.withoutRecording.has(studyId)
      ? {
          state: 'unopenable',
          reason: SAVED_REPLAY_WITHOUT_RECORDING_MESSAGE,
        }
      : { state: 'openable' }
  }

  /** Makes the row of a history. */
  private historyRow(history: NodeHistorySummary): SavedReplay {
    const key = keyOf(history.studyId, history.profile)
    const question =
      history.profile === 'node-test'
        ? this.names.nameOf(key)?.question
        : history.question
    const isRecording = history.status === 'recording'
    const row = {
      key,
      studyId: history.studyId,
      profile: history.profile,
      label: this.labelOfHistory(history),
      ...(question ? { question } : {}),
      kind: savedReplayKind(history.profile),
      savedAt: history.createdAt,
      version: `${history.status}:${history.materialRevision}`,
      isRepairable: false,
      // What a later Codebook saved stays as it is, a study as well.
      isRemovable: !isRecording && !isFromNewerCodebook(history),
    }
    if (history.verification === 'unavailable')
      return {
        ...row,
        state: 'unopenable',
        reason: history.reason ?? SAVED_REPLAY_UNREADABLE_MESSAGE,
      }
    return isRecording
      ? { ...row, state: 'recording', reason: SAVED_REPLAY_RECORDING_MESSAGE }
      : { ...row, state: 'openable' }
  }

  /**
   * Reads what a history's hover text says: its Saved studies words without the label, its explained stops and the learner's marks.
   * @param history - The summary.
   * @returns The facts.
   */
  private async historyFacts(
    history: NodeHistorySummary,
  ): Promise<Omit<SavedReplayFacts, 'savedAt'>> {
    const words = describeHistoryReplayRow(history)
    const store = this.host.nodeHistoryRepository?.storeFor(
      history.profile,
    ).store
    const material = await store
      ?.readLearningMaterial(history.studyId)
      .catch(() => undefined)
    return {
      ...(material ? { question: material.content.question } : {}),
      ...(history.profile === 'node-test'
        ? {
            result: words,
            // A test can pass although the run went on without a declared stop; `capture partial` alone does not say so.
            ...(history.status === 'partial' && history.reason
              ? { gaps: history.reason }
              : {}),
          }
        : {
            // The words of these kinds start with the label, which the hover text says apart.
            result: words.slice(
              `${history.title ?? history.question} · `.length,
            ),
            // An Extension replay without a stop says so in its words; there is nothing to count.
            ...(history.profile === 'chrome-extension' &&
            history.stopCount === 0
              ? {}
              : { stops: explainedStopsOf(history) }),
          }),
      understanding: await this.marksOf(
        store,
        history.studyId,
        material?.content.steps,
        async () => {
          const decision = await store?.readLearningDecision(history.studyId)
          return decision?.understood === true
        },
      ),
    }
  }

  /**
   * Reads what a browser study's hover text says: its question, its outcome with the state of its recording, its explained stops and the learner's marks.
   * @param replay - The row.
   * @returns The facts; what cannot be read is left out or said to be unreadable.
   */
  private async browserFacts(
    replay: SavedReplay,
  ): Promise<Omit<SavedReplayFacts, 'savedAt'>> {
    const { library } = this.host
    const study = await library
      ?.readStudy(replay.studyId)
      .catch(() => undefined)
    const facts = study && studyFactsOf(study)
    return {
      ...facts,
      result: [
        replay.kind,
        ...(study ? [outcomeWordsOf(study)] : []),
        describeBrowserCapture(
          await this.recordingStatusOf(replay.studyId),
          facts?.gaps,
        ),
      ].join(' · '),
      understanding: await this.marksOf(
        library,
        replay.studyId,
        study?.learningSummary?.content.steps,
      ),
    }
  }

  /** Reads the state of a browser replay's recording; `undefined` without one, and when the recordings cannot be listed. @example await this.recordingStatusOf(studyId) // => 'finalized' */
  private async recordingStatusOf(
    studyId: StudyId,
  ): Promise<RecordingCatalogEntry['status'] | undefined> {
    const recordings = await this.host.recordings?.list().catch(() => [])
    return recordings?.find((recording) => recording.studyId === studyId)
      ?.status
  }

  /**
   * Reads what the learner marked as understood in one replay.
   * @param store - The store that holds its step marks.
   * @param studyId - The study.
   * @param steps - The saved steps, in their saved form.
   * @param readReplayMark - Reads the check of the whole replay, for the kinds that have one.
   * @returns The marks, or `unreadable` when a file that holds them could not be read.
   */
  private async marksOf(
    store: StepDecisionStore | undefined,
    studyId: StudyId,
    steps: readonly { id: string; reference?: unknown }[] | undefined,
    readReplayMark?: () => Promise<boolean>,
  ): Promise<UnderstandingMarks | 'unreadable'> {
    try {
      const isReplayUnderstood = await readReplayMark?.()
      const file = steps && (await store?.readStepUnderstanding(studyId))
      // A step that cites no recorded moment has no check in the pane, so it is not counted.
      const checks = stepUnderstandingState(
        file,
        hashSteps(steps ?? []),
      ).filter((_, index) => steps?.[index]?.reference !== undefined)
      return {
        ...(isReplayUnderstood === undefined ? {} : { isReplayUnderstood }),
        ...(checks.length
          ? {
              steps: {
                total: checks.length,
                understood: checks.filter(({ understood }) => understood)
                  .length,
              },
            }
          : {}),
      }
    } catch {
      return 'unreadable'
    }
  }
}
