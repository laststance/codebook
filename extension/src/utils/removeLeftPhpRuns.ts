import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  PHP_LEFT_FOLDER_MIN_AGE_MS,
  PHP_LEFT_RUN_TERM_WAIT_MS,
  PHP_LEFT_SERVER_ANSWER_MS,
  PHP_RUN_FOLDER_NAME,
  PHP_RUN_OWNER_LIMIT_BYTES,
} from '../constants'
import {
  PHP_RUN_OWNER_FILE,
  type PhpRunOwner,
  phpRunOwnerSchema,
  type RecordedPhpProcess,
} from '../phpRunOwnerSchema'

import { acceptsLoopbackConnection } from './acceptsLoopbackConnection'
import {
  endRecordedGroup,
  REAL_GROUP_MEANS,
  type RecordedGroupMeans,
  stateOfRecordedProcess,
} from './endRecordedGroup'
import { isGroupCertainlyGone } from './isGroupCertainlyGone'
import { isMissingEntryError } from './isMissingEntryError'
import { isProcessGroupGone } from './isProcessGroupGone'
import { readBoundedFile } from './readBoundedFile'
import { readProcessPsField } from './readProcessPsField'

/** What {@link removeLeftPhpRuns} looks and acts through; each is the real one unless a test names its own. */
type LeftPhpRunInputs = Partial<RecordedGroupMeans> & {
  /** Where runs keep their folders; the system's temporary folder. */
  parent?: string
  /** Hears one line about a program that was ended, and about programs nobody can identify. */
  log?: (line: string) => void
  /** How long a program has after `SIGTERM`. */
  graceMs?: number
}
type Readers = Required<Omit<LeftPhpRunInputs, 'parent'>>

/** Ends a left program with everything in its process group, and says so. @returns As {@link endRecordedGroup}. */
async function endLeftProgram(
  program: RecordedPhpProcess,
  readers: Readers,
): Promise<boolean> {
  const { processId } = program
  const isEnded = await endRecordedGroup(program, readers.graceMs, readers)
  readers.log(
    isEnded
      ? `Ended a PHP program that an editor window left running when it was closed by force (process ${processId}).`
      : `Asked a PHP program that an editor window left running to end (process ${processId}). Codebook cannot tell any more whether that process is the program, so it did not kill it. The next run with PHP looks again.`,
  )
  return isEnded
}

/**
 * Looks for a web server that a window started and could not write down any more, because it was killed in that moment.
 * @param port - Where the server was to listen; a test has none.
 * @returns Whether its folder can go: not while something listens there, which is probably that server, and nobody can say so for certain.
 */
async function isServerGone(
  port: number | undefined,
  { log }: Readers,
): Promise<boolean> {
  if (port === undefined) return true
  const answers = await acceptsLoopbackConnection(
    '127.0.0.1',
    port,
    PHP_LEFT_SERVER_ANSWER_MS,
    new AbortController().signal,
  )
  if (!answers) return true
  log(
    `An editor window was closed by force while it started PHP's web server on 127.0.0.1:${port}, and something still listens there. Codebook cannot tell whether it is that server, so it did not end it. Find it with "lsof -nP -iTCP:${port} -sTCP:LISTEN".`,
  )
  return false
}

/** Looks for a program whose start the system did not tell: its number alone does not say whose a process is, so nothing is ended. @returns Whether its folder can go: nobody has the number, or nothing listens at the server's port. */
async function isUndatedProgramGone(
  processId: number,
  port: number | undefined,
  readers: Readers,
): Promise<boolean> {
  if (isGroupCertainlyGone(isProcessGroupGone, processId)) return true
  return port !== undefined && isServerGone(port, readers)
}

/**
 * Clears what is left of the program of an ended window: a test, or the web server of a page.
 * @returns Whether its folder can go: not while something may still run that nobody can identify.
 */
async function clearLeftProgram(
  { test: program, port }: PhpRunOwner,
  readers: Readers,
): Promise<boolean> {
  if (!program) return isServerGone(port, readers)
  const { processId, startedAt } = program
  if (startedAt === undefined)
    return isUndatedProgramGone(processId, port, readers)
  const recorded = { processId, startedAt }
  const state = await stateOfRecordedProcess(recorded, readers.readStart)
  if (state === 'unknown') return false
  if (state === 'replaced') return true
  if (state === 'runs') {
    // The debugger starts PHP as the leader of a group; a process that leads none is not what was started.
    if ((await readProcessPsField(processId, 'pgid')) !== String(processId))
      return false
    return endLeftProgram(recorded, readers)
  }
  if (isGroupCertainlyGone(isProcessGroupGone, processId)) return true
  readers.log(
    `A PHP program of a closed editor window has ended, but programs of its process group ${processId} still run. Codebook cannot tell whose they are, so it ended none of them. List them with "pgrep -l -g ${processId}".`,
  )
  return false
}

/** What a run puts into its folder: whose it is, first under a name for the moment, PHP's settings and PHPUnit's cache. */
const RUN_FILES = /^(?:owner\.json\.[\da-f-]{36}\.tmp|codebook\.ini|phpunit)$/

/** Whether a folder that does not say whose it is holds nothing that a run would not write, so that it can be one's. */
async function holdsOnlyRunFiles(folder: string): Promise<boolean> {
  return (await readdir(folder)).every((name) => RUN_FILES.test(name))
}

/** Whether nothing has a name; a name that cannot be looked at is not missing. */
function isMissing(path: string): Promise<boolean> {
  return lstat(path).then(() => false, isMissingEntryError)
}

/** Reads whose a folder is: `nobody` for one that a run left before it could say so; nothing for one of another user, for a link, and for one that is being made. @throws For a file that says anything else. */
async function ownerOf(folder: string) {
  const entry = await lstat(folder)
  // Everybody may write into a shared temporary folder, and what stands there names processes to end.
  if (!entry.isDirectory() || entry.uid !== process.getuid?.()) return undefined
  const path = join(folder, PHP_RUN_OWNER_FILE)
  // A run says whose the folder is before it starts anything: one that never did was killed at that, unless it is being made or removed right now.
  if (await isMissing(path)) {
    const isOld = Date.now() - entry.mtimeMs > PHP_LEFT_FOLDER_MIN_AGE_MS
    return isOld && (await holdsOnlyRunFiles(folder)) ? 'nobody' : undefined
  }
  const bytes = await readBoundedFile(path, PHP_RUN_OWNER_LIMIT_BYTES)
  return phpRunOwnerSchema.parse(JSON.parse(bytes.toString('utf8')))
}

/** Clears one folder; one that cannot be judged stays as it is. */
async function clearFolder(folder: string, readers: Readers): Promise<void> {
  const owner = await ownerOf(folder)
  if (!owner) return
  if (owner === 'nobody') {
    await rm(folder, { recursive: true, force: true })
    return
  }
  const host = await stateOfRecordedProcess(owner.host, readers.readStart)
  // Another window's run, or one nobody can judge.
  if (host === 'runs' || host === 'unknown') return
  if (await clearLeftProgram(owner, readers))
    await rm(folder, { recursive: true, force: true })
}

/**
 * Takes away what the runs of killed editor windows left: a PHP program that still runs, a test or the web server of a page, and the runs' private folders.
 *
 * Why it exists: when an editor is killed, PHP loses its debugger and runs on without a pause: a test until its end or PHPUnit's next output, a server until somebody ends it. The next run then finds what is left. A process is ended only when its id, its start and its group are those of the recorded one, because an id alone can have gone to any other program by now; before the second signal, which nothing survives, both are asked for once more. Everybody can put a folder into the system's temporary one, so only the exact name of a run's folder counts ({@link PHP_RUN_FOLDER_NAME}).
 * Called by {@link OwnedPhpTestRun} before it plans a run, and before the servers of a Laravel page start. It never throws: a folder that cannot be judged or cleared waits for the next run.
 *
 * @param inputs - The folder, the readers and the signal to use, and the log ({@link LeftPhpRunInputs}).
 * @example await removeLeftPhpRuns({ log: (line) => output.info(line) })
 */
export async function removeLeftPhpRuns(
  inputs: LeftPhpRunInputs = {},
): Promise<void> {
  const {
    parent = await realpath(tmpdir()),
    log = (): void => undefined,
    graceMs = PHP_LEFT_RUN_TERM_WAIT_MS,
    readStart = REAL_GROUP_MEANS.readStart,
    signalGroup = REAL_GROUP_MEANS.signalGroup,
  } = inputs
  const readers: Readers = { log, graceMs, readStart, signalGroup }
  const names = await readdir(parent).catch(() => [])
  for (const name of names)
    if (PHP_RUN_FOLDER_NAME.test(name))
      await clearFolder(join(parent, name), readers).catch(() => undefined)
}
