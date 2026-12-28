import type { ChildProcess } from 'node:child_process'
import { constants as osConstants } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

import {
  DEBUGGED_PROCESS_END_DEADLINE_MS,
  DEBUGGED_PROCESS_LEFTOVER_KILL_WAIT_MS,
  DEBUGGED_PROCESS_LEFTOVER_TERM_WAIT_MS,
  DEBUGGED_PROCESS_OUTPUT_DRAIN_MS,
  DEBUGGED_SERVER_SECOND_TERM_MS,
  EXTENSION_BUILD_TREE_POLL_MS,
} from './constants'
import type { ProcessTreeSignal } from './utils/buildProcessTypes'
import { isProcessGroupGone } from './utils/isProcessGroupGone'
import { sendGroupSignal } from './utils/sendGroupSignal'
import { watchBuildTree } from './utils/watchBuildTree'

/** How a debugged program ended, told once, after its process group was cleared. */
export type DebuggedProcessEnd = {
  exitCode: number
  /** Whether someone asked the program to end before it, or a paused process it had started, ended by itself. */
  wasAskedToEnd: boolean
  /** Whether `SIGKILL` ended the program; an `EXIT` trap of a script may have begun by then. */
  wasKilled: boolean
  /** Present when the program ended by itself while others it had started still ran, which Codebook then ended. */
  hasEndedPrograms?: true
  /** The program's process group while something is left in it that outlived `SIGKILL`; absent once the group is gone. */
  leftGroup?: number
}

/** What {@link DebuggedProcess} asks and tells. */
type DebuggedProcessOwner = {
  /** Whether a process of the program waits at a breakpoint; a background job or a fork may, after the program itself ended. */
  isPaused(): boolean
  /** Whether what the program started ends with it at once, also a process that waits at a breakpoint: the workers of a web server would go on serving its port. Such a program is asked to end twice, since it can be starting a worker at the first time. */
  readonly endsWithLeader?: boolean
  onEnd(end: DebuggedProcessEnd): void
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
 * The one owner of a debugged program's end: every signal to its process group goes through here, whoever wants the end.
 *
 * Why it exists: a program ends by itself, because the learner pressed Stop, because Codebook stops the run, or because the editor closes, and it may leave programs behind. With one owner the end is told once, with who asked for it, and only after the group is gone or the bound passed.
 * Created by {@link OwnDebugServer} right after it started the program as the leader of a process group.
 *
 * @example
 * const program = new DebuggedProcess(child, pid, { isPaused: () => false, onEnd: (end) => tell(end) })
 * program.askToEnd() // SIGTERM now, SIGKILL after DEBUGGED_PROCESS_END_DEADLINE_MS; then onEnd({ exitCode: 143, wasAskedToEnd: true, … })
 */
export class DebuggedProcess {
  private readonly group: ReturnType<typeof watchBuildTree>
  private deadline?: NodeJS.Timeout
  private secondTerm?: NodeJS.Timeout
  private wasAskedToEnd = false
  private wasKilled = false
  private isSettled = false

  constructor(
    private readonly child: ChildProcess,
    readonly pid: number,
    private readonly owner: DebuggedProcessOwner,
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
   * Asks the program to end, once, as `kill -TERM` to its process group does; what is left of it after {@link DEBUGGED_PROCESS_END_DEADLINE_MS} is killed.
   * @returns Whether it was asked now.
   */
  askToEnd(): boolean {
    if (this.wasAskedToEnd || this.isSettled) return false
    // A program that ended by itself is not interrupted by a late request, unless a process it started still waits at a breakpoint.
    if (this.hasExited() && !this.waitsForPaused()) return false
    this.wasAskedToEnd = true
    this.signal('SIGTERM')
    if (this.owner.endsWithLeader === true)
      this.secondTerm = setTimeout(
        () => this.signal('SIGTERM'),
        DEBUGGED_SERVER_SECOND_TERM_MS,
      )
    this.deadline = setTimeout(
      () => this.kill(),
      DEBUGGED_PROCESS_END_DEADLINE_MS,
    )
    return true
  }

  /** Ends everything of the program at once. */
  kill(): void {
    if (!this.hasExited()) this.wasKilled = true
    this.signal('SIGKILL')
  }

  /** Whether the end was told and nothing of the group is left. */
  isGone(): boolean {
    return this.isSettled && this.group.isTreeGone()
  }

  /** Whether the program itself ended; what it left behind may still run. */
  hasExited(): boolean {
    return this.child.exitCode !== null || this.child.signalCode !== null
  }

  /** Signals the group; a group that is gone, or can no longer be told from another one, gets none. */
  signal(signal: ProcessTreeSignal): void {
    try {
      this.group.signalTree(signal)
    } catch {
      // The group is not seen gone then, and the end says so.
    }
  }

  /** Follows the program's exit: its last output, a process of it that is still paused, what it left behind, then the end is told. */
  private async settle(exitCode: number): Promise<void> {
    const hasEndedWithLeader = this.endWithLeader()
    await this.lastOutput()
    while (this.waitsForPaused()) await delay(EXTENSION_BUILD_TREE_POLL_MS)
    const hasEndedPrograms = hasEndedWithLeader || this.hasLeftPrograms()
    const isGroupGone = await this.clearGroup()
    clearTimeout(this.secondTerm)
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

  /** Asks what a server left behind to end right behind it. The others hold its output open, so this comes before the last of that is waited for. @returns Whether there was something. */
  private endWithLeader(): boolean {
    if (this.owner.endsWithLeader !== true || !this.hasLeftPrograms())
      return false
    this.signal('SIGTERM')
    return true
  }

  /** Ends what the program left running in its group; one that was asked to end has its time. @returns Whether nothing is left. */
  private async clearGroup(): Promise<boolean> {
    if (this.wasAskedToEnd)
      return this.isGoneWithin(
        DEBUGGED_PROCESS_END_DEADLINE_MS +
          DEBUGGED_PROCESS_LEFTOVER_KILL_WAIT_MS,
      )
    return (
      (await this.isGoneAfter(
        'SIGTERM',
        DEBUGGED_PROCESS_LEFTOVER_TERM_WAIT_MS,
      )) ||
      (await this.isGoneAfter(
        'SIGKILL',
        DEBUGGED_PROCESS_LEFTOVER_KILL_WAIT_MS,
      ))
    )
  }

  /** Whether the program ended by itself while others it had started still run. */
  private hasLeftPrograms(): boolean {
    return !this.wasAskedToEnd && !this.group.isTreeGone()
  }

  /** Whether the end waits for a process that stands at a breakpoint. */
  private waitsForPaused(): boolean {
    return (
      this.owner.endsWithLeader !== true &&
      !this.wasAskedToEnd &&
      this.owner.isPaused()
    )
  }

  /** Waits for the end of the output; something the program left running may hold it open, and the end does not wait for that. */
  private lastOutput(): Promise<void> {
    return new Promise((resolve) => {
      const drain = setTimeout(resolve, DEBUGGED_PROCESS_OUTPUT_DRAIN_MS)
      this.child.once('close', () => {
        clearTimeout(drain)
        resolve()
      })
    })
  }

  private async isGoneAfter(
    signal: ProcessTreeSignal,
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
