import type { NamedUnconfirmedWriters } from '../learningLibrary'
import type { NodeHistoryProfile } from '../nodeHistoryRepository'
import type { HistoryRemovalRefusal } from '../nodeTestHistoryStore'

import { systemTrashName, type SystemTrashName } from './systemTrashName'
import { unconfirmedWriterSentences } from './unconfirmedWriterSentences'

/** Display labels of every non-browser replay profile for removal dialogs, refusals, status lines and the Learning Library's rows ({@link savedReplayKind}). */
export const NON_BROWSER_REPLAY_LABELS: Record<
  NodeHistoryProfile,
  {
    readonly title: string
    readonly inline: string
    readonly hasFrames: boolean
  }
> = {
  'node-test': {
    title: 'Test replay',
    inline: 'test replay',
    hasFrames: false,
  },
  'node-server': {
    title: 'Server replay',
    inline: 'server replay',
    hasFrames: false,
  },
  'node-script': {
    title: 'Script replay',
    inline: 'script replay',
    hasFrames: false,
  },
  'rust-test': {
    title: 'Rust test replay',
    inline: 'Rust test replay',
    hasFrames: false,
  },
  'rust-bin': {
    title: 'Rust binary replay',
    inline: 'Rust binary replay',
    hasFrames: false,
  },
  'swift-test': {
    title: 'Swift test replay',
    inline: 'Swift test replay',
    hasFrames: false,
  },
  'bash-script': {
    title: 'Bash script replay',
    inline: 'Bash script replay',
    hasFrames: false,
  },
  'php-test': {
    title: 'PHP test replay',
    inline: 'PHP test replay',
    hasFrames: false,
  },
  'chrome-extension': {
    title: 'Extension replay',
    inline: 'Extension replay',
    hasFrames: true,
  },
}

/**
 * Words the refusal for a non-browser replay whose run is still recording, in the words of a window with or without a Trash.
 * Called by {@link nodeReplayRemovalRefusal} and serialized for the Study pane via `STUDY_UI_OPTIONS`.
 * @param profile - Non-browser history profile.
 * @param withoutTrash - `true` in a window without a system Trash (for example WSL).
 * @returns The refusal sentence.
 * @example nodeReplayRecordingRefusal('node-test', false) // => 'Stop the run before deleting its test replay.'
 */
export function nodeReplayRecordingRefusal(
  profile: NodeHistoryProfile,
  withoutTrash = false,
): string {
  const label = NON_BROWSER_REPLAY_LABELS[profile].inline
  return withoutTrash
    ? `Stop the run before removing its ${label}'s files by hand.`
    : `Stop the run before deleting its ${label}.`
}

/**
 * Words every store-level refusal of a non-browser replay's removal for a given profile.
 * Triggered by `StudyWorkspace` when a non-browser replay cannot be removed or its files listed.
 * @param profile - Non-browser history profile.
 * @param reason - Refusal code from `NodeHistoryStore.removeHistory`.
 * @param withoutTrash - `true` in a window without a system Trash.
 * @returns The learner-facing refusal sentence.
 * @example nodeReplayRemovalRefusal('chrome-extension', 'recording') // => 'Stop the run before deleting its Extension replay.'
 */
export function nodeReplayRemovalRefusal(
  profile: NodeHistoryProfile,
  reason: HistoryRemovalRefusal,
  withoutTrash = false,
): string {
  const label = NON_BROWSER_REPLAY_LABELS[profile].inline
  switch (reason) {
    case 'recording':
      return nodeReplayRecordingRefusal(profile, withoutTrash)
    case 'open':
      return withoutTrash
        ? `Choose Overview or Live to leave the ${label} before removing its files by hand.`
        : `Choose Overview or Live to leave the ${label} before deleting it.`
    case 'saving':
      return withoutTrash
        ? `Wait for the ${label} to finish saving before removing its files by hand.`
        : `Wait for the ${label} to finish saving before deleting it.`
    case 'unknown':
      return `This ${label} is no longer listed.`
    case 'unsupported':
      return 'Codebook cannot delete this replay here yet.'
    case 'renameFailed':
      return `The ${label} could not be moved out of Saved studies. Nothing was deleted.`
  }
}

/**
 * Words the room the library has after a removal; a library still at or above its limit (the limit was lowered below the stored count) says how many more studies must go before another can be saved.
 * @param usage - The library's count and its limit; the limit is absent while the setting is invalid.
 * @returns A sentence with a leading space, or `''` without a valid limit.
 * @example
 * libraryRoomSentence({ count: 63, limit: 64 }) // => ' The library now holds 63 of 64 saved studies.'
 * libraryRoomSentence({ count: 69, limit: 64 }) // => ' The library now holds 69 of 64 saved studies and is still full; delete 6 more before another study can be saved.'
 */
function libraryRoomSentence(usage: { count: number; limit?: number }): string {
  if (usage.limit === undefined) return ''
  const holds = ` The library now holds ${usage.count} of ${usage.limit} saved studies`
  if (usage.count < usage.limit) return `${holds}.`
  return `${holds} and is still full; delete ${usage.count - usage.limit + 1} more before another study can be saved.`
}

/**
 * Says whether one of the writers the dialog names may run on another computer; the title, the sentences and the warning name that place only then.
 * @param writers - The recordings' writers.
 * @returns `true` when one of them is on another computer; `false` when all are of this computer.
 * @example hasWriterOnAnotherComputer([{ host: 'workstation', startedAt, place: 'this-computer' }]) // => false
 */
function hasWriterOnAnotherComputer(writers: NamedUnconfirmedWriters): boolean {
  return writers.some((writer) => writer.place === 'another-computer')
}

/**
 * Words what the answers of the dialog about recordings whose writers this computer cannot confirm do, after {@link unconfirmedWriterSentences}; called by {@link studyRemovalMessages} for the dialog's detail.
 * @param writers - The recordings' writers.
 * A window that has sealed its recording and not saved its study yet still holds it ({@link isSealedRecordingReleased}), so the warning names that window as well as one that still records.
 * @returns What is lost if a window still records or still has to save a recording, that nothing is lost otherwise, and what Cancel keeps; for one recording or for several, naming another computer only when a writer may run there.
 * @example unconfirmedWriterWarning([{ host: 'workstation', startedAt, place: 'this-computer' }]) // => 'If a window still records it or still has to save it, the recording is lost. If none does, nothing is lost. Cancel keeps the study and its recording as they are.'
 */
function unconfirmedWriterWarning(writers: NamedUnconfirmedWriters): string {
  const isElsewhere = hasWriterOnAnotherComputer(writers)
  // One recording is "it"; several are "one of them".
  if (writers.length === 1)
    return `${isElsewhere ? 'If a window still records it or still has to save it, on that computer or on this one, the recording is lost.' : 'If a window still records it or still has to save it, the recording is lost.'} If none does, nothing is lost. Cancel keeps the study and its recording as they are.`
  return `${isElsewhere ? 'If a window still records one of them or still has to save it, on another computer or on this one, that recording is lost.' : 'If a window still records one of them or still has to save it, that recording is lost.'} If none does, nothing is lost. Cancel keeps the study and its recordings as they are.`
}

/**
 * Words the title of the dialog about recordings whose writers this computer cannot confirm: for one recording or for several, naming only the places that apply; called by {@link studyRemovalMessages}.
 * "In use" holds for a recording that a window still records and for a sealed one whose run has not saved its study yet, which that run still holds ({@link isSealedRecordingReleased}). A recording whose files Codebook could not read (`unreadable`) is named as one in another editor window: no host tells another computer.
 * @param writers - The recordings' writers.
 * @param trashName - The host's word for the system Trash.
 * @returns The title, which ends with the question the button answers.
 * @example unconfirmedWriterTitleOf([{ host: 'laptop', startedAt, place: 'another-computer' }, { host: 'workstation', startedAt, place: 'this-computer' }], 'Trash') // => "Some of this study's recordings may still be in use on another computer or in another editor window. Move the study to the Trash anyway?"
 */
function unconfirmedWriterTitleOf(
  writers: NamedUnconfirmedWriters,
  trashName: SystemTrashName,
): string {
  const isElsewhere = hasWriterOnAnotherComputer(writers),
    isHere = writers.some((writer) => writer.place !== 'another-computer')
  // Each title is written out whole, so the change history's quotations of it stand in this source word for word.
  if (writers.length === 1)
    return isElsewhere
      ? `This study's recording may still be in use on another computer. Move the study to the ${trashName} anyway?`
      : `This study's recording may still be in use in another editor window. Move the study to the ${trashName} anyway?`
  if (isElsewhere && isHere)
    return `Some of this study's recordings may still be in use on another computer or in another editor window. Move the study to the ${trashName} anyway?`
  return isElsewhere
    ? `Some of this study's recordings may still be in use on another computer. Move the study to the ${trashName} anyway?`
    : `Some of this study's recordings may still be in use in another editor window. Move the study to the ${trashName} anyway?`
}

/**
 * Words every learner-facing text of a saved study's removal with the host's word for the system Trash, so the dialog, the status line and the failures agree; called by {@link StudyWorkspace} when it confirms a removal and reports its outcome.
 * @param trashName - The host's word for the system Trash.
 * @returns The dialog's title, button and detail, the in-progress line, the dialog of a recording whose writer this computer cannot confirm, builders for the outcomes, the answer to a request for a study's files that could not be listed, and the storage line for a lock that could not be released.
 * @example
 * studyRemovalMessages('Trash').confirmTitle // => 'Move this saved study to the Trash?'
 * studyRemovalMessages('Recycle Bin').confirmButton // => 'Move to Recycle Bin'
 * studyRemovalMessages('Trash').moved({ count: 63, limit: 64 }, true) // => 'Saved study moved to the Trash. The library now holds 63 of 64 saved studies. Ask your editor agent to start the run again.'
 * studyRemovalMessages('Trash').moved({ count: 63, limit: 64 }, false, true) // => "Saved study moved to the Trash. The library now holds 63 of 64 saved studies. The run's raw evidence was left in place because its Codebook window may still be open."
 */
export function studyRemovalMessages(
  trashName: SystemTrashName = systemTrashName(),
) {
  return {
    confirmTitle: `Move this saved study to the ${trashName}?`,
    confirmButton: `Move to ${trashName}`,
    /** The dialog's detail: which study, and what the removal does and keeps. */
    confirmDetail: (identityLine: string): string =>
      `${identityLine}\n\nAny saved recording moves with it, and so does the raw evidence of its run unless another Codebook window may still be using it. What you marked as understood is kept. Repository Wiki links to this study will show as unavailable.`,
    /** The dialog's detail for any non-browser replay: which replay, and what moves with it. */
    confirmNodeReplayDetail: (
      profile: NodeHistoryProfile,
      identityLine: string,
    ): string => {
      const captured = NON_BROWSER_REPLAY_LABELS[profile].hasFrames
        ? 'stops and frames'
        : 'stops and output'
      return `${identityLine}\n\nIts recorded ${captured} move with it. Learning saved with the replay moves with it too. Repository Wiki links to this replay will show as unavailable.`
    },
    /** The success line of any non-browser replay's removal, including combined library room and next-step guidance when room answered a refused run. */
    nodeReplayMoved: (
      profile: NodeHistoryProfile,
      usage: { count: number; limit?: number },
      refusedRunCanStart: boolean,
    ): string =>
      `${NON_BROWSER_REPLAY_LABELS[profile].title} moved to the ${trashName}.${libraryRoomSentence(usage)}${refusedRunCanStart ? ' Ask your editor agent to start the run again.' : ''}`,
    /** The status line when the Trash refused a staged non-browser replay folder after it already left Saved studies. */
    nodeReplayTrashRefused: (
      profile: NodeHistoryProfile,
      stagedDirectory: string,
    ): string =>
      `The ${NON_BROWSER_REPLAY_LABELS[profile].inline} left Saved studies, but the ${trashName} refused its files. Delete this folder by hand: ${stagedDirectory}`,
    moving: `Moving the saved study to the ${trashName}…`,
    /** The success line: the library's room after the removal, the next step when the removal made room for a refused run, and the evidence that stayed because another window may still use it. */
    moved: (
      usage: { count: number; limit?: number },
      refusedRunCanStart: boolean,
      isEvidenceLeftInPlace = false,
    ): string =>
      `Saved study moved to the ${trashName}.${libraryRoomSentence(usage)}${refusedRunCanStart ? ' Ask your editor agent to start the run again.' : ''}${
        isEvidenceLeftInPlace
          ? " The run's raw evidence was left in place because its Codebook window may still be open."
          : ''
      }`,
    /** The title of the dialog after a removal was refused only because recordings of the study have writers this computer cannot confirm ({@link UnconfirmedWriter}): on another computer, an editor window of this computer it cannot tell from another process, or a recording whose files it could not read now ({@link unconfirmedWriterTitleOf}). The learner decides, and Cancel keeps everything as it is. */
    unconfirmedWriterTitle: (writers: NamedUnconfirmedWriters): string =>
      unconfirmedWriterTitleOf(writers, trashName),
    unconfirmedWriterButton: `Move to ${trashName} Anyway`,
    /** The dialog's detail: the host each such recording names and when it started, or that Codebook could not read its files now ({@link unconfirmedWriterSentences}, the sentences of the removal's cause), and what each answer does ({@link unconfirmedWriterWarning}). */
    unconfirmedWriterDetail: (writers: NamedUnconfirmedWriters): string =>
      `${unconfirmedWriterSentences(writers)} ${unconfirmedWriterWarning(writers)}`,
    nothingMoved: (cause: string): string =>
      `The saved study could not be moved to the ${trashName}. Nothing was deleted. ${cause}`,
    partlyMoved: (cause: string): string =>
      `The saved study was only partly moved to the ${trashName}; delete it again to finish. ${cause}`,
    /** The line after a removal that stopped at a path it could not look at once the Trash had rejected it: whether that path moved is unknown, so neither "nothing was deleted" nor "partly moved" is claimed. */
    moveUnknown: (cause: string): string =>
      `Codebook could not tell whether the saved study was moved to the ${trashName}; delete it again to finish. ${cause}`,
    /** What "Remove by hand" shows, in a window without a Trash, when the study's files could not be listed: what failed, the next step, and the cause as the system gave it. */
    filesNotListed: (cause: string): string =>
      `Codebook could not list this study's files. Press Retry storage / refresh to try again. ${cause}`,
    /** The storage line after a removal that moved everything and could not release the storage lock; the study is gone, later writes may be refused until the lock is resolved. */
    lockNotReleased: (cause: string): string =>
      `Learning storage lock could not be released after the removal: ${cause}`,
  }
}
