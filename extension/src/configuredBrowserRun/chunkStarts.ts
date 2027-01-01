import { basename } from 'node:path'
import { setTimeout } from 'node:timers/promises'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'

import type { CdpScriptId } from '../domainTypes'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { chunkStartPatternOf } from '../utils/chunkStartPatternOf'
import type {
  BreakpointStop,
  HeldPause,
} from '../utils/configuredBrowserRunHelpers'
import { realPathOf } from '../utils/realPathOf'
import { turbopackChunkFiles } from '../utils/turbopackChunkFiles'
import { turbopackLayersOfFile } from '../utils/turbopackLayersOfFile'
import type { TurbopackScript } from '../utils/turbopackScriptOf'

import type { PageStopsHost } from './pageStopsHost'
import { untilPlaced, type ScriptStarts } from './scriptStarts'
import type { TurbopackScripts } from './turbopackScripts'

/** How long a new debug session may keep its inspector channel back. */
const CHANNEL_LIMIT_MS = 2_000
/** How long the server stands for a stop that the debugger has placed in another script already: it tells nothing of a second place. In 6 of 6 probes with 60 ms each stop was met. */
const FURTHER_PLACE_MS = 200

/** The layers in which the server runs the code a stop waits in, in Turbopack's words: a page's own, its Server Actions included, in either router; the proxy's, on either runtime; a route handler's or an API route's. */
function layersOf(entry: BreakpointStop): readonly string[] {
  if (entry.kind !== 'page')
    return entry.kind === 'pages-api' ? ['api'] : ['app-route']
  if (entry.isGuard) return ['middleware', 'middleware-edge']
  return entry.router === 'pages' ? ['ssr'] : ['app-rsc']
}

/** Whether a script holds the copy of a stop's file that counts for it. Called by {@link ChunkStarts} once the debugger has placed the stop there. */
const holdsCopyOf = (script: TurbopackScript, entry: BreakpointStop): boolean =>
  layersOf(entry).some((layer) =>
    turbopackLayersOfFile(script, entry.sourcePath).has(layer),
  )

/** Whether a stop has its breakpoint in the server now. */
const isSetInServer = ({ stop, breakpoint }: BreakpointStop): boolean =>
  stop.participant === 'server' &&
  breakpoint !== undefined &&
  !breakpoint.retired

/** Whether two paths lead to one file. The disk is asked only for files of one name: a script can hold hundreds. */
const isSameFile = (one: string, other: string): boolean =>
  basename(one) === basename(other) &&
  (realPathOf(one) ?? one) === (realPathOf(other) ?? other)

/**
 * Holds the server of a Turbopack run at the first line of each script it loads, until the debugger has placed the stops that wait in it.
 *
 * Why it exists: Next loads the scripts of a page with `require` when the page is first asked for, and V8 does not pause for the debugger before one of them, as it does before a script of the page. So the breakpoint was set while the script already ran, and a stop in the first request of a page was missed in half of the runs (measured 2026-12-31, Next 16.5.3).
 * Created by {@link PageStops}. The holding begins before the operation that leads to the page and ends once every stop that waits is placed in a script with the copy of its file that counts: the one that a page's server code runs, a route handler's own, or the proxy's for a stop there. A place in another copy, such as the one that draws the page's components, says nothing about that one.
 * A script that is loaded while the server stands at a stop of the learner is no case of its own: the server has one thread for JavaScript, which stands there, so it loads nothing until the learner goes on.
 * @example
 * await starts.arm(entry) // before the click; then, for each `stopped` of the server:
 * if (starts.isStart(held.event)) await starts.goOn(session, event, held, waiting)
 */
export class ChunkStarts implements ScriptStarts {
  readonly participant = 'server'
  /** The runtime's id of the breakpoint while it stands. */
  private standing?: string
  /** Every id it had: a pause can be on its way while the breakpoint goes. */
  private readonly ids = new Set<string>()
  /** The stops whose file a held script had. */
  private readonly met = new Set<BreakpointStop>()
  /** The stops that are placed in the copy of their file that counts for them. */
  private readonly placed = new Set<BreakpointStop>()
  /** The stops that the debugger had not placed when the server went on from a script with their file. */
  private readonly left = new Set<BreakpointStop>()
  private holds = 0
  private heldMs = 0

  constructor(
    private readonly host: PageStopsHost,
    private readonly scripts: TurbopackScripts,
  ) {}

  get isArmed(): boolean {
    return this.standing !== undefined
  }

  /** How often and how long the server was held in this run, for the journal. */
  counts(): { chunkHolds: number; chunkHeldMs: number } {
    return { chunkHolds: this.holds, chunkHeldMs: Math.round(this.heldMs) }
  }

  /** Whether the server loaded a script with the stop's file since the stop waits; `undefined` when it was not held, so that nobody knows. */
  hasMet(entry: BreakpointStop): boolean | undefined {
    return this.ids.size === 0 ? undefined : this.met.has(entry)
  }

  /** Whether the server went on from a script with the stop's file before the debugger had placed the stop: a run of its line after that was not seen. @example starts.hasLeft(entry) // => true once a hold ran out */
  hasLeft(entry: BreakpointStop): boolean {
    return this.left.has(entry)
  }

  /** Sets the one breakpoint that holds every such script. A runtime that refuses it leaves the stops as the debugger alone places them. */
  async arm({ index }: BreakpointStop): Promise<void> {
    if (this.standing !== undefined) return
    try {
      const { breakpointId } = await (
        await this.channel()
      ).request('Debugger.setBreakpointByUrl', {
        urlRegex: chunkStartPatternOf(this.host.nextPackageOrRoot.buildFolder),
        lineNumber: 0,
        columnNumber: 0,
      })
      this.standing = breakpointId
      this.ids.add(breakpointId)
    } catch (error) {
      this.host.alive()
      this.host.evidence.record('page-stop.chunk-start-refused', {
        declaredIndex: index,
        reason: String(error),
      })
    }
  }

  isStart(event: Protocol.Debugger.PausedEvent): boolean {
    return event.hitBreakpoints?.some((id) => this.ids.has(id)) === true
  }

  /** Lets the server go on at once from a script without a stop's file, else once the debugger has placed the stops in it. The script is read meanwhile, so the hit in it does not wait for that. */
  async goOn(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
    held: HeldPause,
    waiting: readonly BreakpointStop[],
  ): Promise<void> {
    const sinceMs = 'heldAtMs' in held ? held.heldAtMs : performance.now()
    const { scriptId } = held.event.callFrames[0]!.location
    const here = await this.stopsIn(scriptId, [
      ...waiting,
      ...this.host.waitingHandlers,
    ])
    const placedElsewhere = here.filter(
      ({ breakpoint }) => breakpoint?.boundPlace(session) !== undefined,
    )
    const unplaced = here.length
      ? await this.place(session, scriptId, here, placedElsewhere.length > 0)
      : []
    for (const entry of unplaced) this.left.add(entry)
    await this.endWithout(waiting)
    // The debugger went on by itself: a breakpoint of its own stood there, too.
    if (this.host.heldPauseOf('server')?.event !== held.event) return
    const heldMs = performance.now() - sinceMs
    this.holds += 1
    this.heldMs += heldMs
    if (here.length)
      this.host.evidence.record('page-stop.chunk-held', {
        script: this.host.participants.server.scriptUrls.get(scriptId),
        declaredIndexes: here.map(({ index }) => index),
        heldMs: Math.round(heldMs),
        // Their line has no code in this script, or the debugger was slower than the server waits.
        unplaced: unplaced.map(({ index }) => index),
        // The debugger does not tell of a second place, so nobody knows whether it stands in this script too.
        placedElsewhere: placedElsewhere.map(({ index }) => index),
      })
    await this.host.letGoOn(session, event, 'server')
  }

  /** Ends the holding when neither a page's stop that still waits nor one in a route handler needs it. */
  async endWithout(waiting: readonly BreakpointStop[]): Promise<void> {
    const isNeeded = [...waiting, ...this.host.waitingHandlers].some(
      (entry) => isSetInServer(entry) && !this.placed.has(entry),
    )
    if (isNeeded || this.standing === undefined) return
    const breakpointId = this.standing
    this.standing = undefined
    await this.host.participants.server.cdp
      ?.request('Debugger.removeBreakpoint', { breakpointId })
      .catch((error: unknown) => {
        this.host.alive()
        this.host.evidence.record('page-stop.chunk-start-kept', {
          reason: String(error),
        })
      })
  }

  /** Waits for the server's inspector channel, which a session that is new does not offer at once. */
  private async channel() {
    return waitUntil(
      () => this.host.participants.server.cdp,
      "the inspector channel of the application's server",
      CHANNEL_LIMIT_MS,
      this.host.abort.signal,
    ).catch((error: unknown) => {
      throw error instanceof WaitTimeoutError
        ? new Error('The server offered no inspector channel')
        : error
    })
  }

  /** Finds the stops whose file a script holds, by the map beside it. */
  private async stopsIn(
    scriptId: CdpScriptId,
    waiting: readonly BreakpointStop[],
  ): Promise<BreakpointStop[]> {
    const scriptUrl = this.host.participants.server.scriptUrls.get(scriptId)
    if (scriptUrl === undefined) return []
    const files = await turbopackChunkFiles(
      scriptUrl,
      this.scripts.buildFolder,
      this.host.abort.signal,
    )
    return waiting.filter(
      (entry) =>
        isSetInServer(entry) &&
        files.some((file) => isSameFile(file, entry.sourcePath)),
    )
  }

  /** Waits for the places of the stops in a script and notes in which copy of their file they are. */
  private async place(
    session: vscode.DebugSession,
    scriptId: CdpScriptId,
    here: readonly BreakpointStop[],
    isPlacedElsewhere: boolean,
  ): Promise<readonly BreakpointStop[]> {
    for (const entry of here) this.met.add(entry)
    const unplaced = await untilPlaced(this.host, session, here)
    if (isPlacedElsewhere)
      await setTimeout(FURTHER_PLACE_MS, undefined, {
        signal: this.host.abort.signal,
      })
    const read = await this.scripts.scriptOf('server', scriptId)
    if (read.kind === 'script')
      for (const entry of here)
        if (!unplaced.includes(entry) && holdsCopyOf(read.script, entry))
          this.placed.add(entry)
    return unplaced
  }
}
