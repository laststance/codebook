import type { DebugProtocol } from '@vscode/debugprotocol'
import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'

import type { Participant } from '../domainTypes'
import { keepPausedFileClosed } from '../utils/keepPausedFileClosed'

import { ModuleStarts } from './moduleStarts'
import type { PageStopsHost } from './pageStopsHost'
import type { StopAtStart } from './scriptStarts'

/**
 * Holds the page of a webpack run at the first line of each module in which a stop of the entry load waits, as {@link ModuleStarts} does for the stops of later pages.
 *
 * Why it exists: these stops are sealed before the browser opens, so {@link PageStops} knows nothing of them. The debugger waits for a module by the bare name of its file, and the first script so named uses that wait up: Next's own `client/index.js` comes before `pages/index.tsx`, whose component then ran on (seen in VS Code, 2027-01-01, three runs of three).
 * Created by {@link ConfiguredBrowserRun}; {@link EntryLoad} arms it before the page is asked for.
 * @example
 * await entryStarts.arm([{ index: 1, modulePath: 'pages/index.tsx', breakpoint }])
 */
export class EntryStarts {
  private readonly starts: ModuleStarts
  private stops: readonly StopAtStart[] = []

  constructor(private readonly host: PageStopsHost) {
    this.starts = new ModuleStarts(host)
  }

  /** Whether the page can stand at such a line in this run. */
  get isArmed(): boolean {
    return this.starts.isArmed
  }

  /** Has the page stop at the first line of each of these modules from now on. @example await entryStarts.arm(stops) // journal: nothing, or page-stop.module-start-refused */
  async arm(stops: readonly StopAtStart[]): Promise<void> {
    this.stops = stops
    for (const stop of stops) await this.starts.arm(stop)
  }

  /** Says whether the page stands at such a line. @example entryStarts.isModuleStart(held.event) // => true */
  isModuleStart(event: Protocol.Debugger.PausedEvent): boolean {
    return this.isArmed && this.starts.isStart(event)
  }

  /** Says whether a `stopped` of the page can be about such a line: it names no breakpoint of the editor. Called before the pause behind it is known. */
  isPageHit(
    _session: vscode.DebugSession,
    event: DebugProtocol.Event,
  ): boolean {
    return this.isArmed && !event.body?.hitBreakpointIds?.length
  }

  /** Has the editor open no file for such a pause, as {@link PageStops.hideHold} does. Called as the event arrives, before the editor hears of it. */
  hideHold(name: Participant, body: DebugProtocol.StoppedEvent['body']): void {
    const held = this.host.heldPauseOf('browser')
    if (name === 'browser' && held && this.isModuleStart(held.event))
      keepPausedFileClosed(body)
  }

  /**
   * Lets the page go on from such a line once the debugger has placed the stops of the module.
   * @returns `false` for any other pause, which is then judged as before.
   * @example if (await entryStarts.settle(session, event)) return
   */
  async settle(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
  ): Promise<boolean> {
    const held = this.host.heldPauseOf('browser')
    if (!held || !this.isModuleStart(held.event)) return false
    // One that was shown or given up is placed nowhere any more.
    const waiting = this.stops.filter(({ breakpoint }) => !breakpoint?.retired)
    await this.starts.goOn(session, event, held, waiting)
    return true
  }
}
