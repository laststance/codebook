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
import { listGroupMembers } from './utils/listGroupMembers'
import type { BashEndingWay } from './utils/readBashTraps'
import { sendGroupSignal } from './utils/sendGroupSignal'
import { watchBuildTree } from './utils/watchBuildTree'

/** How a script ended, told once, after its process group was cleared. */
export type BashProcessEnd = {
  exitCode: number
  /** Whether someone asked the script to end before it, or a job of it that was paused, ended by itself. */
  wasAskedToEnd: boolean
  /** Whether `SIGKILL` ended the script; its `EXIT` trap may have begun by then. */
  wasKilled: boolean
  /** The script's process group while a program is left in it that outlived `SIGKILL`; absent once the group is gone. */
  leftGroup?: number
}

/** What {@link BashScriptProcess} asks and tells. */
type BashProcessOwner = {
  /** Whether a shell of the script waits at a breakpoint; a background job may, after the script itself ended. */
  isPaused(): boolean
  onEnd(end: BashProcessEnd): void
}

/** The exit code of a script that ended because it was asked to, as `SIGTERM` gives it. */
const ASKED_TO_END_EXIT_CODE = 128 + osConstants.signals.SIGTERM

/** The exit code a shell would give for a process a signal ended. */
function exitCodeOf(
  code: number | null,
  signal: NodeJS.Signals | null,
): number {
  if (code !== null) return code
  return signal ? 128 + osConstants.signals[signal] : 1
}

/** Sends a signal to a process that may have ended meanwhile. */
function sendQuietly(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal)
  } catch {
    // It ended meanwhile.
  }
}

/**
 * The one owner of a running script's end: every signal to its process group goes through here, whoever wants the end.
 *
 * Why it exists: a script ends by itself, because the learner pressed Stop, because Codebook stops the run, or because the editor closes, and it may leave programs behind. With one owner the end is told once, with who asked for it, and only after the group is gone or the bound passed.
 * Created by {@link BashDebugServer} right after it started Bash as the leader of a process group.
 *
 * @example
 * const script = new BashScriptProcess(child, pid, { isPaused: () => false, onEnd: (end) => tell(end) })
 * if (script.beginEnd()) void script.sendEnd('term') // SIGTERM now, SIGKILL after BASH_END_DEADLINE_MS; then onEnd({ exitCode: 143, wasAskedToEnd: true, … })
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
      // The signal that ends a script which ignores or handles SIGTERM.
      const isOurs = this.wasAskedToEnd && signal === 'SIGXCPU'
      void this.settle(
        isOurs ? ASKED_TO_END_EXIT_CODE : exitCodeOf(code, signal),
      )
    })
  }

  /**
   * Notes that the script is asked to end, once; a later call changes nothing. It is killed after {@link BASH_END_DEADLINE_MS}.
   * @returns Whether it is to be sent its end now ({@link BashScriptProcess.sendEnd}).
   */
  beginEnd(): boolean {
    if (this.wasAskedToEnd || this.isSettled) return false
    // A script that ended by itself is not interrupted by a late request, unless a job of it still waits at a breakpoint.
    if (this.hasExited() && !this.owner.isPaused()) return false
    this.wasAskedToEnd = true
    this.deadline = setTimeout(() => this.kill(), BASH_END_DEADLINE_MS)
    return true
  }

  /**
   * Sends the script its end.
   * @param way - How its own shell is ended from outside; `alone` when it ends by itself and a signal would cut its `EXIT` trap: it was told to at a pause, or that trap runs. What else runs is ended after it.
   * @returns Resolves once the signals are sent; a shell that waits for the debugger must not go on before.
   */
  async sendEnd(way: BashEndingWay | 'alone'): Promise<void> {
    if (way === 'alone') return
    if (way === 'term' || this.hasExited()) this.signal('SIGTERM')
    // Everything the script starts ignores SIGTERM as it does.
    else if (way === 'cpu') sendGroupSignal(this.pid, 'SIGXCPU')
    else if (way === 'both') await this.endBesideItsHandler()
    else {
      // The debugger's handler for this one ends the script behind its own handler for SIGTERM.
      sendQuietly(this.pid, 'SIGVTALRM')
      this.signal('SIGTERM')
    }
  }

  /** Ends the script's own shell at once, so that its `EXIT` trap runs and its handler for `SIGTERM` does not cut into it, and everything it started by `SIGTERM`. */
  private async endBesideItsHandler(): Promise<void> {
    const members = await listGroupMembers(this.pid)
    if (this.hasExited()) return
    sendQuietly(this.pid, 'SIGXCPU')
    for (const member of members)
      if (member !== this.pid) sendQuietly(member, 'SIGTERM')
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
    // What the script left running in its group ends with it.
    const isGroupGone =
      (await this.isGoneAfter('SIGTERM', BASH_LEFTOVER_TERM_WAIT_MS)) ||
      (await this.isGoneAfter('SIGKILL', BASH_LEFTOVER_KILL_WAIT_MS))
    clearTimeout(this.deadline)
    this.isSettled = true
    const { wasAskedToEnd, wasKilled } = this
    this.owner.onEnd({
      exitCode,
      wasAskedToEnd,
      wasKilled,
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
    const until = performance.now() + waitMs
    while (!this.group.isTreeGone()) {
      if (performance.now() >= until) return false
      await delay(EXTENSION_BUILD_TREE_POLL_MS)
    }
    return true
  }
}
