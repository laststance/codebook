import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  NODE_SERVER_GROUP_EXIT_POLL_MS,
  PHP_LEFT_RUN_TERM_WAIT_MS,
  PHP_RUN_FOLDER_PREFIX,
  PHP_RUN_OWNER_LIMIT_BYTES,
} from '../constants'
import {
  PHP_RUN_OWNER_FILE,
  phpRunOwnerSchema,
  type RecordedPhpProcess,
} from '../phpRunOwnerSchema'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { isGroupCertainlyGone } from './isGroupCertainlyGone'
import { isProcessGone } from './isProcessGone'
import { isProcessGroupGone } from './isProcessGroupGone'
import { processStartFormHere } from './processStartFormHere'
import { readBoundedFile } from './readBoundedFile'
import { readProcessPsField } from './readProcessPsField'
import { readProcessStart } from './readProcessStart'
import { signalProcessGroup } from './signalProcessGroup'

/** What {@link removeLeftPhpRuns} looks and acts through; each is the real one unless a test names its own. */
type LeftPhpRunInputs = {
  /** Where runs keep their folders; the system's temporary folder. */
  parent?: string
  /** Hears one line about a test that was ended, and about programs nobody can identify. */
  log?: (line: string) => void
  readStart?: (processId: number) => Promise<string | undefined>
  signalGroup?: (processGroup: number, signal: NodeJS.Signals) => void
  /** How long a test has after `SIGTERM`. */
  graceMs?: number
}
type Readers = Required<Omit<LeftPhpRunInputs, 'parent'>>

/**
 * What became of a recorded process:
 * - `runs`: a process has its id and its start
 * - `ended`: no process has its id
 * - `replaced`: its id went to another process, which the system only does once nothing of its group is left
 * - `unknown`: nobody can tell here
 */
type RecordedState = 'runs' | 'ended' | 'replaced' | 'unknown'

/** The system and the space of process ids a start was read in: `ps` in `ps:Sun Dec 27 …`. */
function formOf(startedAt: string): string {
  return startedAt.slice(0, startedAt.indexOf(':'))
}

/** Judges a recorded process by its id and its start together, never by its id alone. */
async function stateOf(
  { processId, startedAt }: RecordedPhpProcess,
  readStart: Readers['readStart'],
): Promise<RecordedState> {
  // A container can share the temporary folder; its process ids name other processes here.
  if (formOf(startedAt) !== processStartFormHere()) return 'unknown'
  const startedNow = await readStart(processId)
  if (startedNow === undefined)
    return isProcessGone(processId) ? 'ended' : 'unknown'
  return startedNow === startedAt ? 'runs' : 'replaced'
}

/**
 * Ends a left test with everything in its process group.
 * @returns Whether it was ended; `false` once nobody can tell any more whose process has the number.
 */
async function endGroup(
  test: RecordedPhpProcess,
  readers: Readers,
): Promise<boolean> {
  const { processId: processGroup } = test
  readers.signalGroup(processGroup, 'SIGTERM')
  const isGone = await waitUntil(
    () => isGroupCertainlyGone(isProcessGroupGone, processGroup),
    'the left test to end',
    readers.graceMs,
    undefined,
    NODE_SERVER_GROUP_EXIT_POLL_MS,
  ).catch(() => false)
  if (!isGone) {
    // The number can have gone to another program during the wait. A leader that ended is no doubt: its number stays with the group while a member of it runs.
    const state = await stateOf(test, readers.readStart)
    if (state === 'replaced' || state === 'unknown') {
      readers.log(
        `Asked a PHP test that an editor window left running to end (process ${processGroup}). Codebook cannot tell any more whether that process is the test, so it did not kill it. The next PHP test run looks again.`,
      )
      return false
    }
    readers.signalGroup(processGroup, 'SIGKILL')
  }
  readers.log(
    `Ended a PHP test that an editor window left running when it was closed by force (process ${processGroup}).`,
  )
  return true
}

/**
 * Clears what is left of the test of an ended window.
 * @returns Whether its folder can go: not while something may still run that nobody can identify.
 */
async function clearLeftTest(
  test: RecordedPhpProcess | undefined,
  readers: Readers,
): Promise<boolean> {
  if (!test) return true
  const { processId } = test
  const state = await stateOf(test, readers.readStart)
  if (state === 'unknown') return false
  if (state === 'replaced') return true
  if (state === 'runs') {
    // The debugger starts PHP as the leader of a group; a process that leads none is not what was started.
    if ((await readProcessPsField(processId, 'pgid')) !== String(processId))
      return false
    return endGroup(test, readers)
  }
  if (isGroupCertainlyGone(isProcessGroupGone, processId)) return true
  readers.log(
    `A PHP test of a closed editor window has ended, but programs of its process group ${processId} still run. Codebook cannot tell whose they are, so it ended none of them. List them with "pgrep -l -g ${processId}".`,
  )
  return false
}

/** Reads whose a folder is; nothing for one of another user, for a link, and for a file that says anything else. */
async function ownerOf(folder: string) {
  const entry = await lstat(folder)
  // Everybody may write into a shared temporary folder, and what stands there names processes to end.
  if (!entry.isDirectory() || entry.uid !== process.getuid?.()) return undefined
  const bytes = await readBoundedFile(
    join(folder, PHP_RUN_OWNER_FILE),
    PHP_RUN_OWNER_LIMIT_BYTES,
  )
  return phpRunOwnerSchema.parse(JSON.parse(bytes.toString('utf8')))
}

/** Clears one folder; one that cannot be judged stays as it is. */
async function clearFolder(folder: string, readers: Readers): Promise<void> {
  const owner = await ownerOf(folder)
  if (!owner) return
  const host = await stateOf(owner.host, readers.readStart)
  // Another window's run, or one nobody can judge.
  if (host === 'runs' || host === 'unknown') return
  if (await clearLeftTest(owner.test, readers))
    await rm(folder, { recursive: true, force: true })
}

/**
 * Takes away what the `php-test` runs of killed editor windows left: a test that still runs, and the runs' private folders.
 *
 * Why it exists: when an editor is killed, PHP loses its debugger and runs on without a pause, until its end or PHPUnit's next output; the next run then finds what is left. A process is ended only when its id, its start and its group are those of the recorded test, because an id alone can have gone to any other program by now; before the second signal, which nothing survives, both are asked for once more.
 * Called by {@link OwnedPhpTestRun} before it plans a run. It never throws: a folder that cannot be judged or cleared waits for the next run.
 *
 * @param inputs - The folder, the readers and the signal to use, and the log ({@link LeftPhpRunInputs}).
 * @example await removeLeftPhpRuns({ log: (line) => output.info(line) })
 */
export async function removeLeftPhpRuns(
  inputs: LeftPhpRunInputs = {},
): Promise<void> {
  const readers: Readers = {
    log: inputs.log ?? ((): void => undefined),
    readStart: inputs.readStart ?? readProcessStart,
    signalGroup: inputs.signalGroup ?? signalProcessGroup,
    graceMs: inputs.graceMs ?? PHP_LEFT_RUN_TERM_WAIT_MS,
  }
  const parent = inputs.parent ?? (await realpath(tmpdir()))
  const names = await readdir(parent).catch(() => [])
  for (const name of names)
    if (name.startsWith(PHP_RUN_FOLDER_PREFIX))
      await clearFolder(join(parent, name), readers).catch(() => undefined)
}
