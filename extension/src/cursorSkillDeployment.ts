import { createHash, randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rmdir,
  unlink,
  type FileHandle,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, normalize, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import {
  CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
  CURSOR_SKILL_RECONNECT_ATTEMPTS,
  CURSOR_SKILL_RECONNECT_RETRY_DELAY_MS,
  EXTENSION_VERSION,
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  SKILL_REFERENCE_RECORDED_LIMIT_CAP_BYTES,
} from './constants'
import {
  WIKI_FIGURE_MODULES,
  WIKI_FIGURE_REFERENCES,
} from './explainerFamilies'
import { atomicPrivateWrite } from './utils/atomicPrivateWrite'
import { describeRefusedLinkBack } from './utils/describeRefusedLinkBack'
import {
  ALLOW_LINKS_THEN_SET_UP_AGAIN,
  describeRefusedSkillLink,
} from './utils/describeRefusedSkillLink'
import { describeUnopenedFile } from './utils/describeUnopenedFile'
import { describeUnopenedMovedFile } from './utils/describeUnopenedMovedFile'
import { dropSecondNameOfMovedFile } from './utils/dropSecondNameOfMovedFile'
import { dropSecondNameOfOneFile } from './utils/dropSecondNameOfOneFile'
import {
  inspectManagedSkillReferences,
  type BoundedSkillFileLook,
  type ManagedReferencesState,
} from './utils/inspectManagedSkillReferences'
import { isFullPath } from './utils/isFullPath'
import { isNewerExtensionVersion } from './utils/isNewerExtensionVersion'
import { isRecordedFileId } from './utils/isRecordedFileId'
import { isSameFileId } from './utils/isSameFileId'
import {
  isVerifiedOwnedSafeDirectory,
  resolveVerifiedHomeAncestorSymlink,
} from './utils/isVerifiedHomeAncestorSymlink'
import { openWithoutFollowing } from './utils/openWithoutFollowing'
import { passIfMissing } from './utils/passIfMissing'
import { readUpToLimit } from './utils/readUpToLimit'
import type { RecordedFileId } from './utils/recordedFileId'
import { resolveRealPath } from './utils/resolveRealPath'
import {
  runForSkillHost,
  allowHomeSkillDirectorySymlinks,
  currentSkillHost,
  type SkillDeploymentOptions,
  type SkillHost,
} from './utils/skillHost'
import {
  boundedReadLimitFor,
  buildTransactionDestination,
  type PackagedSkillBundle,
  type SkillTransactionRuntime,
  type TransactionDestination,
} from './utils/skillReferenceHelpers'
import {
  REFERENCES_RECEIPT_FILENAME,
  SKILL_ENTRY_RELATIVE_PATH,
  isSchemaVersion2Record,
  isValidTransactionId,
  parsePendingRemovalV2,
  parsePendingSkillV2,
  parseSkillReferencesReceipt,
  resolveManagedFilePath,
  type PendingRemovalV2,
  type PendingSkillV2,
  type SkillReferencesReceipt,
} from './utils/skillReferenceRecords'
import {
  executeRemovalTransactionV2,
  finishMissingRemovalV2,
  planRemovalTargets,
  recoverRemovalTransactionV2,
} from './utils/skillReferenceRemoval'
import {
  executeSetupTransactionV2,
  planSetupTransaction,
  recoverSetupTransactionV2,
} from './utils/skillReferenceSetup'
import { SET_UP_AI_CHAT_COMMAND, startOverBy } from './utils/startOverBy'
import {
  PUT_FOLDER_IN_PLACE_OR_REMOVE_LINK,
  REMOVE_LINK_OR_RENAME_IT,
  stepPastNoRealFolder,
} from './utils/stepPastNoRealFolder'
import { StorageLockHeldError } from './utils/storageLockHeldError'
import { systemErrorCode } from './utils/systemErrorCode'
import { unopenedFileCode } from './utils/unopenedFileCode'
import { withStorageLock } from './utils/withStorageLock'

export type { SkillDeploymentOptions, SkillHost }

/** The host the running command is for, named as every sentence names it. @returns "Cursor" or "Devin Desktop". @example hostLabel() // => "Cursor" */
const hostLabel = (): string => currentSkillHost().label

/** The removal command of the host the running command is for. @returns Its title. @example removalCommand() // => "Codebook: Remove Managed Cursor Skill" */
const removalCommand = (): string => currentSkillHost().removalCommand

const SKILL_RELATIVE_PATH = join('skills', 'codebook', 'SKILL.md')
const WIKI_PUBLISHER_RELATIVE_PATH = join(
  'skills',
  'codebook',
  'publish-wiki.mjs',
)
/** The skill folder of an installation, the folder that holds the entry, the Wiki publisher and the `references` folder, by its path inside the installation. */
const SKILL_FOLDER_RELATIVE_PATH = join('skills', 'codebook')
const WIKI_PUBLISHER_PATH_MARKER = '{{CODEBOOK_PUBLISHER_PATH}}'
/** The reference files of the bundled skill, by their path inside the skill folder that holds the publisher, written with `/` on every system ({@link referencePathIn}): the entry routes each kind of request to one and sends the chat to that folder, so setup and reconnect refuse an installation that lacks one ({@link refusalOfSkillReferences}); those about figures come from the publisher's own list ({@link WIKI_FIGURE_REFERENCES}), and the receipt names them in this form, never as full paths ({@link packageSkill}), so an older window leaves a newer window's copy only while the files that copy's receipt names are usable ({@link isRecordedInstallationUnusable}). */
const SKILL_REFERENCE_RELATIVE_PATHS = [
  'browser-and-server-runs.md',
  'test-extension-script-runs.md',
  'deepwiki.md',
  'wiki-check.md',
  'wiki-recovery.md',
  ...WIKI_FIGURE_REFERENCES,
  'explainer-recorded.md',
  'laravel-runs.md',
].map((name) => `references/${name}`)
/** The files the Wiki publisher loads when it runs, by their path inside the installation: its own modules, the page shell it prints into, and the extension's reading of source files. A test holds the list equal to what the publisher's modules import. Without one of them every Wiki update fails, so setup and reconnect refuse such an installation as they refuse one without the publisher ({@link assertPublisherIsWhole}). */
const WIKI_PUBLISHER_PART_RELATIVE_PATHS = [
  'skills/codebook/render-wiki.mjs',
  'skills/codebook/render-wiki-diagrams.mjs',
  'skills/codebook/diagram-layout.mjs',
  'skills/codebook/wiki-draft.mjs',
  ...WIKI_FIGURE_MODULES.map((name) => `skills/codebook/${name}`),
  'skills/codebook/reader-shell.html',
  'dist/wikiFigureSource.js',
]
/** The most bytes one reference file of the skill may hold: Antigravity's agent reads a file 46,080 bytes at a time and stops after its first read, so a larger reference would be read only in part. The package check refuses the same size (`SKILL_REFERENCE_MAX_BYTES` in `scripts/utils/packageConstants.mjs`); the extension cannot import that file, which the VSIX does not ship, so a test holds the two equal. */
export const SKILL_REFERENCE_MAX_BYTES = 46_080
/** What a reconnect answers for a skill it will not touch; {@link verifyManagedCursorSkill} decides it under the storage lock. */
const CHANGED_SKILL_REFUSAL = (skillPath: string): string =>
  `${hostLabel()} skill is missing or was changed: ${skillPath}. Run ${SET_UP_AI_CHAT_COMMAND}; Codebook will not overwrite another edit.`

/** The step that lets a setup finish while a file that is not Codebook's stands at the skill's path: setup dropped its record when it refused, so the file is not adopted again, whatever is done to it. On a first install the skill folder must be empty, which is why the sentence says "out of its folder" and not "rename". */
const FREE_THE_SKILL_PATH_THEN_SET_UP_AGAIN = `Codebook leaves that file alone as long as it is there. To install Codebook's skill, delete that file or move it out of its folder, then run ${SET_UP_AI_CHAT_COMMAND} again.`

/** What setup answers when a file that is not the installed skill stands at the skill's path while setup runs: a file that took the path in the instant before a first setup's link, or one that replaced the installed skill during an update. The file is the learner's and stays in place. */
const SKILL_CHANGED_DURING_SETUP = (skillPath: string): string =>
  `The ${hostLabel()} skill changed during setup: ${skillPath}. Codebook preserved it. ${FREE_THE_SKILL_PATH_THEN_SET_UP_AGAIN}`

/** What setup answers when the installed skill was edited in place while an update ran: the receipt still names that file, so the next setup adopts it again once its content is back, and installs anew when the file is gone. */
const SKILL_EDITED_DURING_SETUP = (skillPath: string): string =>
  `The ${hostLabel()} skill was edited during setup: ${skillPath}. Codebook preserved it. Undo that edit in the file, or delete or rename the file, then run ${SET_UP_AI_CHAT_COMMAND} again.`

/** What setup answers when the installed skill was taken away while an update ran: nothing is left to preserve, and the next setup installs the skill again. */
const SKILL_REMOVED_DURING_SETUP = (skillPath: string): string =>
  `The ${hostLabel()} skill was removed while setup ran: ${skillPath}. Codebook changed no file. Run ${SET_UP_AI_CHAT_COMMAND} again to install it.`

/** What setup answers when the skill it had just published changed before setup compared it: the receipt does not name that file (none on a first install, the previous skill on an update), so it is not adopted again. */
const PUBLISHED_SKILL_CHANGED_DURING_SETUP = (skillPath: string): string =>
  `The published ${hostLabel()} skill changed during setup: ${skillPath}. Codebook preserved it. ${FREE_THE_SKILL_PATH_THEN_SET_UP_AGAIN}`

/** How a removal that found a file of the learner at the skill's path ends: Codebook removes no file that is not its own, and once the learner took the file away the removal has nothing left to remove and finishes. */
const FINISH_REMOVAL_WITHOUT_THAT_FILE = (): string =>
  `To finish the removal, delete or rename that file, then run ${removalCommand()} again.`

/** What removal answers when the skill file changed between its check and its move away: the file is back in place and is the learner's now. */
const SKILL_CHANGED_DURING_REMOVAL = (skillPath: string): string =>
  `The ${hostLabel()} skill changed during removal: ${skillPath}. Codebook did not remove it and left it in place. ${FINISH_REMOVAL_WITHOUT_THAT_FILE()}`

/** What setup answers for the installed skill file with other bytes than Codebook wrote (the same file, edited in place): setup leaves it alone, adopts it again once its content is back, and installs its skill anew when the file is gone from its path. */
const SKILL_EDITED_AFTER_SETUP = (skillPath: string): string =>
  `The managed ${hostLabel()} skill was edited after setup: ${skillPath}. Codebook preserved it. Undo that edit in the file, or delete or rename the file, then run ${SET_UP_AI_CHAT_COMMAND} again.`

/** What setup answers for a file that took the place of the skill Codebook installed (another inode): setup leaves it alone, and installs its skill again once the path is free. */
const SKILL_REPLACED_AFTER_SETUP = (skillPath: string): string =>
  `The managed ${hostLabel()} skill was replaced after setup: ${skillPath}. Codebook preserved it. Codebook leaves that file alone as long as it is there. To install Codebook's skill again, delete or rename that file, then run ${SET_UP_AI_CHAT_COMMAND} again.`

/** What setup answers for the skill file a removal had taken away when it stands at the skill's path again (moved back by hand): the receipt says removed, so setup does not adopt it, and installs its skill once the path is free. */
const SKILL_BACK_AFTER_REMOVAL = (skillPath: string): string =>
  `A codebook skill appeared after managed removal: ${skillPath}. Codebook preserved it. Codebook leaves that file alone as long as it is there. To install Codebook's skill again, delete or rename that file, then run ${SET_UP_AI_CHAT_COMMAND} again.`

/** What removal answers for a file that took the place of the skill Codebook installed. */
const SKILL_REPLACED_BEFORE_REMOVAL = (skillPath: string): string =>
  `The ${hostLabel()} skill was replaced after setup: ${skillPath}. Codebook preserved it. Codebook leaves that file alone as long as it is there. ${FINISH_REMOVAL_WITHOUT_THAT_FILE()}`

/** What removal answers for the installed skill file with other bytes than Codebook wrote. */
const SKILL_EDITED_BEFORE_REMOVAL = (skillPath: string): string =>
  `The ${hostLabel()} skill was edited after setup: ${skillPath}. Codebook preserved it. Codebook leaves that file alone as long as it is there. ${FINISH_REMOVAL_WITHOUT_THAT_FILE()}`

/** What removal answers while a setup's record stands in Codebook's storage: only a setup settles what that setup had staged or moved, so the sentence names the setup first and the removal, which the learner asked for, after it. */
const SETUP_INTERRUPTED_BEFORE_REMOVAL = (): string =>
  `${hostLabel()} skill setup is interrupted. Run ${SET_UP_AI_CHAT_COMMAND} to recover, then run ${removalCommand()} again.`

/**
 * Says how a setup finishes while a skill folder that Codebook has no receipt for stands under the name `codebook`; the end of both refusals of {@link deploySkill} for such a folder. What is in it is the learner's: the sentence says how to keep it beside Codebook's skill, how to make room without it, and that Codebook leaves it alone where it stays, never to delete it.
 * @param folder - The folder as the sentence names it: "that folder" where the refusal named its path before, or "its folder <path>".
 * @returns The sentences, the first with its capital.
 * @example makeRoomForCodebooksSkill('that folder') // => "To keep it beside Codebook's skill, rename that folder; to make room without it, move the folder elsewhere. Then run Codebook: Set Up AI Chat again. If you keep it where it is, Codebook leaves it alone and installs no skill."
 */
function makeRoomForCodebooksSkill(folder: string): string {
  return `To keep it beside Codebook's skill, rename ${folder}; to make room without it, move the folder elsewhere. Then run ${SET_UP_AI_CHAT_COMMAND} again. If you keep it where it is, Codebook leaves it alone and installs no skill.`
}

/** The name of a file a setup stages its new skill in, beside the skill folder ({@link writeStagedBytes}); a setup's record is valid only with such a name, and only such a name is looked at as a staged file no record names ({@link removeUnrecordedStages}). */
const STAGED_NAME_PATTERN = /^\.codebook-stage-[a-f0-9-]+\.tmp$/

/** The publisher a deployed skill names, as its receipt records it: the deploying installation's `publish-wiki.mjs`. Absent for a skill that names no publisher and in a record written before the path was recorded. */
type RecordedPublisher = { publisherPath?: string }

/** The reference files a deployed skill sends its chat to, as its receipt records them: their paths inside the deploying installation's skill folder, the folder that holds its publisher (`references/deepwiki.md`, never a full path, so the record stays small and names no file outside that folder: {@link isReferencePathInSkillFolder}), and the most bytes each may hold there. Absent in a record of 0.2.165 or earlier, which recorded neither, and in one that names an empty list or paths this version does not accept; an older window judges such a copy by its publisher alone ({@link isRecordedInstallationUnusable}). */
type RecordedReferences = {
  referencePaths?: readonly string[]
  referenceMaxBytes?: number
}

/** What a receipt records of the installation that deployed the skill, so a window of another version can judge that installation by what it holds, not by its own layout ({@link isRecordedInstallationUnusable}). */
type RecordedInstallation = RecordedPublisher & RecordedReferences

/** Canonical skill destination recorded on ownership receipts and journals whenever an opted-in home ancestor symlink was traversed. */
type RecordedResolvedTarget = {
  resolvedTargetPath?: string
}

/** Verified logical and physical coordinates for one managed skill operation. */
type VerifiedSkillDestination = {
  /** Logical user-facing path (`~/.config/devin/skills/codebook/SKILL.md`), kept in user messages and receipts. */
  targetPath: string
  /** Verified `.../skills/codebook` directory actually read/written on disk (canonical when an opted-in symlink was traversed; logical otherwise). */
  workingDirectory: string
  /** Verified `.../skills/codebook/SKILL.md` path actually read/written on disk. */
  workingTargetPath: string
  /** Verified `.../skills` parent directory where staged temporary files are written. */
  workingParent: string
  /** Canonical `SKILL.md` path when an opted-in ancestor symlink was traversed; `undefined` when all ancestors are real directories. */
  resolvedTargetPath: string | undefined
}

type SkillReceipt = {
  schemaVersion: 1
  targetPath: string
  skillSha256: string
  skillVersion: string
  extensionVersion: string
  installed: boolean
  device: RecordedFileId
  inode: RecordedFileId
  transactionId?: string
} & RecordedInstallation &
  RecordedResolvedTarget

type PendingSkill = {
  schemaVersion: 1
  targetPath: string
  stagedPath: string
  skillSha256: string
  skillVersion: string
  extensionVersion: string
  device: RecordedFileId
  inode: RecordedFileId
  previous?: SkillReceipt
  displacedPath?: string
  retiredPath?: string
} & RecordedInstallation &
  RecordedResolvedTarget

type PendingRemoval = {
  schemaVersion: 1
  targetPath: string
  displacedPath: string
  retiredPath: string
  owner: SkillReceipt
} & RecordedResolvedTarget

/** What a reconnect finds when it compares the receipt, the deployed file and this installation's packaged skill. */
type ManagedSkillState =
  | { kind: 'changed'; path?: string }
  | { kind: 'current' | 'newer' | 'outdated'; receipt: SkillReceipt }

export type CursorSkillResult = {
  /** What the setup or the reconnect did. */
  status: 'installed' | 'updated' | 'restored' | 'current'
  path: string
  sha256: string
  version: string
}

/**
 * How a removal ended for the skill; the removal command's notices word each ({@link cursorRemovalNotice}, {@link cursorCatalogCleanupNotice}).
 * - `removed`: this removal took Codebook's skill away, or found its file or folder already gone and recorded that
 * - `already-removed`: the receipt says an earlier removal took the skill away; nothing was left to do for the skill
 * - `not-installed`: no receipt is there, so Codebook knows no skill as its own (it was never set up here, or the learner deleted the receipt as an invalid record's sentence says); no file was changed
 */
export type CursorSkillRemovalStatus =
  'removed' | 'already-removed' | 'not-installed'

/** What {@link removeManagedCursorSkill} answers: how the removal ended, the managed skill path, and the digest and version of the skill the receipt named (absent without a receipt). */
export type CursorSkillRemoval = {
  status: CursorSkillRemovalStatus
  path: string
  sha256?: string
  version?: string
}

/** Classifies absent-file reads during {@link deployCursorSkill} without masking other I/O failures. @param error - File operation failure. @returns True only for `ENOENT`. @example isMissing(Object.assign(new Error('missing'), { code: 'ENOENT' })) // => true */
function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** Identifies skill bytes for {@link deployCursorSkill} receipts and ownership checks. @param bytes - Exact skill body. @returns Its lowercase SHA-256 digest. @example sha256(Buffer.from('a')) // => 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb' */
function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Inspects a skill path before {@link deployCursorSkill} changes it, treating only absence as empty ({@link passIfMissing}). @param path - Exact file or directory path. @returns Its status with exact numbers (an inode number can be more than a number holds), or undefined when absent. @example await inspectedPath('/missing/codebook') // => undefined */
function inspectedPath(path: string): Promise<BigIntStats | undefined> {
  return lstat(path, { bigint: true }).catch(passIfMissing)
}

/** A file of the skill setup as one open file showed it: its bytes, and its status with exact numbers. Both are of one file, also when the path comes to name another file meanwhile. */
type SkillFileRead = { kind: 'read'; bytes: Buffer; status: BigIntStats }

/** Why a path of the skill setup was not read: it holds nothing, it holds a link, it holds a pipe, a device or a folder, or another file took it between the look at it and its open (only where the system's open cannot refuse a link, as on Windows). */
type UnreadSkillFileKind = 'missing' | 'link' | 'not-regular' | 'replaced'

/** What {@link lookAtSkillFile} found at a path. */
type SkillFileLook = SkillFileRead | { kind: UnreadSkillFileKind }

/** A regular file larger than the limit its look was given ({@link readOpenSkillFile}): nothing past the limit and one byte was read. `leastBytes` is the fewest bytes it is known to hold: its size by its status, or the limit and one byte for a file that grew past the limit while it was read. */
type TooLargeSkillFile = { kind: 'too-large'; leastBytes: bigint }

/** The kind of a path that {@link openWithoutFollowing} did not open, by the code of its error. */
const UNREAD_KIND_BY_OPEN_CODE: ReadonlyMap<string, UnreadSkillFileKind> =
  new Map([
    ['ENOENT', 'missing'],
    ['ELOOP', 'link'],
    ['ENOTREG', 'not-regular'],
    ['EREPLACED', 'replaced'],
  ])

/** The sentences for a path Codebook did not read, by what the path holds. */
type UnreadSkillFileSentences = Record<
  Exclude<UnreadSkillFileKind, 'missing'>,
  (path: string) => string
>

/** What a setup or a reconnect answers for a path another file took while Codebook opened it (only where the system's open cannot refuse a link): nothing was read, and the same command reads the path as it stands then. */
const ANOTHER_FILE_TOOK_THE_PLACE = (path: string): string =>
  `Another file took the place of ${path} while Codebook opened it, so it was not read. Run ${SET_UP_AI_CHAT_COMMAND} again.`

/** What a setup or a reconnect answers for the managed skill path when it did not read it: each sentence names the step after which a setup installs the skill again (the receipt is there, so a path that holds nothing is restored). */
const UNREAD_SKILL_SENTENCES_OF_SETUP: UnreadSkillFileSentences = {
  link: (path) =>
    `Codebook will not read through a link: ${path}. Remove the link, then run ${SET_UP_AI_CHAT_COMMAND} again.`,
  'not-regular': (path) =>
    `Codebook will not change a non-regular skill file: ${path}. Delete or rename what stands at that path, then run ${SET_UP_AI_CHAT_COMMAND} again.`,
  replaced: ANOTHER_FILE_TOOK_THE_PLACE,
}

/** How a refusal ends for a file of the installation itself (the bundled skill, the Wiki publisher, a reference file of the skill), also one that is missing or invalid: the learner does not repair such a file, the extension is installed again, in the words of the README's section "Install the private VSIX" ("install the desired verified VSIX"), and the setup is run in the reopened window. */
const INSTALL_AGAIN_THEN_SET_UP_AGAIN = `That path is part of the Codebook installation. Install the verified VSIX again (README, "Install the private VSIX"), then run ${SET_UP_AI_CHAT_COMMAND} again.`

/** What the learner reads for a file of the installation itself (the bundled skill, the Wiki publisher, a reference file of the skill) that Codebook did not read: each sentence names the path, and a link and what is no regular file end with installing the extension again ({@link INSTALL_AGAIN_THEN_SET_UP_AGAIN}). */
const UNREAD_INSTALLED_FILE_SENTENCES: UnreadSkillFileSentences = {
  link: (path) =>
    `Codebook will not read through a link: ${path}. ${INSTALL_AGAIN_THEN_SET_UP_AGAIN}`,
  'not-regular': (path) =>
    `Codebook will not change a non-regular skill file: ${path}. ${INSTALL_AGAIN_THEN_SET_UP_AGAIN}`,
  replaced: ANOTHER_FILE_TOOK_THE_PLACE,
}

/** What the learner reads for the copy of the installed skill that Codebook keeps in its own storage when an update did not read it: each sentence names the path and the step after which a setup updates the skill (a path that holds nothing gets the copy anew). */
const UNREAD_SKILL_COPY_SENTENCES: UnreadSkillFileSentences = {
  link: (path) =>
    `Codebook will not read through a link: ${path}. Put the file itself at that path or remove the link, then run ${SET_UP_AI_CHAT_COMMAND} again.`,
  'not-regular': UNREAD_SKILL_SENTENCES_OF_SETUP['not-regular'],
  replaced: ANOTHER_FILE_TOOK_THE_PLACE,
}

/** What a removal answers for the managed skill path when it did not read it: each sentence names the step after which the removal finishes, and the removal as the command to run again. */
const UNREAD_SKILL_SENTENCES_OF_REMOVAL: UnreadSkillFileSentences = {
  link: (path) =>
    `Codebook will not read through a link: ${path}. To finish the removal, remove the link, then run ${removalCommand()} again.`,
  'not-regular': (path) =>
    `Codebook will not change a non-regular skill file: ${path}. To finish the removal, delete or rename what stands at that path, then run ${removalCommand()} again.`,
  replaced: (path) =>
    `Another file took the place of ${path} while Codebook opened it, so it was not read. Run ${removalCommand()} again.`,
}

/**
 * A file of the skill setup that exists and that this user could not open at that moment; thrown by {@link lookAtSkillFile}, which every read of the setup goes through, and worded at the command's entry with the command that was run ({@link wordingUnopenedFiles}).
 * It is an end of the command and no answer: a check that asks "is this the file Codebook wrote?" must not hear "no" for a file nobody could look at.
 * @example throw new UnopenedSkillFile('/home/user/.cursor/skills/codebook/SKILL.md', 'EBUSY', error)
 */
class UnopenedSkillFile extends Error {
  /**
   * @param path - The file that could not be opened.
   * @param code - The system's code for the refused open ({@link unopenedFileCode}).
   * @param cause - What the open threw.
   */
  constructor(
    readonly path: string,
    readonly code: string,
    cause: unknown,
  ) {
    super(`${code}: the file could not be opened: ${path}`, { cause })
  }
}

/**
 * Runs a command of the skill setup and words a file it could not open with the command that was run; the three entries go through it: {@link deployCursorSkill} and {@link verifyManagedCursorSkill} with the setup, {@link removeManagedCursorSkill} with the removal; and so does the check of the installation's own files ({@link checkInstalledSkill}).
 * @param commandToRunAgain - The command the learner ran (a reconnect names the setup).
 * @param run - The command's work.
 * @param subject - What the file is, as the sentence begins: a file of the running host's skill setup unless the caller names another.
 * @returns What `run` returned.
 * @throws For an {@link UnopenedSkillFile}: the sentence that names the file, the step and the command ({@link describeUnopenedFile}), with the system's error as its cause; everything else `run` throws, as it is.
 * @example await wordingUnopenedFiles('Codebook: Set Up AI Chat', () => deploySkill(extensionPath, storageRoot, homeRoot, 'setup'))
 */
async function wordingUnopenedFiles<Result>(
  commandToRunAgain: string,
  run: () => Promise<Result>,
  subject = `A file of the ${hostLabel()} skill setup`,
): Promise<Result> {
  try {
    return await run()
  } catch (error) {
    if (!(error instanceof UnopenedSkillFile)) throw error
    throw new Error(
      describeUnopenedFile(subject, error.path, error.code, commandToRunAgain),
      { cause: error.cause },
    )
  }
}

/**
 * Takes the status and the bytes of an open file, for {@link lookAtSkillFile}: both come from the one file that was opened.
 * @param file - The file {@link openWithoutFollowing} opened.
 * @param maxBytes - The most bytes the caller takes: the check of the installation's references passes {@link SKILL_REFERENCE_MAX_BYTES}, so a huge file at a reference's path is never read into memory; every other caller passes none and gets the whole file.
 * @returns
 * - `read` with the bytes and the status of a regular file (with a limit: one that holds at most `maxBytes` bytes, read with reads of at most `maxBytes` and one byte in all, {@link readUpToLimit})
 * - `too-large` with a limit, for a regular file whose status size is over it (nothing is read; `leastBytes` is that size) or that grew past it while it was read (`leastBytes` is the limit and one byte)
 * - `not-regular` for a pipe, a device or a folder, which the open lets through where the system has `O_NOFOLLOW`
 * @example
 * await readOpenSkillFile(file) // => { kind: 'read', bytes, status }
 * await readOpenSkillFile(fileOfThreeGibibytes, 46_080) // => { kind: 'too-large', leastBytes: 3221225472n }
 */
function readOpenSkillFile(file: FileHandle): Promise<SkillFileLook>
function readOpenSkillFile(
  file: FileHandle,
  maxBytes: number,
): Promise<SkillFileLook | TooLargeSkillFile>
async function readOpenSkillFile(
  file: FileHandle,
  maxBytes?: number,
): Promise<SkillFileLook | TooLargeSkillFile> {
  const status = await file.stat({ bigint: true })
  if (!status.isFile()) return { kind: 'not-regular' }
  if (maxBytes === undefined)
    return { kind: 'read', bytes: await file.readFile(), status }
  // The size first: a file over the limit is answered without a read.
  if (status.size > BigInt(maxBytes))
    return { kind: 'too-large', leastBytes: status.size }
  const bytes = await readUpToLimit(file, Number(status.size), maxBytes)
  // No bytes: the file grew past the limit after its status was taken.
  return bytes
    ? { kind: 'read', bytes, status }
    : { kind: 'too-large', leastBytes: BigInt(maxBytes) + 1n }
}

/**
 * Reads one file of the skill setup (the skill, the bundled skill, a record, a retained file) without following a link, and takes its bytes and its status from the one file it opened; every read of {@link deployCursorSkill}, {@link verifyManagedCursorSkill} and {@link removeManagedCursorSkill} goes through it.
 * A look at the path followed by a read of the path could read another file: a link that took the path in between would be read through. {@link openWithoutFollowing} refuses that on every system.
 * @param path - Exact file path.
 * @param maxBytes - The most bytes the caller takes ({@link readOpenSkillFile}); none for the whole file.
 * @returns
 * - `read` with the bytes and the status of the regular file at the path
 * - `too-large` with a limit, for a regular file larger than it ({@link readOpenSkillFile})
 * - `missing`, `link`, `not-regular` or `replaced` when nothing was read ({@link UnreadSkillFileKind})
 * @throws
 * - {@link UnopenedSkillFile} for a file that exists and that this user could not open at that moment ({@link unopenedFileCode}): no caller may take such a file for one that is missing, changed or not Codebook's, so it is no answer but an end of the command, which the command's entry words ({@link wordingUnopenedFiles})
 * - Every other failure of the open or the read as it is: the system's own text
 * @example await lookAtSkillFile('/home/user/.cursor/skills/codebook/SKILL.md') // => { kind: 'read', bytes, status }
 */
function lookAtSkillFile(path: string): Promise<SkillFileLook>
function lookAtSkillFile(
  path: string,
  maxBytes: number,
): Promise<SkillFileLook | TooLargeSkillFile>
async function lookAtSkillFile(
  path: string,
  maxBytes?: number,
): Promise<SkillFileLook | TooLargeSkillFile> {
  let file
  try {
    file = await openWithoutFollowing(path)
  } catch (error) {
    const kind = UNREAD_KIND_BY_OPEN_CODE.get(systemErrorCode(error))
    if (kind) return { kind }
    const code = unopenedFileCode(error)
    throw code ? new UnopenedSkillFile(path, code, error) : error
  }
  try {
    return maxBytes === undefined
      ? await readOpenSkillFile(file)
      : await readOpenSkillFile(file, maxBytes)
  } finally {
    await file.close()
  }
}

/**
 * Reads a regular file of the skill setup with its status, for the callers that compare the file with a receipt ({@link deploySkill}, {@link removeManagedCursorSkill}) and through {@link regularFile} for those that need the bytes alone.
 * @param path - Exact file path.
 * @param sentences - What the learner reads when the path was not read: {@link UNREAD_SKILL_SENTENCES_OF_SETUP} or {@link UNREAD_SKILL_SENTENCES_OF_REMOVAL} for the managed skill path, by the command that reads it; {@link UNREAD_INSTALLED_FILE_SENTENCES} for a file of the installation and {@link UNREAD_SKILL_COPY_SENTENCES} for the copy of the installed skill in Codebook's storage.
 * @param kindsReadAsAbsent - What counts as "no file there" besides a path that holds nothing; a reconnect's look adds `replaced` ({@link inspectManagedSkill}).
 * @returns The bytes and the status of the one file that was opened, or undefined when the path holds nothing (or one of `kindsReadAsAbsent`).
 * @throws With the sentence that fits what the path holds: a link, a pipe, a device or a folder, or a file that was replaced while it was opened.
 * @example await readRegularFile('/missing/SKILL.md', UNREAD_INSTALLED_FILE_SENTENCES) // => undefined
 */
async function readRegularFile(
  path: string,
  sentences: UnreadSkillFileSentences,
  kindsReadAsAbsent: readonly UnreadSkillFileKind[] = [],
): Promise<SkillFileRead | undefined> {
  const look = await lookAtSkillFile(path)
  if (look.kind === 'read') return look
  if (look.kind === 'missing' || kindsReadAsAbsent.includes(look.kind))
    return undefined
  throw new Error(sentences[look.kind](path))
}

/** Reads the bytes of a regular file of the skill setup that is not the managed skill itself, for {@link packageSkill} (the installation's files) and {@link deploySkill} (the copy of the installed skill), without reading through a link ({@link readRegularFile}). @param path - Exact file path. @param sentences - What the learner reads when the path was not read: {@link UNREAD_INSTALLED_FILE_SENTENCES} or {@link UNREAD_SKILL_COPY_SENTENCES}, by whose file the path is, because the step that works differs. @returns Its bytes, or undefined when absent. @throws With the sentence that fits a link, a path that is no regular file or a file that was replaced while it was opened. @example await regularFile('/missing/SKILL.md', UNREAD_INSTALLED_FILE_SENTENCES) // => undefined */
async function regularFile(
  path: string,
  sentences: UnreadSkillFileSentences,
): Promise<Buffer | undefined> {
  return (await readRegularFile(path, sentences))?.bytes
}

/** How the refusal begins for a folder of the skill's path that a setup or a removal found as a link or as no folder; the path and the step follow ({@link refuseUnlessRealFolder}). */
const NOT_A_FOLDER_REFUSAL =
  'Codebook will not follow a non-directory skill path'

/** How the refusal begins for a folder of the skill's path that a reconnect or a removal needs and that is gone, a link or no folder; the path and the step follow ({@link refuseUnlessRealFolder}). */
const MISSING_OR_REDIRECTED_REFUSAL =
  'Codebook will not follow a missing or redirected skill directory'

/** A folder on the way to the managed skill, with the way a link at it is taken out of the way ({@link stepPastNoRealFolder}). */
type SkillPathFolder = { path: string; linkStep: string }

/**
 * Names the two folders above the skill folder, `~/.cursor` and `~/.cursor/skills`, for {@link deploySkill}, {@link assertSkillParents} and {@link assertSkillParentsOfRemoval}: what a link at one of them points to holds the learner's other settings and skills.
 * @param homeRoot - The home folder whose `.cursor/skills` holds the skill folder.
 * @returns Both folders, the upper one first.
 * @example foldersAboveSkillFolder('/home/user') // => [{ path: '/home/user/.cursor', … }, { path: '/home/user/.cursor/skills', … }]
 */
function foldersAboveSkillFolder(homeRoot: string): SkillPathFolder[] {
  return currentSkillHost().foldersAbove.map((segments) => ({
    path: join(homeRoot, ...segments),
    linkStep: PUT_FOLDER_IN_PLACE_OR_REMOVE_LINK,
  }))
}

/** The skill folder of the host the running command is for. @param homeRoot - The home folder. @returns Its path. @example skillFolderPath('/home/user') // => '/home/user/.cursor/skills/codebook' */
function skillFolderPath(homeRoot: string): string {
  return join(homeRoot, ...currentSkillHost().skillFolder)
}

/**
 * Names the skill folder itself, `~/.cursor/skills/codebook`, for {@link deploySkill}, {@link assertSkillParents} and {@link assertSkillFolderNotRedirected}: what a link there points to may be a skill of the learner's own, so only the link is taken out of the way.
 * @param homeRoot - The home folder whose `.cursor/skills` holds the skill folder.
 * @returns The folder.
 * @example skillFolderOf('/home/user') // => { path: '/home/user/.cursor/skills/codebook', … }
 */
function skillFolderOf(homeRoot: string): SkillPathFolder {
  return {
    path: skillFolderPath(homeRoot),
    linkStep: REMOVE_LINK_OR_RENAME_IT,
  }
}

/**
 * Refuses a folder of the skill's path that is no real folder, with the step after which the command that was run finishes; every such refusal of {@link deploySkill}, {@link verifyManagedCursorSkill} and {@link removeManagedCursorSkill} goes through it.
 * @param status - What stands at the folder's path, looked at without following a link; `undefined` for a path that holds nothing, which is refused too (a caller for which that is no refusal does not ask).
 * @param folder - The folder and how a link at it is taken out of the way.
 * @param refusal - How the sentence begins: {@link NOT_A_FOLDER_REFUSAL} or {@link MISSING_OR_REDIRECTED_REFUSAL}.
 * @param commandToRunAgain - The command the learner ran, which the sentence names as the one to run again.
 * @throws For everything but a real folder: the beginning, the path and the step ({@link stepPastNoRealFolder}).
 * @example refuseUnlessRealFolder(await inspectedPath(folder.path), folder, NOT_A_FOLDER_REFUSAL, 'Codebook: Set Up AI Chat')
 */
function refuseUnlessRealFolder(
  status: Pick<BigIntStats, 'isDirectory' | 'isSymbolicLink'> | undefined,
  folder: SkillPathFolder,
  refusal: string,
  commandToRunAgain: string,
): void {
  const step = stepPastNoRealFolder(status, folder.linkStep, commandToRunAgain)
  if (step) throw new Error(`${refusal}: ${folder.path}. ${step}`)
}

/**
 * Refuses a real directory below an opted-in ancestor symlink when its POSIX ownership or world-writable permissions fail {@link isVerifiedOwnedSafeDirectory}.
 *
 * @param physicalPath - Canonical real directory path on disk.
 * @param logicalPath - Logical home-relative path shown in the refusal message.
 * @param refusal - Leading refusal sentence ({@link NOT_A_FOLDER_REFUSAL} or {@link MISSING_OR_REDIRECTED_REFUSAL}).
 * @param commandToRunAgain - Command title named in the refusal sentence.
 */
async function assertOwnedSafeDescendantDirectory(
  physicalPath: string,
  logicalPath: string,
  refusal: string,
  commandToRunAgain: string,
): Promise<void> {
  if (await isVerifiedOwnedSafeDirectory(physicalPath)) return
  throw new Error(
    `${refusal}: ${logicalPath}. That folder is world-writable or owned by another user, and Codebook leaves it as it is. Fix its permissions or ownership, then run ${commandToRunAgain} again.`,
  )
}

/** Builds a {@link VerifiedSkillDestination} for either an unlinked logical path or a canonical path anchored at an opted-in ancestor symlink. */
function buildSkillDestination(
  homeRoot: string,
  canonicalParent: string | undefined,
): VerifiedSkillDestination {
  const logicalDirectory = skillFolderPath(homeRoot)
  const targetPath = join(logicalDirectory, 'SKILL.md')
  if (canonicalParent === undefined) {
    return {
      targetPath,
      workingDirectory: logicalDirectory,
      workingTargetPath: targetPath,
      workingParent: dirname(logicalDirectory),
      resolvedTargetPath: undefined,
    }
  }
  const workingDirectory = join(canonicalParent, basename(logicalDirectory))
  const workingTargetPath = join(workingDirectory, 'SKILL.md')
  return {
    targetPath,
    workingDirectory,
    workingTargetPath,
    workingParent: canonicalParent,
    resolvedTargetPath: workingTargetPath,
  }
}

/** Creates one missing ancestor folder of `expected` for {@link resolveSkillAncestors}, ignoring `EEXIST` from concurrent creators. The way to it is walked once more first: a real folder above it can have become a link since its check, and the new folder would stand behind that link. */
async function createMissingAncestor(
  homeRoot: string,
  expected: VerifiedSkillDestination,
  physicalPath: string,
  refusal: string,
  commandToRunAgain: string,
): Promise<void> {
  await assertDestinationUnchanged(
    homeRoot,
    expected,
    refusal,
    commandToRunAgain,
  )
  // Another window or process may create this shared ancestor concurrently; fall through to verify what stands there.
  await mkdir(physicalPath, { mode: PRIVATE_DIRECTORY_MODE }).catch(
    (error: unknown) => {
      if (systemErrorCode(error) !== 'EEXIST') throw error
    },
  )
}

/** Verifies one ancestor folder step inside {@link resolveSkillAncestors}, returning the updated canonical directory once an opted-in symlink has been traversed. */
async function verifyAncestorStep(
  homeRoot: string,
  folder: SkillPathFolder,
  physicalPath: string,
  traversedSymlink: boolean,
  refusal: string,
  commandToRunAgain: string,
): Promise<{
  traversedSymlink: boolean
  nextCanonicalDir: string | undefined
}> {
  const inspected = await inspectedPath(physicalPath)
  if (inspected?.isSymbolicLink() && allowHomeSkillDirectorySymlinks()) {
    const resolved = await resolveVerifiedHomeAncestorSymlink(
      homeRoot,
      folder.path,
      inspected,
    )
    if (resolved !== undefined)
      return { traversedSymlink: true, nextCanonicalDir: resolved }
  }
  refuseUnlessRealFolder(inspected, folder, refusal, commandToRunAgain)
  if (!traversedSymlink)
    return { traversedSymlink: false, nextCanonicalDir: undefined }
  await assertOwnedSafeDescendantDirectory(
    physicalPath,
    folder.path,
    refusal,
    commandToRunAgain,
  )
  return { traversedSymlink: true, nextCanonicalDir: physicalPath }
}

/** Names the destination below a missing ancestor for {@link resolveSkillAncestors}: nothing stands there, but the canonical prefix of an opted-in symlink above it stays, so a receipt of another profile is still told apart. */
function destinationBelowMissingAncestor(
  homeRoot: string,
  missingFolders: readonly SkillPathFolder[],
  canonicalDir: string | undefined,
): VerifiedSkillDestination {
  const remainingParent =
    canonicalDir === undefined
      ? undefined
      : join(
          canonicalDir,
          ...missingFolders.map((entry) => basename(entry.path)),
        )
  return buildSkillDestination(homeRoot, remainingParent)
}

/**
 * Walks all ancestor folders strictly above `.../skills/codebook`, accepting verified opted-in in-`$HOME` symlinks and enforcing ownership/non-world-writable permissions on every real directory below an accepted symlink.
 * Once any opted-in symlink is accepted, all downstream paths stay anchored on its verified canonical directory rather than re-resolving the symlink.
 *
 * @param homeRoot - Home folder the skill path starts at.
 * @param options.createMissing - The destination whose missing folders are created, or `false` to create none. Each folder is checked against it right before it is created, so a symlink that switched to another profile gets no folder there.
 * @param options.allowMissing - Answers with the path below a missing folder instead of refusing it.
 * @returns The verified destination.
 * @throws For a folder that is redirected, unsafe or missing, and for a missing folder outside `createMissing`.
 * @example await resolveSkillAncestors(homeRoot, { createMissing: false, allowMissing: true, refusal: NOT_A_FOLDER_REFUSAL, commandToRunAgain: SET_UP_AI_CHAT_COMMAND })
 */
async function resolveSkillAncestors(
  homeRoot: string,
  options: {
    createMissing: VerifiedSkillDestination | false
    allowMissing: boolean
    refusal: string
    commandToRunAgain: string
  },
): Promise<VerifiedSkillDestination> {
  const folders = foldersAboveSkillFolder(homeRoot)
  let traversedSymlink = false
  let canonicalDir: string | undefined
  for (let index = 0; index < folders.length; index += 1) {
    const folder = folders[index]!
    const physicalPath =
      canonicalDir === undefined
        ? folder.path
        : join(canonicalDir, basename(folder.path))
    if (!(await inspectedPath(physicalPath))) {
      if (options.allowMissing)
        return destinationBelowMissingAncestor(
          homeRoot,
          folders.slice(index),
          canonicalDir,
        )
      if (options.createMissing)
        await createMissingAncestor(
          homeRoot,
          options.createMissing,
          physicalPath,
          options.refusal,
          options.commandToRunAgain,
        )
    }
    const step = await verifyAncestorStep(
      homeRoot,
      folder,
      physicalPath,
      traversedSymlink,
      options.refusal,
      options.commandToRunAgain,
    )
    traversedSymlink = step.traversedSymlink
    canonicalDir = step.nextCanonicalDir
  }
  return buildSkillDestination(homeRoot, canonicalDir)
}

/** Creates or verifies the real leaf `.../skills/codebook` folder on the verified destination when {@link deploySkill} prepares its owned paths. */
async function ensureLeafSkillDirectory(
  destination: VerifiedSkillDestination,
  homeRoot: string,
): Promise<void> {
  const folder = skillFolderOf(homeRoot)
  if (!(await inspectedPath(destination.workingDirectory))) {
    await mkdir(destination.workingDirectory, {
      mode: PRIVATE_DIRECTORY_MODE,
    }).catch((error: unknown) => {
      if (systemErrorCode(error) !== 'EEXIST') throw error
    })
  }
  refuseUnlessRealFolder(
    await lstat(destination.workingDirectory),
    folder,
    NOT_A_FOLDER_REFUSAL,
    SET_UP_AI_CHAT_COMMAND,
  )
  if (destination.resolvedTargetPath !== undefined)
    await assertOwnedSafeDescendantDirectory(
      destination.workingDirectory,
      folder.path,
      NOT_A_FOLDER_REFUSAL,
      SET_UP_AI_CHAT_COMMAND,
    )
}

/** Rejects a missing or redirected folder of the skill's path before a reconnect ({@link verifyManagedCursorSkill}) or a removal ({@link removeManagedCursorSkill}) reads the skill, returning the verified destination coordinates. */
async function assertSkillParents(
  homeRoot: string,
  commandToRunAgain: string,
): Promise<VerifiedSkillDestination> {
  const destination = await resolveSkillAncestors(homeRoot, {
    createMissing: false,
    allowMissing: false,
    refusal: MISSING_OR_REDIRECTED_REFUSAL,
    commandToRunAgain,
  })
  const leafFolder = skillFolderOf(homeRoot)
  refuseUnlessRealFolder(
    await inspectedPath(destination.workingDirectory),
    leafFolder,
    MISSING_OR_REDIRECTED_REFUSAL,
    commandToRunAgain,
  )
  if (destination.resolvedTargetPath !== undefined)
    await assertOwnedSafeDescendantDirectory(
      destination.workingDirectory,
      leafFolder.path,
      MISSING_OR_REDIRECTED_REFUSAL,
      commandToRunAgain,
    )
  return destination
}

/**
 * Refuses a skill folder that is a link, no folder, or (below an opted-in symlink) an unsafe real directory, before {@link deploySkill} or {@link removeManagedCursorSkill} reads below it; an absent leaf folder is allowed.
 */
async function assertSkillFolderNotRedirected(
  destination: VerifiedSkillDestination,
  homeRoot: string,
  commandToRunAgain: string,
): Promise<void> {
  const folder = skillFolderOf(homeRoot)
  const status = await inspectedPath(destination.workingDirectory)
  if (!status) return
  refuseUnlessRealFolder(
    status,
    folder,
    NOT_A_FOLDER_REFUSAL,
    commandToRunAgain,
  )
  if (destination.resolvedTargetPath !== undefined)
    await assertOwnedSafeDescendantDirectory(
      destination.workingDirectory,
      folder.path,
      NOT_A_FOLDER_REFUSAL,
      commandToRunAgain,
    )
}

/** Extracts an optional canonical `resolvedTargetPath` from a receipt or recovery journal. */
function recordedResolvedTarget(record: object): RecordedResolvedTarget {
  return 'resolvedTargetPath' in record &&
    typeof record.resolvedTargetPath === 'string' &&
    isFullPath(record.resolvedTargetPath)
    ? { resolvedTargetPath: record.resolvedTargetPath }
    : {}
}

/** Validates that an optional `resolvedTargetPath` field, when present in a receipt or journal, is a full path string. */
function assertValidOptionalResolvedTarget(
  value: object,
  subject: string,
  recordPath: string,
  targetPath: string,
  commandToRunAgain: string,
): void {
  if (!('resolvedTargetPath' in value)) return
  if (
    typeof value.resolvedTargetPath === 'string' &&
    isFullPath(value.resolvedTargetPath)
  )
    return
  throw invalidSkillRecord(subject, recordPath, targetPath, commandToRunAgain)
}

/** Throws when a recorded ownership receipt or journal belongs to a different resolved destination than `destination` (for example after a dotfiles profile switch). */
function assertResolvedDestinationMatches(
  recorded: RecordedResolvedTarget | undefined,
  destination: VerifiedSkillDestination,
  commandToRunAgain: string,
): void {
  if (!recorded) return
  if (recorded.resolvedTargetPath === destination.resolvedTargetPath) return
  const recordedLabel = recorded.resolvedTargetPath ?? destination.targetPath
  const currentLabel = destination.resolvedTargetPath ?? destination.targetPath
  throw new Error(
    `${hostLabel()} skill destination changed: ${destination.targetPath} now points to ${currentLabel}, while Codebook's ownership receipt belongs to ${recordedLabel}. Codebook left both locations untouched. Point ${destination.targetPath} back to ${recordedLabel}, or remove the earlier setup first, then run ${commandToRunAgain} again.`,
  )
}

/**
 * Settles a receipt read during {@link deploySkill} against `destination`:
 * - matching destination -> returns `receipt` unchanged;
 * - removed receipt (`installed: false`) for a different destination -> returns `undefined` so setup can install cleanly in a new dotfiles profile under normal collision checks;
 * - installed receipt (`installed: true`) for a different destination -> throws destination-changed refusal before any directory is created.
 */
function settleReceiptForSetupDestination(
  receipt: SkillReceipt | undefined,
  destination: VerifiedSkillDestination,
): SkillReceipt | undefined {
  if (!receipt) return undefined
  if (receipt.resolvedTargetPath === destination.resolvedTargetPath)
    return receipt
  if (!receipt.installed) return undefined
  assertResolvedDestinationMatches(receipt, destination, SET_UP_AI_CHAT_COMMAND)
  return receipt
}

/** Creates missing ancestor directories for {@link deploySkill} only after receipt and pending ownership checks succeeded, and only on the way to `expected`, so a symlink switched during setup leaves no empty folder in the other profile. */
async function ensureSetupAncestorsMatch(
  homeRoot: string,
  expected: VerifiedSkillDestination,
): Promise<VerifiedSkillDestination> {
  const destination = await resolveSkillAncestors(homeRoot, {
    createMissing: expected,
    allowMissing: false,
    refusal: NOT_A_FOLDER_REFUSAL,
    commandToRunAgain: SET_UP_AI_CHAT_COMMAND,
  })
  assertResolvedDestinationMatches(
    expected,
    destination,
    SET_UP_AI_CHAT_COMMAND,
  )
  return destination
}

/** Extracts an optional durable `transactionId` from `receipt.json` for `schemaVersion: 2` recovery boundary detection. */
function recordedTransactionId(record: object): { transactionId?: string } {
  return 'transactionId' in record && isValidTransactionId(record.transactionId)
    ? { transactionId: record.transactionId }
    : {}
}

/** Verifies an existing `.../skills/codebook/references` folder is a real, non-symlinked, user-owned safe directory. */
async function assertReferencesDirectorySafe(
  destination: VerifiedSkillDestination,
  physicalDir: string,
  logicalDir: string,
  status: BigIntStats,
  commandToRunAgain: string,
): Promise<void> {
  refuseUnlessRealFolder(
    status,
    { path: logicalDir, linkStep: REMOVE_LINK_OR_RENAME_IT },
    NOT_A_FOLDER_REFUSAL,
    commandToRunAgain,
  )
  if (destination.resolvedTargetPath !== undefined)
    await assertOwnedSafeDescendantDirectory(
      physicalDir,
      logicalDir,
      NOT_A_FOLDER_REFUSAL,
      commandToRunAgain,
    )
}

/** Refuses when the folders above the skill lead elsewhere than to `destination` by now, because an opted-in symlink switched or a real folder became a link: before {@link createMissingAncestor} creates a folder there, and before the recovery of an interrupted removal answers `removed` for a logical path that names another profile by then. Folders may be missing. */
async function assertDestinationUnchanged(
  homeRoot: string,
  destination: VerifiedSkillDestination,
  refusal: string,
  commandToRunAgain: string,
): Promise<void> {
  const current = await resolveSkillAncestors(homeRoot, {
    createMissing: false,
    allowMissing: true,
    refusal,
    commandToRunAgain,
  })
  assertResolvedDestinationMatches(destination, current, commandToRunAgain)
}

/** Refuses when the folders above the skill came to lead elsewhere while its files were read, before {@link inspectManagedSkill} or {@link deploySkill} answers `current` for a logical path that names another profile by then. */
async function assertReadDestinationUnchanged(
  homeRoot: string,
  destination: VerifiedSkillDestination,
): Promise<void> {
  const rechecked = await assertSkillParents(homeRoot, SET_UP_AI_CHAT_COMMAND)
  assertResolvedDestinationMatches(
    destination,
    rechecked,
    SET_UP_AI_CHAT_COMMAND,
  )
}

/** Says whether the folders above the skill still lead to `destination` right before moving or publishing: the opted-in symlink has its target, and folders that were real are no links. */
async function isSkillDestinationUnchanged(
  homeRoot: string,
  destination: VerifiedSkillDestination,
  commandToRunAgain: string,
): Promise<boolean> {
  const current = await resolveSkillAncestors(homeRoot, {
    createMissing: false,
    allowMissing: false,
    refusal: MISSING_OR_REDIRECTED_REFUSAL,
    commandToRunAgain,
  }).catch(() => undefined)
  return (
    current !== undefined &&
    current.resolvedTargetPath === destination.resolvedTargetPath
  )
}

/**
 * Builds the refusal for a record of the skill setup that cannot be trusted (edited by hand, damaged, or written in a form this version does not read); every check of a receipt, a setup record or a removal record refuses through it, so each names the record and the same way out.
 * Codebook deletes nothing on such a record: it proves no ownership. The way out names everything that has to go for a setup to finish from any state: the record, and the skill folder (without its record Codebook no longer knows the skill as its own and would refuse the folder as another skill's). Under a removal the same two deletions take the skill away, and the removal that is run again finds nothing of the skill left and goes on to the Cursor MCP config.
 * @param subject - What is invalid, as the sentence begins: "Cursor skill ownership receipt", for example.
 * @param recordPath - The file that holds the invalid record.
 * @param targetPath - The managed skill path, whose folder the sentence names.
 * @param commandToRunAgain - The command the learner ran, which the sentence names as the one to run again.
 * @returns The error, not thrown yet.
 * @example throw invalidSkillRecord('Cursor skill ownership receipt', '/private/cursor-skill/receipt.json', '/home/user/.cursor/skills/codebook/SKILL.md', 'Codebook: Set Up AI Chat')
 */
function invalidSkillRecord(
  subject: string,
  recordPath: string,
  targetPath: string,
  commandToRunAgain: string,
): Error {
  return new Error(
    `${subject} is invalid; no skill file was changed. To start over, delete ${recordPath} and the folder ${dirname(targetPath)} (first copy anything of yours out of that folder), then run ${commandToRunAgain} again.`,
  )
}

/**
 * Reads the bytes of a record of the skill setup (`receipt.json`, `pending.json`, `removal.json`), for {@link readReceipt}, {@link readPending} and {@link readPendingRemoval}.
 * A record path that holds a link, a folder or another non-file, or a file that was replaced while it was opened, is an invalid record like one with a wrong field: the sentences of the skill file ("Codebook will not change a non-regular skill file: …") named the wrong thing there and gave no way out that ends in a finished setup.
 * @param path - The record file.
 * @param subject - What the record is, for the refusal ({@link invalidSkillRecord}).
 * @param targetPath - The managed skill path.
 * @param commandToRunAgain - The command the learner ran, which the refusal names as the one to run again.
 * @returns The bytes of the regular file at the path, or undefined when the path holds nothing.
 * @throws With the sentence of an invalid record for everything else ({@link lookAtSkillFile} read nothing).
 * @example await readRecordBytes('/private/cursor-skill/receipt.json', 'Cursor skill ownership receipt', targetPath, 'Codebook: Set Up AI Chat') // => undefined when absent
 */
async function readRecordBytes(
  path: string,
  subject: string,
  targetPath: string,
  commandToRunAgain: string,
): Promise<Buffer | undefined> {
  const look = await lookAtSkillFile(path)
  if (look.kind === 'read') return look.bytes
  if (look.kind === 'missing') return undefined
  throw invalidSkillRecord(subject, path, targetPath, commandToRunAgain)
}

/**
 * Parses the text of a record of the skill setup, for {@link readReceipt}, {@link readPending} and {@link readPendingRemoval}; text that is no JSON is an invalid record like one with a wrong field.
 * @param bytes - The record file's bytes.
 * @param subject - What the record is, for the refusal ({@link invalidSkillRecord}).
 * @param recordPath - The record file.
 * @param targetPath - The managed skill path.
 * @param commandToRunAgain - The command the learner ran, which the refusal names as the one to run again.
 * @returns The parsed value, not validated yet.
 * @throws With the sentence of an invalid record when the text is no JSON.
 * @example parseRecordText(bytes, 'Cursor skill ownership receipt', receiptPath, targetPath, 'Codebook: Set Up AI Chat')
 */
function parseRecordText(
  bytes: Buffer,
  subject: string,
  recordPath: string,
  targetPath: string,
  commandToRunAgain: string,
): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    throw invalidSkillRecord(subject, recordPath, targetPath, commandToRunAgain)
  }
}

/**
 * Says whether a parsed record has the first schema and stands for this managed skill, for {@link parseReceipt}, {@link readPending} and {@link readPendingRemoval}.
 * @param value - The parsed record.
 * @param targetPath - The managed skill path.
 * @returns `true` for an object of schema 1 that names the path.
 * @example isRecordOfTarget({ schemaVersion: 1, targetPath: '/other/SKILL.md' }, '/home/user/.cursor/skills/codebook/SKILL.md') // => false
 */
function isRecordOfTarget(
  value: unknown,
  targetPath: string,
): value is Pick<SkillReceipt, 'schemaVersion' | 'targetPath'> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'schemaVersion' in value &&
    value.schemaVersion === 1 &&
    'targetPath' in value &&
    value.targetPath === targetPath
  )
}

/**
 * Says whether a record identifies the skill file it stands for: its bytes, the versions that wrote it and the file itself; for {@link parseReceipt} and {@link readPending}, whose records both hold these fields.
 * @param record - The parsed record.
 * @returns `true` when every field is there and well formed.
 * @example identifiesSkillFile({ skillSha256: 'not a digest' }) // => false
 */
function identifiesSkillFile(
  record: object,
): record is Pick<
  SkillReceipt,
  'skillSha256' | 'skillVersion' | 'extensionVersion' | 'device' | 'inode'
> {
  return (
    'skillSha256' in record &&
    typeof record.skillSha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(record.skillSha256) &&
    'skillVersion' in record &&
    typeof record.skillVersion === 'string' &&
    'extensionVersion' in record &&
    typeof record.extensionVersion === 'string' &&
    'device' in record &&
    isRecordedFileId(record.device) &&
    'inode' in record &&
    isRecordedFileId(record.inode)
  )
}

/** Validates a private owner receipt before {@link deployCursorSkill} trusts prior installation. @param value - Parsed journal data. @param targetPath - Expected managed skill path. @param recordPath - The file the value was read from (the receipt, or the setup or removal record that holds it as its previous owner), which the refusal names. @param commandToRunAgain - The command the learner ran, which the refusal names as the one to run again. @returns A validated receipt. @throws With the sentence of an invalid record ({@link invalidSkillRecord}). @example parseReceipt(record, '/home/user/.cursor/skills/codebook/SKILL.md', '/private/cursor-skill/receipt.json', 'Codebook: Set Up AI Chat') // => SkillReceipt */
function parseReceipt(
  value: unknown,
  targetPath: string,
  recordPath: string,
  commandToRunAgain: string,
): SkillReceipt {
  if (
    !isRecordOfTarget(value, targetPath) ||
    !identifiesSkillFile(value) ||
    !('installed' in value) ||
    typeof value.installed !== 'boolean'
  ) {
    throw invalidSkillRecord(
      `${hostLabel()} skill ownership receipt`,
      recordPath,
      targetPath,
      commandToRunAgain,
    )
  }
  assertValidOptionalResolvedTarget(
    value,
    `${hostLabel()} skill ownership receipt`,
    recordPath,
    targetPath,
    commandToRunAgain,
  )
  return {
    schemaVersion: 1,
    targetPath,
    skillSha256: value.skillSha256,
    skillVersion: value.skillVersion,
    extensionVersion: value.extensionVersion,
    installed: value.installed,
    device: value.device,
    inode: value.inode,
    ...recordedTransactionId(value),
    ...recordedPublisher(value),
    ...recordedReferences(value),
    ...recordedResolvedTarget(value),
  }
}

/**
 * Reads the publisher path a receipt or a pending record holds, for {@link parseReceipt} and for the receipt {@link deploySkill} adopts from an interrupted setup.
 * @param record - The parsed record; one written before the path was recorded has none.
 * @returns `{ publisherPath }` for a record that names the path as text, otherwise `{}`, so the key is absent from every receipt built from it.
 * @example
 * recordedPublisher({ publisherPath: '/extensions/laststance.codebook-0.2.29/skills/codebook/publish-wiki.mjs' }) // => { publisherPath: '/extensions/…/publish-wiki.mjs' }
 * recordedPublisher({ schemaVersion: 1 }) // => {}
 */
function recordedPublisher(record: object): RecordedPublisher {
  return 'publisherPath' in record && typeof record.publisherPath === 'string'
    ? { publisherPath: record.publisherPath }
    : {}
}

/**
 * Reads the reference files a receipt or a pending record names, for {@link parseReceipt} and for the receipt {@link deploySkill} adopts from an interrupted setup. A record of 0.2.165 or earlier names none, and a window of that version reads a newer record without these keys, since its parser takes only the keys it knows.
 * @param record - The parsed record.
 * @returns `{ referencePaths, referenceMaxBytes }` for a record that names a list of at least one path, each inside the skill folder ({@link isReferencePathInSkillFolder}), and a whole number of bytes above zero; otherwise `{}`, also for an empty list, which names no reference as a record of 0.2.165 does, and when one path is a full path, goes up with `..` or holds a `\` or a drive letter: the receipt built from it is judged by its publisher alone ({@link isRecordedInstallationUnusable}), and no path it names is ever read.
 * @example
 * recordedReferences({ referencePaths: ['references/deepwiki.md'], referenceMaxBytes: 46_080 }) // => the same two keys
 * recordedReferences({ referencePaths: ['/extensions/laststance.codebook-0.2.166/skills/codebook/references/deepwiki.md'], referenceMaxBytes: 46_080 }) // => {}
 * recordedReferences({ publisherPath: '/extensions/laststance.codebook-0.2.165/skills/codebook/publish-wiki.mjs' }) // => {}
 * recordedReferences({ referencePaths: [], referenceMaxBytes: 46_080 }) // => {}
 */
function recordedReferences(record: object): RecordedReferences {
  if (!('referencePaths' in record) || !('referenceMaxBytes' in record))
    return {}
  const { referencePaths, referenceMaxBytes } = record
  const isListOfPaths =
    Array.isArray(referencePaths) &&
    // An empty list names no reference, as a record without the list does, so the publisher alone decides.
    referencePaths.length > 0 &&
    referencePaths.every(
      (path) => typeof path === 'string' && isReferencePathInSkillFolder(path),
    )
  const isByteCount =
    typeof referenceMaxBytes === 'number' &&
    Number.isSafeInteger(referenceMaxBytes) &&
    referenceMaxBytes > 0
  return isListOfPaths && isByteCount
    ? // Each item is text already; the copy gives the list its type.
      { referencePaths: referencePaths.map(String), referenceMaxBytes }
    : {}
}

/** One name on a reference path a record holds: it begins with a letter, a digit or `_` and holds only those, `.` and `-`. So it is never empty, `.` or `..`, and holds no `\`, no `:` (a drive letter or a Windows stream) and no space, which Windows drops from the end of a name. */
const REFERENCE_PATH_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/

/**
 * Says whether a reference path a receipt or a pending record holds is one this version reads, for {@link recordedReferences}: a path inside the skill folder, written with `/`, each of whose names fits {@link REFERENCE_PATH_NAME_PATTERN}. Such a path is relative, holds no empty name, no `.` and no `..`, no `\` and no drive letter, so {@link referencePathIn} keeps it inside the skill folder on every system. The rule is stricter than those cases alone: a name it refuses makes the receipt one that names no reference, which is judged by its publisher alone, as 0.2.165 and earlier were.
 * @param relativePath - The path as the record holds it.
 * @returns `true` for a path inside the skill folder in the form this version writes; `false` for a full path, one that goes up, and one with an empty, `.` or `..` name, a `\` or a `:`.
 * @example
 * isReferencePathInSkillFolder('references/deepwiki.md') // => true
 * isReferencePathInSkillFolder('/extensions/laststance.codebook-0.2.166/skills/codebook/references/deepwiki.md') // => false
 * isReferencePathInSkillFolder('../../guides/wiki.md') // => false
 */
function isReferencePathInSkillFolder(relativePath: string): boolean {
  return relativePath
    .split('/')
    .every((name) => REFERENCE_PATH_NAME_PATTERN.test(name))
}

/**
 * Turns a reference path inside the skill folder into the file's path, for setup's own references ({@link installationFilesOf}) and for those a newer copy's receipt names ({@link isRecordedInstallationUnusable}).
 * @param skillFolder - The installation's skill folder, the folder that holds its publisher.
 * @param relativePath - A path inside it, written with `/` ({@link isReferencePathInSkillFolder}).
 * @returns The path with this system's separators.
 * @example referencePathIn('/ext/skills/codebook', 'references/deepwiki.md') // => '/ext/skills/codebook/references/deepwiki.md'
 */
function referencePathIn(skillFolder: string, relativePath: string): string {
  return join(skillFolder, ...relativePath.split('/'))
}

/** Loads an optional private receipt for {@link deployCursorSkill} without treating missing as corruption. @param path - Receipt path. @param targetPath - Expected skill path. @param commandToRunAgain - The command the learner ran, which a refusal of the receipt names as the one to run again. @returns A validated receipt, or undefined. @example await readReceipt('/private/receipt.json', '/home/user/.cursor/skills/codebook/SKILL.md', 'Codebook: Set Up AI Chat') // => undefined when absent */
async function readReceipt(
  path: string,
  targetPath: string,
  commandToRunAgain: string,
): Promise<SkillReceipt | undefined> {
  const bytes = await readRecordBytes(
    path,
    `${hostLabel()} skill ownership receipt`,
    targetPath,
    commandToRunAgain,
  )
  return bytes
    ? parseReceipt(
        parseRecordText(
          bytes,
          `${hostLabel()} skill ownership receipt`,
          path,
          targetPath,
          commandToRunAgain,
        ),
        targetPath,
        path,
        commandToRunAgain,
      )
    : undefined
}

/** Loads an optional private sibling-references receipt (`references-receipt.json`) without treating absence as corruption. */
async function readReferencesReceipt(
  path: string,
  targetPath: string,
  commandToRunAgain: string,
): Promise<SkillReferencesReceipt | undefined> {
  const subject = `${hostLabel()} skill reference ownership receipt`
  const bytes = await readRecordBytes(
    path,
    subject,
    targetPath,
    commandToRunAgain,
  )
  if (!bytes) return undefined
  return parseSkillReferencesReceipt(
    parseRecordText(bytes, subject, path, targetPath, commandToRunAgain),
    {
      subject,
      recordPath: path,
      targetPath,
      commandToRunAgain,
      makeInvalidError: invalidSkillRecord,
    },
  )
}

/** Settles `references-receipt.json` against `destination`, ignoring removed receipts from another dotfiles profile while refusing installed destination mismatches. */
function settleReferencesReceiptForSetupDestination(
  receipt: SkillReferencesReceipt | undefined,
  destination: VerifiedSkillDestination,
): SkillReferencesReceipt | undefined {
  if (!receipt) return undefined
  if (receipt.resolvedTargetPath === destination.resolvedTargetPath)
    return receipt
  if (!receipt.installed) return undefined
  assertResolvedDestinationMatches(receipt, destination, SET_UP_AI_CHAT_COMMAND)
  return receipt
}

/** Reads `pending.json` as either a multi-file `schemaVersion: 2` journal or a legacy `schemaVersion: 1` journal. */
async function readPendingAny(
  path: string,
  destination: VerifiedSkillDestination,
): Promise<PendingSkill | PendingSkillV2 | undefined> {
  const subject = `${hostLabel()} skill pending ownership record`
  const bytes = await readRecordBytes(
    path,
    subject,
    destination.targetPath,
    SET_UP_AI_CHAT_COMMAND,
  )
  if (!bytes) return undefined
  const parsed = parseRecordText(
    bytes,
    subject,
    path,
    destination.targetPath,
    SET_UP_AI_CHAT_COMMAND,
  )
  if (isSchemaVersion2Record(parsed)) {
    const record = parsePendingSkillV2(parsed, {
      subject,
      recordPath: path,
      targetPath: destination.targetPath,
      commandToRunAgain: SET_UP_AI_CHAT_COMMAND,
      makeInvalidError: invalidSkillRecord,
    })
    assertResolvedDestinationMatches(
      record,
      destination,
      SET_UP_AI_CHAT_COMMAND,
    )
    return record
  }
  return readPending(path, destination)
}

/** Reads `removal.json` as either a multi-file `schemaVersion: 2` journal or a legacy `schemaVersion: 1` journal. */
async function readPendingRemovalAny(
  path: string,
  destination: VerifiedSkillDestination,
  commandToRunAgain: string,
): Promise<PendingRemoval | PendingRemovalV2 | undefined> {
  const subject = `${hostLabel()} skill pending removal record`
  const bytes = await readRecordBytes(
    path,
    subject,
    destination.targetPath,
    commandToRunAgain,
  )
  if (!bytes) return undefined
  const parsed = parseRecordText(
    bytes,
    subject,
    path,
    destination.targetPath,
    commandToRunAgain,
  )
  if (isSchemaVersion2Record(parsed)) {
    const record = parsePendingRemovalV2(parsed, {
      subject,
      recordPath: path,
      targetPath: destination.targetPath,
      commandToRunAgain,
      makeInvalidError: invalidSkillRecord,
    })
    assertResolvedDestinationMatches(record, destination, commandToRunAgain)
    return record
  }
  return readPendingRemoval(path, destination, commandToRunAgain)
}

/** Limits a recovery file to Codebook's private storage or the skill's own volume when profiles span devices. @example isRetiredPath('/home/.cursor/skills/codebook/.codebook-retired-id.tmp', '/private/pending.json', '/home/.cursor/skills/codebook/SKILL.md') */
function isRetiredPath(
  candidate: unknown,
  recordPath: string,
  targetPath: string,
): boolean {
  return (
    typeof candidate === 'string' &&
    ((dirname(candidate) === dirname(recordPath) &&
      /^retired-[a-f0-9-]+\.SKILL\.md$/.test(basename(candidate))) ||
      (dirname(candidate) === dirname(targetPath) &&
        /^\.codebook-retired-[a-f0-9-]+\.tmp$/.test(basename(candidate))))
  )
}

/** Says whether a record's displaced file lies beside the managed skill under the name Codebook gives it, for {@link readPending} and {@link readPendingRemoval}. @example isDisplacedPath('/home/.cursor/skills/codebook/.codebook-displaced-1a2b.tmp', '/home/.cursor/skills/codebook/SKILL.md') // => true */
function isDisplacedPath(candidate: unknown, targetPath: string): boolean {
  return (
    typeof candidate === 'string' &&
    dirname(candidate) === dirname(targetPath) &&
    /^\.codebook-displaced-[a-f0-9-]+\.tmp$/.test(basename(candidate))
  )
}

/** Says whether a pending setup's staged file lies where Codebook stages one: beside the skill folder, under a staged name ({@link STAGED_NAME_PATTERN}); for {@link readPending}. @example isStagedPath('/tmp/skill.md', '/home/.cursor/skills/codebook/SKILL.md') // => false */
function isStagedPath(candidate: unknown, targetPath: string): boolean {
  return (
    typeof candidate === 'string' &&
    dirname(candidate) === dirname(dirname(targetPath)) &&
    STAGED_NAME_PATTERN.test(basename(candidate))
  )
}

/** Validates interrupted setup coordinates before {@link deployCursorSkill} resumes publication. @param path - Pending setup journal. @param destination - Verified skill destination. @returns A validated pending setup, or undefined. @example await readPending('/private/pending.json', destination) // => undefined when absent */
async function readPending(
  path: string,
  destination: VerifiedSkillDestination,
): Promise<PendingSkill | undefined> {
  const { targetPath, workingTargetPath } = destination
  const bytes = await readRecordBytes(
    path,
    `${hostLabel()} skill pending ownership record`,
    targetPath,
    SET_UP_AI_CHAT_COMMAND,
  )
  if (!bytes) return undefined
  const value: unknown = parseRecordText(
    bytes,
    `${hostLabel()} skill pending ownership record`,
    path,
    targetPath,
    SET_UP_AI_CHAT_COMMAND,
  )
  if (typeof value === 'object' && value !== null) {
    assertValidOptionalResolvedTarget(
      value,
      `${hostLabel()} skill pending ownership record`,
      path,
      targetPath,
      SET_UP_AI_CHAT_COMMAND,
    )
    assertResolvedDestinationMatches(
      recordedResolvedTarget(value),
      destination,
      SET_UP_AI_CHAT_COMMAND,
    )
  }
  /** Refuses the record for one part of it. */
  const refusal = (part: string): Error =>
    invalidSkillRecord(
      `${hostLabel()} skill pending ${part}`,
      path,
      targetPath,
      SET_UP_AI_CHAT_COMMAND,
    )
  if (
    !isRecordOfTarget(value, targetPath) ||
    !identifiesSkillFile(value) ||
    !('stagedPath' in value) ||
    !isStagedPath(value.stagedPath, workingTargetPath)
  )
    throw refusal('ownership record')
  if (
    'displacedPath' in value &&
    !isDisplacedPath(value.displacedPath, workingTargetPath)
  )
    throw refusal('displacement path')
  if (
    'retiredPath' in value &&
    !isRetiredPath(value.retiredPath, path, workingTargetPath)
  )
    throw refusal('private retention path')
  if ('previous' in value && value.previous !== undefined) {
    const previous = parseReceipt(
      value.previous,
      targetPath,
      path,
      SET_UP_AI_CHAT_COMMAND,
    )
    assertResolvedDestinationMatches(
      previous,
      destination,
      SET_UP_AI_CHAT_COMMAND,
    )
  }
  return value as PendingSkill
}

/** Validates interrupted removal coordinates before {@link deployCursorSkill} or cleanup recovers. @param path - Pending removal journal. @param destination - Verified skill destination. @param commandToRunAgain - The command the learner ran (a setup recovers a removal too), which a refusal of the record names as the one to run again. @returns A validated pending removal, or undefined. @example await readPendingRemoval('/private/removal.json', destination, 'Codebook: Remove Managed Cursor Skill') // => undefined when absent */
async function readPendingRemoval(
  path: string,
  destination: VerifiedSkillDestination,
  commandToRunAgain: string,
): Promise<PendingRemoval | undefined> {
  const { targetPath, workingTargetPath } = destination
  const bytes = await readRecordBytes(
    path,
    `${hostLabel()} skill pending removal record`,
    targetPath,
    commandToRunAgain,
  )
  if (!bytes) return undefined
  const value: unknown = parseRecordText(
    bytes,
    `${hostLabel()} skill pending removal record`,
    path,
    targetPath,
    commandToRunAgain,
  )
  if (typeof value === 'object' && value !== null) {
    assertValidOptionalResolvedTarget(
      value,
      `${hostLabel()} skill pending removal record`,
      path,
      targetPath,
      commandToRunAgain,
    )
    assertResolvedDestinationMatches(
      recordedResolvedTarget(value),
      destination,
      commandToRunAgain,
    )
  }
  if (
    !isRecordOfTarget(value, targetPath) ||
    !('displacedPath' in value) ||
    !isDisplacedPath(value.displacedPath, workingTargetPath) ||
    !('retiredPath' in value) ||
    !isRetiredPath(value.retiredPath, path, workingTargetPath) ||
    !('owner' in value)
  )
    throw invalidSkillRecord(
      `${hostLabel()} skill pending removal record`,
      path,
      targetPath,
      commandToRunAgain,
    )
  const owner = parseReceipt(value.owner, targetPath, path, commandToRunAgain)
  assertResolvedDestinationMatches(owner, destination, commandToRunAgain)
  return value as PendingRemoval
}

/** Rechecks a receipted skill during setup or recovery without trusting a volume device number that can change after restart. The inode number and the bytes are of one open file ({@link lookAtSkillFile}), and the path must still name that file afterwards. @param path - Exact managed skill path. @param owner - Recorded inode number and bytes. @returns Whether the same regular file still has its recorded inode number ({@link isSameFileId}: compared exactly) and content; `false` also for a path that holds nothing, a link or no regular file, and for a file that was replaced while it was opened. @example await matchesOwnedFile('/home/.cursor/skills/codebook/SKILL.md', receipt) */
async function matchesOwnedFile(
  path: string,
  owner: Pick<SkillReceipt, 'skillSha256' | 'inode'>,
): Promise<boolean> {
  const look = await lookAtSkillFile(path)
  if (look.kind !== 'read' || !isSameFileId(owner.inode, look.status.ino))
    return false
  return (
    sha256(look.bytes) === owner.skillSha256 &&
    (await inspectedPath(path))?.ino === look.status.ino
  )
}

/** Stages new bytes privately before {@link deployCursorSkill} atomically replaces an owned skill. @param directory - Owned staging directory. @param bytes - Complete skill body. @returns Path to the staged regular file. @example await writeStagedBytes('/private/cursor-skill', Buffer.from('skill')) // => staged path */
async function writeStagedBytes(
  directory: string,
  bytes: Buffer,
): Promise<string> {
  const path = join(directory, `.codebook-stage-${randomUUID()}.tmp`),
    handle = await open(path, 'wx', PRIVATE_FILE_MODE)
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } catch (error) {
    await handle.close()
    await unlink(path).catch(() => undefined)
    throw error
  }
  await handle.close()
  return path
}

/**
 * Removes a file under a staged name that no record names when it is provably Codebook's alone, for {@link removeUnrecordedStages}: removing it must lose nothing of the learner's.
 * A second name of the file at the skill's path goes as a name ({@link dropSecondNameOfOneFile}): that is a published skill's staged name, and the file keeps its own name, whoever wrote its bytes. A regular file that holds exactly the bundled skill as this installation packages it goes too. Everything else stays (other bytes under one name only, as an earlier version's staged skill or a file somebody wrote; a link; a folder; a file that could not be opened at that moment).
 * @param stagedPath - A path whose name fits {@link STAGED_NAME_PATTERN}.
 * @param targetPath - The managed skill path.
 * @param packagedSha256 - Digest of the skill this installation packages.
 * @example await removeProvablyCodebooksStage('/home/user/.cursor/skills/.codebook-stage-1.tmp', targetPath, packaged.sha256)
 */
async function removeProvablyCodebooksStage(
  stagedPath: string,
  managedTargets: readonly string[],
  packagedDigests: ReadonlySet<string>,
): Promise<void> {
  // A name that was removed is settled; one whose file could not be opened stays, and a later setup looks at it again.
  for (const targetPath of managedTargets) {
    if (
      (await dropSecondNameOfOneFile(targetPath, stagedPath)) !== 'not-one-file'
    )
      return
  }
  const look = await lookAtSkillFile(
    stagedPath,
    Math.max(SKILL_REFERENCE_MAX_BYTES, CURSOR_SKILL_RECEIPT_LIMIT_BYTES),
  )
  if (look.kind === 'read' && packagedDigests.has(sha256(look.bytes)))
    await unlink(stagedPath)
}

/**
 * Removes the staged files of earlier setups that no record names, for {@link deploySkill} under the storage lock once the setup's own record is settled: a setup that was killed between staging and its record, or whose record the learner deleted as a refusal said, leaves such a file, and nothing else would ever remove it.
 * Only a file that is provably Codebook's goes ({@link removeProvablyCodebooksStage}), covering both `SKILL.md` and packaged sibling references.
 * @param skillParent - `~/.cursor/skills`, where a setup stages.
 * @param managedTargets - Managed live paths (`SKILL.md` and sibling `references/*.md`).
 * @param packagedDigests - SHA-256 digests of the entry and packaged sibling references of this installation.
 * @example await removeUnrecordedStages('/home/user/.cursor/skills', [targetPath], new Set([packaged.sha256]))
 */
async function removeUnrecordedStages(
  skillParent: string,
  managedTargets: readonly string[],
  packagedDigests: ReadonlySet<string>,
): Promise<void> {
  for (const name of await readdir(skillParent)) {
    // Only Codebook's own staged names are looked at.
    if (!STAGED_NAME_PATTERN.test(name)) continue
    await removeProvablyCodebooksStage(
      join(skillParent, name),
      managedTargets,
      packagedDigests,
    )
  }
}

/** What setup answers when the record of an update would be larger than Codebook writes: it names the installed skill as the previous owner and paths of this home folder, storage and extension. Run removal then setup anew, which writes smaller records. */
const UPDATE_RECORD_TOO_LARGE = (): string =>
  `${hostLabel()} skill could not be updated: the record Codebook keeps of an update would be larger than it writes (${CURSOR_SKILL_RECEIPT_LIMIT_BYTES} bytes), because the paths of this home folder, of the editor's storage and of the installed extension are very long. No skill file was changed. Run ${removalCommand()}, then ${SET_UP_AI_CHAT_COMMAND}: the skill is installed anew then, which needs no such record.`

/** Removes only a matching abandoned stage while {@link deployCursorSkill} recovers setup. @param pending - Validated stage receipt. @returns After any owned stage is removed. @example await removeOwnedStage(pending) // => resolves */
async function removeOwnedStage(pending: PendingSkill): Promise<void> {
  if (await matchesOwnedFile(pending.stagedPath, pending))
    await unlink(pending.stagedPath)
}

/**
 * Retains the actual displaced skill during a recovery of {@link deployCursorSkill} or {@link removeManagedCursorSkill}, then checks its bytes.
 * @param path - Displaced live path.
 * @param retiredPath - Private retention path.
 * @param owner - Prior owner receipt.
 * @param wayOut - How the learner starts over when the record must stay, as the refusal ends: {@link startOverBy} with the record and the command that was run, and for a setup's record also what became of its staged file ({@link startOverFromSetupRecord}).
 * @returns After the displacement is safely retained.
 * @throws When both names hold a file, or the retained file is not the owner's: both stay, with the record, and the sentence names each kept file, because the way out deletes the record that names them.
 * @example await retireDisplaced('/home/user/.cursor/skills/codebook/.codebook-displaced-id.tmp', '/private/retired-id.SKILL.md', receipt, startOverBy('/private/cursor-skill/removal.json', 'Codebook: Remove Managed Cursor Skill')) // => resolves
 */
async function retireDisplaced(
  path: string,
  retiredPath: string,
  owner: SkillReceipt,
  wayOut: string,
): Promise<void> {
  const displaced = await inspectedPath(path),
    retired = await inspectedPath(retiredPath)
  if (displaced && retired)
    throw new Error(
      `${hostLabel()} skill displacement and private retention both exist; Codebook preserved both for inspection: ${path} and ${retiredPath}.${wayOut}`,
    )
  // Moving the actual file preserves a concurrent edit or replacement instead of unlinking it after an earlier check.
  if (displaced) await rename(path, retiredPath)
  if (
    (await inspectedPath(retiredPath)) &&
    !(await matchesOwnedFile(retiredPath, owner))
  )
    throw new Error(
      `The displaced ${hostLabel()} skill changed; Codebook retained its actual bytes privately for recovery as ${retiredPath}.${wayOut}`,
    )
}

/**
 * Words the way out of a setup's record that must stay, for every refusal of the setup's recovery that keeps it: the record to delete and the command to run again ({@link startOverBy}), and what the deleted record would leave without a name.
 * The staged file the record proves as Codebook's is gone by then ({@link removeOwnedStage} runs first). One that still stands under the staged name is not the file Codebook wrote (other bytes, or another file): Codebook does not delete it, and the sentence names it, so that the learner decides.
 * @param pending - The setup's record.
 * @param pendingPath - Its path.
 * @returns The sentence's end, with a leading space.
 * @example await startOverFromSetupRecord(pending, '/private/cursor-skill/pending.json') // => ' To start over, delete /private/cursor-skill/pending.json, then run Codebook: Set Up AI Chat again.'
 */
async function startOverFromSetupRecord(
  pending: PendingSkill,
  pendingPath: string,
): Promise<string> {
  const wayOut = startOverBy(pendingPath)
  return (await inspectedPath(pending.stagedPath))
    ? `${wayOut} What stands under the staged name ${pending.stagedPath} is not the file Codebook wrote there; Codebook left it, so look at it before you delete it.`
    : wayOut
}

/** Completes a pending displacement before {@link deployCursorSkill} publishes another body. @param pending - Validated setup journal. @param pendingPath - That journal's path, which a refusal names ({@link startOverBy}). @returns After prior bytes are retained. @example await removeOwnedDisplacement(pending, '/private/cursor-skill/pending.json') // => resolves */
async function removeOwnedDisplacement(
  pending: PendingSkill,
  pendingPath: string,
): Promise<void> {
  if (!pending.displacedPath) return
  if (!pending.previous || !pending.retiredPath)
    throw new Error(
      `${hostLabel()} skill displacement has no complete recovery record; Codebook left what stands under the displaced name ${pending.displacedPath} as it is.${await startOverFromSetupRecord(pending, pendingPath)}`,
    )
  await retireDisplaced(
    pending.displacedPath,
    pending.retiredPath,
    pending.previous,
    await startOverFromSetupRecord(pending, pendingPath),
  )
}

/**
 * Undoes what is left of a move of a skill file that is not Codebook's, for the setup's and the removal's recoveries ({@link settleDisplacedName}, {@link isRemovalOfChangedSkillUndone}, {@link removeManagedCursorSkill}): the file goes back to the skill's path where nothing stands there, and its displaced name is removed once it stands at its path ({@link dropSecondNameOfMovedFile}).
 * @param targetPath - The managed skill path.
 * @param displacedPath - The name the move gave the file.
 * @param commandToRunAgain - The command the learner ran, which both refusals name as the one to run again.
 * @returns `dropped` when no displaced name is left; `kept` when the displaced name holds a file and the skill's path another one.
 * @throws
 * - When the file system refuses to put the file back: the sentence that says where the file is kept ({@link describeRefusedLinkBack})
 * - When the file could not be opened, so nothing is known of the two names: the sentence that says to free the file ({@link describeUnopenedMovedFile}); both names and the caller's record stay, and the next run settles them
 * @example await undoMoveOfChangedSkill(targetPath, displacedPath, 'Codebook: Set Up AI Chat') // => 'dropped'
 */
async function undoMoveOfChangedSkill(
  targetPath: string,
  displacedPath: string,
  commandToRunAgain: string,
): Promise<'dropped' | 'kept'> {
  const undoing = await dropSecondNameOfMovedFile(
    targetPath,
    displacedPath,
    (code) =>
      describeRefusedLinkBack(
        `The ${hostLabel()} skill`,
        targetPath,
        code,
        displacedPath,
        commandToRunAgain,
      ),
  )
  if (undoing === 'unopened')
    throw new Error(
      describeUnopenedMovedFile(
        `The ${hostLabel()} skill`,
        targetPath,
        displacedPath,
        commandToRunAgain,
      ),
    )
  return undoing
}

/**
 * Puts Codebook's previous skill back at the skill's path, for {@link deploySkill} when it recovers an update that stopped after its move (a crash, or a link the file system refused): the previous skill stands under its displaced name and the skill's path holds nothing.
 * The link never replaces a file. A file system that refuses it refuses it at every try, so the refusal is the sentence the first try ended with, which names where the previous skill is kept ({@link describeRefusedSkillLink}).
 * @param pending - The setup's record; its displaced name holds the previous skill.
 * @param displacedPath - That name.
 * @param targetPath - The managed skill path.
 * @param pendingPath - The record's path.
 * @throws
 * - Every code but `EEXIST`: the sentence of a refused link with the kept path, with the refusal as its cause; the previous skill and the record stay
 * - A failure without a code: itself
 * @example await restorePreviousSkill(pending, pending.displacedPath, targetPath, pendingPath)
 */
async function restorePreviousSkill(
  pending: PendingSkill,
  displacedPath: string,
  targetPath: string,
  pendingPath: string,
): Promise<void> {
  try {
    await link(displacedPath, targetPath)
  } catch (error) {
    const code = systemErrorCode(error)
    // A file that took the path in this instant is the learner's: the previous skill is retained as for a changed skill.
    if (code === 'EEXIST')
      return settleChangedSkill(pending, targetPath, pendingPath)
    throw code
      ? new Error(
          describeRefusedSkillLink(
            targetPath,
            code,
            displacedPath,
            hostLabel(),
          ),
          {
            cause: error,
          },
        )
      : error
  }
  await removeOwnedDisplacement(pending, pendingPath)
}

/**
 * Takes away what a setup's move left of a skill file that is not Codebook's any more, for {@link deploySkill}: at once when the file changed while setup ran, and at the next setup after a refusal or a crash left the setup's record.
 * Codebook's own previous skill, which the setup had moved away, is retained privately as after a finished update. A file that is not that skill is the learner's: it is linked back where the skill's path holds nothing, and its second name is removed once it stands at the skill's path ({@link dropSecondNameOfMovedFile}). A skill that was edited in place right after its publication still has the staged name as a second name, which is removed too.
 * @param pending - The setup's record.
 * @param targetPath - The managed skill path.
 * @param pendingPath - The record's path, which a refusal names.
 * @throws When the displaced name holds a file that is neither Codebook's previous skill nor the file at the skill's path: both files and the record stay, and the sentence names the kept file and how to start over. And when the skill file could not be opened, so that Codebook cannot tell whether the staged or the displaced name is a second name of it ({@link describeUnopenedMovedFile}): the names and the record stay, and the next setup settles them.
 * @example await settleChangedSkill(pending, '/home/user/.cursor/skills/codebook/SKILL.md', '/private/cursor-skill/pending.json')
 */
async function settleChangedSkill(
  pending: PendingSkill,
  targetPath: string,
  pendingPath: string,
): Promise<void> {
  // A skill edited in place after its publication is one file with the stage; a stage with the recorded bytes is removed by the caller. The name goes first, so that a refusal below, which keeps the record, leaves no staged name behind.
  if (
    (await dropSecondNameOfOneFile(targetPath, pending.stagedPath)) ===
    'unopened'
  )
    throw new Error(
      describeUnopenedMovedFile(
        `The ${hostLabel()} skill`,
        targetPath,
        pending.stagedPath,
        SET_UP_AI_CHAT_COMMAND,
      ),
    )
  await settleDisplacedName(pending, targetPath, pendingPath)
}

/**
 * Says whether the displaced name of a setup holds Codebook's own previous skill, for {@link settleDisplacedName}.
 * @param pending - The setup's record; one of a first install has no previous owner.
 * @param displacedPath - The displaced name the record holds.
 * @returns `true` for the previous skill with its recorded inode number and bytes; `false` for another file, for nothing, and without a previous owner.
 * @example await holdsPreviousSkill(pending, displacedPath) // => false for a file the learner edited
 */
async function holdsPreviousSkill(
  pending: PendingSkill,
  displacedPath: string,
): Promise<boolean> {
  return (
    pending.previous !== undefined &&
    (await matchesOwnedFile(displacedPath, pending.previous))
  )
}

/**
 * Settles the displaced name of a setup whose skill file is not Codebook's any more, for {@link settleChangedSkill}.
 * @param pending - The setup's record.
 * @param targetPath - The managed skill path.
 * @param pendingPath - The record's path, which a refusal names.
 * @throws When the displaced name holds a file that is neither Codebook's previous skill nor the file at the skill's path.
 * @example await settleDisplacedName(pending, targetPath, pendingPath)
 */
async function settleDisplacedName(
  pending: PendingSkill,
  targetPath: string,
  pendingPath: string,
): Promise<void> {
  const displacedPath = pending.displacedPath
  if (!displacedPath) return
  // Codebook's own previous skill is retained privately, as after a finished update.
  if (await holdsPreviousSkill(pending, displacedPath))
    return removeOwnedDisplacement(pending, pendingPath)
  // Any other file there is the learner's: it goes back to the skill's path, or stays where another file took that path.
  if (
    (await undoMoveOfChangedSkill(
      targetPath,
      displacedPath,
      SET_UP_AI_CHAT_COMMAND,
    )) === 'kept'
  )
    throw new Error(
      `${hostLabel()} skill changed during an interrupted setup: ${targetPath}. Codebook preserved it and its recovery record. The file Codebook had moved away is kept as ${displacedPath}.${await startOverFromSetupRecord(pending, pendingPath)}`,
    )
}

/** Preserves the prior owned `SKILL.md` bytes privately before an upgrade displaces them. */
async function ensureSkillBackupCopy(
  receiptDirectory: string,
  skillSha256: string,
  bytes: Buffer,
): Promise<void> {
  const backupPath = join(receiptDirectory, `${skillSha256}.SKILL.md`)
  const backup = await regularFile(backupPath, UNREAD_SKILL_COPY_SENTENCES)
  if (backup && sha256(backup) !== skillSha256)
    throw new Error(
      `The copy of the installed ${hostLabel()} skill that Codebook keeps as ${backupPath} differs from its receipt; no skill file was changed. Delete that copy, then run ${SET_UP_AI_CHAT_COMMAND} again.`,
    )
  if (backup) return
  const stagedBackup = await writeStagedBytes(receiptDirectory, bytes)
  try {
    await link(stagedBackup, backupPath).catch((error: unknown) => {
      throw refusalOfBackupLink(error, backupPath)
    })
  } finally {
    await unlink(stagedBackup)
  }
}

/**
 * Turns a failure to keep a copy of the installed skill in Codebook's storage into a sentence, for {@link ensureSkillBackupCopy} before it updates the skill: the copy is put under its name with a hard link, which the file system can refuse.
 * @param error - What `link` threw.
 * @param backupPath - The copy's name in Codebook's storage.
 * @returns An error that names the path and the file system's code, with the failure as its cause; a failure without a code itself. Nothing of the skill was changed at that point.
 * @example throw refusalOfBackupLink(Object.assign(new Error('EPERM'), { code: 'EPERM' }), '/private/cursor-skill/3f6c….SKILL.md')
 */
function refusalOfBackupLink(error: unknown, backupPath: string): unknown {
  const code = systemErrorCode(error)
  return code
    ? new Error(
        `${hostLabel()} skill could not be updated: the file system refused to keep a copy of the installed skill as ${backupPath} (${code}). No skill file was changed. ${ALLOW_LINKS_THEN_SET_UP_AGAIN}`,
        { cause: error },
      )
    : error
}

/**
 * Says whether a removal's move was of a skill file that is not Codebook's, and undoes what is left of it, for {@link recoverRemoval} and for {@link removeManagedCursorSkill} when the file changed between its check and its move.
 * @param pending - The removal's record.
 * @param targetPath - The managed skill path.
 * @param commandToRunAgain - The command the learner ran (the setup or the removal), which the refusal of a link back and the one of a file that could not be opened name ({@link undoMoveOfChangedSkill}).
 * @returns
 * - `true`: neither the skill's path nor the displaced name holds Codebook's skill, and no second name is left (the file was linked back where the path held nothing, and its displaced name is removed; or nothing had been moved): the caller drops the record and goes on as for a file that was edited or replaced
 * - `false`: one of the two names holds Codebook's skill, both hold nothing, or they hold two different files: the removal's own recovery decides
 * @example await isRemovalOfChangedSkillUndone(pending, '/home/user/.cursor/skills/codebook/SKILL.md') // => true after an edit during the removal
 */
async function isRemovalOfChangedSkillUndone(
  pending: PendingRemoval,
  targetPath: string,
  commandToRunAgain: string,
): Promise<boolean> {
  if (await holdsSkillOfRemoval(pending, targetPath)) return false
  return (
    (await undoMoveOfChangedSkill(
      targetPath,
      pending.displacedPath,
      commandToRunAgain,
    )) === 'dropped'
  )
}

/**
 * Says whether a removal's own recovery must decide, for {@link isRemovalOfChangedSkillUndone}: Codebook's skill stands at one of the two names, or neither name holds anything.
 * @param pending - The removal's record.
 * @param targetPath - The managed skill path.
 * @returns `true` then; `false` when a file that is not Codebook's skill stands at the skill's path or at the displaced name, and Codebook's skill at neither.
 * @example await holdsSkillOfRemoval(pending, targetPath) // => true right after a crash that moved Codebook's own skill
 */
async function holdsSkillOfRemoval(
  pending: PendingRemoval,
  targetPath: string,
): Promise<boolean> {
  const target = await inspectedPath(targetPath),
    displaced = await inspectedPath(pending.displacedPath)
  if (!target && !displaced) return true
  return (
    (await matchesOwnedFile(targetPath, pending.owner)) ||
    (await matchesOwnedFile(pending.displacedPath, pending.owner))
  )
}

/** Refuses the recovery of a removal while a file that is not Codebook's stands at the skill's path or at the displaced name, and when both hold nothing although the receipt says the skill is installed, for {@link recoverRemoval}. @returns Which of the two names holds Codebook's skill. */
async function assertRemovalRecoverable(
  pending: PendingRemoval,
  path: string,
  receiptPath: string,
  { targetPath, workingTargetPath }: VerifiedSkillDestination,
  commandToRunAgain: string,
): Promise<{ isAtTarget: boolean; isDisplaced: boolean }> {
  const target = await inspectedPath(workingTargetPath),
    displaced = await inspectedPath(pending.displacedPath)
  if (target && !(await matchesOwnedFile(workingTargetPath, pending.owner)))
    throw new Error(
      `${hostLabel()} skill changed during interrupted removal: ${targetPath}. Codebook preserved it and the displaced file (${pending.displacedPath}).${startOverBy(path, commandToRunAgain)}`,
    )
  if (
    displaced &&
    !(await matchesOwnedFile(pending.displacedPath, pending.owner))
  )
    throw new Error(
      `The displaced ${hostLabel()} skill changed during removal; Codebook preserved it as ${pending.displacedPath}, with its recovery record.${startOverBy(path, commandToRunAgain)}`,
    )
  if (!target && !displaced) {
    const receipt = await readReceipt(
      receiptPath,
      targetPath,
      commandToRunAgain,
    )
    if (receipt?.installed)
      throw new Error(
        `Removed ${hostLabel()} skill is missing before its receipt was updated; Codebook preserved the recovery record.${startOverBy(path, commandToRunAgain)}`,
      )
  }
  return { isAtTarget: Boolean(target), isDisplaced: Boolean(displaced) }
}

/** Finishes or rejects an interrupted skill removal before {@link deployCursorSkill} reuses its receipt, and drops the record of a removal whose skill file changed under it ({@link isRemovalOfChangedSkillUndone}). @param homeRoot - The home folder the skill path starts at. @param path - Removal journal. @param receiptPath - Owner receipt path. @param destination - Verified skill destination. @param commandToRunAgain - The command the learner ran (the setup or the removal), which every refusal names as the one to run again. @returns The recovered owner and completion flag; undefined without a record, and after the record of a changed file was dropped (the caller goes on as for an edited or replaced skill). @throws When the record must stay; each sentence says how to start over ({@link startOverBy}). @example await recoverRemoval('/home/user', '/private/removal.json', '/private/receipt.json', destination, 'Codebook: Remove Managed Cursor Skill') // => undefined when absent */
async function recoverRemoval(
  homeRoot: string,
  path: string,
  receiptPath: string,
  destination: VerifiedSkillDestination,
  commandToRunAgain: string,
): Promise<{ owner: SkillReceipt; completed: boolean } | undefined> {
  const pending = await readPendingRemoval(path, destination, commandToRunAgain)
  if (!pending) return undefined
  // A skill file that changed under the removal is the learner's: it stays in place, and the record is dropped.
  if (
    await isRemovalOfChangedSkillUndone(
      pending,
      destination.workingTargetPath,
      commandToRunAgain,
    )
  ) {
    await unlink(path)
    return undefined
  }
  const { isAtTarget, isDisplaced } = await assertRemovalRecoverable(
    pending,
    path,
    receiptPath,
    destination,
    commandToRunAgain,
  )
  // After the last read and before the first change, so a profile that switched during the recovery is seen.
  await assertDestinationUnchanged(
    homeRoot,
    destination,
    MISSING_OR_REDIRECTED_REFUSAL,
    commandToRunAgain,
  )
  // Removal moved the exact owned body; finish its receipt before deleting that body.
  if (!isAtTarget && isDisplaced)
    await atomicPrivateWrite(
      receiptPath,
      { ...pending.owner, installed: false },
      CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
    )
  if (!isAtTarget || isDisplaced)
    await retireDisplaced(
      pending.displacedPath,
      pending.retiredPath,
      pending.owner,
      startOverBy(path, commandToRunAgain),
    )
  await unlink(path)
  return { owner: pending.owner, completed: !isAtTarget }
}

/** Binds the installed publisher path into the owned skill and captures the verified packaged reference bytes when {@link deploySkill} or {@link reconnectManagedSkill} starts. */
async function packageSkill(
  extensionPath: string,
): Promise<PackagedSkillBundle> {
  const {
    text: canonicalText,
    version,
    references,
  } = await readInstalledSkillWithReferences(extensionPath)
  const { publisherPath } = installationFilesOf(extensionPath)
  const bytes = Buffer.from(
    // A function replacement keeps `$&`, `$$` and the like in the installation path as they are.
    canonicalText.replaceAll(WIKI_PUBLISHER_PATH_MARKER, () => publisherPath),
  )
  return {
    bytes,
    version,
    sha256: sha256(bytes),
    publisherPath,
    referencePaths: SKILL_REFERENCE_RELATIVE_PATHS,
    referenceMaxBytes: SKILL_REFERENCE_MAX_BYTES,
    references,
  }
}

/** The installed skill's entry as {@link checkInstalledSkill} read it: its text before the publisher path is bound into it, and the version in its frontmatter. */
type InstalledSkillEntry = { text: string; version: string }

/** Installed skill entry together with verified sibling reference bytes read inside the installation folder TOCTOU bracket. */
type InstalledSkillWithReferences = InstalledSkillEntry & {
  references: readonly { path: string; bytes: Buffer; sha256: string }[]
}

/** How the sentence begins for a file of the installation itself that could not be opened at that moment ({@link describeUnopenedFile}): the same on every host, VS Code included, which keeps no copy of the skill. */
const INSTALLATION_FILE_SUBJECT = 'A file of the Codebook installation'

/**
 * Checks the installed skill's files and writes nothing: first that the folders that hold them are real folders ({@link lookAtInstallationFolders}), then the entry, which names the publisher path as every shipped entry does, then the Wiki publisher and each reference file ({@link SKILL_REFERENCE_RELATIVE_PATHS}), since the entry sends its chat to the folder that holds them.
 *
 * Why it exists: the skill tells a chat whose reference cannot be read to run **Codebook: Set Up AI Chat**, which names the missing file and how to restore it; that holds on every host only when every setup runs this one check before it reports ready. Called by {@link packageSkill}, which the setup and the reconnect of Cursor, Devin Desktop, Claude Code and Antigravity run before they write, and by VS Code's Set Up AI Chat in `activate` before it starts the agent server, since Copilot Chat reads the bundled skill where it is installed.
 * @param extensionPath - Installed VSIX root.
 * @returns The entry's text and version.
 * @throws With the path and the step to install the VSIX again: `skills`, `skills/codebook` or `skills/codebook/references` that is a link or no folder ({@link lookAtInstallationFolders}), an entry that is missing, has no version or does not name the publisher path (one cut short after its front matter, for instance), a missing publisher, and a reference that is missing, holds no text or is larger than {@link SKILL_REFERENCE_MAX_BYTES} ({@link refusalOfReference}); for a link or a path that is no regular file, with the sentence for it ({@link UNREAD_INSTALLED_FILE_SENTENCES}); for a file that could not be opened at that moment, with the sentence that names it and the setup ({@link wordingUnopenedFiles}); for one of those folders that another folder or a link replaced while the files were read, with the sentence that names it and the setup ({@link SKILL_FOLDER_CHANGED_WHILE_READ}).
 * @example await checkInstalledSkill('/extensions/laststance.codebook-0.2.31') // throws "This Codebook installation is missing its skill reference: …/references/deepwiki.md. …" when that file is gone
 */
export function checkInstalledSkill(
  extensionPath: string,
): Promise<InstalledSkillEntry> {
  return wordingUnopenedFiles(
    SET_UP_AI_CHAT_COMMAND,
    async () => {
      const { text, version } = await readInstalledSkill(extensionPath)
      return { text, version }
    },
    INSTALLATION_FILE_SUBJECT,
  )
}

/** Reads the installed skill entry and sibling reference bytes with `UnopenedSkillFile` wording. */
function readInstalledSkillWithReferences(
  extensionPath: string,
): Promise<InstalledSkillWithReferences> {
  return wordingUnopenedFiles(
    SET_UP_AI_CHAT_COMMAND,
    () => readInstalledSkill(extensionPath),
    INSTALLATION_FILE_SUBJECT,
  )
}

/**
 * Does the reads of {@link checkInstalledSkill}, which words a file they could not open.
 *
 * The folders that hold the files (`skills`, `skills/codebook` and `skills/codebook/references`) are looked at before any read and again after the last one ({@link lookAtInstallationFolders}, {@link firstChangedSkillFolder}): Node opens a file by its path and has no `openat` to open it inside a folder already looked at, so a link that took a folder's place after the first look would send the reads outside the installation, and the second look refuses what was read then. Each file is read through one open file, its size checked on that file ({@link lookAtSkillFile}). The gap that remains: a folder swapped for a link and back again between the two looks goes unseen. That is no trust boundary: the installation is in the learner's own home folder (the editor's extensions folder), and a process that can swap its folders can as well write the skill's files in them, or the skill copy (`~/.cursor/skills/codebook/SKILL.md`), directly.
 * @param extensionPath - Installed VSIX root.
 * @returns The entry's text, version, and verified reference bytes.
 * @throws As {@link checkInstalledSkill}, with {@link SKILL_FOLDER_CHANGED_WHILE_READ} for a folder that changed during the reads, also when a read failed then (a folder swapped for one that lacks a file makes that file look missing), and {@link UnopenedSkillFile} for a file that could not be opened while the folders stayed as they were.
 * @example await readInstalledSkill('/extensions/laststance.codebook-0.2.31') // => { text: '---\nname: codebook\n…', version: '1.1.0', references: [...] }
 */
async function readInstalledSkill(
  extensionPath: string,
): Promise<InstalledSkillWithReferences> {
  // Before any read below them: a link at one of these folders would send every read there outside the installation.
  const folderLooks = await lookAtInstallationFolders(
    foldersOnTheWay(
      join(extensionPath, SKILL_FOLDER_RELATIVE_PATH),
      SKILL_REFERENCE_RELATIVE_PATHS,
    ),
  )
  const entry = await readBundledEntryAndFiles(extensionPath).catch(
    async (error: unknown) => {
      // A read that failed while a folder on its way changed tells of the change, not of a damaged installation; a second look that fails confirms no change.
      const changedFolder = await firstChangedSkillFolder(folderLooks).catch(
        () => undefined,
      )
      throw changedFolder
        ? new Error(SKILL_FOLDER_CHANGED_WHILE_READ(changedFolder), {
            cause: error,
          })
        : error
    },
  )
  // After the last read: what was read through a folder that another folder or a link replaced meanwhile is not used.
  const changedFolder = await firstChangedSkillFolder(folderLooks)
  if (changedFolder)
    throw new Error(SKILL_FOLDER_CHANGED_WHILE_READ(changedFolder))
  return entry
}

/**
 * Reads the bundled skill's entry and checks the files it sends its chat to, for {@link readInstalledSkill} between its two looks at the folders.
 * @param extensionPath - Installed VSIX root.
 * @returns The entry's text, version, and verified reference bytes.
 * @throws With the path and the step to install the VSIX again for an entry that is missing or does not name the publisher, and what {@link readVerifiedSkillReferences} throws.
 * @example await readBundledEntryAndFiles('/extensions/laststance.codebook-0.2.31') // => { text: '---\nname: codebook\n…', version: '1.1.0', references: [...] }
 */
async function readBundledEntryAndFiles(
  extensionPath: string,
): Promise<InstalledSkillWithReferences> {
  const path = join(extensionPath, SKILL_RELATIVE_PATH),
    bytes = await regularFile(path, UNREAD_INSTALLED_FILE_SENTENCES)
  if (!bytes)
    throw new Error(
      `This Codebook installation is missing its bundled skill: ${path}. ${INSTALL_AGAIN_THEN_SET_UP_AGAIN}`,
    )
  const text = bytes.toString('utf8')
  const version =
    /^---\nname: codebook\ndescription: [^\n]+\nmetadata:\n  version: "(\d+\.\d+\.\d+)"\n---\n/.exec(
      text,
    )?.[1]
  // Every shipped entry names the publisher (the package check's rule), so an entry without it was cut short or changed.
  if (!version || !text.includes(WIKI_PUBLISHER_PATH_MARKER))
    throw new Error(
      `This Codebook installation has an invalid bundled skill: ${path}. ${INSTALL_AGAIN_THEN_SET_UP_AGAIN}`,
    )
  const references = await readVerifiedSkillReferences(extensionPath)
  return { text, version, references }
}

/**
 * Refuses an installation that lacks the Wiki publisher or a file the publisher loads ({@link WIKI_PUBLISHER_PART_RELATIVE_PATHS}), for {@link readVerifiedSkillReferences}: the publisher would end with an error of Node.js that names no way out, also for a Wiki without a figure.
 * @param extensionPath - Installed VSIX root.
 * @throws With the first missing file's path and the step to install the VSIX again; with {@link UNREAD_INSTALLED_FILE_SENTENCES} for a link or an entry that is no file.
 * @example await assertPublisherIsWhole('/extensions/laststance.codebook-0.2.31') // throws "This Codebook installation is missing a file its Wiki publisher needs: …/skills/codebook/render-wiki.mjs. …"
 */
async function assertPublisherIsWhole(extensionPath: string): Promise<void> {
  const { publisherPath } = installationFilesOf(extensionPath)
  if (!(await regularFile(publisherPath, UNREAD_INSTALLED_FILE_SENTENCES)))
    throw new Error(
      `This Codebook installation is missing its Wiki publisher: ${publisherPath}. ${INSTALL_AGAIN_THEN_SET_UP_AGAIN}`,
    )
  for (const part of WIKI_PUBLISHER_PART_RELATIVE_PATHS) {
    const partPath = join(extensionPath, ...part.split('/'))
    if (!(await regularFile(partPath, UNREAD_INSTALLED_FILE_SENTENCES)))
      throw new Error(
        `This Codebook installation is missing a file its Wiki publisher needs: ${partPath}. ${INSTALL_AGAIN_THEN_SET_UP_AGAIN}`,
      )
  }
}

/**
 * Refuses an installation that lacks a file the skill's entry sends its chat to, and returns the verified reference bytes and digests read inside the folder TOCTOU check.
 * @param extensionPath - Installed VSIX root.
 * @returns Verified packaged reference buffers and SHA-256 digests in list order.
 * @throws With the first unusable file's path and the step to install the VSIX again ({@link refusalOfReference}).
 * @example await readVerifiedSkillReferences('/extensions/laststance.codebook-0.2.31')
 */
async function readVerifiedSkillReferences(
  extensionPath: string,
): Promise<{ path: string; bytes: Buffer; sha256: string }[]> {
  await assertPublisherIsWhole(extensionPath)
  const { referencePaths } = installationFilesOf(extensionPath)
  const verified: { path: string; bytes: Buffer; sha256: string }[] = []
  for (let index = 0; index < referencePaths.length; index += 1) {
    const absolutePath = referencePaths[index]!
    const relativePath = SKILL_REFERENCE_RELATIVE_PATHS[index]!
    const look = await lookAtSkillFile(absolutePath, SKILL_REFERENCE_MAX_BYTES)
    const refusal = refusalOfReference(absolutePath, look)
    if (refusal) throw new Error(refusal)
    if (look.kind === 'read')
      verified.push({
        path: relativePath,
        bytes: look.bytes,
        sha256: sha256(look.bytes),
      })
  }
  return verified
}

/**
 * Names the files of an installation that the skill's entry sends its chat to, for setup's checks ({@link assertFilesTheEntryNames}) and for the publisher path the skill copy and the receipt name ({@link packageSkill}).
 * @param extensionPath - Installed VSIX root.
 * @returns The absolute paths of the Wiki publisher and of each reference file ({@link SKILL_REFERENCE_RELATIVE_PATHS}), in list order.
 * @example installationFilesOf('/ext') // => { publisherPath: '/ext/skills/codebook/publish-wiki.mjs', referencePaths: ['/ext/skills/codebook/references/browser-and-server-runs.md', '/ext/skills/codebook/references/test-extension-script-runs.md', '/ext/skills/codebook/references/deepwiki.md', '/ext/skills/codebook/references/explainer-patterns.md', '/ext/skills/codebook/references/explainer-recorded.md'] }
 */
function installationFilesOf(extensionPath: string): {
  publisherPath: string
  referencePaths: string[]
} {
  const skillFolder = join(extensionPath, SKILL_FOLDER_RELATIVE_PATH)
  return {
    publisherPath: join(extensionPath, WIKI_PUBLISHER_RELATIVE_PATH),
    referencePaths: SKILL_REFERENCE_RELATIVE_PATHS.map((relativePath) =>
      referencePathIn(skillFolder, relativePath),
    ),
  }
}

/**
 * Finds the skill folder of the installation a receipt's publisher path names, for {@link isRecordedInstallationUnusable}: the reference paths of that receipt count only inside such a folder.
 * @param publisherPath - The publisher path the receipt records, a full path that names its start ({@link isFullPath}), which {@link isRecordedInstallationUnusable} checked before.
 * @returns The folder that holds the publisher, when the path has no `.` or `..` in it and ends in `skills/codebook/publish-wiki.mjs`, as every version writes it; otherwise `undefined`, and the receipt is judged by its publisher alone.
 * @example
 * skillFolderOfRecordedPublisher('/ext/skills/codebook/publish-wiki.mjs') // => '/ext/skills/codebook'
 * skillFolderOfRecordedPublisher('/ext/publish-wiki.mjs') // => undefined
 */
function skillFolderOfRecordedPublisher(
  publisherPath: string,
): string | undefined {
  const isInSkillFolder =
    normalize(publisherPath) === publisherPath &&
    publisherPath.endsWith(`${sep}${WIKI_PUBLISHER_RELATIVE_PATH}`)
  return isInSkillFolder ? dirname(publisherPath) : undefined
}

/**
 * Lists the folders on the way from an installation's `skills` folder to each of its files, for {@link readInstalledSkill} and {@link isRecordedInstallationUnusable}: a link or a file in the place of one of them sends every look below it elsewhere, or makes it fail.
 * @param skillFolder - The installation's skill folder, the folder that holds its publisher.
 * @param referencePaths - The reference files' paths inside it ({@link isReferencePathInSkillFolder}).
 * @returns The `skills` folder, the skill folder and every folder below it that holds a reference, each once, a folder before the folders inside it.
 * @example foldersOnTheWay('/ext/skills/codebook', ['references/deepwiki.md']) // => ['/ext/skills', '/ext/skills/codebook', '/ext/skills/codebook/references']
 */
function foldersOnTheWay(
  skillFolder: string,
  referencePaths: readonly string[],
): string[] {
  const folders = new Set([dirname(skillFolder), skillFolder])
  for (const referencePath of referencePaths) {
    let folder = skillFolder
    // Each name on the way but the last, which is the file's.
    for (const name of referencePath.split('/').slice(0, -1)) {
      folder = join(folder, name)
      folders.add(folder)
    }
  }
  return [...folders]
}

/** A folder that holds an installation's skill files as one look without following a link found it: its status, or none when nothing stands there ({@link lookAtSkillFolder}). */
type SkillFolderLook = { path: string; status: BigIntStats | undefined }

/** What setup, a reconnect and VS Code's check answer when a folder that holds the running installation's skill files is no longer the folder they looked at before their reads: another folder or a link took its place meanwhile, so what was read may come from elsewhere and nothing of it is used ({@link readInstalledSkill}); the same command looks again. */
const SKILL_FOLDER_CHANGED_WHILE_READ = (folder: string): string =>
  `The folder ${folder} of the Codebook installation changed while Codebook read the skill's files in it, so they were not used. Run ${SET_UP_AI_CHAT_COMMAND} again.`

/**
 * Looks at the folders that hold an installation's skill files before {@link readInstalledSkill} reads any of them, and refuses the first that is a link or no folder: a link at one of them sends every read below it to files that are not in the installation.
 * @param folders - The folders, a folder before the folders inside it ({@link foldersOnTheWay}).
 * @returns Each folder's look, which {@link firstChangedSkillFolder} compares after the reads. A folder that is not there is no refusal: the read of the first file below it names that file as missing.
 * @throws The refusal for the first folder that is a link or no folder ({@link refusalOfSkillFolder}), before any folder inside it is looked at; {@link UnopenedSkillFile} for a folder this user may not look at that moment, and what `lstat` throws for another reason than a path that is not there.
 * @example await lookAtInstallationFolders(['/ext/skills', '/ext/skills/codebook', '/ext/skills/codebook/references']) // throws 'Codebook will not follow a missing or redirected skill directory: /ext/skills/codebook/references. …' when that folder is a link
 */
async function lookAtInstallationFolders(
  folders: readonly string[],
): Promise<SkillFolderLook[]> {
  const looks: SkillFolderLook[] = []
  // In path order, so the sentence names the first folder that is not one, and no folder below it is looked at.
  for (const folder of folders) {
    const look = await lookAtSkillFolder(folder)
    const refusal = refusalOfSkillFolder(look)
    if (refusal) throw new Error(refusal)
    looks.push(look)
  }
  return looks
}

/**
 * Looks at one folder of an installation's skill files without following a link, for {@link lookAtInstallationFolders}, {@link firstChangedSkillFolder} and {@link isRecordedInstallationUnusable}.
 * @param folder - The folder's path.
 * @returns Its look: the status with exact numbers, or none for a path that holds nothing.
 * @throws {@link UnopenedSkillFile} for a folder this user may not look at that moment (`EACCES` or `EPERM` from its `lstat`), which setup words with the step to allow this user to read it ({@link wordingUnopenedFiles}); what `lstat` throws for every other reason as it is.
 * @example await lookAtSkillFolder('/ext/skills/codebook') // => { path: '/ext/skills/codebook', status }
 */
async function lookAtSkillFolder(folder: string): Promise<SkillFolderLook> {
  const status = await inspectedPath(folder).catch((error: unknown) => {
    // A folder this user may not look into is worded as a file that could not be opened ({@link wordingUnopenedFiles}), not with the system's own text.
    const code = unopenedFileCode(error)
    throw code ? new UnopenedSkillFile(folder, code, error) : error
  })
  return { path: folder, status }
}

/**
 * Says whether one folder of an installation's skill files is a link or no folder, for {@link lookAtInstallationFolders} and {@link isRecordedInstallationUnusable}.
 * @param look - What a look at the folder found ({@link lookAtSkillFolder}).
 * @returns The refusal for a link ({@link MISSING_OR_REDIRECTED_REFUSAL}) or for something that is no folder ({@link NOT_A_FOLDER_REFUSAL}), with its path and the step to install the VSIX again; `undefined` for a real folder and for a path that holds nothing.
 * @example refusalOfSkillFolder({ path: '/ext/skills/codebook', status: statusOfAFile }) // => 'Codebook will not follow a non-directory skill path: /ext/skills/codebook. …'
 */
function refusalOfSkillFolder({
  path,
  status,
}: SkillFolderLook): string | undefined {
  // A link is told first: looked at without following, it is never a folder.
  if (status?.isSymbolicLink())
    return `${MISSING_OR_REDIRECTED_REFUSAL}: ${path}. ${INSTALL_AGAIN_THEN_SET_UP_AGAIN}`
  if (status && !status.isDirectory())
    return `${NOT_A_FOLDER_REFUSAL}: ${path}. ${INSTALL_AGAIN_THEN_SET_UP_AGAIN}`
  return undefined
}

/**
 * Looks at the folders of an installation's skill files again after the reads below them, for {@link readInstalledSkill} and {@link isRecordedInstallationUnusable}: a folder that another folder or a link replaced since its first look ({@link lookAtSkillFolder}) means the reads may have gone elsewhere.
 * @param looksBefore - The looks taken before the reads, a folder before the folders inside it.
 * @returns The path of the first folder that is now a link, no folder, gone, there where nothing stood, or a folder with another device or inode number; `undefined` when each is as it was.
 * @throws What {@link lookAtSkillFolder} throws.
 * @example await firstChangedSkillFolder(looks) // => '/ext/skills/codebook/references' after a link took that folder's place
 */
async function firstChangedSkillFolder(
  looksBefore: readonly SkillFolderLook[],
): Promise<string | undefined> {
  // In path order: once a folder changed, the folders inside it are not looked at.
  for (const before of looksBefore) {
    const { status } = await lookAtSkillFolder(before.path)
    const isSameFolder =
      before.status && status
        ? status.isDirectory() &&
          status.dev === before.status.dev &&
          status.ino === before.status.ino
        : before.status === status
    if (!isSameFolder) return before.path
  }
  return undefined
}

/**
 * Words a reference file of the installation that a chat cannot use, for {@link readVerifiedSkillReferences} and, for its verdict alone, {@link isRecordedReferenceUnusable}: one that is missing, one larger than {@link SKILL_REFERENCE_MAX_BYTES}, which Antigravity's agent would read only in part, one that holds no text (zero bytes or whitespace only, as a damaged installation can leave it), and a link or anything that is no regular file.
 * @param path - The reference's path.
 * @param look - What a look at the path with the reference limit found.
 * @returns The refusal with the path and the step to install the VSIX again; `undefined` for a usable reference.
 * @example refusalOfReference('/ext/skills/codebook/references/deepwiki.md', { kind: 'too-large', leastBytes: 46_081n }) // => 'This Codebook installation has a skill reference larger than 46080 bytes: /ext/skills/codebook/references/deepwiki.md. …'
 */
function refusalOfReference(
  path: string,
  look: SkillFileLook | TooLargeSkillFile,
): string | undefined {
  if (look.kind === 'missing')
    return `This Codebook installation is missing its skill reference: ${path}. ${INSTALL_AGAIN_THEN_SET_UP_AGAIN}`
  if (look.kind === 'too-large')
    return `This Codebook installation has a skill reference larger than ${SKILL_REFERENCE_MAX_BYTES} bytes: ${path}. ${INSTALL_AGAIN_THEN_SET_UP_AGAIN}`
  if (look.kind !== 'read')
    return UNREAD_INSTALLED_FILE_SENTENCES[look.kind](path)
  if (look.bytes.toString('utf8').trim() === '')
    return `This Codebook installation has an empty skill reference: ${path}. ${INSTALL_AGAIN_THEN_SET_UP_AGAIN}`
  return undefined
}

/**
 * Reads the receipt and the deployed skill once and says how they stand to this installation, for {@link verifyManagedCursorSkill}: first without the lock, then again under it inside {@link deploySkill}.
 *
 * @param receiptPath - The private owner receipt.
 * @param targetPath - The managed skill file in Cursor's user skills.
 * @param packagedSha256 - Digest of the skill this installation packages.
 * @returns
 * - `changed`: no installed receipt, or the file is missing, replaced (another inode, also one that took the path while it was opened) or edited (other bytes)
 * - `current`: the receipted, unedited file holds this installation's bytes
 * - `newer`: the receipted, unedited file was deployed by a later extension version than the running one, and the installation it names is not known to be gone or damaged
 * - `outdated`: the receipted, unedited file holds other bytes and was deployed by this or an earlier version, or by a later one whose publisher no longer exists or whose references a chat cannot use ({@link isRecordedInstallationUnusable}: that installation was removed, as after a rollback, or lost a file)
 * @throws When the skill path holds a link or no regular file (with the sentence that fits, {@link readRegularFile}), or a read fails for another reason than a missing file.
 * @example await inspectManagedSkill('/private/cursor-skill/receipt.json', '/home/user/.cursor/skills/codebook/SKILL.md', packaged.sha256) // => { kind: 'current', receipt }
 */
/** Combines the `SKILL.md` receipt state and deployed sibling references state into a single reconnect classification. */
async function combineManagedSkillState(
  skillState: ManagedSkillState,
  refsState: ManagedReferencesState,
  receipt: SkillReceipt,
): Promise<ManagedSkillState> {
  if (refsState.kind === 'changed')
    return { kind: 'changed', path: refsState.path }
  if (skillState.kind === 'newer')
    return refsState.kind === 'newer' || refsState.kind === 'current'
      ? skillState
      : { kind: 'outdated', receipt }
  if (skillState.kind === 'current') {
    if (refsState.kind === 'current') return skillState
    if (refsState.kind === 'newer')
      return (await isRecordedInstallationUnusable(receipt))
        ? { kind: 'outdated', receipt }
        : { kind: 'newer', receipt }
    return { kind: 'outdated', receipt }
  }
  return skillState
}

async function inspectManagedSkill(
  homeRoot: string,
  receiptDirectory: string,
  destination: VerifiedSkillDestination,
  packaged: PackagedSkillBundle,
): Promise<ManagedSkillState> {
  const receiptPath = join(receiptDirectory, 'receipt.json')
  const referencesReceiptPath = join(
    receiptDirectory,
    REFERENCES_RECEIPT_FILENAME,
  )
  const receipt = await readReceipt(
    receiptPath,
    destination.targetPath,
    SET_UP_AI_CHAT_COMMAND,
  )
  assertResolvedDestinationMatches(receipt, destination, SET_UP_AI_CHAT_COMMAND)
  const current = await readRegularFile(
    destination.workingTargetPath,
    UNREAD_SKILL_SENTENCES_OF_SETUP,
    ['replaced'],
  )
  if (!isReceiptedSkillUnedited(receipt, current)) return { kind: 'changed' }
  const referencesReceipt = await readReferencesReceipt(
    referencesReceiptPath,
    destination.targetPath,
    SET_UP_AI_CHAT_COMMAND,
  )
  if (referencesReceipt?.installed)
    assertResolvedDestinationMatches(
      referencesReceipt,
      destination,
      SET_UP_AI_CHAT_COMMAND,
    )
  const refsState = await inspectManagedSkillReferences(
    destination.workingDirectory,
    dirname(destination.targetPath),
    referencesReceipt,
    packaged.references,
    isNewerExtensionVersion(receipt.extensionVersion, EXTENSION_VERSION),
    Boolean(receipt.transactionId),
    {
      inspectedPath,
      lookAtFile: (filePath, maxBytes) => lookAtSkillFile(filePath, maxBytes),
      sha256,
      assertReferencesDirectory: (physicalDir, logicalDir, status) =>
        assertReferencesDirectorySafe(
          destination,
          physicalDir,
          logicalDir,
          status,
          SET_UP_AI_CHAT_COMMAND,
        ),
      describeUnreadLinkOrNonRegular: (kind, logicalPath) =>
        UNREAD_SKILL_SENTENCES_OF_SETUP[kind](logicalPath),
    },
  )
  // After all file reads, so a switch during them is seen.
  await assertReadDestinationUnchanged(homeRoot, destination)
  const skillState = await receiptedSkillState(receipt, packaged.sha256)
  return combineManagedSkillState(skillState, refsState, receipt)
}

/**
 * Says whether the installation a deployed skill names can no longer serve its chat, judged by what the copy's receipt names and not by this version's layout: so a skill of a later extension version is left alone only while its installation is still there and whole. Called by {@link receiptedSkillState} for the receipted, unedited copy of a later version, at each of a reconnect's looks.
 * The looks are setup's ({@link refusalOfSkillFolder}, {@link refusalOfReference}); this adds no owner of the skill file, it extends the test of a removed installation to the files the copy sends its chat to. What the receipt names is read only inside that installation's skill folder ({@link skillFolderOfRecordedPublisher}, {@link recordedReferences}) and never past {@link SKILL_REFERENCE_RECORDED_LIMIT_CAP_BYTES}, whatever size the receipt names; a reference is judged by the size its receipt names, the cap bounding only the read ({@link isRecordedReferenceUnusable}).
 * @param receipt - The installed receipt of the deployed skill.
 * @returns
 * - `true` when one look confirms that the installation cannot serve the chat ({@link isInstallationOfReferencesUnusable}), or, for a receipt judged by its publisher alone, when nothing, or no file, is at the publisher's path (the installation that deployed the skill was removed)
 * - `false` when no look confirmed a damage ({@link isInstallationOfReferencesUnusable}), when the receipt records no publisher path, and when it records one that names no start ({@link isFullPath}: a relative path, or on Windows one from `\` alone or from a drive without a separator), which names no one installation, so nothing is looked up there. A receipt that names no reference files (0.2.165 and earlier wrote none), one whose reference paths are not inside the skill folder and one whose publisher is in no `skills/codebook` folder are judged by the publisher alone, as before
 * @example await isRecordedInstallationUnusable({ ...receipt, publisherPath: '/extensions/laststance.codebook-0.2.29/skills/codebook/publish-wiki.mjs', referencePaths: ['references/deepwiki.md'], referenceMaxBytes: 46_080 }) // => true after 0.2.29 was uninstalled, or lost its references/deepwiki.md
 */
async function isRecordedInstallationUnusable(
  receipt: SkillReceipt,
): Promise<boolean> {
  const { publisherPath, referencePaths, referenceMaxBytes } = receipt
  // A path that names no start reads wherever the current drive or folder is, so it names no one installation: nothing is looked up, and nothing is known.
  if (publisherPath === undefined || !isFullPath(publisherPath)) return false
  const skillFolder = skillFolderOfRecordedPublisher(publisherPath)
  // A receipt of 0.2.165 or earlier names no reference, and a publisher outside a `skills/codebook` folder leaves no folder for the references to be in: the publisher alone decides, as it did then.
  if (
    referencePaths === undefined ||
    referenceMaxBytes === undefined ||
    skillFolder === undefined
  )
    return isConfirmedUnusable(() => isPublisherGone(publisherPath))
  return isInstallationOfReferencesUnusable(
    publisherPath,
    referencePaths,
    referenceMaxBytes,
  )
}

/**
 * Makes the looks of {@link isRecordedInstallationUnusable} for a receipt that names its reference files: first each folder on the way to them, then the publisher and each reference, then each folder again.
 * @param publisherPath - The publisher the receipt names, in a skill folder ({@link skillFolderOfRecordedPublisher}).
 * @param referencePaths - The references' paths inside that folder ({@link recordedReferences}).
 * @param maxBytes - The most bytes a reference may hold, as the receipt names it ({@link isRecordedReferenceUnusable} reads no more than {@link SKILL_REFERENCE_RECORDED_LIMIT_CAP_BYTES} of it).
 * @returns
 * - `true` when one look confirms a damage: a folder on the way from the `skills` folder to the publisher or to a reference is a link or no folder; nothing, or no file, is at the publisher's path; or a reference is missing, a link, no regular file, empty, only whitespace or larger than `maxBytes` by its size. A look that could not be made does not stop the others
 * - `false` when every look found the installation usable, or none confirmed a damage and some could not be made (a folder this user may not look at, a reference that cannot be opened at that moment, one another file took while it was opened, one larger than the cap but within `maxBytes`, whose text was not read): nothing proves that the installation is gone or damaged. Also `false` when a folder changed between the first looks and the last ({@link firstChangedSkillFolder}) or cannot be looked at again: what was read may come from elsewhere, so nothing is known
 * @example await isInstallationOfReferencesUnusable('/extensions/laststance.codebook-0.2.29/skills/codebook/publish-wiki.mjs', ['references/deepwiki.md'], 46_080) // => true when that reference is gone
 */
async function isInstallationOfReferencesUnusable(
  publisherPath: string,
  referencePaths: readonly string[],
  maxBytes: number,
): Promise<boolean> {
  const skillFolder = dirname(publisherPath)
  const folderLooks: SkillFolderLook[] = []
  // The folders first: a file or a link in a folder's place makes each look below it fail or read elsewhere.
  for (const folder of foldersOnTheWay(skillFolder, referencePaths)) {
    // A folder that cannot be looked at is passed over.
    const look = await lookAtSkillFolder(folder).catch(() => undefined)
    if (look && refusalOfSkillFolder(look)) return true
    if (look) folderLooks.push(look)
  }
  const fileLooks = [
    () => isPublisherGone(publisherPath),
    ...referencePaths.map(
      (referencePath) => () =>
        isRecordedReferenceUnusable(
          referencePathIn(skillFolder, referencePath),
          maxBytes,
        ),
    ),
  ]
  if (!(await isAnyDamageConfirmed(fileLooks))) return false
  // A folder that changed while the files were looked at, or that cannot be looked at again, leaves the damage unproven.
  return firstChangedSkillFolder(folderLooks).then(
    (changedFolder) => changedFolder === undefined,
    () => false,
  )
}

/**
 * Makes the looks at an installation's files one after the other until one confirms a damage, for {@link isInstallationOfReferencesUnusable}.
 * @param looks - The looks, in the order they are made.
 * @returns `true` at the first look that confirms a damage ({@link isConfirmedUnusable}); `false` when none does, a look that could not be made passed over.
 * @example await isAnyDamageConfirmed([() => isPublisherGone('/missing/publish-wiki.mjs')]) // => true
 */
async function isAnyDamageConfirmed(
  looks: readonly (() => Promise<boolean>)[],
): Promise<boolean> {
  // One confirmed damage decides; a look that could not be made is passed over.
  for (const look of looks) if (await isConfirmedUnusable(look)) return true
  return false
}

/**
 * Makes one look of {@link isRecordedInstallationUnusable} and keeps a failure from deciding.
 * @param look - The look; it answers whether it found the installation unusable.
 * @returns The look's answer; `true` for a look that failed because its path is not there; `false` for one that failed for another reason (a path this user cannot look at or open at that moment, for one), since nothing is known of that path.
 * @example await isConfirmedUnusable(() => isPublisherGone('/missing/publish-wiki.mjs')) // => true
 */
async function isConfirmedUnusable(
  look: () => Promise<boolean>,
): Promise<boolean> {
  try {
    return await look()
  } catch (error) {
    // Only a path that is not there proves the loss.
    return isMissing(error)
  }
}

/**
 * Says whether a recorded installation's Wiki publisher is no file, for {@link isRecordedInstallationUnusable}; the link at the publisher itself is not followed.
 * @param publisherPath - The publisher the receipt names.
 * @returns `true` for a link, a folder or anything else that is no regular file.
 * @throws What `lstat` throws, `ENOENT` for a publisher that is gone among it ({@link isConfirmedUnusable} reads that as unusable).
 * @example await isPublisherGone('/extensions/laststance.codebook-0.2.29/skills/codebook/publish-wiki.mjs') // => false while it is a file
 */
async function isPublisherGone(publisherPath: string): Promise<boolean> {
  return !(await lstat(publisherPath)).isFile()
}

/**
 * Says whether one reference file a newer copy's receipt names is confirmed unusable, for {@link isRecordedInstallationUnusable}: read as setup reads a reference ({@link refusalOfReference}), and judged by the size the receipt names. {@link SKILL_REFERENCE_RECORDED_LIMIT_CAP_BYTES} only bounds how much of it is read: a reference larger than that cap but within the receipt's size is not read, so nothing is known of its text.
 * @param referencePath - The reference the receipt names.
 * @param maxBytes - The most bytes the receipt says it may hold.
 * @returns `true` for a reference that is missing, a link, no regular file, empty, only whitespace or larger than `maxBytes` by its size; `false` for a usable one, for one larger than the cap but within `maxBytes`, and for one that another file took while it was opened (Windows): nothing is known of the file that stands there now.
 * @throws {@link UnopenedSkillFile} for a reference that could not be opened at that moment, and what a read throws.
 * @example
 * await isRecordedReferenceUnusable('/extensions/laststance.codebook-0.2.29/skills/codebook/references/deepwiki.md', 46_080) // => true when it is gone
 * await isRecordedReferenceUnusable('/extensions/laststance.codebook-0.2.29/skills/codebook/references/deepwiki.md', 2_097_152) // => false for a reference of 1.5 MiB, which is not read
 */
async function isRecordedReferenceUnusable(
  referencePath: string,
  maxBytes: number,
): Promise<boolean> {
  const look = await lookAtSkillFile(
    referencePath,
    Math.min(maxBytes, SKILL_REFERENCE_RECORDED_LIMIT_CAP_BYTES),
  )
  if (look.kind === 'replaced') return false
  // Past the read's bound: only a size past the receipt's own limit confirms a damage.
  if (look.kind === 'too-large') return look.leastBytes > BigInt(maxBytes)
  return refusalOfReference(referencePath, look) !== undefined
}

/**
 * Says whether the deployed skill is the installed, unedited file of its receipt, for {@link inspectManagedSkill} right after it read both.
 * @param receipt - The owner receipt, or `undefined` when none is stored.
 * @param current - The bytes and the status of the deployed skill file, both of one open file, or `undefined` when it is missing.
 * @returns `true` for an installed receipt whose file is still there with its inode and bytes ({@link holdsReceiptedBytes}); `false` without an installed receipt and for a missing, replaced or edited file.
 * @example isReceiptedSkillUnedited(undefined, current) // => false
 */
function isReceiptedSkillUnedited(
  receipt: SkillReceipt | undefined,
  current: SkillFileRead | undefined,
): receipt is SkillReceipt {
  if (!receipt?.installed) return false
  return holdsReceiptedBytes(receipt, current)
}

/**
 * Compares the deployed skill file with what its receipt recorded, for {@link isReceiptedSkillUnedited}: the inode first, and the digest only for the same file.
 * @param receipt - The installed owner receipt.
 * @param current - The bytes and the status of the deployed skill file, both of one open file, or `undefined` when it is missing.
 * @returns `true` when the file exists, is the receipted inode and holds the receipted bytes; `false` when it is missing, replaced (another inode) or edited (other bytes).
 * @example holdsReceiptedBytes(receipt, undefined) // => false
 */
function holdsReceiptedBytes(
  receipt: SkillReceipt,
  current: SkillFileRead | undefined,
): boolean {
  if (!current) return false
  return (
    isSameFileId(receipt.inode, current.status.ino) &&
    sha256(current.bytes) === receipt.skillSha256
  )
}

/**
 * Says how a receipted, unedited skill stands to this installation, for {@link inspectManagedSkill} once the file is known to be the receipt's; it looks at the installation the copy names only for a copy of a later version, the one case its answer decides.
 * @param receipt - The installed receipt of the unedited file.
 * @param packagedSha256 - Digest of the skill this installation packages.
 * @returns
 * - `current`: the file holds this installation's bytes
 * - `newer`: a later extension version than the running one deployed it, and its installation is not known to be gone or unusable ({@link isRecordedInstallationUnusable})
 * - `outdated`: other bytes that this or an earlier version deployed, or a later version whose installation is gone or cannot serve its chat: such a skill is updated, not left to a window that no longer exists or whose chat cannot read its guidance
 * @example await receiptedSkillState(receipt, receipt.skillSha256) // => { kind: 'current', receipt }
 */
async function receiptedSkillState(
  receipt: SkillReceipt,
  packagedSha256: string,
): Promise<ManagedSkillState> {
  if (receipt.skillSha256 === packagedSha256)
    return { kind: 'current', receipt }
  // A copy of this or an earlier version is updated whatever its installation holds.
  if (!isNewerExtensionVersion(receipt.extensionVersion, EXTENSION_VERSION))
    return { kind: 'outdated', receipt }
  return {
    kind: (await isRecordedInstallationUnusable(receipt))
      ? 'outdated'
      : 'newer',
    receipt,
  }
}

/**
 * Installs or updates only a receipted user skill when Cursor setup is requested; another skill or later edit is preserved. Called by the setup command of {@link activate}; the work is {@link deploySkill} with the `setup` entry.
 *
 * @param extensionPath - The running installation, whose bundled skill is deployed.
 * @param storageRoot - Codebook's private storage, which holds the receipt and the storage lock.
 * @param homeRoot - The home folder whose `.cursor/skills/codebook/SKILL.md` is managed; tests pass a temporary one.
 * @returns
 * - `installed`: no skill was there
 * - `updated`: the receipted, unedited skill held other bytes
 * - `restored`: the receipted skill was missing
 * - `current`: the receipted skill already holds this installation's bytes
 * @throws When a skill Codebook does not own, or a later edit or replacement, is in the way (nothing is changed), when the storage lock is held by another writer, and when a file of the setup could not be opened at that moment ({@link wordingUnopenedFiles}).
 * @example await deployCursorSkill('/ext', '/private', '/home') // => { status: 'installed', path, sha256, version }
 */
export async function deployCursorSkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return deployForHost('cursor', extensionPath, storageRoot, homeRoot, options)
}

/**
 * Installs or updates only a receipted user skill in Devin Desktop's user skills when its setup is requested; the same work as {@link deployCursorSkill}, for `~/.config/devin/skills/codebook/SKILL.md`. Called by the setup command of {@link activate} in Devin Desktop.
 * @param extensionPath - The running installation, whose bundled skill is deployed.
 * @param storageRoot - Codebook's private storage, which holds the receipt (`devin-skill`) and the storage lock.
 * @param homeRoot - The home folder whose `.config/devin/skills/codebook/SKILL.md` is managed; tests pass a temporary one.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns What was done ({@link CursorSkillResult}): `installed`, `updated`, `restored` or `current`.
 * @throws As {@link deployCursorSkill}, with sentences that name Devin Desktop.
 * @example await deployDevinSkill('/ext', '/private', '/home') // => { status: 'installed', path, sha256, version }
 */
export async function deployDevinSkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return deployForHost('devin', extensionPath, storageRoot, homeRoot, options)
}

/**
 * Installs or updates only a receipted user skill in Claude Code's personal skills when its setup is requested; the same work as {@link deployCursorSkill}, for `~/.claude/skills/codebook/SKILL.md` and the `claude-skill` receipt. Called by the Claude Code setup of **Codebook: Set Up AI Chat**.
 * That folder is shared by every Claude Code session of the user, so a skill another installation placed stays untouched and the setup refuses with the same sentence as for any skill Codebook does not own.
 * @param extensionPath - The running installation, whose bundled skill is deployed.
 * @param storageRoot - Codebook's private storage, which holds the receipt (`claude-skill`) and the storage lock.
 * @param homeRoot - The home folder whose `.claude/skills/codebook/SKILL.md` is managed; tests pass a temporary one.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns What was done ({@link CursorSkillResult}): `installed`, `updated`, `restored` or `current`.
 * @throws As {@link deployCursorSkill}, with sentences that name Claude Code.
 * @example await deployClaudeSkill('/ext', '/private', '/home') // => { status: 'installed', path, sha256, version }
 */
export async function deployClaudeSkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return deployForHost('claude', extensionPath, storageRoot, homeRoot, options)
}

/**
 * Installs or updates only a receipted user skill in Antigravity's skills when its setup is requested; the same work as {@link deployCursorSkill}, for `~/.gemini/config/skills/codebook/SKILL.md` and the `antigravity-skill` receipt. Called by the Antigravity setup of **Codebook: Set Up AI Chat**.
 * That folder is shared by Antigravity's App, CLI and IDE, so a skill another installation placed stays untouched and the setup refuses with the same sentence as for any skill Codebook does not own.
 * @param extensionPath - The running installation, whose bundled skill is deployed.
 * @param storageRoot - Codebook's private storage, which holds the receipt (`antigravity-skill`) and the storage lock.
 * @param homeRoot - The home folder whose `.gemini/config/skills/codebook/SKILL.md` is managed; tests pass a temporary one.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns What was done ({@link CursorSkillResult}): `installed`, `updated`, `restored` or `current`.
 * @throws As {@link deployCursorSkill}, with sentences that name Antigravity.
 * @example await deployAntigravitySkill('/ext', '/private', '/home') // => { status: 'installed', path, sha256, version }
 */
export async function deployAntigravitySkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return deployForHost(
    'antigravity',
    extensionPath,
    storageRoot,
    homeRoot,
    options,
  )
}

/**
 * Installs or updates only a receipted user skill in the open skill folder that Codex reads, when its setup is requested; the same work as {@link deployCursorSkill}, for `~/.agents/skills/codebook/SKILL.md` and the `codex-skill` receipt. Called by the Codex setup of **Codebook: Set Up AI Chat** and by the skill step of an LLM Wiki request that goes to Codex.
 * Other agents read that folder too, so a skill another installation placed stays untouched and the setup refuses with the same sentence as for any skill Codebook does not own.
 * @param extensionPath - The running installation, whose bundled skill is deployed.
 * @param storageRoot - Codebook's private storage, which holds the receipt (`codex-skill`) and the storage lock.
 * @param homeRoot - The home folder whose `.agents/skills/codebook/SKILL.md` is managed, whatever `CODEX_HOME` says; tests pass a temporary one.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns What was done ({@link CursorSkillResult}): `installed`, `updated`, `restored` or `current`.
 * @throws As {@link deployCursorSkill}, with sentences that name Codex.
 * @example await deployCodexSkill('/ext', '/private', '/home') // => { status: 'installed', path, sha256, version }
 */
export async function deployCodexSkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return deployForHost('codex', extensionPath, storageRoot, homeRoot, options)
}

/**
 * Runs the learner's setup of the skill for one host, for {@link deployCursorSkill} and {@link deployDevinSkill}.
 * @param host - The editor the setup is for.
 * @returns What was done ({@link CursorSkillResult}).
 * @example await deployForHost('devin', '/ext', '/private', '/home')
 */
function deployForHost(
  host: SkillHost,
  extensionPath: string,
  storageRoot: string,
  homeRoot: string,
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return runForSkillHost(
    host,
    () =>
      wordingUnopenedFiles(SET_UP_AI_CHAT_COMMAND, () =>
        deploySkill(extensionPath, storageRoot, homeRoot, 'setup'),
      ),
    options,
  )
}

/**
 * Runs one skill deployment under the storage lock, for the learner's setup ({@link deployCursorSkill}) and for the implicit update of a reconnect ({@link verifyManagedCursorSkill}).
 *
 * A reconnect decides inside the lock, from the receipt and the file read again there, because another window can update or remove the shared skill between the reconnect's first look and its lock: it repairs nothing, and it never writes this installation's skill over one a newer window deployed.
 *
 * @param entry - `setup` installs, updates or restores as the learner asked; `reconnect` only updates the receipted, unedited skill of this or an earlier extension version, or of a later version whose installation was removed.
 * @returns What was done; for a reconnect that found this installation's or a newer window's skill, `current` with the deployed skill's digest and version.
 * @throws When another skill or a later edit is in the way, when the storage lock is held by another writer ({@link StorageLockHeldError}), and for a reconnect when the skill is missing or was changed.
 * @example await deploySkill('/ext', '/private', '/home', 'reconnect') // => { status: 'updated', path, sha256, version }
 */
/** Builds the {@link SkillTransactionRuntime} adapter backed by `cursorSkillDeployment`'s single-open file primitives. */
function buildTransactionRuntime(
  homeRoot: string,
  destination: VerifiedSkillDestination,
  txDestination: TransactionDestination,
): SkillTransactionRuntime {
  return {
    hostLabel: hostLabel(),
    removalCommand: removalCommand(),
    extensionVersion: EXTENSION_VERSION,
    skillReferenceMaxBytes: SKILL_REFERENCE_MAX_BYTES,
    fs: { link, lstat, mkdir, rename, rmdir, unlink },
    dropSecondNameOfOneFile,
    dropSecondNameOfMovedFile,
    inspectedPath,
    lookAtFile: (filePath, maxBytes): Promise<BoundedSkillFileLook> =>
      maxBytes === undefined
        ? lookAtSkillFile(filePath)
        : lookAtSkillFile(filePath, maxBytes),
    sha256,
    writeStage: writeStagedBytes,
    ensureBackupCopy: ensureSkillBackupCopy,
    assertReferencesDirectory: (
      physicalDir,
      logicalDir,
      status,
      commandToRunAgain,
    ): Promise<void> =>
      assertReferencesDirectorySafe(
        destination,
        physicalDir,
        logicalDir,
        status,
        commandToRunAgain,
      ),
    ensureLeafSkillDirectory: (): Promise<void> =>
      ensureLeafSkillDirectory(destination, homeRoot),
    isDestinationUnchanged: (commandToRunAgain) =>
      isSkillDestinationUnchanged(homeRoot, destination, commandToRunAgain),
    assertRecoveryDestination: (commandToRunAgain): Promise<void> =>
      assertDestinationUnchanged(
        homeRoot,
        destination,
        MISSING_OR_REDIRECTED_REFUSAL,
        commandToRunAgain,
      ),
    readSkillReceipt: (commandToRunAgain) =>
      readReceipt(
        txDestination.receiptPath,
        destination.targetPath,
        commandToRunAgain,
      ),
    readReferencesReceipt: (commandToRunAgain) =>
      readReferencesReceipt(
        txDestination.referencesReceiptPath,
        destination.targetPath,
        commandToRunAgain,
      ),
    describeUnreadSetup: (kind, logicalPath) =>
      UNREAD_SKILL_SENTENCES_OF_SETUP[kind](logicalPath),
    describeUnreadRemoval: (kind, logicalPath) =>
      UNREAD_SKILL_SENTENCES_OF_REMOVAL[kind](logicalPath),
    describeUpdateRecordTooLarge: UPDATE_RECORD_TOO_LARGE,
    describeSkillEditedAfterSetup: SKILL_EDITED_AFTER_SETUP,
    describeSkillReplacedAfterSetup: SKILL_REPLACED_AFTER_SETUP,
    describeSkillBackAfterRemoval: SKILL_BACK_AFTER_REMOVAL,
    describeSkillEditedBeforeRemoval: SKILL_EDITED_BEFORE_REMOVAL,
    describeSkillReplacedBeforeRemoval: SKILL_REPLACED_BEFORE_REMOVAL,
    describeSkillChangedDuringSetup: SKILL_CHANGED_DURING_SETUP,
    describeSkillEditedDuringSetup: SKILL_EDITED_DURING_SETUP,
    describeSkillRemovedDuringSetup: SKILL_REMOVED_DURING_SETUP,
    describePublishedSkillChangedDuringSetup:
      PUBLISHED_SKILL_CHANGED_DURING_SETUP,
    describeSkillChangedDuringRemoval: SKILL_CHANGED_DURING_REMOVAL,
    describeUnownedReference: (logicalPath) =>
      `An existing codebook skill reference is not owned by this installation; no file was changed. Codebook has no record of having installed ${logicalPath}, so it treats that file as yours. ${makeRoomForCodebooksSkill(`its folder ${txDestination.logicalDirectory}`)}`,
  }
}

/** Checks whether a legacy `schemaVersion: 1` target still holds its previous owned `SKILL.md` body. */
async function isLegacyTargetUnchanged(
  workingTargetPath: string,
  pending: PendingSkill,
  receipt: SkillReceipt | undefined,
): Promise<boolean> {
  if (
    pending.previous &&
    (await matchesOwnedFile(workingTargetPath, pending.previous))
  )
    return true
  return Boolean(
    receipt?.installed && (await matchesOwnedFile(workingTargetPath, receipt)),
  )
}

/** Checks whether a legacy `schemaVersion: 1` update crashed after displacing the previous owned `SKILL.md`. */
async function canRestoreLegacyDisplaced(
  workingTargetPath: string,
  pending: PendingSkill,
): Promise<string | undefined> {
  if (!pending.previous || !pending.displacedPath) return undefined
  if (await inspectedPath(workingTargetPath)) return undefined
  return (await matchesOwnedFile(pending.displacedPath, pending.previous))
    ? pending.displacedPath
    : undefined
}

/** Recovers a legacy `schemaVersion: 1` `pending.json` written by `0.2.187` or earlier. */
async function recoverLegacyPendingV1(
  pending: PendingSkill,
  destination: VerifiedSkillDestination,
  receiptPath: string,
  pendingPath: string,
  receipt: SkillReceipt | undefined,
): Promise<SkillReceipt | undefined> {
  const { targetPath, workingTargetPath } = destination
  await removeOwnedStage(pending)
  if (await matchesOwnedFile(workingTargetPath, pending)) {
    const adopted: SkillReceipt = {
      schemaVersion: 1,
      targetPath,
      skillSha256: pending.skillSha256,
      skillVersion: pending.skillVersion,
      extensionVersion: pending.extensionVersion,
      installed: true,
      device: pending.device,
      inode: pending.inode,
      ...recordedPublisher(pending),
      ...recordedReferences(pending),
      ...recordedResolvedTarget(pending),
    }
    await atomicPrivateWrite(
      receiptPath,
      adopted,
      CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
    )
    await removeOwnedDisplacement(pending, pendingPath)
    await unlink(pendingPath)
    return adopted
  }
  const restorableDisplaced = await canRestoreLegacyDisplaced(
    workingTargetPath,
    pending,
  )
  if (await isLegacyTargetUnchanged(workingTargetPath, pending, receipt)) {
    await removeOwnedDisplacement(pending, pendingPath)
  } else if (restorableDisplaced) {
    await restorePreviousSkill(
      pending,
      restorableDisplaced,
      workingTargetPath,
      pendingPath,
    )
  } else {
    await settleChangedSkill(pending, workingTargetPath, pendingPath)
  }
  await unlink(pendingPath)
  return receipt
}

/** Builds a {@link TransactionDestination} from verified destination coordinates and the host's private receipt folder. */
function toTransactionDestination(
  destination: VerifiedSkillDestination,
  receiptDirectory: string,
): TransactionDestination {
  return buildTransactionDestination({
    targetPath: destination.targetPath,
    logicalDirectory: dirname(destination.targetPath),
    workingDirectory: destination.workingDirectory,
    workingTargetPath: destination.workingTargetPath,
    workingParent: destination.workingParent,
    resolvedTargetPath: destination.resolvedTargetPath,
    receiptDirectory,
  })
}

/** Recovers either a `schemaVersion: 2` or legacy `schemaVersion: 1` `removal.json` journal. */
async function recoverRemovalAny(
  homeRoot: string,
  receiptDirectory: string,
  destination: VerifiedSkillDestination,
  commandToRunAgain: string,
): Promise<
  | {
      owner: Pick<SkillReceipt, 'skillSha256' | 'skillVersion'>
      completed: boolean
    }
  | undefined
> {
  const removalPath = join(receiptDirectory, 'removal.json')
  const receiptPath = join(receiptDirectory, 'receipt.json')
  const pendingRemoval = await readPendingRemovalAny(
    removalPath,
    destination,
    commandToRunAgain,
  )
  if (!pendingRemoval) return undefined
  if (pendingRemoval.schemaVersion === 2) {
    const txDestination = toTransactionDestination(
      destination,
      receiptDirectory,
    )
    return recoverRemovalTransactionV2(
      pendingRemoval,
      txDestination,
      commandToRunAgain,
      buildTransactionRuntime(homeRoot, destination, txDestination),
    )
  }
  return recoverRemoval(
    homeRoot,
    removalPath,
    receiptPath,
    destination,
    commandToRunAgain,
  )
}

/** Recovers either a `schemaVersion: 2` or legacy `schemaVersion: 1` `pending.json` journal. */
async function recoverPendingAny(
  homeRoot: string,
  receiptDirectory: string,
  destination: VerifiedSkillDestination,
  receipt: SkillReceipt | undefined,
): Promise<void> {
  const pendingPath = join(receiptDirectory, 'pending.json')
  const receiptPath = join(receiptDirectory, 'receipt.json')
  const pending = await readPendingAny(pendingPath, destination)
  if (!pending) return
  if (pending.schemaVersion === 2) {
    const txDestination = toTransactionDestination(
      destination,
      receiptDirectory,
    )
    await recoverSetupTransactionV2(
      pending,
      txDestination,
      buildTransactionRuntime(homeRoot, destination, txDestination),
    )
    return
  }
  await recoverLegacyPendingV1(
    pending,
    destination,
    receiptPath,
    pendingPath,
    receipt,
  )
}

/** Recovers any interrupted setup/removal journals before classifying reconnect state under the lock. */
async function settleReconnectUnderLock(
  homeRoot: string,
  receiptDirectory: string,
  packaged: PackagedSkillBundle,
): Promise<CursorSkillResult | undefined> {
  const targetPath = join(skillFolderPath(homeRoot), 'SKILL.md')
  const initialDestination = await resolveSkillAncestors(homeRoot, {
    createMissing: false,
    allowMissing: true,
    refusal: NOT_A_FOLDER_REFUSAL,
    commandToRunAgain: SET_UP_AI_CHAT_COMMAND,
  })
  await assertSkillFolderNotRedirected(
    initialDestination,
    homeRoot,
    SET_UP_AI_CHAT_COMMAND,
  )
  await recoverRemovalAny(
    homeRoot,
    receiptDirectory,
    initialDestination,
    SET_UP_AI_CHAT_COMMAND,
  )
  const priorReceipt = settleReceiptForSetupDestination(
    await readReceipt(
      join(receiptDirectory, 'receipt.json'),
      targetPath,
      SET_UP_AI_CHAT_COMMAND,
    ),
    initialDestination,
  )
  await recoverPendingAny(
    homeRoot,
    receiptDirectory,
    initialDestination,
    priorReceipt,
  )
  const reconnectDestination = await assertSkillParents(
    homeRoot,
    SET_UP_AI_CHAT_COMMAND,
  )
  const held = await inspectManagedSkill(
    homeRoot,
    receiptDirectory,
    reconnectDestination,
    packaged,
  )
  if (held.kind === 'changed')
    throw new Error(CHANGED_SKILL_REFUSAL(held.path ?? targetPath))
  if (held.kind !== 'outdated')
    return {
      status: 'current',
      path: targetPath,
      sha256: held.receipt.skillSha256,
      version: held.receipt.skillVersion,
    }
  return undefined
}

/** Refuses a pre-existing nonempty `codebook/` folder when no ownership receipt exists. */
async function assertUnownedSkillFolderEmpty(
  destination: VerifiedSkillDestination,
): Promise<void> {
  const existingDirectory = await inspectedPath(destination.workingDirectory)
  if (!existingDirectory) return
  const isNonEmpty =
    !existingDirectory.isDirectory() ||
    existingDirectory.isSymbolicLink() ||
    (await readdir(destination.workingDirectory)).length !== 0
  if (!isNonEmpty) return
  const targetDirectory = dirname(destination.targetPath)
  throw new Error(
    `A codebook skill directory already exists in ${hostLabel()}: ${targetDirectory}. Codebook left it untouched: it has no record of having installed that folder, so it treats what is in it as yours. ${makeRoomForCodebooksSkill('that folder')}`,
  )
}

/**
 * Refuses the first setup of a chat whose skill folder is, through a link, the folder in which Codebook keeps its skill for the other chat of the editor ({@link SkillHostDefinition.neighbour}): a receipt owns a folder for one chat, and the refusal for an unknown folder would call Codebook's own copy the learner's and send them in a circle.
 * Called by {@link deploySkill} for a chat without a receipt, before it looks at what is in the folder.
 * @param destination - The skill folder of the running chat.
 * @param storageRoot - Codebook's private storage, which holds the receipts of both chats.
 * @param homeRoot - The home folder.
 * @throws One sentence that names both folders and the way to two of them.
 * @example await refuseSharedSkillFolder(destination, '/private', '/home') // settles where each chat has a folder of its own
 */
async function refuseSharedSkillFolder(
  destination: VerifiedSkillDestination,
  storageRoot: string,
  homeRoot: string,
): Promise<void> {
  const { neighbour } = currentSkillHost()
  if (!neighbour) return
  const other = await runForSkillHost(neighbour, async () => ({
    folder: skillFolderPath(homeRoot),
    label: hostLabel(),
    removalCommand: removalCommand(),
  }))
  const [ownFolder, otherFolder] = await Promise.all(
    [destination.workingDirectory, other.folder].map(resolveRealPath),
  ).catch(() => [])
  // A folder that does not exist, or one for each chat.
  if (ownFolder === undefined || ownFolder !== otherFolder) return
  // An unreadable receipt of the other chat is that chat's own refusal.
  const isPlacedForOther = await hasInstalledForHost(
    neighbour,
    storageRoot,
    homeRoot,
  ).catch(() => false)
  if (!isPlacedForOther) return
  throw new Error(
    `${dirname(destination.targetPath)} and ${other.folder} are one folder here, through a link, and Codebook keeps its skill there for ${other.label}. Codebook can look after one folder for one chat only, so it set up nothing for ${hostLabel()}. To use both chats, run ${other.removalCommand}, put a real folder in the place of the link, then run ${SET_UP_AI_CHAT_COMMAND} again.`,
  )
}

/** Validates an existing `SKILL.md` file against `receipt` before planning a multi-file setup transaction. */
function assertOwnedEntryMatchesReceipt(
  destination: VerifiedSkillDestination,
  receipt: SkillReceipt | undefined,
  current: SkillFileRead,
): void {
  if (!receipt)
    throw new Error(
      `An existing codebook skill is not owned by this installation; no file was changed. Codebook has no record of having installed ${destination.targetPath}, so it treats that file as yours. ${makeRoomForCodebooksSkill(`its folder ${dirname(destination.targetPath)}`)}`,
    )
  if (!isSameFileId(receipt.inode, current.status.ino))
    throw new Error(SKILL_REPLACED_AFTER_SETUP(destination.targetPath))
  if (sha256(current.bytes) !== receipt.skillSha256)
    throw new Error(SKILL_EDITED_AFTER_SETUP(destination.targetPath))
  if (!receipt.installed)
    throw new Error(SKILL_BACK_AFTER_REMOVAL(destination.targetPath))
}

/** Validates existing `codebook/` folder and `SKILL.md` ownership before planning a multi-file setup transaction. */
async function readOwnedEntryForSetup(
  destination: VerifiedSkillDestination,
  receipt: SkillReceipt | undefined,
): Promise<SkillFileRead | undefined> {
  if (!receipt) await assertUnownedSkillFolderEmpty(destination)
  const current = await readRegularFile(
    destination.workingTargetPath,
    UNREAD_SKILL_SENTENCES_OF_SETUP,
  )
  if (current) assertOwnedEntryMatchesReceipt(destination, receipt, current)
  return current
}

/** Computes the logical target path and private receipt file paths for the active skill host. */
function skillStoragePaths(
  storageRoot: string,
  homeRoot: string,
): {
  targetPath: string
  receiptDirectory: string
  receiptPath: string
  referencesReceiptPath: string
} {
  const targetPath = join(skillFolderPath(homeRoot), 'SKILL.md')
  const receiptDirectory = join(
    storageRoot,
    currentSkillHost().receiptFolderName,
  )
  return {
    targetPath,
    receiptDirectory,
    receiptPath: join(receiptDirectory, 'receipt.json'),
    referencesReceiptPath: join(receiptDirectory, REFERENCES_RECEIPT_FILENAME),
  }
}

/** Reconciles unrecorded stage files for `destination` using safe managed targets and packaged digests. */
async function cleanOrphanStagesForDestination(
  destination: VerifiedSkillDestination,
  receipt: SkillReceipt | undefined,
  packaged: PackagedSkillBundle,
): Promise<void> {
  const managedTargets = await safeManagedStageTargets(
    destination,
    receipt,
    packaged,
  )
  const packagedDigests = new Set([
    packaged.sha256,
    ...packaged.references.map((ref) => ref.sha256),
  ])
  await removeUnrecordedStages(
    destination.workingParent,
    managedTargets,
    packagedDigests,
  )
}

/** Verifies ownership and cleans orphan stages in order: owned setups clean stages before inspecting edited `SKILL.md`, while unreceipted setups verify the destination is absent or empty before touching any stages so another profile's active stages stay untouched. */
async function prepareSetupEntryAndCleanStages(
  destination: VerifiedSkillDestination,
  receipt: SkillReceipt | undefined,
  packaged: PackagedSkillBundle,
): ReturnType<typeof readOwnedEntryForSetup> {
  if (receipt) {
    await cleanOrphanStagesForDestination(destination, receipt, packaged)
    return readOwnedEntryForSetup(destination, receipt)
  }
  const current = await readOwnedEntryForSetup(destination, receipt)
  await cleanOrphanStagesForDestination(destination, receipt, packaged)
  return current
}

async function deploySkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot: string,
  entry: 'setup' | 'reconnect',
): Promise<CursorSkillResult> {
  const { targetPath, receiptDirectory, receiptPath, referencesReceiptPath } =
    skillStoragePaths(storageRoot, homeRoot)
  const packaged = await packageSkill(extensionPath)
  return withStorageLock(receiptDirectory, async () => {
    if (entry === 'reconnect') {
      const settled = await settleReconnectUnderLock(
        homeRoot,
        receiptDirectory,
        packaged,
      )
      if (settled) return settled
    }
    const initialDestination = await resolveSkillAncestors(homeRoot, {
      createMissing: false,
      allowMissing: true,
      refusal: NOT_A_FOLDER_REFUSAL,
      commandToRunAgain: SET_UP_AI_CHAT_COMMAND,
    })
    await assertSkillFolderNotRedirected(
      initialDestination,
      homeRoot,
      SET_UP_AI_CHAT_COMMAND,
    )
    await recoverRemovalAny(
      homeRoot,
      receiptDirectory,
      initialDestination,
      SET_UP_AI_CHAT_COMMAND,
    )
    const prePendingReceipt = settleReceiptForSetupDestination(
      await readReceipt(receiptPath, targetPath, SET_UP_AI_CHAT_COMMAND),
      initialDestination,
    )
    await recoverPendingAny(
      homeRoot,
      receiptDirectory,
      initialDestination,
      prePendingReceipt,
    )
    const rawReceipt = await readReceipt(
      receiptPath,
      targetPath,
      SET_UP_AI_CHAT_COMMAND,
    )
    const receipt = settleReceiptForSetupDestination(
      rawReceipt,
      initialDestination,
    )
    // Gate references-receipt.json on whether receipt.json existed on disk (not the settled receipt) so switching dotfiles profiles after a 0.2.187 removal on another profile still refuses clobbering that profile's active references-receipt.json, while deleting receipt.json resets ownership.
    const referencesReceipt = rawReceipt
      ? settleReferencesReceiptForSetupDestination(
          await readReferencesReceipt(
            referencesReceiptPath,
            targetPath,
            SET_UP_AI_CHAT_COMMAND,
          ),
          initialDestination,
        )
      : undefined
    const destination = await ensureSetupAncestorsMatch(
      homeRoot,
      initialDestination,
    )
    if (!receipt)
      await refuseSharedSkillFolder(destination, storageRoot, homeRoot)
    const current = await prepareSetupEntryAndCleanStages(
      destination,
      receipt,
      packaged,
    )
    const txDestination = toTransactionDestination(
      destination,
      receiptDirectory,
    )
    const runtime = buildTransactionRuntime(
      homeRoot,
      destination,
      txDestination,
    )
    const planned = await planSetupTransaction({
      destination: txDestination,
      skillReceipt: receipt,
      referencesReceipt,
      currentEntry: current,
      packaged,
      runtime,
    })
    if (planned.kind === 'current') {
      await assertReadDestinationUnchanged(homeRoot, destination)
      return {
        status: 'current',
        path: targetPath,
        sha256: packaged.sha256,
        version: packaged.version,
      }
    }
    const status = await executeSetupTransactionV2({
      destination: txDestination,
      skillReceipt: receipt,
      referencesReceipt,
      plan: planned,
      packaged,
      runtime,
    })
    return {
      status,
      path: targetPath,
      sha256: packaged.sha256,
      version: packaged.version,
    }
  })
}

/**
 * Checks a prior Cursor setup before reconnecting on editor restart. A skill that is missing, replaced or edited is never repaired implicitly; the receipted, unedited skill of this or an earlier extension version is updated to this installation's bytes through {@link deploySkill}, and the skill a newer window deployed is left as it is while the installation its receipt names still holds its publisher and the reference files the receipt names ({@link isRecordedInstallationUnusable}). After a rollback removed that newer installation the skill names a publisher that is gone, and it is updated like an outdated one.
 *
 * Several windows reconnect at once after an extension update. The file that matches its receipt is accepted without the lock; everything else is decided under the storage lock, and a window that finds the lock held by another window's update waits and checks again, a bounded number of times.
 *
 * @returns `current` for this installation's or a newer window's skill, `updated` after the implicit update.
 * @throws When the skill is missing or was changed, when the storage lock stays held through every attempt, and when a file of the setup could not be opened at that moment ({@link wordingUnopenedFiles}).
 * @example await verifyManagedCursorSkill('/ext', '/private', '/home')
 */
export async function verifyManagedCursorSkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return verifyForHost('cursor', extensionPath, storageRoot, homeRoot, options)
}

/**
 * Checks a prior Devin Desktop setup before reconnecting on window restart; the same work as {@link verifyManagedCursorSkill}, for the Devin skill and its `devin-skill` receipt. Called by the activation of {@link activate} in Devin Desktop.
 * @param extensionPath - The running installation.
 * @param storageRoot - Codebook's private storage.
 * @param homeRoot - The home folder whose `.config/devin/skills/codebook/SKILL.md` is managed.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns `current` for this installation's or a newer window's skill, `updated` after the implicit update.
 * @throws As {@link verifyManagedCursorSkill}, with sentences that name Devin Desktop.
 * @example await verifyManagedDevinSkill('/ext', '/private', '/home')
 */
export async function verifyManagedDevinSkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return verifyForHost('devin', extensionPath, storageRoot, homeRoot, options)
}

/**
 * Checks a prior Claude Code setup before it is relied on again; the same work as {@link verifyManagedCursorSkill}, for the Claude Code skill and its `claude-skill` receipt. Called by the Claude Code setup and by activation.
 * @param extensionPath - The running installation.
 * @param storageRoot - Codebook's private storage.
 * @param homeRoot - The home folder whose `.claude/skills/codebook/SKILL.md` is managed.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns `current` for this installation's or a newer window's skill, `updated` after the implicit update.
 * @throws As {@link verifyManagedCursorSkill}, with sentences that name Claude Code.
 * @example await verifyManagedClaudeSkill('/ext', '/private', '/home')
 */
export async function verifyManagedClaudeSkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return verifyForHost('claude', extensionPath, storageRoot, homeRoot, options)
}

/**
 * Checks a prior Antigravity setup before it is relied on again; the same work as {@link verifyManagedCursorSkill}, for the Antigravity skill and its `antigravity-skill` receipt. Called by the window-load refresh of the Antigravity setup.
 * @param extensionPath - The running installation.
 * @param storageRoot - Codebook's private storage.
 * @param homeRoot - The home folder whose `.gemini/config/skills/codebook/SKILL.md` is managed.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns `current` for this installation's or a newer window's skill, `updated` after the implicit update.
 * @throws As {@link verifyManagedCursorSkill}, with sentences that name Antigravity.
 * @example await verifyManagedAntigravitySkill('/ext', '/private', '/home')
 */
export async function verifyManagedAntigravitySkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return verifyForHost(
    'antigravity',
    extensionPath,
    storageRoot,
    homeRoot,
    options,
  )
}

/**
 * Checks a prior Codex setup before it is relied on again; the same work as {@link verifyManagedCursorSkill}, for the Codex skill and its `codex-skill` receipt. Called by the window-load refresh of the Codex setup and by the skill step of an LLM Wiki request that goes to Codex.
 * @param extensionPath - The running installation.
 * @param storageRoot - Codebook's private storage.
 * @param homeRoot - The home folder whose `.agents/skills/codebook/SKILL.md` is managed.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns `current` for this installation's or a newer window's skill, `updated` after the implicit update.
 * @throws As {@link verifyManagedCursorSkill}, with sentences that name Codex.
 * @example await verifyManagedCodexSkill('/ext', '/private', '/home')
 */
export async function verifyManagedCodexSkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return verifyForHost('codex', extensionPath, storageRoot, homeRoot, options)
}

/**
 * Tells whether the receipt of the Claude Code skill says Codebook has the skill installed, so the refresh at window load checks the skill only when there is one: a removal leaves the receipt with `installed: false`, and checking then would warn about a skill the learner removed on purpose.
 * @param storageRoot - Codebook's private storage, which holds the `claude-skill` receipt.
 * @param homeRoot - The home folder whose `.claude/skills/codebook/SKILL.md` is managed.
 * @returns `true` when the receipt says `installed`; `false` without a receipt and after a removal.
 * @throws With the sentence of an invalid record, as the reconnect does for a receipt it cannot read.
 * @example await hasInstalledClaudeSkill('/private', '/home') // => false after Remove Managed Claude Code Setup
 */
export function hasInstalledClaudeSkill(
  storageRoot: string,
  homeRoot = homedir(),
): Promise<boolean> {
  return hasInstalledForHost('claude', storageRoot, homeRoot)
}

/**
 * Tells whether the receipt of the Antigravity skill says Codebook has the skill installed, so the refresh at window load checks the skill only when there is one, as {@link hasInstalledClaudeSkill} does for Claude Code.
 * @param storageRoot - Codebook's private storage, which holds the `antigravity-skill` receipt.
 * @param homeRoot - The home folder whose `.gemini/config/skills/codebook/SKILL.md` is managed.
 * @returns `true` when the receipt says `installed`; `false` without a receipt and after a removal.
 * @throws With the sentence of an invalid record, as the reconnect does for a receipt it cannot read.
 * @example await hasInstalledAntigravitySkill('/private', '/home') // => false after Codebook: Remove Antigravity Setup
 */
export function hasInstalledAntigravitySkill(
  storageRoot: string,
  homeRoot = homedir(),
): Promise<boolean> {
  return hasInstalledForHost('antigravity', storageRoot, homeRoot)
}

/**
 * Tells whether the receipt of the Devin Desktop skill says Codebook has the skill installed, so the Wiki-only refresh at window load checks the skill only when there is one, as {@link hasInstalledAntigravitySkill} does for Antigravity.
 * @param storageRoot - Codebook's private storage, which holds the `devin-skill` receipt.
 * @param homeRoot - The home folder whose `.config/devin/skills/codebook/SKILL.md` is managed.
 * @returns `true` when the receipt says `installed`; `false` without a receipt and after a removal.
 * @throws With the sentence of an invalid record, as the reconnect does for a receipt it cannot read.
 * @example await hasInstalledDevinSkill('/private', '/home') // => false after Codebook: Remove Devin Desktop Setup
 */
export function hasInstalledDevinSkill(
  storageRoot: string,
  homeRoot = homedir(),
): Promise<boolean> {
  return hasInstalledForHost('devin', storageRoot, homeRoot)
}

/**
 * Tells whether the receipt of the Codex skill says Codebook has the skill installed, so the refresh at window load checks the skill only when there is one, as {@link hasInstalledClaudeSkill} does for Claude Code.
 * @param storageRoot - Codebook's private storage, which holds the `codex-skill` receipt.
 * @param homeRoot - The home folder whose `.agents/skills/codebook/SKILL.md` is managed.
 * @returns `true` when the receipt says `installed`; `false` without a receipt and after a removal.
 * @throws With the sentence of an invalid record, as the reconnect does for a receipt it cannot read.
 * @example await hasInstalledCodexSkill('/private', '/home') // => false after Codebook: Remove Managed Codex Setup
 */
export function hasInstalledCodexSkill(
  storageRoot: string,
  homeRoot = homedir(),
): Promise<boolean> {
  return hasInstalledForHost('codex', storageRoot, homeRoot)
}

/**
 * Reads the receipt of one host's skill for {@link hasInstalledClaudeSkill}, {@link hasInstalledAntigravitySkill}, {@link hasInstalledDevinSkill} and {@link hasInstalledCodexSkill}.
 * @param host - The editor whose receipt is read.
 * @returns Whether the receipt says `installed`.
 * @example await hasInstalledForHost('antigravity', '/private', '/home')
 */
function hasInstalledForHost(
  host: SkillHost,
  storageRoot: string,
  homeRoot: string,
): Promise<boolean> {
  return runForSkillHost(host, () =>
    wordingUnopenedFiles(SET_UP_AI_CHAT_COMMAND, async () => {
      const receipt = await readReceipt(
        join(storageRoot, currentSkillHost().receiptFolderName, 'receipt.json'),
        join(skillFolderPath(homeRoot), 'SKILL.md'),
        SET_UP_AI_CHAT_COMMAND,
      )
      return receipt?.installed === true
    }),
  )
}

/**
 * Runs the reconnect of the skill for one host, for {@link verifyManagedCursorSkill} and {@link verifyManagedDevinSkill}.
 * @param host - The editor the reconnect is for.
 * @returns `current` or `updated` ({@link CursorSkillResult}).
 * @example await verifyForHost('devin', '/ext', '/private', '/home')
 */
function verifyForHost(
  host: SkillHost,
  extensionPath: string,
  storageRoot: string,
  homeRoot: string,
  options?: SkillDeploymentOptions,
): Promise<CursorSkillResult> {
  return runForSkillHost(
    host,
    () =>
      wordingUnopenedFiles(SET_UP_AI_CHAT_COMMAND, () =>
        reconnectManagedSkill(extensionPath, storageRoot, homeRoot),
      ),
    options,
  )
}

/**
 * Does the reconnect's work for {@link verifyManagedCursorSkill}, which words a file this work could not open.
 * @returns `current` for this installation's or a newer window's skill, `updated` after the implicit update.
 * @throws When the skill is missing or was changed, when the storage lock stays held through every attempt, and {@link UnopenedSkillFile} for a file that could not be opened.
 * @example await reconnectManagedSkill('/ext', '/private', '/home')
 */
async function reconnectManagedSkill(
  extensionPath: string,
  storageRoot: string,
  homeRoot: string,
): Promise<CursorSkillResult> {
  const targetPath = join(skillFolderPath(homeRoot), 'SKILL.md')
  const receiptDirectory = join(
    storageRoot,
    currentSkillHost().receiptFolderName,
  )
  const pendingPath = join(receiptDirectory, 'pending.json')
  const removalPath = join(receiptDirectory, 'removal.json')
  const packaged = await packageSkill(extensionPath)
  for (let attempt = 1; ; attempt += 1) {
    const hasOutstandingJournal = Boolean(
      (await inspectedPath(pendingPath)) || (await inspectedPath(removalPath)),
    )
    if (!hasOutstandingJournal) {
      // Re-verify ancestor directories and symlink containment on every retry attempt before accepting without the lock.
      const destination = await assertSkillParents(
        homeRoot,
        SET_UP_AI_CHAT_COMMAND,
      )
      const seen = await inspectManagedSkill(
        homeRoot,
        receiptDirectory,
        destination,
        packaged,
      )
      const accepted = skillAcceptedWithoutLock(seen, targetPath, packaged)
      if (accepted) return accepted
    }
    try {
      // An interrupted journal, outdated skill or mismatch is settled under the lock, where no other window's update is half done.
      return await deploySkill(
        extensionPath,
        storageRoot,
        homeRoot,
        'reconnect',
      )
    } catch (error) {
      rethrowUnlessLockHeldElsewhere(error, attempt)
      // The other window's update leaves the receipt current; the next look then needs no lock.
      await delay(CURSOR_SKILL_RECONNECT_RETRY_DELAY_MS)
    }
  }
}

/** Returns managed target paths that are safe to probe for orphan stage reconciliation (skipping `references/*` unless `receipt.json` exists and `references/` is a verified real directory). */
async function safeManagedStageTargets(
  destination: VerifiedSkillDestination,
  rawReceipt: SkillReceipt | undefined,
  packaged: PackagedSkillBundle,
): Promise<string[]> {
  const targets = [destination.workingTargetPath]
  if (!rawReceipt) return targets
  const physicalRefsDir = join(destination.workingDirectory, 'references')
  const refsStatus = await inspectedPath(physicalRefsDir)
  if (!refsStatus || refsStatus.isSymbolicLink() || !refsStatus.isDirectory())
    return targets
  if (
    destination.resolvedTargetPath !== undefined &&
    !(await isVerifiedOwnedSafeDirectory(physicalRefsDir))
  )
    return targets
  for (const ref of packaged.references)
    targets.push(resolveManagedFilePath(destination.workingDirectory, ref.path))
  return targets
}

/** Verifies that `livePath` is a regular file matching `expected` inode and SHA-256 within `maxBytes`, never following symlinks. */
async function matchesVerifiedManagedFile(
  livePath: string,
  expected: { inode: RecordedFileId; sha256: string },
  maxBytes: number,
): Promise<boolean> {
  const look = await lookAtSkillFile(livePath, maxBytes)
  return (
    look.kind === 'read' &&
    isSameFileId(expected.inode, look.status.ino) &&
    sha256(look.bytes) === expected.sha256
  )
}

/** Adds logical and canonical paths for `relativePath` when the live file still matches `expected` on disk. */
async function addVerifiedWikiDocumentPath(
  paths: Set<string>,
  destination: VerifiedSkillDestination,
  relativePath: string,
  expected: { inode: RecordedFileId; sha256: string },
  maxBytes: number,
): Promise<void> {
  const livePath = resolveManagedFilePath(
    destination.workingDirectory,
    relativePath,
  )
  if (!(await matchesVerifiedManagedFile(livePath, expected, maxBytes))) return
  paths.add(
    resolveManagedFilePath(dirname(destination.targetPath), relativePath),
  )
  if (destination.resolvedTargetPath) paths.add(livePath)
}

/** Reads `references-receipt.json` safely for Wiki update sign checks and adds `references/deepwiki.md` when both folder and file verify intact. */
async function addVerifiedManagedDeepWikiPath(
  paths: Set<string>,
  receiptDirectory: string,
  targetPath: string,
  destination: VerifiedSkillDestination,
): Promise<void> {
  const referencesReceipt = await readReferencesReceipt(
    join(receiptDirectory, REFERENCES_RECEIPT_FILENAME),
    targetPath,
    SET_UP_AI_CHAT_COMMAND,
  ).catch(() => undefined)
  const deepwikiEntry = referencesReceipt?.files.find(
    (entry) => entry.path === 'references/deepwiki.md',
  )
  if (
    !referencesReceipt?.installed ||
    referencesReceipt.resolvedTargetPath !== destination.resolvedTargetPath ||
    !deepwikiEntry
  )
    return
  const physicalRefsDir = join(destination.workingDirectory, 'references')
  const refsDirStatus = await inspectedPath(physicalRefsDir)
  if (!refsDirStatus) return
  await assertReferencesDirectorySafe(
    destination,
    physicalRefsDir,
    join(dirname(destination.targetPath), 'references'),
    refsDirStatus,
    SET_UP_AI_CHAT_COMMAND,
  )
  await addVerifiedWikiDocumentPath(
    paths,
    destination,
    'references/deepwiki.md',
    deepwikiEntry,
    boundedReadLimitFor(
      'references/deepwiki.md',
      referencesReceipt.referenceMaxBytes,
      SKILL_REFERENCE_MAX_BYTES,
    ) ?? SKILL_REFERENCE_MAX_BYTES,
  )
}

/**
 * Returns verified managed user-skill `SKILL.md` and `references/deepwiki.md` paths (logical and canonical when an opted-in ancestor symlink is active) so VS Code Wiki update sign detection recognizes reads of Codebook's deployed skill copy while still rejecting edited, symlinked, or unrelated user files.
 *
 * @param host - Managed skill host (`'claude'` or `'cursor'`).
 * @param storageRoot - Codebook's private extension storage root.
 * @param homeRoot - User home folder (defaults to `homedir()`).
 * @param options - Optional per-call symlink opt-in policy.
 * @returns Verified managed `SKILL.md` and `references/deepwiki.md` paths, or `[]` when not installed or unreadable.
 * @example
 * await verifiedManagedSkillWikiDocumentPaths('claude', '/private', '/home')
 */
export async function verifiedManagedSkillWikiDocumentPaths(
  host: SkillHost,
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<string[]> {
  return runForSkillHost(
    host,
    async () => {
      const receiptDirectory = join(
        storageRoot,
        currentSkillHost().receiptFolderName,
      )
      const targetPath = join(skillFolderPath(homeRoot), 'SKILL.md')
      const destination = await resolveSkillAncestors(homeRoot, {
        createMissing: false,
        allowMissing: true,
        refusal: MISSING_OR_REDIRECTED_REFUSAL,
        commandToRunAgain: SET_UP_AI_CHAT_COMMAND,
      })
      await assertSkillFolderNotRedirected(
        destination,
        homeRoot,
        SET_UP_AI_CHAT_COMMAND,
      )
      const receipt = await readReceipt(
        join(receiptDirectory, 'receipt.json'),
        targetPath,
        SET_UP_AI_CHAT_COMMAND,
      )
      if (
        !receipt?.installed ||
        receipt.resolvedTargetPath !== destination.resolvedTargetPath
      )
        return []
      const paths = new Set<string>()
      await addVerifiedWikiDocumentPath(
        paths,
        destination,
        SKILL_ENTRY_RELATIVE_PATH,
        { inode: receipt.inode, sha256: receipt.skillSha256 },
        SKILL_REFERENCE_MAX_BYTES,
      )
      await addVerifiedManagedDeepWikiPath(
        paths,
        receiptDirectory,
        targetPath,
        destination,
      ).catch(() => undefined)
      if (destination.resolvedTargetPath !== undefined) {
        const rechecked = await assertSkillParents(
          homeRoot,
          SET_UP_AI_CHAT_COMMAND,
        )
        assertResolvedDestinationMatches(
          destination,
          rechecked,
          SET_UP_AI_CHAT_COMMAND,
        )
      }
      return [...paths]
    },
    options,
  ).catch(() => [])
}

/**
 * Gives the reconnect's answer for a skill that needs no lock and no write, for {@link verifyManagedCursorSkill} after every look at the receipt and the file.
 * @param seen - How the receipt and the deployed file stand to this installation ({@link inspectManagedSkill}).
 * @param targetPath - The managed skill file in Cursor's user skills.
 * @param packaged - Digest and version of the skill this installation packages.
 * @returns
 * - `current` with this installation's digest and version, for the file that holds its bytes
 * - `current` with the receipt's digest and version, for the skill a newer window deployed
 * - `undefined` for an outdated or changed skill, which is decided under the storage lock
 * @example skillAcceptedWithoutLock({ kind: 'changed' }, '/home/user/.cursor/skills/codebook/SKILL.md', packaged) // => undefined
 */
function skillAcceptedWithoutLock(
  seen: ManagedSkillState,
  targetPath: string,
  packaged: { sha256: string; version: string },
): CursorSkillResult | undefined {
  if (seen.kind === 'current')
    return {
      status: 'current',
      path: targetPath,
      sha256: packaged.sha256,
      version: packaged.version,
    }
  // A window still running an earlier extension leaves the newer window's skill and reconnects with it.
  if (seen.kind === 'newer')
    return {
      status: 'current',
      path: targetPath,
      sha256: seen.receipt.skillSha256,
      version: seen.receipt.skillVersion,
    }
  return undefined
}

/**
 * Ends the reconnect with a deployment's failure unless waiting can help, for {@link verifyManagedCursorSkill} when {@link deploySkill} threw: only a lock another window holds is waited for, and only while attempts are left.
 * The lock's refusal is told by its type ({@link StorageLockHeldError}), never by an `EEXIST` under the error: the refusal of a file that took the skill's path before its link carries the link's `EEXIST`, and waiting would only turn its sentence into the one of a changed skill.
 * @param error - What the deployment threw.
 * @param attempt - The number of this attempt, from 1.
 * @throws `error` itself when it is no held lock, and at the last of {@link CURSOR_SKILL_RECONNECT_ATTEMPTS}.
 * @example rethrowUnlessLockHeldElsewhere(new Error('changed'), 1) // throws that error
 */
function rethrowUnlessLockHeldElsewhere(error: unknown, attempt: number): void {
  if (
    !(error instanceof StorageLockHeldError) ||
    attempt >= CURSOR_SKILL_RECONNECT_ATTEMPTS
  )
    throw error
}

/**
 * Refuses a removal whose way to the skill folder is redirected, for {@link removeManagedCursorSkill}; a folder that is not there is no refusal: nothing of the skill can stand under it, as for a learner who never set Cursor chat up.
 * @param homeRoot - The home folder whose `.cursor/skills` holds the skill folder.
 * @returns The verified destination coordinates (preserving canonical prefix if an upper opted-in symlink was traversed).
 */
async function assertSkillParentsOfRemoval(
  homeRoot: string,
): Promise<VerifiedSkillDestination> {
  return resolveSkillAncestors(homeRoot, {
    createMissing: false,
    allowMissing: true,
    refusal: MISSING_OR_REDIRECTED_REFUSAL,
    commandToRunAgain: removalCommand(),
  })
}

/**
 * Removes only the exact receipted Cursor skill after an explicit user command; setup can restore it later. Called by the removal command of {@link activate}, which then goes on to Codebook's empty Cursor MCP config, whatever the answer.
 * Every refusal that names a command to run again names the removal (the removal command); the one of an interrupted setup names the setup, which recovers it, and the removal after it ({@link SETUP_INTERRUPTED_BEFORE_REMOVAL}).
 * @param storageRoot - Codebook's private storage, which holds the receipt and the storage lock.
 * @param homeRoot - The home folder whose `.cursor/skills/codebook/SKILL.md` is managed; tests pass a temporary one.
 * @returns
 * - `removed`: Codebook's skill was moved away and retained privately, or its file or folder was already gone and the receipt now says so
 * - `already-removed`: the receipt says an earlier removal took the skill away; nothing was changed, and the command goes on to what that removal could not finish
 * - `not-installed`: no receipt exists (Cursor chat was never set up here, or the learner deleted the receipt as an invalid record's sentence says); no file was changed
 * @throws When the file at the skill's path is not the one Codebook installed (it stays, and the sentence says what to do), when a record of an interrupted setup or removal is in the way, and when a file of the setup could not be opened at that moment ({@link wordingUnopenedFiles}).
 * @example await removeManagedCursorSkill('/private', '/home') // => { status: 'removed', path, sha256, version }
 */
export async function removeManagedCursorSkill(
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillRemoval> {
  return removeForHost('cursor', storageRoot, homeRoot, options)
}

/**
 * Removes only the exact receipted Devin Desktop skill after an explicit user command; the same work as {@link removeManagedCursorSkill}, for the Devin skill and its `devin-skill` receipt. Called by the Devin removal command of {@link activate}.
 * @param storageRoot - Codebook's private storage, which holds the receipt and the storage lock.
 * @param homeRoot - The home folder whose `.config/devin/skills/codebook/SKILL.md` is managed.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns How the removal ended ({@link CursorSkillRemoval}): `removed`, `already-removed` or `not-installed`.
 * @throws As {@link removeManagedCursorSkill}, with sentences that name Devin Desktop.
 * @example await removeManagedDevinSkill('/private', '/home') // => { status: 'removed', path, sha256, version }
 */
export async function removeManagedDevinSkill(
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillRemoval> {
  return removeForHost('devin', storageRoot, homeRoot, options)
}

/**
 * Removes only the exact receipted Claude Code skill after an explicit user command; the same work as {@link removeManagedCursorSkill}, for the Claude Code skill and its `claude-skill` receipt. Called by **Codebook: Remove Managed Claude Code Setup**.
 * @param storageRoot - Codebook's private storage, which holds the receipt and the storage lock.
 * @param homeRoot - The home folder whose `.claude/skills/codebook/SKILL.md` is managed.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns How the removal ended ({@link CursorSkillRemoval}): `removed`, `already-removed` or `not-installed`.
 * @throws As {@link removeManagedCursorSkill}, with sentences that name Claude Code.
 * @example await removeManagedClaudeSkill('/private', '/home') // => { status: 'removed', path, sha256, version }
 */
export async function removeManagedClaudeSkill(
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillRemoval> {
  return removeForHost('claude', storageRoot, homeRoot, options)
}

/**
 * Removes only the exact receipted Antigravity skill after an explicit user command; the same work as {@link removeManagedCursorSkill}, for the Antigravity skill and its `antigravity-skill` receipt. Called by **Codebook: Remove Antigravity Setup**.
 * @param storageRoot - Codebook's private storage, which holds the receipt and the storage lock.
 * @param homeRoot - The home folder whose `.gemini/config/skills/codebook/SKILL.md` is managed.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns How the removal ended ({@link CursorSkillRemoval}): `removed`, `already-removed` or `not-installed`.
 * @throws As {@link removeManagedCursorSkill}, with sentences that name Antigravity.
 * @example await removeManagedAntigravitySkill('/private', '/home') // => { status: 'removed', path, sha256, version }
 */
export async function removeManagedAntigravitySkill(
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillRemoval> {
  return removeForHost('antigravity', storageRoot, homeRoot, options)
}

/**
 * Removes only the exact receipted Codex skill after an explicit user command; the same work as {@link removeManagedCursorSkill}, for the Codex skill and its `codex-skill` receipt. Called by **Codebook: Remove Managed Codex Setup**.
 * @param storageRoot - Codebook's private storage, which holds the receipt and the storage lock.
 * @param homeRoot - The home folder whose `.agents/skills/codebook/SKILL.md` is managed.
 * @param options - Optional per-call policy flags (`allowHomeDirectorySymlinks`).
 * @returns How the removal ended ({@link CursorSkillRemoval}): `removed`, `already-removed` or `not-installed`.
 * @throws As {@link removeManagedCursorSkill}, with sentences that name Codex.
 * @example await removeManagedCodexSkill('/private', '/home') // => { status: 'removed', path, sha256, version }
 */
export async function removeManagedCodexSkill(
  storageRoot: string,
  homeRoot = homedir(),
  options?: SkillDeploymentOptions,
): Promise<CursorSkillRemoval> {
  return removeForHost('codex', storageRoot, homeRoot, options)
}

/**
 * Runs the removal of the skill for one host, for {@link removeManagedCursorSkill} and {@link removeManagedDevinSkill}.
 * @param host - The editor the removal is for.
 * @returns How the removal ended ({@link CursorSkillRemoval}).
 * @example await removeForHost('devin', '/private', '/home')
 */
function removeForHost(
  host: SkillHost,
  storageRoot: string,
  homeRoot: string,
  options?: SkillDeploymentOptions,
): Promise<CursorSkillRemoval> {
  return runForSkillHost(
    host,
    () =>
      wordingUnopenedFiles(removalCommand(), () =>
        removeManagedSkillUnderLock(storageRoot, homeRoot),
      ),
    options,
  )
}

/** Verifies resolved destination identity against whichever installed receipts are active before removal proceeds. */
function assertRemovalReceiptsMatchDestination(
  receipt: SkillReceipt,
  referencesReceipt: SkillReferencesReceipt | undefined,
  destination: VerifiedSkillDestination,
): void {
  if (receipt.installed)
    assertResolvedDestinationMatches(receipt, destination, removalCommand())
  if (referencesReceipt?.installed)
    assertResolvedDestinationMatches(
      referencesReceipt,
      destination,
      removalCommand(),
    )
}

/** Completes removal against confirmed destination directories once lock, recovery, and receipt eligibility have passed. */
async function performConfirmedRemoval(params: {
  homeRoot: string
  targetPath: string
  receiptDirectory: string
  destination: VerifiedSkillDestination
  receipt: SkillReceipt
  referencesReceipt: SkillReferencesReceipt | undefined
}): Promise<CursorSkillRemoval> {
  const {
    homeRoot,
    targetPath,
    receiptDirectory,
    destination,
    receipt,
    referencesReceipt,
  } = params
  assertRemovalReceiptsMatchDestination(receipt, referencesReceipt, destination)
  const txDestination = toTransactionDestination(destination, receiptDirectory)
  if (!(await inspectedPath(destination.workingDirectory))) {
    const removed = await finishMissingRemovalV2({
      destination: txDestination,
      skillReceipt: receipt,
      referencesReceipt,
      runtime: { fs: { rmdir }, inspectedPath },
    })
    return { status: 'removed', path: targetPath, ...removed }
  }
  const confirmedDestination = await assertSkillParents(
    homeRoot,
    removalCommand(),
  )
  assertRemovalReceiptsMatchDestination(
    receipt,
    referencesReceipt,
    confirmedDestination,
  )
  const confirmedTxDestination = toTransactionDestination(
    confirmedDestination,
    receiptDirectory,
  )
  const runtime = buildTransactionRuntime(
    homeRoot,
    confirmedDestination,
    confirmedTxDestination,
  )
  const targets = await planRemovalTargets({
    destination: confirmedTxDestination,
    skillReceipt: receipt,
    referencesReceipt,
    runtime,
  })
  const removed =
    targets.length === 0
      ? await finishMissingRemovalV2({
          destination: confirmedTxDestination,
          skillReceipt: receipt,
          referencesReceipt,
          runtime,
        })
      : await executeRemovalTransactionV2({
          destination: confirmedTxDestination,
          skillReceipt: receipt,
          referencesReceipt,
          targets,
          runtime,
        })
  return { status: 'removed', path: targetPath, ...removed }
}

/**
 * Does the removal's work under the storage lock for {@link removeManagedCursorSkill}, which words a file this work could not open.
 * @returns How the removal ended ({@link CursorSkillRemoval}).
 * @throws What {@link removeManagedCursorSkill} names, and {@link UnopenedSkillFile} for a file that could not be opened.
 * @example await removeManagedSkillUnderLock('/private', '/home')
 */
/** Reads `receipt.json` and, when `receipt.json` exists, `references-receipt.json` for a locked removal run. */
async function readReceiptsForRemoval(
  receiptPath: string,
  referencesReceiptPath: string,
  targetPath: string,
): Promise<{
  receipt: SkillReceipt | undefined
  referencesReceipt: SkillReferencesReceipt | undefined
}> {
  const receipt = await readReceipt(receiptPath, targetPath, removalCommand())
  const referencesReceipt = receipt
    ? await readReferencesReceipt(
        referencesReceiptPath,
        targetPath,
        removalCommand(),
      )
    : undefined
  return { receipt, referencesReceipt }
}

/** Runs the locked removal steps for {@link removeManagedSkillUnderLock}, continuing into sibling reference removal if a recovered legacy `v1` removal left installed references behind. */
async function executeRemovalUnderLock(
  storageRoot: string,
  homeRoot: string,
): Promise<CursorSkillRemoval> {
  const { targetPath, receiptDirectory, receiptPath, referencesReceiptPath } =
    skillStoragePaths(storageRoot, homeRoot)
  const destination = await assertSkillParentsOfRemoval(homeRoot)
  await assertSkillFolderNotRedirected(destination, homeRoot, removalCommand())
  if (await inspectedPath(join(receiptDirectory, 'pending.json')))
    throw new Error(SETUP_INTERRUPTED_BEFORE_REMOVAL())
  const recovered = await recoverRemovalAny(
    homeRoot,
    receiptDirectory,
    destination,
    removalCommand(),
  )
  const { receipt, referencesReceipt } = await readReceiptsForRemoval(
    receiptPath,
    referencesReceiptPath,
    targetPath,
  )
  if (recovered?.completed && !referencesReceipt?.installed)
    return {
      status: 'removed',
      path: targetPath,
      sha256: recovered.owner.skillSha256,
      version: recovered.owner.skillVersion,
    }
  // Without receipt.json Codebook knows no skill as its own (never touch files when the learner deleted receipt.json).
  if (!receipt) return { status: 'not-installed', path: targetPath }
  if (!receipt.installed && !referencesReceipt?.installed)
    return {
      status: 'already-removed',
      path: targetPath,
      sha256: receipt.skillSha256,
      version: receipt.skillVersion,
    }
  return performConfirmedRemoval({
    homeRoot,
    targetPath,
    receiptDirectory,
    destination,
    receipt,
    referencesReceipt,
  })
}

async function removeManagedSkillUnderLock(
  storageRoot: string,
  homeRoot: string,
): Promise<CursorSkillRemoval> {
  const { receiptDirectory } = skillStoragePaths(storageRoot, homeRoot)
  return withStorageLock(receiptDirectory, () =>
    executeRemovalUnderLock(storageRoot, homeRoot),
  )
}
