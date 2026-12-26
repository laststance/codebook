import type { ChildProcess } from 'node:child_process'
import { constants as osConstants } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

import {
  BASH_END_DEADLINE_MS,
  BASH_LEFTOVER_KILL_WAIT_MS,
  BASH_LEFTOVER_TERM_WAIT_MS,
  BASH_OUTPUT_DRAIN_MS,
  EXTENSION_BUILD_TREE_POLL_MS,
} from './constants'
import { isProcessGroupGone } from './utils/isProcessGroupGone'
import { sendGroupSignal } from './utils/sendGroupSignal'
import { watchBuildTree } from './utils/watchBuildTree'

/** How a script ended, told once, after its process group was cleared. */
export type BashProcessEnd = {
  exitCode: number
  /** Whether someone asked the script to end before it, or a job of it that was paused, ended by itself. */
  wasAskedToEnd: boolean
  /** Whether `SIGKILL` ended the script; its `EXIT` trap may have begun by then. */
  wasKilled: boolean
  /** Present when the script ended by itself while programs it had started still ran, which Codebook then ended. */
  hasEndedPrograms?: true
  /** The script's process group while a program is left in it that outlived `SIGKILL`; absent once the group is gone. */
  leftGroup?: number
}

/** What {@link BashScriptProcess} asks and tells. */
type BashProcessOwner = {
  /** Whether a shell of the script waits at a breakpoint; a background job may, after the script itself ended. */
  isPaused(): boolean
  onEnd(end: BashProcessEnd): void
}

/** The exit code a shell would give for a process a signal ended. */
function exitCodeOf(
  code: number | null,
  signal: NodeJS.Signals | null,
): number {
  if (code !== null) return code
  return signal ? 128 + osConstants.signals[signal] : 1
}

/**
 * The one owner of a running script's end: every signal to its process group goes through here, whoever wants the end.
 *
 * Why it exists: a script ends by itself, because the learner pressed Stop, because Codebook stops the run, or because the editor closes, and it may leave programs behind. With one owner the end is told once, with who asked for it, and only after the group is gone or the bound passed.
 * Created by {@link BashDebugServer} right after it started Bash as the leader of a process group.
 *
 * @example
 * const script = new BashScriptProcess(child, pid, { isPaused: () => false, onEnd: (end) => tell(end) })
 * script.askToEnd() // SIGTERM now, SIGKILL after BASH_END_DEADLINE_MS; then onEnd({ exitCode: 143, wasAskedToEnd: true, … })
 */
export class BashScriptProcess {
  private readonly group: ReturnType<typeof watchBuildTree>
  private deadline?: NodeJS.Timeout
  private wasAskedToEnd = false
  private wasKilled = false
  private isSettled = false

  constructor(
    private readonly child: ChildProcess,
    readonly pid: number,
    private readonly owner: BashProcessOwner,
  ) {
    this.group = watchBuildTree({
      hasLeaderExited: () => this.hasExited(),
      probe: () => isProcessGroupGone(pid),
      deliver: (signal) => sendGroupSignal(pid, signal),
      pollMs: EXTENSION_BUILD_TREE_POLL_MS,
    })
    child.once('exit', (code, signal) => {
      void this.settle(exitCodeOf(code, signal))
    })
  }

  /**
   * Asks the script to end, once, as `kill -TERM` to its process group does; what is left of it after {@link BASH_END_DEADLINE_MS} is killed.
   * @returns Whether it was asked now.
   */
  askToEnd(): boolean {
    if (this.wasAskedToEnd || this.isSettled) return false
    // A script that ended by itself is not interrupted by a late request, unless a job of it still waits at a breakpoint.
    if (this.hasExited() && !this.owner.isPaused()) return false
    this.wasAskedToEnd = true
    this.signal('SIGTERM')
    this.deadline = setTimeout(() => this.kill(), BASH_END_DEADLINE_MS)
    return true
  }

  /** Ends everything of the script at once. */
  kill(): void {
    if (!this.hasExited()) this.wasKilled = true
    this.signal('SIGKILL')
  }

  /** Whether the end was told and nothing of the group is left. */
  isGone(): boolean {
    return this.isSettled && this.group.isTreeGone()
  }

  /** Whether the script itself ended; what it left behind may still run. */
  hasExited(): boolean {
    return this.child.exitCode !== null || this.child.signalCode !== null
  }

  /** Signals the group; a group that is gone, or can no longer be told from another one, gets none. */
  signal(signal: 'SIGTERM' | 'SIGKILL'): void {
    try {
      this.group.signalTree(signal)
    } catch {
      // The group is not seen gone then, and the end says so.
    }
  }

  /** Follows the script's exit: its last output, a job that is still paused, what it left behind, then the end is told. */
  private async settle(exitCode: number): Promise<void> {
    await this.lastOutput()
    while (this.owner.isPaused() && !this.wasAskedToEnd)
      await delay(EXTENSION_BUILD_TREE_POLL_MS)
    const hasEndedPrograms = !this.wasAskedToEnd && !this.group.isTreeGone()
    // What the script left running in its group ends with it; one that was asked to end has its time.
    const isGroupGone = this.wasAskedToEnd
      ? await this.isGoneWithin(
          BASH_END_DEADLINE_MS + BASH_LEFTOVER_KILL_WAIT_MS,
        )
      : (await this.isGoneAfter('SIGTERM', BASH_LEFTOVER_TERM_WAIT_MS)) ||
        (await this.isGoneAfter('SIGKILL', BASH_LEFTOVER_KILL_WAIT_MS))
    clearTimeout(this.deadline)
    this.isSettled = true
    const { wasAskedToEnd, wasKilled } = this
    this.owner.onEnd({
      exitCode,
      wasAskedToEnd,
      wasKilled,
      ...(hasEndedPrograms ? { hasEndedPrograms } : {}),
      ...(isGroupGone ? {} : { leftGroup: this.pid }),
    })
  }

  /** Waits for the end of the output; a program the script left running may hold it open, and the end does not wait for that. */
  private lastOutput(): Promise<void> {
    return new Promise((resolve) => {
      const drain = setTimeout(resolve, BASH_OUTPUT_DRAIN_MS)
      this.child.once('close', () => {
        clearTimeout(drain)
        resolve()
      })
    })
  }

  private async isGoneAfter(
    signal: 'SIGTERM' | 'SIGKILL',
    waitMs: number,
  ): Promise<boolean> {
    if (this.group.isTreeGone()) return true
    this.signal(signal)
    return this.isGoneWithin(waitMs)
  }

  private async isGoneWithin(waitMs: number): Promise<boolean> {
    const until = performance.now() + waitMs
    while (!this.group.isTreeGone()) {
      if (performance.now() >= until) return false
      await delay(EXTENSION_BUILD_TREE_POLL_MS)
    }
    return true
  }
}
