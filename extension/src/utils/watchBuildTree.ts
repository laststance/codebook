import type { ProcessTreeSignal } from './buildProcessTypes'
import type { GroupSignalOutcome } from './sendGroupSignal'

/** What the owner of a spawned process group knows about its id: still watched, seen gone (never touched again), or no longer signalled after a failed probe. */
type GroupKnowledge = 'watching' | 'probe-failed' | 'gone'

/**
 * Watches a spawned process tree until it is gone, and is the only way its owner probes or signals the tree's group id.
 *
 * Why it exists: group ids are reused once a group has no member left, so the first time the leader has exited and the group is seen gone is latched;
 * from then on nothing probes or signals that id again, from any caller. The group is seen gone by the probe, or by a signal the system answered with
 * "no such group" ({@link sendGroupSignal}), which is latched at once instead of being checked by a second call that a reused id could answer.
 * The probe rethrows errors such as `EPERM`; inside a timer that would be an uncaught exception of the extension host, and inside the build step it
 * would reject the build before the tracked-file comparison.
 * Called by {@link createBuildSpawner} (the WXT build, the library build, the `rust-test` run's Cargo commands), {@link spawnLldbDapProcess} and {@link launchDevelopmentServer}.
 * The latch guarantees only that after the first observed end the id is never touched again; the owner narrows the time before that observation by
 * looking at the leader's exit itself, and the poll looks again every `pollMs`. Before the leader's own exit was seen nothing is latched, also not a
 * signal answered "no such group": the leader's live pid holds the id, and a group without members while the leader lives means the leader left it.
 *
 * @param options - `hasLeaderExited` (the leader's own exit was seen), `probe` (true when no group member is left; may throw), `deliver` (sends a signal to the
 * group and returns the system's answer where it has one, else `undefined`; may throw), `pollMs` between probes.
 * @returns
 * - `treeGone`: settles at the latch, whether the poll, an on-demand look or a signal saw the end; stays pending while none saw it; never rejects
 * - `isTreeGone`: whether the tree is gone; `true` without probing once latched, `false` when the probe throws
 * - `signalTree`: delivers a signal unless the tree was seen gone (then nothing is sent); throws once a probe failed, since the id may name another group by then
 * @example
 * const { treeGone, signalTree } = watchBuildTree({ hasLeaderExited: () => true, probe: () => true, deliver: () => undefined, pollMs: 50 })
 */
export function watchBuildTree(options: {
  hasLeaderExited(): boolean
  probe(): boolean
  deliver(signal: ProcessTreeSignal): GroupSignalOutcome | void
  pollMs: number
}): {
  treeGone: Promise<void>
  isTreeGone(): boolean
  signalTree(signal: ProcessTreeSignal): void
} {
  let knowledge: GroupKnowledge = 'watching'
  let settleTreeGone = (): void => undefined
  const treeGone = new Promise<void>((resolve) => (settleTreeGone = resolve))
  /** Latches the group's end: nothing probes or signals its id again. */
  const latchGone = (): void => {
    knowledge = 'gone'
    settleTreeGone()
  }
  /** One look at the group; latches its end. Throws what the probe throws. */
  const look = (): boolean => {
    if (knowledge === 'gone') return true
    if (!options.hasLeaderExited() || !options.probe()) return false
    latchGone()
    return true
  }
  const isTreeGone = (): boolean => {
    try {
      return look()
    } catch {
      // A failed probe says nothing about the group, and the id is never signalled again.
      knowledge = 'probe-failed'
      return false
    }
  }
  const poll = (): void => {
    try {
      if (!look()) setTimeout(poll, options.pollMs).unref()
    } catch {
      // Polling stops: the end stays unconfirmed and the caller's grace bound decides.
      knowledge = 'probe-failed'
    }
  }
  poll()
  return {
    treeGone,
    isTreeGone,
    signalTree(signal): void {
      if (knowledge === 'gone') return
      if (knowledge === 'probe-failed')
        throw new Error(
          'The process group is no longer signalled: a check of it failed, so its id may name another group now.',
        )
      const outcome = options.deliver(signal)
      // The system said no member is left after the leader's exit: that is the end, latched before any later call can reach the id.
      if (outcome === 'no-such-group' && options.hasLeaderExited()) {
        latchGone()
        return
      }
      // A signal that found nobody left is latched by this look, before a later caller reaches the id.
      isTreeGone()
    },
  }
}
