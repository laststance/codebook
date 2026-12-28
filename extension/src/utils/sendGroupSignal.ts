import { assertOwnedProcessGroup } from './assertOwnedProcessGroup'
import { isUnreapedProcessGroupError } from './isUnreapedProcessGroupError'
import { systemErrorCode } from './systemErrorCode'

/** What the system answered a group signal: the group has a member (the signal was delivered, or on macOS only exited members not reaped yet hold the id), or no member is left (`ESRCH`). */
export type GroupSignalOutcome = 'group-exists' | 'no-such-group'

/**
 * Sends a signal to every member of an owned process group and says what the system answered, so an owner that saw its leader exit can take "no such group" as the group's end at once instead of asking again under an id another group may take by then ({@link watchBuildTree}).
 * Called by {@link signalProcessGroup} (which keeps only the delivery) and through {@link watchBuildTree}'s `deliver` by the group owners {@link createBuildSpawner}, {@link spawnLldbDapProcess} and {@link launchDevelopmentServer}.
 * @param processGroup - Process group id, the pid of the detached group leader.
 * @param signal - The signal to deliver.
 * @returns `no-such-group` when the system answered `ESRCH`; `group-exists` when the signal was delivered or, on macOS, the group holds only exited members not reaped yet (`EPERM`, see {@link isUnreapedProcessGroupError}).
 * @throws A `RangeError` for a group id that is not an integer greater than 1, and any failure other than "no member could receive the signal".
 * @example sendGroupSignal(child.pid, 'SIGTERM') // => 'group-exists'
 */
export function sendGroupSignal(
  processGroup: number,
  signal: NodeJS.Signals,
): GroupSignalOutcome {
  assertOwnedProcessGroup(processGroup)
  try {
    process.kill(-processGroup, signal)
    return 'group-exists'
  } catch (error) {
    if (systemErrorCode(error) === 'ESRCH') return 'no-such-group'
    if (isUnreapedProcessGroupError(error)) return 'group-exists'
    throw error
  }
}
