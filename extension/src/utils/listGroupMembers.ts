import {
  NODE_SERVER_PROCESS_QUERY_MAX_BYTES,
  NODE_SERVER_PROCESS_QUERY_TIMEOUT_MS,
} from '../constants'

import { psProgramPath } from './psProgramPath'
import { runBoundedQuery } from './runBoundedQuery'

/**
 * Lists the processes of a process group, its leader included.
 *
 * Why it exists: a signal to a group reaches every member, and a script that handles `SIGTERM` itself must not get it while what it started does.
 * Called by {@link BashScriptProcess} when such a script is asked to end.
 *
 * @param processGroup - The group's id.
 * @returns The process ids; none when `ps` cannot answer.
 * @example await listGroupMembers(4711) // => [4711, 4712]
 */
export async function listGroupMembers(
  processGroup: number,
): Promise<number[]> {
  try {
    const ps = await psProgramPath('The list of the processes of a script')
    const { stdout } = await runBoundedQuery(ps, ['-A', '-o', 'pid=,pgid='], {
      timeout: NODE_SERVER_PROCESS_QUERY_TIMEOUT_MS,
      maxBuffer: NODE_SERVER_PROCESS_QUERY_MAX_BYTES,
      killSignal: 'SIGKILL',
      windowsHide: true,
      env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' },
    })
    return stdout.split('\n').flatMap((row) => {
      const [pid, group] = row.trim().split(/\s+/).map(Number)
      return pid && group === processGroup ? [pid] : []
    })
  } catch {
    return []
  }
}
