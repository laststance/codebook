import { SAVED_LIBRARY_PAGE_SIZE, SAVED_REPLAY_ROUTE } from '../constants'
import type { InstanceId, StudyId } from '../domainTypes'
import { StudyError } from '../errors'
import { LearningLibrary } from '../learningLibrary'
import type { RecordingCatalogEntry } from '../recordingSchemas'
import type { RecordingStore } from '../recordingStore'
import type { StudyCatalogEntry } from '../studySchemas'

import { nameOfBrowserStudy } from './nameOfBrowserStudy'
import { savedReplayLabel } from './savedReplayLabel'

/** The place of a saved recording in the library: when it was saved, and its study id for two of one moment. */
type LibraryPlace = { studyId: StudyId; savedAtMs: number }

/** One saved study or interrupted recording before its title is read: at least one of the two is there. */
type LibraryRow = LibraryPlace & {
  savedAt?: string
  study?: StudyCatalogEntry
  recording?: RecordingCatalogEntry
}

/** The last segment of an older page's address: the {@link LibraryPlace} of the last row the page before it showed. */
const PLACE_ADDRESS = /^(\d{1,15})_([a-f0-9-]{36}_[a-f0-9-]{36})$/

/** Orders the library: the newest first, and two of one moment by their study id, so every page sees one order. @example rows.sort(compareNewestFirst) */
function compareNewestFirst(left: LibraryPlace, right: LibraryPlace): number {
  return (
    right.savedAtMs - left.savedAtMs ||
    left.studyId.localeCompare(right.studyId)
  )
}

/**
 * Reads where the page before ended out of an older page's address; called by {@link readLibraryPage}.
 * A place and no count of rows, because a run that is saved or deleted between two reads moves every row: a chat that counted then read one recording twice or missed one.
 * @param address - The last segment of the address, as `nextUri` gave it.
 * @returns The place.
 * @throws `INVALID_REFERENCE` for an address no page returned.
 * @example placeOf('60000_a_b') // => { savedAtMs: 60000, studyId: 'a_b' }
 */
function placeOf(address: string): LibraryPlace {
  const [, savedAtMs, studyId] = PLACE_ADDRESS.exec(address) ?? []
  if (!savedAtMs || !studyId)
    throw new StudyError(
      'INVALID_REFERENCE',
      'Unknown library page; copy nextUri of the page before it.',
    )
  return { savedAtMs: Number(savedAtMs), studyId }
}

/** Gives the moment of a catalog's time; 0, the end of the library, for a recording whose header names none. @example momentOf('1970-01-01T00:00:01.000Z') // => 1000 */
function momentOf(savedAt = ''): number {
  return Date.parse(savedAt) || 0
}

/**
 * Puts the saved studies and the recordings together, one row for each study, the newest first; called by {@link readLibraryPage}.
 * @param studies - The study catalog.
 * @param recordings - The recording catalog, which also holds recordings no study was saved for.
 * @returns The rows. A recording whose header cannot be read has no time and comes last.
 * @example libraryRows([], [{ studyId: 'a_b', status: 'partial', lastVerifiedMs: 0 }]) // => [{ studyId: 'a_b', savedAtMs: 0, recording: { … } }]
 */
function libraryRows(
  studies: readonly StudyCatalogEntry[],
  recordings: readonly RecordingCatalogEntry[],
): LibraryRow[] {
  const recordingOf = new Map(
    recordings.map((recording) => [recording.studyId, recording]),
  )
  const studied = new Set(studies.map((study) => study.id))
  return [
    ...studies.map((study) => ({
      studyId: study.id,
      savedAt: study.savedAt,
      savedAtMs: momentOf(study.savedAt),
      study,
      recording: recordingOf.get(study.id),
    })),
    ...recordings
      .filter((recording) => !studied.has(recording.studyId))
      .map((recording) => ({
        studyId: recording.studyId,
        savedAt: recording.createdAt,
        savedAtMs: momentOf(recording.createdAt),
        recording,
      })),
  ].sort(compareNewestFirst)
}

/**
 * Reads the name a chat recognizes a study by; called by {@link readLibraryPage} for the rows of its page alone, because the name stands in the study's archive.
 * @param library - The study library.
 * @param study - The study's catalog entry.
 * @returns The title or the question; `undefined` for a recording without a study and for an archive that cannot be read, which the entry's own words say.
 * @example await titleOf(library, study) // => 'Adding an invoice'
 */
async function titleOf(
  library: LearningLibrary,
  study: StudyCatalogEntry | undefined,
): Promise<string | undefined> {
  if (study?.metadata !== 'validated') return undefined
  return library.readStudy(study.id).then(
    (archive) => nameOfBrowserStudy(archive).label,
    () => undefined,
  )
}

/**
 * Answers a chat that looks for a saved browser recording with what it needs to choose and open one, and no more: a page of the newest, each with its title, time, result and study id.
 *
 * Why it exists: the whole catalog reached a chat as a file it searched with shell commands, for the one id `codebook_playback` takes. Called by {@link readRecordingResource} for `codebook://<instance>/library` and its older pages.
 * @param store - The workspace's recordings.
 * @param instanceId - The server instance, which every address names.
 * @param pageAddress - The last segment of an older page's address, as `nextUri` gave it ({@link placeOf}); none for the first page.
 * @returns The page, how many recordings there are, the address of the older ones, and how a replay opens.
 * @throws `INVALID_REFERENCE` for an address no page returned.
 * @example await readLibraryPage(store, instanceId) // => { total: 47, entries: [{ studyId: 'a_b', title: 'Adding an invoice', … }, …], nextUri: 'codebook://…/library/60000_a_b', … }
 */
export async function readLibraryPage(
  store: RecordingStore,
  instanceId: InstanceId,
  pageAddress?: string,
): Promise<object> {
  const pageBefore =
    pageAddress === undefined ? undefined : placeOf(pageAddress)
  const library = new LearningLibrary(
    store.learningDirectory,
    store.workspaceKey,
  )
  const [studies, recordings] = await Promise.all([
    library.list(),
    store.list(),
  ])
  const rows = libraryRows(studies, recordings)
  const olderRows = pageBefore
    ? rows.filter((row) => compareNewestFirst(row, pageBefore) > 0)
    : rows
  const page = olderRows.slice(0, SAVED_LIBRARY_PAGE_SIZE)
  // The next page begins after this row; none follows a page that holds the last one.
  const lastRow = olderRows.length > page.length ? page.at(-1) : undefined
  return {
    instanceId,
    total: rows.length,
    entries: await Promise.all(
      page.map(async ({ studyId, savedAt, study, recording }) => ({
        studyId,
        title: await titleOf(library, study),
        savedAt,
        outcome: study?.outcome,
        recordingStatus: recording?.status ?? 'none',
        // One line: the whole reason stands at the recording's own address.
        reason: savedReplayLabel([study?.reason, recording?.reason]),
        recordingUri: `codebook://${instanceId}/studies/${studyId}/recording`,
      })),
    ),
    // Present only while older recordings follow this page.
    nextUri:
      lastRow &&
      `codebook://${instanceId}/library/${lastRow.savedAtMs}_${lastRow.studyId}`,
    open: 'codebook_playback with this instanceId, the studyId of an entry and action open opens its replay. An entry with recordingStatus none has none, and a run that has not ended is refused.',
    otherReplays: `Only recordings of a page are listed here. Replays of test, script, server, program and extension runs stand at codebook://node-history, and only the learner opens them: name ${SAVED_REPLAY_ROUTE}.`,
    verification:
      'Catalog metadata only; read a recording to verify its journal and frame hashes.',
    playbackUri: `codebook://${instanceId}/playback`,
  }
}
