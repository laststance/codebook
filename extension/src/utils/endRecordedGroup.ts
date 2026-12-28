import { NODE_SERVER_GROUP_EXIT_POLL_MS } from '../constants'
import type { RecordedPhpProcess } from '../phpRunOwnerSchema'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { isGroupCertainlyGone } from './isGroupCertainlyGone'
import { isProcessGone } from './isProcessGone'
import { isProcessGroupGone } from './isProcessGroupGone'
import { processStartFormHere } from './processStartFormHere'
import { readProcessStart } from './readProcessStart'
import { signalProcessGroup } from './signalProcessGroup'

/** How {@link endRecordedGroup} looks and acts; each is the real one unless a test names its own. */
export type RecordedGroupMeans = {
  readStart: (processId: number) => Promise<string | undefined>
  signalGroup: (processGroup: number, signal: NodeJS.Signals) => void
}

/** The system itself. */
export const REAL_GROUP_MEANS: RecordedGroupMeans = {
  readStart: readProcessStart,
  signalGroup: signalProcessGroup,
}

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

/**
 * Judges a recorded process by its id and its start together, never by its id alone.
 * Called by {@link removeLeftPhpRuns} for an editor window and its program, and by {@link endRecordedGroup} before the second signal.
 * @param recorded - The process as it was written down.
 * @param readStart - Reads the start a process of this id has now.
 * @returns What became of it.
 * @example await stateOfRecordedProcess({ processId: 4711, startedAt: 'ps:Sun Dec 27 …' }, readProcessStart) // => 'replaced'
 */
export async function stateOfRecordedProcess(
  { processId, startedAt }: RecordedPhpProcess,
  readStart: RecordedGroupMeans['readStart'],
): Promise<RecordedState> {
  // A container can share the temporary folder; its process ids name other processes here.
  if (formOf(startedAt) !== processStartFormHere()) return 'unknown'
  const startedNow = await readStart(processId)
  if (startedNow === undefined)
    return isProcessGone(processId) ? 'ended' : 'unknown'
  return startedNow === startedAt ? 'runs' : 'replaced'
}

/**
 * Ends everything in the process group a recorded process leads: `SIGTERM`, and `SIGKILL` for what stays.
 *
 * Why it exists: whoever ends a program of an editor that is gone holds only a number and a start, and the number can go to another program during the wait. So the second signal, which nothing survives, needs a second answer.
 * Called by {@link removeLeftPhpRuns}, and by {@link KeptProcessGroup} in the Vite launcher, each after it found that the leader still has its start.
 * @param leader - The process that leads the group.
 * @param graceMs - How long the group has after `SIGTERM`.
 * @param means - How to look and signal.
 * @returns Whether it was ended; `false` once nobody can tell any more whose process has the number.
 * @example await endRecordedGroup({ processId: 4711, startedAt: 'ps:Sun Dec 27 …' }, 5_000) // => true
 */
export async function endRecordedGroup(
  leader: RecordedPhpProcess,
  graceMs: number,
  means: RecordedGroupMeans = REAL_GROUP_MEANS,
): Promise<boolean> {
  const { processId: processGroup } = leader
  means.signalGroup(processGroup, 'SIGTERM')
  const isGone = await waitUntil(
    () => isGroupCertainlyGone(isProcessGroupGone, processGroup),
    'the group to end',
    graceMs,
    undefined,
    NODE_SERVER_GROUP_EXIT_POLL_MS,
  ).catch(() => false)
  if (isGone) return true
  // The number can have gone to another program during the wait. A leader that ended is no doubt: its number stays with the group while a member of it runs.
  const state = await stateOfRecordedProcess(leader, means.readStart)
  if (state === 'replaced' || state === 'unknown') return false
  means.signalGroup(processGroup, 'SIGKILL')
  return true
}
