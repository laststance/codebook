import { canJudgeOwnerHere } from './canJudgeOwnerHere'
import { isRecordedOwnerGone } from './isRecordedOwnerGone'
import { isSameStorageMachine } from './isSameStorageMachine'
import { namesMachineInClear } from './namesMachineInClear'
import { readProcessStart, type ProcessStartReader } from './readProcessStart'
import type { RecordedOwner, StorageOwnerIdentity } from './readRecordedOwner'

/**
 * Says whether a recorded owner is positively a process that runs now on this machine, so a bridge sends Codebook's bearer token only to a window whose extension host it found; called by the bridge's instance check ({@link createBridgeInstanceCheck}) for the owner of the one descriptor read it judges.
 * {@link isRecordedOwnerGone} answers "not gone" wherever it cannot judge (another machine, another space of process ids, a start it cannot read), which keeps what a record holds in place; for a token each of those answers is "not confirmed".
 * @param owner - The owner the window's descriptor records.
 * @param identity - The machine and the boot of this process, without a boot time ({@link withoutBootTime}).
 * @param readStart - Reads the start of the process that has the owner's id now; {@link readProcessStart} unless a test names its own.
 * @returns
 * - `true` when the record names this machine in clear, a process of this boot has its id, and, for a record with its owner's start, that process's start was read here and is the recorded one
 * - `false` for a record of another machine or one that names its machine by pseudonyms alone, an owner of an earlier boot, a process id that names no process or another process, a start of another space of process ids, and a start that cannot be read here
 * @example
 * await isRecordedOwnerConfirmedAlive({ pid: process.pid, hostname: hostname() }, identity) // => true
 * await isRecordedOwnerConfirmedAlive({ pid: 4242, hostname: 'another-machine' }, identity)  // => false
 */
export async function isRecordedOwnerConfirmedAlive(
  owner: RecordedOwner,
  identity: StorageOwnerIdentity,
  readStart: ProcessStartReader = readProcessStart,
): Promise<boolean> {
  // Only a record that names this machine in clear can be judged by its process id here.
  if (!namesMachineInClear(owner) || !isSameStorageMachine(owner, identity))
    return false
  // A recorded start of another space of process ids cannot be compared here.
  if (owner.processStart !== undefined && !canJudgeOwnerHere(owner, identity))
    return false
  let wasStartRead = false
  const isGone = await isRecordedOwnerGone(owner, identity, async (...read) => {
    const start = await readStart(...read)
    wasStartRead = start !== undefined
    return start
  })
  // A start that could not be read leaves the owner unjudged, which confirms nothing.
  return !isGone && (owner.processStart === undefined || wasStartRead)
}
