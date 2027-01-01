import type { DebugProtocol } from '@vscode/debugprotocol'
import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'

import type { Participant } from '../domainTypes'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { HeldPause, PageStop } from '../utils/configuredBrowserRunHelpers'

import type { PageStopsHost } from './pageStopsHost'

/** How long a runtime stands at the first line of a script at most, until the debugger has placed the stops in it; shorter than the time after which a pause of the page is nobody's. */
const PLACING_LIMIT_MS = 1_000
const PLACING_POLL_MS = 5

/** What is read of a stop to hold the page at the first line of its module. */
export type StopAtStart = Pick<PageStop, 'index' | 'modulePath' | 'breakpoint'>

/**
 * Holds a runtime for a moment at the first line of a script in which a stop waits, until the debugger has placed that stop.
 *
 * Why it exists: the debugger places a breakpoint only once the script has come and its map is read, and the script runs on meanwhile. {@link ModuleStarts} holds the page of a webpack run, {@link ChunkStarts} the server of a Turbopack run. Such a pause is nobody's: it is no step, takes no picture and no turn among the hits, and counts for no stop.
 */
export interface ScriptStarts {
  /** The runtime that is held. */
  readonly participant: Participant
  /** Whether it can stand at such a line. */
  readonly isArmed: boolean
  /** Has the runtime stop there from now on, before the operation that leads to the script. */
  arm(entry: PageStop): Promise<void>
  /** Says whether a pause is one of these, by the runtime's own report. */
  isStart(event: Protocol.Debugger.PausedEvent): boolean
  /** Lets the runtime go on once the stops that wait in the script are placed. */
  goOn(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
    held: HeldPause,
    waiting: readonly PageStop[],
  ): Promise<void>
  /** Ends the holding when none of the stops that still wait needs it. */
  endWithout(waiting: readonly PageStop[]): Promise<void>
}

/**
 * Waits until the debugger has said of each stop where it can pause, or that it cannot in the cited lines.
 * Called by {@link ModuleStarts.goOn} and {@link ChunkStarts.goOn}.
 * @param host - The run.
 * @param session - The session of the runtime that is held.
 * @param stops - The stops in the script.
 * @returns The stops without a place when the time had passed; a line that can never pause is among them, and the run says later that the stop was not reached.
 * @example await untilPlaced(host, session, [entry]) // => []
 */
export async function untilPlaced<Stop extends Pick<PageStop, 'breakpoint'>>(
  host: PageStopsHost,
  session: vscode.DebugSession,
  stops: readonly Stop[],
): Promise<readonly Stop[]> {
  const unplaced = (): Stop[] =>
    stops.filter(
      ({ breakpoint }) =>
        // A place in the document before does not count: the debugger withdrew it when that document went.
        (breakpoint?.boundPlace(session) ??
          breakpoint?.refusedPlace(session)) === undefined,
    )
  await waitUntil(
    () => unplaced().length === 0,
    'the debugger to place the stops of a script',
    PLACING_LIMIT_MS,
    host.abort.signal,
    PLACING_POLL_MS,
  ).catch((error: unknown) => {
    if (!(error instanceof WaitTimeoutError)) throw error
  })
  return unplaced()
}
