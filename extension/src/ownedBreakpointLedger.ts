import type * as vscode from 'vscode'
import { z } from 'zod'

import {
  OWNED_BREAKPOINTS_STATE_KEY,
  REMEMBERED_BREAKPOINTS_LIMIT,
} from './constants'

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

/**
 * Remembers which breakpoints of the editor are Codebook's, over a restart of the window.
 *
 * Why it exists: the editor saves every breakpoint with the workspace. A window that is reloaded or ends while a run holds a stop comes back with that breakpoint, although its run is gone: the learner's own debugging pauses there, and the next run cannot place a stop at the same position. The editor restores a breakpoint under its former id, so the id proves whose it is.
 * Filled by {@link OwnedRepositoryBreakpoint} and {@link VscodeRustLldbDebugger}, the two that add breakpoints; opened once when the extension starts.
 * @example
 * ownedBreakpointLedger.open(context.workspaceState, vscode.debug) // removes what an ended window left
 * ownedBreakpointLedger.remember([breakpoint]) // before the editor hears of it
 * ownedBreakpointLedger.forget([breakpoint]) // after its removal
 */
export class OwnedBreakpointLedger {
  private store?: Pick<vscode.Memento, 'get' | 'update'>
  private readonly ids = new Set<string>()

  /**
   * Reads the ids of the window before and removes those breakpoints as soon as the editor lists them.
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
    const saved = z
      .array(z.string())
      .safeParse(store.get(OWNED_BREAKPOINTS_STATE_KEY))
    const left = new Set(saved.data)
    // Nearly every window: the runs before it removed what they added.
    if (left.size === 0) return { dispose: () => undefined }
    for (const id of left) this.ids.add(id)
    const takeBack = (): void => {
      const restored = debug.breakpoints.filter(({ id }) => left.has(id))
      if (restored.length === 0) return
      // Removing them reports a change of its own, which must find nothing left.
      for (const { id } of restored) left.delete(id)
      debug.removeBreakpoints(
        restored.filter((breakpoint) => !isLearnerEdited(breakpoint)),
      )
      this.forget(restored)
    }
    // The editor tells an extension of the saved breakpoints some time after it starts.
    const watch = debug.onDidChangeBreakpoints(takeBack)
    takeBack()
    return watch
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
   * Tells whether a breakpoint is Codebook's.
   * @param breakpoint - A breakpoint of the editor.
   * @returns `true` for one that was noted and not dropped.
   * @example vscode.debug.breakpoints.filter((breakpoint) => !ownedBreakpointLedger.holds(breakpoint)) // the learner's
   */
  holds({ id }: { id: string }): boolean {
    return this.ids.has(id)
  }

  /** Writes the newest ids; a workspace storage that refuses costs the clean-up after a restart, never the run. */
  private save(): void {
    void Promise.resolve(
      this.store?.update(
        OWNED_BREAKPOINTS_STATE_KEY,
        [...this.ids].slice(-REMEMBERED_BREAKPOINTS_LIMIT),
      ),
    ).catch(() => undefined)
  }
}

/** The one ledger of this window. */
export const ownedBreakpointLedger = new OwnedBreakpointLedger()
