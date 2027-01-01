import type { DebugProtocol } from '@vscode/debugprotocol'
import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'

import type { StopIndex } from '../domainTypes'
import type { HeldPause } from '../utils/configuredBrowserRunHelpers'
import { moduleStartPatternOf } from '../utils/moduleStartPatternOf'

import type { PageStopsHost } from './pageStopsHost'
import {
  untilPlaced,
  type ScriptStarts,
  type StopAtStart,
} from './scriptStarts'

/**
 * Holds the page for a moment at the first line of a module in which a stop waits, until the debugger has placed that stop.
 *
 * Why it exists: the debugger can place a breakpoint in a module only once the module has come and its source map is read. js-debug pauses the page for that at the first script whose address holds the file's name. Next's loader for client components is such a script and comes right before the component, so the component itself ran on, and its first drawing could pass the stop: with a page that answers after 25 s it did each time (2026-12-29). Pausing before every script would be exact, and costs about 9 ms for each of the hundreds or thousands of scripts of a page.
 * Created by {@link PageStops}, whose stops in the page's code use it, and by {@link EntryStarts} for those of the entry load.
 * @example
 * await moduleStarts.arm(entry) // before the click; then, for a `stopped` that names no breakpoint:
 * if (await moduleStarts.settle(session, event, held, waiting)) return
 */
export class ModuleStarts implements ScriptStarts {
  readonly participant = 'browser'
  /** The runtime's own ids of these breakpoints, by the module's path. */
  private readonly idsByModule = new Map<string, string>()

  constructor(private readonly host: PageStopsHost) {}

  /** Whether the page can pause at such a line. */
  get isArmed(): boolean {
    return this.idsByModule.size > 0
  }

  /**
   * Sets the breakpoint at the first line of a stop's module, also of one that has not come yet.
   * Called before the operation that leads to the page. A runtime that refuses it leaves the stop as the debugger alone places it.
   * @param entry - The waiting stop.
   * @example await moduleStarts.arm(entry) // journal: page-stop.module-start-armed
   */
  async arm({
    index,
    modulePath,
  }: Pick<StopAtStart, 'index' | 'modulePath'>): Promise<void> {
    if (this.idsByModule.has(modulePath)) return
    try {
      const answer = await this.host.participants.browser.cdp?.request(
        'Debugger.setBreakpointByUrl',
        {
          urlRegex: moduleStartPatternOf(modulePath),
          lineNumber: 0,
          columnNumber: 0,
        },
      )
      if (answer) this.idsByModule.set(modulePath, answer.breakpointId)
    } catch (error) {
      this.host.alive()
      this.host.evidence.record('page-stop.module-start-refused', {
        declaredIndex: index,
        reason: String(error),
      })
    }
  }

  /**
   * Says whether a pause of the page is one of these: at the first line of a module, for no other breakpoint than this one and the debugger's own.
   * @param event - The pause as the runtime reported it.
   * @example moduleStarts.isStart(held.event) // => true
   */
  isStart(event: Protocol.Debugger.PausedEvent): boolean {
    const ids = new Set(this.idsByModule.values())
    return (
      event.hitBreakpoints?.some((id) => ids.has(id)) === true &&
      this.host.isPageEntryPause('browser', event)
    )
  }

  /**
   * Lets the page go on from the first line of a module once the debugger has placed the stops that wait in it.
   * Called for a `stopped` of the page whose pause {@link isStart} knows. The debugger sends its request to place them before the one to go on, so the runtime has them when it does.
   * @param session - The page's session.
   * @param event - The `stopped` event.
   * @param held - The pause behind it.
   * @param waiting - The stops of the page's code that still wait.
   * @example await moduleStarts.goOn(session, event, held, waiting) // journal: breakpoint.module-start
   */
  async goOn(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
    held: HeldPause,
    waiting: readonly StopAtStart[],
  ): Promise<void> {
    // A stop of a later operation in the same file is not armed yet: nothing places it now.
    const here = waiting.filter(({ breakpoint, modulePath }) => {
      const id = this.idsByModule.get(modulePath)
      return (
        breakpoint !== undefined &&
        id !== undefined &&
        held.event.hitBreakpoints?.includes(id)
      )
    })
    await untilPlaced(this.host, session, here)
    // The debugger went on by itself: its own breakpoint stood there, too.
    if (this.host.heldPauseOf('browser')?.event !== held.event) return
    await this.host.resumeHit(session, event, 'browser', {
      event: 'breakpoint.module-start',
      declaredIndexes: here.map(({ index }): StopIndex => index),
    })
  }
  /** Nothing to end: the page comes to the first line of a stop's own module alone, once in each document. */
  async endWithout(): Promise<void> {}
}
