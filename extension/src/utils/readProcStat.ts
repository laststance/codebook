import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** What Linux says of a process: its state (`Z` for one that ended and was not reaped yet) and its process group. */
type ProcStat = { state: string; group: string }

/**
 * Reads the state and the process group of a process from `/proc`, which Linux has and macOS has not.
 *
 * Why it exists: the images a Dev Container stands on often hold no `ps`, the official `php:*-cli` ones among them.
 * Called by {@link isInProcessGroup} and {@link isProcessRunning} before they ask `ps`.
 * @param processId - The process.
 * @param procFolder - `/proc` unless a test names its own.
 * @returns `undefined` for a process that is gone, and on a system without `/proc`.
 * @example await readProcStat(4712) // => { state: 'S', group: '4711' }
 */
export async function readProcStat(
  processId: number,
  procFolder = '/proc',
): Promise<ProcStat | undefined> {
  const file = join(procFolder, String(processId), 'stat')
  const text = await readFile(file, 'latin1').catch(() => '')
  // `4712 (php (pool) x) S 4711 4711 …`: the name in brackets can hold blanks and brackets of its own.
  const [state, , group] = text.slice(text.lastIndexOf(')') + 2).split(' ')
  return state && group ? { state, group } : undefined
}
