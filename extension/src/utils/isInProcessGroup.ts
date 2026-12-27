import { isProcessGone } from './isProcessGone'
import { readProcessPsField } from './readProcessPsField'
import { readProcStat } from './readProcStat'

/** The group of a process, from `/proc` where the system has it, else from `ps`; `undefined` without an answer. */
async function groupOf(processId: number): Promise<string | undefined> {
  const stat = await readProcStat(processId)
  return stat?.group ?? readProcessPsField(processId, 'pgid')
}

/**
 * Says whether a process stands in a process group.
 *
 * Why it exists: "another group" and "the system gave no answer" are two things. A PHP taken for a stranger because `ps` was slow or is missing would run unseen.
 * Called by {@link PhpProcesses} for each process that connects with the run's token.
 * @param processId - The process.
 * @param group - The group's id, that of its leader.
 * @param readGroup - Asks the system; a test names its own.
 * @returns `false` also for a process that is gone; `undefined` when the system does not tell.
 * @example await isInProcessGroup(4712, 4711) // => true
 */
export async function isInProcessGroup(
  processId: number,
  group: number,
  readGroup: (processId: number) => Promise<string | undefined> = groupOf,
): Promise<boolean | undefined> {
  const found = await readGroup(processId)
  if (found !== undefined) return found === String(group)
  return isProcessGone(processId) ? false : undefined
}
