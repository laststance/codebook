import type { DebugProtocol } from '@vscode/debugprotocol'
import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'

import type { StopIndex } from '../domainTypes'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { HeldPause, PageStop } from '../utils/configuredBrowserRunHelpers'
import { moduleStartPatternOf } from '../utils/moduleStartPatternOf'

import type { PageStopsHost } from './pageStopsHost'

/** How long the page stands at the first line of a module at most, until the debugger has placed the stops in it; shorter than the time after which a pause of the page is nobody's. */
const PLACING_LIMIT_MS = 1_000
const PLACING_POLL_MS = 5

/**
 * Holds the page for a moment at the first line of a module in which a stop waits, until the debugger has placed that stop.
 *
 * Why it exists: the debugger can place a breakpoint in a module only once the module has come and its source map is read. js-debug pauses the page for that at the first script whose address holds the file's name. Next's loader for client components is such a script and comes right before the component, so the component itself ran on, and its first drawing could pass the stop: with a page that answers after 25 s it did each time (2026-12-29). Pausing before every script would be exact, and costs about 9 ms for each of the hundreds or thousands of scripts of a page.
 * Created by {@link PageStops}, whose stops in the page's code use it.
 * @example
 * await moduleStarts.arm(entry) // before the click; then, for a `stopped` that names no breakpoint:
 * if (await moduleStarts.settle(session, event, held, waiting)) return
 */
export class ModuleStarts {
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
  async arm({ index, modulePath }: PageStop): Promise<void> {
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
    waiting: readonly PageStop[],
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
    await waitUntil(
      () =>
        here.every(
          ({ breakpoint }) =>
            // A place in the document before does not count: the debugger withdrew it when that document went.
            (breakpoint?.boundPlace(session) ??
              breakpoint?.refusedPlace(session)) !== undefined,
        ),
      'the debugger to place the stops of a module',
      PLACING_LIMIT_MS,
      this.host.abort.signal,
      PLACING_POLL_MS,
    ).catch((error: unknown) => {
      // A line that cannot pause is never placed; the run says later that the stop was not reached.
      if (!(error instanceof WaitTimeoutError)) throw error
    })
    // The debugger went on by itself: its own breakpoint stood there, too.
    if (this.host.heldPauseOf('browser')?.event !== held.event) return
    await this.host.resumeHit(session, event, 'browser', {
      event: 'breakpoint.module-start',
      declaredIndexes: here.map(({ index }): StopIndex => index),
    })
  }
}
