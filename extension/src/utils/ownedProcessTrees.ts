import { basename } from 'node:path'

import type { BuildProcess, BuildSpawner } from './buildProcessTypes'
import type { RunClock } from './runningTimeLimit'
import { settlesBeforeOnClock } from './rustRunShared'

/** Tracked build/probe process tree with synchronous leader-exit observation so PGID reuse never receives a late `SIGKILL`. */
type TrackedTree = {
  readonly program: string
  readonly tree: BuildProcess
  leaderExited: boolean
  readonly isLeaderExited: () => boolean
}

function describeRemainingTree(entry: TrackedTree): string {
  return entry.tree.pid === undefined
    ? `${entry.program} may still be running`
    : `${entry.program} (process group ${entry.tree.pid}) may still be running`
}

function describeExitedUnconfirmedTree(entry: TrackedTree): string {
  return entry.tree.pid === undefined
    ? `${entry.program} exited but its child processes could not be confirmed gone`
    : `${entry.program} (process group ${entry.tree.pid}) exited before its child processes were confirmed gone; no further signal was sent to avoid process-group reuse`
}

/**
 * The process trees one run started before its debugger: the tool probes, the project's command and the compiler.
 *
 * Why it exists: a stop must end every one of them and name what it could not end, and must never signal a process group whose leader has exited, since the system may have given its id to another group.
 * Created by {@link OwnedRustBinRun} and {@link OwnedSwiftTestRun}, which hand {@link OwnedProcessTrees.spawner} to everything that starts a program.
 *
 * @example
 * const trees = new OwnedProcessTrees(createBuildSpawner, () => this.assertMayAcquireResources())
 * await trees.endRemaining(deadlineAtMs, runClock) // => { remaining: [], unconfirmable: [] }
 */
export class OwnedProcessTrees {
  private readonly tracked: TrackedTree[] = []
  /** Starts a program and keeps its tree; throws once the run was stopped, so preparation cannot acquire new processes. */
  readonly spawner: BuildSpawner

  constructor(spawn: BuildSpawner, assertMayStart: () => void) {
    this.spawner = (request) => {
      assertMayStart()
      const tree = spawn(request)
      const isLeaderExited = (): boolean =>
        entry.leaderExited || tree.hasLeaderExited?.() === true
      const guardedTree: BuildProcess = {
        ...tree,
        hasLeaderExited: isLeaderExited,
        signalTree(signal) {
          // Enforce no process-group signal after synchronous OS leader exit, even while stdout/stderr pipes are still draining into `tree.exited`.
          if (isLeaderExited()) return
          tree.signalTree(signal)
        },
      }
      const entry: TrackedTree = {
        program: basename(request.executable),
        tree: guardedTree,
        leaderExited: false,
        isLeaderExited,
      }
      this.tracked.push(entry)
      void tree.exited.then(() => {
        entry.leaderExited = true
      })
      return guardedTree
    }
  }

  /** Whether no started program has a process left. */
  areAllGone(): boolean {
    return this.tracked.every(({ tree }) => tree.isTreeGone())
  }

  /**
   * Ends every tree whose leader still runs, within a stop's deadline.
   * @param deadlineAtMs - The deadline on `runClock`.
   * @param runClock - The run's monotonic clock.
   * @returns One sentence part for each tree that may still run, and for each whose leader exited with its children unconfirmed.
   */
  async endRemaining(
    deadlineAtMs: number,
    runClock: RunClock,
  ): Promise<{ remaining: string[]; unconfirmable: string[] }> {
    const notGone = this.tracked.filter((entry) => !entry.tree.isTreeGone())
    await Promise.all(
      notGone
        .filter((entry) => !entry.isLeaderExited())
        .map((entry) =>
          signalTreeBeforeDeadline(entry.tree, deadlineAtMs, runClock),
        ),
    )
    const stillNotGone = notGone.filter((entry) => !entry.tree.isTreeGone())
    return {
      remaining: stillNotGone
        .filter((entry) => !entry.isLeaderExited())
        .map(describeRemainingTree),
      unconfirmable: stillNotGone
        .filter((entry) => entry.isLeaderExited())
        .map(describeExitedUnconfirmedTree),
    }
  }
}

/**
 * Sends `SIGKILL` to one tree and waits for its end up to a deadline; after the deadline nothing is sent.
 * Called by {@link OwnedProcessTrees.endRemaining} and {@link OwnedRustTestRun}.
 * @param tree - The tree, known to be signalable.
 * @param deadlineAtMs - The deadline on `runClock`.
 * @param runClock - The run's monotonic clock.
 * @example await signalTreeBeforeDeadline(tree, clock.now() + 2_000, clock)
 */
export async function signalTreeBeforeDeadline(
  tree: BuildProcess,
  deadlineAtMs: number,
  runClock: RunClock,
): Promise<void> {
  if (runClock.now() >= deadlineAtMs) return
  try {
    tree.signalTree('SIGKILL')
  } catch {
    // Failed signal leaves final state to re-check.
  }
  await settlesBeforeOnClock(tree.treeGone, deadlineAtMs, runClock)
}
