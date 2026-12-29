import type * as vscode from 'vscode'
import { z } from 'zod'

import {
  BREAKPOINT_OWNER_CHECK_INTERVAL_MS,
  BREAKPOINT_OWNER_CHECK_LIMIT,
  OWNED_BREAKPOINTS_STATE_KEY,
  REMEMBERED_BREAKPOINTS_LIMIT,
} from './constants'
import { isProcessGone } from './utils/isProcessGone'

/** The part of the editor's debug API that finds and removes a breakpoint. */
type BreakpointList = Pick<
  typeof vscode.debug,
  'breakpoints' | 'removeBreakpoints' | 'onDidChangeBreakpoints'
>

/** Whether the learner made a breakpoint their own: Codebook never gives one a condition, a hit count or a message. */
const isLearnerEdited = ({
  condition,
  hitCondition,
  logMessage,
}: vscode.Breakpoint): boolean =>
  // The editor keeps an emptied field as an empty text beside the filled one.
  [condition, hitCondition, logMessage].some(Boolean)

/** What the workspace's storage holds: the ids each window noted, by the number of its extension process. */
const savedIdsSchema = z.record(z.string(), z.array(z.string()))

/**
 * Remembers which breakpoints of the editor are Codebook's, over a restart of the window.
 *
 * Why it exists: the editor saves every breakpoint with the workspace. A window that is reloaded or ends while a run holds a stop comes back with that breakpoint, although its run is gone: the learner's own debugging pauses there, and the next run cannot place a stop at the same position. The editor restores a breakpoint under its former id, so the id proves whose it is; the breakpoints of a window that still runs are left alone.
 * Filled by {@link OwnedRepositoryBreakpoint} and {@link VscodeRustLldbDebugger}, the two that add breakpoints; opened once when the extension starts.
 * @example
 * ownedBreakpointLedger.open(context.workspaceState, vscode.debug) // removes what an ended window left
 * ownedBreakpointLedger.remember([breakpoint]) // before the editor hears of it
 * ownedBreakpointLedger.forget([breakpoint]) // after its removal
 */
export class OwnedBreakpointLedger {
  private store?: Pick<vscode.Memento, 'get' | 'update'>
  private readonly ids = new Set<string>()
  /** The ids that other windows noted and nobody took back, by the number of their extension process. */
  private readonly left = new Map<string, Set<string>>()

  /**
   * @param owner - The number of this window's extension process.
   * @param isGone - Tells whether no process has a number any more.
   */
  constructor(
    private readonly owner = process.pid,
    private readonly isGone: (pid: number) => boolean = isProcessGone,
  ) {}

  /**
   * Reads the ids that windows before noted, and removes those breakpoints once their window has ended and the editor lists them.
   * Called once by the extension's activation; without it the ledger keeps nothing.
   * @param store - The workspace's storage.
   * @param debug - The editor's debug API.
   * @returns What ends the watch for restored breakpoints.
   * @example context.subscriptions.push(ownedBreakpointLedger.open(context.workspaceState, vscode.debug))
   */
  open(
    store: Pick<vscode.Memento, 'get' | 'update'>,
    debug: BreakpointList,
  ): vscode.Disposable {
    this.store = store
    const saved = savedIdsSchema.safeParse(
      store.get(OWNED_BREAKPOINTS_STATE_KEY),
    )
    for (const [owner, ids] of Object.entries(saved.data ?? {}))
      if (ids.length > 0) this.left.set(owner, new Set(ids))
    // Nearly every window: the runs before it removed what they added.
    if (this.left.size === 0) return { dispose: () => undefined }
    // The editor tells an extension of the saved breakpoints some time after it starts.
    const watch = debug.onDidChangeBreakpoints(() => this.takeBack(debug))
    let checks = 0
    const timer = setInterval(() => {
      checks += 1
      this.takeBack(debug)
      if (this.left.size === 0 || checks >= BREAKPOINT_OWNER_CHECK_LIMIT)
        clearInterval(timer)
    }, BREAKPOINT_OWNER_CHECK_INTERVAL_MS)
    timer.unref()
    this.takeBack(debug)
    return {
      dispose: (): void => {
        clearInterval(timer)
        watch.dispose()
      },
    }
  }

  /**
   * Notes breakpoints as Codebook's.
   * Called before they are added, so that no moment is left in which the editor holds one that nobody knows.
   * @param breakpoints - The breakpoints about to be added.
   * @example ownedBreakpointLedger.remember([breakpoint])
   */
  remember(breakpoints: readonly { id: string }[]): void {
    for (const { id } of breakpoints) this.ids.add(id)
    this.save()
  }

  /**
   * Drops breakpoints that the editor holds no more.
   * @param breakpoints - The removed breakpoints; one that was never noted changes nothing.
   * @example ownedBreakpointLedger.forget([breakpoint])
   */
  forget(breakpoints: readonly { id: string }[]): void {
    const isNoted = breakpoints.some(({ id }) => this.ids.has(id))
    if (!isNoted) return
    for (const { id } of breakpoints) this.ids.delete(id)
    this.save()
  }

  /**
   * Tells whether a breakpoint is Codebook's, whichever window noted it.
   * @param breakpoint - A breakpoint of the editor.
   * @returns `true` for one that was noted and not dropped.
   * @example vscode.debug.breakpoints.filter((breakpoint) => !ownedBreakpointLedger.holds(breakpoint)) // the learner's
   */
  holds({ id }: { id: string }): boolean {
    return (
      this.ids.has(id) || [...this.left.values()].some((ids) => ids.has(id))
    )
  }

  /** Removes the breakpoints of windows that ended, as far as the editor lists them. Called by {@link open} at every change of the list and once a second for a minute. */
  private takeBack(debug: BreakpointList): void {
    for (const [owner, ids] of this.left) {
      // The breakpoints of a window that still runs are its own.
      if (owner !== String(this.owner) && !this.isGone(Number(owner))) continue
      const restored = debug.breakpoints.filter(({ id }) => ids.has(id))
      if (restored.length === 0) continue
      // Removing them reports a change of its own, which must find nothing left.
      for (const { id } of restored) ids.delete(id)
      if (ids.size === 0) this.left.delete(owner)
      debug.removeBreakpoints(
        restored.filter((breakpoint) => !isLearnerEdited(breakpoint)),
      )
      this.save()
    }
  }

  /** Writes the newest ids; a workspace storage that refuses costs the clean-up after a restart, never the run. */
  private save(): void {
    const newest = (ids: ReadonlySet<string>): string[] =>
      [...ids].slice(-REMEMBERED_BREAKPOINTS_LIMIT)
    const noted = Object.fromEntries(
      [...this.left].map(([owner, ids]) => [owner, newest(ids)]),
    )
    if (this.ids.size > 0) noted[String(this.owner)] = newest(this.ids)
    void Promise.resolve(
      this.store?.update(OWNED_BREAKPOINTS_STATE_KEY, noted),
    ).catch(() => undefined)
  }
}

/** The one ledger of this window. */
export const ownedBreakpointLedger = new OwnedBreakpointLedger()
