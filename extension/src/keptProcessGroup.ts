import { PHP_LEFT_RUN_TERM_WAIT_MS, VITE_LAUNCHER_MESSAGES } from './constants'
import type { RecordedPhpProcess } from './phpRunOwnerSchema'
import {
  endRecordedGroup,
  REAL_GROUP_MEANS,
  type RecordedGroupMeans,
  stateOfRecordedProcess,
} from './utils/endRecordedGroup'
import { isViteLauncherCommand } from './utils/isViteLauncherCommand'

/**
 * The process group of the page's PHP, as the launcher holds it for the case that the editor is killed.
 *
 * Why it exists: a web server does not end by itself when its debugger is gone, and the launcher is the one process of the run that notices a killed editor. Beside a Vite no further process is needed for it.
 * Made by the launcher (`viteLauncher.ts`), with or without a Vite to start, which hands it every message and calls {@link KeptProcessGroup.end} when it loses its channel to the editor.
 *
 * @example
 * const kept = new KeptProcessGroup()
 * process.on('message', (message) => kept.hear(message))
 * process.once('disconnect', () => void kept.end())
 */
export class KeptProcessGroup {
  private leader?: RecordedPhpProcess

  constructor(
    private readonly means: RecordedGroupMeans = REAL_GROUP_MEANS,
    private readonly graceMs: number = PHP_LEFT_RUN_TERM_WAIT_MS,
  ) {}

  /** Takes the two commands about the group; every other message is somebody else's. */
  hear(message: unknown): void {
    if (!isViteLauncherCommand(message)) return
    if (message.type === VITE_LAUNCHER_MESSAGES.keepGroup)
      this.leader = {
        processId: message.group,
        startedAt: message.startedAt,
      }
    else if (message.type === VITE_LAUNCHER_MESSAGES.releaseGroup)
      this.leader = undefined
  }

  /** Ends the group, when there is one and its leader is still the process that was named. */
  async end(): Promise<void> {
    const { leader } = this
    if (!leader) return
    const state = await stateOfRecordedProcess(leader, this.means.readStart)
    if (state === 'runs')
      await endRecordedGroup(leader, this.graceMs, this.means)
  }
}
