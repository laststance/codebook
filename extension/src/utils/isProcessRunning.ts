import { isProcessGone } from './isProcessGone'
import { readProcessPsField } from './readProcessPsField'
import { readProcStat } from './readProcStat'

/**
 * Says whether a process still runs, for one Codebook did not start itself: one that ended and waits for its parent still answers a signal, and is over all the same.
 * Called by {@link PhpDebugServer} a moment after the connection of a process closed without a word.
 * @param processId - The process.
 * @returns `false` for one that is gone or ended; `true` also when the system does not say.
 * @example await isProcessRunning(48633) // => true
 */
export async function isProcessRunning(processId: number): Promise<boolean> {
  const state =
    (await readProcStat(processId))?.state ??
    (await readProcessPsField(processId, 'stat'))
  // Without a state it ended meanwhile, or `ps` failed.
  return state === undefined
    ? !isProcessGone(processId)
    : !state.startsWith('Z')
}
